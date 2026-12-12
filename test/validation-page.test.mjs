// The validation page's data handling (web/validation/data.js) and "fly this row" (web/validation/fly.js): every
// tape the Rust tests wrote flies again on the shipped WebAssembly core to the fingerprint the test recorded
// natively, and reads each row's value as the test read it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  filterRows, countsOf, subsystemsOf, parseTolerance, toleranceUsed, historyOf, changedSince, sparkPath, readState, writeState, fmt,
} from "../web/validation/data.js";
import { flyTape, evaluate, neededReadings, tapeTicks } from "../web/validation/fly.js";
import { loadCore } from "../web/sim-host.js";
import { hashCode } from "../scripts/hash-code.mjs";

const row = (o) => ({
  id: "c172/x", suite: "c172", subsystem: "Stalls and spins", dimension: "flight-dynamics", item: "Stall flaps up: KCAS", outcome: "PASS",
  reference: { text: "51.00 kt", value: 51, unit: "kt" }, measured: { text: "50.60 kt", value: 50.6, unit: "kt" }, tolerance: { text: "3 kt", relative: false },
  source: { text: "Information Manual p. ii" }, recalled: false, test: { file: "core/tests/c172_validation.rs", fn: "the_stall" }, ...o,
});
const ROWS = [
  row({}),
  row({ id: "c172/y", outcome: "MISS", item: "Spin turn rate", subsystem: "Stalls and spins", recalled: true }),
  row({ id: "sr71/z", suite: "sr71", outcome: "CALIBRATION_OFF", subsystem: "Performance", fly: { tape: "flights/a.json" } }),
  row({ id: "c172/w", outcome: "CALIBRATION", subsystem: "Engine", source: { text: "Lycoming 60297-30 fig. 3-10" } }),
];

test("filters: suite, outcome (calibration includes the off ones), subsystem, words, recalled, flyable", () => {
  assert.equal(filterRows(ROWS, {}).length, 4);
  assert.equal(filterRows(ROWS, { suite: "c172" }).length, 3);
  assert.deepEqual(filterRows(ROWS, { outcome: "CALIBRATION" }).map((r) => r.id), ["sr71/z", "c172/w"]);
  assert.equal(filterRows(ROWS, { subsystem: "Engine" }).length, 1);
  assert.deepEqual(filterRows(ROWS, { query: "lycoming fig" }).map((r) => r.id), ["c172/w"]);
  assert.deepEqual(filterRows(ROWS, { recalled: true }).map((r) => r.id), ["c172/y"]);
  assert.deepEqual(filterRows(ROWS, { fly: true }).map((r) => r.id), ["sr71/z"]);
  assert.deepEqual(countsOf(ROWS), { total: 4, PASS: 1, MISS: 1, CALIBRATION: 2, recalled: 1, fly: 1 });
  assert.deepEqual(subsystemsOf(ROWS), [{ name: "Stalls and spins", n: 2 }, { name: "Performance", n: 1 }, { name: "Engine", n: 1 }]);
});

test("tolerance used: absolute and relative tolerances, nothing for words or yes/no checks", () => {
  assert.deepEqual(parseTolerance("15 %"), { value: 0.15, relative: true });
  assert.deepEqual(parseTolerance("3 ft"), { value: 3, relative: false });
  assert.equal(parseTolerance("equal"), null);
  assert.ok(Math.abs(toleranceUsed(row({})) - 0.4 / 3) < 1e-12);
  assert.ok(Math.abs(toleranceUsed(row({ tolerance: { text: "2 %" } })) - 0.4 / 1.02) < 1e-12);
  assert.equal(toleranceUsed(row({ tolerance: { text: "0" } })), null);
  assert.equal(toleranceUsed(row({ measured: { text: "did not trim", value: null } })), null);
});

test("history: a row's values across builds, and the rows whose outcome changed between the last two", () => {
  const h = { entries: [
    { core_build: "a", commit: "1", date: "2026-12-01", values: { "c172/x": [50.1, "PASS"], "c172/y": [60, "PASS"] } },
    { core_build: "b", commit: "2", date: "2026-12-12", values: { "c172/x": [50.6, "PASS"], "c172/y": [63, "MISS"], "c172/new": [1, "PASS"] } },
  ] };
  assert.deepEqual(historyOf(h, "c172/x").map((x) => x.value), [50.1, 50.6]);
  assert.deepEqual(historyOf(h, "c172/new").map((x) => x.build), ["b"]);
  assert.deepEqual(changedSince(h), [{ id: "c172/y", from: "PASS", to: "MISS" }]);
  assert.deepEqual(changedSince({ entries: [h.entries[0]] }), []);
  assert.equal(sparkPath([1, 2, null, 3], 100, 20), "M2.0,18.0L34.0,10.0M98.0,2.0");
  assert.equal(sparkPath([], 100, 20), "");
});

test("the page's state goes through the fragment and back", () => {
  const s = { suite: "c172", outcome: "MISS", subsystem: "Stalls and spins", query: "stall kcas", recalled: true, fly: false, row: "c172/x", dimension: "" };
  assert.deepEqual(readState(writeState(s)), s);
  assert.equal(writeState({ suite: "", outcome: "", subsystem: "", query: "", recalled: false, fly: false, row: "" }), "");
  assert.deepEqual(readState(""), { suite: "", outcome: "", subsystem: "", query: "", dimension: "", recalled: false, fly: false, row: "" });
  assert.equal(fmt(50.597053), "50.6");
  assert.equal(fmt(1.2e-12), "1.20e-12");
  assert.equal(fmt(true), "yes");
});

test("a reading is the sum of its terms (or their hypot), each field at its tick times mul over div", () => {
  const taken = new Map([[10, { agl: 300 }], [20, { agl: 100, calibrated_airspeed: 26 }]]);
  const r = { op: "sum", terms: [{ field: "agl", tick: 10, mul: 1, div: 0.3048 }, { field: "agl", tick: 20, mul: -1, div: 0.3048 }] };
  assert.ok(Math.abs(evaluate(r, taken) - 200 / 0.3048) < 1e-9);
  assert.equal(evaluate({ op: "hypot", terms: [{ field: "agl", tick: 20, mul: 3, div: 100 }, { field: "calibrated_airspeed", tick: 20, mul: 1, div: 6.5 }] }, taken), 5);
  assert.throws(() => evaluate({ op: "sum", terms: [{ field: "agl", tick: 99, mul: 1, div: 1 }] }, taken), /no agl at tick 99/);
  assert.deepEqual([...neededReadings({ readings: [r] }).keys()], [10, 20]);
  assert.equal(tapeTicks({ rows: [[4, 0], [8, 1]] }), 12);
});

// The tapes this gate's Rust tests just wrote (out/), or the committed ones the page serves.
const fresh = new URL("../out/validation/flights/", import.meta.url), shipped = new URL("../web/validation/flights/", import.meta.url);
const dir = existsSync(fresh) && readdirSync(fresh).length ? fresh : shipped;
const tapes = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".json")).sort() : [];
const wasm = readFileSync(new URL("../web/sim.wasm", import.meta.url));

test("every validation flight flies again on the shipped core: the same fingerprint, the same readings", { skip: !tapes.length && "no tapes" }, async () => {
  const core = await loadCore(wasm);
  for (const f of tapes) {
    const tape = JSON.parse(readFileSync(new URL(f, dir), "utf8"));
    const res = await flyTape(tape, core, { trace: ["agl"], every: 120 });
    assert.equal(res.fingerprint, tape.end.fingerprint, `${f}: the flight here is not the test's flight`);
    assert.equal(res.tick, tape.end.tick, f);
    assert.ok(res.same, f);
    assert.ok(res.readings.length > 0, `${f} has readings`);
    for (const r of res.readings) {
      assert.ok(Math.abs(r.diff) <= 1e-9 * Math.max(1, Math.abs(r.recorded)), `${f} ${r.item}: ${r.value} here, ${r.recorded} in the test`);
    }
    assert.ok(res.trace.samples.length > 2, `${f} traced`);
  }
});

test("a tape refuses what it cannot fly: another vehicle, a tile, another control order", async () => {
  const tape = { schema: "gradsim.tape/1", vehicle: "c172", hz: 120, terrain: { kind: "level", elevation: 3.54 }, at: { lat: 36, lon: -75, heading: 0 }, spawn: { kind: "parked" }, scenario: "", controls: [], start: { tick: 0 }, rows: [], end: { tick: 0, fingerprint: "0" }, readings: [] };
  await assert.rejects(flyTape({ ...tape, schema: "x" }, wasm), /not a gradsim tape/);
  await assert.rejects(flyTape({ ...tape, vehicle: "sr71" }, wasm), /only C172/);
  await assert.rejects(flyTape(tape, wasm), /controls are not the tape's/);
});

test("the build hashes the page's code too: validation.html gets the import map, its modules and the core move under /code/", async () => {
  const dir = join(mkdtempSync(join(tmpdir(), "gradsim-validation-")), "web");
  cpSync(new URL("../web/", import.meta.url).pathname, dir, { recursive: true, filter: (p) => !/\/web\/world\/.+\/|\/web\/world\/[^/]+\.(?!js$)[^/]+$/.test(p) });
  try {
    await hashCode(dir);
    const html = readFileSync(join(dir, "validation.html"), "utf8");
    const map = JSON.parse(/<script type="importmap">\n(.*)\n<\/script>/.exec(html)[1]).imports;
    assert.match(map["/validation/page.js"], /^\/code\/validation\/page\.[0-9a-f]{12}\.js$/);
    assert.ok(html.indexOf('type="importmap"') < html.indexOf('<script type="module">'), "the map comes before the module");
    const page = readFileSync(join(dir, map["/validation/page.js"].slice(1)), "utf8");
    assert.match(page, /new URL\("code\/sim\.[0-9a-f]{12}\.wasm", location\.origin \+ "\/"\)/, "the page flies the hashed core");
    assert.ok(existsSync(join(dir, "validation/validation.json")), "the table stays where the page fetches it");
  } finally {
    rmSync(join(dir, ".."), { recursive: true, force: true });
  }
});
