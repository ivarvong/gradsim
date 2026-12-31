// GPU bytes by feature, counted when a buffer or texture is made and taken off when it is destroyed. Not when its JavaScript object is
// collected: a bind group or a view goes on holding the memory after the page has let go of its handle, and the page can't tell (the
// ledger took such objects off until 24 December 2026 and read 190 MB low on a phone: the pavement's maps, the trees' lists). So a
// texture that really is finished with has to be destroyed by hand, which also gives its memory back at once.
// Each part of the renderer is handed `ledger.gpu(gpu, feature)`: the same gpu, with a device that writes what it
// creates in that feature's line. Nothing happens per frame. What the browser and the driver add (the swap chain,
// alignment, copies) is not in it.

/** Bytes per texel, or per block for compressed formats: [bytes, blockW, blockH]. WebGPU spec texel block sizes. */
export function formatBlock(format) {
  const f = String(format);
  if (f.startsWith("astc-")) { const m = /^astc-(\d+)x(\d+)/.exec(f); return [16, +m[1], +m[2]]; }
  if (/^bc[14]-/.test(f) || /^etc2-rgb8(a1)?-/.test(f) || /^eac-r11/.test(f)) return [8, 4, 4];
  if (/^bc[2-7]-/.test(f) || /^etc2-rgba8/.test(f) || /^eac-rg11/.test(f)) return [16, 4, 4];
  const T = {
    r8unorm: 1, r8snorm: 1, r8uint: 1, r8sint: 1, stencil8: 1,
    r16uint: 2, r16sint: 2, r16float: 2, r16unorm: 2, r16snorm: 2, rg8unorm: 2, rg8snorm: 2, rg8uint: 2, rg8sint: 2, depth16unorm: 2,
    r32uint: 4, r32sint: 4, r32float: 4, rg16uint: 4, rg16sint: 4, rg16float: 4, rg16unorm: 4, rg16snorm: 4,
    rgba8unorm: 4, "rgba8unorm-srgb": 4, rgba8snorm: 4, rgba8uint: 4, rgba8sint: 4, bgra8unorm: 4, "bgra8unorm-srgb": 4,
    rgb10a2unorm: 4, rgb10a2uint: 4, rg11b10ufloat: 4, rgb9e5ufloat: 4, depth24plus: 4, "depth24plus-stencil8": 4, depth32float: 4,
    "depth32float-stencil8": 5, rg32uint: 8, rg32sint: 8, rg32float: 8, rgba16uint: 8, rgba16sint: 8, rgba16float: 8, rgba16unorm: 8, rgba16snorm: 8,
    rgba32uint: 16, rgba32sint: 16, rgba32float: 16,
  };
  return [T[f] ?? 4, 1, 1];
}

/** Bytes of a texture as created (descriptor), every mip level, layer and sample. Pure. */
export function textureBytes(desc) {
  const size = Array.isArray(desc.size) ? desc.size : [desc.size.width, desc.size.height ?? 1, desc.size.depthOrArrayLayers ?? 1];
  const [w, h = 1, d = 1] = size, mips = desc.mipLevelCount ?? 1, samples = desc.sampleCount ?? 1, is3d = desc.dimension === "3d";
  const [bpb, bw, bh] = formatBlock(desc.format);
  let s = 0;
  for (let l = 0; l < mips; l++) {
    const lw = Math.max(1, w >> l), lh = Math.max(1, h >> l), ld = is3d ? Math.max(1, d >> l) : d;
    s += Math.ceil(lw / bw) * Math.ceil(lh / bh) * ld * bpb;
  }
  return s * samples;
}

/** `gpu` whose device also puts every buffer and texture it creates into `made`, for whoever has to destroy them together. Not the
 *  small buffers the page reads back (MAP_READ): destroying one in the middle of a reading makes the reading fail. */
export function collected(gpu, made) {
  const device = Object.create(gpu.device);
  for (const k of ["createBuffer", "createTexture"]) device[k] = (desc) => { const o = gpu.device[k](desc); if (k === "createTexture" || !(desc.usage & 1)) made.push(o); return o; };
  return Object.create(gpu, { device: { value: device, enumerable: true } });
}

export function createLedger(device) {
  const lines = new Map();     // feature -> { bytes, peak, objects }
  const line = (id) => { let l = lines.get(id); if (!l) lines.set(id, l = { bytes: 0, peak: 0, objects: 0 }); return l; };
  let held = 0, most = 0;   // everything now, and the most there has ever been at once
  const off = (e) => { if (!e.live) return; e.live = false; e.line.bytes -= e.bytes; e.line.objects--; held -= e.bytes; };
  function add(object, l, bytes) {
    const e = { line: l, bytes, live: true }, destroy = object.destroy;
    l.bytes += bytes; l.objects++; if (l.bytes > l.peak) l.peak = l.bytes;
    if ((held += bytes) > most) most = held;
    object.destroy = function () { off(e); return destroy.call(this); };
    return object;
  }
  const devices = new Map();
  /** `device` as `feature` sees it: every method bound to the real one, creation written down. A plain object, since a real GPUDevice refuses calls on anything that inherits from it. */
  function deviceFor(feature) {
    if (devices.has(feature)) return devices.get(feature);
    const d = {}, l = line(feature);
    for (let p = device; p && p !== Object.prototype; p = Object.getPrototypeOf(p)) for (const k of Object.getOwnPropertyNames(p)) {
      if (k === "constructor" || Object.hasOwn(d, k)) continue;
      const own = Object.getOwnPropertyDescriptor(p, k);
      if (typeof own.value === "function") d[k] = own.value.bind(device);
      else Object.defineProperty(d, k, { get: () => device[k], set: (v) => { device[k] = v; }, enumerable: true, configurable: true });
    }
    const { createBuffer, createTexture } = d;
    d.createBuffer = (desc) => add(createBuffer(desc), l, desc.size);
    d.createTexture = (desc) => add(createTexture(desc), l, textureBytes(desc));
    devices.set(feature, d);
    return d;
  }
  return {
    device: deviceFor,
    /** The renderer's `gpu` object as `feature` sees it (later changes to the original, such as its canvas context, show through). */
    gpu: (gpu, feature) => Object.create(gpu, { device: { value: deviceFor(feature), enumerable: true } }),
    /** { feature: { bytes, peak, objects } } now. */
    read: () => Object.fromEntries([...lines].map(([id, l]) => [id, { ...l }])),
    bytes: (id) => lines.get(id)?.bytes ?? 0,
    total: () => held,
    /** The most bytes ever held at once: what a phone must have room for (it is while the page loads, not after). */
    most: () => most,
  };
}
