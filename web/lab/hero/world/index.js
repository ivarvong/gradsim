// The world surface as ONE renderer module (README.md "Modules"): water, ground materials, buildings, roads and
// infrastructure, the airport, and the lamps that light the ground. Each part is its own file with the same shape as
// a renderer module; this file starts them, isolates their failures and fans the renderer's calls out to them.
//
//   createHeroRenderer(canvas, { modules: [worldModule] })
//
// A part is `async (ctx, shared) => part | null`, where ctx is the renderer's module context (README) and `shared`
// is what the parts give each other:
//   shared.env      the scenario the surface reacts to, one object every part reads each frame (env.js):
//                   wind { dir (degrees true, FROM), speed m/s, gust 0..1 }, wet 0..1 (rain-wet ground), puddles 0..1,
//                   date (Date | null), night 0..1 (0 day, 1 full night: lamps, windows and traffic lights follow it),
//                   season 0..1 of the year.
//   shared.fields   CPU fields in frame W other parts sample (water-data.js: depth and level of every water body).
//   shared.lamps    the lamp system (lamps.js) once the airport part has made it: add(list) for any part's fixtures.
//   shared.parts    the started parts by name.
// A part returns any of the module methods (update, drawShadow, drawGBuffer, encodeAfterLighting, drawForward,
// setTargets) plus `stats` and `WGSL`. URL: ?world=water,buildings (only these), ?noworld=roads (all but these),
// ?world=0 (none: the renderer as it was).
import { prepareAsset } from "../../../gfx/jobs.js";
import { createEnv } from "./env.js";

const PARTS = [
  ["water", () => import("./water.js")],
  ["ground", () => import("./ground.js")],
  ["lamps", () => import("./lamps.js")],
  ["airport", () => import("./airport.js")],
  ["buildings", () => import("./buildings.js")],
  ["roads", () => import("./roads.js")],
  ["city", () => import("./city.js")],
  ["streets", () => import("./city-streets.js")],
  ["country", () => import("./country-airport.js")],   // the airports between the regions (ctx.country)
  // "life" (boats, traffic) is not written yet: no entry, so no request for a file that is not there.
];

/** What the first picture stands on (ctx.late): the runway and what lights it. The rest comes with the module's rest(). */
export const FIRST = new Set(["lamps", "airport"]);

/** The parts that a place made on the way has (data/made.js); the others draw what was baked for a region. */
const ANYWHERE = new Set(["ground", "lamps", "country"]);

function enabledParts(ctx) {
  const Q = ctx.Q, only = Q.get("world"), no = new Set((Q.get("noworld") ?? "").split(","));
  if (only === "0") return [];
  const want = only ? new Set(only.split(",")) : null;
  return PARTS.filter(([name]) => (!want || want.has(name)) && !no.has(name) && (!ctx.world.made || ANYWHERE.has(name)));
}

export function prepareWorld(ctx) {
  const { water, terrain, canopy, farfield, frame } = ctx.world;
  if (!water || !enabledParts(ctx).some(([name]) => name === "water")) return null;
  const { geoidAt, ...grid } = terrain;
  const inner = farfield?.tiers?.inner, { wind } = createEnv(ctx);   // the first wind's fetch and waves are made there too
  return prepareAsset("water", { water, terrain: grid, canopy, farfield: { tiers: { inner } }, origin: [frame.lat0, frame.lon0], windFrom: wind.dir, windSpeed: wind.speed });
}

export async function worldModule(ctx, prepared = null) {
  const enabled = enabledParts(ctx), Q = ctx.Q;
  if (Q.get("world") === "0") return null;
  // The products out of git (DATA.md "The hero renderer's world": the 0.6 m photograph, the material map, the roof refit):
  // Opt in to the external bake only when the server actually has it.
  const where = ctx.worldData ?? (Q.get("worlddata") === "1" ? "./data/" : null);
  const data = where ? new URL(where, import.meta.url).href : null;
  const shared = { env: createEnv(ctx), fields: {}, lamps: null, parts: {}, data };
  const parts = [], order = enabled.map(([name]) => name);
  const given = {};   // by part: what its own prepare() is making in a worker
  async function start1([name, load], ready = null) {
    const start = performance.now();
    const errorsBefore = ctx.gpu.errors.length;
    try {
      const mod = await load();
      // Water has a budget of its own (gfx/frame-budget.data.js); every other part is on the surface's line.
      const part = await mod.default(name === "water" && ctx.own ? { ...ctx, gpu: ctx.own("water") } : ctx, shared, name === "water" ? prepared : given[name]);
      if (!part) return;
      if (name === "water") ctx.spans?.(part, "water", "update", "encodeBeforeGeometry", "drawGBuffer", "encodeAfterLighting", "encodeAfterClouds", "drawForward");
      if (ctx.gpu.errors.length > errorsBefore) console.warn(`world/${name}: started with GPU errors`, ctx.gpu.errors.slice(errorsBefore, errorsBefore + 3));
      part.name = name;
      // In the order of PARTS whichever came first: they draw over one another.
      const enter = () => { shared.parts[name] = part; const k = parts.findIndex((p) => order.indexOf(p.name) > order.indexOf(name)); parts.splice(k < 0 ? parts.length : k, 0, part); };
      if (ready) await ready(async (t) => { shared.targets = t; await part.setTargets?.(t); enter(); }); else enter();
    } catch (e) {
      // A part that is missing or broken must not take the others down (they are developed side by side).
      if (!/Failed to fetch dynamically imported module|404|error loading dynamically imported/i.test(String(e))) console.warn(`world/${name} failed to start:`, e);
    } finally { performance.measure("sim:world-" + name, { start }); }
  }
  for (const p of enabled) if (!ctx.late || FIRST.has(p[0])) await start1(p);
  const dead = new Set();
  // The page's layer (renderer.js pageSide LAYERS) that turns each part's drawing off; the ground is the terrain's own.
  const LAYER = { water: "water", roads: "roads", airport: "runways", country: "runways", buildings: "scenery", city: "scenery", streets: "lights", lamps: "lights" }, off = (p) => ctx.hidden?.has(LAYER[p.name]);
  const each = (method) => (...args) => {
    for (const p of parts) {
      if (!p[method] || dead.has(p) || off(p)) continue;
      try { p[method](...args); } catch (e) { dead.add(p); console.error(`world/${p.name}.${method} threw; the part is off:`, e); }
    }
  };
  /** A cascade built in slices: the parts that share their casters out (`shadowSlices`) draw a slice each time, the others all of theirs in the first. */
  const cast = each("drawShadow"), castSlice = (pass, k, cascade, st, slice) => {
    for (const p of parts) {
      if (!p.drawShadow || dead.has(p) || off(p) || (slice.i && !p.shadowSlices)) continue;
      try { p.drawShadow(pass, k, cascade, st, p.shadowSlices ? slice : undefined); } catch (e) { dead.add(p); console.error(`world/${p.name}.drawShadow threw; the part is off:`, e); }
    }
  };
  return {
    shared, parts,
    get shadowSlices() { return Math.max(1, ...parts.map((p) => p.shadowSlices ?? 1)); },
    /**
     * ctx.late: start the other parts, each brought in by renderer.js join(), with a pause before each. The buildings need
     * nothing of the others and are worked out beside them; the roads ask the water how deep it is, and follow it.
     * `data`: the promise of prepareWorld's answer.
     */
    rest: ctx.late ? async (data, join, pause) => {
      const get = (name) => enabled.find((p) => p[0] === name), begin = async (name) => { const p = get(name); if (p) given[name] = (await p[1]()).prepare?.(ctx, shared); };
      const come = async (name) => { const p = get(name); if (!p) return; await given[name]; await pause(); await start1(p, join); };
      const others = enabled.map((p) => p[0]).filter((name) => !FIRST.has(name) && !["water", "ground", "buildings", "roads"].includes(name));
      await Promise.all([
        begin("buildings").then(() => come("buildings")),
        (async () => { prepared = await data; await come("water"); await begin("roads"); await come("ground"); await come("roads"); for (const name of others) await come(name); })(),
      ]);
    } : undefined,
    get lightingTarget() { return shared.parts.water?.lightingTarget; },
    update(st) { shared.env.update(st); for (const p of parts) if (p.update && !dead.has(p)) try { p.update(st); } catch (e) { dead.add(p); console.error(`world/${p.name}.update threw; the part is off:`, e); } },
    encodeBeforeGeometry: each("encodeBeforeGeometry"),
    drawShadow: (pass, k, cascade, st, slice) => slice ? castSlice(pass, k, cascade, st, slice) : cast(pass, k, cascade, st), drawGBuffer: each("drawGBuffer"), encodeAfterLighting: each("encodeAfterLighting"), encodeAfterClouds: each("encodeAfterClouds"), drawForward: each("drawForward"),
    async setTargets(t) { shared.targets = t; for (const p of parts) await p.setTargets?.(t); },
    stats: () => Object.fromEntries(parts.map((p) => [p.name, p.stats ?? null])),
  };
}
