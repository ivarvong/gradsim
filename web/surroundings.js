// The world around the airport as the host sees it: water, roads and land cover baked by bake/surroundings.py,
// and the pure geometry the scene layers build from them. Nothing here touches WebGL.
//
// Sources, cited where each number is used:
//   [NHD]   USGS National Hydrography Dataset, feature types (FTYPE) from the NHD Feature Catalog.
//   [TIGER] US Census Bureau TIGER/Line Shapefiles technical documentation, MAF/TIGER Feature Class Codes (MTFCC).
//   [NLCD]  MRLC, NLCD Land Cover Class Legend and Description (Annual NLCD Collection 1 Science Product User Guide).
// Values not taken from these are marked CHOSEN (picked inside a published range) or CALIBRATED (set by eye).

// ---- The bake products -------------------------------------------------------------------------------

const text = (bytes) => new TextDecoder().decode(bytes);

/**
 * A SIMVEC1 file: a JSON header naming features and where each part starts in one u16 (x, y) array
 * quantised to the tile's extent. Returns { kind, bounds, features, coords } or throws.
 */
export function parseVectors(buffer) {
  const bytes = new Uint8Array(buffer), dv = new DataView(buffer);
  if (text(bytes.subarray(0, 8)) !== "SIMVEC1\0") throw new Error("not a vector product");
  const headerBytes = dv.getUint32(8, true), points = dv.getUint32(12, true);
  if (buffer.byteLength !== 16 + headerBytes + points * 4) throw new Error("vector product has the wrong length");
  const header = JSON.parse(text(bytes.subarray(16, 16 + headerBytes)));
  const coords = new Uint16Array(buffer.slice(16 + headerBytes));
  for (const f of header.features) for (const [start, n] of f.parts) {
    if (start + n > points || n < 2) throw new Error("vector product part out of range");
  }
  const { south, west, north, east } = header.bounds, q = header.q;
  return {
    kind: header.kind, bounds: header.bounds, q, features: header.features, coords,
    /** Latitude and longitude of point `k` of the shared array. */
    latLon: (k) => [south + coords[2 * k + 1] / q * (north - south), west + coords[2 * k] / q * (east - west)],
    /** Point `k` as fractional terrain-grid (row, column) for a tile with these bounds and `step` degrees. */
    grid: (k, step) => [(coords[2 * k + 1] / q * (north - south)) / step, (coords[2 * k] / q * (east - west)) / step],
  };
}

/** A SIMGRID1 file: u8 per terrain node, row 0 south, zlib-compressed. Returns { rows, cols, south, west, step, values }. */
export async function parseGrid(buffer) {
  const bytes = new Uint8Array(buffer), dv = new DataView(buffer);
  if (text(bytes.subarray(0, 8)) !== "SIMGRID1") throw new Error("not a grid product");
  const rows = dv.getUint32(8, true), cols = dv.getUint32(12, true);
  const south = dv.getFloat64(16, true), west = dv.getFloat64(24, true), step = dv.getFloat64(32, true);
  const n = dv.getUint32(40, true);
  if (buffer.byteLength !== 44 + n) throw new Error("grid product has the wrong length");
  const stream = new Blob([bytes.subarray(44)]).stream().pipeThrough(new DecompressionStream("deflate"));
  const values = new Uint8Array(await new Response(stream).arrayBuffer());
  if (values.length !== rows * cols) throw new Error("grid product does not hold rows x cols values");
  return { rows, cols, south, west, step, values };
}

/**
 * A SIMOBJ1 file (bake/lidar.py): trees and buildings measured by lidar. Returns { header, trees, buildings }:
 * trees as parallel typed arrays (lat, lon, height m, crown radius m, sRGB colour bytes, evergreen 0/1), buildings
 * as [{ ring: [[lat, lon], ...], height, eave, gable, colour }]. Throws on anything malformed.
 */
export function parseObjects(buffer) {
  const bytes = new Uint8Array(buffer), dv = new DataView(buffer);
  if (text(bytes.subarray(0, 8)) !== "SIMOBJ1\0") throw new Error("not an objects product");
  const hl = dv.getUint32(8, true), header = JSON.parse(text(bytes.subarray(12, 12 + hl)));
  const { south, west, north, east } = header.bounds, Q = header.q;
  const [mLat, mLon] = header.metres_per_degree;
  let at = 12 + hl;
  if (header.tree_bytes !== header.trees * 10 || at + header.tree_bytes + header.building_bytes !== buffer.byteLength) throw new Error("objects product has the wrong length");
  const n = header.trees;
  const trees = { count: n, lat: new Float64Array(n), lon: new Float64Array(n), height: new Float32Array(n), radius: new Float32Array(n), colour: new Uint8Array(3 * n), evergreen: new Uint8Array(n) };
  for (let k = 0; k < n; k++, at += 10) {
    trees.lat[k] = south + dv.getUint16(at, true) / Q * (north - south);
    trees.lon[k] = west + dv.getUint16(at + 2, true) / Q * (east - west);
    trees.height[k] = bytes[at + 4] * 0.25; trees.radius[k] = bytes[at + 5] * 0.1;
    trees.colour.set(bytes.subarray(at + 6, at + 9), 3 * k); trees.evergreen[k] = bytes[at + 9] & 1;
  }
  const buildings = [];
  for (let k = 0; k < header.buildings; k++) {
    const lat0 = south + dv.getUint16(at, true) / Q * (north - south), lon0 = west + dv.getUint16(at + 2, true) / Q * (east - west);
    const count = bytes[at + 4], gable = bytes[at + 5] === 1;
    const height = dv.getUint16(at + 6, true) * 0.05, eave = dv.getUint16(at + 8, true) * 0.05;
    const colour = [bytes[at + 10], bytes[at + 11], bytes[at + 12]];
    at += 14;
    const ring = [[lat0, lon0]];
    for (let v = 1; v < count; v++, at += 4) ring.push([lat0 + dv.getInt16(at, true) * 0.25 / mLat, lon0 + dv.getInt16(at + 2, true) * 0.25 / mLon]);
    buildings.push({ ring, height, eave, gable, colour });
  }
  if (at !== buffer.byteLength) throw new Error("objects product: records do not fill the file");
  return { header, trees, buildings };
}

/** Parse whichever of the products the manifest lists. `products` maps kind to ArrayBuffer. */
export async function parseSurroundings(products) {
  return {
    water: products.water ? parseVectors(products.water) : null,
    roads: products.roads ? parseVectors(products.roads) : null,
    cover: products.landcover ? await parseGrid(products.landcover) : null,
    objects: products.objects ? parseObjects(products.objects) : null,
  };
}

// ---- Land cover -------------------------------------------------------------------------------------------

/**
 * The 16 NLCD classes of the conterminous US [NLCD], in a fixed order: a class's index here is what the
 * terrain shader reads. `albedo` is a display colour seen from the air in leaf-on season (CALIBRATED);
 * `impervious` is the middle of the class's published impervious-surface range [NLCD] for the developed
 * classes (21: under 20 %, 22: 20-49 %, 23: 50-79 %, 24: 80-100 %), zero otherwise.
 */
export const NLCD = [
  { code: 11, name: "Open Water", albedo: [0.10, 0.17, 0.21], impervious: 0 },
  { code: 12, name: "Perennial Ice/Snow", albedo: [0.85, 0.87, 0.90], impervious: 0 },
  { code: 21, name: "Developed, Open Space", albedo: [0.36, 0.45, 0.27], impervious: 0.10 },
  { code: 22, name: "Developed, Low Intensity", albedo: [0.42, 0.44, 0.36], impervious: 0.35 },
  { code: 23, name: "Developed, Medium Intensity", albedo: [0.50, 0.49, 0.46], impervious: 0.65 },
  { code: 24, name: "Developed, High Intensity", albedo: [0.58, 0.57, 0.55], impervious: 0.90 },
  { code: 31, name: "Barren Land", albedo: [0.58, 0.55, 0.48], impervious: 0 },
  { code: 41, name: "Deciduous Forest", albedo: [0.20, 0.30, 0.15], impervious: 0 },
  { code: 42, name: "Evergreen Forest", albedo: [0.13, 0.22, 0.13], impervious: 0 },
  { code: 43, name: "Mixed Forest", albedo: [0.17, 0.26, 0.14], impervious: 0 },
  { code: 52, name: "Shrub/Scrub", albedo: [0.34, 0.38, 0.24], impervious: 0 },
  { code: 71, name: "Grassland/Herbaceous", albedo: [0.44, 0.50, 0.30], impervious: 0 },
  { code: 81, name: "Pasture/Hay", albedo: [0.45, 0.53, 0.29], impervious: 0 },
  { code: 82, name: "Cultivated Crops", albedo: [0.50, 0.47, 0.32], impervious: 0 },
  { code: 90, name: "Woody Wetlands", albedo: [0.19, 0.26, 0.16], impervious: 0 },
  { code: 95, name: "Emergent Herbaceous Wetlands", albedo: [0.33, 0.39, 0.25], impervious: 0 },
];
const INDEX = new Map(NLCD.map((c, i) => [c.code, i]));

/** NLCD code -> index into NLCD, or 255 for a value outside the legend (no data). */
export const classIndex = (code) => INDEX.get(code) ?? 255;

/** The class (an NLCD entry) at the terrain node nearest to (lat, lon), or null outside the grid. */
export function coverAt(cover, lat, lon) {
  const i = Math.round((lat - cover.south) / cover.step), j = Math.round((lon - cover.west) / cover.step);
  if (i < 0 || j < 0 || i >= cover.rows || j >= cover.cols) return null;
  return NLCD[classIndex(cover.values[i * cover.cols + j])] ?? null;
}

/**
 * The terrain shader's land-cover texture, one RGBA texel per node (row 0 south): the class's display albedo in
 * RGB and its impervious fraction in A, so one filtered read blends four nodes' colours and their night glow.
 * A value outside the legend would be black; the bake refuses any.
 */
export function coverTexels(cover) {
  const out = new Uint8Array(cover.values.length * 4);
  for (let k = 0; k < cover.values.length; k++) {
    const c = NLCD[classIndex(cover.values[k])];
    if (!c) continue;
    for (let q = 0; q < 3; q++) out[4 * k + q] = Math.round(c.albedo[q] * 255);
    out[4 * k + 3] = Math.round(c.impervious * 255);
  }
  return out;
}

/**
 * What each class is made of, as the terrain shader's materials see it: fractions of deciduous canopy, evergreen
 * canopy, impervious surface and wet ground; the rest is grass and other low vegetation. Impervious fractions are
 * the classes' published ranges' middles [NLCD], as above. Canopy fractions are CHOSEN from the class definitions
 * [NLCD] (forest classes: trees over 20 % of total cover, deciduous or evergreen over 75 % of the trees, mixed
 * neither) and, for developed land, for a wooded suburb: NLCD's separate tree canopy product is not baked.
 */
export const COMPOSITION = {
  11: [0, 0, 0, 1], 12: [0, 0, 0, 0], 21: [0.40, 0.06, 0.10, 0], 22: [0.35, 0.06, 0.35, 0], 23: [0.18, 0.03, 0.65, 0],
  24: [0.04, 0.01, 0.90, 0], 31: [0, 0, 0.15, 0], 41: [0.85, 0.05, 0, 0], 42: [0.05, 0.85, 0, 0], 43: [0.45, 0.40, 0, 0],
  52: [0.30, 0.05, 0, 0], 71: [0, 0, 0, 0], 81: [0, 0, 0, 0], 82: [0, 0, 0, 0], 90: [0.60, 0.10, 0, 0.30], 95: [0.02, 0, 0, 0.55],
};

/** The terrain shader's material texture: one RGBA texel per node (deciduous, evergreen, impervious, wet), row 0 south. */
export function coverComposition(cover) {
  const out = new Uint8Array(cover.values.length * 4);
  for (let k = 0; k < cover.values.length; k++) {
    const c = COMPOSITION[cover.values[k]];
    if (!c) continue;
    for (let q = 0; q < 4; q++) out[4 * k + q] = Math.round(c[q] * 255);
  }
  return out;
}

// ---- Night ---------------------------------------------------------------------------------------------------

/**
 * How far street and building lights are on, 0 to 1, for the Sun's altitude in degrees: off above -5,
 * fully on below -7, centred on the end of civil twilight at -6 (Astronomical Almanac, Sun 6 degrees below
 * the horizon). Real photocells switch earlier; the ramp is CHOSEN so lights show when the sky is dark enough.
 */
export function cityLights(sunAltitude) {
  const t = Math.min(1, Math.max(0, (-5 - sunAltitude) / 2));
  return t * t * (3 - 2 * t);
}

// ---- Draping on the terrain mesh as drawn ---------------------------------------------------------------

/**
 * The terrain layer's two meshes: every 4th node over the whole tile, and every node in a window around
 * `detail` (about 7 km square). Shared by terrain.js and anything that has to lie exactly on what it draws.
 */
export function meshWindow(tile, detail) {
  const COARSE = 4, HALF = 120;
  const snap = (x) => Math.round(x / COARSE) * COARSE;
  const ci = snap((detail.lat - tile.south) / tile.step), cj = snap((detail.lon - tile.west) / tile.step);
  return {
    coarse: COARSE,
    i0: Math.max(0, ci - HALF), i1: Math.min(tile.rows - 1, ci + HALF),
    j0: Math.max(0, cj - HALF), j1: Math.min(tile.cols - 1, cj + HALF),
  };
}

/** Whether grid position (i, j) is drawn by the fine mesh (its edge included). */
export const inWindow = (win, i, j) => i >= win.i0 && i <= win.i1 && j >= win.j0 && j <= win.j1;
const onWindowEdge = (win, i, j) => inWindow(win, i, j) && (i === win.i0 || i === win.i1 || j === win.j0 || j === win.j1);

/**
 * Height of the terrain surface as drawn at fractional grid position (i rows north, j columns east):
 * the fine mesh inside the window, the coarse one outside, each cell split along the diagonal from its
 * (row, col + 1) corner to its (row + 1, col) corner as terrain.js triangulates it.
 */
export function meshHeight(tile, win, i, j, fine = inWindow(win, i, j)) {
  const inside = fine;
  const s = inside ? 1 : win.coarse, oi = inside ? win.i0 : 0, oj = inside ? win.j0 : 0;
  const nI = inside ? win.i1 - win.i0 : Math.floor((tile.rows - 1) / s), nJ = inside ? win.j1 - win.j0 : Math.floor((tile.cols - 1) / s);
  const ri = Math.min(Math.max((i - oi) / s, 0), nI), rj = Math.min(Math.max((j - oj) / s, 0), nJ);
  const r = Math.min(Math.floor(ri), nI - 1), c = Math.min(Math.floor(rj), nJ - 1);
  const v = ri - r, u = rj - c;
  const h = (rr, cc) => tile.height(oi + rr * s, oj + cc * s);
  return u + v <= 1 ? h(r, c) + u * (h(r, c + 1) - h(r, c)) + v * (h(r + 1, c) - h(r, c))
    : h(r + 1, c + 1) + (1 - u) * (h(r + 1, c) - h(r + 1, c + 1)) + (1 - v) * (h(r, c + 1) - h(r + 1, c + 1));
}

/**
 * Cut a polyline in grid coordinates ([i, j] points) wherever it crosses an edge of the drawn mesh, so that
 * straight pieces between the returned points lie in one mesh triangle each and follow the surface exactly.
 * Returns [i, j] points, the originals included.
 */
export function splitAlongMesh(points, win) {
  const out = [points[0]];
  for (let k = 1; k < points.length; k++) {
    const [i0, j0] = points[k - 1], [i1, j1] = points[k];
    const ts = [];
    // Mesh edges: rows, columns and anti-diagonals (i + j constant) of the fine grid; outside the window,
    // only those of the coarse grid (multiples of the coarse stride).
    for (const [a, b] of [[i0, i1], [j0, j1], [i0 + j0, i1 + j1]]) {
      if (a === b) continue;
      const lo = Math.min(a, b), hi = Math.max(a, b);
      for (let x = Math.floor(lo) + 1; x < hi; x++) ts.push([(x - a) / (b - a), x]);
    }
    ts.sort((p, q) => p[0] - q[0]);
    for (const [t, x] of ts) {
      const i = i0 + (i1 - i0) * t, j = j0 + (j1 - j0) * t;
      if (x % win.coarse === 0 || inWindow(win, i, j)) {
        const last = out[out.length - 1];
        if (Math.abs(last[0] - i) > 1e-9 || Math.abs(last[1] - j) > 1e-9) out.push([i, j]);
      }
    }
    out.push(points[k]);
  }
  return out;
}

// ---- Water on the drawn terrain --------------------------------------------------------------------------

/**
 * Which terrain nodes lie in water: a Uint16Array per node holding 1 + the index of the water feature that covers
 * it, or 0. Scanline fill of each feature's rings (even-odd, so islands stay land) at node latitudes.
 */
export function waterMask(tile, water) {
  const mask = new Uint16Array(tile.rows * tile.cols);
  if (!water) return mask;
  water.features.forEach((f, index) => {
    const rings = f.parts.map(([start, n]) => Array.from({ length: n }, (_, k) => water.grid(start + k, tile.step)));
    let lo = Infinity, hi = -Infinity;
    for (const r of rings) for (const [i] of r) { lo = Math.min(lo, i); hi = Math.max(hi, i); }
    for (let i = Math.max(0, Math.ceil(lo)); i <= Math.min(tile.rows - 1, Math.floor(hi)); i++) {
      const xs = [];
      for (const r of rings) for (let k = 0, m = r.length - 1; k < r.length; m = k++) {
        const [ia, ja] = r[m], [ib, jb] = r[k];
        if ((ia > i) !== (ib > i)) xs.push(ja + (i - ia) * (jb - ja) / (ib - ia));
      }
      xs.sort((a, b) => a - b);
      for (let q = 0; q + 1 < xs.length; q += 2) {
        for (let j = Math.max(0, Math.ceil(xs[q])); j <= Math.min(tile.cols - 1, Math.floor(xs[q + 1])); j++) mask[i * tile.cols + j] = index + 1;
      }
    }
  });
  return mask;
}

/**
 * The tile as the scene draws it: nodes under water sit `WATER_DEPTH` below the water's level. A 3DEP DEM is
 * hydro-flattened, so its nodes in a lake are at the water's level already, and those near the shore are
 * averaged with the bank above it: without this, a coarse terrain triangle that straddles the shore pokes up
 * through the water in a staircase. Lowered, the shoreline drawn is the NHD polygon's. Physics never sees this.
 */
export const WATER_DEPTH = 4;                // m, CHOSEN: deep enough that shore triangles cross the water's level outside the polygon
/**
 * With `win` (meshWindow), dry nodes on the bank are lowered too, to `BANK_DROP` below the level of water within
 * one node (inside the fine mesh's window) or one coarse cell (outside it, where the mesh has 4-node cells): a
 * bank node at the hydro-flattened level otherwise raises the whole shore triangle to the water's level and it
 * hides the water in a staircase along the shore. The strip this lowers outside the NHD polygon is flagged in
 * `bank` so the terrain draws it as wet ground.
 */
export const BANK_DROP = 0.5;               // m, CHOSEN
export function drawnTile(tile, water, win = null) {
  if (!water) return tile;
  const mask = waterMask(tile, water), heights = new Float32Array(tile.rows * tile.cols), bank = new Uint8Array(tile.rows * tile.cols);
  for (let i = 0, k = 0; i < tile.rows; i++) for (let j = 0; j < tile.cols; j++, k++) {
    const h = tile.height(i, j);
    heights[k] = mask[k] ? Math.min(h, water.features[mask[k] - 1].height - WATER_DEPTH) : h;
  }
  if (win) {
    const level = new Float32Array(tile.rows * tile.cols).fill(Infinity);
    for (let i = 0, k = 0; i < tile.rows; i++) for (let j = 0; j < tile.cols; j++, k++) {
      if (!mask[k]) continue;
      const lv = water.features[mask[k] - 1].height, r = inWindow(win, i, j) ? 1 : win.coarse;
      for (let a = Math.max(0, i - r); a <= Math.min(tile.rows - 1, i + r); a++) for (let b = Math.max(0, j - r); b <= Math.min(tile.cols - 1, j + r); b++) {
        const q = a * tile.cols + b;
        if (!mask[q] && (r === 1 || !inWindow(win, a, b) || inWindow(win, i, j)) && lv < level[q]) level[q] = lv;
      }
    }
    for (let k = 0; k < level.length; k++) if (level[k] !== Infinity && heights[k] > level[k] - BANK_DROP) { heights[k] = level[k] - BANK_DROP; bank[k] = 1; }
  }
  return { ...tile, height: (i, j) => heights[i * tile.cols + j], heights, waterMask: mask, bank };
}

// ---- Roads -------------------------------------------------------------------------------------------------

/**
 * How each road class is drawn. Widths are for one TIGER line, which for a divided highway is one
 * carriageway: S1100 primary roads ("limited-access highways", [TIGER]) as three 3.7 m lanes plus a 3 m
 * shoulder (FHWA lane width for Interstates; CHOSEN lane count), S1200 secondary roads as two lanes.
 * `fade` is the distance band in metres over which the class fades out, so far roads do not shimmer (CALIBRATED).
 */
export const ROAD_CLASSES = {
  S1100: { index: 0, width: 14.0, colour: [0.34, 0.34, 0.35], fade: [16000, 24000] },
  S1200: { index: 1, width: 8.5, colour: [0.30, 0.30, 0.31], fade: [7000, 13000] },
};

/**
 * Road centrelines cut along the drawn mesh, in grid coordinates with heights: [{ mtfcc, name, points: [[i, j, h]] }].
 * `step` is the tile's post spacing in degrees.
 */
export function roadLines(roads, tile, win) {
  const out = [];
  for (const f of roads.features) {
    if (!ROAD_CLASSES[f.mtfcc]) continue;
    for (const [start, n] of f.parts) {
      const pts = [];
      for (let k = start; k < start + n; k++) pts.push(roads.grid(k, tile.step));
      // Where the line crosses the fine mesh's edge, the two meshes differ (the fine one has a skirt): the point
      // is kept twice, once on each, so every piece lies on the mesh it is drawn over.
      const cut = [];
      const split = splitAlongMesh(pts, win);
      split.forEach(([i, j], k) => {
        if (!onWindowEdge(win, i, j)) { cut.push([i, j, meshHeight(tile, win, i, j)]); return; }
        const coarse = [i, j, meshHeight(tile, win, i, j, false)], fine = [i, j, meshHeight(tile, win, i, j, true)];
        const prev = split[k - 1], next = split[k + 1];
        const fromInside = prev ? inWindow(win, prev[0], prev[1]) && !onWindowEdge(win, prev[0], prev[1]) : !next || !inWindow(win, next[0], next[1]);
        cut.push(...(fromInside ? [fine, coarse] : [coarse, fine]));
      });
      out.push({ mtfcc: f.mtfcc, name: f.name, points: cut });
    }
  }
  return out;
}

/** Points every `spacing` metres along a polyline given in metres as [x, y, ...rest]; returns [x, y, along]. */
export function alongLine(points, spacing, offset = spacing / 2) {
  const out = [];
  let next = offset, run = 0;
  for (let k = 1; k < points.length; k++) {
    const [x0, y0] = points[k - 1], [x1, y1] = points[k];
    const len = Math.hypot(x1 - x0, y1 - y0);
    while (next <= run + len) {
      const t = len > 0 ? (next - run) / len : 0;
      out.push([x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, next]);
      next += spacing;
    }
    run += len;
  }
  return out;
}

// ---- Night lights -------------------------------------------------------------------------------------------

/** A deterministic hash of two integers to [0, 1). */
export function hash2(a, b) {
  let h = Math.imul(a | 0, 0x27d4eb2d) ^ Math.imul(b | 0, 0x165667b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/**
 * Where lights are at night, as illustration: no public inventory of luminaires exists for these roads or towns.
 * - Along roads: one light every `ROAD_LIGHT_SPACING` metres (CHOSEN, about twice the 45-60 m pole spacing
 *   typical of lit highways, to stay sparse), on S1200 roads and on S1100 roads that are not parkways:
 *   the Westchester and Connecticut parkways (Hutchinson River, Merritt, Saw Mill, Sprain Brook, Taconic,
 *   Bronx River) are, by design, largely unlit.
 * - Developed land: each terrain node of a developed class holds a light with probability
 *   `DEVELOPED_LIGHTS_PER_IMPERVIOUS` times the class's impervious fraction (CALIBRATED), jittered inside its cell.
 * Returns [{ i, j, kind: "road" | "town", warm: 0..1 }] in grid coordinates.
 */
export const ROAD_LIGHT_SPACING = { S1100: 110, S1200: 140 };
export const DEVELOPED_LIGHTS_PER_IMPERVIOUS = 0.16;
export const isParkway = (name) => /\bPkwy\b|Parkway/i.test(name ?? "");

export function nightLights(lines, cover, metresPerRow, metresPerCol) {
  const out = [];
  for (const line of lines) {
    const spacing = ROAD_LIGHT_SPACING[line.mtfcc];
    if (!spacing || (line.mtfcc === "S1100" && isParkway(line.name))) continue;
    const metres = line.points.map(([i, j]) => [j * metresPerCol, i * metresPerRow]);
    for (const [x, y, along] of alongLine(metres, spacing)) {
      out.push({ i: y / metresPerRow, j: x / metresPerCol, kind: "road", warm: line.mtfcc === "S1100" ? 0.15 : hash2(Math.round(along), out.length) < 0.5 ? 0.9 : 0.25 });
    }
  }
  if (cover) {
    for (let i = 0; i < cover.rows; i++) for (let j = 0; j < cover.cols; j++) {
      const c = NLCD[classIndex(cover.values[i * cover.cols + j])];
      if (!c?.impervious) continue;
      if (hash2(i, j) < DEVELOPED_LIGHTS_PER_IMPERVIOUS * c.impervious) {
        out.push({ i: i + hash2(j, i) - 0.5, j: j + hash2(i + 7, j + 3) - 0.5, kind: "town", warm: hash2(j + 11, i) });
      }
    }
  }
  return out;
}

// ---- Things at human scale (illustrative) ---------------------------------------------------------------------

