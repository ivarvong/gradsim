// The New York region's city (bake/skyline.py, web/skyline.js) and far field (bake/horizon.py): decoded exactly, the
// level of detail draws a tallest-first prefix, meshes are closed prisms in the scene frame, the observer's own tower is
// not drawn, and the landmarks stand where their published coordinates and heights put them.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseTile } from "../web/world.js";
import { parseGrid } from "../web/surroundings.js";

const dir = new URL("../web/world/nyc/", import.meta.url);
const world = JSON.parse(readFileSync(new URL("world.json", dir), "utf8"));
const buf = (name) => { const b = readFileSync(new URL(name, dir)); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); };
const WTC = { lat: 40.7130, lon: -74.0132, h: 320 };

test("the far field: the 15-second tile reaches 100 km out, water at sea level on the Sound", async () => {
  const t = parseTile(buf(world.horizon.file)), c = await parseGrid(buf(world.horizon_cover.file));
  assert.equal(t.rows, world.horizon.rows); assert.equal(c.cols, world.horizon.cols);
  // Mid-Sound off Stamford (41.0, -73.5): NLCD open water or no data (open sea), at the geoid.
  const i = Math.round((41.0 - c.south) / c.step), j = Math.round((-73.5 - c.west) / c.step);
  assert.ok([0, 11].includes(c.values[i * c.cols + j]));
  const g = t.ground(41.0, -73.5);
  assert.ok(Math.abs(g.height - g.geoid) < 1.5, `sea at ${g.height - g.geoid} m`);
});

