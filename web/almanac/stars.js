// Star places: a catalogue position (ICRS, at a catalogue epoch) carried to an instant with proper motion, parallax and
// radial velocity (rigorous space motion, as SOFA iauPmsafe / iauStarpv), then the Sun's light deflection and
// relativistic aberration for the observer's barycentric velocity (as the planets in ephemeris.js), then the
// precession-nutation-bias matrix to the true equator and equinox of date (IAU 2006 precession, DE440's nutation).
//
// Star records: { ra, dec } in degrees (ICRS / J2000 mean), pmRa in mas/yr of great circle (mu_alpha* = mu_alpha cos
// dec), pmDec in mas/yr, parallax in mas (0 or absent: at infinity), rv in km/s (positive receding), epoch as a TDB
// Julian date (default J2000.0). A star without parallax gets the 1e-6 mas floor SOFA uses, so it moves only by its
// proper motion.
import { DE440, DEG, observer, mxv, unit, add, scale, sub, norm, deflect, aberrate, raDecOf, horizontalOf, npbMatrix } from "./ephemeris.js";

const MAS = DEG / 3600e3;
const DAYS_PER_YEAR = 365.25;
const AU_KM = DE440.au;
const KMS_TO_AU_PER_DAY = 86400 / AU_KM;

/** Barycentric position (AU) and velocity (AU/day) of a star at its catalogue epoch. */
export function starVector(star) {
  const a = star.ra * DEG, d = star.dec * DEG;
  const plx = Math.max(star.parallax ?? 0, 1e-6) * MAS;   // radians
  const r = 1 / plx;   // AU (small-angle: 1 AU subtends plx)
  const ca = Math.cos(a), sa = Math.sin(a), cd = Math.cos(d), sd = Math.sin(d);
  const u = [cd * ca, cd * sa, sd], ea = [-sa, ca, 0], ed = [-sd * ca, -sd * sa, cd];
  const pa = (star.pmRa ?? 0) * MAS / DAYS_PER_YEAR, pd = (star.pmDec ?? 0) * MAS / DAYS_PER_YEAR;   // rad/day
  const rv = (star.parallax ? star.rv ?? 0 : 0) * KMS_TO_AU_PER_DAY;   // AU/day; ignored without a parallax (SOFA)
  const v = add(add(scale(ea, pa * r), scale(ed, pd * r)), scale(u, rv));
  return { pos: scale(u, r), vel: v, epoch: star.epoch ?? 2451545.0 };
}

/**
 * The place of a star at instant `ti` (time.js instant) for an observer at `geo` ({lat, lon, h}; null for the
 * geocentre). Returns { astrometric: {ra, dec} ICRS, apparent: {ra, dec} of date, meanOfDate: {ra, dec} (precession, bias and
 * proper motion only), azimuth, altitude }.
 */
export function starPlace(eph, ti, star, geo = null, opts = {}) {
  const obs = opts.obs ?? observer(eph, ti, geo);
  const s = starVector(star);
  const dt = ti.jdTDB - s.epoch;
  const ob = scale(obs.pos, 1 / AU_KM);   // observer, barycentric AU
  // Proper motions are catalogued as observed (already in light-time-delayed form), so the motion is applied over
  // dt as it stands; parallax enters through the observer's barycentric offset.
  const u0 = unit(s.pos);
  const p = sub(add(s.pos, scale(s.vel, dt)), ob);
  const astro = unit(p);
  const sun = scale(eph.state("sun", ti.jdTDB).pos, 1 / AU_KM);
  const e = sub(ob, sun), em = norm(e);
  let q = deflect(astro, astro, unit(e), em);
  q = aberrate(unit(q), obs.vel, em);
  const npb = obs.eo.NPB;
  const tod = mxv(npb, q);
  // Mean of date: bias and precession with no nutation, on the geometric (proper-motion) direction.
  const t = (ti.jdTT - 2451545.0) / 36525;
  const mean = mxv(npbMatrix(t, 0, 0), unit(add(s.pos, scale(s.vel, dt))));
  const out = { astrometric: raDecOf(astro), apparent: raDecOf(tod), meanOfDate: raDecOf(mean), u: q, direction0: u0 };
  if (geo) Object.assign(out, horizontalOf(obs, q));
  return out;
}
