// The first picture is up while the rest of the world is still coming in (lab/hero/renderer.js finish()): the flight begins there. What
// comes in later is not known to the core, so the same hands fly the same flight, state for state, whenever it comes in.
import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import * as page from "./support/page.mjs";
import { seen } from "./support/render-stub.mjs";

const turn = (ms = 5) => new Promise((r) => setTimeout(r, ms)), skip = page.supported ? false : "needs module.registerHooks";

test("the flight begins on Fly while the world is still arriving, and goes on when it is in", { skip }, async (t) => {
  const alive = setInterval(() => {}, 50); t.after(() => clearInterval(alive)); let arrive, slice; const world = new Promise((r) => { arrive = r; });
  seen.finish = (rest, o) => { slice = o.slice; return world; };
  let sim = null; const booted = page.boot("?mode=flight").then((s) => { sim = s; });
  for (let k = 0; k < 2000 && seen.draws < 30; k++) { page.frames(1); await turn(); }
  assert.ok(seen.draws >= 30, "no picture before the world is in");
  assert.equal(sim, null, "window.sim is for a finished world: a check would have measured a loading page");
  assert.equal(seen.vehicle.snapshot.tick, 0, "the briefing is up: nothing is flown behind it");
  assert.deepEqual(seen.options.page.wind, seen.vehicle.wind.surface, "the scenery is made for the wind that is flown: made for another, it is made twice");
  assert.equal(slice(), 24, "nobody flies: the parts may take longer pieces of a frame");
  page.press("Enter");   // Fly, on the briefing
  page.keyDown("KeyW"); page.fly(2); page.keyUp("KeyW");
  const flown = seen.vehicle.snapshot;
  assert.ok(Math.abs(flown.tick - 240) <= 4, "two seconds of frames are two seconds of flight: " + flown.tick);
  assert.ok(flown.engine_rpm > 1000, "the throttle followed the key: " + flown.engine_rpm);
  assert.equal(slice(), 5, "somebody flies: short pieces");
  assert.equal(page.$("msg").textContent, "");
  arrive(); await booted;
  assert.equal(sim.core.get("tick"), flown.tick, "the arrival itself neither steps nor resets the flight");
  page.fly(1);
  assert.ok(Math.abs(sim.core.get("tick") - flown.tick - 120) <= 2);
});

const run = promisify(execFile), script = fileURLToPath(new URL("./support/arriving-flight.mjs", import.meta.url));
const flight = async (address, n) => JSON.parse((await run(process.execPath, [script, address, String(n)], { maxBuffer: 1 << 24 })).stdout.trim().split("\n").at(-1));
for (const [name, address] of [["the Cessna's take-off", "?mode=flight"], ["the SR-71's take-off", "?mode=flight&vehicle=sr71"], ["the SR-71 at 75,000 ft", "?mode=flight&vehicle=sr71&start=final"]]) {
  test(`${name} is the same flight, frame for frame, with the world in at once, during it and after it`, { skip }, async () => {
    const [whole, early, late] = await Promise.all([0, 137, 899].map((n) => flight(address, n)));
    assert.equal(whole.states.length, 900);
    assert.ok(new Set(whole.states).size > 890, "the state changes from frame to frame");
    for (const other of [early, late]) {
      assert.equal(other.states.findIndex((s, k) => s !== whole.states[k]), -1, "first frame that differs");
      assert.equal(other.log, whole.log);
    }
    for (const f of [whole, early, late]) assert.match(f.replayed, /^Replay matched bit-for-bit/);
  });
}
test("an approach waits at its first tick for the land it is flown over, and then flies and replays", { skip }, async () => {
  const f = await flight("?mode=flight&start=final", 137), ticks = f.states.map((s) => Number(s.split(":")[0]));
  assert.equal(ticks[136], ticks[0], "it flew over a half-made land"); assert.ok(ticks[899] > ticks[0] + 1400, "it never went on: " + ticks[899]);
  assert.match(f.replayed, /^Replay matched bit-for-bit/);
});
