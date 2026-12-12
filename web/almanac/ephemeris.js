// JPL DE440 over its whole span (1550-2650), evaluated from raw JPL blocks, and the reductions to apparent places for
// any observer: light-time, the Sun's light deflection, relativistic aberration (annual and diurnal), IAU 2006
// precession with frame bias (Fukushima-Williams angles), DE440's own nutation angles, Earth rotation (ERA and the
// IAU 2006 GMST, equation of the equinoxes with its complementary terms), WGS-84 observer, refraction optional.
//
// Written for gradsim (MIT). Independent of web/vendor/ephem-core.js (which stays the page's Sun and Moon inside the
// baked window): this module reads any block, any body, and any date in DE440, so the almanac, the eclipse catalogue
// and the streamed span (stream.js) share one evaluator.
//
// Sources:
//   [DE440] Park, Folkner, Williams, Boggs (2021), AJ 161:105; the binary layout of linux_p1550p2650.440 (header ipt).
//   [IERS10] IERS Conventions (2010), TN 36: ch. 5 (ERA eq. 5.15, GMST eq. 5.32, complementary terms table 5.2e).
//   [FW06] Fukushima-Williams angles of IAU 2006 precession: Hilton et al. (2006), Celest. Mech. 94, 351; with
//          frame bias, as in IERS TN 36 eq. 5.39-5.40.
//   [ESAA] Explanatory Supplement to the Astronomical Almanac, 3rd ed. (2013), ch. 7: light deflection (7.65) and
//          relativistic aberration (7.40).
//   [WGS84] NIMA TR8350.2: a = 6378137 m, 1/f = 298.257223563, omega = 7.292115e-5 rad/s.
// Polar motion is applied in the measured era (USNO Bulletin A pole, data/eop.js); not modelled, with sizes: the celestial
// pole offsets of IAU 1980 nutation (DE440's) against IAU 2000A (tens of mas); planetary deflection (mas). Planets
// Mars to Pluto are DE440's system barycentres (Jupiter's centre is within 0.07" of it, Saturn's 0.05").

export const DE440 = {
  file: "linux_p1550p2650.440",
  url: "https://ssd.jpl.nasa.gov/ftp/eph/planets/Linux/de440/linux_p1550p2650.440",
  sizeBytes: 102272352,
  sha256: "29915576d0a6555766b99485ac3056ee415e86df4fce282611c31afb329ad062",
  jdStart: 2287184.5, jdEnd: 2688976.5, blockDays: 32, ncoeff: 1018, recBytes: 8144, nBlocks: 12556,
  headerBlocks: 2,
  au: 149597870.7, emrat: 81.30056822149722,
  // [offset (1-based doubles within a record), coefficients per component, sub-intervals]
  ipt: [[3, 14, 4], [171, 10, 2], [231, 13, 2], [309, 11, 1], [342, 8, 1], [366, 7, 1], [387, 6, 1], [405, 6, 1],
    [423, 6, 1], [441, 13, 8], [753, 11, 2], [819, 10, 4], [899, 10, 4]],
};
export const BODY = { mercury: 0, venus: 1, emb: 2, mars: 3, jupiter: 4, saturn: 5, uranus: 6, neptune: 7, pluto: 8, moon: 9, sun: 10, nutation: 11, libration: 12 };
export const PLANETS = ["mercury", "venus", "mars", "jupiter", "saturn", "uranus", "neptune"];

export const C_KM_S = 299792.458;
const C_KM_DAY = C_KM_S * 86400;
export const DEG = Math.PI / 180;
export const ASEC = Math.PI / 648000;
const TAU = 2 * Math.PI;
const J2000 = 2451545.0;
// Schwarzschild radius of the Sun in AU (2 GM_sun / c^2), [ESAA] 7.65.
const SRS = 1.97412574336e-8;
export const WGS84 = { a: 6378.137, f: 1 / 298.257223563, omega: 7.292115e-5 };
const E2 = WGS84.f * (2 - WGS84.f);

/** Index of the DE440 block holding TDB Julian date `jd`. */
export const blockIndex = (jd) => Math.min(DE440.nBlocks - 1, Math.max(0, Math.floor((jd - DE440.jdStart) / DE440.blockDays)));
/** TDB Julian date at which block `i` starts. */
export const blockStart = (i) => DE440.jdStart + i * DE440.blockDays;

// ---------------------------------------------------------------------------------------------- vectors, rotations
export const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const scale = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
export const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const norm = (a) => Math.hypot(a[0], a[1], a[2]);
export const unit = (a) => scale(a, 1 / norm(a));
export const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
/** Row-major 3x3 times vector, and its transpose. */
export const mxv = (m, v) => [m[0] * v[0] + m[1] * v[1] + m[2] * v[2], m[3] * v[0] + m[4] * v[1] + m[5] * v[2], m[6] * v[0] + m[7] * v[1] + m[8] * v[2]];
export const mtv = (m, v) => [m[0] * v[0] + m[3] * v[1] + m[6] * v[2], m[1] * v[0] + m[4] * v[1] + m[7] * v[2], m[2] * v[0] + m[5] * v[1] + m[8] * v[2]];
export const mxm = (a, b) => {
  const o = new Array(9);
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) o[3 * i + j] = a[3 * i] * b[j] + a[3 * i + 1] * b[3 + j] + a[3 * i + 2] * b[6 + j];
  return o;
};
// Frame rotations (the axes turn by +t; SOFA's iauRx/iauRz).
export const R1 = (t) => { const c = Math.cos(t), s = Math.sin(t); return [1, 0, 0, 0, c, s, 0, -s, c]; };
export const R2 = (t) => { const c = Math.cos(t), s = Math.sin(t); return [c, 0, -s, 0, 1, 0, s, 0, c]; };
export const R3 = (t) => { const c = Math.cos(t), s = Math.sin(t); return [c, s, 0, -s, c, 0, 0, 0, 1]; };
export const wrap360 = (d) => ((d % 360) + 360) % 360;
export const wrap180 = (d) => ((((d + 180) % 360) + 360) % 360) - 180;

// ---------------------------------------------------------------------------------------------- Chebyshev evaluation
const decoded = new WeakMap();
function coefficients(block) {
  let f = decoded.get(block);
  if (f) return f;
  if (block instanceof Float64Array) f = block;
  else {
    const buf = block instanceof ArrayBuffer ? block : block.buffer.slice(block.byteOffset, block.byteOffset + block.byteLength);
    if (buf.byteLength !== DE440.recBytes) throw new RangeError(`DE440 block is ${buf.byteLength} bytes, expected ${DE440.recBytes}`);
    const dv = new DataView(buf);
    f = new Float64Array(DE440.ncoeff);
    for (let k = 0; k < DE440.ncoeff; k++) f[k] = dv.getFloat64(8 * k, true);
  }
  decoded.set(block, f);
  return f;
}

const Tc = new Float64Array(18), dTc = new Float64Array(18);
/** Position and velocity (units of the file: km and km/day; radians and rad/day) of `body` from one block. */
export function evalBlock(block, body, jd) {
  const f = coefficients(block);
  const jd0 = f[0], jd1 = f[1];
  if (!(jd >= jd0 - 1e-9 && jd <= jd1 + 1e-9)) throw new RangeError(`jd ${jd} outside block [${jd0}, ${jd1}]`);
  const [off, n, nsub] = DE440.ipt[body];
  const nc = body === 11 ? 2 : 3;
  const span = (jd1 - jd0) / nsub;
  const k = Math.min(nsub - 1, Math.max(0, Math.floor((jd - jd0) / span)));
  const tc = 2 * (jd - (jd0 + k * span)) / span - 1;
  Tc[0] = 1; Tc[1] = tc; dTc[0] = 0; dTc[1] = 1;
  for (let i = 2; i < n; i++) { Tc[i] = 2 * tc * Tc[i - 1] - Tc[i - 2]; dTc[i] = 2 * Tc[i - 1] + 2 * tc * dTc[i - 1] - dTc[i - 2]; }
  const base = off - 1 + k * n * nc, vs = 2 / span;
  const pos = [0, 0, 0], vel = [0, 0, 0];
  for (let c = 0; c < nc; c++) {
    let p = 0, v = 0;
    for (let i = 0, o = base + c * n; i < n; i++) { p += f[o + i] * Tc[i]; v += f[o + i] * dTc[i]; }
    pos[c] = p; vel[c] = v * vs;
  }
  return { pos, vel };
}

/**
 * The ephemeris over a block source. `source(i)` returns block i (ArrayBuffer, typed array or Float64Array of
 * coefficients) or throws when it is not loaded. Every function takes TDB Julian dates.
 */
export function createEphemeris(source) {
  const raw = (body, jd) => evalBlock(source(blockIndex(jd)), body, jd);
  const earth = (jd) => {
    const emb = raw(2, jd), moon = raw(9, jd), k = 1 / (1 + DE440.emrat);
    return { pos: sub(emb.pos, scale(moon.pos, k)), vel: sub(emb.vel, scale(moon.vel, k)) };
  };
  /** Barycentric (ICRF, km, km/day) state of a body name, "earth" included; the Moon's too. */
  const state = (name, jd) => {
    if (name === "earth") return earth(jd);
    if (name === "moon") {
      const e = earth(jd), m = raw(9, jd);
      return { pos: add(e.pos, m.pos), vel: add(e.vel, m.vel) };
    }
    const b = BODY[name];
    if (b === undefined || b > 10 || b === 2) throw new RangeError(`no body ${name}`);
    return raw(b, jd);
  };
  return {
    source,
    raw,
    state,
    earth,
    /** Geocentric Moon (km, km/day), as the file stores it. */
    geoMoon: (jd) => raw(9, jd),
    /** Nutation in longitude and obliquity (radians), IAU 1980 as integrated in DE440. */
    nutation: (jd) => { const n = raw(11, jd); return [n.pos[0], n.pos[1]]; },
    /** Lunar mantle Euler angles phi, theta, psi (radians) of the principal-axis frame, and their rates. */
    libration: (jd) => raw(12, jd),
  };
}

// ---------------------------------------------------------------------------------------------- Earth orientation
/** Mean obliquity of the ecliptic, IAU 2006 (radians); t in Julian centuries TT from J2000. */
export const meanObliquity = (t) => (84381.406 + t * (-46.836769 + t * (-0.0001831 + t * (0.00200340 + t * (-0.000000576 - 0.0000000434 * t))))) * ASEC;

/** Fukushima-Williams angles of IAU 2006 precession including frame bias [FW06]; radians. */
export function fwAngles(t) {
  return {
    gamb: (-0.052928 + t * (10.556378 + t * (0.4932044 + t * (-0.00031238 + t * (-0.000002788 + 0.0000000260 * t))))) * ASEC,
    phib: (84381.412819 + t * (-46.811016 + t * (0.0511268 + t * (0.00053289 + t * (-0.000000440 - 0.0000000176 * t))))) * ASEC,
    psib: (-0.041775 + t * (5038.481484 + t * (1.5584175 + t * (-0.00018522 + t * (-0.000026452 - 0.0000000148 * t))))) * ASEC,
    epsa: meanObliquity(t),
  };
}

/** Bias-precession-nutation matrix (GCRS to true equator and equinox of date), row-major. dpsi, deps in radians. */
export function npbMatrix(t, dpsi = 0, deps = 0) {
  const a = fwAngles(t);
  return mxm(R1(-(a.epsa + deps)), mxm(R3(-(a.psib + dpsi)), mxm(R1(a.phib), R3(a.gamb))));
}

/** Earth rotation angle (radians) at UT1 Julian date [IERS10 5.15]. */
export function earthRotationAngle(jdUT1) {
  const d = jdUT1 - J2000;
  const f = (jdUT1 % 1) + (J2000 % 1);
  return ((TAU * (f + 0.7790572732640 + 0.00273781191135448 * d)) % TAU + TAU) % TAU;
}

/** Greenwich mean sidereal time IAU 2006 (radians) [IERS10 5.32]. */
export function gmst06(jdUT1, jdTT) {
  const t = (jdTT - J2000) / 36525;
  const p = (0.014506 + t * (4612.156534 + t * (1.3915817 + t * (-0.00000044 + t * (-0.000029956 - 0.0000000368 * t))))) * ASEC;
  return ((earthRotationAngle(jdUT1) + p) % TAU + TAU) % TAU;
}

/** Complementary terms of the equation of the equinoxes (radians), the two largest of [IERS10] table 5.2e. */
export function eqeqCt(jdTT) {
  const t = (jdTT - J2000) / 36525;
  const om = ((450160.398036 + t * (-6962890.5431 + t * (7.4722 + t * (0.007702 - 0.00005939 * t)))) * ASEC) % TAU;
  return (0.00264096 * Math.sin(om) + 0.00006352 * Math.sin(2 * om) - 0.00000087 * t * Math.sin(om)) * ASEC;
}

/**
 * Earth orientation at an instant (from time.js `instant`): NPB (GCRS to true of date), GAST, and C = R3(GAST) NPB
 * (GCRS to the terrestrial frame, polar motion neglected). `eph` gives DE440's nutation.
 */
export function earthOrientation(eph, ti) {
  const t = (ti.jdTT - J2000) / 36525;
  const [dpsi, deps] = eph.nutation(ti.jdTDB);
  const NPB = npbMatrix(t, dpsi, deps);
  const epsa = meanObliquity(t);
  const gmst = gmst06(ti.jdUT1, ti.jdTT);
  const eqeq = dpsi * Math.cos(epsa) + eqeqCt(ti.jdTT);
  const gast = ((gmst + eqeq) % TAU + TAU) % TAU;
  // Polar motion (IERS TN 36 eq. 5.3, s' neglected): ITRS = R1(-yp) R2(-xp) TIRS. Zero outside the measured era.
  const W = ti.xp || ti.yp ? mxm(R1(-(ti.yp ?? 0) * ASEC), R2(-(ti.xp ?? 0) * ASEC)) : null;
  const C = W ? mxm(W, mxm(R3(gast), NPB)) : mxm(R3(gast), NPB);
  return { NPB, gmst, gast, eqeq, dpsi, deps, epsa, epsTrue: epsa + deps, C, era: earthRotationAngle(ti.jdUT1) };
}

// ---------------------------------------------------------------------------------------------- observer
/** WGS-84 geodetic (deg, deg, metres) to Earth-fixed km. */
export function geodeticToItrs(lat, lon, h = 0) {
  const la = lat * DEG, lo = lon * DEG, hk = h / 1000;
  const N = WGS84.a / Math.sqrt(1 - E2 * Math.sin(la) ** 2);
  return [(N + hk) * Math.cos(la) * Math.cos(lo), (N + hk) * Math.cos(la) * Math.sin(lo), (N * (1 - E2) + hk) * Math.sin(la)];
}

/** Earth-fixed km to WGS-84 geodetic { lat, lon (deg), h (m) } (Bowring, iterated). */
export function itrsToGeodetic(r) {
  const [x, y, z] = r, p = Math.hypot(x, y);
  const lon = Math.atan2(y, x);
  let lat = Math.atan2(z, p * (1 - E2)), h = 0;
  for (let i = 0; i < 6; i++) {
    const N = WGS84.a / Math.sqrt(1 - E2 * Math.sin(lat) ** 2);
    h = p / Math.cos(lat) - N;
    lat = Math.atan2(z, p * (1 - E2 * N / (N + h)));
  }
  return { lat: lat / DEG, lon: lon / DEG, h: h * 1000 };
}

/** East, north, up unit vectors (Earth-fixed) at geodetic lat, lon (deg). */
export function enu(lat, lon) {
  const la = lat * DEG, lo = lon * DEG;
  return {
    east: [-Math.sin(lo), Math.cos(lo), 0],
    north: [-Math.sin(la) * Math.cos(lo), -Math.sin(la) * Math.sin(lo), Math.cos(la)],
    up: [Math.cos(la) * Math.cos(lo), Math.cos(la) * Math.sin(lo), Math.sin(la)],
  };
}

/**
 * An observing frame: `geo` { lat, lon, h } or null for the geocentre. Holds the observer's barycentric position and
 * velocity (km, km/day) and the Earth orientation. `ti` is a time.js instant.
 */
export function observer(eph, ti, geo = null, eo = earthOrientation(eph, ti)) {
  const E = eph.earth(ti.jdTDB);
  if (!geo) return { ti, eo, geo: null, gcrs: [0, 0, 0], pos: E.pos, vel: E.vel };
  const r = geodeticToItrs(geo.lat, geo.lon, geo.h ?? 0);
  const w = WGS84.omega * 86400;
  const v = [-w * r[1], w * r[0], 0];
  const gcrs = mtv(eo.C, r), vg = mtv(eo.C, v);
  return { ti, eo, geo, gcrs, pos: add(E.pos, gcrs), vel: add(E.vel, vg) };
}

// ---------------------------------------------------------------------------------------------- places
/** Light-time corrected vector observer->body (km, ICRF) with the light time (days). */
export function astrometricVector(eph, obs, name) {
  let lt = 0, v = null;
  for (let i = 0; i < 8; i++) {
    const b = eph.state(name, obs.ti.jdTDB - lt).pos;
    v = sub(b, obs.pos);
    const lt2 = norm(v) / C_KM_DAY;
    if (Math.abs(lt2 - lt) < 1e-13) { lt = lt2; break; }
    lt = lt2;
  }
  return { v, lt, distance: norm(v) };
}

/** Deflection of light by the Sun [ESAA] 7.65 (SOFA iauLd with the Sun's mass, dlim 1e-6 as in iauLdsun). */
export function deflect(p, q, e, em) {
  const qpe = add(q, e), qdqpe = dot(q, qpe);
  const w = SRS / em / Math.max(qdqpe, 1e-6);
  const eq = cross(e, q), peq = cross(p, eq);
  return add(p, scale(peq, w));
}

/** Relativistic aberration [ESAA] 7.40 (SOFA iauAb): p unit, vel km/day, sunDist AU. */
export function aberrate(p, vel, sunDist) {
  const v = scale(vel, 1 / C_KM_DAY), v2 = dot(v, v), bm1 = Math.sqrt(1 - v2);
  const pdv = dot(p, v), w1 = 1 + pdv / (1 + bm1), w2 = SRS / sunDist;
  const out = [0, 0, 0];
  for (let i = 0; i < 3; i++) out[i] = p[i] * bm1 + w1 * v[i] + w2 * (v[i] - pdv * p[i]);
  return unit(out);
}

/**
 * Apparent geocentric or topocentric direction of a body: light-time, the Sun's deflection (not for the Sun itself),
 * aberration. Returns { u (unit, GCRS axes), astrometric (unit), distance (km, light-time), lt (days) }.
 */
export function apparentDirection(eph, obs, name) {
  const a = astrometricVector(eph, obs, name);
  let p = unit(a.v);
  const sunNow = eph.state("sun", obs.ti.jdTDB).pos;
  const eVec = sub(obs.pos, sunNow), em = norm(eVec) / DE440.au;
  if (name !== "sun") {
    const sunThen = eph.state("sun", obs.ti.jdTDB - a.lt).pos;
    const q = unit(sub(eph.state(name, obs.ti.jdTDB - a.lt).pos, sunThen));
    p = deflect(p, q, unit(eVec), em);
    p = unit(p);
  }
  const u = aberrate(p, obs.vel, em);
  return { u, astrometric: unit(a.v), distance: a.distance, lt: a.lt };
}

export function raDecOf(v) {
  const r = norm(v);
  return { ra: wrap360(Math.atan2(v[1], v[0]) / DEG), dec: Math.asin(v[2] / r) / DEG };
}

/** Azimuth (deg from north through east) and geometric altitude (deg) of a GCRS direction for a topocentric frame. */
export function horizontalOf(obs, u) {
  const w = mxv(obs.eo.C, u), { east, north, up } = enu(obs.geo.lat, obs.geo.lon);
  const e = dot(w, east), n = dot(w, north), z = dot(w, up);
  return { azimuth: wrap360(Math.atan2(e, n) / DEG), altitude: Math.atan2(z, Math.hypot(e, n)) / DEG };
}

/**
 * Refraction (degrees) for a geometric (airless) altitude h (deg): Saemundsson (1986, Sky & Tel. 72, 70) as given
 * by Meeus (1998) eq. 16.4, scaled for pressure P (hPa) and temperature T (C). The convention the USNO and Horizons
 * use for "refracted" places. Zero below -1 degree.
 */
export function refraction(h, P = 1010, T = 10) {
  if (h < -1) return 0;
  const R = 1.02 / Math.tan((h + 10.3 / (h + 5.11)) * DEG) / 60;
  return Math.max(0, R * (P / 1010) * (283 / (273 + T)));
}

/**
 * Everything about a body for an observer at an instant: apparent and astrometric RA/Dec (ICRF and true of date),
 * azimuth and altitude (airless and refracted), distance, angular radius, ecliptic longitude of date.
 * `geo` null for the geocentre. `name` a body name ("sun", "moon", "mercury", ... "neptune").
 */
export function place(eph, ti, name, geo = null, opts = {}) {
  const obs = opts.obs ?? observer(eph, ti, geo);
  const ap = apparentDirection(eph, obs, name);
  const tod = mxv(obs.eo.NPB, ap.u);
  const app = raDecOf(tod), astro = raDecOf(ap.astrometric), appIcrf = raDecOf(ap.u);
  const out = {
    name, distanceKm: ap.distance, lt: ap.lt, u: ap.u,
    astrometric: astro, apparentIcrf: appIcrf, apparent: app,
    angularRadius: angularRadius(name, ap.distance),
  };
  const ecl = mxv(R1(obs.eo.epsTrue), tod);
  out.eclipticLon = wrap360(Math.atan2(ecl[1], ecl[0]) / DEG);
  out.eclipticLat = Math.asin(ecl[2] / norm(ecl)) / DEG;
  out.hourAngle = wrap180((obs.eo.gast / DEG + (geo ? geo.lon : 0)) - app.ra);
  if (geo) {
    const hz = horizontalOf(obs, ap.u);
    out.azimuth = hz.azimuth; out.altitude = hz.altitude;
    out.refracted = hz.altitude + refraction(hz.altitude, opts.pressure, opts.temperature);
  }
  return out;
}

export const RADII_KM = { sun: 696000, moon: 1737.4, mercury: 2440.53, venus: 6051.8, mars: 3396.19, jupiter: 71492, saturn: 60268, uranus: 25559, neptune: 24764 };
/** Angular radius (degrees) of a body at a distance (km). The Sun's is the IAU 959.63" at 1 AU. */
export function angularRadius(name, km) {
  if (name === "sun") return 959.63 / 3600 * DE440.au / km;
  const R = RADII_KM[name];
  return R ? Math.asin(Math.min(1, R / km)) / DEG : 0;
}

/**
 * Greenwich and local mean and apparent sidereal time (hours) at east longitude lon; with a latitude the local times
 * include the polar-motion shift of the meridian, (xp sin lon + yp cos lon) tan lat (IERS TN 36 / USNO convention).
 */
export function siderealTime(eph, ti, lon = 0, lat = 0) {
  const eo = earthOrientation(eph, ti);
  const dl = ((ti.xp ?? 0) * Math.sin(lon * DEG) + (ti.yp ?? 0) * Math.cos(lon * DEG)) * Math.tan(lat * DEG) / 3600;
  const h = (x, l) => wrap360(x / DEG + l) / 15;
  return { gmst: h(eo.gmst, 0), gast: h(eo.gast, 0), lmst: h(eo.gmst, lon + dl), last: h(eo.gast, lon + dl), era: eo.era / DEG, eqeq: eo.eqeq / ASEC };
}

// ---------------------------------------------------------------------------------------------- the Moon's body
/**
 * Rotation from the lunar principal-axis (PA) frame to the mean-Earth/polar-axis (ME) frame for DE440:
 * angles (arcsec) from Park et al. (2021) [DE440] section 7; applied as ME = R1(-c) R2(-b) R3(-a) PA.
 */
export const PA_TO_ME_DE440 = { a: 67.8526, b: 78.6944, c: 0.2785 };
export function paToMe() {
  const { a, b, c } = PA_TO_ME_DE440;
  return mxm(R1(-c * ASEC), mxm(R2(-b * ASEC), R3(-a * ASEC)));
}

/**
 * Selenographic longitude and latitude (degrees, ME frame, longitude east) of the sub-observer and sub-solar points,
 * the libration in longitude and latitude as seen by the observer (= the sub-observer point), the Moon's position
 * angle of its axis (deg, from north through east on the apparent sky), the phase angle (deg), the illuminated
 * fraction, the bright limb's position angle (deg), and the elongation from the Sun (deg).
 */
export function moonGeometry(eph, ti, geo = null) {
  const obs = observer(eph, ti, geo);
  const a = astrometricVector(eph, obs, "moon");
  const jdM = ti.jdTDB - a.lt;
  const [phi, theta, psi] = eph.libration(jdM).pos;
  const toPa = mxm(R3(psi), mxm(R1(theta), R3(phi)));
  const toMe = mxm(paToMe(), toPa);
  const moonPos = eph.state("moon", jdM).pos;
  const toObs = mxv(toMe, sub(obs.pos, moonPos));
  const sunPos = eph.state("sun", jdM - norm(sub(eph.state("sun", jdM).pos, moonPos)) / C_KM_DAY).pos;
  const ll = (v) => ({ lon: wrap180(Math.atan2(v[1], v[0]) / DEG), lat: Math.asin(v[2] / norm(v)) / DEG });
  // Phase angle at the Moon between the apparent directions to the Sun (as seen from the Moon at reflection time,
  // aberrated by the Moon's velocity) and to the observer (the reverse of the observer's apparent line of sight):
  // Horizons' S-T-O definition. The geometric angle differs from it by up to 40".
  const moonVel = eph.state("moon", jdM).vel;
  const sunApp = aberrate(unit(sub(sunPos, moonPos)), moonVel, norm(sub(sunPos, moonPos)) / DE440.au);
  const obsApp = scale(apparentDirection(eph, obs, "moon").u, -1);
  const i = Math.acos(Math.max(-1, Math.min(1, dot(obsApp, sunApp)))) / DEG;
  // Sub-observer point: geometric (light-time) line; sub-solar point: the Sun's apparent direction from the Moon.
  const subObs = ll(toObs), subSun = ll(mxv(toMe, sunApp));
  // Position angles on the apparent sky (true equator of date): the bright limb (Meeus 48.5) and the axis.
  const m = place(eph, ti, "moon", geo, { obs }), s = place(eph, ti, "sun", geo, { obs });
  const a0 = s.apparent.ra * DEG, d0 = s.apparent.dec * DEG, a1 = m.apparent.ra * DEG, d1 = m.apparent.dec * DEG;
  const chi = Math.atan2(Math.cos(d0) * Math.sin(a0 - a1), Math.sin(d0) * Math.cos(d1) - Math.cos(d0) * Math.sin(d1) * Math.cos(a0 - a1));
  // The lunar north pole (ME z axis) in GCRS, then true of date, then its position angle from the Moon's centre.
  const pole = mtv(toMe, [0, 0, 1]);
  const poleTod = mxv(obs.eo.NPB, pole), mu = mxv(obs.eo.NPB, m.u);
  const northCel = unit(sub([0, 0, 1], scale(mu, mu[2])));
  const eastCel = cross([0, 0, 1], mu);
  const pp = sub(poleTod, scale(mu, dot(poleTod, mu)));
  const axisPA = wrap360(Math.atan2(dot(pp, unit(eastCel)), dot(pp, northCel)) / DEG);
  const elong = Math.acos(Math.max(-1, Math.min(1, dot(m.u, s.u)))) / DEG;
  return {
    subObserver: subObs, subSolar: subSun, libration: { lon: subObs.lon, lat: subObs.lat },
    phaseAngle: i, illuminatedFraction: (1 + Math.cos(i * DEG)) / 2, brightLimbPA: wrap360(chi / DEG), axisPA,
    elongation: elong, eclipticElongation: wrap360(m.eclipticLon - s.eclipticLon),
    moon: m, sun: s,
  };
}
