// A scripted pilot for the air work mission (missions.js "airwork"): steep turns left and right, slow flight, a
// power-off and a power-on stall, flown by feedback laws on the snapshot, the way a student follows the checkride's
// guidance: it reads only which task is asked now and its phase (scorer.now()), never the scorer's tolerances. Its
// gains were CHOSEN by flying it on the core; they are not fitted to the score. Angles in radians, speeds in m/s.
import { quantise, Recorder } from "../../web/sim-host.js";
import { createScorer } from "../../web/checkride/scorer.js";

const KT = 1852 / 3600, FT = 0.3048, DEG = Math.PI / 180;
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));

/**
 * Fly `mission` (the air work) on `core`. `flaws` bends the pilot on purpose for the tests: { steepBank (deg, the bank
 * flown in the steep turns; 45), turnAltitude (ft/s the target sinks during the turns), slowKias (the slow-flight
 * target; 59), slowPower (throttle added in slow flight; 0), recoverStick (the stick held forward in a stall recovery; -0.35) and recoverHold (for at most this many
 * seconds; 3) }. Returns { text, scorer }.
 */
export function flyAirwork(core, mission, flaws = {}, { limit = 900, every = 2 } = {}) {
  core.setScenario(mission.scenario);
  core.init(mission.place);
  const rec = new Recorder(core, mission.place);
  const scorer = createScorer(mission);
  const pos = (list, name) => Math.max(0, (core.schema[list] ?? []).indexOf(name));
  const mags = pos("magneto_positions", "both"), fuel = pos("fuel_positions", "both");
  const s0 = core.snapshot();
  // The trim the spawn was solved with stays on the wheel; the stick works about it.
  let trim = s0.trim, throttle = s0.throttle, flaps = 0, iPitch = 0, iSpeed = 0;
  let task = -1, ref = null, stage = "", stageAt = 0, entryHdg = 0;
  const hz = core.schema.tick_hz, dt = every / hz;
  scorer.push(sampleOf(s0, core));
  const read = () => { const w = core.snapshot(); return w; };
  for (let tick = 0; tick < limit * hz; tick += every) {
    const s = read();
    // The scorer sees every tick (pushed below as they are flown); the pilot looks every `every`.
    const now = scorer.now(s);
    if (now.done) break;
    if (now.index !== task) { task = now.index; ref = { alt: s.altitude_msl, hdg: s.heading, ias: s.indicated_airspeed }; stage = "settle"; stageAt = tick; iSpeed = 0; }
    const t = (tick - stageAt) / hz, kias = s.indicated_airspeed / KT;
    let bankCmd = 0, hdgCmd = ref.hdg, altCmd = ref.alt, speedCmd = null, pitchCmd = null, thr = throttle, flapCmd = flaps, stickOverride = null;
    switch (now.kind) {
      case "steepTurn": {
        const dir = now.title.endsWith("right") ? 1 : -1, bank = (flaws.steepBank ?? 45) * DEG;
        if (stage === "settle") { speedCmd = 95; if (t > 4) { stage = "turn"; stageAt = tick; entryHdg = s.heading; ref.alt = s.altitude_msl; ref.turned = 0; ref.prev = s.heading; } }
        else {
          ref.turned += wrap(s.heading - ref.prev); ref.prev = s.heading;
          const left = 2 * Math.PI - Math.abs(ref.turned);
          bankCmd = left > 11 * DEG ? dir * bank : 0; hdgCmd = null;
          altCmd = ref.alt - (flaws.turnAltitude ?? 0) * FT * t;
          speedCmd = 95;
        }
        break;
      }
      case "slowFlight": {
        const spec = now.spec;
        altCmd = spec.altFt * FT; hdgCmd = spec.hdgDeg * DEG;
        // Behind the power curve: pitch for the airspeed, power for the altitude (once slowed down).
        const want = flaws.slowKias ?? 60;
        if (kias > want + 8) { speedCmd = want; }
        else {
          altCmd = null;
          ref.sp ??= s.pitch;
          ref.sp = clamp(ref.sp + 0.1 * DEG * (kias - want) * dt, -2 * DEG, 14 * DEG);
          pitchCmd = clamp(ref.sp + 0.5 * DEG * (kias - want), -2 * DEG, 14 * DEG);
          iSpeed = clamp(iSpeed + 0.0004 * (spec.altFt * FT - s.altitude_msl) * dt, -0.3, 0.3);
          thr = clamp(0.5 + 0.004 * (spec.altFt * FT - s.altitude_msl) - 0.05 * s.vertical_speed + iSpeed + (flaws.slowPower ?? 0), 0.1, 1);
        }
        break;
      }
      case "powerOffStall": case "powerOnStall": {
        const on = now.kind === "powerOnStall", spec = now.spec;
        hdgCmd = spec.hdgDeg * DEG;
        if (stage === "settle") {
          flapCmd = on ? 0 : 1; altCmd = spec.altFt * FT; speedCmd = on ? 62 : 65;
          if (t > 12) { stage = "pitch"; stageAt = tick; ref.pitch0 = s.pitch; }
        } else if (stage === "pitch") {
          flapCmd = on ? 0 : 1; thr = on ? 1 : 0; pitchCmd = ref.pitch0 + (on ? 2.0 : 1.2) * DEG * t + (on ? 6 * DEG : 0);
          pitchCmd = Math.min(pitchCmd, (on ? 22 : 16) * DEG);
          if (now.phase === "recover") { stage = "recover"; stageAt = tick; }
        } else if (stage === "recover") {
          thr = 1; flapCmd = on ? 0 : 1;
          if (s.buffet > 0.02 && t < (flaws.recoverHold ?? 3)) stickOverride = flaws.recoverStick ?? -0.35;
          else { pitchCmd = 4 * DEG; }
          if (now.phase !== "recover" && t > 1) { stage = "climb"; stageAt = tick; }
        } else { thr = 1; flapCmd = 0; pitchCmd = 5 * DEG; }
        break;
      }
      default: break;
    }
    // ---- Laws ----
    if (speedCmd !== null) {
      // Power for airspeed, slowly.
      iSpeed = clamp(iSpeed + 0.02 * (speedCmd - kias) * dt, -0.5, 0.5);
      thr = clamp(0.55 + 0.03 * (speedCmd - kias) + iSpeed, 0.05, 1);
    }
    if (pitchCmd === null && altCmd !== null) {
      const turnLift = bankCmd ? (1 / Math.cos(Math.abs(s.roll)) - 1) * 3 * DEG : 0;
      pitchCmd = clamp(1.5 * DEG + 0.0012 * (altCmd - s.altitude_msl) * 3 - 0.012 * s.vertical_speed * 3 + turnLift, -8 * DEG, 14 * DEG);
    }
    if (hdgCmd !== null) bankCmd = clamp(1.2 * wrap(hdgCmd - s.heading), -20 * DEG, 20 * DEG);
    let pitch;
    if (stickOverride !== null) { pitch = stickOverride; iPitch = 0; }
    else {
      const e = pitchCmd - s.pitch;
      iPitch = clamp(iPitch + 1.2 * e * dt, -0.4, 0.4);
      pitch = clamp(3.5 * e - 0.6 * s.pitch_rate + iPitch, -0.8, 1);
    }
    const roll = clamp(2.2 * (bankCmd - s.roll) - 0.5 * s.roll_rate, -0.8, 0.8);
    const yaw = clamp(3 * s.beta - 0.5 * s.yaw_rate, -1, 1);
    throttle = thr; flaps = flapCmd;
    const controls = quantise(core, [pitch, roll, yaw, trim, throttle, 0, 0, flaps, 1, 0, mags, fuel, 2992]);
    rec.note(s.tick, controls);
    for (let k = 0; k < every; k++) {
      core.step(1, controls);
      const w = read();
      scorer.push(sampleOf(w, core));
      if (w.status !== 0) break;
    }
    if (core.get("status") !== 0) break;
  }
  rec.seal(core.get("tick"), core.fingerprint());
  return { text: rec.text(), scorer };
}

function sampleOf(w, core) {
  // The scorer's sample from a snapshot object (as flight.js sampler, from an object already read).
  const wheels = core.schema.c172_wheels ?? [];
  return { ...w, first: w.touchdown === 1 ? (wheels[w.touchdown_wheel] ?? "") : "" };
}
