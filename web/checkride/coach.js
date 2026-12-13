// "What would have fixed it": for a criterion the pilot failed, the nearest flight that passes it. Nearest is the
// smallest change to the pilot's own control history, measured as the sum over ticks of the squared change; the change
// is a few hats in time on the controls that matter for the criterion (core/src/c172/coach.rs), and the core gives
// the exact derivative of everything the scorer measures with respect to each hat's height (forward-mode dual
// numbers through the same step the flight was flown with). Each outer iteration flies the stretch once on duals,
// linearises the criterion's constraints, and solves the small minimum-norm problem; the result is rounded to the
// wire's thousandths, flown for real, and scored by the same scorer: "fixed" is a replayed, rescored verdict, never
// the linearisation's.
import { parseLog, Replay } from "../sim-host.js";
import { replayAndScore } from "./flight.js";
import { FT } from "./acs.js";

/** The coach's outputs (coach::NAMES) by name. */
export const OUT = ["height_above_runway", "runway_along", "runway_across", "vertical_speed", "speed_along", "speed_across", "roll", "pitch", "heading", "true_airspeed", "altitude_msl"];
const O = Object.fromEntries(OUT.map((n, i) => [n, i]));
/** Continuous control j (Inputs::CONTINUOUS) is wire column WIRE[j]. */
const WIRE = [0, 1, 2, 3, 4, 5, 6, 8, 9];
const CONTROL = { pitch: 0, roll: 1, yaw: 2, throttle: 4 };

/** The criteria the coach can work on. */
export const COACHED = ["steepTurn/altitude", "landing/sink", "landing/point", "landing/centreline", "shortField/sink", "shortField/point", "shortField/centreline"];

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
 * `n` hats on `control` over [a, b) ticks, each falling to zero at its neighbours' centres, the last at full height
 * at the end (a correction there is what moves the last samples graded).
 */
function hats(control, a, b, n) {
  const half = (b - a) / n;
  return Array.from({ length: n }, (_, i) => ({ control, centre: a + half * (i + 1), half }));
}

/**
 * The problem for one failed criterion of `result`: the stretch to fly again ([a, b) in ticks of the flight), the
 * shapes, and the constraints the corrected stretch must meet. A constraint is { out, ticks: [from, to] (ticks of the
 * flight) or "touchdown", ref (what the value is measured from: a number, or a function of the uncorrected stretch's
 * track and the index of a flight tick in it), wrap (an angle), sign, lo, hi }, in SI, with a margin inside each
 * tolerance (the linearisation and the wire's rounding use some of it). Every graded quantity of the task the
 * correction could move is constrained, not only the failed one: a fix that breaks the bank is no fix.
 */
export function problem(result, id, margin = 0.25, taskIndex = result.tasks.findIndex((t) => t.criteria.some((c) => c.id === id && c.pass === false))) {
  const task = result.tasks[taskIndex];
  const c = task?.criteria.find((x) => x.id === id);
  if (!c || c.pass !== false || !COACHED.includes(id)) return null;
  const done = (q) => ({ ...q, taskIndex });
  const crit = (name) => task.criteria.find((x) => x.id === `${task.kind}/${name}`);
  // A band criterion's reference recovered from the uncorrected flight: at its worst tick the value was ref + worst.
  const from = (k, unit) => (track, at) => track.at(at(k.worst.tick))[unit.out] - k.worst.value * unit.scale;
  if (id === "steepTurn/altitude") {
    // From the entry to the turn's end: the stick and the throttle, four hats each.
    // Three seconds past the roll-out, so that a corrected turn may end later than the pilot's did.
    const a = task.start, b = task.end + 1 + 360, alt = crit("altitude"), ias = crit("airspeed"), bank = crit("bank"), roll = crit("rollout");
    // Indicated airspeed is held through true airspeed: at these heights the ratio is near 1.05 a knot (ISA).
    const tasPerKt = KT_M / Math.sqrt(isaDensityRatio(3000));
    const cons = [{ out: O.altitude_msl, ticks: alt.window, ref: from(alt, { out: O.altitude_msl, scale: FT }), lo: -(1 - margin) * 100 * FT, hi: (1 - margin) * 100 * FT }];
    if (ias?.worst) cons.push({ out: O.true_airspeed, ticks: ias.window, ref: from(ias, { out: O.true_airspeed, scale: tasPerKt }), lo: -(1 - margin) * 10 * tasPerKt, hi: (1 - margin) * 10 * tasPerKt });
    // The bank band opens on the tick the bank first reaches 40°, so its first second is held to the band itself.
    if (bank?.window) {
      cons.push({ out: O.roll, ticks: [bank.window[0], bank.window[0] + 120], sign: "recorded", ref: 0, lo: 40 * DEG_R, hi: (50 - margin * 5) * DEG_R });
      cons.push({ out: O.roll, ticks: [bank.window[0] + 120, bank.window[1]], sign: "recorded", ref: 0, lo: (40 + margin * 5) * DEG_R, hi: (50 - margin * 5) * DEG_R });
    }
    if (roll?.worst) {
      // The roll-out: the heading on the entry heading at the tick the wings come within 5° of level (an event that
      // moves with the controls, as the scorer finds it).
      cons.push({ out: O.heading, ticks: "rollout", near: roll.worst.tick, wrap: true, ref: from(roll, { out: O.heading, scale: DEG_R }), lo: -(1 - margin) * 10 * DEG_R, hi: (1 - margin) * 10 * DEG_R });
    }
    const turn = b - 360 - a;
    return done({ a, b, shapes: [...hats(CONTROL.pitch, 0, turn, 4), ...hats(CONTROL.throttle, 0, turn, 4)], constraints: cons, every: 6 });
  }
  // A landing: the last twelve seconds to the touchdown and three after it (so the touchdown may come later).
  const td = c.worst?.tick ?? -1;
  if (td < 0) return null;
  const a = Math.max(0, td - 12 * 120), b = td + 3 * 120;
  const kind = id.split("/")[1];
  if (kind === "centreline") {
    const lim = (1 - margin) * 1.27;
    return done({ a, b, shapes: [...hats(CONTROL.roll, 0, b - a - 240, 4), ...hats(CONTROL.yaw, 0, b - a - 240, 4)], constraints: [{ out: O.runway_across, ticks: "touchdown", ref: 0, lo: -lim, hi: lim }] });
  }
  // Sink and point: the stick and the throttle, four hats each.
  const spec = crit("point");
  const cons = [{ out: O.vertical_speed, ticks: "touchdown", ref: 0, lo: -(1 - margin) * 510 * FT / 60, hi: 0 }];
  if (spec && Number.isFinite(spec.hi)) {
    const aim = (track, at) => track.at(at(spec.worst.tick))[O.runway_along] - spec.worst.value * FT; // the aim point, from the recorded touchdown
    cons.push({ out: O.runway_along, ticks: "touchdown", ref: aim, lo: (spec.lo + margin * (spec.hi - spec.lo) / 2) * FT, hi: (spec.hi - margin * (spec.hi - spec.lo) / 2) * FT });
  }
  return done({ a, b, shapes: [...hats(CONTROL.pitch, 0, b - a - 240, 4), ...hats(CONTROL.throttle, 0, b - a - 240, 4)], constraints: cons });
}

const KT_M = 1852 / 3600, DEG_R = Math.PI / 180;
/** ISA density ratio at `feet` (troposphere). */
const isaDensityRatio = (feet) => Math.pow(1 - 6.8756e-6 * feet, 4.2559);

/** The tick (in the stretch) the wheels first touch after being in the air, or -1. */
function touchdown(track) {
  let air = false;
  for (let t = 0; t < track.ticks; t++) {
    const contact = track.at(t)[11 * 9] === 1; // after the 11 values and 11 x 8 derivatives
    if (!contact) air = true; else if (air) return t;
  }
  return -1;
}

/** The first tick from `from` with the wings within 5° of level, or -1. */
function level(track, from) {
  for (let t = Math.max(0, from); t < track.ticks; t++) if (Math.abs(track.at(t)[6]) < 5 * Math.PI / 180) return t;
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

/** The squared size of a correction: the sum over the stretch's ticks of the squared change, as a matrix in c. */
function gram(shapes, ticks) {
  const n = shapes.length, M = Array.from({ length: n }, () => new Array(n).fill(0));
  const w = (s, t) => Math.max(0, 1 - Math.abs(t - s.centre) / s.half);
  for (let t = 0; t < ticks; t++) for (let i = 0; i < n; i++) { const wi = w(shapes[i], t); if (!wi) continue; for (let j = 0; j < n; j++) if (shapes[j].control === shapes[i].control) M[i][j] += wi * w(shapes[j], t); }
  return M;
}

/**
 * The rows `rows` (the stretch's wire rows) with the correction `c` added, rounded to the wire's thousandths and
 * held to each control's travel.
 */
export function correctedRows(rows, shapes, c, scale = 1000) {
  return rows.map((r, t) => {
    const out = r.slice();
    shapes.forEach((s, i) => {
      const w = Math.max(0, 1 - Math.abs(t - s.centre) / s.half);
      if (w) out[WIRE[s.control]] += c[i] * w * scale;
    });
    for (const j of [0, 1, 2, 3, 4, 5, 6, 8, 9]) {
      const lo = j < 4 ? -scale : 0;
      out[j] = Math.min(scale, Math.max(lo, Math.round(out[j])));
    }
    return out;
  });
}

/**
 * Search for the nearest passing flight. `core` has the flight's terrain set. Resolves to { fixed, before, after,
 * iterations, seconds, log (the corrected flight's text), result, size (rms change of each control touched), history }.
 * `onIteration(i, info)` is told each outer step.
 */
export async function nearestPass(core, logText, mission, result, id, { maxIterations = 12, onIteration = null, now = () => performance.now(), taskIndex } = {}) {
  const started = now();
  const p = taskIndex === undefined ? problem(result, id) : problem(result, id, 0.25, taskIndex);
  if (!p) return { fixed: false, reason: "The coach does not work on this criterion (or it passed)." };
  if (!core.coach) return { fixed: false, reason: "This build of the core has no coach (sim_coach)." };
  const log = parseLog(logText), all = perTick(log), scale = core.schema.control_scale ?? 1000;
  const b = Math.min(p.b, log.end.tick), rows = all.slice(p.a, b), n = p.shapes.length;
  // The stretch's start. Track index j is the state after tick a + j, the snapshot of flight tick a + j + 1.
  const replay = new Replay(core, log);
  replay.advance(p.a);
  const startState = core.saveState();
  const index = (tick) => Math.min(rows.length - 1, Math.max(0, tick - p.a - 1));
  const M = gram(p.shapes, rows.length);
  const fly = (c) => { core.loadState(startState); return core.coach(rows, p.shapes, c); };
  const first = fly(new Array(n).fill(0));
  const refs = p.constraints.map((k) => (typeof k.ref === "function" ? k.ref(first, index) : k.ref));
  // "recorded": the sign the quantity had in the flight (a left turn's bank is negative; the band is of its size).
  const signs = p.constraints.map((k) => (k.sign === "recorded" ? Math.sign(first.at(index(Math.round((k.ticks[0] + k.ticks[1]) / 2)))[k.out]) || 1 : k.sign ?? 1));
  /** Every constraint sample at a track: [{ g, grad, lo, hi, t }], g measured from its reference. */
  const sample = (track) => {
    const out = [], td = touchdown(track);
    p.constraints.forEach((k, ki) => {
      const ev = typeof k.ticks === "string" ? k.ticks : null, at = ev === "touchdown" ? td : ev === "rollout" ? level(track, index(k.near) - 360) : null;
      const ticks = ev ? (at < 0 ? [] : [at]) : range(index(k.ticks[0]), index(k.ticks[1]) + 1, p.every ?? 1);
      if (!ev && !ticks.includes(index(k.ticks[1]))) ticks.push(index(k.ticks[1]));
      const sign = signs[ki];
      for (const t of ticks) {
        const row = track.at(t);
        let g = sign * row[k.out] - refs[ki];
        if (k.wrap) g = Math.atan2(Math.sin(g), Math.cos(g));
        let grad = Array.from({ length: n }, (_, i) => sign * row[11 + k.out * 8 + i]);
        if (ev) {
          // The event moves with the controls: its time by -(de/dc) / (de/dt), e the height (a touchdown) or the
          // bank's size less 5° (a roll-out), and the value read there by its rate times that.
          const prev = track.at(Math.max(0, t - 1)), e = ev === "touchdown" ? O.height_above_runway : O.roll, es = ev === "touchdown" ? 1 : Math.sign(prev[O.roll]) || 1;
          const edot = es * (row[e] - prev[e]) * 120, rate = sign * (row[k.out] - prev[k.out]) * 120;
          if (Math.abs(edot) > 1e-3) grad = grad.map((d, i) => d + rate * (-es * row[11 + e * 8 + i] / edot));
        }
        out.push({ g, grad, lo: k.lo, hi: k.hi, t, k: ki });
      }
      if (ev && at < 0) out.push({ g: NaN, grad: null, lo: k.lo, hi: k.hi, t: -1 });
    });
    return out;
  };
  // Out of band, in band widths, summed.
  const violation = (ss) => ss.reduce((v, s) => v + (Number.isNaN(s.g) ? Infinity : Math.max(0, s.lo - s.g, s.g - s.hi) / (s.hi - s.lo)), 0);
  let c = new Array(n).fill(0), track = first, samples = sample(track), history = [];
  const before = { violation: violation(samples), worst: worstOf(samples) };
  let iter = 0;
  for (; iter < maxIterations; iter++) {
    const v = violation(samples);
    history.push({ iteration: iter, violation: v, worst: worstOf(samples), each: p.constraints.map((_, ki) => worstOf(samples.filter((s) => s.k === ki))), size: Math.sqrt(quad(M, c) / rows.length) });
    onIteration?.(iter, history[history.length - 1]);
    if (v === 0) break;
    if (!Number.isFinite(v)) return { fixed: false, reason: "No touchdown in the stretch flown again.", iterations: iter, history };
    // Minimise c' M c + rho * sum over active samples (scaled by the band) of (g + J (c' - c) - bound)^2. The active
    // set: samples out of band, or within a fifth of the band of an edge, at the linearisation.
    const rho = 1e6;
    let next = c;
    for (let pass = 0; pass < 6; pass++) {
      const A = M.map((r) => r.slice()), y = new Array(n).fill(0);
      for (let i = 0; i < n; i++) A[i][i] += 1e-9;
      let active = 0;
      for (const s of samples) {
        const width = (s.hi - s.lo) || 1, pred = s.g + dot(s.grad, sub(next, c));
        const bound = pred < s.lo + 0.2 * width ? s.lo + 0.2 * width : pred > s.hi - 0.2 * width ? s.hi - 0.2 * width : null;
        if (bound === null) continue;
        active++;
        const w = rho / (width * width), r0 = bound - s.g + dot(s.grad, c);
        for (let i = 0; i < n; i++) { y[i] += w * s.grad[i] * r0; for (let j = 0; j < n; j++) A[i][j] += w * s.grad[i] * s.grad[j]; }
      }
      if (!active) break;
      next = solve(A, y);
    }
    // Damped: halve the step until the flight it gives is less out of band.
    // A trust region: no control moves more than 0.15 of its travel in one iteration.
    let step = sub(next, c), accepted = false;
    const big = Math.max(...step.map(Math.abs));
    if (big > 0.15) step = step.map((x) => x * 0.15 / big);
    for (let h = 0; h < 5; h++) {
      const trial = c.map((x, i) => x + step[i]), t2 = fly(trial), s2 = sample(t2);
      if (violation(s2) < v) { c = trial; track = t2; samples = s2; accepted = true; break; }
      step = step.map((x) => x / 2);
    }
    if (!accepted) break;
  }
  // The corrected flight, flown for real from the start to the stretch's end (the pilot's later controls, flown open
  // loop from another state, would be another flight), and scored by the same scorer.
  const fixedRows = correctedRows(rows, p.shapes, c, scale);
  const text = rewrite(core, log, p.a, fixedRows);
  const scored = await replayAndScore(core, text, mission, { yieldEvery: 0 });
  const was = result.tasks[p.taskIndex].criteria.find((x) => x.id === id), task = scored.result.tasks[p.taskIndex];
  const after = task.criteria.find((x) => x.id === id);
  // In the same task, what passed before and fails now.
  const newlyFailed = task.criteria.filter((x) => x.pass === false && result.tasks[p.taskIndex].criteria.some((y) => y.id === x.id && y.pass === true)).map((x) => x.id);
  const size = {};
  p.shapes.forEach((s, i) => { const name = Object.keys(CONTROL).find((k) => CONTROL[k] === s.control); size[name] = (size[name] ?? 0); });
  for (const name of Object.keys(size)) {
    const j = WIRE[CONTROL[name]];
    let sq = 0; for (let t = 0; t < rows.length; t++) sq += ((fixedRows[t][j] - rows[t][j]) / scale) ** 2;
    size[name] = Math.sqrt(sq / rows.length);
  }
  return {
    fixed: after?.pass === true && newlyFailed.length === 0, id, taskIndex: p.taskIndex, stretch: [p.a, b], iterations: iter, seconds: (now() - started) / 1000, coefficients: c, shapes: p.shapes,
    before: { value: was.value, min: was.min, max: was.max, worst: was.worst }, after: after ? { value: after.value, min: after.min, max: after.max, worst: after.worst, pass: after.pass } : null,
    linear: { before, after: { violation: violation(samples), worst: worstOf(samples) } },
    newlyFailed, taskStatus: task.status,
    size, history, log: text, trace: scored.trace, result: scored.result, digest: scored.digest, verdict: scored.verdict,
  };
}

/** The log to the stretch's end, the stretch from tick `a` replaced by `rows` (one a tick), sealed with the fingerprint it ends on. */
export function rewrite(core, log, a, rows) {
  const all = perTick(log).slice(0, a + rows.length);
  for (let t = 0; t < rows.length; t++) all[a + t] = rows[t];
  const endTick = a + rows.length;
  const compact = [];
  all.forEach((r, t) => { const last = compact[compact.length - 1]; if (!last || last.controls.some((v, i) => v !== r[i])) compact.push({ tick: t, controls: r }); });
  const fresh = { ...log, rows: compact, end: { tick: endTick, fingerprint: "0000000000000000" } };
  const r = new Replay(core, fresh);
  r.finish();
  const fp = core.fingerprint();
  const p = log.place, s = p.spawn;
  return [
    `simlog ${log.format}`, `core ${log.core} ${core.build}`, `hz ${log.hz}`, `vehicle ${log.vehicle}`, `terrain ${log.terrain}`,
    s?.kind === "airborne" ? `spawn airborne ${p.lat} ${p.lon} ${p.heading} ${s.height} ${s.speed}` : `spawn parked ${p.lat} ${p.lon} ${p.heading}`,
    ...log.scenario.map((l) => `scenario ${l}`), ...(log.epoch ? [`epoch ${log.epoch}`] : []),
    ...compact.map((r) => `row ${r.tick} ${r.controls.join(" ")}`), `end ${endTick} ${fp}`,
  ].join("\n") + "\n";
}

const range = (a, b, step) => { const o = []; for (let t = a; t < b; t += step) o.push(t); return o; };
const dot = (a, b) => a.reduce((s, x, i) => s + x * b[i], 0);
const sub = (a, b) => a.map((x, i) => x - b[i]);
const quad = (M, c) => c.reduce((s, ci, i) => s + ci * dot(M[i], c), 0);
const worstOf = (ss) => ss.reduce((w, s) => { const by = Number.isNaN(s.g) ? Infinity : Math.max(s.lo - s.g, s.g - s.hi); return by > w.by ? { by, t: s.t, g: s.g } : w; }, { by: -Infinity, t: -1, g: null });
