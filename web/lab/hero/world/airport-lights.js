// The airport's lights as lamps (lamps.js): every fixture of the airport product (objects.js buildLights: runway edge,
// threshold and end, centreline, touchdown zone, the MALSR's bars and sequenced flashers, REIL, PAPI, the beacon)
// handed to the lamp system with its FAA beam table, plus what `extra` adds (taxiway lights, floods, obstruction
// lights: airport.js builds those).
//
// Intensities are the product's (web/gfx/photometry.js, AC 150/5345-46F tables 3-1 to 3-3) times the circuit's step
// (renderer.js: S.lightStep by day, NIGHT.lightStep by night; one step for every circuit: a SIMPLIFICATION, the
// tower sets each circuit separately). The PAPI is decided per unit per frame for the eye (AC 150/5345-28H: aids.js
// papiWhiteness, photometry.js papiIntensity).
import { LAMP_FLOATS, KIND, faaKind } from "./lamps.js";
import { CATALOGUE } from "./luminaires.js";
import { insideRings } from "./airport-data.js";
import { papiWhiteness } from "../../../aids.js";
import { papiIntensity, PAPI_WHITE_OVER_RED } from "../../../gfx/photometry.js";

/** How far each kind's light on the ground is drawn (m). CHOSEN: where a pool of that fixture stops reading. */
const POOL = { edge: 9, threshold: 9, "runway end": 9, centreline: 14, "touchdown zone": 12, approach: 12, "approach threshold": 9, "approach flasher": 30, REIL: 30, RAIL: 30, PAPI: 0, beacon: 0 };

export function createAirportLights(ctx, shared, data) {
  const lamps = shared.lamps, A = ctx.objects.airport?.lights;
  if (!lamps || !A) return null;
  const n = A.count, kinds = A.kinds, beams = A.beams.map((b) => b.name);
  const fixed = [], papi = [], beaconPos = [];
  for (let k = 0; k < n; k++) {
    const kind = kinds[A.lights[k * 8 + 7]];
    if (kind === "PAPI") papi.push(k); else if (kind === "beacon") { if (!beaconPos.some((p) => p[0] === A.lights[k * 8] && p[2] === A.lights[k * 8 + 2])) beaconPos.push([A.lights[k * 8], A.lights[k * 8 + 1], A.lights[k * 8 + 2]]); }
    else fixed.push(k);
  }
  const base = new Float32Array(fixed.length * LAMP_FLOATS);
  fixed.forEach((k, i) => {
    const L = A.lights.subarray(k * 8, k * 8 + 8), M = A.aim.subarray(k * 8, k * 8 + 8), kind = kinds[L[7]];
    base.set([L[0], L[1], L[2], POOL[kind] ?? 8, L[3], L[4], L[5], L[6], M[0], M[1], M[2], M[4] || 1, faaKind(beams[M[3]]), M[6], M[7], 0], i * LAMP_FLOATS);
  });
  const live = new Float32Array(base);
  let step = -1;
  const gFixed = lamps.add("airport", live);
  // The beacon: a lens turning at 12 rpm that shows white and green alternately, 24 to 30 flashes a minute (AC
  // 150/5345-12F L-802A). Two beams half a turn apart, 5 degrees up; 75,000 cd white (CHOSEN inside the L-802A
  // class; the green filter passes about 15 %).
  const up = Math.sin(5 * Math.PI / 180), ho = Math.cos(5 * Math.PI / 180), cosB = Math.cos(7 * Math.PI / 180);
  const W = A.colours.white, G = A.colours.green;
  const bd = new Float32Array(beaconPos.length * 2 * LAMP_FLOATS);
  beaconPos.forEach((p, i) => {
    bd.set([p[0], p[1], p[2], 0, W[0], W[1], W[2], 75000, ho, up, 0, cosB, KIND.rotating, 5, 0, 0], i * 32);
    bd.set([p[0], p[1], p[2], 0, G[0], G[1], G[2], 11000, -ho, up, 0, cosB, KIND.rotating, 5, 0, 0], i * 32 + 16);
  });
  if (bd.length) lamps.add("airport-beacon", bd);
  // Apron floodlighting (FAA AC 150/5300-13B and IES RP-37 practice: 20-30 m masts along the apron's edge, 20-50 lux on
  // the stands, roughly every 80-120 m): masts on a 95 m lattice over each apron polygon (data.pavements, the FAA
  // airport-mapping outlines), kept where they stand within 45 m of the apron's edge and not on a runway or taxiway.
  // Each mast is luminaires.js `apron` (110,000 lm of 4,000 K LED floods as one type V wide source). CHOSEN lattice
  // and margin; the masts are not drawn as geometry yet (by night only their light shows).
  const aprons = (data?.pavements ?? []).filter((p) => p.kind === "apron"), others = (data?.pavements ?? []).filter((p) => p.kind !== "apron");
  const mastData = [], flood = CATALOGUE.apron();
  const edgeDist = (rings, x, z) => { let d = 1e9; for (const r of rings) for (let a = 0, b = r.length - 1; a < r.length; b = a++) { const [xa, za] = r[a], [xb, zb] = r[b], ex = xb - xa, ez = zb - za, t = Math.max(0, Math.min(1, ((x - xa) * ex + (z - za) * ez) / (ex * ex + ez * ez || 1))); d = Math.min(d, Math.hypot(xa + ex * t - x, za + ez * t - z)); } return d; };
  for (const ap of aprons) {
    let x0 = 1e9, x1 = -1e9, z0 = 1e9, z1 = -1e9;
    for (const r of ap.rings) for (const [x, z] of r) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); z0 = Math.min(z0, z); z1 = Math.max(z1, z); }
    for (let x = Math.ceil(x0 / 95) * 95; x <= x1; x += 95) for (let z = Math.ceil(z0 / 95) * 95; z <= z1; z += 95) {
      if (!insideRings(ap.rings, x, z) || edgeDist(ap.rings, x, z) > 45 || others.some((o) => insideRings(o.rings, x, z))) continue;
      const g = ctx.groundAt(x, z);
      mastData.push(x, g + flood.mh, z, 5 * flood.mh, flood.rgb[0], flood.rgb[1], flood.rgb[2], flood.cd, 1, 0, 0, 0, flood.kind, 0, 0, 1.05);
    }
  }
  if (mastData.length) lamps.add("airport-apron", new Float32Array(mastData));
  const units = A.papi.flatMap((p) => p.units), pd = new Float32Array(units.length * LAMP_FLOATS);
  const gPapi = units.length ? lamps.add("airport-papi", pd) : null;
  const R = A.colours.red, DEG = 180 / Math.PI;
  // For checks (gate-hooks.js inspect "lights"): what each PAPI unit showed the eye in the last update, and the steps.
  const ends = A.papi.flatMap((p) => p.units.map(() => p.end));
  const seen = units.map(() => ({ whiteness: 0, cd: 0 }));
  let night = 0;
  return {
    beacons: beaconPos, papiUnits: units,
    inspect: () => ({ units: units.map((u, i) => ({ end: ends[i], index: u.index, pos: u.pos, ...seen[i] })), lights: fixed.length,
      steps: { circuit: lamps.step, night, papi: night > 0.5 ? 0.05 : 1 } }),
    update(st) {
      const s = lamps.step;
      if (s !== step) { step = s; for (let i = 0; i < fixed.length; i++) live[i * 16 + 7] = base[i * 16 + 7] * s; gFixed.update(live); }
      if (!gPapi) return;
      const eye = st.eye;
      units.forEach((u, i) => {
        const d = [eye[0] - u.pos[0], eye[1] - u.pos[1], eye[2] - u.pos[2]];
        const f = d[0] * u.out[0] + d[2] * u.out[2], side = d[0] * u.out[2] - d[2] * u.out[0];
        const az = Math.atan2(Math.abs(side), f) * DEG, el = Math.atan2(d[1], Math.hypot(f, side)) * DEG;
        const w = papiWhiteness(u.aim, el, az), red = papiIntensity(az, el - u.aim);
        const cr = red * (1 - w), cw = red * PAPI_WHITE_OVER_RED * w, cd = cr + cw;
        const c = cd > 0 ? [0, 1, 2].map((j) => (R[j] * cr + W[j] * cw) / cd) : R;
        night = shared.env.night; seen[i] = { whiteness: w, cd: cd * (night > 0.5 ? 0.05 : 1) };
        // By day the photocell holds full intensity; by night about 5 % (photometry.js PAPI_NIGHT).
        pd.set([u.pos[0], u.pos[1], u.pos[2], 0, c[0], c[1], c[2], cd * (shared.env.night > 0.5 ? 0.05 : 1), 0, 0, 0, -1, KIND.sprite, 0, 0, 0], i * 16);
      });
      gPapi.update(pd);
    },
  };
}
