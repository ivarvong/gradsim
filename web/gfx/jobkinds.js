// What the page's worker (gfx/jobs-worker.js) can make: pure functions of their arguments, so the worker gives the
// same result the page would. Each kind's module is loaded when first asked for, in whichever thread runs it.
export const KINDS = {
  // Flight startup. The worker receives the selected core (including a saved
  // flight's archived build), terrain and weather. Only the trim trials run here.
  approach: async (input) => {
    const [{ loadCore }, { parseTile, approachPlacement }, { establishFinal, trimAir }] = await Promise.all([
      import("../sim-host.js"), import("../world.js"), import("../spawn-trim.js"),
    ]);
    const { wasm, tileBytes, scenario, path } = input;
    const core = await loadCore(wasm), tile = parseTile(tileBytes);
    if (input.country) (await import("../country.js")).overCountry(core, input.country); else core.setTerrainTile(tileBytes);
    core.setScenario?.(trimAir(scenario ?? ""));
    if (input.downwind) {
      const { establishDownwind } = await import("../practice.js");
      return establishDownwind(core, input.downwind, (lat, lon) => tile.ground(lat, lon).height);
    }
    const placeAt = approachPlacement(path, (lat, lon) => tile.ground(lat, lon).height);
    return establishFinal(core, placeAt, path.angle);
  },
  c172: async (tiers) => {
    const { buildData } = await import("../lab/hero/aircraft/c172/build.js");
    return tiers.map(buildData);
  },
  sr71: async (tiers) => {
    const { buildData } = await import("../lab/hero/aircraft/sr71/build.js");
    return tiers.map(buildData);
  },
  /** The far field where the aircraft is going (lab/hero/data/fartravel.js). */
  farbox: async (input) => (await import("../lab/hero/data/fartravel.js")).buildBox(input),
  /** The ground about an aircraft between the airports (lab/hero/data/near.js). */
  nearbox: async (input) => (await import("../lab/hero/data/near.js")).buildNear(input),
  /** A region about an aircraft away from the baked ones (lab/hero/data/made.js). */
  made: async (input) => (await import("../lab/hero/data/made.js")).buildMade(input),
  countryairport: async (input) => (await import("../lab/hero/world/country-airport-made.js")).airportOf(input),
  water: async (world) => { const m = await import("../lab/hero/world/water-data.js"); const field = m.packWater(m.waterData(world)); if (world.windFrom !== undefined) { field.wind = m.windField(m.attachWater(field), world, world.windFrom); field.sea0 = (await import("../lab/hero/world/water-waves.js")).seaFor(world.windSpeed); } return field; },
  sea: async (speed) => (await import("../lab/hero/world/water-waves.js")).seaFor(speed),
  buildings: async (input) => (await import("../lab/hero/world/buildings-made.js")).makeBuildings(input),
  roads: async (input) => (await import("../lab/hero/world/roads-made.js")).makeRoads(input),
  vegmap: async (input) => (await import("../lab/hero/veg/vegmap.js")).readMaps(input),
  terrain: async (input) => (await import("../lab/hero/terrain-maps.js")).terrainMaps(input),
  /** The trees, buildings and roads of the region, placed on its ground (lab/hero/data/objects.js). */
  objects: async (input) => (await import("../lab/hero/data/objects.js")).objectsFrom(input),
  vegetation: async (options) => (await import("../lab/hero/veg/forest.js")).growShare(options),
};

/** The ArrayBuffers under every typed array in `value` (to move them between threads, not copy them). */
export function buffersOf(value, out = new Set()) {
  if (ArrayBuffer.isView(value)) out.add(value.buffer);
  else if (value instanceof ArrayBuffer) out.add(value);
  else if (Array.isArray(value)) for (const v of value) buffersOf(v, out);
  else if (value && typeof value === "object") for (const k in value) buffersOf(value[k], out);
  return out;
}
