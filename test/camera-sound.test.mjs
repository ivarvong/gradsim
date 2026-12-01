import { test } from "node:test";
import assert from "node:assert/strict";
import { placeTower, viewCamera, centreOfGravity, VIEWS, defaultView } from "../web/camera.js";
import { propVoice, windGain, jetGain, hornOn, createSound } from "../web/sound.js";

const near = (a, b, tol, what) => assert.ok(Math.abs(a - b) <= tol, `${what}: ${a} is not within ${tol} of ${b}`);

// Level, heading north: forward is north (x), right is east (y), down is z. Eye 0.1 m ahead of the c.g.
const bodyAt = (north) => ({
  eye: new Float64Array([north + 0.1, 0, -0.29]),
  fwd: new Float64Array([1, 0, 0]),
  right: new Float64Array([0, 1, 0]),
  down: new Float64Array([0, 0, 1]),
});
const cam = () => ({ eye: new Float64Array(3), fwd: new Float64Array(3), right: new Float64Array(3), down: new Float64Array(3) });

test("the tower is placed once, to the right and above, and it stays while the airplane moves", () => {
  assert.deepEqual(VIEWS, ["cockpit", "chase", "tower", "eye"]);
  assert.equal(defaultView("portrait"), "eye");
  const here = bodyAt(0);
  const eye = placeTower(here);
  const cg = centreOfGravity(here);
  near(eye[0], cg[0], 1e-9, "north");
  near(eye[1], cg[1] + 180, 1e-6, "180 m east");
  near(eye[2], cg[2] - 18, 1e-6, "18 m up");
  const out = cam();
  viewCamera(here, { mode: "tower", towerEye: eye, yaw: 0, pitch: 0 }, out);
  near(out.eye[1], eye[1], 1e-9, "the camera stands on the tower");
  // The airplane taxis 500 m north. The tower does not follow; the lens does.
  viewCamera(bodyAt(500), { mode: "tower", towerEye: eye, yaw: 0, pitch: 0 }, out);
  near(out.eye[0], eye[0], 1e-6, "the tower stayed");
  assert.ok(out.fwd[0] > 0.9, `it looks toward the airplane, north: ${out.fwd[0]}`);
});

test("a propeller note is two pulses a revolution, the wind grows with speed, and the horn is the reed", () => {
  const cruise = propVoice(2400);
  near(cruise.hz, 80, 1e-9, "2400 rpm is 80 Hz");
  assert.ok(cruise.gain > 0.2 && cruise.gain <= 0.3, cruise.gain);
  assert.equal(propVoice(0).gain, 0);
  assert.ok(windGain(0) < windGain(60));
  assert.ok(windGain(60) < windGain(120));
  assert.ok(windGain(400) <= 0.22);
  assert.ok(jetGain(3, true) > jetGain(3, false));
  assert.equal(hornOn(true), true);
  assert.equal(hornOn(0), false);
  const sound = createSound();
  sound.step(2400, 100, 0, false, true);
  assert.equal(sound.resume(), false, "node has no audio context, and step before one does not throw");
});
