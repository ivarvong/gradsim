// New York's great bridges with their cables (bake/nyc_bridges.json): granite and steel towers with their openings, decks, stiffening trusses, main
// cables, hangers and the Brooklyn Bridge's fan of stays, as plain arrays in the world frame W. Pure functions, no GPU code; test/city-bridges.test.mjs.
//
// A bridge is built along its own line: s metres from the west tower `w` toward the tower `e`, v metres to the right of it, z metres NAVD88. Decks, chords
// and cable heights in the table are the 2017 lidar's; between two towers a main cable hangs as a parabola (a cable under a load even along the deck).
//
// STRANDS. A main cable is 0.4 to 0.9 m thick and a hanger 5 cm: less than a pixel from a few hundred metres on, where a triangle that thin comes and goes
// between the samples. So a strand's vertices all lie ON ITS AXIS, `normals` point out from it and `radii` holds its real radius (0 for everything solid):
// the vertex shader moves the vertex by normal * max(radius, 0.5 * pixel at that distance) and fades the strand by radius / that, which keeps the light it
// takes away the same at every distance, without gaps or sparkle. (With no such shader, position + normal * radius is the true shape.)
//
// LEVELS. Every bridge comes twice in the index array: `near` with each hanger and brace, `far` (past 4 km or so) with trusses as thin plates and every
// `far`-th hanger, its radius that many times larger, so that the same cover is left.
import { makeFrame } from "../data/frame.js";

const lerp = (a, b, t) => a + (b - a) * t;
/** Height of a polyline [[s, z], ...] at s (held beyond its ends). */
export function along(line, s) {
  if (s <= line[0][0]) return line[0][1];
  for (let i = 1; i < line.length; i++) if (s <= line[i][0]) return lerp(line[i - 1][1], line[i][1], (s - line[i - 1][0]) / (line[i][0] - line[i - 1][0]));
  return line[line.length - 1][1];
}
/** Height of a suspension bridge's main cable (its axis) at s: the main span's parabola, the side spans' shallower ones down to the anchorages. */
export function cableAt(b, s) {
  const c = b.cable, L = b.span_m, sag = (a, za, e, ze, dip) => { const t = (s - a) / (e - a); return lerp(za, ze, t) - 4 * dip * t * (1 - t); };
  if (s < 0) return sag(c.anchors[0][0], c.anchors[0][1], 0, c.saddle, c.anchors[0][2]);
  if (s > L) return sag(L, c.saddle, c.anchors[1][0], c.anchors[1][1], c.anchors[1][2]);
  return sag(0, c.saddle, L, c.saddle, c.saddle - c.mid);
}
/** An arch rib's lower chord: a parabola from its feet to its crown. */
export function lowerChord(b, s) { const [a, e] = b.arch_ends, t = (s - a) / (e - a); return b.lower_chord.foot + 4 * (b.lower_chord.crown - b.lower_chord.foot) * t * (1 - t); }

/** Puts (s, v, z) of bridge `b` into W. `geoid`: metres from NAVD88 to the ellipsoid (a number, or a function of lat, lon). */
function placer(frame, geoid, b) {
  const own = makeFrame((b.w[0] + b.e[0]) / 2, (b.w[1] + b.e[1]) / 2), E = (b.e[1] - b.w[1]) * own.mEast, N = (b.e[0] - b.w[0]) * own.mNorth, L = Math.hypot(E, N), ux = E / L, uy = N / L;
  const N0 = typeof geoid === "function" ? geoid(b.lat, b.lon) : geoid, [x0, , z0] = frame.toW(b.w[0], b.w[1]), kx = frame.mEast / own.mEast, kz = frame.mNorth / own.mNorth;
  return { at: (s, v, z) => [x0 + (s * ux + v * uy) * kx, z + N0, z0 - (s * uy - v * ux) * kz], dir: (s, v, z) => [s * ux + v * uy, z, -(s * uy - v * ux)] };
}

class Sink {
  constructor() { this.P = []; this.N = []; this.C = []; this.R = []; this.I = []; this.lamps = []; this.n = 0; }
  begin(place) { this.at = place.at; this.dir = place.dir; }
  vertex(p, n, c, r) { const l = Math.hypot(n[0], n[1], n[2]) || 1; this.P.push(p[0], p[1], p[2]); this.N.push(n[0] / l, n[1] / l, n[2] / l); this.C.push(c[0] / 255, c[1] / 255, c[2] / 255); this.R.push(r); return this.n++; }
  /** A flat face through points [s, v, z] in order; the normal is turned toward `out` (a direction in s, v, z). */
  face(q, c, out) {
    const p = q.map((a) => this.at(...a)), a = p[0], b = p[1], d = p[p.length - 1], u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], w = [d[0] - a[0], d[1] - a[1], d[2] - a[2]], o = this.dir(...out);
    const n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]], flip = n[0] * o[0] + n[1] * o[1] + n[2] * o[2] < 0;
    if (flip) n.forEach((x, i) => { n[i] = -x; });
    const first = this.n;
    for (const x of p) this.vertex(x, n, c, 0);
    for (let k = 1; k + 1 < p.length; k++) flip ? this.I.push(first, first + k + 1, first + k) : this.I.push(first, first + k, first + k + 1);
  }
  /** A box standing on the ground plan: half sizes at the foot and at the top (a taper). */
  post(s, v, hs0, hv0, z0, hs1, hv1, z1, c, bottom = false) {
    const f = [[s - hs0, v - hv0, z0], [s + hs0, v - hv0, z0], [s + hs0, v + hv0, z0], [s - hs0, v + hv0, z0]], t = [[s - hs1, v - hv1, z1], [s + hs1, v - hv1, z1], [s + hs1, v + hv1, z1], [s - hs1, v + hv1, z1]], out = [[0, -1, 0], [1, 0, 0], [0, 1, 0], [-1, 0, 0]];
    for (let k = 0; k < 4; k++) this.face([f[k], f[(k + 1) % 4], t[(k + 1) % 4], t[k]], c, out[k]);
    this.face(t, c, [0, 0, 1]); if (bottom) this.face(f, c, [0, 0, -1]);
  }
  /** A bar of square-ish section between two points: four sides, no ends. `hz`: half depth, `hv`: half width across it. */
  bar(p, q, hv, hz, c) {
    const d = [q[0] - p[0], q[1] - p[1], q[2] - p[2]], l = Math.hypot(...d) || 1, a = Math.abs(d[2]) > .9 * l ? [1, 0, 0] : [0, 0, 1], x = [d[1] * a[2] - d[2] * a[1], d[2] * a[0] - d[0] * a[2], d[0] * a[1] - d[1] * a[0]], lx = Math.hypot(...x);
    const A = x.map((k) => k / lx), B = [(A[1] * d[2] - A[2] * d[1]) / l, (A[2] * d[0] - A[0] * d[2]) / l, (A[0] * d[1] - A[1] * d[0]) / l], m = (o, i, j) => [o[0] + A[0] * hv * i + B[0] * hz * j, o[1] + A[1] * hv * i + B[1] * hz * j, o[2] + A[2] * hv * i + B[2] * hz * j];
    for (const [i, j, k, e, out] of [[1, -1, 1, 1, A], [1, 1, -1, 1, B], [-1, 1, -1, -1, A.map((k) => -k)], [-1, -1, 1, -1, B.map((k) => -k)]]) this.face([m(p, i, j), m(q, i, j), m(q, k, e), m(p, k, e)], c, out);
  }
  /** A strand through points [s, v, z]: every vertex on the axis, `sides` normals about it. */
  strand(pts, r, c, sides = 3) {
    let last = null;
    for (let k = 0; k < pts.length; k++) {
      const p = this.at(...pts[k]), a = this.at(...pts[Math.max(0, k - 1)]), b = this.at(...pts[Math.min(pts.length - 1, k + 1)]), d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], l = Math.hypot(...d) || 1, up = Math.abs(d[1]) > .9 * l ? [1, 0, 0] : [0, 1, 0];
      const x = [d[1] * up[2] - d[2] * up[1], d[2] * up[0] - d[0] * up[2], d[0] * up[1] - d[1] * up[0]], lx = Math.hypot(...x), X = x.map((v) => v / lx), Y = [(X[1] * d[2] - X[2] * d[1]) / l, (X[2] * d[0] - X[0] * d[2]) / l, (X[0] * d[1] - X[1] * d[0]) / l], ring = [];
      for (let i = 0; i < sides; i++) { const t = 2 * Math.PI * (i + .5) / sides, cs = Math.cos(t), sn = Math.sin(t); ring.push(this.vertex(p, [X[0] * cs + Y[0] * sn, X[1] * cs + Y[1] * sn, X[2] * cs + Y[2] * sn], c, r)); }
      if (last) for (let i = 0; i < sides; i++) { const j = (i + 1) % sides; this.I.push(last[i], last[j], ring[j], last[i], ring[j], ring[i]); }
      last = ring;
    }
  }
  lamp(s, v, z, rgb, cd) { const p = this.at(s, v, z), k = rgb.map((x) => (x / 255) ** 2.2), y = .2126 * k[0] + .7152 * k[1] + .0722 * k[2]; this.lamps.push(p[0], p[1], p[2], k[0] / y, k[1] / y, k[2] / y, cd); }
}

const MHW = .6;                                                        // mean high water over NAVD88 at the Battery, m (CHOSEN for every bridge)
const steps = (a, b, step) => { const n = Math.max(1, Math.round((b - a) / step)), o = []; for (let k = 0; k <= n; k++) o.push(lerp(a, b, k / n)); return o; };

/** A slab that follows a height line: top, bottom and edges. */
function slab(K, line, s0, s1, v0, v1, lift, thick, top, side) {
  const S = [s0, ...line.map((p) => p[0]).filter((s) => s > s0 && s < s1), s1];
  for (let i = 1; i < S.length; i++) {
    const a = S[i - 1], b = S[i], za = along(line, a) + lift, zb = along(line, b) + lift;
    K.face([[a, v0, za], [b, v0, zb], [b, v1, zb], [a, v1, za]], top, [0, 0, 1]); K.face([[a, v0, za - thick], [b, v0, zb - thick], [b, v1, zb - thick], [a, v1, za - thick]], side, [0, 0, -1]);
    K.face([[a, v0, za], [b, v0, zb], [b, v0, zb - thick], [a, v0, za - thick]], side, [0, -1, 0]); K.face([[a, v1, za], [b, v1, zb], [b, v1, zb - thick], [a, v1, za - thick]], side, [0, 1, 0]);
  }
}
/** A plane truss between two height functions: chords, posts and one diagonal a panel (turned about every panel); far: chords and a web of thin plates. */
function truss(K, v, s0, s1, lower, upper, panel, c, near, size = .3) {
  const S = steps(s0, s1, near ? panel : Math.max(panel * 3, 30));
  for (let i = 1; i < S.length; i++) {
    const a = S[i - 1], b = S[i], la = lower(a), lb = lower(b), ua = upper(a), ub = upper(b);
    K.bar([a, v, la], [b, v, lb], size, size * 1.2, c); K.bar([a, v, ua], [b, v, ub], size, size * 1.2, c);
    K.bar([a, v, la], [a, v, ua], size * .7, size * .7, c);
    if (near) i % 2 ? K.bar([a, v, la], [b, v, ub], size * .6, size * .6, c) : K.bar([a, v, ua], [b, v, lb], size * .6, size * .6, c);
    else K.bar([a, v, (la + ua) / 2], [b, v, (lb + ub) / 2], size * .8, Math.min(.35 * panel, .12 * Math.abs(ua - la) + .3), c);     // CHOSEN: posts and diagonals fill about a quarter of the field
  }
}

/** One wall of a masonry tower with pointed openings: the piers and, over each opening, the wall above two arcs that meet in a point. `s`: the face; `out`: +-1. */
function gothicFace(K, t, s, z0, out, c, seg) {
  const edges = [-t.half_v, ...t.openings.flat(), t.half_v];
  for (let i = 0; i < edges.length; i += 2) K.face([[s, edges[i], z0], [s, edges[i + 1], z0], [s, edges[i + 1], t.top], [s, edges[i], t.top]], c, [out, 0, 0]);
  for (const o of t.openings) { const q = pointed(o, t, seg); for (let k = 1; k < q.length; k++) K.face([[s, q[k - 1][0], q[k - 1][1]], [s, q[k][0], q[k][1]], [s, q[k][0], t.top], [s, q[k - 1][0], t.top]], c, [out, 0, 0]); }
}
/** Points [v, z] of a pointed arch from one springing over the apex to the other: each half an arc of a circle centred on the springing line. */
function pointed([a, b], t, seg) {
  const w = (b - a) / 2, h = t.apex - t.spring, r = (w * w + h * h) / (2 * w), o = [];      // the circle through the springing (0, 0) and the apex (w, h) whose centre lies at (r, 0)
  for (let k = 0; k <= seg; k++) { const x = w * (1 - Math.cos(Math.PI / 2 * k / seg)); o.push([a + x, t.spring + Math.sqrt(Math.max(0, r * r - (r - x) ** 2))]); }
  return [...o, ...o.slice(0, -1).reverse().map(([v, z]) => [a + b - v, z])];
}

function tower(K, b, s, near, index) {
  const t = b.tower, c = b.colours.tower, road = along(b.deck, s), water = MHW - 1.5;
  if (t.style === "gothic") {
    const z0 = road - 1; K.post(s, 0, t.base_half_s, t.base_half_v, water, t.half_s + 1.2, t.half_v + .8, z0, c);
    for (const o of [-1, 1]) gothicFace(K, t, s + o * t.half_s, z0, o, c, near ? 6 : 3);
    K.face([[s - t.half_s, -t.half_v, z0], [s + t.half_s, -t.half_v, z0], [s + t.half_s, -t.half_v, t.top], [s - t.half_s, -t.half_v, t.top]], c, [0, -1, 0]); K.face([[s - t.half_s, t.half_v, z0], [s + t.half_s, t.half_v, z0], [s + t.half_s, t.half_v, t.top], [s - t.half_s, t.half_v, t.top]], c, [0, 1, 0]);
    for (const p of t.openings) {
      const q = [[p[0], z0], ...pointed(p, t, near ? 6 : 3), [p[1], z0]], dark = c.map((x) => x * .82), m = (p[0] + p[1]) / 2;
      for (let k = 1; k < q.length; k++) K.face([[s - t.half_s, q[k - 1][0], q[k - 1][1]], [s + t.half_s, q[k - 1][0], q[k - 1][1]], [s + t.half_s, q[k][0], q[k][1]], [s - t.half_s, q[k][0], q[k][1]]], dark, [0, m - (q[k - 1][0] + q[k][0]) / 2, Math.min(-.01, t.spring - q[k][1])]);
    }
    K.post(s, 0, t.half_s + .9, t.half_v + .9, t.top - 3.2, t.half_s + .9, t.half_v + .9, t.top, c, true);                                        // the cornice
    if (near) for (const o of [-1, 1]) for (const v of [-t.half_v + 3, 0, t.half_v - 3]) K.post(s + o * (t.half_s + .7), v, .7, 1.5, z0, .7, 1.1, t.top - 6, c);      // buttresses
    return;
  }
  if (t.style === "masonry") {                                         // Hell Gate's: a tall block with an arched way through for the tracks
    K.post(s, 0, t.half_s + 1.5, t.half_v + 1.5, water, t.half_s, t.half_v, road - 2, c);
    for (const o of [-1, 1]) K.post(s, o * (t.half_v + 8.5) / 2, t.half_s, (t.half_v - 8.5) / 2, road - 2, t.half_s * .96, (t.half_v - 8.5) / 2, t.top - 4, c);
    K.post(s, 0, t.half_s * .96, 8.5, road + 15, t.half_s * .96, 8.5, t.top - 4, c, true); K.post(s, 0, t.half_s, t.half_v, t.top - 4, t.half_s * .92, t.half_v * .96, t.top, c, true);
    return;
  }
  if (t.style === "queens") {                                          // the cantilevers' posts over the piers, a portal between them, a spire on each
    const top = t.tops[index], z = along(b.chord, s); K.post(s, 0, t.pier[1], t.pier[0], water, t.pier[1] - 1.5, t.pier[0] - 1.5, road - 8, b.colours.pier);
    for (const o of [-1, 1]) { const v = o * t.half_v; K.post(s, v, t.leg, 1.1, road - 8, t.leg * .7, .9, z, c); K.post(s, v, 1.0, 1.0, z, .12, .12, top, c); }
    for (const h of [z - 2, lerp(road, z, .62)]) K.bar([s, -t.half_v, h], [s, t.half_v, h], .5, 1.4, c);
    if (near) { const a = lerp(road, z, .62); K.bar([s, -t.half_v, a], [s, t.half_v, z - 2], .35, .35, c); K.bar([s, t.half_v, a], [s, -t.half_v, z - 2], .35, .35, c); }
    return;
  }
  if (t.style === "none") return;
  // Steel: legs that taper, a masonry pier under them, struts and crosses between.
  const [pv, ps, ph] = t.pier, foot = ph + MHW; K.post(s, 0, ps, pv, water, ps * .92, pv * .96, foot, b.colours.pier);
  const at = (z) => lerp(1, t.taper, (z - foot) / (t.top - foot)), V = t.legs;
  if (t.style === "lattice") {                                         // George Washington's bare steel: each leg a cage of columns, struts and crosses
    for (const v of V) {
      const col = [[-1, -1], [1, -1], [1, 1], [-1, 1], [0, -1], [0, 1]], P = (i, z) => [s + col[i][0] * t.leg_s / 2 * at(z), v + col[i][1] * t.leg_v / 2 * at(z), z], Z = steps(foot, t.top - 4, near ? 11.5 : 23);
      for (let k = 1; k < Z.length; k++) {
        for (let i = 0; i < col.length; i++) K.bar(P(i, Z[k - 1]), P(i, Z[k]), 1.05, 1.05, c);
        for (const [i, j] of [[0, 1], [1, 2], [2, 3], [3, 0]]) { K.bar(P(i, Z[k]), P(j, Z[k]), .5, .8, c); if (near) { K.bar(P(i, Z[k - 1]), P(j, Z[k]), .4, .5, c); K.bar(P(j, Z[k - 1]), P(i, Z[k]), .4, .5, c); } }
      }
      K.post(s, v, t.leg_s / 2 * t.taper + .6, t.leg_v / 2 * t.taper + .6, t.top - 4, t.leg_s / 2 * t.taper, t.leg_v / 2 * t.taper, t.top, c, true);
    }
  } else for (const v of V) K.post(s, v, t.leg_s / 2, t.leg_v / 2, foot, t.leg_s / 2 * t.taper, t.leg_v / 2 * t.taper, t.top, c);
  if (t.arch) {                                                        // a cross wall whose under side is an arch: at the top, and under the road
    const a = V[0], e = V[V.length - 1], hs = t.leg_s * .36, seg = near ? 10 : 6;
    for (const [spring, crown] of t.arch.map(([hi, lo]) => [lo, hi])) {
      const over = crown > road ? t.top - 2 : crown + 5, z = (v) => { const u = (2 * (v - a)) / (e - a) - 1; return spring + (crown - spring) * Math.sqrt(Math.max(0, 1 - u * u)); };
      for (let k = 0; k < seg; k++) {
        const v0 = lerp(a, e, k / seg), v1 = lerp(a, e, (k + 1) / seg);
        for (const o of [-1, 1]) K.face([[s + o * hs, v0, z(v0)], [s + o * hs, v1, z(v1)], [s + o * hs, v1, over], [s + o * hs, v0, over]], c, [o, 0, 0]);
        K.face([[s - hs, v0, z(v0)], [s + hs, v0, z(v0)], [s + hs, v1, z(v1)], [s - hs, v1, z(v1)]], c, [0, 0, -1]);
      }
      K.face([[s - hs, a, over], [s + hs, a, over], [s + hs, e, over], [s - hs, e, over]], c, [0, 0, 1]);
    }
    return;
  }
  const a = V[0], e = V[V.length - 1], hs = t.leg_s * .3;
  for (const h of t.struts) { const z = lerp(foot, t.top, h); K.bar([s, a, z], [s, e, z], hs, h > .9 ? 2.2 : 1.3, c); }
  K.bar([s, a, road - 9.5], [s, e, road - 9.5], hs, 1.6, c);
  const cross = (v0, v1, z0, z1, n) => { const Z = steps(z0, z1, (z1 - z0) / n); for (let k = 1; k < Z.length; k++) { K.bar([s, v0, Z[k - 1]], [s, v1, Z[k]], .45, .55, c); K.bar([s, v1, Z[k - 1]], [s, v0, Z[k]], .45, .55, c); } };
  if (V.length === 4) {
    for (const [i, j] of [[0, 1], [2, 3]]) cross(V[i], V[j], road + 9, lerp(foot, t.top, t.struts[0]) - 1, near ? t.braces : 2);
    cross(V[1], V[2], lerp(foot, t.top, t.struts[1]), lerp(foot, t.top, t.struts[0]) - 1, 1);
    cross(V[0], V[1], foot, road - 10, 1); cross(V[2], V[3], foot, road - 10, 1); cross(V[1], V[2], foot, road - 10, 1);
  } else cross(a, e, foot, road - 11, 1);
  if (t.finial) for (const v of [a, e]) K.post(s, v, 1.3, 1.3, t.top, .15, .15, t.top + t.finial, c);
}

/** One bridge at one level of detail into the sink. */
function build(K, b, near) {
  const c = b.colours, D = b.deck, s0 = D[0][0], s1 = D[D.length - 1][0], hv = b.width_m / 2, L = b.span_m, deck = (s) => along(D, s);
  slab(K, D, s0, s1, -hv, hv, 0, 1.1, c.road, c.steel);
  for (const o of [-1, 1]) for (let i = 1; i < D.length; i++) K.bar([D[i - 1][0], o * hv, D[i - 1][1] + .7], [D[i][0], o * hv, D[i][1] + .7], .12, near ? .45 : .3, c.steel);              // parapets
  if (b.lower) { const t = b.truss; slab(K, D, t.from, t.to, -b.lower.half_v, b.lower.half_v, -b.lower.below, .9, c.road, c.steel); }
  if (b.upper) slab(K, D, b.upper.from, b.upper.to, -b.upper.half_v, b.upper.half_v, b.upper.above, .8, c.road, c.steel);
  if (b.walk) { const w = b.walk; slab(K, D, w.from, w.to, w.v[0], w.v[1], w.above, .35, c.walk, c.steel); }
  // Approach piers under the road where it stands on land: a cross wall every 45 m (CHOSEN), short of the towers.
  const held = b.cable ? [b.cable.anchors[0][0], b.cable.anchors[1][0]] : b.arch_ends ?? [b.truss.from, b.truss.to];
  for (const s of [...steps(s0, held[0], 45), ...steps(held[1], s1, 45)]) if (deck(s) > 9) K.post(s, 0, 1.3, hv * .8, 0, 1.1, hv * .8, deck(s) - 1, c.pier ?? c.tower);
  if (b.kind === "suspension") {
    const t = b.truss, k = b.cable, h = b.hangers, m = near ? 1 : h.far;
    for (const v of near ? t.v : [t.v[0], t.v[t.v.length - 1]]) truss(K, v, t.from, t.to, (s) => deck(s) - t.below, (s) => deck(s) + t.above, t.panel, c.steel, near, .28);
    [0, L].forEach((s, i) => tower(K, b, s, near, i));
    for (const [a, z] of k.anchors) K.post(a, 0, 14, hv + 1, 0, 13, hv + 1, Math.max(deck(a), z) + (near ? 0 : 0) - .6, c.pier ?? c.tower);                                                  // the anchorages
    // Cables; the Williamsburg Bridge's lie closer together at mid span (`v_main_mid`), as cradled cables do.
    const vAt = (i, s) => (k.v_main_mid && s > 0 && s < L ? lerp(k.v_main_mid[i], k.v[i], ((2 * s) / L - 1) ** 2) : k.v[i]);
    k.v.forEach((_, i) => {
      for (const [a, e, n] of [[k.anchors[0][0], 0, near ? 14 : 7], [0, L, near ? 44 : 18], [L, k.anchors[1][0], near ? 14 : 7]]) K.strand(steps(a, e, (e - a) / n).map((s) => [s, vAt(i, s), cableAt(b, s)]), k.radius_m, c.cable, near ? 6 : 4);
      for (const s of steps(k.anchors[0][0], k.anchors[1][0], h.step_m * m)) {
        if ((h.main_only && (s < 0 || s > L)) || Math.abs(s) < 4 || Math.abs(s - L) < 4) continue;
        const z = cableAt(b, s), foot = deck(s) + Math.max(0, t.above); if (z > foot + .8) K.strand([[s, vAt(i, s), foot], [s, vAt(i, s), z]], h.radius_m * m, c.cable, 3);
      }
      if (b.stays) for (const at of [0, L]) for (const o of [-1, 1]) for (const r of steps(b.stays.step_m * m, b.stays.reach_m, b.stays.step_m * m)) K.strand([[at, k.v[i], k.saddle - 1], [at + o * r, k.v[i], deck(at + o * r) + t.above]], b.stays.radius_m * m, c.cable, 3);
    });
  } else if (b.kind === "cantilever") {
    const t = b.truss;
    for (const v of t.v) truss(K, v, t.from, t.to, (s) => deck(s) - t.below, (s) => along(b.chord, s), t.panel, c.steel, near, .5);
    for (const s of steps(t.from, t.to, near ? t.panel : 45)) { const z = along(b.chord, s); if (z > deck(s) + 13) K.bar([s, t.v[0], z], [s, t.v[1], z], .35, .45, c.steel); }
    b.piers.forEach((s, i) => tower(K, b, s, near, i));
  } else {
    const t = b.truss, [a, e] = b.arch_ends, lo = (s) => lowerChord(b, s), up = (s) => along(b.upper_chord, s), S = steps(a, e, near ? t.panel : t.panel * 2);
    for (const v of t.v) {
      truss(K, v, a, e, lo, up, t.panel, c.steel, near, .75);
      for (const s of S) { const z = lo(s), d = deck(s) - 1; if (z > d + 2) K.strand([[s, v, d], [s, v, z]], b.hangers ? b.hangers.radius_m : .22, c.cable, 3); else if (up(s) < d - 2) K.bar([s, v, up(s)], [s, v, d], .5, .5, c.steel); }
    }
    for (const s of S) { K.bar([s, t.v[0], up(s)], [s, t.v[1], up(s)], .35, .45, c.steel); if (near && lo(s) > deck(s) + 7) K.bar([s, t.v[0], lo(s)], [s, t.v[1], lo(s)], .35, .45, c.steel); }
    if (b.tower.style !== "none") [b.w, b.e].forEach((_, i) => tower(K, b, i ? spanOf(b) : 0, near, i));
    else for (const s of [a, e]) K.post(s, 0, 7, t.v[1] + 5, MHW - 1.5, 5, t.v[1] + 3, lo(s) + 2, c.pier ?? c.tower);
  }
}
/** Metres from `w` to `e` on the ground. */
export function spanOf(b) { const f = makeFrame((b.w[0] + b.e[0]) / 2, (b.w[1] + b.e[1]) / 2); return Math.hypot((b.e[1] - b.w[1]) * f.mEast, (b.e[0] - b.w[0]) * f.mNorth); }

/** The lamps of a bridge: the necklace along the outer main cables, the road's lamps, floodlights on the towers. */
function lamps(K, b) {
  const q = b.lights ?? {}, D = b.deck, s0 = D[0][0], s1 = D[D.length - 1][0], hv = b.width_m / 2;
  if (q.necklace) {
    const n = q.necklace, line = b.cable ? { v: [b.cable.v[0], b.cable.v[b.cable.v.length - 1]], a: b.cable.anchors[0][0], e: b.cable.anchors[1][0], z: (s) => cableAt(b, s) + .8 } : { v: b.truss.v, a: b.truss.from, e: b.truss.to, z: (s) => along(b.chord, s) + .8 };
    for (const v of line.v) for (const s of steps(line.a, line.e, n.step_m)) if (line.z(s) > along(D, s) + 2) K.lamp(s, v, line.z(s), n.rgb, n.cd);
  }
  if (q.deck) steps(s0, s1, q.deck.step_m).forEach((s, i) => K.lamp(s, (i % 2 ? 1 : -1) * (hv - .5), along(D, s) + 8, q.deck.rgb, q.deck.cd));
  if (q.tower) for (const s of b.piers ?? [0, b.span_m]) for (const o of [-1, 1]) K.lamp(s + o * ((b.tower.half_s ?? (b.tower.leg_s ?? 6) / 2) + 6), 0, along(D, s) + 2, q.tower.rgb, q.tower.cd);
}

/**
 * All bridges of `json` (bake/nyc_bridges.json) in the world frame `frame` (makeFrame). `geoid`: NAVD88 to ellipsoid, m (about -32.8 at New York), a number or (lat, lon) => m.
 * positions: W metres; normals; colours: sRGB 0..1; radii: 0, or a strand's radius (see STRANDS above), one a vertex; indices; lamps: [x, y, z, r, g, b, cd] each, the colour linear with a
 * luminance of 1, cd its intensity (tower lamps are floodlights: they light the masonry above them and are hidden from the road). bridges: [{ name, centre, radius, near, far: { first, count } in
 * `indices`, lamps: { first, count } in lamps, zone }]; a renderer draws one of near and far. `names`: only these.
 */
export function bridges(frame, geoid, json, names = null) {
  const K = new Sink(), out = [];
  for (const b of json.bridges) {
    if (names && !names.includes(b.name)) continue;
    const place = placer(frame, geoid, b), e = { name: b.name, zone: b.zone }, mark = {}; K.begin(place);
    for (const level of ["near", "far"]) { const first = K.I.length; build(K, b, level === "near"); mark[level] = { first, count: K.I.length - first }; }
    const l0 = K.lamps.length / 7; lamps(K, b);
    const S = [b.deck[0][0], b.deck[b.deck.length - 1][0]], mid = (S[0] + S[1]) / 2; out.push({ ...e, ...mark, lamps: { first: l0, count: K.lamps.length / 7 - l0 }, centre: place.at(mid, 0, 60), radius: Math.hypot((S[1] - S[0]) / 2, 160) });
  }
  return { positions: new Float32Array(K.P), normals: new Float32Array(K.N), colours: new Float32Array(K.C), radii: new Float32Array(K.R), indices: new Uint32Array(K.I), lamps: new Float32Array(K.lamps), bridges: out };
}
