// The first picture is up while the rest of the world is still coming in (lab/hero/renderer.js finish()): frames are drawn, the
// flight waits at its first tick whatever is pressed, and then it flies as it would have.
import test from "node:test";
import assert from "node:assert/strict";
import * as page from "./support/page.mjs";
import { seen } from "./support/render-stub.mjs";

const turn = (ms = 5) => new Promise((r) => setTimeout(r, ms));

test("frames are drawn and the flight waits until the world is in", { skip: page.supported ? false : "needs module.registerHooks" }, async (t) => {
  const alive = setInterval(() => {}, 50); t.after(() => clearInterval(alive)); let arrive; const world = new Promise((r) => { arrive = r; });
  seen.finish = () => world;
  let sim = null; const booted = page.boot("?mode=flight").then((s) => { sim = s; });
  for (let k = 0; k < 2000 && seen.draws < 30; k++) { page.frames(1); await turn(); }
  assert.ok(seen.draws >= 30, "no picture before the world is in");
  assert.equal(sim, null, "window.sim is for a finished world: a check would have measured a loading page");
  assert.equal(seen.vehicle.snapshot.tick, 0);
  page.press("Enter");   // Fly, on the briefing
  page.keyDown("KeyW"); page.fly(0.5); page.keyUp("KeyW");
  assert.equal(seen.vehicle.snapshot.tick, 0, "the flight ran before the world was in");
  assert.match(page.$("msg").textContent, /still arriving/);
  arrive(); await booted;
  assert.equal(page.$("msg").textContent, "");
  assert.equal(sim.core.get("tick"), 0);
  page.fly(1);
  assert.ok(Math.abs(sim.core.get("tick") - sim.core.schema.tick_hz) <= 2, "a second of frames is a second of flight: " + sim.core.get("tick"));
});
