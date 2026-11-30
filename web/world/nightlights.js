// City lights seen from far away: NASA Black Marble (VIIRS day/night band, VNP46A2 gap-filled, BRDF-corrected) radiance
// converted to the luminance of the ground, so the continent's night side and the regions' own photometric lights
// (layers/night.js, IES RP-8 street lighting) are on one scale. Pure; test/conus.test.mjs checks the numbers.
//
// The conversion, stated:
//   - The DNB reports band radiance in nW cm-2 sr-1 (1 nW cm-2 sr-1 = 1e-5 W m-2 sr-1) over its spectral response,
//     taken here as flat from 505 to 890 nm (the band's half-maximum points; Liao et al. 2013, "Suomi NPP VIIRS day-night
//     band on-orbit performance", JGR Atmospheres 118, Fig. 1: 500-900 nm).
//   - Luminance needs the lamps' spectrum. Stand-in, CHOSEN: CIE standard illuminant A (a Planckian radiator at 2856 K,
//     ISO 11664-2), between high-pressure sodium and 3000 K LED in its share of light inside the band. Then
//     L_v = 683 lm/W x int V S / int_505^890 S x L_band (CIE 1924 photopic V, ISO 11664-1 Table 1).
//   - The satellite sees the light after the air: divided by the vertical transmittance of the clear atmosphere at the
//     band's centre (0.90 for the model's 60 km visibility at 680 nm, gfx/atmosphere.js), CHOSEN as one number.
// Result: 1 nW cm-2 sr-1 is about 1.14e-3 cd/m2. A suburb at 20-40 nW cm-2 sr-1 is then 0.023-0.045 cd/m2, the scale of
// the region's own CHOSEN 0.04 cd/m2 for fully built-up land (layers/terrain.js); a downtown at the colour map's
// saturation, 38.2, is 0.043 cd/m2 averaged over a 500 m pixel (the real cores, at 100-300, are clipped there: GIBS's colour map ends
// at 38.2, a limit of the published layer, recorded in the README).

/** CIE 1924 photopic luminous efficiency V(lambda), 380 to 780 nm in 10 nm steps (ISO 11664-1). */
export const V_PHOTOPIC = [0.000039, 0.000120, 0.000396, 0.001210, 0.004000, 0.011600, 0.023000, 0.038000, 0.060000, 0.090980,
  0.139020, 0.208020, 0.323000, 0.503000, 0.710000, 0.862000, 0.954000, 0.994950, 0.995000, 0.952000, 0.870000, 0.757000,
  0.631000, 0.503000, 0.381000, 0.265000, 0.175000, 0.107000, 0.061000, 0.032000, 0.017000, 0.008210, 0.004102, 0.002091,
  0.001047, 0.000520, 0.000249, 0.000120, 0.000060, 0.000030, 0.000015];

/** Planck's law, relative spectral radiance at wavelength nm and temperature K. */
export function planck(nm, T) {
  const l = nm * 1e-9, c2 = 1.4388e-2;
  return 1 / (l ** 5 * (Math.exp(c2 / (l * T)) - 1));
}

/** Luminous efficacy (lm/W) of band radiance for a source spectrum `S(nm)`: 683 int V S / int_band S. */
export function bandEfficacy(S, band = [505, 890]) {
  let num = 0, den = 0;
  for (let k = 0; k < V_PHOTOPIC.length; k++) num += V_PHOTOPIC[k] * S(380 + 10 * k) * 10;
  for (let nm = band[0]; nm < band[1]; nm += 1) den += S(nm + 0.5);
  return 683 * num / den;
}

export const ILLUMINANT_A_K = 2856;
export const TRANSMITTANCE = 0.90;
/** cd/m2 of ground luminance per nW cm-2 sr-1 of DNB radiance (see the header). */
export const NIGHT_LUMINANCE_PER_RADIANCE = bandEfficacy((nm) => planck(nm, ILLUMINANT_A_K)) * 1e-5 / TRANSMITTANCE;
