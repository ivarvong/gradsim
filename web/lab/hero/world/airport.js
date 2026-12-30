// The airport, built from FAA-style records (NASR runway ends and lighting codes, the airport-mapping polygons of
// bake/airport.py): pavement, paint, signs, lights, the place. Each piece is its own file (airport-*.js); this one
// starts them and fans the part's calls out. ?noairport=pavement,lights,... turns pieces off.
import { loadAirportData } from "./airport-data.js";
import { createAirportLights } from "./airport-lights.js";
import { createPavement, PAINT, WGSL as PAVE_WGSL } from "./airport-pavement.js";
import { createProps, airfieldMeshes, WGSL as PROPS_WGSL } from "./airport-props.js";

export const WGSL = { ...PAVE_WGSL, ...PROPS_WGSL };

/** Taxiway paint of the airport product (web/airport.js taxiwayLines: AC 150/5340-1M centrelines, enhanced centrelines, holding positions) as ribbons. */
/**
 * The taxiway centrelines as paint. They are the medial axis of the taxiway polygons (bake/airport.py), which wanders
 * where the pavement is wide or meets a fillet: an S of a few metres that no painter lays (round m01 rwy: a bright
 * squiggle on the apron). Painted centrelines turn on radii of tens of metres (AC 150/5300-13B 4.8: fillets for
 * a 75 ft+ centreline radius), so each line is smoothed over +-16 m and cut where it still turns tighter than 20 m;
 * pieces left under 20 m are dropped.
 */
function smoothLine(pts, RMIN = 20) {
  // Resample at 2 m along the line.
  const R = [pts[0]];
  for (let k = 1; k < pts.length; k++) {
    const a = pts[k - 1], b = pts[k], n = Math.max(1, Math.round(Math.hypot(b[0] - a[0], b[1] - a[1]) / 2));
    for (let t = 1; t <= n; t++) R.push([a[0] + (b[0] - a[0]) * t / n, a[1] + (b[1] - a[1]) * t / n]);
  }
  const W = 8, S = R.map((p, k) => {
    if (k < W || k >= R.length - W) return p;           // ends stay where the data puts them (holding positions)
    let x = 0, z = 0, w = 0;
    for (let j = -W; j <= W; j++) { const g = Math.exp(-(j * j) / (2 * (W / 2) ** 2)); x += R[k + j][0] * g; z += R[k + j][1] * g; w += g; }
    return [x / w, z / w];
  });
  const out = []; let cur = [S[0]];
  const len = (q) => q.reduce((s, p, i) => (i ? s + Math.hypot(p[0] - q[i - 1][0], p[1] - q[i - 1][1]) : 0), 0);
  for (let k = 1; k < S.length - 1; k++) {
    const a = S[k - 1], b = S[k], c = S[k + 1];
    const ab = Math.hypot(b[0] - a[0], b[1] - a[1]), bc = Math.hypot(c[0] - b[0], c[1] - b[1]), ac = Math.hypot(c[0] - a[0], c[1] - a[1]);
    const cross = Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]));
    const radius = cross > 1e-6 ? (ab * bc * ac) / (2 * cross) : Infinity;
    cur.push(b);
    if (radius < RMIN) { if (len(cur) >= 20) out.push(cur); cur = [b]; }
  }
  cur.push(S.at(-1));
  if (len(cur) >= 20) out.push(cur);
  return out;
}
function taxiLines(ctx) {
  return ctx.objects.airport.markings.taxiways.flatMap((l) => {
    const points = [];
    for (let k = 0; k < l.points.length; k += 3) points.push([l.points[k], l.points[k + 2]]);
    if (points.length < 2) return [];
    // AC 150/5340-1M 1.4: on light pavement markings are outlined in black, 6 in.
    return smoothLine(points).map((q) => ({ points: q, width: l.width, dash: l.dash, colour: PAINT.yellow, outline: 0.15 }));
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
  if (pavement) pavement.setLines([...taxiLines(ctx), ...(pavement.apronLines ?? [])]);
  const lights = await start("lights", () => createAirportLights(ctx, shared, data, pavement));
  if (lights) ctx.SKIP.add("light sprites");   // the old sprite pass: its lamps are drawn by lamps.js now, under the same layer switch
  if (pavement) await start("props", async () => {
    const props = await createProps(ctx, shared), { font, meshes } = airfieldMeshes(ctx, shared, data, pavement);
    props.setAtlas(font.w, font.h, font.data);
    for (const [name, m] of Object.entries(meshes)) props.set(name, m.mesh, { far: m.far });
    return props;
  });
  const each = (m) => (...a) => { for (const p of pieces) p[m]?.(...a); };
  return {
    data, pieces,
    update: each("update"), drawShadow: each("drawShadow"), drawGBuffer: each("drawGBuffer"), drawForward: each("drawForward"),
    async setTargets(t) { for (const p of pieces) await p.setTargets?.(t); },
    get stats() { return Object.fromEntries(pieces.filter((p) => p.stats).map((p) => [p.name, p.stats])); },
  };
}
