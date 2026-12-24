// The WebGPU renderer after sunset: whose panel is lit.
import { test } from "node:test";
import assert from "node:assert/strict";
import { aircraftLights } from "../web/lab/hero/renderer.js";

test("the SR-71's panel is lit at dusk: it has no electrical model, so 0 V is no reading", () => {
  assert.equal(aircraftLights("sr71", 0, -6, false).panel, 1);
  assert.equal(aircraftLights("sr71", 0, 30, false).panel, 0, "dark by day");
  assert.notEqual(aircraftLights("sr71", 0, -6, false).nav, false);
});

test("the Cessna's lamps still die with its bus", () => {
  assert.deepEqual(aircraftLights("c172", 0, -6, true), { landing: false, nav: false, strobe: false, beacon: false, panel: 0 });
  assert.deepEqual(aircraftLights("c172", 28, -6, true), { landing: true, panel: 1 });
});
