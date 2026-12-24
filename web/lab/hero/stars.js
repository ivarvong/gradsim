// The night sky's own lights: the Yale Bright Star Catalogue (gfx/stars.js) and the Moon's disc with its phase, as sprites
// at infinity drawn into the lit picture before the clouds go over it. Each is dimmed by the air along its line of sight.
//
//   stars   point sources of 10^(-0.4 (m + 14.18)) lux, laid on the same footprint as the runway lights (lights.js): which of them
//           show is left to the exposure and the sky behind them.
//   Moon    Lommel-Seeliger over its lit part (no limb darkening at full, a soft terminator), so scaled that the disc sums to
//           Krisciunas and Schaefer's illuminance at its phase (gfx/moon.js). By night the light the scene is lit by is the
//           Moon's (renderer.js lightOf); its disc is this one's, not the lighting pass's round one (F.pad1.x).
import { shader } from "./gpu.js";
import { FRAME_WGSL, ATMOS_WGSL } from "./shaders/common.js";
import { equatorialToScene, julianDay, parseStars, starVertices } from "../../gfx/stars.js";
import { lommelSeeligerDiscMean, MOON_MEAN_RADIUS, moonIlluminance, phaseAngle } from "../../gfx/moon.js";

const RAD = Math.PI / 180;
/** The Sun's altitude (degrees) below which stars are looked for: Venus aside, none shows to the eye before civil dusk is half over. */
const DUSK = -3;

const SKY_WGSL = FRAME_WGSL + ATMOS_WGSL + /* wgsl */`
struct Sky { x: vec4f, y: vec4f, z: vec4f, moon: vec4f, sun: vec4f }   // J2000 axes in W; the Moon's direction and radius (tan); the Sun's, and the disc's luminance per Lommel-Seeliger unit
@group(0) @binding(0) var<uniform> F: Frame;
@group(0) @binding(1) var transT: texture_2d<f32>;
@group(0) @binding(2) var lin: sampler;
@group(0) @binding(3) var<uniform> K: Sky;
struct VOut { @builtin(position) pos: vec4f, @location(0) q: vec2f, @location(1) color: vec3f }
fn through(dir: vec3f) -> vec3f { return transLut(transT, lin, max((F.camPos.y - F.camPos.w) * 0.001, 0.0005), dir.y) * smoothstep(-0.003, 0.003, dir.y); }
/** A sprite's corner about a direction: the far plane (reversed depth: 0), so whatever stands in front hides it. */
fn corner(vi: u32) -> vec2f { return vec2f(f32(vi & 1u), f32((vi >> 1u) & 1u)) * 2.0 - 1.0; }
const RPX: f32 = 3.0;
@vertex fn star(@builtin(vertex_index) vi: u32, @location(0) at: vec3f, @location(1) lux: f32, @location(2) rgb: vec3f) -> VOut {
  let dir = K.x.xyz * at.x + K.y.xyz * at.y + K.z.xyz * at.z;
  let clip = F.viewProj * vec4f(dir, 0.0); let q = corner(vi) * RPX;
  let px = 2.0 * F.proj.y / F.res.y;
  var o: VOut;
  o.pos = vec4f(clip.xy + q * 2.0 * F.res.zw * clip.w, 0.0, clip.w); o.q = q;
  o.color = rgb * through(dir) * lux / (px * px * 2.0 * PI * 0.85 * 0.85) * F.sunE.w;
  if (dir.y < -0.003 || clip.w <= 0.0) { o.pos = vec4f(0.0, 0.0, -1.0, 1.0); }
  return o;
}
@fragment fn starlight(i: VOut) -> @location(0) vec4f { return vec4f(min(i.color * exp(-dot(i.q, i.q) / (2.0 * 0.85 * 0.85)), vec3f(300.0)), 0.0); }
@vertex fn moon(@builtin(vertex_index) vi: u32) -> VOut {
  let dir = K.moon.xyz; let right = normalize(cross(dir, vec3f(0.0, 1.0, 0.0))); let up = cross(right, dir); let grow = 1.0 + 2.0 * F.proj.y / F.res.y / K.moon.w;
  let q = corner(vi) * grow; let clip = F.viewProj * vec4f(dir + (right * q.x + up * q.y) * K.moon.w, 0.0);
  var o: VOut; o.pos = vec4f(clip.xy, 0.0, clip.w); o.q = q; o.color = through(dir) * K.sun.w * F.sunE.w;
  return o;
}
@fragment fn moonlight(i: VOut) -> @location(0) vec4f {
  let r = length(i.q); let edge = fwidth(r);
  let mu = sqrt(max(1.0 - r * r, 0.0)); let dir = K.moon.xyz; let right = normalize(cross(dir, vec3f(0.0, 1.0, 0.0)));
  let n = right * i.q.x + cross(right, dir) * i.q.y - dir * mu; let mu0 = max(dot(n, K.sun.xyz), 0.0);
  return vec4f(min(vec3f(1.0, 0.97, 0.90) * i.color * (mu0 / max(mu0 + mu, 1e-3)) * (1.0 - smoothstep(1.0 - edge, 1.0, r)), vec3f(300.0)), 0.0);
}`;
export const WGSL = { stars: SKY_WGSL };

/** `catalogue()` -> Promise of the star file's bytes, asked for at the first dusk. */
export async function createStars(gpu, frameBuffer, atmo, catalogue) {
  const { device } = gpu, module = await shader(gpu, "stars", SKY_WGSL);
  const { UNIFORM, VERTEX, COPY_DST } = GPUBufferUsage, both = GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT;
  const layout = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: both, buffer: {} }, { binding: 1, visibility: both, texture: {} }, { binding: 2, visibility: both, sampler: {} }, { binding: 3, visibility: both, buffer: {} }] });
  const add = { srcFactor: "one", dstFactor: "one" };
  const pipeline = (vertex, fragment, buffers = []) => device.createRenderPipelineAsync({
    label: vertex, layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }), vertex: { module, entryPoint: vertex, buffers }, primitive: { topology: "triangle-strip" },
    fragment: { module, entryPoint: fragment, targets: [{ format: "rgba16float", blend: { color: add, alpha: { srcFactor: "zero", dstFactor: "one" } } }] },
    depthStencil: { format: "depth32float", depthWriteEnabled: false, depthCompare: "greater-equal" } });
  const [starP, moonP] = await Promise.all([pipeline("star", "starlight", [{ arrayStride: 28, stepMode: "instance",
    attributes: [{ shaderLocation: 0, offset: 0, format: "float32x3" }, { shaderLocation: 1, offset: 12, format: "float32" }, { shaderLocation: 2, offset: 16, format: "float32x3" }] }]), pipeline("moon", "moonlight")]);
  const K = new Float32Array(20), buffer = device.createBuffer({ label: "stars", size: K.byteLength, usage: UNIFORM | COPY_DST });
  const group = device.createBindGroup({ layout, entries: [{ binding: 0, resource: { buffer: frameBuffer } }, { binding: 1, resource: atmo.trans.createView() }, { binding: 2, resource: device.createSampler({ magFilter: "linear", minFilter: "linear" }) }, { binding: 3, resource: { buffer } }] });
  let vertices = null, count = 0, asked = false, night = false, moonUp = false;
  const ask = () => {
    asked = true;
    catalogue().then((bytes) => {
      const cat = parseStars(bytes), data = starVertices(cat);
      vertices = device.createBuffer({ label: "stars", size: data.byteLength, usage: VERTEX | COPY_DST });
      device.queue.writeBuffer(vertices, 0, data); count = cat.count;
    }).catch((err) => console.warn("The stars were not loaded:", err));
  };
  return {
    get count() { return count; }, get moonDrawn() { return moonUp; },
    /** The sky over (lat, lon) at `date`; `sun`, `moon` { azimuth, altitude } in degrees, unit vectors made by `dirOf`. */
    update({ date, lat, lon, sun, moon }, dirOf) {
      night = sun.altitude < DUSK; moonUp = !!moon && moon.altitude > -1;
      if (night && !asked) ask();
      if (night) { const m = equatorialToScene(julianDay(date), lat, lon); for (let k = 0; k < 3; k++) K.set(m.subarray(k * 3, k * 3 + 3), k * 4); }
      if (moonUp) {
        const at = dirOf(moon.azimuth, moon.altitude), from = dirOf(sun.azimuth, sun.altitude), phase = phaseAngle(from, at), r = Math.tan(MOON_MEAN_RADIUS * RAD);
        K.set([...at, r], 12); K.set([...from, moonIlluminance(phase) / (Math.PI * r * r) / Math.max(lommelSeeligerDiscMean(phase), 1e-4)], 16);
      }
      if (night || moonUp) device.queue.writeBuffer(buffer, 0, K);
    },
    draw(pass) {
      if (!moonUp && !(night && vertices)) return;
      pass.setBindGroup(0, group);
      if (night && vertices) { pass.setPipeline(starP); pass.setVertexBuffer(0, vertices); pass.draw(4, count); }
      if (moonUp) { pass.setPipeline(moonP); pass.draw(4); }
    },
  };
}
