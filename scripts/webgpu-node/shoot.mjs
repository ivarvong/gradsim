// Stills of the flight page drawn by its WebGPU renderer, in node on a software GPU (host.mjs).
//   GPU_NODE=<dir with webgpu and @napi-rs/canvas> node scripts/webgpu-node/shoot.mjs <plan.mjs | '?mode=flight&r=2...'> <outdir>
// A plan exports { address, width, height, shots: [{ name, setup(sim, page), frames }] }.
import { mkdirSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { installGpu, readTexture, writePng, missing } from "./host.mjs";
import * as page from "../../test/support/page.mjs";

const realTimeout = setTimeout;   // the page's own timers are unref'd by page.mjs
const [what, out = "shots"] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const plan = what.endsWith(".mjs") ? (await import(pathToFileURL(resolve(what)).href)).default : { address: what, shots: [{ name: "still" }] };
// SIZE=640x400, EXTRA="&veg=0" and ONLY=name,name make a quick look of a slow plan.
const [W, H] = process.env.SIZE?.split("x").map(Number) ?? [plan.width ?? 960, plan.height ?? 600], only = process.env.ONLY?.split(",");
const FRAMES = Number(process.env.FRAMES ?? 0);
const alive = setInterval(() => {}, 1000), T0 = Date.now(), log = (...a) => console.log(((Date.now() - T0) / 1000).toFixed(1).padStart(7), ...a);
page.drawing.real = true;
let $, unsettled = () => [];
/** The sky page (web/observer-page.js) in place of the flight page. */
async function observer(address, { width, height, setup }) {
  page.install(width, height, false); const $ = document.getElementById; setup($);
  location.search = address; location.href = location.origin + location.pathname + address;
  const { catalogFromWorld, parseScene } = await import("../../web/scene.js"), json = async (f) => (await fetch(f)).json();
  const parsed = parseScene(address, catalogFromWorld(await json("world/regions.json"), (await json("world/world.json")).ephemeris), "");
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.error));
  await (await import("../../web/observer-page.js")).runObserver({ params: new URLSearchParams(address), scene: parsed.scene, sceneCanvas: $("scene"), touch: $("c"), showMsg: log });
  return globalThis.sim ?? window.sim;
}
const start = (address, o) => (/[?&](mode=observe|preset=)/.test(address) ? observer(address, o) : page.boot(address, o));
const sim = await start(plan.address, { width: W, height: H, extra: (plan.extra ?? "&acaodirs=16") + (process.env.EXTRA ?? ""), setup(q) { installGpu(q); $ = q; globalThis.gradsimBoot = { mark() {}, working() {}, frame() {}, watch(f) { unsettled = f; } }; } });
const gpu = $("scene").gpuContext?.d.device;
log("booted:", sim.renderer(), "missing files:", missing.size);
if (!gpu) { console.error("the page did not start WebGPU"); process.exit(1); }
const wait = (ms) => new Promise((r) => { realTimeout(r, ms); });
sim.pause(true);
const shoot = async (shots) => { for (const shot of shots) {
  if (only && !only.includes(shot.name)) { await shot.setup?.(sim, page, log); continue; }
  await shot.setup?.(sim, page, log);
  sim.scene(true);
  let n = 0, waiting = [];
  while (n < (FRAMES || (shot.frames ?? 80))) {
    const t = Date.now();
    sim.scene(true); page.frames(1, shot.ms ?? 0.01); n++;
    await gpu.queue.onSubmittedWorkDone(); await wait(1);
    if (process.env.VERBOSE) { const g = sim.inspect("hero").gpuSample; log("frame", n, Date.now() - t, "ms here;", g ? Object.entries(g.passes).sort((a, b) => b[1] - a[1]).slice(0, 7).map(([k, v]) => k + " " + v.toFixed(0)).join(", ") : ""); }
    waiting = unsettled();
    if (n >= (FRAMES || (shot.least ?? 16)) && !waiting.length) break;
  }
  writePng(`${out}/${shot.name}.png`, await readTexture(gpu, $("scene").gpuContext.getCurrentTexture()), shot.hud ? [$("inst").real, $("c").real] : []);
  log(shot.name, "frames", n, waiting.length ? "waiting for " + waiting : "settled", shot.after ? JSON.stringify(await shot.after(sim, page)) : "");
}
};
await shoot(plan.shots);
// SERVE=<dir>: stay up and shoot every plan file dropped there (its shots only: the page is not started again).
if (process.env.SERVE) {
  const { readdirSync } = await import("node:fs"), seen = new Set(readdirSync(process.env.SERVE));
  log("serving", process.env.SERVE);
  for (;;) {
    for (const f of readdirSync(process.env.SERVE)) if (!seen.has(f) && f.endsWith(".mjs")) { seen.add(f); await wait(50); if (f === "quit.mjs") process.exit(0); try { await shoot((await import(pathToFileURL(resolve(process.env.SERVE, f)).href)).default.shots); } catch (e) { log("failed", f, e.stack); } log("done", f); }
    await wait(200);
  }
}
const errors = sim.inspect("hero").errors;
log("GPU errors:", errors.length, errors.slice(0, 3).join("\n"));
for (const [p, k] of missing) log("missing", k, p);
clearInterval(alive); process.exit(0);
