import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { catalogFromWorld, parseScene } from "../web/scene.js";
import { wantsHero } from "../web/gfx/flight-renderer.js";

const read = name => JSON.parse(readFileSync(new URL("../web/world/" + name, import.meta.url)));
const catalog = catalogFromWorld(read("regions.json"), read("world.json").ephemeris);
function choose(extra, device = "desktop", hash = "") {
  const search = "?mode=flight" + extra;
  const result = parseScene(search, catalog);
  assert.ok(result.ok, search);
  return wantsHero(result.scene, device, new URLSearchParams(search), hash);
}

test("Westchester desktop flights use WebGPU for the runway and approach", () => {
  for (const q of ["", "&start=final", "&view=chase&tier=high"]) assert.equal(choose(q), true);
});
test("WebGL remains available for scenes with features the new renderer lacks", () => {
  for (const q of ["&place=kbab", "&vehicle=sr71", "&wet=1", "&wx=KHPN", "&mission=airwork",
    "&hide=clouds", "&tier=low", "&quality=medium", "&bench=1", "&r=1"]) assert.equal(choose(q), false, q);
  assert.equal(choose("", "desktop", "#c=checkride"), false);
  for (const device of ["phone", "tablet"]) assert.equal(choose("", device), false);
  assert.equal(choose("&r=2", "phone"), true);
});
