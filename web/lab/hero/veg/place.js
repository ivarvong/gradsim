// Placement: which plant stands where. Measured trees (lidar) keep their measured position, height and crown; this
// module decides what cannot be measured from the air here: the species (from the site: land cover, topographic
// position, the lidar's evergreen flag, and stand-scale noise so species come in stands as they do), the growth
// form (forest-grown or open-grown from the measured crown width to height), and each tree's individual calendar.
//
// An instance is 12 floats (shaders.js `Inst`): x, y, z, height | crown radius, heading, random, form | vigour,
// tendency to red, lateness (days), openness.
import { SPECIES, SPECIES_INDEX, BIOMES } from "./species.js";
import { NEVER, breathe } from "../../../gfx/turns.js";
import { regionBounds, regionEdgeW } from "./edge.js";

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
      if (tpiCache.size > 30000) tpiCache.clear();      // (a flight across the country asks for millions)
      const px = cx * 60, pz = cz * 60; let m = 0;
      for (let k = 0; k < 8; k++) m += groundAt(px + Math.cos(k * Math.PI / 4) * 240, pz + Math.sin(k * Math.PI / 4) * 240);
      v = groundAt(px, pz) - m / 8; tpiCache.set(key, v);
    }
    return v;
  };
  // A city's streets and squares: its commonest trees (London plane, honey locust, pin oak, Callery pear: New York City Parks' street tree census of 2015)
  // are not among the forms here; what stands for them keeps its leaves as late as they do, which the woods' maples and birches do not.
  const canopy = world.city ? { ...B.canopy, yard: { "red-oak": 0.42, "white-oak": 0.26, "beech": 0.12, "tulip": 0.10, "sugar-maple": 0.06, "dogwood": 0.04 } } : B.canopy;
  const mixes = Object.fromEntries(Object.entries(canopy).map(([k, mix]) => [k, Object.entries(mix).map(([id, w]) => [SPECIES_INDEX[id], w])]));
  /** Metres for the noise that stands of one kind come from: a made grid's are counted from the equator and Greenwich, and stay where they are when the grid or W's origin moves. */
  const G = (x, z) => { const C = world.canopy; return C?.i0 === undefined ? [x, z] : [((x - C.x0) / C.dx + C.j0) * 24, ((z - C.z0) / C.dz + C.i0) * 30.9]; };
  return {
    lcAt, tpiAt, G,
    /** Site class of a point: conifer stands come from the caller's evergreen evidence. */
    classOf(x, z) {
      const lc = lcAt(x, z), tpi = tpiAt(x, z);
      if (lc === 90 || lc === 95) return "wet";
      if ((lc >= 21 && lc <= 24) || lc === 81 || lc === 82 || lc === 71) return "yard";
      return tpi < -5 ? "cove" : "upland";
    },
    /** A species for a canopy tree at (x, z): the class's mix, each species' share swelling and shrinking in stands. */
    speciesAt(x, z, klass, r) {
      const mix = mixes[klass] ?? mixes.upland; let total = 0; const w = [], [gx, gz] = G(x, z);
      for (const [s, base] of mix) { const n = noise2(gx / 330, gz / 330, s + 1) * 0.6 + noise2(gx / 90, gz / 90, s + 31) * 0.4; const v = base * Math.exp((n - 0.5) * 9.0); w.push(v); total += v; }   // 9: one or two species dominate a stand (5 was salt and pepper at chase distance)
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

/**
 * A lidar "tree" that is not one (measured on the 2018/2016 point clouds, objects product): heights saturated at the
 * product's 8-bit maximum (63.75 m: 116 of them, birds, pylons and noise, many over open water) and needle-thin giants
 * (over 30 m with a crown radius under 3 m: light masts, antennas and towers about the airport, e.g. 58 m / 1.7 m at
 * W (182, -375); over 50 m under 5 m). The tallest real trees here are tulip-tree groves of 45-48 m with 8-11 m crowns.
 */
export const bogusTree = (H, R) => H >= 63.5 || (H > 30 && R < 3) || (H > 50 && R < 5);

/** Fill `out` with one instance per lidar tree (defects and trees standing in water get height 0: skipped). Returns { count }. */
export async function placeLidarTrees(T, forms, { world, biome, groundAt, out, turn = NEVER }) {
  if (!T?.count) return { count: 0 };
  const site = makeSite({ world, biome, groundAt }), I = T.instances, C = T.colour, n = T.count;
  const shrub = site.understory[site.understory.length - 1], small = site.understory[0];
  const census = {}, W = world.water;
  const waterAt = (x, z) => { if (!W?.mask) return 0; const j = Math.round((x - W.x0) / W.dx), i = Math.round((z - W.z0) / W.dz); return i < 0 || j < 0 || i >= W.size || j >= W.size ? 0 : W.mask[i * W.size + j]; };
  let dropped = 0;
  const CG = world.canopy;
  const openCell = (x, z) => { if (!CG) return false; const j = Math.round((x - CG.x0) / CG.dx), i = Math.round((z - CG.z0) / CG.dz); if (i < 0 || j < 0 || i >= CG.rows || j >= CG.cols) return false; const q = i * CG.cols + j; return CG.height[q] < 2 && CG.cover[q] < 0.1 && waterAt(x, z) <= 100; };
  const edgeAt = (x, z) => openCell(x + 16, z) || openCell(x - 16, z) || openCell(x, z + 16) || openCell(x, z - 16);
  for (let k = 0; k < n; k++) {
    if (!(k & 255)) { const pause = turn(); if (pause) await pause; }
    const x = I[8 * k], y = I[8 * k + 1], z = I[8 * k + 2], H = I[8 * k + 3], R = I[8 * k + 4], ever = I[8 * k + 5] > 0.5, rnd = I[8 * k + 6];
    // In the water: the mask is feathered at the shore (0..255); a crown standing well inside it is a lidar artefact.
    if (bogusTree(H, R) || waterAt(x, z) > 200) { out[k * INST_FLOATS + 3] = 0; dropped++; continue; }
    const r1 = hash(k, 11), r2 = hash(k, 23), r3 = hash(k, 37), r4 = hash(k, 51);
    const klass = ever ? "conifer" : site.classOf(x, z);
    let species = site.speciesAt(x, z, klass, r1);
    if (!ever && H < 4.2) species = shrub; else if (!ever && H < 8.5 && r2 < 0.55) species = small;
    // A tree on a forest edge (an open, dry 15 m cell beside it) grows its crown down toward the light: the open-grown
    // form, so an edge reads as a wall of foliage to the ground rather than a row of clean trunks.
    const edge = edgeAt(x, z);
    let form = formOf(forms, species, H, edge ? H : R, r3);
    if (form < 0) form = 0;
    // Vigour from the summer photograph: a darker crown carries more chlorophyll (and conifers are darkest).
    const lum = (0.2126 * C[3 * k] + 0.7152 * C[3 * k + 1] + 0.0722 * C[3 * k + 2]) / 255;
    const vigour = Math.min(1.3, Math.max(0.75, 1.25 - (lum - 0.2) * 1.6));
    // Lateness: stands on warm slopes and wet ground run days apart; each tree has its own genetics.
    const late = (noise2(x / 420, z / 420, 77) - 0.5) * 14 + (noise2(x / 60, z / 60, 78) - 0.5) * 8 + (r4 - 0.5) * 7 + (klass === "wet" ? -5 : 0);   // neighbours turn together
    const o = k * INST_FLOATS;
    out[o] = x; out[o + 1] = y - 0.15; out[o + 2] = z; out[o + 3] = H;
    out[o + 4] = R; out[o + 5] = rnd * 6.2831853; out[o + 6] = rnd; out[o + 7] = form;
    out[o + 8] = vigour; out[o + 9] = Math.pow(r2, 1.7); out[o + 10] = late; out[o + 11] = Math.min(1, R / Math.max(H, 1) / 0.5);
    census[SPECIES[species].id] = (census[SPECIES[species].id] ?? 0) + 1;
  }
  return { count: n, census, dropped };
}

/** The woods as the far sheet's texture (canopy.js): height / 63 m, cover, evergreens. */
export async function canopyBytes(C, turn = NEVER) {
  const can = new Uint8Array(C.cols * C.rows * 4), ev = C.calibration?.evergreen_by_share_level ?? [0.42, 0.15, 0.06, 0.02];
  for (let k = 0; k < C.cols * C.rows; k++) { if (!(k & 16383)) await breathe(turn); can[4 * k] = Math.min(255, Math.round(C.height[k] / 63 * 255)); can[4 * k + 1] = Math.round(C.cover[k] * 255); can[4 * k + 2] = Math.round(Math.min(1, ev[C.groundShare[k]] / 0.45) * 255); can[4 * k + 3] = 255; }
  return can;
}

/** Crown radius (m) of a canopy tree of height h where it is not measured (CHOSEN allometry: 20 m -> 5 m). */
export const crownRadiusOf = (h) => 1.2 + 0.19 * h;
export const TILE_CELLS = 16, TILE_CAP = 1024;
/** A made grid's cell by the globe's own number for it (data/made.js): the same trees stand there wherever the grid begins. */
const cellId = (C, i, j) => Math.imul(C.i0 + i, 1296001) + C.j0 + j | 0;
/** Cells along a tile's side: a made grid's are an arc second, twice as wide as the lidar's, and a tile of them would hold more trees than TILE_CAP. */
const tileCells = (C) => (C.i0 === undefined ? TILE_CELLS : TILE_CELLS / 2);

/**
 * Trees where no tree was measured one by one: derived from the lidar canopy grid (15 m cells: top height, crown
 * cover, evergreen evidence) and, when present, the NAIP vegetation map (5 m: which part of the cell is crown).
 * Deterministic per cell, so a tile regenerates identically. `tile(ti, tj, out, offset)` writes up to TILE_CAP
 * instances for the tile of TILE_CELLS x TILE_CELLS canopy cells and returns how many.
 */
export function makeTileSource(forms, { world, biome, groundAt, skipBox: box = null, vegmap: map = null }) {
  const C = world.canopy, W = world.water, site = makeSite({ world, biome, groundAt });
  // The photograph's crowns and the measured trees' box are the baked region's; a made one has neither. Looked up as a tile is planted.
  let vegmap = map, skipBox = box;
  if (!C) return null;
  const TC = () => tileCells(C);
  const shrub = site.understory[site.understory.length - 1], small = site.understory[0];
  const waterAt = (x, z) => {
    if (!W?.mask) return 0;
    const j = Math.round((x - W.x0) / W.dx), i = Math.round((z - W.z0) / W.dz);
    return i < 0 || j < 0 || i >= W.size || j >= W.size ? 0 : W.mask[i * W.size + j];
  };
  const likely = (x, z) => {
    if (!vegmap) return 0.5;
    const j = Math.round((x - vegmap.x0) / vegmap.dx), i = Math.round((z - vegmap.z0) / vegmap.dz);
    return i < 0 || j < 0 || i >= vegmap.rows || j >= vegmap.cols ? 0.5 : vegmap.data[(i * vegmap.cols + j) * vegmap.channels + vegmap.crown] / 255;
  };
  return {
    get cells() { return TC(); }, get size() { return TC() * Math.abs(C.dx); }, get cols() { return Math.ceil(C.cols / TC()); }, get rows() { return Math.ceil(C.rows / TC()); },
    /** Tile indices [row, column] of a W point. */
    tileOf: (x, z) => [Math.floor(((z - C.z0) / C.dz + 0.5) / TC()), Math.floor(((x - C.x0) / C.dx + 0.5) / TC())],
    centre: (ti, tj) => [C.x0 + ((tj + 0.5) * TC() - 0.5) * C.dx, C.z0 + ((ti + 0.5) * TC() - 0.5) * C.dz],
    tile(ti, tj, out, offset) {
      vegmap = world.made ? null : map; skipBox = world.made ? null : box;
      const roads = world.made?.roads, paved = (x, z) => { if (!roads) return false; const a = Math.round((x - roads.x0) / roads.dx), b = Math.round((z - roads.z0) / roads.dz); return a >= 0 && b >= 0 && a < roads.size && b < roads.size && roads.levels[0][b * roads.size + a] > 90; };
      let n = 0; const T = TC(), RB = world.terrain ? regionBounds(world) : null;
      for (let i = ti * T; i < (ti + 1) * T && i < C.rows; i++) for (let j = tj * T; j < (tj + 1) * T && j < C.cols; j++) {
        if (i < 0 || j < 0) continue;
        let k = i * C.cols + j; const top = C.height[k], cover = C.cover[k], share = C.groundShare[k];
        if (top < 3 || cover < 0.1) continue;
        if (C.i0 !== undefined) k = cellId(C, i, j);
        const cx = C.x0 + j * C.dx, cz = C.z0 + i * C.dz;
        if (skipBox && cx > skipBox[0] && cx < skipBox[2] && cz > skipBox[1] && cz < skipBox[3]) continue;
        const r0 = crownRadiusOf(top * 0.85), want = cover * (C.i0 === undefined ? Math.abs(C.dx * C.dz) : 955 * Math.cos((C.i0 + i) / 206265)) / (Math.PI * r0 * r0 * 0.78);      // (an arc second's true size: not W's, whose scale is its origin's)
        const count = Math.floor(want + hash(k, 3));
        for (let t = 0; t < count && n < TILE_CAP; t++) {
          // The best of a few candidate spots by the photo's crown likelihood: trees stand where the photo shows crowns.
          let x = 0, z = 0, best = -1;
          for (let c = 0; c < (vegmap ? 4 : 1); c++) {
            const px = cx + (hash(k, 100 + t * 8 + c * 2) - 0.5) * C.dx, pz = cz + (hash(k, 101 + t * 8 + c * 2) - 0.5) * C.dz, l = likely(px, pz);
            if (l > best) { best = l; x = px; z = pz; }
          }
          if (vegmap && best < 0.42) continue;   // (0.5 is the bake's own line for a crown; 0.25 stood trees on streets and lawns)
          if (waterAt(x, z) > 100 || paved(x, z)) continue;
          if (RB && regionEdgeW(x, z, RB) < hash(k, 190 + t)) continue;
          const r1 = hash(k, 7 + t * 5), r2 = hash(k, 8 + t * 5), r3 = hash(k, 9 + t * 5), r4 = hash(k, 10 + t * 5), r5 = hash(k, 11 + t * 5);
          // The cell's height is its tallest return: the first tree takes it, its neighbours stand somewhat lower.
          // Crowns in a wood are 3 to 14 m wide: a few old ones and the many that fill between them. (All within 15 % of one size, a wood from the air was a stamp.)
          const lead = t === 0, H = top * (lead ? 0.97 : 0.50 + 0.46 * Math.sqrt(r1));
          const ever = r2 < (C.calibration?.evergreen_by_share_level ?? [0.42, 0.15, 0.06, 0.02])[share];
          const klass = ever ? "conifer" : site.classOf(x, z);
          let species = site.speciesAt(x, z, klass, r3);
          if (!ever && H < 4.2) species = shrub; else if (!ever && H < 8.5 && r4 < 0.55) species = small;
          // Open-grown where the cell is not closed canopy (yards, field edges): wider and lower-crowned.
          const open = cover < 0.6;
          const R = crownRadiusOf(H) * (open ? 1.25 : 1) * (lead ? 0.95 + 0.6 * r5 : 0.70 + 0.65 * r5 * r5);
          let form = formOf(forms, species, H, open ? H : 0, r3);
          if (form < 0) form = 0;
          const [gx, gz] = site.G(x, z), late = (noise2(gx / 420, gz / 420, 77) - 0.5) * 14 + (noise2(gx / 60, gz / 60, 78) - 0.5) * 8 + (r5 - 0.5) * 7 + (klass === "wet" ? -5 : 0);
          const o = (offset + n) * INST_FLOATS;
          out[o] = x; out[o + 1] = groundAt(x, z) - 0.15; out[o + 2] = z; out[o + 3] = H;
          out[o + 4] = R; out[o + 5] = r1 * 6.2831853; out[o + 6] = r2; out[o + 7] = form;
          out[o + 8] = 0.9 + 0.3 * noise2(gx / 60, gz / 60, 5) + (ever ? 0.1 : 0); out[o + 9] = Math.pow(r4, 1.7); out[o + 10] = late; out[o + 11] = open ? 0.8 : 0.3;
          n++;
        }
      }
      for (let q = n; q < TILE_CAP; q++) out[(offset + q) * INST_FLOATS + 3] = 0;   // empty slots are skipped by the cull
      return n;
    },
  };
}

/**
 * The understory and the forest edge: what lidar cannot see under a closed canopy (it measures the top) and what
 * makes an edge a wall rather than a row of clean trunks. Per canopy cell (15 m), deterministic:
 *   - under canopy (cover >= 0.3, top >= 8 m): shade-tolerant small trees and shrubs, about one per 120 m^2 of
 *     crown cover (CHOSEN from FIA understory stem counts of 1,000-3,000 stems/ha over 1 inch, most of them < 4 m);
 *   - at an edge (a canopy cell beside an open, dry cell): a band of shrubs and saplings pushed out toward the light,
 *     three to five per 15 m of edge (the "mantle" of a forest edge: Harper et al. 2005, Edge influence on forest
 *     structure and composition in fragmented landscapes, Conservation Biology 19).
 * Only near the camera (small plants end sooner in the cull), so it is its own source with a short reach.
 */
export function makeUnderSource(forms, { world, biome, groundAt, vegmap = null }) {
  const C = world.canopy, W = world.water, site = makeSite({ world, biome, groundAt });
  if (!C) return null;
  const TC = () => tileCells(C);
  const shrub = site.understory[site.understory.length - 1], small = site.understory[0];
  const formFor = (sp, wide) => { const f = formOf(forms, sp, 4, wide ? 4 : 0, 0); return f < 0 ? 0 : f; };
  const waterAt = (x, z) => {
    if (!W?.mask) return 0;
    const j = Math.round((x - W.x0) / W.dx), i = Math.round((z - W.z0) / W.dz);
    return i < 0 || j < 0 || i >= W.size || j >= W.size ? 0 : W.mask[i * W.size + j];
  };
  const open = (i, j) => {
    if (i < 0 || j < 0 || i >= C.rows || j >= C.cols) return false;
    const k = i * C.cols + j; return C.height[k] < 2 && C.cover[k] < 0.1 && waterAt(C.x0 + j * C.dx, C.z0 + i * C.dz) <= 100;
  };
  const lc = (x, z) => site.lcAt(x, z);
  return {
    get cells() { return TC(); }, get size() { return TC() * Math.abs(C.dx); }, get cols() { return Math.ceil(C.cols / TC()); }, get rows() { return Math.ceil(C.rows / TC()); },
    tileOf: (x, z) => [Math.floor(((z - C.z0) / C.dz + 0.5) / TC()), Math.floor(((x - C.x0) / C.dx + 0.5) / TC())],
    centre: (ti, tj) => [C.x0 + ((tj + 0.5) * TC() - 0.5) * C.dx, C.z0 + ((ti + 0.5) * TC() - 0.5) * C.dz],
    tile(ti, tj, out, offset) {
      let n = 0; const T = TC(), RB = world.terrain ? regionBounds(world) : null;
      const put = (x, z, sp, H, R, wide, k, t) => {
        if (n >= TILE_CAP || waterAt(x, z) > 100) return;
        if (RB && regionEdgeW(x, z, RB) < hash(k, 390 + t)) return;
        const l = lc(x, z); if (l === 11 || l === 23 || l === 24) return;   // open water, developed medium/high (pavement, roofs)
        const r1 = hash(k, 300 + t), r2 = hash(k, 301 + t), o = (offset + n) * INST_FLOATS;
        out[o] = x; out[o + 1] = groundAt(x, z) - 0.1; out[o + 2] = z; out[o + 3] = H;
        out[o + 4] = R; out[o + 5] = r1 * 6.2831853; out[o + 6] = r2; out[o + 7] = formFor(sp, wide);
        out[o + 8] = 0.85 + 0.25 * noise2(x / 40, z / 40, 9); out[o + 9] = Math.pow(hash(k, 302 + t), 1.5);
        out[o + 10] = (noise2(x / 420, z / 420, 77) - 0.5) * 14 + (hash(k, 303 + t) - 0.5) * 14; out[o + 11] = wide ? 0.8 : 0.3;
        n++;
      };
      for (let i = ti * T; i < (ti + 1) * T && i < C.rows; i++) for (let j = tj * T; j < (tj + 1) * T && j < C.cols; j++) {
        if (i < 0 || j < 0) continue;
        let k = i * C.cols + j; const top = C.height[k], cover = C.cover[k];
        if (top < 5 || cover < 0.3) continue;
        if (C.i0 !== undefined) k = cellId(C, i, j);
        const cx = C.x0 + j * C.dx, cz = C.z0 + i * C.dz;
        // Under the canopy.
        const m = Math.floor(cover * Math.abs(C.dx * C.dz) / 120 + hash(k, 200));
        for (let t = 0; t < m; t++) {
          const x = cx + (hash(k, 210 + 4 * t) - 0.5) * C.dx, z = cz + (hash(k, 211 + 4 * t) - 0.5) * C.dz, r = hash(k, 212 + 4 * t);
          const tree = r < 0.35, H = tree ? 3 + 5 * hash(k, 213 + 4 * t) : 1.2 + 2.2 * hash(k, 213 + 4 * t);
          put(x, z, tree ? small : shrub, H, tree ? 0.3 * H + 0.6 : 0.45 * H + 0.4, false, k, 4 * t);
        }
        // The edge mantle, toward each open neighbour.
        for (const [di, dj, s] of [[1, 0, 0], [-1, 0, 1], [0, 1, 2], [0, -1, 3]]) {
          if (!open(i + di, j + dj)) continue;
          const e = 3 + Math.floor(hash(k, 240 + s) * 3);
          for (let t = 0; t < e; t++) {
            const a = (t + 0.5) / e - 0.5 + (hash(k, 250 + 8 * s + t) - 0.5) * 0.25, b = 0.35 + 0.3 * hash(k, 260 + 8 * s + t);
            // along the shared side (a) and out toward the open cell (b, fraction of a cell from this cell's centre)
            const x = cx + (dj ? b * dj : a) * C.dx, z = cz + (di ? b * di : a) * C.dz;
            const tree = hash(k, 270 + 8 * s + t) < 0.45, H = tree ? 4 + 6 * hash(k, 280 + 8 * s + t) : 1.8 + 2.5 * hash(k, 280 + 8 * s + t);
            put(x, z, tree ? small : shrub, H, tree ? 0.42 * H + 0.5 : 0.55 * H + 0.5, true, k, 40 + 8 * s + t);
          }
        }
      }
      for (let q = n; q < TILE_CAP; q++) out[(offset + q) * INST_FLOATS + 3] = 0;
      return n;
    },
  };
}
