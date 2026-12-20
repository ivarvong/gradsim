// From scene light to display: exposure, adaptation, tone curve, sRGB, scotopic shift. Pure; the GLSL below
// is the same arithmetic for the composite pass.
//
// Sources:
//   [AGX]  T. Sobotka, AgX (2022), github.com/sobotka/AgX: the inset and outset matrices and the log range; the view
//          transform Blender has shipped as its default since 4.0.
//   [AGX3] three.js AgXToneMapping (after B. Wrensch, "Minimal AgX implementation", 2023): the Rec. 2020 form and the
//          sixth-order polynomial fit of the sigmoid.
//   [SRGB] IEC 61966-2-1:1999, the sRGB transfer function.
//   [CIE]  CIE 191:2010, Recommended System for Mesopic Photometry: photopic above 5 cd/m2, scotopic below 0.005.
//   [KMS]  Krawczyk, Myszkowski and Seidel (2005), "Perceptual effects in real-time tone mapping", SCCG:
//          temporal adaptation constants (rods 0.4 s, cones 0.1 s), rod sensitivity sigma(Y) = 0.04 / (0.04 + Y),
//          and the scotopic blue shift colour (1.05, 0.97, 1.27).
//   [ISO]  ISO 2720:1974, incident-light metering against an 18 % grey reflector.
// Values not taken from these are marked CHOSEN.

/** Reflectance of the mid-grey card an incident-light meter exposes for [ISO]. */
export const MID_GREY = 0.18;

// AgX's matrices [AGX]: into its working primaries (Rec. 2020, then the inset that draws saturated colours towards the
// achromatic axis so they leave by it when they are bright) and back out; the products are written into the GLSL too.
const mul3 = (A, B) => A.map((r) => [0, 1, 2].map((j) => r[0] * B[0][j] + r[1] * B[1][j] + r[2] * B[2][j]));
const AGX_IN = mul3(
  [[0.856627153315983, 0.0951212405381588, 0.0482516061458583], [0.137318972929847, 0.761241990602591, 0.101439036467562], [0.11189821299995, 0.0767994186031903, 0.811302368396859]],
  [[0.6274, 0.3293, 0.0433], [0.0691, 0.9195, 0.0113], [0.0164, 0.0880, 0.8956]]);
const AGX_OUT = mul3(
  [[1.6605, -0.5876, -0.0728], [-0.1246, 1.1329, -0.0083], [-0.0182, -0.1006, 1.1187]],
  [[1.1271005818144368, -0.11060664309660323, -0.016493938717834573], [-0.1413297634984383, 1.157823702216272, -0.016493938717834257], [-0.14132976349843826, -0.11060664309660294, 1.2519364065950405]]);
/** AgX's range: stops under and over a display value of 1 that the curve holds (16.5 in all; mid-grey is 10 above the foot). */
export const AGX_EV = [-12.47393, 4.026069];
/**
 * The frame's look over the base curve, by day (CHOSEN on GPU frames against photographs, 12 December 2026): contrast
 * about the curve's mid-point (the slope there, as a power on v / (1 - v)), and saturation. Both scale with `look`.
 */
export const LOOK = { contrast: 1.45, saturation: 1.35 };
const agxSigmoid = (x) => { const x2 = x * x, x4 = x2 * x2; return 15.5 * x4 * x2 - 40.14 * x4 * x + 31.96 * x4 - 6.868 * x2 * x + 0.4298 * x2 + 0.1191 * x - 0.00232; };
const clamp01 = (x) => Math.min(1, Math.max(0, x));
/**
 * The tone curve: AgX [AGX] with the day's look. Scene-linear in (display mid-grey 0.18), display-linear out.
 *   1. into AgX's inset primaries; 2. log2, over AGX_EV, to 0..1; 3. the sigmoid (a sixth-order fit [AGX3]): a toe that
 *   does not crush, a straight middle, a shoulder that reaches white 4 stops over it, so nothing in the frame clips
 *   and a bright colour goes to white through its own hue; 4. the look (LOOK x `look`, 0 to 1): contrast as
 *   v^p / (v^p + (1 - v)^p), which keeps black, the mid-point and white, and saturation about the luminance;
 *   5. out of the inset primaries and the curve's 2.2 power.
 * `look` is the cone dominance (toeFor): 1 by day, almost 0 for a dark-adapted eye, whose night has no extra contrast
 * and little colour (Thompson, Shirley and Ferwerda 2002, "A spatial post-processing algorithm for images of night
 * scenes", JGT 7(1)). Monotonic along the grey axis for every look in [0, 1] (to the fit's 5e-6 at its very top).
 * Before 12 December 2026 this was Khronos PBR Neutral, which is made to leave product colours as they are: no
 * contrast, and a toe that subtracts up to 0.04 (a flare allowance), which put a sunlit summer canopy (0.07) at 0.03.
 */
export function filmic(c, look = 1) {
  const p = 1 + (LOOK.contrast - 1) * look, sat = 1 + (LOOK.saturation - 1) * look;
  let v = AGX_IN.map((r) => clamp01(agxSigmoid(clamp01((Math.log2(Math.max(r[0] * c[0] + r[1] * c[1] + r[2] * c[2], 1e-10)) - AGX_EV[0]) / (AGX_EV[1] - AGX_EV[0])))));
  v = v.map((x) => { const a = Math.pow(x, p), b = Math.pow(1 - x, p); return a / (a + b); });
  const y = 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2];
  v = v.map((x) => y + (x - y) * sat);
  return AGX_OUT.map((r) => Math.pow(clamp01(r[0] * v[0] + r[1] * v[1] + r[2] * v[2]), 2.2));
}
/**
 * The look's strength for an exposure: cone dominance, 1 - rodSensitivity [KMS], at the luminance the night key shows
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
 * The mean reflectance the meter assumes the landscape has, CHOSEN: 0.115 (0.13 before 12 December 2026; 0.10 was
 * tried on frames and washed the golden hour out). The visible albedo of this
 * late-autumn landscape of leafless woods, dormant grass and roofs (terrain.js materials) is nearer 0.10.
 * Incident metering [ISO] assumes 0.18; exposing a darker landscape at 0.18 leaves it dark, so this is a
 * photographer's exposure compensation, +0.65 EV, short of the full +0.85 so that the sky near the Sun keeps detail.
 */
export const SCENE_REFLECTANCE = 0.115;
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
// The tone curve (tone.js filmic: AgX with the day's look), the same arithmetic.
vec3 filmicTone(vec3 color, float look) {
  const mat3 IN = mat3(${AGX_IN[0][0].toFixed(7)}, ${AGX_IN[1][0].toFixed(7)}, ${AGX_IN[2][0].toFixed(7)}, ${AGX_IN[0][1].toFixed(7)}, ${AGX_IN[1][1].toFixed(7)}, ${AGX_IN[2][1].toFixed(7)}, ${AGX_IN[0][2].toFixed(7)}, ${AGX_IN[1][2].toFixed(7)}, ${AGX_IN[2][2].toFixed(7)});
  const mat3 OUT = mat3(${AGX_OUT[0][0].toFixed(7)}, ${AGX_OUT[1][0].toFixed(7)}, ${AGX_OUT[2][0].toFixed(7)}, ${AGX_OUT[0][1].toFixed(7)}, ${AGX_OUT[1][1].toFixed(7)}, ${AGX_OUT[2][1].toFixed(7)}, ${AGX_OUT[0][2].toFixed(7)}, ${AGX_OUT[1][2].toFixed(7)}, ${AGX_OUT[2][2].toFixed(7)});
  vec3 x = clamp((log2(max(IN * color, 1e-10)) - (${AGX_EV[0].toFixed(5)})) / ${(AGX_EV[1] - AGX_EV[0]).toFixed(5)}, 0.0, 1.0);
  vec3 x2 = x * x, x4 = x2 * x2;
  vec3 v = clamp(15.5 * x4 * x2 - 40.14 * x4 * x + 31.96 * x4 - 6.868 * x2 * x + 0.4298 * x2 + 0.1191 * x - 0.00232, 0.0, 1.0);
  float p = 1.0 + ${(LOOK.contrast - 1).toFixed(4)} * look;
  vec3 a = pow(v, vec3(p)), b = pow(1.0 - v, vec3(p));
  v = a / (a + b);
  float y = dot(v, vec3(0.2126, 0.7152, 0.0722));
  v = y + (v - y) * (1.0 + ${(LOOK.saturation - 1).toFixed(4)} * look);
  return pow(clamp(OUT * v, 0.0, 1.0), vec3(2.2));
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
