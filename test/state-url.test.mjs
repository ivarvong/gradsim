// Any instant of a flight is a URL: the state goes into the fragment, through the URL, into a fresh WebAssembly
// instance, and flies on to the same fingerprint as the flight that was never interrupted. Both vehicles. A fragment
// that is cut, altered, or from another build, terrain, vehicle or scenario is refused in words.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadCore, buildId, quantise } from "../web/sim-host.js";
import { loadWorld, runwayEnd } from "../web/world.js";
import { loadCoarsePhysics } from "../web/world/conus.js";
import { readPanel, panelState, panelConfig } from "../web/instruments.js";
import { catalogFromWorld, parseScene, buildUrl, describeScene, SCENARIOS } from "../web/scene.js";
import {
  encodeState, decodeState, readHeader, headerMismatch, mismatchError, stateText, scenarioHash, packPanel, unpackPanel, heldControls,
  PANEL_SHAPE, VEHICLES, CORE_STATE_FORMAT, STATE_VERSION, URL_LIMIT,
} from "../web/state-url.js";

const at = (p) => new URL(p, import.meta.url);
const bytes = async (path) => { const b = readFileSync(path); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); };
const json = async (path) => JSON.parse(readFileSync(path, "utf8"));
const wasm = readFileSync(at("../web/sim.wasm"));
const world = await loadWorld(at("../web/world/").pathname, bytes, json);
const coarse = await loadCoarsePhysics(at("../web/world/conus/").pathname, bytes, json);
const catalog = catalogFromWorld(await json(at("../web/world/regions.json")), world.manifest.ephemeris);
const { end } = runwayEnd(world.manifest, "HPN", "16");
const ground = world.tile.ground(end.lat, end.lon).height;
const ORIGIN = "https://gradsim.com/";
const FT = 0.3048;

/** A core set up as the page sets one up for this scene (flight-page.js bootFlight), on `wasmBytes`. */
async function coreFor(scene, wasmBytes = wasm) {
  const core = await loadCore(wasmBytes);
  core.setTerrainTile(world.tileBytes);
  let place = { lat: end.lat, lon: end.lon, heading: end.true_heading };
  if (scene.vehicle === "sr71") {
    core.setCoarseTile(coarse);
    core.setVehicle("sr71");
    core.setTerrainOutside(ground);
    const caps = core.schema.sr71_tank_capacity_kg, total = caps.reduce((a, b) => a + b, 0);
    core.setSr71Start({ fuel: caps.map((c) => c * 40000 * 0.45359237 / total), power: 0.71 });
    if (scene.start === "final") place = { ...place, spawn: { kind: "airborne", height: 75000 * FT - ground, speed: 3 * 296.9 } };
  } else {
    core.setScenario(SCENARIOS.find((sc) => sc.id === scene.scenario).text);
    if (scene.start === "final") place = { ...place, spawn: { kind: "airborne", height: 300, speed: 36 } };
  }
  core.init(place);
  return core;
}

const c172Law = (core, i) => quantise(core, [((i % 7) - 3) * 0.04, ((i % 5) - 2) * 0.06, 0, 0.05, 0.7, 0, 0, i > 40 ? 1 : 0, 0.9, 1, 3, 2, 2992]);
const sr71Law = (trim) => (core, i) => quantise(core, [((i % 7) - 3) * 0.01, ((i % 5) - 2) * 0.02, 0, trim, 0.71, 0.71, 0, 0, 0, i >= 30 && i < 32 ? 1 : 0, 0, 1]);
const fly = (core, law, from, to) => { for (let i = from; i < to; i++) core.step(12, law(core, i)); };

/** Fly to `save` holds, write the URL, open it in a fresh instance, fly both to `stop`, and compare. */
async function roundTrip(query, law, save, stop, page) {
  const opened = parseScene(query, catalog);
  assert.equal(opened.ok, true, opened.ok ? "" : opened.error.message);
  const whole = await coreFor(opened.scene);
  let panel = null;
  const cfg = panelConfig(-13);
  for (let i = 0; i < save; i++) {
    whole.step(12, law(whole, i));
    const s = whole.snapshot();
    ({ state: panel } = readPanel(s, panel ?? panelState(s), cfg, whole.schema.tick_hz));
  }
  const blob = whole.saveState(), saved = whole.fingerprint();
  const sent = { ...page, instruments: opened.scene.vehicle === "c172" ? packPanel(panel) : [] };
  const url = ORIGIN + buildUrl({ ...opened.scene, time: "2026-11-25T17:00:00Z", state: { ok: true, text: encodeState(blob, sent) } }, catalog);

  // The other side has only the URL.
  const u = new URL(url);
  const parsed = parseScene(u.search, catalog, u.hash);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.scene.state.ok, true, parsed.scene.state.ok ? "" : parsed.scene.state.error.message);
  assert.equal(parsed.scene.state.tick, save * 12);
  assert.equal(parsed.scene.state.build, buildId(wasm));
  assert.match(describeScene(parsed.scene, catalog), new RegExp(`tick ${save * 12}\\b.*core build ${buildId(wasm)}`));
  assert.equal(buildUrl(parsed.scene, catalog), u.search + u.hash, "the URL is canonical: parsing and building give it back");
  const decoded = decodeState(stateText(u.hash));
  assert.equal(decoded.ok, true);
  const fresh = await coreFor(parsed.scene);
  assert.notEqual(fresh.fingerprint(), saved);
  assert.equal(headerMismatch(decoded.state.words, readHeader(fresh.saveState()).words), null);
  fresh.loadState(decoded.state.blob);
  assert.equal(fresh.fingerprint(), saved, "the restored state is the saved one");
  assert.deepEqual(fresh.snapshot(), whole.snapshot());
  assert.deepEqual(decoded.state.blob, blob);
  assert.deepEqual(decoded.state.page, sent);
  if (opened.scene.vehicle === "c172") assert.deepEqual(unpackPanel(decoded.state.page.instruments, save * 12), panel, "the panel's gyros and compass come back as they were");
  assert.deepEqual(heldControls(decoded.state.blob, fresh.controls.length), law(whole, save - 1), "and the held controls");
  fly(whole, law, save, stop);
  fly(fresh, law, save, stop);
  assert.notEqual(whole.fingerprint(), saved);
  assert.equal(whole.get("status"), 0, "still flying at the end");
  assert.equal(fresh.fingerprint(), whole.fingerprint(), "restored and uninterrupted flights end on the same bits");
  assert.ok(url.length < URL_LIMIT, `the URL is ${url.length} characters`);
  console.log(`${opened.scene.vehicle}: saved at tick ${save * 12} (${blob.length} bytes), URL ${url.length} characters, flown to tick ${stop * 12}: restored ${fresh.fingerprint()}, uninterrupted ${whole.fingerprint()}`);
  return { url, blob, scene: parsed.scene };
}

const PAGE = { paused: true, parkingBrake: false, lightMs: Date.parse("2026-11-25T17:00:00.250Z"), vehicle: [], view: { mode: "chase", yaw: 0.31, pitch: -0.12, distance: 16, height: 3.5, pinned: true, towerEye: null } };

test("a C172 instant goes through a URL into a fresh core and flies the same bits", async () => {
  const { url, blob } = await roundTrip("?mode=flight&start=final&scenario=gusty&view=chase", c172Law, 90, 400, PAGE);
  assert.match(url, /^https:\/\/gradsim\.com\/\?mode=flight&start=final&scenario=gusty&view=chase&t=2026-11-25T17:00:00Z&v=1#s=[A-Za-z0-9_-]+$/);
  assert.equal(readHeader(blob).header.format, CORE_STATE_FORMAT);
});

test("the head of an older saved-state format still reads, so its build can be found or its motion adopted", async () => {
  const { blob } = await roundTrip("?mode=flight&start=final&scenario=gusty&view=chase", c172Law, 20, 40, PAGE);
  assert.equal(CORE_STATE_FORMAT, 5);
  const older = Uint8Array.from(blob);
  new DataView(older.buffer).setBigUint64(8, 2n, true);
  const read = readHeader(older);
  assert.equal(read.ok, true);
  assert.equal(read.header.format, 2);
  assert.equal(read.header.build, readHeader(blob).header.build);
  new DataView(older.buffer).setBigUint64(8, 1n, true);
  assert.equal(readHeader(older).ok, false);
});

test("an SR-71 instant at Mach 3, mid-unstart, does the same", async () => {
  const probe = await coreFor({ vehicle: "sr71", start: "final" });
  const law = sr71Law(probe.get("trim"));
  const tower = { ...PAGE, vehicle: [0.1, -0.2, 0.3, 0.01, 0.07, 1], view: { ...PAGE.view, mode: "tower", towerEye: [120.5, -30.25, -40] } };
  const { url, scene } = await roundTrip("?mode=flight&vehicle=sr71&start=final&view=tower", law, 34, 200, tower);
  assert.equal(scene.state.vehicle, "sr71");
  assert.ok(url.length < 1000, `an SR-71 link is short: ${url.length}`);
});

test("the pure module agrees with the core about what a state's head says", async () => {
  const core = await coreFor({ vehicle: "c172", scenario: "calm", start: "runway" });
  assert.deepEqual(VEHICLES, core.schema.vehicles);
  for (const sc of SCENARIOS) {
    core.setScenario(sc.text);
    core.init({ lat: end.lat, lon: end.lon, heading: end.true_heading });
    const head = readHeader(core.saveState());
    assert.equal(head.ok, true);
    assert.equal(head.header.scenario, scenarioHash(sc.text), `the scenario hash of ${sc.id}, computed without the core`);
    assert.equal(head.header.build, buildId(wasm));
    assert.equal(head.header.vehicle, "c172");
    assert.equal(head.header.hz, core.schema.tick_hz);
    assert.ok(Math.abs(head.header.anchor.lat - end.lat) < 1e-9 && Math.abs(head.header.anchor.lon - end.lon) < 1e-9);
  }
  // The panel's state has the shape a link carries; a change in instruments.js shows up here, not as dials at rest.
  const s = core.snapshot(), state = readPanel(s, panelState(s), panelConfig(-13), core.schema.tick_hz).state;
  assert.deepEqual(Object.keys(state), PANEL_SHAPE.map(([part]) => part));
  for (const [part, keys] of PANEL_SHAPE) assert.deepEqual(Object.keys(state[part]), ["tick", ...keys]);
  assert.deepEqual(unpackPanel(packPanel(state), s.tick), state);
  assert.deepEqual(packPanel(null), []);
  assert.equal(unpackPanel([1, 2], 0), null);
});

test("a state from another build, terrain, vehicle, scenario or start is refused in words, and the scene still opens", async () => {
  const scene = parseScene("?mode=flight&start=final&scenario=xwind", catalog).scene;
  const core = await coreFor(scene);
  fly(core, c172Law, 0, 30);
  const blob = core.saveState(), text = encodeState(blob, PAGE), saved = readHeader(blob);
  const refused = async (other, what, code) => {
    const before = other.fingerprint(), here = readHeader(other.saveState());
    assert.equal(headerMismatch(saved.words, here.words), what);
    const error = mismatchError(what, saved.header, here.header);
    assert.equal(error.ok, false);
    assert.equal(error.error.code, code);
    assert.match(error.error.message, /not restored/);
    assert.match(error.error.hint, /starting scene/);
    assert.throws(() => other.loadState(blob), /saved state rejected/);
    assert.equal(other.fingerprint(), before, "a refused state leaves the session as it was");
    return error.error.message;
  };
  // The same core with one more byte (a custom section): the same physics, another build. Refused, by both builds' names.
  const rebuilt = new Uint8Array([...wasm, 0, 2, 1, 0x78]);
  assert.notEqual(buildId(rebuilt), buildId(wasm));
  const message = await refused(await coreFor(scene, rebuilt), "build", "state-from-another-core");
  assert.ok(message.includes(buildId(wasm)) && message.includes(buildId(rebuilt)), message);
  // Other ground: the same tile with level ground declared outside it (the SR-71's chain).
  const chained = await loadCore(wasm);
  chained.setTerrainTile(world.tileBytes); chained.setTerrainOutside(ground); chained.setScenario(SCENARIOS[1].text);
  chained.init({ lat: end.lat, lon: end.lon, heading: end.true_heading, spawn: { kind: "airborne", height: 300, speed: 36 } });
  await refused(chained, "terrain", "state-from-another-terrain");
  await refused(await coreFor({ ...scene, scenario: "hot" }), "scenario", "state-context");
  await refused(await coreFor({ ...scene, vehicle: "sr71" }), "vehicle", "state-vehicle");
  const elsewhere = await loadCore(wasm);
  elsewhere.setTerrainTile(world.tileBytes); elsewhere.setScenario(SCENARIOS[1].text);
  elsewhere.init({ lat: end.lat + 0.01, lon: end.lon, heading: end.true_heading });
  await refused(elsewhere, "anchor", "state-context");

  // What the parser can tell without a core: the vehicle and the scenario the query names.
  const asSr71 = parseScene("?mode=flight&vehicle=sr71", catalog, "#s=" + text);
  assert.equal(asSr71.ok, true);
  assert.equal(asSr71.scene.state.error.code, "state-vehicle");
  const asCalm = parseScene("?mode=flight&start=final", catalog, "#s=" + text);
  assert.equal(asCalm.scene.state.error.code, "state-scenario");
  assert.equal(buildUrl(asCalm.scene, catalog).includes("#"), false, "a refused state is not written back");
  const sky = parseScene("?place=nyc", catalog, "#s=" + text);
  assert.equal(sky.ok, true);
  assert.equal(sky.scene.kind, "observe");
  assert.equal(sky.scene.state.error.code, "state-without-flight");
  assert.equal(parseScene("?mode=flight", catalog, "#top").scene.state, undefined, "another fragment is not a state");
  assert.equal(parseScene("?mode=flight", catalog, "").scene.state, undefined);
});

test("a cut or altered fragment is an error, never a state", async () => {
  const core = await coreFor({ vehicle: "c172", scenario: "gusty", start: "final" });
  fly(core, c172Law, 0, 20);
  const text = encodeState(core.saveState(), PAGE);
  assert.equal(decodeState(text).ok, true);
  // Every truncation.
  for (let n = 0; n < text.length; n++) {
    const cut = decodeState(text.slice(0, n));
    assert.equal(cut.ok, false, `cut to ${n} characters`);
    assert.equal(cut.error.code, "bad-state");
    assert.match(cut.error.hint, /starting scene/);
  }
  // Every single-character substitution (each changes at least one bit under the checksum, or the alphabet).
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  let slipped = 0;
  for (let n = 0; n < text.length; n++) {
    const other = alphabet[(alphabet.indexOf(text[n]) + 1 + (n % 62)) % 64];
    const bad = decodeState(text.slice(0, n) + other + text.slice(n + 1));
    if (bad.ok) slipped++;
  }
  assert.equal(slipped, 0, "an altered character is caught");
  for (const junk of ["", "!!!", "s=abc", "AAAA", "R1M", text + "A", text.replace(/-/g, "+"), "=" + text]) assert.equal(decodeState(junk).ok, false, JSON.stringify(junk.slice(0, 12)));
  // A later envelope, or a later saved-state format, says which version it is (with a checksum that is right).
  const raw = Buffer.from(text, "base64url"), fnv = (b, n) => { let h = 0x811c9dc5; for (let i = 0; i < n; i++) h = Math.imul(h ^ b[i], 0x01000193) >>> 0; return h; };
  const resealed = (edit) => { const b = Buffer.from(raw); edit(b); b.writeUInt32LE(fnv(b, b.length - 4), b.length - 4); return b.toString("base64url"); };
  const later = decodeState(resealed((b) => { b[2] = STATE_VERSION + 1; }));
  assert.equal(later.error.code, "state-version");
  assert.match(later.error.message, new RegExp(`version ${STATE_VERSION + 1}`));
  // The saved state follows the eight-byte head and five page numbers: its word count, its bitmap, then word 0 (the magic) and word 1 (the format).
  const format = decodeState(resealed((b) => { b[8 + 5 * 8 + 2 + Math.ceil(b.readUInt16LE(8 + 5 * 8) / 8) + 8] = CORE_STATE_FORMAT + 1; }));
  assert.equal(format.error.code, "state-version", JSON.stringify(format.error));
  assert.equal(decodeState(resealed((b) => { b[0] = 0x58; })).error.code, "bad-state");
  // And the page's own numbers must be numbers.
  assert.throws(() => encodeState(core.saveState(), { ...PAGE, lightMs: NaN }));
  assert.throws(() => encodeState(new Uint8Array(7), PAGE));
});

test("the longest state link stays under the limit", async () => {
  // A gusty Cessna state at its least compressible: every word the flight uses made incompressible (the words it
  // leaves zero, such as a panel at its running positions, no faults and no water, stay zero), the largest page state,
  // and a query with every key. Since saved-state format 4 (the systems, 205 words) a state with every word non-zero
  // no longer fits 2,000 characters: docs/deeplinks.md. The instruments, brakes and autopilot (226 words) add words
  // that are zero in a normal flight but the gyros' and compass's few. The radios (format 5: the DME, the ADF needle,
  // IDENT; the DME's panel items; a heat for every breaker) make 235, the DME's four non-zero when it is locked.
  const core = await coreFor({ vehicle: "c172", scenario: "gusty", start: "final" });
  const real = core.saveState(), words = real.length / 8;
  assert.ok(words <= 235, `a gusty state is ${real.length} bytes`);
  const full = new Uint8Array(real.length);
  const at = new DataView(real.buffer, real.byteOffset, real.byteLength);
  for (let i = 0; i < words; i++) if (at.getBigUint64(i * 8, true) !== 0n) full.fill(0xa5, i * 8, i * 8 + 8);
  full.set(real.subarray(0, 88));
  const page = { paused: true, parkingBrake: false, lightMs: 1.8e12, instruments: Array(10).fill(123.456789), vehicle: [], view: { mode: "tower", yaw: 1, pitch: 1, distance: 16, height: 3.5, pinned: true, towerEye: [1, 2, 3] } };
  const text = encodeState(full, page);
  const scene = parseScene("?mode=flight&place=kbab&start=final&scenario=gusty&wet=0.75&view=tower&lat=39.1361&lon=-121.4366&h=3000.5&ref=ground&hide=clouds,objects,roads&t=2027-12-31T23:59:59Z&quality=medium&fps=1", catalog).scene;
  const url = ORIGIN + buildUrl({ ...scene, state: { ok: true, text } }, catalog);
  console.log(`longest state link: ${url.length} characters (state ${text.length}); a real gusty state encodes to ${encodeState(real, page).length}`);
  assert.ok(url.length < URL_LIMIT, `${url.length} characters`);
  assert.deepEqual(decodeState(text).state.blob, full);
});

test("a link carries how the flight got there when that fits, and a restored flight then replays from its spawn", async () => {
  const { Recorder, Replay, parseLog } = await import("../web/sim-host.js");
  const { encodeLog, decodeLog, logText } = await import("../web/state-url.js");
  const scene = parseScene("?mode=flight&start=final&scenario=gusty", catalog).scene;
  const place = { lat: end.lat, lon: end.lon, heading: end.true_heading, spawn: { kind: "airborne", height: 300, speed: 36 } };
  const whole = await coreFor(scene), recorder = new Recorder(whole, place, new Date("2026-11-25T17:00:00Z"));
  // Eight seconds: a few deliberate inputs, as a person makes them, and hands off between.
  const inputs = { 0: [0, 0, 0, 0.05, 0.7], 90: [0.1, 0.2, 0, 0.05, 0.7], 198: [0.1, -0.1, 0, 0.05, 0.6], 420: [0, 0, 0, 0.06, 0.6], 702: [-0.05, 0, 0, 0.06, 0.8] };
  let held = null;
  for (let tick = 0; tick < 960; tick += 6) {
    if (inputs[tick]) held = quantise(whole, [...inputs[tick], 0, 0, 0, 0.9, 1, 3, 2, 2992]);
    recorder.note(tick, held);
    whole.step(6, held);
  }
  assert.equal(recorder.rows.length, 5);
  const log = encodeLog(recorder.rows);
  assert.deepEqual(decodeLog(log), recorder.rows);
  const text = encodeState(whole.saveState(), PAGE);
  const url = ORIGIN + buildUrl({ ...scene, time: "2026-11-25T17:00:00Z", state: { ok: true, text, log } }, catalog);
  assert.ok(url.length < URL_LIMIT, `${url.length}`);
  const u = new URL(url), parsed = parseScene(u.search, catalog, u.hash);
  assert.equal(parsed.scene.state.ok, true);
  assert.equal(parsed.scene.state.log, log);
  assert.equal(logText(u.hash), log);
  assert.equal(buildUrl(parsed.scene, catalog), u.search + u.hash, "canonical with its log");
  // The other side: restore the instant, then replay the whole flight from the spawn with the carried rows.
  const fresh = await coreFor(parsed.scene);
  fresh.loadState(decodeState(stateText(u.hash)).state.blob);
  const again = new Recorder(fresh, place, new Date("2026-11-25T17:00:00Z"));
  again.rows = decodeLog(parsed.scene.state.log);
  again.seal(fresh.get("tick"), fresh.fingerprint());
  const replay = new Replay(fresh, parseLog(again.text()));
  let verdict = null;
  while (verdict === null) verdict = replay.advance(120);
  assert.equal(verdict, "match", "the replay from the spawn ends on the instant's fingerprint");
  // A cut or altered log is no log (the instant still restores; Replay stays off).
  for (let n = 0; n < log.length; n++) assert.equal(decodeLog(log.slice(0, n)), null);
  assert.equal(decodeLog(log.slice(0, 9) + (log[9] === "A" ? "B" : "A") + log.slice(10)), null);
  assert.equal(parseScene(u.search, catalog, "#s=" + text).scene.state.log, undefined);

  // How much flight fits. The room is what the state leaves of 2,000 characters; a row costs by what changed.
  const room = URL_LIMIT - 1 - (url.length - log.length - 3), bytes = Math.floor(room * 3 / 4);
  const rowsThatFit = (rows) => { let n = rows.length; while (n > 1 && encodeLog(rows.slice(0, n)).length > room) n = Math.floor(n * 0.9); return n; };
  // Hand flying: stick and rudder moving every frame (60 rows a second, two or three axes each). The circuit the gate
  // records is 2,971 rows in 100 s, about 30 rows a second.
  const busy = Array.from({ length: 4000 }, (_, i) => ({ tick: i * 2, controls: quantise(whole, [Math.sin(i / 9) * 0.3, Math.cos(i / 7) * 0.4, Math.sin(i / 13) * 0.1, 0.05, 0.7, 0, 0, 0, 0.9, 1, 3, 2, 2992]) }));
  const circuit = busy.filter((_, i) => i % 2 === 0), calm = busy.filter((_, i) => i % 30 === 0);
  const seconds = (rows) => { const n = rowsThatFit(rows); return [n, rows[n - 1].tick / 120]; };
  const [nb, sb] = seconds(busy), [nc, sc] = seconds(circuit), [nk, sk] = seconds(calm);
  console.log(`log in a link: ${room} characters of room (${bytes} bytes) beside a ${text.length}-character C172 state; continuous hand flying ${nb} rows = ${sb.toFixed(1)} s, at the circuit's rate ${nc} rows = ${sc.toFixed(1)} s, an input every half second ${nk} rows = ${sk.toFixed(0)} s; hands off: any length`);
  assert.ok(sb > 1 && sk > sb);
});

test("the parking brake rides in the state link, and a link from before it had one reads as brake off", async () => {
  const core = await coreFor({ vehicle: "c172", scenario: "calm", start: "runway" });
  core.init({ lat: end.lat, lon: end.lon, heading: end.true_heading });
  const blob = core.saveState();
  const { fromBase64Url, toBase64Url, fnv32 } = await import("../web/state-url.js");
  const set = encodeState(blob, { ...PAGE, parkingBrake: true }), off = encodeState(blob, { ...PAGE, parkingBrake: false }), old = encodeState(blob, { ...PAGE, parkingBrake: undefined });
  assert.equal(decodeState(set).state.page.parkingBrake, true);
  assert.equal(decodeState(off).state.page.parkingBrake, false);
  // The envelope is the one a page before 7 December 2026 wrote when the brake is off: the same text, bit for bit.
  assert.equal(off, old);
  assert.equal(decodeState(old).state.page.parkingBrake, false);
  assert.notEqual(set, off);
  // Everything else is as it was, and the flag is one bit: flags past it are still damage.
  const a = decodeState(set).state, b = decodeState(off).state;
  assert.deepEqual({ ...a.page, parkingBrake: false }, b.page);
  assert.deepEqual(a.blob, b.blob);
  const bytes = fromBase64Url(set); bytes[3] |= 16;
  new DataView(bytes.buffer).setUint32(bytes.length - 4, fnv32(bytes, bytes.length - 4), true);
  assert.equal(decodeState(toBase64Url(bytes)).ok, false);
});
