// "What would have fixed it": for a criterion the pilot failed, the nearest flight that passes it, said the way an
// instructor would say it. The correction is a few numbers a pilot can fly: a pitch attitude held a few degrees higher
// through part of the manoeuvre, a flare begun some tenths of a second earlier, some hundred rpm more in the turn's
// second half, a degree of bank (core/src/c172/coach.rs: `hold` and `lead` shapes; the control is the pilot's own
// plus a steady hand's law on the difference). The core flies the stretch on dual numbers and gives the exact
// derivative of everything the scorer measures with respect to each of those numbers; each outer iteration linearises
// the task's constraints there and solves a small minimum-norm problem (smallest and smoothest change, in pilot units).
// A large failure is approached by continuation: the targets are moved part of the way, then the rest, so a 179 ft
// sag is a sequence of small, nearly linear steps. The result is the controls as applied (rounded to the wire's
// thousandths), flown for real from a saved state at the stretch's start, and scored by the same scorer: "fixed" is a
// replayed, rescored verdict, never the linearisation's.
import { parseLog, Replay } from "../sim-host.js";
import { replayAndScore, sampler, traceRow } from "./flight.js";
import { createScorer, digest } from "./scorer.js";
import { FT } from "./acs.js";

/** The coach's outputs (coach::NAMES) by name. */
export const OUT = ["height_above_runway", "runway_along", "runway_across", "vertical_speed", "speed_along", "speed_across", "roll", "pitch", "heading", "true_airspeed", "altitude_msl", "alpha", "crank_speed"];
const O = Object.fromEntries(OUT.map((n, i) => [n, i]));
const NO = OUT.length, K = 8, GRAD = NO, CONTACT = NO + NO * K, APPLIED = CONTACT + 2;
/** Continuous control j (Inputs::CONTINUOUS) is wire column WIRE[j]. */
const WIRE = [0, 1, 2, 3, 4, 5, 6, 8, 9];
const CONTROL = { pitch: 0, roll: 1, yaw: 2, throttle: 4 };
const KT_M = 1852 / 3600, DEG_R = Math.PI / 180, RPM_R = 2 * Math.PI / 60, HZ = 120;

/**
 * The pilot's terms: for each kind of correction, its unit (SI per pilot unit), the most it moves in one iteration,
 * and how it is said. A hold on the stick in pitch is a pitch attitude in degrees, on the stick in roll a bank in
 * degrees, on the throttle crankshaft speed in rpm; a lead is seconds earlier; a hat on the pedals is per cent of travel.
 */
const TERMS = {
  "hold:0": { unit: DEG_R, cap: 3, name: "pitch attitude", symbol: "°", more: "nose-up", less: "nose-down", digits: 1 },
  "hold:1": { unit: DEG_R, cap: 3, name: "bank", symbol: "°", more: "right", less: "left", digits: 1 },
  "hold:4": { unit: RPM_R, cap: 300, name: "power", symbol: " rpm", more: "more", less: "less", digits: 0 },
  "lead:0": { unit: 1, cap: 0.5, name: "timing", symbol: " s", more: "earlier", less: "later", digits: 1 },
  "hat:2": { unit: 0.01, cap: 10, name: "rudder", symbol: "%", more: "right", less: "left", digits: 0 },
};
const termOf = (s) => TERMS[`${s.kind}:${s.control}`];

/** The criteria the coach can work on. */
export const COACHED = [
  "steepTurn/altitude", "steepTurn/airspeed", "steepTurn/rollout",
  "landing/sink", "landing/point", "landing/centreline", "shortField/sink", "shortField/point", "shortField/centreline",
  "pattern/altitude", "pattern/airspeed",
  "slowFlight/altitude", "slowFlight/airspeed", "slowFlight/heading",
  "powerOnStall/promptly", "powerOffStall/promptly",
];

/** The log's controls for every tick from 0 to its end. */
export function perTick(log) {
  const out = new Array(log.end.tick);
  let r = 0;
  for (let t = 0; t < log.end.tick; t++) {
    while (r + 1 < log.rows.length && log.rows[r + 1].tick <= t) r++;
    out[t] = log.rows[r].controls;
  }
  return out;
}

/**
 * `n` hats of `kind` on `control` over [a, b) ticks of the stretch, each falling to zero at its neighbours' centres, the
 * last at full height at the end (a correction there is what moves the last samples graded).
 */
function hats(kind, control, a, b, n) {
  const half = (b - a) / n;
  return Array.from({ length: n }, (_, i) => ({ kind, control, centre: a + half * (i + 1), half }));
}

/**
 * Shapes the search should hardly move: a hold kept for its feedback (the bank as the pilot flew it, while the
 * attitude and power are corrected), its change costing ten times as much. In the downwind an unconstrained bank
 * turned the corrected flight onto base early.
 */
const stiff = (shapes) => shapes.map((s) => ({ ...s, stiff: 10 }));

/** ISA density ratio at `feet` (troposphere). */
const isaDensityRatio = (feet) => Math.pow(1 - 6.8756e-6 * feet, 4.2559);
const wrapAngle = (x) => Math.atan2(Math.sin(x), Math.cos(x));

/**
 * A band criterion's constraint: the coach output it is measured on and its scale (SI per display unit). The
 * reference is recovered from the uncorrected flight: at the band's worst tick the value was ref + worst.
 */
function bandOf(task, c) {
  const what = c.id.split("/")[1];
  if (what === "altitude") return { out: task.kind === "pattern" ? O.height_above_runway : O.altitude_msl, scale: FT };
  // Indicated airspeed through true: the ratio from the ISA density at the band's height (a knot is about 1.05 kt TAS at 3,000 ft).
  if (what === "airspeed") return { out: O.true_airspeed, scale: null };
  if (what === "heading") return { out: O.heading, scale: DEG_R, wrap: true };
  if (what === "bank") return { out: O.roll, scale: DEG_R };
  return null;
}
function bandConstraint(task, c, margin) {
  const b = bandOf(task, c);
  if (!b || !c.window || !c.worst || c.lo === null || c.hi === null) return null;
  const scaleAt = (track, at) => b.scale ?? KT_M / Math.sqrt(isaDensityRatio(track.at(at(c.worst.tick))[O.altitude_msl] / FT));
  const mid = (c.lo + c.hi) / 2, ref = (track, at) => track.at(at(c.worst.tick))[b.out] - c.worst.value * scaleAt(track, at);
  const within = (m) => (track, at) => [(mid - (c.hi - c.lo) / 2 * (1 - m)) * scaleAt(track, at), (mid + (c.hi - c.lo) / 2 * (1 - m)) * scaleAt(track, at)];
  // A window often opens on reaching the band (the downwind's level-off at 100 ft below pattern altitude, slow flight
  // once established), so its first second sits on the edge by construction: it is held to the band itself.
  const [w0, w1] = c.window, head = Math.min(w1, w0 + HZ);
  return [
    { id: c.id, out: b.out, ticks: [w0, head], wrap: b.wrap, ref, bounds: within(0), exact: true },
    ...(w1 > head ? [{ id: c.id, out: b.out, ticks: [head, w1], wrap: b.wrap, ref, bounds: within(margin) }] : []),
  ];
}

/**
 * The problem for one failed criterion of `result`: the stretch to fly again ([a, b) in ticks of the flight), the
 * shapes (in pilot terms), the constraints the corrected stretch must meet, and what the times are said from. A
 * constraint is { out, ticks: [from, to] (ticks of the flight) or an event ("touchdown", "rollout", "unstalled"),
 * time (the constraint is on the event's time, seconds from tick `from`), ref, lo/hi or bounds(track, at), wrap, sign },
 * in SI, with a margin inside each tolerance (the linearisation and the wire's rounding use some of it). Every graded
 * quantity of the task the correction could move is constrained, not only the failed one: a fix that breaks the
 * bank is no fix.
 */
export function problem(result, id, margin = 0.25, taskIndex = result.tasks.findIndex((t) => t.criteria.some((c) => c.id === id && c.pass === false))) {
  const task = result.tasks[taskIndex];
  const c = task?.criteria.find((x) => x.id === id);
  if (!c || c.pass !== false || !COACHED.includes(id)) return null;
  const done = (q) => ({ ...q, taskIndex, kind: task.kind });
  const crit = (name) => task.criteria.find((x) => x.id === `${task.kind}/${name}`);
  const bands = (names) => names.map((n) => crit(n)).filter(Boolean).flatMap((k) => bandConstraint(task, k, margin) ?? []);
  if (task.kind === "steepTurn") {
    // From the entry to three seconds past the roll-out (a corrected turn may end later): attitude and power.
    const a = task.start, b = task.end + 1 + 3 * HZ, bank = crit("bank"), roll = crit("rollout");
    const cons = bands(["altitude", "airspeed"]);
    // The bank band opens on the tick the bank first reaches 40°, so its first second is held to the band itself.
    if (bank?.window) {
      cons.push({ id: bank.id, out: O.roll, ticks: [bank.window[0], bank.window[0] + HZ], sign: "recorded", ref: 0, lo: 40 * DEG_R, hi: (50 - margin * 5) * DEG_R, exact: true });
      cons.push({ id: bank.id, out: O.roll, ticks: [bank.window[0] + HZ, bank.window[1]], sign: "recorded", ref: 0, lo: (40 + margin * 5) * DEG_R, hi: (50 - margin * 5) * DEG_R });
    }
    if (roll?.worst) {
      // The roll-out: the heading on the entry heading at the tick the wings come within 5° of level (an event that
      // moves with the controls, as the scorer finds it).
      cons.push({ id: roll.id, out: O.heading, ticks: "rollout", near: roll.worst.tick, wrap: true, ref: (track, at) => track.at(at(roll.worst.tick))[O.heading] - roll.worst.value * DEG_R, lo: -(1 - margin) * 10 * DEG_R, hi: (1 - margin) * 10 * DEG_R });
    }
    const turn = b - 3 * HZ - a;
    // The bank is held too: a pilot who adds back pressure in a 45° bank keeps the bank where it was (open loop, the
    // added pull steepens the bank and the turn loses more height, not less: measured on the 179 ft sag).
    return done({ a, b, from: a, said: "into the turn", shapes: [...hats("hold", CONTROL.pitch, 0, turn, 3), ...hats("hold", CONTROL.throttle, 0, turn, 3), ...hats("hold", CONTROL.roll, 0, turn, 2)], constraints: cons, every: 6 });
  }
  if (task.kind === "pattern" || task.kind === "slowFlight") {
    // The graded window and the ten seconds before it: attitude and power (and, for a heading, bank).
    const cons = bands(task.kind === "pattern" ? ["altitude", "airspeed"] : ["altitude", "airspeed", "heading", "bank"]);
    if (!cons.length) return null;
    const w0 = Math.min(...cons.map((k) => k.ticks[0])), w1 = Math.max(...cons.map((k) => k.ticks[1]));
    const a = Math.max(0, w0 - 10 * HZ), b = w1 + 1, n = b - a;
    const shapes = id.endsWith("heading")
      ? [...hats("hold", CONTROL.pitch, 0, n, 3), ...hats("hold", CONTROL.throttle, 0, n, 2), ...hats("hold", CONTROL.roll, 0, n, 3)]
      : [...hats("hold", CONTROL.pitch, 0, n, 3), ...hats("hold", CONTROL.throttle, 0, n, 3), ...stiff(hats("hold", CONTROL.roll, 0, n, 2))];
    return done({ a, b, from: w0, said: task.kind === "pattern" ? "into the downwind" : "into the slow flight", shapes, constraints: cons, every: 12 });
  }
  if (task.kind === "powerOnStall" || task.kind === "powerOffStall") {
    // From the break: the nose lowered sooner and further (pitch attitude), and power. The constraint is the time the
    // wing unstalls, an event: the angle of attack falling back through its value at the recorded recovery.
    const unstalled = c.worst?.tick ?? -1;
    if (unstalled < 0 || !(c.value > 0)) return null;
    // To the acceleration to VY that ends the task, and five seconds more (a corrected recovery may get there later).
    const full = unstalled - Math.round(c.value * HZ), a = full, b = Math.max(unstalled + 3 * HZ, task.end + 5 * HZ);
    const cons = [{ id: c.id, out: O.alpha, ticks: "unstalled", time: true, from: full, level: (track, at) => track.at(at(unstalled))[O.alpha], ref: 0, lo: 0, hi: (c.hi ?? 3) * (1 - margin) }];
    cons.push(...bands(["heading"]).filter((k) => k.ticks[1] > a));
    const n = b - a;
    return done({ a, b, from: full, said: "after the break", shapes: [...hats("hold", CONTROL.pitch, 0, 3 * HZ, 2), ...hats("hold", CONTROL.pitch, 3 * HZ, n, 2), ...hats("hold", CONTROL.throttle, 0, n, 2), ...stiff(hats("hold", CONTROL.roll, 0, n, 2))], constraints: cons });
  }
  // A landing: the last twelve seconds to the touchdown and three after it (so the touchdown may come later).
  const td = c.worst?.tick ?? -1;
  if (td < 0) return null;
  const a = Math.max(0, td - 12 * HZ), b = td + 3 * HZ, n = b - a - 2 * HZ;
  const kind = id.split("/")[1];
  if (kind === "centreline") {
    const lim = (1 - margin) * 1.27;
    return done({ a, b, from: td, said: "before touchdown", shapes: [...hats("hold", CONTROL.roll, 0, n, 4), ...hats("hat", CONTROL.yaw, 0, n, 4)], constraints: [{ id: c.id, out: O.runway_across, ticks: "touchdown", ref: 0, lo: -lim, hi: lim }] });
  }
  // Sink and point: the flare's timing (a lead over the last six seconds), the attitude held, and power.
  const spec = crit("point");
  const cons = [{ id: `${task.kind}/sink`, out: O.vertical_speed, ticks: "touchdown", ref: 0, lo: -(1 - margin) * 510 * FT / 60, hi: 0 }];
  if (spec && Number.isFinite(spec.hi) && spec.worst) {
    const aim = (track, at) => track.at(at(spec.worst.tick))[O.runway_along] - spec.worst.value * FT; // the aim point, from the recorded touchdown
    cons.push({ id: spec.id, out: O.runway_along, ticks: "touchdown", ref: aim, lo: (spec.lo + margin * (spec.hi - spec.lo) / 2) * FT, hi: (spec.hi - margin * (spec.hi - spec.lo) / 2) * FT });
  }
  // Main wheels first: the nose wheel hangs level with them at 4.3 degrees nose up, and the tail skid touches at 12.3.
  cons.push({ id: `${task.kind}/wheels`, out: O.pitch, ticks: "touchdown", ref: 0, lo: 5 * DEG_R, hi: 11 * DEG_R });
  // And no more side drift than the task allows, if the flight itself had none.
  const drift = crit("drift");
  if (drift?.pass) cons.push({ id: drift.id, out: O.speed_across, ticks: "touchdown", ref: 0, lo: (1 - margin) * drift.lo * KT_M, hi: (1 - margin) * drift.hi * KT_M });
  const flare = { kind: "lead", control: CONTROL.pitch, centre: n - 3 * HZ, half: 3 * HZ };
  return done({ a, b, from: td, said: "before touchdown", shapes: [flare, ...hats("hold", CONTROL.pitch, 0, n, 4), ...hats("hold", CONTROL.throttle, 0, n, 3)], constraints: cons });
}

/** The first tick (in the stretch) the wheels touch after being in the air, or -1. */
function touchdown(track) {
  let air = false;
  for (let t = 0; t < track.ticks; t++) {
    const contact = track.at(t)[CONTACT] === 1;
    if (!contact) air = true; else if (air) return t;
  }
  return -1;
}

/** The first tick from `from` with the wings within 5° of level, or -1. */
function level(track, from) {
  for (let t = Math.max(0, from); t < track.ticks; t++) if (Math.abs(track.at(t)[O.roll]) < 5 * DEG_R) return t;
  return -1;
}

/** The first tick from `from` with output `out` below `value`, or -1. */
function below(track, out, value, from) {
  for (let t = Math.max(0, from); t < track.ticks; t++) if (track.at(t)[out] < value) return t;
  return -1;
}

/** Solve the symmetric positive definite system A x = y (small, by Cholesky). */
function solve(A, y) {
  const n = y.length, L = A.map((r) => r.slice());
  for (let j = 0; j < n; j++) {
    for (let k = 0; k < j; k++) L[j][j] -= L[j][k] * L[j][k];
    L[j][j] = Math.sqrt(Math.max(L[j][j], 1e-300));
    for (let i = j + 1; i < n; i++) { for (let k = 0; k < j; k++) L[i][j] -= L[i][k] * L[j][k]; L[i][j] /= L[j][j]; }
  }
  const z = y.slice();
  for (let i = 0; i < n; i++) { for (let k = 0; k < i; k++) z[i] -= L[i][k] * z[k]; z[i] /= L[i][i]; }
  for (let i = n - 1; i >= 0; i--) { for (let k = i + 1; k < n; k++) z[i] -= L[k][i] * z[k]; z[i] /= L[i][i]; }
  return z;
}

/**
 * The size of a correction in pilot units: the mean over the stretch of the squared change of each target (each in
 * its own iteration-cap units, so a degree of attitude and 75 rpm weigh alike), plus the squared differences of
 * neighbouring hats on one control (smoothness: a steady change rather than a wobble). A matrix in c.
 */
function regulariser(shapes, ticks, smooth = 1) {
  const n = shapes.length, M = Array.from({ length: n }, () => new Array(n).fill(0));
  const w = (s, t) => Math.max(0, 1 - Math.abs(t - s.centre) / s.half);
  const unit = shapes.map((s) => (s.stiff ?? 1) / termOf(s).cap);
  for (let t = 0; t < ticks; t++) for (let i = 0; i < n; i++) {
    const wi = w(shapes[i], t); if (!wi) continue;
    for (let j = 0; j < n; j++) if (shapes[j].control === shapes[i].control && shapes[j].kind === shapes[i].kind) M[i][j] += wi * w(shapes[j], t) * unit[i] * unit[j] / ticks;
  }
  for (let i = 0; i + 1 < n; i++) {
    const s = shapes[i], r = shapes[i + 1];
    if (s.control !== r.control || s.kind !== r.kind) continue;
    const k = smooth * unit[i] * unit[i + 1];
    M[i][i] += k; M[i + 1][i + 1] += k; M[i][i + 1] -= k; M[i + 1][i] -= k;
  }
  return M;
}

/** The wire rows a track applied: its nine continuous controls rounded to the wire's thousandths, the rest as flown. */
function appliedRows(rows, track, scale) {
  return rows.map((r, t) => {
    const out = r.slice(), u = track.at(t);
    WIRE.forEach((j, i) => { out[j] = Math.round(u[APPLIED + i] * scale); });
    return out;
  });
}

/**
 * The flight's saved states and per-tick scorer samples, for a coach that starts at a stretch instead of tick 0:
 * { checkpoints: [{ tick, blob }], samples: [scorer sample per tick] }. One replay of the whole flight.
 */
export async function prepare(core, logText, mission, { every = 240 } = {}) {
  const r = await replayAndScore(core, logText, mission, { checkpoint: every, keepSamples: true, yieldEvery: 0, trace: 12 });
  return { checkpoints: r.checkpoints, samples: r.samples, trace: r.trace };
}

/** The session at flight tick `a`: from the latest checkpoint at or before it (or tick 0), then the log's rows. */
function startAt(core, log, a, checkpoints) {
  const replay = new Replay(core, log);
  const cp = (checkpoints ?? []).filter((c) => c.tick <= a).reduce((best, c) => (!best || c.tick > best.tick ? c : best), null);
  if (cp) core.loadState(cp.blob);
  replay.advance(a - core.get("tick"));
  return { state: core.saveState(), from: cp?.tick ?? 0 };
}

/**
 * Search for the nearest passing flight. `core` has the flight's terrain set. Options: `checkpoints` and `samples`
 * (`prepare`'s: the search starts from the saved state nearest the stretch and the scorer resumes from the samples,
 * so nothing before the stretch is flown again; without them the flight is replayed from tick 0), `maxIterations`,
 * `onIteration(i, info)`, `now`, `taskIndex`. Resolves to { fixed, advice (pilot terms), before, after, iterations,
 * seconds, timing, log (the corrected flight's text), result, size, history, ... }.
 */
export async function nearestPass(core, logText, mission, result, id, { maxIterations = 16, onIteration = null, now = () => performance.now(), taskIndex, checkpoints = null, samples = null } = {}) {
  const started = now(), timing = {};
  const p = taskIndex === undefined ? problem(result, id) : problem(result, id, 0.25, taskIndex);
  if (!p) return { fixed: false, reason: "The coach does not work on this criterion (or it passed)." };
  if (!core.coach) return { fixed: false, reason: "This build of the core has no coach (sim_coach)." };
  const log = parseLog(logText), all = perTick(log), scale = core.schema.control_scale ?? 1000;
  const b = Math.min(p.b, log.end.tick), rows = all.slice(p.a, b), n = p.shapes.length;
  // The stretch's start. Track index j is the state after tick a + j, the snapshot of flight tick a + j + 1.
  const start = startAt(core, log, p.a, checkpoints);
  timing.start = (now() - started) / 1000;
  const index = (tick) => Math.min(rows.length - 1, Math.max(0, tick - p.a - 1));
  const units = p.shapes.map((s) => termOf(s).unit), caps = p.shapes.map((s) => termOf(s).cap);
  const M = regulariser(p.shapes, rows.length);
  // A rollout with the derivatives (one an iteration, where the search linearises) or the values alone (the line
  // search's trials: the same flight to the last bit, at a fraction of the cost).
  const cost = { dual: 0, dualSeconds: 0, values: 0, valuesSeconds: 0 };
  const fly = (c, derivatives = true) => {
    const t0 = now();
    core.loadState(start.state);
    const tr = core.coach(rows, p.shapes, c.map((x, i) => x * units[i]), { derivatives });
    const k = derivatives ? "dual" : "values";
    cost[k]++; cost[k + "Seconds"] += (now() - t0) / 1000;
    return tr;
  };
  const first = fly(new Array(n).fill(0));
  const refs = p.constraints.map((k) => (typeof k.ref === "function" ? k.ref(first, index) : k.ref));
  const bounds = p.constraints.map((k) => (k.bounds ? k.bounds(first, index) : [k.lo, k.hi]));
  const levels = p.constraints.map((k) => (typeof k.level === "function" ? k.level(first, index) : null));
  // "recorded": the sign the quantity had in the flight (a left turn's bank is negative; the band is of its size).
  const signs = p.constraints.map((k) => (k.sign === "recorded" ? Math.sign(first.at(index(Math.round((k.ticks[0] + k.ticks[1]) / 2)))[k.out]) || 1 : k.sign ?? 1));
  /** Every constraint sample at a track: [{ g, grad (per pilot unit), lo, hi, t, k }], g measured from its reference. */
  const sample = (track) => {
    const out = [], td = touchdown(track);
    p.constraints.forEach((k, ki) => {
      const ev = typeof k.ticks === "string" ? k.ticks : null;
      const at = ev === "touchdown" ? td : ev === "rollout" ? level(track, index(k.near) - 3 * HZ) : ev === "unstalled" ? below(track, k.out, levels[ki], index(k.from) + 1) : null;
      const ticks = ev ? (at < 0 ? [] : [at]) : range(index(k.ticks[0]), index(k.ticks[1]) + 1, p.every ?? 1);
      if (!ev && !ticks.includes(index(k.ticks[1]))) ticks.push(index(k.ticks[1]));
      const sign = signs[ki], [lo, hi] = bounds[ki];
      for (const t of ticks) {
        const row = track.at(t), prev = track.at(Math.max(0, t - 1));
        let g = sign * row[k.out] - refs[ki];
        if (k.wrap) g = wrapAngle(g);
        let grad = Array.from({ length: n }, (_, i) => sign * row[GRAD + k.out * K + i] * units[i]);
        if (ev) {
          // The event moves with the controls: its time by -(de/dc) / (de/dt), e the height (a touchdown), the bank's
          // size less 5° (a roll-out) or the angle of attack (unstalled); a value read there moves by its rate times that.
          const e = ev === "touchdown" ? O.height_above_runway : ev === "rollout" ? O.roll : O.alpha;
          const es = ev === "rollout" ? Math.sign(prev[O.roll]) || 1 : 1;
          const edot = es * (row[e] - prev[e]) * HZ;
          const dtime = Math.abs(edot) > 1e-6 ? Array.from({ length: n }, (_, i) => -es * row[GRAD + e * K + i] * units[i] / edot) : new Array(n).fill(0);
          if (k.time) { g = (p.a + t + 1 - k.from) / HZ - refs[ki]; grad = dtime; }
          else { const rate = sign * (row[k.out] - prev[k.out]) * HZ; grad = grad.map((d, i) => d + rate * dtime[i]); }
        }
        out.push({ g, grad, lo, hi, t, k: ki });
      }
      if (ev && at < 0) out.push({ g: NaN, grad: null, lo, hi, t: -1, k: ki });
    });
    return out;
  };
  // Out of band, in band widths, summed.
  const violation = (ss) => ss.reduce((v, s) => v + (Number.isNaN(s.g) ? Infinity : Math.max(0, s.lo - s.g, s.g - s.hi) / (s.hi - s.lo)), 0);
  const close = (ss) => ss.every((s) => { if (Number.isNaN(s.g)) return false; const k = p.constraints[s.k], mid = (s.lo + s.hi) / 2, half = (s.hi - s.lo) / 2 * (k.exact ? 1 : 1.15); return s.g >= mid - half && s.g <= mid + half; });
  let c = new Array(n).fill(0), track = first, samples_ = sample(track);
  const history = [];
  const before = { violation: violation(samples_), worst: worstOf(samples_) };
  // Continuation: tau is how far toward the band each step aims (1: all the way). A step that fails to reduce the
  // violation halves tau (the targets come nearer the flight flown, where the linearisation holds); a success grows it.
  let iter = 0, tau = 1;
  for (; iter < maxIterations; iter++) {
    const v = violation(samples_);
    history.push({ iteration: iter, violation: v, tau, worst: worstOf(samples_), each: p.constraints.map((_, ki) => worstOf(samples_.filter((s) => s.k === ki))), c: c.slice() });
    onIteration?.(iter, history[history.length - 1]);
    // Done when in band, or within the band less a smaller margin than the search aims for (the replayed verdict
    // decides; the aim's margin is for the linearisation and the rounding).
    if (v === 0 || close(samples_)) break;
    if (!Number.isFinite(v)) return { fixed: false, reason: "The stretch flown again never reached the event graded (no touchdown, no recovery).", iterations: iter, history };
    // Minimise c' M c + rho * sum over active samples (scaled by the band) of (g + J (c' - c) - target)^2. Active:
    // samples out of band, or within a fifth of the band of an edge, at the prediction. The target is the band's
    // safe edge, or (continuation) part of the way there from where the sample is.
    const rho = 1e6, solveAt = (t) => {
      let next = c;
      for (let pass = 0; pass < 6; pass++) {
        const A = M.map((r) => r.slice()), y = new Array(n).fill(0);
        for (let i = 0; i < n; i++) A[i][i] += 1e-9;
        let active = 0;
        for (const s of samples_) {
          const width = (s.hi - s.lo) || 1, pred = s.g + dot(s.grad, sub(next, c));
          const inset = p.constraints[s.k].exact ? 0 : 0.2 * width, edge = pred < s.lo + inset ? s.lo + inset : pred > s.hi - inset ? s.hi - inset : null;
          if (edge === null) continue;
          const outside = s.g < s.lo || s.g > s.hi;
          const target = outside ? s.g + t * (edge - s.g) : edge;
          active++;
          const w = rho / (width * width), r0 = target - s.g + dot(s.grad, c);
          for (let i = 0; i < n; i++) { y[i] += w * s.grad[i] * r0; for (let j = 0; j < n; j++) A[i][j] += w * s.grad[i] * s.grad[j]; }
        }
        if (!active) break;
        next = solve(A, y);
      }
      return next;
    };
    let accepted = false;
    for (let attempt = 0; attempt < 3 && !accepted; attempt++) {
      // A trust region in pilot units: no correction moves more than its cap in one iteration.
      let step = sub(solveAt(tau), c);
      const big = Math.max(...step.map((x, i) => Math.abs(x) / caps[i]));
      if (big > 1) step = step.map((x) => x / big);
      for (let h = 0; h < 2; h++) {
        const trial = c.map((x, i) => x + step[i]), t2 = fly(trial, false), s2 = sample(t2);
        if (violation(s2) < v) { c = trial; track = t2; samples_ = s2; accepted = true; break; }
        step = step.map((x) => x / 2);
      }
      if (accepted) tau = Math.min(1, tau * 2); else tau /= 4;
    }
    if (!accepted) break;
    // The derivatives where the search now stands (not needed once it is in band).
    if (violation(samples_) > 0 && iter + 1 < maxIterations) { track = fly(c); samples_ = sample(track); }
  }
  timing.search = (now() - started) / 1000 - timing.start;
  // The corrected flight: the controls the last rollout applied, rounded to the wire, flown for real from the saved
  // state at the stretch's start, and scored by the same scorer (resumed from the flight's own samples before it).
  const t1 = now();
  const fixedRows = appliedRows(rows, track, scale);
  const flown = flyFrom(core, start.state, fixedRows);
  const text = writeLog(core, log, p.a, all, fixedRows, flown.fingerprint);
  let scored;
  if (samples && samples.length > p.a) {
    const scorer = createScorer(mission);
    for (let t = 0; t <= p.a; t++) scorer.push(samples[t]);
    for (const s of flown.samples) scorer.push(s);
    const res = scorer.result();
    scored = { result: res, digest: await digest(res), verdict: "match", trace: flown.trace, from: "checkpoint" };
  } else {
    const r = await replayAndScore(core, text, mission, { yieldEvery: 0 });
    scored = { ...r, trace: r.trace.filter((row) => row[0] >= p.a), from: "tick 0" };
  }
  timing.verify = (now() - t1) / 1000;
  const was = result.tasks[p.taskIndex].criteria.find((x) => x.id === id), task = scored.result.tasks[p.taskIndex];
  const after = task.criteria.find((x) => x.id === id);
  // In the same task, what passed before and fails now. A criterion the pilot's flight settled after the corrected
  // log ends (the pattern's legs, judged at the turn to final) cannot be judged on the corrected flight: it is listed
  // apart, not counted as broken.
  const settledAt = (y) => y.worst?.tick ?? (y.window ? y.window[1] : -1);
  const was_ = result.tasks[p.taskIndex].criteria;
  const broken = task.criteria.filter((x) => x.pass === false && was_.some((y) => y.id === x.id && y.pass === true));
  const newlyFailed = broken.filter((x) => !(settledAt(was_.find((y) => y.id === x.id)) >= b)).map((x) => x.id);
  const unjudged = broken.filter((x) => settledAt(was_.find((y) => y.id === x.id)) >= b).map((x) => x.id);
  const size = {};
  for (const [name, j] of Object.entries(CONTROL)) {
    if (!p.shapes.some((s) => s.control === j)) continue;
    let sq = 0; for (let t = 0; t < rows.length; t++) sq += ((fixedRows[t][WIRE[j]] - rows[t][WIRE[j]]) / scale) ** 2;
    size[name] = Math.sqrt(sq / rows.length);
  }
  return {
    fixed: after?.pass === true && newlyFailed.length === 0, id, taskIndex: p.taskIndex, stretch: [p.a, b], iterations: iter, seconds: (now() - started) / 1000,
    timing: { ...timing, ...cost, startedFrom: start.from, scoredFrom: scored.from },
    coefficients: c, shapes: p.shapes, advice: advise(p, c, first, track, rows.length), startState: start.state,
    before: { value: was.value, min: was.min, max: was.max, worst: was.worst }, after: after ? { value: after.value, min: after.min, max: after.max, worst: after.worst, pass: after.pass } : null,
    linear: { before, after: { violation: violation(samples_), worst: worstOf(samples_) } },
    newlyFailed, unjudged, taskStatus: task.status,
    size, history, log: text, trace: scored.trace, result: scored.result, digest: scored.digest, verdict: scored.verdict,
  };
}

/**
 * The correction in a pilot's words. For a hold, what the corrected flight actually did differently around each hat's
 * peak (the pitch attitude, bank or rpm measured over the middle half of the hat, against the pilot's own flight: a
 * target the airplane could not reach, full throttle already, is not advice); for a lead, the seconds earlier. Times
 * are from the problem's reference (the turn's entry, the touchdown, the break). Returns { lines: [{ name, unit,
 * points: [{ at (s), value, target }], text }], measured (the averages over the stretch), said }.
 */
export function advise(p, c, first, track, ticks) {
  const groups = new Map();
  const of = { 0: (r) => r[O.pitch] / DEG_R, 1: (r) => r[O.roll] / DEG_R, 4: (r) => r[O.crank_speed] / RPM_R };
  const change = (control, centre, half) => {
    const a = Math.max(0, Math.round(centre - half / 2)), b = Math.min(ticks - 1, Math.round(centre + half / 2));
    let sum = 0; for (let t = a; t <= b; t++) sum += of[control](track.at(t)) - of[control](first.at(t));
    return sum / (b - a + 1);
  };
  p.shapes.forEach((s, i) => {
    const key = `${s.kind}:${s.control}`, term = termOf(s);
    if (!groups.has(key)) groups.set(key, { term, kind: s.kind, points: [] });
    const value = s.kind === "hold" ? change(s.control, s.centre, s.half) : c[i];
    groups.get(key).points.push({ at: (p.a + s.centre + 1 - p.from) / HZ, value, target: c[i] });
  });
  const when = (t) => (p.said === "before touchdown" ? `${Math.abs(t).toFixed(0)} s ${t <= 0 ? "before" : "after"} touchdown` : `${t.toFixed(0)} s ${p.said}`);
  const amount = (term, v) => `${Math.abs(v).toFixed(term.digits)}${term.symbol} ${v >= 0 ? term.more : term.less}`;
  const lines = [];
  for (const g of groups.values()) {
    const { term } = g, big = Math.max(...g.points.map((q) => Math.abs(q.value)));
    if (big < (term.name === "power" ? 15 : term.name === "timing" ? 0.05 : 0.1)) continue;
    let text;
    if (g.kind === "lead") text = `Begin the flare ${amount(term, g.points[0].value)}`;
    else {
      // In order of time, each change a pilot would notice (the smaller ones in between left out), as instructions.
      const floor = big * 0.25, say = (q) => term.name === "power" ? `${q.value >= 0 ? "add" : "take off"} ${Math.abs(q.value).toFixed(0)} rpm`
        : term.name === "bank" ? `${Math.abs(q.value).toFixed(1)}° more ${q.value >= 0 ? "right" : "left"} bank` : `${Math.abs(q.value).toFixed(1)}° ${q.value >= 0 ? "more nose-up" : "more nose-down"}`;
      const steps = g.points.filter((q) => Math.abs(q.value) >= floor).map((q) => `${say(q)} by ${when(q.at)}`);
      text = steps.join(", then ");
      text = text[0].toUpperCase() + text.slice(1);
    }
    lines.push({ name: term.name, unit: term.symbol.trim(), points: g.points, text });
  }
  // What the corrected stretch did differently, on average.
  let dPitch = 0, dRoll = 0, dRpm = 0;
  for (let t = 0; t < ticks; t++) {
    const a = first.at(t), b = track.at(t);
    dPitch += b[O.pitch] - a[O.pitch]; dRoll += Math.abs(b[O.roll]) - Math.abs(a[O.roll]); dRpm += b[O.crank_speed] - a[O.crank_speed];
  }
  const measured = { pitchDeg: dPitch / ticks / DEG_R, bankDeg: dRoll / ticks / DEG_R, rpm: dRpm / ticks / RPM_R };
  return { lines, measured, said: p.said };
}

/** Fly `rows` from the saved state `state`: the scorer's samples after each tick, the timeline's trace, the fingerprint. */
function flyFrom(core, state, rows) {
  core.loadState(state);
  const read = sampler(core), samples = [], trace = [];
  for (const r of rows) {
    core.step(1, r);
    const s = read();
    samples.push(s);
    if (s.tick % 12 === 0) trace.push(traceRow(s));
  }
  return { samples, trace, fingerprint: core.fingerprint() };
}

/** The log to the stretch's end, the stretch from tick `a` replaced by `rows` (one a tick), sealed with `fingerprint`. */
function writeLog(core, log, a, all, rows, fingerprint) {
  const ticks = all.slice(0, a + rows.length);
  for (let t = 0; t < rows.length; t++) ticks[a + t] = rows[t];
  const endTick = a + rows.length, compact = [];
  ticks.forEach((r, t) => { const last = compact[compact.length - 1]; if (!last || last.controls.some((v, i) => v !== r[i])) compact.push({ tick: t, controls: r }); });
  const p = log.place, s = p.spawn;
  return [
    `simlog ${log.format}`, `core ${log.core} ${core.build}`, `hz ${log.hz}`, `vehicle ${log.vehicle}`, `terrain ${log.terrain}`,
    s?.kind === "airborne" ? `spawn airborne ${p.lat} ${p.lon} ${p.heading} ${s.height} ${s.speed}` : `spawn parked ${p.lat} ${p.lon} ${p.heading}`,
    ...log.scenario.map((l) => `scenario ${l}`), ...(log.epoch ? [`epoch ${log.epoch}`] : []),
    ...compact.map((r) => `row ${r.tick} ${r.controls.join(" ")}`), `end ${endTick} ${fingerprint}`,
  ].join("\n") + "\n";
}

const range = (a, b, step) => { const o = []; for (let t = a; t < b; t += step) o.push(t); return o; };
const dot = (a, b) => a.reduce((s, x, i) => s + x * b[i], 0);
const sub = (a, b) => a.map((x, i) => x - b[i]);
const worstOf = (ss) => ss.reduce((w, s) => { const by = Number.isNaN(s.g) ? Infinity : Math.max(s.lo - s.g, s.g - s.hi); return by > w.by ? { by, t: s.t, g: s.g } : w; }, { by: -Infinity, t: -1, g: null });
