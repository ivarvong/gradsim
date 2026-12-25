// The ground's data: the material (land-cover) table every world helper and the vegetation agent share, the
// shader's table built from it, the season model, and readers for the baked material map.
//
// THE SHARED MAP (bake/world_materials.py; NOTES-ground.md has the full description):
//   table     baked/ground-classes.json: ids 0..20 (lawn 1, meadow 2, dry grass 3, crop 4, bare soil 5, leaf litter 6,
//             asphalt fresh 7 / aged 8, concrete 9, gravel 10, roof 11, sand 12, rock 13, water 14, wetland 15, scree 16,
//             snow 17, desert 18, shrub 19, mud 20) with albedo, roughness, porosity, relief, `grass` (blade height
//             the vegetation agent should grow, m) and `trees` (may trees stand here).
//   tiles     data/materials-<sha>/<k>/<x>-<y>.png on the ground pyramid's grid (level k = 2^k x 2^k tiles over the
//             region, x east, y north from the south-west corner, 272 x 360 content pixels in an 8 px gutter, row 0
//             north; level 7 = 0.6 m near the airports, level 5 = 2.4 m everywhere). RGBA8:
//               R  bits 0-4 material A, bits 5-7 share of B in fourteenths (0..7 = 0..0.5)
//               G  bits 0-4 material B, bit 5 a tree crown covers this ground in the photograph, bit 6 building footprint
//               B  relight gain of the photograph's shadow, gain = 6 ^ (B / 255)
//               A  1 + 254 * vegetation vigour (NDVI-based, leaf-on)
//   reader    createCoverReader(...).at(x, z) -> { a, b, wb, tree, building, vigour, name } in frame W (CPU, exact bytes)
import { breathe } from "../../../gfx/turns.js";
import { DETAIL } from "./ground-detail.js";

/** Typical RMS slope of each detail tile in tile units (MEASURED once from the generated tiles' mip 0, rounded). */
const DETAIL_SLOPE = { turf: 14, meadow: 12, asphalt: 9, concrete: 6, gravel: 10, soil: 7, litter: 6, sand: 6, rock: 5, furrow: 4 };

export async function loadClasses(url = new URL("./baked/ground-classes.json", import.meta.url)) {
  const r = await fetch(url);
  if (!r.ok) throw new Error("ground classes: HTTP " + r.status);
  return r.json();
}

/**
 * The shader's material table (terrain.js MatRow, 24 floats a row) from the class table. `stats` (the bake index's
 * class_stats) gives each class's measured sunlit colour in the photograph; `albedoScale` turns photograph units
 * into albedo; both optional.
 */
export function materialTable(classes, stats = null, max = 24) {
  const out = new Float32Array(max * 24);
  const byName = stats ?? {};
  // The photograph's units: the bake's means are mosaic-linear; scale them so the share-weighted mean luminance is 0.10 (the renderer's convention).
  let mu = 0, sh = 0;
  for (const c of classes.classes) { const s = byName[c.name]; if (s && c.photo > 0) { const [r, g, b] = s.delit_linear_rgb; mu += s.share * (0.2126 * r + 0.7152 * g + 0.0722 * b); sh += s.share; } }
  const k = sh > 0 ? 0.10 / (mu / sh) : 0;
  for (const c of classes.classes) {
    if (c.id >= max) continue;
    const layer = Math.max(0, DETAIL.indexOf(c.detail)), sig = (DETAIL_SLOPE[c.detail] ?? 6) * c.height / c.tile;
    // A measured mean bluer than it is red is skylight in shadow, not the material (the bake's 'asphalt fresh': 0.05, 0.08,
    // 0.18): such a class keeps its physical albedo. Water is exempt.
    const s = byName[c.name], sky = s && c.name !== "water" && s.delit_linear_rgb[2] > 1.25 * s.delit_linear_rgb[0];
    const has = s && !sky && s.share > 0.002 && c.photo > 0 && k > 0;
    out.set([...c.albedo, c.rough, layer, 1 / c.tile, 1 / c.macro, c.height, c.photo, c.veg, c.porosity, c.wetRough, ...c.dormant, c.puddle,
      c.cracks ?? 0, c.joints ?? 0, c.gid ?? 0, Math.min(0.6, sig * sig), ...(has ? s.delit_linear_rgb.map((v) => v * k) : [0, 0, 0]), has ? 1 : 0], c.id * 24);
  }
  return out;
}

/**
 * The season as the ground shows it, for a northern temperate year: season 0..1 of the year (0 = 1 January).
 * lush: cool-season grass re-greened (peaks mid-May and mid-October); dormant: winter-brown turf and bare crowns
 * (mid-December to mid-March); autumn: the canopy's turn (peak about 20 October); snow: 0 unless the scenario says.
 * CHOSEN curves (no phenology data is baked); the vegetation agent's trees should follow the same three numbers.
 */
export function seasonOf(season, snow = 0) {
  const g = (c, w) => Math.exp(-(((season - c) / w) ** 2)), ss = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
  return { lush: Math.min(1, g(0.38, 0.09) + 0.6 * g(0.8, 0.07)), dormant: Math.min(1, ss(0.9, 0.97, season) + 1 - ss(0.17, 0.27, season)), autumn: g(0.8, 0.05), snow };
}

/** An 8-bit RGBA, non-interlaced PNG to its exact bytes (the browser's canvas would premultiply them away). */
export async function decodePng(buffer, turn = null) {
  const b = new Uint8Array(buffer), dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let at = 8, w = 0, h = 0, ct = 0; const idat = [];
  while (at < b.length) {
    const len = dv.getUint32(at), type = String.fromCharCode(b[at + 4], b[at + 5], b[at + 6], b[at + 7]);
    if (type === "IHDR") { w = dv.getUint32(at + 8); h = dv.getUint32(at + 12); ct = b[at + 17]; if (b[at + 16] !== 8 || b[at + 20] !== 0) throw new Error("png: 8-bit non-interlaced only"); }
    else if (type === "IDAT") idat.push(b.subarray(at + 8, at + 8 + len));
    at += 12 + len;
  }
  const ch = { 6: 4, 2: 3, 0: 1 }[ct];
  if (!ch) throw new Error("png: colour type " + ct);
  const raw = new Uint8Array(await new Response(new Blob(idat).stream().pipeThrough(new DecompressionStream("deflate"))).arrayBuffer());
  const stride = w * ch, out = new Uint8Array(w * h * 4);
  let prev = new Uint8Array(stride), p = 0;
  for (let y = 0; y < h; y++) {
    const f = raw[p++], line = raw.subarray(p, p + stride); p += stride;
    for (let i = 0; i < stride; i++) {
      const a = i >= ch ? line[i - ch] : 0, u = prev[i], c = i >= ch ? prev[i - ch] : 0;
      let v = 0;
      if (f === 1) v = a; else if (f === 2) v = u; else if (f === 3) v = (a + u) >> 1;
      else if (f === 4) { const q = a + u - c, pa = Math.abs(q - a), pb = Math.abs(q - u), pc = Math.abs(q - c); v = pa <= pb && pa <= pc ? a : pb <= pc ? u : c; }
      line[i] = (line[i] + v) & 255;
    }
    for (let x = 0; x < w; x++) { const o = (y * w + x) * 4, s = x * ch; out[o] = line[s]; out[o + 1] = ch > 1 ? line[s + 1] : line[s]; out[o + 2] = ch > 1 ? line[s + 2] : line[s]; out[o + 3] = ch === 4 ? line[s + 3] : 255; }
    prev = line;
    if (!(y & 63)) await breathe(turn);
  }
  return { width: w, height: h, data: out };
}

/**
 * The material map on the CPU, for placing things (grass, trees, clutter): reader.at(x, z, level) in frame W.
 * `index` is the bake's index JSON, `dirUrl` its tile directory, `region` = [minX, minZ, maxX, maxZ] of the pyramid in W
 * (terrain.bounds). Tiles are fetched and decoded on demand and kept (level 5 = 2.4 m everywhere; 7 = 0.6 m near airports).
 */
export function createCoverReader(index, dirUrl, region, classes) {
  const tiles = new Map(), [cw, chh] = index.content, g = index.gutter;
  const names = classes ? classes.classes.map((c) => c.name) : [];
  const has = (k, x, y) => {
    if (k <= index.full) return true;
    const cov = index.coverage?.[k]; if (!cov) return false;
    const bin = (has.cache ??= {})[k] ??= atob(cov), i = y * (1 << k) + x;
    return !!(bin.charCodeAt(i >> 3) & (1 << (i & 7)));
  };
  const tile = (k, x, y) => {
    const key = `${k}/${x}-${y}`;
    if (!tiles.has(key)) tiles.set(key, fetch(`${dirUrl}/${key}.png`).then((r) => r.arrayBuffer()).then(decodePng));
    return tiles.get(key);
  };
  return {
    has, tile, index,
    async at(x, z, level = index.full) {
      let k = Math.min(level, index.levels - 1);
      const u = (x - region[0]) / (region[2] - region[0]), v = (z - region[1]) / (region[3] - region[1]);
      if (u < 0 || u >= 1 || v < 0 || v >= 1) return null;
      let tx, ty;
      for (; k >= 0; k--) { tx = Math.floor(u * (1 << k)); ty = (1 << k) - 1 - Math.floor(v * (1 << k)); if (has(k, tx, ty)) break; }
      const t = await tile(k, tx, ty), n = 1 << k;
      const px = Math.min(cw - 1, Math.floor((u * n - tx) * cw)) + g, py = Math.min(chh - 1, Math.floor((v * n - Math.floor(v * n)) * chh)) + g;
      const o = (py * t.width + px) * 4, R = t.data[o], G = t.data[o + 1];
      return { a: R & 31, b: G & 31, wb: (R >> 5) / 14, tree: !!(G & 32), building: !!(G & 64), gain: 6 ** (t.data[o + 2] / 255), vigour: Math.max(0, t.data[o + 3] - 1) / 254, name: names[R & 31], level: k };
    },
  };
}
