import test from "node:test";
import assert from "node:assert/strict";
import { bakeContact } from "../web/lab/hero/aircraft/geom/contact.js";
import { buildData } from "../web/lab/hero/aircraft/c172/build.js";
import { packCockpit, FINISH } from "../web/aircraft/c172-batches.js";
import { packVertices, VERT_BYTES } from "../web/lab/hero/aircraft/geom/pack.js";
import { WL } from "../web/lab/hero/aircraft/c172/lines.js";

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

test("both renderers receive the same contact data, while glass, dial artwork and controls stay independent", () => {
  const data = buildData({ detail: 0.25, only: "^(panel|cabin|controls)$" });
  const packed = packCockpit(data);
  const byName = name => data.parts.find(p => p.name === name);
  const material = name => data.materials.findIndex(m => m.name === name);
  assert.equal(packed.materials[material("ctlGrip") * 8 + 6], FINISH.grip);
  let base = 0;
  for (const part of data.parts) {
    const gpu = new Uint8Array(packVertices(part.positions, part.normals, part.uvs, part.ids));
    let peak = 0;
    for (let i = VERT_BYTES - 4; i < gpu.length; i += VERT_BYTES) {
      const k = gpu[i + 3];
      assert.equal(packed.vertices[base + i + 1], 255 - k);
      if (part.transparent || data.materials[gpu[i]].kind === "art") assert.equal(k, 0);
      peak = Math.max(peak, k);
    }
    if (["panel", "cabin", "doorLTrim", "doorRTrim"].includes(part.name)) assert.ok(peak > 40, part.name);
    if (part.anim && !part.name.endsWith("Trim")) assert.equal(peak, 0);
    base += gpu.length;
  }
  // The pull is above the cushion on both doors. Inward and forward define
  // opposite local vertical directions on the left and right wall frames.
  for (const name of ["doorLTrim", "doorRTrim"]) {
    const p = byName(name);
    let top = -Infinity;
    for (let i = 0; i < p.positions.length / 3; i++) {
      if (p.ids[i * 4] === material("cabVinyl")) top = Math.max(top, WL(p.positions[i * 3 + 1]));
    }
    assert.ok(top > 5.5 && top < 6.8, name + " pull height " + top);
  }
});
