// The one tile addressing scheme of the continental world (bake/tiles.py is its twin; test/conus.test.mjs checks the
// two agree): a geographic quadtree on WGS-84 latitude and longitude. Level z has 2^(z+1) x 2^z tiles of 180 / 2^z
// degrees; level 0 is the western and eastern hemispheres. Tile (z, x, y): x eastwards from 180 W, y southwards from
// 90 N. Why geographic, with the distortion at CONUS latitudes, is in bake/tiles.py's header and in the README.
// Pure: no DOM, no WebGL.

export const IMG = 256, GUTTER = 8, CONTENT = IMG - 2 * GUTTER;
export const POSTS = 65;                     // terrain posts per tile side (64 cells); neighbours share edge posts
export const AUX = { size: 128, gutter: 4 }; // night lights and water
export const GRID = 33;                      // mesh vertices per node side (every other post of its own level)

const RAD = Math.PI / 180;
export const size = (z) => 180 / 2 ** z;

/** { south, west, north, east } of tile (z, x, y), degrees. */
export function bounds(z, x, y) {
  const s = size(z), west = -180 + x * s, north = 90 - y * s;
  return { south: north - s, west, north, east: west + s };
}

/** The tile of level z holding (lat, lon). */
export function tileAt(z, lat, lon) {
  const s = size(z);
  return [z, Math.min(2 ** (z + 1) - 1, Math.max(0, Math.floor((lon + 180) / s))), Math.min(2 ** z - 1, Math.max(0, Math.floor((90 - lat) / s)))];
}

export const parent = (z, x, y) => [z - 1, x >> 1, y >> 1];
export const children = (z, x, y) => [[z + 1, 2 * x, 2 * y], [z + 1, 2 * x + 1, 2 * y], [z + 1, 2 * x, 2 * y + 1], [z + 1, 2 * x + 1, 2 * y + 1]];
export const key = (z, x, y) => `${z}/${x}/${y}`;
export const keyOf = (t) => `${t[0]}/${t[1]}/${t[2]}`;

/**
 * Where tile (z, x, y) lies inside its ancestor at level za: { ox, oy, s } with the tile's unit square mapping to
 * [ox, ox + s] x [oy, oy + s] of the ancestor's (x east, y south), s = 2^(za - z).
 */
export function inAncestor(z, x, y, za) {
  const d = z - za, n = 2 ** d;
  return { ox: (x % n) / n, oy: (y % n) / n, s: 1 / n, x: x >> d, y: y >> d };
}

/** Texture coordinates (s, t) of tile-unit (u east, v south) in a guttered image of `img` pixels with `gutter`. */
export function guttered(u, v, img = IMG, gutter = GUTTER) {
  const content = img - 2 * gutter;
  return [(gutter + u * content) / img, (gutter + v * content) / img];
}

/**
 * Distortion of a geographic tile at latitude `lat` (degrees): its east-west size over its north-south size (cos lat
 * on the ellipsoid: the ratio of the radii of curvature), and the area of a tile relative to one at the equator.
 */
export function distortion(lat) {
  const e2 = 0.00669437999014, s = Math.sin(lat * RAD), w = Math.sqrt(1 - e2 * s * s);
  const mNorth = (1 - e2) / (w * w * w), mEast = Math.cos(lat * RAD) / w;
  return { aspect: mEast / mNorth, area: (mEast * mNorth) / (1 - e2) };
}

/** Metres per degree north and east at latitude `lat` (WGS-84). */
export function metresPerDegree(lat) {
  const a = 6378137, e2 = 0.00669437999014, s = Math.sin(lat * RAD), w = Math.sqrt(1 - e2 * s * s);
  return { north: a * (1 - e2) / (w * w * w) * RAD, east: a / w * Math.cos(lat * RAD) * RAD };
}
