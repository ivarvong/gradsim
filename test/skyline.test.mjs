// The New York region's city (bake/city.py, web/skyline.js): decoded exactly, the level of detail draws a tallest-first prefix, every part of a
// building belongs to a record, nothing floats, the observer's own tower is not drawn, and the landmarks stand where their published coordinates
// and heights put them. The files are the shipped ones, or those in $CITY_DIR (bake/city.py encode <dir>, before they are shipped).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { parseSkyline, readPart, readBuilding, partHeight, levelFor, prefixFor, LEVELS, FLAG } from "../web/skyline.js";
import { localFrame } from "../web/world.js";
import { makeFrame } from "../web/lab/hero/data/frame.js";
import { buildingRound, cityMesh, placeOf } from "../web/lab/hero/world/city.js";
import { LANDMARKS, landmarkFrom } from "../web/landmarks.js";

const dir = new URL("../web/world/nyc/", import.meta.url);
const world = JSON.parse(readFileSync(new URL("world.json", dir), "utf8"));
const from = process.env.CITY_DIR ? pathToFileURL(process.env.CITY_DIR.replace(/\/?$/, "/")) : dir;
const skyline = process.env.CITY_DIR ? JSON.parse(readFileSync(new URL("skyline.json", from), "utf8")) : world.skyline;
const buf = (name) => { const b = readFileSync(new URL(name, from)); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); };
const rings = skyline.files.map((f) => parseSkyline(buf(f.file)));
const NEW = rings.every((r) => r.format === 2), old = NEW ? false : "the shipped files are still SIMSKY1";
const WTC = { lat: 40.7130, lon: -74.0132, h: 320 };

test("the skyline rings decode exactly and hold what the manifest says", () => {
  skyline.files.forEach((f, k) => assert.equal(rings[k].header.parts, f.parts));
  const total = rings.reduce((n, r) => n + r.header.parts, 0);
  assert.ok(total > 400000, `${total} parts`);
  // Tallest first within every cell (the level of detail draws a prefix).
  for (const sky of rings) for (const cell of sky.cells.slice(0, 200)) {
    for (let k = 1; k < cell.parts; k++) assert.ok(partHeight(sky, cell, k) <= partHeight(sky, cell, k - 1) + 1e-9);
  }
});

test("SIMSKY2: every part has its building's record, outlines run counter-clockwise, lofts and slanted roofs carry their points", { skip: old }, () => {
  const kinds = [0, 0, 0, 0, 0, 0];
  let slanted = 0;
  for (const sky of rings) {
    assert.equal(sky.header.format, 2);
    for (const cell of sky.cells) for (let k = 0; k < cell.parts; k++) {
      const p = readPart(sky, cell, k), n = p.pts.length;
      kinds[p.kind]++;
      assert.ok(p.building >= 0 && p.building < sky.header.buildings && p.top > p.base && n >= 3);
      let a = 0;
      for (let i = 0, j = n - 1; i < n; j = i++) a += p.pts[j][0] * p.pts[i][1] - p.pts[i][0] * p.pts[j][1];
      if (!(a > 0)) assert.fail(`part ${k} of the cell at ${cell.lat}, ${cell.lon} runs clockwise`);
      assert.equal(p.n2 ? p.n2.length : 0, p.kind === 4 ? n : 0);
      if (p.flags & FLAG.tops) { slanted++; assert.ok(p.tops.length === n && p.tops.every((h) => h >= p.base - 1e-9 && h <= p.top + 1e-9)); } else assert.equal(p.tops, null);
    }
    for (let i = 0; i < sky.header.buildings; i += 97) { const b = readBuilding(sky, i); assert.ok(b.pattern <= 10 && b.use <= 5 && b.floor >= 2 && b.bay > 0.5 && b.win >= 0 && b.win <= 1, JSON.stringify(b)); }
  }
  console.log(`# bodies ${kinds[0]}, masts ${kinds[1]}, decks ${kinds[2]}, bridge towers ${kinds[3]}, lofts ${kinds[4]}, plant ${kinds[5]}; ${slanted} slanted roofs`);
  assert.ok(kinds[4] > 200 && kinds[5] > 5000 && slanted > 1000);
});

test("nothing floats: what stands on a roof meets a part of its building there, at least as tall as itself", { skip: old }, () => {
  const inside = (pts, x, y) => { let c = false; for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) { const [xi, yi] = pts[i], [xj, yj] = pts[j]; if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) c = !c; } return c; };
  const sky = rings[0];
  let raised = 0, loose = 0;
  for (const cell of sky.cells) {
    const by = new Map();
    for (let k = 0; k < cell.parts; k++) { const p = readPart(sky, cell, k); if (!by.has(p.building)) by.set(p.building, []); by.get(p.building).push(p); }
    for (const ps of by.values()) {
      const low = Math.min(...ps.map((p) => p.base));
      for (const p of ps) {
        if (p.base < low + 3 || p.kind === 2 || p.kind === 3 || p.flags & (FLAG.handmade | FLAG.nga | FLAG.derived)) continue;
        raised++;
        // some point well inside it lies on a part that reaches its base
        const ring = p.pts, n = ring.length; let held = false;
        for (let i = 0; i < n && !held; i++) { const a = ring[i], b = ring[(i + 1) % n], c = ring[(i + 2) % n], x = (a[0] + b[0] + c[0]) / 3, y = (a[1] + b[1] + c[1]) / 3; held = inside(ring, x, y) && ps.some((q) => q !== p && q.base < p.base && q.top >= p.base - 0.2 && inside(q.pts, x, y)); }
        if (!held) loose++;
      }
    }
  }
  console.log(`# ${raised} parts stand on another; ${loose} found nothing under them`);
  assert.ok(loose <= raised * 0.002, `${loose} of ${raised}`);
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

test("a cell's mesh: arrays that fit together, outlines where they stand in W; the eye's own tower is known, and the mast over it", () => {
  const airport = world.airports[0], frame = makeFrame(airport.lat, airport.lon), [x, , z] = frame.toW(WTC.lat, WTC.lon);
  const sky = rings[0], cell = sky.cells.find((c) => Math.abs(c.lat - WTC.lat) < 0.01 && Math.abs(c.lon - WTC.lon) < 0.013 && c.top > 300), at = placeOf(cell, frame);
  const m = cityMesh(sky, cell, cell.parts), n = m.vertices.byteLength / 20;
  for (const i of m.indices) assert.ok(i < n);
  assert.equal(m.walls.byteLength % 24, 0); assert.equal(m.ids.length * 12, m.buildings.length);
  // The observer stands inside One World Trade Center: city.js leaves out every part of that building (test/city.test.mjs has the rule).
  const e = (x - at.x) / at.sx, no = (at.z - z) / at.sz, round = buildingRound(sky, cell, e, no, WTC.h - 32.8);
  assert.ok(round.found >= 0, "the eye stands in a building"); assert.ok(m.ids.includes(round.found));
  const own = Array.from({ length: cell.parts }, (_, k) => readPart(sky, cell, k)).filter((p, k) => (p.building >= 0 ? p.building : cell.first + k) === round.found);
  assert.ok(Math.max(...own.map((p) => p.top)) > 370, "it is the tower");
});

test("landmarks stand where their published coordinates and heights put them (bearing and elevation from the eye)", () => {
  const frame = localFrame(WTC.lat, WTC.lon, 0);
  const rows = [], checks = [];
  // The great bridges stand in a mesh of their own (bake/nyc_bridges.json), whose zone the files leave out: their published numbers are checked there.
  const bridges = JSON.parse(readFileSync(new URL("../bake/nyc_bridges.json", import.meta.url), "utf8")).bridges;
  for (const L of LANDMARKS) {
    const B = NEW && L.kind === "bridge" && bridges.find((b) => L.name.startsWith(b.name));
    if (B) {
      const lat = (B.w[0] + B.e[0]) / 2, lon = (B.w[1] + B.e[1]) / 2, off = Math.hypot((lat - L.lat) * 111320, (lon - L.lon) * 111320 * Math.cos(L.lat * Math.PI / 180));
      rows.push(`${L.name}: in the bridges' table, its middle ${off.toFixed(0)} m from the published place, towers ${B.tower_top_m} m vs ${L.top} m above mean high water`);
      assert.ok(off < 60 && Math.abs(B.tower_top_m - L.top) < 9, L.name);
      continue;
    }
    const got = landmarkFrom(rings, L, WTC, frame);
    assert.ok(got, `${L.name}: nothing drawn near it`);
    rows.push(`${L.name}: ${(got.distance / 1000).toFixed(2)} km, bearing ${got.bearing.toFixed(3)} (published ${got.wantBearing.toFixed(3)}), roof at ${got.elevation.toFixed(3)} deg (published ${got.wantElevation.toFixed(3)}); roof ${got.top.toFixed(0)} m vs ${L.top} m` +
      (got.tip !== null ? `; spire ${got.tip.toFixed(0)} m vs ${got.wantTip ?? "-"} m, at ${got.tipElevation.toFixed(3)} deg (published ${got.wantTipElevation?.toFixed(3) ?? "-"})` : "") + (L.kind === "bridge" ? `; ${got.towers} tower parts, ${got.decks} deck blocks within ${L.radius} m` : ""));
    checks.push([L, got]);
  }
  console.log("# " + rows.join("\n# "));
  for (const [L, got] of checks) {
    assert.ok(Math.abs(got.bearing - got.wantBearing) < (NEW && L.kind === "building" ? 0.1 : L.bearingTol), L.name + " bearing");
    if (NEW && L.tip) assert.ok(got.tip !== null && Math.abs(got.tip - L.tip) < 5, `${L.name}: its tip at ${got.tip} m, published ${L.tip} m`);
    // Where a mast was found (its few lidar returns), its top against the published tip; otherwise the roof.
    if (L.kind === "bridge" && !got.towers) continue;          // deck only: placed, no tower height to compare
    if (got.tip !== null && got.wantTip) assert.ok(Math.abs(got.tipElevation - got.wantTipElevation) < L.elevationTol, L.name + " tip");
    else assert.ok(Math.abs(got.elevation - got.wantElevation) < L.elevationTol, L.name + " roof");
  }
});
