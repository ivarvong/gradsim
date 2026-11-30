// The fine terrain's level of detail (web/gfx/cdlod.js) and its fit to the scene.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { localFrame, parseTile } from "../web/world.js";
import { gl3 } from "../web/render.js";
import { quadtree, lodRanges, selectNodes, nodeGrid, gridToScene, residualWeight } from "../web/gfx/cdlod.js";

const dir = new URL("../web/world/", import.meta.url);
const world = JSON.parse(readFileSync(new URL("world.json", dir), "utf8"));
const bytes = readFileSync(new URL(readdirSync(dir).find((f) => f.endsWith(".simtile.bin")), dir));
const tile = parseTile(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
const R = world.fine_terrain.region_nodes;

test("the quadtree covers the fine region exactly, with leaves at the data's spacing", () => {
  const t = quadtree(R, 1.5, 18);
  assert.equal(t.levels, 8);
  assert.equal(world.fine_terrain.per_node, 12);
  assert.equal(t.leaf / t.quads * world.fine_terrain.per_node, 1, "a leaf's vertex is one fine sample");
});

test("selection tiles the region without gaps or overlaps, finest under the eye", () => {
  const t = quadtree(R, 1.5, 18), ranges = lodRanges(t.levels);
  const metres = [tile.step * 110950, tile.step * 111320 * Math.cos(41.07 * Math.PI / 180)];
  for (const eye of [{ i: R.i0 + 96, j: R.j0 + 96, h: 2 }, { i: R.i0 + 10, j: R.j0 + 150, h: 300 }, { i: R.i0 - 100, j: R.j0 - 50, h: 1000 }]) {
    const nodes = selectNodes(t, eye, metres, ranges);
    const area = nodes.reduce((a, n) => a + n.size * n.size, 0);
    assert.ok(Math.abs(area - t.size * t.size) < 1e-6, `area ${area}`);
    const under = nodes.find((n) => eye.i >= n.i && eye.i < n.i + n.size && eye.j >= n.j && eye.j < n.j + n.size);
    if (under && eye.h < 10) assert.equal(under.level, 0);
    // Neighbouring levels differ by at most one (the morph needs it).
    for (const a of nodes) for (const b of nodes) {
      const touch = a.i <= b.i + b.size && b.i <= a.i + a.size && a.j <= b.j + b.size && b.j <= a.j + a.size;
      if (touch) assert.ok(Math.abs(a.level - b.level) <= 1, `levels ${a.level} and ${b.level} touch`);
    }
  }
});

test("the grid-to-scene map is within a centimetre over the region", () => {
  const e = world.airports[0].runways[1].ends[0];
  const frame = localFrame(e.lat, e.lon, tile.ground(e.lat, e.lon).height);
  const fit = gridToScene(R, (i, j) => { const p = gl3(frame.toNed(tile.south + i * tile.step, tile.west + j * tile.step, 0)); return [p[0], p[2]]; });
  assert.ok(fit.error < 0.01, `${fit.error} m`);
});

test("the node grid has a skirt and the residual weight is 0 at the region's edge and on blocked nodes", () => {
  const g = nodeGrid(18);
  assert.equal(g.vertices.length / 3, 19 * 19 + 4 * 18);
  const t = quadtree(R, 1.5, 18);
  const w = residualWeight(t, tile.rows, tile.cols, (i, j) => i === R.i0 + 96 && j === R.j0 + 96);
  const n = t.size + 1;
  assert.equal(w[0], 0); assert.equal(w[96 * n + 96], 0); assert.equal(w[50 * n + 50], 255);
});
