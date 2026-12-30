// The boxes and the merged polygon buildings of web/lab/hero/scenery.js: an airport whose world has no polygon buildings
// (KBAB, KBKL and KJAC) records no draw for them. An empty draw paints nothing and Chrome writes a warning about it.
import test from "node:test";
import assert from "node:assert/strict";
import { createScenery } from "../web/lab/hero/scenery.js";

for (const k of ["GPUBufferUsage", "GPUShaderStage", "GPUTextureUsage", "GPUColorWrite"]) globalThis[k] ??= new Proxy({}, { get: () => 1 });
const thing = () => new Proxy(function () {}, { get: (t, k) => (k === "then" ? undefined : k === "features" ? new Set() : k === "messages" ? [] : k === Symbol.iterator ? undefined : thing()), apply: () => thing() });
const device = new Proxy({}, { get: (t, k) => (k === "features" ? new Set() : k === "limits" ? {} : k === "createShaderModule" ? () => ({ getCompilationInfo: async () => ({ messages: [] }) })
  : k === "popErrorScope" ? async () => null : /Async$/.test(String(k)) ? async () => ({}) : k === "queue" ? { writeBuffer() {} } : () => ({})) });
const gpu = { device, features: new Set() };
const world = (triangles) => ({ trees: {}, buildings: {
  rects: { instances: new Float32Array(12), colours: new Uint8Array(4), chunks: [{ bounds: [-5, -5, 0, 5, 5, 5], first: 0, count: 1 }] },
  polygons: { positions: new Float32Array(9), colours: new Uint8Array(12), flags: new Uint8Array(3), indices: new Uint32Array(3 * triangles) } } });
const draws = async (triangles) => {
  const s = await createScenery(gpu, {}, [{}], world(triangles), ["rgba8unorm"], 1, { trees: false }), out = { main: [], shadow: [] };
  const pass = (list) => ({ setBindGroup() {}, setPipeline() {}, setVertexBuffer() {}, setIndexBuffer() {}, drawIndexed: (...a) => list.push(a) });
  s.draw(pass(out.main), [0, 0, 0], null); s.drawShadow(pass(out.shadow), 0, [0, 0, 0], 100, [0, 0, 1]);
  return out;
};

test("a world with polygon buildings draws the boxes and the polygons, in the picture and in the shadow", async () => {
  const d = await draws(1);
  for (const k of ["main", "shadow"]) { assert.equal(d[k].length, 2, k); assert.equal(d[k][1][0], 3, k); }
});
test("a world with none draws the boxes and nothing empty", async () => {
  const d = await draws(0);
  for (const k of ["main", "shadow"]) { assert.equal(d[k].length, 1, k); assert.ok(d[k][0][0] > 0, k); }
});
