// The core archive: every core build that was shipped stays at cores/<build>.wasm, named by the build id a saved state
// carries (sim-host.js buildId, FNV-1a 32 of the binary). A state link continues bit for bit only on the build that
// saved it, so the page instantiates that build, not the current one, when the link names another.
//
// The page talks to an archived core through sim-host.js, and can only drive one whose ABI it still knows: the export
// set below and the snapshot schema range. A build outside that, or one the archive does not hold, is not flown. The
// flight then starts on the current core from the state's motion (position, attitude, velocities) and held controls,
// which is approximate, and the page says so.
//
// Pure apart from WebAssembly: the page and the tests use the same choice.
import { buildId, loadCore } from "./sim-host.js";

/**
 * The ABI this page drives. `version` is bumped when the page starts to need something an older core lacks (a new
 * export, a schema change it cannot read): cores archived before that become kinematic-only for the new page.
 * `exports` is what a flight with a saved state calls; `schema` the snapshot schema versions sim-host.js reads.
 */
export const CORE_ABI = {
  version: 1,
  schema: [7, 7],
  exports: ["memory", "sim_schema_ptr", "sim_schema_len", "sim_inbox", "sim_build", "sim_vehicle", "sim_scenario", "sim_terrain_tile", "sim_terrain_coarse_tile",
    "sim_terrain_outside", "sim_sr71_start", "sim_init", "sim_init_airborne", "sim_controls_ptr", "sim_step_controls", "sim_snapshot_ptr", "sim_snapshot_len",
    "sim_state_save", "sim_state_load", "sim_outbox_ptr", "sim_outbox_len"],
};

/** Where a build lives, relative to the page. The name is the content: the bytes there hash to `build`, or are not used. */
export const corePath = (build) => `cores/${build}.wasm`;

/** Whether this page can drive the core in `bytes`, by its export set: { ok, missing }. Does not run it. */
export function drivable(bytes) {
  let names;
  try { names = new Set(WebAssembly.Module.exports(new WebAssembly.Module(bytes)).map((e) => e.name)); }
  catch { return { ok: false, missing: ["a WebAssembly module"] }; }
  const missing = CORE_ABI.exports.filter((n) => !names.has(n));
  return { ok: missing.length === 0, missing };
}

/** `core=current` in a state link's fragment: fly on the current core, from the state's motion, whatever build saved it. */
export function wantsCurrentCore(hash) {
  return String(hash ?? "").replace(/^#/, "").split("&").includes("core=current");
}

/**
 * The core to fly a scene on. `state` is the scene's (scene.js: `{ ok, build, ... }` or absent), `current` the bytes
 * of this page's own core, `fetchBytes(path)` resolves to bytes or null when the file is not there.
 * Returns { core, bytes, how, build, why }:
 *   how "current":   no state, or the state is this build's;
 *   how "archived":  the state's own build, from the archive: the state restores exactly;
 *   how "kinematic": the current core; the state can only lend its motion. `why`: "asked", "not-archived",
 *                    "not-that-build" (the archive's bytes do not hash to the name: never flown), or "abi".
 */
export async function chooseCore(state, current, fetchBytes, { preferCurrent = false } = {}) {
  const here = buildId(current);
  const own = async (how, why = null, wanted = here) => ({ core: await loadCore(current), bytes: current, how, build: here, wanted, why });
  if (!state?.ok || !state.build || state.build === here) return own("current");
  if (preferCurrent) return own("kinematic", "asked", state.build);
  if (!/^[0-9a-f]{8}$/.test(state.build)) return own("kinematic", "not-archived", state.build);
  let bytes = null;
  try { bytes = await fetchBytes(corePath(state.build)); } catch { bytes = null; }
  if (!bytes) return own("kinematic", "not-archived", state.build);
  if (buildId(bytes) !== state.build) return own("kinematic", "not-that-build", state.build);
  if (!drivable(bytes).ok) return own("kinematic", "abi", state.build);
  let core;
  try { core = await loadCore(bytes); } catch { return own("kinematic", "abi", state.build); }
  const v = core.schema.schema;
  if (!(v >= CORE_ABI.schema[0] && v <= CORE_ABI.schema[1])) return own("kinematic", "abi", state.build);
  return { core, bytes, how: "archived", build: state.build, wanted: state.build, why: null };
}

/** The sentence for a flight that could only take a state's motion. */
export function kinematicNote(why, wanted, here) {
  const cause = why === "asked" ? `Continued on the current core (build ${here}) from a state saved by build ${wanted}.`
    : why === "abi" ? `This link's flight was saved by core build ${wanted}, which this page can no longer drive.`
    : why === "not-that-build" ? `This link's flight was saved by core build ${wanted}, and the archive's copy of it is not that build.`
    : why === "not-archived" ? `This link's flight was saved by core build ${wanted}, which is not in the archive here.`
    : `This link's flight was saved for another ${why}.`;
  return `${cause}\nThe flight starts from its position, attitude, speed and controls on build ${here}. That is approximate: engine, systems, fuel and weather start fresh.`;
}
