// A flight log through the core and the scorer: replay it tick by tick, hand every tick's snapshot to the scorer, keep
// a light trace for the debrief's timeline and saved states to jump the replay with. Pure apart from the core it is
// given (sim-host.js); the page, its worker and the tests all score through this.
import { Replay, parseLog } from "../sim-host.js";
import { createScorer, SAMPLE_FIELDS, digest } from "./scorer.js";
import { FT, KT, DEG } from "./acs.js";

/** A function that reads the scorer's sample from `core`'s current snapshot. */
export function sampler(core) {
  const wheels = core.schema.c172_wheels ?? [];
  return () => {
    const w = core.snapshot(), s = {};
    for (const k of SAMPLE_FIELDS) s[k] = w[k];
    s.first = w.touchdown === 1 ? (wheels[w.touchdown_wheel] ?? String(w.touchdown_wheel)) : "";
    return s;
  };
}

/** The trace kept for the timeline: one row every `every` ticks. Display units. */
export const TRACE_FIELDS = ["tick", "alt", "agl", "ias", "bank", "hdg", "vs", "along", "across"];
export const traceRow = (s) => [s.tick, s.altitude_msl / FT, s.agl / FT, s.indicated_airspeed / KT, s.roll / DEG, s.heading / DEG, s.vertical_speed / FT * 60, s.runway_along, s.runway_across];

/** Whether a log is a flight of `mission`: the same vehicle, place, spawn and scenario. Returns null or the reason. */
export function wrongStart(log, mission) {
  const p = mission.place, q = log.place, a = p.spawn ?? { kind: "parked" }, b = q.spawn ?? { kind: "parked" };
  if (log.vehicle !== "c172") return "it is not a Cessna 172 flight";
  if (q.lat !== p.lat || q.lon !== p.lon || q.heading !== p.heading || a.kind !== b.kind || (a.kind === "airborne" && (a.height !== b.height || a.speed !== b.speed))) return "it starts somewhere else than the mission";
  const want = mission.scenario.split("\n").map((l) => l.trim()).filter(Boolean).join("\n");
  if (log.scenario.join("\n") !== want) return "its scenario is not the mission's";
  return null;
}

/**
 * Replay `logText` on `core` (terrain already set) and score it against `mission`. Options: `trace` (ticks between
 * trace rows, 12: 10 a second), `checkpoint` (ticks between saved states, 0 for none), `onProgress(tick, end)`, and
 * `yieldEvery` (ticks between awaits, so a page or worker stays responsive), `keepSamples` (keep every tick's scorer
 * sample: the coach resumes the scorer from them). Resolves to { result, digest, verdict ("match" | "diverged"),
 * fingerprint, end, trace, checkpoints, samples, wrongStart }.
 */
export async function replayAndScore(core, logText, mission, { trace = 12, checkpoint = 0, onProgress = null, yieldEvery = 2400, keepSamples = false } = {}) {
  const log = parseLog(logText);
  const replay = new Replay(core, log);
  const scorer = createScorer(mission), read = sampler(core), rows = [], checkpoints = [], samples = keepSamples ? [] : null;
  const end = log.end.tick;
  for (let tick = 0; ; tick++) {
    const s = read();
    scorer.push(s);
    samples?.push(s);
    if (tick % trace === 0) rows.push(traceRow(s));
    if (checkpoint && tick % checkpoint === 0 && core.saveState) checkpoints.push({ tick, blob: core.saveState() });
    if (tick >= end) break;
    replay.advance(1);
    if (yieldEvery && tick % yieldEvery === 0) { onProgress?.(tick, end); await null; }
  }
  onProgress?.(end, end);
  const result = scorer.result();
  return { result, digest: await digest(result), verdict: replay.verdict ?? "diverged", fingerprint: core.fingerprint(), end, trace: rows, checkpoints, samples, wrongStart: wrongStart(log, mission), log };
}

/** Score a flight already flown, from its samples (the page's live scorer, or a test's synthetic flight). */
export async function scoreSamples(samples, mission) {
  const scorer = createScorer(mission);
  for (const s of samples) scorer.push(s);
  const result = scorer.result();
  return { result, digest: await digest(result) };
}
