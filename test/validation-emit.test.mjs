// The validation emitter (scripts/validation/emit.mjs): the gate's VALIDATION lines become rows with their source
// documents, value kind, subsystem, test location and flights; the history keeps one entry per core build; metrics
// other tracks write are checked against gradsim.metric/1. And the committed table itself is well formed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import {
  parseLines, parseQuantity, slug, documentsOf, locatorsOf, kindOf, enclosingTest, commentAbove, buildTable, updateHistory,
  metricProblems, parseSums, countRows, codeUrl, SCHEMA, METRIC_SCHEMA,
} from "../scripts/validation/emit.mjs";
import { DIMENSIONS } from "../scripts/validation/sources.mjs";

const RUST = [
  "..VALIDATION | Stall flaps up, power off, forward c.g.: KCAS | 51.00 kt | 50.60 kt | 3 kt | PASS | 1981 Model 172P Information Manual p. ii (NTSB docket item 40175286) | @ tests/c172_validation.rs:20",
  "VALIDATION | Idle rpm, throttle closed, full rich | 650.00 rpm | 604.39 rpm | 50 rpm | CALIBRATION | POH (recalled, about 600-700) | @ tests/c172_validation.rs:30",
  "VALIDATION | The nose drops at the break, flaps up | 1.00  | 1.00  | 0  | PASS | AFH ch. 5 (stall characteristics) | @ tests/c172_validation.rs:40",
  "VALIDATION | Short period, 30 m/s idle | 1.2000 s | the model did not trim: NoTrim | 25 % | MISS | NASA TM-80163 table VI | @ tests/linear.rs:9",
  "VALIDATION | Tailplane effectiveness with power over without, T_c 0.1 | 1.098 | 1.104 | 0.1 | CALIBRATION (off) | NACA Report 941 eq. 5, fig. 10",
  "VALIDATION | not a row | 1 | 2 | 3 | MAYBE | x",
  "Parked on runway 16: altimeter 442 ft",
].join("\n");

test("lines: the fields, the location joined to its crate, progress dots and TAP prefixes ignored", () => {
  const rows = parseLines(RUST, { crate: "core" });
  assert.equal(rows.length, 5);
  assert.equal(rows[0].item, "Stall flaps up, power off, forward c.g.: KCAS");
  assert.deepEqual(rows[0].at, { file: "core/tests/c172_validation.rs", line: 20 });
  assert.equal(rows[4].at, null, "a line without a location is kept, with none");
  assert.equal(rows[4].outcome, "CALIBRATION (off)");
  const tap = parseLines("# VALIDATION | Sky: x | 0.97 arcmin | 0.98 arcmin | 0.05 arcmin | PASS | Bennett 1982 | @ test/observer.test.mjs:29");
  assert.deepEqual(tap[0].at, { file: "test/observer.test.mjs", line: 29 });
});

test("quantities: a number and its unit, words as words, booleans as words", () => {
  assert.deepEqual(parseQuantity("51.00 kt"), { text: "51.00 kt", value: 51, unit: "kt" });
  assert.deepEqual(parseQuantity("-347.00 ft"), { text: "-347.00 ft", value: -347, unit: "ft" });
  assert.equal(parseQuantity("1.234500e-12 ").value, 1.2345e-12);
  assert.equal(parseQuantity("9.00 :1").unit, ":1");
  assert.equal(parseQuantity("the model did not trim: NoTrim").value, null);
  assert.equal(parseQuantity("true").value, null);
});

test("ids: stable across a change in a measured decimal the item carries, distinct for distinct items", () => {
  assert.equal(slug("c172", "Stall, flaps 0, 2400 lb, static CLmax 1.50: KCAS"), slug("c172", "Stall, flaps 0, 2400 lb, static CLmax 1.52: KCAS"));
  assert.notEqual(slug("c172", "Stall, flaps 0: KCAS"), slug("c172", "Stall, flaps 30: KCAS"));
  assert.match(slug("world", "World (water): Kensico level 108.09 m above sea level, published 354 ft (107.9 m)"), /^world\/world-water-kensico-level-m-above/);
});

test("documents: the copy kept in docs/sources carries its SHA-256; a recalled handbook figure is flagged", () => {
  const sums = parseSums("171a9fab6d65b93d47341832030d40ab719af9dd2eb05cc1870e4fbccc7d8141  faa-tcds-3a12-rev89.pdf\n");
  const d = documentsOf("TCDS 3A12 Rev. 89 p. 14: O-320-D2J, 2700 rpm (160 hp)", "core/tests/x.rs", sums);
  assert.equal(d[0].id, "faa-tcds-3a12");
  assert.equal(d[0].sha256, "171a9fab6d65b93d47341832030d40ab719af9dd2eb05cc1870e4fbccc7d8141");
  assert.equal(d[0].file, "docs/sources/faa-tcds-3a12-rev89.pdf");
  const r = documentsOf("POH fig. 5-3 (recalled)", "core/tests/x.rs", {});
  assert.ok(r.some((x) => x.recalled));
  assert.deepEqual(locatorsOf("TCDS 3A12 Rev. 89 p. 14: O-320-D2J"), ["p. 14"]);
  assert.deepEqual(locatorsOf("POH pp. 3-16, 3-17, Electrical"), ["pp. 3-16, 3-17"]);
  assert.deepEqual(locatorsOf("NACA Report 941 eq. 5, fig. 10"), ["eq. 5", "fig. 10"]);
});

test("value kinds: a yes/no check is a CHOSEN threshold; a definition is DERIVED; a handbook figure MEASURED", () => {
  const row = (reference, tolerance, source) => ({ reference, tolerance, source });
  assert.equal(kindOf(row("1.00", "0", "AFH ch. 5"), []).kind, "CHOSEN");
  assert.equal(kindOf(row("439.00 ft", "3 ft", "FAA NASR; definition of QNH"), []).kind, "DERIVED");
  const docs = documentsOf("POH fig. 5-7, p. 5-17 (NTSB docket item 40478291)", "", {});
  assert.equal(kindOf(row("700 ft/min", "15 %", "POH fig. 5-7, p. 5-17 (NTSB docket item 40478291)"), docs).kind, "MEASURED");
  assert.equal(kindOf(row("0.00 ft/min", "400 ft/min", "a normal arrival: CHOSEN criterion"), []).kind, "CHOSEN");
  const im = documentsOf("1981 Model 172P Information Manual p. 4-20 (NTSB docket item 40175286)", "", {});
  assert.equal(kindOf(row("0.00 deg", "3 deg", "1981 Model 172P Information Manual p. 4-20 (NTSB docket item 40175286)"), im).kind, "CHOSEN", "zero crab is an ideal, its 3 deg ours");
});

test("the enclosing test and the record above a world check", () => {
  const rust = ["#[test]", "fn stall_speeds() {", "    let x = 1;", "    check(", "        \"a\","].join("\n").split("\n");
  assert.equal(enclosingTest(rust, 4), "stall_speeds");
  const node = ['test("refraction: Bennett", () => {', "  validationRow({});"];
  assert.equal(enclosingTest(node, 2), "refraction: Bennett");
  const py = ['if "water" in world:', "    # Wikipedia, Kensico Reservoir:", "    # 354 ft.", '    check("water", True, "x")'];
  assert.equal(commentAbove(py, 4), "Wikipedia, Kensico Reservoir: 354 ft.");
});

const META = { repo: "ivarvong/gradsim", commit: "abc123", date: "2026-12-12T00:00:00Z", core_build: "a21aadbe", dirty: [] };
const TAPE = { schema: "gradsim.tape/1", name: "c172-stall-x", readings: [{ item: "Stall flaps up, power off, forward c.g.: KCAS", value: 50.6, op: "sum", terms: [] }] };

test("the table: rows with suites, locations, flights; counts; twelve dimensions with the trust metrics computed", () => {
  const files = { "core/tests/c172_validation.rs": Array.from({ length: 50 }, (_, i) => (i === 10 ? "fn the_stall_a_student_practises() {" : "")).join("\n") };
  const t = buildTable({ inputs: [{ text: RUST, crate: "core" }], files, tapes: [TAPE], meta: META });
  assert.equal(t.schema, SCHEMA);
  assert.equal(t.rows.length, 5);
  const stall = t.rows[0];
  assert.equal(stall.suite, "c172");
  assert.equal(stall.subsystem, "Stalls and spins");
  assert.equal(stall.dimension, "flight-dynamics");
  assert.equal(stall.test.fn, "the_stall_a_student_practises");
  assert.equal(stall.test.url, "https://github.com/ivarvong/gradsim/blob/abc123/core/tests/c172_validation.rs#L20");
  assert.deepEqual(stall.fly, { tape: "flights/c172-stall-x.json", reading: 0, value: 50.6 });
  assert.equal(stall.recalled, false);
  assert.equal(t.rows[1].recalled, true);
  assert.equal(t.rows[4].outcome, "CALIBRATION_OFF");
  assert.equal(t.counts.total, 5);
  assert.equal(t.counts.PASS, 2);
  assert.equal(t.counts.suites.c172.flyable, 1);
  assert.equal(t.scoreboard.length, DIMENSIONS.length);
  const trust = t.scoreboard.find((d) => d.dimension === "trust");
  assert.equal(trust.metrics.find((m) => m.id === "trust.recalled-share").value, 20);
  for (const m of trust.metrics) assert.deepEqual(metricProblems(m), [], m.id);
});

test("a file changed since the commit links to main, not to a commit where the line may differ", () => {
  assert.match(codeUrl({ ...META, dirty: ["core/tests/a.rs"] }, "core/tests/a.rs", 3), /blob\/main\/core\/tests\/a\.rs#L3$/);
  assert.match(codeUrl(META, "core/tests/a.rs", 3), /blob\/abc123\//);
});

test("history: one entry per core build, the latest run of a build replacing its entry", () => {
  const t1 = buildTable({ inputs: [{ text: RUST, crate: "core" }], meta: META });
  let h = updateHistory(null, t1);
  assert.equal(h.entries.length, 1);
  h = updateHistory(h, t1);
  assert.equal(h.entries.length, 1, "the same build again replaces");
  const t2 = buildTable({ inputs: [{ text: RUST.replace("50.60 kt", "49.10 kt"), crate: "core" }], meta: { ...META, core_build: "ffffffff" } });
  h = updateHistory(h, t2);
  assert.equal(h.entries.length, 2);
  assert.deepEqual(h.entries[1].values[t2.rows[0].id], [49.1, "PASS"]);
  assert.deepEqual(h.entries[0].values[t1.rows[0].id], [50.6, "PASS"]);
});

test("metrics: the format other tracks emit into is checked, and a planned metric shows as pending", () => {
  const good = {
    schema: METRIC_SCHEMA, id: "rendering.frame-time-p99", dimension: "rendering", title: "Frame time p99", unit: "ms", better: "lower",
    status: "INFO", value: 14.2, kind: "MEASURED", measured_by: { script: "bench.js" },
    reference: { value: 16.7, source: { text: "budgets.json" } },
  };
  assert.deepEqual(metricProblems(good), []);
  assert.ok(metricProblems({ ...good, dimension: "vibes" }).length);
  assert.ok(metricProblems({ ...good, value: "fast" }).length);
  assert.deepEqual(metricProblems({ ...good, status: "PENDING", value: null, measured_by: undefined }), []);
  const t = buildTable({ inputs: [], meta: META, metrics: [good], planned: [{ id: "sound.flyover", dimension: "sound", title: "Flyover", unit: "dBA" }] });
  assert.equal(t.scoreboard.find((d) => d.dimension === "rendering").metrics[0].value, 14.2);
  assert.equal(t.scoreboard.find((d) => d.dimension === "sound").metrics[0].status, "PENDING");
});

test("the committed table: unique ids, every row located and sourced, counts that add up, flights that exist", { skip: !existsSync(new URL("../web/validation/validation.json", import.meta.url)) }, () => {
  const t = JSON.parse(readFileSync(new URL("../web/validation/validation.json", import.meta.url), "utf8"));
  assert.equal(t.schema, SCHEMA);
  const ids = new Set(t.rows.map((r) => r.id));
  assert.equal(ids.size, t.rows.length, "ids are unique");
  for (const r of t.rows) {
    assert.ok(r.test?.file && r.test.line > 0, `${r.id} names its test line`);
    assert.ok(existsSync(new URL("../" + r.test.file, import.meta.url)), `${r.test.file} exists`);
    assert.ok(r.source.text, `${r.id} has a source`);
    assert.ok(["MEASURED", "DERIVED", "CHOSEN", "ILLUSTRATIVE"].includes(r.kind));
    if (r.fly) assert.ok(existsSync(new URL("../web/validation/" + r.fly.tape, import.meta.url)), `${r.fly.tape} is committed`);
  }
  assert.deepEqual(t.counts, { ...countRows(t.rows) });
  // Each short-field condition has two distances measured on one flight. Missing or
  // swapped tapes should fail even if every file the emitter did link still exists.
  const landings = t.rows.filter((r) => r.suite === "c172" && r.item.startsWith("Short-field landing"));
  assert.equal(landings.length, 18);
  for (const ft of [0, 4000, 8000]) for (const temp of [0, 20, 40]) {
    const tape = `flights/c172-short-field-landing-${ft}ft-${temp}c.json`;
    const pair = landings.filter((r) => r.fly?.tape === tape);
    assert.equal(pair.length, 2, tape);
    const { readings } = JSON.parse(readFileSync(new URL("../web/validation/" + tape, import.meta.url), "utf8"));
    for (const r of pair) assert.equal(readings[r.fly.reading].item, r.item);
  }
  for (const s of ["c172", "sr71", "kernel", "sky", "world"]) assert.ok(t.counts.suites[s]?.total > 0, `${s} has rows`);
  for (const d of t.rows.flatMap((r) => r.source.documents).filter((d) => d.file)) {
    assert.ok(existsSync(new URL("../" + d.file, import.meta.url)), d.file);
    assert.match(d.sha256 ?? "", /^[0-9a-f]{64}$/, `${d.file} has its SHA-256`);
  }
});
