// Placement: which plant stands where. Measured trees (lidar) keep their measured position, height and crown; this
// module decides what cannot be measured from the air here: the species (from the site: land cover, topographic
// position, the lidar's evergreen flag, and stand-scale noise so species come in stands as they do), the growth
// form (forest-grown or open-grown from the measured crown width to height), and each tree's individual calendar.
//
// An instance is 12 floats (shaders.js `Inst`): x, y, z, height | crown radius, heading, random, form | vigour,
// tendency to red, lateness (days), openness.
import { SPECIES, SPECIES_INDEX, BIOMES } from "./species.js";

export const INST_FLOATS = 12;
const hash = (a, b = 0) => { let h = Math.imul(a | 0, 374761393) ^ Math.imul(b | 0, 668265263); h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; };
/** Value noise in [0, 1] over the plane, period-free; `s` selects an independent field. */
export function noise2(x, z, s = 0) {
  const xi = Math.floor(x), zi = Math.floor(z), fx = x - xi, fz = z - zi, u = fx * fx * (3 - 2 * fx), v = fz * fz * (3 - 2 * fz);
  const a = hash(xi + s * 7919, zi), b = hash(xi + 1 + s * 7919, zi), c = hash(xi + s * 7919, zi + 1), d = hash(xi + 1 + s * 7919, zi + 1);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}

/** The site model shared by every placement source: class of a point and the species drawn for it. */
export function makeSite({ world, biome, groundAt }) {
  const B = BIOMES[biome], LC = world.landcover, T = world.terrain;
  const lcAt = (x, z) => {
    if (!LC || !T) return 41;
    const j = Math.round((x - T.x0) / T.dx), i = Math.round((z - T.z0) / T.dz);
    return i < 0 || j < 0 || i >= LC.rows || j >= LC.cols ? 41 : LC.classes[i * LC.cols + j];
  };
  // Topographic position: height above the mean of a 240 m ring (negative in coves and along streams). Cached on 60 m cells.
  const tpiCache = new Map();
  const tpiAt = (x, z) => {
    const cx = Math.round(x / 60), cz = Math.round(z / 60), key = cx * 65536 + cz;
    let v = tpiCache.get(key);
    if (v === undefined) {
      const px = cx * 60, pz = cz * 60; let m = 0;
      for (let k = 0; k < 8; k++) m += groundAt(px + Math.cos(k * Math.PI / 4) * 240, pz + Math.sin(k * Math.PI / 4) * 240);
      v = groundAt(px, pz) - m / 8; tpiCache.set(key, v);
    }
    return v;
  };
  const mixes = Object.fromEntries(Object.entries(B.canopy).map(([k, mix]) => [k, Object.entries(mix).map(([id, w]) => [SPECIES_INDEX[id], w])]));
  return {
    lcAt, tpiAt,
    /** Site class of a point: conifer stands come from the caller's evergreen evidence. */
    classOf(x, z) {
      const lc = lcAt(x, z), tpi = tpiAt(x, z);
      if (lc === 90 || lc === 95) return "wet";
      if ((lc >= 21 && lc <= 24) || lc === 81 || lc === 82 || lc === 71) return "yard";
      return tpi < -5 ? "cove" : "upland";
    },
    /** A species for a canopy tree at (x, z): the class's mix, each species' share swelling and shrinking in stands. */
    speciesAt(x, z, klass, r) {
      const mix = mixes[klass] ?? mixes.upland; let total = 0; const w = [];
      for (const [s, base] of mix) { const n = noise2(x / 330, z / 330, s + 1) * 0.6 + noise2(x / 90, z / 90, s + 31) * 0.4; const v = base * Math.exp((n - 0.5) * 5.0); w.push(v); total += v; }
      let t = r * total;
      for (let k = 0; k < mix.length; k++) { t -= w[k]; if (t <= 0) return mix[k][0]; }
      return mix[mix.length - 1][0];
    },
    understory: B.understory.map((id) => SPECIES_INDEX[id]),
  };
}

/** The form index for a species and a crown: open-grown when the crown is wide for its height. */
export function formOf(forms, species, H, R, r) {
  let best = -1, alt = -1;
  const wantOpen = R / Math.max(H, 1) > 0.36;
  forms.forEach((f, k) => { if (f.species !== species) return; if ((f.open > 0.5) === wantOpen) best = k; else alt = k; });
  return best >= 0 ? best : alt;
}

/** Fill `out` with one instance per lidar tree. Returns { count }. */
export function placeLidarTrees(T, forms, { world, biome, groundAt, out }) {
  if (!T?.count) return { count: 0 };
  const site = makeSite({ world, biome, groundAt }), I = T.instances, C = T.colour, n = T.count;
  const shrub = site.understory[site.understory.length - 1], small = site.understory[0];
  const census = {};
  for (let k = 0; k < n; k++) {
    const x = I[8 * k], y = I[8 * k + 1], z = I[8 * k + 2], H = I[8 * k + 3], R = I[8 * k + 4], ever = I[8 * k + 5] > 0.5, rnd = I[8 * k + 6];
    const r1 = hash(k, 11), r2 = hash(k, 23), r3 = hash(k, 37), r4 = hash(k, 51);
    const klass = ever ? "conifer" : site.classOf(x, z);
    let species = site.speciesAt(x, z, klass, r1);
    if (!ever && H < 4.2) species = shrub; else if (!ever && H < 8.5 && r2 < 0.55) species = small;
    let form = formOf(forms, species, H, R, r3);
    if (form < 0) form = 0;
    // Vigour from the summer photograph: a darker crown carries more chlorophyll (and conifers are darkest).
    const lum = (0.2126 * C[3 * k] + 0.7152 * C[3 * k + 1] + 0.0722 * C[3 * k + 2]) / 255;
    const vigour = Math.min(1.3, Math.max(0.75, 1.25 - (lum - 0.2) * 1.6));
    // Lateness: stands on warm slopes and wet ground run days apart; each tree has its own genetics.
    const late = (noise2(x / 420, z / 420, 77) - 0.5) * 14 + (r4 - 0.5) * 12 + (klass === "wet" ? -5 : 0);
    const o = k * INST_FLOATS;
    out[o] = x; out[o + 1] = y - 0.15; out[o + 2] = z; out[o + 3] = H;
    out[o + 4] = R; out[o + 5] = rnd * 6.2831853; out[o + 6] = rnd; out[o + 7] = form;
    out[o + 8] = vigour; out[o + 9] = Math.pow(r2, 0.8); out[o + 10] = late; out[o + 11] = Math.min(1, R / Math.max(H, 1) / 0.5);
    census[SPECIES[species].id] = (census[SPECIES[species].id] ?? 0) + 1;
  }
  return { count: n, census };
}
