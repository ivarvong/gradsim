// The ground's maps for the graphics chip, worked out of the region's grids: the fine heights and the slopes in half floats, the
// canopy as the shell the terrain wears. Pure numbers: a worker's work while the page starts the rest (gfx/jobkinds.js "terrain").

const f16 = (src) => { const o = new Float16Array(src.length); o.set(src); return o; };

function derivatives(h, cols, rows, dx, dz) {
  // Central differences of a row-0-south grid: d/dx (east) and d/dz (south; dz < 0 between rows).
  const o = new Float32Array(cols * rows * 2);
  for (let i = 0; i < rows; i++) {
    const im = Math.max(i - 1, 0), ip = Math.min(i + 1, rows - 1);
    for (let j = 0; j < cols; j++) {
      const jm = Math.max(j - 1, 0), jp = Math.min(j + 1, cols - 1);
      o[(i * cols + j) * 2] = (h[i * cols + jp] - h[i * cols + jm]) / ((jp - jm) * dx);
      o[(i * cols + j) * 2 + 1] = (h[ip * cols + j] - h[im * cols + j]) / ((ip - im) * dz);
    }
  }
  return o;
}

/** The canopy shell's 3x3 minimum, then maximum, then mean, in place (createTerrain says why). The first two go a row and then a column at a time. */
export function openShell(shell, nc, nr) {
  const tmp = new Float32Array(nc * nr);
  for (const f of [Math.min, Math.max]) {
    for (let i = 0; i < nr; i++) for (let j = 0, k = i * nc; j < nc; j++, k++) tmp[k] = f(shell[j ? k - 1 : k], shell[k], shell[j < nc - 1 ? k + 1 : k]);
    for (let i = 0, k = 0; i < nr; i++) { const up = i ? nc : 0, dn = i < nr - 1 ? nc : 0; for (let j = 0; j < nc; j++, k++) shell[k] = f(tmp[k - up], tmp[k], tmp[k + dn]); }
  }
  for (let i = 0, k = 0; i < nr; i++) for (let j = 0; j < nc; j++, k++) {
    const a1 = Math.min(nr - 1, i + 1), b0 = j ? j - 1 : 0, b1 = Math.min(nc - 1, j + 1); let v = 0, n = 0;
    for (let a = i ? i - 1 : 0; a <= a1; a++) for (let b = b0; b <= b1; b++) { v += shell[a * nc + b]; n++; }
    tmp[k] = v / n;
  }
  shell.set(tmp);
}

/** { fine, canopy, derRegion, derFine, derShell } for createTerrain, from loadHeroWorld's `terrain`, `fine` and `canopy`. */
export function terrainMaps({ terrain: R, fine: Fi, canopy: C }) {
  const can = new Uint8Array(C.cols * C.rows * 4);
  const shell = new Float32Array(C.cols * C.rows);
  const sm = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
  for (let k = 0; k < C.cols * C.rows; k++) shell[k] = Math.min(63, C.height[k]) * sm(0.25, 0.7, C.cover[k]);
  // The shell as a canopy, not as hills: a morphological opening (3x3 minimum, then maximum) takes out what is under
  // three cells (45 m) across: the lone yard trees and the roofs the lidar canopy kept, which stood as tents; then a
  // 3x3 mean turns the 15 m steps at a wood's edge into a crown-like flank instead of a cliff with the photograph
  // smeared down it (rounds w08 town, house, shore).
  openShell(shell, C.cols, C.rows);
  for (let k = 0; k < C.cols * C.rows; k++) {
    can[k * 4] = Math.round(shell[k] / 63 * 255); can[k * 4 + 1] = Math.round(C.cover[k] * 255); can[k * 4 + 2] = C.brush ? C.brush[k] : C.groundShare[k] * 85; can[k * 4 + 3] = C.water ? 255 - C.water[k] : 255;
  }
  // Derivative maps (m/m). In the fine box the true surface is bilinear(tile) + residual: differentiate that.
  const derRegion = f16(derivatives(R.heights, R.cols, R.rows, R.dx, R.dz));
  const fineH = new Float32Array(Fi.cols * Fi.rows);
  { const per = Fi.perNode, i0 = Fi.nodes.i0, j0 = Fi.nodes.j0;
    for (let i = 0; i < Fi.rows; i++) { const ti = Math.min(Math.floor(i / per), (Fi.rows - 1) / per - 1), fy = i / per - ti;
      for (let j = 0; j < Fi.cols; j++) { const tj = Math.min(Math.floor(j / per), (Fi.cols - 1) / per - 1), fx = j / per - tj;
        const a = (i0 + ti) * R.cols + j0 + tj;
        const b = (R.heights[a] * (1 - fx) + R.heights[a + 1] * fx) * (1 - fy) + (R.heights[a + R.cols] * (1 - fx) + R.heights[a + R.cols + 1] * fx) * fy;
        fineH[i * Fi.cols + j] = b + Fi.residual[i * Fi.cols + j] * Fi.step; } } }
  const derFine = f16(derivatives(fineH, Fi.cols, Fi.rows, Fi.dx, Fi.dz));
  const derShell = f16(derivatives(shell, C.cols, C.rows, C.dx, C.dz));
  return { fine: f16(Float32Array.from(Fi.residual, (v) => v * Fi.step)), canopy: can, derRegion, derFine, derShell };
}
