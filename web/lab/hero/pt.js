// The reference mode: a progressive path tracer over the renderer's own scene data (S.pt, ?pt=1).
//
// What it is for: ground truth for the light transport the real-time passes approximate (sun shadows with the disc's
// true penumbra, sky occlusion, many-bounce colour bleed, glossy inter-reflection, the cabin lit through its
// windows), so every module can put its real-time frame next to a converged one for the same camera and sun.
//
// What is traced and what is not (state it wherever a frame from this mode is shown):
//   - Primary visibility is the rasteriser's G-buffer, re-drawn every sample with a fresh sub-pixel offset: the first
//     hit has exactly the real-time frame's geometry and materials. Everything after the first hit is traced.
//   - The aircraft is traced exactly: every opaque triangle of the posed model in a BVH (binned SAH, Wald 2007).
//     Glass and the spinning propeller are not in it (the forward pass draws them over the result, as in real time).
//   - Trees and buildings in a box about the aircraft (4 km a side, `?ptR=` half side in m; it moves in steps of an
//     eighth of the half side) are traced as triangles (buildScene): a two-level structure (Wald, Benthin, Slusallek
//     2003) with a TLAS over the tree instances and one BLAS per tree form over its finest mesh (trees.js L0: trunk,
//     limbs, every leaf card), the ray taken into the form's frame per instance; the cards are alpha-tested in the
//     hit test with the rasteriser's own cut-out (trees.js cardLayers, finest level, bilinear, coverage >= 0.5).
//     Buildings are one BVH over their triangles (scenery.js rectangles expanded as vsRect does, and the polygon mesh).
//     A hit is shaded with the G-buffer shaders' own material code (trees.js TREE_MATERIAL_WGSL: leaf colour, crown
//     normal, foliage id with transmission; scenery.js BLD_MATERIAL_WGSL: wall vs roof, windows).
//     APPROXIMATIONS, named: the opaque crown core and the hulls the rasteriser draws are not traced (they stand in for
//     the cards; the first hit can still land on one, see below); the cards' alpha is the finest level's, where the
//     rasteriser filters it by mip; the leaf material keeps the G-buffer's baked crown terms (albedo x
//     mix(0.65, 1, crownAo) and transmission 0.75 sqrt(crownBeam)), which the traced crown also accounts for, so a
//     secondary hit inside a crown is darkened twice (the reference with those terms removed is the target; not yet
//     measured). Trees whose base is within 12 m of the box and buildings whose centre is within 30 m are taken: in a
//     band about that wide at the box's edge a crown is both traced and in the far field.
//   - The terrain is traced as two nested height fields captured top-down from the rasteriser's own draws (height,
//     albedo, roughness, normal, material), each walked with a maximum mip pyramid (Tevs, Ihrke, Seidel 2008, "Maximum
//     Mipmaps for Fast, Accurate, and Scalable Dynamic Height Field Rendering") and intersected as bilinear patches:
//     the near field is the box above with the terrain alone (2 m texels, the finest DEM's spacing). The terrain's
//     canopy shell stays in it: it stands for trees outside the lidar window, where there are no instances to trace,
//     and is zero inside it but for a 160 m fade at the window's edge (there both are traced: a stated overlap);
//     the far field (8 m over 16 km) has trees and buildings too and is used only outside the near field's footprint.
//     APPROXIMATION: beyond the box a tree is a solid column under its crown and a wall takes its roof's albedo (only
//     rays that reach the box's edge see that); beyond 8 km nothing occludes.
//   - Light: the sun as a disc of its true angular size by next-event estimation (illuminance from the transmittance
//     LUT at the surface's height); the sky as the sky-view LUT's radiance for every ray that escapes (Hillaire 2020).
//     APPROXIMATION: no participating medium along secondary segments (they are short against the 8 km scale height);
//     the primary segment takes the same aerial perspective as the real-time lighting pass, so the two frames differ
//     only in surface light transport. Rays are straight in the flat frame (earth curvature bends a 10 km ray 8 m).
//   - Surfaces: the lighting pass's own model (Lambert + GGX with a roughness-capped F90, clearcoat, two-sided leaves
//     with diffuse transmission, emissive), importance-sampled per lobe: cosine for the diffuse lobes, the visible
//     normals of GGX for the specular ones (Heitz 2018, "Sampling the GGX Distribution of Visible Normals", JCGT 7(4),
//     listing 1), combined as a one-sample mixture (Veach 1997, eq. 9.15). Russian roulette from the third bounce.
//     APPROXIMATION kept on purpose so the comparison isolates transport: diffuse and specular are summed without an
//     energy-conserving coupling, exactly as lighting.js does; water is a smooth dielectric over a diffuse body.
//
//   - First hits on leaves: the G-buffer holds the crown's shading normal, not the card's plane, so rays leave a leaf
//     seen first from the point itself and ignore hits nearer than 1 mm + 1e-4 x distance; rays leaving a traced hit
//     skip the triangle they leave (a card is not pushed off along a normal that is not its own). Every tree or
//     triangle query has a budget of 32768 node visits (a miss past it) and a ray that is not finite ends the path:
//     no ray can hang the GPU. `?ptv=4` traces the first hit too (irradiance view): beside `?ptv=3` it shows that the
//     traced geometry stands where the rasterised one does.
//
// Samples accumulate as a running mean in rgba32float, un-exposed (cd/m^2); the mean is exposed into the HDR target
// each frame and goes through the same post chain. Anything that changes the picture restarts the mean.
import { tex, m4, FULLSCREEN_VS, shader } from "./gpu.js";
import { FRAME_WGSL, ATMOS_WGSL, BRDF_WGSL, CLOUD_WGSL } from "./shaders/common.js";
import { hingeMatrix } from "./data/aircraft.js";
import { MAT } from "./lighting.js";
import { TREE_MATERIAL_WGSL, treeForms } from "./trees.js";
import { BLD_MATERIAL_WGSL, rectMesh } from "./scenery.js";
import { PIGMENT_WGSL } from "./veg/species.js";

export const HF_N = 2048;
// The near field is the box whose trees and buildings are traced as triangles (half its side: `?ptR=`, metres, default
// 2048, so 2 m texels: the finest DEM's spacing); the far field is 8 m over 16 km.
const PT_R = Math.min(6000, Math.max(256, Number(new URLSearchParams(globalThis.location?.search ?? "").get("ptR")) || 2048));
const HF_LEVELS = [{ cell: 2 * PT_R / HF_N, snap: PT_R / 8 }, { cell: 8, snap: 512 }];
const TOP = Math.log2(HF_N);   // the 1x1 level of the maximum pyramid
// The leaf model's transmittance constants (veg/species.js LEAF_RS, LEAF_R0, LEAF_T0, LEAF_KT), renamed: the veg module's
// own WGSL may carry the originals into the same shader. Without a LEAF_KT, the exponent is leafTrans's single one
// (T0 exp(-k A) with R = RS + R0 exp(-A) gives T = T0 ((R - RS) / R0)^k).
const PT_LEAF_WGSL = ["RS", "R0", "T0", "KT"].map((k) => {
  const m = PIGMENT_WGSL.match(new RegExp(`const LEAF_${k} = (vec3f\\([^)]*\\));`));
  const kt = k === "KT" && !m && PIGMENT_WGSL.match(/fn leafTrans\(p: vec4f\)[^\n]*exp\(-([\d.]+) \* leafAbsorb/);
  if (!m && !kt) throw new Error(`pt.js: LEAF_${k} not found in veg/species.js PIGMENT_WGSL`);
  return `const PT_LEAF_${k} = ${m ? m[1] : `vec3f(${kt[1]})`};`;
}).join("\n");

const BAKE_FS = /* wgsl */`
const EARTH_R: f32 = 6371000.0;
struct B { a: vec4f, b: vec4f }   // a: yBot, yTop (curved, relative to the capture eye), eyeY - yRef, cell m; b: box min corner relative to the eye x, z
@group(0) @binding(0) var<uniform> U: B;
@group(0) @binding(1) var depthT: texture_depth_2d;
@group(0) @binding(2) var normalT: texture_2d<f32>;
struct O { @location(0) h: vec4f, @location(1) nm: vec4f }
@fragment fn fs(i: FsOut) -> O {
  var o: O;
  let px = vec2i(i.pos.xy);
  let d = textureLoad(depthT, px, 0);
  let n = textureLoad(normalT, px, 0);
  let rel = U.b.xy + (vec2f(px) + 0.5) * U.a.w;
  // The top-down view is drawn through the same curvature as everything else: undo it, so heights are in the flat frame.
  let h = U.a.x + d * (U.a.y - U.a.x) + dot(rel, rel) / (2.0 * EARTH_R) + U.a.z;
  o.h = vec4f(select(-30000.0, h, d > 0.0), 0.0, 0.0, 1.0);
  o.nm = vec4f(normalize(n.xyz + vec3f(0.0, 1e-6, 0.0)) * 0.5 + 0.5, n.w / 15.0);
  return o;
}`;

// Level 0 of the pyramid holds, for the cell between texel centres (i, j) and (i + 1, j + 1), the highest of its four
// corners: an upper bound of the bilinear patch. Level k holds the highest of its four children.
const MAX_FS = /* wgsl */`
@group(0) @binding(0) var src: texture_2d<f32>;
@fragment fn first(i: FsOut) -> @location(0) vec4f {
  let p = vec2i(i.pos.xy); let m = vec2i(textureDimensions(src)) - 1;
  let a = textureLoad(src, p, 0).r; let b = textureLoad(src, min(p + vec2i(1, 0), m), 0).r;
  let c = textureLoad(src, min(p + vec2i(0, 1), m), 0).r; let d = textureLoad(src, min(p + vec2i(1, 1), m), 0).r;
  return vec4f(max(max(a, b), max(c, d)), 0.0, 0.0, 1.0);
}
@fragment fn next(i: FsOut) -> @location(0) vec4f {
  let p = vec2i(i.pos.xy) * 2;
  let a = textureLoad(src, p, 0).r; let b = textureLoad(src, p + vec2i(1, 0), 0).r;
  let c = textureLoad(src, p + vec2i(0, 1), 0).r; let d = textureLoad(src, p + vec2i(1, 1), 0).r;
  return vec4f(max(max(a, b), max(c, d)), 0.0, 0.0, 1.0);
}`;

const RESOLVE_FS = /* wgsl */`
${FRAME_WGSL}
@group(0) @binding(0) var<uniform> F: Frame;
@group(0) @binding(1) var accT: texture_2d<f32>;
@fragment fn fs(i: FsOut) -> @location(0) vec4f {
  let c = textureLoad(accT, vec2i(i.pos.xy), 0).rgb;
  return vec4f(min(c * F.sunE.w, vec3f(400.0)), 1.0);
}`;

/** The tracing module's material when there is none (README "Reference mode": trace().wgsl replaces both). */
const MOD_STUB = /* wgsl */`
fn mod_opaque(attr: f32, uv: vec2f) -> bool { return true; }
fn mod_surface(m: ModHit) -> Surf {
  var s: Surf; s.N = m.N; s.albedo = vec3f(0.18); s.rough = 0.8; s.metal = 0.0; s.f0cut = 0.0; s.mat = 0; s.param = 0.0; s.coat = 0.0; s.emis = vec3f(0.0); s.ng = m.ng;
  return s;
}`;
const PT_FS = /* wgsl */`
${FRAME_WGSL}
${ATMOS_WGSL}
${BRDF_WGSL}
${CLOUD_WGSL}
struct PTU {
  bodyToC: mat4x4f,   // aircraft body -> camera-relative flat frame C
  cToBody: mat4x4f,
  hf0: vec4f,         // near height field: grid origin in C (x, z of the box's min corner), cell m, texels a side
  hf0b: vec4f,        // stored height + x = y in C; y = 1 when the field is valid
  hf1: vec4f, hf1b: vec4f,
  cfg: vec4f,         // samples in the mean so far, bounces, seed, aircraft present
  cfg2: vec4f,        // view: 0 all, 1 sun direct only, 2 without sun direct, 3 irradiance (white surfaces)
  scene: vec4f,       // the camera in the scene arrays' frame (eye - O); w = 1 when they are loaded
  roots: vec4f,       // root node of the buildings' BVH, of the trees' TLAS, of the module instances' TLAS (-1: none)
  formRoot: array<vec4f, 4>,   // root node of each tree form's BLAS
}
@group(0) @binding(0) var<uniform> F: Frame;
@group(0) @binding(1) var<uniform> U: PTU;
@group(0) @binding(2) var depthT: texture_depth_2d;
@group(0) @binding(3) var albedoT: texture_2d<f32>;
@group(0) @binding(4) var normalT: texture_2d<f32>;
@group(0) @binding(5) var matT: texture_2d<f32>;
@group(0) @binding(6) var transT: texture_2d<f32>;
@group(0) @binding(7) var skyT: texture_2d<f32>;
@group(0) @binding(8) var lin: sampler;
@group(0) @binding(9) var linWrap: sampler;
@group(0) @binding(10) var accT: texture_2d<f32>;
@group(0) @binding(11) var apT: texture_3d<f32>;
// The aircraft's part of nodes / tris / nrms comes first (root node 0, body frame), then the scene's (buildScene).
@group(1) @binding(0) var<storage, read> nodes: array<vec4f>;   // two per node: min + (left child | first primitive), max + primitive count
@group(1) @binding(1) var<storage, read> tris: array<vec4f>;    // three per triangle: p0, e1, e2; w slots per geometry (buildScene)
@group(1) @binding(2) var<storage, read> nrms: array<vec4f>;    // three per triangle: vertex normals; w = card uv (trees)
@group(1) @binding(3) var<storage, read> mats: array<vec4f>;    // two per material: base + metallic; roughness, coat, emitted cd/m^2, reflectance cut
@group(1) @binding(4) var h0T: texture_2d<f32>;
@group(1) @binding(5) var m0T: texture_2d<f32>;
@group(1) @binding(6) var a0T: texture_2d<f32>;
@group(1) @binding(7) var n0T: texture_2d<f32>;
@group(1) @binding(8) var h1T: texture_2d<f32>;
@group(1) @binding(9) var m1T: texture_2d<f32>;
@group(1) @binding(10) var a1T: texture_2d<f32>;
@group(1) @binding(11) var n1T: texture_2d<f32>;
@group(1) @binding(12) var<storage, read> inst: array<vec4f>;  // three per tree instance (buildScene)
// The leaf cards' finest level, rgba8 a texel (trees.js cardLayers: r luminance x 0.5, g leaf, a coverage), 256 x 256 a
// layer. A storage buffer and not a texture: the stage's 16 sampled textures are all in use.
@group(1) @binding(13) var<storage, read> cards: array<u32>;
@group(1) @binding(14) var<storage, read> minst: array<vec4f>;  // five per module instance: inverse affine (3 rows, scene frame -> form), attributes, (BLAS root, form, 0, 0)
@group(1) @binding(15) var<storage, read> modData: array<u32>;  // the tracing module's own data (trace().data), read by its WGSL
${TREE_MATERIAL_WGSL}
${BLD_MATERIAL_WGSL}

const HF_TOP: i32 = ${TOP};
const LEAF: vec3f = vec3f(1.25, 1.2, 0.45);   // the scale of param: a leaf transmits luma(albedo x LEAF x param) (veg/trace.js)
// The hue of a leaf's transmitted light, from its reflectance by the leaf model's Beer-Lambert pair (veg/species.js
// leafTransOf, the relation lighting.js's MAT.leaf uses; constants copied from species.js below, so they cannot drift):
// T = T0 ((albedo - RS) / R0)^KT, scaled to the luminance param asks for. A green leaf passes yellow-green, a red one red.
${PT_LEAF_WGSL}
fn leafT(s: Surf) -> vec3f {
  let t = PT_LEAF_T0 * pow(max(s.albedo - PT_LEAF_RS, vec3f(1e-4)) / PT_LEAF_R0, PT_LEAF_KT);
  return min(t * (luma(s.albedo * LEAF) * s.param / max(luma(t), 1e-6)), vec3f(0.9));
}

// ---- random numbers: PCG (O'Neill 2014), one stream per pixel and sample ----
var<private> rng: u32;
fn rnd() -> f32 { rng = rng * 747796405u + 2891336453u; let w = ((rng >> ((rng >> 28u) + 4u)) ^ rng) * 277803737u; return f32((w >> 22u) ^ w) / 4294967296.0; }

// ---- triangles: the aircraft, the buildings, the trees (BVHs, binned SAH: Wald 2007) ----
// kind: 0 nothing, 1 aircraft, 2 near height field, 3 far height field, 4 building, 5 tree.
struct Hit { t: f32, kind: i32, tri: u32, uv: vec2f, inst: u32 }
const NONE: u32 = 0xffffffffu;
// The triangle a path leaves from (its instance, or NONE for geometry that is not instanced) is skipped by the next ray,
// and no hit nearer than tMinG counts: together they keep a ray off the surface it starts on without pushing it off a
// leaf card along a shading normal that is not the card's (pushing would put it on the card's wrong side).
var<private> selfInst: u32 = 0xfffffffeu;
var<private> selfTri: u32 = 0xfffffffeu;
var<private> tMinG: f32 = 2e-4;
fn boxT(o: vec3f, inv: vec3f, mn: vec3f, mx: vec3f, tmax: f32) -> f32 {
  let a = (mn - o) * inv; let b = (mx - o) * inv;
  let lo = min(a, b); let hi = max(a, b);
  let t0 = max(max(lo.x, lo.y), max(lo.z, 0.0)); let t1 = min(min(hi.x, hi.y), min(hi.z, tmax));
  return select(1e30, t0, t0 <= t1);
}
/** Finite (no inf, no NaN), tested on the bits: a NaN ray passes every box test (Metal's min and max drop NaN) and would
 *  walk every node of every BLAS; fast-math compilers may fold float NaN tests away, integer ones they may not. */
fn finite3(v: vec3f) -> bool { return all((bitcast<vec3u>(v) & vec3u(0x7f800000u)) != vec3u(0x7f800000u)); }
// Node visits left to the current tree query (TLAS and BLAS together): a backstop so no ray can hang the GPU. A ray that
// runs out counts as a miss; 32768 is ~50 x what a ray grazing 1 km of closed canopy needs (node test, inferred).
var<private> budget: i32 = 32768;
fn invDir(d: vec3f) -> vec3f { return vec3f(1.0) / select(d, vec3f(1e-20), abs(d) < vec3f(1e-20)); }

/** A leaf card's texel, bilinear at the finest level (as the rasteriser's linear filter magnifies it; clamped at the edge). */
fn cardTex(uv: vec2f, layer: u32) -> vec4f {
  let x = uv * 256.0 - 0.5;
  let i = vec2i(floor(x)); let f = x - floor(x);
  let i0 = clamp(i, vec2i(0), vec2i(255)); let i1 = clamp(i + 1, vec2i(0), vec2i(255));
  let b = layer * 65536u;
  let a = unpack4x8unorm(cards[b + u32(i0.y * 256 + i0.x)]); let c = unpack4x8unorm(cards[b + u32(i0.y * 256 + i1.x)]);
  let d = unpack4x8unorm(cards[b + u32(i1.y * 256 + i0.x)]); let e = unpack4x8unorm(cards[b + u32(i1.y * 256 + i1.x)]);
  return mix(mix(a, c, f.x), mix(d, e, f.x), f.y);
}
fn unpackUv(w: f32) -> vec2f { let q = u32(w); return vec2f(f32(q & 4095u), f32(q >> 12u)) / 4095.0; }
fn triUv(ti: u32, b: vec2f) -> vec2f { return unpackUv(nrms[ti].w) * (1.0 - b.x - b.y) + unpackUv(nrms[ti + 1u].w) * b.x + unpackUv(nrms[ti + 2u].w) * b.y; }
/** The any-hit test of a tree triangle: bark is opaque; a card is where its texel's coverage passes trees.js's test (0.5). */
fn cardOpaque(tri: u32, b: vec2f) -> bool {
  let code = u32(tris[tri * 3u].w);
  if ((code & 1u) == 0u) { return true; }
  return cardTex(triUv(tri * 3u, b), code >> 1u).a >= 0.5;
}

struct TriHit { t: f32, tri: u32, uv: vec2f, ok: bool }
/** Closest (or any) hit in one triangle BVH from node \`root\`; \`alpha\`: the triangles are tree triangles (cut-out cards). */
fn traceTris(root: u32, ob: vec3f, db: vec3f, tmax: f32, any: bool, alpha: u32, skip: u32) -> TriHit {
  var h: TriHit; h.t = tmax; h.ok = false;
  let inv = invDir(db);
  if (boxT(ob, inv, nodes[root * 2u].xyz, nodes[root * 2u + 1u].xyz, h.t) >= 1e30) { return h; }
  var stack: array<u32, 40>; var sp = 0; var ni = root;
  for (var guard = 0; guard < 4096; guard++) {
    budget--; if (budget < 0) { break; }
    let n0 = nodes[ni * 2u]; let n1 = nodes[ni * 2u + 1u];
    let cnt = u32(n1.w);
    if (cnt > 0u) {
      let first = u32(n0.w);
      for (var k = 0u; k < cnt; k++) {
        if (first + k == skip) { continue; }
        let ti = (first + k) * 3u;
        let p0 = tris[ti].xyz; let e1 = tris[ti + 1u].xyz; let e2 = tris[ti + 2u].xyz;
        // Moller and Trumbore 1997, "Fast, Minimum Storage Ray/Triangle Intersection".
        let pv = cross(db, e2); let det = dot(e1, pv);
        if (abs(det) < 1e-14) { continue; }
        let idet = 1.0 / det; let tv = ob - p0;
        let u = dot(tv, pv) * idet; if (u < 0.0 || u > 1.0) { continue; }
        let qv = cross(tv, e1);
        let v = dot(db, qv) * idet; if (v < 0.0 || u + v > 1.0) { continue; }
        let t = dot(e2, qv) * idet;
        if (t > tMinG && t < h.t) {
          if (alpha == 1u && !cardOpaque(first + k, vec2f(u, v))) { continue; }
          if (alpha == 2u && !mod_opaque(tris[(first + k) * 3u].w, triUv((first + k) * 3u, vec2f(u, v)))) { continue; }
          h.t = t; h.ok = true; h.tri = first + k; h.uv = vec2f(u, v); if (any) { return h; }
        }
      }
      if (sp == 0) { break; } sp--; ni = stack[sp];
    } else {
      let l = u32(n0.w); let r = l + 1u;
      let tl = boxT(ob, inv, nodes[l * 2u].xyz, nodes[l * 2u + 1u].xyz, h.t);
      let tr = boxT(ob, inv, nodes[r * 2u].xyz, nodes[r * 2u + 1u].xyz, h.t);
      if (tl >= 1e30 && tr >= 1e30) { if (sp == 0) { break; } sp--; ni = stack[sp]; }
      else if (tl < 1e30 && tr < 1e30) {
        if (sp < 39) { stack[sp] = select(l, r, tl <= tr); sp++; }
        ni = select(r, l, tl <= tr);
      } else { ni = select(r, l, tl < 1e30); }
    }
  }
  return h;
}
fn traceAircraft(o: vec3f, d: vec3f, tmax: f32, any: bool) -> Hit {
  var h: Hit; h.t = tmax; h.kind = 0;
  if (U.cfg.w < 0.5) { return h; }
  let ob = (U.cToBody * vec4f(o, 1.0)).xyz; let db = (U.cToBody * vec4f(d, 0.0)).xyz;
  budget = 32768;
  let r = traceTris(0u, ob, db, tmax, any, 0u, select(NONE, selfTri, selfInst == 0xfffffffdu));
  if (r.ok) { h.t = r.t; h.kind = 1; h.tri = r.tri; h.uv = r.uv; }
  return h;
}
fn traceBuildings(o: vec3f, d: vec3f, tmax: f32, any: bool) -> Hit {
  var h: Hit; h.t = tmax; h.kind = 0;
  if (U.scene.w < 0.5 || U.roots.x < 0.0) { return h; }
  budget = 32768;
  let r = traceTris(u32(U.roots.x), o + U.scene.xyz, d, tmax, any, 0u, select(NONE, selfTri, selfInst == NONE));
  if (r.ok) { h.t = r.t; h.kind = 4; h.tri = r.tri; h.uv = r.uv; }
  return h;
}
/** Rotation of a tree instance about +y (trees.js treeOf: mat2x2f(c, s, -s, c) on xz). */
fn turn(v: vec2f, c: f32, s: f32) -> vec2f { return vec2f(c * v.x - s * v.y, s * v.x + c * v.y); }
fn formRootOf(f: u32) -> u32 { return u32(U.formRoot[f / 4u][f % 4u]); }
/** The trees: the TLAS over instances, and at each instance its form's BLAS with the ray in the form's unit frame. */
fn traceTrees(o: vec3f, d: vec3f, tmax: f32, any: bool) -> Hit {
  var h: Hit; h.t = tmax; h.kind = 0;
  if (U.scene.w < 0.5 || U.roots.y < 0.0) { return h; }
  let os = o + U.scene.xyz;
  let inv = invDir(d);
  let root = u32(U.roots.y);
  if (boxT(os, inv, nodes[root * 2u].xyz, nodes[root * 2u + 1u].xyz, h.t) >= 1e30) { return h; }
  var stack: array<u32, 40>; var sp = 0; var ni = root;
  budget = 32768;
  for (var guard = 0; guard < 8192; guard++) {
    budget--; if (budget < 0) { break; }
    let n0 = nodes[ni * 2u]; let n1 = nodes[ni * 2u + 1u];
    let cnt = u32(n1.w);
    if (cnt > 0u) {
      let first = u32(n0.w);
      for (var k = first; k < first + cnt; k++) {
        let I0 = inst[k * 3u]; let I1 = inst[k * 3u + 1u];
        // Into the form's frame: p.xz = turn^-1(w.xz - a.xz) / S, p.y = (w.y - a.y) / H. Affine, and the direction is
        // not renormalised, so t is the same in both frames.
        let rel = os - I0.xyz;
        let c = I1.y; let s = I1.z;
        let ob = vec3f((c * rel.x + s * rel.z) / I1.x, rel.y / I0.w, (-s * rel.x + c * rel.z) / I1.x);
        let db = vec3f((c * d.x + s * d.z) / I1.x, d.y / I0.w, (-s * d.x + c * d.z) / I1.x);
        let r = traceTris(formRootOf(u32(I1.w)), ob, db, h.t, any, 1u, select(NONE, selfTri, selfInst == k));
        if (r.ok) { h.t = r.t; h.kind = 5; h.tri = r.tri; h.uv = r.uv; h.inst = k; if (any) { return h; } }
      }
      if (sp == 0) { break; } sp--; ni = stack[sp];
    } else {
      let l = u32(n0.w); let r = l + 1u;
      let tl = boxT(os, inv, nodes[l * 2u].xyz, nodes[l * 2u + 1u].xyz, h.t);
      let tr = boxT(os, inv, nodes[r * 2u].xyz, nodes[r * 2u + 1u].xyz, h.t);
      if (tl >= 1e30 && tr >= 1e30) { if (sp == 0) { break; } sp--; ni = stack[sp]; }
      else if (tl < 1e30 && tr < 1e30) {
        if (sp < 39) { stack[sp] = select(l, r, tl <= tr); sp++; }
        ni = select(r, l, tl <= tr);
      } else { ni = select(r, l, tl < 1e30); }
    }
  }
  return h;
}

/**
 * A module's instanced geometry (README "Reference mode", trace()): a TLAS over its instances, each a general affine
 * map of one of its forms; the ray goes into the form's frame through the stored inverse (affine, not renormalised,
 * so t is the same in both frames). Self-hits are keyed by MOD_SELF | instance.
 */
const MOD_SELF: u32 = 0x40000000u;
fn traceModule(o: vec3f, d: vec3f, tmax: f32, any: bool) -> Hit {
  var h: Hit; h.t = tmax; h.kind = 0;
  if (U.scene.w < 0.5 || U.roots.z < 0.0) { return h; }
  let os = o + U.scene.xyz;
  let inv = invDir(d);
  let root = u32(U.roots.z);
  if (boxT(os, inv, nodes[root * 2u].xyz, nodes[root * 2u + 1u].xyz, h.t) >= 1e30) { return h; }
  var stack: array<u32, 40>; var sp = 0; var ni = root;
  budget = 32768;
  for (var guard = 0; guard < 8192; guard++) {
    budget--; if (budget < 0) { break; }
    let n0 = nodes[ni * 2u]; let n1 = nodes[ni * 2u + 1u];
    let cnt = u32(n1.w);
    if (cnt > 0u) {
      let first = u32(n0.w);
      for (var k = first; k < first + cnt; k++) {
        let R0 = minst[k * 5u]; let R1 = minst[k * 5u + 1u]; let R2 = minst[k * 5u + 2u];
        let ob = vec3f(dot(R0.xyz, os) + R0.w, dot(R1.xyz, os) + R1.w, dot(R2.xyz, os) + R2.w);
        let db = vec3f(dot(R0.xyz, d), dot(R1.xyz, d), dot(R2.xyz, d));
        let r = traceTris(u32(minst[k * 5u + 4u].x), ob, db, h.t, any, 2u, select(NONE, selfTri, selfInst == (MOD_SELF | k)));
        if (r.ok) { h.t = r.t; h.kind = 6; h.tri = r.tri; h.uv = r.uv; h.inst = k; if (any) { return h; } }
      }
      if (sp == 0) { break; } sp--; ni = stack[sp];
    } else {
      let l = u32(n0.w); let r = l + 1u;
      let tl = boxT(os, inv, nodes[l * 2u].xyz, nodes[l * 2u + 1u].xyz, h.t);
      let tr = boxT(os, inv, nodes[r * 2u].xyz, nodes[r * 2u + 1u].xyz, h.t);
      if (tl >= 1e30 && tr >= 1e30) { if (sp == 0) { break; } sp--; ni = stack[sp]; }
      else if (tl < 1e30 && tr < 1e30) {
        if (sp < 39) { stack[sp] = select(l, r, tl <= tr); sp++; }
        ni = select(r, l, tl <= tr);
      } else { ni = select(r, l, tl < 1e30); }
    }
  }
  return h;
}

// ---- the world: height fields ----
fn hfBil(hT: texture_2d<f32>, g: vec2f, n: f32) -> f32 {
  let q = clamp(g, vec2f(0.0), vec2f(n - 1.001));
  let i = vec2i(floor(q)); let f = q - floor(q);
  let a = textureLoad(hT, i, 0).r; let b = textureLoad(hT, i + vec2i(1, 0), 0).r;
  let c = textureLoad(hT, i + vec2i(0, 1), 0).r; let d = textureLoad(hT, i + vec2i(1, 1), 0).r;
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}
/** The ray's interval over the field's footprint, (enter, exit); enter > exit when it misses it or the field is not valid. */
fn hfSpan(P: vec4f, Pb: vec4f, o: vec3f, d: vec3f) -> vec2f {
  if (Pb.y < 0.5) { return vec2f(1.0, 0.0); }
  let g0 = (o.xz - P.xy) / P.z - 0.5; let gd = d.xz / P.z; let n = P.w - 1.0;
  let inv = vec2f(1.0) / select(gd, vec2f(1e-20), abs(gd) < vec2f(1e-20));
  let a = (vec2f(0.0) - g0) * inv; let b = (vec2f(n) - g0) * inv;
  let lo = min(a, b); let hi = max(a, b);
  return vec2f(max(max(lo.x, lo.y), 0.0), min(hi.x, hi.y));
}
/** Distance to the height field along the ray within (tMin, tMax), or -1. */
fn traceHf(hT: texture_2d<f32>, mT: texture_2d<f32>, P: vec4f, Pb: vec4f, o: vec3f, d: vec3f, tMin: f32, tMax: f32) -> f32 {
  if (Pb.y < 0.5) { return -1.0; }
  let n = P.w;
  let g0 = (o.xz - P.xy) / P.z - 0.5; let gd = d.xz / P.z;
  let y0 = o.y - Pb.x;
  let inv = vec2f(1.0) / select(gd, vec2f(1e-20), abs(gd) < vec2f(1e-20));
  // Clip to the footprint.
  let ca = (vec2f(0.0) - g0) * inv; let cb = (vec2f(n - 1.0) - g0) * inv;
  let lo = min(ca, cb); let hi = max(ca, cb);
  var t = max(max(lo.x, lo.y), tMin); let t1 = min(min(hi.x, hi.y), tMax);
  if (t >= t1) { return -1.0; }
  let gl = max(length(gd), 1e-9);
  let epsT = 2e-3 / gl;
  // A ray that starts under the surface (a tree's flank, a wall: the field is a solid column there) first has to
  // come out; if it does not within 48 cells it is inside something.
  if (y0 + d.y * t < hfBil(hT, g0 + gd * t, n)) {
    var out = false;
    for (var k = 0; k < 48; k++) {
      t += 1.0 / gl;
      if (t >= t1) { return -1.0; }
      if (y0 + d.y * t >= hfBil(hT, g0 + gd * t, n)) { out = true; break; }
    }
    if (!out) { return t; }
  }
  var level = 4;
  for (var k = 0; k < 320; k++) {
    if (t >= t1) { return -1.0; }
    let g = g0 + gd * t;
    let size = f32(1 << u32(level));
    let cmax = vec2f(f32((i32(n) >> u32(level)) - 1));
    let cell = clamp(floor(g / size), vec2f(0.0), max(cmax, vec2f(0.0)));
    let bound = (cell + select(vec2f(0.0), vec2f(1.0), gd > vec2f(0.0))) * size;
    let tb = select((bound - g0) * inv, vec2f(1e30), abs(gd) < vec2f(1e-20));
    let tc = min(min(tb.x, tb.y), t1);
    let yA = y0 + d.y * t; let yB = y0 + d.y * tc;
    let hm = textureLoad(mT, vec2i(cell), level).r;
    if (min(yA, yB) > hm) { t = max(tc, t) + epsT; level = min(level + 1, HF_TOP); continue; }
    if (level > 0) { level--; continue; }
    let fB = yB - hfBil(hT, g0 + gd * tc, n);
    if (fB <= 0.0) {
      var a = t; var b = tc;
      for (var j = 0; j < 8; j++) { let m = 0.5 * (a + b); if (y0 + d.y * m - hfBil(hT, g0 + gd * m, n) > 0.0) { a = m; } else { b = m; } }
      return b;
    }
    t = max(tc, t) + epsT;
  }
  return -1.0;
}

/**
 * The far field outside the near field's footprint only. When the scene's triangles are loaded the near field holds the
 * terrain alone and its footprint is the box whose trees and buildings are triangles; the far field (everything, as
 * height) stands for them beyond it. Without them the near field holds everything and the far field is only its sequel.
 */
fn traceFar(o: vec3f, d: vec3f, tmax: f32) -> f32 {
  let sp = hfSpan(U.hf0, U.hf0b, o, d);
  if (sp.x > sp.y) { return traceHf(h1T, m1T, U.hf1, U.hf1b, o, d, 0.0, tmax); }
  var t = -1.0;
  if (sp.x > 0.0) { t = traceHf(h1T, m1T, U.hf1, U.hf1b, o, d, 0.0, min(sp.x, tmax)); }
  if (t < 0.0) { t = traceHf(h1T, m1T, U.hf1, U.hf1b, o, d, sp.y, tmax); }
  return t;
}
fn occluded(o: vec3f, d: vec3f) -> bool {
  if (!finite3(o) || !finite3(d)) { return true; }
  if (traceAircraft(o, d, 1e5, true).kind != 0) { return true; }
  if (traceBuildings(o, d, 1e5, true).kind != 0) { return true; }
  if (traceHf(h0T, m0T, U.hf0, U.hf0b, o, d, 0.0, 1e5) >= 0.0) { return true; }
  if (traceTrees(o, d, 1e5, true).kind != 0) { return true; }
  if (traceModule(o, d, 1e5, true).kind != 0) { return true; }
  return traceFar(o, d, 1e5) >= 0.0;
}
fn closest(o: vec3f, d: vec3f) -> Hit {
  if (!finite3(o) || !finite3(d)) { var none: Hit; none.kind = -1; return none; }
  var h = traceAircraft(o, d, 1e5, false);
  let hb = traceBuildings(o, d, h.t, false); if (hb.kind != 0) { h = hb; }
  let ht = traceTrees(o, d, h.t, false); if (ht.kind != 0) { h = ht; }
  let hm = traceModule(o, d, h.t, false); if (hm.kind != 0) { h = hm; }
  let ta = traceHf(h0T, m0T, U.hf0, U.hf0b, o, d, 0.0, h.t);
  if (ta >= 0.0) { h.t = ta; h.kind = 2; return h; }
  let tb = traceFar(o, d, h.t);
  if (tb >= 0.0) { h.t = tb; h.kind = 3; }
  return h;
}

// ---- surfaces ----
struct Surf { N: vec3f, albedo: vec3f, rough: f32, metal: f32, f0cut: f32, mat: i32, param: f32, coat: f32, emis: vec3f, ng: vec3f }
fn hfSurf(hT: texture_2d<f32>, aT: texture_2d<f32>, nT: texture_2d<f32>, P: vec4f, p: vec3f) -> Surf {
  var s: Surf;
  let g = (p.xz - P.xy) / P.z - 0.5; let n = P.w;
  let px = vec2i(clamp(g + 0.5, vec2f(0.0), vec2f(n - 1.0)));
  let a = textureLoad(aT, px, 0); let nm = textureLoad(nT, px, 0);
  // Steep faces (a crown's flank, a wall) take the field's own slope; the top-down normal belongs to the top.
  let e = 0.5;
  let gx = hfBil(hT, g + vec2f(e, 0.0), n) - hfBil(hT, g - vec2f(e, 0.0), n);
  let gz = hfBil(hT, g + vec2f(0.0, e), n) - hfBil(hT, g - vec2f(0.0, e), n);
  let ng = normalize(vec3f(-gx, 2.0 * e * P.z, -gz));
  let nt = normalize(nm.xyz * 2.0 - 1.0);
  s.N = select(nt, ng, ng.y < 0.6);
  s.albedo = a.rgb; s.rough = max(a.a, 0.03); s.metal = 0.0; s.f0cut = 0.0;
  s.mat = i32(nm.a * 15.0 + 0.5); s.param = 0.6; s.coat = 0.0; s.emis = vec3f(0.0);
  if (s.mat == ${MAT.water}) { s.f0cut = 0.5; s.rough = 0.12; s.N = vec3f(0.0, 1.0, 0.0); }
  if (s.mat == ${MAT.emissive} || s.mat == ${MAT.clearcoat}) { s.mat = 0; }
  s.ng = s.N;
  return s;
}
fn triSurf(h: Hit) -> Surf {
  var s: Surf;
  let ti = h.tri * 3u;
  let nb = nrms[ti].xyz * (1.0 - h.uv.x - h.uv.y) + nrms[ti + 1u].xyz * h.uv.x + nrms[ti + 2u].xyz * h.uv.y;
  s.N = normalize((U.bodyToC * vec4f(nb, 0.0)).xyz);
  let mi = u32(tris[ti].w) * 2u;
  let m0 = mats[mi]; let m1 = mats[mi + 1u];
  s.albedo = m0.rgb; s.metal = m0.a; s.rough = max(m1.x, 0.03); s.coat = m1.y; s.emis = m0.rgb * m1.z * F.dbg.w; s.f0cut = m1.w;
  s.mat = select(0, ${MAT.clearcoat}, s.coat > 0.0); s.param = 0.0;
  s.ng = s.N;
  return s;
}
/** A building hit: scenery.js's material (bldSurface) on the face normal, toward the ray's origin. */
fn bldSurf(h: Hit, P: vec3f, V: vec3f) -> Surf {
  var s: Surf;
  let ti = h.tri * 3u;
  let t0 = tris[ti]; let t1 = tris[ti + 1u]; let t2 = tris[ti + 2u];
  var N = normalize(cross(t1.xyz, t2.xyz));
  if (dot(N, V) < 0.0) { N = -N; }
  let world = P + F.camPos.xyz;
  let rgb = u32(t0.w); let c2 = u32(t2.w);
  let col = vec4f(pow(vec3f(f32(rgb & 255u), f32((rgb >> 8u) & 255u), f32(rgb >> 16u)) / 255.0, vec3f(2.2)), f32(c2 >> 1u) / 65535.0);
  let ground = select(t1.w, world.y - 6.0, t1.w < -1e5);
  let a = bldSurface(world, N, col, vec4f(ground, 0.0, f32(c2 & 1u), 0.0));
  s.N = N; s.ng = N; s.albedo = a.rgb; s.rough = max(a.a, 0.03);
  s.metal = 0.0; s.f0cut = 0.0; s.mat = 0; s.param = 0.0; s.coat = 0.0; s.emis = vec3f(0.0);
  return s;
}
/** A tree hit: trees.js MESH_WGSL's fragment shader, term for term, at the hit (the leaf spray's bump at full detail). */
fn treeSurf(h: Hit, V: vec3f) -> Surf {
  var s: Surf;
  let I0 = inst[h.inst * 3u]; let I1 = inst[h.inst * 3u + 1u]; let I2 = inst[h.inst * 3u + 2u];
  let ti = h.tri * 3u;
  let t0 = tris[ti]; let t1 = tris[ti + 1u]; let t2 = tris[ti + 2u];
  let b = h.uv; let w = 1.0 - b.x - b.y;
  let form = u32(I1.w); let rnd = fract(I1.w) / 0.999;
  let S = I1.x; let H = I0.w; let c = I1.y; let sn = I1.z;
  let A = fa(form); let D = fd(form);
  let p = t0.xyz + t1.xyz * b.x + t2.xyz * b.y;   // in the form's frame
  let nb = nrms[ti].xyz * w + nrms[ti + 1u].xyz * b.x + nrms[ti + 2u].xyz * b.y;
  let toW = vec3f(1.0 / S, 1.0 / H, 1.0 / S);     // normals: the inverse transpose of the instance's scale
  var n = normalize(vec3f(turn(nb.xz * toW.x, c, sn), nb.y * toW.y).xzy);
  let gb = cross(t1.xyz, t2.xyz);
  s.ng = normalize(vec3f(turn(gb.xz * toW.x, c, sn), gb.y * toW.y).xzy);
  if (!finite3(n)) { n = s.ng; }   // interpolated vertex normals can cancel
  let ch = max(1.0 - D.x, 0.2);
  let rn = vec3f(turn(p.xz / A.w, c, sn), (p.y - D.x) / ch).xzy;
  let rscale = 1.0 / vec3f(S * A.w, H * ch, S * A.w);
  let tex = triUv(ti, b);
  let code = u32(t0.w);
  s.metal = 0.0; s.f0cut = 0.0; s.coat = 0.0; s.emis = vec3f(0.0);
  if ((code & 1u) == 0u) {
    // Bark.
    let g = 0.8 + 0.4 * vnoise(vec2f(tex.x * 9.0, tex.y * 40.0));
    s.albedo = fc(form).rgb * g * 1.6; s.rough = 0.9; s.N = n; s.mat = ${MAT.default}; s.param = 0.0;
    return s;
  }
  let hc = t1.w;
  let a = vec4f(I0.xyz + F.camPos.xyz - U.scene.xyz, H);   // the tree's base in W (its colour's stand noise)
  let color = leafCol(treeCol(I2, a, rnd, form), hc, rn.y) * (0.9 + 0.2 * fract(hc * 3.7));
  let tx = cardTex(tex, code >> 1u);
  let bq = tex * 6.0 + hc * 37.0;
  let bump = vec2f(vnoise(bq), vnoise(bq + 19.3)) - 0.5;
  if (dot(n, V) < 0.0) { n = -n; }
  let cn = normalize(rn * rscale + vec3f(0.0, 0.25, 0.0) * rscale.x);
  let tb = normalize(cross(n, vec3f(0.31, 0.86, 0.4)));
  n = normalize(n + (tb * bump.x + cross(n, tb) * bump.y) * 2.2);
  s.N = normalize(mix(n, cn, 0.72));
  if (!finite3(s.N)) { s.N = s.ng; }
  let ao = crownAo(rn);
  s.albedo = mix(vec3f(0.05, 0.043, 0.036), color * (0.36 + 0.66 * tx.r), sat(tx.g * 1.5)) * mix(0.65, 1.0, ao);
  s.rough = 0.94; s.mat = ${MAT.foliage};
  s.param = 0.75 * sqrt(crownBeam(rn, F.sunDir.xyz));
  return s;
}
/**
 * A module hit, in the terms its mod_surface(m: ModHit) -> Surf gets: the form-frame point and interpolated vertex
 * normal, the world-frame shading and geometric normals (inverse transpose of the instance's map), the triangle's
 * attribute (trace().forms[].triAttr), the uv, the instance's four attributes, the world position (W) and V.
 */
struct ModHit { form: u32, tri: u32, attr: f32, uv: vec2f, bary: vec2f, pLocal: vec3f, nLocal: vec3f, N: vec3f, ng: vec3f, inst: vec4f, world: vec3f, V: vec3f }
fn modSurf(h: Hit, P: vec3f, V: vec3f) -> Surf {
  var m: ModHit;
  let ti = h.tri * 3u;
  let t0 = tris[ti]; let t1 = tris[ti + 1u]; let t2 = tris[ti + 2u];
  let b = h.uv; let w = 1.0 - b.x - b.y;
  let R0 = minst[h.inst * 5u].xyz; let R1 = minst[h.inst * 5u + 1u].xyz; let R2 = minst[h.inst * 5u + 2u].xyz;
  // Normals to W: n_W = (A^-1)^T n_local; the rows of A^-1 are R0..R2, so n_W = R0 n.x + R1 n.y + R2 n.z.
  let toW = mat3x3f(R0, R1, R2);
  m.form = u32(minst[h.inst * 5u + 4u].y); m.tri = h.tri; m.attr = t0.w; m.bary = b;
  m.uv = triUv(ti, b);
  m.pLocal = t0.xyz + t1.xyz * b.x + t2.xyz * b.y;
  m.nLocal = nrms[ti].xyz * w + nrms[ti + 1u].xyz * b.x + nrms[ti + 2u].xyz * b.y;
  m.ng = normalize(toW * cross(t1.xyz, t2.xyz));
  m.N = normalize(toW * m.nLocal);
  if (!finite3(m.N)) { m.N = m.ng; }
  m.inst = minst[h.inst * 5u + 3u];
  m.world = P + F.camPos.xyz; m.V = V;
  var s = mod_surface(m);
  if (!finite3(s.N)) { s.N = m.ng; }
  s.ng = m.ng;
  return s;
}
fn f0Of(s: Surf) -> vec3f { return mix(vec3f(0.04 * (1.0 - s.f0cut)), s.albedo, s.metal); }
fn g1(nx: f32, a: f32) -> f32 { let a2 = a * a; return 2.0 * nx / (nx + sqrt(a2 + (1.0 - a2) * nx * nx)); }
/** BSDF times |cos| for light from L toward V. */
fn evalBsdf(s: Surf, V: vec3f, L: vec3f) -> vec3f {
  let nl = dot(s.N, L); let nv = max(dot(s.N, V), 1e-3);
  if (nl <= 0.0) {
    if (s.mat == ${MAT.foliage}) { return leafT(s) / PI * (-nl); }
    return vec3f(0.0);
  }
  let a = s.rough * s.rough;
  let H = normalize(V + L); let nh = sat(dot(s.N, H)); let vh = sat(dot(V, H));
  let f0 = f0Of(s);
  let r1 = (1.0 - s.rough) * (1.0 - s.rough);
  let Fs = f0 + (max(vec3f(r1), f0) - f0) * pow(1.0 - vh, 5.0);
  var f = s.albedo * (1.0 - s.metal) / PI + Fs * (dGGX(nh, a) * vSmith(nv, nl, a));
  if (s.coat > 0.0) {
    let ca = 0.0036;
    let Fc = 0.04 + 0.96 * pow(1.0 - vh, 5.0);
    f = f * (1.0 - Fc * s.coat) + vec3f(Fc * dGGX(nh, ca) * vSmith(nv, nl, ca) * s.coat);
  }
  return f * nl;
}
struct Lobes { d: f32, s: f32, c: f32, t: f32 }
fn lobesOf(s: Surf, V: vec3f) -> Lobes {
  let nv = max(dot(s.N, V), 1e-3);
  let f0 = f0Of(s); let r1 = (1.0 - s.rough) * (1.0 - s.rough);
  let k = pow(1.0 - nv, 5.0);
  var l: Lobes;
  l.d = luma(s.albedo * (1.0 - s.metal)) + 1e-4;
  l.s = luma(f0 + (max(vec3f(r1), f0) - f0) * k) + 1e-3;
  l.c = s.coat * (0.04 + 0.96 * k);
  l.t = select(0.0, luma(leafT(s)), s.mat == ${MAT.foliage});
  let sum = l.d + l.s + l.c + l.t;
  l.d /= sum; l.s /= sum; l.c /= sum; l.t /= sum;
  return l;
}
fn pdfGgx(N: vec3f, V: vec3f, L: vec3f, a: f32) -> f32 {
  // Heitz 2018 eq. 3 with the reflection Jacobian: D G1(V) / (4 N.V).
  let H = normalize(V + L); let nv = max(dot(N, V), 1e-3);
  return dGGX(sat(dot(N, H)), a) * g1(nv, a) / (4.0 * nv);
}
fn pdfBsdf(s: Surf, V: vec3f, L: vec3f, l: Lobes) -> f32 {
  let nl = dot(s.N, L);
  if (nl <= 0.0) { return l.t * (-nl) / PI; }
  return l.d * nl / PI + l.s * pdfGgx(s.N, V, L, s.rough * s.rough) + l.c * pdfGgx(s.N, V, L, 0.0036);
}
/** An orthonormal basis about n (Duff et al. 2017, "Building an Orthonormal Basis, Revisited"). */
fn basis(n: vec3f) -> mat3x3f {
  let sg = select(-1.0, 1.0, n.z >= 0.0);
  let a = -1.0 / (sg + n.z); let b = n.x * n.y * a;
  return mat3x3f(vec3f(1.0 + sg * n.x * n.x * a, sg * b, -sg * n.x), vec3f(b, sg + n.y * n.y * a, -n.y), n);
}
fn cosDir(n: vec3f, u: vec2f) -> vec3f {
  let r = sqrt(u.x); let ph = 2.0 * PI * u.y;
  return normalize(basis(n) * vec3f(r * cos(ph), r * sin(ph), sqrt(max(1.0 - u.x, 0.0))));
}
fn vndfDir(N: vec3f, V: vec3f, a: f32, u: vec2f) -> vec3f {
  // Heitz 2018, listing 1: sample the visible normals, then reflect V about the sampled normal.
  let B = basis(N);
  let Ve = vec3f(dot(V, B[0]), dot(V, B[1]), dot(V, B[2]));
  let Vh = normalize(vec3f(a * Ve.x, a * Ve.y, Ve.z));
  let lensq = Vh.x * Vh.x + Vh.y * Vh.y;
  var T1 = vec3f(1.0, 0.0, 0.0);
  if (lensq > 1e-12) { T1 = vec3f(-Vh.y, Vh.x, 0.0) / sqrt(lensq); }
  let T2 = cross(Vh, T1);
  let r = sqrt(u.x); let ph = 2.0 * PI * u.y;
  let t1 = r * cos(ph); var t2 = r * sin(ph);
  let sm = 0.5 * (1.0 + Vh.z);
  t2 = (1.0 - sm) * sqrt(max(1.0 - t1 * t1, 0.0)) + sm * t2;
  let Nh = t1 * T1 + t2 * T2 + sqrt(max(0.0, 1.0 - t1 * t1 - t2 * t2)) * Vh;
  let He = normalize(vec3f(a * Nh.x, a * Nh.y, max(0.0, Nh.z)));
  let H = B * He;
  return reflect(-V, H);
}

fn skyRadiance(d: vec3f, altKm: f32) -> vec3f {
  // Below the horizon and beyond the height fields the ground has dissolved into the air (as the lighting pass has it).
  let dn = normalize(vec3f(d.x, max(d.y, 0.004), d.z));
  return skyWithCloud(skyLut(skyT, linWrap, dn, altKm), dn, altKm, F.camPos.xz, F.sunDir.xyz, F.dbg.z, transT, lin) * F.sunE.rgb;
}
fn sunGlare(dir: vec3f, sun: vec3f, Ecam: vec3f) -> vec3f {
  // lighting.js sunGlare, unchanged (a lens effect, not transport).
  let c = dot(dir, sun);
  if (c < 0.3) { return vec3f(0.0); }
  let sc = F.viewProj * vec4f(sun, 0.0);
  var vis = 1.0;
  if (sc.w > 0.0) {
    let suv = vec2f(sc.x / sc.w * 0.5 + 0.5, 0.5 - sc.y / sc.w * 0.5);
    let edge = min(min(suv.x, 1.0 - suv.x), min(suv.y, 1.0 - suv.y));
    if (edge > 0.0) {
      var open = 0.0;
      for (var k = 0; k < 12; k++) {
        let a = f32(k) * 2.399963; let r = sqrt((f32(k) + 0.5) / 12.0) * 10.0;
        let q = clamp(vec2i(suv * F.res.xy + vec2f(cos(a), sin(a)) * r), vec2i(0), vec2i(F.res.xy) - 1);
        open += select(0.0, 1.0, textureLoad(depthT, q, 0) <= 0.0);
      }
      vis = mix(1.0, open / 12.0, smoothstep(0.0, 0.03, edge));
    }
  }
  let th = acos(min(c, 1.0)) * 57.29578;
  return Ecam * (10.0 * 0.22 / (th * th + 0.35)) * (1.0 - smoothstep(20.0, 55.0, th)) * vis;
}

@fragment fn fs(i: FsOut) -> @location(0) vec4f {
  let px = vec2i(i.pos.xy);
  let uv = i.pos.xy * F.res.zw;
  let ndc = vec2f(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0);
  rng = (u32(px.x) * 1973u + u32(px.y) * 9277u + u32(U.cfg.z) * 26699u) | 1u;
  rnd(); rnd();
  let depth = textureLoad(depthT, px, 0);
  let fp = F.invViewProj * vec4f(ndc, 0.5, 1.0);
  let dir = normalize(fp.xyz / fp.w);
  let altKm = max((F.camPos.y - F.camPos.w) * 0.001, 0.0005);
  let sun = F.sunDir.xyz; let E0 = F.sunE.rgb;
  let prev = textureLoad(accT, px, 0).rgb;
  let nAcc = U.cfg.x;
  var c = vec3f(0.0);
  if (depth <= 0.0) {
    var L = skyWithCloud(skyLut(skyT, linWrap, dir, altKm), dir, altKm, F.camPos.xz, sun, F.dbg.z, transT, lin) * E0;
    let cs = dot(dir, sun); let cr = F.sunDir.w;
    if (cs > cr) {
      let r0 = RG + altKm;
      let horizon = -sqrt(max(0.0, 1.0 - (RG / r0) * (RG / r0)));
      if (dir.y > horizon) {
        let omega = 2.0 * PI * (1.0 - cr);
        let rr = sqrt(sat((1.0 - cs) / (1.0 - cr)));
        let mu = sqrt(max(1.0 - rr * rr, 0.0));
        let limb = vec3f(1.0) - vec3f(0.55, 0.65, 0.8) * (1.0 - mu);
        L += E0 * transLut(transT, lin, altKm, dir.y) * limb / omega * smoothstep(cr, cr + (1.0 - cr) * 0.06, cs);
      }
    }
    c = L + sunGlare(dir, sun, E0 * sunTrans(transT, lin, altKm, sun.y));
  } else {
    let p4 = F.invViewProj * vec4f(ndc, depth, 1.0);
    let rel = p4.xyz / p4.w;
    let dist = length(rel);
    var V = -rel / dist;
    var P = vec3f(rel.x, uncurveY(rel), rel.z);   // the flat frame C, about the camera
    let g0 = textureLoad(albedoT, px, 0);
    let g1v = textureLoad(normalT, px, 0);
    let g2 = textureLoad(matT, px, 0);
    var s: Surf;
    s.albedo = g0.rgb; s.rough = max(g0.a, 0.03);
    s.N = normalize(g1v.xyz); s.mat = i32(g1v.w + 0.5);
    s.metal = g2.r; s.param = g2.b; s.f0cut = g2.a; s.coat = 0.0; s.emis = vec3f(0.0);
    if (s.mat == ${MAT.clearcoat}) { s.coat = s.param; }
    if (s.mat == ${MAT.emissive}) { s.emis = s.albedo * s.param * s.param * 4000.0 * F.dbg.w; }
    if (s.mat == ${MAT.water}) { s.f0cut = 0.5; s.rough = 0.12; s.metal = 0.0; }
    // A leaf of veg/ (lighting.js MAT.leaf): RT2.r is the crown's beam share, not metalness. The reference computes the
    // crown's shadowing itself, so the leaf is a plain foliage scatterer here (as the module's own traced leaves are).
    // (RT2.a of a leaf is the crown behind it, not the matte term: f0cut 0.)
    if (s.mat == ${MAT.leaf}) { s.mat = ${MAT.foliage}; s.metal = 0.0; s.param = 0.5; s.f0cut = 0.0; }
    s.ng = s.N;
    var eps0 = 1e-3 + 3e-4 * dist;
    // Beyond ~300 m a module's trees are raster impostors whose depth is not where the traced crown is: the first hit
    // of a foliage pixel there is traced, so the path starts on the traced tree (veg notebook: canopy FLIP 0.447 -> 0.383).
    let farLeaf = s.mat == ${MAT.foliage} && dist > 300.0 && U.roots.z >= 0.0;
    if (U.cfg2.x > 3.5 || farLeaf) {
      // View 4: the first hit traced too (straight rays in the flat frame), not read from the G-buffer: put it beside view
      // 3 to see that the traced trees and buildings stand where the rasterised ones do.
      let h0 = closest(vec3f(0.0), dir);
      if (h0.kind > 0) {
        P = dir * h0.t; V = -dir;
        if (h0.kind == 1) { s = triSurf(h0); eps0 = 1e-3; selfInst = 0xfffffffdu; selfTri = h0.tri; }
        else if (h0.kind == 4) { s = bldSurf(h0, P, V); eps0 = 0.01; selfInst = NONE; selfTri = h0.tri; }
        else if (h0.kind == 5) { s = treeSurf(h0, V); eps0 = 0.0; selfInst = h0.inst; selfTri = h0.tri; }
        else if (h0.kind == 6) { s = modSurf(h0, P, V); eps0 = select(0.01, 0.0, s.mat == ${MAT.foliage}); selfInst = MOD_SELF | h0.inst; selfTri = h0.tri; }
        else if (h0.kind == 2) { s = hfSurf(h0T, a0T, n0T, U.hf0, P); eps0 = 0.05; }
        else { s = hfSurf(h1T, a1T, n1T, U.hf1, P); eps0 = 0.8; }
      }
    }
    if (U.cfg2.x > 2.5) { s.albedo = vec3f(1.0); s.metal = 0.0; s.rough = 1.0; s.f0cut = 1.0; s.coat = 0.0; s.emis = vec3f(0.0); if (s.mat != ${MAT.foliage}) { s.mat = 0; } }
    var thr = vec3f(1.0); var Lo = vec3f(0.0);
    var eps = eps0;
    // A leaf seen first: its card's own plane is not known (the G-buffer holds the shading normal, mostly the crown's),
    // so the ray starts on the point itself and ignores hits nearer than the depth buffer's error could put it.
    if (s.mat == ${MAT.foliage} && U.cfg2.x < 3.5) { eps = 0.0; tMinG = 1e-3 + 1e-4 * dist; }
    let bounces = i32(U.cfg.y);
    for (var b = 0; b <= bounces; b++) {
      if (dot(s.N, V) < 0.0) { s.N = -s.N; }
      Lo += thr * s.emis;
      let hKm = max((F.camPos.y + P.y - F.camPos.w) * 0.001, 0.0005);
      // The sun: one direction on its disc, uniform in solid angle; the estimator is f |cos| E.
      {
        let u = vec2f(rnd(), rnd());
        let cz = 1.0 - u.x * (1.0 - F.sunDir.w); let sr = sqrt(max(1.0 - cz * cz, 0.0)); let ph = 2.0 * PI * u.y;
        let ld = normalize(basis(sun) * vec3f(sr * cos(ph), sr * sin(ph), cz));
        let f = evalBsdf(s, V, ld);
        let skip = (U.cfg2.x > 1.5 && U.cfg2.x < 2.5 && b == 0);
        if (max(f.x, max(f.y, f.z)) > 0.0 && !skip) {
          let side = select(-1.0, 1.0, dot(s.ng, ld) > 0.0);
          if (!occluded(P + s.ng * (eps * side), ld)) { Lo += thr * f * E0 * sunTrans(transT, lin, hKm, sun.y); }
        }
      }
      if (b == bounces || (U.cfg2.x > 0.5 && U.cfg2.x < 1.5)) { break; }
      // Continue the path: one lobe chosen by its weight, the estimator divided by the whole mixture's density.
      let l = lobesOf(s, V);
      let u3 = vec3f(rnd(), rnd(), rnd());
      var wi: vec3f; var spec = false;
      if (u3.z < l.d) { wi = cosDir(s.N, u3.xy); }
      else if (u3.z < l.d + l.s) { wi = vndfDir(s.N, V, s.rough * s.rough, u3.xy); spec = true; }
      else if (u3.z < l.d + l.s + l.c) { wi = vndfDir(s.N, V, 0.0036, u3.xy); spec = true; }
      else { wi = cosDir(-s.N, u3.xy); }
      let nl = dot(s.N, wi);
      if (spec && nl <= 0.0) { break; }
      let pdf = pdfBsdf(s, V, wi, l);
      if (pdf < 1e-8) { break; }
      thr *= evalBsdf(s, V, wi) / pdf;
      if (b >= 2) {
        let q = clamp(max(thr.x, max(thr.y, thr.z)), 0.05, 0.95);
        if (rnd() > q) { break; }
        thr /= q;
      }
      let o = P + s.ng * (eps * select(-1.0, 1.0, dot(s.ng, wi) > 0.0));
      let h = closest(o, wi);
      if (h.kind < 0) { break; }   // a ray that is not finite (see finite3): the path ends
      if (h.kind == 0) { Lo += thr * skyRadiance(wi, altKm); break; }
      P = o + wi * h.t; V = -wi;
      // From here on the path leaves from a surface it hit: skip that triangle, and push off by eps along the geometric
      // normal where the surface is a solid (trees: not pushed; the skipped triangle is enough for a card).
      tMinG = 2e-4; selfInst = 0xfffffffeu; selfTri = 0xfffffffeu;
      if (h.kind == 1) { s = triSurf(h); eps = 1e-3; selfInst = 0xfffffffdu; selfTri = h.tri; }
      else if (h.kind == 4) { s = bldSurf(h, P, V); eps = 0.01; selfInst = NONE; selfTri = h.tri; }
      else if (h.kind == 5) { s = treeSurf(h, V); eps = 0.0; selfInst = h.inst; selfTri = h.tri; }
      else if (h.kind == 6) { s = modSurf(h, P, V); eps = select(0.01, 0.0, s.mat == ${MAT.foliage}); selfInst = MOD_SELF | h.inst; selfTri = h.tri; }
      else if (h.kind == 2) { s = hfSurf(h0T, a0T, n0T, U.hf0, P); eps = 0.05; }
      else { s = hfSurf(h1T, a1T, n1T, U.hf1, P); eps = 0.8; }
      if (U.cfg2.x > 2.5) { s.albedo = vec3f(0.18); s.metal = 0.0; s.coat = 0.0; }
    }
    // The primary segment's air: exactly the lighting pass's (so the two frames differ in surface transport only).
    let ap = apLut(apT, lin, uv, dist);
    let far = smoothstep(6000.0, 20000.0, dist);
    let skyL = skyLut(skyT, linWrap, normalize(vec3f(dir.x, max(dir.y, 0.004), dir.z)), altKm) * E0;
    let inscat = mix(ap.rgb * E0, skyL * (1.0 - ap.a), far);
    c = Lo * ap.a + inscat + sunGlare(dir, sun, E0 * sunTrans(transT, lin, altKm, sun.y));
  }
  if (!(c.x >= 0.0 && c.y >= 0.0 && c.z >= 0.0) || max(c.x, max(c.y, c.z)) > 1e12) { c = vec3f(0.0); }
  return vec4f(mix(prev, c, 1.0 / (nAcc + 1.0)), 1.0);
}`;

export const WGSL = { bake: FULLSCREEN_VS + BAKE_FS, max: FULLSCREEN_VS + MAX_FS, resolve: FULLSCREEN_VS + RESOLVE_FS, trace: FULLSCREEN_VS + PT_FS + MOD_STUB };

/**
 * A BVH over triangles by binned surface-area heuristic (Wald 2007, "On fast Construction of SAH-based Bounding Volume
 * Hierarchies", 16 bins). `P`: 9 floats a triangle. Returns { nodes: Float32Array (8 a node: min xyz, left child or
 * first triangle; max xyz, triangle count or 0), order: Uint32Array (triangles in leaf order), count }.
 * `leafMax`: the most primitives a leaf may hold (6 for triangles; 2 for a TLAS, where a primitive is a whole BLAS).
 */
export function buildBvh(P, n, leafMax = 6) {
  const cen = new Float32Array(n * 3), lo = new Float32Array(n * 3), hi = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) {
    const a = P[i * 9 + k], b = P[i * 9 + 3 + k], c = P[i * 9 + 6 + k];
    lo[i * 3 + k] = Math.min(a, b, c); hi[i * 3 + k] = Math.max(a, b, c); cen[i * 3 + k] = (lo[i * 3 + k] + hi[i * 3 + k]) / 2;
  }
  const order = new Uint32Array(n); for (let i = 0; i < n; i++) order[i] = i;
  const nodes = new Float32Array(Math.max(2, 2 * n) * 8);
  let used = 1;
  const BINS = 16, bc = new Int32Array(BINS), bl = new Float32Array(BINS * 3), bh = new Float32Array(BINS * 3), right = new Float32Array(BINS);
  const area = (a, b) => { const x = Math.max(b[0] - a[0], 0), y = Math.max(b[1] - a[1], 0), z = Math.max(b[2] - a[2], 0); return x * y + y * z + z * x; };
  const stack = [[0, 0, n]];
  while (stack.length) {
    const [ni, s, e] = stack.pop(), cnt = e - s;
    const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity], cmn = [Infinity, Infinity, Infinity], cmx = [-Infinity, -Infinity, -Infinity];
    for (let i = s; i < e; i++) { const t = order[i] * 3; for (let k = 0; k < 3; k++) { if (lo[t + k] < mn[k]) mn[k] = lo[t + k]; if (hi[t + k] > mx[k]) mx[k] = hi[t + k]; const c = cen[t + k]; if (c < cmn[k]) cmn[k] = c; if (c > cmx[k]) cmx[k] = c; } }
    nodes.set(mn, ni * 8); nodes.set(mx, ni * 8 + 4);
    const leaf = () => { nodes[ni * 8 + 3] = s; nodes[ni * 8 + 7] = cnt; };
    if (cnt <= 2) { leaf(); continue; }
    let best = Infinity, bAxis = -1, bSplit = 0;
    for (let ax = 0; ax < 3; ax++) {
      const ext = cmx[ax] - cmn[ax]; if (!(ext > 1e-9)) continue;
      bc.fill(0); bl.fill(Infinity); bh.fill(-Infinity);
      const k1 = BINS * (1 - 1e-6) / ext;
      for (let i = s; i < e; i++) { const t = order[i] * 3, b = Math.floor((cen[t + ax] - cmn[ax]) * k1); bc[b]++; for (let k = 0; k < 3; k++) { if (lo[t + k] < bl[b * 3 + k]) bl[b * 3 + k] = lo[t + k]; if (hi[t + k] > bh[b * 3 + k]) bh[b * 3 + k] = hi[t + k]; } }
      let a = [Infinity, Infinity, Infinity], b = [-Infinity, -Infinity, -Infinity], c = 0;
      for (let j = BINS - 1; j > 0; j--) { c += bc[j]; for (let k = 0; k < 3; k++) { a[k] = Math.min(a[k], bl[j * 3 + k]); b[k] = Math.max(b[k], bh[j * 3 + k]); } right[j] = c ? c * area(a, b) : 0; }
      a = [Infinity, Infinity, Infinity]; b = [-Infinity, -Infinity, -Infinity]; c = 0;
      for (let j = 0; j < BINS - 1; j++) {
        c += bc[j]; for (let k = 0; k < 3; k++) { a[k] = Math.min(a[k], bl[j * 3 + k]); b[k] = Math.max(b[k], bh[j * 3 + k]); }
        if (c === 0 || c === cnt) continue;
        const cost = c * area(a, b) + right[j + 1];
        if (cost < best) { best = cost; bAxis = ax; bSplit = j; }
      }
    }
    // Leaf when splitting costs more than testing every triangle (traversal step = one triangle test), up to 6.
    if (bAxis >= 0 && cnt <= leafMax && best + area(mn, mx) >= cnt * area(mn, mx)) { leaf(); continue; }
    let mid;
    if (bAxis < 0) mid = (s + e) >> 1;
    else {
      const ext = cmx[bAxis] - cmn[bAxis], k1 = BINS * (1 - 1e-6) / ext;
      let i = s, j = e - 1;
      while (i <= j) { if (Math.floor((cen[order[i] * 3 + bAxis] - cmn[bAxis]) * k1) <= bSplit) i++; else { const t = order[i]; order[i] = order[j]; order[j] = t; j--; } }
      mid = i; if (mid === s || mid === e) mid = (s + e) >> 1;
    }
    const left = used; used += 2;
    nodes[ni * 8 + 3] = left; nodes[ni * 8 + 7] = 0;
    stack.push([left, s, mid], [left + 1, mid, e]);
  }
  return { nodes: nodes.subarray(0, used * 8), order, count: used };
}

/** The posed aircraft as loose triangles in the body frame (hinged parts turned), without glass or a spinning propeller. */
export function aircraftTriangles(model, fs) {
  const spinning = (fs.rpm ?? 0) > 400;
  const parts = model.parts.filter((p) => !p.transparent && !(spinning && p.name === "prop"));
  // Generation 2 (aircraft/: generated C172): moving parts are posed by model.pose(state) -> { partName: mat4 } (column-
  // major, body frame), and the material index is the first of the four per-vertex ids. Generation 1 (data/aircraft.js):
  // hinges and a per-vertex material array.
  const G2 = model.generation === 2, pose = G2 ? model.pose(fs) : null;
  let n = 0; for (const p of parts) n += p.indices.length / 3;
  const P = new Float32Array(n * 9), Nn = new Float32Array(n * 9), M = new Uint8Array(n);
  let t = 0;
  for (const p of parts) {
    const H = G2 ? pose[p.name] ?? null : p.hinge ? hingeMatrix(p.hinge, fs[p.hinge.kind === "prop" ? "propAngle" : p.hinge.kind] ?? 0) : null;
    const pos = p.positions, nor = p.normals;
    const put = (dst, src, i, o, w) => {
      const x = src[i * 3], y = src[i * 3 + 1], z = src[i * 3 + 2];
      if (!H) { dst[o] = x; dst[o + 1] = y; dst[o + 2] = z; return; }
      dst[o] = H[0] * x + H[4] * y + H[8] * z + H[12] * w; dst[o + 1] = H[1] * x + H[5] * y + H[9] * z + H[13] * w; dst[o + 2] = H[2] * x + H[6] * y + H[10] * z + H[14] * w;
    };
    for (let k = 0; k < p.indices.length; k += 3, t++) {
      for (let c = 0; c < 3; c++) { const i = p.indices[k + c]; put(P, pos, i, t * 9 + c * 3, 1); put(Nn, nor, i, t * 9 + c * 3, 0); }
      M[t] = G2 ? p.ids[p.indices[k] * 4] : p.material[p.indices[k]];
    }
  }
  return { P, N: Nn, M, n };
}

const fr = Math.fround, fract = (x) => x - Math.floor(x);
/** Turn a BVH's local child and first-primitive indices into indices of the shared arrays. */
function rebase(nodes, nodeBase, primBase) {
  for (let i = 0; i < nodes.length; i += 8) nodes[i + 3] += nodes[i + 7] > 0 ? primBase : nodeBase;
}
/** Triangles a node array, each as p0, e1, e2 with the three free w slots; for the GPU arrays. */
function triArrays(P, order, n, w) {
  const T = new Float32Array(n * 12);
  for (let i = 0; i < n; i++) {
    const s = order[i] * 9, d = i * 12;
    for (let a = 0; a < 3; a++) { T[d + a] = P[s + a]; T[d + 4 + a] = P[s + 3 + a] - P[s + a]; T[d + 8 + a] = P[s + 6 + a] - P[s + a]; }
    T[d + 3] = w[order[i] * 3]; T[d + 7] = w[order[i] * 3 + 1]; T[d + 11] = w[order[i] * 3 + 2];
  }
  return T;
}

/**
 * The world near the aircraft as triangles for the path tracer: a two-level structure over the trees (a BLAS per tree
 * form over its finest mesh, in the form's own unit frame; a TLAS over the tree instances, leaves of at most two) and
 * one BVH over every building's triangles in W (rectangles expanded as scenery.js vsRect does, the polygon mesh as it
 * is). All are binned-SAH BVHs (buildBvh); a two-level structure in the sense of Wald, Benthin, Slusallek 2003,
 * "Distributed Interactive Ray Tracing of Dynamic Scenes" (instances transform the ray, not the geometry).
 *
 * `td` = scenery.traceData(); `forms` = trees.js treeForms(); `rect` = scenery.js rectMesh(); `box` = { O: [x, 0, z]
 * (the frame the arrays are in: W minus O), x0, z0, x1, z1 } in W; `base` = { nodes, tris }: where in the shared
 * arrays these start (the aircraft's part comes first). Trees whose base and buildings whose centre lie in the box
 * (plus a margin: crowns and walls that cross its edge) are taken.
 * Per triangle (12 floats): p0, e1, e2 and in the w slots: trees: kind + 2 x card layer, the card's random number, 0;
 * buildings: roof sRGB as r + 256 g + 65536 b, ground y (or -1e6: "6 m below the point", scenery.js vsPoly), is-roof + 2 x
 * random x 65535. Per triangle 3 normals (w: card u, v as round(u 4095) + 4096 round(v 4095), u already mirrored).
 * Per tree instance (12 floats): base - O, height; xz scale, cos, sin of its turn, form + 0.999 x random; photo colour
 * sRGB r, g, b and albedo scale (0..1).
 */
export function buildScene(td, forms, rect, box, base = { nodes: 0, tris: 0 }) {
  const t0 = performance.now();
  const nodeParts = [], triParts = [], nrmParts = [];
  let nodeAt = base.nodes, triAt = base.tris;
  const [ox, , oz] = box.O;
  const add = (B, T, N) => { const root = nodeAt; rebase(B.nodes, nodeAt, triAt); nodeParts.push(B.nodes); triParts.push(T); nrmParts.push(N); nodeAt += B.count; triAt += T.length / 12; return root; };
  const out = { roots: { bld: -1, tlas: -1, mod: -1, forms: [] }, counts: { trees: 0, formTris: 0, buildings: 0, buildingTris: 0, tlasNodes: 0, modInstances: 0, modFormTris: 0 } };

  // ---- tree forms: one BLAS each, in the form's unit frame (x, z across, y up, height 1) ----
  const formBox = [];
  if (td?.trees) for (const f of forms) {
    const v = f.mesh.vertices, I = f.mesh.indices, n = I.length / 3;
    const P = new Float32Array(n * 9), w = new Float32Array(n * 3), Nv = new Float32Array(n * 9), UV = new Float32Array(n * 3);
    for (let t = 0; t < n; t++) {
      const k0 = I[t * 3] * 10, h = v[k0 + 9], card = v[k0 + 8] > 0.5;
      // The card's layer and mirroring, as trees.js MESH_WGSL vs computes them from the card's random number (f32).
      const layer = f.evergreen ? f.rows.D[2] : Math.floor(fract(fr(h * fr(5.3))) * 3.999);
      const flip = fract(fr(h * fr(7.3))) > 0.5;
      w[t * 3] = (card ? 1 : 0) + 2 * layer; w[t * 3 + 1] = h; w[t * 3 + 2] = 0;
      for (let c = 0; c < 3; c++) {
        const k = I[t * 3 + c] * 10;
        for (let a = 0; a < 3; a++) { P[t * 9 + c * 3 + a] = v[k + a]; Nv[t * 9 + c * 3 + a] = v[k + 3 + a]; }
        const u = flip ? 1 - v[k + 6] : v[k + 6];
        UV[t * 3 + c] = Math.round(Math.min(1, Math.max(0, u)) * 4095) + 4096 * Math.round(Math.min(1, Math.max(0, v[k + 7])) * 4095);
      }
    }
    const B = buildBvh(P, n), T = triArrays(P, B.order, n, w), N = new Float32Array(n * 12);
    for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) { const s = B.order[i]; N.set([Nv[s * 9 + c * 3], Nv[s * 9 + c * 3 + 1], Nv[s * 9 + c * 3 + 2], UV[s * 3 + c]], i * 12 + c * 4); }
    formBox.push([B.nodes[0], B.nodes[1], B.nodes[2], B.nodes[4], B.nodes[5], B.nodes[6]]);
    out.roots.forms.push(add(B, T, N));
    out.counts.formTris += n;
  }

  // ---- buildings: one BVH over their triangles, in W - O ----
  const BP = [], BW = [];
  const inBox = (x, z, m) => x >= box.x0 - m && x <= box.x1 + m && z >= box.z0 - m && z <= box.z1 + m;
  const tri = (p, q, r, w0, w1, w2) => {
    const e1 = [q[0] - p[0], q[1] - p[1], q[2] - p[2]], e2 = [r[0] - p[0], r[1] - p[1], r[2] - p[2]];
    const cx = e1[1] * e2[2] - e1[2] * e2[1], cy = e1[2] * e2[0] - e1[0] * e2[2], cz = e1[0] * e2[1] - e1[1] * e2[0];
    if (Math.hypot(cx, cy, cz) < 1e-4) return;   // degenerate (a flat roof's gable ends)
    BP.push(p[0] - ox, p[1], p[2] - oz, q[0] - ox, q[1], q[2] - oz, r[0] - ox, r[1], r[2] - oz); BW.push(w0, w1, w2);
  };
  const R = td?.buildings?.rects;
  if (R?.instances) {
    const RI = R.instances, RC = R.colours, rp = rect.positions, ri = rect.indices;
    for (let s = 0; s < R.count; s++) {
      const o = s * 12;
      if (!inBox(RI[o], RI[o + 2], 30)) continue;
      const [x, gy, z, hl, hw, eave, ridge, yaw, kind, rnd, , skirt] = RI.subarray(o, o + 12);
      // scenery.js vsRect, line for line.
      const u = [Math.cos(yaw), 0, -Math.sin(yaw)], vv = [-Math.sin(yaw), 0, -Math.cos(yaw)];
      const at = (k) => {
        const px = rp[k * 4], py = rp[k * 4 + 1], tier = rp[k * 4 + 2];
        let along = px * hl, across = py * hw, y = gy - skirt;
        if (tier > 0.5) y = gy + eave;
        if (tier > 1.5) {
          y = gy + ridge;
          if (kind > 2.5) across = hw; else if (kind > 1.5) along = px * Math.max(hl - hw, 0); else if (kind < 0.5) { y = gy + eave; across = py * hw; }
        }
        return [x + u[0] * along + vv[0] * across, y, z + u[2] * along + vv[2] * across];
      };
      const rgb = RC[s * 4] + 256 * RC[s * 4 + 1] + 65536 * RC[s * 4 + 2], q = Math.round(rnd * 65535);
      for (let t = 0; t < ri.length; t += 3) tri(at(ri[t]), at(ri[t + 1]), at(ri[t + 2]), rgb, gy, (rp[ri[t] * 4 + 3] > 0.5 ? 1 : 0) + 2 * q);
      out.counts.buildings++;
    }
  }
  const Pm = td?.buildings?.polygons;
  if (Pm?.positions) {
    const pp = Pm.positions, pc = Pm.colours, pf = Pm.flags, pi = Pm.indices;
    for (const c of Pm.chunks) {
      const b = c.bounds;
      if (b[3] < box.x0 - 30 || b[0] > box.x1 + 30 || b[5] < box.z0 - 30 || b[2] > box.z1 + 30) continue;
      for (let t = c.firstIndex; t < c.firstIndex + c.indexCount; t += 3) {
        const [a, bb, cc] = [pi[t], pi[t + 1], pi[t + 2]];
        if (!inBox((pp[a * 3] + pp[bb * 3] + pp[cc * 3]) / 3, (pp[a * 3 + 2] + pp[bb * 3 + 2] + pp[cc * 3 + 2]) / 3, 30)) continue;
        const r = pc[a * 4] / 255, g = pc[a * 4 + 1] / 255;   // scenery.js vsPoly: the random number from the colour
        tri([pp[a * 3], pp[a * 3 + 1], pp[a * 3 + 2]], [pp[bb * 3], pp[bb * 3 + 1], pp[bb * 3 + 2]], [pp[cc * 3], pp[cc * 3 + 1], pp[cc * 3 + 2]],
          pc[a * 4] + 256 * pc[a * 4 + 1] + 65536 * pc[a * 4 + 2], -1e6, (pf[a] ? 1 : 0) + 2 * Math.round(fract(r * 7 + g * 3) * 65535));
      }
    }
  }
  if (BW.length) {
    const n = BW.length / 3, P = Float32Array.from(BP), w = Float32Array.from(BW);
    const B = buildBvh(P, n), T = triArrays(P, B.order, n, w), N = new Float32Array(n * 12);
    for (let i = 0; i < n; i++) {   // the face normal (scenery.js shades buildings flat)
      const d = i * 12, e1 = T.subarray(d + 4, d + 7), e2 = T.subarray(d + 8, d + 11);
      const nx = e1[1] * e2[2] - e1[2] * e2[1], ny = e1[2] * e2[0] - e1[0] * e2[2], nz = e1[0] * e2[1] - e1[1] * e2[0], l = Math.hypot(nx, ny, nz);
      for (let c = 0; c < 3; c++) N.set([nx / l, ny / l, nz / l, 0], d + c * 4);
    }
    out.roots.bld = add(B, T, N);
    out.counts.buildingTris = n;
  }

  // ---- the trees' TLAS: each instance's box is its form's BLAS box through its transform ----
  const TI = td?.trees;
  let inst = new Float32Array(12);
  if (TI?.count && formBox.length) {
    const I = TI.inst, C = TI.tcol, sel = [];
    for (let k = 0; k < TI.count; k++) if (inBox(I[k * 8], I[k * 8 + 2], 12)) sel.push(k);
    const n = sel.length, P = new Float32Array(n * 9), X = new Float32Array(n * 12);
    sel.forEach((k, j) => {
      const ax = I[k * 8], ay = I[k * 8 + 1], az = I[k * 8 + 2], H = I[k * 8 + 3], Rr = I[k * 8 + 4], rnd = I[k * 8 + 6], f = I[k * 8 + 7];
      // trees.js treeOf: as tall as measured, as wide as measured within 0.7 to 1.45 of the form.
      const S = H * Math.min(1.45, Math.max(0.7, Rr / (forms[f].rows.A[3] * H))), ang = rnd * 2 * Math.PI, c = Math.cos(ang), s = Math.sin(ang);
      const fb = formBox[f], lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
      for (let q = 0; q < 8; q++) {
        const x = fb[q & 1 ? 3 : 0], y = fb[q & 2 ? 4 : 1], z = fb[q & 4 ? 5 : 2];
        const W = [ax - ox + S * (c * x - s * z), ay + H * y, az - oz + S * (s * x + c * z)];
        for (let a = 0; a < 3; a++) { lo[a] = Math.min(lo[a], W[a]); hi[a] = Math.max(hi[a], W[a]); }
      }
      P.set([...lo, ...hi, ...hi], j * 9);
      X.set([ax - ox, ay, az - oz, H, S, c, s, f + 0.999 * rnd, C[k * 4] / 255, C[k * 4 + 1] / 255, C[k * 4 + 2] / 255, C[k * 4 + 3] / 255], j * 12);
    });
    if (n) {
      const B = buildBvh(P, n, 2);
      inst = new Float32Array(n * 12);
      for (let i = 0; i < n; i++) inst.set(X.subarray(B.order[i] * 12, B.order[i] * 12 + 12), i * 12);
      const root = nodeAt; rebase(B.nodes, nodeAt, 0); nodeParts.push(B.nodes); nodeAt += B.count;
      out.roots.tlas = root; out.counts.trees = n; out.counts.tlasNodes = B.count;
    }
  }
  // ---- a module's instanced geometry (README "Reference mode": a module's trace()) ----
  // One BLAS per form in the form's own frame; a TLAS over the instances whose origin lies in the box (plus the
  // module's margin), each with the inverse of its map (scene frame W - O -> form) for the shader.
  const MT = td?.mod;
  let minst = new Float32Array(20);
  if (MT?.forms?.length && (MT.instances?.length || MT.instancesIn)) {
    const mroots = [], mbox = [];
    for (const f of MT.forms) {
      const I = f.indices, n = I.length / 3, pos = f.positions, nor = f.normals, uv = f.uvs, at = f.triAttr;
      const P = new Float32Array(n * 9), w = new Float32Array(n * 3), Nv = new Float32Array(n * 9), UV = new Float32Array(n * 3);
      for (let t = 0; t < n; t++) {
        w[t * 3] = at ? at[t] : 0;
        for (let c = 0; c < 3; c++) {
          const k = I[t * 3 + c];
          for (let a = 0; a < 3; a++) { P[t * 9 + c * 3 + a] = pos[k * 3 + a]; Nv[t * 9 + c * 3 + a] = nor ? nor[k * 3 + a] : 0; }
          if (uv) UV[t * 3 + c] = Math.round(Math.min(1, Math.max(0, uv[k * 2])) * 4095) + 4096 * Math.round(Math.min(1, Math.max(0, uv[k * 2 + 1])) * 4095);
        }
      }
      const B = buildBvh(P, n), T = triArrays(P, B.order, n, w), N = new Float32Array(n * 12);
      for (let i = 0; i < n; i++) {
        const s0 = B.order[i];
        let nx = 0, ny = 0, nz = 0;
        if (!nor) { const d = i * 12; nx = T[d + 5] * T[d + 10] - T[d + 6] * T[d + 9]; ny = T[d + 6] * T[d + 8] - T[d + 4] * T[d + 10]; nz = T[d + 4] * T[d + 9] - T[d + 5] * T[d + 8]; const l = Math.hypot(nx, ny, nz) || 1; nx /= l; ny /= l; nz /= l; }
        for (let c = 0; c < 3; c++) N.set(nor ? [Nv[s0 * 9 + c * 3], Nv[s0 * 9 + c * 3 + 1], Nv[s0 * 9 + c * 3 + 2], UV[s0 * 3 + c]] : [nx, ny, nz, UV[s0 * 3 + c]], i * 12 + c * 4);
      }
      mbox.push([B.nodes[0], B.nodes[1], B.nodes[2], B.nodes[4], B.nodes[5], B.nodes[6]]);
      mroots.push(add(B, T, N));
      out.counts.modFormTris += n;
    }
    // A module that streams (its instances depend on where the box is) gives instancesIn(box) instead of fixed arrays.
    const got = MT.instancesIn ? MT.instancesIn(box) : MT;
    const X = got.instances, FI = got.instanceForm, margin = MT.margin ?? 30, sel = [];
    for (let k = 0; k < FI.length; k++) if (inBox(X[k * 16 + 3], X[k * 16 + 11], margin)) sel.push(k);
    const n = sel.length, P = new Float32Array(n * 9), R = new Float32Array(n * 20);
    sel.forEach((k, j) => {
      const o = k * 16, f = FI[k];
      // A (3x4, row-major, form -> W); in the scene frame the translation is t - O.
      const a = X[o], b = X[o + 1], c = X[o + 2], d = X[o + 4], e = X[o + 5], g = X[o + 6], h = X[o + 8], i = X[o + 9], l = X[o + 10];
      const tx = X[o + 3] - ox, ty = X[o + 7], tz = X[o + 11] - oz;
      const det = a * (e * l - g * i) - b * (d * l - g * h) + c * (d * i - e * h), id = 1 / det;
      const inv = [(e * l - g * i) * id, (c * i - b * l) * id, (b * g - c * e) * id, (g * h - d * l) * id, (a * l - c * h) * id, (c * d - a * g) * id, (d * i - e * h) * id, (b * h - a * i) * id, (a * e - b * d) * id];
      for (let r = 0; r < 3; r++) R.set([inv[r * 3], inv[r * 3 + 1], inv[r * 3 + 2], -(inv[r * 3] * tx + inv[r * 3 + 1] * ty + inv[r * 3 + 2] * tz)], j * 20 + r * 4);
      R.set([X[o + 12], X[o + 13], X[o + 14], X[o + 15], mroots[f], f, 0, 0], j * 20 + 12);
      const fb = mbox[f], lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
      for (let q = 0; q < 8; q++) {
        const x = fb[q & 1 ? 3 : 0], y = fb[q & 2 ? 4 : 1], z = fb[q & 4 ? 5 : 2];
        const W = [a * x + b * y + c * z + tx, d * x + e * y + g * z + ty, h * x + i * y + l * z + tz];
        for (let s1 = 0; s1 < 3; s1++) { lo[s1] = Math.min(lo[s1], W[s1]); hi[s1] = Math.max(hi[s1], W[s1]); }
      }
      P.set([...lo, ...hi, ...hi], j * 9);
    });
    if (n) {
      const B = buildBvh(P, n, 2);
      minst = new Float32Array(n * 20);
      for (let j = 0; j < n; j++) minst.set(R.subarray(B.order[j] * 20, B.order[j] * 20 + 20), j * 20);
      const root = nodeAt; rebase(B.nodes, nodeAt, 0); nodeParts.push(B.nodes); nodeAt += B.count;
      out.roots.mod = root; out.counts.modInstances = n;
    }
  }
  out.minst = minst;
  const cat = (parts) => { const L = parts.reduce((s, p) => s + p.length, 0), A = new Float32Array(Math.max(L, 8)); let o = 0; for (const p of parts) { A.set(p, o); o += p.length; } return A; };
  out.nodes = cat(nodeParts); out.tris = cat(triParts); out.nrms = cat(nrmParts); out.inst = inst;
  out.nodeCount = nodeAt - base.nodes; out.triCount = triAt - base.tris;
  out.bytes = out.nodes.byteLength + out.tris.byteLength + out.nrms.byteLength + inst.byteLength + minst.byteLength;
  out.ms = performance.now() - t0;
  return out;
}

/**
 * `scene`: scenery.js traceData() (trees as drawn, buildings), or null: then trees and buildings stay in both height
 * fields, as before triangles were traced.
 */
/**
 * The scenery trees (trees.js) offered through the module trace interface, for testing that interface against the
 * native tree path (`?ptmod=trees`: the same forms, instances and cut-out, a plain material). README "Reference mode".
 */
export function treesAsModuleTrace(td) {
  const T = td?.trees; if (!T?.count) return null;
  const forms = treeForms().map((f) => {
    const v = f.mesh.vertices, I = f.mesh.indices, nv = v.length / 10, n = I.length / 3;
    const positions = new Float32Array(nv * 3), normals = new Float32Array(nv * 3), uvs = new Float32Array(nv * 2), triAttr = new Float32Array(n);
    for (let k = 0; k < nv; k++) { positions.set([v[k * 10], v[k * 10 + 1], v[k * 10 + 2]], k * 3); normals.set([v[k * 10 + 3], v[k * 10 + 4], v[k * 10 + 5]], k * 3); uvs.set([v[k * 10 + 6], v[k * 10 + 7]], k * 2); }
    for (let t = 0; t < n; t++) {
      const k0 = I[t * 3] * 10, h = v[k0 + 9], card = v[k0 + 8] > 0.5;
      const layer = f.evergreen ? f.rows.D[2] : Math.floor(fract(fr(h * fr(5.3))) * 3.999);
      triAttr[t] = (card ? 1 : 0) + 2 * layer;   // (the native path also mirrors u per card; not here)
    }
    return { positions, normals, uvs, indices: I, triAttr, A: f.rows.A[3] };
  });
  const I = T.inst, instances = new Float32Array(T.count * 16), instanceForm = new Uint32Array(T.count);
  for (let k = 0; k < T.count; k++) {
    const ax = I[k * 8], ay = I[k * 8 + 1], az = I[k * 8 + 2], H = I[k * 8 + 3], Rr = I[k * 8 + 4], rnd = I[k * 8 + 6], f = I[k * 8 + 7];
    const S = H * Math.min(1.45, Math.max(0.7, Rr / (forms[f].A * H))), ang = rnd * 2 * Math.PI, c = Math.cos(ang), s = Math.sin(ang);
    instances.set([S * c, 0, -S * s, ax, 0, H, 0, ay, S * s, 0, S * c, az, T.tcol[k * 4] / 255, T.tcol[k * 4 + 1] / 255, T.tcol[k * 4 + 2] / 255, T.tcol[k * 4 + 3] / 255], k * 16);
    instanceForm[k] = f;
  }
  const L = T.cards?.levels?.[0];
  const data = L ? (() => { const d = new Uint8Array(L.reduce((a, x) => a + x.length, 0)); let o = 0; for (const x of L) { d.set(x, o); o += x.length; } return new Uint32Array(d.buffer); })() : new Uint32Array(8);
  const wgsl = /* wgsl */`
fn modCard(uv: vec2f, layer: u32) -> f32 {
  let x = clamp(vec2i(uv * 256.0), vec2i(0), vec2i(255));
  return unpack4x8unorm(modData[layer * 65536u + u32(x.y * 256 + x.x)]).a;
}
fn mod_opaque(attr: f32, uv: vec2f) -> bool {
  let code = u32(attr);
  if ((code & 1u) == 0u) { return true; }
  return modCard(uv, code >> 1u) >= 0.5;
}
fn mod_surface(m: ModHit) -> Surf {
  var s: Surf; s.N = m.N; s.ng = m.ng; s.metal = 0.0; s.f0cut = 0.0; s.coat = 0.0; s.emis = vec3f(0.0); s.param = 0.0;
  if ((u32(m.attr) & 1u) == 0u) { s.albedo = vec3f(0.12, 0.09, 0.07); s.rough = 0.9; s.mat = ${MAT.default}; return s; }
  if (dot(s.N, m.V) < 0.0) { s.N = -s.N; }
  s.albedo = pow(m.inst.rgb, vec3f(2.2)) * m.inst.a; s.rough = 0.94; s.mat = ${MAT.foliage}; s.param = 0.5;
  return s;
}`;
  return { forms, instances, instanceForm, data, wgsl, margin: 12 };
}

export async function createPathTracer(gpu, frameBuffer, topFrames, atmo, model, GB, scene = null, modTrace = null) {
  const { device } = gpu;
  const U = GPUBufferUsage, VIS = GPUShaderStage.FRAGMENT;
  const texE = (binding, sampleType = "float", viewDimension = "2d") => ({ binding, visibility: VIS, texture: { sampleType, viewDimension } });
  const bgl0 = device.createBindGroupLayout({ entries: [
    { binding: 0, visibility: VIS, buffer: {} }, { binding: 1, visibility: VIS, buffer: {} },
    texE(2, "depth"), texE(3), texE(4), texE(5), texE(6), texE(7),
    { binding: 8, visibility: VIS, sampler: {} }, { binding: 9, visibility: VIS, sampler: {} },
    texE(10, "unfilterable-float"), texE(11, "float", "3d")] });
  const stor = (binding) => ({ binding, visibility: VIS, buffer: { type: "read-only-storage" } });
  const bgl1 = device.createBindGroupLayout({ entries: [stor(0), stor(1), stor(2), stor(3),
    texE(4, "unfilterable-float"), texE(5, "unfilterable-float"), texE(6), texE(7), texE(8, "unfilterable-float"), texE(9, "unfilterable-float"), texE(10), texE(11), stor(12), stor(13), stor(14), stor(15)] });
  const fsPipe = async (label, code, targets, layout, entry = "fs") => {
    const module = await shader(gpu, label, FULLSCREEN_VS + code);
    return device.createRenderPipeline({ label, layout: device.createPipelineLayout({ bindGroupLayouts: layout }),
      vertex: { module, entryPoint: "vsFull" }, fragment: { module, entryPoint: entry, targets: targets.map((format) => ({ format })) }, primitive: { topology: "triangle-list" } });
  };
  const pTrace = await fsPipe("pt trace", PT_FS + (modTrace?.wgsl ?? MOD_STUB), ["rgba32float"], [bgl0, bgl1]);
  const bglRes = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: VIS, buffer: {} }, texE(1, "unfilterable-float")] });
  const pResolve = await fsPipe("pt resolve", RESOLVE_FS, ["rgba16float"], [bglRes]);
  const bglBake = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: VIS, buffer: {} }, texE(1, "depth"), texE(2)] });
  const pBake = await fsPipe("pt bake", BAKE_FS, ["r32float", "rgba8unorm"], [bglBake]);
  const bglMax = device.createBindGroupLayout({ entries: [texE(0, "unfilterable-float")] });
  const pMaxFirst = await fsPipe("pt max0", MAX_FS, ["r32float"], [bglMax], "first");
  const pMaxNext = await fsPipe("pt max", MAX_FS, ["r32float"], [bglMax], "next");

  // ---- the top-down captures ----
  const scratch = { color: GB.map((f, k) => tex(gpu, "pt top g" + k, f, HF_N, HF_N, "rso")), depth: tex(gpu, "pt top depth", "depth32float", HF_N, HF_N, "rs") };
  const scratchViews = { color: scratch.color.map((t) => t.createView()), depth: scratch.depth.createView() };
  const fields = HF_LEVELS.map((L, k) => {
    const h = tex(gpu, "pt height" + k, "r32float", HF_N, HF_N, "rs"), mx = tex(gpu, "pt max" + k, "r32float", HF_N, HF_N, "rs", { mips: TOP + 1 });
    const a = tex(gpu, "pt albedo" + k, GB[0], HF_N, HF_N, "sc"), nm = tex(gpu, "pt normal" + k, "rgba8unorm", HF_N, HF_N, "rs");
    const ub = device.createBuffer({ size: 32, usage: U.UNIFORM | U.COPY_DST });
    const hView = h.createView();
    return { ...L, k, h, mx, a, nm, ub, hView, nmView: nm.createView(), aView: a.createView(), mxView: mx.createView(),
      mips: Array.from({ length: TOP + 1 }, (_, m) => mx.createView({ baseMipLevel: m, mipLevelCount: 1 })),
      bake: device.createBindGroup({ layout: bglBake, entries: [{ binding: 0, resource: { buffer: ub } }, { binding: 1, resource: scratchViews.depth }, { binding: 2, resource: scratchViews.color[1] }] }),
      key: "", valid: false, origin: [0, 0], yRef: 0 };
  });
  for (const f of fields) f.maxGroups = f.mips.map((_, m) => device.createBindGroup({ layout: bglMax, entries: [{ binding: 0, resource: m === 0 ? f.hView : f.mips[m - 1] }] }));

  /**
   * Draw one field: `world(pass, alt, planes, terrainOnly)` draws terrain and scenery (or the terrain alone) into a
   * G-buffer pass with frame buffer `alt` (renderer.js). `FU` is the frame uniform's contents this frame; `eye` the
   * camera; `centre` what the field is about. The near field's box is the box whose trees and buildings are traced as
   * triangles: they are built here when it moves, and left out of its capture.
   */
  function capture(enc, f, FU, eye, centre, groundAt, world) {
    const r = f.cell * HF_N / 2;
    const cx = Math.round(centre[0] / f.snap) * f.snap, cz = Math.round(centre[2] / f.snap) * f.snap;
    if (f.k === 0) placeScene(cx, cz, r);
    // Height bounds from the ground under the box (nothing about the relief is assumed), with room for trees and roofs.
    let gLo = Infinity, gHi = -Infinity;
    for (let j = 0; j <= 24; j++) for (let i = 0; i <= 24; i++) { const g = groundAt(cx - r + 2 * r * i / 24, cz - r + 2 * r * j / 24); if (g < gLo) gLo = g; if (g > gHi) gHi = g; }
    const far = Math.hypot(cx - eye[0], cz - eye[2]) + r * 1.5;
    const yBot = gLo - eye[1] - 60 - far * far / (2 * 6371000), yTop = gHi - eye[1] + 150;
    const view = m4.viewFromBasis([1, 0, 0], [0, 0, -1], [0, 1, 0]);
    const tr = m4.identity(); tr[12] = -(cx - eye[0]); tr[14] = -(cz - eye[2]);
    const M = m4.mul(m4.ortho(-r, r, -r, r, -yTop, -yBot), m4.mul(view, tr));
    const sf = new Float32Array(FU); sf.set(M, 0); sf.set(m4.invert(M), 16); sf.set(M, 32); sf.set(M, 48);
    sf.set([HF_N, HF_N, 1 / HF_N, 1 / HF_N], 96); sf.set([0, 0, 0, 0], 100);
    device.queue.writeBuffer(topFrames[f.k], 0, sf);
    device.queue.writeBuffer(f.ub, 0, new Float32Array([yBot, yTop, 0, f.cell, cx - r - eye[0], cz - r - eye[2], 0, 0]));
    f.origin = [cx - r, cz - r]; f.yRef = eye[1];
    const pass = enc.beginRenderPass({
      colorAttachments: scratchViews.color.map((view) => ({ view, loadOp: "clear", storeOp: "store", clearValue: [0, 0, 0, 0] })),
      depthStencilAttachment: { view: scratchViews.depth, depthLoadOp: "clear", depthStoreOp: "store", depthClearValue: 0 } });
    world(pass, f.k, [[1, 0, 0, -(cx - r)], [-1, 0, 0, cx + r], [0, 0, 1, -(cz - r)], [0, 0, -1, cz + r]], f.k === 0 && !!sc);
    pass.end();
    const run = (pipe, group, views) => {
      const p = enc.beginRenderPass({ colorAttachments: views.map((view) => ({ view, loadOp: "clear", storeOp: "store" })) });
      p.setPipeline(pipe); p.setBindGroup(0, group); p.draw(3); p.end();
    };
    run(pBake, f.bake, [f.hView, f.nmView]);
    enc.copyTextureToTexture({ texture: scratch.color[0] }, { texture: f.a }, [HF_N, HF_N]);
    for (let m = 0; m <= TOP; m++) run(m === 0 ? pMaxFirst : pMaxNext, f.maxGroups[m], [f.mips[m]]);
    f.valid = true;
  }

  // ---- the aircraft ----
  const materials = new Float32Array(model.materials.length * 8);
  model.materials.forEach((m, k) => {
    // Generation 1: clearcoat and an emissive colour (x 4000 cd/m^2). Generation 2 (aircraft/c172/materials.js): coat
    // strength and roughness as given; its emissive levels are "when lit" (the lamps' switches), not traced here.
    const coat = m.coat ?? m.clearcoat ?? 0, paint = coat > 0;
    const emissive = Array.isArray(m.emissive) ? Math.max(...m.emissive) * 4000 : 0;
    materials.set([...m.baseColor, m.metallic ?? 0, model.generation === 2 ? m.roughness ?? 0.5 : paint ? 0.38 : m.roughness ?? 0.5, paint ? 1 : 0, emissive, 0], k * 8);
  });
  const buf = (data, usage) => { const b = device.createBuffer({ size: Math.max(32, data.byteLength), usage: usage | U.COPY_DST }); device.queue.writeBuffer(b, 0, data); return b; };
  const matBuf = buf(materials, U.STORAGE);
  // The shared triangle arrays: the aircraft's part first, sized for every opaque triangle (the propeller included), then
  // the scene's. A new pose rewrites the aircraft's part in place; a new box rebuilds the whole arrays.
  const AC_TRIS = aircraftTriangles(model, { rpm: 0 }).n, AC_NODES = Math.max(2, 2 * AC_TRIS);
  let bvh = { nodes: new Float32Array(16), tris: new Float32Array(12), nrms: new Float32Array(12), key: "", at: -1e9, n: 0 };
  let sc = null, scKey = "", scError = null;
  const forms = scene?.trees ? treeForms() : [];
  const modBuf = buf(modTrace?.data ?? new Uint32Array(8), U.STORAGE);
  if (scene && modTrace) scene = { ...scene, mod: modTrace }; else if (modTrace) scene = { mod: modTrace };
  // The cards' finest level, all layers, one u32 (rgba8) a texel.
  const cardsBuf = (() => {
    const L = scene?.trees?.cards?.levels?.[0];
    if (!L) return buf(new Uint32Array(8), U.STORAGE);
    const d = new Uint8Array(L.reduce((s, x) => s + x.length, 0)); let o = 0;
    for (const x of L) { d.set(x, o); o += x.length; }
    return buf(d, U.STORAGE);
  })();
  let G = null, group1 = null;
  const writeAircraft = () => { device.queue.writeBuffer(G.nodes, 0, bvh.nodes); device.queue.writeBuffer(G.tris, 0, bvh.tris); device.queue.writeBuffer(G.nrms, 0, bvh.nrms); };
  function upload() {
    if (G) for (const b of [G.nodes, G.tris, G.nrms, G.inst, G.minst]) b.destroy();
    const mk = (bytes) => device.createBuffer({ size: Math.max(32, bytes), usage: U.STORAGE | U.COPY_DST });
    G = { nodes: mk((AC_NODES + (sc?.nodeCount ?? 0)) * 32), tris: mk((AC_TRIS + (sc?.triCount ?? 0)) * 48), nrms: mk((AC_TRIS + (sc?.triCount ?? 0)) * 48), inst: sc ? buf(sc.inst, U.STORAGE) : mk(48), minst: sc ? buf(sc.minst, U.STORAGE) : mk(80) };
    writeAircraft();
    if (sc) { device.queue.writeBuffer(G.nodes, AC_NODES * 32, sc.nodes, 0, sc.nodeCount * 8); device.queue.writeBuffer(G.tris, AC_TRIS * 48, sc.tris, 0, sc.triCount * 12); device.queue.writeBuffer(G.nrms, AC_TRIS * 48, sc.nrms, 0, sc.triCount * 12); }
    group1 = device.createBindGroup({ layout: bgl1, entries: [{ binding: 0, resource: { buffer: G.nodes } }, { binding: 1, resource: { buffer: G.tris } }, { binding: 2, resource: { buffer: G.nrms } }, { binding: 3, resource: { buffer: matBuf } },
      ...fields.flatMap((f, k) => [{ binding: 4 + k * 4, resource: f.hView }, { binding: 5 + k * 4, resource: f.mxView }, { binding: 6 + k * 4, resource: f.aView }, { binding: 7 + k * 4, resource: f.nmView }]),
      { binding: 12, resource: { buffer: G.inst } }, { binding: 13, resource: { buffer: cardsBuf } }, { binding: 14, resource: { buffer: G.minst } }, { binding: 15, resource: { buffer: modBuf } }] });
  }
  upload();
  /** The scene's triangles for the near field's box (centre cx, cz; half side r), when the box moved. A failure leaves the trees and buildings in the height fields. */
  function placeScene(cx, cz, r) {
    if (!scene || scError) return;
    const key = cx + "," + cz + "," + r;
    if (key === scKey) return;
    scKey = key;
    try {
      sc = buildScene(scene, forms, rectMesh(), { O: [cx, 0, cz], x0: cx - r, z0: cz - r, x1: cx + r, z1: cz + r }, { nodes: AC_NODES, tris: AC_TRIS });
      if (sc.nodeCount + AC_NODES >= 1 << 24 || sc.triCount + AC_TRIS >= 1 << 24) throw new Error("the scene's indices pass 2^24 (f32 storage)");
    } catch (e) { sc = null; scError = String(e); console.warn("reference mode: trees and buildings stay in the height fields:", e); }
    upload();
  }
  const poseKey = (fs) => model.generation === 2
    ? Object.values(model.pose(fs)).map((m) => Array.from(m, (x) => x.toFixed(3)).join()).join() + ((fs.rpm ?? 0) > 400)
    : model.parts.filter((p) => p.hinge).map((p) => (fs[p.hinge.kind === "prop" ? "propAngle" : p.hinge.kind] ?? 0).toFixed(3)).join() + ((fs.rpm ?? 0) > 400);
  function poseAircraft(fs) {
    const key = poseKey(fs), now = performance.now();
    if (key === bvh.key || now - bvh.at < 1000) return false;   // at most one build a second while something moves
    const t0 = performance.now();
    const T = aircraftTriangles(model, fs), B = buildBvh(T.P, T.n);
    const tris = new Float32Array(T.n * 12), nrms = new Float32Array(T.n * 12);
    for (let i = 0; i < T.n; i++) {
      const s = B.order[i] * 9, d = i * 12;
      tris[d] = T.P[s]; tris[d + 1] = T.P[s + 1]; tris[d + 2] = T.P[s + 2]; tris[d + 3] = T.M[B.order[i]];
      for (let k = 0; k < 3; k++) { tris[d + 4 + k] = T.P[s + 3 + k] - T.P[s + k]; tris[d + 8 + k] = T.P[s + 6 + k] - T.P[s + k]; }
      for (let c = 0; c < 3; c++) for (let k = 0; k < 3; k++) nrms[d + c * 4 + k] = T.N[s + c * 3 + k];
    }
    bvh = { nodes: B.nodes, tris, nrms, key, at: now, n: T.n, nodeCount: B.count, buildMs: performance.now() - t0 };
    writeAircraft();
    return true;
  }

  // ---- per-output state ----
  const PU = new Float32Array(80), ptBuf = device.createBuffer({ size: PU.byteLength, usage: U.UNIFORM | U.COPY_DST });
  let T = null, n = 0, flip = 0, resetKey = "", fieldKey = "";
  function setTargets(g, hdrView) {
    T?.acc.forEach((t) => t.destroy());
    const acc = [0, 1].map((k) => tex(gpu, "pt mean" + k, "rgba32float", g.w, g.h, "rs")), views = acc.map((t) => t.createView());
    const g0 = views.map((v) => device.createBindGroup({ layout: bgl0, entries: [{ binding: 0, resource: { buffer: frameBuffer } }, { binding: 1, resource: { buffer: ptBuf } },
      { binding: 2, resource: g.depthView }, { binding: 3, resource: g.albedoView }, { binding: 4, resource: g.normalView }, { binding: 5, resource: g.matView },
      { binding: 6, resource: atmo.trans.createView() }, { binding: 7, resource: atmo.sky.createView() }, { binding: 8, resource: atmo.lin }, { binding: 9, resource: atmo.linWrapU },
      { binding: 10, resource: v }, { binding: 11, resource: atmo.ap.createView() }] }));
    const gr = views.map((v) => device.createBindGroup({ layout: bglRes, entries: [{ binding: 0, resource: { buffer: frameBuffer } }, { binding: 1, resource: v }] }));
    T = { acc, views, g0, gr, hdrView }; n = 0;
  }

  return {
    setTargets, fields,
    stats: () => ({ samples: n, triangles: bvh.n, nodes: bvh.nodeCount ?? 0, bvhMs: bvh.buildMs ?? 0, fields: fields.map((f) => ({ cell: f.cell, origin: f.origin, valid: f.valid })),
      scene: sc ? { box: scKey, ...sc.counts, nodes: sc.nodeCount, tris: sc.triCount, MB: +(sc.bytes / 1048576).toFixed(1), buildMs: +sc.ms.toFixed(0), roots: sc.roots } : { error: scError, data: !!scene } }),
    reset() { n = 0; },
    /** Recapture the height fields at the next frame (the world changed: imagery arrived, a module streamed something in). */
    invalidate() { fieldKey = ""; },
    /**
     * One sample: call after the G-buffer pass has been encoded into `enc`. `o` = { FU, eye, fs, S, groundAt, world,
     * worldKey }: the frame uniform's contents, the camera, the aircraft state (or null), the renderer's state (S.ptSpp,
     * S.ptBounces, S.ptView), the two callbacks capture() needs, and a string that changes when the world's data does.
     */
    encode(enc, o) {
      const { FU, eye, fs, S } = o;
      // Anything that changes the picture restarts the mean: the unjittered view, the light, the air, the aircraft.
      let moved = fs ? poseAircraft(fs) : false;
      // The fields (and the near box of traced trees and buildings) are about the camera: what is seen is what must be
      // traced, and a free or photo camera can be kilometres from the aircraft (veg r09: a forest-edge shot whose traced
      // trees stood about the aircraft cast nothing in front of the camera). When the aircraft is within 1 km the
      // midpoint keeps both inside the near box (half side 2 km).
      const near = fs && Math.hypot(fs.posW[0] - eye[0], fs.posW[2] - eye[2]) < 1000;
      const centre = near ? [(fs.posW[0] + eye[0]) / 2, eye[1], (fs.posW[2] + eye[2]) / 2] : eye;
      const fk = fields.map((f) => Math.round(centre[0] / f.snap) + "," + Math.round(centre[2] / f.snap)).join("|") + o.worldKey;
      if (fk !== fieldKey) { fieldKey = fk; for (const f of fields) capture(enc, f, FU, eye, centre, o.groundAt, o.world); moved = true; }
      const key = [Array.from(FU.subarray(48, 64)).map((v) => v.toPrecision(7)).join(), eye.map((v) => v.toFixed(3)).join(), Array.from(FU.subarray(88, 95)).map((v) => v.toPrecision(6)).join(),
        FU[107], FU[122], FU[123].toPrecision(2), fs ? fs.posW.map((v) => v.toFixed(3)).join() + Array.from(fs.bodyToW).map((v) => v.toFixed(5)).join() : "", S.ptBounces, S.ptView].join(";");
      if (key !== resetKey || moved) { resetKey = key; n = 0; }
      const cap = S.ptSpp ?? 512;
      if (n < cap) {
        if (fs) {
          const B = fs.bodyToW, p = [fs.posW[0] - eye[0], fs.posW[1] - eye[1], fs.posW[2] - eye[2]];
          const M = new Float32Array([B[0], B[3], B[6], 0, B[1], B[4], B[7], 0, B[2], B[5], B[8], 0, p[0], p[1], p[2], 1]);
          PU.set(M, 0); PU.set(m4.invert(M), 16);
        }
        fields.forEach((f, k) => {
          PU.set([f.origin[0] - eye[0], f.origin[1] - eye[2], f.cell, HF_N], 32 + k * 8);
          PU.set([f.yRef - eye[1], f.valid ? 1 : 0, 0, 0], 36 + k * 8);
        });
        PU.set([n, S.ptBounces ?? 4, (n * 7919 + 13) % 1000003, fs && bvh.n ? 1 : 0], 48); PU.set([S.ptView ?? 0, 0, 0, 0], 52);
        // The scene's arrays are in W minus O (O = the box's centre at y 0): the camera there, in double precision first.
        const O = sc ? scKey.split(",").map(Number) : [0, 0];
        PU.set([eye[0] - O[0], eye[1], eye[2] - O[1], sc ? 1 : 0], 56);
        PU.set([sc?.roots.bld ?? -1, sc?.roots.tlas ?? -1, sc?.roots.mod ?? -1, 0], 60);
        PU.fill(0, 64, 80); if (sc) PU.set(sc.roots.forms.slice(0, 16), 64);
        device.queue.writeBuffer(ptBuf, 0, PU);
        const pass = enc.beginRenderPass({ colorAttachments: [{ view: T.views[1 - flip], loadOp: "clear", storeOp: "store" }] });
        pass.setPipeline(pTrace); pass.setBindGroup(0, T.g0[flip]); pass.setBindGroup(1, group1); pass.draw(3); pass.end();
        flip = 1 - flip; n++;
      }
      const pass = enc.beginRenderPass({ colorAttachments: [{ view: T.hdrView, loadOp: "clear", storeOp: "store" }] });
      pass.setPipeline(pResolve); pass.setBindGroup(0, T.gr[flip]); pass.draw(3); pass.end();
    },
  };
}
