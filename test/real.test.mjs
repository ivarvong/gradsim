// Slice 7's pure parts: the imagery pyramid's addressing, level blending, streaming plan and page tables; the
// imagery's registration to the scene; the lidar objects product; the clouds' noise, phase and coverage.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { parseObjects, parseVectors, parseGrid } from "../web/surroundings.js";

const dir = new URL("../web/world/", import.meta.url);
const manifest = JSON.parse(readFileSync(new URL("world.json", dir), "utf8"));
const buf = (name) => { const b = readFileSync(new URL(name, dir)); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); };
const files = readdirSync(dir);

test("lidar objects: decoded exactly, measured trees denser in forest than downtown, none on the runways, few in water", async () => {
  const entry = manifest.objects;
  const data = buf(entry.file);
  assert.equal(createHash("sha256").update(Buffer.from(data)).digest("hex"), entry.sha256);
  const { header, trees, buildings } = parseObjects(data);
  assert.equal(trees.count, entry.trees); assert.equal(buildings.length, entry.buildings);
  assert.ok(trees.count > 50000 && buildings.length > 1000, `${trees.count} trees, ${buildings.length} buildings`);
  for (let k = 0; k < trees.count; k += 97) {
    assert.ok(trees.height[k] >= 3 && trees.height[k] < 64 && trees.radius[k] >= 1.5 && trees.radius[k] <= 12, `tree ${k}`);
    assert.ok(trees.lat[k] >= header.bounds.south && trees.lat[k] <= header.bounds.north);
  }
  assert.ok(buildings.every((b) => b.height >= 2.5 && b.ring.length >= 3 && (!b.gable || b.eave < b.height)));
  // Clear of every runway's pavement by 60 m (the bake's rule), tested here in metres from NASR's ends.
  const m = [110950, 111320 * Math.cos(41.07 * Math.PI / 180)];
  for (const r of manifest.airports[0].runways) {
    const [a, c] = r.ends.map((e) => [e.lat * m[0], e.lon * m[1]]), len = Math.hypot(c[0] - a[0], c[1] - a[1]);
    const u = [(c[0] - a[0]) / len, (c[1] - a[1]) / len], half = r.width_ft * 0.3048 / 2;
    for (let k = 0; k < trees.count; k++) {
      const p = [trees.lat[k] * m[0] - a[0], trees.lon[k] * m[1] - a[1]], s = p[0] * u[0] + p[1] * u[1], d = Math.abs(p[0] * u[1] - p[1] * u[0]);
      assert.ok(!(s > -50 && s < len + 50 && d < half + 50), `a tree ${d.toFixed(0)} m from runway ${r.ends[0].id}'s centreline`);
    }
  }
  // Measured, so it should agree with NLCD: more trees per node on forest than on high-intensity developed land.
  const cover = await parseGrid(buf(files.find((f) => f.startsWith("landcover-"))));
  const count = new Map(), nodes = new Map();
  for (let k = 0; k < trees.count; k++) {
    const i = Math.round((trees.lat[k] - cover.south) / cover.step), j = Math.round((trees.lon[k] - cover.west) / cover.step);
    const c = cover.values[i * cover.cols + j]; count.set(c, (count.get(c) ?? 0) + 1);
  }
  const b0 = header.bounds;
  for (let i = Math.ceil((b0.south - cover.south) / cover.step); i <= Math.floor((b0.north - cover.south) / cover.step); i++)
    for (let j = Math.ceil((b0.west - cover.west) / cover.step); j <= Math.floor((b0.east - cover.west) / cover.step); j++) {
      const c = cover.values[i * cover.cols + j]; nodes.set(c, (nodes.get(c) ?? 0) + 1);
    }
  const per = (codes) => codes.reduce((s, c) => s + (count.get(c) ?? 0), 0) / codes.reduce((s, c) => s + (nodes.get(c) ?? 0), 0);
  assert.ok(per([41, 42, 43]) > 3 * per([24]), `forest ${per([41, 42, 43]).toFixed(2)} vs high-intensity developed ${per([24]).toFixed(2)} trees per node`);
  // Water: crowns whose centre lies inside an NHD polygon are rare (overhanging shore trees), under 1 %.
  const water = parseVectors(buf(files.find((f) => f.startsWith("water-"))));
  const rings = water.features.map((f) => f.parts.map(([s, n]) => Array.from({ length: n }, (_, i) => water.latLon(s + i))));
  const inside = (lat, lon, ring) => { let hit = false; for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) { const [yi, xi] = ring[i], [yj, xj] = ring[j]; if ((yi > lat) !== (yj > lat) && lon < xi + (lat - yi) * (xj - xi) / (yj - yi)) hit = !hit; } return hit; };
  let wet = 0;
  for (let k = 0; k < trees.count; k += 7) if (rings.some((p) => inside(trees.lat[k], trees.lon[k], p[0]) && !p.slice(1).some((h) => inside(trees.lat[k], trees.lon[k], h)))) wet++;
  assert.ok(wet / (trees.count / 7) < 0.01, `${wet} of ${Math.round(trees.count / 7)} sampled crowns in water`);
});

