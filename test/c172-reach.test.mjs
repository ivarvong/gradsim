import test from "node:test";
import assert from "node:assert/strict";
import { boot, frames, press, $, windowEvent } from "./support/page.mjs";
import { FRAMING, viewCamera } from "../web/camera.js";
import { closeLook, gripPositions, projectGrips, gripAt } from "../web/aircraft/c172-reach.js";
import { pilotCommand } from "../web/flight-deck.js";
import { flightRuntime } from "../web/aircraft/runtime.js";

test("C172 controls stay within reach at both seat limits and all detents, even in a bank", () => {
  const body = { eye: [1000, 200, -42], fwd: [0, 1, 0], right: [-0.8, 0, 0.6], down: [0.6, 0, 0.8] };
  const vec = () => new Float64Array(3);
  const cam = { eye: vec(), fwd: vec(), right: vec(), down: vec() };
  for (const [w, h] of [[1440, 900], [390, 844], [844, 390]]) for (const lean of [0, 0.25]) for (const seatHeight of [-0.03, 0.03]) {
    const view = { ...FRAMING.c172, seatHeight, lean };
    for (const name of ["panel", "radios", "power"]) {
      const pose = closeLook(name, view, w, h);
      viewCamera(body, { ...view, ...pose }, cam);
      for (const value of [0, 1/3, 2/3, 1]) {
        const points = gripPositions(name, { throttle: value, carbHeat: value, mixture: value, flaps: value });
        const grips = projectGrips(points, body, cam, w, h/2, pose.focal);
        for (const { id, x, y, radius } of grips) {
          assert.ok(radius > 0 && x > 0 && x < w && y > 0 && y < h, JSON.stringify({ id, x, y, w, h, lean, seatHeight }));
          assert.equal(gripAt(grips, x, y, true), id);
        }
        assert.equal(gripAt(grips, 0, 0), null);
      }
    }
  }
});

test("model and human share temporary C172 looks without moving the seat or stealing a turn", async () => {
  assert.throws(() => pilotCommand({ tap: ["look.panel"], ms: 100 }, 120, flightRuntime("sr71")));
  const sim = await boot("?mode=flight&pilot=dual&start=final", { width: 1440, height: 900 });
  frames(2);
  const deck = window.flightDeck;
  sim.camera({ yaw: 0.13, pitch: -0.05, lean: 0.1, zoom: 1.2 });
  const seat = sim.camera();
  const turn = deck.step({ ms: 100, tap: ["look.radios"] });
  frames(6);
  assert.equal((await turn).focus, "radios");
  press("F2"); frames(2);
  assert.equal(deck.read().focus, "panel");
  assert.equal(deck.read().pilot, "model");
  press("F2"); frames(2);
  assert.equal(deck.read().focus, null);
  assert.deepEqual(sim.camera(), seat);
  deck.handoff();
  sim.camera({ yaw: 0, pitch: 0, lean: 0, zoom: 1 });
  press("F3"); frames(2);
  const canvas = $("c");
  const down = { pointerId: 2, pointerType: "mouse", button: 0, clientX: 608, clientY: 430 };
  const before = sim.controls().flown;
  canvas.fire("pointerdown", down);
  assert.match($("gripHint").textContent, /Throttle/);
  canvas.fire("pointermove", { ...down, clientY: 374 }); frames(2);
  canvas.fire("pointerup", down); frames(2);
  assert.ok(sim.controls().flown.throttle > before.throttle + 0.21);
  assert.ok(Math.abs(sim.controls().flown.pitch - sim.controls().yoke.pitch) < 0.001, "dragging the throttle adds no stick input");
  assert.equal(deck.read().attitudeHold, true);
  canvas.fire("pointerdown", down);
  windowEvent("blur");
  assert.equal($("gripHint").hidden, true);
  press("F2"); frames(2);
  const knob = { ...down, clientX: 756, clientY: 419 };
  const setting = sim.readings().setting;
  canvas.fire("wheel", { ...knob, deltaY: -100, timeStamp: 750 });
  frames(2);
  assert.equal(sim.readings().setting, (Math.round(100 * setting) + 1) / 100);
  press("Escape"); frames(2);
  assert.equal(deck.read().focus, null);
  assert.equal($("returnLook").hidden, true);
});
