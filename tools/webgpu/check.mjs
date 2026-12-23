// The WebGPU renderer run headless (headless.mjs), with the recorder on: what each feature allocates, whether every
// pass and byte has an owner, and whether a planted overrun is named. Counts only: no time from here is a frame time.
//   GRADSIM_WEBGPU_MODULES=<dir> node --expose-gc tools/webgpu/check.mjs [--size 2560x1600] [--search "?q=high"] [--json out.json] [--png out.png] [--frames 3]
// Takes two to five minutes on four cores: the renderer bakes its clouds on the CPU here.
import { writeFile } from "node:fs/promises";
import { install, labRenderer, onFinal } from "./headless.mjs";
import { createRecorder } from "../../web/gfx/recorder.js";
import { DATA, FEATURES, budgetFor, featureOfSource, problems } from "../../web/gfx/frame-budget.js";
import { Session } from "node:inspector/promises";

const arg = (k, d) => { const i = process.argv.indexOf("--" + k); return i < 0 ? d : process.argv[i + 1]; };
const [width, height] = arg("size", "2560x1600").split("x").map(Number), search = arg("search", "?q=high&wx=scattered"), frames = Number(arg("frames", 3));
const inst = await install({ search });
if (!inst.ok) { console.log("NOT RUN: " + inst.why); process.exit(3); }
const t0 = Date.now(), say = (s) => console.error(`${((Date.now() - t0) / 1000).toFixed(0)} s  ${s}`);
let R = null;
const rec = createRecorder({ modules: () => R?.moduleNames() ?? [], memory: () => R?.ledger.read() });
// Passes that run without a clock while the profiler is on: their time is in nobody's line.
const unclocked = new Map();
let watching = false, chain = false;   // chain: between the first and the last pass of one name (gpu.js first, last)
for (const name of ["beginRenderPass", "beginComputePass"]) {
  const f = GPUCommandEncoder.prototype[name];
  GPUCommandEncoder.prototype[name] = function (d = {}) {
    const w = d.timestampWrites, begins = w?.beginningOfPassWriteIndex !== undefined, ends = w?.endOfPassWriteIndex !== undefined;
    if (begins !== ends) chain = begins;
    if (watching && !w && !chain) { const at = /web\/([^\s:)]+):(\d+)/.exec(new Error().stack.split("\n").slice(2).find((l) => !/gpu\.js/.test(l)) ?? ""), k = at ? `${at[1]}:${at[2]}` : "?"; unclocked.set(k, (unclocked.get(k) ?? 0) + 1); }
    return f.call(this, d);
  };
}
const inspector = new Session(); inspector.connect();
await inspector.post("HeapProfiler.startSampling", { samplingInterval: 65536 });
const heap0 = process.memoryUsage();
const lab = await labRenderer({ width, height, search, options: { recorder: rec, status: say } });
R = lab.R;
const F = await onFinal(R);
// The photograph streams in as frames ask for it.
let ready = false;
R.imageryReady.then(() => { ready = true; });
for (let i = 0; !ready && i < 60; i++) { R.render(F.view()); await R.gpu.device.queue.onSubmittedWorkDone(); await new Promise((r) => setTimeout(r, 50)); await R.meterAndAdapt(true); }
say(`imagery ${ready ? "in" : "NOT in"}, first pictures drawn`);
const passes = new Set();
for (let i = 0; i < frames; i++) {
  const split = i % 2 === 1;
  if (split) R.splitNext();
  const f = rec.begin(i * 1000 / 60);
  watching = i === frames - 1;
  R.render(F.view());
  watching = false;
  rec.end();
  await R.gpu.device.queue.onSubmittedWorkDone();
  const t = await R.prof.read();
  if (t) { for (const [name] of t.$iv) passes.add(name); rec.gpu(f, t.$iv, split); }
  await R.meterAndAdapt(true);
  say(`frame ${i}${split ? " (split)" : ""}: ${Object.keys(t ?? {}).length} passes, ${R.gpu.errors.length} GPU errors`);
}
const collect = async () => { for (let i = 0; i < 3; i++) { globalThis.gc?.(); await new Promise((r) => setTimeout(r, 60)); } };   // node --expose-gc
// --sizes: what the same picture allocates at other sizes and scales, and with the SR-71 loaded (nothing is drawn).
const atSizes = {}, mbs = () => Object.fromEntries(Object.entries(R.ledger.read()).map(([id, l]) => [id, +(l.bytes / 1e6).toFixed(1)]));
const drawn = R.ledger.read(), drawnTotal = R.ledger.total();
for (const s of (arg("sizes", "") || "").split(",").filter(Boolean)) { const [wh, scale = "1"] = s.split("@"), [w, h] = wh.split("x").map(Number); await R.resize(w, h, Number(scale)); await R.gpu.device.queue.onSubmittedWorkDone(); const before = R.ledger.total(); await collect(); atSizes[s] = mbs(); say(`at ${s}: ${(R.ledger.total() / 1e6).toFixed(0)} MB, and ${((before - R.ledger.total()) / 1e6).toFixed(0)} MB of the last size's that only the garbage collector took back`); }
if (process.argv.includes("--sr71")) { await R.loadAircraft("sr71"); atSizes.sr71 = mbs(); }
await collect();
// What the JS heap holds, by the feature whose code allocated it. Typed arrays' contents are outside this heap: only their total is known (arrayBuffersMB).
const { profile } = await inspector.post("HeapProfiler.stopSampling"), js = {};
const fns = [];
(function walk(n, owner) { const id = n.callFrame.url.includes("/web/") ? featureOfSource(n.callFrame.url) ?? "other" : owner; js[id] = (js[id] ?? 0) + n.selfSize; if (n.selfSize > 2e6) fns.push([+(n.selfSize / 1e6).toFixed(1), `${n.callFrame.functionName || "(anonymous)"} ${n.callFrame.url.replace(/^.*\/web\//, "")}:${n.callFrame.lineNumber + 1}`]); for (const c of n.children) walk(c, id); })(profile.head, "other");
const ledger = drawn, heap = process.memoryUsage(), B = budgetFor({ tier: "high", hz: 60 });
const out = { size: [width, height], search, adapter: inst.adapter, errors: R.gpu.errors.slice(0, 8), passes: [...passes].sort(), unowned: rec.features().unowned, problems: problems(R.PASSES),
  gpuMB: Object.fromEntries(FEATURES.map((id) => [id, +((ledger[id]?.bytes ?? 0) / 1e6).toFixed(1)])), strangers: Object.keys(ledger).filter((id) => !DATA.features[id]), totalMB: +(drawnTotal / 1e6).toFixed(1),
  heapMB: +((heap.heapUsed - heap0.heapUsed) / 1e6).toFixed(1), arrayBuffersMB: +((heap.arrayBuffers - heap0.arrayBuffers) / 1e6).toFixed(1),
  jsHeapMB: Object.fromEntries(Object.entries(js).map(([k, v]) => [k, +(v / 1e6).toFixed(1)])), unclocked: Object.fromEntries(unclocked),
  jsTop: fns.sort((a, b) => b[0] - a[0]).slice(0, 20), atSizes,
  cpuRows: rec.rows().map((r) => r.cpu) };
if (arg("json")) await writeFile(arg("json"), JSON.stringify(out, null, 1));
if (arg("png")) {
  const { createRequire } = await import("node:module"), { pathToFileURL } = await import("node:url");
  const { createCanvas } = createRequire(pathToFileURL((process.env.GRADSIM_WEBGPU_MODULES ?? ".") + "/x.js"))("@napi-rs/canvas");
  const c = createCanvas(width, height), g = c.getContext("2d"), im = g.createImageData(width, height);
  im.data.set(await lab.canvas.pixels()); g.putImageData(im, 0, 0); await writeFile(arg("png"), c.toBuffer("image/png"));
}
console.log(`${width}x${height}: ${out.totalMB} MB of GPU memory, ${out.errors.length} GPU errors, ${out.unowned.length} passes without an owner`);
for (const id of FEATURES) if (out.gpuMB[id]) console.log(`  ${DATA.features[id].label.padEnd(36)} ${String(out.gpuMB[id]).padStart(7)} MB   budget ${B.memory[id]?.gpuMB ?? "none"}`);
const over = FEATURES.filter((id) => out.gpuMB[id] > (B.memory[id]?.gpuMB ?? 0));
console.log(`JS heap ${out.heapMB} MB, typed arrays ${out.arrayBuffersMB} MB; passes without a clock: ${unclocked.size ? [...unclocked].map(([k, n]) => `${k} x${n}`).join(", ") : "none"}`);
const jsOver = FEATURES.filter((id) => (out.jsHeapMB[id] ?? 0) > (B.memory[id]?.jsMB ?? 0));
if (jsOver.length) console.log("JS heap over (known, and it does not fail this check): " + jsOver.map((id) => `${id} ${out.jsHeapMB[id]} of ${B.memory[id]?.jsMB} MB`).join(", "));
if (over.length) console.log("OVER: " + over.map((id) => `${id} ${out.gpuMB[id]} MB`).join(", "));
process.exit(out.errors.length || out.unowned.length || out.strangers.length || over.length ? 1 : 0);
