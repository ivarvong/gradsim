// The objects' geometry, with no WebGL: the lidar trees and buildings (layers/objects.js) and the tile-wide buildings
// (layers/buildings.js), made in the page's workers (gfx/jobs.js) so their 0.4 s each is not a long task of the
// page's main thread (gradsim-pacing-2026-12-12). Pure; the same result in a worker as on the page. Every array in a
// result is a typed array (or a Map of numbers), so it moves between threads without a copy.
import { gl3, localFrame, parseTile } from "./world.js";
import { meshWindow, meshHeight, coverAt, parseObjects } from "./surroundings.js";
import { triangulate } from "./triangulate.js";
import { assignForm, formScale } from "./gfx/trees.js";

/** Linear albedo of an sRGB byte colour from the photograph, scaled as the terrain scales the photo. */
export function photoAlbedo(rgb, scale) {
  return rgb.map((c) => { const x = c / 255; return (x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4)) * scale; });
}


/**
 * The buildings as one mesh in scene coordinates: [x y z, nx ny nz, r g b, roof flag] per vertex.
 * `place(lat, lon)` -> [x, y, z] of the drawn ground there. Walls start 1 m below the lowest ground under the
 * footprint (no gap on a slope); roofs at the measured heights above the highest.
 */
export function buildingMesh(buildings, place, scale) {
  const v = [], idx = [];
  const WALL = [0.30, 0.29, 0.27];
  const push = (p, n, c, roof) => { v.push(p[0], p[1], p[2], n[0], n[1], n[2], c[0], c[1], c[2], roof); return v.length / 10 - 1; };
  const normalOf = (a, b, c) => {
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], w = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]], l = Math.hypot(...n) || 1;
    return n.map((x) => x / l);
  };
  const quad = (a, b, c, d, colour, roof) => {
    let n = normalOf(a, b, c);
    const k0 = push(a, n, colour, roof), k1 = push(b, n, colour, roof), k2 = push(c, n, colour, roof), k3 = push(d, n, colour, roof);
    idx.push(k0, k1, k2, k0, k2, k3);
  };
  const tri = (a, b, c, colour, roof) => { const n = normalOf(a, b, c); idx.push(push(a, n, colour, roof), push(b, n, colour, roof), push(c, n, colour, roof)); };
  for (const b of buildings) {
    const ground = b.ring.map(([la, lo]) => place(la, lo));
    const base = Math.min(...ground.map((p) => p[1])) - 1, top = Math.max(...ground.map((p) => p[1]));
    const roofCol = photoAlbedo(b.colour, scale);
    const at = (p, y) => [p[0], y, p[2]];
    const eave = top + (b.gable ? b.eave : b.height), ridge = top + b.height;
    // Outward-facing walls whatever the ring's winding: orient by the signed area in x, z.
    let area = 0;
    for (let k = 0; k < ground.length; k++) { const p = ground[k], q = ground[(k + 1) % ground.length]; area += p[0] * q[2] - q[0] * p[2]; }
    const ring = area < 0 ? ground : [...ground].reverse();
    if (b.gable && ground.length === 4) {
      const g = area < 0 ? ground : [ground[1], ground[0], ground[3], ground[2]];      // keep 0-1 and 2-3 as gable ends
      const mid = (p, q) => [(p[0] + q[0]) / 2, ridge, (p[2] + q[2]) / 2];
      const r01 = mid(g[0], g[1]), r23 = mid(g[2], g[3]);
      for (let k = 0; k < 4; k++) { const p = g[k], q = g[(k + 1) % 4]; quad(at(p, base), at(q, base), at(q, eave), at(p, eave), WALL, 0); }
      tri(at(g[0], eave), at(g[1], eave), r01, WALL, 0);
      tri(at(g[2], eave), at(g[3], eave), r23, WALL, 0);
      quad(at(g[1], eave), at(g[2], eave), r23, r01, roofCol, 1);
      quad(at(g[3], eave), at(g[0], eave), r01, r23, roofCol, 1);
    } else {
      for (let k = 0; k < ring.length; k++) { const p = ring[k], q = ring[(k + 1) % ring.length]; quad(at(p, base), at(q, base), at(q, eave), at(p, eave), WALL, 0); }
      const t = triangulate([ring.map((p) => [p[0], p[2]])]);
      const first = v.length / 10;
      for (const p of ring) push(at(p, eave), [0, 1, 0], roofCol, 1);
      for (let k = 0; k < t.triangles.length; k += 3) idx.push(first + t.triangles[k], first + t.triangles[k + 1], first + t.triangles[k + 2]);
    }
  }
  return { vertices: new Float32Array(v), indices: new Uint32Array(idx) };
}


/**
 * The forest's index: trees ordered by 1 km cell, and inside each by 125 m sub-cell, so a cell's trees are one range
 * (far drawing) and the trees near the eye are found by visiting a few sub-cells (near drawing). Pure; tested.
 * `place(k)` gives tree k's scene [x, y, z]. Returns { order, cells: [{ x0, z0, start, count, subs: Map(key -> [start, count]) }] }.
 */
export const FOREST_CELL = 1000, FOREST_SUB = 125;
export function forestIndex(count, place) {
  const n = FOREST_CELL / FOREST_SUB;
  const key = new Float64Array(count), xz = new Float64Array(2 * count);
  for (let k = 0; k < count; k++) {
    const [x, , z] = place(k); xz[2 * k] = x; xz[2 * k + 1] = z;
    const cx = Math.floor(x / FOREST_CELL) + 512, cz = Math.floor(z / FOREST_CELL) + 512;
    const sx = Math.min(n - 1, Math.floor((x - (cx - 512) * FOREST_CELL) / FOREST_SUB)), sz = Math.min(n - 1, Math.floor((z - (cz - 512) * FOREST_CELL) / FOREST_SUB));
    key[k] = ((cz * 1024 + cx) * n + sz) * n + sx;
  }
  const order = [...Array(count).keys()].sort((a, b) => key[a] - key[b] || a - b);
  const cells = [];
  for (let s = 0; s < count;) {
    const ck = Math.floor(key[order[s]] / (n * n));
    const cell = { x0: (ck % 1024 - 512) * FOREST_CELL, z0: (Math.floor(ck / 1024) - 512) * FOREST_CELL, start: s, count: 0, subs: new Map() };
    let e = s;
    while (e < count && Math.floor(key[order[e]] / (n * n)) === ck) {
      const sk = key[order[e]] % (n * n);
      let f = e;
      while (f < count && key[order[f]] === key[order[e]]) f++;
      cell.subs.set(sk, [e, f - e]);
      e = f;
    }
    cell.count = e - s;
    cells.push(cell);
    s = e;
  }
  return { order, cells, sub: n };
}


export const BUILDING_CELL = 1000;
const ROOF = ["flat", "gable", "hip", "shed"];

/** Parse a SIMBLD1 product (bake/wide.py). Returns { header, rects: [...], polygons: [...] }. Throws on anything malformed. */
export async function parseBuildings(buffer) {
  const bytes = new Uint8Array(buffer), dv = new DataView(buffer);
  if (new TextDecoder().decode(bytes.subarray(0, 8)) !== "SIMBLD1\0") throw new Error("not a buildings product");
  const hl = dv.getUint32(8, true), zl = dv.getUint32(12, true);
  const header = JSON.parse(new TextDecoder().decode(bytes.subarray(16, 16 + hl)));
  if (16 + hl + zl !== buffer.byteLength) throw new Error("buildings product has the wrong length");
  const body = new Uint8Array(await new Response(new Blob([bytes.subarray(16 + hl)]).stream().pipeThrough(new DecompressionStream("deflate"))).arrayBuffer());
  if (body.length !== header.rect_bytes + header.polygon_bytes) throw new Error("buildings product: body has the wrong length");
  const b = new DataView(body.buffer, body.byteOffset, body.byteLength);
  const { south, west, north, east } = header.bounds, Q = header.q, [mLat, mLon] = header.metres_per_degree;
  const rects = [];
  let at = 0;
  for (let k = 0; k < header.rects; k++, at += 16) {
    const flags = body[at + 10];
    rects.push({ lat: south + b.getUint16(at, true) / Q * (north - south), lon: west + b.getUint16(at + 2, true) / Q * (east - west),
      length: b.getUint16(at + 4, true) * 0.1, width: b.getUint16(at + 6, true) * 0.1, angle: b.getUint16(at + 8, true) / 65536 * 2 * Math.PI,
      roof: ROOF[flags & 3], klass: (flags >> 2) & 3, derived: !!(flags & 16), eave: body[at + 11] * 0.2, ridge: body[at + 12] * 0.2,
      colour: [body[at + 13], body[at + 14], body[at + 15]] });
  }
  if (at !== header.rect_bytes) throw new Error("buildings product: rectangles do not fill their section");
  const polygons = [];
  for (let k = 0; k < header.polygons; k++) {
    const lat0 = south + b.getUint16(at, true) / Q * (north - south), lon0 = west + b.getUint16(at + 2, true) / Q * (east - west);
    const n = body[at + 4], flags = body[at + 5], eave = body[at + 6] * 0.2, colour = [body[at + 7], body[at + 8], body[at + 9]];
    at += 10;
    const ring = [[lat0, lon0]];
    for (let v = 1; v < n; v++, at += 4) ring.push([lat0 + b.getInt16(at, true) * 0.25 / mLat, lon0 + b.getInt16(at + 2, true) * 0.25 / mLon]);
    polygons.push({ ring, klass: (flags >> 2) & 3, derived: !!(flags & 16), eave, colour });
  }
  if (at !== body.length) throw new Error("buildings product: records do not fill it");
  return { header, rects, polygons };
}

/**
 * A roof's albedo from the photograph's colour inside the footprint. The photo is summer: where a crown overhangs the
 * roof its colour is foliage, which no roof is. Green-dominated colours (green over 1.06 times red and blue) are
 * replaced by a seeded asphalt-shingle grey or brown (DERIVED, CHOSEN inside Oke 1987's 0.08-0.18 for roofs). Pure.
 */
export function roofAlbedo(rgb, scale, seed) {
  const [r, g, b] = rgb;
  if (g > 1.06 * r && g > 1.06 * b) {
    const shingles = [[0.09, 0.09, 0.09], [0.13, 0.12, 0.11], [0.11, 0.08, 0.06], [0.16, 0.15, 0.14], [0.07, 0.07, 0.08]];
    return shingles[((seed * 2654435761) >>> 0) % shingles.length];
  }
  return photoAlbedo(rgb, scale);
}


// ---- The drawn ground, as a worker gets it ------------------------------------------------------------------------

/**
 * What a worker needs to place things on the drawn ground (`ground`: the tile as the scene draws it, surroundings.js
 * drawnTile; `world`: the loaded world, for its tile's bytes): its grid, and its heights as drawn (lowered under
 * water) or, when nothing was lowered, the tile's own bytes.
 */
export function groundArgs(ground, world, anchor, detail) {
  const { rows, cols, south, west, step } = ground;
  return { anchor, detail, grid: { rows, cols, south, west, step }, heights: ground.heights ?? null, tileBytes: ground.heights ? null : world.tileBytes };
}
/** The frame and `place(lat, lon)` (scene [x, y, z] on the drawn ground) from `groundArgs`. */
function groundFrom({ anchor, detail, grid, heights, tileBytes }) {
  const tile = heights ? { ...grid, height: (i, j) => heights[i * grid.cols + j] } : parseTile(tileBytes);
  return { frame: localFrame(anchor.lat, anchor.lon, anchor.elevation), place: placeOn(localFrame(anchor.lat, anchor.lon, anchor.elevation), tile, meshWindow(tile, detail)) };
}

/** Scene [x, y, z] of (lat, lon) on the drawn mesh's surface: bilinear between its nodes, as the fine mesh draws inside its window. */
export function placeOn(frame, tile, win) {
  return (lat, lon) => {
    const i = (lat - tile.south) / tile.step, j = (lon - tile.west) / tile.step;
    const i0 = Math.floor(i), j0 = Math.floor(j), ti = i - i0, tj = j - j0;
    const h = (a, b) => meshHeight(tile, win, Math.min(Math.max(a, 0), tile.rows - 1), Math.min(Math.max(b, 0), tile.cols - 1));
    const y = (h(i0, j0) * (1 - tj) + h(i0, j0 + 1) * tj) * (1 - ti) + (h(i0 + 1, j0) * (1 - tj) + h(i0 + 1, j0 + 1) * tj) * ti;
    return gl3(frame.toNed(lat, lon, y));
  };
}

// ---- The lidar window: trees and buildings -------------------------------------------------------------------------

/**
 * The lidar product's trees and buildings (`parsed`: surroundings.js parseObjects), placed on the drawn ground. Trees:
 * their instance bytes (`INST` bytes each, gfx/forest.js layout) ordered by 1 km cell and 125 m sub-cell, the cells,
 * each tree's form (`forms`: [{ species, mesh: { radius } }], gfx/trees.js) counted, the photo tint's mean per kind;
 * buildings: one mesh. `cover`: the land-cover grid or null; `scale`: the photo's albedo scale.
 */
export function lidarGeometry({ parsed, place, forms, INST, cover, scale }) {
  const { trees, buildings, header } = parsed;
  // Trees: placed on the drawn ground, given a form, ordered by cell and sub-cell.
  const pos = new Float64Array(trees.count * 3);
  for (let k = 0; k < trees.count; k++) pos.set(place(trees.lat[k], trees.lon[k]), 3 * k);
  const { order, cells } = forestIndex(trees.count, (k) => [pos[3 * k], pos[3 * k + 1], pos[3 * k + 2]]);
  // The photo's crown colour as a tint about the mean of its kind (evergreen or not): foliage only, in the shader.
  const mean = [[0, 0, 0, 0], [0, 0, 0, 0]];
  const lin = new Float32Array(trees.count * 3);
  for (let k = 0; k < trees.count; k++) {
    const c = photoAlbedo([trees.colour[3 * k], trees.colour[3 * k + 1], trees.colour[3 * k + 2]], 1);
    lin.set(c, 3 * k);
    const m = mean[trees.evergreen[k]]; m[0] += c[0]; m[1] += c[1]; m[2] += c[2]; m[3]++;
  }
  const inst = new ArrayBuffer(trees.count * INST), f32 = new Float32Array(inst), u8 = new Uint8Array(inst);
  const formCount = new Array(forms.length).fill(0);
  order.forEach((k, s) => {
    const H = trees.height[k], R = trees.radius[k], ev = trees.evergreen[k];
    const hash = ((k * 2654435761) >>> 0) / 4294967296;
    const nlcd = cover ? (coverAt(cover, trees.lat[k], trees.lon[k])?.code ?? 0) : 0;
    const form = assignForm(H, R, ev, nlcd, hash, forms);
    formCount[form]++;
    const [S] = formScale(forms[form], H, R);
    f32.set([pos[3 * k], pos[3 * k + 1], pos[3 * k + 2], H, S, form, ((k * 40503) % 65536) / 65536, 0], s * (INST / 4));
    const m = mean[ev];
    for (let c = 0; c < 3; c++) u8[s * INST + 32 + c] = Math.round(Math.min(2, Math.max(0, lin[3 * k + c] / (m[c] / Math.max(m[3], 1)))) * 127.5);
    u8[s * INST + 35] = 0;
  });
  // Cells' height (for culling): the mean base height.
  for (const c of cells) { let y = 0; for (let s = c.start; s < c.start + c.count; s++) y += f32[s * (INST / 4) + 1]; c.y = y / Math.max(c.count, 1); }
  return { header, inst, cells, count: trees.count, forms: formCount, mean, heights: Float32Array.from(trees.height), radii: Float32Array.from(trees.radius),
    buildings: buildings.length, mesh: buildingMesh(buildings, place, scale) };
}
/** `lidarGeometry` from the product's bytes and `groundArgs`, as a worker gets them (gfx/jobkinds.js). */
export function lidarGeometryFrom({ bytes, ground, ...rest }) {
  return lidarGeometry({ ...rest, parsed: parseObjects(bytes), place: groundFrom(ground).place });
}

// ---- The tile-wide buildings ---------------------------------------------------------------------------------------

/**
 * The tile-wide buildings (`parsed`: parseBuildings) on the drawn ground: the rectangles' instance bytes (48 each,
 * sorted by 1 km cell) and cells, the polygons' mesh (40-byte vertices, 32-bit indices), and their stats.
 */
export function wideBuildingsGeometry({ frame, place, parsed, scale }) {
  // Instances: scene centre, base, angle (scene: x east, z south; the bake's angle is from east, counter-clockwise
  // seen from above, which in scene x-z turns towards -z).
  const R = parsed.rects;
  const INST = 48;
  const keyed = R.map((r, k) => {
    const [x, , z] = gl3(frame.toNed(r.lat, r.lon, 0));
    return { r, k, x, z, key: (Math.floor(z / BUILDING_CELL) + 512) * 1024 + Math.floor(x / BUILDING_CELL) + 512 };
  }).sort((a, b) => a.key - b.key || a.k - b.k);
  const buf = new ArrayBuffer(R.length * INST), f32 = new Float32Array(buf), u8 = new Uint8Array(buf);
  const cells = [];
  const mLat = 110950, mLon = 111320 * Math.cos(41.07 * Math.PI / 180);
  keyed.forEach(({ r, x, z, key }, s) => {
    // The drawn ground under the four corners: the walls start 0.3 m below the lowest.
    const ca = Math.cos(r.angle), sa = Math.sin(r.angle);
    let lo = Infinity, hi = -Infinity;
    for (const [du, dv] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      const e = (du * r.length / 2) * ca - (dv * r.width / 2) * sa, nn = (du * r.length / 2) * sa + (dv * r.width / 2) * ca;
      const y = place(r.lat + nn / mLat, r.lon + e / mLon)[1];
      lo = Math.min(lo, y); hi = Math.max(hi, y);
    }
    const centre = place(r.lat, r.lon)[1], base = lo - 0.3;
    const rise = centre - base;
    const over = r.klass === 0 ? 3.5 : 1;   // decimetres
    f32.set([x, base, z, r.angle, r.length, r.width, r.eave + rise, Math.max(r.ridge, r.eave) + rise], s * 12);
    f32[s * 12 + 10] = hi - base;                    // the highest corner's ground over the base: the skirt's height
    u8.set([["flat", "gable", "hip", "shed"].indexOf(r.roof), r.klass, (s * 37) % 251, over], s * INST + 32);
    const c = roofAlbedo(r.colour, scale, s).map((v) => Math.round(Math.min(1, v) * 255));
    u8.set([...c, r.derived ? 255 : 0], s * INST + 36);
    if (!cells.length || cells.at(-1).key !== key) cells.push({ key, start: s, count: 0, x0: ((key % 1024) - 512) * BUILDING_CELL, z0: (Math.floor(key / 1024) - 512) * BUILDING_CELL, y: base });
    cells.at(-1).count++;
  });
  // Polygons: walls and a flat roof, one mesh.
  // Vertex (40 bytes): position f32 x 3, normal i8 x 4, facade f32 x 2, info u8 x 4, colour u8 x 3 and face kind u8, size f32 x 2.
  const pv = [], pi = [];
  const vert = (p, n, fx, fy, info, col, kind, size) => { pv.push([p, n, fx, fy, info, col, kind, size]); return pv.length - 1; };
  parsed.polygons.forEach((poly, k) => {
    const g = poly.ring.map(([la, lo]) => place(la, lo));
    const base = Math.min(...g.map((p) => p[1])) - 0.3, top = place(...poly.ring[0])[1] + poly.eave;
    let area = 0;
    for (let i = 0; i < g.length; i++) { const p = g[i], q = g[(i + 1) % g.length]; area += p[0] * q[2] - q[0] * p[2]; }
    const ring = area < 0 ? g : [...g].reverse();
    const col = photoAlbedo(poly.colour, scale).map((v) => Math.min(1, v));
    const info = [0, poly.klass, (k * 53) % 251, 1];
    for (let i = 0; i < ring.length; i++) {
      const p = ring[i], q = ring[(i + 1) % ring.length], len = Math.hypot(q[0] - p[0], q[2] - p[2]);
      if (len < 0.05) continue;
      const n = [(q[2] - p[2]) / len, 0, -(q[0] - p[0]) / len];
      const a = vert([p[0], base, p[2]], n, 0, 0, info, col, 0, [len, top - base]), b = vert([q[0], base, q[2]], n, len, 0, info, col, 0, [len, top - base]);
      const c = vert([q[0], top, q[2]], n, len, top - base, info, col, 0, [len, top - base]), d = vert([p[0], top, p[2]], n, 0, top - base, info, col, 0, [len, top - base]);
      pi.push(a, b, c, a, c, d);
    }
    const t = triangulate([ring.map((p) => [p[0], p[2]])]);
    const first = pv.length;
    for (const p of ring) vert([p[0], top, p[2]], [0, 1, 0], 0, 0, info, col, 3, [1, 1]);
    for (let i = 0; i < t.triangles.length; i += 3) pi.push(first + t.triangles[i], first + t.triangles[i + 1], first + t.triangles[i + 2]);
  });
  const packed = new ArrayBuffer(pv.length * 40), dv = new DataView(packed);
  pv.forEach(([p, n, fx, fy, info, col, kind, size], k) => {
    const o = k * 40;
    dv.setFloat32(o, p[0], true); dv.setFloat32(o + 4, p[1], true); dv.setFloat32(o + 8, p[2], true);
    for (let i = 0; i < 3; i++) dv.setInt8(o + 12 + i, Math.round(n[i] * 127));
    dv.setFloat32(o + 16, fx, true); dv.setFloat32(o + 20, fy, true);
    for (let i = 0; i < 4; i++) dv.setUint8(o + 24 + i, info[i]);
    for (let i = 0; i < 3; i++) dv.setUint8(o + 28 + i, Math.round(col[i] * 255));
    dv.setUint8(o + 31, kind);
    dv.setFloat32(o + 32, size[0], true); dv.setFloat32(o + 36, size[1], true);
  });
  const stats = { rects: R.length, polygons: parsed.polygons.length, polygonVertices: pv.length, polygonBytes: pv.length * 40 + pi.length * 4, instanceBytes: buf.byteLength,
    roofs: R.reduce((m, r) => ((m[r.roof] = (m[r.roof] ?? 0) + 1), m), {}), derived: R.filter((r) => r.derived).length };
  return { instances: u8, cells: cells.map(({ start, count, x0, z0, y }) => ({ start, count, x0, z0, y })), polyVertices: new Uint8Array(packed), polyIndices: new Uint32Array(pi), indexCount: pi.length, stats };
}
/** `wideBuildingsGeometry` from the product's bytes and `groundArgs`, as a worker gets them (gfx/jobkinds.js). */
export async function wideBuildingsGeometryFrom({ bytes, ground, ...rest }) {
  const { frame, place } = groundFrom(ground);
  return wideBuildingsGeometry({ ...rest, frame, place, parsed: await parseBuildings(bytes) });
}

// ---- The tile-wide canopy ------------------------------------------------------------------------------------------

/**
 * Parse a SIMCAN1 product (bake/wide.py): { header, height, packed, closed } per 15 m cell, row 0 south (canopyCell
 * decodes). `closed` (format 2, bake/treemask.py; null before it) is a u16 per cell whose bit (si * 4 + sj) is set where
 * the cell's sub-cell (a quarter of its side: si northward, sj eastward) is water, pavement or a building: no tree there.
 */
export async function parseCanopy(buffer) {
  const bytes = new Uint8Array(buffer), dv = new DataView(buffer);
  if (new TextDecoder().decode(bytes.subarray(0, 8)) !== "SIMCAN1\0") throw new Error("not a canopy product");
  const hl = dv.getUint32(8, true), zl = dv.getUint32(12, true);
  const header = JSON.parse(new TextDecoder().decode(bytes.subarray(16, 16 + hl)));
  if (16 + hl + zl !== buffer.byteLength) throw new Error("canopy product has the wrong length");
  const body = new Uint8Array(await new Response(new Blob([bytes.subarray(16 + hl)]).stream().pipeThrough(new DecompressionStream("deflate"))).arrayBuffer());
  const n = header.rows * header.cols;
  if (body.length !== 2 * n && body.length !== 4 * n) throw new Error("canopy product: body has the wrong length");
  // Little-endian in the file as in every host WebGL runs on: one copy (aligned), no loop over 2.6 million cells.
  const closed = body.length === 4 * n ? new Uint16Array(body.slice(2 * n, 4 * n).buffer) : null;
  return { header, height: body.subarray(0, n), packed: body.subarray(n, 2 * n), closed };
}

/** The share of a canopy cell that is open to trees (1 without the bake's sub-cell mask). */
export const openShare = (canopy, k) => {
  let c = canopy.closed ? canopy.closed[k] : 0, n = 0;
  for (; c; c &= c - 1) n++;
  return 1 - n / 16;
};

/** The far canopy shell's nodes (gfx/canopy.js). */
export const SHELL_STEP = 75;      // m between nodes (CHOSEN: the far forest seen from the pattern needs no finer)
/**
 * The shell's nodes from the canopy grid: per node [height to raise by (m), cover, evergreen share, open canopy share],
 * row 0 south, `rows` x `cols` at SHELL_STEP. Cover and height are means over the cells within half a step and a
 * cell more (as before the mask), each cell weighted by its open share; the open canopy share is over the cells within half
 * a step exactly (the node's own ground, cells in part by the part). Pure; tested.
 */
export function shellNodes(canopy) {
  const h = canopy.header, { south, west, north, east } = h.bounds;
  const mLat = h.cell_m / h.dlat, mLon = h.cell_m / h.dlon;
  const rows = Math.floor((north - south) * mLat / SHELL_STEP) + 1, cols = Math.floor((east - west) * mLon / SHELL_STEP) + 1;
  const half = SHELL_STEP / h.cell_m / 2, r = Math.round(half);
  // A node stands on a cell's corner: cell a covers [a, a + 1) cells from it, and this much of it is within half a step.
  const within = (a) => Math.max(0, Math.min(a + 1, half) - Math.max(a, -half));
  const evCal = h.cover_calibration?.evergreen_by_share_level;
  const nodes = new Float32Array(rows * cols * 4);
  for (let i = 0; i < rows; i++) for (let j = 0; j < cols; j++) {
    const lat = south + i * SHELL_STEP / mLat, lon = west + j * SHELL_STEP / mLon;
    const ci = Math.round((lat - south) / h.dlat), cj = Math.round((lon - west) / h.dlon);
    let hs = 0, cs = 0, ev = 0, n = 0, open = 0, no = 0;
    for (let a = -r; a <= r; a++) for (let b = -r; b <= r; b++) {
      const ii = ci + a, jj = cj + b;
      if (ii < 0 || jj < 0 || ii >= h.rows || jj >= h.cols) continue;
      const k = ii * h.cols + jj, o = openShare(canopy, k), c = ((canopy.packed[k] >> 2) & 7) / 7 * o, share = ((canopy.packed[k] & 3) + 0.5) * 0.08;
      hs += canopy.height[k] * c; cs += c; ev += (evCal?.[canopy.packed[k] & 3] ?? Math.min(1, Math.max(0, (0.2 - share) / 0.15))) * c; n++;
      const w = within(a) * within(b);
      no += w; if (c > 0 && canopy.height[k] > 0) open += o * w;
    }
    const cov = n ? cs / n : 0, height = cs > 0 ? hs / cs : 0;
    // Tapered where the cover thins: full height from 50 % cover.
    nodes.set([height * Math.min(1, cov / 0.5) * 0.92, cov, cs > 0 ? ev / cs : 0, no ? open / no : 0], (i * cols + j) * 4);
  }
  return { rows, cols, nodes, lat: (i) => south + i * SHELL_STEP / mLat, lon: (j) => west + j * SHELL_STEP / mLon };
}

export const EDGE = 0.5;                  // the surface ends where this share of the node spacing about a point is open canopy

/**
 * The far canopy shell's mesh (gfx/canopy.js) from the canopy grid (parseCanopy) on the drawn ground `place(lat, lon)`
 * -> scene [x, y, z]: { pos (x, y, z, cover, evergreen, open share per node), idx, stats }.
 */
export function canopyShellGeometry(canopy, place) {
  const { rows, cols, nodes, lat, lon } = shellNodes(canopy);
  const pos = new Float32Array(rows * cols * 6), cover = new Float32Array(rows * cols), open = new Float32Array(rows * cols);
  for (let i = 0; i < rows; i++) for (let j = 0; j < cols; j++) {
    const k = i * cols + j, p = place(lat(i), lon(j));
    pos.set([p[0], p[1] + nodes[4 * k], p[2], nodes[4 * k + 1], nodes[4 * k + 2], nodes[4 * k + 3]], k * 6);
    cover[k] = nodes[4 * k + 1]; open[k] = nodes[4 * k + 3];
  }
  const idx = [];
  for (let i = 0; i + 1 < rows; i++) for (let j = 0; j + 1 < cols; j++) {
    const a = i * cols + j, b = a + 1, c = a + cols, d = c + 1;
    if (Math.max(cover[a], cover[b], cover[c], cover[d]) < 0.25) continue;
    if (Math.max(open[a], open[b], open[c], open[d]) < EDGE - 0.05) continue;      // every fragment of it would be discarded
    idx.push(a, b, c, b, d, c);
  }
  const stats = { vertices: rows * cols, triangles: idx.length / 3, bytes: pos.byteLength + idx.length * 4, step: SHELL_STEP };
  return { pos, idx: new Uint32Array(idx), stats };
}
/** The canopy grid and its shell's mesh from the product's bytes and `groundArgs`, as a worker gets them (gfx/jobkinds.js). */
export async function canopyFrom({ bytes, ground }) {
  const grid = await parseCanopy(bytes);
  return { grid, shell: canopyShellGeometry(grid, groundFrom(ground).place) };
}
