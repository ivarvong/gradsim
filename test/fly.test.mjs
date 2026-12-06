// What the page needs to put the pilot's devices on the aircraft (web/fly.js), by itself and on the real core.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadCore, quantise } from "../web/sim-host.js";
import { loadWorld, runwayEnd } from "../web/world.js";
import { layoutPanel, overlaps } from "../web/panel.js";
import { createYoke, stepYoke, createAssist, stepAssist, groundLine, ballOf } from "../web/pilot.js";
import { shape, ROTATE_KT, qRefFor, TRIM, createTrimKey, stepTrimKey, trimTap, runwayList, localRunways, RUNWAY_RANGE, assistDefault, assistWanted,
  SETTING_KEYS, loadChoice, saveChoice, MOUSE, dragTravel, lockTravel, travelToYoke, deviceOf, briefFor, startHint, indicatorRect, indicatorBox, drawControls, keepOut, bankRect, annunciationSlot, hudRects, hudItems, handsDefault, handsAfter, touchControls, TOUCH_CLEAR } from "../web/fly.js";

const at = (p) => new URL(p, import.meta.url);
const bytes = async (path) => { const b = readFileSync(path); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); };
const json = async (path) => JSON.parse(readFileSync(path, "utf8"));
const near = (a, b, tol, what) => assert.ok(Math.abs(a - b) <= tol, `${what}: ${a} is not within ${tol} of ${b}`);
const KT = 0.514444, DEG = Math.PI / 180, DT = 1 / 60;

test("the drag curve is full at the stop, soft in the middle, and dead inside the dead zone", () => {
  assert.equal(shape(0), 0);
  assert.equal(shape(1), 1);
  assert.equal(shape(-1), -1);
  // u (0.45 + 0.55 u^2): at half deflection, 0.45 * 0.5 + 0.55 * 0.125 = 0.29375.
  near(shape(0.5), 0.29375, 1e-12, "half");
  assert.equal(shape(0.05, 0.12), 0);
  assert.equal(shape(1, 0.12), 1);
  assert.equal(shape(-3, 0.12), -1, "past the stop is the stop");
  assert.equal(shape(NaN), 0);
  assert.ok(shape(0.13, 0.12) > 0 && shape(0.13, 0.12) < 0.01, "continuous at the edge of the dead zone");
});

test("the yoke's reference pressure is the dynamic pressure at rotation speed", () => {
  assert.equal(ROTATE_KT.c172, 55);
  assert.equal(ROTATE_KT.sr71, 210);
  near(qRefFor("c172"), 0.5 * 1.225 * (55 * KT) ** 2, 1e-9, "c172");
  near(qRefFor("sr71"), 0.5 * 1.225 * (210 * KT) ** 2, 1e-9, "sr71");
  assert.equal(qRefFor("glider"), qRefFor("c172"), "a vehicle not in the table flies on the 172's");
});

test("trim: a tap is one small step, and a held key runs the wheel at its rate after a moment", () => {
  assert.equal(trimTap(1), TRIM.tap);
  assert.equal(trimTap(-1), -TRIM.tap);
  assert.equal(TRIM.tap, 0.005);
  assert.equal(TRIM.rate, 0.12);
  const t = createTrimKey();
  let moved = 0;
  for (let i = 0; i < 12; i++) moved += stepTrimKey(t, 1, DT);          // 0.2 s: still a tap
  assert.equal(moved, 0, "a key held for a fifth of a second has only its tap");
  for (let i = 0; i < 60; i++) moved += stepTrimKey(t, 1, DT);          // 1.2 s in all
  near(moved, TRIM.rate * (1.2 - TRIM.delay), 1e-9, "after the delay it runs at the rate");
  assert.equal(stepTrimKey(t, 0, DT), 0, "released: nothing");
  assert.equal(stepTrimKey(t, -1, DT), 0, "the other key starts its own tap");
  // The rate does not depend on the frame rate.
  const a = createTrimKey(), b = createTrimKey();
  let ma = 0, mb = 0;
  for (let i = 0; i < 120; i++) ma += stepTrimKey(a, -1, 1 / 60);
  for (let i = 0; i < 40; i++) mb += stepTrimKey(b, -1, 1 / 20);
  near(ma, mb, 1e-9, "60 and 20 frames a second");
  assert.ok(ma < 0, "nose down is negative");
});

test("the auto-rudder is on for a pilot with no rudder axis, and the pilot's own choice overrides that", () => {
  assert.equal(assistDefault(undefined), true, "keyboard or touch");
  assert.equal(assistDefault({ stick: true, rudderAxis: false, throttleAxis: false }), true, "a stick with no twist");
  assert.equal(assistDefault({ stick: true, rudderAxis: true, throttleAxis: true }), false, "pedals or a twist grip");
  assert.equal(assistWanted({}), true);
  assert.equal(assistWanted({ has: { rudderAxis: true } }), false);
  assert.equal(assistWanted({ stored: true, has: { rudderAxis: true } }), true, "the stored choice wins over the default");
  assert.equal(assistWanted({ stored: false }), false);
  assert.equal(assistWanted({ session: true, stored: false }), true, "what the page was told for this load wins over both");
  assert.equal(assistWanted({ session: false, stored: true }), false);
});

test("on/off choices are kept on the device, and storage that fails is no choice", () => {
  const map = new Map(), storage = { getItem: (k) => map.get(k) ?? null, setItem: (k, v) => map.set(k, v), removeItem: (k) => map.delete(k) };
  assert.equal(loadChoice(storage, SETTING_KEYS.assist), null);
  assert.equal(saveChoice(storage, SETTING_KEYS.assist, false), true);
  assert.equal(loadChoice(storage, SETTING_KEYS.assist), false);
  saveChoice(storage, SETTING_KEYS.assist, true);
  assert.equal(loadChoice(storage, SETTING_KEYS.assist), true);
  assert.equal(loadChoice(storage, SETTING_KEYS.mouseYoke), null, "each setting has its own key");
  saveChoice(storage, SETTING_KEYS.assist, null);
  assert.equal(loadChoice(storage, SETTING_KEYS.assist), null);
  map.set(SETTING_KEYS.assist, "maybe");
  assert.equal(loadChoice(storage, SETTING_KEYS.assist), null, "anything else stored is no choice");
  const broken = { getItem() { throw new Error("denied"); }, setItem() { throw new Error("denied"); } };
  assert.equal(loadChoice(broken, SETTING_KEYS.assist), null);
  assert.equal(saveChoice(broken, SETTING_KEYS.assist, true), false);
  assert.equal(loadChoice(null, SETTING_KEYS.assist), null);
  assert.equal(saveChoice(null, SETTING_KEYS.assist, true), false);
});

test("the mouse as a yoke: a dead centre, the stop at the radius, and a locked mouse that stays where it is put", () => {
  assert.deepEqual(travelToYoke(dragTravel(3, 4)), { pitch: 0, roll: 0 }, "a few pixels of wander is no input");
  assert.deepEqual(travelToYoke(dragTravel(MOUSE.radius, 2 * MOUSE.radius)), { pitch: 1, roll: 1 });
  assert.ok(travelToYoke(dragTravel(0, 35)).pitch > 0, "dragging down pulls");
  assert.ok(travelToYoke(dragTravel(-35, 0)).roll < 0, "dragging left rolls left");
  let pos = { x: 0, y: 0 };
  pos = lockTravel(pos, 110, 0);
  pos = lockTravel(pos, 0, 0);
  assert.deepEqual(pos, { x: 0.5, y: 0 }, "no movement, no centring");
  pos = lockTravel(pos, 1000, -1000);
  assert.deepEqual(pos, { x: 1, y: -1 }, "it stops at the stops");
  assert.deepEqual(travelToYoke(pos), { pitch: -1, roll: 1 });
});

test("the device in hand", () => {
  assert.equal(deviceOf({}), "keyboard");
  assert.equal(deviceOf({ coarse: true }), "touch");
  assert.equal(deviceOf({ locked: true }), "mouse");
  assert.equal(deviceOf({ stick: true, coarse: true, locked: true }), "gamepad");
});

test("the briefing is a few lines that say how to fly from this start with this device", () => {
  const key = briefFor({ device: "keyboard", start: "runway", elevationFt: 439, runway: "16" });
  assert.ok(key.length >= 3 && key.length <= 4);
  const all = key.join(" ");
  for (const phrase of ["W", "Arrows", "down is pull", "55 kt", "[ and ]", "flaps", "B: brakes", "?: all keys", "Space or Enter", "Field elevation 439 ft", "flown for you"]) assert.ok(all.includes(phrase), `keyboard, runway: no "${phrase}"`);
  const final = briefFor({ device: "keyboard", start: "final", runway: "16", finalKt: 70 }).join(" ");
  for (const phrase of ["On final for runway 16", "70 kt", "G: flaps", "65 kt", "close the throttle", "?: all keys"]) assert.ok(final.includes(phrase), `keyboard, final: no "${phrase}"`);
  assert.ok(!final.includes("55 kt"), "a final start does not talk about rotating");
  const touch = briefFor({ device: "touch", start: "runway", elevationFt: 439 }).join(" ");
  for (const phrase of ["Drag anywhere", "right edge", "55 kt", "tap Fly"]) assert.ok(touch.includes(phrase), `touch: no "${phrase}"`);
  assert.ok(!/\bW\b|Arrows|Space/.test(touch), "touch instructions name no keys");
  assert.ok(briefFor({ device: "touch", start: "final", runway: "34" }).join(" ").includes("runway 34"));
  const pad = briefFor({ device: "gamepad", start: "runway" }).join(" ");
  assert.ok(pad.includes("stick") && pad.includes("bindings") && pad.includes("Start"));
  assert.ok(briefFor({ device: "mouse" }).join(" ").includes("mouse is the yoke"));
  for (const device of ["keyboard", "touch", "gamepad", "mouse"]) {
    const air = briefFor({ device, start: "view", runway: "16" }).join(" ");
    assert.ok(air.startsWith("In flight.") && !air.includes("runway 16") && !air.includes("55 kt"), `${device}: a start in the air somewhere names no runway`);
  }
  assert.ok(briefFor({ assist: false }).join(" ").includes("The rudder is yours"));
  assert.equal(startHint({ start: "final", runway: "16", finalKt: 65, flapsDeg: 20 }), "FINAL RWY 16: 65 KT, FLAPS 20. S: LESS POWER");
  assert.equal(startHint({ start: "runway", runway: "16" }), "RWY 16: HOLD W, PULL AT 55 KT");
  assert.ok(!/\bW\b|\bS\b/.test(startHint({ start: "final", device: "touch" }) + startHint({ start: "runway", device: "touch" })));
  for (const start of ["runway", "final"]) for (const device of ["keyboard", "touch"]) assert.ok(startHint({ start, device, runway: "16L", flapsDeg: 30 }).length <= 46, "short enough for the annunciation row on a phone");
});

// ---- The indicator's place in every layout (panel.js) ----
const SCREENS = {
  portrait: { width: 393, height: 852, inset: { top: 59, right: 0, bottom: 34, left: 0 } },
  landscape: { width: 852, height: 393, inset: { top: 0, right: 59, bottom: 21, left: 59 } },
  shortLandscape: { width: 667, height: 375, inset: { top: 0, right: 0, bottom: 0, left: 0 } },
  desktop: { width: 1280, height: 800, inset: { top: 0, right: 0, bottom: 0, left: 0 } },
  laptop: { width: 1440, height: 700, inset: { top: 0, right: 0, bottom: 0, left: 0 } },
  small: { width: 320, height: 568, inset: { top: 20, right: 0, bottom: 0, left: 0 } },
};

test("the control indicator is on the screen, small on a phone, and covers no control, instrument or the runway on final", () => {
  for (const [name, s] of Object.entries(SCREENS)) {
    const sill = s.height * 0.45 + Math.hypot(s.width, s.height) * 0.46 / 6;
    const layouts = { pfd: layoutPanel(s), none: layoutPanel({ ...s, instruments: false }), cockpit: layoutPanel({ ...s, sill }), panel3d: layoutPanel({ ...s, sill, panel3d: s.width > s.height }) };
    for (const [kind, l] of Object.entries(layouts)) {
      const r = indicatorRect(l, s.width, s.height), box = indicatorBox(r), what = `${name}, ${kind} (${l.kind})`;
      assert.equal(r.size, Math.min(s.width, s.height) < 500 ? 44 : 56, what);
      assert.ok(box.x >= s.inset.left && box.y >= s.inset.top && box.x + box.w <= s.width - s.inset.right && box.y + box.h <= s.height - s.inset.bottom, `${what}: outside the safe area ${JSON.stringify(box)}`);
      assert.ok(!overlaps(box, l.runway), `${what}: over the runway on final`);
      for (const c of ["lever", "trim", "thumbs", "quick", "topright"]) assert.ok(!overlaps(box, l[c]), `${what}: over ${c}`);
      for (const [id, item] of Object.entries(l.items)) assert.ok(!overlaps(box, item), `${what}: over ${id}`);
      // The trim rocker's own scale stands 14 pt left of the rocker (hud-status.js drawTrimScale).
      assert.ok(!overlaps(box, { x: l.trim.x - 18, y: l.trim.y, w: 14, h: l.trim.h }), `${what}: over the trim scale`);
      // The annunciation line: up to 340 pt wide, 26 high, centred.
      const aw = Math.min(340, s.width - 24);
      assert.ok(!overlaps(box, { x: l.annunciate.x - aw / 2, y: l.annunciate.y, w: aw, h: 26 }), `${what}: over the annunciation line`);
    }
  }
});

test("nothing of the HUD is over the middle of the view: desktop, a phone upright and a phone on its side", () => {
  assert.deepEqual(keepOut(1000, 800), { x: 300, y: 200, w: 400, h: 400 }, "the middle 40 % of the width and 50 % of the height");
  assert.deepEqual(keepOut(1000, 800, 500), { x: 300, y: 200, w: 400, h: 300 }, "in a cockpit view it ends at the glareshield");
  for (const name of ["desktop", "portrait", "landscape"]) {
    const s = SCREENS[name], sill = s.height * 0.45 + Math.hypot(s.width, s.height) * 0.46 / 6;
    // The outside views (eye, chase, tower) with the flight display and with the instruments off; the cockpit views.
    const views = [[layoutPanel(s), null], [layoutPanel({ ...s, instruments: false }), null], [layoutPanel({ ...s, sill }), sill], [layoutPanel({ ...s, sill, panel3d: s.width > s.height }), sill]];
    for (const [l, cut] of views) for (const hands of ["touch", "keys"]) {
      const keep = keepOut(s.width, s.height, cut), rects = hudRects(l, s.width, s.height, hands);
      assert.ok(Object.keys(rects).length >= 5);
      for (const id of ["lever", "brake", "flaps", "trim", "trimScale"]) assert.equal(id in rects, hands === "touch", `${id}: a finger's controls are on the screen for a finger only`);
      for (const [id, r] of Object.entries(rects)) assert.ok(!overlaps(r, keep), `${name}, ${l.kind}: ${id} is over the middle of the view ${JSON.stringify(r)}`);
      // The annunciation (and the stall warning in its place): on the mode row, with and without mode pills before it.
      for (const pills of [null, l.fma.x + 150, l.fma.x + 240]) {
        const slot = annunciationSlot(l, s.width, pills), r = { x: slot.x - slot.maxW / 2, y: slot.y, w: slot.maxW, h: 26 };
        assert.ok(!overlaps(r, keep), `${name}, ${l.kind}: the annunciation is over the middle of the view`);
        assert.ok(r.x >= (pills ?? 0) && r.x + r.w <= s.width - s.inset.right, `${name}, ${l.kind}: the annunciation is off its row ${JSON.stringify(r)}`);
        for (const [id, item] of Object.entries(rects)) if (id !== "modeRow") assert.ok(!overlaps(r, item), `${name}, ${l.kind}: the annunciation covers ${id}`);
      }
      if (l.kind !== "pfd") continue;
      const bank = bankRect(l, s.width, s.height);
      assert.ok(bank.x >= s.inset.left && bank.y + bank.h <= s.height - s.inset.bottom, `${name}: the bank scale is on the screen`);
      for (const [id, r] of Object.entries(rects)) if (id !== "bankArc") assert.ok(!overlaps(bank, r), `${name}: the bank scale covers ${id}`);
    }
  }
  // The engine strip: whole on a desktop; on a phone on its side it would reach the middle, and gives way to a caption.
  const desk = layoutPanel(SCREENS.desktop), side = layoutPanel(SCREENS.landscape);
  assert.deepEqual(hudItems(desk, 1280, 800).items.engine, desk.items.engine);
  assert.equal(hudItems(desk, 1280, 800).rpmCaption, false);
  assert.equal(hudItems(side, 852, 393).items.engine, undefined);
  assert.equal(hudItems(side, 852, 393).rpmCaption, true);
  const dials = layoutPanel({ ...SCREENS.portrait, sill: 500 });
  assert.equal(hudItems(dials, 393, 852).items, dials.items, "a cockpit layout's dials are the panel's and stay");
});

test("whose hands: a finger keeps its controls, a key or a controller's button takes them off the screen", () => {
  assert.equal(handsDefault(true), "touch");
  assert.equal(handsDefault(false), "keys");
  assert.equal(handsAfter("touch", "key"), "keys");
  assert.equal(handsAfter("touch", "pad"), "keys");
  assert.equal(handsAfter("keys", "touch"), "touch");
  assert.equal(handsAfter("keys", "mouse"), "keys", "a mouse is neither");
  assert.equal(handsAfter("touch", "mouse"), "touch");
});

test("a finger's brake and flaps in the landscape cockpit view: bottom right, off the six instruments, clear of everything else", () => {
  for (const name of ["landscape", "shortLandscape", "desktop", "laptop"]) {
    const s = SCREENS[name], W = s.width, H = s.height, F = Math.hypot(W, H) * 0.46, sill = H * 0.45 + F / 6;
    const l = layoutPanel({ ...s, sill, panel3d: true }), t = touchControls(l, W, H);
    assert.equal(l.kind, "panel3d");
    assert.ok(t.flaps.grid && t.flaps.h === 88 && t.flaps.w >= 2 * 44 && t.brake.w >= 44 && t.brake.h >= 44, `${name}: every target at least 44 pt`);
    assert.ok(!overlaps(t.brake, t.flaps) && overlaps(t.thumbs, t.brake) && overlaps(t.thumbs, t.flaps));
    assert.ok(t.thumbs.x - W / 2 >= TOUCH_CLEAR * F, `${name}: right of the six instruments (${(t.thumbs.x - W / 2).toFixed(0)} pt from the middle)`);
    assert.ok(t.thumbs.y + t.thumbs.h <= H - s.inset.bottom && t.thumbs.x + t.thumbs.w <= l.lever.x, `${name}: on the screen, left of the lever`);
    assert.ok(t.thumbs.y >= sill - 8, `${name}: under the glareshield (top ${t.thumbs.y}, sill ${sill.toFixed(0)})`);
    const box = indicatorBox(indicatorRect(l, W, H, "touch"));
    assert.ok(box.x >= s.inset.left && box.y + box.h <= H - s.inset.bottom, `${name}: the indicator is on the screen`);
    for (const [id, r] of Object.entries({ lever: l.lever, trim: l.trim, trimScale: { x: l.trim.x - 18, y: l.trim.y, w: 14, h: l.trim.h }, quick: l.quick, topright: l.topright, indicator: box }))
      assert.ok(!overlaps(t.thumbs, r), `${name}: the brake and flaps cover ${id}`);
    assert.ok(box.x + box.w < W / 2 - TOUCH_CLEAR * F, `${name}: the indicator is left of the six instruments and the tachometer`);
  }
  // Every other layout keeps the row under the left thumb.
  const p = layoutPanel(SCREENS.portrait);
  assert.deepEqual(touchControls(p, 393, 852), { brake: p.brake, flaps: p.flaps, thumbs: p.thumbs });
});

test("the indicator draws the yoke, the rudder and the trim inside its box", () => {
  const calls = [], rects = [];
  const ctx = new Proxy({}, {
    get: (t, k) => (k in t ? t[k] : (...a) => { calls.push(k); if (k === "fillRect" || k === "strokeRect") rects.push(a); if (k === "arc") rects.push([a[0] - a[2], a[1] - a[2], 2 * a[2], 2 * a[2]]); }),
    set: (t, k, v) => { t[k] = v; return true; },
  });
  const r = { x: 300, y: 200, size: 56, words: "left" }, box = drawControls(ctx, r, { pitch: 1, roll: -1, rudder: 1, trim: -1 }, { assist: true, words: [{ text: "AUTO RUDDER", level: "info" }, { text: "PARK BRAKE", level: "caution" }] });
  assert.deepEqual(box, indicatorBox(r));
  assert.ok(calls.includes("arc") && calls.filter((k) => k === "fillText").length === 2);
  for (const [x, y, w, h] of rects) assert.ok(x >= box.x && y >= box.y && x + w <= box.x + box.w && y + h <= box.y + box.h, `painted outside its box: ${[x, y, w, h]}`);
  // Values that are not numbers draw at rest instead of throwing.
  drawControls(ctx, { ...r, words: "above" }, { pitch: NaN, roll: undefined, rudder: null, trim: Infinity });
});

// ---- On the real world and core ----
const world = await loadWorld(at("../web/world/").pathname, bytes, json);
const core = await loadCore(readFileSync(at("../web/sim.wasm")));
core.setTerrainTile(world.tileBytes);
const { end, other, runway } = runwayEnd(world.manifest, "HPN", "16");
const pos = (list, name) => Math.max(0, (core.schema[list] ?? []).indexOf(name));

test("the runway list is every runway of the manifest, in radians and metres", () => {
  const list = runwayList(world.manifest);
  assert.equal(list.length, world.manifest.airports.reduce((n, a) => n + a.runways.length, 0));
  const r = list.find((x) => x.id === `HPN ${runway.id}`);
  near(r.a.lat, runway.ends[0].lat * DEG, 1e-12, "latitude in radians");
  near(r.width, runway.width_ft * 0.3048, 1e-9, "width in metres");
  assert.deepEqual(runwayList({ airports: [{ id: "X", runways: [{ id: "1/19", ends: [{ lat: 1, lon: 2 }] }, { id: "9/27", ends: [{ lat: 1, lon: 2 }, { lat: 1, lon: null }] }] }] }), [], "a runway without two located ends is left out");
  assert.deepEqual(runwayList(null), []);
});

test("the local frame has the aircraft at the origin, north and east in metres, and drops runways out of range", () => {
  const list = runwayList(world.manifest), lat = end.lat * DEG, lon = end.lon * DEG;
  const near16 = localRunways(list, lat, lon).find((x) => x.id === `HPN ${runway.id}`);
  const here = runway.ends[0] === end ? near16.a : near16.b, far = runway.ends[0] === end ? near16.b : near16.a;
  near(Math.hypot(here[0], here[1]), 0, 1e-6, "the end the aircraft stands on is the origin");
  near(Math.hypot(far[0], far[1]), runway.length_ft * 0.3048, runway.length_ft * 0.3048 * 0.003, "the other end is the runway's length away");
  const bearing = ((Math.atan2(far[1], far[0]) / DEG) % 360 + 360) % 360;
  near(bearing, end.true_heading, 1.0, "along the runway's published true heading");
  // On the numbers, heading down the runway: the line is the runway's, and the aircraft is on it.
  const line = groundLine(localRunways(list, lat, lon), [0, 0], end.true_heading * DEG);
  near(line.offset, 0, 1e-6, "on the centreline");
  near(line.heading, Math.atan2(far[1], far[0]), 1e-9, "the line's heading");
  // Ten metres east of a north-south line is ten metres right of it going north.
  const ns = [{ a: { lat: 0.7, lon: -1.28 }, b: { lat: 0.7003, lon: -1.28 }, width: 30, id: "ns" }];
  const dLon = 10 / (6378137 / Math.sqrt(1 - 6.69437999014e-3 * Math.sin(0.7001) ** 2) * Math.cos(0.7001));
  near(groundLine(localRunways(ns, 0.7001, -1.28 + dLon), [0, 0], 0).offset, 10, 1e-6, "ten metres right");
  near(groundLine(localRunways(ns, 0.7001, -1.28 + dLon), [0, 0], Math.PI).offset, -10, 1e-6, "ten metres left going south");
  assert.deepEqual(localRunways(ns, 0.7001 + (RUNWAY_RANGE + 2500) / 6371000, -1.28), [], "out of range");
  assert.equal(localRunways(ns, 0.7003 + (RUNWAY_RANGE - 500) / 6371000, -1.28).length, 1, "one end in range is enough");
});

/**
 * The take-off of test/pilot.test.mjs, but wired as the page wires it: the runways from the manifest, the local
 * frame from the core's own latitude and longitude, the reference pressure from the table. Returns the largest
 * distance from the centreline on the ground (m, measured in the core's own north and east) and whether a line was
 * found for the whole roll.
 */
function takeOffAsThePageDoes() {
  core.init({ lat: end.lat, lon: end.lon, heading: end.true_heading });
  const list = runwayList(world.manifest), h0 = Math.atan2(...(() => { const l = localRunways(list, end.lat * DEG, end.lon * DEG).find((x) => x.id === `HPN ${runway.id}`); const far = runway.ends[0] === end ? l.b : l.a; return [far[1], far[0]]; })());
  const n0 = core.get("north"), e0 = core.get("east");
  const yoke = createYoke(), assist = createAssist(), qRef = qRefFor(core.vehicle ?? "c172"), ticks = core.schema.tick_hz / 60;
  const out = { deviation: 0, airborne: false, lines: 0, groundFrames: 0 };
  let throttle = 0;
  for (let i = 0; i < 40 * 60; i++) {
    const onGround = core.get("contacts") > 0, pitch = core.get("pitch"), roll = core.get("roll"), heading = core.get("heading");
    throttle = Math.min(1, throttle + DT * 0.6);
    const keys = { pitch: core.get("indicated_airspeed") > ROTATE_KT.c172 * KT ? (pitch < 7.5 * DEG ? 1 : pitch > 9.5 * DEG ? -1 : 0) : 0, roll: onGround ? 0 : roll > 1 * DEG ? -1 : roll < -1 * DEG ? 1 : 0 };
    stepYoke(yoke, keys, DT, core.get("impact_pressure"), qRef);
    const line = onGround ? groundLine(localRunways(list, core.get("lat"), core.get("lon")), [0, 0], heading) : null;
    const s = { onGround, heading, yawRate: core.get("yaw_rate"), groundSpeed: core.get("ground_speed"), ball: ballOf(core.get("specific_force_y")) };
    const rudder = stepAssist(assist, s, line, yoke.rudder, DT);
    core.step(ticks, quantise(core, [yoke.pitch, yoke.roll, rudder, 0, throttle, 0, 0, 0, 1, 0, pos("magneto_positions", "both"), pos("fuel_positions", "both"), 2992]));
    if (core.get("status") !== 0) break;
    if (onGround) {
      const north = core.get("north") - n0, east = core.get("east") - e0;
      out.deviation = Math.max(out.deviation, Math.abs(east * Math.cos(h0) - north * Math.sin(h0)));
      out.groundFrames++; if (line) out.lines++;
    } else out.airborne = true;
  }
  return out;
}

test("wired as the page wires it, the take-off from HPN 16 holds the centreline", () => {
  assert.ok(other, "the runway has two ends");
  const run = takeOffAsThePageDoes();
  assert.ok(run.airborne, "it flies");
  assert.equal(run.lines, run.groundFrames, "the runway's line was found on every frame of the roll");
  assert.ok(run.deviation < 2, `largest distance from the centreline ${run.deviation.toFixed(2)} m`);
});
