// A normal take-off with the keyboard, through the page's own code (scripts/feel/takeoff.mjs): full throttle, pull at
// 55 KIAS, hold the nose about eight degrees up. A 172 at 2,400 lb rotates near 55 KIAS and is off by about 60 after
// some 900 to 1,000 ft (the figures the owner's brief of 12 December 2026 gives from the POH). Before the attitude
// hold the same keys porpoised down the runway to 90 KIAS or struck a wingtip, on this core and the one before it
// (lab notebook, gradsim-feel-2026-12-12).
import test from "node:test";
import assert from "node:assert/strict";
import { supported } from "./support/page.mjs";

const skip = supported ? false : "this node cannot replace a module (module.registerHooks)";
const T = supported ? await import("../scripts/feel/takeoff.mjs") : null;

test("the keyboard take-off: nose up near 57 KIAS, off by 62 inside 1,100 ft, and it climbs away without touching again", { skip }, () => {
  const m = T.takeoff("pitch8");
  console.log(`keyboard take-off (pull at 55 KIAS, hold 8 deg): ${JSON.stringify(m)}`);
  assert.equal(m.ended ?? null, null, "the flight did not end");
  assert.ok(m.noseUpKias > 54 && m.noseUpKias < 60, `the nose comes up near rotation speed (${m.noseUpKias})`);
  assert.ok(m.liftKias > 55 && m.liftKias < 62, `lift-off by about 60 KIAS (${m.liftKias})`);
  assert.ok(m.rollFt > 800 && m.rollFt < 1100, `a ground roll near the book's (${m.rollFt} ft)`);
  assert.ok(m.pitchMax < 13, `no zoom (${m.pitchMax} deg)`);
  assert.equal(m.touchedAgain, 0, "it does not settle back onto the runway");
});

test("the audit's take-off (pull for 0.9 s at 55 KIAS and let go) flies away too, and so does holding the key down", { skip }, () => {
  const tap = T.takeoff("tap09"), hold = T.takeoff("hold");
  console.log(`keyboard take-off, 0.9 s pull then nothing: ${JSON.stringify(tap)}`);
  console.log(`keyboard take-off, the pull held: ${JSON.stringify(hold)}`);
  assert.equal(tap.ended ?? null, null);
  assert.ok(tap.liftKias < 70, `off for good by 70 KIAS, not 90 (${tap.liftKias})`);
  assert.equal(hold.ended ?? null, null, "a held pull is a steep climb, not a wreck");
  assert.ok(hold.pitchMax < 21, `the hold stops the nose at twenty degrees (${hold.pitchMax})`);
});
