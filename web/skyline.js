// A city's buildings and bridges as the observer sees them: parsing the rings (SIMSKY2, bake/city.py: every part belongs to a building with a facade
// record; SIMSKY1, bake/skyline.py: outlines and heights alone), choosing how much of each 1 km cell to draw (lab/hero/world/city.js makes the meshes).
// Pure; test/skyline.test.mjs.
//
// Level of detail: a part is drawn when its height subtends at least PIXELS scene pixels at the cell's distance
// (h >= PIXELS x distance x radians-per-pixel). Parts are stored tallest first, so a cell's mesh at a threshold is a
// prefix of its parts; thresholds are quantised to LEVELS so a few meshes per cell serve every view. A telephoto view
// therefore draws every house in its narrow wedge, a wide one only the towers far away.

export const LEVELS = [0, 3, 6, 12, 24, 48, 96, 192];
export const KINDS = ["building", "spire", "bridge_deck", "bridge_tower", "loft", "plant"];
/** Flags of a part. */
export const FLAG = { lidar: 1, nga: 2, derived: 4, setback: 8, tops: 16, blank: 32, handmade: 64 };
const LOFT = 4, RECORD = 24;

/** Parse one ring file. Returns { header, cells: [{ lat, lon, first, parts, top, d, offsets: Uint32Array }], dv, bytes, format, records (offset of the building records) }. */
export function parseSkyline(buffer) {
  const bytes = new Uint8Array(buffer), dv = new DataView(buffer), magic = new TextDecoder().decode(bytes.subarray(0, 8));
  const format = magic === "SIMSKY2\0" ? 2 : magic === "SIMSKY1\0" ? 1 : 0;
  if (!format) throw new Error("not a skyline product");
  const hl = dv.getUint32(8, true), header = JSON.parse(new TextDecoder().decode(bytes.subarray(12, 12 + hl)));
  const records = 12 + hl, head = format === 2 ? 12 : 8;
  let at = records + (format === 2 ? RECORD * header.buildings : 0);
  const offsets = new Uint32Array(header.parts + 1);
  for (let k = 0; k < header.parts; k++) {
    if (at + head > buffer.byteLength) throw new Error("skyline product truncated");
    offsets[k] = at;
    const n = bytes[at + 1];
    at += head + 4 * n + (format === 2 ? (bytes[at] === LOFT ? 4 * n : 0) + (bytes[at + 2] & FLAG.tops ? 2 * n : 0) : 0);
  }
  offsets[header.parts] = at;
  if (at !== buffer.byteLength) throw new Error("skyline product has the wrong length");
  const cells = header.cells.map((c) => ({ ...c, offsets: offsets.subarray(c.first, c.first + c.parts + 1) }));
  return { header, cells, dv, bytes, format, records };
}

/**
 * Part `k` of a cell (its index within the cell): kind, flags, base and top (ellipsoidal m), points [[east, north], ...] (m from the cell's corner);
 * n2: a loft's outline at `top`, point for point under `pts`' (null for a prism); tops: the top's height at every point (null when it is flat, then `top`);
 * building: its record in the file (readBuilding), -1 in a SIMSKY1 file.
 */
export function readPart(sky, cell, k) {
  const { dv, bytes, header } = sky, at = cell.offsets[k], n = bytes[at + 1], q = header.q, two = sky.format === 2, H = header.height;
  const ring = (o) => { const r = new Array(n); for (let v = 0; v < n; v++) r[v] = [dv.getInt16(o + 4 * v, true) * q, dv.getInt16(o + 2 + 4 * v, true) * q]; return r; };
  const h = (o) => H.offset + dv.getUint16(o, true) * H.step, kind = bytes[at], flags = bytes[at + 2], z = at + (two ? 8 : 4);
  let o = z + 4;
  const pts = ring(o); o += 4 * n;
  let n2 = null, tops = null;
  if (two && kind === LOFT) { n2 = ring(o); o += 4 * n; }
  if (two && flags & FLAG.tops) { tops = new Array(n); for (let v = 0; v < n; v++) tops[v] = h(o + 2 * v); }
  return { kind, flags, base: h(z), top: h(z + 2), pts, n2, tops, building: two ? dv.getUint32(at + 4, true) : -1 };
}
/** Height of part k (m) without reading its points. */
export function partHeight(sky, cell, k) {
  const z = cell.offsets[k] + (sky.format === 2 ? 8 : 4), H = sky.header.height;
  return (sky.dv.getUint16(z + 2, true) - sky.dv.getUint16(z, true)) * H.step;
}
/**
 * Building `i` of a SIMSKY2 file as bake/city_style.py packed it, in numbers: pattern, floor and bay (m), win and winh (shares of a bay and a storey, 1 = all of it), use,
 * wall, glass, roof, crown and crownLight colours (sRGB 0..255), gloss and crownLevel (0..1), seed (0..255).
 */
export function readBuilding(sky, i) {
  const b = sky.bytes, at = sky.records + RECORD * i, rgb = (o) => [b[at + o], b[at + o + 1], b[at + o + 2]];
  return { pattern: b[at], floor: b[at + 1] * 0.05, bay: b[at + 2] * 0.05, win: b[at + 3] / 255, winh: b[at + 4] / 255, use: b[at + 5], wall: rgb(6), glass: rgb(9), roof: rgb(12), gloss: b[at + 15] / 255,
    crown: rgb(16), crownLevel: b[at + 19] / 255, crownLight: rgb(20), seed: b[at + 23] };
}

/** The LOD level index for a cell `distance` metres away, with `radPerPixel` and a tier's `pixels`. */
export function levelFor(distance, radPerPixel, pixels) {
  const h = pixels * Math.max(distance, 0) * radPerPixel;
  let k = 0;
  while (k + 1 < LEVELS.length && LEVELS[k + 1] <= h) k++;
  return k;
}
/** How many of a cell's parts (a prefix) are at least LEVELS[level] tall. */
export function prefixFor(sky, cell, level) {
  const h = LEVELS[level];
  if (h === 0) return cell.parts;
  let lo = 0, hi = cell.parts;                 // heights are non-increasing: binary search
  while (lo < hi) { const m = (lo + hi) >> 1; if (partHeight(sky, cell, m) >= h) lo = m + 1; else hi = m; }
  return lo;
}
