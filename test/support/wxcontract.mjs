// The `wx` directive contract with the core (core/src/atmos/scenario.rs on the atmos branch and the contract text the
// two branches share), checked in JavaScript: every line's shape and fixed decimals, the ranges, and the counts.
import assert from "node:assert/strict";

const I = "-?\\d+", D1 = "-?\\d+\\.\\d", D2 = "\\d+\\.\\d{2}", D3 = "\\d+\\.\\d{3}";
const SHAPES = {
  station: new RegExp(`^wx station ${I} ${D1} ${D1} ${D1} \\d+ \\d+( ${D3})?$`),
  level: new RegExp(`^wx level \\d+ ${D1} ${D1} \\d+ \\d+$`),
  gust: /^wx gust \d+$/,
  turbulence: /^wx turbulence \d+ (auto|light|moderate|severe)$/,
  thermals: new RegExp(`^wx thermals \\d+ (auto|${D2} \\d+)$`),
  land: /^wx land (grass|crop|forest|urban|water|desert|snow)$/,
  sky: new RegExp(`^wx sky ${D2}$`),
  microburst: new RegExp(`^wx microburst ${I} ${I} ${D1} \\d+( \\d+( \\d+)?)?$`),
  time: /^wx time \d+$/,
};
const ONCE = ["station", "gust", "turbulence", "thermals", "land", "sky", "time"];

export function checkContract(lines) {
  const count = {};
  let lastLevel = -Infinity, station = null;
  for (const line of lines) {
    const kind = line.split(" ")[1];
    assert.ok(SHAPES[kind], `unknown wx directive: ${line}`);
    assert.match(line, SHAPES[kind], `shape of ${kind}`);
    count[kind] = (count[kind] ?? 0) + 1;
    const n = line.split(" ").slice(2).map(Number);
    if (kind === "station") {
      station = n;
      assert.ok(n[1] >= 850 && n[1] <= 1100, `QNH ${n[1]}`);
      assert.ok(n[3] <= n[2], `dew point ${n[3]} above temperature ${n[2]}`);
      assert.ok(n[4] >= 0 && n[4] < 360 && n[5] >= 0 && n[5] <= 150, `station wind ${n[4]} ${n[5]}`);
    }
    if (kind === "level") {
      assert.ok(station, "the station line comes first");
      assert.ok(n[0] > lastLevel, "levels rise strictly");
      assert.ok(n[0] > station[0], "levels are above the station");
      assert.ok(n[2] <= n[1], `level dew point ${n[2]} above temperature ${n[1]}`);
      assert.ok(n[3] >= 0 && n[3] < 360 && n[4] >= 0 && n[4] <= 400);
      lastLevel = n[0];
    }
    if (kind === "sky") assert.ok(n[0] >= 0 && n[0] <= 1);
  }
  assert.equal(count.station, 1, "exactly one station line");
  for (const k of ONCE) assert.ok((count[k] ?? 0) <= 1, `at most one ${k} line`);
  assert.equal(lines[0].split(" ")[1], "station");
  for (const l of lines) assert.doesNotMatch(l, /^(day|wind|gusts|turbulence) /, "no older weather directive");
}
