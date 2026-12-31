// The airports of the country between the baked regions (files.js COUNTRY, bake/country_airports.py): the one
// the aircraft is near is made as it comes near, from its runways' ends alone, by the same code as a region's airport
// (airport.js) and on the ground the wheels feel, and let go of when another is nearer. One at a time.
import { job } from "../../../gfx/jobs.js";
import { bytes as early, json as earlyJson } from "../../../files.js";

/** From how far (m) it is made, and from how far it is no longer drawn. A runway is a line two pixels wide from 15 km. CHOSEN. */
const COME = 18000, GO = 26000;

export default async function createCountryAirports(ctx, shared) {
  if (!ctx.country) return null;
  const { base, index } = ctx.country, { frame, terrain } = ctx.world, all = await earlyJson(base + ctx.country.airports);
  const edge = [terrain.x0, terrain.z0 + (terrain.rows - 1) * terrain.dz, terrain.x0 + (terrain.cols - 1) * terrain.dx, terrain.z0];
  const list = all.map((a) => ({ a, at: frame.toW(a.lat, a.lon) })).filter(({ at: [x, , z] }) => ctx.world.made || !(x > edge[0] && x < edge[2] && z > edge[1] && z < edge[3]));   // the region draws its own
  let here = null, making = null, failed = new Set(), targets = shared.targets ?? null;
  const far = (o, eye) => Math.hypot(o.at[0] - eye[0], o.at[2] - eye[2]);
  async function make(o) {
    const made = await job("countryairport", [{ base, index, airport: o.a, origin: [frame.lat0, frame.lon0], maxTexture: Math.min(8192, ctx.gpu.device.limits.maxTextureDimension2D) }]);
    const { default: createAirport } = await import("./airport.js"), { sampler } = await import("./country-airport-made.js");
    const ground = sampler(made.tiles, frame), manifest = { airports: [o.a] };
    // Its own fields: the region's pavement is what the region's props stand on.
    const part = await createAirport({ ...ctx, manifest, objects: { airport: made.airport }, groundAt: ground, world: { ...ctx.world, surveyed: false }, SKIP: new Set() }, { ...shared, fields: { ...shared.fields } });
    if (targets) await part?.setTargets?.(targets);
    return part && { o, part };
  }
  const each = (m) => (...args) => { if (here && here.drawn) here.part[m]?.(...args); };
  return {
    /** For checks: which airport is there, and whether one is on its way. */
    get stats() { return { airport: here?.o.a.id ?? null, making: making?.a.id ?? null }; },
    update(st) {
      const eye = st.eye; let best = null, d = COME;
      for (const o of list) { const k = far(o, eye); if (k < d && !failed.has(o.a.id)) { best = o; d = k; } }
      if (best && best !== here?.o && !making && !(here && far(here.o, eye) < d + 3000)) {
        making = best;
        make(best).then((m) => { here = m; }, (e) => { failed.add(best.a.id); console.warn(`country airport ${best.a.id}:`, e); }).finally(() => { making = null; });
      }
      if (here) { here.drawn = far(here.o, eye) < GO; if (here.drawn) here.part.update?.(st); }
    },
    drawShadow: each("drawShadow"), drawGBuffer: each("drawGBuffer"), drawForward: each("drawForward"),
    async setTargets(t) { targets = t; await here?.part.setTargets?.(t); },
  };
}
