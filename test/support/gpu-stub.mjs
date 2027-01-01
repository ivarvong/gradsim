// A WebGPU device that draws nothing and writes down what it is asked for, with 2D canvases and pictures that have a size and no
// content: enough for the flight page's REAL renderer to start under node without a graphics chip or a package of its own, so
// that a test can count what a start downloads, compiles and uploads (test/load-budget.test.mjs). It shows no picture and checks no
// shader: scripts/webgpu-node does, on a software chip.
import { textureBytes } from "../../web/gfx/gpu-ledger.js";

const flags = (names) => Object.fromEntries(names.map((n, k) => [n, 1 << k]));

/** The size of a WebP or PNG file. */
export function pictureSize(b) {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength), tag = String.fromCharCode(...b.subarray(12, 16));
  if (b[0] === 0x89) return [dv.getUint32(16), dv.getUint32(20)];
  if (tag === "VP8X") return [1 + (dv.getUint32(24, true) & 0xffffff), 1 + (dv.getUint32(27, true) & 0xffffff)];
  if (tag === "VP8L") { const v = dv.getUint32(21, true); return [1 + (v & 0x3fff), 1 + ((v >>> 14) & 0x3fff)]; }
  if (tag === "VP8 ") return [dv.getUint16(26, true) & 0x3fff, dv.getUint16(28, true) & 0x3fff];
  throw new Error("pictureSize: neither WebP nor PNG");
}

class Canvas {
  constructor(width, height) { this.width = width; this.height = height; }
  getContext() {
    const stop = { addColorStop() {} }, image = (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) });
    return this.ctx ??= new Proxy({ canvas: this, measureText: (t) => ({ width: String(t).length * 6, actualBoundingBoxAscent: 8, actualBoundingBoxDescent: 2 }), createLinearGradient: () => stop, createRadialGradient: () => stop, createPattern: () => stop,
      getImageData: (x, y, w, h) => image(w, h), createImageData: image }, { get: (t, k) => (k in t ? t[k] : () => {}), set: (t, k, v) => { t[k] = v; return true; } });
  }
  close() {}
}

/** Put the stub in this process. Returns what is counted: { modules, render, compute, uploaded (bytes), wgsl (characters), live and peak (bytes
 *  of buffers and textures not yet destroyed, and the most there were), burst (the most submissions at one go) }. */
export function installGpuStub($) {
  const seen = { modules: 0, render: 0, compute: 0, uploaded: 0, wgsl: 0, live: 0, peak: 0, burst: 0 };
  const held = (o, bytes) => { seen.live += bytes; seen.peak = Math.max(seen.peak, seen.live); o.destroy = () => { seen.live -= bytes; bytes = 0; }; return o; };
  const set = (name, value) => Object.defineProperty(globalThis, name, { value, writable: true, configurable: true });
  set("GPUTextureUsage", flags(["COPY_SRC", "COPY_DST", "TEXTURE_BINDING", "STORAGE_BINDING", "RENDER_ATTACHMENT"]));
  set("GPUBufferUsage", flags(["MAP_READ", "MAP_WRITE", "COPY_SRC", "COPY_DST", "INDEX", "VERTEX", "UNIFORM", "STORAGE", "INDIRECT", "QUERY_RESOLVE"]));
  set("GPUShaderStage", flags(["VERTEX", "FRAGMENT", "COMPUTE"])); set("GPUMapMode", flags(["READ", "WRITE"])); set("GPUColorWrite", { RED: 1, GREEN: 2, BLUE: 4, ALPHA: 8, ALL: 15 });
  set("Path2D", class { constructor() { return new Proxy({}, { get: () => () => {} }); } });
  if (!globalThis.Float16Array) set("Float16Array", class extends Uint16Array {});   // sizes alone matter here
  set("OffscreenCanvas", Canvas);
  set("createImageBitmap", async (source, ...crop) => {
    if (typeof crop[0] === "number") return new Canvas(crop[2], crop[3]);
    return source instanceof Blob ? new Canvas(...pictureSize(new Uint8Array(await source.arrayBuffer()))) : new Canvas(source.width, source.height);
  });
  const quiet = () => new Proxy({}, { get: (t, k) => (k in t ? t[k] : k === "then" ? undefined : () => {}) });
  const pipeline = () => ({ getBindGroupLayout: () => ({}) });
  const texture = (d) => { const s = Array.isArray(d.size) ? d.size : [d.size.width, d.size.height ?? 1, d.size.depthOrArrayLayers ?? 1];
    return held({ label: d.label, format: d.format, width: s[0], height: s[1] ?? 1, depthOrArrayLayers: s[2] ?? 1, mipLevelCount: d.mipLevelCount ?? 1, dimension: d.dimension ?? "2d", usage: d.usage, createView: () => ({}) }, textureBytes(d)); };
  let run = 0;   // what is handed over at one go, with no chance for the chip to answer between
  const queue = { submit() { if (!run++) queueMicrotask(() => { run = 0; }); seen.burst = Math.max(seen.burst, run); }, onSubmittedWorkDone: async () => {}, copyExternalImageToTexture(s, d, size) { const [w, h = 1] = Array.isArray(size) ? size : [size.width, size.height]; seen.uploaded += w * h * 4; },
    writeBuffer(b, at, data, from = 0, n) { seen.uploaded += n === undefined ? data.byteLength : n * (data.BYTES_PER_ELEMENT ?? 1); }, writeTexture(d, data) { seen.uploaded += data.byteLength; } };
  const device = { queue, limits: { maxTextureDimension2D: 16384, maxTextureArrayLayers: 2048, maxBufferSize: 2 ** 31 }, features: new Set(), lost: new Promise(() => {}), addEventListener() {},
    createShaderModule(d) { seen.modules++; seen.wgsl += d.code.length; return { getCompilationInfo: async () => ({ messages: [] }) }; },
    createRenderPipeline() { seen.render++; return pipeline(); }, createComputePipeline() { seen.compute++; return pipeline(); },
    async createRenderPipelineAsync() { seen.render++; return pipeline(); }, async createComputePipelineAsync() { seen.compute++; return pipeline(); },
    createBuffer: (d) => held({ size: d.size, usage: d.usage, unmap() {}, mapAsync: async () => {}, getMappedRange: () => new ArrayBuffer(d.size) }, d.size), createTexture: texture,
    createSampler: () => ({}), createBindGroup: () => ({}), createBindGroupLayout: () => ({}), createPipelineLayout: () => ({}), createQuerySet: () => ({ destroy() {} }), pushErrorScope() {}, popErrorScope: async () => null,
    createCommandEncoder: () => new Proxy({}, { get: (_, k) => (k === "beginRenderPass" || k === "beginComputePass" ? quiet : () => ({})) }) };
  const adapter = { features: new Set(), limits: device.limits, info: { vendor: "stub", architecture: "" }, requestDevice: async () => device };
  Object.defineProperty(navigator, "gpu", { configurable: true, value: { getPreferredCanvasFormat: () => "bgra8unorm", requestAdapter: async () => adapter } });
  const canvas = {}, context = { configure() {}, getCurrentTexture: () => Object.assign(canvas, { width: $("scene").width, height: $("scene").height, format: "bgra8unorm", createView: () => ({}) }) }, two = Element.prototype.getContext;
  Element.prototype.getContext = function (kind) { return kind === "webgpu" ? context : two.call(this, kind); };
  Object.defineProperty(Element.prototype, "ownerDocument", { configurable: true, get: () => document });
  return seen;
}
