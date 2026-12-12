// Modelled clouds. Each cumulus is grown, not extruded: a convective-plume model stacks rising bubbles into a
// skeleton of spheres (specimen skeletons, below); the GPU turns the skeleton into a signed distance field, adds
// two octaves of cauliflower to it, and stores it as a voxel volume with a baked sky-visibility term beside it.
// The march instances these volumes across the sky (weather.js places them) and adds the octaves the voxels are
// too coarse for. This is the direction of Schneider's voxel clouds ("Nubis, Evolved", SIGGRAPH Advances 2022;
// "Nubis Cubed", 2023): model the cloud as a distance field, erode and billow at the boundary. Written from the
// papers' descriptions; no code from elsewhere.
//
// One specimen is VOX^3 voxels of rgba16float over the box x, z in [-1, 1], y in [0, box] (units of the cloud's
// column radius; H is the height the skeleton grows to):
// (box = 1.3 H + 0.2: room for the puffs above the skeleton)
//   r  distance outside the cloud's surface, in column radii (negative inside)
//   g  sky visibility: the share of the upper hemisphere's light that reaches this point through the cloud itself
//   b  the same toward the lower hemisphere (the ground's light on the base);  a  unused (1)
// The atlas stacks the specimens along z.
import { shader } from "../gpu.js";

export const VOX = 96;
export const MAX_SPHERES = 160;

/** Shared with the march and the lab: smooth unions and one octave of cauliflower on a distance field. */
export const PUFF_WGSL = /* wgsl */`
fn smin(a: f32, b: f32, k: f32) -> f32 { let t = max(k - abs(a - b), 0.0) / k; return min(a, b) - t * t * k * 0.25; }
fn smax(a: f32, b: f32, k: f32) -> f32 { return -smin(-a, -b, k); }
/** One octave of cauliflower. D: distance outside the cloud so far (negative inside). dc: the noise volume's
 *  distance to the nearest lattice point (cells / 1.2). s: the lattice's cell, in D's units. Spheres 0.45 cells in
 *  radius sit on the jittered lattice; those that touch the surface (within reach * s outside it) are joined to the
 *  cloud, with a crease where they meet it. Octave on octave this is turrets on turrets (after Quilez's fractal
 *  distance fields), every one convex, and the result is still a distance. wgt fades an octave in and out. */
fn puff(D: f32, dc: f32, s: f32, reach: f32, wgt: f32) -> f32 {
  if (wgt <= 0.0) { return D; }
  var n = (dc * 1.2 - 0.45) * s;
  n = smax(n, D - reach * s, 0.3 * s);
  return mix(D, smin(n, D, 0.1 * s), wgt);
}
/** The orders of scattering after the first, per unit of sun illuminance, at optical depth tau toward the sun:
 *  octaves, each slower through the cloud and broader in angle (Wrenninge et al. 2013). p1, p2: HG at g 0.55 and
 *  0.25 for this view; p3: isotropic. The weights are fitted to the lab's path tracer (lab.js), not to taste. */
fn msOrders(tau: f32, p1: f32, p2: f32, p3: f32) -> f32 {
  return 0.7 * p3 * exp(-tau) + 0.8 * p2 * exp(-0.45 * tau) + 0.45 * p3 * exp(-0.14 * tau) + 0.15 * p3 * exp(-0.04 * tau);
}
`;

function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

/** The kinds of cumulus, by vertical development. H: height in column radii; roots: thermals feeding the base. */
export const KINDS = {
  humilis:   { H: 0.55, roots: 7, r0: [0.18, 0.28], branch: 0.0 },
  mediocris: { H: 1.0, roots: 8, r0: [0.17, 0.3], branch: 0.12 },
  congestus: { H: 1.5, roots: 11, r0: [0.16, 0.3], branch: 0.25 },
  tower:     { H: 2.3, roots: 13, r0: [0.16, 0.32], branch: 0.3 },
};
/** The atlas: which kind each slot holds (weather.js picks slots by population). */
export const SPECIMENS = ["humilis", "humilis", "mediocris", "mediocris", "congestus", "congestus", "tower", "tower"];
export const SLOTS_OF = { humilis: [0, 1], mediocris: [2, 3], congestus: [4, 5], tower: [6, 7] };

/** Grow one cloud's skeleton: thermals leave the base as bubbles and rise, entraining (the bubble widens), wandering
 *  and leaning with the shear, until each runs out of buoyancy at its own height (central thermals go highest: they
 *  are shielded from the dry air outside); tall clouds throw side turrets. Returns { H, spheres: [x, y, z, r][] }
 *  in column radii, the body inside 0.72 of the column so the cauliflower has room. */
export function growSkeleton(kind, seed) {
  const K = KINDS[kind], rnd = rng(seed * 7919 + 13), R = (a, b) => a + (b - a) * rnd();
  const spheres = [], lean = [R(-0.07, 0.07), R(-0.07, 0.07)], LIM = 0.72;
  const queue = [];
  for (let i = 0; i < K.roots; i++) {
    // The tallest thermal stands off-centre (a cloud is not a cone); the rest ring it, lower the further out.
    const d = i === 0 ? 0.12 : 0.52 * Math.sqrt((i - 0.5 + rnd() * 0.8) / K.roots), a = i === 0 ? rnd() * 6.2832 : i * 2.39996 + R(-0.5, 0.5);
    const hmax = K.H * (i === 0 ? 0.93 : i < 3 ? R(0.55, 0.82) : (1 - 0.66 * (d / 0.52) ** 1.2) * R(0.5, 1.0));
    queue.push({ x: d * Math.cos(a), z: d * Math.sin(a), y: 0.05, r0: R(...K.r0) * (i === 0 ? 1.1 : 1), hmax: Math.max(hmax, 0.3), gen: 0 });
  }
  while (queue.length && spheres.length < MAX_SPHERES) {
    const t = queue.shift();
    let { x, z, y } = t, r = t.r0;
    const y0 = y;
    while (y < t.hmax && spheres.length < MAX_SPHERES) {
      const f = (y - y0) / Math.max(t.hmax - y0, 1e-3);
      // A thermal is a neck under a head: the vortex ring at its top is the widest part of a growing turret.
      r = t.r0 * (0.8 + 0.25 * Math.sin(f * Math.PI) + 0.5 * Math.max(0, (f - 0.55) / 0.45) ** 2) * R(0.75, 1.2);
      const dist = Math.hypot(x, z);
      if (dist + r > LIM) { const k = Math.max(0, LIM - r) / Math.max(dist, 1e-6); x *= k; z *= k; }
      spheres.push([x, Math.max(y, r * 0.55), z, r]);
      if (K.branch > 0 && t.gen < 2 && f > 0.25 && f < 0.8 && rnd() < K.branch) {
        const a = rnd() * 6.2832;
        queue.push({ x: x + Math.cos(a) * r * 0.9, z: z + Math.sin(a) * r * 0.9, y: y + r * 0.2, r0: r * R(0.5, 0.75), hmax: Math.min(K.H * 0.95, y + R(0.18, 0.45) * K.H), gen: t.gen + 1 });
      }
      const step = 0.8 * r;
      y += step; x += R(-1, 1) * 0.2 * r + lean[0] * step * 3; z += R(-1, 1) * 0.2 * r + lean[1] * step * 3;
    }
  }
  // box: the height of the specimen's volume (room above the skeleton for its puffs).
  return { kind, H: K.H, box: K.H * 1.3 + 0.2, spheres };
}

const BAKE_CS = PUFF_WGSL + /* wgsl */`
struct Spec { n: vec4f, s: array<vec4f, ${MAX_SPHERES}> }   // n: sphere count, H, slot, puff reach
@group(0) @binding(0) var<uniform> S: Spec;
@group(0) @binding(1) var noiseT: texture_3d<f32>;
@group(0) @binding(2) var linR: sampler;
@group(0) @binding(3) var outT: texture_storage_3d<rgba16float, write>;
@compute @workgroup_size(4, 4, 4) fn cs(@builtin(global_invocation_id) id: vec3u) {
  if (any(id >= vec3u(${VOX}u))) { return; }
  let u = (vec3f(id) + 0.5) / ${VOX}.0;
  let p = vec3f(u.x * 2.0 - 1.0, u.y * S.n.y, u.z * 2.0 - 1.0);
  // The skeleton's smooth union.
  var D = 1e3;
  let n = i32(S.n.x);
  for (var i = 0; i < n; i++) { let b = S.s[i]; D = smin(D, length(p - b.xyz) - b.w, 0.05); }
  // Two octaves of cauliflower the voxels hold well (cells of 0.5 and 0.25 column radii: billows that stand out
  // of the body as near hemispheres); the march adds the finer ones in metres, at the picture's resolution.
  let nb = textureSampleLevel(noiseT, linR, p * 0.5 + vec3f(0.137, 0.291, 0.713) * (S.n.z + 1.0), 0.0);
  let big = smoothstep(1.2, 2.2, S.n.y);
  // (Two lattices an octave, the second turned: billows packed shoulder to shoulder, not scattered.)
  let nc = textureSampleLevel(noiseT, linR, p.zxy * 0.5 + vec3f(0.531, 0.817, 0.263) * (S.n.z + 2.0), 0.0);
  D = puff(D, min(nb.r, nc.r), 0.5, S.n.w * 0.7, big);
  D = puff(D, min(nb.g, nc.g), 0.25, S.n.w, 1.0);
  // The condensation level: a flat base.
  D = smax(D, 0.03 - p.y, 0.06);
  textureStore(outT, vec3u(id.xy, id.z + u32(S.n.z) * ${VOX}u), vec4f(D, 1.0, 1.0, 1.0));
}`;

// Sky visibility: for each voxel, the light of each hemisphere that gets through the cloud to it, estimated with
// six rays a hemisphere through the baked distance field (density from distance, a fixed extinction per column
// radius). It stands for the diffuse light deep orders of scattering carry: bright crowns, dim creases, dark cores.
const VIS_CS = /* wgsl */`
@group(0) @binding(0) var srcT: texture_3d<f32>;
@group(0) @binding(1) var linC: sampler;
@group(0) @binding(2) var outT: texture_storage_3d<rgba16float, write>;
@group(0) @binding(3) var<uniform> P: vec4f;   // slot, H, extinction per column radius, slots
fn dens(p: vec3f) -> f32 {
  if (any(abs(p.xz) > vec2f(1.0)) || p.y < 0.0 || p.y > P.y) { return 0.0; }
  let uvw = vec3f(p.x * 0.5 + 0.5, p.y / P.y, (clamp(p.z * 0.5 + 0.5, 0.5 / ${VOX}.0, 1.0 - 0.5 / ${VOX}.0) + P.x) / P.w);
  return clamp(-textureSampleLevel(srcT, linC, uvw, 0.0).r / 0.04, 0.0, 1.0);
}
fn vis(p: vec3f, sgn: f32) -> f32 {
  var sum = 0.0;
  for (var k = 0; k < 6; k++) {
    let a = f32(k) * 1.0472 + 0.3; let cz = select(0.55, 0.93, k % 2 == 0);
    let d = vec3f(cos(a) * sqrt(1.0 - cz * cz), cz * sgn, sin(a) * sqrt(1.0 - cz * cz));
    var tau = 0.0; var t = 0.02; var dt = 0.03;
    for (var s = 0; s < 14; s++) { tau += dens(p + d * t) * dt; t += dt; dt *= 1.25; }
    sum += exp(-tau * P.z) * cz;
  }
  return sum / (3.0 * 0.55 + 3.0 * 0.93);
}
@compute @workgroup_size(4, 4, 4) fn cs(@builtin(global_invocation_id) id: vec3u) {
  if (any(id >= vec3u(${VOX}u))) { return; }
  let u = (vec3f(id) + 0.5) / ${VOX}.0;
  let p = vec3f(u.x * 2.0 - 1.0, u.y * P.y, u.z * 2.0 - 1.0);
  let at = vec3i(vec3u(id.xy, id.z + u32(P.x) * ${VOX}u));
  let D = textureLoad(srcT, at, 0).r;
  textureStore(outT, at, vec4f(D, vis(p, 1.0), vis(p, -1.0), 1.0));
}`;

export const WGSL = { "bake.compute": BAKE_CS, "vis.compute": VIS_CS };

/** Grow and bake the atlas. noise: createCloudNoise's volumes. Returns { atlas (GPUTexture 3D, VOX x VOX x VOX * n),
 *  view, count, specimens: [{ kind, H, spheres }] }. */
export async function createSpecimens(gpu, noise, { reach = 0.28, seed = 1, kinds = SPECIMENS } = {}) {
  const { device } = gpu, n = kinds.length, U = GPUTextureUsage;
  const mk = (label) => device.createTexture({ label, format: "rgba16float", dimension: "3d", size: [VOX, VOX, VOX * n], usage: U.TEXTURE_BINDING | U.STORAGE_BINDING | U.COPY_SRC });
  const raw = mk("cloud specimens (distance)"), atlas = mk("cloud specimens");
  const pipe = async (label, code) => device.createComputePipeline({ label, layout: "auto", compute: { module: await shader(gpu, label, code), entryPoint: "cs" } });
  const pBake = await pipe("cloud specimen bake", BAKE_CS), pVis = await pipe("cloud specimen visibility", VIS_CS);
  const linR = device.createSampler({ minFilter: "linear", magFilter: "linear", mipmapFilter: "linear", addressModeU: "repeat", addressModeV: "repeat", addressModeW: "repeat" });
  const linC = device.createSampler({ minFilter: "linear", magFilter: "linear" });
  const specimens = kinds.map((kind, i) => growSkeleton(kind, seed * 100 + i));
  const enc = device.createCommandEncoder();
  const g = VOX / 4;
  specimens.forEach((sp, i) => {
    const u = new Float32Array(4 + MAX_SPHERES * 4);
    u.set([sp.spheres.length, sp.box, i, reach]);
    sp.spheres.forEach((s, k) => u.set(s, 4 + k * 4));
    const buf = device.createBuffer({ size: u.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(buf, 0, u);
    const cp = enc.beginComputePass();
    cp.setPipeline(pBake);
    cp.setBindGroup(0, device.createBindGroup({ layout: pBake.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: buf } }, { binding: 1, resource: noise.base.createView() }, { binding: 2, resource: linR }, { binding: 3, resource: raw.createView() }] }));
    cp.dispatchWorkgroups(g, g, g); cp.end();
  });
  specimens.forEach((sp, i) => {
    const buf = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(buf, 0, new Float32Array([i, sp.box, 25.0, n]));
    const cp = enc.beginComputePass();
    cp.setPipeline(pVis);
    cp.setBindGroup(0, device.createBindGroup({ layout: pVis.getBindGroupLayout(0), entries: [{ binding: 0, resource: raw.createView() }, { binding: 1, resource: linC }, { binding: 2, resource: atlas.createView() }, { binding: 3, resource: { buffer: buf } }] }));
    cp.dispatchWorkgroups(g, g, g); cp.end();
  });
  device.queue.submit([enc.finish()]);
  device.queue.onSubmittedWorkDone().then(() => raw.destroy());
  return { atlas, view: atlas.createView(), count: n, specimens };
}
