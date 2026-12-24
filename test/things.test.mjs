// The objects: shadow cascades, tree forms and impostor directions, the forest's index, the aircraft model.
import test from "node:test";
import assert from "node:assert/strict";
import { viewCamera, centreOfGravity, EYE_BODY } from "../web/camera.js";

test("views: the chase camera looks at the aircraft from behind, the cockpit turns about the body", () => {
  const body = { eye: new Float64Array([100, 50, -200]), fwd: new Float64Array([1, 0, 0]), right: new Float64Array([0, 1, 0]), down: new Float64Array([0, 0, 1]) };
  const out = { eye: new Float64Array(3), fwd: new Float64Array(3), right: new Float64Array(3), down: new Float64Array(3) };
  const cg = centreOfGravity(body);
  assert.deepEqual(cg, [100 - EYE_BODY[0], 50, -200 - EYE_BODY[2]]);
  viewCamera(body, { mode: "chase", distance: 16, height: 3 }, out);
  assert.ok(out.eye[0] < cg[0] - 15 && out.eye[2] < cg[2]);
  assert.ok(out.fwd[0] > 0.9 && Math.abs(Math.hypot(...out.right) - 1) < 1e-9 && out.right[1] > 0.99);
  viewCamera(body, { mode: "cockpit", yaw: Math.PI / 2 }, out);
  assert.ok(Math.abs(out.fwd[1] - 1) < 1e-9 && Math.abs(out.right[0] + 1) < 1e-9);
});

