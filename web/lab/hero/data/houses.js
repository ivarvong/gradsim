// Houses of a made square (data/made.js). No open national record of every building is at hand, so these are not the real ones: they stand where the land
// cover says built-up (ESA WorldCover), along the real local roads, as a town's houses do, and larger flat roofs along its highways. Which, where
// and how large comes from the number of the road's point on the globe, so a house stands where it stood when the square is made again. Pure; in the worker.
import { FINE } from "./road-map.js";

/** Floats a house: x, ground y, z, heading (rad, its long side's; whole turns added say which colours it has, 0 to 63) | half length, half depth, wall height, roof height (0: flat). */
export const HOUSE_FLOATS = 8;
/** As many as a square holds: a town's suburbs hold more, and are thinned evenly. Blocks of BLOCK cells, for drawing those in view. */
export const MOST = 48000, BLOCK = 20;
const hash = (a, b, c = 0) => { let h = Math.imul(a | 0, 374761393) ^ Math.imul(b | 0, 668265263) ^ Math.imul(c | 0, 1440662683); h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; };

/**
 * lines: road-map.js's `tiles`; map: its level 0; built(i, j): whether a cell of the square is built-up; ground(x, z): metres, x and z from the square's
 * corner, east and north; south, west: the square's, arc seconds; mx, mz: metres of an arc second in W.
 * -> { data, count, starts } : the houses by block, block b's from starts[b]; positions from the corner, z negative to the north as in W.
 */
export function placeHouses({ lines, map, side, built, ground, south, west, mx, mz }) {
  const size = side * FINE, taken = new Uint8Array(size * size), blocks = Math.ceil(side / BLOCK), found = [];
  const at = (x, z) => Math.floor(z / mz * FINE) * size + Math.floor(x / mx * FINE);
  const free = (x, z, r) => {
    for (let dz = -r; dz <= r; dz += 5) for (let dx = -r; dx <= r; dx += 5) { const X = x + dx, Z = z + dz; if (X < 0 || Z < 0 || X >= side * mx || Z >= side * mz) return false; const k = at(X, Z); if (taken[k] || map[k] > 40) return false; }
    return true;
  };
  const take = (x, z, r) => { for (let dz = -r; dz <= r; dz += 5) for (let dx = -r; dx <= r; dx += 5) { const X = x + dx, Z = z + dz; if (X >= 0 && Z >= 0 && X < side * mx && Z < side * mz) taken[at(X, Z)] = 1; } };
  for (const { i, j, roads } of lines) for (const { kind, points: P } of roads) {
    if (kind === 0) continue;
    const shop = kind === 1, step = shop ? 55 : 27;
    let run = step / 2;
    for (let k = 2; k < P.length; k += 2) {
      const ax = (j + P[k - 2] / 16) * mx, az = (i + P[k - 1] / 16) * mz, bx = (j + P[k] / 16) * mx, bz = (i + P[k + 1] / 16) * mz, L = Math.hypot(bx - ax, bz - az);
      if (L < 1) continue;
      const ux = (bx - ax) / L, uz = (bz - az) / L;
      for (; run < L; run += step) {
        const px = ax + ux * run, pz = az + uz * run, cj = Math.floor(px / mx), ci = Math.floor(pz / mz);
        if (ci < 0 || cj < 0 || ci >= side || cj >= side || !built(ci, cj)) continue;
        // The point's own number on the globe: eighths of an arc second.
        const gx = Math.round((west + px / mx) * 8), gz = Math.round((south + pz / mz) * 8);
        for (const s of [-1, 1]) {
          const h = hash(gx, gz, s), big = shop && h < 0.55;
          if (h > 0.82) continue;
          const r1 = hash(gx, gz, s + 10), r2 = hash(gx, gz, s + 20), r3 = hash(gx, gz, s + 30);
          const half = big ? 11 + 14 * r1 : 5.5 + 2.5 * r1, deep = big ? 8 + 8 * r2 : 4 + 1.4 * r2, back = (big ? 14 : 11) + deep + 7 * r3, x = px - uz * s * back, z = pz + ux * s * back, r = Math.max(half, deep) * 0.85;
          if (!free(x, z, r)) continue;
          take(x, z, r);
          // (Along the road, or its gable to it.)
          const turn = !big && r3 > 0.72 ? Math.PI / 2 : 0, wall = big ? 4.5 + 3.5 * r3 : r2 > 0.45 ? 5.4 : 3.0, roof = big ? 0 : deep * (0.55 + 0.3 * r1);
          let low = Infinity; for (const [a, b] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) low = Math.min(low, ground(x + a * half * 0.7, z + b * half * 0.7));
          found.push([Math.floor(z / mz / BLOCK) * blocks + Math.floor(x / mx / BLOCK), h, x, low, -z, (Math.atan2(uz, ux) + turn + 2 * Math.PI) % (2 * Math.PI) + 2 * Math.PI * Math.floor(hash(gx, gz, s + 40) * 64), half, deep, wall, roof]);
        }
      }
      run -= L;
    }
  }
  const share = MOST / found.length, kept = (share < 1 ? found.filter((f) => f[1] * 1.2195 < share) : found).slice(0, MOST).sort((a, b) => a[0] - b[0]), data = new Float32Array(kept.length * HOUSE_FLOATS), starts = new Uint32Array(blocks * blocks + 1);
  kept.forEach((f, k) => { data.set(f.slice(2), k * HOUSE_FLOATS); starts[f[0] + 1]++; });
  for (let b = 0; b < blocks * blocks; b++) starts[b + 1] += starts[b];
  return { data, count: kept.length, starts, blocks };
}
