// The hero prototype's world frame W, shared by every data module and the renderer.
// W is an AFFINE map of (lat, lon, ellipsoidal height): x = east metres, y = height above the WGS-84 ellipsoid (m),
// z = -north metres, about the HPN airport reference point. Right-handed, y up; the same axes as web/render.js gl3.
// It is deliberately flat: the renderer applies earth curvature itself (y -= d^2 / 2R about the camera) to everything,
// so no data module bakes curvature or meridian convergence in. Error of the flat map over the 28 km region: < 25 m at
// the far corners in x, identical for every dataset, so nothing misregisters.
export const LAT0 = 41.06695305, LON0 = -73.70756611;
const A = 6378137.0, F = 1 / 298.257223563, E2 = F * (2 - F), RAD = Math.PI / 180;
const sl = Math.sin(LAT0 * RAD), cl = Math.cos(LAT0 * RAD), w = Math.sqrt(1 - E2 * sl * sl);
/** Metres per degree of latitude and of longitude at the origin. */
export const M_NORTH = A * (1 - E2) / (w * w * w) * RAD, M_EAST = A / w * cl * RAD;
export const EARTH_R = 6371000;
/**
 * A world frame about any origin (README.md "World interface"): the same affine map as the constants in this file,
 * as an object. Modules take the frame from the world they are handed (`ctx.frame`) and never import LAT0 / LON0:
 * the origin moves when the region changes. `FRAME_HPN` is the frame the constants above describe.
 */
export function makeFrame(lat0, lon0) {
  const s = Math.sin(lat0 * RAD), c = Math.cos(lat0 * RAD), q = Math.sqrt(1 - E2 * s * s);
  const mNorth = A * (1 - E2) / (q * q * q) * RAD, mEast = A / q * c * RAD;
  return { lat0, lon0, mNorth, mEast, earthR: EARTH_R,
    toW: (lat, lon, h = 0) => [(lon - lon0) * mEast, h, -(lat - lat0) * mNorth],
    toGeo: (x, z) => [lat0 - z / mNorth, lon0 + x / mEast] };
}
export const FRAME_HPN = makeFrame(LAT0, LON0);
/** (lat, lon in degrees, h metres above the ellipsoid) -> [x, y, z] in W. */
export const toW = (lat, lon, h = 0) => [(lon - LON0) * M_EAST, h, -(lat - LAT0) * M_NORTH];
/** W x, z -> [lat, lon]. */
export const toGeo = (x, z) => [LAT0 - z / M_NORTH, LON0 + x / M_EAST];
