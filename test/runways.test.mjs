// The runway pass's placement of runway-frame points, against the FAA runway ends and the baked terrain.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { localFrame, parseTile, runwayEnd } from "../web/world.js";
import { runwayPlacer, gl3 } from "../web/render.js";

const dir = new URL("../web/world/", import.meta.url);
const world = JSON.parse(readFileSync(new URL("world.json", dir), "utf8"));
const bytes = readFileSync(new URL(readdirSync(dir).find((f) => f.endsWith(".simtile.bin")), dir));
const tile = parseTile(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));

test("the runway a pilot lands on runs from the FAA's threshold for 16 to the one for 34, on the ground", () => {
  const { runway, end, other } = runwayEnd(world, "HPN", "16");
  const frame = localFrame(end.lat, end.lon, tile.ground(end.lat, end.lon).height);
  const placer = runwayPlacer(tile, frame, runway);
  for (const [s, e] of [[0, end], [placer.length, other]]) {
    const want = gl3(frame.toNed(e.lat, e.lon, tile.ground(e.lat, e.lon).height));
    placer.at(s, 0, 0).forEach((v, i) => assert.ok(Math.abs(v - want[i]) < 0.05, `runway ${e.id} axis ${i}: ${v} vs ${want[i]}`));
  }
  // Right of the centreline, facing from 16 towards 34 (south-south-east), is west-south-west: negative x in the scene.
  const right = placer.at(placer.length / 2, 22.86, 0), left = placer.at(placer.length / 2, -22.86, 0);
  assert.ok(right[0] < left[0] && Math.abs(Math.hypot(right[0] - left[0], right[2] - left[2]) - 45.72) < 0.05, "150 ft wide");
});
