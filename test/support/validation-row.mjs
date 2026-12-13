// One row of the validation table from a node test, in the same line format the Rust tests print:
// `VALIDATION | item | reference | measured | tolerance | outcome | source | @ file:line`.
// scripts/validation.mjs collects these lines from the gate's output (out/node-test.txt) into web/validation.json.
// The test's own assertion stays the gate; the row only reports what was compared.

const ROOT = new URL("../../", import.meta.url).pathname;

/** The caller's file (relative to the repository) and line, read from the stack. */
export function callerAt(depth = 2) {
  const lines = String(new Error().stack).split("\n").slice(1);
  const frame = lines[depth - 1] ?? "";
  const m = /(?:file:\/\/)?([^\s()]+):(\d+):\d+\)?\s*$/.exec(frame);
  if (!m) return "unknown:0";
  const file = m[1].startsWith(ROOT) ? m[1].slice(ROOT.length) : m[1];
  return `${file}:${m[2]}`;
}

/**
 * Print a row. `tolerance` is absolute in `unit`, or relative when `relative` is true (then printed as a percentage).
 * Returns whether the measured value is within tolerance.
 */
export function validationRow({ item, reference, measured, tolerance, unit = "", relative = false, source, digits = 6 }) {
  const err = relative ? Math.abs(measured - reference) / Math.abs(reference) : Math.abs(measured - reference);
  const pass = err <= tolerance;
  const u = unit ? " " + unit : "";
  const tol = relative ? `${+(tolerance * 100).toPrecision(6)} %` : `${tolerance}${u}`;
  console.log(`VALIDATION | ${item} | ${reference.toFixed(digits)}${u} | ${measured.toFixed(digits)}${u} | ${tol} | ${pass ? "PASS" : "MISS"} | ${source} | @ ${callerAt(3)}`);
  return pass;
}
