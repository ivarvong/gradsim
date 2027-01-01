// What the renderer makes room for, by device: the sizes of everything whose size is ours to choose, and the memory they
// must fit in. One table, so that "how much may a phone use" has one answer and one place to change it.
//
// The budget is GRAPHICS_MB. A page that takes more is ended by iOS without a word: on an iPhone with 12 GB (440 x 956
// points at 3x, 24 December 2026) a test page held 1,472 MB beside 300 MB of its own and was ended on the way to 1,536,
// and drew for three minutes at 60 frames a second with 1,035 held. The phone's 1,400 MB are 950 of graphics memory, PAGE_MB of the
// page's own arrays and objects, and 100 that come and go while it loads (that the two share one limit is assumed). An older phone
// has less, and none has been measured. tools/picture/shoot.mjs writes what a flight holds against both (gfx/gpu-ledger.js).
//
// A computer's line is what the same picture takes at 2880 x 1626 (2,006 MB) with room for 2560 x 1600 lit in full. It read 1,650 until the
// count was mended (gpu-ledger.js); nothing was added.
//
// Chosen once, when this module is read: the sizes are written into shaders. ?fit=phone or ?fit=full says which, for
// checks and for comparing the two on one machine.
import { deviceClass } from "../../gfx/quality.js";

export const GRAPHICS_MB = { full: 2100, phone: 950 }, PAGE_MB = { full: 1400, phone: 350 };

export const FITS = {
  full: {
    scale: null,                     // the internal picture's scale: 1 up to 2560 x 1600 pixels (renderer.js scaleFor)
    maxPixels: 2560 * 1600,
    shadow: 2048,                    // each sun cascade, texels a side
    art: 1,                          // the instruments' artwork: 1 = 4096 wide
    artSr71: 1,                      // the SR-71's, in eighths: 1 = 2048 x 6400, 4 pixels a millimetre of a dial
    registration: 4096,              // the painted registration, texels wide
    voxels: 96,                      // a cloud's shape, voxels a side (32 shapes)
    cloudMap: [1024, 1024, 512],     // the clouds' weather map, three nested levels
    cloudShadow: 1024,
    workers: 4,                      // startup jobs at once (gfx/jobs.js): each holds a copy of what it works on
    water: 4096,                     // the region's water field (4 m a texel)
    far: 1,                          // the far ground's tiers: 1 = as baked, 2 = every second post
    nearLayers: 2,                   // the boxes of ground about a flight between airports (globe.js near): two that fade into each other, or one written over
    farTravel: { heights: 1, slopes: 1, colour: 1 },   // the same for an aircraft that leaves them (globe.js travel), which holds three
    skyVisibility: 2048,
    photo: 320, materials: 224,      // tiles of the ground's photograph and its material map held at once
    cityPhoto: 512,                  // the same in a region with a city's photograph (0.6 m near its middle): a view down Manhattan asks for 500
    canopyMask: 4,                   // metres a texel
    vegmap: 1,                       // the photograph's vegetation raster, read by the page: every k-th pixel
    paint: 0.25,                     // the runway paint's map, metres a texel along the runway (0.125 across)
    // The trees: how far each level of detail and the single trees reach, and how many a list holds, as shares of a computer's.
    trees: { levels: 1, reach: 1, under: 1, lists: 1 },
    airframe: 1,                     // how finely the airplane you sit in is meshed (aircraft/c172/build.js detail)
    city: 220,                       // a city's buildings, MB (world/city.js)
    motionBlur: true,
    occlusion: { directions: 160, size: 3072, cabin: 2048 },   // the airframe's baked ambient occlusion
  },
  phone: {
    // A phone's own pixels are a third of a point: too many to light one by one. The scene is lit at half of them each
    // way and the frames are put together at full size (post.js temporal filter). In the cockpit view the cockpit stands
    // still on the screen, so its dials and letters come out at the screen's own sharpness.
    scale: 0.5,
    maxPixels: 1.6e6,
    shadow: 1280, art: 0.4, artSr71: 0.625, registration: 1024,
    voxels: 64, cloudMap: [512, 512, 256], cloudShadow: 512,
    workers: 3, water: 2048, far: 2, nearLayers: 1, farTravel: { heights: 2, slopes: 2, colour: 2 }, skyVisibility: 1024, photo: 144, cityPhoto: 176, materials: 128, canopyMask: 8, vegmap: 2, paint: 0.5,
    // A crown is 0.4 as many pixels tall as on a 1,600-line screen (the window is taller and the scene half its size): the levels change
    // nearer by a little less than that, and past 1,650 m, where a crown is 3 pixels, the canopy sheet stands for the trees.
    trees: { levels: 0.6, reach: 0.75, under: 0.67, lists: 0.5 },
    airframe: 0.5, city: 90,
    motionBlur: false,
    occlusion: { directions: 64, size: 2048, cabin: 1536 },
  },
};

/** "phone" or "full" for what the page can read of its device (all optional). */
export function fitName({ search = "", coarse = false, anyCoarse = false, touchPoints = 0, ua = "", shortSide = Infinity } = {}) {
  const asked = new URLSearchParams(search).get("fit");
  if (asked in FITS) return asked;
  return deviceClass({ coarse, anyCoarse, touchPoints, ua, shortSide }) === "desktop" ? "full" : "phone";
}
const here = () => {
  if (typeof location === "undefined") return {};
  const media = (q) => typeof matchMedia === "function" && matchMedia(q).matches;
  return { search: location.search, coarse: media("(pointer: coarse)"), anyCoarse: media("(any-pointer: coarse)"), touchPoints: globalThis.navigator?.maxTouchPoints ?? 0,
    ua: globalThis.navigator?.userAgent ?? "", shortSide: globalThis.screen ? Math.min(screen.width || Infinity, screen.height || Infinity) : Infinity };
};
/**
 * One size down, for a page whose graphics have failed on this device (again.js): a computer takes a phone's sizes, a phone
 * these in place of its own. Read from the page's session, or from a worker's address (gfx/jobs.js).
 */
export const SMALLER = { maxPixels: 7e5, workers: 1, shadow: 1024, photo: 96, materials: 96, cityPhoto: 112, trees: { levels: 0.5, reach: 0.6, under: 0.5, lists: 0.35 }, city: 60,
  occlusion: { directions: 64, size: 1536, cabin: 1024 } };
export const SMALLER_KEY = "gradsim.smaller";
const smaller = () => { try { return new URLSearchParams(here().search).has("smaller") || sessionStorage.getItem(SMALLER_KEY) === "1"; } catch { return false; } };
/** The starts of this tab that failed lately (again.js). */
export const AGAIN_KEY = "gradsim.again";
/** What comes in behind the first picture (renderer.js finish), and which of it this start does without because it ended the graphics before (again.js). */
export const PARTS = ["occlusion", "clouds", "objects", "surface", "vegetation"], WITHOUT_KEY = "gradsim.without";
export const WITHOUT = new Set((() => { try { return (sessionStorage.getItem(WITHOUT_KEY) ?? "").split(",").filter((p) => PARTS.includes(p)); } catch { return []; } })());
const own = fitName(here());
export const IS_SMALLER = smaller(), FIT_NAME = IS_SMALLER ? "phone" : own, FIT = IS_SMALLER && own === "phone" ? { ...FITS.phone, ...SMALLER } : FITS[FIT_NAME];

/** Every second post (or k-th) of a square or rectangular field of `n` numbers a post: box averages of k x k. */
export function thin(src, w, h, n, k) {
  if (k === 1) return { data: src, w, h };
  const W = w / k | 0, H = h / k | 0, out = new src.constructor(W * H * n), f = 1 / (k * k);
  for (let r = 0; r < H; r++) for (let c = 0; c < W; c++) for (let q = 0; q < n; q++) {
    let s = 0;
    for (let i = 0; i < k; i++) for (let j = 0; j < k; j++) s += src[((r * k + i) * w + c * k + j) * n + q];
    out[(r * W + c) * n + q] = s * f;
  }
  return { data: out, w: W, h: H };
}
