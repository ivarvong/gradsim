import assert from "node:assert/strict";
import test from "node:test";
import { makeProfiler } from "../web/lab/hero/gpu.js";

test("GPU timing ignores unused and busy passes and measures the span of overlapping passes", async t => {
  globalThis.GPUBufferUsage = { QUERY_RESOLVE: 1, COPY_SRC: 2, COPY_DST: 4, MAP_READ: 8 };
  globalThis.GPUMapMode = { READ: 1 };
  t.after(() => { delete globalThis.GPUMapMode; delete globalThis.GPUBufferUsage; });
  const counts = [], bytes = [];
  let samples;
  const device = {
    createQuerySet: () => ({}),
    createBuffer: () => ({
      async mapAsync(mode, offset, n) {
        assert.equal(mode, GPUMapMode.READ);
        this.mapState = "mapped";
      },
      getMappedRange: () => BigInt64Array.from(samples, n => BigInt(n * 1e6)).buffer,
      unmap() { this.mapState = "unmapped"; },
    }),
  };
  const enc = {
    resolveQuerySet(set, offset, n) { counts.push(n); },
    copyBufferToBuffer(src, a, dst, b, n) { bytes.push(n); },
  };
  const prof = makeProfiler({ device, features: new Set(["timestamp-query"]) },
    ["weather", "vegetation", "shadow", "terrain", "clouds", "post"]);
  prof.enabled = false;
  assert.equal(prof.writes("weather"), undefined);
  prof.resolve(enc);
  prof.enabled = true;
  assert.equal(prof.writes("terrain").beginningOfPassWriteIndex, 6);
  assert.equal(prof.writes("clouds").endOfPassWriteIndex, 9);
  assert.equal(prof.writes("unknown"), undefined);
  prof.resolve(enc);
  samples = [0, 0, 0, 0, 0, 0, 5, 13, 4, 9, 0, 0];
  const timing = prof.read();
  assert.equal(prof.writes("post"), undefined);
  prof.resolve(enc);
  const first = await timing;
  assert.deepEqual(first, { terrain: 8, clouds: 5 });
  assert.equal(first.$span, 9);
  assert.deepEqual(first.$iv, [["terrain", 1, 9], ["clouds", 0, 5]]);
  assert.equal(prof.writes("post").endOfPassWriteIndex, 11);
  samples.splice(10, 2, 30, 32);
  prof.resolve(enc);
  assert.deepEqual(await prof.read(), { post: 2 });
  assert.deepEqual(counts, [12, 12]);
  assert.deepEqual(bytes, [96, 96]);
});
