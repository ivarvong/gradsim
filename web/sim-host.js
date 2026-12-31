// Host side of the physics core. Works in a browser and in Node; knows nothing about rendering.
// Everything about the core's layout comes from the schema it exports, never from constants here.
import { encodeRows, decodeRows } from "./state-url.js";

/** The coach's shape kinds (core/src/c172/coach.rs Kind), by their number on the wire. */
const KINDS = ["hat", "hold", "lead"];
export const LOG_FORMAT = 5;
/**
 * Log formats this host still reads (2: C172 only; 2 and 3: the C172 with six legacy controls; 5 adds `set` lines,
 * a panel item or failure set between ticks). A flight with no `set` is written as format 4, which older hosts read.
 */
export const LOG_READS = [2, 3, 4, 5];

/**
 * A C172's wire controls from the six legacy ones (pitch, roll, yaw, trim, throttle, one brake for both wheels):
 * the brake on both toe brakes and every other control at the core's neutral position (schema.c172_neutral).
 * Arrays already in the full order are returned as they are.
 */
export function c172Wire(schema, controls) {
  const neutral = schema.c172_neutral;
  if (!neutral || controls.length === neutral.length) return controls;
  if (controls.length !== 6) throw new Error(`a c172 takes ${neutral.length} controls (or the six legacy ones), got ${controls.length}`);
  return [...controls.slice(0, 6), controls[5], ...neutral.slice(7)];
}

/** FNV-1a (32-bit) of the WebAssembly binary: identifies the exact build that flew a flight. */
export function buildId(bytes) {
  let h = 0x811c9dc5;
  for (const b of new Uint8Array(bytes)) h = Math.imul(h ^ b, 0x01000193) >>> 0;
  return h.toString(16).padStart(8, "0");
}

/** The country's ground at this step is not loaded: nothing was flown (loadCore `setCountry`). */
export class GroundWanted extends Error {}

export async function loadCore(bytes) {
  const { instance } = await WebAssembly.instantiate(bytes, {});
  const x = instance.exports;
  // Ask for pointers before touching memory.buffer: a call may grow memory and detach the old buffer.
  const view = (Type, ptr, len) => new Type(x.memory.buffer, ptr, len);
  const schema = JSON.parse(new TextDecoder().decode(view(Uint8Array, x.sim_schema_ptr(), x.sim_schema_len())));
  const field = Object.fromEntries(schema.fields.map((name, i) => [name, i]));
  const provenance = Object.fromEntries(schema.provenance.map((name, i) => [name, i]));
  const POSE = ["eye_north", "eye_east", "eye_down", "view_w", "view_x", "view_y", "view_z", "tick"].map((name) => field[name]);
  const check = (code) => {
    if (code === 0) return;
    const why = schema.errors[code] ?? "core error " + code;
    throw /sim_terrain_wanted/.test(why) ? new GroundWanted(why) : new Error(why);
  };
  // The snapshot's view is kept between calls (one per `get`, many per tick: a new typed array each time was the page's
  // steadiest source of garbage) and made again when the memory grew (the old buffer is detached) or the snapshot moved.
  let wired = null;
  const wire = () => {
    const ptr = x.sim_snapshot_ptr(), len = x.sim_snapshot_len(), buffer = x.memory.buffer;
    if (wired === null || wired.buffer !== buffer || wired.byteOffset !== ptr || wired.length !== len) wired = new Float64Array(buffer, ptr, len);
    return wired;
  };
  let terrain = "level 0", mainTile = null, coarse = [], outside = null;
  let vehicle = "c172", start = null, scenario = "";
  const tileName = (src) => [...src.slice(-8)].reverse().map((b) => b.toString(16).padStart(2, "0")).join("");
  const inbox = (src) => { const b = new Uint8Array(src); view(Uint8Array, x.sim_inbox(b.length), b.length).set(b); return b; };
  // Schema 5 cores name their vehicles; an older core is a C172 core.
  const vehicles = schema.vehicles ?? ["c172"];
  const controlsOf = (v) => (schema.vehicle_controls ?? { c172: schema.controls })[v];
  // The core cannot hash its own binary: the host names the build, and every saved state carries it (core/src/fork.rs).
  const build = buildId(bytes);
  if (x.sim_build) check(x.sim_build(parseInt(build, 16)));
  let country = false;
  const named = () => country ? [terrain, ...coarse.slice(0, 1)].join(" ") : outside === null ? terrain : `layered ${[mainTile, ...coarse].filter(Boolean).join(",")} ${outside}`;
  return {
    schema,
    build,
    /** The WebAssembly memory's size now (it only grows). */
    get memoryBytes() { return x.memory.buffer.byteLength; },
    /** How the current terrain is named in a flight log: "tile <fingerprint>", "level <metres>" or "layered <tiles> <metres>". */
    get terrain() { return named(); },
    /** Use a baked terrain tile (the bytes of a .simtile file) for every later init. */
    setTerrainTile(tile) {
      const src = inbox(tile);
      check(x.sim_terrain_tile());
      // The tile ends with its own fingerprint, a little-endian u64.
      mainTile = tileName(src);
      terrain = "tile " + mainTile; country = false;
    },
    /** Use level ground at `elevation` metres above the ellipsoid for every later init. */
    setTerrainLevel(elevation) { check(x.sim_terrain_level(elevation)); terrain = "level " + elevation; mainTile = null; country = false; },
    /** Whether this core knows the country's ground (core/src/country.rs). */
    hasCountry: !!x.sim_terrain_country,
    /**
     * Use the whole country's ground for every later init, by its index file (bake/country.py; world/country.js reads the
     * same file for the host). Its tiles come through `countryTile`, before a flight or during it. A step or an init that
     * needs one that is not here throws GroundWanted and changes nothing: load what `wantedGround` lists and ask again.
     * With setCoarseTile, that tile is the ground of the land whose tiles have not been made.
     */
    setCountry(index) { const src = inbox(index); check(x.sim_terrain_country()); country = true; mainTile = null; terrain = "country " + tileName(src); },
    /** Take in one of the country's tiles. Throws on one the index does not name, or whose contents are not the ones it names. */
    countryTile(tile) { inbox(tile); check(x.sim_terrain_country_tile()); },
    /** The cells the flight has asked for and has not got: [[row, column], ...]. */
    wantedGround() { check(x.sim_terrain_wanted()); return JSON.parse(new TextDecoder().decode(view(Uint8Array, x.sim_outbox_ptr(), x.sim_outbox_len()))); },
    /** Let go of the country's tiles more than `cells` cells from a point (degrees). Frees memory; changes no flight. */
    keepGround(lat, lon, cells) { check(x.sim_terrain_keep(lat, lon, cells)); },
    /** Add a coarser tile, consulted where the main tile does not reach (takes effect with setTerrainOutside). */
    setCoarseTile(tile) { const src = inbox(tile); check(x.sim_terrain_coarse_tile()); coarse.push(tileName(src)); },
    /** Outside every tile, level ground `elevation` metres above the ellipsoid: switches later inits to the chain tile, coarse, level. */
    setTerrainOutside(elevation) { check(x.sim_terrain_outside(elevation)); outside = elevation; },
    /** The vehicles this core can fly, and the one later inits use. */
    vehicles,
    get vehicle() { return vehicle; },
    /** The current vehicle's control names, in wire order. */
    get controls() { return controlsOf(vehicle); },
    /** Choose the vehicle for later inits: "c172" (default) or "sr71". */
    setVehicle(name) {
      const i = vehicles.indexOf(name);
      if (i < 0) throw new Error("this core has no vehicle " + name);
      if (x.sim_vehicle) check(x.sim_vehicle(i));
      vehicle = name;
    },
    /** The SR-71's start for later inits: { fuel: [kg per tank, 1A 1 2 3 4 5 6A 6B], power: 0..1 when airborne }. */
    setSr71Start(s) { check(x.sim_sr71_start(...s.fuel, s.power ?? 0)); start = { fuel: [...s.fuel], power: s.power ?? 0 }; },
    get sr71Start() { return start; },
    /**
     * The C172's scenario for later inits: directives one per line (README, "The Cessna 172P", Scenario), e.g.
     * "wind surface 270 15\nturbulence 7 moderate". Empty text is calm and standard. Throws on a rejected scenario.
     */
    setScenario(text) {
      const body = String(text ?? "").split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#")).join("\n");
      if (!x.sim_scenario) { if (body) throw new Error("this core takes no scenario"); return; }
      inbox(new TextEncoder().encode(body));
      check(x.sim_scenario());
      scenario = body;
    },
    /** The scenario later inits use, as normalised directive lines. */
    get scenario() { return scenario; },
    /**
     * place: { lat, lon, heading } in degrees, and optionally `spawn`: { kind: "airborne", height, speed }
     * (metres above the ground there, metres per second over it). Without it the aircraft is parked.
     */
    init(place, source = "integrated") {
      const spawn = place.spawn ?? { kind: "parked" };
      if (spawn.kind === "parked") check(x.sim_init(place.lat, place.lon, place.heading, provenance[source]));
      else if (spawn.kind === "airborne") check(x.sim_init_airborne(place.lat, place.lon, place.heading, spawn.height, spawn.speed, provenance[source]));
      else throw new Error("unknown spawn kind " + spawn.kind);
    },
    /** controls: integers in the vehicle's control order (schema.controls for the C172), in wire units. */
    step(ticks, controls) {
      if (!Number.isInteger(ticks) || ticks < 0) throw new Error("tick count must be a non-negative integer, got " + ticks);
      if (vehicle === "c172" && !schema.c172_neutral) return check(x.sim_step(ticks, ...controls));
      if (vehicle === "c172") controls = c172Wire(schema, controls);
      const n = controlsOf(vehicle).length;
      if (controls.length !== n) throw new Error(`${vehicle} takes ${n} controls, got ${controls.length}`);
      view(Int32Array, x.sim_controls_ptr(), n).set(controls);
      check(x.sim_step_controls(ticks));
    },
    /**
     * The C172's cockpit items (schema 8: `schema.panel`, each { name, kind, min, max, running, cold, tip, amps|step })
     * and what `set` can name (`schema.settable`: the items, then `fail.<system>`). Empty on an older core.
     */
    panelItems: schema.panel ?? [],
    settable: schema.settable ?? [],
    /**
     * Set a cockpit item or failure by name to an integer, now, between ticks (a switch 0/1, a breaker 0 pulled or 1
     * in, a frequency in kHz, a button 1 to press). Record it (Recorder.noteSet) so a replay sets it at the same tick.
     * Throws on an unknown name, a value out of range, or a core without a panel.
     */
    set(name, value) {
      const i = (schema.settable ?? []).indexOf(name);
      if (!x.sim_set || i < 0) throw new Error("this core has no settable " + name);
      if (!Number.isInteger(value)) throw new Error(`${name} takes an integer, got ${value}`);
      check(x.sim_set(i, value));
    },
    /** The panel's positions after the last step or set, by item name ({} on a core or vehicle without a panel). */
    panel() {
      if (!x.sim_panel_ptr) return {};
      const v = view(Int32Array, x.sim_panel_ptr(), x.sim_panel_len());
      return Object.fromEntries([...v].map((value, i) => [schema.panel[i].name, value]));
    },
    /** One named value from the current snapshot. Angles are radians, the rest SI. */
    get(name) { return wire()[field[name]]; },
    /** The current snapshot's numbers in the order of schema.fields: the core's own memory, live. Take it again after a step. */
    values: () => wire(),
    /** The whole snapshot as an object. */
    snapshot() { const w = wire(), names = schema.fields, out = {}; for (let i = 0; i < names.length; i++) out[names[i]] = w[i]; return out; },
    /**
     * Where the eye is and how it is turned, without making anything: writes eye_north, eye_east, eye_down, view_w,
     * view_x, view_y, view_z and the tick into `out` (eight numbers) and returns it. The page reads it before and after
     * a tick and draws between the two (flight-page.js: the picture at the frame's own time).
     */
    pose(out) { const w = wire(); for (let i = 0; i < 8; i++) out[i] = w[POSE[i]]; return out; },
    /**
     * The nav radio at the aircraft's current position (core/src/nav.rs). `mode`: 0 VOR, 1 ILS, 2 GPS. `freq` in MHz,
     * `obs` the selected course in degrees magnetic. `from` and `wp` are { lat, lon } in degrees for a GPS direct-to.
     * Returns null on a core built without the radio. A reading is derived, not part of the flight state.
     */
    nav(mode, freq, obs, from, wp) {
      if (!x.sim_nav) return null;
      const w = wire(), deg = 180 / Math.PI;
      x.sim_nav(mode, freq, obs ?? 0, w[field.lat] * deg, w[field.lon] * deg, w[field.altitude_msl], from?.lat ?? 0, from?.lon ?? 0, wp?.lat ?? 0, wp?.lon ?? 0);
      const b = view(Float64Array, x.sim_nav_ptr(), x.sim_nav_len());
      return { valid: b[0] === 1, needle: b[1], flag: b[2], glideslope: b[3], glideslopeValid: b[4] === 1, falseLobe: b[5] === 1, distance: b[6], course: b[7], index: b[8] };
    },
    statusLabel(code) { return schema.status[code]; },
    /**
     * The whole state as a blob (a Uint8Array copy), for either vehicle: start another session from it with loadState,
     * after an init with the same vehicle, scenario, place and tick rate over the same terrain, on this build of the
     * core (README, "Saved states and forks"). A state URL carries this blob (state-url.js).
     */
    saveState() {
      if (!x.sim_state_save) throw new Error("this core cannot save states");
      check(x.sim_state_save());
      return view(Uint8Array, x.sim_outbox_ptr(), x.sim_outbox_len()).slice();
    },
    /** The session's thermals for the renderer (sim_wx_convection, web/wx/thermals.js): parsed JSON, or null (none, or an older core). */
    wxConvection() {
      if (!x.sim_wx_convection) return null;
      check(x.sim_wx_convection());
      return JSON.parse(new TextDecoder().decode(view(Uint8Array, x.sim_outbox_ptr(), x.sim_outbox_len())));
    },
    /** Continue the current session from a blob saveState gave. Throws, leaving the session as it was, on a mismatch. */
    loadState(blob) {
      if (!x.sim_state_load) throw new Error("this core cannot load states");
      inbox(blob);
      check(x.sim_state_load());
    },
    /**
     * Put the aircraft where a saved state had it, moving as it moved (position, velocity, attitude, rates, and the
     * tick, since the position is inertial). The state may be another build's or another terrain's; everything else
     * stays this session's own. For a link whose own core cannot be flown here (core-archive.js). Throws on a refusal.
     */
    adoptMotion(blob) {
      if (!x.sim_state_adopt) throw new Error("this core cannot adopt a state's motion");
      inbox(blob);
      check(x.sim_state_adopt());
    },
    /**
     * The checkride's coach (core/src/c172/coach.rs), or null on a core without it. From the current state, fly `rows`
     * (C172 wire rows, one a tick) with `shapes` ({ control, centre, half, kind: "hat" | "hold" | "lead" }) scaled by
     * `coeffs`, on dual numbers; the session is not moved. Returns, per tick, a Float64Array of `11 + out * (k + 1)`:
     * the values, their derivatives by shape (output-major, `k` each), contact, crashed, and the nine continuous
     * controls as applied. `derivatives: false` flies the same flight without them (reported as zero), at about the
     * plain step's cost. Throws on a rejected input or a divergence.
     */
    coach(rows, shapes, coeffs, { derivatives = true } = {}) {
      if (!x.sim_coach) return null;
      const n = schema.c172_neutral?.length ?? 13, k = 8, out = 13;
      const buf = new ArrayBuffer(8 * 5 * shapes.length + 4 * n * rows.length), dv = new DataView(buf);
      shapes.forEach((s, i) => { dv.setFloat64(32 * i, s.control, true); dv.setFloat64(32 * i + 8, s.centre, true); dv.setFloat64(32 * i + 16, s.half, true); dv.setFloat64(32 * i + 24, KINDS.indexOf(s.kind ?? "hat"), true); });
      coeffs.forEach((c, i) => dv.setFloat64(32 * shapes.length + 8 * i, c, true));
      const base = 40 * shapes.length;
      rows.forEach((r, t) => c172Wire(schema, r).forEach((v, j) => dv.setInt32(base + 4 * (t * n + j), v, true)));
      inbox(buf);
      check(x.sim_coach(rows.length, shapes.length, derivatives ? 1 : 0));
      const all = view(Float64Array, x.sim_outbox_ptr(), x.sim_outbox_len() / 8).slice(), w = 11 + out * (k + 1);
      return { out, k, ticks: rows.length, at: (t) => all.subarray(t * w, (t + 1) * w) };
    },
    fingerprint() {
      const w = wire();
      return w[field.fingerprint_hi].toString(16).padStart(8, "0") + w[field.fingerprint_lo].toString(16).padStart(8, "0");
    },
  };
}

/** Quantise analogue control positions (-1..1 or 0..1) to the core's integer wire values. For the SR-71 the first four are
 * axes (-1..1), the next three levers (0..1: two power levers and the brake), and the rest switch positions, passed as given.
 * For the C172 (schema 6): pitch, roll, yaw, trim are axes; throttle, both toe brakes, mixture and carburettor heat are levers;
 * flaps (detent 0..3), magnetos (0..4), fuel selector (0..3) and the altimeter setting (hundredths of an inch) are passed as
 * given. Six values are the legacy controls, expanded with the brake on both wheels (c172Wire). */
export function quantise(core, analog) {
  const scale = core.schema.control_scale;
  const lever = (v, lo) => Math.round(Math.min(1, Math.max(lo, v)) * scale);
  if ((core.vehicle ?? "c172") === "sr71") return analog.map((v, i) => i < 7 ? lever(v, i < 4 ? -1 : 0) : Math.round(v));
  if (analog.length === 6) return c172Wire(core.schema, analog.map((v, i) => lever(v, i < 4 ? -1 : 0)));
  const levers = [4, 5, 6, 8, 9];
  return analog.map((v, i) => i < 4 ? lever(v, -1) : levers.includes(i) ? lever(v, 0) : Math.round(v));
}

/** How many rows a Recorder keeps open before it packs them. */
export const PART = 4000;

/**
 * Records a flight as control changes, and writes the self-describing log text the core's tools read. `rows` are the
 * newest; what came before lies in `parts`, PART rows each as bytes (state-url.js encodeRows): a hand moves the yoke at
 * every frame, and an hour of that as objects is 44 MB.
 */
export class Recorder {
  /** `epoch` is the UTC Date of tick zero, or null when the flight has no place in real time. */
  constructor(core, place, epoch = null) {
    this.core = core; this.place = place; this.rows = []; this.parts = []; this.sets = []; this.end = null; this.scenario = core.scenario ?? "";
    this.epoch = epoch ? epoch.toISOString().slice(0, 19) + "Z" : null;
  }
  /** Call before stepping from `tick` with `controls`; stores a row only when the controls changed. */
  note(tick, controls) {
    if ((this.core.vehicle ?? "c172") === "c172") controls = c172Wire(this.core.schema, controls);
    const last = this.rows[this.rows.length - 1];
    // The same tick again: the step was refused (GroundWanted) and is asked once more, with the hands as they are now.
    if (last?.tick === tick) { last.controls = [...controls]; return; }
    if (!last || last.controls.some((v, i) => v !== controls[i])) this.rows.push({ tick, controls: [...controls] });
    if (this.rows.length > PART) this.parts.push(encodeRows(this.rows.splice(0, PART)));
  }
  /** Call when a panel item or failure is set (core.set) before stepping from `tick`. */
  noteSet(tick, name, value) { this.sets.push({ tick, name, value }); }
  /** How many changes of the controls there are since the start. */
  get count() { return this.parts.length * PART + this.rows.length; }
  /** The whole flight for a Replay, not written out: the parts are unpacked as it comes to them. */
  flight() {
    const first = this.parts.length ? decodeRows(this.parts[0]) : this.rows, log = parseLog(this.text(first.slice(0, 1)));
    return Object.assign(log, { rows: first, count: this.count, later: this.parts.length ? [...this.parts.slice(1).map((p) => () => decodeRows(p)), () => this.rows] : [] });
  }
  /** Mark where the flight currently ends. */
  seal(tick, fingerprint) { this.end = { tick, fingerprint }; }
  text(rows = null) {
    const lines = (some) => some.map((r) => `row ${r.tick} ${r.controls.join(" ")}`);
    const p = this.place, s = this.core.schema;
    return [
      `simlog ${this.sets.length ? LOG_FORMAT : 4}`,
      `core ${s.core} ${this.core.build}`,
      `hz ${s.tick_hz}`,
      `vehicle ${this.core.vehicle ?? "c172"}`,
      `terrain ${this.core.terrain}`,
      spawnLine(p),
      ...((this.core.vehicle ?? "c172") === "sr71" ? [`fuel ${this.core.sr71Start.fuel.join(" ")}`, `power ${this.core.sr71Start.power}`] : []),
      ...((this.core.vehicle ?? "c172") === "c172" && this.scenario ? this.scenario.split("\n").map((l) => `scenario ${l}`) : []),
      ...(this.epoch ? [`epoch ${this.epoch}`] : []),
      ...(rows ? lines(rows) : [...this.parts.flatMap((p) => lines(decodeRows(p))), ...lines(this.rows)]),
      ...this.sets.map((s) => `set ${s.tick} ${s.name} ${s.value}`),
      `end ${this.end.tick} ${this.end.fingerprint}`,
    ].join("\n") + "\n";
  }
}

/** The log's spawn line for a place, in the core's log grammar. */
function spawnLine(p) {
  const s = p.spawn ?? { kind: "parked" };
  return s.kind === "airborne" ? `spawn airborne ${p.lat} ${p.lon} ${p.heading} ${s.height} ${s.speed}` : `spawn parked ${p.lat} ${p.lon} ${p.heading}`;
}

/** Parse log text into what a host needs to replay it. Throws with a line number on bad input. */
export function parseLog(text) {
  const log = { rows: [], scenario: [], sets: [] };
  const lines = text.split("\n").map((l) => l.trim());
  lines.forEach((line, i) => {
    if (!line) return;
    const [key, ...w] = line.split(/\s+/);
    const bad = (why) => { throw new Error(`log line ${i + 1}: ${why}`); };
    if (key === "simlog") { if (!LOG_READS.includes(Number(w[0]))) bad("unsupported format " + w[0]); log.format = Number(w[0]); }
    else if (key === "core") { log.core = w[0]; log.build = w[1] ?? "-"; }
    else if (key === "hz") log.hz = Number(w[0]);
    else if (key === "vehicle") log.vehicle = w[0];
    else if (key === "terrain") log.terrain = w.join(" ");
    else if (key === "epoch") log.epoch = w[0];
    else if (key === "scenario") { if (log.format < 4) bad("scenario lines need format 4"); log.scenario.push(w.join(" ")); }
    else if (key === "fuel") { const n = w.map(Number); if (n.length !== 8 || n.some((v) => !Number.isFinite(v))) bad("fuel is eight tank masses in kg"); log.fuel = n; }
    else if (key === "power") { const v = Number(w[0]); if (!(v >= 0 && v <= 1)) bad("power is 0..1"); log.power = v; }
    else if (key === "spawn") {
      const n = w.slice(1).map(Number);
      if (n.some((v) => !Number.isFinite(v))) bad("spawn numbers must be finite");
      if (w[0] === "parked" && n.length === 3) log.place = { lat: n[0], lon: n[1], heading: n[2] };
      else if (w[0] === "airborne" && n.length === 5) log.place = { lat: n[0], lon: n[1], heading: n[2], spawn: { kind: "airborne", height: n[3], speed: n[4] } };
      else bad("spawn is parked <lat> <lon> <heading> or airborne <lat> <lon> <heading> <height> <speed>");
    }
    else if (key === "row") {
      const n = w.map(Number);
      if (n.length < 2 || n.some((v) => !Number.isInteger(v))) bad("a row is a tick and the vehicle's integer controls");
      log.rows.push({ tick: n[0], controls: n.slice(1) });
    }
    else if (key === "set") {
      if (log.format < 5) bad("set lines need format 5");
      const [tick, value] = [Number(w[0]), Number(w[2])];
      if (!Number.isInteger(tick) || !w[1] || !Number.isInteger(value)) bad("a set is a tick, an item and an integer value");
      if (log.sets.length && tick < log.sets[log.sets.length - 1].tick) bad("set lines must not go back in time");
      log.sets.push({ tick, name: w[1], value });
    }
    else if (key === "end") log.end = { tick: Number(w[0]), fingerprint: w[1] };
    else bad("unknown keyword " + key);
  });
  for (const need of ["format", "core", "hz", "terrain", "place", "end"]) if (log[need] === undefined) throw new Error("log is missing " + need);
  log.vehicle = log.vehicle ?? "c172";
  const width = log.vehicle === "sr71" ? 12 : log.format >= 4 ? 13 : 6;
  if (log.rows.some((r) => r.controls.length !== width)) throw new Error(`a ${log.vehicle} row has ${width} controls in format ${log.format}`);
  if (log.vehicle === "sr71" && !log.fuel) throw new Error("an sr71 log needs its fuel line");
  if (!log.rows.length || log.rows[0].tick !== 0) throw new Error("log must start with a row at tick 0");
  return log;
}

/**
 * Steps a core through a parsed log. Call advance(n) each frame for real-time playback,
 * or finish() to run it all at once. `verdict` is null until the end, then "match" or "diverged".
 */
export class Replay {
  constructor(core, log) {
    this.core = core; this.log = log; this.row = 0; this.set = 0; this.verdict = null;
    this.rows = log.rows; this.later = [...(log.later ?? [])];   // Recorder.flight(): the parts still packed
    this.sameBuild = log.build === core.build;
    if (log.terrain !== core.terrain) throw new Error(`log was flown over terrain "${log.terrain}", but "${core.terrain}" is loaded`);
    if (core.setVehicle) core.setVehicle(log.vehicle);
    if (log.vehicle === "sr71") core.setSr71Start({ fuel: log.fuel, power: log.power ?? 0 });
    else if (core.setScenario) core.setScenario(log.scenario.join("\n"));
    core.init(log.place, "replayed");
  }
  get controls() { return this.rows[this.row].controls; }
  /** One row further on is always at hand, until the last. */
  unpack() {
    if (this.row + 1 >= this.rows.length && this.later.length) { this.rows = [this.rows[this.row], ...this.later.shift()()]; this.row = 0; }
    return this.rows;
  }
  advance(ticks) {
    const { end } = this.log;
    let tick = this.core.get("tick");
    const sets = this.log.sets ?? [];
    const apply = () => { while (this.set < sets.length && sets[this.set].tick <= tick) { const s = sets[this.set++]; this.core.set(s.name, s.value); } };
    while (ticks > 0 && tick < end.tick) {
      apply();
      let rows = this.unpack();
      while (this.row + 1 < rows.length && rows[this.row + 1].tick <= tick) { this.row++; rows = this.unpack(); }
      const nextSet = this.set < sets.length ? sets[this.set].tick : Infinity;
      const until = Math.min(this.row + 1 < rows.length ? rows[this.row + 1].tick : end.tick, nextSet);
      const n = Math.min(ticks, until - tick);
      this.core.step(n, rows[this.row].controls);
      tick += n; ticks -= n;
    }
    if (tick >= end.tick) apply();
    if (tick >= end.tick && this.verdict === null) this.verdict = this.core.fingerprint() === end.fingerprint ? "match" : "diverged";
    return this.verdict;
  }
  finish() { return this.advance(Number.MAX_SAFE_INTEGER); }
}
