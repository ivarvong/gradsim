// The SR-71 on the same page (?vehicle=sr71), under node (test/support/page.mjs): the shared controls keep working
// for it, it keeps its own switches, and the auto-rudder only holds the centreline on the ground.
import { test } from "node:test";
import assert from "node:assert/strict";
import { YOKE } from "../web/pilot.js";
import { supported, boot, frames, fly, keyDown, keyUp, press, $, drawn } from "./support/page.mjs";

const skip = supported ? false : "this node cannot replace a module (module.registerHooks)";
const sim = supported ? await boot("?mode=flight&vehicle=sr71") : null;
const get = (name) => sim.core.get(name);

test("the SR-71's sheet and key list are its own", { skip }, () => {
  assert.equal($("vehicle").value, "sr71");
  assert.equal($("weatherLine").hidden, true, "it flies in standard air only");
  assert.deepEqual($("start").children.slice(0, 2).map((o) => o.textContent), ["Westchester County, runway 16", "Westchester County, Mach 3 at 75,000 ft"]);
  assert.equal($("sysBtn").hidden, true, "the Systems sheet is the Cessna's");
  const rows = sim.keys().flatMap((g) => g.rows).map((r) => `${r.keys}: ${r.does}`).join("\n");
  for (const phrase of ["Landing gear", "Drag chute", "Stability augmentation", "Arrows", "Parking brake", "Auto-rudder"]) assert.ok(rows.includes(phrase), `no "${phrase}"`);
  for (const phrase of ["Flaps", "Mixture", "Magnetos", "OBS"]) assert.ok(!rows.includes(phrase), `the SR-71 has no "${phrase}"`);
});

test("on the runway: its switches answer their keys, the brakes hold, and the auto-rudder keeps the roll on the line", { skip }, () => {
  press("Space"); frames(3);
  assert.equal(sim.paused(), false);
  assert.ok(sim.annunciationsShown().some((a) => a.text === "HOLD W: FULL POWER. AT 180 KT PULL"), "what to do first is said as it starts");
  assert.equal(sim.sr71().gear, 1);
  press("KeyH"); assert.equal(sim.sr71().sas, 0, "H is the SAS here, not carburettor heat"); press("KeyH");
  press("KeyY"); press("KeyV"); press("Backquote");           // the Cessna's keys do nothing
  press("KeyB", { shiftKey: true }); frames(2);
  assert.equal(sim.controls().parkingBrake, true);
  assert.equal(sim.controls().flown.brakeLeft, 1, "the parking brake is the SR-71's one brake");
  keyDown("KeyW"); fly(1);
  // (Full afterburner drags the wheels through the brakes, as it does the real aircraft's: no claim that it stays.)
  assert.ok(sim.annunciations().includes("parkroll"), "power against the parking brake: the page says so");
  assert.ok(drawn.some((t) => t.startsWith("PARKING BRAKE SET")), "on the annunciation line");
  press("KeyB", { shiftKey: true });
  const heading = get("heading"), north = get("north"), east = get("east");
  let across = 0, lines = 0, n = 0;
  for (let i = 0; i < 20 * 60; i++) {
    frames(1);
    across = Math.max(across, Math.abs((get("east") - east) * Math.cos(heading) - (get("north") - north) * Math.sin(heading)));
    if (get("ground_speed") > 2) { n++; if (sim.controls().assist.line) lines++; }
  }
  keyUp("KeyW");
  assert.ok(get("ground_speed") > 60, `rolling at ${get("ground_speed").toFixed(0)} m/s`);
  assert.equal(get("status"), 0);
  assert.equal(lines, n, "the centreline was found on every frame");
  // The published heading the aircraft starts on is a whole degree; the line between the runway's ends is not quite it.
  assert.ok(across < 3, `within three metres of the line it started on (${across.toFixed(2)} m)`);
  assert.ok(Math.abs(get("heading") - heading) < 0.5 * Math.PI / 180, "and straight");
});

test("at Mach 3 the auto-rudder stands aside and a held arrow is a small input", { skip }, () => {
  press("KeyF"); frames(2);
  assert.ok(get("mach") > 2.9 && get("contacts") === 0, "F: cruising");
  assert.ok(!sim.annunciationsShown().some((a) => a.text.includes("FINAL")), "the Cessna's hint for a final approach is not shown");
  fly(3);
  assert.deepEqual(sim.controls().assist, { on: true, rudder: 0, line: false }, "on, and commanding nothing in the air: the SAS has the yaw");
  keyDown("ArrowDown"); fly(2);
  const pulled = sim.controls().yoke.pitch;
  keyUp("ArrowDown");
  assert.equal(pulled, YOKE.pitch.floor, "far above rotation speed a held key is the floor of the throw, not the stop");
  fly(2);
  assert.equal(get("status"), 0, "still flying");
  assert.equal(sim.controls().yoke.pitch, 0, "let go, the yoke centres");
});

test("a flight started again in cruise is drawn with its wheels up at once, not on their way from the runway", { skip }, async () => {
  const { createSr71Page } = await import("../web/sr71-page.js");
  const page = await createSr71Page(sim.core, { bytes: async () => { throw new Error("no program"); }, end: { id: "16" }, ground: () => 0, places: {} }), input = {};
  sim.start("runway"); page.reset(input, false);
  assert.equal(page.visual(sim.core.snapshot()).gear, 1);
  sim.start("cruise"); page.reset(input, true);
  assert.equal(page.visual(sim.core.snapshot()).gear, 0);
});
