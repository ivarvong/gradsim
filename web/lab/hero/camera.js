// The physical camera: exposure from aperture, shutter and sensitivity, metering from a luminance histogram, temporal
// adaptation, and the numbers the rest of the lens stack (post.js, dof.js) derive from the same three settings:
//   aperture N  -> depth of field (dof.js), diffraction share of the bloom PSF (post.js), flare ghost brightness
//   shutter t   -> motion blur length (post.js, McGuire et al. 2012)
//   ISO S       -> film grain (shot noise, post.js)
// so a night frame at a high ISO is grainier, a stopped-down frame has more diffraction glow and deeper focus, and a
// slow shutter smears more. All of it is in this file as plain functions; post.js only reads S.camera.
//
// EXPOSURE (Lagarde & de Rousiers 2014, "Moving Frostbite to Physically Based Rendering 3.0", section 5.1):
//   EV100 = log2(N^2 / t) - log2(S / 100)                                   (eq. in 5.1.2, "exposure value")
//   saturation-based sensitivity (ISO 12232):  Lmax = 78 / (q S) * N^2 / t,  q = 0.65   =>  Lmax = 1.2 * 2^EV100
//   pre-exposure = 1 / Lmax: a scene luminance of Lmax lands at 1.0 in the HDR target (sensor saturation).
//   standard-output sensitivity: EV100 of a scene of average luminance Lavg = log2(Lavg * S / K), K = 12.5 (reflected-
//   light meter calibration constant), S = 100.  With SBS this maps Lavg to 1 / (1.2 * 100 / 12.5) = 0.104.
// The renderer's auto-exposure target (renderer.js exposureFor) puts the metered average at 0.16 by day, i.e. a key
// 0.6 EV over the K = 12.5 meter: that is the look the team chose and it stays; what this file adds is that every
// exposure is ALSO a camera setting: given the photographer's N and t (program / aperture priority), the ISO that the
// exposure implies is isoFor(exposure, N, t), and that ISO drives the grain. Manual mode (?iso=&av=&tv=) runs the chain
// forwards: exposure = exposureOf(N, t, S) * 2^ev.
//
// METERING: a 128-bin histogram of log2 pre-exposed luminance over the TAA-resolved frame (post.js, a compute pass,
// atomics in workgroup memory, gently centre-weighted). The meter reads the band between the 10th and 95th percentile
// and returns its log-average: the darkest tenth (deep shadow, the cockpit's black glareshield) and the brightest
// twentieth (the sun's disc, specular glints) cannot drag the exposure. This is the histogram meter of production
// engines (e.g. Unreal's eye adaptation, low/high percent); the percentiles are the brief's.
// APPROXIMATION: bins are 0.25 EV wide; within a bin luminance is taken at the bin's centre (error under 0.125 EV,
// and the band's mean averages it down). The previous meter (a log-average of the 7th bloom mip, 64-clamped) read the
// sun into the mean through the clamp; see NOTES.
//
// ADAPTATION: exponential in EV with different time constants for the two directions, after the asymmetry of human
// light and dark adaptation (Pattanaik, Tumblin, Yee & Greenberg 2000, "Time-dependent visual adaptation for fast
// realistic image display", SIGGRAPH: light adaptation is fast, dark adaptation slow). A camera's auto-exposure is not
// an eye; the constants are CHOSEN for the feel (into a bright scene 0.4 s, into a dark one 1.6 s), not measured.
export const TAU_LIGHT = 0.4, TAU_DARK = 1.6;
export const HIST_BINS = 128, HIST_MIN = -20, HIST_MAX = 12;   // log2 of pre-exposed luminance; 0.25 EV a bin

/** EV100 of a camera setting (Lagarde 2014, 5.1). */
export const ev100Of = (N, t, S) => Math.log2(N * N / t) - Math.log2(S / 100);
/** Pre-exposure for an EV100 by saturation-based sensitivity: 1 / Lmax, Lmax = 1.2 * 2^EV100. */
export const exposureOfEv100 = (ev) => 1 / (1.2 * 2 ** ev);
/** Pre-exposure of a camera setting. */
export const exposureOf = (N, t, S) => exposureOfEv100(ev100Of(N, t, S));
/** The EV100 a pre-exposure corresponds to (inverse of exposureOfEv100). */
export const ev100OfExposure = (x) => Math.log2(1 / (1.2 * x));
/** EV100 a reflected-light meter (K = 12.5) gives a scene of average luminance L cd/m^2. */
export const ev100OfAverage = (L) => Math.log2(L * 100 / 12.5);
/** The sensitivity that makes a camera at N, t give pre-exposure x. */
export const isoFor = (x, N, t) => 100 * N * N / t / 2 ** ev100OfExposure(x);

/**
 * Parse a shutter: "1/250", "0.004", or from a shutter angle at a frame rate (t = angle / 360 / fps; the cinema rule,
 * 180 degrees = half the frame interval).
 */
export function shutterOf(tv, angle = 180, fps = 60) {
  if (tv) { const m = String(tv).match(/^(\d+(?:\.\d+)?)\/(\d+(?:\.\d+)?)$/); return m ? Number(m[1]) / Number(m[2]) : Number(tv); }
  return angle / 360 / fps;
}

/**
 * The camera state the page puts in S.camera (main.js: `camera: cameraFromQuery(Q)`). URL:
 *   av= f-number (5.6)   meter=incident|hist|legacy (incident: ISO 2720 incident meter corrected by the histogram)   tv= shutter "1/250" (else from sa= shutter angle, degrees, 180, at fps= 60)   iso= (manual exposure;
 *   absent: auto, ISO follows)   meter=hist|legacy (hist)   grade=neutral|golden|overcast   bloom: psf=0 for the old
 *   pyramid mix; flare=0; mb=0 motion blur; grain=0; ca=1 chromatic aberration; ana=1 anamorphic streak; hue=0 plain AgX;
 *   blades= aperture blades (0 round; 6 hexagon). See post.js for what each one does.
 */
/**
 * Local tone mapping's reference grey (pre-exposed): the auto exposure's daytime key (renderer.js exposureFor puts the
 * metered average at 0.16). The base layer is compressed from LTM_GREY x 2^ltmT upward, toward 2^ltmK above that:
 * the default (3 EV, knee 3.5 EV) leaves the frame up to 3 EV over grey alone and brings a source 10 EV over grey to
 * 5.3 EV over, inside AgX's range (white at about 6.5 EV over grey), so it keeps its hue instead of clipping to white.
 * CHOSEN. Its cost and look: lead notebook, rounds L01.
 */
export const LTM_GREY = 0.16;
export function cameraFromQuery(Q) {
  const num = (k, d) => (Q.has(k) ? Number(Q.get(k)) : d);
  const off = (k) => Q.get(k) === "0", on = (k) => Q.get(k) === "1";
  const angle = num("sa", 180), fps = num("fps", 60);
  return {
    N: num("av", 5.6), t: shutterOf(Q.get("tv"), angle, fps), angle, fps,
    iso: Q.has("iso") ? num("iso", 100) : null,   // null: auto exposure (the ISO is derived)
    meter: Q.get("meter") ?? "incident",   // incident | hist | legacy
    psf: !off("psf"), veil: num("veil", 0.02), flare: !off("flare"), motionBlur: !off("mb"), grain: !off("grain"),
    ca: on("ca") ? num("cak", 1) : 0, anamorphic: on("ana") ? num("anak", 1) : 0, huePreserve: num("hue", 1),
    grade: Q.get("grade") ?? "neutral", blades: num("blades", 7), sunPsf: !off("sunpsf"),
    isoMax: num("isomax", 51200), flareGain: num("flarek", 1),
    // Local tone mapping (post.js): strength 0..1 (?ltm=), threshold in EV over LTM_GREY (?ltmt=), knee in EV (?ltmk=).
    ltm: num("ltm", 0), ltmT: num("ltmt", 3), ltmK: num("ltmk", 3.5),
  };
}
export const defaultCamera = () => cameraFromQuery(new URLSearchParams(""));

/**
 * The meter's reading from the histogram counts (HIST_BINS weights): log-average pre-exposed luminance of the band
 * between percentiles lo and hi, or null for an empty histogram.
 */
export function meterHistogram(h, lo = 0.10, hi = 0.95) {
  let total = 0;
  for (let i = 0; i < h.length; i++) total += h[i];
  if (!(total > 0)) return null;
  const a = total * lo, b = total * hi, w = (HIST_MAX - HIST_MIN) / h.length;
  let cum = 0, s = 0, ws = 0, top = 0;
  for (let i = 0; i < h.length; i++) {
    const c0 = cum, c1 = cum + h[i]; cum = c1;
    if (h[i] > 0) top = i;
    // The part of this bin inside [a, b].
    const inBand = Math.max(0, Math.min(c1, b) - Math.max(c0, a));
    if (inBand > 0) { s += inBand * (HIST_MIN + (i + 0.5) * w); ws += inBand; }
  }
  return { logAvg: 2 ** (s / ws), max: 2 ** (HIST_MIN + (top + 1) * w) };
}

/**
 * INCIDENT-LIGHT METERING (the default: S.camera.meter "incident"; "hist" for the reflected histogram meter alone).
 * A reflected meter (the histogram) puts the frame's average at middle grey whatever the scene is, so a sky of sunlit
 * cumulus reads grey. A photographer keys a daylight exposure to the LIGHT instead: an incident meter at the subject.
 * ISO 2720:1974 (photographic exposure meters) gives the incident calibration E t / N^2 = C / S with C = 250 for a flat
 * receptor (lux, s, ISO speed), i.e. EV100 = log2(E * 100 / C); the exposure is then saturation-based as above
 * (Lagarde & de Rousiers 2014: 1 / (1.2 * 2^EV100)). E is the illuminance on a horizontal plane at the camera (post.js
 * lens pass: the light through the air and clouds times sin(elevation), plus the sky's irradiance), read back with
 * the histogram. The reflected meter then corrects it by at most +-maxCorr EV with weight `weight` (so a frame that is
 * mostly deep shadow or mostly bright cloud moves the exposure a little, not to grey). CHOSEN: weight 0.3, +-1 EV.
 * Night: the same law would give a moonlit scene a daylight rendering (day-for-night); the renderer's night key
 * (NIGHT.keyHi .. keyLo, as exposureFor) is applied to the luminance a grey (18 %) card would have under E, E 0.18 / pi,
 * so night stays dark the way the reflected meter made it.
 * With a grey card under E: pre-exposed 0.18 E / pi / (1.2 E 100 / 250) = 0.119 (a reflected meter's 0.16 key: -0.43 EV).
 */
export const INCIDENT_C = 250;
export function incidentExposure(E, reflectedTarget, ev = 0, N = { keyHi: 10, keyAt: 0.01, keyLo: 0.22, minScene: 2e-4 }, { weight = 0.3, maxCorr = 1 } = {}) {
  const Lgrey = Math.max(E * 0.18 / Math.PI, N.minScene);
  const t = Math.min(1, Math.max(0, Math.log(N.keyHi / Lgrey) / Math.log(N.keyHi / N.keyAt)));
  const key = 1 + (N.keyLo - 1) * t;
  const Eeff = Lgrey * Math.PI / 0.18;
  const x = key * exposureOfEv100(Math.log2(Eeff * 100 / INCIDENT_C)) * 2 ** ev;
  if (!(reflectedTarget > 0)) return x;
  const corr = Math.max(-maxCorr, Math.min(maxCorr, weight * Math.log2(reflectedTarget / x)));
  return x * 2 ** corr;
}

/**
 * The daylight film: by the sun's height (degrees), stops over the incident meter, contrast about middle grey, colour, and how much warmer its white is.
 * AgX is made flat, to hold any scene, and a grey card at 0.119 left the whites of a sunny view at L* 78 (99th percentile) where 60 photographs from cockpits
 * have theirs at 99 (tools/realism, docs/realism.md). One stop and this much contrast put them there; the colour is a little less and the white a little
 * cooler than the light, as every camera's automatic balance has a low sun. Nothing once the sun is down: the night has its own key (renderer.js NIGHT).
 * Fitted on tools/realism/shoot.mjs --log pictures, on the photographs that are not held back.
 */
export const DAY_FILM = [[-4, 0, 1, 1, 0], [2, 0.55, 1.18, 0.98, -0.02], [12, 0.95, 1.3, 0.94, -0.05], [35, 1.1, 1.32, 0.94, -0.04], [60, 1.25, 1.34, 0.95, -0.02]];
/** The film in use with the sun at `el` degrees; a city (world/city.js cityExposure, `N`) brings its own, and has all of the frame where N.air is 1. */
export function filmOf(el, N = {}) {
  const T = DAY_FILM, k = Math.max(1, T.findIndex((r) => el <= r[0])), last = el > T.at(-1)[0];
  const a = last ? T.at(-1) : T[k - 1], b = last ? a : T[k], t = last ? 0 : Math.max(0, (el - a[0]) / (b[0] - a[0])), at = (i) => a[i] + (b[i] - a[i]) * t, w = 1 - (N.air ?? 0);
  return { ev: (N.ev ?? 0) + w * at(1), contrast: (N.contrast ?? 1) + w * (at(2) - 1), colour: (N.colour ?? 1) + w * (at(3) - 1), warm: (N.warm ?? 0) + w * at(4), green: N.green ?? 0 };
}

/** The incident meter found no light at all. There is always some (a sun, a Moon, the night's own glow): the light's tables are empty, not the world. */
export const lightLost = (incident) => !!incident && !(incident.lux > 0);

/** One adaptation step in EV: exposure `cur` toward `target` over dt seconds (light and dark constants differ). */
export function adapt(cur, target, dt) {
  const d = Math.log2(target / cur);
  // A brighter scene needs LESS exposure (d < 0): that is light adaptation, the fast one.
  const tau = d < 0 ? TAU_LIGHT : TAU_DARK;
  return cur * 2 ** (d * (1 - Math.exp(-Math.max(0, dt) / tau)));
}

/** Derived numbers for display and for the shaders: { ev100, iso, N, t }. */
export function cameraReadout(cam, exposure) {
  const iso = cam.iso ?? isoFor(exposure, cam.N, cam.t);
  return { ev100: ev100OfExposure(exposure), iso, N: cam.N, t: cam.t };
}

// ---------------------------------------------------------------------------------------------------------------------
// Grades: 32^3 LUTs generated here, applied by post.js to display-encoded (sRGB) values after the display transform.
// Each grade is an ASC CDL (American Society of Cinematographers Color Decision List, v1.2, 2009: per channel
// out = (in * slope + offset) ^ power, then saturation about Rec.709 luma) applied in linear display light, preceded by a
// white-balance shift made with the Bradford chromatic adaptation transform (Lam 1985; the matrix as published by
// Lindbloom) between two CIE daylight whites. Neutral is the identity and post.js skips the lookup.
const BRADFORD = [[0.8951, 0.2664, -0.1614], [-0.7502, 1.7135, 0.0367], [0.0389, -0.0685, 1.0296]];
const SRGB_XYZ = [[0.4124, 0.3576, 0.1805], [0.2126, 0.7152, 0.0722], [0.0193, 0.1192, 0.9505]];
const mul = (m, v) => m.map((r) => r[0] * v[0] + r[1] * v[1] + r[2] * v[2]);
const inv3 = (m) => {
  const [a, b, c] = m[0], [d, e, f] = m[1], [g, h, i] = m[2];
  const A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g, det = a * A + b * B + c * C;
  return [[A / det, -(b * i - c * h) / det, (b * f - c * e) / det], [B / det, (a * i - c * g) / det, -(a * f - c * d) / det], [C / det, -(a * h - b * g) / det, (a * e - b * d) / det]];
};
/** CIE daylight locus chromaticity (CIE 15:2004, eq. 3.3/3.4) for a CCT in K, as XYZ with Y = 1. */
function daylightXYZ(T) {
  const x = T <= 7000 ? -4.607e9 / T ** 3 + 2.9678e6 / T ** 2 + 0.09911e3 / T + 0.244063 : -2.0064e9 / T ** 3 + 1.9018e6 / T ** 2 + 0.24748e3 / T + 0.23704;
  const y = -3 * x * x + 2.87 * x - 0.275;
  return [x / y, 1, (1 - x - y) / y];
}
/** sRGB-linear 3x3 that adapts a scene lit at CCT `from` as if the camera were white-balanced for `to` (Bradford). */
export function whiteBalance(from, to) {
  if (from === to) return [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  const s = mul(BRADFORD, daylightXYZ(from)), d = mul(BRADFORD, daylightXYZ(to));
  const D = [[d[0] / s[0], 0, 0], [0, d[1] / s[1], 0], [0, 0, d[2] / s[2]]];
  const mm = (A, B) => A.map((r) => [0, 1, 2].map((j) => r[0] * B[0][j] + r[1] * B[1][j] + r[2] * B[2][j]));
  return mm(inv3(SRGB_XYZ), mm(inv3(BRADFORD), mm(D, mm(BRADFORD, SRGB_XYZ))));
}
/**
 * Grades. wb: [scene CCT, balanced-for CCT] (a white balanced for a higher CCT than the light renders warm);
 * slope / offset / power per channel and sat: ASC CDL. All CHOSEN (authored looks), stated as numbers.
 *   golden    late-afternoon print: a warm balance (5500 K light balanced as 6500 K: +~1000 K warmer), a touch of
 *             contrast through power, blacks barely lifted toward teal, highlights warm.
 *   overcast  a cool, flatter, lower-saturation look for grey days: 6500 K balanced as 5600 K, lifted blacks.
 */
export const GRADES = {
  neutral: null,
  golden: { wb: [5600, 6500], slope: [1.04, 1.0, 0.94], offset: [0.0, 0.002, 0.004], power: [1.06, 1.08, 1.1], sat: 1.06 },
  overcast: { wb: [6500, 5600], slope: [0.97, 0.99, 1.02], offset: [0.006, 0.007, 0.009], power: [0.98, 0.98, 0.97], sat: 0.84 },
};
export const LUT_N = 32;
const dec = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const enc = (c) => (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055);
/** The grade as an rgba16float-ready Float32Array of LUT_N^3 texels (r fastest), indexed by sRGB-encoded input. */
export function gradeLut(name) {
  const g = GRADES[name];
  if (!g) return null;
  const n = LUT_N, out = new Float32Array(n * n * n * 4), M = whiteBalance(g.wb[0], g.wb[1]);
  // Normalise the balance so a neutral grey keeps its luminance (only the hue of white moves).
  const k = 1 / (0.2126 * (M[0][0] + M[0][1] + M[0][2]) + 0.7152 * (M[1][0] + M[1][1] + M[1][2]) + 0.0722 * (M[2][0] + M[2][1] + M[2][2]));
  for (let b = 0; b < n; b++) for (let gg = 0; gg < n; gg++) for (let r = 0; r < n; r++) {
    let v = [dec(r / (n - 1)), dec(gg / (n - 1)), dec(b / (n - 1))];
    v = mul(M, v).map((x) => x * k);
    v = v.map((x, c) => Math.max(0, x * g.slope[c] + g.offset[c]) ** g.power[c]);
    const l = 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2];
    v = v.map((x) => Math.min(1, Math.max(0, l + (x - l) * g.sat)));
    out.set([enc(v[0]), enc(v[1]), enc(v[2]), 1], ((b * n + gg) * n + r) * 4);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------------
// The lens's point spread function, as weights on post.js's bloom pyramid.
//
// A real lens spreads a point's light three ways (CHOSEN decomposition, each term from its own source):
//   1. diffraction at the aperture: the Airy pattern of a circular pupil (Born & Wolf, Principles of Optics, 8.5.2).
//      Its encircled energy outside radius r on the sensor tends to 1 - EE(r) ~ 2 / (pi v), v = pi r / (lambda N)
//      (the asymptote of 1 - J0^2 - J1^2): a 1/r^3 intensity tail whose STRENGTH GROWS WITH N. At f/8, 550 nm,
//      on a full-frame sensor imaged to 1280 px wide (28 um a pixel), 2.5 % of a point's light lies beyond 1 pixel.
//   2. veiling glare (scatter off surfaces, coatings, dust, the barrel): a long tail falling about as 1/theta^2
//      (the same law as the CIE disability glare of the eye, Vos 1984, and of Spencer, Shirley, Zimmerman & Greenberg
//      1995 "Physically-based glare effects for digital images", whose f2 term is 72.37 / (theta + 0.02)^2), with a
//      total share `veil` (ISO 9358 veiling glare index; good modern lenses 1 to 3 %: 2 % CHOSEN).
//   3. the rest, (1 - both), stays in the pixel.
// The pyramid gives near-Gaussians of MEASURED widths (psfSigma, output pixels): a delta pushed through post.js's
// 13-tap downsample chain, the weighted same-level tent copy, the tent upsample chain back and the final bilinear
// lookup (numpy simulation of the exact taps, NOTES 2026-12-12 camera section) gives sigma 2.12, 5.34, 11.2, 22.6,
// 45.2, 90.5 px for levels 0..5 (2.83 * 2^k beyond). The weights w_k are found by non-negative least squares
// (Lawson & Hanson 1974) so that the sum of Gaussians plus a FLAT veil over the frame (the ISO 9358 definition of
// veiling glare: a uniform field; post.js takes it from the frame's mean) matches the target's ENCIRCLED ENERGY
// outside 24 radii from 1.5 px to the frame's width.
// APPROXIMATION: a sum of 5 to 7 Gaussians cannot follow a 1/r^3 core inside 2 px (that part is left in the pixel,
// where TAA's own reconstruction filter already spreads it); measured fit error in encircled energy is printed by
// psfWeights(...).err (typ. under 0.3 % of the total).
const SIGMA = [2.12, 5.34, 11.16, 22.55, 45.22, 90.49];
export const psfSigma = (k) => SIGMA[k] ?? 2.83 * 2 ** k;
/** Encircled energy share outside radius r (output px) for the target PSF. */
function psfOutside(r, { N, pxUm, veil, rMax }) {
  const lambda = 0.55;   // um
  const v = Math.PI * r * pxUm / (lambda * N);
  const diff = Math.min(1, 2 / (Math.PI * v));   // Airy asymptote; the core inside ~1.5 px is clamped to 1
  // Veiling glare, intensity ~ 1 / (r + r0)^2 over [0, rMax]: share outside r is log((rMax + r0) / (r + r0)) / log((rMax + r0) / r0).
  const r0 = 2, vg = veil * Math.max(0, Math.log((rMax + r0) / (r + r0)) / Math.log((rMax + r0) / r0));
  return Math.min(1, diff * (1 - veil) + vg);
}
/** Non-negative least squares (Lawson & Hanson 1974, active set), small dense problems: min |A x - b|, x >= 0. */
function nnls(A, b) {
  const m = A.length, n = A[0].length, x = new Array(n).fill(0), P = new Set();
  const grad = () => { const r = b.map((bi, i) => bi - A[i].reduce((s, a, j) => s + a * x[j], 0)); return [...Array(n).keys()].map((j) => A.reduce((s, row, i) => s + row[j] * r[i], 0)); };
  const lsq = (cols) => {
    // Normal equations on the passive set (n <= 8: fine).
    const k = cols.length, M = cols.map((a) => cols.map((c) => A.reduce((s, row) => s + row[a] * row[c], 0))), y = cols.map((a) => A.reduce((s, row, i) => s + row[a] * b[i], 0));
    for (let i = 0; i < k; i++) { let p = i; for (let j = i + 1; j < k; j++) if (Math.abs(M[j][i]) > Math.abs(M[p][i])) p = j; [M[i], M[p]] = [M[p], M[i]]; [y[i], y[p]] = [y[p], y[i]];
      for (let j = i + 1; j < k; j++) { const f = M[j][i] / M[i][i]; for (let c = i; c < k; c++) M[j][c] -= f * M[i][c]; y[j] -= f * y[i]; } }
    const z = new Array(k).fill(0); for (let i = k - 1; i >= 0; i--) { let s = y[i]; for (let c = i + 1; c < k; c++) s -= M[i][c] * z[c]; z[i] = s / M[i][i]; }
    return z;
  };
  for (let it = 0; it < 3 * n; it++) {
    const w = grad(); let jm = -1, best = 1e-12;
    for (let j = 0; j < n; j++) if (!P.has(j) && w[j] > best) { best = w[j]; jm = j; }
    if (jm < 0) break;
    P.add(jm);
    for (let inner = 0; inner < 3 * n; inner++) {
      const cols = [...P], z = lsq(cols);
      if (z.every((v) => v > 0)) { cols.forEach((c, i) => { x[c] = z[i]; }); break; }
      let alpha = 1;
      cols.forEach((c, i) => { if (z[i] <= 0) alpha = Math.min(alpha, x[c] / (x[c] - z[i])); });
      cols.forEach((c, i) => { x[c] += alpha * (z[i] - x[c]); if (x[c] <= 1e-12) { x[c] = 0; P.delete(c); } });
    }
  }
  return x;
}
/**
 * Pyramid weights for the lens PSF: { w: [levels], total, err }. N f-number, outW output width (px), sensorW (mm, the
 * width of the sensor the frame shows), veil (share), levels.
 */
export function psfWeights({ N, outW, sensorW = 36, veil = 0.02, levels }) {
  const pxUm = sensorW * 1000 / outW, rMax = outW;
  const radii = Array.from({ length: 24 }, (_, i) => 1.5 * (rMax / 1.5) ** (i / 23));
  const target = radii.map((r) => psfOutside(r, { N, pxUm, veil, rMax }));
  // Columns: the pyramid's Gaussians, then the flat veil (a uniform disc of radius rMax: share outside r = 1 - (r / rMax)^2).
  const col = (r, k) => (k < levels ? Math.exp(-r * r / (2 * psfSigma(k) ** 2)) : Math.max(0, 1 - (r / rMax) ** 2));
  const A = radii.map((r) => Array.from({ length: levels + 1 }, (_, k) => col(r, k)));
  const x = nnls(A, target);
  const fit = radii.map((_, i) => A[i].reduce((s, a, k) => s + a * x[k], 0));
  const err = Math.max(...fit.map((f, i) => Math.abs(f - target[i])));
  const w = x.slice(0, levels), flat = x[levels];
  return { w, flat, total: w.reduce((s, v) => s + v, 0) + flat, err, radii, target, fit };
}
