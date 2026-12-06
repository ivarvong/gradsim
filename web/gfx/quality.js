// Quality tiers. Each tier is a fixed list of what is drawn; the README's Rendering section gives the work each costs.
// msaa: samples on the scene target (0: none); bloom: levels of the bloom chain (0: no bloom);
// detail: 0 drops the procedural terrain's crown texture and the photo's shadow lift; sceneScale: scene resolution
// relative to the scene density (render.js SCENE_DENSITY, 2 device pixels a CSS pixel at most).
// medium (phones, tablets) since 29 November: 2x MSAA (was 4x) and 160 photo layers (was 96): the 33.6 MB the samples
// cost on a 440 x 835 phone pays for the 22.3 MB of photo the owner's views need (README, "The phone's picture").

// imagery: layers in the tile cache (each 256 x 256 with 4 mips, 348,160 bytes), the level-of-detail bias for
// streaming (texels per pixel accepted before a finer tile is wanted) and tile uploads per frame.
export const TIERS = {
// clouds: the volumetric march's resolution (fraction of the scene's width and height; 0: the 2.5D sheet), steps
// along the view ray, steps towards the light, and `up`: the temporal history's resolution over the march's in each axis
// (layers/clouds.js; 2: a quarter-resolution march converges to half resolution over 4 frames).
// trees: the lidar trees' drawn distance as a fraction of objects.js TREE_DISTANCE (0: none).
  low: { msaa: 0, bloom: 0, detail: 0, sceneScale: 0.75, trees: 0, imagery: { layers: 64, bias: 2.5, perFrame: 2 }, clouds: { scale: 0, steps: 0, light: 0 } },
  medium: { msaa: 2, bloom: 4, detail: 1, sceneScale: 1, trees: 0.6, imagery: { layers: 160, bias: 1.5, perFrame: 3 }, clouds: { scale: 0.25, steps: 24, light: 3, up: 2 } },
  high: { msaa: 4, bloom: 6, detail: 2, sceneScale: 1, trees: 1, imagery: { layers: 256, bias: 1, perFrame: 4 }, clouds: { scale: 0.5, steps: 48, light: 5, up: 1 } },
};
// Objects (things.js owner): shadow: cascades, texels a side, distance (m) (gfx/shadow.js); forest: the tree levels of detail
// (gfx/trees.js): mesh and impostor distances (m), impostor frame size (px), canopy shell on (layers/objects.js).
// The clouds' shadow map (layers/clouds.js): texels a side, metres a texel, steps along each of the Sun's rays.
TIERS.medium.clouds.shadow = { size: 512, texel: 64, steps: 12 };
TIERS.high.clouds.shadow = { size: 1024, texel: 40, steps: 20 };
TIERS.low.shadow = { cascades: 1, size: 1024, distance: 400 };
TIERS.medium.shadow = { cascades: 2, size: 1536, distance: 1200 };
TIERS.high.shadow = { cascades: 3, size: 2048, distance: 2000 };
// mesh: trees drawn as meshes within (m), over the last `fade` m cross-faded to impostors; impostor: drawn within (m);
// grid x grid frames of `frame` px per form in the impostor atlas.
TIERS.low.forest = null;
TIERS.medium.forest = { mesh: 90, fade: 20, impostor: 2100, grid: 8, frame: 48 };
TIERS.high.forest = { mesh: 170, fade: 30, impostor: 3500, grid: 8, frame: 64 };
// ao: screen-space ambient occlusion and contact shadows from the resolved depth (gfx/occlusion.js): resolution as a
// fraction of the scene's, slices and steps a side of the horizon search, steps of the contact shadow's march. null: none
// (and no depth texture either). Memory: 4 bytes a scene pixel for the depth, 14 a pixel of the occlusion targets:
// 7.68 MB at 1280 x 800 (MEASURED 6 December, the gate's views). The high tier takes that inside its limit's headroom.
// The medium tier (phones, tablets) has none: with it both gate views pass the tier's memory limit (budgets.json) by
// 1.3 to 1.9 MB, and its frame time on a phone is not measured. { scale: 0.5, slices: 2, steps: 3, contact: 6 } is the
// setting tried for it.
TIERS.low.ao = null;
TIERS.medium.ao = null;
TIERS.high.ao = { scale: 0.5, slices: 3, steps: 4, contact: 10 };
// houses: the tile-wide buildings are drawn within this distance (m).
TIERS.low.houses = 2500; TIERS.medium.houses = 4500; TIERS.high.houses = 7000;

/**
 * What the page runs on, from what a page can read (all optional): `coarse` and `anyCoarse` the (pointer: coarse) and
 * (any-pointer: coarse) media queries, `touchPoints` navigator.maxTouchPoints, `ua` the user agent, `shortSide` the
 * screen's shorter side in CSS pixels. A touch device is any of: a coarse pointer, touch points, or a phone or tablet
 * user agent ("iPhone", "iPad", "Android", "Mobile"; an iPad asking for the desktop site says "Macintosh" with touch
 * points). It is a phone when its screen's shorter side is under 600 CSS pixels (every phone; no tablet), or its user
 * agent says iPhone or Android Mobile; otherwise a tablet. Anything else is a desktop.
 * Several signals because one can fail: an iPhone in an app's embedded web view reported the high tier, which before
 * this was chosen only when (pointer: coarse) did not match.
 */
export function deviceClass({ coarse = false, anyCoarse = false, touchPoints = 0, ua = "", shortSide = Infinity } = {}) {
  const phoneUa = /iPhone|iPod|Android.*Mobile|Mobile.*Android/.test(ua);
  const touch = coarse || anyCoarse || touchPoints > 0 || phoneUa || /iPad|Android|Mobile/.test(ua);
  if (!touch) return "desktop";
  return phoneUa || shortSide < 600 ? "phone" : "tablet";
}

/**
 * The tier to start with: `?quality=low|medium|high` if given; otherwise low without float render targets
 * (no HDR, so no bloom to spend on), medium on a phone or tablet (`device` from deviceClass, or the older
 * `coarsePointer` flag), high otherwise.
 */
export function chooseTier({ param, hdr, coarsePointer = false, device = null }) {
  if (param && TIERS[param]) return param;
  if (!hdr) return "low";
  const handheld = device ? device !== "desktop" : coarsePointer;
  return handheld ? "medium" : "high";
}

/**
 * The tier as drawn: TIERS[name] with a governor step's `shed` merged over it (one level deep: { clouds: {...} } replaces
 * the tier's clouds object) and its scene scale multiplied by `scale`. Returns the tier object itself when nothing changes,
 * so the pipeline reallocates only when a step does.
 */
export function effectiveTier(name, step = null) {
  const T = TIERS[name];
  if (!step || ((step.scale ?? 1) === 1 && !step.shed)) return T;
  return { ...T, ...(step.shed ?? {}), sceneScale: T.sceneScale * (step.scale ?? 1) };
}
