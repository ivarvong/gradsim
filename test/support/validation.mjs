// Validation rows in the repository's form (core/tests/c172_validation.rs):
//   VALIDATION | <item> | published | modelled | tolerance | PASS, MISS or CALIBRATION | source | @ file:line
// The `@ file:line` is the call that declared the row; scripts/validation.mjs puts these rows in /validation from it.
// A row is printed whatever its outcome; `expect` says what the test asserts it to be, so a MISS is declared, not hidden,
// and a PASS that starts failing fails the test.
import assert from "node:assert/strict";
import { callerAt } from "./validation-row.mjs";

export const rows = [];

/**
 * `err` and `tol` are numbers in the same unit; outcome PASS when |err| <= tol. `expect` "PASS" (default) asserts it;
 * "MISS" asserts the miss (so an improvement is noticed and the row is re-declared); "CALIBRATION" asserts nothing.
 */
export function validation({ item, published, modelled, err, tol, unit = "", source, expect = "PASS" }) {
  const pass = Math.abs(err) <= tol;
  const word = expect === "CALIBRATION" ? "CALIBRATION" : pass ? "PASS" : "MISS";
  const line = `VALIDATION | ${item} | ${published} | ${modelled} | ${tol} ${unit} | ${word} | ${source}`;
  rows.push(line);
  console.log(`${line} | @ ${callerAt(3)}`);
  if (expect === "PASS" && !process.env.VALIDATION_NO_ASSERT) assert.ok(pass, line);
  if (expect === "MISS") assert.ok(!pass, "now passes, declare it a PASS: " + line);
  return pass;
}

/** Great-circle separation (arcsec) of two (lon, lat) pairs in degrees. */
export function separation(a1, d1, a2, d2) {
  const r = Math.PI / 180;
  const s = Math.sin((d2 - d1) * r / 2) ** 2 + Math.cos(d1 * r) * Math.cos(d2 * r) * Math.sin((a2 - a1) * r / 2) ** 2;
  return 2 * Math.asin(Math.min(1, Math.sqrt(s))) / r * 3600;
}

export const fmt = (x, d = 3) => (Number.isFinite(x) ? x.toFixed(d) : String(x));
