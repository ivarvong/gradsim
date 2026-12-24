// A link shared from the site as it stood on 13 December 2026: a Cessna on final, core 16ac0949, established by that
// day's rule (spawn-trim.js APPROACH_DEC_9). The rule has changed since, and moved the starting point by a centimetre,
// which was enough for the page to open such a link only approximately. It must open exactly, with its replay.
// The link is made here as that page made it: its archived core, its rule, the scenario's air with its gusts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadCore, Recorder } from "../web/sim-host.js";
import { loadWorld, runwayEnd, finalApproach } from "../web/world.js";
import { establishFinal, flySettle, APPROACH_DEC_9 } from "../web/spawn-trim.js";
import { encodeState, encodeLog, packPanel } from "../web/state-url.js";
import { supported, boot, frames } from "./support/page.mjs";
import { SCENARIOS } from "../web/scene.js";

const at = (p) => new URL(p, import.meta.url);
const bytes = async (path) => { const b = readFileSync(path); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); };
const json = async (path) => JSON.parse(readFileSync(path, "utf8"));
const FT = 0.3048, BUILD = "16ac0949", SCENARIO = process.env.GRADSIM_LINK_SCENARIO ?? "gusty";
const skip = supported ? false : "this node cannot replace a module (module.registerHooks)";

test("a link from the live site of 13 December, on final, opens exactly: same core, same instant, and it replays", { skip }, async () => {
  const world = await loadWorld(at("../web/world/").pathname, bytes, json);
  const core = await loadCore(readFileSync(at(`../web/cores/${BUILD}.wasm`)));
  core.setTerrainTile(world.tileBytes);
  core.setScenario(SCENARIOS.find((s) => s.id === SCENARIO)?.text ?? "");
  const { end, other } = runwayEnd(world.manifest, "HPN", "16");
  const angle = end.glide_path_angle?.degrees ?? 3, tch = (end.threshold_crossing_height_ft ?? 50) * FT;
  const placeAt = (back, up, speed) => { const p = finalApproach(end, other, 1852 + back, tch, angle, speed, (lat, lon) => world.tile.ground(lat, lon).height); return { ...p, spawn: { ...p.spawn, height: p.spawn.height + up } }; };
  const start = establishFinal(core, placeAt, angle, APPROACH_DEC_9);
  core.init(start.place);
  const log = new Recorder(core, start.place, new Date("2026-12-14T16:00:00Z"));
  flySettle(core, start.place, start.hold, APPROACH_DEC_9, (tick, wire) => log.note(tick, wire));
  const wire = [0, 0, 0, Math.round(start.trim * 1000), Math.round(start.throttle * 1000), 0, 0, start.flaps, 1000, 0, log.rows.at(-1).controls[10], log.rows.at(-1).controls[11], 2992];
  log.note(core.get("tick"), wire);
  core.step(3 * core.schema.tick_hz, wire);
  const fingerprint = core.fingerprint(), tick = core.get("tick");
  const page = { paused: true, lightMs: Date.UTC(2026, 11, 14, 16), instruments: packPanel(null), vehicle: [0, 0, 0],
    view: { mode: "cockpit", yaw: 0, pitch: 0, distance: 16, height: 3.5, pinned: false, towerEye: null } };
  const query = SCENARIO === "calm" ? "" : `&scenario=${SCENARIO}`;

  const sim = await boot(`?mode=flight&start=final${query}&t=2026-12-14T16:00:00Z#s=${encodeState(core.saveState(), page)}&l=${encodeLog(log.rows)}`);
  const state = sim.state();
  assert.equal(state.note, null, "exactly, not approximately: " + JSON.stringify(state.note));
  assert.equal(state.restored, true);
  assert.equal(sim.core.build, BUILD, "on the core that flew it");
  assert.equal(sim.core.get("tick"), tick);
  assert.equal(sim.core.fingerprint(), fingerprint);
  assert.equal(state.forked, false, "with its log: Replay and Log stay");
  sim.pause(false); sim.replay();
  for (let i = 0; i < 1500 && sim.mode() === "replay"; i++) frames(1);
  assert.ok(sim.message().startsWith("Replay matched bit-for-bit"), sim.message());
});
