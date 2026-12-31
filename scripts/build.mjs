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
//     and with wasm also <link rel=preload as=fetch> for sim.wasm and programs/autopilot.wasm.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { hashCode } from "./hash-code.mjs";
import { join, posix, resolve } from "node:path";
import { loadAndParseConfig } from "@cloudflare/config";
import { cleanBuildOutputDir, getWorkerAssetsDir, getWorkerBundleDir, getWorkerConfigPath, writeAssets, writeRootConfig, writeWorkerConfig } from "@cloudflare/build-output-utils";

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
const written = JSON.parse(await readFile(getWorkerConfigPath(root), "utf8"));
const blobExport = written.exports?.BlobStore;
if (blobExport?.type !== "durable-object" || blobExport.storage !== "sqlite") {
  throw new Error("build output does not declare BlobStore as a sqlite durable object");
}
const blobBinding = written.env?.BLOBS;
if (blobBinding?.type !== "durable-object" || blobBinding.exportName !== "BlobStore") {
  throw new Error("build output does not bind BLOBS to BlobStore");
}
if (written.env?.BLOB_ADMIN_TOKEN?.type !== "secret") throw new Error("build output does not declare BLOB_ADMIN_TOKEN");
if (!written.assets?.runWorkerFirst?.includes("/blobs/*")) throw new Error("build output does not run the worker for /blobs/*");
if (written.cache?.enabled !== true) throw new Error("build output does not enable Workers Cache");
if (written.cache?.crossVersionCache !== true) throw new Error("build output does not enable cross-version Workers Cache");
const entry = await readFile(join(bundle, "index.js"), "utf8");
if (!/export\s*\{[^}]*\bBlobStore\b/.test(entry)) throw new Error("worker bundle entry does not export BlobStore");
const blobModule = await readFile(join(bundle, "worker__blobs.js"), "utf8");
if (!blobModule.includes("class BlobStore")) throw new Error("worker bundle is missing the BlobStore class");
console.log("build output written: .cloudflare/output/v1 (worker modules + web/, js/wasm content-hashed under /code/)");
