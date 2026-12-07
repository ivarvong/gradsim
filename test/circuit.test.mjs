// Can it be flown from a keyboard? A pilot that only presses keys (test/keypilot.mjs) takes off from HPN 16, flies a
// left circuit and lands, on the real core, through the same yoke and auto-rudder the page puts between the keys and
// the aircraft (web/pilot.js). Run with VERBOSE=1 for the flight's timeline.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadCore, quantise } from "../web/sim-host.js";
import { loadWorld, runwayEnd } from "../web/world.js";
import { createYoke, stepYoke, createAssist, stepAssist, groundLine, ballOf } from "../web/pilot.js";
import { createKeyPilot } from "./keypilot.mjs";

const at = (p) => new URL(p, import.meta.url);
const bytes = async (path) => { const b = readFileSync(path); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); };
const json = async (path) => JSON.parse(readFileSync(path, "utf8"));
const KT = 0.514444, FT = 0.3048, DEG = Math.PI / 180, DT = 1 / 60;
const world = await loadWorld(at("../web/world/").pathname, bytes, json);
const core = await loadCore(readFileSync(at("../web/sim.wasm")));
core.setTerrainTile(world.tileBytes);
const { end, runway } = runwayEnd(world.manifest, "HPN", "16");
const pos = (list, name) => Math.max(0, (core.schema[list] ?? []).indexOf(name));
const AIM = 414;   // runway 16's PAPI stands 414 m from the threshold (aids.js papiUnits; lab notebook papi-where.mjs)

/** Fly from brake release to a stop with keys only. Returns the flight's measures. */
export function flyCircuit({ assistOn, limit = 600, verbose = +(process.env.VERBOSE ?? 0) }) {
  core.init({ lat: end.lat, lon: end.lon, heading: end.true_heading });
  const h0 = end.true_heading * DEG, n0 = core.get("north"), e0 = core.get("east"), z0 = core.get("altitude_msl"), gear = core.get("agl");
  const length = runway.length_ft * FT, line = { a: [0, 0], b: [length * Math.cos(h0), length * Math.sin(h0)], width: runway.width_ft * FT };
  const pilot = createKeyPilot({ heading: h0, length, aim: AIM, side: -1, rudder: !assistOn, start: "runway", gear, eye: -1.2 });
  const yoke = createYoke(), assist = createAssist(), VR = 55 * KT, qRef = 0.5 * 1.225 * VR * VR, ticks = core.schema.tick_hz / 60;
  const m = { rollDeviation: 0, rolloutDeviation: 0, pitchMax: -9, pitchMin: 9, bankMax: 0, ballMax: 0, heightMax: 0, touchdown: null, phases: [], status: 0, time: 0, stopped: false, finalSpeed: [] };
  let throttle = 0, trim = 0, flaps = 0, flapKey = false, phase = "";
  for (let i = 0; i < limit * 60; i++) {
    const g = (n) => core.get(n);
    const north = g("north") - n0, east = g("east") - e0, along = north * Math.cos(h0) + east * Math.sin(h0), cross = east * Math.cos(h0) - north * Math.sin(h0);
    const onGround = g("contacts") > 0, heading = g("heading");
    const s = { dt: DT, onGround, ias: g("indicated_airspeed"), gs: g("ground_speed"), vs: g("vertical_speed"), pitch: g("pitch"), roll: g("roll"), heading,
      pitchRate: g("pitch_rate"), rollRate: g("roll_rate"), yawRate: g("yaw_rate"), ball: ballOf(g("specific_force_y")), agl: g("agl"), height: g("altitude_msl") - z0,
      along, cross, yoke, throttle, flaps, trim };
    const out = pilot.step(s), keys = out.keys, has = (c) => keys.has(c);
    // The page's part: keys to control positions.
    stepYoke(yoke, { pitch: has("ArrowDown") - has("ArrowUp"), roll: has("ArrowRight") - has("ArrowLeft"), rudder: has("KeyD") - has("KeyA") }, DT, g("impact_pressure"), qRef);
    throttle = Math.min(1, Math.max(0, throttle + DT * 0.6 * (has("KeyW") - has("KeyS"))));
    trim = Math.min(1, Math.max(-1, trim + DT * 0.12 * (has("BracketRight") - has("BracketLeft"))));
    if (has("KeyG") && !flapKey) flaps = Math.min(3, flaps + 1);
    flapKey = has("KeyG");
    const state = { onGround, heading, yawRate: s.yawRate, groundSpeed: s.gs, ball: s.ball };
    const rudder = assistOn ? stepAssist(assist, state, onGround ? groundLine([line], [north, east], heading) : null, yoke.rudder, DT) : yoke.rudder;
    const brake = has("KeyB") ? 1 : 0;
    core.step(ticks, quantise(core, [yoke.pitch, yoke.roll, rudder, trim, throttle, brake, brake, flaps, 1, 0, pos("magneto_positions", "both"), pos("fuel_positions", "both"), 2992]));
    m.status = g("status"); m.time = i * DT;
    if (out.phase !== phase) { phase = out.phase; m.phases.push([phase, Math.round(m.time)]); }
    if (phase === "roll" || phase === "rotate") { if (onGround) m.rollDeviation = Math.max(m.rollDeviation, Math.abs(cross)); }
    else if (phase === "rollout") m.rolloutDeviation = Math.max(m.rolloutDeviation, Math.abs(cross));
    else if (phase !== "stopped") {
      m.pitchMax = Math.max(m.pitchMax, s.pitch / DEG); m.pitchMin = Math.min(m.pitchMin, s.pitch / DEG); m.bankMax = Math.max(m.bankMax, Math.abs(s.roll) / DEG);
      if (s.agl > 5) m.ballMax = Math.max(m.ballMax, Math.abs(s.ball));
      m.heightMax = Math.max(m.heightMax, s.height / FT);
      if (phase === "final" && s.along > -1852) { m.finalSpeed[0] = Math.min(m.finalSpeed[0] ?? 999, Math.round(s.ias / KT)); m.finalSpeed[1] = Math.max(m.finalSpeed[1] ?? 0, Math.round(s.ias / KT)); }
    }
    // The stabilised approach, half a mile out: the numbers a pilot or a physicist would check it by.
    if (phase === "final" && !m.approach && along > -926) m.approach = { kias: +(s.ias / KT).toFixed(1), pitchDeg: +(s.pitch / DEG).toFixed(2), alphaDeg: +(g("alpha") / DEG).toFixed(2),
      fpaDeg: +(Math.atan2(s.vs, s.gs) / DEG).toFixed(2), vsFpm: Math.round(s.vs / FT * 60), flapDeg: +g("flap_left").toFixed(1), flapDetent: flaps, throttle: +throttle.toFixed(2), rpm: Math.round(g("engine_rpm")),
      massKg: +g("mass").toFixed(1), trim: +trim.toFixed(3), heightFt: Math.round(s.height / FT), cgStation: +g("cg_station").toFixed(3) };
    if (phase === "final" && along > -1852 && along < 0) { const a = pilot.state.angle / DEG; m.pathAngle = [Math.min(m.pathAngle?.[0] ?? 9, +a.toFixed(2)), Math.max(m.pathAngle?.[1] ?? 0, +a.toFixed(2))]; }
    if (out.touchdown && !m.touchdown) m.touchdown = { along: Math.round(out.touchdown.along), cross: +out.touchdown.cross.toFixed(1), sinkFpm: Math.round(out.touchdown.sink / FT * 60), kias: Math.round(out.touchdown.ias / KT), pitch: +(out.touchdown.pitch / DEG).toFixed(1) };
    if (verbose && i % (verbose * 60) === 0) console.log(`${String(Math.round(m.time)).padStart(4)} ${phase.padEnd(9)} ias ${(s.ias / KT).toFixed(0).padStart(3)} h ${(s.height / FT).toFixed(0).padStart(5)} vs ${(s.vs / FT * 60).toFixed(0).padStart(5)} pitch ${(s.pitch / DEG).toFixed(1).padStart(5)} bank ${(s.roll / DEG).toFixed(0).padStart(4)} hdg ${((heading / DEG + 360) % 360).toFixed(0).padStart(3)} along ${along.toFixed(0).padStart(6)} cross ${cross.toFixed(0).padStart(6)} thr ${throttle.toFixed(2)} trim ${trim.toFixed(2)} flaps ${flaps} yoke ${yoke.pitch.toFixed(2)} ${yoke.roll.toFixed(2)} rud ${rudder.toFixed(2)}`);
    if (m.status !== 0) break;
    if (phase === "stopped") { m.stopped = true; break; }
  }
  return m;
}

for (const assistOn of [true, false]) {
  test(`keys only, auto-rudder ${assistOn ? "on" : "off"}: take-off, left circuit and landing on runway 16`, () => {
    const m = flyCircuit({ assistOn });
    console.log(JSON.stringify(m));
    assert.equal(m.status, 0, "the flight ends with the aircraft whole");
    assert.ok(m.stopped && m.touchdown, "it lands and stops");
    assert.ok(m.rollDeviation < (assistOn ? 2 : 8), `take-off roll within ${m.rollDeviation.toFixed(1)} m of the centreline`);
    assert.ok(m.touchdown.along > 0 && m.touchdown.along < 900 && Math.abs(m.touchdown.cross) < 10, "touchdown on the runway, in its first 900 m, within 10 m of the centreline");
    assert.ok(m.touchdown.sinkFpm < 400, `touchdown at ${m.touchdown.sinkFpm} ft/min`);
    assert.ok(m.rolloutDeviation < 15, "the rollout stays on the pavement");
    assert.ok(m.pitchMax < 16 && m.pitchMin > -10 && m.bankMax < 35, "no wild attitudes");
    assert.ok(m.heightMax > 900 && m.heightMax < 1200, "a circuit at about 1000 ft");
    assert.ok(m.pathAngle[0] > 2.7 && m.pathAngle[1] < 3.3, `the last mile is flown between ${m.pathAngle[0]} and ${m.pathAngle[1]} degrees to the PAPI: two white, two red`);
    assert.ok(m.finalSpeed[0] >= 60 && m.finalSpeed[1] <= 70, `the last mile is flown between ${m.finalSpeed[0]} and ${m.finalSpeed[1]} kt`);
  });
}
