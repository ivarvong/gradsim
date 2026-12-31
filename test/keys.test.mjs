// The key table (web/keys.js): one table for the page's key handler and for the key-help sheet.
import { test } from "node:test";
import assert from "node:assert/strict";
import { KEYS, keyRow, pressFor, isHoldKey, holdPairs, heldValues, helpGroups, allCodes } from "../web/keys.js";

const VEHICLES = ["c172", "sr71"];

test("every row is one line of the help and one thing the handler can do", () => {
  for (const row of KEYS) {
    assert.ok(row.group && row.keys && row.does, `a row lacks its words: ${JSON.stringify(row)}`);
    assert.ok(Object.keys(row.codes).length > 0, `${row.keys} has no key`);
    assert.ok(row.hold === true ? row.act === undefined : typeof row.act === "string", `${row.keys} is neither held nor an action`);
    if (row.hold) for (const pairs of Object.values(row.codes)) for (const [name, value] of pairs) assert.ok(typeof name === "string" && Math.abs(value) === 1);
  }
});

test("no key does two things in one aircraft", () => {
  for (const vehicle of VEHICLES) {
    for (const shift of [false, true]) {
      const seen = new Map();
      for (const row of KEYS) {
        if (row.only && row.only !== vehicle) continue;
        if (row.shift !== undefined && row.shift !== shift) continue;
        for (const code of Object.keys(row.codes)) {
          assert.ok(!seen.has(code), `${vehicle}${shift ? " with Shift" : ""}: ${code} is both "${seen.get(code)}" and "${row.does}"`);
          seen.set(code, row.does);
        }
      }
    }
  }
});

test("the keys the brief asked for, as the table has them", () => {
  const act = (code, shift, vehicle) => pressFor(code, shift, vehicle)?.act;
  assert.deepEqual(heldValues(["ArrowDown", "ArrowRight", "KeyA"]), { pitch: 1, roll: 1, rudder: -1, throttle: 0, trim: 0, mixture: 0, brakeLeft: 0, brakeRight: 0, starter: 0 });
  assert.equal(heldValues(["ArrowDown", "ArrowUp"]).pitch, 0, "opposite keys are no input");
  assert.equal(heldValues(["KeyW"]).throttle, 1);
  assert.equal(heldValues(["BracketLeft"]).trim, -1, "[ is nose down");
  assert.equal(heldValues(["BracketRight"]).trim, 1);
  assert.deepEqual([heldValues(["KeyB"]).brakeLeft, heldValues(["KeyB"]).brakeRight], [1, 1]);
  assert.deepEqual([heldValues(["Comma"]).brakeLeft, heldValues(["Comma"]).brakeRight], [1, 0]);
  assert.deepEqual([heldValues(["Period"]).brakeLeft, heldValues(["Period"]).brakeRight], [0, 1]);
  assert.equal(heldValues(["KeyX"]).mixture, -1, "X leans");
  assert.equal(heldValues(["KeyE"]).starter, 1);
  // Shift+B is the parking brake and does not hold the brakes; B alone holds them and toggles nothing.
  assert.equal(act("KeyB", true), "parkingBrake");
  assert.equal(isHoldKey("KeyB", true), false);
  assert.equal(isHoldKey("KeyB", false), true);
  assert.equal(pressFor("KeyB", false), null);
  // The conflicts that were: X is the mixture only, comma and full stop the brakes only; the radio has its own keys.
  assert.equal(pressFor("KeyX"), null);
  assert.equal(pressFor("Comma"), null);
  assert.equal(pressFor("Period"), null);
  assert.equal(act("Backquote"), "navStation");
  assert.deepEqual(pressFor("Semicolon"), { act: "obs", arg: -1, repeat: true });
  assert.deepEqual(pressFor("Quote", true), { act: "obs", arg: 1, repeat: true });
  for (const [code, name] of [["Backslash", "assist"], ["Backspace", "mouseYoke"], ["Slash", "help"], ["F1", "help"], ["Escape", "escape"], ["Space", "pause"], ["KeyR", "reset"],
    ["KeyF", "switchStart"], ["KeyP", "replay"], ["KeyL", "log"], ["KeyO", "copyLink"], ["KeyT", "time"], ["KeyM", "menu"], ["KeyC", "view"], ["KeyI", "instruments"],
    ["KeyQ", "autopilot"], ["KeyH", "carbHeat"], ["KeyN", "magnetos"], ["KeyU", "fuel"], ["KeyK", "cageDg"], ["KeyV", "navMode"], ["KeyJ", "directTo"]]) assert.equal(act(code), name, code);
  assert.deepEqual(pressFor("KeyG"), { act: "flaps", arg: 1, repeat: false });
  assert.deepEqual(pressFor("KeyY"), { act: "flaps", arg: -1, repeat: false });
  assert.deepEqual(pressFor("Minus"), { act: "altimeter", arg: -1, repeat: true });
  for (let d = 0; d < 10; d++) assert.equal(pressFor("Digit" + d), null, "a number key does nothing: 8 took the airplane away");
  assert.equal(pressFor("KeyQ", true).act, "autopilot", "a row that does not name Shift takes the key either way");
  assert.equal(keyRow("Tab"), null);
});

test("the SR-71 keeps its own switches and has none of the Cessna's", () => {
  for (const code of ["KeyG", "KeyK", "KeyH", "KeyU", "KeyN"]) assert.deepEqual(pressFor(code, false, "sr71"), { act: "sr71", arg: code, repeat: false });
  for (const code of ["KeyY", "KeyV", "Backquote", "Semicolon", "Quote", "KeyJ"]) assert.equal(pressFor(code, false, "sr71"), null, code);
  assert.deepEqual(holdPairs("KeyX", "sr71"), [], "no mixture");
  assert.deepEqual(holdPairs("KeyE", "sr71"), [], "no starter key");
  assert.equal(heldValues(["ArrowDown", "KeyB", "KeyX"], "sr71").pitch, 1);
  assert.equal(heldValues(["ArrowDown", "KeyB", "KeyX"], "sr71").mixture, 0);
  assert.equal(pressFor("Backslash", false, "sr71").act, "assist");
});

test("the help lists every key of the aircraft, grouped, and nothing else", () => {
  for (const vehicle of VEHICLES) {
    const groups = helpGroups(vehicle), rows = groups.flatMap((g) => g.rows);
    assert.equal(rows.length, KEYS.filter((r) => !r.only || r.only === vehicle).length);
    assert.equal(new Set(groups.map((g) => g.group)).size, groups.length, "each group once");
    assert.equal(groups[0].group, "Fly");
    for (const r of rows) assert.ok(r.keys && r.does);
    const main = rows.filter((r) => r.main).map((r) => r.keys);
    assert.ok(main.length >= 8 && main.length <= 12, `${vehicle}: a dozen at most to fly with, ${main.length}`);
    for (const k of ["Arrows", "W  S", "B", "Space", "M"]) assert.ok(main.includes(k), `${vehicle}: ${k}`);
  }
  const text = helpGroups("c172").flatMap((g) => g.rows).map((r) => `${r.keys}: ${r.does}`).join("\n");
  for (const phrase of ["Arrows", "Pause", "Reset", "final approach", "Parking brake", "Auto-rudder", "Mouse yoke", "This list"]) assert.ok(text.includes(phrase), `the help lacks "${phrase}"`);
  assert.ok(allCodes("c172").has("F1") && allCodes("c172").has("ArrowUp") && !allCodes("sr71").has("KeyY"));
});

test("seat height, lean and zoom have keys, with ranges and steps that come back to rest", async () => {
  const { SEAT_VIEW, seatViewStep } = await import("../web/camera.js");
  assert.deepEqual(pressFor("PageUp", false, "c172"), { act: "seat", arg: 1, repeat: true });
  assert.deepEqual(pressFor("PageDown", false, "c172"), { act: "seat", arg: -1, repeat: true });
  assert.deepEqual(pressFor("Home", false, "c172"), { act: "lean", arg: 1, repeat: true });
  assert.deepEqual(pressFor("End", false, "c172"), { act: "lean", arg: -1, repeat: true });
  assert.deepEqual(pressFor("Equal", true, "c172"), { act: "zoom", arg: 1, repeat: true });
  assert.deepEqual(pressFor("Minus", true, "c172"), { act: "zoom", arg: -1, repeat: true });
  // Without Shift the same keys are still the altimeter's; the SR-71 has no seat view and keeps them so with Shift too... as nothing.
  assert.equal(pressFor("Equal", false, "c172").act, "altimeter"); assert.equal(pressFor("Minus", false, "sr71").act, "altimeter");
  assert.equal(pressFor("Equal", true, "sr71"), null); assert.equal(pressFor("PageUp", false, "sr71"), null);
  for (const what of Object.keys(SEAT_VIEW)) {
    const r = SEAT_VIEW[what];
    let v = r.rest;
    for (let i = 0; i < 40; i++) v = seatViewStep(what, v, 1);
    assert.equal(v, r.max, `${what} stops at its most`);
    for (let i = 0; i < 80; i++) v = seatViewStep(what, v, -1);
    assert.equal(v, r.min, `${what} stops at its least`);
    v = r.rest;
    for (let i = 0; i < 3; i++) v = seatViewStep(what, v, 1);
    assert.notEqual(v, r.rest);
    for (let i = 0; i < 3; i++) v = seatViewStep(what, v, -1);
    assert.ok(Math.abs(v - r.rest) < 1e-9, `${what} comes back to rest: ${v}`);
  }
  assert.equal(seatViewStep("zoom", undefined, -1), 1, "no zooming out past the seat's own field");
});
