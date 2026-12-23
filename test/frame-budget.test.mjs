// The frame budget (web/gfx/frame-budget.data.js): every feature, pass and module has one, and they fit the frame.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { DATA, FEATURES, budgetFor, chargeFeatures, chargePasses, featureOfPass, featureOfSource, problems, rateFor, sharesOf } from "../web/gfx/frame-budget.js";
import { PASSES } from "../web/lab/hero/renderer.js";

const HERO = new URL("../web/lab/hero/", import.meta.url), read = (f) => readFileSync(new URL(f, HERO), "utf8");
const near = (a, b, tol = 1e-6) => assert.ok(Math.abs(a - b) <= tol, `${a} is not ${b}`);
const without = (path) => { const d = structuredClone(DATA), last = path.pop(); delete path.reduce((o, k) => o[k], d)[last]; return d; };

test("every feature has a budget for GPU, main thread and memory at every tier and rate, and they fit the frame", () => {
  assert.deepEqual(problems(PASSES), []);
  for (const tier of ["high", "medium", "low"]) for (const hz of [60, 120]) {
    const B = budgetFor({ tier, hz }), total = (o) => FEATURES.reduce((s, id) => s + o[id], 0);
    assert.ok(total(B.gpu) <= B.gpuMs + 1e-6, `${tier} at ${hz}: ${total(B.gpu)} ms of GPU`);
    assert.ok(total(B.cpu) <= B.cpuMs + 1e-6);
    assert.ok(B.gpuMs < B.frameMs * 0.91 && B.cpuMs < B.frameMs, "headroom is stated and kept");
  }
});

test("a feature, a pass or a number that is missing is an error that names it", () => {
  assert.match(problems(PASSES, without(["gpu", "high", "120", "clouds"])).join(), /GPU high at 120: no budget for "clouds"/);
  assert.match(problems(PASSES, without(["cpu", "60", "panel"])).join(), /CPU at 60: no budget for "panel"/);
  assert.match(problems(PASSES, without(["memory", "features", "terrain"])).join(), /memory: no gpuMB for "terrain"/);
  const fat = structuredClone(DATA); fat.gpu.high["120"].vegetation = 3.5;
  assert.match(problems(PASSES, fat).join(), /GPU high at 120: the features add up to 9\.40 ms, over the 7\.5 ms/);
  const more = structuredClone(DATA); more.features.birds = { label: "Birds", passes: [], code: [] };
  assert.match(problems(PASSES, more).join(), /GPU high at 60: no budget for "birds"/);
  assert.match(problems([...PASSES, "birds"]).join(), /GPU pass "birds" belongs to no feature/);
});

test("every pass the renderer's code times is one the profiler knows and a feature owns", () => {
  const files = readdirSync(HERO, { recursive: true }).filter((f) => f.endsWith(".js") && !/(^|\/)lab(-|\.)/.test(f));
  const names = new Set();
  // writes("x"), first("x"), last("x"), and the passes post.js, lighting.js and dof.js run by name.
  for (const f of files) {
    for (const m of read(f).matchAll(/(?:prof\??\.(?:writes|first|last)|stamp)\("([\w:-]+)"(?: \+ k)?\)/g)) names.add(m[1]);
    if (/^(post|lighting|dof)\.js$/.test(f)) for (const m of read(f).matchAll(/run\([^;\n]*?"([\w-]+)[<>]?"/g)) names.add(m[1]);
  }
  assert.ok(names.size > 25, "the scan found the passes: " + names.size);
  for (const n of names) assert.ok(PASSES.some((p) => p === n || (/^(shadow|weather)$/.test(n) && p.startsWith(n))), `the pass "${n}" is not in PASSES (renderer.js): it would run without a clock`);
});

test("a pass is its feature's, whichever slot its module was given", () => {
  assert.equal(featureOfPass("cloud-march"), "clouds");
  assert.equal(featureOfPass("gb:m1", ["m0", "veg"]), "vegetation");
  assert.equal(featureOfPass("sh2:m0", ["m0", "veg"]), "surface", "world/ has no name");
  assert.equal(featureOfPass("shB:m0", ["veg"]), "vegetation");
  assert.equal(featureOfPass("gb:m2", ["m0", "veg", "birds"]), null);
  assert.equal(featureOfPass("gb:veg"), "vegetation");
  assert.equal(featureOfPass("gbuffer"), "shared");
});

test("overlapping passes are charged once, by how far each moves the frame's end", () => {
  // The cloud march runs beside the G-buffer; 1 ms at the end has no clock on it.
  const iv = [["cloud-march", 0, 6], ["gbuffer", 1, 9], ["lighting", 9, 10], ["final", 11, 12]];
  const { busy, span, charge } = chargePasses(iv);
  assert.deepEqual(charge, { "cloud-march": 6, gbuffer: 3, lighting: 1, final: 1 });
  assert.equal(busy, 11); assert.equal(span, 12);
  const F = chargeFeatures(iv, { modules: ["m0", "veg"], shares: { vegetation: 0.5, terrain: 0.5 } });
  const of = (id) => F.out[FEATURES.indexOf(id)];
  assert.deepEqual([of("clouds"), of("vegetation"), of("terrain"), of("lighting"), of("post"), F.shared], [6, 1.5, 1.5, 1, 1, 3]);
  near(F.out.reduce((a, b) => a + b, 0), busy);
  assert.deepEqual(chargeFeatures([["birds", 0, 1]]).unowned, ["birds"]);
  assert.deepEqual(sharesOf([["gb:terrain", 0, 1], ["gb:m1", 1, 4], ["ao", 4, 9]], ["m0", "veg"]), { terrain: 0.25, vegetation: 0.75 });
  assert.equal(sharesOf(iv), null);
});

test("lower tiers spend less by the stated rule, and the SR-71 takes its time from the trees", () => {
  const hi = budgetFor({ tier: "high" }), lo = budgetFor({ tier: "low" }), sr = budgetFor({ vehicle: "sr71" });
  near(lo.gpu.clouds, 2.5 * (0.3 + 0.7 * 0.55 ** 2), 1e-3);
  for (const id of FEATURES) assert.ok(lo.gpu[id] <= hi.gpu[id]);
  near(sr.gpu.aircraft - hi.gpu.aircraft, hi.gpu.vegetation - sr.gpu.vegetation);
  assert.deepEqual([24, 30, 50, 60, 72, 90, 120, 144].map(rateFor), [30, 30, 60, 60, 60, 120, 120, 120]);
  assert.equal(budgetFor({ tier: "ultra", hz: 60 }).rate, 30, "ultra is judged at 30");
});

test("source files map to features, in the tree and as deployed", () => {
  assert.equal(featureOfSource("/x/web/lab/hero/veg/grass.js"), "vegetation");
  assert.equal(featureOfSource("https://gradsim.com/code/lab/hero/world/water.0123456789ab.js"), "water");
  assert.equal(featureOfSource("http://127.0.0.1:8000/lab/hero/world/roads.js?v=1"), "surface");
  assert.equal(featureOfSource("http://127.0.0.1:8000/panel.js"), "panel");
  assert.equal(featureOfSource("node:internal/timers"), null);
});

test("the file is strict JSON between its braces (tools/ and budget.py read it without running it)", () => {
  const text = readFileSync(new URL("../web/gfx/frame-budget.data.js", import.meta.url), "utf8");
  assert.deepEqual(JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1)), DATA);
});
