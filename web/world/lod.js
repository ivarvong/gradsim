// Level of detail for the continental tile pyramid: which tiles to draw and which to fetch, from where the eye is and
// what it sees. Pure (no DOM, no WebGL); test/conus.test.mjs checks it.
//
// Selection is by screen-space error for the actual field of view (Lindstrom and Pascucci 2001; Cozzi and Ring 2011,
// "3D Engine Design for Virtual Globes", ch. 12): a tile of level z is fine enough at distance d when one of its imagery
// texels, size(z) / 240 degrees, spans at most `tau` pixels of the view: texel(z) K / d <= tau, with K = 1 / (radians per
// pixel) of the frame (so a 2-degree telephoto has 40 times the K of an 80-degree view and draws distant ground as finely
// as a wide view draws near ground). The range of level z is R(z) = texel(z) K / tau: a tile nearer than that is refined
// into its four children (when they have arrived; otherwise it is drawn and its children are fetched first). R doubles
// per level up, so neighbours differ by at most one level, and each tile's vertices morph to the coarser level's mesh over
// the last 30 % of their range before it, 0.7 x 2 R(z) to 2 R(z) (Strugar 2009, "Continuous distance-dependent level of
// detail for rendering heightmaps", J. Graphics Tools 14: CDLOD's morph, here with ranges from the screen-space error), so
// a tile and its coarser neighbour meet exactly and nothing pops when the level changes.
//
// Culling: a tile's bounding sphere against the view frustum's side planes, and against the ellipsoid's horizon by the
// "horizon culling point" (K. Ring 2013, "Horizon culling", and Cesium's EllipsoidalOccluder): in the scaled space where
// the ellipsoid is a unit sphere, the point along the tile's direction beyond which every sample of the tile at its
// highest height would be visible; if that point is below the horizon, so is the tile.
import { size, bounds, children, key } from "./tiles.js";

export const A = 6378137.0, F = 1 / 298.257223563, E2 = F * (2 - F), B = A * (1 - F);
const RAD = Math.PI / 180;

export function ecef(lat, lon, h, out = [0, 0, 0]) {
  const sl = Math.sin(lat * RAD), cl = Math.cos(lat * RAD), n = A / Math.sqrt(1 - E2 * sl * sl);
  out[0] = (n + h) * cl * Math.cos(lon * RAD); out[1] = (n + h) * cl * Math.sin(lon * RAD); out[2] = (n * (1 - E2) + h) * sl;
  return out;
}

/** Geodetic latitude, longitude (degrees) and height (m) of an ECEF point (Bowring's iteration, to well under a mm). */
export function geodetic(p) {
  const [x, y, z] = p, lon = Math.atan2(y, x), r = Math.hypot(x, y);
  let lat = Math.atan2(z, r * (1 - E2)), h = 0;
  for (let k = 0; k < 6; k++) {
    const s = Math.sin(lat), n = A / Math.sqrt(1 - E2 * s * s);
    h = r / Math.cos(lat) - n;
    lat = Math.atan2(z, r * (1 - E2 * n / (n + h)));
  }
  return { lat: lat / RAD, lon: lon / RAD, h };
}

/** North, east, up unit vectors (ECEF) at a geodetic point. */
export function enu(lat, lon) {
  const sl = Math.sin(lat * RAD), cl = Math.cos(lat * RAD), so = Math.sin(lon * RAD), co = Math.cos(lon * RAD);
  return { north: [-sl * co, -sl * so, cl], east: [-so, co, 0], up: [cl * co, cl * so, sl] };
}

/** Metres a texel of level z spans north-south (the longer side of a geographic texel). */
export const texelMetres = (z) => size(z) / 240 * 111132.954;

/** The range R(z) of level z (see the header): texel(z) K / tau, K the pixels per radian of the view. */
export const levelRange = (z, K, tau) => texelMetres(z) * K / tau;

/**
 * A tile's bounds for culling and distance: its bounding sphere (ECEF centre and radius) over a 5 x 5 grid of its
 * points at its lowest and highest heights, and its horizon culling point in the ellipsoid's scaled space (null when
 * the tile cannot be culled by the horizon, e.g. it covers more than a hemisphere).
 */
export function tileBounds(z, x, y, hmin, hmax) {
  const b = bounds(z, x, y), pts = [];
  for (let i = 0; i <= 4; i++) for (let j = 0; j <= 4; j++) {
    const lat = b.north - (b.north - b.south) * i / 4, lon = b.west + (b.east - b.west) * j / 4;
    pts.push(ecef(lat, lon, hmin), ecef(lat, lon, hmax));
  }
  const c = [0, 0, 0];
  for (const p of pts) for (let k = 0; k < 3; k++) c[k] += p[k] / pts.length;
  let r = 0;
  for (const p of pts) r = Math.max(r, Math.hypot(p[0] - c[0], p[1] - c[1], p[2] - c[2]));
  // The curved surface between grid points bulges at most s^2 R / 8 above their chord (s the grid's angular step).
  const step = size(z) * RAD / 4;
  r += step * step * A / 8;
  return { center: c, radius: r, cull: z >= 2 ? horizonCullingPoint(c, pts.filter((_, k) => k % 2 === 1)) : null, hmin, hmax };
}

const scaled = (p) => [p[0] / A, p[1] / A, p[2] / B];

/** Ring's horizon culling point for points `pts` seen in direction of `towards` (ECEF): scaled-space point or null. */
export function horizonCullingPoint(towards, pts) {
  const d = scaled(towards), dl = Math.hypot(...d), dir = d.map((v) => v / dl);
  let best = 0;
  for (const p of pts) {
    const s = scaled(p), m2 = s[0] * s[0] + s[1] * s[1] + s[2] * s[2], m = Math.sqrt(m2);
    const u = s.map((v) => v / m), mag2 = Math.max(1, m2), mag = Math.max(1, m);
    const cosA = u[0] * dir[0] + u[1] * dir[1] + u[2] * dir[2];
    const cx = u[1] * dir[2] - u[2] * dir[1], cy = u[2] * dir[0] - u[0] * dir[2], cz = u[0] * dir[1] - u[1] * dir[0];
    const sinA = Math.hypot(cx, cy, cz), cosB = 1 / mag, sinB = Math.sqrt(mag2 - 1) * cosB;
    const den = cosA * cosB - sinA * sinB;
    if (den <= 0) return null;
    best = Math.max(best, 1 / den);
  }
  return dir.map((v) => v * best);
}

/** Whether a scaled-space point is hidden behind the ellipsoid from an eye at ECEF `eye` (Cesium's EllipsoidalOccluder). */
export function occluded(eye, point) {
  if (!point) return false;
  const cv = scaled(eye), vh2 = cv[0] * cv[0] + cv[1] * cv[1] + cv[2] * cv[2] - 1;
  if (vh2 <= 0) return false;
  const vt = [point[0] - cv[0], point[1] - cv[1], point[2] - cv[2]];
  const vtDotVc = -(vt[0] * cv[0] + vt[1] * cv[1] + vt[2] * cv[2]);
  return vtDotVc > vh2 && vtDotVc * vtDotVc / (vt[0] * vt[0] + vt[1] * vt[1] + vt[2] * vt[2]) > vh2;
}

/**
 * The frustum's side planes from the camera, in ECEF: `axes` = { right, up, fwd } (ECEF unit vectors), `tan` = [l, r, b, t]
 * (tangents of the view's edges). Each plane is a normal n (pointing in) through the eye: inside when n . (p - eye) > 0.
 */
export function frustumPlanes(axes, tan) {
  const { right: R, up: U, fwd: Fw } = axes, [l, r, b, t] = tan;
  const comb = (a, ka, c, kc) => [a[0] * ka + c[0] * kc, a[1] * ka + c[1] * kc, a[2] * ka + c[2] * kc];
  const norm = (v) => { const k = Math.hypot(...v); return v.map((x) => x / k); };
  // Left plane contains fwd + l right and up: normal = right - l fwd (pointing in), and so on.
  return [norm(comb(R, 1, Fw, -l)), norm(comb(R, -1, Fw, r)), norm(comb(U, 1, Fw, -b)), norm(comb(U, -1, Fw, t))];
}

export function sphereInFrustum(planes, eye, c, r) {
  if (!planes) return true;
  const d = [c[0] - eye[0], c[1] - eye[1], c[2] - eye[2]];
  for (const n of planes) if (n[0] * d[0] + n[1] * d[1] + n[2] * d[2] < -r) return false;
  return true;
}

/**
 * Select the tiles to draw. `opts`:
 *   eye (ECEF), planes (frustumPlanes or null for all directions), K (pixels per radian), tau (pixels per texel),
 *   maxLevel, bound(z, x, y) -> tileBounds (cached by the caller), ready(z, x, y) -> whether a tile's data is all in,
 *   roots: [[0, 0, 0], [0, 1, 0]] by default.
 * Returns { draw: [{ z, x, y, range, distance }], want: [{ z, x, y, need }] }: `want` holds the children that would be
 * drawn if they were in, most needed first (need = the parent's range over the child's own distance: how many times too
 * coarse the parent is there).
 */
export function select(opts) {
  const { eye, planes, K, tau, maxLevel, bound, ready } = opts;
  const roots = opts.roots ?? [[0, 0, 0], [0, 1, 0]];
  const draw = [], want = [];
  const visible = (bd) => sphereInFrustum(planes, eye, bd.center, bd.radius) && !occluded(eye, bd.cull);
  const visit = (z, x, y) => {
    const bd = bound(z, x, y);
    if (!visible(bd)) return;
    const dist = Math.max(0, Math.hypot(bd.center[0] - eye[0], bd.center[1] - eye[1], bd.center[2] - eye[2]) - bd.radius);
    const range = levelRange(z, K, tau);
    if (z < maxLevel && dist < range) {
      // Only the children that can be seen count: a culled child is never drawn, so it neither holds up the refinement
      // nor is fetched.
      const kids = children(z, x, y).filter(([cz, cx, cy]) => visible(bound(cz, cx, cy)));
      const missing = kids.filter(([cz, cx, cy]) => !ready(cz, cx, cy));
      if (!missing.length) { for (const [cz, cx, cy] of kids) visit(cz, cx, cy); return; }
      for (const [cz, cx, cy] of missing) {
        const cb = bound(cz, cx, cy);
        const cd = Math.max(0, Math.hypot(cb.center[0] - eye[0], cb.center[1] - eye[1], cb.center[2] - eye[2]) - cb.radius);
        want.push({ z: cz, x: cx, y: cy, need: range / Math.max(cd, 1) });
      }
    }
    draw.push({ z, x, y, range, distance: dist });
  };
  for (const [z, x, y] of roots) {
    if (!ready(z, x, y)) { want.push({ z, x, y, need: Infinity }); continue; }
    visit(z, x, y);
  }
  want.sort((a, b) => b.need - a.need || a.z - b.z);
  return { draw, want };
}

/** The morph range of a tile drawn at level z with range R: its vertices reach the parent's mesh at 2R, from 0.7 x 2R. */
export const morphRange = (range) => [1.4 * range, 2 * range];

/**
 * Depth resolution (m) of a perspective projection with near plane n into a b-bit fixed-point depth buffer at
 * distance d: dz = d^2 / (n 2^b) for d >> n (the slope of the window depth). For the README's precision table.
 */
export const depthResolution = (d, n, far = Infinity, bits = 24) => {
  const zw = (dd) => (far === Infinity ? 1 - n / dd : (far / (far - n)) * (1 - n / dd));
  const dzdd = (dd) => (far === Infinity ? n / (dd * dd) : (far / (far - n)) * n / (dd * dd));
  return 1 / (2 ** bits) / dzdd(d) + 0 * zw(d);
};

/** Dip of the sea horizon (degrees) from h metres above it with terrestrial refraction k (Young 2006): sqrt(2 h (1 - k) / R). */
export const horizonDip = (h, k = 0, R = 6371000) => Math.acos(1 / (1 + h * (1 - k) / R)) / RAD;

export { key };
