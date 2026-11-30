// The New York region's city (bake/skyline.py, web/skyline.js) and far field (bake/horizon.py): decoded exactly, the
// level of detail draws a tallest-first prefix, meshes are closed prisms in the scene frame, the observer's own tower is
// not drawn, and the landmarks stand where their published coordinates and heights put them.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseSkyline, readPart, partHeight, levelFor, prefixFor, cellMesh, LEVELS, VERTEX_FLOATS } from "../web/skyline.js";
import { localFrame, parseTile } from "../web/world.js";
import { parseGrid } from "../web/surroundings.js";
import { parseHeights } from "../web/gfx/cityshadow.js";
import { LANDMARKS, landmarkFrom } from "../web/landmarks.js";

const dir = new URL("../web/world/nyc/", import.meta.url);
const world = JSON.parse(readFileSync(new URL("world.json", dir), "utf8"));
const buf = (name) => { const b = readFileSync(new URL(name, dir)); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); };
const rings = world.skyline.files.map((f) => parseSkyline(buf(f.file)));
const WTC = { lat: 40.7130, lon: -74.0132, h: 320 };

test("the skyline rings decode exactly and hold what the manifest says", () => {
  world.skyline.files.forEach((f, k) => assert.equal(rings[k].header.parts, f.parts));
  const total = rings.reduce((n, r) => n + r.header.parts, 0);
  assert.ok(total > 400000, `${total} parts`);
  // Tallest first within every cell (the level of detail draws a prefix).
  for (const sky of rings) for (const cell of sky.cells.slice(0, 200)) {
    for (let k = 1; k < cell.parts; k++) assert.ok(partHeight(sky, cell, k) <= partHeight(sky, cell, k - 1) + 1e-9);
  }
});

test("level of detail: a prefix of every part at least the level's height", () => {
  const sky = rings[1], cell = sky.cells.reduce((a, b) => (b.parts > a.parts ? b : a));
  for (let level = 0; level < LEVELS.length; level++) {
    const n = prefixFor(sky, cell, level);
    if (n > 0) assert.ok(partHeight(sky, cell, n - 1) >= LEVELS[level]);
    if (n < cell.parts) assert.ok(partHeight(sky, cell, n) < LEVELS[level]);
  }
  // At 5 km, 1 pixel = 0.035 m/m at a 2 degree telephoto on a 1000-pixel screen: everything; at 90 degrees, 12 m and up.
  assert.equal(levelFor(5000, 2 * Math.PI / 180 / 1000, 1), 0);
  assert.equal(LEVELS[levelFor(5000, 90 * Math.PI / 180 / 1000, 1.5)], 6);
});

test("a cell's mesh: two vertices per outline point, walls and roof, in the scene frame; the eye's tower is hidden", () => {
  const frame = localFrame(WTC.lat, WTC.lon, 0);
  const sky = rings[0];
  const cell = sky.cells.find((c) => Math.abs(c.lat - WTC.lat) < 0.01 && Math.abs(c.lon - WTC.lon) < 0.013 && c.parts > 0 && c.top > 300) ?? sky.cells[0];
  const all = cellMesh(sky, cell, cell.parts, frame), hidden = cellMesh(sky, cell, cell.parts, frame, WTC);
  assert.equal(all.vertices.length % VERTEX_FLOATS, 0);
  const nv = all.vertices.length / VERTEX_FLOATS;
  for (const i of all.indices) assert.ok(i < nv);
  assert.ok(hidden.hidden >= 1, "One World Trade Center (the eye's own building) is left out");
  // The tallest part in the cell holding the eye is One WTC: 417 m roof (541 m to the spire's tip), ground about 2 m
  // NAVD88, geoid -32.8: its top about 385 m above the ellipsoid (the lidar of 2013-14 saw the roof and some of the mast).
  const p = readPart(sky, cell, 0);
  assert.ok(p.top > 370, `tallest part's top ${p.top.toFixed(1)} m above the ellipsoid`);
});

test("landmarks stand where their published coordinates and heights put them (bearing and elevation from the eye)", () => {
  const frame = localFrame(WTC.lat, WTC.lon, 0);
  const rows = [], checks = [];
  for (const L of LANDMARKS) {
    const got = landmarkFrom(rings, L, WTC, frame);
    assert.ok(got, `${L.name}: nothing drawn near it`);
    rows.push(`${L.name}: ${(got.distance / 1000).toFixed(2)} km, bearing ${got.bearing.toFixed(3)} (published ${got.wantBearing.toFixed(3)}), roof at ${got.elevation.toFixed(3)} deg (published ${got.wantElevation.toFixed(3)}); roof ${got.top.toFixed(0)} m vs ${L.top} m` +
      (got.tip !== null ? `; spire ${got.tip.toFixed(0)} m vs ${got.wantTip ?? "-"} m, at ${got.tipElevation.toFixed(3)} deg (published ${got.wantTipElevation?.toFixed(3) ?? "-"})` : "") + (L.kind === "bridge" ? `; ${got.towers} tower parts, ${got.decks} deck blocks within ${L.radius} m` : ""));
    checks.push([L, got]);
  }
  console.log("# " + rows.join("\n# "));
  for (const [L, got] of checks) {
    assert.ok(Math.abs(got.bearing - got.wantBearing) < L.bearingTol, L.name + " bearing");
    // Where a mast was found (its few lidar returns), its top against the published tip; otherwise the roof.
    if (L.kind === "bridge" && !got.towers) continue;          // deck only: placed, no tower height to compare
    if (got.tip !== null && got.wantTip) assert.ok(Math.abs(got.tipElevation - got.wantTipElevation) < L.elevationTol, L.name + " tip");
    else assert.ok(Math.abs(got.elevation - got.wantElevation) < L.elevationTol, L.name + " roof");
  }
});

test("the far field: the 15-second tile reaches 100 km out, water at sea level on the Sound", async () => {
  const t = parseTile(buf(world.horizon.file)), c = await parseGrid(buf(world.horizon_cover.file));
  assert.equal(t.rows, world.horizon.rows); assert.equal(c.cols, world.horizon.cols);
  // Mid-Sound off Stamford (41.0, -73.5): NLCD open water or no data (open sea), at the geoid.
  const i = Math.round((41.0 - c.south) / c.step), j = Math.round((-73.5 - c.west) / c.step);
  assert.ok([0, 11].includes(c.values[i * c.cols + j]));
  const g = t.ground(41.0, -73.5);
  assert.ok(Math.abs(g.height - g.geoid) < 1.5, `sea at ${g.height - g.geoid} m`);
});

test("the city's surface for shadows: on the tile's half-posting grid, tallest over One WTC", async () => {
  const h = await parseHeights(buf(world.cityheight.file));
  assert.equal(h.rows, world.cityheight.rows);
  const i = Math.round((WTC.lat - h.south) / h.step), j = Math.round((WTC.lon - h.west) / h.step);
  let best = 0;
  for (let a = -2; a <= 2; a++) for (let b = -2; b <= 2; b++) best = Math.max(best, h.heights[(i + a) * h.cols + j + b]);
  assert.ok(best > 380, `the surface over One WTC reaches ${best} m`);
});
