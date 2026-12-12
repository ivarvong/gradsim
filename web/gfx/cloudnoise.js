// Volumetric clouds' pure parts: the 3D noise their shapes are cut from, generated in code, and the phase function.
//
// Sources:
//   [S15] Schneider and Vos 2015, "The real-time volumetric cloudscapes of Horizon Zero Dawn", SIGGRAPH Advances in
//         Real-Time Rendering: Perlin-Worley base shape noise (Perlin remapped by inverted Worley), Worley detail
//         erosion, the remap() idiom, the height gradient, the powder term; Schneider 2017 ("Nubis") for the
//         coverage-first ordering.
//   [H16] Hillaire 2016, "Physically based sky, atmosphere and cloud rendering in Frostbite", SIGGRAPH course:
//         energy-conserving integration of scattering over a step, the dual-lobe Henyey-Greenstein phase, and the
//         multiple-scattering octave approximation (after Wrenninge et al. 2013, "Oz: the great and volumetric").
//   [W96] Worley 1996, "A cellular texture basis function", SIGGRAPH. [P02] Perlin 2002, "Improving noise".
// Everything is deterministic: the same seed gives the same bytes on every machine (integer hashing, no Math.random).
import { hash } from "./noise.js";

const fade = (t) => t * t * t * (t * (t * 6 - 15) + 10);
const wrap = (i, n) => ((i % n) + n) % n;

// The 12 edge directions of the cube [P02].
const EDGES = [[1, 1, 0], [-1, 1, 0], [1, -1, 0], [-1, -1, 0], [1, 0, 1], [-1, 0, 1], [1, 0, -1], [-1, 0, -1], [0, 1, 1], [0, -1, 1], [0, 1, -1], [0, -1, -1]];
/** Tileable 3D gradient noise [P02] in about [-1, 1], period `p` cells. */
export function perlin3(x, y, z, p, seed) {
  const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z), xf = x - xi, yf = y - yi, zf = z - zi;
  const g = (i, j, k, dx, dy, dz) => {
    const G = EDGES[Math.floor(hash(wrap(i, p) + 4096 * wrap(k, p), wrap(j, p), seed) * 12)];
    return G[0] * dx + G[1] * dy + G[2] * dz;
  };
  const u = fade(xf), v = fade(yf), w = fade(zf), L = (a, b, t) => a + (b - a) * t;
  return L(L(L(g(xi, yi, zi, xf, yf, zf), g(xi + 1, yi, zi, xf - 1, yf, zf), u), L(g(xi, yi + 1, zi, xf, yf - 1, zf), g(xi + 1, yi + 1, zi, xf - 1, yf - 1, zf), u), v),
    L(L(g(xi, yi, zi + 1, xf, yf, zf - 1), g(xi + 1, yi, zi + 1, xf - 1, yf, zf - 1), u), L(g(xi, yi + 1, zi + 1, xf, yf - 1, zf - 1), g(xi + 1, yi + 1, zi + 1, xf - 1, yf - 1, zf - 1), u), v), w);
}

/** Tileable Worley noise [W96]: distance to the nearest feature point (one per cell), period `p` cells, in [0, ~1]. */
export function worley3(x, y, z, p, seed) {
  const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
  let best = 9;
  for (let k = -1; k <= 1; k++) for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
    const cx = xi + i, cy = yi + j, cz = zi + k, a = wrap(cx, p), b = wrap(cy, p), c = wrap(cz, p);
    const fx = cx + hash(a, b + 131 * c, seed), fy = cy + hash(a, b + 131 * c, seed + 1), fz = cz + hash(a, b + 131 * c, seed + 2);
    const d = (fx - x) ** 2 + (fy - y) ** 2 + (fz - z) ** 2;
    if (d < best) best = d;
  }
  return Math.min(1, Math.sqrt(best));
}

/** remap [S15]: x from [a, b] to [c, d], unclamped. */
export const remap = (x, a, b, c, d) => c + (x - a) / (b - a) * (d - c);

/** Feature points of a Worley lattice of period p (3 floats a cell) and gradient indices of a Perlin lattice: tables, so the texture is fast to build. */
function worleyTable(p, seed) {
  const t = new Float32Array(p * p * p * 3);
  for (let c = 0; c < p; c++) for (let b = 0; b < p; b++) for (let a = 0; a < p; a++) {
    const o = 3 * ((c * p + b) * p + a);
    t[o] = hash(a, b + 131 * c, seed); t[o + 1] = hash(a, b + 131 * c, seed + 1); t[o + 2] = hash(a, b + 131 * c, seed + 2);
  }
  return t;
}
function worleyFast(x, y, z, p, t) {
  const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
  let best = 9;
  for (let k = -1; k <= 1; k++) for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
    const cx = xi + i, cy = yi + j, cz = zi + k, o = 3 * ((wrap(cz, p) * p + wrap(cy, p)) * p + wrap(cx, p));
    const dx = cx + t[o] - x, dy = cy + t[o + 1] - y, dz = cz + t[o + 2] - z, d = dx * dx + dy * dy + dz * dz;
    if (d < best) best = d;
  }
  return Math.min(1, Math.sqrt(best));
}

/**
 * The shape texture, `n` cubed, RGBA bytes [S15]: R Perlin-Worley (fBm of Perlin, 3 octaves, remapped by the
 * inverse of Worley fBm), G, B, A Worley fBm at 2, 4 and 8 times the base frequency (erosion of the shape's edges).
 * `cells`: base frequency in cells per tile. Tileable on all axes. Matches perlin3 and worley3 exactly.
 */
export function shapeNoise(n = 48, cells = 4, seed = 11) {
  const gen = shapeNoiseSlices(n, cells, seed);
  let r = gen.next();
  while (!r.done) r = gen.next();
  return r.value;
}
/** The same, one z slice per step (a generator), so a page can build it across frames without stalling one. */
export function* shapeNoiseSlices(n = 48, cells = 4, seed = 11) {
  const out = new Uint8Array(n * n * n * 4);
  const W = new Map();
  const table = (f, s) => { const k = f + "/" + s; if (!W.has(k)) W.set(k, worleyTable(f, s)); return W.get(k); };
  const wfbm = (x, y, z, f) => 1 - (0.625 * worleyFast(x * f, y * f, z * f, f, table(f, seed + 10)) + 0.25 * worleyFast(x * 2 * f, y * 2 * f, z * 2 * f, 2 * f, table(2 * f, seed + 20))
    + 0.125 * worleyFast(x * 4 * f, y * 4 * f, z * 4 * f, 4 * f, table(4 * f, seed + 30)));
  const clamp01 = (v) => Math.min(1, Math.max(0, v));
  for (let k = 0; k < n; k++) for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const x = (i + 0.5) / n, y = (j + 0.5) / n, z = (k + 0.5) / n;
    let pf = 0, amp = 1, norm = 0;
    for (let o = 0, f = cells; o < 3; o++, f *= 2, amp *= 0.5) { pf += amp * perlin3(x * f, y * f, z * f, f, seed + o); norm += amp; }
    pf = clamp01(0.5 + 0.7 * pf / norm);
    const pw = clamp01(remap(pf, wfbm(x, y, z, cells) - 1, 1, 0, 1));
    const o = 4 * ((k * n + j) * n + i);
    out[o] = Math.round(pw * 255);
    out[o + 1] = Math.round(clamp01(wfbm(x, y, z, cells * 2)) * 255);
    out[o + 2] = Math.round(clamp01(wfbm(x, y, z, cells * 4)) * 255);
    out[o + 3] = Math.round(clamp01(wfbm(x, y, z, cells * 8)) * 255);
    if (i === n - 1 && j === n - 1) yield k;
  }
  return out;
}

/** Henyey-Greenstein phase function (per steradian): integrates to 1 over the sphere for |g| < 1. */
export const hg = (cosTheta, g) => (1 - g * g) / (4 * Math.PI * Math.pow(1 + g * g - 2 * g * cosTheta, 1.5));

/** The clouds' phase: a forward and a backward lobe [H16], weights summing to 1. CHOSEN inside [H16]'s examples. */
export const PHASE = { forward: 0.8, backward: -0.3, weight: 0.7 };
export const dualLobe = (c, P = PHASE) => P.weight * hg(c, P.forward) + (1 - P.weight) * hg(c, P.backward);

/**
 * Light scattered over a step of length dt in a medium of extinction `sigma` (scattering albedo 1) from in-scattered
 * radiance S, integrated analytically so a thick step neither gains nor loses energy [H16]: S (1 - exp(-sigma dt)).
 */
export const stepScatter = (S, sigma, dt) => S * (1 - Math.exp(-sigma * dt));

/**
 * Clouds' parameters. CHOSEN fair-weather cumulus (FEW/SCT) until a METAR sets them: base 6,000 ft, tops 8,200 ft,
 * coverage the fraction of sky covered, wind in m/s (east, south). `extinction` per metre at full density: 0.05,
 * inside the 0.02-0.1 m^-1 of fair-weather cumulus (liquid water 0.2-0.5 g/m3, droplet radius 6-10 micrometres;
 * Stephens 1978, "Radiation profiles in extended water clouds").
 */
export const CLOUD_DEFAULTS = { base: 1830, top: 2500, coverage: 0.15, wind: [7, 2], extinction: 0.05 };

/** GLSL twin of `remap` and the phase, for the passes. */
export const CLOUD_PHASE_GLSL = `
float remap(float x, float a, float b, float c, float d) { return c + (x - a) / (b - a) * (d - c); }
float hgPhase(float c, float g) { return (1.0 - g * g) / (4.0 * 3.14159265 * pow(1.0 + g * g - 2.0 * g * c, 1.5)); }
float dualLobe(float c) { return ${PHASE.weight.toFixed(3)} * hgPhase(c, ${PHASE.forward.toFixed(3)}) + ${(1 - PHASE.weight).toFixed(3)} * hgPhase(c, ${PHASE.backward.toFixed(3)}); }
`;
