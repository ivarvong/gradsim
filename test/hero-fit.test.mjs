// What a phone holds of the WebGPU renderer (lab/hero/fit.js), the packed forms its page memory is kept in, and the steps down.
import test from "node:test";
import assert from "node:assert/strict";
import { FITS, GRAPHICS_MB, PAGE_MB, fitName, thin } from "../web/lab/hero/fit.js";
import { tableOf } from "../web/lab/hero/world/table.js";
import { packMetres } from "../web/lab/hero/world/water-data.js";
import { HERO_LADDER, ladder, createGovernor, GOVERNOR } from "../web/gfx/governor.js";

test("a phone's sizes are each no larger than a computer's, and its two memory lines leave 100 MB of 1,400 to load with", () => {
  for (const [k, v] of Object.entries(FITS.phone)) {
    const f = FITS.full[k];
    if (typeof v === "number" && typeof f === "number" && k !== "far" && k !== "canopyMask" && k !== "vegmap" && k !== "paint") assert.ok(v <= f, `${k}: ${v} over ${f}`);
  }
  assert.ok(GRAPHICS_MB.phone + PAGE_MB.phone <= 1300);
  assert.ok(["phone", "full"].includes(fitName()));
});

test("thin: the average of each n x n block, channel by channel", () => {
  const out = thin(Uint8Array.from([0, 10, 4, 20, 8, 30, 12, 40, 100, 1, 100, 1, 100, 1, 100, 1]), 4, 2, 2, 2).data;
  assert.equal(out.length, 4);
  assert.deepEqual([...out], [51, 8, 55, 18]);
});

test("tableOf gives back what was put in: numbers, flags, blanks and short arrays, to 4 mm", () => {
  const rows = [{ x: 12345.678, on: true, c: [1, 2.5, 3], id: 7 }, { x: -60000.125, on: false, c: [4, 5, 6], id: 4294967295, front: null }, { x: 0, on: true, c: [0, 0, 0], id: 0 }];
  const t = tableOf(rows, []);
  assert.equal(t.count, 3);
  rows.forEach((r, k) => {
    const back = t.row(k); assert.deepEqual(Object.keys(back).sort(), Object.keys(r).sort());
    assert.ok(Math.abs(back.x - r.x) < 0.004); assert.equal(back.on, r.on); assert.deepEqual(back.c, r.c); assert.equal(back.id, r.id);
  });
  assert.equal(t.row(1).front, null);
  // One value for all is kept once; small whole numbers take a byte; and both come back as they were.
  const many = Array.from({ length: 100 }, (_, k) => ({ kind: k % 7, same: -3.7, flag: k % 2 === 0, seed: 0.1 * k })), m = tableOf(many);
  assert.ok(m.bytes <= 100 + 8 + 100 + 800, String(m.bytes));
  many.forEach((r, k) => { const b = m.row(k); assert.equal(b.kind, r.kind); assert.equal(b.same, r.same); assert.equal(b.flag, r.flag); assert.ok(Math.abs(b.seed - r.seed) < 1e-5); });
  assert.throws(() => tableOf([{ s: "text" }]), /holds a string/);
  assert.throws(() => tableOf([{ a: [1] }, { a: [1, 2] }]), /one length/);
});

test("packMetres: within half a step, and held at the ends of 16 bits", () => {
  const a = Float32Array.from([0, 1.03, -250.44, 1e6, -1e6]), p = packMetres(a, 1 / 8);
  assert.equal(p.length, 5);
  for (let k = 0; k < 3; k++) assert.ok(Math.abs(p.at(k) - a[k]) <= 1 / 16);
  assert.equal(p.at(3), 32767 / 8); assert.equal(p.at(4), -32767 / 8);
  assert.ok(p.q.byteLength * 2 === a.byteLength);
});

test("the WebGPU ladder: clouds first, then the scene's scale, never more than the step before", () => {
  const own = { high: 1, medium: 0.8, low: 0.55 }, scales = HERO_LADDER.map((s) => +(s.scale * own[s.tier]).toFixed(3));
  assert.deepEqual(scales, [1, 1, 0.85, 0.72]);
  assert.deepEqual(ladder("high", true), HERO_LADDER);
  assert.equal(ladder("low", true).length, 1);
  const g = createGovernor("high", true, true); let now = 0; g.update(now, { n: 0, median: 0 });
  for (let k = 0; k < 10; k++) { now += GOVERNOR.warmup + GOVERNOR.settle; g.update(now, { n: 200, median: 33 }); }
  assert.equal(g.step(), HERO_LADDER.at(-1));
});

test("cellsOf: every box kept once with its numbers, in cells whose sphere holds it; boxes with nowhere to stand left out", async () => {
  const { cellsOf, BOX_FLOATS: n } = await import("../web/lab/hero/world/buildings-gen.js"), boxes = [];
  for (let k = 0; k < 300; k++) boxes.push((k * 977) % 9000 - 4500, k % 7 ? 100 + k % 13 : -1e5, (k * 613) % 7000 - 3500, 0, 5 + k % 9, 1, 0.14, ...Array(n - 7).fill(k));
  const { data, cells } = cellsOf(boxes), want = [...Array(300).keys()].filter((k) => k % 7);
  assert.deepEqual([...Array(data.length / n).keys()].map((i) => data[i * n + 7]).sort((a, b) => a - b), want);
  assert.equal(cells.reduce((s, c) => s + c.count, 0), want.length);
  for (const c of cells) for (let i = c.first; i < c.first + c.count; i++) assert.ok(Math.hypot(...[0, 1, 2].map((a) => data[i * n + a] - c.centre[a])) + data[i * n + 4] <= c.radius);
});
