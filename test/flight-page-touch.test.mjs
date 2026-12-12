// Flying with a finger on a phone held upright (390 x 844, a coarse pointer), through the real page code under node
// (test/support/page.mjs): the on-screen stick goes through the hand's law (pilot.js stepHand), the auto-rudder is
// on, the stick centres when the finger lifts, nothing stays held when the page is hidden, and a slow frame flies
// the same stick as a fast one.
import { test } from "node:test";
import assert from "node:assert/strict";
import { supported, boot, frames, press, windowEvent, documentEvent, $ } from "./support/page.mjs";
import { MOUSE } from "../web/fly.js";
import { HAND, YOKE, createHand, stepHand, handCurve } from "../web/pilot.js";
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
  const slow = run(createHand(), { pitch: 1, roll: 1 }, 1);
  assert.ok(Math.abs(slow.pitch - P) < 0.001 && slow.roll > 0.999, "at and below rotation speed the whole circle is the hand's whole throw");
  const fast = run(createHand(), { pitch: 1, roll: 1 }, 1, 3);
  assert.ok(Math.abs(fast.pitch - P / 3) < 0.001 && Math.abs(fast.roll - Math.max(YOKE.roll.floor, 1 / 3)) < 0.001, `at three times that pressure: ${fast.pitch}, ${fast.roll}`);
  const floor = run(createHand(), { pitch: 1 }, 1, 100);
  assert.ok(Math.abs(floor.pitch - P * YOKE.pitch.floor) < 0.001, "never under the floor");
  // The circle's curve: soft at the centre, the whole throw at the edge.
  assert.ok(handCurve(0.25) < 0.13 && handCurve(1) === 1 && handCurve(-0.5) === -handCurve(0.5));
  // Following: 63 per cent after one time constant, whatever the step.
  for (const dt of [1 / 120, 1 / 60, 1 / 30]) {
    const h = run(createHand(), { pitch: 1 }, 0.1, 0, dt);
    assert.ok(Math.abs(h.pitch - P * (1 - Math.exp(-0.1 / HAND.follow))) < 1e-9, `after a tenth of a second at dt ${dt}: ${h.pitch}`);
  }
  const let_go = run(run(createHand(), { pitch: 1, roll: -1 }, 1), null, HAND.centre.pitch);
  assert.ok(Math.abs(let_go.pitch - P * Math.exp(-1)) < 0.02, "lifted, the pitch stick relaxes over a second");
  assert.ok(Math.abs(let_go.roll) < 0.01, "and the roll stick centres as the yoke does");
  const rest = run(let_go, null, 12);
  assert.deepEqual([rest.pitch, rest.roll], [0, 0], "and ends at zero exactly");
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
  sim.start("final", 900);
  if (sim.paused()) press("Space");
  frames(2); down();
  const out = { balloon: 0, sink: null, status: 0 }, heading0 = get("heading");
  let t0 = null, agl0 = 0, i = 0;
  for (; i < 60 * 90 && get("status") === 0; i++) {
    const agl = get("agl") - 1.3;                       // the wheels are 1.3 m under the reference point
    if (t0 === null && agl < wheels) { t0 = i; agl0 = agl; sim.input.throttle = 0; }
    const pull = t0 === null ? 0 : frac * Math.min(1, (i - t0) / 24);   // the thumb takes 0.4 s to get there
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
  frames(120); up();
  return { ...out, status: sim.core.statusLabel(get("status")) };
}

// MEASURED 2026-12-12 on core d427253a (the flap on its real span), on the runway, HAND.throw.pitch 0.75 and
// HAND.centre.pitch 1.0 as chosen on the core before it (lab notebook gradsim-touch-retune-2026-12-12): no flare
// arrives at 3.3 (10 ft) and 3.8 m/s (15 ft), nose wheel first at -4 to -5 degrees; a third of the circle at 2.4 and
// 2.7, still nose wheel first; 0.4 at 1.9 and 2.2; half at 1.1 and 2.2, on the main wheels. No balloon in any of them.
// The thumb lifted in a flare from 15 ft is NOT forgiven: the stick relaxes, the idle aircraft noses down to -4
// degrees and arrives at 3.1 to 3.4 m/s, little better than no flare (from 10 ft: 2.1, 1.7, 1.2). With relax times
// from 0.16 to 8 s the worst of the three is 3.7 down to 2.6 m/s: it is the trim at idle, not the hand's law.
test("a new pilot's flare: a third to half of the circle held from 10 or 15 ft lands on the runway without a balloon", { skip }, () => {
  const none = { 3.2: flare(0, 3.2), 4.7: flare(0, 4.7) };
  for (const wheels of [3.2, 4.7]) assert.ok(none[wheels].sink > 2.5 && Math.abs(none[wheels].across) < 15, `with no flare from ${wheels} m it arrives on the runway at the idle glide's sink: ${JSON.stringify(none[wheels])}`);
  for (const wheels of [3.2, 4.7]) for (const frac of [0.33, 0.4, 0.5]) {
    const r = flare(frac, wheels), what = `${frac} of the circle from ${wheels} m: balloon ${r.balloon.toFixed(2)} m, touchdown at ${r.sink?.toFixed(2)} m/s, ${r.kias.toFixed(0)} kt and ${r.pitch?.toFixed(1)} degrees, ${r.across?.toFixed(1)} m off the centreline, ${r.status}`;
    if (process.env.SHOW) console.log(what);
    assert.equal(r.status, "Flying", what);
    assert.ok(Math.abs(r.across) < 15, `on the runway (150 ft wide): ${what}`);
    assert.ok(r.balloon < 0.15, what);
    assert.ok(r.sink !== null && r.sink < none[wheels].sink - 0.4, `softer than no flare (${none[wheels].sink.toFixed(2)} m/s): ${what}`);
    // Half the circle is a flare: on the main wheels, and from 15 ft at the edge of the float (measured 2.15 m/s; the
    // least any throw from 0.55 to 1.0 gives there is 1.9).
    if (frac === 0.5) assert.ok(r.sink < (wheels < 4 ? 1.8 : 2.6) && r.pitch > -1, `half the circle is a flare: ${what}`);
  }
  // The thumb lifted in the flare: the stick relaxes and does not jump; the landing is whole and no harder than with
  // no flare at all. From 10 ft it is still a flare; from 15 ft the nose comes down (see above).
  for (const wheels of [3.2, 4.7]) for (const lift of [1, 2, 3]) {
    const r = flare(0.5, wheels, lift), what = `half the circle from ${wheels} m, let go after ${lift} s: touchdown at ${r.sink?.toFixed(2)} m/s and ${r.pitch?.toFixed(1)} degrees, ${r.status}`;
    if (process.env.SHOW) console.log(what);
    assert.equal(r.status, "Flying", what);
    assert.ok(r.balloon < 0.15 && r.sink !== null && r.sink < (wheels < 4 ? 2.6 : none[wheels].sink), what);
  }
  // Past that the aircraft, not the law, has the say: 0.6 held from 15 ft balloons 2.9 m and comes down at 4.7 m/s, whole.
  const far = flare(0.6, 4.7);
  if (process.env.SHOW) console.log("0.6:", far);
  assert.equal(far.status, "Flying", JSON.stringify(far));
});
