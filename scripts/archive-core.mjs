// Keep the core that web/sim.wasm is: copy it to web/cores/<build>.wasm, where a state link saved on it will find it
// after later builds have replaced sim.wasm (web/core-archive.js). check.sh runs this after building the core, so the
// archive copy is committed with the sim.wasm it is. Nothing is ever removed here.
import { existsSync } from "node:fs";
import { copyFile, mkdir, readFile, readdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { buildId } from "../web/sim-host.js";

const web = resolve(import.meta.dirname, "..", "web");
const id = buildId(await readFile(join(web, "sim.wasm"))), to = join(web, "cores", id + ".wasm");
await mkdir(join(web, "cores"), { recursive: true });
const had = existsSync(to);
if (!had) await copyFile(join(web, "sim.wasm"), to);
const all = (await readdir(join(web, "cores"))).filter((f) => f.endsWith(".wasm"));
console.log(`core archive: build ${id} ${had ? "already kept" : "added"}; ${all.length} builds in web/cores`);
