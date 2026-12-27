// The city's meshes (web/lab/hero/world/city.js) on a small made-up cell: every solid is closed, its walls face outwards and its roof up, a coarser level is
// a prefix of the same arrays, the records reach the building they belong to, and the building round an eye is found.
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseSkyline, prefixFor, LEVELS } from "../web/skyline.js";
import { cityMesh, cityMesher, buildingRound, inZone, localHour, cityExposure, shareOut, SHADOW_SLICES, FILM, NIGHT_EXPOSURE, CITY_GLOW, SCATTER } from "../web/lab/hero/world/city.js";
import { CITY_WGSL, WALL_INDICES, WALL_BYTES, VERTEX_BYTES, BUILDING_WORDS, PARAPET, PART } from "../web/lab/hero/world/city-wgsl.js";

const Q = 0.05, S = 0.1, OFF = -100;
/** A SIMSKY2 file of one cell. parts: { kind, flags, building, base, top (m), pts [[e, n] m], n2, tops }, tallest first. */
function file(parts, buildings) {
  const head = { kind: "skyline", ring: 0, format: 2, q: Q, height: { offset: OFF, step: S }, cells: [{ lat: 40.71, lon: -74.01, first: 0, parts: parts.length, top: 200 }], parts: parts.length, buildings };
  let text = JSON.stringify(head); text += " ".repeat((4 - (12 + text.length) % 4) % 4);
  const bytes = [...new TextEncoder().encode("SIMSKY2\0"), 0, 0, 0, 0, ...new TextEncoder().encode(text)];
  new DataView(new Uint8Array(4).buffer); bytes[8] = text.length & 255; bytes[9] = text.length >> 8;
  for (let b = 0; b < buildings; b++) for (let k = 0; k < 24; k++) bytes.push(k === 23 ? b + 1 : 10 * k);
  const u16 = (v) => bytes.push(v & 255, v >> 8 & 255), ring = (r) => r.forEach((p) => p.forEach((v) => u16(Math.round(v / Q) & 0xffff)));
  for (const p of parts) { bytes.push(p.kind, p.pts.length, p.flags ?? 0, 0, p.building, 0, 0, 0); u16(Math.round((p.base - OFF) / S)); u16(Math.round((p.top - OFF) / S)); ring(p.pts); if (p.n2) ring(p.n2); if (p.tops) p.tops.forEach((t) => u16(Math.round((t - OFF) / S))); }
  return parseSkyline(new Uint8Array(bytes).buffer);
}
const box = (e, n, w, d) => [[e, n], [e + w, n], [e + w, n + d], [e, n + d]];
const round = (e, n, r, k) => Array.from({ length: k }, (_, i) => [e + r * Math.cos(2 * Math.PI * i / k), n + r * Math.sin(2 * Math.PI * i / k)]);
const L = [[100, 100], [160, 100], [160, 120], [120, 120], [120, 150], [100, 150]];                    // a corner block: not convex
const PARTS = [
  { kind: 0, building: 0, base: 0, top: 200, pts: box(300, 300, 40, 30) },
  { kind: 4, building: 1, base: 0, top: 90, pts: box(500, 500, 40, 40), n2: box(510, 510, 20, 20) },
  { kind: 0, building: 2, base: 0, top: 50, pts: L },
  { kind: 0, building: 3, base: 0, top: 20, flags: 16, pts: box(700, 100, 10, 20), tops: [14, 14, 20, 20] },
  { kind: 0, building: 4, base: 0, top: 13, pts: round(800, 800, 30, 24).reverse() },                 // a drum, given clockwise
  { kind: 5, building: 2, base: 49.5, top: 55.5, pts: round(110, 110, 2.2, 8) },                      // a tank on the corner block
];
const sky = file(PARTS, 5), cell = sky.cells[0], mesh = cityMesh(sky, cell, cell.parts);
const wallsOf = (m) => Array.from({ length: m.walls.byteLength / WALL_BYTES }, (_, k) => { const v = new DataView(m.walls.buffer, m.walls.byteOffset + k * WALL_BYTES, WALL_BYTES), i = (o) => v.getInt16(o, true) * Q, h = (o) => v.getUint16(o, true) * S + OFF; return { a: [i(0), i(2)], b: [i(4), i(6)], base: h(8), top: [h(10), h(12)], id: v.getUint16(14, true), s: v.getUint16(16, true) * Q, run: v.getUint16(18, true) * Q, kind: v.getUint8(20) }; });
const vertexOf = (m, k) => { const v = new DataView(m.vertices.buffer, m.vertices.byteOffset + k * VERTEX_BYTES, VERTEX_BYTES); return { p: [v.getInt16(0, true) * Q, v.getInt16(2, true) * Q, v.getUint16(4, true) * S + OFF], id: v.getUint16(6, true), n: [v.getInt8(8) / 127, -v.getInt8(10) / 127, v.getInt8(9) / 127], kind: v.getUint16(16, true) & 255 }; };
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]], sub = (a, b) => a.map((v, i) => v - b[i]);
/** Twice the vector area of a building's triangles and walls: a solid open only at its foot sums to (0, 0, its footprint). */
function vectorArea(m, id) {
  const sum = [0, 0, 0], tri = (p, q, r) => cross(sub(q, p), sub(r, p)).forEach((v, i) => { sum[i] += v; });
  for (const w of wallsOf(m)) if (w.id === id) { const a = [...w.a, w.base], b = [...w.b, w.base], c = [...w.b, w.top[1]], d = [...w.a, w.top[0]]; tri(a, b, c); tri(a, c, d); }
  for (let k = 0; k < m.indices.length; k += 3) { const t = [0, 1, 2].map((i) => vertexOf(m, m.indices[k + i])); if (t[0].id === id) tri(...t.map((v) => v.p)); }
  return sum;
}
const footprint = (r) => r.reduce((s, p, i) => { const q = r[(i + 1) % r.length]; return s + p[0] * q[1] - q[0] * p[1]; }, 0);

test("every solid is closed: its walls and roof sum to its footprint, whatever its outline, order or slope", () => {
  assert.deepEqual(mesh.ids, [0, 1, 2, 3, 4]);
  for (const [id, part] of [[0, PARTS[0]], [1, PARTS[1]], [3, PARTS[3]], [4, PARTS[4]]]) {
    const v = vectorArea(mesh, id), a = Math.abs(footprint(part.pts));
    assert.ok(Math.hypot(v[0], v[1]) < 0.01 * a && Math.abs(v[2] - a) < 0.01 * a, `building ${id}: ${v} of ${a}`);
  }
  // The corner block with its tank: the tank is closed too, so it adds its own foot once more.
  const v = vectorArea(mesh, 2); assert.ok(v[2] > footprint(L) && v[2] < footprint(L) * 1.02 && Math.hypot(v[0], v[1]) < 2, String(v));
});

test("normals: every triangle faces the way its vertices say", () => {
  for (let k = 0; k < mesh.indices.length; k += 3) {
    const t = [0, 1, 2].map((i) => vertexOf(mesh, mesh.indices[k + i])), c = cross(sub(t[1].p, t[0].p), sub(t[2].p, t[0].p)), l = Math.hypot(...c);
    if (l > 1e-6) for (const v of t) assert.ok((c[0] * v.n[0] + c[1] * v.n[1] + c[2] * v.n[2]) / l > 0.8, `triangle ${k / 3}`);
  }
});

test("a wall is an edge: counts, bytes, and faces that run on where the outline hardly turns", () => {
  const w = wallsOf(mesh);
  assert.equal(w.length, 4 + 6 + 4 + 24);                                       // the loft and the tank stand in the mesh
  assert.equal(mesh.buildings.length, 5 * BUILDING_WORDS);
  assert.ok(w.filter((x) => x.id === 4).every((x) => Math.abs(x.run - 2 * 30 * 24 * Math.sin(Math.PI / 24)) < 0.3), "a drum is one face all round");
  assert.deepEqual(w.filter((x) => x.id === 0).map((x) => Math.round(x.run)), [40, 30, 40, 30]);
  // The roof lies under its parapet; a record keeps the file's bytes and the building's own heights.
  const roof = []; for (let k = 0; k < mesh.vertices.byteLength / VERTEX_BYTES; k++) { const v = vertexOf(mesh, k); if (v.id === 0) roof.push(v.p[2]); }
  assert.ok(roof.every((y) => Math.abs(y - (200 - PARAPET.h)) < 0.11));
  const f = new Float32Array(mesh.buildings.buffer), b = new Uint8Array(mesh.buildings.buffer);
  assert.ok(Math.abs(f[6]) < 0.06 && Math.abs(f[7] - 200) < 0.06); assert.equal(b[23], 1); assert.equal(b[2 * BUILDING_WORDS * 4 + 23], 3);
});

test("a small round thing on a roof is a tank with a cone", () => {
  let top = 0; for (let k = 0; k < mesh.vertices.byteLength / VERTEX_BYTES; k++) { const v = vertexOf(mesh, k); if (v.kind === PART.tank) top = Math.max(top, v.p[2]); }
  assert.ok(Math.abs(top - 55.5) < 0.11);
});

test("level of detail: a coarser level is a prefix of the finer mesh", () => {
  LEVELS.forEach((h, level) => {
    const count = prefixFor(sky, cell, level), own = cityMesh(sky, cell, count), n = mesh.levels[level];
    assert.equal(n.parts, count); assert.equal(n.walls * WALL_BYTES, own.walls.byteLength); assert.equal(n.indices, own.indices.length);
    assert.deepEqual(mesh.walls.slice(0, own.walls.byteLength), own.walls.slice()); assert.deepEqual(mesh.indices.slice(0, n.indices), own.indices.slice());
  });
});

test("a mesh made in slices is the mesh made at once", () => {
  const many = Array.from({ length: 400 }, (_, k) => ({ kind: 0, building: k % 200, base: 0, top: 60 - k * 0.1, pts: box(4 * (k % 100), 20 * Math.floor(k / 100), 3, 12) })), s = file(many, 200), m = cityMesher(s, s.cells[0], 400);
  let steps = 1; while (!m.step(() => true)) steps++;
  assert.ok(steps > 3); assert.deepEqual(m.result().walls.slice(), cityMesh(s, s.cells[0], 400).walls.slice());
});

test("the building an eye stands in", () => {
  assert.equal(buildingRound(sky, cell, 320, 315, 120).found, 0);
  assert.equal(buildingRound(sky, cell, 320, 315, 260).found, -1);           // over its roof
  assert.equal(buildingRound(sky, cell, 140, 140, 20).found, -1);            // in the corner block's yard
  assert.equal(buildingRound(sky, cell, 110, 110, 20).found, 2);
  assert.equal(buildingRound(sky, cell, 150, 110, 52).found, 2);             // on the block's roof, its tank above the eye
  assert.equal(buildingRound(sky, cell, 150, 110, 57).found, -1);            // over all of it
  assert.equal(buildingRound(sky, cell, 350, 315, 150).found, 0);            // 10 m off the tower's wall, 150 m up
  assert.equal(buildingRound(sky, cell, 350, 315, 50).found, -1); assert.equal(buildingRound(sky, cell, 370, 315, 150).found, -1);
});

test("New York's clock", () => {
  assert.equal(localHour(new Date("2026-06-23T02:15:00Z")), 22.25);          // summer time
  assert.equal(localHour(new Date("2026-01-08T00:00:00Z")), 19);
  assert.equal(localHour(new Date("2026-03-08T06:30:00Z")), 1.5); assert.equal(localHour(new Date("2026-03-08T07:30:00Z")), 3.5);
});

test("the lidar's plain decks and towers are left out where a bridge is drawn by hand, and nothing else is", () => {
  const zone = [[-100, -10], [100, -10], [100, 10], [-100, 10]];
  assert.ok(inZone(zone, 0, 0) && inZone(zone, 0, 20, 14) && !inZone(zone, 0, 20) && !inZone(zone, 0, 30, 14) && !inZone(zone, 120, 0, 14));
  const s = file([{ kind: 3, building: 0, base: 0, top: 80, pts: box(490, 512, 20, 8) }, { kind: 0, building: 1, base: 0, top: 30, pts: box(490, 495, 20, 8) }, { kind: 2, building: 0, base: 20, top: 22, pts: box(480, 495, 60, 10) }, { kind: 2, building: 0, base: 10, top: 12, pts: box(480, 700, 60, 10) }], 2);
  const m = cityMesh(s, s.cells[0], 4, (e, n) => inZone(zone, e - 500, n - 500, 14));
  assert.deepEqual(wallsOf(m).map((w) => w.kind), [0, 0, 0, 0, 2, 2, 2, 2]);
  assert.equal(wallsOf(cityMesh(s, s.cells[0], 4)).length, 16);
});

test("the city's exposure is the city's own: whole over it, gone at Westchester's airport 13 km off, and no step between", () => {
  assert.deepEqual(cityExposure(13000, 40, 0.02), { air: 0, scatter: 0, ev: 0, contrast: 1, colour: 1, warm: 0, green: 0, glowWarm: 1, maxExposure: Infinity, glowLux: 0.02 });
  assert.deepEqual(cityExposure(1, -20, 0.02), { air: 1, scatter: SCATTER, ev: FILM[0][1], contrast: FILM[0][2], colour: FILM[0][3], warm: FILM[0][4], green: FILM[0][5], glowWarm: 0, maxExposure: NIGHT_EXPOSURE, glowLux: CITY_GLOW });
  assert.equal(cityExposure(1, 90, 0.02).ev, FILM.at(-1)[1]);
  const deck = cityExposure(1, 40, 0.02, 1), clear = cityExposure(1, 40, 0.02); assert.ok(deck.contrast < clear.contrast && deck.warm > clear.warm); assert.deepEqual(cityExposure(13000, 40, 0.02, 1), cityExposure(13000, 40, 0.02), "a cloud deck changes the film over the city only");
  for (let d = 0, last = cityExposure(0, 40, 0.02); d < 12000; d += 100) { const e = cityExposure(d, 40, 0.02); assert.ok(e.ev <= last.ev + 1e-9 && last.ev - e.ev < 0.03 && e.maxExposure >= last.maxExposure); last = e; }
});

test("shadows: the slices of a cascade hold every caster once, and none much more than its share", () => {
  const cells = Array.from({ length: 41 }, (_, k) => ({ k, w: 1 + (k * 7919) % 97 })), slices = shareOut(cells, SHADOW_SLICES, (c) => c.w);
  assert.equal(slices.length, SHADOW_SLICES);
  assert.deepEqual(slices.flat().map((c) => c.k).sort((a, b) => a - b), cells.map((c) => c.k));
  const load = slices.map((s) => s.reduce((t, c) => t + c.w, 0)), whole = load.reduce((a, b) => a + b);
  assert.ok(Math.max(...load) < 1.1 * whole / SHADOW_SLICES, String(load));
  assert.deepEqual(shareOut([], 3, () => 1), [[], [], []]);
  assert.deepEqual(shareOut([cells[0]], 3, () => 0).flat(), [cells[0]]);
});

test("a wall's indices name the same corners as its six vertices, with two of them shared", () => {
  const table = (name) => CITY_WGSL.match(new RegExp(`var ${name} = array<f32, 6>\\(([^)]*)\\)`))[1].split(",").map(Number), x = table("CX"), y = table("CY");
  assert.equal(WALL_INDICES.length, 18);
  WALL_INDICES.forEach((v, k) => { const quad = Math.floor(k / 6); assert.equal(Math.floor(v / 6), quad); assert.deepEqual([x[v % 6], y[v % 6]], [x[k % 6], y[k % 6]], `index ${k}`); });
  assert.equal(new Set(WALL_INDICES).size, 12);
});
