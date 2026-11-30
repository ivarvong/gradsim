// Street and building lights at night: where they stand (illustrative placement on real streets) and how they shine
// (a luminaire's candela distribution). Pure; layers/night.js draws them.
//
// Sources:
//   [RP8]   ANSI/IES RP-8-21, Recommended Practice: Lighting Roadway and Parking Facilities: local residential streets
//           average 3 to 4 lux on the road (medium pedestrian conflict), luminaires typically 8 to 10 m high.
//   [IESNA] IES Lighting Handbook, 10th ed. (2011), ch. 26: luminaire classification by distribution (Type II, III) and
//           cutoff (full cutoff: no light at or above 90 degrees from nadir; semi-cutoff: up to 5 % of the lamp's lumens
//           above 90 degrees).
//   [NYS]   NYSERDA / NY Power Authority LED street light conversion programme (2015-2025): most Westchester municipalities
//           replaced high-pressure sodium cobra heads with 3000 K LED; some sodium remains.
//   [TIGER] Census TIGER/Line 2025 S1400 local streets (bake/night.py): where the streets are. No public inventory of
//           luminaires exists, so which streets are lit and where along them is CHOSEN and labelled illustrative.

import { NLCD, hash2, alongLine, isParkway } from "../surroundings.js";

const lum = (c) => c.map((x) => x / (0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]));
/**
 * Lamp colours, linear sRGB at unit luminance, CHOSEN from the sources' correlated colour temperatures: high-pressure
 * sodium (about 2,100 K, its yellow-orange line spectrum), LED 3000 K and 4000 K, and incandescent-like porch and window light (2,700 K).
 */
export const LAMPS = { sodium: lum([1.0, 0.50, 0.12]), led3000: lum([1.0, 0.70, 0.42]), led4000: lum([1.0, 0.83, 0.66]), warm: lum([1.0, 0.64, 0.33]) };

/**
 * Luminaire kinds. `peak` the candela maximum of the distribution, `height` the mounting height (m), `up` the share of
 * the peak seen just above the horizontal (0 for full cutoff, CHOSEN 0.05 for a semi-cutoff drop lens [IESNA]),
 * `pool` whether it lights the ground below visibly. Residential: a 4,500 lm LED cobra head, peak CHOSEN 1,500 cd at 70
 * degrees from nadir, which gives 3 to 4 lux on average along the street between poles 70 m apart [RP8]
 * (test/light.test.mjs). Arterial: about 15,000 lm, peak 5,000 cd, 12 m. Building, porch and yard lights: 12 cd in
 * every direction below 100 degrees (CHOSEN: a 450 lm lamp behind frosted glass is about 35 cd, and about a third of
 * them are on late in the evening).
 */
export const LUMINAIRES = {
  street: { peak: 1500, height: 9, up: 0, pool: true },
  streetDrop: { peak: 1500, height: 9, up: 0.05, pool: true },
  arterial: { peak: 5000, height: 12, up: 0, pool: true },
  porch: { peak: 12, height: 3, up: 1, pool: false },
};
export const LUMINAIRE_ORDER = ["street", "streetDrop", "arterial", "porch"];

/**
 * Relative intensity at angle gamma (degrees from nadir) of a cobra-head (Type II, medium) distribution, CHOSEN shape:
 * 0.45 of the peak straight down rising to the peak at 70 degrees (the batwing that spreads light along the street),
 * falling to zero at 90 degrees for full cutoff; a semi-cutoff drop lens keeps `up` from 90 to 100 degrees, gone by 130
 * (the housing). Porch lights: flat to 100 degrees, gone by 120.
 */
export function relativeIntensity(gamma, kind) {
  const k = LUMINAIRES[kind];
  if (kind === "porch") return gamma < 100 ? 1 : Math.max(0, 1 - (gamma - 100) / 20);
  const s = Math.sin(Math.min(gamma, 70) / 70 * Math.PI / 2);
  const below = (0.45 + 0.55 * s * s * s * s) * (gamma <= 70 ? 1 : Math.max(0, (90 - gamma) / 20));
  const above = gamma < 90 ? 0 : gamma < 100 ? k.up : Math.max(0, k.up * (130 - gamma) / 30);
  return Math.max(below, above);
}
/** GLSL twin of relativeIntensity for kind index k (LUMINAIRE_ORDER) and its `up` share. */
export const LUMINAIRE_GLSL = `
float relativeIntensity(float gamma, float kind, float up) {
  if (kind > 2.5) return gamma < 100.0 ? 1.0 : max(0.0, 1.0 - (gamma - 100.0) / 20.0);
  float s = sin(min(gamma, 70.0) / 70.0 * 1.5707963);
  float below = (0.45 + 0.55 * s * s * s * s) * (gamma <= 70.0 ? 1.0 : max(0.0, (90.0 - gamma) / 20.0));
  float above = gamma < 90.0 ? 0.0 : gamma < 100.0 ? up : max(0.0, up * (130.0 - gamma) / 30.0);
  return max(below, above);
}`;

/** Illuminance (lux) on level ground at horizontal distance r (m) from the foot of luminaire `kind`: I cos^3(gamma) / h^2. */
export function groundIlluminance(r, kind) {
  const k = LUMINAIRES[kind], g = Math.atan2(r, k.height), c = Math.cos(g);
  return k.peak * relativeIntensity(g * 180 / Math.PI, kind) * c * c * c / (k.height * k.height);
}

/**
 * Spacing along a lit local street, CHOSEN: 70 m (a light on every second utility pole, poles 30-40 m apart); arterials
 * 50 m [RP8 typical]. Whether a street is lit at a point: a probability rising with the impervious share of the NLCD
 * class there, from `none` to 1 at `full` (CHOSEN: streets 0.05 to 0.3, so built-up streets are lit and streets through
 * woods and estates mostly are not, as in northern Westchester; arterials 0.12 to 0.4 and highways 0.12 to 0.7, so the
 * roads along the reservoirs and the highways between towns, classed developed open space (0.10), stay dark).
 */
export const SPACING = { street: 70, arterial: 50 };
export const litShare = (impervious, none, full) => Math.min(1, Math.max(0, (impervious - none) / (full - none)));

/**
 * Luminaires along the local streets (parsed simvec, bake/night.py) and the primary and secondary roads (render's
 * roadLines), in grid coordinates (i rows north, j columns east) like surroundings.js nightLights. `cover` the NLCD grid.
 * Returns [{ i, j, kind, lamp }]: every value deterministic.
 */
export function streetLuminaires(streets, roads, cover, step, metresPerRow, metresPerCol) {
  const out = [];
  const imperviousAt = (i, j) => {
    if (!cover) return 0.3;
    const r = Math.min(cover.rows - 1, Math.max(0, Math.round(i))), c = Math.min(cover.cols - 1, Math.max(0, Math.round(j)));
    const cls = NLCD.find((n) => n.code === cover.values[r * cover.cols + c]);
    return cls?.impervious ?? 0;
  };
  const place = (pointsIJ, spacing, seed, kindFor) => {
    const metres = pointsIJ.map(([i, j]) => [j * metresPerCol, i * metresPerRow]);
    const offset = spacing * hash2(seed, 17);
    for (const [x, y, along] of alongLine(metres, spacing, offset)) {
      const i = y / metresPerRow, j = x / metresPerCol, h = hash2(Math.round(x), Math.round(y));
      const kind = kindFor(i, j, h);
      if (!kind) continue;
      // Lamps [NYS]: 60 % LED 3000 K, 15 % LED 4000 K, 25 % sodium (CHOSEN shares); the sodium ones are the old drop lenses.
      const u = hash2(Math.round(y), Math.round(x) + 5);
      const lamp = kind === "arterial" ? (u < 0.7 ? "led4000" : "sodium") : u < 0.6 ? "led3000" : u < 0.75 ? "led4000" : "sodium";
      out.push({ i, j, kind: kind === "street" && lamp === "sodium" ? "streetDrop" : kind, lamp, along });
    }
  };
  if (streets) {
    streets.features.forEach((f, n) => {
      for (const [start, count] of f.parts) {
        const pts = [];
        for (let k = start; k < start + count; k++) pts.push(streets.grid(k, step));
        place(pts, SPACING.street, n, (i, j, h) => (h < litShare(imperviousAt(i, j), 0.05, 0.3) ? "street" : null));
      }
    });
  }
  for (const [n, line] of (roads ?? []).entries()) {
    if (line.mtfcc !== "S1200" && !(line.mtfcc === "S1100" && !isParkway(line.name))) continue;
    // Arterials (S1200): lit where built up, as streets. The non-parkway highways (I-684, I-287, I-95) are lit mostly at
    // interchanges and through towns: half the probability (CHOSEN).
    const full = line.mtfcc === "S1200" ? 0.4 : 0.7;
    place(line.points, SPACING.arterial, 100000 + n, (i, j, h) => (h < litShare(imperviousAt(i, j), 0.12, full) ? "arterial" : null));
  }
  return out;
}
