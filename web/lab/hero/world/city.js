// A city's buildings and bridges (world.json `skyline`, bake/skyline.py): 560,000 outlines over New York with lidar heights, their
// setbacks and spires, and the bridges' decks and towers. Read by web/skyline.js; dressed and shaded as every other building here
// (buildings-gen.js styleBuilding, buildings-wgsl.js: brick, stone and glass, real windows, rooms lit by night) from the style
// record NEW_YORK (buildings-style.js).
//
// A part is drawn when its height spans at least PIXELS pixels: the parts of a 1 km cell are stored tallest first, so what a cell
// shows is a prefix of its list, cut at eight heights. Meshes are made as the view asks for them, a few milliseconds a frame,
// nearest first, and the least recently seen go when they pass the memory budget. A telescope draws every house in its narrow
// wedge; a wide view only the towers far off.
import { shader } from "../gpu.js";
import { EARTH_R, makeFrame } from "../data/frame.js";
import { parseSkyline, levelFor, prefixFor, readPart, LEVELS } from "../../../skyline.js";
import { triangulate } from "../../../triangulate.js";
import { BUILDING_WGSL, KIND } from "./buildings-wgsl.js";
import { NEW_YORK, facadeRows } from "./buildings-style.js";
import { REC_FLOATS, styleBuilding, writeRecord, polyMesh } from "./buildings-gen.js";

const PIXELS = 1.2, BUILD_MS = 6, MESH_FLOATS = 14, CELL = 1000;
const hash = (x) => { x = Math.imul(x ^ (x >>> 16), 0x45d9f3b); x = Math.imul(x ^ (x >>> 16), 0x45d9f3b); return ((x ^ (x >>> 16)) >>> 0) / 4294967296; };
const inside = (ring, x, z) => { let c = false; for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) { const a = ring[i], b = ring[j]; if ((a[1] > z) !== (b[1] > z) && x < (b[0] - a[0]) * (z - a[1]) / (b[1] - a[1]) + a[0]) c = !c; } return c; };

/** A cell's place in W: its south-west corner, and W metres per true metre east and north there. */
export function placeOf(cell, frame) {
  const [x, , z] = frame.toW(cell.lat, cell.lon), own = makeFrame(cell.lat, cell.lon);
  return { x, z, sx: frame.mEast / own.mEast, sz: frame.mNorth / own.mNorth };
}

/**
 * The first `count` parts of a cell as buildings-wgsl.js vsMesh wants them: { vertices (Float32Array, the last two of each 14 as
 * Uint32), indices, records, hidden }. `hide`: [x, z] of an eye that stands inside a building: that building is left out, and the mast it carries.
 */
export function cityMesh(sky, cell, count, frame, hide = null) {
  const at = placeOf(cell, frame), V = [], I = [], records = new Float32Array(Math.max(1, count) * REC_FLOATS);
  let hidden = 0;
  for (let k = 0; k < count; k++) {
    const part = readPart(sky, cell, k);
    let ring = part.pts.map(([e, n]) => [at.x + e * at.sx, at.z - n * at.sz]), area = 0;
    for (let i = 0; i < ring.length; i++) { const a = ring[i], b = ring[(i + 1) % ring.length]; area += a[0] * b[1] - b[0] * a[1]; }
    if (area < 0) { ring.reverse(); area = -area; }
    if (hide && (inside(ring, hide[0], hide[1]) || (part.kind === 1 && ring.some((q) => Math.hypot(q[0] - hide[0], q[1] - hide[1]) < 12)))) { hidden++; continue; }
    const xs = ring.map((q) => q[0]), zs = ring.map((q) => q[1]), x0 = Math.min(...xs), x1 = Math.max(...xs), z0 = Math.min(...zs), z1 = Math.max(...zs), h = part.top - part.base;
    // A tower's setbacks are parts of their own, one inside the other: a seed from the block of 24 m they share keeps most of them in one cladding.
    const seed = hash(Math.round((x0 + x1) / 48) * 73856093 ^ Math.round((z0 + z1) / 48) * 19349663);
    const p = { index: k, x: (x0 + x1) / 2, y: part.base, z: (z0 + z1) / 2, hl: (x1 - x0) / 2, hw: (z1 - z0) / 2, yaw: 0, kind: 0, eave: h, ridge: h, rand: seed, klass: 1, skirt: 0.3, colour: [110, 108, 104], formDerived: false, heightDerived: false, off: 0, clutter: 0 };
    p.g = { parts: [p], area: area / 2, h, main: p, klass: 1, seed };
    styleBuilding(p.g, NEW_YORK, { nlcdAt: null, streets: null, roofMat: null, albedoScale: 0.77 });
    p.front = 0; p.doorS = -100;
    writeRecord(p, records, k * REC_FLOATS);
    const first = V.length / MESH_FLOATS;
    polyMesh({ ring, base: part.base, top: part.top, tris: triangulate([ring]).triangles, p }, k, V, I);
    if (part.kind) for (let v = first; v < V.length / MESH_FLOATS; v++) V[v * MESH_FLOATS + 12] = part.kind === 1 ? KIND.trim : KIND.concrete;   // spires; bridge decks and towers
  }
  const vertices = new Float32Array(V), ids = new Uint32Array(vertices.buffer);
  for (let v = 0; v < V.length; v += MESH_FLOATS) { ids[v + 12] = V[v + 12]; ids[v + 13] = V[v + 13]; }
  return { vertices, indices: new Uint32Array(I), records, hidden };
}

export default async function city(ctx, shared) {
  const entry = ctx.world.manifest.skyline;
  if (!entry) return null;
  const { gpu, frame } = ctx, { device } = gpu, budget = (ctx.cityMB ?? 220) * 1e6;
  const hide = ctx.observer?.hide ? frame.toW(ctx.observer.hide.lat, ctx.observer.hide.lon) : null, hideXZ = hide && [hide[0], hide[2]];
  const { VERTEX, INDEX, STORAGE, UNIFORM, COPY_DST } = GPUBufferUsage, SS = GPUShaderStage;
  const buf = (data, usage) => { const b = device.createBuffer({ label: "city", size: Math.max(16, Math.ceil(data.byteLength / 4) * 4), usage: usage | COPY_DST }); device.queue.writeBuffer(b, 0, data); return b; };

  // ---- pipelines: buildings.js's polygon path ----
  const bgl0 = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: SS.VERTEX | SS.FRAGMENT, buffer: {} }] });
  const bgl1 = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: SS.FRAGMENT, buffer: { type: "read-only-storage" } }, { binding: 1, visibility: SS.FRAGMENT, buffer: {} }] });
  const g0 = device.createBindGroup({ layout: bgl0, entries: [{ binding: 0, resource: { buffer: ctx.frameBuffer } }] });
  const g0s = ctx.shadowFrames.map((b) => device.createBindGroup({ layout: bgl0, entries: [{ binding: 0, resource: { buffer: b } }] }));
  const module = await shader(gpu, "world city", BUILDING_WGSL);
  const attribute = (shaderLocation, offset, format) => ({ shaderLocation, offset, format });
  const buffers = [{ arrayStride: 4 * MESH_FLOATS, attributes: [attribute(0, 0, "float32x3"), attribute(1, 12, "float32x3"), attribute(2, 24, "float32x2"), attribute(3, 32, "float32x4"), attribute(4, 48, "uint32x2")] }];
  const unclipped = gpu.features.has("depth-clip-control") ? { unclippedDepth: true } : {}, depth = { format: "depth32float", depthWriteEnabled: true, depthCompare: "greater" };
  const [main, shadow] = await Promise.all([
    device.createRenderPipelineAsync({ label: "city", layout: device.createPipelineLayout({ bindGroupLayouts: [bgl0, bgl1] }), vertex: { module, entryPoint: "vsMesh", buffers },
      fragment: { module, entryPoint: "fs", targets: ctx.GB.map((format) => ({ format })) }, primitive: { topology: "triangle-list", cullMode: "none" }, depthStencil: depth }),
    device.createRenderPipelineAsync({ label: "city shadow", layout: device.createPipelineLayout({ bindGroupLayouts: [bgl0] }), vertex: { module, entryPoint: "vsMesh", buffers },
      primitive: { topology: "triangle-list", cullMode: "none", ...unclipped }, depthStencil: { ...depth, depthBias: -2, depthBiasSlopeScale: -2 } })]);
  const UD = new Float32Array(8 + 8 * 16); UD.set(facadeRows(NEW_YORK), 8);
  const uniform = device.createBuffer({ label: "city", size: UD.byteLength, usage: UNIFORM | COPY_DST });
  device.queue.writeBuffer(uniform, 0, UD);

  // ---- the rings, the near city first ----
  const cells = [], stats = { cells: 0, seen: 0, drawn: 0, meshes: 0, parts: 0, triangles: 0, waiting: 0, bytes: 0, rings: 0 };
  let failed = false;
  const files = entry.files.slice().sort((a, b) => a.ring - b.ring);
  files.reduce((before, file) => before.then(async () => {
    const r = await fetch(ctx.base + file.file); if (!r.ok) throw new Error(`${file.file}: HTTP ${r.status}`);
    const sky = parseSkyline(await r.arrayBuffer());
    for (const cell of sky.cells) {
      const p = placeOf(cell, frame), x = p.x + 0.5 * CELL * p.sx, z = p.z - 0.5 * CELL * p.sz, top = Math.max(cell.top, 0), ground = ctx.groundAt(x, z);
      cells.push({ sky, cell, centre: [x, ground + top / 2, z], radius: Math.hypot(0.75 * CELL, top / 2 + 20), level: 0, meshes: new Map() });
    }
    stats.rings++; stats.cells = cells.length;
  }), Promise.resolve()).catch((e) => { failed = true; console.warn("world/city: " + e.message); });

  let frameNo = 0, draws = [];
  function build(c, level, count) {
    const m = cityMesh(c.sky, c.cell, count, frame, hideXZ), records = buf(m.records, STORAGE);
    const mesh = { v: buf(m.vertices, VERTEX), i: buf(m.indices, INDEX), records, n: m.indices.length, parts: count - m.hidden, bytes: m.vertices.byteLength + m.indices.byteLength + m.records.byteLength, used: frameNo,
      group: device.createBindGroup({ layout: bgl1, entries: [{ binding: 0, resource: { buffer: records } }, { binding: 1, resource: { buffer: uniform } }] }) };
    c.meshes.set(level, mesh); stats.bytes += mesh.bytes; stats.meshes++;
    return mesh;
  }
  function drop(c, level) { const m = c.meshes.get(level); for (const b of [m.v, m.i, m.records]) b.destroy(); c.meshes.delete(level); stats.bytes -= m.bytes; stats.meshes--; }

  return {
    stats,
    settled: () => failed || (stats.rings === files.length && stats.waiting === 0),
    /** Choose what each cell in view shows, and make what is missing: BUILD_MS of it a frame, `ms` when nothing else is going on. */
    update(st, ms = BUILD_MS) {
      frameNo++;
      const e = shared.env, eye = st.eye, t0 = performance.now(), pixel = 2 * (st.cam.tanY ?? Math.tan(st.cam.fov / 2)) / (shared.targets?.h ?? 1600), missing = [];
      UD.set([e.night, e.late ?? 0, e.time, 0, 0, -1, 0, 0], 0); device.queue.writeBuffer(uniform, 0, UD.subarray(0, 8));
      draws = []; Object.assign(stats, { seen: 0, drawn: 0, parts: 0, triangles: 0, waiting: 0 });
      for (const c of cells) {
        const d = Math.hypot(c.centre[0] - eye[0], c.centre[2] - eye[2]);
        c.near = Math.max(1, d - 0.71 * CELL);
        const x = c.centre[0] - eye[0], y = c.centre[1] - eye[1] - d * d / (2 * EARTH_R), z = c.centre[2] - eye[2];   // from the eye, the Earth's curve with it
        c.inView = st.planes.every((p) => p[0] * x + p[1] * y + p[2] * z + p[3] > -c.radius);
        // Out of view, only what may throw a shadow into it: the towers close by.
        if (!c.inView && c.near > 3000) continue;
        const level = Math.max(c.inView ? 0 : 3, levelFor(c.near, pixel, PIXELS)), count = prefixFor(c.sky, c.cell, level);
        if (!count) continue;
        stats.seen++;
        let mesh = c.meshes.get(level);
        if (!mesh) {
          missing.push([c.near + (c.inView ? 0 : 1e5), c, level, count]);
          for (const [, m] of c.meshes) if (!mesh || m.parts > mesh.parts) mesh = m;   // another level of the same cell stands in
        }
        if (mesh) { mesh.used = frameNo; draws.push({ c, mesh }); }
      }
      missing.sort((a, b) => a[0] - b[0]);
      let made = 0;
      for (const [, c, level, count] of missing) {
        if (made && performance.now() - t0 > ms) break;
        const mesh = build(c, level, count), old = draws.find((q) => q.c === c); made++;
        if (old) old.mesh = mesh; else draws.push({ c, mesh });
      }
      stats.waiting = missing.length - made;
      if (stats.bytes > budget) {
        const old = cells.flatMap((c) => [...c.meshes].filter(([, m]) => m.used !== frameNo).map(([level, m]) => [m.used, c, level])).sort((a, b) => a[0] - b[0]);
        for (const [, c, level] of old) { if (stats.bytes < budget * 0.9) break; drop(c, level); }
      }
    },
    drawGBuffer(pass) {
      pass.setPipeline(main); pass.setBindGroup(0, g0);
      for (const { c, mesh } of draws) {
        if (!c.inView || !mesh.n) continue;
        pass.setBindGroup(1, mesh.group); pass.setVertexBuffer(0, mesh.v); pass.setIndexBuffer(mesh.i, "uint32"); pass.drawIndexed(mesh.n);
        stats.drawn++; stats.parts += mesh.parts; stats.triangles += mesh.n / 3;
      }
    },
    drawShadow(pass, k, cascade, st) {
      const sun = st.sun, ce = cascade.centre;
      pass.setPipeline(shadow); pass.setBindGroup(0, g0s[k]);
      for (const { c, mesh } of draws) {
        const d = c.centre.map((v, i) => v - ce[i]), along = d[0] * sun[0] + d[1] * sun[1] + d[2] * sun[2];
        if (Math.hypot(...d.map((v, i) => v - sun[i] * along)) > cascade.r + c.radius || along < -cascade.r - c.radius || !mesh.n) continue;
        pass.setVertexBuffer(0, mesh.v); pass.setIndexBuffer(mesh.i, "uint32"); pass.drawIndexed(mesh.n);
      }
    },
  };
}
export { LEVELS };
