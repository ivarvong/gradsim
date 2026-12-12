// Time scales for the whole DE440 span (1550 to 2650): UTC, UT1, TT and TDB, and Delta T = TT - UT1.
//
// What an instant means here. Every public function takes a "civil" instant as JavaScript milliseconds since
// 1970-01-01T00:00:00 on the proleptic Gregorian calendar (Date.UTC). Its meaning depends on the era:
//   - 1972-01-01 up to the last tabulated Earth orientation value (data/eop.js, USNO finals2000A; through 2027 with
//     predictions): it is UTC. TT = UTC + (TAI - UTC) + 32.184 s from the leap-second table, and UT1 = UTC + (UT1 - UTC)
//     from the USNO table, so Delta T is measured, not modelled.
//   - Before 1972 and after the table: it is UT1 (mean solar time; UTC did not exist before 1972 and its leap seconds
//     after the table are unknown, and are to stop by 2035: CGPM 2022 Resolution 4). TT = UT1 + Delta T(model).
// Delta T model (deltaTModel): the polynomials of Espenak and Meeus, "Five Millennium Canon of Solar Eclipses"
// (NASA/TP-2006-214141), as published at https://eclipse.gsfc.nasa.gov/SEhelp/deltatpoly2004.html, which fit
// Morrison and Stephenson (2004) and the observed values. They assume a lunar secular acceleration of -26 "/cy^2;
// DE440's is within 0.1 "/cy^2 of that (Park et al. 2021), so the Canon's ELP-2000/82 correction c = -0.000012932
// (y - 1955)^2 is NOT applied (it belongs to ELP, not DE440). After the measured table the model is joined
// continuously: the last measured value is carried to the Espenak-Meeus 2050 value (93 s) linearly, then their
// 2050-2150 and post-2150 expressions. Uncertainty (deltaTSigma): GSFC's "Uncertainty in Delta T" page
// (https://eclipse.gsfc.nasa.gov/SEhelp/uncertainty2004.html): about 20 s for 1300-1600, 5 s at 1700, 1 s at 1800,
// 0.1 s at 1900, 0.01 s at 1972, 1 ms in the measured era; for the future, 0.5 s per year past the table plus the
// Morrison-Stephenson parabola sigma = 0.8 u^2 s (u in centuries from 1820): a stated envelope (see deltaTSigma).
import { EOP } from "./data/eop.js";

export const DAY_MS = 86400000;
export const UNIX_EPOCH_JD = 2440587.5;
export const J2000 = 2451545.0;

// TAI - UTC, seconds, from the date of each step (IERS Bulletin C; USNO tai-utc.dat). Constant 37 s since 2017.
const LEAPS = [
  ["1972-01-01", 10], ["1972-07-01", 11], ["1973-01-01", 12], ["1974-01-01", 13], ["1975-01-01", 14],
  ["1976-01-01", 15], ["1977-01-01", 16], ["1978-01-01", 17], ["1979-01-01", 18], ["1980-01-01", 19],
  ["1981-07-01", 20], ["1982-07-01", 21], ["1983-07-01", 22], ["1985-07-01", 23], ["1988-01-01", 24],
  ["1990-01-01", 25], ["1991-01-01", 26], ["1992-07-01", 27], ["1993-07-01", 28], ["1994-07-01", 29],
  ["1996-01-01", 30], ["1997-07-01", 31], ["1999-01-01", 32], ["2006-01-01", 33], ["2009-01-01", 34],
  ["2012-07-01", 35], ["2015-07-01", 36], ["2017-01-01", 37],
].map(([d, s]) => [Date.parse(d + "T00:00:00Z"), s]);

export const UTC_FROM_MS = LEAPS[0][0];
/** End of the measured (and IERS-predicted) Earth orientation table: civil instants up to here are UTC. */
export const UTC_TO_MS = (EOP.mjd0 + (EOP.ut1MinusTai.length - 1) * EOP.step - 40587) * DAY_MS;

export function taiMinusUtc(utcMs) {
  for (let i = LEAPS.length - 1; i >= 0; i--) if (utcMs >= LEAPS[i][0]) return LEAPS[i][1];
  return 10;
}

/** UT1 - TAI (s) at a UTC instant inside the table, linear between samples (it is continuous across leap seconds). */
function ut1MinusTai(utcMs) {
  const mjd = utcMs / DAY_MS + 40587;
  const x = (mjd - EOP.mjd0) / EOP.step, i = Math.max(0, Math.min(EOP.ut1MinusTai.length - 2, Math.floor(x)));
  const f = x - i, a = EOP.ut1MinusTai[i], b = EOP.ut1MinusTai[i + 1];
  return (a + (b - a) * f) * 1e-4;
}

/** Pole coordinates x, y (arcsec, IERS Bulletin A) at a UTC instant inside the table; zeros outside it. */
export function polarMotion(utcMs) {
  if (utcMs < UTC_FROM_MS || utcMs > UTC_TO_MS) return [0, 0];
  const x = (utcMs / DAY_MS + 40587 - EOP.mjd0) / EOP.step, i = Math.max(0, Math.min(EOP.xp.length - 2, Math.floor(x)));
  const f = x - i, lerp = (a) => (a[i] + (a[i + 1] - a[i]) * f) * 1e-4;
  return [lerp(EOP.xp), lerp(EOP.yp)];
}

/** UT1 - UTC (s) at a UTC instant in the measured era; null outside it. */
export function dut1(utcMs) {
  if (utcMs < UTC_FROM_MS || utcMs > UTC_TO_MS) return null;
  return ut1MinusTai(utcMs) + taiMinusUtc(utcMs);
}

/** Decimal year of a civil instant (y = year + (month - 0.5) / 12 in Espenak-Meeus is a monthly mean; this is exact). */
export function decimalYear(ms) {
  const d = new Date(ms), y = d.getUTCFullYear();
  const a = Date.UTC(y, 0, 1), b = Date.UTC(y + 1, 0, 1);
  return y + (ms - a) / (b - a);
}

/** Espenak and Meeus (2006) polynomial Delta T (s) at decimal year y, valid -1999 to +3000. No ELP correction. */
export function deltaTEspenakMeeus(y) {
  if (y < -500) { const u = (y - 1820) / 100; return -20 + 32 * u * u; }
  if (y < 500) { const u = y / 100; return 10583.6 + u * (-1014.41 + u * (33.78311 + u * (-5.952053 + u * (-0.1798452 + u * (0.022174192 + u * 0.0090316521))))); }
  if (y < 1600) { const u = (y - 1000) / 100; return 1574.2 + u * (-556.01 + u * (71.23472 + u * (0.319781 + u * (-0.8503463 + u * (-0.005050998 + u * 0.0083572073))))); }
  if (y < 1700) { const t = y - 1600; return 120 - 0.9808 * t - 0.01532 * t * t + t * t * t / 7129; }
  if (y < 1800) { const t = y - 1700; return 8.83 + 0.1603 * t - 0.0059285 * t * t + 0.00013336 * t ** 3 - t ** 4 / 1174000; }
  if (y < 1860) { const t = y - 1800; return 13.72 - 0.332447 * t + 0.0068612 * t ** 2 + 0.0041116 * t ** 3 - 0.00037436 * t ** 4 + 0.0000121272 * t ** 5 - 0.0000001699 * t ** 6 + 0.000000000875 * t ** 7; }
  if (y < 1900) { const t = y - 1860; return 7.62 + 0.5737 * t - 0.251754 * t ** 2 + 0.01680668 * t ** 3 - 0.0004473624 * t ** 4 + t ** 5 / 233174; }
  if (y < 1920) { const t = y - 1900; return -2.79 + 1.494119 * t - 0.0598939 * t ** 2 + 0.0061966 * t ** 3 - 0.000197 * t ** 4; }
  if (y < 1941) { const t = y - 1920; return 21.20 + 0.84493 * t - 0.076100 * t ** 2 + 0.0020936 * t ** 3; }
  if (y < 1961) { const t = y - 1950; return 29.07 + 0.407 * t - t * t / 233 + t ** 3 / 2547; }
  if (y < 1986) { const t = y - 1975; return 45.45 + 1.067 * t - t * t / 260 - t ** 3 / 718; }
  if (y < 2005) { const t = y - 2000; return 63.86 + 0.3345 * t - 0.060374 * t ** 2 + 0.0017275 * t ** 3 + 0.000651814 * t ** 4 + 0.00002373599 * t ** 5; }
  if (y < 2050) { const t = y - 2000; return 62.92 + 0.32217 * t + 0.005589 * t * t; }
  if (y < 2150) { const u = (y - 1820) / 100; return -20 + 32 * u * u - 0.5628 * (2150 - y); }
  const u = (y - 1820) / 100; return -20 + 32 * u * u;
}

const END_YEAR = decimalYear(UTC_TO_MS);
const END_DT = (() => { const ms = UTC_TO_MS; return taiMinusUtc(ms) + 32.184 - dut1(ms); })();

/** Delta T = TT - UT1 (s) by the model, at a civil instant. Inside the measured era use `instant(...).deltaT`. */
export function deltaTModel(ms) {
  const y = decimalYear(ms);
  if (y > END_YEAR && y < 2050) return END_DT + (deltaTEspenakMeeus(2050) - END_DT) * (y - END_YEAR) / (2050 - END_YEAR);
  return deltaTEspenakMeeus(y);
}

/** One-sigma uncertainty of Delta T (s) at a civil instant: see the header for the sources. */
export function deltaTSigma(ms) {
  if (ms >= UTC_FROM_MS && ms <= UTC_TO_MS) return 0.001;
  const y = decimalYear(ms);
  // Future, a stated rough envelope rather than a published one: 0.5 s per year past the table (the measured rate has
  // wandered between about -0.3 and +1.3 s per year since 1970) plus the Morrison-Stephenson parabola 0.8 u^2 s
  // (u in centuries from 1820). About 40 s in 2100, 160 s in 2300, 370 s in 2650.
  if (y > END_YEAR) { const u = (y - 1820) / 100; return 0.5 * (y - END_YEAR) + 0.8 * u * u; }
  // Piecewise in log space through GSFC's tabulated values: 1600 20 s, 1700 5 s, 1800 1 s, 1900 0.1 s, 1972 ~0.01 s.
  const pts = [[1300, 20], [1600, 20], [1700, 5], [1800, 1], [1900, 0.1], [1972, 0.01]];
  if (y <= pts[0][0]) return 20;
  for (let i = 1; i < pts.length; i++) if (y <= pts[i][0]) {
    const [y0, s0] = pts[i - 1], [y1, s1] = pts[i], f = (y - y0) / (y1 - y0);
    return Math.exp(Math.log(s0) + (Math.log(s1) - Math.log(s0)) * f);
  }
  return 0.01;
}

/** TDB - TT (s), Fairhead and Bretagnon's leading terms (as in the vendored core); under 2 ms. */
export function tdbMinusTt(jdTt) {
  const t = (jdTt - J2000) / 36525;
  return 0.001657 * Math.sin(628.3076 * t + 6.2401) + 0.000022 * Math.sin(575.3385 * t + 4.2970)
    + 0.000014 * Math.sin(1256.6152 * t + 6.1969) + 0.000005 * Math.sin(606.9777 * t + 4.0212)
    + 0.000005 * Math.sin(52.9691 * t + 0.4444) + 0.000002 * Math.sin(21.3299 * t + 5.5431)
    + 0.000010 * t * Math.sin(628.3076 * t + 4.2490);
}

/**
 * An instant on every scale. `ms` is the civil instant (see the header). Options: `dut1` (s) overrides the table in
 * the UTC era; `deltaT` (s) overrides Delta T outside it (for comparing against a source that assumed another value).
 * Returns { ms, scale: "UTC" | "UT1", jdUT1, jdTT, jdTDB, deltaT, dut1 }.
 */
export function instant(ms, opts = {}) {
  const jdCivil = ms / DAY_MS + UNIX_EPOCH_JD;
  let jdTT, jdUT1, deltaT, d = null, scale;
  if (ms >= UTC_FROM_MS && ms <= UTC_TO_MS && opts.deltaT === undefined) {
    scale = "UTC";
    const tt = taiMinusUtc(ms) + 32.184;
    d = opts.dut1 ?? dut1(ms);
    jdTT = jdCivil + tt / 86400;
    jdUT1 = jdCivil + d / 86400;
    deltaT = tt - d;
  } else {
    scale = "UT1";
    deltaT = opts.deltaT ?? deltaTModel(ms);
    jdUT1 = jdCivil;
    jdTT = jdCivil + deltaT / 86400;
  }
  const pole = scale === "UTC" && opts.pole !== false ? polarMotion(ms) : [0, 0];
  return { ms, scale, jdUT1, jdTT, jdTDB: jdTT + tdbMinusTt(jdTT) / 86400, deltaT, dut1: d, xp: pole[0], yp: pole[1] };
}

/** The instant whose TT Julian date is `jdTT` (inverse of instant; two fixed-point passes). */
export function fromTT(jdTT, opts = {}) {
  let ms = (jdTT - UNIX_EPOCH_JD) * DAY_MS - 69184;
  for (let i = 0; i < 4; i++) ms += (jdTT - instant(ms, opts).jdTT) * DAY_MS;
  return instant(ms, opts);
}

export const jdOfMs = (ms) => ms / DAY_MS + UNIX_EPOCH_JD;
export const msOfJd = (jd) => (jd - UNIX_EPOCH_JD) * DAY_MS;
