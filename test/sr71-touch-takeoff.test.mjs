// The SR-71's take-off by touch, through the real page code under node (test/support/page.mjs), as its hints say: the lever to the
// top, a thumb pulled down at 180 kt and held until the wheels leave. The wheels must leave where the key's do, the tail must not meet
// the runway, and a thumb that stops short of the rim or stays down a while must fly it off too.
import { test } from "node:test";
import assert from "node:assert/strict";
import { MOUSE, hintsFor } from "../web/fly.js";
import { supported, boot, frames, keyDown, keyUp, press, windowEvent, $ } from "./support/page.mjs";

const skip = supported ? false : "this node cannot replace a module (module.registerHooks)";
const sim = supported ? await boot("?mode=flight&vehicle=sr71", { width: 440, height: 796, coarse: true }) : null;
const get = (name) => sim.core.get(name), KT = 0.514444, kias = () => get("calibrated_airspeed") / KT;
const frame = async (ms) => { frames(1, ms); await new Promise((done) => setImmediate(done)); };   // the SAS answers on a microtask

/** From brake release to `after` seconds past lift-off. `pull`: "key", or how much of the circle the thumb takes; `stay`: seconds it stays down in the air. */
async function takeOff({ pull = 1, rotate = 180, ms = 1000 / 60, stay = 0, after = 5 }) {
  sim.start("runway");
  if (sim.paused()) press("Space");
  const thumb = { pointerId: 7, pointerType: "touch", button: 0 }, on = (type, x, y) => $("c").fire(type, { ...thumb, clientX: x, clientY: y });
  // The throttle by its lever: one stroke to the top.
  const lever = () => sim.layout().lever;
  if (pull === "key") sim.input.throttle = 1;
  else {
    windowEvent("pointerdown", thumb); frames(1, ms);
    const { x, y, w, h } = lever();
    on("pointerdown", x + w / 2, y + h - 20); await frame(ms); on("pointermove", x + w / 2, y + h - 20 - 260); await frame(ms); on("pointerup", x + w / 2, y + h - 280);
  }
  assert.equal(sim.input.throttle, 1);
  while (kias() < rotate && get("status") === 0) await frame(ms);
  if (pull === "key") keyDown("ArrowDown"); else { on("pointerdown", 180, 600); on("pointermove", 180, 600 + pull * MOUSE.radius); }
  let held = true, lift = null, ground = 0, limit = get("tick") + 120 * 30;
  while (get("status") === 0 && get("tick") < limit) {
    if (get("contacts") !== 0 && !lift) ground = Math.max(ground, get("pitch"));
    else if (!lift) { lift = { kias: kias(), tick: get("tick") }; limit = lift.tick + 120 * after; }
    if (held && lift && get("tick") >= lift.tick + 120 * stay) { if (pull === "key") keyUp("ArrowDown"); else on("pointerup", 180, 600); held = false; }
    await frame(ms);
  }
  const label = sim.core.statusLabel(get("status")), climbing = get("vertical_speed");
  return { lift: lift?.kias ?? Infinity, ground, status: get("status"), climbing, say: `${label}; lift-off ${lift ? lift.kias.toFixed(0) : "never"} kt, most pitch on the ground ${ground.toFixed(3)} rad, ${climbing.toFixed(0)} m/s up` };
}

test("on a phone the hints speak of fingers, not of keys, and each comes when it is needed", { skip }, async () => {
  const hints = hintsFor({ device: "touch", vehicle: "sr71" }).map((h) => h.text), told = [];
  assert.doesNotMatch(hints.join(" "), /HOLD W|ARROW|\bKEY\b|F1|\bG:|\\/);
  press("Space");                                                       // Fly
  sim.input.throttle = 1;
  const on = (type, y) => $("c").fire(type, { pointerId: 7, pointerType: "touch", button: 0, clientX: 180, clientY: y });
  let down = false, up = false;
  for (let i = 0; i < 60 * 60 && told.length < 3 && get("status") === 0; i++) {
    for (const { text } of sim.annunciationsShown()) if (hints.includes(text) && !told.some((t) => t.text === text)) told.push({ text, kias: kias(), contacts: get("contacts") });
    if (!down && kias() > 180) { down = true; on("pointerdown", 600); on("pointermove", 600 + MOUSE.radius); }
    if (!up && down && get("contacts") === 0) { up = true; on("pointerup", 600); }
    await frame(1000 / 60);
  }
  assert.deepEqual(told.map((t) => t.text), hints);
  assert.ok(told[1].kias > 171 && told[1].kias < 176, `the pull is said just before 180 kt: ${told[1].kias}`);
  assert.equal(told[2].contacts, 0);
});

const key = {};
test("the wheels leave where the key's do, from 180 and from 210 kt", { skip }, async () => {
  for (const rotate of [180, 210]) {
    const k = key[rotate] = await takeOff({ pull: "key", rotate }), t = await takeOff({ rotate });
    assert.equal(t.status, 0, t.say);
    assert.ok(Math.abs(t.lift - k.lift) < 5, `from ${rotate}: a thumb ${t.say}; the key ${k.say}`);
    assert.ok(t.ground < 0.195 && t.climbing > 0, t.say);
  }
  // T.O. SR-71A-1 fig 2-6 has the wheels leave at 210 at 100 000 lb: 216 at this flight's 106 000. The core is late by a tenth (README).
  assert.ok(key[180].lift < 216 * 1.12, key[180].say);
});

test("a thumb at seven tenths of the circle flies it off as well", { skip }, async () => {
  const t = await takeOff({ pull: 0.7 });
  assert.ok(t.status === 0 && Math.abs(t.lift - key[180].lift) < 5, t.say);
});

test("the thumb left down two seconds into the air, a late pull, and 15 frames a second: no strike, no break", { skip }, async () => {
  for (const how of [{ stay: 2 }, { rotate: 230 }, { ms: 1000 / 15 }]) {
    const t = await takeOff(how);
    assert.ok(t.status === 0 && t.lift < 285 && t.ground < 0.195 && t.climbing > 0, `${JSON.stringify(how)}: ${t.say}`);
  }
});

test("the take-off replays from its log", { skip }, async () => {
  await takeOff({});
  sim.replay();
  for (let i = 0; i < 60 * 120 && sim.mode() !== "stopped"; i++) frames(1);
  assert.ok(sim.message().startsWith("Replay matched"), sim.message());
});
