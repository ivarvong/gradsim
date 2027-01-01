// The land made on the way between the baked regions (web/lab/hero/data/made.js) and W's origin that goes along with it (data/frame.js).
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { COUNTRY } from "../web/files.js";
import { buildMade, squareAt, left, unpackCover, SIDE, STEP } from "../web/lab/hero/data/made.js";
import { makeFrame, moveOrigin, setOrigin, toW, FRAME_HPN } from "../web/lab/hero/data/frame.js";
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
