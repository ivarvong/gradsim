// Where a point should be on the screen, worked out a second way: angles, not matrices. Nothing here is imported from the code it
// checks (web/camera.js, web/render.js, the renderers' projections); the numbers are typed in from the sources they came from.
//
// A point ahead of an eye has an azimuth (right of the nose) and an elevation (above the aircraft's level). A head turned by a
// yaw and a pitch sees it at the gnomonic projection's place: the tangent-plane formulas of any map projection text (Snyder,
// "Map Projections: A Working Manual", USGS 1395, eq. 5-3, 22-4, 22-5), the flat screen being the tangent plane.
export const D = Math.PI / 180, INCH = 0.0254;
/** An airframe point given in inches (station, right of centre, waterline) from an eye given the same way: metres ahead, right, up. */
export const from = (eye, p) => [(eye[0] - p[0]) * INCH, (p[1] - eye[1]) * INCH, (p[2] - eye[2]) * INCH];
export const angles = ([ahead, right, up]) => ({ az: Math.atan2(right, ahead), el: Math.atan2(up, Math.hypot(ahead, right)), r: Math.hypot(ahead, right, up) });

/** The aircraft's frame as the horizon sees it: a direction (ahead along north, right along east, up) in the aircraft's ahead, right and
 *  up, for a heading, a pitch (nose up) and a bank (right wing down), taken off one at a time. Radians. */
export function intoAircraft([n, e, u], heading, pitch, bank) {
  const ahead = n * Math.cos(heading) + e * Math.sin(heading), right = e * Math.cos(heading) - n * Math.sin(heading);
  const nose = ahead * Math.cos(pitch) + u * Math.sin(pitch), roof = u * Math.cos(pitch) - ahead * Math.sin(pitch);
  return [nose, right * Math.cos(bank) - roof * Math.sin(bank), roof * Math.cos(bank) + right * Math.sin(bank)];
}

/** Pixels from the left and the top for a point at metres [ahead, right, up] of the eye at rest. The head turns about a point `neck` metres
 *  behind the eyes. `screen`: { W, F, cy }: width, focal length and the axis's height, all pixels. Null behind the eye. */
export function pixel(p, { yaw = 0, pitch = 0, neck = 0.09 }, { W, F, cy }) {
  // The eyes swing round the neck: what they see moves the other way.
  const q = [p[0] + neck - neck * Math.cos(pitch) * Math.cos(yaw), p[1] - neck * Math.cos(pitch) * Math.sin(yaw), p[2] - neck * Math.sin(pitch)];
  const { az, el } = angles(q), da = az - yaw;
  const c = Math.sin(pitch) * Math.sin(el) + Math.cos(pitch) * Math.cos(el) * Math.cos(da);
  if (c <= 0) return null;
  return [W / 2 + F * Math.cos(el) * Math.sin(da) / c, cy - F * (Math.cos(pitch) * Math.sin(el) - Math.sin(pitch) * Math.cos(el) * Math.cos(da)) / c];
}

/** Earth-centred metres from latitude, longitude (degrees) and height above WGS 84's ellipsoid, and a vector from one place to another in
 *  north, east and up at the first. */
export function ecef(lat, lon, h) {
  const a = 6378137, f = 1 / 298.257223563, e2 = f * (2 - f), s = Math.sin(lat * D), c = Math.cos(lat * D), N = a / Math.sqrt(1 - e2 * s * s);
  return [(N + h) * c * Math.cos(lon * D), (N + h) * c * Math.sin(lon * D), (N * (1 - e2) + h) * s];
}
export function towards(a, b) {
  const p = ecef(...a), q = ecef(...b), d = q.map((x, i) => x - p[i]), sl = Math.sin(a[0] * D), cl = Math.cos(a[0] * D), so = Math.sin(a[1] * D), co = Math.cos(a[1] * D);
  return [-sl * co * d[0] - sl * so * d[1] + cl * d[2], -so * d[0] + co * d[1], cl * co * d[0] + cl * so * d[1] + sl * d[2]];
}

/** What a graphics card does with a column-major matrix and a point: the pixel on a W x H screen. Null behind the eye. */
export function drawnAt(m, [x, y, z], W, H) {
  const c = (r) => m[r] * x + m[4 + r] * y + m[8 + r] * z + m[12 + r], w = c(3);
  return w > 0 ? [(c(0) / w + 1) / 2 * W, (1 - c(1) / w) / 2 * H] : null;
}
