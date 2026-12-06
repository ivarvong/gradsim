// The Cessna's 3D cockpit: what its faces show for given readings (aircraft/c172-faces.js), by independent arithmetic.
import test from "node:test";
import assert from "node:assert/strict";
import { instrumentState, altimeterAngles, STATE_VEC4, fuelFraction, suctionEstimate, suctionAngle, ballTravel, AI_PITCH } from "../web/aircraft/c172-faces.js";
import { asiAngle, vsiAngle, tachAngle } from "../web/panel.js";
import { C172P } from "../web/instruments.js";

const RAD = Math.PI / 180, near = (a, b, tol, what) => assert.ok(Math.abs(a - b) <= tol, `${what}: ${a} against ${b}`);

test("3D faces: airspeed pointer, altimeter pointers, horizon, ball and engine gauges follow the readings", () => {
  const sys = { volts: 28, fuelGal: [21.5, 10.75], oilF: 180, oilPsi: 75, amps: 5, failed: [] };
  const r = { airspeed: 100, altitude: 3450, setting: 30.12, vsi: 500, pitch: 5, bank: -30, heading: 210, compass: 214, turnRate: 3, ball: 6, rpm: 2300, flaps: 10, trim: -0.2 };
  const s = instrumentState(r, sys, new Date("2026-12-06T15:30:20Z"));
  assert.equal(s.length, 4 * STATE_VEC4);
  // Airspeed: 40 kt at 30 degrees, then 1.875 degrees a knot (panel.js): 100 kt is 142.5 degrees clockwise from 12.
  near(s[0], 142.5 * RAD, 1e-6, "airspeed pointer at 100 KIAS");
  near(asiAngle(C172P.vne), (30 + 118 * 1.875) * RAD / RAD, 1e-9, "Vne on the dial");
  // Attitude: degrees of pitch and radians of bank go to the shader as they are.
  near(s[1], 5, 1e-6, "pitch"); near(s[2], -30 * RAD, 1e-6, "bank");
  assert.ok(AI_PITCH * 25 > 0.5 && AI_PITCH * 25 < 0.8, "25 degrees of pitch stays inside the sphere's opening");
  // Altimeter, 3,450 ft: the long pointer at 450 of 1,000 (162 degrees), the short at 3.45 of 10 (124.2), the thin one at
  // 3.45 of 100 (12.42).
  const [a100, a1000, a10000] = altimeterAngles(3450);
  near(a100, 162 * RAD, 1e-9, "hundreds"); near(a1000, 124.2 * RAD, 1e-9, "thousands"); near(a10000, 12.42 * RAD, 1e-9, "ten thousands");
  near(altimeterAngles(-200)[0], 288 * RAD, 1e-9, "below zero the long pointer reads backwards from 0");
  near(s[3], 3450, 1e-3, "altitude"); near(s[4], 30.12, 1e-5, "Kollsman");
  near(s[7], 210 * RAD, 1e-6, "heading card"); near(s[19], 214 * RAD, 1e-6, "compass card");
  near(s[8], vsiAngle(500) * RAD, 1e-6, "VSI"); near(vsiAngle(500), 315, 1e-9, "500 ft/min up is half way from 9 to 12 o'clock");
  near(s[9], tachAngle(2300) * RAD, 1e-6, "tachometer");
  near(s[6], 0.5, 1e-6, "ball half way to its stop at 6 degrees"); assert.equal(ballTravel(40), 1);
  near(s[10], 1, 1e-6, "left tank full"); near(s[11], 0.5, 1e-6, "right tank half");
  // Clock: 15:30:20 UTC is 3:30:20; the minute hand a third of a minute past the half.
  near(s[17], (30 + 20 / 60) / 60 * 2 * Math.PI, 1e-6, "minute hand"); near(s[16], (3 + (30 + 20 / 60) / 60) / 12 * 2 * Math.PI, 1e-6, "hour hand");
  near(s[18], 20 / 60 * 2 * Math.PI, 1e-6, "second hand");
  // A dead bus drops the electric gauges; a failed pump drops the suction.
  const dead = instrumentState(r, { ...sys, volts: 0, failed: ["vacuum"] }, new Date(0));
  assert.ok(dead[10] < 0 && dead[11] < 0 && dead[12] < 0 && dead[26] === 0);
  near(dead[15], suctionAngle(0), 1e-6, "no suction"); near(suctionEstimate(2300, false), 5, 1e-9, "regulated suction");
  assert.ok(fuelFraction(100) <= 1.04);
  // No readings at all (the first frame): finite everywhere.
  assert.ok([...instrumentState(null, null, null)].every(Number.isFinite));
});
