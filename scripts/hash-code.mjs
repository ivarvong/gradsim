// Content hashing of the built assets (scripts/build.mjs, which says what and why). Its own module so the tests can
// run it on a small tree.
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { dirname, join, posix, relative } from "node:path";
import { buildId } from "../web/sim-host.js";

export async function hashCode(dir) {
  const files = (await readdir(dir, { recursive: true, withFileTypes: true })).filter((d) => d.isFile())
    .map((d) => relative(dir, join(d.parentPath, d.name)).split("\\").join("/"));
  // cores/<build>.wasm is the core archive (web/core-archive.js): already named by its content, fetched by a computed
  // path, and never renamed. Each must be the build its name says, and the core being shipped must be among them.
  const isArchive = (p) => p.startsWith("cores/");
  const isJs = (p) => p.endsWith(".js"), isWasm = (p) => p.endsWith(".wasm") && !isArchive(p);
  const archive = await checkArchive(dir, files.filter(isArchive));
  if (files.some((p) => p.startsWith("code/"))) throw new Error("web/code/ is reserved for the hashed output");
  const hashed = (p, bytes) => "code/" + p.replace(/\.(js|wasm)$/, (_, ext) => "." + createHash("sha256").update(bytes).digest("hex").slice(0, 12) + "." + ext);
  // Other pages (validation.html): plain documents whose one module script imports by absolute path through the
  // same import map; no telemetry, no preload.
  const pages = files.filter((p) => p.endsWith(".html") && p !== "index.html");
  const text = new Map(); // path -> source text (js + the pages), rewritten in place
  for (const p of [...files.filter(isJs), "index.html", ...pages]) text.set(p, await readFile(join(dir, p), "utf8"));
  // Hero modules move under /code/. Non-code assets remain in their original
  // directories. Keep workers and the decoder relative to the moved modules.
  for (const [p, src] of text) {
    if (p.startsWith("lab/hero/") && isJs(p) && !p.endsWith("/ground-tiles.js")) {
      text.set(p, src.replaceAll("import.meta.url", `new URL("/${p}", import.meta.url).href`));
    }
  }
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
    mode === "wasm" ? ["sim.wasm", "programs/autopilot.wasm"].map((w) => `<link rel="preload" as="fetch" crossorigin href="/${out.get(w)}">`) : [])
    .map((l) => l + "\n").join("");
  const map = `<script type="importmap">\n${JSON.stringify({ imports })}\n</script>\n`;
  const head = /<script async src="\/code\//;
  html = html.replace(head, (m) => map + preload + m);
  if (!html.includes('<script type="importmap">')) throw new Error("index.html: import map not inserted");
  text.set("index.html", html);
  for (const p of pages) {
    let s = text.get(p);
    if (/<script\b[^>]*\bsrc=/.test(s)) throw new Error(`${p}: a classic <script src> the build does not rewrite`);
    for (const m of s.matchAll(/<script type="module">([\s\S]*?)<\/script>/g)) {
      for (const [, , a] of m[1].matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*|^\s*import\s+)(["'])([^"']+)\1/gm)) {
        if (!imports[a]) throw new Error(`${p} imports ${a}: a page imports by absolute path to a JS file in web/`);
      }
    }
    if (!s.includes("</head>")) throw new Error(`${p}: no </head> to put the import map before`);
    s = s.replace("</head>", map + "</head>");
    text.set(p, s);
  }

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
  for (const p of pages) await writeFile(join(dir, p), text.get(p));
  const left = (await readdir(dir, { recursive: true })).map((p) => p.split("\\").join("/")).filter((p) => (isJs(p) || isWasm(p)) && !p.startsWith("code/"));
  if (archive.cores) console.log(`core archive: ${archive.cores} builds, ${archive.bytes} bytes, current ${archive.current}`);
  if (left.length) throw new Error("unhashed code left in the assets: " + left.join(", "));
  console.log(`hashed ${out.size} files (${files.filter(isWasm).length} wasm), import map ${Object.keys(imports).length} keys${pages.length ? ` (also in ${pages.join(", ")})` : ""}, preload ${mode} (${preload.split("\n").length - 1} links)`);
}

/**
 * The archive in a web tree: every file under cores/ is <build>.wasm and hashes to its name, and the tree's own
 * sim.wasm is there under its build id, byte for byte. Returns { cores, bytes, current }.
 */
export async function checkArchive(dir, paths) {
  const current = await readFile(join(dir, "sim.wasm")), id = buildId(current);
  let bytes = 0;
  for (const p of paths) {
    const m = /^cores\/([0-9a-f]{8})\.wasm$/.exec(p);
    if (!m) throw new Error(`${p}: the core archive holds only cores/<build>.wasm`);
    const b = await readFile(join(dir, p));
    if (buildId(b) !== m[1]) throw new Error(`${p} is build ${buildId(b)}, not the build its name says`);
    bytes += b.length;
  }
  const own = `cores/${id}.wasm`;
  if (!paths.includes(own)) throw new Error(`the core being shipped (build ${id}) is not in the archive: run node scripts/archive-core.mjs and commit ${own}`);
  if (Buffer.compare(await readFile(join(dir, own)), current) !== 0) throw new Error(`${own} is not sim.wasm`);
  return { cores: paths.length, bytes, current: id };
}
