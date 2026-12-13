// Validation rows: each check prints `| item | published | modelled | tolerance | PASS/MISS | source |` and the test
// fails on a MISS. `tol` is a number (absolute) for numbers, null for an exact match.
import assert from "node:assert/strict";

let header = false;
export function row(item, published, modelled, tol, source) {
  if (!header) { console.log("| item | published | modelled | tolerance | PASS/MISS | source |\n|---|---|---|---|---|---|"); header = true; }
  const pass = typeof published === "number" && typeof modelled === "number" && tol !== null
    ? Math.abs(published - modelled) <= tol + 1e-9
    : JSON.stringify(published) === JSON.stringify(modelled);
  const show = (v) => (typeof v === "string" ? v : JSON.stringify(v));
  console.log(`| ${item} | ${show(published)} | ${show(modelled)} | ${tol === null ? "exact" : "±" + tol} | ${pass ? "PASS" : "MISS"} | ${source} |`);
  assert.ok(pass, `${item}: published ${show(published)}, modelled ${show(modelled)} (${source})`);
}
