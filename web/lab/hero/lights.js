// Point lights as photometric sprites: a fixture of I candela at distance d puts I/d^2 lux on the lens; that energy
// is laid on a small Gaussian footprint, dimmed by the air in between, and left to the bloom to spread.
import { shader } from "./gpu.js";
import { FRAME_WGSL, ATMOS_WGSL } from "./shaders/common.js";

const LIGHT_WGSL = FRAME_WGSL + ATMOS_WGSL + /* wgsl */`
@group(0) @binding(0) var<uniform> F: Frame;
@group(0) @binding(1) var apT: texture_3d<f32>;
@group(0) @binding(2) var lin: sampler;
struct VOut { @builtin(position) pos: vec4f, @location(0) q: vec2f, @location(1) color: vec3f, @location(2) dist: f32 }
const RPX: f32 = 3.0;
@vertex fn vs(@builtin(vertex_index) vi: u32, @location(0) a: vec4f, @location(1) b: vec4f, @location(2) aim: vec4f, @location(3) fl: vec4f) -> VOut {
  // a = xyz, r; b = g, b, intensity cd, kind; aim = dir xyz, beam; fl = toe, system, flash period, flash phase.
  let corner = vec2f(f32(vi & 1u), f32((vi >> 1u) & 1u)) * 2.0 - 1.0;
  let rel = curve(a.xyz - F.camPos.xyz);
  let d = length(rel);
  var I = b.z;
  // Directional fixtures: dark from behind, brightest on axis.
  let toEye = normalize(F.camPos.xyz - a.xyz);
  if (dot(aim.xyz, aim.xyz) > 0.5) { I *= smoothstep(0.0, 0.25, dot(toEye, aim.xyz)); }
  if (fl.z > 0.0) { I *= step(fract((F.misc.x - fl.w) / fl.z), 0.12); }
  var clip = F.viewProj * vec4f(rel, 1.0);
  let E = I / max(d * d, 1.0);                                   // lux at the lens
  let pxSolid = (2.0 * F.proj.y / F.res.y) * (2.0 * F.proj.y / F.res.y);
  let L = E / (pxSolid * 2.0 * PI * 0.85 * 0.85);                // cd/m^2 at the footprint's centre (sigma 0.85 px)
  var o: VOut;
  clip.z *= 1.0 + 1.0 / max(d, 1.0);                             // a metre toward the lens so the ground does not swallow it
  o.pos = vec4f(clip.xy + corner * RPX * 2.0 * F.res.zw * clip.w, clip.z, clip.w);
  o.q = corner * RPX;
  o.color = vec3f(a.w, b.x, b.y) * L;
  o.dist = d;
  if (I <= 0.0) { o.pos = vec4f(0.0, 0.0, -1.0, 1.0); }
  return o;
}
@fragment fn fs(i: VOut) -> @location(0) vec4f {
  let w = exp(-dot(i.q, i.q) / (2.0 * 0.85 * 0.85));
  let ap = apLut(apT, lin, i.pos.xy * F.res.zw, i.dist);
  return vec4f(min(i.color * w * ap.a * F.sunE.w, vec3f(300.0)), 0.0);
}`;
export const WGSL = { lights: LIGHT_WGSL };

export async function createLights(gpu, frameBuffer, data, atmo) {
  const { device } = gpu;
  const n = data.count, EXTRA = 8, L = data.lights;   // held: the page lets go of large arrays once it has started (renderer.js lean)
  const buf = new Float32Array((n + EXTRA) * 16);
  let extra = 0;
  for (let k = 0; k < n; k++) { buf.set(data.lights.subarray(k * 8, k * 8 + 8), k * 16); buf.set(data.aim.subarray(k * 8, k * 8 + 8), k * 16 + 8); buf[k * 16 + 1] += 0.4; }
  const baseY = Float32Array.from({ length: n }, (_, k) => buf[k * 16 + 1]);
  const vb = device.createBuffer({ size: buf.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
  device.queue.writeBuffer(vb, 0, buf);
  const module = await shader(gpu, "lights", LIGHT_WGSL);
  const pipeline = device.createRenderPipeline({
    label: "lights", layout: "auto",
    vertex: { module, entryPoint: "vs", buffers: [{ arrayStride: 64, stepMode: "instance", attributes: [0, 1, 2, 3].map((k) => ({ shaderLocation: k, offset: k * 16, format: "float32x4" })) }] },
    fragment: { module, entryPoint: "fs", targets: [{ format: "rgba16float", blend: { color: { srcFactor: "one", dstFactor: "one" }, alpha: { srcFactor: "zero", dstFactor: "one" } } }] },
    primitive: { topology: "triangle-strip" },
    depthStencil: { format: "depth32float", depthWriteEnabled: false, depthCompare: "greater-equal" },
  });
  const group = device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: frameBuffer } }, { binding: 1, resource: atmo.ap.createView() }, { binding: 2, resource: atmo.lin }] });
  // PAPI units: white above the unit's aim angle, red below, decided for the eye each frame.
  const papiIndex = [];
  for (let k = 0; k < n; k++) if (L[k * 8 + 7] === 10) papiIndex.push(k);
  const units = (data.papi ?? []).flatMap((p) => p.units ?? p);
  let scale = 1;
  return {
    count: n,
    /** step: the circuit's brightness step as a fraction of full intensity. */
    update(eye, step = 0.3) {
      if (step !== scale) { scale = step; for (let k = 0; k < n; k++) buf[k * 16 + 6] = L[k * 8 + 6] * step; }
      for (const k of papiIndex) {
        const p = [L[k * 8], L[k * 8 + 1], L[k * 8 + 2]];
        let best = null, bd = 1e9;
        for (const u of units) { if (!u?.pos) continue; const d = Math.hypot(u.pos[0] - p[0], u.pos[1] - p[1], u.pos[2] - p[2]); if (d < bd) { bd = d; best = u; } }
        if (!best || bd > 3) continue;
        const d = [eye[0] - p[0], eye[1] - p[1], eye[2] - p[2]];
        const el = Math.atan2(d[1], Math.hypot(d[0], d[2])) * 180 / Math.PI;
        const white = Math.min(1, Math.max(0, (el - best.aim) / 0.05 + 0.5));
        buf[k * 16 + 3] = 1; buf[k * 16 + 4] = white * 0.95 + (1 - white) * 0.03; buf[k * 16 + 5] = white * 0.9 + (1 - white) * 0.02;
      }
      device.queue.writeBuffer(vb, 0, buf);
    },
    /** Lights that move (the aircraft's): [{ pos, color, cd, dir?, period?, phase? }], up to 8, set before update(). */
    setDynamic(list) {
      extra = Math.min(list.length, EXTRA);
      list.slice(0, EXTRA).forEach((l, k) => buf.set([...l.pos, ...l.color, l.cd, 20, ...(l.dir ?? [0, 0, 0]), 0, 0, 0, l.period ?? 0, l.phase ?? 0], (n + k) * 16));
    },
    draw(pass) { pass.setPipeline(pipeline); pass.setBindGroup(0, group); pass.setVertexBuffer(0, vb); pass.draw(4, n + extra); },
  };
}
