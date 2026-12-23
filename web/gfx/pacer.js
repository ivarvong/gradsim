// The frame pacer: one even frame rate, and the scene's resolution that holds it. Pure (no DOM, no GL); tested in
// test/pacer.test.mjs. The page calls `vsync(now)` in every animation frame (one per refresh of the display) and draws
// only when it answers true; `drawn(now)` then gives the step to draw with ({ tier, scale, label }, the shape of
// gfx/governor.js's steps; render.js setTier takes either); `gpu(ms)` feeds it what a frame cost (gfx/gputime.js).
//
// Why a limiter. A display shows a new picture only on its refresh. A page that draws whenever it can, on frames that
// cost between one and two refreshes, is shown for one refresh, then two, then one: 8.3, 16.7, 8.3 ms on a 120 Hz
// display (measured on the medium tier, 12 December 2026: 40 % of intervals one refresh and 56 % two), and the world
// moves in a limp however high the average. The eye reads the limp, not the average. So the pacer picks ONE interval, a whole number of
// refreshes (120 Hz: 8.3, 16.7, 25 or 33.3 ms), draws on exactly those refreshes and skips the others, and moves the
// scene's resolution to keep the cost of a frame inside that interval. A page that draws faster than its frames can be
// shown also queues them: the measured time from a frame's start to the glass fell from 61 to 94 ms (median, six runs)
// to 28 ms with the limiter, which is most of what "laggy" was.
//
// What it prefers, best first: a rate above the base rate at full resolution (it never blurs the picture to reach 120);
// the base rate (the display's refresh divided by the largest whole number that leaves `holdHz`: 120 Hz gives 60, 144
// gives 72, 60 gives 60) at the largest scale that holds; at the floor of the scales, high becomes medium (never low:
// that is another picture); and only then a slower rate (40, 30), again from the largest scale.
//
// How it knows. Late frames, and the time from the start of a frame's drawing to the GPU having finished it (`gpu`,
// from gfx/gputime.js). That time is not the cost of a frame: measured on an M3 Max at 2960 x 1746 it sits 2 to 4 ms
// over it while the GPU keeps up (never under about 8 ms) and jumps to 40 to 90 ms, a queue of frames, the moment it
// does not (12 December 2026: high at 60 Hz, 15 ms at 75 % and 85 % of the scene, 91 ms at 100 %). So it is used as a
// gate and never to predict: one step down when it is more than `over` of a refresh past the interval, or frames come
// late and it is over the interval (late frames with a GPU inside its interval are not the picture's doing, and
// nothing is given up for them); one step up after `calm` ms of clean frames if it is within `room` of the interval (`fast` of it for a rate
// above the base rate). A step up that fails is undone within `tryWindow` and doubles `calm` (to `calmMax`); one that
// holds `proven` ms resets it. Without the measurement it goes by late frames alone and never tries above the base rate.
//
// Every change of scale costs a long frame (the renderer allocates its targets again: 33 to 108 ms measured), so the
// gates are set for few changes, not for the last 10 % of resolution: `room` leaves a step up untried unless the
// measurement says it has room, and a step down takes `runs` bad windows running. (With two, and 85 % for `room`, a
// machine busy with other work walked high down to medium at 60 % in a minute and stayed there: measured.)

/**
 * CHOSEN: the scale steps (75 % is 56 % of the fragments); `holdHz` the slowest rate resolution is spent to keep, and
 * `minHz` the slowest it will lock; a decision every `window` ms of frames (`tryWindow` after a step up); a frame is
 * late when its interval is over the target by `late` of a refresh; `bad` and `clean` the shares of late frames that
 * are too many and few enough, and `runs` the bad windows running that it takes to step down; `over`, `room` and `fast` are the gates on the measured time above (refreshes past the
 * interval; shares of the interval); `warmup` after the first frame and `settle` after a change are not counted. A
 * canvas over `big` pixels starts at `start` unless the renderer requests native startup. `floor`: how many times running the smallest scale must fail before the
 * tier changes. `probe`: the refreshes it lets pass, at most once in `probeEvery` ms, to look at the display itself
 * when over `slow` of the frames come late and the GPU is not behind (the window may be on a slower display).
 */
export const PACER = { scales: [1, 0.85, 0.75, 0.67, 0.6], holdHz: 50, minHz: 29, window: 1000, tryWindow: 500, late: 0.5, bad: 0.12, clean: 0.03,
  over: 1, room: 0.92, fast: 0.75, runs: 4, floor: 3, slow: 0.8, probe: 6, probeEvery: 60000, warmup: 3000, settle: 600, calm: 6000, calmMax: 120000, proven: 30000, big: 4e6, start: 0.75 };
const RATES = [360, 240, 165, 144, 120, 100, 90, 75, 72, 60, 50, 48, 30];

/** The refresh interval (ms) of the common display rate within 3 % of `ms`, or null. */
export function snapPeriod(ms) {
  let best = null, err = 0.03;
  for (const hz of RATES) { const e = Math.abs(ms * hz / 1000 - 1); if (e < err) { err = e; best = 1000 / hz; } }
  return best;
}
/**
 * The display's refresh interval from animation-frame intervals, or null when there are too few. Frames arrive a
 * whole number of refreshes apart, with a millisecond or two of jitter each way: the interval is the mean of the
 * shortest cluster, refined by counting every interval as its whole number of refreshes, and then the common display
 * rate that is within 3 % of it, if one is. (The 10th percentile the first pacer used read a jittered 120 Hz as 144.)
 */
export function estimatePeriod(intervals) {
  const s = Array.from(intervals).filter((x) => x > 0.5 && x < 250).sort((a, b) => a - b);
  if (s.length < 10) return null;
  const q = s[Math.floor(s.length * 0.1)];
  let sum = 0, n = 0;
  for (const v of s) if (v > q * 0.75 && v < q * 1.25) { sum += v; n++; }
  const p0 = sum / n;
  sum = 0; n = 0;
  for (const v of s) { const m = Math.round(v / p0); if (m >= 1 && Math.abs(v - m * p0) < 0.3 * p0) { sum += v; n += m; } }
  const p = n ? sum / n : p0;
  return snapPeriod(p) ?? p;
}
/** How many refreshes a frame takes at the base rate: the most that still gives `holdHz`. */
export const divisor = (period) => Math.max(1, Math.floor(1000 / period / PACER.holdHz + 1e-6));
/** The whole numbers of refreshes it may lock to: from 1 to the most that still gives `minHz`. */
export const divisors = (period) => { const out = []; for (let d = 1; d === 1 || 1000 / period / d >= PACER.minHz; d++) out.push(d); return out; };

/**
 * The display's refresh interval, kept up from every animation frame's timestamp. `light`: the frame before this one
 * drew nothing (a skipped refresh, a paused page), so this interval is the display's own and not the cost of a frame.
 * The estimate goes down on any evidence and up only on light intervals: a page that cannot keep up looks like a
 * slower display, and a window dragged to a slower display is told apart from that by the frames it skips. Five light
 * intervals in a row that agree within 5 % are believed at once (the start of the page, and the pacer's probe).
 */
export function createRefresh(period = null) {
  // A display at a common rate does not become one a few percent off it: that is a busy machine's frames, not a display
  // (measured: 120 Hz read as 114.5). A different common rate, or one far from this, is a display.
  const odd = (p) => period !== null && snapPeriod(period) !== null && snapPeriod(p) === null && Math.abs(p - period) < 0.12 * period;
  const all = [], light = [], run = [];
  let last = null, since = 0, want = null;
  const push = (a, v) => { a.push(v); if (a.length > 120) a.shift(); };
  return {
    get period() { return period; },
    sample(t, isLight = false) {
      const dt = last === null ? null : t - last;
      last = t;
      if (dt === null || !(dt > 0.5 && dt < 250)) { all.length = 0; light.length = 0; run.length = 0; since = 0; return period; }
      push(all, dt); if (isLight) push(light, dt);
      if (!isLight) run.length = 0;
      else if (run.push(dt) >= 5) {
        let m = 0; for (const v of run) m += v; m /= run.length;
        const agree = run.every((v) => Math.abs(v - m) < 0.05 * m), q = agree ? snapPeriod(m) ?? m : null;
        run.shift();
        if (q !== null && !odd(q) && (period === null || Math.abs(q - period) > 0.02 * period)) { period = q; want = null; all.length = 0; light.length = 0; since = 0; return period; }
      }
      if (++since < 30) return period;
      since = 0;
      const sure = light.length >= 20, p = estimatePeriod(sure ? light : all);
      if (sure) light.splice(0, light.length - 60);
      if (p === null || odd(p)) return period;
      if (period === null) return (period = p);
      if (Math.abs(p - period) < 0.02 * period) { want = null; return period; }
      if (p > period && !sure) return period;
      // A change is believed the second time running (a second of frames): one bad window moves nothing.
      if (want !== null && Math.abs(p - want) < 0.02 * want) { period = p; want = null; all.length = 0; light.length = 0; } else want = p;
      return period;
    },
  };
}

/**
 * A pacer starting at `tier`. `pixels`: the scene target's pixels at full scale (chooses the starting scale);
 * `period`: the display's refresh interval in ms if known, or `refresh`: the estimator that has been watching it
 * (createRefresh; it is kept up from `vsync` either way); `quality` "fixed"
 * holds the tier and the scale (a tier chosen by hand: only the rate is paced); `spend`: a function that is true while
 * something else can still make frames cheaper (the phone's governor and its ladder), so the rate is not lowered yet;
 * `enabled` false draws every frame at scale 1 (automation, captures); `holdHz`: the slowest rate resolution is spent to
 * keep (100: hold 120 on a 120 Hz display); `burn`: a function that is true while the error budget burns fast (gfx/slo.js),
 * asked in place of counting `runs` bad windows. The GPU still has to be behind for the picture to change.
 */
export function createPacer({ tier, pixels = 0, startNative = false, period = null, refresh = createRefresh(period), enabled = true, quality = "auto", spend = null, holdHz = PACER.holdHz, burn = null } = {}) {
  const S = PACER.scales, cache = new Map(), divisor = (period) => Math.max(1, Math.floor(1000 / period / holdHz + 1e-6));
  const stepFor = (t, i) => {
    const k = t + i;
    if (!cache.has(k)) cache.set(k, { tier: t, scale: S[i], label: S[i] === 1 ? "full" : `scene ${Math.round(S[i] * 100)}%` });
    return cache.get(k);
  };
  const auto = () => quality === "auto" && st.tier !== "low";
  const st = { enabled, tier, index: enabled && quality === "auto" && tier !== "low" && !startNative && pixels > PACER.big ? Math.max(0, S.indexOf(PACER.start)) : 0, d: null,
    started: null, last: null, due: null, skipped: false, probe: 0, probedAt: null, seen: null, floorBad: 0, changedAt: null, trying: false, calm: PACER.calm, badRun: 0, cleanSince: null,
    decisions: 0, ups: 0, downs: 0, lastLate: null, lastGpu: null, measured: false };
  const win = [], cost = [];
  const P = () => refresh.period;
  const d = () => (st.d ??= P() === null ? 1 : divisor(P()));
  const target = () => (P() === null ? null : P() * d());
  const cur = () => stepFor(st.tier, st.index);
  // Every configuration, best first: [refreshes per frame, scale index].
  function order() {
    const d0 = divisor(P()), out = [], n = auto() ? S.length : 1, first = auto() ? 0 : st.index;
    for (const k of divisors(P())) {
      if (k < d0) out.push([k, auto() ? 0 : st.index]);
      else for (let i = 0; i < n; i++) out.push([k, first + i]);
    }
    return out;
  }
  const change = (now, k, i, t = st.tier) => { st.d = k; st.index = i; st.tier = t; st.changedAt = now; st.badRun = 0; st.cleanSince = null; st.decisions++; win.length = 0; cost.length = 0; };
  function down(now, g) {
    if (st.trying) st.calm = Math.min(st.calm * 2, PACER.calmMax);
    st.trying = false;
    const list = order(), at = list.findIndex(([k, i]) => k === d() && i === st.index), d0 = divisor(P()), later = list.slice(at + 1);
    // The base rate (or better) at the next smaller scale.
    let next = later.find((c) => c[0] <= d0) ?? null;
    if (next) { st.downs++; return change(now, next[0], next[1]); }
    // No scale of this tier holds the base rate: the cheaper tier, from the floor (it climbs back a step at a time).
    // Changing tier stops the page for a second (its programs are built) and is not undone, so the floor must fail
    // `floor` times running first: a burst of load from elsewhere does not cost the picture its tier.
    if (auto() && st.tier === "high") {
      if (++st.floorBad < PACER.floor) { st.badRun = 0; return; }
      st.downs++; st.calm = PACER.calm; st.floorBad = 0; return change(now, d0, S.length - 1, "medium");
    }
    // Something else can still make frames cheaper (the phone's ladder): the rate waits for it.
    if (spend?.()) { st.badRun = 0; return; }
    // Only now a slower rate, from its largest scale.
    next = later.find((c) => c[0] > d0) ?? null;
    if (next) { st.downs++; change(now, next[0], next[1]); } else st.badRun = 0;
  }
  function up(now, g) {
    const list = order(), at = list.findIndex(([k, i]) => k === d() && i === st.index);
    if (at <= 0) return;
    // One step: the next larger scale, or the next faster rate. Above the base rate only on a measurement that says
    // the frame is done well inside the shorter interval.
    const next = list[at - 1];
    if (next[0] < divisor(P()) && g === null) return;
    // At half rate, GPU clocks fall and fence polling adds latency. After
    // a full calm window allow a rate-only trial on a 60 Hz panel even
    // when that measurement sits a few ms above one refresh. The shorter
    // trial window and exponential backoff still apply to failed trials.
    const trial = !auto() && d() === 2 && next[0] === 1 && Math.abs(P() - 1000 / 60) < 0.5 &&
      now - st.cleanSince >= st.calm;
    const room = trial ? 1.25 : next[0] < divisor(P()) ? PACER.fast : PACER.room;
    if (g !== null && g > P() * next[0] * room) return;
    st.ups++; st.trying = true; change(now, next[0], next[1]);
  }
  function decide(now) {
    const p = P(), limit = target() + PACER.late * p;
    const late = win.reduce((n, x) => n + (x > limit ? 1 : 0), 0) / win.length;
    let g = null;
    if (cost.length >= 3) { const s = [...cost].sort((a, b) => a - b); g = s[Math.min(s.length - 1, Math.floor(s.length * 0.8))]; st.measured = true; }
    win.length = 0; cost.length = 0; st.lastLate = late; st.lastGpu = g;
    const over = g !== null && g > P() * (d() + PACER.over);
    // Straight after a step up the plain count decides: a trial that fails is undone at once.
    const burning = burn && !st.trying ? burn() : null;
    if (burning ?? (late > PACER.bad || over)) {
      st.cleanSince = null;
      // Late frames while the GPU finishes each inside its interval: a smaller picture would not bring them back (the
      // machine is busy with something else, or the window is on a slower display). Nothing is given up; when nearly
      // every frame is late, a look at the display (see vsync).
      if (g !== null && g <= P() * d()) {
        if (late > PACER.slow && (st.probedAt === null || now - st.probedAt > PACER.probeEvery)) { st.probedAt = now; st.probe = PACER.probe; }
        st.badRun = 0; return;
      }
      // `runs` windows running (a hitch, or a few seconds of something else using the GPU, is not a trend), except
      // straight after a step up, which is undone at once.
      if (++st.badRun >= (st.trying || burning ? 1 : PACER.runs)) down(now, g);
      return;
    }
    st.badRun = 0; st.floorBad = 0;
    if (st.trying && now - st.changedAt > PACER.proven) { st.trying = false; st.calm = PACER.calm; }
    if (late > PACER.clean) { st.cleanSince = null; return; }
    st.cleanSince ??= now;
    // A rate-only recovery needs no resize. Two clean windows with GPU
    // headroom can restore the base cadence. Keep the long backoff after a
    // failed probe and for any change that reallocates render targets.
    const recover = !auto() && d() > divisor(p) && st.calm === PACER.calm &&
      g !== null && g <= p * divisor(p) * PACER.room;
    if (now - st.cleanSince >= (recover ? PACER.window : st.calm) && (g !== null || !st.measured)) up(now, g);
  }
  return {
    steps: S,
    get state() { return { ...st, d: d(), period: P(), scale: S[st.index], hz: P() === null ? null : 1000 / P(), divisor: P() === null ? 1 : divisor(P()), targetMs: target(), targetHz: target() === null ? null : 1000 / target(), quality, step: cur(), lastMedian: null }; },
    step: cur,
    /** The display's refresh interval (ms) as known so far, and the interval between drawn frames it holds; null before it is known. */
    get periodMs() { return P(); },
    get targetMs() { return st.enabled ? target() : null; },
    /** How many refreshes each drawn frame is shown for (1 while every refresh is drawn on). */
    get every() { return st.enabled && P() !== null ? d() : 1; },
    /** Hold rung `i` of the scale steps (captures), or with `pin` a scale: the nearest step. Stops changing and draws every frame. */
    force(i) { st.index = Math.max(0, Math.min(S.length - 1, i | 0)); st.enabled = false; win.length = 0; return cur(); },
    pin(scale = 1) { let b = 0; S.forEach((s, i) => { if (Math.abs(s - scale) < Math.abs(S[b] - scale)) b = i; }); return this.force(b); },
    /** Stop changing and draw every frame; the step stays where it is. */
    disable() { st.enabled = false; },
    /** A tier chosen by hand: that tier at full scale from here on; only the rate is paced. */
    fix(t) { quality = "fixed"; st.tier = t; st.index = 0; st.trying = false; st.changedAt = st.last; win.length = 0; cost.length = 0; return cur(); },
    /** For measuring: hold `k` refreshes per frame and scale step `i` (either may be omitted), and stop deciding. */
    hold(k, i) { if (k) st.d = k; if (i !== undefined) st.index = Math.max(0, Math.min(S.length - 1, i | 0)); st.held = true; win.length = 0; cost.length = 0; return cur(); },
    /**
     * An animation frame at `now` ms: true when this is a refresh to draw on. Frames between are skipped, so drawn
     * frames are exactly the target apart, on the display's own refreshes. A frame long after the last (a paused page
     * drawing once, a tab that was hidden) is drawn at once and the count starts again from it.
     */
    vsync(now) {
      const p = refresh.sample(now, st.skipped);
      if (!st.enabled || p === null) { st.skipped = false; return true; }
      // Another display: start from its base rate.
      if (st.seen !== null && p !== st.seen && !st.held) { st.d = null; st.due = null; st.badRun = 0; st.cleanSince = null; win.length = 0; cost.length = 0; st.changedAt = now; }
      st.seen = p;
      if (st.probe > 0) { st.probe--; st.skipped = true; st.due = null; return false; }
      // At full refresh every callback is due. An accumulated deadline
      // at exactly 60 Hz slips half a refresh after ~208 s on Chrome's
      // 16.666 ms clock and incorrectly drops a healthy frame.
      if (d() === 1) { st.due = null; st.skipped = false; return true; }
      const t = p * d();
      if (st.due !== null && now < st.due - p * 0.5) { st.skipped = true; return false; }
      st.due = st.due === null || now - st.due > t ? now + t : st.due + t;
      st.skipped = false;
      return true;
    },
    /** A frame is being drawn at `now` ms (after `vsync` said so). Returns the step to use (the same object until it changes). */
    drawn(now) {
      if (st.started === null) st.started = now;
      const dt = st.last === null ? null : now - st.last;
      st.last = now;
      if (!st.enabled || st.held || P() === null) return cur();
      // A hidden tab or a debugger pause: not a frame time, and what came before it is stale.
      if (dt === null || !(dt < 250)) { win.length = 0; cost.length = 0; return cur(); }
      if (now - st.started < PACER.warmup || (st.changedAt !== null && now - st.changedAt < PACER.settle)) { cost.length = 0; return cur(); }
      win.push(dt);
      let sum = 0; for (const x of win) sum += x;
      if (sum >= (st.trying ? PACER.tryWindow : PACER.window)) decide(now);
      return cur();
    },
    /**
     * Nothing so far counts: the world is still loading (the page calls this until it has settled), and what frames
     * cost while it does says nothing about what they will cost. The warm-up starts again from `now`.
     */
    rest(now) { st.started = now; win.length = 0; cost.length = 0; st.badRun = 0; st.cleanSince = null; },
    /** What a recent frame cost, ms from the start of its drawing to the GPU having finished it (gfx/gputime.js). */
    gpu(ms) { if (st.enabled && Number.isFinite(ms)) { cost.push(ms); if (cost.length > 240) cost.shift(); } },
    /** For the readout: "auto 75% at 60 Hz", or "off". */
    label: () => (st.enabled ? `${quality === "auto" ? "auto " : ""}${Math.round(S[st.index] * 100)}% at ${target() === null ? "?" : Math.round(1000 / target())} Hz${st.lastGpu === null ? "" : ` (${st.lastGpu.toFixed(1)} ms)`}` : "off"),
  };
}
