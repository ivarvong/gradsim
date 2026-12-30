// Pictures for the realism checks, in node with no browser: the flight page's own renderer on Dawn (scripts/webgpu-node), without the page's
// buttons, which no photograph has. One boot for each time of day.
//   GPU_NODE=<dir> node --js-float16array tools/realism/shoot.mjs --out dir [--views seat,post] [--size 1433x870x1] [--frames 40] [--extra "&k=v"] [--hide scenery,clouds] [--log]
import { mkdirSync, writeFileSync } from "node:fs";
import * as nodeModule from "node:module";
import { VIEWS, TIMES } from "./views.mjs";
const arg = (k, d) => { const i = process.argv.indexOf("--" + k); return i < 0 ? d : process.argv[i + 1]; };
const [W, H, dpr] = arg("size", "1433x870x1").split("x").map(Number), out = arg("out", "out/realism"), names = arg("views", "seat,post,right,climb").split(","), frames = Number(arg("frames", 40)), extra = arg("extra", ""), hide = arg("hide", "").split(",").filter(Boolean), raw = process.argv.includes("--log");
const when = VIEWS[names[0]].t; if (names.some((n) => VIEWS[n].t !== when)) throw new Error("one time of day a run: the page takes it from its address");
const T0 = Date.now(), log = (...a) => console.log(((Date.now() - T0) / 1000).toFixed(1).padStart(6), ...a);
mkdirSync(out, { recursive: true });
const WEB = new URL("../../web", import.meta.url).href;
nodeModule.registerHooks({ resolve: (s, c, next) => next(/^\/(lab|aircraft|gfx|[a-z-]+\.js$)/.test(s) ? WEB + s : s, c) });
const page = await import("../../test/support/page.mjs"), realTimeout = globalThis.setTimeout, alive = setInterval(() => {}, 500), host = await import("../../scripts/webgpu-node/host.mjs");
page.drawing.real = true; let $, unsettled = () => [];
const sim = await page.boot(`?mode=flight&vehicle=c172&t=${TIMES[when]}`, { width: W, height: H, coarse: false, extra: "&acaodirs=16" + extra, setup(q) {
  $ = q; globalThis.gradsimBoot = { mark() {}, working() {}, frame() {}, watch(f) { unsettled = f; } };
  host.installGpu(q); Object.defineProperty(globalThis, "devicePixelRatio", { value: dpr, writable: true, configurable: true });
  navigator.userAgent = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36";
} });
const wait = (ms) => new Promise((r) => { realTimeout(r, ms); }), scene = $("scene"), device = () => scene.gpuContext.d.device;
const errors = [], say = console.error; console.error = (...a) => { errors.push(a.map((v) => v?.message ?? String(v)).join(" ")); say(...a); };
log("booted", sim.renderer(), sim.tier()); sim.motion(0); sim.pause(true); await page.idle(1);
for (const id of hide) sim.layer(id, false);
for (const name of names) {
  const v = VIEWS[name], D = Math.PI / 180;
  sim.scene(false); if (v.start) sim.start(v.start); else sim.view(v.view);
  sim.pause(false); await page.fly(0.1); sim.pause(true); sim.camera({ mode: "cockpit", yaw: v.yaw * D, pitch: v.pitch * D });
  sim.scene(true); let n = 0;
  for (; n < Math.max(frames, 60); n++) { sim.scene(true); page.frames(1, 16.7); await device().queue.onSubmittedWorkDone(); await wait(1); if (n + 1 >= frames && !unsettled().length) break; }
  host.writePng(`${out}/${name}.png`, await host.readTexture(device(), scene.gpuContext.getCurrentTexture()));
  // What the lens hands the film, 16 stops from 2^-12 (post.js look 3): film.py puts it through a film of one's choosing.
  if (raw) { sim.tonemap(3); sim.scene(true); page.frames(1, 16.7); await device().queue.onSubmittedWorkDone(); host.writePng(`${out}/${name}.log.png`, await host.readTexture(device(), scene.gpuContext.getCurrentTexture())); sim.tonemap(0); }
  log(name, "frames", n + 1, unsettled().join() || "settled");
}
const h = sim.inspect("hero"), mb = Object.fromEntries(Object.entries(h.bytes).map(([k, b]) => [k, +(b / 1e6).toFixed(1)]));
writeFileSync(`${out}/facts-${when}.json`, JSON.stringify({ size: [W, H, dpr], errors, memory: mb, total: +Object.values(mb).reduce((a, b) => a + b, 0).toFixed(0) }, null, 1));
log("graphics memory", Object.values(mb).reduce((a, b) => a + b, 0).toFixed(0), "MB"); clearInterval(alive); process.exit(errors.length ? 1 : 0);
