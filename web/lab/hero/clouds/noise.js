// Cloud noise volumes, generated on the GPU at load (no third-party textures). All tile in x, y and z.
//   base   128^3 rgba8: r, g, a = distance to the nearest point of a jittered lattice with 4, 8 and 16 cells per tile
//          (in cells / 1.2: the spheres of three octaves of cauliflower), b = Perlin fBm from 4 cells per tile
//          (mean 0.5; undulation, warps, cirrus).
//   detail 64^3 rgba8:  r, g, b = the same with 2, 4 and 8 cells per tile; a = Perlin fBm.
// Both carry full mip chains (box filter) so a long march step samples a matching level.
// Lattice-point (Worley) and gradient noise are the published techniques; the code and the integer hash are written
// here.
import { shader } from "../gpu.js";

const NOISE_LIB = /* wgsl */`
fn hashU(x0: u32) -> u32 { var x = x0; x ^= x >> 16u; x *= 0x7feb352du; x ^= x >> 15u; x *= 0x846ca68bu; x ^= x >> 16u; return x; }
fn hash3(c: vec3i, period: i32, seed: u32) -> vec3f {
  let w = vec3u((c % period + period) % period);
  let h = hashU(w.x + hashU(w.y + hashU(w.z + seed * 0x9e3779b9u)));
  let a = hashU(h ^ 0x68bc21ebu); let b = hashU(a ^ 0x02e5be93u);
  return vec3f(f32(h >> 8u), f32(a >> 8u), f32(b >> 8u)) / 16777216.0;
}
/** Periodic gradient noise, about -1..1. p in cells, period in cells. */
fn perlin(p: vec3f, period: i32, seed: u32) -> f32 {
  let i = vec3i(floor(p)); let f = fract(p);
  let u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  var v: array<f32, 8>;
  for (var k = 0; k < 8; k++) {
    let o = vec3i(k & 1, (k >> 1) & 1, (k >> 2) & 1);
    let g = normalize(hash3(i + o, period, seed) * 2.0 - 1.0 + vec3f(1e-4));
    v[k] = dot(g, f - vec3f(o));
  }
  let x0 = mix(v[0], v[1], u.x); let x1 = mix(v[2], v[3], u.x); let x2 = mix(v[4], v[5], u.x); let x3 = mix(v[6], v[7], u.x);
  return mix(mix(x0, x1, u.y), mix(x2, x3, u.y), u.z) * 1.6;
}
/** Periodic Worley: 1 at a feature point, falling to 0 about one cell away, as a paraboloid. */
fn worley(p: vec3f, period: i32, seed: u32) -> f32 {
  let i = vec3i(floor(p)); let f = fract(p);
  var d = 1e9;
  for (var z = -1; z <= 1; z++) { for (var y = -1; y <= 1; y++) { for (var x = -1; x <= 1; x++) {
    let o = vec3i(x, y, z);
    let q = vec3f(o) + hash3(i + o, period, seed) - f;
    d = min(d, dot(q, q));
  } } }
  // 1 - d^2: a round cap over each point with a crease where cells meet (the cauliflower's bulges).
  return 1.0 - clamp(d * 1.15, 0.0, 1.0);
}
/** Periodic distance to the nearest point of a jittered lattice, in cells / 1.2 (0..1). */
fn lattice(p: vec3f, period: i32, seed: u32) -> f32 {
  let i = vec3i(floor(p)); let f = fract(p);
  var d = 1e9;
  for (var z = -1; z <= 1; z++) { for (var y = -1; y <= 1; y++) { for (var x = -1; x <= 1; x++) {
    let o = vec3i(x, y, z);
    let q = vec3f(o) + 0.15 + 0.7 * hash3(i + o, period, seed) - f;
    d = min(d, dot(q, q));
  } } }
  return clamp(sqrt(d) / 1.2, 0.0, 1.0);
}
fn perlinFbm(p: vec3f, freq: i32, octaves: i32, seed: u32) -> f32 {
  var s = 0.0; var a = 0.5; var fr = freq; var norm = 0.0;
  for (var k = 0; k < octaves; k++) { s += a * perlin(p * f32(fr), fr, seed + u32(k)); norm += a; a *= 0.5; fr *= 2; }
  return s / norm;
}
fn worleyFbm(p: vec3f, freq: i32, seed: u32) -> f32 {
  return worley(p * f32(freq), freq, seed) * 0.625 + worley(p * f32(freq * 2), freq * 2, seed + 1u) * 0.25 + worley(p * f32(freq * 4), freq * 4, seed + 2u) * 0.125;
}
fn remap(x: f32, a: f32, b: f32, c: f32, d: f32) -> f32 { return c + (x - a) / (b - a) * (d - c); }
`;

const BASE_CS = NOISE_LIB + /* wgsl */`
@group(0) @binding(0) var outT: texture_storage_3d<rgba8unorm, write>;
@group(0) @binding(1) var<uniform> slab: vec4u;
@compute @workgroup_size(4, 4, 4) fn cs(@builtin(global_invocation_id) at: vec3u) {
  let id = at + slab.xyz;
  let size = textureDimensions(outT);
  if (any(id >= size)) { return; }
  let p = (vec3f(id) + 0.5) / vec3f(size);
  let pf = clamp(perlinFbm(p, 4, 5, 11u) * 0.5 + 0.5, 0.0, 1.0);
  textureStore(outT, id, vec4f(lattice(p * 4.0, 4, 31u), lattice(p * 8.0, 8, 47u), pf, lattice(p * 16.0, 16, 59u)));
}`;

const DETAIL_CS = NOISE_LIB + /* wgsl */`
@group(0) @binding(0) var outT: texture_storage_3d<rgba8unorm, write>;
@group(0) @binding(1) var<uniform> slab: vec4u;
@compute @workgroup_size(4, 4, 4) fn cs(@builtin(global_invocation_id) at: vec3u) {
  let id = at + slab.xyz;
  let size = textureDimensions(outT);
  if (any(id >= size)) { return; }
  let p = (vec3f(id) + 0.5) / vec3f(size);
  let pf = clamp(perlinFbm(p, 4, 3, 127u) * 0.5 + 0.5, 0.0, 1.0);
  textureStore(outT, id, vec4f(lattice(p * 2.0, 2, 101u), lattice(p * 4.0, 4, 113u), lattice(p * 8.0, 8, 131u), pf));
}`;

const MIP_CS = /* wgsl */`
@group(0) @binding(0) var srcT: texture_3d<f32>;
@group(0) @binding(1) var outT: texture_storage_3d<rgba8unorm, write>;
@compute @workgroup_size(4, 4, 4) fn cs(@builtin(global_invocation_id) id: vec3u) {
  let size = textureDimensions(outT);
  if (any(id >= size)) { return; }
  var s = vec4f(0.0);
  for (var k = 0u; k < 8u; k++) { s += textureLoad(srcT, vec3i(id * 2u + vec3u(k & 1u, (k >> 1u) & 1u, (k >> 2u) & 1u)), 0); }
  textureStore(outT, id, s * 0.125);
}`;

export const WGSL = { "base.compute": BASE_CS, "detail.compute": DETAIL_CS, "mip.compute": MIP_CS };

export const BASE_N = 128, DETAIL_N = 64;

/** Build both volumes and their mips. Returns { base, detail } (GPUTexture, rgba8unorm, 3D). */
export async function createCloudNoise(gpu) {
  const { device } = gpu;
  const U = GPUTextureUsage;
  const make = (label, n) => device.createTexture({ label, format: "rgba8unorm", dimension: "3d", size: [n, n, n], mipLevelCount: Math.log2(n) + 1, usage: U.TEXTURE_BINDING | U.STORAGE_BINDING | U.COPY_SRC });
  const base = make("cloud base noise", BASE_N), detail = make("cloud detail noise", DETAIL_N);
  const pipe = async (label, code) => device.createComputePipeline({ label, layout: "auto", compute: { module: await shader(gpu, label, code), entryPoint: "cs" } });
  const pBase = await pipe("cloud noise base", BASE_CS), pDetail = await pipe("cloud noise detail", DETAIL_CS), pMip = await pipe("cloud noise mip", MIP_CS);
  let enc = device.createCommandEncoder();
  const level = (t, m) => t.createView({ baseMipLevel: m, mipLevelCount: 1 });
  // In slabs, each its own submission and the next one only when the chip is done: whole, this was the longest piece of work of the start
  // (a second of a slow chip's time in one go, and a system resets a chip that answers nobody for too long: gpu.js createFlight).
  const SLAB = 16;
  const fill = async (p, t, n) => {
    for (let z = 0; z < n; z += SLAB) {
      const at = device.createBuffer({ label: "cloud noise slab", size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
      device.queue.writeBuffer(at, 0, new Uint32Array([0, 0, z, 0]));
      const cp = enc.beginComputePass();
      cp.setPipeline(p); cp.setBindGroup(0, device.createBindGroup({ layout: p.getBindGroupLayout(0), entries: [{ binding: 0, resource: level(t, 0) }, { binding: 1, resource: { buffer: at } }] }));
      cp.dispatchWorkgroups(n / 4, n / 4, SLAB / 4); cp.end();
      device.queue.submit([enc.finish()]); enc = device.createCommandEncoder();
      await gpu.flight?.idle(1); at.destroy();
    }
  };
  const mips = (t, n) => {
    for (let m = 1; (n >> m) >= 1; m++) {
      const cp = enc.beginComputePass();
      cp.setPipeline(pMip); cp.setBindGroup(0, device.createBindGroup({ layout: pMip.getBindGroupLayout(0), entries: [{ binding: 0, resource: level(t, m - 1) }, { binding: 1, resource: level(t, m) }] }));
      const k = Math.max(1, Math.ceil((n >> m) / 4)); cp.dispatchWorkgroups(k, k, k); cp.end();
    }
  };
  await fill(pBase, base, BASE_N); mips(base, BASE_N);
  await fill(pDetail, detail, DETAIL_N); mips(detail, DETAIL_N);
  device.queue.submit([enc.finish()]);
  /** Mean of each channel (the 1^3 mip), 0..1: for checking the constants the density function centres the noise on. */
  const means = async () => {
    const out = {};
    for (const [name, t] of [["base", base], ["detail", detail]]) {
      const buf = device.createBuffer({ size: 256, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
      const e = device.createCommandEncoder();
      e.copyTextureToBuffer({ texture: t, mipLevel: t.mipLevelCount - 1 }, { buffer: buf, bytesPerRow: 256 }, [1, 1, 1]);
      device.queue.submit([e.finish()]);
      await buf.mapAsync(GPUMapMode.READ);
      out[name] = [...new Uint8Array(buf.getMappedRange().slice(0, 4))].map((v) => v / 255);
      buf.unmap(); buf.destroy();
    }
    return out;
  };
  /** Per-channel minimum, mean and maximum of mip 0 (a debugging read-back; not used by the renderer). */
  const stats = async () => {
    const out = {};
    for (const [name, t, n] of [["base", base, BASE_N], ["detail", detail, DETAIL_N]]) {
      const row = Math.max(256, n * 4);
      const buf = device.createBuffer({ size: row * n * n, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
      const e = device.createCommandEncoder();
      e.copyTextureToBuffer({ texture: t }, { buffer: buf, bytesPerRow: row, rowsPerImage: n }, [n, n, n]);
      device.queue.submit([e.finish()]);
      await buf.mapAsync(GPUMapMode.READ);
      const d = new Uint8Array(buf.getMappedRange());
      const mn = [255, 255, 255, 255], mx = [0, 0, 0, 0], sum = [0, 0, 0, 0];
      for (let r = 0; r < n * n; r++) for (let x = 0; x < n; x++) for (let c = 0; c < 4; c++) { const v = d[r * row + x * 4 + c]; if (v < mn[c]) mn[c] = v; if (v > mx[c]) mx[c] = v; sum[c] += v; }
      out[name] = { min: mn.map((v) => v / 255), mean: sum.map((v) => v / (n * n * n) / 255), max: mx.map((v) => v / 255) };
      buf.unmap(); buf.destroy();
    }
    return out;
  };
  return { base, detail, means, stats };
}
