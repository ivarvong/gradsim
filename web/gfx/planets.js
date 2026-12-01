// Venus and Jupiter from the same DE440 blocks as the Sun and the Moon (web/vendor/ephem-core.js). The vendor
// exports no planet entry point, so the Chebyshev evaluation is repeated here and the light-time iteration is the
// same one the vendor uses for the Sun (distance over c, twice).
//
// Their directions are then turned into the frame the Sun and the Moon already occupy. That frame is not the
// catalogue's (gfx/stars.js, Meeus): it differs by the vendor's nutation and aberration, which is arcminutes. A
// basis built on the vendor's own Sun and Moon carries the planets with them, so the error left is only the
// difference of those effects between a planet and the Sun, which is arcseconds.
//
// Magnitudes are Meeus's polynomial approximations (Astronomical Algorithms, ch. 48), not a constant. Illuminance
// is Schaefer's zero point, the same one the stars use.
import { DE440, blockIndex, instant } from "../vendor/ephem-core.js";
import { starIlluminance } from "./stars.js";

const VENUS = 1, JUPITER = 4, EMB = 2, MOON = 9, SUN = 10;
const C_KM_DAY = 299792.458 * 86400;
const AU = DE440.au;

const T = new Array(16);
function evalBody(block, body, jd) {
  const f = Array.from(new Float64Array(block));
  const jd0 = f[0], jd1 = f[1];
  const ipt = DE440.ipt[body], off1 = ipt[0], n = ipt[1], nsub = ipt[2];
  const subDays = (jd1 - jd0) / nsub;
  const sub = Math.min(nsub - 1, Math.floor((jd - jd0) / subDays));
  const tc = 2 * ((jd - (jd0 + sub * subDays)) / subDays) - 1;
  const base = off1 - 1 + sub * n * 3;
  T[0] = 1; if (n > 1) T[1] = tc;
  for (let k = 2; k < n; k++) T[k] = 2 * tc * T[k - 1] - T[k - 2];
  const comp = (o) => { let p = 0; for (let k = 0; k < n; k++) p += f[o + k] * T[k]; return p; };
  return [comp(base), comp(base + n), comp(base + 2 * n)];
}
const at = (source, body, jd) => evalBody(source(blockIndex(jd)), body, jd);

function earthPos(source, jd) {
  const emb = at(source, EMB, jd), moon = at(source, MOON, jd), k = 1 / (1 + DE440.emrat);
  return [emb[0] - moon[0] * k, emb[1] - moon[1] * k, emb[2] - moon[2] * k];
}

/** Geocentric position (km) of a solar-system body, light-time corrected. The Moon is already geocentric. */
function geocentric(source, body, jd, earth) {
  if (body === MOON) return at(source, MOON, jd);
  let jdE = jd, p = [0, 0, 0];
  for (let i = 0; i < 2; i++) {
    const b = at(source, body, jdE);
    p = [b[0] - earth[0], b[1] - earth[1], b[2] - earth[2]];
    jdE = jd - Math.hypot(p[0], p[1], p[2]) / C_KM_DAY;
  }
  return p;
}

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a) => { const L = Math.hypot(a[0], a[1], a[2]); return [a[0] / L, a[1] / L, a[2] / L]; };
const direction = (az, el) => {
  const A = az * Math.PI / 180, E = el * Math.PI / 180;
  return [Math.cos(E) * Math.sin(A), Math.sin(E), -Math.cos(E) * Math.cos(A)];
};

/** Orthonormal frame with its first axis along `a` and its third toward `a × b`. */
function frame(a, b) {
  const x = norm(a), z = norm(cross(a, b)), y = cross(z, x);
  return [x, y, z];
}
const coords = (F, v) => [dot(F[0], v), dot(F[1], v), dot(F[2], v)];
const reconstruct = (F, c) => [F[0][0] * c[0] + F[1][0] * c[1] + F[2][0] * c[2], F[0][1] * c[0] + F[1][1] * c[1] + F[2][1] * c[2], F[0][2] * c[0] + F[1][2] * c[1] + F[2][2] * c[2]];

// Meeus, Astronomical Algorithms, ch. 48. i is the phase angle in degrees; r and delta are AU.
function venusMagnitude(r, delta, i) {
  return -4.4 + 5 * Math.log10(r * delta) + 0.0009 * i + 0.000239 * i * i - 6.5e-7 * i * i * i;
}
function jupiterMagnitude(r, delta, i) {
  return -9.4 + 5 * Math.log10(r * delta) + 0.005 * i;
}

/**
 * Venus and Jupiter for an observer whose Sun and Moon `sky` already gives (azimuth and true altitude, degrees).
 * `source(blockIndex)` is the ephemeris closure from web/sky.js. Each planet is
 * `{ name, dir, azimuth, altitude, magnitude, illuminance }` with `dir` the unit vector in east-up-south axes.
 */
export function brightPlanets(source, utcMs, sky) {
  const jd = instant(utcMs).jdTDB;
  const earth = earthPos(source, jd);
  const sunI = norm(geocentric(source, SUN, jd, earth));
  const moonI = norm(geocentric(source, MOON, jd, earth));
  const sunH = direction(sky.sun.azimuth, sky.sun.trueAltitude ?? sky.sun.altitude);
  const moonH = direction(sky.moon.azimuth, sky.moon.trueAltitude ?? sky.moon.altitude);
  const Fi = frame(sunI, moonI), Fh = frame(sunH, moonH);
  const out = [];
  for (const body of [VENUS, JUPITER]) {
    const p = geocentric(source, body, jd, earth);
    const dist = Math.hypot(p[0], p[1], p[2]);
    const u = norm(p);
    const dir = reconstruct(Fh, coords(Fi, u));
    const alt = Math.asin(Math.max(-1, Math.min(1, dir[1]))) * 180 / Math.PI;
    const az = (Math.atan2(dir[0], -dir[2]) * 180 / Math.PI + 360) % 360;
    const fromSun = sub(at(source, body, jd), at(source, SUN, jd));
    const r = Math.hypot(fromSun[0], fromSun[1], fromSun[2]) / AU;
    const delta = dist / AU;
    // Phase angle at the planet: between the directions to the Sun and to the Earth.
    const toSun = [-fromSun[0], -fromSun[1], -fromSun[2]], toEarth = [-p[0], -p[1], -p[2]];
    const phase = Math.acos(Math.max(-1, Math.min(1, dot(norm(toSun), norm(toEarth))))) * 180 / Math.PI;
    const mag = body === VENUS ? venusMagnitude(r, delta, phase) : jupiterMagnitude(r, delta, phase);
    out.push({ name: body === VENUS ? "Venus" : "Jupiter", dir, azimuth: az, altitude: alt, magnitude: mag, illuminance: starIlluminance(mag) });
  }
  return out;
}
