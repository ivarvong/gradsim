// The pilot's hands and feet between the keys and the aircraft: a virtual yoke for a keyboard, and an auto-rudder
// that flies the pedals as a competent pilot would. Pure: no DOM, no core. Everything here ends as ordinary control
// positions, which the page quantises, flies and records like any others, so a replay needs none of it.
//
// Why a virtual yoke. A key is on or off, and a yoke is neither. Driving the stick at a fixed rate to a fixed stop
// (as before: 2.5 per second to the full throw) makes half a second of a key a full pull, at any speed: at 68 kt it
// took the nose from 8 to 43 degrees. Three things a hand does that a key cannot are put back here:
//   - it starts gently: the stick's rate grows with how long the key has been down, so a tap is a small, exact input;
//   - it pulls less the faster it flies: a control surface's moment goes with dynamic pressure, and a pilot's hand
//     moves a stick against that force, not through a distance; rate and throw fall as q_ref / q above q_ref;
//   - it lets go: released, the stick returns to the trimmed position (zero: trim is its own control) on a short
//     time constant, as a yoke does against its springs and the air.
// Numbers are CHOSEN and say what they were tuned against (test/pilot.test.mjs flies them on the real core).

const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const wrap = (a) => { a = (a + Math.PI) % (2 * Math.PI); return (a < 0 ? a + 2 * Math.PI : a) - Math.PI; };

/**
 * Per axis: `slow` and `fast` are the stick's rate (full throws per second) when a key goes down and after `ramp`
 * seconds of holding it; `centre` the time constant (s) of the return on release; `floor` the least share of the
 * throw and rate left at high speed. Pitch is the gentlest: an elevator at cruise is the control that breaks things.
 */
export const YOKE = {
  pitch: { slow: 0.30, fast: 1.5, ramp: 0.6, centre: 0.16, floor: 0.22 },
  roll: { slow: 0.7, fast: 2.6, ramp: 0.4, centre: 0.14, floor: 0.35 },
  rudder: { slow: 0.7, fast: 2.2, ramp: 0.4, centre: 0.18, floor: 0.35 },
};

/**
 * The yoke per aircraft. An axis may have a `throw`: the share of the control's travel (and of its rate) a held key
 * commands at and below rotation speed (1 when absent); above it the throw falls as q_ref / q to the same floor.
 *
 * SR-71A pitch 0.40, CHOSEN on the core through the page (test/flight-page-sr71-takeoff.test.mjs). The aircraft
 * rotates about its main gear with the pitch rate still growing, and the tail meets the runway near 0.205 rad. At the
 * full throw a key held from 205 KIAS has the nose passing 0.16 rad at 0.3 rad/s 1.6 s later, and no release saves
 * it. At 0.40 the key can be held from anywhere between 180 and 230 KIAS until the wheels leave the ground: the most
 * pitch on the ground is 0.18 rad (from 180 KIAS), and lift-off comes at 235 to 275 KIAS. (Until 30 November the
 * keys' pitch throw was 0.45 for both aircraft; "the keys at full throw" removed it and the virtual yoke kept the
 * full throw.)
 */
export const YOKES = { c172: YOKE, sr71: { ...YOKE, pitch: { ...YOKE.pitch, throw: 0.40 } } };

/**
 * The share of the throw a key commands at dynamic pressure `q` when full throw is right at `qRef` (the pressure at
 * rotation speed: below it the surfaces need all of their travel): q_ref / q, never under the axis's floor.
 */
export const authority = (q, qRef, floor) => (q > qRef ? Math.max(floor, qRef / q) : 1);

/** A yoke at rest. `held` is how long each axis's key has been down, seconds. */
export const createYoke = () => ({ pitch: 0, roll: 0, rudder: 0, held: { pitch: 0, roll: 0, rudder: 0 } });

/**
 * One step of the virtual yoke. `keys`: { pitch, roll, rudder }, each -1, 0 or 1 (the key held). `q` and `qRef`:
 * dynamic pressure now and at rotation speed (any one unit). `law`: the aircraft's yoke (YOKES). Returns the same
 * object, moved.
 */
export function stepYoke(y, keys, dt, q = 0, qRef = 1, law = YOKE) {
  for (const axis of ["pitch", "roll", "rudder"]) {
    const p = law[axis], dir = Math.sign(keys[axis] ?? 0), a = Math.max(p.floor, (p.throw ?? 1) * authority(q, qRef, 0));
    if (dir === 0) {
      y.held[axis] = 0;
      y[axis] *= Math.exp(-dt / p.centre);
      if (Math.abs(y[axis]) < 1e-4) y[axis] = 0;
      continue;
    }
    // A key against the stick's deflection first lets the stick come back (as fast as a release) and then pushes on.
    if (y[axis] * dir < 0) { y.held[axis] = 0; y[axis] *= Math.exp(-dt / (0.5 * p.centre)); }
    y.held[axis] += dt;
    const rate = p.slow + (p.fast - p.slow) * Math.min(1, y.held[axis] / p.ramp);
    y[axis] = clamp(y[axis] + dir * rate * a * dt, -a, a);
  }
  return y;
}

// ---- A finger on the glass ------------------------------------------------------------------------------------------
//
// The on-screen stick (and a mouse drag) is a position control: the finger's offset from where it went down is the
// stick. It needs the same three things the keys got, for the same reasons. Raw, a thumb's full travel was the full
// elevator at any speed (on a phone at 110 kt: 4 g in a third of a second), the control stepped to wherever the
// finger was in one frame, and lifting the finger let the stick go to zero in that same frame.
//   - Its throw falls with dynamic pressure exactly as the keys' does (the same `law`: YOKES), so the whole of the
//     stick circle is useful at every speed, and a millimetre of thumb is a small input at cruise as on final.
//   - It follows the finger on a short time constant (`follow`): a hand moves a real stick against force, not
//     instantly; a tap or a jerk of the thumb is rounded off, and a slow frame cannot turn a drag into a step.
//   - Lifted, it returns to the trimmed position: in roll on the yoke's own centring time constant, in pitch over
//     a second (`centre.pitch`), as a yoke let go relaxes and does not jump. Trim is its own control.
//   - In the flare (low, at idle, airborne: `hold`) a pull let go stays where it was until the wheels are down, power
//     is added or the aircraft has climbed away: a thumb that leaves the glass there does not let the nose fall.

/**
 * `follow`: the time constant (s) with which the stick follows the finger, CHOSEN: 0.06 s, under a tenth of the
 * Cessna's short-period period, so it is not felt as lag, and four ticks of a 60 Hz frame.
 * `soft`: the circle's curve (handCurve), the touch stick's since the first version.
 * `throw.pitch`: the share of the keys' pitch throw the whole circle commands, CHOSEN 0.75 from the flare a new pilot
 * makes (test/flight-page-touch.test.mjs flies it on the core): power off at 10 or 15 ft and a pull to a fixed place
 * on the circle, held. The criterion: a third to half of the circle must not balloon.
 * RE-MEASURED 2026-12-12 on core d427253a (the flap on its real span) and, for the first time, on the runway: the
 * flares the value was chosen from touched down 800 ft left of it, on rising ground (see the test). From the page's
 * start on final (65 KIAS, flaps 20), by the stick held at the end of the flare: under 0.09 it arrives nose wheel
 * first at 2.1 to 3.0 m/s (no flare: 3.3 to 3.8); 0.12 to 0.17 lands on the main wheels at 1.1 to 1.6 m/s from 10 ft
 * and 1.9 to 2.2 from 15 ft; from 0.19 it floats, slows and drops (2.5 m/s at 0.19 from 15 ft, 3.1 at 0.23), and from
 * 0.26 it balloons 1 to 3 m and comes down at 3.0 to 4.8 m/s, whole. That window is the aircraft's. At 0.75 a third
 * of the circle is 0.07 of the stick, 0.4 is 0.10 and half is 0.15 to 0.17: no balloon in any of them; 0.55 of the
 * circle from 15 ft is 3.1 m/s and 0.6 balloons, so half is within a tenth of the circle of too much. Half the circle
 * from 15 ft lands at 1.9 to 2.2 m/s at every throw from 0.55 to 0.75, 2.5 at 0.8, 3.4 at 0.9, and balloons 2.2 m at
 * 1.0; from 10 ft 1.9 at 0.55, 1.3 at 0.7, 1.1 at 0.75 and 0.8, 1.9 at 0.9. With flaps 30 selected on the way down
 * (59 KIAS, a steeper path) the same thumb under-flares instead: half the circle 2.0 to 2.4 m/s, 0.6 of it 0.8 to
 * 1.7, no balloon. 0.75 is kept: less gives away the flare at flaps 30 and from 10 ft, more floats from 15 ft.
 * RE-MEASURED 2026-12-12 on core a21aadbe (the propeller's jet on the tailplane by NACA Report 941), NOW 0.70. On
 * that core the same stick flares more at idle, and the window above sits about 0.02 of the stick lower: at 0.75 half
 * the circle from 15 ft is 0.176 of the stick and floats to 54 kt and 2.49 m/s (it was 2.15), 0.55 of it balloons
 * 0.6 m (3.65 m/s) and 0.6 balloons 4.2 m and comes down at 5.2 m/s on the nose wheel: propeller strike, gear
 * collapsed (on d427253a 2.9 m and 4.75 m/s, whole). At 0.70 the table is the old core's again: half the circle is
 * 0.138 and 0.156 of the stick and lands at 1.05 (10 ft) and 2.08 m/s (15 ft) on the main wheels, 0.4 at 1.90 and
 * 1.98, 0.55 from 15 ft at 3.1 with no balloon, 0.6 balloons 2.5 m and arrives at 4.6 m/s, whole. 0.65: 1.29 and 1.94,
 * 0.6: 1.46 and 1.82, with a third of the circle 0.05 to 0.1 m/s harder each step. Flaps 30 gives up 0.1 m/s to 0.75
 * (half the circle 2.3 and 1.7 against 2.2 and 1.75).
 * The whole circle is 0.70 of the elevator at rotation speed.
 * `centre.pitch`: the time constant (s) of the pitch stick's return when the finger lifts, CHOSEN 1.0 from the same
 * flare with the thumb lifted 1, 2 and 3 s into it (a phone pilot does), so that the stick relaxes and does not jump.
 * RE-MEASURED with the above: from 10 ft, half the circle let go lands at 2.1, 1.7 and 1.2 m/s (at the yoke's 0.16 s:
 * 2.7, 2.1, 1.3). From 15 ft it does NOT save the landing: there is time for the stick to come back, the aircraft at
 * idle noses down to -4 degrees and arrives at 3.1 to 3.4 m/s, nose or main wheel first (0.16 s: 3.6 to 3.7; 2.5 s:
 * 2.9 to 3.0; 8 s: 2.5 to 2.6; no flare at all: 3.8). All intact. That is the trim at idle and no relax time mends it;
 * one second is kept because it leaves a released pull in ordinary flight gone in three. The flare has `hold`.
 * `hold`: in the flare a pull let go is held where it was (handHolds), and relaxes over `centre.pitch` from there once
 * the flare is left. The flare is: airborne, below `agl` (m, the height the screen shows; the wheels are 1.3 m lower),
 * the lever at or under `throttle`. MEASURED 2026-12-12 on core d427253a, half the circle let go 1, 2 and 3 s in, on
 * the runway: 1.18, 1.12, 1.12 m/s from 10 ft and 2.28, 2.33, 2.25 from 15 ft, main wheels first at +1.6 to +1.9 and
 * -0.4 to -0.2 degrees, no balloon (the same flare held to the ground: 1.10 and 2.15). On core a21aadbe at throw
 * 0.70: 1.19, 1.13, 1.08 and 2.23, 2.33, 2.30, at +1.7 to +2.0 and -0.4 to -0.2 degrees (held: 1.08 and 2.12). The
 * figures below this line are d427253a's at 0.75 and were not all flown again.
 *   `centre` (s): how the held pull relaxes inside the flare, CHOSEN Infinity (it stays). Holding and then relaxing
 *   slowly was worse at every lift: 8 s gives 1.47, 1.28, 1.08 and 2.50, 2.63, 2.60 m/s; 4 s 1.63, 1.33, 1.09 and
 *   2.70, 2.62, 2.71 with the nose at -2 degrees.
 *   `agl` 10 m, CHOSEN: a flare begun at 15 ft is at 6.0 m, at 25 ft at 8.9 m, and a balloon climbs out of it into
 *   the ordinary relaxing. From 20 and 25 ft the hold lands as the held thumb does to 0.3 and 0.4 m/s (3.2 against
 *   2.9, 3.8 against 3.5: too high to flare either way).
 *   `throttle` 0.1, from the same flare with the lever left open: at 0.05 and 0.10 a pull let go at 1 s lands at 2.4
 *   and 2.7 m/s (held to the ground: 2.3 and 2.5). Held with more power it climbs: with the gate at 0.35, lever at
 *   0.15 3.2 to 3.6 m/s, at 0.2 a 4 to 5 m balloon, then out of the gate, the nose down to -8 degrees and a propeller
 *   strike at 1200 fpm. So with power on the pull relaxes, as it does everywhere else.
 * Only a pull is held, never a push. Full power after a lifted thumb: the stick is 0.135, a second later 0.05, three
 * seconds later 0.007, then zero; the climb is the same as with no pull before the power (test: a go-around). At
 * throw 0.70 on a21aadbe: 0.126, 0.046, 0.006, zero.
 */
export const HAND = { follow: 0.06, soft: 0.45, throw: { pitch: 0.70, roll: 1 }, centre: { pitch: 1.0 }, hold: { agl: 10, throttle: 0.1, centre: Infinity } };

/** The circle's curve: travel u (0..1 past the dead centre) to the share of the throw, u (soft + (1 - soft) u^2). */
export const handCurve = (x, soft = HAND.soft) => { const u = Math.min(1, Math.abs(x)); return Math.sign(x) * u * (soft + (1 - soft) * u * u); };

/**
 * Whether a pitch stick let go is held: `near` is { agl, throttle, onGround } (the height the screen shows, m; the
 * lever, 0..1), or null where the law has no flare (the SR-71, the unit tests of the plain law). Only a pull is held.
 */
export const handHolds = (h, near) => !!near && !near.onGround && h.pitch > 0 && near.agl < HAND.hold.agl && near.throttle <= HAND.hold.throttle;

/** A hand off the stick. */
export const createHand = () => ({ pitch: 0, roll: 0 });

/**
 * One step of the finger's stick. `finger`: { pitch, roll } in -1..1 (fly.js travelToHand: the travel past the dead centre), or
 * null when no finger is down. `q`, `qRef` and `law` as stepYoke's. `near`: where the aircraft is, for the hold in the
 * flare (handHolds). Returns the same object, moved.
 */
export function stepHand(h, finger, dt, q = 0, qRef = 1, law = YOKE, near = null) {
  for (const axis of ["pitch", "roll"]) {
    const p = law[axis];
    if (!finger) {
      // In the flare (handHolds) a pull let go stays where it was; anywhere else it relaxes. Leaving the flare (the
      // wheels down, power added, a climb away) the relaxing starts from the held position: nothing jumps.
      const centre = axis === "pitch" && handHolds(h, near) ? HAND.hold.centre : HAND.centre[axis] ?? p.centre;
      h[axis] *= Math.exp(-dt / centre);
      if (Math.abs(h[axis]) < 1e-4) h[axis] = 0;
      continue;
    }
    const a = (HAND.throw[axis] ?? 1) * Math.max(p.floor, (p.throw ?? 1) * authority(q, qRef, 0));
    const want = handCurve(finger[axis] ?? 0) * a;
    h[axis] += (want - h[axis]) * (1 - Math.exp(-dt / HAND.follow));
  }
  return h;
}

// ---- Auto-rudder ---------------------------------------------------------------------------------------------------
//
// On the ground the aircraft is right to swing: at full power a 172's slipstream, P-factor and torque want about half
// the right pedal at 10 kt, and with none it leaves the runway in 17 seconds. A pilot holds the centreline with their
// feet without thinking; a keyboard pilot has no feet. In the air the same feet keep the ball in the middle. The
// assist does both and nothing else: it never touches pitch, roll or power, it stands aside while the pilot is on
// the pedals, and what it commands is a rudder position like any other.
//
//   Ground: steer for a heading that leads back to the line (the runway's centreline when the aircraft is on a
//     runway and roughly along it, otherwise the heading it had when it was last left alone), with the yaw rate as
//     damping and an integrator for the steady pedal the propeller asks for.
//   Air: the ball. Lateral specific force is what the inclinometer shows; the rudder goes to the side the ball is on
//     ("step on the ball"), with an integrator for the steady part (climb power, a turn's adverse yaw).

/** Gains, CHOSEN on the core (test/pilot.test.mjs): take-off from HPN 16 within 2 m of the centreline, ball within a quarter. */
export const ASSIST = {
  // Ground. Look-ahead in seconds and metres: the heading asked for is the line's, turned towards the line by the
  // angle that would reach it `lead` seconds (at least `leadMin` metres) ahead, at most `capture` radians.
  lead: 2.5, leadMin: 25, capture: 0.26,
  kHeading: 3.2, kRate: 0.9, kIntegral: 1.6, integralLimit: 0.8,
  // Air. Rudder per g of the ball's displacement and its integral per second; never more than `airLimit` of the pedal.
  kBall: 6.0, kBallIntegral: 9.0, airLimit: 0.6,
  // The pilot's own rudder beyond this takes the pedals.
  takeover: 0.03,
};

export const createAssist = () => ({ integral: 0, hold: null, wasGround: null, rudder: 0 });

/**
 * The line an aircraft on the ground should hold: the centreline of the runway it stands on, in its direction of
 * travel, or null. `runways`: [{ a: [north, east], b: [north, east], width }] in metres in one local frame (any
 * origin); `pos` [north, east] in that frame; `heading` radians true. Returns { heading (rad), offset (m, positive
 * to the right of the line), runway } when within the runway's edges (plus a width's margin, for a swing onto the
 * grass) and within 45 degrees of one of its directions.
 */
export function groundLine(runways, pos, heading) {
  let best = null;
  for (const r of runways) {
    const dn = r.b[0] - r.a[0], de = r.b[1] - r.a[1], len = Math.hypot(dn, de), un = dn / len, ue = de / len;
    const pn = pos[0] - r.a[0], pe = pos[1] - r.a[1], along = pn * un + pe * ue, right = pe * un - pn * ue;
    if (along < -60 || along > len + 60 || Math.abs(right) > r.width) continue;
    let h = Math.atan2(ue, un), offset = right;
    if (Math.abs(wrap(heading - h)) > Math.PI / 2) { h = wrap(h + Math.PI); offset = -right; }
    if (Math.abs(wrap(heading - h)) > Math.PI / 4) continue;
    if (!best || Math.abs(offset) < Math.abs(best.offset)) best = { heading: h, offset, runway: r };
  }
  return best;
}

/**
 * Where the ball of the inclinometer sits, in g, positive to the right: it rolls to the low side of apparent gravity,
 * which is opposite the lateral specific force (body y, positive to the right wing; m/s2).
 */
export const ballOf = (specificForceY, g = 9.80665) => -specificForceY / g;

/**
 * One frame of the auto-rudder. `s`: { onGround, heading, yawRate (rad/s, nose right positive), groundSpeed (m/s),
 * ball (ballOf: g, positive when the ball is to the right) }. `line`: groundLine's answer or
 * null. `pilot`: the pilot's own rudder (-1..1). Returns the rudder to fly (-1..1, right positive).
 */
export function stepAssist(a, s, line, pilot, dt) {
  const G = ASSIST;
  if (a.wasGround !== s.onGround) { a.wasGround = s.onGround; a.hold = null; if (!s.onGround) a.integral = clamp(a.integral, -G.airLimit, G.airLimit); }
  if (Math.abs(pilot) > G.takeover) {
    // The pilot's feet: theirs alone, flown as given. What the assist had learnt is kept for when they let go.
    a.hold = null;
    return a.rudder = clamp(pilot, -1, 1);
  }
  if (s.onGround) {
    // Standing still there is nothing to steer and nothing to learn.
    if (s.groundSpeed < 0.5) { a.hold = s.heading; return a.rudder = clamp(a.integral, -1, 1); }
    let want;
    if (line) {
      a.hold = null;
      want = line.heading - clamp(Math.atan2(line.offset, Math.max(G.leadMin, G.lead * s.groundSpeed)), -G.capture, G.capture);
    } else want = a.hold ??= s.heading;
    const err = wrap(want - s.heading);
    a.integral = clamp(a.integral + G.kIntegral * err * dt, -G.integralLimit, G.integralLimit);
    return a.rudder = clamp(G.kHeading * err - G.kRate * s.yawRate + a.integral, -1, 1);
  }
  a.integral = clamp(a.integral + G.kBallIntegral * s.ball * dt, -G.airLimit, G.airLimit);
  return a.rudder = clamp(G.kBall * s.ball + a.integral, -G.airLimit, G.airLimit);
}
