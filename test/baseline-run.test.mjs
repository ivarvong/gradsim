// tools/baseline.py from end to end without a browser: the whole file runs against a stand-in for Playwright
// (support/baseline-dry.py), every address it opens goes through the page's own parser, and the script it flies with
// (FLY) runs on the real flight page under node. It once failed on the Mac at its first flight, because the parser had
// never heard of the flags it opens the page with. On the real renderer: tools/webgpu/fly.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { FEATURES } from "../web/gfx/frame-budget.js";
import { parsePlant } from "../web/gfx/plant.js";
import { MEASURE_KEYS, TOOL_KEYS, buildUrl, catalogFromWorld, parseScene } from "../web/scene.js";
import { supported, boot, frames, idle } from "./support/page.mjs";

const read = (p) => readFileSync(new URL("../" + p, import.meta.url), "utf8"), json = (p) => JSON.parse(read(p));
const catalog = catalogFromWorld(json("web/world/regions.json"), json("web/world/world.json").ephemeris);
const made = { rows: FEATURES.map((id) => ({ id, late: 0, cpu: { p50: 0.1 }, gpu: { p50: 0.1 }, memory: { bytes: 1e6 } })), main: { p50: 1, p95: 2 }, slo: { due: 100, late: 0, onTime: 1, burn: 0 }, blocks: [], hz: 60, samples: 9, cost: { perFrameMs: 0.01 },
  outside: 0, unmeasured: 0, refresh: 120, render: [2560, 1600], out: [2560, 1600], memory: { heap: 5e8, wasm: 2e7 }, otlp: { traces: {}, metrics: {} } };

/** Run baseline.py dry: { code, screen, said, opened, sent, saved (its JSON), files, ... }. */
function dry(args = [], { flight = made, refuse = null } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "baseline-"));
  try {
    writeFileSync(join(dir, "in.json"), JSON.stringify({ flight, refuse }));
    const r = spawnSync("python3", [fileURLToPath(new URL("support/baseline-dry.py", import.meta.url)), join(dir, "in.json"), join(dir, "out.json"), "--out", join(dir, "runs"), ...args], { encoding: "utf8", timeout: 60000 });
    const files = readdirSync(join(dir, "runs")), saved = files.find((f) => /^\d.*\d\.json$/.test(f));
    return { code: r.status, screen: r.stdout, said: r.stderr, files, saved: saved && JSON.parse(readFileSync(join(dir, "runs", saved), "utf8")), ...JSON.parse(readFileSync(join(dir, "out.json"), "utf8")) };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
const queryOf = (url) => new URL(url).search, flightsOf = (r) => r.opened.filter((u) => new URL(u).pathname === "/").map(queryOf);

const runs = { c172: dry(), sr71: dry(["--vehicle", "sr71"]) };

for (const [vehicle, r] of Object.entries(runs)) test(`${vehicle}: the whole of baseline.py runs, and every address it opens is a flight the page accepts`, () => {
  assert.equal(r.code, 0, r.said + r.screen); assert.equal(r.open, 0, "every context is closed");
  assert.equal(r.opened.length, 9); const flights = flightsOf(r); assert.equal(flights.length, 5, "60, 120, the profiles and two plants");
  const scenes = flights.map((q) => { const p = parseScene(q, catalog); assert.ok(p.ok, `${q}: ${p.error?.message}`); return p.scene; });
  for (const s of scenes) { assert.equal(s.kind, "flight"); assert.equal(s.vehicle, vehicle); assert.equal(s.start, "final"); assert.equal(s.tools.quality, "high"); assert.equal(s.tools.r, "2"); }
  const of = (k) => flights.map((q) => new URLSearchParams(q).get(k));
  assert.deepEqual(of("hz"), ["60", "120", "60", "60", "60"]); for (const p of of("plant").filter(Boolean)) assert.ok(parsePlant(p), p);
  assert.equal(of("plant").filter(Boolean).length, 2);
  assert.match(r.screen, /^ 60 fps: YES\./m); assert.match(r.screen, /^120 fps: YES\./m); assert.match(r.screen, /Self-check: 6 ms planted in Water \(GPU\) read as 6\.00; 6 ms planted in .* \(main thread\) read as 6\.00\./); assert.doesNotMatch(r.screen, /WRONG|DID NOT RUN/);
  assert.equal(r.saved.vehicle, vehicle); assert.equal(r.saved.profile.gc.count, 1); assert.deepEqual(Object.keys(r.saved.flights), ["60", "120"]);
  for (const end of [".cpuprofile", ".heapprofile", ".trace.json", "-60.otlp-traces.json", "-120.otlp-metrics.json", "latest.json"]) assert.ok(r.files.some((f) => f.endsWith(end)), end);
});

test("a flight that is refused is said at once and loses only itself", () => {
  const r = dry([], { refuse: "hz=60" });
  assert.equal(r.code, 2); assert.match(r.said, /FAILED: the flight at 60: the game refused the address: no/);
  assert.match(r.screen, /DID NOT RUN: the flight at 60/); assert.match(r.screen, /^ 60 fps: NOT KNOWN/m); assert.match(r.screen, /^120 fps: YES/m);
  assert.equal(Object.keys(r.saved.views).length, 4, "the views' costs are kept"); assert.ok(r.saved.flights["120"]);
  const all = dry(["--quick"], { refuse: "mode=flight" });
  assert.equal(all.code, 2); assert.match(all.screen, /120 fps: NOT KNOWN\..*no flight was recorded/); assert.match(all.screen, /GPU memory: not counted/); assert.doesNotMatch(all.screen, /NaN|undefined/);
  assert.equal(Object.keys(all.saved.views).length, 2);
});

test("the flags for measuring are accepted and never go into a link; every flag the page reads is one it accepts", () => {
  const q = "?mode=flight&vehicle=sr71&quality=high&" + MEASURE_KEYS.map((k) => `${k}=1`).join("&"), p = parseScene(q, catalog);
  assert.ok(p.ok, p.error?.message);
  const link = new URLSearchParams(buildUrl(p.scene, catalog)); assert.equal(link.get("quality"), "high");
  for (const k of MEASURE_KEYS) { assert.ok(!link.has(k), k); assert.ok(!(k in p.scene.tools), k); assert.ok(!TOOL_KEYS.includes(k), k); }
  assert.equal(parseScene("?budget=1", catalog).scene.kind, "flight", "as a query of only tool flags always was"); assert.equal(parseScene("", catalog).scene.kind, "flight");
  assert.equal(parseScene("?mode=flight&hz=", catalog).ok, false); assert.equal(parseScene("?mode=flight&hzz=60", catalog).error.code, "unknown-parameter");
  const read1 = [...read("web/flight-page.js").matchAll(/\bparams\.(?:get|has)\("([^"]+)"\)/g)].map((m) => m[1]), keys = [...new Set(read1)];
  assert.ok(keys.length > 15 && keys.includes("hz"));
  const refused = keys.filter((k) => parseScene(`?mode=flight&${k}=1`, catalog).error?.code === "unknown-parameter"); assert.deepEqual(refused, []);
});

test("the script it flies with runs on the flight page, and the address bar's link comes out clean", { skip: supported ? false : "this node cannot replace a module (module.registerHooks)" }, async () => {
  const address = flightsOf(runs.c172)[0], state = () => (0, eval)(`(${runs.c172.ready})()`);
  let queue = []; const install = () => { const slot = requestAnimationFrame, run = (t) => { const q = queue; queue = []; for (const f of q) f(t); }; globalThis.requestAnimationFrame = (f) => { queue.push(f); slot(run); return queue.length; }; };
  const sim = await boot(address, { setup: install });
  frames(3); assert.equal(state(), "ready"); assert.equal(sim.paused(), true, "it waits for the hand-off");
  // The renderer is a stub under node: it is only asked what it is and at what size it drew.
  const hero = Object.assign(Object.create(sim), { renderer: () => "hero", inspect: (id) => (id === "hero" ? { errors: [], render: [1280, 800], out: [1280, 800] } : sim.inspect(id)) });
  globalThis.sim = hero;
  let r = null, error = null; (0, eval)(`(${runs.c172.fly})`)({ seconds: 5, heap: false }).then((x) => { r = x; }, (e) => { error = e; });
  for (let i = 0; i < 900 && !r && !error; i++) { frames(1); await new Promise((done) => setImmediate(done)); }
  assert.equal(error, null); assert.ok(r, "it ended");
  assert.equal(r.hz, 60); assert.ok(r.frames > 290 && r.slo.due > 290 && r.slo.late === 0, JSON.stringify(r.slo)); assert.equal(r.rows.length, FEATURES.length); assert.ok(r.memory.wasm > 1e6);
  const full = dry([], { flight: JSON.parse(JSON.stringify(r)) }); assert.ok([0, 1].includes(full.code), full.said); assert.match(full.screen, / 60 fps: /); assert.doesNotMatch(full.screen, /NaN|undefined|DID NOT RUN/);
  for (const k of MEASURE_KEYS) assert.ok(!new URLSearchParams(buildUrl(parseScene(address, catalog).scene, catalog)).has(k));
  await idle(1);
});
