// The ground as the renderer draws it, on the processor: no graphics code comes with it, so a worker can have it too.

/** The drawn ground's finest spacing, m (terrain.js's clipmap, level 0). */
export const CLIP_S0 = 2.0;

/** CPU copy of the height function (bare ground, no canopy shell) for placing things and for the camera: (x, z) in W. */
export function makeGroundAt(world) {
  const { terrain: R, fine: Fi } = world;
  const sm = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
  return (x, z) => {
    const cl = (v, n) => Math.min(Math.max(v, 0), n - 1.0001);
    const pj = cl((x - R.x0) / R.dx, R.cols), pi = cl((z - R.z0) / R.dz, R.rows);
    const j = Math.floor(pj), i = Math.floor(pi), fx = pj - j, fy = pi - i, a = i * R.cols + j;
    let h = (R.heights[a] * (1 - fx) + R.heights[a + 1] * fx) * (1 - fy) + (R.heights[a + R.cols] * (1 - fx) + R.heights[a + R.cols + 1] * fx) * fy;
    const qj = (x - Fi.x0) / Fi.dx, qi = (z - Fi.z0) / Fi.dz;
    if (qj >= 0 && qi >= 0 && qj <= Fi.cols - 1 && qi <= Fi.rows - 1) {
      const jj = Math.min(Math.floor(qj), Fi.cols - 2), ii = Math.min(Math.floor(qi), Fi.rows - 2), gx = qj - jj, gy = qi - ii, b = ii * Fi.cols + jj;
      const edge = Math.min(qj * Math.abs(Fi.dx), qi * Math.abs(Fi.dz), (Fi.cols - 1 - qj) * Math.abs(Fi.dx), (Fi.rows - 1 - qi) * Math.abs(Fi.dz));
      h += ((Fi.residual[b] * (1 - gx) + Fi.residual[b + 1] * gx) * (1 - gy) + (Fi.residual[b + Fi.cols] * (1 - gx) + Fi.residual[b + Fi.cols + 1] * gx) * gy) * Fi.step * sm(0, 60, edge);
    }
    return h;
  };
}
