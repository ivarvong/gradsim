// The ground's tile pyramids on the GPU: a streamed tile cache (one texture array per pyramid) and the page table the
// terrain shader reads to find, for any point and level, the array layer that holds it (or its nearest loaded
// ancestor). This is a small virtual texture in the manner of the clipmap / sparse virtual texture literature
// (Tanner, Migdal and Jones, "The Clipmap: a Virtual Mipmap", SIGGRAPH 1998; Barrett, "Sparse Virtual Textures", GDC
// 2008; van Waveren, "Software Virtual Textures", id Software 2012), with the feedback pass replaced by a geometric
// estimate: the level a tile is needed at follows from its distance and the pixel's angular size.
//
// A pyramid (bake/ground.py's grid, shared by the photograph and by the material map of bake/world_materials.py):
// level k is 2^k x 2^k tiles over the region, x east and y NORTH from the south-west corner; a tile stores
// `content` pixels inside a `gutter` of the neighbouring ground (row 0 north).
//
//   source = { grid: { tileW, tileH, contentW, contentH, gutter, mips, levels }, keys: Set<(k << 16) | (y << 8) | x>,
//              format: GPUTextureFormat, load(k, x, y, signal) -> { bitmap } | { mips: [ArrayBuffer] } }
//   cache  = createTileCache(gpu, source, { layers, label })
//   table  = createPageTable(gpu, [cacheA, cacheB])     r32uint with mips: bits 0-9 layer + 1 of A, 10-13 its level,
//                                                       16-25 layer + 1 of B, 26-29 its level; mip m = level (max - m),
//                                                       row 0 NORTH (the shader's v grows south)
//   wantedTiles(view, grid, region, opts) -> keys in order of need
const KEY = (k, x, y) => (k << 16) | (y << 8) | x;

export const BLOCK_FORMATS = [
  { gpu: "astc-4x4-unorm-srgb", feature: "texture-compression-astc", basis: 10, block: 16 },
  { gpu: "bc7-rgba-unorm-srgb", feature: "texture-compression-bc", basis: 6, block: 16 },
  { gpu: "rgba8unorm-srgb", feature: null, basis: 13, block: 0 },
];

/** The KTX2 photograph pyramid (bake/ground.py) as a source. `indexUrl` its index JSON, `dirUrl` its directory. */
export async function ktx2Source(gpu, indexUrl, dirUrl) {
  const idx = await (await fetch(indexUrl)).json();
  if (idx.format !== 2) throw new Error("ground index format " + idx.format);
  const fmt = BLOCK_FORMATS.find((f) => !f.feature || gpu.features.has(f.feature));
  const grid = { tileW: idx.tile[0], tileH: idx.tile[1], contentW: idx.content[0], contentH: idx.content[1], gutter: idx.gutter, mips: idx.mips, levels: idx.levels };
  const js = new URL("../../../vendor/basis_transcoder.js", import.meta.url).href, wasm = new URL("vendor/basis_transcoder.wasm", new URL("/", import.meta.url)).href;
  const workers = [];
  let next = 1;
  const spawn = () => {
    const w = { worker: new Worker(new URL("../../../world/ktx2-worker.js", import.meta.url)), busy: 0, waiting: new Map(), ready: null };
    w.ready = new Promise((resolve, reject) => {
      w.worker.onmessage = (e) => {
        const m = e.data;
        if (m.ready) return resolve();
        if (m.error && m.id === undefined) return reject(new Error(m.error));
        const p = w.waiting.get(m.id); if (!p) return;
        w.waiting.delete(m.id); w.busy--;
        if (m.error) p.reject(new Error(m.error)); else p.resolve(m);
      };
      w.worker.onerror = (e) => reject(new Error(e.message || "ktx2 worker failed"));
    });
    w.worker.postMessage({ init: { js, wasm } });
    return w;
  };
  return {
    grid, keys: coverageKeys(idx), format: fmt.gpu, block: fmt.block, bounds: idx.bounds, name: "ktx2 " + fmt.gpu,
    async load(k, x, y) {
      if (!workers.length) for (let i = 0; i < 3; i++) workers.push(spawn());
      const w = workers.reduce((a, b) => (b.busy < a.busy ? b : a));
      w.busy++;
      await w.ready;
      const id = next++;
      const m = await new Promise((resolve, reject) => { w.waiting.set(id, { resolve, reject }); w.worker.postMessage({ id, url: `${dirUrl}/${k}/${x}-${y}.ktx2`, format: fmt.basis, expect: { width: grid.tileW, height: grid.tileH, levels: grid.mips } }); });
      return { mips: m.mips, bytes: m.bytes };
    },
  };
}

/** Tiles an index says exist: all to level `full`, then a bitmap per level (base64, row y from the south, bit x). */
export function coverageKeys(idx) {
  const keys = new Set();
  for (let k = 0; k <= idx.full; k++) for (let y = 0; y < 1 << k; y++) for (let x = 0; x < 1 << k; x++) keys.add(KEY(k, x, y));
  for (const [ks, b64] of Object.entries(idx.coverage ?? {})) {
    const k = Number(ks), n = 1 << k, bin = atob(b64);
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) { const i = y * n + x; if (bin.charCodeAt(i >> 3) & (1 << (i & 7))) keys.add(KEY(k, x, y)); }
  }
  return keys;
}

/** A pyramid of PNG tiles whose bytes are DATA (the material map): decoded with no colour conversion and no premultiplication. */
export async function pngSource(indexUrl, dirUrl) {
  const idx = await (await fetch(indexUrl)).json();
  const grid = { tileW: idx.tile[0], tileH: idx.tile[1], contentW: idx.content[0], contentH: idx.content[1], gutter: idx.gutter, mips: 1, levels: idx.levels };
  return {
    grid, keys: coverageKeys(idx), format: "rgba8unorm", block: 0, index: idx, name: "png",
    async load(k, x, y) {
      const r = await fetch(`${dirUrl}/${k}/${x}-${y}.png`);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return { bitmap: await createImageBitmap(await r.blob(), { premultiplyAlpha: "none", colorSpaceConversion: "none" }) };
    },
  };
}

/** The old WebP imagery (world.imagery, bake/imagery.py) as a source: the fallback when the 0.6 m pyramid is not there. */
export function webpSource(I) {
  const keys = new Set();
  for (const L of I.levels) for (let y = L.ty0; y <= L.ty1; y++) for (let x = L.tx0; x <= L.tx1; x++) if (I.has(L.level, x, y)) keys.add(KEY(L.level, x, y));
  const P = I.payload ?? 240, G = I.gutter ?? 8;
  return {
    grid: { tileW: P + 2 * G, tileH: P + 2 * G, contentW: P, contentH: P, gutter: G, mips: 1, levels: Math.max(...I.levels.map((l) => l.level)) + 1 },
    keys, format: "rgba8unorm-srgb", block: 0, name: "webp",
    async load(k, x, y) { return { bitmap: await I.decodeTileWithGutter(k, x, y) }; },
  };
}

export function createTileCache(gpu, source, { layers = 256, label = "tiles", concurrent = 8 } = {}) {
  const { device } = gpu, g = source.grid;
  // README "Modules", device limits: gpu.js requests up to 2048 array layers for these caches. On a device that grants
  // fewer, a larger cache would be an invalid texture and take the whole frame down: shrink it, and say so loudly
  // (fewer resident tiles: the photo goes coarse sooner at range). Not a silent clamp: stats().clamped reports it.
  const limit = device.limits.maxTextureArrayLayers ?? 256, asked = layers;
  if (layers > limit) { layers = limit; console.warn(`${label}: ${asked} array layers asked, device limit ${limit}: cache shrunk (coverage drops at range)`); }
  const texture = device.createTexture({ label, format: source.format, size: [g.tileW, g.tileH, layers], mipLevelCount: g.mips,
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | (source.block ? 0 : GPUTextureUsage.RENDER_ATTACHMENT) });
  const layerOf = new Map(), keyOf = new Int32Array(layers).fill(-1), stamp = new Float64Array(layers), pending = new Map(), failed = new Set();
  let clock = 0, wanted = [], dirty = true, loaded = 0, bytes = 0;
  const upload = (layer, t) => {
    if (t.bitmap) { device.queue.copyExternalImageToTexture({ source: t.bitmap }, { texture, origin: [0, 0, layer] }, [g.tileW, g.tileH]); t.bitmap.close?.(); return; }
    t.mips.forEach((buf, m) => {
      const w = Math.max(1, g.tileW >> m), h = Math.max(1, g.tileH >> m);
      const layout = source.block ? { bytesPerRow: Math.ceil(w / 4) * source.block, rowsPerImage: Math.ceil(h / 4) } : { bytesPerRow: w * 4, rowsPerImage: h };
      device.queue.writeTexture({ texture, mipLevel: m, origin: [0, 0, layer] }, buf, layout, [w, h, 1]);
    });
  };
  const freeLayer = (keep) => {
    let best = -1, t = Infinity;
    for (let l = 0; l < layers; l++) {
      if (keyOf[l] < 0) return l;
      if (!keep.has(keyOf[l]) && stamp[l] < t) { t = stamp[l]; best = l; }
    }
    return best;
  };
  const pump = () => {
    const keep = new Set(wanted);
    for (const key of wanted) {
      if (pending.size >= concurrent) break;
      if (layerOf.has(key) || pending.has(key) || failed.has(key)) continue;
      const k = key >> 16, y = (key >> 8) & 255, x = key & 255;
      const p = source.load(k, x, y).then((t) => {
        pending.delete(key);
        const layer = freeLayer(new Set(wanted));
        if (layer < 0) { t.bitmap?.close?.(); return; }
        if (keyOf[layer] >= 0) layerOf.delete(keyOf[layer]);
        upload(layer, t); keyOf[layer] = key; layerOf.set(key, layer); stamp[layer] = clock; dirty = true; loaded++; bytes += t.bytes ?? 0;
        next();
      }, (e) => { pending.delete(key); failed.add(key); if (failed.size < 4) console.warn(`${label}: tile ${k}/${x}-${y} failed`, e); next(); });
      pending.set(key, p);
    }
    void keep;
  };
  // The first frame asks for the first few. No more until after the second: that is the first picture, and it does not wait for the photograph.
  const next = () => { if (clock > 2) pump(); };
  return {
    destroy() { texture.destroy(); },
    texture, source, grid: g, layers, layerOf,
    view: texture.createView({ dimension: "2d-array" }),
    /** Keys in order of need (the list is cut to the cache's size; ancestors first is the caller's business). */
    want(keys) {
      clock++;
      wanted = keys.filter((k) => source.keys.has(k)).slice(0, layers);
      for (const k of wanted) { const l = layerOf.get(k); if (l !== undefined) stamp[l] = clock; }
      if (clock === 1) pump(); else next();
    },
    settled: () => wanted.every((k) => layerOf.has(k) || failed.has(k)),
    takeDirty() { const d = dirty; dirty = false; return d; },
    stats: () => ({ source: source.name, loaded, held: layerOf.size, pending: pending.size, failed: failed.size, mb: +(bytes / 1e6).toFixed(1), layers, clamped: layers < asked }),
  };
}

/** The page table over up to two caches of the same region. */
export function createPageTable(gpu, caches) {
  const { device } = gpu;
  const maxLevel = Math.max(...caches.map((c) => c.grid.levels - 1)), size = 1 << maxLevel;
  const texture = device.createTexture({ label: "ground pages", format: "r32uint", size: [size, size], mipLevelCount: maxLevel + 1, usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
  const levels = Array.from({ length: maxLevel + 1 }, (_, k) => new Uint32Array(4 ** k));
  return {
    destroy() { texture.destroy(); },
    texture, view: texture.createView(), maxLevel,
    /** Rebuild when a cache changed: each entry names its own tile if loaded, else what its parent names. */
    update(force = false) {
      let any = force;
      for (const c of caches) if (c.takeDirty()) any = true;
      if (!any) return false;
      for (let k = 0; k <= maxLevel; k++) {
        const n = 1 << k, E = levels[k], P = k ? levels[k - 1] : null;
        for (let r = 0; r < n; r++) for (let x = 0; x < n; x++) {
          const y = n - 1 - r;                                   // row r from the north = tile y from the south
          let e = P ? P[(r >> 1) * (n >> 1) + (x >> 1)] : 0;
          caches.forEach((c, i) => {
            const l = k < c.grid.levels ? c.layerOf.get(KEY(k, x, y)) : undefined;
            if (l !== undefined) e = (e & ~(0xFFFF << (16 * i))) | (((l + 1) | (k << 10)) << (16 * i));
          });
          E[r * n + x] = e >>> 0;
        }
        device.queue.writeTexture({ texture, mipLevel: maxLevel - k }, E, { bytesPerRow: n * 4 }, [n, n]);
      }
      return true;
    },
  };
}

/**
 * The tiles a view needs, most needed first. The shader draws a pixel of footprint fp from the level whose texel is no larger than
 * fp (terrain.js photoAt), so a level is wanted from the eye out to where two of its texels fill a pixel; without its tile the
 * ground there shows the next level up, twice as coarse. Needed most: where a texel looks largest, texel / distance, which puts a
 * tile's ancestors before it and the ground under the nose before the horizon. (Until 24 December 2026 levels stopped at one texel a
 * pixel, so the photograph was always drawn at half to a quarter of its detail; and a full list lost its nearest tiles first.)
 * view = { eye [x, y, z], ground (height under the eye), pixel (radians a pixel), planes (six, world space, optional) };
 * region = [minX, minZ, maxX, maxZ] in W; `has(key)`: whether the pyramid holds a tile (absent ones take no place in the list).
 */
export function wantedTiles(view, grid, region, { maxLevel = grid.levels - 1, budget = 256, has = null } = {}) {
  const out = [], W = region[2] - region[0], H = region[3] - region[1];
  const [ex, ey, ez] = view.eye, agl = Math.max(2, ey - (view.ground ?? 0));
  const inFront = (x0, z0, x1, z1) => {
    if (!view.planes) return true;
    const y0 = (view.ground ?? 0) - 150, y1 = (view.ground ?? 0) + 400;
    for (const p of view.planes) {
      const px = p[0] > 0 ? x1 : x0, py = p[1] > 0 ? y1 : y0, pz = p[2] > 0 ? z1 : z0;
      if (p[0] * px + p[1] * py + p[2] * pz + p[3] < 0) return false;
    }
    return true;
  };
  for (let k = 0; k <= maxLevel; k++) {
    const n = 1 << k, tw = W / n, th = H / n, texel = tw / grid.contentW;
    const reach = 2 * texel / view.pixel;                        // slant distance at which two texels fill a pixel
    if (reach <= agl && k > 2) break;
    const R = k <= 2 ? Infinity : Math.sqrt(reach * reach - agl * agl);
    const cx = (ex - region[0]) / tw, cr = (ez - region[1]) / th;   // tile coordinates, row from the north
    const span = Number.isFinite(R) ? Math.ceil(R / Math.min(tw, th)) + 1 : n;
    for (let r = Math.max(0, Math.floor(cr) - span); r <= Math.min(n - 1, Math.floor(cr) + span); r++) for (let x = Math.max(0, Math.floor(cx) - span); x <= Math.min(n - 1, Math.floor(cx) + span); x++) {
      const key = KEY(k, x, n - 1 - r); if (has && !has(key)) continue;
      const x0 = region[0] + x * tw, z0 = region[1] + r * th;
      const dx = Math.max(x0 - ex, 0, ex - (x0 + tw)), dz = Math.max(z0 - ez, 0, ez - (z0 + th)), d = Math.hypot(dx, dz);
      if (d > R || (k > 2 && !inFront(x0, z0, x0 + tw, z0 + th))) continue;
      out.push([k <= 2 ? Infinity : texel / Math.hypot(d, agl), k, key]);
    }
  }
  return out.sort((a, b) => (a[0] === b[0] ? a[1] - b[1] : b[0] - a[0])).slice(0, budget).map((t) => t[2]);
}
