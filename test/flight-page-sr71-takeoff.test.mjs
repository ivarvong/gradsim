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
