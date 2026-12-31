// The WebGPU half of a browser, for node: Dawn (npm "webgpu") behind navigator.gpu, real 2D canvases and image decoding
// (npm "@napi-rs/canvas"), and a fetch that serves web/. With test/support/page.mjs's stub DOM this boots the REAL
// flight page on a software GPU: shaders compile, pictures come out, work can be counted. Its times say nothing
// about a real GPU and are not printed.
//
// The two packages are not the site's: npm ci --prefix scripts/webgpu-node, or install them anywhere, and name that
// directory in GPU_NODE. On Linux without a GPU: apt-get install mesa-vulkan-drivers (llvmpipe).
import { createRequire } from "node:module";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { resolve } from "node:path";

const WEB = new URL("../../web/", import.meta.url);
const root = pathToFileURL(resolve(process.env.GPU_NODE ?? ".") + "/");
const req = createRequire(root);
const { create, globals } = await import(pathToFileURL(req.resolve("webgpu")).href);
export const { createCanvas, loadImage, Path2D } = await import(pathToFileURL(req.resolve("@napi-rs/canvas")).href);
Object.assign(globalThis, globals);

/** Requests that found no file, by path (what the page asked for and the repo does not hold). */
export const missing = new Map();
const pathOf = (url) => { const u = new URL(String(url?.href ?? url?.url ?? url), "http://localhost/"); return u.protocol === "file:" ? fileURLToPath(u) : fileURLToPath(new URL("." + u.pathname, WEB)); };
async function fetchFile(url) {
  let b; const path = pathOf(url);
  try { b = readFileSync(path); } catch { missing.set(path, (missing.get(path) ?? 0) + 1); return { ok: false, status: 404, headers: new Headers(), arrayBuffer: async () => { throw new Error("not found: " + path); }, json: async () => { throw new Error("not found: " + path); }, text: async () => "", blob: async () => { throw new Error("not found: " + path); } }; }
  return new Response(b, { status: 200, headers: path.endsWith(".wasm") ? { "content-type": "application/wasm" } : {} });
}

async function bitmap(source, ...rest) {
  let crop = null; if (typeof rest[0] === "number") crop = rest.slice(0, 4);
  const img = source instanceof Blob ? await loadImage(Buffer.from(await source.arrayBuffer())) : source;
  const [sx, sy, sw, sh] = crop ?? [0, 0, img.width, img.height], c = createCanvas(sw, sh);
  c.getContext("2d").drawImage(img, sx, sy, sw, sh, 0, 0, sw, sh);
  c.close = () => {};
  return c;
}

/** The canvas's WebGPU side: one offscreen texture, readable. */
class Context {
  constructor(canvas) { this.canvas = canvas; }
  configure(d) { this.d = d; this.t = null; }
  getCurrentTexture() {
    const { width, height } = this.canvas;
    if (!this.t || this.t.width !== width || this.t.height !== height) this.t = this.d.device.createTexture({ label: "canvas", size: [width, height], format: this.d.format, usage: (this.d.usage ?? 16) | GPUTextureUsage.COPY_SRC });
    return this.t;
  }
}

/** Pixels of an rgba8/bgra8 texture as { width, height, data: RGBA }. */
export async function readTexture(device, t) {
  const { width, height } = t, row = Math.ceil(width * 4 / 256) * 256, buf = device.createBuffer({ size: row * height, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
  const enc = device.createCommandEncoder(); enc.copyTextureToBuffer({ texture: t }, { buffer: buf, bytesPerRow: row }, [width, height]); device.queue.submit([enc.finish()]);
  await buf.mapAsync(GPUMapMode.READ);
  const src = new Uint8Array(buf.getMappedRange()), data = new Uint8ClampedArray(width * height * 4), bgr = t.format.startsWith("bgra");
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) { const s = y * row + x * 4, d = (y * width + x) * 4; data[d] = src[s + (bgr ? 2 : 0)]; data[d + 1] = src[s + 1]; data[d + 2] = src[s + (bgr ? 0 : 2)]; data[d + 3] = 255; }
  buf.unmap(); buf.destroy();
  return { width, height, data };
}
/** Write { width, height, data } as a PNG, with `over` (canvases) drawn on it. */
export function writePng(path, { width, height, data }, over = []) {
  const c = createCanvas(width, height), g = c.getContext("2d"), im = g.createImageData(width, height);
  im.data.set(data); g.putImageData(im, 0, 0);
  for (const o of over) if (o) g.drawImage(o, 0, 0, width, height);
  writeFileSync(path, c.toBuffer("image/png"));
}

let patched = false;
function patchQueue() {
  if (patched) return; patched = true;
  // The binding reads a Float16Array as empty: hand it the bytes.
  const bytes = (d) => (ArrayBuffer.isView(d) && !(d instanceof Uint8Array) ? new Uint8Array(d.buffer, d.byteOffset, d.byteLength) : d);
  const writeTexture = GPUQueue.prototype.writeTexture;
  GPUQueue.prototype.writeTexture = function (dest, data, layout, size) { return writeTexture.call(this, dest, bytes(data), layout, size); };
  const writeBuffer = GPUQueue.prototype.writeBuffer;
  GPUQueue.prototype.writeBuffer = function (buffer, at, data, ...range) { return writeBuffer.call(this, buffer, at, data instanceof Float16Array ? bytes(data) : data, ...range); };
  // Pipeline constants may be booleans in a browser; the binding wants numbers.
  const numbers = (stage) => (stage?.constants ? { ...stage, constants: Object.fromEntries(Object.entries(stage.constants).map(([k, v]) => [k, Number(v)])) } : stage);
  for (const [name, stages] of [["createComputePipeline", ["compute"]], ["createComputePipelineAsync", ["compute"]], ["createRenderPipeline", ["vertex", "fragment"]], ["createRenderPipelineAsync", ["vertex", "fragment"]]]) {
    const f = GPUDevice.prototype[name];
    GPUDevice.prototype[name] = function (d) { return f.call(this, { ...d, ...Object.fromEntries(stages.filter((k) => d[k]).map((k) => [k, numbers(d[k])])) }); };
  }
  // Dawn's node binding has no external images: the same bytes through writeTexture (unpremultiplied RGBA).
  GPUQueue.prototype.copyExternalImageToTexture = function ({ source, origin }, dest, size) {
    const [w, h] = Array.isArray(size) ? size : [size.width, size.height ?? 1], [ox, oy] = origin ? (Array.isArray(origin) ? origin : [origin.x ?? 0, origin.y ?? 0]) : [0, 0];
    const cv = source.real ?? source, d = cv.getContext("2d").getImageData(ox, oy, w, h).data, f = dest.texture.format;
    let out = d;
    if (f.startsWith("bgra")) { out = new Uint8Array(d); for (let k = 0; k < out.length; k += 4) { const r = out[k]; out[k] = out[k + 2]; out[k + 2] = r; } }
    else if (!f.startsWith("rgba8")) throw new Error("copyExternalImageToTexture: " + f);
    this.writeTexture({ texture: dest.texture, mipLevel: dest.mipLevel ?? 0, origin: dest.origin ?? [0, 0, 0] }, out, { bytesPerRow: w * 4, rowsPerImage: h }, [w, h]);
  };
}

/** page.mjs boot()'s `setup`: the stub browser given a GPU. */
export function installGpu($) {
  patchQueue();
  const set = (name, value) => Object.defineProperty(globalThis, name, { value, writable: true, configurable: true });
  const gpu = create(process.env.GPU_BACKEND ? ["backend=" + process.env.GPU_BACKEND] : []); gpu.getPreferredCanvasFormat ??= () => "bgra8unorm";
  const ask = gpu.requestAdapter.bind(gpu);
  Object.defineProperty(navigator, "gpu", { configurable: true, value: { getPreferredCanvasFormat: () => "bgra8unorm", wgslLanguageFeatures: gpu.wgslLanguageFeatures,
    
    // The page refuses a software adapter (gpu.js initGPU): here that is the point, so the flag is hidden.
    requestAdapter: async (o) => { const a = await ask({ ...o, powerPreference: undefined }); if (!a) return a;
      const info = { vendor: a.info.vendor, architecture: a.info.architecture, device: a.info.device, description: a.info.description };
      return { features: a.features, limits: a.limits, info, requestDevice: (d) => a.requestDevice(d) }; } } });
  set("fetch", fetchFile);
  set("createImageBitmap", bitmap);
  set("OffscreenCanvas", function OffscreenCanvas(w, h) { return createCanvas(w, h); });
  // Elements used as canvases: a real 2D canvas or a WebGPU context, made on first use, following the element's size.
  Element.prototype.getContext = function (kind) {
    if (kind === "webgpu") return (this.gpuContext ??= new Context(this));
    if (kind !== "2d") return null;
    if (!this.real) this.real = createCanvas(this.width, this.height);
    const el = this;
    return (this.ctx2 ??= new Proxy({}, {
      get(_, k) {
        if (el.real.width !== el.width || el.real.height !== el.height) { el.real.width = el.width; el.real.height = el.height; }
        const g = el.real.getContext("2d"), v = g[k];
        if (typeof v !== "function") return v;
        return (...a) => v.apply(g, k === "drawImage" ? [a[0].real ?? a[0], ...a.slice(1)] : a);
      },
      set(_, k, v) { el.real.getContext("2d")[k] = v; return true; },
    }));
  };
  Object.defineProperty(Element.prototype, "ownerDocument", { configurable: true, get: () => document });
  void $;
}
