// The hero renderer (WebGPU, deferred, linear HDR): the render core shared by the lab page (main.js) and the flight
// page (flight-page.js). README.md beside this file has the frame layout and the pass order.
//
// ====================================================================================================================
// THE CONTRACT: what a page needs of its renderer.
// ====================================================================================================================
//
//   const r = await createHeroRenderer(canvas, opts)
//
// Nothing touches `canvas` until everything else has succeeded (device, data, every pipeline): the WebGPU context is
// taken as the last step, so a caller that catches a rejection has a canvas that nothing has touched. With
// opts.strict a shader or validation error during construction rejects too.
//
// opts (all optional unless said):
//   base        the baked world's directory with its trailing slash (web/world/). REQUIRED.
//   width, height, scale   output size in pixels (default: the canvas's own) and internal render scale (default: 1 up to
//               opts.maxPixels internal pixels, 2560 x 1600, then less: TAA upsamples).
//   month       1..12, the far field's Blue Marble month (default the one the region's far field was baked in, whatever
//               the date: Westchester is drawn in October, the others in the month of their photograph).
//   root        web/world/ itself, when `base` is a region's directory in it (the continental base is there).
//   shadow      cascade resolution (2048).  skip: a Set of "terrain" | "scenery" | "aircraft" | "lights" | "shadow".
//   imagery     false: do not load the airport's fine imagery.  state: initial values for r.S (below).
//   recorder    gfx/recorder.js createRecorder(): each part's main-thread time goes on its feature's line. Without one
//               nothing is wrapped. GPU bytes by feature are counted either way (r.ledger, gfx/gpu-ledger.js).
//   status(s)   progress text.   strict: see above.   night: overrides for NIGHT (below).
//   worldData   URL of the world module's out-of-git products (DATA.md; default world/data/ beside world/index.js).
//   late        true: resolve once a true picture can be drawn (sky, land, the airport and the aircraft), and leave the rest
//               for r.finish(rest): the clouds, the aircraft's baked occlusion, water, ground materials, buildings, roads
//               and trees. Until it resolves unsettled() names "objects". The finished picture is the same.
//   prepared    prepareAircraft(aircraft)'s promise, when the page has started it already.
//   aircraft    the airframe built at start: "c172" (default) or "sr71"; null for a page that flies nothing (observer-page.js).
//   country     files.js COUNTRY, its base a whole URL, for a flight that leaves the region low: the ground about the aircraft
//               (data/near.js) and the airports it comes to (world/country-airport.js). Without it, the far field alone.
//   observer    { hide: { lat, lon } }: the eye stands inside a building there, which is not drawn (world/city.js).
//   page        { world, anchor, controlGlass? } for the flight page's side (draw and the rest of B below): `world` is web/world.js
//               loadWorld's answer (its tile is the core's ground), `anchor` { lat, lon, elevation } the scene frame's
//               origin (the page's cameras arrive in north-east-down about it).
//
// A. The page's renderer interface (the flight page calls exactly these):
//
//   r.frame                 world.js localFrame(anchor): the scene frame the page's cameras are in.
//   r.draw(camera, width, height, focal, cy, sky, seconds, date, vehicle)      one frame, now.
//       camera   { eye, fwd, right, down }: Float64Array(3) each, metres and unit vectors, north-east-down in r.frame
//                (camera.js viewCamera: the page owns the view modes: cockpit, chase, tower, a posed camera).
//       width, height   the view in CSS pixels;  focal: the focal length in CSS pixels;  cy: the boresight's y, CSS
//                pixels from the top (the projection is off-centre vertically: the cockpit view looks over the panel).
//                The canvas's own pixel size is read each frame: a resize is followed (targets rebuilt, one at a time).
//       sky      sky.js at(): sun and moon { azimuth, altitude } in degrees (apparent), `illuminated` (the Moon's lit
//                fraction). The light is the Sun's, or by night the Moon's or the sky glow's (lightOf below).
//       seconds  flight time, s (animation: flashing lights, water, the propeller's turn between frames).
//       date     the instant drawn (a Date); passed to the instrument faces (the clock).
//       vehicle  the aircraft as the page has it, or null for none:
//                body { eye, fwd, right, down } (camera.js cameraFromSnapshot: the CORE's eye and the body axes, in
//                  r.frame, as interpolated by the page; the centre of gravity is derived from it, camera.js centreOfGravity),
//                view "cockpit" | "chase" | "tower" (near plane and shadow cascades), type ("c172" | "sr71"; any other type is
//                  not drawn; the SR-71 is built on its first frame),
//                pitch, roll, yaw (control positions -1..1: the surfaces, by the type's travel), controls { pitch, roll,
//                  yaw, trim, throttle, mixture, flaps 0..1, fuel } (the cabin's levers), rpm, onGround,
//                snapshot (the core's: flap_left, flap_right in degrees, engine_rpm, agl; lat, lon are NOT used),
//                readings, systems (instruments.js readPanel, readSystems: the instrument faces), date.
//   r.jumped()              the flight was moved (reset, a new start): drop the temporal history.
//   r.snap()                the next frame takes its exposure at once (captures).
//   r.settled() -> bool, r.unsettled() -> [names], r.pump(n)    streaming: imagery in, far shadow marched, exposure
//                converged; pump redraws the last frame (a paused page's settle loop makes progress through it).
//   r.tier(), r.setTier(name, step), r.sceneSize() -> { size, factor, step }   the tier and pacer scale the internal targets.
//   r.layers() -> [{ id, label, source, on }], r.setLayer(id, on)     terrain, scenery, aircraft, lights, shadows.
//   r.runwayLightsByDay(on), r.setReport(top), r.wet(w), r.inspect(id), r.debug(id, what), r.counters(), r.timing()
//                accepted; answers are empty or constant (the airport's lights are always on).
//   Any other name the page asks for answers a function that does nothing (warned once in the console).
//
// B. The lab page's side (main.js: stills, the bench, ?fly=1) and anything that owns its own camera:
//
//   r.S                     the look: cam, sunAz, sunEl (degrees), moon { az, el, illuminated } | null, mie, ev, tonemap,
//                           bloom, vignette, sharpen, cloud, exposure, autoExposure, taa, time, frame, debug, lightStep.
//   r.render({ cam, fs, mode })   one frame. cam: { eye, dir, up (W), near, and fov (vertical, radians) or tanX, tanY,
//                           centre [x, y] (the boresight in NDC) }; fs: the flight state in W (data/flight.js
//                           createFlight().state(): posW, bodyToW, surfaces, propAngle, rpm, controls, instruments) or
//                           null for no aircraft; mode: "cockpit" for the cabin's cascades.
//   r.cut()                 drop the temporal history (a camera change).
//   r.meterAndAdapt(instant), r.settle(frames, renderOne)   exposure from the last frame; a still converged.
//   r.resize(width, height, scale)   rebuild the size-dependent targets.
//   r.gpu, r.world, r.objects, r.model, r.scenery, r.terrain, r.prof, r.groundAt, r.imageryReady, r.size(), PASSES.
//
// Frame W (data/frame.js): x east, y metres above the ellipsoid, z = -north, affine in latitude and longitude about HPN.
// The page's scene frame is a true tangent plane at the runway threshold: draw() takes every point through geodetic
// coordinates into W, and every direction through north-east-down at that point, so the two agree at any distance.
import { c172State } from "../../aircraft/c172-state.js";
import { createControlGlass } from "./control-glass.js";
import { initGPU, tex, makeMipper, makeProfiler, m4, v3, compileBehind, passAgain, passByPipeline } from "./gpu.js";
import { FRAME_FLOATS } from "./shaders/common.js";
import { FIT, FIT_NAME, IS_SMALLER, WITHOUT, AGAIN_KEY } from "./fit.js";
import { createAtmosphere } from "./atmosphere.js";
import { createSkyVis } from "./skyvis.js";
import { createLighting } from "./lighting.js";
import { createPost } from "./post.js";
import { cameraFromQuery, incidentExposure, filmOf, lightLost } from "./camera.js";
import { groundFootprint } from "./clip-grid.js";
import { job, limitWorkers, prepareAsset } from "../../gfx/jobs.js";
import { turns, NEVER } from "../../gfx/turns.js";
import { createTerrain } from "./terrain.js";
import { makeGroundAt } from "./ground-at.js";
import { createScenery } from "./scenery.js";
import { createAircraft, prepareC172, prepareSR71 } from "./aircraft/index.js";
import { createLights } from "./lights.js";
import { createStars } from "./stars.js";
import { createClouds, PASS_NAMES as CLOUD_PASSES } from "./clouds/index.js";
import { loadHeroWorld } from "./data/world.js";
import { loadHeroObjects, loadPlaced, openWater } from "./data/objects.js";
import { surfaceAngles } from "./data/flight.js";
import { EARTH_R } from "./data/frame.js";
import { localFrame } from "../../world.js";
import { cameraIn, matricesOf, placed, sceneToW } from "./view.js";
import { airframeIn, withGateHooks } from "./gate-hooks.js";
import { collected, createLedger } from "../../gfx/gpu-ledger.js";
import { createHiZ } from "./hiz.js";

const RAD = Math.PI / 180;
// ?split=1 (the frame budget's per-module mode, tools/budget.py): the G-buffer and every shadow cascade are split into
// one render pass per drawer, each with its own GPU timestamps ("gb:terrain", "sh2:m0" = module 0 into cascade 2), and
// every cascade is redrawn every frame (the cost of a moving camera's refresh). The extra load/store of the targets
// between sub-passes costs a little, so the split frame is a bit slower than the real one; each drawer's own number
// is what it is for.
const SPLIT = typeof location !== "undefined" && new URLSearchParams(location.search).get("split") === "1";
const DRAWERS = ["terrain", "scenery", "aircraft", "m0", "m1", "m2", "m3"];
export const PASSES = ["weather0", "weather1", "weather2", "glass-v", "glass-h", "far-shadow", "outer-shadow", "sky-visibility", "stand-splat", "stand-probe", "grass-height", "grass-cull", "tree-cull", "ocean", "water", "water-sky", "aircraft-shadow", "sky-lut", "aerial", "env", "shadow0", "shadow1", "shadow2", "shadow3", "gbuffer", "hiz", "ao", "ao-blur", "lighting", "forward", "taa", "dof-pre", "dof-gather", "dof-fill", "dof-comp", "ltm", "bloom", "mb", "meter", "lens", "final", ...CLOUD_PASSES,
  "shB:base", "shB:m0", "shB:m1", "shB:m2", "shB:m3", ...[0, 1, 2, 3].flatMap((k) => Array.from({ length: 16 }, (_, i) => `shB${k}:s${i}`)), ...DRAWERS.map((d) => "gb:" + d), ...[0, 1, 2, 3].flatMap((k) => DRAWERS.map((d) => `sh${k}:${d}`)), "lamps:world", "plant"];

/**
 * Night. The frame has ONE directional light (README: F.sunDir, F.sunE) and the atmosphere's tables are per unit of its
 * illuminance, so by night the same slot carries the Moon (its direction, its illuminance: moonlit ground, a moonlit
 * sky, and the "sun's disc" is the Moon's, always drawn full), or with no useful Moon the sky's glow (a light from high
 * in the sky with no disc). All CHOSEN unless said:
 *   twilight   the Sun's horizontal illuminance (lux) against its altitude (degrees): the textbook figures (sunset
 *              about 400, end of civil twilight 3.4, nautical 0.008, astronomical 0.0006). The Sun stays the light
 *              while this is above the night light's; the swap is a cut (shadows turn in one frame).
 *   moonLux    the full Moon above the atmosphere; times the lit fraction squared (the phase law is steeper than the
 *              lit fraction: an APPROXIMATION).
 *   glowLux    horizontal illuminance of a suburban night sky with no Moon (light pollution near New York), from
 *              glowEl degrees up at azimuth glowAz (towards the city). ILLUSTRATIVE.
 *   sunFloor   the Sun is never the light below this altitude: the sky tables band and go purple deeper in twilight
 *              (SEEN at -8.9 degrees; -6 holds). Below it the twilight that is left (the table above) is added to the
 *              sky glow's light, so the scene's level is continuous through the swap.
 *   key        auto-exposure: middle grey (0.16) is the target by day; below keyHi cd/m^2 of scene luminance the target
 *              falls (log-linear) to keyLo x 0.16 at keyAt cd/m^2 and below, so night is dark, not grey; minScene is
 *              the least scene luminance metered (the exposure's ceiling: 0.16 x keyLo / minScene).
 *   lightStep  the airport lights' intensity step by night (by day: S.lightStep, 0.3): a runway's lights are turned
 *              down at night (FAA high intensity steps: 100, 20, 4, 0.8, 0.16 per cent).
 */
const Q_SHADOW_ALL = typeof location !== "undefined" && new URLSearchParams(location.search).get("q") === "ultra";   // ultra: scenery casts into every cascade
export const NIGHT = {
  twilight: [[0, 2.6], [-6, 0.53], [-12, -2.1], [-18, -3.2]], moonLux: 0.32, glowLux: 0.02, glowEl: 70, glowAz: 205, sunFloor: -7,
  keyHi: 10, keyAt: 0.01, keyLo: 0.22, minScene: 2e-4, lightStep: 0.02,
  // Set by world/city.js over a city: the most the meter may ask for (it reads the sky, and does not see the city's own light), and stops added by day.
  maxExposure: Infinity, ev: 0, contrast: 1, colour: 1, warm: 0, glowWarm: 1,
};
const SUN_E = [128000 * 1.03, 128000 * 1.0, 128000 * 0.955];   // above the atmosphere: 128 klx, slightly warm of D65
const dirOf = (az, el) => [Math.sin(az * RAD) * Math.cos(el * RAD), Math.sin(el * RAD), -Math.cos(az * RAD) * Math.cos(el * RAD)];

/** The Sun's horizontal illuminance in twilight, lux (NIGHT.twilight), for altitudes below the horizon. */
export function twilightLux(el, table = NIGHT.twilight) {
  if (el >= table[0][0]) return 10 ** table[0][1];
  for (let k = 1; k < table.length; k++) if (el >= table[k][0]) { const [a, b] = [table[k - 1], table[k]], t = (el - a[0]) / (b[0] - a[0]); return 10 ** (a[1] + (b[1] - a[1]) * t); }
  return 10 ** table[table.length - 1][1];
}

/** The frame's one light for the look S: { source: "sun" | "moon" | "glow", dir (unit, W), E [r, g, b] lux, disc (cos of its angular radius; 2 = none) }. */
export function lightOf(S, N = NIGHT) {
  const sun = { source: "sun", dir: dirOf(S.sunAz, S.sunEl), E: SUN_E, disc: Math.cos(0.2666 * RAD) };
  if (S.sunEl >= 0) return sun;
  const m = S.moon, moonE = m && m.el > 0 ? N.moonLux * (m.illuminated ?? 1) ** 2 : 0, moonH = moonE * Math.sin(Math.max(0, m?.el ?? 0) * RAD);
  const tw = twilightLux(S.sunEl, N.twilight);
  if (S.sunEl > N.sunFloor && tw >= Math.max(moonH, N.glowLux)) return sun;
  // Below the floor what is left of the twilight is carried by the sky's light (blue, from above), so the swap keeps
  // the scene's level: only the light's direction and colour change in that frame.
  const skyH = Math.max(N.glowLux, tw);
  if (moonH >= skyH) return { source: "moon", dir: dirOf(m.az, m.el), E: [moonE * 1.0, moonE * 0.97, moonE * 0.90], disc: Math.cos(0.259 * RAD) };
  const e = skyH / Math.sin(N.glowEl * RAD), k = N.glowLux / (N.glowLux + Math.max(0, tw - N.glowLux)), c = [0.72 + 0.28 * k, 0.84 + 0.02 * k, 1.0 - 0.32 * k].map((v, i) => v + (1 - N.glowWarm) * k * [-0.04, 0.02, 0.14][i]);   // over the city itself: white LED streets under a camera's balance
  return { source: "glow", dir: dirOf(N.glowAz, N.glowEl), E: [e * c[0], e * c[1], e * c[2]], disc: 2 };
}

/**
 * The aircraft's own lamps (render.js defaultLamps' state.lights): out when the main bus is dead. Only the Cessna has
 * an electrical model; the core reports 0 V for every other type (core/src/snapshot.rs), which is no reading, not a
 * dead bus. The panel: an automatic dimmer over civil twilight, until there is a rheostat.
 */
export function aircraftLights(type, bus, sunEl, landing) {
  if (type === "c172" && (bus ?? 28) < 18) return { landing: false, nav: false, strobe: false, beacon: false, panel: 0 };
  return { landing, panel: Math.max(0, Math.min(1, (2 - sunEl) / 8)) };
}

/** The auto-exposure's target for a scene of log-average luminance `scene` cd/m^2: middle grey by day, darker by night. */
export function exposureFor(scene, ev = 0, N = NIGHT) {
  const L = Math.max(scene, N.minScene);
  const t = Math.min(1, Math.max(0, Math.log(N.keyHi / L) / Math.log(N.keyHi / N.keyAt)));
  return 0.16 * (1 + (N.keyLo - 1) * t) / L * 2 ** ev;
}

limitWorkers(FIT.workers);
/** The airframe's meshes, made in workers: needs neither the world nor the graphics chip, so a page may start it first (opts.prepared). */
export const prepareAircraft = (type, { late = false } = {}) => (type === "sr71" ? prepareSR71() : prepareC172({ lateLods: late }));
/** The objects of a place that has none baked, and an airport's lights where there are none. */
const nothingStands = () => loadHeroObjects("", { only: ["trees", "buildings"], manifest: {}, groundAt: () => 0 });
const NO_LIGHTS = { count: 0, lights: new Float32Array(0), aim: new Float32Array(0), papi: [] };
/** What stands in for the airframe where nothing flies (opts.aircraft: null). */
const NO_MODEL = { parts: [], lods: [], lights: {}, reach: 4 };
const NO_AIRCRAFT = { update() {}, draw() {}, drawShadow() {}, drawForward() {} };

export async function createHeroRenderer(canvas, opts = {}) {
  const status = opts.status ?? (() => {});
  const SKIP = opts.skip ?? new Set(), HIDDEN = new Set();   // HIDDEN: the layers the page has turned off (pageSide LAYERS), for the modules' parts
  const N = { ...NIGHT, ...(opts.night ?? {}) };
  if (!opts.base) throw new Error("createHeroRenderer: opts.base (the world's directory) is required");
  const mark = name => performance.mark("sim:hero-" + name);
  mark("start");
  const gpu0 = await initGPU(null), ledger = createLedger(gpu0.device);
  // Every part gets the GPU through its feature's line in the ledger (gfx/frame-budget.data.js); this file's own is "frame".
  const own = (feature) => ledger.gpu(gpu0, feature), gpu = own("frame"), rec = opts.recorder ?? null;
  const spans = (part, feature, ...methods) => (rec ? rec.wrap(part, feature, methods) : part);
  // For a report of a failure (gpu.js story): which start and which size it is, the memory now and at its peak, the pictures drawn, the light the meter reads.
  const startNumber = (() => { try { return 1 + (JSON.parse(sessionStorage.getItem(AGAIN_KEY))?.past?.length ?? 0); } catch { return 1; } })();
  let luxSeen = null, dark = 0, darkReadings = 0;   // dark: since when the meter has found no light
  gpu0.more = () => `start=${startNumber} size=${FIT_NAME}${IS_SMALLER ? "-smaller" : ""}${WITHOUT.size ? "-without-" + [...WITHOUT].join("-") : ""} mb=${Math.round(ledger.total() / 1e6)}/${Math.round(ledger.peak() / 1e6)} frames=${S?.frame ?? 0} lux=${luxSeen === null ? "unread" : Number(luxSeen.toPrecision(2))}`;
  mark("gpu");
  // Observe errors immediately while the world loads, then propagate at
  // the join so the page can fall back before the canvas has been attached.
  // Only the airframe the page flies is built (opts.aircraft, "c172" by default): the other's meshes and baked
  // occlusion are never made for a flight that does not draw it.
  // `null`: the page flies nothing (observer-page.js), and no airframe is built at all.
  const firstType = opts.aircraft === null ? null : opts.aircraft ?? "c172";
  const aircraftData = (firstType === null ? Promise.resolve(NO_MODEL) : opts.prepared ?? prepareAircraft(firstType, { late: !!opts.late })).then(model => ({ model }), error => ({ error }));
  const { device } = gpu;
  const t0 = performance.now();
  const mipper = await makeMipper(gpu);
  const prof = makeProfiler(gpu, PASSES);
  const MAX_PIXELS = opts.maxPixels ?? FIT.maxPixels;
  const scaleFor = (w, h, s) => s ?? opts.scale ?? Math.min(FIT.scale ?? 1, Math.sqrt(MAX_PIXELS / Math.max(1, w * h)));

  // ---- uniforms ----
  const FU = new Float32Array(FRAME_FLOATS);
  const frameBuffer = device.createBuffer({ size: FU.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  // Four cascades, two top-down frames for the reference mode's height-field captures (pt.js), then the aircraft's own
  // shadow layer (index 6; shadow array layer 4).
  const shadowFrames = [0, 1, 2, 3, 4, 5, 6].map(() => device.createBuffer({ size: FU.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }));
  const AC_FRAME = 6, AC_LAYER = 4, BACK_LAYER = 5;
  const SU = new Float32Array(104);
  const shadowBuffer = device.createBuffer({ size: SU.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });

  // ---- data ----
  status("loading world");
  const base = opts.base;
  const world = await loadHeroWorld(base, { month: opts.month, root: opts.root, begin: opts.begin, country: opts.country });
  mark("world");
  const { frame } = world;
  const Q = new URLSearchParams(globalThis.location?.search ?? "");
  if (opts.page && !Q.has("q")) Q.set("q", "high");
  // These modules depend on the world, but never on a particular aircraft.
  const late = !!opts.late;
  // Started late they wait for the workers the first picture needs (the aircraft's and the airport's): a phone has few fast cores.
  let airportPlaced; const firstWorkers = Promise.all([aircraftData, new Promise((r) => { airportPlaced = r; })]);
  const jobs = (opts.sceneryModules ?? []).map(({ name, prepare, create }) => ({
    name, create, prepare, data: (late ? firstWorkers : Promise.resolve()).then(() => prepare({ world, frame, Q, wind: opts.page?.wind }))
      .catch(e => { console.warn(name + " preparation failed:", e); return null; }),
  }));
  const groundAt = makeGroundAt(world);
  status("loading objects");
  // A building whose centre the water mask (NHD, shrunk where the 0.6 m photograph shows land) calls open water is not drawn.
  const isWater = openWater(world.water);
  // The sky page's eye stands where it stands: an airport more than 5 km off is drawn from a coarser map (JFK's is 260 MB at a runway's detail).
  const standing = opts.observer?.hide && frame.toW(opts.observer.hide.lat, opts.observer.hide.lon), airportDetail = standing && Math.hypot(standing[0], standing[2]) > 5000 ? { maxTexels: 1024 } : {};
  const objectOpts = { groundAt: (lat, lon) => { const [x, , z] = frame.toW(lat, lon); return groundAt(x, z); }, isWater, manifest: world.manifest, ...airportDetail };
  // Late, the airport is placed, and the ground's maps are made, by workers while the terrain starts here.
  // A place made on the way (data/made.js) has none of them: its airport is the country's (world/country-airport.js).
  const objects = world.made ? await nothingStands() : late ? { trees: null, buildings: null, roads: null, airport: null } : await loadHeroObjects(base, objectOpts);
  const airport = late && !world.made ? loadPlaced(base, world, ["airport"], { ...objectOpts, maxTexture: Math.min(8192, device.limits.maxTextureDimension2D) }) : null;
  Promise.resolve(airport).catch(() => {}).then(airportPlaced);   // a failure is told where it is awaited
  const maps = world.made ? world.made.maps : late ? (({ geoidAt, ...terrain }) => prepareAsset("terrain", { terrain, fine: world.fine, canopy: world.canopy }))(world.terrain) : null;
  if (!late) mark("objects");

  // ---- targets that do not depend on the output's size ----
  const GB = ["rgba8unorm-srgb", "rgba16float", "rgba8unorm", "rg16float"];
  const SHADOW = opts.shadow ?? FIT.shadow;
  // Layers: cascades 0-3, the aircraft's (AC_LAYER), the back cascade a time-sliced refresh is built in (BACK_LAYER).
  const shadowT = tex(gpu, "shadow", "depth32float", SHADOW, SHADOW, "rsco", { layers: 6 });
  const shadowViews = [0, 1, 2, 3, 4, 5].map((k) => shadowT.createView({ dimension: "2d", baseArrayLayer: k, arrayLayerCount: 1 }));

  // ---- systems ----
  status("building renderer");
  const atmo = await createAtmosphere(own("sky"), frameBuffer, mipper);
  // ?sv=0: no large-scale sky visibility or bounce (skyvis.js), for A/B against the reference.
  const SKYVIS_ON = (typeof location !== "undefined" ? new URLSearchParams(location.search).get("sv") : null) !== "0";
  const SKYVIS_BOUNCE = (typeof location !== "undefined" ? new URLSearchParams(location.search).get("svb") : null) === "1";
  const terrain = await createTerrain(own("terrain"), frameBuffer, shadowFrames, world, objects, mipper, GB, status, { vegetation: !!opts.vegetationModule, prof, maps, travel: firstType === "sr71" || !!opts.country, later: !world.made, near: opts.country ?? null });
  if (late) { if (airport) objects.airport = (await airport).airport; mark("objects"); }
  const skyVis = await createSkyVis(own("terrain"), terrain, { bounce: SKYVIS_BOUNCE, prof });
  const sceneryHeld = [];
  const buildScenery = () => createScenery(collected(own("scenery"), sceneryHeld), frameBuffer, shadowFrames, objects, GB, world.imagery.albedoScale, { trees: !opts.vegetationModule });
  // Late: nothing stands there until finish() has read the buildings.
  const none = { trees: 0, treeTris: 0, rects: 0, shadowTris: 0 };
  let sceneryIn = null;
  const passOn = (k) => (...a) => { if (sceneryIn) { sceneryIn.buildingsOff = scenery.buildingsOff; sceneryIn[k](...a); } };
  const scenery = late ? { get stats() { return sceneryIn?.stats ?? none; }, buildingsOff: false, draw: passOn("draw"), drawShadow: passOn("drawShadow"), traceData: () => sceneryIn?.traceData() ?? null } : await buildScenery();
  mark("terrain");
  // The flight page is the 60 fps tier though its address does not say q=high (Q above). The Cessna still picks its tiers as
  // on the lab page: changing that changes what visitors see.
  const acOpts = (type) => (type === "sr71" ? { high: Q.get("q") === "high" } : {});
  const recordAircraft = (a) => spans(a, "aircraft", "update", "draw", "drawShadow", "drawForward");
  async function startAircraft() {
    const { model, error } = await aircraftData;
    if (error) throw error;
    if (firstType === null) return { model, aircraft: NO_AIRCRAFT };
    const aircraft = recordAircraft(await createAircraft(own("aircraft"), frameBuffer, shadowFrames, model, GB, atmo, { ...acOpts(firstType), late }));
    mark("aircraft");
    status("aircraft");
    return { model, aircraft };
  }
  const lights = await createLights(own("lights"), frameBuffer, objects.airport?.lights ?? NO_LIGHTS, atmo);
  const stars = opts.page ? await createStars(own("sky"), frameBuffer, atmo, async () => {
    const root = opts.root ?? base, { stars: file } = await (await fetch(new URL("world.json", root))).json();
    return (await fetch(new URL(file.file, root), { priority: "low" })).arrayBuffer();   // asked for when the first frame is drawn: the picture doesn't wait for them
  }, async () => {
    const root = opts.root ?? base, map = (await (await fetch(new URL("regions.json", root))).json()).sky?.moon_albedo;
    return map && { bytes: await (await fetch(new URL(map.file, root), { priority: "low" })).arrayBuffer(), mean: map.near_side_mean };
  }, mipper) : null;
  const hiz = createHiZ(own("lighting"), { onDemand: !!opts.page });
  spans(atmo, "sky", "buildStatic", "update"); spans(terrain, "terrain", "update", "draw", "drawShadow"); spans(skyVis, "terrain", "update");
  spans(scenery, "scenery", "draw", "drawShadow"); spans(lights, "lights", "setDynamic", "update", "draw"); spans(hiz, "lighting", "encode");
  // A module's feature: the job's (the flight page names them), else its own `feature`, else by what it is.
  const MODULE_METHODS = ["update", "encodeCull", "encodeBeforeGeometry", "drawShadow", "drawGBuffer", "encodeAfterLighting", "drawForward", "encodeAfterClouds"];
  const recordModule = (m, feature) => m && spans(m, m.feature ?? feature ?? (m.name === "veg" ? "vegetation" : "surface"), ...MODULE_METHODS);
  let turnNow = NEVER;   // finish()'s: long work of a part that arrives while frames are drawn asks it when to stop for one
  const sceneryCtx = { wind: opts.page?.wind, turn: () => turnNow(), own, night: N, hidden: HIDDEN, spans, prof, hiz, worldData: opts.worldData ?? null, gpu: own("surface"), frameBuffer, shadowFrames, shadowBuffer, shadowT, mipper, terrain, scenery, lights, SKIP, base, GB, atmo, world, objects, groundAt, frame, Q, canvas, observer: opts.observer ?? null, country: opts.country ?? null, join, caughtUp };
  async function startScenery(job) {
    try {
      const m = recordModule(await job.create({ ...sceneryCtx, gpu: own(job.name), late }, late && job.name === "surface" ? null : await job.data), job.name);   // the surface's is for its rest()
      if (m && job.name === "vegetation") for (const k of ["drawShadow", "drawGBuffer"]) { const f = m[k]; m[k] = function (...a) { if (!HIDDEN.has("scenery")) return f.apply(this, a); }; }
      mark(job.name);
      return m;
    } catch (e) { console.warn(job.name + " failed to start:", e); return null; }
  }
  // Shared Hi-Z (hiz.js) is resized before setTargets so that modules can
  // bind the depth pyramid for the next frame's occlusion culling.
  // Surface and vegetation are independent. Preserve registration order for
  // drawing, regardless of which factory finishes its uploads first.
  const [initial, clouds, sceneryModules] = await Promise.all([
    startAircraft(),
    createClouds(own("clouds"), frameBuffer, atmo, { weather: opts.clouds?.weather ?? "off", quality: opts.clouds?.quality ?? {}, late }),
    // Late, only what the first picture stands on: the airport (world/index.js FIRST).
    Promise.all(jobs.map((job) => (late && job.name !== "surface" ? null : startScenery(job)))).then(mods => { status("scenery"); return mods; }),
  ]);
  spans(clouds, "clouds", "update", "encodeShadow", "encodeMarch", "encode");
  const MODS = sceneryModules.filter(Boolean);
  let arrivals = 0, moves = 0, tierSet = null;   // parts joined since the start; times the land went on with the aircraft; the page's last setTier
  let { model, aircraft } = initial;
  // The fleet: the vehicle's type (the page's vehicle.type) picks the aircraft drawn. opts.aircraft is built at start;
  // the other the first time a frame asks for it, in the background: until it is ready no aircraft is drawn. web/aircraft/sr71-state.js gives its engines' state (readSr71) and the flames' shock cells (plume).
  const fleet = { [firstType]: { model, aircraft } };
  let acType = firstType, acLoading = null, acTargets = null, sr71Fns = firstType === "sr71" ? await import("../../aircraft/sr71-state.js") : null;
  function useAircraft(type) {
    if (type === acType) return true;
    const f = fleet[type];
    if (f) { ({ model, aircraft } = f); acType = type; AC_R = radiusOf(model); if (acTargets) aircraft.setTargets?.(acTargets); prev = null; return true; }
    if ((type === "sr71" || type === "c172") && !acLoading) acLoading = (async () => {
      if (type === "sr71") sr71Fns = await import("../../aircraft/sr71-state.js");
      const m = await (type === "sr71" ? prepareSR71() : prepareC172());
      fleet[type] = { model: m, aircraft: recordAircraft(await createAircraft(own("aircraft"), frameBuffer, shadowFrames, m, GB, atmo, acOpts(type))) };
      releaseMeshes(m);
    })().catch((e) => { console.error("hero renderer: the " + type + " could not be built:", e); fleet[type] = null; });
    return false;
  }
  // The reference mode (pt.js) is built the first time S.pt is set, and a failure only turns it off: it can never
  // stop the renderer from starting.
  let pt = null, ptState = "off";   // off | building | on | failed
  function ensurePt() {
    if (ptState !== "off") return;
    ptState = "building";
    import("./pt.js").then(startPt).catch((e) => { ptState = "failed"; S.pt = false; console.warn("reference mode is off: it failed to start:", e); });   // fetched only here: no flight needs it
  }
  async function startPt({ createPathTracer, treesAsModuleTrace }) {
    device.pushErrorScope("validation");
    // Trees and buildings near the aircraft are traced as triangles (scenery.traceData); skipped scenery stays out.
    // A module that offers trace() (README "Reference mode") has its geometry traced as instanced triangles; ?ptmod=trees
    // routes the scenery trees through that interface instead of the native tree path (a test of the interface).
    const sceneTd = SKIP.has("scenery") ? null : scenery.traceData?.() ?? null;
    const viaModule = moduleCtx.Q.get("ptmod") === "trees" && sceneTd?.trees;
    let modTrace = null;
    try { modTrace = viaModule ? treesAsModuleTrace(sceneTd) : MODS.find((m) => m.trace)?.trace() ?? null; } catch (e) { console.warn("reference mode: the module's trace() failed; it is not traced:", e); }
    const p = await createPathTracer(gpu, frameBuffer, shadowFrames.slice(4, 6), atmo, model, GB, viaModule ? { ...sceneTd, trees: null } : sceneTd, modTrace), err = await device.popErrorScope();
    if (err) throw new Error(err.message);
    p.setTargets(T.g, T.opaqueView); pt = p; ptState = "on";
  }
  // ---- modules (README.md "Modules"): passes owned by other directories, registered by factory ----
  const moduleCtx = { ...sceneryCtx, model };
  // A module drawn before the terrain in the G-buffer (front to back): m.occluder, or veg/ (it covers the ground).
  const occluder = (m) => m.occluder ?? m.name === "veg";
  for (const make of opts.modules ?? []) { try { const m = await make({ ...moduleCtx, gpu: own(make.feature ?? (make.name === "worldModule" ? "surface" : "vegetation")) }); if (m) MODS.push(recordModule(m, make.feature)); } catch (e) { console.warn("module failed to start:", e); } }

  /** Everything whose size is the output's: the G-buffer, the lighting pass and its HDR target, the post chain. */
  async function buildTargets(ow, oh, scale) {
    const rw = Math.max(1, Math.round(ow * scale)), rh = Math.max(1, Math.round(oh * scale));
    const gAlbedo = tex(gpu, "g albedo", GB[0], rw, rh, "rs"), gNormal = tex(gpu, "g normal", GB[1], rw, rh, "rs"), gMat = tex(gpu, "g mat", GB[2], rw, rh, "rs"), gMotion = tex(gpu, "g motion", GB[3], rw, rh, "rs");
    const depth = tex(gpu, "depth", "depth32float", rw, rh, "rs");
    const g = { w: rw, h: rh, albedoView: gAlbedo.createView(), normalView: gNormal.createView(), matView: gMat.createView(), motionView: gMotion.createView(), depthView: depth.createView() };
    hiz.resize(rw, rh, g.depthView);   // before setTargets: a module rebinds ctx.hiz.view there
    acTargets = g; aircraft.setTargets?.(g);   // aircraft/render.js: its lamps' pass reads the G-buffer
    const made = [];   // everything the lighting pass and the post chain create at this size: resize destroys it
    const lighting = await createLighting(collected(own("lighting"), made), frameBuffer, shadowBuffer, atmo, g, clouds);
    lighting.bind(shadowT.createView({ dimension: "2d-array" }), terrain.farShadowT.createView(), skyVis.view, terrain.farShadow2T.createView());
    const post = await createPost(collected(own("post"), made), frameBuffer, { ow, oh, atmo, clouds, state: () => S });   // S: the look and S.camera (camera.js); read per frame
    spans(lighting, "lighting", "encode"); spans(post, "post", "encode", "meter");
    post.setInputs(lighting.hdrView, g.motionView, g.depthView);
    // Modules that read the frame's own targets (README "Modules": setTargets) get them whenever they are rebuilt.
    for (const m of MODS) { try { await m.setTargets?.({ g, hdr: lighting.hdr, hdrView: lighting.hdrView, w: rw, h: rh }); } catch (e) { console.warn("module setTargets failed:", e); } }
    const opaqueView = MODS.find(m => m.lightingTarget)?.lightingTarget ?? lighting.hdrView;
    pt?.setTargets(g, opaqueView);
    clouds.resize({ depthView: g.depthView, hdrView: lighting.hdrView, width: rw, height: rh });
    return { ow, oh, scale, rw, rh, g, lighting, opaqueView, post, made, textures: [gAlbedo, gNormal, gMat, gMotion, depth] };
  }
  const ow0 = opts.width ?? canvas.width, oh0 = opts.height ?? canvas.height;
  const glass = opts.page?.controlGlass ? await createControlGlass(own("panel"), canvas) : null;
  let T = await buildTargets(ow0, oh0, scaleFor(ow0, oh0));
  mark("targets");
  let imageryDone = opts.imagery === false;
  const imageryReady = opts.imagery === false ? Promise.resolve(0) : terrain.loadImagery().then((n) => { imageryDone = true; return n; });
  if (opts.strict) {
    await Promise.all(gpu0.checks); await device.queue.onSubmittedWorkDone();
    if (gpu.errors.length) throw new Error("hero renderer: " + gpu.errors[0]);
  }
  // Last: the canvas. Before this line a failure leaves it untouched.
  await gpu0.flight?.idle();   // the first picture is not the last of a long queue
  gpu.attach(canvas, !!glass);
  mark("attached");

  // ---- state ----
  const S = {
    cam: "chase", sunAz: 108.91, sunEl: 6.59, sunTime: null, moon: null,
    mie: 5, ev: 0, tonemap: 0, bloom: 0.05, vignette: 0.35, sharpen: 1, cloud: 0,
    exposure: 1e-4, autoExposure: true, taa: true, time: 0, frame: 0, playing: false, debug: 0, landingLight: false,
    pt: false, ptSpp: 512, ptBounces: 4, ptView: 0,   // the reference mode (pt.js): on, samples to accumulate, bounces, view (0 all, 1 sun only, 2 no sun, 3 irradiance)
    ...(opts.state ?? {}),
  };
  // An asynchronous meter sample belongs to the view it measured. Do not
  // consume a new time-of-day request with an old frame still on the GPU.
  let meterEpoch = 0;
  let drawnKey = "", drawnMode = null;   // the view of the last frame when the aircraft was drawn in it ("cockpit": the panel is in view)
  let prev = null, cascades = [], light = lightOf(S, N), exposureSteady = false, snapExposure = false, sinceCut = 0;
  const HALTON = Array.from({ length: 64 }, (_, i) => { const h = (b) => { let f = 1, r = 0, k = i + 1; while (k > 0) { f /= b; r += f * (k % b); k = Math.floor(k / b); } return r; }; return [h(2) - 0.5, h(3) - 0.5]; });

  function cascadeMatrix(cam, n, f, tanD, sun, k, res, slack = 1.02) {
    let c = Math.min((f + n) * (1 + tanD * tanD) / 2, f);
    const rFit = Math.sqrt((f - c) ** 2 + (f * tanD) ** 2), r = Math.ceil(rFit * slack);
    return { ...cascadeAt(v3.add(cam.eye, v3.scale(cam.dir, c)), r, rFit, cam.eye, sun, res), far: f };   // far: what stands beyond it is not lit through this cascade
  }
  /** A cascade of radius r about a (raw) centre, snapped to its texels, its matrix relative to eye. */
  function cascadeAt(centre, r, rFit, eye, sun, res) {
    const cam = { eye };
    const right = v3.norm(v3.cross([0, 1, 0], sun)), up = v3.cross(sun, right);
    const texel = 2 * r / res;
    // Snap the centre to whole texels in light space, in absolute world coordinates, so the map does not swim.
    const sx = Math.round(v3.dot(centre, right) / texel) * texel, sy = Math.round(v3.dot(centre, up) / texel) * texel, sz = v3.dot(centre, sun);
    const snapped = v3.add(v3.add(v3.scale(right, sx), v3.scale(up, sy)), v3.scale(sun, sz));
    const off = v3.sub(snapped, cam.eye);
    const view = m4.viewFromBasis(right, up, sun);
    const tr = m4.identity(); tr[12] = -off[0]; tr[13] = -off[1]; tr[14] = -off[2];
    const back = gpu.features.has("depth-clip-control") ? 2500 : 7000;
    const proj = m4.ortho(-r, r, -r, r, -(r + back), r);
    return { m: m4.mul(proj, m4.mul(view, tr)), r, rFit, texel, centre: snapped, right, up };
  }

  // ---- cached shadow cascades ----
  // Cascades 1..3 hold only static casters (terrain, trees, buildings, modules' objects): each is re-rendered only when
  // the slice of the view it must cover leaves the square it was rendered for (6 % slack), when the light or what is
  // drawn changes, or when it is 90 frames old (streamed data), and at most one by age per frame. Between refreshes
  // the lighting pass looks it up through the matrix it was rendered with times the camera's motion since: positions
  // are camera-relative and curved (shaders/common.js curve), and moving the camera by D changes a point's curved
  // coordinates by an affine map (x + Dx, y + Dy - (x Dx + z Dz) / R - |Dxz|^2 / 2R, z + Dz), so the lookup is exact.
  // The aircraft is in none of them: it has its own layer, re-rendered every frame (below). Cascade 0 (the nearest,
  // tens of metres) is rendered every frame. ?shcache=0 renders every cascade every frame (the A/B reference).
  // ?cs=0: no screen-space contact shadows (lighting.js contactShadow).
  // ?acl=0: the aircraft casts no shadow from its own layer (it then casts none at all: it is not in the cascades).
  const AC_LAYER_ON = (typeof location !== "undefined" ? new URLSearchParams(location.search).get("acl") : null) !== "0";
  const CONTACT = (typeof location !== "undefined" ? new URLSearchParams(location.search).get("cs") : null) !== "0";
  const SH_CACHE = (typeof location !== "undefined" ? new URLSearchParams(location.search).get("shcache") : null) !== "0";
  const cached = [null, null, null, null];
  let shadowRefresh = [true, true, true, true];
  function motionMatrix(dEye) {
    const [dx, dy, dz] = dEye;
    return new Float32Array([1, -dx / EARTH_R, 0, 0, 0, 1, 0, 0, 0, -dz / EARTH_R, 1, 0, dx, dy - (dx * dx + dz * dz) / (2 * EARTH_R), dz, 1]);
  }
  // Time-sliced refresh (?shslice=0: off). A cascade whose view has used SLICE_AT of its slack is rebuilt ahead of need
  // in BACK_LAYER, one step a frame (terrain + scenery, then each module's slices: m.shadowSlices, drawShadow's 5th
  // argument { i, n }), centred where the view will be when it is done; the last step copies it into place. Only when
  // the view outruns a cascade before its rebuild is done is it redrawn whole in one frame (the old path).
  const SLICED = (typeof location !== "undefined" ? new URLSearchParams(location.search).get("shslice") : null) !== "0";
  const SLICE_AT = 0.3;
  const SHDBG = (typeof location !== "undefined" ? new URLSearchParams(location.search).get("shdbg") : null) === "1";
  let build = null, lastCentres = null;
  const used = (c, w) => { const d = v3.sub(w.centre, c.centre), sl = Math.max(1e-3, c.r - w.rFit); return Math.max(Math.abs(v3.dot(d, c.right)), Math.abs(v3.dot(d, c.up))) / sl; };
  function buildSteps() {
    const steps = [{ base: true }];
    for (const m of MODS) { if (!m.drawShadow) continue; const n = Math.max(1, m.shadowSlices ?? 1); for (let i = 0; i < n; i++) steps.push({ m, i, n }); }
    return steps;
  }
  let emptied = false;   // the view is above every caster: the cascades are clear, and stay so
  function planCascades(want, eye, sun, key) {
    const refresh = [true, false, false, false];
    // From more than the last cascade's reach (9 km) above the ground no ground, tree or house is in any of them: clear
    // them once, then draw none until the view comes down again. (The aircraft has its own layer.)
    const T = world.terrain, over = (v, a, d, n) => (v - a) / d >= 0 && (v - a) / d <= n - 1;
    const above = over(eye[0], T.x0, T.dx, T.cols) && over(eye[2], T.z0, T.dz, T.rows) ? eye[1] - 600 : eye[1] - 4500;   // the region's and the continent's highest ground
    if (SH_CACHE && above > 9500) {
      const first = !emptied; emptied = true; build = null; lastCentres = null;
      for (let k = 0; k < 4; k++) cached[k] = { ...want[k], eye: eye.slice(), key: null, frame: S.frame };
      return refresh.fill(first);
    }
    emptied = false;
    let byAge = false;
    const vC = lastCentres ? want.map((w, k) => v3.sub(w.centre, lastCentres[k])) : want.map(() => [0, 0, 0]);
    lastCentres = want.map((w) => w.centre);
    for (let k = 1; k < 4; k++) {
      const c = cached[k], w = want[k];
      let ok = SH_CACHE && c && c.key === key && c.r === w.r;
      if (ok) ok = used(c, w) <= 1;
      if (!ok) { refresh[k] = true; if (build?.k === k) build = null; }
    }
    if (build && (build.key !== key || build.want.r !== want[build.k].r)) build = null;
    // Start a build for the cascade nearest its edge (or the oldest past 90 frames), one at a time.
    if (SLICED && SH_CACHE && !SPLIT && !build) {
      let best = -1, bu = SLICE_AT;
      for (let k = 1; k < 4; k++) if (!refresh[k]) { const u = used(cached[k], want[k]) + (S.frame - cached[k].frame > 90 ? 1 : 0); if (u > bu) { bu = u; best = k; } }
      if (best > 0) {
        const steps = buildSteps(), w = want[best];
        // Where the view's slice of this cascade will be when the build is done (its centre's motion per frame).
        const ahead = v3.add(w.centre, v3.scale(vC[best], steps.length + 2));
        const nb = { ...cascadeAt(ahead, w.r, w.rFit, eye, sun, SHADOW), far: w.far, eye: eye.slice(), key, frame: S.frame };
        build = { k: best, want: nb, steps, i: 0, key };
      }
    }
    if (!SLICED) for (let k = 1; k < 4; k++) if (!refresh[k] && !byAge && S.frame - cached[k].frame > 90) { refresh[k] = true; byAge = true; }
    for (let k = 0; k < 4; k++) if (refresh[k]) cached[k] = { ...want[k], eye: eye.slice(), key, frame: S.frame };
    return refresh;
  }
  /** The aircraft's shadow layer: an orthographic map along the light over the aircraft's bounding sphere. */
  function radiusOf(m) {
    if (m.reach) return m.reach;
    let r = 0;
    for (const p of m.parts ?? []) { const P = p.loose ? null : p.positions; if (P) for (let i = 0; i < P.length; i += 3) r = Math.max(r, Math.hypot(P[i], P[i + 1], P[i + 2])); }
    return m.reach = Math.max(4, r + 0.3);
  }
  let AC_R = radiusOf(model);
  // What has gone to the GPU is not kept on the flight page: a phone's page has a third of what these arrays held (fit.js
  // PAGE_MB). The lab page and the reference mode (pt.js) read the meshes again.
  const lean = !!opts.page && !Q.has("pt");
  function releaseMeshes(m) { if (!lean) return; radiusOf(m); for (const t of [m, ...(m.lods ?? [])]) for (const p of t.parts) p.positions = p.normals = p.uvs = p.ids = p.indices = p.packed = null; }
  releaseMeshes(model);
  // The far field and the objects, once everything that reads them has started (with `late`, at the end of finish()).
  function releaseWorld() {
    if (!lean) return;
    // (globe.js keeps what the SR-71 flies home to.)
    { const f = world.farfield; for (const t of [f.tiers.inner, f.tiers.outer]) { t.heights = t.slopes = null; t.colour.data = null; } f.detail.data = null; }
    // The objects' arrays, once the trees, the buildings and the airport are on the GPU. A reader that comes later is told so.
    for (const o of [objects.trees, objects.buildings, ...Object.values(objects.buildings ?? {}), ...Object.values(objects.airport ?? {}), objects.airport?.pavement?.mesh]) {
      if (!o || typeof o !== "object" || ArrayBuffer.isView(o)) continue;
      for (const [k, v] of Object.entries(o)) if (ArrayBuffer.isView(v) && v.byteLength > 1e5) Object.defineProperty(o, k, { configurable: true, get() { throw new Error(`objects: "${k}" was released once it was on the GPU (ask with ?pt=1)`); } });
    }
  }
  if (!late) releaseWorld();
  function aircraftLayerMatrix(fs, eye, sun) {
    const right = v3.norm(v3.cross(Math.abs(sun[1]) > 0.99 ? [1, 0, 0] : [0, 1, 0], sun)), up = v3.cross(sun, right);
    const off = v3.sub(fs.posW, eye);
    // The aircraft's centre in camera-relative curved coordinates (as its vertex shader puts it).
    off[1] -= (off[0] * off[0] + off[2] * off[2]) / (2 * EARTH_R);
    const view = m4.viewFromBasis(right, up, sun);
    const tr = m4.identity(); tr[12] = -off[0]; tr[13] = -off[1]; tr[14] = -off[2];
    return m4.mul(m4.ortho(-AC_R, AC_R, -AC_R, AC_R, -AC_R, AC_R), m4.mul(view, tr));
  }

  function planesOf(vp) {
    const row = (i) => [vp[i], vp[4 + i], vp[8 + i], vp[12 + i]];
    const r0 = row(0), r1 = row(1), r3 = row(3);
    const mk = (a, b, s) => { const p = [a[0] + s * b[0], a[1] + s * b[1], a[2] + s * b[2], a[3] + s * b[3]]; const l = Math.hypot(p[0], p[1], p[2]); return p.map((x) => x / l); };
    return [mk(r3, r0, 1), mk(r3, r0, -1), mk(r3, r1, 1), mk(r3, r1, -1)];
  }

  function updateUniforms(v) {
    const { cam, fs } = v, { ow: OW, oh: OH, rw: RW, rh: RH, scale: SCALE } = T;
    const aspect = OW / OH;
    // Eight places in the pixel at full size; smaller pictures need every OUTPUT pixel visited as often: 8 / scale^2.
    const jitters = Math.min(HALTON.length, Math.ceil(8 / (SCALE * SCALE)));
    // Reference mode: a new sub-pixel offset every sample (the R2 sequence), accumulated by pt.js, no temporal filter.
    const jit = S.pt ? [(S.frame * 0.7548776662466927) % 1 - 0.5, (S.frame * 0.5698402909980532) % 1 - 0.5] : S.taa ? HALTON[S.frame % jitters] : [0, 0];
    const jx = jit[0] * 2 / RW, jy = jit[1] * 2 / RH;
    const { tanX, tanY, cx, cy, proj, view, viewProj: vpNJ, right, up, back } = matricesOf(cam, aspect);
    const projJ = new Float32Array(proj); projJ[8] = -cx - jx; projJ[9] = -cy - jy;
    const vp = m4.mul(projJ, view);
    light = lightOf(S, N);
    const sun = light.dir;
    FU.set(vp, 0); FU.set(m4.invert(vp), 16); FU.set(prev ? prev.vpNJ : vpNJ, 32); FU.set(vpNJ, 48); FU.set(view, 64);
    FU.set([...cam.eye, world.terrain.geoid], 80); FU.set(prev ? [...prev.eye, 0] : [...cam.eye, 0], 84);
    FU.set([...sun, light.disc], 88);
    FU.set([...light.E, S.exposure], 92);
    FU.set([RW, RH, 1 / RW, 1 / RH], 96);
    // z, w: the boresight in NDC (0 for a centred projection), for passes that rebuild view rays from F.proj.
    FU.set([jx * 0.5, -jy * 0.5, cx, cy], 100);
    FU.set([S.time, S.frame, cam.near, S.mie], 104);
    FU.set([tanX, tanY, SCALE, S.taa && prev ? 0.1 : 1], 108);   // (the temporal filter stays on in reference mode: it antialiases the forward pass's glass and sprites, which are drawn over the mean one sample a frame)
    FU.set([OW, OH, 1 / OW, 1 / OH], 112);
    FU.set([S.tonemap, S.ev, S.bloom, S.vignette], 116); S.film = filmOf(S.sunEl, N); N.deck = S.cloud;
    // dbg.w dims every emissive surface with the eye's adaptation (panel post lights on a rheostat): full by day,
    // down to where a lit face sits near 0.3 after exposure by night, so the world outside stays visible.
    FU[129] = N.air ?? 0;                                       // how far the air's far light is a big city's (shaders/common.js cityAir)
    FU[130] = N.scatter ?? 0;                                   // the share of the lights' light its air throws aside (post.js)
    FU[128] = light.source === "moon" && stars?.moonDrawn ? 1 : 0;
    FU.set([S.sharpen, S.debug, S.cloud, Math.min(1, 0.3 / (15.7 * S.exposure))], 120);
    {
      // The canopy shell's clearing about a low aircraft (terrain.js shellH): 250 m below 30 m, none above 80 m.
      const p = fs?.posW, h = p ? p[1] - groundAt(p[0], p[2]) : 1e9;
      const r = p ? 250 * (1 - Math.min(1, Math.max(0, (h - 30) / 50))) : 0;
      FU.set([p ? p[0] : 0, p ? p[2] : 0, r, fs?.lights?.panel ?? 0], 124);
    }
    device.queue.writeBuffer(frameBuffer, 0, FU);
    // Cascades.
    const splits = v.mode === "cockpit" ? [14, 220, 1800, 9000] : [70, 520, 2300, 9000];
    const tanD = Math.hypot(tanY * (1 + Math.abs(cy)), tanX * (1 + Math.abs(cx)));
    const want = splits.map((f, k) => cascadeMatrix(cam, k === 0 ? cam.near : splits[k - 1] * 0.85, f, tanD, sun, k, SHADOW, k === 0 ? 1.02 : 1.06));
    const shKey = [sun.map((x) => x.toFixed(6)).join(), v.mode, [...SKIP].sort().join(), imageryDone, Q_SHADOW_ALL, arrivals, moves].join(";");
    shadowRefresh = planCascades(want, cam.eye, sun, shKey);
    if (SPLIT) shadowRefresh = [true, true, true, true];
    cascades = cached;
    cascades.forEach((c, k) => {
      // A cascade not re-rendered this frame is looked up through its own matrix after the camera's motion since.
      SU.set(shadowRefresh[k] ? c.m : m4.mul(c.m, motionMatrix(v3.sub(cam.eye, c.eye))), k * 16); SU[80 + k] = splits[k]; SU[84 + k] = c.texel;
      if (shadowRefresh[k]) { const sf = new Float32Array(FU); sf.set(c.m, 0); device.queue.writeBuffer(shadowFrames[k], 0, sf); }
    });
    if (build && build.i === 0 && !build.written) { const sf = new Float32Array(FU); sf.set(build.want.m, 0); sf.set([...build.want.eye, FU[83]], 80); device.queue.writeBuffer(shadowFrames[build.k], 0, sf); build.written = true; }
    if (fs) {
      const am = aircraftLayerMatrix(fs, cam.eye, sun);
      SU.set(am, 64); SU.set([AC_R, 2 * AC_R / SHADOW, SKIP.has("aircraft") || !AC_LAYER_ON ? 0 : 1, CONTACT ? 1 : 0], 96);
      const sf = new Float32Array(FU); sf.set(am, 0); device.queue.writeBuffer(shadowFrames[AC_FRAME], 0, sf);
    } else SU.set([AC_R, 1, 0, CONTACT ? 1 : 0], 96);
    SU.set(terrain.farMap, 88); SU.set(terrain.farShadow2Done() ? terrain.farMap2 : [1e9, 0, 0, 0], 100); SU.set([SHADOW, 1, 0, !SKYVIS_ON || !skyVis.done() ? 0 : SKYVIS_BOUNCE ? 2 : 1], 92);
    device.queue.writeBuffer(shadowBuffer, 0, SU);
    clouds.update({ eye: cam.eye, seaY: world.terrain.geoid, time: S.time, sun, tanY, under: N.contrast > 1 ? 1 : 0 }, prof);
    const footprint = groundFootprint(vp, cam.eye);
    terrain.update(cam.eye, sun, footprint);
    skyVis.update(sun.map((x) => x.toFixed(4)).join());
    const dyn = [];
    if (fs) {
      if (fs.night === undefined) fs.night = S.sunEl < -4 ? 1 : S.sunEl < 2 ? (2 - S.sunEl) / 6 : 0;   // for the aircraft's cabin lamps
      aircraft.update(fs, prev?.fs ?? fs, S.time, { eye: cam.eye, prevEye: prev?.eye, tanY, height: OH, mode: v.mode });   // view: the aircraft's LOD tier by projected size
      aircraft.setGhost?.(v.ghost ?? null, v.ghost?.alpha);
      // The aircraft's own lamps, from the model's positions (body frame) through the flight's attitude.
      const B = fs.bodyToW, P = fs.posW, L = model.lights;
      const w = (b) => [P[0] + B[0] * b[0] + B[1] * b[1] + B[2] * b[2], P[1] + B[3] * b[0] + B[4] * b[1] + B[5] * b[2], P[2] + B[6] * b[0] + B[7] * b[1] + B[8] * b[2]];
      const d = (b) => [B[0] * b[0] + B[1] * b[1] + B[2] * b[2], B[3] * b[0] + B[4] * b[1] + B[5] * b[2], B[6] * b[0] + B[7] * b[1] + B[8] * b[2]];
      if (L.navLeft && fs.lights?.nav !== false) dyn.push({ pos: w(L.navLeft.position), color: [1, 0.05, 0.02], cd: 40 }, { pos: w(L.navRight.position), color: [0.05, 1, 0.35], cd: 40 }, { pos: w(L.navTail.position), color: [1, 1, 1], cd: 20 });
      // The landing lamp as a lens seen from ahead (a sprite: it does not light the ground).
      if (S.landingLight && fs.lights?.landing !== false && L.landing) dyn.push({ pos: w(L.landing.position), color: [1, 0.93, 0.8], cd: L.landing.candela, dir: v3.norm(d(L.landing.direction)) });
    }
    lights.setDynamic(dyn);
    lights.update(cam.eye, light.source === "sun" ? (S.lightStep ?? 0.3) : (S.nightLightStep ?? N.lightStep));
    return { cam, sun, vpNJ, footprint, eye: cam.eye, planes: planesOf(vpNJ), fs };
  }

  const gbufAttach = (g) => ({
    colorAttachments: [g.albedoView, g.normalView, g.matView, g.motionView].map((view) => ({ view, loadOp: "clear", storeOp: "store", clearValue: [0, 0, 0, 0] })),
    depthStencilAttachment: { view: g.depthView, depthLoadOp: "clear", depthStoreOp: "store", depthClearValue: 0 },
  });

  let splitNow = false, tail = null, lastCam = null;
  // Frames the chip has not finished, and when a new part last came in (`arrivals` below).
  let drawing = 0, arrivedAt = -Infinity, arrivedWas = 0, movedAt = -Infinity;
  const WARM = 4, MOST = 4;   // CHOSEN. frames in pieces; frames in hand when all goes well (one to three in every browser measured)
  // Before the very first: the clouds' map for its view, a small job at a time. Handed over together with that frame it was a burst of seventy
  // submissions, and Safari on a slow chip still lost its graphics over it in a tenth of the starts.
  let weather = late && opts.page ? "due" : "in";
  // The very first frame, and the first one with a new part in it, is drawn to get the chip ready and not shown: its pieces go over one at a
  // time, each when the one before is done. A browser holds its page still until the chip has taken on all of a picture it is to show: in
  // Safari 2 to 4 s in one go for these, and now and then the graphics were lost over it (docs/lost-graphics.md).
  let warming = null, pictures = 0;
  const sendOneByOne = async (jobs) => { for (const job of jobs) { device.queue.submit([job]); await gpu0.flight.idle(0); } };
  /** The first frames, those after a new part, and those after the land went on (every shadow again). */
  const inPieces = () => S.frame < WARM || S.frame - Math.max(arrivedAt, movedAt) < WARM;
  /** Whether to leave this frame, of view `v`, out: the chip is behind, and another would only wait in the queue. While a part is new, one at a time. */
  function behindHand(v) {
    if (weather === "due") {
      weather = "coming";
      clouds.prepare({ eye: v.cam.eye, seaY: world.terrain.geoid, time: S.time }, () => gpu0.flight?.idle(1)).catch((e) => console.warn("hero renderer: the clouds' map comes with the first frame:", e)).then(() => { weather = "in"; });
    }
    if (weather === "coming") return true;
    if (arrivals !== arrivedWas) { arrivedWas = arrivals; arrivedAt = S.frame; }
    return drawing >= (inPieces() ? 1 : MOST);
  }
  /** One frame: `v` = { cam, fs, mode } (see the contract at the top). True if it is shown. */
  function render(v) {
    lastCam = v.cam;
    const st = updateUniforms(v), { g, lighting, post } = T, ac = airframeIn(v.mode, st.fs) && !SKIP.has("aircraft");
    st.S = S; st.light = light; st.mode = v.mode; st.cascades = cascades;
    for (const m of MODS) m.update?.(st);
    atmo.buildStatic(S.mie);
    let enc = device.createCommandEncoder({ label: "frame" });
    // The first frames, and those in which a new part is drawn for the first time, cost the chip many times what the later ones do (every
    // shadow at once, memory touched for the first time): they go over in pieces, so that no piece keeps it for long (gpu.js createFlight).
    const pieces = inPieces();
    const warm = opts.page && late && gpu0.flight && (S.frame === 0 || S.frame === arrivedAt) ? [] : null;
    const piece = () => { if (!pieces) return; if (warm) warm.push(enc.finish()); else device.queue.submit([enc.finish()]); enc = device.createCommandEncoder({ label: "frame" }); };
    // In a frame that isn't shown every pipeline draws in a job of its own: the first use of one costs the chip, and the land, the airport and the
    // airplane together held it for over two seconds.
    const begin = (d) => (warm ? passByPipeline((first) => enc.beginRenderPass(first ? d : passAgain(d)), piece) : enc.beginRenderPass(d));
    // A split frame (splitNext below): the same picture, each drawer in a pass of its own so that each has its own time.
    const split = SPLIT || (splitNow && !SKIP.has("shadow"));
    splitNow = false;
    // Cull once into the same command buffer as the indirect draws. A
    // sliced cascade uses the pending centre, not the active cached map.
    st.shadowDraws = cascades.map((c, k) => shadowRefresh[k] && (SPLIT || !SKIP.has("shadow")) ? c : null);
    if (build && !SKIP.has("shadow")) st.shadowDraws[build.k] = build.want;
    // Which share of that cascade's casters the step draws, for a module that culls by it (veg/); i < 0: another drawer's step.
    { const s = build?.steps[build.i]; st.shadowSlice = build ? { k: build.k, i: s.m?.encodeCull ? s.i : -1, n: s.n ?? 1 } : null; }
    for (const m of MODS) m.encodeCull?.(enc, st);
    atmo.update(enc, prof);
    for (const m of MODS) m.encodeBeforeGeometry?.(enc, st);
    piece();
    scenery.stats.shadowTris = 0;
    for (let k = 0; k < 4; k++) {
      if (!shadowRefresh[k]) continue;
      if (split) {
        const sub = (name, first, draw) => { const p = enc.beginRenderPass({ colorAttachments: [], depthStencilAttachment: { view: shadowViews[k], depthLoadOp: first ? "clear" : "load", depthStoreOp: "store", depthClearValue: 0 }, timestampWrites: prof.writes(`sh${k}:${name}`) }); draw(p); p.end(); };
        sub("terrain", true, (p) => { if (!SKIP.has("terrain")) terrain.drawShadow(p, k, cascades[k]); });
        sub("scenery", false, (p) => { if (!SKIP.has("scenery") && (k < 3 || Q_SHADOW_ALL)) scenery.drawShadow(p, k, cascades[k].centre, cascades[k].r, st.sun); });
        MODS.forEach((m, i) => sub("m" + i, false, (p) => m.drawShadow?.(p, k, cascades[k], st)));
        continue;
      }
      const pass = begin({ colorAttachments: [], depthStencilAttachment: { view: shadowViews[k], depthLoadOp: "clear", depthStoreOp: "store", depthClearValue: 0 }, timestampWrites: prof.writes("shadow" + k) });
      if (!SKIP.has("shadow") && !emptied) {
        if (!SKIP.has("terrain")) terrain.drawShadow(pass, k, cascades[k]);
        // The last cascade (to 9 km) holds terrain only: a tree's or a house's shadow is under a texel there, and
        // drawing 200,000 hulls into it cost more than every other shadow together.
        if (!SKIP.has("scenery") && (k < 3 || Q_SHADOW_ALL)) scenery.drawShadow(pass, k, cascades[k].centre, cascades[k].r, st.sun);
        for (const m of MODS) m.drawShadow?.(pass, k, cascades[k], st);
      }
      pass.end(); piece();
    }
    if (build && !SKIP.has("shadow")) {
      const b = build, k = b.k, stp = b.steps[b.i], c = b.want;
      const pass = enc.beginRenderPass({ colorAttachments: [], depthStencilAttachment: { view: shadowViews[BACK_LAYER], depthLoadOp: b.i === 0 ? "clear" : "load", depthStoreOp: "store", depthClearValue: 0 },
        // ?shdbg=1: time each slice on its own ("shB1:s3" = cascade 1, slice 3; the base step is s0 there).
        timestampWrites: prof.writes(SHDBG ? `shB${k}:s${b.i}` : stp.base ? "shB:base" : "shB:m" + MODS.indexOf(stp.m)) });
      if (stp.base) {
        if (!SKIP.has("terrain")) terrain.drawShadow(pass, k, c);
        if (!SKIP.has("scenery") && (k < 3 || Q_SHADOW_ALL)) scenery.drawShadow(pass, k, c.centre, c.r, st.sun);
      } else stp.m.drawShadow(pass, k, c, st, { i: stp.i, n: stp.n });
      pass.end();
      if (++b.i >= b.steps.length) {
        // Done: into the cascade's layer; from here the lighting pass looks it up through its own matrix (and eye).
        enc.copyTextureToTexture({ texture: shadowT, origin: [0, 0, BACK_LAYER] }, { texture: shadowT, origin: [0, 0, k] }, [SHADOW, SHADOW, 1]);
        cached[k] = c; build = null;
        SU.set(m4.mul(c.m, motionMatrix(v3.sub(st.eye, c.eye))), k * 16); SU[84 + k] = c.texel;
        device.queue.writeBuffer(shadowBuffer, 0, SU);
      }
    }
    {
      // The aircraft's own layer, every frame (lighting.js aircraftShadow: contact-hardening from the sun's disc).
      const pass = begin({ colorAttachments: [], timestampWrites: prof.writes("aircraft-shadow"), depthStencilAttachment: { view: shadowViews[AC_LAYER], depthLoadOp: "clear", depthStoreOp: "store", depthClearValue: 0 } });
      if (ac && !SKIP.has("shadow")) aircraft.drawShadow(pass, AC_FRAME);
      pass.end(); if (warm) piece();
    }
    if (split) {
      // Same order as below, one pass per drawer; later passes load what the earlier ones wrote.
      const load = (a) => ({ colorAttachments: a.colorAttachments.map((c) => ({ ...c, loadOp: "load" })), depthStencilAttachment: { ...a.depthStencilAttachment, depthLoadOp: "load" } });
      const planes = st.planes.map((p) => [p[0], p[1], p[2], p[3] - (p[0] * st.eye[0] + p[1] * st.eye[1] + p[2] * st.eye[2])]);
      const mods = MODS.map((m, i) => ["m" + i, (p) => m.drawGBuffer?.(p, st), occluder(m)]);
      const subs = [["aircraft", (p) => { if (ac) aircraft.draw(p, v.mode); }], ...mods.filter((x) => x[2]), ["terrain", (p) => { if (!SKIP.has("terrain")) terrain.draw(p); }],
        ["scenery", (p) => { if (!SKIP.has("scenery")) scenery.draw(p, st.eye, planes); }], ...mods.filter((x) => !x[2])];
      subs.forEach(([name, draw], i) => { const a = gbufAttach(g); const p = enc.beginRenderPass({ ...(i ? load(a) : a), timestampWrites: prof.writes("gb:" + name) }); draw(p); p.end(); });
    } else {
      const pass = begin({ ...gbufAttach(g), timestampWrites: prof.writes("gbuffer") });
      // Planes are camera-relative: hand the scenery a camera at the origin's equivalent by shifting the test.
      // Front to back: the aircraft first, so the depth test rejects the world behind it before its fragment shaders run
      // (in the cockpit the panel and cabin cover most of the screen; tools/budget.py measured the order).
      // Then the occluding modules (veg/'s crowns and grass cover most of the ground in a chase view), so the terrain
      // under them is rejected before its fragment shader; then terrain, scenery, the rest (world/ draws on the ground).
      if (ac) aircraft.draw(pass, v.mode);
      for (const m of MODS) if (occluder(m)) m.drawGBuffer?.(pass, st);
      if (!SKIP.has("terrain")) terrain.draw(pass);
      if (!SKIP.has("scenery")) scenery.draw(pass, st.eye, st.planes.map((p) => [p[0], p[1], p[2], p[3] - (p[0] * st.eye[0] + p[1] * st.eye[1] + p[2] * st.eye[2])]));
      for (const m of MODS) if (!occluder(m)) m.drawGBuffer?.(pass, st);
      pass.end();
    }
    piece();
    clouds.encodeShadow(enc, prof); piece();
    // March reads the sky and cloud shadows only. Start it now so compute
    // can overlap geometry. Scene depth is needed only at composite time.
    clouds.encodeMarch(enc, prof); piece();
    if (!SKIP.has("hiz")) hiz.encode(enc, st.vpNJ, st.eye, st.cam.near, prof);
    if (S.pt) ensurePt();
    if (S.pt && pt) {
      pt.encode(enc, { FU, eye: st.eye, fs: ac ? st.fs : null, S, groundAt, worldKey: String(imageryDone),
        // terrainOnly: the near field, whose trees and buildings pt.js traces as triangles (modules are told by st.terrainOnly).
        world(pass, k, planes, terrainOnly) { if (!SKIP.has("terrain")) terrain.draw(pass, 4 + k); if (!SKIP.has("scenery") && !terrainOnly) scenery.draw(pass, st.eye, planes, 4 + k); for (const m of MODS) m.drawGBuffer?.(pass, { ...st, planes, topDown: true, terrainOnly: !!terrainOnly }, 4 + k); } });
    } else lighting.encode(enc, prof, T.opaqueView);
    piece();
    // After the lighting pass, before the forward pass: a module's own passes over the lit HDR (water, local lights).
    for (const m of MODS) m.encodeAfterLighting?.(enc, st, prof);
    {
      const pass = begin({ colorAttachments: [{ view: lighting.hdrView, loadOp: "load", storeOp: "store" }], depthStencilAttachment: { view: g.depthView, depthReadOnly: true }, timestampWrites: prof.writes("forward") });
      stars?.draw(pass);
      if (!SKIP.has("lights") && !SKIP.has("light sprites")) lights.draw(pass);
      if (ac) aircraft.drawForward(pass, v.mode);
      for (const m of MODS) m.drawForward?.(pass, st);
      pass.end();
    }
    piece(); clouds.encode(enc, prof);
    // After the clouds are composited: a module's reads of the finished sky (water keeps it for next frame's reflections).
    for (const m of MODS) m.encodeAfterClouds?.(enc, st);
    piece();
    const target = warm ? device.createTexture({ label: "a frame not shown", format: gpu.format, size: [canvas.width, canvas.height], usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST }) : gpu.context.getCurrentTexture();
    post.encode(enc, target.createView(), prof);
    if (glass) glass(enc, target, prof, opts.page.controlGlass());
    tail?.(enc, prof);
    prof.resolve(enc);
    if (warm) {
      warm.push(enc.finish()); drawing++;
      warming = sendOneByOne(warm).catch((e) => console.warn("hero renderer: a frame was not sent:", e)).then(() => { warming = null; drawing--; target.destroy(); });
    } else { device.queue.submit([enc.finish()]); pictures++; }
    if (!warm && gpu0.flight && device.queue.onSubmittedWorkDone) { drawing++; const done = () => { drawing--; }; device.queue.onSubmittedWorkDone().then(done, done); }
    // Queue completion is later than frame submission and still precedes
    // presentation. Observe once without fencing the simulation loop.
    if (opts.page && pictures === 1 && !warm) device.queue.onSubmittedWorkDone().then(() => performance.mark("sim:hero-frame1-gpu", { detail: gpu0.story() }), () => mark("frame1-failed"));
    prev = { vpNJ: st.vpNJ, eye: st.eye, fs: st.fs };
    // The exposure is not known to be right for this picture until a reading of it is in: after a change of view,
    // of light or a cut (settled() waits for it).
    const key = (ac ? v.mode : "") + "|" + light.source + "|" + st.sun.map((x) => x.toFixed(3)).join();
    if (key !== drawnKey || sinceCut === 0) { drawnKey = key; exposureSteady = false; }
    drawnMode = ac ? v.mode : null;
    if (S.frame % 30 === 29 && !warm) gpu0.witness.look();
    S.frame++; sinceCut++;
    return !warm;
  }
  /** When all that was sent until now is done, a frame that is going over in pieces included. */
  async function caughtUp() { await warming; await gpu0.flight?.caughtUp(); }

  // ---- exposure ----
  let metEv = 0;
  const DARK = 3000;   // CHOSEN. ms: the light's tables are drawn again at the first reading without light, so one draw that went missing is mended long before
  async function meterAndAdapt(instant = false) {
    const post = T.post, epoch = meterEpoch, m = await post.meter();
    if (!m || !S.autoExposure || epoch !== meterEpoch || post !== T.post) return m;
    // The film waits while the light's tables are drawn again: it would open to its night setting on the dark frames, and the light come back to a white picture.
    if (m.incident) luxSeen = m.incident.lux;
    if (lightLost(m.incident)) {
      const now = performance.now(); dark ||= now; darkReadings++;
      // Drawn again and again and still nothing: a black world, which no error tells of. The page starts again, lighter (again.js).
      if (now - dark > DARK && darkReadings > 5) { dark = Infinity; globalThis.dispatchEvent?.(new CustomEvent("sim:gpudropped", { detail: "no light; " + gpu0.story() })); }
      atmo.redo(); return m;
    }
    if (dark !== Infinity) dark = darkReadings = 0;
    // Scene log-average luminance in cd/m^2, then the exposure that puts it at the target (middle grey by day).
    const scene = m.logAvg / S.exposure;
    let target = exposureFor(scene, S.ev + (S.film?.ev ?? N.ev) * (1 - 0.45 * S.cloud), N);
    // Incident-light metering (camera.js incidentExposure, ISO 2720 C = 250): keyed to the illuminance at the camera,
    // the reflected target above only corrects it (+-1 EV at most), so bright cumulus stays white. ?meter=hist: reflected only.
    if (m.incident && m.incident.lux > 0) target = incidentExposure(m.incident.lux, target, S.ev + (S.film?.ev ?? N.ev) * (1 - 0.45 * S.cloud), N);      // (an overcast fills a street's shade: less is asked for)
    if (stars && lastCam) target = Math.min(target, stars.faceExposure({ dir: lastCam.dir, tanY: lastCam.tanY ?? Math.tan(lastCam.fov / 2), height: T.oh }));   // a telescope on the Moon
    target = Math.min(target, N.maxExposure);
    exposureSteady = Math.abs(Math.log2(target / S.exposure)) < 0.06;
    if (Math.abs(N.ev - metEv) > 0.25) snapExposure = true;       // a city has just come in: its film is put in at once, the eye does not get used to it
    metEv = N.ev;
    if (snapExposure) { instant = true; snapExposure = false; }
    S.exposure = instant ? target : post.adapt ? post.adapt(S.exposure, target) : S.exposure * (target / S.exposure) ** 0.25;   // camera.js adapt: light and dark rates differ
    return m;
  }

  /** Converge exposure and the TAA history on a still frame drawn by `renderOne`. */
  async function settle(frames, renderOne) {
    for (let i = 0; i < frames || !terrain.farShadowDone() || (S.pt && ptState === "building"); i++) { renderOne(); await device.queue.onSubmittedWorkDone(); await meterAndAdapt(i < 6); }
  }

  let rebuilding = false;
  async function resize(width, height, scale) {
    if (rebuilding) return false;
    rebuilding = true;
    try {
      const next = await buildTargets(width, height, scaleFor(width, height, scale)), old = T;
      T = next; prev = null; sinceCut = 0;
      await warming; await device.queue.onSubmittedWorkDone();
      old.post.dof?.destroy();
      for (const t of [...old.textures, ...old.made]) t.destroy();   // a second destroy() does nothing
    } finally { rebuilding = false; }
    return true;
  }

  // ---- what comes in behind the first picture (opts.late) ----
  let finishing = null, finished = !late;
  /** Bring one part in between two frames: `add(targets)` readies it for the targets in use and, last, registers it. */
  async function join(add) {
    while (rebuilding || warming) await new Promise((r) => setTimeout(r, 4));
    rebuilding = true;   // no resize in the middle: the part must be bound to the targets the next frame draws
    try {
      await add({ g: T.g, hdr: T.lighting.hdr, hdrView: T.lighting.hdrView, w: T.rw, h: T.rh });
      T.opaqueView = MODS.find((m) => m.lightingTarget)?.lightingTarget ?? T.lighting.hdrView;
      pt?.setTargets(T.g, T.opaqueView);
      arrivals++;
    } finally { rebuilding = false; }
  }
  /**
   * The rest of the picture, in the order the eye misses it, one part at a time with `rest()` (a promise) between them so
   * that frames go on being drawn. Resolves when all of it is in; a part that fails is left out, as at a whole start.
   * The aircraft's occlusion is the graphics chip's work alone and goes on beside the clouds (on a phone before them), but is done, and its maps
   * are let go of, before the two largest parts take their memory: a phone has little to spare (fit.js).
   * `slice`: how long, in ms, a part may work on the page's thread before a frame is drawn (a number, or a function asked each
   * time: the flight page's is short while somebody flies). Pipelines compile beside the frames meanwhile.
   */
  function finish(rest = () => new Promise((r) => setTimeout(r, 0)), { slice = 5 } = {}) {
    return finishing ??= (async () => {
      if (finished) return;
      compileBehind(true); turnNow = turns(rest, slice);
      // One that ended the graphics before is left out (again.js), so that a phone loses the part and not the flight. `gpu0.parts` says
      // what is coming in, until the chip has drawn it.
      const stage = async (name, f) => {
        if (WITHOUT.has(name)) { mark("without-" + name); return; }
        try { await caughtUp(); await rest(); gpu0.parts.add(name); await f(); await drawn(); } catch (e) { console.warn("hero renderer: " + name + " did not arrive:", e); }
        if (alone) await new Promise((r) => setTimeout(r, 100));   // graphics that are lost end every wait first, and say so after
        gpu0.parts.delete(name); mark("late-" + name);
      };
      const drawn = async () => { if (alone) { await rest(); await rest(); } await caughtUp(); };
      const alone = FIT_NAME === "phone";   // one at a time there: less in memory at once, and a failure has one name
      const airframe = () => stage("occlusion", async () => { await aircraft.finish?.(turnNow); releaseMeshes(model); });
      gpu0.parts.delete("start");
      const occlusion = airframe(); if (alone) await occlusion;
      await stage("clouds", () => clouds.finish?.(rest));
      const more = WITHOUT.has("objects") ? null : world.made ? nothingStands() : loadPlaced(base, world, ["trees", "buildings", "roads"], objectOpts);
      more?.catch(() => {});   // told below
      await stage("objects", async () => {
        const o = await more; objects.trees = o.trees; objects.buildings = o.buildings; objects.roads = o.roads;
        terrain.setTreeBox(objects.trees.bounds);
        sceneryIn = await buildScenery(); arrivals++;
      });
      await occlusion;
      // Each as soon as its workers have it: whichever is first, the other's wait costs it nothing.
      const bring = (job) => {
        if (job.name === "surface") { const m = MODS.find((x) => x.rest); return m && stage(job.name, async () => m.rest(job.data, join, rest)); }
        return stage(job.name, async () => {
          const data = await job.data, m = await startScenery({ ...job, data });
          if (m) await join(async (t) => { await m.setTargets?.(t); if (tierSet) m.setTier?.(tierSet); MODS.push(m); });
        });
      };
      if (WITHOUT.has("occlusion")) releaseMeshes(model);
      if (alone) for (const job of jobs) await bring(job); else await Promise.all(jobs.map(bring));
      compileBehind(false); turnNow = NEVER;
      releaseWorld();
      finished = true; meterEpoch++; sinceCut = 0;
      performance.mark("sim:hero-finished", { detail: gpu0.story() });
    })();
  }

  /** Per frame: the land goes with the aircraft, once all of the first is in (follow.js). */
  let step = null;
  const follow = (lat, lon, now) => {
    if (!finished) return;
    step ??= import("./follow.js").then((m) => { step = m.createFollow({ world, frame, opts, base, MODS, terrain, clouds, objects, objectOpts, jobs, join, device, Q, parts: gpu0.parts, caughtUp,
      // (nor while a frame is still going over in pieces: what it draws with must stand until then)
      rebuilding: () => rebuilding || !!warming, eyeNow: () => prev?.eye, cut: () => core.cut(), arrived(fresh) { if (fresh) arrivals++; else { moves++; movedAt = S.frame; } },
      dropped() { T.opaqueView = MODS.find((m) => m.lightingTarget)?.lightingTarget ?? T.lighting.hdrView; if (late) { sceneryIn = null; for (const o of sceneryHeld.splice(0)) o.destroy(); } } }); });
    if (typeof step === "function") step(lat, lon, now);
  };
  /** The land about the aircraft is in: no other is on its way. */
  const landed = () => !step || (typeof step === "function" && !step.coming());

  const core = {
    finish, follow: opts.country?.picture ? follow : null, landed,
    finished: () => finished,
    /** Whether the meter finds light in the world: "lit", "dark" (a black picture), or "unread" before its first reading. */
    caughtUp, pictures: () => pictures,
    lightSeen: () => (dark ? "dark" : luxSeen === null ? "unread" : "lit"),
    S, gpu, world, objects, get model() { return model; }, scenery, terrain, clouds, stars, skyVis, hiz, prof, groundAt, imageryReady, PASSES, night: N, modules: MODS, moduleNames: () => MODS.map((m, i) => m.name ?? "m" + i),
    /** The reference mode: { state: off | building | on | failed, ...pt.js stats() }. */
    ptStats: () => ({ state: ptState, ...(pt?.stats() ?? {}) }),
    bootSeconds: (performance.now() - t0) / 1000,
    size: () => ({ out: [T.ow, T.oh], render: [T.rw, T.rh], scale: T.scale }),
    light: () => light,
    render, behindHand, meterAndAdapt, settle, resize,
    /** GPU bytes by feature (gfx/gpu-ledger.js). */
    ledger,
    /** Give every drawer its own passes in the next frame, for its own GPU time (gfx/recorder.js). It costs that frame the extra loads and stores. */
    splitNext() { splitNow = true; },
    /** f(enc, prof) runs at the end of every frame's encoding (gfx/plant.js: a planted overrun); null for none. */
    onTail(f) { tail = f; },
    /** The current post chain (rebuilt by resize): photo.js sets the depth-of-field lens on it (post.setDof) and picks focus (post.dof.pick). */
    post: () => T.post,
    cut() { prev = null; sinceCut = 0; clouds.resetHistory(); },
    /** The modules' quality steps ("ultra" | "high" | "medium" | "low"); the render scale is the page's (setTier below). */
    setTier(name) { tierSet = name; clouds.setTier(name); for (const m of MODS) m.setTier?.(name); },
    /** The fleet (above): useAircraft(type) -> ready; the type drawn; web/aircraft/sr71.js once loaded. */
    useAircraft, aircraftType: () => acType, aircraftDrawn: (mode) => fleet[acType]?.aircraft.drawn?.(mode) ?? null, sr71: () => sr71Fns,
    async loadAircraft(type) { if (useAircraft(type)) return true; await acLoading; return useAircraft(type); },
  };
  return opts.page ? pageSide(core, canvas, opts, { SKIP, HIDDEN, steady: () => exposureSteady, sinceCut: () => sinceCut, rebuilding: () => rebuilding, imageryDone: () => imageryDone, snap() { meterEpoch++; exposureSteady = false; snapExposure = true; } }) : core;
}

/**
 * The flight page's side of the contract (A at the top) on the render core: the page's camera and aircraft in its own
 * conventions, converted to W; the old renderer's ancillary methods.
 */
function pageSide(core, canvas, opts, inner) {
  const { S, model, groundAt, terrain } = core, { world, anchor } = opts.page;
  // Sensor noise belongs to the photographic camera. Default to an unaided
  // eye in flight, especially where high ISO would swamp fine night markings.
  const query = new URLSearchParams(location.search);
  S.camera = cameraFromQuery(query);
  if (!query.has("grain")) S.camera.grain = false;
  const frame = localFrame(anchor.lat, anchor.lon, anchor.elevation), toHero = sceneToW(frame);
  const D2R = RAD;
  // The Sun's direction is taken in steps (terrain.js restarts its far shadow march, 64 frames, whenever the light's
  // direction changes in the fourth decimal: the live Sun would restart it every second or so).
  const SUN_STEP = 0.25;
  const stepped = (deg) => Math.round(deg / SUN_STEP) * SUN_STEP;
  // Near the ground the aircraft is drawn on the ground that is DRAWN (fly.js LIFT: the renderer's height field and the
  // core's tile differ by a step here and there).
  const LIFT = { full: 3, none: 30 };
  const LAYERS = [["clouds", "Clouds"], ["terrain", "Terrain"], ["scenery", "Trees and buildings"], ["water", "Water"], ["roads", "Roads"], ["runways", "Airport"], ["lights", "Lights"], ["aircraft", "Aircraft"], ["shadow", "Shadows"]];
  // The names links saved before WebGPU use for the same things (web/scene.js `hide`, `show`).
  const LAYER_ALIAS = { objects: "scenery", skyline: "scenery", night: "lights", markings: "runways" };
  // The baked region (data/WORLD.md): W x east-west and z north-south bounds of the 1" tile.
  const heroT = core.world.terrain;
  const inRegion = (p) => { const j = (p[0] - heroT.x0) / heroT.dx, i = (p[2] - heroT.z0) / heroT.dz; return j >= 0 && i >= 0 && j <= heroT.cols - 1 && i <= heroT.rows - 1; };
  let last = null, lastType = null, prop = { angle: 0, seconds: null }, tierName = "high", govStep = null, warned = new Set(), failed = false, byDay = true;

  function flightState(vehicle, seconds, date) {
    const s = vehicle.snapshot ?? {}, { cg, bodyToW } = placed(vehicle.body, core.aircraftType(), toHero);
    const rpm = s.engine_rpm ?? vehicle.rpm ?? 0;
    const dt = prop.seconds === null ? 0 : Math.min(0.1, Math.max(0, seconds - prop.seconds));
    prop = { angle: (prop.angle + rpm * 2 * Math.PI / 60 * dt) % (2 * Math.PI), seconds };
    const agl = s.agl ?? 1e9, k = Math.min(1, Math.max(0, (LIFT.none - agl) / (LIFT.none - LIFT.full)));
    // Only inside the region: beyond it there is no drawn height field to stand on (the far relief is not in groundAt).
    let lift = k > 0 && !world.made && !core.world.made && inRegion(cg.w) ? k * (groundAt(cg.w[0], cg.w[2]) - world.tile.ground(cg.lat, cg.lon).height) : 0;
    if (!Number.isFinite(lift)) lift = 0;
    const surf = surfaceAngles(vehicle.pitch ?? 0, vehicle.roll ?? 0, vehicle.yaw ?? 0);
    return {
      t: seconds, posW: [cg.w[0], cg.w[1] + lift, cg.w[2]], lift,
      bodyToW, lat: cg.lat, lon: cg.lon, h: cg.h, agl, rpm, propAngle: prop.angle, onGround: !!vehicle.onGround,
      ...c172State(vehicle, S.landingLight, date),
      aileron: surf.aileronR, aileronL: surf.aileronL, aileronR: surf.aileronR, elevator: surf.elevator, rudder: surf.rudder,
      lights: aircraftLights(core.aircraftType(), s.bus_voltage, S.sunEl, S.landingLight),
      gearCompression: null,
      ...(core.aircraftType() === "sr71" ? sr71State(vehicle, s, seconds, date) : {}),
    };
  }
  /** The SR-71's moving parts and engines (aircraft/sr71 anim inputs; render.js jets) from the page's vehicle. Travel
   *  [SRC: Moes TP-2002-210718 Table 1]: elevons and rudders 20 deg; stick back raises both elevons' trailing edges,
   *  stick right the right one. */
  // The gear's travel (0 up .. 1 down), run toward the commanded state over web/aircraft/sr71.js's 8 s (CHOSEN there).
  let srGear = null, srGearT = null, srChute = 0;   // and the drag chute's, 2 s to open
  function sr71State(vehicle, s, seconds = 0, date = null) {
    const D = Math.PI / 180, cl = (x) => Math.max(-1, Math.min(1, x ?? 0)), pitch = cl(vehicle.pitch), roll = cl(vehicle.roll), yaw = cl(vehicle.yaw);
    const F = core.sr71(), sr = F.readSr71(s, vehicle.stub ?? {}), jet = (e) => ({ ...F.plume(e.npr, e.afterburner, 2 * 0.55, sr.sigma), afterburner: e.afterburner });
    const want = sr.gear >= 0.5 ? 1 : 0, dt = srGearT === null ? 0 : Math.max(0, Math.min(0.5, seconds - srGearT));
    srGearT = seconds; srGear = srGear === null ? want : F.animateTowards(srGear, want, dt, 8);
    srChute = F.animateTowards(srChute, sr.chute >= 0.5 && sr.chute < 1.5 ? 1 : 0, dt, 2);   // 1 deployed, 2 jettisoned (core/src/snapshot.rs)
    return {
      elevonL: cl(-pitch + roll) * 20 * D, elevonR: cl(-pitch - roll) * 20 * D, rudder: yaw * 20 * D,
      inlet: { spikeL: sr.left.spike / 26, spikeR: sr.right.spike / 26 }, canopy: { pilot: 0, rso: 0 },
      gear: srGear, chute: srChute, jets: [jet(sr.left), jet(sr.right)], sr71: sr,
      // The instruments' readings, only while the panel is in view (aircraft/sr71/cockpit.js).
      dials: vehicle.view === "cockpit" && vehicle.readings ? F.cockpitReadings(s, vehicle.readings, sr, date) : null,
    };
  }

  /** The coach's corrected flight (checkride/ghost.js) as a flight state: its place and its control surfaces. */
  function ghostState(g, seconds) {
    const { cg, bodyToW } = placed(g.body, "c172", toHero), s = surfaceAngles(g.pitch ?? 0, g.roll ?? 0, g.yaw ?? 0);
    return { alpha: g.alpha, t: seconds, posW: cg.w, bodyToW, propAngle: 0,
      aileron: s.aileronR, aileronL: s.aileronL, aileronR: s.aileronR, elevator: s.elevator, rudder: s.rudder, flapL: (g.snapshot?.flap_left ?? 0) * D2R, flapR: (g.snapshot?.flap_right ?? 0) * D2R };
  }

  function viewOf(camera, width, height, focal, cy, sky, seconds, date, vehicle) {
    const type = vehicle?.type ?? "c172";
    const fs = vehicle && (type === "c172" || type === "sr71") && vehicle.body && core.useAircraft(type) ? flightState(vehicle, seconds, date) : null;
    const mode = vehicle?.view ?? "chase";
    const cam = cameraIn(camera, mode, { width, height, focal, cy }, toHero, fs && { ...fs, body: vehicle.body, type },
      (eye) => (inRegion(eye) ? groundAt(eye[0], eye[2]) + 0.6 : -Infinity));
    return { cam, fs, mode };
  }

  // Read back one set of timestamps for both the pacer and the optional
  // trace. Only frame() calls begin/end. Streaming pumps must not affect
  // the rate, and no render waits on a readback. The lab owns its own reads.
  const traceMode = new URLSearchParams(globalThis.location?.search ?? "").get("gpuTrace");
  const traceGPU = traceMode === "1" && core.prof.on;
  let gpuSample = null, sampleFrame = 0, onSample = null, timing = false, sourceFrame = null;
  function gpuTimer(sample) {
    if (!core.prof.on) return null;
    let draws = 0, n = 0, last = null;
    onSample = (ms, frame, intervals) => { last = ms; n++; sample(ms, frame, intervals); };
    return {
      begin(frame) { sourceFrame = frame; timing = draws++ % 4 === 0; return timing; },
      end() { timing = false; },
      poll() {}, // mapAsync delivers completed samples
      stats: () => ({ n, last, source: "timestamp-query" }),
    };
  }
  function redraw() {
    if (!last || failed) return;
    try {
      const sample = timing ? onSample : null, frameId = sourceFrame;
      core.prof.enabled = traceGPU || !!sample;
      if (core.behindHand(last)) return;
      if (!core.render(last)) return;
      core.meterAndAdapt();
      if (traceGPU || sample) core.prof.read().then(t => {
        if (!(t?.$span > 0)) return;
        if (traceGPU || traceMode === "sample") gpuSample = { sample: ++sampleFrame, spanMs: t.$span, passes: t, intervals: t.$iv };
        sample?.(t.$span, frameId, t.$iv);
      }).catch(err => console.warn("GPU timing unavailable", err));
    }
    catch (err) { failed = true; console.error("hero renderer: draw failed, the scene is no longer drawn:", err); }
  }

  // Found again when a module arrives (opts.late), which is then told the date and the wind.
  let vegetation, surface, known = -1, lastWind, lastDay;
  let renderScale = 1;
  const api = {
    ...core, frame, hero: true, gpuTimer,
    // Keep the active fleet model live across aircraft changes (object spread snapshots getters).
    get model() { return core.model; }, aircraftDrawn: () => core.aircraftDrawn(last?.mode),
    setRenderScale(scale) { renderScale = scale; },
    draw(camera, width, height, focal, cy, sky, seconds, date = new Date(), vehicle = null) {
      const { out, scale } = core.size();
      const w = canvas.width, h = canvas.height;
      // Keep the output at device resolution while reducing the internal targets.
      // Coalesce changes while the previous allocation is still outstanding.
      const cap = opts.maxPixels ?? FIT.maxPixels;
      const tierScale = tierName === "low" ? 0.55 : tierName === "medium" ? 0.8 : 1;
      const next = Math.min(FIT.scale ?? 1, Math.sqrt(cap / Math.max(1, w * h))) * tierScale * renderScale * (govStep?.scale ?? 1);
      if (w > 0 && h > 0 && !inner.rebuilding() && (w !== out[0] || h !== out[1] || Math.abs(scale - next) > 0.0001)) {
        core.resize(w, h, next).catch((err) => console.error("hero renderer: resize failed:", err));
      }
      S.sunAz = stepped(sky.sun.azimuth); S.sunEl = stepped(sky.sun.altitude);
      S.moon = sky.moon ? { az: stepped(sky.moon.azimuth), el: stepped(sky.moon.altitude), illuminated: sky.illuminated ?? 1 } : null;
      const under = toHero(camera.eye);
      core.stars.update({ date, lat: under.lat, lon: under.lon, sun: sky.sun, moon: sky.moon, moonRadius: sky.moonRadius }, dirOf);
      S.sunTime = date; S.time = seconds; S.landingLight = S.sunEl < 0;
      if (known !== core.modules.length) {
        known = core.modules.length; lastDay = lastWind = undefined;
        vegetation = core.modules.find((m) => m.setDate && m.setWind); surface = core.modules.find((m) => m.shared?.env);
      }
      const day = Math.floor(date.getTime() / 86400000);
      if (day !== lastDay) { vegetation?.setDate(date); lastDay = day; }
      const wind = vehicle?.wind;
      if (wind && wind !== lastWind) {
        surface?.shared.env.set({ wind: wind.surface });
        vegetation?.setWind(wind.surface.dir, wind.surface.speed, wind.surface.gust);
        core.clouds.setWeather({ wind: wind.aloft });
        lastWind = wind;
      }
      S.cloud = core.clouds.quality.on ? core.clouds.cover() : 0;
      const v = viewOf(camera, width, height, focal, cy, sky, seconds, date, vehicle);
      if (v.fs) core.follow?.(v.fs.lat, v.fs.lon, performance.now());
      lastType = vehicle ? vehicle.type ?? "c172" : null;
      v.ghost = vehicle?.ghost && v.fs && core.aircraftType() === "c172" ? ghostState(vehicle.ghost, seconds) : null;
      // Discard temporal history on a close look or sudden head turn, too.
      if (last && (Math.abs(v.cam.tanX / last.cam.tanX - 1) > 0.2 || v3.dot(last.cam.dir, v.cam.dir) < 0.9)) core.cut();
      if (last && Math.hypot(v.cam.eye[0] - last.cam.eye[0], v.cam.eye[1] - last.cam.eye[1], v.cam.eye[2] - last.cam.eye[2]) > 300) core.cut();
      last = v;
      redraw();
    },
    jumped() { core.cut(); prop.seconds = null; srGear = srGearT = null; srChute = 0; },
    snap() { inner.snap(); },
    unsettled: () => [["objects", core.finished()], ["land", core.landed()], ["imagery", inner.imageryDone()], ["far shadow", terrain.farShadowDone()], ["skyline", surface?.shared.parts.city?.settled() ?? true], ["water", surface?.shared.parts.water?.settled() ?? true], ["targets", !inner.rebuilding()], ["exposure", inner.steady() && inner.sinceCut() >= 12]].filter(([, ok]) => !ok).map(([id]) => id),
    settled: () => api.unsettled().length === 0,
    // Let the resize fence drain instead of filling the queue with redraws
    // at the previous resolution while a paused view settles.
    pump() { if (!inner.rebuilding()) redraw(); },
    tier: () => tierName, tiers: () => ["low", "medium", "high"],
    setTier(name, step = govStep) { if (name && name !== tierName) { tierName = name; core.setTier(name); } govStep = step ?? null; },
    sceneSize: () => ({ size: core.size().render, factor: core.size().scale, step: govStep?.label ?? null }),
    layers: () => LAYERS.map(([id, label]) => ({ id, label, source: "lab/hero", on: !inner.HIDDEN.has(id) })),
    layerNamed: (id) => LAYER_ALIAS[id] ?? id,
    setLayer(name, on) {
      const id = LAYER_ALIAS[name] ?? name;
      if (on) inner.HIDDEN.delete(id); else inner.HIDDEN.add(id);
      // The lights have been the lamps' (world/lamps.js) since the airport part started; the sprites stay off.
      if (id !== "lights") { if (on) inner.SKIP.delete(id); else inner.SKIP.add(id); }
      if (id === "clouds") {
        core.clouds.quality.on = on;
        if (on) core.clouds.resetHistory();
      }
    },
    runwayLightsByDay(on) {
      if (on !== undefined) { byDay = !!on; S.lightStep = byDay ? 0.3 : 0; }
      return byDay;
    },
    setReport() {}, debug: () => null,
    /** Rain on the ground, 0 dry to 1 soaked; without an argument, what it is. Water stands in the low places from half of that. */
    wet(w) {
      const env = core.modules.find((m) => m.shared?.env)?.shared.env;
      if (env && w !== undefined) { env.set({ wet: w, puddles: Math.max(0, 2 * w - 1) }); core.cut(); }
      return env?.wet ?? 0;
    },
    /** The display transform (post.js): 0 the camera's, 3 the light before it, for tools/city/tone.py. */
    setTonemap(id) { S.tonemap = id; },
    /** The sky of a report (gfx/flight-renderer.js heroSky): the clouds' state and the haze. */
    setSky({ clouds, mie }) { if (clouds) core.clouds.setWeather(clouds); if (mie !== undefined) S.mie = mie; inner.snap(); },
    /** "hero": this renderer's own state (exposure, the light in use, sizes, GPU errors), for checks. */
    inspect: (id) => (id === "pipeline" ? { scene: core.size().render, hero: true } : id === "lights" ? { papiUnits: [] }
      : id === "hero" ? { gpuSample, fit: FIT_NAME, pictures: core.pictures(), ground: terrain.stats(), bytes: Object.fromEntries(Object.entries(core.ledger.read()).map(([k, l]) => [k, l.bytes])), mostBytes: core.ledger.peak(), weatherRedraws: core.clouds.info().weatherRedraws, ...core.size(), exposure: S.exposure, exposureSteady: inner.steady(), light: core.light().source, sun: [S.sunAz, S.sunEl], moon: S.moon, frame: S.frame, errors: core.gpu.errors.slice(0, 8), failed,
        eye: last?.cam.eye ?? null, dir: last?.cam.dir ?? null, pos: last?.fs?.posW ?? null, bodyToW: last?.fs ? [...last.fs.bodyToW] : null, mode: last?.mode ?? null, lift: last?.fs?.lift ?? null, inRegion: last ? inRegion(last.cam.eye) : null } : {}),
    counters: () => ({ tiles: 0, cells: 0, inFlight: 0, decoded: 0, uploaded: 0, worstUploadMs: 0 }),
    timing: () => ({}),
    lightSeen: () => core.lightSeen(),
    /** Whether a picture has been shown yet, or none will be: the first waits for the clouds' map and a frame that isn't shown. */
    drew: () => core.pictures() > 0 || !!failed,
    /** When the chip has done all it was sent until now (at most 8 s). */
    caughtUp: () => core.caughtUp(),
  };
  // Anything else the page asks of its renderer is answered by a no-op.
  // The gates' inspect ids (gate-hooks.js: aircraft, lights, pipeline, shadows, counts) from the last frame drawn.
  return withGateHooks(new Proxy(api, { get(t, name) {
    if (name in t || typeof name !== "string" || ["then", "prepareView", "warm", "hold", "again", "gpuTimer"].includes(name)) return t[name];
    if (!warned.has(name)) { warned.add(name); console.warn(`hero renderer: "${name}" is not implemented (a no-op)`); }
    return () => undefined;
  } }), { canvas, view: () => last, vehicle: () => lastType, toHero, SKIP: inner.SKIP });
}
