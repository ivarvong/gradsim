// What totality adds to a geometric eclipse (scene.js solarDiscCovered): the corona, the chromosphere and
// prominences, Baily's beads from a rough lunar limb, and the umbral sky.
//
// The corona's radial fall is Baumbach's (1937): a steep inner K-corona (r^-7 and r^-16, most of the light within
// about one solar radius of the limb) plus an outer fall between r^-2.5 and r^-3 (van de Hulst 1950, "On the polar
// rays of the corona", BAN 11; November and Koutchmy 1996 give a mean near r^-2.7). Brightness is in units of 10^-6
// of the photosphere's mean luminance, which integrates to a few tenths of a lux. Streamers are many octaves of
// date-seeded noise in position angle, stretched along radius, so the same day always draws the same fine rays
// rather than a handful of wide lobes. Polar plumes are the same field falling faster toward the seed's poles.
//
// The lunar limb is not a circle: relief of a few kilometres is a few arcseconds, a few thousandths of the Moon's
// radius (the scale of Watts's limb charts). It is fixed to position angle, not to the date. Where that rough limb
// crosses the photosphere the uncovered points are Baily's beads; the last of them, with a spike, is the diamond ring.
// The chromosphere is a few thousand kilometres (about 0.003 to 0.008 of a solar radius) and pink; a magnitude-1.06
// eclipse covers it at mid-totality and leaves it at second and third contact. Prominences reach higher, so the
// tallest still stand out of a deep eclipse.
//
// The umbral sky is deep twilight overhead and a 360-degree orange horizon: the line of sight at low elevation still
// meets sunlit air outside the umbra. Its horizontal illuminance is civil-twilight order (a few to about 15 lux; the
// American Meteorological Society's Glossary quotes about 3 lux at the end of civil twilight). It fades in only past
// 97 percent coverage, so a deep partial stays dim daylight.
import { solarDiscCovered } from "../scene.js";

const RAD = Math.PI / 180;
const LUM = (c) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];

/** 10^-6 of the mean photosphere at one solar radius. */
export const CORONA_LIMB = 1e-6;
export const CORONA_INDEX_LO = 2.5;
export const CORONA_INDEX_HI = 3;

/** A unit float from a UTC instant, constant through one calendar day and different the next. */
export function eclipseSeed(utcMs) {
  const d = new Date(utcMs);
  const day = d.getUTCFullYear() * 372 + (d.getUTCMonth() + 1) * 31 + d.getUTCDate();
  let h = day >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x7feb352d);
  h = Math.imul(h ^ (h >>> 15), 0x846ca68b);
  h = (h ^ (h >>> 16)) >>> 0;
  return h / 4294967296;
}

/** Unit hash of an integer bin and a salt. The same pair always gives the same value in [0, 1). */
function hash01(i, salt) {
  let n = Math.imul((i + Math.floor(salt * 4096)) | 0, 0x9e3779b1);
  n = Math.imul(n ^ (n >>> 16), 0x7feb352d);
  n = Math.imul(n ^ (n >>> 15), 0x846ca68b);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}

/** Value noise on the circle: `bins` samples, smooth, periodic in angle. */
function circleNoise(angle, bins, salt) {
  const b = bins | 0;
  const x = angle / (Math.PI * 2) * b;
  const i0 = Math.floor(x), f = x - i0, u = f * f * (3 - 2 * f);
  const h = (i) => hash01(((i % b) + b) % b, salt);
  return h(i0) * (1 - u) + h(i0 + 1) * u;
}

/**
 * Streamer weight in [0, 1] at a position angle and radius. Several octaves of seeded angular noise, the higher
 * ones finer; the sample angle drifts slowly with log(rho), so a feature is a radial ray rather than a blob.
 * The same seed, angle and radius always give the same weight.
 */
export function streamer(angleRad, seed, rho = 1.5) {
  const radial = Math.log(Math.max(rho, 1));
  const octaves = [[7, 0.15], [15, 0.35], [31, 0.85], [63, 0.75], [127, 0.40]];
  let n = 0, s = 0;
  for (let o = 0; o < octaves.length; o++) {
    const [bins, amp] = octaves[o];
    n += amp * circleNoise(angleRad + radial * (0.12 + 0.04 * o), bins, seed * 997 + o * 19);
    s += amp;
  }
  return n / s;
}

/** Hermite fade, 1 inside 8 solar radii and 0 past 14, so the outer corona thins out instead of ending on a ring. */
function coronaFade(rho) {
  if (rho <= 8) return 1;
  if (rho >= 14) return 0;
  const t = (rho - 8) / 6;
  return 1 - t * t * (3 - 2 * t);
}

/**
 * Corona structure in units of 10^-6 of the mean photosphere: Baumbach's inner terms, tight to the limb, and an
 * outer fall between r^-2.5 and r^-3 that is a little slower along a bright ray and faster toward the poles.
 */
function coronaProfile(rho, angleRad, seed) {
  const field = streamer(angleRad, seed, rho);
  const pole = Math.abs(Math.cos(angleRad - seed * Math.PI * 2));
  const n = CORONA_INDEX_LO + (CORONA_INDEX_HI - CORONA_INDEX_LO) * (1 - field) + 0.9 * pole * pole;
  const outer = 0.0532 * (0.18 + 1.65 * field) * rho ** -n;
  const inner = (0.70 * rho ** -7 + 2.565 * rho ** -16) * (0.92 + 0.16 * field);
  const plumes = pole ** 3 * circleNoise(angleRad, 90, seed * 997 + 8) * Math.exp(-(rho - 1) * 2.4) * 0.06;
  return outer + inner + plumes;
}

/**
 * Corona luminance (cd/m²) at `rho` solar radii from the centre and position angle `angleRad`.
 * `meanL` is the photosphere's mean luminance. Zero inside the photosphere, where the disc shader draws.
 */
export function coronaLuminance(rho, angleRad, seed, meanL) {
  if (!(rho > 1) || !(meanL > 0)) return 0;
  const fade = coronaFade(rho);
  if (fade <= 0) return 0;
  return meanL * CORONA_LIMB * coronaProfile(rho, angleRad, seed) * fade;
}

/** Mean photosphere luminance (cd/m²) from the beam's illuminance and the disc's angular radius. */
export function meanSolarLuminance(illuminanceLux, sunRadiusRad) {
  return illuminanceLux / (Math.PI * sunRadiusRad * sunRadiusRad);
}

/**
 * Corona illuminance (lux) at the eye, integrated from the limb out to 8 solar radii.
 * `sunRadiusRad` is the photosphere's angular radius.
 */
export function coronaIlluminance(seed, meanL, sunRadiusRad) {
  let e = 0;
  const nR = 48, nA = 36, rhoMax = 8;
  for (let i = 0; i < nR; i++) {
    const rho = 1 + (rhoMax - 1) * (i + 0.5) / nR, dr = (rhoMax - 1) / nR;
    for (let j = 0; j < nA; j++) {
      const th = 2 * Math.PI * (j + 0.5) / nA, dth = 2 * Math.PI / nA;
      e += coronaLuminance(rho, th, seed, meanL) * sunRadiusRad * sunRadiusRad * rho * dr * dth;
    }
  }
  return e;
}

/** Lunar limb radius, as a fraction of the mean radius, added at a position angle. A few arcseconds. */
export function limbRelief(angleRad) {
  return 0.0016 * Math.sin(3 * angleRad) + 0.0011 * Math.sin(5 * angleRad + 1.2)
    + 0.0008 * Math.sin(8 * angleRad + 2.1) + 0.0005 * Math.sin(13 * angleRad + 0.4);
}

/** Prominence height in solar radii at a position angle. The tallest exceed a magnitude-1.06 eclipse. */
export function prominenceHeight(angleRad) {
  const peaks = [[0.8, 1.15], [2.2, 0.55], [3.6, 0.85], [5.0, 0.28], [5.8, 0.62]];
  let h = 0;
  for (const [a, ht] of peaks) {
    const d = Math.atan2(Math.sin(angleRad - a), Math.cos(angleRad - a));
    h = Math.max(h, ht * Math.exp(-0.5 * (d / 0.010) ** 2));
  }
  return h;
}

/**
 * True when the pink chromosphere (about 0.008 solar radii) is not covered by the mean lunar limb.
 * Mid-totality of a deep eclipse covers it; second and third contact expose it.
 */
export function chromosphereExposed(sepRad, sunR, moonR) {
  if (!(sunR > 0) || sepRad >= sunR + moonR) return false;
  const inner = Math.abs(moonR - sunR);
  return Math.abs(sepRad - inner) / sunR < 0.012;
}

/** 0 until 97 percent of the disc is covered, 1 at totality. A deep partial stays daylight. */
export function umbraWeight(covered) {
  const t = Math.min(1, Math.max(0, (covered - 0.97) / 0.03));
  return t * t * (3 - 2 * t);
}

// Umbral sky radiance. A white-yellow core about half a degree high, a thin amber
// fringe, then a cool blue-white shoulder. The zenith stays near black here: the
// navy a cockpit photograph shows is a display floor in the sky shader, not extra
// lux. The glow is under a degree, so the bright band stays a thin line. The
// luminance is set so the horizontal illuminance stays between 6 and 15 lux.
const UMBRA_ZENITH = [0.75, 0.82, 0.92];
const UMBRA_HORIZON = [0.62, 0.78, 1.0];
const UMBRA_CORE = [1.0, 0.97, 0.86];
const UMBRA_AMBER = [1.0, 0.46, 0.14];
const UMBRA_ZENITH_L = 0.12;
const UMBRA_HORIZON_L = 2600;
const UMBRA_CORE_L = 7800;
const UMBRA_AMBER_L = 700;
const UMBRA_GLOW = 0.95 * RAD;
const UMBRA_CORE_W = 0.50 * RAD;
const UMBRA_AMBER_W = 0.18 * RAD;
const UMBRA_DOME = 30 * RAD;
// The floor is the whole dome. It is dim enough to display black. The lux is in the band.
const UMBRA_FLOOR = 1.0;

function lumColor(rgb, L) {
  const y = LUM(rgb);
  return rgb.map((c) => c / y * L);
}
export const UMBRA_ZENITH_RGB = lumColor(UMBRA_ZENITH, UMBRA_ZENITH_L);
export const UMBRA_HORIZON_RGB = lumColor(UMBRA_HORIZON, UMBRA_HORIZON_L);
export const UMBRA_CORE_RGB = lumColor(UMBRA_CORE, UMBRA_CORE_L);
const AMBER_RGB = lumColor(UMBRA_AMBER, UMBRA_AMBER_L);
const ZENITH_RGB = UMBRA_ZENITH_RGB;
const HORIZON_RGB = UMBRA_HORIZON_RGB;
const CORE_RGB = UMBRA_CORE_RGB;

/** Umbral sky radiance (cd/m², linear sRGB) at an elevation in radians. Below the horizon it holds the horizon value. */
export function umbraRadiance(elRad) {
  const el = Math.max(elRad, 0);
  const core = Math.exp(-el / UMBRA_CORE_W);
  const glow = Math.exp(-el / UMBRA_GLOW);
  const dome = Math.exp(-el / UMBRA_DOME);
  const amber = Math.exp(-el / UMBRA_AMBER_W) * (1 - core);
  const blue = ZENITH_RGB.map((c) => c * (UMBRA_FLOOR + (1 - UMBRA_FLOOR) * dome));
  const band = HORIZON_RGB.map((c, i) => c + (CORE_RGB[i] - c) * core);
  return blue.map((c, i) => c + (band[i] - c) * glow + AMBER_RGB[i] * amber);
}

/**
 * Exposure ceiling while the eye is in the umbra. Incident metering of a few lux would open the iris until the
 * zenith displayed as mid-blue and the horizon clipped to white. Totality lasts minutes, not the half hour of
 * full dark adaptation. The cap is taken from the horizon core, so that channel sits on the tone curve's shoulder
 * and the zenith, which is already near black, stays there.
 */
export const UMBRA_EXPOSURE_CAP = 1.15 / Math.max(...umbraRadiance(0));

function integrateUmbra() {
  const n = 256, e = [0, 0, 0];
  for (let i = 0; i < n; i++) {
    const el = (Math.PI / 2) * (i + 0.5) / n, d = (Math.PI / 2) / n;
    const L = umbraRadiance(el), g = Math.sin(el) * Math.cos(el) * d * 2 * Math.PI;
    for (let k = 0; k < 3; k++) e[k] += L[k] * g;
  }
  return e;
}

/** Horizontal illuminance (lux, linear sRGB) of the umbral sky. Constant. */
export const UMBRA_HORIZONTAL = integrateUmbra();

/**
 * Fraction of the solar disc still open at a scene point `p`. `eye`, `sunDir` and `moonDir` are the same axes;
 * `moonDist` and `moonRadiusM` are metres; `sunRadiusRad` is the Sun's angular radius at the eye.
 * The Moon's parallax is what moves the shadow: a point on the shadow axis sees the discs concentric.
 */
export function eclipseOpenAt(p, eye, sunDir, moonDir, moonDist, moonRadiusM, sunRadiusRad) {
  if (!(moonDist > 0) || !(moonRadiusM > 0) || !(sunRadiusRad > 0)) return 1;
  const toM = [eye[0] + moonDir[0] * moonDist - p[0], eye[1] + moonDir[1] * moonDist - p[1], eye[2] + moonDir[2] * moonDist - p[2]];
  const dist = Math.hypot(toM[0], toM[1], toM[2]);
  const md = [toM[0] / dist, toM[1] / dist, toM[2] / dist];
  const sep = Math.acos(Math.max(-1, Math.min(1, md[0] * sunDir[0] + md[1] * sunDir[1] + md[2] * sunDir[2])));
  const mrad = Math.asin(Math.min(0.5, moonRadiusM / dist));
  return 1 - solarDiscCovered(sep / RAD, sunRadiusRad / RAD, mrad / RAD);
}

const glsl3 = (c) => c.map((x) => x.toFixed(5)).join(", ");

/** GLSL for the frame block: the same coverage, per scene point, and the beams that follow from it. */
export const ECLIPSE_GLSL = `
// Same curve as umbraRadiance: a white core, a thin amber fringe, a cool blue-white shoulder.
vec3 umbraSkyRad(float el) {
  float e = max(el, 0.0);
  float core = exp(-e / ${UMBRA_CORE_W.toFixed(6)});
  float glow = exp(-e / ${UMBRA_GLOW.toFixed(6)});
  float dome = exp(-e / ${UMBRA_DOME.toFixed(6)});
  float amber = exp(-e / ${UMBRA_AMBER_W.toFixed(6)}) * (1.0 - core);
  vec3 blue = vec3(${glsl3(UMBRA_ZENITH_RGB)}) * (${UMBRA_FLOOR.toFixed(4)} + ${(1 - UMBRA_FLOOR).toFixed(4)} * dome);
  vec3 band = mix(vec3(${glsl3(UMBRA_HORIZON_RGB)}), vec3(${glsl3(UMBRA_CORE_RGB)}), core);
  vec3 rad = mix(blue, band, glow) + vec3(${glsl3(AMBER_RGB)}) * amber;
  // Above the horizon this is umbraRadiance. Below it the white core is not a sky: the
  // ground draws there, and a full-white quad was showing through every gap as cream.
  if (el < 0.0) rad *= exp(el / 0.012);
  return rad;
}
// Air density relative to sea level (atmosphere.js airDensity). h is metres.
float airRhoM(float h) {
  float hk = max(h, 0.0) * 0.001;
  return hk <= 15.9 ? exp(-hk / 8.0) : 0.2971 * exp(-(hk - 11.0) / 6.34);
}
// Rayleigh limb from a high eye, cd/m². The column is the grazing air mass when the ray
// looks down (closest approach in front) and the vertical column above the eye when it
// looks up, so above the limb the sky is space and the limb itself is a thin blue line.
// Beta per metre is atmosphere.js rayleigh (per km) times 1e-3. The phase is 3/(16 pi)
// at a right angle to the Sun, times 133800 lux. The knee keeps that core a bright line
// under the twilight exposure: without it the optically thick limb floods several degrees.
vec3 rayleighLimb(float eyeH, float el) {
  float R = 6371000.0;
  float r = R + max(eyeH, 0.0);
  float column;
  if (el >= 0.0) {
    float Hs = eyeH > 15900.0 ? 6340.0 : 8000.0;
    column = airRhoM(eyeH) * Hs / max(sin(el), 0.2);
  } else {
    float ht = r * cos(el) - R;
    if (ht < 0.0) ht = 0.0;
    float Hs = ht > 15900.0 ? 6340.0 : 8000.0;
    column = airRhoM(ht) * sqrt(2.0 * 3.14159265 * r * Hs);
  }
  vec3 tau = vec3(5.802e-6, 1.3558e-5, 3.31e-5) * column;
  // The blue line is where the blue optical depth is a few units: just above
  // the geometric limb. Deeper is the ground; higher (tau falling through
  // one) is already space. A narrow Gaussian in log(tau) keeps that line
  // under a degree from 70 km, blue rather than the saturated white core.
  float tb = max(tau.b, 1e-6);
  // Wider than a one-degree line. The thickest column is white-cyan; the wings are deep blue.
  float line = exp(-pow(log(tb) - log(4.2), 2.0) * 0.85);
  float core = exp(-pow(log(tb) - log(9.0), 2.0) * 2.6);
  return mix(vec3(0.10, 0.28, 0.85), vec3(0.78, 0.94, 1.0), core) * line * 190.0;
}
// The metered umbral illuminance is a few lux, which is right for the sky and for the exposure cap.
// On a surface the tone curve's toe turns that into black. This scale lights the land and the airframe
// from the umbral sky only. It stays small so the ground under the cockpit reads dark grey, not a
// lit photograph. The altitude hole is black by eclipseFalloff, not by this.
const float UMBRA_SURFACE = 4.0;
float eclipseCoveredBias(vec3 p, float bias) {
  if (eclGeom.w < 0.5 || eclGeom.x < 1.0) return 0.0;
  // moonAt is where the sky placed the Moon. Falling back to the eye keeps a frame that has not set it.
  vec3 moonPos = dot(moonAt.xyz, moonAt.xyz) > 1.0 ? moonAt.xyz : eyeT.xyz + moonDir.xyz * eclGeom.x;
  vec3 toMoon = moonPos - p;
  float dist = length(toMoon);
  // The Moon exceeds the Sun by about 0.00024 rad at totality, which is below what acos(dot) can
  // tell apart in float32 (1 - cos of that angle is ~3e-8, under machine epsilon). The cross product
  // keeps the small angle, so the umbra stays a disc instead of per-pixel noise.
  vec3 md = toMoon * inversesqrt(max(dot(toMoon, toMoon), 1e-20));
  float sep = atan(length(cross(md, sunDir.xyz)), dot(md, sunDir.xyz));
  float mrad = asin(min(0.5, eclGeom.y / dist));
  float srad = sunDir.w;
  float R = srad, r = mrad, d = sep + bias;
  if (d >= R + r) return 0.0;
  if (d <= abs(R - r)) return r >= R ? 1.0 : (r * r) / (R * R);
  float R2 = R * R, r2 = r * r, d2 = d * d;
  float a = acos(clamp((d2 + R2 - r2) / (2.0 * d * R), -1.0, 1.0));
  float b = acos(clamp((d2 + r2 - R2) / (2.0 * d * r), -1.0, 1.0));
  float area = R2 * a + r2 * b - 0.5 * sqrt(max(0.0, (-d + r + R) * (d + r - R) * (d - r + R) * (d + r + R)));
  return clamp(area / (M_PI * R2), 0.0, 1.0);
}
float eclipseCovered(vec3 p) { return eclipseCoveredBias(p, 0.0); }
float eclipseOpen(vec3 p) {
  // Outside an eclipse this is exactly 1, and sunHere/skyHere do not call it.
  if (eclGeom.w < 0.5 || eclGeom.x < 1.0) return 1.0;
  return 1.0 - eclipseCovered(p);
}
// Metres from the shadow's axis (the Sun's direction through the Moon). Smooth on an
// ellipsoid point: a coarse mesh's chord turns the same test into a polygon.
float eclipseAxisDistance(vec3 p) {
  vec3 moonPos = dot(moonAt.xyz, moonAt.xyz) > 1.0 ? moonAt.xyz : eyeT.xyz + moonDir.xyz * eclGeom.x;
  return length(cross(p - moonPos, sunDir.xyz));
}
// Display shade from a high eye. 0 inside about 70 km of the axis, 1 by about 380 km.
// The core is black under an exposure set for the lit ground. The ramp between is the penumbra.
float eclipseFalloff(vec3 p) {
  return smoothstep(70000.0, 380000.0, eclipseAxisDistance(p));
}
// Fraction of the full beam to draw. Geometric open is right in daylight (a partial eclipse just
// dims the Sun). Once the eye is in the umbra, skyFull.w is 1 and the exposure is twilight, and the
// raw beam would clip to one colour a few dozen kilometres outside the shadow. Open is 0 across the
// umbra (about 240 km), ~0.12 at 500 km, ~0.30 at 1000 km and 1 near 4000 km. The displayed beam
// follows that whole climb, held in the linear part of the tone curve, so the penumbra is a broad
// gradient and sunlit land keeps its texture.
float eclipseShown(float o) {
  float u = skyFull.w;
  if (u < 0.001) return o;
  float Y = dot(sunFull.rgb, vec3(0.2126, 0.7152, 0.0722));
  float over = Y * max(sunDir.y, 0.12) * 0.18 / M_PI * max(sunE.w, 1e-6);
  float cap = 1.55 / max(over, 1e-3);
  // Smoothstep spreads the climb over open 0 to 0.6, which on the ground is the umbra
  // edge out to about 2000 km. A power rises fastest at the edge and draws a hard oval.
  float s = smoothstep(0.0, 0.6, clamp(o, 0.0, 1.0));
  return mix(o, s * cap, u);
}
vec3 sunHere(vec3 p) { return eclGeom.w < 0.5 ? sunE.rgb : sunFull.rgb * eclipseShown(eclipseOpen(p)); }
vec3 skyHere(vec3 p) {
  if (eclGeom.w < 0.5) return skyE.rgb;
  float o = eclipseOpen(p);
  // Twilight ambient in the deep umbra, gone once the Sun is partly open, so the penumbra
  // is the beam's gradient and not a flat disc of one colour.
  float u = 1.0 - smoothstep(0.02, 0.45, o);
  return mix(skyFull.rgb * o, umbraE.rgb * UMBRA_SURFACE, u);
}
`;
