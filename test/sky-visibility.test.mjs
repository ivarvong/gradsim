import assert from "node:assert/strict";
import test from "node:test";
import { createSkyVis, SKYVIS_N } from "../web/lab/hero/skyvis.js";
import { drawMapStrip, FAR_SHADOW } from "../web/lab/hero/terrain.js";

function recorder() {
  const draws = [], noop = () => {};
  const device = {
    createTexture: () => ({ createView: noop }),
    createBindGroupLayout: noop, createPipelineLayout: noop, createBindGroup: noop,
    createShaderModule: () => ({ getCompilationInfo: () => ({ messages: [] }) }),
    createRenderPipeline: noop, queue: { submit: noop },
    createCommandEncoder: () => ({
      finish: noop,
      beginRenderPass({ colorAttachments: [target], timestampWrites }) {
        const draw = { load: target.loadOp, timestampWrites };
        return {
          setPipeline: noop, setBindGroup: noop, end: noop,
          setScissorRect(...rect) { draw.rect = rect; },
          draw() { draws.push(draw); },
        };
      },
    }),
  };
  return { device, draws };
}

function checkCoverage(draws, size, count) {
  const side = size / 8;
  assert.equal(draws.length, 64 / count);
  for (let i = 0; i < draws.length; i++) {
    const tile = i * count;
    assert.deepEqual(draws[i].rect, [tile % 8 * side, Math.floor(tile / 8) * side, count * side, side]);
  }
}

test("far shadow strips cover each tile once and preserve earlier rows", () => {
  for (const count of [2, 4]) {
    const { device, draws } = recorder();
    let tile = 0;
    for (let i = 0; i < 64 / count; i++) {
      tile = drawMapStrip(device, {}, {}, {}, FAR_SHADOW, tile, count, i === 0);
    }
    assert.equal(tile, 64);
    assert.equal(draws[0].load, "clear");
    assert.ok(draws.slice(1).every(d => d.load === "load"));
    checkCoverage(draws, FAR_SHADOW, count);
  }
});

test("only the optional sky bounce needs new horizon samples after the sun moves", async t => {
  globalThis.GPUShaderStage = { FRAGMENT: 2 };
  globalThis.GPUTextureUsage = { RENDER_ATTACHMENT: 1, TEXTURE_BINDING: 2 };
  t.after(() => { delete globalThis.GPUShaderStage; delete globalThis.GPUTextureUsage; });
  for (const bounce of [false, true]) {
    const gpu = recorder();
    let ready = false;
    const terrain = { farShadowT: gpu.device.createTexture(), heightEntries: [], farShadowDone: () => ready };
    const sky = await createSkyVis(gpu, terrain, { bounce, prof: { writes: name => name } });
    for (const key of ["morning", "noon"]) {
      ready = false;
      sky.update(key);
      assert.equal(gpu.draws.length, 0);
      assert.equal(sky.done(), key === "noon");
      ready = true;
      for (let n = 0; n < 24; n++) sky.update(key);
      assert.equal(sky.done(), true);
      if (key === "morning" || bounce) {
        checkCoverage(gpu.draws, SKYVIS_N, 4);
        assert.equal(gpu.draws[0].load, key === "morning" ? "clear" : "load");
        assert.ok(gpu.draws.every(d => d.timestampWrites === "sky-visibility"));
      } else assert.equal(gpu.draws.length, 0);
      gpu.draws.length = 0;
    }
  }
});
