// Feedback at 10 Hz. All state comes from the same rounded instruments,
// HUD and explicitly enabled training layers offered to a human pilot.
// Distances are feet in runway coordinates. Angles are degrees.
export function practicePilot(ils, idle) {
  const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
  const wrap = x => (x + 540) % 360 - 180;
  let phase = ils ? "final" : idle ? "abeam" : "takeoff";
  let previous, pitchRate = 0, bankRate = 0, flapTime = -9, bias = 0;
  let integral = 0, trim = 0, force = 0, throttle = 0;
  return ({ panel, hud, training, controls }, time) => {
    const { pattern, approach, ils: receiver } = training;
    const { pitchDeg, bankDeg, kias, vsiFpm, flapsDeg } = panel;
    const { rightFt: right, alongFt: along, heightFt: height } = pattern;
    const track = wrap(pattern.trackDeg), agl = parseInt(hud.height) || 0;
    const hold = [], tap = [], axes = { pitch: 0, roll: 0, trim: 0 };
    if (!previous) { trim = controls.trim; throttle = controls.throttle; }
    if (previous) {
      pitchRate = 0.6 * pitchRate + 4 * (pitchDeg - previous.pitchDeg);
      bankRate = 0.6 * bankRate + 4 * (bankDeg - previous.bankDeg);
    }
    previous = panel;
    if (phase === "takeoff" && kias >= 54) phase = "climb";
    if (phase === "climb" && height > 520 && along > 4000) phase = "cross";
    if (phase === "cross" && right < -3000) phase = "downwind";
    if (phase === "downwind" && along < 1000) phase = "abeam";
    if (phase === "abeam" && along < (idle ? -2450 : -5300)) phase = "base";
    if (phase === "base" && right > (idle ? -950 : -1130)) phase = "final";
    if (phase === "final" && agl < (ils ? 27 : 23) && along > 0) phase = "flare";
    if (pattern.landings) phase = "rollout";

    let course = 0, pitch = 0, power = idle ? 0 : 100, flaps = 0;
    switch (phase) {
      case "climb": case "cross":
        pitch = clamp(8 + 0.36 * (kias - 76), 5, 11);
        course = phase === "climb" ? clamp(-0.05 * right, -10, 10) : -90;
        break;
      case "downwind":
        course = 180 + clamp(0.014 * (right + 4300), -25, 25);
        pitch = clamp(2 + 0.028 * (1000 - height) - 0.005 * vsiFpm, -3, 8);
        power = height < 940 ? 100 : clamp(58 + 3 * (90 - kias), 35, 90);
        break;
      case "abeam":
        course = 180;
        pitch = clamp(2 + 0.35 * (kias - 72), -3, 5);
        power = idle ? 0 : 28;
        flaps = !idle && kias < 84 ? 1 : 0;
        break;
      case "base":
        course = 90;
        pitch = clamp(0.5 + 0.4 * (kias - 71), -4, 4);
        power = idle ? 0 : 30;
        flaps = idle ? 0 : 1;
        break;
      case "final": {
        // Fly the simulated localizer until short final, then align visually
        // using the runway layer. Integrate track error for the gyro offset.
        course = clamp(ils && along < -1500 ? receiver.localizer * 40 : -(ils ? 0.05 : 0.065) * right, -38, 38);
        if (Math.abs(track) < 15) bias = clamp(bias + 0.035 * wrap(course - track), -6, 6);
        const slope = ils && receiver.glideslope != null ? -3 - 3.5 * panel.nav.glideSlope
          : clamp(-3 - 0.032 * (approach.pathErrorFt + (ils ? 22 : 26)), -7, -1);
        const vs = 1.77 * approach.closingKt * slope;
        power = idle ? 0 : clamp((ils ? 42 : 29) + 2.8 * (66 - kias) + 0.009 * (vs + 370), 0, 70);
        if (ils && agl < 100) power = Math.min(power, Math.max(0, 1.25 * (agl - 22)));
        flaps = idle && Math.abs(track) >= 40 ? 0 : 2;
        pitch = idle ? clamp((flapsDeg >= 10 ? -3 : 0) + 0.55 * (kias - 68), -5, 5)
          : clamp((ils ? 0.8 : 0.1) + (vs + 370) * 0.010 + 0.005 * (vs - vsiFpm) + 0.15 * (66 - kias), -6, 6);
        if (ils && agl < 65) pitch -= clamp((65 - agl) * 0.06, 0, 1.5);
        break;
      }
      case "flare":
        pitch = agl > 10 ? 4 : 6;
        power = 0;
        course = clamp(-(ils ? 0.03 : 0.09) * right, -5, 5);
        break;
      case "rollout":
        power = 0;
        hold.push("brakes.both");
        break;
    }
    if (phase !== "takeoff" && phase !== "rollout") {
      const limit = agl < 35 ? 6 : idle ? 29 : 24;
      const bank = clamp(bias + 1.7 * wrap(course - track), -limit, limit);
      const pe = pitch - pitchDeg, be = bank - bankDeg;
      const gain = clamp((70 / kias) ** 2, 0.5, 1.5);
      integral = clamp(integral + 0.007 * clamp(pe, -3, 3) - (controls.trim - trim), -0.45, 0.45);
      trim = controls.trim;
      axes.pitch = clamp(integral + gain * (0.056 * pe - 0.020 * pitchRate), -0.65, 0.65);
      axes.roll = clamp(Math.sqrt(gain) * (0.05 * be - 0.010 * bankRate), -0.55, 0.55);
      // Relieve persistent yoke pressure, leaving the flare to the hand.
      force += 0.1 * (axes.pitch - force);
      if (agl > 50 && phase !== "flare" && Math.abs(force) > 0.008)
        axes.trim = clamp(5 * force, -0.7, 0.7);
    }
    // Follow the indicated correction with the hand. Limit travel even
    // when the desired bank or pitch changes abruptly at a leg boundary.
    const flare = phase === "flare";
    const follow = (actual, demand, rate, fraction) =>
      actual + clamp((demand - actual) * fraction, -rate, rate);
    // The turbulent instrument approach needs a quicker response to
    // gusts than the calm pattern. Keep the flare response consistent.
    axes.pitch = follow(controls.pitch, axes.pitch, flare ? 0.18 : ils ? 0.14 : 0.08,
      flare ? 0.8 : ils ? 0.9 : 0.42);
    axes.roll = follow(controls.roll, axes.roll, ils ? 0.10 : 0.08, 0.55);
    throttle += clamp((power / 100 - throttle) * (phase === "final" ? 0.15 : 1), -0.06, 0.06);
    axes.throttle = idle ? 0 : clamp(throttle, 0, 1);
    if (flaps * 10 > flapsDeg + 2 && time - flapTime > 4) {
      tap.push("flaps.extend");
      flapTime = time;
    }
    return { phase, hold, tap, axes };
  };
}
