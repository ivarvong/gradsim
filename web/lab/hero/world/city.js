// A city's buildings and bridges (world.json `skyline`, bake/city.py): outlines with lidar heights, their setbacks, crowns, masts and rooftop
// plant, and a record for each building of what it wears (web/skyline.js reads the files; city-wgsl.js draws the facades from the record).
//
// Geometry is kept small, since a kilometre of lower Manhattan holds 45,000 parts: a wall is ONE instance of 24 bytes per outline edge (the
// vertex shader makes the wall, its coping and the parapet's inner side of it), roofs, crowns and masts are one mesh of 20 byte vertices, a
// building is 48 bytes in a storage buffer.
//
// LEVEL OF DETAIL. The parts of a cell are stored tallest first, so what is worth drawing (at least `pixels` pixels tall at the cell's
// distance) is a prefix of the list, and so of the walls and of the indices: a mesh made for one height serves every coarser one by drawing
// less of it. A telescope draws every house in its narrow wedge, a wide view only the towers far off. When what the view asks for would pass
// the memory budget (fit.js `city`) the threshold rises for all until it fits. Meshes are made a few milliseconds a frame, nearest first.
import { shader } from "../gpu.js";
import { FIT } from "../fit.js";
import { EARTH_R, makeFrame } from "../data/frame.js";
import { parseSkyline, levelFor, prefixFor, partHeight, LEVELS } from "../../../skyline.js";
import { triangulate } from "../../../triangulate.js";
import { bridges } from "./city-bridges.js";
import { CITY_WGSL, BRIDGE_WGSL, WALL_INDICES, PART, PARAPET, WALL_BYTES, VERTEX_BYTES, BUILDING_WORDS } from "./city-wgsl.js";

const PIXELS = 1.2, BUILD_MS = 5, CELL = 1000, GRID = 20, RAD = Math.PI / 180;
const NONE = 0xffffffff;

/** A cell's place in W: its south-west corner, and W metres per true metre east and north there. */
export function placeOf(cell, frame) {
  const [x, , z] = frame.toW(cell.lat, cell.lon), own = makeFrame(cell.lat, cell.lon);
  return { x, z, sx: frame.mEast / own.mEast, sz: frame.mNorth / own.mNorth };
}
/** Is (e, n) inside the outline of `n` points at byte `at` (units of the file)? */
function insideAt(dv, at, n, e, m) {
  let c = false;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const ay = dv.getInt16(at + 4 * i + 2, true), by = dv.getInt16(at + 4 * j + 2, true);
    if ((ay > m) !== (by > m)) { const ax = dv.getInt16(at + 4 * i, true), bx = dv.getInt16(at + 4 * j, true); if (e < (bx - ax) * (m - ay) / (by - ay) + ax) c = !c; }
  }
  return c;
}
/** How far (e, n) is from that outline's nearest edge (units of the file). */
function awayFrom(dv, at, n, e, m) {
  let best = 1e9;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const ax = dv.getInt16(at + 4 * j, true), ay = dv.getInt16(at + 4 * j + 2, true), dx = dv.getInt16(at + 4 * i, true) - ax, dy = dv.getInt16(at + 4 * i + 2, true) - ay, t = Math.min(1, Math.max(0, ((e - ax) * dx + (m - ay) * dy) / (dx * dx + dy * dy || 1)));
    best = Math.min(best, Math.hypot(e - ax - t * dx, m - ay - t * dy));
  }
  return best;
}
/** Where a part's fields stand. SIMSKY2: u8 kind, n, flags, -, u32 building, u16 base, top, then the points; SIMSKY1 has no building. */
const partAt = (sky, cell, k) => { const at = cell.offsets[k], two = sky.format === 2; return { at, two, n: sky.bytes[at + 1], kind: sky.bytes[at], flags: sky.bytes[at + 2], building: two ? sky.dv.getUint32(at + 4, true) : cell.first + k, h: at + (two ? 8 : 4), p: at + (two ? 12 : 8) }; };
/** What a SIMSKY1 building wears (no record in the file): plain brick with punched windows. */
const PLAIN = new Uint8Array([1, 64, 48, 130, 140, 0, 172, 150, 124, 58, 66, 74, 150, 148, 142, 0, 120, 160, 140, 0, 255, 236, 200, 0]);

/** Mean roof height (units of the file) about each 50 m square of a cell: what hides the sky from a street there. */
function roofsAbout(sky, cell) {
  const sum = new Float64Array(GRID * GRID), area = new Float64Array(GRID * GRID), side = CELL / GRID / sky.header.q;
  for (let k = 0; k < cell.parts; k++) {
    const p = partAt(sky, cell, k); if (p.kind !== PART.body && p.kind !== PART.loft) continue;
    let a = 0, e = 0, n = 0;
    for (let i = 0, j = p.n - 1; i < p.n; j = i++) { const ax = sky.dv.getInt16(p.p + 4 * j, true), ay = sky.dv.getInt16(p.p + 4 * j + 2, true), bx = sky.dv.getInt16(p.p + 4 * i, true), by = sky.dv.getInt16(p.p + 4 * i + 2, true); a += ax * by - bx * ay; e += bx; n += by; }
    const c = Math.min(GRID - 1, Math.max(0, Math.floor(e / p.n / side))), r = Math.min(GRID - 1, Math.max(0, Math.floor(n / p.n / side))), g = r * GRID + c;
    a = Math.abs(a); area[g] += a; sum[g] += a * sky.dv.getUint16(p.h + 2, true);
  }
  const out = new Float32Array(GRID * GRID);
  for (let r = 0; r < GRID; r++) for (let c = 0; c < GRID; c++) {
    let s = 0, w = 0;
    for (let i = Math.max(0, r - 1); i <= Math.min(GRID - 1, r + 1); i++) for (let j = Math.max(0, c - 1); j <= Math.min(GRID - 1, c + 1); j++) { const k = i === r && j === c ? 2 : 1; s += k * sum[i * GRID + j]; w += k * area[i * GRID + j]; }
    out[r * GRID + c] = w ? s / w : 0;
  }
  return out;
}

/**
 * The mesh of a cell's first `count` parts, made in steps: step(until) works until `until()` says stop and returns true when all is done.
 * result(): { walls (WALL_BYTES each), vertices (VERTEX_BYTES each), indices, buildings (BUILDING_WORDS u32 each), level: for every LEVELS
 * entry the walls and indices of its prefix, ids: the file's building numbers in the mesh's order }. `gone(e, n)`: the lidar's plain bridge decks and towers standing there are left out.
 */
export function cityMesher(sky, cell, count, about = roofsAbout(sky, cell), gone = null) {
  const { dv, bytes, header } = sky, q = header.q, H = header.height;
  let pts = 0, solids = 0;
  for (let k = 0; k < count; k++) { const at = cell.offsets[k], n = bytes[at + 1], kind = bytes[at]; pts += n; if (kind === PART.loft) solids += n; else if (kind === PART.plant) solids += 12; }
  // At most: a wall an edge (or 10 a tank), a roof vertex a point, four a loft's edge; n - 2 triangles a roof and two a loft's edge.
  const W = new ArrayBuffer((pts + 10) * WALL_BYTES), wi = new Int16Array(W), wu = new Uint16Array(W), wb = new Uint8Array(W);
  const M = new ArrayBuffer((pts + 5 * solids + 16) * VERTEX_BYTES), mi = new Int16Array(M), mu = new Uint16Array(M), mn = new Int8Array(M), I = new Uint32Array(3 * pts + 6 * solids + 48);
  const ids = [], local = new Map(), facts = [], masts = [];
  let nw = 0, nv = 0, ni = 0, k = 0, level = 0;
  const levels = LEVELS.map(() => null);
  // Coarser prefixes end before finer ones: note each as the parts fall under its height.
  let next = LEVELS.length - 1;
  const note = (h) => { while (next >= 0 && h < LEVELS[next]) levels[next--] = { walls: nw, indices: ni, parts: k }; };

  const wall = (ax, ay, bx, by, base, ta, tb, id, s, run, kind, flags) => {
    const o = nw * 12; wi[o] = ax; wi[o + 1] = ay; wi[o + 2] = bx; wi[o + 3] = by; wu[o + 4] = base; wu[o + 5] = ta; wu[o + 6] = tb; wu[o + 7] = id; wu[o + 8] = s; wu[o + 9] = run;
    wb[nw * WALL_BYTES + 20] = kind; wb[nw * WALL_BYTES + 21] = flags; nw++;
  };
  const vertex = (e, n, y, id, nx, ny, nz, s, run, kind, top) => {
    const o = nv * 10, b = nv * VERTEX_BYTES; mi[o] = e; mi[o + 1] = n; mu[o + 2] = y; mu[o + 3] = id; mn[b + 8] = Math.round(nx * 127); mn[b + 9] = Math.round(ny * 127); mn[b + 10] = Math.round(nz * 127);
    mu[o + 6] = s; mu[o + 7] = run; mu[o + 8] = kind; mu[o + 9] = top; return nv++;
  };
  const u16 = (v) => Math.min(65535, Math.max(0, Math.round(v)));

  function part(p) {
    if (gone && (p.kind === PART.deck || p.kind === PART.tower)) { let e = 0, m = 0; for (let i = 0; i < p.n; i++) { e += dv.getInt16(p.p + 4 * i, true); m += dv.getInt16(p.p + 4 * i + 2, true); } if (gone(e / p.n * q, m / p.n * q)) return; }
    const n = p.n, X = new Array(n), Y = new Array(n), base = dv.getUint16(p.h, true), top = dv.getUint16(p.h + 2, true);
    let area = 0;
    for (let i = 0; i < n; i++) { X[i] = dv.getInt16(p.p + 4 * i, true); Y[i] = dv.getInt16(p.p + 4 * i + 2, true); }
    for (let i = 0, j = n - 1; i < n; j = i++) area += X[j] * Y[i] - X[i] * Y[j];
    const loft = p.kind === PART.loft && p.two; let X2 = X, Y2 = Y;
    if (loft) { X2 = new Array(n); Y2 = new Array(n); for (let i = 0; i < n; i++) { X2[i] = dv.getInt16(p.p + 4 * (n + i), true); Y2[i] = dv.getInt16(p.p + 4 * (n + i) + 2, true); } }
    let tops = null; if (p.flags & 16) { const t = p.p + 4 * n * (loft ? 2 : 1); tops = Array.from({ length: n }, (_, i) => dv.getUint16(t + 2 * i, true)); }
    if (area < 0) { X.reverse(); Y.reverse(); if (loft) { X2.reverse(); Y2.reverse(); } tops?.reverse(); area = -area; }
    let id = local.get(p.building);
    if (id === undefined) { id = ids.length; local.set(p.building, id); ids.push(p.building); facts.push({ base, top: 0, e: 0, n: 0, a: 0, long: 0, dir: 0 }); }
    const f = facts[id]; f.base = Math.min(f.base, base);
    if (p.kind !== PART.spire) f.top = Math.max(f.top, top);
    if (area > f.a) { f.a = area; f.e = X.reduce((s, v) => s + v, 0) / n; f.n = Y.reduce((s, v) => s + v, 0) / n; }
    // The face each edge belongs to: a new one where the outline turns by more than 20 degrees.
    const L = new Array(n), turn = new Array(n);
    for (let i = 0; i < n; i++) { const j = (i + 1) % n; L[i] = Math.hypot(X[j] - X[i], Y[j] - Y[i]) || 1e-3; if (L[i] > f.long) { f.long = L[i]; f.dir = Math.atan2(Y[j] - Y[i], X[j] - X[i]); } }
    let first = 0;
    for (let i = 0; i < n; i++) { const h = (i + n - 1) % n, j = (i + 1) % n; const cos = ((X[i] - X[h]) * (X[j] - X[i]) + (Y[i] - Y[h]) * (Y[j] - Y[i])) / (L[h] * L[i]); turn[i] = cos < 0.94; if (turn[i] && !turn[first]) first = i; }
    const S = new Array(n), R = new Array(n);
    for (let a = 0; a < n;) { let len = 0, b = a; do { const i = (first + b) % n; S[i] = len; len += L[i]; b++; } while (b < n && !turn[(first + b) % n]); for (let c = a; c < b; c++) R[(first + c) % n] = len; a = b; }
    const kindFlags = p.kind | (p.flags & ~16) << 8;

    if (p.kind === PART.plant && n >= 6 && area * q * q / 2 < 34 && area * q * q / 2 > 5 && (top - base) * H.step > 2.4 && (top - base) * H.step < 9) return tank(f, id, X, Y, base, top);
    if (p.kind === PART.spire) masts.push([nw, n, id]);
    if (!loft) for (let i = 0; i < n; i++) { const j = (i + 1) % n; wall(X[i], Y[i], X[j], Y[j], base, tops ? tops[i] : top, tops ? tops[j] : top, id, u16(S[i]), u16(R[i]), p.kind, p.flags & ~16); }
    else for (let i = 0; i < n; i++) {
      // A tapering wall: a quad between the ring below and the ring above, its windows measured from the face's middle line.
      const j = (i + 1) % n, ex = X[j] - X[i], ey = Y[j] - Y[i], ux = X2[i] - X[i], uy = Y2[i] - Y[i], vx = X2[j] - X[j], vy = Y2[j] - Y[j], h = (top - base) * H.step / q, l2 = Math.hypot(X2[j] - X2[i], Y2[j] - Y2[i]);
      const mx = (ux + vx) / 2, my = (uy + vy) / 2, dx = L[i] > 1 ? ex : X2[j] - X2[i], dy = L[i] > 1 ? ey : Y2[j] - Y2[i];
      // (e, n, up): along the edge x up the slope; into W east stays x and north is -z.
      let nx = dy * h, ny = -dx * h, nu = dx * my - dy * mx; const l = Math.hypot(nx, ny, nu) || 1; nx /= l; ny /= l; nu /= l;
      const pad = Math.max(0, (L[i] - l2) / 2), t0 = tops ? tops[i] : top, t1 = tops ? tops[j] : top, a = vertex(X[i], Y[i], base, id, nx, nu, -ny, u16(S[i]), u16(R[i]), kindFlags, top);
      vertex(X[j], Y[j], base, id, nx, nu, -ny, u16(S[i] + L[i]), u16(R[i]), kindFlags, top); vertex(X2[j], Y2[j], t1, id, nx, nu, -ny, u16(S[i] + pad + l2), u16(R[i]), kindFlags, top); vertex(X2[i], Y2[i], t0, id, nx, nu, -ny, u16(S[i] + pad), u16(R[i]), kindFlags, top);
      I[ni++] = a; I[ni++] = a + 1; I[ni++] = a + 2; I[ni++] = a; I[ni++] = a + 2; I[ni++] = a + 3;
    }
    // The roof: under its parapet on a building of some size, at the top on everything else.
    let top2 = 0; for (let i = 0, j = n - 1; i < n; j = i++) top2 += X2[j] * Y2[i] - X2[i] * Y2[j];
    if (loft && Math.abs(top2) * q * q < 1) return;
    const sunk = p.kind === PART.body && (top - base) * H.step > 5 ? PARAPET.h / H.step : 0, a = nv;
    let nx = 0, ny = 1, nz = 0;
    if (tops && !loft && n >= 3) {   // the plane through the tops (least squares would do no better: they come from one)
      let ex = 0, ey = 0, eu = 0; const u = H.step / q;
      for (let i = 0, j = n - 1; i < n; j = i++) { ex += (Y[j] - Y[i]) * (tops[j] + tops[i]) * u; ey += (tops[j] - tops[i]) * u * (X[j] + X[i]); eu += (X[j] - X[i]) * (Y[j] + Y[i]); }
      const l = Math.hypot(ex, ey, eu) || 1, s = eu < 0 ? -1 : 1; nx = s * ex / l; ny = s * eu / l; nz = -s * ey / l;
    }
    for (let i = 0; i < n; i++) vertex(X2[i], Y2[i], Math.max(0, (tops ? tops[i] : top) - sunk), id, nx, ny, nz, 0, 0, kindFlags, top);
    let convex = true; for (let i = 0; i < n && convex; i++) { const h = (i + n - 1) % n, j = (i + 1) % n; convex = (X2[i] - X2[h]) * (Y2[j] - Y2[i]) - (Y2[i] - Y2[h]) * (X2[j] - X2[i]) >= 0; }
    if (convex) for (let i = 1; i + 1 < n; i++) { I[ni++] = a; I[ni++] = a + i; I[ni++] = a + i + 1; }
    else {
      const t = triangulate([X2.map((x, i) => [x, Y2[i]])]).triangles;
      for (let c = 0; c + 2 < t.length; c += 3) { const [i0, i1, i2] = [t[c], t[c + 1], t[c + 2]], w = (X2[i1] - X2[i0]) * (Y2[i2] - Y2[i0]) - (Y2[i1] - Y2[i0]) * (X2[i2] - X2[i0]); I[ni++] = a + i0; I[ni++] = a + (w < 0 ? i2 : i1); I[ni++] = a + (w < 0 ? i1 : i2); }
    }
  }
  /** A round thing 3 to 6 m across on a roof is a wooden water tank: ten staves' width of wall and a cone. */
  function tank(f, id, X, Y, base, top) {
    const n = X.length, e = X.reduce((s, v) => s + v, 0) / n, m = Y.reduce((s, v) => s + v, 0) / n, r = X.reduce((s, x, i) => s + Math.hypot(x - e, Y[i] - m), 0) / n, N = 10, eave = Math.round(top - Math.min(12, (top - base) * 0.3)), side = 2 * r * Math.sin(Math.PI / N);
    const at = Array.from({ length: N }, (_, i) => [e + r * Math.cos(i / N * 2 * Math.PI), m + r * Math.sin(i / N * 2 * Math.PI)]);
    const a = nv; for (const [x, y] of at) { const l = Math.hypot(x - e, y - m), s = (top - eave) * H.step / q, d = Math.hypot(l, s); vertex(e + (x - e) * 1.07, m + (y - m) * 1.07, eave, id, (x - e) / l * s / d, l / d, -(y - m) / l * s / d, 0, 0, PART.tank, top); }
    vertex(e, m, top, id, 0, 1, 0, 0, 0, PART.tank, top);
    for (let i = 0; i < N; i++) { I[ni++] = a + i; I[ni++] = a + (i + 1) % N; I[ni++] = a + N; }
    for (let i = 0; i < N; i++) { const [x, y] = at[i], [x1, y1] = at[(i + 1) % N], cx = Math.cos((i + 0.5) / N * 2 * Math.PI), cy = Math.sin((i + 0.5) / N * 2 * Math.PI), b = vertex(x, y, base, id, cx, 0, -cy, i * side, N * side, PART.tank, top); vertex(x1, y1, base, id, cx, 0, -cy, (i + 1) * side, N * side, PART.tank, top); vertex(x1, y1, eave, id, cx, 0, -cy, (i + 1) * side, N * side, PART.tank, top); vertex(x, y, eave, id, cx, 0, -cy, i * side, N * side, PART.tank, top); for (const c of [0, 1, 2, 0, 2, 3]) I[ni++] = b + c; }
  }
  return {
    step(until = () => false) {
      while (k < count) { note(partHeight(sky, cell, k)); part(partAt(sky, cell, k)); k++; if ((k & 63) === 0 && k < count && until()) return false; }
      note(-1); return true;
    },
    result() {
      // A mast given from the street up would run down the outside of the walls: it starts where its building ends.
      for (const [w, n, id] of masts) { const f = facts[id]; for (let i = w; i < w + n; i++) { const o = i * 12, top = wu[o + 5]; if (f.top > 0 && wu[o + 4] < f.top - 40 / H.step && f.top - 10 / H.step < top) wu[o + 4] = Math.max(wu[o + 4], Math.min(f.top - 10 / H.step, top - 1)); } }
      const B = new ArrayBuffer(Math.max(1, ids.length) * BUILDING_WORDS * 4), u = new Uint32Array(B), g = new Float32Array(B), b8 = new Uint8Array(B), side = CELL / GRID / q;
      ids.forEach((building, i) => {
        const f = facts[i], o = i * BUILDING_WORDS, at = sky.records;
        if (sky.format === 2) b8.set(bytes.subarray(at + 24 * building, at + 24 * building + 24), o * 4);
        else { b8.set(PLAIN, o * 4); const h = Math.imul(building + 1, 2654435761) >>> 0; b8[o * 4 + 23] = h >>> 24; }
        const c = Math.min(GRID - 1, Math.max(0, Math.floor(f.e / side))), r = Math.min(GRID - 1, Math.max(0, Math.floor(f.n / side)));
        const lat = cell.lat + f.n * q / 111060, lon = cell.lon + f.e * q / (111320 * Math.cos(cell.lat * RAD));
        g[o + 6] = H.offset + f.base * H.step; g[o + 7] = H.offset + Math.max(f.top, f.base + 10) * H.step; g[o + 8] = H.offset + about[r * GRID + c] * H.step;
        u[o + 9] = lat > 40.7550 && lat < 40.7612 && lon > -73.9885 && lon < -73.9828 ? 1 : 0;   // Times Square: 42nd to 49th Street about Broadway and Seventh Avenue
        g[o + 10] = Math.cos(f.dir); g[o + 11] = -Math.sin(f.dir);
      });
      return { walls: new Uint8Array(W, 0, nw * WALL_BYTES), vertices: new Uint8Array(M, 0, nv * VERTEX_BYTES), indices: I.subarray(0, ni), buildings: u, levels, ids, parts: count };
    },
  };
}
/** Within `d` metres of a polygon [[e, n], ...], or inside it. */
export function inZone(ring, e, n, d = 0) {
  let inside = false, best = 1e9;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [ax, ay] = ring[j], [bx, by] = ring[i], ux = bx - ax, uy = by - ay, t = Math.min(1, Math.max(0, ((e - ax) * ux + (n - ay) * uy) / (ux * ux + uy * uy || 1)));
    if ((ay > n) !== (by > n) && e < ux * (n - ay) / uy + ax) inside = !inside;
    best = Math.min(best, Math.hypot(e - ax - t * ux, n - ay - t * uy));
  }
  return inside || best <= d;
}
/** The whole mesh at once (tests, tools). */
export function cityMesh(sky, cell, count, gone) { const m = cityMesher(sky, cell, count, undefined, gone); m.step(); return m.result(); }
/** The bytes that mesh will take, near enough to budget by. */
function meshBytes(sky, cell, count) { if (!count) return 0; const raw = cell.offsets[count] - cell.offsets[0], head = sky.format === 2 ? 12 : 8; return 12.5 * (raw - head * count) + 40 * count; }

/**
 * The building (the file's number) an eye at (east, north) metres from the cell's corner, h metres above the ellipsoid, is part of, or -1: it stands
 * inside its walls, or on a terrace of it (at most 8 m over a roof with more of the same building above), or, from 100 m up, no more than NEAR from its walls:
 * nobody floats there, but a place taken from a photograph or a map is that far out. `mast`: a mast's within 12 m.
 */
const NEAR = 16;
export function buildingRound(sky, cell, e, n, h) {
  const q = sky.header.q, H = sky.header.height, E = e / q, N = n / q, high = (p, o) => H.offset + sky.dv.getUint16(p.h + o, true) * H.step, on = new Set(), tall = new Map(); let mast = -1, beside = -1, best = NEAR;
  const low = (b) => { let l = 1e9; for (let k = 0; k < cell.parts; k++) { const p = partAt(sky, cell, k); if (p.building === b) l = Math.min(l, high(p, 0)); } return l; };
  if (E < -9000 || N < -9000 || E > 29000 || N > 29000 || cell.top < h - 5) return { found: -1, mast };
  for (let k = 0; k < cell.parts; k++) {
    const p = partAt(sky, cell, k); if (p.kind === PART.deck || p.kind === PART.tower) continue;
    if (p.kind === PART.spire) { if (Math.hypot(sky.dv.getInt16(p.p, true) - E, sky.dv.getInt16(p.p + 2, true) - N) < 15 / q) mast = p.building; continue; }
    if (high(p, 2) < h - 8 || high(p, 0) > h) continue;
    if (!insideAt(sky.dv, p.p, p.n, E, N)) { if (high(p, 2) > h - 4 && high(p, 0) < h - 1) { const d = awayFrom(sky.dv, p.p, p.n, E, N) * q; if (d < best && (tall.get(p.building) ?? tall.set(p.building, h > 100 + low(p.building)).get(p.building))) { best = d; beside = p.building; } } continue; }
    if (high(p, 2) >= h) return { found: p.building, mast: -1 };
    on.add(p.building);
  }
  if (on.size) for (let k = 0; k < cell.parts; k++) { const p = partAt(sky, cell, k); if (on.has(p.building) && high(p, 2) > h) return { found: p.building, mast: -1 }; }
  return beside >= 0 ? { found: beside, mast: -1 } : { found: -1, mast };
}

// ---- which rooms are lit, by the clock (local hour): offices empty from six on, homes light up and go to bed. CHOSEN, and checked against the
// share of bright wall in the night photographs (docs/city-picture.md).
const HOURS = { office: [[0, 0.10], [3, 0.06], [6, 0.12], [8, 0.6], [12, 0.75], [17, 0.75], [19, 0.33], [20.8, 0.37], [22.2, 0.15], [24, 0.10]], flat: [[0, 0.05], [2, 0.035], [5, 0.03], [7, 0.09], [9, 0.05], [16, 0.05], [18.5, 0.075], [21, 0.08], [22.2, 0.065], [24, 0.05]],
  hotel: [[0, 0.2], [3, 0.1], [7, 0.25], [12, 0.15], [18, 0.3], [22, 0.38], [24, 0.2]], shop: [[0, 0.2], [6, 0.2], [9, 0.8], [20, 0.85], [22, 0.5], [24, 0.2]] };
const at = (t, h) => { for (let k = 1; k < t.length; k++) if (h <= t[k][0]) { const [a, b] = [t[k - 1], t[k]]; return a[1] + (b[1] - a[1]) * (h - a[0]) / (b[0] - a[0]); } return t[t.length - 1][1]; };
/** New York's clock at an instant (hours): summer time from March's second Sunday to November's first. */
export function localHour(date) {
  const y = date.getUTCFullYear(), sunday = (m, n) => { const d = new Date(Date.UTC(y, m, 1)).getUTCDay(); return Date.UTC(y, m, 1 + (7 - d) % 7 + 7 * (n - 1), 7); }, t = +date;
  return (date.getUTCHours() + date.getUTCMinutes() / 60 + (t >= sunday(2, 2) && t < sunday(10, 1) ? 20 : 19)) % 24;
}

/** Frames over which the city's casters go into a cascade that is rebuilt ahead of need (renderer.js buildSteps). */
export const SHADOW_SLICES = 4;
/** Share `list` out over n slices of about equal weight, the heaviest first: every item in exactly one of them. */
export function shareOut(list, n, weight) {
  const slices = Array.from({ length: n }, () => []), load = new Array(n).fill(0);
  for (const [c, w] of list.map((c) => [c, weight(c)]).sort((a, b) => b[1] - a[1])) { const i = load.indexOf(Math.min(...load)); slices[i].push(c); load[i] += w; }
  return slices;
}

export default async function city(ctx, shared) {
  const entry = ctx.world.manifest.skyline;
  if (!entry) return null;
  const { gpu, frame } = ctx, { device } = gpu, budget = FIT.city * 1e6;
  const { VERTEX, INDEX, STORAGE, UNIFORM, COPY_DST } = GPUBufferUsage, SS = GPUShaderStage;
  const buf = (data, usage) => { const b = device.createBuffer({ label: "city", size: Math.max(48, Math.ceil(data.byteLength / 4) * 4), usage: usage | COPY_DST }); if (data.byteLength) device.queue.writeBuffer(b, 0, data); return b; };

  // ---- pipelines: walls and mesh, into the G-buffer and into the sun's cascades ----
  const bgl0 = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: SS.VERTEX | SS.FRAGMENT, buffer: {} }] });
  const bgl1 = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: SS.FRAGMENT, buffer: { type: "read-only-storage" } }, { binding: 1, visibility: SS.VERTEX | SS.FRAGMENT, buffer: {} }, { binding: 2, visibility: SS.FRAGMENT, buffer: {} }] });
  const g0 = device.createBindGroup({ layout: bgl0, entries: [{ binding: 0, resource: { buffer: ctx.frameBuffer } }] });
  const g0s = ctx.shadowFrames.map((b) => device.createBindGroup({ layout: bgl0, entries: [{ binding: 0, resource: { buffer: b } }] }));
  const module = await shader(gpu, "world city", CITY_WGSL), layout = device.createPipelineLayout({ bindGroupLayouts: [bgl0, bgl1] });
  const attribute = (shaderLocation, offset, format) => ({ shaderLocation, offset, format });
  const wallBuffers = (n) => [{ arrayStride: WALL_BYTES, stepMode: "instance", attributes: [attribute(0, 0, "sint16x4"), attribute(1, 8, "uint16x4"), attribute(2, 16, "uint16x2"), attribute(3, 20, "uint8x4")].slice(0, n) }];
  const meshBuffers = (n) => [{ arrayStride: VERTEX_BYTES, attributes: [attribute(0, 0, "sint16x2"), attribute(1, 4, "uint16x2"), attribute(2, 8, "snorm8x4"), attribute(3, 12, "uint16x4")].slice(0, n) }];
  const unclipped = gpu.features.has("depth-clip-control") ? { unclippedDepth: true } : {}, depth = { format: "depth32float", depthWriteEnabled: true, depthCompare: "greater" };
  // Roofs are the photograph's (terrain.photo: bake/nyc_ground.py holds every roof at its true place).
  const P = ctx.terrain.photo, lit = device.createPipelineLayout({ bindGroupLayouts: [bgl0, bgl1, P.layout] });
  const color = (label, entryPoint, buffers) => device.createRenderPipelineAsync({ label, layout: lit, vertex: { module, entryPoint, buffers }, fragment: { module, entryPoint: "fs", targets: ctx.GB.map((format) => ({ format })) }, primitive: { topology: "triangle-list", cullMode: "back" }, depthStencil: depth });
  const shade = (label, entryPoint, buffers) => device.createRenderPipelineAsync({ label, layout, vertex: { module, entryPoint, buffers }, primitive: { topology: "triangle-list", cullMode: "none", ...unclipped }, depthStencil: { ...depth, depthBias: -2, depthBiasSlopeScale: -2 } });
  const [wallP, meshP, wallS, meshS] = await Promise.all([color("city walls", "vsWall", wallBuffers(4)), color("city roofs", "vsMesh", meshBuffers(4)), shade("city walls shadow", "vsWallShadow", wallBuffers(2)), shade("city roofs shadow", "vsMeshShadow", meshBuffers(2))]);
  const corners = buf(WALL_INDICES, INDEX);
  const UD = new Float32Array(16), uniform = device.createBuffer({ label: "city", size: UD.byteLength, usage: UNIFORM | COPY_DST });

  // ---- the rings, the near city first ----
  const cells = [], stats = { cells: 0, seen: 0, drawn: 0, meshes: 0, parts: 0, triangles: 0, waiting: 0, bytes: 0, rings: 0, pixels: PIXELS };
  let failed = false, byHand = [];
  const table = (async () => {
    if (!ctx.world.manifest.bridges) return null;
    const r = await fetch(ctx.base + ctx.world.manifest.bridges.file); if (!r.ok) throw new Error(`bridges: HTTP ${r.status}`);
    const t = await r.json(); byHand = t.bridges.filter((b) => b.zone); return t;
  })().catch((e) => { console.warn("world/city bridges: " + e.message); return null; });
  /** Is (e, n) metres from the cell's corner on a bridge drawn by hand? Its zone is the deck's; a tower's legs stand up to 12 m outside it. */
  const spanned = (cell) => {
    const near = byHand.map((b) => [(b.lon - cell.lon) * 111320 * Math.cos(cell.lat * RAD), (b.lat - cell.lat) * 111060, b.zone]).filter(([e, n]) => Math.hypot(e, n) < 4000);
    return near.length ? (e, n) => near.some(([be, bn, zone]) => inZone(zone, e - be, n - bn, 14)) : null;
  };
  const files = entry.files.slice().sort((a, b) => a.ring - b.ring);
  files.reduce((before, file) => before.then(async () => {
    const r = await fetch(ctx.base + file.file); if (!r.ok) throw new Error(`${file.file}: HTTP ${r.status}`);
    await table;                                                 // which bridges are drawn by hand, before any cell is made
    const sky = parseSkyline(await r.arrayBuffer()), H = sky.header.height;
    for (const cell of sky.cells) {
      const p = placeOf(cell, frame), x = p.x + 0.5 * CELL * p.sx, z = p.z - 0.5 * CELL * p.sz, top = Math.max(cell.top, 0), ground = ctx.groundAt(x, z);
      const place = new ArrayBuffer(48), f = new Float32Array(place), u = new Uint32Array(place);
      f.set([p.x, p.z, p.sx, p.sz, sky.header.q, H.offset, H.step, 0]); u.set([NONE, NONE, 0, 0], 8);
      cells.push({ sky, cell, at: p, centre: [x, ground + top / 2, z], radius: Math.hypot(0.75 * CELL, top / 2 + 20), place, u, uniform: buf(new Uint8Array(place), UNIFORM), mesh: null, making: null, hidden: [-1, -1] });
    }
    stats.rings++; stats.cells = cells.length; stoodAt = null; masts(sky);
  }), Promise.resolve()).catch((e) => { failed = true; console.warn("world/city: " + e.message); });

  // Red lamps on what stands over 60 m above its street (FAA AC 70/7460-1: L-864 flashing on top, L-810 steady below it): masts, and the corners' stand-in on roofs over 200 m.
  const lampData = []; let lampHandle = null;
  function masts(sky) {
    const H = sky.header.height, q = sky.header.q;
    for (const cell of sky.cells) {
      const p = placeOf(cell, frame), n = prefixFor(sky, cell, 5); const seen = new Set();
      for (let k = 0; k < cell.parts; k++) {
        const r = partAt(sky, cell, k); if (k >= n && r.kind !== PART.spire) continue;
        const base = sky.dv.getUint16(r.h, true) * H.step + H.offset, top = sky.dv.getUint16(r.h + 2, true) * H.step + H.offset, mast = r.kind === PART.spire;
        if (r.kind === PART.deck || r.kind === PART.tower || (mast ? top < 60 : top < 170 || seen.has(r.building))) continue;
        seen.add(r.building);
        let e = 0, m = 0; for (let i = 0; i < r.n; i++) { e += sky.dv.getInt16(r.p + 4 * i, true); m += sky.dv.getInt16(r.p + 4 * i + 2, true); }
        const x = p.x + e / r.n * q * p.sx, z = p.z - m / r.n * q * p.sz, phase = (k * 0.37) % 1.5, lamp = (y, cd, period) => lampData.push(x, y, z, 0, 1, 0.045, 0.02, cd, 0, 1, 0, -1, 1, period, phase, 1);
        lamp(top + 1.5, mast ? 300 : 40, 0); if (mast && top - base > 40) lamp((top + base) / 2, 40, 0);
      }
    }
    if (shared.lamps && lampData.length) { const d = new Float32Array(lampData); if (lampHandle) lampHandle.update(d); else lampHandle = shared.lamps.add("city", d); }
  }

  // ---- the great bridges with their cables (city-bridges.js): two levels of detail each, their lamps by night ----
  let spans = null;
  if (ctx.world.manifest.bridges) (async () => {
    const t = await table; if (!t) { bridgesFailed = true; return; }
    const geoid = (lat, lon) => { const [x, , z] = frame.toW(lat, lon); return ctx.world.terrain.geoidAt(x, z); }, m = bridges(frame, geoid, t), n = m.radii.length;
    // 24 bytes a vertex: place, normal and colour in bytes, a strand's radius.
    const data = new ArrayBuffer(n * 24), f = new Float32Array(data), i8 = new Int8Array(data), u8 = new Uint8Array(data);
    for (let k = 0; k < n; k++) { f.set(m.positions.subarray(3 * k, 3 * k + 3), 6 * k); for (let c = 0; c < 3; c++) { i8[24 * k + 12 + c] = Math.round(127 * m.normals[3 * k + c]); u8[24 * k + 16 + c] = Math.round(255 * m.colours[3 * k + c]); } f[6 * k + 5] = m.radii[k]; }
    const mod = await shader(gpu, "world bridges", BRIDGE_WGSL), only = device.createPipelineLayout({ bindGroupLayouts: [bgl0] });
    const buffers = [{ arrayStride: 24, attributes: [attribute(0, 0, "float32x3"), attribute(1, 12, "snorm8x4"), attribute(2, 16, "unorm8x4"), attribute(3, 20, "float32")] }], primitive = { topology: "triangle-list", cullMode: "none" };
    const [main, shadow] = await Promise.all([device.createRenderPipelineAsync({ label: "bridges", layout: only, vertex: { module: mod, entryPoint: "vs", buffers }, fragment: { module: mod, entryPoint: "fs", targets: ctx.GB.map((format) => ({ format })) }, primitive, depthStencil: depth }),
      device.createRenderPipelineAsync({ label: "bridges shadow", layout: only, vertex: { module: mod, entryPoint: "vsShadow", buffers }, primitive: { ...primitive, ...unclipped }, depthStencil: { ...depth, depthBias: -2, depthBiasSlopeScale: -2 } })]);
    const v = buf(new Uint8Array(data), VERTEX), i = buf(m.indices, INDEX); stats.bytes += v.size + i.size; stats.bridges = m.bridges.length;
    if (shared.lamps) {
      const L = new Float32Array(m.lamps.length / 7 * 16);
      m.bridges.forEach((b) => { for (let k = b.lamps.first; k < b.lamps.first + b.lamps.count; k++) { const q = m.lamps.subarray(7 * k, 7 * k + 7), flood = q[6] > 4000, road = !flood && q[6] > 1000;
        // Floodlights light the masonry and are not seen themselves; a road's lamps are cut off below the horizontal: from afar one sees a seventh of their light, off the deck.
        L.set([q[0], q[1], q[2], flood ? 90 : 0, q[3], q[4], q[5], q[6] * (road ? 0.15 : flood ? 1 : 0.6), 0, 1, 0, -1, flood ? 2 : 1, 0, 0, 1 + 0.4 * ((k * 0.37) % 1)], 16 * k); } });
      shared.lamps.add("bridges", L);
    }
    spans = { main, shadow, v, i, list: m.bridges };
  })().catch((e) => { bridgesFailed = true; console.warn("world/city bridges: " + e.message); });
  let bridgesFailed = !ctx.world.manifest.bridges;
  function drawSpans(pass, pipeline, seen) {
    if (!spans) return;
    pass.setPipeline(pipeline); pass.setVertexBuffer(0, spans.v); pass.setIndexBuffer(spans.i, "uint32");
    for (const b of spans.list) { const r = seen(b); if (r) pass.drawIndexed(b[r].count, 1, b[r].first); }
  }

  let shares = [], draws = [], stoodAt = null, view = null, skyGlow = null;
  const free = (m) => { for (const b of [m.walls, m.vertices, m.indices, m.records]) b.destroy(); stats.bytes -= m.bytes; stats.meshes--; };
  function finish(c, level, made) {
    const r = made.result(), size = r.walls.byteLength + r.vertices.byteLength + r.indices.byteLength + r.buildings.byteLength;
    const mesh = { level, bytes: size, levels: r.levels, ids: r.ids, walls: buf(r.walls, VERTEX), vertices: buf(r.vertices, VERTEX), indices: buf(r.indices, INDEX), records: buf(r.buildings, STORAGE), nw: r.walls.byteLength / WALL_BYTES };
    mesh.group = device.createBindGroup({ layout: bgl1, entries: [{ binding: 0, resource: { buffer: mesh.records } }, { binding: 1, resource: { buffer: c.uniform } }, { binding: 2, resource: { buffer: uniform } }] });
    if (c.mesh) free(c.mesh);
    c.mesh = mesh; c.making = null; stats.bytes += size; stats.meshes++;
    hideIn(c);
  }
  /** The hidden buildings' numbers in the cell's mesh, for the shader (no mesh is made again when the eye moves). */
  function hideIn(c) { const n = c.hidden.map((b) => { const i = b < 0 || !c.mesh ? -1 : c.mesh.ids.indexOf(b); return i < 0 ? NONE : i; }); if (n[0] !== c.u[8] || n[1] !== c.u[9]) { c.u[8] = n[0]; c.u[9] = n[1]; device.queue.writeBuffer(c.uniform, 0, c.place); } }
  /** An eye high in a building stands inside it: that building is not drawn, nor the mast it carries. */
  function stand(eye) {
    if (!ctx.observer) return;                                   // an aircraft flies past walls, it does not stand on them
    if (stoodAt && Math.hypot(eye[0] - stoodAt[0], eye[1] - stoodAt[1], eye[2] - stoodAt[2]) < 0.5) return;
    stoodAt = eye.slice();
    for (const c of cells) {
      const e = (eye[0] - c.at.x) / c.at.sx, n = (c.at.z - eye[2]) / c.at.sz, near = e > -300 && n > -300 && e < CELL + 300 && n < CELL + 300;
      const r = near ? buildingRound(c.sky, c.cell, e, n, eye[1]) : null, want = r ? [r.found, r.mast] : [-1, -1];
      if (want[0] !== c.hidden[0] || want[1] !== c.hidden[1]) { c.hidden = want; hideIn(c); }
    }
  }

  return {
    stats,
    settled: () => failed || (stats.rings === files.length && stats.waiting === 0 && !!(spans || bridgesFailed)),
    /** Choose what each cell in view shows, and make what is missing: `ms` of it a frame. */
    update(st, ms = BUILD_MS) {
      const e = shared.env, eye = st.eye, t0 = performance.now(), pixel = 2 * (st.cam.tanY ?? Math.tan(st.cam.fov / 2)) / (shared.targets?.g?.h ?? shared.targets?.h ?? 1600), wanted = [];
      stand(eye); view = { eye, planes: st.planes };
      const hour = e.date ? localHour(e.date) : 20.5, up = Math.sin(e.sunEl * RAD), twilight = e.sunEl > 0 ? 400 + 90000 * up : 10 ** Math.max(-2, 2.6 + 0.345 * e.sunEl);
      // Lamps and windows come on with the photocells; offices are lit long before (sun 4 degrees up), which only their own light shows.
      const dark = Math.min(1, Math.max(0, (4 - e.sunEl) / 6));
      UD.set([dark, hour, e.time, 0, at(HOURS.office, hour), at(HOURS.flat, hour), at(HOURS.hotel, hour), at(HOURS.shop, hour), 6, 4.7, 3.1, 9, 0.4 * twilight + 1, 0.9 + 2.0 * at(HOURS.office, hour), 0, 0]); device.queue.writeBuffer(uniform, 0, UD);
      Object.assign(stats, { seen: 0, drawn: 0, parts: 0, triangles: 0, waiting: 0 });
      for (const c of cells) {
        const d = Math.hypot(c.centre[0] - eye[0], c.centre[2] - eye[2]);
        c.near = Math.max(1, d - 0.71 * CELL);
        const x = c.centre[0] - eye[0], y = c.centre[1] - eye[1] - d * d / (2 * EARTH_R), z = c.centre[2] - eye[2];   // from the eye, the Earth's curve with it
        c.inView = st.planes.every((p) => p[0] * x + p[1] * y + p[2] * z + p[3] > -c.radius);
        // Out of view, only what may throw a shadow into it: the towers close by.
        if (c.inView || c.near <= 3000) wanted.push(c);
      }
      // The least height worth drawing, for a budget that holds: raised for all together until everything in view fits.
      let pixels = PIXELS;
      for (;; pixels *= 1.25) {
        let sum = 0;
        for (const c of wanted) { c.level = Math.max(c.inView ? 0 : 3, levelFor(c.near, pixel, pixels)); c.count = prefixFor(c.sky, c.cell, c.level); sum += meshBytes(c.sky, c.cell, c.count); }
        if (sum <= budget * 0.92 || pixels > 40) break;
      }
      stats.pixels = pixels;
      draws = []; const missing = [];
      for (const c of wanted) {
        if (!c.count) continue;
        stats.seen++;
        if (c.mesh) draws.push(c);
        if (!c.mesh || c.mesh.level > c.level) missing.push(c);
      }
      // Too much held: first what is out of sight, then what is finer than its distance asks for.
      if (stats.bytes > budget) {
        const keep = new Set(draws);
        for (const c of cells.filter((c) => c.mesh && !keep.has(c)).sort((a, b) => b.near - a.near)) { if (stats.bytes < budget * 0.9) break; free(c.mesh); c.mesh = null; }
        if (stats.bytes > budget) for (const c of draws.filter((c) => c.mesh.level < c.level).sort((a, b) => b.near - a.near)) { if (stats.bytes < budget) break; missing.push(c); }
      }
      missing.sort((a, b) => a.near + (a.inView ? 0 : 1e5) - b.near - (b.inView ? 0 : 1e5));
      const late = () => performance.now() - t0 > ms;
      let done = 0;
      for (const c of missing) {
        if (!c.making || c.making.level !== c.level) c.making = { level: c.level, m: cityMesher(c.sky, c.cell, c.count, c.about ??= roofsAbout(c.sky, c.cell), spanned(c.cell)) };
        if (!c.making.m.step(late)) break;
        finish(c, c.level, c.making.m); if (!draws.includes(c)) draws.push(c);
        done++; if (late()) break;
      }
      stats.waiting = missing.length - done;
      // Drawn no brighter at night than a photographer would: the meter reads the sky, and over a city that would expose a lit window 2,000 times over.
      const near = cells.length ? cells.reduce((m, c) => Math.min(m, c.near), 1e9) : 1e9;
      if (ctx.night) {
        skyGlow ??= ctx.night.glowLux; Object.assign(ctx.night, cityExposure(near, e.sunEl, skyGlow, ctx.night.deck ?? 0)); }
    },
    drawGBuffer(pass) {
      pass.setBindGroup(0, g0);
      const list = draws.filter((c) => c.inView && c.mesh), prefix = (c) => c.mesh.levels[Math.max(c.level, c.mesh.level)] ?? c.mesh.levels[c.mesh.level];
      list.sort((a, b) => a.near - b.near);
      if (P.group) pass.setBindGroup(2, P.group);
      pass.setPipeline(wallP); pass.setIndexBuffer(corners, "uint16");
      // Copings and parapets are drawn where they are more than half a pixel thick.
      for (const c of list) { const n = prefix(c); if (!n.walls) continue; pass.setBindGroup(1, c.mesh.group); pass.setVertexBuffer(0, c.mesh.walls); pass.drawIndexed(c.near < 2200 ? 18 : 6, n.walls); stats.drawn++; stats.parts += n.parts; stats.triangles += 2 * n.walls; }
      pass.setPipeline(meshP);
      for (const c of list) { const n = prefix(c); if (!n.indices) continue; pass.setBindGroup(1, c.mesh.group); pass.setVertexBuffer(0, c.mesh.vertices); pass.setIndexBuffer(c.mesh.indices, "uint32"); pass.drawIndexed(n.indices); stats.triangles += n.indices / 3; }
      drawSpans(pass, spans?.main, (b) => {
        const x = b.centre[0] - view.eye[0], z = b.centre[2] - view.eye[2], d = Math.hypot(x, z), y = b.centre[1] - view.eye[1] - d * d / (2 * EARTH_R);
        return view.planes.every((p) => p[0] * x + p[1] * y + p[2] * z + p[3] > -b.radius) && (d - b.radius < 4000 ? "near" : "far");
      });
    },
    shadowSlices: SHADOW_SLICES,
    /** `slice` { i, n }: one share of the casters, for a cascade built over n frames. They are chosen and shared out at its first. */
    drawShadow(pass, k, cascade, st, slice) {
      const sun = st.sun, ce = cascade.centre;
      pass.setBindGroup(0, g0s[k]);
      let list = slice?.i ? null : draws.filter((c) => {
        const d = c.centre.map((v, i) => v - ce[i]), along = d[0] * sun[0] + d[1] * sun[1] + d[2] * sun[2];
        return c.mesh && Math.hypot(...d.map((v, i) => v - sun[i] * along)) <= cascade.r + c.radius && along >= -cascade.r - c.radius;
      });
      // In a cascade of coarse texels what is lower than two of them throws nothing that shows.
      const coarse = Math.max(0, LEVELS.findLastIndex((h) => h <= 2 * (cascade.texel ?? 0) * 0.5)), prefix = (c) => c.mesh.levels[Math.max(c.level, c.mesh.level, coarse)] ?? c.mesh.levels[c.mesh.level];
      if (slice) {
        if (list) shares = shareOut(list, slice.n, (c) => { const n = prefix(c); return 2 * n.walls + n.indices / 3; });
        list = shares[slice.i].filter((c) => c.mesh);          // (a mesh may have been let go since)
      }
      pass.setPipeline(wallS); pass.setIndexBuffer(corners, "uint16"); for (const c of list) { const n = prefix(c); if (n.walls) { pass.setBindGroup(1, c.mesh.group); pass.setVertexBuffer(0, c.mesh.walls); pass.drawIndexed(6, n.walls); } }
      pass.setPipeline(meshS); for (const c of list) { const n = prefix(c); if (n.indices) { pass.setBindGroup(1, c.mesh.group); pass.setVertexBuffer(0, c.mesh.vertices); pass.setIndexBuffer(c.mesh.indices, "uint32"); pass.drawIndexed(n.indices); } }
      if (!slice?.i) drawSpans(pass, spans?.shadow, (b) => { const d = b.centre.map((v, i) => v - ce[i]), along = d[0] * sun[0] + d[1] * sun[1] + d[2] * sun[2]; return Math.hypot(...d.map((v, i) => v - sun[i] * along)) <= cascade.r + b.radius && (cascade.r < 1500 ? "near" : "far"); });
    },
  };
}
/** The most a lit city is exposed by night: an office at 75 cd/m2 then stands 5 stops over middle grey, as in the photographs, where such windows are white or nearly and walls nearly black. CHOSEN. */
export const NIGHT_EXPOSURE = 0.135;
/**
 * The film by the sun's height (degrees): stops added, contrast, colour, how much warmer its white is than daylight's (in the blue of dusk every camera moves it), and how much greener. The display's own curve (post.js, AgX) is made flat, to hold any scene; every camera that has photographed New York
 * has more contrast than that, and the tones of the reference photographs' streets, walls and roofs (5th to 95th percentile of L*: 7 to 88 by day where ours had 21 to 71) ask for this much
 * (tools/city/tone.py fits it). By day a photograph puts the city a stop over what the light on level ground asks for, less with a low sun, which walls catch full on.
 */
export const FILM = [[-12, 0.75, 1.22, 1.1, 0.02, 0], [-8.5, 0.1, 1.15, 1, 0.08, 0], [-6, -2.72, 1.05, 1.12, 0.05, 0.02], [-3.5, 0.6, 1.56, 1, 0.06, 0.04], [-2, 0.6, 1.3, 1, 0.03, 0.07], [1, 0.3, 1.4, 0.95, -0.06, 0.08], [3.5, -0.5, 1.45, 0.95, -0.2, 0.05], [10, -0.3, 1.52, 0.95, -0.08, 0.03], [20, 0.0, 1.55, 1.05, -0.13, 0.03], [27, 0.25, 1.62, 1.1, -0.12, 0.03], [33, 0.8, 1.62, 1.15, -0.1, 0.03], [40, 0.71, 1.72, 1.12, -0.1, 0.03], [50, 1.0, 1.62, 1.13, -0.09, 0.03], [65, 1.05, 1.5, 1.15, -0.08, 0.03]];
const filmAt = (el) => { const T = FILM; for (let k = 1; k < T.length; k++) if (el <= T[k][0]) { const t = Math.max(0, (el - T[k - 1][0]) / (T[k][0] - T[k - 1][0])); return [1, 2, 3, 4, 5].map((i) => T[k - 1][i] + (T[k][i] - T[k - 1][i]) * t); } return T[T.length - 1].slice(1); };
/**
 * The camera over a city `near` metres off with the sun at sunEl degrees: all of it to 4 km from the nearest of its cells, nothing from 12 km on. (Westchester's airport is 13 km from
 * them: its pictures are the ones the meter always took. An aircraft flying in passes from one to the other over a couple of minutes.) glow: the sky's own light by night, lux.
 */
export function cityExposure(near, sunEl, glow, deck = 0) {
  const t = Math.min(1, Math.max(0, (12000 - near) / 8000)), w = t * t * (3 - 2 * t);
  if (!w) return { air: 0, scatter: 0, ev: 0, contrast: 1, colour: 1, warm: 0, green: 0, glowWarm: 1, maxExposure: Infinity, glowLux: glow };
  let [ev, contrast, colour, warm, green] = filmAt(sunEl); deck = Math.max(0, 2 * deck - 1);          // (broken cloud is no deck: the sun is out between)
  ev += (0.1 + 0.6 * Math.min(1, Math.max(0, sunEl / 15))) * deck; contrast += (Math.min(contrast, 1.5 - 0.22 * Math.min(1, Math.max(0, sunEl / 15))) - contrast) * deck; warm += (0.08 + 0.15 * Math.min(1, Math.max(0, sunEl / 15))) * deck;          // under a cloud deck: flat light, and a white balance that takes out the blue
  // The city's glow not before the last of the twilight has gone: the sky's own light takes over from the sun where it is the stronger (renderer.js lightOf).
  return { air: w, scatter: w * SCATTER * Math.min(1, Math.max(0, -sunEl / 4)), ev: w * ev, contrast: 1 + w * (contrast - 1), colour: 1 + w * (colour - 1), warm: w * warm, green: w * green, glowWarm: 1 - w, maxExposure: NIGHT_EXPOSURE * 10 ** (4 * (1 - w)), glowLux: Math.max(glow, w * CITY_GLOW * Math.min(1, Math.max(0, (-6.6 - sunEl) / 3))) };
}
/** By night the share of a lamp's light that a few kilometres of the city's air throw a degree or so aside: a soft glow about the lights, and no roof between them quite black (the darkest tenth
 * of the roofs is 0.007 of white in the photograph of Midtown from the air, 0.001 without it). The share at a great distance: it grows with the air between, 2.5 km for two thirds of it. CHOSEN. */
export const SCATTER = 0.13;
/** What the sky over it sheds back, lux: far more than a suburb's (renderer.js NIGHT.glowLux 0.02), since it stands for the light the lit quarters throw at each other too. CHOSEN from the
 * photographs' night sky and unlit walls. */
export const CITY_GLOW = 5;
