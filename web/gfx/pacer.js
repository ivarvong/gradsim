// The desktop's frame pacer: dynamic resolution for the scene target (not the canvas, the HUD or the page), so a
// display the full-resolution picture cannot keep up with gets a steady rate instead of frames that flip between two
// and three refreshes. Pure (no DOM, no GL): `frame(now)` takes each animation frame's timestamp and returns the step
// to draw with ({ tier, scale, label }, the shape of gfx/governor.js's steps; render.js setTier takes either).
// Tested in test/pacer.test.mjs. The phone's governor (gfx/governor.js) sheds work and never steps up; this one only
// scales, and steps back up by trying, with a back-off.
//
// The rate it holds: the display's refresh divided by the largest whole number that still leaves `minHz` (120 Hz: 60;
// 144: 72; 60: 60; 100: 50). Frames faster than that are welcome and never asked for: it does not blur the picture to
// reach 120, it blurs it only to stop missing 60. A frame is late when its interval is over 1.25 of that budget.
//
// Down: two windows in a row with more than `bad` of their frames late (one window when the last change was a step
// up: a failed try is undone in half a second), one scale step; at the floor, high becomes medium; medium at the floor
// stays (the low tier is another picture: no trees, no MSAA). Up: under vsync a frame with headroom takes exactly the
// budget, so headroom cannot be seen, only tried: after `calm` ms of clean windows it steps up once. A try that fails
// doubles `calm` (to `calmMax`); one that holds for `proven` ms resets it. So it cannot hunt faster than that.

/**
 * CHOSEN: the scale steps (75 % is 56 % of the fragments; measured on a 2960 x 1746 canvas, M3 Max, high tier: about
 * 5 ms of 18 saved, PROFILE of 6 December 2026); `window` frames a decision (a second at 60 Hz); `bad` 15 % and `clean`
 * 5 % late (imagery uploads make about 1 % of frames long on their own); `warmup` after the first frame and `settle`
 * after a change are not counted (shaders, the first tiles, the targets reallocated). A canvas over `big` pixels starts
 * at `start` and climbs, so a first visit on a dense display does not open with ten seconds of stutter.
 */
export const PACER = { scales: [1, 0.85, 0.75, 0.67, 0.6], minHz: 50, window: 60, tryWindow: 30, late: 1.25, bad: 0.15, clean: 0.05,
  warmup: 3000, settle: 600, calm: 6000, calmMax: 120000, proven: 30000, big: 4e6, start: 0.75 };
const RATES = [240, 165, 144, 120, 100, 90, 75, 72, 60, 50];

/** The refresh interval (ms) of the common display rate within 6 % of `ms`, or null. */
export function snapPeriod(ms) {
  for (const hz of RATES) if (Math.abs(ms * hz / 1000 - 1) < 0.06) return 1000 / hz;
  return null;
}
/** The display's refresh interval from frame intervals: their 10th percentile, if it is a display rate; else null. */
export function estimatePeriod(intervals) {
  if (intervals.length < 10) return null;
  const s = [...intervals].sort((a, b) => a - b);
  return snapPeriod(s[Math.floor(s.length * 0.1)]);
}
/** How many refreshes a frame may take: the most that still gives `minHz`. */
export const divisor = (period) => Math.max(1, Math.floor(1000 / period / PACER.minHz + 1e-6));

/**
 * A pacer starting at `tier`. `pixels`: the scene target's pixels at full scale (chooses the starting scale);
 * `period`: the display's refresh interval in ms if known (it is also learned from the frames: only ever downwards);
 * `enabled` false holds scale 1.
 */
export function createPacer({ tier, pixels = 0, period = null, enabled = true } = {}) {
  const S = PACER.scales, cache = new Map();
  const stepFor = (t, i) => {
    const k = t + i;
    if (!cache.has(k)) cache.set(k, { tier: t, scale: S[i], label: S[i] === 1 ? "full" : `scene ${Math.round(S[i] * 100)}%` });
    return cache.get(k);
  };
  const st = { enabled, tier, index: enabled && pixels > PACER.big ? Math.max(0, S.indexOf(PACER.start)) : 0, period: period ?? 1000 / 60,
    started: null, last: null, changedAt: null, trying: false, calm: PACER.calm, badRun: 0, cleanSince: null, decisions: 0, ups: 0, downs: 0, lastLate: null };
  const win = [];
  const cur = () => stepFor(st.tier, st.index);
  const change = (now, index, t = st.tier) => { st.index = index; st.tier = t; st.changedAt = now; st.badRun = 0; st.cleanSince = null; st.decisions++; win.length = 0; };
  function down(now) {
    if (st.trying) st.calm = Math.min(st.calm * 2, PACER.calmMax);
    st.trying = false;
    if (st.index < S.length - 1) { st.downs++; change(now, st.index + 1); }
    else if (st.tier === "high") { st.downs++; st.calm = PACER.calm; change(now, st.index, "medium"); }
    else st.badRun = 0;
  }
  return {
    steps: S,
    get state() { return { ...st, scale: S[st.index], hz: 1000 / st.period, divisor: divisor(st.period), step: cur(), lastMedian: null }; },
    step: cur,
    /** Hold rung `i` of the scale steps (captures), or with `pin` a scale: the nearest step. Stops changing. */
    force(i) { st.index = Math.max(0, Math.min(S.length - 1, i | 0)); st.enabled = false; win.length = 0; return cur(); },
    pin(scale = 1) { let b = 0; S.forEach((s, i) => { if (Math.abs(s - scale) < Math.abs(S[b] - scale)) b = i; }); return this.force(b); },
    /** Stop changing; the step stays where it is. */
    disable() { st.enabled = false; },
    /** A frame presented at `now` ms. Returns the step to use (the same object until it changes). */
    frame(now) {
      if (st.started === null) st.started = now;
      const dt = st.last === null ? null : now - st.last;
      st.last = now;
      if (!st.enabled) return cur();
      // A hidden tab or a debugger pause: not a frame time, and what came before it is stale.
      if (dt === null || !(dt < 250)) { win.length = 0; return cur(); }
      if (now - st.started < PACER.warmup || (st.changedAt !== null && now - st.changedAt < PACER.settle)) return cur();
      win.push(dt);
      if (win.length < (st.trying ? PACER.tryWindow : PACER.window)) return cur();
      const p = estimatePeriod(win);
      if (p && p < st.period) st.period = p;
      const limit = st.period * divisor(st.period) * PACER.late;
      const late = win.reduce((n, x) => n + (x > limit ? 1 : 0), 0) / win.length;
      win.length = 0; st.lastLate = late;
      if (late > PACER.bad) {
        st.cleanSince = null;
        if (++st.badRun >= (st.trying ? 1 : 2)) down(now);
        return cur();
      }
      st.badRun = 0;
      if (st.trying && now - st.changedAt > PACER.proven) { st.trying = false; st.calm = PACER.calm; }
      if (late > PACER.clean) { st.cleanSince = null; return cur(); }
      st.cleanSince ??= now;
      if (st.index > 0 && now - st.cleanSince >= st.calm) { st.ups++; st.trying = true; change(now, st.index - 1); }
      return cur();
    },
    /** For the readout: "auto 75% at 60 Hz", or "off". */
    label: () => (st.enabled ? `auto ${Math.round(S[st.index] * 100)}% for ${Math.round(1000 / st.period / divisor(st.period))} Hz` : "off"),
  };
}
