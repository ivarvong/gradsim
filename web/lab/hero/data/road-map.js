// The roads of a made square (data/made.js) as a map the ground is drawn by: how much of every quarter of an arc second is road, with its
// smaller copies, so that a road is a line from any height. The lines are bake/country_roads.py's. Pure; runs in the worker that makes the square.

/** Texels of the map a cell of the square (an arc second). */
export const FINE = 4;
const UNITS = 16;      // the file's, an arc second
/** Half the width of what is paved, m, by the file's kinds: one carriageway of a motorway with its shoulders, highways, connecting roads and ramps, local roads. CHOSEN from AASHTO's 12 ft lanes. */
const HALF = [6.3, 5.4, 4.2, 3.2];

/** bake/country_roads.py `pack` undone: [{ kind, points: Int32Array [x, y, ...] }], sixteenths of an arc second from the cell's south-west corner. */
export function unpackRoads(d) {
  if (d[0] !== 1) throw new Error("a road tile of another format");
  let o = 1; const out = [];
  const next = () => { let v = 0, s = 1, b; do { b = d[o++]; if (b === undefined) throw new Error("a road tile ends early"); v += (b & 127) * s; s *= 128; } while (b > 127); return v; };
  for (let kind = 0; kind < 4; kind++) for (let n; (n = next());) {
    const points = new Int32Array(2 * n); let x = 0, y = 0;
    for (let k = 0; k < n; k++) { const a = next(), b = next(); x += a & 1 ? -(a + 1) / 2 : a / 2; y += b & 1 ? -(b + 1) / 2 : b / 2; points[2 * k] = x; points[2 * k + 1] = y; }
    out.push({ kind, points });
  }
  return out;
}

/** `tiles`: [{ i, j (the tile's first cell in the square), roads }]; side: cells; mx, mz: metres of an arc second. -> { size, levels: [Uint8Array] }, row 0 south. */
export function roadMap(tiles, side, mx, mz) {
  const size = side * FINE, map = new Uint8Array(size * size), tx = mx / FINE, tz = mz / FINE, px = (tx + tz) / 2;
  for (const { i, j, roads } of tiles) for (const { kind, points: P } of roads) {
    const half = HALF[kind], reach = half + px / 2;
    for (let k = 2; k < P.length; k += 2) {
      // In texels, whose middles are at halves.
      const ax = (j + P[k - 2] / UNITS) * FINE, az = (i + P[k - 1] / UNITS) * FINE, bx = (j + P[k] / UNITS) * FINE, bz = (i + P[k + 1] / UNITS) * FINE;
      const dx = (bx - ax) * tx, dz = (bz - az) * tz, l2 = dx * dx + dz * dz || 1, rx = reach / tx, rz = reach / tz;
      const z0 = Math.max(0, Math.floor(Math.min(az, bz) - rz)), z1 = Math.min(size - 1, Math.ceil(Math.max(az, bz) + rz));
      for (let z = z0; z <= z1; z++) {
        // The stretch of this row the road can touch.
        let lo = Math.min(ax, bx), hi = Math.max(ax, bx);
        if (Math.abs(bz - az) > 1e-6) { const s = (bx - ax) / (bz - az), a = ax + s * (z - rz - 0.5 - az), b = ax + s * (z + 1 + rz + 0.5 - az); lo = Math.max(lo, Math.min(a, b)); hi = Math.min(hi, Math.max(a, b)); }
        const x0 = Math.max(0, Math.floor(lo - rx - 1)), x1 = Math.min(size - 1, Math.ceil(hi + rx + 1));
        for (let x = x0; x <= x1; x++) {
          const qx = (x + 0.5 - ax) * tx, qz = (z + 0.5 - az) * tz, t = Math.min(1, Math.max(0, (qx * dx + qz * dz) / l2)), d = Math.hypot(qx - t * dx, qz - t * dz), c = (reach - d) / px;
          if (c > 0) { const v = c >= 1 ? 255 : c * 255 | 0, o = z * size + x; if (v > map[o]) map[o] = v; }
        }
      }
    }
  }
  const levels = [map];
  for (let n = size, from = map; n > 8; ) {
    const m = n >> 1, to = new Uint8Array(m * m);
    for (let z = 0; z < m; z++) for (let x = 0; x < m; x++) { const o = 2 * z * n + 2 * x; to[z * m + x] = (from[o] + from[o + 1] + from[o + n] + from[o + n + 1] + 2) >> 2; }
    levels.push(to); from = to; n = m;
  }
  return { size, levels };
}
