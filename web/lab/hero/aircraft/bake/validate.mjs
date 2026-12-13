#!/usr/bin/env node
// validate.mjs: check the aircraft's WGSL offline with naga (cargo install naga-cli). NAGA=path/to/naga.
import { execFileSync } from "node:child_process";
import { writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
globalThis.GPUShaderStage ??= { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 };
const { WGSL } = await import("../render.js");
const dir = mkdtempSync(path.join(tmpdir(), "acwgsl-")); let bad = 0;
for (const [name, code] of Object.entries(WGSL)) {
  const f = path.join(dir, name + ".wgsl"); writeFileSync(f, code);
  try { execFileSync(process.env.NAGA ?? "naga", [f], { stdio: "pipe" }); console.log("ok  ", name); }
  catch (e) { bad++; console.log("FAIL", name, "\n" + String(e.stderr ?? e).slice(0, 3000)); }
}
process.exit(bad ? 1 : 0);
