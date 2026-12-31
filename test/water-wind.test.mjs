// The lee and the fetch on the water are the wind's. A sea made for one wind and flown in another was made twice, the second time in one piece on
// the page's thread just after Fly: at a computer's size most of the longest freeze of a start (tools/flight_startup.py).
import test from "node:test";
import assert from "node:assert/strict";
import { KINDS } from "../web/gfx/jobkinds.js";
import { createEnv } from "../web/lab/hero/world/env.js";
import { uploadWaterField, windField, windFieldBeside } from "../web/lab/hero/world/water-data.js";
import { seaFor } from "../web/lab/hero/world/water-waves.js";

globalThis.GPUTextureUsage ??= { COPY_SRC: 1, COPY_DST: 2, TEXTURE_BINDING: 4, STORAGE_BINDING: 8, RENDER_ATTACHMENT: 16 };
const n = 256, dx = 16, at = (f) => ({ at: (k) => f((k % n) * dx, Math.floor(k / n) * dx) });
const shoreOf = (x, z) => 900 - Math.hypot(x - 2000, z - 2100);   // a round lake
const node = { x0: 0, z0: 0, dx: 1024, dz: 1024, cols: 5, rows: 5, type: new Uint8Array(25).fill(1), D: new Float32Array(25).fill(9) };
const field = { size: n, x0: 0, z0: 0, dx, dz: dx, bounds: [0, 0, n * dx, n * dx], far: null, node, shore: at(shoreOf), level: at(() => 100), depth: at((x, z) => Math.max(0, shoreOf(x, z) / 100)) };
const terrain = { x0: 0, z0: 0, dx: 64, dz: 64, cols: 65, rows: 65, heights: Float32Array.from({ length: 65 * 65 }, (_, k) => 104 + 30 * Math.abs(Math.sin(k * 0.7))) };

test("the wind's grid is the same whether it is made at once or a few milliseconds a frame", async () => {
  let asked = 0; const turn = () => (asked++, Promise.resolve());
  for (const dir of [0, 250]) {
    const { ms: _, ...whole } = windField(field, { terrain }, dir), { ms: __, ...beside } = await windFieldBeside(turn, field, { terrain }, dir);
    assert.deepEqual(beside, whole);
    assert.ok(whole.fetch.some((f) => f < 60000 && f > 100), "a lake has a fetch");
  }
  assert.ok(asked >= 2 * (n / 4 / 16), "it stops to ask at least every sixteen rows: " + asked);
  assert.notDeepEqual(windField(field, { terrain }, 0).fetch, windField(field, { terrain }, 90).fetch, "another wind, another fetch");
});

test("a changed wind reaches the water's textures in pieces, the same bytes as in one", async () => {
  const run = async (turn) => {
    const writes = [], device = { createTexture: ({ label }) => ({ label, createView: () => label }), createCommandEncoder: () => ({ finish() {} }),
      queue: { writeTexture: ({ texture, origin }, data) => writes.push([texture.label, origin?.[1] ?? 0, [...new Uint8Array(data.buffer.slice(0))].reduce((h, b) => (h * 31 + b) | 0, 7)]), submit() {} } };
    const up = await uploadWaterField({ device }, { prepare: async () => {}, encode() {} }, field, windField(field, { terrain }, 250), turn), first = writes.splice(0);
    await up.setWind(windField(field, { terrain }, 0), turn);
    return { first, second: writes };
  };
  let asked = 0; const whole = await run(() => null), pieces = await run(() => (asked++, Promise.resolve()));
  assert.deepEqual(pieces, whole);
  assert.notDeepEqual(whole.first, whole.second);
  assert.ok(whole.second.length >= n / 32, "bands of the field");
  assert.ok(asked >= 2 * (n / 32 + n / 4 / 32), "and a stop after each: " + asked);
});

test("the scenery starts with the flight's own wind, the address's first, and its worker makes that wind's sea", async () => {
  const wind = { dir: 0, speed: 0, gust: 0 }, env = (search, extra) => createEnv({ Q: new URLSearchParams(search), ...extra }).wind;
  assert.deepEqual(env("", { wind }), wind);
  assert.deepEqual(env("wind=90,7,0.5", { wind }), { dir: 90, speed: 7, gust: 0.5 });
  assert.deepEqual(env("", {}), { dir: 250, speed: 4, gust: 0.35 });
  const a = await KINDS.sea(6), b = seaFor(6);
  assert.equal(a.U, 6); assert.deepEqual(a.lut, b.lut); assert.deepEqual(a.spec.data, b.spec.data);
});
