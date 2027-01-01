// What stands in for a graphics chip on a computer without one: the real flight page on Dawn in node (scripts/webgpu-node/host.mjs).
//   GPU_NODE=<dir with webgpu and @napi-rs/canvas> node --expose-gc scripts/cd/graphics.mjs memory|picture c172|sr71 phone|laptop
// memory: every shader compiles, every call is valid, and the page's own count of graphics memory is under its limit
// (GRAPHICS_MB, web/lab/hero/fit.js), at the size where it is largest: a phone on its side. Nothing is drawn.
// picture: the cockpit by day, drawn in software (Mesa), is a picture and not a black one. Written to out/graphics/. A fifth of
// it lit: the Cessna's is 62 %, the SR-71's 39 % (a black cockpit around its windows), and both are 0 % when the table all
// daylight passes through stays empty (measured Dec 31, 2026).
// Neither says anything about frame times, or about how a real chip or browser behaves (docs/cd.md).
import * as nodeModule from "node:module";
import { mkdirSync } from "node:fs";

const [what, craft, size] = process.argv.slice(2), ROOT = new URL("../../", import.meta.url).href, WEB = ROOT + "web";
if (!["memory", "picture"].includes(what) || !["c172", "sr71"].includes(craft) || !["phone", "laptop"].includes(size)) { console.error("memory|picture c172|sr71 phone|laptop"); process.exit(2); }
if (what === "memory") process.env.GPU_BACKEND = "null";   // before host.mjs opens the adapter
nodeModule.registerHooks({ resolve: (s, c, next) => next(/^\/(lab|aircraft|gfx|[a-z-]+\.js$)/.test(s) ? WEB + s : s, c) });   // the page's import map
const realTimeout = globalThis.setTimeout, wait = (ms) => new Promise((r) => { realTimeout(r, ms); }), alive = setInterval(() => {}, 500);
const page = await import(ROOT + "test/support/page.mjs"), host = await import(ROOT + "scripts/webgpu-node/host.mjs");
page.drawing.real = true;
const phone = size === "phone", sizes = { memory: phone ? [956, 440, 3] : [1512, 860, 2], picture: phone ? [440, 796, 1] : [720, 450, 1] };
const [width, height, ratio] = sizes[what];
let $;
const sim = await page.boot(`?mode=flight&vehicle=${craft}&t=2026-06-21T16:00:00Z`, { width, height, coarse: phone, extra: what === "picture" ? "&acaodirs=16" : "", setup(q) {
  $ = q; globalThis.gradsimBoot = { mark() {}, working() {}, frame() {}, watch() {} };
  host.installGpu(q);
  Object.defineProperty(globalThis, "devicePixelRatio", { value: ratio, writable: true, configurable: true });
  navigator.userAgent = phone ? "Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Mobile/15E148 Safari/604.1"
    : "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36";
} });
const { GRAPHICS_MB } = await import(WEB + "/lab/hero/fit.js");   // not before the page: it looks at the screen as it loads
const gpu = $("scene").gpuContext?.d.device, faults = [];
if (!gpu) { console.error("FAULT the page did not start WebGPU"); process.exit(1); }
sim.start("final", 1460); sim.pause(true);
// Counted in pictures shown: the first one waits for the clouds' map and a frame that is not shown (lab/hero/renderer.js).
const frames = async (n) => { for (const t = Date.now(), until = sim.inspect("hero").pictures + n; sim.inspect("hero").pictures < until && Date.now() - t < 600e3;) { sim.scene(true); page.frames(1, 16.7); await gpu.queue.onSubmittedWorkDone(); await wait(1); } };
await frames(what === "memory" ? 30 : 60);
let said;
if (what === "memory") {
  for (let i = 0; i < 6; i++) { await wait(60); globalThis.gc?.(); }
  const h = sim.inspect("hero"), mb = Object.values(h.bytes).reduce((a, b) => a + b, 0) / 1e6;
  said = `${mb.toFixed(0)} MB of ${GRAPHICS_MB[h.fit]}`;
  if (!(mb > 100 && mb <= GRAPHICS_MB[h.fit])) faults.push(`graphics memory: ${said}`);
} else {
  const px = await host.readTexture(gpu, $("scene").gpuContext.getCurrentTexture());
  mkdirSync("out/graphics", { recursive: true }); host.writePng(`out/graphics/${craft}-${size}.png`, px, []);
  const d = px.data; let lit = 0, sum = 0; const seen = new Set();
  for (let i = 0; i < d.length; i += 4) { const v = 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2]; sum += v; if (v > 48) lit++; seen.add((d[i] >> 4) << 8 | (d[i + 1] >> 4) << 4 | d[i + 2] >> 4); }
  const n = d.length / 4;
  said = `${(100 * lit / n).toFixed(0)} % lit, mean ${(sum / n).toFixed(0)} of 255, ${seen.size} colours`;
  if (lit / n < 0.2 || seen.size < 100) faults.push(`the picture is dark or flat: ${said}`);
}
if (sim.inspect("hero").fit !== (phone ? "phone" : "full")) faults.push(`the page took this for a ${sim.inspect("hero").fit} screen`);
const errors = sim.inspect("hero").errors;
if (errors.length) faults.push(`${errors.length} WebGPU errors: ${errors.slice(0, 3).join(" | ")}`);
if (host.missing.size) faults.push(`files the page asked for and did not get: ${[...host.missing.keys()].slice(0, 5).join(", ")}`);
console.log(`${what} ${craft} ${size} ${width}x${height}: ${said}`);
for (const f of faults) console.log("FAULT " + f);
clearInterval(alive); process.exit(faults.length ? 1 : 0);
