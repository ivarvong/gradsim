// The land made on the way between the baked regions (web/lab/hero/data/made.js) and W's origin that goes along with it (data/frame.js).
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { COUNTRY } from "../web/files.js";
import { buildMade, unpackCover } from "../web/lab/hero/data/made.js";
import { squareAt, SIDE, STEP } from "../web/lab/hero/data/region.js";
import { left, createFollow } from "../web/lab/hero/follow.js";
import { moveOrigin } from "../web/lab/hero/follow.js";
import { makeFrame, setOrigin, toW, FRAME_HPN } from "../web/lab/hero/data/frame.js";
import { makeTileSource, INST_FLOATS, TILE_CAP } from "../web/lab/hero/veg/place.js";

// (Node 22 has no Float16Array; the packed slopes are not looked at here.)
globalThis.Float16Array ??= Uint16Array;

const root = new URL("../web/world/", import.meta.url), fetchBytes = async (u) => { const b = await readFile(new URL(u)); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); };
const country = { ...COUNTRY, base: new URL("country/", root).href }, DXR = [41.3715, -73.4822];
const square = (q, origin = DXR) => buildMade({ country, ...q, origin }, { fetchBytes });

test("cover bytes unpack along their rows", () => {
  const d = new Uint8Array(SIDE * SIDE); d[0] = 250; d[1] = 10; d[2] = 255; d[SIDE] = 7;
  const c = unpackCover(d);
  assert.deepEqual([c[0], c[1], c[2], c[3], c[SIDE], c[SIDE + 1]], [250, 4, 3, 3, 7, 7]);
  assert.throws(() => unpackCover(new Uint8Array(5)));
});

test("the square is in whole blocks about the aircraft, and is left before its edge is near", () => {
  const q = squareAt(...DXR);
  assert.ok(Number.isInteger(q.south / STEP) && Number.isInteger(q.west / STEP)); assert.ok(!left(q, ...DXR));
  assert.ok(left(q, DXR[0] + 0.06, DXR[1])); assert.ok(left(q, DXR[0], DXR[1] - 0.06));
});

test("where two squares meet they are the same land, whatever W's origin", async () => {
  const a = squareAt(...DXR), b = { south: a.south + 10 * STEP, west: a.west - 7 * STEP }, [A, B] = await Promise.all([square(a), square(b, [41.5, -73.6])]), n = SIDE + 1;
  let trees = 0;
  for (let i = 0; i < SIDE - 10 * STEP; i += 7) for (let j = 0; j < SIDE - 7 * STEP; j += 5) {
    const p = (i + 10 * STEP) * n + j, q = i * n + j + 7 * STEP, k = (i + 10 * STEP) * SIDE + j, l = i * SIDE + j + 7 * STEP;
    assert.equal(A.terrain.heights[p], B.terrain.heights[q]); assert.equal(A.canopy.cover[k], B.canopy.cover[l]); assert.equal(A.canopy.height[k], B.canopy.height[l]);
    trees += A.canopy.cover[k] > 0.1;
  }
  assert.ok(trees > 1000);
  // And the trees in a cell are the same ones, to a centimetre on the globe.
  const forms = [{ species: 0, open: 0 }, { species: 0, open: 1 }];
  const plant = (M, origin, ti, tj) => {
    const world = { terrain: M.terrain, canopy: M.canopy, landcover: M.landcover, made: {}, city: null }, f = makeFrame(...origin), out = new Float32Array(TILE_CAP * INST_FLOATS);
    const count = makeTileSource(forms, { world, biome: "ne-oak-hardwood", groundAt: () => 0 }).tile(ti, tj, out, 0);
    return Array.from({ length: count }, (_, k) => [...f.toGeo(out[k * INST_FLOATS], out[k * INST_FLOATS + 2]), ...out.subarray(k * INST_FLOATS + 3, k * INST_FLOATS + 11)]);
  };
  const cells = 8, ti = 60, tj = 50, P = plant(A, DXR, ti, tj), Q = plant(B, [41.5, -73.6], ti - 10 * STEP / cells, tj + 7 * STEP / cells);
  assert.ok(P.length > 20); assert.equal(P.length, Q.length);
  P.forEach((t, k) => { assert.ok(Math.abs(t[0] - Q[k][0]) < 2e-7 && Math.abs(t[1] - Q[k][1]) < 2e-7); assert.deepEqual(t.slice(2, 6).map((v) => v.toFixed(3)), Q[k].slice(2, 6).map((v) => v.toFixed(3))); });
});

test("no square where the ground has not been made", async () => { assert.equal(await square(squareAt(39, -95)), null); });

test("the runway lies clear: no tree on it, and the ground pressed down under it", async () => {
  const M = await square(squareAt(...DXR));
  assert.ok(M.strips.length >= 2);
  const { canopy: C } = M;
  for (const [ax, az, ux, uz, L] of M.strips) for (let s = 0; s < L; s += 20) {
    const j = Math.round((ax + ux * s - C.x0) / C.dx), i = Math.round((az + uz * s - C.z0) / C.dz);
    if (i >= 0 && j >= 0 && i < SIDE && j < SIDE) assert.equal(C.cover[i * SIDE + j], 0);
  }
});

test("W's origin moves under everyone, and a place written in the old W is where it was", () => {
  const frame = setOrigin(makeFrame(41.0669, -73.7076)), held = frame, P = [39.9, -78.2], [x, , z] = frame.toW(...P), rect = [x, z, 1 / 1000, 1 / 2000];
  const moved = moveOrigin(frame, 40.2, -77.9), [X, , Z] = held.toW(...P);
  assert.equal(held, frame); assert.deepEqual(toW(...P), [X, 0, Z]);
  assert.ok(Math.abs(moved.x(x) - X) < 1e-6 && Math.abs(moved.z(z) - Z) < 1e-6);
  const r = moved.rect(rect); assert.ok(Math.abs(r[0] - X) < 1e-6 && Math.abs(1 / r[2] - 1000 * moved.kx) < 1e-9);
  assert.ok(moved.kx > 1.01 && moved.kx < 1.02);      // (a degree of longitude is longer further south)
  setOrigin(FRAME_HPN);
});

test("roads unpack as they were cut, and are drawn as wide as they are", async () => {
  const { unpackRoads, roadMap } = await import("../web/lab/hero/data/road-map.js");
  // A connecting road straight up the cell from (160, 0) to (160, 14400), then a local one of three points.
  const v = (n) => { const o = []; while (n > 127) { o.push(n & 127 | 128); n >>= 7; } return [...o, n]; }, z = (n) => v(n < 0 ? -2 * n - 1 : 2 * n);
  const bytes = Uint8Array.from([1, 0, 0, ...v(2), ...z(160), ...z(0), ...z(0), ...z(14400), 0, ...v(3), ...z(3200), ...z(3200), ...z(-1600), ...z(0), ...z(0), ...z(-800), 0]);
  const roads = unpackRoads(bytes);
  assert.deepEqual(roads.map((r) => [r.kind, ...r.points]), [[2, 160, 0, 160, 14400], [3, 3200, 3200, 1600, 3200, 1600, 2400]]);
  assert.throws(() => unpackRoads(bytes.subarray(0, 9))); assert.throws(() => unpackRoads(Uint8Array.of(2)));
  const M = roadMap([{ i: 0, j: 0, roads }], SIDE, 23.1, 30.9), row = 2000, tx = 23.1 / 4;
  let width = 0; for (let x = 0; x < 200; x++) width += M.levels[0][row * M.size + x] / 255 * tx;
  assert.ok(Math.abs(width - 8.4) < 0.5, `${width} m`);
  const across = [798, 799, 800, 801].reduce((n, r) => n + M.levels[0][r * M.size + 600], 0) / 255 * 30.9 / 4; assert.ok(Math.abs(across - 6.4) < 0.7, `${across} m`);
  assert.equal(M.levels[0][800 * M.size + 380], 0); assert.equal(M.levels[1].length, (M.size / 2) ** 2);
});

test("houses stand along the roads of a town, off the road and off each other, and the same ones in the next square", async () => {
  const { placeHouses, HOUSE_FLOATS } = await import("../web/lab/hero/data/houses.js"), { roadMap } = await import("../web/lab/hero/data/road-map.js");
  const mx = 23.1, mz = 30.9, line = (i) => [{ kind: 3, points: Int32Array.of(0, 0, 9000, 3000, 9000, 9000) }, { kind: 1, points: Int32Array.of(0, 9000, 14400, 9000) }];
  const at = (south, west, i, j) => { const lines = [{ i, j, roads: line() }], map = roadMap(lines, SIDE, mx, mz).levels[0]; return { map, H: placeHouses({ lines, map, side: SIDE, built: (a) => a - i > 100, ground: () => 7, south, west, mx, mz }) }; };
  const { H, map } = at(147600, -264600, 0, 0), h = (k, H_ = H) => H_.data.subarray(k * HOUSE_FLOATS, (k + 1) * HOUSE_FLOATS);
  assert.ok(H.count > 300, `${H.count}`); assert.equal(H.starts.at(-1), H.count);
  for (let k = 0; k < H.count; k++) {
    const [x, y, z, , half, deep, wall, roof] = h(k); assert.equal(y, 7); assert.ok(-z > 100 * mz - 40 && half > 5 && deep > 3.9 && wall > 2 && roof >= 0);
    assert.equal(map[Math.floor(-z / mz * 4) * SIDE * 4 + Math.floor(x / mx * 4)], 0);
    for (let m = k + 1; m < H.count; m++) assert.ok(Math.hypot(x - h(m)[0], z - h(m)[2]) > 9);
  }
  // The square 96 cells further north and 48 east: what both hold is the same.
  const B = at(147600 + 96, -264600 + 48, -96, -48).H, seen = new Map(Array.from({ length: B.count }, (_, k) => { const q = h(k, B); return [Math.round(q[0] + 48 * mx) + "," + Math.round(q[2] - 96 * mz), q]; }));
  let same = 0, of = 0; for (let k = 0; k < H.count; k++) { const q = h(k); if (q[0] < 60 * mx || -q[2] < 110 * mz) continue; of++; const o = [0, 1, -1].flatMap((a) => [0, 1, -1].map((b) => seen.get((Math.round(q[0]) + a) + "," + (Math.round(q[2]) + b)))).find(Boolean); if (o && Math.abs(o[3] - q[3]) < 1e-3 && o[4] === q[4]) same++; }
  assert.ok(same > 0.97 * of, `${same} of ${of}`);
});

test("other land comes in between two whole frames, and only what was never drawn before counts as new", async () => {
  const was = globalThis.fetch; globalThis.fetch = async (u) => { try { return new Response(await fetchBytes(u)); } catch { return new Response(null, { status: 404 }); } };
  for (const k of ["GPUBufferUsage", "GPUTextureUsage"]) globalThis[k] ??= {};
  try {
    const device = { createBuffer: () => ({}), createSampler: () => ({}), createShaderModule: () => ({}) }, parts = new Set(), log = [];
    const world = { made: null, terrain: {}, fine: {}, canopy: {}, landcover: {}, water: {}, imagery: {}, manifest: { terrain: { south: 40.95, west: -73.85, north: 41.2, east: -73.6 }, airports: [] } }, frame = setOrigin(makeFrame(FRAME_HPN.lat0, FRAME_HPN.lon0));
    let sending = false;     // whether a frame is still going over in pieces
    const follow = createFollow({ world, frame, opts: { country }, base: "", MODS: [], clouds: {}, objects: {}, jobs: [], device, parts, caughtUp: async () => { log.push(["drawn", [...parts].join()]); },
      terrain: { setRegion() { log.push(["land", sending, [...parts].join()]); }, dropPhoto() {} }, rebuilding: () => sending, eyeNow: () => [0, 0, 0], cut() {}, dropped() {}, arrived: (fresh) => log.push(["arrived", fresh]) });
    const until = async (f) => { for (let n = 0; n < 2000 && !f(); n++) await new Promise((r) => setTimeout(r, 5)); assert.ok(f()); };
    follow(41.1, -73.72, 0); assert.ok(!follow.coming(), "well inside the first land nothing comes");
    sending = true; follow(41.19, -73.72, 1); assert.ok(follow.coming(), "not looked at while a frame is going over: the page isn't settled, and draws another"); assert.equal(log.length, 0);
    sending = false; follow(41.19, -73.72, 1); assert.ok(follow.coming());
    sending = true; await new Promise((r) => setTimeout(r, 1500)); assert.deepEqual(log, [], "it is made, and waits");
    sending = false; await until(() => !follow.coming());
    assert.deepEqual(log, [["land", false, "land"], ["arrived", true], ["drawn", "land"]]); assert.equal(parts.size, 0);
    log.length = 0; follow(41.26, -73.72, 2); await until(() => !follow.coming());
    assert.deepEqual(log.map((e) => e[1]), [false, false, "land"], "the next square is drawn with what is there already");
  } finally { globalThis.fetch = was; }
});
