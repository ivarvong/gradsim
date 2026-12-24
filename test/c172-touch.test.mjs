import test from "node:test";
import assert from "node:assert/strict";
import { boot, frames, press, $, windowEvent } from "./support/page.mjs";

test("phone close views clear the thumb throttle and return to the portrait eye", async () => {
  const sim = await boot("?mode=flight&pilot=dual&place=kjac&start=ils", { width: 390, height: 844, coarse: true });
  frames(2);
  assert.equal(sim.camera().mode, "eye");
  window.flightDeck.handoff(); frames(2);
  const throttle = sim.controls().flown.throttle;
  press("F3"); frames(2);
  assert.equal(sim.camera().mode, "cockpit");
  const finger = { pointerId: 4, pointerType: "touch", button: 0, clientX: 320, clientY: 401 };
  assert.ok(sim.layout().lever.y > finger.clientY + 22);
  windowEvent("pointerdown", finger); frames(1);
  $("c").fire("pointerdown", finger);
  assert.match($("gripHint").textContent, /Flap selector/);
  $("c").fire("pointermove", { ...finger, clientY: 368 });
  $("c").fire("pointerup", finger);
  frames(2);
  assert.equal(sim.controls().flown.flaps, 10);
  assert.equal(sim.controls().flown.throttle, throttle);
  $("returnLook").fire("click"); frames(2);
  assert.equal(sim.camera().mode, "eye");
});

test("the upright phone's throttle: a touch on it changes nothing, a drag moves the power by what the finger moves", async () => {
  const sim = await boot("?mode=flight&vehicle=c172&place=kjac&start=ils", { width: 440, height: 796, coarse: true });
  sim.camera({ mode: "cockpit", yaw: 0, pitch: 0 }); frames(2);
  const { lever, leverHeld } = sim.layout(), travel = leverHeld.h - 52;
  assert.ok(leverHeld.h > 2 * lever.h && leverHeld.y + leverHeld.h === lever.y + lever.h);
  const finger = { pointerId: 5, pointerType: "touch", button: 0, clientX: lever.x + 28, clientY: lever.y + 8 }, before = sim.controls().flown.throttle;
  windowEvent("pointerdown", finger); $("c").fire("pointerdown", finger); frames(3);
  assert.ok(Math.abs(sim.controls().flown.throttle - before) < 1e-6);
  const down = before > 0.5 ? 1 : -1;
  $("c").fire("pointermove", { ...finger, clientY: finger.clientY + down * travel / 4 }); frames(3);
  assert.ok(Math.abs(sim.controls().flown.throttle - (before - down / 4)) < 0.01);
  $("c").fire("pointerup", finger); frames(2);
  assert.ok(Math.abs(sim.controls().flown.throttle - (before - down / 4)) < 0.01);
});
