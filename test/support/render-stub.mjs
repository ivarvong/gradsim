// Stands in for web/render.js when the flight page is run under node (test/support/page.mjs): the real camera
// maths, and a renderer that draws nothing. Only flight-page.js is given this; every other module gets the real one.
import { localFrame } from "../../web/world.js";
export { cameraFromSnapshot, newCamera } from "../../web/render.js";

/** What the page asked the renderer to draw: the number of frames, and the last frame's vehicle. */
export const seen = { draws: 0, vehicle: null, runwayLightsByDay: false };

/** The page makes its renderer in pieces (render.js createRendererAsync) after starting its textures. */
export const createRendererAsync = async (...a) => createRenderer(...a);
export function prestartRenderer() {}

export function createRenderer(canvas, world, anchor) {
  const layers = [{ id: "markings", label: "Markings", on: true, source: "stub" }];
  return {
    frame: localFrame(anchor.lat, anchor.lon, anchor.elevation),
    draw(...args) { seen.draws++; seen.vehicle = args[args.length - 1]; },
    layers: () => layers, setLayer(id, on) { const l = layers.find((x) => x.id === id); if (l) l.on = on; },
    tier: () => "high", setTier() {}, setReport() {}, jumped() {}, settled: () => true, unsettled: () => [], sceneSize: () => ({}),
    runwayLightsByDay(on) { if (on !== undefined) seen.runwayLightsByDay = !!on; return seen.runwayLightsByDay; },
    counters: () => ({ tiles: 0, cells: 0 }), timing: () => ({}), inspect: () => ({}), debug() {}, wet: () => 0, snap() {}, pump() {},
  };
}
