import { test } from "node:test";
import assert from "node:assert/strict";
import { coverWindow } from "../web/lab/hero/veg/cover-window.js";

test("cached grass matches a full raster through turns, tile seams, negative origins and teleports", () => {
  let fills = 0;
  function fill(bytes, x, z, side) {
    fills++;
    for (let j = 0; j < side; j++) for (let i = 0; i < side; i++) {
      const k = 4 * (j * side + i);
      bytes[k] = (x + i) * 13 + z + j;
      bytes[k + 1] = (z + j) * 17 - x - i;
      bytes[k + 2] = (x + i) ^ (z + j);
      bytes[k + 3] = 255;
    }
  }
  const size = 512, grid = coverWindow(size, fill), expected = new Uint8Array(grid.output.length);
  for (const [x,z] of [[0,0],[-136,24],[-152,160],[16,104],[12800,-9600],[-136,24]]) {
    for (let i = 0; i < 75; i++) grid.warm(x, z);
    const before = fills;
    grid.read(x - 256, z - 256);
    assert.equal(fills, before, "budgeted warm-up covered the full window");
    fill(expected, x - 256, z - 256, size);
    assert.deepEqual(grid.output, expected);
  }
  grid.read(-18160, 240);
  fill(expected, -18160, 240, size);
  assert.deepEqual(grid.output, expected);
});
