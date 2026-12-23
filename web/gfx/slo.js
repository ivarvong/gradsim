// Frame delivery as a service level: pictures shown on time over pictures due, an error budget, and how fast it burns.
// Pure; tested in test/slo.test.mjs. The reasoning, sample sizes and what is still Ivar's to choose: docs/frame-slo.md.
//
// SLI. A session has a target rate (60 or 120 pictures a second), fixed when it starts. Between two drawn frames dt
// apart, round(dt / T) pictures were due and one was shown; the rest are late. It counts pictures and never averages
// percentiles, so sessions, minutes and machines add up. The target does not follow the pacer: a session that gives up
// and draws at 30 is late on half its pictures at 60, which is what the pilot sees.
//
// Burn rate (Google SRE workbook, "Alerting on SLOs"): the late share over the allowed share. At 1 the budget lasts
// exactly the period. An alert needs a long window over its threshold, so a hitch does not fire it, and a short one
// (1/12 of it) as well, so that it stops when the trouble does. The workbook's period is 30 days; a flight's is ten
// minutes of drawing.

/** PROPOSED (not chosen yet): see docs/frame-slo.md. Windows in seconds of drawing; budget spent = burn * long / period. */
export const SLO = {
  objective: 0.99,          // share of pictures on time
  goodMinute: { onTime: 0.99, worstGapMs: 100 }, goodMinutes: 0.95,
  periodS: 600,
  windows: [
    { name: "fast", longS: 30, shortS: 2.5, burn: 10 },   // half of a flight's budget in 30 s: spend picture quality now
    { name: "slow", longS: 120, shortS: 10, burn: 3 },    // three fifths of it in two minutes: report it
  ],
  minLate: 10,              // a window decides nothing until this many late pictures would be at its threshold
};

/** Pictures due and late between two drawn frames `dt` ms apart at a target interval of `T` ms. */
export function due(dt, T) { const n = Math.max(1, Math.round(dt / T)); return { due: n, late: n - 1 }; }

export const burnRate = (late, total, objective = SLO.objective) => (total > 0 ? late / total / (1 - objective) : 0);

/** The fewest pictures a window needs before it may fire at `burn`: minLate late ones at that rate. */
export const minDue = (burn, S = SLO) => Math.ceil(S.minLate / ((1 - S.objective) * burn) - 1e-9);

/**
 * The live count. add(dtMs, due, late) for every drawn frame; time is time spent drawing (a pause or a hidden tab does
 * not pass). burn(seconds): over the last so many. state(): the windows, the period's budget and the good minutes.
 */
export function createSlo(S = SLO, slotMs = 500) {
  const n = Math.ceil(S.periodS * 1000 / slotMs), dues = new Uint32Array(n), lates = new Uint32Array(n);
  let t = 0, slot = 0, total = 0, late = 0, worst = 0, since = 0;
  let mt = 0, md = 0, ml = 0, mw = 0, minutes = 0, good = 0;
  function over(seconds) {
    const k = Math.min(n, Math.round(seconds * 1000 / slotMs), slot - since + 1);
    let a = 0, b = 0;
    for (let i = 0; i < k; i++) { const j = ((slot - i) % n + n) % n; a += dues[j]; b += lates[j]; }
    return { due: a, late: b, burn: burnRate(b, a, S.objective), seconds: k * slotMs / 1000 };
  }
  return {
    S,
    add(dt, d, l) {
      t += dt; total += d; late += l; if (dt > worst) worst = dt;
      const to = Math.floor(t / slotMs);
      while (slot < to) { slot++; dues[slot % n] = 0; lates[slot % n] = 0; }
      dues[slot % n] += d; lates[slot % n] += l;
      mt += dt; md += d; ml += l; if (dt > mw) mw = dt;
      if (mt >= 60000) { minutes++; if (1 - ml / md >= S.goodMinute.onTime && mw <= S.goodMinute.worstGapMs) good++; mt = md = ml = mw = 0; }
    },
    over,
    /** Windows look no further back than now: called when the picture changed, so the old one's lateness is not held against it. */
    mark() { slot++; dues[slot % n] = 0; lates[slot % n] = 0; t = Math.max(t, slot * slotMs); since = slot; },
    /** Is window `w` over its threshold, long and short, with enough pictures to say so? */
    firing(w) {
      const a = over(w.longS), b = over(w.shortS), need = minDue(w.burn, S);
      // A long window that is not full yet counts what it has against all it will hold, so 5 bad seconds are 5 seconds' worth.
      const held = a.due * Math.max(1, w.longS / Math.max(a.seconds, slotMs / 1000));
      return a.due >= need && b.due >= need && a.late / held / (1 - S.objective) >= w.burn && b.burn >= w.burn;
    },
    state() {
      const p = over(S.periodS);
      return { due: total, late, onTime: total ? 1 - late / total : null, seconds: t / 1000, worstGapMs: worst,
        burn: burnRate(late, total, S.objective), budgetLeft: 1 - p.late / Math.max(1, p.due * S.periodS / Math.max(p.seconds, 1) * (1 - S.objective)),
        windows: S.windows.map((w) => ({ name: w.name, threshold: w.burn, long: over(w.longS).burn, short: over(w.shortS).burn, firing: this.firing(w) })),
        minutes: { counted: minutes, good, share: minutes ? good / minutes : null } };
    },
  };
}

// ---- comparing two builds ----------------------------------------------------------------------------------------------

const rng = (seed) => () => { seed = seed + 0x6d2b79f5 | 0; let x = Math.imul(seed ^ seed >>> 15, 1 | seed); x = x + Math.imul(x ^ x >>> 7, 61 | x) ^ x; return ((x ^ x >>> 14) >>> 0) / 4294967296; };
const tally = (blocks) => blocks.reduce((a, b) => { a.due += b.due; a.late += b.late; return a; }, { due: 0, late: 0 });

/**
 * Does `b` burn faster than `a`? Each is a list of blocks { due, late }: 5 s of one run in the checks, one session for a
 * release. Late frames come in bunches, so frames are not independent and a test that counts them as such calls noise a
 * regression; blocks are resampled whole instead (bootstrap, 2,000 draws, fixed seed: the same answer every time).
 * verdict: "too few" (say so, do not pass), "worse" (the 95 % interval of the difference is above zero and the change is
 * at least `least` of burn), "better" or "same".
 */
export function compareBurn(a, b, { objective = SLO.objective, minBlocks = 24, least = 0.25, draws = 2000, seed = 1 } = {}) {
  const A = tally(a), B = tally(b), burnA = burnRate(A.late, A.due, objective), burnB = burnRate(B.late, B.due, objective);
  const out = { a: { ...A, burn: burnA, blocks: a.length }, b: { ...B, burn: burnB, blocks: b.length }, difference: burnB - burnA, low: null, high: null };
  if (a.length < minBlocks || b.length < minBlocks) return { ...out, verdict: "too few", need: minBlocks };
  const r = rng(seed), pick = (x) => { let d = 0, l = 0; for (let i = 0; i < x.length; i++) { const k = x[(r() * x.length) | 0]; d += k.due; l += k.late; } return burnRate(l, d, objective); };
  const D = Array.from({ length: draws }, () => pick(b) - pick(a)).sort((x, y) => x - y);
  out.low = D[Math.floor(draws * 0.025)]; out.high = D[Math.ceil(draws * 0.975) - 1];
  return { ...out, verdict: out.low > 0 && out.difference >= least ? "worse" : out.high < 0 && -out.difference >= least ? "better" : "same" };
}

/**
 * Pictures needed in each build to tell burn `from` from burn `to` (two-sided 5 %, power 80 %), for late frames that come
 * in bunches of `bunch` on average: the binomial sample size times the bunch (the design effect of clusters that are all
 * late or all on time). Lateness that comes in bunches of 4 needs four times the frames.
 */
export function framesToTell(from, to, { objective = SLO.objective, bunch = 1 } = {}) {
  const p = from * (1 - objective), q = to * (1 - objective), m = (p + q) / 2;
  return Math.ceil(bunch * (1.96 * Math.sqrt(2 * m * (1 - m)) + 0.8416 * Math.sqrt(p * (1 - p) + q * (1 - q))) ** 2 / (q - p) ** 2);
}
