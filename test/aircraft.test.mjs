// Aircraft: the SR-71 state interface and plume, the views, look-around.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readSr71, plume, isa, animateTowards, SR71_FIELDS } from "../web/aircraft/sr71-state.js";
import { scaffoldBody, SR71_EYE_BODY, SR71_CONTACT_Z, visualAircraft, scaffolded, FRAMING } from "../web/camera.js";
import { CORE_EYE, GEAR_DRAWN } from "../web/aircraft/c172-geometry.js";
import { look, recentre, looksAround } from "../web/camera.js";

const FT = 0.3048;

test("SR-71 state: Mach, KEAS and inlet temperature derived by the cited relations until the core has them", () => {
  const h = 24384, atm = isa(h);
  assert.ok(Math.abs(atm.T - 216.65) < 1e-9);
  const tas = 3.2 * Math.sqrt(1.4 * 287.053 * atm.T);
  const sr = readSr71({ altitude: h, true_airspeed: tas, throttle: 1, contacts: 0, agl: h });
  assert.ok(Math.abs(sr.mach - 3.2) < 1e-9);
  assert.equal(sr.source.mach, "derived");
  // Stagnation temperature at Mach 3.2 at 80,000 ft: 216.65 (1 + 0.2 x 10.24) - 273.15 = 387 C (the SR-71's limit is 427).
  assert.ok(Math.abs(sr.cit - (216.65 * 3.048 - 273.15)) < 1e-6);
  // Spikes: forward to Mach 1.6, then aft about 1-5/8 in per 0.1 Mach, 26 in in all (flight manual, "Spikes").
  assert.ok(Math.abs(sr.left.spike - 26) < 1e-9);
  assert.equal(readSr71({ true_airspeed: 100 }).left.spike, 0);
  assert.equal(sr.gear, 0);
  // A snapshot field by name wins over the derived value.
  const s2 = readSr71({ mach: 2.5, keas: 400, gear: 0, afterburner_left: 0.5 });
  assert.equal(s2.mach, 2.5); assert.equal(s2.source.mach, "snapshot"); assert.equal(s2.left.afterburner, 0.5);
  for (const names of Object.values(SR71_FIELDS)) assert.ok(names.length >= 1);
});

test("shock cells: none for a subsonic jet, spacing by Prandtl and Pack for a supersonic one", () => {
  assert.equal(plume(1.5, 1, 1.56).cells, 0);
  const p = plume(4, 1, 1.56);
  const mj = Math.sqrt(2 / 0.3 * (4 ** (0.3 / 1.3) - 1));
  assert.ok(Math.abs(p.mj - mj) < 1e-12 && p.mj > 1.5);
  assert.ok(Math.abs(p.spacing - 1.306 * 1.56 * Math.sqrt(mj * mj - 1)) < 1e-12);
  assert.ok(p.length > p.spacing * p.cells);
  assert.ok(plume(4, 1, 1.56, 0.05).brightness < p.brightness, "thin air: a fainter plume");
  assert.equal(animateTowards(0, 1, 2, 8), 0.25);
});

test("scaffolding: the SR-71 on the Cessna's physics keeps its attitude and stands on the same contact plane", () => {
  const body = { eye: Float64Array.from([10, 20, -5]), fwd: Float64Array.from([1, 0, 0]), right: Float64Array.from([0, 1, 0]), down: Float64Array.from([0, 0, 1]) };
  const out = { eye: new Float64Array(3), fwd: new Float64Array(3), right: new Float64Array(3), down: new Float64Array(3) };
  scaffoldBody(body, out);
  // Cessna: the drawn origin = eye - CORE_EYE, its wheels GEAR_DRAWN below. SR-71: its wheels 1.90 below its own origin.
  const contact = -5 - CORE_EYE[2] + GEAR_DRAWN.main[2], cg = contact - SR71_CONTACT_Z;
  assert.ok(Math.abs(out.eye[2] - (cg + SR71_EYE_BODY[2])) < 1e-9);
  assert.ok(Math.abs(out.eye[0] - (10 - CORE_EYE[0] + SR71_EYE_BODY[0])) < 1e-9);
  const P = (q) => new URLSearchParams(q);
  assert.equal(visualAircraft(P("visual=sr71")), "sr71"); assert.equal(visualAircraft(P("vehicle=sr71")), "sr71"); assert.equal(visualAircraft(P("")), "c172");
  assert.equal(scaffolded(P("visual=sr71")), true); assert.equal(scaffolded(P("vehicle=sr71")), false);
});


test("look-around stays within the head's limits and recentres; orbit wraps; only the upper screen looks", () => {
  let v = { mode: "cockpit", yaw: 0, pitch: 0 };
  for (let i = 0; i < 100; i++) v = look(v, 50, 50);
  assert.ok(v.yaw <= 2.36 && v.pitch >= -0.96);
  for (let i = 0; i < 200; i++) v = recentre(v, FRAMING.c172.rest, 1 / 60);
  assert.equal(v.yaw, FRAMING.c172.rest.yaw); assert.equal(v.pitch, FRAMING.c172.rest.pitch);
  let c = { mode: "chase", yaw: 3.1, distance: 16, height: 3.5 };
  c = look(c, -100, 0);
  assert.ok(c.yaw >= -Math.PI && c.yaw <= Math.PI);
  c = look(c, 0, 10000); assert.ok(c.height / c.distance <= Math.tan(80 * Math.PI / 180) + 1e-9);
  assert.equal(looksAround("cockpit", 100, 400), true); assert.equal(looksAround("cockpit", 500, 400), false); assert.equal(looksAround("eye", 100, 400), false);
});
