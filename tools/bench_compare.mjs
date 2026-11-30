// Compare two benchmark reports (web/bench.js, schema sim-bench/1) from the same device: before and after a change.
// Usage: node tools/bench_compare.mjs before.json after.json
import { readFileSync } from "node:fs";
import { compare, validate } from "../web/bench.js";

const [a, b] = process.argv.slice(2).map((p) => JSON.parse(readFileSync(p, "utf8")));
if (!a || !b) { console.error("usage: node tools/bench_compare.mjs before.json after.json"); process.exit(2); }
for (const [name, doc] of [["before", a], ["after", b]]) {
  const bad = validate(doc);
  if (bad.length) { console.error(`${name}: not a sim-bench/1 report: ${bad.join("; ")}`); process.exit(2); }
}
console.log(`before: ${a.created} build ${a.build} on ${a.device.gpu ?? a.device.ua}`);
console.log(`after:  ${b.created} build ${b.build} on ${b.device.gpu ?? b.device.ua}`);
for (const line of compare(a, b)) console.log(line);
