// The edge of the data: the canopy grid (world.canopy) covers the region and stops at its bounds, so the forest (the
// derived trees, the understory, the far canopy sheet) used to stop there in a line, visible from altitude against the
// far field (globe.js: Blue Marble x the month's gain) beyond (world notebook g01 farH).
//
// The hand-off is terrain.js's own: the photograph gives way to the far colour across a 2.6 km band whose inner line
// wanders with a 1.7 km noise (its `wC`). The forest follows the same weight, so where the ground turns to the far
// colour the canopy has thinned out over it, and nothing is left at the region's straight edge:
//   - the instances: each derived tree and understory plant stands with probability w (place.js),
//   - the canopy sheet: dithered out by w (canopy.js),
//   - the forest floor under the sheet (terrain.js litter) fades by the same w, so the thinned sheet shows the
//     photograph and then the far colour, not bare litter.
// regionEdgeW is the JS port of `wC` (common.js hash21 / vnoise / fbm, in f32 where it matters); the WGSL is the same
// expression on the same noise, so the sheet and the instances agree.

const f = Math.fround, fr = (x) => f(x - Math.floor(x));
function hash21(px, py) {
  let qx = fr(f(px * 0.1031)), qy = fr(f(py * 0.1031)), qz = fr(f(px * 0.1031));
  const d = f(f(qx * f(qy + 33.33)) + f(qy * f(qz + 33.33)) + f(qz * f(qx + 33.33)));
  qx = f(qx + d); qy = f(qy + d); qz = f(qz + d);
  return fr(f(f(qx + qy) * qz));
}
function vnoise(x, y) {
  const ix = Math.floor(x), iy = Math.floor(y), fx = x - ix, fy = y - iy;
  const ux = fx * fx * (3 - 2 * fx), uy = fy * fy * (3 - 2 * fy);
  const a = hash21(ix, iy), b = hash21(ix + 1, iy), c = hash21(ix, iy + 1), d = hash21(ix + 1, iy + 1);
  return (a + (b - a) * ux) * (1 - uy) + (c + (d - c) * ux) * uy;
}
function fbm(x, y) {
  let s = 0, a = 0.5;
  for (let i = 0; i < 4; i++) { s += a * vnoise(x, y); x = x * 2.03 + 17.1; y = y * 2.03 + 3.7; a *= 0.5; }
  return s;
}
const smooth = (e0, e1, x) => { const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0))); return t * t * (3 - 2 * t); };

/** The region's bounds [min x, min z, max x, max z] in W, as terrain.js derives them from the terrain grid. */
export function regionBounds(world) {
  const R = world.terrain;
  const bx = [R.x0, R.x0 + (R.cols - 1) * R.dx], bz = [R.z0, R.z0 + (R.rows - 1) * R.dz];
  return [Math.min(...bx), Math.min(...bz), Math.max(...bx), Math.max(...bz)];
}
/** 1 well inside the region, 0 at and beyond the hand-off to the far field (terrain.js wC). */
export function regionEdgeW(x, z, b) {
  const inside = Math.min(x - b[0], z - b[1], b[2] - x, b[3] - z);
  if (inside > 4000) return 1;
  return smooth(0, 2600, inside + (fbm(x / 1700 + 2.2, z / 1700 + 2.2) - 0.47) * 2600);
}
export const REGION_EDGE_WGSL = /* wgsl */`
/** terrain.js wC: the photograph's (and the forest's) hand-off to the far field. b: region bounds (min x, z, max x, z). */
fn regionEdgeW(xz: vec2f, b: vec4f) -> f32 {
  let d = min(xz - b.xy, b.zw - xz);
  return smoothstep(0.0, 2600.0, min(d.x, d.y) + (fbm(xz / 1700.0 + 2.2) - 0.47) * 2600.0);
}`;
