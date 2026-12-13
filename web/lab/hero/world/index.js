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
import { createEnv } from "./env.js";

const PARTS = [
  ["water", () => import("./water.js")],
  ["ground", () => import("./ground.js")],
  ["lamps", () => import("./lamps.js")],
  ["airport", () => import("./airport.js")],
  ["buildings", () => import("./buildings.js")],
  ["roads", () => import("./roads.js")],
  // "life" (boats, traffic) is not written yet: no entry, so no request for a file that is not there.
];

export async function worldModule(ctx) {
  const Q = ctx.Q, only = Q.get("world"), no = new Set((Q.get("noworld") ?? "").split(","));
  if (only === "0") return null;
  const want = only ? new Set(only.split(",")) : null;
  // The products out of git (DATA.md "The hero renderer's world": the 0.6 m photograph, the material map, the roof refit):
  // `opts.worldData` from the page (createHeroRenderer opts, passed in ctx), else ?worlddata=<url>, else world/data/
  // beside this file (a symlink to gradsim-data) ONLY when served from this machine (a working copy). A deployed page
  // without the data (its hosting is not approved yet) asks for none of it: shared.data is null and every part keeps
  // its fallback (the wide imagery, the product's roofs), with no 404 in the console.
  const local = /^(localhost|127\.0\.0\.1|\[::1\]|::1)$/.test(globalThis.location?.hostname ?? "");
  const where = ctx.worldData ?? Q.get("worlddata") ?? (local ? "./data/" : null);
  const data = where ? new URL(where, import.meta.url).href : null;
  const shared = { env: createEnv(ctx), fields: {}, lamps: null, parts: {}, data };
  const parts = [];
  for (const [name, load] of PARTS) {
    if ((want && !want.has(name)) || no.has(name)) continue;
    const errorsBefore = ctx.gpu.errors.length;
    try {
      const mod = await load();
      const part = await mod.default(ctx, shared);
      if (!part) continue;
      if (ctx.gpu.errors.length > errorsBefore) console.warn(`world/${name}: started with GPU errors`, ctx.gpu.errors.slice(errorsBefore, errorsBefore + 3));
      part.name = name; shared.parts[name] = part; parts.push(part);
    } catch (e) {
      // A part that is missing or broken must not take the others down (they are developed side by side).
      if (!/Failed to fetch dynamically imported module|404|error loading dynamically imported/i.test(String(e))) console.warn(`world/${name} failed to start:`, e);
    }
  }
  const dead = new Set();
  const each = (method) => (...args) => {
    for (const p of parts) {
      if (!p[method] || dead.has(p)) continue;
      try { p[method](...args); } catch (e) { dead.add(p); console.error(`world/${p.name}.${method} threw; the part is off:`, e); }
    }
  };
  return {
    shared, parts,
    update(st) { shared.env.update(st); each("update")(st); },
    drawShadow: each("drawShadow"), drawGBuffer: each("drawGBuffer"), encodeAfterLighting: each("encodeAfterLighting"), encodeAfterClouds: each("encodeAfterClouds"), drawForward: each("drawForward"),
    async setTargets(t) { shared.targets = t; for (const p of parts) await p.setTargets?.(t); },
    stats: () => Object.fromEntries(parts.map((p) => [p.name, p.stats ?? null])),
  };
}
