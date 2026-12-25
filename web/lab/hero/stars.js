// The night sky's own lights: the Yale Bright Star Catalogue (gfx/stars.js) and the Moon's disc with its phase, as sprites
// at infinity drawn into the lit picture before the clouds go over it. Each is dimmed by the air along its line of sight.
//
//   stars   point sources of 10^(-0.4 (m + 14.18)) lux, laid on the same footprint as the runway lights (lights.js): which of them
//           show is left to the exposure and the sky behind them.
//   Moon    its own face: Clementine's albedo map (web/world/regions.json sky.moon_albedo, bake/moon.py) turned as it is seen from here
//           at that instant (observer.js moonOrientation), at its size of that hour, flattened by refraction near the horizon.
//           Lommel-Seeliger over its lit part (no limb darkening at full, a soft terminator), so scaled that the disc sums to
//           Krisciunas and Schaefer's illuminance at its phase (gfx/moon.js). By night the light the scene is lit by is the
//           Moon's (renderer.js lightOf); its disc is this one's, not the lighting pass's round one (F.pad1.x).
//           An eye settled on the night still sees the seas on a full Moon, which one exposure for the whole picture burns out: the
//           disc is held to FACE of white where it is large enough to have a face, and to a glare of 4 where it is a lamp in the sky.
import { shader } from "./gpu.js";
import { FRAME_WGSL, ATMOS_WGSL } from "./shaders/common.js";
import { equatorialToScene, julianDay, parseStars, starVertices } from "../../gfx/stars.js";
import { lommelSeeligerDiscMean, MOON_MEAN_RADIUS, moonIlluminance, phaseAngle } from "../../gfx/moon.js";
import { moonOrientation, refractedDisc } from "../../observer.js";

const RAD = Math.PI / 180;
/** The Sun's altitude (degrees) below which stars are looked for: Venus aside, none shows to the eye before civil dusk is half over. */
const DUSK = -3;

const SKY_WGSL = FRAME_WGSL + ATMOS_WGSL + /* wgsl */`
struct Sky { x: vec4f, y: vec4f, z: vec4f, moon: vec4f, sun: vec4f, mx: vec4f, my: vec4f, mz: vec4f }
// x, y, z: J2000 axes in W. moon: its direction and radius (tan). sun: the Sun's direction, and the disc's luminance per Lommel-Seeliger
// unit. mx, my, mz: the Moon's axes in W (0 E, 90 E, north); mx.w its upright radius over the level one, my.w 1 / the map's near-side mean (0: no map yet).
@group(0) @binding(0) var<uniform> F: Frame;
@group(0) @binding(1) var transT: texture_2d<f32>;
@group(0) @binding(2) var lin: sampler;
@group(0) @binding(3) var<uniform> K: Sky;
@group(0) @binding(4) var face: texture_2d<f32>;
@group(0) @binding(5) var round: sampler;
struct VOut { @builtin(position) pos: vec4f, @location(0) q: vec2f, @location(1) color: vec3f }
/** How far below level the eye's horizon lies: what stands on it hides the rest (the depth test). */
fn dip() -> f32 { return sqrt(2.0 * max(F.camPos.y - F.camPos.w, 0.0) / EARTH_R); }
fn through(dir: vec3f) -> vec3f { return transLut(transT, lin, max((F.camPos.y - F.camPos.w) * 0.001, 0.0005), max(dir.y, -0.95 * dip())) * smoothstep(-0.003, 0.003, dir.y + dip()); }
/** A sprite's corner about a direction: the far plane (reversed depth: 0), so whatever stands in front hides it. */
fn corner(vi: u32) -> vec2f { return vec2f(f32(vi & 1u), f32((vi >> 1u) & 1u)) * 2.0 - 1.0; }
const RPX: f32 = 3.0;
const FACE: f32 = 0.6;
@vertex fn star(@builtin(vertex_index) vi: u32, @location(0) at: vec3f, @location(1) lux: f32, @location(2) rgb: vec3f) -> VOut {
  let dir = K.x.xyz * at.x + K.y.xyz * at.y + K.z.xyz * at.z;
  let clip = F.viewProj * vec4f(dir, 0.0); let q = corner(vi) * RPX;
  let px = 2.0 * F.proj.y / F.res.y;
  var o: VOut;
  o.pos = vec4f(clip.xy + q * 2.0 * F.res.zw * clip.w, 0.0, clip.w); o.q = q;
  o.color = rgb * through(dir) * lux / (px * px * 2.0 * PI * 0.85 * 0.85) * F.sunE.w;
  if (dir.y < -0.003 - dip() || clip.w <= 0.0) { o.pos = vec4f(0.0, 0.0, -1.0, 1.0); }
  return o;
}
@fragment fn starlight(i: VOut) -> @location(0) vec4f { return vec4f(min(i.color * exp(-dot(i.q, i.q) / (2.0 * 0.85 * 0.85)), vec3f(300.0)), 0.0); }
@vertex fn moon(@builtin(vertex_index) vi: u32) -> VOut {
  let dir = K.moon.xyz; let right = normalize(cross(dir, vec3f(0.0, 1.0, 0.0))); let up = cross(right, dir); let grow = 1.0 + 2.0 * F.proj.y / F.res.y / K.moon.w;
  let q = corner(vi) * grow; let clip = F.viewProj * vec4f(dir + (right * q.x + up * q.y * K.mx.w) * K.moon.w, 0.0);
  let color = through(dir) * K.sun.w * F.sunE.w;
  let most = mix(4.0, FACE, smoothstep(6.0, 40.0, K.moon.w * F.proj.y * F.res.y * 0.5));   // by its radius in pixels
  var o: VOut; o.pos = vec4f(clip.xy, 0.0, clip.w); o.q = q; o.color = color * min(1.0, most / max(0.5 * dot(color, vec3f(0.2126, 0.7152, 0.0722)), 1e-9));
  return o;
}
@fragment fn moonlight(i: VOut) -> @location(0) vec4f {
  let r = length(i.q); let edge = fwidth(r);
  let mu = sqrt(max(1.0 - r * r, 0.0)); let dir = K.moon.xyz; let right = normalize(cross(dir, vec3f(0.0, 1.0, 0.0)));
  let n = right * i.q.x + cross(right, dir) * i.q.y - dir * mu; let mu0 = max(dot(n, K.sun.xyz), 0.0);
  let b = vec3f(dot(n, K.mx.xyz), dot(n, K.my.xyz), dot(n, K.mz.xyz));   // on the Moon: 0 E, 90 E, north
  let a = select(1.0, textureSample(face, round, vec2f(atan2(b.y, b.x) / (2.0 * PI) + 0.5, 0.5 - asin(clamp(b.z, -1.0, 1.0)) / PI)).r * K.my.w, K.my.w > 0.0);
  return vec4f(min(vec3f(1.0, 0.97, 0.90) * i.color * a * (mu0 / max(mu0 + mu, 1e-3)) * (1.0 - smoothstep(1.0 - edge, 1.0, r)), vec3f(300.0)), 0.0);
}`;
export const WGSL = { stars: SKY_WGSL };

/** `catalogue()` -> Promise of the star file's bytes, asked for at the first dusk; `moonMap()` -> of { bytes, mean }, once the Moon is up. */
export async function createStars(gpu, frameBuffer, atmo, catalogue, moonMap = null, mipper = null) {
  const { device } = gpu, module = await shader(gpu, "stars", SKY_WGSL);
  const { UNIFORM, VERTEX, COPY_DST } = GPUBufferUsage, both = GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT;
  const layout = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: both, buffer: {} }, { binding: 1, visibility: both, texture: {} }, { binding: 2, visibility: both, sampler: {} }, { binding: 3, visibility: both, buffer: {} }, { binding: 4, visibility: both, texture: {} }, { binding: 5, visibility: both, sampler: {} }] });
  const add = { srcFactor: "one", dstFactor: "one" };
  const pipeline = (vertex, fragment, buffers = []) => device.createRenderPipelineAsync({
    label: vertex, layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }), vertex: { module, entryPoint: vertex, buffers }, primitive: { topology: "triangle-strip" },
    fragment: { module, entryPoint: fragment, targets: [{ format: "rgba16float", blend: { color: add, alpha: { srcFactor: "zero", dstFactor: "one" } } }] },
    depthStencil: { format: "depth32float", depthWriteEnabled: false, depthCompare: "greater-equal" } });
  const [starP, moonP] = await Promise.all([pipeline("star", "starlight", [{ arrayStride: 28, stepMode: "instance",
    attributes: [{ shaderLocation: 0, offset: 0, format: "float32x3" }, { shaderLocation: 1, offset: 12, format: "float32" }, { shaderLocation: 2, offset: 16, format: "float32x3" }] }]), pipeline("moon", "moonlight")]);
  const K = new Float32Array(32), buffer = device.createBuffer({ label: "stars", size: K.byteLength, usage: UNIFORM | COPY_DST });
  const lin = device.createSampler({ magFilter: "linear", minFilter: "linear" }), round = device.createSampler({ magFilter: "linear", minFilter: "linear", mipmapFilter: "linear", maxAnisotropy: 4, addressModeU: "repeat" });
  const bind = (face) => device.createBindGroup({ layout, entries: [{ binding: 0, resource: { buffer: frameBuffer } }, { binding: 1, resource: atmo.trans.createView() }, { binding: 2, resource: lin }, { binding: 3, resource: { buffer } }, { binding: 4, resource: face.createView() }, { binding: 5, resource: round }] });
  let group = bind(device.createTexture({ label: "moon", size: [1, 1], format: "rgba8unorm", usage: GPUTextureUsage.TEXTURE_BINDING })), mean = 0, mapAsked = !moonMap;
  const askMap = () => {
    mapAsked = true;
    moonMap().then(async (map) => {
      if (!map) return;
      const image = await createImageBitmap(new Blob([map.bytes])), { width, height } = image, U = GPUTextureUsage;
      const face = device.createTexture({ label: "moon", size: [width, height], format: "rgba8unorm", mipLevelCount: mipper ? Math.floor(Math.log2(width)) + 1 : 1, usage: U.TEXTURE_BINDING | U.COPY_DST | U.RENDER_ATTACHMENT });
      device.queue.copyExternalImageToTexture({ source: image }, { texture: face }, [width, height]); image.close();
      await mipper?.generate(face); group = bind(face); mean = map.mean;
    }).catch((err) => console.warn("The Moon's face was not loaded:", err));
  };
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
    get count() { return count; }, get moonDrawn() { return moonUp; }, settled: () => !moonUp || !moonMap || mean > 0,
    /** The sky over (lat, lon) at `date`; `sun`, `moon` { azimuth, altitude } in degrees, unit vectors made by `dirOf`. */
    update({ date, lat, lon, sun, moon, moonRadius }, dirOf) {
      night = sun.altitude < DUSK; moonUp = !!moon && moon.altitude > -1;
      if (night && !asked) ask();
      if (night) { const m = equatorialToScene(julianDay(date), lat, lon); for (let k = 0; k < 3; k++) K.set(m.subarray(k * 3, k * 3 + 3), k * 4); }
      if (moonUp) {
        if (!mapAsked) askMap();
        const at = dirOf(moon.azimuth, moon.altitude), from = dirOf(sun.azimuth, sun.altitude), phase = phaseAngle(from, at), radius = moonRadius ?? MOON_MEAN_RADIUS, r = Math.tan(radius * RAD);
        // Its face as it is turned to here, and its disc as the air near the horizon presses it (degrees of true altitude, the light bent).
        const body = moonOrientation(date, lat, lon, at).matrix, tall = moon.trueAltitude === undefined ? radius : refractedDisc(moon.trueAltitude, radius).semiVertical;
        K.set([...at, r], 12); K.set([...from, moonIlluminance(phase) / (Math.PI * r * r) / Math.max(lommelSeeligerDiscMean(phase), 1e-4)], 16);
        K.set([body[0], body[1], body[2], tall / radius, body[3], body[4], body[5], mean ? 1 / mean : 0, body[6], body[7], body[8], 0], 20);
      }
      if (night || moonUp) device.queue.writeBuffer(buffer, 0, K);
    },
    /** The exposure at which the Moon's face is just short of white, for a view { dir, tanY, height } that is about the Moon; Infinity for any other. */
    faceExposure({ dir, tanY, height }) {
      if (!moonUp) return Infinity;
      const px = K[15] / tanY * height / 2, off = Math.acos(Math.min(1, K[12] * dir[0] + K[13] * dir[1] + K[14] * dir[2]));
      const about = Math.min(1, Math.max(0, (px - 25) / 60)) * (off < Math.atan(tanY) ? 1 : 0);
      if (!about) return Infinity;
      const air = Math.exp(-0.15 / Math.max(K[13] + 0.025, 0.025));   // what the air leaves of it, roughly (the shader holds the rest)
      return 0.6 / (0.5 * K[19] * air) / about ** 2;
    },
    draw(pass) {
      if (!moonUp && !(night && vertices)) return;
      pass.setBindGroup(0, group);
      if (night && vertices) { pass.setPipeline(starP); pass.setVertexBuffer(0, vertices); pass.draw(4, count); }
      if (moonUp) { pass.setPipeline(moonP); pass.draw(4); }
    },
  };
}
