// The ground pyramid (bake/ground.py) as data, for any renderer: its index, which tiles exist, and tiles fetched and
// transcoded to a GPU block format in workers. Nothing here touches a graphics API: the WebGL2 page's cache is
// gfx/ground.js; a WebGPU renderer takes the same tiles (FORMATS names both APIs' formats) into its own textures.
//
//   const idx = await fetchGroundIndex(base, manifest.ground);          // checked against the manifest's SHA-256
//   const src = createGroundSource(base, manifest.ground, idx);
//   src.keys                                                            // Set of (k << 16) | (y << 8) | x that exist
//   src.grid                                                            // { tileW, tileH, contentW, contentH, gutter, mips, levels }, src.bounds
//   const t = await src.load(k, x, y, format.basis, abortSignal);       // { mips: [ArrayBuffer x 4], bytes, ms }
//
// The pyramid: level k is 2^k x 2^k tiles over `bounds` (degrees, NAD83), x east and y north from the south-west
// corner; a tile is 272 x 360 content pixels (east x north, row 0 the north edge) inside an 8-pixel gutter of the
// neighbouring ground (288 x 376 stored, both multiples of 4: whole blocks), with mips 1 to 3 stored (gutters 4, 2,
// 1). Level 7 is 0.60 m a pixel. Levels 0..idx.full exist everywhere; above that, idx.coverage is a bitmap per level.
// Colour is sRGB-encoded reflectance as photographed (the photograph's own light is in it: DATA.md).
// Fetch and decode are off the main thread; the caller owns the cache, the level-of-detail choice and the upload
// budget (gfx/imagery.js `plan` is a pure function over these keys that either renderer can call).

/**
 * GPU formats in order of preference: the WebGL extension that brings it and its sRGB internal format, the WebGPU format and
 * the feature that brings it, the transcoder's target (basis_transcoder transcoder_texture_format), and the bytes of a 4 x 4 block (0: uncompressed).
 * ASTC first: UASTC is a subset of ASTC 4x4, so that transcode is exact and the fastest; BC7 is nearly so.
 */
export const FORMATS = [
  { name: "astc-4x4", ext: "WEBGL_compressed_texture_astc", internal: 0x93D0, gpu: "astc-4x4-unorm-srgb", feature: "texture-compression-astc", basis: 10, block: 16 },   // COMPRESSED_SRGB8_ALPHA8_ASTC_4x4_KHR
  { name: "bc7", ext: "EXT_texture_compression_bptc", internal: 0x8E8D, gpu: "bc7-rgba-unorm-srgb", feature: "texture-compression-bc", basis: 6, block: 16 },            // COMPRESSED_SRGB_ALPHA_BPTC_UNORM_EXT
  { name: "etc2-rgb", ext: "WEBGL_compressed_texture_etc", internal: 0x9275, gpu: "etc2-rgb8unorm-srgb", feature: "texture-compression-etc2", basis: 0, block: 8 },      // COMPRESSED_SRGB8_ETC2 (an ETC1 block is one)
  { name: "bc1", ext: "WEBGL_compressed_texture_s3tc_srgb", internal: 0x8C4C, gpu: "bc1-rgba-unorm-srgb", feature: "texture-compression-bc", basis: 2, block: 8 },       // COMPRESSED_SRGB_S3TC_DXT1_EXT
  { name: "rgba8", ext: null, internal: 0x8C43, gpu: "rgba8unorm-srgb", feature: null, basis: 13, block: 0 },                                                            // SRGB8_ALPHA8
];

/** The tiles an index says exist, as keys: every tile to level `full`, then one bit per tile (base64, row y from the south, bit x). */
export function coverageKeys(idx) {
  const keys = new Set();
  for (let k = 0; k <= idx.full; k++) for (let y = 0; y < 1 << k; y++) for (let x = 0; x < 1 << k; x++) keys.add((k << 16) | (y << 8) | x);
  for (const [ks, b64] of Object.entries(idx.coverage ?? {})) {
    const k = Number(ks), n = 1 << k, bin = atob(b64);
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) { const i = y * n + x; if (bin.charCodeAt(i >> 3) & (1 << (i & 7))) keys.add((k << 16) | (y << 8) | x); }
  }
  return keys;
}

/**
 * The pyramid's index from `base`, checked against the manifest's SHA-256. Rejects when it cannot be fetched or does
 * not match: the caller falls back to the WebP imagery.
 */
export async function fetchGroundIndex(base, entry, fetchBytes = async (u) => { const r = await fetch(u, { mode: "cors", credentials: "omit" }); if (!r.ok) throw new Error(`HTTP ${r.status} for ${u}`); return r.arrayBuffer(); }) {
  const text = await fetchBytes(base + entry.file);
  if (globalThis.crypto?.subtle) {
    const hex = [...new Uint8Array(await crypto.subtle.digest("SHA-256", text))].map((b) => b.toString(16).padStart(2, "0")).join("");
    if (hex !== entry.sha256) throw new Error("ground index does not match the manifest");
  }
  const idx = JSON.parse(new TextDecoder().decode(text));
  if (idx.format !== 2) throw new Error("ground index format " + idx.format);
  return idx;
}

/** The transcoding workers: `n` of them, each told where the transcoder is; `run(msg, signal)` goes to the least busy. */
export function createTranscoders(n = Math.min(3, Math.max(2, (globalThis.navigator?.hardwareConcurrency ?? 4) >> 2))) {
  const js = import.meta.resolve("../vendor/basis_transcoder.js"), url = import.meta.resolve("./ktx2-worker.js");
  const wasm = new URL("vendor/basis_transcoder.wasm", document.baseURI).href;
  let next = 1;
  const workers = [];
  for (let i = 0; i < n; i++) {
    const w = { worker: new Worker(url), busy: 0, waiting: new Map(), ready: null, failed: null };
    w.ready = new Promise((resolve, reject) => {
      w.worker.onmessage = (e) => {
        const m = e.data;
        if (m.ready) return resolve();
        if (m.error && m.id === undefined) { w.failed = m.error; return reject(new Error(m.error)); }
        const p = w.waiting.get(m.id);
        if (!p) return;
        w.waiting.delete(m.id); w.busy--;
        if (m.error) { const err = new Error(m.error); if (m.aborted) err.name = "AbortError"; p.reject(err); } else p.resolve(m);
      };
      w.worker.onerror = (e) => { w.failed = e.message || "worker failed"; reject(new Error(w.failed)); for (const p of w.waiting.values()) p.reject(new Error(w.failed)); w.waiting.clear(); };
    });
    w.ready.catch(() => {});
    w.worker.postMessage({ init: { js, wasm } });
    workers.push(w);
  }
  return {
    async run(msg, signal) {
      const w = workers.filter((x) => !x.failed).sort((a, b) => a.busy - b.busy)[0];
      if (!w) throw new Error("no transcoding worker: " + workers[0].failed);
      w.busy++;
      try { await w.ready; } catch (err) { w.busy--; throw err; }
      const id = next++;
      return new Promise((resolve, reject) => {
        w.waiting.set(id, { resolve, reject });
        signal?.addEventListener("abort", () => w.worker.postMessage({ cancel: id }), { once: true });
        w.worker.postMessage({ ...msg, id });
      });
    },
    dispose() { for (const w of workers) w.worker.terminate(); },
  };
}

/**
 * The pyramid as a source of tiles. `base`: its URL (index and directory under it); `entry`: world.json's "ground";
 * `idx`: fetchGroundIndex's. The transcoders start on the first load.
 */
export function createGroundSource(base, entry, idx) {
  const dir = base + entry.dir + "/";
  const grid = { tileW: idx.tile[0], tileH: idx.tile[1], contentW: idx.content[0], contentH: idx.content[1], gutter: idx.gutter, mips: idx.mips, levels: idx.levels };
  const expect = { width: grid.tileW, height: grid.tileH, levels: grid.mips };
  let workers = null;
  return {
    grid, bounds: idx.bounds, keys: coverageKeys(idx), id: entry.sha256.slice(0, 8),
    url: (k, x, y) => `${dir}${k}/${x}-${y}.ktx2`,
    /** One tile transcoded to `basisFormat` (a FORMATS entry's `basis`): { mips: ArrayBuffer per mip, bytes: the file's size, ms: the transcode }. */
    load(k, x, y, basisFormat, signal) { workers ??= createTranscoders(); return workers.run({ url: this.url(k, x, y), format: basisFormat, expect }, signal); },
    dispose() { workers?.dispose(); workers = null; },
  };
}
