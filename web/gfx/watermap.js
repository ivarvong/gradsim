// Water as maps over the terrain tile, for reflections and for lights by the water. Pure (no WebGL) except where named.
//
//   waterRaster   which NHD water feature covers each cell of a size x size grid over the tile (scanline fill of the
//                 feature's rings, even-odd so islands stay land), as surroundings.js waterMask does per terrain node.
//   reflectorHeights  what a reflected ray can meet: the ground (3DEP, above sea level) plus the height of what stands on
//                 it by NLCD class (DERIVED: forest the lidar's median crown height, 21.7 m, README; built-up land the
//                 lidar's median building height, 8.2 m, weighted by the class's impervious share; CHOSEN 12 m for
//                 developed open space and woody wetland, whose trees are fewer and lower).

import { NLCD } from "../surroundings.js";

export function waterRaster(water, tile, size) {
  const mask = new Uint8Array(size * size);
  if (!water) return mask;
  // Cell c of the raster is centred at texture coordinate (c + 0.5) / size, terrain node j at (j + 0.5) / cols (shading.js gridUv).
  const toCell = ([i, j]) => [(i + 0.5) * size / tile.rows - 0.5, (j + 0.5) * size / tile.cols - 0.5];
  water.features.forEach((f, index) => {
    const rings = f.parts.map(([start, n]) => Array.from({ length: n }, (_, k) => toCell(water.grid(start + k, tile.step))));
    let lo = Infinity, hi = -Infinity;
    for (const r of rings) for (const [i] of r) { lo = Math.min(lo, i); hi = Math.max(hi, i); }
    for (let i = Math.max(0, Math.ceil(lo)); i <= Math.min(size - 1, Math.floor(hi)); i++) {
      const xs = [];
      for (const r of rings) for (let k = 0, m = r.length - 1; k < r.length; m = k++) {
        const [ia, ja] = r[m], [ib, jb] = r[k];
        if ((ia > i) !== (ib > i)) xs.push(ja + (i - ia) * (jb - ja) / (ib - ia));
      }
      xs.sort((a, b) => a - b);
      for (let q = 0; q + 1 < xs.length; q += 2) {
        for (let j = Math.max(0, Math.ceil(xs[q])); j <= Math.min(size - 1, Math.floor(xs[q + 1])); j++) mask[i * size + j] = Math.min(255, index + 1);
      }
    }
  });
  return mask;
}

/** Height (m) that stands on ground of NLCD class `code` (see the header). */
export const COVER_HEIGHT = { 41: 21.7, 42: 21.7, 43: 21.7, 90: 12, 21: 12, 22: 0.35 * 8.2 + 0.4 * 21.7, 23: 0.65 * 8.2 + 0.2 * 21.7, 24: 8.2, 52: 3 };
/** Per terrain node: height above sea level of the ground plus what stands on it; Float32Array rows x cols, row 0 south. */
export function reflectorHeights(tile, cover) {
  const out = new Float32Array(tile.rows * tile.cols);
  const usable = cover && cover.rows === tile.rows && cover.cols === tile.cols;
  for (let i = 0, k = 0; i < tile.rows; i++) for (let j = 0; j < tile.cols; j++, k++) {
    const lat = tile.south + i * tile.step, lon = tile.west + j * tile.step;
    out[k] = tile.height(i, j) - tile.geoid(lat, lon) + (usable ? COVER_HEIGHT[cover.values[k]] ?? 0 : 0);
  }
  return out;
}

/**
 * For points in grid coordinates (i, j), the water feature (index + 1) within `radius` cells of a size x size raster,
 * or 0: which lights stand by water, and which water's level their reflection lies on.
 */
export function nearWater(mask, size, tile, i, j, radius) {
  const r = Math.round((i + 0.5) * size / tile.rows - 0.5), c = Math.round((j + 0.5) * size / tile.cols - 0.5);
  let best = 0, bestD = Infinity;
  for (let di = -radius; di <= radius; di++) for (let dj = -radius; dj <= radius; dj++) {
    const rr = r + di, cc = c + dj;
    if (rr < 0 || cc < 0 || rr >= size || cc >= size) continue;
    const v = mask[rr * size + cc], d = di * di + dj * dj;
    if (v && d < bestD) { best = v; bestD = d; }
  }
  return best;
}
