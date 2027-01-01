// WebGPU plumbing for the hero renderer: device, pipelines with error surfacing, textures, mips, GPU pass timing.

const made = new Set(), released = new WeakSet();
/** Give all the graphics memory back, before the page starts itself again (again.js): a phone may still hold the old page's when the new one asks for its own. */
export function releaseGraphics() { for (const d of made) { released.add(d); d.destroy(); } made.clear(); }

/** `canvas` null: the device alone; the canvas is taken later with gpu.attach(canvas) (renderer.js: last, so a failed start leaves it untouched). */
export async function initGPU(canvas = null) {
  if (!navigator.gpu) throw new Error("WebGPU is not available in this browser");
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: "high-performance" });
  if (!adapter) throw new Error("no WebGPU adapter");
  if (adapter.info?.isFallbackAdapter) throw new Error("software WebGPU adapter");
  const want = ["timestamp-query", "depth-clip-control", "float32-filterable"];
  const requiredFeatures = want.filter((f) => adapter.features.has(f));
  const device = await adapter.requestDevice({
    requiredFeatures,
    requiredLimits: {
      maxTextureDimension2D: Math.min(8192, adapter.limits.maxTextureDimension2D),
      maxBufferSize: Math.min(1 << 30, adapter.limits.maxBufferSize),
      maxSampledTexturesPerShaderStage: 16,
      // world/ground-tiles.js pages its photo tiles into a texture array of more than the default 256 layers. Devices
      // that offer only 256 (some phones) must get a smaller page table from that module: read gpu.device.limits.
      maxTextureArrayLayers: Math.min(2048, adapter.limits.maxTextureArrayLayers),
    },
  });
  const errors = [];
  const flight = createFlight(device), tell = (type, what) => globalThis.dispatchEvent?.(new CustomEvent(type, { detail: [what, gpu?.story()].filter(Boolean).join("; ") }));
  let gpu = null;
  device.addEventListener("uncapturederror", (e) => {
    if (released.has(device)) return;   // what was still on its way when this page let go
    const why = e.error.message; errors.push(why); console.error("GPU:", why);
    if (errors.length > 3) return;
    tell("sim:gpuerror", why.slice(0, 90));
    // WebKit on a phone refuses a buffer or a texture this way and stays alive: what was to be in it is missing from then on.
    if (typeof GPUOutOfMemoryError === "function" && e.error instanceof GPUOutOfMemoryError) tell("sim:gpudropped", "out of memory");
  });
  // Safari also gives "destroyed" as the reason when its own graphics process ended. Only what this page let go of itself is no failure.
  device.lost.then((i) => { errors.push("device lost: " + i.message); if (!released.has(device)) tell("sim:gpulost", [i.reason, i.message].filter(Boolean).join(" ")); });
  made.add(device);
  const witness = createWitness(device, errors, (what) => tell("sim:gpudropped", what));
  const format = navigator.gpu.getPreferredCanvasFormat();
  const info = adapter.info ?? {};
  gpu = { adapter, device, witness, flight,
    /** What is going on, for a report of a failure: the renderer adds its own (renderer.js). */
    parts: new Set(["start"]), more: () => "",
    story: () => [`at=${[...gpu.parts].join("+") || "flight"}`, gpu.more(), flight.story()].filter(Boolean).join(" "),
    context: null, format, errors, checks: [], features: new Set(requiredFeatures), info: { vendor: info.vendor, architecture: info.architecture, device: info.device, description: info.description },
    attach(cv, composite = false) {
      const context = cv.getContext("webgpu");
      if (!context) throw new Error("the canvas has no WebGPU context (it already has another)");
      // The page's final and glass passes both write alpha = 1.
      const usage = GPUTextureUsage.RENDER_ATTACHMENT | (composite ? GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST : 0);
      context.configure({ device, format, usage, alphaMode: composite ? "premultiplied" : "opaque" });
      gpu.context = context;
      return context;
    } };
  if (canvas) gpu.attach(canvas);
  return gpu;
}

/**
 * How much the chip still has to do. The page can hand over work far faster than a phone's chip gets through it, and nothing in
 * WebGPU holds it back: at the start seconds of it lay queued behind each other, the first picture last. A chip that is kept busy for
 * too long is reset by the system, which ends the page's graphics and silently drops what lay behind (docs/lost-graphics.md).
 * `n`: submissions not done yet. `idle(most)`: a promise for when no more than `most` are left. One that never comes back
 * would hold the page for ever, so a wait ends after `LONGEST` ms whatever happens.
 */
const LONGEST = 8000;
export function createFlight(device) {
  const queue = device.queue, submit = queue.submit.bind(queue), flight = { n: 0, most: 0, longest: 0, idle, caughtUp, story }, waiting = new Set(), sent = [];
  const look = () => { for (const w of [...waiting]) if (flight.n <= w.most) { waiting.delete(w); w.go(); } };
  let last = 0;   // when the chip was last done with something: a job behind another starts then
  const done = () => { const t = performance.now(), ms = t - Math.max(last, sent.shift()); last = t; if (ms > flight.longest) flight.longest = ms; flight.n--; look(); };
  /** Jobs in hand, how long the first of them has been waited for, and the longest so far, ms. */
  function story() { return `jobs=${flight.n}${sent.length ? "/" + Math.round(performance.now() - Math.max(last, sent[0])) + "ms" : ""} longest=${Math.round(flight.longest)}ms`; }
  queue.submit = (buffers) => {
    submit(buffers);
    if (!queue.onSubmittedWorkDone) return;
    if (++flight.n > flight.most) flight.most = flight.n;
    sent.push(performance.now());
    queue.onSubmittedWorkDone().then(done, done);
  };
  /** When all that has been sent until now is done, however much follows it: frames go on meanwhile. */
  function caughtUp() {
    if (!flight.n) return Promise.resolve();
    return new Promise((r) => { const t = setTimeout(r, LONGEST), go = () => { clearTimeout(t); r(); }; queue.onSubmittedWorkDone().then(go, go); });
  }
  function idle(most = 0) {
    if (flight.n <= most) return Promise.resolve();
    return new Promise((r) => { const w = { most, go: () => { clearTimeout(w.t); r(); } }; w.t = setTimeout(() => { waiting.delete(w); r(); }, LONGEST); waiting.add(w); });
  }
  return flight;
}

/** The pass `d` describes, begun again after a break: what was drawn stays. */
export const passAgain = (d) => ({ ...d, timestampWrites: undefined, colorAttachments: d.colorAttachments.map((c) => c && { ...c, loadOp: "load" }),
  ...(d.depthStencilAttachment && { depthStencilAttachment: d.depthStencilAttachment.depthReadOnly ? d.depthStencilAttachment : { ...d.depthStencilAttachment, depthLoadOp: "load" } }) });
/**
 * A render pass that is broken off before each new pipeline, so that each draws in a job of its own. `enter(first)` begins the pass, `cut()` ends
 * the job. To its drawers it is one pass: what they had set is set again. Every attachment has to be stored.
 */
export function passByPipeline(enter, cut) {
  const kept = new Map(); let pass = enter(true), drawn = false;
  return new Proxy({}, { get: (_, k) => (...a) => {
    if (k === "setPipeline" && drawn) { pass.end(); cut(); pass = enter(false); drawn = false; for (const [f, b] of kept.values()) pass[f](...b); }
    if (k === "executeBundles") kept.clear();
    else if (k.startsWith("set") && k !== "setPipeline") kept.set(k === "setBindGroup" || k === "setVertexBuffer" ? k + a[0] : k, [k, a]);
    if (k.startsWith("draw") || k === "executeBundles") drawn = true;
    return pass[k](...a);
  } });
}

/**
 * Whether the work the page submits is done. A browser may throw a command buffer away without an error: WebKit calls the
 * device lost for most failures, but not when the driver discarded the work because the chip was reset or because the app was in
 * the background (Source/WebGPU/WebGPU/Queue.mm, the completed handler, read 31 December 2026), and reports it as done. What
 * was drawn once and thrown away stays empty for good: on an iPhone that day the light's tables, and a black world.
 *
 * So every command buffer also adds one to a number on the chip: one number for frames, one for work that is done once (any
 * command buffer not labelled "frame"). `look` (every 30 frames, renderer.js) compares them with how many were sent. A frame that went missing
 * is drawn again anyway. Work done once is not, nor is a texture that was being written when a frame went missing:
 * "sim:gpudropped" then says so, and the page starts its graphics again (again.js). A look can go missing too, and would then read the old
 * numbers: looks have a number of their own, and one that has not moved says nothing.
 */
export function createWitness(device, errors = [], tell = (what) => globalThis.dispatchEvent?.(new CustomEvent("sim:gpudropped", { detail: what }))) {
  const { STORAGE, COPY_SRC, COPY_DST, MAP_READ } = GPUBufferUsage, queue = device.queue, frames = new WeakSet();
  const count = device.createBuffer({ label: "witness", size: 12, usage: STORAGE | COPY_SRC }), out = device.createBuffer({ label: "witness", size: 12, usage: COPY_DST | MAP_READ });
  // One pipeline for the three numbers: how many workgroups are sent says which one goes up.
  const module = device.createShaderModule({ label: "witness", code: "@group(0) @binding(0) var<storage, read_write> n: array<atomic<u32>, 3>;\n@compute @workgroup_size(1) fn main(@builtin(workgroup_id) id: vec3u, @builtin(num_workgroups) kind: vec3u) { if (id.x == 0u) { atomicAdd(&n[kind.x - 1u], 1u); } }" });
  const pipe = device.createComputePipeline({ label: "witness", layout: "auto", compute: { module, entryPoint: "main" } });
  const group = device.createBindGroup({ layout: pipe.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: count } }] });
  const FRAME = 0, ONCE = 1, LOOK = 2, add = (enc, which) => { const p = enc.beginComputePass(); p.setPipeline(pipe); p.setBindGroup(0, group); p.dispatchWorkgroups(which + 1); p.end(); };
  const encoder = device.createCommandEncoder.bind(device), submit = queue.submit.bind(queue), write = queue.writeTexture.bind(queue), copy = queue.copyExternalImageToTexture.bind(queue);
  const sent = [0, 0], gone = [0, 0];
  let looks = 0, seen = false, busy = false, written = false;   // written: a texture, since the last look that found everything done
  device.createCommandEncoder = (desc) => {
    const enc = encoder(desc), finish = enc.finish.bind(enc), frame = desc?.label === "frame";
    enc.finish = (d) => {
      add(enc, frame ? FRAME : ONCE);
      const buffer = finish(d); if (frame) frames.add(buffer); return buffer;
    };
    return enc;
  };
  queue.submit = (buffers) => { for (const b of buffers) sent[frames.has(b) ? FRAME : ONCE]++; return submit(buffers); };
  queue.writeTexture = (...a) => { written = true; return write(...a); };
  queue.copyExternalImageToTexture = (...a) => { written = true; return copy(...a); };
  return {
    /** Read the numbers and compare. Says what is missing: { frames, once, written }, or null when nothing is. */
    async look() {
      if (busy || errors.length) return null;
      busy = true;
      try {
        const enc = encoder(), upTo = [...sent], wrote = written; written = false;
        add(enc, LOOK); enc.copyBufferToBuffer(count, 0, out, 0, 12); submit([enc.finish()]);
        await out.mapAsync(MAP_READ); const n = [...new Uint32Array(out.getMappedRange())]; out.unmap();
        if (n[2] === looks) { written ||= wrote; return null; }   // this look went missing, or the device never counts (a test's)
        looks = n[2]; seen ||= n[0] + n[1] > 0;
        // Nothing counted yet: nothing to hold it to. And a command buffer refused for an error of ours is told by that error.
        if (!seen || errors.length) return null;
        const missing = upTo.map((v, k) => Math.max(0, v - n[k] - gone[k]));
        if (!missing[0] && !missing[1]) return null;
        gone.forEach((_, k) => { gone[k] += missing[k]; });
        const lost = { frames: missing[0], once: missing[1], written: wrote };
        if (lost.once || wrote) tell(`${lost.once} of ${upTo[1]} done once, ${lost.frames} of ${upTo[0]} frames`);
        return lost;
      } catch { return null; } finally { busy = false; }
    },
  };
}

/**
 * Compile a WGSL module and report every diagnostic with its line (the shared Chrome is scarce: fail loudly, once).
 * The report comes when it comes, in gpu.checks (a strict start waits for them all): waiting for each of a hundred
 * modules in turn held the page's own work, which could have gone on, while the browser compiled.
 */
export async function shader(gpu, label, code) {
  const module = gpu.device.createShaderModule({ label, code });
  gpu.checks?.push(module.getCompilationInfo().then((info) => {
    for (const m of info.messages) {
      if (m.type !== "error") continue;
      const line = code.split("\n")[m.lineNum - 1] ?? "";
      const text = `WGSL ${label}:${m.lineNum}:${m.linePos} ${m.message}\n   ${line.trim()}`;
      gpu.errors.push(text); console.error(text);
    }
  }, () => {}));
  return module;
}

/**
 * A pipeline. While a flight is being drawn (`compileBehind(true)`: renderer.js finish(), whose parts come in one by one)
 * the browser compiles it beside the frames and the part waits; made the plain way it would hold up the next frame that
 * is submitted, by as long as the driver takes. Before the first picture there is no frame to hold up: the plain way,
 * which lets the page go on.
 */
let behind = false;
export const compileBehind = (on) => { behind = on; };
export const renderPipeline = async (device, desc) => (behind ? device.createRenderPipelineAsync(desc) : device.createRenderPipeline(desc));
export const computePipeline = async (device, desc) => (behind ? device.createComputePipelineAsync(desc) : device.createComputePipeline(desc));

export function tex(gpu, label, format, w, h, usage, extra = {}) {
  const U = GPUTextureUsage;
  const map = { r: U.RENDER_ATTACHMENT, s: U.TEXTURE_BINDING, w: U.STORAGE_BINDING, c: U.COPY_DST, o: U.COPY_SRC };
  let u = 0; for (const ch of usage) u |= map[ch];
  return gpu.device.createTexture({ label, format, size: extra.size ?? [w, h, extra.layers ?? 1], usage: u, mipLevelCount: extra.mips ?? 1, dimension: extra.dimension ?? "2d" });
}

export const mipCount = (w, h) => 1 + Math.floor(Math.log2(Math.max(w, h)));

export const FULLSCREEN_VS = /* wgsl */`
struct FsOut { @builtin(position) pos: vec4f, @location(0) uv: vec2f }
@vertex fn vsFull(@builtin(vertex_index) i: u32) -> FsOut {
  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  var o: FsOut; o.pos = vec4f(p * 2.0 - 1.0, 0.0, 1.0); o.uv = vec2f(p.x, 1.0 - p.y); return o;
}`;

/** A fullscreen fragment pipeline. `targets` are formats or full target states. */
export async function fullscreenPipeline(gpu, label, fsCode, targets, { entry = "fs", layout = "auto", depth = null } = {}) {
  const module = await shader(gpu, label, FULLSCREEN_VS + fsCode);
  return renderPipeline(gpu.device, {
    label, layout,
    vertex: { module, entryPoint: "vsFull" },
    fragment: { module, entryPoint: entry, targets: targets.map((t) => (typeof t === "string" ? { format: t } : t)) },
    primitive: { topology: "triangle-list" },
    ...(depth ? { depthStencil: depth } : {}),
  });
}

/** Box-filter mip generation for 2D textures (per layer). sRGB formats are filtered in linear light by the hardware. */
export async function makeMipper(gpu) {
  const code = /* wgsl */`
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var smp: sampler;
@fragment fn fs(i: FsOut) -> @location(0) vec4f { return textureSampleLevel(src, smp, i.uv, 0.0); }`;
  const pipes = new Map();
  const smp = gpu.device.createSampler({ minFilter: "linear", magFilter: "linear" });
  const prepare = async (format) => {
    if (!pipes.has(format)) pipes.set(format, await fullscreenPipeline(gpu, "mip " + format, code, [format]));
    return pipes.get(format);
  };
  /** Encode the mip chain of a texture whose format was prepared. Views and bind groups are cached per texture. */
  const cache = new WeakMap();
  const encode = (enc, texture, layer = 0, ts) => {
    const p = pipes.get(texture.format);
    let steps = cache.get(texture)?.[layer];
    if (!steps) {
      steps = [];
      const view = (level) => texture.createView({ baseMipLevel: level, mipLevelCount: 1, dimension: "2d", baseArrayLayer: layer, arrayLayerCount: 1 });
      for (let m = 1; m < texture.mipLevelCount; m++) steps.push({ view: view(m), bg: gpu.device.createBindGroup({ layout: p.getBindGroupLayout(0), entries: [{ binding: 0, resource: view(m - 1) }, { binding: 1, resource: smp }] }) });
      const c = cache.get(texture) ?? {}; c[layer] = steps; cache.set(texture, c);
    }
    steps.forEach((s, k) => {
      const pass = enc.beginRenderPass({ colorAttachments: [{ view: s.view, loadOp: "clear", storeOp: "store" }], timestampWrites: k === 0 ? ts : undefined });
      pass.setPipeline(p); pass.setBindGroup(0, s.bg); pass.draw(3); pass.end();
    });
  };
  const generate = async (texture, layer = 0) => {
    await prepare(texture.format);
    const enc = gpu.device.createCommandEncoder();
    encode(enc, texture, layer);
    gpu.device.queue.submit([enc.finish()]);
  };
  return { prepare, encode, generate };
}

/** GPU time per pass through timestamp queries. names are fixed at creation; `writes(name)` goes in a pass descriptor. */
export function makeProfiler(gpu, names) {
  const on = gpu.features.has("timestamp-query");
  const n = names.length;
  if (!on) return { on, writes: () => undefined, first: () => undefined, last: () => undefined, resolve() {}, async read() { return null; }, names };
  const set = gpu.device.createQuerySet({ type: "timestamp", count: n * 2 });
  const resolveBuf = gpu.device.createBuffer({ size: n * 16, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC });
  const readBuf = gpu.device.createBuffer({ size: n * 16, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
  let busy = false;
  // The passes written this frame (reset at resolve): a pass not encoded this frame (a cached shadow cascade) must not
  // read the query set's stale values from an earlier frame.
  let used = new Set(), resolved = new Set();
  return {
    on, names, enabled: true,
    // A pending map owns the only readback buffer. Avoid inserting GPU
    // timestamps for a frame whose queries cannot be resolved or used.
    writes(name) { if (busy || !this.enabled) return undefined; const k = names.indexOf(name); if (k < 0) return undefined; used.add(k); return { querySet: set, beginningOfPassWriteIndex: k * 2, endOfPassWriteIndex: k * 2 + 1 }; },
    /** One name over a chain of passes (bloom's levels): first(name) goes in the first pass's descriptor, last(name) in the last one's. */
    first(name) { const w = this.writes(name); return w && { querySet: set, beginningOfPassWriteIndex: w.beginningOfPassWriteIndex }; },
    last(name) { const w = this.writes(name); return w && { querySet: set, endOfPassWriteIndex: w.endOfPassWriteIndex }; },
    resolve(enc) { if (busy || !used.size) { used.clear(); return; } enc.resolveQuerySet(set, 0, n * 2, resolveBuf, 0); enc.copyBufferToBuffer(resolveBuf, 0, readBuf, 0, n * 16); this.pending = true; resolved = used; used = new Set(); },
    /** After submit: milliseconds per pass name, or null when a read is still in flight. */
    async read() {
      if (busy || !this.pending) return null;
      busy = true; this.pending = false;
      await readBuf.mapAsync(GPUMapMode.READ);
      const t = new BigInt64Array(readBuf.getMappedRange().slice(0));
      readBuf.unmap(); busy = false;
      const out = {};
      let t0 = null, t1 = null;
      for (const k of resolved) {
        const d = Number(t[k * 2 + 1] - t[k * 2]) / 1e6;
        if (d >= 0 && d < 1000) { out[names[k]] = d; if (t0 === null || t[k * 2] < t0) t0 = t[k * 2]; if (t1 === null || t[k * 2 + 1] > t1) t1 = t[k * 2 + 1]; }
      }
      // The GPU's span of the frame: first timed pass's start to the last one's end (not enumerable: '$span').
      if (t0 !== null) Object.defineProperty(out, "$span", { value: Number(t1 - t0) / 1e6, enumerable: false });
      // Every pass's [begin, end] in ms from the frame's first begin, for the budget's overlap-free split ('$iv').
      if (t0 !== null) Object.defineProperty(out, "$iv", { value: [...resolved].filter((k) => names[k] in out).map((k) => [names[k], Number(t[k * 2] - t0) / 1e6, Number(t[k * 2 + 1] - t0) / 1e6]), enumerable: false });
      return out;
    },
  };
}

// ---- small matrix kit (column-major Float32Array(16), column vectors) ----
export const m4 = {
  mul(a, b) { const o = new Float32Array(16); for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) { let s = 0; for (let k = 0; k < 4; k++) s += a[k * 4 + r] * b[c * 4 + k]; o[c * 4 + r] = s; } return o; },
  /** Reversed-Z, infinite far, WebGPU clip space. View space looks down -z. depth = near / distance. */
  perspective(fovY, aspect, near) { const f = 1 / Math.tan(fovY / 2); return new Float32Array([f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, 0, -1, 0, 0, near, 0]); },
  /** Orthographic, reversed-Z (near -> 1, far -> 0). */
  ortho(l, r, b, t, n, f) { return new Float32Array([2 / (r - l), 0, 0, 0, 0, 2 / (t - b), 0, 0, 0, 0, 1 / (f - n), 0, -(r + l) / (r - l), -(t + b) / (t - b), f / (f - n), 1]); },
  /** Rotation-only view matrix from a camera basis (right, up, back = -forward); the camera sits at the origin. */
  viewFromBasis(r, u, b) { return new Float32Array([r[0], u[0], b[0], 0, r[1], u[1], b[1], 0, r[2], u[2], b[2], 0, 0, 0, 0, 1]); },
  invert(m) {
    const o = new Float32Array(16), a = m;
    const b00 = a[0] * a[5] - a[1] * a[4], b01 = a[0] * a[6] - a[2] * a[4], b02 = a[0] * a[7] - a[3] * a[4], b03 = a[1] * a[6] - a[2] * a[5], b04 = a[1] * a[7] - a[3] * a[5], b05 = a[2] * a[7] - a[3] * a[6];
    const b06 = a[8] * a[13] - a[9] * a[12], b07 = a[8] * a[14] - a[10] * a[12], b08 = a[8] * a[15] - a[11] * a[12], b09 = a[9] * a[14] - a[10] * a[13], b10 = a[9] * a[15] - a[11] * a[13], b11 = a[10] * a[15] - a[11] * a[14];
    const det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06, d = 1 / det;
    o[0] = (a[5] * b11 - a[6] * b10 + a[7] * b09) * d; o[1] = (a[2] * b10 - a[1] * b11 - a[3] * b09) * d; o[2] = (a[13] * b05 - a[14] * b04 + a[15] * b03) * d; o[3] = (a[10] * b04 - a[9] * b05 - a[11] * b03) * d;
    o[4] = (a[6] * b08 - a[4] * b11 - a[7] * b07) * d; o[5] = (a[0] * b11 - a[2] * b08 + a[3] * b07) * d; o[6] = (a[14] * b02 - a[12] * b05 - a[15] * b01) * d; o[7] = (a[8] * b05 - a[10] * b02 + a[11] * b01) * d;
    o[8] = (a[4] * b10 - a[5] * b08 + a[7] * b06) * d; o[9] = (a[1] * b08 - a[0] * b10 - a[3] * b06) * d; o[10] = (a[12] * b04 - a[13] * b02 + a[15] * b00) * d; o[11] = (a[9] * b02 - a[8] * b04 - a[11] * b00) * d;
    o[12] = (a[5] * b07 - a[4] * b09 - a[6] * b06) * d; o[13] = (a[0] * b09 - a[1] * b07 + a[2] * b06) * d; o[14] = (a[13] * b01 - a[12] * b03 - a[14] * b00) * d; o[15] = (a[8] * b03 - a[9] * b01 + a[10] * b00) * d;
    return o;
  },
  identity() { return new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]); },
  transformPoint(m, p) { const w = m[3] * p[0] + m[7] * p[1] + m[11] * p[2] + m[15]; return [(m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12]) / w, (m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13]) / w, (m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14]) / w]; },
};
export const v3 = {
  add: (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]], sub: (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]],
  scale: (a, s) => [a[0] * s, a[1] * s, a[2] * s], dot: (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2],
  cross: (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]],
  len: (a) => Math.hypot(a[0], a[1], a[2]), norm: (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; },
  lerp: (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t],
};
