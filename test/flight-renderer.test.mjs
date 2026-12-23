import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { catalogFromWorld, parseScene, SCENARIOS } from "../web/scene.js";
import { wantsHero, sceneryWind } from "../web/gfx/flight-renderer.js";

const read = name => JSON.parse(readFileSync(new URL("../web/world/" + name, import.meta.url)));
const catalog = catalogFromWorld(read("regions.json"), read("world.json").ephemeris);
function choose(extra, device = "desktop", hash = "") {
  const search = "?mode=flight" + extra;
  const result = parseScene(search, catalog);
  assert.ok(result.ok, search);
  return wantsHero(result.scene, device, new URLSearchParams(search), hash);
}

test("Westchester desktop flights use WebGPU for the runway and approach", () => {
  for (const q of ["", "&start=final", "&view=chase&tier=high", "&hide=clouds", "&scenario=xwind", "&scenario=gusty"]) assert.equal(choose(q), true);
});
test("WebGL remains available for scenes with features the new renderer lacks", () => {
  for (const q of ["&place=kbab", "&vehicle=sr71", "&wet=1", "&wx=KHPN", "&mission=airwork",
    "&hide=water", "&tier=low", "&quality=medium", "&bench=1", "&r=1"]) assert.equal(choose(q), false, q);
  assert.equal(choose("", "desktop", "#c=checkride"), false);
  for (const device of ["phone", "tablet"]) assert.equal(choose("", device), false);
  assert.equal(choose("&r=2", "phone"), true);
  // The SR-71 draws in WebGPU when asked, and only then.
  assert.equal(choose("&vehicle=sr71&r=2"), true);
  assert.equal(choose("&vehicle=sr71&r=1"), false);
});

test("scenery follows the same preset wind as the aircraft, including a reset to calm", () => {
  const wind = id => sceneryWind(SCENARIOS.find(sc => sc.id === id).text);
  const knot = 1852 / 3600;
  assert.deepEqual(wind("xwind"), { surface: { dir: 250, speed: 10 * knot, gust: 0 }, aloft: [270, 15 * knot] });
  assert.deepEqual(wind("gusty"), { surface: { dir: 250, speed: 15 * knot, gust: 0.4 }, aloft: [270, 22 * knot] });
  assert.deepEqual(wind("calm"), { surface: { dir: 0, speed: 0, gust: 0 }, aloft: [0, 0] });
});
