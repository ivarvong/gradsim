// Userspace. Runs programs aboard an aircraft, or on the ground: autopilots, instruments, controllers. What a program is,
// what it may do and what stops it is docs/programs.md; the names are names.js. No DOM: the page (page.js), the runner
// (programs/run.mjs) and the tests drive the same host.
//
// One rule holds it together: a program reaches the simulator through its imports and nothing else, and the built-in
// autopilots (programs/autopilot.rs, programs/sr71.rs) are programs like any other. There is no other door.
//
// Time. A program is called between ticks, on the page's thread, with the state at tick T; what it commands flies from
// tick T. What it says or publishes at T, others see from T + 1, so the order programs were loaded in changes nothing.
// Nothing here reads a clock but the cost meter: the same flight with the same programs gives the same commands.
//
// Failure. A call that runs out of fuel, traps or asks for too much changes nothing: its commands are dropped, the
// program is stopped, and the pilot has the controls on the same tick.
import { meter, FUEL, MEMORY, START_FUEL } from "./meter.js";
import { FIELDS, WORLD, CONTROLS, TABLES, FUNCTIONS, NAMED } from "./names.js";

/**
 * What a program may use. Fuel is about one unit an instruction (meter.js): a program earns `perTick` for every tick it
 * lets pass and saves what it doesn't spend, up to `most`, so a search now and then is fine and eight programs together
 * spend at most 48 million a second. Text in bytes; `wait`: the least and most ticks between calls.
 */
export const LIMITS = { programs: 8, perTick: 50_000, most: 1_000_000, wait: [1, 1200], ops: 4000, text: 240, saysACall: 4, saysAMinute: 60, knobs: 24, published: 64 };

/**
 * How the pilot takes a control back, and what they find. The stick, pedals and brakes spring back: moved out this far, they
 * are taken, and they are where the pilot's hands are. The trim is taken by turning it this much, and is where they
 * left it. Every other control is a lever or a switch: the program really moves it, so it is taken by moving it from
 * there, and it stays where the program left it.
 */
const SPRUNG = ["pitch", "roll", "yaw", "brake_left", "brake_right", "brake"], TAKE = 0.25, TRIMMED = 0.1;
const isLever = (name) => name !== "trim" && !SPRUNG.includes(name);

class Asked extends Error {}
const asked = (why) => { throw new Asked(why); };
const decoder = new TextDecoder(), encoder = new TextEncoder();
const clean = (text) => text.replace(/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]+/g, " ").trim();
const same = (a, b) => a.length === b.length && a.every((v, k) => v === b[k]);
const signature = ({ params, results }) => `(${params.join(", ")}) -> ${results.length ? results.join(", ") : "nothing"}`;

/** Names like `name`, for a message about one that does not exist. */
function near(name, names) {
  const words = name.toLowerCase().split(/[_.\s]+/).filter((w) => w.length > 2);
  const score = (n) => words.reduce((s, w) => s + (n.includes(w) ? w.length : n.split("_").some((x) => x.length > 2 && w.startsWith(x)) ? 2 : 0), 0);
  return names.map((n) => [score(n), n]).filter(([s]) => s > 0).sort((a, b) => b[0] - a[0] || a[1].length - b[1].length).slice(0, 4).map(([, n]) => n);
}
const missing = (module, name, names) => {
  const like = near(name, names);
  return `it asks for ${module}.${name}, which does not exist${like.length ? `; there is ${like.map((n) => `${module}.${n}`).join(", ")}` : ""}`;
};

/**
 * Read a program for an aircraft (`vehicle`, null for one on the ground): everything it may ever do is in the answer
 * before any of it runs. `{ ok: true, program }` or `{ ok: false, error }`, in words.
 */
export async function readProgram(bytes, { schema, vehicle, name = "program" }) {
  const refuse = (error) => ({ ok: false, error: `${name} was not loaded: ${error}.` });
  const read = meter(bytes);
  if (!read.ok) return refuse(read.error);
  const step = read.exports.step;
  if (!step) return refuse("it exports no function called step");
  if (!same(step.params, []) || !same(step.results, ["i32"])) return refuse(`its step is ${signature(step)}; it takes nothing and returns an i32, the ticks to wait until the next call`);
  const controls = vehicle ? CONTROLS[vehicle] : {}, panel = vehicle === "c172" ? schema.panel ?? [] : [];
  const uses = { read: [], pilot: [], fly: [], panel: [], bus: [], publish: [], knob: [], tables: [], functions: [] };
  const f64 = ["f64"], bad = [];
  for (const im of read.imports) {
    const { module: m, name: n } = im, wrong = (want) => { if (!same(im.params, want.params) || !same(im.results, want.results)) bad.push(`${m}.${n} is ${signature(want)}, and it declares ${signature(im)}`); };
    const one = (names, want) => { if (!names.includes(n)) bad.push(vehicle || m === "read" ? missing(m, n, names) : `it asks for ${m}.${n}, and a program on the ground has no aircraft`); else { wrong(want); uses[m].push(n); } };
    if (m === "read") one([...Object.keys(WORLD).filter((w) => vehicle || w !== "engaged"), ...(vehicle ? schema.fields : ["tick"])], { params: [], results: f64 });
    else if (m === "pilot") one(Object.keys(controls), { params: [], results: f64 });
    else if (m === "fly") one(Object.keys(controls), { params: f64, results: [] });
    else if (m === "panel") one(panel.map((p) => p.name), { params: f64, results: [] });
    else if (m in NAMED) { if (!/^[\w.-]{1,40}$/.test(n)) bad.push(`"${n}" is not a name for ${m}: letters, digits, . _ and -`); wrong(NAMED[m]); uses[m].push(n); }
    else if (FUNCTIONS[m]?.[n]) { wrong(FUNCTIONS[m][n]); uses.functions.push(`${m}.${n}`); }
    else if (TABLES[m]) {
      const column = TABLES[m][n];
      if (n !== "count" && !column) { bad.push(missing(m, n, ["count", ...Object.keys(TABLES[m]), ...Object.keys(FUNCTIONS[m] ?? {})])); continue; }
      wrong(n === "count" ? { params: [], results: ["i32"] } : column[0] === "text" ? { params: ["i32", "i32", "i32"], results: ["i32"] } : { params: ["i32"], results: f64 });
      uses.tables.push(`${m}.${n}`);
    } else if (FUNCTIONS[m]) bad.push(missing(m, n, Object.keys(FUNCTIONS[m])));
    else bad.push(`it imports from "${m}" (${m}.${n}), and a program can import only from ${[...Object.keys(uses).slice(0, 4), ...Object.keys(NAMED), "traffic", "runway", "radio", "draw", "sim"].join(", ")}`);
  }
  if (bad.length) return refuse(bad.slice(0, 5).join(". Also, "));
  const text = uses.functions.some((x) => /say|hear|note|text/.test(x)) || uses.tables.some((x) => /name|callsign/.test(x));
  if (text && read.memory === null) return refuse("it passes text and exports no memory");
  if (uses.knob.length > LIMITS.knobs) return refuse(`it has ${uses.knob.length} knobs; a program may have ${LIMITS.knobs}`);
  if (uses.publish.length > LIMITS.published) return refuse(`it publishes ${uses.publish.length} values; a program may publish ${LIMITS.published}`);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return { ok: true, program: { name, vehicle, id: [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 16), size: bytes.byteLength, uses, memory: read.memory, state: read.state, remembers: read.remembers,
    /** The controls it moves once engaged (the panel's items too), and whether it draws. */
    holds: [...new Set(uses.fly)], sets: [...new Set(uses.panel)], draws: uses.functions.includes("draw.frame"), module: await WebAssembly.compile(read.bytes) } };
}

/**
 * What everybody shares: the aircraft there are, the runways, the wind, the date, and the frequency. `runways`: rows as
 * TABLES.runway names them. `wind()`: { from (rad true), speed (m/s) }. `utc(tick)`: seconds since 1970.
 */
export function createAirspace({ runways = [], wind = () => ({ from: 0, speed: 0 }), utc = () => 0, hz = 120 } = {}) {
  const said = [];
  let dropped = 0;
  return {
    runways, wind, utc, hz, tick: 0, aircraft: [],
    /** An aircraft in the air or on the ground here. `values()`: the core's live snapshot (sim-host.js); an aircraft that leaves moves the rows after it up. */
    join(callsign, core) { const a = { callsign, core }; this.aircraft.push(a); return a; },
    leave(a) { const k = this.aircraft.indexOf(a); if (k >= 0) this.aircraft.splice(k, 1); },
    /** Say something on the frequency, as `from` (a program, or any other object with a name), at this tick. */
    say(from, text) {
      const line = clean(String(text)).slice(0, LIMITS.text);
      if (!line) return;
      said.push({ tick: this.tick, from, name: from.name, text: line });
      if (said.length > 400) dropped += said.splice(0, 200).length;
    },
    /** The next message after `cursor` that `who` can hear, as [message, cursor after it], or [null, cursor]. */
    hear(who, cursor) {
      for (let k = Math.max(cursor, dropped); k < dropped + said.length; k++) {
        const m = said[k - dropped];
        if (m.tick >= this.tick) return [null, k];
        if (m.from !== who) return [m, k + 1];
      }
      return [null, dropped + said.length];
    },
    /** How many messages there have been: where a listener that starts now begins. */
    get end() { return dropped + said.length; },
    transcript: () => said.map(({ tick, name, text }) => ({ tick, name, text })),
    clear() { dropped += said.splice(0).length; },
  };
}

/**
 * The programs aboard `aircraft` (as createAirspace's `join` gave it), or on the ground (null). `vehicle`: "c172" or "sr71".
 * `set(name, value)` moves a panel item (sim-host.js set, recorded). `event({ kind, program, text })` hears what happens:
 * "note", "engaged", "released", "stopped". Errors are values: load and engage answer { ok } or { ok: false, error }.
 */
export function createPrograms({ airspace, aircraft = null, schema, vehicle = null, set = () => {}, event = () => {}, clock = () => performance.now() }) {
  const programs = [], order = vehicle ? Object.keys(CONTROLS[vehicle]) : [], controls = vehicle ? CONTROLS[vehicle] : {};
  const items = Object.fromEntries((schema.panel ?? []).map((p) => [p.name, p]));
  let now = null, wire = [], ms = 0;

  // ---- What one program's imports do -----------------------------------------------------------------------------
  const number = (v, what) => (Number.isFinite(v) ? v : asked(`it gave ${what} ${v}`));
  function text(p, at, length, what) {
    at >>>= 0; length >>>= 0;
    if (length > LIMITS.text) asked(`it gave ${what} a text of ${length} bytes; the most is ${LIMITS.text}`);
    const memory = p.memory.buffer;
    if (at + length > memory.byteLength) asked(`it gave ${what} a text outside its memory`);
    return clean(decoder.decode(new Uint8Array(memory, at, length)));
  }
  function write(p, value, at, room, what) {
    at >>>= 0; room >>>= 0;
    if (at + room > p.memory.buffer.byteLength) asked(`it gave ${what} room outside its memory`);
    return encoder.encodeInto(value, new Uint8Array(p.memory.buffer, at, room)).written;
  }
  const draws = (p, ...op) => {
    const d = p.draft ?? asked("it drew before draw.frame");
    if (++d.count > LIMITS.ops) asked(`it drew more than ${LIMITS.ops} things in one picture`);
    for (const v of op) if (typeof v === "number" && !Number.isFinite(v)) asked(`it gave draw.${op[0]} ${v}`);
    d.ops.push(op);
  };
  function bind(p) {
    const { uses } = p.program, bare = () => Object.create(null), out = bare(), put = (m, n, fn) => { (out[m] ??= bare())[n] = fn; };   // no names but the program's: it may call one __proto__
    const world = { time: () => airspace.tick / airspace.hz, utc: () => airspace.utc(airspace.tick), engaged: () => (p.engaged ? 1 : 0), wind_from: () => airspace.wind().from, wind_speed: () => airspace.wind().speed, tick: () => airspace.tick };
    for (const n of uses.read) { const k = aircraft ? schema.fields.indexOf(n) : -1; put("read", n, k >= 0 ? () => now[k] : world[n]); }
    for (const n of uses.pilot) { const k = order.indexOf(n), { scale } = controls[n]; put("pilot", n, () => wire[k] / scale); }
    for (const n of uses.fly) { const k = order.indexOf(n), { lo, hi, scale } = controls[n]; put("fly", n, (v) => { p.staged.held[k] = Math.round(Math.min(hi, Math.max(lo, number(v, `fly.${n}`))) * scale); }); }
    for (const n of uses.panel) { const { min, max } = items[n]; put("panel", n, (v) => { p.staged.sets.set(n, Math.round(Math.min(max, Math.max(min, number(v, `panel.${n}`))))); }); }
    for (const n of uses.bus) put("bus", n, () => bus(n));
    for (const n of uses.publish) put("publish", n, (v) => { p.staged.published.set(n, v); });
    for (const n of uses.knob) put("knob", n, (value, least, most, by) => {
      const k = p.knobs.get(n) ?? { clicks: 0 };
      if (k.saved !== undefined) { value = k.saved; delete k.saved; }
      number(value, `knob.${n}`);
      if (!(least <= most) || !(by > 0)) asked(`it gave knob.${n} the range ${least} to ${most} by ${by}`);
      const next = k.clicks ? Math.min(most, Math.max(least, value + k.clicks * by)) : value;
      p.knobs.set(n, { value: next, least, most, by, clicks: 0 });
      return next;
    });
    for (const t of uses.tables) {
      const [m, n] = t.split("."), rows = () => (m === "traffic" ? airspace.aircraft : airspace.runways);
      if (n === "count") put(m, n, () => rows().length);
      else if (TABLES[m][n][0] === "text") put(m, n, (row, at, room) => { const r = rows()[row]; return r ? write(p, r[n], at, room, t) : 0; });
      else if (m === "runway") put(m, n, (row) => airspace.runways[row]?.[n] ?? NaN);
      else { const k = schema.fields.indexOf(n); put(m, n, (row) => airspace.aircraft[row]?.core.values()[k] ?? NaN); }
    }
    const fixed = {
      "traffic.own": () => (aircraft ? airspace.aircraft.indexOf(aircraft) : -1),
      "radio.say": (at, length) => { if (p.staged.says.length >= LIMITS.saysACall) asked(`it said more than ${LIMITS.saysACall} things in one call`); p.staged.says.push(text(p, at, length, "radio.say")); },
      "radio.hear": (at, room) => { const [m, next] = airspace.hear(p, p.staged.heard); p.staged.heard = next; return m ? write(p, m.text, at, room, "radio.hear") : 0; },
      "sim.note": (at, length) => { p.staged.note = text(p, at, length, "sim.note"); },
      "sim.release": () => { p.staged.release = true; },
      "draw.frame": (w, h) => { if (!(w > 0 && h > 0 && w <= 1e6 && h <= 1e6)) asked(`it gave draw.frame ${w} by ${h}`); p.draft = { width: w, height: h, ops: [], count: 0 }; },
      "draw.color": (c) => draws(p, "color", (c >>> 0) & 0xffffff),
      "draw.text": (at, length, x, y, size, align) => draws(p, "text", text(p, at, length, "draw.text"), x, y, size, Math.sign(align)),
      "draw.number": (v, decimals, digits, x, y, size, align) => draws(p, "text", figures(v, decimals, digits), x, y, size, Math.sign(align)),
    };
    for (const fn of uses.functions) { const [m, n] = fn.split("."); put(m, n, fixed[fn] ?? ((...a) => draws(p, n, ...a))); }
    return out;
  }
  /** A bus value: from the engaged program that publishes it, or the one loaded last; NaN when nobody does. */
  function bus(name) {
    let found = NaN;
    for (const p of programs) if (p.running && p.published.has(name)) { found = p.published.get(name); if (p.engaged) return found; }
    return found;
  }

  const levers = new Map();

  // ---- A program's life ------------------------------------------------------------------------------------------
  const stage = (p) => { p.staged = { held: p.held.slice(), sets: new Map(), published: new Map(p.published), says: [], heard: p.heard, note: null, release: false }; p.draft = null; };
  /** Made afresh: its memory, its knobs and what it had said are gone. Answers why not, or null. */
  function start(p) {
    Object.assign(p, { running: false, engaged: false, why: null, held: [], published: new Map(), picture: null, note: "", due: 0, called: airspace.tick, saved: LIMITS.most, spent: 0, heard: airspace.end, says: [], base: null, used: 0, peak: 0, calls: 0, ms: 0 });
    p.knobs = new Map([...(p.knobs ?? [])].map(([n, k]) => [n, { ...k, clicks: 0 }]).filter(([, k]) => k.saved !== undefined));
    stage(p);
    try {
      const instance = new WebAssembly.Instance(p.program.module, bind(p));
      p.exports = instance.exports; p.fuel = instance.exports[FUEL]; p.memory = p.program.memory === null ? null : instance.exports[p.program.memory];
      p.running = true;
      return null;
    } catch (err) { p.why = failure(p, err, START_FUEL); return p.why; }
  }
  function failure(p, err, given) {
    if (err instanceof Asked) return `${err.message}`;
    if (p.fuel?.value < 0) return `it ran too long and used up the ${given.toLocaleString("en-US")} units of work it had`;
    if (err instanceof RangeError || err.name === "InternalError") return "it ran out of stack: a function calls itself without end";
    if (err instanceof WebAssembly.RuntimeError) return `it crashed: ${/unreachable/.test(err.message) ? "it gave up (a panic or an unreachable)" : err.message}`;
    return `it could not start: ${err.message}`;
  }
  function stop(p, why) { p.running = false; p.why = why; p.picture = null; p.published.clear(); const held = letGo(p); event({ kind: "stopped", program: p, text: `${p.name} stopped: ${why}.${held ? " You have the controls." : ""}` }); }
  /** Disengaged, holding nothing. Whether it had been engaged. */
  function letGo(p) { const was = p.engaged; p.engaged = false; p.held = []; p.base = null; return was; }
  function release(p, why) { if (letGo(p)) event({ kind: "released", program: p, text: why }); }

  function call(p) {
    const given = p.saved = Math.min(LIMITS.most, p.saved + LIMITS.perTick * Math.max(1, airspace.tick - p.called));
    p.called = airspace.tick; p.fuel.value = given; p.calls++;
    stage(p);
    const t0 = clock();
    let wait;
    try { wait = p.exports.step(); }
    catch (err) { p.ms = clock() - t0; return stop(p, failure(p, err, given)); }
    p.ms = clock() - t0; p.saved = p.fuel.value; p.used = given - p.saved; p.spent += p.used; p.peak = Math.max(p.peak, p.used);
    if (wait < LIMITS.wait[0]) return stop(p, `its step returned ${wait}; it returns the ticks to wait until the next call, at least 1`);
    p.due = airspace.tick + Math.min(wait, LIMITS.wait[1]);
    const s = p.staged;
    p.heard = s.heard;
    p.saysAt = (p.saysAt ?? []).filter((t) => t > airspace.tick - 60 * airspace.hz && t <= airspace.tick);
    if (p.saysAt.length + s.says.length > LIMITS.saysAMinute) return stop(p, `it said more than ${LIMITS.saysAMinute} things in a minute`);
    for (const line of s.says) { p.saysAt.push(airspace.tick); airspace.say(p, line); }
    p.next = s.published;
    if (p.draft) { p.picture = p.draft; p.pictures = (p.pictures ?? 0) + 1; }
    if (p.engaged) { p.held = s.held; for (const [n, v] of s.sets) set(n, v); }
    if (s.release) letGo(p) && event({ kind: "released", program: p, text: s.note ?? `${p.name} let go.` });
    if (s.note !== null && s.note !== p.note) { p.note = s.note; if (!s.release) event({ kind: "note", program: p, text: s.note }); }
  }

  /** A control the pilot has taken from a program: one it holds and does not read itself. */
  function taken(p) {
    return p.program.holds.find((n) => {
      if (p.program.uses.pilot.includes(n)) return false;
      const k = order.indexOf(n), { scale } = controls[n];
      // From the most centred it has been since the program was engaged: a stick still on its way back is no hand on it.
      if (SPRUNG.includes(n)) { if (Math.abs(wire[k]) < Math.abs(p.base[k])) p.base[k] = wire[k]; return Math.abs(wire[k] - p.base[k]) > TAKE * scale; }
      return Math.abs(wire[k] - p.base[k]) > (n === "trim" ? TRIMMED * scale : 0);
    });
  }

  return {
    programs, bus,
    /** The programs' main-thread milliseconds in the last `fly`. */
    get ms() { return ms; },
    /** Load a program (a name loaded again replaces the one before it). */
    async load(bytes, name = "program") {
      const read = await readProgram(bytes, { schema, vehicle, name });
      if (!read.ok) return read;
      const old = programs.findIndex((p) => p.name === name);
      if (old < 0 && programs.length >= LIMITS.programs) return { ok: false, error: `${name} was not loaded: there are ${LIMITS.programs} programs already.` };
      if (aircraft) { now = aircraft.core.values(); if (!wire.length) wire = order.map(() => 0); }
      const p = { name, program: read.program };
      const why = start(p);
      if (why) return { ok: false, error: `${name} was not loaded: ${why}.` };
      p.due = airspace.tick;
      if (old < 0) programs.push(p); else { release(programs[old], `${name} was replaced.`); programs[old] = p; }
      return { ok: true, program: p };
    },
    remove(p) { release(p, `${p.name} was removed. You have the controls.`); const k = programs.indexOf(p); if (k >= 0) programs.splice(k, 1); },
    /** The pilot hands it the controls it moves. Any other program holding one of them lets go of all of its own. */
    engage(p) {
      if (!p.running) return { ok: false, error: `${p.name} is stopped: ${p.why}.` };
      if (!p.program.holds.length && !p.program.sets.length) return { ok: false, error: `${p.name} moves no controls.` };
      for (const q of programs) if (q !== p && q.engaged) {
        const both = [...q.program.holds, ...q.program.sets].find((n) => p.program.holds.includes(n) || p.program.sets.includes(n));
        if (both) release(q, `${q.name} let go: ${p.name} has the ${both.replaceAll("_", " ")}.`);
      }
      Object.assign(p, { engaged: true, held: [], base: null, due: airspace.tick });
      event({ kind: "engaged", program: p, text: "" });
      return { ok: true };
    },
    release: (p, why = "") => release(p, why),
    /** Turn a knob by `clicks` steps: the program sees it at its next call. */
    turn(p, name, clicks) { const k = p.knobs.get(name); if (k) k.clicks += clicks; },
    /** What a knob will be at the next call: for a flight restored from a link. */
    restore(p, name, saved) { p.knobs.set(name, { ...(p.knobs.get(name) ?? { value: saved, least: saved, most: saved, by: 1 }), clicks: 0, saved }); },
    /**
     * A program as it is between two ticks, to put away: everything it remembers, as JSON. `resume` on the same program at the
     * same tick of the same flight goes on as if it had never stopped.
     */
    save(p) {
      if (!p.running) return null;
      const { engaged, held, base, note, due, called, saved, spent, calls, says } = p, x = p.exports;
      return { id: p.program.id, engaged, held: Array.from(held, (v) => v ?? null), base, note, due, called, saved, spent, calls, says, saysAt: p.saysAt ?? [], published: [...(p.next ?? p.published)].map(([n, v]) => [n, word(v)]),
        knobs: [...p.knobs], globals: p.program.state.map((n) => (typeof x[n].value === "bigint" ? `${x[n].value}n` : word(x[n].value))), memory: p.program.remembers ? pack(x[MEMORY].buffer) : null };
    },
    /** Whether it could: not for another program under the same name, or a state that doesn't fit it. */
    resume(p, was) {
      if (!was || was.id !== p.program.id || !p.running) return false;
      try {
        const x = p.exports;
        if (p.program.remembers) unpack(x[MEMORY], was.memory);
        p.program.state.forEach((n, k) => { const v = was.globals[k]; x[n].value = v.endsWith("n") ? BigInt(v.slice(0, -1)) : Number(v); });
        const { engaged, base, note, due, called, saved, spent, calls, says, saysAt } = was, held = [];
        was.held.forEach((v, k) => { if (v !== null) held[k] = v; });
        Object.assign(p, { engaged, held, base, note, due, called, saved, spent, calls, says, saysAt, next: null, published: new Map(was.published.map(([n, v]) => [n, Number(v)])), knobs: new Map(was.knobs) });
        stage(p);
        return true;
      } catch { start(p); p.due = airspace.tick; return false; }
    },
    /** Whether a program flies this control now. */
    holds: (name) => programs.some((p) => p.engaged && p.held[order.indexOf(name)] !== undefined),
    /** Every program made afresh, for a flight that begins at `tick`. The pilot has everything. */
    restart(tick) {
      airspace.tick = tick;
      if (aircraft) now = aircraft.core.values();
      for (const p of programs) { start(p); p.due = tick; }
    },
    /**
     * Before the tick `tick` is flown: call the programs that are due, and answer the wire controls to fly, the pilot's
     * (`pilots`) with what the engaged programs hold in place of theirs.
     */
    fly(tick, pilots) {
      airspace.tick = tick; wire = pilots;
      if (aircraft && programs.some((p) => p.running && tick >= p.due)) now = aircraft.core.values();
      for (const p of programs) if (p.next) { p.published = p.next; p.next = null; }
      for (const p of programs) if (p.engaged) { p.base ??= [...pilots]; const n = taken(p); if (n) release(p, `${p.name} let go: you took the ${n.replaceAll("_", " ")}.`); }
      ms = 0;
      for (const p of programs) if (p.running && tick >= p.due) { call(p); ms += p.ms; }
      let out = pilots;
      levers.clear();
      for (const p of programs) if (p.engaged) p.held.forEach((v, k) => {
        if (out === pilots) out = [...pilots];
        out[k] = v;
        if (isLever(order[k])) { p.base[k] = v; if (v !== pilots[k]) levers.set(order[k], v); }
      });
      return out;
    },
    /** The levers and switches the last `fly` moved, name -> wire value: whoever keeps the pilot's own moves them too. */
    levers,
  };
}

// A program's memory is mostly zeros: the blocks that aren't, each with where it goes.
const word = (v) => (Object.is(v, -0) ? "-0" : String(v));
const BLOCK = 256, base64 = (bytes) => { let s = ""; for (let k = 0; k < bytes.length; k += 8192) s += String.fromCharCode(...bytes.subarray(k, k + 8192)); return btoa(s); };
function pack(buffer) {
  const all = new Uint8Array(buffer), words = new Uint32Array(buffer), at = [], kept = [], n = BLOCK / 4;
  // By words, in one loop: a flight is kept every few seconds (flight-page.js keepFlight), and a call a byte was 8 ms of a frame.
  for (let k = 0, block = 0; k < words.length; block++) { const end = k + n; while (k < end && words[k] === 0) k++; if (k < end) { at.push(block); kept.push(all.subarray(block * BLOCK, (block + 1) * BLOCK)); k = end; } }
  const bytes = new Uint8Array(kept.length * BLOCK);
  kept.forEach((b, k) => bytes.set(b, k * BLOCK));
  return { pages: all.length / 65536, at, bytes: base64(bytes) };
}
function unpack(memory, { pages, at, bytes }) {
  const more = pages - memory.buffer.byteLength / 65536;
  if (more > 0) memory.grow(more);
  const all = new Uint8Array(memory.buffer), kept = Uint8Array.from(atob(bytes), (c) => c.charCodeAt(0));
  all.fill(0);
  at.forEach((block, k) => all.set(kept.subarray(k * BLOCK, (k + 1) * BLOCK), block * BLOCK));
}

/** A number as an instrument writes it: `decimals` places, at least `digits` before the point. */
function figures(v, decimals, digits) {
  if (!Number.isFinite(v)) return "---";
  const d = Math.min(6, Math.max(0, decimals)), s = Math.abs(v).toFixed(d), [whole, part] = s.split(".");
  return (v < 0 && Number(s) !== 0 ? "\u2212" : "") + whole.padStart(Math.min(12, Math.max(0, digits)), "0") + (part ? "." + part : "");
}

/** The runway table from a world's manifest (world.js): every runway end, by its landing threshold. */
export function runwayRows(manifest, bearingAndDistance) {
  const FT = 0.3048, RAD = Math.PI / 180;
  const variation = (text) => { const m = /^(\d+(?:\.\d+)?)([EW])$/.exec(text ?? ""); return m ? Number(m[1]) * (m[2] === "E" ? RAD : -RAD) : 0; };
  return manifest.airports.flatMap((a) => a.runways.flatMap((r) => r.ends.map((end) => {
    const other = r.ends.find((e) => e !== end), thr = end.displaced_threshold ?? end;
    const line = bearingAndDistance(end.lat, end.lon, other.lat, other.lon), left = bearingAndDistance(thr.lat, thr.lon, other.lat, other.lon);
    return { name: `${a.id} ${end.id}`, lat: thr.lat * RAD, lon: thr.lon * RAD, elevation: (thr.elevation_ft ?? end.elevation_ft ?? a.elevation_ft) * FT, heading: line.bearing * RAD,
      length: (end.landing_distance_available_ft ?? 0) * FT || left.distance, width: (r.width_ft ?? 0) * FT, magnetic_variation: variation(a.magnetic_variation), glide_angle: (end.glide_path_angle?.degrees ?? 3) * RAD, crossing_height: (end.threshold_crossing_height_ft ?? 50) * FT };
  })));
}
