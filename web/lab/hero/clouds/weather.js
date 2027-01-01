// The weather: a small authored state, and from it a "weather map" the march reads instead of evaluating the field
// per sample. The map is a camera-centred clipmap (three square levels, each 8x coarser than the last, snapped to
// their texel grids in the wind-advected frame, so they are redrawn only when the camera has moved 16 texels).
// Nothing tiles: every cloud is placed by integer hashes of its world cell, so a field seen from 75,000 ft has no
// repeat. Texel (rgba16float): r = cumulus core (0 rim .. 1 centre), g = thickness of the cumulus here (its dome's
// top above the base: the tallest of the clouds here) as a fraction of the shell's thickness, b = stratocumulus deck amount, a = horizontal distance to the nearest
// cumulus column in units of SDF_M metres (for empty-space skipping).
// Beside it, two instance maps read by nearest texel (rgba16float): the cloud whose column the texel is deepest in
// and the next one, each an instance of a modelled specimen (specimen.js). The march evaluates those; the smooth
// fields are the far field's stand-in bodies and the bounds everything is skipped by.
import { FIT } from "../fit.js";
import { computePipeline, fullscreenPipeline, shader } from "../gpu.js";
import { KINDS, SLOT_BASE, SLOT_COUNT } from "./specimen.js";

export const SDF_M = 8192;
export const WX_N = FIT.cloudMap;

/** Authored states. cover: cumulus sky fraction asked for; growth: vertical development (thickness / radius);
 *  towers: how much of the field is towering cumulus; deck: stratocumulus amount; cirrus: high thin cloud amount;
 *  base, deckBase: metres above sea level; wind: from-direction degrees true and m/s at the cloud base. */
export const PRESETS = {
  clear:     { cover: 0.00, growth: 0.8, towers: 0.00, deck: 0.00, cirrus: 0.00 },
  cirrus:    { cover: 0.00, growth: 0.8, towers: 0.00, deck: 0.00, cirrus: 0.55 },
  few:       { cover: 0.12, growth: 0.8, towers: 0.00, deck: 0.00, cirrus: 0.20 },
  scattered: { cover: 0.30, growth: 0.8, towers: 0.00, deck: 0.00, cirrus: 0.18 },
  broken:    { cover: 0.62, growth: 1.0, towers: 0.08, deck: 0.25, cirrus: 0.15 },
  overcast:  { cover: 0.30, growth: 0.8, towers: 0.00, deck: 1.00, cirrus: 0.00 },
  deck:      { cover: 0.10, growth: 0.9, towers: 0.03, deck: 0.72, cirrus: 0.20 },
  towers:    { cover: 0.30, growth: 1.3, towers: 0.55, deck: 0.00, cirrus: 0.30 },
  building:  { cover: 0.45, growth: 1.5, towers: 0.30, deck: 0.10, cirrus: 0.20 },
};
export const DEFAULT_STATE = {
  ...PRESETS.scattered, preset: "scattered",
  base: 1500, deckBase: 1700, deckThick: 450, cirrusAlt: 9800, seed: 23, variability: 0.85,
  wind: [250, 9], shear: 0.25,           // shear: extra metres of downwind drift per metre of height (dimensionless)
  density: 1.0,                         // multiplies the extinction (0.05 /m in a core)
  offset: [0, 0],                       // slides the whole field (m east, m south): pick the sky over a shot
};

/** Thickness of the marched shell above the cumulus base, from what the state can grow. */
export function shellThickness(s) {
  // Congestus: column radius up to 5600 * 0.36 m, the specimen 1.9 radii tall (1.15 with its puffs), stretched by the
  // growth up to 1.3; towers take the whole shell.
  const hum = 5600 * 0.36 * KINDS.congestus.H * 1.15 * Math.min(Math.max(s.growth, 0.55), 1.3) * 1.25 + 100;
  const t = s.towers > 0.001 ? 7200 : Math.min(Math.max(hum, 900), 7200);
  return Math.max(t, s.deck > 0.001 ? s.deckBase + s.deckThick + 250 - s.base : 0, 700);
}

const GEN_U = /* wgsl */`
struct Gen { rect: vec4f, a: vec4f, b: vec4f, c: vec4f, d: vec4f, e: vec4f, t: array<vec4i, 4> }   // rect: x0, z0 (advected m), texel m, supersamples
@group(0) @binding(0) var<uniform> G: Gen;                // a: cover, growth, towers, deck; b: shell thickness m, seed, variability, sdf scale; c: unit downwind direction (xz), cluster the core's thermals (1, WIP), 0
// d, e: the core's thermals (web/wx/thermals.js) when the air has them: d = (1 on, cell m, i0, j0: the first cell of
// thT, north and east indices), e = (x, z of the core's frame origin in the advected frame, thT size, cloud depth m).
// t: each population's part of the table of clouds: its first cell, how many cells a row holds, and where it starts.
const SDF_M: f32 = ${SDF_M}.0;
fn hashU(x0: u32) -> u32 { var x = x0; x ^= x >> 16u; x *= 0x7feb352du; x ^= x >> 15u; x *= 0x846ca68bu; x ^= x >> 16u; return x; }
fn h2(c: vec2i, seed: u32) -> vec4f {
  let h = hashU(u32(c.x) + hashU(u32(c.y) + seed * 0x9e3779b9u));
  let a = hashU(h ^ 0x68bc21ebu); let b = hashU(a ^ 0x02e5be93u); let d = hashU(b ^ 0x5f356495u);
  return vec4f(f32(h >> 8u), f32(a >> 8u), f32(b >> 8u), f32(d >> 8u)) / 16777216.0;
}
fn vn(p: vec2f, seed: u32) -> f32 {
  let i = vec2i(floor(p)); let f = fract(p); let u = f * f * (3.0 - 2.0 * f);
  return mix(mix(h2(i, seed).x, h2(i + vec2i(1, 0), seed).x, u.x), mix(h2(i + vec2i(0, 1), seed).x, h2(i + vec2i(1, 1), seed).x, u.x), u.y);
}
fn fbm2(p: vec2f, seed: u32) -> f32 { return vn(p, seed) * 0.5 + vn(p * 2.03 + 11.3, seed + 1u) * 0.27 + vn(p * 4.11 + 5.9, seed + 2u) * 0.15 + vn(p * 8.3 + 2.1, seed + 3u) * 0.08; }
/** 2D Worley, 1 at a point. */
fn wor2(p: vec2f, seed: u32) -> f32 {
  let i = vec2i(floor(p)); let f = fract(p); var d = 9.0;
  for (var y = -1; y <= 1; y++) { for (var x = -1; x <= 1; x++) { let o = vec2i(x, y); let q = vec2f(o) + h2(i + o, seed).xy - f; d = min(d, dot(q, q)); } }
  return 1.0 - clamp(sqrt(d), 0.0, 1.0);
}
fn sat(x: f32) -> f32 { return clamp(x, 0.0, 1.0); }
fn cellOf(s: i32) -> f32 { return select(select(select(9500.0, 5600.0, s == 2), 2700.0, s == 1), 800.0, s == 0); }
`;

/**
 * The clouds, worked out once: which cell of each population holds one, and where. A texel of the map looks at the 100 cells about
 * it, and its neighbours at the same ones: working a cell out for every look (20 noise fields) was nearly all of the map's
 * cost, 2 s and more of one job on a slow chip, which a phone's system ends (docs/lost-graphics.md). One entry a cell: centre xz
 * (advected m) and column radius, 0 for none.
 */
const PLACE_CS = GEN_U + /* wgsl */`
// thT texel (j - j0, i - i0): the updraft's centre in the advected frame (x, z), its strength (0: no cloud), and 0.
@group(0) @binding(1) var thT: texture_2d<f32>;
@group(0) @binding(2) var<storage, read_write> out: array<vec4f>;
/** Regional (mesoscale) modulation of how much grows where, 0..2 with mean about 1. */
fn regional(c: vec2f, seed: u32) -> f32 {
  let r = fbm2(c / 55000.0 + 3.7, seed + 900u) * 0.6 + fbm2(c / 17000.0 + 9.1, seed + 950u) * 0.4;
  // Streets: bands along the wind every ~5 km, wandering, stronger where the region is active.
  let across = dot(c, vec2f(-G.c.y, G.c.x)) + (fbm2(c / 9000.0 + 1.3, seed + 960u) - 0.5) * 5200.0;
  let street = 0.5 + 0.5 * cos(across / 5100.0 * 6.2832);
  return clamp(((r - 0.5) * 4.6 + 1.0) * mix(1.0, 0.35 + 1.3 * street * street, 0.7), 0.0, 2.4);
}
/** Where the clouds stand closer: the air sinks over whole stretches between the streets and gathers under others, so a
 *  cloud is moved from its cell's middle up the slope of a smooth field two cells across, by up to s. */
fn drawn(c: vec2f, cell: f32, seed: u32) -> vec2f {
  let e = 0.25 * cell; let l = 2.3 * cell;
  let g = vec2f(vn((c + vec2f(e, 0.0)) / l, seed) - vn((c - vec2f(e, 0.0)) / l, seed), vn((c + vec2f(0.0, e)) / l, seed) - vn((c - vec2f(0.0, e)) / l, seed));
  return clamp(g * 1.6, vec2f(-0.35), vec2f(0.35)) * cell;
}
/** Thermals: where the small cumulus cluster, 0..1. Updrafts are a cellular field a few km across (Worley), drawn
 *  out along the wind so they line up into streets, with a mesoscale fbm deciding which of them are active. The
 *  small populations are placed by thinning a jittered lattice by this field (a Matern-like clustered process),
 *  so the field has clusters, wide Poisson-ish gaps and rows downwind, not a grid (r28 sideL). */
fn thermals(c: vec2f, seed: u32) -> f32 {
  if (G.d.x > 0.5) {
    // The core's updrafts: near a strong one (within 1.5 cells), 0..1.
    var th = 0.0;
    let ce = vec2i(floor(vec2f(c.x - G.e.x, G.e.y - c.y) / G.d.y));       // east, north cell of c
    for (var y = -1; y <= 1; y++) { for (var x = -1; x <= 1; x++) {
      let u = thermalCell(ce.y + y, ce.x + x);
      if (u.z > 0.0) { th = max(th, sat(u.z / 1.4) * (1.0 - smoothstep(0.3, 1.5, length(c - u.xy) / G.d.y))); }
    } }
    return th;
  }
  return ownThermals(c, seed);
}
/** The clouds' own thermal field (used alone when the air has no core thermals; with them, it decides which of the
 *  core's updrafts carry a cloud: see scan). */
fn ownThermals(c: vec2f, seed: u32) -> f32 {
  let w = vec2f(dot(c, G.c.xy), dot(c, vec2f(-G.c.y, G.c.x)));          // along, across the wind
  let t = wor2(w / vec2f(7800.0, 3100.0) + 0.37, seed + 1200u) * 0.65 + wor2(w / vec2f(3600.0, 1700.0) + 5.1, seed + 1210u) * 0.35;
  let act = fbm2(c / 6500.0 + 2.9, seed + 1220u);
  return sat((t - 0.36) * 2.4) * smoothstep(0.3, 0.6, act);
}
/** The core's updraft in thermal cell (north i, east j): centre (advected x, z), strength; strength 0 outside thT. */
fn thermalCell(i: i32, j: i32) -> vec4f {
  let n = i32(G.e.z); let k = vec2i(j - i32(G.d.w), i - i32(G.d.z));
  if (any(k < vec2i(0)) || any(k >= vec2i(n))) { return vec4f(0.0); }
  return textureLoad(thT, k, 0);
}
/** Population s's cloud in cell id, if there is one: centre xz (advected m), column radius (0: none). Its column
 *  stays inside its cell (the radius is capped by the jitter), so two clouds of one population never overlap. */
fn cand(s: i32, id: vec2i) -> vec3f {
  let seed = u32(G.b.y);
  let cover = G.a.x; let growth = G.a.y; let towers = G.a.z;
  let cell = cellOf(s);
  let amount = select(cover, towers, s == 3);
  if (amount <= 0.001) { return vec3f(0.0); }
  let r = h2(id, seed + u32(s) * 977u);
  // Wide jitter for the small clouds, so no lattice shows; the big ones stay nearer their cell centres.
  let off = (r.xy - 0.5) * select(select(0.6, 0.7, s == 1), 0.85, s == 0);
  var c = (vec2f(id) + 0.5 + off) * cell;
  if (s <= 1) { c += drawn(c, cell, seed + 1300u + u32(s)); }
  let reg = mix(1.0, regional(c, seed), G.b.z);
  let local = amount * reg;
  var th = 0.0;
  if (s <= 1) { th = thermals(c, seed); }
  var p = local * (0.4 + 2.8 * th) + 0.006;                                    // humilis: on the thermals, with gaps
  if (s == 1) { p = min(local * (0.4 + 3.4 * th), 0.85); }                                 // mediocris: the body of a fair-weather sky
  if (s == 2) { p = (local - 0.14) * 3.2 * clamp(growth - 0.35, 0.0, 1.3); }   // congestus: only an active sky grows them
  if (s == 3) { p = local * 0.75; }
  if (r.z >= p) { return vec3f(0.0); }
  // Sizes skewed small within each population (many small, few large: r.w cubed), and the populations kept apart
  // in size so the sky has a hierarchy, not one scale of cloud (r27).
  // (The smallest are fractus: shreds of 100 m that the octaves tear to nothing solid.)
  var R = cell * mix(0.13, 0.62, r.w * r.w) * (0.8 + 0.4 * min(local, 1.0));
  if (s == 1) { R = cell * mix(0.1, 0.72, r.w * r.w); }
  if (s <= 1) { R *= 0.8 + 0.5 * th; }                // bigger at a thermal's core, smaller at its fringe
  if (s == 2) { R = cell * mix(0.14, 0.36, r.w * r.w); }
  if (s == 3) { R = cell * mix(0.15, 0.3, r.w); }
  // (The mediocris may reach into the next cell: where the field draws them together they touch and pile up in one bank.)
  R = min(R, cell * (select(0.62, 0.86, s == 1) - max(abs(off.x), abs(off.y))));
  return vec3f(c, R);
}
/** Its cloud, or none where it would stand in a bigger one. */
fn cloudOf(s: i32, at: vec2i) -> vec3f {
  let seed = u32(G.b.y); let cover = G.a.x; let id = at;
  // With the core's thermals the humilis are its cumulus (one over each living updraft, thermals.js cumulus()),
  // thinned by the cover asked for, on its cells; their own hashes otherwise.
  var cd: vec3f;
  if (s == 0 && G.d.x > 0.5) {
    let u = thermalCell(id.y, id.x);
    let rh = h2(id, seed + 4321u);
    // (Judgement: the cloud's column radius a quarter to a third of the cell, as the strength; Allen's updraft
    // radius at 0.9 z_i, which thermals.js gives, is the lift's core, narrower than the cloud on it.)
    // Which updrafts carry a cloud (r47's field, one cloud on every updraft, was even as a lattice; a real field
    // clusters into streets and patches with clear gaps): a deterministic rule, the clouds' own street and
    // thermal fields (regional(), ownThermals()) at the updraft, scaling the chance a living updraft makes a
    // cloud from cover x 2.5 (mean about that) between none in a gap and all in a cluster.
    let cl = select(1.0, mix(1.0, regional(u.xy, seed), G.b.z) * (0.15 + 2.2 * ownThermals(u.xy, seed)), G.c.z > 0.5);   // state.cluster (WIP, default off)
    cd = select(vec3f(0.0), vec3f(u.xy, G.d.y * mix(0.2, 0.33, sat(u.z / 1.4))), u.z > 0.05 && rh.x < sat(cover * 2.5 * cl));
  } else { cd = cand(s, id); }
  let R = cd.z; let c = cd.xy;
  if (R <= 0.0) { return vec3f(0.0); }
  // No overlaps, so a texel never needs more than the two instances its maps hold (r33's curtains were the third
  // cloud dropped there): a smaller cloud whose column meets a bigger population's cloud is not placed. The bigger
  // one's column lies inside its own cell (cand), so only the cell c falls in can hold it.
  // (The small ones may hang on one bigger cloud, as scraps do; the two the maps hold are then that cloud and the scrap.)
  var hit = false;
  for (var s2 = s + 1; s2 < 4; s2++) {
    let o = cand(s2, vec2i(floor(c / cellOf(s2))));
    if (o.z > 0.0 && length(c - o.xy) < 0.85 * (R + o.z)) { hit = s2 > 1 || R > 0.3 * o.z; }
  }
  return select(cd, vec3f(0.0), hit);
}
@compute @workgroup_size(64) fn place(@builtin(global_invocation_id) g: vec3u) {
  let n = i32(g.x);
  if (g.x >= arrayLength(&out)) { return; }
  var s = 0;
  while (s < 3 && n >= G.t[s + 1].w) { s++; }
  let k = n - G.t[s].w; let w = G.t[s].z;
  out[g.x] = vec4f(cloudOf(s, G.t[s].xy + vec2i(k % w, k / w)), 0.0);
}`;

const GEN_FS = GEN_U + /* wgsl */`
@group(0) @binding(1) var<storage, read> clouds: array<vec4f>;
/** a, b: a cloud as the instance maps hold it: offset of its centre from the texel's (m), column radius (m, 0: none),
 *  and slot * 256 + rotation (sixteenths of a turn) * 16 + vertical scale index (scale = 0.55 + 0.05 * index). */
struct Scan { fld: vec4f, a: vec4f, b: vec4f, o: f32 }
/** Population s's cloud in cell id, as PLACE_CS left it. */
fn placed(s: i32, id: vec2i) -> vec3f { let t = G.t[s]; let c = id - t.xy; return clouds[t.w + c.y * t.z + c.x].xyz; }
fn scan(q: vec2f) -> Scan {
  let seed = u32(G.b.y);
  let cover = G.a.x; let growth = G.a.y; let towers = G.a.z; let shell = G.b.x;
  let texel = G.rect.z;
  var free = 1.0; var top = 0.0; var sdf = SDF_M;
  var ma = 1e9; var mb = 1e9; var ia = vec4f(0.0); var ib = vec4f(0.0);
  // The three nearest bounding columns of all (listed or not): the nearest cloud the instance maps do not list is how
  // far the clear distance from the listed ones can be trusted (index.js cloudDensity's cap).
  var n1 = 1e9; var n2 = 1e9; var n3 = 1e9;
  // Four populations, placed by hashes of their own cells: humilis (many, small, shallow), mediocris, congestus
  // (few, wide, grown tall where the region is active) and towers (rare, most of the shell). The sky's hierarchy is
  // this and the regional field: a few big clouds among many small ones, with clear lanes between the streets.
  // Each cloud is an instance of a modelled specimen (specimen.js): a slot, a rotation, a size.
  for (var s = 0; s < 4; s++) {
    let cell = cellOf(s);
    let Hs = select(select(select(${KINDS.tower.H}, ${KINDS.congestus.H}, s == 2), ${KINDS.mediocris.H}, s == 1), ${KINDS.humilis.H}, s == 0);
    let amount = select(cover, towers, s == 3);
    if (amount <= 0.001) { continue; }
    let gi = vec2i(floor(q / cell));
    // With the core's thermals the humilis are its cumulus (one over each living updraft, thermals.js cumulus()),
    // thinned by the cover asked for, on its cells; their own hashes otherwise.
    let thm = s == 0 && G.d.x > 0.5;
    let ce = vec2i(floor(vec2f(q.x - G.e.x, G.e.y - q.y) / G.d.y));
    for (var y = -2; y <= 2; y++) { for (var x = -2; x <= 2; x++) {
      var id = gi + vec2i(x, y);
      if (thm) { id = ce + vec2i(x, y); }
      let cd = placed(s, id);
      var R = cd.z;
      if (R <= 0.0) { continue; }
      let c = cd.xy;
      let r2 = h2(id, seed + u32(s) * 977u + 331u);
      R = max(floor(R / 8.0), 1.0) * 8.0;             // 8 m steps: R / 8 * 4 + the slot's high bits fits f16's exact integers
      // Vertical development: the specimen's own proportions, stretched by the day's growth, kept inside the shell.
      // (Kept near 1: a modelled cloud stretched or squashed much further draws its lobes as ellipsoids, r20.)
      var vs = select(mix(0.68, 1.12, r2.x) * clamp(growth, 0.9, 1.1), 0.9 + 0.2 * r2.x, s == 3);   // (a fair day's clouds are mostly low and wide, a few heaped up)
      if (thm) { vs = G.e.w / (Hs * R); }             // the core's cloud depth: LCL to the mixed layer's top
      vs = min(vs, shell * 0.97 / (Hs * 1.15 * R));
      let vi = clamp(round((vs - 0.55) / 0.05), 0.0, 15.0);
      vs = 0.55 + 0.05 * vi;
      let d = length(q - c);
      // A cloud reaches out to 1.2 column radii (index.js specAt: per-cloud squash and lean), so it is listed and
      // skipped to that far; the core and coverage stay on the column.
      sdf = min(sdf, d - 1.2 * R);
      if (d < 1.2 * R + 1.5 * texel) { top = max(top, Hs * R * vs); }
      if (d < R) { free *= d / R; }
      let m = d - 1.2 * R;
      if (m < n1) { n3 = n2; n2 = n1; n1 = m; } else if (m < n2) { n3 = n2; n2 = m; } else if (m < n3) { n3 = m; }
      if (m < texel) {
        // Slot: one of its population's shapes (specimen.js SLOT_BASE / SLOT_COUNT). Packed in two f16 channels:
        // w = (slot & 7) * 256 + rotation * 16 + scale index (< 2048), z = R / 8 * 4 + slot >> 3 (decoded by instLevel).
        let slot = u32(select(select(select(${SLOT_BASE[3]}.0, ${SLOT_BASE[2]}.0, s == 2), ${SLOT_BASE[1]}.0, s == 1), 0.0, s == 0)
                     + floor(r2.y * select(select(select(${SLOT_COUNT[3]}.0, ${SLOT_COUNT[2]}.0, s == 2), ${SLOT_COUNT[1]}.0, s == 1), ${SLOT_COUNT[0]}.0, s == 0) * 0.9999));
        let inst = vec4f(c - q, R / 8.0 * 4.0 + f32(slot >> 3u), f32(slot & 7u) * 256.0 + floor(r2.z * 15.999) * 16.0 + vi);
        if (m < ma) { mb = ma; ib = ia; ma = m; ia = inst; } else if (m < mb) { mb = m; ib = inst; }
      }
    } }
    // Columns outside the 5 x 5 neighbourhood are at least this far away.
    sdf = min(sdf, select(cell, G.d.y, s == 0 && G.d.x > 0.5) * 1.4);
    n3 = min(n3, select(cell, G.d.y, s == 0 && G.d.x > 0.5) * 1.4);
    n2 = min(n2, select(cell, G.d.y, s == 0 && G.d.x > 0.5) * 1.4);
  }
  // Listed: the (up to) two nearest within a texel. The nearest not listed is the next one.
  let listed = select(select(0, 1, ma < texel), 2, mb < texel);
  let other = select(select(n1, n2, listed == 1), n3, listed == 2);
  let core = 1.0 - free;
  // Stratocumulus: a sheet broken along closed cells, thick in the cells and thin or open between them.
  var deck = 0.0;
  if (G.a.w > 0.001) {
    let warp = (vec2f(fbm2(q / 1900.0, seed + 40u), fbm2(q / 1900.0 + 31.7, seed + 41u)) - 0.5) * 620.0;
    let cells = wor2(q / 3400.0 + warp / 5200.0, seed + 70u);
    let f = fbm2(q / 21000.0, seed + 71u) * 0.55 + fbm2(q / 5200.0, seed + 72u) * 0.25 + cells * 0.33;
    let a = G.a.w;
    deck = smoothstep(1.02 - a * 1.05, 1.22 - a * 0.9, f + 0.42) * (0.45 + 0.55 * smoothstep(0.05, 0.5, cells));
  }
  // The distance leaves two texels for the filtering of the map and the instance maps' nearest texel.
  return Scan(vec4f(core, top / shell, deck, clamp((sdf * 0.9 - 2.0 * texel) / SDF_M, 0.0, 1.0)), ia, ib, min(other, 60000.0));
}
struct GenOut { @location(0) fld: vec4f, @location(1) a: vec4f, @location(2) b: vec4f, @location(3) o: vec4f }
@fragment fn fs(i: FsOut) -> GenOut {
  let n = i32(G.rect.w);
  // The instances are the texel centre's; the smooth fields (the far field's bodies) are averaged over the texel.
  let c = scan(G.rect.xy + (floor(i.pos.xy) + 0.5) * G.rect.z);
  var sm = c.fld;
  if (n > 1) {
    var s = vec4f(0.0); var sd = 1.0; var tp = 0.0;
    for (var y = 0; y < n; y++) { for (var x = 0; x < n; x++) {
      let o = (vec2f(f32(x), f32(y)) + 0.5) / f32(n);
      let v = scan(G.rect.xy + (floor(i.pos.xy) + o) * G.rect.z).fld;
      s += v; sd = min(sd, v.a); tp = max(tp, v.g);
    } }
    s /= f32(n * n);
    sm = vec4f(s.r, tp, s.b, sd);
  }
  return GenOut(sm, c.a, c.b, vec4f(c.o, 0.0, 0.0, 0.0));
}`;

/** Sampling side, shared by the march and the shadow pass. Needs CloudU (index.js) as CU, wxT, linC. q is in the
 *  advected frame: world xz minus the wind's accumulated drift. */
export const WX_SAMPLE_WGSL = /* wgsl */`
const SDF_M: f32 = ${SDF_M}.0;
/** The clouds at q, from the instance maps: a and b = centre xz (advected m), column radius (0: none), code;
 *  body = how much of the far field's plain body stands in for them (1 beyond where the maps resolve a cloud). */
struct Inst { a: vec4f, b: vec4f, body: f32, fine: bool, tc: vec2i }
/** How far the nearest cloud that the maps do not list at I's texel is: read only where a stride through clear air asks. */
fn unlisted(I: Inst) -> f32 { return textureLoad(instCT, I.tc, select(1, 0, I.fine), 0).r; }
fn instLevel(q: vec2f, k: i32) -> Inst {
  let r = CU.wx[k];
  let tc = clamp(vec2i(floor((q - r.xy) * r.z * ${Math.max(...WX_N)}.0)), vec2i(0), vec2i(${Math.max(...WX_N) - 1}));
  let c = r.xy + (vec2f(tc) + 0.5) * r.w;
  var a = textureLoad(instAT, tc, k, 0); var b = textureLoad(instBT, tc, k, 0);
  // Unpack (weather.js scan): R = floor(z / 4) * 8, the slot's high bits z mod 4 back into the code.
  let za = floor(a.z / 4.0 + 0.01); let zb = floor(b.z / 4.0 + 0.01);
  a = vec4f(a.xy + c, za * 8.0, a.w + round(a.z - za * 4.0) * 2048.0); b = vec4f(b.xy + c, zb * 8.0, b.w + round(b.z - zb * 4.0) * 2048.0);
  return Inst(a, b, 0.0, k == 0, tc);
}
fn instAt(q: vec2f) -> Inst {
  let c0 = CU.wx[0]; let c1 = CU.wx[1];
  let m0 = max(abs((q.x - c0.x) * c0.z - 0.5), abs((q.y - c0.y) * c0.z - 0.5)) * 2.0;
  let m1 = max(abs((q.x - c1.x) * c1.z - 0.5), abs((q.y - c1.y) * c1.z - 0.5)) * 2.0;
  // The second level carries clouds only while its texels are finer than the smallest of them.
  let two = c1.w <= 300.0;
  var I = Inst(vec4f(0.0), vec4f(0.0), 1.0, false, vec2i(0));
  if (m0 < 0.94) { I = instLevel(q, 0); I.body = select(smoothstep(0.8, 0.94, m0), 0.0, two); }
  else if (two && m1 < 0.94) { I = instLevel(q, 1); I.body = smoothstep(0.8, 0.94, m1); }
  return I;
}
fn wxLevel(q: vec2f, k: i32) -> vec4f {
  let r = CU.wx[k];
  return textureSampleLevel(wxT, linC, (q - r.xy) * r.z, k, 0.0);
}
/** Weather at q. The levels are nested squares about the camera; they cross-fade over the outer 12 % of each. */
fn wxAt(q: vec2f) -> vec4f {
  let c0 = CU.wx[0]; let c1 = CU.wx[1];
  let m0 = max(abs((q.x - c0.x) * c0.z - 0.5), abs((q.y - c0.y) * c0.z - 0.5)) * 2.0;
  if (m0 < 0.88) { return wxLevel(q, 0); }
  let m1 = max(abs((q.x - c1.x) * c1.z - 0.5), abs((q.y - c1.y) * c1.z - 0.5)) * 2.0;
  if (m0 < 1.0) { return mix(wxLevel(q, 0), wxLevel(q, 1), (m0 - 0.88) / 0.12); }
  if (m1 < 0.88) { return wxLevel(q, 1); }
  if (m1 < 1.0) { return mix(wxLevel(q, 1), wxLevel(q, 2), (m1 - 0.88) / 0.12); }
  return wxLevel(q, 2);
}
`;

/**
 * The tallest cumulus top of each block of 16 x 16 texels, and of 128 x 128 (a maximum pyramid of the map's g, as height
 * fields are marched: Tevs, Ihrke and Seidel 2008, "Maximum mipmaps for fast, accurate, and scalable dynamic height
 * field rendering", I3D). A ray above a block's top crosses the whole block in one step. In a fair-weather sky the few
 * towers set the shell's height, and nearly all of it above the small clouds is empty.
 * One texel beyond the block counts too: the map is read filtered.
 */
const TOPS_CS = /* wgsl */`
@group(0) @binding(0) var wxT: texture_2d<f32>;
@group(0) @binding(1) var outT: texture_storage_2d<r32float, write>;
override block: i32 = 16;
@compute @workgroup_size(8, 8) fn tops(@builtin(global_invocation_id) id: vec3u) {
  let a = vec2i(id.xy) * block - 1; let last = vec2i(textureDimensions(wxT)) - 1;
  if (any(a >= last)) { return; }
  var m = 0.0;
  for (var y = 0; y < block + 2; y++) { for (var x = 0; x < block + 2; x++) { m = max(m, textureLoad(wxT, clamp(a + vec2i(x, y), vec2i(0), last), 0).g); } }
  textureStore(outT, id.xy, vec4f(m, 0.0, 0.0, 0.0));
}`;

/** Needs CloudU as CU, topsT (texture_2d_array<f32>, the pyramid) and cuReach (index.js). */
export const TOPS_WGSL = /* wgsl */`
/** How far a ray goes on in air above every cumulus. Per unit of the answer q moves by v, and hr, the height above the
 *  cloud base, falls by fall (negative: rises). Below the top of its block of sky the answer is negative: minus how far
 *  on it is worth asking again (the block's end, or where the ray has climbed past its top). */
fn aboveTops(q: vec2f, v: vec2f, hr: f32, fall: f32) -> f32 {
  let inv = 1.0 / select(v, vec2f(1e-9), abs(v) < vec2f(1e-9)); let to = select(vec2f(0.0), vec2f(1.0), inv > vec2f(0.0));
  for (var k = 0; k < 2; k++) {
    let r = CU.wx[k]; let half = 0.5 / r.z; let c = q - r.xy - half;
    let m = max(abs(c.x), abs(c.y)) / half;
    if (m >= 1.0) { continue; }                      // the next level's square
    if (m >= 0.88) { return -0.12 * half; }          // where the levels cross-fade
    let edge = ((to * 1.76 - 0.88) * half - c) * inv;   // to the side of this level's own part
    var s = 0.0;
    for (var mip = 1; mip >= 0; mip--) {
      let size = r.w * f32(16 << u32(mip * 3)); let g = (q - r.xy) / size; let b = floor(g);
      let top = textureLoad(topsT, vec2i(b), k, mip * 3).r * CU.layer.y;
      let side = (b + to - g) * size * inv;
      s = max(min(min(side.x, side.y), min(edge.x, edge.y)), 0.0) + 1e-3 * size * min(abs(inv.x), abs(inv.y));
      if (top <= 1.0) { return s; }
      let over = hr - cuReach(top);
      if (over > 0.0) { return select(s, min(s, over / fall), fall > 0.0); }
      if (fall < 0.0) { s = min(s, over / fall + 1.0); }
    }
    return -s;
  }
  return -1e9;
}
`;

export const WGSL = { place: PLACE_CS, gen: GEN_FS, tops: TOPS_CS };

// A snapped map translates by an integer number of texels. The retained
// rectangle has exactly the same world sample positions, even for the
// levels that supersample. The two exposed strips must never overlap.
export function weatherScroll(n, dx, dz) {
  const w = n - Math.abs(dx), h = n - Math.abs(dz);
  if (w <= 0 || h <= 0 || !Number.isInteger(dx) || !Number.isInteger(dz)) return null;
  const x = Math.max(0, -dx), z = Math.max(0, -dz);
  const strips = [];
  if (dx) strips.push([dx > 0 ? w : 0, 0, Math.abs(dx), n]);
  if (dz) strips.push([x, dz > 0 ? h : 0, w, Math.abs(dz)]);
  return { src: [x + dx, z + dz], dst: [x, z], size: [w, h], strips };
}

/** The table of clouds that `area` [x, y, w, h] (texels) of a map needs: for each population its first cell, a row's cells and where it starts, and the cells in all. Pure. */
export const CELL = [800, 2700, 5600, 9500];
export function cloudTable([x0, z0, , texel], [x, y, w, h], d = [0], e = [0, 0]) {
  const lo = [x0 + x * texel, z0 + y * texel], hi = [lo[0] + w * texel, lo[1] + h * texel], t = [];
  let cells = 0;
  for (let s = 0; s < 4; s++) {
    // Two cells about a look (GEN_FS scan), and one for the last bits of its arithmetic.
    const own = s === 0 && d[0] > 0.5, c = own ? d[1] : CELL[s], at = (v) => Math.floor(v / c);
    const [ax, bx, az, bz] = own ? [at(lo[0] - e[0]), at(hi[0] - e[0]), at(e[1] - hi[1]), at(e[1] - lo[1])] : [at(lo[0]), at(hi[0]), at(lo[1]), at(hi[1])];
    const row = bx - ax + 7;
    t.push(ax - 3, az - 3, row, cells); cells += row * (bz - az + 7);
  }
  return { t, cells };
}
/**
 * A whole map of n texels a side cut into bands [x, y, w, h], each a job of its own for the chip: no more than `LOOKS` looks at the sky and
 * `CELLS` cells of the table. `looks`: a texel's (level k averages (k + 1)^2 and one more). Pure.
 */
const LOOKS = 1e6, CELLS = 5e5;
export function mapBands(rect, n, k, d, e) {
  const looks = n * (k === 0 ? 1 : (k + 1) ** 2 + 1);
  let rows = n;
  while (rows > 1 && (rows * looks > LOOKS || cloudTable(rect, [0, 0, n, rows], d, e).cells > CELLS)) rows >>= 1;
  return Array.from({ length: Math.ceil(n / rows) }, (_, i) => [0, i * rows, n, rows]);
}

/** The clipmap. update(camAdvXZ, altitude, state) redraws what moved; rects() gives each level's x0, z0, 1/extent. */
export async function createWeatherMap(gpu) {
  const { device } = gpu;
  const N = Math.max(...WX_N);
  const usage = GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING |
    GPUTextureUsage.COPY_SRC | GPUTextureUsage.COPY_DST;
  const texture = device.createTexture({ label: "cloud weather", format: "rgba16float", size: [N, N, 3], usage });
  const layerViews = [0, 1, 2].map((k) => texture.createView({ dimension: "2d", baseArrayLayer: k, arrayLayerCount: 1 }));
  const mkInst = (label) => device.createTexture({ label, format: "rgba16float", size: [N, N, 3], usage });
  const instA = mkInst("cloud instances (nearest)"), instB = mkInst("cloud instances (second)");
  const instC = device.createTexture({ label: "cloud instances (nearest unlisted, m)", format: "r16float", size: [N, N, 3], usage });
  // WebGPU disallows copying within one subresource. Reuse one staging
  // surface per format across all four targets and all three levels.
  const scratch = new Map();
  function scroll(enc, level, move) {
    for (const t of [texture, instA, instB, instC]) {
      if (!scratch.has(t.format)) scratch.set(t.format, device.createTexture({
        label: "weather scroll", format: t.format, size: [N, N],
        usage: GPUTextureUsage.COPY_SRC | GPUTextureUsage.COPY_DST,
      }));
      const temp = { texture: scratch.get(t.format) };
      enc.copyTextureToTexture({ texture: t, origin: [...move.src, level] }, temp, move.size);
      enc.copyTextureToTexture(temp, { texture: t, origin: [...move.dst, level] }, move.size);
    }
  }
  const instViews = [instA, instB, instC].map((t) => [0, 1, 2].map((k) => t.createView({ dimension: "2d", baseArrayLayer: k, arrayLayerCount: 1 })));
  const pipe = await fullscreenPipeline(gpu, "cloud weather", GEN_FS, ["rgba16float", "rgba16float", "rgba16float", "r16float"]);
  const bufs = [0, 1, 2].map(() => device.createBuffer({ size: 160, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }));
  // The core's thermals around the camera (setThermals), TH_N x TH_N cells.
  const TH_N = 128;
  const thTex = device.createTexture({ label: "cloud thermals", format: "rgba32float", size: [TH_N, TH_N], usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
  const placePipe = await computePipeline(device, { label: "cloud places", layout: "auto", compute: { module: await shader(gpu, "cloud places", PLACE_CS), entryPoint: "place" } });
  // The table of clouds: a small one is kept (the strips of a flight), a whole map's goes when the map is made.
  const KEPT = 1 << 20;
  let table = null, placeGroups, groups;
  function room(bytes) {
    if (table && table.size >= bytes) return;
    table?.destroy(); table = device.createBuffer({ label: "cloud table", size: Math.max(KEPT, bytes), usage: GPUBufferUsage.STORAGE });
    placeGroups = bufs.map((b) => device.createBindGroup({ layout: placePipe.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: b } }, { binding: 1, resource: thTex.createView() }, { binding: 2, resource: { buffer: table } }] }));
    groups = bufs.map((b) => device.createBindGroup({ layout: pipe.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: b } }, { binding: 1, resource: { buffer: table } }] }));
  }
  const tops = device.createTexture({ label: "cloud tops", format: "r32float", size: [N / 16, N / 16, 3], mipLevelCount: 4, usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING });
  const topsModule = await shader(gpu, "cloud tops", TOPS_CS);
  const topsPipes = [16, 128].map((block) => device.createComputePipeline({ label: "cloud tops " + block, layout: "auto", compute: { module: topsModule, entryPoint: "tops", constants: { block } } }));
  const topsGroups = topsPipes.map((p, m) => [0, 1, 2].map((k) => device.createBindGroup({ layout: p.getBindGroupLayout(0), entries: [{ binding: 0, resource: layerViews[k] },
    { binding: 1, resource: tops.createView({ dimension: "2d", baseArrayLayer: k, arrayLayerCount: 1, baseMipLevel: m * 3, mipLevelCount: 1 }) }] })));
  let th = { d: [0, 1, 0, 0], e: [0, 0, TH_N, 0], key: "" };
  const rect = [null, null, null], key = [null, null, null];
  let redraws = 0;
  return {
    texture, view: texture.createView({ dimension: "2d-array" }), topsView: tops.createView({ dimension: "2d-array" }),
    instViews: [instA.createView({ dimension: "2d-array" }), instB.createView({ dimension: "2d-array" }), instC.createView({ dimension: "2d-array" })],
    /** Every level covers N texels of the full texture; a level with fewer texels of its own uses a larger texel. */
    update(cam, alt, s, shell, prof, later = null) {   // later: whole maps are not made now but put in this list, a job each
      const k0 = alt < 6000 ? 0 : alt < 14000 ? 1 : 2;
      const to = (s.wind[0] + 180) * Math.PI / 180, wd = [Math.sin(to), -Math.cos(to)];
      const stateKey = [s.cover, s.growth, s.towers, s.deck, s.seed, s.variability, shell, k0, s.wind[0], th.key, s.cluster ?? 0].join();
      for (let k = 0; k < 3; k++) {
        const texel = 32 * 2 ** k0 * 8 ** k * (N / WX_N[k]), n = WX_N[k], snap = texel * 16;
        const cx = Math.round(cam[0] / snap) * snap, cz = Math.round(cam[1] / snap) * snap;
        const prev = rect[k];
        rect[k] = [cx - n * texel / 2, cz - n * texel / 2, 1 / (N * texel), texel];
        const move = prev && key[k] === stateKey
          ? weatherScroll(n, (rect[k][0] - prev[0]) / texel, (rect[k][1] - prev[1]) / texel)
          : null;
        if (move && !move.strips.length) continue;
        key[k] = stateKey; redraws++;
        const gen = [rect[k][0], rect[k][1], texel, k === 0 ? 1 : k === 1 ? 2 : 3,
          s.cover, s.growth, s.towers, s.deck, shell, s.seed, s.variability, 0, wd[0], wd[1], s.cluster ?? 0, 0, ...th.d, ...th.e];
        const targets = [layerViews[k], ...instViews.map(views => views[k])];
        const w = prof?.writes("weather" + k);   // one clock over the map and its tops
        // Each part is a job of its own, a whole map one of bands: as one it ended the graphics in Safari on a slow chip (docs/lost-graphics.md).
        const areas = move ? move.strips : mapBands(rect[k], n, k, th.d, th.e);
        const at = rect[k], { d, e } = th;
        const jobs = areas.map((area, i) => () => {
          const { t, cells } = cloudTable(at, area, d, e), u = new ArrayBuffer(160);
          room(16 * cells);
          new Float32Array(u).set(gen); new Int32Array(u).set(t, 24);
          device.queue.writeBuffer(bufs[k], 0, u);
          const enc = device.createCommandEncoder();
          if (move && i === 0) scroll(enc, k, move);
          const pp = enc.beginComputePass({ label: "cloud places", timestampWrites: w && i === 0 ? { querySet: w.querySet, beginningOfPassWriteIndex: w.beginningOfPassWriteIndex } : undefined });
          pp.setPipeline(placePipe); pp.setBindGroup(0, placeGroups[k]); pp.dispatchWorkgroups(Math.ceil(cells / 64)); pp.end();
          const pass = enc.beginRenderPass({ label: "weather " + k, colorAttachments: targets.map(view => ({ view, loadOp: move || i ? "load" : "clear", storeOp: "store" })) });
          pass.setViewport(0, 0, n, n, 0, 1); pass.setScissorRect(...area);
          pass.setPipeline(pipe); pass.setBindGroup(0, groups[k]); pass.draw(3); pass.end();
          if (i === areas.length - 1) {
            const cp = enc.beginComputePass({ label: "cloud tops", timestampWrites: w && { querySet: w.querySet, endOfPassWriteIndex: w.endOfPassWriteIndex } });
            topsPipes.forEach((p, m) => { cp.setPipeline(p); cp.setBindGroup(0, topsGroups[m][k]); const g = Math.ceil(N / 16 / 8 ** m / 8); cp.dispatchWorkgroups(g, g); });
            cp.end();
          }
          device.queue.submit([enc.finish()]);
        });
        if (later && !move) later.push(...jobs); else for (const go of jobs) go();
      }
      const tidy = () => { if (table?.size > KEPT) { table.destroy(); table = null; } };   // what is submitted keeps it until it is done
      if (later?.length) later.push(tidy); else tidy();
    },
    rects: () => rect, redraws: () => redraws, TH_N,
    /** The core's updrafts (index.js from web/wx/thermals.js): cells i0.., j0.. (north, east), TH_N x TH_N texels of
     *  (advected x, z, strength, 0); cell m; origin: the core frame's origin in the advected frame; depth: cloud
     *  depth m; key: changes when the data does (the maps are redrawn). null: back to the clouds' own field. */
    setThermals(t) {
      if (!t) { if (th.d[0]) th = { d: [0, 1, 0, 0], e: [0, 0, TH_N, 0], key: "" }; return; }
      device.queue.writeTexture({ texture: thTex }, t.data, { bytesPerRow: TH_N * 16 }, [TH_N, TH_N]);
      th = { d: [1, t.cell, t.i0, t.j0], e: [t.origin[0], t.origin[1], TH_N, t.depth], key: t.key };
    },
  };
}
