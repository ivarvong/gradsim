// A pilot with nothing but the keyboard: given what the aircraft is doing, which keys are down this frame. It flies
// a take-off, a left circuit and a landing, or an approach from a start on final, the way a person at a keyboard
// would: a key towards the yoke position wanted and off again, trim held until the hand is relieved, W and S for
// power, G for flaps, B for brakes, and A and D only when the auto-rudder is off. It never writes a control: the
// only thing it returns is a set of key codes, which test/circuit.test.mjs feeds to the same functions the page
// feeds real keys to, and which a browser script dispatches as key events. Pure; no imports, so that it can be
// pasted into a page whole.
//
// Gains are CHOSEN on the core (test/circuit.test.mjs). Angles in radians, speeds in m/s, distances in metres.

export function createKeyPilot(cfg) {
  const DEG = Math.PI / 180, KT = 0.514444, FT = 0.3048;
  const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
  const wrap = (a) => { a = (a + Math.PI) % (2 * Math.PI); return (a < 0 ? a + 2 * Math.PI : a) - Math.PI; };
  // cfg: { heading (runway, rad true), length (m), aim (m from the threshold to the PAPI), side (-1 left circuit),
  //        rudder (true: fly the pedals too), start ("runway" | "final"), pattern: { height, width, final } }
  const P = { height: 1000 * FT, width: 1300, final: 3000, ...(cfg.pattern ?? {}) };
  const st = { phase: cfg.start === "final" ? "final" : "roll", t: 0, thr: cfg.start === "final" ? 0.3 : 1, trimLp: 0, flapsAt: -10, touchdown: null, flown: [], rollLp: 0 };
  const VR = 55 * KT;

  /** s: { dt, onGround, ias, gs, vs, pitch, roll, heading, pitchRate, rollRate, yawRate, ball, agl, height (above the
   *  runway), along, cross (m from the threshold along the runway and to its right), yoke: {pitch, roll, rudder},
   *  throttle, flaps (detent), trim }. Returns { keys: Set of codes, phase }. */
  function step(s) {
    const keys = new Set(), kt = s.ias / KT, dt = s.dt;
    st.t += dt;
    const fpa = Math.atan2(s.vs, Math.max(s.gs, 5));
    let pitchWant = null, bankWant = 0, headingWant = null, thrWant = st.thr, flapsWant = s.flaps, brake = false, fpaWant = null;
    const hdg = cfg.heading, side = cfg.side ?? -1;
    const track = (course, offset, gain = 0.06 * DEG, limit = 30 * DEG) => wrap(course - clamp(gain * offset, -limit, limit));   // offset: metres right of the line
    const speedPitch = (target, base) => clamp(base + 0.6 * DEG * (kt - target), -4 * DEG, 12 * DEG);
    switch (st.phase) {
      case "roll":
        thrWant = 1; headingWant = track(hdg, s.cross, 1 * DEG, 10 * DEG);
        if (s.ias > VR) st.phase = "rotate";
        break;
      case "rotate":
        thrWant = 1; pitchWant = 8 * DEG; headingWant = track(hdg, s.cross);
        if (!s.onGround && s.height > 15) st.phase = "climb";
        break;
      case "climb":
        thrWant = 1; pitchWant = speedPitch(76, 7.5 * DEG); headingWant = track(hdg, s.cross);
        if (s.height > 500 * FT && s.along > cfg.length * 0.6) st.phase = "crosswind";
        break;
      case "crosswind":
        thrWant = 1; pitchWant = speedPitch(76, 7.5 * DEG); headingWant = wrap(hdg + side * 90 * DEG);
        if (side * s.cross > P.width - 350) st.phase = "downwind";
        break;
      case "downwind": {
        // Level at pattern height (pitch for height, power for 90 kt), then abeam the numbers: power back, first flaps.
        const abeam = s.along < 0;
        headingWant = track(wrap(hdg + Math.PI), -(s.cross - side * P.width));
        const level = clamp(1 * DEG + 0.06 * DEG * (P.height - s.height) - 1.2 * DEG * s.vs, -3 * DEG, 8 * DEG);
        st.level ||= s.height > P.height - 30;
        st.slow ||= abeam && kt < 80;
        if (!st.level && !abeam) { thrWant = 1; pitchWant = speedPitch(76, 7.5 * DEG); }
        else if (!abeam) { pitchWant = level; thrWant = clamp(st.thr + 0.02 * (90 - kt) * dt, 0.4, 1); }
        else if (!st.slow) { thrWant = 0.3; pitchWant = level; if (kt < 85) flapsWant = Math.max(flapsWant, 1); }   // slow down level, flaps in the white arc
        else { thrWant = 0.3; flapsWant = Math.max(flapsWant, 1); pitchWant = clamp(speedPitch(75, -1 * DEG), -4 * DEG, 3 * DEG); }
        if (s.along < -(P.final - 350)) st.phase = "base";
        break;
      }
      case "base":
        thrWant = clamp(0.33 + 0.025 * (70 - kt), 0.1, 0.7); flapsWant = Math.max(flapsWant, 2);
        headingWant = wrap(hdg - side * 90 * DEG);
        fpaWant = clamp(glide(s), -5 * DEG, 0);
        if (side * s.cross < 400) st.phase = "final";
        break;
      case "final":
        flapsWant = kt < 85 ? Math.max(flapsWant, kt < 80 ? 3 : 2) : flapsWant;
        // Power for speed, gently: a setting near what the path takes, moved a little for each knot off 65.
        st.bias = clamp((st.bias ?? 0) + 0.003 * (65 - kt) * dt, -0.2, 0.2);
        thrWant = clamp(0.36 + st.bias + 0.025 * (65 - kt), 0.05, 0.8);
        // Lined up, the last few metres off the centreline are worked off slowly (as a pilot shades the aim).
        if (Math.abs(s.cross) < 60) st.shade = clamp((st.shade ?? 0) + 0.05 * s.cross * dt, -15, 15);
        headingWant = track(hdg, s.cross + (st.shade ?? 0), 0.1 * DEG, 30 * DEG);
        fpaWant = glide(s);
        if (s.agl - cfg.gear < (cfg.flareAt ?? 6)) { st.phase = "flare"; st.flareFrom = s.pitch; }
        break;
      case "flare": {
        const h = Math.max(0, s.agl - cfg.gear);
        // Power off and the nose brought up steadily to the landing attitude as the ground comes up.
        thrWant = 0; headingWant = track(hdg, s.cross + (st.shade ?? 0), 0.1 * DEG, 10 * DEG);
        pitchWant = st.flareFrom + (6 * DEG - st.flareFrom) * clamp(1.15 - h / (cfg.flareAt ?? 6), 0, 1);

        if (s.onGround) { st.phase = "rollout"; st.touchdown = { along: s.along, cross: s.cross, sink: -s.vs, ias: s.ias, pitch: s.pitch }; }
        break;
      }
      case "rollout":
        thrWant = 0; headingWant = track(hdg, s.cross, 1 * DEG, 10 * DEG); brake = s.gs < 50 * KT; pitchWant = null;
        if (s.gs < 1) st.phase = "stopped";
        break;
      default: thrWant = 0; brake = true;
    }
    st.thr = thrWant;

    // ---- Pitch: the yoke position wanted, then the key towards it ----
    let uPitch = 0;
    if (fpaWant !== null) uPitch = 3 * (fpaWant - fpa) - 0.5 * s.pitchRate;
    else if (pitchWant !== null) uPitch = (st.phase === "flare" ? 8.0 : 2.0) * (pitchWant - s.pitch) - 0.5 * s.pitchRate;
    uPitch = st.phase === "flare" ? clamp(uPitch, -0.3, 1) : clamp(uPitch, -0.6, 0.6);
    key(keys, uPitch, s.yoke.pitch, "ArrowDown", "ArrowUp");
    // Trim: hold the trim key while the hand has been holding the yoke off centre for a while.
    st.trimLp += (uPitch - st.trimLp) * Math.min(1, dt / 1.5);
    if (!s.onGround && st.phase !== "flare") { if (st.trimLp > 0.05) keys.add("BracketRight"); else if (st.trimLp < -0.05) keys.add("BracketLeft"); }

    // ---- Roll: bank for the heading wanted (in the air), then the key ----
    if (!s.onGround && headingWant !== null) {
      const low = s.agl - cfg.gear < 8;
      bankWant = clamp(1.3 * wrap(headingWant - s.heading), -(low ? 6 : 25) * DEG, (low ? 6 : 25) * DEG);
      key(keys, clamp(1.6 * (bankWant - s.roll) - 0.35 * s.rollRate, -0.6, 0.6), s.yoke.roll, "ArrowRight", "ArrowLeft");
    }
    // ---- Rudder: only with the auto-rudder off. Heading on the ground, the ball in the air. ----
    if (cfg.rudder) {
      const u = s.onGround ? (headingWant === null ? 0 : 3.0 * wrap(headingWant - s.heading) - 0.9 * s.yawRate + 0.25 * s.throttle) : 5 * s.ball + 0.2 * s.throttle;
      key(keys, clamp(u, -1, 1), s.yoke.rudder, "KeyD", "KeyA", 0.04);
    }
    // ---- Power, flaps, brakes ----
    if (s.throttle < thrWant - 0.02) keys.add("KeyW"); else if (s.throttle > thrWant + 0.02) keys.add("KeyS");
    if (s.flaps < flapsWant && st.t - st.flapsAt > 3) { keys.add("KeyG"); st.flapsAt = st.t; }
    if (brake) keys.add("KeyB");
    return { keys, phase: st.phase, touchdown: st.touchdown };
  }

  /** The flight-path angle to ask for on the approach: 3 degrees down, steeper above the path to the aiming point and
   *  shallower below it. */
  function glide(s) {
    // What the pilot flies by: the lights (s.papi, the eye's elevation over the PAPI's units in degrees, which is
    // what their colours say: two white and two red between the middle units' settings). Without a reading, the
    // angle to the aiming point at the threshold's elevation, which is not the same thing where the runway slopes:
    // HPN 16 falls 14 ft from the threshold to the PAPI, and that pilot flew 3.15 degrees to the lights (three white).
    const d = Math.max(30, cfg.aim - s.along);
    const angle = Number.isFinite(s.papi) ? s.papi * DEG : Math.atan2(s.height - cfg.eye - (cfg.aimHeight ?? 0), d);
    st.angle = angle;
    // Proportional alone settles low (measured: 2.5 degrees, four reds); what is left is worked off slowly, as a
    // pilot who sees three reds holds a little less descent until the fourth light turns.
    // RE-MEASURED 2026-12-13 on core b9b5e862 (fd-highalpha ecbc82c) against the lights' real requirement, 2 deg 50' to
    // 3 deg 10' (scripts/fd/keypilot-glide.sh). Gains (path P, integral I, pitch loop k), with the last mile flown
    // with the auto-rudder on and off:
    //   - P 5, I 0.05, k 2.2 (the first core's gains): 3.20-3.32 and 2.97-3.34.
    //   - P 8, I 0.05, k 2.2: 3.10-3.14 and 3.13-3.19.
    //   - P 10, I 0.1, k 3: 3.00-3.06 and 3.07-3.13.
    //   - P 12, I 0.1, k 3: 3.00-3.02 and 3.01-3.03 (kept).
    if (d > 300) st.glideI = clamp((st.glideI ?? 0) + 0.1 * (angle - 3 * DEG) * s.dt, -2 * DEG, 2 * DEG);
    return clamp(-3 * DEG - 12 * (angle - 3 * DEG) - (st.glideI ?? 0), -6.5 * DEG, 0.5 * DEG);
  }

  /** The key that takes the yoke from where it is (`have`) towards `want`: the key on that side, or none when
   *  letting go will do it (the yoke centres itself). */
  function key(keys, want, have, plus, minus, band = 0.025) {
    if (want - have > band) { if (have < 0 && want <= 0) return; keys.add(plus); }
    else if (want - have < -band) { if (have > 0 && want >= 0) return; keys.add(minus); }
    else if (Math.abs(want) > band) keys.add(want > 0 ? plus : minus);   // there: hold it (the key's rate is slow at first)
  }

  return { step, state: st };
}

/**
 * What a PAPI tells an eye: the eye's elevation above the units' horizontal, in degrees, the mean over the units
 * (the on-path angle is the mean of their settings). `lights`: [{ lat, lon, msl }] the units' lenses; `eye`:
 * { lat, lon, msl }. Distances here are a few miles: a local flat frame.
 */
export function papiAngle(lights, eye) {
  const R = 6371000, D = Math.PI / 180;
  let sum = 0;
  for (const u of lights) {
    const dn = (eye.lat - u.lat) * D * R, de = (eye.lon - u.lon) * D * R * Math.cos(u.lat * D), d = Math.hypot(dn, de);
    // The Earth's curve under the sight line: d^2 / 2R (0.2 m at a mile).
    sum += Math.atan2(eye.msl - u.msl - d * d / (2 * R), d) / D;
  }
  return sum / lights.length;
}
