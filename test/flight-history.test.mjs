// A flight too long for its link keeps how it got here on the device (web/flight-history.js): all of it, in little room, for
// the flight that stood at that instant and no other; and a stop for fuel is part of it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as page from "./support/page.mjs";
import { createHistory } from "../web/flight-history.js";
import { loadCore, PART, Recorder, Replay, parseLog } from "../web/sim-host.js";
import { encodeState, encodeRows, decodeRows } from "../web/state-url.js";
import { openCountry } from "../web/country.js";
import { COUNTRY } from "../web/files.js";

const WEB = new URL("../web/", import.meta.url);
const HPN = (() => { const e = JSON.parse(readFileSync(new URL("world/world.json", WEB))).airports[0].runways.flatMap((r) => r.ends).find((e) => e.id === "16"); return { lat: e.lat, lon: e.lon, heading: e.true_heading }; })();

/** localStorage, with room for `room` characters. */
function disk(room = Infinity) {
  const m = new Map();
  const size = () => [...m].reduce((n, [k, v]) => n + k.length + v.length, 0);
  return { m, size, getItem: (k) => m.get(k) ?? null, removeItem: (k) => { m.delete(k); }, setItem: (k, v) => { const had = m.get(k); m.set(k, String(v)); if (size() > room) { if (had === undefined) m.delete(k); else m.set(k, had); throw new Error("QuotaExceededError"); } } };
}
/** `n` rows, a change every twelve ticks, as an autopilot makes them. */
const flown = (n, seed = 1) => Array.from({ length: n }, (_, i) => ({ tick: i * 12, controls: [Math.round(40 * Math.sin(i / 9 + seed)) || 0, (i * 7 + seed) % 13, 0, 0, 700, 0, 0, 1000, 0, 0, 3, 2, 2992] }));
const fp = (n) => n.toString(16).padStart(16, "0");

/** What a Recorder holds after `rows`: full parts packed, the rest open. */
const recorded = (rows, sets = []) => { const parts = []; let open = rows; while (open.length > PART) { parts.push(encodeRows(open.slice(0, PART))); open = open.slice(PART); } return { parts, rows: open, sets, count: rows.length }; };
const whole = (h) => h && [...h.parts.flatMap(decodeRows), ...h.rows];
/** A database that is only a map. */
const deepOf = (m = new Map()) => ({ m, put: async (k, b) => { m.set(k, b); }, get: async (k) => m.get(k), drop: async (f) => { for (const k of [...m.keys()]) if (k.startsWith(f + ".")) m.delete(k); } });

for (const [where, deep] of [["with a database", deepOf()], ["without one", null]]) test(`a long flight comes back whole, ${where}, and in little room`, async () => {
  const s = disk(), h = createHistory(s, deep), rows = flown(36000), sets = [{ tick: 240000, name: "fuel.left", value: 215 }];
  for (const n of [3000, 4000, 4001, 9000, 20000]) assert.ok(h.save(recorded(rows.slice(0, n)), n * 12, fp(n), n % 2 === 1));
  await h.pack();
  assert.ok(h.save(recorded(rows, sets), 432000, fp(9)));
  // Closed at once: what was not packed yet is there as it stands.
  assert.deepEqual(whole(await createHistory(s, deep).find(432000, fp(9))), rows);
  await h.pack();
  const room = s.size() + (deep ? [...deep.m.values()].reduce((n, b) => n + b.length, 0) : 0);
  assert.ok(room < 250000, `an hour takes ${room}`); if (deep) assert.ok(s.size() < 45000, `${s.size()} of it beside the settings`);
  const again = createHistory(s, deep), back = await again.find(432000, fp(9));
  assert.deepEqual(whole(back), rows); assert.deepEqual(back.sets, sets);
  // It goes on as the same flight.
  const more = [...rows, ...flown(4100, 3).map((r) => ({ ...r, tick: r.tick + 432000 }))];
  assert.ok(again.save(recorded(more, sets), 490000, fp(10))); await again.pack();
  assert.deepEqual(whole(await createHistory(s, deep).find(490000, fp(10))), more);
  assert.equal(JSON.parse(s.getItem("gradsim.flight.list")).length, 1);
});

test("an instant that no flight stood at has no history; an earlier one has its own part of it, and leaves the rest alone", async () => {
  const s = disk(), h = createHistory(s), rows = flown(13000), early = [{ tick: 59000, name: "fuel.left", value: 215 }];
  h.save(recorded(rows.slice(0, 5000), early), 60000, fp(1)); h.save(recorded(rows, [...early, { tick: 70000, name: "fuel.right", value: 215 }]), 156000, fp(2));
  assert.equal(await createHistory(s).find(60000, fp(2)), null);
  const branch = createHistory(s), part = await branch.find(60000, fp(1));
  assert.deepEqual(whole(part), rows.slice(0, 5000)); assert.equal(part.parts.length, 1); assert.equal(part.sets.length, 1);
  branch.save(recorded(flown(5100, 2)), 61000, fp(3));
  assert.deepEqual(whole(await createHistory(s).find(156000, fp(2))), rows, "the first flight is as it was");
});

test("the place a kept flight stood at is known from its address alone", () => {
  const s = disk(), h = createHistory(s), link = "?mode=flight&view=cockpit#s=AbCdEf123456";
  h.save(recorded(flown(100)), 1200, fp(1), true, { link, spot: { lat: 41.5, lon: -81.7 }, at: 1, over: false });
  assert.deepEqual(createHistory(s).spot("#s=AbCdEf123456"), { lat: 41.5, lon: -81.7 });
  for (const other of ["", "#", "#s=another-instant", undefined]) assert.equal(createHistory(s).spot(other), null);
});

test("four flights are kept, the shortest goes first; damage and no storage are no history, not an error", async () => {
  const s = disk(), deep = deepOf();
  { const h = createHistory(s, deep); h.save(recorded(flown(9000)), 108000, fp(1)); await h.pack(); }
  for (let i = 2; i <= 7; i++) createHistory(s, deep).save(recorded(flown(500, i)), 6000 + i, fp(i));
  assert.ok(await createHistory(s, deep).find(108000, fp(1)), "the crossing outlives six hops"); assert.equal(await createHistory(s, deep).find(6002, fp(2)), null); assert.ok(await createHistory(s, deep).find(6007, fp(7)));
  assert.equal(JSON.parse(s.getItem("gradsim.flight.list")).length, 4);
  const small = disk(30000);
  assert.ok(createHistory(small).save(recorded(flown(2000, 1)), 24000, fp(1))); assert.ok(createHistory(small).save(recorded(flown(3000, 2)), 36000, fp(2)));
  assert.ok(await createHistory(small).find(36000, fp(2)), "the newest is here");
  assert.equal(createHistory(disk(100)).save(recorded(flown(2000)), 24000, fp(1)), false);
  for (const k of s.m.keys()) if (k.endsWith(".open")) s.m.set(k, s.m.get(k).slice(0, -6) + "AAAAAA");
  assert.equal(await createHistory(s, deep).find(6007, fp(7)), null);
  deep.m.clear(); assert.equal(await createHistory(s, deep).find(108000, fp(1)), null, "a part that is gone");
  assert.equal(createHistory(null).save(recorded(flown(5)), 60, fp(1)), false); assert.equal(await createHistory(null).find(60, fp(1)), null);
});

test("a recorder packs what is behind it, and its text and its replay are the whole flight", async () => {
  const core = await loadCore(readFileSync(new URL("../web/sim.wasm", import.meta.url)));
  core.setLevelTerrain?.(0); core.setScenario("");
  const place = { lat: 41.0755531, lon: -73.7133056, heading: 150 }; core.init(place);
  const rec = new Recorder(core, place), u = [...core.schema.c172_neutral];
  u[5] = u[6] = 1000;
  for (let i = 0; i < 9000; i++) { u[4] = 200 + (i * 37) % 300; rec.note(core.get("tick"), u); core.step(1, u); }
  rec.seal(core.get("tick"), core.fingerprint());
  assert.equal(rec.parts.length, 2); assert.ok(rec.rows.length < PART); assert.equal(rec.count, 9000);
  const text = rec.text(), log = parseLog(text);
  assert.equal(log.rows.length, 9000); assert.equal(new Replay(core, log).finish(), "match");
  const packed = new Replay(core, rec.flight());
  for (let k = 0; k < 40 && !packed.verdict; k++) packed.advance(317);
  assert.equal(packed.verdict, "match");
});

test("the page opens at a long flight's last instant with its whole log, the stop for fuel in it", { skip: !page.supported }, async () => {
  const wasm = readFileSync(new URL("../web/sim.wasm", import.meta.url));
  const core = await loadCore(wasm), read = async (f) => { const b = readFileSync(new URL(f, WEB)); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); };
  await openCountry(core, { country: COUNTRY, lat: HPN.lat, lon: HPN.lon, fetchBytes: read });
  core.setScenario(""); core.init(HPN);
  const rec = new Recorder(core, HPN, new Date("2026-12-31T17:00:00Z")), n = core.schema.c172_neutral;
  // The brakes on; a throttle that moves all the time, then the engine cut, the tanks filled, and time goes by.
  const fly = (ticks, u) => { rec.note(core.get("tick"), u); core.step(ticks, u); };
  const hands = (throttle, mixture) => { const u = [...n]; u[4] = throttle; u[5] = u[6] = 1000; u[8] = mixture; return u; };
  for (let i = 0; i < 4500; i++) fly(3, hands(300 + (i * 37) % 200, 1000));
  fly(3000, hands(0, 0));
  const burnt = core.get("fuel_left");
  for (const tank of ["fuel.left", "fuel.right"]) { rec.noteSet(core.get("tick"), tank, 215); core.set(tank, 215); }
  assert.ok(core.get("fuel_left") > burnt + 0.1, "the tank is fuller");
  fly(600, hands(0, 0));
  assert.ok(createHistory({ getItem: (k) => page.stored.get(k) ?? null, setItem: (k, v) => page.stored.set(k, v), removeItem: (k) => page.stored.delete(k) }).save(rec, core.get("tick"), core.fingerprint()));
  const link = "?mode=flight&t=2026-12-31T17:00:00Z#s=" + encodeState(core.saveState(), { paused: true, lightMs: Date.parse("2026-12-31T17:00:00Z"), view: { mode: "cockpit" } });
  const sim = await page.boot(link), state = sim.state();
  assert.ok(state.restored, JSON.stringify(state.note)); assert.equal(state.forked, false, "it is the whole flight again");
  assert.equal(sim.core.fingerprint(), core.fingerprint());
  const log = parseLog(sim.log());
  assert.equal(log.rows.length, rec.count); assert.equal(log.sets.length, 2);
  assert.equal(new Replay(core, log).finish(), "match");
  // Closed again, it is still there, now with what was flown since.
  sim.pause(false); page.frames(120); sim.pause(true); sim.link();
  const kept = await createHistory({ getItem: (k) => page.stored.get(k) ?? null, setItem() {}, removeItem() {} }).find(sim.core.get("tick"), sim.core.fingerprint());
  assert.ok(kept.rows.length + kept.parts.length * PART > rec.count || sim.core.get("tick") > log.end.tick); assert.equal(kept.sets.length, 2);
});
