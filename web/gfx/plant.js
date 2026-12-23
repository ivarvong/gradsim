// A planted overrun, for checking on the real machine that the recorder names the feature that caused it
// (tools/baseline.py; ?plant=clouds:gpu:6 or ?plant=vegetation:cpu:6, on this machine's own server only).
// GPU: a compute pass that spins, sized from its own timestamps until it takes `ms`, and timed as one of the feature's
// passes. Main thread: a busy loop inside the feature's span.
import { DATA, chargePasses } from "./frame-budget.js";

/** "clouds:gpu:6" -> { feature, side, ms }, or null when it is not one. */
export function parsePlant(text) {
  const [feature, side, ms] = String(text ?? "").split(":"), n = Number(ms);
  return DATA.features[feature] && ["gpu", "cpu"].includes(side) && n > 0 && n <= 100 ? { feature, side, ms: n } : null;
}
/** The pass name a planted pass is recorded under. */
export const passFor = (feature) => DATA.features[feature].passes[0] ?? "gb:" + DATA.features[feature].drawers[0];

export function spin(ms, clock = () => performance.now()) { const t = clock(); while (clock() - t < ms); }

export function createGpuPlant(device, ms) {
  const code = `@group(0) @binding(0) var<storage, read_write> out: array<u32>; @group(0) @binding(1) var<uniform> n: vec4u;
@compute @workgroup_size(64) fn cs(@builtin(global_invocation_id) id: vec3u) { var x = id.x * 747796405u + 1u; for (var i = 0u; i < n.x; i++) { x = x * 1664525u + 1013904223u; x ^= x >> 13u; } out[id.x & 63u] = x; }`;
  const pipe = device.createComputePipeline({ label: "plant", layout: "auto", compute: { module: device.createShaderModule({ code }), entryPoint: "cs" } });
  const out = device.createBuffer({ size: 256, usage: GPUBufferUsage.STORAGE }), n = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const group = device.createBindGroup({ layout: pipe.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: out } }, { binding: 1, resource: { buffer: n } }] });
  let loops = 256;
  return {
    get loops() { return loops; },
    encode(enc, prof) {
      device.queue.writeBuffer(n, 0, new Uint32Array([loops, 0, 0, 0]));
      const p = enc.beginComputePass({ timestampWrites: prof.writes("plant") }); p.setPipeline(pipe); p.setBindGroup(0, group); p.dispatchWorkgroups(1024); p.end();
    },
    /**
     * A timed frame's passes with the planted one under the name `as`. What it was charged sizes the next one to `ms`, at
     * most 4x at a time so that a slow first reading cannot hang the GPU. (Charged, not begin to end: it may run beside others.)
     */
    named(intervals, as) { this.took(chargePasses(intervals).charge.plant); return intervals.map(([name, b, e]) => [name === "plant" ? as : name, b, e]); },
    took(measured) { if (measured > 0) loops = Math.max(16, Math.min(1 << 20, Math.round(loops * Math.min(4, Math.max(0.25, ms / measured))))); },
  };
}
