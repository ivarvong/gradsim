// The ground's photograph at its source's own 0.6 m: the KTX2 pyramid of bake/ground.py, streamed as the same
// virtual texture as the WebP imagery (gfx/imagery.js: page table, plan and shader are that module's; this one is the
// WebGL2 tile cache of the pyramid; its index, tiles and transcoding are world/ground-pyramid.js, which any renderer uses).
//
// What differs from the WebP path:
//   - Tiles are KTX 2.0 files holding Basis Universal data with their four mips. A worker (world/ktx2-worker.js; two
//     or three of them) fetches each and transcodes it to the block format this GPU samples: ASTC 4x4, else BC7, else
//     ETC2, else BC1, else plain RGBA8. Nothing is decoded on the main thread and no mip is generated on the GPU.
//   - The cache is its own TEXTURE_2D_ARRAY in that compressed sRGB format, 288 x 376 a layer. An upload is four
//     compressedTexSubImage3D calls of bytes that are already the GPU's (the WebP path's upload was a bitmap
//     conversion, generateMipmap and four framebuffer copies: the audit's 8 ms p99). A layer is 144 KB at 8 bits a
//     texel, against 348 KB for a 256 x 256 RGBA8 layer holding 0.59 of the ground.
//   - Fetch, cancel and the per-frame upload budget are the shared scheduler's (world/stream.js), as before.
//   - The pyramid lives outside the site's own assets (hundreds of megabytes): `base` is any URL, and the page falls
//     back to the WebP imagery when the index cannot be had (layers/imagery.js).
import { plan, tileKey, geomOf, texelMetres, imageryMemory, createPageTable } from "./imagery.js";
import { createLayerPool } from "../world/stream.js";
import { FORMATS, createGroundSource } from "../world/ground-pyramid.js";
export { FORMATS, coverageKeys, fetchGroundIndex } from "../world/ground-pyramid.js";

/**
 * Cache layers for a tier's imagery budget (gfx/quality.js imagery.layers: 64, 160, 256), CHOSEN 96, 256, 448: at
 * 144 KB a layer 14, 37 and 65 MB, where the WebP cache's 348 KB layers were 22, 56 and 89 MB.
 */
export const groundLayers = (imageryLayers) => (imageryLayers <= 64 ? 96 : imageryLayers <= 160 ? 256 : 448);

/**
 * The GPU side. `base`: the pyramid's URL (its index and directory under it); `entry`: world.json's "ground";
 * `idx`: the index (fetchGroundIndex); `layers`: the cache's size; `scheduler`: world/stream.js's.
 * Same interface as gfx/imagery.js's stream: array, pages, geom, update(eye, pixel, bias), settled(), inspect().
 */
export function createGround(gl, caps, base, entry, idx, layers, scheduler) {
  const geom = geomOf(idx), bounds = idx.bounds, lat = (bounds.south + bounds.north) / 2;
  const source = createGroundSource(base, entry, idx), keys = source.keys;
  const OWNER = "ground-" + entry.sha256.slice(0, 8);
  const maxLayers = gl.getParameter(gl.MAX_ARRAY_TEXTURE_LAYERS);
  const table = createPageTable(gl, geom.levels);
  const state = { resident: new Map(), wanted: [], wantedSet: new Set(), uploaded: 0, failed: 0, bytes: 0, dirty: true, lastPlan: null, dirtyPlan: false, error: null,
    transcodeMs: 0, transcoded: 0, uploadMs: 0, worstUploadMs: 0, lastWrite: 0 };
  let array = null, pool = null, format = null, count = 0;

  // The first format this context will make an array of (an extension can be listed and the storage still refused).
  function storage(n) {
    n = Math.min(n, maxLayers);
    const tryFormat = (f) => {
      if (f.ext && !gl.getExtension(f.ext)) return null;
      const t = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, t);
      while (gl.getError() !== gl.NO_ERROR) { /* clear */ }
      gl.texStorage3D(gl.TEXTURE_2D_ARRAY, geom.mips, f.internal, geom.tileW, geom.tileH, n);
      if (gl.getError() !== gl.NO_ERROR) { gl.bindTexture(gl.TEXTURE_2D_ARRAY, null); gl.deleteTexture(t); return null; }
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAX_LEVEL, geom.mips - 1);
      if (caps?.anisotropy) gl.texParameterf(gl.TEXTURE_2D_ARRAY, caps.anisotropy.ext.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(8, caps.anisotropy.max));
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
      return t;
    };
    for (const f of format ? [format] : FORMATS) {
      const t = tryFormat(f);
      if (t) { if (array) gl.deleteTexture(array); array = t; format = f; count = n; pool = createLayerPool(n); state.resident.clear(); state.dirty = true; state.dirtyPlan = true; return; }
    }
    throw new Error("no texture format for the ground pyramid");
  }
  storage(layers);

  const job = (kk) => {
    const k = kk >> 16, y = (kk >> 8) & 255, x = kk & 255;
    return {
      async load(signal) {
        const r = await source.load(k, x, y, format.basis, signal);
        state.bytes += r.bytes; state.transcodeMs += r.ms; state.transcoded++;
        return { mips: r.mips, byteLength: r.bytes, basis: format.basis };
      },
      upload(data) {
        if (!state.wantedSet.has(kk) || state.resident.has(kk) || data.basis !== format.basis) return false;
        const layer = pool.alloc(OWNER + ":" + kk, (old) => { state.resident.delete(Number(old.slice(OWNER.length + 1))); state.dirty = true; state.dirtyPlan = true; });
        if (layer === null) return false;
        const t0 = performance.now();
        gl.bindTexture(gl.TEXTURE_2D_ARRAY, array);
        for (let m = 0; m < geom.mips; m++) {
          const w = geom.tileW >> m, h = geom.tileH >> m, bytes = new Uint8Array(data.mips[m]);
          if (format.block) gl.compressedTexSubImage3D(gl.TEXTURE_2D_ARRAY, m, 0, 0, layer, w, h, 1, format.internal, bytes);
          else gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, m, 0, 0, layer, w, h, 1, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
        }
        gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
        const ms = performance.now() - t0;
        state.uploadMs += ms; state.worstUploadMs = Math.max(state.worstUploadMs, ms);
        state.resident.set(kk, layer); state.uploaded++; state.dirty = true;
        return true;
      },
    };
  };

  return {
    get array() { return array; }, pages: table.tex, get layers() { return count; }, geom, ground: true,
    texel0Metres: Math.max(...texelMetres(bounds, 0, lat, geom)),
    get format() { return format.name; },
    /** A new cache size (a tier change): the array is made again and the tiles stream again. */
    resize(n) { if (Math.min(n, maxLayers) !== count) storage(n); },
    update(eye, pixel, bias) {
      const moved = !state.lastPlan || Math.hypot((eye.u - state.lastPlan.u) * eye.metresU, (eye.v - state.lastPlan.v) * eye.metresV) > 30
        || Math.abs(eye.agl - state.lastPlan.agl) > 0.1 * Math.max(eye.agl, 30) || eye.fwdU * state.lastPlan.fwdU + eye.fwdV * state.lastPlan.fwdV < 0.97;
      const c0 = performance.now();
      if (moved || state.dirtyPlan) {
        state.wanted = plan(keys, bounds, eye, pixel, count - 4, bias, geom);
        state.wantedSet = new Set(state.wanted);
        state.lastPlan = { ...eye }; state.dirtyPlan = false;
      }
      pool.tick();
      const n = state.wanted.length;
      for (let rank = 0; rank < n; rank++) {
        const kk = state.wanted[rank], id = OWNER + ":" + kk;
        if (state.resident.has(kk)) { pool.touch(id); continue; }
        scheduler.want(id, 1.5e6 + (n - rank), scheduler.pending(id) ? null : job(kk));
      }
      const c1 = performance.now();
      table.write(state.resident, state.dirty, (c1 - (state.lastWrite || c1)) / 1000); state.dirty = false; state.lastWrite = c1;
      state.ms = { plan: c1 - c0, upload: 0, pages: performance.now() - c1, uploads: 0 };
    },
    uploads: () => state.uploaded,
    settled: () => !table.fading && state.wanted.every((kk) => state.resident.has(kk)),
    inspect: () => ({ ready: true, ground: true, format: format.name, error: state.error, resident: state.resident.size, wanted: state.wanted.length, loading: 0,
      uploaded: state.uploaded, failed: state.failed, lastMs: state.ms ?? null, downloadedBytes: state.bytes, layers: count, gpuBytes: imageryMemory(count, geom, format.block),
      finestResident: Math.max(-1, ...[...state.resident.keys()].map((kk) => kk >> 16)), fading: table.fading,
      transcodeMsMean: state.transcoded ? state.transcodeMs / state.transcoded : 0, uploadMsMean: state.uploaded ? state.uploadMs / state.uploaded : 0, uploadMsWorst: state.worstUploadMs,
      tiles: keys.size, pixelMetres: texelMetres(bounds, geom.levels - 1, lat, geom) }),
    dispose() { source.dispose(); if (array) gl.deleteTexture(array); table.dispose(); },
  };
}
