// How a point light looks: the eye's point-spread function, and the sprite that draws it. Pure parts and GLSL.
//
// Sources:
//   [CIE135] CIE 135/1-6:1999 (Vos and van den Berg, "Report on disability glare"), the "general glare equation": the
//            eye's point-spread function in sr^-1 against the angle theta from the source (degrees, 0.1 to 100 and,
//            in its complete form used here, down to 0.0046 degrees), for age A (years) and pigmentation p (0 for very
//            dark eyes, 0.5 brown, 1 blue-green, 1.2 very light). Integrates to about 1 over the sphere (1.05 at A = 40,
//            p = 0.5; test/light.test.mjs).
//   [ST61]   S. S. Stevens (1961), "To honor Fechner and repeal his law", Science 133: brightness grows as a power of
//            luminous intensity, exponent 0.5 for a point source seen by the dark-adapted eye.
//   [W3C]    CSS Values and Units Level 4, 5.2: the reference pixel, 0.0213 degrees at arm's length.
// Values not from these are CHOSEN and say why.
//
// The sprite. A light of illuminance E (lux) at the eye, at exposure k (display units per cd/m2), has b = E k display
// units x steradians to spread. The PSF's narrow core (its first term, half-width 0.0046 degrees, 37 % of the light)
// is far below a pixel: it is a Gaussian of CORE_SIGMA pixels with that share of b, its peak limited to CORE_PEAK display
// units by scaling its colour (hue kept: a red light's core stays red instead of clipping to white). The rest is the
// PSF itself, evaluated per fragment at the fragment's angle from the light in the scene (so a halo is the same angle
// on every display and at every device pixel ratio). A display cannot show the core's luminance, and an eye seeing
// the real light would be locally adapted to it; so once the halo's first-pixel value would pass HALO_PEAK the halo
// keeps that value at one pixel and is stretched in angle by s = (excess)^(1/6): with the PSF's theta^-3 fall its far
// field then grows as s^3, the square root of E, the exponent of [ST61] for a point source. A dim light is drawn exactly by the PSF;
// a bright one reads brighter by a larger, still steep, glow and never becomes a flat disc.

/** Age (years) and pigmentation of the observer for [CIE135], CHOSEN: a 40-year-old pilot with brown eyes. */
export const OBSERVER = { age: 40, pigment: 0.5 };
/** Largest core value (display units) and halo value one pixel out, CHOSEN so a coloured core keeps its hue under the tone curve (tone.js) and the halo never clips. */
export const CORE_PEAK = 4.0, HALO_PEAK = 0.5;
/** Display value at which a sprite ends (the halo below it is not drawn), CHOSEN: under one 8-bit step after the night toe. */
export const SPRITE_FLOOR = 0.004;
/** Largest sprite radius in scene pixels, CHOSEN (fill cost: see README). */
export const SPRITE_MAX = 24;

const a4 = (A) => (A / 70) ** 4;
/** [CIE135] general glare equation: the PSF in sr^-1 at theta degrees. */
export function ciePsf(theta, A = OBSERVER.age, p = OBSERVER.pigment) {
  const t2 = theta * theta;
  return (1 - 0.08 * a4(A)) * (9.2e6 / (1 + t2 / 0.0046 ** 2) ** 1.5 + 1.5e5 / (1 + t2 / 0.045 ** 2) ** 1.5)
    + (1 + 1.6 * a4(A)) * ((400 / (1 + t2 / 0.01) + 3e-8 * t2) + p * (1300 / (1 + t2 / 0.01) ** 1.5 + 0.8 / (1 + t2 / 0.01) ** 0.5))
    + 2.5e-3 * p;
}
/** The PSF without its first (sub-pixel core) term. */
export function haloPsf(theta, A = OBSERVER.age, p = OBSERVER.pigment) {
  return ciePsf(theta, A, p) - (1 - 0.08 * a4(A)) * 9.2e6 / (1 + theta * theta / 0.0046 ** 2) ** 1.5;
}
/** Share of the light in the core term: its integral over the sphere (small-angle, exact for this form: 2 pi w^2 c). */
export const coreFraction = (A = OBSERVER.age) => (1 - 0.08 * a4(A)) * 9.2e6 * 2 * Math.PI * (0.0046 * Math.PI / 180) ** 2;

/** Integral of a PSF over the sphere out to `maxDeg` (numerical, log-spaced), for tests. */
export function psfIntegral(f, maxDeg = 180, n = 20000) {
  const R = Math.PI / 180, l0 = Math.log(1e-5), l1 = Math.log(maxDeg);
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const a = Math.exp(l0 + (l1 - l0) * i / n), b = Math.exp(l0 + (l1 - l0) * (i + 1) / n), m = 0.5 * (a + b);
    sum += f(m) * 2 * Math.PI * Math.sin(m * R) * (b - a) * R;
  }
  return sum;
}

/**
 * What the sprite draws for a light, as the GLSL does (for tests and the README's counts). `b`: E k (display x sr);
 * `pixelDeg`: degrees per scene pixel; `coreSigma`: px. Returns { corePeak (display, before the colour scale),
 * haloScale s, haloAt(px) -> display, radius px }.
 */
export function sprite(b, pixelDeg, coreSigma) {
  const omega = (pixelDeg * Math.PI / 180) ** 2;
  const corePeak = coreFraction() * b / (2 * Math.PI * coreSigma * coreSigma * omega);
  const h0 = b * haloPsf(pixelDeg);
  const s = h0 > HALO_PEAK ? Math.pow(h0 / HALO_PEAK, 1 / 6) : 1;
  const amp = Math.min(h0, HALO_PEAK) / haloPsf(pixelDeg / s);
  const haloAt = (px) => amp * haloPsf(Math.max(px, 0.5) * pixelDeg / s);
  let radius = 2;
  while (radius < SPRITE_MAX && haloAt(radius) > SPRITE_FLOOR) radius *= 1.5;
  return { corePeak, s, amp, haloAt, radius: Math.min(radius, SPRITE_MAX) };
}

const f = (x) => x.toPrecision(8);
/** GLSL: haloPsf (sr^-1) at theta degrees for the OBSERVER. */
export const PSF_GLSL = `
float haloPsf(float theta) {
  float t2 = theta * theta, q = 1.0 + t2 / 0.01;
  return ${f(1 - 0.08 * a4(OBSERVER.age))} * 1.5e5 / pow(1.0 + t2 / ${f(0.045 ** 2)}, 1.5)
    + ${f(1 + 1.6 * a4(OBSERVER.age))} * (400.0 / q + 3e-8 * t2 + ${f(OBSERVER.pigment)} * (1300.0 / (q * sqrt(q)) + 0.8 / sqrt(q)))
    + ${f(2.5e-3 * OBSERVER.pigment)};
}
`;

/**
 * GLSL for a point light's sprite (vertex shader part). Needs the frame block (exposure, misc: radians per pixel,
 * device pixel ratio) and aerial(). Returns the point size in pixels; fills v_core (rgb: core colour at its peak,
 * a: sigma px), v_halo (rgb: halo colour amplitude, a: angular stretch s) and v_spr (size px, degrees per px).
 * `E` is the light's illuminance at the eye in lux, already including the air's transmittance.
 */
export const SPRITE_VS_GLSL = `
${PSF_GLSL}
out vec4 v_core; out vec4 v_halo; out vec2 v_spr;
float pointSprite(float E, vec3 colour) {
  float pixRad = misc.y, pixDeg = pixRad * 57.29578;
  // The core's width: CORE_SIGMA of a CSS pixel ([W3C]: a fixed angle at the viewing distance), so the point is the
  // same size on a phone at 3x as on a desktop at 1x, and never under 0.6 of a scene pixel (antialiasing).
  float sigma = max(0.6, 0.42 * misc.z);
  float b = E * exposure();
  float corePeak = ${f(coreFraction())} * b / (6.2831853 * sigma * sigma * pixRad * pixRad);
  float cmax = max(colour.r, max(colour.g, colour.b));
  v_core = vec4(colour * min(corePeak, ${CORE_PEAK.toFixed(1)} / cmax), sigma);
  float p1 = haloPsf(pixDeg), h0 = b * p1;
  float s = h0 > ${HALO_PEAK.toFixed(2)} ? pow(h0 / ${HALO_PEAK.toFixed(2)}, 1.0 / 6.0) : 1.0;
  float amp = min(h0, ${HALO_PEAK.toFixed(2)}) / haloPsf(pixDeg / s);
  v_halo = vec4(colour * amp, s);
  float radius = 2.0;
  for (int i = 0; i < 8; i++) { if (amp * cmax * haloPsf(radius * pixDeg / s) <= ${SPRITE_FLOOR}) break; radius *= 1.5; }
  radius = max(min(radius, ${SPRITE_MAX.toFixed(1)}), 3.0 * sigma);
  v_spr = vec2(2.0 * radius, pixDeg);
  return 2.0 * radius;
}
`;
/** GLSL for the sprite's fragment shader (needs PSF_GLSL and COMMON_GLSL's finish). */
export const SPRITE_FS_GLSL = `
${PSF_GLSL}
in vec4 v_core; in vec4 v_halo; in vec2 v_spr;
vec3 pointSpriteColour() {
  vec2 q = (gl_PointCoord - 0.5) * v_spr.x;
  float r = length(q);
  if (r > 0.5 * v_spr.x) discard;
  vec3 c = v_core.rgb * exp(-0.5 * r * r / (v_core.a * v_core.a));
  // The halo at the pixel's angle; inside the first pixel it is held at its half-pixel value (the core carries the rest).
  c += v_halo.rgb * haloPsf(max(r, 0.5) * v_spr.y / v_halo.a);
  // Fade the last 20 % of the sprite so its edge never shows.
  return c * (1.0 - smoothstep(0.4 * v_spr.x, 0.5 * v_spr.x, r));
}
`;
