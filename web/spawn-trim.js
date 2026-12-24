// A cruise spawn that is in trim. The core starts an airborne C172 wings level at zero angle of attack with whatever
// the host holds; the page used to hold a trim calibrated for the 70 kt final (0.10 nose up) at 120 kt, and the
// aircraft pitched to 35 degrees and stalled within ten seconds of a position link opening. This solves the start
// with the core itself, hands off, before the flight begins: the trim that holds the spawn's indicated airspeed, and,
// where full throttle cannot hold that speed level (9,800 ft), the speed it can. No DOM; the page and the tests share it.

const KT = 0.514444;

/** The Cessna's wire controls hands off: stick centred, `trim` and `throttle` held, full rich, both magnetos, both tanks. */
export function handsOff(core, trim, throttle) {
  const s = core.schema, scale = s.control_scale, at = (list, name) => Math.max(0, (s[list] ?? []).indexOf(name));
  return [0, 0, 0, Math.round(trim * scale), Math.round(throttle * scale), 0, 0, 0, scale, 0, at("magneto_positions", "both"), at("fuel_positions", "both"), 2992];
}

/**
 * Fly four seconds hands off from `place`. By two seconds the short-period motion has settled the wing at the angle the
 * trim holds; what the next two show is the trim's error (the flight path curving: `curve`, m/s^2 of vertical speed)
 * and the power's (loss of specific energy expressed as a deceleration, m/s^2).
 */
function trial(core, place, trim, throttle) {
  core.init(place);
  const hz = core.schema.tick_hz, wire = handsOff(core, trim, throttle);
  core.step(2 * hz, wire);
  const v0 = core.get("vertical_speed"), s0 = core.get("true_airspeed"), h0 = core.get("altitude_msl");
  core.step(2 * hz, wire);
  const s1 = core.get("true_airspeed"), dh = core.get("altitude_msl") - h0;
  // A descent can hide a power deficit. Include potential energy as well as kinetic energy.
  return { curve: (core.get("vertical_speed") - v0) / 2, slowing: (s0 - s1) / 2 - 9.80665 * dh / (s0 + s1) };
}

// ---- A final approach that starts established --------------------------------------------------------------------------
//
// The core starts an airborne aircraft level, at zero angle of attack, flaps up; it takes a place, a heading, a height
// and a speed and nothing else (no pitch, no flight path, no flap position). So a start "on final" is flown there: the
// flight begins a little further out and a little higher, and for its first twelve seconds a small autopilot holds a
// pitch attitude, trims the elevator's force away, keeps the wings level and the ball centred while the flaps run to
// their detent. Those seconds are ordinary rows of the flight's log (a replay flies them again and matches), and they
// are flown before the first frame is drawn: the pilot's first sight is the aircraft trimmed on the glide path.
//
// What pitch, power and starting speed end those seconds at the approach speed on the glide path with the speed
// steady is solved with the core itself, by flying the same twelve seconds a few times.

const DEG = Math.PI / 180;

/**
 * The approach the start sets up. CHOSEN: 65 KIAS with flaps 20, a normal approach in a 172 that leaves the pilot the
 * last notch for short final. `settle` seconds of autopilot, deciding every `every` ticks (ten times a second).
 * The gains are CHOSEN by trial on this core: pitch error and rate to the elevator; the elevator's standing
 * deflection run into the trim (an autopilot's trim servo); bank and roll rate to the ailerons, toward the bank (at
 * most `bank`, rad) that turns back to the heading it started on; sideslip to the rudder.
 * `slip` was re-chosen on core b9b5e862 (fd-highalpha ecbc82c, 2026-12-13), with scripts/fd/lateral-gains.mjs. At 2, the
 * gain chosen on the first core, the pedal integrator drove the flight-matched Dutch roll unstable: a +-6 deg heading
 * limit cycle. Re-chosen 2026-12-24 (roll and yaw inertia as NASA measured them, the jet's air no longer glued to the
 * fin), with the same script: at 0.3 the loop's damping is 0.21 light and still 0.21 heavy with the gain doubled, and
 * the settle ends 0.14 deg off heading with 0.22 deg of bank (at 0.5: 0.09 and 0.52 deg).
 * `guess` and `correct` are printed by scripts/fd/settle-guess.mjs for the core that is built.
 * `guess`: where the solve starts (the answer at 400 ft at the Cessna's default weight), so it usually takes one or
 * two trials: the spawn speed (the aircraft gains about 10 kt falling into its glide), pitch and throttle.
 * `correct`: how to change those three for an error at the settle's end, one row each, by the error in speed (m/s),
 * in flight path angle (rad) and in the speed's rate (m/s^2, positive slowing). MEASURED on this core at the guess
 * (the inverse of the three-by-three sensitivities, by central differences): a fixed Newton step, which lands within
 * the tolerances in one step from five knots and half a degree away.
 */
export const APPROACH = {
  kias: 65, flaps: 2, settle: 12, every: 12,
  gains: { pitch: 4, pitchRate: 1.5, trim: 2, roll: 2, rollRate: 0.5, slip: 0.3, heading: 1.5, bank: 0.15 },
  guess: { speed: 60.45 * KT, pitch: 0.664 * DEG, throttle: 0.259, trim: -0.18 },
  correct: [[0.9585, -0.8952, 22.15], [-0.00951, 0.9527, -0.002851], [0.003207, 2.437, -0.2407]],
  // The solve stops when the settle ends within these of the approach speed (m/s), the glide path's angle (rad) and
  // a steady speed (m/s^2), or after `trials`.
  close: { speed: 0.25 * KT, angle: 0.1 * DEG, steady: 0.012 }, trials: 6,
  // The trials are flown from about where the flight will start (the settle covers some 400 m and loses some 36 m,
  // 15 m more than the glide path does over that distance), so that none of them is flown into the ground from a
  // point close in, and all of them in the air the flight will have.
  lead: { back: 400, up: 15 },
};

/**
 * The start as the site set it up on 24 December 2026, before the Cessna's stalls, inertia and flap trim were matched to
 * NASA's (core e5362b2e): the rudder's gain and the solve's first guess and correction as they then were. The point it
 * starts from differs, and a saved state fits only the very start it was flown from: a link shared then is opened from
 * this one (flight-page.js restoreState). Never the start of a new flight, and never edited: links depend on every digit.
 */
export const APPROACH_DEC_24 = {
  ...APPROACH, gains: { pitch: 4, pitchRate: 1.5, trim: 2, roll: 2, rollRate: 0.5, slip: 0.5, heading: 1.5, bank: 0.15 },
  guess: { speed: 60.67 * KT, pitch: 0.434 * DEG, throttle: 0.293, trim: 0.03 },
  correct: [[0.9931, -2.487, 22.47], [-0.009159, 0.8461, 0.007833], [0.004745, 2.458, -0.2406]],
};

/**
 * The start on final as the site set it up from 9 to 21 December 2026 (cores d427253a, a21aadbe, 2433abc8 and 16ac0949):
 * the rudder's gain as it then was, solved in the scenario's air as written, gusts and all (trimAir came later). For
 * links alone, as APPROACH_DEC_24 is.
 */
export const APPROACH_DEC_9 = { ...APPROACH_DEC_24, gains: { ...APPROACH_DEC_24.gains, slip: 2 } };

/**
 * Fly the settle from `place` with the attitude held at `pitch` and the throttle at `throttle`. `rows`, when given,
 * is called with (tick, wire, snapshot) before each step, as a recorder's `note`. Returns how it ended: the indicated airspeed,
 * the flight path angle (mean of the last second), the true airspeed's rate over the last two, the trim and the
 * throttle left set (to the wire's thousandth), the distance covered over the ground and the height lost (m).
 * The pitch rate is taken from the attitude's own change: the core's `pitch_rate` is the body's, and reads a turn.
 */
export function flySettle(core, place, { pitch, throttle, trim }, approach = APPROACH, rows = null) {
  core.init(place);
  const s = core.schema, scale = s.control_scale, hz = s.tick_hz, dt = approach.every / hz, k = approach.gains;
  const at = (list, name) => Math.max(0, (s[list] ?? []).indexOf(name)), mags = at("magneto_positions", "both"), fuel = at("fuel_positions", "both");
  const lim = (v) => Math.max(-1, Math.min(1, v)), steps = Math.round(approach.settle / dt), second = Math.round(1 / dt);
  let t = trim, rudder = 0, before = null, speedThen = 0, angle = 0, x = core.snapshot();
  const h0 = x.altitude_msl, n0 = x.north, e0 = x.east, heading = x.heading;
  for (let i = 0; i < steps; i++) {
    const pitchRate = before ? (x.pitch - before.pitch) / dt : 0, rollRate = before ? (x.roll - before.roll) / dt : 0;
    const elevator = lim(k.pitch * (pitch - x.pitch) - k.pitchRate * pitchRate);
    t = lim(t + k.trim * elevator * dt);
    rudder = lim(rudder + k.slip * x.beta * dt);
    const off = Math.atan2(Math.sin(heading - x.heading), Math.cos(heading - x.heading)), bank = Math.max(-k.bank, Math.min(k.bank, k.heading * off));
    const wire = [Math.round(elevator * scale), Math.round(lim(k.roll * (bank - x.roll) - k.rollRate * rollRate) * scale), Math.round(rudder * scale),
      Math.round(t * scale), Math.round(throttle * scale), 0, 0, approach.flaps, scale, 0, mags, fuel, 2992];
    if (i === steps - 2 * second) speedThen = x.true_airspeed;
    rows?.(x.tick, wire, x);
    core.step(approach.every, wire);
    before = x; x = core.snapshot();
    if (i >= steps - second) angle += Math.asin(x.vertical_speed / x.true_airspeed) / second;
  }
  return { speed: x.indicated_airspeed, angle, slowing: (speedThen - x.true_airspeed) / 2, trim: Math.round(t * scale) / scale, throttle: Math.round(throttle * scale) / scale,
    rudder: Math.round(rudder * scale) / scale, covered: Math.hypot(x.north - n0, x.east - e0), lost: h0 - x.altitude_msl, ticks: steps * approach.every, status: x.status };
}

/**
 * The established start for a C172 on a glide path of `angle` degrees. `placeAt(back, up, speed)` gives the core's
 * place `back` metres further from the runway than the point asked for, on the extended centreline, `up` metres above
 * the glide path there, at `speed` (m/s). Returns `{ place, hold, ticks, trim, throttle, flaps, trials }`: start the
 * flight at `place`, fly its first `ticks` with flySettle(core, place, hold, approach, note), and it is at the point
 * asked for, at the approach speed, descending on the glide path, with `trim`, `throttle` and `flaps` (the lever's
 * detent) to hold from there. Deterministic, and it depends on nothing but its arguments and the core's scenario (a
 * link to a flight started this way must find the same start). The core is left on its last trial; the caller starts
 * the flight after.
 */
export function establishFinal(core, placeAt, angle, approach = APPROACH) {
  const want = { speed: approach.kias * KT, angle: -angle * DEG }, c = approach.close;
  let speed = approach.guess.speed, pitch = approach.guess.pitch, throttle = approach.guess.throttle;
  let r = null, trials = 0;
  for (;;) {
    r = flySettle(core, placeAt(approach.lead.back, approach.lead.up, speed), { pitch, throttle, trim: approach.guess.trim }, approach);
    trials++;
    const error = [r.speed - want.speed, r.angle - want.angle, r.slowing];
    if (trials >= approach.trials || (Math.abs(error[0]) < c.speed && Math.abs(error[1]) < c.angle && Math.abs(error[2]) < c.steady)) break;
    const step = approach.correct.map((row) => row[0] * error[0] + row[1] * error[1] + row[2] * error[2]);
    // The sensitivities are local. Keep the next trial inside the
    // airborne envelope if wind shear makes the last sample unsteady.
    if (!step.every(Number.isFinite)) break;
    speed -= Math.max(-5, Math.min(5, step[0]));
    speed = Math.max(0.75 * want.speed, Math.min(1.5 * want.speed, speed));
    pitch = Math.max(-0.12, Math.min(0.2, pitch - step[1]));
    throttle = Math.max(0, Math.min(1, Math.round((throttle - step[2]) * 1000) / 1000));
  }
  // The same seconds from further out and higher end at the point asked for: the glide path is `covered` lower there.
  const place = placeAt(r.covered, r.lost - r.covered * Math.tan(angle * DEG), speed);
  return { place, hold: { pitch, throttle, trim: approach.guess.trim }, ticks: r.ticks, trim: r.trim, throttle: r.throttle, flaps: approach.flaps, end: r, trials };
}

/**
 * The start for a C172 cruise at `place` ({ lat, lon, heading, spawn: { kind: "airborne", height, speed } }):
 * `{ speed, trim, throttle }`, the true airspeed (m/s) to spawn at and the trim (to the wire's thousandth) that holds
 * level flight there hands off at `throttle`. The speed asked for is kept when the engine can hold it; where it
 * cannot (full throttle at 9,800 ft is about 70 percent power), it comes down 6 kt at a time, four times at most.
 * Deterministic: fixed trial lengths and a fixed number of bisections, about 30 simulated seconds a pass.
 * The core is left on its last trial; init after.
 */
export function trimCruise(core, place, throttle = 1) {
  let speed = place.spawn.speed, best = null;
  for (let pass = 0; pass < 5; pass++) {
    const at = { ...place, spawn: { ...place.spawn, speed } };
    // More nose-up trim curves the path upward: bisect on the curve.
    let lo = -0.25, hi = 0.25, r = null;
    for (let i = 0; i < 8; i++) {
      const mid = Math.round((lo + hi) / 2 * 1000) / 1000;
      r = trial(core, at, mid, throttle);
      if (r.curve > 0) hi = mid; else lo = mid;
    }
    best = { speed, trim: Math.round((lo + hi) / 2 * 1000) / 1000, throttle };
    if (r.slowing < 0.03 || speed - 6 * KT < 70 * KT) break;
    speed -= 6 * KT;
  }
  return best;
}

// Solve the equilibrium in the mean air column. A short gust in the last
// two seconds would look like sustained acceleration to the Newton step.
// The recorded lead-in and pilot flight both use the original scenario.
export function trimAir(text) {
  return text.split("\n").filter(line => !/^wx (gust|turbulence|thermals|microburst)\b/.test(line.trim())).join("\n");
}
