// What totality adds to a geometric eclipse (scene.js solarDiscCovered): the corona, the chromosphere and
// prominences, Baily's beads from a rough lunar limb, and the umbral sky.
//
// The corona's radial fall is the K-corona's, between r^-2.5 and r^-3 (van de Hulst 1950, "On the polar rays of the
// corona", BAN 11; November and Koutchmy 1996, "Large-scale density structures in the corona", ApJ 466, give a mean
// near r^-2.7). Its brightness at one solar radius is taken as 10^-6 of the photosphere's mean luminance, which
// integrates to a few tenths of a lux (the corona's illuminance is about a millionth of the Sun's). Streamers are a
// low-order azimuthal modulation seeded by the UTC date, so the same day always draws the same corona.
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

/** Streamer weight in [0, 1] at a position angle. The same seed and angle always give the same weight.
 * Narrow peaks (a cosine raised to a power) rather than a gentle oval, so the rays read as streamers. */
export function streamer(angleRad, seed) {
  const s = seed * Math.PI * 2;
  const ray = (k, p, ph) => Math.pow(Math.max(0, Math.cos(k * angleRad + ph)), p);
  const n = ray(2, 4, s) + 0.65 * ray(3, 6, s * 1.7) + 0.4 * ray(5, 8, s * 2.3);
  return Math.min(1, n);
}

/**
 * Corona luminance (cd/m²) at `rho` solar radii from the centre and position angle `angleRad`.
 * `meanL` is the photosphere's mean luminance. Zero inside the photosphere, where the disc shader draws.
 */
export function coronaLuminance(rho, angleRad, seed, meanL) {
  if (!(rho > 1) || !(meanL > 0)) return 0;
  const w = streamer(angleRad, seed);
  const n = CORONA_INDEX_LO + (CORONA_INDEX_HI - CORONA_INDEX_LO) * w;
  // Dark lanes between the streamers, so the rays survive the tone curve instead of a flat disc. The mean
  // amplitude stays near 1, which keeps the integrated illuminance (coronaIlluminance) where the test locks it.
  const amp = 0.28 + 2.2 * w;
  return meanL * CORONA_LIMB * amp * rho ** -n;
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
  const peaks = [[0.8, 0.07], [2.2, 0.045], [3.6, 0.06], [5.0, 0.03], [5.8, 0.055]];
  let h = 0;
  for (const [a, ht] of peaks) {
    const d = Math.atan2(Math.sin(angleRad - a), Math.cos(angleRad - a));
    h = Math.max(h, ht * Math.exp(-0.5 * (d / 0.08) ** 2));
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

// Umbral sky radiance. The horizon glow's scale height is 6 degrees; the constants are CHOSEN so the horizontal
// illuminance (umbraHorizontal) lands between 6 and 15 lux, and so the horizon stays orange on the tone curve
// instead of clipping to white (a 220 cd/m² band did).
const UMBRA_ZENITH = [0.35, 0.45, 0.90];
const UMBRA_HORIZON = [1.0, 0.42, 0.12];
const UMBRA_ZENITH_L = 1.4;
const UMBRA_HORIZON_L = 36;
const UMBRA_SCALE = 6 * RAD;

function lumColor(rgb, L) {
  const y = LUM(rgb);
  return rgb.map((c) => c / y * L);
}
export const UMBRA_ZENITH_RGB = lumColor(UMBRA_ZENITH, UMBRA_ZENITH_L);
export const UMBRA_HORIZON_RGB = lumColor(UMBRA_HORIZON, UMBRA_HORIZON_L);
const ZENITH_RGB = UMBRA_ZENITH_RGB;
const HORIZON_RGB = UMBRA_HORIZON_RGB;

/** Umbral sky radiance (cd/m², linear sRGB) at an elevation in radians. Below the horizon it holds the horizon value. */
export function umbraRadiance(elRad) {
  const w = Math.exp(-Math.max(elRad, 0) / UMBRA_SCALE);
  return ZENITH_RGB.map((c, i) => c + (HORIZON_RGB[i] - c) * w);
}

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

/** GLSL for the frame block: the same coverage, per scene point, and the beams that follow from it. */
export const ECLIPSE_GLSL = `
float eclipseCovered(vec3 p) {
  if (eclGeom.w < 0.5 || eclGeom.x < 1.0) return 0.0;
  vec3 toMoon = eyeT.xyz + moonDir.xyz * eclGeom.x - p;
  float dist = length(toMoon);
  float sep = acos(clamp(dot(toMoon / dist, sunDir.xyz), -1.0, 1.0));
  float mrad = asin(min(0.5, eclGeom.y / dist));
  float srad = sunDir.w;
  float R = srad, r = mrad, d = sep;
  if (d >= R + r) return 0.0;
  if (d <= abs(R - r)) return r >= R ? 1.0 : (r * r) / (R * R);
  float R2 = R * R, r2 = r * r, d2 = d * d;
  float a = acos(clamp((d2 + R2 - r2) / (2.0 * d * R), -1.0, 1.0));
  float b = acos(clamp((d2 + r2 - R2) / (2.0 * d * r), -1.0, 1.0));
  float area = R2 * a + r2 * b - 0.5 * sqrt(max(0.0, (-d + r + R) * (d + r - R) * (d - r + R) * (d + r + R)));
  return clamp(area / (M_PI * R2), 0.0, 1.0);
}
float eclipseOpen(vec3 p) { return 1.0 - eclipseCovered(p); }
vec3 sunHere(vec3 p) { return eclGeom.w < 0.5 ? sunE.rgb : sunFull.rgb * eclipseOpen(p); }
vec3 skyHere(vec3 p) {
  if (eclGeom.w < 0.5) return skyE.rgb;
  float o = eclipseOpen(p);
  float u = smoothstep(0.97, 1.0, 1.0 - o);
  return mix(skyFull.rgb * o, umbraE.rgb, u);
}
`;
