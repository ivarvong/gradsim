// Roads, railways and the infrastructure a pilot steers by.
//
//  SURFACES  Roads and track beds are DEFERRED DECALS: one box per centreline segment, drawn after the g-buffer pass
//            with the scene depth as a texture; each pixel of ground inside the box is taken into road coordinates
//            and the road material (roads-wgsl.js) replaces albedo, roughness, normal and material there. So a road
//            lies on whatever ground is drawn (any LOD, any displacement the ground part adds), cannot z-fight or
//            float, takes every shadow and the lamps' light like the ground, and is wet when shared.env.wet says so.
//            Pixels outside a 3 m slab about the road's own height, or on steep faces, are left alone; this part's own
//            geometry and the traffic (shared.roads.late) are drawn after the decals, into the same g-buffer.
//  DECKS     Where a road is carried over another or over water (roads-data.js: from the network and the bare-earth
//            DEM), the span is real geometry: deck, parapets, piers, retaining walls, with the same road material.
//  FURNITURE Lamp posts, guard-rail posts, signal masts, catenary, lattice towers, guy wires are BEAMS: camera-facing
//            ribbons with a round section's normals, never thinner than a pixel (their true width becomes stochastic
//            coverage, resolved by TAA), so a wire neither aliases nor vanishes. Thick things (tanks, stacks,
//            platforms, barriers) are plain meshes.
//  LAMPS     Street lights, traffic signals and obstruction lights are handed to shared.lamps (which draws the sprite
//            and lights the ground); the fixtures themselves are geometry by day.
//
// shared.roads = { style, late, g0, bgl0 } for life.js (traffic, trains; not written: it will need the network of roads-made.js handed over too).
import { shader, renderPipeline } from "../gpu.js";
import { FRAME_WGSL } from "../shaders/common.js";
import { GBUF_WGSL } from "../terrain.js";
import { prepareAsset } from "../../../gfx/jobs.js";
import { roadStyle } from "./roads-style.js";
import { CELL, makeRoads, railsOf, wantOf } from "./roads-made.js";
import { ROAD_UNIFORM_WGSL, ROAD_SURFACE_WGSL } from "./roads-wgsl.js";

const HEAD = FRAME_WGSL + GBUF_WGSL + ROAD_UNIFORM_WGSL + /* wgsl */`
@group(0) @binding(0) var<uniform> F: Frame;
@group(1) @binding(0) var<uniform> RU: RoadU;
` + ROAD_SURFACE_WGSL;

const DECAL_WGSL = HEAD + /* wgsl */`
@group(1) @binding(1) var depthT: texture_depth_2d;
struct VOut {
  @builtin(position) pos: vec4f,
  @location(0) @interpolate(flat) v0: vec4f,   // A - camera (xz), unit direction
  @location(1) @interpolate(flat) v1: vec4f,   // length, y at A, y at B, s at A
  @location(2) @interpolate(flat) v2: vec4f,   // cross slope at A, at B, mitre at A, at B
  @location(3) @interpolate(flat) v3: vec4f,   // junction box ahead: lo, hi; the box behind: hi; types (ahead + 4 behind)
  @location(4) @interpolate(flat) v4: vec4f,   // class, urban, seed, 0
}
@vertex fn vs(@builtin(vertex_index) vi: u32, @location(0) i0: vec4f, @location(1) i1: vec4f, @location(2) i2: vec4f, @location(3) i3: vec4f) -> VOut {
  let pk = u32(i3.y); let cls = pk & 15u; let urban = f32((pk >> 4u) & 1u); let seed = f32(pk >> 5u) / 255.0;
  let S = RU.styles[cls];
  let W = S.a.x * S.a.y * 0.5 + max(S.a.z, S.a.w) + urban * (S.c.x + S.c.y) + 0.8;
  let A = i0.xy; let d = i0.zw - A; let L = length(d); let dir = d / L; let right = vec2f(-dir.y, dir.x);
  let c = vec3f(f32(vi & 1u), f32((vi >> 1u) & 1u), f32((vi >> 2u) & 1u));
  let sv = mix(-abs(i2.x) * W - 0.05, L + abs(i2.y) * W + 0.05, c.z);
  let V = 2.5 + W * 0.3;
  let xz = A + dir * sv + right * (c.x * 2.0 - 1.0) * W;
  let world = vec3f(xz.x, mix(i1.x, i1.y, c.z) + (c.y * 2.0 - 1.0) * V, xz.y);
  var o: VOut;
  o.pos = F.viewProj * vec4f(curve(world - F.camPos.xyz), 1.0);
  if (distance(vec3f(A.x, i1.x, A.y), F.camPos.xyz) > S.d.z) { o.pos = vec4f(0.0, 0.0, -1.0, 1.0); }
  o.v0 = vec4f(A - F.camPos.xz, dir); o.v1 = vec4f(L, i1.x, i1.y, i3.x); o.v2 = vec4f(i1.z, i1.w, i2.x, i2.y);
  o.v3 = vec4f(i2.z, i2.w, i3.w, i3.z); o.v4 = vec4f(f32(cls), urban, seed, 0.0);
  return o;
}
struct DOut { @location(0) albedo: vec4f, @location(1) normal: vec4f, @location(2) mat: vec4f }
@fragment fn fs(i: VOut) -> DOut {
  let depth = textureLoad(depthT, vec2i(i.pos.xy), 0);
  let uv = i.pos.xy * F.res.zw;
  let p = F.invViewProj * vec4f(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0, max(depth, 1e-7), 1.0);
  let rel = p.xyz / p.w;
  let dir = i.v0.zw; let right = vec2f(-dir.y, dir.x);
  let d = rel.xz - i.v0.xy;
  let s = dot(d, dir); let t = dot(d, right);
  let fw = min(vec2f(length(vec2f(dpdx(s), dpdy(s))), length(vec2f(dpdx(t), dpdy(t)))), vec2f(60.0));
  let L = i.v1.x;
  let gn = normalize(cross(dpdx(rel), dpdy(rel)));
  if (RU.env.w < -0.5) {
    var c = vec3f(0.0, 1.0, 0.0);
    let wy0 = F.camPos.y + uncurveY(rel); let py0 = mix(i.v1.y, i.v1.z, sat(s / L)) + t * mix(i.v2.x, i.v2.y, sat(s / L));
    if (depth <= 0.0) { c = vec3f(1.0, 1.0, 1.0); } else if (s < i.v2.z * t || s >= L + i.v2.w * t) { c = vec3f(1.0, 0.0, 0.0); } else if (wy0 > py0 + 0.45) { c = vec3f(0.0, 0.0, 1.0); } else if (wy0 < py0 - 1.7) { c = vec3f(1.0, 1.0, 0.0); }
    if (RU.env.w < -1.5) { c = vec3f(sat(s / L), sat(abs(t) / 20.0), step(0.0, t)); }
    if (RU.env.w < -2.5) { let dl = wy0 - mix(i.v1.y, i.v1.z, 0.5); c = vec3f(sat(dl / 30.0), sat(-dl / 30.0), sat(abs(dl) / 3.0)); }
    var o: DOut; o.albedo = vec4f(c, 0.5); o.normal = vec4f(0.0, 1.0, 0.0, 0.0); o.mat = vec4f(0.0, 1.0, 0.0, 0.0); return o;
  }
  if (depth <= 0.0 || s < i.v2.z * t || s >= L + i.v2.w * t) { discard; }
  let f = sat(s / L);
  let wy = F.camPos.y + uncurveY(rel);
  let cross = mix(i.v2.x, i.v2.y, f);
  let py = mix(i.v1.y, i.v1.z, f) + t * cross;
  // Only ground: within the slab about the road's own height (the drawn ground may differ from the height model by
  // its displacement), and not a steep face (walls, trunks, the sides of anything standing on the road).
  if (abs(wy - py) > 3.0 + RU.styles[7].d.x || abs(gn.y) < 0.6) { discard; }
  let ty = u32(i.v3.w); let t1 = f32(ty & 3u); let t0 = f32((ty >> 2u) & 3u);
  var ja = vec2f(1e3, 0.0); var jb = vec2f(1e3, 0.0);
  if (s < i.v3.x) { ja = vec2f(i.v3.x - s, t1); jb = vec2f(s - i.v3.z, t0); }
  else if (s <= i.v3.y) { ja = vec2f(-1.0, t1); jb = vec2f(-1.0, t1); }
  else { jb = vec2f(s - i.v3.y, t1); }
  let S = RU.styles[u32(i.v4.x)];
  let sf = roadSurface(i.v1.w + s, t, fw, S, i.v4.y, ja, jb, i.v4.z);
  if (RU.env.w < -0.5) { var o: DOut; o.albedo = vec4f(1.0, 0.0, sf.cov, 0.5); o.normal = vec4f(0.0, 1.0, 0.0, 0.0); o.mat = vec4f(0.0, 1.0, 0.0, 0.0); return o; }
  if (sf.cov <= ign(i.pos.xy, F.misc.y) * 0.98 + 0.01) { discard; }
  let along = (i.v1.z - i.v1.y) / L;
  let N = normalize(vec3f(0.0, 1.0, 0.0) - vec3f(dir.x, 0.0, dir.y) * (along + sf.slope.x) - vec3f(right.x, 0.0, right.y) * (cross + sf.slope.y));
  var o: DOut;
  o.albedo = vec4f(sf.albedo, sf.rough); o.normal = vec4f(N, 0.0); o.mat = vec4f(sf.metal, sf.ao, 0.0, 0.0);
  return o;
}`;

// Meshes: a = colour (sRGB) + roughness, or for a deck top (kind 1) class, seed; b = kind, metallic, urban, spare.
const SOLID_WGSL = HEAD + /* wgsl */`
struct VOut { @builtin(position) pos: vec4f, @location(0) cur: vec4f, @location(1) prev: vec4f, @location(2) world: vec3f, @location(3) n: vec3f, @location(4) uv: vec2f,
  @location(5) @interpolate(flat) a: vec4f, @location(6) @interpolate(flat) b: vec4f }
@vertex fn vs(@location(0) p: vec3f, @location(1) n: vec3f, @location(2) uv: vec2f, @location(3) a: vec4f, @location(4) b: vec4f) -> VOut {
  var o: VOut;
  let rel = curve(p - F.camPos.xyz);
  o.pos = F.viewProj * vec4f(rel, 1.0); o.cur = F.viewProjNJ * vec4f(rel, 1.0); o.prev = F.prevViewProj * vec4f(curve(p - F.prevCamPos.xyz), 1.0);
  o.world = p; o.n = n; o.uv = uv; o.a = a; o.b = b;
  return o;
}
@fragment fn fs(i: VOut, @builtin(front_facing) front: bool) -> GOut {
  var N = normalize(i.n); if (!front) { N = -N; }
  let kind = u32(i.b.x * 255.0 + 0.5);
  var alb = pow(i.a.rgb, vec3f(2.2)); var rough = i.a.a; var metal = i.b.y; var ao = 1.0;
  let g = vnoise(i.world.xz * 1.3 + i.world.y * 0.7) * 0.6 + vnoise(i.world.xz * 9.0 + i.world.y * 5.0) * 0.4;
  let fw = vec2f(length(vec2f(dpdx(i.uv.x), dpdy(i.uv.x))), length(vec2f(dpdx(i.uv.y), dpdy(i.uv.y))));
  if (kind == 1u) {
    let S = RU.styles[u32(i.a.r * 255.0 + 0.5)];
    let sf = roadSurface(i.uv.x, i.uv.y, fw, S, 0.0, vec2f(1e3, 0.0), vec2f(1e3, 0.0), i.a.g);
    alb = mix(vec3f(0.30, 0.295, 0.28) * (0.8 + 0.4 * g), sf.albedo, step(0.5, sf.cov)); rough = mix(0.85, sf.rough, step(0.5, sf.cov));
    metal = 0.0;
  } else {
    // Concrete and painted steel: streaks down vertical faces, a little mottling everywhere.
    let streak = vnoise(vec2f(dot(i.world.xz, vec2f(0.7, 0.7)) * 2.0, i.world.y * 0.15));
    alb *= (0.82 + 0.36 * g) * mix(1.0, 0.75 + 0.35 * streak, 1.0 - abs(N.y));
    if (kind == 2u) { let wet = RU.env.x; alb *= mix(1.0, 0.6, wet); rough = mix(rough, 0.3, wet * 0.7); }
  }
  var o: GOut;
  o.albedo = vec4f(alb, rough); o.normal = vec4f(N, 0.0); o.mat = vec4f(metal, ao, 0.0, 0.0);
  o.motion = vec4f(motionOf(i.cur, i.prev), 0.0, 0.0);
  return o;
}`;

// Beams: i0 = A xyz, radius at A; i1 = B xyz, radius at B; i2 = colour (linear), roughness + 2 * metallic.
const BEAM_WGSL = FRAME_WGSL + GBUF_WGSL + /* wgsl */`
@group(0) @binding(0) var<uniform> F: Frame;
struct VOut { @builtin(position) pos: vec4f, @location(0) cur: vec4f, @location(1) prev: vec4f, @location(2) q: vec2f, @location(3) @interpolate(flat) side: vec3f,
  @location(4) @interpolate(flat) fwd: vec3f, @location(5) @interpolate(flat) col: vec4f, @location(6) world: vec3f }
fn beam(vi: u32, i0: vec4f, i1: vec4f, i2: vec4f, toward: vec3f, pixel: bool) -> VOut {
  let e = f32(vi & 1u); let u = f32((vi >> 1u) & 1u) * 2.0 - 1.0;
  let P = mix(i0.xyz, i1.xyz, e); var r = mix(i0.w, i1.w, e);
  let axis = normalize(i1.xyz - i0.xyz);
  let view = normalize(toward);
  var side = cross(axis, view); let sl = length(side);
  if (sl < 1e-3) { side = vec3f(1.0, 0.0, 0.0); } else { side /= sl; }
  var cov = 1.0;
  if (pixel) {
    // Never under 0.7 px wide: the missing width becomes coverage.
    let dist = length(P - F.camPos.xyz);
    let px = dist * 2.0 * F.proj.y * F.res.w * 0.7;
    cov = sat(r / px); r = max(r, px);
  }
  let world = P + side * u * r;
  var o: VOut;
  let rel = curve(world - F.camPos.xyz);
  o.pos = F.viewProj * vec4f(rel, 1.0); o.cur = F.viewProjNJ * vec4f(rel, 1.0); o.prev = F.prevViewProj * vec4f(curve(world - F.prevCamPos.xyz), 1.0);
  o.q = vec2f(u, cov); o.side = side; o.fwd = normalize(cross(side, axis)); o.col = i2; o.world = world;
  return o;
}
@vertex fn vs(@builtin(vertex_index) vi: u32, @location(0) i0: vec4f, @location(1) i1: vec4f, @location(2) i2: vec4f) -> VOut {
  return beam(vi, i0, i1, i2, F.camPos.xyz - mix(i0.xyz, i1.xyz, 0.5), true);
}
@vertex fn vsShadow(@builtin(vertex_index) vi: u32, @location(0) i0: vec4f, @location(1) i1: vec4f, @location(2) i2: vec4f) -> VOut {
  return beam(vi, i0, i1, i2, F.sunDir.xyz, false);
}
@fragment fn fs(i: VOut) -> GOut {
  if (i.q.y < 0.999 && i.q.y <= ign(i.pos.xy, F.misc.y)) { discard; }
  var fwd = i.fwd; if (dot(fwd, F.camPos.xyz - i.world) < 0.0) { fwd = -fwd; }
  let N = normalize(i.side * i.q.x * 0.92 + fwd * sqrt(max(1.0 - i.q.x * i.q.x * 0.85, 0.0)));
  let metal = step(1.5, i.col.a); let rough = i.col.a - 2.0 * metal;
  var o: GOut;
  o.albedo = vec4f(i.col.rgb * (0.85 + 0.3 * vnoise(i.world.xz * 3.0 + i.world.y * 2.0)), rough); o.normal = vec4f(N, 0.0); o.mat = vec4f(metal, 1.0, 0.0, 0.0);
  o.motion = vec4f(motionOf(i.cur, i.prev), 0.0, 0.0);
  return o;
}`;

export const WGSL = { "decal.vsfs": DECAL_WGSL, "solid.vsfs": SOLID_WGSL, "beam.vsfs": BEAM_WGSL };

const BOX_INDEX = new Uint16Array([1, 3, 7, 1, 7, 5, 0, 6, 2, 0, 4, 6, 2, 6, 7, 2, 7, 3, 0, 5, 4, 0, 1, 5, 4, 5, 7, 4, 7, 6, 0, 3, 1, 0, 2, 3]);

/** After the g-buffer pass, before lighting: until renderer.js calls `encodeAfterGBuffer` itself (REQUESTS.md), the
 *  pass that clears the g-buffer is recognised on the encoder and `fn(enc)` runs when it ends. */
function afterGBuffer(device, isGBuffer, fn) {
  const create = device.createCommandEncoder.bind(device);
  device.createCommandEncoder = (d) => {
    const enc = create(d), begin = enc.beginRenderPass.bind(enc);
    enc.beginRenderPass = (desc) => {
      const pass = begin(desc);
      if (isGBuffer(desc)) { const end = pass.end.bind(pass); pass.end = () => { end(); fn(enc); }; }
      return pass;
    };
    return enc;
  };
}

/** What makeRoads needs, as plain data. */
const inputOf = (ctx, shared) => {
  const { terrain, fine, landcover: L, water: W, manifest, surveyed } = ctx.world, { geoidAt, ...grid } = terrain, F = shared.fields?.water;
  return { base: ctx.base, search: String(ctx.Q), origin: ctx.frame ? [ctx.frame.lat0, ctx.frame.lon0] : null,
    // The water's own depth where that part is in (it carries on past the mask's edge), else the mask.
    water: F?.depth?.q ? { size: F.size, x0: F.x0, z0: F.z0, dx: F.dx, dz: F.dz, depth: { q: F.depth.q, step: F.depth.step } } : null,
    world: { terrain: grid, fine, landcover: L ? { rows: L.rows, cols: L.cols, classes: L.classes } : null, surveyed, manifest: { road_style: manifest?.road_style },
      water: W && !F ? { x0: W.x0, z0: W.z0, dx: W.dx, dz: W.dz, size: W.size, mask: W.mask } : null } };
};
/** Begin the work in a worker (world/index.js: once the water is in, whose depths say where a road needs a bridge). */
export const prepare = (ctx, shared) => (ctx.world?.city ? null : prepareAsset("roads", inputOf(ctx, shared)));

export default async function roadsPart(ctx, shared, prepared = null) {
  if (ctx.world?.city) return null;      // a city's own photograph shows its streets, and city-streets.js lights them
  const { gpu, Q } = ctx, { device } = gpu;
  const style = roadStyle(ctx), C = style.classes, want = wantOf(Q);
  const made = await prepared ?? await makeRoads(inputOf(ctx, shared)), { segs, solids: M, beams: Bm, obstacleLamps, lamps: lampArr } = made;

  // ---- style table: road classes, then the railway classes of the style's track table ----
  const { RAIL0, railKinds } = railsOf(style);
  const SU = new Float32Array(16 + 8 * 16);
  C.forEach((c, k) => SU.set([c.lanes, c.laneW, c.shL, c.shR, c.centre, c.edge, c.dash[0], c.dash[1], c.kerb, c.sidewalk, c.age, c.wear, c.line, c.oneway, c.far, 0], 16 + k * 16));
  railKinds.slice(0, 8 - RAIL0).forEach((r, k) => SU.set([r.tracks, style.rail.trackSpacing, style.rail.ballast - style.rail.trackSpacing / 2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 40000, 1], 16 + (RAIL0 + k) * 16));
  SU.set([...style.paint.white, style.stop.bar], 4); SU.set([...style.paint.yellow, style.stop.setback], 8);
  SU.set([style.stop.crosswalk, style.stop.ladder[0], style.stop.ladder[1], style.drive], 12);
  const ubuf = device.createBuffer({ size: SU.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });

  // ---- GPU ----
  const VF = GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT;
  const bgl0 = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: VF, buffer: {} }] });
  const bglU = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: VF, buffer: {} }] });
  const bglD = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: VF, buffer: {} }, { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "depth" } }] });
  const g0 = device.createBindGroup({ layout: bgl0, entries: [{ binding: 0, resource: { buffer: ctx.frameBuffer } }] });
  const g0s = ctx.shadowFrames.map((b) => device.createBindGroup({ layout: bgl0, entries: [{ binding: 0, resource: { buffer: b } }] }));
  const gU = device.createBindGroup({ layout: bglU, entries: [{ binding: 0, resource: { buffer: ubuf } }] });
  const vbuf = (label, data) => { const b = device.createBuffer({ label, size: Math.max(16, Math.ceil(data.byteLength / 4) * 4), usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST }); device.queue.writeBuffer(b, 0, data); return b; };
  const ibuf = (data) => { const b = device.createBuffer({ size: Math.max(16, Math.ceil(data.byteLength / 4) * 4), usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST }); device.queue.writeBuffer(b, 0, data); return b; };
  const inst = (n) => ({ arrayStride: n * 16, stepMode: "instance", attributes: Array.from({ length: n }, (_, k) => ({ shaderLocation: k, offset: k * 16, format: "float32x4" })) });
  const depthStencil = { format: "depth32float", depthWriteEnabled: true, depthCompare: "greater" };
  const shadowDepth = { format: "depth32float", depthWriteEnabled: true, depthCompare: "greater", depthBias: -2, depthBiasSlopeScale: -2.0 };
  const unclipped = gpu.features.has("depth-clip-control") ? { unclippedDepth: true } : {};
  const gbTargets = ctx.GB.map((format) => ({ format }));

  const decalMod = await shader(gpu, "road decal", DECAL_WGSL);
  const decalPipe = await renderPipeline(device, {
    label: "road decal", layout: device.createPipelineLayout({ bindGroupLayouts: [bgl0, bglD] }),
    vertex: { module: decalMod, entryPoint: "vs", buffers: [inst(4)] },
    fragment: { module: decalMod, entryPoint: "fs", targets: ctx.GB.slice(0, 3).map((format) => ({ format })) },
    // The box's far faces only (its axes are a left-handed set, so its outward faces wind clockwise).
    primitive: { topology: "triangle-list", cullMode: Q.get("roadcull") ?? "back", frontFace: "ccw" },
  });
  const segBuf = vbuf("road decals", segs.data), boxIndex = ibuf(BOX_INDEX);

  const solidMod = await shader(gpu, "road solids", SOLID_WGSL);
  const solidBuffers = [{ arrayStride: 40, attributes: [{ shaderLocation: 0, offset: 0, format: "float32x3" }, { shaderLocation: 1, offset: 12, format: "float32x3" }, { shaderLocation: 2, offset: 24, format: "float32x2" }, { shaderLocation: 3, offset: 32, format: "unorm8x4" }, { shaderLocation: 4, offset: 36, format: "unorm8x4" }] }];
  const solidLayout = device.createPipelineLayout({ bindGroupLayouts: [bgl0, bglU] });
  const solidPipe = await renderPipeline(device, { label: "road solids", layout: solidLayout, vertex: { module: solidMod, entryPoint: "vs", buffers: solidBuffers }, fragment: { module: solidMod, entryPoint: "fs", targets: gbTargets }, primitive: { topology: "triangle-list", cullMode: "none" }, depthStencil });
  const solidShadow = await renderPipeline(device, { label: "road solids shadow", layout: solidLayout, vertex: { module: solidMod, entryPoint: "vs", buffers: solidBuffers }, primitive: { topology: "triangle-list", cullMode: "none", ...unclipped }, depthStencil: shadowDepth });
  const mv = vbuf("road solids", new Uint8Array(M.vertex)), mi = ibuf(M.index);
  M.vertex = M.index = null;

  const beamMod = await shader(gpu, "road beams", BEAM_WGSL);
  const beamLayout = device.createPipelineLayout({ bindGroupLayouts: [bgl0] });
  const beamPipe = await renderPipeline(device, { label: "road beams", layout: beamLayout, vertex: { module: beamMod, entryPoint: "vs", buffers: [inst(3)] }, fragment: { module: beamMod, entryPoint: "fs", targets: gbTargets }, primitive: { topology: "triangle-strip", cullMode: "none" }, depthStencil });
  const beamShadow = await renderPipeline(device, { label: "road beams shadow", layout: beamLayout, vertex: { module: beamMod, entryPoint: "vsShadow", buffers: [inst(3)] }, primitive: { topology: "triangle-strip", cullMode: "none", ...unclipped }, depthStencil: shadowDepth });
  const bb = vbuf("road beams", Bm.data);
  segs.data = Bm.data = null;

  // ---- lamps ----
  let lampHandle = null, lampNight = -1;
  const pushLamps = (night) => {
    if (!shared.lamps || !want.has("lamps")) return;
    const dayNight = night > 0.5 ? 1 : 0;
    if (dayNight === lampNight) return;
    lampNight = dayNight;
    for (const o of obstacleLamps) lampArr[o.at + 7] = dayNight ? o.night : o.day;
    if (lampHandle) lampHandle.update(lampArr); else lampHandle = shared.lamps.add("roads", lampArr);
  };

  // ---- per frame ----
  let targets = null, gD = null, st = null, decalDraws = [], hookRan = false;
  const stats = { ...made.stats, segments: segs.count, beams: Bm.count, meshVerts: M.verts, lamps: lampArr.length / 16, drawnSegments: 0, drawnBeams: 0 };
  const visible = (c, eye, planes, r = CELL * 0.75) => {
    const dx = c.cx - eye[0], dy = c.cy - eye[1], dz = c.cz - eye[2];
    if (Math.hypot(dx, dz) > c.far + r) return false;
    for (const p of planes) if (p[0] * dx + p[1] * dy + p[2] * dz + p[3] < -r - 60) return false;
    return true;
  };
  function encodeDecals(enc) {
    if (hookRan || !targets || !gD || !st || !want.has("decal")) return;
    hookRan = true; stats.decalPasses = (stats.decalPasses ?? 0) + 1;
    const g = targets.g;
    const pass = enc.beginRenderPass({ label: "road decals", colorAttachments: [g.albedoView, g.normalView, g.matView].map((view) => ({ view, loadOp: "load", storeOp: "store" })) });
    pass.setPipeline(decalPipe); pass.setBindGroup(0, g0); pass.setBindGroup(1, gD);
    pass.setVertexBuffer(0, segBuf); pass.setIndexBuffer(boxIndex, "uint16");
    // Adjacent visible cells can share a draw. Keep the original instance
    // order, including where a major road covers a minor one.
    let first = 0, count = 0;
    for (const c of decalDraws) {
      if (first + count !== c.first) {
        if (count) pass.drawIndexed(36, count, 0, 0, first);
        first = c.first;
        count = 0;
      }
      count += c.count;
    }
    if (count) pass.drawIndexed(36, count, 0, 0, first);
    pass.end();
    encodeLate(enc);
  }
  let inLate = false;
  const late = [];      // (pass, st) => draws into the g-buffer after the decals (life.js: vehicles)
  function drawOwn(pass, s) {
    pass.setBindGroup(0, g0);
    if (M.count) {
      pass.setPipeline(solidPipe); pass.setBindGroup(1, gU); pass.setVertexBuffer(0, mv); pass.setIndexBuffer(mi, "uint32");
      for (const c of M.chunks) if (visible(c, s.eye, s.planes)) pass.drawIndexed(c.count, 1, c.first);
    }
    if (Bm.chunks.length) {
      pass.setPipeline(beamPipe); pass.setVertexBuffer(0, bb);
      let n = 0;
      for (const c of Bm.chunks) if (visible(c, s.eye, s.planes)) { pass.draw(4, c.count, 0, c.first); n += c.count; }
      stats.drawnBeams = n;
    }
  }
  function encodeLate(enc) {
    const g = targets.g;
    inLate = true;
    const pass = enc.beginRenderPass({ label: "roads late g-buffer", colorAttachments: [g.albedoView, g.normalView, g.matView, g.motionView].map((view) => ({ view, loadOp: "load", storeOp: "store" })),
      depthStencilAttachment: { view: g.depthView, depthLoadOp: "load", depthStoreOp: "store" } });
    inLate = false;
    drawOwn(pass, st);
    for (const f of late) { try { f(pass, st); } catch (e) { console.error("roads late draw:", e); late.splice(late.indexOf(f), 1); } }
    pass.end();
  }
  afterGBuffer(device, (desc) => !inLate && !!targets && desc.colorAttachments?.length === 4 && desc.colorAttachments[0]?.view === targets.g.albedoView, encodeDecals);

  shared.roads = { style, late, g0, bgl0 };
  return {
    stats, WGSL,
    setTargets(t) { targets = t; gD = device.createBindGroup({ layout: bglD, entries: [{ binding: 0, resource: { buffer: ubuf } }, { binding: 1, resource: t.g.depthView }] }); },
    update(s) {
      st = s; hookRan = false;
      const env = shared.env;
      SU.set([env.wet, env.puddles, env.night, env.time], 0);
      SU[16 + 7 * 16 + 12] = Number(Q.get("roadslab") ?? 0);
      if (Q.has("roaddbg")) SU[3] = -Number(Q.get("roaddbg"));
      device.queue.writeBuffer(ubuf, 0, SU);
      pushLamps(env.night);
      // Planes are camera-relative (renderer.js): test chunk centres relative to the eye.
      decalDraws = segs.chunks.filter((c) => visible(c, s.eye, s.planes));
      stats.drawnSegments = decalDraws.reduce((a, c) => a + c.count, 0);
    },
    /** For a renderer that has the hook (REQUESTS.md): called between the g-buffer pass and lighting. */
    encodeAfterGBuffer(enc) { encodeDecals(enc); },
    // Without the decal pass (?roads= without "decal") the geometry still has to be drawn somewhere.
    drawGBuffer(pass, s) { if (!want.has("decal")) { drawOwn(pass, s); for (const f of late) f(pass, s); } },
    drawShadow(pass, k, cascade, s) {
      const near = (c, r) => Math.hypot(c.cx - cascade.centre[0], c.cz - cascade.centre[2]) < cascade.r + r + 300;
      pass.setBindGroup(0, g0s[k]);
      if (M.count) {
        pass.setPipeline(solidShadow); pass.setBindGroup(1, gU); pass.setVertexBuffer(0, mv); pass.setIndexBuffer(mi, "uint32");
        for (const c of M.chunks) if (near(c, CELL)) pass.drawIndexed(c.count, 1, c.first);
      }
      if (Bm.chunks.length && cascade.texel < 0.6) {
        pass.setPipeline(beamShadow); pass.setVertexBuffer(0, bb);
        for (const c of Bm.chunks) if (near(c, CELL)) pass.draw(4, c.count, 0, c.first);
      }
    },
  };
}
