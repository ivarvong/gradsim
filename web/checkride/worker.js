// The checkride's heavy work, off the page's thread: verifying a link (replay on the build that flew it, rescore) and
// the coach's search for the nearest passing flight. Messages in: { id, job: "verify", text } or { id, job: "coach",
// logText, mission, result, criterion, taskIndex }. Out: { id, progress } while working, then { id, ok, ... } or
// { id, error }. A module worker: the same modules the page and the tests use.
import { loadCore, buildId } from "../sim-host.js";
import { loadWorld } from "../world.js";
import { drivable, corePath } from "../core-archive.js";
import { decodeLink, verifyLink } from "./link.js";
import { nearestPass } from "./coach.js";
import { missionById } from "./missions.js";

const root = new URL("../", import.meta.url);
const bytes = async (path) => { const r = await fetch(new URL(path, root)); if (!r.ok) throw new Error(`${path}: ${r.status}`); return r.arrayBuffer(); };
let world = null;
const theWorld = async () => (world ??= await loadWorld("world/", bytes, async (p) => (await fetch(new URL(p, root))).json()));

/** A core of build `build` with the world's terrain: the archive's bytes, used only when they hash to that name. */
async function coreOf(build) {
  const current = await bytes("sim.wasm");
  let b = buildId(current) === build || !build ? current : null;
  if (!b) {
    try { const a = await bytes(corePath(build)); if (buildId(a) === build && drivable(a).ok) b = a; } catch { b = null; }
  }
  if (!b) return null;
  const core = await loadCore(b);
  core.setTerrainTile((await theWorld()).tileBytes);
  return core;
}

self.onmessage = async ({ data: m }) => {
  const post = (x) => self.postMessage({ id: m.id, ...x });
  try {
    if (m.job === "verify") {
      const decoded = await decodeLink(m.text);
      if (decoded.error) return post({ ok: false, status: "unreadable", why: decoded.error, header: decoded.header ?? null });
      const core = await coreOf(decoded.header.build);
      if (!core) return post({ ok: false, status: "no-core", why: `Core build ${decoded.header.build} is not in this site's archive, so the flight cannot be replayed bit for bit here.`, header: decoded.header });
      const t0 = performance.now();
      const v = await verifyLink(core, decoded, { trace: 12, onProgress: (tick, end) => post({ progress: tick / end }) });
      post({ ok: true, status: v.status, why: v.why, header: v.header, result: v.result ?? null, digest: v.digest ?? null, trace: v.replay?.trace ?? null,
        logText: decoded.logText, missionId: decoded.mission.id, build: core.build, seconds: (performance.now() - t0) / 1000 });
    } else if (m.job === "coach") {
      const core = await coreOf(null);
      const mission = missionById(m.mission);
      const fix = await nearestPass(core, m.logText, mission, m.result, m.criterion, { taskIndex: m.taskIndex, onIteration: (i, h) => post({ progress: Math.min(0.95, (i + 1) / 9), iteration: h }) });
      const { result, ...rest } = fix;
      post({ ok: true, fix: rest });
    } else post({ error: "unknown job " + m.job });
  } catch (err) {
    post({ error: String(err?.message ?? err) });
  }
};
