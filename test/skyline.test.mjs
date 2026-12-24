// The New York region's city (bake/skyline.py, web/skyline.js) and far field (bake/horizon.py): decoded exactly, the
// level of detail draws a tallest-first prefix, meshes are closed prisms in the scene frame, the observer's own tower is
// not drawn, and the landmarks stand where their published coordinates and heights put them.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseSkyline, readPart, partHeight, levelFor, prefixFor, LEVELS } from "../web/skyline.js";
import { localFrame } from "../web/world.js";
import { makeFrame } from "../web/lab/hero/data/frame.js";
import { cityMesh, placeOf } from "../web/lab/hero/world/city.js";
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

test("a cell's mesh: closed prisms where the outlines stand in W; the eye's own tower and its mast are left out", () => {
  const airport = world.airports[0], frame = makeFrame(airport.lat, airport.lon), [x, , z] = frame.toW(WTC.lat, WTC.lon);
  const sky = rings[0], cell = sky.cells.find((c) => Math.abs(c.lat - WTC.lat) < 0.01 && Math.abs(c.lon - WTC.lon) < 0.013 && c.top > 300);
  const all = cityMesh(sky, cell, cell.parts, frame), out = cityMesh(sky, cell, cell.parts, frame, [x, z]);
  assert.equal(all.vertices.length % 14, 0);
  const n = all.vertices.length / 14;
  for (const i of all.indices) assert.ok(i < n);
  assert.ok(out.hidden >= 2, "One World Trade Center and its mast");
  // Nothing of the tower is left within 12 m of the eye above it, and with it the tower is there.
  const near = (m) => { let k = 0; for (let v = 0; v < m.vertices.length; v += 14) if (Math.hypot(m.vertices[v] - x, m.vertices[v + 2] - z) < 12 && m.vertices[v + 1] > 100) k++; return k; };
  assert.ok(near(all) > 0); assert.equal(near(out), 0);
  // The tallest part: 417 m to the roof and 541 m to the tip, on ground about 2 m NAVD88, 32.8 m under the ellipsoid.
  assert.ok(readPart(sky, cell, 0).top > 370);
  // A part's outline in W is its place on the Earth, to the 2 m its points are kept to.
  const p = readPart(sky, cell, 0), at = placeOf(cell, frame), east = p.pts.reduce((s, q) => s + q[0], 0) / p.pts.length, north = p.pts.reduce((s, q) => s + q[1], 0) / p.pts.length;
  assert.ok(Math.hypot(at.x + east * at.sx - x, at.z - north * at.sz - z) < 12, "the mast stands over the tower");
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
