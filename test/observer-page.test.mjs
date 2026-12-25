// The sky page (web/observer-page.js) on a stub of the browser and the renderer: what it asks to be drawn, where its camera
// looks, its clock and its address. The sky's own arithmetic is test/observer.test.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { supported, observe, frames } from "./support/page.mjs";
import { seen } from "./support/render-stub.mjs";

const RAD = Math.PI / 180;
test("New York from the 88th floor: no aircraft, the Moon where the ephemeris has it, a clock that runs and stops", { skip: supported ? false : "this node cannot replace a module (module.registerHooks)" }, async () => {
  const sim = await observe("?mode=observe&place=nyc&h=320&ref=ellipsoid&bearing=60&el=2&fov=20&t=2026-12-24T22:30:00Z&paused=1");
  frames(1);
  assert.equal(seen.options.aircraft, null); assert.equal(seen.vehicle, null);
  assert.ok(Math.abs(seen.options.observer.hide.lat - 40.713) < 1e-6);
  assert.equal(globalThis.gradsimRefraction, 0.13, "said before the renderer's shaders are written");
  assert.ok(seen.sky.mie > 1);
  // The direction in the middle of the picture, from the renderer's own matrices, is the bearing and elevation asked for.
  const m = seen.view.viewProj, at = (az, el) => { const d = [Math.cos(el) * Math.sin(az), Math.sin(el), -Math.cos(el) * Math.cos(az)], c = [0, 1, 3].map((r) => m[r] * d[0] + m[4 + r] * d[1] + m[8 + r] * d[2]); return [(c[0] / c[2] * 0.5 + 0.5) * 1280, (0.5 - c[1] / c[2] * 0.5) * 800]; };
  const [x, y] = at(60 * RAD, 2 * RAD); assert.ok(Math.hypot(x - 640, y - 400) < 0.5, `${x}, ${y}`);
  // And the page's own idea of where the Moon is on the screen agrees with them.
  const moon = sim.sky().moon, drawn = at(moon.azimuth * RAD, moon.altitude * RAD), said = sim.screenOf("moon");
  assert.ok(moon.altitude > 1 && moon.altitude < 3); assert.ok(Math.hypot(drawn[0] - said.x, drawn[1] - said.y) < 0.5, `${drawn} ${JSON.stringify(said)}`);
  assert.equal(sim.state().paused, true); assert.equal(sim.state().t, "2026-12-24T22:30:00.000Z");
  sim.set({ t: "2026-12-25T01:30:00Z", bearing: 370, fov: 0.1 }); frames(1);
  assert.deepEqual([sim.state().bearing, sim.state().fov], [10, 1.5]);
  assert.ok(sim.sky().sun.altitude < -40);
  assert.equal(sim.set({ rate: 60 }).paused, false);
});
