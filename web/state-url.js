// Any instant of a flight as a URL fragment: `#s=<base64url>`. The query string stays the readable scene (web/scene.js);
// the fragment is the core's saved state (core/src/fork.rs) and the little the page keeps outside the core. A fragment
// never reaches a server. No DOM, no network, no WebAssembly: the page and the Worker share this module, so the Worker
// can say what a state link carries (its vehicle, tick, core build and terrain) without flying it.
//
// The envelope, little-endian, before base64url:
//   0   "GS"
//   2   u8   envelope version (STATE_VERSION)
//   3   u8   flags: 1 paused, 2 look pinned, 4 a tower eye follows the look, 8 the parking brake is set (since
//            7 December 2026; a link made before has the bit clear, which is the brake off, as the page then started)
//   4   u8   view (index into VIEWS)
//   5   u8   n, the count of instrument values
//   6   u8   m, the count of vehicle values
//   7   u8   0
//   8   f64  UTC milliseconds of the light at tick zero
//   16  f64  look yaw, pitch (radians), chase distance, height (metres)
//   48  f64  x 3, the tower eye (scene NED), when flagged
//       f64  x n, the panel's own state (the compass, the gyros, the VSI: web/instruments.js)
//       f64  x m, the vehicle page's own state (the SR-71's SAS filter memory)
//       u16  W, the saved state's length in 64-bit words; a bitmap of W bits, set where a word is not zero; those words
//       u32  FNV-1a of every byte before it
// A third of a saved state's words are zero (an empty failure schedule, no touchdown yet), so the bitmap is the only
// compression: about 380 bytes off a 950-byte Cessna state, with nothing to load and nothing asynchronous.

export const STATE_VERSION = 1;
/** `fork::VERSION`: the saved-state layout this module reads the head of. */
export const CORE_STATE_FORMAT = 5;
/** Formats whose head this module can read (the head has not changed since 2): an older one is another build's,
 * found in the core archive or adopted by its motion. */
export const CORE_STATE_FORMATS = [2, 3, 4, 5];
export const VIEWS = ["cockpit", "chase", "tower", "eye"];
/** `session::Kind::ALL`, by code. */
export const VEHICLES = ["c172", "sr71"];
/** A whole URL under this many characters is the contract (test/state-url.test.mjs holds it). */
export const URL_LIMIT = 2000;

const MAGIC_WORD = 0x4554415453_4d4953n; // "SIMSTATE", little-endian
const HEAD_WORDS = 11; // magic, format, vehicle, hz, scenario, anchor x 3, build, terrain, tick
const MAX_WORDS = 4096, MAX_VALUES = 32;
const HINT = "The link's starting scene was opened instead.";
const fail = (code, message) => ({ ok: false, error: { code, message, hint: HINT } });

export function fnv32(bytes, end) {
  let h = 0x811c9dc5;
  for (let i = 0; i < end; i++) h = Math.imul(h ^ bytes[i], 0x01000193) >>> 0;
  return h;
}

/** FNV-1a (64-bit) of scenario directives, one per line: `fork::scenario_hash`, as sixteen hex digits. */
export function scenarioHash(text) {
  const lines = String(text ?? "").split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));
  let h = 0xcbf29ce484222325n;
  for (const b of new TextEncoder().encode(lines.map((l) => l + "\n").join(""))) h = ((h ^ BigInt(b)) * 0x100000001b3n) & 0xffffffffffffffffn;
  return h.toString(16).padStart(16, "0");
}

export function toBase64Url(bytes) {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function fromBase64Url(text) {
  if (!/^[A-Za-z0-9_-]+$/.test(text) || text.length % 4 === 1) return null;
  let s;
  try { s = atob(text.replace(/-/g, "+").replace(/_/g, "/")); } catch { return null; }
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

const hex = (word, digits) => word.toString(16).padStart(digits, "0");
const bitsToDegrees = (word) => new Float64Array(new BigUint64Array([word]).buffer)[0] * 180 / Math.PI;

/**
 * The head of a saved state (a Uint8Array from `core.saveState()`): what it must match in the session it is restored
 * into, and its tick. `{ ok: true, header }` or the error. `words` are the raw values, for comparing two heads exactly.
 */
export function readHeader(blob) {
  if (!(blob instanceof Uint8Array) || blob.length % 8 !== 0 || blob.length < HEAD_WORDS * 8) return fail("bad-state", "The flight state in this link is not a saved state: it is too short.");
  const view = new DataView(blob.buffer, blob.byteOffset, blob.byteLength);
  const words = Array.from({ length: HEAD_WORDS }, (_, i) => view.getBigUint64(i * 8, true));
  if (words[0] !== MAGIC_WORD) return fail("bad-state", "The flight state in this link is not a saved state.");
  if (!CORE_STATE_FORMATS.includes(Number(words[1]))) {
    return fail("state-version", `The flight state in this link is saved-state format ${words[1]}; this page reads format ${CORE_STATE_FORMAT}. It was not restored.`);
  }
  const vehicle = VEHICLES[Number(words[2])];
  if (words[2] >= BigInt(VEHICLES.length) || !vehicle) return fail("bad-state", "The flight state in this link names a vehicle this page does not have.");
  if (words[3] === 0n || words[3] > 100000n || words[10] > BigInt(Number.MAX_SAFE_INTEGER)) return fail("bad-state", "The flight state in this link has an impossible tick rate or tick.");
  const [lat, lon, heading] = [words[5], words[6], words[7]].map(bitsToDegrees);
  if (![lat, lon, heading].every(Number.isFinite)) return fail("bad-state", "The flight state in this link has an impossible start point.");
  return {
    ok: true,
    header: {
      format: Number(words[1]), vehicle, hz: Number(words[3]), scenario: hex(words[4], 16), anchor: { lat, lon, heading },
      build: words[8] <= 0xffffffffn ? hex(words[8], 8) : hex(words[8], 16), terrain: hex(words[9], 16), tick: Number(words[10]),
    },
    words,
  };
}

/** What differs between two saved-state heads (`readHeader(...).words`), most telling first, or null when they agree. */
export function headerMismatch(saved, here) {
  const at = { vehicle: [2], build: [8], terrain: [9], hz: [3], scenario: [4], anchor: [5, 6, 7] };
  for (const [name, idx] of Object.entries(at)) if (idx.some((i) => saved[i] !== here[i])) return name;
  return null;
}

/**
 * A saved state and the page's own state as the text after `#s=`.
 * `page`: { paused, parkingBrake, lightMs, view: { mode, yaw, pitch, distance, height, pinned, towerEye }, instruments: number[], vehicle: number[] }.
 */
export function encodeState(blob, page = {}) {
  if (!(blob instanceof Uint8Array) || blob.length % 8 !== 0 || blob.length / 8 > MAX_WORDS) throw new Error("a saved state is whole 64-bit words");
  const view = page.view ?? {}, tower = Array.isArray(view.towerEye) && view.towerEye.length === 3 ? view.towerEye : null;
  const inst = page.instruments ?? [], veh = page.vehicle ?? [];
  if (inst.length > MAX_VALUES || veh.length > MAX_VALUES) throw new Error("too many page values for a state link");
  const mode = Math.max(0, VIEWS.indexOf(view.mode ?? "cockpit"));
  const words = blob.length / 8, src = new DataView(blob.buffer, blob.byteOffset, blob.byteLength);
  const kept = [];
  for (let i = 0; i < words; i++) if (src.getBigUint64(i * 8, true) !== 0n) kept.push(i);
  const floats = [page.lightMs ?? 0, view.yaw ?? 0, view.pitch ?? 0, view.distance ?? 0, view.height ?? 0, ...(tower ?? []), ...inst, ...veh];
  if (!floats.every(Number.isFinite)) throw new Error("page state must be finite numbers");
  const size = 8 + floats.length * 8 + 2 + Math.ceil(words / 8) + kept.length * 8 + 4;
  const out = new Uint8Array(size), dv = new DataView(out.buffer);
  out.set([0x47, 0x53, STATE_VERSION, (page.paused ? 1 : 0) | (view.pinned ? 2 : 0) | (tower ? 4 : 0) | (page.parkingBrake ? 8 : 0), mode, inst.length, veh.length, 0]);
  let at = 8;
  for (const f of floats) { dv.setFloat64(at, f, true); at += 8; }
  dv.setUint16(at, words, true); at += 2;
  for (const i of kept) out[at + (i >> 3)] |= 1 << (i & 7);
  at += Math.ceil(words / 8);
  for (const i of kept) { dv.setBigUint64(at, src.getBigUint64(i * 8, true), true); at += 8; }
  dv.setUint32(at, fnv32(out, at), true);
  return toBase64Url(out);
}

/**
 * The text after `#s=` back into `{ ok: true, state: { version, blob, header, words, page } }`, or
 * `{ ok: false, error: { code, message, hint } }`. Nothing is guessed: a cut or altered fragment is an error.
 */
export function decodeState(text) {
  const raw = String(text ?? "");
  const damaged = (why) => fail("bad-state", `The flight state in this link is damaged or cut short (${why}; ${raw.length} characters arrived). It was not restored.`);
  const bytes = fromBase64Url(raw);
  // One text for one state: spare bits in the last character must be zero, as the encoder leaves them.
  if (!bytes || toBase64Url(bytes) !== raw) return damaged("it is not base64url");
  if (bytes.length < 8 + 5 * 8 + 2 + 4) return damaged("it is too short");
  if (bytes[0] !== 0x47 || bytes[1] !== 0x53) return fail("bad-state", "The fragment of this link is not a gradsim flight state. It was not restored.");
  if (bytes[2] !== STATE_VERSION) {
    return fail("state-version", `The flight state in this link is envelope version ${bytes[2]}; this page reads version ${STATE_VERSION}. It was not restored.`);
  }
  const dv = new DataView(bytes.buffer), end = bytes.length - 4;
  if (dv.getUint32(end, true) !== fnv32(bytes, end)) return damaged("its checksum does not match");
  const flags = bytes[3], mode = VIEWS[bytes[4]], n = bytes[5], m = bytes[6];
  if (flags > 15 || !mode || n > MAX_VALUES || m > MAX_VALUES || bytes[7] !== 0) return damaged("its head is out of range");
  const count = 5 + (flags & 4 ? 3 : 0) + n + m;
  let at = 8;
  if (at + count * 8 + 2 > end) return damaged("the page state runs past the end");
  const floats = [];
  for (let i = 0; i < count; i++) { floats.push(dv.getFloat64(at, true)); at += 8; }
  if (!floats.every(Number.isFinite)) return damaged("the page state is not finite");
  const words = dv.getUint16(at, true); at += 2;
  const map = at, mapBytes = Math.ceil(words / 8);
  if (words > MAX_WORDS || map + mapBytes > end) return damaged("the saved state runs past the end");
  at += mapBytes;
  const blob = new Uint8Array(words * 8), out = new DataView(blob.buffer);
  for (let i = 0; i < words; i++) {
    if (!(bytes[map + (i >> 3)] & (1 << (i & 7)))) continue;
    if (at + 8 > end) return damaged("the saved state runs past the end");
    const w = dv.getBigUint64(at, true); at += 8;
    if (w === 0n) return damaged("the saved state is not in its shortest form");
    out.setBigUint64(i * 8, w, true);
  }
  for (let i = words; i < mapBytes * 8; i++) if (bytes[map + (i >> 3)] & (1 << (i & 7))) return damaged("the saved state is not in its shortest form");
  if (at !== end) return damaged("bytes are left over");
  const head = readHeader(blob);
  if (!head.ok) return head;
  const [lightMs, yaw, pitch, distance, height] = floats;
  const tower = flags & 4 ? floats.slice(5, 8) : null, rest = floats.slice(flags & 4 ? 8 : 5);
  if (Math.abs(lightMs) > 8.64e15) return damaged("its time is not a date");
  return {
    ok: true,
    state: {
      version: bytes[2], blob, header: head.header, words: head.words,
      page: { paused: (flags & 1) === 1, parkingBrake: (flags & 8) === 8, lightMs, view: { mode, yaw, pitch, distance, height, pinned: (flags & 2) === 2, towerEye: tower }, instruments: rest.slice(0, n), vehicle: rest.slice(n) },
    },
  };
}

/** The state text in a URL fragment (`#s=...`), or null when the fragment carries none. */
export function stateText(hash) {
  const h = String(hash ?? "").replace(/^#/, "");
  if (!h) return null;
  for (const part of h.split("&")) if (part.startsWith("s=")) return part.slice(2);
  return null;
}

/** What a scene carries about its state, as plain values (JSON-safe): the head, the instant, and the text itself. */
export function summary(text, state) {
  const { header, page } = state;
  return {
    ok: true, text, version: state.version, format: header.format, vehicle: header.vehicle, tick: header.tick, hz: header.hz,
    seconds: header.tick / header.hz, build: header.build, terrain: header.terrain, scenario: header.scenario, anchor: header.anchor,
    paused: page.paused, view: page.view.mode, light: new Date(page.lightMs).toISOString(),
  };
}

/** The panel's own state (web/instruments.js `readPanel`), by part and field, in the order a state link carries it. */
export const PANEL_SHAPE = [["vsi", ["h", "hc"]], ["compass", ["heading"]], ["gyro", ["rate", "spin"]], ["dg", ["offset"]], ["ai", ["pitch", "bank", "errP", "errB"]]];

/** The panel's state as the numbers a state link carries, or [] when any part of it is missing (the dials then start from rest). */
export function packPanel(state) {
  const out = [];
  for (const [part, keys] of PANEL_SHAPE) for (const k of keys) out.push(state?.[part]?.[k]);
  return out.every(Number.isFinite) ? out : [];
}

/** The panel's state at `tick` from a state link's numbers, or null (start from rest) when they are not this shape. */
export function unpackPanel(values, tick) {
  if (!Array.isArray(values) || values.length !== PANEL_SHAPE.reduce((n, [, keys]) => n + keys.length, 0)) return null;
  let i = 0;
  return Object.fromEntries(PANEL_SHAPE.map(([part, keys]) => [part, { tick, ...Object.fromEntries(keys.map((k) => [k, values[i++]])) }]));
}

/** The controls held when a state was saved: its last `count` words, as the wire's integers. */
export function heldControls(blob, count) {
  const view = new DataView(blob.buffer, blob.byteOffset, blob.byteLength);
  return Array.from({ length: count }, (_, i) => Number(view.getBigInt64(blob.length - (count - i) * 8, true)));
}

/** The refusal for a state whose head differs from this page's session in `what` (`headerMismatch`). */
export function mismatchError(what, saved, here) {
  if (what === "build") {
    return fail("state-from-another-core", `The flight state in this link was saved by core build ${saved.build}. This page flies build ${here.build}, and a state continues bit for bit only on the build that saved it. It was not restored.`);
  }
  if (what === "terrain") {
    return fail("state-from-another-terrain", `The flight state in this link was flown over terrain ${saved.terrain}. This page has terrain ${here.terrain}. It was not restored.`);
  }
  if (what === "vehicle") return fail("state-vehicle", `The flight state in this link is a ${saved.vehicle}'s, and this page flies a ${here.vehicle}. It was not restored.`);
  const named = what === "anchor" ? "start (place, runway or position)" : what === "scenario" ? "scenario" : "tick rate";
  return fail("state-context", `The flight state in this link was flown from another ${named} than the link's query names. It was not restored.`);
}

// ---- How the flight got here: the action log since the spawn, when it fits (`&l=` after `#s=`) ----------------------
// The flight log's rows (sim-host.js Recorder: a row per change of the held controls), as deltas: a varint of ticks
// since the previous row, a bitmask of the controls that changed, and a zigzag varint for each change. With it a
// restored flight can still be replayed from its spawn and its log saved; without it (too long for a link) it cannot.
//   "GL", version 1, control count, rows..., u32 FNV-1a.

/** The log text in a fragment (`...&l=...`), or null. */
export function logText(hash) {
  for (const part of String(hash ?? "").replace(/^#/, "").split("&")) if (part.startsWith("l=")) return part.slice(2);
  return null;
}

/** `rows`: [{ tick, controls: [integers] }] in tick order, the first at the spawn. Returns the text. */
export const encodeLog = (rows) => toBase64Url(encodeRows(rows));
/** The same as bytes: about five to a row, where the rows themselves take a page a hundred and fifty (sim-host.js Recorder). */
export function encodeRows(rows) {
  const n = rows[0]?.controls.length ?? 0, maskBytes = Math.ceil(n / 8), out = [0x47, 0x4c, 1, n];
  const varint = (v) => { while (v >= 0x80) { out.push((v % 0x80) | 0x80); v = Math.floor(v / 0x80); } out.push(v); };
  let tick = 0, held = new Array(n).fill(0);
  for (const r of rows) {
    if (r.controls.length !== n || r.tick < tick) throw new Error("log rows are not in order, or change their width");
    varint(r.tick - tick); tick = r.tick;
    const mask = new Array(maskBytes).fill(0), deltas = [];
    r.controls.forEach((v, i) => { if (v !== held[i]) { mask[i >> 3] |= 1 << (i & 7); deltas.push(v - held[i]); } });
    out.push(...mask);
    for (const d of deltas) varint(d < 0 ? -2 * d - 1 : 2 * d);
    held = r.controls;
  }
  const b = new Uint8Array(out.length + 4);
  b.set(out);
  new DataView(b.buffer).setUint32(out.length, fnv32(b, out.length), true);
  return b;
}

/** The reverse: the rows, or null when the text is not a log (cut, altered, another version). */
export function decodeLog(text) {
  const raw = String(text ?? ""), b = fromBase64Url(raw);
  return b && toBase64Url(b) === raw ? decodeRows(b) : null;
}
export function decodeRows(b) {
  if (b.length < 8 || b[0] !== 0x47 || b[1] !== 0x4c || b[2] !== 1) return null;
  const end = b.length - 4;
  if (new DataView(b.buffer, b.byteOffset, b.byteLength).getUint32(end, true) !== fnv32(b, end)) return null;
  const n = b[3], maskBytes = Math.ceil(n / 8), rows = [];
  let at = 4, tick = 0, held = new Array(n).fill(0), bad = false;
  const varint = () => { let v = 0, m = 1; for (;;) { if (at >= end) { bad = true; return 0; } const x = b[at++]; v += (x & 0x7f) * m; if (x < 0x80) return v; m *= 0x80; } };
  while (at < end && !bad) {
    tick += varint();
    if (at + maskBytes > end) return null;
    const mask = b.subarray(at, at + maskBytes); at += maskBytes;
    const controls = held.slice();
    for (let i = 0; i < n; i++) if (mask[i >> 3] & (1 << (i & 7))) { const z = varint(); controls[i] += z % 2 ? -(z + 1) / 2 : z / 2; }
    rows.push({ tick, controls }); held = controls;
  }
  return bad ? null : rows;
}
