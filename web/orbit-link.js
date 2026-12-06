// An instant of an orbit as a URL fragment (#o=...). The orbit sandbox is fully determined by its spawn (in the query:
// alt, spd, fpa, prop) and the burns since, so the link carries the burn log, not the state: the page spawns, plays
// the log, and must arrive on the fingerprint the link names. Then it is the same orbit, bit for bit.
//
//   "GO", version 1, flags (1 paused), 0
//   u32 core build, u32 segment count, u32 tick (seconds since the spawn)
//   f64 propellant left (kg), f64 held thrust (N), u8 held axis, 3 x 0
//   segments: u32 ticks, f64 thrust, u8 axis  (run-length: one per change of burn)
//   u64 fingerprint, u32 FNV-1a of everything before it
//
// base64url. A coast of any length is one segment, so a link is short however long the orbit ran.
// Pure: the page, the Worker's MCP and the tests use it.
import { fnv32, toBase64Url, fromBase64Url } from "./state-url.js";

export const ORBIT_LINK_VERSION = 1;
const MAX_SEGMENTS = 96; // 13 bytes each: 96 segments is a 1,750-character fragment, under the 2,000 of a whole URL
const HINT = "The link's starting orbit was opened instead.";
const fail = (code, message) => ({ ok: false, error: { code, message, hint: HINT } });

/** The orbit text in a fragment (`#o=...`), or null. */
export function orbitText(hash) {
  for (const part of String(hash ?? "").replace(/^#/, "").split("&")) if (part.startsWith("o=")) return part.slice(2);
  return null;
}

/**
 * `o`: { build (8 hex), tick, propellant, fingerprint (16 hex), paused, held: { thrust, axis }, log: [{ ticks, thrust, axis }] }.
 * Returns the text, or null when the log has more burn changes than a link holds.
 */
export function encodeOrbit(o) {
  const log = o.log ?? [];
  if (log.length > MAX_SEGMENTS) return null;
  const total = log.reduce((a, s) => a + s.ticks, 0);
  if (total !== o.tick) throw new Error(`the log is ${total} s and the orbit is at ${o.tick} s`);
  const b = new Uint8Array(36 + log.length * 13 + 12), v = new DataView(b.buffer);
  b[0] = 0x47; b[1] = 0x4f; b[2] = ORBIT_LINK_VERSION; b[3] = o.paused ? 1 : 0;
  v.setUint32(4, parseInt(o.build, 16), true); v.setUint32(8, log.length, true); v.setUint32(12, o.tick, true);
  v.setFloat64(16, o.propellant, true); v.setFloat64(24, o.held?.thrust ?? 0, true); b[32] = o.held?.axis ?? 0;
  let at = 36;
  for (const s of log) {
    if (!Number.isInteger(s.ticks) || s.ticks <= 0 || !Number.isFinite(s.thrust) || !Number.isInteger(s.axis) || s.axis < 0 || s.axis > 255) throw new Error("a burn segment is not ticks, thrust, axis");
    v.setUint32(at, s.ticks, true); v.setFloat64(at + 4, s.thrust, true); b[at + 12] = s.axis; at += 13;
  }
  v.setBigUint64(at, BigInt("0x" + o.fingerprint), true);
  v.setUint32(at + 8, fnv32(b, at + 8), true);
  return toBase64Url(b);
}

/** The reverse: { ok: true, orbit } or { ok: false, error }. */
export function decodeOrbit(text) {
  const raw = String(text ?? "");
  const damaged = (why) => fail("bad-orbit-state", `The orbit in this link is damaged or cut short (${why}). It was not restored.`);
  const b = fromBase64Url(raw);
  if (!b || toBase64Url(b) !== raw) return damaged("it is not base64url");
  if (b.length < 48) return damaged(`it is too short; ${raw.length} characters arrived`);
  if (b[0] !== 0x47 || b[1] !== 0x4f) return damaged("it does not start as an orbit link does");
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (v.getUint32(b.length - 4, true) !== fnv32(b, b.length - 4)) return damaged("its checksum does not match");
  if (b[2] !== ORBIT_LINK_VERSION) return fail("orbit-state-version", `The orbit in this link is version ${b[2]} of the format. This page reads version ${ORBIT_LINK_VERSION}. It was not restored.`);
  const n = v.getUint32(8, true);
  if (n > MAX_SEGMENTS || b.length !== 36 + n * 13 + 12) return damaged("its length does not match its burn count");
  const log = [];
  for (let i = 0, at = 36; i < n; i++, at += 13) log.push({ ticks: v.getUint32(at, true), thrust: v.getFloat64(at + 4, true), axis: b[at + 12] });
  const tick = v.getUint32(12, true);
  if (log.some((s) => s.ticks === 0 || !Number.isFinite(s.thrust)) || log.reduce((a, s) => a + s.ticks, 0) !== tick) return damaged("its burn log does not add up to its time");
  const held = { thrust: v.getFloat64(24, true), axis: b[32] }, propellant = v.getFloat64(16, true);
  if (!Number.isFinite(held.thrust) || !Number.isFinite(propellant)) return damaged("a number in it is not a number");
  return { ok: true, orbit: {
    build: v.getUint32(4, true).toString(16).padStart(8, "0"), tick, propellant, held, paused: (b[3] & 1) === 1, log,
    fingerprint: v.getBigUint64(36 + n * 13, true).toString(16).padStart(16, "0"),
  } };
}

/** What a scene carries about its orbit link, JSON-safe (scene.js, the MCP's describe_url). */
export function orbitSummary(text, o) {
  return { ok: true, text, build: o.build, tick: o.tick, propellant: o.propellant, burns: o.log.filter((s) => s.thrust !== 0).length, segments: o.log.length, fingerprint: o.fingerprint, paused: o.paused };
}

/**
 * Spawn and play the log on `orbit` (orbit-host.js loadOrbit): the state it arrives at, and whether that is the
 * state the link names. `spawn`: { alt, speed, fpa, prop }.
 */
export function playOrbit(orbit, spawn, o) {
  let state = orbit.spawn(spawn.alt, spawn.speed, spawn.fpa, spawn.prop);
  const trail = [state.pos.slice()];
  for (const s of o.log) {
    // In pieces, so a long coast leaves a trail to draw; the pieces are the same steps.
    for (let left = s.ticks; left > 0;) { const n = Math.min(left, 60); state = orbit.step(n, s.thrust, s.axis); left -= n; trail.push(state.pos.slice()); }
  }
  return { state, trail, exact: state.fingerprint === o.fingerprint && state.tick === o.tick };
}
