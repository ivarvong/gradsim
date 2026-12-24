// The world around the airport as the host sees it: water, roads and land cover baked by bake/surroundings.py,
// and the pure geometry the scene layers build from them. Nothing here touches the GPU.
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

// ---- Night ---------------------------------------------------------------------------------------------------

// ---- Draping on the terrain mesh as drawn ---------------------------------------------------------------

/** Whether grid position (i, j) is drawn by the fine mesh (its edge included). */
export const inWindow = (win, i, j) => i >= win.i0 && i <= win.i1 && j >= win.j0 && j <= win.j1;
const onWindowEdge = (win, i, j) => inWindow(win, i, j) && (i === win.i0 || i === win.i1 || j === win.j0 || j === win.j1);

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

// ---- Night lights -------------------------------------------------------------------------------------------

// ---- Things at human scale (illustrative) ---------------------------------------------------------------------

