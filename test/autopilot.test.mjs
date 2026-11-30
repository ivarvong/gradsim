// The Tape autopilot as the page runs it: the compiled program under Tape's bundled host.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createAutopilot } from "../web/autopilot.js";

const wasm = readFileSync(new URL("../web/ext/autopilot.wasm", import.meta.url));
const autopilot = createAutopilot(wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.byteLength));
const level = { roll: 0, pitch: 0.14, heading: 2.6, target_heading: 2.6, target_pitch: 0.14 };

test("wings level and on heading, it asks for almost nothing", async () => {
  assert.deepEqual(await autopilot.steer(level), { ok: true, pitch: 100, roll: 0 });
});

test("a heading to the right gets right stick, to the left gets left, and never past its limits", async () => {
  const right = await autopilot.steer({ ...level, target_heading: 3.2 });
  const left = await autopilot.steer({ ...level, target_heading: 2.0 });
  const across_north = await autopilot.steer({ ...level, heading: 6.2, target_heading: 0.1 });
  assert.ok(right.roll > 0 && left.roll < 0 && across_north.roll > 0);
  assert.ok(Math.abs(right.roll) <= 400 && Math.abs(left.roll) <= 400);
});

test("banked past 60 degrees it lets go instead of answering", async () => {
  assert.deepEqual(await autopilot.steer({ ...level, roll: 1.2 }), { ok: false, why: "disengaged" });
});

test("a message that does not fit its types never reaches the program", async () => {
  const refused = await autopilot.steer({ ...level, roll: "steep" });
  assert.equal(refused.ok, false);
  assert.match(refused.why, /roll: expected a number/);
});
