// The airports of the country between the baked regions (files.js COUNTRY, bake/country_airports.py): the one
// the aircraft is near is made as it comes near, from its runways' ends alone, by the same code as a region's airport
// (airport.js) and on the ground the wheels feel, and let go of when another is nearer. One at a time.
import { job } from "../../../gfx/jobs.js";
import { collected } from "../../../gfx/gpu-ledger.js";
import { bytes as early, json as earlyJson } from "../../../files.js";

/** From how far (m) it is made, and from how far it is no longer drawn. A runway is a line two pixels wide from 15 km. CHOSEN. */
const COME = 18000, GO = 26000;

export default async function createCountryAirports(ctx, shared) {
  if (!ctx.country) return null;
  const { base, index } = ctx.country, { frame, terrain: T } = ctx.world, all = await earlyJson(base + ctx.country.airports);
  const list = all.map((a) => ({ a, at: frame.toW(a.lat, a.lon) }));
  let turn = 0;       // counts the origin's moves: what was asked for before one is thrown away
  /** A baked region draws its own. */
  const baked = ({ at: [x, , z] }) => !ctx.world.made && x > T.x0 && x < T.x0 + (T.cols - 1) * T.dx && z > T.z0 + (T.rows - 1) * T.dz && z < T.z0;
  let here = null, making = null, failed = new Set(), targets = shared.targets ?? null;
  const far = (o, eye) => Math.hypot(o.at[0] - eye[0], o.at[2] - eye[2]);
  /** `at`: the frame it is made in, where that is not W's yet (ahead). */
  async function make(o, at = frame) {
    const made = await job("countryairport", [{ base, index, airport: o.a, origin: [at.lat0, at.lon0], maxTexture: Math.min(8192, ctx.gpu.device.limits.maxTextureDimension2D) }]);
    const { default: createAirport } = await import("./airport.js"), { sampler } = await import("./country-airport-made.js");
    const ground = sampler(made.tiles, at), manifest = { airports: [o.a] }, held = [];
    // Its own fields: the region's pavement is what the region's props stand on.
    const part = await createAirport({ ...ctx, gpu: collected(ctx.gpu, held), manifest, objects: { airport: made.airport }, groundAt: ground, world: { ...ctx.world, surveyed: false }, SKIP: new Set() }, { ...shared, fields: { ...shared.fields } });
    if (targets) await part?.setTargets?.(targets);
    return part && { o, part, held };
  }
  /** All it put on the graphics chip goes with it: a crossing comes by a hundred airports. */
  const free = (m) => { const held = m?.held ?? []; if (held.length) ctx.caughtUp().then(() => { for (const o of held) o.destroy(); }); };   // a frame that is going over may draw with it still
  function drop() { free(here); here = null; }
  const each = (m) => (...args) => { if (here) here.part[m]?.(...args); };
  /** What it is made for is the nearest. */
  const nearest = (eye) => { let best = null, d = COME; for (const o of list) { const k = far(o, eye); if (k < d && !failed.has(o.a.id) && !baked(o)) { best = o; d = k; } } return [best, d]; };
  return {
    /** The one that is there made again for W about another origin, `at` (data/frame.js makeFrame): a function that puts it in the place of this one, once W is that, and says whether there is one. */
    async ahead(at) {
      while (making) await new Promise((r) => setTimeout(r, 20));
      const o = here?.o, next = o && await make(o, at).catch(() => null);
      return () => { turn++; const same = here?.o === o; drop(); for (const q of list) q.at = frame.toW(q.a.lat, q.a.lon); if (same) here = next; else free(next); return !!here; };
    },
    /** For checks: which airport is there, and whether one is on its way. */
    get stats() { return { airport: here?.o.a.id ?? null, making: making?.a.id ?? null }; },
    update(st) {
      const eye = st.eye, [best, d] = nearest(eye), asked = turn;
      if (best && best !== here?.o && !making && !(here && far(here.o, eye) < d + 3000)) {
        making = best;
        // It comes in as any new part does, so that the chip gets the first use of its pipelines one at a time (renderer.js join).
        make(best).then((m) => m && ctx.join(async () => { if (asked !== turn) return free(m); drop(); here = m; }), (e) => { failed.add(best.a.id); console.warn(`country airport ${best.a.id}:`, e); }).finally(() => { making = null; });
      }
      if (here && (baked(here.o) || far(here.o, eye) > GO)) drop();
      if (here) here.part.update?.(st);
    },
    drawShadow: each("drawShadow"), drawGBuffer: each("drawGBuffer"), drawForward: each("drawForward"),
    async setTargets(t) { targets = t; await here?.part.setTargets?.(t); },
  };
}
