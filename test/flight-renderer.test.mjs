import { test } from "node:test";
import assert from "node:assert/strict";
import { SCENARIOS } from "../web/scene.js";
import { heroSky, sceneryWind } from "../web/gfx/flight-renderer.js";

test("scenery follows the same preset wind as the aircraft, including a reset to calm", () => {
  const wind = id => sceneryWind(SCENARIOS.find(sc => sc.id === id).text);
  const knot = 1852 / 3600;
  assert.deepEqual(wind("xwind"), { surface: { dir: 250, speed: 10 * knot, gust: 0 }, aloft: [270, 15 * knot] });
  assert.deepEqual(wind("gusty"), { surface: { dir: 250, speed: 15 * knot, gust: 0.4 }, aloft: [270, 22 * knot] });
  assert.deepEqual(wind("calm"), { surface: { dir: 0, speed: 0, gust: 0 }, aloft: [0, 0] });
});
