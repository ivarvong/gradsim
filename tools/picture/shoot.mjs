// Pictures of the real flight page for the picture check, in node with no browser: the page's renderer on Dawn (scripts/webgpu-node),
// on a software GPU. The page, its layout, its renderer and its shaders are the shipped ones. check.py judges what this writes; on a computer with Chromium, check.py takes its own.
//   GPU_NODE=<dir> node tools/picture/shoot.mjs --size 440x796x3 --out dir [--steps 0,1,2] [--views runway,woods]
import { mkdirSync, writeFileSync } from "node:fs";
import * as nodeModule from "node:module";
import { VIEWS, place, facts } from "./views.mjs";
import { paintButtons } from "./buttons.js";

const arg = (k, d) => { const i = process.argv.indexOf("--" + k); return i < 0 ? d : process.argv[i + 1]; };
const [W, H, dpr] = arg("size", "440x796x3").split("x").map(Number), out = arg("out", "out/picture"), phone = arg("device", W < 600 || H < 600 ? "phone" : "desktop") === "phone";
const steps = arg("steps", "0").split(",").map(Number), views = arg("views", Object.keys(VIEWS).join(",")).split(","), frames = Number(arg("frames", 0)), extra = arg("extra", "");
const T0 = Date.now(), log = (...a) => console.log(((Date.now() - T0) / 1000).toFixed(1).padStart(6), ...a);
mkdirSync(out, { recursive: true });
// page.js names the page's modules as the page's server does.
const WEB = new URL("../../web", import.meta.url).href;
nodeModule.registerHooks({ resolve: (s, c, next) => next(/^\/(lab|aircraft|gfx|[a-z-]+\.js$)/.test(s) ? WEB + s : s, c) });

const page = await import("../../test/support/page.mjs"), realTimeout = globalThis.setTimeout, alive = setInterval(() => {}, 500);
const agent = phone ? "Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Mobile/15E148 Safari/604.1" : "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36";
const host = await import("../../scripts/webgpu-node/host.mjs");
page.drawing.real = true;
let $, unsettled = () => [];
const sim = await page.boot(`?mode=flight&vehicle=c172&t=2026-12-24T19:02:00Z`, { width: W, height: H, coarse: phone, extra: "&acaodirs=16" + extra, setup(q) {
  $ = q; globalThis.gradsimBoot = { mark() {}, working() {}, frame() {}, watch(f) { unsettled = f; } };
  host.installGpu(q); Object.defineProperty(globalThis, "devicePixelRatio", { value: dpr, writable: true, configurable: true }); navigator.userAgent = agent;
} });
const wait = (ms) => new Promise((r) => { realTimeout(r, ms); }), scene = $("scene");
log("booted", sim.renderer(), sim.device(), sim.tier());
// A renderer that gives up says so once and leaves the canvas as it was: that is a fault in the picture, whatever is on it.
const errors = [], say = console.error; console.error = (...a) => { errors.push(a.map((v) => v?.message ?? String(v)).join(" ")); say(...a); };
sim.pause(true); await page.idle(1);
const put = (name) => place(sim, name, { hold: page.hold, fly: page.fly, finger: phone && (() => page.windowEvent("pointerdown", { pointerId: 9, pointerType: "touch", button: 0 })) });
for (const name of views) {
  await put(name); log(name, "placed");
  for (const step of steps) {
    const was = phone ? sim.governStep(step) : { label: sim.tier() };
    // The frames that the clouds and the exposure need to come to rest.
    if (VIEWS[name].moving && step !== steps[0]) await put(name);
    sim.scene(true); let n = 0; const least = frames || 64, most = frames || 80;
    for (; n < most; n++) {
      sim.scene(true); page.frames(1, 16.7);
      await scene.gpuContext.d.device.queue.onSubmittedWorkDone();
      await wait(1);
      if (n % 8 === 0) log("  frame", n, unsettled().join());
      if (n + 1 >= least && !unsettled().length && (!sim.ready || sim.ready())) break;
    }
    // Then the flight goes on for two thirds of a second, where a view is of what moves, with the pilot's head moving as it does for a
    // visitor, and is paused: a browser draws one more frame of it, and that is the picture that stays.
    if (VIEWS[name].moving) { sim.pause(false); for (let k = 0; k < 41; k++) { if (k === 40) sim.pause(true); page.frames(1, 16.7); await scene.gpuContext.d.device.queue.onSubmittedWorkDone(); await wait(1); } }
    const picture = await host.readTexture(scene.gpuContext.d.device, scene.gpuContext.getCurrentTexture());
    const id = `${name}-${step}`;
    // With the page's buttons on it, as a visitor has it.
    const buttons = new OffscreenCanvas(W * dpr, H * dpr);
    { const g = buttons.getContext("2d"); g.scale(dpr, dpr); paintButtons(g, sim.layout(), { W, H, hands: sim.hands(), make: (p) => new host.Path2D(p), flaps: Math.round(sim.controls().flown.flaps / 10) || 0 }); }
    host.writePng(`${out}/${id}.png`, picture, [$("inst").real, $("c").real, buttons]);
    writeFileSync(`${out}/${id}.json`, JSON.stringify({ view: name, moving: !!VIEWS[name].moving, step, label: was.label, renderer: sim.renderer(), device: sim.device(), dpr, errors, ...await facts(sim, W, H) }));
    log(id, was.label, "frames", n + 1, unsettled().join() || "settled");
    // The same moment without its trees: what the crowns hide is the difference (judge.py crowns).
    if (VIEWS[name].moving) {
      sim.layer("scenery", false);
      for (let k = 0; k < 32; k++) { sim.scene(true); page.frames(1, 16.7); await scene.gpuContext.d.device.queue.onSubmittedWorkDone(); await wait(1); }
      host.writePng(`${out}/${id}-treeless.png`, await host.readTexture(scene.gpuContext.d.device, scene.gpuContext.getCurrentTexture()), []);
      sim.layer("scenery", true); log(id, "treeless");
    }
  }
}
{
  // Its memory, by the renderer's own ledger (gfx/gpu-ledger.js), against the line it was sized for (lab/hero/fit.js).
  const { GRAPHICS_MB } = await import("../../web/lab/hero/fit.js"), h = sim.inspect("hero"), mb = Object.fromEntries(Object.entries(h.bytes).map(([k, b]) => [k, +(b / 1e6).toFixed(1)])), total = Object.values(mb).reduce((a, b) => a + b, 0);
  writeFileSync(`${out}/memory.json`, JSON.stringify({ fit: h.fit, scene: h.render, output: h.out, total: +total.toFixed(0), limit: GRAPHICS_MB[h.fit], features: mb }, null, 1));
  if (globalThis.__pagemem) { const p = await globalThis.__pagemem(); writeFileSync(`${out}/pagemem.json`, JSON.stringify(p, null, 1)); log("page memory: heap", p.heapMB, "typed arrays", p.typedMB, "MB"); }
  log("graphics memory", total.toFixed(0), "MB of", GRAPHICS_MB[h.fit], JSON.stringify(mb));
}
const { describe } = await import("./page.js"), d = describe((w, h) => new OffscreenCanvas(w, h), { W, H });
for (const [k, c] of Object.entries(d.cells)) { writeFileSync(`${out}/${k}.png`, c.canvas.toBuffer("image/png")); delete c.canvas; }
writeFileSync(`${out}/geometry.json`, JSON.stringify(d));
clearInterval(alive); process.exit(errors.length ? 1 : 0);
