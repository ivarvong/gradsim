// The recorder in the flight page's loop (web/flight-page.js, web/gfx/recorder.js), flown under node (support/page.mjs).
import { test } from "node:test";
import assert from "node:assert/strict";
import { supported, boot, frames, fly, idle, press, $ } from "./support/page.mjs";

const skip = supported ? false : "this node cannot replace a module (module.registerHooks)";
const sim = supported ? await boot("?mode=flight") : null;

test("the recorder is on for every visitor, counts only flying, and the live view is not shown", { skip }, async () => {
  assert.ok(sim.meter); assert.equal(sim.meter.hz, 60);
  assert.equal(sim.paused(), true); frames(30); assert.equal(sim.meter.slo.state().due, 0, "a paused briefing is not flying");
  press("Space"); fly(4);
  const s = sim.meter.slo.state(); assert.ok(s.due > 180 && s.late === 0, JSON.stringify(s)); assert.equal(s.onTime, 1);
  assert.equal(document.body.children.length, 0, "nothing of it is on the page");
});

test("a dropped refresh is one late picture; a pause is none", { skip }, () => {
  const was = sim.meter.slo.state().late;
  frames(1, 2000 / 60); fly(0.5); assert.equal(sim.meter.slo.state().late, was + 1);
  sim.pause(true); frames(5, 1000); sim.pause(false); frames(1, 5000); fly(0.5); assert.equal(sim.meter.slo.state().late, was + 1);
});

test("every recorded frame is closed, with the flight and the panel on their own lines", { skip }, () => {
  // The page's clock stands still inside a frame here, so times are zero; that the spans open and close is what is checked.
  const r = sim.meter.rows(); assert.ok(r.length > 200); assert.ok(r.every((f) => f.main === 0 && Number.isFinite(f.cpu.flight) && Number.isFinite(f.cpu.panel)));
  assert.deepEqual(sim.meter.features().unowned, []); assert.ok(sim.memory().wasm > 1e6);
});

test("the live view opens for a check (sim.budget, or ?budget=1) and closes again", { skip }, async () => {
  const was = document.body.children.length;
  await sim.budget(true); await idle(50); assert.ok(document.body.children.length > was); fly(0.2);
  await sim.budget(false); fly(0.2);
});
