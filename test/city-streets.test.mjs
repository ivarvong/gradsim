// A city's streets by night (web/lab/hero/world/city-streets.js): the points a street line gives, and the light it lays on the ground.
import test from "node:test";
import assert from "node:assert/strict";
import { deflateSync } from "node:zlib";
globalThis.location ??= { search: "" };
const { parseStreetKinds, kindOf, pointsOf, packPoints, keepAt, lightGrid } = await import("../web/lab/hero/world/city-streets.js");
const rng = (a) => () => { a = Math.imul(a ^ (a >>> 15), 2246822519) + 0x9e3779b9 | 0; return ((a ^ (a >>> 13)) >>> 0) / 4294967296; };
const AVENUE = [[0, 5, 0], [0, 6, -1000]];      // 1 km, north
const all = (pts, k, major = false) => { const o = []; pointsOf(pts, k, major, rng(7), (p, dir, span, type, col, cd, rank) => o.push({ p, dir, span, type, col, cd, rank })); return o; };

test("a street kind file reads back", async () => {
  const body = deflateSync(Buffer.from([1 | 5 << 2, 32, 64, 10, 20, 255])), head = Buffer.alloc(20); head.write("SIMSTK1\0", "latin1"); head.writeUInt32LE(3, 8); head.writeUInt32LE(3, 12); head.writeUInt32LE(body.length, 16);
  const b = Buffer.concat([head, body]), { kinds, heights } = await parseStreetKinds(b.buffer.slice(b.byteOffset, b.byteOffset + b.length));
  assert.deepEqual([...heights], [10, 20, 255]);
  assert.deepEqual(kindOf(kinds[0]), { one: 1, width: 34.5, deck: false, tunnel: false, avenue: false }); assert.equal(kindOf(kinds[1]).deck, true); assert.equal(kindOf(kinds[2]).tunnel, true); assert.equal(kindOf(128).avenue, true);
  await assert.rejects(parseStreetKinds(b.buffer.slice(b.byteOffset, b.byteOffset + 12)));
});
test("a one-way avenue's cars all face its way, stay on it, and it has both kerbs' lamps", () => {
  const o = all(AVENUE, { one: 1, width: 34.5, deck: false, tunnel: false, avenue: true }), cars = o.filter((q) => q.type), lamps = o.filter((q) => !q.type);
  assert.ok(cars.length > 130 && cars.length < 230, `${cars.length} cars`); assert.ok(cars.every((q) => q.dir[2] < -0.99 && Math.abs(q.p[0]) < 13));
  assert.ok(lamps.length > 60 && lamps.some((q) => q.p[0] > 5) && lamps.some((q) => q.p[0] < -5));
  assert.ok(cars.filter((q) => q.type === 2).length > cars.length * 0.4, "queues brake at the crossings");
});
test("two-way traffic keeps to the right", () => {
  for (const q of all(AVENUE, { one: 0, width: 34.5, deck: false, tunnel: false, avenue: true }).filter((q) => q.type)) assert.equal(Math.sign(q.p[0]), -Math.sign(q.dir[2]));   // northbound (-z) east of the line
});
test("nothing shows of a tunnel", () => assert.equal(all(AVENUE, { one: 0, width: 34.5, deck: false, tunnel: true }).length, 0));
test("far cells keep fewer points, a telescope keeps them all", () => {
  assert.equal(keepAt(1000, 0.0009), 1); assert.ok(keepAt(10000, 0.0009) < 0.2); assert.equal(keepAt(10000, 0.0001), 1);
});
test("the ground under an avenue is lit, a block away it is dark", () => {
  const g = lightGrid({ rows: 60, cols: 60, x0: -400, z0: 100, dx: 14, dz: -18 }, [{ pts: AVENUE, k: { one: 0, width: 30, deck: false, tunnel: false, avenue: true }, major: false }]);
  assert.ok(g[30 * 60 + Math.round(400 / 14)] >= 100); assert.equal(g[30 * 60 + 2], 0);
});
test("points are packed by cell, lamps before cars, ranks rising from 0 to 255", () => {
  const { cells, data, total, nLamps } = packPoints([{ pts: AVENUE, k: { one: 1, width: 34.5, deck: false, tunnel: false }, major: false }, { pts: [[5000, 5, 0], [5000, 5, -900]], k: { one: 0, width: 15, deck: false, tunnel: false }, major: false }]), b = new Uint8Array(data);
  assert.ok(cells.length >= 2); assert.equal(data.byteLength, total * 28); assert.equal(cells.reduce((s, c) => s + c.nl, 0), nLamps); assert.equal(cells.reduce((s, c) => s + c.nl + c.nc, 0), total);
  for (const c of cells) for (const [at, n, lamp] of [[c.at, c.nl, true], [c.at + c.nl, c.nc, false]]) for (let i = 0; i < n; i++) { const o = (at + i) * 28; assert.equal(b[o + 17] === 0, lamp); if (i) assert.ok(b[o + 16] >= b[o - 12]); }
});

test("a road under the river carries no lights over it", async () => {
  const { aboveWater } = await import("../web/lab/hero/world/city-streets.js"), wet = (x, y) => x > 200 && x < 1400 && y < 4;
  const runs = aboveWater([[0, 2, 0], [1600, 2, 0]], wet);
  assert.equal(runs.length, 2);
  assert.ok(runs[0].at(-1)[0] <= 200 && runs[1][0][0] >= 1400 && runs[1].at(-1)[0] === 1600);
  assert.deepEqual(aboveWater([[0, 2, 0], [1600, 45, 0]], (x, y) => x > 200 && y < 4), [[[0, 2, 0], [1600, 45, 0]]]);   // a bridge
});
