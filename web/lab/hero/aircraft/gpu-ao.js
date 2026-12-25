// gpu-ao.js: the aircraft's ambient occlusion, baked on the GPU at load, per vertex, into the vertex buffers themselves.
//
// Why at load and not a file: the generators change every round, and a file bake (bake/ao.mjs) is only valid for the
// exact vertex counts it was made from; this one is always the geometry's own and costs well under a second.
//
// Method: visibility of the whole sphere of directions by depth maps, the "shadow-map accumulation" form of
// ambient occlusion (a Monte Carlo estimate of the cosine-weighted visibility integral
//   V(x) = 1/pi * integral over the hemisphere of v(x, w) (n . w) dw,
// Zhukov, Iones and Kronin 1998, "An ambient light illumination model"; Landis 2002, "Production-ready global
// illumination", SIGGRAPH course 16, ch. 5: the occlusion term). N directions on a Fibonacci sphere; for each an
// orthographic depth map of every opaque part (glazing and lenses are left out: light comes through them, so the cabin
// sees the sky through its windows, and only there); each vertex then tests itself against the map, weighting by
// n . w, with 2x2 hardware PCF. What it approximates, against a ray-traced reference (bake/ao.mjs, 48 rays a vertex
// through a BVH): the depth map's texel (2 R / S: 3.6 mm at S = 3072 for this aircraft) and the normal-offset bias
// (1.5 texels) lose occluders thinner or closer than ~5 mm, so creases narrower than that are left to the renderer's
// screen-space GTAO; with N = 160 the estimate's standard error is under 0.04 [inferred: binomial, worst case 0.5].
// Distance falloff is not applied: an occluder 3 m away shades as fully as one at 3 cm (the reference "sky" term of
// ao.mjs; the cabin's case, where it is right). Parts are in their rest pose (doors shut, surfaces neutral).
//
//   bakeOcclusion(device, parts, { stride, word, write, size, directions, floor }) -> Promise<{ ms, directions, size }>
//     parts: [{ vb (GPUBuffer with STORAGE usage), ib, count (indices), verts, opaque, bounds: { min, max } }]
//     stride: vertex stride in 4-byte words; position at word 0, normal at word 3 (three f32, or with normal: "oct16"
//             one u32 holding an octahedral snorm16x2 normal: Cigolle et al. 2014).
//     write: "byte1" (the u32 at `word` holds 4 bytes; byte 1 is the occlusion, 0..255) or "float" (an f32 at `word`).
//     floor: stored = floor + (1 - floor) * V: V is the physical factor on sky light; the floor stands in for light
//     bounced inside the cabin until the renderer carries interior bounce (ao.mjs used V^0.6 over a 0.22 floor, which lit a
//     seat that sees 15 % of the sky at 47 % of the outdoor ambient).

import { computePipeline, renderPipeline } from "../gpu.js";
const WGSL_DEPTH = /* wgsl */`
struct D { vp: mat4x4f, dir: vec4f }
@group(0) @binding(0) var<uniform> U: D;
@vertex fn vs(@location(0) p: vec3f) -> @builtin(position) vec4f { return U.vp * vec4f(p, 1.0); }
`;

const wgslAccum = (stride, oct) => /* wgsl */`
struct D { vp: mat4x4f, dir: vec4f }            // dir.xyz toward the light (out of the surface), dir.w normal offset (m)
struct C { count: u32, base: u32, depthBias: f32, pad: u32 }
@group(0) @binding(0) var<uniform> U: D;
@group(0) @binding(1) var shadow: texture_depth_2d;
@group(0) @binding(2) var cmp: sampler_comparison;
@group(1) @binding(0) var<storage, read> V: array<f32>;
@group(1) @binding(1) var<storage, read_write> acc: array<vec2f>;
@group(1) @binding(2) var<uniform> K: C;
@compute @workgroup_size(128) fn main(@builtin(global_invocation_id) g: vec3u) {
  let i = g.x; if (i >= K.count) { return; }
  let o = i * ${stride}u;
  let p = vec3f(V[o], V[o + 1u], V[o + 2u]);
  ${oct ? `let e = unpack2x16snorm(bitcast<u32>(V[o + 3u])); var n = vec3f(e, 1.0 - abs(e.x) - abs(e.y));
  if (n.z < 0.0) { n = vec3f((1.0 - abs(n.yx)) * select(vec2f(-1.0), vec2f(1.0), n.xy >= vec2f(0.0)), n.z); }
  n = normalize(n);` : `let n = normalize(vec3f(V[o + 3u], V[o + 4u], V[o + 5u]));`}
  let w = dot(n, U.dir.xyz);
  if (w <= 0.0) { return; }
  // Normal offset, more of it at grazing incidence (the depth map's slope error grows as 1 / cos).
  let q = U.vp * vec4f(p + n * U.dir.w * (1.0 + 2.0 * sqrt(max(1.0 - w * w, 0.0))), 1.0);
  let uv = vec2f(q.x * 0.5 + 0.5, 0.5 - q.y * 0.5);
  var vis = 1.0;
  if (all(uv > vec2f(0.0)) && all(uv < vec2f(1.0))) { vis = textureSampleCompareLevel(shadow, cmp, uv, q.z - K.depthBias); }
  acc[K.base + i] += vec2f(w * vis, w);
}
`;

const wgslWrite = (stride, word, mode) => /* wgsl */`
struct C { count: u32, base: u32, floor: f32, pad: u32 }
@group(0) @binding(0) var<storage, read_write> V: array<${mode === "float" ? "f32" : "u32"}>;
@group(0) @binding(1) var<storage, read> acc: array<vec2f>;
@group(0) @binding(2) var<uniform> K: C;
@compute @workgroup_size(128) fn main(@builtin(global_invocation_id) g: vec3u) {
  let i = g.x; if (i >= K.count) { return; }
  let a = acc[K.base + i];
  let vis = select(1.0, a.x / a.y, a.y > 1e-6);
  let s = clamp(K.floor + (1.0 - K.floor) * clamp(vis, 0.0, 1.0), 0.0, 1.0);
  let o = i * ${stride}u + ${word}u;
  ${mode === "float" ? "V[o] = s;" : "V[o] = (V[o] & 0xffff00ffu) | (u32(round(s * 255.0)) << 8u);"}
}
`;

/** Directions on a Fibonacci sphere (unit vectors). */
function fibonacci(n) {
  const out = [], ga = Math.PI * (3 - Math.sqrt(5));
  for (let k = 0; k < n; k++) { const y = 1 - 2 * (k + 0.5) / n, r = Math.sqrt(1 - y * y), a = k * ga; out.push([r * Math.cos(a), y, r * Math.sin(a)]); }
  return out;
}

export async function bakeOcclusion(device, parts, o = {}) {
  const t0 = performance.now();
  const stride = o.stride ?? 11, word = o.word ?? 10, mode = o.write ?? "byte1", S = o.size ?? 3072, N = o.directions ?? 160, floor = o.floor ?? 0.12;
  const opaque = parts.filter((p) => p.opaque);
  // The bounding sphere of the opaque parts (rest pose).
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (const p of opaque) for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], p.bounds.min[k]); hi[k] = Math.max(hi[k], p.bounds.max[k]); }
  const c = lo.map((v, k) => (v + hi[k]) / 2), R = Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) / 2 + 0.05;
  const texel = 2 * R / S;

  // One uniform slot per direction: an orthographic view along -dir (looking from the light at the aircraft).
  const SLOT = 256, ubuf = device.createBuffer({ size: SLOT * N, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const U = new Float32Array(SLOT / 4 * N);
  fibonacci(N).forEach((d, k) => {
    // Basis: z' = dir (toward the light), x', y' perpendicular. Depth = distance from the light's near plane, 0..1.
    const up = Math.abs(d[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0];
    const x = norm(cross(up, d)), y = cross(d, x);
    // clip = [x'.(p-c)/R, y'.(p-c)/R, (R - d.(p-c)) / (2R), 1]: the nearer to the light, the smaller the depth.
    const m = new Float32Array(16);
    m[0] = x[0] / R; m[4] = x[1] / R; m[8] = x[2] / R; m[12] = -dot(x, c) / R;
    m[1] = y[0] / R; m[5] = y[1] / R; m[9] = y[2] / R; m[13] = -dot(y, c) / R;
    m[2] = -d[0] / (2 * R); m[6] = -d[1] / (2 * R); m[10] = -d[2] / (2 * R); m[14] = (R + dot(d, c)) / (2 * R);
    m[15] = 1;
    U.set(m, k * SLOT / 4); U.set([d[0], d[1], d[2], 1.5 * texel], k * SLOT / 4 + 16);
  });
  device.queue.writeBuffer(ubuf, 0, U);

  const depth = device.createTexture({ size: [S, S], format: "depth32float", usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING });
  const dview = depth.createView();
  const dmod = device.createShaderModule({ code: WGSL_DEPTH }), amod = device.createShaderModule({ code: wgslAccum(stride, o.normal === "oct16") }), wmod = device.createShaderModule({ code: wgslWrite(stride, word, mode) });
  const dbgl = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.COMPUTE, buffer: { hasDynamicOffset: true, minBindingSize: 80 } }] });
  const dpipe = await renderPipeline(device, {
    layout: device.createPipelineLayout({ bindGroupLayouts: [dbgl] }),
    vertex: { module: dmod, entryPoint: "vs", buffers: [{ arrayStride: stride * 4, attributes: [{ shaderLocation: 0, offset: 0, format: "float32x3" }] }] },
    primitive: { topology: "triangle-list", cullMode: "none" },
    depthStencil: { format: "depth32float", depthWriteEnabled: true, depthCompare: "less" },
  });
  const dbg = device.createBindGroup({ layout: dbgl, entries: [{ binding: 0, resource: { buffer: ubuf, size: 80 } }] });
  const abgl0 = device.createBindGroupLayout({ entries: [
    { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { hasDynamicOffset: true, minBindingSize: 80 } },
    { binding: 1, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: "depth" } },
    { binding: 2, visibility: GPUShaderStage.COMPUTE, sampler: { type: "comparison" } }] });
  const abgl1 = device.createBindGroupLayout({ entries: [
    { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: "read-only-storage" } },
    { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: "storage" } },
    { binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: {} }] });
  const apipe = await computePipeline(device, { layout: device.createPipelineLayout({ bindGroupLayouts: [abgl0, abgl1] }), compute: { module: amod, entryPoint: "main" } });
  const cmp = device.createSampler({ compare: "less-equal", minFilter: "linear", magFilter: "linear" });
  const abg0 = device.createBindGroup({ layout: abgl0, entries: [{ binding: 0, resource: { buffer: ubuf, size: 80 } }, { binding: 1, resource: dview }, { binding: 2, resource: cmp }] });

  // Every part gets visibility (glass included: its own occlusion is used by nothing, but it costs nothing either).
  const total = parts.reduce((a, p) => a + p.verts, 0);
  const acc = device.createBuffer({ size: Math.max(8, total * 8), usage: GPUBufferUsage.STORAGE });   // zero-initialised
  let base = 0;
  const per = parts.map((p) => {
    const kb = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(kb, 0, new Uint32Array([p.verts, base, 0, 0]));
    device.queue.writeBuffer(kb, 8, new Float32Array([0.5 * texel / (2 * R) * 2]));   // depth bias: one texel's worth of depth
    const r = { p, base, kb, bg: device.createBindGroup({ layout: abgl1, entries: [{ binding: 0, resource: { buffer: p.vb } }, { binding: 1, resource: { buffer: acc } }, { binding: 2, resource: { buffer: kb } }] }) };
    base += p.verts; return r;
  });

  // Encode in batches so no single submission runs long enough to trip a watchdog.
  const BATCH = 16;
  for (let k0 = 0; k0 < N; k0 += BATCH) {
    const enc = device.createCommandEncoder({ label: "aircraft ao" });
    for (let k = k0; k < Math.min(N, k0 + BATCH); k++) {
      const rp = enc.beginRenderPass({ colorAttachments: [], depthStencilAttachment: { view: dview, depthClearValue: 1, depthLoadOp: "clear", depthStoreOp: "store" } });
      rp.setPipeline(dpipe); rp.setBindGroup(0, dbg, [k * SLOT]);
      for (const p of opaque) { rp.setVertexBuffer(0, p.vb); rp.setIndexBuffer(p.ib, "uint32"); rp.drawIndexed(p.count); }
      rp.end();
      const cp = enc.beginComputePass();
      cp.setPipeline(apipe); cp.setBindGroup(0, abg0, [k * SLOT]);
      for (const r of per) { cp.setBindGroup(1, r.bg); cp.dispatchWorkgroups(Math.ceil(r.p.verts / 128)); }
      cp.end();
    }
    device.queue.submit([enc.finish()]);
    await device.queue.onSubmittedWorkDone();
  }
  // Write the result into each vertex.
  const wbgl = device.createBindGroupLayout({ entries: [
    { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: "storage" } },
    { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: "read-only-storage" } },
    { binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: {} }] });
  const wpipe = await computePipeline(device, { layout: device.createPipelineLayout({ bindGroupLayouts: [wbgl] }), compute: { module: wmod, entryPoint: "main" } });
  const enc = device.createCommandEncoder({ label: "aircraft ao write" }), cp = enc.beginComputePass();
  cp.setPipeline(wpipe);
  for (const r of per) {
    device.queue.writeBuffer(r.kb, 8, new Float32Array([floor]));
    cp.setBindGroup(0, device.createBindGroup({ layout: wbgl, entries: [{ binding: 0, resource: { buffer: r.p.vb } }, { binding: 1, resource: { buffer: acc } }, { binding: 2, resource: { buffer: r.kb } }] }));
    cp.dispatchWorkgroups(Math.ceil(r.p.verts / 128));
  }
  cp.end(); device.queue.submit([enc.finish()]);
  await device.queue.onSubmittedWorkDone();
  depth.destroy(); acc.destroy(); ubuf.destroy(); for (const r of per) r.kb.destroy();
  return { ms: performance.now() - t0, directions: N, size: S, texelMm: texel * 1000 };
}

function cross(a, b) { return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]; }
function dot(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
function norm(a) { const l = Math.hypot(...a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; }
