// Water bodies as fields: where the shore is, how deep the water is, what its surface height is, what kind of water
// it is, and how the wind reaches it. Built at start-up from the loaded world (world.water: the NHD mask, the
// features with their levels and tidal flags; world.terrain: the hydro-flattened DEM; world.canopy; world.farfield), with
// nothing about any particular region in the code: a region changes the answer only through its data and, if it
// has one, through `world.water.optics` (per-feature overrides of the table below).
//
//   shared.fields.water = { size, x0, z0, dx, dz,          the grid of world.water (row 0 south, dz < 0)
//     depth  Float32Array  metres of water, 0 on land      MODELLED (no bathymetry): see depthModel
//     level  Float32Array  surface height, ellipsoidal     DATA (feature levels, the DEM's flattened water)
//     shore  Float32Array  signed metres to the shoreline  DATA (exact Euclidean transform of the mask), + in water
//     view   GPUTextureView rgba16float + mips: r depth, g level, b shore, a shelter (0 open .. 1 in the lee)
//     sampleLevel(x, z), sampleDepth(x, z), sampleShore(x, z), typeAt(x, z) }
//
// Everything here is plain arrays (it runs in node for checks); uploadWaterField makes the textures.
import { toW, makeFrame, setOrigin } from "../data/frame.js";
import { FIT } from "../fit.js";
import { NEVER, breathe } from "../../../gfx/turns.js";

/**
 * Optical water types. Per channel (R, G, B ~ 620, 540, 460 nm), per metre:
 *   a   absorption, bb  backscatter. The colour of deep water is the irradiance reflectance R = 0.33 bb / (a + bb)
 *   (Gordon, Brown and Jacobs 1975); the downwelling light falls as exp(-(a + bb) z / mu); the bed's image fades as
 *   exp(-(a + 4 bb) path) (beam attenuation counts forward scatter only in part: CHOSEN).
 * bed: albedo of the bottom where no carved, shaded bed is under the surface. maxDepth, depthPerWidth, slope[min,
 * max], slopeGain: the depth model (depthModel). spectrum: fetch cap in metres for the waves (null: the fetch field).
 * The figures are typical values for each class from the ocean-optics literature (Jerlov types, Kirk), not
 * measurements of any lake here.
 */
export const WATER_TYPES = [
  { name: "ocean", a: [0.34, 0.062, 0.022], bb: [0.0016, 0.0022, 0.0036], bed: [0.30, 0.27, 0.20], maxDepth: 4000, depthPerWidth: 0.02, slope: [0.004, 0.08], slopeGain: 0.3, tidal: 1 },
  { name: "estuary", a: [0.52, 0.34, 0.62], bb: [0.034, 0.040, 0.034], bed: [0.20, 0.17, 0.12], maxDepth: 22, depthPerWidth: 0.004, slope: [0.004, 0.03], slopeGain: 0.15, tidal: 1 },
  { name: "reservoir", a: [0.42, 0.15, 0.30], bb: [0.008, 0.010, 0.009], bed: [0.17, 0.15, 0.10], maxDepth: 45, depthPerWidth: 0.10, slope: [0.04, 0.5], slopeGain: 1.0, tidal: 0 },
  { name: "lake", a: [0.46, 0.20, 0.44], bb: [0.011, 0.013, 0.011], bed: [0.16, 0.14, 0.10], maxDepth: 16, depthPerWidth: 0.05, slope: [0.025, 0.3], slopeGain: 0.7, tidal: 0 },
  { name: "pond", a: [0.70, 0.52, 1.30], bb: [0.022, 0.026, 0.016], bed: [0.10, 0.09, 0.06], maxDepth: 2.5, depthPerWidth: 0.04, slope: [0.02, 0.15], slopeGain: 0.5, tidal: 0 },
  { name: "river", a: [0.60, 0.42, 0.95], bb: [0.034, 0.036, 0.026], bed: [0.16, 0.14, 0.10], maxDepth: 3.5, depthPerWidth: 0.06, slope: [0.02, 0.2], slopeGain: 0.5, tidal: 0 },
  { name: "alpine", a: [0.31, 0.055, 0.016], bb: [0.0012, 0.0018, 0.0030], bed: [0.26, 0.25, 0.23], maxDepth: 90, depthPerWidth: 0.15, slope: [0.08, 0.8], slopeGain: 1.2, tidal: 0 },
  { name: "reef", a: [0.33, 0.058, 0.024], bb: [0.0040, 0.0050, 0.0062], bed: [0.62, 0.57, 0.44], maxDepth: 30, depthPerWidth: 0.01, slope: [0.004, 0.05], slopeGain: 0.2, tidal: 1 },
];
const TYPE = Object.fromEntries(WATER_TYPES.map((t, k) => [t.name, k]));

/** The type of an NHD feature (FType codes: 312 bay/inlet, 336 canal, 390 lake/pond, 436 reservoir, 445 sea, 460 stream, 466 swamp, 493 estuary). */
export function typeOfFeature(f, override) {
  if (override?.type && override.type in TYPE) return TYPE[override.type];
  const ft = f.ftype, big = (f.area_m2 ?? 0) > 6e4;
  if (ft === 445) return TYPE.ocean;
  if (ft === 493 || ft === 312 || f.tidal) return TYPE.estuary;
  if (ft === 436) return TYPE.reservoir;
  if (ft === 460 || ft === 336 || ft === 558) return TYPE.river;
  if (ft === 466) return TYPE.pond;
  return big ? TYPE.lake : TYPE.pond;
}

const sat = (x) => Math.min(1, Math.max(0, x));
const smooth = (a, b, x) => { const t = sat((x - a) / (b - a)); return t * t * (3 - 2 * t); };

/** Signed distance to the shoreline (metres, + in water): an exact Euclidean transform to the water-side edge pixels, corrected by their antialiased coverage. */
export function shoreDistance(mask, n, dx, dz) {
  dz = Math.abs(dz);
  const INF = 1e30, out = new Float32Array(n * n), seedRow = new Int16Array(n * n).fill(-1), last = new Int16Array(n);
  const seed = (r, c) => { const k = r * n + c; return mask[k] >= 128 && ((c > 0 && mask[k - 1] < 128) || (c < n - 1 && mask[k + 1] < 128) || (r > 0 && mask[k - n] < 128) || (r < n - 1 && mask[k + n] < 128)); };
  let seeds = 0;
  last.fill(-1);
  for (let r = 0; r < n; r++) for (let c = 0, k = r * n; c < n; c++, k++) { if (mask[k] >= 128 && seed(r, c)) { last[c] = r; seeds++; } seedRow[k] = last[c]; }
  last.fill(-1);
  for (let r = n - 1; r >= 0; r--) for (let c = 0, k = r * n; c < n; c++, k++) {
    if (seedRow[k] === r) last[c] = r;
    const up = last[c], dn = seedRow[k];
    if (up >= 0 && (dn < 0 || up - r < r - dn)) seedRow[k] = up;
  }
  if (!seeds) { out.fill(-1e4); for (let k = 0; k < out.length; k++) if (mask[k] >= 128) out[k] = 1e4; return out; }
  const f = new Float64Array(n), v = new Int32Array(n), z = new Float64Array(n + 1), pix = 0.5 * (dx + dz);
  for (let r = 0; r < n; r++) {
    const row = r * n;
    let k = -1;
    for (let q = 0; q < n; q++) {
      const sr = seedRow[row + q];
      if (sr < 0) { f[q] = INF; continue; }
      const d = (sr - r) * dz; f[q] = d * d;
      const xq = q * dx;
      while (k >= 0) {
        const xv = v[k] * dx, s = ((f[q] + xq * xq) - (f[v[k]] + xv * xv)) / (2 * (xq - xv));
        if (s <= z[k]) k--; else { k++; v[k] = q; z[k] = s; break; }
      }
      if (k < 0) { k = 0; v[0] = q; z[0] = -INF; }
      z[k + 1] = INF;
    }
    if (k < 0) { for (let q = 0; q < n; q++) out[row + q] = mask[row + q] >= 128 ? 1e4 : -1e4; continue; }
    let j = 0;
    for (let q = 0; q < n; q++) {
      const xq = q * dx;
      while (z[j + 1] < xq) j++;
      const sc = v[j], sr = seedRow[row + sc], ddx = xq - sc * dx, dist = Math.sqrt(ddx * ddx + f[sc]);
      const off = (mask[sr * n + sc] / 255 - 0.5) * pix;
      out[row + q] = mask[row + q] >= 128 ? dist + off : -(dist - off);
    }
  }
  return out;
}

/** Index of the nearest `known` cell for every cell of a cols x rows grid (two-pass 8-neighbour propagation of the source position). */
function nearestKnown(known, cols, rows, ax = 1, az = 1) {
  const src = new Int32Array(cols * rows).fill(-1), d2 = new Float32Array(cols * rows).fill(1e30);
  for (let k = 0; k < src.length; k++) if (known[k]) { src[k] = k; d2[k] = 0; }
  const relax = (k, i, j, nk) => {
    const s = src[nk]; if (s < 0) return;
    const si = (s / cols) | 0, sj = s - si * cols, d = ((sj - j) * ax) ** 2 + ((si - i) * az) ** 2;
    if (d < d2[k]) { d2[k] = d; src[k] = s; }
  };
  for (let pass = 0; pass < 2; pass++) {
    for (let i = 0; i < rows; i++) for (let j = 0; j < cols; j++) { const k = i * cols + j; if (j > 0) relax(k, i, j, k - 1); if (i > 0) { relax(k, i, j, k - cols); if (j > 0) relax(k, i, j, k - cols - 1); if (j < cols - 1) relax(k, i, j, k - cols + 1); } }
    for (let i = rows - 1; i >= 0; i--) for (let j = cols - 1; j >= 0; j--) { const k = i * cols + j; if (j < cols - 1) relax(k, i, j, k + 1); if (i < rows - 1) { relax(k, i, j, k + cols); if (j > 0) relax(k, i, j, k + cols - 1); if (j < cols - 1) relax(k, i, j, k + cols + 1); } }
  }
  return src;
}

function boxBlur(a, cols, rows, r, weight) {
  // Normalised: cells with weight 0 neither give nor dilute.
  const tmp = new Float32Array(a.length), wt = new Float32Array(a.length), out = new Float32Array(a.length);
  for (let i = 0; i < rows; i++) for (let j = 0; j < cols; j++) { let s = 0, w = 0; for (let c = Math.max(0, j - r); c <= Math.min(cols - 1, j + r); c++) { const k = i * cols + c; s += a[k] * weight[k]; w += weight[k]; } tmp[i * cols + j] = s; wt[i * cols + j] = w; }
  for (let i = 0; i < rows; i++) for (let j = 0; j < cols; j++) { let s = 0, w = 0; for (let q = Math.max(0, i - r); q <= Math.min(rows - 1, i + r); q++) { const k = q * cols + j; s += tmp[k]; w += wt[k]; } out[i * cols + j] = w > 0 ? s / w : a[i * cols + j]; }
  return out;
}

/**
 * The depth model, where there is no bathymetry: the bed leaves the shoreline at the slope of the bank above it (a
 * drowned valley carries its hillside on down; a tidal flat shelves gently) and levels off toward the body's depth:
 *   depth = D (1 - exp(-shore * slope / D)),  D = min(type.maxDepth, type.depthPerWidth x the body's inscribed radius)
 */
export const depthModel = (shore, slope, D) => (shore <= 0 ? 0 : D * (1 - Math.exp(-shore * slope / D)));

/** Build the CPU fields. `world` is loadHeroWorld's answer. */
export function buildWaterField(world, opts = {}) {
  return attachWater(waterData(world, opts));
}

/** Metres as 16-bit steps: `step` m, held to what 16 bits reach. at(k) reads one back. */
export function packMetres(a, step) {
  const q = new Int16Array(a.length), f = 1 / step;
  for (let k = 0; k < a.length; k++) q[k] = Math.max(-32767, Math.min(32767, Math.round(a[k] * f)));
  return { q, step, length: a.length, at: (k) => q[k] * step };
}

// Array storage can be transferred out of a worker. Samplers stay local.
// `world.origin`: the region's [lat, lon], for a worker, whose copy of data/frame.js nobody has moved.
export function waterData(world, opts = {}) {
  if (world.origin) setOrigin(makeFrame(...world.origin));
  const t0 = performance.now();
  const W = world.water, R = world.terrain, n = W.size, { x0, z0, dx, dz } = W, cols = R.cols, rows = R.rows, nn = cols * rows;
  const optics = W.optics ?? opts.optics ?? {};
  const shore = shoreDistance(W.mask, n, dx, dz);
  const tShore = performance.now();

  // ---- per terrain node: which body, its level, its type -------------------------------------------------------
  const nodeBody = new Int32Array(nn).fill(-1), nodeLevel = new Float32Array(nn), known = new Uint8Array(nn), touched = new Uint8Array(nn), waterNode = new Uint8Array(nn);
  const fType = W.features.map((f, k) => typeOfFeature(f, optics[k] ?? optics[f.name]));
  for (let k = 0; k < nn; k++) if (W.nodeFeature[k]) { const b = W.nodeFeature[k] - 1; nodeBody[k] = b; nodeLevel[k] = W.features[b].height; known[k] = 1; waterNode[k] = 1; }
  // Nodes a water pixel lies between.
  const pj = new Float32Array(n), pi = new Float32Array(n);
  for (let c = 0; c < n; c++) pj[c] = Math.min(cols - 1.001, Math.max(0, (x0 + c * dx - R.x0) / R.dx));
  for (let r = 0; r < n; r++) pi[r] = Math.min(rows - 1.001, Math.max(0, (z0 + r * dz - R.z0) / R.dz));
  for (let r = 0; r < n; r++) { const i = pi[r] | 0; for (let c = 0, k = r * n; c < n; c++, k++) if (W.mask[k] >= 128) { const a = i * cols + (pj[c] | 0); touched[a] = touched[a + 1] = touched[a + cols] = touched[a + cols + 1] = 1; const near = Math.round(pi[r]) * cols + Math.round(pj[c]); waterNode[near] = 1; } }
  // Bank nodes beside a feature take that feature's level; other touched nodes (ponds and streams with no feature)
  // the lowest DEM height about them (3DEP flattens the water it knows; a stream sits in its channel).
  const featureKnown = Uint8Array.from(known);
  for (let i = 0; i < rows; i++) for (let j = 0; j < cols; j++) {
    const k = i * cols + j; if (!touched[k] || featureKnown[k]) continue;
    let best = -1, lo = Infinity;
    for (let a = Math.max(0, i - 1); a <= Math.min(rows - 1, i + 1); a++) for (let b = Math.max(0, j - 1); b <= Math.min(cols - 1, j + 1); b++) { const q = a * cols + b; if (featureKnown[q]) best = q; lo = Math.min(lo, R.heights[q]); }
    if (best >= 0) { nodeBody[k] = nodeBody[best]; nodeLevel[k] = nodeLevel[best]; } else nodeLevel[k] = lo;
    known[k] = 1;
  }
  const any = known.includes(1);
  const src = any ? nearestKnown(known, cols, rows, Math.abs(R.dx), Math.abs(R.dz)) : null;
  const nodeType = new Uint8Array(nn), defType = TYPE[opts.defaultType ?? "pond"];
  for (let k = 0; k < nn; k++) {
    const s = src ? src[k] : -1;
    if (s >= 0 && s !== k) { nodeBody[k] = nodeBody[s]; nodeLevel[k] = nodeLevel[s]; }
    if (s < 0) nodeLevel[k] = R.heights[k];
    nodeType[k] = nodeBody[k] >= 0 ? fType[nodeBody[k]] : defType;
  }

  // ---- bank slope at the shore, carried over the water ------------------------------------------------------------
  const shoreSlope = new Float32Array(nn), hasSlope = new Uint8Array(nn), ndx = Math.abs(R.dx), ndz = Math.abs(R.dz);
  for (let i = 0; i < rows; i++) for (let j = 0; j < cols; j++) {
    const k = i * cols + j; if (!waterNode[k]) continue;
    let s = 0, c = 0;
    for (let a = Math.max(0, i - 2); a <= Math.min(rows - 1, i + 2); a++) for (let b = Math.max(0, j - 2); b <= Math.min(cols - 1, j + 2); b++) {
      const q = a * cols + b; if (waterNode[q]) continue;
      const d = Math.hypot((b - j) * ndx, (a - i) * ndz), rise = R.heights[q] - nodeLevel[k];
      s += Math.max(0, rise) / d; c++;
    }
    if (c) { shoreSlope[k] = s / c; hasSlope[k] = 1; }
  }
  let nodeSlope = shoreSlope;
  if (hasSlope.includes(1)) {
    const ss = nearestKnown(hasSlope, cols, rows, ndx, ndz), spread = new Float32Array(nn), wt = new Float32Array(nn);
    for (let k = 0; k < nn; k++) { spread[k] = shoreSlope[ss[k]]; wt[k] = 1; }
    nodeSlope = boxBlur(boxBlur(spread, cols, rows, 3, wt), cols, rows, 3, wt);
  }
  // ---- each body's inscribed radius (the widest shore distance in it) -> its depth scale --------------------------
  const inscribed = new Float32Array(W.features.length);
  for (let r = 0; r < n; r += 2) { const i = Math.round(pi[r]); for (let c = 0, k = r * n; c < n; c += 2, k += 2) if (shore[k] > 0) { const b = nodeBody[i * cols + Math.round(pj[c])]; if (b >= 0 && shore[k] > inscribed[b]) inscribed[b] = shore[k]; } }
  const nodeD = new Float32Array(nn);
  for (let k = 0; k < nn; k++) {
    const t = WATER_TYPES[nodeType[k]], b = nodeBody[k], o = b >= 0 ? (optics[b] ?? optics[W.features[b].name]) : null;
    nodeD[k] = o?.maxDepth ?? (b >= 0 ? Math.max(0.6, Math.min(t.maxDepth, t.depthPerWidth * inscribed[b])) : t.maxDepth);
    nodeSlope[k] = Math.min(t.slope[1], Math.max(t.slope[0], nodeSlope[k] * t.slopeGain));
  }
  { const one = new Float32Array(nn).fill(1); const b = boxBlur(nodeD, cols, rows, 1, one); nodeD.set(b); }

  // ---- per pixel: level and depth ------------------------------------------------------------------------------------
  const level = new Float32Array(n * n), depth = new Float32Array(n * n);
  let maxDepth = 0, waterPx = 0;
  for (let r = 0; r < n; r++) {
    const fi = pi[r], i = fi | 0, ty = fi - i;
    for (let c = 0, k = r * n; c < n; c++, k++) {
      const fj = pj[c], j = fj | 0, tx = fj - j, a = i * cols + j, w00 = (1 - tx) * (1 - ty), w10 = tx * (1 - ty), w01 = (1 - tx) * ty, w11 = tx * ty;
      level[k] = nodeLevel[a] * w00 + nodeLevel[a + 1] * w10 + nodeLevel[a + cols] * w01 + nodeLevel[a + cols + 1] * w11;
      const s = shore[k];
      if (s > 0) {
        const sl = nodeSlope[a] * w00 + nodeSlope[a + 1] * w10 + nodeSlope[a + cols] * w01 + nodeSlope[a + cols + 1] * w11;
        const D = nodeD[a] * w00 + nodeD[a + 1] * w10 + nodeD[a + cols] * w01 + nodeD[a + cols + 1] * w11;
        const d = depthModel(s, sl, D); depth[k] = d; waterPx++; if (d > maxDepth) maxDepth = d;
      }
    }
  }
  // A region may bring real bathymetry (a baked product: water-bathy-data.js): it replaces the model where it has data.
  if (opts.bathymetry) opts.bathymetry(depth, shore, { n, x0, z0, dx, dz });

  // Sea level for water beyond the region: the tidal features' own level, else the geoid.
  const tidal = W.features.filter((f) => f.tidal), sea = tidal.length ? tidal.reduce((s, f) => s + f.height * (f.area_m2 || 1), 0) / tidal.reduce((s, f) => s + (f.area_m2 || 1), 0) : R.geoid;
  const bx = [R.x0, R.x0 + (cols - 1) * R.dx], bz = [R.z0, R.z0 + (rows - 1) * R.dz];
  const field = {
    size: n, x0, z0, dx, dz, depth, level, shore, view: null,
    node: { cols, rows, x0: R.x0, z0: R.z0, dx: R.dx, dz: R.dz, body: nodeBody, level: nodeLevel, type: nodeType, slope: nodeSlope, D: nodeD },
    bounds: [Math.min(...bx), Math.min(...bz), Math.max(...bx), Math.max(...bz)],
    sea, types: WATER_TYPES, featureType: fType, inscribed,
    far: farField(world, sea),
    stats: { ms: Math.round(performance.now() - t0), shoreMs: Math.round(tShore - t0), waterKm2: +(waterPx * dx * Math.abs(dz) / 1e6).toFixed(2), maxDepth: +maxDepth.toFixed(1), sea: +sea.toFixed(2) },
  };
  return field;
}

/** The field as it is kept. Three numbers a texel in 32 bits each are 200 MB. Distances get 12 cm steps (a texel is 4 m or
 *  more), as far as 4 km from a shore; depths 4 mm. The level is the terrain nodes' own, interpolated as waterData interpolated it. */
export function packWater(field) {
  const kept = (a, step) => { const { q } = packMetres(a, step); return { q, step }; };
  if (field.shore.q) return field;
  // Beyond the region: what the graphics chip gets (uploadWaterField), and the one question the wind's fetch still asks, "open water?", a byte a cell.
  const { data } = field.far ?? {}, far = field.far && { ...field.far, data: null, half: f16(data), open: new Uint8Array(field.far.size ** 2).map((_, k) => (data[k * 4 + 1] >= 0.5 ? 1 : 0)) };
  return { ...field, far, shore: kept(field.shore, 1 / 8), depth: kept(field.depth, 1 / 256), level: null };
}
const metres = ({ q, step }) => ({ q, step, length: q.length, at: (k) => q[k] * step });
/** (x, z) in W -> the depth there, from a packed field's grid and depth alone (roads-made.js, in its own worker). */
export const depthSampler = ({ size: n, x0, z0, dx, dz, depth }) => bilinear(metres(depth), n, x0, z0, dx, dz);
const bilinear = (arr, n, x0, z0, dx, dz) => (x, z) => {
  const fj = Math.min(n - 1.001, Math.max(0, (x - x0) / dx)), fi = Math.min(n - 1.001, Math.max(0, (z - z0) / dz)), j = fj | 0, i = fi | 0, tx = fj - j, ty = fi - i, a = i * n + j;
  return (arr.at(a) * (1 - tx) + arr.at(a + 1) * tx) * (1 - ty) + (arr.at(a + n) * (1 - tx) + arr.at(a + n + 1) * tx) * ty;
};

export function attachWater(field) {
  const { size: n, x0, z0, dx, dz, node } = field;
  const { rows, cols, type: nodeType, body: nodeBody } = node;
  const bil = (arr) => bilinear(arr, n, x0, z0, dx, dz);
  const pj = (c) => Math.min(cols - 1.001, Math.max(0, (x0 + c * dx - node.x0) / node.dx)), pi = (r) => Math.min(rows - 1.001, Math.max(0, (z0 + r * dz - node.z0) / node.dz));
  function levelAt(k) {
    const r = k / n | 0, fi = pi(r), fj = pj(k - r * n), i = fi | 0, j = fj | 0, ty = fi - i, tx = fj - j, a = i * cols + j, L = node.level;
    return (L[a] * (1 - tx) + L[a + 1] * tx) * (1 - ty) + (L[a + cols] * (1 - tx) + L[a + cols + 1] * tx) * ty;
  }
  const nodeAt = (x, z) => Math.round(Math.min(rows - 1, Math.max(0, (z - node.z0) / node.dz))) * cols + Math.round(Math.min(cols - 1, Math.max(0, (x - node.x0) / node.dx)));
  const kept = packWater(field), small = { ...kept, shore: metres(kept.shore), depth: metres(kept.depth), level: { at: levelAt } };
  return { ...small,
    sampleLevel: bil(small.level), sampleDepth: bil(small.depth), sampleShore: bil(small.shore),
    /** { index, ...WATER_TYPES[index] } at a point; body: the feature index or -1. */
    typeAt: (x, z) => ({ index: nodeType[nodeAt(x, z)], ...WATER_TYPES[nodeType[nodeAt(x, z)]], body: nodeBody[nodeAt(x, z)] }),
  };
}

/** Beyond the region: the far field's inner tier (data/farfield.js: 3DEP heights, MODIS water fraction in the colour's
 *  alpha) on its own grid, which is a W rectangle (W is affine in latitude and longitude), and a surface level (the
 *  sea, or the ground's own flattened water where it stands well above it). Only the inner tier: past it (about
 *  170 km) the terrain's far ground carries the water's colour itself. */
function farField(world, sea) {
  const t = world.farfield?.tiers?.inner; if (!t) return null;
  const F = FIT.far, S = t.size / F, b = t.box, dLat = (b.north - b.south) / S, dLon = (b.east - b.west) / S, C = t.colour;
  const data = new Float32Array(S * S * 4);
  for (let i = 0; i < S; i++) {
    const ci = Math.min(C.height - 1, Math.floor((i + 0.5) / S * C.height));
    for (let j = 0; j < S; j++) {
      const k = i * S + j, h = t.heights[(i * F + (F >> 1)) * t.size + j * F + (F >> 1)], cj = Math.min(C.width - 1, Math.floor((j + 0.5) / S * C.width));
      data[k * 4] = h > sea + 6 ? h : sea; data[k * 4 + 1] = C.data[(ci * C.width + cj) * 4 + 3] / 255;
    }
  }
  const [x0, , z0] = toW(b.south + 0.5 * dLat, b.west + 0.5 * dLon), [x1, , z1] = toW(b.south + 1.5 * dLat, b.west + 1.5 * dLon);
  return { size: S, x0, z0, dx: x1 - x0, dz: z1 - z0, data };
}

/**
 * How the wind reaches the water, for a wind FROM `dirDeg` (degrees true): on a size/4 grid,
 *   shelter 0..1: in the lee of the ground and the tree canopy upwind (full within about 6 obstacle heights, gone by 25:
 *                 the usual reach of a windbreak's wake), MODELLED from the DEM and the lidar canopy heights;
 *   fetch   metres of open water upwind (to 60 km; beyond the region the far water mask carries on).
 */
export function windField(field, world, dirDeg) { const rows = windRows(field, world, dirDeg); let r; do r = rows.next(); while (!r.done); return r.value; }
/** The same, stopping for a frame whenever `turn` (gfx/turns.js) says so. */
export async function windFieldBeside(turn, field, world, dirDeg) { const rows = windRows(field, world, dirDeg); for (let r = rows.next(); ; r = rows.next()) { if (r.done) return r.value; await breathe(turn); } }

function* windRows(field, world, dirDeg) {
  const t0 = performance.now();
  const S = 4, n = field.size, m = n / S, a = dirDeg * Math.PI / 180;
  const ux = Math.sin(a), uz = -Math.cos(a);   // unit vector toward where the wind comes FROM (north = -z)
  const shelter = new Float32Array(m * m), fetch = new Float32Array(m * m);
  const R = world.terrain, C = world.canopy, { x0, z0, dx, dz, shore, level } = field, B = field.bounds, far = field.far;
  const hAt = (x, z) => {
    const fj = Math.min(R.cols - 1.001, Math.max(0, (x - R.x0) / R.dx)), fi = Math.min(R.rows - 1.001, Math.max(0, (z - R.z0) / R.dz)), j = fj | 0, i = fi | 0, tx = fj - j, ty = fi - i, q = i * R.cols + j;
    let h = (R.heights[q] * (1 - tx) + R.heights[q + 1] * tx) * (1 - ty) + (R.heights[q + R.cols] * (1 - tx) + R.heights[q + R.cols + 1] * tx) * ty;
    if (C) { const cj = Math.round((x - C.x0) / C.dx), ci = Math.round((z - C.z0) / C.dz); if (cj >= 0 && ci >= 0 && cj < C.cols && ci < C.rows) { const k = ci * C.cols + cj; h += C.height[k] * smooth(0.15, 0.6, C.cover[k]); } }
    return h;
  };
  const steps = []; for (let t = 10; t < 60000; t *= 1.32) steps.push(t);
  for (let r = 0; r < m; r++) { if (!(r & 15)) yield; for (let c = 0; c < m; c++) {
    const k = (r * S + (S >> 1)) * n + c * S + (S >> 1);
    if (shore.at(k) < -40) continue;
    const x = x0 + (c * S + (S >> 1)) * dx, z = z0 + (r * S + (S >> 1)) * dz, lv = level.at(k);
    let sh = 0, ft = -1;
    for (const t of steps) {
      const px = x + ux * t, pz = z + uz * t;
      if (px < B[0] || px > B[2] || pz < B[1] || pz > B[3]) {
        if (ft >= 0) break;
        // Outside the region: open water as long as the far mask says so.
        if (!far) { ft = t; break; }
        const fj = Math.round((px - far.x0) / far.dx), fi = Math.round((pz - far.z0) / far.dz);
        if (fj < 0 || fi < 0 || fj >= far.size || fi >= far.size) continue;
        if (!far.open[fi * far.size + fj]) { ft = t; break; }
        continue;
      }
      const pk = Math.round((pz - z0) / dz) * n + Math.round((px - x0) / dx);
      if (shore.at(pk) > 0) continue;
      if (ft < 0) ft = t;
      if (t > 1500) break;
      const H = hAt(px, pz) - lv;
      if (H > 1) sh = Math.max(sh, (1 - smooth(6, 25, t / H)) * sat(H / 4));
    }
    shelter[r * m + c] = sh; fetch[r * m + c] = ft < 0 ? 60000 : ft;
  } }
  // Soften: the wake of a ragged treeline is not ragged.
  const one = new Float32Array(m * m).fill(1);
  const soft = boxBlur(shelter, m, m, 1, one); yield;
  return { size: m, scale: S, shelter: soft, fetch: boxBlur(fetch, m, m, 1, one), dir: dirDeg, ms: Math.round(performance.now() - t0) };
}

const f16 = (src) => { const o = new Float16Array(src.length); o.set(src); return o; };

/** The textures: the public field (rgba16float + mips), the far field, and the private wind/type grid. */
export async function uploadWaterField(gpu, mipper, field, wind, turn = NEVER) {
  const { device } = gpu, n = field.size, U = GPUTextureUsage;
  const mips = 1 + Math.floor(Math.log2(n));
  const main = device.createTexture({ label: "water field", format: "rgba16float", size: [n, n], mipLevelCount: mips, usage: U.TEXTURE_BINDING | U.COPY_DST | U.RENDER_ATTACHMENT });
  await mipper.prepare("rgba16float");
  // With `turn` (gfx/turns.js) it lets frames be drawn between its bands; without, it is done when it returns.
  const writeMain = async (w, turn = NEVER) => {
    // In bands, so the half-float copy of the field is never whole in memory.
    const BAND = 32, buf = new Float16Array(n * BAND * 4), m = w?.size ?? 0, S = w?.scale ?? 1;
    for (let r0 = 0; r0 < n; r0 += BAND) {
      for (let r = r0; r < r0 + BAND; r++) {
        const fy = Math.min(m - 1.001, Math.max(0, (r + 0.5) / S - 0.5)), i = fy | 0, ty = fy - i;
        for (let c = 0, k = r * n, o = (r - r0) * n * 4; c < n; c++, k++, o += 4) {
          buf[o] = field.depth.at(k); buf[o + 1] = field.level.at(k); buf[o + 2] = field.shore.at(k);
          let sh = 0;
          if (m && field.shore.at(k) > -40) { const fx = Math.min(m - 1.001, Math.max(0, (c + 0.5) / S - 0.5)), j = fx | 0, tx = fx - j, a = i * m + j; sh = (w.shelter[a] * (1 - tx) + w.shelter[a + 1] * tx) * (1 - ty) + (w.shelter[a + m] * (1 - tx) + w.shelter[a + m + 1] * tx) * ty; }
          buf[o + 3] = sh;
        }
      }
      device.queue.writeTexture({ texture: main, origin: [0, r0] }, buf, { bytesPerRow: n * 8 }, [n, BAND]);
      const pause = turn(); if (pause) await pause;
    }
    const enc = device.createCommandEncoder(); mipper.encode(enc, main); device.queue.submit([enc.finish()]);
  };
  await writeMain(wind, turn);
  // Private: fetch (log2 metres) and the water type per cell, on the wind grid; nearest-sampled for the type.
  const m = wind.size, aux = device.createTexture({ label: "water wind", format: "rgba16float", size: [m, m], usage: U.TEXTURE_BINDING | U.COPY_DST });
  const writeAux = async (w, turn = NEVER) => {
    const buf = new Float16Array(m * m * 4), N = field.node, S = w.scale;
    for (let r = 0; r < m; r++) { if (!(r & 31)) { const pause = turn(); if (pause) await pause; } for (let c = 0; c < m; c++) {
      const x = field.x0 + (c * S + S / 2) * field.dx, z = field.z0 + (r * S + S / 2) * field.dz;
      const nk = Math.round(Math.min(N.rows - 1, Math.max(0, (z - N.z0) / N.dz))) * N.cols + Math.round(Math.min(N.cols - 1, Math.max(0, (x - N.x0) / N.dx)));
      const o = (r * m + c) * 4;
      buf[o] = Math.log2(Math.max(1, w.fetch[r * m + c])); buf[o + 1] = w.shelter[r * m + c]; buf[o + 2] = N.type[nk]; buf[o + 3] = N.D[nk];
    } }
    device.queue.writeTexture({ texture: aux }, buf, { bytesPerRow: m * 8 }, [m, m]);
  };
  await writeAux(wind, turn);
  let far = null;
  if (field.far) {
    far = device.createTexture({ label: "water far", format: "rgba16float", size: [field.far.size, field.far.size], usage: U.TEXTURE_BINDING | U.COPY_DST });
    device.queue.writeTexture({ texture: far }, field.far.half, { bytesPerRow: field.far.size * 8 }, [field.far.size, field.far.size]);
    field.far.half = null;
  }
  return { main, view: main.createView(), aux, auxView: aux.createView(), far, farView: far?.createView() ?? null, async setWind(w, turn) { await writeMain(w, turn); await writeAux(w, turn); } };
}
