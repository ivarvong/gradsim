// The deployed site over HTTP, held against the build that was uploaded: is it serving that build, whole, with the right
// headers, and does the Worker answer? No browser and no GPU here (docs/cd.md says what stands in for them).
//   node scripts/cd/smoke.mjs https://gradsim.com [--version <id>]    a version in the deployment, at any percentage
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const ASSETS = ".cloudflare/output/v1/workers/default/assets";
const sha = (b) => createHash("sha256").update(b).digest("hex");

/** The page's text without what Cloudflare's edge adds to it (Web Analytics) and without white space, so that the served
 * page can be compared with the built one. */
export const pageText = (html) => String(html)
  .replace(/<!--\s*(?:End )?Cloudflare[^>]*-->/gi, "")
  .replace(/<script\b[^>]*static\.cloudflareinsights\.com[^>]*>\s*<\/script>/gi, "")
  .replace(/\s+/g, "");

/** The hashed files the page names, from its import map and from its own references: [[path, first 12 of its SHA-256]]. */
export function hashedFiles(texts) {
  const found = new Map();
  for (const t of texts) for (const m of t.matchAll(/code\/[\w./-]+?\.([0-9a-f]{12})\.(?:js|wasm)/g)) found.set("/" + m[0], m[1]);
  return [...found].sort();
}

const walk = (dir, base = "") => readdirSync(join(dir, base), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(dir, join(base, e.name)) : [join(base, e.name)]));

/** Every n-th of the world's files, the same ones each time for the same build. */
export function sample(files, n) {
  const step = Math.max(1, Math.floor(files.length / n));
  return files.filter((_, i) => i % step === 0).slice(0, n);
}

/** Runs the checks and returns the faults, in words. Never throws for a fault of the site.
 *  version: the one that has to answer. pinned: ask for it by name, which is the only way to it at 0 %.
 *  built: the assets directory of the build. */
export async function smoke({ origin, version = null, pinned = true, worker = "gradsim", built = ASSETS, fetch = globalThis.fetch, files = 60, least = 100, tries = 3, pause = 1000, log = () => {} }) {
  const faults = [], fault = (s) => { faults.push(s); log("FAULT " + s); };
  const pin = version && pinned ? { "cloudflare-workers-version-overrides": `${worker}="${version}"` } : {};
  // A request that gets no answer, or a 5xx, is asked again: one lost packet must not hold or undo a release.
  const ask = async (path, init = {}) => {
    let last;
    for (let i = 0; i < tries; i++) {
      try {
        const r = await fetch(origin + path, { ...init, redirect: "manual", headers: { ...init.headers, ...pin }, signal: AbortSignal.timeout(30000) });
        const body = Buffer.from(await r.arrayBuffer());
        last = { status: r.status, headers: r.headers, body };
        if (r.status < 500) return last;
      } catch (e) { last = { status: 0, headers: new Headers(), body: Buffer.alloc(0), error: String(e?.cause?.code ?? e?.message ?? e) }; }
      if (i + 1 < tries) await new Promise((done) => setTimeout(done, pause * (i + 1)));
    }
    return last;
  };
  const said = (r) => (r.status ? `status ${r.status}` : `no answer (${r.error})`);
  const header = (path, r, name, want) => { const got = r.headers.get(name) ?? ""; if (!want.test(got)) fault(`${path}: ${name} is "${got}"`); };
  const read = (p) => readFileSync(join(built, p));

  // 1. The Worker, and which version it is. The header is the proof that a pinned request was not answered by another.
  const t = await ask("/t");
  if (t.status !== 200) fault(`/t: ${said(t)}`);
  else {
    let off; try { off = JSON.parse(t.body).off; } catch { /* said below */ }
    if (![null, "europe", "unknown"].includes(off)) fault(`/t does not say whether collection starts off: ${t.body.toString().slice(0, 80)}`);
    header("/t", t, "cache-control", /^no-store$/);
    if (version && t.headers.get("x-gradsim-version") !== version) fault(`/t was answered by version ${t.headers.get("x-gradsim-version") ?? "(none said)"}, not ${version}`);
  }
  const junk = await ask("/t", { method: "POST", body: "not a measurement", headers: { "content-type": "text/plain" } });
  if (junk.status !== 400) fault(`/t takes junk: ${said(junk)}`);

  // 2. The pages: this build's.
  for (const [path, file] of [["/", "index.html"], ["/privacy", "privacy.html"], ["/validation", "validation.html"]]) {
    const r = await ask(path);
    if (r.status !== 200) { fault(`${path}: ${said(r)}`); continue; }
    header(path, r, "content-type", /^text\/html/);
    header(path, r, "cache-control", /no-cache/);
    if (pageText(r.body) !== pageText(read(file))) fault(`${path} is not this build's page`);
  }

  // 3. Every hashed file the pages and their modules name: there, and its bytes are its name.
  const code = walk(join(built, "code")).map((f) => "code/" + f);
  const named = hashedFiles([read("index.html").toString(), read("privacy.html").toString(), read("validation.html").toString(), ...code.filter((f) => /\.[0-9a-f]{12}\.js$/.test(f)).map((f) => read(f).toString())]);
  if (named.length < least) fault(`the build names only ${named.length} hashed files`);
  const world = walk(join(built, "world")).map((f) => "world/" + f).sort();
  const mutable = new Set(["world/world.json", "world/regions.json", "world/conus/manifest.json", "world/de440/manifest.json"]);
  const cores = walk(join(built, "cores")).map((f) => "cores/" + f).sort();
  const jobs = [
    ...named.map(([path, hash]) => async () => {
      const r = await ask(path);
      if (r.status !== 200) return fault(`${path}: ${said(r)}`);
      if (sha(r.body).slice(0, 12) !== hash) fault(`${path}: its bytes are not what its name says`);
      header(path, r, "cache-control", /^public, max-age=31536000, immutable$/);
      header(path, r, "content-type", path.endsWith(".wasm") ? /^application\/wasm/ : /javascript/);
    }),
    ...[...mutable, ...sample(world.filter((f) => !mutable.has(f)), files), ...cores.slice(-2)].map((f) => async () => {
      const r = await ask("/" + f);
      if (r.status !== 200) return fault(`/${f}: ${said(r)}`);
      if (sha(r.body) !== sha(read(f))) fault(`/${f} is not this build's file`);
      if (mutable.has(f)) header("/" + f, r, "cache-control", /no-cache/);
    }),
  ];
  let next = 0;
  await Promise.all(Array.from({ length: 8 }, async () => { while (next < jobs.length) await jobs[next++](); }));

  // 4. What is not there is a bare 404, never the page (docs/serving.md).
  for (const path of ["/world/no-such-file", "/code/no-such-file.000000000000.wasm"]) {
    const r = await ask(path);
    if (r.status !== 404) fault(`${path}: ${said(r)}, not 404`);
  }

  // 5. The scene endpoint, and the ephemeris in the blob store.
  const mcp = await ask("/mcp", { method: "POST", headers: { "content-type": "application/json", accept: "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
  let tools = []; try { tools = JSON.parse(mcp.body).result.tools; } catch { /* said below */ }
  if (mcp.status !== 200 || !tools.length) fault(`/mcp lists no tools: ${said(mcp)}`);
  const de440 = JSON.parse(read("world/de440/manifest.json")), head = await ask(de440.base + de440.header.file);
  if (head.status !== 200) fault(`${de440.base}: ${said(head)}`);
  else if (sha(head.body) !== de440.header.sha256) fault(`${de440.base}${de440.header.file} is not the ephemeris's header`);
  log(`${origin}${version && pinned ? " pinned to " + version : ""}: ${jobs.length} files and 9 other requests, ${faults.length} faults`);
  return faults;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const at = process.argv.indexOf("--version");
  const faults = await smoke({ origin: (process.argv[2] ?? "https://gradsim.com").replace(/\/$/, ""), version: at > 0 ? process.argv[at + 1] : null, built: resolve(ASSETS), log: console.log });
  process.exitCode = faults.length ? 1 : 0;
}
