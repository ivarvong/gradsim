// The airport's records in frame W, for every airport-*.js piece: FAA NASR (world.json `airports`: runway ends,
// surface and condition, marking and lighting codes) and the airport-mapping product of bake/airport.py (pavement
// polygons with their names, taxiway centrelines, holding positions, named building footprints, wind indicators, the
// beacon). Nothing here knows which airport it is.
import { toW, toGeo } from "../data/frame.js";
import { airportFromRunways } from "../data/region.js";
import { parseRunway } from "../../../aids.js";

const FT = 0.3048;

export async function loadAirportData(ctx) {
  const get = async (u) => { const r = await fetch(u); if (!r.ok) throw new Error(`${u}: ${r.status}`); return r.json(); };
  const manifest = await get(ctx.base + "world.json");
  const product = manifest.airport_surfaces ? await get(ctx.base + manifest.airport_surfaces.file) : null;
  const nasr = manifest.airports.find((a) => a.id === product?.airport) ?? manifest.airports[0];
  if (!nasr) return null;
  const o = product?.origin, q = product?.unit_deg;
  const xz = (dlon, dlat) => { const p = toW(o.lat + dlat * q, o.lon + dlon * q); return [p[0], p[2]]; };
  const nasrOnly = product ? null : airportFromRunways(nasr, { toW, toGeo }), ringW = (r) => r.map(([la, lo]) => { const p = toW(la, lo); return [p[0], p[2]]; });
  const ring = (flat) => { const out = []; for (let k = 0; k < flat.length; k += 2) out.push(xz(flat[k], flat[k + 1])); if (out.length > 3 && Math.hypot(out[0][0] - out.at(-1)[0], out[0][1] - out.at(-1)[1]) < 1e-6) out.pop(); return out; };
  const M = ctx.objects.airport.markings.runways;
  const runways = nasr.runways.map((raw, k) => {
    const rw = parseRunway(raw), m = M.find((r) => r.id === raw.id) ?? M[k];
    const origin = [m.originW[0], m.originW[2]], axis = [m.axisW[0], m.axisW[2]], right = [m.rightW[0], m.rightW[2]];
    return {
      id: raw.id, raw, rw, origin, axis, right, scale: m.scale, length: rw.length, width: rw.width, polygons: m.polygons,
      surface: /^CONC/.test(raw.surface ?? "") ? "concrete" : "asphalt",
      // NASR condition (EXCELLENT, GOOD, FAIR, POOR, FAILED) as 0..1 of distress.
      distress: { EXCELLENT: 0.05, GOOD: 0.25, FAIR: 0.55, POOR: 0.8, FAILED: 1 }[raw.condition] ?? 0.35,
      /** Runway frame (s along from the first end, c to the right) to W [x, z] and back. */
      xz: (s, c) => [origin[0] + axis[0] * s * m.scale + right[0] * c, origin[1] + axis[1] * s * m.scale + right[1] * c],
      sc: (x, z) => [((x - origin[0]) * axis[0] + (z - origin[1]) * axis[1]) / m.scale, (x - origin[0]) * right[0] + (z - origin[1]) * right[1]],
    };
  });
  return {
    id: nasr.id, nasr, product, runways, FT,
    pavements: nasrOnly ? nasrOnly.pavements.map((p) => ({ ...p, rings: p.rings.map((r) => ringW(r).slice(0, -1)) })) : product.pavements.map((p) => ({ kind: p.kind, name: p.name ?? "", rings: p.rings.map(ring) })),
    outline: nasrOnly ? nasrOnly.outline.map((poly) => poly.map(ringW)) : (product.outline ?? []).map((poly) => poly.map(ring)),
    centrelines: (product?.centrelines ?? []).map((c) => ({ halfWidth: c.half_width, points: ring(c.points) })),
    // dir: unit, W (x, z), from the taxiway towards the runway.
    holds: (product?.holds ?? []).map((h) => ({ at: xz(h.at[0], h.at[1]), dir: [h.dir[0], -h.dir[1]], halfWidth: h.half_width, runway: h.runway, fromCentreline: h.from_centreline_m })),
    buildings: (product?.buildings ?? []).map((b) => ({ name: b.name ?? "", rings: b.rings.map(ring) })),
    windIndicators: (product?.wind_indicators ?? []).map(([dlon, dlat, lighted]) => ({ at: xz(dlon, dlat), lighted: lighted === "YES" })),
    beacons: (product?.beacon ?? []).map(([dlon, dlat]) => xz(dlon, dlat)),
  };
}

/** A stable number in [0, 1) from integers. */
export const rnd = (a, b = 0) => { let h = Math.imul(a | 0, 374761393) ^ Math.imul(b | 0, 668265263); h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; };
/** Even-odd inside test of [x, z] against rings. */
export function insideRings(rings, x, z) {
  let hit = false;
  for (const r of rings) for (let a = 0, b = r.length - 1; a < r.length; b = a++) {
    const [xa, za] = r[a], [xb, zb] = r[b];
    if ((za > z) !== (zb > z) && x < xa + (z - za) * (xb - xa) / (zb - za)) hit = !hit;
  }
  return hit;
}
