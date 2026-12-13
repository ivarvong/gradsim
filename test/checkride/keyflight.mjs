// The repository's scripted keyboard pilot (test/keypilot.mjs) flying its circuit at HPN 16, as test/circuit.test.mjs
// flies it, with the flight recorded as a log: the input the checkride scorer is tested on. The loop is circuit.test.mjs
// flyCircuit's, unchanged in what it presses and how keys become controls; only the Recorder is added. (It is copied, not
// imported: importing a test file runs its tests.)
import { quantise, Recorder } from "../../web/sim-host.js";
import { runwayEnd, localFrame } from "../../web/world.js";
import { createYoke, stepYoke, createAssist, stepAssist, groundLine, ballOf } from "../../web/pilot.js";
import { createKeyPilot, papiAngle } from "../keypilot.mjs";
import { parseRunway, papiUnits, PAPI_UNIT } from "../../web/aids.js";

const KT = 0.514444, FT = 0.3048, DEG = Math.PI / 180, DT = 1 / 60;

/** Fly the keyboard pilot's circuit on `core` over `world`; returns { text (the log), phases, stopped, status }. */
export function flyKeyCircuit(core, world, { assistOn = true, limit = 600, flareAt = 6 } = {}) {
  const { end, runway } = runwayEnd(world.manifest, "HPN", "16");
  const pos = (list, name) => Math.max(0, (core.schema[list] ?? []).indexOf(name));
  const PAPI = (() => {
    const rw = parseRunway(runway), k = runway.ends.indexOf(end), [A, B] = runway.ends;
    const f = localFrame(A.lat, A.lon, 0), b = f.toNed(B.lat, B.lon, 0), len = Math.hypot(b[0], b[1]), un = b[0] / len, ue = b[1] / len, sc = len / rw.length;
    return papiUnits(rw, k).map((u) => {
      const [lat, lon] = f.toGeodetic(un * u.s * sc - ue * u.c, ue * u.s * sc + un * u.c);
      return { lat, lon, msl: world.tile.ground(lat, lon).height + PAPI_UNIT.lens, aim: u.aim };
    });
  })();
  const place = { lat: end.lat, lon: end.lon, heading: end.true_heading };
  core.setScenario("");
  core.init(place);
  const rec = new Recorder(core, place);
  const h0 = end.true_heading * DEG, n0 = core.get("north"), e0 = core.get("east"), z0 = core.get("altitude_msl"), gear = core.get("agl");
  const length = runway.length_ft * FT, line = { a: [0, 0], b: [length * Math.cos(h0), length * Math.sin(h0)], width: runway.width_ft * FT };
  const pilot = createKeyPilot({ heading: h0, length, aim: 414, side: -1, rudder: !assistOn, start: "runway", gear, eye: -1.2, flareAt });
  const yoke = createYoke(), assist = createAssist(), VR = 55 * KT, qRef = 0.5 * 1.225 * VR * VR, ticks = core.schema.tick_hz / 60;
  let throttle = 0, trim = 0, flaps = 0, flapKey = false, phase = "", stopped = false;
  const phases = [];
  for (let i = 0; i < limit * 60; i++) {
    const g = (n) => core.get(n);
    const north = g("north") - n0, east = g("east") - e0, along = north * Math.cos(h0) + east * Math.sin(h0), cross = east * Math.cos(h0) - north * Math.sin(h0);
    const onGround = g("contacts") > 0, heading = g("heading");
    const s = { dt: DT, onGround, ias: g("indicated_airspeed"), gs: g("ground_speed"), vs: g("vertical_speed"), pitch: g("pitch"), roll: g("roll"), heading,
      pitchRate: g("pitch_rate"), rollRate: g("roll_rate"), yawRate: g("yaw_rate"), ball: ballOf(g("specific_force_y")), agl: g("agl"), height: g("altitude_msl") - z0,
      along, cross, yoke, throttle, flaps, trim,
      papi: papiAngle(PAPI, { lat: g("lat") / DEG, lon: g("lon") / DEG, msl: g("altitude") + 0.29 }) };
    const out = pilot.step(s), keys = out.keys, has = (c) => keys.has(c);
    stepYoke(yoke, { pitch: has("ArrowDown") - has("ArrowUp"), roll: has("ArrowRight") - has("ArrowLeft"), rudder: has("KeyD") - has("KeyA") }, DT, g("impact_pressure"), qRef);
    throttle = Math.min(1, Math.max(0, throttle + DT * 0.6 * (has("KeyW") - has("KeyS"))));
    trim = Math.min(1, Math.max(-1, trim + DT * 0.12 * (has("BracketRight") - has("BracketLeft"))));
    if (has("KeyG") && !flapKey) flaps = Math.min(3, flaps + 1);
    flapKey = has("KeyG");
    const state = { onGround, heading, yawRate: s.yawRate, groundSpeed: s.gs, ball: s.ball };
    const rudder = assistOn ? stepAssist(assist, state, onGround ? groundLine([line], [north, east], heading) : null, yoke.rudder, DT) : yoke.rudder;
    const brake = has("KeyB") ? 1 : 0;
    const controls = quantise(core, [yoke.pitch, yoke.roll, rudder, trim, throttle, brake, brake, flaps, 1, 0, pos("magneto_positions", "both"), pos("fuel_positions", "both"), 2992]);
    rec.note(core.get("tick"), controls);
    core.step(ticks, controls);
    if (out.phase !== phase) { phase = out.phase; phases.push([phase, Math.round(i * DT)]); }
    if (g("status") !== 0) break;
    if (phase === "stopped") { stopped = true; break; }
  }
  rec.seal(core.get("tick"), core.fingerprint());
  return { text: rec.text(), phases, stopped, status: core.get("status") };
}
