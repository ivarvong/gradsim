// Trees and buildings: instanced, chunk-culled, three levels of detail, into the G-buffer and the shadow cascades.
// Trees are lidar-measured (position, height, crown radius, evergreen) and take the photo's colour under the crown;
// their form is procedural. Buildings are footprint rectangles with a roof kind, and extruded polygons.
import { shader, renderPipeline } from "./gpu.js";
import { FRAME_WGSL } from "./shaders/common.js";
import { GBUF_WGSL } from "./terrain.js";
import { MAT } from "./lighting.js";
import { createTrees, WGSL as TREE_WGSLS } from "./trees.js";

/**
 * A building surface's albedo (rgb) and roughness (a), without bindings (needs FRAME_WGSL's vnoise, luma, sat). `world`
 * the point in W, `N` the face normal toward the viewer, `color` the roof colour (linear) and a random number, `info`
 * ground y, eave y, is-roof, class. The G-buffer shader below and the path tracer's building hits (pt.js) both use it.
 */
export const BLD_MATERIAL_WGSL = /* wgsl */`
fn bldSurface(world: vec3f, N: vec3f, color: vec4f, info: vec4f) -> vec4f {
  let roof = N.y > 0.25 || info.z > 0.5;
  var albedo: vec3f; var rough = 0.85;
  if (roof) {
    // The photo's roof colour, with a little weathering.
    let w = vnoise(world.xz * 0.8) * 0.5 + vnoise(world.xz * 4.0) * 0.5;
    albedo = color.rgb * 0.85 * (0.85 + 0.3 * w);
    rough = 0.7 + 0.25 * w;
  } else {
    // Walls: a plausible pale siding or masonry related to the roof's tone; windows as darker, glossier bays.
    let tone = luma(color.rgb);
    let base = mix(vec3f(0.42, 0.39, 0.34), vec3f(0.62, 0.60, 0.56), color.a);
    albedo = mix(base, base * (0.5 + tone * 2.0), 0.35);
    let t = vec2f(-N.z, N.x);
    let along = dot(world.xz, t); let up = world.y - info.x;
    let bay = fract(along / 3.2); let floorV = fract(up / 3.1);
    let win = step(0.28, bay) * step(bay, 0.72) * step(0.35, floorV) * step(floorV, 0.8) * step(0.4, up);
    albedo = mix(albedo, vec3f(0.035, 0.04, 0.045), win * 0.85);
    rough = mix(0.85, 0.12, win);
    // Grounding: walls darken toward the soil line.
    albedo *= 0.8 + 0.2 * sat(up / 2.5);
  }
  return vec4f(albedo, rough);
}
`;

const BLD_WGSL = FRAME_WGSL + GBUF_WGSL + BLD_MATERIAL_WGSL + /* wgsl */`
@group(0) @binding(0) var<uniform> F: Frame;
struct VOut {
  @builtin(position) pos: vec4f,
  @location(0) cur: vec4f,
  @location(1) prev: vec4f,
  @location(2) world: vec3f,
  @location(3) color: vec4f,     // roof colour, a = random
  @location(4) info: vec4f,      // ground y, eave y, is-roof, class
}
fn emit(world: vec3f, color: vec4f, info: vec4f) -> VOut {
  var o: VOut;
  let rel = curve(world - F.camPos.xyz);
  o.pos = F.viewProj * vec4f(rel, 1.0);
  o.cur = F.viewProjNJ * vec4f(rel, 1.0);
  o.prev = F.prevViewProj * vec4f(curve(world - F.prevCamPos.xyz), 1.0);
  o.world = world; o.color = color; o.info = info;
  return o;
}
// Rectangles: p.xy = footprint corner in [-1, 1] (along, across), p.z = tier (0 ground, 1 eave, 2 ridge), p.w = is-roof.
@vertex fn vsRect(@location(0) p: vec4f, @location(1) a: vec4f, @location(2) b: vec4f, @location(3) c: vec4f, @location(4) col: vec4f) -> VOut {
  // a = cx, ground y, cz, half length; b = half width, eave h, ridge h, yaw; c = roof kind, random, class, skirt.
  let u = vec3f(cos(b.w), 0.0, -sin(b.w)); let v = vec3f(-sin(b.w), 0.0, -cos(b.w));
  var along = p.x * a.w; var across = p.y * b.x;
  var y = a.y - c.w;
  if (p.z > 0.5) { y = a.y + b.y; }
  if (p.z > 1.5) {
    y = a.y + b.z;
    if (c.x > 2.5) { across = b.x; }                                  // shed: the high side is +v
    else if (c.x > 1.5) { along = p.x * max(a.w - b.x, 0.0); }      // hip: the ridge stops short
    else if (c.x < 0.5) { y = a.y + b.y; across = p.y * b.x; }        // flat
  }
  let world = vec3f(a.x, y, a.z) + u * along + v * across;
  return emit(world, vec4f(pow(col.rgb, vec3f(2.2)), c.y), vec4f(a.y, a.y + b.y, p.w, c.z));
}
@vertex fn vsPoly(@location(0) p: vec3f, @location(1) col: vec4f) -> VOut {
  return emit(p, vec4f(pow(col.rgb, vec3f(2.2)), fract(col.r * 7.0 + col.g * 3.0)), vec4f(p.y - 6.0, p.y, col.a, 2.0));
}
@fragment fn fs(i: VOut) -> GOut {
  var o: GOut;
  // Flat-shaded: the face normal from the surface itself.
  var N = normalize(cross(dpdy(i.world), dpdx(i.world)));
  let V = normalize(F.camPos.xyz - i.world);
  if (dot(N, V) < 0.0) { N = -N; }
  o.albedo = bldSurface(i.world, N, i.color, i.info);
  o.normal = vec4f(N, ${MAT.default}.0);
  o.mat = vec4f(0.0, 1.0, 0.0, 0.0);
  o.motion = vec4f(motionOf(i.cur, i.prev), 0.0, 0.0);
  return o;
}`;

export const WGSL = { building: BLD_WGSL, ...Object.fromEntries(Object.entries(TREE_WGSLS).map(([k, v]) => ["tree-" + k, v])) };

// ---- meshes ----
export function rectMesh() {
  // 4 ground, 4 eave (walls); 4 eave again + 2 ridge (roof, gable ends). p = along, across, tier, is-roof.
  const P = [], I = [];
  const C = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
  for (const [x, y] of C) P.push(x, y, 0, 0);
  for (const [x, y] of C) P.push(x, y, 1, 0);
  for (let k = 0; k < 4; k++) { const a = k, b = (k + 1) % 4; I.push(a, b, 4 + b, a, 4 + b, 4 + a); }
  for (const [x, y] of C) P.push(x, y, 1, 1);            // 8..11
  P.push(-1, 0, 2, 1, 1, 0, 2, 1);                       // 12, 13 ridge ends
  I.push(8, 9, 13, 8, 13, 12);                           // slope on the -across side
  I.push(10, 11, 12, 10, 12, 13);                        // slope on the +across side
  I.push(9, 10, 13, 11, 8, 12);                          // gable ends
  return { positions: new Float32Array(P), indices: new Uint32Array(I) };
}

const sphereOutside = (b, planes) => {
  const c = [(b[0] + b[3]) / 2, (b[1] + b[4]) / 2, (b[2] + b[5]) / 2], r = Math.hypot(b[3] - b[0], b[4] - b[1], b[5] - b[2]) / 2 + 30;
  for (const p of planes) if (p[0] * c[0] + p[1] * c[1] + p[2] * c[2] + p[3] < -r) return true;
  return false;
};

export async function createScenery(gpu, frameBuffer, shadowFrameBuffers, objects, gbufFormats, albedoScale, opts = {}) {
  const { device } = gpu;
  const bgl0 = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: {} }] });
  const layout = device.createPipelineLayout({ bindGroupLayouts: [bgl0] });
  const g0 = device.createBindGroup({ layout: bgl0, entries: [{ binding: 0, resource: { buffer: frameBuffer } }] });
  const g0s = shadowFrameBuffers.map((b) => device.createBindGroup({ layout: bgl0, entries: [{ binding: 0, resource: { buffer: b } }] }));
  const buf = (data, usage) => { const b = device.createBuffer({ size: Math.ceil(data.byteLength / 4) * 4, usage: usage | GPUBufferUsage.COPY_DST }); device.queue.writeBuffer(b, 0, data); return b; };
  const VB = GPUBufferUsage.VERTEX, IB = GPUBufferUsage.INDEX;
  const targets = gbufFormats.map((format) => ({ format }));
  const depthStencil = { format: "depth32float", depthWriteEnabled: true, depthCompare: "greater" };
  const shadowDepth = { format: "depth32float", depthWriteEnabled: true, depthCompare: "greater", depthBias: -2, depthBiasSlopeScale: -2.0 };
  const unclipped = gpu.features.has("depth-clip-control") ? { unclippedDepth: true } : {};
  const pair = async (label, module, vsEntry, buffers, cull = "back") => ({
    main: await renderPipeline(device, { label, layout, vertex: { module, entryPoint: vsEntry, buffers }, fragment: { module, entryPoint: "fs", targets }, primitive: { topology: "triangle-list", cullMode: cull, frontFace: "ccw" }, depthStencil }),
    shadow: await renderPipeline(device, { label: label + " shadow", layout, vertex: { module, entryPoint: vsEntry, buffers }, primitive: { topology: "triangle-list", cullMode: "none", ...unclipped }, depthStencil: shadowDepth }),
  });

  // ---- trees (trees.js) ----
  // opts.trees === false: the vegetation module (veg/) draws the trees; this file then draws buildings only.
  const trees = opts.trees === false ? { draw() {}, drawShadow() {} } : await createTrees(gpu, frameBuffer, shadowFrameBuffers, objects.trees, gbufFormats, albedoScale);

  // ---- buildings ----
  const B = objects.buildings;
  const bldMod = await shader(gpu, "buildings", BLD_WGSL);
  const rm = rectMesh();
  const rv = buf(rm.positions, VB), ri = buf(rm.indices, IB);
  const rinst = buf(B.rects.instances, VB), rcol = buf(B.rects.colours, VB);
  const rectPipes = await pair("rects", bldMod, "vsRect", [
    { arrayStride: 16, attributes: [{ shaderLocation: 0, offset: 0, format: "float32x4" }] },
    { arrayStride: 48, stepMode: "instance", attributes: [{ shaderLocation: 1, offset: 0, format: "float32x4" }, { shaderLocation: 2, offset: 16, format: "float32x4" }, { shaderLocation: 3, offset: 32, format: "float32x4" }] },
    { arrayStride: 4, stepMode: "instance", attributes: [{ shaderLocation: 4, offset: 0, format: "unorm8x4" }] },
  ], "none");
  const Pm = B.polygons;
  const pcf = new Uint8Array(Pm.colours); for (let k = 0; k < Pm.flags.length; k++) pcf[k * 4 + 3] = Pm.flags[k] ? 255 : 0;
  const pv = buf(Pm.positions, VB), pc = buf(pcf, VB), pi = buf(Pm.indices, IB);
  const polyPipes = await pair("polys", bldMod, "vsPoly", [
    { arrayStride: 12, attributes: [{ shaderLocation: 0, offset: 0, format: "float32x3" }] },
    { arrayStride: 4, attributes: [{ shaderLocation: 1, offset: 0, format: "unorm8x4" }] },
  ], "none");

  const stats = { trees: 0, treeTris: 0, rects: 0, shadowTris: 0 };
  const F_CAM = { eye: [0, 0, 0] };   // the eye of the last G-buffer draw: shadow casters pick their level by distance to it
  const centreDist = (b, cam) => Math.hypot((b[0] + b[3]) / 2 - cam[0], (b[1] + b[4]) / 2 - cam[1], (b[2] + b[5]) / 2 - cam[2]);
  return {
    stats,
    /** Set by world/buildings.js once it draws the buildings itself: the box buildings below are then skipped (the trees are not). */
    buildingsOff: false,
    /** Read-only, for the path tracer (pt.js): the trees' instance data as drawn (trees.js traceData) and the buildings (data/objects.js buildBuildings). */
    traceData: () => ({ trees: trees.traceData, buildings: B }),
    /** `planes`: frustum planes (world, inward normals) or null; `cam`: camera position in W. */
    draw(pass, cam, planes, alt) {
      stats.trees = 0; stats.treeTris = 0; stats.rects = 0;
      F_CAM.eye = cam;
      const gf = alt === undefined ? g0 : g0s[alt];   // `alt`: another frame buffer of the list given at creation (pt.js)
      pass.setBindGroup(0, gf);
      trees.draw(pass, cam, planes, stats, alt);
      if (this.buildingsOff) return;          // world/buildings.js draws them
      pass.setBindGroup(0, gf);
      pass.setPipeline(rectPipes.main);
      pass.setVertexBuffer(0, rv); pass.setVertexBuffer(1, rinst); pass.setVertexBuffer(2, rcol); pass.setIndexBuffer(ri, "uint32");
      for (const c of B.rects.chunks) {
        if (planes && sphereOutside(c.bounds, planes)) continue;
        if (centreDist(c.bounds, cam) > 16000) continue;
        pass.drawIndexed(rm.indices.length, c.count, 0, 0, c.first);
        stats.rects += c.count;
      }
      if (!Pm.indices.length) return;         // no polygon buildings here: an empty draw is a warning in the console
      pass.setPipeline(polyPipes.main);
      pass.setVertexBuffer(0, pv); pass.setVertexBuffer(1, pc); pass.setIndexBuffer(pi, "uint32");
      pass.drawIndexed(Pm.indices.length);
    },
    /** Casters for one cascade: everything whose chunk touches the cascade's sphere, swept toward the sun. */
    drawShadow(pass, cascade, centre, radius, sunDir) {
      pass.setBindGroup(0, g0s[cascade]);
      // Can a sphere (centre c, radius r) shade the cascade: its distance to the line from the cascade centre toward the sun.
      const reachSphere = (p, r) => {
        const c = [p[0] - centre[0], p[1] - centre[1], p[2] - centre[2]];
        const along = c[0] * sunDir[0] + c[1] * sunDir[1] + c[2] * sunDir[2];
        const perp = Math.hypot(c[0] - sunDir[0] * along, c[1] - sunDir[1] * along, c[2] - sunDir[2] * along);
        return perp < radius + r && along > -radius - r && along < radius + r + 1200;
      };
      const reach = (b) => reachSphere([(b[0] + b[3]) / 2, (b[1] + b[4]) / 2, (b[2] + b[5]) / 2], 400);
      trees.drawShadow(pass, cascade, radius, F_CAM.eye, reachSphere, stats);
      if (this.buildingsOff) return;
      pass.setBindGroup(0, g0s[cascade]);
      pass.setPipeline(rectPipes.shadow);
      pass.setVertexBuffer(0, rv); pass.setVertexBuffer(1, rinst); pass.setVertexBuffer(2, rcol); pass.setIndexBuffer(ri, "uint32");
      for (const c of B.rects.chunks) if (reach(c.bounds)) pass.drawIndexed(rm.indices.length, c.count, 0, 0, c.first);
      if (!Pm.indices.length) return;         // no polygon buildings here: an empty draw is a warning in the console
      pass.setPipeline(polyPipes.shadow);
      pass.setVertexBuffer(0, pv); pass.setVertexBuffer(1, pc); pass.setIndexBuffer(pi, "uint32");
      pass.drawIndexed(Pm.indices.length);
    },
  };
}
