// New York's bridges (bake/nyc_bridges.json, web/lab/hero/world/city-bridges.js) against their published numbers: spans, tower tops, clearances, the sag of
// the cables; and the mesh as a renderer needs it: whole triangles, unit normals, strands on their axes, a light far level, lamps on the cables.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { bridges, cableAt, along, lowerChord, spanOf } from "../web/lab/hero/world/city-bridges.js";
import { makeFrame } from "../web/lab/hero/data/frame.js";

const json = JSON.parse(readFileSync(new URL("../bake/nyc_bridges.json", import.meta.url), "utf8")), by = (n) => json.bridges.find((b) => b.name.includes(n));
const FT = 0.3048, GEOID = -32.8, MHW = 0.6, frame = makeFrame(40.63992805, -73.77869222), all = bridges(frame, GEOID, json);
// Published, in feet: main span; tower height and clearance at mid span over mean high water (the articles the table names; Manhattan Bridge: the body's 1,470 ft).
const PUBLISHED = { Brooklyn: [1595.5, 276, 127], Manhattan: [1470, 336, 134], Williamsburg: [1600, 335, 135], Kennedy: [1380, 315, 143], Verrazzano: [4260, 693, 228], "George Washington": [3500, 604, 212] };

test("spans: the towers stand as far apart as published", () => {
  for (const [n, [span]] of Object.entries(PUBLISHED)) { const b = by(n); assert.ok(Math.abs(b.span_m - span * FT) < 0.5, n); assert.ok(Math.abs(spanOf(b) - span * FT) < 1.5, `${n}: ${spanOf(b).toFixed(1)} m`); }
  const q = by("Queensboro"), p = q.piers; [1182, 630, 984].forEach((ft, i) => assert.ok(Math.abs(p[i + 1] - p[i] - ft * FT) < 2.5, `Queensboro span ${i + 1}: ${(p[i + 1] - p[i]).toFixed(1)} m`));
  assert.ok(Math.abs(spanOf(q) - p[3]) < 1.5);
  assert.ok(Math.abs(by("Bayonne").arch_ends[1] - by("Bayonne").arch_ends[0] - 1675 * FT) < 6);
  const h = by("Hell"); assert.ok(h.arch_ends[1] - h.arch_ends[0] > 977.5 * FT && h.arch_ends[1] - h.arch_ends[0] < 1017 * FT);
});

test("towers, decks and arches reach their published heights over the water", () => {
  for (const [n, [, top, clear]] of Object.entries(PUBLISHED)) {
    const b = by(n), t = b.tower.top - MHW;
    assert.ok(Math.abs(t - top * FT) < 4, `${n}: tower ${t.toFixed(1)} m, published ${(top * FT).toFixed(1)}`);
    const under = along(b.deck, b.span_m / 2) - b.truss.below - MHW;                      // the lowest steel at mid span
    assert.ok(under > clear * FT - 3.5 && under < clear * FT + 6, `${n}: ${under.toFixed(1)} m clear, published ${(clear * FT).toFixed(1)}`);
  }
  assert.ok(Math.abs(Math.max(...by("Hell").upper_chord.map((p) => p[1])) - MHW - 305 * FT) < 1.5);
  assert.ok(Math.abs(Math.max(...by("Bayonne").upper_chord.map((p) => p[1])) - MHW - 325 * FT) < 3);
});

test("cables: a parabola from saddle to saddle with the published sag, clear of the road, down to the anchorages", () => {
  for (const n of Object.keys(PUBLISHED)) {
    const b = by(n), L = b.span_m, c = b.cable, quarter = c.saddle - (c.saddle - c.mid) * 0.75;
    assert.ok(Math.abs(cableAt(b, 0) - c.saddle) < 1e-9 && Math.abs(cableAt(b, L) - c.saddle) < 1e-9 && Math.abs(cableAt(b, L / 2) - c.mid) < 1e-9);
    assert.ok(Math.abs(cableAt(b, L / 4) - quarter) < 1e-9, "a quarter along, three quarters of the sag");
    const ratio = L / (c.saddle - c.mid); assert.ok(ratio > 8 && ratio < 13.5, `${n}: span over sag ${ratio.toFixed(1)}`);
    for (let s = 0; s <= L; s += L / 40) assert.ok(cableAt(b, s) > along(b.deck, s) + 1.5, `${n}: cable under the road at ${s.toFixed(0)} m`);
    for (const [s, z] of c.anchors) assert.ok(Math.abs(cableAt(b, s) - z) < 1e-9);
  }
  // Where the lidar saw the cables (outer pair, m NAVD88, not used by the bake but as the fit's own points).
  for (const [n, s, z] of [["Verrazzano", 210, 143.7], ["Verrazzano", 410, 103.4], ["Verrazzano", -230, 98.3], ["Kennedy", 100, 69.6], ["Kennedy", 210, 57.1], ["Brooklyn", 440, 71.8], ["Brooklyn", -95, 52.7], ["Manhattan", 400, 84.1], ["George", 950, 146.1], ["Williamsburg", 60, 82.9]])
    assert.ok(Math.abs(cableAt(by(n), s) - z) < 4, `${n} at ${s} m: ${cableAt(by(n), s).toFixed(1)}, lidar ${z}`);
  const b = by("Bayonne"); assert.ok(Math.abs(lowerChord(b, 255.25) - b.lower_chord.crown) < 0.01);
});

test("the mesh: whole triangles, unit normals, strands on their axes, two levels, within the budget", () => {
  const { positions, normals, colours, radii, indices } = all, n = radii.length;
  assert.equal(positions.length, 3 * n); assert.equal(normals.length, 3 * n); assert.equal(colours.length, 3 * n);
  assert.ok(positions.every(Number.isFinite)); let top = 0; for (const i of indices) if (i > top) top = i; assert.ok(top < n);
  for (let v = 0; v < n; v += 7) assert.ok(Math.abs(Math.hypot(normals[3 * v], normals[3 * v + 1], normals[3 * v + 2]) - 1) < 1e-4);
  assert.ok(colours.every((x) => x >= 0 && x <= 1)); assert.ok(radii.every((r) => r >= 0 && r < 0.6)); assert.ok(radii.some((r) => r > 0));
  let near = 0; for (const b of all.bridges) { near += b.near.count / 3; assert.ok(b.far.count < 0.55 * b.near.count, b.name); assert.equal(b.near.count % 3, 0); }
  assert.ok(near < 120000, `${near} triangles near`);
  // Strand rings lie on the axis: a strand triangle's first two corners are one point.
  for (let t = 0; t < indices.length; t += 3) if (radii[indices[t]] > 0) { const a = 3 * indices[t], b = 3 * indices[t + 1], c = 3 * indices[t + 2]; const same = (p, q) => positions[p] === positions[q] && positions[p + 1] === positions[q + 1] && positions[p + 2] === positions[q + 2]; assert.ok(same(a, b) || same(b, c)); }
});

test("in W the Brooklyn Bridge's towers stand on their places with their tops at 84 m, and its openings are open", () => {
  const b = by("Brooklyn"), one = bridges(frame, GEOID, json, [b.name]), [x, , z] = frame.toW(b.w[0], b.w[1]); let top = -1e9;
  for (let v = 0; v < one.radii.length; v++) if (Math.hypot(one.positions[3 * v] - x, one.positions[3 * v + 2] - z) < 25) top = Math.max(top, one.positions[3 * v + 1]);
  assert.ok(Math.abs(top - (84.2 + GEOID)) < 0.1, `${top}`);
  const area = b.tower.openings.map(([p, q]) => q - p); area.forEach((w) => assert.ok(Math.abs(w - 33.75 * FT) < 0.3, "33 ft 9 in arches"));
  assert.ok(b.tower.apex < b.tower.top - 8 && b.tower.apex > b.tower.spring + (b.tower.openings[1][1] - b.tower.openings[1][0]) / 2, "pointed, not round");
  assert.equal(all.lamps.length % 7, 0); assert.ok(one.lamps.length / 7 > 100);
  for (let i = 0; i < one.lamps.length; i += 7) { assert.ok(one.lamps[i + 6] > 0); assert.ok(Math.abs(0.2126 * one.lamps[i + 3] + 0.7152 * one.lamps[i + 4] + 0.0722 * one.lamps[i + 5] - 1) < 1e-4); }
});
