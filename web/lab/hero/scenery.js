// Trees and buildings: instanced, chunk-culled, three levels of detail, into the G-buffer and the shadow cascades.
// Trees are lidar-measured (position, height, crown radius, evergreen) and take the photo's colour under the crown;
// their form is procedural. Buildings are footprint rectangles with a roof kind, and extruded polygons.
import { shader } from "./gpu.js";
import { FRAME_WGSL } from "./shaders/common.js";
import { GBUF_WGSL } from "./terrain.js";
import { MAT } from "./lighting.js";

const TREE_WGSL = FRAME_WGSL + GBUF_WGSL + /* wgsl */`
@group(0) @binding(0) var<uniform> F: Frame;
struct VOut {
  @builtin(position) pos: vec4f,
  @location(0) cur: vec4f,
  @location(1) prev: vec4f,
  @location(2) normal: vec3f,
  @location(3) color: vec3f,
  @location(4) local: vec4f,   // crown-space position, w = ao
  @location(5) view: vec3f,
}
fn h3(p: vec3f) -> f32 { return fract(sin(dot(p, vec3f(12.9898, 78.233, 37.719))) * 43758.5453); }
@vertex fn vs(@location(0) p: vec3f, @location(1) a: vec4f, @location(2) b: vec4f, @location(3) col: vec4f) -> VOut {
  // a = x, base y, z, height; b = crown radius, evergreen, random, spare.
  let height = a.w; let radius = b.x; let ever = b.y; let rnd = b.z;
  // Crown: an ellipsoid from 30 % of the height to the top (deciduous), a cone from 15 % (evergreen), made lumpy.
  let ang = rnd * 6.2831853;
  let rot = mat2x2f(cos(ang), sin(ang), -sin(ang), cos(ang));
  var q = p;
  q = vec3f(rot * q.xz, q.y).xzy;
  // Smooth lobes (a few per crown), so low-poly crowns read as masses of foliage and not as faceted rocks.
  let lq = q * 2.1 + vec3f(rnd * 91.0);
  let lump = 0.84 + 0.13 * (sin(lq.x * 2.3 + lq.y * 1.7) + sin(lq.z * 2.9 - lq.y * 1.3 + 1.7)) + 0.07 * sin(lq.x * 5.3 + lq.z * 4.7 + lq.y * 6.1);
  let t = q.y * 0.5 + 0.5;
  var prof = 1.0;
  var bottom = 0.30;
  if (ever > 0.5) { prof = pow(max(1.0 - t, 0.0), 0.75) * 1.25 / max(length(q.xz), 0.2); bottom = 0.15; }
  let cy = height * (bottom + (1.0 - bottom) * 0.5); let ry = height * (1.0 - bottom) * 0.5;
  var lp = vec3f(q.x * radius * lump * prof, q.y * ry, q.z * radius * lump * prof);
  if (ever > 0.5) { lp = vec3f(q.x * radius * prof * (0.9 + 0.2 * lump), q.y * ry, q.z * radius * prof * (0.9 + 0.2 * lump)); }
  let world = vec3f(a.x, a.y + cy, a.z) + lp;
  // Normal: the ellipsoid's, leaned toward the sky so crowns shade as soft masses, not ball bearings.
  var n = normalize(vec3f(q.x / radius, q.y / ry * 0.6 + 0.35 / ry, q.z / radius));
  if (ever > 0.5) { n = normalize(vec3f(q.x, 0.45, q.z)); }
  var o: VOut;
  let rel = curve(world - F.camPos.xyz);
  o.pos = F.viewProj * vec4f(rel, 1.0);
  o.cur = F.viewProjNJ * vec4f(rel, 1.0);
  o.prev = F.prevViewProj * vec4f(curve(world - F.prevCamPos.xyz), 1.0);
  o.normal = n;
  o.view = rel;
  // The photo's colour under the crown holds the photo's own shading; lift it and vary it tree to tree.
  var c = pow(col.rgb, vec3f(2.2)) * col.a * 4.0;
  let l = dot(c, vec3f(0.2126, 0.7152, 0.0722));
  c = mix(vec3f(l), c, 0.72) * 0.62;
  // Mid-October in Westchester: most deciduous crowns still green-olive, some turned (yellow, orange, a few russet).
  let turn = fract(rnd * 7.31 + sin(a.x * 0.004) * 0.3 + cos(a.z * 0.0037) * 0.3);
  if (ever < 0.5) {
    let fall = mix(vec3f(0.95, 0.62, 0.12), vec3f(0.80, 0.25, 0.07), smoothstep(0.86, 0.97, turn)) * l * 2.2;
    c = mix(c, fall, smoothstep(0.62, 0.8, turn) * 0.8);
  } else { c *= vec3f(0.62, 0.74, 0.62); }
  o.color = c * (0.95 + 0.4 * (rnd - 0.5));
  o.local = vec4f(lp, mix(0.30, 1.0, sat(t * 1.15)));
  return o;
}
@fragment fn fs(i: VOut) -> GOut {
  var o: GOut;
  // Leaf clumps: break the smooth crown in colour and in normal.
  // Three scales (2 m boughs, 0.7 m clumps, 0.25 m leaves), faded with pixel footprint so far crowns do not sparkle.
  let p = i.local.xyz;
  let px = length(i.cur.w) * F.proj.y * 2.0 / F.res.y;   // metres per pixel
  let n0 = vnoise(p.xz * 0.9 + p.y * 1.3); let n1 = vnoise(p.xz * 2.6 - p.y * 1.9 + 13.0);
  let n2 = vnoise(p.xz * 7.0 + p.y * 5.1 + 31.0);
  let f1 = 1.0 - smoothstep(0.15, 0.6, px); let f2 = 1.0 - smoothstep(0.05, 0.2, px);
  let clump = mix(0.5, n0 * 0.5 + mix(0.25, n1 * 0.5, f1) + mix(0.0, (n2 - 0.5) * 0.22, f2), 1.0 - smoothstep(0.6, 2.0, px));
  let N = normalize(i.normal + (vec3f(n0, clump, n1) - 0.5) * 0.7 * f1);
  let gap = smoothstep(0.18, 0.5, clump);   // the dark between boughs
  // Ragged silhouette: near the crown's edge the leaf noise cuts holes, so crowns end in foliage and not in a hull.
  let rim = 1.0 - abs(dot(normalize(i.normal), normalize(-i.view)));
  let leaf = vnoise(p.xz * 3.1 + p.y * 2.3 + 7.0) * 0.6 + n2 * 0.4;
  if (px < 0.5 && leaf < smoothstep(0.45, 0.95, rim) * 0.62 * (1.0 - smoothstep(0.25, 0.5, px))) { discard; }
  o.albedo = vec4f(i.color * (0.45 + 0.75 * clump) * mix(0.62, 1.0, gap), 0.82);
  o.normal = vec4f(N, ${MAT.foliage}.0);
  o.mat = vec4f(0.0, i.local.w * mix(0.5, 1.0, gap), 0.75, 0.0);
  o.motion = vec4f(motionOf(i.cur, i.prev), 0.0, 0.0);
  return o;
}`;

const BLD_WGSL = FRAME_WGSL + GBUF_WGSL + /* wgsl */`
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
  let roof = N.y > 0.25 || i.info.z > 0.5;
  var albedo: vec3f; var rough = 0.85; var metal = 0.0;
  if (roof) {
    // The photo's roof colour, with a little weathering.
    let w = vnoise(i.world.xz * 0.8) * 0.5 + vnoise(i.world.xz * 4.0) * 0.5;
    albedo = i.color.rgb * 0.85 * (0.85 + 0.3 * w);
    rough = 0.7 + 0.25 * w;
  } else {
    // Walls: a plausible pale siding or masonry related to the roof's tone; windows as darker, glossier bays.
    let tone = luma(i.color.rgb);
    let base = mix(vec3f(0.42, 0.39, 0.34), vec3f(0.62, 0.60, 0.56), i.color.a);
    albedo = mix(base, base * (0.5 + tone * 2.0), 0.35);
    let t = vec2f(-N.z, N.x);
    let along = dot(i.world.xz, t); let up = i.world.y - i.info.x;
    let bay = fract(along / 3.2); let floorV = fract(up / 3.1);
    let win = step(0.28, bay) * step(bay, 0.72) * step(0.35, floorV) * step(floorV, 0.8) * step(0.4, up);
    albedo = mix(albedo, vec3f(0.035, 0.04, 0.045), win * 0.85);
    rough = mix(0.85, 0.12, win);
    // Grounding: walls darken toward the soil line.
    albedo *= 0.8 + 0.2 * sat(up / 2.5);
  }
  o.albedo = vec4f(albedo, rough);
  o.normal = vec4f(N, ${MAT.default}.0);
  o.mat = vec4f(metal, 1.0, 0.0, 0.0);
  o.motion = vec4f(motionOf(i.cur, i.prev), 0.0, 0.0);
  return o;
}`;

export const WGSL = { tree: TREE_WGSL, building: BLD_WGSL };

// ---- meshes ----
function icosphere(level) {
  const t = (1 + Math.sqrt(5)) / 2;
  let V = [[-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0], [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t], [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1]].map((v) => { const l = Math.hypot(...v); return v.map((x) => x / l); });
  let Fc = [[0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11], [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8], [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9], [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1]];
  for (let l = 0; l < level; l++) {
    const mid = new Map(), next = [];
    const m = (a, b) => { const k = a < b ? a + "_" + b : b + "_" + a; if (!mid.has(k)) { const v = [0, 1, 2].map((i) => V[a][i] + V[b][i]); const len = Math.hypot(...v); V.push(v.map((x) => x / len)); mid.set(k, V.length - 1); } return mid.get(k); };
    for (const [a, b, c] of Fc) { const ab = m(a, b), bc = m(b, c), ca = m(c, a); next.push([a, ab, ca], [b, bc, ab], [c, ca, bc], [ab, bc, ca]); }
    Fc = next;
  }
  return { positions: new Float32Array(V.flat()), indices: new Uint32Array(Fc.flat()) };
}
const OCTA = { positions: new Float32Array([0, 1, 0, 1, 0, 0, 0, 0, 1, -1, 0, 0, 0, 0, -1, 0, -1, 0]), indices: new Uint32Array([0, 2, 1, 0, 3, 2, 0, 4, 3, 0, 1, 4, 5, 1, 2, 5, 2, 3, 5, 3, 4, 5, 4, 1]) };

function rectMesh() {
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

export async function createScenery(gpu, frameBuffer, shadowFrameBuffers, objects, gbufFormats, albedoScale) {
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
  const pair = (label, module, vsEntry, buffers, cull = "back") => ({
    main: device.createRenderPipeline({ label, layout, vertex: { module, entryPoint: vsEntry, buffers }, fragment: { module, entryPoint: "fs", targets }, primitive: { topology: "triangle-list", cullMode: cull, frontFace: "ccw" }, depthStencil }),
    shadow: device.createRenderPipeline({ label: label + " shadow", layout, vertex: { module, entryPoint: vsEntry, buffers }, primitive: { topology: "triangle-list", cullMode: "none", ...unclipped }, depthStencil: shadowDepth }),
  });

  // ---- trees ----
  const T = objects.trees;
  const treeMod = await shader(gpu, "trees", TREE_WGSL);
  const lods = [icosphere(2), icosphere(1), icosphere(0), OCTA];
  const tv = buf(new Float32Array(lods.flatMap((l) => [...l.positions])), VB);
  const ti = buf(new Uint32Array(lods.flatMap((l) => [...l.indices])), IB);
  const lodRange = []; { let fi = 0, bv = 0; for (const l of lods) { lodRange.push({ first: fi, count: l.indices.length, base: bv }); fi += l.indices.length; bv += l.positions.length / 3; } }
  const tinst = buf(T.instances, VB);
  const tcol = new Uint8Array(T.count * 4);
  const aScale = Math.round(Math.min(255, albedoScale / 4 * 255 * 1.35));
  for (let k = 0; k < T.count; k++) { tcol[k * 4] = T.colour[k * 3]; tcol[k * 4 + 1] = T.colour[k * 3 + 1]; tcol[k * 4 + 2] = T.colour[k * 3 + 2]; tcol[k * 4 + 3] = aScale; }
  const tcolB = buf(tcol, VB);
  const treePipes = pair("trees", treeMod, "vs", [
    { arrayStride: 12, attributes: [{ shaderLocation: 0, offset: 0, format: "float32x3" }] },
    { arrayStride: 32, stepMode: "instance", attributes: [{ shaderLocation: 1, offset: 0, format: "float32x4" }, { shaderLocation: 2, offset: 16, format: "float32x4" }] },
    { arrayStride: 4, stepMode: "instance", attributes: [{ shaderLocation: 3, offset: 0, format: "unorm8x4" }] },
  ]);

  // ---- buildings ----
  const B = objects.buildings;
  const bldMod = await shader(gpu, "buildings", BLD_WGSL);
  const rm = rectMesh();
  const rv = buf(rm.positions, VB), ri = buf(rm.indices, IB);
  const rinst = buf(B.rects.instances, VB), rcol = buf(B.rects.colours, VB);
  const rectPipes = pair("rects", bldMod, "vsRect", [
    { arrayStride: 16, attributes: [{ shaderLocation: 0, offset: 0, format: "float32x4" }] },
    { arrayStride: 48, stepMode: "instance", attributes: [{ shaderLocation: 1, offset: 0, format: "float32x4" }, { shaderLocation: 2, offset: 16, format: "float32x4" }, { shaderLocation: 3, offset: 32, format: "float32x4" }] },
    { arrayStride: 4, stepMode: "instance", attributes: [{ shaderLocation: 4, offset: 0, format: "unorm8x4" }] },
  ], "none");
  const Pm = B.polygons;
  const pcf = new Uint8Array(Pm.colours); for (let k = 0; k < Pm.flags.length; k++) pcf[k * 4 + 3] = Pm.flags[k] ? 255 : 0;
  const pv = buf(Pm.positions, VB), pc = buf(pcf, VB), pi = buf(Pm.indices, IB);
  const polyPipes = pair("polys", bldMod, "vsPoly", [
    { arrayStride: 12, attributes: [{ shaderLocation: 0, offset: 0, format: "float32x3" }] },
    { arrayStride: 4, attributes: [{ shaderLocation: 1, offset: 0, format: "unorm8x4" }] },
  ], "none");

  const stats = { trees: 0, treeTris: 0, rects: 0, shadowTris: 0 };
  const centreDist = (b, cam) => Math.hypot((b[0] + b[3]) / 2 - cam[0], (b[1] + b[4]) / 2 - cam[1], (b[2] + b[5]) / 2 - cam[2]);
  return {
    stats,
    /** `planes`: frustum planes (world, inward normals) or null; `cam`: camera position in W. */
    draw(pass, cam, planes) {
      stats.trees = 0; stats.treeTris = 0; stats.rects = 0;
      pass.setBindGroup(0, g0);
      pass.setPipeline(treePipes.main);
      pass.setVertexBuffer(0, tv); pass.setVertexBuffer(1, tinst); pass.setVertexBuffer(2, tcolB); pass.setIndexBuffer(ti, "uint32");
      for (const c of T.chunks) {
        if (planes && sphereOutside(c.bounds, planes)) continue;
        const d = centreDist(c.bounds, cam);
        const L = lodRange[d < 450 ? 0 : d < 1400 ? 1 : d < 3500 ? 2 : 3];
        pass.drawIndexed(L.count, c.count, L.first, L.base, c.first);
        stats.trees += c.count; stats.treeTris += c.count * L.count / 3;
      }
      pass.setPipeline(rectPipes.main);
      pass.setVertexBuffer(0, rv); pass.setVertexBuffer(1, rinst); pass.setVertexBuffer(2, rcol); pass.setIndexBuffer(ri, "uint32");
      for (const c of B.rects.chunks) {
        if (planes && sphereOutside(c.bounds, planes)) continue;
        if (centreDist(c.bounds, cam) > 16000) continue;
        pass.drawIndexed(rm.indices.length, c.count, 0, 0, c.first);
        stats.rects += c.count;
      }
      pass.setPipeline(polyPipes.main);
      pass.setVertexBuffer(0, pv); pass.setVertexBuffer(1, pc); pass.setIndexBuffer(pi, "uint32");
      pass.drawIndexed(Pm.indices.length);
    },
    /** Casters for one cascade: everything whose chunk touches the cascade's sphere, swept toward the sun. */
    drawShadow(pass, cascade, centre, radius, sunDir) {
      pass.setBindGroup(0, g0s[cascade]);
      const reach = (b) => {
        // Distance from the chunk centre to the line from the cascade centre toward the sun (casters upstream count).
        const c = [(b[0] + b[3]) / 2 - centre[0], (b[1] + b[4]) / 2 - centre[1], (b[2] + b[5]) / 2 - centre[2]];
        const along = c[0] * sunDir[0] + c[1] * sunDir[1] + c[2] * sunDir[2];
        const perp = Math.hypot(c[0] - sunDir[0] * along, c[1] - sunDir[1] * along, c[2] - sunDir[2] * along);
        return perp < radius + 400 && along > -radius - 400 && along < radius + 1200;
      };
      const lod = cascade === 0 ? 1 : cascade < 3 ? 2 : 3;
      const L = lodRange[lod];
      pass.setPipeline(treePipes.shadow);
      pass.setVertexBuffer(0, tv); pass.setVertexBuffer(1, tinst); pass.setVertexBuffer(2, tcolB); pass.setIndexBuffer(ti, "uint32");
      for (const c of T.chunks) if (reach(c.bounds)) { pass.drawIndexed(L.count, c.count, L.first, L.base, c.first); stats.shadowTris += c.count * L.count / 3; }
      pass.setPipeline(rectPipes.shadow);
      pass.setVertexBuffer(0, rv); pass.setVertexBuffer(1, rinst); pass.setVertexBuffer(2, rcol); pass.setIndexBuffer(ri, "uint32");
      for (const c of B.rects.chunks) if (reach(c.bounds)) pass.drawIndexed(rm.indices.length, c.count, 0, 0, c.first);
      pass.setPipeline(polyPipes.shadow);
      pass.setVertexBuffer(0, pv); pass.setVertexBuffer(1, pc); pass.setIndexBuffer(pi, "uint32");
      pass.drawIndexed(Pm.indices.length);
    },
  };
}
