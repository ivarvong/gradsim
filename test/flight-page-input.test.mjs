// The keys under slow and uneven frames, through the real page code under node (test/support/page.mjs): what a held
// key or a tap flies does not depend on the frame rate, no key stays down when the window loses the keyboard, and
// the log is what was flown.
import { test } from "node:test";
import assert from "node:assert/strict";
import { supported, boot, frames, clock, keyDown, keyUp, press, windowEvent, documentEvent } from "./support/page.mjs";

const skip = supported ? false : "this node cannot replace a module (module.registerHooks)";
const sim = supported ? await boot("?mode=flight") : null;
const get = (name) => sim.core.get(name);

/** A new flight on the runway, flying, the auto-rudder off (the rudder flown is the keys' own). */
function fresh() {
  sim.start("runway");
  if (sim.paused()) press("Space");
  sim.assist(false);
  assert.equal(sim.paused(), false);
}
/**
 * Run frames of `ms` for `total` ms, with key events at their own times: `events` is [[ms from now, "down" | "up", code]]
 * in order. An event is heard between the two frames its time falls between, stamped with the page's clock then.
 */
function play(ms, total, events = []) {
  let t = 0, i = 0;
  for (let next = ms; next <= total + 1e-6; next += ms) {
    for (; i < events.length && events[i][0] <= next; i++) {
      clock(events[i][0] - t); t = events[i][0];
      (events[i][1] === "down" ? keyDown : keyUp)(events[i][2]);
    }
    frames(1, next - t); t = next;
  }
}
/** The rudder flown at each tick of the flight so far (wire units, thousandths), from the log. */
function rudderByTick() {
  const rows = sim.log().split("\n").filter((l) => l.startsWith("row ")).map((l) => l.split(" ").map(Number));
  const out = new Array(get("tick")).fill(0);
  rows.forEach((r, i) => { for (let k = r[1]; k < (rows[i + 1]?.[1] ?? out.length); k++) out[k] = r[4]; });
  return out;
}
const sum = (a) => a.reduce((x, y) => x + y, 0);

const flown = {};
test("a rudder key held for 0.2 s flies the same pedal at 120, 60, 30, 15 and 10 frames per second", { skip }, () => {
  for (const fps of [120, 60, 30, 15, 10]) {
    fresh();
    play(1000 / fps, 1500, [[310, "down", "KeyD"], [510, "up", "KeyD"]]);
    const r = flown[fps] = rudderByTick();
    // The flight is stepped until it has reached each frame's time, never short of it: 1.5 s is 180 ticks, or one more.
    assert.ok(r.length >= 168 && r.length <= 181, `${fps} fps: about 1.5 s of ticks, whole frames (${r.length})`);
    assert.ok(Math.max(...r) > 150, `${fps} fps: the pedal moved (${Math.max(...r)})`);
  }
  const ref = flown[120], first = (r) => r.findIndex((v) => v !== 0);
  for (const fps of [60, 30, 15, 10]) {
    const r = flown[fps];
    // The same shape, one frame later at most: the peak within a tick's worth of ramp, the integral within 2 %.
    assert.ok(Math.abs(Math.max(...r) - Math.max(...ref)) <= 12, `${fps} fps peaks at ${Math.max(...r)}, 120 fps at ${Math.max(...ref)}`);
    assert.ok(Math.abs(sum(r) / sum(ref) - 1) < 0.02, `${fps} fps: the pedal's integral is ${(sum(r) / sum(ref)).toFixed(3)} of the 120 fps one`);
    const late = first(r) - first(ref);
    assert.ok(late >= 0 && late <= 120 / fps + 1, `${fps} fps: begins ${late} ticks after the 120 fps flight (a frame is ${120 / fps})`);
  }
});

test("a tap that begins and ends between two frames is still flown", { skip }, () => {
  fresh();
  play(100, 1000, [[320, "down", "KeyD"], [335, "up", "KeyD"]]);
  const r = rudderByTick();
  assert.ok(Math.max(...r) > 0, "15 ms of key inside a 100 ms frame moved the pedal");
  assert.ok(Math.max(...r) < 30, `and by a tap's worth (${Math.max(...r)} thousandths)`);
  assert.equal(r[r.length - 1], 0, "and it centred");
});

test("no key stays down when the window loses the keyboard", { skip }, () => {
  fresh();
  const held = () => sim.held();
  keyDown("KeyD"); keyDown("ArrowDown"); frames(3);
  assert.deepEqual(held().flown.sort(), ["ArrowDown", "KeyD"]);
  windowEvent("blur"); frames(2);
  assert.deepEqual(held(), { flown: [], heard: [] }, "blur lets everything go");
  // The keyboard still has the key down: its auto-repeat brings it back. (A script that only sends a keydown on a
  // change does not: it must send the key again, or ask sim.held().)
  keyDown("KeyD", { repeat: true }); frames(2);
  assert.deepEqual(held().flown, ["KeyD"]);
  // Hidden without a blur.
  document.visibilityState = "hidden"; documentEvent("visibilitychange"); document.visibilityState = "visible"; frames(2);
  assert.deepEqual(held(), { flown: [], heard: [] }, "a hidden page holds no key");
  // macOS sends no keyup for a key let go while Command is down.
  keyDown("KeyD"); frames(2);
  keyDown("KeyR", { metaKey: true }); frames(2);
  assert.deepEqual(held(), { flown: [], heard: [] }, "a Command chord lets everything go");
  keyDown("KeyA"); frames(2); keyUp("MetaLeft"); frames(2);
  assert.deepEqual(held(), { flown: [], heard: [] }, "and so does letting Command go");
  // A key pressed and let go before the window went away is not flown afterwards.
  keyDown("KeyD"); keyUp("KeyD"); windowEvent("blur"); frames(2);
  assert.deepEqual(held(), { flown: [], heard: [] });
  frames(60);
  assert.equal(sim.controls().yoke.rudder, 0);
});

test("a keyboard flight under uneven frames replays from its log", { skip }, () => {
  fresh();
  sim.assist(true);
  // Full power, a pull at speed, a roll, with frames from 8 to 250 ms (the page takes at most 100 ms of flight from one).
  const beat = [8.3, 16.7, 16.7, 33.3, 250, 16.7, 66.7, 100, 16.7, 41];
  let n = 0;
  const run = (seconds, events) => { for (let t = 0; t < seconds * 1000;) { const ms = beat[n++ % beat.length]; play(ms, ms, events.filter((e) => e[0] > t && e[0] <= t + ms).map((e) => [e[0] - t, e[1], e[2]])); t += ms; } };
  keyDown("KeyW"); run(4, []); keyUp("KeyW");
  while (get("indicated_airspeed") < 55 * 0.514444) run(0.5, []);
  run(6, [[100, "down", "ArrowDown"], [2500, "up", "ArrowDown"], [3000, "down", "ArrowRight"], [3300, "up", "ArrowRight"], [3305, "down", "ArrowLeft"], [3310, "up", "ArrowLeft"], [4000, "down", "BracketLeft"], [4500, "up", "BracketLeft"]]);
  assert.equal(get("status"), 0);
  assert.equal(get("contacts"), 0, "it flew");
  const ticks = get("tick");
  sim.replay();
  for (let i = 0; i < 60 * 120 && sim.mode() !== "stopped"; i++) frames(1);
  assert.ok(sim.message().startsWith("Replay matched"), sim.message());
  assert.ok(sim.message().includes(`${ticks} ticks`), "to the tick it ended on");
});
