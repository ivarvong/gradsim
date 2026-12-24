// Starting on downwind frees a head that was turned aside, whatever rule the start is solved by (web/flight-page.js reset).
import { test } from "node:test";
import assert from "node:assert/strict";
import { supported, boot } from "./support/page.mjs";

test("a start on downwind looks ahead again", { skip: supported ? false : "this node cannot replace a module (module.registerHooks)" }, async () => {
  const sim = await boot("?mode=flight&start=downwind"), rest = sim.camera();
  sim.camera({ yaw: 1, pitch: -0.5 });
  assert.equal(sim.camera().pinned, true);
  sim.start("downwind");
  const now = sim.camera();
  assert.deepEqual([now.pinned, now.yaw, now.pitch], [false, rest.yaw, rest.pitch]);
});
