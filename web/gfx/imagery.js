// Aerial imagery as the ground's albedo: USDA NAIP orthophotos (bake/imagery.py), streamed as a virtual texture.
//
// The bake cut the photographs into a pyramid of 256-pixel WebP tiles over the terrain tile's latitude-longitude
// extent: level k has 2^k x 2^k tiles, x east and y north from the south-west corner; 240 pixels cover a tile and an
// 8-pixel gutter of the neighbouring ground surrounds them. Levels 0-4 cover everything, 5-7 the airport.
//
// On the GPU (a virtual texture: Barrett 2008, "Sparse virtual textures", GDC; van Waveren 2009, "id Tech 5
// challenges: from texture virtualization to massive parallelization", SIGGRAPH):
//   - a TEXTURE_2D_ARRAY of `layers` 256 x 256 SRGB8_ALPHA8 layers with 4 mip levels (the gutter keeps mips 0-3
//     free of other tiles' pixels), anisotropic filtering: the resident tiles (an LRU cache);
//   - a page table, R16UI with 9 mip levels: level m holds, for the pyramid's level 8 - m, layer + 1 of each
//     resident tile (0 absent) - one texelFetch finds a tile at any level;
//   - the finest resident level per level-8 cell, minimised over the 3 x 3 neighbourhood and read with bilinear
//     filtering, so that the level a fragment may use changes smoothly across the edge of finer coverage (no seam).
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

/** Tile layout, as baked. */
export const TILE = 256, GUTTER = 8, CONTENT = TILE - 2 * GUTTER, LEVELS = 9, MIPS = 4;

/** Tile (k, x, y) containing grid coordinates (u, v) in [0, 1] (u east, v north). */
export function tileAt(u, v, k) {
  const n = 1 << k;
  return [k, Math.min(n - 1, Math.max(0, Math.floor(u * n))), Math.min(n - 1, Math.max(0, Math.floor(v * n)))];
}

/** Texture coordinates (s, t in [0, 1], t from the image's top row) of (u, v) inside tile (k, x, y). */
export function tileUv(u, v, k, x, y) {
  const n = 1 << k;
  return [(GUTTER + (u * n - x) * CONTENT) / TILE, (GUTTER + (1 - (v * n - y)) * CONTENT) / TILE];
}

/** Metres per texel at level k, north-south and east-west, for the tile's extent in degrees at latitude `lat`. */
export function texelMetres(bounds, k, lat) {
  const n = CONTENT * (1 << k);
  return [(bounds.north - bounds.south) / n * 110950, (bounds.east - bounds.west) / n * 111320 * Math.cos(lat * Math.PI / 180)];
}

/**
 * The level whose texels match a footprint of `metres` per pixel (continuous), and the weights of the two levels
 * the shader blends: floor and floor + 1, never finer than `finest`. Mirrors the GLSL below.
 */
export function levelWeights(metres, texel0, finest) {
  const want = Math.log2(texel0 / Math.max(metres, 1e-6));
  const l = Math.min(Math.max(want, 0), Math.max(finest, 0));
  const k0 = Math.floor(l), f = l - k0;
  return { level: l, k0, k1: Math.min(k0 + 1, LEVELS - 1, Math.max(Math.ceil(finest), 0)), w1: k0 + 1 <= finest ? f : 0 };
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
export function plan(index, bounds, eye, pixel, budget, bias = 1) {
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
      const need = k === 0 ? Infinity : Math.max(...texelMetres(bounds, k - 1, lat)) / (d * pixel * bias);
      scored.push({ k, x, y, need });
      if (k + 1 >= LEVELS) continue;
      if (Math.max(...texelMetres(bounds, k, lat)) / (d * pixel * bias) <= 1) continue;   // this level is fine enough here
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
 * Page-table contents for a set of resident tiles: per level k, a 2^k x 2^k Uint16Array of layer + 1 (0 absent),
 * and the finest resident level per finest-level cell minimised over 3 x 3 cells, as bytes (level + 1) x FINEST_STEP (0 none).
 * A tile counts only if its parent does, so the finest level at a cell has every coarser level under it.
 */
export function pageTables(resident) {
  // Level by level from the root: each cell's finest resident level is its own level where its tile is resident (and so
  // counts: its parent did), else its parent's. 87,381 cells in all instead of filling the level-8 grid once per tile
  // (up to 9 x 65,536 writes); then the 3 x 3 minimum as two separable passes. Same result as before, about 15 times
  // less work: it runs on every frame that uploads a tile, so it was a main-thread hitch on a phone.
  const pages = [];
  let above = null;
  for (let k = 0; k < LEVELS; k++) {
    const n = 1 << k, page = new Uint16Array(n * n), fin = new Int8Array(n * n);
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
      const up = k > 0 ? (y >> 1) * (n >> 1) + (x >> 1) : -1;
      const parentOk = k === 0 || pages[k - 1][up] !== 0;
      const layer = parentOk ? resident.get(key(k, x, y)) : undefined;
      if (layer !== undefined) { page[y * n + x] = layer + 1; fin[y * n + x] = k; }
      else fin[y * n + x] = k > 0 ? above[up] : -1;
    }
    pages.push(page); above = fin;
  }
  const N = 1 << (LEVELS - 1), finest = above;
  const rowMin = new Int8Array(N * N), smooth = new Uint8Array(N * N);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const r = y * N;
    rowMin[r + x] = Math.min(finest[r + Math.max(0, x - 1)], finest[r + x], finest[r + Math.min(N - 1, x + 1)]);
  }
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const m = Math.min(rowMin[Math.max(0, y - 1) * N + x], rowMin[y * N + x], rowMin[Math.min(N - 1, y + 1) * N + x]);
    smooth[y * N + x] = (m + 1) * FINEST_STEP;
  }
  return { pages, finest, smooth };
}

/** Bytes of GPU memory for `layers` resident tiles (4 mip levels, 4 bytes a texel), plus the page tables. */
export function imageryMemory(layers) {
  let texels = 0;
  for (let m = 0, s = TILE; m < MIPS; m++, s >>= 1) texels += s * s;
  const N = 1 << (LEVELS - 1);
  let pageTexels = 0;
  for (let m = 0, s = N; m < LEVELS; m++, s >>= 1) pageTexels += s * s;
  return { tiles: layers * texels * 4, pages: pageTexels * 2 + N * N, perLayer: texels * 4 };
}

/**
 * GLSL: `vec4 imagery(vec2 uv, vec2 dx, vec2 dy)` returns the photograph's linear colour and its weight (0 where no
 * tile is resident) at grid coordinates uv (0..1, u east, v north) with the uv's screen derivatives.
 * Needs uniforms u_imgArray (sampler2DArray), u_imgPages (usampler2D), u_imgFinest (sampler2D), u_imgTexel0 (texels
 * of level 0 per unit of u and v).
 */
export const IMAGERY_GLSL = `
uniform highp sampler2DArray u_imgArray; uniform highp usampler2D u_imgPages; uniform sampler2D u_imgFinest;
uniform vec2 u_imgTexel0;
vec3 imgTile(vec2 uv, int k, vec2 dx, vec2 dy, out float ok) {
  float n = float(1 << k);
  vec2 t = uv * n;
  ivec2 c = clamp(ivec2(floor(t)), ivec2(0), ivec2(int(n) - 1));
  uint layer = texelFetch(u_imgPages, c, ${LEVELS - 1} - k).r;
  ok = layer > 0u ? 1.0 : 0.0;
  if (layer == 0u) return vec3(0.0);
  vec2 local = t - vec2(c);
  vec2 st = (vec2(${GUTTER}.0) + vec2(local.x, 1.0 - local.y) * ${CONTENT}.0) / ${TILE}.0;
  float g = n * ${CONTENT}.0 / ${TILE}.0;
  return textureGrad(u_imgArray, vec3(st, float(layer - 1u)), vec2(dx.x, -dx.y) * g, vec2(dy.x, -dy.y) * g).rgb;
}
vec4 imagery(vec2 uv, vec2 dx, vec2 dy) {
  float finest = texture(u_imgFinest, uv).r * (255.0 / ${28}.0) - 1.0;
  if (finest < -0.5) return vec4(0.0);
  // Footprint in level-0 texels: the longer axis, shortened by what anisotropic filtering resolves (up to 8 times).
  vec2 ax = dx * u_imgTexel0, ay = dy * u_imgTexel0;
  float major = max(length(ax), length(ay)), minor = min(length(ax), length(ay));
  float level = clamp(-log2(max(max(minor, major / 8.0), 1e-6)), 0.0, max(finest, 0.0));
  int k0 = int(floor(level)); float f = level - float(k0);
  float ok0, ok1;
  vec3 c = imgTile(uv, k0, dx, dy, ok0);
  if (f > 0.004 && k0 < ${LEVELS - 1}) {
    vec3 c1 = imgTile(uv, k0 + 1, dx, dy, ok1);
    if (ok1 > 0.5) c = mix(c, c1, f);
  }
  return vec4(c, ok0);
}`;

/**
 * The GPU side. `base`: URL of the world directory; `entry`: the manifest's imagery entry; `layers`: cache size.
 * Fetching starts at once; nothing blocks a frame. `update(eye, pixel, bias)` replans (call each frame: it does the
 * work only when needed) and uploads at most `perFrame` arrived tiles.
 */
export function createImagery(gl, caps, base, entry, layers, fetchBytes = async (u) => (await fetch(u)).arrayBuffer(), shared = null) {
  const N = 1 << (LEVELS - 1);
  // `shared` (render.js): { array, scheduler } - the continental world's photo array (world/texpool.js), whose layers
  // these tiles take from a common least-recently-used pool, and its one streaming scheduler (world/stream.js), which
  // fetches, decodes and uploads them within the frame's budget. Without it (tests), this module's own cache and queue.
  if (shared) return createSharedImagery(gl, base, entry, layers, fetchBytes, shared);
  const array = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D_ARRAY, array);
  gl.texStorage3D(gl.TEXTURE_2D_ARRAY, MIPS, gl.SRGB8_ALPHA8, TILE, TILE, layers);
  gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAX_LEVEL, MIPS - 1);
  if (caps.anisotropy) gl.texParameterf(gl.TEXTURE_2D_ARRAY, caps.anisotropy.ext.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(8, caps.anisotropy.max));
  const pages = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, pages);
  gl.texStorage2D(gl.TEXTURE_2D, LEVELS, gl.R16UI, N, N);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST_MIPMAP_NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  const finestTex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, finestTex);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, N, N, 0, gl.RED, gl.UNSIGNED_BYTE, new Uint8Array(N * N));
  for (const [p, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, p, v);
  // Scratch: one tile, mipmapped, copied level by level into its layer.
  const scratch = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, scratch);
  gl.texStorage2D(gl.TEXTURE_2D, MIPS, gl.SRGB8_ALPHA8, TILE, TILE);
  gl.bindTexture(gl.TEXTURE_2D, null);
  const readFb = gl.createFramebuffer();

  const state = { index: null, hashes: new Map(), resident: new Map(), lru: new Map(), free: [], loading: new Set(), arrived: [], wanted: [],
    failed: 0, uploaded: 0, bytes: 0, dirty: true, lastPlan: null, error: null, frame: 0 };
  for (let l = layers - 1; l >= 0; l--) state.free.push(l);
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

  // A host that serves few file types gets the tiles in packs (bake/pack_text.py): each pack is the
  // tiles of one block of one level end to end, and the packs file says where each tile lies. The
  // tile's own hash is still checked after slicing, so a pack cannot change what a tile holds.
  const packs = { table: null, bytes: new Map() };
  const packTable = () => (packs.table ??= fetchBytes(base + entry.packs.file).then((b) => JSON.parse(new TextDecoder().decode(b))));
  async function tileBytes(kk, k, x, y) {
    if (!entry.packs) return fetchBytes(`${dir}${k}-${x}-${y}.webp`);
    const table = await packTable();
    const at = table.where[`${k}-${x}-${y}`];
    if (!at) throw new Error(`imagery tile ${k}-${x}-${y} is in no pack`);
    const [p, offset, length] = at;
    if (!packs.bytes.has(p)) packs.bytes.set(p, fetchBytes(dir + table.packs[p]));
    return (await packs.bytes.get(p)).slice(offset, offset + length);
  }

  async function load(kk) {
    const k = kk >> 16, y = (kk >> 8) & 255, x = kk & 255;
    state.loading.add(kk);
    try {
      const buf = await tileBytes(kk, k, x, y);
      if (globalThis.crypto?.subtle && hex(await crypto.subtle.digest("SHA-256", buf)).slice(0, 16) !== state.hashes.get(kk)) throw new Error(`imagery tile ${k}-${x}-${y} does not match its hash`);
      const bitmap = await createImageBitmap(new Blob([buf], { type: "image/webp" }), { premultiplyAlpha: "none", colorSpaceConversion: "none" });
      state.bytes += buf.byteLength;
      state.arrived.push({ kk, bitmap });
    } catch (err) { state.failed++; state.error = String(err); }
    state.loading.delete(kk);
  }

  function upload({ kk, bitmap }) {
    if (!state.wantedSet?.has(kk) || state.resident.has(kk)) { bitmap.close?.(); return false; }
    if (!state.free.length) {
      // Evict the least recently wanted tile that is not wanted now.
      let victim = null, oldest = Infinity;
      for (const [rk, frame] of state.lru) if (!state.wantedSet.has(rk) && frame < oldest) { oldest = frame; victim = rk; }
      if (victim === null) { bitmap.close?.(); return false; }
      state.free.push(state.resident.get(victim)); state.resident.delete(victim); state.lru.delete(victim);
    }
    const layer = state.free.pop();
    gl.bindTexture(gl.TEXTURE_2D, scratch);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, bitmap);
    bitmap.close?.();
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, array);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, readFb);
    for (let m = 0; m < MIPS; m++) {
      gl.framebufferTexture2D(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, scratch, m);
      gl.copyTexSubImage3D(gl.TEXTURE_2D_ARRAY, m, 0, 0, layer, 0, 0, TILE >> m, TILE >> m);
    }
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, null); gl.bindTexture(gl.TEXTURE_2D, null);
    state.resident.set(kk, layer); state.lru.set(kk, state.frame);
    state.uploaded++; state.dirty = true;
    return true;
  }

  // Only the rows that changed since the last write are sent (a texture being drawn with can make a whole-texture upload
  // wait for the GPU: whole, these writes took up to 14 ms of main thread in headless measurement).
  let written = null;
  const changedRows = (a, b, w) => {
    let lo = -1, hi = -1;
    for (let i = 0; i < a.length; i++) if (!b || a[i] !== b[i]) { const r = (i / w) | 0; if (lo < 0) lo = r; hi = r; }
    return lo < 0 ? null : [lo, hi + 1];
  };
  function writePages() {
    const { pages, smooth } = pageTables(state.resident);
    gl.bindTexture(gl.TEXTURE_2D, pages_);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    for (let k = 0; k < LEVELS; k++) {
      const n = 1 << k, rows = changedRows(pages[k], written?.pages[k], n);
      if (rows) gl.texSubImage2D(gl.TEXTURE_2D, LEVELS - 1 - k, 0, rows[0], n, rows[1] - rows[0], gl.RED_INTEGER, gl.UNSIGNED_SHORT, pages[k].subarray(rows[0] * n, rows[1] * n));
    }
    gl.bindTexture(gl.TEXTURE_2D, finestTex);
    const rows = changedRows(smooth, written?.smooth, N);
    if (rows) gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, rows[0], N, rows[1] - rows[0], gl.RED, gl.UNSIGNED_BYTE, smooth.subarray(rows[0] * N, rows[1] * N));
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    gl.bindTexture(gl.TEXTURE_2D, null);
    written = { pages, smooth };
  }
  const pages_ = pages;

  return {
    array, pages, finest: finestTex, layers,
    /** `eye` as for `plan`; `perFrame` uploads at most. */
    update(eye, pixel, bias, perFrame) {
      state.frame++;
      if (!state.index) return;
      const moved = !state.lastPlan || Math.hypot((eye.u - state.lastPlan.u) * eye.metresU, (eye.v - state.lastPlan.v) * eye.metresV) > 30
        || Math.abs(eye.agl - state.lastPlan.agl) > 0.1 * Math.max(eye.agl, 30) || eye.fwdU * state.lastPlan.fwdU + eye.fwdV * state.lastPlan.fwdV < 0.97;
      const c0 = performance.now();
      if (moved || state.dirtyPlan) {
        state.wanted = plan(state.index.keys, state.index.bounds, eye, pixel, layers - 4, bias);
        state.wantedSet = new Set(state.wanted);
        state.lastPlan = { ...eye }; state.dirtyPlan = false;
        for (const kk of state.wanted) if (state.resident.has(kk)) state.lru.set(kk, state.frame);
      }
      // Fetch what is wanted and not here, coarse and near first, a few at a time.
      for (const kk of state.wanted) {
        if (state.loading.size >= 6) break;
        if (!state.resident.has(kk) && !state.loading.has(kk) && !state.arrived.some((a) => a.kk === kk)) load(kk);
      }
      // At most `perFrame` tiles and, after the first, UPLOAD_BUDGET_MS of main thread (each upload is a texture copy from
      // a decoded bitmap, its mips and four layer copies; a browser may convert the bitmap on the main thread).
      const c1 = performance.now();
      let n = 0;
      const t0 = c1;
      while (state.arrived.length && n < perFrame && (n === 0 || performance.now() - t0 < UPLOAD_BUDGET_MS)) if (upload(state.arrived.shift())) n++;
      const c2 = performance.now();
      if (state.dirty) { writePages(); state.dirty = false; }
      // The last update's main-thread milliseconds by step (planning and fetching, uploads, page tables), for measuring.
      state.ms = { plan: c1 - c0, upload: c2 - c1, pages: performance.now() - c2, uploads: n };
    },
    /** Tiles uploaded so far (a cheap counter for the frame-time readout). */
    uploads: () => state.uploaded,
    /** Whether anything is still on its way for the current plan. */
    settled: () => !!state.index && state.loading.size === 0 && state.arrived.length === 0 && state.wanted.every((kk) => state.resident.has(kk)),
    inspect: () => ({ ready: !!state.index, error: state.error, resident: state.resident.size, wanted: state.wanted.length, loading: state.loading.size,
      uploaded: state.uploaded, failed: state.failed, lastMs: state.ms ?? null, downloadedBytes: state.bytes, layers, gpuBytes: imageryMemory(layers),
      finestResident: Math.max(-1, ...[...state.resident.keys()].map((kk) => kk >> 16)) }),
  };
}

/**
 * The same virtual texture as a client of the shared photo array and the streaming scheduler (render.js passes them):
 * plan, page tables and shader unchanged; the tiles' layers come from the shared pool (evicted least recently used
 * across both clients, never a tile wanted this frame) and their fetch, hash check, decode and upload are scheduler jobs.
 */
function createSharedImagery(gl, base, entry, layers, fetchBytes, { array: arr, scheduler, reserve = 0 }) {
  const N = 1 << (LEVELS - 1);
  const pages = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, pages);
  gl.texStorage2D(gl.TEXTURE_2D, LEVELS, gl.R16UI, N, N);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST_MIPMAP_NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  const finestTex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, finestTex);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, N, N, 0, gl.RED, gl.UNSIGNED_BYTE, new Uint8Array(N * N));
  for (const [p, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, p, v);
  gl.bindTexture(gl.TEXTURE_2D, null);
  const OWNER = "naip-" + entry.sha256.slice(0, 8);
  const state = { index: null, hashes: new Map(), resident: new Map(), wanted: [], wantedSet: new Set(), uploaded: 0, failed: 0, bytes: 0, dirty: true, lastPlan: null, error: null, frame: 0, dirtyPlan: false };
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
  let written = null;
  const changedRows = (a, b, w) => {
    let lo = -1, hi = -1;
    for (let i = 0; i < a.length; i++) if (!b || a[i] !== b[i]) { const r = (i / w) | 0; if (lo < 0) lo = r; hi = r; }
    return lo < 0 ? null : [lo, hi + 1];
  };
  function writePages() {
    const { pages: pg, smooth } = pageTables(state.resident);
    gl.bindTexture(gl.TEXTURE_2D, pages);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    for (let k = 0; k < LEVELS; k++) {
      const n = 1 << k, rows = changedRows(pg[k], written?.pages[k], n);
      if (rows) gl.texSubImage2D(gl.TEXTURE_2D, LEVELS - 1 - k, 0, rows[0], n, rows[1] - rows[0], gl.RED_INTEGER, gl.UNSIGNED_SHORT, pg[k].subarray(rows[0] * n, rows[1] * n));
    }
    gl.bindTexture(gl.TEXTURE_2D, finestTex);
    const rows = changedRows(smooth, written?.smooth, N);
    if (rows) gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, rows[0], N, rows[1] - rows[0], gl.RED, gl.UNSIGNED_BYTE, smooth.subarray(rows[0] * N, rows[1] * N));
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    gl.bindTexture(gl.TEXTURE_2D, null);
    written = { pages: pg, smooth };
  }
  return {
    get array() { return arr.tex; }, pages, finest: finestTex, get layers() { return arr.layers; }, shared: true,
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
      if (state.dirty) { writePages(); state.dirty = false; }
      state.ms = { plan: c1 - c0, upload: 0, pages: performance.now() - c1, uploads: 0 };
    },
    uploads: () => state.uploaded,
    settled: () => !!state.index && state.wanted.every((kk) => state.resident.has(kk)),
    inspect: () => ({ ready: !!state.index, error: state.error, resident: state.resident.size, wanted: state.wanted.length, loading: 0,
      uploaded: state.uploaded, failed: state.failed, lastMs: state.ms ?? null, downloadedBytes: state.bytes, layers, gpuBytes: imageryMemory(layers),
      finestResident: Math.max(-1, ...[...state.resident.keys()].map((kk) => kk >> 16)), shared: true }),
  };
}
