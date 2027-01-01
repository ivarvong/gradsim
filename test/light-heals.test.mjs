// A browser may drop work it was given and say nothing. The tables all light passes through must not stay empty for it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createAtmosphere } from "../web/lab/hero/atmosphere.js";
import { lightLost } from "../web/lab/hero/camera.js";

/** A device whose render passes fill the texture they draw into, unless `drops()` says that the submission is thrown away. */
async function sky(drops) {
  const full = new Set(), quiet = new Proxy({}, { get: (t, k) => (k === "then" ? undefined : () => quiet) }), pipe = { getBindGroupLayout: () => ({}) };
  globalThis.GPUTextureUsage ??= {};
  const device = { createSampler: () => ({}), createBindGroup: () => ({}), createShaderModule: () => ({ getCompilationInfo: async () => ({ messages: [] }) }),
    createTexture: ({ label }) => ({ label, createView: () => ({ label }) }), createRenderPipeline: () => pipe, createRenderPipelineAsync: async () => pipe, createComputePipeline: () => pipe, createBindGroupLayout: () => ({}), createPipelineLayout: () => ({}),
    createCommandEncoder() { const drawn = []; return { beginRenderPass: ({ colorAttachments: [a] }) => { drawn.push(a.view.label); return quiet; }, finish: () => drawn }; },
    queue: { submit(buffers) { if (!drops()) for (const b of buffers) for (const label of b) full.add(label); } } };
  return { full, atmo: await createAtmosphere({ device, errors: [], checks: [] }, {}, { prepare: async () => {} }) };
}

test("a dropped submission leaves the light's tables empty for two seconds of frames at most", async () => {
  let frame = 0; const { full, atmo } = await sky(() => frame < 5);
  for (; frame < 5; frame++) atmo.buildStatic(5);
  assert.equal(full.size, 0, "the first were dropped");
  for (; frame < 125; frame++) atmo.buildStatic(5);
  assert.deepEqual([...full].sort(), ["multiscatter", "transmittance"]);
});

test("when the meter finds no light they are drawn with the next frame", async () => {
  let frame = 0; const { full, atmo } = await sky(() => frame < 1);
  atmo.buildStatic(5); frame++;
  assert.ok(lightLost({ direct: 0, sky: 0, lux: 0 })); assert.ok(lightLost({ lux: NaN }), "not a number"); assert.ok(!lightLost(null), "no reading yet"); assert.ok(!lightLost({ lux: 2e-4 }), "a dark night");
  atmo.redo(); atmo.buildStatic(5);
  assert.equal(full.size, 2);
});

test("they are not drawn with every frame", async () => {
  let n = 0; const { atmo } = await sky(() => { n++; return false; });
  for (let k = 0; k < 600; k++) atmo.buildStatic(5);
  assert.ok(n <= 11, `${n} submissions in 600 frames`);
});
