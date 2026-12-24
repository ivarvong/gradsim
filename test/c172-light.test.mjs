import test from "node:test";
import assert from "node:assert/strict";
import { bakeContact } from "../web/lab/hero/aircraft/geom/contact.js";

test("a nearby fitting masks diffuse light, on either wall, without shadowing a coplanar receiver", () => {
  for (const sign of [-1, 1]) {
    const plane = (z, x, r, mat) => ({
      positions: Float32Array.of(x - r, -r, z, x + r, -r, z, x + r, r, z, x - r, r, z),
      indices: [0, 1, 2, 0, 2, 3],
      normals: Float32Array.from(Array(4).fill([0, 0, sign]).flat()),
      ids: Uint8Array.from(Array(4).fill([mat, 255, 0, 0]).flat()),
    });
    const receiver = plane(0, 0, 0.01, 1);
    const bake = obstruction => bakeContact([receiver, obstruction], [0, 1, 2], sign, [-0.1, 0.1, -0.1, 0.1, -0.05, 0.05], new Set([1]));
    bake(plane(0, 0, 0.07, 1));
    assert.equal(receiver.ids[3], 0);
    bake(plane(-sign * 0.01, 0, 0.05, 2));
    assert.equal(receiver.ids[3], 0);
    const fitting = plane(sign * 0.012, -0.028, 0.016, 2);
    bake(fitting);
    assert.ok(receiver.ids[3] > 30);
    assert.ok(receiver.ids[3] > receiver.ids[7]);
    assert.equal(fitting.ids[3], 0);
    const once = receiver.ids.slice();
    bake(fitting);
    assert.deepEqual(receiver.ids, once);
  }
});


test("a lamp outside does not light the cabin through its walls", async () => {
  const { WGSL } = await import("../web/lab/hero/world/lamps.js"), { MAT } = await import("../web/lab/hero/lighting.js");
  assert.match(WGSL.volume, new RegExp(`matId == ${MAT.cabin} \\|\\| .*matId == ${MAT.emissive} && length\\(rel\\) < 2\\.5.*discard; \\}`));
});
