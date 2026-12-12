// The aircraft: the procedural C172 mesh shaded as PBR materials (clearcoat paint, bare metal, rubber, interior)
// into the G-buffer and the shadow cascades; its glazing and the spinning propeller's disc in a forward pass that
// reflects the atmosphere's own environment.
import { shader } from "./gpu.js";
import { FRAME_WGSL, ATMOS_WGSL, BRDF_WGSL } from "./shaders/common.js";
import { GBUF_WGSL } from "./terrain.js";
import { MAT } from "./lighting.js";
import { hingeMatrix as hingeOf, panelAtlas } from "./data/aircraft.js";

const MAX_MATERIALS = 32;
const PART_WGSL = /* wgsl */`
struct Part { model: mat4x4f, prevModel: mat4x4f, flags: vec4f }
struct Material { base: vec4f, surf: vec4f }   // base rgb + metallic; roughness, clearcoat, transmission, emissive
struct Materials { m: array<Material, ${MAX_MATERIALS}> }
`;

const AC_WGSL = FRAME_WGSL + GBUF_WGSL + PART_WGSL + /* wgsl */`
@group(0) @binding(0) var<uniform> F: Frame;
@group(1) @binding(0) var<uniform> P: Part;
@group(1) @binding(1) var<uniform> M: Materials;
@group(1) @binding(2) var atlasT: texture_2d<f32>;
@group(1) @binding(3) var atlasS: sampler;
struct VOut {
  @builtin(position) pos: vec4f,
  @location(0) cur: vec4f,
  @location(1) prev: vec4f,
  @location(2) normal: vec3f,
  @location(3) @interpolate(flat) mat: u32,
  @location(4) ao: f32,
  @location(5) local: vec3f,
  @location(6) uv: vec2f,
}
@vertex fn vs(@location(0) p: vec3f, @location(1) n: vec3f, @location(2) k: vec4u, @location(3) uv: vec2f) -> VOut {
  var o: VOut;
  let world = (P.model * vec4f(p, 1.0)).xyz;
  let prevWorld = (P.prevModel * vec4f(p, 1.0)).xyz;
  let rel = curve(world - F.camPos.xyz);
  o.pos = F.viewProj * vec4f(rel, 1.0);
  o.cur = F.viewProjNJ * vec4f(rel, 1.0);
  o.prev = F.prevViewProj * vec4f(curve(prevWorld - F.prevCamPos.xyz), 1.0);
  o.normal = (P.model * vec4f(n, 0.0)).xyz;
  o.mat = k.x; o.ao = f32(k.y) / 255.0; o.local = p; o.uv = uv;
  return o;
}
@fragment fn fs(i: VOut, @builtin(front_facing) front: bool) -> GOut {
  let face = textureSample(atlasT, atlasS, i.uv).rgb;
  let m = M.m[min(i.mat, ${MAX_MATERIALS - 1}u)];
  var N = normalize(i.normal);
  if (!front) { N = -N; }
  var o: GOut;
  var id = ${MAT.default}.0; var param = 0.0;
  var rough = m.surf.x;
  var albedo = m.base.rgb;
  if (m.surf.z > 0.5) { albedo = face; }
  if (m.surf.y > 0.0) {
    id = ${MAT.clearcoat}.0; param = m.surf.y;
    // Paint is not optically flat: a faint orange peel keeps reflections from looking like a mirror ball.
    let q = i.local * 90.0;
    N = normalize(N + (vec3f(vnoise(q.xy), vnoise(q.yz + 7.0), vnoise(q.zx + 3.0)) - 0.5) * 0.012);
  }
  if (m.surf.w > 0.0) { id = ${MAT.emissive}.0; param = m.surf.w; }
  o.albedo = vec4f(albedo, rough);
  o.normal = vec4f(N, id);
  o.mat = vec4f(m.base.a, i.ao, param, 0.0);
  o.motion = vec4f(motionOf(i.cur, i.prev), 0.0, 0.0);
  return o;
}`;

const GLASS_WGSL = FRAME_WGSL + ATMOS_WGSL + BRDF_WGSL + PART_WGSL + /* wgsl */`
@group(0) @binding(0) var<uniform> F: Frame;
@group(0) @binding(1) var envT: texture_2d<f32>;
@group(0) @binding(2) var linWrap: sampler;
@group(0) @binding(3) var transT: texture_2d<f32>;
@group(0) @binding(4) var lin: sampler;
@group(0) @binding(5) var irrT: texture_2d<f32>;
@group(1) @binding(0) var<uniform> P: Part;
struct VOut { @builtin(position) pos: vec4f, @location(0) world: vec3f, @location(1) normal: vec3f, @location(2) local: vec3f }
@vertex fn vs(@location(0) p: vec3f, @location(1) n: vec3f, @location(2) k: vec4u, @location(3) uv: vec2f) -> VOut {
  var o: VOut;
  let world = (P.model * vec4f(p, 1.0)).xyz;
  o.pos = F.viewProj * vec4f(curve(world - F.camPos.xyz), 1.0);
  o.world = world; o.normal = (P.model * vec4f(n, 0.0)).xyz; o.local = p;
  return o;
}
fn sunAt(world: vec3f) -> vec3f {
  let h = max((world.y - F.camPos.w) * 0.001, 0.0005);
  return F.sunE.rgb * sunTrans(transT, lin, h, F.sunDir.y);
}
// Glazing: acrylic. Mostly transmits; reflects the sky by Fresnel and the sun as a tight highlight.
@fragment fn fsGlass(i: VOut, @builtin(front_facing) front: bool) -> @location(0) vec4f {
  var N = normalize(i.normal);
  let V = normalize(F.camPos.xyz - i.world);
  if (dot(N, V) < 0.0) { N = -N; }
  let nv = max(dot(N, V), 1e-3);
  let Fr = 0.04 + 0.96 * pow(1.0 - nv, 5.0);
  let R = reflect(-V, N);
  var L = textureSampleLevel(envT, linWrap, envUv(R), 0.5).rgb * F.sunE.rgb * Fr;
  let H = normalize(V + F.sunDir.xyz);
  let nl = sat(dot(N, F.sunDir.xyz));
  let a = 0.05 * 0.05;
  L += (0.04 + 0.96 * pow(1.0 - sat(dot(V, H)), 5.0)) * dGGX(sat(dot(N, H)), a) * vSmith(nv, nl, a) * sunAt(i.world) * nl;
  // A little surface haze and dust catching the light, more at grazing angles.
  let haze = 0.012 + 0.03 * pow(1.0 - nv, 2.0);
  L += (sunAt(i.world) * nl + textureSampleLevel(irrT, linWrap, envUv(N), 0.0).rgb * F.sunE.rgb) / PI * haze * vec3f(0.8, 0.85, 0.9);
  // Premultiplied over: the scene behind is dimmed by the tint and by what was reflected.
  let alpha = sat(0.07 + Fr + haze);
  return vec4f(min(L * F.sunE.w, vec3f(300.0)), alpha);
}
// The propeller at speed: the blades' time-average over the exposure is a translucent disc.
@fragment fn fsProp(i: VOut) -> @location(0) vec4f {
  let r = length(i.local.yz);          // local: x along the shaft, disc in yz, radius 1 at the tip
  if (r > 1.0 || r < P.flags.y) { discard; }
  // Fraction of the circumference the blades cover at this radius, softened into the tip.
  let chord = P.flags.z * (1.0 - 0.55 * smoothstep(0.55, 1.0, r)) * smoothstep(1.0, 0.94, r);
  var cover = sat(P.flags.x * chord / (2.0 * PI * max(r, 0.05)));
  // Residual blade ghosts from a finite shutter.
  let ang = atan2(i.local.z, i.local.y) + P.flags.w;
  cover *= 0.8 + 0.2 * cos(ang * P.flags.x);
  let N = normalize(i.normal);
  let V = normalize(F.camPos.xyz - i.world);
  let E = sunAt(i.world) * abs(dot(N, F.sunDir.xyz)) * 0.6 + textureSampleLevel(irrT, linWrap, envUv(N * sign(dot(N, V))), 0.0).rgb * F.sunE.rgb;
  // Black blades.
  let albedo = vec3f(0.035);
  let H = normalize(V + F.sunDir.xyz);
  let spec = pow(sat(abs(dot(N, H))), 60.0) * 0.25;
  let L = (albedo / PI + spec) * E;
  return vec4f(min(L * F.sunE.w, vec3f(300.0)) * cover, cover);
}`;
export const WGSL = { aircraft: AC_WGSL, glass: GLASS_WGSL };

const PART_BYTES = 256;

export async function createAircraft(gpu, frameBuffer, shadowFrameBuffers, model, gbufFormats, atmo) {
  const { device } = gpu;
  const mod = await shader(gpu, "aircraft", AC_WGSL), fmod = await shader(gpu, "glass", GLASS_WGSL);
  const bgl0 = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: {} }] });
  const bgl1 = device.createBindGroupLayout({ entries: [
    { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { hasDynamicOffset: true, minBindingSize: 144 } },
    { binding: 1, visibility: GPUShaderStage.FRAGMENT, buffer: {} },
    { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: {} }, { binding: 3, visibility: GPUShaderStage.FRAGMENT, sampler: {} }] });
  const layout = device.createPipelineLayout({ bindGroupLayouts: [bgl0, bgl1] });
  const buffers = [{ arrayStride: 36, attributes: [{ shaderLocation: 0, offset: 0, format: "float32x3" }, { shaderLocation: 1, offset: 12, format: "float32x3" }, { shaderLocation: 2, offset: 24, format: "uint8x4" }, { shaderLocation: 3, offset: 28, format: "float32x2" }] }];
  const pipeline = device.createRenderPipeline({
    label: "aircraft", layout, vertex: { module: mod, entryPoint: "vs", buffers },
    fragment: { module: mod, entryPoint: "fs", targets: gbufFormats.map((format) => ({ format })) },
    primitive: { topology: "triangle-list", cullMode: "back", frontFace: "ccw" },
    depthStencil: { format: "depth32float", depthWriteEnabled: true, depthCompare: "greater" },
  });
  const shadowPipeline = device.createRenderPipeline({
    label: "aircraft shadow", layout, vertex: { module: mod, entryPoint: "vs", buffers },
    primitive: { topology: "triangle-list", cullMode: "none", ...(gpu.features.has("depth-clip-control") ? { unclippedDepth: true } : {}) },
    depthStencil: { format: "depth32float", depthWriteEnabled: true, depthCompare: "greater", depthBias: -1, depthBiasSlopeScale: -1.5 },
  });
  const fbgl0 = device.createBindGroupLayout({ entries: [
    { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: {} },
    { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: {} }, { binding: 2, visibility: GPUShaderStage.FRAGMENT, sampler: {} },
    { binding: 3, visibility: GPUShaderStage.FRAGMENT, texture: {} }, { binding: 4, visibility: GPUShaderStage.FRAGMENT, sampler: {} },
    { binding: 5, visibility: GPUShaderStage.FRAGMENT, texture: {} }] });
  const fbgl1 = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { hasDynamicOffset: true, minBindingSize: 144 } }] });
  const flayout = device.createPipelineLayout({ bindGroupLayouts: [fbgl0, fbgl1] });
  const blend = { color: { srcFactor: "one", dstFactor: "one-minus-src-alpha" }, alpha: { srcFactor: "zero", dstFactor: "one" } };
  const fwd = (entry) => device.createRenderPipeline({
    label: entry, layout: flayout, vertex: { module: fmod, entryPoint: "vs", buffers },
    fragment: { module: fmod, entryPoint: entry, targets: [{ format: "rgba16float", blend }] },
    primitive: { topology: "triangle-list", cullMode: entry === "fsGlass" ? "back" : "none", frontFace: "ccw" },
    depthStencil: { format: "depth32float", depthWriteEnabled: false, depthCompare: "greater" },
  });
  const glassPipe = fwd("fsGlass"), propPipe = fwd("fsProp");

  // Geometry: one interleaved buffer per part.
  const mk = (data, usage) => { const b = device.createBuffer({ size: Math.ceil(data.byteLength / 4) * 4, usage: usage | GPUBufferUsage.COPY_DST }); device.queue.writeBuffer(b, 0, data); return b; };
  const parts = model.parts.map((p) => {
    const n = p.positions.length / 3;
    const raw = new ArrayBuffer(n * 36), f = new Float32Array(raw), u = new Uint8Array(raw);
    for (let k = 0; k < n; k++) {
      f.set(p.positions.subarray(k * 3, k * 3 + 3), k * 9); f.set(p.normals.subarray(k * 3, k * 3 + 3), k * 9 + 3);
      u[k * 36 + 24] = p.material[k]; u[k * 36 + 25] = Math.round((p.ao ? p.ao[k] : 1) * 255);
      if (p.uvs) f.set(p.uvs.subarray(k * 2, k * 2 + 2), k * 9 + 7);
    }
    return { ...p, vb: mk(new Uint8Array(raw), GPUBufferUsage.VERTEX), ib: mk(p.indices, GPUBufferUsage.INDEX), count: p.indices.length };
  });
  // The propeller disc: a unit disc in the local yz plane, both sides.
  const SEG = 64, dv = new ArrayBuffer((SEG + 2) * 36), df = new Float32Array(dv), di = new Uint32Array(SEG * 3);
  for (let k = 0; k <= SEG; k++) { const a = k / SEG * 2 * Math.PI; df.set([0, Math.cos(a), Math.sin(a), 1, 0, 0], (k + 1) * 9); }
  df.set([0, 0, 0, 1, 0, 0], 0);
  for (let k = 0; k < SEG; k++) di.set([0, k + 1, k + 2], k * 3);
  const disc = { vb: mk(new Uint8Array(dv), GPUBufferUsage.VERTEX), ib: mk(di, GPUBufferUsage.INDEX), count: di.length };

  const slots = parts.length + 1;
  const PU = new Float32Array(slots * PART_BYTES / 4);
  const pbuf = device.createBuffer({ size: PU.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const MU = new Float32Array(MAX_MATERIALS * 8);
  model.materials.slice(0, MAX_MATERIALS).forEach((m, k) => {
    // A well-kept aeroplane: the data's weathered coat (0.6 at roughness 0.2) is drawn as a full, smooth one.
    const paint = (m.clearcoat ?? 0) > 0;
    MU.set([...m.baseColor, m.metallic ?? 0, paint ? 0.38 : m.roughness ?? 0.5, paint ? 1 : 0, m.texture ? 1 : 0, Math.max(...(m.emissive ?? [0]))], k * 8);
  });
  const mbuf = device.createBuffer({ size: MU.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  device.queue.writeBuffer(mbuf, 0, MU);
  const g0 = device.createBindGroup({ layout: bgl0, entries: [{ binding: 0, resource: { buffer: frameBuffer } }] });
  const g0s = shadowFrameBuffers.map((b) => device.createBindGroup({ layout: bgl0, entries: [{ binding: 0, resource: { buffer: b } }] }));
  // The instrument faces: the page's own dial drawing, on a canvas, as a texture.
  let atlas = null; try { atlas = panelAtlas(null); } catch (e) { console.warn("panel atlas:", e); }
  const aw = atlas?.width ?? 4, ah = atlas?.height ?? 4;
  const atlasT = device.createTexture({ size: [aw, ah], format: "rgba8unorm-srgb", usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT });
  const uploadAtlas = (state) => { const a = panelAtlas(state); if (a) device.queue.copyExternalImageToTexture({ source: a.canvas }, { texture: atlasT }, [aw, ah]); };
  const atlasS = device.createSampler({ minFilter: "linear", magFilter: "linear" });
  const g1 = device.createBindGroup({ layout: bgl1, entries: [{ binding: 0, resource: { buffer: pbuf, size: 144 } }, { binding: 1, resource: { buffer: mbuf } }, { binding: 2, resource: atlasT.createView() }, { binding: 3, resource: atlasS }] });
  let atlasAt = -1e9;
  const fg0 = device.createBindGroup({ layout: fbgl0, entries: [{ binding: 0, resource: { buffer: frameBuffer } }, { binding: 1, resource: atmo.env.createView() }, { binding: 2, resource: atmo.linWrapU }, { binding: 3, resource: atmo.trans.createView() }, { binding: 4, resource: atmo.lin }, { binding: 5, resource: atmo.irr.createView() }] });
  const fg1 = device.createBindGroup({ layout: fbgl1, entries: [{ binding: 0, resource: { buffer: pbuf, size: 144 } }] });

  /** Body -> W as a column-major mat4 from the flight state, then each part's hinge about its axis. */
  const bodyMatrix = (s) => { const B = s.bodyToW, p = s.posW; return new Float32Array([B[0], B[3], B[6], 0, B[1], B[4], B[7], 0, B[2], B[5], B[8], 0, p[0], p[1], p[2], 1]); };
  const mul = (a, b) => { const o = new Float32Array(16); for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) { let t = 0; for (let k = 0; k < 4; k++) t += a[k * 4 + r] * b[c * 4 + k]; o[c * 4 + r] = t; } return o; };
  const ANGLE = { prop: "propAngle" };
  const angleOf = (kind, st) => st[ANGLE[kind] ?? kind] ?? 0;
  const partMatrix = (p, st) => { const body = bodyMatrix(st); if (!p.hinge) return body; return mul(body, hingeOf(p.hinge, angleOf(p.hinge.kind, st))); };
  const pd = model.propDisc;
  const discMatrix = (s) => {
    // Columns: the shaft axis (local x), and two radii in the disc plane, scaled to the blade radius.
    const ax = pd.axis, up0 = Math.abs(ax[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0];
    const e1 = norm(cross(up0, ax)), e2 = cross(ax, e1), r = pd.radius, c = pd.centre;
    return mul(bodyMatrix(s), new Float32Array([ax[0], ax[1], ax[2], 0, e1[0] * r, e1[1] * r, e1[2] * r, 0, e2[0] * r, e2[1] * r, e2[2] * r, 0, c[0], c[1], c[2], 1]));
  };
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const norm = (a) => { const l = Math.hypot(...a); return a.map((v) => v / l); };
  let spinning = true;
  const isGlass = (p) => !!p.transparent;
  const isProp = (p) => p.name === "prop";
  return {
    parts,
    update(s, sPrev, time = 0) {
      spinning = (s.rpm ?? 0) > 400;
      if (atlas && Math.abs(time - atlasAt) > 0.5) { atlasAt = time; try { uploadAtlas(s); } catch (e) { atlas = null; console.warn("panel atlas:", e); } }
      parts.forEach((p, k) => { PU.set(partMatrix(p, s), k * 64); PU.set(partMatrix(p, sPrev), k * 64 + 16); });
      const k = parts.length;
      PU.set(discMatrix(s), k * 64); PU.set(discMatrix(sPrev), k * 64 + 16);
      PU.set([pd.bladeCount ?? 2, (pd.hubRadius ?? 0.1) / pd.radius, pd.bladeChordFraction ?? 0.16, s.propAngle ?? 0], k * 64 + 32);
      device.queue.writeBuffer(pbuf, 0, PU);
    },
    draw(pass) {
      pass.setPipeline(pipeline); pass.setBindGroup(0, g0);
      parts.forEach((p, k) => { if (isGlass(p) || (spinning && isProp(p))) return; pass.setBindGroup(1, g1, [k * PART_BYTES]); pass.setVertexBuffer(0, p.vb); pass.setIndexBuffer(p.ib, "uint32"); pass.drawIndexed(p.count); });
    },
    drawShadow(pass, cascade) {
      pass.setPipeline(shadowPipeline); pass.setBindGroup(0, g0s[cascade]);
      parts.forEach((p, k) => { if (isGlass(p) || (spinning && isProp(p))) return; pass.setBindGroup(1, g1, [k * PART_BYTES]); pass.setVertexBuffer(0, p.vb); pass.setIndexBuffer(p.ib, "uint32"); pass.drawIndexed(p.count); });
    },
    drawForward(pass) {
      pass.setBindGroup(0, fg0);
      if (spinning) { pass.setPipeline(propPipe); pass.setBindGroup(1, fg1, [parts.length * PART_BYTES]); pass.setVertexBuffer(0, disc.vb); pass.setIndexBuffer(disc.ib, "uint32"); pass.drawIndexed(disc.count); }
      pass.setPipeline(glassPipe);
      parts.forEach((p, k) => { if (!isGlass(p)) return; pass.setBindGroup(1, fg1, [k * PART_BYTES]); pass.setVertexBuffer(0, p.vb); pass.setIndexBuffer(p.ib, "uint32"); pass.drawIndexed(p.count); });
    },
  };
}
