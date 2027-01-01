// The hero prototype's world frame W, shared by every data module and the renderer.
// W is an AFFINE map of (lat, lon, ellipsoidal height): x = east metres, y = height above the WGS-84 ellipsoid (m),
// z = -north metres, about the reference point of the region's airport (setOrigin; Westchester's until then). Right-handed, y up.
// It is deliberately flat: the renderer applies earth curvature itself (y -= d^2 / 2R about the camera) to everything,
// so no data module bakes curvature or meridian convergence in. Error of the flat map over the 28 km region: < 25 m at
// the far corners in x, identical for every dataset, so nothing misregisters.
export let LAT0 = 41.06695305, LON0 = -73.70756611;
const A = 6378137.0, F = 1 / 298.257223563, E2 = F * (2 - F), RAD = Math.PI / 180;
/** Metres per degree of latitude and of longitude at the origin. */
export let M_NORTH, M_EAST;
/**
 * The Earth's radius as the eye finds it. For the sky page the light's bending is in it: a ray along the ground curves down with the
 * Earth by k = 0.13 of its curvature (observer.js TERRESTRIAL_K, Young 2006), so the ground falls away as on a globe of R / (1 - k),
 * the sea horizon stands where it is seen and a far tower shows as much of itself as it does. Flight leaves k at 0. Read once, when the
 * shaders are written: observer-page.js says it before it asks for the renderer.
 */
export const EARTH_R = 6371000 / (1 - (globalThis.gradsimRefraction ?? 0));
/** Move the origin to `frame` (makeFrame). Once per page, before anything is placed: loadHeroWorld calls it with the
 *  region's airport. These exports are live, so every module sees the new origin; a worker has its own copy, and is
 *  handed what it needs already in W. */
export function setOrigin(frame) { LAT0 = frame.lat0; LON0 = frame.lon0; M_NORTH = frame.mNorth; M_EAST = frame.mEast; return frame; }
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
/**
 * The world's origin goes to (lat0, lon0): `frame`, which the modules share, becomes that place's. What is drawn lies on a flat chart that is true at its
 * origin: two degrees of latitude away a mile east is two per cent too long on it, and a runway points half a degree wrong. Answers how a place in the old
 * W is written in the new one: x' = x * kx + dx, z' = z * kz + dz.
 */
export function moveOrigin(frame, lat0, lon0) {
  const was = { ...frame }; Object.assign(frame, setOrigin(makeFrame(lat0, lon0)));
  const kx = frame.mEast / was.mEast, kz = frame.mNorth / was.mNorth, dx = (was.lon0 - lon0) * frame.mEast, dz = -(was.lat0 - lat0) * frame.mNorth;
  return { kx, kz, dx, dz, x: (v) => v * kx + dx, z: (v) => v * kz + dz, /** A map's place, [x0, z0, 1 / width, 1 / depth]. */ rect: (r) => [r[0] * kx + dx, r[1] * kz + dz, r[2] / kx, r[3] / kz] };
}
export const FRAME_HPN = setOrigin(makeFrame(LAT0, LON0));
/** (lat, lon in degrees, h metres above the ellipsoid) -> [x, y, z] in W. */
export const toW = (lat, lon, h = 0) => [(lon - LON0) * M_EAST, h, -(lat - LAT0) * M_NORTH];
/** W x, z -> [lat, lon]. */
export const toGeo = (x, z) => [LAT0 - z / M_NORTH, LON0 + x / M_EAST];
