// The touch throttle in what a pilot sets: revolutions, on the real core, at 65 kt on final.
import test from "node:test";
import assert from "node:assert/strict";
import { boot, frames, fly, supported } from "./support/page.mjs";
import { leverDrag } from "../web/fly.js";

const POINTS_PER_MM = 460 / 3 / 25.4;
test("on final a millimetre of thumb is under 50 rpm, and a 100 rpm correction is 2 to 5 mm", { skip: !supported }, async () => {
  const sim = await boot("?mode=flight&vehicle=c172&place=kjac&start=final", { width: 440, height: 796, coarse: true });
  sim.camera({ mode: "cockpit", yaw: 0, pitch: 0 }); frames(2);
  const y0 = sim.layout().lever.y + 36, rpm = (throttle) => { sim.start("final"); sim.pause(false); frames(5); sim.input.throttle = throttle; fly(4); return sim.core.snapshot().engine_rpm; };
  for (const from of [0.25, 0.35]) {
    const base = rpm(from);
    for (const way of [-1, 1]) {
      const by = (mm) => Math.abs(rpm(leverDrag(from, y0, y0 + way * mm * POINTS_PER_MM, 24, 772)) - base), one = by(1), two = by(2), five = by(5);
      assert.ok(one < 50 && two < 100 && five > 100, `from ${from}: ${one.toFixed(0)}, ${two.toFixed(0)} and ${five.toFixed(0)} rpm for 1, 2 and 5 mm`);
    }
  }
});
