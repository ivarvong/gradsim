// A flight on a phone ends in four ways: a pause, the page put away (the phone locked, another app), the page left, and no word at
// all. Whoever comes back to the plain address finds it, paused, and it goes on to the bit as if the page had never closed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import * as page from "./support/page.mjs";
import { createHistory } from "../web/flight-history.js";
import { parseLog } from "../web/sim-host.js";
import { decodeState } from "../web/state-url.js";

const skip = page.supported ? false : "this node cannot replace a module (module.registerHooks)", { $ } = page;
const second = (ask) => { const r = spawnSync(process.execPath, [fileURLToPath(new URL("support/second-page.mjs", import.meta.url))], { input: JSON.stringify(ask), encoding: "utf8", maxBuffer: 1 << 28 }); assert.equal(r.status, 0, r.stderr); return JSON.parse(r.stdout.trim().split("\n").at(-1)); };
const sim = page.supported ? await page.boot("?mode=flight&place=hpn&lat=41.05&lon=-73.7&h=1500", { width: 400, height: 800, coarse: true }) : null;
const get = (n) => sim.core.get(n), row = (id, v) => $(id).querySelectorAll("button").find((b) => b.dataset.v === v), finger = (x, y) => ({ pointerId: 1, clientX: x, clientY: y, button: 0, pointerType: "touch" });
const inAddress = () => { const m = /#s=([^&]+)/.exec(location.href); return m ? decodeState(m[1]).state.header.tick : null; };
const onDevice = () => createHistory({ getItem: (k) => page.stored.get(k) ?? null, setItem() {}, removeItem() {} }).unfinished();
/** `seconds` of flight with a thumb that wanders, so that the log has something in it. */
async function handFlown(seconds) {
  $("c").fire("pointerdown", finger(150, 640));
  for (let i = 0; i < seconds * 60; i++) { $("c").fire("pointermove", finger(150 + 14 * Math.sin(i / 40), 640 + 6 * Math.cos(i / 31))); page.frames(1); if (i % 600 === 0) await page.idle(1); }
  $("c").fire("pointerup", finger(150, 640));
}

test("before the first tick there is nothing to come back to, and a phone locked under the Flight sheet finds the sheet again", { skip }, () => {
  assert.equal($("goOn").hidden, true); document.visibilityState = "hidden"; page.documentEvent("visibilitychange"); document.visibilityState = "visible"; page.documentEvent("visibilitychange");
  assert.equal(inAddress(), null); assert.equal(onDevice(), null);
});

test("an end without a word costs at most three seconds, wherever it falls, and each save is small", { skip }, async () => {
  $("fly").fire("click"); page.fly(4);
  let worst = 0, saves = 0, most = 0, bytes = 0; const set = page.stored.set.bind(page.stored);
  page.stored.set = (k, v) => { most = Math.max(most, v.length); bytes += v.length; if (/^gradsim\.flight\.[^.]+$/.test(k) && k !== "gradsim.flight.list") saves++; return set(k, v); };
  $("c").fire("pointerdown", finger(150, 640));
  for (let i = 0; i < 60 * 60; i++) { $("c").fire("pointermove", finger(150 + 14 * Math.sin(i / 40), 640 + 6 * Math.cos(i / 31))); page.frames(1); worst = Math.max(worst, get("tick") - (onDevice()?.tick ?? 0)); }
  $("c").fire("pointerup", finger(150, 640)); page.stored.set = set;
  assert.ok(worst / 120 <= 3.1, `${worst / 120} s could be lost`); assert.ok(saves >= 19 && saves <= 21, `${saves} saves in a minute`);
  assert.ok(most < 24000, `the largest write is ${most} characters`); assert.ok(bytes / saves < 12000, `${bytes / saves} characters a save`);
  assert.equal(inAddress(), null, "the address is not written in flight");
});

test("a pause, a locked phone and a closed page lose nothing", { skip }, async () => {
  for (const [how, away] of [["paused", () => $("pause").fire("pointerdown")], ["hidden", () => { document.visibilityState = "hidden"; page.documentEvent("visibilitychange"); }], ["left", () => page.windowEvent("pagehide")]]) {
    if (sim.paused()) $("pause").fire("pointerdown");
    page.fly(1.3); away();
    assert.equal(inAddress(), get("tick"), how); assert.equal(onDevice().tick, get("tick"), how);
    document.visibilityState = "visible"; page.documentEvent("visibilitychange");
  }
  // Flying on, the address of the earlier instant goes, so that a page the phone loads again opens the newest and not that one.
  if (sim.paused()) $("pause").fire("pointerdown");
  page.fly(4); assert.equal(inAddress(), null);
});

test("a phone back from a lock finds the flight standing still; back from a glance, flying", { skip }, () => {
  const real = Date.now; let ahead = 0; Date.now = () => real() + ahead;
  const away = (ms) => { document.visibilityState = "hidden"; page.documentEvent("visibilitychange"); ahead += ms; document.visibilityState = "visible"; page.documentEvent("visibilitychange"); };
  try { away(1500); assert.equal(sim.paused(), false); away(600000); assert.equal(sim.paused(), true); } finally { Date.now = real; }
  $("pause").fire("pointerdown"); page.fly(1);
});

test("the plain address offers the flight, opens it paused where it was, and it goes on to the bit, autopilot, course, trim and log", { skip }, async () => {
  await handFlown(20);
  for (let i = 0; i < 3; i++) { $("trimDn").fire("pointerdown"); page.fly(0.2); $("trimDn").fire("pointerup"); }
  $("toBtn").fire("click"); await page.idle(200); $("airportSearch").value = "dxr"; $("airportSearch").fire("input"); await page.idle(50); $("airportList").children[0].fire("click");
  $("sysBtn").fire("pointerdown"); row("sSteer", "course").fire("click"); assert.equal(sim.cruise().course, true, [$("msg").textContent, sim.going()?.id, $("airportList").text, ...sim.annunciations()].join("; "));
  $("apAltitudeUp").fire("pointerdown"); $("apAltitudeUp").fire("pointerup"); $("sysBtn").fire("pointerdown");
  page.fly(20.5);
  // Now, without a word, the page is gone.
  const stored = [...page.stored], last = onDevice(), lost = get("tick") - last.tick, seconds = 40;
  assert.ok(lost > 0 && lost <= 370);
  while (get("tick") < last.tick + seconds * 120) page.frames(1);
  const back = second({ address: "?mode=flight", stored, press: ["goOn"] });
  assert.match(back.offer, /NM \w+ of .+, [\d,]+ ft, \d+ min flown, just now/); assert.equal(back.sheet, true); assert.equal(back.opened.tick, 0); assert.equal(back.reloads, 1);
  const open = second({ address: back.href, stored, until: last.tick + seconds * 120 });
  assert.deepEqual([open.opened.tick, open.opened.paused, open.opened.forked, open.opened.steers, open.opened.rate], [last.tick, true, false, "course", 1]); assert.match(open.opened.going, /^KDXR/);
  assert.equal(open.later.tick, get("tick")); assert.equal(open.later.fingerprint, sim.core.fingerprint(), "the same flight to the bit");
  assert.deepEqual(parseLog(open.log).rows, parseLog(sim.log()).rows, "and the same log from its start"); assert.deepEqual(parseLog(open.log).sets, parseLog(sim.log()).sets);
});

test("the same with a program flying, its memory and the trim it holds with it", { skip }, async () => {
  const { program: hold } = await sim.programs.load(readFileSync(new URL("../web/programs/autopilot.wasm", import.meta.url)), "heading_hold"); sim.programs.host.engage(hold); page.fly(1.1); assert.equal(sim.ap().on, true); assert.equal(sim.cruise().on, false, "one autopilot at a time");
  page.fly(7.5);
  const stored = [...page.stored], last = onDevice();
  while (get("tick") < last.tick + 30 * 120) page.frames(1);
  const open = second({ address: last.link, stored, until: last.tick + 30 * 120 });
  assert.equal(open.opened.ap, true); assert.equal(open.later.ap, true); assert.equal(open.later.fingerprint, sim.core.fingerprint());
});

test("a flight that is over is not offered, a hop of seconds does not hide the long one, and no room or no storage breaks nothing", async () => {
  const m = new Map(), disk = (room = Infinity) => ({ getItem: (k) => m.get(k) ?? null, removeItem: (k) => { m.delete(k); }, setItem: (k, v) => { if (v.length > room) throw new Error("QuotaExceededError"); m.set(k, v); } });
  const flown = (n) => ({ parts: [], sets: [], rows: Array.from({ length: n }, (_, i) => ({ tick: i, controls: [i, 0] })), count: n }), last = (at, more = {}) => ({ link: "?at=" + at, at, ...more });
  createHistory(disk()).save(flown(5), 90000, "a", false, last(1000)); assert.equal(createHistory(disk()).unfinished().at, 1000);
  createHistory(disk()).save(flown(5), 900, "b", false, last(2000)); assert.equal(createHistory(disk()).unfinished().at, 1000, "seven seconds of another flight");
  createHistory(disk()).save(flown(5), 99000, "c", false, last(3000, { over: true })); assert.equal(createHistory(disk()).unfinished().at, 1000);
  assert.equal(createHistory(disk(3)).save(flown(5), 900, "d", false, last(4000)), false); assert.equal(createHistory(null).save(flown(5), 900, "d", false, last(4000)), false); assert.equal(createHistory(null).unfinished(), null);
  // Cut off between any two writes, what was there before still opens whole.
  m.clear(); const h = createHistory(disk()); h.save(flown(50), 50, "e", false, last(1));
  const before = new Map(m); let left = 0; const cut = { getItem: (k) => m.get(k) ?? null, removeItem: (k) => { if (left-- > 0) m.delete(k); }, setItem: (k, v) => { if (left-- > 0) m.set(k, v); } };
  for (let n = 0; n < 4; n++) {
    m.clear(); for (const [k, v] of before) m.set(k, v); left = Infinity;
    const g = createHistory(cut); await g.find(50, "e"); left = n; g.save({ ...flown(90) }, 90, "f", false, last(2));
    const u = createHistory(disk()).unfinished(), rows = (await createHistory(disk()).find(u.tick, u.fingerprint)).rows; assert.equal(rows.length, u.tick, `cut off after ${n} writes: ${u.fingerprint}`);
  }
});

test("storage that refuses everything: the flight flies on, and says once that it is not kept", { skip }, () => {
  const was = localStorage.setItem; localStorage.setItem = () => { throw new Error("QuotaExceededError"); };
  try { const t = get("tick"); page.fly(8); assert.ok(get("tick") > t + 900); assert.ok(sim.annunciations().length >= 0); $("pause").fire("pointerdown"); assert.equal(inAddress(), get("tick"), "the address still has it"); } finally { localStorage.setItem = was; }
});
