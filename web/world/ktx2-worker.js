// Worker: KTX 2.0 / Basis Universal tiles to a GPU block format, off the main thread (world/ground-pyramid.js posts the work).
//
// A classic worker (importScripts): the transcoder (vendor/basis_transcoder.js, Binomial LLC, Apache-2.0) is an
// Emscripten module that defines a global factory, and its WebAssembly is fetched here from the URL the page gives
// (the page knows the built names: scripts/hash-code.mjs).
//
// Messages in:  { init: { js, wasm } }                         -> { ready: true } or { error }
//               { id, url, format, expect: { width, height, levels } }
//                                                              -> { id, mips: [ArrayBuffer...], bytes } (transferred) or { id, error }
// `format` is the transcoder's transcoder_texture_format number (ground-pyramid.js FORMATS). The worker fetches the tile
// itself, so the file's bytes never cross threads; an abort is { cancel: id } (the fetch stops, the reply is an error).
let basis = null;
const flights = new Map();

async function init({ js, wasm }) {
  importScripts(js);
  const wasmBinary = await (await fetch(wasm)).arrayBuffer();
  basis = await self.BASIS({ wasmBinary });
  basis.initializeBasis();
}

function transcode(buf, format, expect) {
  const file = new basis.KTX2File(new Uint8Array(buf));
  try {
    if (!file.isValid()) throw new Error("not a KTX2 file");
    const w = file.getWidth(), h = file.getHeight(), levels = file.getLevels();
    if (w !== expect.width || h !== expect.height || levels < expect.levels) throw new Error(`tile is ${w} x ${h} with ${levels} levels, expected ${expect.width} x ${expect.height} with ${expect.levels}`);
    if (!file.startTranscoding()) throw new Error("startTranscoding failed");
    const mips = [];
    for (let m = 0; m < expect.levels; m++) {
      const size = file.getImageTranscodedSizeInBytes(m, 0, 0, format);
      const dst = new Uint8Array(size);
      if (!file.transcodeImage(dst, m, 0, 0, format, 0, -1, -1)) throw new Error("transcodeImage failed at level " + m);
      mips.push(dst.buffer);
    }
    return mips;
  } finally { file.close(); file.delete(); }
}

self.onmessage = async (e) => {
  const m = e.data;
  if (m.init) {
    try { await init(m.init); self.postMessage({ ready: true }); } catch (err) { self.postMessage({ error: String(err?.message ?? err) }); }
    return;
  }
  if (m.cancel !== undefined) { flights.get(m.cancel)?.abort(); return; }
  const ctrl = new AbortController();
  flights.set(m.id, ctrl);
  try {
    const r = await fetch(m.url, { signal: ctrl.signal, mode: "cors", credentials: "omit" });
    if (!r.ok) throw new Error(`HTTP ${r.status} for ${m.url}`);
    const buf = await r.arrayBuffer();
    const t0 = performance.now();
    const mips = transcode(buf, m.format, m.expect);
    self.postMessage({ id: m.id, mips, bytes: buf.byteLength, ms: performance.now() - t0 }, mips);
  } catch (err) {
    self.postMessage({ id: m.id, error: String(err?.message ?? err), aborted: err?.name === "AbortError" });
  } finally { flights.delete(m.id); }
};
