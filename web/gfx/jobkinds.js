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
    core.setTerrainTile(tileBytes);
    core.setScenario?.(trimAir(scenario ?? ""));
    if (input.downwind) {
      const { establishDownwind } = await import("../practice.js");
      return establishDownwind(core, input.downwind, (lat, lon) => tile.ground(lat, lon).height);
    }
    const placeAt = approachPlacement(path, (lat, lon) => tile.ground(lat, lon).height);
    return establishFinal(core, placeAt, path.angle);
  },
  cockpit: async (detail) => (await import("../aircraft/c172-batches.js")).buildCockpitBatches(detail),
  c172: async (tiers) => {
    const { buildData } = await import("../lab/hero/aircraft/c172/build.js");
    return tiers.map(buildData);
  },
  sr71: async (details) => {
    const { buildData } = await import("../lab/hero/aircraft/sr71/build.js");
    return details.map((detail) => buildData({ detail }));
  },
  /** The far field where the aircraft is going (lab/hero/data/fartravel.js). */
  farbox: async (input) => (await import("../lab/hero/data/fartravel.js")).buildBox(input),
  water: async (world) => (await import("../lab/hero/world/water-data.js")).waterData(world),
  vegetation: async (options) => (await import("../lab/hero/veg/forest.js")).growForest(options),

  /** The pavement's micro-texture (gfx/pavement.js). */
  micro: async (size) => (await import("./pavement.js")).microTexture(size),
  /** The clouds' shape noise (gfx/cloudnoise.js). */
  shape: async (n, cells, seed) => (await import("./cloudnoise.js")).shapeNoise(n, cells, seed),
  /** The sky model's tables for a visibility (gfx/atmosphere.js `skyTables`). */
  sky: async (visibilityKm) => { const m = await import("./atmosphere.js"); return m.skyTables(m.atmosphere(visibilityKm)); },
  /** The shared detail noise texture (gfx/noise.js `detailTexture`). */
  detail: async (size) => (await import("./noise.js")).detailTexture(size),
  /** The airport's ground, pavement field, paint atlas and taxiway lines (airport.js `airportGeometry`). */
  airport: async (args) => (await import("../airport.js")).airportGeometryFrom(args),
  /** The runways' photographed tone into the paint atlas (airport.js `runwayTone`). */
  tone: async (args) => (await import("../airport.js")).runwayToneFrom(args),
  /** The lidar window's trees and buildings (objectgeom.js `lidarGeometry`). */
  lidar: async (args) => (await import("../objectgeom.js")).lidarGeometryFrom(args),
  /** The tile-wide buildings (objectgeom.js `wideBuildingsGeometry`). */
  buildings: async (args) => (await import("../objectgeom.js")).wideBuildingsGeometryFrom(args),
  /** The tile-wide canopy grid and its far shell's mesh (objectgeom.js `canopyShellGeometry`). */
  canopy: async (args) => (await import("../objectgeom.js")).canopyFrom(args),
};

/** The ArrayBuffers under every typed array in `value` (to move them between threads, not copy them). */
export function buffersOf(value, out = new Set()) {
  if (ArrayBuffer.isView(value)) out.add(value.buffer);
  else if (value instanceof ArrayBuffer) out.add(value);
  else if (Array.isArray(value)) for (const v of value) buffersOf(v, out);
  else if (value && typeof value === "object") for (const k in value) buffersOf(value[k], out);
  return out;
}
