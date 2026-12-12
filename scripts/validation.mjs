// Write the public validation table from the gate's own output: web/validation/validation.json (every row, its
// source and the line of the test that declared it), web/validation/history.json (one entry per core build) and
// web/validation/flights/ (the flights a visitor can fly again). check.sh runs this after the tests; nothing runs
// it on a schedule and no server computes it: the files are static assets, committed with the core they describe.
//
// Usage: node scripts/validation.mjs [out dir, default out/]
// Reads: out/core-tests.txt, out/kernel-tests.txt (cargo test -- --nocapture), out/node-test.txt (TAP),
//        out/smoke.txt (smoke.mjs), out/verify.txt (GRADSIM_VALIDATION_ROWS=1 bake/verify.py),
//        out/validation/flights/*.json (core/tests/common Tape), metrics/**/*.json (gradsim.metric/1),
//        metrics/planned.json, docs/sources/SHA256SUMS, web/sim.wasm.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { buildId } from "../web/sim-host.js";
import { buildTable, metricProblems, parseSums, updateHistory } from "./validation/emit.mjs";

const root = resolve(import.meta.dirname, "..");
const out = resolve(process.argv[2] ?? join(root, "out"));
const web = join(root, "web", "validation");
const read = (p) => readFileSync(p, "utf8");
const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();

const sources = [
  ["core-tests.txt", "core", true],
  ["kernel-tests.txt", "kernel", true],
  ["node-test.txt", "", true],
  ["smoke.txt", "", false],
  ["verify.txt", "", true],
];
const inputs = [];
for (const [name, crate, required] of sources) {
  const p = join(out, name);
  if (!existsSync(p)) {
    if (required) throw new Error(`${p} is missing: run ./check.sh (it writes the test output there)`);
    continue;
  }
  inputs.push({ text: read(p), crate });
}

// The test files the rows name, for the enclosing test and a world row's record.
const files = {};
for (const { text, crate } of inputs) {
  for (const m of text.matchAll(/ \| @ ([^\s:]+):\d+/g)) {
    const f = crate && !m[1].startsWith(crate + "/") ? `${crate}/${m[1]}` : m[1];
    if (!(f in files) && existsSync(join(root, f))) files[f] = read(join(root, f));
  }
}

const tapesDir = join(out, "validation", "flights");
const tapes = existsSync(tapesDir) ? readdirSync(tapesDir).filter((f) => f.endsWith(".json")).sort().map((f) => JSON.parse(read(join(tapesDir, f)))) : [];

const metricsDir = join(root, "metrics");
const metrics = [], planned = [];
if (existsSync(metricsDir)) {
  for (const f of readdirSync(metricsDir, { recursive: true }).map(String).filter((f) => f.endsWith(".json")).sort()) {
    const data = JSON.parse(read(join(metricsDir, f)));
    if (f === "planned.json") { planned.push(...data.planned); continue; }
    for (const m of Array.isArray(data) ? data : [data]) {
      const problems = metricProblems(m);
      if (problems.length) throw new Error(`metrics/${f} (${m?.id}): ${problems.join("; ")}`);
      metrics.push({ ...m, file: `metrics/${f}` });
    }
  }
}

const status = git("status", "--porcelain").split("\n").filter(Boolean).map((l) => l.slice(3).replace(/^.* -> /, ""));
const meta = {
  repo: "ivarvong/gradsim",
  commit: git("rev-parse", "HEAD"),
  date: git("log", "-1", "--format=%cI"),
  core_build: buildId(readFileSync(join(root, "web", "sim.wasm"))),
  dirty: status.filter((f) => f in files),
};

const table = buildTable({ inputs, files, sums: parseSums(read(join(root, "docs", "sources", "SHA256SUMS"))), tapes, meta, metrics, planned });

// One row a line: the file diffs row by row when a value moves.
const lines = (obj, key) => {
  const { [key]: list, ...head } = obj;
  const body = list.map((x) => JSON.stringify(x)).join(",\n");
  return JSON.stringify(head).slice(0, -1) + `,"${key}":[\n${body}\n]}\n`;
};
mkdirSync(join(web, "flights"), { recursive: true });
writeFileSync(join(web, "validation.json"), lines(table, "rows"));

const historyPath = join(web, "history.json");
const history = updateHistory(existsSync(historyPath) ? JSON.parse(read(historyPath)) : null, table);
writeFileSync(historyPath, lines(history, "entries"));

// The flights a row names, and no others.
const wanted = new Set(table.rows.filter((r) => r.fly).map((r) => r.fly.tape.replace(/^flights\//, "")));
for (const f of readdirSync(join(web, "flights"))) if (!wanted.has(f)) rmSync(join(web, "flights", f));
for (const t of tapes) if (wanted.has(`${t.name}.json`)) writeFileSync(join(web, "flights", `${t.name}.json`), JSON.stringify(t) + "\n");

const c = table.counts;
const per = Object.entries(c.suites).map(([s, x]) => `${s} ${x.PASS}/${x.MISS}/${x.CALIBRATION + x.CALIBRATION_OFF}`).join(", ");
console.log(`validation: ${c.total} rows (PASS ${c.PASS}, MISS ${c.MISS}, CALIBRATION ${c.CALIBRATION + c.CALIBRATION_OFF}; recalled ${c.recalled}; fly ${c.flyable}) on core ${meta.core_build}; pass/miss/calibration ${per}; ${history.entries.length} builds in the history`);
