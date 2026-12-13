// The checkride's heavy work, off the page's thread: verifying a link (replay on the build that flew it, rescore) and
// the coach's search for the nearest passing flight. Messages in: { id, job: "verify", text } or { id, job: "coach",
// logText, mission, result, criterion, taskIndex, checkpoints?, samples? }. Out: { id, progress } while working, then
// { id, ok, ... } or { id, error }. A module worker: the same modules the page and the tests use.
//
// The coach starts at the failed stretch, not at tick 0: from the saved state nearest it and with the scorer resumed
// from the flight's own samples. A live flight's page sends both (it kept them while flying); a verified link's replay
// keeps them here, so a coach request after a verification flies nothing before the stretch.
import { loadCore, buildId } from "../sim-host.js";
import { loadWorld } from "../world.js";
import { drivable, corePath } from "../core-archive.js";
import { decodeLink, verifyLink } from "./link.js";
import { nearestPass, prepare } from "./coach.js";
import { missionById } from "./missions.js";

// The site's root. Unbuilt this file is web/checkride/worker.js; in the hashed build (scripts/build.mjs) it is served from
// /code/checkride/, while what it fetches (world/, cores/, and sim.wasm, rewritten to "code/sim.<hash>.wasm") stays at
// the site's root. Resolving against /code/ asked for /code/code/sim.<hash>.wasm: 404, "Could not verify" (ship 16 canary).
const up = new URL("../", import.meta.url);
const root = up.pathname.endsWith("/code/") ? new URL("../", up) : up;
const bytes = async (path) => { const r = await fetch(new URL(path, root)); if (!r.ok) throw new Error(`${path}: ${r.status}`); return r.arrayBuffer(); };
let world = null;
const theWorld = async () => (world ??= await loadWorld("world/", bytes, async (p) => (await fetch(new URL(p, root))).json()));
const cores = new Map();
/** Each flight's saved states and samples, by its log text (the last few). */
const prepared = new Map();
const remember = (text, v) => { prepared.set(text, v); while (prepared.size > 3) prepared.delete(prepared.keys().next().value); };

/** A core of build `build` with the world's terrain: the archive's bytes, used only when they hash to that name. */
async function coreOf(build) {
  if (cores.has(build)) return cores.get(build);
  const current = await bytes("sim.wasm");
  let b = buildId(current) === build || !build ? current : null;
  if (!b) {
    try { const a = await bytes(corePath(build)); if (buildId(a) === build && drivable(a).ok) b = a; } catch { b = null; }
  }
  if (!b) return null;
  const core = await loadCore(b);
  core.setTerrainTile((await theWorld()).tileBytes);
  cores.set(build, core);
  return core;
}

// One job at a time: the jobs share the cores, and a job's awaits would otherwise let another move them.
let queue = Promise.resolve();
self.onmessage = ({ data }) => { queue = queue.then(() => run(data)); };

async function run(m) {
  const post = (x, transfer) => self.postMessage({ id: m.id, ...x }, transfer ?? []);
  try {
    if (m.job === "verify") {
      const decoded = await decodeLink(m.text);
      if (decoded.error) return post({ ok: false, status: "unreadable", why: decoded.error, header: decoded.header ?? null });
      const core = await coreOf(decoded.header.build);
      if (!core) return post({ ok: false, status: "no-core", why: `Core build ${decoded.header.build} is not in this site's archive, so the flight cannot be replayed bit for bit here.`, header: decoded.header });
      const t0 = performance.now();
      const v = await verifyLink(core, decoded, { trace: 12, checkpoint: 240, keepSamples: true, onProgress: (tick, end) => post({ progress: tick / end }) });
      if (v.replay?.samples && core.build === (await coreOf(null)).build) remember(decoded.logText, { checkpoints: v.replay.checkpoints, samples: v.replay.samples });
      post({ ok: true, status: v.status, why: v.why, header: v.header, result: v.result ?? null, digest: v.digest ?? null, trace: v.replay?.trace ?? null,
        logText: decoded.logText, missionId: decoded.mission.id, build: core.build, seconds: (performance.now() - t0) / 1000 });
    } else if (m.job === "coach") {
      const core = await coreOf(null);
      const mission = missionById(m.mission);
      const t0 = performance.now();
      let prep = m.samples?.length ? { checkpoints: m.checkpoints ?? [], samples: m.samples } : prepared.get(m.logText);
      if (!prep) { post({ progress: 0.02, phase: "replaying the flight once" }); prep = await prepare(core, m.logText, mission); remember(m.logText, prep); }
      const prepSeconds = (performance.now() - t0) / 1000;
      const fix = await nearestPass(core, m.logText, mission, m.result, m.criterion, { taskIndex: m.taskIndex, checkpoints: prep.checkpoints, samples: prep.samples,
        onIteration: (i, h) => post({ progress: Math.min(0.95, (i + 1) / 9), iteration: { iteration: h.iteration, violation: h.violation, tau: h.tau } }) });
      const { result, ...rest } = fix;
      post({ ok: true, fix: { ...rest, timing: { ...rest.timing, prepare: prepSeconds } } });
    } else post({ error: "unknown job " + m.job });
  } catch (err) {
    post({ error: String(err?.message ?? err) });
  }
}
