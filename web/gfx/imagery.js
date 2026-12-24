// Aerial imagery as the ground's albedo: USDA NAIP orthophotos (bake/imagery.py), streamed as a virtual texture.
//
// The bake cut the photographs into a pyramid of 256-pixel WebP tiles over the terrain tile's latitude-longitude
// extent: level k has 2^k x 2^k tiles, x east and y north from the south-west corner; 240 pixels cover a tile and an
// 8-pixel gutter of the neighbouring ground surrounds them. Levels 0-4 cover everything, 5-7 the airport.
//
// Two pyramids share this module, told apart by their geometry (`geom`): the WebP one above (GEOM_V1), and the 0.6 m
// KTX2 one of bake/ground.py (gfx/ground.js: 272 x 360 content pixels a tile, levels 0-7), used where it is hosted.
//
// On the GPU (a virtual texture: Barrett 2008, "Sparse virtual textures", GDC; van Waveren 2009, "id Tech 5
// challenges: from texture virtualization to massive parallelization", SIGGRAPH):
//   - a TEXTURE_2D_ARRAY of `layers` tiles with 4 mip levels (the gutter keeps mips 0-3 free of other tiles'
//     pixels), anisotropic filtering: the resident tiles (an LRU cache). 256 x 256 SRGB8_ALPHA8 for the WebP
//     pyramid; a block-compressed sRGB format (ASTC 4x4, BC7, ETC2) for the KTX2 one;
//   - a page table, R32UI with one mip level per pyramid level: level m holds, for the pyramid's level
//     (levels - 1) - m, layer + 1 of each resident tile (0 absent) - one texelFetch finds a tile at any level;
//   - the finest level the shader may use per finest-level cell, in the top 16 bits of the finest page table's
//     texels (fixed point, (level + 1) x 256) and interpolated between cells by the shader (four texelFetches). Its
//     target is the finest resident level minimised over the 3 x 3 neighbourhood, so the level a fragment may use
//     changes smoothly across the edge of finer coverage (no seam in space); and it MOVES to that target at
//     FADE_LEVELS_PER_S (no pop in time: a tile that arrives is cross-faded in from its parent, createPageTable).
// The fragment's level is the one whose texels match its footprint; it blends the two levels around it.
//
// Streaming (pure, `plan`): a tile is wanted when its parent's texels would be coarser than `bias` pixels at the
// tile's nearest point; tiles behind the eye count as four times as far. Most needed first (the parent's texel size
// over the pixel footprint there), up to the cache's size. Uploads per frame are limited so that a burst of arrivals does not stall a frame.

/**
 * NAIP pixel values are not reflectances: the linear values are scaled so that the tile's mean luminance (recorded by
 * the bake) becomes this visible albedo, CHOSEN for a summer landscape of woods, lawns and roofs (inside Oke 1987
 * Table 1.1's ranges for forest, grass and suburbs, lowered for the visible band); the same 0.10 as the procedural
 * materials' mean, so the exposure meter's assumption (tone.js SCENE_REFLECTANCE) holds either way.
 */
export const IMAGERY_ALBEDO = 0.10;

/** Main-thread milliseconds a frame may spend uploading tiles after the first one (CHOSEN, an eighth of a 60 Hz frame). */
export const UPLOAD_BUDGET_MS = 2;

/** Tile layout of the WebP pyramid, as baked (bake/imagery.py). */
export const TILE = 256, GUTTER = 8, CONTENT = TILE - 2 * GUTTER, LEVELS = 9, MIPS = 4;
/** A pyramid's geometry: stored and content pixels of a tile (east x north), the gutter, levels and stored mips. */
export const GEOM_V1 = Object.freeze({ tileW: TILE, tileH: TILE, contentW: CONTENT, contentH: CONTENT, gutter: GUTTER, levels: LEVELS, mips: MIPS });
/** The geometry an index states (bake/ground.py: "tile", "content", "gutter", "levels", "mips"); the WebP pyramid's without them. */
export function geomOf(idx) {
  if (!idx?.content) return GEOM_V1;
  return Object.freeze({ tileW: idx.tile[0], tileH: idx.tile[1], contentW: idx.content[0], contentH: idx.content[1], gutter: idx.gutter, levels: idx.levels, mips: idx.mips ?? MIPS });
}
/** Levels a second the shader's finest usable level rises towards a newly resident one (CHOSEN: a tile fades in over a third of a second). */
export const FADE_LEVELS_PER_S = 3;

/** Tile (k, x, y) containing grid coordinates (u, v) in [0, 1] (u east, v north). */
export function tileAt(u, v, k) {
  const n = 1 << k;
  return [k, Math.min(n - 1, Math.max(0, Math.floor(u * n))), Math.min(n - 1, Math.max(0, Math.floor(v * n)))];
}

/** Texture coordinates (s, t in [0, 1], t from the image's top row) of (u, v) inside tile (k, x, y). */
export function tileUv(u, v, k, x, y, g = GEOM_V1) {
  const n = 1 << k;
  return [(g.gutter + (u * n - x) * g.contentW) / g.tileW, (g.gutter + (1 - (v * n - y)) * g.contentH) / g.tileH];
}

/** Metres per texel at level k, north-south and east-west, for the tile's extent in degrees at latitude `lat`. */
export function texelMetres(bounds, k, lat, g = GEOM_V1) {
  const n = 1 << k;
  return [(bounds.north - bounds.south) / (n * g.contentH) * 110950, (bounds.east - bounds.west) / (n * g.contentW) * 111320 * Math.cos(lat * Math.PI / 180)];
}

/**
 * The level whose texels match a footprint of `metres` per pixel (continuous), and the weights of the two levels
 * the shader blends: floor and floor + 1, never finer than `finest`. Mirrors the GLSL below.
 */
export function levelWeights(metres, texel0, finest, levels = LEVELS) {
  const want = Math.log2(texel0 / Math.max(metres, 1e-6));
  const l = Math.min(Math.max(want, 0), Math.max(finest, 0));
  const k0 = Math.floor(l), f = l - k0;
  return { level: l, k0, k1: Math.min(k0 + 1, levels - 1, Math.max(Math.ceil(finest), 0)), w1: k0 + 1 <= finest ? f : 0 };
}

const key = (k, x, y) => (k << 16) | (y << 8) | x;
/** The finest-level texture's byte per level: (level + 1) x 28 fits level 8 (252) in a byte. */
export const FINEST_STEP = 28;
export const tileKey = key;

/**
 * Which tiles to have resident, most needed first. `index`: Set of keys baked. `eye`: { u, v, metresU, metresV, agl,
 * fwdU, fwdV } (grid position, metres per unit of u and v, height above ground in metres, horizontal view direction
 * in u, v components normalised in metres). `pixel`: radians per pixel. `budget`: the cache size.
 * Returns an array of keys. Every wanted tile's parent is wanted before it.
 */
export function plan(index, bounds, eye, pixel, budget, bias = 1, geom = GEOM_V1) {
  const out = [], lat = (bounds.south + bounds.north) / 2;
  let frontier = index.has(key(0, 0, 0)) ? [[0, 0, 0]] : [];
  const scored = [];
  while (frontier.length) {
    const next = [];
    for (const [k, x, y] of frontier) {
      const n = 1 << k;
      // Nearest point of the tile to the eye, in metres; tiles behind the eye count as four times as far.
      const du = Math.max(x / n - eye.u, 0, eye.u - (x + 1) / n) * eye.metresU, dv = Math.max(y / n - eye.v, 0, eye.v - (y + 1) / n) * eye.metresV;
      const cu = ((x + 0.5) / n - eye.u) * eye.metresU, cv = ((y + 0.5) / n - eye.v) * eye.metresV;
      let behind = cu * eye.fwdU + cv * eye.fwdV < -0.5 * Math.max(eye.metresU, eye.metresV) / n ? 4 : 1;
      // Off to the side of the view (eye.halfFov: the horizontal half-angle seen, when the caller knows it): a tile whose
      // nearest point is outside the view's cone plus 0.25 rad (14 degrees, for the head turning while tiles arrive) and
      // farther than 1.5 heights (the ground below is seen whichever way the view turns) counts as three times as far.
      // On a phone held upright (27 degrees each side) the side ground took most of the cache: README, "The phone's picture".
      if (behind === 1 && eye.halfFov !== undefined) {
        const sx = Math.sign(cu) * du, sy = Math.sign(cv) * dv, g = Math.hypot(sx, sy);
        if (g > 1.5 * eye.agl && (sx * eye.fwdU + sy * eye.fwdV) / g < Math.cos(Math.min(Math.PI, eye.halfFov + 0.25))) behind = 3;
      }
      const d = Math.hypot(Math.hypot(du, dv) * behind, eye.agl);
      // Need: pixels covered by one texel of the level above at this distance (the root is always needed). A child
      // is never needed more than its parent (its texels are half the size, its nearest point no nearer), so sorting
      // by need keeps every parent ahead of its children.
      const need = k === 0 ? Infinity : Math.max(...texelMetres(bounds, k - 1, lat, geom)) / (d * pixel * bias);
      scored.push({ k, x, y, need });
      if (k + 1 >= geom.levels) continue;
      if (Math.max(...texelMetres(bounds, k, lat, geom)) / (d * pixel * bias) <= 1) continue;   // this level is fine enough here
      for (const [cx, cy] of [[2 * x, 2 * y], [2 * x + 1, 2 * y], [2 * x, 2 * y + 1], [2 * x + 1, 2 * y + 1]]) {
        if (index.has(key(k + 1, cx, cy))) next.push([k + 1, cx, cy]);
      }
    }
    frontier = next;
  }
  scored.sort((a, b) => b.need - a.need || a.k - b.k);
  for (const s of scored) { if (out.length >= budget) break; out.push(key(s.k, s.x, s.y)); }
  return out;
}

/**
 * Page-table contents for a set of resident tiles: per level k, a 2^k x 2^k Uint32Array of layer + 1 (0 absent),
 * and the finest resident level per finest-level cell minimised over 3 x 3 cells, as bytes (level + 1) x FINEST_STEP (0 none).
 * A tile counts only if its parent does, so the finest level at a cell has every coarser level under it.
 */
export function pageTables(resident, levels = LEVELS) {
  // Level by level from the root: each cell's finest resident level is its own level where its tile is resident (and so
  // counts: its parent did), else its parent's. 87,381 cells in all instead of filling the finest grid once per tile
  // (up to 9 x 65,536 writes); then the 3 x 3 minimum as two separable passes. It runs on every frame that uploads a
  // tile, so it was a main-thread hitch on a phone.
  const pages = [];
  let above = null;
  for (let k = 0; k < levels; k++) {
    const n = 1 << k, page = new Uint32Array(n * n), fin = new Int8Array(n * n);
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
      const up = k > 0 ? (y >> 1) * (n >> 1) + (x >> 1) : -1;
      const parentOk = k === 0 || pages[k - 1][up] !== 0;
      const layer = parentOk ? resident.get(key(k, x, y)) : undefined;
      if (layer !== undefined) { page[y * n + x] = layer + 1; fin[y * n + x] = k; }
      else fin[y * n + x] = k > 0 ? above[up] : -1;
    }
    pages.push(page); above = fin;
  }
  const N = 1 << (levels - 1), finest = above;
  const rowMin = new Int8Array(N * N), smooth = new Uint8Array(N * N);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const r = y * N;
    rowMin[r + x] = Math.min(finest[r + Math.max(0, x - 1)], finest[r + x], finest[r + Math.min(N - 1, x + 1)]);
  }
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const m = Math.min(rowMin[Math.max(0, y - 1) * N + x], rowMin[y * N + x], rowMin[Math.min(N - 1, y + 1) * N + x]);
    smooth[y * N + x] = (m + 1) * FINEST_STEP;
  }
  const top = pages[levels - 1].map((v, i) => v | ((smooth[i] / FINEST_STEP * FINEST_FIXED) << FINEST_SHIFT));
  return { pages, finest, smooth, top };
}

/**
 * The page tables kept up to date tile by tile: `pageTables`' result, recomputed only under the tiles that changed (a
 * tile's footprint on the finer levels, and one cell round it in the smoothed finest level), with the rows each level
 * needs uploaded. pageTables whole took 3 to 9 ms on every frame that uploaded or evicted a tile, 300 frames in a
 * 45 s flight on a desktop (gradsim-pacing-2026-12-12). Same tables as pageTables (test/imagery-pages.test.mjs).
 * `apply(resident, changed)`: `changed` the keys set or deleted since the last call. Returns the levels' changed row
 * ranges ([lo, hi) per level, or null), the finest level's rows holding `top`'s codes.
 */
export function createPageTables() {
  const N = 1 << (LEVELS - 1);
  const pages = [], fins = [];
  for (let k = 0; k < LEVELS; k++) { const n = 1 << k; pages.push(new Uint32Array(n * n)); fins.push(new Int8Array(n * n).fill(-1)); }
  const rowMin = new Int8Array(N * N).fill(-1), smooth = new Uint8Array(N * N), top = new Uint32Array(N * N);
  const rows = new Array(LEVELS).fill(null);
  const mark = (k, lo, hi) => { const r = rows[k]; rows[k] = r ? [Math.min(r[0], lo), Math.max(r[1], hi)] : [lo, hi]; };
  function cell(resident, k, x, y) {
    const n = 1 << k, i = y * n + x, up = k > 0 ? (y >> 1) * (n >> 1) + (x >> 1) : -1;
    const parentOk = k === 0 || pages[k - 1][up] !== 0;
    const layer = parentOk ? resident.get(key(k, x, y)) : undefined;
    if (layer !== undefined) { pages[k][i] = layer + 1; fins[k][i] = k; } else { pages[k][i] = 0; fins[k][i] = k > 0 ? fins[k - 1][up] : -1; }
  }
  function under(resident, k, x, y) {
    for (let j = k; j < LEVELS; j++) {
      const s = j - k, x0 = x << s, x1 = (x + 1) << s, y0 = y << s, y1 = (y + 1) << s;
      for (let yy = y0; yy < y1; yy++) for (let xx = x0; xx < x1; xx++) cell(resident, j, xx, yy);
      mark(j, y0, y1);
    }
    // The finest level's footprint, its row minimum one column wider, its 3 x 3 minimum one cell wider still.
    const s = LEVELS - 1 - k, fx0 = x << s, fx1 = (x + 1) << s, fy0 = y << s, fy1 = (y + 1) << s, finest = fins[LEVELS - 1];
    const cx0 = Math.max(0, fx0 - 1), cx1 = Math.min(N, fx1 + 1), cy0 = Math.max(0, fy0 - 1), cy1 = Math.min(N, fy1 + 1);
    for (let yy = fy0; yy < fy1; yy++) for (let xx = cx0; xx < cx1; xx++) {
      const r = yy * N;
      rowMin[r + xx] = Math.min(finest[r + Math.max(0, xx - 1)], finest[r + xx], finest[r + Math.min(N - 1, xx + 1)]);
    }
    const page = pages[LEVELS - 1];
    for (let yy = cy0; yy < cy1; yy++) for (let xx = cx0; xx < cx1; xx++) {
      const m = Math.min(rowMin[Math.max(0, yy - 1) * N + xx], rowMin[yy * N + xx], rowMin[Math.min(N - 1, yy + 1) * N + xx]);
      const i = yy * N + xx;
      smooth[i] = (m + 1) * FINEST_STEP;
      top[i] = page[i] | ((m + 1) * FINEST_FIXED) << FINEST_SHIFT;
    }
    mark(LEVELS - 1, cy0, cy1);
  }
  return {
    pages, top, smooth, finest: fins[LEVELS - 1],
    apply(resident, changed) {
      rows.fill(null);
      // Coarsest first: a coarse tile's footprint covers its descendants', which then need no pass of their own.
      const keys = [...changed].sort((a, b) => (a >> 16) - (b >> 16));
      const done = new Set();
      for (const kk of keys) {
        const k = kk >> 16, y = (kk >> 8) & 255, x = kk & 255;
        let covered = false;
        for (let j = 0; j < k && !covered; j++) covered = done.has(key(j, x >> (k - j), y >> (k - j)));
        if (covered) continue;
        under(resident, k, x, y);
        done.add(kk);
      }
      return rows.slice();
    },
  };
}

/**
 * A Map of the resident tiles that remembers which keys were set or deleted since `taken()` (for createPageTables).
 */
export class TrackedMap extends Map {
  constructor() { super(); this.changed = new Set(); }
  set(k, v) { super.set(k, v); this.changed?.add(k); return this; }
  delete(k) { const r = super.delete(k); if (r) this.changed.add(k); return r; }
  taken() { const c = this.changed; this.changed = new Set(); return c; }
}

/** The bit the usable-level code starts at in the finest page table's texels; layer + 1 is below it (at most 65,535 layers). */
export const FINEST_SHIFT = 16, FINEST_FIXED = 256;

/**
 * The usable level per finest-level cell, moved towards its target (pageTables' `smooth`, as levels): down at once (a
 * tile that left is gone), up at FADE_LEVELS_PER_S; a cell with nothing usable takes its target at once (the first
 * tiles of a place are not faded in from nothing). `anim`: Float32Array of levels (-1 none), changed in place.
 * Returns whether any cell is still short of its target.
 */
export function stepFade(anim, smooth, dt) {
  const up = FADE_LEVELS_PER_S * dt;
  let moving = false;
  for (let i = 0; i < anim.length; i++) {
    const t = smooth[i] / FINEST_STEP - 1, a = anim[i];
    if (a === t) continue;
    if (a > t || a < 0) anim[i] = t;
    else { const b = Math.min(t, a + up); anim[i] = b; if (b < t) moving = true; }
  }
  return moving;
}

/**
 * A pyramid's page table on the GPU (the header): R32UI, `levels` mip levels. `write(resident, changed, dt)` rebuilds
 * it from the resident tiles (Map of key -> layer) when `changed`, steps the fade by `dt` seconds, and uploads only the
 * rows that differ from what the texture holds (a texture being drawn with can make a whole-texture upload wait for
 * the GPU: whole, these writes took up to 14 ms of main thread in headless measurement).
 */
export function createPageTable(gl, levels) {
  const N = 1 << (levels - 1);
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texStorage2D(gl.TEXTURE_2D, levels, gl.R32UI, N, N);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST_MIPMAP_NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.bindTexture(gl.TEXTURE_2D, null);
  const anim = new Float32Array(N * N).fill(-1), top = new Uint32Array(N * N);
  let tables = null, written = null, fading = false;
  const changedRows = (a, b, w) => {
    let lo = -1, hi = -1;
    for (let i = 0; i < a.length; i++) if (!b || a[i] !== b[i]) { const r = (i / w) | 0; if (lo < 0) lo = r; hi = r; }
    return lo < 0 ? null : [lo, hi + 1];
  };
  return {
    tex, levels,
    /** Whether a tile is still being faded in. */
    get fading() { return fading; },
    write(resident, changed, dt) {
      if (!changed && !fading && tables) return;
      if (levels === LEVELS && resident instanceof TrackedMap) {
        tables ??= createPageTables();
        if (changed) tables.apply(resident, resident.taken());
      } else if (changed || !tables) tables = pageTables(resident, levels);
      fading = stepFade(anim, tables.smooth, Math.min(Math.max(dt, 0), 0.1));
      const base = tables.pages[levels - 1];
      for (let i = 0; i < top.length; i++) top[i] = (base[i] | (Math.round((anim[i] + 1) * FINEST_FIXED) << FINEST_SHIFT)) >>> 0;
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      for (let k = 0; k < levels; k++) {
        const n = 1 << k, src = k === levels - 1 ? top : tables.pages[k], rows = changedRows(src, written?.[k], n);
        if (rows) gl.texSubImage2D(gl.TEXTURE_2D, levels - 1 - k, 0, rows[0], n, rows[1] - rows[0], gl.RED_INTEGER, gl.UNSIGNED_INT, src.subarray(rows[0] * n, rows[1] * n));
      }
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
      gl.bindTexture(gl.TEXTURE_2D, null);
      // Copies: createPageTables changes its arrays in place, and one compared with itself never has a row to upload.
      written = tables.pages.map((p, k) => (k === levels - 1 ? top : p).slice());
    },
    /** The usable level at a finest-level cell now (for checks). */
    usable: (i) => anim[i],
    dispose() { gl.deleteTexture(tex); },
  };
}

/** Sets a ground program's imagery uniforms for a pyramid's geometry (`U`: the program's uniform locations by name). */
export function bindImageryGeometry(gl, U, g, texel0Metres) {
  if (U.u_imgTexel0) gl.uniform2f(U.u_imgTexel0, g.contentW, g.contentH);
  if (U.u_imgGeom) gl.uniform4f(U.u_imgGeom, g.gutter / g.tileW, g.gutter / g.tileH, g.contentW / g.tileW, g.contentH / g.tileH);
  if (U.u_imgLod) gl.uniform2f(U.u_imgLod, g.levels - 1, texel0Metres);
}

/**
 * Bytes of GPU memory for `layers` resident tiles and the page tables. `blockBytes`: 0 for uncompressed RGBA8 (4 bytes
 * a texel), else the bytes of one 4 x 4 block of the compressed format (16: ASTC 4x4, BC7, ETC2 RGBA; 8: ETC2 RGB, BC1).
 */
export function imageryMemory(layers, g = GEOM_V1, blockBytes = 0) {
  let bytes = 0;
  for (let m = 0; m < g.mips; m++) {
    const w = g.tileW >> m, h = g.tileH >> m;
    bytes += blockBytes ? Math.ceil(w / 4) * Math.ceil(h / 4) * blockBytes : w * h * 4;
  }
  const N = 1 << (g.levels - 1);
  let pageTexels = 0;
  for (let m = 0, s = N; m < g.levels; m++, s >>= 1) pageTexels += s * s;
  return { tiles: layers * bytes, pages: pageTexels * 4, perLayer: bytes };
}

/**
 * GLSL: `vec4 imagery(vec2 uv, vec2 dx, vec2 dy)` returns the photograph's linear colour and its weight (0 where no
 * tile is resident) at grid coordinates uv (0..1, u east, v north) with the uv's screen derivatives.
 * Needs uniforms u_imgArray (sampler2DArray), u_imgPages (usampler2D) and the pyramid's geometry (bindImageryGeometry):
 * u_imgTexel0 (content texels of level 0 per unit of u and v), u_imgGeom (gutter / tile and content / tile, per
 * axis), u_imgLod (the finest level's index; metres per level-0 texel, the coarser axis).
 */
export const IMAGERY_GLSL = `
uniform highp sampler2DArray u_imgArray; uniform highp usampler2D u_imgPages;
uniform vec2 u_imgTexel0; uniform vec4 u_imgGeom; uniform vec2 u_imgLod;
vec3 imgTile(vec2 uv, int k, vec2 dx, vec2 dy, out float ok) {
  float n = float(1 << k);
  vec2 t = uv * n;
  ivec2 c = clamp(ivec2(floor(t)), ivec2(0), ivec2(int(n) - 1));
  uint layer = texelFetch(u_imgPages, c, int(u_imgLod.x) - k).r & ${(1 << FINEST_SHIFT) - 1}u;
  ok = layer > 0u ? 1.0 : 0.0;
  if (layer == 0u) return vec3(0.0);
  vec2 local = t - vec2(c);
  vec2 st = u_imgGeom.xy + vec2(local.x, 1.0 - local.y) * u_imgGeom.zw;
  vec2 g = n * u_imgGeom.zw;
  return textureGrad(u_imgArray, vec3(st, float(layer - 1u)), vec2(dx.x, -dx.y) * g, vec2(dy.x, -dy.y) * g).rgb;
}
/** The finest level usable at uv (-1: none), smooth in space and time: the codes in the finest page table's high bits, interpolated between cells. */
float imgFinest(vec2 uv) {
  int top = int(u_imgLod.x);
  vec2 q = uv * float(1 << top) - 0.5, fl = floor(q), f = q - fl; ivec2 i = ivec2(fl), m = ivec2((1 << top) - 1);
  float a = float(texelFetch(u_imgPages, clamp(i, ivec2(0), m), 0).r >> ${FINEST_SHIFT}), b = float(texelFetch(u_imgPages, clamp(i + ivec2(1, 0), ivec2(0), m), 0).r >> ${FINEST_SHIFT});
  float c = float(texelFetch(u_imgPages, clamp(i + ivec2(0, 1), ivec2(0), m), 0).r >> ${FINEST_SHIFT}), d = float(texelFetch(u_imgPages, clamp(i + ivec2(1, 1), ivec2(0), m), 0).r >> ${FINEST_SHIFT});
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y) * ${(1 / FINEST_FIXED).toFixed(8)} - 1.0;
}
vec4 imagery(vec2 uv, vec2 dx, vec2 dy) {
  float finest = imgFinest(uv);
  if (finest < -0.5) return vec4(0.0);
  // Footprint in level-0 texels: the longer axis, shortened by what anisotropic filtering resolves (up to 8 times).
  vec2 ax = dx * u_imgTexel0, ay = dy * u_imgTexel0;
  float major = max(length(ax), length(ay)), minor = min(length(ax), length(ay));
  float level = clamp(-log2(max(max(minor, major / 8.0), 1e-6)), 0.0, max(finest, 0.0));
  int k0 = int(floor(level)); float f = level - float(k0);
  float ok0, ok1;
  vec3 c = imgTile(uv, k0, dx, dy, ok0);
  if (f > 0.004 && k0 < int(u_imgLod.x)) {
    vec3 c1 = imgTile(uv, k0 + 1, dx, dy, ok1);
    if (ok1 > 0.5) c = mix(c, c1, f);
  }
  return vec4(c, ok0);
}`;

/**
 * The GPU side of the WebP pyramid. `base`: URL of the world directory; `entry`: the manifest's imagery entry;
 * `shared` (render.js): { array, scheduler, reserve } - the continental world's photo array (world/texpool.js), whose
 * layers these tiles take from a common least-recently-used pool, and its one streaming scheduler (world/stream.js),
 * which fetches, decodes and uploads them within the frame's budget. Fetching starts at once; nothing blocks a frame.
 * `update(eye, pixel, bias)` replans (call each frame: it does the work only when needed).
 */
export function createImagery(gl, caps, base, entry, layers, fetchBytes = async (u) => (await fetch(u)).arrayBuffer(), shared = null) {
  if (!shared) throw new Error("createImagery needs the shared photo array and scheduler (render.js)");
  return createSharedImagery(gl, base, entry, layers, fetchBytes, shared);
}

/**
 * The same virtual texture as a client of the shared photo array and the streaming scheduler (render.js passes them):
 * plan, page tables and shader unchanged; the tiles' layers come from the shared pool (evicted least recently used
 * across both clients, never a tile wanted this frame) and their fetch, hash check, decode and upload are scheduler jobs.
 */
function createSharedImagery(gl, base, entry, layers, fetchBytes, { array: arr, scheduler, reserve = 0 }) {
  const table = createPageTable(gl, LEVELS), pages = table.tex;
  let lastWrite = 0;
  const OWNER = "naip-" + entry.sha256.slice(0, 8);
  const state = { index: null, hashes: new Map(), resident: new TrackedMap(), wanted: [], wantedSet: new Set(), uploaded: 0, failed: 0, bytes: 0, dirty: true, lastPlan: null, error: null, frame: 0, dirtyPlan: false };
  arr.onEvict(OWNER, (k) => { const kk = Number(k.slice(OWNER.length + 1)); state.resident.delete(kk); state.dirty = true; state.dirtyPlan = true; });
  const dir = base + entry.dir + "/";
  const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
  (async () => {
    try {
      const text = await fetchBytes(base + entry.file);
      if (globalThis.crypto?.subtle && hex(await crypto.subtle.digest("SHA-256", text)) !== entry.sha256) throw new Error("imagery index does not match the manifest");
      const idx = JSON.parse(new TextDecoder().decode(text));
      state.index = { ...idx, keys: new Set(idx.tiles.map(([k, x, y]) => key(k, x, y))) };
      for (const [k, x, y, h] of idx.tiles) state.hashes.set(key(k, x, y), h);
      state.dirty = true;
    } catch (err) { state.error = String(err); }
  })();
  const packs = { table: null, bytes: new Map() };
  const packTable = () => (packs.table ??= fetchBytes(base + entry.packs.file).then((b) => JSON.parse(new TextDecoder().decode(b))));
  async function tileBytes(k, x, y) {
    if (!entry.packs) return fetchBytes(`${dir}${k}-${x}-${y}.webp`);
    const table = await packTable();
    const at = table.where[`${k}-${x}-${y}`];
    if (!at) throw new Error(`imagery tile ${k}-${x}-${y} is in no pack`);
    const [p, offset, length] = at;
    if (!packs.bytes.has(p)) packs.bytes.set(p, fetchBytes(dir + table.packs[p]));
    return (await packs.bytes.get(p)).slice(offset, offset + length);
  }
  const job = (kk) => {
    const k = kk >> 16, y = (kk >> 8) & 255, x = kk & 255;
    return {
      async load() {
        const buf = await tileBytes(k, x, y);
        if (globalThis.crypto?.subtle && hex(await crypto.subtle.digest("SHA-256", buf)).slice(0, 16) !== state.hashes.get(kk)) throw new Error(`imagery tile ${k}-${x}-${y} does not match its hash`);
        const bmp = await createImageBitmap(new Blob([buf], { type: "image/webp" }), { premultiplyAlpha: "none", colorSpaceConversion: "none" });
        state.bytes += buf.byteLength; bmp.byteLength = buf.byteLength;
        return bmp;
      },
      upload(bmp) {
        if (!state.wantedSet.has(kk) || state.resident.has(kk)) { bmp.close?.(); return false; }
        const layer = arr.alloc(OWNER + ":" + kk);
        if (layer === null) { bmp.close?.(); return false; }
        arr.upload(layer, bmp); bmp.close?.();
        state.resident.set(kk, layer); state.uploaded++; state.dirty = true;
        return true;
      },
      drop: (bmp) => bmp?.close?.(),
    };
  };
  return {
    get array() { return arr.tex; }, pages, get layers() { return arr.layers; }, shared: true, geom: GEOM_V1,
    /** Metres per level-0 texel (the coarser axis). */
    get texel0Metres() { const b = state.index?.bounds; return b ? Math.max(...texelMetres(b, 0, (b.south + b.north) / 2)) : 115.57; },
    update(eye, pixel, bias) {
      state.frame++;
      if (!state.index) return;
      const moved = !state.lastPlan || Math.hypot((eye.u - state.lastPlan.u) * eye.metresU, (eye.v - state.lastPlan.v) * eye.metresV) > 30
        || Math.abs(eye.agl - state.lastPlan.agl) > 0.1 * Math.max(eye.agl, 30) || eye.fwdU * state.lastPlan.fwdU + eye.fwdV * state.lastPlan.fwdV < 0.97;
      const c0 = performance.now();
      if (moved || state.dirtyPlan) {
        // The shared array's size now (it is made again at a tier change), less what the continental base may hold in
        // a region's frame (`reserve`): the two clients then never take each other's layers back and forth.
        state.wanted = plan(state.index.keys, state.index.bounds, eye, pixel, arr.layers - reserve - 4, bias);
        state.wantedSet = new Set(state.wanted);
        state.lastPlan = { ...eye }; state.dirtyPlan = false;
      }
      // Every frame: touch what is resident and wanted (so the shared pool keeps it), ask the scheduler for the rest,
      // most needed first (the plan's order; one class with the continental base's view: world/stream.js).
      const n = state.wanted.length;
      state.wanted.forEach((kk, rank) => {
        if (state.resident.has(kk)) { arr.pool.touch(OWNER + ":" + kk); return; }
        const id = OWNER + ":" + kk;
        scheduler.want(id, 1.5e6 + (n - rank), scheduler.pending(id) ? null : job(kk));
      });
      const c1 = performance.now();
      table.write(state.resident, state.dirty, (c1 - (lastWrite || c1)) / 1000); state.dirty = false; lastWrite = c1;
      state.ms = { plan: c1 - c0, upload: 0, pages: performance.now() - c1, uploads: 0 };
    },
    uploads: () => state.uploaded,
    settled: () => !!state.index && !table.fading && state.wanted.every((kk) => state.resident.has(kk)),
    inspect: () => ({ ready: !!state.index, error: state.error, resident: state.resident.size, wanted: state.wanted.length, loading: 0,
      uploaded: state.uploaded, failed: state.failed, lastMs: state.ms ?? null, downloadedBytes: state.bytes, layers, gpuBytes: imageryMemory(layers),
      finestResident: Math.max(-1, ...[...state.resident.keys()].map((kk) => kk >> 16)), shared: true }),
  };
}
