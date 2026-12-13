// The night sky in physical units: stars, planets and the Moon as irradiance and illuminance at the top of the
// atmosphere, and the diffuse night-sky reference levels (airglow, zodiacal light, the dark-sky total), with sources.
//
// Photometric zero points (Bessell, Castelli & Plez 1998, A&A 333, 231, Table A2: Vega-system zero-magnitude fluxes):
//   V: 3.631e-11 W m^-2 nm^-1 at 545 nm effective wavelength;  B: 6.32e-11 W m^-2 nm^-1 at 438 nm.
// Illuminance: E (lux) = 10^(-0.4 (V + 13.99)) (Schaefer 1990, PASP 102, 212: m = -16.57 - 2.5 log E in foot-candles,
// 1 fc = 10.764 lux). Check: the Sun at V = -26.74 gives 1.27e5 lux; the full Moon at V = -12.73 gives 0.31 lux.
// Colour temperature from B-V: Ballesteros (2012, EPL 97, 34008), T = 4600 (1/(0.92 BV + 1.7) + 1/(0.92 BV + 0.62)).

export const V_ZERO = { lambdaNm: 545, flux: 3.631e-11 };   // W m^-2 nm^-1
export const B_ZERO = { lambdaNm: 438, flux: 6.32e-11 };
const H = 6.62607015e-34, C = 299792458, KB = 1.380649e-23;

/** Spectral irradiance (W m^-2 nm^-1) at V's effective wavelength of a source of visual magnitude V. */
export const irradianceV = (V) => V_ZERO.flux * 10 ** (-0.4 * V);
/** Illuminance (lux) of a point source of visual magnitude V outside the atmosphere. */
export const illuminance = (V) => 10 ** (-0.4 * (V + 13.99));
/** Colour temperature (K) from B-V (Ballesteros 2012). */
export const colourTemperature = (bv) => 4600 * (1 / (0.92 * bv + 1.7) + 1 / (0.92 * bv + 0.62));
/** Planck spectral radiance (W m^-2 sr^-1 nm^-1) at wavelength lambdaNm and temperature T. */
export function planck(lambdaNm, T) {
  const l = lambdaNm * 1e-9;
  return (2 * H * C * C) / l ** 5 / (Math.exp((H * C) / (l * KB * T)) - 1) * 1e-9;
}
/**
 * A star's spectral irradiance (W m^-2 nm^-1) at `lambdaNm`: a blackbody at the B-V colour temperature, scaled to the
 * V zero point. A spectrum shape, not a stellar atmosphere: within 10-20% in the visible for main-sequence stars.
 */
export function starSpectralIrradiance(V, bv, lambdaNm) {
  const T = colourTemperature(bv);
  return irradianceV(V) * planck(lambdaNm, T) / planck(V_ZERO.lambdaNm, T);
}

// ---------------------------------------------------------------------------------------------- planets
// Mallama & Hilton (2018), "Computing apparent planetary magnitudes for The Astronomical Almanac", Astronomy and
// Computing 25, 10: V = 5 log10(r d) + f(alpha) with r, d in AU and the phase angle alpha in degrees. JPL Horizons
// uses these equations for its APmag (test/almanac-nightsky.test.mjs checks against it). Not modelled: Mars's
// longitude-dependent terms L(lambda_e) and L(Ls) (a few hundredths of a magnitude), Uranus's sub-latitude term
// beyond the mean formula's, and Saturn's rings outside alpha <= 6.5 deg, tilt <= 27 deg (globe only there).
const poly = (c, x) => c.reduce((s, k, i) => s + k * x ** i, 0);
export function planetMagnitude(name, r, d, alpha, opts = {}) {
  const base = 5 * Math.log10(r * d), a = Math.abs(alpha);
  switch (name) {
    case "mercury":
      return base + poly([-0.613, 6.3280e-2, -1.6336e-3, 3.3644e-5, -3.4265e-7, 1.6893e-9, -3.0334e-12], a);
    case "venus":
      return base + (a <= 163.7 ? poly([-4.384, -1.044e-3, 3.687e-4, -2.814e-6, 8.938e-9], a) : poly([236.05828, -2.81914, 8.39034e-3], a));
    case "mars":
      return base + (a <= 50 ? poly([-1.601, 2.267e-2, -1.302e-4], a) : poly([-0.367, -0.02573, 3.445e-4], a));
    case "jupiter": {
      if (a <= 12) return base + poly([-9.395, -3.7e-4, 6.16e-4], a);
      const x = a / 180;
      return base - 9.428 - 2.5 * Math.log10(1 - 1.507 * x - 0.363 * x * x - 0.062 * x ** 3 + 2.809 * x ** 4 - 1.876 * x ** 5);
    }
    case "saturn": {
      // Globe and rings, with the ring opening beta = the sub-Earth latitude on the ring plane (deg).
      const b = Math.abs(opts.ringTilt ?? 0) * Math.PI / 180;
      if (a <= 6.5 && b <= 27 * Math.PI / 180) return base - 8.914 - 1.825 * Math.sin(b) + 0.026 * a - 0.378 * Math.sin(b) * Math.exp(-2.25 * a);
      return base + poly([-8.94, 2.446e-4, 2.672e-4, -1.505e-6, 4.767e-9], a);
    }
    case "uranus":
      return base - 7.110 + 6.587e-3 * a + 1.045e-4 * a * a - 8.4e-4 * Math.abs(opts.subLatitude ?? 0);
    case "neptune":
      return base - 7.00 + (a > 1.9 ? 7.944e-3 * a + 9.617e-5 * a * a : 0);
    default:
      throw new Error("planetMagnitude: " + name);
  }
}

// ---------------------------------------------------------------------------------------------- the Moon
/**
 * The Moon's visual magnitude at phase angle alpha (deg), Earth distance dKm, Sun distance rAu: Allen (1976) as
 * Horizons computes it, V = -12.73 + 0.026|alpha| + 4e-9 alpha^4 + 5 log10(r d/384400). With opts.surge, the
 * opposition surge (Buratti et al. 1996, Icarus 124, 490, from Clementine: the Moon brightens 35-40% for alpha below
 * 4-7 deg beyond the linear law) as a factor 1 + 0.38 exp(-alpha / 2 deg): a parametrisation chosen to put that surge
 * where they measured it, not a fit to their data.
 */
export function moonMagnitude(alpha, dKm = 384400, rAu = 1, opts = {}) {
  const a = Math.abs(alpha);
  let V = -12.73 + 0.026 * a + 4e-9 * a ** 4 + 5 * Math.log10(rAu * dKm / 384400);
  if (opts.surge) V -= 2.5 * Math.log10(1 + 0.38 * Math.exp(-a / 2));
  return V;
}
/** The Moon's mean radiance (W m^-2 sr^-1 nm^-1 at 545 nm) over its disc, from its magnitude and angular radius. */
export function moonRadiance(V, angularRadiusDeg) {
  const omega = Math.PI * (angularRadiusDeg * Math.PI / 180) ** 2;   // sr
  return irradianceV(V) / omega;
}

// ---------------------------------------------------------------------------------------------- the diffuse sky
// Units: S10 is the brightness of one 10th-magnitude (solar-type) star per square degree: 27.78 V mag/arcsec^2.
// Leinert et al. (1998, A&AS 127, 1, "The 1997 reference of diffuse night sky brightness") give
// 1 S10 = 1.28e-8 W m^-2 sr^-1 um^-1 at 500 nm for the zodiacal light's (solar) spectrum.
export const S10_V_MAG_ARCSEC2 = 10 + 2.5 * Math.log10(3600 * 3600);
export const S10_RADIANCE_500 = 1.28e-8 * 1e-3;   // W m^-2 sr^-1 nm^-1
/** Surface brightness (V mag/arcsec^2) to radiance (W m^-2 sr^-1 nm^-1 at 545 nm). */
export const radianceOfSurfaceBrightness = (mu) => V_ZERO.flux * 10 ** (-0.4 * mu) * (180 / Math.PI * 3600) ** 2;

/**
 * Airglow reference levels at the zenith, Leinert et al. (1998) Table 13 (solar-minimum-to-moderate conditions; the
 * OI 557.7 nm and pseudo-continuum vary by about a factor 2 over the solar cycle). R = rayleigh = 1e10/(4 pi)
 * photons m^-2 s^-1 sr^-1. Emission heights in km.
 */
export const AIRGLOW = {
  oi5577: { rayleigh: 250, heightKm: 90, nm: 557.7 },
  na5890: { rayleigh: [30, 100], heightKm: 92, nm: 589.0 },   // seasonal range
  oi6300: { rayleigh: 60, heightKm: 250, nm: 630.0 },
  oh: { rayleigh: 4.5e6, heightKm: 87, nm: [600, 4500] },   // the OH Meinel bands, mostly infrared
  continuum: { rayleighPerAngstrom: 0.3, heightKm: 90 },   // the green pseudo-continuum
};
/** Van Rhijn's factor (Leinert 1998 eq. 13): how a thin emitting layer at height h brightens at zenith distance z. */
export function vanRhijn(zDeg, hKm = 90, earthKm = 6378) {
  const s = earthKm / (earthKm + hKm) * Math.sin(zDeg * Math.PI / 180);
  return 1 / Math.sqrt(1 - s * s);
}
/** One rayleigh at wavelength lambdaNm as radiance (W m^-2 sr^-1). */
export const radianceOfRayleigh = (R, lambdaNm) => R * 1e10 / (4 * Math.PI) * H * C / (lambdaNm * 1e-9);

/**
 * The dark-sky total at the zenith, V mag/arcsec^2: Benn & Ellison (1998, La Palma Technical Note 115), 21.9 in V,
 * 22.7 in B, 21.0 in R at solar minimum, about 0.4 mag brighter at solar maximum. Airglow, zodiacal light, starlight
 * and the galactic background together. The zodiacal light's distribution over the sky (Leinert 1998 Table 16, S10
 * by ecliptic latitude and elongation from the Sun) is not yet tabulated here: the journal's and HAL's servers refused
 * automated fetches, and the grid is not entered from memory.
 */
export const DARK_SKY = { V: 21.9, B: 22.7, R: 21.0, solarMaxBrighter: 0.4, source: "Benn & Ellison 1998, ING La Palma Technical Note 115" };
