// The page's feedback, flown under node (test/support/page.mjs): a landing is an event (the head moves, the verdict is
// shown large), the end of the flight is one too (the impact first, the report after), the settings are kept, and none
// of it touches the flight: the same keys give the same log with the motion on and off, and the flight replays.
// The acceptance figures are the audit's (lab notebook gradsim-audit-2026-12-12, plan item 6). There is no
// AudioContext here: the sound is measured in a browser by scripts/feel/audio.py and scripts/feel/browser.py.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { SETTING_KEYS } from "../web/fly.js";
import { supported, boot, frames, keyDown, keyUp, press, $, stored } from "./support/page.mjs";

const html = readFileSync(new URL("../web/index.html", import.meta.url), "utf8");
const DEG = Math.PI / 180, FT = 0.3048;
const skip = supported ? false : "this node cannot replace a module (module.registerHooks)";
const sim = supported ? await boot("?mode=flight") : null;
const get = (name) => sim.core.get(name);

/** From the start on final: power off at 20 ft, the nose brought up with the down arrow, the keys let go at the touch.
 *  `each(frame)` runs after every frame. Returns the frame the wheels touched on (or -1). */
function land(each = () => {}) {
  sim.start("final"); if (sim.paused()) press("Space");
  let cut = false, touched = -1;
  for (let i = 0; i < 120 * 60 && get("status") === 0; i++) {
    frames(1);
    const wheels = (get("agl") - 1.2) / FT, on = get("contacts") > 0;
    if (!cut && wheels < 20) { cut = true; keyDown("KeyS"); }
    if (cut && !on && wheels < 12 && touched < 0) { if (get("pitch") < (4 - wheels / 4) * DEG) keyDown("ArrowDown"); else keyUp("ArrowDown"); }
    if (on && touched < 0) { touched = i; keyUp("ArrowDown"); }
    each(i, touched);
    if (touched >= 0 && i - touched > 11 * 60) break;
  }
  keyUp("KeyS"); keyUp("ArrowDown");
  return touched;
}

test("a landing is an event: the verdict on the frame of the touchdown, the head moving after it, the card readable for five seconds and then gone", { skip }, () => {
  press("Enter");
  const seen = { card: null, cardFrames: 0, head: [], before: null };
  const touched = land((i, t) => {
    const f = sim.feel();
    if (t < 0) seen.before = f.card;
    if (t === i) seen.card = f.card;
    if (t >= 0 && f.card && $("result").classList.contains("open")) seen.cardFrames++;
    if (t >= 0 && i - t >= 12 && i - t <= 30) seen.head.push(Math.max(Math.abs(f.head.z), Math.abs(f.head.pitch)));
  });
  assert.ok(touched > 0, "it landed");
  assert.equal(get("status"), 0, "in one piece");
  assert.equal(seen.before, null, "nothing is shown before the wheels touch");
  assert.ok(seen.card, "the verdict is made on the frame the wheels touch");
  console.log(`page, a keyboard landing: ${JSON.stringify(seen.card)}; head 0.2..0.5 s after: ${seen.head.map((v) => v.toFixed(4)).join(" ")}`);
  assert.match(seen.card.title, /^(Greased it|Smooth|Good|Firm|Hard|Very hard|Nose-wheel landing)$/);
  assert.match(seen.card.big, /^\d+ ft\/min {2}· {2}\d+ kt$/, "sink rate and speed");
  assert.match(seen.card.lines[0], /^\d+ ft past the threshold, (on the centreline|\d+ ft (left|right) of the centreline)$/, "where on the runway");
  assert.equal($("result").children[0].textContent, seen.card.title, "the card on the page says it");
  assert.equal($("result").dataset.level, seen.card.level);
  assert.ok(seen.head.length > 10 && seen.head.every((v) => v > 1e-4), "the camera's offset is not zero from 0.2 to 0.5 s after the touchdown");
  assert.ok(Math.max(...seen.head) < 0.05, "and is small");
  assert.ok(seen.cardFrames >= 5 * 60 && seen.cardFrames <= 9.2 * 60, `the card stays at least five seconds, nine in all (${(seen.cardFrames / 60).toFixed(1)} s)`);
  assert.equal(sim.feel().card, null, "then it is gone");
  assert.equal($("result").classList.contains("open"), false);
  assert.equal(sim.feel().touchdowns >= 1, true);
});

test("the card's type is large enough to read at a glance: nothing under 18 px", () => {
  const css = html.slice(html.indexOf("#result"), html.indexOf("#impact"));
  const sizes = [...css.matchAll(/font(?:-size)?:[^;]*?(\d+)px/g)].map((m) => Number(m[1]));
  assert.ok(sizes.length >= 3, `the card's sizes are set (${sizes})`);
  assert.ok(Math.min(...sizes) >= 18, `none under 18 px (${sizes})`);
  for (const id of ["result", "impact", "muteBtn", "volume", "motionBtn", "holdBtn"]) assert.ok(html.includes(`id="${id}"`), `index.html has #${id}`);
});

test("the end of a flight is an event: the impact first, with no text over it, then the report; a reset clears it", { skip }, () => {
  sim.start("final"); if (sim.paused()) press("Space");
  keyDown("ArrowUp");
  let n = 0; while (get("status") === 0 && n++ < 60 * 60) frames(1);
  keyUp("ArrowUp");
  assert.notEqual(get("status"), 0, "it struck the ground");
  assert.equal($("impact").classList.contains("on"), true, "the impact is on the screen");
  assert.equal($("msg").style.display, "none", "and no box of text is over it");
  assert.equal(sim.feel().card, null, "nor the report yet");
  const head = sim.feel().head; frames(6);
  assert.ok(Math.abs(sim.feel().head.x - head.x) > 1e-3 || Math.abs(sim.feel().head.pitch - head.pitch) > 1e-3, "the head is thrown");
  frames(40); assert.equal(sim.feel().card, null, "three quarters of a second on, still the event");
  frames(40);
  const card = sim.feel().card;
  assert.ok(card, "a second and a bit after, the report");
  console.log(`page, the end of a flight: ${JSON.stringify(card)}`);
  assert.equal(card.title, sim.message().split("\n")[0].replace(/\.$/, ""), "it names what happened, as the page's message does");
  assert.match(card.big, /^\d+ kt {2}· {2}\d+ ft\/min down$/);
  assert.match(card.lines.at(-1), /^R: fly again/);
  frames(600);
  assert.ok(sim.feel().card, "the report stays until the pilot acts");
  const still = sim.feel().head;
  assert.ok(Math.abs(still.x) < 2e-3 && Math.abs(still.z) < 2e-3, "and the wreck is still");
  press("KeyR"); frames(2);
  assert.equal(get("status"), 0);
  assert.equal(sim.feel().card, null, "R: the card is gone");
  assert.equal($("impact").classList.contains("on"), false);
});

test("a pause in a turn leaves the head where it is, and the flight goes on from there", { skip }, () => {
  sim.motion(1); sim.start("final"); if (sim.paused()) press("Space");
  keyDown("ArrowRight"); frames(45); keyUp("ArrowRight"); frames(5);
  const flown = sim.feel().head; assert.ok(Math.hypot(flown.x, flown.y, flown.z) > 1e-4, "the turn has moved it");
  press("Space"); assert.equal(sim.paused(), true); frames(3);
  assert.deepEqual(sim.feel().head, flown, "paused: the frame a pause draws shows what the last one did");
  press("Space"); frames(1);
  assert.ok(Math.abs(sim.feel().head.z - flown.z) < 1e-3, "no jump on resuming");
});

test("none of it is the flight: the same keys give the same log with the camera's motion on and off, and it replays bit for bit", { skip }, () => {
  const flown = () => sim.log().split("\n").filter((l) => !l.startsWith("epoch ")).join("\n");   // the hour it was flown at is not the flight
  sim.motion(1); land(); const withMotion = flown();
  sim.motion(0); land(); const without = flown();
  assert.deepEqual(sim.feel().head, { x: 0, y: 0, z: 0, pitch: 0, roll: 0 }, "motion off: the head does not move");
  assert.ok(withMotion.split("\n").length > 1000, "a flight's worth of log");
  assert.equal(without, withMotion, "the log is the same, line for line");
  sim.replay();
  let n = 0; while (sim.mode() !== "stopped" && n++ < 200 * 60) frames(1);
  assert.ok(sim.message().startsWith("Replay matched bit-for-bit"), sim.message());
  press("KeyR"); frames(1);
});

test("sound, volume, motion and the attitude hold are settings kept on this device", { skip }, () => {
  sim.motion(1);
  assert.equal(stored.get(SETTING_KEYS.motion), "1");
  $("motionBtn").fire("click"); assert.equal(sim.motion(), 0.5); assert.equal($("motionBtn").textContent, "Camera motion: reduced"); assert.equal(stored.get(SETTING_KEYS.motion), "0.5");
  $("motionBtn").fire("click"); assert.equal(sim.motion(), 0); assert.equal($("motionBtn").textContent, "Camera motion: off");
  $("motionBtn").fire("click"); assert.equal(sim.motion(), 1); assert.equal($("motionBtn").textContent, "Camera motion: full");
  assert.equal(sim.feel().muted, false);
  $("muteBtn").fire("click"); assert.equal(sim.feel().muted, true); assert.equal($("muteBtn").textContent, "Sound off"); assert.equal(stored.get(SETTING_KEYS.mute), "on");
  $("muteBtn").fire("click"); assert.equal(sim.feel().muted, false); assert.equal(stored.get(SETTING_KEYS.mute), "off");
  $("volume").value = "35"; $("volume").fire("input");
  assert.equal(sim.feel().volume, 0.35); assert.equal(stored.get(SETTING_KEYS.volume), "0.35");
  assert.equal(sim.keyHold().on, true, "the attitude hold is on unless turned off");
  press("Backslash", { shiftKey: true });
  assert.equal(sim.keyHold().on, false); assert.equal(stored.get(SETTING_KEYS.keyHold), "off"); assert.equal($("holdBtn").textContent, "Attitude hold (keys) off");
  assert.equal(sim.controls().assist.on, true, "Shift+\\ is not the auto-rudder's key");
  $("holdBtn").fire("click");
  assert.equal(sim.keyHold().on, true); assert.equal(stored.get(SETTING_KEYS.keyHold), "on"); assert.equal($("holdBtn").textContent, "Attitude hold (keys) on");
});
