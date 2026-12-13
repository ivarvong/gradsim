// The lateral controller gains chosen on the core: the start-on-final settle's pedal integrator
// (web/spawn-trim.js APPROACH.gains.slip) and the airborne auto-rudder (web/pilot.js ASSIST.kBall, kBallIntegral).
//
//   node scripts/fd/lateral-gains.mjs [slip,kBall,kBallIntegral ...]
//
// Each candidate is scored on its own criteria and on its robustness:
//
//   - The criteria the gains were first chosen on. They are the same as the node tests:
//       - the settle: 0.5 deg of heading and 1 deg of bank at its end (test/spawn-trim.test.mjs);
//       - the auto-rudder: the take-off from HPN 16 within 2 m of the centreline, with the ball inside 0.03 g in the
//         climb (test/pilot.test.mjs).
//   - Robustness: the closed loop's Dutch roll after a pedal pulse.
//       - For the auto-rudder: at Vref (65 KIAS, flaps 20, approach power), cruise (110 KIAS), Vy (74 KIAS, full
//         throttle) and a glide (65 KIAS, idle); light (one aboard, 10 gal a tank) and heavy (four aboard, full
//         tanks); with the gains as chosen and doubled.
//       - For the settle: its own configuration, light and heavy, with its gain as chosen and doubled.
//     The damping ratio comes from the logarithmic decrement of successive sideslip peaks after the pulse.
//     "aperiodic" means no second peak: no oscillation is left to measure.
//
// It uses the built web/sim.wasm (scripts/build.mjs or check.sh), so the margins it prints belong to that core.
import { readFileSync } from "node:fs";
const at = (p) => new URL(p, import.meta.url);
const { loadCore } = await import(at("../../web/sim-host.js"));
const { loadWorld, runwayEnd, finalApproach } = await import(at("../../web/world.js"));
const { establishFinal, flySettle, APPROACH } = await import(at("../../web/spawn-trim.js"));
const { ASSIST, createAssist, stepAssist, createYoke, stepYoke, groundLine, ballOf } = await import(at("../../web/pilot.js"));

const KT = 0.514444, FT = 0.3048, DEG = Math.PI / 180, DT = 1 / 60;
const bytes = async (path) => { const b = readFileSync(path); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); };
const json = async (path) => JSON.parse(readFileSync(path, "utf8"));
const world = await loadWorld(at("../../web/world/").pathname, bytes, json);
const core = await loadCore(readFileSync(at("../../web/sim.wasm")));
core.setTerrainTile(world.tileBytes);
const rw16 = runwayEnd(world.manifest, "HPN", "16");
const groundAt = (lat, lon) => world.tile.ground(lat, lon).height;
const TCH = (rw16.end.threshold_crossing_height_ft ?? 50) * FT, GPA = 3;
const finalAt = (metres) => (back, up, speed) => { const p = finalApproach(rw16.end, rw16.other, metres + back, TCH, GPA, speed, groundAt); return { ...p, spawn: { ...p.spawn, height: p.spawn.height + up } }; };
const pos = (list, name) => Math.max(0, (core.schema[list] ?? []).indexOf(name));
const lim = (v) => Math.max(-1, Math.min(1, v));
const scale = core.schema.control_scale;
const wireOf = (elevator, aileron, rudder, trim, throttle, flaps) =>
  [elevator, aileron, rudder, trim, throttle].map((v) => Math.round(lim(v) * scale)).concat([0, 0, flaps, scale, 0, pos("magneto_positions", "both"), pos("fuel_positions", "both"), 2992]);
const LOADS = { light: "load 170 0 0 0\nfuel 10 10", heavy: "load 340 340 60 0\nfuel 21 21" };
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
// The seconds after the pulse that are read: two to four Dutch roll cycles. Longer, the wing-leveller's slow heading
// and bank motion (periods of 6 to 10 s) takes over the peaks.
const WINDOW = 10;

/** The damping ratio and period (s) from the sideslip's peaks (rad, sampled every dt s), or "aperiodic". */
function damping(beta, dt) {
  // Less the straight line through the record (a slow spiral's drift is not the oscillation).
  const n = beta.length, mi = (n - 1) / 2, mb = beta.reduce((a, b) => a + b, 0) / n;
  const slope = beta.reduce((a, b, i) => a + (i - mi) * (b - mb), 0) / beta.reduce((a, _, i) => a + (i - mi) ** 2, 0);
  const x = beta.map((b, i) => b - mb - slope * (i - mi)), peaks = [];
  // The extreme of each half-cycle: each run of one sign between zero crossings.
  for (let i = 0; i < x.length; i++) {
    const last = peaks.at(-1);
    if (!last || Math.sign(x[i]) !== Math.sign(last.v)) peaks.push({ i, v: x[i] });
    else if (Math.abs(x[i]) > Math.abs(last.v)) { last.v = x[i]; last.i = i; }
  }
  // From the largest half-cycle on (the pulse's answer), while the swing is above a tenth of it.
  const top = peaks.reduce((b, p, k) => (Math.abs(p.v) > Math.abs(peaks[b].v) ? k : b), 0), big = [];
  for (let k = top; k < peaks.length && Math.abs(peaks[k].v) > 0.1 * Math.abs(peaks[top].v); k++) big.push(peaks[k]);
  if (big.length < 3) return { zeta: "aperiodic", period: null };
  // Half-period decrements between successive opposite peaks: x_{n+1}/x_n = -exp(-pi zeta / sqrt(1 - zeta^2)).
  const use = big.slice(0, 5), ratios = [];
  for (let k = 0; k + 1 < use.length; k++) ratios.push(Math.abs(use[k + 1].v / use[k].v));
  const r = ratios.reduce((a, b) => a * b, 1) ** (1 / ratios.length), d = -Math.log(r);
  return { zeta: d / Math.sqrt(Math.PI ** 2 + d * d), period: (2 * (use.at(-1).i - use[0].i) * dt) / (use.length - 1) };
}

/** The settle's end (test/spawn-trim.test.mjs's bounds): heading off and bank, degrees. */
function settleEnd() {
  const start = establishFinal(core, finalAt(6000), GPA);
  core.init(start.place);
  const heading = core.get("heading");
  flySettle(core, start.place, start.hold, APPROACH);
  return { off: wrap(core.get("heading") - heading) / DEG, bank: core.get("roll") / DEG, trials: start.trials };
}

/** The settle's loop after a pedal pulse at its own configuration: its controller as flySettle flies it. */
function settleRobust(load, factor) {
  core.setScenario(LOADS[load]);
  const start = establishFinal(core, finalAt(6000), GPA), k = { ...APPROACH.gains, slip: APPROACH.gains.slip * factor };
  core.init(start.place);
  const dt = APPROACH.every / core.schema.tick_hz, heading = core.get("heading"), beta = [];
  let t = start.hold.trim, rudder = 0, before = null, x = core.snapshot();
  for (let i = 0; i < 40 / dt; i++) {
    const pitchRate = before ? (x.pitch - before.pitch) / dt : 0, rollRate = before ? (x.roll - before.roll) / dt : 0;
    const elevator = lim(k.pitch * (start.hold.pitch - x.pitch) - k.pitchRate * pitchRate);
    t = lim(t + k.trim * elevator * dt);
    rudder = lim(rudder + k.slip * x.beta * dt);
    const off = wrap(heading - x.heading), bank = Math.max(-k.bank, Math.min(k.bank, k.heading * off));
    const pulse = i * dt >= 15 && i * dt < 15.5 ? 0.3 : 0;
    core.step(APPROACH.every, wireOf(elevator, k.roll * (bank - x.roll) - k.rollRate * rollRate, rudder + pulse, t, start.hold.throttle, APPROACH.flaps));
    before = x; x = core.snapshot();
    if (i * dt >= 15.5 && i * dt < 15.5 + WINDOW) beta.push(x.beta);
  }
  core.setScenario("");
  return damping(beta, dt);
}

/** The auto-rudder's take-off (test/pilot.test.mjs, the same pilot): centreline and ball. */
function takeOff() {
  const { end } = rw16;
  core.init({ lat: end.lat, lon: end.lon, heading: end.true_heading });
  const h0 = end.true_heading * DEG, n0 = core.get("north"), e0 = core.get("east");
  const line = { a: [0, 0], b: [1500 * Math.cos(h0), 1500 * Math.sin(h0)], width: 45 };
  const yoke = createYoke(), assist = createAssist(), VR = 55 * KT, qRef = 0.5 * 1.225 * VR * VR, ticks = core.schema.tick_hz / 60;
  const out = { deviation: 0, ball: 0 };
  let throttle = 0;
  for (let i = 0; i < 40 * 60; i++) {
    const onGround = core.get("contacts") > 0, pitch = core.get("pitch"), roll = core.get("roll"), heading = core.get("heading");
    throttle = Math.min(1, throttle + DT * 0.6);
    const keys = { pitch: core.get("indicated_airspeed") > VR ? (pitch < 7.5 * DEG ? 1 : pitch > 9.5 * DEG ? -1 : 0) : 0, roll: onGround ? 0 : roll > 1 * DEG ? -1 : roll < -1 * DEG ? 1 : 0 };
    stepYoke(yoke, keys, DT, core.get("impact_pressure"), qRef);
    const north = core.get("north") - n0, east = core.get("east") - e0;
    const s = { onGround, heading, yawRate: core.get("yaw_rate"), groundSpeed: core.get("ground_speed"), ball: ballOf(core.get("specific_force_y")) };
    const rudder = stepAssist(assist, s, onGround ? groundLine([line], [north, east], heading) : null, yoke.rudder, DT);
    const w = [yoke.pitch, yoke.roll, rudder, 0, throttle].map((v) => Math.round(v * scale)).concat([0, 0, 0, scale, 0, pos("magneto_positions", "both"), pos("fuel_positions", "both"), 2992]);
    core.step(ticks, w);
    if (core.get("status") !== 0) break;
    if (onGround) out.deviation = Math.max(out.deviation, Math.abs(east * Math.cos(h0) - north * Math.sin(h0)));
    else if (core.get("agl") > 3) out.ball = Math.max(out.ball, Math.abs(s.ball));
  }
  return out;
}

const CONDITIONS = {
  vref: { kias: 65, flaps: 2, throttle: 0.3 },
  cruise: { kias: 110, flaps: 0, throttle: 0.75 },
  vy: { kias: 74, flaps: 0, throttle: 1 },
  glide: { kias: 65, flaps: 0, throttle: 0 },
};

/**
 * The auto-rudder in the air with a pilot who holds the speed with the elevator and the wings level with the ailerons
 * (the settle's own roll loop, no heading hold). After a pedal pulse (the pilot's feet take the pedals, then let go),
 * the damping of the sideslip that follows. Gains x0 is the assist off, the rudder free of it: the airframe and the
 * wing-leveller alone.
 */
function assistRobust(cond, load) {
  const c = CONDITIONS[cond], { end } = rw16;
  core.setScenario(LOADS[load]);
  core.init({ lat: end.lat, lon: end.lon, heading: end.true_heading, spawn: { kind: "airborne", height: 900, speed: c.kias * KT } });
  const assist = createAssist(), ticks = core.schema.tick_hz / 60, beta = [];
  let trim = 0, before = core.get("pitch"), rollBefore = core.get("roll");
  const k = APPROACH.gains;
  for (let i = 0; i < 45 * 60; i++) {
    const tas = core.get("indicated_airspeed") / KT, q = (core.get("pitch") - before) / DT; before = core.get("pitch");
    const p = (core.get("roll") - rollBefore) / DT; rollBefore = core.get("roll");
    const aileron = k.roll * -core.get("roll") - k.rollRate * p;
    const elevator = lim(0.03 * (tas - c.kias) - 1.5 * q);
    trim = lim(trim + 0.5 * elevator * DT);
    const pilot = i / 60 >= 25 && i / 60 < 25.5 ? 0.3 : 0;
    const s = { onGround: false, heading: core.get("heading"), yawRate: core.get("yaw_rate"), groundSpeed: core.get("ground_speed"), ball: ballOf(core.get("specific_force_y")) };
    const rudder = stepAssist(assist, s, null, pilot, DT);
    core.step(ticks, wireOf(elevator, aileron, rudder, trim, c.throttle, c.flaps));
    if (core.get("status") !== 0) return "crashed";
    if (i / 60 >= 25.5 && i / 60 < 25.5 + WINDOW) beta.push(core.get("beta"));
  }
  core.setScenario("");
  return damping(beta, DT);
}

const fmt = (z) => (typeof z === "string" ? z : typeof z.zeta === "number" ? `${z.zeta.toFixed(3)} (period ${z.period.toFixed(1)} s)` : z.zeta);
const candidates = process.argv.slice(2).map((s) => s.split(",").map(Number));
if (!candidates.length) candidates.push([APPROACH.gains.slip, ASSIST.kBall, ASSIST.kBallIntegral]);
const chosen = { slip: APPROACH.gains.slip, kBall: ASSIST.kBall, kBallIntegral: ASSIST.kBallIntegral };
for (const [slip, kBall, kBallIntegral] of candidates) {
  APPROACH.gains.slip = slip; ASSIST.kBall = kBall; ASSIST.kBallIntegral = kBallIntegral;
  const settle = settleEnd(), to = takeOff();
  console.log(`GAINS slip ${slip}, kBall ${kBall}, kBallIntegral ${kBallIntegral}`);
  console.log(`  settle end: ${settle.off.toFixed(2)} deg off heading (bound 0.5), bank ${settle.bank.toFixed(2)} (bound 1); ${settle.trials} trial(s)`);
  console.log(`  take-off: ${to.deviation.toFixed(2)} m from the centreline (bound 2), ball ${to.ball.toFixed(3)} g (bound 0.03)`);
  for (const load of ["light", "heavy"]) for (const factor of [0, 1, 2]) console.log(`  settle loop, ${load}, gain x${factor}: damping ${fmt(settleRobust(load, factor))}`);
  for (const factor of [0, 1, 2]) {
    ASSIST.kBall = kBall * factor; ASSIST.kBallIntegral = kBallIntegral * factor;
    for (const cond of Object.keys(CONDITIONS)) for (const load of ["light", "heavy"]) console.log(`  auto-rudder, ${cond}, ${load}, gains x${factor}: damping ${fmt(assistRobust(cond, load))}`);
  }
  APPROACH.gains.slip = chosen.slip; ASSIST.kBall = chosen.kBall; ASSIST.kBallIntegral = chosen.kBallIntegral;
}
