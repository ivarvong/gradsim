// Writes the Build Output (.cloudflare/output/v1) for the gradsim Worker without a bundler. The Worker is a handful of
// plain ES modules: worker/index.js plus worker/mcp.js, and the scene and ephemeris modules they share with the page
// (web/scene.js, web/sky.js, web/vendor/ephem-core.js), copied beside it with the import specifiers rewritten.
// web/ becomes the static assets. cf has no
// built-in no-bundle path for a Worker with an entrypoint (it wants the Vite plugin or Wrangler), and Wrangler is not
// used here. Deploy with `cf deploy --prebuilt` / `cf workers versions create --prebuilt` (docs/deploy.md).
//
// Content hashing (deploy time only; web/ stays the runnable, unhashed source tree): in the copied assets every *.js
// and *.wasm moves to /code/<same dir>/<name>.<sha256:12>.<ext>, so web/_headers can make /code/* immutable.
// The same bytes are also written at /code/<same dir>/<name>.<ext>. index.html does not reference that path. The
// Worker serves it, no-store, when a request for the hashed name misses the selected version's manifest.
//  1. wasm first: each quoted literal "<path>.wasm" in the JS and index.html (fetch paths, relative to the page at /)
//     becomes "code/<hashed path>"; every wasm must be referenced at least once.
//  2. then each JS is hashed on its (rewritten) bytes. Module contents are otherwise untouched: an import map in
//     index.html maps both "/<path>.js" (imports made from the page) and "/code/<path>.js" (imports made from a module
//     already under /code/, which resolve next to it) to the hashed URL. Dynamic import() goes through the map too.
//  3. the classic <script src="telemetry.js"> is rewritten to its hashed URL (import maps do not cover classic scripts).
//  4. checks: every relative import specifier in every module resolves to a known file; no *.js/*.wasm is left outside
//     /code/; PRELOAD=none|modules|wasm (default none: measured, no win) adds <link rel=modulepreload> for the page's static module graph,
//     and with wasm also <link rel=preload as=fetch> for sim.wasm and ext/autopilot.wasm.
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { dirname, join, posix, relative, resolve } from "node:path";
import { loadAndParseConfig } from "@cloudflare/config";
import { cleanBuildOutputDir, getWorkerAssetsDir, getWorkerBundleDir, writeAssets, writeRootConfig, writeWorkerConfig } from "@cloudflare/build-output-utils";

const root = resolve(import.meta.dirname, "..");
const ctx = { isPreview: false, mode: undefined };
const { result } = await loadAndParseConfig(join(root, "cloudflare.config.ts"), ctx);
if (!result.success) { console.error(result.error); process.exit(1); }
const { worker: { entrypoint, ...config }, ...settings } = result.data;
if (entrypoint !== "./worker/index.js") throw new Error("build.mjs copies worker/index.js only; entrypoint is " + entrypoint);

await cleanBuildOutputDir(root);
await writeRootConfig({ root, settings, buildContext: ctx, producer: { name: "gradsim/scripts/build.mjs", version: "2" } });
await writeAssets({ root, sourceDirectory: join(root, "web") });
const assets = getWorkerAssetsDir(root);
await hashCode(assets);
const bundle = getWorkerBundleDir(root);
await mkdir(bundle, { recursive: true });
// The Worker's module graph, walked from worker/index.js. The upload is flat, so each module gets a flat name (its repo
// path with "/" as "__", index.js for the entry) and every relative import is rewritten to that name. A module added
// to the graph (web/sky.js -> web/gfx/planets.js -> web/gfx/stars.js ...) ships with it.
const sources = {};
const importRe = /(\bfrom\s*["'])(\.{1,2}\/[^"']+)(["'])/g;
const resolveFrom = (rel, spec) => posix.normalize(posix.join(posix.dirname(rel), spec));
const walk = async (rel) => {
  if (rel in sources) return;
  const text = await readFile(join(root, rel), "utf8");
  sources[rel] = text;
  for (const m of text.matchAll(importRe)) await walk(resolveFrom(rel, m[2]));
};
await walk("worker/index.js");
const flat = (rel) => (rel === "worker/index.js" ? "index.js" : rel.replaceAll("/", "__"));
const workerFiles = {};
for (const [rel, text] of Object.entries(sources)) {
  workerFiles[flat(rel)] = text.replace(importRe, (_, a, spec, b) => a + "./" + flat(resolveFrom(rel, spec)) + b);
}
for (const [name, text] of Object.entries(workerFiles)) await writeFile(join(bundle, name), text);
const modules = Object.fromEntries(Object.keys(workerFiles).map((name) => [name, { type: "esm" }]));
await writeWorkerConfig({ root, config, manifest: { type: "complete", mainModule: "index.js", modules } });
console.log("build output written: .cloudflare/output/v1 (worker modules + web/, js/wasm content-hashed under /code/)");

async function hashCode(dir) {
  const files = (await readdir(dir, { recursive: true, withFileTypes: true })).filter((d) => d.isFile())
    .map((d) => relative(dir, join(d.parentPath, d.name)).split("\\").join("/"));
  const isJs = (p) => p.endsWith(".js"), isWasm = (p) => p.endsWith(".wasm");
  if (files.some((p) => p.startsWith("code/"))) throw new Error("web/code/ is reserved for the hashed output");
  const hashed = (p, bytes) => "code/" + p.replace(/\.(js|wasm)$/, (_, ext) => "." + createHash("sha256").update(bytes).digest("hex").slice(0, 12) + "." + ext);
  const text = new Map(); // path -> source text (js + index.html), rewritten in place
  for (const p of [...files.filter(isJs), "index.html"]) text.set(p, await readFile(join(dir, p), "utf8"));
  const out = new Map(); // original path -> hashed path

  for (const p of files.filter(isWasm)) {
    const h = hashed(p, await readFile(join(dir, p))); out.set(p, h);
    let n = 0;
    const lit = new RegExp(`(["'\`])${p.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}\\1`, "g");
    for (const [f, s] of text) text.set(f, s.replace(lit, (_, q) => (n++, q + h + q)));
    if (!n) throw new Error(`no quoted reference to ${p}: cannot rewrite it to ${h}`);
  }

  // every relative specifier must resolve to a JS file we know (catches a reference the import map would miss)
  const specs = (s) => [...s.matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*|^\s*import\s+)(["'])(\.{1,2}\/[^"']+)\1/gm)].map((m) => m[2]);
  const graph = new Map();
  for (const [f, s] of text) {
    const deps = specs(s).map((sp) => posix.normalize(posix.join(posix.dirname(f), sp)));
    for (const d of deps) if (!text.has(d)) throw new Error(`${f} imports ${d}, which is not a JS file in web/`);
    graph.set(f, deps);
  }
  for (const p of files.filter(isJs)) out.set(p, hashed(p, text.get(p)));

  const imports = {};
  for (const p of files.filter(isJs)) imports["/" + p] = imports["/code/" + p] = "/" + out.get(p);
  let html = text.get("index.html");
  const tel = /<script async src="telemetry\.js"><\/script>/;
  if (!tel.test(html)) throw new Error("index.html: telemetry <script> not found");
  html = html.replace(tel, `<script async src="/${out.get("telemetry.js")}"></script>`);
  // modulepreload: the static graph of the page's inline module (dynamic import() targets are left to load on demand)
  const seen = new Set(), walk = (f) => { for (const d of graph.get(f) ?? []) if (!seen.has(d)) { seen.add(d); walk(d); } };
  const inline = [...html.matchAll(/<script type="module">([\s\S]*?)<\/script>/g)];
  if (inline.length !== 1) throw new Error("index.html: expected one inline module script, found " + inline.length);
  for (const m of specs(inline[0][1].replace(/import\s*\(\s*["'][^"']+["']\s*\)/g, ""))) { const d = posix.normalize(m); seen.add(d); walk(d); }
  const mode = process.env.PRELOAD ?? "none"; // measured 2026-11-29: neither preload mode beat none (notebook)
  if (!["none", "modules", "wasm"].includes(mode)) throw new Error("PRELOAD must be none, modules or wasm");
  const preload = (mode === "none" ? [] : [...seen].sort().map((d) => `<link rel="modulepreload" href="/${out.get(d)}">`)).concat(
    mode === "wasm" ? ["sim.wasm", "ext/autopilot.wasm"].map((w) => `<link rel="preload" as="fetch" crossorigin href="/${out.get(w)}">`) : [])
    .map((l) => l + "\n").join("");
  const map = `<script type="importmap">\n${JSON.stringify({ imports })}\n</script>\n`;
  const head = /<script async src="\/code\//;
  html = html.replace(head, (m) => map + preload + m);
  if (!html.includes('<script type="importmap">')) throw new Error("index.html: import map not inserted");
  text.set("index.html", html);

  for (const [p, h] of out) {
    await mkdir(join(dir, dirname(h)), { recursive: true });
    const plain = h.replace(/\.[0-9a-f]{12}\.(js|wasm)$/, ".$1");
    if (plain === h) throw new Error("hashed path has no hash suffix: " + h);
    const bytes = text.has(p) ? text.get(p) : await readFile(join(dir, p));
    await writeFile(join(dir, h), bytes);
    await writeFile(join(dir, plain), bytes);
    await rm(join(dir, p));
  }
  await writeFile(join(dir, "index.html"), html);
  const left = (await readdir(dir, { recursive: true })).map((p) => p.split("\\").join("/")).filter((p) => (isJs(p) || isWasm(p)) && !p.startsWith("code/"));
  if (left.length) throw new Error("unhashed code left in the assets: " + left.join(", "));
  console.log(`hashed ${out.size} files (${files.filter(isWasm).length} wasm), import map ${Object.keys(imports).length} keys, preload ${mode} (${preload.split("\n").length - 1} links)`);
}
