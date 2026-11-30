import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { shape, keyAxis, readDevice, primaryDevice, deviceActive } from "../web/stick.js";

const near = (a, b, tol, what) => assert.ok(Math.abs(a - b) <= tol, `${what}: ${a} is not within ${tol} of ${b}`);

test("the curve is full at the stop, soft in the middle, and dead inside the deadzone", () => {
  assert.equal(shape(0), 0);
  assert.equal(shape(1), 1);
  assert.equal(shape(-1), -1);
  // The touch stick's curve: x * (0.45 + 0.55 x^2). At half deflection, 0.45*0.5 + 0.55*0.125 = 0.29375.
  near(shape(0.5), 0.29375, 1e-12, "half");
  assert.equal(shape(0.05, 0.12), 0);
  assert.equal(shape(1, 0.12), 1);
  assert.equal(shape(NaN), 0);
});

test("a keyboard axis is the stop in the direction held, and nothing when both are held", () => {
  const held = (c) => c === "ArrowDown";
  assert.equal(keyAxis(held, "ArrowDown", "ArrowUp"), 1);
  assert.equal(keyAxis(() => false, "ArrowDown", "ArrowUp"), 0);
  assert.equal(keyAxis(() => true, "ArrowDown", "ArrowUp"), 0);
});

const pad = (over) => ({
  connected: true, mapping: "standard",
  axes: [0, 0, 0, 0],
  buttons: Array.from({ length: 16 }, () => ({ pressed: false, value: 0 })),
  ...over,
});

test("a standard gamepad: stick forward is nose down, the right trigger is more throttle, the d-pad steps trim once", () => {
  const full = readDevice(pad({ axes: [0, 1, 0, 0] }));
  assert.equal(full.pitch, -1, "stick forward, nose down");
  assert.equal(full.roll, 0);
  const right = readDevice(pad({ axes: [1, 0, -1, 0] }));
  assert.equal(right.roll, 1);
  assert.equal(right.rudder, -1);
  const rest = readDevice(pad({ axes: [0.05, -0.05, 0, 0] }));
  assert.equal(rest.pitch, 0, "inside the deadzone");
  assert.equal(deviceActive(rest), false);
  const triggers = readDevice(pad({
    buttons: Array.from({ length: 16 }, (_, i) => ({ pressed: i === 7, value: i === 7 ? 1 : 0 })),
  }));
  assert.equal(triggers.throttleRate, 1);
  assert.equal(triggers.throttle, null, "a gamepad throttle is a rate, the lever stays where it is");
  const buttons = Array.from({ length: 16 }, (_, i) => ({ pressed: i === 12, value: i === 12 ? 1 : 0 }));
  const first = readDevice(pad({ buttons }));
  assert.equal(first.trimStep, 0.02);
  const held = readDevice(pad({ buttons }), first.held);
  assert.equal(held.trimStep, 0, "holding the d-pad does not keep trimming");
});

test("a HOTAS with no standard mapping: the third axis is the throttle, back is idle", () => {
  const idle = readDevice({ connected: true, mapping: "", axes: [0, 0, -1, 0, 0, 0.5] });
  assert.equal(idle.throttle, 0);
  near(idle.rudder, shape(0.5, 0.12), 1e-12, "sixth axis is the rudder");
  assert.equal(deviceActive(idle), true, "a throttle lever is always the throttle");
  const full = readDevice({ connected: true, mapping: "", axes: [0, 0, 1] });
  assert.equal(full.throttle, 1);
  assert.equal(full.rudder, 0, "no sixth axis, no rudder");
});

test("the first connected device is the one that flies", () => {
  const a = { connected: false }, b = { connected: true, id: "b" };
  assert.equal(primaryDevice(() => [null, a, b]), b);
  assert.equal(primaryDevice(() => []), null);
});

test("the menu shows the bindings", () => {
  const html = readFileSync(new URL("../web/index.html", import.meta.url), "utf8");
  const menu = html.slice(html.indexOf('id="bindings"'), html.indexOf('id="bindings"') + 1200);
  for (const phrase of ["left stick", "right stick", "rudder", "d-pad", "trim", "throttle", "to the stop"]) {
    assert.ok(menu.includes(phrase), `missing ${phrase}`);
  }
});
