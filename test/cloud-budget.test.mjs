// The clouds' work a frame (web/lab/hero/clouds): the quality steps, the uniform block both sides agree on, and the
// shadow maps' strips.
import test from "node:test";
import assert from "node:assert/strict";
import { CLOUD_TIERS, CU_FLOATS, SHADOW_N, SHADOW_SLICES, WGSL } from "../web/lab/hero/clouds/index.js";

const rays = (t) => 1 / CLOUD_TIERS[t].div ** 2;

test("each quality step marches no more rays and no more steps than the one above it", () => {
  const order = ["ultra", "high", "medium", "low"].map((t) => CLOUD_TIERS[t]);
  for (let k = 1; k < order.length; k++) {
    const a = order[k - 1], b = order[k];
    assert.ok(b.div >= a.div && b.steps <= a.steps && b.lightSteps <= a.lightSteps && b.skin <= a.skin);
  }
  // With the render scale each comes with (renderer.js tierScale).
  const work = (t, scale) => rays(t) * scale ** 2 * CLOUD_TIERS[t].steps;
  assert.ok(work("medium", 0.8) <= 0.55 * work("high", 1) && work("low", 0.55) <= 0.15 * work("high", 1));
  // The resolve's dither sequences exist for 2 x 2 and 4 x 4 pixels a march texel only (RESOLVE_FS subOff).
  for (const t of order) assert.ok(t.hf === 2 || t.hf === 4);
});

test("the cloud uniform block is as long in WGSL as the array that fills it", () => {
  const body = /struct CloudU \{([\s\S]*?)\n\}/.exec(WGSL.march)[1].replace(/\/\/.*$/gm, "");
  let floats = 0;
  for (const m of body.matchAll(/:\s*(vec4f|array<vec4f,\s*(\d+)>)/g)) floats += 4 * Number(m[2] ?? 1);
  assert.equal(floats, CU_FLOATS);
});

test("the shadow maps' strips are whole workgroups and cover the map", () => {
  const rows = SHADOW_N / SHADOW_SLICES;
  assert.equal(rows % 8, 0);
  assert.equal(rows * SHADOW_SLICES, SHADOW_N);
  assert.ok(SHADOW_SLICES >= 64);
});

test("a shadow map takes over texels of the one before it only from inside that map", () => {
  assert.match(WGSL.shadow, /all\(was >= vec2i\(0\)\) && all\(was < vec2i\(1024\)\)/);
});
