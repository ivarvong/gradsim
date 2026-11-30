// Benchmark mode's pure parts: percentiles, summaries, verdicts against the 60 fps budget, the report's schema and the
// comparison of two reports; the page's GPU memory accounting by format.
import { test } from "node:test";
import assert from "node:assert/strict";
import { percentile, summarise, verdict, report, validate, compare, screenLines, SCHEMA, BUDGET_MS, bytesPerTexel, chainBytes, SCENARIOS, LAWS } from "../web/bench.js";

const frames = (ms) => ms.map((interval, frame) => ({ frame, interval, parts: { step: 0.5, submit: interval / 4 }, gpu: interval / 2 }));

test("nearest-rank percentiles", () => {
  const v = Array.from({ length: 100 }, (_, i) => i + 1);
  assert.equal(percentile(v, 0.5), 50); assert.equal(percentile(v, 0.95), 95); assert.equal(percentile(v, 0.99), 99); assert.equal(percentile(v, 1), 100);
  assert.equal(percentile([7], 0.99), 7); assert.ok(Number.isNaN(percentile([], 0.5)));
});

test("a summary counts frames over one and two budgets and keeps the worst frames' causes", () => {
  const s = summarise(frames([...Array(95).fill(16.7), 20, 20, 40, 40, 100]));
  assert.equal(s.frames, 100); assert.equal(s.median, 16.7); assert.equal(s.max, 100);
  assert.equal(s.over16, 5); assert.equal(s.over33, 3);
  assert.equal(s.worst[0].interval, 100); assert.deepEqual(s.worst[0].parts[0], ["submit", 25]);
  assert.equal(s.gpu.median, 8.35);
});

test("verdicts: 60 fps held, near, about 30, under 30", () => {
  const sum = (ms) => summarise(frames(ms));
  assert.equal(verdict({ a: sum(Array(100).fill(16.6)) }).level, "60");
  assert.equal(verdict({ a: sum([...Array(90).fill(16.6), ...Array(10).fill(22)]) }).level, "near60");
  assert.equal(verdict({ a: sum(Array(100).fill(33)) }).level, "30");
  assert.equal(verdict({ a: sum(Array(100).fill(50)) }).level, "under30");
  assert.match(verdict({ a: sum(Array(100).fill(16.6)), b: sum(Array(100).fill(50)) }).text, /worst: b/);
  assert.ok(BUDGET_MS > 16.6 && BUDGET_MS < 16.7);
});

test("the report validates against its schema, prints for a phone, and two reports compare", () => {
  const runs = { medium: { final: { frames: frames(Array(50).fill(17)), fingerprint: "abc", counts: { drawCalls: 100, vertices: 2e6, memory: 2e8 } } } };
  const a = report(runs, { ua: "x", dpr: 3, canvas: [786, 1704], gpu: "Apple GPU", gpuTimer: false }, { created: "2026-11-28T00:00:00Z" });
  assert.equal(a.schema, SCHEMA); assert.deepEqual(validate(a), []);
  assert.ok(screenLines(a).every((l) => l.length <= 60));
  const b = report({ medium: { final: { frames: frames(Array(50).fill(15)), fingerprint: "abc" } } }, a.device, {});
  const lines = compare(a, b);
  assert.ok(lines.some((l) => /final median\s+17 ->\s+15/.test(l)), lines.join("\n"));
  assert.ok(validate({ schema: "other" }).length >= 2);
  const c = report({ medium: { final: { frames: frames(Array(50).fill(15)), fingerprint: "zzz" } } }, a.device, {});
  assert.ok(compare(a, c).some((l) => /flights differ/.test(l)));
});

test("GPU memory by format, mip chains", () => {
  const gl = { RGBA8: 1, SRGB8_ALPHA8: 2, RGBA16F: 3, R16UI: 4, DEPTH_COMPONENT24: 5, RGBA: 6, UNSIGNED_BYTE: 7, HALF_FLOAT: 8, FLOAT: 9, RGB: 10 };
  assert.equal(bytesPerTexel(gl, gl.RGBA16F), 8); assert.equal(bytesPerTexel(gl, gl.SRGB8_ALPHA8), 4); assert.equal(bytesPerTexel(gl, gl.RGBA, gl.HALF_FLOAT), 8);
  assert.equal(chainBytes(256, 256, 1, 4, 4), 256 * 256 * 4 * (1 + 1 / 4 + 1 / 16 + 1 / 64));
  assert.equal(chainBytes(256, 256, 10, 1, 4, true), 256 * 256 * 10 * 4);
});

test("scenarios are data a person can read, and the control laws are deterministic", () => {
  for (const s of SCENARIOS) { assert.ok(s.id && s.what && s.frames > 0 && s.warmup >= 0); if (s.law) assert.equal(typeof LAWS[s.law], "function"); }
  const snap = { contacts: 0, indicated_airspeed: 35, true_airspeed: 36, pitch: 0.05, roll: 0.02, vertical_speed: -1.9, agl: 80 };
  assert.deepEqual(LAWS.approach(snap), LAWS.approach({ ...snap }));
  assert.deepEqual(LAWS.takeoff(snap, 10), LAWS.takeoff({ ...snap }, 10));
});
