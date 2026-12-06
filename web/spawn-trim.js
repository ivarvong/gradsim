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
 * and the power's (`slowing`, m/s^2 of true airspeed lost).
 */
function trial(core, place, trim, throttle) {
  core.init(place);
  const hz = core.schema.tick_hz, wire = handsOff(core, trim, throttle);
  core.step(2 * hz, wire);
  const v0 = core.get("vertical_speed"), s0 = core.get("true_airspeed");
  core.step(2 * hz, wire);
  return { curve: (core.get("vertical_speed") - v0) / 2, slowing: (s0 - core.get("true_airspeed")) / 2 };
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
    // Losing more than a knot in ten seconds: the engine cannot hold this speed level.
    if (r.slowing < 0.05 || speed - 6 * KT < 70 * KT) break;
    speed -= 6 * KT;
  }
  return best;
}
