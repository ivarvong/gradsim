// The frame-rate governor: keeps a handheld device at its display's rate by stepping the picture down when frames are
// sustainedly late. Pure (no DOM, no GL): `update` takes the time and the frame-time statistics (gfx/frametime.js) and
// returns the step to use. Tested in test/gfx.test.mjs.
//
// It only ever steps down. Under vsync a frame that keeps up takes exactly the display's interval (16.7 ms at 60 Hz),
// however much headroom it has, so a governor cannot see that a step up would also keep up without trying it, and trying
// it is what makes governors oscillate. Down only, one step at a time, each decided on a full window of frames drawn
// after the last change, so it settles in at most (ladder length - 1) steps and never returns.

/**
 * CHOSEN: late means a median interval over 19.5 ms (17 % over a 60 Hz frame: a device that keeps 60 fps has a median of
 * 16.7 ms; one that misses every few frames has 16.7 / 33.3 alternating and a median that jumps to 33); a decision needs
 * `samples` intervals (about 1.5 s at 60 Hz) all drawn at least `settle` ms after the last change (frametime.js keeps 4 s,
 * so `settle` is that window plus a margin), and nothing in the first `warmup` ms (shaders compiling, the first tiles).
 */
export const GOVERNOR = { late: 19.5, samples: 90, settle: 4500, warmup: 6000 };

/**
 * The steps down. The tiers are the renderer's modules' own (lab/hero: clouds/index.js CLOUD_TIERS, veg/index.js). A frame
 * goes mostly to the clouds' march and then to the scene's pixels, so the clouds step first and the scene's scale after; no step takes
 * anything out of the picture. `scale` undoes the renderer's own scale for the tier (medium 0.8, low 0.55), so that a label's figure is
 * the share of the first step's. At the last a 3x phone draws 0.36 of its pixels each way, and 64 frames of jitter still give the
 * dials the screen's own sharpness (docs/phone-picture.md).
 */
export const LADDER = [
  { tier: "high", scale: 1, label: "full" },
  { tier: "medium", scale: 1 / 0.8, label: "lighter clouds" },
  { tier: "medium", scale: 0.85 / 0.8, label: "+ scene 85%" },
  { tier: "low", scale: 0.72 / 0.55, label: "+ fewer cloud steps, scene 72%" },
];
export const ladder = (tier) => LADDER.slice(Math.max(0, LADDER.findIndex((s) => s.tier === tier)));

/** A governor starting at `tier`; `enabled` false keeps it at the first step. */
export function createGovernor(tier, enabled = true) {
  const steps = ladder(tier);
  const state = { enabled, index: 0, changedAt: null, started: null, decisions: 0, lastMedian: null };
  return {
    steps,
    get state() { return { ...state, step: steps[state.index] }; },
    /** The current step. */
    step: () => steps[state.index],
    /** Put the governor on step `i` (captures and the device report's tests; clamped to the ladder). */
    force(i) { state.index = Math.max(0, Math.min(steps.length - 1, i | 0)); state.changedAt = null; return steps[state.index]; },
    /** Stop changing (a tier chosen by hand); the step stays where it is. */
    disable() { state.enabled = false; },
    /**
     * `now` ms; `stats` { n, median } over the last few seconds of frames. Returns the step to use (a new object only when
     * it changes, so callers can compare by identity).
     */
    update(now, stats) {
      if (state.started === null) state.started = now;
      if (!state.enabled || state.index >= steps.length - 1) return steps[state.index];
      if (now - state.started < GOVERNOR.warmup) return steps[state.index];
      if (state.changedAt !== null && now - state.changedAt < GOVERNOR.settle) return steps[state.index];
      if (!(stats.n >= GOVERNOR.samples) || !(stats.median > GOVERNOR.late)) return steps[state.index];
      state.index++; state.changedAt = now; state.decisions++; state.lastMedian = stats.median;
      return steps[state.index];
    },
    /** For the readout: "auto 2/7" (the step, of how many), or "off". */
    label: () => (state.enabled ? `auto ${state.index + 1}/${steps.length}` : "off"),
  };
}
