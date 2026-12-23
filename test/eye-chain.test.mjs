// What the drawn aircraft and the pilot's eye hang from: the point each core reports as its "eye". Read from the flying cores,
// at several loadings, and checked against the ground they stand on and the weight their legs carry. What happens from there to
// the screen is in eye-page-c172.test.mjs and eye-page-sr71.test.mjs (WebGL) and scripts/webgpu-node/eye.mjs (WebGPU).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadCore } from "../web/sim-host.js";
import { cameraFromSnapshot, newCamera } from "../web/render.js";
import { centreOfGravity, EYE_BODY, SR71_EYE_BODY, SR71_HERO_EYE, SR71_PILOT, SR71_SHIFT, SR71_CONTACT_Z, SR71_MAINS_X, SR71_TILT, levelSr71 } from "../web/camera.js";
import { B, GEAR } from "../web/lab/hero/aircraft/sr71/lines.js";
import { EYE } from "../web/lab/hero/aircraft/sr71/cockpit.js";
import { CORE_EYE, GEAR_DRAWN, GEAR_SETTLE, EYE_STATION, SEAT } from "../web/aircraft/c172-geometry.js";

const HERE = { rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [0, 0, 0] }, INCH = 0.0254;
const wasm = readFileSync(new URL("../web/sim.wasm", import.meta.url));
const near = (a, b, tol, what) => assert.ok(Math.abs(a - b) <= tol, `${what}: ${a.toFixed(4)}, not within ${tol} of ${b}`);
/** An aircraft standing on flat ground at height 0 for `seconds`: its snapshot and the frame it is drawn in. */
async function standing(vehicle, set, heading, seconds = 8) {
  const core = await loadCore(wasm);
  core.setVehicle(vehicle); set(core); core.init({ lat: 41.07, lon: -73.7, heading });
  const s0 = core.snapshot(), start = [s0.lat, s0.lon];
  core.step(core.schema.tick_hz * seconds, vehicle === "sr71" ? core.controls.map((n) => (n === "gear" || n === "sas" ? 1 : 0)) : core.schema.c172_neutral);
  const s = core.snapshot();
  return { s, start, body: cameraFromSnapshot(s, HERE, newCamera()) };
}
/** A point of a drawn airframe (its own axes, m) in the ground's frame, for the axes in which the core's eye is at `eye`. */
const placed = (body, eye, p) => { const o = centreOfGravity(body, eye); return [0, 1, 2].map((i) => o[i] + body.fwd[i] * p[0] + body.right[i] * p[1] + body.down[i] * p[2]); };
/** How far ahead of the centre of mass a point is, along the aircraft's own axis, m. The ground is at height 0. */
const ahead = (s, body, p) => (p[0] - s.north) * body.fwd[0] + (p[1] - s.east) * body.fwd[1] + (p[2] + s.altitude) * body.fwd[2];

test("the Cessna's eye point stays put in the airframe as the fuel burns, and the drawn airframe with it", async () => {
  for (const [scenario, heading] of [["", 0], ["fuel 10 10", 120], ["fuel 2 2", 290]]) {
    const { s, body } = await standing("c172", (c) => c.setScenario(scenario), heading);
    const station = (p) => s.cg_station - ahead(s, body, p) / INCH, what = scenario || "full";
    near(station(body.eye), 40.65, 0.01, `${what}: the eye point's station`);
    // So the drawn wheels are at the stations the core's legs have (core/src/c172/airframe.rs), and the pilot's eye at its own.
    near(station(placed(body, EYE_BODY, GEAR_DRAWN.main)), 58.2, 0.1, `${what}: the drawn main wheels' station`);
    near(station(placed(body, EYE_BODY, GEAR_DRAWN.nose)), -6.8, 0.1, `${what}: the drawn nose wheel's`);
    near(station(placed(body, EYE_BODY, CORE_EYE.map((v, i) => v + SEAT[i]))), EYE_STATION.fs, 0.01, `${what}: the pilot's eye's`);
  }
});

test("the Cessna is drawn standing on its tyres, and its legs give what its weight says they must", async () => {
  const { s, body } = await standing("c172", (c) => c.setScenario(""), 30, 12);
  // In the core's own axes the eye point is (0.10, 0, -0.29), its origin at FS 44.587 and the unloaded tyres 1.20 m under it, at FS 58.2
  // and -6.8: how far each is pushed into flat ground.
  const core = [0.10, 0, -0.29], tyre = (fs, y) => placed(body, core, [(44.587 - fs) * INCH, y, 1.20])[2], main = tyre(58.2, 1.27), left = tyre(58.2, -1.27), nose = tyre(-6.8, 0);
  near(main, GEAR_SETTLE, 0.002, "the right main leg"); near(left, GEAR_SETTLE, 0.002, "the left"); near(nose, 0.108, 0.003, "the nose leg");
  // Independently: springs of 52 and 23 kN/m (core/src/c172/airframe.rs) under 1088.6 kg.
  near((52000 * (main + left) + 23000 * nose) / (s.mass * 9.80665), 1, 0.01, "the legs' forces over the weight");
  // So the drawn tyres touch the ground, and do not stand in it.
  for (const side of [-1, 1]) near(placed(body, CORE_EYE, [GEAR_DRAWN.main[0], side * GEAR_DRAWN.main[1], GEAR_DRAWN.main[2]])[2], 0, 0.003, "a drawn main tyre");
  near(placed(body, CORE_EYE, GEAR_DRAWN.nose)[2], 0, 0.003, "the drawn nose tyre");
  // And the pilot's eye is where the drawing has it over the ground: WL 26 over tyres at WL -38.6 (1.64 m), the nose 1 degree down.
  const eye = placed(body, CORE_EYE, CORE_EYE.map((v, i) => v + SEAT[i]));
  near(-eye[2], (EYE_STATION.wl + 38.6) * INCH, 0.03, "the eye over the runway");
  // The check has teeth: the airframe hung from the core's own axes, as it was, stands 8 cm in the ground.
  assert.ok(placed(body, core, GEAR_DRAWN.main)[2] > 0.07);
});

// 49.5 and 33.5 tonnes.
const FUEL = [[0, 2000, 4000, 4000, 4000, 4000, 3000, 1000], [0, 0, 0, 3000, 3000, 0, 0, 0]];
test("the SR-71's eye point is at FS 230 of the core's airframe, and both drawn airframes are put on it by their stations", async () => {
  for (const fuel of FUEL) {
    const { s, body } = await standing("sr71", (c) => c.setSr71Start({ fuel, power: 0 }), 75, 6);
    // The centre of mass is where the core says: the chord starts at FS 787 and is 452.4 in long (core/src/sr71/fuel.rs).
    const mass = 787 + 452.4 * s.cg_mac, station = (p) => mass - ahead(s, body, p) / INCH, what = `centre of mass FS ${mass.toFixed(0)}`;
    near(station(body.eye), 230, 0.02, `${what}: the eye point's station`);
    // The baked model (WebGL): its main wheels at the core's FS 920 and on the ground; its pilot at FS 351.
    near(station(placed(body, SR71_EYE_BODY, [SR71_MAINS_X, 0, SR71_CONTACT_Z])), 920, 0.02, `${what}: the baked model's main wheels`);
    near(placed(body, SR71_EYE_BODY, [SR71_MAINS_X, 0, SR71_CONTACT_Z])[2], -0.05, 0.06, `${what}: and their height over the ground (the legs' stroke is not drawn: a light jet stands 10 cm up on them)`);
    near(station(placed(body, SR71_EYE_BODY, SR71_PILOT)), 351.1, 0.1, `${what}: the baked model's pilot`);
    // The WebGPU model's origin is FS 900.
    near(station(placed(body, SR71_HERO_EYE, [0, 0, 0])), 900, 0.02, `${what}: the WebGPU model's origin`);
    // It hangs nose-down on the core's attitude (levelSr71), about its main wheels: both its axles' wheels on the ground, and the eye as high over it as a real one's.
    const drawn = levelSr71(body), of = (p, b = drawn) => placed(b, SR71_HERO_EYE, [p[0], p[2], -(p[1] - 1.9 - GEAR.groundH)]), main = B(GEAR.main.s, GEAR.groundH, 0), nose = B(GEAR.nose.s, GEAR.noseH, 0);
    near(of(main)[2], -0.05, 0.06, `${what}: the WebGPU model's main wheels over the ground`); near(of(nose)[2], -0.08, 0.06, `${what}: its nose wheels`);
    near(of(EYE)[2], -2.9, 0.06, `${what}: its pilot's eye`);
    near(station(of([0, 0, 0])) - station(placed(body, SR71_HERO_EYE, [0, 0, 0])), 0, 5, `${what}: the tilt moves nothing fore and aft`);
    for (const [u, v, want] of [["fwd", "fwd", Math.cos(SR71_TILT)], ["down", "down", Math.cos(SR71_TILT)], ["fwd", "down", 0]]) near(drawn[u].reduce((q, x, i) => q + x * (v === "down" && u === "fwd" ? drawn : body)[v][i], 0), want, 1e-9, `${u} ${v}`);
    assert.ok(of(nose, body)[2] < -0.5, "untilted, the nose wheels hang half a metre up");
    // As it was, the pilot's own place taken for the core's point: 140 in too far forward.
    assert.ok(Math.abs(station(placed(body, SR71_PILOT, SR71_PILOT)) - 351) > 100);
  }
  assert.deepEqual(SR71_SHIFT.map((v, i) => +(v + SR71_EYE_BODY[i]).toFixed(9)), SR71_PILOT);
});
