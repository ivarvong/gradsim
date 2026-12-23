// The WebGPU airport pavement (web/lab/hero/world/airport-pavement.js) on the drawn ground, and what its surface is made of.
import { test } from "node:test";
import assert from "node:assert/strict";
import { pavementHeights, laidSurface } from "../web/lab/hero/world/airport-pavement.js";
import { CLIP_S0 } from "../web/lab/hero/terrain.js";

test("the drawn ground never stands through the pavement, wherever the map's grid starts", () => {
  // A slope with single high lidar points of 0.15 m on the terrain's posts, every 20 m: what a sample a metre off misses.
  const bump = (i, j) => (i % 20 === 0 && j % 20 === 0 ? 0.15 : 0);
  const groundAt = (x, z) => { const i = Math.floor(x), j = Math.floor(z), u = x - i, v = z - j; return x * 0.01 + (bump(i, j) * (1 - u) + bump(i + 1, j) * u) * (1 - v) + (bump(i, j + 1) * (1 - u) + bump(i + 1, j + 1) * u) * v; };
  for (const x0 of [-907, -906, 0]) {
    const m = pavementHeights({ x0, z0: -1200, texel: 1, w: 121, h: 121 }, () => -8, groundAt), s = CLIP_S0; let worst = -Infinity;
    for (let z = -1194; z < -1090; z += s) for (let x = Math.ceil((x0 + 6) / s) * s; x < x0 + 110; x += s) {
      const a = groundAt(x, z), b = groundAt(x + s, z), c = groundAt(x, z + s), d = groundAt(x + s, z + s);
      for (let v = 0; v < 1; v += 0.25) for (let u = 0; u < 1; u += 0.25) worst = Math.max(worst, (u + v <= 1 ? a + (b - a) * u + (c - a) * v : d + (c - d) * (1 - u) + (b - d) * (1 - v)) - m.surfaceY(x + u * s, z + v * s));
    }
    assert.ok(worst < 0.03, `grid from ${x0}: ground ${worst.toFixed(3)} m above the mesh (its lift is 0.03 m)`);
  }
});

test("a runway's surface is the record's, not what the photograph makes of its paint", () => {
  const runways = [{ id: "16/34", length: 6500, surface: "asphalt" }, { id: "11/29", length: 4400, surface: "concrete" }];
  const laid = (kind, name) => laidSurface({ kind, name }, runways);
  assert.equal(laid("runway", "16/34"), "asphalt"); assert.equal(laid("runway", "11/29"), "concrete");
  assert.equal(laid("stopway", "34"), "asphalt"); assert.equal(laid("stopway", "29"), "concrete");
  assert.equal(laid("stopway", ""), "asphalt", "an unnamed one goes with the longest runway");
  assert.equal(laid("taxiway", "A"), null); assert.equal(laid("apron", "NORTH"), null);
});
