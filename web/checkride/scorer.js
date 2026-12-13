// The checkride scorer: a recorded flight, tick by tick, against the Private Pilot ACS (acs.js).
//
// Why JavaScript over the snapshot stream, not Rust in the core: a score has to be recomputed, bit for bit, by anyone,
// later, on whatever core build flew the flight (the archive keeps every build: core-archive.js). If the grading lived
// in the core, every change to the grading would be a new core build and every old flight would be graded by the
// rules of the build that flew it. Here the core does what it already does deterministically (replay the log and
// report a snapshot every tick: 120 a second, the core's own resolution) and the scorer is a separate, versioned
// function of those snapshots. It is deterministic across engines because it uses only what ECMAScript defines
// exactly: + - * /, comparisons, %, Math.abs, Math.round, Math.min/max and Math.sqrt (IEEE 754, correctly rounded). No
// Math.sin, cos, atan2, hypot, exp or pow, whose results the language leaves to the engine: every angle it needs the
// core has already computed (heading, roll, pitch, the touchdown's terms). Same snapshots in, same score out, in any
// browser, in Node, and from the native core's export of the same log (test/checkride.test.mjs checks the last).
//
// Shape: createScorer(mission).push(sample) for every tick from tick 0, then result(). `sample` is a plain object of
// the snapshot fields in SAMPLE_FIELDS (names as the core's schema has them; SI and radians) and `first`, the wheel
// that touched first ("nose", "left", "right", "tail", or "" when none). Each task is a state machine over samples.
import { REF, READING, C172, FT, KT, DEG, vyAt } from "./acs.js";

/** The scorer's version: part of every result and every link. Bump it when any rule or number changes. */
export const SCORER_VERSION = 1;

/** The snapshot fields the scorer reads (core/src/snapshot.rs WIRE names). */
export const SAMPLE_FIELDS = ["tick", "status", "contacts", "agl", "altitude_msl", "pressure_altitude", "heading", "roll", "pitch", "indicated_airspeed",
  "calibrated_airspeed", "vertical_speed", "ground_speed", "beta", "specific_force_y", "stall_warning", "buffet", "flap_left", "engine_running", "throttle",
  "height_above_runway", "runway_along", "runway_across", "touchdown", "touchdown_time", "touchdown_sink_rate", "touchdown_drift", "touchdown_crab",
  "touchdown_along", "touchdown_across", "touchdown_pitch"];

const PI = Math.PI, TAU = 2 * Math.PI, HZ = 120;
/** An angle difference into (-pi, pi], exactly (fmod is exact). */
export function wrap(a) { let d = a % TAU; if (d > PI) d -= TAU; else if (d <= -PI) d += TAU; return d; }
const ft = (m) => m / FT, kt = (ms) => ms / KT, deg = (r) => r / DEG, fpm = (ms) => ms / FT * 60;
const airborne = (s) => s.contacts === 0;

// ---- Criteria -----------------------------------------------------------------------------------------------------

/**
 * A quantity that must stay in [lo, hi] over a window. Values in display units (ft, kt, deg). The record keeps the
 * extremes with their ticks; the worst is the larger excursion past the band (or, inside it, the smaller margin).
 */
class Band {
  constructor(id, acs, kind, label, unit, lo, hi, target = null) {
    Object.assign(this, { id, acs, kind, label, unit, lo, hi, target });
    this.n = 0; this.min = Infinity; this.max = -Infinity; this.minTick = -1; this.maxTick = -1; this.first = -1;
  }
  add(tick, v) {
    if (this.n === 0) this.from = tick;
    this.n++; this.to = tick;
    if (v < this.min) { this.min = v; this.minTick = tick; }
    if (v > this.max) { this.max = v; this.maxTick = tick; }
    if (this.first < 0 && (v < this.lo || v > this.hi)) this.first = tick;
  }
  out(note = null) {
    if (this.n === 0) return crit(this, { pass: false, note: note ?? "Not flown: the window this is graded over never began." });
    const below = this.lo - this.min, above = this.max - this.hi;
    const worst = below >= above ? { value: this.min, tick: this.minTick, by: below } : { value: this.max, tick: this.maxTick, by: above };
    return crit(this, { min: this.min, max: this.max, worst, window: [this.from, this.to], firstOut: this.first, pass: this.min >= this.lo && this.max <= this.hi, note });
  }
}

/** One measured value against [lo, hi] (either may be null: no bound). */
function single(id, acs, kind, label, unit, value, tick, lo, hi, target = null, note = null) {
  const pass = value === null ? false : (lo === null || value >= lo) && (hi === null || value <= hi);
  const by = value === null ? null : Math.max(lo === null ? -Infinity : lo - value, hi === null ? -Infinity : value - hi);
  return crit({ id, acs, kind, label, unit, lo, hi, target }, { value, worst: value === null ? null : { value, tick, by }, pass, note: value === null ? (note ?? "Not flown.") : note });
}

/** A yes/no criterion. */
function check(id, acs, kind, label, ok, tick = -1, note = null) {
  return crit({ id, acs, kind, label, unit: "", lo: null, hi: null, target: null }, { value: ok, worst: tick >= 0 ? { value: ok, tick, by: ok ? 0 : 1 } : null, pass: ok, note });
}

/** A measurement reported without a pass or fail. */
function report(id, acs, label, unit, value, tick = -1, note = null) {
  return crit({ id, acs, kind: "report", label, unit, lo: null, hi: null, target: null }, { value, worst: tick >= 0 ? { value, tick, by: 0 } : null, pass: null, note });
}

function crit(spec, r) {
  const ref = spec.acs ? REF[spec.acs.split(",")[0].trim()] : null;
  return {
    id: spec.id, acs: spec.acs, page: ref?.page ?? null, kind: spec.kind, label: spec.label, unit: spec.unit,
    target: spec.target, lo: spec.lo, hi: spec.hi,
    value: r.value ?? null, min: r.min ?? null, max: r.max ?? null, worst: r.worst ?? null, window: r.window ?? null, firstOut: r.firstOut ?? -1,
    pass: r.pass, note: r.note ?? (spec.kind === "reading" ? readingWhy(spec.id) : null),
  };
}
const READING_OF = { centreline: "centreline", drift: "drift", crab: "crab", sink: "sink", wheels: "wheels", promptly: "promptly", fullstall: "fullStall", power: "immediately", roll: "rollCentreline", track: "climbTrack" };
function readingWhy(id) { const k = READING_OF[id.split("/").pop()]; return k ? READING[k].why : null; }

// ---- Tasks ----------------------------------------------------------------------------------------------------------
// Each: { kind, acs, title, status: "waiting" | "active" | "done", start, end, update(s, ctx), cue(s), criteria() }.
// `ctx` is the mission's runway frame and the flight's start: { runway: { heading (rad true), length, width (m),
// aim (m past the threshold: the specified touchdown point) }, h0 (height above the runway's level on the wheels) }.

function takeoff(p, ctx) {
  const t = { kind: "takeoff", acs: "PA.IV.A", title: "Normal take-off and climb", status: "waiting", start: -1, end: -1, phase: "lined up" };
  const safe = (p.safeAltitudeFt ?? 500) * FT;
  const roll = new Band("takeoff/roll", "PA.IV.A.S14", "reading", "Take-off roll: distance from the centreline", "ft", -READING.rollCentreline.m / FT, READING.rollCentreline.m / FT, 0);
  const vy = new Band("takeoff/vy", "PA.IV.A.S11, S13", "acs", "Climb: airspeed from VY (POH fig. 5-7), +10/-5 kt, to a safe maneuvering altitude", "kt", -5, 10, 0);
  const track = new Band("takeoff/track", "PA.IV.A.S14", "reading", "Climb-out: distance from the extended centreline", "ft", -READING.climbTrack.m / FT, READING.climbTrack.m / FT, 0);
  let liftoff = null, airTicks = 0, established = false, turned = false;
  t.update = (s) => {
    if (t.status === "done") return;
    if (t.status === "waiting") { if (s.contacts > 0 && s.throttle >= 0.5 && s.ground_speed > 1) { t.status = "active"; t.start = s.tick; t.phase = "take-off roll"; } else return; }
    if (!liftoff) {
      if (s.contacts > 0) { roll.add(s.tick, ft(s.runway_across)); airTicks = 0; }
      else if (++airTicks >= HZ / 2) { liftoff = { tick: s.tick - airTicks + 1, ias: s.indicated_airspeed }; t.phase = "climb"; }
      if (!liftoff && s.contacts > 0) return;
    }
    if (!liftoff) return;
    const h = s.height_above_runway - ctx.h0, dv = kt(s.indicated_airspeed) - vyAt(s.pressure_altitude);
    if (!established && dv >= -5) established = true;
    if (established) vy.add(s.tick, dv);
    if (!turned && Math.abs(wrap(s.heading - ctx.runway.heading)) > 15 * DEG) turned = true;
    if (!turned) track.add(s.tick, ft(s.runway_across));
    if (h >= safe) { t.status = "done"; t.end = s.tick; t.phase = "done"; }
  };
  t.cue = (s) => [{ label: "VY", unit: "kt", now: kt(s.indicated_airspeed), lo: vyAt(s.pressure_altitude) - 5, hi: vyAt(s.pressure_altitude) + 10 }];
  t.criteria = () => [
    roll.out(),
    report("takeoff/liftoff", "PA.IV.A.S9", "Lift-off airspeed (the handbook's rotation speed is not among docs/sources)", "kt", liftoff ? kt(liftoff.ias) : null, liftoff?.tick ?? -1),
    vy.out(liftoff && !established ? "Never reached VY -5 kt before the safe altitude." : null),
    track.out(),
  ];
  return t;
}

/** The legs of a rectangular pattern, by heading against the runway and position: in order. */
const LEGS = ["upwind", "crosswind", "downwind", "base", "final"];
function pattern(p, ctx) {
  const t = { kind: "pattern", acs: "PA.III.B", title: "Traffic pattern", status: "waiting", start: -1, end: -1, phase: "" };
  const side = p.side ?? -1, tpa = (p.altitudeFt ?? 1000) * FT, speed = p.downwindKias ?? 90, rw = ctx.runway;
  const alt = new Band("pattern/altitude", "PA.III.B.S5", "acs", `Downwind: pattern altitude ${p.altitudeFt ?? 1000} ft above the field, ±100 ft`, "ft", -100, 100, 0);
  const ias = new Band("pattern/airspeed", "PA.III.B.S5", "acs", `Downwind: airspeed ${speed} kt ±10 (the evaluator's)`, "kt", speed - 10, speed + 10, speed);
  const legs = [];
  let leg = -1, level = false, abeam = false, wide = { sum: 0, n: 0 }, firstAir = -1;
  t.update = (s) => {
    if (t.status === "done") return;
    if (t.status === "waiting") { if (airborne(s) && s.height_above_runway - ctx.h0 > 50 * FT) { t.status = "active"; t.start = s.tick; leg = 0; legs.push(["upwind", s.tick]); firstAir = s.tick; } else return; }
    const rel = wrap(s.heading - rw.heading), out = side * s.runway_across, h = s.height_above_runway - ctx.h0;
    const near = (a, b, tol) => Math.abs(wrap(a - b)) < tol;
    let next = leg;
    if (leg === 0 && near(rel, side * PI / 2, 45 * DEG)) next = 1;
    else if (leg === 1 && near(rel, PI, 30 * DEG) && out > 300) next = 2;
    else if (leg === 2 && near(rel, -side * PI / 2, 45 * DEG) && s.runway_along < 0) next = 3;
    else if (leg === 3 && near(rel, 0, 30 * DEG) && Math.abs(s.runway_across) < 300) next = 4;
    if (next !== leg) { leg = next; legs.push([LEGS[leg], s.tick]); }
    t.phase = LEGS[leg];
    if (leg === 2 && !abeam) {
      if (s.runway_along < rw.aim) abeam = true;
      else {
        wide.sum += out; wide.n++;
        if (!level && h >= tpa - 100 * FT) level = true;
        if (level) { alt.add(s.tick, ft(h - tpa)); ias.add(s.tick, kt(s.indicated_airspeed)); }
      }
    }
    if (leg === 4 || s.touchdown === 1 && s.touchdown_time * HZ > firstAir) { t.status = "done"; t.end = s.tick; }
  };
  t.cue = (s) => [{ label: "ALT", unit: "ft", now: ft(s.height_above_runway - ctx.h0), lo: ft(tpa) - 100, hi: ft(tpa) + 100 }, { label: "IAS", unit: "kt", now: kt(s.indicated_airspeed), lo: speed - 10, hi: speed + 10 }];
  t.criteria = () => {
    const order = legs.map((l) => l[0]).join(" ");
    return [
      check("pattern/legs", "PA.III.B.S2", "acs", "Legs flown in order: upwind, crosswind, downwind, base, final", order === LEGS.join(" "), legs.length ? legs[legs.length - 1][1] : -1, `Flown: ${order || "none"}.`),
      alt.out(legs.length > 2 && !level ? "Never reached pattern altitude on the downwind leg." : null),
      ias.out(),
      report("pattern/spacing", "PA.III.B.S6", "Downwind: mean distance from the runway (no other traffic in this flight: spacing not assessed)", "ft", wide.n ? ft(wide.sum / wide.n) : null),
    ];
  };
  return t;
}

function landing(p, ctx) {
  const short = p.short === true, acs = short ? "PA.IV.F" : "PA.IV.B", within = short ? 200 : 400, rw = ctx.runway, aim = p.aim ?? rw.aim;
  const t = { kind: short ? "shortField" : "landing", acs, title: short ? "Short-field approach and landing" : "Normal approach and landing", status: "waiting", start: -1, end: -1, phase: "" };
  const vapp = p.approachKias ?? 65;
  const ias = new Band(`${t.kind}/airspeed`, `${acs}.S7`, "acs", `Final, 500 to 50 ft: approach airspeed ${vapp} kt +10/-5 (the evaluator's)`, "kt", vapp - 5, vapp + 10, vapp);
  let armed = false, air = -1, td = null, stopTick = -1, flare = null;
  t.update = (s) => {
    if (t.status === "done") return;
    if (airborne(s)) { if (air < 0) air = s.tick; } else if (!td && air >= 0 && s.touchdown !== 1) air = -1;
    const h = s.height_above_runway - ctx.h0, onFinal = Math.abs(wrap(s.heading - rw.heading)) < 30 * DEG && Math.abs(s.runway_across) < 300 && s.runway_along < aim;
    if (!armed && airborne(s) && onFinal && h < 700 * FT && h > 0) { armed = true; t.status = "active"; t.start = s.tick; }
    if (!armed) return;
    t.phase = td ? "rollout" : h > 50 * FT ? "final" : "round-out";
    if (!td && onFinal && h <= 500 * FT && h >= 50 * FT) ias.add(s.tick, kt(s.indicated_airspeed));
    if (!td && !flare && h < 15 * FT && airborne(s)) flare = { tick: s.tick, along: s.runway_along };
    // The touchdown record (core: the first contact after a second in the air) that this approach made.
    if (!td && s.touchdown === 1 && s.touchdown_time * HZ >= t.start) {
      td = { tick: Math.round(s.touchdown_time * HZ), along: s.touchdown_along, across: s.touchdown_across, sink: s.touchdown_sink_rate, drift: s.touchdown_drift, crab: s.touchdown_crab, pitch: s.touchdown_pitch, first: s.first };
    }
    if (td && stopTick < 0 && (s.ground_speed < 1 || s.tick - td.tick > 20 * HZ)) { stopTick = s.tick; t.status = "done"; t.end = s.tick; }
  };
  t.cue = (s) => [{ label: "IAS", unit: "kt", now: kt(s.indicated_airspeed), lo: vapp - 5, hi: vapp + 10 }];
  t.criteria = () => {
    const at = td?.tick ?? -1, v = (f) => (td ? f(td) : null);
    return [
      ias.out(),
      single(`${t.kind}/point`, `${acs}.S10`, "acs", `Touchdown within ${within} ft beyond or on the specified point (${Math.round(ft(aim))} ft past the threshold)`, "ft", v((d) => ft(d.along - aim)), at, 0, within, 0),
      check(`${t.kind}/runway`, `${acs}.S10`, "acs", "Touchdown on the runway", td ? td.along >= 0 && td.along <= rw.length && Math.abs(td.across) <= rw.width / 2 : false, at, td ? null : "No touchdown."),
      single(`${t.kind}/centreline`, `${acs}.S10`, "reading", "Touchdown over the centreline (between the main wheels)", "ft", v((d) => ft(d.across)), at, -READING.centreline.m / FT, READING.centreline.m / FT, 0),
      single(`${t.kind}/drift`, `${acs}.S10`, "reading", "No side drift at touchdown", "kt", v((d) => kt(d.drift)), at, -READING.drift.kt, READING.drift.kt, 0),
      single(`${t.kind}/crab`, `${acs}.S10`, "reading", "Aligned with the runway at touchdown (heading less track)", "deg", v((d) => deg(d.crab)), at, -READING.crab.deg, READING.crab.deg, 0),
      check(`${t.kind}/wheels`, `${acs}.S10`, "reading", "Proper pitch attitude: main wheels first", td ? td.first !== "nose" : false, at, td ? `First: ${td.first} wheel; pitch ${deg(td.pitch).toFixed(1)}°.` : "No touchdown."),
      single(`${t.kind}/sink`, null, "reading", "Sink rate at touchdown (gradsim's, not the ACS's)", "fpm", v((d) => fpm(d.sink)), at, null, READING.sink.fpm),
      report(`${t.kind}/float`, short ? `${acs}.S10` : null, "Float: from 15 ft above the runway to touchdown", "ft", td && flare ? ft(td.along - flare.along) : null, flare?.tick ?? -1),
    ];
  };
  return t;
}

function goAround(p, ctx) {
  const t = { kind: "goAround", acs: "PA.IV.N", title: "Go-around / rejected landing", status: "waiting", start: -1, end: -1, phase: "" };
  const rw = ctx.runway, safe = (p.safeAltitudeFt ?? 500) * FT;
  const vy = new Band("goAround/vy", "PA.IV.N.S4, S7", "acs", "Climb: airspeed from VY, +10/-5 kt, to a safe maneuvering altitude", "kt", -5, 10, 0);
  let armed = false, low = Infinity, decision = null, full = null, flapMax = 0, retract = null, established = false, minH = Infinity;
  t.update = (s) => {
    if (t.status === "done") return;
    const h = s.height_above_runway - ctx.h0, onFinal = Math.abs(wrap(s.heading - rw.heading)) < 30 * DEG && Math.abs(s.runway_across) < 300;
    if (!armed) { if (airborne(s) && onFinal && h < 500 * FT && s.runway_along < rw.length) { armed = true; t.status = "active"; t.start = s.tick; t.phase = "approach"; } else return; }
    if (!decision) {
      low = Math.min(low, s.throttle);
      if (s.throttle - low >= 0.25) { decision = { tick: s.tick, h, touched: s.touchdown === 1 && s.touchdown_time * HZ >= t.start }; t.phase = "go-around"; flapMax = s.flap_left; }
      return;
    }
    minH = Math.min(minH, h);
    if (!full && s.throttle >= 0.95) full = s.tick;
    if (!retract && s.flap_left > flapMax) flapMax = s.flap_left;
    if (!retract && s.flap_left < flapMax - 0.5) retract = { tick: s.tick, vs: s.vertical_speed };
    const dv = kt(s.indicated_airspeed) - vyAt(s.pressure_altitude);
    if (!established && dv >= -5) established = true;
    if (established) vy.add(s.tick, dv);
    if (h >= safe) { t.status = "done"; t.end = s.tick; t.phase = "done"; }
  };
  t.cue = (s) => [{ label: "VY", unit: "kt", now: kt(s.indicated_airspeed), lo: vyAt(s.pressure_altitude) - 5, hi: vyAt(s.pressure_altitude) + 10 }];
  t.criteria = () => [
    check("goAround/decision", "PA.IV.N.S3", "acs", "The approach discontinued before touching down", decision ? !decision.touched : false, decision?.tick ?? -1, decision ? `Decision at ${Math.round(ft(decision.h))} ft above the runway.` : "No go-around was flown."),
    single("goAround/power", "PA.IV.N.S4", "reading", "Takeoff power immediately: seconds from first advancing the throttle to full", "s", decision && full ? (full - decision.tick) / HZ : null, full ?? -1, null, READING.immediately.s),
    retract ? single("goAround/configure", "PA.IV.N.S5", "acs", "Flaps retracted only after a positive rate of climb: vertical speed when they began to move", "fpm", fpm(retract.vs), retract.tick, 0, null)
      : report("goAround/configure", "PA.IV.N.S5", "Flaps not retracted before the safe altitude", "", null),
    vy.out(decision && !established ? "Never reached VY -5 kt before the safe altitude." : null),
    report("goAround/lowest", "PA.IV.N.S4", "Lowest height after the decision", "ft", Number.isFinite(minH) ? ft(minH) : null),
  ];
  return t;
}

function steepTurn(p) {
  const dir = p.direction === "right" ? 1 : -1;
  const t = { kind: "steepTurn", acs: "PA.V.A", title: `Steep turn, ${dir > 0 ? "right" : "left"}`, status: "waiting", start: -1, end: -1, phase: "wings level", direction: dir };
  let ref = null, entry = null, turned = 0, prev = 0, bankFrom = false, rollout = null, maxBall = 0, maxSlip = 0, startRoll = 0;
  let alt = null, ias = null;
  const bank = new Band("steepTurn/bank", "PA.V.A.S5", "acs", "Bank 45° ±5°", "deg", 40, 50, 45);
  t.update = (s) => {
    if (t.status === "done") return;
    const r = s.roll;
    if (t.status === "waiting") {
      if (Math.abs(r) < 5 * DEG) ref = { tick: s.tick, alt: s.altitude_msl, hdg: s.heading, ias: s.indicated_airspeed, cas: s.calibrated_airspeed };
      if (Math.abs(r) >= 30 * DEG && ref) {
        t.status = "active"; t.start = s.tick; entry = ref; prev = s.heading; startRoll = r; t.phase = "turning";
        alt = new Band("steepTurn/altitude", "PA.V.A.S5", "acs", `Entry altitude ±100 ft (${Math.round(ft(entry.alt))} ft)`, "ft", -100, 100, 0);
        ias = new Band("steepTurn/airspeed", "PA.V.A.S5", "acs", `Entry airspeed ±10 kt (${Math.round(kt(entry.ias))} kt)`, "kt", -10, 10, 0);
        // The roll-in from wings level counts: from the last wings-level tick.
      } else return;
    }
    turned += wrap(s.heading - prev); prev = s.heading;
    const done = Math.abs(turned);
    alt.add(s.tick, ft(s.altitude_msl - entry.alt)); ias.add(s.tick, kt(s.indicated_airspeed - entry.ias));
    if (!bankFrom && Math.abs(r) >= 40 * DEG) bankFrom = true;
    if (bankFrom && done < 320 * DEG) bank.add(s.tick, deg(Math.abs(r)));
    if (airborne(s) && s.agl > 15) { maxBall = Math.max(maxBall, Math.abs(s.specific_force_y)); maxSlip = Math.max(maxSlip, Math.abs(s.beta)); }
    if (done >= 300 * DEG && Math.abs(r) < 5 * DEG) { rollout = { tick: s.tick, hdg: s.heading, turned: done }; t.status = "done"; t.end = s.tick; t.phase = "done"; }
    else t.phase = done >= 300 * DEG ? "rolling out" : "turning";
  };
  t.cue = (s) => entry ? [
    { label: "BANK", unit: "°", now: deg(Math.abs(s.roll)), lo: 40, hi: 50 },
    { label: "ALT", unit: "ft", now: ft(s.altitude_msl), lo: ft(entry.alt) - 100, hi: ft(entry.alt) + 100 },
    { label: "IAS", unit: "kt", now: kt(s.indicated_airspeed), lo: kt(entry.ias) - 10, hi: kt(entry.ias) + 10 },
    { label: "TURNED", unit: "°", now: deg(Math.abs(turned)), lo: 350, hi: 370 },
  ] : [{ label: "BANK", unit: "°", now: deg(Math.abs(s.roll)), lo: 40, hi: 50 }];
  t.criteria = () => [
    single("steepTurn/entrySpeed", "PA.V.A.S2", "acs", `Entry airspeed not above VA (${C172.va} KCAS, ${C172.vaSource})`, "kt", entry ? kt(entry.cas) : null, entry?.tick ?? -1, null, C172.va),
    check("steepTurn/direction", "PA.V.A.S3, S4", "acs", `Turn to the ${dir > 0 ? "right" : "left"}, as specified`, entry ? (startRoll > 0 ? 1 : -1) === dir : false, t.start),
    bank.out(entry && !bankFrom ? "Bank never reached 40°." : null),
    alt ? alt.out() : single("steepTurn/altitude", "PA.V.A.S5", "acs", "Entry altitude ±100 ft", "ft", null, -1, -100, 100),
    ias ? ias.out() : single("steepTurn/airspeed", "PA.V.A.S5", "acs", "Entry airspeed ±10 kt", "kt", null, -1, -10, 10),
    single("steepTurn/rollout", "PA.V.A.S5", "acs", "Roll out on the entry heading ±10°", "deg", rollout ? deg(wrap(rollout.hdg - entry.hdg)) : null, rollout?.tick ?? -1, -10, 10, 0, rollout ? null : "Not rolled out."),
    report("steepTurn/turned", "PA.V.A.S3", "Heading change at roll-out (a 360° turn)", "deg", rollout ? deg(rollout.turned) : null, rollout?.tick ?? -1),
    report("steepTurn/slip", "PA.V.A.S3", "Coordination: largest sideslip", "deg", entry ? deg(maxSlip) : null, -1, `Largest lateral specific force ${maxBall.toFixed(2)} m/s².`),
  ];
  return t;
}

/** The evaluator's specification at a task's start: altitude to the nearest 100 ft, heading to the nearest 10°. */
function specify(s) {
  const altFt = Math.round(ft(s.altitude_msl) / 100) * 100;
  let hdg = Math.round(deg(s.heading) / 10) * 10; if (hdg >= 360) hdg -= 360;
  return { altFt, hdgDeg: hdg === 0 ? 360 : hdg, hdg: hdg * DEG };
}

function slowFlight(p) {
  const t = { kind: "slowFlight", acs: "PA.VII.A", title: "Maneuvering during slow flight", status: "waiting", start: -1, end: -1, phase: "slow down" };
  const v = p.airspeedKias ?? 55, hold = (p.holdSeconds ?? 30) * HZ;
  let spec = null, inBand = 0, from = -1, minAgl = Infinity, minAglTick = -1, horn = { ticks: 0, first: -1 };
  let alt, hdg, ias, bank;
  t.update = (s, ctx, first) => {
    if (t.status === "done") return;
    if (t.status === "waiting") {
      t.status = "active"; t.start = s.tick; spec = specify(s);
      alt = new Band("slowFlight/altitude", "PA.VII.A.S5", "acs", `Specified altitude ${spec.altFt} ft ±100`, "ft", spec.altFt - 100, spec.altFt + 100, spec.altFt);
      hdg = new Band("slowFlight/heading", "PA.VII.A.S5", "acs", `Specified heading ${String(spec.hdgDeg).padStart(3, "0")}° ±10°`, "deg", -10, 10, 0);
      ias = new Band("slowFlight/airspeed", "PA.VII.A.S5", "acs", `Airspeed ${v} kt +10/-0 (the evaluator's: just above the stall warning)`, "kt", v, v + 10, v);
      bank = new Band("slowFlight/bank", "PA.VII.A.S5", "acs", "Specified bank 0° ±10°", "deg", -10, 10, 0);
    }
    if (s.agl < minAgl) { minAgl = s.agl; minAglTick = s.tick; }
    const k = kt(s.indicated_airspeed);
    if (from < 0) {
      inBand = k >= v && k <= v + 10 ? inBand + 1 : 0;
      if (inBand >= READING.established.s * HZ) { from = s.tick; t.phase = "hold"; } else return;
    }
    alt.add(s.tick, ft(s.altitude_msl)); hdg.add(s.tick, deg(wrap(s.heading - spec.hdg))); ias.add(s.tick, k); bank.add(s.tick, deg(s.roll));
    if (s.stall_warning > 0) { horn.ticks++; if (horn.first < 0) horn.first = s.tick; }
    if (s.tick - from >= hold) { t.status = "done"; t.end = s.tick; t.phase = "done"; }
  };
  t.cue = (s) => spec ? [
    { label: "IAS", unit: "kt", now: kt(s.indicated_airspeed), lo: v, hi: v + 10 },
    { label: "ALT", unit: "ft", now: ft(s.altitude_msl), lo: spec.altFt - 100, hi: spec.altFt + 100 },
    { label: "HDG", unit: "°", now: deg(wrap(s.heading - spec.hdg)), lo: -10, hi: 10, show: spec.hdgDeg },
  ] : [];
  t.spec = () => spec;
  t.criteria = () => [
    single("slowFlight/agl", "PA.VII.A.S2", "acs", "Completed no lower than 1,500 ft above the ground", "ft", Number.isFinite(minAgl) ? ft(minAgl) : null, minAglTick, 1500, null),
    alt ? alt.out() : single("slowFlight/altitude", "PA.VII.A.S5", "acs", "Specified altitude ±100 ft", "ft", null, -1, -100, 100),
    hdg ? hdg.out() : single("slowFlight/heading", "PA.VII.A.S5", "acs", "Specified heading ±10°", "deg", null, -1, -10, 10),
    ias ? ias.out(from < 0 ? `Never held ${v} to ${v + 10} kt for ${READING.established.s} s.` : null) : single("slowFlight/airspeed", "PA.VII.A.S5", "acs", "Airspeed +10/-0 kt", "kt", null, -1, v, v + 10),
    bank ? bank.out() : single("slowFlight/bank", "PA.VII.A.S5", "acs", "Specified bank ±10°", "deg", null, -1, -10, 10),
    single("slowFlight/warning", "PA.VII.A.S4", "acs", "No stall warning: seconds the horn sounded", "s", from < 0 ? null : horn.ticks / HZ, horn.first, null, 0),
  ];
  return t;
}

function stall(p, powerOn) {
  const acs = powerOn ? "PA.VII.C" : "PA.VII.B";
  const t = { kind: powerOn ? "powerOnStall" : "powerOffStall", acs, title: powerOn ? "Power-on stall" : "Power-off stall", status: "waiting", start: -1, end: -1, phase: "configure" };
  let spec = null, minAgl = Infinity, minAglTick = -1, warned = -1, full = null, unstalled = null, maxAfter = -Infinity, done = null, lowest = Infinity, hdg = null;
  t.update = (s) => {
    if (t.status === "done") return;
    if (t.status === "waiting") {
      t.status = "active"; t.start = s.tick; spec = specify(s);
      hdg = new Band(`${t.kind}/heading`, `${acs}.S6`, "acs", `Specified heading ${String(spec.hdgDeg).padStart(3, "0")}° ±10° while inducing the stall`, "deg", -10, 10, 0);
    }
    if (s.agl < minAgl) { minAgl = s.agl; minAglTick = s.tick; }
    if (!full) {
      if (warned < 0 && s.stall_warning > 0) { warned = s.tick; t.phase = "inducing"; }
      if (warned >= 0) hdg.add(s.tick, deg(wrap(s.heading - spec.hdg)));
      if (s.buffet >= READING.fullStall.buffet) { full = { tick: s.tick, alt: s.altitude_msl, flaps: s.flap_left, throttle: s.throttle }; t.phase = "recover"; }
      return;
    }
    lowest = Math.min(lowest, s.altitude_msl);
    if (!unstalled && s.buffet < READING.unstalled.buffet) unstalled = s.tick;
    if (unstalled) {
      maxAfter = Math.max(maxAfter, kt(s.indicated_airspeed) - vyAt(s.pressure_altitude));
      if (!done && kt(s.indicated_airspeed) >= vyAt(s.pressure_altitude) - 5) { done = s.tick; t.status = "done"; t.end = s.tick; t.phase = "done"; }
      else if (s.tick - unstalled > 60 * HZ) { t.status = "done"; t.end = s.tick; t.phase = "done"; }
    }
  };
  t.cue = (s) => spec ? [
    { label: "HDG", unit: "°", now: deg(wrap(s.heading - spec.hdg)), lo: -10, hi: 10, show: spec.hdgDeg },
    { label: "AGL", unit: "ft", now: ft(s.agl), lo: 1500, hi: Infinity },
  ] : [];
  t.spec = () => spec;
  const config = powerOn
    ? () => [
      single(`${t.kind}/power`, `${acs}.S4`, "acs", `Power as assigned (throttle at least ${Math.round((p.throttle ?? 0.9) * 100)} %, no less than 65 % power)`, "%", full ? full.throttle * 100 : null, full?.tick ?? -1, (p.throttle ?? 0.9) * 100, null),
      single(`${t.kind}/flaps`, `${acs}.S3`, "acs", `Take-off or departure configuration: flaps ${p.flapsMaxDeg ?? 10}° or less (the evaluator's)`, "deg", full ? full.flaps : null, full?.tick ?? -1, null, (p.flapsMaxDeg ?? 10) + 0.5),
    ]
    : () => [
      single(`${t.kind}/flaps`, `${acs}.S3`, "acs", `Approach or landing configuration: flaps at least ${p.flapsMinDeg ?? 10}° (the evaluator's)`, "deg", full ? full.flaps : null, full?.tick ?? -1, (p.flapsMinDeg ?? 10) - 0.5, null),
      single(`${t.kind}/power`, `${acs}.S3`, "acs", "Power off: throttle closed (5 % or less)", "%", full ? full.throttle * 100 : null, full?.tick ?? -1, null, 5),
    ];
  t.criteria = () => [
    single(`${t.kind}/agl`, `${acs}.S2`, "acs", "Completed no lower than 1,500 ft above the ground", "ft", Number.isFinite(minAgl) ? ft(minAgl) : null, minAglTick, 1500, null),
    ...config(),
    hdg ? hdg.out(warned < 0 ? "The stall warning never sounded." : null) : single(`${t.kind}/heading`, `${acs}.S6`, "acs", "Specified heading ±10°", "deg", null, -1, -10, 10),
    check(`${t.kind}/fullstall`, `${acs}.S7`, "reading", "A full stall occurred", !!full, full?.tick ?? -1),
    single(`${t.kind}/promptly`, `${acs}.S7`, "reading", "Recovered promptly: seconds from the full stall to the wing unstalled", "s", full && unstalled ? (unstalled - full.tick) / HZ : null, unstalled ?? -1, null, READING.promptly.s),
    check(`${t.kind}/accelerate`, `${acs}.S9`, "acs", "Accelerated to VY (within 5 kt) after the recovery", !!done, done ?? -1, unstalled && Number.isFinite(maxAfter) ? `Best airspeed after the recovery: VY ${maxAfter >= 0 ? "+" : ""}${maxAfter.toFixed(0)} kt.` : null),
    report(`${t.kind}/altitudeLost`, `${acs}.S8`, "Altitude lost from the full stall", "ft", full && Number.isFinite(lowest) ? ft(full.alt - lowest) : null),
  ];
  return t;
}

function emergencyApproach(p, ctx) {
  const t = { kind: "emergencyApproach", acs: "PA.IX.B", title: "Emergency approach and landing", status: "waiting", start: -1, end: -1, phase: "" };
  const rw = ctx.runway, vg = p.glideKias ?? C172.bestGlide;
  const glide = new Band("emergencyApproach/glide", "PA.IX.B.S1", "acs", `Best glide ${vg} kt ±10 (${C172.bestGlideSource})`, "kt", vg - 10, vg + 10, vg);
  let failed = -1, configured = false, td = null;
  t.update = (s) => {
    if (t.status === "done") return;
    if (failed < 0) { if (airborne(s) && s.engine_running === 0) { failed = s.tick; t.status = "active"; t.start = s.tick; t.phase = "glide"; } else return; }
    if (!configured && (s.flap_left > 1 || s.agl < 500 * FT)) { configured = true; t.phase = "landing"; }
    if (!configured && s.tick - failed >= READING.glideFrom.s * HZ) glide.add(s.tick, kt(s.indicated_airspeed));
    if (!td && s.touchdown === 1 && s.touchdown_time * HZ >= failed) td = { tick: Math.round(s.touchdown_time * HZ), along: s.touchdown_along, across: s.touchdown_across };
    if (td && (s.ground_speed < 1 || s.tick - td.tick > 20 * HZ)) { t.status = "done"; t.end = s.tick; t.phase = "done"; }
  };
  t.cue = (s) => [{ label: "IAS", unit: "kt", now: kt(s.indicated_airspeed), lo: vg - 10, hi: vg + 10 }];
  t.criteria = () => [
    glide.out(),
    check("emergencyApproach/field", "PA.IX.B.S4", "acs", "Reached the selected landing area: touchdown on the runway", td ? td.along >= 0 && td.along <= rw.length && Math.abs(td.across) <= rw.width / 2 : false, td?.tick ?? -1,
      td ? `Touchdown ${Math.round(ft(td.along))} ft past the threshold, ${Math.round(ft(Math.abs(td.across)))} ft ${td.across >= 0 ? "right" : "left"} of the centreline.` : "No touchdown."),
  ];
  return t;
}

const MAKERS = { takeoff, pattern, landing, shortField: (p, c) => landing({ ...p, short: true }, c), goAround, steepTurn, slowFlight,
  powerOffStall: (p) => stall(p, false), powerOnStall: (p) => stall(p, true), emergencyApproach };
export const TASK_KINDS = Object.keys(MAKERS);

// ---- The mission ------------------------------------------------------------------------------------------------------

/**
 * A scorer for `mission` (missions.js): `tasks` [{ kind, ...params, concurrent? }], `runway` { heading (deg true),
 * length, width (m), aim (m) }. Tasks run in order: each starts receiving ticks when the one before it is done, unless
 * it is `concurrent` (it receives every tick from the start, and finds its own beginning).
 */
export function createScorer(mission) {
  const rw = mission.runway ?? { heading: 0, length: 0, width: 0, aim: 0 };
  const ctx = { runway: { heading: rw.heading * DEG, length: rw.length, width: rw.width, aim: rw.aim }, h0: 0 };
  const tasks = mission.tasks.map((p) => { const t = MAKERS[p.kind](p, ctx); t.concurrent = !!p.concurrent; return t; });
  let started = false, last = null, crash = null, ticks = 0;
  const gate = (i) => tasks[i].concurrent || i === 0 || tasks[i - 1].status === "done";
  return {
    mission,
    tasks,
    push(s) {
      if (!started) { started = true; ctx.h0 = s.contacts > 0 ? s.height_above_runway : 0; }
      ticks++; last = s;
      if (s.status !== 0 && !crash) crash = { tick: s.tick, status: s.status };
      if (crash) return;
      for (let i = 0; i < tasks.length; i++) if (gate(i)) tasks[i].update(s, ctx);
    },
    /** What is being asked now, for the in-flight guidance: the first task not done, its phase and its cues. */
    now(s = last) {
      const i = tasks.findIndex((t) => t.status !== "done");
      if (i < 0 || !s) return { index: -1, done: true };
      const t = tasks[i];
      return { index: i, done: false, kind: t.kind, title: t.title, acs: t.acs, phase: t.phase, status: t.status, cues: t.cue(s), spec: t.spec?.() ?? null };
    },
    get done() { return tasks.every((t) => t.status === "done") || !!crash; },
    result() { return resultOf(mission, tasks, crash, last); },
  };
}

function resultOf(mission, tasks, crash, last) {
  const out = tasks.map((t) => {
    const criteria = t.criteria();
    const graded = criteria.filter((c) => c.pass !== null);
    const status = t.status !== "done" ? "incomplete" : graded.every((c) => c.pass) ? "pass" : "fail";
    return { kind: t.kind, acs: t.acs, title: t.title, status, start: t.start, end: t.end, criteria };
  });
  const graded = out.flatMap((t) => t.criteria).filter((c) => c.pass !== null);
  return {
    format: "gradsim-checkride-result-1",
    scorer: SCORER_VERSION,
    mission: mission.id, missionVersion: mission.version,
    ticks: last ? last.tick : 0,
    crash: crash ? { tick: crash.tick, status: crash.status } : null,
    pass: !crash && out.every((t) => t.status === "pass"),
    passed: graded.filter((c) => c.pass).length, graded: graded.length,
    tasks: out,
  };
}

/** Every criterion that failed, with the instant of its worst excursion: the debrief's list of deviations. */
export function deviations(result) {
  const list = [];
  for (const [ti, t] of result.tasks.entries()) for (const c of t.criteria) if (c.pass === false) list.push({ task: ti, title: t.title, id: c.id, acs: c.acs, label: c.label, tick: c.worst?.tick ?? c.firstOut ?? t.start, value: c.worst?.value ?? c.value, unit: c.unit, by: c.worst?.by ?? null });
  return list.sort((a, b) => a.tick - b.tick);
}

/** The canonical text of a result: what the digest is of. JSON with the keys in the order built above. */
export const canonical = (result) => JSON.stringify(result);

/** SHA-256 of the canonical result, hex. WebCrypto: browsers (secure contexts), workers and Node. */
export async function digest(result) {
  const bytes = new TextEncoder().encode(canonical(result));
  const h = new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", bytes));
  return [...h].map((b) => b.toString(16).padStart(2, "0")).join("");
}
