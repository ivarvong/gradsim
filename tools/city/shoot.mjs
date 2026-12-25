// Pictures of the sky page's New York from the places real photographs were taken, in node with no browser (scripts/webgpu-node: the page's
// own renderer on Dawn). judge.py reads what this writes.
//   GPU_NODE=<dir> node tools/city/shoot.mjs --views views.json --out dir [--only id,id] [--serve dir]
// A view: { id, lat, lon, h (m above the ellipsoid), bearing, el, fov (vertical, degrees), width, height, t (ISO), weather: { clouds, vis (km) } }.
import { mkdirSync, readFileSync, writeFileSync, existsSync, readdirSync } from "node:fs";
import { installGpu, readTexture, writePng, missing } from "../../scripts/webgpu-node/host.mjs";
import * as page from "../../test/support/page.mjs";

const arg = (k, d) => { const i = process.argv.indexOf("--" + k); return i < 0 ? d : process.argv[i + 1]; };
const realTimeout = setTimeout, alive = setInterval(() => {}, 1000), T0 = Date.now(), log = (...a) => console.log(((Date.now() - T0) / 1000).toFixed(1).padStart(7), ...a);
const out = arg("out", "out/city"), views = JSON.parse(readFileSync(arg("views"), "utf8")), only = arg("only")?.split(",");
mkdirSync(out, { recursive: true });
const wait = (ms) => new Promise((r) => { realTimeout(r, ms); });
const first = views.find((v) => !only || only.includes(v.id)), num = (x) => String(x);
page.drawing.real = true;
let $, unsettled = () => [];
const address = `?mode=observe&place=nyc&lat=${num(first.lat)}&lon=${num(first.lon)}&h=${num(first.h)}&ref=ellipsoid&bearing=${num(first.bearing)}&el=${num(first.el)}&fov=${num(first.fov)}&t=${first.t}&paused=1${first.vis ? `&vis=${first.vis}` : ""}${first.clouds ? "&show=clouds" : ""}${arg("extra", "")}`;
const sim = await page.observe(address, { width: first.width, height: first.height, setup(q) { installGpu(q); $ = q; globalThis.gradsimBoot = { mark() {}, working() {}, frame() {}, watch(f) { unsettled = f; } }; } });
const gpu = $("scene").gpuContext?.d.device;
if (!gpu) { console.error("the page did not start WebGPU"); process.exit(1); }
log("booted");
async function shoot(v) {
  if (globalThis.innerWidth !== v.width || globalThis.innerHeight !== v.height) { globalThis.innerWidth = v.width; globalThis.innerHeight = v.height; page.windowEvent("resize", {}); }
  sim.set({ lat: v.lat, lon: v.lon, h: v.h, ref: "ellipsoid", bearing: v.bearing, elevation: v.el, fov: v.fov, t: v.t, paused: true });
  sim.weather({ clouds: v.weather?.clouds ?? null, vis: v.weather?.vis ?? v.vis ?? null });
  if (v.layers) for (const [id, on] of Object.entries(v.layers)) sim.layer(id, on);
  // A new view's picture is the mean of its first frames, the first six read softly (post.js TAA): what a person standing still sees is there after
  // some forty, two thirds of a second. At 16 a view of Midtown had a tenth less detail than it keeps, and lighter blacks.
  let n = 0, waiting = [];
  for (;;) {
    page.frames(1, v.ms ?? (waiting.length === 1 && waiting[0] === "exposure" ? 250 : 0.01)); n++;          // nothing left but the eye: let it have its seconds
    await gpu.queue.onSubmittedWorkDone(); await wait(1);
    waiting = unsettled(); if (process.env.VERBOSE) { const g = sim.inspect("hero").gpuSample; log("  frame", n, waiting.join(), g ? Object.entries(g.passes).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([k, q]) => k + " " + q.toFixed(0)).join(", ") : ""); }
    if (n >= (v.frames ?? 40) && !waiting.length) break;
    if (n >= (v.most ?? 70)) break;
  }
  writePng(`${out}/${v.id}.png`, await readTexture(gpu, $("scene").gpuContext.getCurrentTexture()));
  if (process.argv.includes("--log")) { sim.tonemap(3); page.frames(1, 0.01); await gpu.queue.onSubmittedWorkDone(); writePng(`${out}/${v.id}.log.png`, await readTexture(gpu, $("scene").gpuContext.getCurrentTexture())); sim.tonemap(0); }
  const hero = sim.inspect("hero"), bytes = Object.fromEntries(Object.entries(hero.bytes ?? {}).map(([k, b]) => [k, +(b / 1e6).toFixed(1)]));
  writeFileSync(`${out}/${v.id}.json`, JSON.stringify({ view: v, frames: n, waiting, errors: hero.errors, bytes, city: sim.inspect("city") ?? null }, null, 1));
  log(v.id, "frames", n, waiting.length ? "waiting for " + waiting : "settled", "MB", Object.values(bytes).reduce((a, b) => a + b, 0).toFixed(0), "errors", hero.errors.length);
}
for (const v of views) if (!only || only.includes(v.id)) await shoot(v);
const serve = arg("serve");
if (serve) {
  mkdirSync(serve, { recursive: true }); const seen = new Set(readdirSync(serve)); log("serving");
  for (;;) { for (const f of readdirSync(serve)) if (!seen.has(f) && f.endsWith(".json")) { seen.add(f); await wait(50); for (const v of JSON.parse(readFileSync(`${serve}/${f}`, "utf8"))) try { await shoot(v); } catch (e) { log("failed", e.stack); } log("done", f); } await wait(200); if (existsSync(`${serve}/quit`)) process.exit(0); }
}
for (const [p, k] of missing) log("missing", k, p);
clearInterval(alive); process.exit(0);
