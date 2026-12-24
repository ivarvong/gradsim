// Flying with a finger on a phone held upright (390 x 844, a coarse pointer), through the real page code under node
// (test/support/page.mjs): the on-screen stick goes through the hand's law (pilot.js stepHand), the auto-rudder is
// on, the stick centres when the finger lifts, nothing stays held when the page is hidden, and a slow frame flies
// the same stick as a fast one.
import { test } from "node:test";
import assert from "node:assert/strict";
import { supported, boot, frames, press, windowEvent, documentEvent, $ } from "./support/page.mjs";
import { MOUSE } from "../web/fly.js";
import { HAND, YOKE, createHand, stepHand, handCurve, handHolds } from "../web/pilot.js";
import { readSystems } from "../web/instruments.js";
const P = HAND.throw.pitch;

const skip = supported ? false : "this node cannot replace a module (module.registerHooks)";
const sim = supported ? await boot("?mode=flight", { width: 390, height: 844, coarse: true }) : null;
const get = (name) => sim.core.get(name), controls = () => sim.controls(), G = 9.80665, KT = 0.514444;
const finger = (id, x, y) => ({ pointerId: id, clientX: x, clientY: y, button: 0, pointerType: "touch" });
// A place on the glass that is the stick's: the lower middle of the view, left of the lever.
const AT = [150, 640];
const down = (id = 1) => $("c").fire("pointerdown", finger(id, ...AT));
const move = (dx, dy, id = 1) => $("c").fire("pointermove", finger(id, AT[0] + dx, AT[1] + dy));
const up = (id = 1) => $("c").fire("pointerup", finger(id, ...AT));
function fresh(where = "final") {
  sim.start(where, 3000);
  if (sim.paused()) press("Space");
  frames(2);
}

test("the hand's law: a finger's throw falls with airspeed, the stick follows it and centres when it lifts", () => {
  const run = (h, f, s, q = 0, dt = 1 / 120) => { for (let t = 0; t < s - 1e-9; t += dt) stepHand(h, f, dt, q, 1); return h; };
  const slow = run(createHand(), { pitch: 1, roll: 1 }, 1, 1);
  assert.ok(Math.abs(slow.pitch - P) < 0.001 && slow.roll > 0.999, "at rotation speed the whole circle is the hand's whole throw");
  // Slower, the rim opens toward the stop and the inner circle, where a flare is flown, stays as it was.
  const slower = run(createHand(), { pitch: 1 }, 1, 0.8), stalled = run(createHand(), { pitch: 1 }, 1, 0.6);
  assert.ok(Math.abs(slower.pitch - P / 0.8) < 0.001 && stalled.pitch > 0.999, `the rim is the same moment until it is the stop: ${slower.pitch}, ${stalled.pitch}`);
  assert.equal(run(createHand(), { pitch: HAND.edge }, 1, 0.6).pitch, run(createHand(), { pitch: HAND.edge }, 1, 1).pitch, "inside the edge nothing changes");
  const fast = run(createHand(), { pitch: 1, roll: 1 }, 1, 3);
  assert.ok(Math.abs(fast.pitch - P / 3) < 0.001 && Math.abs(fast.roll - Math.max(YOKE.roll.floor, 1 / 3)) < 0.001, `at three times that pressure: ${fast.pitch}, ${fast.roll}`);
  const floor = run(createHand(), { pitch: 1 }, 1, 100);
  assert.ok(Math.abs(floor.pitch - P * YOKE.pitch.floor) < 0.001, "never under the floor");
  // The circle's curve: soft at the centre, the whole throw at the edge.
  assert.ok(handCurve(0.25) < 0.13 && handCurve(1) === 1 && handCurve(-0.5) === -handCurve(0.5));
  // Following: 63 per cent after one time constant, whatever the step.
  for (const dt of [1 / 120, 1 / 60, 1 / 30]) {
    const h = run(createHand(), { pitch: 1 }, 0.1, 1, dt);
    assert.ok(Math.abs(h.pitch - P * (1 - Math.exp(-0.1 / HAND.follow))) < 1e-9, `after a tenth of a second at dt ${dt}: ${h.pitch}`);
  }
  const let_go = run(run(createHand(), { pitch: 1, roll: -1 }, 1, 1), null, HAND.centre.pitch);
  assert.ok(Math.abs(let_go.pitch - P * Math.exp(-1)) < 0.02, "lifted, the pitch stick relaxes over a second");
  assert.ok(Math.abs(let_go.roll) < 0.01, "and the roll stick centres as the yoke does");
  const rest = run(let_go, null, 12);
  assert.deepEqual([rest.pitch, rest.roll], [0, 0], "and ends at zero exactly");
});

test("the hand's law in the flare: low, at idle and airborne a pull let go is held; it relaxes from there when the flare is left", () => {
  const dt = 1 / 120, low = { agl: HAND.hold.agl - 1, throttle: 0, onGround: false };
  const run = (h, near, s) => { for (let t = 0; t < s - 1e-9; t += dt) stepHand(h, null, dt, 0, 1, YOKE, near); return h; };
  const pulled = () => ({ pitch: 0.15, roll: 0.2 });
  const held = run(pulled(), low, 5);
  assert.equal(held.pitch, 0.15, "five seconds later the pull is where it was let go");
  assert.ok(Math.abs(held.roll) < 1e-3, "the roll stick centres as it always did");
  for (const [why, near] of [["on the wheels", { ...low, onGround: true }], ["power added", { ...low, throttle: HAND.hold.throttle + 0.01 }], ["above the flare", { ...low, agl: HAND.hold.agl + 0.1 }], ["no flare in this law", null]]) {
    assert.equal(handHolds(pulled(), near), false, why);
    const h = run(pulled(), near, HAND.centre.pitch);
    assert.ok(Math.abs(h.pitch - 0.15 * Math.exp(-1)) < 1e-3, `${why}: it relaxes over a second (${h.pitch})`);
  }
  assert.equal(handHolds({ pitch: -0.15, roll: 0 }, low), false, "a push is never held");
  // Leaving the flare: the relaxing starts from the held position, so the first tick moves it by a tick's worth.
  const h = run(pulled(), low, 2), before = h.pitch;
  stepHand(h, null, dt, 0, 1, YOKE, { ...low, throttle: 1 });
  assert.ok(before - h.pitch > 0 && before - h.pitch < 0.15 * dt / HAND.centre.pitch * 1.01, `no jump at the go-around: ${before} to ${h.pitch}`);
  assert.equal(run(h, { ...low, throttle: 1 }, 12).pitch, 0, "and it ends at zero: no pull is left in the climb");
});

test("a phone held upright: touch controls, the auto-rudder on, the trim rocker and the brake on the glass", { skip }, () => {
  fresh();
  assert.equal(sim.hands(), "touch");
  assert.equal(controls().assist.on, true, "no pedals on a phone: the auto-rudder flies them");
  const trim0 = controls().flown.trim;
  $("trimUp").fire("pointerdown", { preventDefault() {} }); frames(30); $("trimUp").fire("pointerup", {}); frames(2);
  assert.ok(controls().flown.trim > trim0, "the rocker moves the trim");
  // A tap on the brake that begins and ends between two frames still brakes for a tick.
  $("brake").fire("pointerdown", { preventDefault() {} }); $("brake").fire("pointerup", {});
  frames(1, 100);
  assert.ok(sim.log().split("\n").filter((l) => l.startsWith("row ")).some((l) => Number(l.split(" ")[7]) > 0), "the tap is in the log");
  const t1 = controls().flown.trim; frames(20);
  assert.equal(controls().flown.trim, t1, "and stops when it is let go");
});

test("the stick on final: a full pull is a firm pull and not a snap, a small move is a small input, lifting centres", { skip }, () => {
  fresh();
  const kias = get("indicated_airspeed") / KT;
  assert.ok(kias > 55 && kias < 80, `on final at ${kias} kt`);
  // A small move: a quarter of the circle.
  down(); move(0, MOUSE.radius * 0.25); frames(30);
  const small = controls().flown.pitch;
  assert.ok(small > 0.01 && small < 0.12, `a quarter of the circle is ${small} of the stick`);
  // The full pull, as fast as a thumb can go: one event.
  move(0, MOUSE.radius);
  frames(1);
  assert.ok(controls().flown.pitch < 0.5, `one frame later the stick is on its way, not there: ${controls().flown.pitch}`);
  let g = 0, stickMax = 0;
  for (let i = 0; i < 60; i++) { frames(1); g = Math.max(g, -get("specific_force_z") / G); stickMax = Math.max(stickMax, controls().flown.pitch); }
  assert.ok(stickMax > 0.4 && stickMax <= 0.75, `a full pull at ${kias.toFixed(0)} kt is ${stickMax} of the stick`);
  if (process.env.SHOW) console.log({ kias, small, stickMax, g });
  assert.ok(g < 2.2, `a second of full pull on final peaks at ${g.toFixed(2)} g`);
  up(); frames(6);
  assert.ok(controls().flown.pitch > 0.8 * stickMax, "lifted, the stick does not jump");
  frames(54);
  assert.ok(controls().flown.pitch > 0.2 * stickMax && controls().flown.pitch < 0.5 * stickMax, "it relaxes over a second");
  frames(600);
  assert.equal(controls().flown.pitch, 0, "to the trimmed position");
});

test("at cruise speed the same thumb is gentler: the whole circle is less of the elevator", { skip }, () => {
  fresh();
  down(); move(0, MOUSE.radius); frames(40);
  const onFinal = controls().flown.pitch; up(); frames(60);
  // Dive to speed with the nose held down by trim-free push, then pull the full circle.
  down(); move(0, -MOUSE.radius * 0.7);
  for (let i = 0; i < 600 && get("indicated_airspeed") / KT < 115; i++) frames(1);
  up(); frames(30);
  const kias = get("indicated_airspeed") / KT;
  assert.ok(kias > 95, `dived to ${kias} kt`);
  down(); move(0, MOUSE.radius); frames(20);
  const fast = controls().flown.pitch; up();
  if (process.env.SHOW) console.log({ kias, fast, onFinal });
  assert.ok(fast < 0.7 * onFinal, `the full circle at ${kias.toFixed(0)} kt is ${fast}; on final it was ${onFinal}`);
});

test("no finger stays down across a hidden page or a lost window: stick, lever, brake and trim let go", { skip }, () => {
  fresh();
  down(); move(MOUSE.radius, 0); frames(30);
  assert.ok(controls().flown.roll > 0.3);
  $("brake").fire("pointerdown", { preventDefault() {} }); frames(2);
  assert.equal(controls().flown.brakeLeft, 1);
  document.visibilityState = "hidden"; documentEvent("visibilitychange"); document.visibilityState = "visible";
  frames(120);
  assert.equal(controls().flown.roll, 0, "the stick was let go though no pointerup came");
  assert.equal(controls().flown.brakeLeft, 0, "and the brake");
  // The finger is still on the glass and moves: it is no longer the stick's.
  move(-MOUSE.radius, 0); frames(10);
  assert.equal(controls().flown.roll, 0, "a move from the forgotten finger flies nothing");
  up();
  down(2); move(MOUSE.radius, 0, 2); frames(30);
  assert.ok(controls().flown.roll > 0.3, "a new touch is a new stick");
  windowEvent("blur"); frames(120);
  assert.equal(controls().flown.roll, 0, "blur lets go too");
  up(2);
});

test("a slow frame flies the same stick: a drag at 10 frames a second ends where it does at 60", { skip }, () => {
  const fly = (ms) => {
    fresh();
    down(); move(MOUSE.radius * 0.6, MOUSE.radius * 0.4);
    frames(Math.round(500 / ms), ms);
    const out = [controls().flown.roll, controls().flown.pitch];
    up(); frames(Math.round(400 / ms), ms);
    return [...out, controls().flown.roll, controls().flown.pitch];
  };
  const a = fly(1000 / 60), b = fly(100);
  for (let i = 0; i < 4; i++) assert.ok(Math.abs(a[i] - b[i]) < 0.03, `value ${i}: ${a[i]} at 60 frames a second, ${b[i]} at 10`);
});

// The flare a new pilot makes: over the numbers, power off and a pull to one place on the circle, held to the ground.
// (A fixed stick is a fixed trimmed speed, so this is not how a flare is flown well; it is what the law must forgive.)
// The same thumb, sideways, holds the runway's centreline to the touchdown. Until 2026-12-12 it only held the wings
// level, in proportion: that left two degrees of left bank standing, the flight turned 0.6 degrees a second, and every
// flare here touched down some 800 ft left of the centreline, 16 degrees off the runway's heading, on rising ground
// that cut the float short (half the circle from 15 ft: 1.5 m/s there, 2.2 m/s on the runway, which falls away).
const DEG = Math.PI / 180, clamp = (x, m) => Math.max(-m, Math.min(m, x));
function flare(frac, wheels, lift = Infinity) {
  const pull1 = typeof frac === "function" ? frac() : null;
  sim.start("final", 900);
  if (sim.paused()) press("Space");
  frames(2); down();
  const out = { balloon: 0, sink: null, status: 0 }, heading0 = get("heading");
  let t0 = null, agl0 = 0, i = 0, pull = 0;
  for (; i < 60 * 90 && get("status") === 0; i++) {
    const agl = get("agl") - 1.3;                       // the wheels are 1.3 m under the reference point
    if (t0 === null && agl < wheels) { t0 = i; agl0 = agl; sim.input.throttle = 0; }
    // The thumb takes 0.4 s to get there; one that feels for the runway moves no faster.
    if (t0 !== null) pull = pull1 ? pull + clamp(pull1(agl, -get("vertical_speed"), get("pitch") / DEG) - pull, 1 / 24) : frac * Math.min(1, (i - t0) / 24);
    if (t0 !== null) out.balloon = Math.max(out.balloon, agl - agl0);
    if (t0 !== null && get("contacts") !== 0) { out.sink = -get("vertical_speed"); out.pitch = get("pitch") / DEG; out.across = get("runway_across"); break; }
    if (t0 !== null && i - t0 >= lift * 60) { if (!out.lifted) { out.lifted = true; up(); } }   // the thumb comes off the glass
    else {
      // A bank toward the heading and the line the flight began on (runway_across: metres right of it), and the thumb
      // toward that bank: past the circle's dead centre by a tenth, then in proportion.
      const bank = clamp(-0.004 * get("runway_across") - 1.5 * (get("heading") - heading0), 0.15), e = bank - get("roll");
      move(clamp(0.1 * Math.sign(e) + 4 * e, 0.5) * MOUSE.radius, pull * MOUSE.radius);
    }
    frames(1);
  }
  out.kias = get("indicated_airspeed") / KT;
  // The next five seconds: the wheel that touched first, the touchdown as the page words it once the aircraft is down
  // (hud-status.js: its key is td:<fpm>:<ft past the threshold>), and how high a skip off the nose wheel carries it.
  out.first = readSystems(sim.core.snapshot(), sim.core.schema).touchdown?.first ?? null; out.hop = 0;
  const base = get("agl");
  for (let k = 0; k < 300 && get("status") === 0; k++) {
    frames(1);
    if (get("contacts") === 0) out.hop = Math.max(out.hop, get("agl") - base);
    const said = out.fpm === undefined && sim.annunciations().find((w) => w.startsWith("td:"));
    if (said) { out.fpm = Number(said.split(":")[1]); out.inFt = Number(said.split(":")[2]); }
  }
  up();
  return { ...out, status: sim.core.statusLabel(get("status")) };
}
// A thumb that keeps feeling for the runway: it raises the nose while the sink is more than a quarter of a metre a second
// and a third of the height, holds off near the ground until the nose is past where the nose wheel hangs level with the
// main ones (4.3 degrees), and eases against the pitch rate.
const feeling = () => {
  let want = null, was = 0;
  return (agl, sink, pitch) => {
    if (want === null) { want = pitch; was = pitch; }
    const rate = (pitch - was) * 60; was = pitch;
    want = Math.max(-5, Math.min(6.5, want + 5 / 60 * (sink - 0.35 * Math.max(agl, 0) - 0.25)));
    if (agl < 1.5 && sink > 0.1) want = Math.max(want, Math.min(5.5, pitch + 1));
    return Math.max(0, Math.min(1, 0.3 + 0.03 * want + 0.12 * (want - pitch) - 0.08 * rate));
  };
};
const mains = (r) => r.first === "left" || r.first === "right";
const row = (r) => `balloon ${r.balloon.toFixed(2)} m | ${r.sink?.toFixed(2)} m/s, ${r.fpm} fpm | ${r.kias.toFixed(0)} kt | pitch ${r.pitch?.toFixed(1)} | ${r.first} first, hop ${r.hop.toFixed(2)} m | ${r.across?.toFixed(1)} m right of the centreline, ${r.inFt} ft in | ${r.status}`;
const show = (...a) => { if (process.env.SHOW) console.log(...a); };
// Each flare is flown once, whichever test asks first: the tests below compare one with another.
const flown = new Map(), fly1 = (frac, wheels, lift = Infinity) => { const k = `${frac} ${wheels} ${lift}`; if (!flown.has(k)) flown.set(k, flare(frac, wheels, lift)); return flown.get(k); };
const HEIGHTS = [[3.2, "10 ft"], [4.7, "15 ft"]];

// A thumb lifted a second into a flare from 15 ft, and a second after that the lever to full: a go-around, with no
// thumb on the glass afterwards (so nobody flies the climb: what is asked is what the stick does, and that it climbs).
function goAround(frac = 0.5, wheels = 4.7) {
  sim.start("final", 900);
  if (sim.paused()) press("Space");
  frames(2); down();
  const heading0 = get("heading"), out = { stickAtPower: 0, stickAfter: [], low: Infinity, high: 0, pitchMax: -9, kiasMin: 999, touched: false };
  let t0 = null, power = null;
  for (let i = 0; i < 60 * 90 && get("status") === 0; i++) {
    const agl = get("agl") - 1.3;
    if (t0 === null && agl < wheels) { t0 = i; sim.input.throttle = 0; }
    if (t0 !== null && i - t0 === 60) up();
    if (t0 !== null && i - t0 === 120) { power = i; sim.input.throttle = 1; out.stickAtPower = controls().flown.pitch; }
    if (t0 === null || i - t0 < 60) {
      const bank = clamp(-0.004 * get("runway_across") - 1.5 * (get("heading") - heading0), 0.15), e = bank - get("roll");
      move(clamp(0.1 * Math.sign(e) + 4 * e, 0.5) * MOUSE.radius, t0 === null ? 0 : frac * Math.min(1, (i - t0) / 24) * MOUSE.radius);
    }
    if (power !== null) {
      out.low = Math.min(out.low, agl); out.high = Math.max(out.high, agl); out.pitchMax = Math.max(out.pitchMax, get("pitch") / DEG); out.kiasMin = Math.min(out.kiasMin, get("indicated_airspeed") / KT);
      out.touched ||= get("contacts") !== 0;
      if ((i - power) % 60 === 0) out.stickAfter.push(controls().flown.pitch);
      if (i - power >= 600) break;
    }
    frames(1);
  }
  return { ...out, status: sim.core.statusLabel(get("status")) };
}

// MEASURED 2026-12-12 on core d427253a (the flap on its real span), on the runway, HAND.throw.pitch 0.75,
// HAND.centre.pitch 1.0 and HAND.hold { agl 10, throttle 0.1 } (lab notebook gradsim-touch-retune-2026-12-12):
//   no flare arrives at 3.3 (10 ft) and 3.8 m/s (15 ft), nose wheel first at -4 to -5 degrees; a third of the circle at
//   2.4 and 2.7, still nose wheel first; 0.4 at 1.9 and 2.2; half at 1.1 and 2.2, on the main wheels. No balloon.
//   The thumb lifted 1, 2, 3 s into half the circle: 1.2, 1.1, 1.1 m/s from 10 ft and 2.3, 2.3, 2.3 from 15 ft, main
//   wheels first (without the hold: 2.1, 1.7, 1.2 and 3.2, 3.4, 3.3 with the nose at -4 degrees).
// MEASURED AGAIN 2026-12-12 on core a21aadbe (the propeller's jet on the tailplane by NACA Report 941). At throw 0.75
// the 15 ft flare had moved: half the circle 2.49 m/s at 54 kt, and 0.6 of it a 4.16 m balloon, 5.20 m/s, propeller
// strike, gear collapsed (the last assertion of the first test failed). HAND.throw.pitch is 0.70 for that, and the
// figures beside the bounds are that core's at 0.70 (lab notebook gradsim-aft-stick-2026-12-12, "Touch flare"):
//   no flare 3.14 and 3.71 m/s; a third of the circle 2.31 and 2.59; 0.4 at 1.84 and 2.12; half at 1.08 and 2.12 on
//   the main wheels. Lifted at 1, 2, 3 s: 1.19, 1.13, 1.08 and 2.23, 2.33, 2.30. No bound was changed.
// MEASURED AGAIN 2026-12-24 (the flaps' downwash on the tail), HAND.throw.pitch 0.64: no flare 3.34 and 3.71 m/s; a third
// of the circle 2.69 and 2.67; half at 1.79 and 2.28. Flaps down the nose now wants more pull, so the thumb that feels
// for the runway raises it 5 degrees a second per m/s of sink (it was 3: from 20 ft it touched flat at 61 kt and skipped),
// and only while it is still sinking. No bound was changed.
// TO MEASURE AGAIN (a new core): SHOW=1 node --test test/flight-page-touch.test.mjs prints every row below; the
// bounds are the numbers in BOUND. The sweeps the values were chosen from are the notebook's flare.mjs.
const BOUND = {
  balloon: 0.15,                       // m above the height the flare began at
  across: 15,                          // m from the centreline (the runway is 150 ft wide: 22.9 m a side)
  hop: 1.0,                            // m a skip off the nose wheel may carry it (measured 0.8 at most)
  felt: 1.4,                           // m/s, a thumb that feels for the runway
  softer: 0.4,                         // m/s: a third and more of the circle lands this much softer than no flare (least measured: 0.83)
  half: { 3.2: 1.8, 4.7: 2.6 },        // m/s, half the circle held (measured 1.08 and 2.12; from 15 ft no throw does better than 1.8)
  halfPitch: -1,                       // degrees at touchdown, half the circle (measured +2.0 and +0.3)
  lifted: 0.3,                         // m/s harder than the same flare held, at most (measured +0.11 from 10 ft, +0.21 from 15 ft)
  liftedPitch: -1,                     // degrees (measured +1.7 to +2.0 from 10 ft, -0.4 to -0.2 from 15 ft)
  inFt: [500, 3000],                   // the touchdown line's "ft in": past the threshold, from the 900 m start (measured 1220 to 1640)
};

test("a new pilot's flare: a third to half of the circle held from 10 or 15 ft lands whole on the runway, softer than none, without a balloon", { skip }, () => {
  for (const [wheels, name] of HEIGHTS) {
    const none = fly1(0, wheels);
    show(`no flare from ${name}: ${row(none)}`);
    assert.ok(none.sink > 2.5 && Math.abs(none.across) < BOUND.across, `with no flare from ${name} it arrives on the runway at the idle glide's sink: ${row(none)}`);
    for (const frac of [0.33, 0.4, 0.5]) {
      const r = fly1(frac, wheels), what = `${frac} of the circle from ${name}: ${row(r)}`;
      show(what);
      assert.equal(r.status, "Flying", what);
      assert.ok(Math.abs(r.across) < BOUND.across, `on the runway: ${what}`);
      assert.ok(r.inFt > BOUND.inFt[0] && r.inFt < BOUND.inFt[1], `the page says how far past the threshold, not how far from where the flight began: ${what}`);
      assert.ok(r.balloon < BOUND.balloon && r.hop < BOUND.hop, what);
      assert.ok(r.sink !== null && r.sink < none.sink - BOUND.softer, `softer than no flare (${none.sink.toFixed(2)} m/s): ${what}`);
      if (frac === 0.5) assert.ok(r.sink < BOUND.half[wheels] && r.pitch > BOUND.halfPitch, `half the circle is a flare: ${what}`);
      // The nose wheel hangs level with the main ones at 4.3 degrees nose up, and no fixed pull holds this aeroplane there.
      assert.ok(r.pitch < 3 && r.first === "nose", `a flat arrival is on the nose wheel: ${what}`);
    }
  }
  // Past that the aircraft, not the law, has the say: 0.6 held from 15 ft balloons 3.4 m and comes down on
  // the nose wheel at 5.0 m/s (980 ft/min), nose down. That breaks it; standing level, the gear took the same arrival (4.95 m/s).
  const far = fly1(0.6, 4.7);
  show(`0.6 of the circle from 15 ft: ${row(far)}`);
  assert.ok(far.sink > 4.5 && far.status === "Landing gear collapsed", row(far));
});

test("a thumb that keeps feeling for the runway holds the nose off and lands on the main wheels, softly, without a skip", { skip }, () => {
  for (const [wheels, name] of [...HEIGHTS, [6.2, "20 ft"]]) {
    const r = fly1(feeling, wheels), what = `feeling for the runway from ${name}: ${row(r)}`;
    show(what);
    assert.equal(r.status, "Flying", what);
    assert.ok(mains(r) && r.pitch > 4 && r.sink < BOUND.felt && r.balloon < BOUND.balloon && r.hop < 0.1, what);
    assert.ok(Math.abs(r.across) < BOUND.across, what);
  }
});

test("the thumb lifted in the flare: the pull stays, and the landing is the held flare's (as soft, on the centreline, no balloon)", { skip }, () => {
  for (const [wheels, name] of HEIGHTS) {
    const held = fly1(0.5, wheels);
    for (const lift of [1, 2, 3]) {
      const r = fly1(0.5, wheels, lift), what = `half the circle from ${name}, let go after ${lift} s: ${row(r)} (held: ${held.sink.toFixed(2)} m/s)`;
      show(what);
      assert.equal(r.status, "Flying", what);
      assert.ok(r.balloon < BOUND.balloon && Math.abs(r.across) < BOUND.across && r.hop < BOUND.hop, what);
      assert.ok(r.sink !== null && r.sink < held.sink + BOUND.lifted, `no harder than the held flare by more than ${BOUND.lifted} m/s: ${what}`);
      assert.ok(r.pitch > BOUND.liftedPitch, `the nose is not dropped: ${what}`);
    }
  }
});

test("a go-around after the thumb was lifted in the flare: with the power the held pull relaxes; none is left in the climb", { skip }, () => {
  const r = goAround(), plain = goAround(0, 12);         // from 12 m, so that it does not touch: down on the runway it is another manoeuvre
  show("go-around (half the circle from 15 ft, let go at 1 s, full power at 2 s):", JSON.stringify(r));
  show("the same from 12 m with no pull at all:", JSON.stringify(plain));
  assert.ok(r.stickAtPower > 0.1, `the pull was held until the power came: ${r.stickAtPower}`);
  assert.ok(r.stickAfter[1] < 0.5 * r.stickAtPower && r.stickAfter[3] < 0.06 * r.stickAtPower, `a second later under half of it, three seconds later a twentieth: ${r.stickAfter}`);
  assert.equal(r.stickAfter[8], 0, "and then none");
  assert.equal(r.status, "Flying");
  // MEASURED (core a21aadbe, throw 0.70): it does not touch (lowest 2.6 m), climbs to 34 m with nobody flying, nose at
  // most 13.9 degrees, least 55 KIAS. That nose and that speed are the aircraft's at full power on the approach trim:
  // with no pull at all before the power (it lands, and goes) 15.4 degrees and 54 KIAS. The pull that was held adds
  // nothing to them. (On d427253a at 0.75: 2.7 m, 37 m, 15.7 degrees and 51 KIAS; without the pull 17.1 and 51.)
  // On b9b5e862 (fd-highalpha ecbc82c, 2026-12-13; throw 0.62): nose at most 15.6 and least 51 KIAS, against 16.8 and 55
  // with no pull. The least speed with the pull, by core: a21aadbe 55/54, d427253a 51/51, b9b5e862 51/55. The 4 kt is the
  // held pull's second of relaxing at full power: released at once it passes, but any release faster than a second
  // fails the hand's law ("power added: it relaxes over a second"). The bound is 4 kt (it was 3), by the coordinator's
  // decision of 13 December 2026: accept the knot, with this history recorded.
  // The flight without the pull used to start at 15 ft too: it landed, and went. Standing 5 degrees nose up it lands on
  // its nose wheel, skips and stays on the runway, so it now adds the power from 12 m and never touches.
  assert.ok(r.high > 15, `it climbs away: ${r.high.toFixed(0)} m within ten seconds`);
  assert.ok(r.pitchMax < plain.pitchMax + 2 && r.kiasMin > plain.kiasMin - 4, `no pull is left to stall it: nose at most ${r.pitchMax.toFixed(1)} degrees and least ${r.kiasMin.toFixed(0)} KIAS; with no pull before the power ${plain.pitchMax.toFixed(1)} and ${plain.kiasMin.toFixed(0)}`);
});
