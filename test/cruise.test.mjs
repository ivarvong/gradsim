// A long leg on a phone with no hands on it: the airplane's own autopilot worked from the Systems sheet, and time run up to eight
// times as fast under it. Faster time is more of the same ticks a frame: the same flight, the same log, the same bits.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import * as page from "./support/page.mjs";
import { createCruise, engage, look, nextStop, refuses, slowly, risingGround, createAwake, HDG, HOLD, CLIMB, RULE } from "../web/cruise.js";
import { createHistory } from "../web/flight-history.js";
import { parseLog, Replay } from "../web/sim-host.js";

const FT = 0.3048, KT = 0.514444, DEG = Math.PI / 180, skip = !page.supported, { $, fly, frames } = page;
const locks = [], wakeLock = { request: async (what) => { const l = { what, held: true, on: {}, addEventListener(t, f) { l.on[t] = f; }, async release() { l.held = false; l.on.release?.(); } }; locks.push(l); return l; } };
const sim = page.supported ? await page.boot("?mode=flight&place=hpn&lat=41.05&lon=-73.7&h=1500", { width: 400, height: 800, coarse: true, setup: () => { navigator.wakeLock = wakeLock; } }) : null;
const get = (n) => sim.core.get(n), row = (id, v) => $(id).querySelectorAll("button").find((b) => b.dataset.v === v), tapped = (id) => { $(id).fire("pointerdown"); $(id).fire("pointerup"); }, feet = () => get("altimeter_altitude") / FT;
const finger = (x, y) => ({ pointerId: 1, clientX: x, clientY: y, button: 0, pointerType: "touch" }), shown = () => sim.annunciationsShown().map((a) => a.text).join("; ");
/** Seconds of the flight's own clock, at whatever pace. */
async function pass(seconds) { const to = get("tick") + seconds * 120; for (let i = 0; get("tick") < to && get("status") === 0; i++) { frames(1); if (i % 20 === 0) await page.idle(0); } }

test("the knobs a pilot would turn, and never into a stall", () => {
  const c = createCruise(), s = { altimeter_altitude: 5020 * FT, altitude_msl: 0, heading_indicator: 100 * DEG, ground_track: 90 * DEG, ground_speed: 55, indicated_airspeed: 100 * KT, roll: 0, pitch: 0, contacts: 0 }, at = Object.fromEntries(engage(c, s));
  const step = (more = {}, course = null) => { Object.assign(s, more); const sets = look(c, s, at, course); Object.assign(at, Object.fromEntries(sets)); return sets; };
  assert.deepEqual([at.heading_bug, at.ap_lateral, at.autopilot, c.altitude], [100, HDG, 1, 5000]); assert.deepEqual(step(), [["ap_vertical", HOLD]]); assert.deepEqual(step(), [], "held, it writes nothing");
  assert.deepEqual(step({ altimeter_altitude: 5050 * FT }), [], "50 ft is held"); c.altitude = 7500; step(); assert.deepEqual([at.ap_vertical, at.ap_vs], [CLIMB, 500]);
  step({ altimeter_altitude: 7430 * FT }); assert.equal(at.ap_vs, 200, "it eases into the height"); step({ altimeter_altitude: 7485 * FT }); assert.equal(at.ap_vertical, HOLD);
  // The course, by the track over the ground: 10 degrees of drift and gyro error between them are the bug's to take up.
  c.course = true; step({}, 270); assert.equal(at.heading_bug, 280); step({ heading_indicator: 280 * DEG, ground_track: 268 * DEG }, 270); assert.equal(at.heading_bug, 282);
  c.altitude = 9500; s.indicated_airspeed = 65 * KT; for (let i = 0; i < 4; i++) step(); assert.equal(at.ap_vs, 100, "slow, the climb gives way"); for (let i = 0; i < 20; i++) step(); assert.equal(at.ap_vs, RULE.sink, "and a stopped engine is a glide");
  s.indicated_airspeed = 90 * KT; for (let i = 0; i < 20; i++) step(); assert.equal(at.ap_vs, 500);
  assert.equal(nextStop(42, 5, 1), 45); assert.equal(nextStop(45, 5, 1), 50); assert.equal(nextStop(42, 5, -1), 40); assert.equal(nextStop(5000, 500, -1), 4500);
  assert.ok(refuses({ ...s, contacts: 3 }) && refuses({ ...s, roll: 1 }) && refuses({ ...s, indicated_airspeed: 50 * KT }) && !refuses(s));
});

test("time is a pilot's own again for every reason there is", () => {
  const ok = { live: true, flown: true, agl: 1000, contacts: 0, waiting: false, hands: false, engine: true, near: null };
  assert.equal(slowly(ok), null); for (const [k, v] of Object.entries({ live: false, flown: false, agl: 304, contacts: 1, waiting: true, hands: true, engine: false, near: 9.9 })) assert.equal(typeof slowly({ ...ok, [k]: v }), "string", k);
});

test("a finger engages it, sends it up and round, and it holds the height hands off", { skip }, async () => {
  $("fly").fire("click"); fly(2); $("sysBtn").fire("pointerdown"); row("sRate", "8").fire("click"); assert.equal(sim.rate(), 1, "not with nobody flying"); fly(0.1); assert.match(shown(), /WHILE AN AUTOPILOT FLIES/);
  const there = () => ["apHeadingRow", "apAltitudeRow", "rateRow", "startRow"].map((id) => !$(id).hidden);
  fly(1); assert.deepEqual(there(), [false, false, false, false], "nothing for an autopilot that is off, nor a starter for an engine that runs");
  row("sSteer", "heading").fire("click"); fly(1); assert.deepEqual(there(), [true, true, true, false]); assert.equal(get("autopilot_engaged"), 1); assert.equal(sim.cruise().altitude, Math.round(feet() / 100) * 100);
  tapped("apAltitudeUp"); for (let i = 0; i < 4; i++) tapped("apHeadingDown"); assert.equal(sim.cruise().altitude % 500, 0);
  const want = sim.cruise().altitude, bug = sim.core.panel().heading_bug; row("sRate", "8").fire("click"); assert.equal(sim.rate(), 8); await pass(170);
  let least = Infinity, most = -Infinity; for (let i = 0; i < 8; i++) { await pass(10); least = Math.min(least, feet()); most = Math.max(most, feet()); }
  assert.ok(want - least < 60 && most - want < 60, `${least.toFixed(0)} to ${most.toFixed(0)} ft of ${want}`); assert.ok(Math.abs(((get("heading_indicator") / DEG - bug) % 360 + 540) % 360 - 180) < 3); assert.equal(sim.rate(), 8);
});

test("eight times as fast is the same flight: the ticks at 8 and the ticks at 1 end on the same bits, and so does the log", { skip }, async () => {
  await pass(30);
  const last = createHistory({ getItem: (k) => page.stored.get(k) ?? null, setItem() {}, removeItem() {} }).unfinished(), stored = [...page.stored]; assert.equal(sim.rate(), 8);
  await pass(40 + (get("tick") - last.tick) / 120 % 1);
  const r = spawnSync(process.execPath, [fileURLToPath(new URL("support/second-page.mjs", import.meta.url))], { input: JSON.stringify({ address: last.link, stored, until: get("tick") }), encoding: "utf8", maxBuffer: 1 << 28 }), slow = JSON.parse(r.stdout.trim().split("\n").at(-1));
  assert.equal(slow.later.rate, 1); assert.equal(slow.later.tick, get("tick")); assert.equal(slow.later.fingerprint, sim.core.fingerprint()); assert.deepEqual(parseLog(slow.log).rows, parseLog(sim.log()).rows);
});

test("back to the pilot's own pace at once: a hand, low, no autopilot, late ground, near the field, a pause", { skip }, async () => {
  const fast = () => { row("sRate", "4").fire("click"); assert.equal(sim.rate(), 4, shown()); };
  $("sysClose").fire("click"); fast(); $("c").fire("pointerdown", finger(150, 640)); frames(1); assert.equal(sim.rate(), 4, "a finger that only rests on the glass flies nothing"); $("c").fire("pointermove", finger(165, 640)); const t = get("tick"); frames(1); assert.equal(sim.rate(), 1); assert.equal(get("tick") - t, 2, "from the very frame it moved in");
  $("c").fire("pointermove", finger(230, 640)); fly(0.5); $("c").fire("pointerup", finger(230, 640)); assert.equal(sim.cruise().on, false, "and a firm hand has the airplane"); fly(0.2); assert.match(shown(), /YOU HAVE THE STICK/); assert.equal(sim.core.panel().autopilot, 0);
  fly(5); row("sSteer", "heading").fire("click"); fly(1); fast(); row("sSteer", "off").fire("click"); assert.equal(sim.rate(), 1);
  // A program is an autopilot like any other here.
  const { program: hold } = await sim.programs.load(readFileSync(new URL("../web/programs/autopilot.wasm", import.meta.url)), "heading_hold");
  row("sSteer", "heading").fire("click"); sim.programs.host.engage(hold); fly(1.1); assert.equal(sim.cruise().on, false); fast(); sim.programs.host.release(hold); frames(1); assert.equal(sim.rate(), 1);
  row("sSteer", "heading").fire("click"); fly(1); fast(); sim.pause(true); assert.equal(sim.rate(), 1); sim.pause(false);
  // The ground ahead does not come: the core refuses the step, time stands and then goes on at the pilot's pace.
  fast(); const land = sim.ground(), fetch = globalThis.fetch; let let_go; globalThis.fetch = (u) => (/land\.gz/.test(u) ? new Promise((ok) => { let_go = () => ok(fetch(u)); }) : fetch(u)); land.tiles.clear(); sim.core.keepGround(0, 0, 0);
  frames(2); await page.idle(20); frames(2); const stood = get("tick"); assert.equal(sim.rate(), 1); frames(30); assert.equal(get("tick"), stood); globalThis.fetch = fetch; let_go(); for (let i = 0; i < 50 && get("tick") === stood; i++) { await page.idle(50); frames(1); } assert.ok(get("tick") > stood);
  assert.equal(sim.core.get("status"), 0);
});

test("ground ahead that the autopilot would pass too low over is said, and the clock is the pilot's own", { skip }, async () => {
  const s = { ground_speed: 55, ground_track: 0, lat: 0.7, lon: -2, altitude_msl: 2000, vertical_speed: 0 }, hill = (lat) => (lat > 0.7 + 5 * 1852 / 6.371e6 ? 2500 : 1000);
  assert.deepEqual(risingGround(s, 2000, hill), { ft: 8200, nm: 5.5 }); assert.equal(risingGround(s, 2000, () => 1000), null); assert.equal(risingGround(s, 2000, () => null), null); const down = { ...s, vertical_speed: -4 }; assert.equal(risingGround(down, 1100, () => 1000)?.nm, 6.5, "a descent goes on"); assert.equal(risingGround(down, 1300, () => 1000), null, "to the height asked for");
  assert.equal(risingGround({ ...s, vertical_speed: 5 }, 2700, hill), null, "climbed over in time");
  // On the page: the real land, raised 1,000 m under everything.
  const land = sim.ground(), real = land.ground; row("sSteer", "heading").fire("click"); fly(2); row("sRate", "8").fire("click"); assert.equal(sim.rate(), 8, shown()); fly(0.5); assert.doesNotMatch(shown(), /GROUND AHEAD \d/);
  land.ground = (lat, lon) => { const g = real.call(land, lat, lon); return g && { ...g, height: g.height + 1000 + get("altitude_msl") }; };
  fly(0.5); assert.match(shown(), /GROUND AHEAD [\d,]+ FT/); assert.equal(sim.rate(), 1); land.ground = real; fly(2); assert.ok(!sim.annunciations().some((k) => k.startsWith("high:")));
});

test("the whole of it, faster and slower, in one log that a plain core replays", { skip }, async () => {
  const log = parseLog(sim.log()), land = sim.ground(); assert.ok(log.sets.length > 10); sim.pause(true); land.home();
  const again = new Replay(sim.core, log); for (let i = 0; i < 40 && !again.verdict; i++) try { again.finish(); } catch (err) { land.tiles.clear(); assert.ok(await land.wanted(), String(err)); }
  assert.equal(again.verdict, "match");
});

test("the screen is kept on while something flies, and no longer", { skip }, async () => {
  const c = { now: 0 }, a = createAwake({ wakeLock }, () => c.now), n = locks.length, tick = () => page.idle(1);
  assert.ok(n >= 1 && locks[0].what === "screen", "the page asked"); assert.equal(locks.slice(0, n).some((l) => l.held), false, "and let go when it was paused");
  a.want(true); a.want(true); await tick(); assert.equal(locks.length, n + 1, "one lock"); assert.ok(a.held);
  await locks.at(-1).release(); assert.equal(a.held, false, "the browser takes it back when the page is hidden"); a.want(true); await tick(); assert.ok(a.held, "asked again in sight"); a.want(false); assert.equal(locks.at(-1).held, false);
  let asked = 0; const no = createAwake({ wakeLock: { request: async () => { asked++; throw new Error("NotAllowedError"); } } }, () => c.now); no.want(true); await tick(); no.want(true); await tick(); assert.equal(asked, 1, "a refusal is not asked again at every frame"); c.now = 31000; no.want(true); await tick(); assert.equal(asked, 2);
  createAwake({}).want(true); createAwake(undefined).want(true);
});
