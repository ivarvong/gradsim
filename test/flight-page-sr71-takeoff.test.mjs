// The SR-71's take-off on the keys, through the real page code under node (test/support/page.mjs), as the briefing
// says and as sr71_browser_check.py flies it: full power on W, the nose-up key at rotation speed. The tail must not
// meet the runway whether the pilot lets go at 0.16 rad or holds the key until the wheels leave the ground, from
// 180 to 230 KIAS, at 60 frames per second and at 15; and the flight replays from its log.
import { test } from "node:test";
import assert from "node:assert/strict";
import { YOKES } from "../web/pilot.js";
import { supported, boot, frames, keyDown, keyUp, press } from "./support/page.mjs";

const skip = supported ? false : "this node cannot replace a module (module.registerHooks)";
const sim = supported ? await boot("?mode=flight&vehicle=sr71") : null;
const get = (name) => sim.core.get(name), KT = 0.514444;
// One frame, then the microtasks: the SAS law answers on one, as in a browser between the frame's callback and its paint.
const frame = async (ms) => { frames(1, ms); await new Promise((done) => setImmediate(done)); };

/** Brake release to five seconds after lift-off. `release`: let the key go when the pitch passes this (rad), or at lift-off. */
async function takeOff({ ms, rotate = 205, release = Infinity }) {
  sim.start("runway");
  if (sim.paused()) press("Space");            // the briefing is up on the first flight: Space is "fly"
  assert.equal(sim.paused(), false);
  const calls0 = sim.sr71().calls, tick0 = get("tick");
  keyDown("KeyW");
  while (sim.input.throttle < 1) await frame(ms);
  keyUp("KeyW");
  while (get("calibrated_airspeed") < rotate * KT && get("status") === 0) await frame(ms);
  keyDown("ArrowDown");
  const out = { ms, groundPitch: 0, stick: 0, lift: null };
  let held = true, limit = get("tick") + 120 * 30;
  while (get("status") === 0 && get("tick") < limit) {
    const air = get("contacts") === 0;
    if (held && (air || get("pitch") > release)) { keyUp("ArrowDown"); held = false; }
    if (!air) out.groundPitch = Math.max(out.groundPitch, get("pitch"));
    else if (!out.lift) { out.lift = { kias: get("calibrated_airspeed") / KT, pitch: get("pitch") }; limit = get("tick") + 120 * 5; }
    out.stick = Math.max(out.stick, sim.controls().yoke.pitch);
    await frame(ms);
  }
  if (held) keyUp("ArrowDown");
  return { ...out, status: get("status"), label: sim.core.statusLabel(get("status")), calls: sim.sr71().calls - calls0, ticks: get("tick") - tick0 };
}
const say = (r) => `${r.label}; most pitch on the ground ${r.groundPitch.toFixed(3)} rad, stick ${r.stick.toFixed(2)}, lift-off ${r.lift ? `${r.lift.kias.toFixed(0)} KIAS at ${r.lift.pitch.toFixed(3)} rad` : "never"}`;

const flights = {};
test("the check's take-off: the key from 205 KIAS until 0.16 rad or lift-off", { skip }, async () => {
  const r = flights.check = await takeOff({ ms: 1000 / 60, release: 0.16 });
  assert.equal(r.status, 0, say(r));
  assert.ok(r.lift && r.groundPitch < 0.19, say(r));
  assert.ok(r.stick <= YOKES.sr71.pitch.throw + 1e-9, "the key's throw is the SR-71's, not the stop");
  // The law is asked every fourth tick and answers before that tick is flown.
  assert.ok(Math.abs(r.calls - r.ticks / 4) <= 2, `${r.calls} SAS calls in ${r.ticks} ticks`);
  // And the flight replays from its log.
  sim.replay();
  for (let i = 0; i < 60 * 120 && sim.mode() !== "stopped"; i++) frames(1);
  assert.ok(sim.message().startsWith("Replay matched"), sim.message());
});

test("the key held until the wheels leave the ground, from 180, 205 and 230 KIAS", { skip }, async () => {
  for (const rotate of [180, 205, 230]) {
    const r = flights[rotate] = await takeOff({ ms: 1000 / 60, rotate });
    assert.equal(r.status, 0, `from ${rotate} KIAS: ${say(r)}`);
    assert.ok(r.lift && r.groundPitch < 0.195, `from ${rotate} KIAS: ${say(r)}`);
  }
});

test("the same take-off at 15 frames per second and at 10", { skip }, async () => {
  for (const fps of [15, 10]) {
    const r = await takeOff({ ms: 1000 / fps }), ref = flights[205];
    assert.equal(r.status, 0, `${fps} fps: ${say(r)}`);
    assert.ok(Math.abs(r.calls - r.ticks / 4) <= 2, `${fps} fps: ${r.calls} SAS calls in ${r.ticks} ticks: every fourth tick, whatever the frame rate`);
    assert.ok(r.groundPitch < 0.19 && Math.abs(r.groundPitch - ref.groundPitch) < 0.02, `${fps} fps: ${say(r)}; at 60: ${say(ref)}`);
    assert.ok(Math.abs(r.lift.kias - ref.lift.kias) < 3, `${fps} fps lifts off at ${r.lift.kias.toFixed(1)} KIAS, 60 fps at ${ref.lift.kias.toFixed(1)}`);
  }
});

test("at the full throw the same recipe strikes the tail: the throw is what holds it", { skip }, async () => {
  const kept = YOKES.sr71.pitch.throw;
  YOKES.sr71.pitch.throw = 1;
  try {
    const r = await takeOff({ ms: 1000 / 60, release: 0.16 });
    assert.equal(r.label, "Tail struck the ground", say(r));
  } finally { YOKES.sr71.pitch.throw = kept; }
});

// The 0.40 throw must still fly the aircraft where the nose is hardest to move: the heaviest take-off, and a flare
// at approach speed (below rotation speed, where the key has its whole 0.40 and the least dynamic pressure).
test("with the manual's full fuel load (80 280 lb) the key still rotates it and it flies off without a strike", { skip }, async () => {
  const set = sim.core.setSr71Start, light = 45000;
  sim.core.setSr71Start = (s) => set({ ...s, fuel: s.fuel.map((f) => f * 80280 / light) });
  try {
    const r = await takeOff({ ms: 1000 / 60, rotate: 210 });
    if (process.env.SHOW) console.log("heavy", say(r), sim.core.sr71Start.fuel.reduce((a, b) => a + b, 0));
    assert.equal(r.status, 0, say(r));
    assert.ok(r.lift && r.lift.kias < 300 && r.groundPitch < 0.195, say(r));
  } finally { sim.core.setSr71Start = set; }
});

test("at approach speed the key still raises the nose and loads the wing: a flare is in its throw", { skip }, async () => {
  const r = await takeOff({ ms: 1000 / 60 });
  assert.equal(r.status, 0, say(r));
  // Power to idle and the keys hold an attitude while the speed comes back to 215 KIAS: the manual's 175 KIAS
  // approach at a landing weight near 70 000 lb, scaled by the square root of this aircraft's 106 000 lb. (At 175
  // KIAS and this weight the same key raises the nose 0.25 rad in three seconds and the wing has no more lift to
  // give: 0.98 g. The limit there is the wing, not the key.)
  let down = false, upk = false;
  const keys = (d, u) => { if (d !== down) { (d ? keyDown : keyUp)("ArrowDown"); down = d; } if (u !== upk) { (u ? keyDown : keyUp)("ArrowUp"); upk = u; } };
  // First some height to do it in: 0.2 rad held with the keys at take-off power for twenty seconds.
  for (let i = 0; i < 60 * 20 && get("status") === 0; i++) { const p = get("pitch") + 0.5 * get("pitch_rate"); keys(p < 0.19, p > 0.21); await frame(1000 / 60); }
  keys(false, false);
  keyDown("KeyS"); for (let i = 0; i < 180; i++) await frame(1000 / 60); keyUp("KeyS");
  const limit = get("tick") + 120 * 240;
  while (get("calibrated_airspeed") > 215 * KT && get("status") === 0 && get("tick") < limit) {
    // An attitude for level flight, more nose-up as it sinks; the keys nudge the nose to it.
    const want = Math.max(0, Math.min(0.2, 0.09 - 0.01 * get("vertical_speed"))), pitch = get("pitch") + 0.5 * get("pitch_rate");
    keys(pitch < want - 0.01, pitch > want + 0.01);
    if (process.env.SHOW && get("tick") % 600 === 0) console.log((get("calibrated_airspeed") / KT).toFixed(0), get("pitch").toFixed(3), get("vertical_speed").toFixed(1), get("altitude").toFixed(0));
    await frame(1000 / 60);
  }
  keys(false, false);
  assert.equal(get("status"), 0, sim.core.statusLabel(get("status")));
  const kias = get("calibrated_airspeed") / KT;
  assert.ok(kias < 218, `slowed to ${kias.toFixed(0)} KIAS`);
  // The flare: the key held for three seconds.
  const before = { pitch: get("pitch"), vs: get("vertical_speed") };
  let g = 0, stick = 0, best = -Infinity;
  keyDown("ArrowDown");
  for (let i = 0; i < 180; i++) { await frame(1000 / 60); g = Math.max(g, -get("specific_force_z") / 9.80665); stick = Math.max(stick, sim.controls().yoke.pitch); best = Math.max(best, get("vertical_speed")); }
  keyUp("ArrowDown");
  const after = { pitch: get("pitch"), vs: get("vertical_speed") };
  if (process.env.SHOW) console.log("flare", { kias, best, before, after, g, stick, kiasEnd: get("calibrated_airspeed") / KT });
  assert.equal(get("status"), 0, sim.core.statusLabel(get("status")));
  assert.ok(after.pitch - before.pitch > 0.05, `three seconds of the key raise the nose ${(after.pitch - before.pitch).toFixed(3)} rad`);
  assert.ok(g > 1.15, `and pull ${g.toFixed(2)} g`);
  // Not asserted: the sink arrested. At idle at this weight the aircraft is behind its drag curve and the sink falls
  // by under 1 m/s; a real approach carries power. What the key owes the pilot is the nose and the load, shown above.
});
