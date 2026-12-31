// WGSL for the vegetation module: shared structures, wind, the crown's light transport, the GPU cull, tree meshes.
import { FRAME_WGSL } from "../shaders/common.js";
import { GBUF_WGSL } from "../terrain.js";
import { PIGMENT_WGSL } from "./species.js";
import { LAD_MAX } from "./grow.js";
import { BARE, TWIG } from "./atlas.js";
import { groundWGSL } from "./ground.js";
import { PHOTO_WGSL, WOOD_WGSL } from "../terrain.js";

/** Material id of a leaf in the G-buffer (lighting.js LEAF block): see README "G-buffer encodings". */
export const MAT_LEAF = 5;

export const vegCommon = ({ NS, NF, TILES, LEAN = 0 }) => "diagnostic(off, derivative_uniformity);\n" + FRAME_WGSL + PIGMENT_WGSL + /* wgsl */`
const NS = ${NS}u; const NF = ${NF}u; const TILES = ${TILES}.0; const LEAN: f32 = ${Number(LEAN).toFixed(3)}; const BARE: f32 = ${BARE.toFixed(3)};   // atlas.js: the twigs' share of a card whose leaves are down
const TWIG = vec3f(${TWIG.join(", ")});
struct VegU {
  season: vec4f,   // day of year, time (s), the previous frame's time, impostor views per side
  wind: vec4f,     // the direction the air moves toward (x, z), speed (m/s), gustiness 0..1
  range: vec4f,    // full meshes to (m), meshes to (m) = impostors from, cross-fade band (fraction), impostors to (m)
  range2: vec4f,   // far fade band (m); L1 meshes to (m), L2 from there; share of that distance they cross over; spare
}
// a: crown top height H0 (m), half-width of the density box, crown radius, crown base. b: species, first atlas layer,
// bounding-sphere radius, trunk radius. (All for the form as grown; an instance scales it.)
struct Form { a: vec4f, b: vec4f }
// a: position (root collar, W), height. b: crown radius, heading (rad), random, form. c: vigour (chlorophyll load
// 0.7..1.3), tendency to red 0..1, lateness (days), openness 0..1.
struct Inst { a: vec4f, b: vec4f, c: vec4f }
struct Draw { base: u32, form: u32, view: u32, lod: u32 }

/** Whether any leaf of this tree can be missing on this day (leafPigments: present), whatever its own numbers. */
fn mayShed(sp: Species, day: f32, late: f32) -> bool {
  return sp.fall.w <= 0.5 && (day + late + 26.0 > sp.fall.y - 12.0 || day - abs(late) * 0.6 - 2.5 < sp.spring.y);
}
/** How bare the tree is on this day, 0 in leaf to 1: what shaded its wood in summer is on the ground. */
fn bareness(sp: Species, day: f32, late: f32) -> f32 {
  if (sp.fall.w > 0.5) { return 0.0; }
  return max(smoothstep(sp.fall.y - 12.0, sp.fall.z, day + late), 1.0 - smoothstep(sp.spring.x, sp.spring.y, day - late * 0.6)) * (1.0 - 0.5 * sp.spring.z);
}
/** Where a twig thinner than a pixel faces. It is round, so its lit side shows by the angle between the sun and the eye: a matte cylinder's mean
 *  over its width, whichever way the card it is painted on stands (a flat card with the sun behind it would take no sun at all). */
fn twigFacing(toEye: vec3f, sun: vec3f) -> vec3f {
  let c = clamp(dot(toEye, sun), -0.999, 0.999); let lit = 0.25 * (sqrt(1.0 - c * c) + (PI - acos(c)) * c);
  return lit * sun + sqrt(1.0 - lit * lit) * normalize(toEye - c * sun);
}
/** The share of the sky open in a crown, of the share open under its leaves: bare wood shades with about a quarter of their area (atlas.js BARE). */
fn openSky(leafed: f32, bare: f32) -> f32 { return pow(max(leafed, 1e-3), 1.0 - 0.75 * bare); }
/**
 * A tree's own colour about its kind's. tone: its wood's lightness and warmth in the photograph (the cull), 0.5 each at the mean; rnd: its random.
 * Neighbours in a photograph from the air differ by a third in lightness and from blue green to yellow green. CHOSEN spread.
 */
fn crownTint(tone: vec2f, rnd: f32) -> vec3f {
  let warm = clamp((tone.y - 0.5) * 0.45, -0.16, 0.07) + fract(rnd * 53.17) * 0.18 - 0.12;
  return exp2((tone.x - 0.5) * 1.5 + (fract(rnd * 97.31) - 0.5) * 0.75) * vec3f(1.0 + warm, 1.0, 1.0 - 0.7 * warm);
}
/** Leaves out of season: needles dull and dark (winter takes the green to brown and wax), the dead leaves an oak or a beech holds weathered
 *  grey-tan, not autumn's orange. CHOSEN against photographs of December woods. */
fn winterGreen(alb: vec3f, sp: Species, day: f32) -> vec3f {
  let cold = max(smoothstep(318.0, 345.0, day), 1.0 - smoothstep(85.0, select(100.0, 125.0, sp.fall.w > 0.5), day));
  let grey = vec3f(luma(alb));
  return mix(alb, select(mix(grey, alb, 0.45) * 0.62, mix(grey, alb, 0.5) * vec3f(0.66, 0.62, 0.60), sp.fall.w > 0.5), cold);
}
struct Placed { sxz: f32, sy: f32, cs: vec2f }   // scales of the form and the heading's cosine, sine
fn place(I: Inst, Fm: Form) -> Placed {
  var p: Placed;
  p.sy = I.a.w / Fm.a.x;
  // The measured radius is the crown's mean (sqrt(area / pi)); the form's is its widest reach: about 1.25 x its mean.
  p.sxz = p.sy * clamp(I.b.x * 1.25 / (Fm.a.z * p.sy), 0.72, 1.6);
  p.cs = vec2f(cos(I.b.y), sin(I.b.y));
  return p;
}
fn rotY(cs: vec2f, v: vec3f) -> vec3f { return vec3f(cs.x * v.x - cs.y * v.z, v.y, cs.y * v.x + cs.x * v.z); }
fn rotYInv(cs: vec2f, v: vec3f) -> vec3f { return vec3f(cs.x * v.x + cs.y * v.z, v.y, -cs.y * v.x + cs.x * v.z); }
/** The distance levels of detail are chosen by: jittered per tree (no front moves through the forest), and shorter for small plants. */
fn lodDist(I: Inst, eye: vec3f) -> f32 {
  return distance(I.a.xyz, eye) * (0.92 + 0.16 * fract(I.b.z * 13.7)) / clamp(I.a.w / 14.0, 0.3, 1.0);
}
/** The share of L1 at distance d (L2 has the rest), falling to 0 across its own band. */
fn nearShare(d: f32, V: VegU) -> f32 { return 1.0 - smoothstep(V.range2.y * (1.0 - V.range2.z), V.range2.y, d); }
/** 1 while the mesh is drawn, falling to 0 across the band where the impostor takes over. */
fn meshFade(d: f32, V: VegU) -> f32 { return 1.0 - smoothstep(V.range.y * (1.0 - V.range.z), V.range.y, d); }
`;

// Wind: one field for the whole scene. Gusts are a noise pattern carried along by the wind itself; a tree bends as a
// cantilever (deflection ~ height^2), limbs sway at their own frequency and phase, leaves flutter.
export const WIND_WGSL = /* wgsl */`
fn gustAt(xz: vec2f, t: f32, wind: vec4f) -> f32 {
  let q = (xz - wind.xy * wind.z * t) * 0.012;
  return 1.0 + wind.w * (vnoise(q) * 1.2 + vnoise(q * 3.1 + 7.0) * 0.6 - 0.9);
}
/** Displacement (m, world axes) of a tree vertex. pw: the vertex relative to the root (world axes, scaled). */
fn windMove(pw: vec3f, root: vec3f, H: f32, rnd: f32, wv: vec4f, n: vec3f, t: f32, wind: vec4f) -> vec3f {
  if (wind.z == 0.0) { return vec3f(0.0); }
  // wv: the branch's phase, flex from the trunk out, leaf flutter weight, order.
  let g = gustAt(root.xz, t, wind) * wind.z;
  let dir = vec3f(wind.x, 0.0, wind.y);
  let side = vec3f(-wind.y, 0.0, wind.x);
  let f0 = 2.4 / sqrt(max(H, 1.0));   // a taller tree sways more slowly (Hz)
  let hh = pw.y / max(H, 0.5);
  var d = dir * (g * 0.0035 * H * hh * hh * (1.0 + 0.45 * sin(6.283 * f0 * t + rnd * 40.0)))
        + side * (g * 0.0012 * H * hh * hh * sin(6.283 * f0 * 0.83 * t + rnd * 71.0));
  let fl = wv.y * sqrt(wv.y);
  let ph = wv.x * 6.283 + rnd * 17.0;
  d += (dir * (0.6 + 0.4 * sin(6.283 * f0 * 2.3 * t + ph)) + vec3f(0.0, 0.45, 0.0) * sin(6.283 * f0 * 3.1 * t + ph * 1.7)) * (fl * g * 0.028);
  let lp = dot(pw, vec3f(3.1, 2.3, 2.7));
  d += n * (wv.z * g * 0.0045 * (sin(t * (9.0 + 7.0 * fract(ph)) + lp) + 0.6 * sin(t * 17.3 + lp * 1.7)));
  return d;
}`;

// The crown's own light transport: leaf-area density on a grid per form (grow.js), marched toward the sun.
export const CROWN_WGSL = /* wgsl */`
fn ladAt(pl: vec3f, Fm: Form, form: u32) -> f32 {
  let u = vec3f((pl.x + Fm.a.y) / (2.0 * Fm.a.y), pl.y / Fm.a.x, (pl.z + Fm.a.y) / (2.0 * Fm.a.y));
  if (any(u < vec3f(0.0)) || any(u > vec3f(1.0))) { return 0.0; }
  let G = ${20}.0;
  let w = (f32(form) + clamp(u.z, 0.5 / G, 1.0 - 0.5 / G)) / f32(NF);
  return textureSampleLevel(densT, densS, vec3f(u.x, u.y, w), 0.0).r * ${LAD_MAX.toFixed(1)};
}
/** The share of the sun's beam reaching pl (form space, m) through the crown's foliage. Ll: unit vector to the sun in form space. */
fn crownSun(pl: vec3f, Ll: vec3f, Fm: Form, form: u32) -> f32 {
  let step = Fm.a.y * 0.3;
  var tau = 0.0;
  for (var k = 0; k < 6; k++) { tau += ladAt(pl + Ll * (step * (f32(k) + 0.6)), Fm, form); }
  return exp(-tau * step * 0.5);
}`;

export const cullWGSL = (c) => vegCommon(c) + groundWGSL(1) + PHOTO_WGSL(2) + WOOD_WGSL + /* wgsl */`
struct CullU {
  eye: vec4f,                  // w: instance count
  planes: array<vec4f, 6>,
  casc: array<vec4f, 4>,       // centre, radius (0: unused)
  sun: vec4f,                  // w: bucket count
  texel: vec4f,                // metres per shadow texel, per cascade
  slice: vec4f,                // cascade built this frame, its slice, slices (0: none is sliced); the sixteenth of the trees whose tone is read again
  reach: vec4f,                // how far from the eye each cascade lights (m)
}
@group(0) @binding(0) var<uniform> C: CullU;
@group(0) @binding(1) var<uniform> V: VegU;
@group(0) @binding(2) var<storage, read> inst: array<Inst>;
@group(0) @binding(3) var<storage, read_write> vis: array<u32>;
@group(0) @binding(4) var<storage, read_write> ind: array<atomic<u32>>;
@group(0) @binding(5) var<storage, read> bucket: array<vec2u>;   // base, capacity
@group(0) @binding(6) var<storage, read_write> dyO: array<u32>;  // per instance: the drawn ground less the instance's root y (16 bits, 2 mm), the photograph's tone there (8 and 8)
@group(0) @binding(7) var<storage, read> blocks: array<u32>;     // the blocks of 64 this frame looks at (blocks.js): first entry
@group(0) @binding(8) var<storage, read> order: array<u32>;      // the measured trees, neighbours together
const NL: u32 = ${c.LIDAR}u;            // measured trees: entries below this go through order
const LODS = 5u;                        // meshes a form: L0..L4 (grow.js)
const IMP = LODS * NF;                  // then the impostors: BINS buckets, by distance for the camera, along the sun's rays for a cascade
const PER_VIEW = IMP + ${c.BINS}u;
fn push(view: u32, b: u32, i: u32) {
  let k = view * PER_VIEW + b;
  let n = atomicAdd(&ind[k * 5u + 1u], 1u);
  if (n < bucket[k].y) { vis[bucket[k].x + n] = i; }
}
@compute @workgroup_size(64) fn cull(@builtin(workgroup_id) wg: vec3u, @builtin(local_invocation_index) lane: u32) {
  let at = blocks[wg.x] + lane;
  if (at >= u32(C.eye.w)) { return; }
  var i = at;
  if (at < NL) { i = order[at]; }
  var I = inst[i];
  if (I.a.w <= 0.0) { return; }
  let form = u32(I.b.w + 0.5);
  let rad = max(I.a.w * 0.62, I.b.x * 1.5) + 1.0;
  // The far limit is on the plain horizontal distance (the canopy sheet fades in by the same measure); small plants end sooner.
  if (distance(I.a.xz, C.eye.xz) / clamp(I.a.w / 14.0, 0.3, 1.0) < V.range.w) {
    // Root the tree on the ground as drawn this frame (ground.js): the clipmap's coarse cells 1-3 km out bridge
    // hollows and cut across ravines that the instance's full-resolution root height follows.
    let dy = drawnGroundH(I.a.xz, 0.0) - I.a.y;
    I.a.y += dy;
    let centre = I.a.xyz + vec3f(0.0, I.a.w * 0.5, 0.0);
    let d = lodDist(I, C.eye.xyz);
    var seen = true;
    for (var p = 0; p < 6; p++) { if (dot(C.planes[p].xyz, centre) + C.planes[p].w < -rad) { seen = false; } }
    // The wood's own light and dark, from the photograph at a crown's size: stands, slopes and wet ground tell apart, which no table of species does.
    // It is read when a tree is first seen (0: not yet) and again every sixteenth frame, for the finer photograph that streams in; else it stands.
    var tone = dyO[i] >> 16u;
    if (seen && (tone == 0u || (i & 15u) == u32(C.slice.w))) {
      let ph = roofPhoto(I.a.xz, vec2f(6.0, 0.0), vec2f(0.0, 6.0));
      let t8 = vec2u(clamp(select(vec2f(0.5), woodTone(ph.rgb), ph.a > 0.5), vec2f(0.0), vec2f(1.0)) * 254.0 + 1.5);
      tone = t8.x | (t8.y << 8u);
    }
    dyO[i] = (pack2x16snorm(vec2f(dy / 64.0, 0.0)) & 0xffffu) | (tone << 16u);
    if (seen) {
      if (d < V.range.x) { push(0u, form * LODS, i); } else if (d < V.range2.y) { push(0u, form * LODS + 1u, i); }
      if (d >= V.range2.y * (1.0 - V.range2.z) && d < V.range.y) { push(0u, form * LODS + 2u, i); }
      if (d >= V.range.y * (1.0 - V.range.z)) {
        // Near to far, in octave steps from 60 m: a tree behind others then fails the depth test before it is shaded.
        let bin = clamp(log2(distance(centre, C.eye.xyz) / 60.0) * ${(c.BINS / 5.25).toFixed(4)}, 0.0, ${c.BINS - 1}.0);
        push(0u, IMP + u32(bin), i);
      }
    }
    for (var k = 0u; k < 4u; k++) {
      let c = C.casc[k];
      if (c.w <= 0.0) { continue; }
      if (C.slice.z > 0.0 && f32(k) == C.slice.x && f32(i % u32(C.slice.z)) != C.slice.y) { continue; }
      let rel = centre - c.xyz;
      let along = dot(rel, C.sun.xyz);
      if (length(rel - C.sun.xyz * along) < c.w + rad && along > -c.w - rad) {
        // The caster's detail follows the cascade's texel: leaves where a texel resolves a spray, the impostor beyond.
        // Small plants (understory, shrubs: tens of thousands near the eye) cast their leaves only close to it.
        // The lookup blurs over 0.45 m (lighting.js cascadeShadow), wider than a spray: past the full meshes the
        // simplified crowns cast the same shade. And a crown needs its depth, leaf over leaf, only where it is itself
        // lit through this cascade: one beyond the cascade's reach casts on others, and its outline does that.
        let lit = distance(centre, C.eye.xyz) < C.reach[k] + rad;
        let leafy = lit && (C.texel[k] < 0.35 || (d < V.range.y && C.texel[k] < 1.2));
        if (leafy && (I.a.w >= 8.0 || d < V.range.x * 1.5)) {
          push(k + 1u, form * LODS + select(select(3u, 1u, d < V.range.x), 4u, C.texel[k] >= 0.15), i);
        } else {
          // Nearest the sun first: under a low sun each texel of a near cascade lies in the shade of many crowns, one
          // behind another, and all but the first are then rejected by depth before their outline is read.
          let far = (c.w + 30.0) / max(C.sun.y, 0.08);
          push(k + 1u, IMP + u32(clamp((far - along) / (far + c.w) * ${c.BINS}.0, 0.0, ${c.BINS - 1}.0)), i);
        }
      }
    }
  }
}
@compute @workgroup_size(64) fn finish(@builtin(global_invocation_id) id: vec3u) {
  let k = id.x;
  if (k >= u32(C.sun.w)) { return; }
  atomicStore(&ind[k * 5u + 1u], min(atomicLoad(&ind[k * 5u + 1u]), bucket[k].y));
}`;

export const FRAME_BINDING = "@group(0) @binding(0) var<uniform> F: Frame;\n";
export const VEG_BINDINGS = /* wgsl */`
@group(1) @binding(0) var<uniform> V: VegU;
@group(1) @binding(1) var<uniform> SP: array<Species, NS>;
@group(1) @binding(2) var<uniform> FM: array<Form, NF>;
@group(1) @binding(3) var<storage, read> inst: array<Inst>;
@group(1) @binding(4) var<storage, read> vis: array<u32>;
@group(1) @binding(5) var atlasA: texture_2d_array<f32>;
@group(1) @binding(6) var atlasN: texture_2d_array<f32>;
@group(1) @binding(7) var atlasS: sampler;
@group(1) @binding(8) var densT: texture_3d<f32>;
@group(1) @binding(9) var densS: sampler;
@group(1) @binding(10) var<storage, read> standI: array<vec4u>;   // stand.js: per instance, sky and sun share at 4 heights, 16 bits each
@group(1) @binding(11) var<storage, read> dyI: array<u32>;        // the cull's root offset to the drawn ground (ground.js) and the photograph's tone
@group(2) @binding(0) var<uniform> D: Draw;
/** Instance i as drawn: its root moved onto the ground the terrain draws this frame. */
fn instAt(i: u32) -> Inst { var I = inst[i]; I.a.y += unpack2x16snorm(dyI[i]).x * 64.0; return I; }
fn tintOf(i: u32, rnd: f32) -> vec3f { return crownTint(unpack4x8unorm(dyI[i]).zw, rnd); }
/** The stand (stand.js) at instance ii, a height f through its crown (0 base, 1 top): (sky share, sun share). */
fn standAt(ii: u32, f: f32) -> vec2f {
  let x = clamp(f * 4.0 - 0.5, 0.0, 2.999); let k = u32(x); let t = x - f32(k);
  let q = standI[ii]; let a = vec4f(unpack2x16unorm(q.x), unpack2x16unorm(q.y)); let b = vec4f(unpack2x16unorm(q.z), unpack2x16unorm(q.w));
  return vec2f(mix(a[k], a[k + 1u], t), mix(b[k], b[k + 1u], t));
}
`;

// Bark: ridges and plates from the stem's own coordinates (around in metres, along in metres), per species kind.
export const BARK_WGSL = /* wgsl */`
fn hash31(p: vec3f) -> f32 { var q = fract(p * 0.1031); q += dot(q, q.zyx + 31.32); return fract((q.x + q.y) * q.z); }
fn vnoise3(p: vec3f) -> f32 {
  let i = floor(p); let f = fract(p); let u = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(hash31(i), hash31(i + vec3f(1, 0, 0)), u.x), mix(hash31(i + vec3f(0, 1, 0)), hash31(i + vec3f(1, 1, 0)), u.x), u.y),
             mix(mix(hash31(i + vec3f(0, 0, 1)), hash31(i + vec3f(1, 0, 1)), u.x), mix(hash31(i + vec3f(0, 1, 1)), hash31(i + vec3f(1, 1, 1)), u.x), u.y), u.z);
}
/** Bark relief 0..1 (1 = ridge top) at q: a point on the stem's surface as (cos, sin of the angle) * radius, and the length along. */
fn barkHeight(q: vec3f, kind: f32, scale: f32) -> f32 {
  let s = 1.0 / max(scale, 0.004);
  if (kind < 0.5) {          // furrowed: long interlacing ridges (oak, sugar maple, tulip tree, hemlock)
    let w = vnoise3(vec3f(q.xy * s * 0.5, q.z * s * 0.11)) * 2.0;
    let r = abs(fract(vnoise3(vec3f(q.xy * s, q.z * s * 0.09) + w * 0.6) * 2.0 + w * 0.5) * 2.0 - 1.0);
    return smoothstep(0.08, 0.7, r) * (0.8 + 0.2 * vnoise3(q * s * 3.0));
  } else if (kind < 1.5) {   // plated: blocks cut by cracks both ways (pine, white oak, red maple)
    let a = abs(fract(vnoise3(vec3f(q.xy * s * 0.8, q.z * s * 0.16)) * 3.0) * 2.0 - 1.0);
    let b = abs(fract(vnoise3(vec3f(q.xy * s * 0.5, q.z * s * 0.5) + 9.0) * 2.0) * 2.0 - 1.0);
    return smoothstep(0.05, 0.45, min(a, b * 1.6)) * (0.75 + 0.25 * vnoise3(q * s * 4.0));
  } else if (kind < 2.5) {   // smooth (beech, aspen): faint mottling
    return 0.6 + 0.4 * vnoise3(vec3f(q.xy * 6.0, q.z * 2.5));
  }
  // lenticels: fine horizontal dashes (birch, cherry)
  let l = smoothstep(0.62, 0.8, vnoise3(vec3f(q.xy * 14.0, q.z * 160.0))) ;
  return 0.75 - 0.5 * l + 0.25 * vnoise3(q * 30.0);
}`;

export const meshWGSL = (c) => vegCommon(c) + GBUF_WGSL + FRAME_BINDING + VEG_BINDINGS + WIND_WGSL + CROWN_WGSL + BARK_WGSL + /* wgsl */`
struct VIn {
  @location(0) p: vec3f, @location(1) n: vec4f, @location(2) uv: vec2f, @location(3) m: vec4f, @location(4) w: vec4f,
  @builtin(instance_index) ii: u32,
}
struct MOut {
  @invariant @builtin(position) pos: vec4f,
  @location(0) cur: vec4f,
  @location(1) prev: vec4f,
  @location(2) normal: vec3f,
  @location(3) uv: vec4f,          // u, v, atlas layer, kind (0 bark, 1 leaf)
  @location(4) misc: vec4f,        // the card's random, sky visibility, the sun through the crown, 0
  @location(5) rel: vec3f,         // camera-relative (curved) position
  @location(6) crown: vec3f,       // the crown's outward normal here
  @location(7) tree: vec4f,        // vigour, red gene, lateness, bark coordinate radius (m)
  @location(8) @interpolate(flat) ids: vec2u,   // species, form
  @location(9) local: vec3f,       // form-space position (m)
  @location(11) @interpolate(flat) tint: vec3f,
  @location(10) stand: vec3f,      // stand.js: the sky share and the sun share the neighbours leave here; the crown behind (below)
}
// Two draws, as the impostors have (impostor.js): vsDepth and fsDepth write the cut-out crowns' depth, vs and fs shade
// what is left at exactly that depth, once a pixel.
struct DOut { @invariant @builtin(position) pos: vec4f, @location(0) uv: vec4f, @location(1) tree: vec4f, @location(2) crown: vec3f, @location(3) @interpolate(flat) fade: vec2f, @location(4) @interpolate(flat) species: u32, @location(5) sunny: f32 }
struct Posed { world: vec3f, prevWorld: vec3f, n: vec3f, I: Inst, Fm: Form, form: u32, pl: Placed, d: f32, idx: u32 }
fn pose(i: VIn) -> Posed {
  var o: Posed;
  o.idx = vis[D.base + i.ii];
  o.I = instAt(o.idx);
  o.form = u32(o.I.b.w + 0.5);
  o.Fm = FM[o.form];
  o.pl = place(o.I, o.Fm);
  let pw = rotY(o.pl.cs, i.p * vec3f(o.pl.sxz, o.pl.sy, o.pl.sxz));
  o.n = normalize(rotY(o.pl.cs, i.n.xyz / vec3f(o.pl.sxz, o.pl.sy, o.pl.sxz)));
  let wv = vec4f(i.w.xyz, i.w.w * 255.0);
  o.world = o.I.a.xyz + pw + windMove(pw, o.I.a.xyz, o.I.a.w, o.I.b.z, wv, o.n, V.season.y, V.wind);
  o.prevWorld = o.I.a.xyz + pw + windMove(pw, o.I.a.xyz, o.I.a.w, o.I.b.z, wv, o.n, V.season.z, V.wind);
  o.d = lodDist(o.I, F.camPos.xyz);
  return o;
}
fn layerOf(base: f32, tile: f32) -> f32 { return base + floor((tile * 255.0 + 0.5) % TILES); }
/** The crown's outward direction at form point p, world axes (an ellipsoid about the crown's middle). */
fn crownOut(P: Posed, p: vec3f) -> vec3f {
  let cy = (P.Fm.a.w + P.Fm.a.x) * 0.5; let ry = max((P.Fm.a.x - P.Fm.a.w) * 0.5, 0.5);
  let cn = vec3f(p.x / P.Fm.a.z, (p.y - cy) / ry, p.z / P.Fm.a.z);
  return rotY(P.pl.cs, cn / vec3f(P.Fm.a.z * P.pl.sxz, ry * P.pl.sy, P.Fm.a.z * P.pl.sxz) * P.Fm.a.z);
}
/** The dither values this level draws: above x, up to y (its share across a hand-over; 0 and 1 elsewhere). */
fn fadeOf(d: f32) -> vec2f {
  let near = nearShare(d, V); let mesh = meshFade(d, V);
  if (D.lod == 1u) { return vec2f(0.0, min(mesh, near)); }
  if (D.lod == 2u) { return vec2f(near, mesh); }
  return vec2f(0.0, mesh);
}
fn cardUv(i: VIn, Fm: Form) -> vec4f {
  let leaf = step(0.5, i.m.z);
  var u = i.uv.x - 2.0 * floor(i.uv.x * 0.5);
  if (leaf > 0.5 && i.m.x * 255.0 >= TILES) { u = 1.0 - u; }   // tiles beyond the painted ones are their mirror images
  return vec4f(u, i.uv.y, layerOf(Fm.b.y, i.m.x), leaf);
}
@vertex fn vsDepth(i: VIn) -> DOut {
  var o: DOut;
  let P = pose(i);
  let rel = curve(P.world - F.camPos.xyz);
  o.pos = F.viewProj * vec4f(rel, 1.0);
  o.uv = cardUv(i, P.Fm);
  o.tree = vec4f(P.I.c.xyz, i.m.y);
  o.crown = crownOut(P, i.p);
  o.fade = fadeOf(P.d);
  o.species = u32(P.Fm.b.x + 0.5);
  o.sunny = max(i.n.w, 0.0);
  return o;
}
@fragment fn fsDepth(i: DOut) {
  let A = textureSample(atlasA, atlasS, i.uv.xy, i32(i.uv.z + 0.5));
  let dn = ign(i.pos.xy, F.misc.y);
  if ((i.fade.y < 1.0 && dn > i.fade.y) || (i.fade.x > 0.0 && dn <= i.fade.x)) { discard; return; }
  if (i.uv.w > 0.5) {
    let dx = dpdx(i.uv.xy); let dy = dpdy(i.uv.xy);
    if (A.a < 0.5 || (A.b > 0.5 && leafPigments(SP[i.species], V.season.x, i.tree.z, leafExposure(i.sunny, i.crown), leafRand(i.tree.w, A.g), i.tree.y, i.tree.x).present < 0.5)) {
      // No leaf here: the spray's bare twigs, by their share of the pixel, each card at its own numbers so that crowns add up.
      if (!mayShed(SP[i.species], V.season.x, i.tree.z)) { discard; return; }
      let twig = textureSampleGrad(atlasN, atlasS, i.uv.xy, i32(i.uv.z + 0.5), dx, dy).a;
      if (twig <= 0.04 + 0.92 * fract(dn + i.tree.w * 61.0)) { discard; return; }
    }
  }
}
@vertex fn vs(i: VIn) -> MOut {
  var o: MOut;
  let P = pose(i);
  let rel = curve(P.world - F.camPos.xyz);
  o.pos = F.viewProj * vec4f(rel, 1.0);
  o.cur = F.viewProjNJ * vec4f(rel, 1.0);
  o.prev = F.prevViewProj * vec4f(curve(P.prevWorld - F.prevCamPos.xyz), 1.0);
  o.normal = P.n;
  o.rel = rel;
  let species = u32(P.Fm.b.x + 0.5);
  o.uv = cardUv(i, P.Fm);
  o.tint = tintOf(P.idx, P.I.b.z);
  o.crown = crownOut(P, i.p);
  let Ll = normalize(rotYInv(P.pl.cs, F.sunDir.xyz) / vec3f(P.pl.sxz, P.pl.sy, P.pl.sxz));
  let sunVis = crownSun(i.p + Ll * 0.35, Ll, P.Fm, P.form);
  o.misc = vec4f(i.m.y, max(i.n.w, 0.0), sunVis, 0.0);
  o.tree = vec4f(P.I.c.xyz, floor(i.uv.x * 0.5) * 0.01);
  o.ids = vec2u(species, P.form);
  o.local = i.p;
  // The crown behind the leaf as the eye sees it: the leaf's back faces away from the eye, into its crown, and the sky
  // reaches it only through the foliage there (lighting.js leaf branch: the back's sky light).
  let Lb = normalize(rotYInv(P.pl.cs, P.world - F.camPos.xyz) / vec3f(P.pl.sxz, P.pl.sy, P.pl.sxz));
  o.stand = vec3f(standAt(P.idx, (i.p.y - P.Fm.a.w) / max(P.Fm.a.x - P.Fm.a.w, 0.5)), crownSun(i.p + Lb * 0.35, Lb, P.Fm, P.form));
  return o;
}
struct LeafTex { A: vec4f, N: vec4f }
fn leafTex(uv: vec4f) -> LeafTex {
  var t: LeafTex;
  t.A = textureSample(atlasA, atlasS, uv.xy, i32(uv.z + 0.5));
  t.N = textureSample(atlasN, atlasS, uv.xy, i32(uv.z + 0.5));
  return t;
}
@fragment fn fs(i: MOut) -> GOut {
  let tx = leafTex(i.uv);
  let leafy = i.uv.w > 0.5;
  // (No discard here: fsDepth cut the cards out and left the cross-fades' complementary screen-door patterns, which the
  // temporal filter resolves to a blend.)
  var o: GOut;
  o.motion = vec4f(motionOf(i.cur, i.prev), 0.0, 0.0);
  let sp = SP[i.ids.x];
  let Vv = normalize(-i.rel);
  var n = normalize(i.normal);
  let px = length(i.rel) * F.proj.y * 2.0 / F.res.y;   // metres per pixel here
  if (!leafy) {
    let r = max(i.tree.w, 0.01);
    let ang = i.uv.x * 6.2831853;
    let q = vec3f(cos(ang) * r, sin(ang) * r, i.uv.y);
    let kind = floor(sp.bark.w);
    let scale = select(0.045, 0.02, r < 0.05) ;
    let fade = 1.0 - smoothstep(0.25, 1.0, px / scale);
    let h = mix(0.6, barkHeight(q, kind, scale), fade);
    // The relief as a bump: the surface gradient from screen-space derivatives (Mikkelsen 2010).
    let dh = vec2f(dpdx(h), dpdy(h)) * scale * 0.9;
    let sx = dpdx(i.rel); let sy = dpdy(i.rel);
    let r1 = cross(sy, n); let r2 = cross(n, sx); let det = dot(sx, r1);
    n = normalize(abs(det) * n - sign(det) * (dh.x * r1 + dh.y * r2));
    let alb = sp.bark.rgb * (0.45 + 0.75 * h) * (0.85 + 0.3 * vnoise3(q * 2.0));
    o.albedo = vec4f(alb, 0.85);
    o.normal = vec4f(n, 0.0);
    // Stems stand inside the crown: its foliage occludes the sky and the sun as it does for the leaves.
    let bare = bareness(sp, V.season.x, i.tree.z);
    o.mat = vec4f(0.0, mix(0.25, 1.0, openSky(i.misc.y, bare)) * (0.55 + 0.45 * h) * openSky(i.stand.x, bare), 0.0, 0.3);
    return o;
  }
  var blade = tx.A.b > 0.5 && tx.A.a >= 0.5;
  let lr = leafRand(i.misc.x, tx.A.g);
  let sunny = i.misc.y;
  let pg = leafPigments(sp, V.season.x, i.tree.z, leafExposure(sunny, i.crown), lr, i.tree.y, i.tree.x);
  blade = blade && pg.present >= 0.5;
  var alb = TWIG;
  if (blade) { alb = winterGreen(leafRefl(pg.load), sp, V.season.x) * i.tint * (tx.A.r * 1.9921875); }
  // The leaf's own normal: the card's frame from derivatives, the atlas normal in it. Two-sided: toward the eye.
  if (dot(n, Vv) < 0.0) { n = -n; }
  let dpx = dpdx(i.rel); let dpy = dpdy(i.rel); let dux = dpdx(i.uv.xy); let duy = dpdy(i.uv.xy);
  let T = normalize(dpx * duy.y - dpy * dux.y); let B = normalize(cross(n, T));
  let tn = (tx.N.rg * 2.0 - 1.0) * (1.0 - smoothstep(0.02, 0.12, px / 0.1) * 0.6);
  var nl = normalize(n + T * tn.x - B * tn.y);
  if (dot(nl, Vv) < 0.0) { nl = normalize(nl - 2.0 * dot(nl, Vv) * Vv); }
  // Optionally lean the leaf's normal toward the crown's (lit as a mass). Default 0 (?vegLean=): with 0.38 the far
  // crowns were smooth domes; leaf by leaf, the impostor canopy at chase matched the reference's texture (veg notebook
  // r18: luma SD 0.033 -> 0.045, ref 0.046; whole-frame FLIP 0.125 -> 0.123). Shared with the impostor bake.
  let N = select(twigFacing(Vv, F.sunDir.xyz), normalize(mix(nl, normalize(i.crown), LEAN)), blade);
  // Gloss: the cuticle's sheen where single leaves are resolved; the lobes of unresolved leaves add up to a rough surface.
  let wax = sp.spring.w;
  let rough = mix(mix(0.62, 0.36, wax), 0.82, smoothstep(0.01, 0.12, px));
  o.albedo = vec4f(alb, rough);
  o.normal = vec4f(N, select(0.0, ${MAT_LEAF}.0, blade));
  // r: the sun's beam through this crown; g: sky visibility in the crown; b: thinness (light through the blade).
  let thin = select(0.0, tx.N.b, blade); let bare = select(bareness(sp, V.season.x, i.tree.z), 0.0, blade);
  // The stand's sky share darkens what the neighbours hide; its sun share is not used here: the shadow cascades
  // resolve the neighbours' shadows at mesh range (it would count them twice).
  // a: 1 - the share of the sky behind the leaf that reaches its back through the crown (MAT.leaf: README encodings).
  o.mat = vec4f(select(0.0, i.misc.z, blade), mix(0.15, 1.0, pow(openSky(sunny, bare), 1.5)) * openSky(i.stand.x, bare), thin * 0.9, select(0.0, 1.0 - i.stand.z, blade));   // impostor.js SKYV
  return o;
}
struct SOut { @builtin(position) pos: vec4f, @location(0) uv: vec4f, @location(1) tree: vec4f, @location(2) @interpolate(flat) species: u32 }
@vertex fn vsShadow(i: VIn) -> SOut {
  var o: SOut;
  let P = pose(i);
  o.pos = F.viewProj * vec4f(curve(P.world - F.camPos.xyz), 1.0);
  let species = u32(P.Fm.b.x + 0.5);
  var u = i.uv.x;
  if (i.m.z > 0.5 && i.m.x * 255.0 >= TILES) { u = 1.0 - u; }
  o.uv = vec4f(u, i.uv.y, layerOf(P.Fm.b.y, i.m.x), step(0.5, i.m.z));
  o.tree = vec4f(P.I.c.xyz, i.m.y);
  o.species = species;
  return o;
}
@fragment fn fsShadow(i: SOut) {
  let A = textureSample(atlasA, atlasS, i.uv.xy, i32(i.uv.z + 0.5));
  if (i.uv.w > 0.5) {
    let dx = dpdx(i.uv.xy); let dy = dpdy(i.uv.xy);
    if (A.a < 0.5 || (A.b > 0.5 && leafPigments(SP[i.species], V.season.x, i.tree.z, 0.7, leafRand(i.tree.w, A.g), i.tree.y, i.tree.x).present < 0.5)) {
      if (!mayShed(SP[i.species], V.season.x, i.tree.z)) { discard; }
      // Bare twigs shade by their share too; the numbers stay with the card, so the shadow holds still.
      let twig = textureSampleGrad(atlasN, atlasS, i.uv.xy, i32(i.uv.z + 0.5), dx, dy).a;
      if (twig <= 0.04 + 0.92 * hash21(floor(i.uv.xy * 24.0) + i.tree.w * 917.0)) { discard; }
    }
  }
}`;
