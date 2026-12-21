// Named weather (`wx=<id>` in a flight URL, web/scene.js): SYNTHETIC days, not observations. Each is a surface report
// and a sounding written from a few numbers (a lapse rate per layer, a dew-point spread, a wind at a few heights),
// placed at a flyable field. They are records like any other (web/wx/blob.js) and go through the same mapping
// (web/wx/map.js), so a preset flies exactly as a fetched day with the same numbers would.
//
// The numbers are textbook shapes chosen by judgement, not a case study: a fair-weather high, a dry convective
// summer afternoon (an LCL near 2 km over a superadiabatic surface layer), a capped marine stratus deck, the gusty
// cold air behind a front, a winter radiation inversion holding haze, and a dry-microburst afternoon (an inverted-V
// sounding: deep dry-adiabatic layer under a high base) with one outflow north of the field.

import { completeWx, quantiseWx } from "./blob.js";
import { LCL_PER_K } from "./map.js";
import { levelsFrom } from "./reduce.js";

const FT = 0.3048;

/** The flyable fields (web/world/*\/world.json airports: position and elevation as baked from FAA data). */
export const FIELDS = {
  hpn: { station: "KHPN", lat: 41.067, lon: -73.7076, elevation: 134 },   // 439.0 ft
  kjac: { station: "KJAC", lat: 43.607337, lon: -110.737749, elevation: 1966 },
  kbab: { station: "KBAB", lat: 39.1361, lon: -121.4366, elevation: 34 }, // 112.9 ft
  bkl: { station: "KBKL", lat: 41.5179, lon: -81.6826, elevation: 178 },  // 583.5 ft
};

// Every 50 m to 6.5 km above the field, and each layer edge: thinned to twelve levels the way a real sounding is
// (web/wx/reduce.js thinSounding), so an inversion keeps its corners.
const dense = (edges) => [...new Set([...Array.from({ length: 130 }, (_, k) => 50 * (k + 1)), ...edges.filter((z) => z > 0 && z <= 6500)])].sort((a, b) => a - b);

/**
 * A sounding from layers: `temp` is [[top m AGL, lapse K/km], ...] from the surface (a negative lapse warms upward;
 * `jump` [[at m AGL, K]] adds steps, an inversion's top); `spread` is [[m AGL, Td depression K], ...] interpolated
 * linearly; `wind` is [[m AGL, from deg, kt], ...] interpolated linearly by components.
 */
export function synthSounding({ t, temp, jump = [], spread, wind }, elevation) {
  const interp = (table, z) => {
    if (z <= table[0][0]) return table[0].slice(1);
    for (let k = 0; k + 1 < table.length; k++) {
      const [a, b] = [table[k], table[k + 1]];
      if (z <= b[0]) { const f = (z - a[0]) / (b[0] - a[0]); return a.slice(1).map((x, i) => x + (b[i + 1] - x) * f); }
    }
    return table[table.length - 1].slice(1);
  };
  const tempAt = (z) => {
    let T = t, base = 0;
    for (const [top, lapse] of temp) { const dz = Math.min(z, top) - base; if (dz <= 0) break; T -= lapse * dz / 1000; base = top; }
    if (z > base) T -= temp[temp.length - 1][1] * (z - base) / 1000;
    for (const [at, dT] of jump) if (z >= at) T += dT;
    return T;
  };
  const windAt = (z) => {
    const uv = wind.map(([h, d, kt]) => { const a = (d + 180) * Math.PI / 180; return [h, Math.sin(a) * kt, Math.cos(a) * kt]; });
    const [u, v] = interp(uv, z);
    const kt = Math.hypot(u, v);
    return { dir: kt < 1e-6 ? wind[0][1] : ((Math.atan2(-u, -v) * 180 / Math.PI) + 360) % 360, kt };
  };
  const edges = [...temp.map((x) => x[0]), ...jump.map((x) => x[0]), ...spread.map((x) => x[0]), ...wind.map((x) => x[0])];
  return dense(edges).map((z) => {
    const T = tempAt(z), w = windAt(z);
    return { h: elevation + z, t: Number(T.toFixed(1)), td: Number((T - interp(spread, z)[0]).toFixed(1)), dir: Math.round(w.dir) % 360, kt: Math.round(w.kt) };
  });
}

/** Cloud base in hundreds of feet above the field at the LCL (125 m/K, Lawrence 2005 eq. 22). */
const lclLayer = (t, td, cover, type = null) => ({ cover, base: Math.round(LCL_PER_K * (t - td) / FT / 100) * 100, type });

export const PRESETS = [
  {
    id: "cavu", label: "CAVU: clear, cool and smooth under a high",
    time: "2026-10-10T16:00:00Z",
    make: () => ({
      qnh: 1024.0, t: 12, td: -2, wind: { dir: 320, kt: 8, gust: 0 }, visibility: 65535, clouds: [],
      sounding: { t: 12, temp: [[1000, 6.5], [3000, 6.0], [7000, 6.5]], spread: [[0, 14], [3000, 20], [7000, 25]], wind: [[0, 320, 8], [1000, 320, 15], [3000, 310, 25], [6500, 300, 40]] },
      land: "grass", turbulence: "light", thermals: "off", seed: 101,
    }),
  },
  {
    id: "summer-thermals", label: "Summer thermals: hot afternoon, cumulus near 6,500 ft",
    time: "2026-07-15T18:00:00Z",
    make: () => ({
      qnh: 1014.0, t: 31, td: 15, wind: { dir: 230, kt: 8, gust: 14 }, visibility: 16093, clouds: [lclLayer(31, 15, "SCT")],
      sounding: { t: 31, temp: [[150, 12], [1900, 9.6], [7000, 6.5]], spread: [[0, 16], [1900, 2.5], [2500, 10], [6500, 25]], wind: [[0, 230, 8], [1000, 240, 12], [3000, 250, 18], [6500, 260, 30]] },
      land: "crop", turbulence: "auto", thermals: null, seed: 202,
    }),
  },
  {
    id: "marine-layer", label: "Marine layer: overcast at 800 ft under an inversion, mist",
    time: "2026-06-10T13:00:00Z",
    make: () => ({
      qnh: 1016.0, t: 15, td: 14, wind: { dir: 240, kt: 10, gust: 0 }, visibility: 8047, wx: { mist: true }, clouds: [{ cover: "OVC", base: 800 }],
      sounding: { t: 15, temp: [[450, 6], [650, -40], [7000, 6.5]], spread: [[0, 1], [240, 0.2], [450, 0.2], [650, 18], [6500, 25]], wind: [[0, 240, 10], [450, 250, 14], [650, 290, 10], [6500, 280, 35]] },
      land: "grass", turbulence: "light", thermals: "off", seed: 303,
    }),
  },
  {
    id: "cold-front-gusty", label: "Behind a cold front: 300 at 22 gusting 34, showers",
    time: "2026-11-05T19:00:00Z",
    make: () => ({
      qnh: 1009.0, t: 9, td: 1, wind: { dir: 300, kt: 22, gust: 34 }, visibility: 16093, wx: { precip: "rain", intensity: "light", showers: true },
      clouds: [lclLayer(9, 1, "BKN"), { cover: "BKN", base: 9000 }],
      sounding: { t: 9, temp: [[2000, 8.0], [7000, 6.5]], spread: [[0, 8], [1000, 2], [2500, 3], [4000, 12], [6500, 20]], wind: [[0, 300, 22], [600, 305, 32], [1500, 310, 38], [3000, 315, 45], [6500, 300, 60]] },
      land: "grass", turbulence: "moderate", thermals: null, seed: 404,
    }),
  },
  {
    id: "inversion-haze", label: "Inversion haze: calm winter morning, 3 miles in haze",
    time: "2027-01-12T14:00:00Z",
    make: () => ({
      qnh: 1032.0, t: 3, td: 0, wind: { dir: 0, kt: 0, gust: 0 }, visibility: 4828, wx: { haze: true }, clouds: [],
      sounding: { t: 3, temp: [[300, -26], [600, 0], [7000, 6.5]], spread: [[0, 3], [300, 6], [600, 15], [6500, 25]], wind: [[0, 0, 0], [300, 250, 5], [1000, 270, 15], [6500, 280, 40]] },
      land: "grass", turbulence: "light", thermals: "off", seed: 505,
    }),
  },
  {
    id: "microburst", label: "Dry microburst: high-based storms, one outflow 3 km north",
    time: "2026-07-20T21:00:00Z",
    make: () => ({
      qnh: 1010.0, t: 33, td: 8, wind: { dir: 200, kt: 8, gust: 0 }, visibility: 16093, wx: { vcts: true },
      clouds: [lclLayer(33, 8, "SCT", "CB"), { cover: "BKN", base: 20000 }],
      sounding: { t: 33, temp: [[3100, 9.5], [7000, 7.0]], spread: [[0, 25], [3100, 1.5], [4500, 4], [6500, 10]], wind: [[0, 200, 8], [1500, 220, 12], [3000, 240, 20], [6500, 250, 35]] },
      // Peak outflow 22 m/s at 35 m above the ground, 1,100 m from the centre; Oseguera and Bowles (NASA TM-100632)
      // plot a peak of about 37 kt (19 m/s) near 110 ft for their example; these are of that order, by judgement.
      microbursts: [{ north: 3000, east: 0, peak: 22, radius: 1100, height: 35, start: 120 }],
      land: "grass", turbulence: "auto", thermals: null, seed: 606,
    }),
  },
];

export const PRESET_IDS = PRESETS.map((p) => p.id);

/** The record of a preset at a field (FIELDS key), quantised as a link stores it. `time` (UTC s) overrides the preset's. */
export function presetWeather(id, place = "hpn", time = null) {
  const p = PRESETS.find((x) => x.id === id);
  if (!p) throw new Error(`Unknown weather preset “${id}”. Presets: ${PRESET_IDS.join(", ")}.`);
  const field = FIELDS[place] ?? FIELDS.hpn;
  const d = p.make();
  return quantiseWx(completeWx({
    station: "ZZZZ", time: time ?? Date.parse(p.time) / 1000, lat: field.lat, lon: field.lon, elevation: field.elevation,
    qnh: d.qnh, t: d.t, td: d.td, wind: d.wind, visibility: d.visibility, wx: d.wx ?? {}, clouds: d.clouds,
    levels: levelsFrom(synthSounding(d.sounding, field.elevation), field.elevation, { max: 12, top: field.elevation + 6500, tolerance: 0.1 }).levels, land: d.land, turbulence: d.turbulence, seed: d.seed,
    sources: { obs: "synthetic", profile: "synthetic" }, thermals: d.thermals, microbursts: d.microbursts ?? [],
  }));
}
