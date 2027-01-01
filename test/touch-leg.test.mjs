// A whole leg and the stop after it, by pointer events alone at a phone's size (tools/cross-country/touch.mjs): whatever of a crossing
// needs a key or a mouse fails here. Nothing is drawn: that it is flown on a phone only a phone shows.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { supported } from "./support/page.mjs";
import { flyByTouch } from "../tools/cross-country/touch.mjs";

test("Westchester to Danbury with fingers alone: chosen in the list, flown, landed, parked, filled, started and off again", { skip: !supported }, async () => {
  const { done } = await flyByTouch(JSON.parse(readFileSync(new URL("../tools/cross-country/hpn-dxr.json", import.meta.url), "utf8"))[0]), said = JSON.stringify(done);
  assert.equal(done.chosen, "KDXR"); assert.equal(done.autopilot, 1, said); assert.equal(done.fastest, 8, said);
  assert.ok(done.touchdown.sink > -2.5 && Math.abs(done.touchdown.right) < 10, said); assert.match(done.card.lines[0], /past the threshold/);
  assert.equal(done.parked, "PARK", said); assert.ok(done.cut && done.filled > done.used && done.running && done.released === "BRAKE" && done.again && done.ends === "Flying", said);
});
