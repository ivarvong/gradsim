// What the gates (browser_check.py, cockpit_check.py, budget_check.py, ship_smoke.py, sr71_browser_check.py) read from
// the flight page's renderer, answered by the hero renderer as web/render.js answers them under WebGL. Two parts:
//
// 1. installGpuCounters(): the WebGPU counterpart of bench.js installGlCounters (the page's own accounting of GPU work,
//    `sim.count()` with ?count=1). It wraps the WebGPU prototypes once, before the device exists, and counts:
//      per frame (beginFrame() .. now): draw calls (direct and indirect), vertices and instances of the direct ones
//      (an indirect draw's counts are on the GPU: they are not known here), compute dispatches, render and compute
//      passes, queue submissions, draw calls by pipeline label, and the most textures bound at any one draw or dispatch
//      (all bind groups set, every stage: the WebGPU counterpart of "the most samplers any one linked program uses");
//      memory (now): bytes of every GPUBuffer and GPUTexture created and not yet destroyed or collected, textures by
//      format x size x layers x mip chain x samples (compressed formats by block). What the browser and driver add
//      (the canvas's swap chain, alignment, Dawn's internal copies) is not in it, as under WebGL.
//    Counting never breaks drawing: every hook is wrapped in try/catch and the original call is made first.
//
// 2. withGateHooks(api, ctx): the renderer's inspect(id) for the ids the gates read, computed from what the hero drew in
//    its last frame:
//      "aircraft"  what was drawn, the cockpit's sill and the runway threshold on screen, the world's share of the
//                  viewport, the glareshield's edge and the compass's box (layers/aircraft.js inspect's fields, from the
//                  same c172-geometry.js lines the hero's cabin is built from), triangles and draw calls.
//      "lights"    the PAPI as world/airport-lights.js decided it for the eye, unit by unit, projected to CSS pixels
//                  (layers/lights.js inspect's fields).
//      "pipeline"  the hero's targets and what it renders with (not WebGL's MSAA/bloom facts: it has neither).
//      "shadows"   the hero's cascades and light.
//    Anything else is the renderer's own inspect.
import { at as stationAt, GLARE, COMPASS, glareWL, screenBaseFS, topWL, EYE_STATION } from "../../aircraft/c172-geometry.js";
import { papiColour } from "../../aids.js";

const EARTH_R = 6371000;   // shaders/common.js EARTH_R: curve()

// ---- 1. GPU counters -------------------------------------------------------------------------------------------------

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

const newFrame = () => ({ drawCalls: 0, indirectDraws: 0, vertices: 0, instances: 0, dispatches: 0, renderPasses: 0, computePasses: 0, submits: 0, mostTextures: 0, byPipeline: {}, verticesByPipeline: {} });

/** Install the counters on the WebGPU prototypes (once); returns the counter object (also globalThis.__gpucount). */
export function installGpuCounters() {
  if (globalThis.__gpucount) return globalThis.__gpucount;
  const G = globalThis;
  if (!G.GPUDevice) return null;
  const live = { textures: new Map(), buffers: new Map() };   // object -> bytes (strong refs only while alive: see registry)
  const byKind = { textures: 0, buffers: 0 };
  const counts = { textures: 0, buffers: 0 };
  // An object dropped without destroy() is subtracted when it is collected.
  const registry = typeof FinalizationRegistry === "function" ? new FinalizationRegistry((t) => { if (t.live) { t.live = false; byKind[t.kind] -= t.bytes; counts[t.kind]--; } }) : null;
  const tokens = new WeakMap();
  const track = (obj, kind, bytes) => { const t = { kind, bytes, live: true }; tokens.set(obj, t); byKind[kind] += bytes; counts[kind]++; registry?.register(obj, t, t); };
  const untrack = (obj) => { const t = tokens.get(obj); if (t?.live) { t.live = false; byKind[t.kind] -= t.bytes; counts[t.kind]--; registry?.unregister(t); } };
  const c = {
    frame: newFrame(),
    beginFrame() { this.frame = newFrame(); },
    /** Bytes now allocated, by kind, and how many objects. */
    memory() { return { textures: byKind.textures, buffers: byKind.buffers, renderbuffers: 0, textureCount: counts.textures, bufferCount: counts.buffers }; },
  };
  void live;
  const wrap = (proto, name, after) => {
    const f = proto?.[name];
    if (!f) return;
    proto[name] = function (...a) { const r = f.apply(this, a); try { after.call(this, a, r); } catch { /* counting never breaks drawing */ } return r; };
  };
  wrap(G.GPUDevice.prototype, "createBuffer", function ([desc], buf) { track(buf, "buffers", desc.size); });
  wrap(G.GPUBuffer?.prototype, "destroy", function () { untrack(this); });
  wrap(G.GPUDevice.prototype, "createTexture", function ([desc], tex) { track(tex, "textures", textureBytes(desc)); });
  wrap(G.GPUTexture?.prototype, "destroy", function () { untrack(this); });
  // Bind groups: how many textures each holds.
  const groupTextures = new WeakMap();
  const isTexture = (r) => (G.GPUTextureView && r instanceof G.GPUTextureView) || (G.GPUTexture && r instanceof G.GPUTexture) || (G.GPUExternalTexture && r instanceof G.GPUExternalTexture);
  wrap(G.GPUDevice.prototype, "createBindGroup", function ([desc], group) { groupTextures.set(group, (desc.entries ?? []).filter((e) => isTexture(e.resource)).length); });
  // Pass encoders: the pipeline and bind groups in force at each draw. Render bundles carry their draws to executeBundles.
  const state = new WeakMap();
  const st = (enc) => { let s = state.get(enc); if (!s) { s = { label: "", groups: [], draws: [] }; state.set(enc, s); } return s; };
  const bundles = new WeakMap();
  const textures = (s) => s.groups.reduce((n, g) => n + (g ?? 0), 0);
  const record = (enc, kind, vertices = 0, instances = 0) => {
    const s = st(enc), f = c.frame, ev = { kind, label: s.label, vertices, instances, textures: textures(s) };
    if (G.GPURenderBundleEncoder && enc instanceof G.GPURenderBundleEncoder) { s.draws.push(ev); return; }
    apply(f, ev);
  };
  const apply = (f, ev) => {
    if (ev.kind === "dispatch") f.dispatches++;
    else {
      f.drawCalls++;
      if (ev.kind === "indirect") f.indirectDraws++; else { f.vertices += ev.vertices; f.instances += ev.instances; }
      const k = ev.label || "(unlabelled)";
      f.byPipeline[k] = (f.byPipeline[k] ?? 0) + 1;
      if (ev.vertices) f.verticesByPipeline[k] = (f.verticesByPipeline[k] ?? 0) + ev.vertices;
    }
    f.mostTextures = Math.max(f.mostTextures, ev.textures);
  };
  for (const P of [G.GPURenderPassEncoder?.prototype, G.GPURenderBundleEncoder?.prototype, G.GPUComputePassEncoder?.prototype]) {
    wrap(P, "setPipeline", function ([p]) { st(this).label = p?.label ?? ""; });
    wrap(P, "setBindGroup", function ([i, g]) { st(this).groups[i] = g ? groupTextures.get(g) ?? 0 : 0; });
  }
  for (const P of [G.GPURenderPassEncoder?.prototype, G.GPURenderBundleEncoder?.prototype]) {
    wrap(P, "draw", function ([n, inst = 1]) { record(this, "draw", n * inst, inst); });
    wrap(P, "drawIndexed", function ([n, inst = 1]) { record(this, "draw", n * inst, inst); });
    wrap(P, "drawIndirect", function () { record(this, "indirect"); });
    wrap(P, "drawIndexedIndirect", function () { record(this, "indirect"); });
  }
  wrap(G.GPURenderBundleEncoder?.prototype, "finish", function (_a, bundle) { bundles.set(bundle, st(this).draws.slice()); });
  wrap(G.GPURenderPassEncoder?.prototype, "executeBundles", function ([list]) { for (const b of list ?? []) for (const ev of bundles.get(b) ?? []) apply(c.frame, ev); });
  wrap(G.GPUComputePassEncoder?.prototype, "dispatchWorkgroups", function () { record(this, "dispatch"); });
  wrap(G.GPUComputePassEncoder?.prototype, "dispatchWorkgroupsIndirect", function () { record(this, "dispatch"); });
  wrap(G.GPUCommandEncoder?.prototype, "beginRenderPass", function () { c.frame.renderPasses++; });
  wrap(G.GPUCommandEncoder?.prototype, "beginComputePass", function () { c.frame.computePasses++; });
  wrap(G.GPUQueue?.prototype, "submit", function () { c.frame.submits++; });
  G.__gpucount = c;
  return c;
}

// ---- 2. inspect() for the gates --------------------------------------------------------------------------------------

/** The hero's projection of the last frame, unjittered (renderer.js updateUniforms), as a function of a W point. */
function projector(cam, canvas) {
  const tanX = cam.tanX, tanY = cam.tanY, cx = cam.centre?.[0] ?? 0, cy = cam.centre?.[1] ?? 0;
  const n = (v) => { const l = Math.hypot(v[0], v[1], v[2]); return [v[0] / l, v[1] / l, v[2] / l]; };
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const right = n(cross(cam.dir, cam.up)), up = cross(right, cam.dir), back = [-cam.dir[0], -cam.dir[1], -cam.dir[2]];
  const cssW = canvas.clientWidth || canvas.width, cssH = canvas.clientHeight || canvas.height;
  return {
    /** NDC x, y and clip w of a W point, through curve() as the vertex shaders put it. */
    ndc(p) {
      const d = [p[0] - cam.eye[0], p[1] - cam.eye[1], p[2] - cam.eye[2]];
      d[1] -= (d[0] * d[0] + d[2] * d[2]) / (2 * EARTH_R);
      // proj[8] = -cx, proj[9] = -cy (column 2): clip.xy = v.xy / tan + c * w; the boresight is at NDC (cx, cy).
      const vx = dot(d, right), vy = dot(d, up), vz = dot(d, back), w = -vz;
      return { x: vx / (tanX * w) + cx, y: vy / (tanY * w) + cy, w };
    },
    css(q) { return { x: (q.x + 1) / 2 * cssW, y: (1 - q.y) / 2 * cssH }; },
  };
}

/** A body point (page axes: x forward, y right, z down, metres from the CG) in W, through the last frame's pose. */
const bodyToWorld = (fs) => (b) => {
  const B = fs.bodyToW, P = fs.posW, h = [b[0], -b[2], b[1]];   // aircraft/c172/lines.js fromPage
  return [P[0] + B[0] * h[0] + B[1] * h[1] + B[2] * h[2], P[1] + B[3] * h[0] + B[4] * h[1] + B[5] * h[2], P[2] + B[6] * h[0] + B[7] * h[1] + B[8] * h[2]];
};

/** layers/aircraft.js inspect's cockpit fields, from the hero's last frame (the same c172-geometry.js lines). */
function cockpitGeometry(v, canvas, threshold) {
  const pr = projector(v.cam, canvas), world = bodyToWorld(v.fs);
  const ndcY = (p) => pr.ndc(p).y, ndcX = (p) => { const q = pr.ndc(p); return q.w > 0.05 ? q.x : null; };
  const eb = EYE_STATION.bl;
  const sillY = Math.max(ndcY(world(stationAt(0, eb, topWL(0, eb)))), ndcY(world(stationAt(screenBaseFS(eb) + 0.5, eb, glareWL(screenBaseFS(eb) + 0.5, eb)))));
  const edge = [-19, -13, -6.5, 0, 6.5, 13, 19].map((b) => {
    let best = null, ny = -Infinity;
    const consider = (station, waterline) => {
      if (waterline === null) return;
      const p = world(stationAt(station, b, waterline)), x = ndcX(p);
      if (x === null) return;
      const yk = ndcY(p);
      if (yk > ny) { ny = yk; best = { x, y: yk }; }
    };
    const base = screenBaseFS(b);
    consider(GLARE.lipFS, glareWL(GLARE.lipFS, b)); consider(base + 0.5, glareWL(base + 0.5, b));
    for (let station = Math.min(base, 7); station >= -36; station -= 6) consider(station, topWL(station, b));
    return best;
  }).filter(Boolean);
  const box = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
  for (let k = 0; k < 8; k++) {
    const p = world(stationAt(COMPASS.fs + (k & 1 ? 1 : -1) * COMPASS.half[0], COMPASS.bl + (k & 2 ? 1 : -1) * COMPASS.half[1], COMPASS.wl + (k & 4 ? 1 : -1) * COMPASS.half[2]));
    const x = ndcX(p); if (x === null) continue;
    const y = ndcY(p);
    box.x0 = Math.min(box.x0, x); box.x1 = Math.max(box.x1, x); box.y0 = Math.min(box.y0, y); box.y1 = Math.max(box.y1, y);
  }
  return { sillY, thresholdY: ndcY(threshold), worldFraction: Math.min(1, Math.max(0, (1 - sillY) / 2)), edge, compass: Number.isFinite(box.x0) ? box : null };
}

/**
 * The gates' inspect ids on top of the page-side renderer `api` (renderer.js pageSide). ctx: { canvas, view() (the last
 * frame's { cam, fs, mode }), toHero (scene frame -> W), SKIP, vehicle() (the type the page last drew, "c172" | "sr71") }.
 */
export function withGateHooks(api, ctx) {
  const base = api.inspect;
  const counts = () => globalThis.__gpucount ?? null;
  const airportLights = () => {
    for (const m of api.modules ?? []) { const a = m.shared?.parts?.airport; const l = a?.pieces?.find((p) => p.name === "lights"); if (l) return l; }
    return null;
  };
  const threshold = () => ctx.toHero([0, 0, 0]).w;   // the scene frame's origin: the runway 16 threshold
  const inspect = (id) => {
    const v = ctx.view();
    if (id === "aircraft") {
      const type = ctx.vehicle();
      const supported = type === "c172" || (type === "sr71" && api.aircraftType() === type);
      // renderer.js render(): the airframe is drawn whenever there is a flight state and the layer is on, in every view
      // (render.js draws none in the "eye" view); from the seat ("cockpit", and "eye", whose eye is the same) the sill
      // and the world's share are measured.
      const drawn = !!v?.fs && !ctx.SKIP.has("aircraft");
      const f = counts()?.frame;
      const drawCalls = f ? Object.entries(f.byPipeline).filter(([k]) => /^aircraft/.test(k)).reduce((n, [, x]) => n + x, 0) : null;
      const out = { aircraft: type, supported, drawn, view: v?.mode ?? null, triangles: supported ? api.model?.triangles ?? 0 : 0, vertices: supported ? api.model?.vertices ?? 0 : 0, drawCalls,
        inView: drawn && supported ? api.aircraftDrawn?.() ?? null : null,   // the tier drawn at this distance: { tier, parts, triangles }
        sillY: null, thresholdY: null, worldFraction: 1, edge: null, compass: null, cockpit: null };
      if (drawn && (v.mode === "cockpit" || v.mode === "eye")) Object.assign(out, cockpitGeometry(v, ctx.canvas, threshold()));
      return out;
    }
    if (id === "lights") {
      const l = airportLights(), seen = l?.inspect?.() ?? null, pr = v ? projector(v.cam, ctx.canvas) : null;
      const units = !seen || !pr ? [] : seen.units.map((u) => {
        const q = pr.ndc(u.pos), on = q.w > 0 && Math.abs(q.x) <= 1 && Math.abs(q.y) <= 1, css = pr.css(q);
        return { end: u.end, index: u.index, colour: papiColour(u.whiteness), whiteness: u.whiteness, cd: u.cd,
          distance: Math.hypot(v.cam.eye[0] - u.pos[0], v.cam.eye[1] - u.pos[1], v.cam.eye[2] - u.pos[2]), x: on ? css.x : null, y: on ? css.y : null };
      });
      const byEnd = {};
      for (const u of units) (byEnd[u.end] ??= []).push(u.colour);
      return { papi: byEnd, papiUnits: units, housings: units.length, lights: seen?.lights ?? 0, steps: seen?.steps ?? null, source: l ? "world/airport-lights.js" : "none (no world/airport part)" };
    }
    if (id === "pipeline") {
      const s = api.size?.() ?? {};
      return { ...base(id), hero: true, renderer: "hero (WebGPU)", tiers: api.tiers?.() ?? ["high"], format: "rgba16float", gbuffer: ["rgba8unorm-srgb", "rgba16float", "rgba8unorm", "rg16float"], depth: "depth32float",
        samples: 0, antialias: "TAA", out: s.out, scene: s.render, scale: s.scale, exposure: api.S?.exposure, light: api.light?.()?.source,
        limits: { sampledTextures: api.gpu?.device?.limits?.maxSampledTexturesPerShaderStage ?? null } };
    }
    if (id === "shadows") {
      const light = api.light?.()?.source ?? null;
      return { light, cascades: 4, size: 2048, aircraftLayer: true, splits: v?.mode === "cockpit" ? [14, 220, 1800, 9000] : [70, 520, 2300, 9000], drawCalls: counts() ? Object.entries(counts().frame.byPipeline).filter(([k]) => /shadow/.test(k)).reduce((n, [, x]) => n + x, 0) : null };
    }
    if (id === "counts") { const c = counts(); return c ? { ...c.frame, memory: c.memory() } : null; }
    return base(id);
  };
  // Each frame drawn starts the counters' frame (sim.count() does the same around its own), so inspect reads the last frame.
  const framed = (f) => (...a) => { counts()?.beginFrame(); return f(...a); };
  const draw = framed((...a) => api.draw(...a)), pump = framed((...a) => api.pump(...a));
  return new Proxy(api, { get(t, name) { return name === "inspect" ? inspect : name === "draw" ? draw : name === "pump" ? pump : t[name]; } });
}
