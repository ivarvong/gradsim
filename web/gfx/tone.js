// From scene light to display: exposure, adaptation, tone curve, sRGB, scotopic shift. Pure; the GLSL below
// is the same arithmetic for the composite pass.
//
// Sources:
//   [PBRN] Khronos, "PBR Neutral" tone mapper specification (2024), github.com/KhronosGroup/ToneMapping.
//   [SRGB] IEC 61966-2-1:1999, the sRGB transfer function.
//   [CIE]  CIE 191:2010, Recommended System for Mesopic Photometry: photopic above 5 cd/m2, scotopic below 0.005.
//   [KMS]  Krawczyk, Myszkowski and Seidel (2005), "Perceptual effects in real-time tone mapping", SCCG:
//          temporal adaptation constants (rods 0.4 s, cones 0.1 s), rod sensitivity sigma(Y) = 0.04 / (0.04 + Y),
//          and the scotopic blue shift colour (1.05, 0.97, 1.27).
//   [ISO]  ISO 2720:1974, incident-light metering against an 18 % grey reflector.
// Values not taken from these are marked CHOSEN.

/** Reflectance of the mid-grey card an incident-light meter exposes for [ISO]. */
export const MID_GREY = 0.18;

/** The tone curve [PBRN]: identity in the dark and mid-tones, a soft shoulder above 0.76, hue kept, highlights desaturated. */
export function neutral([r, g, b]) {
  const start = 0.8 - 0.04, desaturation = 0.15;
  const x = Math.min(r, g, b);
  const offset = x < 0.08 ? x - 6.25 * x * x : 0.04;
  r -= offset; g -= offset; b -= offset;
  const peak = Math.max(r, g, b);
  if (peak < start) return [r, g, b];
  const d = 1 - start, newPeak = 1 - d * d / (peak + d - start);
  const s = newPeak / peak, w = 1 - 1 / (desaturation * (peak - newPeak) + 1);
  return [r, g, b].map((c) => c * s * (1 - w) + newPeak * w);
}

/**
 * The tone curve with its toe scaled by `toe` (0 to 1). [PBRN]'s toe subtracts up to 0.04 (a flare allowance) and
 * maps values under 0.08 quadratically, which crushes a scene whose mean sits at a night key of 0.03 to 0.006 (sRGB
 * 18/255: a moonlit field shows black). A dark-adapted eye has no such crush: as rods take over, contrast sensitivity
 * falls and shadows read as low-contrast grey, not black (Thompson, Shirley and Ferwerda 2002, "A spatial
 * post-processing algorithm for images of night scenes", JGT 7(1)). So the toe is scaled by cone dominance,
 * 1 - rodSensitivity of the adapted luminance [KMS]: the full [PBRN] curve by day (neutral() exactly), almost none
 * in moonlight. Monotonic for every toe in [0, 1].
 */
export function neutralToe([r, g, b], toe) {
  const start = 0.8 - 0.04, desaturation = 0.15;
  const x = Math.min(r, g, b);
  const offset = toe * (x < 0.08 ? x - 6.25 * x * x : 0.04);
  r -= offset; g -= offset; b -= offset;
  const peak = Math.max(r, g, b);
  if (peak < start) return [r, g, b];
  const d = 1 - start, newPeak = 1 - d * d / (peak + d - start);
  const s = newPeak / peak, w = 1 - 1 / (desaturation * (peak - newPeak) + 1);
  return [r, g, b].map((c) => c * s * (1 - w) + newPeak * w);
}
/**
 * The toe's strength for an exposure: cone dominance, 1 - rodSensitivity [KMS], at the luminance the night key shows
 * (KEY.scotopic / exposure, the adapted luminance once the key has fallen to it): 1.00 by day, 0.88 at civil dusk's
 * exposure, about 0.14 at the dark-adaptation limit.
 */
export const toeFor = (exposure) => 1 - 0.04 / (0.04 + KEY.scotopic / Math.max(exposure, 1e-9));

/** sRGB encoding of a linear value in [0, 1] [SRGB]. */
export const srgb = (x) => (x <= 0.0031308 ? 12.92 * x : 1.055 * Math.pow(x, 1 / 2.4) - 0.055);

/**
 * The display value the scene's mid-grey is placed at, for the adapted luminance `L` (cd/m2) of a mid-grey
 * surface. In photopic vision a grey card shows as mid-grey (0.18); in scotopic vision the world looks darker,
 * not just noisier, so the key falls, log-linearly through the mesopic range [CIE], to 0.03 (CHOSEN: the
 * darkest key at which moonlit ground still reads on a phone screen).
 */
export const KEY = { photopicL: 5, scotopicL: 0.005, photopic: MID_GREY, scotopic: 0.03 };
export function displayKey(L) {
  const t = Math.min(1, Math.max(0, (Math.log10(Math.max(L, 1e-9)) - Math.log10(KEY.scotopicL)) / (Math.log10(KEY.photopicL) - Math.log10(KEY.scotopicL))));
  return KEY.scotopic * Math.pow(KEY.photopic / KEY.scotopic, t);
}

/**
 * Largest exposure (display value per cd/m2), CHOSEN: the limit of dark adaptation. Without it a moonless night
 * would be metered up to grey and a suburban sky glow (0.002 to 0.01 cd/m2) would show as a pale sky.
 */
export const MAX_EXPOSURE = 4.5;

/**
 * The mean reflectance the meter assumes the landscape has, CHOSEN: 0.13. The visible albedo of this
 * late-autumn landscape of leafless woods, dormant grass and roofs (terrain.js materials) is nearer 0.10.
 * Incident metering [ISO] assumes 0.18; exposing a darker landscape at 0.18 leaves it dark, so this is a
 * photographer's exposure compensation, +0.47 EV, short of the full +0.85 so that the sky near the Sun keeps detail.
 */
export const SCENE_REFLECTANCE = 0.13;
/**
 * Exposure (display value per cd/m2 of scene luminance) for a horizontal illuminance `E` in lux at the eye:
 * incident metering [ISO]. A Lambertian surface of the scene's mean reflectance under E has luminance
 * SCENE_REFLECTANCE E / pi; it is shown at displayKey of that luminance (0.18 by day).
 */
export function exposureFor(E) {
  const L = SCENE_REFLECTANCE * Math.max(E, 1e-9) / Math.PI;
  return Math.min(displayKey(L) / L, MAX_EXPOSURE);
}

/**
 * What the view adds to incident metering. The eye adapts to the luminance of what it looks at as well as to the light
 * falling on it: the log-average luminance of the field is the adapting luminance in photographic tone reproduction
 * (Reinhard et al. 2002, "Photographic tone reproduction for digital images", SIGGRAPH, eq. 1). Looking into a
 * bright sky (towards a low Sun) the field is brighter than the landscape incident metering assumes, and the image
 * would clip; so the exposure is lowered towards what the field asks for, by VIEW_WEIGHT of the difference in log
 * space beyond VIEW_ALLOWANCE stops (an ordinary clear sky's excess over the landscape, kept), never raised above
 * incident metering and never by more than VIEW_LIMIT stops (all CHOSEN: the landscape stays readable, the sky near
 * the Sun keeps its colour).
 * `incident`: exposure from incident metering. `logAverage`: the view's log-average luminance (cd/m2, natural log mean).
 */
export const VIEW_WEIGHT = 0.7, VIEW_LIMIT = 2, VIEW_ALLOWANCE = 1.2;
export function viewExposure(incident, logAverageL) {
  const field = displayKey(logAverageL) / Math.max(logAverageL, 1e-9);
  const stops = Math.min(0, Math.log2(field / incident) + VIEW_ALLOWANCE) * VIEW_WEIGHT;
  return incident * Math.pow(2, Math.max(stops, -VIEW_LIMIT));
}

/** Rod sensitivity at luminance Y in cd/m2 [KMS]: 1 in the dark, 0 in daylight. */
export const rodSensitivity = (Y) => 0.04 / (0.04 + Math.max(Y, 0));

/** Adaptation time constant in seconds at luminance Y [KMS]: rods 0.4 s, cones 0.1 s, mixed by rod sensitivity. */
export const adaptationTime = (Y) => { const s = rodSensitivity(Y); return s * 0.4 + (1 - s) * 0.1; };

/**
 * One step of temporal adaptation: the exposure moves towards `target` exponentially in log space with the
 * time constant for the luminance being adapted to. `previous` null or a jump of more than `snapStops`
 * (a time change from the menu, a reset) adapts at once.
 */
export function adapt(previous, target, dt, Y, snapStops = 4) {
  if (!(previous > 0) || Math.abs(Math.log2(target / previous)) > snapStops) return target;
  const a = 1 - Math.exp(-Math.max(dt, 0) / adaptationTime(Y));
  return Math.exp(Math.log(previous) + (Math.log(target) - Math.log(previous)) * a);
}

/** GLSL for the composite pass: the same tone curve, encoding and scotopic shift as above. */
export const TONE_GLSL = `
vec3 neutralTone(vec3 color) {
  const float start = 0.8 - 0.04; const float desaturation = 0.15;
  float x = min(color.r, min(color.g, color.b));
  float offset = x < 0.08 ? x - 6.25 * x * x : 0.04;
  color -= offset;
  float peak = max(color.r, max(color.g, color.b));
  if (peak < start) return color;
  const float d = 1.0 - start;
  float newPeak = 1.0 - d * d / (peak + d - start);
  color *= newPeak / peak;
  float g = 1.0 - 1.0 / (desaturation * (peak - newPeak) + 1.0);
  return mix(color, vec3(newPeak), g);
}
// neutralTone with its toe scaled (tone.js neutralToe): full by day, almost none for a dark-adapted eye.
vec3 neutralToneToe(vec3 color, float toe) {
  const float start = 0.8 - 0.04; const float desaturation = 0.15;
  float x = min(color.r, min(color.g, color.b));
  float offset = toe * (x < 0.08 ? x - 6.25 * x * x : 0.04);
  color -= offset;
  float peak = max(color.r, max(color.g, color.b));
  if (peak < start) return color;
  const float d = 1.0 - start;
  float newPeak = 1.0 - d * d / (peak + d - start);
  color *= newPeak / peak;
  float g = 1.0 - 1.0 / (desaturation * (peak - newPeak) + 1.0);
  return mix(color, vec3(newPeak), g);
}
float toeFor(float exposure) { return 1.0 - 0.04 / (0.04 + ${KEY.scotopic.toFixed(3)} / max(exposure, 1e-9)); }
vec3 srgbEncode(vec3 c) {
  c = clamp(c, 0.0, 1.0);
  return mix(12.92 * c, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
}
// Scotopic vision [KMS]: as rods take over, colour fades to their luminance with a blue shift. 'exposed' is the
// pre-exposed colour, 'exposure' the factor it was exposed by, so its luminance in cd/m2 is recovered.
// Applied at half of [KMS]'s strength (CHOSEN): at full strength twilight scenes turned violet on screen.
vec3 scotopic(vec3 exposed, float exposure) {
  float Y = dot(exposed, vec3(0.2126, 0.7152, 0.0722));
  float s = 0.5 * 0.04 / (0.04 + Y / exposure);
  return mix(exposed, Y * vec3(1.05, 0.97, 1.27), s);
}
// Interleaved gradient noise (Jimenez 2014, "Next Generation Post Processing in Call of Duty: Advanced Warfare"):
// one 8-bit step of noise before quantisation removes banding in the sky's gradients.
float ign(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }
`;
