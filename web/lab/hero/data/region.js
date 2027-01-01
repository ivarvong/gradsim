// What the renderer draws a region with when its bake has less than Westchester's. Every region has the 1" terrain, the
// NASR airport, the NAIP photograph and a far field; the products below (bake/lidar.py, wide.py, terrain_fine.py,
// airport.py) exist only where lidar and an FAA airport-mapping survey were baked. Each stand-in has the shape the real
// product parses to, so nothing downstream asks which region it is in. Pure: no fetches, no GPU.

/**
 * Tree cover and height by NLCD class: [cover 0..1, height m, ground share]. The cover is the middle of the class's own
 * definition (NLCD 2021 legend: forest > 20 % and "generally greater than 5 m tall"; developed classes by imperviousness);
 * the heights are assumed, there is no lidar here.
 */
const NLCD_TREES = { 21: [0.12, 9], 22: [0.10, 9], 23: [0.05, 8], 41: [0.72, 17], 42: [0.7, 21], 43: [0.72, 19], 90: [0.6, 13] };

/** A fine DEM with nothing in it: 2 x 2 zeros, far outside the region (the terrain then is the 1" tile alone). */
export const noFine = ({ x0, z0, dx, dz }) => ({ rows: 2, cols: 2, residual: new Float32Array(4), perNode: 1, nodes: { i0: 0, j0: 0 }, x0: x0 - 1e6, z0: z0 + 1e6, dx, dz });

/** Half the width of a runway's object free area and how far it runs past the ends (FAA AC 150/5300-13B: 800 ft by 1,000 ft for the larger aircraft): no tree stands there. */
const FREE = 400 * 0.3048, FREE_END = 1000 * 0.3048;

/**
 * The canopy grid from land cover, one cell a terrain node: speckled by a hash so that a class is a wood and not a slab.
 * `runways`: [[a, b], ...], the ends in W, kept clear.
 */
export function canopyFromCover({ rows, cols, x0, z0, dx, dz }, classes, runways = []) {
  const n = rows * cols, height = new Float32Array(n), cover = new Float32Array(n), groundShare = new Uint8Array(n);
  for (let k = 0; k < n; k++) {
    const t = NLCD_TREES[classes?.[k]];
    if (!t) continue;
    let h = Math.imul(k, 374761393) ^ Math.imul(k % cols, 668265263); h = Math.imul(h ^ (h >>> 13), 1274126177); h = ((h ^ (h >>> 16)) >>> 0) / 4294967296;
    // Woods close; a suburb's trees stand in some cells and not in others.
    cover[k] = t[0] >= 0.5 ? Math.min(1, t[0] + (h - 0.5) * 0.3) : h < t[0] * 1.6 ? 0.6 : 0;
    height[k] = cover[k] ? t[1] * (0.8 + 0.4 * h) : 0;
  }
  for (const [a, b] of runways) {
    const L = Math.hypot(b[0] - a[0], b[2] - a[2]), u = [(b[0] - a[0]) / L, (b[2] - a[2]) / L];
    for (let k = 0; k < n; k++) {
      if (!cover[k]) continue;
      const x = x0 + (k % cols) * dx - a[0], z = z0 + Math.floor(k / cols) * dz - a[2], along = x * u[0] + z * u[1];
      if (Math.abs(z * u[0] - x * u[1]) < FREE + Math.abs(dx) && along > -FREE_END && along < L + FREE_END) cover[k] = height[k] = 0;
    }
  }
  return { rows, cols, height, cover, groundShare, row0: "south", calibration: null, x0, z0, dx, dz, assumed: "NLCD class" };
}

/** The land cover of a region that has none baked: one class (52, shrub) everywhere. */
export const oneCover = ({ rows, cols }, value = 52) => ({ rows, cols, values: new Uint8Array(rows * cols).fill(value) });

/** A water product (surroundings.js parseVectors) with no features. */
export const noWater = (bounds, q = 65536) => ({ bounds, q, coords: new Int32Array(0), features: [], parts: [] });

/** An airport model (web/airport.js parseAirport) from NASR's runway ends alone: the runways are the pavement, and the taxiways and aprons stay the photograph's. */
export function airportFromRunways(airport, frame) {
  const pavements = airport.runways.filter((r) => r.ends?.length === 2 && r.width_ft > 0).map((r) => {
    const [a, b] = r.ends.map((e) => frame.toW(e.lat, e.lon)), L = Math.hypot(b[0] - a[0], b[2] - a[2]), w = r.width_ft * 0.3048 / 2;
    const u = [(b[0] - a[0]) / L, (b[2] - a[2]) / L], at = (p, s, c) => frame.toGeo(p[0] + u[0] * s - u[1] * c, p[2] + u[1] * s + u[0] * c);
    return { kind: "runway", name: r.id, rings: [[at(a, 0, -w), at(b, 0, -w), at(b, 0, w), at(a, 0, w), at(a, 0, -w)]] };
  });
  return { id: airport.id, outline: pavements.map((p) => p.rings), pavements, centrelines: [], holds: [], assumed: "NASR runway ends" };
}

/** The bounds of no trees at all (min and max x, y, z), so that "outside the measured trees" is everywhere. */
export const NO_TREES = { count: 0, bounds: [1e9, 0, 1e9, 1e9, 0, 1e9] };

// ---- the square of a region made on the way (data/made.js, which only a worker reads): where it lies
/** Cells along a side: a quarter of a degree, as a baked region. The square is moved in whole blocks of STEP cells, so that the trees' tiles stay whole, once the aircraft is DRIFT of them from its middle. */
export const SIDE = 900, STEP = 16, DRIFT = 11;
/** Arc seconds a degree. */
export const HOUR = 3600;
/** The square about a place: { south, west } in arc seconds, whole blocks. */
export const squareAt = (lat, lon) => { const s = (v) => Math.round((v * HOUR - SIDE / 2) / STEP) * STEP; return { south: s(lat), west: s(lon) }; };
/** Whether the aircraft has gone far enough from the middle for another square. */
export const left = (q, lat, lon) => Math.abs(lat * HOUR - q.south - SIDE / 2) > DRIFT * STEP || Math.abs(lon * HOUR - q.west - SIDE / 2) > DRIFT * STEP;

/** Bilinear over an L x L lattice at (a, b), each 0..1. */
export const latticeAt = (v, L = Math.sqrt(v.length)) => (a, b) => {
  const p = Math.min(Math.max(a, 0), 1) * (L - 1), q = Math.min(Math.max(b, 0), 1) * (L - 1), i = Math.min(p | 0, L - 2), j = Math.min(q | 0, L - 2), y = p - i, x = q - j, k = i * L + j;
  return (v[k] * (1 - x) + v[k + 1] * x) * (1 - y) + (v[k + L] * (1 - x) + v[k + L + 1] * x) * y;
};
