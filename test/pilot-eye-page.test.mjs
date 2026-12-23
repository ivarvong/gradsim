// The pilot's height in the menu, on the real page (support/page.mjs): kept on the device, applied to the seat and the drawn seat,
// typed without flying, and never in a link.
import { test } from "node:test";
import assert from "node:assert/strict";
import { boot, frames, supported, stored, $ } from "./support/page.mjs";
import { SEAT } from "../web/aircraft/c172-geometry.js";
import { pilotFraming, viewCamera } from "../web/camera.js";

const skip = supported ? false : "this node cannot replace a module (module.registerHooks)";
stored.set("gradsim.pilotheight.v1", "193");
const sim = supported ? await boot("?mode=flight&vehicle=c172") : null;
const type = (id, value) => { $(id).value = value; $(id).fire("change"); frames(2); };

test("the height kept from the last visit is in the seat from the first frame", { skip }, () => {
  assert.deepEqual(sim.camera().seat, pilotFraming(193).seat);
  assert.equal($("pilotHeight").value, "193 cm");
  assert.ok(/6 cm higher and 10 cm back/.test($("pilotNote").textContent), $("pilotNote").textContent);
  assert.equal($("pilotSection").hidden, false);
});

test("typing a height moves the seat, clearing it brings today's view back, and nonsense changes nothing", { skip }, () => {
  type("pilotHeight", "5'4\"");
  assert.equal(stored.get("gradsim.pilotheight.v1"), "162.6");
  assert.ok(sim.camera().seat[0] > SEAT[0] && sim.camera().seat[2] > SEAT[2], "forward and down");
  type("pilotHeight", "quite tall");
  assert.equal(stored.get("gradsim.pilotheight.v1"), "162.6"); assert.ok(/Type a height/.test($("pilotNote").textContent));
  type("pilotSitting", "34 in");
  assert.equal(stored.get("gradsim.pilotsitting.v1"), "86.4");
  type("pilotSitting", ""); type("pilotHeight", "");
  assert.equal(stored.has("gradsim.pilotheight.v1"), false); assert.equal(stored.has("gradsim.pilotsitting.v1"), false);
  assert.deepEqual(sim.camera().seat, SEAT);
});

test("the seat's own keys still work on top of the height", { skip }, () => {
  type("pilotHeight", "193");
  sim.camera({ seatHeight: 0.02 }); frames(1);
  assert.equal(sim.camera().seatHeight, 0.02);
  const cam = () => ({ eye: [0, 0, 0], fwd: new Float64Array(3), right: new Float64Array(3), down: new Float64Array(3) }), body = { eye: [0, 0, 0], fwd: [1, 0, 0], right: [0, 1, 0], down: [0, 0, 1] };
  const at = (v) => { const c = { ...cam(), eye: new Float64Array(3) }; viewCamera(body, v, c); return c.eye[2]; };
  assert.ok(Math.abs(at({ ...sim.camera(), yaw: 0, pitch: 0 }) - (pilotFraming(193).seat[2] - 0.02)) < 1e-12);
  sim.camera({ seatHeight: 0 });
});

test("keys typed in the box do not reach the aircraft, and the height is in no link", { skip }, () => {
  let stopped = 0;
  $("pilotHeight").fire("keydown", { key: "1", code: "Digit1", stopPropagation() { stopped++; } });
  $("pilotHeight").fire("keydown", { key: "Escape", code: "Escape", stopPropagation() { stopped += 10; } });
  assert.equal(stopped, 1);
  type("pilotHeight", "193");
  assert.ok(!/193|pilot/i.test(sim.link()), "the address says nothing of the pilot");
});
