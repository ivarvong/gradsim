// Modelled clouds. Each cumulus is grown, not extruded: a convective-plume model stacks rising bubbles into a
// skeleton of spheres (specimen skeletons, below); the GPU turns the skeleton into a signed distance field, adds
// two octaves of cauliflower to it, and stores it as a voxel volume with a baked sky-visibility term beside it.
// The march instances these volumes across the sky (weather.js places them) and adds the octaves the voxels are
// too coarse for. This is the direction of Schneider's voxel clouds ("Nubis, Evolved", SIGGRAPH Advances 2022;
// "Nubis Cubed", 2023): model the cloud as a distance field, erode and billow at the boundary. Written from the
// papers' descriptions; no code from elsewhere.
//
// One specimen is VOX^3 voxels of rgba8unorm (r30: 8 slots of 96^3 rgba16float, 56.6 MB; now 32 slots of 64^3
// rgba8unorm, 32 MB: four times the shapes in less memory; the march's billow octaves carry the detail below the
// voxel) over the box x, z in [-1, 1], y in [0, box] (units of the cloud's
// column radius; H is the height the skeleton grows to):
// (box = 1.3 H + 0.2: room for the puffs above the skeleton)
//   r  distance outside the cloud's surface, in column radii (negative inside), stored as (D - D_MIN) / D_SPAN
//   g  sky visibility: the share of the upper hemisphere's light that reaches this point through the cloud itself
//   b  the same toward the lower hemisphere (the ground's light on the base);  a  unused (1)
// The atlas stacks the specimens along z.
import { FIT } from "../fit.js";
import { shader, computePipeline } from "../gpu.js";

export const VOX = FIT.voxels;
/** The atlas tiles slots TILE_X across and stacks rows along z (a 3D texture is at most 2048 deep). */
export const TILE_X = 4;
export const ATLAS_FMT = "rgba8unorm";
/** The stored distance (column radii), square-root encoded: v = 0.5 + 0.5 sign(D) sqrt(|D| / range), the range 0.3
 *  inside and 0.5 outside. Linear 8 bits was 0.003 radii a step, 8 m on a 2.5 km tower against a 4-16 m density ramp:
 *  bands (r37). Near the surface, where it matters, a step is now ~0.0007 radii (2 m on that tower). */
export const D_IN = 0.3, D_OUT = 0.5;
export const decodeD = (v) => { const s = v * 2 - 1; return s > 0 ? s * s * D_OUT : -s * s * D_IN; };
/** Decode an atlas texel: distance (radii), sky visibility up, down. */
export const SPEC_DECODE_WGSL = /* wgsl */`
fn specDecode(v: vec4f) -> vec4f { let s = v.r * 2.0 - 1.0; return vec4f(select(-s * s * ${D_IN}, s * s * ${D_OUT}, s > 0.0), v.g, v.b, v.a); }
fn specEncode(D: f32) -> f32 { return 0.5 + 0.5 * select(-sqrt(min(-D, ${D_IN}) / ${D_IN}), sqrt(min(D, ${D_OUT}) / ${D_OUT}), D > 0.0); }
/** Atlas coordinates of u (0..1 within one slot, already clamped half a voxel in) in slot. */
fn specUvw(u: vec3f, slot: f32, slots: f32) -> vec3f {
  let col = slot - ${TILE_X}.0 * floor(slot / ${TILE_X}.0 + 0.001); let row = floor(slot / ${TILE_X}.0 + 0.001);
  return vec3f((u.x + col) / ${TILE_X}.0, u.y, (u.z + row) / ceil(slots / ${TILE_X}.0));
}
`;
export const MAX_SPHERES = 1024;

/** Shared with the march and the lab: smooth unions and one octave of cauliflower on a distance field. */
export const PUFF_WGSL = /* wgsl */`
fn smin(a: f32, b: f32, k: f32) -> f32 { let t = max(k - abs(a - b), 0.0) / k; return min(a, b) - t * t * k * 0.25; }
fn smax(a: f32, b: f32, k: f32) -> f32 { return -smin(-a, -b, k); }
/** One octave of cauliflower. D: distance outside the cloud so far (negative inside). dc: the noise volume's
 *  distance to the nearest lattice point (cells / 1.2). s: the lattice's cell, in D's units. Spheres 0.45 cells in
 *  radius sit on the jittered lattice; those that touch the surface (within reach * s outside it) are joined to the
 *  cloud, with a crease where they meet it. Octave on octave this is turrets on turrets (after Quilez's fractal
 *  distance fields), every one convex, and the result is still a distance. wgt fades an octave in and out. */
fn puff(D: f32, dc: f32, s: f32, reach: f32, wgt: f32) -> f32 {
  if (wgt <= 0.0) { return D; }
  var n = (dc * 1.2 - 0.45) * s;
  n = smax(n, D - reach * s, 0.3 * s);
  return mix(D, smin(n, D, 0.1 * s), wgt);
}
/** Billows as a displacement of the surface, for the modelled clouds' finer texture: dc (the Worley distance to the
 *  nearest feature point, mean 0.65) pushes the surface out near a feature point and further in between them, by up to amp
 *  cells (out by 0.45 of it at the most, which is what a march in clear air has to keep clear of). Continuous, unlike puff(): a part-grown puff is a sphere cap on a smooth face, which lights as a dot
 *  (polka dots on the lab's tower, F02). */
fn billow(D: f32, dc: f32, s: f32, amp: f32, wgt: f32) -> f32 { return D + wgt * amp * s * (dc - 0.45); }
/** The orders of scattering after the first, per unit of sun illuminance, at optical depth tau toward the sun, for
 *  a view at cosine c to the sun; o: the baked openness (0.4 + 0.6 sky visibility). Terms 1-4 and 7-8 of the lab's
 *  source (lab.js term(): octaves after Wrenninge et al. 2013, each slower through the cloud and broader in angle),
 *  weighted by MS_FIT: a least-squares fit to the lab's path tracer over four suns (labfit2.py), not to taste.
 *  Term 9 (the face's orientation to the sun) is added in the march. Terms 5 and 6 are the sky's and the ground's mean radiance through the baked visibility. hg: HG at g 0.5 for c. */
// R01 (labfit3.py on float images, the spatial distribution and not only the mean, ten views): 0-9 as before (4, 5:
// sky and ground), 10 the forward rim (lab term 15: HG 0.8 through the optical depth behind the point along the view
// ray), 11-13 the deep octave, the face's orientation and the sky and ground scaled by the cloud's optical size
// (sizeG: a small cloud loses its diffuse light out of its sides; humilis were over-lit 1.5x). Ground kept equal to
// sky (the lab's dark backdrop cannot constrain it).
const MS_FIT = array<f32, 14>(0.0, 0.0, 0.022, 0.0, 0.186, 0.186, 0.0, 0.600, 0.0, 0.0, 2.009, 0.962, 0.742, 0.940);
/** Optical size factor: tR = extinction x column radius (optical radius). */
fn sizeG(tR: f32) -> f32 { return tR / (tR + 60.0); }
fn msFit(tau: f32, hg: f32, o: f32, g: f32) -> f32 {
  let iso = 1.0 / (4.0 * 3.14159265);
  return o * (MS_FIT[0] * iso * exp(-tau) + MS_FIT[1] * hg * exp(-0.3 * tau) + MS_FIT[2] * iso * exp(-0.1 * tau) + (MS_FIT[3] + MS_FIT[11] * g) * iso * exp(-0.03 * tau))
       + MS_FIT[6] * iso * exp(-tau) + MS_FIT[7] * hg * exp(-0.3 * tau);
}
`;

function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

/** The kinds of cumulus, by vertical development. H: height in column radii; plumes: the thermals that build it;
 *  r0: their radius; mounds: the low heaps its base is spread by (a fair-weather cumulus is 2 to 4 times as wide as
 *  it is tall: the diagonal is 1.8 radii, so H 0.42 is 4:1, 0.68 about 2.6:1, 1.05 about 1.7:1); lobes: cauliflower lobes a bubble carries (first and second generation). */
export const KINDS = {
  humilis:   { H: 0.42, plumes: 5, mounds: 16, r0: [0.24, 0.34], lobes: [5, 3] },
  mediocris: { H: 0.68, plumes: 6, mounds: 16, r0: [0.22, 0.34], lobes: [5, 3] },
  congestus: { H: 1.05, plumes: 8, mounds: 14, r0: [0.24, 0.36], lobes: [6, 3] },
  tower:     { H: 2.3, plumes: 10, mounds: 8, r0: [0.3, 0.4], lobes: [7, 4] },
};
/** The atlas: which kind each slot holds (weather.js picks slots by population). */
const COUNTS = { humilis: 10, mediocris: 10, congestus: 6, tower: 6 };   // the common clouds get the most shapes
export const SPECIMENS = Object.entries(COUNTS).flatMap(([k, n]) => Array(n).fill(k));
/** First slot and count of each kind, in population order (humilis, mediocris, congestus, tower). */
export const SLOT_BASE = [0, 10, 20, 26], SLOT_COUNT = [10, 10, 6, 6];

/** Grow one cloud's skeleton, in three generations of bubbles (column radii; x, z in [-1, 1], y up from the base).
 *  1. Plumes: thermals leave the base and rise as a neck under a head (the vortex ring at a turret's top is its widest
 *     part), entraining (widening) and leaning with the shear, each stopping at its own level of neutral buoyancy.
 *     One central plume goes highest (it is shielded from the dry air outside); a few shoulders reach half to four
 *     fifths of it; the rest are low mounds about the base. So a cloud is turrets of different heights, not a cone.
 *  2. Lobes: each bubble carries smaller bubbles on its exposed surface, facing up and out (the overturning eddies of
 *     a growing turret: Scorer's "cauliflower"), about half its radius; a lobe buried in the cloud is not kept.
 *  3. Lobes on the lobes, again about half the size. Three generations give the hierarchy a photograph shows
 *     (turret, lobe, sub-lobe: roughly 400, 180 and 80 m on a 1.5 km tower); the march adds the finer texture.
 *  Returns { kind, H, box, spheres: [x, y, z, r][], levels: [end of plumes, end of lobes] }. */
export function growSkeleton(kind, seed) {
  const K = KINDS[kind], rnd = rng(seed * 7919 + 13), R = (a, b) => a + (b - a) * rnd();
  const spheres = [], lean = [R(-0.14, 0.14), R(-0.14, 0.14)], LIM = 0.74;
  // The plan is a ragged oval, no disc: the plumes and heaps stand along it (towers stay round).
  const oval = K.H > 2 ? 1 : R(0.45, 0.95);
  const scale = Math.min(1, 0.45 + 0.35 * K.H);
  // Three forms (the towers have only the first): a heap about its middle; a bank, thermals strung along a line and each at its own
  // stage, so its outline is a skyline of unequal heads with a long low shoulder; and litter, a few parcels of very unequal size
  // with sky between them. One shape of heap, whatever its size and turn, made a fair-weather sky a field of the same puffball.
  const form = K.H > 2 ? 0 : seed % 3;
  const CEIL = K.H * 1.3 + 0.2 - 0.12;   // the volume's top, less room for the march's billows: nothing may be cut flat by it   // low clouds: smaller plumes (a humilis is a heap of small mounds)
  const cores = form === 2 ? Array.from({ length: 4 }, (_, k) => { const a = R(0, 6.2832), d = k ? R(0.4, 0.62) : R(0, 0.25); return [d * Math.cos(a), d * Math.sin(a) * 0.8, k ? R(0.1, 0.24) : R(0.3, 0.42)]; }) : null;
  const high = R(-0.45, 0.45), drawn = R(0.5, 1);   // a bank's highest head, and how far its shoulders reach
  for (let i = 0; i < K.plumes; i++) {
    const nSh = K.H > 1.2 ? 4 : 2;   // tall clouds: more shoulders, so the crown is broad (a congestus is wide at the top, not a cone)
    const main = i === 0, shoulder = i > 0 && i <= nSh;
    const d = K.H > 2 ? (main ? R(0, 0.12) : shoulder ? R(0.22, 0.4) : R(0.3, 0.52)) : main ? R(0, 0.4) : R(0.15, 0.6);
    const a = main ? R(0, 6.2832) : i * 2.39996 + R(-0.4, 0.4);
    const core = cores?.[main ? 0 : i % cores.length];
    const top = core ? K.H * R(0.5, 0.95) * core[2] / 0.42 : form === 1 && !main ? K.H * (0.25 + 0.6 * rnd() ** 1.5) : K.H * (main ? R(0.9, 0.97) : shoulder ? (K.H > 1.2 ? R(0.68, 0.9) : R(0.55, 0.85)) : R(0.25, 0.55));
    const r0 = Math.min(R(...K.r0) * scale * (main ? 1.12 : shoulder ? 1.0 : 0.85), core ? core[2] * 0.8 : 1);
    let x = d * Math.cos(a), z = d * Math.sin(a) * oval, y = r0 * 0.6;
    if (form === 1) { x = main ? high : (i / K.plumes * 1.3 - 0.65) * drawn; z = R(-0.12, 0.12); }
    if (core) { x = core[0] + R(-0.4, 0.4) * core[2]; z = core[1] + R(-0.4, 0.4) * core[2]; }
    const yHead = Math.max(Math.min(top - r0 * 1.2, CEIL - r0 * 1.2 - 0.25), y);
    while (spheres.length < MAX_SPHERES * 0.12) {
      const f = Math.min(1, y / Math.max(top, 1e-3));
      const head = y >= yHead;
      const r = r0 * (head ? 1.3 : (0.85 + 0.3 * f) * R(0.9, 1.1));
      const dist = Math.hypot(x, z);
      if (dist + r > LIM) { const k = Math.max(0, LIM - r) / Math.max(dist, 1e-6); x *= k; z *= k; }
      spheres.push([x, Math.max(y, r * 0.5), z, r]);
      if (head) break;
      const step = 0.65 * r;
      y = Math.min(y + step, yHead); x += R(-1, 1) * 0.15 * r + lean[0] * step * 2.5; z += R(-1, 1) * 0.15 * r + lean[1] * step * 2.5;
    }
  }
  // The heaps: low, wide, cut by the condensation level near their widest, so the cloud is broadest at its base.
  for (let i = 0; i < K.mounds; i++) {
    const d = 0.72 * Math.sqrt((i + 0.5) / K.mounds), a = i * 2.39996 + R(-0.5, 0.5), r = Math.min(0.3, K.H * 0.42) * R(0.5, 1.05) * (1.15 - 0.6 * d);
    const core = cores?.[i % cores.length];
    if (core) { const e = core[2] * 0.75; spheres.push([core[0] + R(-e, e), r * R(0, 0.45), core[1] + R(-e, e), Math.min(r, core[2] * R(0.4, 0.8))]); }
    else if (form === 1) { const u = R(-1, 1); spheres.push([0.68 * u, r * R(0, 0.45), R(-0.2, 0.2) * (1 - 0.5 * Math.abs(u)), r * (1.05 - 0.55 * Math.abs(u))]); }
    else spheres.push([d * Math.cos(a), r * R(0, 0.45), d * Math.sin(a) * oval, r]);
  }
  const n0 = spheres.length;
  // Distance from p to the union of spheres [0, n): a lobe is kept only where it stands out of what is there.
  const dist = (p, n) => { let m = 1e9; for (let k = 0; k < n; k++) { const s = spheres[k]; m = Math.min(m, Math.hypot(p[0] - s[0], p[1] - s[1], p[2] - s[2]) - s[3]); } return m; };
  const grow = (from, to, count, [ka, kb]) => {
    for (let i = from; i < to && spheres.length < MAX_SPHERES; i++) {
      const [px, py, pz, pr] = spheres[i];
      const hl = Math.hypot(px, pz), out = hl > 1e-3 ? [px / hl, pz / hl] : [0, 0];
      const up = Math.min(1, py / Math.max(K.H, 0.3));   // higher in the cloud: more lobes, more upward
      const n = Math.round(count * (0.7 + 0.6 * up));
      for (let j = 0, tries = 0; j < n && tries < n * 4 && spheres.length < MAX_SPHERES; tries++) {
        // A direction on the bubble's surface, up and out from the cloud's axis.
        let dx = R(-1, 1), dy = R(-1, 1), dz = R(-1, 1);
        const l = Math.hypot(dx, dy, dz); if (l > 1 || l < 1e-3) continue;
        dx = dx / l + out[0] * 0.6; dy = dy / l + 0.35 + 0.4 * up; dz = dz / l + out[1] * 0.6;
        const dl = Math.hypot(dx, dy, dz); dx /= dl; dy /= dl; dz /= dl;
        const rc = pr * R(ka, kb) * (dy < 0 ? 0.8 : 1);
        const c = [px + dx * pr * 0.78, py + dy * pr * 0.78, pz + dz * pr * 0.78];
        if (c[1] - rc * 0.3 < 0.03) continue;                                // not under the base
        if (c[1] + rc > CEIL) continue;                                       // nor through the volume's top
        const ch = Math.hypot(c[0], c[2]);
        if (ch + rc > 0.9) continue;                                         // inside the specimen's box
        if (dist([c[0] + dx * rc, c[1] + dy * rc, c[2] + dz * rc], spheres.length) < rc * 0.2) continue;   // buried: its crown must stand out
        spheres.push([...c, rc]); j++;
      }
    }
  };
  grow(0, n0, K.lobes[0], [0.36, 0.56]);
  const n1 = spheres.length;
  grow(n0, n1, K.lobes[1], [0.34, 0.52]);
  return { kind, H: K.H, box: K.H * 1.3 + 0.2, spheres, levels: [n0, n1] };
}

const BAKE_CS = PUFF_WGSL + /* wgsl */`
struct Spec { n: vec4f, s: array<vec4f, ${MAX_SPHERES}> }   // n: sphere count, box height, slot, end of the plumes
@group(0) @binding(0) var<uniform> S: Spec;
@group(0) @binding(1) var noiseT: texture_3d<f32>;
@group(0) @binding(2) var linR: sampler;
@group(0) @binding(3) var outT: texture_storage_3d<rgba16float, write>;
@compute @workgroup_size(4, 4, 4) fn cs(@builtin(global_invocation_id) id: vec3u) {
  if (any(id >= vec3u(${VOX}u))) { return; }
  let u = (vec3f(id) + 0.5) / ${VOX}.0;
  var p = vec3f(u.x * 2.0 - 1.0, u.y * S.n.y, u.z * 2.0 - 1.0);
  // A gentle warp, so no bubble is a perfect sphere (a few hundredths of the column: not a texture of its own).
  let nw = textureSampleLevel(noiseT, linR, p * 0.9 + vec3f(0.137, 0.291, 0.713) * (S.n.z + 1.0), 0.0);
  p += (vec3f(nw.b, textureSampleLevel(noiseT, linR, p.zxy * 0.9 + 0.5, 0.0).b, nw.b * 0.5 + 0.25) - 0.5) * 0.06;
  // The plumes merge broadly (one body); each lobe joins its bubble with a crease about a tenth of its radius wide:
  // the deep, dark clefts between cauliflower heads.
  var D = 1e3;
  let n = i32(S.n.x); let n0 = i32(S.n.w);
  for (var i = 0; i < n; i++) {
    let b = S.s[i];
    let d = length(p - b.xyz) - b.w;
    if (d > D + 0.1) { continue; }
    D = smin(D, d, select(0.15 * b.w, 0.08, i < n0));
  }
  // What no pile of spheres has: turrets within turrets, and margins torn by the dry air mixed in. Three octaves of
  // billow a third, a sixth and a twelfth of the radius across (a voxel is a fiftieth), and an erosion by smooth noise,
  // drawn out level, that takes the most from the low flanks. Baked, so the march pays nothing for it.
  let o = vec3f(0.37, 0.11, 0.59) * (S.n.z + 1.0);
  let bl = textureSampleLevel(noiseT, linR, p * 0.735 + o, 0.0);
  let er = textureSampleLevel(noiseT, linR, p * vec3f(0.42, 0.8, 0.42) + o.zxy, 0.0);
  let low = 1.0 - smoothstep(0.1, 0.75, p.y * 1.3 / (S.n.y - 0.2));
  D += 0.16 * (bl.r - 0.5) + 0.1 * (bl.g - 0.5) + 0.055 * (bl.a - 0.5);
  D += mix(0.22, 0.6, low) * max(er.b - 0.49, -0.09);
  D = smax(D, length(p.xz) - 0.96, 0.06);                      // nothing reaches the volume's sides
  // The condensation level: a flat base.
  D = smax(D, 0.03 - p.y, 0.04);
  textureStore(outT, id, vec4f(D, 1.0, 1.0, 1.0));   // one slot at a time into a VOX^3 scratch volume
}`;

// Sky visibility: for each voxel, the light of each hemisphere that gets through the cloud to it, estimated with
// six rays a hemisphere through the baked distance field (density from distance, a fixed extinction per column
// radius). It stands for the diffuse light deep orders of scattering carry: bright crowns, dim creases, dark cores.
const VIS_CS = SPEC_DECODE_WGSL + /* wgsl */`
@group(0) @binding(0) var srcT: texture_3d<f32>;
@group(0) @binding(1) var linC: sampler;
@group(0) @binding(2) var outT: texture_storage_3d<${ATLAS_FMT}, write>;
@group(0) @binding(3) var<uniform> P: vec4f;   // slot, H, extinction per column radius, slots
fn dens(p: vec3f) -> f32 {
  if (any(abs(p.xz) > vec2f(1.0)) || p.y < 0.0 || p.y > P.y) { return 0.0; }
  let lim = 0.5 / ${VOX}.0;
  let uvw = clamp(vec3f(p.x * 0.5 + 0.5, p.y / P.y, p.z * 0.5 + 0.5), vec3f(lim), vec3f(1.0 - lim));
  return clamp(-textureSampleLevel(srcT, linC, uvw, 0.0).r / 0.04, 0.0, 1.0);
}
fn vis(p: vec3f, sgn: f32) -> f32 {
  var sum = 0.0;
  for (var k = 0; k < 6; k++) {
    let a = f32(k) * 1.0472 + 0.3; let cz = select(0.55, 0.93, k % 2 == 0);
    let d = vec3f(cos(a) * sqrt(1.0 - cz * cz), cz * sgn, sin(a) * sqrt(1.0 - cz * cz));
    var tau = 0.0; var t = 0.02; var dt = 0.03;
    for (var s = 0; s < 14; s++) { tau += dens(p + d * t) * dt; t += dt; dt *= 1.25; }
    sum += exp(-tau * P.z) * cz;
  }
  return sum / (3.0 * 0.55 + 3.0 * 0.93);
}
@compute @workgroup_size(4, 4, 4) fn cs(@builtin(global_invocation_id) id: vec3u) {
  if (any(id >= vec3u(${VOX}u))) { return; }
  let u = (vec3f(id) + 0.5) / ${VOX}.0;
  let p = vec3f(u.x * 2.0 - 1.0, u.y * P.y, u.z * 2.0 - 1.0);
  let sl = u32(P.x);
  let at = vec3i(vec3u(id.x + (sl % ${TILE_X}u) * ${VOX}u, id.y, id.z + (sl / ${TILE_X}u) * ${VOX}u));
  let D = textureLoad(srcT, vec3i(id), 0).r;
  textureStore(outT, at, vec4f(specEncode(D), vis(p, 1.0), vis(p, -1.0), 1.0));
}`;

export const WGSL = { "bake.compute": BAKE_CS, "vis.compute": VIS_CS };

/** Grow and bake the atlas. noise: createCloudNoise's volumes. Returns { atlas (GPUTexture 3D, VOX x VOX x VOX * n),
 *  view, count, specimens: [{ kind, H, spheres }] }. */
export async function createSpecimens(gpu, noise, { reach = 0.28, seed = 1, kinds = SPECIMENS, late = false } = {}) {
  const { device } = gpu, n = kinds.length, U = GPUTextureUsage;
  const mk = (label, format) => device.createTexture({ label, format, dimension: "3d", size: [VOX * TILE_X, VOX, VOX * Math.ceil(n / TILE_X)], usage: U.TEXTURE_BINDING | U.STORAGE_BINDING | U.COPY_SRC });
  const atlas = mk("cloud specimens", ATLAS_FMT);
  // One slot's distance at a time (6.75 MB at 96^3), visibility-baked into the atlas before the next slot is baked.
  const raw = device.createTexture({ label: "cloud specimen (distance)", format: "rgba16float", dimension: "3d", size: [VOX, VOX, VOX], usage: U.TEXTURE_BINDING | U.STORAGE_BINDING });
  const t0 = performance.now();
  const pipe = async (label, code) => computePipeline(device, { label, layout: "auto", compute: { module: await shader(gpu, label, code), entryPoint: "cs" } });
  const pBake = await pipe("cloud specimen bake", BAKE_CS), pVis = await pipe("cloud specimen visibility", VIS_CS);
  const linR = device.createSampler({ minFilter: "linear", magFilter: "linear", mipmapFilter: "linear", addressModeU: "repeat", addressModeV: "repeat", addressModeW: "repeat" });
  const linC = device.createSampler({ minFilter: "linear", magFilter: "linear" });
  const specimens = [], g = VOX / 4;
  const bakeOne = (enc, i) => {
    const sp = specimens[i] = growSkeleton(kinds[i], seed * 100 + i);
    const u = new Float32Array(4 + MAX_SPHERES * 4);
    u.set([sp.spheres.length, sp.box, i, sp.levels[0]]);
    sp.spheres.forEach((s, k) => u.set(s, 4 + k * 4));
    const buf = device.createBuffer({ size: u.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(buf, 0, u);
    const cp = enc.beginComputePass();
    cp.setPipeline(pBake);
    cp.setBindGroup(0, device.createBindGroup({ layout: pBake.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: buf } }, { binding: 1, resource: noise.base.createView() }, { binding: 2, resource: linR }, { binding: 3, resource: raw.createView() }] }));
    cp.dispatchWorkgroups(g, g, g); cp.end();
    const vb = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(vb, 0, new Float32Array([i, sp.box, 25.0, n]));
    const vp = enc.beginComputePass();
    vp.setPipeline(pVis);
    vp.setBindGroup(0, device.createBindGroup({ layout: pVis.getBindGroupLayout(0), entries: [{ binding: 0, resource: raw.createView() }, { binding: 1, resource: linC }, { binding: 2, resource: atlas.createView() }, { binding: 3, resource: { buffer: vb } }] }));
    vp.dispatchWorkgroups(g, g, g); vp.end();
  };
  const sent = () => device.queue.onSubmittedWorkDone().then(() => { raw.destroy(); globalThis.__cloudSpecimens = { slots: n, vox: VOX, format: ATLAS_FMT, mb: n * VOX ** 3 * (ATLAS_FMT === "rgba8unorm" ? 4 : 8) / 2 ** 20, bakeMs: performance.now() - t0 }; console.log(`cloud specimens: ${n} x ${VOX}^3 ${ATLAS_FMT} baked in ${(performance.now() - t0).toFixed(0)} ms`); });
  // Everything in one submission; `late`, nothing until finish(rest): then two at a time (CHOSEN), so that frames are drawn between them.
  async function finish(rest) {
    for (let i = 0; i < n; i += 2) {
      await rest();
      const enc = device.createCommandEncoder(); bakeOne(enc, i); if (i + 1 < n) bakeOne(enc, i + 1);
      device.queue.submit([enc.finish()]); await device.queue.onSubmittedWorkDone();
    }
    sent();
  }
  if (!late) { const enc = device.createCommandEncoder(); kinds.forEach((_, i) => bakeOne(enc, i)); device.queue.submit([enc.finish()]); sent(); }
  return { atlas, view: atlas.createView(), count: n, specimens, finish };
}
