// The houses of a made square (data/houses.js): one shape, walls with a gabled roof over them or a flat one, told apart by their own numbers. Those of the
// blocks about the eye that the camera sees are drawn, and the near ones' shadows.
import { shader } from "../gpu.js";
import { FRAME_WGSL } from "../shaders/common.js";
import { GBUF_WGSL } from "../terrain.js";
import { HOUSE_FLOATS, MOST, BLOCK } from "../data/houses.js";

/** From how far (m) a house is drawn, and a flat roof the same: a house is two pixels of a phone's picture there. CHOSEN. */
const REACH = 9000;
const WGSL_HOUSES = FRAME_WGSL + GBUF_WGSL + /* wgsl */`
@group(0) @binding(0) var<uniform> F: Frame;
@group(1) @binding(0) var<uniform> U: vec4f;      // W of the square's corner, night, wet
struct VOut { @builtin(position) pos: vec4f, @location(0) cur: vec4f, @location(1) prev: vec4f, @location(2) world: vec3f, @location(3) normal: vec3f, @location(4) uv: vec2f, @location(5) @interpolate(flat) what: vec3f }
// 18 corners of walls and gables, then the roof: two slopes with eaves (or a flat lid). p: along, up (0 foot, 1 eaves, 2 ridge), across.
const P = array<vec3f, 42>(
  vec3f(-1,0,-1), vec3f(-1,1,-1), vec3f(1,1,-1), vec3f(-1,0,-1), vec3f(1,1,-1), vec3f(1,0,-1),
  vec3f(1,0,1), vec3f(1,1,1), vec3f(-1,1,1), vec3f(1,0,1), vec3f(-1,1,1), vec3f(-1,0,1),
  vec3f(1,0,-1), vec3f(1,1,-1), vec3f(1,1,1), vec3f(1,0,-1), vec3f(1,1,1), vec3f(1,0,1),
  vec3f(-1,0,1), vec3f(-1,1,1), vec3f(-1,1,-1), vec3f(-1,0,1), vec3f(-1,1,-1), vec3f(-1,0,-1),
  vec3f(1,1,-1), vec3f(1,2,0), vec3f(1,1,1), vec3f(-1,1,1), vec3f(-1,2,0), vec3f(-1,1,-1),
  vec3f(-1,1,-1), vec3f(-1,2,0), vec3f(1,2,0), vec3f(-1,1,-1), vec3f(1,2,0), vec3f(1,1,-1),
  vec3f(1,1,1), vec3f(1,2,0), vec3f(-1,2,0), vec3f(1,1,1), vec3f(-1,2,0), vec3f(-1,1,1));
fn corner(v: u32, a: vec4f, b: vec4f) -> vec3f {
  let q = P[v]; let eaves = select(0.0, 0.35, v >= 30u); let up = select(select(b.z, b.z + b.w, q.y > 1.5), -1.2, q.y < 0.5);
  let along = q.x * (b.x + eaves); let across = q.z * (b.y + eaves); let drop = select(0.0, eaves * b.w / b.y, v >= 30u && abs(q.z) > 0.5);
  let c = cos(a.w); let s = sin(a.w);
  // (The heading turns from east toward north, which is -z.)
  return vec3f(a.x + U.x + c * along + s * across, a.y + up - drop, a.z + U.y - s * along + c * across);
}
@vertex fn vs(@builtin(vertex_index) v: u32, @location(0) a: vec4f, @location(1) b: vec4f) -> VOut {
  var o: VOut; let world = corner(v, a, b); let t = v / 3u * 3u; let p0 = corner(t, a, b); let n = cross(corner(t + 1u, a, b) - p0, corner(t + 2u, a, b) - p0);
  let rel = curve(world - F.camPos.xyz);
  o.pos = F.viewProj * vec4f(rel, 1.0); o.cur = F.viewProjNJ * vec4f(rel, 1.0); o.prev = F.prevViewProj * vec4f(curve(world - F.prevCamPos.xyz), 1.0);
  o.world = world; o.normal = n; let q = P[v];
  o.uv = vec2f(select(q.z * b.y, q.x * b.x, v < 12u || v >= 30u), world.y - a.y);
  o.what = vec3f(select(0.0, 1.0, v >= 30u), fract(floor(a.w / 6.2831853) * 0.6180340), select(0.0, 1.0, b.w <= 0.0));
  return o;
}
@vertex fn vsShadow(@builtin(vertex_index) v: u32, @location(0) a: vec4f, @location(1) b: vec4f) -> @builtin(position) vec4f { return F.viewProj * vec4f(curve(corner(v, a, b) - F.camPos.xyz), 1.0); }
@fragment fn fs(i: VOut) -> GOut {
  var o: GOut; var N = normalize(i.normal + vec3f(0.0, 1e-5, 0.0)); if (dot(N, F.camPos.xyz - i.world) < 0.0) { N = -N; }
  let r = i.what.y; let pick = u32(fract(r * 7.31) * 6.0); let roofs = u32(fract(r * 13.7) * 5.0);
  var walls = array<vec3f, 6>(vec3f(0.62, 0.61, 0.57), vec3f(0.50, 0.45, 0.36), vec3f(0.30, 0.13, 0.085), vec3f(0.36, 0.38, 0.39), vec3f(0.55, 0.52, 0.42), vec3f(0.24, 0.29, 0.32));
  var tops = array<vec3f, 5>(vec3f(0.075, 0.072, 0.070), vec3f(0.13, 0.105, 0.085), vec3f(0.17, 0.165, 0.155), vec3f(0.10, 0.095, 0.10), vec3f(0.19, 0.12, 0.085));
  var albedo = walls[pick]; var rough = 0.85; var matId = 0.0; var param = 0.0;
  let fine = max(fwidth(i.uv.x), fwidth(i.uv.y));
  if (i.what.x > 0.5) { albedo = tops[roofs] * (0.9 + 0.2 * vnoise(i.world.xz * 1.7)); if (i.what.z > 0.5) { albedo = mix(vec3f(0.34, 0.33, 0.31), vec3f(0.14), step(0.6, r)); } }
  else if (i.uv.y > 0.5) {
    // Windows, 1.0 by 1.3 m, one to 2.7 m of wall and a storey; gone to their share of the wall as they get smaller than a pixel.
    let f = fract(vec2f(i.uv.x / 2.7, (i.uv.y - 0.2) / 2.7)); let pane = step(0.32, f.x) * step(f.x, 0.68) * step(0.28, f.y) * step(f.y, 0.76);
    let share = mix(pane, 0.17, smoothstep(0.25, 1.2, fine)); let cell = floor(vec2f(i.uv.x / 2.7, (i.uv.y - 0.2) / 2.7));
    albedo = mix(albedo, vec3f(0.03, 0.035, 0.04), share); rough = mix(rough, 0.15, pane * step(fine, 0.5));
    let lit = step(0.72, hash21(cell + floor(r * 911.0))) * smoothstep(0.25, 0.6, U.z);
    if (lit * pane > 0.5 && fine < 1.2) { albedo = vec3f(0.95, 0.72, 0.45); matId = 4.0; param = sqrt(25.0 / 4000.0); }
  }
  rough = mix(rough, 0.3, U.w * sat(N.y));
  o.albedo = vec4f(albedo, rough); o.normal = vec4f(N, matId); o.mat = vec4f(0.0, 1.0, param, 0.0); o.motion = vec4f(motionOf(i.cur, i.prev), 0.0, 0.0);
  return o;
}`;
export const WGSL = { houses: WGSL_HOUSES };

export default async function createHouses(ctx, shared) {
  const { gpu, frameBuffer, shadowFrames, GB, world } = ctx, { device } = gpu;
  if (!ctx.country) return null;
  const module = await shader(gpu, "houses", WGSL_HOUSES), V = GPUShaderStage.VERTEX, VF = V | GPUShaderStage.FRAGMENT;
  const bgl0 = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: VF, buffer: {} }] }), bgl1 = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: VF, buffer: {} }] });
  const layout = device.createPipelineLayout({ bindGroupLayouts: [bgl0, bgl1] }), buffers = [{ arrayStride: HOUSE_FLOATS * 4, stepMode: "instance", attributes: [{ shaderLocation: 0, offset: 0, format: "float32x4" }, { shaderLocation: 1, offset: 16, format: "float32x4" }] }];
  const pipeline = device.createRenderPipeline({ label: "houses", layout, vertex: { module, entryPoint: "vs", buffers }, fragment: { module, entryPoint: "fs", targets: GB.map((format) => ({ format })) },
    primitive: { topology: "triangle-list", cullMode: "none" }, depthStencil: { format: "depth32float", depthWriteEnabled: true, depthCompare: "greater" } });
  const shadowPipeline = device.createRenderPipeline({ label: "houses shadow", layout, vertex: { module, entryPoint: "vsShadow", buffers }, primitive: { topology: "triangle-list", cullMode: "none", ...(gpu.features.has("depth-clip-control") ? { unclippedDepth: true } : {}) },
    depthStencil: { format: "depth32float", depthWriteEnabled: true, depthCompare: "greater", depthBias: -2, depthBiasSlopeScale: -2.0 } });
  const ub = device.createBuffer({ label: "houses", size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }), group = (b) => device.createBindGroup({ layout: bgl0, entries: [{ binding: 0, resource: { buffer: b } }] });
  const g0 = group(frameBuffer), g0s = shadowFrames.map(group), g1 = device.createBindGroup({ layout: bgl1, entries: [{ binding: 0, resource: { buffer: ub } }] });
  let vb = null, held = null, drawn = 0;
  /** The square's houses, when it is another one. */
  function take() {
    const H = world.made?.houses ?? null;
    if (H === held) return;
    held = H;
    if (!H?.count) return;
    vb ??= device.createBuffer({ label: "houses", size: MOST * HOUSE_FLOATS * 4, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(vb, 0, H.data);
  }
  /** Draw the blocks that `sees` (middle x, z, radius), neighbours along a row in one go. */
  function blocks(pass, sees) {
    if (!held?.count) return;
    const { starts, blocks: n } = held, T = world.terrain, w = BLOCK * T.dx, d = BLOCK * T.dz, r = Math.hypot(w, d) / 2 + 30;
    pass.setVertexBuffer(0, vb);
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
      const from = starts[i * n + j];
      let to = from; while (j < n && sees(T.x0 + (j + 0.5) * w, T.z0 + (i + 0.5) * d, r)) { to = starts[i * n + j + 1]; j++; }
      if (to > from) { pass.draw(42, to - from, 0, from); drawn += to - from; }
    }
  }
  return {
    get stats() { return { houses: held?.count ?? 0, drawn }; },
    update() { take(); device.queue.writeBuffer(ub, 0, new Float32Array([world.terrain.x0, world.terrain.z0, shared.env.night, shared.env.wet])); },
    drawGBuffer(pass, st) {
      drawn = 0; pass.setPipeline(pipeline); pass.setBindGroup(0, g0); pass.setBindGroup(1, g1);
      const { eye, planes } = st, y = world.terrain.heights[world.terrain.heights.length >> 1];
      blocks(pass, (x, z, r) => { if (Math.hypot(x - eye[0], z - eye[2]) > REACH + r) return false; for (const p of planes ?? []) if (p[0] * x + p[1] * y + p[2] * z + p[3] < -(r + 300 * Math.abs(p[1]))) return false; return true; });
    },
    drawShadow(pass, k, cascade) {
      if (k > 1) return;
      const c = cascade.centre, R = cascade.r + 100; pass.setPipeline(shadowPipeline); pass.setBindGroup(0, g0s[k]); pass.setBindGroup(1, g1);
      blocks(pass, (x, z, r) => Math.hypot(x - c[0], z - c[2]) < R + r);
    },
  };
}
