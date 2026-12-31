// The flight page's controls, flown under node (test/support/page.mjs): the real page module, core and world behind
// a stub of the browser. Keys are events on the window, as a script or a keyboard sends them. One flight, in order.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { KEYS, heldValues, helpGroups } from "../web/keys.js";
import { TRIM, SETTING_KEYS, shape, MOUSE } from "../web/fly.js";
import { supported, boot, frames, fly, idle, keyDown, keyUp, press, hold, $, drawn, stored, pads, standardPad, windowEvent, documentEvent } from "./support/page.mjs";

const page = readFileSync(new URL("../web/flight-page.js", import.meta.url), "utf8");
const inputs = page + readFileSync(new URL("../web/aircraft/runtime.js", import.meta.url), "utf8");
const html = readFileSync(new URL("../web/index.html", import.meta.url), "utf8");
const KT = 0.514444, DEG = Math.PI / 180;
const near = (a, b, tol, what) => assert.ok(Math.abs(a - b) <= tol, `${what}: ${a} is not within ${tol} of ${b}`);

test("the page has an action for every key that acts, and reads every held name", () => {
  const at = page.indexOf("const KEY_ACTIONS = {");
  assert.ok(at > 0, "flight-page.js has no KEY_ACTIONS table");
  const block = page.slice(at, page.indexOf("\n};", at));
  for (const act of new Set(KEYS.filter((r) => r.act).map((r) => r.act))) assert.ok(new RegExp(`\\n  ${act}[:(]`).test(block), `no action "${act}" in the page`);
  for (const name of Object.keys(heldValues([]))) assert.ok(new RegExp(`\\bheld\\.${name}\\b`).test(inputs), `no input adapter reads held.${name}`);
  assert.ok(!/isTrusted/.test(page), "synthetic key events must drive the page as real ones do");
  assert.ok(!/stick\.js/.test(page), "the old reader is gone");
});

test("every element the page asks for by id is in index.html", () => {
  const made = new Set(["sr71sw", "coreNote"]);           // created by the page itself
  const ids = new Set();
  for (const m of page.matchAll(/(?:\$|tap|press|sheetOpen)\("([A-Za-z][\w-]*)"/g)) ids.add(m[1]);
  for (const m of page.matchAll(/getElementById\("([\w-]+)"\)/g)) ids.add(m[1]);
  assert.ok(ids.size > 45, "the scan found the page's ids");
  for (const id of ids) if (!made.has(id)) assert.ok(html.includes(`id="${id}"`), `index.html has no #${id}`);
  const controls = html.slice(html.indexOf('id="bindings"'), html.indexOf('id="bindings"') + 1200);
  for (const phrase of ["left stick", "right stick", "rudder", "d-pad", "trim", "throttle"]) assert.ok(controls.includes(phrase), `the Controls sheet lacks "${phrase}"`);
  // And the other way: a button nothing listens to is a button that does nothing. (Fourteen were kept "never shown" until 31 December 2026.)
  for (const [, id] of html.slice(html.indexOf("<canvas")).matchAll(/<(?:button|select|input)[^>]*\bid="([\w-]+)"/g)) assert.ok(page.includes(`"${id}"`), `nothing in the page uses #${id}`);
});

const skip = supported ? false : "this node cannot replace a module (module.registerHooks)";
const sim = supported ? await boot("?mode=flight") : null;
const controls = () => sim.controls();
const get = (name) => sim.core.get(name);
/** Fly until `done()` or for `seconds`; `each` runs before every frame (a pilot's hands). */
function until(done, seconds, each = () => {}) { for (let i = 0; i < seconds * 60 && !done(); i++) { each(); frames(1); } return done(); }
const want = (() => { const down = new Set(); return (code, on) => { if (on && !down.has(code)) { down.add(code); keyDown(code); } else if (!on && down.has(code)) { down.delete(code); keyUp(code); } }; })();
/** Keep the wings level with the arrow keys, as the take-off of test/pilot.test.mjs does. */
const wingsLevel = () => { const roll = get("roll"); want("ArrowLeft", roll > 1 * DEG); want("ArrowRight", roll < -1 * DEG); };

const open = (id) => $(id).classList.contains("open"), choose = (id, v) => { $(id).value = v; $(id).fire("change"); };
const told = () => sim.annunciationsShown().map((a) => a.text);
test("it opens in the seat on the runway, waiting under one sheet: what is flown, from where, in what air, at what time", { skip }, () => {
  assert.equal(sim.paused(), true, "the flight waits while the sheet is up");
  assert.equal(sim.camera().mode, "cockpit");
  assert.equal(open("menu"), true); assert.equal(document.body.classList.contains("before"), true, "and the flight's own buttons wait too");
  const shows = (id) => $(id).children.find((o) => o.value === $(id).value).textContent;
  assert.deepEqual(["vehicle", "start", "weather", "time"].map(shows), ["Cessna 172P", "Westchester County, runway 16", "Calm", "Now"]);
  const c = controls();
  assert.equal(c.device, "keyboard");
  assert.deepEqual(c.assist, { on: true, rudder: 0, line: false }, "no rudder axis: the auto-rudder is on");
  assert.equal(c.parkingBrake, false, "the parking brake starts off");
  assert.deepEqual(c.flown, { pitch: 0, roll: 0, rudder: 0, trim: 0, throttle: 0, brakeLeft: 0, brakeRight: 0, flaps: 0 });
});

test("a choice made on the sheet is made at once, and the flight still waits for Fly", { skip }, () => {
  const tick = get("tick"), going = [];
  choose("weather", "xwind"); choose("start", "hpn/final");
  assert.equal(get("contacts"), 0, "on final"); assert.match(location.search, /start=final&scenario=xwind/);
  assert.equal(sim.paused(), true); assert.equal(open("menu"), true); assert.equal($("start").value, "hpn/final");
  choose("weather", "calm"); choose("start", "hpn/runway"); assert.equal(get("tick"), tick);
  const assign = location.assign; location.assign = (u) => going.push(u);
  choose("time", "noon"); const t = new URLSearchParams(location.search).get("t"); assert.match(t, /T(16|17):/, "noon at Westchester is near 17 UTC");
  choose("vehicle", "sr71"); choose("weather", "wx:live");
  location.assign = assign;
  assert.deepEqual(going, [`/?mode=flight&vehicle=sr71&t=${t}&v=1`, "/?mode=flight&wx=live&v=1"], "another vehicle or real weather is another address");
  choose("time", "now");
  // Settings is a page of the sheet: closing it comes back to Fly, and so does a touch beside it.
  $("settingsBtn").fire("click"); assert.equal(open("settings"), true); press("Escape"); assert.deepEqual([open("menu"), open("settings"), sim.paused()], [true, false, true]);
  $("c").fire("pointerdown", { pointerId: 3, clientX: 5, clientY: 5, button: 0, pointerType: "mouse" }); assert.deepEqual([open("menu"), sim.paused()], [true, true]);
});

test("? and F1 open the list of every key without pausing; Escape or the same key closes it", { skip }, () => {
  assert.ok(press("Space").defaultPrevented, "Space is the page's");
  assert.equal(sim.paused(), false, "Space starts the flight");
  assert.equal(open("menu"), false); assert.equal(document.body.classList.contains("before"), false);
  frames(2);
  assert.ok(told().includes("RWY 16: HOLD W, PULL AT 55 KT"), "and what to do first is said at the top edge: " + told());
  press("Slash", { shiftKey: true });
  assert.equal($("help").classList.contains("open"), true);
  assert.equal(sim.paused(), false, "the help does not pause");
  const text = $("helpBody").text;
  for (const g of helpGroups("c172")) { assert.ok(text.includes(g.group)); for (const r of g.rows) assert.ok(text.includes(r.keys) && text.includes(r.does), `the sheet lacks ${r.keys}`); }
  assert.deepEqual(sim.keys(), helpGroups("c172"));
  press("Escape");
  assert.equal($("help").classList.contains("open"), false);
  assert.ok(press("F1").defaultPrevented, "F1 does not open the browser's help");
  assert.equal($("help").classList.contains("open"), true);
  press("F1");
  assert.equal($("help").classList.contains("open"), false);
  assert.equal(frames(3), 3, "and the flight is still running");
});

test("a controller with a rudder axis turns the auto-rudder off by default, flies, and its Start button pauses and resumes", { skip }, async () => {
  pads.push(standardPad({ axes: [0, 1, 0, 0] }));
  windowEvent("gamepadconnected", { gamepad: pads[0] });
  fly(0.1);
  let c = controls();
  assert.equal(c.device, "gamepad");
  assert.equal(c.flown.pitch, 1, "the left stick pulled back is a pull");
  assert.equal(c.assist.on, false, "a rudder axis: the pedals are the pilot's unless they say otherwise");
  pads[0] = standardPad({ axes: [0, 0, 1, 0] });
  fly(0.1);
  assert.equal(controls().flown.rudder, 1, "the right stick is the rudder");
  pads[0] = standardPad({ down: [9] });
  frames(2);
  assert.equal(sim.paused(), true, "Start pauses");
  pads[0] = standardPad();
  await idle(250);
  pads[0] = standardPad({ down: [9] });
  await idle(250);
  assert.equal(sim.paused(), false, "and Start resumes a paused flight, which draws no frames");
  pads[0] = standardPad({ down: [1] });
  frames(2);
  assert.equal(controls().parkingBrake, true, "B on the pad is the parking brake");
  pads[0] = standardPad();
  frames(2);
  pads[0] = standardPad({ down: [1] });
  frames(2);
  assert.equal(controls().parkingBrake, false);
  pads.length = 0;
  windowEvent("gamepaddisconnected", {});
  fly(0.1);
  c = controls();
  assert.equal(c.device, "keyboard");
  assert.equal(c.assist.on, true, "the controller gone, the default is on again");
  assert.equal(stored.has(SETTING_KEYS.assist), false, "a default is not a stored choice");
});

test("keys only: full power, the auto-rudder holds the heading down the runway, a pull at 55 kt and it flies", { skip }, () => {
  press("KeyR");
  const heading = get("heading"), north = get("north"), east = get("east");
  drawn.length = 0;
  hold("KeyW", 2);
  assert.equal(sim.input.throttle, 1, "two seconds of W is full power");
  let across = 0, lines = 0, n = 0, rudder = 0;
  assert.ok(until(() => get("indicated_airspeed") > 55 * KT, 40, () => {
    const c = controls();
    across = Math.max(across, Math.abs((get("east") - east) * Math.cos(heading) - (get("north") - north) * Math.sin(heading)));
    if (get("ground_speed") > 2) { n++; if (c.assist.line) lines++; rudder = Math.max(rudder, c.flown.rudder); }
  }), "it reaches 55 kt");
  assert.equal(lines, n, "the runway's centreline was found on every frame of the roll");
  assert.ok(across < 2, `the roll stayed within two metres of the line it started on (${across.toFixed(2)} m)`);
  assert.ok(rudder > 0.1, `with right rudder, which the propeller asks for: ${rudder.toFixed(3)}`);
  assert.deepEqual(controls().yoke, { pitch: 0, roll: 0, rudder: 0 }, "the pilot never touched a yoke key or a pedal");
  assert.ok(drawn.includes("AUTO RUDDER ON"), "the start of the flight says the auto-rudder is on");
  assert.ok(drawn.includes("AUTO RUDDER"), "and the indicator keeps saying so");
  // Rotate: hold the down arrow until the nose is up. A held key is not the stop at once.
  keyDown("ArrowDown");
  frames(6);
  const tap = controls().yoke.pitch;
  // With the attitude hold (pilot.js stepKeyHold, 12 December 2026) the pull is the elevator that starts the nose up at
  // 4 deg/s, which at 55 kt is 0.09 of the throw; the sprung yoke's 0.05 was the bound here before (0.01..0.08).
  assert.ok(tap > 0.01 && tap < 0.15, `a tenth of a second of pull is ${tap.toFixed(3)} of the throw`);
  assert.ok(until(() => get("pitch") > 7.5 * DEG && get("agl") > 1, 8, wingsLevel), "it rotates and lifts off");
  keyUp("ArrowDown");
  until(() => false, 3, () => { wingsLevel(); want("ArrowDown", get("pitch") < 6 * DEG); });
  want("ArrowDown", false); want("ArrowLeft", false); want("ArrowRight", false);
  assert.equal(get("contacts"), 0);
  assert.equal(get("status"), 0, "still flying");
  assert.ok(get("agl") > 3, `airborne, ${get("agl").toFixed(1)} m up`);
  const c = controls();
  assert.equal(c.assist.line, false, "no centreline in the air");
  assert.ok(Math.abs(get("specific_force_y") / 9.80665) < 0.05, "the ball is near the middle");
  assert.equal(c.stall, false);
});

test("trim: a tap of ] is one small step nose up, holding it runs the wheel, and the position is drawn", { skip }, () => {
  const t0 = sim.input.trim;
  press("BracketRight");
  near(sim.input.trim - t0, TRIM.tap, 1e-12, "a tap between two frames");
  fly(0.2);
  near(sim.input.trim - t0, TRIM.tap, 1e-12, "and nothing more after it");
  hold("BracketRight", 1.3);
  near(sim.input.trim - t0, 2 * TRIM.tap + TRIM.rate * (1.3 - TRIM.delay), 0.004, "held for 1.3 s");
  const t1 = sim.input.trim;
  press("BracketLeft");
  near(sim.input.trim - t1, -TRIM.tap, 1e-12, "[ is nose down");
  frames(1);
  near(controls().flown.trim, sim.input.trim, 0.001, "what is flown is the wheel's position");
  // The rocker on a touch screen does the same.
  const t2 = sim.input.trim;
  $("trimDn").fire("pointerdown"); fly(1.3); $("trimDn").fire("pointerup");
  near(sim.input.trim - t2, -(TRIM.tap + TRIM.rate * (1.3 - TRIM.delay)), 0.004, "the rocker held");
});

test("flaps, brakes and the parking brake, and what the screen says of them", { skip }, () => {
  press("KeyG"); frames(1);
  assert.equal(controls().flown.flaps, 10, "G: one notch");
  press("KeyY"); frames(1);
  assert.equal(controls().flown.flaps, 0, "Y: up again");
  keyDown("Comma"); frames(1);
  assert.deepEqual([controls().flown.brakeLeft, controls().flown.brakeRight], [1, 0], "comma is the left brake");
  keyUp("Comma"); keyDown("Period"); frames(1);
  assert.deepEqual([controls().flown.brakeLeft, controls().flown.brakeRight], [0, 1], "full stop is the right brake");
  keyUp("Period"); drawn.length = 0; keyDown("KeyB"); frames(1);
  assert.deepEqual([controls().flown.brakeLeft, controls().flown.brakeRight], [1, 1], "B is both");
  assert.ok(drawn.includes("BRAKES"));
  keyUp("KeyB"); frames(1);
  assert.deepEqual([controls().flown.brakeLeft, controls().flown.brakeRight], [0, 0], "and only while held");
  drawn.length = 0;
  press("KeyB", { shiftKey: true }); frames(2);
  assert.equal(controls().parkingBrake, true, "Shift+B sets the parking brake");
  assert.deepEqual([controls().flown.brakeLeft, controls().flown.brakeRight], [1, 1], "which holds both brakes with no key down");
  assert.ok(drawn.includes("PARK BRAKE"));
  assert.equal($("brake").textContent, "PARK");
  assert.ok(sim.annunciations().includes("park"));
  press("KeyB", { shiftKey: true }); frames(2);
  assert.equal(controls().parkingBrake, false);
  assert.deepEqual([controls().flown.brakeLeft, controls().flown.brakeRight], [0, 0]);
  press("KeyB", { shiftKey: true }); frames(1);
  assert.equal(controls().parkingBrake, true);
  assert.equal($("brake").style.visibility, "", "a set brake is on the screen, in the air too");
  $("brake").fire("pointerdown"); $("brake").fire("pointerup"); frames(1);
  assert.equal(controls().parkingBrake, false, "pressing the brake lets the parking brake off");
  assert.equal($("brake").style.visibility, "hidden", "in the air there is no brake to press");
});

test("with the keys there is no brake button, flap selector or lever on the screen: a change is said once; a finger brings them back", { skip }, () => {
  assert.equal(sim.hands(), "keys", "no coarse pointer and the keys in use");
  assert.equal($("thumbs").style.display, "none");
  assert.equal($("trims").style.display, "none", "nor a trim rocker: the trim's mark is on the indicator");
  drawn.length = 0;
  press("KeyG"); press("KeyG"); frames(1);
  assert.deepEqual(told().filter((t) => t.startsWith("FLAPS")), ["FLAPS 20"], "two notches say one thing");
  assert.ok(drawn.some((t) => /^THR \d+ %$/.test(t)), "the throttle is a number at the edge");
  press("KeyY"); press("KeyY"); frames(1);
  assert.ok(told().includes("FLAPS UP"));
  press("KeyB", { shiftKey: true }); frames(1); press("KeyB", { shiftKey: true }); frames(1);
  assert.ok(told().includes("PARK BRAKE OFF"));
  // A finger on the screen: its controls come back, where the layout has them, and the lever takes a touch again.
  windowEvent("pointerdown", { pointerType: "touch" }); frames(1);
  assert.equal(sim.hands(), "touch");
  assert.equal($("thumbs").style.display, "flex");
  assert.equal($("trims").style.display, "flex");
  const l = sim.layout();
  assert.equal($("thumbs").style.left, l.thumbs.x + "px");
  drawn.length = 0;
  press("KeyG"); frames(1);
  assert.equal(sim.hands(), "keys", "and a key takes them off again");
  assert.equal($("thumbs").style.display, "none");
  press("KeyY"); frames(1);
  windowEvent("pointerdown", { pointerType: "mouse" }); frames(1);
  assert.equal(sim.hands(), "keys", "a mouse changes nothing");
});

test("the keys that collided: X is the mixture only, comma and full stop the brakes only, the radio has its own", { skip }, () => {
  const radio = sim.radio.state, before = { ...radio };
  hold("KeyX", 0.5); hold("Comma", 0.1); hold("Period", 0.1);
  assert.deepEqual({ ...radio }, before, "none of them turned a radio knob");
  press("Backquote");
  assert.equal(radio.station, before.station + 1, "` is the next station");
  press("Backquote", { shiftKey: true });
  assert.equal(radio.station, before.station);
  press("Quote"); press("Quote", { repeat: true });
  assert.equal(radio.obs, (before.obs + 2) % 360, "' turns the OBS up, and repeats while held");
  press("Semicolon", { shiftKey: true });
  assert.equal(radio.obs, (before.obs + 2 - 10 + 360) % 360, "Shift+; is ten degrees down");
  press("KeyV"); assert.equal(radio.mode, (before.mode + 1) % 3); press("KeyV", { shiftKey: true });
  hold("KeyZ", 1);
  // The browser's own shortcuts are not the aircraft's: Ctrl+R must not reset the flight.
  const tick = get("tick");
  assert.equal(press("KeyR", { ctrlKey: true }).defaultPrevented, false);
  frames(1);
  assert.ok(get("tick") > tick, "the flight went on");
  // A key that repeats does not toggle a switch back and forth.
  press("KeyH"); press("KeyH", { repeat: true }); frames(1);
  assert.ok(sim.annunciations().includes("heat"), "carburettor heat on, once");
  press("KeyH");
});

test("the auto-rudder: \\ switches it and the choice is kept on this device; sim.assist is for this load only", { skip }, () => {
  assert.equal(controls().assist.on, true);
  drawn.length = 0;
  press("Backslash"); frames(2);
  assert.equal(controls().assist.on, false);
  assert.equal(stored.get(SETTING_KEYS.assist), "off");
  assert.ok(drawn.some((t) => t.startsWith("AUTO RUDDER OFF")), JSON.stringify(drawn));
  assert.equal(controls().assist.rudder, 0);
  near(controls().flown.rudder, 0, 0.001, "the pedals are the pilot's, who is not on them");
  hold("KeyD", 0.5);
  press("Backslash"); frames(2);
  assert.equal(stored.get(SETTING_KEYS.assist), "on");
  assert.deepEqual(Object.keys(sim.assist(false)), ["on", "rudder", "line"]);
  assert.equal(controls().assist.on, false);
  assert.equal(stored.get(SETTING_KEYS.assist), "on", "sim.assist stores nothing");
  assert.equal(sim.assist(true).on, true);
  // The pilot's feet take the pedals from it while they are on them.
  keyDown("KeyA"); fly(1);
  const feet = controls();
  assert.ok(feet.yoke.rudder < -0.15, `A is left rudder (${feet.yoke.rudder.toFixed(2)})`);
  near(feet.flown.rudder, feet.yoke.rudder, 0.001, "flown as given");
  keyUp("KeyA");
});

test("the mouse: a drag flies with a dead centre, and Backspace gives the mouse to the yoke until it is turned off", { skip }, () => {
  // The mouse's own law, so with the keys' attitude hold off: on, the yoke it was holding the attitude with centres
  // over the first moments of the drag and is added to the hand (measured in test/feel-page.test.mjs).
  sim.keyHold(false); fly(1);
  const down = { pointerId: 7, clientX: 400, clientY: 600, button: 0, pointerType: "mouse" };
  $("c").fire("pointerdown", down);
  $("c").fire("pointermove", { ...down, clientX: 400 + MOUSE.radius, clientY: 603 });
  // The stick follows the hand on a short time constant and centres on the yoke's when the hand lets go (pilot.js
  // stepHand, 7 December 2026; before, both were a step within the frame).
  frames(1);
  assert.ok(controls().flown.roll > 0.05 && controls().flown.roll < 0.5, `one frame into a full drag right the stick is on its way: ${controls().flown.roll}`);
  frames(30);
  const full = controls().flown.roll;
  assert.ok(full >= 0.35 && full <= 1, `a full drag right is the throw the airspeed leaves (the keys' own authority): ${full}`);
  frames(10); near(controls().flown.roll, full, 0.03, "and it stays there");
  assert.equal(controls().flown.pitch, 0, "three pixels down is inside the dead centre");
  $("c").fire("pointerup", down); frames(6);
  assert.ok(controls().flown.roll > 0.2 * full && controls().flown.roll < 0.7 * full, `let go, it centres as the yoke does: ${controls().flown.roll} after a tenth of a second`);
  frames(120);
  assert.equal(controls().flown.roll, 0, "released, the drag is over");
  press("Backspace");
  assert.deepEqual(controls().mouseYoke, { on: true, locked: true });
  assert.equal(controls().device, "mouse");
  assert.equal(stored.get(SETTING_KEYS.mouseYoke), "on");
  documentEvent("mousemove", { movementX: MOUSE.lockRadius / 2, movementY: 2 * MOUSE.lockRadius }); frames(1);
  near(controls().flown.roll, shape(0.5, MOUSE.dead), 0.001, "half the travel to the right");
  assert.equal(controls().flown.pitch, 1, "back to the stop is a full pull");
  frames(30);
  near(controls().flown.roll, shape(0.5, MOUSE.dead), 0.001, "it stays where it is put");
  $("c").fire("pointerdown", down); frames(1);
  assert.deepEqual([controls().flown.roll, controls().flown.pitch], [0, 0], "a click centres it");
  document.exitPointerLock();
  assert.deepEqual(controls().mouseYoke, { on: true, locked: false }, "Escape lets the mouse go; the setting stays");
  $("c").fire("pointerdown", down);
  assert.equal(controls().mouseYoke.locked, true, "and a click on the view takes it again");
  press("Backspace");
  assert.deepEqual(controls().mouseYoke, { on: false, locked: false });
  assert.equal(stored.get(SETTING_KEYS.mouseYoke), "off");
  assert.equal(controls().device, "keyboard");
  // The button comes up (this test left it down, a drag without end, which the sprung yoke did not notice), and the
  // keys' hold is on again as a visitor has it.
  $("c").fire("pointerup", down); sim.keyHold(true);
});

test("the flight replays bit for bit: the auto-rudder and the yoke are input, and a replay runs neither", { skip }, () => {
  assert.equal(get("status"), 0, "the flight is still good");
  const log = sim.log();
  assert.ok(log.split("\n").length > 100, "a log with the flight's inputs");
  sim.replay();
  assert.equal(sim.mode(), "replay");
  assert.ok(until(() => sim.mode() === "stopped", 120), "the replay ends");
  assert.ok(sim.message().startsWith("Replay matched bit-for-bit"), sim.message());
});

test("on final and back to the runway, with F and from the Flight sheet; pause and start over", { skip }, () => {
  press("KeyF"); frames(2);
  assert.equal(sim.mode(), "live");
  assert.ok(get("contacts") === 0 && get("agl") > 30, "F: on final");
  const said = () => told().join(" | ");
  assert.ok(said().includes("FINAL RWY 16"), said());
  assert.equal(sim.message(), "", "the hint is an annunciation at the top edge, not a box over the view");
  // Established (spawn-trim.js): the first twelve seconds were flown before this frame, to 65 KIAS with flaps 20 on the
  // glide path, and the levers are where that leaves them.
  assert.ok(said().includes("65 KT, FLAPS 20"), said());
  assert.ok(get("tick") >= 12 * 120, "the settle is part of the flight");
  assert.equal(controls().flown.flaps, 20);
  near(get("flap_left"), 20, 0.01, "flaps run");
  near(get("indicated_airspeed") / KT, 65, 1, "at the approach speed");
  near(Math.asin(get("vertical_speed") / get("true_airspeed")) / DEG, -3, 0.3, "descending on the glide path");
  // The throttle band moved down from 0.27 when the engine was re-anchored to Lycoming's full-rich rating (systems
  // aef900a: a little more power at a part throttle; 0.261 holds the path).
  assert.ok(controls().flown.throttle > 0.24 && controls().flown.throttle < 0.34 && Math.abs(controls().flown.trim) < 0.2, `with the power and the trim that hold it (${controls().flown.throttle}, ${controls().flown.trim})`);
  // Where the arrow keys were the last on the stick their attitude hold has the yoke from the first frame (12 December
  // 2026; before, exactly centred): what it takes to keep the wings level and the nose where the settle left it.
  assert.ok(Math.abs(controls().flown.pitch) < 0.05 && Math.abs(controls().flown.roll) < 0.3, `and the yoke near the centre (${controls().flown.pitch}, ${controls().flown.roll})`);
  // From the sheet, in flight, a choice only waits: hours into a flight a touch on a list must not end it.
  press("KeyM"); const flying = get("tick"); choose("start", "hpn/runway"); fly(0.5);
  assert.ok(get("contacts") === 0 && get("tick") > flying, "the flight goes on"); assert.equal($("reset").textContent, "Fly this instead");
  press("Escape"); press("KeyM"); assert.equal($("start").value, "hpn/final", "closed without it, nothing is changed"); assert.equal($("reset").textContent, "Start over");
  choose("start", "hpn/runway"); $("reset").fire("click"); frames(2);
  assert.ok(get("contacts") > 0, "on the runway"); assert.equal(open("menu"), false); assert.equal(sim.paused(), false);
  press("KeyM"); choose("start", "hpn/final"); $("reset").fire("click"); frames(2);
  assert.equal(get("contacts"), 0, "on final");
  fly(1);
  const tick = get("tick");
  press("KeyR"); frames(1);
  assert.ok(get("tick") < tick && get("contacts") === 0, "R starts the same flight again");
  fly(1); $("menuBtn").fire("pointerdown"); $("reset").fire("click"); frames(1);
  assert.ok(get("tick") < tick && get("contacts") === 0, "and so does Start over");
  $("pause").fire("pointerdown");
  assert.equal(sim.paused(), true);
  press("Space");
  assert.equal(sim.paused(), false);
});

// The pilot here only keeps the wings level, with taps of the left and right arrows: nothing in this aircraft does that
// for him (the engine's torque rolls it left at most of a degree a second from any start, and the auto-rudder, which
// keeps the ball centred, flies the turn that follows as a coordinated one). Pitch, power and trim are not touched.
test("paused, the head still gets back to looking ahead when the cockpit view is chosen from a turned outside view", { skip }, () => {
  const was = sim.camera();
  sim.start("runway"); sim.pause(true);
  sim.camera({ mode: "chase", yaw: 1.2 });
  sim.camera({ mode: "cockpit" });
  frames(120);
  assert.ok(sim.paused());
  const rest = sim.camera();
  assert.ok(Math.abs(rest.yaw - 1.2) > 1, `the view stopped turned by ${rest.yaw} rad`);
  frames(30);
  assert.equal(sim.camera().yaw, rest.yaw, "the view has come to rest");
  sim.camera({ ...was, yaw: was.yaw, pitch: was.pitch }); sim.pause(false);
});

test("from six kilometres out the start on final stays on the glide path for a minute with the wings kept level, and replays", { skip }, () => {
  sim.start("final", 6000); frames(1);
  assert.equal(controls().assist.on, true);
  const pitch0 = get("pitch") / DEG, seen = { path: [9, -9], kias: [999, 0], pitch: [99, -99] };
  for (let i = 0; i < 60; i++) {
    until(() => false, 1, wingsLevel);
    const path = Math.asin(get("vertical_speed") / get("true_airspeed")) / DEG, kias = get("indicated_airspeed") / KT, pitch = get("pitch") / DEG;
    seen.path = [Math.min(seen.path[0], path), Math.max(seen.path[1], path)]; seen.kias = [Math.min(seen.kias[0], kias), Math.max(seen.kias[1], kias)]; seen.pitch = [Math.min(seen.pitch[0], pitch), Math.max(seen.pitch[1], pitch)];
  }
  want("ArrowLeft", false); want("ArrowRight", false);
  assert.ok(Math.abs(get("roll")) < 5 * DEG, `the wings were kept level (${(get("roll") / DEG).toFixed(1)} deg)`);
  console.log(`page, 60 s with the wings kept level and nothing else touched: path ${seen.path.map((v) => v.toFixed(2)).join("..")} deg, ${seen.kias.map((v) => v.toFixed(1)).join("..")} KIAS, pitch ${seen.pitch.map((v) => v.toFixed(2)).join("..")} deg, bank ${(get("roll") / DEG).toFixed(1)} deg at the end`);
  assert.equal(get("status"), 0);
  assert.ok(seen.path[0] > -3.5 && seen.path[1] < -2.5, `the flight path within half a degree of the glide path (${seen.path.join("..")})`);
  assert.ok(seen.kias[0] > 62 && seen.kias[1] < 68, `the speed within 3 kt (${seen.kias.join("..")})`);
  assert.ok(Math.abs(seen.pitch[0] - pitch0) < 2 && Math.abs(seen.pitch[1] - pitch0) < 2, `no pitch excursion over 2 degrees (${seen.pitch.join("..")})`);
  sim.replay();
  assert.equal(sim.mode(), "replay");
  assert.ok(get("tick") >= 12 * 120, "the replay opens where the pilot's flight began, the settle already flown again");
  assert.ok(until(() => sim.mode() === "stopped", 120), "the replay ends");
  assert.ok(sim.message().startsWith("Replay matched bit-for-bit"), sim.message());
  press("KeyR"); frames(1);
});

test("runway lights by day: off, as an airport has them, and on only for a check that asks", { skip }, async () => {
  const { seen } = await import("./support/render-stub.mjs");
  assert.equal(sim.runwayLights(), false, "off by default");
  assert.equal(seen.runwayLightsByDay, false, "and the renderer was told so at the start");
  assert.equal(sim.runwayLights(true), true, "sim.runwayLights sets and returns the setting");
  assert.equal(seen.runwayLightsByDay, true);
  assert.equal(stored.get(SETTING_KEYS.runwayLights), undefined, "and stores nothing");
  assert.equal(sim.runwayLights(false), false); assert.equal(seen.runwayLightsByDay, false);
});

test("Programs has the autopilot and the training displays, each with one switch that says how it stands", { skip }, () => {
  sim.start("final"); frames(2);
  const lines = () => $("programLines").children.map((l) => l.children[1]);
  const every = (n) => [n, ...(n.children ?? []).flatMap(every)];
  const row = (id) => [...lines(), ...every($("aboard"))].find((b) => b?.id === "program-" + id);
  $("programsBtn").fire("pointerdown"); assert.equal(open("programs"), true);
  assert.deepEqual(lines().map((b) => b.id), ["approach", "pattern", "energy", "ils"].map((n) => "program-" + n));
  assert.ok(row("autopilot"), "aboard, with the programs that fly");
  row("autopilot").fire("click"); assert.equal(sim.ap().on, true); assert.equal(row("autopilot").textContent, "On"); assert.equal($("programsBtn").classList.contains("on"), true);
  press("KeyQ"); assert.equal(sim.ap().on, false); assert.equal(row("autopilot").textContent, "Off", "the key and the switch are one thing"); assert.equal($("programsBtn").classList.contains("on"), false);
  row("energy").fire("click"); frames(1); assert.ok(sim.layers().find((l) => l.id === "energy").on); assert.match(location.search, /show=energy/);
  row("energy").fire("click"); assert.ok(!sim.layers().find((l) => l.id === "energy").on);
  $("programsBtn").fire("pointerdown"); assert.equal(open("programs"), false);
});

test("Settings: two views, and only the ones that are up besides", { skip }, () => {
  press("KeyM"); $("settingsBtn").fire("click"); const words = () => $("view").children.map((o) => o.textContent);
  assert.deepEqual(words(), ["Cockpit", "Outside"]); choose("view", "chase"); assert.equal(sim.camera().mode, "chase");
  press("KeyC"); assert.deepEqual([sim.camera().mode, words().at(-1)], ["tower", "Tower"]); choose("view", "cockpit"); press("Escape"); assert.equal(open("settings"), false);
});

test("the Controls sheet has the dozen keys that matter and the controllers' binding screen", { skip }, async () => {
  press("KeyM"); $("settingsBtn").fire("click"); assert.equal($("helpBtn").textContent, "Keys"); $("helpBtn").fire("click");
  assert.equal(open("help"), true);
  assert.equal($("helpMain").children.length, 2 * helpGroups("c172").flatMap((g) => g.rows).filter((r) => r.main).length);
  assert.ok($("padScreen").text.includes("No controller connected"));
  pads.push(standardPad({ down: [1] }));
  windowEvent("gamepadconnected", { gamepad: pads[0] });
  const screen = $("padScreen").text;
  for (const phrase of ["Standard Pad", "Pitch", "Auto-rudder on/off", "Parking brake", "Button 1 (B)"]) assert.ok(screen.includes(phrase), `the binding screen lacks "${phrase}"`);
  await idle(120);
  frames(2);
  assert.equal(controls().parkingBrake, false, "a button pressed while the sheet is open is for the binding screen, not the aircraft");
  pads[0] = standardPad();
  frames(2);
  press("Escape");
  assert.equal(open("help"), false);
  pads[0] = standardPad({ down: [1] });
  frames(2);
  assert.equal(controls().parkingBrake, true, "with the sheet closed it is the parking brake again");
  pads.length = 0;
  windowEvent("gamepaddisconnected", {});
});
