// Stands in for web/lab/hero/renderer.js when the flight page is run under node (test/support/page.mjs): a renderer that
// draws nothing, and the scenery modules' names. Only flight-page.js and observer-page.js are given this; every other module gets the real one.
import { localFrame } from "../../web/world.js";
import { cameraIn, matricesOf, placed, sceneToW } from "../../web/lab/hero/view.js";

/** What the page asked the renderer to draw: the number of frames, the last frame's vehicle, the options it was made with, the
 *  sky it was given, `finish` (set it before boot() to have a world that arrives behind the first picture: renderer.js finish), and `view`: where the renderer's own arithmetic (view.js) puts the camera and the aircraft: { eye, viewProj (relative
 *  to the eye), posW, bodyToW }. */
export const seen = { draws: 0, vehicle: null, runwayLightsByDay: false, options: null, sky: null, wet: 0, view: null, finish: null };
export const prepareWorld = null, worldModule = null, prepareVegetation = null, createVegetation = null;

export async function createHeroRenderer(canvas, options) {
  seen.options = options;
  const { lat, lon, elevation } = options.page.anchor, layers = [{ id: "runways", label: "Airport", on: true, source: "stub" }];
  const frame = localFrame(lat, lon, elevation), toW = sceneToW(frame);
  return {
    ...(seen.finish ? { finish: seen.finish } : {}),
    hero: true, frame, loadAircraft: async () => true, ledger: { read: () => ({}), total: () => 0 },
    draw(camera, width, height, focal, cy, ...rest) {
      const vehicle = rest.at(-1), type = vehicle?.type ?? "c172", at = vehicle?.body && placed(vehicle.body, type, toW);
      const cam = cameraIn(camera, vehicle?.view ?? "chase", { width, height, focal, cy }, toW, at && { posW: at.cg.w, bodyToW: at.bodyToW, lift: 0, body: vehicle.body, type }, () => -Infinity);
      seen.draws++; seen.vehicle = vehicle;
      seen.view = { eye: cam.eye, viewProj: matricesOf(cam, width / height).viewProj, posW: at?.cg.w, bodyToW: at?.bodyToW };
    },
    layers: () => layers, layerNamed: (id) => (id === "markings" ? "runways" : id), setLayer(id, on) { const l = layers.find((x) => x.id === id); if (l) l.on = on; },
    tier: () => "high", setTier() {}, setRenderScale() {}, jumped() {}, settled: () => true, unsettled: () => [], sceneSize: () => ({}), setSky(s) { seen.sky = s; },
    runwayLightsByDay(on) { if (on !== undefined) seen.runwayLightsByDay = !!on; return seen.runwayLightsByDay; },
    counters: () => ({ tiles: 0, cells: 0 }), timing: () => ({}), inspect: () => ({}), debug() {}, wet: (w) => (w === undefined ? seen.wet : (seen.wet = w)), snap() {}, pump() {},
  };
}
