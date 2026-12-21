import { test } from "node:test";
import assert from "node:assert/strict";
import { createGpuTimer } from "../web/gfx/gputime.js";
import { startLiveTrace } from "../web/gfx/live-trace.js";

test("a WebGL fence belongs to the draw that issued it, even after another draw starts", () => {
  let now = 0;
  const samples = [];
  const gl = { fenceSync: () => ({}), flush() {}, SIGNALED: 1, getSyncParameter: () => 1, deleteSync() {} };
  const timer = createGpuTimer(gl, (...sample) => samples.push(sample), { clock: () => now, timer() {} });
  timer.begin(17);
  timer.end();
  now = 20;
  timer.begin(18);
  timer.poll();
  assert.deepEqual(samples, [[20, 17]]);
});

test("local capture keeps skipped callbacks and delayed queue results on their own draws", async t => {
  const batches = [];
  const events = new EventTarget();
  const prior = globalThis.document;
  globalThis.document = globalThis.window = events;
  t.after(() => { globalThis.document = prior; delete globalThis.window; });
  t.mock.method(globalThis, "setInterval", () => {});
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(url, "/__trace");
    batches.push(JSON.parse(options.body));
    return { ok: true };
  });
  const trace = startLiveTrace("WebGPU");
  await new Promise(setImmediate);
  const timer = trace.queueTimer({ onSubmittedWorkDone: () => Promise.resolve() });
  timer.begin(4);
  timer.end();
  trace.draw({ frame: 4 });
  trace.skip();
  timer.begin(5);
  trace.draw({ frame: 5 });
  await new Promise(setImmediate);
  trace.cut("paused");
  await new Promise(setImmediate);
  trace.draw({ frame: 6 });
  trace.cut("paused");
  const rows = batches.flatMap(x => x.rows);
  assert.equal(rows.find(r => r.kind === "queue").source, 4);
  assert.deepEqual(rows.filter(r => r.frame).map(r => [r.frame, r.skipped, r.segment]), [[4,0,1],[5,1,1],[6,0,2]]);
});
