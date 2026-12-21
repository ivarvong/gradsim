// A position link above the pattern is a cruise, and it starts in trim. The documented eclipse link (docs/deeplinks.md:
// a C172 over Cleveland at 3000 m) used to open with the final approach's nose-up trim at 120 kt: hands off it reached
// +35 degrees of pitch and 37 kt within fourteen seconds. The page now solves the start with the core (spawn-trim.js).
import { KINDS } from "../web/gfx/jobkinds.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadCore, Recorder, Replay, parseLog } from "../web/sim-host.js";
import { loadWorld, runwayEnd, finalApproach, localFrame, bearingAndDistance } from "../web/world.js";
import { trimCruise, handsOff, establishFinal, flySettle, APPROACH } from "../web/spawn-trim.js";

const at = (p) => new URL(p, import.meta.url);
const bytes = async (path) => { const b = readFileSync(path); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); };
const json = async (path) => JSON.parse(readFileSync(path, "utf8"));
const KT = 0.514444, FT = 0.3048, DEG = Math.PI / 180;
const regions = await json(at("../web/world/regions.json"));
const bkl = regions.regions.find((r) => r.id === "bkl");
const world = await loadWorld(at("../web/world/bkl/").pathname, bytes, json);
const core = await loadCore(readFileSync(at("../web/sim.wasm")));
core.setTerrainTile(world.tileBytes);
const { end } = runwayEnd(world.manifest, bkl.start.airport, bkl.start.runway);

/** Thirty seconds hands off: the altitude band (ft from the start), the pitch range (degrees) and the slowest airspeed (KIAS). */
function thirtySeconds(place, trim, throttle) {
  core.init(place);
  const h0 = core.get("altitude_msl"), wire = handsOff(core, trim, throttle), out = { low: 0, high: 0, pitchLow: 0, pitchHigh: 0, slowest: Infinity };
  for (let i = 0; i < 30 * 4; i++) {
    core.step(core.schema.tick_hz / 4, wire);
    const d = (core.get("altitude_msl") - h0) / FT, p = core.get("pitch") / DEG;
    out.low = Math.min(out.low, d); out.high = Math.max(out.high, d); out.pitchLow = Math.min(out.pitchLow, p); out.pitchHigh = Math.max(out.pitchHigh, p);
    out.slowest = Math.min(out.slowest, core.get("indicated_airspeed") / KT);
  }
  assert.equal(core.get("status"), 0);
  return out;
}

// The documented link: ?mode=flight&place=bkl&lat=41.4993&lon=-81.6944&h=3000, and the same point at other heights.
const cruiseAt = (hEllipsoid) => {
  const g = world.tile.ground(41.4993, -81.6944).height;
  return { lat: 41.4993, lon: -81.6944, heading: end.true_heading, spawn: { kind: "airborne", height: hEllipsoid - g, speed: 120 * KT } };
};

test("the old cruise spawn was out of trim: the final's trim at 120 kt pitches up and stalls", () => {
  const was = thirtySeconds(cruiseAt(3000), 0.10, 0.70);
  console.log(`before: altitude ${was.low.toFixed(0)}..${was.high.toFixed(0)} ft, pitch ${was.pitchLow.toFixed(1)}..${was.pitchHigh.toFixed(1)} deg, slowest ${was.slowest.toFixed(0)} KIAS`);
  assert.ok(was.pitchHigh > 30 && was.slowest < 40 && was.high > 400, "the defect as it was found in the browser");
});

test("a hands-off cruise spawn holds its altitude within 100 ft, and its pitch within 5 degrees, for 30 s", () => {
  for (const h of [800, 1500, 3000, 3600]) {
    const place = cruiseAt(h), t0 = performance.now();
    const solved = trimCruise(core, place), ms = performance.now() - t0;
    assert.deepEqual(trimCruise(core, place), solved, "the solve is deterministic");
    const now = thirtySeconds({ ...place, spawn: { ...place.spawn, speed: solved.speed } }, solved.trim, solved.throttle);
    console.log(`h ${h} m: ${(solved.speed / KT).toFixed(0)} KTAS, trim ${solved.trim}, throttle ${solved.throttle} (${ms.toFixed(0)} ms): altitude ${now.low.toFixed(0)}..${now.high.toFixed(0)} ft, pitch ${now.pitchLow.toFixed(1)}..${now.pitchHigh.toFixed(1)} deg, slowest ${now.slowest.toFixed(0)} KIAS`);
    assert.ok(now.low > -100 && now.high < 100, `altitude band ${now.low.toFixed(0)}..${now.high.toFixed(0)} ft at ${h} m`);
    assert.ok(now.pitchLow > -5 && now.pitchHigh < 5, `pitch ${now.pitchLow.toFixed(1)}..${now.pitchHigh.toFixed(1)} at ${h} m`);
    assert.ok(now.slowest > 70, `slowest ${now.slowest.toFixed(0)} KIAS at ${h} m`);
    assert.ok(solved.speed <= 120 * KT && solved.speed >= 90 * KT);
  }
});

// ---- "Put me on final" starts established (spawn-trim.js establishFinal) ----
// Runway 16 at HPN, the page's default start: a 3 degree glide path. The core starts an airborne aircraft level at zero
// angle of attack with the flaps up, so the start is flown there in the flight's first twelve seconds.
const home = await loadWorld(at("../web/world/").pathname, bytes, json);
const hpn = await loadCore(readFileSync(at("../web/sim.wasm")));
hpn.setTerrainTile(home.tileBytes);
const rw16 = runwayEnd(home.manifest, "HPN", "16");
const groundAt = (lat, lon) => home.tile.ground(lat, lon).height;
const TCH = (rw16.end.threshold_crossing_height_ft ?? 50) * FT, GPA = rw16.end.glide_path_angle?.degrees ?? 3;
const finalAt = (metres) => (back, up, speed) => { const p = finalApproach(rw16.end, rw16.other, metres + back, TCH, GPA, speed, groundAt); return { ...p, spawn: { ...p.spawn, height: p.spawn.height + up } }; };
/** Where the aircraft is against the glide path: metres before the threshold, and metres above the path there. */
function onPath(c) {
  const thr = rw16.end.displaced_threshold ?? rw16.end, x = c.snapshot();
  const [n, e] = localFrame(thr.lat, thr.lon, 0).toNed(x.lat / DEG, x.lon / DEG, 0), out = Math.hypot(n, e);
  const b = bearingAndDistance(rw16.end.lat, rw16.end.lon, rw16.other.lat, rw16.other.lon).bearing * DEG;
  return { out, above: x.altitude - (groundAt(thr.lat, thr.lon) + TCH + out * Math.tan(GPA * DEG)), across: e * Math.cos(b) - n * Math.sin(b) };
}
const pathAngle = (c) => Math.asin(c.get("vertical_speed") / c.get("true_airspeed")) / DEG;

test("the startup worker solves the same approach as the live core", async () => {
  const path = { end: rw16.end, other: rw16.other, metres: 1852, tch: TCH, angle: GPA };
  const wasm = await bytes(at("../web/sim.wasm"));
  const prepared = await KINDS.approach({ wasm, tileBytes: home.tileBytes, scenario: "", path });
  assert.deepEqual(structuredClone(prepared), establishFinal(hpn, finalAt(path.metres), GPA));
});

test("a start on final is established: on the glide path at 65 KIAS with flaps 20, trimmed, and it stays there hands off for a minute", () => {
  assert.equal(GPA, 3, "runway 16's published glide path");
  const t0 = performance.now(), start = establishFinal(hpn, finalAt(6000), GPA), ms = performance.now() - t0;
  const again = establishFinal(hpn, finalAt(6000), GPA);
  assert.deepEqual([again.place, again.hold, again.trim, again.throttle], [start.place, start.hold, start.trim, start.throttle], "the solve is deterministic and has no memory");
  assert.ok(start.trials <= 2, `solved in ${start.trials} trials from the measured guess`);
  assert.equal(start.flaps, 2, "flaps 20: the lever's third detent");
  // The flight: its first twelve seconds are the settle, recorded like any others.
  const recorder = new Recorder(hpn, start.place);
  const end = flySettle(hpn, start.place, start.hold, APPROACH, (tick, wire) => recorder.note(tick, wire));
  assert.equal(hpn.get("tick"), start.ticks);
  assert.equal(start.ticks, APPROACH.settle * hpn.schema.tick_hz);
  assert.ok(recorder.rows.length <= start.ticks / APPROACH.every, `${recorder.rows.length} rows of log`);
  const at0 = onPath(hpn), kias0 = hpn.get("indicated_airspeed") / KT, pitch0 = hpn.get("pitch") / DEG;
  console.log(`established in ${start.trials} trial(s), ${ms.toFixed(0)} ms: spawned ${(start.place.spawn.speed / KT).toFixed(1)} kt ${end.covered.toFixed(0)} m further out; after ${APPROACH.settle} s: ${at0.out.toFixed(1)} m out, ${(at0.above / FT).toFixed(1)} ft from the glide path, ${kias0.toFixed(1)} KIAS, path ${pathAngle(hpn).toFixed(2)} deg, pitch ${pitch0.toFixed(2)} deg, alpha ${(hpn.get("alpha") / DEG).toFixed(2)} deg, ${(hpn.get("vertical_speed") / FT * 60).toFixed(0)} ft/min, ${hpn.get("engine_rpm").toFixed(0)} rpm, flaps ${hpn.get("flap_left").toFixed(0)}; holds trim ${start.trim}, throttle ${start.throttle}`);
  near(at0.out, 6000, 3, "at the point asked for");
  assert.ok(Math.abs(at0.above) < 3 * FT, `within three feet of the glide path (${(at0.above / FT).toFixed(1)} ft)`);
  near(kias0, APPROACH.kias, 0.5, "at the approach speed");
  near(pathAngle(hpn), -GPA, 0.2, "descending on the glide path");
  near(hpn.get("flap_left"), 20, 0.01, "flaps 20, fully run");
  const turned = ((hpn.get("heading") / DEG - start.place.heading + 540) % 360) - 180;
  assert.ok(Math.abs(hpn.get("roll")) < 1 * DEG && Math.abs(turned) < 0.5, `wings level, on the runway's heading (bank ${(hpn.get("roll") / DEG).toFixed(2)}, ${turned.toFixed(2)} deg off)`);
  assert.ok(Math.abs(at0.across) < 5, `on the extended centreline (${at0.across.toFixed(1)} m off it)`);
  // Hands off: the yoke centred, the trim, the throttle and the flaps as the start leaves them. The feet stay where the
  // settle left the pedals (the ball centred): the page's auto-rudder does that for a pilot with no pedals, and with
  // no rudder at all the propeller's effects roll this aircraft off into a turn, as they do from any start.
  const wire = handsOff(hpn, start.trim, start.throttle);
  wire[2] = Math.round(end.rudder * hpn.schema.control_scale); wire[7] = start.flaps;
  const seen = { path: [Infinity, -Infinity], kias: [Infinity, -Infinity], pitch: [Infinity, -Infinity], above: [Infinity, -Infinity] };
  const note = (k, v) => { seen[k][0] = Math.min(seen[k][0], v); seen[k][1] = Math.max(seen[k][1], v); };
  for (let i = 0; i < 60 * 4; i++) {
    recorder.note(hpn.get("tick"), wire);
    hpn.step(hpn.schema.tick_hz / 4, wire);
    note("path", pathAngle(hpn)); note("kias", hpn.get("indicated_airspeed") / KT); note("pitch", hpn.get("pitch") / DEG); note("above", onPath(hpn).above / FT);
  }
  console.log(`60 s hands off: path ${seen.path.map((v) => v.toFixed(2)).join("..")} deg, ${seen.kias.map((v) => v.toFixed(1)).join("..")} KIAS, pitch ${seen.pitch.map((v) => v.toFixed(2)).join("..")} deg, ${seen.above.map((v) => v.toFixed(0)).join("..")} ft from the glide path, bank ${(hpn.get("roll") / DEG).toFixed(1)} deg at the end`);
  assert.equal(hpn.get("status"), 0);
  assert.ok(hpn.get("contacts") === 0 && hpn.get("agl") > 100, "still on the approach");
  assert.ok(seen.path[0] > -GPA - 0.5 && seen.path[1] < -GPA + 0.5, `the flight path stays within half a degree of the glide path (${seen.path.join("..")})`);
  assert.ok(seen.kias[0] > APPROACH.kias - 3 && seen.kias[1] < APPROACH.kias + 3, `the speed within 3 kt (${seen.kias.join("..")})`);
  assert.ok(seen.pitch[1] - seen.pitch[0] < 2 && Math.abs(seen.pitch[0] - pitch0) < 2 && Math.abs(seen.pitch[1] - pitch0) < 2, `no pitch excursion over 2 degrees (${seen.pitch.join("..")})`);
  // The whole flight, settle and all, is an ordinary log: it replays to the same fingerprint.
  recorder.seal(hpn.get("tick"), hpn.fingerprint());
  assert.equal(new Replay(hpn, parseLog(recorder.text())).finish(), "match");
});

test("a mile out, as the page starts it, and a start from close in", () => {
  for (const metres of [1852, 400]) {
    const start = establishFinal(hpn, finalAt(metres), GPA);
    flySettle(hpn, start.place, start.hold);
    const p = onPath(hpn);
    near(p.out, metres, 3, `${metres} m out`);
    assert.ok(Math.abs(p.above) < 3 * FT, `${metres} m: ${(p.above / FT).toFixed(1)} ft from the glide path`);
    near(hpn.get("indicated_airspeed") / KT, APPROACH.kias, 0.6, `${metres} m`);
    near(pathAngle(hpn), -GPA, 0.25, `${metres} m`);
    assert.equal(hpn.get("contacts"), 0);
  }
});

function near(a, b, tol, what) { assert.ok(Math.abs(a - b) <= tol, `${what}: ${a} is not within ${tol} of ${b}`); }
