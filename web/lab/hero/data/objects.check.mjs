// node web/lab/hero/data/objects.check.mjs : loads every product from disk through loadHeroObjects, prints counts,
// bounds and chunk statistics, and checks positions against each other. Exits 1 on a failed check.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadHeroObjects, LIGHT_KINDS, parseBuildings } from "./objects.js";
import { toW, toGeo } from "./frame.js";
import { parseTile } from "../../../world.js";
import { inside } from "../../../airport.js";

const world = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../world") + "/";
const fetchBytes = async (u) => { const b = fs.readFileSync(u); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); };
const fetchJson = async (u) => JSON.parse(fs.readFileSync(u, "utf8"));
let failed = 0;
const check = (name, ok, detail = "") => { console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? "  " + detail : ""}`); if (!ok) failed++; };
const f1 = (v) => (Array.isArray(v) || ArrayBuffer.isView(v) ? Array.from(v, (x) => +x.toFixed(1)).join(", ") : (+v).toFixed(1));
const stats = (chunks, key = "count") => { const c = chunks.map((x) => x[key]).sort((a, b) => a - b); return `${c.length} chunks, ${key} min ${c[0]} median ${c[c.length >> 1]} max ${c.at(-1)}`; };

const t0 = performance.now();
const data = await loadHeroObjects(world, { fetchBytes, fetchJson, lidarBuildings: true });
console.log(`loaded and built in ${(performance.now() - t0).toFixed(0)} ms; ground: ${data.ground}`);
const manifest = await fetchJson(world + "world.json"), tile = parseTile(await fetchBytes(world + manifest.terrain.file));
const ground = (x, z) => { const [la, lo] = toGeo(x, z); return tile.ground(la, lo).height; };

// ---- Trees
const T = data.trees;
console.log(`\ntrees: ${T.count} (${T.evergreen} evergreen), ${(T.instances.byteLength / 1e6).toFixed(1)} MB, bounds ${f1(T.bounds)}`);
console.log(`  ${T.chunkSize} m: ${stats(T.chunks)}`);
check("tree count matches the manifest", T.count === manifest.objects.trees && T.evergreen === manifest.objects.evergreen);
check("tree chunks cover the buffer once", T.chunks.reduce((s, c) => s + c.count, 0) === T.count && T.chunks.every((c, i) => i === 0 || c.first === T.chunks[i - 1].first + T.chunks[i - 1].count));
{
  let worst = 0, outside = 0, hMax = 0, rMin = 9, rMax = 0, rnd = 0;
  for (const c of T.chunks) for (let s = c.first; s < c.first + c.count; s++) {
    const [x, y, z, h, r, , q] = T.instances.subarray(s * 8, s * 8 + 8);
    worst = Math.max(worst, Math.abs(y - ground(x, z)));
    if (Math.floor(x / T.chunkSize) !== c.cell[0] || Math.floor(z / T.chunkSize) !== c.cell[1]) outside++;
    hMax = Math.max(hMax, h); rMin = Math.min(rMin, r); rMax = Math.max(rMax, r); rnd += q;
  }
  check("every tree's base is on the tile's ground", worst < 0.01, `worst ${worst.toFixed(4)} m (float32)`);
  check("every tree is in its chunk's cell", outside === 0);
  check("tree sizes are the product's ranges", hMax <= 63.75 && rMin >= 1.5 - 1e-3 && rMax <= 12 + 1e-3, `height max ${hMax}, radius ${rMin.toFixed(1)}..${rMax.toFixed(1)}; mean random ${(rnd / T.count).toFixed(3)}`);
  // A known tree: the one nearest the runway 16 threshold. Its ground against the threshold's surveyed elevation.
  const thr = toW(41.07555311, -73.71330558);
  let best = -1, bd = Infinity;
  for (let s = 0; s < T.count; s++) { const d = Math.hypot(T.instances[s * 8] - thr[0], T.instances[s * 8 + 2] - thr[2]); if (d < bd) { bd = d; best = s; } }
  const tr = T.instances.subarray(best * 8, best * 8 + 8), [la, lo] = toGeo(tr[0], tr[2]), g = tile.ground(la, lo);
  console.log(`  tree nearest the runway 16 threshold: ${bd.toFixed(0)} m away at W ${f1(tr.subarray(0, 3))}, ${tr[3]} m tall, crown radius ${tr[4].toFixed(1)} m, evergreen ${tr[5]}; ground there ${(g.height - g.geoid).toFixed(1)} m NAVD88`);
  check("that tree stands on the ground, near field elevation", Math.abs(tr[1] - g.height) < 0.01 && Math.abs(g.height - g.geoid - 133.8) < 15 && bd > 60, `the bake keeps none within 60 m of a runway`);
}

// ---- Buildings
const B = data.buildings, R = B.rects, P = B.polygons;
console.log(`\nbuildings: ${R.count} rectangular parts ${JSON.stringify(R.roofs)} ${JSON.stringify(R.classes)}, ${(R.instances.byteLength / 1e6).toFixed(1)} MB, bounds ${f1(R.bounds)}`);
console.log(`  ${R.chunkSize} m: ${stats(R.chunks)}`);
console.log(`  polygons: ${P.count}, ${P.vertexCount} vertices, ${P.indices.length / 3} triangles; ${stats(P.chunks)}`);
console.log(`  lidar (fallback, not drawn with the above): ${B.lidar.count} buildings, ${B.lidar.positions.length / 3} vertices`);
check("building counts match the manifest", R.count === manifest.buildings.rects && P.count === manifest.buildings.polygons, "roof kinds differ a little from manifest.buildings.stats: the bake counts them before it flattens roofs with under 0.6 m of rise");
{
  let worst = 0, bad = 0, skirtMax = 0;
  for (let s = 0; s < R.count; s++) {
    const v = R.instances.subarray(s * 12, s * 12 + 12);
    worst = Math.max(worst, Math.abs(v[1] - ground(v[0], v[2])));
    if (!(v[3] > 0 && v[4] > 0 && v[6] >= v[5] && v[5] > 0 && v[11] >= 0.3 - 1e-4 && v[7] >= 0 && v[7] < 6.2832)) bad++;
    skirtMax = Math.max(skirtMax, v[11]);
  }
  check("every part's ground y is the tile's at its centre, sizes sane", worst < 0.01 && bad === 0, `worst ${worst.toFixed(4)} m, ${bad} bad, deepest skirt ${skirtMax.toFixed(1)} m`);
  // Yaw: rebuild a part's corner from the instance and compare with the bake's own (east, north) construction.
  const parsed = await parseBuildings(await fetchBytes(world + manifest.buildings.file));
  const k = parsed.rects.findIndex((r) => r.klass === 2 && r.length > 60), r = parsed.rects[k], c = toW(r.lat, r.lon);
  let s = -1;
  for (let q = 0; q < R.count; q++) if (Math.abs(R.instances[q * 12] - c[0]) < 1e-2 && Math.abs(R.instances[q * 12 + 2] - c[2]) < 1e-2 && Math.abs(R.instances[q * 12 + 3] - r.length / 2) < 1e-3) { s = q; break; }
  const v = R.instances.subarray(s * 12, s * 12 + 12), yaw = v[7];
  const U = [Math.cos(yaw), -Math.sin(yaw)], V = [-Math.sin(yaw), -Math.cos(yaw)];
  const corner = [v[0] + U[0] * v[3] + V[0] * v[4], v[2] + U[1] * v[3] + V[1] * v[4]];
  const e = r.length / 2 * Math.cos(r.angle) - r.width / 2 * Math.sin(r.angle), n = r.length / 2 * Math.sin(r.angle) + r.width / 2 * Math.cos(r.angle);
  check("yaw convention: +u, +v corner = bake's east/north corner", Math.hypot(corner[0] - (c[0] + e), corner[1] - (c[2] - n)) < 0.01, `airport part ${r.length} x ${r.width} m, yaw ${(yaw * 180 / Math.PI).toFixed(1)} deg`);
  // Polygon mesh: wall normals point out of the footprint, triangles wind counter-clockwise seen from outside.
  let wrongN = 0, wrongW = 0, walls = 0, tested = 0;
  const pos = P.positions, nor = P.normals, I = P.indices;
  const rings = parsed.polygons.map((p) => { const ring = p.ring.map(([la, lo]) => { const w = toW(la, lo); return [w[0], w[2]]; }); return { ring, x0: Math.min(...ring.map((q) => q[0])), x1: Math.max(...ring.map((q) => q[0])), z0: Math.min(...ring.map((q) => q[1])), z1: Math.max(...ring.map((q) => q[1])) }; });
  const inAny = (x, z) => rings.some((r) => x > r.x0 && x < r.x1 && z > r.z0 && z < r.z1 && inside([r.ring], x, z));
  for (let t = 0; t < I.length; t += 3) {
    const [a, b, c2] = [I[t], I[t + 1], I[t + 2]];
    const ux = pos[3 * b] - pos[3 * a], uy = pos[3 * b + 1] - pos[3 * a + 1], uz = pos[3 * b + 2] - pos[3 * a + 2], wx = pos[3 * c2] - pos[3 * a], wy = pos[3 * c2 + 1] - pos[3 * a + 1], wz = pos[3 * c2 + 2] - pos[3 * a + 2];
    const g = [uy * wz - uz * wy, uz * wx - ux * wz, ux * wy - uy * wx];
    if (g[0] * nor[3 * a] + g[1] * nor[3 * a + 1] + g[2] * nor[3 * a + 2] < -0.002 * Math.hypot(ux, uy, uz) * Math.hypot(wx, wy, wz)) wrongW++;        // slivers thinner than float32 rounding at 12 km aside
    if (P.flags[a]) continue;
    walls++;
    // Every 7th wall triangle with a level edge over 2 m: 0.1 m along its normal from that edge's middle is outside every
    // footprint, 0.1 m against it inside one.
    if (walls % 7) continue;
    const e = Math.hypot(wx, wz) >= 2 && Math.abs(wy) < 1e-6 ? c2 : Math.hypot(ux, uz) >= 2 && Math.abs(uy) < 1e-6 ? b : -1;
    if (e < 0) continue;
    const mx = (pos[3 * a] + pos[3 * e]) / 2, mz = (pos[3 * a + 2] + pos[3 * e + 2]) / 2, nx = nor[3 * a], nz = nor[3 * a + 2];
    const outside = !inAny(mx + nx * 0.1, mz + nz * 0.1), inner = inAny(mx - nx * 0.1, mz - nz * 0.1);
    if (outside !== inner) continue;          // a wall shared by two footprints, or a sliver: no verdict
    tested++; if (!outside) wrongN++;
  }
  check("polygon walls face outwards and wind counter-clockwise from outside", tested > 1000 && wrongN <= 0.002 * tested && wrongW === 0, `${walls} wall triangles, ${wrongW} wound against their normal, ${wrongN} of ${tested} sampled walls face inwards`);
  // The airport's buildings: class 2 parts, and the FAA's named footprints against them.
  const ap = [];
  for (let q = 0; q < R.count; q++) if (R.instances[q * 12 + 10] === 2) ap.push(R.instances.subarray(q * 12, q * 12 + 12));
  const apPolys = parsed.polygons.filter((p) => p.klass === 2);
  console.log(`  airport class: ${ap.length} rectangular parts and ${apPolys.length} polygons; largest parts (m): ${ap.map((v) => [2 * v[3], 2 * v[4], v[5]]).sort((a, b) => b[0] * b[1] - a[0] * a[1]).slice(0, 6).map((v) => `${v[0].toFixed(0)}x${v[1].toFixed(0)}x${v[2].toFixed(0)}`).join(" ")}`);
  const fp = data.airport.footprints;
  let covered = 0;
  const names = [];
  const inRect = (v, x, z) => { const dx = x - v[0], dz = z - v[2], u = dx * Math.cos(v[7]) - dz * Math.sin(v[7]), w = -dx * Math.sin(v[7]) - dz * Math.cos(v[7]); return Math.abs(u) <= v[3] + 2 && Math.abs(w) <= v[4] + 2; };
  const polyRings = parsed.polygons.map((p) => p.ring.map(([la, lo]) => { const w = toW(la, lo); return [w[0], w[2]]; }));
  for (const f of fp) {
    const ring = f.rings[0];
    let cx = 0, cz = 0;
    for (let q = 0; q < ring.length; q += 3) { cx += ring[q]; cz += ring[q + 2]; }
    cx /= ring.length / 3; cz /= ring.length / 3;
    let hit = false;
    for (let q = 0; q < R.count && !hit; q++) { const v = R.instances.subarray(q * 12, q * 12 + 12); if (Math.abs(v[0] - cx) < 200 && Math.abs(v[2] - cz) < 200 && inRect(v, cx, cz)) hit = true; }
    if (!hit) hit = polyRings.some((r) => inside([r], cx, cz));
    if (hit) covered++; else names.push(f.name);
  }
  console.log(`  FAA Airport Mapping footprints at HPN: ${fp.length} (${[...new Set(fp.map((f) => f.name))].slice(0, 14).join(", ")} ...); centroid inside a drawn building: ${covered}; not: ${names.map((n) => n || "(unnamed)").join(", ") || "none"}`);
  console.log(`  all FAA names: ${[...new Set(fp.map((f) => f.name || "(unnamed)"))].join(", ")}`);
  check("the FAA's airport buildings are mostly present in the drawn product", covered >= 0.7 * fp.length, `${covered} of ${fp.length}`);
}

// ---- Airport
const A = data.airport, pv = A.pavements;
console.log(`\nairport ${A.id}: pavement field ${pv.w} x ${pv.h} at ${pv.texel} m, origin ${f1([pv.x0, pv.z0])}, band ${pv.band} m; mesh ${pv.mesh.vertexCount} vertices, ${pv.mesh.indices.length / 3} triangles ${JSON.stringify(pv.mesh.polygons)}`);
const fieldAt = (x, z) => { const c = Math.round((x - pv.x0) / pv.texel), r = Math.round((z - pv.z0) / pv.texel); return (pv.field[r * pv.w + c] / 255 - 0.5) * 2 * pv.band; };
{
  let paved = 0;
  for (let k = 0; k < pv.field.length; k++) if (pv.field[k] < 127.5) paved++;
  check("the field's paved area is the manifest's", Math.abs(paved * pv.texel * pv.texel / manifest.airport_surfaces.paved_area_m2 - 1) < 0.02, `${paved} m2 against ${manifest.airport_surfaces.paved_area_m2}`);
  let off = 0, n = 0, worstY = 0;
  for (let t = 0; t < pv.mesh.indices.length; t += 3) {
    let x = 0, z = 0;
    for (let q = 0; q < 3; q++) { const i = pv.mesh.indices[t + q]; x += pv.mesh.positions[3 * i] / 3; z += pv.mesh.positions[3 * i + 2] / 3; }
    n++; if (fieldAt(x, z) > 1.5) off++;
  }
  for (let i = 0; i < pv.mesh.vertexCount; i++) worstY = Math.max(worstY, Math.abs(pv.mesh.positions[3 * i + 1] - ground(pv.mesh.positions[3 * i], pv.mesh.positions[3 * i + 2])));
  check("the pavement mesh lies inside the field's pavement, on the ground", off / n < 0.002 && worstY < 0.01, `${off} of ${n} triangle centres more than 1.5 m outside`);
}
for (const r of A.markings.runways) {
  let cover = 0;
  for (let k = 0; k < r.paint.length; k++) cover += r.paint[k];
  console.log(`  runway ${r.id}: ${r.length.toFixed(1)} x ${r.width.toFixed(1)} m, bearing ${r.bearing.toFixed(2)}, paint ${r.w} x ${r.h} at ${r.metresPerTexelAlong} x ${r.metresPerTexelAcross} m, ${(cover / 255 * r.metresPerTexelAlong * r.metresPerTexelAcross).toFixed(0)} m2 white, W scale ${r.scale.toFixed(6)}, ${JSON.stringify(r.kinds)}`);
}
console.log(`  taxiway lines: ${JSON.stringify(A.markings.taxiways.reduce((m, l) => ((m[l.kind] = (m[l.kind] ?? 0) + 1), m), {}))}, ${A.markings.taxiways.reduce((s, l) => s + l.points.length / 3, 0)} points`);
const Lt = A.lights;
console.log(`  lights: ${Lt.count} ${JSON.stringify(Lt.byKind)}; PAPIs ${Lt.papi.map((p) => `${p.end} (${p.units.length} units ${p.side}, aims ${p.units.map((u) => u.aim.toFixed(2)).join("/")})`).join(", ")}`);
{
  // Runway 16: the threshold from NASR, from the paint (stripes start 20 ft past it; the designator "16"), and from the lights.
  const r = A.markings.runways.find((x) => x.id === "16/34"), e16 = r.ends.find((e) => e.id === "16");
  const nasr = toW(41.07555311, -73.71330558);
  check("runway 16 threshold in W is NASR's point", Math.hypot(e16.thresholdW[0] - nasr[0], e16.thresholdW[2] - nasr[2]) < 0.01, `W ${f1(e16.thresholdW)}; NAVD88 ${(e16.thresholdW[1] - tile.geoid(41.07555311, -73.71330558)).toFixed(2)} m (NASR 439 ft = 133.81, fine DEM 133.69)`);
  const toRunway = (x, z) => { const dx = x - r.originW[0], dz = z - r.originW[2]; return [(dx * r.axisW[0] + dz * r.axisW[2]) / r.scale, dx * r.rightW[0] + dz * r.rightW[2]]; };
  // Paint: first column along the runway with paint outside the edge stripes (|c| < W/2 - 2 m).
  let firstCol = -1;
  for (let col = 0; col < r.w && firstCol < 0; col++) for (let row = 0; row < r.h; row++) {
    const c = r.c0 + row * r.metresPerTexelAcross;
    if (Math.abs(c) < r.width / 2 - 2 && r.paint[row * r.w + col] > 127) { firstCol = col; break; }
  }
  const sPaint = r.s0 + firstCol * r.metresPerTexelAlong;
  check("threshold stripes start 20 ft past the runway 16 threshold", Math.abs(sPaint - 20 * 0.3048) < 0.5, `first paint at s = ${sPaint.toFixed(2)} m (6.10)`);
  // Edge stripes: paint at c = +-(W/2 - 0.46) all along.
  const rowOf = (c) => Math.round((c - r.c0) / r.metresPerTexelAcross), colOf = (s) => Math.round((s - r.s0) / r.metresPerTexelAlong);
  let clShare = 0;
  for (let col = colOf(500); col < colOf(1500); col++) clShare += r.paint[rowOf(0) * r.w + col] / 255 / (colOf(1500) - colOf(500));
  check("edge stripes, centreline and aiming point are where AC 150/5340-1M puts them", r.paint[rowOf(r.width / 2 - 0.46) * r.w + colOf(900)] === 255 && r.paint[rowOf(-r.width / 2 + 0.46) * r.w + colOf(900)] === 255 && r.paint[rowOf(r.width / 2 - 2) * r.w + colOf(900)] === 0 && Math.abs(clShare - 0.6) < 0.05 && r.paint[rowOf(14) * r.w + colOf(1030 * 0.3048)] === 255,
    `centreline painted over ${(clShare * 100).toFixed(0)} % of s = 500..1500 m (120 ft stripes, 80 ft gaps: 60 %); aiming point at 1,030 ft, c = 14 m: ${r.paint[rowOf(14) * r.w + colOf(1030 * 0.3048)]}`);
  // Lights: the green threshold lights seen from the approach (kinds 1 and 6 facing -axis), the nearest MALS bar, the RAIL, the PAPI.
  const lights = [];
  for (let i = 0; i < Lt.count; i++) { const v = Lt.lights.subarray(i * 8, i * 8 + 8), a = Lt.aim.subarray(i * 8, i * 8 + 8), [s, c] = toRunway(v[0], v[2]); lights.push({ i, s, c, kind: LIGHT_KINDS[v[7]], cd: v[6], rgb: [v[3], v[4], v[5]], y: v[1], face: a[0] * r.axisW[0] + a[2] * r.axisW[2], flash: a[6], x: v[0], z: v[2] }); }
  const near16 = lights.filter((l) => Math.abs(l.c) < 60 && l.s < 400 && l.s > -900 && Math.abs(toRunway(l.x, l.z)[1]) < 60);
  const green = near16.filter((l) => (l.kind === "threshold" || l.kind === "approach threshold") && l.face < 0 && l.rgb[1] > l.rgb[0] && Math.abs(l.s) < 10);
  const gs = green.reduce((s, l) => s + l.s, 0) / green.length, gc = green.reduce((s, l) => s + l.c, 0) / green.length;
  check("runway 16's green threshold bar is 5 ft before the threshold, centred", green.length >= 15 && Math.abs(gs + 5 * 0.3048) < 0.05 && Math.abs(gc) < 0.05, `${green.length} lights at s = ${gs.toFixed(2)} m, mean c = ${gc.toFixed(3)} m, ${green[0].cd} cd`);
  const mals = near16.filter((l) => l.kind === "approach"), rail = lights.filter((l) => l.kind === "RAIL");
  const bars = [...new Set(mals.map((l) => Math.round(-l.s / 0.3048)))].sort((a, b) => a - b);
  check("MALSR for runway 16: seven bars at 200 to 1,400 ft and five RAIL flashers at 1,600 to 2,400 ft, on the centreline", bars.join() === "200,400,600,800,1000,1200,1400" && mals.length === 45 && rail.length === 5 && rail.every((l) => Math.abs(l.c) < 0.01 && l.flash === 0.5) && Math.abs(Math.min(...rail.map((l) => l.s)) + 2400 * 0.3048) < 0.05,
    `${mals.length} steady, bars at ${bars.join("/")} ft, RAIL at ${rail.map((l) => Math.round(-l.s / 0.3048)).sort((a, b) => a - b).join("/")} ft`);
  const edge = lights.filter((l) => l.kind === "edge" && Math.abs(Math.abs(l.c) - (r.width / 2 + 3.048)) < 0.02 && l.s > 0 && l.s < r.length);
  check("runway 16/34 edge lights stand 10 ft outside the paint's runway edge", edge.length >= 60, `${edge.length} entries at |c| = ${(r.width / 2 + 3.048).toFixed(2)} m`);
  const worstY = Math.max(...lights.filter((l) => l.kind !== "PAPI" && l.kind !== "beacon").map((l) => Math.abs(l.y - ground(l.x, l.z) - (l.kind === "centreline" || l.kind === "touchdown zone" ? 0.05 : 0.35))));
  check("lights sit 0.35 m (elevated) or 0.05 m (in-pavement) above the ground", worstY < 0.01, `worst ${worstY.toFixed(4)} m`);
  const p16 = Lt.papi.find((p) => p.end === "16"), u = p16.units.map((q) => toRunway(q.pos[0], q.pos[2]));
  // AC 150/5340-30J: on the left, inboard unit 50 ft from the edge, 25 ft apart, about TCH / tan(aim) beyond the threshold.
  check("runway 16 PAPI: four units left of the runway, 414 m past the threshold (TCH 55 ft / (tan 2.83 deg - the runway's 0.9 % fall), as web/aids.js), facing the approach", p16.units.length === 4 && u.every(([s, c], i) => Math.abs(c + (r.width / 2 + (50 + 25 * i) * 0.3048)) < 0.02 && Math.abs(s - 0.38 - 414) < 3) && p16.units.every((q) => q.out[0] * r.axisW[0] + q.out[2] * r.axisW[2] < -0.999),
    `s = ${u[0][0].toFixed(1)} m, c = ${u.map((q) => q[1].toFixed(1)).join("/")} m, lens ${(p16.units[0].pos[1] - p16.units[0].base[1]).toFixed(2)} m up`);
  const seen = (angle) => p16.units.map((q) => (angle > q.aim + 0.025 ? "W" : angle < q.aim - 0.025 ? "R" : "~")).join("");
  check("PAPI rule: on a 3.0 degree path two white two red; 3.6 all white; 2.4 all red", seen(3.0) === "RRWW" && seen(3.6) === "WWWW" && seen(2.4) === "RRRR", `inboard first: ${seen(2.4)} ${seen(2.8)} ${seen(3.0)} ${seen(3.2)} ${seen(3.6)}`);
  console.log(`  beacon: ${Lt.beacon.map((b) => `W ${f1(b.pos)} lens ${b.lens}`).join("; ")}; wind indicators ${A.windIndicators.length}`);
}

// ---- Roads
const Rd = data.roads;
console.log(`\nroads: ${Rd.count} polylines, ${Rd.km.toFixed(0)} km, ${Rd.lines.reduce((s, l) => s + l.points.length / 3, 0)} points; ${JSON.stringify(Rd.lines.reduce((m, l) => ((m[l.class] = (m[l.class] ?? 0) + 1), m), {}))}`);
check("road length matches the manifest", Math.abs(Rd.km - (manifest.roads.length_km.S1100 + manifest.roads.length_km.S1200)) / Rd.km < 0.01, `${Rd.km.toFixed(1)} km against ${(manifest.roads.length_km.S1100 + manifest.roads.length_km.S1200).toFixed(1)}`);

console.log(failed ? `\n${failed} check(s) FAILED` : "\nall checks passed");
process.exit(failed ? 1 : 0);
