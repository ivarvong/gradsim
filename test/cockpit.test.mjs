// The Cessna's 3D cockpit: what its faces show for given readings (aircraft/c172-faces.js), by independent arithmetic.
import test from "node:test";
import assert from "node:assert/strict";
import { altimeterAngles, fuelFraction, suctionEstimate, ballTravel, AI_PITCH } from "../web/aircraft/c172-faces.js";
import { asiAngle, vsiAngle } from "../web/panel.js";
import { C172P } from "../web/instruments.js";

const RAD = Math.PI / 180, near = (a, b, tol, what) => assert.ok(Math.abs(a - b) <= tol, `${what}: ${a} against ${b}`);

test("3D faces: airspeed and altimeter pointers, vertical speed, ball and engine gauges follow the readings", () => {
  // Airspeed: 40 kt at 30 degrees, then 1.875 degrees a knot (panel.js): 100 kt is 142.5 degrees clockwise from 12.
  near(asiAngle(100), 142.5, 1e-9, "airspeed pointer at 100 KIAS");
  near(asiAngle(C172P.vne), 30 + 118 * 1.875, 1e-9, "Vne on the dial");
  assert.ok(AI_PITCH * 25 > 0.5 && AI_PITCH * 25 < 0.8, "25 degrees of pitch stays inside the sphere's opening");
  // Altimeter, 3,450 ft: the long pointer at 450 of 1,000 (162 degrees), the short at 3.45 of 10 (124.2), the thin one at
  // 3.45 of 100 (12.42).
  const [a100, a1000, a10000] = altimeterAngles(3450);
  near(a100, 162 * RAD, 1e-9, "hundreds"); near(a1000, 124.2 * RAD, 1e-9, "thousands"); near(a10000, 12.42 * RAD, 1e-9, "ten thousands");
  near(altimeterAngles(-200)[0], 288 * RAD, 1e-9, "below zero the long pointer reads backwards from 0");
  near(vsiAngle(500), 315, 1e-9, "500 ft/min up is half way from 9 to 12 o'clock");
  near(ballTravel(6), 0.5, 1e-9, "ball half way to its stop at 6 degrees"); assert.equal(ballTravel(40), 1);
  near(fuelFraction(21.5), 1, 1e-9, "a full tank"); near(fuelFraction(10.75), 0.5, 1e-9, "half"); assert.ok(fuelFraction(100) <= 1.04);
  near(suctionEstimate(2300, false), 5, 1e-9, "regulated suction"); assert.equal(suctionEstimate(2300, true), 0);
});

// ---- The sight picture: where the eye is and what it sees over the nose (aircraft/c172-geometry.js) ----
import * as G from "../web/aircraft/c172-geometry.js";
import { partTransforms, PARTS, onPanel, YOKE, PANEL_N } from "../web/aircraft/c172-cabin.js";
import { viewCamera, FRAMING, cockpitBoresight, cockpitFocal } from "../web/camera.js";

const IN = 0.0254, deg = (x) => x / RAD;
/** Degrees below the eye's horizontal (the body's x-y plane) of body point p, and its azimuth (right positive). */
const below = (p, eye = G.EYE) => deg(Math.atan2(p[2] - eye[2], Math.hypot(p[0] - eye[0], p[1] - eye[1])));
const azimuth = (p, eye = G.EYE) => deg(Math.atan2(p[1] - eye[1], p[0] - eye[0]));

test("sight picture: the design eye is the left seat's, by station, waterline and butt line", () => {
  // Stations: the main wheels (FS 58.2, tyres' lowest point WL -38.6 with no weight on them) are the physics model's contact points.
  near(G.fs(58.2), -0.30, 0.005, "main axle station against the model's wheels"); near(G.wl(-38.6), 1.20, 0.002, "tyres against the model's contact height");
  near(G.fs(-6.8), 1.35, 0.01, "nose wheel station");
  assert.deepEqual(G.EYE_STATION, { fs: 46, bl: -9.5, wl: 26 });
  near(G.EYE[0], (46.3 - 46) * IN, 1e-9, "eye x"); near(G.EYE[1], -9.5 * IN, 1e-9, "eye y"); near(G.EYE[2], (8.64 - 26) * IN, 1e-9, "eye z");
  // On its wheels, 5 degrees nose up, the eye is 63.6 in above the ground (the three-view and photographs put a seated pilot's eye at 63 to 67).
  const up = (G.GEAR_DRAWN.main[2] - G.EYE[2]) / IN + (58.2 - 46) * Math.tan(G.STANDING_PITCH);
  assert.ok(up > 63 && up < 67, `eye ${up.toFixed(1)} in above the ground`);
  // What the camera adds to the core's eye.
  for (let i = 0; i < 3; i++) near(G.SEAT[i], G.EYE[i] - G.CORE_EYE[i], 1e-12, "seat offset");
  // The wing's lower surface is just above the eye (the 172's sight line under the wing): 3 to 7 in.
  assert.ok(G.WING_STATION.lower - G.EYE_STATION.wl > 3 && G.WING_STATION.lower - G.EYE_STATION.wl < 7);
});

test("sight picture: the cut-off over the nose, straight ahead and to each side", () => {
  // The panel's height is measured on real 172s (docs/c172-photogrammetry.md): the glareshield's lip, WL 21.9 at FS 20, is
  // 4.1 in under an eye at FS 46, WL 26 and 26 in ahead of it, 9 degrees down (9.4 here: the lip is rolled). The cowl's
  // deck, 11.2 degrees down at its highest, is behind it.
  const c = G.cutoff(0);
  assert.equal(c.what, "glareshield"); near(c.deg, 9.4, 0.4, "cut-off straight ahead of the seat");
  let cowl = 90;
  for (const b of [-9.5, 0, 9.5]) for (let s = -36; s <= 5; s += 1) cowl = Math.min(cowl, deg(Math.atan2(26 - G.topWL(s, b), Math.hypot(46 - s, b + 9.5))));
  assert.ok(cowl > c.deg + 1, `the cowl's deck, ${cowl.toFixed(1)} degrees down, is hidden behind the lip`);
  // The shelf falls forward from the lip to the cowl's deck at the glass, everywhere under the sight line over the lip.
  for (const b of [-9.5, 0, 9.5]) {
    const base = G.glareBase(b);
    assert.ok(G.glareWL(base, b) < 17.2, "the glareshield meets the glass at the cowl's deck, BL " + b);
    for (let s = base; s < 18; s += 1) assert.ok(deg(Math.atan2(26 - G.glareWL(s, b), 46 - s)) > deg(Math.atan2(26 - G.glareWL(20, b), 26)), `shelf at FS ${s}, BL ${b}`);
  }
  // The lip steps down to the right of the radios and falls to both doors: more is seen to the left, and past the step.
  assert.ok(G.cutoff(-15).deg > c.deg + 1, "more is seen down to the left");
  assert.ok(G.glareWL(20, 4) - G.glareWL(20, 9) > 0.5, "the step right of the radios"); assert.ok(G.glareWL(20, 0) - G.glareWL(20, -18) > 2, "the fall to the door");
  // A seat 3 cm higher sees 2.6 degrees further down over the lip.
  near(G.cutoff(0, [G.EYE[0], G.EYE[1], G.EYE[2] - 0.03]).deg - c.deg, 2.5, 0.4, "per 3 cm of seat height");
});

test("sight picture: the camera sits at the design eye and looks along the longitudinal axis", () => {
  assert.deepEqual(FRAMING.c172.rest, { yaw: 0, pitch: 0 });
  assert.equal(FRAMING.c172.seat, G.SEAT);
  near(FRAMING.c172.sillTan, Math.tan(G.cutoff(0).deg * RAD), 1e-12, "the layout's sill is the cut-off");
  // A body pitched 7 degrees up and banked 20: the view's axes are the body's, the eye is the core's plus the seat.
  const th = 7 * RAD, ph = 20 * RAD;
  const fwd = [Math.cos(th), 0, -Math.sin(th)], right = [Math.sin(ph) * Math.sin(th), Math.cos(ph), Math.sin(ph) * Math.cos(th)];
  const down = [fwd[1] * right[2] - fwd[2] * right[1], fwd[2] * right[0] - fwd[0] * right[2], fwd[0] * right[1] - fwd[1] * right[0]];
  const body = { eye: Float64Array.of(100, 200, -300), fwd: Float64Array.from(fwd), right: Float64Array.from(right), down: Float64Array.from(down) };
  const out = { eye: new Float64Array(3), fwd: new Float64Array(3), right: new Float64Array(3), down: new Float64Array(3) };
  viewCamera(body, { mode: "cockpit", yaw: 0, pitch: 0, ...FRAMING.c172 }, out);
  for (let i = 0; i < 3; i++) {
    near(out.fwd[i], fwd[i], 1e-12, "view axis is the body's x axis"); near(out.down[i], down[i], 1e-12, "no tilt, no roll of the view");
    near(out.eye[i], body.eye[i] + fwd[i] * G.SEAT[0] + right[i] * G.SEAT[1] + down[i] * G.SEAT[2], 1e-9, "eye at the design eye");
  }
  // The seat's height moves the eye along the body's vertical only; a narrow or tall window moves nothing.
  viewCamera(body, { mode: "cockpit", yaw: 0, pitch: 0, ...FRAMING.c172, seatHeight: 0.03 }, out);
  for (let i = 0; i < 3; i++) near(out.eye[i], body.eye[i] + fwd[i] * G.SEAT[0] + right[i] * G.SEAT[1] + down[i] * (G.SEAT[2] - 0.03), 1e-9, "seat 3 cm up");
  // The view axis meets the screen between a quarter and 45 % of the way down, low enough for the whole panel.
  for (const [W, H] of [[1280, 800], [2960, 1746], [852, 393], [1920, 1080]]) {
    const F = cockpitFocal(W, H), cy = cockpitBoresight(W, H, F);
    assert.ok(cy >= 0.25 * H - 1e-9 && cy <= 0.45 * H, `${W}x${H}: boresight ${cy}`);
    assert.ok(F >= 0.40 * Math.hypot(W, H) - 1e-9, "never wider than 0.40 of the diagonal");
  }
  // 1280 x 800: the axis a quarter of the way down and the panel's foot (WL 4.75) at the window's bottom edge;
  // 75 degrees across; an instrument's 3.125 in face on the top row at least 95 px.
  const F = cockpitFocal(1280, 800), cy = cockpitBoresight(1280, 800, F);
  near(cy, 200, 1e-6, "axis"); near(cy + F * (26 - 4.75) / (46 - 16.5), 800, 1e-6, "the panel's foot");
  near(2 * deg(Math.atan(640 / F)), 75.1, 0.2, "field across");
  assert.ok(3.125 / Math.hypot(46 - 16, 26 - 17) * F > 80, "face size");
  near(cockpitFocal(1280, 800, 1.5), 1.5 * F, 1e-9, "zoom");
});

test("cabin controls move as the pilot's do", () => {
  const rest = partTransforms({}, {}), pulled = partTransforms({ pitch: 1, roll: 0, throttle: 1, mixture: 1, flaps: 1, yaw: 1 }, {});
  const o = PARTS.yokeL * 16;
  // Wheel back: along the panel's normal, towards the pilot (aft and a little up).
  near(pulled[o + 12], PANEL_N[0] * YOKE.travel * IN, 1e-6, "yoke aft"); assert.ok(pulled[o + 12] < -0.07);
  // Throttle: out at idle, in at full.
  assert.ok(rest[PARTS.throttle * 16 + 12] < -0.05 && Math.abs(pulled[PARTS.throttle * 16 + 12]) < 1e-9);
  // Right rudder: right pedals forward, left pedals back.
  assert.ok(pulled[PARTS.pedalLR * 16 + 12] > 0.05 && pulled[PARTS.pedalLL * 16 + 12] < -0.05);
  // Wheel turned right: its right horn goes down (z positive).
  const turned = partTransforms({ roll: 1 }, {}), c = onPanel(-YOKE.bl, YOKE.wl), horn = [c[0], c[1] + 0.14, c[2]];
  const z = turned[o + 2] * horn[0] + turned[o + 6] * horn[1] + turned[o + 10] * horn[2] + turned[o + 14];
  assert.ok(z > horn[2] + 0.1, "right horn down");
});

import { facesClear } from "../web/aircraft/c172-cabin.js";
test("every instrument's face is in plain view from the design eye, at each tier, and from a seat 3 cm either way", () => {
  for (const tier of ["low", "medium", "high"]) assert.deepEqual(facesClear(tier), { ok: true, blocked: [] }, tier);
  for (const dz of [-0.03, 0.03]) assert.ok(facesClear("medium", [G.EYE[0], G.EYE[1], G.EYE[2] + dz]).ok, "seat " + dz);
});
