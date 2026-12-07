// Held keys in the flight's time (web/keytime.js): events applied at the tick they belong to, no tap lost.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createKeyTimeline, keyEvent, advanceKeys, settleKeys, clearKeys, tickTime } from "../web/keytime.js";

/** Fly `frames` frames of `ticks` ticks each over the clock from `t0`, `ms` per frame; returns, per tick, whether `code` was down. */
function run(line, code, frames, ticks, ms, t0 = 0) {
  const out = [];
  for (let f = 0; f < frames; f++) for (let k = 0; k < ticks; k++) out.push(advanceKeys(line, tickTime(k, ticks, t0 + f * ms, t0 + (f + 1) * ms)).has(code));
  return out;
}
const count = (a) => a.filter(Boolean).length;

test("a key held for 0.2 s is 24 ticks of input at 120, 60, 30, 15 and 10 frames per second", () => {
  for (const fps of [120, 60, 30, 15, 10]) {
    const line = createKeyTimeline(), ticks = 120 / fps, ms = 1000 / fps;
    keyEvent(line, "KeyD", true, 210); keyEvent(line, "KeyD", false, 410);
    const down = run(line, "KeyD", Math.ceil(1000 / ms), ticks, ms);
    assert.ok(Math.abs(count(down) - 24) <= 1, `${fps} fps: ${count(down)} ticks`);
    assert.ok(Math.abs(down.indexOf(true) - 210 / (1000 / 120)) <= 1, `${fps} fps: it begins at the tick of its time (${down.indexOf(true)})`);
    assert.equal(line.queue.length, 0);
  }
});

test("a tap that begins and ends between two frames is one tick, and the gap between two taps is kept", () => {
  const line = createKeyTimeline();
  keyEvent(line, "ArrowDown", true, 5); keyEvent(line, "ArrowDown", false, 6);
  assert.deepEqual(run(line, "ArrowDown", 1, 8, 66.7), [true, false, false, false, false, false, false, false]);
  // Two taps inside one tick's time: down, up, down, up on four ticks running.
  for (const [down, t] of [[true, 1], [false, 2], [true, 3], [false, 4]]) keyEvent(line, "ArrowDown", down, 70 + t);
  assert.deepEqual(run(line, "ArrowDown", 1, 8, 66.7, 66.7).slice(0, 5), [true, false, true, false, false]);
  // One key's waiting release does not hold up another key.
  keyEvent(line, "KeyW", true, 140); keyEvent(line, "KeyW", false, 141); keyEvent(line, "KeyA", true, 142);
  advanceKeys(line, 200);
  assert.deepEqual([...line.down].sort(), ["KeyA", "KeyW"], "W's tap has its tick, and A is down on the same one");
  advanceKeys(line, 200);
  assert.deepEqual([...line.down], ["KeyA"]);
});

test("what has not happened yet waits; a repeat says nothing; an unheard release is nothing", () => {
  const line = createKeyTimeline();
  keyEvent(line, "KeyW", true, 100);
  assert.equal(advanceKeys(line, 99).has("KeyW"), false);
  assert.equal(advanceKeys(line, 100).has("KeyW"), true);
  keyEvent(line, "KeyW", true, 130); keyEvent(line, "KeyS", false, 131);
  advanceKeys(line, 200);
  assert.deepEqual([...line.down], ["KeyW"]);
  assert.equal(line.queue.length, 0);
  // An event stamped before its predecessor happened after it.
  keyEvent(line, "KeyW", false, 300); keyEvent(line, "KeyW", true, 250);
  advanceKeys(line, 260);
  assert.equal(line.down.has("KeyW"), true, "nothing of it before 300");
  advanceKeys(line, 300); advanceKeys(line, 300);
  assert.equal(line.down.has("KeyW"), true, "up at 300, down again on the next tick");
});

test("clearing lets every key go and forgets what waited; settling applies it all at once", () => {
  const line = createKeyTimeline();
  keyEvent(line, "KeyD", true, 1); advanceKeys(line, 2); keyEvent(line, "KeyA", true, 50);
  clearKeys(line);
  assert.equal(advanceKeys(line, 1000).size, 0);
  keyEvent(line, "KeyW", true, 1); keyEvent(line, "KeyW", false, 2); keyEvent(line, "KeyS", true, 3);
  assert.deepEqual([...settleKeys(line)], ["KeyS"]);
});

test("the last tick of a frame hears everything up to the frame's time", () => {
  assert.equal(tickTime(7, 8, 100, 500), 500);
  assert.equal(tickTime(0, 8, 100, 500), 150);
  assert.equal(tickTime(0, 1, 100, 500), 500);
});
