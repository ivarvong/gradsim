// The always-on recorder (web/gfx/recorder.js) and the ledger of GPU bytes (web/gfx/gpu-ledger.js). The overruns here
// are planted: each test spends too much in one feature on purpose, and the recorder has to name that feature.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRecorder, watchLongTasks } from "../web/gfx/recorder.js";
import { DATA } from "../web/gfx/frame-budget.js";
import { collected, createLedger, textureBytes } from "../web/gfx/gpu-ledger.js";
import { budgetLines, drawBudget } from "../web/gfx/budget-view.js";

const T = 1000 / 60, near = (a, b, tol = 1e-3) => assert.ok(Math.abs(a - b) <= tol, `${a} is not within ${tol} of ${b}`);
/** A recorder on a clock that only work moves. */
function bench(opts = {}) {
  let now = 0;
  const work = (ms) => { now += ms; }, rec = createRecorder({ clock: () => now, modules: () => ["m0", "veg"], ...opts });
  return { rec, work, at: () => now };
}
/** The GPU passes of a frame that is inside every budget, with `more` ms added to some. */
function passes(more = {}) {
  const ms = { "cloud-march": 1.5, "tree-cull": 0.2, shadow0: 1, gbuffer: 2.5, ao: 0.4, lighting: 0.9, water: 0.3, forward: 0.1, taa: 0.5, bloom: 0.2, final: 0.3 };
  for (const k in more) ms[k] = (ms[k] ?? 0) + more[k];
  let t = 0; return Object.entries(ms).map(([k, v]) => [k, t, (t += v)]);
}
/** `n` frames at 60 Hz; frame i costs `cpu(i)` ({feature: ms}) and `gpu(i)`; a frame over the interval is followed by a gap of two. */
function fly({ rec, work }, n, { cpu = () => ({}), gpu = () => passes(), start = 0 } = {}) {
  let t = start;
  for (let i = 0; i < n; i++) {
    const f = rec.begin(t), c = { flight: 0.5, panel: 0.8, ...cpu(i) }; let main = 0;
    for (const id in c) { rec.enter(id); work(c[id]); rec.leave(); main += c[id]; }
    rec.end();
    const g = gpu(i); if (i % 4 === 0) rec.gpu(f, g);
    t += T * Math.max(1, Math.ceil(Math.max(main, Math.max(...g.map((p) => p[2]))) / T - 1e-9));
  }
  return t;
}
const row = (rec, id) => rec.features().rows.find((r) => r.id === id);

test("nested work is charged to the feature that does it, once; what nobody claims is frame set-up", () => {
  const b = bench(), { rec, work } = b;
  rec.begin(0); work(1);
  const scene = rec.wrap({ draw() { work(2); this.trees.draw(); work(0.5); }, trees: null }, "terrain", ["draw", "missing"]);
  scene.trees = rec.wrap({ draw() { work(3); } }, "vegetation", ["draw"]);
  scene.draw(); work(0.25); rec.end();
  const c = rec.rows()[0].cpu;
  near(c.terrain, 2.5); near(c.vegetation, 3); near(c.frame, 1.25); near(rec.rows()[0].main, 6.75);
  assert.throws(() => rec.enter("birds"), /"birds" has no budget/);
});

test("a method that throws closes its span, and wrapping twice counts once", () => {
  const { rec, work } = bench();
  const o = rec.wrap(rec.wrap({ f() { work(1); throw new Error("x"); } }, "clouds", ["f"]), "clouds", ["f"]);
  rec.begin(0); assert.throws(() => o.f(), /x/); work(2); rec.end();
  near(rec.rows()[0].cpu.clouds, 1); near(rec.rows()[0].cpu.frame, 2);
});

test("waiting for a worker is nobody's time", () => {
  const { rec, work } = bench();
  rec.begin(0); rec.enter("flight"); work(1); rec.idle(); work(9); rec.resume(); work(1); rec.leave(); rec.end();
  near(rec.rows()[0].cpu.flight, 2); near(rec.rows()[0].main, 2);
  rec.begin(T); rec.enter("flight"); work(1); rec.idle(); work(30); rec.begin(2 * T); rec.end();
  near(rec.rows()[1].main, 1, 1e-3);
});

test("a healthy flight is on time, over nothing and blames nobody", () => {
  const b = bench(); fly(b, 1200);
  assert.deepEqual(b.rec.overruns(), []);
  const s = b.rec.slo.state(); assert.equal(s.late, 0); assert.equal(s.onTime, 1);
  assert.equal(b.rec.features().rows.reduce((n, r) => n + r.late, 0), 0);
});

for (const [id, cpu] of [["vegetation", 22], ["panel", 20], ["flight", 18]]) test(`planted: ${cpu} ms of main thread in ${id} is named`, () => {
  const b = bench(); fly(b, 600, { cpu: (i) => (i % 10 === 0 ? { [id]: cpu } : {}) });
  const F = b.rec.features(), late = b.rec.slo.state().late;
  assert.equal(late, 60); assert.equal(F.rows.find((r) => r.id === id).late, late, "every late picture is on its line");
  assert.equal(F.outside + F.unmeasured, 0);
});

for (const [pass, id] of [["cloud-march", "clouds"], ["taa", "post"], ["ocean", "water"], ["tree-cull", "vegetation"]]) test(`planted: 14 ms of GPU in "${pass}" is ${id}'s, and the check names it`, () => {
  const b = bench(); fly(b, 600, { gpu: () => passes({ [pass]: 14 }) });
  const over = b.rec.overruns(), F = b.rec.features();
  assert.equal(over[0].id, id); assert.equal(over[0].what, "GPU"); assert.ok(over[0].times > 2);
  assert.equal(F.rows.find((r) => r.id === id).late, b.rec.slo.state().late); assert.ok(b.rec.slo.state().late > 500);
  assert.ok(b.rec.slo.firing(b.rec.slo.S.windows[0]) || b.rec.slo.state().seconds < 5);
});

test("a late picture with every feature inside its budget is charged outside the game, or says it was not measured", () => {
  const b = bench(); let t = fly(b, 200); t += 5 * T; fly(b, 100, { start: t });
  assert.equal(b.rec.features().outside, 5);
  const blind = bench(); blind.rec.begin(0); blind.rec.end(); blind.rec.begin(3 * T); blind.rec.end();
  assert.equal(blind.rec.features().unmeasured, 2);
});

test("a late picture judged before its GPU time was in is judged again when it is", () => {
  const { rec } = bench();
  rec.begin(0); rec.end(); rec.begin(2 * T); assert.equal(rec.features().unmeasured, 1);
  rec.gpu(0, passes({ "cloud-march": 14 })); rec.end();
  assert.equal(rec.features().unmeasured, 0); assert.equal(row(rec, "clouds").late, 1);
});

test("split frames measure what shared passes hide, and later frames use their shares", () => {
  const { rec } = bench();
  rec.begin(0); rec.end(); rec.gpu(0, [["gbuffer", 0, 10]]);
  near(row(rec, "vegetation").gpu.p50, 10 * DATA.shared.shares.vegetation, 1e-3); near(rec.features().estimated, 1);
  rec.begin(T); rec.end(); rec.gpu(1, [["gb:terrain", 0, 8], ["gb:m1", 8, 10]], true);
  rec.begin(2 * T); rec.end(); rec.gpu(2, [["gbuffer", 0, 10]]);
  const g = rec.gpuRows(); assert.equal(g[1].split, true); near(g[2].gpu.terrain, 8); near(g[2].gpu.vegetation, 2);
});

test("GPU time no clock covers, and passes nobody owns, are shown and not lost", () => {
  const { rec } = bench(); rec.begin(0); rec.end(); rec.gpu(0, [["ao", 0, 1], ["birds", 1, 2], ["final", 5, 6]]);
  const F = rec.features(); assert.deepEqual(F.unowned, ["birds"]); near(F.unclocked, 3); near(F.busy.p50, 3);
});

test("a pause or a hidden tab is not lateness; a freeze is", () => {
  const { rec } = bench(); rec.begin(0); rec.end(); rec.cut(); rec.begin(9000); rec.end(); assert.equal(rec.slo.state().due, 0);
  rec.begin(9000 + 60 * T); rec.end(); assert.equal(rec.slo.state().late, 59);
});

test("the recorder's memory is fixed: an hour of frames wraps and percentiles stay the last frames' own", () => {
  const b = bench({ capacity: 256, gpuCapacity: 64 }); fly(b, 2000, { cpu: (i) => (i > 1900 ? { clouds: 2 } : {}) });
  const F = b.rec.features(90); assert.equal(F.frames, 90); near(F.rows.find((r) => r.id === "clouds").cpu.p50, 2);
  assert.equal(b.rec.rows().length, 256); assert.ok(b.rec.gpuRows().length <= 64);
  assert.equal(b.rec.blocks(1000).every((x) => x.due > 0), true);
});

test("changing the tier changes the budget and clears the burn windows", () => {
  const b = bench(); fly(b, 600, { cpu: () => ({ panel: 20 }) });
  assert.equal(b.rec.slo.firing(b.rec.slo.S.windows[0]), true);
  b.rec.setTier("low"); assert.equal(b.rec.budget.tier, "low"); assert.equal(b.rec.slo.firing(b.rec.slo.S.windows[0]), false);
});

test("recording costs under a hundredth of a 120 fps frame here, and says what it costs", () => {
  const rec = createRecorder({ modules: () => ["m0", "veg"] }), o = rec.wrap({ f() {} }, "terrain", ["f"]), g = passes();
  const run = (n) => { const t = performance.now(); for (let i = 0; i < n; i++) { const f = rec.begin(i * T); for (let k = 0; k < 60; k++) o.f(); rec.end(); if (i % 4 === 0) rec.gpu(f, g); } return (performance.now() - t) / n; };
  run(3000); const ms = Math.min(run(2000), run(2000), run(2000));
  assert.ok(ms < 0.0833, `${ms} ms a frame`);
  assert.ok(rec.cost().perFrameMs > 0 && rec.cost().perSpanMs < 0.01);
});

// ---- GPU bytes -------------------------------------------------------------------------------------------------------
class Device { #real = true; get limits() { return this.#real && { maxTextureDimension2D: 8192 }; } get queue() { return { real: this.#real }; }
  createBuffer(d) { return this.#real && { size: d.size, destroy() { this.dead = true; } }; } createTexture() { return this.#real && { destroy() {} }; } createSampler() { return { real: this.#real }; } }

test("bytes are written on the line of the feature that made them and come off when destroyed", () => {
  const device = new Device(), L = createLedger(device), gpu = { device, errors: [], context: null }, clouds = L.gpu(gpu, "clouds"), trees = L.gpu(gpu, "vegetation");
  const a = clouds.device.createBuffer({ size: 1000 }); clouds.device.createTexture({ format: "rgba16float", size: [16, 16], mipLevelCount: 5 }); trees.device.createBuffer({ size: 64 });
  assert.equal(L.bytes("clouds"), 1000 + textureBytes({ format: "rgba16float", size: [16, 16], mipLevelCount: 5 })); assert.equal(L.bytes("vegetation"), 64);
  a.destroy(); a.destroy(); assert.equal(a.dead, true); assert.equal(L.bytes("clouds"), 2728); assert.equal(L.read().clouds.peak, 3728); assert.equal(L.total(), 2792);
  // A real GPUDevice refuses calls and reads on anything that is not itself.
  assert.equal(clouds.device.limits.maxTextureDimension2D, 8192); assert.equal(clouds.device.createSampler().real, true);
  gpu.context = "canvas"; assert.equal(clouds.context, "canvas", "what is set on the gpu later shows through"); assert.equal(clouds.errors, gpu.errors);
});

test("planted: 600 MB of texture in the clouds is over their memory budget by name", () => {
  const L = createLedger(new Device()); L.device("clouds").createTexture({ format: "rgba16float", size: [8192, 8192] }); L.device("clouds").createTexture({ format: "r8unorm", size: [8192, 1024] });
  const b = bench({ memory: () => L.read() }); fly(b, 10);
  assert.deepEqual(b.rec.overruns().map((o) => [o.id, o.what]), [["clouds", "GPU memory"]]);
});

// ---- the live view ---------------------------------------------------------------------------------------------------
test("the live view leads with pictures on time, puts the worst feature first and says whose the late ones were", () => {
  const b = bench(); fly(b, 600, { gpu: () => passes({ "cloud-march": 14 }) });
  const L = budgetLines(b.rec, { heap: 2e8, wasm: 1e7 }), said = [];
  assert.equal(L.rows[0].id, "clouds"); assert.equal(L.blamed[0].who, "Clouds"); near(L.blamed[0].share, 1); assert.match(L.onTime, /^50\.0 % of pictures on time \(599 of 1198\)$/); assert.deepEqual(L.firing, ["fast", "slow"].slice(0, L.firing.length));
  const ctx = new Proxy({}, { get: (t, k) => t[k] ?? ((...a) => { if (k === "fillText") said.push(a[0]); }), set: (t, k, v) => { t[k] = v; return true; } });
  assert.ok(drawBudget(ctx, L) > 100); assert.ok(said.some((t) => /Late pictures: Clouds 100 %/.test(t)) && said.some((t) => /JS heap 200 MB/.test(t)));
  assert.equal(budgetLines(bench().rec).onTime, "No pictures counted yet");
});

test("long animation frames are noted with the script that ran, where the browser reports them", (t) => {
  const had = globalThis.PerformanceObserver; t.after(() => { globalThis.PerformanceObserver = had; });
  let cb, type; globalThis.PerformanceObserver = class { static supportedEntryTypes = ["longtask", "long-animation-frame"]; constructor(f) { cb = f; } observe(o) { type = o.type; } disconnect() {} };
  const { rec } = bench(); watchLongTasks(rec); assert.equal(type, "long-animation-frame");
  cb({ getEntries: () => [{ duration: 80, startTime: 5, scripts: [{ duration: 10, sourceURL: "a.js" }, { duration: 60, sourceFunctionName: "frame", sourceURL: "https://x/code/flight-page.js" }] }] });
  assert.deepEqual(rec.tasks(), [{ t: 5, ms: 80, source: "frame flight-page.js" }]);
});

test("what was made at one size can be destroyed together, except what the page may be reading", () => {
  const device = { createBuffer: (d) => ({ d, destroy() {} }), createTexture: (d) => ({ d, destroy() {} }) }, ledger = createLedger(device), made = [];
  const gpu = collected(ledger.gpu({ device }, "post"), made);
  gpu.device.createTexture({ size: [10, 10], format: "rgba16float" }); gpu.device.createBuffer({ size: 64, usage: 0x80 }); gpu.device.createBuffer({ size: 16, usage: 0x1 | 0x8 });
  assert.equal(made.length, 2); assert.equal(ledger.bytes("post"), 800 + 64 + 16);
  for (const o of made) o.destroy();
  assert.equal(ledger.bytes("post"), 16);
});
