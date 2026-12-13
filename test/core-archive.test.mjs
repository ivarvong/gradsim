// A state link outlives the core that saved it. The build it names is kept in the archive (web/cores/<build>.wasm) and
// flown from there, so the state restores bit for bit while another build is current. A build the archive does not
// hold, or one this page can no longer drive, lends the flight its motion on the current core instead.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadCore, buildId, quantise } from "../web/sim-host.js";
import { chooseCore, corePath, drivable, wantsCurrentCore, kinematicNote, CORE_ABI } from "../web/core-archive.js";
import { encodeState, decodeState, stateText, summary, readHeader, headerMismatch } from "../web/state-url.js";
import { hashCode } from "../scripts/hash-code.mjs";

const web = new URL("../web/", import.meta.url).pathname;
const A = new Uint8Array(readFileSync(web + "sim.wasm"));
// The same physics with one more byte (an empty custom section named "x"): another build, as a rebuild would be.
const B = new Uint8Array([...A, 0, 2, 1, 0x78]);
const PLACE = { lat: 41.067, lon: -73.7076, heading: 160, spawn: { kind: "airborne", height: 300, speed: 40 } };
const law = (core, i) => quantise(core, [((i % 7) - 3) * 0.04, ((i % 5) - 2) * 0.06, 0, 0.05, 0.7, 0, 0, 0, 0.9, 1, 3, 2, 2992]);
const start = (core) => { core.setTerrainLevel(120); core.setScenario("wind surface 250 12\nturbulence 7 moderate"); core.init(PLACE); return core; };
const fly = (core, from, to) => { for (let i = from; i < to; i++) core.step(12, law(core, i)); };
const archiveOf = (files) => async (path) => files[path] ?? null;

/** A flight on build A, saved at hold 60, and where it gets to uninterrupted. */
async function flown() {
  const whole = start(await loadCore(A));
  fly(whole, 0, 60);
  const blob = whole.saveState(), text = encodeState(blob, { paused: true, lightMs: 1.7e12, view: { mode: "chase", yaw: 0, pitch: 0, distance: 16, height: 3.5 } });
  const at = whole.snapshot();
  fly(whole, 60, 200);
  const decoded = decodeState(text);
  return { blob, text, at, end: whole.fingerprint(), state: summary(text, decoded.state) };
}

test("a state saved on build A restores bit for bit while build B is current", async () => {
  assert.notEqual(buildId(A), buildId(B));
  const { blob, state, end } = await flown();
  assert.equal(state.build, buildId(A));
  const asked = [];
  const chosen = await chooseCore(state, B, async (path) => { asked.push(path); return path === corePath(buildId(A)) ? A : null; });
  assert.deepEqual(asked, [`cores/${buildId(A)}.wasm`]);
  assert.equal(chosen.how, "archived");
  assert.equal(chosen.build, buildId(A));
  assert.equal(chosen.core.build, buildId(A));
  const core = start(chosen.core);
  assert.equal(headerMismatch(readHeader(blob).words, readHeader(core.saveState()).words), null);
  core.loadState(blob);
  fly(core, 60, 200);
  assert.equal(core.fingerprint(), end, "the archived build flies the saved state to the uninterrupted flight's bits");
  // The current build itself refuses that state: this is what the archive is for.
  const current = start(await loadCore(B));
  assert.throws(() => current.loadState(blob), /saved state rejected/);
  // No state, a refused state, or this build's own state: the current core, and the archive is not asked.
  for (const s of [undefined, { ok: false, error: {} }, { ...state, build: buildId(B) }]) {
    const own = await chooseCore(s, B, async () => { throw new Error("not asked"); });
    assert.equal(own.how, "current");
    assert.equal(own.core.build, buildId(B));
  }
});

test("a build the archive does not hold lends its motion to the current core, and the page says it is approximate", async () => {
  const { blob, state, at, end } = await flown();
  const chosen = await chooseCore(state, B, archiveOf({}));
  assert.deepEqual([chosen.how, chosen.why, chosen.build, chosen.wanted], ["kinematic", "not-archived", buildId(B), buildId(A)]);
  const core = start(chosen.core), fresh = core.snapshot();
  core.adoptMotion(blob);
  const now = core.snapshot();
  for (const k of ["tick", "lat", "lon", "altitude", "altitude_msl", "agl", "roll", "pitch", "heading", "true_airspeed", "vertical_speed", "ground_speed"]) assert.equal(now[k], at[k], k + " is the saved one");
  assert.notEqual(now.lat, fresh.lat);
  // The page then starts the session as a flight at that height and speed, and puts the motion in again (flight-page.js).
  core.init({ ...PLACE, spawn: { kind: "airborne", height: now.agl, speed: now.true_airspeed } });
  core.adoptMotion(blob);
  assert.equal(core.get("lat"), at.lat);
  fly(core, 60, 200);
  assert.equal(core.get("status"), 0, "and it flies on");
  assert.notEqual(core.fingerprint(), end, "a new flight from there, not the old one: the gusts and the systems start fresh");
  const note = kinematicNote(chosen.why, chosen.wanted, chosen.build);
  assert.match(note, new RegExp(`build ${buildId(A)}, which is not in the archive`));
  assert.match(note, /approximate/);
  // Another vehicle's state, or a cut one, is not adopted, and the session stays as it was.
  const before = core.fingerprint();
  assert.throws(() => core.adoptMotion(blob.subarray(0, 64)));
  assert.equal(core.fingerprint(), before);
});

test("an archived build this page cannot drive, or bytes that are not the build named, are never flown", async () => {
  const { state } = await flown();
  // A real WebAssembly module with none of the exports: an ABI this page does not know.
  const bare = new Uint8Array([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]);
  assert.deepEqual(drivable(bare), { ok: false, missing: CORE_ABI.exports });
  assert.equal(drivable(A).ok, true);
  assert.equal(drivable(new Uint8Array([1, 2, 3])).ok, false);
  const old = await chooseCore({ ...state, build: buildId(bare) }, B, archiveOf({ [corePath(buildId(bare))]: bare }));
  assert.deepEqual([old.how, old.why, old.core.build], ["kinematic", "abi", buildId(B)]);
  assert.match(kinematicNote(old.why, old.wanted, old.build), /can no longer drive/);
  // An export set that is right with a schema outside the range is the same.
  const was = CORE_ABI.schema;
  CORE_ABI.schema = [CORE_ABI.schema[1] + 1, CORE_ABI.schema[1] + 2];
  try { assert.equal((await chooseCore(state, B, archiveOf({ [corePath(buildId(A))]: A }))).why, "abi"); } finally { CORE_ABI.schema = was; }
  // The archive answers with other bytes under the name: not that build, so not flown.
  const lied = await chooseCore(state, B, archiveOf({ [corePath(buildId(A))]: B }));
  assert.deepEqual([lied.how, lied.why, lied.core.build], ["kinematic", "not-that-build", buildId(B)]);
  // A fetch that fails is a build that is not there.
  assert.equal((await chooseCore(state, B, async () => { throw new Error("offline"); })).why, "not-archived");
  // A build id that is not eight hex digits is never made into a path.
  assert.equal((await chooseCore({ ...state, build: "../../x" }, B, async () => { throw new Error("not asked"); })).why, "not-archived");
});

test("core=current in the fragment asks for the current core, and the state is still read", async () => {
  const { state, text } = await flown();
  assert.equal(wantsCurrentCore(`#s=${text}&core=current`), true);
  assert.equal(wantsCurrentCore(`#s=${text}`), false);
  assert.equal(wantsCurrentCore(""), false);
  assert.equal(stateText(`#s=${text}&core=current`), text);
  const chosen = await chooseCore(state, B, async () => { throw new Error("not asked"); }, { preferCurrent: true });
  assert.deepEqual([chosen.how, chosen.why, chosen.core.build], ["kinematic", "asked", buildId(B)]);
});

test("the archive in the tree holds the core being shipped, and every file is the build its name says", () => {
  const names = readdirSync(web + "cores");
  assert.ok(names.includes(buildId(A) + ".wasm"), `web/cores has no ${buildId(A)}.wasm: run node scripts/archive-core.mjs`);
  for (const name of names) {
    assert.match(name, /^[0-9a-f]{8}\.wasm$/);
    const bytes = readFileSync(web + "cores/" + name);
    assert.equal(buildId(bytes) + ".wasm", name);
  }
  assert.deepEqual(new Uint8Array(readFileSync(web + corePath(buildId(A)))), A);
});

test("the build leaves the archive where it is, and refuses a tree whose archive is wrong", async () => {
  const tree = (cores) => {
    const dir = mkdtempSync(join(tmpdir(), "gradsim-build-"));
    writeFileSync(join(dir, "index.html"), `<script async src="telemetry.js"></script>\n<script type="module">fetch("sim.wasm");</script>\n`);
    writeFileSync(join(dir, "telemetry.js"), "// telemetry\n");
    writeFileSync(join(dir, "sim.wasm"), A);
    mkdirSync(join(dir, "cores"));
    for (const [name, bytes] of Object.entries(cores)) writeFileSync(join(dir, "cores", name), bytes);
    return dir;
  };
  const good = tree({ [buildId(A) + ".wasm"]: A, [buildId(B) + ".wasm"]: B });
  await hashCode(good);
  assert.deepEqual(new Uint8Array(readFileSync(join(good, "cores", buildId(A) + ".wasm"))), A, "the archived core keeps its path and its bytes");
  assert.deepEqual(readdirSync(join(good, "cores")).sort(), [buildId(A) + ".wasm", buildId(B) + ".wasm"].sort());
  assert.equal(existsSync(join(good, "sim.wasm")), false, "the current core moved under /code/");
  assert.equal(readdirSync(join(good, "code")).filter((n) => /^sim\.[0-9a-f]{12}\.wasm$/.test(n)).length, 1);
  assert.equal(readdirSync(join(good, "code")).some((n) => n.startsWith(buildId(B))), false, "an archived core has no /code/ twin to stand in for anything");
  await assert.rejects(hashCode(tree({ [buildId(B) + ".wasm"]: B })), /not in the archive/);
  await assert.rejects(hashCode(tree({ [buildId(A) + ".wasm"]: A, [buildId(B) + ".wasm"]: A })), /not the build its name says/);
  await assert.rejects(hashCode(tree({ [buildId(A) + ".wasm"]: A, "latest.wasm": A })), /holds only cores\/<build>\.wasm/);
});

test("the first build that carried state links (4bc166d0) still restores exactly under the core of today", async () => {
  const old = new Uint8Array(readFileSync(web + "cores/4bc166d0.wasm"));
  assert.notEqual(buildId(A), "4bc166d0", "the current core is a later build");
  const whole = start(await loadCore(old));
  fly(whole, 0, 60);
  const blob = whole.saveState(), text = encodeState(blob, { paused: true, lightMs: 1.7e12, view: { mode: "cockpit", yaw: 0, pitch: 0, distance: 16, height: 3.5 } });
  fly(whole, 60, 200);
  const state = summary(text, decodeState(text).state);
  assert.equal(state.build, "4bc166d0");
  const chosen = await chooseCore(state, A, async (path) => new Uint8Array(readFileSync(web + path)));
  assert.equal(chosen.how, "archived");
  const core = start(chosen.core);
  core.loadState(blob);
  fly(core, 60, 200);
  assert.equal(core.fingerprint(), whole.fingerprint());
  // And asked onto the current core, it starts from the same place.
  const now = start((await chooseCore(state, A, null, { preferCurrent: true })).core);
  now.adoptMotion(blob);
  assert.equal(now.get("tick"), 720);
  console.log(`4bc166d0 state restored on its archived core with ${buildId(A)} current: ${core.fingerprint()} = uninterrupted ${whole.fingerprint()}`);
});
