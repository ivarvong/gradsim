// The stand: a camera-centred height field of the crowns about the eye, splatted from the tree instances themselves
// (every instance's crown as an ellipsoid dome, max over overlapping crowns), two nested levels: 1 m cells over
// 1,024 m and 6 m cells over 6,144 m. The G-buffer shaders of the meshes, the impostors and the canopy sheet read it
// to know where a leaf stands in the stand, not only in its own crown: how much of the sky its neighbours hide
// (standSky: a horizon search over the field, the crowns porous) and how much of the low sun's beam the crowns between
// it and the sun take (standSun: Beer-Lambert through the domes the beam crosses).
//
// Why (veg notebook r08): at the 6.6 deg morning sun the raster lit every crown with the open sky (lighting.js leaf
// branch: Esky on both faces), so the light other than the sun's beam on the canopy came out 2.3 x the path-traced
// reference's (ptv=2) and the crowns read flat and bright; halving it alone took the canopy FLIP from 0.40 to 0.30.
// The reference darkens a crown's flanks and the crowns low in the stand because their neighbours hide the sky.
//
// Rebuilt (a clear, a splat over the instances, then a probe per instance) when the eye moves 1/16 of the fine level,
// the sun moves or the streamed instances change: nothing runs per frame. The probe stores per instance the stand's
// sky share and sun share at four heights through the crown (base to top; the sun's from the crown's sunward edge),
// and the G-buffer shaders interpolate them by the leaf's height in its crown (standAt in VEG_BINDINGS).
// Heights in the field: u32, cm + 1 km, nearest cell.
import { computePipeline } from "../gpu.js";
export const STAND_N = 1024;
export const STAND_CELLS = [1, 6];

export const STAND_WGSL = /* wgsl */`
struct StandU { l0: vec4f, l1: vec4f, misc: vec4f }   // per level: x0, z0 (cell 0's corner), cell (m), 1 if built
/** Crown top height (W, m) in the stand at xz, or -1e4 where no crown stands (or outside the field). */
fn standH(xz: vec2f) -> f32 {
  var L = SU.l0; var base = 0u;
  var q = (xz - L.xy) / L.z;
  if (any(q < vec2f(0.0)) || any(q >= vec2f(${STAND_N}.0))) {
    L = SU.l1; base = ${STAND_N * STAND_N}u; q = (xz - L.xy) / L.z;
    if (any(q < vec2f(0.0)) || any(q >= vec2f(${STAND_N}.0))) { return -1e4; }
  }
  if (L.w < 0.5) { return -1e4; }
  let i = vec2u(q);
  let v = standF[base + i.y * ${STAND_N}u + i.x];
  if (v == 0u) { return -1e4; }
  return f32(v) * 0.01 - 1000.0;
}
fn standCell(xz: vec2f) -> f32 {
  let q = (xz - SU.l0.xy) / SU.l0.z;
  return select(SU.l1.z, SU.l0.z, all(q >= vec2f(8.0)) && all(q < vec2f(${STAND_N - 8}.0)));
}
/** The share of the sky (cosine-weighted, upper hemisphere) the stand leaves open at p (W): 8 azimuths, 5 distances
 *  from the own crown's edge out, the horizon angle over the crown tops there, the crowns porous (gap fraction 0.2).
 *  r0: the tree's own crown radius (its own crown is the baked crown term's business). rot: a rotation of the azimuths. */
// All four heights trace the same path through the field. Load each cell
// once and keep a separate horizon and optical depth for each height.
fn standSky(xz: vec2f, heights: vec4f, r0: f32, rot: f32) -> vec4f {
  if (SU.misc.x < 0.5) { return vec4f(1.0); }
  let cell = standCell(xz);
  let rs = max(r0 * 0.9, cell * 1.5);
  var acc = vec4f(0.0);
  for (var k = 0; k < 8; k++) {
    let a = (f32(k) + rot) * 0.7853982;
    let d = vec2f(cos(a), sin(a));
    var s2 = vec4f(0.0);
    var r = rs;
    for (var j = 0; j < 5; j++) {
      let h = max(vec4f(standH(xz + d * r)) - heights, vec4f(0.0));
      s2 = max(s2, h * h / (h * h + r * r));
      r *= 1.75;
    }
    acc += 1.0 - s2 * 0.8;
  }
  return acc / 8.0;
}
/** The share of the sun's beam reaching p (W) through the crowns of the stand: march toward the sun over the field;
 *  where the beam passes under a crown top (within the crown's depth, taken as 0.6 of its height above p's ground
 *  is not known here: a fixed 9 m), it is attenuated at a leaf-area density of 0.5 m^2/m^3 with G = 0.5. From r0 out. */
fn standSun(xz: vec2f, heights: vec4f, r0: f32, sun: vec3f) -> vec4f {
  if (SU.misc.x < 0.5 || sun.y <= 0.0) { return vec4f(1.0); }
  let hz = max(length(sun.xz), 1e-3);
  let dir = sun.xz / hz; let rise = sun.y / hz;
  let cell = standCell(xz);
  let step = max(cell, 1.5);
  var tau = vec4f(0.0);
  var t = max(r0, step);
  for (var k = 0; k < 24; k++) {
    let y = heights + rise * t;
    let h = standH(xz + dir * t);
    let inside = clamp(h - y, vec4f(0.0), vec4f(9.0)) / 9.0;   // under the top, fading in over the crown's upper 9 m
    tau += inside * step;
    t += step * (1.0 + f32(k) * 0.12);
    if (all(y > vec4f(SU.misc.y))) { break; }  // higher lanes already add zero
  }
  return exp(-0.25 * tau);
}`;

const splatWGSL = (STRIDE) => /* wgsl */`
struct Form { a: vec4f, b: vec4f }
struct Inst { a: vec4f, b: vec4f, c: vec4f }
struct SplatU { l0: vec4f, l1: vec4f, misc: vec4f, sun: vec4f }   // misc.x: instance count, y: the tallest crown top
@group(0) @binding(0) var<uniform> U: SplatU;
@group(0) @binding(1) var<storage, read> inst: array<Inst>;
@group(0) @binding(2) var<uniform> FM: array<Form, ${STRIDE}>;
@group(0) @binding(3) var<storage, read_write> F: array<atomic<u32>>;
struct Crown { R: f32, top: f32, base: f32 }
fn crownOf(I: Inst) -> Crown {
  let Fm = FM[u32(I.b.w + 0.5)];
  // place() in shaders.js: the form's scales for this instance.
  let sy = I.a.w / Fm.a.x;
  let sxz = sy * clamp(I.b.x * 1.25 / (Fm.a.z * sy), 0.72, 1.6);
  var c: Crown; c.R = max(Fm.a.z * sxz, 0.5); c.top = I.a.y + I.a.w; c.base = I.a.y + Fm.a.w * sy;
  return c;
}
@compute @workgroup_size(64) fn splat(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= u32(U.misc.x)) { return; }
  let I = inst[i];
  if (I.a.w <= 0.0) { return; }
  let C = crownOf(I); let R = C.R; let top = C.top; let base = C.base;
  let ry = max((top - base) * 0.5, 0.5); let cy = top - ry;
  var L = U.l0; var off = 0u;
  if (id.y == 1u) { L = U.l1; off = ${STAND_N * STAND_N}u; }
  let q0 = vec2i(floor((I.a.xz - R - L.xy) / L.z)); let q1 = vec2i(floor((I.a.xz + R - L.xy) / L.z));
  if (any(q1 < vec2i(0)) || any(q0 >= vec2i(${STAND_N}))) { return; }
  let a = max(q0, vec2i(0)); let b = min(q1, vec2i(${STAND_N - 1}));
  if (any(b - a > vec2i(64))) { return; }
  for (var y = a.y; y <= b.y; y++) { for (var x = a.x; x <= b.x; x++) {
    let c = L.xy + (vec2f(f32(x), f32(y)) + 0.5) * L.z;
    let dd = distance(c, I.a.xz) / R;
    // A cell the crown covers at all (its centre inside, or the crown smaller than the cell): the dome's height there.
    let e = select(dd, 0.0, R < L.z * 0.7 && dd < 1.0 + L.z / R);
    if (e >= 1.0) { continue; }
    let h = cy + ry * sqrt(1.0 - e * e);
    atomicMax(&F[off + u32(y) * ${STAND_N}u + u32(x)], u32(max((h + 1000.0) * 100.0, 1.0)));
  } }
}`;


// The probe reads the field back (no atomics needed: a second binding of the same buffer in its own pass).
const probeWGSL = (STRIDE) => /* wgsl */`
struct Form { a: vec4f, b: vec4f }
struct Inst { a: vec4f, b: vec4f, c: vec4f }
@group(0) @binding(0) var<uniform> SU: StandUP;
@group(0) @binding(1) var<storage, read> inst: array<Inst>;
@group(0) @binding(2) var<uniform> FM: array<Form, ${STRIDE}>;
@group(0) @binding(3) var<storage, read> standF: array<u32>;
@group(0) @binding(4) var<storage, read_write> standI: array<vec4u>;
struct StandUP { l0: vec4f, l1: vec4f, misc: vec4f, sun: vec4f }
` + STAND_WGSL.replace("struct StandU { l0: vec4f, l1: vec4f, misc: vec4f }   // per level: x0, z0 (cell 0's corner), cell (m), 1 if built", "") + /* wgsl */`
@compute @workgroup_size(64) fn probe(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= u32(SU.misc.x)) { return; }
  let I = inst[i];
  if (I.a.w <= 0.0) { standI[i] = vec4u(0xffffffffu); return; }
  let Fm = FM[u32(I.b.w + 0.5)];
  let sy = I.a.w / Fm.a.x;
  let sxz = sy * clamp(I.b.x * 1.25 / (Fm.a.z * sy), 0.72, 1.6);
  let R = max(Fm.a.z * sxz, 0.5); let top = I.a.y + I.a.w; let base = I.a.y + Fm.a.w * sy;
  let sun = SU.sun.xyz;
  let edge = I.a.xz + normalize(sun.xz + vec2f(1e-5, 0.0)) * R * 0.8;
  let heights = mix(vec4f(base), vec4f(top), vec4f(0.125, 0.375, 0.625, 0.875));
  let a = standSky(I.a.xz, heights, R, fract(f32(i) * 0.618)); let b = standSun(edge, heights, R * 0.2, sun);
  standI[i] = vec4u(pack2x16unorm(a.xy), pack2x16unorm(a.zw), pack2x16unorm(b.xy), pack2x16unorm(b.zw));
}`;

export async function createStand(ctx, { shader, instB, fmB, NF, count }) {
  const { gpu } = ctx, { device } = gpu;
  const N = STAND_N, field = device.createBuffer({ label: "veg stand field", size: 2 * N * N * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
  // Per instance: sky share at four heights, sun share at four heights, 16 bits each (10 MB less at Westchester than as floats). Starts at 1 (open sky, full sun).
  const per = device.createBuffer({ label: "veg stand per instance", size: Math.max(1, count) * 16, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
  device.queue.writeBuffer(per, 0, new Uint32Array(Math.max(1, count) * 4).fill(0xffffffff));
  const sU = new Float32Array(16), sB = device.createBuffer({ size: 64, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const mS = await shader(gpu, "veg stand splat", splatWGSL(NF)), mP = await shader(gpu, "veg stand probe", probeWGSL(NF));
  const pS = await computePipeline(device, { label: "veg stand splat", layout: "auto", compute: { module: mS, entryPoint: "splat" } });
  const pP = await computePipeline(device, { label: "veg stand probe", layout: "auto", compute: { module: mP, entryPoint: "probe" } });
  const bS = device.createBindGroup({ layout: pS.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: sB } }, { binding: 1, resource: { buffer: instB } }, { binding: 2, resource: { buffer: fmB } }, { binding: 3, resource: { buffer: field } }] });
  const bP = device.createBindGroup({ layout: pP.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: sB } }, { binding: 1, resource: { buffer: instB } }, { binding: 2, resource: { buffer: fmB } }, { binding: 3, resource: { buffer: field } }, { binding: 4, resource: { buffer: per } }] });
  let key = null, builds = 0;
  return {
    per, bytes: field.size + per.size,
    get builds() { return builds; },
    /** eye, sun: W; version: changes when the streamed instances change; maxTop: the tallest crown top (W, m). */
    update(eye, sun, version, maxTop) {
      const c0 = STAND_CELLS[0], c1 = STAND_CELLS[1], g0 = N * c0 / 16, g1 = N * c1 / 16;
      const x0 = Math.round(eye[0] / g0) * g0 - N * c0 / 2, z0 = Math.round(eye[2] / g0) * g0 - N * c0 / 2;
      const x1 = Math.round(eye[0] / g1) * g1 - N * c1 / 2, z1 = Math.round(eye[2] / g1) * g1 - N * c1 / 2;
      const k = [x0, z0, x1, z1, version, sun.map((v) => v.toFixed(3))].join();
      if (k === key) return false;
      key = k; builds++;
      sU.set([x0, z0, c0, 1, x1, z1, c1, 1, count, maxTop + 2, 1, 0, sun[0], sun[1], sun[2], 0]);
      device.queue.writeBuffer(sB, 0, sU);
      const enc = device.createCommandEncoder({ label: "veg stand" });
      enc.clearBuffer(field);
      let p = enc.beginComputePass({ timestampWrites: ctx.prof?.writes("stand-splat") });
      p.setPipeline(pS); p.setBindGroup(0, bS); p.dispatchWorkgroups(Math.ceil(Math.max(1, count) / 64), 2);
      p.end();
      p = enc.beginComputePass({ timestampWrites: ctx.prof?.writes("stand-probe") });
      p.setPipeline(pP); p.setBindGroup(0, bP); p.dispatchWorkgroups(Math.ceil(Math.max(1, count) / 64));
      p.end();
      device.queue.submit([enc.finish()]);
      return true;
    },
  };
}
