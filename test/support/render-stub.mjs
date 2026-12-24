// Stands in for web/lab/hero/renderer.js when the flight page is run under node (test/support/page.mjs): a renderer that
// draws nothing, and the scenery modules' names. Only flight-page.js is given this; every other module gets the real one.
import { localFrame } from "../../web/world.js";

/** What the page asked the renderer to draw: the number of frames, the last frame's vehicle, the options it was made with and the sky it was given. */
export const seen = { draws: 0, vehicle: null, runwayLightsByDay: false, options: null, sky: null, wet: 0 };
export const prepareWorld = null, worldModule = null, prepareVegetation = null, createVegetation = null;

export async function createHeroRenderer(canvas, options) {
  seen.options = options;
  const { lat, lon, elevation } = options.page.anchor, layers = [{ id: "runways", label: "Airport", on: true, source: "stub" }];
  return {
    hero: true, frame: localFrame(lat, lon, elevation), loadAircraft: async () => true, ledger: { read: () => ({}), total: () => 0 },
    draw(...args) { seen.draws++; seen.vehicle = args[args.length - 1]; },
    layers: () => layers, layerNamed: (id) => (id === "markings" ? "runways" : id), setLayer(id, on) { const l = layers.find((x) => x.id === id); if (l) l.on = on; },
    tier: () => "high", setTier() {}, setRenderScale() {}, jumped() {}, settled: () => true, unsettled: () => [], sceneSize: () => ({}), setSky(s) { seen.sky = s; },
    runwayLightsByDay(on) { if (on !== undefined) seen.runwayLightsByDay = !!on; return seen.runwayLightsByDay; },
    counters: () => ({ tiles: 0, cells: 0 }), timing: () => ({}), inspect: () => ({}), debug() {}, wet: (w) => (w === undefined ? seen.wet : (seen.wet = w)), snap() {}, pump() {},
  };
}
