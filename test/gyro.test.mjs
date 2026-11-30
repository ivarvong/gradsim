import test from "node:test";
import assert from "node:assert/strict";
import { deviceLook, wrap, turnSince, createGyro } from "../web/gyro.js";

const deg = (r) => r * 180 / Math.PI, near = (a, b, tol = 1e-9) => assert.ok(Math.abs(a - b) < tol, `${a} vs ${b}`);

test("an upright phone looks along the frame's Y axis, level", () => {
  const l = deviceLook(0, 90, 0); near(deg(l.yaw), 0); near(deg(l.pitch), 0);
});
test("a phone flat on a table looks straight down; face down, straight up", () => {
  near(deg(deviceLook(0, 0, 0).pitch), -90); near(deg(deviceLook(0, 180, 0).pitch), 90, 1e-6);
});
test("turning the upright phone to the right (alpha falls) is a yaw to the right", () => {
  near(deg(deviceLook(-90, 90, 0).yaw), 90); near(deg(deviceLook(270, 90, 0).yaw), 90); near(deg(deviceLook(90, 90, 0).yaw), -90);
});
test("tilting the upright phone back raises the line of sight by the same angle", () => {
  near(deg(deviceLook(0, 60, 0).pitch), -30); near(deg(deviceLook(0, 120, 0).pitch), 30);
});
test("a phone on its side (landscape), level, looks level, and turning it still yaws", () => {
  const a = deviceLook(0, 0, -90), b = deviceLook(-40, 0, -90);     // left edge down
  near(deg(a.pitch), 0); near(deg(b.pitch), 0); near(deg(wrap(b.yaw - a.yaw)), 40);
});
test("rolling about the line of sight changes nothing", () => {
  // Upright facing Y, then rolled a quarter turn about the line of sight onto its side: the same back direction.
  const l = deviceLook(-90, 0, 90); near(deg(l.yaw), 0, 1e-6); near(deg(l.pitch), 0, 1e-6);
});
test("the turn since a reference wraps through north", () => {
  const t = turnSince({ yaw: -3.1, pitch: 0.2 }, { yaw: 3.1, pitch: 0.1 });
  near(t.yaw, 2 * Math.PI - 6.2); near(t.pitch, 0.1);
});
test("the sensor: no event type, denied, granted, recentre, off", async () => {
  assert.match(await createGyro({}).enable(), /no orientation/);
  const denied = { DeviceOrientationEvent: { requestPermission: async () => "denied" } };
  assert.match(await createGyro(denied).enable(), /not granted/);
  let h = null;
  const ok = { DeviceOrientationEvent: { requestPermission: async () => "granted" },
    addEventListener: (_, f) => { h = f; setTimeout(() => f({ alpha: 0, beta: 90, gamma: 0 }), 10); }, removeEventListener: () => { h = null; } };
  const g = createGyro(ok);
  assert.equal(await g.enable(), null);
  near(g.turn().yaw, 0);
  h({ alpha: -20, beta: 100, gamma: 0 });
  near(deg(g.turn().yaw), 20, 1e-6); near(deg(g.turn().pitch), 10, 1e-6);
  g.recentre(); near(g.turn().yaw, 0); near(g.turn().pitch, 0);
  g.disable(); assert.equal(g.turn(), null);
});
