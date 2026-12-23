// The SR-71's outer mould line as two height fields over the planform: top(s, z) and bottom(s, z), heights above the
// wing reference plane, for station s (aft of the nose tip) and half-breadth z. One continuous surface each from the
// nose to the tail and from the plane of symmetry to the wing tips: the body, the chines on its sides, the inboard
// wing they run into and the outer wing are one loft (lines.js has the dimensions and their sources).
//
// How the shape is made (all original here):
//   - The planform's outline (lines.js planformOutline) gives a signed distance d(s, z), tabulated on a 4 cm grid and read back by Catmull-Rom bicubic
//     (C1: reflections do not kink at the cells). The skin is trimmed along the zero line of the same field, so the
//     upper and lower sheets meet exactly at the chines' and the wing's edges: the edge is sharp, as on the aircraft.
//   - The wing behind the theoretical leading edge is the delta's 2.5 % biconvex [SRC: Kock Table I], chordwise:
//     h = 2 tc c xi (1 - xi); the chines ahead of it are thin fairings [SRC: Merlin p. 17] whose half thickness rises
//     from their edge as hc F(d / l), F(q) = q (2 - q).
//   - The fuselage is a circle (lines.js BODY: radius and centre height) on the forebody's reference plane; the skin is
//     the circle's smooth maximum with the chine above and its smooth minimum below, so the concave fillets where the
//     round body runs out into the flat chine are the blend's, not separate surfaces.
//   - The canopies' hump and the spine ride on the body the same way, with a tighter blend.
import { clamp, smooth } from "../geom/kernel.js";
import { LENGTH, HALF_SPAN, DELTA, leS, teS, bodyAt, canopyAt, hRef, planformOutline, nacCentre, nacR, S, COCKPITS } from "./lines.js";

const H = 0.04;                                   // the table's cell (m)
const S0 = -0.12, S1 = LENGTH + 0.12, Z1 = HALF_SPAN + 0.16;
const NS = Math.ceil((S1 - S0) / H) + 1, NZ = Math.ceil(Z1 / H) + 1;
const R_SOFT = 0.04;                              // the soft minimum's radius (m): corners round off by about this

let TABLE = null, OUTLINE = null;
function segDist(px, pz, ax, az, bx, bz) {
  const ex = bx - ax, ez = bz - az, wx = px - ax, wz = pz - az, l2 = ex * ex + ez * ez;
  const t = l2 > 0 ? clamp((wx * ex + wz * ez) / l2) : 0, dx = wx - ex * t, dz = wz - ez * t;
  return Math.sqrt(dx * dx + dz * dz);
}
function build() {
  const { pts, kind } = planformOutline();
  OUTLINE = { pts, kind };
  const segs = [];
  for (let k = 0; k < pts.length; k++) {
    const a = pts[k], b = pts[(k + 1) % pts.length];
    if (kind[k] === "centre") continue;
    if (Math.abs(a[1]) < 1e-9 && Math.abs(b[1]) < 1e-9) continue;
    segs.push([a[0], a[1], b[0], b[1]], [a[0], -a[1], b[0], -b[1]]);   // and the mirror: the field is even in z
  }
  // Only the distance up to D_CAP matters (the thickness ramps and the trim's sign): per row, the segments within it.
  const D_CAP = 2.0;
  const T = new Float32Array(NS * NZ), ds = new Float64Array(segs.length);
  for (let i = 0; i < NS; i++) {
    const s = S0 + i * H;
    const near = segs.filter((g) => Math.min(g[0], g[2]) - D_CAP < s && Math.max(g[0], g[2]) + D_CAP > s);
    // Inside: the outline's crossings of this row (z >= 0), counted beyond z.
    const xz = [];
    for (let a = 0, b = pts.length - 1; a < pts.length; b = a++) { const [sa, za] = pts[a], [sb, zb] = pts[b]; if ((sa > s) !== (sb > s)) xz.push(za + (zb - za) * (s - sa) / (sb - sa)); }
    for (let j = 0; j < NZ; j++) {
      const z = Math.max(j * H, 1e-6);
      let m = D_CAP;
      for (let k = 0; k < near.length; k++) { const g = near[k], d = segDist(s, z, g[0], g[1], g[2], g[3]); ds[k] = d; if (d < m) m = d; }
      // (A soft minimum here biased the field negative where both chines' edges are near: the nose tip was cut off. The
      // plain distance's kink on the medial axis falls where the thickness has levelled off, so it does not show.)
      const soft = m;
      let n = 0; for (const q of xz) if (q > z) n++;
      T[i * NZ + j] = n % 2 ? soft : -m;
    }
  }
  TABLE = T;
}
const cr = (p0, p1, p2, p3, t) => p1 + 0.5 * t * (p2 - p0 + t * (2 * p0 - 5 * p1 + 4 * p2 - p3 + t * (3 * (p1 - p2) + p3 - p0)));
/** The planform's soft signed distance (m, positive inside; capped at 2 m) at (s, z). */
export function dist(s, z) {
  if (!TABLE) build();
  const fx = clamp((s - S0) / H, 0, NS - 1.001), fz = Math.min(Math.abs(z) / H, NZ - 1.001);
  const i = Math.floor(fx), j = Math.floor(fz), tx = fx - i, tz = fz - j;
  const j0 = Math.abs(j - 1), j2 = Math.min(j + 1, NZ - 1), j3 = Math.min(j + 2, NZ - 1);
  let out = 0;
  for (let a = -1; a <= 2; a++) {
    const r = clamp(i + a, 0, NS - 1) * NZ;
    const v = cr(TABLE[r + j0], TABLE[r + j], TABLE[r + j2], TABLE[r + j3], tz);
    const w = a === -1 ? ((-tx + 2) * tx - 1) * tx * 0.5 : a === 0 ? ((3 * tx - 5) * tx * tx + 2) * 0.5 : a === 1 ? ((-3 * tx + 4) * tx + 1) * tx * 0.5 : (tx - 1) * tx * tx * 0.5;
    out += v * w;
  }
  return out;
}
export const outline = () => { if (!TABLE) build(); return OUTLINE; };

const TC = 0.025;                                 // [SRC: Kock Table I: 2.5 % modified biconvex]
const F = (q) => (q <= 0 ? 0 : q >= 1 ? 1 : q * (2 - q));
/** Polynomial smooth maximum and minimum (k: the blend's width). */
export const smax = (a, b, k) => { const h = Math.max(k - Math.abs(a - b), 0) / k; return Math.max(a, b) + h * h * k * 0.25; };
export const smin = (a, b, k) => -smax(-a, -b, k);

/** The wing's and chines' half thickness at (s, |z|), given the planform distance d. */
export function halfThickness(s, az, d) {
  // The delta's biconvex behind its theoretical leading edge; the tip closes over its last 6 cm [E].
  const le = leS(az), te = teS(az), c = te - le, xi = (s - le) / c;
  const hw = c > 0 && xi > 0 && xi < 1 ? 2 * TC * c * xi * (1 - xi) * F((HALF_SPAN - az) / 0.06) : 0;
  // The chines: thin fairings, a little fuller towards the wing [E: PHOTO front and 3/4 views].
  const hc = (0.030 + 0.030 * smooth(S(200), S(700), s)) * F(d / (0.30 + 0.30 * smooth(S(150), S(600), s)));
  return Math.min(smax(hw, hc, 0.02), 0.6 * Math.max(d, 0));   // exactly zero on the trim line
}
/** The camber surface's height (the outer wing is flat: 0 deg dihedral [SRC: Kock Table I]; the forebody's plane is
 *  tilted 1.2 deg: lines.js hRef). */
export const camber = (s) => hRef(s);

/** Everything about the skin at (s, z): { d, top, bot } (heights above the wing reference plane). */
export function skinAt(s, z) {
  const az = Math.abs(z), d = dist(s, z), yc = camber(s), hw = halfThickness(s, az, d);
  const b = bodyAt(s), r = Math.max(b.bw, 1e-5), cy = yc + (b.crown - b.keel) / 2, ry = (b.crown + b.keel) / 2;
  // The body's circle (an ellipse aft, the flattened tail), extended beyond its sides by a steep flank so the blend
  // with the chine has something to meet [D].
  const q = az / r, e = q < 1 ? Math.sqrt(1 - q * q) : 0, fl = Math.max(0, az - r) * 3;
  const close = smooth(0, 0.06, d);
  const bTop = cy + (ry * e - fl) * close + (1 - close) * (yc - cy), bBot = cy - (ry * e - fl) * close - (1 - close) * (cy - yc);
  let top = smax(yc + hw, bTop, 0.06 + 0.30 * r);
  const cn = canopyAt(s);
  if (cn) {
    let hcn = cn.top - (Math.sqrt(cn.rho * cn.rho + cn.m * cn.m * az * az) - cn.rho);
    // The V windscreen's flat panes (lines.js COCKPITS.vee).
    const V = COCKPITS.vee;
    if (s < V.s1 + 0.6) {
      const post = V.post, ridge = Math.min(cn.top, post.h0 + post.rise * (s - V.s0)) - post.side * smax(az - post.half, 0, 0.012);
      hcn = smax(smin(hcn, V.h0 + V.rise * (s - V.s0) - V.fall * az, 0.03), ridge, 0.012);
    }
    top = smax(top, hcn, 0.05 + 0.20 * smooth(0.30, 0.45, az));
  }
  const bot = smin(yc - hw, bBot, 0.05 + 0.25 * r);
  return { d, top, bot };
}

/** Distance from p (B: [x, y, z]) to the nacelle on its side (positive outside), at station s. */
export function nacDist(s, y, z) {
  const r = nacR(s); if (r <= 0) return 1;
  const c = nacCentre(s);
  return Math.hypot(Math.abs(z) - c.z, y - c.h) - r;
}
void DELTA;
