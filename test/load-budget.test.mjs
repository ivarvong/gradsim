// The load budget (web/gfx/load-budget.data.js): the real page and its real renderer start under node on a device that only
// counts (support/gpu-stub.mjs), up to the first picture and, Fly pressed there, the flight's first tick. What was asked for by then is held to the budget.
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { brotliCompressSync, constants } from "node:zlib";
import budget from "../web/gfx/load-budget.data.js";
import * as page from "./support/page.mjs";
import { installGpuStub } from "./support/gpu-stub.mjs";

const WEB = fileURLToPath(new URL("../web/", import.meta.url)), skip = page.supported ? false : "needs module.registerHooks (node 22.15)";
after(() => setTimeout(() => process.exit(), 20));   // the rest of the world would go on arriving

const pathOf = (url) => { const u = String(url), p = u.startsWith("file:") ? relative(WEB, fileURLToPath(u)) : new URL(u, "http://localhost/").pathname.slice(1); return p; };
/** The static modules under `roots`, as a browser would load them. */
function graph(roots) {
  const seen = new Set(), walk = (f) => { if (seen.has(f)) return; seen.add(f); for (const m of readFileSync(f, "utf8").matchAll(/(?:\bfrom\s*|^\s*import\s+)(["'])(\.{1,2}\/[^"']+)\1/gm)) walk(resolve(dirname(f), m[2])); };
  roots.forEach((f) => walk(resolve(WEB, f))); return [...seen];
}

// A night with the Moon high over Westchester, when the sky asks for all it has: its face and the stars. By the hour of the run it would ask for less now and then.
const MOONLIT = "2027-01-21T03:00:00Z";
let first = null;
/** Start the page and stop at its first picture: { files: Map(path -> { bytes, low, wave }), gpu }. A file's wave is one
 *  more than the last wave that had arrived when it was asked for: how many round trips came before it. */
async function start() {
  if (first) return first;
  const alive = setInterval(() => {}, 50), files = new Map(); let gpu, done, arrived = 0, drawn = 0;
  const picture = new Promise((r) => { done = r; });
  page.drawing.real = true;
  page.boot("?mode=flight&t=" + MOONLIT, { extra: "&acd=0.1", setup($) {   // a coarse airframe: the meshes are made here, and take most of the test's time
    gpu = installGpuStub($); globalThis.gradsimBoot = new Proxy({}, { get: () => () => {} });
    const get = fetch;
    globalThis.fetch = async (url, o) => {
      const p = pathOf(url), low = o?.priority === "low", wave = arrived + 1; let bytes = 0; try { bytes = statSync(WEB + p).size; } catch { /* not there: a 404 costs its round trip */ }
      if (!files.has(p)) files.set(p, { bytes, low, wave });
      await new Promise((r) => setTimeout(r, 25)); if (!low) arrived = Math.max(arrived, files.get(p).wave);
      return get(p, o);
    };
    // Fly is pressed on the first picture; what has been asked for is counted at the flight's first tick.
    let frame1 = 0; performance.mark = (m) => { if (m === "sim:frame1") { frame1 = drawn; page.press("Enter"); } if (m === "sim:fly") done({ files: new Map(files), gpu: { ...gpu }, pictures: drawn - frame1 }); };
  } }).catch(done);
  const frames = setInterval(() => { drawn++; page.frames(1); }, 5), r = await picture;
  clearInterval(alive); clearInterval(frames);
  if (r instanceof Error) throw r;
  return first = r;
}
const within = (name, value) => { const { max, unit } = budget.first[name]; assert.ok(value <= max, `${name}: ${Math.round(value * 10) / 10} ${unit} before the first picture, over its budget of ${max} (web/gfx/load-budget.data.js)`); return value; };

test("the first picture's downloads are within the load budget", { skip }, async (t) => {
  const { files } = await start(), own = [...files].filter(([, f]) => !f.low);
  t.diagnostic(own.map(([p, f]) => `${p} ${(f.bytes / 1e3).toFixed(0)} kB`).join("; "));
  t.diagnostic(`${within("files", own.length)} files, ${within("fileMB", own.reduce((n, [, f]) => n + f.bytes, 0) / 1e6).toFixed(1)} MB`);
});
test("what comes in behind the first picture is not asked for before it, but at low priority", { skip }, async () => {
  const { files } = await start(), late = /simobj|simbld|streets-|vegmap-|vegcrown|vegndvi|baked\/(parking|infra|ground-classes)/;
  assert.deepEqual([...files].filter(([p, f]) => late.test(p) && !f.low && !p.endsWith(".json")).map(([p]) => p), []);
  const sky = [...files].filter(([p]) => /^world\/(moon|stars)-/.test(p)); assert.deepEqual(sky.map(([p, f]) => [p.match(/moon|stars/)[0], f.low]).sort(), [["moon", true], ["stars", true]], "the sky asked for the Moon's face and the stars, and the picture waits for neither");
});
test("the first picture's files are asked for together, not one after another", { skip }, async (t) => {
  // The photograph's tiles are asked for too, but the picture does not wait for them (renderer.js loadImagery).
  const { files } = await start(), own = [...files].filter(([p, f]) => !f.low && !/imagery-.*webp$/.test(p)), last = Math.max(...own.map(([, f]) => f.wave));
  t.diagnostic(`${last} waves`);
  assert.ok(last <= budget.chain.max, `${last} waves, over ${budget.chain.max}: ${own.filter(([, f]) => f.wave > budget.chain.max).map(([p]) => p).join(", ")}`);
});
test("the flight begins with the first picture", { skip }, async (t) => {
  const { pictures } = await start(), { max, unit } = budget.fly.pictures; t.diagnostic(`${pictures} ${unit}`);
  assert.ok(pictures <= max, `${pictures} ${unit}, over ${max}: the flight waits for something that comes in later`);
});
test("the modules a flight starts with are within the load budget", { skip }, async (t) => {
  const M = graph(["scene.js", "usage.js", "webgpu.js", "files.js", "telemetry.js", "flight-page.js", "lab/hero/renderer.js", "lab/hero/world/index.js", "lab/hero/veg/index.js", "lab/hero/world/lamps.js", "lab/hero/world/airport.js"]);
  const kB = M.reduce((n, f) => n + brotliCompressSync(readFileSync(f), { params: { [constants.BROTLI_PARAM_QUALITY]: 4 } }).length, 0) / 1e3;
  t.diagnostic(`${within("modules", M.length)} modules, ${within("moduleKB", kB).toFixed(0)} kB`);
});
test("what the first picture compiles and uploads is within the load budget", { skip }, async (t) => {
  const { gpu } = await start();
  t.diagnostic(`${within("pipelines", gpu.render + gpu.compute)} pipelines, ${within("shaders", gpu.modules)} shader modules, ${within("uploadMB", gpu.uploaded / 1e6).toFixed(0)} MB uploaded`);
});
test("the chip never gets more than a frame at one go before the first picture", { skip }, async (t) => {
  // With the clouds' map in one burst with the first frame, Safari lost its graphics now and then (docs/lost-graphics.md).
  const { gpu } = await start();
  t.diagnostic(`${gpu.burst} submissions at one go`); assert.ok(gpu.burst <= 24, `${gpu.burst} submissions at one go`);
});
