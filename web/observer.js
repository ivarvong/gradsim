// The observer: an eye at a place, looking along a bearing, under a sky computed for that exact place and time.
// Pure functions (no DOM, no graphics), tested in node by test/observer.test.mjs. Physics never sees any of this.
//
// Sources:
//   [B82]  G. G. Bennett (1982), "The calculation of astronomical refraction in marine navigation", Journal of Navigation
//          35: R = cot(a + 7.31 / (a + 4.4)) arcminutes for apparent altitude a in degrees. Normalised here, as the
//          vendored @ephem/core and the ephem API do (their `conventions.refraction`), to 34' at the horizon at 10 C and
//          1010 hPa, scaled by (P / 1010) (283 / (273 + T)); valid down to a = sqrt(7.31) - 4.4 = -1.6963 degrees,
//          below the horizon an extrapolation. The same function as web/vendor/ephem-core.js `refraction`.
//   [Y06]  A. T. Young (2006), "Understanding astronomical refraction", The Observatory 126: the horizon's dip from a
//          height h with terrestrial refraction: dip = sqrt(2 h (1 - k) / R), k the ratio of the Earth's radius to the
//          ray's radius of curvature; k = 0.13 is the conventional value (the ephem API's `terrestrialRefractionK`).
//   [IAU09] B. A. Archinal et al. (2011), "Report of the IAU Working Group on Cartographic Coordinates and Rotational
//          Elements: 2009", Celestial Mechanics and Dynamical Astronomy 109, Table 2 (the Moon): the north pole's ICRF
//          right ascension and declination and the prime meridian's angle W, with their periodic terms E1 to E13.
//          Their mean-Earth/polar-axis frame is the one lunar maps (Clementine, LRO) are drawn in.
//   [M98]  J. Meeus, Astronomical Algorithms, 2nd ed. (1998), ch. 53: the optical librations l, b and the position
//          angle of the Moon's axis P, geocentric, from the Moon's apparent ecliptic coordinates; used as an independent
//          check of the IAU orientation (test/observer.test.mjs, Meeus's example 53.a).
import { equatorialToScene, julianDay } from "./gfx/stars.js";

const RAD = Math.PI / 180;
/** A place in the sky (degrees) as a unit vector: east, up, south. */
export const direction = (b) => [Math.cos(b.altitude * RAD) * Math.sin(b.azimuth * RAD), Math.sin(b.altitude * RAD), -Math.cos(b.altitude * RAD) * Math.cos(b.azimuth * RAD)];
export const EARTH_RADIUS = 6371000;
export const REFRACTION = { T: 10, P: 1010, floor: Math.sqrt(7.31) - 4.4 };
/** Terrestrial refraction coefficient [Y06], as the ephem API's sea horizon. */
export const TERRESTRIAL_K = 0.13;

const cotB = (a) => 1 / Math.tan((a + 7.31 / (a + 4.4)) * RAD);
const COT0 = cotB(0);
/** Refraction in degrees at apparent altitude `a` (degrees) [B82], normalised to 34' at 0 degrees, 10 C, 1010 hPa. */
export function refraction(a, T = REFRACTION.T, P = REFRACTION.P) {
  if (a > 89.9 || a < REFRACTION.floor) return 0;
  return 34 / 60 * (P / 1010) * (283 / (273 + T)) * (cotB(a) / COT0);
}
/** Apparent altitude (degrees) of a true (vacuum) altitude `h`: the fixed point a = h + R(a). Null below the model's floor. */
export function apparentAltitude(h, T, P) {
  if (h < REFRACTION.floor - refraction(REFRACTION.floor, T, P)) return null;
  let a = Math.max(h, REFRACTION.floor);
  for (let i = 0; i < 100; i++) {
    const next = h + refraction(a, T, P);
    if (Math.abs(next - a) < 1e-10) return next;
    a = next;
  }
  return a;
}
/** True altitude of an apparent one (degrees). */
export const trueAltitude = (a, T, P) => a - refraction(a, T, P);

/** The sea horizon's dip (degrees) from `heightMsl` metres above the sea [Y06]. */
export function seaDip(heightMsl, k = TERRESTRIAL_K) {
  return Math.sqrt(2 * Math.max(heightMsl, 0) * (1 - k) / EARTH_RADIUS) / RAD;
}
/** Distance (m) to the sea horizon along the ray, with the same refraction [Y06]. */
export const seaHorizonDistance = (heightMsl, k = TERRESTRIAL_K) => Math.sqrt(2 * Math.max(heightMsl, 0) * EARTH_RADIUS / (1 - k));

/**
 * A disc of true angular radius `radius` (degrees) whose centre is at true altitude `h`, seen through the refraction:
 * its apparent centre (the refracted true centre), its upper and lower limbs (each limb refracted by its own altitude,
 * so the disc is squashed: differential refraction) and its apparent vertical semi-axis. Degrees.
 */
export function refractedDisc(h, radius, T, P) {
  // Below the model's floor (-1.7 degrees, always under the sea horizon from any height here) a limb is left unrefracted.
  const up = apparentAltitude(h + radius, T, P) ?? (h + radius), lo = apparentAltitude(h - radius, T, P), c = apparentAltitude(h, T, P);
  const lower = lo ?? (h - radius);
  return { centre: c ?? h, upper: up, lower, semiVertical: (up - lower) / 2, squash: 2 * radius - (up - lower) };
}

// ---- The Moon's orientation [IAU09] ---------------------------------------------------------------------------

/** The Moon's north pole (ICRF right ascension, declination) and prime meridian W, degrees, at TDB Julian day `jd` [IAU09]. */
export function moonRotation(jd) {
  const d = jd - 2451545.0, T = d / 36525;
  const E = [0, 125.045 - 0.0529921 * d, 250.089 - 0.1059842 * d, 260.008 + 13.0120009 * d, 176.625 + 13.3407154 * d,
    357.529 + 0.9856003 * d, 311.589 + 26.4057084 * d, 134.963 + 13.0649930 * d, 276.617 + 0.3287146 * d,
    34.226 + 1.7484877 * d, 15.134 - 0.1589763 * d, 119.743 + 0.0036096 * d, 239.961 + 0.1643573 * d, 25.053 + 12.9590088 * d].map((x) => x * RAD);
  const s = Math.sin, c = Math.cos;
  const ra = 269.9949 + 0.0031 * T - 3.8787 * s(E[1]) - 0.1204 * s(E[2]) + 0.0700 * s(E[3]) - 0.0172 * s(E[4]) + 0.0072 * s(E[6])
    - 0.0052 * s(E[10]) + 0.0043 * s(E[13]);
  const dec = 66.5392 + 0.0130 * T + 1.5419 * c(E[1]) + 0.0239 * c(E[2]) - 0.0278 * c(E[3]) + 0.0068 * c(E[4]) - 0.0029 * c(E[6])
    + 0.0009 * c(E[7]) + 0.0008 * c(E[10]) - 0.0009 * c(E[13]);
  const W = 38.3213 + 13.17635815 * d - 1.4e-12 * d * d + 3.5610 * s(E[1]) + 0.1208 * s(E[2]) - 0.0642 * s(E[3]) + 0.0158 * s(E[4])
    + 0.0252 * s(E[5]) - 0.0066 * s(E[6]) - 0.0047 * s(E[7]) - 0.0046 * s(E[8]) + 0.0028 * s(E[9]) + 0.0052 * s(E[10])
    + 0.0040 * s(E[11]) + 0.0019 * s(E[12]) - 0.0044 * s(E[13]);
  return { ra, dec, W: ((W % 360) + 360) % 360 };
}

/** The Moon's body axes (x to 0 E on its equator, y to 90 E, z to its north pole) as ICRF unit vectors [IAU09]. */
export function moonAxesIcrf(jd) {
  const { ra, dec, W } = moonRotation(jd);
  const a = ra * RAD, d = dec * RAD, w = W * RAD;
  const z = [Math.cos(d) * Math.cos(a), Math.cos(d) * Math.sin(a), Math.sin(d)];
  // The node of the body's equator on the ICRF equator, at right ascension ra + 90: W is counted from it.
  const q = [-Math.sin(a), Math.cos(a), 0];
  const zq = [z[1] * q[2] - z[2] * q[1], z[2] * q[0] - z[0] * q[2], z[0] * q[1] - z[1] * q[0]];
  const x = [0, 1, 2].map((i) => Math.cos(w) * q[i] + Math.sin(w) * zq[i]);
  const y = [z[1] * x[2] - z[2] * x[1], z[2] * x[0] - z[0] * x[2], z[0] * x[1] - z[1] * x[0]];
  return { x, y, z };
}

const apply3 = (m, v) => [0, 1, 2].map((i) => m[i] * v[0] + m[3 + i] * v[1] + m[6 + i] * v[2]);

/**
 * The Moon as the observer sees it: `toMoon` the unit vector to its centre in scene axes (x east, y up, z south),
 * at UTC `date` for an observer at `lat`, `lon`. Returns the body axes in scene axes (column-major 3 x 3, for the
 * sky shader: a surface normal n in scene axes has selenographic coordinates (dot(n, x), dot(n, y), dot(n, z))), the
 * libration (selenographic longitude and latitude of the point under the observer, degrees) and the position angle of
 * the Moon's north pole from the observer's vertical, measured from the top of the disc towards the left (east of the
 * vertical when facing the Moon, counter-clockwise as seen), degrees.
 */
export function moonOrientation(date, lat, lon, toMoon) {
  // Light time to the Moon (about 1.2 s) changes W by under 0.0002 degrees: left out. UT is used for TDB (69 s: 0.01 degrees of W).
  const jd = julianDay(date), M = equatorialToScene(jd, lat, lon), ax = moonAxesIcrf(jd + 69.2 / 86400);
  const x = apply3(M, ax.x), y = apply3(M, ax.y), z = apply3(M, ax.z);
  const o = toMoon.map((v) => -v);                                  // from the Moon's centre to the observer
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const libLon = Math.atan2(dot(o, y), dot(o, x)) / RAD, libLat = Math.asin(Math.max(-1, Math.min(1, dot(o, z)))) / RAD;
  // The sky plane at the Moon: "up" towards the zenith, "left" = up x toMoon ... as seen facing the Moon.
  const up0 = [0, 1, 0], m = toMoon;
  const upS = up0.map((v, i) => v - m[i] * dot(up0, m)); const ul = Math.hypot(...upS); const up = upS.map((v) => v / ul);
  const left = [up[1] * m[2] - up[2] * m[1], up[2] * m[0] - up[0] * m[2], up[0] * m[1] - up[1] * m[0]];   // up x m: to the viewer's left
  const pole = z.map((v, i) => v - m[i] * dot(z, m));
  const axisAngle = Math.atan2(dot(pole, left), dot(pole, up)) / RAD;
  return { matrix: new Float32Array([...x, ...y, ...z]), libration: { lon: libLon, lat: libLat }, axisFromVertical: axisAngle };
}

/**
 * Meeus's geocentric optical libration and axis position angle [M98] ch. 53 (eq. 53.1 and 53.2, with the physical
 * librations left out: they are under 0.04 degrees). `lambda`, `beta`: the Moon's apparent geocentric ecliptic longitude
 * and latitude; `dPsi` nutation in longitude; `eps` the true obliquity; `alpha` the apparent right ascension; degrees;
 * `jde` the Julian ephemeris day. Returns { l, b, P } in degrees.
 */
export function meeusLibration(jde, lambda, beta, dPsi, eps, alpha) {
  const T = (jde - 2451545) / 36525;
  const F = (93.2720950 + 483202.0175233 * T - 0.0036539 * T * T) * RAD;
  const Om = (125.0445479 - 1934.1362891 * T + 0.0020754 * T * T) * RAD;
  const I = 1.54242 * RAD;
  const W = (lambda - dPsi) * RAD - Om, b0 = beta * RAD;
  const A = Math.atan2(Math.sin(W) * Math.cos(b0) * Math.cos(I) - Math.sin(b0) * Math.sin(I), Math.cos(W) * Math.cos(b0));
  let l = (A - F) / RAD; l = ((l + 180) % 360 + 360) % 360 - 180;
  const b = Math.asin(-Math.sin(W) * Math.cos(b0) * Math.sin(I) - Math.sin(b0) * Math.cos(I)) / RAD;
  // Position angle of the axis (eq. 53.2 with rho = sigma = 0).
  const V = Om + (dPsi * RAD);
  const X = Math.sin(I) * Math.sin(V), Y = Math.sin(I) * Math.cos(V) * Math.cos(eps * RAD) - Math.cos(I) * Math.sin(eps * RAD);
  const omega = Math.atan2(X, Y);
  const P = Math.asin(Math.hypot(X, Y) * Math.cos(alpha * RAD - omega) / Math.cos(b * RAD)) / RAD;
  return { l, b, P };
}

// ---- Clock, view, presets -----------------------------------------------------------------------------------------

/** Time-lapse rates the clock offers (sim seconds per real second); negative runs backwards. */
export const RATES = [-600, -60, -10, -1, 0, 1, 10, 60, 600];

/**
 * The observer's clock: an instant that advances at `rate` from a real-time anchor. `live` follows the system clock.
 * `now(realMs)` gives the sim's UTC milliseconds. Pure: the caller passes real time.
 */
export function createClock({ utcMs, rate = 1, live = false, from = -Infinity, to = Infinity }, realMs) {
  const clamp = (ms) => Math.min(to, Math.max(from, ms));
  let anchorUtc = clamp(utcMs), anchorReal = realMs, r = rate, isLive = live && utcMs >= from && utcMs <= to;
  const now = (real) => clamp(isLive ? real : anchorUtc + (real - anchorReal) * r);
  return {
    now,
    rate: () => (isLive ? 1 : r),
    live: () => isLive,
    /** The span the clock can represent, milliseconds (the ephemeris, when the page passes one). */
    span: () => ({ from, to }),
    setRate(next, real) { anchorUtc = now(real); anchorReal = real; r = next; isLive = false; },
    set(utc, real) { anchorUtc = clamp(utc); anchorReal = real; isLive = false; },
    /** Follow the system clock. False when that instant is outside the span: the clock stays at the nearest endpoint. */
    goLive(real) {
      if (real < from || real > to) { anchorUtc = clamp(real); anchorReal = real; r = 0; isLive = false; return false; }
      isLive = true; anchorUtc = real; anchorReal = real; r = 1; return true;
    },
  };
}

/**
 * The camera of an eye looking along `bearing` (degrees true) and `elevation` (degrees up), in the scene's
 * north-east-down frame whose origin is the scene anchor; `eyeNed` the eye's position in it. Writes { eye, fwd, right,
 * down } (render.js's camera) into `out`. The scene's axes are those of the anchor's tangent plane, so an eye far from
 * the anchor would see "level" tilted; observer mode anchors the scene at the eye.
 */
export function observerCamera(eyeNed, bearing, elevation, out) {
  const b = bearing * RAD, e = elevation * RAD;
  const fwd = [Math.cos(e) * Math.cos(b), Math.cos(e) * Math.sin(b), -Math.sin(e)];
  const right = [-Math.sin(b), Math.cos(b), 0];
  const down = [fwd[1] * right[2] - fwd[2] * right[1], fwd[2] * right[0] - fwd[0] * right[2], fwd[0] * right[1] - fwd[1] * right[0]];
  out.eye.set(eyeNed); out.fwd.set(fwd); out.right.set(right); out.down.set(down);
  return out;
}

/** Focal length in CSS pixels for a vertical field of view `fov` degrees over `height` pixels. */
export const focalFor = (fovDeg, height) => height / 2 / Math.tan(fovDeg * RAD / 2);
/** Field-of-view limits (degrees, the frame's vertical field): wide to telephoto (the Moon's 0.5 degrees fill a quarter). */
export const FOV = { min: 1.5, max: 100 };

/**
 * A view from a URL's search parameters (all optional): place (region id), preset (preset id), lat, lon, h, ref
 * (ellipsoid | msl), bearing, el, fov, t (ISO UTC), rate, live (1). A preset fills what the URL does not say.
 */
export function viewFromParams(params, presets, homeOf = () => null) {
  const get = (k) => (params.get(k) === null || params.get(k) === "" ? null : params.get(k));
  const num = (k) => { const v = get(k); return v === null ? null : Number(v); };
  const preset = get("preset") ? presets.find((p) => p.id === get("preset")) ?? null : null;
  // A link that names a place and no spot in it opens on the place's own eye (regions.json `focus`), where it has a height.
  const home = !preset && ["lat", "lon", "h"].every((k) => get(k) === null) ? homeOf(get("place")) : null;
  const base = preset ?? (home?.height != null ? home : {});
  const t = get("t") ? Date.parse(get("t")) : base.start ? Date.parse(base.start) : null;
  return {
    preset: preset?.id ?? null,
    place: get("place") ?? base.place ?? null,
    lat: num("lat") ?? base.lat ?? null, lon: num("lon") ?? base.lon ?? null,
    height: num("h") ?? base.height ?? null, heightRef: get("ref") ?? base.heightRef ?? "ellipsoid",
    bearing: num("bearing") ?? base.bearing ?? 0, elevation: num("el") ?? base.elevation ?? 0,
    fov: Math.min(FOV.max, Math.max(FOV.min, num("fov") ?? base.fov ?? 60)),
    utcMs: Number.isFinite(t) ? t : null, rate: num("rate") ?? base.rate ?? 1,
    live: get("live") === "1" || (t === null && !preset),
  };
}

/** Format a UTC instant as local time in an IANA zone (the region's), and as UTC. */
export function clockText(utcMs, tz) {
  const d = new Date(utcMs);
  let local = "";
  try { local = d.toLocaleString("en-US", { timeZone: tz, hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false, month: "short", day: "numeric", timeZoneName: "short" }); } catch { local = ""; }
  return { local, utc: d.toISOString().slice(0, 19).replace("T", " ") + "Z" };
}
