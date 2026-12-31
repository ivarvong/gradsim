// Impostors: every form rendered here, on the GPU, from V x V directions over the upper hemisphere (hemi-octahedral
// layout: Ryan Brucks' octahedral impostors, 2018), into two premultiplied RGBA8 atlases that hold MATERIAL, not
// colour, so an impostor is relit, seasoned and shadowed exactly as the mesh it replaces:
//   A: shade (x 0.5; wood: 0.5 a stem, 1 a twig), the spray's random number, blade share (leaf against wood), coverage
//   N: form-space normal (octahedral, 2 channels), depth along the view (0..1 across the bounding sphere), sky visibility
// At run time a camera-facing polygon per tree blends the three nearest directions, each re-projected onto its own
// plane; the fragment's depth in the crown places it in the form's leaf-area grid for the sun's attenuation.
// The atlas is baked again when the date moves (leaf-out, leaf fall), so bare crowns and thin crowns are real.
import { shader, renderPipeline } from "../gpu.js";
import { supports } from "./grow.js";
import { GBUF_WGSL } from "../terrain.js";
import { vegCommon, FRAME_BINDING, VEG_BINDINGS, CROWN_WGSL, MAT_LEAF } from "./shaders.js";

/** The impostor's eight corners as triangles. */
export const OUTLINE = [0, 1, 2, 0, 2, 3, 0, 3, 4, 0, 4, 5, 0, 5, 6, 0, 6, 7];

const OCT_WGSL = /* wgsl */`
fn hemiDecode(uv: vec2f) -> vec3f {
  let p = uv * 2.0 - 1.0; let t = vec2f(p.x + p.y, p.x - p.y) * 0.5;
  return normalize(vec3f(t.x, 1.0 - abs(t.x) - abs(t.y), t.y));
}
fn hemiEncode(d0: vec3f) -> vec2f {
  let d = d0 / (abs(d0.x) + abs(d0.y) + abs(d0.z));
  return vec2f(d.x + d.z, d.x - d.z) * 0.5 + 0.5;
}
fn octEncode(n: vec3f) -> vec2f {
  let m = n / (abs(n.x) + abs(n.y) + abs(n.z));
  var o = m.xz;
  if (m.y < 0.0) { o = (1.0 - abs(m.zx)) * vec2f(select(-1.0, 1.0, m.x >= 0.0), select(-1.0, 1.0, m.z >= 0.0)); }
  return o * 0.5 + 0.5;
}
fn octDecode(e: vec2f) -> vec3f {
  let f = e * 2.0 - 1.0;
  var n = vec3f(f.x, 1.0 - abs(f.x) - abs(f.y), f.y);
  let t = max(-n.y, 0.0);
  n.x += select(t, -t, n.x >= 0.0); n.z += select(t, -t, n.z >= 0.0);
  return normalize(n);
}
struct Basis { r: vec3f, u: vec3f }
fn frameBasis(d: vec3f) -> Basis {
  var b: Basis;
  b.r = vec3f(1.0, 0.0, 0.0);
  if (abs(d.y) < 0.999) { b.r = normalize(cross(vec3f(0.0, 1.0, 0.0), d)); }
  b.u = cross(d, b.r);
  return b;
}
const FIT: f32 = 0.93;
`;

const bakeWGSL = (c) => vegCommon(c) + VEG_BINDINGS + OCT_WGSL + /* wgsl */`
struct BakeU { dir: vec4f, centre: vec4f, p: vec4f }   // direction toward the camera; centre, radius; day, form, lateness, 0
@group(0) @binding(0) var<uniform> B: BakeU;
struct BIn { @location(0) p: vec3f, @location(1) n: vec4f, @location(2) uv: vec2f, @location(3) m: vec4f, @location(4) w: vec4f }
struct BOut { @builtin(position) pos: vec4f, @location(0) normal: vec3f, @location(1) uv: vec4f, @location(2) misc: vec4f, @location(3) crown: vec3f }
@vertex fn vs(i: BIn) -> BOut {
  var o: BOut;
  let Fm = FM[u32(B.p.y + 0.5)];
  let bs = frameBasis(B.dir.xyz);
  let q = i.p - B.centre.xyz;
  let z = dot(q, B.dir.xyz) / B.centre.w;
  o.pos = vec4f(dot(q, bs.r) / B.centre.w * FIT, dot(q, bs.u) / B.centre.w * FIT, 0.5 + 0.5 * z * FIT, 1.0);
  o.normal = i.n.xyz;
  let leaf = step(0.5, i.m.z);
  var u = i.uv.x - 2.0 * floor(i.uv.x * 0.5);
  if (leaf > 0.5 && i.m.x * 255.0 >= TILES) { u = 1.0 - u; }
  o.uv = vec4f(u, i.uv.y, Fm.b.y + floor((i.m.x * 255.0 + 0.5) % TILES), leaf);
  o.misc = vec4f(i.m.y, max(i.n.w, 0.0), 0.5 + 0.5 * z * FIT, 0.0);
  let cy = (Fm.a.w + Fm.a.x) * 0.5; let ry = max((Fm.a.x - Fm.a.w) * 0.5, 0.5);
  o.crown = vec3f(i.p.x / Fm.a.z, (i.p.y - cy) / ry * Fm.a.z / ry, i.p.z / Fm.a.z);
  return o;
}
struct BFrag { @location(0) A: vec4f, @location(1) N: vec4f }
@fragment fn fs(i: BOut) -> BFrag {
  let A = textureSample(atlasA, atlasS, i.uv.xy, i32(i.uv.z + 0.5));
  let Nt = textureSample(atlasN, atlasS, i.uv.xy, i32(i.uv.z + 0.5));
  var o: BFrag;
  var n = normalize(i.normal);
  if (dot(n, B.dir.xyz) < 0.0) { n = -n; }
  if (i.uv.w < 0.5) {
    o.A = vec4f(0.5, i.misc.x, 0.0, 1.0);
    o.N = vec4f(octEncode(n), i.misc.z, i.misc.y);
    return o;
  }
  let Fm = FM[u32(B.p.y + 0.5)];
  let lr = leafRand(i.misc.x, A.g);
  let pg = leafPigments(SP[u32(Fm.b.x + 0.5)], B.p.x, B.p.z, i.misc.y, lr, 0.5, 1.0);
  let bare = mayShed(SP[u32(Fm.b.x + 0.5)], B.p.x, 0.0);
  if (!bare && A.a < 0.5) { discard; }
  if (bare && (A.a < 0.5 || A.b < 0.5 || pg.present < 0.5)) {
    // No leaf here: the bare twigs, by their share of the pixel (atlas.js), each card with its own numbers so that they add up.
    if (Nt.a <= hash21(i.pos.xy + i.misc.x * 917.0)) { discard; }
    o.A = vec4f(1.0, i.misc.x, 0.0, 1.0);
    o.N = vec4f(octEncode(n), i.misc.z, i.misc.y);
    return o;
  }
  // As the mesh shades it: the leaf's normal leaning toward the crown's.
  let N = normalize(mix(n, normalize(i.crown), LEAN));
  o.A = vec4f(A.r, lr, step(0.5, A.b), 1.0);
  o.N = vec4f(octEncode(N), i.misc.z, i.misc.y);
  return o;
}`;

const downWGSL = /* wgsl */`
@group(0) @binding(0) var srcA: texture_2d<f32>;
@group(0) @binding(1) var srcN: texture_2d<f32>;
struct O { @location(0) A: vec4f, @location(1) N: vec4f }
@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f { return vec4f(f32((i << 1u) & 2u) * 2.0 - 1.0, f32(i & 2u) * 2.0 - 1.0, 0.0, 1.0); }
@fragment fn fs(@builtin(position) p: vec4f) -> O {
  let q = vec2i(p.xy) * 2;
  var o: O;
  o.A = (textureLoad(srcA, q, 0) + textureLoad(srcA, q + vec2i(1, 0), 0) + textureLoad(srcA, q + vec2i(0, 1), 0) + textureLoad(srcA, q + vec2i(1, 1), 0)) * 0.25;
  o.N = (textureLoad(srcN, q, 0) + textureLoad(srcN, q + vec2i(1, 0), 0) + textureLoad(srcN, q + vec2i(0, 1), 0) + textureLoad(srcN, q + vec2i(1, 1), 0)) * 0.25;
  return o;
}
// The first level: the bake's target holds straight values with coverage 0 or 1; premultiply while averaging.
@fragment fn fsFirst(@builtin(position) p: vec4f) -> O {
  let q = vec2i(p.xy) * 2;
  var o: O; o.A = vec4f(0.0); o.N = vec4f(0.0);
  for (var k = 0; k < 4; k++) {
    let a = textureLoad(srcA, q + vec2i(k & 1, k >> 1), 0); let n = textureLoad(srcN, q + vec2i(k & 1, k >> 1), 0);
    o.A += vec4f(a.rgb * a.a, a.a) * 0.25; o.N += n * a.a * 0.25;
  }
  return o;
}`;

const drawWGSL = (c, V, CELL, SPECK, SKYV = []) => vegCommon(c) + GBUF_WGSL + FRAME_BINDING + VEG_BINDINGS + CROWN_WGSL + OCT_WGSL + /* wgsl */`
// The leaf's sky light from the baked visibility: mix(floor, 1, sky^power). With clumped crowns (grow.js) the old
// (0.3, 1) left the shaded side and the gaps between clusters 50 % brighter than the path tracer's (canopy crop at
// chase, 10th percentile luma 0.0128 vs 0.0084); (0.15, 1.5): mean luma 0.0386 vs 0.0385, FLIP 0.274 -> 0.255 (veg
// notebook r27). shaders.js (the mesh) uses the same curve so the hand-over does not step. ?impSky=floor,power
const SKYV = vec2f(${(SKYV[0] ?? 0.15).toFixed(3)}, ${(SKYV[1] ?? 1.5).toFixed(3)});
const SPECK = vec3f(${SPECK[0].toFixed(3)}, ${SPECK[1].toFixed(3)}, ${(SPECK[2] ?? 0.82).toFixed(3)});   // sunfleck strength, cluster size (m); leaf roughness
fn h31(p: vec3f) -> f32 { var q = fract(p * 0.1031); q += dot(q, q.zyx + 31.32); return fract((q.x + q.y) * q.z); }
fn vn3(p: vec3f) -> f32 {
  let i = floor(p); let f = fract(p); let u = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(h31(i), h31(i + vec3f(1, 0, 0)), u.x), mix(h31(i + vec3f(0, 1, 0)), h31(i + vec3f(1, 1, 0)), u.x), u.y),
             mix(mix(h31(i + vec3f(0, 0, 1)), h31(i + vec3f(1, 0, 1)), u.x), mix(h31(i + vec3f(0, 1, 1)), h31(i + vec3f(1, 1, 1)), u.x), u.y), u.z);
}
@group(3) @binding(0) var impA: texture_2d_array<f32>;
@group(3) @binding(1) var impN: texture_2d_array<f32>;
@group(3) @binding(2) var impS: sampler;
@group(3) @binding(3) var<storage, read> hull: array<array<f32, 8>>;   // grow.js supports: form, view -> reach (m) along 0, 45 .. 315 degrees
const VIEWS: f32 = ${V}.0;
const CELL: f32 = ${CELL}.0;
struct IOut {
  @invariant @builtin(position) pos: vec4f,
  @location(0) cur: vec4f,
  @location(1) prev: vec4f,
  @location(2) x0: vec3f,                        // the fragment's point on the quad, form space (m), relative to the sphere's centre
  @location(3) @interpolate(flat) eye: vec4f,    // the eye in form space relative to the centre; w: 1 perspective, 0 parallel (shadow)
  @location(4) @interpolate(flat) frames: vec4f, // weights of the three views blended, the heaviest first; mip level
  @location(5) @interpolate(flat) cells: vec4u,  // those views (row * VIEWS + column); form | 256 if leaves may be down on this date
  @location(6) @interpolate(flat) tree: vec4f,   // vigour, red gene, lateness, random
  @location(7) @interpolate(flat) rot: vec4f,    // heading cos, sin; scales xz, y
  @location(8) rel: vec3f,
  @location(9) @interpolate(flat) ray: vec3f,    // parallel views: the ray's direction in form space
  @location(10) @interpolate(flat) slot: u32,    // the instance (stand.js per-instance terms)
  @location(11) @interpolate(flat) fade: f32,    // the mesh's share here
  @location(12) @interpolate(flat) tint: vec3f,  // the tree's own colour about its kind's (shaders.js crownTint)
}
struct Sel { cell: vec2f, w: vec2f, upper: f32 }
fn selectFrames(dl: vec3f) -> Sel {
  var d = dl; d.y = max(d.y, 0.0); d = normalize(d);
  let g = clamp(hemiEncode(d), vec2f(0.0), vec2f(1.0)) * (VIEWS - 1.0);
  let c = min(floor(g), vec2f(VIEWS - 2.0)); let f = g - c;
  var s: Sel; s.cell = c;
  if (f.x + f.y < 1.0) { s.upper = 0.0; s.w = f; } else { s.upper = 1.0; s.w = vec2f(1.0 - f.y, 1.0 - f.x); }
  return s;
}
/** The reach of one baked view's outline along m, a direction in that view's plane (its right, its up): the outline is
 *  known along eight directions, and between two of them the reach is at most the same mix of theirs as m is. */
fn reach1(o: u32, m: vec2f) -> f32 {
  let l = length(m); if (l < 1e-5) { return 0.0; }
  let a = atan2(m.y, m.x) * 1.27323954; let k = floor(a); let f = (a - k) * 0.78539816;
  let i = u32(i32(k) + 8) % 8u;
  return l * (hull[o][i] * sin(0.78539816 - f) + hull[o][(i + 1u) % 8u] * sin(f)) * 1.41421356;
}
/** The reach along m (form space, across the view) of what the three blended views can show: a pixel stays only where
 *  the views that cover it weigh at least a half (fs: alpha 0.5), so the reach is the weighted median of the three. */
fn reach3(form: u32, s: Sel, m: vec3f) -> f32 {
  let c = array<vec2f, 3>(s.cell + vec2f(s.upper), s.cell + vec2f(1.0, 0.0), s.cell + vec2f(0.0, 1.0));
  let w = vec3f(1.0 - s.w.x - s.w.y, s.w);
  var h: vec3f;
  for (var k = 0; k < 3; k++) {
    let bs = frameBasis(hemiDecode(c[k] / (VIEWS - 1.0)));
    h[k] = reach1((form * u32(VIEWS) + u32(c[k].y)) * u32(VIEWS) + u32(c[k].x), vec2f(dot(m, bs.r), dot(m, bs.u)));
  }
  var best = 0.0;
  for (var k = 0; k < 3; k++) { if (dot(w, step(vec3f(h[k]), h)) >= 0.499) { best = max(best, h[k]); } }
  return best;
}
struct Built { o: IOut, world: vec3f }
fn build(vi: u32, ii: u32, toEye: vec3f, parallel: bool) -> IOut {
  var o: IOut;
  let slot = vis[D.base + ii];
  o.slot = slot;
  let I = instAt(slot); let form = u32(I.b.w + 0.5); let Fm = FM[form]; let pl = place(I, Fm);
  let sc = vec3f(pl.sxz, pl.sy, pl.sxz);
  let centre = I.a.xyz + vec3f(0.0, Fm.a.x * 0.5 * pl.sy, 0.0);
  var to = toEye; var dist = 1.0;
  if (!parallel) { to = F.camPos.xyz - centre; dist = length(to); }
  let bz = normalize(to);
  let bx = normalize(cross(vec3f(0.0, 1.0, 0.0), bz) + vec3f(1e-5, 0.0, 0.0)); let by = cross(bz, bx);
  let eyeL = rotYInv(pl.cs, to) / sc;
  let s = selectFrames(eyeL);
  let d = lodDist(I, F.camPos.xyz);
  let pxm = dist * F.proj.y * 2.0 / F.res.y;                     // metres per pixel at the tree
  let texel = 2.0 * Fm.b.z * max(pl.sxz, pl.sy) / FIT / CELL;     // metres per atlas texel
  let mip = select(log2(max(pxm / texel, 1.0)), 0.0, parallel);
  // Eight corners: the crown's box in the picture with its corners cut, instead of the square about its bounding
  // sphere (three quarters of that square's fragments were empty). Margins: a texel of the mip read, and the parallax
  // of a near view against the parallel one the outlines are for.
  let grow1 = select(1.0 + 0.45 * Fm.b.z * max(pl.sxz, pl.sy) / dist, 1.0, parallel); let grow0 = texel * exp2(min(mip, 3.0));
  let q = 0.70710678;
  let dirs = array<vec2f, 3>(vec2f(1, 0), vec2f(0, 1), vec2f(q, q));
  // This corner's quarter: the two sides that meet there, and the cut between them.
  let quarter = vi >> 1u; let sg = vec2f(select(-1.0, 1.0, quarter == 0u || quarter == 3u), select(-1.0, 1.0, quarter < 2u));
  var r3: vec3f;
  for (var k = 0; k < 3; k++) { let m = dirs[k] * sg; r3[k] = reach3(form, s, rotYInv(pl.cs, bx * m.x + by * m.y) * sc) * grow1 + grow0; }
  let onSide = (vi & 1u) == (quarter & 1u);   // the corner on the left or right side; else on the top or bottom
  let cut = 1.41421356 * r3.z;
  let c = sg * select(vec2f(clamp(cut - r3.y, 0.0, r3.x), r3.y), vec2f(r3.x, clamp(cut - r3.x, 0.0, r3.y)), onSide);
  let off = bx * c.x + by * c.y;
  // A cascade this coarse takes the crown as a card across the sun's rays. Through the crown's middle it would shade the crown's own far half, which the
  // crown's leaves already do (crownSun): twice shaded, the woods from the air were near black out to the last fine cascade and pale beyond. So the
  // card stands on the crown's far side, where it shades the ground and the neighbours only.
  var world = centre + off;
  if (parallel) { world -= bz * (1.3 * Fm.a.z * pl.sxz); }
  let rel = curve(world - F.camPos.xyz);
  o.pos = F.viewProj * vec4f(rel, 1.0);
  o.cur = F.viewProjNJ * vec4f(rel, 1.0);
  o.prev = F.prevViewProj * vec4f(curve(world - F.prevCamPos.xyz), 1.0);
  o.rel = rel;
  o.x0 = rotYInv(pl.cs, off) / sc;
  o.eye = vec4f(eyeL, select(1.0, 0.0, parallel));
  o.ray = -normalize(eyeL);
  // Heaviest view first: a pixel it leaves empty is often settled without reading the others (cover).
  var w = vec3f(1.0 - s.w.x - s.w.y, s.w);
  let W1 = u32(VIEWS); let c0 = u32(s.cell.y) * W1 + u32(s.cell.x);
  var cells = vec3u(c0 + u32(s.upper) * (W1 + 1u), c0 + 1u, c0 + W1);
  if (w.y > w.x) { w = w.yxz; cells = cells.yxz; }
  if (w.z > w.x) { w = w.zyx; cells = cells.zyx; }
  // A bare crown is read half a level coarser: its twigs are a tenth of a texel, and at the pixel's own size what is seen is the painted sprays' holes and
  // scraps, dark against a bright sky. A photograph shows a haze that thickens toward the foot.
  let bare = !parallel && bareness(SP[u32(Fm.b.x + 0.5)], V.season.x, I.c.z) > 0.6;
  o.frames = vec4f(w, min(mip + select(0.0, 0.6, bare), 3.0));
  o.cells = vec4u(cells, form | select(0u, 256u, mayShed(SP[u32(Fm.b.x + 0.5)], V.season.x, I.c.z)));
  o.fade = meshFade(d, V);
  o.tint = tintOf(slot, I.b.z);
  // w: how far the canopy sheet has taken over (canopy.js fades in by the same horizontal distance).
  o.tree = vec4f(I.c.xyz, smoothstep(V.range.w - V.range2.x, V.range.w, distance(I.a.xz, F.camPos.xz)));
  o.rot = vec4f(pl.cs, pl.sxz, pl.sy);
  return o;
}
@vertex fn vs(@builtin(vertex_index) vi: u32, @builtin(instance_index) ii: u32) -> IOut { return build(vi, ii, vec3f(0.0), false); }
@vertex fn vsShadow(@builtin(vertex_index) vi: u32, @builtin(instance_index) ii: u32) -> IOut { return build(vi, ii, F.sunDir.xyz, true); }

/** Where the view ray through this fragment meets baked view cell's picture, as atlas coordinates; x < 0 outside it. */
fn tapUv(cell: u32, x0: vec3f, ray: vec3f, rb: f32) -> vec2f {
  let c = vec2f(f32(cell % u32(VIEWS)), f32(cell / u32(VIEWS)));
  let d = hemiDecode(c / (VIEWS - 1.0));
  let bs = frameBasis(d);
  // Where the ray meets this view's plane through the centre.
  let dn = dot(ray, d);
  let X = x0 - ray * (dot(x0, d) / select(dn, -0.05, dn > -0.05));
  let uv = vec2f(dot(X, bs.r), dot(X, bs.u)) / rb * FIT * 0.5 + 0.5;
  if (any(uv < vec2f(0.004)) || any(uv > vec2f(0.996))) { return vec2f(-1.0); }
  return (c + vec2f(uv.x, 1.0 - uv.y)) / VIEWS;
}
struct Surf { A: vec4f, N: vec4f }
struct Cover { A: vec4f, a: vec2f, b: vec2f, c: vec2f }   // the blended A (alpha < 0.5: nothing here) and where each view was read
fn cover(i: IOut, least: f32) -> Cover {
  let form = i.cells.w & 255u; let rb = FM[form].b.z; let layer = i32(form); let lod = i.frames.w;
  var ray = i.ray;
  if (i.eye.w > 0.5) { ray = normalize(i.x0 - i.eye.xyz); }
  // The test is on the sum: once what is left to read cannot lift it to the least that counts, the pixel is empty.
  var o: Cover;
  o.a = tapUv(i.cells.x, i.x0, ray, rb);
  if (o.a.x >= 0.0) { o.A = textureSampleLevel(impA, impS, o.a, layer, lod) * i.frames.x; }
  if (o.A.a + i.frames.y + i.frames.z < least) { return o; }
  o.b = tapUv(i.cells.y, i.x0, ray, rb);
  if (o.b.x >= 0.0) { o.A += textureSampleLevel(impA, impS, o.b, layer, lod) * i.frames.y; }
  if (o.A.a + i.frames.z < least) { return o; }
  o.c = tapUv(i.cells.z, i.x0, ray, rb);
  if (o.c.x >= 0.0) { o.A += textureSampleLevel(impA, impS, o.c, layer, lod) * i.frames.z; }
  return o;
}
fn normals(i: IOut, t: Cover) -> vec4f {
  let layer = i32(i.cells.w & 255u); let lod = i.frames.w;
  var N = vec4f(0.0);
  if (t.a.x >= 0.0) { N += textureSampleLevel(impN, impS, t.a, layer, lod) * i.frames.x; }
  if (t.b.x >= 0.0) { N += textureSampleLevel(impN, impS, t.b, layer, lod) * i.frames.y; }
  if (t.c.x >= 0.0) { N += textureSampleLevel(impN, impS, t.c, layer, lod) * i.frames.z; }
  return N;
}
/** The fragment's place in the crown (form space, from the root): the quad's point pushed along the view by the baked depth. */
fn placeIn(i: IOut, Fm: Form, depth: f32) -> vec3f {
  return i.x0 + normalize(i.eye.xyz) * ((depth - 0.5) * 2.0 * Fm.b.z / FIT) + vec3f(0.0, Fm.a.x * 0.5, 0.0);
}
fn pigments(i: IOut, Fm: Form, at: vec3f, sky: f32, lr: f32) -> Pig {
  return leafPigments(SP[u32(Fm.b.x + 0.5)], V.season.x, i.tree.z, leafExposure(sky, rotY(i.rot.xy, at - vec3f(0.0, (Fm.a.w + Fm.a.x) * 0.5, 0.0))), lr, i.tree.y, i.tree.x);
}
// Two draws of the same corners. The first writes depth where the crowns are (fsDepth: the cut-out alone); the second
// shades what is left at exactly that depth (fs, compare equal, no discard), so each pixel is shaded once whatever
// stands behind it, and a tile-based GPU can drop hidden fragments before shading.
// Where the cut falls for wood, this frame at this pixel. ign is made of rows, and it moves with the frame: where the picture moves along
// with it, the rows stand still on the trees and show as dots (a phone in a turn, December 2026). Turned or mirrored from one frame to
// the next, no movement follows all four: the strongest pattern left over 20 speeds is 2 %, from 4 (a model of post.js's filter on a flat
// crown, at a phone's and a laptop's scale). Plain random numbers left dark specks.
fn wood(p: vec2f, f: f32) -> f32 {
  let k = u32(f) & 3u; let q = select(p.yx, p, k > 1u) + vec2f(37.0, 17.0);
  return ign(vec2f(select(q.x, 8192.0 - q.x, (k & 1u) == 1u), q.y), floor(f * 0.25));
}
@fragment fn fsDepth(i: IOut) {
  let dn = ign(i.pos.xy, F.misc.y);
  if ((i.fade > 0.0 && dn <= i.fade) || dn <= i.tree.w) { discard; return; }
  // Twigs are thinner than a texel, and cut at a half they fall into pieces that hang in the air. So wood is drawn by its share of
  // the pixel, over the frames the temporal filter holds; leaves keep the half.
  // (A tree that has shed: a fifth denser than its painted twigs, for the finest ones no texel holds. Its few dead leaves are the wood's company, a dot
  // each if they were cut at the half.)
  let shed = (i.cells.w & 256u) != 0u && bareness(SP[u32(FM[i.cells.w & 255u].b.x + 0.5)], V.season.x, i.tree.z) > 0.6;
  let share = (0.04 + 0.92 * wood(i.pos.xy, F.misc.y)) * select(1.0, 0.82, shed); let least = min(share, 0.5);
  let t = cover(i, least);
  // Leaves: half way between a cut at the half and their share. Cut hard, a crown against the sky was a blob of paper scraps; a real one's rim and its
  // holes are finer than a pixel and let light through.
  if (t.A.a < select(share, 0.25 + 0.5 * share, t.A.b > 0.5 * t.A.a && !shed)) { discard; return; }
  if ((i.cells.w & 256u) != 0u && t.A.b > 0.5 * t.A.a) {
    let N = normals(i, t) / t.A.a; let Fm = FM[i.cells.w & 255u];
    if (pigments(i, Fm, placeIn(i, Fm, N.b), N.a, t.A.g / t.A.a).present < 0.5 && hash21(floor(t.a * CELL * VIEWS) + i.tree.w) > BARE) { discard; return; }
  }
}
@fragment fn fs(i: IOut) -> GOut {
  let t = cover(i, 0.0);
  let s = Surf(t.A, normals(i, t));
  let form = i.cells.w & 255u; let Fm = FM[form];
  let inv = 1.0 / s.A.a;
  let shade = s.A.r * inv; let lr = s.A.g * inv; var blade = s.A.b * inv;
  let nrm = s.N.rg * inv; let depth = s.N.b * inv; let sky = s.N.a * inv;
  let sp = SP[u32(Fm.b.x + 0.5)];
  let pl0 = placeIn(i, Fm, depth);
  let pg = pigments(i, Fm, pl0, sky, lr);
  if (pg.present < 0.5) { blade = 0.0; }
  var o: GOut;
  o.motion = vec4f(motionOf(i.cur, i.prev), 0.0, 0.0);
  let sc = vec3f(i.rot.z, i.rot.w, i.rot.z);
  let nl = octDecode(nrm);
  let twig = select(sat(shade * 2.0 - 1.0), 0.0, blade > 0.4);
  let N = normalize(mix(normalize(rotY(i.rot.xy, nl / sc)), twigFacing(-normalize(i.rel), F.sunDir.xyz), twig));
  let viewL = normalize(i.eye.xyz);
  let pl = pl0;
  let Ll = normalize(rotYInv(i.rot.xy, F.sunDir.xyz) / sc);
  // The stand (stand.js) at this height in the crown: the sky the neighbours leave open; and beyond the reach of the
  // finer shadow cascades (whose texels there are wider than a crown), the sun the crowns toward it leave.
  let st = standAt(i.slot, (pl.y - Fm.a.w) / max(Fm.a.x - Fm.a.w, 0.5));
  // The beam through the crown is a mean over the leaf-density grid's cells (a fifth of the crown); a leaf cluster
  // inside one is either in a sunfleck or not, lit with that probability. Threshold a noise of the cluster scale
  // against it (in the form's own space, so it holds still on the tree): sunlit clusters and dark pockets instead of
  // a smooth dome. Veg notebook r16, canopy crop at chase against pt.js: luma SD 0.033 -> 0.036 (ref 0.046), 2 px
  // high-pass 0.39 -> 0.44 (ref 0.435), saturation 0.513 -> 0.500 (ref 0.485); FLIP 0.263 -> 0.267 (the flecks
  // cannot fall on the reference's own). Value noise is not uniform: the mean drifts a little toward the middle.
  let T0 = crownSun(pl + Ll * 0.35, Ll, Fm, form);
  let nz = vn3(pl * sc / SPECK.y + vec3f(f32(i.slot % 997u) * 7.31, 0.0, 0.0));
  let sunVis = mix(T0, smoothstep(nz - 0.12, nz + 0.12, T0), SPECK.x) * mix(1.0, st.y, smoothstep(1800.0, 2600.0, length(i.rel)));
  let leafA = winterGreen(leafRefl(pg.load), sp, V.season.x) * i.tint * (shade * 1.9921875);
  let barkA = mix(sp.bark.rgb, TWIG, twig) * mix(1.0, luma(i.tint), 0.5);
  o.albedo = vec4f(mix(barkA, leafA, blade), SPECK.z);
  o.normal = vec4f(N, select(0.0, ${MAT_LEAF}.0, blade > 0.4));
  // a: 1 - the sky behind the leaf reaching its back through the crown, along the view (as the mesh writes it).
  let bare = select(bareness(sp, V.season.x, i.tree.z), 0.0, blade > 0.4);
  let back = crownSun(pl - viewL * 0.35, -viewL, Fm, form);
  o.mat = vec4f(select(0.0, sunVis, blade > 0.4), mix(SKYV.x, 1.0, pow(openSky(sky, bare), SKYV.y)) * openSky(st.x, bare), blade * 0.85, select(0.0, 1.0 - back, blade > 0.4));
  return o;
}
// A shadow takes the nearest view alone: at most ten degrees off the sun's, where the blend is for the eye.
@fragment fn fsShadow(i: IOut) {
  let form = i.cells.w & 255u;
  let at = tapUv(i.cells.x, i.x0, i.ray, FM[form].b.z);
  if (at.x < 0.0) { discard; }
  let A = textureSampleLevel(impA, impS, at, i32(form), i.frames.w);
  // Bare wood shades by its share, as the eye's draw has it; the numbers stay with the tree, so its shadow holds still.
  if (A.a < select(0.04 + 0.92 * hash21(floor(at * CELL * VIEWS)), 0.5, A.b > 0.5 * A.a)) { discard; }
}`;

export async function createImpostors(ctx, { forms, cfg, shared, high, WGSL }) {
  const { gpu, Q, GB } = ctx, { device } = gpu;
  const NF = forms.length, V = Number(Q.get("impV") ?? (high ? 6 : 7)), CELL = Number(Q.get("impC") ?? (high ? 64 : 112)), S = V * CELL, MIPS = 4;
  const U = GPUTextureUsage;
  const mkT = (label) => device.createTexture({ label, format: "rgba8unorm", size: [S, S, NF], mipLevelCount: MIPS, usage: U.TEXTURE_BINDING | U.RENDER_ATTACHMENT });
  const impA = mkT("veg impostor A"), impN = mkT("veg impostor N");
  const tA = device.createTexture({ format: "rgba8unorm", size: [2 * S, 2 * S], usage: U.TEXTURE_BINDING | U.RENDER_ATTACHMENT });
  const tN = device.createTexture({ format: "rgba8unorm", size: [2 * S, 2 * S], usage: U.TEXTURE_BINDING | U.RENDER_ATTACHMENT });
  const tD = device.createTexture({ format: "depth32float", size: [2 * S, 2 * S], usage: U.RENDER_ATTACHMENT });
  WGSL.impostorBake = bakeWGSL(cfg); WGSL.impostorDown = downWGSL; WGSL.impostor = drawWGSL(cfg, V, CELL, (Q.get("impSpeck") ?? "1,1.2").split(",").map(Number), (Q.get("impSky") ?? "0.15,1.5").split(",").map(Number));
  const bakeMod = await shader(gpu, "veg impostor bake", WGSL.impostorBake), downMod = await shader(gpu, "veg impostor down", downWGSL), drawMod = await shader(gpu, "veg impostor", WGSL.impostor);

  // ---- bake ----
  const bglB = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { hasDynamicOffset: true, minBindingSize: 48 } }] });
  const bakeU = new Float32Array(NF * V * V * 64), bakeB = device.createBuffer({ size: bakeU.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const gB = device.createBindGroup({ layout: bglB, entries: [{ binding: 0, resource: { buffer: bakeB, size: 48 } }] });
  const rgba = [{ format: "rgba8unorm" }, { format: "rgba8unorm" }];
  const bakeP = await renderPipeline(device, { label: "veg impostor bake", layout: device.createPipelineLayout({ bindGroupLayouts: [bglB, shared.bgl1] }),
    vertex: { module: bakeMod, entryPoint: "vs", buffers: shared.buffers }, fragment: { module: bakeMod, entryPoint: "fs", targets: rgba },
    primitive: { topology: "triangle-list", cullMode: "none" }, depthStencil: { format: "depth32float", depthWriteEnabled: true, depthCompare: "greater" } });
  const bglD = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: {} }, { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: {} }] });
  const downL = device.createPipelineLayout({ bindGroupLayouts: [bglD] });
  const downP = (entry) => renderPipeline(device, { label: "veg impostor " + entry, layout: downL, vertex: { module: downMod, entryPoint: "vs" }, fragment: { module: downMod, entryPoint: entry, targets: rgba }, primitive: { topology: "triangle-list" } });
  const firstP = await downP("fsFirst"), nextP = await downP("fs");
  const view = (t, layer, mip) => t.createView({ dimension: "2d", baseArrayLayer: layer, arrayLayerCount: 1, baseMipLevel: mip, mipLevelCount: 1 });
  const tAv = tA.createView(), tNv = tN.createView(), tDv = tD.createView();
  const hemi = (u, v) => { const px = u * 2 - 1, py = v * 2 - 1, tx = (px + py) / 2, tz = (px - py) / 2, y = 1 - Math.abs(tx) - Math.abs(tz), l = Math.hypot(tx, y, tz); return [tx / l, y / l, tz / l]; };
  // What a later bake (another day's leaves) asks of each form: the meshes themselves may be gone from the page's memory by then.
  const drawn = forms.map((f) => ({ top: f.mesh.top, count: f.mesh.indices0.length }));
  let bakedDay = -1e9;
  function bake(day) {
    bakedDay = day;
    forms.forEach((f, k) => {
      for (let j = 0; j < V; j++) for (let i = 0; i < V; i++) {
        const d = hemi(i / (V - 1), j / (V - 1));
        bakeU.set([...d, 0, 0, drawn[k].top / 2, 0, f.bound, day, k, -8, 0], (k * V * V + j * V + i) * 64);
      }
    });
    device.queue.writeBuffer(bakeB, 0, bakeU);
    const enc = device.createCommandEncoder({ label: "veg impostor bake" });
    forms.forEach((f, k) => {
      const pass = enc.beginRenderPass({ colorAttachments: [tAv, tNv].map((v) => ({ view: v, loadOp: "clear", storeOp: "store", clearValue: [0, 0, 0, 0] })), depthStencilAttachment: { view: tDv, depthLoadOp: "clear", depthStoreOp: "discard", depthClearValue: 0 } });
      pass.setPipeline(bakeP); pass.setBindGroup(1, shared.g1); pass.setVertexBuffer(0, shared.meshV); pass.setIndexBuffer(shared.meshI, "uint32");
      for (let j = 0; j < V; j++) for (let i = 0; i < V; i++) {
        pass.setViewport(i * 2 * CELL, j * 2 * CELL, 2 * CELL, 2 * CELL, 0, 1);
        pass.setBindGroup(0, gB, [(k * V * V + j * V + i) * 256]);
        pass.drawIndexed(drawn[k].count, 1, f.first0, f.base, 0);
      }
      pass.end();
      for (let m = 0; m < MIPS; m++) {
        const src = m === 0 ? [tAv, tNv] : [view(impA, k, m - 1), view(impN, k, m - 1)];
        const p2 = enc.beginRenderPass({ colorAttachments: [view(impA, k, m), view(impN, k, m)].map((v) => ({ view: v, loadOp: "clear", storeOp: "store", clearValue: [0, 0, 0, 0] })) });
        p2.setPipeline(m === 0 ? firstP : nextP);
        p2.setBindGroup(0, device.createBindGroup({ layout: bglD, entries: [{ binding: 0, resource: src[0] }, { binding: 1, resource: src[1] }] }));
        p2.draw(3); p2.end();
      }
    });
    device.queue.submit([enc.finish()]);
  }

  const outline = device.createBuffer({ label: "tree outline", size: OUTLINE.length * 2, usage: GPUBufferUsage.INDEX, mappedAtCreation: true });
  new Uint16Array(outline.getMappedRange()).set(OUTLINE);
  outline.unmap();
  const hulls = new Float32Array(NF * V * V * 8);
  forms.forEach((f, k) => hulls.set(f.mesh.supports?.length === V * V * 8 ? f.mesh.supports : supports(f.mesh, V), k * V * V * 8));
  const hullB = device.createBuffer({ label: "tree outlines by view", size: hulls.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
  device.queue.writeBuffer(hullB, 0, hulls);
  // ---- draw ----
  const bgl3 = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: { viewDimension: "2d-array" } }, { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { viewDimension: "2d-array" } }, { binding: 2, visibility: GPUShaderStage.FRAGMENT, sampler: {} }, { binding: 3, visibility: GPUShaderStage.VERTEX, buffer: { type: "read-only-storage" } }] });
  const layout = device.createPipelineLayout({ bindGroupLayouts: [shared.bgl0, shared.bgl1, shared.bgl2, bgl3] });
  const impS = device.createSampler({ magFilter: "linear", minFilter: "linear", mipmapFilter: "linear", addressModeU: "clamp-to-edge", addressModeV: "clamp-to-edge" });
  const g3 = device.createBindGroup({ layout: bgl3, entries: [{ binding: 0, resource: impA.createView({ dimension: "2d-array" }) }, { binding: 1, resource: impN.createView({ dimension: "2d-array" }) }, { binding: 2, resource: impS }, { binding: 3, resource: { buffer: hullB } }] });
  const unclipped = gpu.features.has("depth-clip-control") ? { unclippedDepth: true } : {};
  const drawP = await renderPipeline(device, { label: "veg impostor", layout, vertex: { module: drawMod, entryPoint: "vs" }, fragment: { module: drawMod, entryPoint: "fs", targets: GB.map((format) => ({ format })) },
    primitive: { topology: "triangle-list", cullMode: "none" }, depthStencil: { format: "depth32float", depthWriteEnabled: false, depthCompare: "equal" } });
  const depthP = await renderPipeline(device, { label: "veg impostor depth", layout, vertex: { module: drawMod, entryPoint: "vs" }, fragment: { module: drawMod, entryPoint: "fsDepth", targets: GB.map((format) => ({ format, writeMask: 0 })) },
    primitive: { topology: "triangle-list", cullMode: "none" }, depthStencil: { format: "depth32float", depthWriteEnabled: true, depthCompare: "greater" } });
  const shadowP = await renderPipeline(device, { label: "veg impostor shadow", layout, vertex: { module: drawMod, entryPoint: "vsShadow" }, fragment: { module: drawMod, entryPoint: "fsShadow", targets: [] },
    primitive: { topology: "triangle-list", cullMode: "none", ...unclipped }, depthStencil: { format: "depth32float", depthWriteEnabled: true, depthCompare: "greater", depthBias: -2, depthBiasSlopeScale: -2.0 } });

  return {
    views: V, cell: CELL, bytes: 2 * NF * S * S * 4 * 85 / 64, textures: { impA, impN },
    update(state) { if (Math.abs(state.day - bakedDay) > 1.5) bake(state.day); },
    /** drawBuckets(pass): the camera's impostor buckets, nearest first. */
    draw(pass, g0, drawBuckets) {
      pass.setBindGroup(0, g0); pass.setBindGroup(1, shared.g1); pass.setBindGroup(3, g3); pass.setIndexBuffer(outline, "uint16");
      for (const p of [depthP, drawP]) { pass.setPipeline(p); drawBuckets(pass); }
    },
    drawShadow(pass, k, g0, drawBucket) { pass.setPipeline(shadowP); pass.setBindGroup(0, g0); pass.setBindGroup(1, shared.g1); pass.setBindGroup(3, g3); pass.setIndexBuffer(outline, "uint16"); drawBucket(pass); },
  };
}
