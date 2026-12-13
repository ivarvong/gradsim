// Solar and lunar eclipses from DE440: Besselian elements, global circumstances (greatest eclipse, gamma, magnitude,
// contacts P1-P4 and U1-U4, the central line's ends), the path of the umbra or antumbra (central line and northern
// and southern limits), local circumstances at any site, and lunar eclipses (contacts, magnitudes, gamma).
//
// Method: the Explanatory Supplement to the Astronomical Almanac (3rd ed., 2013, ch. 11, "Eclipses"; and the 1961
// edition's ch. 9) and Meeus, "Elements of Solar Eclipses 1951-2200" (1989): Besselian elements from the geocentric
// apparent places of the Sun and Moon (true equator and equinox of date), the shadow cones' half-angles f1, f2, the
// radii l1, l2 on the fundamental plane, and the observer's fundamental coordinates xi, eta, zeta on the WGS-84
// ellipsoid. Constants as NASA GSFC states them on each eclipse page (eclipse.gsfc.nasa.gov, Espenak): k1 = 0.2724880
// (penumbra, mean lunar radius) and k2 = 0.272281 (umbra, the radius of the lunar limb valleys' envelope), the Sun's
// radius 959.63" at 1 AU. No lunar limb profile here (eclipse-limb.js measures what it changes); no centre-of-figure
// offset; no polar motion (the eclipse path's own uncertainty from Delta T is far larger before 1962).
// Times: TT Julian dates throughout; UT = TT - Delta T, with Delta T from time.js (measured 1973-2027, the
// Espenak-Meeus model otherwise) unless the caller gives one.
import { WGS84, DE440, DEG, observer, apparentDirection, mxv, mtv, R3, dot, norm, scale, add, sub, unit, cross, itrsToGeodetic, place, wrap360, wrap180 } from "./ephemeris.js";
import { fromTT, deltaTSigma, msOfJd } from "./time.js";

export const K_PENUMBRA = 0.2724880;
export const K_UMBRA = 0.272281;
export const K_LUNAR = 0.2725076;      // IAU mean lunar radius / Earth equatorial radius, for lunar eclipses
const ER = WGS84.a;
const F1 = 1 - WGS84.f;
const E2 = WGS84.f * (2 - WGS84.f);
const SUN_R = 959.63 / 3600 * DEG * DE440.au / ER;   // solar radius in Earth radii (695,998 km)
const MIN = 1 / 1440, SEC = 1 / 86400;

/** The TT instant as a time.js instant; `deltaT` (s) optional, overriding the table and model. */
export const ttInstant = (jdTT, deltaT) => fromTT(jdTT, deltaT === undefined ? {} : { deltaT });

/** Geocentric apparent Sun and Moon (vectors in Earth radii, true equator and equinox of date) and the orientation. */
function sunMoon(eph, ti) {
  const obs = observer(eph, ti, null);
  const s = apparentDirection(eph, obs, "sun"), m = apparentDirection(eph, obs, "moon");
  return { eo: obs.eo, S: scale(mxv(obs.eo.NPB, s.u), s.distance / ER), M: scale(mxv(obs.eo.NPB, m.u), m.distance / ER) };
}

/** Besselian elements at TT Julian date `jdTT`. Angles in degrees; x, y, z, l1, l2 in Earth equatorial radii. */
export function elements(eph, jdTT, deltaT, k1 = K_PENUMBRA, k2 = K_UMBRA) {
  const ti = ttInstant(jdTT, deltaT);
  const { eo, S, M } = sunMoon(eph, ti);
  const G = sub(S, M), gl = norm(G), k = scale(G, 1 / gl);
  const a = Math.atan2(k[1], k[0]), d = Math.asin(k[2]);
  const i = [-Math.sin(a), Math.cos(a), 0], j = [-Math.sin(d) * Math.cos(a), -Math.sin(d) * Math.sin(a), Math.cos(d)];
  const x = dot(M, i), y = dot(M, j), z = dot(M, k);
  const sf1 = (SUN_R + k1) / gl, sf2 = (SUN_R - k2) / gl;
  const cf1 = Math.sqrt(1 - sf1 * sf1), cf2 = Math.sqrt(1 - sf2 * sf2);
  const tanf1 = sf1 / cf1, tanf2 = sf2 / cf2;
  return {
    jdTT, ti, deltaT: ti.deltaT, x, y, z, d: d / DEG, a: a / DEG, mu: wrap360((eo.gast - a) / DEG), gast: eo.gast,
    l1: z * tanf1 + k1 / cf1, l2: z * tanf2 - k2 / cf2, tanf1, tanf2, i, j, k, S, M,
  };
}

/**
 * Elements from published polynomial Besselian elements (as on GSFC's pages): `poly` { x, y, d, l1, l2, mu } arrays
 * of coefficients in hours from `t0` (a TT Julian date). mu is GSFC's ephemeris hour angle, so Earth-fixed results
 * from these elements need the Delta T rotation; contacts with the Earth's limb do not.
 */
export function polynomialElements(poly, t0, tanf1, tanf2) {
  const ev = (c, t) => c.reduce((s, a, n) => s + a * t ** n, 0);
  return (jdTT) => {
    const t = (jdTT - t0) * 24, d = ev(poly.d, t) * DEG, mu = ev(poly.mu, t) * DEG;
    // Axis at right ascension 90 degrees (any value would do: only gast - a = mu matters).
    const i = [-1, 0, 0], j = [0, -Math.sin(d), Math.cos(d)], k = [0, Math.cos(d), Math.sin(d)];
    return { jdTT, x: ev(poly.x, t), y: ev(poly.y, t), d: d / DEG, mu: mu / DEG, gast: mu + Math.PI / 2, a: 90, l1: ev(poly.l1, t), l2: ev(poly.l2, t), tanf1, tanf2, i, j, k };
  };
}

/** Fundamental-plane coordinates (Earth radii) of an Earth-fixed point P (ITRS, Earth radii) at the elements' epoch. */
export function fundamental(E, P) {
  const q = mtv(R3(E.gast), P);
  return [dot(q, E.i), dot(q, E.j), dot(q, E.k)];
}

/** Earth-fixed position (Earth radii) of geodetic lat, lon (deg), height h (m). */
export function siteVector(lat, lon, h = 0) {
  const la = lat * DEG, lo = lon * DEG, N = 1 / Math.sqrt(1 - E2 * Math.sin(la) ** 2), hk = h / 1000 / ER;
  return [(N + hk) * Math.cos(la) * Math.cos(lo), (N + hk) * Math.cos(la) * Math.sin(lo), (N * (1 - E2) + hk) * Math.sin(la)];
}

/** The point on the ellipsoid with fundamental coordinates (xi, eta) on the Sun's side, or null. Earth-fixed, Earth radii. */
function surfacePoint(E, xi, eta) {
  const A = add(scale(E.i, xi), scale(E.j, eta)), B = E.k;
  const q = (u, v) => u[0] * v[0] + u[1] * v[1] + u[2] * v[2] / (F1 * F1);
  const a = q(B, B), b = 2 * q(A, B), c = q(A, A) - 1, disc = b * b - 4 * a * c;
  if (disc < 0) return null;
  const zeta = (-b + Math.sqrt(disc)) / (2 * a);
  const Peq = add(A, scale(B, zeta));
  return { zeta, P: mxv(R3(E.gast), Peq) };
}

const geodetic = (P) => { const g = itrsToGeodetic(scale(P, ER)); return { lat: g.lat, lon: g.lon }; };

/** Signed distance (Earth radii) from (x, y) to the Earth's outline on the fundamental plane (negative inside). */
export function limbDistance(x, y, d) {
  const rho = Math.sqrt(1 - E2 * Math.cos(d * DEG) ** 2);
  // Nearest point of the ellipse (cos t, rho sin t): Newton on (P - E(t)) . E'(t) = 0.
  let t = Math.atan2(y / rho, x);
  for (let k = 0; k < 8; k++) {
    const c = Math.cos(t), s = Math.sin(t);
    const ex = x - c, ey = y - rho * s;
    const f = ex * -s + ey * rho * c;
    const fp = -(s * s + rho * rho * c * c) - (ex * c + ey * rho * s);   // d/dt of f: -|E'|^2 + (P - E) . E''
    // Clamped: the start is within a few thousandths of a radian of the answer (rho > 0.9966); a clamp keeps a step
    // from ever jumping to the far stationary point.
    t -= Math.max(-0.01, Math.min(0.01, f / fp));
  }
  const dist = Math.hypot(x - Math.cos(t), y - rho * Math.sin(t));
  return (x * x + (y / rho) ** 2) < 1 ? -dist : dist;
}

// ---------------------------------------------------------------------------------------------- root finding
function bisect(f, a, b, fa, fb, tol = 1e-4 * SEC) {
  for (let k = 0; k < 80 && b - a > tol; k++) {
    // Regula falsi step, guarded by bisection.
    let c = a + (b - a) * fa / (fa - fb);
    if (!(c > a + (b - a) * 0.01 && c < b - (b - a) * 0.01)) c = (a + b) / 2;
    const fc = f(c);
    if (fc === 0) return c;
    if ((fc > 0) === (fa > 0)) { a = c; fa = fc; } else { b = c; fb = fc; }
  }
  return a + (b - a) * fa / (fa - fb);
}
/** Every sign change of f on [a, b] sampled at `step`, refined. */
function roots(f, a, b, step) {
  const out = [];
  let t0 = a, f0 = f(a);
  for (let t = a + step; t <= b + 1e-12; t += step) {
    const f1 = f(t);
    if ((f0 > 0) !== (f1 > 0)) out.push({ t: bisect(f, t0, t, f0, f1), rising: f1 > f0 });
    t0 = t; f0 = f1;
  }
  return out;
}
/** Minimum of f on [a, b] (golden section after a coarse scan). */
function minimize(f, a, b, step, tol = 0.01 * SEC) {
  let best = a, fb = Infinity;
  for (let t = a; t <= b; t += step) { const v = f(t); if (v < fb) { fb = v; best = t; } }
  let lo = best - step, hi = best + step;
  const r = (Math.sqrt(5) - 1) / 2;
  let c = hi - r * (hi - lo), d = lo + r * (hi - lo), fc = f(c), fd = f(d);
  while (hi - lo > tol) {
    if (fc < fd) { hi = d; d = c; fd = fc; c = hi - r * (hi - lo); fc = f(c); }
    else { lo = c; c = d; fc = fd; d = lo + r * (hi - lo); fd = f(d); }
  }
  return (lo + hi) / 2;
}

// ---------------------------------------------------------------------------------------------- syzygies
/** Geocentric apparent elongation (deg, ecliptic longitude Moon minus Sun, -180..180) at TT `jd`. */
export function elongation(eph, jdTT) {
  const ti = ttInstant(jdTT);
  const obs = observer(eph, ti, null);
  const m = place(eph, ti, "moon", null, { obs }), s = place(eph, ti, "sun", null, { obs });
  return wrap180(m.eclipticLon - s.eclipticLon);
}
/** The TT instant near `jdGuess` when the elongation is `target` (0 new Moon, 180 full Moon). */
export function syzygy(eph, jdGuess, target = 0) {
  let jd = jdGuess;
  for (let k = 0; k < 8; k++) {
    const e = wrap180(elongation(eph, jd) - target);
    if (Math.abs(e) < 1e-7) break;
    jd -= e / 12.19075;   // degrees per day, mean
  }
  return jd;
}
/** New Moon of lunation 0 (Espenak's numbering, 2000 Jan 6), TT. */
export const LUNATION0 = 2451550.26;
export const SYNODIC = 29.530588861;

/** Saros series of a solar (kind "solar") or lunar eclipse at Espenak's lunation number n. */
export function sarosOf(n, kind = "solar") {
  // Anchors: lunation 300 (2024 Apr 8) is solar Saros 139; lunation 12 (2001 Jan 9) is lunar Saros 134. Eclipses
  // 223 lunations apart share a series; 358 apart (an inex) are in consecutive series.
  const [n0, s0] = kind === "solar" ? [300, 139] : [12, 134];
  const inv = 38;   // 358^-1 mod 223 (358 * 38 = 13604 = 61 * 223 + 1): an inex is +1 series, 6 lunations +5
  let b = (((n - n0) * inv) % 223 + 223) % 223;
  if (b > 111) b -= 223;   // checked against every canon row 1501-2700 (5,722 eclipses)
  return s0 + b;
}

// ---------------------------------------------------------------------------------------------- solar eclipses
/**
 * Global circumstances of the solar eclipse at the new Moon near `jdNew` (TT), or null when the penumbra misses the
 * Earth. Returns { type, greatest, gamma, magnitude, contacts, central, ... }; all times TT Julian dates.
 */
export function solarEclipse(eph, jdNew, opts = {}) {
  const dT = opts.deltaT;
  const cache = new Map();
  const make = opts.elements ?? ((jd) => elements(eph, jd, dT, opts.k1, opts.k2));
  const el = (jd) => { const key = Math.round(jd * 1e8); let e = cache.get(key); if (!e) { e = make(jd); cache.set(key, e); } return e; };
  const r2 = (jd) => { const e = el(jd); return e.x * e.x + e.y * e.y; };
  const w = opts.searchDays ?? 0.3;
  const tGE = minimize(r2, jdNew - w, jdNew + w, 10 * MIN, 0.002 * SEC);
  const E = el(tGE);
  const gamma = Math.sign(E.y) * Math.sqrt(E.x * E.x + E.y * E.y);
  const penHit = limbDistance(E.x, E.y, E.d) < E.l1;
  if (!penHit) return null;
  const span = 0.25;   // the penumbra crosses the Earth in at most about 6 hours
  const dist = (jd) => { const e = el(jd); return limbDistance(e.x, e.y, e.d); };
  const contact = (fn) => roots(fn, tGE - span, tGE + span, 5 * MIN).map((r) => r.t);
  const [P1, P4] = contact((jd) => dist(jd) - el(jd).l1);
  const pin = contact((jd) => dist(jd) + el(jd).l1);
  const uext = contact((jd) => dist(jd) - Math.abs(el(jd).l2));
  const uin = contact((jd) => dist(jd) + Math.abs(el(jd).l2));
  const cen = contact((jd) => dist(jd));
  const contacts = { P1, P4, P2: pin[0] ?? null, P3: pin[1] ?? null, U1: uext[0] ?? null, U4: uext[1] ?? null, U2: uin[0] ?? null, U3: uin[1] ?? null, C1: cen[0] ?? null, C2: cen[1] ?? null };
  const central = cen.length === 2;
  // Greatest eclipse's point: on the axis if it meets the Earth, else the Earth's limb point nearest the axis.
  let point, L1, L2, zeta;
  if (central) {
    const sp = surfacePoint(E, E.x, E.y);
    point = sp.P; zeta = sp.zeta;
  } else {
    const rho = Math.sqrt(1 - E2 * Math.cos(E.d * DEG) ** 2), s = 1 / Math.hypot(E.x, E.y / rho);
    const xi = E.x * s, eta = E.y * s;
    const sp = surfacePoint(E, xi, eta) ?? surfacePoint(E, xi * 0.999999, eta * 0.999999);
    point = sp.P; zeta = sp.zeta;
  }
  L1 = E.l1 - zeta * E.tanf1; L2 = E.l2 - zeta * E.tanf2;
  const f = fundamental(E, point), D = Math.hypot(E.x - f[0], E.y - f[1]);
  const magnitude = central ? (L1 - L2) / (L1 + L2) : (L1 - D) / (L1 + L2);
  const umbraHit = contacts.U1 !== null;
  let type = "P";
  if (central || umbraHit) type = L2 < 0 ? "T" : "A";
  if (opts.contactsOnly) return { greatest: tGE, gamma, contacts };
  const out = {
    jdNew, greatest: tGE, deltaT: E.deltaT, deltaTSigma: deltaTSigma(msOfJd(tGE)), gamma, magnitude, central, contacts,
    point: geodetic(point), type, subtype: central ? "" : umbraHit ? "nc" : "",
    elements: { x: E.x, y: E.y, d: E.d, mu: E.mu, l1: E.l1, l2: E.l2, tanf1: E.tanf1, tanf2: E.tanf2 },
    el,
  };
  if (central) {
    // Hybrid: the umbral vertex reaches the ground on part of the central line only.
    let tot = 0, ann = 0;
    const n = 120;   // the annular ends of a hybrid can be a few minutes long, right at C1 or C2: the ends are sampled too
    for (let k = 0; k <= n; k++) {
      const t = contacts.C1 + (contacts.C2 - contacts.C1) * k / n, e = el(t), sp = surfacePoint(e, e.x, e.y) ?? surfacePoint(e, e.x * 0.9999999, e.y * 0.9999999);
      if (!sp) continue;
      if (e.l2 - sp.zeta * e.tanf2 < 0) tot++; else ann++;
    }
    if (tot && ann) out.type = "H";
    const g = localCircumstances(eph, out.point.lat, out.point.lon, 0, out, { around: tGE });
    out.duration = g.central ? g.duration : null;
    out.sunAltitude = g.sunAltitude;
    out.width = pathWidth(out, tGE);
  } else {
    out.sunAltitude = 0;
  }
  return out;
}

/**
 * Local circumstances at a site for an eclipse from solarEclipse: C1..C4 (TT JD), maximum, magnitude, obscuration,
 * duration of the central phase (s), the Sun's altitude at maximum (geometric, degrees).
 */
export function localCircumstances(eph, lat, lon, h, ecl, opts = {}) {
  const P = siteVector(lat, lon, h);
  const at = (jd) => {
    const e = ecl.el(jd), f = fundamental(e, P);
    const L1 = e.l1 - f[2] * e.tanf1, L2 = e.l2 - f[2] * e.tanf2;
    return { D: Math.hypot(e.x - f[0], e.y - f[1]), L1, L2, zeta: f[2] };
  };
  const c = opts.around ?? ecl.greatest;
  const tMax = minimize((jd) => at(jd).D, c - 0.15, c + 0.15, 2 * MIN, 0.001 * SEC);
  const m = at(tMax);
  // The Sun's geometric altitude: the shadow axis (toward the Sun) against the site's ellipsoid normal.
  const em = ecl.el(tMax), up = [Math.cos(lat * DEG) * Math.cos(lon * DEG), Math.cos(lat * DEG) * Math.sin(lon * DEG), Math.sin(lat * DEG)];
  const sunAlt = Math.asin(Math.max(-1, Math.min(1, dot(mtv(R3(em.gast), up), em.k)))) / DEG;
  const out = { max: tMax, magnitude: (m.L1 - m.D) / (m.L1 + m.L2), sunAltitude: sunAlt, central: false };
  if (m.D >= m.L1) return { ...out, magnitude: 0, partial: false };
  out.partial = true;
  const pen = roots((jd) => at(jd).D - at(jd).L1, tMax - 0.15, tMax + 0.15, 5 * MIN);
  out.C1 = pen.find((r) => r.t < tMax)?.t ?? null; out.C4 = pen.find((r) => r.t > tMax)?.t ?? null;
  if (m.D < Math.abs(m.L2)) {
    out.central = true;
    out.kind = m.L2 < 0 ? "total" : "annular";
    const g = (jd) => { const a = at(jd); return a.D - Math.abs(a.L2); };
    out.C2 = bisect(g, tMax - 0.01, tMax, g(tMax - 0.01), g(tMax), 1e-5 * SEC);
    out.C3 = bisect(g, tMax, tMax + 0.01, g(tMax), g(tMax + 0.01), 1e-5 * SEC);
    out.duration = (out.C3 - out.C2) * 86400;
    out.ratio = (m.L1 - m.L2) / (m.L1 + m.L2);
  }
  return out;
}

/**
 * Northern and southern limits of the umbral/antumbral path at TT `jd`: the points where the shadow's edge is
 * tangent to the curve it sweeps (the envelope condition d/dt (Delta^2 - L2^2) = 0 at a fixed point on the ground).
 */
export function limitsAt(ecl, jd) {
  const E = ecl.el(jd), h = 1 * SEC, Ea = ecl.el(jd - h), Eb = ecl.el(jd + h);
  const edgePoint = (Q) => {
    let zeta = 0, sp = null;
    for (let k = 0; k < 5; k++) {
      const L = Math.abs(E.l2 - zeta * E.tanf2);
      sp = surfacePoint(E, E.x + L * Math.sin(Q), E.y + L * Math.cos(Q));
      if (!sp) return null;
      zeta = sp.zeta;
    }
    return sp;
  };
  const F = (sp) => {
    const v = (e) => { const f = fundamental(e, sp.P), L = e.l2 - f[2] * e.tanf2; return (e.x - f[0]) ** 2 + (e.y - f[1]) ** 2 - L * L; };
    return (v(Eb) - v(Ea)) / (2 * h);
  };
  const N = 72, vals = [];
  for (let k = 0; k <= N; k++) { const Q = 2 * Math.PI * k / N, sp = edgePoint(Q); vals.push({ Q, sp, f: sp ? F(sp) : null }); }
  const out = { north: null, south: null };
  for (let k = 0; k < N; k++) {
    const a = vals[k], b = vals[k + 1];
    if (a.f === null || b.f === null || (a.f > 0) === (b.f > 0)) continue;
    let lo = a.Q, hi = b.Q, flo = a.f;
    for (let it = 0; it < 40; it++) {
      const mid = (lo + hi) / 2, sp = edgePoint(mid);
      if (!sp) break;
      const fm = F(sp);
      if ((fm > 0) === (flo > 0)) { lo = mid; flo = fm; } else hi = mid;
    }
    const Q = (lo + hi) / 2, sp = edgePoint(Q);
    if (!sp) continue;
    // Q measured from the fundamental plane's north (eta) toward east (xi): the northern limit has |Q| < 90 degrees.
    const side = Math.cos(Q) > 0 ? "north" : "south";
    out[side] = geodetic(sp.P);
  }
  return out;
}

/** Central line point at TT `jd`, or null when the axis misses the Earth. */
export function centralAt(ecl, jd) {
  const E = ecl.el(jd), sp = surfacePoint(E, E.x, E.y);
  return sp ? geodetic(sp.P) : null;
}

// Distance (km) between two geodetic points, on the WGS-84 ellipsoid's chord (exact enough below 500 km).
function chordKm(a, b) {
  return norm(sub(siteVector(a.lat, a.lon), siteVector(b.lat, b.lon))) * ER;
}

/** Path width (km) at TT `jd`: distance from the central line point to each limit curve, measured perpendicular. */
export function pathWidth(ecl, jd) {
  const c = centralAt(ecl, jd);
  if (!c) return null;
  const curve = { north: [], south: [] };
  for (let k = -12; k <= 12; k++) {
    const L = limitsAt(ecl, jd + k * 10 * SEC);
    if (L.north) curve.north.push(L.north);
    if (L.south) curve.south.push(L.south);
  }
  const nearest = (pts) => {
    let best = Infinity;
    for (let i = 0; i + 1 < pts.length; i++) {
      // Distance to the segment, by sampling it finely (the segments are about 10 s of shadow motion, < 10 km).
      for (let s = 0; s <= 20; s++) {
        const p = { lat: pts[i].lat + (pts[i + 1].lat - pts[i].lat) * s / 20, lon: pts[i].lon + wrap180(pts[i + 1].lon - pts[i].lon) * s / 20 };
        best = Math.min(best, chordKm(c, p));
      }
    }
    return best;
  };
  if (curve.north.length < 2 || curve.south.length < 2) return null;
  return nearest(curve.north) + nearest(curve.south);
}

/** The path as polylines sampled every `stepS` seconds of TT: central line and both limits, with UT times. */
export function solarPath(ecl, stepS = 120) {
  if (!ecl.central && ecl.contacts.U1 === null) return null;
  const a = ecl.contacts.U1 ?? ecl.contacts.C1, b = ecl.contacts.U4 ?? ecl.contacts.C2;
  const out = { t: [], central: [], north: [], south: [] };
  const n = Math.max(2, Math.ceil((b - a) * 86400 / stepS));
  for (let k = 0; k <= n; k++) {
    const t = a + (b - a) * k / n;
    const L = limitsAt(ecl, t);
    const c = centralAt(ecl, t);
    if (!c && !L.north && !L.south) continue;
    out.t.push(t); out.central.push(c); out.north.push(L.north); out.south.push(L.south);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------- lunar eclipses
/**
 * Shadow radii conventions for lunar eclipses: "danjon" enlarges the Earth by 1/85 for its atmosphere (Danjon 1951;
 * used by Espenak and Meeus from the Five Millennium Canon of Lunar Eclipses onward), "chauvenet" enlarges the
 * shadow's angular radius by 1/50 (Chauvenet 1891; the Astronomical Almanac's older rule).
 */
export function lunarEclipse(eph, jdFull, opts = {}) {
  const rule = opts.rule ?? "danjon";
  const at = (jd) => {
    const ti = ttInstant(jd, opts.deltaT);
    const { eo, S, M } = sunMoon(eph, ti);
    const dm = norm(M), ds = norm(S);
    const anti = scale(S, -1 / ds), mu = scale(M, 1 / dm);
    const sep = Math.acos(Math.max(-1, Math.min(1, dot(anti, mu))));
    const pm = Math.asin(1 / dm), ps = Math.asin(1 / ds), ss = Math.asin(SUN_R / ds), sm = Math.asin(K_LUNAR / dm);
    let Ru, Rp;
    if (rule === "chauvenet") { Ru = 1.02 * (0.998340 * pm - ss + ps); Rp = 1.02 * (0.998340 * pm + ss + ps); }
    else { const pe = pm * 0.998340 * (1 + 1 / 85); Ru = pe - ss + ps; Rp = pe + ss + ps; }
    return { sep, Ru, Rp, sm, dm, M, eo };
  };
  const tGE = minimize((jd) => at(jd).sep, jdFull - 0.3, jdFull + 0.3, 10 * MIN, 0.002 * SEC);
  const g = at(tGE);
  const penMag = (g.Rp + g.sm - g.sep) / (2 * g.sm), umbMag = (g.Ru + g.sm - g.sep) / (2 * g.sm);
  if (penMag <= 0) return null;
  const fn = (k) => (jd) => { const a = at(jd); return a.sep - k(a); };
  const span = 0.2;
  const pair = (k) => { const r = roots(fn(k), tGE - span, tGE + span, 5 * MIN); return r.length === 2 ? [r[0].t, r[1].t] : [null, null]; };
  const [P1, P4] = pair((a) => a.Rp + a.sm), [U1, U4] = pair((a) => a.Ru + a.sm), [U2, U3] = pair((a) => a.Ru - a.sm);
  // Gamma: the Moon's distance from the shadow axis, Earth radii, signed north (+) or south (-) of it.
  const ti = ttInstant(tGE, opts.deltaT);
  const north = g.M[2] / g.dm - (-sunMoon(eph, ti).S[2] / norm(sunMoon(eph, ti).S));
  const gamma = Math.sign(north) * g.dm * Math.sin(g.sep);
  const ra = Math.atan2(g.M[1], g.M[0]), dec = Math.asin(g.M[2] / g.dm);
  return {
    jdFull, greatest: tGE, deltaT: ti.deltaT, deltaTSigma: deltaTSigma(msOfJd(tGE)), rule,
    type: umbMag >= 1 ? "T" : umbMag > 0 ? "P" : "N", penMag, umbMag, gamma,
    contacts: { P1, U1, U2, U3, U4, P4 },
    durations: { penumbral: P1 && P4 ? (P4 - P1) * 1440 : null, partial: U1 && U4 ? (U4 - U1) * 1440 : null, total: U2 && U3 ? (U3 - U2) * 1440 : null },
    zenith: { lat: dec / DEG, lon: wrap180((ra - g.eo.gast) / DEG) },
  };
}

// ---------------------------------------------------------------------------------------------- the catalogue scan
/** Moon's apparent ecliptic latitude (deg) at TT `jd`: the screen for eclipse seasons. */
function moonLatitude(eph, jd) {
  const ti = ttInstant(jd);
  return place(eph, ti, "moon", null, { obs: observer(eph, ti, null) }).eclipticLat;
}

/**
 * Every solar and lunar eclipse whose syzygy falls in [jdStart, jdEnd) (TT), in time order. Each lunation's new and
 * full Moon are found from the ephemeris; a syzygy is examined only when the Moon is within 1.8 deg of the ecliptic
 * (the extreme eclipses reach about 1.6 deg: a grazing penumbral lunar eclipse at gamma 1.58).
 * Yields { kind: "solar" | "lunar", lunation, saros, eclipse } with eclipse from solarEclipse / lunarEclipse.
 */
export function* eclipsesBetween(eph, jdStart, jdEnd, opts = {}) {
  const n0 = Math.floor((jdStart - LUNATION0) / SYNODIC) - 1, n1 = Math.ceil((jdEnd - LUNATION0) / SYNODIC) + 1;
  for (let n = n0; n <= n1; n++) {
    for (const [kind, phase, limit] of [["solar", 0, 1.8], ["lunar", 180, 1.8]]) {
      const guess = LUNATION0 + n * SYNODIC + (phase ? SYNODIC / 2 : 0);
      if (guess < jdStart - 1 || guess > jdEnd + 1) continue;   // true syzygies are within 0.6 d of the mean ones
      const jd = syzygy(eph, guess, phase);
      if (jd < jdStart || jd >= jdEnd) continue;
      if (Math.abs(moonLatitude(eph, jd)) > limit) continue;
      const eclipse = kind === "solar" ? solarEclipse(eph, jd, opts) : lunarEclipse(eph, jd, opts);
      if (eclipse) yield { kind, lunation: n, saros: sarosOf(n, kind), eclipse };
    }
  }
}
