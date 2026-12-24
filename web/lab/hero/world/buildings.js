// Buildings of the world surface: every footprint of the region where it stands, with its roof form and height (the
// lidar refit of bake/world_buildings.py when baked/roofs.bin is there, else the product's own), dressed by a region
// style record (buildings-style.js) and drawn as
//   - one instanced shell per rectangular part (walls, gable ends, roof with overhang and fascia), 64 bytes each;
//   - one mesh for the polygon footprints;
//   - props as instanced tapered boxes (chimneys, stoops, porches, dormers, parapets, rooftop plant, steeples, cars
//     on the drive), generated chunk by chunk around the camera;
// all through one fragment shader (buildings-wgsl.js): cladding, roofing, the window grid, rooms behind the glass
// (interior mapping), lit windows by night. Nothing switches level of detail at a distance: the roof's overhang and
// every prop shrink to nothing as they fall under a pixel (vertex shader), and every pattern fades into its mean as
// its period nears a pixel (fragment shader). The far town is the same geometry carrying the mean of its own facade,
// lit windows included, so its glow keeps the pattern of the streets.
//
// URL: ?bstyle=<region style>, ?bprops=0 (no props), ?broofs=0 (ignore the lidar refit), ?bstreets=0.
// shared.airportOwnsBuildings: when the airport part sets it, the product's class-2 parts (hangars, terminal) are left to it.
import { shader } from "../gpu.js";
import { toGeo } from "../data/frame.js";
import { BUILDING_WGSL, KIND } from "./buildings-wgsl.js";
import { styleFor, facadeRows, ARCH } from "./buildings-style.js";
import { tableOf } from "./table.js";
import { loadRoofs, loadRoofMat, loadStreets } from "./buildings-data.js";
import { INST_FLOATS, REC_FLOATS, BOX_FLOATS, shellTemplate, boxTemplate, groupParts, styleBuilding, writeInstance, writeRecord, propsFor, polyMesh, polyProps, cellsOf } from "./buildings-gen.js";

export { WGSL } from "./buildings-wgsl.js";

/** The product's rectangles as generator parts, with the lidar refit applied where it measured something. */
function partsOf(R, roofs) {
  const n = R.count, I = R.instances, C = R.colours, parts = new Array(n);
  let refit = 0;
  for (let k = 0; k < n; k++) {
    const o = k * R.floats, derived = C[4 * k + 3] > 0;
    const p = { index: k, x: I[o], y: I[o + 1], z: I[o + 2], hl: I[o + 3], hw: I[o + 4], eave: I[o + 5], ridge: I[o + 6], yaw: I[o + 7], kind: I[o + 8], rand: I[o + 9], klass: I[o + 10], skirt: I[o + 11],
      colour: [C[4 * k], C[4 * k + 1], C[4 * k + 2]], formDerived: derived, heightDerived: derived, off: 0, clutter: 0 };
    if (roofs) {
      const [lat, lon] = toGeo(p.x, p.z), r = roofs.rect(lat, lon);
      if (r) p.roofI = r.i;
      if (r && !r.heightDerived) {
        p.kind = r.kind; p.eave = r.eave; p.ridge = r.ridge; p.formDerived = r.formDerived; p.heightDerived = false;
        if (r.kind === 0) p.clutter = r.extra; else if (r.kind === 1) p.off = r.extra;
        p.yaw += r.turns * Math.PI / 2;
        if (r.turns & 1) { const t = p.hl; p.hl = p.hw; p.hw = t; }
        refit++;
      }
    }
    parts[k] = p;
  }
  return { parts, refit };
}

/** The product's polygon mesh back into footprints: [{ ring [[x, z]], base (lowest ground), top, tris, rgb, klass }]. */
function polygonsOf(Pm) {
  const out = [], { positions: P, flags: Fl, colours: C, indices: I } = Pm, nv = Fl.length, item = new Int32Array(nv);
  let v = 0;
  while (v < nv) {
    let base = Infinity;
    while (v < nv && Fl[v] === 0) { base = Math.min(base, P[3 * v + 1]); v++; }
    const first = v, ring = [];
    while (v < nv && Fl[v] === 1) { ring.push([P[3 * v], P[3 * v + 2]]); item[v] = out.length; v++; }
    if (ring.length >= 3) out.push({ ring, base: base + 0.3, top: P[3 * first + 1], tris: [], first, rgb: [C[4 * first], C[4 * first + 1], C[4 * first + 2]], klass: C[4 * first + 3] });
    else for (let k = first; k < v; k++) item[k] = -1;
  }
  for (let t = 0; t < I.length; t += 3) { const a = I[t]; if (Fl[a] === 1 && item[a] >= 0) { const it = out[item[a]]; it.tris.push(I[t] - it.first, I[t + 1] - it.first, I[t + 2] - it.first); } }
  return out;
}

export default async function buildings(ctx, shared) {
  const B = ctx.objects?.buildings;
  if (!B?.rects) return null;
  const { gpu, Q } = ctx, { device } = gpu;
  const style = styleFor(ctx), high = Q.get("q") === "high";
  const [roofs, streets, roofMat] = await Promise.all([
    // The refit lives out of git (gradsim-data, DATA.md): data/roofs.json names the live bake. Without it the roofs are
    // the wide product's own (no request for a file that is not there).
    Q.get("broofs") === "0" || !shared.data ? null : fetch(new URL("roofs.json", shared.data)).then((r) => (r.ok ? r.json() : null)).catch(() => null)
      .then((m) => (m ? loadRoofs(new URL(`${m.dir}/${m.file}`, shared.data)) : null)),
    Q.get("bstreets") === "0" ? null : loadStreets(ctx.base),
    // Each roof's material and colour as the photograph shows it (bake/world_roofs_naip.py, out of git like the refit).
    Q.get("broofmat") === "0" || !shared.data ? null : fetch(new URL("roofmat.json", shared.data)).then((r) => (r.ok ? r.json() : null)).catch(() => null)
      .then((m) => (m ? loadRoofMat(new URL(`${m.dir}/${m.file}`, shared.data)) : null))]);

  // ---- the buildings: parts, groups, style ----
  const T = ctx.world.terrain, LC = ctx.world.landcover;
  const nlcdAt = LC ? (x, z) => { const j = Math.round((x - T.x0) / T.dx), i = Math.round((z - T.z0) / T.dz); return i >= 0 && i < LC.rows && j >= 0 && j < LC.cols ? LC.classes[i * LC.cols + j] : 22; } : null;
  const env = { nlcdAt, streets, roofMat: roofs && roofMat ? roofMat : null, albedoScale: ctx.world.imagery?.albedoScale ?? 0.77 };
  const R = B.rects, n = R.count;
  let { parts, refit } = partsOf(R, roofs), groups = groupParts(parts);
  const buildingCount = groups.length;
  for (const g of groups) styleBuilding(g, style, env);
  let polys = B.polygons ? polygonsOf(B.polygons) : [];
  polys.forEach((poly, k) => {
    const xs = poly.ring.map((q) => q[0]), zs = poly.ring.map((q) => q[1]), x0 = Math.min(...xs), x1 = Math.max(...xs), z0 = Math.min(...zs), z1 = Math.max(...zs);
    let clutter = 0, roofI;
    if (roofs) for (const q of poly.ring) { const [lat, lon] = toGeo(q[0], q[1]), r = roofs.poly(lat, lon); if (r) { roofI = r.i; if (!r.derived) { poly.top = poly.base + r.deck; clutter = r.clutter; } break; } }
    let area = 0; poly.ring.forEach((a, i) => { const b = poly.ring[(i + 1) % poly.ring.length]; area += a[0] * b[1] - b[0] * a[1]; });
    const p = { index: n + k, x: (x0 + x1) / 2, y: poly.base, z: (z0 + z1) / 2, hl: (x1 - x0) / 2, hw: (z1 - z0) / 2, yaw: 0, kind: 0, eave: poly.top - poly.base, ridge: poly.top - poly.base, rand: (k * 0.6180339887) % 1,
      klass: poly.klass, skirt: 0.3, colour: poly.rgb, formDerived: false, heightDerived: false, off: 0, clutter, roofI };
    p.g = { parts: [p], area: Math.abs(area) / 2, h: p.eave, main: p, klass: p.klass, seed: p.rand };
    styleBuilding(p.g, style, { ...env, streets: null });
    p.front = 0; p.doorS = -100; p.flags = 0;
    poly.p = p;
  });

  let inst = new Float32Array(n * INST_FLOATS), recs = new Float32Array((n + polys.length) * REC_FLOATS);
  const airportOwned = [];
  parts.forEach((p, k) => { writeInstance(p, k, inst, k * INST_FLOATS); writeRecord(p, recs, k * REC_FLOATS); if (p.klass === 2) airportOwned.push(k); });
  let MV = [], MI = [], polyBoxes = [];
  polys.forEach((poly, k) => { writeRecord(poly.p, recs, (n + k) * REC_FLOATS); polyMesh(poly, n + k, MV, MI); if (Q.get("bprops") !== "0") polyProps(poly, n + k, style, polyBoxes); });
  const meshV = new Float32Array(MV), meshU = new Uint32Array(meshV.buffer);
  for (let v = 0; v < MV.length / 14; v++) { meshU[v * 14 + 12] = MV[v * 14 + 12]; meshU[v * 14 + 13] = MV[v * 14 + 13]; }

  // Chunks: the loader's (512 m cells, parts sorted by cell), with bounds for the refitted heights.
  const chunks = R.chunks.map((c) => {
    let top = -Infinity, bot = Infinity;
    for (let k = c.first; k < c.first + c.count; k++) { const p = parts[k]; top = Math.max(top, p.y0 + p.ridgeH + 12); bot = Math.min(bot, p.y0 - p.skirtD); }
    const b = c.bounds, centre = [(b[0] + b[3]) / 2, (bot + top) / 2, (b[2] + b[5]) / 2];
    return { first: c.first, count: c.count, centre, radius: Math.hypot(b[3] - b[0], top - bot, b[5] - b[2]) / 2 + 30, props: null, lamps: null };
  });

  // All that is asked of a part from here on is its props, when the flight first comes near: keep its numbers, not the object.
  for (const p of parts) { p.main = p.g.main === p; p.seed = p.g.seed; }
  const table = tableOf(parts, ["g"]);
  const partAt = (k) => { const p = table.row(k); p.g = { seed: p.seed, main: p.main ? p : null }; return p; };

  // ---- GPU ----
  const VB = GPUBufferUsage.VERTEX, IB = GPUBufferUsage.INDEX;
  const buf = (data, usage) => { const b = device.createBuffer({ size: Math.max(16, Math.ceil(data.byteLength / 4) * 4), usage: usage | GPUBufferUsage.COPY_DST }); device.queue.writeBuffer(b, 0, data); return b; };
  const rich = shellTemplate(true), simple = shellTemplate(false), cube = boxTemplate();
  const tpl = { rich: { v: buf(rich.vertices, VB), i: buf(rich.indices, IB), n: rich.indices.length }, simple: { v: buf(simple.vertices, VB), i: buf(simple.indices, IB), n: simple.indices.length }, box: { v: buf(cube.vertices, VB), i: buf(cube.indices, IB), n: cube.indices.length } };
  const instBuf = buf(inst, VB), recBuf = buf(recs, GPUBufferUsage.STORAGE);
  const ownedInst = airportOwned.map((k) => inst.slice(k * INST_FLOATS, (k + 1) * INST_FLOATS));
  inst = recs = null;
  const meshBuf = MI.length ? { v: buf(meshV, VB), i: buf(new Uint32Array(MI), IB), n: MI.length } : null;
  const polyBox = cellsOf(polyBoxes, BOX_FLOATS), polyBoxBuf = polyBoxes.length ? { v: buf(polyBox.data, VB), cells: polyBox.cells } : null;
  const UD = new Float32Array(8 + 8 * 16); UD.set(facadeRows(style), 8);
  const uBuf = device.createBuffer({ size: UD.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  // The facade table once (the per-frame write below covers only the first 8 floats: occupancy and north). Without this
  // every archetype had zero-width windows and the whole town was blank walls (2026-12-12, round b03 ?bdbg=1).
  device.queue.writeBuffer(uBuf, 0, UD);

  const SS = GPUShaderStage;
  const bgl0 = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: SS.VERTEX | SS.FRAGMENT, buffer: {} }] });
  const bgl1 = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: SS.FRAGMENT, buffer: { type: "read-only-storage" } }, { binding: 1, visibility: SS.FRAGMENT, buffer: {} }] });
  const g0 = device.createBindGroup({ layout: bgl0, entries: [{ binding: 0, resource: { buffer: ctx.frameBuffer } }] });
  const g0s = ctx.shadowFrames.map((b) => device.createBindGroup({ layout: bgl0, entries: [{ binding: 0, resource: { buffer: b } }] }));
  const g1 = device.createBindGroup({ layout: bgl1, entries: [{ binding: 0, resource: { buffer: recBuf } }, { binding: 1, resource: { buffer: uBuf } }] });
  const module = await shader(gpu, "world buildings", BUILDING_WGSL);
  const f4 = (loc, offset) => ({ shaderLocation: loc, offset, format: "float32x4" });
  const instanced = [{ arrayStride: 16, attributes: [f4(0, 0)] }, { arrayStride: 64, stepMode: "instance", attributes: [f4(1, 0), f4(2, 16), f4(3, 32), f4(4, 48)] }];
  const meshLayout = [{ arrayStride: 56, attributes: [{ shaderLocation: 0, offset: 0, format: "float32x3" }, { shaderLocation: 1, offset: 12, format: "float32x3" }, { shaderLocation: 2, offset: 24, format: "float32x2" }, f4(3, 32), { shaderLocation: 4, offset: 48, format: "uint32x2" }] }];
  const targets = ctx.GB.map((format) => ({ format }));
  const unclipped = gpu.features.has("depth-clip-control") ? { unclippedDepth: true } : {};
  const pipes = (label, entryPoint, buffers) => ({
    main: device.createRenderPipeline({ label, layout: device.createPipelineLayout({ bindGroupLayouts: [bgl0, bgl1] }), vertex: { module, entryPoint, buffers }, fragment: { module, entryPoint: "fs", targets },
      primitive: { topology: "triangle-list", cullMode: "none" }, depthStencil: { format: "depth32float", depthWriteEnabled: true, depthCompare: "greater" } }),
    shadow: device.createRenderPipeline({ label: label + " shadow", layout: device.createPipelineLayout({ bindGroupLayouts: [bgl0] }), vertex: { module, entryPoint, buffers },
      primitive: { topology: "triangle-list", cullMode: "none", ...unclipped }, depthStencil: { format: "depth32float", depthWriteEnabled: true, depthCompare: "greater", depthBias: -2, depthBiasSlopeScale: -2.0 } }),
  });
  const shellP = pipes("building shells", "vsShell", instanced), boxP = pipes("building props", "vsBox", instanced), meshP = pipes("building polygons", "vsMesh", meshLayout);

  // The airport's own buildings: hidden (a part of no size) while the airport part draws them.
  let hidden = false;
  const hideAirport = (on) => {
    hidden = on;
    for (const [q, k] of airportOwned.entries()) { const a = ownedInst[q].slice(); if (on) { a[3] = 0; a[4] = 0; a[5] = -1e4; a[6] = -1e4; } device.queue.writeBuffer(instBuf, k * INST_FLOATS * 4, a); }
  };

  // ---- props, chunk by chunk ----
  const wantProps = Q.get("bprops") !== "0";
  const stats = { parts: n, polygons: polys.length, buildings: buildingCount, refit, style: style.name, streets: streets?.count ?? 0, propChunks: 0, props: polyBoxes.length / BOX_FLOATS, lamps: 0, drawn: 0, rich: 0, propsDrawn: 0, archetypes: Object.fromEntries(ARCH.map((a, k) => [a, groups.filter((g) => g.arch === k).length])) };
  function buildProps(c, k) {
    const out = [], lamps = [];
    for (let i = c.first; i < c.first + c.count; i++) { const p = partAt(i); if (p.klass === 2 && hidden) continue; propsFor(p, i, style, ctx.groundAt, out, lamps); }
    c.props = out.length ? { v: buf(new Float32Array(out), VB), n: out.length / BOX_FLOATS } : { v: null, n: 0 };
    stats.propChunks++; stats.props += c.props.n;
    if (lamps.length && shared.lamps?.add) { try { c.lamps = shared.lamps.add("buildings-porch-" + k, new Float32Array(lamps)); stats.lamps += lamps.length / 16; } catch (e) { console.warn("world/buildings: lamps.add failed", e); } }
  }

  let eye = [0, 0, 0], planes = [], pxAngle = 4e-4, richR = 2500, propR = 5000, frames = 0, lastEye = null;
  const outside = (c) => { for (const p of planes) if (p[0] * c.centre[0] + p[1] * c.centre[1] + p[2] * c.centre[2] + p[3] < -c.radius) return true; return false; };
  const distTo = (c) => Math.max(0, Math.hypot(c.centre[0] - eye[0], c.centre[1] - eye[1], c.centre[2] - eye[2]) - c.radius);

  // The outlined buildings' parapets and roof plant, 71,000 boxes over the whole region: only the cells that can be seen.
  function drawCells(pass, seen) {
    let first = 0, count = 0;
    for (const c of polyBoxBuf.cells) {
      if (!seen(c)) continue;
      if (count && first + count !== c.first) { pass.drawIndexed(tpl.box.n, count, 0, 0, first); count = 0; }
      if (!count) first = c.first;
      count += c.count;
    }
    if (count) pass.drawIndexed(tpl.box.n, count, 0, 0, first);
  }

  // Neighbouring visible chunks with the same template occupy consecutive
  // instances. Preserve their order and split only at a gap or a LOD boundary.
  function drawShells(pass, t, visible, near) {
    let first = 0, count = 0, total = 0;
    for (const c of visible) {
      if (near !== undefined && (distTo(c) < richR) !== near) continue;
      if (count && first + count !== c.first) {
        pass.drawIndexed(t.n, count, 0, 0, first);
        count = 0;
      }
      if (!count) first = c.first;
      count += c.count;
      total += c.count;
    }
    if (count) pass.drawIndexed(t.n, count, 0, 0, first);
    return total;
  }

  parts = groups = polys = MV = MI = polyBoxes = null;   // the closures below would keep them for as long as the flight
  if (ctx.scenery) ctx.scenery.buildingsOff = true;       // the grey boxes of scenery.js go; its trees stay
  return {
    stats, style, partAt, chunks,
    update(st) {
      eye = st.eye;
      planes = st.planes.map((p) => [p[0], p[1], p[2], p[3] - (p[0] * eye[0] + p[1] * eye[1] + p[2] * eye[2])]);
      const tanY = st.cam.tanY ?? Math.tan(st.cam.fov / 2);
      pxAngle = 2 * tanY / (shared.targets?.h ?? 1600);
      richR = Math.min(6000, 1.3 / pxAngle); propR = Math.min(high ? 3500 : 7000, 3.2 / pxAngle);
      if (!!shared.airportOwnsBuildings !== hidden) hideAirport(!!shared.airportOwnsBuildings);
      // Occupancy: night from the scenario; "late" from the clock when the scenario has a date, else from how far down the sun is.
      const e = shared.env;
      UD.set([e.night, e.late ?? 0, e.time, Number(Q.get("bdbg") ?? 0), 0, -1, 0, 0], 0);
      device.queue.writeBuffer(uBuf, 0, UD.subarray(0, 8));
      // Props for the chunks in range, nearest first; a cut (a still, a new place) may take longer than a frame in flight.
      if (wantProps) {
        const cut = !lastEye || Math.hypot(eye[0] - lastEye[0], eye[2] - lastEye[2]) > 400 || frames < 3;
        lastEye = eye; frames++;
        const todo = [];
        chunks.forEach((c, k) => { if (!c.props) { const d = distTo(c); if (d < propR) todo.push([d, c, k]); } });
        if (todo.length) {
          todo.sort((a, b) => a[0] - b[0]);
          const t0 = performance.now(), budget = cut ? 400 : 3;
          for (const [, c, k] of todo) { buildProps(c, k); if (performance.now() - t0 > budget) break; }
        }
      }
    },
    drawGBuffer(pass) {
      stats.drawn = 0; stats.rich = 0; stats.propsDrawn = 0;
      pass.setBindGroup(0, g0); pass.setBindGroup(1, g1);
      pass.setPipeline(shellP.main); pass.setVertexBuffer(1, instBuf);
      const vis = chunks.filter((c) => !outside(c));
      for (const [t, near] of [[tpl.rich, true], [tpl.simple, false]]) {
        pass.setVertexBuffer(0, t.v); pass.setIndexBuffer(t.i, "uint16");
        const count = drawShells(pass, t, vis, near);
        stats.drawn += count;
        if (near) stats.rich += count;
      }
      if (meshBuf) { pass.setPipeline(meshP.main); pass.setVertexBuffer(0, meshBuf.v); pass.setIndexBuffer(meshBuf.i, "uint32"); pass.drawIndexed(meshBuf.n); }
      pass.setPipeline(boxP.main); pass.setVertexBuffer(0, tpl.box.v); pass.setIndexBuffer(tpl.box.i, "uint16");
      if (polyBoxBuf) { pass.setVertexBuffer(1, polyBoxBuf.v); drawCells(pass, (c) => !outside(c) && distTo(c) <= propR); }
      for (const c of vis) { if (!c.props?.n || distTo(c) > propR) continue; pass.setVertexBuffer(1, c.props.v); pass.drawIndexed(tpl.box.n, c.props.n); stats.propsDrawn += c.props.n; }
    },
    drawShadow(pass, k, cascade, st) {
      if (k === 3 && high) return;
      const sun = st.sun, ce = cascade.centre, r = cascade.r, texel = cascade.texel ?? 2 * r / 2048;
      const reach = (c) => {
        const d = [c.centre[0] - ce[0], c.centre[1] - ce[1], c.centre[2] - ce[2]], along = d[0] * sun[0] + d[1] * sun[1] + d[2] * sun[2];
        const perp = Math.hypot(d[0] - sun[0] * along, d[1] - sun[1] * along, d[2] - sun[2] * along);
        return perp < r + c.radius && along > -r - c.radius && along < r + c.radius + 1200;
      };
      const vis = chunks.filter(reach);
      pass.setBindGroup(0, g0s[k]);
      pass.setPipeline(shellP.shadow); pass.setVertexBuffer(1, instBuf);
      const t = texel < 0.25 ? tpl.rich : tpl.simple;
      pass.setVertexBuffer(0, t.v); pass.setIndexBuffer(t.i, "uint16");
      drawShells(pass, t, vis);
      if (meshBuf) { pass.setPipeline(meshP.shadow); pass.setVertexBuffer(0, meshBuf.v); pass.setIndexBuffer(meshBuf.i, "uint32"); pass.drawIndexed(meshBuf.n); }
      if (texel < 0.7) {
        pass.setPipeline(boxP.shadow); pass.setVertexBuffer(0, tpl.box.v); pass.setIndexBuffer(tpl.box.i, "uint16");
        if (polyBoxBuf) { pass.setVertexBuffer(1, polyBoxBuf.v); drawCells(pass, reach); }
        for (const c of vis) { if (!c.props?.n) continue; pass.setVertexBuffer(1, c.props.v); pass.drawIndexed(tpl.box.n, c.props.n); }
      }
    },
  };
}
