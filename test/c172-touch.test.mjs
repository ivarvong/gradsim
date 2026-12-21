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
