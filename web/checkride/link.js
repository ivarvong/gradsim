// The verifiable checkride link: a flight and the score claimed for it, in the URL's fragment (`#c=...`, never sent
// to a server). Opening it replays the flight on the core build that flew it (core-archive.js), scores it again with
// the scorer, and says "verified" only when the replay ends on the log's fingerprint and the recomputed score's
// digest is the claimed one. The format is documented in docs/checkride.md.
//
// The payload, before compression:
//   bytes 0..1   "CR"
//   byte  2      1 (this format)
//   varint       length of the header, then the header: UTF-8 JSON
//                { mission, missionVersion, scorer, core, build, hz, terrain, end: { tick, fingerprint },
//                  claim: { digest, pass, passed, graded } }
//   the rest     the control rows, state-url.js encodeLog's bytes ("GL" 1: tick deltas, changed-control masks and
//                zigzag deltas, an FNV-1a check)
// then deflate-raw (CompressionStream), then base64url. The log's place and scenario are not in it: they are the
// mission's, so a link cannot score a flight that started anywhere else.
import { encodeLog, decodeLog, toBase64Url, fromBase64Url } from "../state-url.js";
import { parseLog, LOG_FORMAT } from "../sim-host.js";
import { missionById } from "./missions.js";
import { SCORER_VERSION } from "./scorer.js";
import { replayAndScore } from "./flight.js";

export const LINK_FORMAT = 1;
const MAGIC = [0x43, 0x52];

async function pipe(bytes, stream) {
  const out = new Response(new Blob([bytes]).stream().pipeThrough(stream));
  return new Uint8Array(await out.arrayBuffer());
}

/** The fragment text (without "#c=") for a flight `logText` of `mission`, claiming `result` with `digest`. */
export async function encodeLink(logText, mission, result, digest) {
  const log = parseLog(logText);
  const header = {
    mission: mission.id, missionVersion: mission.version, scorer: SCORER_VERSION, core: log.core, build: log.build, hz: log.hz, terrain: log.terrain,
    end: log.end, claim: { digest, pass: result.pass, passed: result.passed, graded: result.graded },
  };
  const h = new TextEncoder().encode(JSON.stringify(header)), rows = fromBase64Url(encodeLog(log.rows));
  const len = []; let v = h.length; while (v >= 0x80) { len.push((v & 0x7f) | 0x80); v >>>= 7; } len.push(v);
  const raw = new Uint8Array(3 + len.length + h.length + rows.length);
  raw.set([...MAGIC, LINK_FORMAT, ...len]); raw.set(h, 3 + len.length); raw.set(rows, 3 + len.length + h.length);
  return toBase64Url(await pipe(raw, new CompressionStream("deflate-raw")));
}

/** The `c=` part of a fragment, or null. */
export function linkText(hash) {
  for (const part of String(hash ?? "").replace(/^#/, "").split("&")) if (part.startsWith("c=")) return part.slice(2);
  return null;
}

/**
 * The reverse: { header, mission, logText } or { error }. The log text is rebuilt from the mission's start, the
 * header's core, terrain and end, and the rows.
 */
export async function decodeLink(text) {
  const z = fromBase64Url(String(text ?? ""));
  if (!z) return { error: "The link is not base64url." };
  let raw;
  try { raw = await pipe(z, new DecompressionStream("deflate-raw")); } catch { return { error: "The link is cut or altered (it does not decompress)." }; }
  if (raw[0] !== MAGIC[0] || raw[1] !== MAGIC[1]) return { error: "This is not a checkride link." };
  if (raw[2] !== LINK_FORMAT) return { error: `This checkride link is format ${raw[2]}; this page reads format ${LINK_FORMAT}.` };
  let at = 3, n = 0, m = 1;
  for (;;) { const x = raw[at++]; if (x === undefined) return { error: "The link is cut." }; n += (x & 0x7f) * m; if (x < 0x80) break; m *= 128; }
  let header;
  try { header = JSON.parse(new TextDecoder().decode(raw.subarray(at, at + n))); } catch { return { error: "The link's header is not readable." }; }
  const rows = decodeLog(toBase64Url(raw.subarray(at + n)));
  if (!rows) return { error: "The link's flight is cut or altered (its check does not match)." };
  const mission = missionById(header.mission);
  if (!mission) return { error: `This page has no mission "${header.mission}".`, header };
  if (mission.version !== header.missionVersion) return { error: `The flight was scored against version ${header.missionVersion} of "${mission.title}"; this page has version ${mission.version}.`, header };
  const p = mission.place, s = p.spawn;
  const logText = [
    `simlog ${LOG_FORMAT}`, `core ${header.core} ${header.build}`, `hz ${header.hz}`, "vehicle c172", `terrain ${header.terrain}`,
    s?.kind === "airborne" ? `spawn airborne ${p.lat} ${p.lon} ${p.heading} ${s.height} ${s.speed}` : `spawn parked ${p.lat} ${p.lon} ${p.heading}`,
    ...mission.scenario.split("\n").map((l) => l.trim()).filter(Boolean).map((l) => `scenario ${l}`),
    ...rows.map((r) => `row ${r.tick} ${r.controls.join(" ")}`), `end ${header.end.tick} ${header.end.fingerprint}`,
  ].join("\n") + "\n";
  return { header, mission, logText };
}

/**
 * Verify a decoded link on `core` (the build the header names, terrain set). Resolves to { status, why, header,
 * result, digest, replay } where status is "verified", "mismatch" (the flight replays but scores differently),
 * "diverged" (the flight does not end on its fingerprint here: another build, or an altered log), or "scorer" (it was
 * scored by another version of the scorer, which this page does not have).
 */
export async function verifyLink(core, decoded, options = {}) {
  const { header, mission, logText } = decoded;
  if (header.scorer !== SCORER_VERSION) return { status: "scorer", why: `Scored by scorer version ${header.scorer}; this page has version ${SCORER_VERSION}.`, header };
  const replay = await replayAndScore(core, logText, mission, options);
  const base = { header, replay, result: replay.result, digest: replay.digest, build: core.build };
  if (replay.verdict !== "match") return { ...base, status: "diverged", why: `The replay on core ${core.build} does not end on the flight's fingerprint ${header.end.fingerprint} (it ends on ${replay.fingerprint}).` };
  if (replay.digest !== header.claim.digest) return { ...base, status: "mismatch", why: `The score recomputed here (digest ${replay.digest.slice(0, 16)}) is not the score claimed (${header.claim.digest.slice(0, 16)}).` };
  return { ...base, status: "verified", why: `Replayed on core ${core.build} to the flight's fingerprint ${header.end.fingerprint}; the score recomputed here has the claimed digest.` };
}
