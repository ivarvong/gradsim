// The aircraft lab: the generated aircraft (c172/build.js) on a neutral stage, to inspect geometry, parameterisation,
// skin charts, occlusion and every moving part without the hero renderer, the world or the sim.
//
//   lab.html?acd=0.5        tessellation (build.js detail; 1 = ultra)        &aconly=<regex>   only these generator modules
//           &view=material|normals|ao|charts|zebra|uv|parts|density          &wire=1           wireframe overlay
//           &shot=<name>    a named camera (SHOTS below; keys 1..9)          &explode=0..1     exploded view
//           &hide=<regex>   parts hidden at start                            &two=1            draw back faces too
//           &lines=1        chart lines over the material view               &s.<path>=<n>     an animation input (e.g. s.flapL=0.52)
//
// Mouse: drag orbit, shift-drag pan, wheel dolly, alt-drag the key light, click a part to select it, double-click to
// put the orbit's pivot on the surface under the cursor. Keys: 1..9 views of the aircraft, M N A C Z U P D the display
// modes, W wireframe, X exploded, F frame all, H hide the selected part, S solo it, Esc clear.
// window.lab is the scripting face (used by the capture script): ready, setView, setShot, set, explode, errors, stats.
import { build } from "./c172/build.js";
import { GEAR, EYE_B } from "./c172/lines.js";
import { WGSL, VIEWS, LINE, MAX_MATERIALS, MAX_CHARTS } from "./lab-shaders.js";
import { bakeOcclusion } from "./gpu-ao.js";

const Q = new URLSearchParams(location.search);
const $ = (id) => document.getElementById(id);
const el = (tag, attrs = {}, ...kids) => { const e = document.createElement(tag); for (const [k, v] of Object.entries(attrs)) { if (k === "class") e.className = v; else if (k.startsWith("on")) e.addEventListener(k.slice(2), v); else if (k === "text") e.textContent = v; else e.setAttribute(k, v); } for (const c of kids) e.append(c); return e; };
const status = (s) => { $("status").textContent = s; };
const errors = [];
const fail = (s) => { errors.push(String(s)); const e = $("errors"); e.style.display = "block"; e.textContent = errors.slice(-6).join("\n\n"); console.error(s); };

/** Named cameras in frame B (bake/preview.mjs SHOTS): eye, the point looked at, vertical field of view (degrees). */
export const SHOTS = {
  nose34: { eye: [7.0, 1.2, 5.0], at: [0.6, 0.1, 0], fov: 32 },
  tail34: { eye: [-9.0, 2.2, 5.0], at: [-1.6, 0.2, 0], fov: 32 },
  side: { eye: [-0.6, 0.3, 14], at: [-0.9, 0.1, 0], fov: 34 },
  top: { eye: [-0.8, 16, 0.01], at: [-0.8, 0, 0], fov: 40 },
  front: { eye: [13, 0.4, 0], at: [0, 0.2, 0], fov: 46 },
  wingroot: { eye: [2.2, 1.9, 3.2], at: [0.3, 0.75, 0.9], fov: 34 },
  gear: { eye: [2.4, -0.7, 2.6], at: [0.3, -0.85, 0.4], fov: 36 },
  cockpit: { eye: [...EYE_B], at: [1.0, 0.33, -0.2], fov: 75 },
  panel: { eye: [0.05, 0.38, -0.20], at: [0.75, 0.12, -0.10], fov: 50 },
  below: { eye: [3.5, -3.5, 4.5], at: [-0.5, 0, 0], fov: 50 },
  cowl: { eye: [3.6, 0.5, 1.5], at: [1.55, -0.05, 0], fov: 30 },
  flap: { eye: [-3.2, 1.9, 3.4], at: [-0.7, 0.7, 2.0], fov: 30 },
  tail: { eye: [-7.6, 1.6, 2.6], at: [-5.1, 0.6, 0], fov: 32 },
  cabinback: { eye: [0.55, 0.45, 0.0], at: [-1.0, 0.1, 0], fov: 80 },
};
const SHOT_KEYS = ["nose34", "tail34", "side", "top", "front", "wingroot", "gear", "cockpit", "panel"];
// ?model=sr71: another generated aircraft on this stage. Its entry (sr71/lab-entry.js) supplies build(), its cameras,
// its ground height and the lab's WGSL with its own surface shading; everything else here is shared.
const ALT = Q.get("model") === "sr71" ? await import("./sr71/lab-entry.js") : null;
if (ALT) { for (const k of Object.keys(SHOTS)) delete SHOTS[k]; Object.assign(SHOTS, ALT.SHOTS); SHOT_KEYS.splice(0, SHOT_KEYS.length, ...Object.keys(ALT.SHOTS).slice(0, 9)); document.title = ALT.title ?? document.title; }

// ---- small maths (column-major 4x4) ------------------------------------------------------------------------------------
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]], add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]], mul = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2], cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const mul4 = (a, b) => { const o = new Float32Array(16); for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) o[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3]; return o; };
const lookAt = (eye, f, up) => { const r = unit(cross(f, up)), u = cross(r, f); return new Float32Array([r[0], u[0], -f[0], 0, r[1], u[1], -f[1], 0, r[2], u[2], -f[2], 0, -dot(r, eye), -dot(u, eye), dot(f, eye), 1]); };
/** Reversed-Z, infinite far: depth = near / distance along the view axis. */
const perspective = (fovY, aspect, near) => { const f = 1 / Math.tan(fovY / 2); return new Float32Array([f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, 0, -1, 0, 0, near, 0]); };
const ortho = (r, n, f) => new Float32Array([1 / r, 0, 0, 0, 0, 1 / r, 0, 0, 0, 0, -1 / (f - n), 0, 0, 0, -n / (f - n), 1]);
const IDENT = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);

// ---- animation inputs discovered from the parts -----------------------------------------------------------------------
function discoverInputs(parts) {
  const found = new Map();
  for (const p of parts) for (const st of p.anim ? (Array.isArray(p.anim) ? p.anim : [p.anim]) : []) {
    if (!st.input) continue;
    const f = found.get(st.input) ?? { path: st.input, hinge: false, slide: false, map: null, parts: [] };
    if (st.hinge) f.hinge = true; if (st.slide) f.slide = true;
    if (st.map) { const lo = st.map[0][0], hi = st.map[st.map.length - 1][0]; f.map = f.map ? [Math.min(f.map[0], lo), Math.max(f.map[1], hi)] : [lo, hi]; }
    f.parts.push(p.name); found.set(st.input, f);
  }
  const D = Math.PI / 180;
  return [...found.values()].sort((a, b) => a.path.localeCompare(b.path)).map((f) => {
    const n = f.path; let lo, hi, unit_ = "", k = 1, v0 = 0;
    if (f.map) { [lo, hi] = f.map; v0 = Math.min(hi, Math.max(lo, 0)); }
    else if (/controls\.(pitch|roll|yaw|trim)$/.test(n)) { lo = -1; hi = 1; }
    else if (/controls\.fuel$/.test(n)) { lo = 0; hi = 3; }
    else if (/^controls\./.test(n)) { lo = 0; hi = 1; }
    else if (/prop|wheel/i.test(n)) { lo = 0; hi = 360; unit_ = "deg"; k = D; }
    else if (/flap/i.test(n)) { lo = 0; hi = 30; unit_ = "deg"; k = D; }
    else if (/door/i.test(n)) { lo = 0; hi = 80; unit_ = "deg"; k = D; }
    else if (/gearCompression|oleo|compress/i.test(n)) { lo = 0; hi = 0.15; unit_ = "m"; }
    else if (/^instruments\./.test(n)) { lo = 0; hi = 200; }
    else if (f.hinge) { lo = -30; hi = 30; unit_ = "deg"; k = D; }
    else { lo = -0.1; hi = 0.1; unit_ = "m"; }
    return { ...f, lo, hi, unit: unit_, k, value: v0 };
  });
}
function setPath(obj, path, v) { const ks = path.split("."); let o = obj; for (let i = 0; i + 1 < ks.length; i++) o = (o[ks[i]] ??= {}); o[ks[ks.length - 1]] = v; }

async function boot() {
  if (!navigator.gpu) { status("WebGPU is not available in this browser."); fail("WebGPU is not available in this browser (Chrome 113+, Safari 26+, Firefox 141+)."); return; }
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: "high-performance" });
  if (!adapter) { fail("No WebGPU adapter."); return; }
  const device = await adapter.requestDevice({ requiredLimits: { maxBufferSize: Math.min(1 << 30, adapter.limits.maxBufferSize) } });
  device.addEventListener("uncapturederror", (e) => fail("GPU: " + e.error.message));
  const canvas = $("c"), ctx = canvas.getContext("webgpu"), format = navigator.gpu.getPreferredCanvasFormat();
  ctx.configure({ device, format, alphaMode: "opaque" });

  // ---- build ----
  const detail = Number(Q.get("acd") ?? 0.5), only = Q.get("aconly");
  status(`building the aircraft at detail ${detail}...`);
  await new Promise((r) => setTimeout(r, 30));
  const t0 = performance.now();
  let model;
  try { model = (ALT?.build ?? build)({ detail, only }); } catch (e) { fail("build failed: " + (e?.stack ?? e)); status("build failed"); return; }
  const buildMs = performance.now() - t0;
  // The baked occlusion, if one is published for this tessellation and is this geometry's (aircraft/index.js's rule).
  let aoNote = "no bake";
  if (!only && !ALT) try {
    const r = await fetch(new URL(`./data/c172p-ao-d${detail}.bin`, import.meta.url));
    if (r.ok) {
      const buf = await r.arrayBuffer(), n = new DataView(buf).getUint32(0, true), meta = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 4, n))), bytes = new Uint8Array(buf, 4 + n);
      if (meta.parts.length === model.parts.length && meta.parts.every((q, k) => q.name === model.parts[k].name && q.count === model.parts[k].positions.length / 3)) {
        let o = 0; for (const p of model.parts) { const c = p.positions.length / 3; for (let k = 0; k < c; k++) p.ids[k * 4 + 1] = bytes[o + k]; o += c; }
        aoNote = "baked";
      } else aoNote = "bake is stale";
    }
  } catch { /* none published */ }

  const shader = async (label, code) => {
    const m = device.createShaderModule({ label, code }), info = await m.getCompilationInfo();
    for (const msg of info.messages) if (msg.type === "error") fail(`WGSL ${label}:${msg.lineNum}:${msg.linePos} ${msg.message}\n   ${(code.split("\n")[msg.lineNum - 1] ?? "").trim()}`);
    return m;
  };
  const LW = ALT?.WGSL ?? WGSL, scene = await shader("labScene", LW.labScene), stage = await shader("labStage", LW.labStage);

  // ---- layouts and pipelines ----
  const VF = GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, FR = GPUShaderStage.FRAGMENT;
  const bgl0 = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: VF, buffer: {} }, { binding: 1, visibility: FR, texture: { sampleType: "depth" } }, { binding: 2, visibility: FR, sampler: { type: "comparison" } }] });
  const bgl0s = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: VF, buffer: {} }] });
  const bglP = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: VF, buffer: { hasDynamicOffset: true, minBindingSize: 96 } }] });
  const bglT = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: FR, buffer: {} }, { binding: 1, visibility: FR, buffer: {} }, { binding: 2, visibility: FR, buffer: { type: "read-only-storage" } }, { binding: 3, visibility: FR, buffer: { type: "read-only-storage" } }, { binding: 4, visibility: FR, texture: {} }, { binding: 5, visibility: FR, sampler: {} }] });
  const layout = device.createPipelineLayout({ bindGroupLayouts: [bgl0, bglP, bglT] });
  const VERT = 48, SAMPLES = 4;
  const buffers = [{ arrayStride: VERT, attributes: [{ shaderLocation: 0, offset: 0, format: "float32x3" }, { shaderLocation: 1, offset: 12, format: "float32x3" }, { shaderLocation: 2, offset: 24, format: "float32x4" }, { shaderLocation: 3, offset: 40, format: "uint8x4" }, { shaderLocation: 4, offset: 44, format: "float32" }] }];
  const posOnly = [{ arrayStride: VERT, attributes: [{ shaderLocation: 0, offset: 0, format: "float32x3" }] }];
  const depthMain = (write) => ({ format: "depth32float", depthWriteEnabled: write, depthCompare: "greater" });
  const premul = { color: { srcFactor: "one", dstFactor: "one-minus-src-alpha" }, alpha: { srcFactor: "one", dstFactor: "one-minus-src-alpha" } };
  const alpha = { color: { srcFactor: "src-alpha", dstFactor: "one-minus-src-alpha" }, alpha: { srcFactor: "one", dstFactor: "one-minus-src-alpha" } };
  const mkScene = (cull) => device.createRenderPipeline({ label: "lab scene", layout, vertex: { module: scene, entryPoint: "vs", buffers }, fragment: { module: scene, entryPoint: "fs", targets: [{ format }] }, primitive: { topology: "triangle-list", cullMode: cull, frontFace: "ccw" }, depthStencil: depthMain(true), multisample: { count: SAMPLES } });
  const pipes = {
    scene: mkScene("back"), sceneTwo: mkScene("none"),
    glass: device.createRenderPipeline({ label: "lab glass", layout, vertex: { module: scene, entryPoint: "vs", buffers }, fragment: { module: scene, entryPoint: "fsGlass", targets: [{ format, blend: premul }] }, primitive: { topology: "triangle-list", cullMode: "back", frontFace: "ccw" }, depthStencil: depthMain(false), multisample: { count: SAMPLES } }),
    line: device.createRenderPipeline({ label: "lab wire", layout, vertex: { module: scene, entryPoint: "vsLine", buffers: posOnly }, fragment: { module: scene, entryPoint: "fsLine", targets: [{ format, blend: alpha }] }, primitive: { topology: "line-list" }, depthStencil: depthMain(false), multisample: { count: SAMPLES } }),
    shadow: device.createRenderPipeline({ label: "lab shadow", layout: device.createPipelineLayout({ bindGroupLayouts: [bgl0s, bglP] }), vertex: { module: scene, entryPoint: "vsShadow", buffers: posOnly }, primitive: { topology: "triangle-list", cullMode: "none" }, depthStencil: { format: "depth32float", depthWriteEnabled: true, depthCompare: "less", depthBias: 2, depthBiasSlopeScale: 2 } }),
    pick: device.createRenderPipeline({ label: "lab pick", layout, vertex: { module: scene, entryPoint: "vs", buffers }, fragment: { module: scene, entryPoint: "fsPick", targets: [{ format: "rgba32float" }] }, primitive: { topology: "triangle-list", cullMode: "back", frontFace: "ccw" }, depthStencil: depthMain(true) }),
    back: device.createRenderPipeline({ label: "lab back", layout: device.createPipelineLayout({ bindGroupLayouts: [bgl0] }), vertex: { module: stage, entryPoint: "vsBack" }, fragment: { module: stage, entryPoint: "fsBack", targets: [{ format }] }, primitive: { topology: "triangle-list" }, depthStencil: { format: "depth32float", depthWriteEnabled: false, depthCompare: "always" }, multisample: { count: SAMPLES } }),
    ground: device.createRenderPipeline({ label: "lab ground", layout: device.createPipelineLayout({ bindGroupLayouts: [bgl0] }), vertex: { module: stage, entryPoint: "vsGround" }, fragment: { module: stage, entryPoint: "fsGround", targets: [{ format, blend: premul }] }, primitive: { topology: "triangle-list", cullMode: "none" }, depthStencil: depthMain(true), multisample: { count: SAMPLES } }),
  };

  // ---- geometry ----
  const mk = (data, usage) => { const b = device.createBuffer({ size: Math.max(4, Math.ceil(data.byteLength / 4) * 4), usage: usage | GPUBufferUsage.COPY_DST }); device.queue.writeBuffer(b, 0, data.buffer, data.byteOffset, data.byteLength); return b; };
  const hue = (k) => { const h = (k * 0.381966) % 1; return [0, 1 / 3, 2 / 3].map((o) => 0.55 + 0.4 * Math.cos(2 * Math.PI * (h + o))); };
  let totalTris = 0, totalVerts = 0;
  const all = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
  const parts = model.parts.map((p, index) => {
    const n = p.positions.length / 3, I = p.indices, P = p.positions;
    // Mean edge length at each vertex (for the density view).
    const sum = new Float32Array(n), cnt = new Uint16Array(n);
    for (let t = 0; t < I.length; t += 3) for (let e = 0; e < 3; e++) { const a = I[t + e], b = I[t + (e + 1) % 3], l = Math.hypot(P[a * 3] - P[b * 3], P[a * 3 + 1] - P[b * 3 + 1], P[a * 3 + 2] - P[b * 3 + 2]); sum[a] += l; sum[b] += l; if (cnt[a] < 65535) cnt[a]++; if (cnt[b] < 65535) cnt[b]++; }
    const raw = new ArrayBuffer(n * VERT), f = new Float32Array(raw), u = new Uint8Array(raw);
    for (let k = 0; k < n; k++) {
      const o = k * 12;
      f[o] = P[k * 3]; f[o + 1] = P[k * 3 + 1]; f[o + 2] = P[k * 3 + 2];
      f[o + 3] = p.normals[k * 3]; f[o + 4] = p.normals[k * 3 + 1]; f[o + 5] = p.normals[k * 3 + 2];
      f[o + 6] = p.uvs[k * 4]; f[o + 7] = p.uvs[k * 4 + 1]; f[o + 8] = p.uvs[k * 4 + 2]; f[o + 9] = p.uvs[k * 4 + 3];
      u[k * VERT + 40] = p.ids[k * 4]; u[k * VERT + 41] = p.ids[k * 4 + 1]; u[k * VERT + 42] = p.ids[k * 4 + 2]; u[k * VERT + 43] = p.ids[k * 4 + 3];
      f[o + 11] = cnt[k] ? sum[k] / cnt[k] : 0;
    }
    const b = p.bounds, centre = [0, 1, 2].map((k) => (b.min[k] + b.max[k]) / 2);
    for (let k = 0; k < 3; k++) { all.min[k] = Math.min(all.min[k], b.min[k]); all.max[k] = Math.max(all.max[k], b.max[k]); }
    totalTris += I.length / 3; totalVerts += n;
    const mats = new Set(); for (let k = 0; k < n; k++) mats.add(p.ids[k * 4]);
    return { name: p.name, group: p.group ?? "exterior", transparent: !!p.transparent, anim: p.anim, index, tris: I.length / 3, verts: n, centre, bounds: b, color: hue(index + 1), visible: true,
      materials: [...mats].map((k) => model.materials[k]?.name ?? "?"), indices: I, vb: mk(new Uint8Array(raw), GPUBufferUsage.VERTEX | GPUBufferUsage.STORAGE), ib: mk(I, GPUBufferUsage.INDEX), count: I.length, lineIb: null };
  });
  const centreAll = [0, 1, 2].map((k) => (all.min[k] + all.max[k]) / 2);
  // No file bake for this geometry: the GPU bake (gpu-ao.js), as the hero renderer does. &acao=0 skips it.
  if (aoNote !== "baked" && Q.get("acao") !== "0") {
    status("baking occlusion on the GPU...");
    try { const r = await bakeOcclusion(device, parts.map((p) => ({ ...p, opaque: !p.transparent })), { stride: 12, word: 10, directions: Number(Q.get("acaodirs") ?? 160), size: Number(Q.get("acaosize") ?? 3072) }); aoNote = `GPU, ${r.directions} directions, ${r.texelMm.toFixed(1)} mm, ${r.ms.toFixed(0)} ms`; }
    catch (e) { fail("occlusion bake: " + (e?.stack ?? e)); }
  }
  const lineBuffer = (p) => {
    if (p.lineIb) return p.lineIb;
    const I = p.indices, L = new Uint32Array(I.length * 2);
    for (let t = 0, o = 0; t < I.length; t += 3) { L[o++] = I[t]; L[o++] = I[t + 1]; L[o++] = I[t + 1]; L[o++] = I[t + 2]; L[o++] = I[t + 2]; L[o++] = I[t]; }
    p.lineIb = mk(L, GPUBufferUsage.INDEX); return p.lineIb;
  };

  // ---- tables: materials, charts (render.js's packing) ----
  const MU = new Float32Array(MAX_MATERIALS * 8);
  const KIND = { plain: 0, paint: 1, metal: 2, glass: 3, emissive: 4, art: 5, cavity: 6 };
  model.materials.slice(0, MAX_MATERIALS).forEach((m, k) => { const em = Array.isArray(m.emissive) ? Math.max(...m.emissive) : (m.emissive ?? 0); MU.set([...m.baseColor, m.metallic ?? 0, m.roughness ?? 0.5, m.coat ?? 0, KIND[m.kind ?? "plain"] ?? 0, em], k * 8); });
  const lines = [], feats = [], CU = new ArrayBuffer(MAX_CHARTS * 48), cu32 = new Uint32Array(CU), cf32 = new Float32Array(CU);
  model.charts.slice(0, MAX_CHARTS).forEach((c, k) => {
    for (let ax = 0; ax < 2; ax++) {
      const L = [...c.lines[ax]].sort((a, b) => a.pos - b.pos);
      cu32[k * 12 + ax * 2] = lines.length / 8; cu32[k * 12 + ax * 2 + 1] = L.length;
      for (const l of L) lines.push(l.pos, Math.max(l.lo, -1e9), Math.min(l.hi, 1e9), LINE[l.kind] ?? 0, l.pitch ?? 0, l.off ?? 0, l.side ?? 1, l.strength ?? 1);
    }
    cu32[k * 12 + 4] = feats.length / 8; cu32[k * 12 + 5] = c.features.length;
    for (const f of c.features) feats.push(f.at[0], f.at[1], f.half[0], f.half[1] ?? f.half[0], f.r ?? 0.01, f.kind === "disc" ? 1 : 0, LINE[f.line] ?? 1, f.pitch ?? 0);
    cf32[k * 12 + 8] = c.bays?.depth ?? 0; cf32[k * 12 + 9] = c.bays?.seed ?? k;
  });
  const ubuf = (data) => { const b = device.createBuffer({ size: data.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }); device.queue.writeBuffer(b, 0, data); return b; };
  const sbuf = (arr) => { const d = new Float32Array(arr.length ? arr : new Array(8).fill(0)); const b = device.createBuffer({ size: d.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST }); device.queue.writeBuffer(b, 0, d); return b; };
  // The cockpit's artwork (the panel generator publishes meta.art; render.js's canvasTex: mips drawn down in 2D).
  function artTexture() {
    let canvas = null; try { canvas = model.meta.art?.()?.canvas ?? null; } catch (e) { fail("art: " + e); }
    const w = canvas?.width ?? 4, h = canvas?.height ?? 4, mips = canvas ? 1 + Math.floor(Math.log2(Math.max(w, h))) : 1;
    const t = device.createTexture({ size: [w, h], format: "rgba8unorm-srgb", mipLevelCount: mips, usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT });
    if (!canvas) return t;
    device.queue.copyExternalImageToTexture({ source: canvas }, { texture: t }, [w, h]);
    let cw = w, ch = h, src = canvas;
    for (let l = 1; l < mips; l++) { cw = Math.max(1, cw >> 1); ch = Math.max(1, ch >> 1); const c2 = new OffscreenCanvas(cw, ch), x = c2.getContext("2d"); x.imageSmoothingQuality = "high"; x.drawImage(src, 0, 0, cw, ch); device.queue.copyExternalImageToTexture({ source: c2 }, { texture: t, mipLevel: l }, [cw, ch]); src = c2; }
    return t;
  }
  const gT = device.createBindGroup({ layout: bglT, entries: [{ binding: 0, resource: { buffer: ubuf(MU) } }, { binding: 1, resource: { buffer: ubuf(new Uint8Array(CU)) } }, { binding: 2, resource: { buffer: sbuf(lines) } }, { binding: 3, resource: { buffer: sbuf(feats) } }, { binding: 4, resource: artTexture().createView() }, { binding: 5, resource: device.createSampler({ minFilter: "linear", magFilter: "linear", mipmapFilter: "linear", maxAnisotropy: 8 }) }] });

  const FU = new Float32Array(52);
  const fbuf = device.createBuffer({ size: FU.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const SHADOW = 2048;
  const shadowT = device.createTexture({ size: [SHADOW, SHADOW], format: "depth32float", usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING });
  const shadowView = shadowT.createView();
  const g0 = device.createBindGroup({ layout: bgl0, entries: [{ binding: 0, resource: { buffer: fbuf } }, { binding: 1, resource: shadowView }, { binding: 2, resource: device.createSampler({ compare: "less", minFilter: "linear", magFilter: "linear" }) }] });
  const g0s = device.createBindGroup({ layout: bgl0s, entries: [{ binding: 0, resource: { buffer: fbuf } }] });
  const PART_BYTES = 256, PU = new Float32Array(Math.max(1, parts.length) * PART_BYTES / 4);
  const pbuf = device.createBuffer({ size: PU.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const gP = device.createBindGroup({ layout: bglP, entries: [{ binding: 0, resource: { buffer: pbuf, size: 96 } }] });

  // ---- state ----
  const S = {
    view: Math.max(0, VIEWS.indexOf(Q.get("view") ?? "material")), wire: Q.get("wire") === "1", two: Q.get("two") === "1", lines: Q.get("lines") === "1", shadow: true,
    explode: Number(Q.get("explode") ?? 0), selected: -1, playing: false, exposure: 1,
    pivot: [-0.6, -0.1, 0], yaw: 0.66, pitch: 0.14, dist: 15, fov: 32 * Math.PI / 180,
    lightAz: 0.9, lightEl: 0.85,
  };
  const inputs = discoverInputs(model.parts), animState = {};
  for (const i of inputs) { const q = Q.get("s." + i.path); if (q !== null) i.value = Number(q) / (i.k === 1 ? 1 : 1) ; setPath(animState, i.path, i.value * i.k); }
  if (Q.get("hide")) { const re = new RegExp(Q.get("hide")); for (const p of parts) if (re.test(p.name)) p.visible = false; }
  let poseDirty = true, pose = {};
  const setShot = (name) => {
    const s = SHOTS[name]; if (!s) return;
    const d = sub(s.eye, s.at), l = Math.hypot(...d);
    S.pivot = [...s.at]; S.dist = l; S.yaw = Math.atan2(d[2], d[0]); S.pitch = Math.asin(Math.max(-1, Math.min(1, d[1] / l))); S.fov = s.fov * Math.PI / 180;
  };
  const frameAll = () => { S.pivot = [...centreAll]; S.dist = 1.25 * Math.hypot(...sub(all.max, all.min)) / 2 / Math.tan(S.fov / 2); };
  setShot(Q.get("shot") ?? "nose34");
  const camera = () => {
    const cp = Math.cos(S.pitch), off = [Math.cos(S.yaw) * cp, Math.sin(S.pitch), Math.sin(S.yaw) * cp];
    const eye = add(S.pivot, mul(off, S.dist)), f = unit(mul(off, -1));
    const up = Math.abs(f[1]) > 0.9995 ? [-Math.cos(S.yaw), 0, -Math.sin(S.yaw)] : [0, 1, 0];
    const right = unit(cross(f, up)), u = cross(right, f);
    return { eye, f, right, up: u };
  };

  // ---- targets ----
  let T = null;
  const resize = () => {
    const dpr = Math.min(window.devicePixelRatio || 1, 2), w = Math.max(16, Math.round(canvas.clientWidth * dpr)), h = Math.max(16, Math.round(canvas.clientHeight * dpr));
    if (T && T.w === w && T.h === h) return;
    canvas.width = w; canvas.height = h;
    for (const t of T?.tex ?? []) t.destroy();
    const color = device.createTexture({ size: [w, h], format, sampleCount: SAMPLES, usage: GPUTextureUsage.RENDER_ATTACHMENT });
    const depth = device.createTexture({ size: [w, h], format: "depth32float", sampleCount: SAMPLES, usage: GPUTextureUsage.RENDER_ATTACHMENT });
    const pick = device.createTexture({ size: [w, h], format: "rgba32float", usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });
    const pickDepth = device.createTexture({ size: [w, h], format: "depth32float", usage: GPUTextureUsage.RENDER_ATTACHMENT });
    T = { w, h, tex: [color, depth, pick, pickDepth], colorView: color.createView(), depthView: depth.createView(), pick, pickView: pick.createView(), pickDepthView: pickDepth.createView() };
  };

  const NEAR = 0.03;
  let lastCam = null;
  function writeUniforms() {
    const cam = camera(), vp = mul4(perspective(S.fov, T.w / T.h, NEAR), lookAt(cam.eye, cam.f, cam.up));
    lastCam = cam;
    const L = unit([Math.cos(S.lightAz) * Math.cos(S.lightEl), Math.sin(S.lightEl), Math.sin(S.lightAz) * Math.cos(S.lightEl)]);
    const R = Math.max(8, Math.hypot(...sub(all.max, all.min)) * 0.5 * (1 + S.explode * 1.2) + 1);
    const lf = mul(L, -1), lightVP = mul4(ortho(R, 1, 2 * R + 60), lookAt(add(centreAll, mul(L, R + 30)), lf, Math.abs(L[1]) > 0.99 ? [1, 0, 0] : [0, 1, 0]));
    FU.set(vp, 0); FU.set(lightVP, 16); FU.set([...cam.eye, NEAR], 32); FU.set([...L, 3.0], 36);
    FU.set([S.view, S.wire ? 1 : 0, performance.now() / 1000, S.selected], 40); FU.set([ALT?.groundY ?? GEAR.groundY, S.exposure, S.shadow ? 1 : 0, S.lines ? 1 : 0], 44); FU.set([T.w, T.h, 1 / T.w, 1 / T.h], 48);
    device.queue.writeBuffer(fbuf, 0, FU);
    if (poseDirty) { try { pose = model.pose(animState); } catch (e) { fail("pose: " + e); pose = {}; } poseDirty = false; }
    parts.forEach((p, k) => {
      let m = pose[p.name] ?? IDENT;
      if (S.explode > 0) { const d = sub(p.centre, centreAll), t = new Float32Array(IDENT); t[12] = d[0] * S.explode * 1.4; t[13] = d[1] * S.explode * 1.4; t[14] = d[2] * S.explode * 1.4; m = mul4(t, m); }
      PU.set(m, k * 64); PU.set([...p.color, k === S.selected ? 1 : 0], k * 64 + 16); PU.set([k, p.transparent ? 1 : 0, p.group === "interior" ? 1 : 0, 0], k * 64 + 20);
    });
    device.queue.writeBuffer(pbuf, 0, PU);
  }
  const drawParts = (pass, filter, lines = false) => {
    parts.forEach((p, k) => {
      if (!p.visible || !filter(p)) return;
      pass.setBindGroup(1, gP, [k * PART_BYTES]); pass.setVertexBuffer(0, p.vb);
      if (lines) { pass.setIndexBuffer(lineBuffer(p), "uint32"); pass.drawIndexed(p.count * 2); } else { pass.setIndexBuffer(p.ib, "uint32"); pass.drawIndexed(p.count); }
    });
  };
  function render() {
    resize(); writeUniforms();
    const enc = device.createCommandEncoder();
    {
      const pass = enc.beginRenderPass({ colorAttachments: [], depthStencilAttachment: { view: shadowView, depthLoadOp: "clear", depthStoreOp: "store", depthClearValue: 1 } });
      if (S.shadow) { pass.setPipeline(pipes.shadow); pass.setBindGroup(0, g0s); drawParts(pass, (p) => !p.transparent); }
      pass.end();
    }
    {
      const pass = enc.beginRenderPass({ colorAttachments: [{ view: T.colorView, resolveTarget: ctx.getCurrentTexture().createView(), loadOp: "clear", storeOp: "discard", clearValue: [0.4, 0.4, 0.4, 1] }], depthStencilAttachment: { view: T.depthView, depthLoadOp: "clear", depthStoreOp: "discard", depthClearValue: 0 } });
      pass.setBindGroup(0, g0);
      pass.setPipeline(pipes.back); pass.draw(3);
      pass.setPipeline(S.two ? pipes.sceneTwo : pipes.scene); pass.setBindGroup(2, gT);
      drawParts(pass, (p) => !p.transparent);
      pass.setPipeline(pipes.ground); pass.draw(6);
      pass.setPipeline(pipes.glass); pass.setBindGroup(2, gT);
      drawParts(pass, (p) => p.transparent);
      if (S.wire) { pass.setPipeline(pipes.line); drawParts(pass, () => true, true); }
      pass.end();
    }
    device.queue.submit([enc.finish()]);
  }
  /** What is under a pixel (canvas pixels): { part, material, distance, chart, point } or null. */
  async function pick(px, py) {
    resize(); writeUniforms();
    const enc = device.createCommandEncoder();
    const pass = enc.beginRenderPass({ colorAttachments: [{ view: T.pickView, loadOp: "clear", storeOp: "store", clearValue: [0, 0, 0, 0] }], depthStencilAttachment: { view: T.pickDepthView, depthLoadOp: "clear", depthStoreOp: "discard", depthClearValue: 0 } });
    pass.setPipeline(pipes.pick); pass.setBindGroup(0, g0); pass.setBindGroup(2, gT);
    drawParts(pass, () => true);
    pass.end();
    const x = Math.max(0, Math.min(T.w - 1, Math.round(px))), y = Math.max(0, Math.min(T.h - 1, Math.round(py)));
    const rb = device.createBuffer({ size: 256, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    enc.copyTextureToBuffer({ texture: T.pick, origin: [x, y] }, { buffer: rb, bytesPerRow: 256 }, [1, 1]);
    device.queue.submit([enc.finish()]);
    await rb.mapAsync(GPUMapMode.READ);
    const v = new Float32Array(rb.getMappedRange().slice(0, 16)); rb.unmap(); rb.destroy();
    if (v[0] < 0.5) return null;
    const cam = lastCam, th = Math.tan(S.fov / 2), nx = (x + 0.5) / T.w * 2 - 1, ny = 1 - (y + 0.5) / T.h * 2;
    const dir = unit(add(cam.f, add(mul(cam.right, nx * th * T.w / T.h), mul(cam.up, ny * th))));
    return { part: Math.round(v[0]) - 1, material: Math.round(v[1]), distance: v[2], chart: Math.round(v[3]), point: add(cam.eye, mul(dir, v[2])) };
  }

  // ---- interface ----
  const refreshers = [];
  const refresh = () => { for (const f of refreshers) f(); };
  const bar = $("views");
  VIEWS.forEach((name, k) => { const b = el("button", { text: name, title: `key ${"MNACZUPD"[k]}`, onclick: () => { S.view = k; refresh(); } }); bar.append(b); refreshers.push(() => b.classList.toggle("on", S.view === k)); });
  const toggle = (label, key, title) => { const b = el("button", { text: label, title, onclick: () => { S[key] = !S[key]; refresh(); } }); refreshers.push(() => b.classList.toggle("on", !!S[key])); return b; };
  $("toggles").append(toggle("wireframe", "wire", "key W"), toggle("chart lines", "lines", "the charts' seams and fasteners over the material view"), toggle("two-sided", "two", "draw back faces too"), toggle("shadow", "shadow", "the key light's shadow map"),
    el("button", { text: "frame", title: "key F", onclick: frameAll }),
    el("button", { text: detail >= 1 ? "detail 0.5" : "full detail", title: "rebuild at another tessellation (reloads)", onclick: () => { const q = new URLSearchParams(location.search); q.set("acd", detail >= 1 ? "0.5" : "1"); location.search = q.toString(); } }));
  const shots = $("shots");
  for (const name of Object.keys(SHOTS)) { const k = SHOT_KEYS.indexOf(name); shots.append(el("button", { text: (k >= 0 ? `${k + 1} ` : "") + name, onclick: () => setShot(name) })); }
  const ex = $("explode"); ex.value = S.explode; ex.addEventListener("input", () => { S.explode = Number(ex.value); });
  refreshers.push(() => { ex.value = S.explode; });

  // Parts.
  const list = $("parts"), rows = [];
  const groupBtn = (label, test) => el("button", { text: label, onclick: () => { const on = !parts.filter(test).every((p) => p.visible); for (const p of parts) if (test(p)) p.visible = on; refresh(); } });
  $("groups").append(groupBtn("exterior", (p) => p.group !== "interior" && !p.transparent), groupBtn("interior", (p) => p.group === "interior" && !p.transparent), groupBtn("transparent", (p) => p.transparent), el("button", { text: "all", onclick: () => { for (const p of parts) p.visible = true; refresh(); } }));
  const select = (k) => { S.selected = k; refresh(); if (k >= 0) rows[k].scrollIntoView({ block: "nearest" }); };
  const solo = (k) => { const only_ = parts.every((p, j) => p.visible === (j === k)); for (const [j, p] of parts.entries()) p.visible = only_ ? true : j === k; refresh(); };
  [...parts].sort((a, b) => a.name.localeCompare(b.name)).forEach((p) => {
    const cb = el("input", { type: "checkbox" }); cb.addEventListener("change", () => { p.visible = cb.checked; });
    const sw = el("span", { class: "sw" }); sw.style.background = `rgb(${p.color.map((c) => Math.round(255 * Math.pow(Math.max(0, c), 1 / 2.2))).join(",")})`;
    const row = el("div", { class: "row", title: `${p.group}${p.transparent ? ", transparent" : ""}${p.anim ? ", moves" : ""}\nmaterials: ${p.materials.join(", ")}` }, cb, sw,
      el("span", { class: "nm", text: p.name, onclick: () => select(p.index) }), el("span", { class: "n", text: p.tris.toLocaleString() }), el("button", { text: "solo", onclick: () => solo(p.index) }));
    rows[p.index] = row; list.append(row);
    refreshers.push(() => { cb.checked = p.visible; row.classList.toggle("sel", S.selected === p.index); });
  });

  // Animations.
  const an = $("anims");
  const playBtn = el("button", { text: "play all", onclick: () => { S.playing = !S.playing; refresh(); } }); refreshers.push(() => playBtn.classList.toggle("on", S.playing));
  $("animhead").append(playBtn, el("button", { text: "reset", onclick: () => { S.playing = false; for (const i of inputs) setInput(i, i.map ? Math.min(i.hi, Math.max(i.lo, 0)) : 0); refresh(); } }));
  const setInput = (i, v) => { i.value = v; setPath(animState, i.path, v * i.k); poseDirty = true; if (i.slider) { i.slider.value = v; i.out.textContent = `${(+v).toFixed(Math.abs(i.hi - i.lo) > 20 ? 0 : 2)}${i.unit ? " " + i.unit : ""}`; } };
  for (const i of inputs) {
    i.slider = el("input", { type: "range", min: i.lo, max: i.hi, step: (i.hi - i.lo) / 400 }); i.out = el("span", { class: "n" });
    i.slider.addEventListener("input", () => { S.playing = false; setInput(i, Number(i.slider.value)); refresh(); });
    an.append(el("div", { class: "anim", title: "moves: " + i.parts.join(", ") }, el("span", { class: "nm", text: i.path }), i.slider, i.out));
    setInput(i, i.value);
  }
  if (!inputs.length) an.append(el("div", { class: "note", text: "no part of this build has an animation" }));

  // Mouse and keys.
  let drag = null, moved = 0;
  canvas.addEventListener("pointerdown", (e) => { drag = { x: e.clientX, y: e.clientY, mode: e.altKey ? "light" : e.shiftKey || e.button === 1 || e.button === 2 ? "pan" : "orbit" }; moved = 0; canvas.setPointerCapture(e.pointerId); });
  canvas.addEventListener("pointermove", (e) => {
    if (!drag) return;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y; drag.x = e.clientX; drag.y = e.clientY; moved += Math.abs(dx) + Math.abs(dy);
    if (drag.mode === "orbit") { S.yaw += dx * 0.006; S.pitch = Math.max(-1.55, Math.min(1.55, S.pitch + dy * 0.006)); }
    else if (drag.mode === "light") { S.lightAz += dx * 0.008; S.lightEl = Math.max(0.05, Math.min(1.5, S.lightEl - dy * 0.008)); }
    else { const cam = camera(), k = 2 * S.dist * Math.tan(S.fov / 2) / canvas.clientHeight; S.pivot = add(S.pivot, add(mul(cam.right, -dx * k), mul(cam.up, dy * k))); }
  });
  const toPx = (e) => { const r = canvas.getBoundingClientRect(); return [(e.clientX - r.left) / r.width * canvas.width, (e.clientY - r.top) / r.height * canvas.height]; };
  const describe = (h) => { const p = parts[h.part], m = model.materials[h.material]; $("info").textContent = `${p.name}: ${p.tris.toLocaleString()} triangles, ${p.verts.toLocaleString()} vertices, ${p.group}${p.transparent ? ", transparent" : ""}${p.anim ? ", moves" : ""}  |  material here: ${m?.name ?? h.material}${m ? ` (${m.kind ?? "plain"}, rough ${m.roughness}, metal ${m.metallic ?? 0}${m.coat ? ", coat " + m.coat : ""}${m.grain ? ", " + m.grain : ""})` : ""}${h.chart ? `  |  chart: ${model.charts[h.chart]?.name ?? h.chart}` : ""}  |  at B [${h.point.map((v) => v.toFixed(3)).join(", ")}] m`; };
  canvas.addEventListener("pointerup", async (e) => {
    const was = drag; drag = null;
    if (!was || moved > 4) return;
    const h = await pick(...toPx(e));
    if (h) { select(h.part); describe(h); } else { select(-1); $("info").textContent = ""; }
  });
  canvas.addEventListener("dblclick", async (e) => { const h = await pick(...toPx(e)); if (!h) return; const cam = camera(); S.pivot = h.point; S.dist = Math.max(0.05, Math.hypot(...sub(cam.eye, h.point))); const d = sub(cam.eye, h.point), l = Math.hypot(...d); S.yaw = Math.atan2(d[2], d[0]); S.pitch = Math.asin(d[1] / l); });
  canvas.addEventListener("wheel", (e) => { e.preventDefault(); if (e.shiftKey) S.fov = Math.max(0.1, Math.min(1.7, S.fov * Math.exp(e.deltaY * 0.001))); else S.dist = Math.max(0.02, Math.min(400, S.dist * Math.exp(e.deltaY * 0.0012))); }, { passive: false });
  canvas.addEventListener("contextmenu", (e) => e.preventDefault());
  window.addEventListener("keydown", (e) => {
    if (e.target instanceof HTMLInputElement || e.metaKey || e.ctrlKey) return;
    const k = e.key.toLowerCase(), vi = "mnaczupd".indexOf(k);
    if (/^[1-9]$/.test(k)) setShot(SHOT_KEYS[Number(k) - 1]);
    else if (vi >= 0) S.view = vi;
    else if (k === "w") S.wire = !S.wire;
    else if (k === "x") S.explode = S.explode > 0 ? 0 : 0.6;
    else if (k === "f") frameAll();
    else if (k === "h" && S.selected >= 0) parts[S.selected].visible = false;
    else if (k === "s" && S.selected >= 0) solo(S.selected);
    else if (k === "escape") { S.selected = -1; for (const p of parts) p.visible = true; }
    else return;
    refresh();
  });

  // ---- loop ----
  let last = performance.now(), ema = 16;
  const baseStats = `${parts.length} parts, ${totalTris.toLocaleString()} triangles, ${totalVerts.toLocaleString()} vertices, ${model.materials.length} materials, ${model.charts.length - 1} charts; built in ${buildMs.toFixed(0)} ms at detail ${detail}; occlusion: ${aoNote}`;
  function tick(now) {
    const dt = now - last; last = now; ema += (dt - ema) * 0.05;
    if (S.playing) { const t = now / 1000; inputs.forEach((i, k) => { const mid = (i.lo + i.hi) / 2, amp = (i.hi - i.lo) / 2; setInput(i, /prop|wheel/i.test(i.path) ? (t * 120 * (1 + k % 3)) % 360 : mid + amp * Math.sin(t * 1.1 + k * 0.7)); }); }
    try { render(); } catch (e) { fail("render: " + (e?.stack ?? e)); return; }
    status(`${baseStats}; frame ${ema.toFixed(1)} ms`);
    requestAnimationFrame(tick);
  }
  refresh();
  window.lab = {
    S, parts, model, inputs, SHOTS, errors: () => errors.slice(), stats: () => ({ parts: parts.length, triangles: totalTris, vertices: totalVerts, buildMs, frameMs: ema, ao: aoNote }),
    setView(name) { S.view = Math.max(0, VIEWS.indexOf(name)); refresh(); }, setShot, pick,
    /** set({ wire, lines, two, explode, shadow, ... }) and set("flapL", 0.5) for an animation input (in its slider's unit). */
    set(a, b) { if (typeof a === "string") { const i = inputs.find((q) => q.path === a); if (i) setInput(i, b); } else Object.assign(S, a); refresh(); },
    explode(v) { S.explode = v; refresh(); },
    /** Resolves after n more frames have been drawn and the GPU has finished them. */
    async settle(n = 3) { for (let k = 0; k < n; k++) await new Promise((r) => requestAnimationFrame(r)); await device.queue.onSubmittedWorkDone(); return true; },
  };
  requestAnimationFrame(tick);
  await device.queue.onSubmittedWorkDone();
  return true;
}
const ready = boot().catch((e) => { fail("lab failed: " + (e?.stack ?? e)); status("failed"); return false; });
window.labReady = ready;
