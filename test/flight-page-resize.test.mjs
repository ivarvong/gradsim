import { test } from "node:test";
import assert from "node:assert/strict";
import { boot, supported, frames, windowEvent, $ } from "./support/page.mjs";

test("resizing a settled briefing repaints at device resolution without flying a tick", { skip: !supported }, async () => {
  const sim = await boot("?mode=flight");
  frames(60);
  assert.ok(sim.paused());
  assert.equal(frames(1), 0);
  const tick = sim.core.get("tick");
  for (const [w, h] of [[740, 949], [1418, 949]]) {
    Object.assign(globalThis, { innerWidth: w, innerHeight: h, devicePixelRatio: 2 });
    const n = sim.shown();
    windowEvent("resize");
    windowEvent("resize");
    frames(5);
    assert.equal(sim.shown(), n + 1);
    assert.equal(sim.camera().mode, "cockpit");
    assert.equal(sim.layout().kind, "panel3d");
    for (const id of ["scene", "inst"]) assert.deepEqual([$(id).width, $(id).height], [2*w, 2*h]);
    assert.equal(sim.core.get("tick"), tick);
    assert.ok(sim.paused());
  }
});
