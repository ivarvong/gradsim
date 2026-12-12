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
//   [RP13]   M. Rolfs (2009), "Microsaccades: small steps on a long way", Vision Research 49, and the fixation
//            literature it reviews: with the eye held on a point its image drifts and jumps over 5 to 10 minutes of arc.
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
//
// Whose angle. The picture is a wide field shown small: a scene pixel is several times the angle the same pixel
// subtends at the viewer's eye ([W3C]; 60 degrees across a 900-pixel window is 0.067 degrees a pixel against 0.0213).
// Surfaces do not care: luminance survives any magnification. A point does: through a reducing lens of angular
// magnification m its illuminance at the eye falls as m^2 while the ground round it keeps its luminance, and a PAPI
// that a pilot picks out at five miles is lost in the grass (measured: 0.016 of display white at 4 NM by day). No
// pilot looks through a reducing lens. So a point light is drawn as the unaided eye receives it: its light E k is
// laid out over the solid angle of the pixels as the VIEWER sees them, which keeps E / L, the
// quantity that decides whether a light is seen against its background, what it is in the world. (The halo, below,
// stays in the scene's angles: it is glare painted for a light the display cannot show, a part of the picture like
// the Sun's, and at the viewer's angles a runway at night became one disc. Measured, 6 December 2026.) A view that
// magnifies (the observer's telephoto, a scene pixel smaller than the viewer's) is left as optics has it: there
// a point gains on its background, as through binoculars. One rule: the smaller of the two angles.
//
// Whose glare. Drawn at the viewer's own angles, a point that the display can show is best left a point: the eye
// looking at the screen spreads it with its own point-spread function, and spreading it here as well would blur it
// twice (measured before this: a PAPI's white unit at 1 NM by day, 15 times its background's luminance over a minute
// of arc, came out at 0.37 of that because only the PSF's core term was put in the core). So the core carries ALL of
// the light, up to what the display can show (CORE_PEAK), and the halo is drawn only for the rest: the share
// 1 - shown / full of the light that the clipped core cannot deliver to the viewer's eye, and with it the glare that
// eye will not make for itself. A dim light is a point; a bright one keeps its glow, as before.

import { KEY, displayKey } from "./tone.js";

/**
 * Whose exposure. The frame's exposure is the eye's adaptation to the scene: by day a few thousand cd/m2, on a
 * moonless night the dark limit, where display white is a fifth of a cd/m2. A light is not seen at that adaptation.
 * The patch of retina its image falls on is lit by the light itself and adapts to it, which is why a lamp at night
 * is a brilliant point with a soft glow and not a white disc, and why four PAPI units a quarter of a degree apart
 * are four lights at night as by day. (Exposed for the dark, a 1,500 cd unit a mile off is 13,000 times display
 * white over a pixel; before 6 December 2026 it was drawn so, clipped, and every light on short final at night was
 * a disc ten pixels across.) So a point light is exposed for the luminance its own retinal patch adapts to: the
 * frame's adapted luminance plus the light's illuminance E spread by the eye's point-spread function [CIE135] and
 * averaged over the patch the image wanders across during fixation, a disc of radius ADAPT_POOL_DEG [RP13]; and the
 * exposure for that luminance is the frame's own rule (tone.js displayKey: the photopic key over the luminance,
 * falling through the mesopic range). A dim light changes nothing (a faint star, a town on the horizon, a PAPI four
 * miles off by day); the brighter the light the less the exposure, and its core tends to a fixed size instead of
 * growing without limit: E k -> key / POOL as E grows. The halo is the glare of the same light at the same exposure.
 * What is left out: the veil a bright light throws over dark ground degrees away, where the retina is adapted to
 * the dark (disability glare); the viewer's own eye makes that for the point the display shows.
 */
export const ADAPT_POOL_DEG = 0.1;
/** The mean of [CIE135]'s PSF over the pool, sr^-1: the luminance (cd/m2) the patch sees per lux of the light. */
export const adaptPool = () => {
  const r = ADAPT_POOL_DEG * Math.PI / 180;
  return psfIntegral((t) => ciePsf(t), ADAPT_POOL_DEG, 4000) / (Math.PI * r * r);
};
/** The luminance (cd/m2) an exposure k is adapted to: the inverse of tone.js's rule displayKey(L) / L. */
export function adaptedLuminance(k) {
  const hi = KEY.photopic / k, lo = KEY.scotopic / k;
  if (hi >= KEY.photopicL) return hi;
  if (lo <= KEY.scotopicL) return lo;
  // Mesopic: log key is linear in log L, so log k is too.
  const span = Math.log(KEY.photopicL / KEY.scotopicL), slope = Math.log(KEY.photopic / KEY.scotopic) / span - 1;
  return KEY.scotopicL * Math.exp(Math.log(k * KEY.scotopicL / KEY.scotopic) / slope);
}
/** The exposure a point light of illuminance E (lux) is seen at, in a frame exposed at k (display units per cd/m2). */
export function pointExposure(E, k, pool = POOL) {
  const L = adaptedLuminance(k) + pool * Math.max(E, 0);
  return Math.min(k, displayKey(L) / L);
}

/** Age (years) and pigmentation of the observer for [CIE135], CHOSEN: a 40-year-old pilot with brown eyes. */
export const OBSERVER = { age: 40, pigment: 0.5 };
/** Largest core value (display units) and halo value one pixel out, CHOSEN so a coloured core keeps its hue under the tone curve (tone.js) and the halo never clips. */
export const CORE_PEAK = 4.0, HALO_PEAK = 0.5;
/**
 * The same limit for a saturated colour, CHOSEN 1: the tone curve (tone.js) turns a bright channel towards white (AgX, by a quarter at 4; PBR Neutral before it by a
 * third), and a signal's colour is its meaning: a PAPI's red at 4 came out salmon. At 1 it keeps 99 % of its saturation. A white core has no hue to lose and keeps CORE_PEAK; between, by
 * the colour's saturation (1 - min / max).
 */
export const CORE_PEAK_SATURATED = 1.0;
/** The core's limit for a colour (linear rgb), as the GLSL's corePeakFor. */
export const corePeakFor = (c) => CORE_PEAK + (CORE_PEAK_SATURATED - CORE_PEAK) * signalColour(c);
/**
 * How far a light's colour is a signal's (0 a white, 1 a red, green or yellow): its saturation 1 - min / max taken
 * from 0.6 to 0.9, CHOSEN so that a tungsten white (0.42) is no signal and aviation yellow (0.94) is one. A white
 * brighter than the display clips to white in every channel, as it does on film and in the eye (a halogen lamp is
 * orange only when it is dim enough to see its colour); a signal never does, because its colour is its meaning.
 */
export const signalColour = ([r, g, b]) => { const hi = Math.max(r, g, b), lo = Math.min(r, g, b), t = Math.min(1, Math.max(0, ((hi > 0 ? 1 - lo / hi : 0) - 0.6) / 0.3)); return t * t * (3 - 2 * t); };
/**
 * How many times its limit a white's core is driven before it clips: 1, the widened core's light conserved. (It was
 * 8 until 6 December 2026, to clip a bright white's three channels to white: that drew up to eight times the light
 * the core has, at the widened width, and its plateau, 2 sigma in radius, joined the two white PAPI units at 1 NM
 * at night into a bar. At CORE_PEAK every channel of a tungsten white is already past display white, and the tone
 * curve's shoulder takes it to a warm white.)
 */
export const WHITE_OVERDRIVE = 1;
/**
 * How large a point can look. A display cannot show more than its white, so a light whose core would exceed it is
 * not clipped (that throws its light away: a 15,000 cd PAPI unit a mile off by day is six times display white over a
 * pixel, and clipped to one pixel of white it is a speck no pilot would call a light). Its core is widened instead
 * until its peak is what the display shows, the light conserved: sigma grows as the square root of the excess, which
 * is how a bright point looks larger to an eye or a camera (irradiation: the same spread function, more of it above
 * threshold). It grows only as far as the eye's own blur disc, the 0.045 degree term of [CIE135], measured in the
 * picture's own angles (where the lights stand: four PAPI units 25 ft apart must not merge sooner on the screen than
 * they do for the eye); light beyond that is veiling glare and goes to the halo as before.
 *
 * And it covers what is behind it. Light adds, but a display's sum clips: grass at 0.5 and a red at 1.0 make pink,
 * where the world's sum (the red six times the grass) is red to any eye or camera that keeps hue as it saturates.
 * So the core takes the background's place by the share the true sum gives it: cover = P / (P + 1) at its centre for
 * a point P times display white, falling with the core's profile. A dim light (P far under 1) adds, as before.
 */
export const EYE_CORE_DEG = 0.045;
/** Display value at which a sprite ends (the halo below it is not drawn), CHOSEN: under one 8-bit step after the night toe. */
export const SPRITE_FLOOR = 0.004;
/** Largest sprite radius in scene pixels, CHOSEN (fill cost: see README). */
export const SPRITE_MAX = 24;

/** [W3C] the reference pixel: the angle one CSS pixel subtends at the viewer's eye, degrees. */
export const VIEWER_PIXEL_DEG = 0.0213;
/** The angle a sprite's pixel stands for (degrees): `sceneDeg` per scene pixel, `dpr` scene pixels per CSS pixel. */
export const spritePixelDeg = (sceneDeg, dpr = 1) => Math.min(sceneDeg, VIEWER_PIXEL_DEG / dpr);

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

export const POOL = adaptPool();

/**
 * What the sprite draws for a light, as the GLSL does (for tests and the README's counts). `b`: E k (display x sr);
 * `pixelDeg`: degrees per scene pixel; `coreSigma`: px. Returns { corePeak (display, before the colour scale),
 * haloScale s, haloAt(px) -> display, radius px }.
 */
export function sprite(b, pixelDeg, coreSigma, limit = CORE_PEAK, sceneDeg = pixelDeg) {
  const omega = (pixelDeg * Math.PI / 180) ** 2;
  const corePeak = b / (2 * Math.PI * coreSigma * coreSigma * omega);
  const sigmaMax = Math.max(coreSigma, EYE_CORE_DEG / sceneDeg);
  const grow = Math.min(Math.max(corePeak / limit, 1), (sigmaMax / coreSigma) ** 2), sigma = coreSigma * Math.sqrt(grow);
  const shown = Math.min(corePeak / grow, limit), rest = corePeak > 0 ? b * (1 - shown * grow / corePeak) : 0;
  const h0 = rest * haloPsf(sceneDeg);                // the halo is in the scene's angles, as the shader has it
  const s = h0 > HALO_PEAK ? Math.pow(h0 / HALO_PEAK, 1 / 6) : 1;
  const amp = Math.min(h0, HALO_PEAK) / haloPsf(sceneDeg / s);
  const haloAt = (px) => amp * haloPsf(Math.max(px, 0.5) * sceneDeg / s);
  let radius = 2;
  while (radius < SPRITE_MAX && haloAt(radius) > SPRITE_FLOOR) radius *= 1.5;
  return { corePeak, shown, sigma, rest, s, amp, haloAt, cover: corePeak / (corePeak + 1), radius: Math.max(Math.min(radius, SPRITE_MAX), 3 * sigma) };
}

const f = (x) => x.toPrecision(8);
/** GLSL: haloPsf (sr^-1) at theta degrees for the OBSERVER. */
export const PSF_GLSL = `
float signalColour(vec3 c) {
  float hi = max(c.r, max(c.g, c.b)), lo = min(c.r, min(c.g, c.b));
  return smoothstep(0.6, 0.9, hi > 0.0 ? 1.0 - lo / hi : 0.0);
}
float corePeakFor(vec3 c) { return mix(${CORE_PEAK.toFixed(1)}, ${CORE_PEAK_SATURATED.toFixed(1)}, signalColour(c)); }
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
out vec4 v_core; out vec4 v_halo; out vec3 v_spr;
// The exposure a point light is seen at (pointExposure above): the frame's rule at the luminance the light's own
// retinal patch adapts to.
float pointExposure(float E, float k) {
  float hi = ${f(KEY.photopic)} / k, lo = ${f(KEY.scotopic)} / k;
  float Lf = hi >= ${f(KEY.photopicL)} ? hi : lo <= ${f(KEY.scotopicL)} ? lo
    : ${f(KEY.scotopicL)} * exp(log(k * ${f(KEY.scotopicL / KEY.scotopic)}) / ${f(Math.log(KEY.photopic / KEY.scotopic) / Math.log(KEY.photopicL / KEY.scotopicL) - 1)});
  float L = Lf + ${f(POOL)} * max(E, 0.0);
  float t = clamp(log(L / ${f(KEY.scotopicL)}) / ${f(Math.log(KEY.photopicL / KEY.scotopicL))}, 0.0, 1.0);
  return min(k, ${f(KEY.scotopic)} * pow(${f(KEY.photopic / KEY.scotopic)}, t) / L);
}
float pointSprite(float E, vec3 colour) {
  // The core is laid out over the pixel's angle at the viewer's eye, or the scene's own where the view magnifies
  // (spritePixelDeg); the halo keeps the scene's angle.
  float pixRad = min(misc.y, ${f(VIEWER_PIXEL_DEG * Math.PI / 180)} / misc.z), pixDeg = misc.y * 57.29578;
  // The core's width: CORE_SIGMA of a CSS pixel ([W3C]: a fixed angle at the viewing distance), so the point is the
  // same size on a phone at 3x as on a desktop at 1x, and never under 0.6 of a scene pixel (antialiasing).
  float sigma0 = max(0.6, 0.42 * misc.z);
  float b = E * pointExposure(E, exposure());
  // All of the light in the core, up to what the display shows; the halo is the glare of the rest (see the top).
  float corePeak = b / (6.2831853 * sigma0 * sigma0 * pixRad * pixRad);
  float cmax = max(colour.r, max(colour.g, colour.b));
  float limit = corePeakFor(colour) / max(cmax, 1e-6);
  // Brighter than the display shows: wider, not clipped, as far as the eye's blur disc (EYE_CORE_DEG).
  float sigmaMax = max(sigma0, ${f(EYE_CORE_DEG)} / pixDeg);
  float grow = min(max(corePeak / limit, 1.0), (sigmaMax / sigma0) * (sigmaMax / sigma0));
  float sigma = sigma0 * sqrt(grow);
  float shown = min(corePeak / grow, limit);
  // A white past the display's limit clips to white, channel by channel; a signal keeps its colour (signalColour).
  float drive = min(corePeak, limit * mix(${WHITE_OVERDRIVE.toFixed(1)}, 1.0, signalColour(colour)));
  v_core = vec4(min(colour * max(drive, shown), vec3(limit * cmax)), sigma);
  float p1 = haloPsf(pixDeg), h0 = b * (1.0 - shown * grow / max(corePeak, 1e-30)) * p1;
  float s = h0 > ${HALO_PEAK.toFixed(2)} ? pow(h0 / ${HALO_PEAK.toFixed(2)}, 1.0 / 6.0) : 1.0;
  float amp = min(h0, ${HALO_PEAK.toFixed(2)}) / haloPsf(pixDeg / s);
  v_halo = vec4(colour * amp, s);
  float radius = 2.0;
  for (int i = 0; i < 8; i++) { if (amp * cmax * haloPsf(radius * pixDeg / s) <= ${SPRITE_FLOOR}) break; radius *= 1.5; }
  radius = max(min(radius, ${SPRITE_MAX.toFixed(1)}), 3.0 * sigma);
  v_spr = vec3(2.0 * radius, pixDeg, corePeak * cmax / (corePeak * cmax + 1.0));
  return 2.0 * radius;
}
`;
/** GLSL for the sprite's fragment shader (needs PSF_GLSL and COMMON_GLSL's finish). */
export const SPRITE_FS_GLSL = `
${PSF_GLSL}
in vec4 v_core; in vec4 v_halo; in vec3 v_spr;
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
/** How much of what is behind it the core replaces (see EYE_CORE_DEG): for blending ONE, ONE_MINUS_SRC_ALPHA. */
float pointSpriteCover() {
  vec2 q = (gl_PointCoord - 0.5) * v_spr.x;
  return v_spr.z * exp(-0.5 * dot(q, q) / (v_core.a * v_core.a));
}
`;
