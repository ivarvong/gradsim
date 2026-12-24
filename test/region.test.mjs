// What a region without Westchester's surveys is drawn with (web/lab/hero/data/region.js), and that every region a flight
// starts in has the far field and the photograph's match the WebGPU renderer needs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { canopyFromCover, airportFromRunways, oneCover } from "../web/lab/hero/data/region.js";
import { makeFrame } from "../web/lab/hero/data/frame.js";

const WORLD = new URL("../web/world/", import.meta.url), json = (p) => JSON.parse(readFileSync(new URL(p, WORLD)));
const FLOWN = ["kbab", "bkl", "kjac"];

test("woods come from the land cover, and none stands in a runway's object free area", () => {
  const grid = { rows: 200, cols: 200, x0: -3000, z0: 3000, dx: 30, dz: -30 }, all = new Uint8Array(40000).fill(42);
  const wild = canopyFromCover(grid, all), clear = canopyFromCover(grid, all, [[[-1000, 0, 0], [1000, 0, 0]]]);
  assert.ok(wild.cover.every((c) => c > 0.5) && wild.height.every((h) => h > 15 && h < 26));
  const at = (g, x, z) => g.cover[Math.round((z - 3000) / -30) * 200 + Math.round((x + 3000) / 30)];
  for (const [x, z] of [[0, 0], [900, 120], [-900, -120], [1290, 0]]) assert.equal(at(clear, x, z), 0, `${x}, ${z}`);
  for (const [x, z] of [[0, 210], [0, -210], [1500, 0], [-1500, 0]]) assert.ok(at(clear, x, z) > 0, `${x}, ${z}`);
  const shrub = oneCover({ rows: 4, cols: 4 });
  assert.ok(canopyFromCover({ rows: 4, cols: 4, x0: 0, z0: 0, dx: 30, dz: -30 }, shrub.values).cover.every((c) => c === 0));
});

test("each flown region's runways become pavement of their NASR length and width", () => {
  for (const id of FLOWN) {
    const airport = json(id + "/world.json").airports[0], frame = makeFrame(airport.lat, airport.lon), model = airportFromRunways(airport, frame);
    assert.ok(model.pavements.length, id);
    for (const p of model.pavements) {
      const r = airport.runways.find((x) => x.id === p.name), c = p.rings[0].map((q) => frame.toW(...(Array.isArray(q) ? q : [q.lat, q.lon])));
      const length = Math.hypot(c[1][0] - c[0][0], c[1][2] - c[0][2]) / 0.3048, width = Math.hypot(c[2][0] - c[1][0], c[2][2] - c[1][2]) / 0.3048;
      assert.ok(Math.abs(length / r.length_ft - 1) < 0.01, `${id} ${p.name}: ${length} ft, not ${r.length_ft}`);
      assert.ok(Math.abs(width - r.width_ft) < 1, `${id} ${p.name}: ${width} ft wide, not ${r.width_ft}`);
    }
  }
});

test("each flown region has a far field whose files are there, and a photograph matched to its ground", () => {
  for (const id of FLOWN) {
    const far = json(id + "/farfield.json");
    for (const [name, f] of Object.entries(far.files)) assert.equal(readFileSync(new URL(`${id}/${far.dir}/${name}`, WORLD)).length, f.bytes, `${id} ${name}`);
    const { haze, gain, saturation, earth } = far.photo;
    assert.ok([...haze, ...gain].every((v) => v >= 0 && v < 1) && haze.length === 3 && gain.length === 3 && saturation >= 1 && saturation <= 1.5 && earth >= 0 && earth <= 1, id);
    // The far field meets the photograph: its gain takes Blue Marble's mean to the matched photograph's.
    far.albedo.ratio_rgb.forEach((r, k) => assert.ok(Math.abs(r * far.albedo.bmng_rgb[k] / far.albedo.naip_rgb[k] - 1) < 0.01));
  }
});
