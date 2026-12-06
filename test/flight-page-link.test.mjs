// A link to an instant of a flight that began on final, made before starts on final were established (spawn-trim.js):
// that flight began level at the point itself, 70 kt, flaps up, and its log is from there. The page must open it as it
// was: the state restored exactly, on the core, and the log it carries replayed to the same fingerprint.
// The link is made here as the page of that time made it: the core's state after five seconds, and one row of log.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadCore } from "../web/sim-host.js";
import { loadWorld, runwayEnd, finalApproach } from "../web/world.js";
import { handsOff } from "../web/spawn-trim.js";
import { encodeState, encodeLog, packPanel } from "../web/state-url.js";
import { supported, boot, frames } from "./support/page.mjs";

const at = (p) => new URL(p, import.meta.url);
const bytes = async (path) => { const b = readFileSync(path); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); };
const json = async (path) => JSON.parse(readFileSync(path, "utf8"));
const KT = 0.514444, FT = 0.3048;
const skip = supported ? false : "this node cannot replace a module (module.registerHooks)";

test("a link made when a start on final was level opens as that flight: restored exactly, and its log replays", { skip }, async () => {
  const world = await loadWorld(at("../web/world/").pathname, bytes, json);
  const core = await loadCore(readFileSync(at("../web/sim.wasm")));
  core.setTerrainTile(world.tileBytes);
  const { end, other } = runwayEnd(world.manifest, "HPN", "16");
  // The start as flight-page.js had it: a nautical mile out on the glide path at 70 kt, 25 percent power, trim 0.2.
  const old = finalApproach(end, other, 1852, (end.threshold_crossing_height_ft ?? 50) * FT, end.glide_path_angle?.degrees ?? 3, 70 * KT, (lat, lon) => world.tile.ground(lat, lon).height);
  core.init(old);
  const wire = handsOff(core, 0.2, 0.25);
  core.step(5 * core.schema.tick_hz, wire);
  const fingerprint = core.fingerprint(), tick = core.get("tick"), pitch = core.get("pitch");
  const page = { paused: true, lightMs: Date.UTC(2026, 5, 1, 16), instruments: packPanel(null), vehicle: [0, 0, 0],
    view: { mode: "cockpit", yaw: 0, pitch: 0, distance: 16, height: 3.5, pinned: false, towerEye: null } };
  const link = `?mode=flight&start=final&t=2026-06-01T16:00:00Z#s=${encodeState(core.saveState(), page)}&l=${encodeLog([{ tick: 0, controls: wire }])}`;

  const sim = await boot(link);
  const state = sim.state();
  assert.equal(state.carried, true);
  assert.equal(state.restored, true, JSON.stringify(state.note));
  assert.equal(state.note, null, "exactly, not approximately");
  assert.equal(state.forked, false, "with its log: Replay and Log stay");
  assert.equal(sim.core.get("tick"), tick);
  assert.equal(sim.core.fingerprint(), fingerprint, "the same flight at the same instant");
  assert.equal(sim.core.get("pitch"), pitch);
  assert.equal(sim.controls().flown.flaps, 0, "flaps up, as it was flown");
  assert.equal(sim.paused(), true, "a link to an instant opens paused");
  sim.pause(false);
  sim.replay();
  assert.equal(sim.mode(), "replay");
  assert.ok(sim.core.get("tick") < tick, "from its own beginning: there was no settle to skip");
  for (let i = 0; i < 600 && sim.mode() === "replay"; i++) frames(1);
  assert.equal(sim.mode(), "stopped");
  assert.ok(sim.message().startsWith("Replay matched bit-for-bit"), sim.message());
  // Starting again from here is a start on final as it is now: established.
  sim.start("final"); frames(1);
  assert.equal(sim.controls().flown.flaps, 20);
  assert.ok(sim.core.get("tick") >= 12 * sim.core.schema.tick_hz);
});
