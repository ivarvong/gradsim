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
 * The steps from a tier down. Each sheds work the eye misses least first, and sharpness last (README, "The phone's
 * picture"): `shed` is merged over the tier (quality.js effectiveTier), `scale` multiplies its scene scale.
 *   medium: 0 as the tier; 1 cloud march 24 -> 16 steps and 3 -> 2 light steps, bloom 4 -> 3 levels; 2 one shadow cascade
 *   to 700 m, measured-tree meshes to 60 m and impostors to 1.4 km, houses to 3 km; 3 the scene at 85 % (1.7 device
 *   pixels a CSS pixel on a 3x phone); 4 the scene at 72 %. MSAA (2x on medium) and the Catmull-Rom upscale stay on all.
 * It never goes to the low tier on a device with float targets: low is the 2.5D cloud sheet, no trees and no MSAA (the
 * stair-stepped, treeless picture of the owner's screenshots of 29 November, where the old ladder ended).
 * high: high at full scale, high at 85 %, then medium's ladder. low (no float targets): low only.
 */
export const SHED = {
  clouds: { clouds: { scale: 0.25, steps: 16, light: 2, up: 2, shadow: { size: 512, texel: 64, steps: 12 } }, bloom: 3 },
  objects: { shadow: { cascades: 1, size: 1536, distance: 700 }, forest: { mesh: 60, fade: 15, impostor: 1400, grid: 8, frame: 48 }, houses: 3000, trees: 0.45, ao: null },
};
/**
 * The same for the WebGPU renderer (lab/hero), whose tiers are the modules' own: clouds/index.js CLOUD_TIERS, veg/index.js. Its frame
 * goes mostly to the clouds' march and then to the scene's pixels, so the clouds step first and the scene's scale after; no step takes
 * anything out of the picture. `scale` undoes the renderer's own scale for the tier (medium 0.8, low 0.55), so that a label's figure is
 * the share of the first step's. At the last a 3x phone draws 0.36 of its pixels each way, and 64 frames of jitter still give the
 * dials the screen's own sharpness (docs/phone-picture.md).
 */
export const HERO_LADDER = [
  { tier: "high", scale: 1, label: "full" },
  { tier: "medium", scale: 1 / 0.8, label: "lighter clouds" },
  { tier: "medium", scale: 0.85 / 0.8, label: "+ scene 85%" },
  { tier: "low", scale: 0.72 / 0.55, label: "+ fewer cloud steps, scene 72%" },
];
export function ladder(tier, hero = false) {
  if (hero) return HERO_LADDER.slice(Math.max(0, HERO_LADDER.findIndex((s) => s.tier === tier)));
  const both = { ...SHED.clouds, ...SHED.objects };
  const medium = [
    { tier: "medium", scale: 1, label: "full" },
    { tier: "medium", scale: 1, shed: SHED.clouds, label: "lighter clouds, bloom" },
    { tier: "medium", scale: 1, shed: both, label: "+ fewer shadows, trees, houses" },
    { tier: "medium", scale: 0.85, shed: both, label: "+ scene 85%" },
    { tier: "medium", scale: 0.72, shed: both, label: "+ scene 72%" },
  ];
  if (tier === "low") return [{ tier: "low", scale: 1, label: "low" }];
  if (tier === "high") return [{ tier: "high", scale: 1, label: "full" }, { tier: "high", scale: 0.85, label: "scene 85%" }, ...medium];
  return medium;
}

/** A governor starting at `tier`; `enabled` false keeps it at the first step; `hero`: the WebGPU renderer's ladder. */
export function createGovernor(tier, enabled = true, hero = false) {
  const steps = ladder(tier, hero);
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
