// A city's buildings and bridges as the observer sees them (bake/skyline.py): parsing the SIMSKY1 rings, choosing how
// much of each 1 km cell to draw (lab/hero/world/city.js makes the meshes). Pure; test/skyline.test.mjs.
//
// Level of detail: a part is drawn when its height subtends at least PIXELS scene pixels at the cell's distance
// (h >= PIXELS x distance x radians-per-pixel). Parts are stored tallest first, so a cell's mesh at a threshold is a
// prefix of its parts; thresholds are quantised to LEVELS so a few meshes per cell serve every view. A telephoto view
// therefore draws every house in its narrow wedge, a wide one only the towers far away.

export const LEVELS = [0, 3, 6, 12, 24, 48, 96, 192];
export const KINDS = ["building", "spire", "bridge_deck", "bridge_tower"];

/** Parse one SIMSKY1 ring file. Returns { header, cells: [{ lat, lon, first, parts, top, d, offsets: Uint32Array }], dv }. */
export function parseSkyline(buffer) {
  const bytes = new Uint8Array(buffer), dv = new DataView(buffer);
  if (new TextDecoder().decode(bytes.subarray(0, 8)) !== "SIMSKY1\0") throw new Error("not a skyline product");
  const hl = dv.getUint32(8, true), header = JSON.parse(new TextDecoder().decode(bytes.subarray(12, 12 + hl)));
  let at = 12 + hl;
  const offsets = new Uint32Array(header.parts + 1);
  for (let k = 0; k < header.parts; k++) {
    if (at + 8 > buffer.byteLength) throw new Error("skyline product truncated");
    offsets[k] = at;
    at += 8 + 4 * bytes[at + 1];
  }
  offsets[header.parts] = at;
  if (at !== buffer.byteLength) throw new Error("skyline product has the wrong length");
  const cells = header.cells.map((c) => ({ ...c, offsets: offsets.subarray(c.first, c.first + c.parts + 1) }));
  return { header, cells, dv, bytes };
}

/** Part `k` of a cell (its index within the cell): kind, flags, base and top (ellipsoidal m), points [[east, north], ...] (m). */
export function readPart(sky, cell, k) {
  const { dv, bytes, header } = sky, at = cell.offsets[k], n = bytes[at + 1], q = header.q;
  const H = header.height;
  const pts = new Array(n);
  for (let v = 0; v < n; v++) pts[v] = [dv.getInt16(at + 8 + 4 * v, true) * q, dv.getInt16(at + 10 + 4 * v, true) * q];
  return { kind: bytes[at], flags: bytes[at + 2], base: H.offset + dv.getUint16(at + 4, true) * H.step, top: H.offset + dv.getUint16(at + 6, true) * H.step, pts };
}
/** Height of part k (m) without reading its points. */
export function partHeight(sky, cell, k) {
  const at = cell.offsets[k], H = sky.header.height;
  return (sky.dv.getUint16(at + 6, true) - sky.dv.getUint16(at + 4, true)) * H.step;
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
