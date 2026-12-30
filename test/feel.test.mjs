// What the pilot feels and hears (web/feel.js, web/sound.js): the head's motion, the chase camera in trail, the
// landing's verdict, and the sound's voices as functions of the flight. None of it is the simulation: every number
// here is CHOSEN to be noticed and not to intrude, and none has been seen or heard by a person (12 December 2026).
import { test } from "node:test";
import assert from "node:assert/strict";
import { HEAD, createHead, headTouchdown, headCrash, stepHead, applyHead, CHASE, createChase, stepChase, SINK_GRADES, gradeLanding } from "../web/feel.js";
import { viewCamera } from "../web/camera.js";
import { engineVoice, slipGain, groundVoice, touchdownVoice, buffetGain, masterGain, createSound } from "../web/sound.js";

const DEG = Math.PI / 180, G = 9.80665;
const level = { ax: 0, ay: 0, az: -G, pitchRate: 0, rollRate: 0, buffet: 0, onGround: false, groundSpeed: 0 };
const run = (h, s, seconds, scale = 1, each = null) => { let o; for (let i = 0; i < seconds * 60; i++) { o = stepHead(h, s, 1 / 60, scale); each?.(o, (i + 1) / 60); } return o; };

test("the head is still in steady level flight, sinks a little under g, and is left behind by a pitch or roll rate", () => {
  const h = createHead();
  const o = run(h, level, 2);
  assert.deepEqual([o.x, o.y, o.z, o.pitch, o.roll], [0, 0, 0, 0, 0], "1 g, no rates: nothing");
  const pull = run(h, { ...level, az: -2 * G }, 2);
  assert.ok(pull.z > 0.01 && pull.z <= HEAD.limit, `2 g presses the head down by centimetres, not more (${pull.z})`);
  const back = run(createHead(), { ...level, ax: 3 }, 2);
  assert.ok(back.x < -0.005 && back.x > -HEAD.limit, `an acceleration leaves it behind (${back.x})`);
  const rolling = run(createHead(), { ...level, rollRate: 25 * DEG }, 1);
  assert.ok(rolling.roll < -0.3 * DEG && rolling.roll >= -HEAD.lagLimit, `rolling right at 25 deg/s the view lags left, by under ${HEAD.lagLimit / DEG} deg (${rolling.roll / DEG})`);
  const pitching = run(createHead(), { ...level, pitchRate: 8 * DEG }, 1);
  assert.ok(pitching.pitch < -0.1 * DEG && pitching.pitch >= -HEAD.lagLimit, `pitching up the view lags down (${pitching.pitch / DEG})`);
  const after = run(h, level, 3);
  assert.ok(Math.abs(after.z) < 1e-4, "and it comes back");
});

test("a touchdown compresses and nods the head in proportion to the sink, visibly between 0.2 and 0.5 s, and is gone in two seconds", () => {
  const peak = (sink) => { const h = createHead(); headTouchdown(h, sink); let z = 0, nod = 0, at = [], mid = 0; run(h, { ...level, onGround: true }, 2.5, 1, (o, t) => { if (o.z > z) { z = o.z; at[0] = t; } nod = Math.min(nod, o.pitch); if (t >= 0.2 && t <= 0.5) mid = Math.max(mid, Math.abs(o.z), Math.abs(o.pitch)); }); return { z, nod, t: at[0], mid, end: h.out }; };
  const soft = peak(0.5), firm = peak(2.5), wreck = peak(20);
  assert.ok(soft.z > 0.001 && soft.z < 0.006, `100 ft/min is millimetres (${soft.z})`);
  assert.ok(firm.z > 3 * soft.z && firm.z < 0.03, `500 ft/min is several times that (${firm.z})`);
  assert.ok(firm.t > 0.04 && firm.t < 0.2, `the compression peaks within a fifth of a second (${firm.t})`);
  assert.ok(firm.nod < -0.5 * DEG && firm.nod > -2.5 * DEG, `with a nod of a degree or so (${firm.nod / DEG})`);
  assert.ok(soft.mid > 0 && firm.mid > 0, "the offset is not zero between 0.2 and 0.5 s after the wheels touch");
  assert.ok(wreck.z <= HEAD.touch.maxDrop && wreck.nod >= -HEAD.touch.maxNod - 1e-9, "and it is bounded whatever the sink");
  assert.ok(Math.abs(firm.end.z) < 2e-4 && Math.abs(firm.end.pitch) < 0.02 * DEG, "it has settled 2.5 s later");
});

test("buffet and the ground shake the head a little, grass more than a runway; the crash throws it; and motion off is no motion", () => {
  const amp = (s, seconds = 2) => { const h = createHead(); let lo = 0, hi = 0; run(h, s, seconds, 1, (o) => { lo = Math.min(lo, o.z); hi = Math.max(hi, o.z); }); return hi - lo; };
  const buffet = amp({ ...level, buffet: 1 }), paved = amp({ ...level, onGround: true, groundSpeed: 25, paved: true }), grass = amp({ ...level, onGround: true, groundSpeed: 25, paved: false });
  assert.ok(buffet > 0.002 && buffet < 0.012, `full buffet is millimetres (${buffet})`);
  assert.ok(paved > 0.0005 && paved < 0.005, `the runway under the wheels is felt (${paved})`);
  assert.ok(grass > 2 * paved, `grass is rougher (${grass})`);
  assert.equal(amp({ ...level, onGround: true, groundSpeed: 0 }), 0, "parked, nothing");
  const h = createHead(); headCrash(h);
  let fwd = 0; run(h, { onGround: true, groundSpeed: 0 }, 0.5, 1, (o) => { fwd = Math.max(fwd, o.x); });
  assert.ok(fwd > 0.03 && fwd < 0.12, `the crash throws the head forward against the straps (${fwd})`);
  const still = run(h, { onGround: true, groundSpeed: 0 }, 4);
  assert.ok(Math.abs(still.x) < 1e-3 && Math.abs(still.z) < 1e-3, "and the wreck is still");
  const off = createHead(); headTouchdown(off, 3); headCrash(off);
  assert.deepEqual({ ...stepHead(off, { ...level, buffet: 1 }, 1 / 60, 0) }, { x: 0, y: 0, z: 0, pitch: 0, roll: 0 }, "with motion off the head does not move at all");
  const half = createHead(), full = createHead(); headTouchdown(half, 2); headTouchdown(full, 2);
  near(stepHead(half, level, 1 / 60, 0.5).z, 0.5 * stepHead(full, level, 1 / 60, 1).z, 1e-12, "reduced is half");
});
const near = (a, b, tol, what) => assert.ok(Math.abs(a - b) <= tol, `${what}: ${a} is not within ${tol} of ${b}`);

test("the head's motion moves the camera by what it says and leaves it orthonormal", () => {
  const body = { eye: new Float64Array([0, 0, -1]), fwd: new Float64Array([1, 0, 0]), right: new Float64Array([0, 1, 0]), down: new Float64Array([0, 0, 1]) };
  const cam = { eye: Float64Array.from(body.eye), fwd: Float64Array.from(body.fwd), right: Float64Array.from(body.right), down: Float64Array.from(body.down) };
  applyHead(cam, body, { x: 0.01, y: -0.002, z: 0.02, pitch: 1 * DEG, roll: 0.5 * DEG });
  near(cam.eye[0], 0.01, 1e-12, "forward"); near(cam.eye[1], -0.002, 1e-12, "right"); near(cam.eye[2], -0.98, 1e-12, "down");
  near(Math.asin(-cam.fwd[2]) / DEG, 1, 0.01, "the view pitches up a degree");
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  for (const [a, b] of [[cam.fwd, cam.right], [cam.fwd, cam.down], [cam.right, cam.down]]) assert.ok(Math.abs(dot(a, b)) < 2e-4, "axes stay square");
  for (const v of [cam.fwd, cam.right, cam.down]) near(Math.hypot(...v), 1, 1e-12, "unit length");
});

test("the chase camera turns after the aircraft, banks part of the way with it, and with motion off is the rigid camera", () => {
  const c = createChase();
  let o = stepChase(c, { heading: 1, roll: 0, ax: 0, fpa: 0 }, 1 / 60);
  assert.deepEqual({ ...o }, { heading: 1, bank: 0, back: 0, up: 0 }, "it starts behind the aircraft");
  // A turn to the right at 10 deg/s with 30 degrees of bank.
  let heading = 1;
  for (let i = 0; i < 300; i++) { heading += 10 * DEG / 60; o = stepChase(c, { heading, roll: 30 * DEG, ax: 0, fpa: 0 }, 1 / 60); }
  const lag = (heading - o.heading) / DEG;
  near(lag, 10 * CHASE.turn, 0.3, "in a steady turn the camera trails by the turn rate times its time constant");
  near(o.bank / DEG, 30 * CHASE.bank, 0.2, "and has a share of the bank");
  for (let i = 0; i < 300; i++) o = stepChase(c, { heading, roll: 0, ax: 0, fpa: 0 }, 1 / 60);
  near(o.heading, heading, 1e-3, "rolled out, it comes back behind"); near(o.bank, 0, 1e-3, "level");
  for (let i = 0; i < 120; i++) o = stepChase(c, { heading, roll: 0, ax: 3, fpa: 5 * DEG }, 1 / 60);
  assert.ok(o.back > 0.5 && o.back <= CHASE.surgeLimit, `an acceleration leaves it behind a little (${o.back} m)`);
  assert.ok(o.up < -0.3, `and a climb is seen from a little below (${o.up} m)`);
  const rigid = stepChase(c, { heading: heading + 1, roll: 0.5, ax: 3, fpa: 0.1 }, 1 / 60, 0);
  assert.deepEqual({ ...rigid }, { heading: heading + 1, bank: 0, back: 0, up: 0 }, "motion off: the rigid camera");
  // The camera itself: without `view.chase` it is as it was; with it, it stands behind the trail heading, banked.
  const body = { eye: new Float64Array([0, 0, -100]), fwd: new Float64Array([1, 0, 0]), right: new Float64Array([0, 1, 0]), down: new Float64Array([0, 0, 1]) };
  const mk = () => ({ eye: new Float64Array(3), fwd: new Float64Array(3), right: new Float64Array(3), down: new Float64Array(3) });
  const plain = viewCamera(body, { mode: "chase", yaw: 0, pitch: 0 }, mk()) ?? null, a = mk(), b = mk();
  viewCamera(body, { mode: "chase", yaw: 0, pitch: 0 }, a);
  viewCamera(body, { mode: "chase", yaw: 0, pitch: 0, chase: { heading: 0, bank: 0, back: 0, up: 0 } }, b);
  for (const k of ["eye", "fwd", "right", "down"]) for (let i = 0; i < 3; i++) near(b[k][i], a[k][i], 1e-9, `a camera in trail with no lag is the rigid one (${k}[${i}])`);
  viewCamera(body, { mode: "chase", yaw: 0, pitch: 0, chase: { heading: -10 * DEG, bank: 10 * DEG, back: 0, up: 0 } }, b);
  assert.ok(b.eye[1] > a.eye[1] + 1, `trailing a right turn, the camera stands to the right of the tail, inside the turn's past (${b.eye[1]})`);
  assert.ok(Math.abs(b.right[2]) > 0.1, "and its horizon is banked");
  void plain;
});

test("the landing's verdict: a word for the sink, where it was, and what to do better", () => {
  const rw = { lengthFt: 6500, widthFt: 150 }, td = { sinkFpm: 80, groundKt: 48, alongFt: 900, acrossFt: 1, pitchDeg: 5, bankDeg: 0, driftKt: 0, first: "both" };
  const g = gradeLanding(td, rw);
  assert.deepEqual(g, { title: "Greased it", level: "good", sink: "80 ft/min", where: "900 ft past the threshold, on the centreline", speed: "48 kt", notes: [] });
  assert.deepEqual(SINK_GRADES.map((r) => r[1]), ["Greased it", "Smooth", "Good", "Firm", "Hard", "Very hard"]);
  assert.equal(gradeLanding({ ...td, sinkFpm: 150 }, rw).title, "Smooth");
  assert.equal(gradeLanding({ ...td, sinkFpm: 300 }, rw).title, "Good");
  assert.deepEqual([gradeLanding({ ...td, sinkFpm: 450 }, rw).title, gradeLanding({ ...td, sinkFpm: 450 }, rw).level], ["Firm", "fair"]);
  assert.deepEqual([gradeLanding({ ...td, sinkFpm: 600 }, rw).title, gradeLanding({ ...td, sinkFpm: 600 }, rw).level], ["Hard", "poor"]);
  const wreck = gradeLanding({ ...td, sinkFpm: 900 }, rw);
  assert.equal(wreck.title, "Very hard"); assert.equal(wreck.notes[0], "Have the gear looked at");
  const left = gradeLanding({ ...td, acrossFt: -42 }, rw);
  assert.equal(left.where, "900 ft past the threshold, 42 ft left of the centreline"); assert.deepEqual(left.notes, ["Well off the centreline"]); assert.equal(left.level, "fair");
  assert.equal(gradeLanding({ ...td, alongFt: -200 }, rw).level, "poor"); assert.equal(gradeLanding({ ...td, alongFt: -200 }, rw).where, "200 ft short of the threshold");
  assert.deepEqual(gradeLanding({ ...td, alongFt: 4000 }, rw).notes, ["Long: more than half the runway behind you"]);
  assert.equal(gradeLanding({ ...td, acrossFt: 90 }, rw).where, "Off the side: 90 ft right of the centreline");
  assert.equal(gradeLanding(td, null).where, "Off the runway"); assert.equal(gradeLanding(td, null).level, "fair");
  assert.equal(gradeLanding({ ...td, first: "nose", sinkFpm: 400 }, rw).title, "Nose-wheel landing");
  assert.deepEqual(gradeLanding({ ...td, pitchDeg: 0 }, rw).notes, ["Flat: a little more flare"]);
  assert.deepEqual(gradeLanding(td, rw, 2).notes, ["Bounced 2 times"]); assert.equal(gradeLanding(td, rw, 1).level, "fair");
  assert.equal(gradeLanding({ ...td, driftKt: 8 }, rw).notes[0], "Drifting 8 kt sideways");
});

test("the sound's voices follow the flight: the engine its speed and load, the wheels the ground, the thump the sink", () => {
  const idle = engineVoice(700, 0.05), full = engineVoice(2500, 1), closed = engineVoice(2500, 0.1);
  near(full.hz, 2500 / 60 * 2, 1e-9, "two firings a revolution");
  assert.ok(full.gain > 1.8 * idle.gain && full.gain <= 0.3, `full power is louder than idle (${idle.gain}, ${full.gain})`);
  assert.ok(closed.gain < full.gain && closed.cutoff < 0.5 * full.cutoff, "the same speed with the throttle closed is quieter and duller");
  assert.deepEqual(engineVoice(0, 1), { hz: 0, gain: 0, cutoff: 2280, prop: 0 }, "a stopped engine is silent");
  assert.equal(slipGain(0, 100), 0); assert.ok(slipGain(10, 100) > slipGain(5, 100) && slipGain(10, 60) < slipGain(10, 100) && slipGain(90, 300) <= 0.12, "a slip is heard, more with speed");
  assert.deepEqual(groundVoice(false, 60), { rumble: 0, cutoff: 60, rattle: 0 }, "nothing in the air");
  assert.equal(groundVoice(true, 0).rumble, 0, "nothing at rest");
  const slow = groundVoice(true, 10), fast = groundVoice(true, 50), grass = groundVoice(true, 50, false);
  assert.ok(fast.rumble > slow.rumble && fast.cutoff > slow.cutoff && fast.rattle > slow.rattle, "the rumble grows and rises with speed");
  assert.ok(grass.rumble > 1.5 * fast.rumble && grass.cutoff < fast.cutoff && grass.rumble <= 0.25, "grass is louder and lower");
  const soft = touchdownVoice(80, 50), hard = touchdownVoice(700, 50);
  assert.ok(soft.thump > 0.1 && soft.thump < 0.3 && hard.thump === 1, `the thump is the sink's (${soft.thump}, ${hard.thump})`);
  assert.ok(soft.chirp > 0.2 && hard.chirp > soft.chirp, "the tyres chirp, more on a firm one");
  assert.equal(touchdownVoice(300, 10).chirp, 0, "no chirp at a walking pace");
  assert.deepEqual([buffetGain(0), buffetGain(1), buffetGain(7)], [0, 0.2, 0.2]);
  assert.deepEqual([masterGain(1, false), masterGain(0.5, false), masterGain(0.7, true), masterGain(0, false)], [1, 0.25, 0, 0]);
  // Where there is no AudioContext (this node), the sound is inert and says so.
  const s = createSound({ volume: 0.4, muted: true });
  s.step(2400, 100, 0, false, false, { load: 1 });
  assert.equal(s.touchdown(300, 50), null); assert.equal(s.crash(80), null);
  assert.equal(s.volume(), 0.4); assert.equal(s.mute(), true); assert.equal(s.levels(), null); assert.deepEqual(s.events(), []);
  assert.equal(s.volume(0.9), 0.9); assert.equal(s.mute(false), false);
});

test("a pause leaves the head and the chase camera where they are: no jump in the frame it draws, and none on resuming", () => {
  const turning = { ax: 1, ay: 0.5, az: -14, pitchRate: 0.2, rollRate: 0.4, onGround: false, groundSpeed: 45 }, h = createHead();
  const flown = { ...run(h, turning, 1) };
  assert.ok(Math.abs(flown.z) > 1e-3 && Math.abs(flown.pitch) > 1e-3, "the turn moves the head");
  for (let k = 0; k < 3; k++) assert.deepEqual({ ...stepHead(h, turning, 0) }, flown, "paused");
  const next = stepHead(h, turning, 1 / 60);
  for (const k of ["x", "y", "z", "pitch", "roll"]) near(next[k], flown[k], 5e-4, `${k} goes on from there`);
  assert.deepEqual({ ...stepHead(h, turning, 0, 0) }, { x: 0, y: 0, z: 0, pitch: 0, roll: 0 }, "motion turned off under a pause is off at once");
  const c = createChase(), banked = { heading: 1, roll: 0.7, ax: 2, fpa: 0.1 };
  let o; for (let k = 0; k < 60; k++) o = { ...stepChase(c, banked, 1 / 60) };
  assert.ok(Math.abs(o.bank) > 0.05);
  assert.deepEqual({ ...stepChase(c, banked, 0) }, o, "the chase camera too");
  assert.equal(stepChase(createChase(), banked, 0).heading, 1, "one that has not seen the aircraft yet starts behind it");
});
