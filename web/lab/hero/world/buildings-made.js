// What world/buildings.js draws, worked out from the products: pure numbers, so that a worker may do it (gfx/jobkinds.js
// "buildings": two seconds of a page's own time otherwise, while somebody is flying).
//
//   makeBuildings(input) -> { inst, recs, owned, mesh: { v, i }, polyBox: { data, cells, count }, chunks, table, stats }
// `input` (buildings.js inputOf) is plain data: the loader's rectangles and polygons, the land cover on the terrain's grid,
// the region's style and the page's address switches.
import { setOrigin, makeFrame, toGeo } from "../data/frame.js";
import { styleFor, ARCH } from "./buildings-style.js";
import { columnsOf } from "./table.js";
import { loadRoofs, loadRoofMat, loadStreets } from "./buildings-data.js";
import { INST_FLOATS, REC_FLOATS, BOX_FLOATS, groupParts, styleBuilding, writeInstance, writeRecord, polyMesh, polyProps, cellsOf } from "./buildings-gen.js";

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

export async function makeBuildings(o) {
  if (o.origin) setOrigin(makeFrame(...o.origin));
  const Q = new URLSearchParams(o.search), style = styleFor({ Q, world: o.world });
  const [roofs, streets, roofMat] = await Promise.all([
    // The refit lives out of git (gradsim-data, DATA.md): data/roofs.json names the live bake. Without it the roofs are
    // the wide product's own (no request for a file that is not there).
    Q.get("broofs") === "0" || !o.data ? null : fetch(new URL("roofs.json", o.data)).then((r) => (r.ok ? r.json() : null)).catch(() => null)
      .then((m) => (m ? loadRoofs(new URL(`${m.dir}/${m.file}`, o.data)) : null)),
    Q.get("bstreets") === "0" ? null : loadStreets(o.base),
    // Each roof's material and colour as the photograph shows it (bake/world_roofs_naip.py, out of git like the refit).
    Q.get("broofmat") === "0" || !o.data ? null : fetch(new URL("roofmat.json", o.data)).then((r) => (r.ok ? r.json() : null)).catch(() => null)
      .then((m) => (m ? loadRoofMat(new URL(`${m.dir}/${m.file}`, o.data)) : null))]);

  // ---- the buildings: parts, groups, style ----
  const T = o.world.terrain, LC = o.world.landcover;
  const nlcdAt = LC ? (x, z) => { const j = Math.round((x - T.x0) / T.dx), i = Math.round((z - T.z0) / T.dz); return i >= 0 && i < LC.rows && j >= 0 && j < LC.cols ? LC.classes[i * LC.cols + j] : 22; } : null;
  const env = { nlcdAt, streets, roofMat: roofs && roofMat ? roofMat : null, albedoScale: o.world.albedoScale ?? 0.77 };
  const R = o.rects, n = R.count;
  const { parts, refit } = partsOf(R, roofs), groups = groupParts(parts);
  const buildingCount = groups.length;
  for (const g of groups) styleBuilding(g, style, env);
  const polys = o.polygons ? polygonsOf(o.polygons) : [];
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

  const inst = new Float32Array(n * INST_FLOATS), recs = new Float32Array((n + polys.length) * REC_FLOATS);
  const airportOwned = [];
  parts.forEach((p, k) => { writeInstance(p, k, inst, k * INST_FLOATS); writeRecord(p, recs, k * REC_FLOATS); if (p.klass === 2) airportOwned.push(k); });
  const MV = [], MI = [], polyBoxes = [];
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
  const table = columnsOf(parts, ["g"]), polyBox = cellsOf(polyBoxes, BOX_FLOATS);
  return { inst, recs, owned: airportOwned, mesh: { v: meshV, i: new Uint32Array(MI) }, polyBox: { ...polyBox, count: polyBoxes.length / BOX_FLOATS }, chunks, table,
    stats: { parts: n, polygons: polys.length, buildings: buildingCount, refit, streets: streets?.count ?? 0, archetypes: Object.fromEntries(ARCH.map((a, k) => [a, groups.filter((g) => g.arch === k).length])) } };
}
