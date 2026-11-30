// A city's buildings and bridges as the observer sees them (bake/skyline.py): parsing the SIMSKY1 rings, choosing how
// much of each 1 km cell to draw, and building a cell's mesh. Pure (no WebGL); test/skyline.test.mjs.
//
// Level of detail: a part is drawn when its height subtends at least PIXELS scene pixels at the cell's distance
// (h >= PIXELS x distance x radians-per-pixel). Parts are stored tallest first, so a cell's mesh at a threshold is a
// prefix of its parts; thresholds are quantised to LEVELS so a few meshes per cell serve every view. A telephoto view
// therefore draws every house in its narrow wedge, a wide one only the towers far away.
import { localFrame, relate } from "./world.js";
import { triangulate } from "./triangulate.js";

export const LEVELS = [0, 3, 6, 12, 24, 48, 96, 192];
export const KINDS = ["building", "spire", "bridge_deck", "bridge_tower"];
/** Floats per vertex: position (3), the scene height of the part's base, a seeded hash, the kind. */
export const VERTEX_FLOATS = 6;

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

const hash = (x) => { x = Math.imul(x ^ (x >>> 16), 0x45d9f3b); x = Math.imul(x ^ (x >>> 16), 0x45d9f3b); return ((x ^ (x >>> 16)) >>> 0) / 4294967296; };
const inside = (pts, x, y) => {
  let c = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i], [xj, yj] = pts[j];
    if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) c = !c;
  }
  return c;
};

/**
 * The mesh of a cell's first `count` parts in the scene frame `frame` (world.js localFrame of the scene anchor): walls
 * from the base to the top along every edge, the roof triangulated. `hide`: { lat, lon } of an eye inside a building
 * (observer mode: the tower the observer stands in is not drawn). Returns { vertices: Float32Array, indices:
 * Uint32Array, parts, hidden }.
 */
export function cellMesh(sky, cell, count, frame, hide = null) {
  const cf = localFrame(cell.lat, cell.lon, 0), rel = relate(cf, frame), R = rel.rotation, O = rel.offset;
  const toScene = (n, e, h, out, at) => {
    const x = R[0] * n + R[1] * e - R[2] * h + O[0], y = R[3] * n + R[4] * e - R[5] * h + O[1], z = R[6] * n + R[7] * e - R[8] * h + O[2];
    out[at] = y; out[at + 1] = -z; out[at + 2] = -x;               // north-east-down to scene (x east, y up, z south)
  };
  let hx = null, hy = null;
  if (hide) { const [n, e] = cf.toNed(hide.lat, hide.lon, 0); hx = e; hy = n; }
  let nv = 0, ni = 0;
  for (let k = 0; k < count; k++) { const n = sky.bytes[cell.offsets[k] + 1]; nv += 2 * n; ni += 6 * n + 3 * (n - 2); }
  const V = new Float32Array(nv * VERTEX_FLOATS), I = new Uint32Array(ni);
  let v = 0, i = 0, hidden = 0;
  const tmp = new Float32Array(3);
  for (let k = 0; k < count; k++) {
    const p = readPart(sky, cell, k), n = p.pts.length;
    if (hide && Math.hypot(p.pts[0][0] - hx, p.pts[0][1] - hy) < 400 && inside(p.pts, hx, hy)) { hidden++; continue; }
    const seed = hash((cell.first + k) * 2654435761 + Math.round(p.pts[0][0] * 20)), first = v;
    for (let a = 0; a < n; a++) {
      const [e, nn] = p.pts[a];
      toScene(nn, e, p.base, tmp, 0); const baseY = tmp[1];
      V.set([tmp[0], tmp[1], tmp[2], baseY, seed, p.kind], v * VERTEX_FLOATS); v++;
      toScene(nn, e, p.top, tmp, 0);
      V.set([tmp[0], tmp[1], tmp[2], baseY, seed, p.kind], v * VERTEX_FLOATS); v++;
    }
    for (let a = 0; a < n; a++) {
      const b0 = first + 2 * a, t0 = b0 + 1, b1 = first + 2 * ((a + 1) % n), t1 = b1 + 1;
      I[i++] = b0; I[i++] = b1; I[i++] = t1; I[i++] = b0; I[i++] = t1; I[i++] = t0;
    }
    const tri = triangulate([p.pts]).triangles;
    for (let t = 0; t < tri.length; t++) I[i++] = first + 2 * tri[t] + 1;
  }
  return { vertices: V.subarray(0, v * VERTEX_FLOATS), indices: I.subarray(0, i), parts: count - hidden, hidden };
}
