// The WebGPU renderer after sunset: whose panel is lit, and how bright the lit streets may be drawn.
import { test } from "node:test";
import assert from "node:assert/strict";
import { aircraftLights } from "../web/lab/hero/renderer.js";
import { POOL, poolGain } from "../web/lab/hero/world/lamps.js";

test("the SR-71's panel is lit at dusk: it has no electrical model, so 0 V is no reading", () => {
  assert.equal(aircraftLights("sr71", 0, -6, false).panel, 1);
  assert.equal(aircraftLights("sr71", 0, 30, false).panel, 0, "dark by day");
  assert.notEqual(aircraftLights("sr71", 0, -6, false).nav, false);
});

test("the Cessna's lamps still die with its bus", () => {
  assert.deepEqual(aircraftLights("c172", 0, -6, true), { landing: false, nav: false, strobe: false, beacon: false, panel: 0 });
  assert.deepEqual(aircraftLights("c172", 28, -6, true), { landing: true, panel: 1 });
});

test("lit streets are held below display white at night, and are untouched by day", () => {
  for (const ex of [5e-5, 2e-3, 0.016]) assert.equal(poolGain(ex), 1, `exposure ${ex}`);
  let last = 0;
  for (const ex of [0.01, 0.1, 0.3, 1, 5, 20]) {
    const shown = POOL.luminance * ex * poolGain(ex);
    assert.ok(shown <= POOL.shown + 1e-9 && shown >= last - 1e-9, `exposure ${ex}: ${shown}`); last = shown;
  }
});
