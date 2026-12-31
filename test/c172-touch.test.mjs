import test from "node:test";
import assert from "node:assert/strict";
import { boot, frames, press, $, windowEvent, drawn, clock } from "./support/page.mjs";
import { leverDrag, LEVER_TRAVEL, LEVER_STROKE } from "../web/fly.js";

test("phone close views clear the thumb throttle and return to the seat", async () => {
  const sim = await boot("?mode=flight&pilot=dual&place=kjac&start=ils", { width: 390, height: 844, coarse: true });
  frames(2);
  assert.equal(sim.camera().mode, "cockpit", "an upright phone starts in the seat");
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
  assert.equal(sim.camera().mode, "cockpit"); assert.equal(window.flightDeck.read().focus, null);
  // A tap on the panel comes closer to the part under it; a drag or a long press there is a hand on the yoke.
  const touch = { pointerId: 9, pointerType: "touch", button: 0, clientX: 150, clientY: Math.round(sim.layout().sill) + 60 }, on = (type, at = {}) => $("c").fire(type, { ...touch, type, ...at });
  on("pointerdown"); on("pointermove", { clientY: touch.clientY + 40 }); frames(2); on("pointerup", { clientY: touch.clientY + 40 }); frames(1);
  assert.equal(window.flightDeck.read().focus, null, "a drag flies");
  on("pointerdown"); clock(600); on("pointerup"); frames(1);
  assert.equal(window.flightDeck.read().focus, null, "a thumb left resting is not a tap");
  on("pointerdown", { clientY: 200 }); clock(80); on("pointerup", { clientY: 200 }); frames(1);
  assert.equal(window.flightDeck.read().focus, null, "nor is a tap on the sky");
  on("pointerdown"); clock(80); on("pointerup"); frames(2);
  assert.equal(window.flightDeck.read().focus, "panel");
  $("returnLook").fire("click"); frames(1);
  assert.equal(window.flightDeck.read().focus, null);
});

test("the throttle: a touch changes nothing, the first stretch is fine, and full and idle are each one stroke away", async () => {
  for (const [W, H] of [[440, 796], [375, 553], [844, 390]]) {
    const bottom = H - 24;
    for (const y0 of [H * 0.45, H * 0.8]) for (const from of [0, 0.35, 1]) {
      const at = (y) => leverDrag(from, y0, y, 24, bottom);
      assert.equal(at(y0), from);
      assert.equal(at(24), 1); assert.equal(at(bottom), 0);
      for (const y of [y0 - LEVER_STROKE, y0 + LEVER_STROKE]) if (y > 24 && y < bottom) assert.equal(at(y), y < y0 ? 1 : 0);
      // Whichever way it goes, never back, and the first 3 mm (18 points) stay fine: twice the slow rate at most, beside the glass's edge.
      for (let y = 25; y <= bottom; y++) assert.ok(at(y) <= at(y - 1) + 1e-12);
      for (const d of [-18, 18]) assert.ok(Math.abs(at(y0 + d) - from) <= 2 * 18 / LEVER_TRAVEL, `${W} x ${H} from ${from} at ${y0}`);
    }
  }
});

test("the phone's throttle on the page: the lever stays off the dials under the thumb, and the power is written beside it", async () => {
  const sim = await boot("?mode=flight&vehicle=c172&place=kjac&start=ils", { width: 440, height: 796, coarse: true });
  sim.camera({ mode: "cockpit", yaw: 0, pitch: 0 }); frames(2);
  const { lever } = sim.layout(), before = sim.controls().flown.throttle, y0 = lever.y + 8;
  const finger = { pointerId: 5, pointerType: "touch", button: 0, clientX: lever.x + 28, clientY: y0 }, now = () => sim.controls().flown.throttle;
  windowEvent("pointerdown", finger); $("c").fire("pointerdown", finger); frames(3);
  assert.ok(Math.abs(now() - before) < 1e-6);
  drawn.length = 0; $("c").fire("pointermove", { ...finger, clientY: y0 + 10 }); frames(3);
  assert.ok(before - now() > 0.018 && before - now() < 0.03, `10 points moved it ${before - now()}`);
  assert.ok(drawn.includes(`${Math.round(now() * 100)}%`), JSON.stringify([now(), sim.hands(), drawn.slice(-40)]));
  assert.deepEqual(sim.layout().lever, lever);
  $("c").fire("pointermove", { ...finger, clientY: 772 }); frames(3);
  assert.equal(now(), 0);
  $("c").fire("pointerup", finger); drawn.length = 0; frames(2);
  assert.equal(now(), 0); assert.ok(!drawn.some((t) => /^\d+%$/.test(t)));
});
