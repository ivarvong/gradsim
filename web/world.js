// The baked world as the host sees it: the manifest, the terrain tile, and WGS84 geodesy.
// The terrain reader mirrors core/src/terrain.rs; the core's copy is the one physics uses.
import { parseSurroundings } from "./surroundings.js";

const A = 6378137.0, F = 1 / 298.257223563, E2 = F * (2 - F), RAD = Math.PI / 180;

/** Earth-centred, Earth-fixed position of a geodetic point (degrees, metres above the ellipsoid). */
export function ecef(lat, lon, h) {
  const sl = Math.sin(lat * RAD), cl = Math.cos(lat * RAD);
  const n = A / Math.sqrt(1 - E2 * sl * sl);
  return [(n + h) * cl * Math.cos(lon * RAD), (n + h) * cl * Math.sin(lon * RAD), (n * (1 - E2) + h) * sl];
}

/** North-east-down to scene coordinates (x east, y up, z south). */
export const gl3 = (ned) => [ned[1], -ned[2], -ned[0]];

/**
 * A local north-east-down frame at a geodetic point: the same frame the core reports
 * `north`, `east` and the eye position in. Returns converters to and from it.
 */
export function localFrame(lat, lon, h) {
  const o = ecef(lat, lon, h);
  const sl = Math.sin(lat * RAD), cl = Math.cos(lat * RAD), so = Math.sin(lon * RAD), co = Math.cos(lon * RAD);
  const N = [-sl * co, -sl * so, cl], E = [-so, co, 0], D = [-cl * co, -cl * so, -sl];
  const w = Math.sqrt(1 - E2 * sl * sl);
  const mNorth = A * (1 - E2) / (w * w * w) * RAD, mEast = A / w * cl * RAD;   // metres per degree
  return {
    lat, lon, h,
    /** Earth-centred origin and north, east, down unit axes, for relating frames to each other. */
    origin: o, axes: [N, E, D],
    toNed(lat2, lon2, h2) {
      const p = ecef(lat2, lon2, h2), d = [p[0] - o[0], p[1] - o[1], p[2] - o[2]];
      return [d[0] * N[0] + d[1] * N[1] + d[2] * N[2], d[0] * E[0] + d[1] * E[1], d[0] * D[0] + d[1] * D[1] + d[2] * D[2]];
    },
    /**
     * Latitude and longitude of the point `north` and `east` metres from the origin at the origin's height.
     * Two corrections on the flat-earth guess bring it to millimetres within tens of kilometres.
     */
    toGeodetic(north, east) {
      let la = lat + north / mNorth, lo = lon + east / mEast;
      for (let k = 0; k < 2; k++) {
        const [n, e] = this.toNed(la, lo, h);
        la += (north - n) / mNorth; lo += (east - e) / (mEast * Math.cos(la * RAD) / cl);
      }
      return [la, lo];
    },
  };
}

/**
 * How frame `a` sits in frame `b`: `rotation` (row-major 3x3) takes north-east-down vectors in `a` to `b`,
 * and `offset` is `a`'s origin in `b`. A point p in `a` is rotation * p + offset in `b`.
 */
export function relate(a, b) {
  const dot = (u, v) => u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
  const rotation = new Float64Array(9), offset = new Float64Array(3);
  const d = [a.origin[0] - b.origin[0], a.origin[1] - b.origin[1], a.origin[2] - b.origin[2]];
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) rotation[i * 3 + j] = dot(b.axes[i], a.axes[j]);
    offset[i] = dot(b.axes[i], d);
  }
  return { rotation, offset };
}

/** Bearing (degrees true) and length (metres) from one geodetic point to another, in the first one's local frame. */
export function bearingAndDistance(lat1, lon1, lat2, lon2) {
  const [n, e] = localFrame(lat1, lon1, 0).toNed(lat2, lon2, 0);
  return { bearing: ((Math.atan2(e, n) / RAD) % 360 + 360) % 360, distance: Math.hypot(n, e) };
}

/**
 * A point on the extended centreline `distance` metres before the landing threshold of a runway end,
 * at the height of the published visual glide path: `tch` metres over the threshold, rising at `angle` degrees.
 * `ground(lat, lon)` gives terrain height above the ellipsoid. Returns a spawn place for the core.
 */
export function finalApproach(runwayEnd, otherEnd, distance, tch, angle, speed, ground) {
  const thr = runwayEnd.displaced_threshold ?? runwayEnd;
  const { bearing } = bearingAndDistance(runwayEnd.lat, runwayEnd.lon, otherEnd.lat, otherEnd.lon);
  const frame = localFrame(thr.lat, thr.lon, 0);
  const b = bearing * RAD;
  const [lat, lon] = frame.toGeodetic(-distance * Math.cos(b), -distance * Math.sin(b));
  const wanted = ground(thr.lat, thr.lon) + tch + distance * Math.tan(angle * RAD);
  return { lat, lon, heading: bearing, spawn: { kind: "airborne", height: wanted - ground(lat, lon), speed } };
}

/** Trial and settled starts, relative to the requested point on final. */
export function approachPlacement({ end, other, metres, tch, angle }, ground) {
  return (back, up, speed) => {
    const p = finalApproach(end, other, metres + back, tch, angle, speed, ground);
    p.spawn.height += up;
    return p;
  };
}

/**
 * A point given along and across the heading of `place` ({ lat, lon, heading in degrees }: where a flight began, which
 * is the core's anchor), as metres past `threshold` ({ lat, lon }) along the runway's `bearing` (degrees) and right of
 * its centreline. The core records a touchdown against its anchor; a flight that began on final has its anchor a mile
 * and more before the runway, and one begun elsewhere has another heading.
 */
export function runwayTerms(place, threshold, bearing) {
  const [n0, e0] = localFrame(place.lat, place.lon, 0).toNed(threshold.lat, threshold.lon, 0);
  const h = place.heading * RAD, b = bearing * RAD;
  const transform = (along, across) => {
    const n = along * Math.cos(h) - across * Math.sin(h) - n0, e = along * Math.sin(h) + across * Math.cos(h) - e0;
    return [n * Math.cos(b) + e * Math.sin(b), -n * Math.sin(b) + e * Math.cos(b)];
  };
  // The touchdown snapshot records lateral speed relative to the spawn
  // heading. On a reciprocal downwind start its positive axis is runway left.
  transform.driftSign = Math.cos(h - b) < 0 ? -1 : 1;
  return transform;
}

/** Parse a .simtile file. Throws on anything that is not one. */
export function parseTile(buffer) {
  const dv = new DataView(buffer), bytes = new Uint8Array(buffer);
  if (new TextDecoder().decode(bytes.subarray(0, 8)) !== "SIMTILE1") throw new Error("not a terrain tile");
  const rows = dv.getUint32(8, true), cols = dv.getUint32(12, true);
  const south = dv.getFloat64(16, true), west = dv.getFloat64(24, true), step = dv.getFloat64(32, true);
  const scale = dv.getFloat64(40, true), offset = dv.getFloat64(48, true);
  const gRows = dv.getUint32(56, true), gCols = dv.getUint32(60, true);
  const geoidAt = 64, heightsAt = geoidAt + gRows * gCols * 4;
  if (buffer.byteLength !== heightsAt + rows * cols * 2 + 8) throw new Error("terrain tile has the wrong length");
  const geoid = new Float32Array(buffer.slice(geoidAt, heightsAt));
  const raw = new Uint16Array(buffer.slice(heightsAt, heightsAt + rows * cols * 2));
  const cell = (pos, n) => { const c = Math.min(Math.max(pos, 0), n - 1), i = Math.min(Math.floor(c), n - 2); return [i, c - i]; };
  const height = (i, j) => raw[i * cols + j] * scale + offset;
  const geoidAtPoint = (lat, lon) => {
    const [gi, ty] = cell((lat - south) / (step * (rows - 1)) * (gRows - 1), gRows);
    const [gj, tx] = cell((lon - west) / (step * (cols - 1)) * (gCols - 1), gCols);
    const g = (r, c) => geoid[r * gCols + c];
    return (g(gi, gj) * (1 - tx) + g(gi, gj + 1) * tx) * (1 - ty) + (g(gi + 1, gj) * (1 - tx) + g(gi + 1, gj + 1) * tx) * ty;
  };
  return {
    rows, cols, south, west, step, height,
    lat: (i) => south + i * step,
    lon: (j) => west + j * step,
    /** Bilinear height above the ellipsoid and geoid height, as the core computes them. */
    ground(lat, lon) {
      const [i, ty] = cell((lat - south) / step, rows), [j, tx] = cell((lon - west) / step, cols);
      const h = (height(i, j) * (1 - tx) + height(i, j + 1) * tx) * (1 - ty) + (height(i + 1, j) * (1 - tx) + height(i + 1, j + 1) * tx) * ty;
      return { height: h, geoid: geoidAtPoint(lat, lon) };
    },
    geoid: geoidAtPoint,
  };
}

async function sha256Hex(buffer) {
  const digest = await globalThis.crypto.subtle.digest("SHA-256", buffer);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** The optional products around the airport (bake/surroundings.py), loaded when the manifest lists them. */
export const SURROUNDINGS = ["water", "roads", "landcover"];

/**
 * Load the manifest, its terrain tile, its ephemeris blocks and whatever surroundings it lists from a directory URL.
 * Binary files arrive as-is, or wrapped in base64 JSON when the manifest says the host cannot serve
 * binary. Either way the bytes must hash to what the manifest recorded at bake time.
 */
export async function loadWorld(base, fetchBytes, fetchJson, onProduct) {
  const manifest = await fetchJson(base + "world.json");
  const load = async (entry) => {
    let buffer;
    if (manifest.transport === "base64-json") {
      const wrapped = await fetchJson(base + entry.file + ".b64.json");
      buffer = Uint8Array.from(atob(wrapped.data), (c) => c.charCodeAt(0)).buffer;
    } else {
      buffer = await fetchBytes(base + entry.file);
    }
    if (globalThis.crypto?.subtle && (await sha256Hex(buffer)) !== entry.sha256) throw new Error(entry.file + " does not match the hash in the world manifest");
    return buffer;
  };
  const extra = SURROUNDINGS.filter((kind) => manifest[kind]);
  const tracked = async (kind, entry) => {
    onProduct?.(kind, "start");
    const buffer = await load(entry);
    onProduct?.(kind, "done");
    return buffer;
  };
  const [tileBytes, ephemerisBytes, ...more] = await Promise.all([tracked("terrain", manifest.terrain), tracked("ephemeris", manifest.ephemeris), ...extra.map((kind) => tracked(kind, manifest[kind]))]);
  const surroundings = await parseSurroundings(Object.fromEntries(extra.map((kind, k) => [kind, more[k]])));
  // The airport's surfaces (bake/airport.py): a small JSON product, served as itself in either transport.
  let airportSurfaces = null;
  if (manifest.airport_surfaces) {
    const raw = await fetchBytes(base + manifest.airport_surfaces.file);
    if (globalThis.crypto?.subtle && (await sha256Hex(raw)) !== manifest.airport_surfaces.sha256) throw new Error(manifest.airport_surfaces.file + " does not match the hash in the world manifest");
    airportSurfaces = JSON.parse(new TextDecoder().decode(raw));
  }
  // Later products (the lidar objects): fetched after the first frame by whoever needs them, verified the same way.
  const later = (kind) => (manifest[kind] ? load(manifest[kind]) : Promise.resolve(null));
  // Any product entry ({ file, sha256 }) by itself: products made of several files (a region's skyline rings).
  return { manifest, tileBytes, ephemerisBytes, tile: parseTile(tileBytes), surroundings, later, laterEntry: load, airportSurfaces, base };
}

/** Find a runway end by airport and runway-end identifiers, e.g. ("HPN", "16"). */
export function runwayEnd(manifest, airportId, endId) {
  const airport = manifest.airports.find((a) => a.id === airportId);
  for (const runway of airport?.runways ?? []) {
    const end = runway.ends.find((e) => e.id === endId);
    if (end) return { airport, runway, end, other: runway.ends.find((e) => e !== end) };
  }
  throw new Error(`no runway ${endId} at ${airportId} in this world`);
}
