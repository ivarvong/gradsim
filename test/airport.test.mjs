// The airport as surfaces (web/airport.js) against the FAA data it is built from and the physics surface.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { localFrame, parseTile, runwayEnd } from "../web/world.js";
import { parseRunway, runwayMarkings } from "../web/aids.js";
import { parseAirport, sceneXZ, pavementField, wheelFieldGrid, runwayPaint, taxiwayLines, inside, signedDistance, unionDistance, fieldGrid, PAVEMENT_FIELD, WHEEL_GRID_MAX, WHEEL_REACH } from "../web/airport.js";

const dir = new URL("../web/world/", import.meta.url);
const world = JSON.parse(readFileSync(new URL("world.json", dir), "utf8"));
const bytes = readFileSync(new URL(readdirSync(dir).find((f) => f.endsWith(".simtile.bin")), dir));
const tile = parseTile(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
const product = JSON.parse(readFileSync(new URL(world.airport_surfaces.file, dir), "utf8"));
const model = parseAirport(product);
const { end } = runwayEnd(world, "HPN", "16");
const frame = localFrame(end.lat, end.lon, tile.ground(end.lat, end.lon).height);
const outline = model.outline.map((poly) => poly.map((r) => r.map((ll) => sceneXZ(frame, ll))));

test("a signed distance field of a square: negative inside, the distance to the nearest edge", () => {
  const sq = [[[0, 0], [10, 0], [10, 10], [0, 10]]];
  const grid = fieldGrid(sq, 1, 3), d = signedDistance(sq, grid, 3);
  const at = (x, z) => d[Math.round((z - grid.z0) / grid.texel) * grid.w + Math.round((x - grid.x0) / grid.texel)];
  assert.equal(at(5, 5), -3);                 // clamped to the band
  assert.ok(Math.abs(at(1, 5) + 1) < 1e-6 && Math.abs(at(12, 5) - 2) < 1e-6 && Math.abs(at(10, 10)) < 1e-6);
  assert.ok(Math.abs(at(12, 12) - Math.SQRT2 * 2) < 1e-6);
});

test("the paved outline holds both runways' FAA thresholds and the ramp, and not the grass between the runways", () => {
  const rings = outline.flat();
  // Each runway end, 2 m in from the end of the pavement.
  for (const r of world.airports[0].runways) for (const [k, e] of r.ends.entries()) {
    const o = r.ends[1 - k], f = 2 / Math.hypot(...sceneXZ(frame, [o.lat, o.lon]).map((v, i) => v - sceneXZ(frame, [e.lat, e.lon])[i]));
    const p = sceneXZ(frame, [e.lat + (o.lat - e.lat) * f, e.lon + (o.lon - e.lon) * f]);
    assert.ok(inside(rings, ...p), `runway end ${e.id} on pavement`);
  }
  // The infield north-east of the runways' crossing (grass in the photo; NASR's runway ends bound it).
  assert.ok(!inside(rings, ...sceneXZ(frame, [41.0693, -73.7097])), "infield grass is not pavement");
  const area = Math.abs(outline.flat().reduce((sum, r) => sum + r.reduce((a, p, k) => { const q = r[(k + 1) % r.length]; return a + (p[0] * q[1] - q[0] * p[1]) / 2; }, 0), 0));
  // Both runways alone are 152,000 m2 (NASR); taxiways and aprons add more than as much again.
  assert.ok(area > 400000 && area < 900000, `paved area ${area}`);
});

test("overlapping outlines are pavement where they overlap: the field is of their union", () => {
  const A = [[[0, 0], [10, 0], [10, 10], [0, 10]]], B = [[[8, 2], [20, 2], [20, 8], [8, 8]]];
  const grid = fieldGrid([...A, ...B], 1, 3), d = unionDistance([A, B], grid, 3);
  const at = (x, z) => d[Math.round((z - grid.z0) / grid.texel) * grid.w + Math.round((x - grid.x0) / grid.texel)];
  assert.ok(at(9, 5) < -0.9, `the overlap is paved (${at(9, 5)})`);            // even-odd over all rings made it a hole
  assert.ok(at(5, 5) < 0 && at(15, 5) < 0 && at(15, 10) > 0 && Math.abs(at(22, 5) - 2) < 1e-6);
});

test("the seam between two outlines that touch is as deep as the pavement around it, and the outer edge stays put", () => {
  const A = [[[0, 0], [10, 0], [10, 20], [0, 20]]], at = (g, d, x, z) => d[Math.round((z - g.z0) / g.texel) * g.w + Math.round((x - g.x0) / g.texel)];
  for (const gap of [0, 0.8]) {
    const B = [[[10 + gap, 0], [20, 0], [20, 20], [10 + gap, 20]]], g = fieldGrid([...A, ...B], 1, 9), d = unionDistance([A, B], g, 8);
    assert.ok(Math.abs(at(g, d, 10, 10) + 8) < 0.01, `mid seam, gap ${gap}: ${at(g, d, 10, 10)}`);
    assert.ok(Math.abs(at(g, d, 10, 3) + 3) < 0.05, `3 m from the end of the seam: ${at(g, d, 10, 3)}`);
    for (let z = 1; z < 20; z++) assert.ok(Math.abs(at(g, d, 1, z) + 1) < 1e-6, "1 m inside the outer edge");
  }
});

test("no seam between HPN's outlines is left as shallow as an edge: runway 16's start was cut by one", () => {
  const { grid: g, band, bytes } = pavementField(outline), D = (k) => (bytes[k] / 255 - 0.5) * 2 * band;
  let shallow = 0;
  for (let r = 4; r < g.h - 4; r++) for (let c = 4; c < g.w - 4; c++) {
    const v = D(r * g.w + c); if (!(v < 0 && v > -0.7)) continue;   // the depth the WebGPU pavement breaks up (airport-pavement.js s.edge)
    let ground = false;
    for (let b = -4; b <= 4 && !ground; b++) for (let a = -4; a <= 4; a++) if (D((r + b) * g.w + c + a) >= 0) { ground = true; break; }
    if (!ground) shallow++;
  }
  assert.equal(shallow, 0);
});

test("a joint between two abutting outlines is pavement; a strip of grass between two taxiways is not", () => {
  const A = [[[0, 0], [10, 0], [10, 20], [0, 20]]], near = [[[10.8, 0], [20, 0], [20, 20], [10.8, 20]]], far = [[[16, 0], [26, 0], [26, 20], [16, 20]]];
  for (const [B, paved] of [[near, true], [far, false]]) {
    const grid = fieldGrid([...A, ...B], 1, 3), d = unionDistance([A, B], grid, 3);
    const at = (x, z) => d[Math.round((z - grid.z0) / grid.texel) * grid.w + Math.round((x - grid.x0) / grid.texel)];
    for (let z = 2; z <= 18; z++) assert.equal(at(B === near ? 10 : 13, z) < 0, paved, `gap at z ${z}: ${at(B === near ? 10 : 13, z)}`);
    assert.ok(at(-2, 10) > 0 && at(5, 22) > 0, "the outer edge is not moved");
  }
});

test("each runway is paved from edge to edge along its whole length (no holes where outlines overlap)", () => {
  const f = pavementField(outline);
  const sd = (x, z) => (f.bytes[Math.round((z - f.grid.z0) / f.grid.texel) * f.grid.w + Math.round((x - f.grid.x0) / f.grid.texel)] - 127.5) / 127.5 * f.band;
  for (const rw of world.airports[0].runways) {
    const [a, b] = rw.ends.map((e) => sceneXZ(frame, [e.lat, e.lon]));
    const L = Math.hypot(b[0] - a[0], b[1] - a[1]), u = [(b[0] - a[0]) / L, (b[1] - a[1]) / L], n = [-u[1], u[0]], half = rw.width_ft * 0.3048 / 2;
    let holes = 0, worst = null;
    for (let s = 5; s < L - 5; s += 1) for (const c of [-(half - 3), -half / 2, 0, half / 2, half - 3]) {
      const x = a[0] + u[0] * s + n[0] * c, z = a[1] + u[1] * s + n[1] * c;
      if (sd(x, z) > 0) { holes++; worst ??= [Math.round(s), c]; }
    }
    assert.equal(holes, 0, `runway ${rw.id}: ${holes} unpaved samples, first at ${worst}`);
  }
});

test("the pavement field says paved at the runway's centre and grass 30 m outside its edge", () => {
  const f = pavementField(outline);
  const at = (x, z) => f.bytes[Math.round((z - f.grid.z0) / f.grid.texel) * f.grid.w + Math.round((x - f.grid.x0) / f.grid.texel)];
  const rw = world.airports[0].runways.find((r) => r.id === "16/34");
  const [a, b] = rw.ends.map((e) => sceneXZ(frame, [e.lat, e.lon]));
  const mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], u = [(b[0] - a[0]), (b[1] - a[1])], L = Math.hypot(...u), n = [-u[1] / L, u[0] / L];
  assert.equal(at(...mid), 0);
  assert.equal(at(mid[0] - n[0] * 35, mid[1] - n[1] * 35), 255);
  // The edge (22.86 m from the centreline) within a texel and a half.
  let edge = null;
  for (let t = 15; t < 35; t += 0.25) if (at(mid[0] - n[0] * t, mid[1] - n[1] * t) >= 128) { edge = t; break; }
  assert.ok(edge !== null && Math.abs(edge - 22.86) < 1.5, `edge at ${edge}`);
});

test("runway paint: coverage 1 inside a threshold stripe, 0 between, and the distance field's edge where AC 150/5340-1M puts it", () => {
  const raw = world.airports[0].runways.find((r) => r.id === "16/34"), rw = parseRunway(raw);
  const p = runwayPaint(runwayMarkings(rw), rw.length, rw.width);
  const at = (s, c, ch) => p.bytes[2 * (Math.round((c - p.c0) / p.dc) * p.w + Math.round((s - p.s0) / p.ds)) + ch];
  // Runway 16's threshold stripes: 20 to 170 ft from the threshold, the innermost pair 5.75 to 11.5 ft from the centreline.
  assert.equal(at(30, 8.75 * 0.3048 * 1, 1), 255);
  assert.equal(at(30, 2.5 * 0.3048 * 0 + 1.0, 1), 0);
  assert.ok(at(30, 8.75 * 0.3048, 0) < 128 && at(30, 1.0, 0) > 128);
});

test("taxiway lines: one centreline per derived line, and four lines per runway holding position", () => {
  const lines = taxiwayLines(model, frame);
  assert.equal(lines.filter((l) => l.kind === "centreline").length, model.centrelines.length);
  assert.equal(lines.filter((l) => l.kind === "hold").length, 4 * model.holds.length);
  assert.ok(model.holds.length >= 10, `${model.holds.length} holding positions`);
  // Holding positions are 25 to 100 m from their runway's centreline (AC 150/5300-13B: 250 ft for C and D).
  for (const h of model.holds) assert.ok(h.fromCentreline > 25 && h.fromCentreline < 100, JSON.stringify(h));
});

test("a pavement field fits in the texture limit: two outlines 30 km apart do not allocate the ground between them", () => {
  const west = [[[0, 0], [80, 0], [80, 30], [0, 30]]];
  const east = [[[30000, 0], [30080, 0], [30080, 30], [30000, 30]]];
  const a = pavementField([west]), b = pavementField([east]);
  assert.equal(a.grid.texel, 1);
  assert.equal(b.grid.texel, 1);
  assert.ok(a.bytes.length < 200 * 200 && b.bytes.length < 200 * 200, `${a.bytes.length} ${b.bytes.length}`);
  const capped = pavementField([west, east], PAVEMENT_FIELD, 128);
  assert.ok(capped.grid.texel > 1, capped.grid.texel);
  assert.ok(capped.grid.w <= 128 && capped.grid.h <= 128, `${capped.grid.w}x${capped.grid.h}`);
  assert.ok(capped.bytes.length <= 128 * 128);
});

test("a wheel distance grid stays inside its float cap when one outline spans the city", () => {
  const city = [[[0, 0], [40000, 0], [40000, 40000], [0, 40000]]];
  const open = fieldGrid(city, 5, WHEEL_REACH + 40);
  assert.ok(open.w * open.h > WHEEL_GRID_MAX, `${open.w}x${open.h}`);
  const fit = wheelFieldGrid(city);
  assert.ok(fit.w * fit.h <= WHEEL_GRID_MAX, `${fit.w}x${fit.h} at ${fit.texel} m`);
  assert.ok(fit.texel > 5);
});

