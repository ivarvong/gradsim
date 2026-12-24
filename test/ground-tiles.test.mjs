// Which tiles of the ground's photograph are held (lab/hero/world/ground-tiles.js wantedTiles): as sharp as the shader reads them, the
// ground under the nose first, and never a tile the pyramid does not have.
import test from "node:test";
import assert from "node:assert/strict";
import { wantedTiles } from "../web/lab/hero/world/ground-tiles.js";

const grid = { contentW: 240, levels: 9 }, region = [-14000, -10500, 14000, 10500], pixel = 0.0009;
const at = (key) => { const k = key >> 16, x = key & 255, r = (1 << k) - 1 - ((key >> 8) & 255); return { k, x, r }; };
const view = (agl) => ({ eye: [310, agl + 20, -170], ground: 20, pixel });

test("the finest tile held anywhere has texels no larger than the pixel there, down to the photograph's own", () => {
  for (const agl of [15, 300, 1200, 4000]) {
    const held = new Set(wantedTiles(view(agl), grid, region, { budget: 1e6 }));
    for (const d of [0, 40, 400, 1500, 6000]) {
      const x = 310 + d, z = -170, fp = pixel * Math.hypot(d, agl), k = Math.min(8, Math.max(0, Math.ceil(Math.log2(28000 / 240 / fp))));   // terrain.js photoAt
      const n = 1 << k, col = Math.floor((x - region[0]) / 28000 * n), row = Math.floor((z - region[1]) / 21000 * n);
      assert.ok(held.has((k << 16) | ((n - 1 - row) << 8) | col), `${agl} m up, ${d} m out: level ${k}`);
    }
  }
});

test("over budget: every tile's parent is kept before it, and the ground under the nose keeps its sharpness", () => {
  const list = wantedTiles(view(120), grid, region, { budget: 144 }), seen = new Set();
  assert.equal(list.length, 144);
  for (const key of list) { const { k, x, r } = at(key); if (k) assert.ok(seen.has(`${k - 1}/${x >> 1}/${r >> 1}`), `${k}/${x}/${r} before its parent`); seen.add(`${k}/${x}/${r}`); }
  assert.ok(list.some((key) => { const { k, x, r } = at(key); return k === 8 && x === Math.floor((310 + 14000) / 28000 * 256) && r === Math.floor((-170 + 10500) / 21000 * 256); }), "level 8 under the eye");
});

test("tiles the pyramid lacks take no place in the list", () => {
  const has = (key) => key >> 16 < 7, list = wantedTiles(view(120), grid, region, { budget: 300, has });
  assert.ok(list.every(has)); assert.equal(list.length, Math.min(300, wantedTiles(view(120), grid, region, { budget: 1e6 }).filter(has).length));
});
