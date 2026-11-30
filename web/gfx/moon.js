// The Moon as a light: its phase from where the Sun and Moon are, and the illuminance it gives.
//
// Sources:
//   [KS91] Krisciunas and Schaefer (1991), "A model of the brightness of moonlight", PASP 103: eq. 8, the
//          illuminance of the Moon outside the atmosphere at phase angle alpha (degrees), in foot-candles:
//          I = 10^(-0.4 (3.84 + 0.026 |alpha| + 4e-9 alpha^4)), from Allen's magnitudes; 1 foot-candle = 10.764 lux.
//   [MEEUS] J. Meeus, Astronomical Algorithms (2nd ed., 1998), ch. 48: the illuminated fraction k = (1 + cos i) / 2
//          with i the phase angle; i = 180 degrees - elongation when the Sun's distance is taken as infinite
//          (the error is under 0.2 degrees, the Moon's parallax of the Sun).
//   Mean angular radius of the Moon 0.2591 degrees (384,400 km mean distance, 1,737.4 km radius).

const RAD = Math.PI / 180;

/** Unit vectors to two bodies -> elongation in degrees. */
export function elongation(a, b) {
  return Math.acos(Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2]))) / RAD;
}
/** Phase angle in degrees (Sun-Moon-observer), from the directions to the Sun and the Moon [MEEUS]. */
export const phaseAngle = (sunDir, moonDir) => 180 - elongation(sunDir, moonDir);
/** Illuminated fraction of the disc [MEEUS]. */
export const illuminatedFraction = (alphaDeg) => (1 + Math.cos(alphaDeg * RAD)) / 2;

export const MOON_MEAN_RADIUS = 0.2591;   // degrees
/** Illuminance in lux from the Moon above the atmosphere [KS91], scaled by its distance (angular radius, degrees). */
export function moonIlluminance(alphaDeg, angularRadius = MOON_MEAN_RADIUS) {
  const a = Math.abs(alphaDeg);
  const fc = Math.pow(10, -0.4 * (3.84 + 0.026 * a + 4e-9 * a ** 4));
  return fc * 10.764 * (angularRadius / MOON_MEAN_RADIUS) ** 2;
}

/**
 * The mean over the Moon's whole disc of the Lommel-Seeliger factor mu0 / (mu0 + mu) on its lit part, at phase angle
 * `alphaDeg`: the disc-resolved shape the sky shader gives the Moon's brightness, normalised by this mean so the disc
 * still integrates to the illuminance (Krisciunas and Schaefer 1991). The Lommel-Seeliger law is the single-scattering
 * limit of Hapke's (1981, "Bidirectional reflectance spectroscopy 1", JGR 86) model; it is why the full Moon shows
 * almost no limb darkening. Numerical: a 96 x 96 grid over the disc, cached per tenth of a degree.
 */
const lsCache = new Map();
export function lommelSeeligerDiscMean(alphaDeg) {
  const key = Math.round(alphaDeg * 10);
  if (lsCache.has(key)) return lsCache.get(key);
  const a = key / 10 * RAD, s = [Math.sin(a), 0, Math.cos(a)], N = 96;
  let sum = 0, n = 0;
  for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) {
    const x = (i + 0.5) / N * 2 - 1, y = (j + 0.5) / N * 2 - 1, r2 = x * x + y * y;
    if (r2 >= 1) continue;
    const mu = Math.sqrt(1 - r2), mu0 = x * s[0] + mu * s[2];
    if (mu0 > 0) sum += mu0 / (mu0 + mu);
    n++;
  }
  const v = sum / n;
  if (lsCache.size > 4000) lsCache.clear();
  lsCache.set(key, v);
  return v;
}
