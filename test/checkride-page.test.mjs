// The checkride on the real page: a mission's address starts its own flight, and the coach's corrected flight reaches the renderer as
// a second aircraft where the pilot's frame puts it (web/checkride/ghost.js; lab/hero/renderer.js draws `vehicle.ghost`).
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { boot, frames, supported } from "./support/page.mjs";
import { seen } from "./support/render-stub.mjs";

const alive = setInterval(() => {}, 500);
after(() => { clearInterval(alive); setImmediate(() => process.exit()); });

test("a mission's link starts the mission, and its ghost is given to the renderer in step", { skip: !supported }, async () => {
  const sim = await boot("?mode=flight&vehicle=c172&mission=first-solo&t=2026-06-21T16:00:00Z"), ride = sim.checkride();
  assert.ok(ride, "the page has its checkride");
  const asked = [], pose = { alpha: 0.42 };
  ride.ghost = (tick) => { asked.push(tick); return pose; };
  sim.pause(true); sim.scene(true); sim.camera({ mode: "chase" }); frames(2);
  assert.equal(seen.vehicle.ghost, pose);
  assert.equal(asked.at(-1), sim.core.get("tick"), "asked for the tick the frame shows");
});
