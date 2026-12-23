// The Mac baseline's report (tools/baseline-report.mjs, tools/profile-features.mjs) on made-up runs, and the exports.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Session } from "node:inspector/promises";
import { FEATURES, budgetFor } from "../web/gfx/frame-budget.js";
import { compare, memoryOver, screen, selfCheck, verdict } from "../tools/baseline-report.mjs";
import { bytesByFeature, cpuByFeature, gcPauses } from "../tools/profile-features.mjs";
import { exportOtlp, BOUNDS } from "../web/gfx/otlp.js";
import { createRecorder } from "../web/gfx/recorder.js";
import { parsePlant, passFor } from "../web/gfx/plant.js";
import { featureOfPass } from "../web/gfx/frame-budget.js";

/** A run where every feature takes `k` of its 120 fps budget, with `more` ms of GPU added by view and feature. */
function run({ k = 0.9, more = {}, late = 0, display = 120, blocks = 30 } = {}) {
  const B = budgetFor({ hz: 120 }), views = {};
  for (const view of ["chase", "cockpit", "clouds"]) { const features = Object.fromEntries(FEATURES.map((id) => [id, B.gpu[id] * k + (more[view]?.[id] ?? 0)])); views[view] = { features, busy: Object.values(features).reduce((a, b) => a + b, 0), unclocked: 0.1, unowned: [] }; }
  const flight = (hz) => ({ hz, rows: FEATURES.map((id) => ({ id, late: id === "clouds" ? late : 0, cpu: { p50: B.cpu[id] * k }, gpu: { p50: 0 } })), main: { p50: 3, p95: 3.8 }, outside: 0, unmeasured: 0,
    slo: { due: 10000, late: late * 100, onTime: 1 - late / 100, burn: late }, blocks: Array.from({ length: blocks }, () => ({ due: 5 * hz, late: Math.round(5 * hz * late / 100) })), cost: { perFrameMs: 0.02 } });
  return { date: "2026-12-23T00:00:00", commit: "abc1234", gpu: "apple metal-3", size: [2560, 1600], display, views, flights: { 60: flight(60), 120: flight(120) }, gpuBytes: Object.fromEntries(FEATURES.map((id) => [id, 1e6])), memory: { heap: 5e8, wasm: 2e7 },
    plants: [{ plant: "water:gpu:6", before: 0.3, after: 6.1 }, { plant: "lights:cpu:6", before: 0, after: 6 }] };
}
const at = (r, hz) => verdict(hz, { views: r.views, flight: r.flights[hz], display: r.display });

test("120 is a yes only when it fits and is shown", () => {
  assert.equal(at(run(), 120).answer, "YES"); assert.equal(at(run(), 60).answer, "YES");
  assert.equal(at(run({ late: 5 }), 120).answer, "NO", "it fits but 5 % came late");
  const slow = at(run({ display: 60 }), 120); assert.equal(slow.answer, "NOT KNOWN"); assert.match(slow.why.join(), /display runs at 60 Hz/);
  const bare = verdict(120, { views: {}, flight: undefined, display: 120 }); assert.equal(bare.answer, "NOT KNOWN");
});

test("the screen names what is over, worst first, in the view where it is worst", () => {
  const r = run({ more: { chase: { vegetation: 12 }, cockpit: { vegetation: 13 }, clouds: { clouds: 55 } } }), v = at(r, 120);
  assert.equal(v.answer, "NO"); assert.deepEqual(v.over.map((o) => [o.id, o.where]), [["clouds", "clouds"], ["vegetation", "cockpit"]]);
  const text = screen(r), lines = text.split("\n");
  assert.match(lines[2], /^ 60 fps: NO\. The costliest view \(clouds\)/); assert.match(lines[3], /^120 fps: NO\./);
  assert.match(text, /Clouds +GPU +56\.1 +2\.50! +1\.20! +46\.7x  clouds/); assert.ok(lines.length < 24, "one screen");
  assert.match(text, /6 ms planted in Water \(GPU\) read as 5\.80;/);
  assert.match(screen({ ...r, contended: ["chase"] }), /TREAT AS A CEILING/);
});

test("a recorder that does not find the planted cost says not to trust the table", () => {
  assert.deepEqual(selfCheck([{ plant: "water:gpu:6", before: 0.3, after: 0.4 }]).map((c) => c.ok), [false]);
  assert.match(screen({ ...run(), plants: [{ plant: "water:gpu:6", before: 0.3, after: 0.4 }] }), /WRONG.*Do not trust/);
});

test("a build that got dearer, burns faster or holds more memory is worse, by name", () => {
  const a = run({ late: 1 }), same = compare(a, run({ late: 1 })); assert.deepEqual(same.worse, []);
  const b = run({ late: 6, more: { chase: { terrain: 1 } } }); b.gpuBytes.water = 9e6;
  const { worse } = compare(a, b);
  assert.ok(worse.some((w) => /^burn at 60 went from 1\.0 to 6\.0/.test(w)) && worse.some((w) => /^Terrain and far field in chase/.test(w)) && worse.some((w) => /^Water went from 1 to 9 MB/.test(w)), worse.join("\n"));
  assert.match(compare(run({ blocks: 6 }), run({ blocks: 6 })).notes[0], /too short to compare/);
  assert.deepEqual(memoryOver({ clouds: 9e9 }).map((m) => m.id), ["clouds"]);
});

test("a real CPU profile and heap profile are read by feature", async () => {
  // The recorder's own source is the feature under load here ("This recorder").
  const s = new Session(); s.connect();
  await s.post("Profiler.enable"); await s.post("Profiler.start"); await s.post("HeapProfiler.startSampling", { samplingInterval: 1024 });
  // Enough frames (some 200 ms of the recorder's own work) that starting and stopping the profiler, which takes tens of
  // milliseconds on a busy machine, stays small beside them.
  const rec = createRecorder({ capacity: 512 }); let last = null;
  for (let i = 0; i < 80000; i++) { rec.begin(i * 16); rec.end(); if (i % 100 === 0) last = rec.features(300); }
  const heap = (await s.post("HeapProfiler.stopSampling")).profile, cpu = (await s.post("Profiler.stop")).profile; s.disconnect();
  const c = cpuByFeature(cpu), b = bytesByFeature(heap);
  assert.ok(c.ms.profiler > 0.3 * c.total, JSON.stringify(c.ms)); assert.ok(b.bytes.profiler > 0, JSON.stringify(b.bytes)); assert.ok(last);
  assert.equal(gcPauses([{ ph: "X", name: "MinorGC", dur: 1500 }, { ph: "X", name: "MajorGC", dur: 9000 }, { ph: "B", name: "MinorGC" }, { ph: "X", name: "Paint", dur: 5 }]).longestMs, 9);
});

test("the export is OTLP: spans in order with parents, histograms that add up, late pictures by who caused them", () => {
  let now = 0; const rec = createRecorder({ clock: () => now, memory: () => ({ clouds: { bytes: 5 } }) }), T = 1000 / 60;
  for (let i = 0; i < 5; i++) { const f = rec.begin(i === 4 ? 5 * T : i * T); rec.enter("panel"); now += 9; rec.leave(); rec.end(); if (i === 3) rec.gpu(f, [["cloud-march", 0, 20], ["final", 20, 21]]); }
  const { traces, metrics, lastFrame } = exportOtlp(rec, { timeOrigin: 1.7e12, memory: { heap: 7, wasm: null } }), spans = traces.resourceSpans[0].scopeSpans[0].spans, m = Object.fromEntries(metrics.resourceMetrics[0].scopeMetrics[0].metrics.map((x) => [x.name, x]));
  assert.equal(lastFrame, 4); assert.equal(spans.filter((s) => s.name === "frame").length, 5); assert.equal(new Set(spans.map((s) => s.spanId)).size, spans.length);
  const gpu = spans.find((s) => s.name === "gpu"); assert.equal(spans.find((s) => s.name === "cloud-march").parentSpanId, gpu.spanId);
  for (const s of spans) { assert.match(s.spanId, /^[0-9a-f]{16}$/); assert.match(s.startTimeUnixNano, /^1700000\d{12}$/); assert.ok(BigInt(s.endTimeUnixNano) >= BigInt(s.startTimeUnixNano)); }
  assert.deepEqual(m["gradsim.pictures.late"].sum.dataPoints.map((p) => [p.attributes[0].value.stringValue, p.asInt]), [["clouds", "1"]]); assert.equal(m["gradsim.pictures.due"].sum.dataPoints[0].asInt, "5");
  for (const p of m["gradsim.feature.gpu.duration"].histogram.dataPoints) { assert.equal(p.bucketCounts.length, BOUNDS.length + 1); assert.equal(p.bucketCounts.reduce((a, b) => a + +b, 0), +p.count); }
  assert.equal(m["gradsim.memory"].gauge.dataPoints.length, 1, "what the browser does not tell is left out, not zero");
  assert.equal(exportOtlp(rec, { sinceFrame: 3 }).traces.resourceSpans[0].scopeSpans[0].spans.filter((s) => s.name === "frame").length, 2);
});

test("a plant is parsed strictly and recorded under one of its feature's own passes", () => {
  assert.deepEqual(parsePlant("clouds:gpu:6"), { feature: "clouds", side: "gpu", ms: 6 });
  for (const bad of ["birds:gpu:6", "clouds:gpu:0", "clouds:gpu:900", "clouds:disk:6", null, ""]) assert.equal(parsePlant(bad), null);
  for (const id of ["clouds", "vegetation", "water", "scenery", "aircraft"]) assert.equal(featureOfPass(passFor(id)), id);
});
