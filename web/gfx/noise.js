// Procedural detail, generated in code (no image assets): a deterministic, tileable noise texture the shaders
// sample at several scales. It is detail, not fact: nothing in it depicts a real tree, roof or wave.
//
// Sources: value noise and fractal sums (Perlin 1985, "An image synthesizer", SIGGRAPH); cellular noise
// (Worley 1996, "A cellular texture basis function", SIGGRAPH). Mipmaps of the texture are its pre-filtered
// versions, so the GPU's trilinear and anisotropic filtering fades each octave out as it shrinks below a pixel
// (Williams 1983, "Pyramidal parametrics").

/** A 32-bit integer hash of two integers and a seed (a lowbias32-style finaliser), as a float in [0, 1). */
export function hash(x, y, seed = 0) {
  let h = (Math.imul(x | 0, 0x8da6b343) ^ Math.imul(y | 0, 0xd8163841) ^ Math.imul(seed | 0, 0xcb1ab31f)) >>> 0;
  h ^= h >>> 16; h = Math.imul(h, 0x7feb352d); h ^= h >>> 15; h = Math.imul(h, 0x846ca68b); h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}
const fade = (t) => t * t * t * (t * (t * 6 - 15) + 10);
const wrap = (i, n) => ((i % n) + n) % n;

/** Value noise in [0, 1] at (x, y) in cells, repeating every `period` cells. */
export function valueNoise(x, y, period, seed) {
  const xi = Math.floor(x), yi = Math.floor(y), u = fade(x - xi), v = fade(y - yi);
  const h = (a, b) => hash(wrap(a, period), wrap(b, period), seed);
  const a = h(xi, yi) + (h(xi + 1, yi) - h(xi, yi)) * u, b = h(xi, yi + 1) + (h(xi + 1, yi + 1) - h(xi, yi + 1)) * u;
  return a + (b - a) * v;
}

/** Fractal sum of `octaves` of value noise over the unit square, `cells` cells across the first, tileable; in [0, 1]. */
export function fbm(s, t, cells, octaves, seed) {
  let sum = 0, amp = 0.5, norm = 0, c = cells;
  for (let o = 0; o < octaves; o++, c *= 2, amp *= 0.5) { sum += amp * valueNoise(s * c, t * c, c, seed + o); norm += amp; }
  return sum / norm;
}

/** Cellular noise over the unit square with `cells` jittered points across, tileable: { f1, id } (f1 in cells). */
export function cellular(s, t, cells, seed) {
  const x = s * cells, y = t * cells, xi = Math.floor(x), yi = Math.floor(y);
  let f1 = 9, id = 0;
  for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
    const cx = wrap(xi + dx, cells), cy = wrap(yi + dy, cells);
    const px = xi + dx + 0.15 + 0.7 * hash(cx, cy, seed), py = yi + dy + 0.15 + 0.7 * hash(cx, cy, seed + 1);
    const d = Math.hypot(px - x, py - y);
    if (d < f1) { f1 = d; id = hash(cx, cy, seed + 2); }
  }
  return { f1, id };
}

/**
 * The detail texture, `size` square, RGBA8, row-major:
 * R, G: two independent fractal noises (8 and 5 cells across the tile, 5 octaves), for tone and patches;
 * B: crowns: a dome over each of 32 x 32 jittered cells (a tree crown or a roof), 0 between them;
 * A: a random value per crown, for crown-to-crown colour.
 */
export function detailTexture(size = 256) {
  const out = new Uint8Array(size * size * 4);
  for (let j = 0; j < size; j++) for (let i = 0; i < size; i++) {
    const s = (i + 0.5) / size, t = (j + 0.5) / size, k = 4 * (j * size + i);
    const c = cellular(s, t, 32, 7);
    out[k] = Math.round(255 * fbm(s, t, 8, 5, 11));
    out[k + 1] = Math.round(255 * fbm(s, t, 5, 5, 23));
    out[k + 2] = Math.round(255 * Math.sqrt(Math.max(0, 1 - (c.f1 / 0.62) ** 2)));
    out[k + 3] = Math.round(255 * c.id);
  }
  return out;
}
