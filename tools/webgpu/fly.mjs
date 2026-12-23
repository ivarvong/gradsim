// tools/baseline.py's flights on the REAL flight page and its WebGPU renderer, in node on a software GPU: the address
// goes through the page's parser, the page starts, and baseline.py's own script flies it. It shows that the tool runs
// to its end and what the recorder holds then. Its clock runs slow (SLOW) and no time from here is a frame time.
//   GPU_NODE=<dir with webgpu and @napi-rs/canvas> node tools/webgpu/fly.mjs [--vehicle sr71] [--hz 120] [--plant water:gpu:6] [--size 320x200] [--seconds 1]
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { installGpu } from "../../scripts/webgpu-node/host.mjs";
import * as page from "../../test/support/page.mjs";

const arg = (k, d) => { const i = process.argv.indexOf("--" + k); return i < 0 ? d : process.argv[i + 1]; };
const SLOW = 50, realTimeout = setTimeout, T0 = Date.now(), log = (...a) => console.log(((Date.now() - T0) / 1000).toFixed(0).padStart(5) + " s ", ...a);
const alive = setInterval(() => {}, 1000), tools = fileURLToPath(new URL("..", import.meta.url));
const B = JSON.parse(execFileSync("python3", ["-c", "import sys,json; sys.path.insert(0,sys.argv[1]); sys.dont_write_bytecode=True; import baseline as b; print(json.dumps({'fly':b.FLY,'ready':b.READY,'flight':b.FLIGHT,'t':b.T}))", tools]));
const extra = (arg("vehicle", "c172") === "c172" ? "" : `&vehicle=${arg("vehicle")}`), plant = arg("plant") ? `&plant=${arg("plant")}` : "";
const address = B.flight.replace("{t}", B.t).replace("{hz}", arg("hz", "60")).replace("{extra}", plant + extra).slice(1);
const [width, height] = arg("size", "320x200").split("x").map(Number);
log(address);
let queue = [], last = 0, $;
// Node 22 has no Float16Array: the half floats' bits in a Uint16Array, converted by set() (as headless.mjs does).
if (!globalThis.Float16Array) {
  const f = new Float32Array(1), u = new Uint32Array(f.buffer);
  const half = (v) => { f[0] = v; const x = u[0], s = (x >>> 16) & 0x8000, e = ((x >>> 23) & 255) - 112, m = x & 0x7fffff; return e >= 31 ? s | 0x7c00 : e > 0 ? s | (e << 10) | (m >>> 13) : e > -11 ? s | ((m | 0x800000) >>> (14 - e)) : s; };
  globalThis.Float16Array = class extends Uint16Array { set(src, at = 0) { for (let i = 0; i < src.length; i++) this[at + i] = half(src[i]); } };
}
const now = () => 1000 + (Date.now() - T0) / SLOW;
const sim = await page.boot(address, { width, height, extra: "&acaodirs=16", setup(q) {
  $ = q; installGpu($); globalThis.gradsimBoot = new Proxy({}, { get: () => () => {} });
  // The page is served from this machine, as baseline.py serves it; a real browser runs every frame callback, and its clock moves inside a frame.
  location.hostname = "127.0.0.1";
  const slot = requestAnimationFrame, run = (t) => { const q = queue; queue = []; for (const f of q) f(t); };
  globalThis.requestAnimationFrame = (f) => { queue.push(f); slot(run); return queue.length; };
  performance.now = now;
} });
log("started:", sim.renderer(), "ready:", (0, eval)(`(${B.ready})()`));
// A software GPU falls behind: every wait of the page's is also a wait for the work it has handed over.
const idle = () => $("scene").gpuContext.d.device.queue.onSubmittedWorkDone();
globalThis.setTimeout = (f, ms) => { const t = realTimeout(async () => { await idle(); f(); }, ms); t.unref?.(); return t; };
const told = setInterval(() => log(`frame ${sim.frameCount()}, recorded ${sim.meter.frame}, exposure frame ${sim.inspect("hero").frame}`), 20000);
let done = false;
last = now();
(async () => { while (!done) { const t = now(); page.frames(1, t - last); last = t; await idle(); await new Promise((r) => realTimeout(r, 1)); } })().catch((e) => { console.error(e); process.exit(1); });
let r; try { r = await (0, eval)(`(${B.fly})`)({ seconds: Number(arg("seconds", 1)), heap: false }); } catch (e) { log("FAILED:", e.message); process.exit(1); }
done = true; clearInterval(told);
const { otlp, blocks, rows, ...rest } = r;
log(JSON.stringify(rest)); log(`${otlp.traces.resourceSpans[0].scopeSpans[0].spans.length} spans; ${blocks.length} blocks`);
for (const x of rows) console.log(x.id.padEnd(12), "GPU", x.gpu.p50 === null ? "-" : x.gpu.p50.toFixed(1), "main", x.cpu.p50?.toFixed(2), "MB", (x.memory.bytes / 1e6).toFixed(0));
if (arg("json")) writeFileSync(arg("json"), JSON.stringify(r));
clearInterval(alive); process.exit(0);
