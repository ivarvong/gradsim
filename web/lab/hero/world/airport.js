// The airport, built from FAA-style records (NASR runway ends and lighting codes, the airport-mapping polygons of
// bake/airport.py): pavement, paint, signs, lights, the place. Each piece is its own file (airport-*.js); this one
// starts them and fans the part's calls out. ?noairport=pavement,lights,... turns pieces off.
import { loadAirportData } from "./airport-data.js";
import { createAirportLights } from "./airport-lights.js";
import { createPavement, PAINT, WGSL as PAVE_WGSL } from "./airport-pavement.js";

export const WGSL = { ...PAVE_WGSL };

/** Taxiway paint of the airport product (web/airport.js taxiwayLines: AC 150/5340-1M centrelines, enhanced centrelines, holding positions) as ribbons. */
function taxiLines(ctx) {
  return ctx.objects.airport.markings.taxiways.map((l) => {
    const points = [];
    for (let k = 0; k < l.points.length; k += 3) points.push([l.points[k], l.points[k + 2]]);
    // AC 150/5340-1M 1.4: on light pavement markings are outlined in black, 6 in.
    return { points, width: l.width, dash: l.dash, colour: PAINT.yellow, outline: 0.15 };
  });
}

export default async function createAirport(ctx, shared) {
  if (!ctx.objects.airport) return null;
  const off = new Set((ctx.Q.get("noairport") ?? "").split(","));
  const data = await loadAirportData(ctx);
  const pieces = [];
  const start = async (name, make) => {
    if (off.has(name)) return null;
    try { const p = await make(); if (p) { p.name ??= name; pieces.push(p); } return p; } catch (e) { console.warn(`world/airport ${name} failed:`, e); return null; }
  };
  const pavement = await start("pavement", () => createPavement(ctx, shared, data, {}));
  if (pavement) pavement.setLines(taxiLines(ctx));
  const lights = await start("lights", () => createAirportLights(ctx, shared, data, pavement));
  if (lights) ctx.SKIP.add("lights");   // the old sprite pass: its lamps are drawn by lamps.js now
  const each = (m) => (...a) => { for (const p of pieces) p[m]?.(...a); };
  return {
    data, pieces,
    update: each("update"), drawShadow: each("drawShadow"), drawGBuffer: each("drawGBuffer"), drawForward: each("drawForward"),
    async setTargets(t) { for (const p of pieces) await p.setTargets?.(t); },
    get stats() { return Object.fromEntries(pieces.filter((p) => p.stats).map((p) => [p.name, p.stats])); },
  };
}
