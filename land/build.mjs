// What Cloudflare is given (Build Output v1, as scripts/build.mjs does for the site): <out>/.cloudflare/output from a directory of squares.
//   node land/build.mjs <squares> <out>          then, in <out>: cf deploy --prebuilt
import { copyFile, mkdir, readdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { loadAndParseConfig } from "@cloudflare/config";
import { cleanBuildOutputDir, getWorkerAssetsDir, getWorkerBundleDir, writeAssets, writeRootConfig, writeWorkerConfig } from "@cloudflare/build-output-utils";

const here = import.meta.dirname, [squares, out] = process.argv.slice(2).map((p) => resolve(p)), ctx = { isPreview: false, mode: undefined };
const { result } = await loadAndParseConfig(join(here, "cloudflare.config.ts"), ctx);
if (!result.success) { console.error(result.error); process.exit(1); }
const { worker: { entrypoint, ...config }, ...settings } = result.data;
await mkdir(out, { recursive: true }); await cleanBuildOutputDir(out);
await writeRootConfig({ root: out, settings, buildContext: ctx, producer: { name: "gradsim/land/build.mjs", version: "1" } });
await copyFile(join(here, "_headers"), join(squares, "_headers"));
await writeAssets({ root: out, sourceDirectory: squares });
const bundle = getWorkerBundleDir(out); await mkdir(bundle, { recursive: true });
await copyFile(join(here, entrypoint), join(bundle, "index.js"));
await writeWorkerConfig({ root: out, config, manifest: { type: "complete", mainModule: "index.js", modules: { "index.js": { type: "esm" } } } });
await writeFile(join(out, "package.json"), JSON.stringify({ private: true, type: "module" }));
console.log(`${(await readdir(getWorkerAssetsDir(out))).length} files for ${config.name}`);
