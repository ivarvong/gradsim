// The checkride scorer (web/checkride): synthetic flights that violate each criterion by a known amount, the digest,
// the missions' runway numbers against the world, and the repository's scripted pilots flown on the real core and
// scored (their scores are printed: a pilot that misses a tolerance is reported, the scorer is not tuned to it).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadCore, parseLog } from "../web/sim-host.js";
import { encodeLink, decodeLink, verifyLink } from "../web/checkride/link.js";
import { nearestPass, prepare } from "../web/checkride/coach.js";
import { loadWorld, runwayEnd } from "../web/world.js";
import { createScorer, digest, deviations, wrap } from "../web/checkride/scorer.js";
import { replayAndScore } from "../web/checkride/flight.js";
import { MISSIONS } from "../web/checkride/missions.js";
import { FT, KT, DEG, REF, vyAt } from "../web/checkride/acs.js";
import * as syn from "./checkride/synthetic.mjs";
import { flyKeyCircuit } from "./checkride/keyflight.mjs";
import { flyAirwork } from "./checkride/airwork-pilot.mjs";

const score = (samples, tasks, runway = syn.RUNWAY) => { const sc = createScorer({ id: "test", version: 1, tasks, runway }); for (const s of samples) sc.push(s); return sc.result(); };
const crit = (r, id) => r.tasks.flatMap((t) => t.criteria).find((c) => c.id === id) ?? assert.fail("no criterion " + id);
const near = (a, b, eps = 1e-6, what = "") => assert.ok(Math.abs(a - b) <= eps, `${what} ${a} is not ${b}`);
/** Exactly the criteria named fail; every other graded one passes. */
function onlyFails(r, ids) {
  const failed = r.tasks.flatMap((t) => t.criteria).filter((c) => c.pass === false).map((c) => c.id).sort();
  assert.deepEqual(failed, [...ids].sort());
}

test("every ACS code the scorer cites is quoted with its page", () => {
  const r = score(syn.steepTurn(), [{ kind: "steepTurn", direction: "left" }]);
  for (const c of r.tasks[0].criteria) for (const code of String(c.acs).split(",").map((x) => x.trim()).filter((x) => x !== "null")) {
    const full = code.startsWith("PA.") ? code : c.acs.split(",")[0].replace(/S\d+$/, "") + code;
    assert.ok(REF[full], "cited and quoted: " + full);
  }
  assert.equal(REF["PA.V.A.S5"].page, 36);
});

test("steep turn: clean, and each tolerance broken by a known amount at a known tick", () => {
  const left = [{ kind: "steepTurn", direction: "left" }];
  onlyFails(score(syn.steepTurn(), left), []);
  const clean = score(syn.steepTurn(), left);
  assert.equal(clean.tasks[0].status, "pass");
  near(crit(clean, "steepTurn/rollout").value, 0, 1e-9);
  // Altitude: a 130 ft sag 1500 ticks into the turn.
  let s = syn.steepTurn({ altDip: { at: 1500, ft: 130 } }), r = score(s, left), c = crit(r, "steepTurn/altitude");
  onlyFails(r, ["steepTurn/altitude"]); near(c.worst.value, -130, 1e-9); near(c.worst.by, 30, 1e-9);
  assert.equal(s[c.worst.tick].altitude_msl, Math.min(...s.map((x) => x.altitude_msl)), "the worst tick is the lowest sample");
  // Airspeed 12 kt fast; bank 7 degrees steep; roll-out 14 degrees past (left: heading -14).
  r = score(syn.steepTurn({ iasDev: { at: 1000, kt: 12 } }), left); onlyFails(r, ["steepTurn/airspeed"]); near(crit(r, "steepTurn/airspeed").worst.value, 12, 1e-9);
  r = score(syn.steepTurn({ bankPeak: { at: 800, deg: 7 } }), left); onlyFails(r, ["steepTurn/bank"]); near(crit(r, "steepTurn/bank").worst.value, 52, 1e-9);
  r = score(syn.steepTurn({ rolloutErr: 14 }), left); onlyFails(r, ["steepTurn/rollout"]); near(crit(r, "steepTurn/rollout").value, -14, 1e-9);
  r = score(syn.steepTurn({ rolloutErr: -9.9 }), left); onlyFails(r, []);
  // Entry faster than VA (99 KCAS); the wrong direction.
  r = score(syn.steepTurn({ entryKcas: 104 }), left); onlyFails(r, ["steepTurn/entrySpeed"]); near(crit(r, "steepTurn/entrySpeed").value, 104, 1e-9);
  r = score(syn.steepTurn({ dir: -1 }), [{ kind: "steepTurn", direction: "right" }]); onlyFails(r, ["steepTurn/direction"]);
  // Right turns measure the same way.
  r = score(syn.steepTurn({ dir: 1, rolloutErr: 11 }), [{ kind: "steepTurn", direction: "right" }]); onlyFails(r, ["steepTurn/rollout"]); near(crit(r, "steepTurn/rollout").value, 11, 1e-9);
});

test("slow flight: the specified altitude, heading, airspeed +10/-0, bank, no stall warning, 1,500 ft above the ground", () => {
  const tasks = [{ kind: "slowFlight", airspeedKias: 55, holdSeconds: 30 }];
  onlyFails(score(syn.slowFlight().samples, tasks), []);
  let r = score(syn.slowFlight({ altDip: { at: 1500, ft: 120 } }).samples, tasks); onlyFails(r, ["slowFlight/altitude"]); near(crit(r, "slowFlight/altitude").worst.value, 3380, 1e-9);
  r = score(syn.slowFlight({ hdgOff: { at: 1500, deg: 12 } }).samples, tasks); onlyFails(r, ["slowFlight/heading"]); near(crit(r, "slowFlight/heading").worst.value, 12, 1e-9);
  r = score(syn.slowFlight({ iasDip: { at: 1500, kt: 7 } }).samples, tasks); onlyFails(r, ["slowFlight/airspeed"]); near(crit(r, "slowFlight/airspeed").worst.value, 53, 1e-9);
  r = score(syn.slowFlight({ bankPeak: { at: 1500, deg: -11 } }).samples, tasks); onlyFails(r, ["slowFlight/bank"]); near(crit(r, "slowFlight/bank").worst.value, -11, 1e-9);
  r = score(syn.slowFlight({ horn: { at: 1500, ticks: 90 } }).samples, tasks); onlyFails(r, ["slowFlight/warning"]); assert.equal(crit(r, "slowFlight/warning").value, 0.75);
  r = score(syn.slowFlight({ low: 2100 }).samples, tasks); onlyFails(r, ["slowFlight/agl"]); near(crit(r, "slowFlight/agl").value, 1400, 1e-9);
  r = score(syn.slowFlight({ slowTo: 52 }).samples, tasks); assert.equal(r.tasks[0].status, "incomplete");
});

test("power-off and power-on stalls: configuration, heading while inducing, a full stall, a prompt recovery, VY", () => {
  const off = [{ kind: "powerOffStall", flapsMinDeg: 10 }], on = [{ kind: "powerOnStall", throttle: 0.9, flapsMaxDeg: 10 }];
  onlyFails(score(syn.stall().samples, off), []);
  onlyFails(score(syn.stall({ on: true }).samples, on), []);
  let x = syn.stall({ hdgOff: { at: 100, deg: 11 } }), r = score(x.samples, off), c = crit(r, "powerOffStall/heading");
  onlyFails(r, ["powerOffStall/heading"]); near(c.worst.value, 11, 1e-9); assert.equal(c.worst.tick, x.hornAt + 100);
  r = score(syn.stall({ full: false }).samples, off); assert.ok(!crit(r, "powerOffStall/fullstall").pass);
  r = score(syn.stall({ recoverTicks: 300 }).samples, off); onlyFails(r, ["powerOffStall/promptly"]); assert.equal(crit(r, "powerOffStall/promptly").value, (180 + 299) / 120);
  near(crit(score(syn.stall().samples, off), "powerOffStall/promptly").value, (180 + 59) / 120, 0);
  r = score(syn.stall({ flaps: 0 }).samples, off); onlyFails(r, ["powerOffStall/flaps"]);
  r = score(syn.stall({ throttle: 0.2 }).samples, off); onlyFails(r, ["powerOffStall/power"]); near(crit(r, "powerOffStall/power").value, 20, 1e-9);
  r = score(syn.stall({ on: true, throttle: 0.6 }).samples, on); onlyFails(r, ["powerOnStall/power"]);
  r = score(syn.stall({ on: true, flaps: 20 }).samples, on); onlyFails(r, ["powerOnStall/flaps"]);
  r = score(syn.stall({ lowAgl: 1400 }).samples, off); onlyFails(r, ["powerOffStall/agl"]); near(crit(r, "powerOffStall/agl").value, 1400, 1e-9);
  r = score(syn.stall({ accelerate: false }).samples, off); assert.equal(crit(r, "powerOffStall/accelerate").pass, false);
});

test("normal and short-field landing: the point, the centreline, drift, alignment, wheels, sink, approach speed", () => {
  const normal = [{ kind: "landing", approachKias: 65 }], short = [{ kind: "shortField", approachKias: 65 }];
  let r = score(syn.approach().samples, normal);
  onlyFails(r, []); near(crit(r, "landing/point").value, 50, 1e-9);
  r = score(syn.approach({ along: 414 + 450 * FT }).samples, normal); onlyFails(r, ["landing/point"]); near(crit(r, "landing/point").worst.by, 50, 1e-9);
  r = score(syn.approach({ along: 414 - 30 * FT }).samples, normal); onlyFails(r, ["landing/point"]); near(crit(r, "landing/point").value, -30, 1e-9);
  r = score(syn.approach({ along: 414 + 250 * FT }).samples, short); onlyFails(r, ["shortField/point"]); near(crit(r, "shortField/point").worst.by, 50, 1e-9);
  r = score(syn.approach({ across: 2 }).samples, normal); onlyFails(r, ["landing/centreline"]); near(crit(r, "landing/centreline").value, 2 / FT, 1e-9);
  r = score(syn.approach({ drift: 1.5 }).samples, normal); onlyFails(r, ["landing/drift"]); near(crit(r, "landing/drift").value, 1.5 / KT, 1e-9);
  r = score(syn.approach({ crab: -7 * DEG }).samples, normal); onlyFails(r, ["landing/crab"]); near(crit(r, "landing/crab").value, -7, 1e-9);
  r = score(syn.approach({ sink: 3 }).samples, normal); onlyFails(r, ["landing/sink"]); near(crit(r, "landing/sink").value, 3 / FT * 60, 1e-9);
  r = score(syn.approach({ first: "nose" }).samples, normal); onlyFails(r, ["landing/wheels"]);
  const x = syn.approach({ ias: { at: 2000, kt: -8 } }); r = score(x.samples, normal); onlyFails(r, ["landing/airspeed"]);
  near(crit(r, "landing/airspeed").worst.value, 57, 1e-9); assert.equal(crit(r, "landing/airspeed").worst.tick, 2000);
  r = score(syn.approach({ across: 30 }).samples, normal); onlyFails(r, ["landing/centreline", "landing/runway"]);
});

test("go-around: decision before touching down, power immediately, flaps after a positive rate, VY +10/-5", () => {
  const tasks = [{ kind: "goAround", safeAltitudeFt: 500 }];
  onlyFails(score(syn.goAround().samples, tasks), []);
  let r = score(syn.goAround({ powerTicks: 720 }).samples, tasks); onlyFails(r, ["goAround/power"]); assert.ok(crit(r, "goAround/power").value > 3);
  r = score(syn.goAround({ flapsAt: 60 }).samples, tasks); onlyFails(r, ["goAround/configure"]); assert.ok(crit(r, "goAround/configure").value < 0);
  r = score(syn.goAround({ vyOff: 12 }).samples, tasks); onlyFails(r, ["goAround/vy"]); near(crit(r, "goAround/vy").worst.value, 12 + 76 - vyAt(500 * FT), 1e-9);
  r = score(syn.goAround({ touch: true }).samples, tasks); onlyFails(r, ["goAround/decision"]);
});

test("take-off and climb: the roll on the centreline, VY +10/-5 to the safe altitude, the climb-out track", () => {
  const tasks = [{ kind: "takeoff", safeAltitudeFt: 500 }];
  onlyFails(score(syn.takeoff().samples, tasks), []);
  let r = score(syn.takeoff({ rollOff: 4 }).samples, tasks); onlyFails(r, ["takeoff/roll"]); near(crit(r, "takeoff/roll").worst.value, 4 / FT, 1e-9);
  r = score(syn.takeoff({ vyOff: -7 }).samples, tasks); onlyFails(r, ["takeoff/vy"]); near(crit(r, "takeoff/vy").worst.value, -7, 1e-9);
  r = score(syn.takeoff({ trackOff: -40 }).samples, tasks); onlyFails(r, ["takeoff/track"]); near(crit(r, "takeoff/track").worst.value, -40 / FT, 1e-9);
});

test("traffic pattern: legs in order, pattern altitude ±100 ft and airspeed ±10 kt on downwind", () => {
  const tasks = [{ kind: "pattern", side: -1, altitudeFt: 1000, downwindKias: 90 }];
  onlyFails(score(syn.pattern(), tasks), []);
  let r = score(syn.pattern({ altDip: 130 }), tasks); onlyFails(r, ["pattern/altitude"]); near(crit(r, "pattern/altitude").worst.value, -130, 1e-9);
  r = score(syn.pattern({ speed: 101 }), tasks); onlyFails(r, ["pattern/airspeed"]); near(crit(r, "pattern/airspeed").worst.value, 101, 1e-9);
  r = score(syn.pattern({ skip: "base" }), tasks); assert.equal(crit(r, "pattern/legs").pass, false);
});

test("emergency approach: best glide ±10 kt, and the field reached", () => {
  const tasks = [{ kind: "emergencyApproach" }];
  onlyFails(score(syn.emergency().samples, tasks), []);
  let r = score(syn.emergency({ dip: -12 }).samples, tasks); onlyFails(r, ["emergencyApproach/glide"]); near(crit(r, "emergencyApproach/glide").worst.value, 53, 1e-9);
  r = score(syn.emergency({ across: 40 }).samples, tasks); onlyFails(r, ["emergencyApproach/field"]);
  r = score(syn.emergency({ along: -100 }).samples, tasks); onlyFails(r, ["emergencyApproach/field"]);
});

test("a crash fails every task still open; the deviations are listed in time order", () => {
  const s = syn.steepTurn({ altDip: { at: 500, ft: 150 }, iasDev: { at: 1500, kt: 15 } });
  const r = score(s, [{ kind: "steepTurn", direction: "left" }]);
  const d = deviations(r);
  assert.deepEqual(d.map((x) => x.id), ["steepTurn/altitude", "steepTurn/airspeed"]);
  assert.ok(d[0].tick < d[1].tick);
  const crashed = s.slice(0, 1000).concat([{ ...s[1000], tick: 1000, status: 1 }]);
  const c = score(crashed, [{ kind: "steepTurn", direction: "left" }]);
  assert.equal(c.pass, false); assert.equal(c.crash.tick, 1000); assert.equal(c.tasks[0].status, "incomplete");
});

test("the digest: the same flight, the same digest; a value changed in its last bit, another", async () => {
  const s = syn.steepTurn({ altDip: { at: 1500, ft: 40 } });
  const a = await digest(score(s, [{ kind: "steepTurn", direction: "left" }])), b = await digest(score(s, [{ kind: "steepTurn", direction: "left" }]));
  assert.equal(a, b);
  const t = s.map((x) => ({ ...x }));
  const k = t.findIndex((x) => x.altitude_msl === Math.min(...s.map((y) => y.altitude_msl)));
  const buf = new Float64Array([t[k].altitude_msl]), bits = new BigInt64Array(buf.buffer); bits[0] -= 1n; t[k].altitude_msl = buf[0];
  assert.notEqual(await digest(score(t, [{ kind: "steepTurn", direction: "left" }])), a, "one ULP of one altitude moves the score's digest");
  assert.equal(wrap(3 * Math.PI), Math.PI); assert.equal(wrap(-Math.PI), Math.PI);
});

// ---- On the real core ------------------------------------------------------------------------------------------------
const at = (p) => new URL(p, import.meta.url);
const bytes = async (path) => { const b = readFileSync(path); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); };
const world = await loadWorld(at("../web/world/").pathname, bytes, async (p) => JSON.parse(readFileSync(p, "utf8")));
const core = await loadCore(readFileSync(at("../web/sim.wasm")));
core.setTerrainTile(world.tileBytes);

/** The score as a table, for the test's output. */
export function table(r) {
  const out = [];
  for (const t of r.tasks) {
    out.push(`  ${t.title}: ${t.status.toUpperCase()}`);
    for (const c of t.criteria) {
      const v = c.min !== null ? `${c.min.toFixed(1)} to ${c.max.toFixed(1)}` : typeof c.value === "number" ? c.value.toFixed(1) : String(c.value);
      out.push(`    ${c.pass === null ? "  -  " : c.pass ? "PASS " : "FAIL "} ${c.kind.padEnd(7)} ${String(c.acs ?? "").padEnd(16)} ${c.label} [${v}${c.unit ? " " + c.unit : ""}]`);
    }
  }
  return out.join("\n");
}

test("the missions' runway numbers are the world's", () => {
  const { airport, runway, end } = runwayEnd(world.manifest, "HPN", "16"), m = MISSIONS["first-solo"];
  assert.equal(m.place.lat, end.lat); assert.equal(m.place.lon, end.lon); assert.equal(m.place.heading, end.true_heading);
  assert.equal(m.runway.length, runway.length_ft * FT); assert.equal(m.runway.width, runway.width_ft * FT);
  assert.equal(airport.elevation_ft, 439);
  assert.equal(MISSIONS["engine-out"].place.lat, end.lat);
});

for (const assistOn of [true, false]) {
  test(`the keyboard pilot's circuit (auto-rudder ${assistOn ? "on" : "off"}), scored as a first solo`, async () => {
    const flight = flyKeyCircuit(core, world, { assistOn });
    assert.ok(flight.stopped && flight.status === 0, "the pilot lands and stops");
    const r = await replayAndScore(core, flight.text, MISSIONS["first-solo"]);
    assert.equal(r.verdict, "match"); assert.equal(r.wrongStart, null);
    console.log(`keyboard pilot, auto-rudder ${assistOn ? "on" : "off"}: ${r.result.passed} of ${r.result.graded} graded criteria pass; digest ${r.digest.slice(0, 16)}\n${table(r.result)}`);
    // What this pilot flies, it flies: the legs in order and a touchdown on the runway. The rest is reported above.
    assert.equal(crit(r.result, "pattern/legs").pass, true);
    assert.equal(crit(r.result, "landing/runway").pass, true);
    assert.equal(crit(r.result, "takeoff/vy").pass, true);
    // Scored twice, the same digest.
    assert.equal((await replayAndScore(core, flight.text, MISSIONS["first-solo"])).digest, r.digest);
  });
}

test("the air work pilot passes the air work; the same pilot made sloppy fails exactly the steep turns' bank and altitude", async () => {
  const good = flyAirwork(core, MISSIONS.airwork);
  const r = await replayAndScore(core, good.text, MISSIONS.airwork);
  assert.equal(r.verdict, "match");
  console.log(`air work pilot: ${r.result.passed} of ${r.result.graded}; digest ${r.digest.slice(0, 16)}\n${table(r.result)}`);
  assert.deepEqual(r.result, good.scorer.result(), "the live score is the replayed score");
  assert.equal(r.result.pass, true, "the air work pilot passes every task it flies");
  const bad = flyAirwork(core, MISSIONS.airwork, { steepBank: 53, turnAltitude: 8 });
  const b = await replayAndScore(core, bad.text, MISSIONS.airwork);
  onlyFails(b.result, ["steepTurn/bank", "steepTurn/altitude", "steepTurn/bank", "steepTurn/altitude"]);
});

test("a checkride link: the flight and its claimed score; verified only when the replay and the rescore agree", async () => {
  const flight = flyAirwork(core, MISSIONS.airwork, { steepBank: 46, turnAltitude: 8 });
  const scored = await replayAndScore(core, flight.text, MISSIONS.airwork);
  const text = await encodeLink(flight.text, MISSIONS.airwork, scored.result, scored.digest);
  console.log(`air work link: ${parseLog(flight.text).rows.length} control rows, ${parseLog(flight.text).end.tick} ticks; the fragment is ${text.length} characters (the log as text: ${flight.text.length})`);
  const decoded = await decodeLink(text);
  assert.equal(decoded.error, undefined);
  assert.equal(decoded.logText.split("\n").filter((l) => l.startsWith("row ")).join("\n"), flight.text.split("\n").filter((l) => l.startsWith("row ")).join("\n"), "the rows come back as flown");
  const v = await verifyLink(core, decoded);
  assert.equal(v.status, "verified", v.why);
  assert.equal(v.digest, scored.digest);
  // A claim that is not the flight's score.
  const better = await encodeLink(flight.text, MISSIONS.airwork, { ...scored.result, pass: true }, "0".repeat(64));
  assert.equal((await verifyLink(core, await decodeLink(better))).status, "mismatch");
  // One control changed: the replay no longer ends on the fingerprint the link claims.
  const rows = parseLog(flight.text).rows;
  const k = Math.floor(rows.length / 2);
  const altered = flight.text.replace(`row ${rows[k].tick} ${rows[k].controls.join(" ")}`, `row ${rows[k].tick} ${rows[k].controls.map((c, i) => (i === 0 ? c + 1 : c)).join(" ")}`);
  assert.notEqual(altered, flight.text);
  assert.equal((await verifyLink(core, await decodeLink(await encodeLink(altered, MISSIONS.airwork, scored.result, scored.digest)))).status, "diverged");
  // The bytes cut or flipped: not read at all.
  assert.ok((await decodeLink(text.slice(0, -9))).error);
  assert.ok((await decodeLink(text.slice(0, 40) + (text[40] === "A" ? "B" : "A") + text.slice(41))).error);
});

// ---- What would have fixed it -----------------------------------------------------------------------------------------
/**
 * The coach on a failed criterion, as the page runs it: from the flight's saved states and samples (one replay),
 * starting at the stretch. The corrected flight is then replayed from tick 0 and scored again: the same fingerprint
 * and the same result digest as the coach's checkpointed scoring, so starting at the stretch hides nothing.
 */
async function coached(text, mission, id) {
  const scored = await replayAndScore(core, text, mission);
  const prep = await prepare(core, text, mission);
  const t0 = performance.now();
  const fix = await nearestPass(core, text, mission, scored.result, id, { checkpoints: prep.checkpoints, samples: prep.samples });
  const ms = performance.now() - t0;
  console.log(`coach ${id}: before ${JSON.stringify(fix.before.worst ?? fix.before.value)}, after ${JSON.stringify(fix.after?.worst ?? fix.after?.value)}; ` +
    `${fix.iterations} iterations (${fix.timing.dual} with derivatives, ${fix.timing.values} trials), ${(ms / 1000).toFixed(1)} s from the state at tick ${fix.timing.startedFrom}; ` +
    `${fix.fixed ? "FIXED" : "not fixed"}${fix.newlyFailed.length ? "; now failing " + fix.newlyFailed : ""}`);
  for (const l of fix.advice.lines) console.log("  " + l.text);
  const again = await replayAndScore(core, fix.log, mission, { yieldEvery: 0 });
  assert.equal(again.verdict, "match", "the corrected flight replays from tick 0 to the fingerprint it was sealed with");
  assert.equal(again.digest, fix.digest, "scoring from the stretch's saved state gives the full replay's result");
  return fix;
}

test("what would have fixed it: a steep turn that sagged 114 ft, in pitch attitude and power", async () => {
  const flight = flyAirwork(core, MISSIONS.airwork, { steepBank: 46, turnAltitude: 5 });
  const fix = await coached(flight.text, MISSIONS.airwork, "steepTurn/altitude");
  assert.ok(fix.before.min < -100 && fix.after.min >= -100, "the altitude band is met after, not before");
  assert.equal(fix.fixed, true);
  assert.deepEqual(fix.newlyFailed, []);
  assert.ok(fix.advice.lines.some((l) => l.name === "pitch attitude" || l.name === "power"), "said as attitude or power");
});

test("what would have fixed it: the keyboard pilot's late flare floats 488 ft past the point", async () => {
  const flight = flyKeyCircuit(core, world, { assistOn: true, flareAt: 2 });
  const fix = await coached(flight.text, MISSIONS["first-solo"], "landing/point");
  assert.equal(fix.verdict, "match");
  assert.ok(fix.before.value > 400 && fix.after.value >= 0 && fix.after.value <= 400);
  assert.equal(fix.fixed, true);
});

test("what would have fixed it: a steep turn that sagged 179 ft (the pitch held with the bank held)", async () => {
  const flight = flyAirwork(core, MISSIONS.airwork, { steepBank: 46, turnAltitude: 8 });
  const fix = await coached(flight.text, MISSIONS.airwork, "steepTurn/altitude");
  assert.ok(fix.before.min < -170 && fix.after.min >= -100);
  assert.equal(fix.fixed, true);
  assert.ok(fix.advice.lines.find((l) => l.name === "pitch attitude").points.some((q) => q.value > 0.5), "more nose-up, measured");
});

test("what would have fixed it: a stall recovered in 4 s, said as the nose lowered first", async () => {
  const flight = flyAirwork(core, MISSIONS.airwork, { recoverStick: 0.45, recoverHold: 3.6 });
  const fix = await coached(flight.text, MISSIONS.airwork, "powerOffStall/promptly");
  assert.ok(fix.before.value > 3 && fix.after.value <= 3);
  assert.equal(fix.fixed, true);
  const pitch = fix.advice.lines.find((l) => l.name === "pitch attitude");
  assert.ok(pitch.points[0].value < -1, "the first change is the nose lowered");
});

test("what would have fixed it: slow flight sinking below its altitude, in attitude and power", async () => {
  const flight = flyAirwork(core, MISSIONS.airwork, { slowPower: -0.25 });
  const fix = await coached(flight.text, MISSIONS.airwork, "slowFlight/altitude");
  assert.equal(fix.fixed, true);
  assert.deepEqual(fix.newlyFailed, []);
});

test("what would have fixed it: the keyboard pilot's downwind 124 ft low", async () => {
  const flight = flyKeyCircuit(core, world, { assistOn: true });
  const fix = await coached(flight.text, MISSIONS["first-solo"], "pattern/altitude");
  assert.ok(fix.before.min < -100 && fix.after.min >= -100);
  assert.equal(fix.after.pass, true);
  assert.deepEqual(fix.newlyFailed, [], "nothing judged on the corrected stretch broke");
});
