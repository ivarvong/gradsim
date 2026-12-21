// The aircraft modeller's kernel: vectors, curves, and a mesh builder whose primitives are parametric surfaces
// (evaluated, never imported), with trimming along implicit curves, swept rims on the trim's boundary, lathes, tubes,
// bevelled prisms and rounded boxes. Everything is original code for this repository (MIT); no third-party geometry.
//
// FRAME B (every generator works in it): x forward, y up, z right (to the right wing), metres, right-handed,
// origin at the physics model's centre of gravity. Triangles are counter-clockwise seen from the side their normals
// point to.
//
// A VERTEX carries: position, normal, uv (two surface parameters `s, t` of its chart), uvScale (metres of surface per
// unit of s and of t at that vertex, so a shader can lay rivets at a true pitch), material index, ao (filled by the
// bake), chart id (which skin layout the renderer details it with: seams, rivet rows, dished bays; 0 = none).
//
// No DOM, no GPU: runs in node (the bake, the software preview) and in the browser.

// ---- vectors -------------------------------------------------------------------------------------------------------
export const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const mul = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
export const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const len = (a) => Math.hypot(a[0], a[1], a[2]);
export const unit = (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
export const lerp = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
export const mad = (a, b, k) => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
export const mix = (a, b, t) => a + (b - a) * t;
export const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
export const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t); };
export const DEG = Math.PI / 180, IN = 0.0254, FT = 0.3048;
/** Any unit vector perpendicular to d. */
export const perp = (d) => unit(Math.abs(d[1]) < 0.9 ? cross(d, [0, 1, 0]) : cross(d, [1, 0, 0]));
/** A frame { o, x, y, z } (orthonormal, right-handed) from an origin, a z axis and a hint for x. */
export function frame(o, z, xHint = null) {
  const zz = unit(z); let x = xHint ? sub(xHint, mul(zz, dot(xHint, zz))) : perp(zz);
  if (len(x) < 1e-9) x = perp(zz);
  x = unit(x);
  return { o, x, y: cross(zz, x), z: zz };
}
export const toFrame = (f, a) => [f.o[0] + f.x[0] * a[0] + f.y[0] * a[1] + f.z[0] * a[2], f.o[1] + f.x[1] * a[0] + f.y[1] * a[1] + f.z[1] * a[2], f.o[2] + f.x[2] * a[0] + f.y[2] * a[1] + f.z[2] * a[2]];
export const dirFrame = (f, a) => [f.x[0] * a[0] + f.y[0] * a[1] + f.z[0] * a[2], f.x[1] * a[0] + f.y[1] * a[1] + f.z[1] * a[2], f.x[2] * a[0] + f.y[2] * a[1] + f.z[2] * a[2]];
/** Rotate v about unit axis k by angle a (right-handed). */
export function rot(v, k, a) { const c = Math.cos(a), s = Math.sin(a), d = dot(k, v), x = cross(k, v); return [v[0] * c + x[0] * s + k[0] * d * (1 - c), v[1] * c + x[1] * s + k[1] * d * (1 - c), v[2] * c + x[2] * s + k[2] * d * (1 - c)]; }
export const linspace = (a, b, n) => Array.from({ length: n + 1 }, (_, k) => a + (b - a) * k / n);
/** n + 1 values from a to b bunched at both ends (cosine spacing); `bias` 0..1 mixes towards even spacing. */
export const cosspace = (a, b, n, bias = 0) => Array.from({ length: n + 1 }, (_, k) => { const t = k / n, c = (1 - Math.cos(Math.PI * t)) / 2; return a + (b - a) * (c + (t - c) * bias); });
/** Sorted union of parameter lists, values closer than eps merged (to put grid lines exactly on features). */
export function merge(lists, eps = 1e-6) { const all = lists.flat().sort((a, b) => a - b), out = []; for (const v of all) if (!out.length || v - out[out.length - 1] > eps) out.push(v); return out; }
/** Deterministic hash 0..1 of integers (for seeded variation: never Math.random in a generator). */
export function hash(...k) { let h = 2166136261; for (const v of k) { h ^= (v | 0) + 0x9e3779b9 + (h << 6) + (h >>> 2); h = Math.imul(h, 16777619); } h ^= h >>> 15; h = Math.imul(h, 2246822519); h ^= h >>> 13; return (h >>> 0) / 4294967296; }

// ---- curves --------------------------------------------------------------------------------------------------------
/**
 * A smooth function through (xs[k], ys[k]), xs increasing. kind "c2": natural cubic spline (curvature-continuous: use
 * for loft lines whose reflections must not kink); "mono": Fritsch-Carlson monotone cubic (C1, no overshoot: use for
 * dimensions that must not bulge between rows). Returns f(x) with f.d(x) its derivative; clamped outside the range.
 */
export function spline1(xs, ys, kind = "c2") {
  const n = xs.length, m = new Array(n).fill(0);   // slopes
  if (n === 2) m[0] = m[1] = (ys[1] - ys[0]) / (xs[1] - xs[0]);
  else if (kind === "mono") {
    const d = []; for (let k = 0; k + 1 < n; k++) d.push((ys[k + 1] - ys[k]) / (xs[k + 1] - xs[k]));
    for (let k = 0; k < n; k++) m[k] = k === 0 ? d[0] : k === n - 1 ? d[n - 2] : d[k - 1] * d[k] <= 0 ? 0 : (d[k - 1] + d[k]) / 2;
    for (let k = 0; k + 1 < n; k++) {
      if (d[k] === 0) { m[k] = 0; m[k + 1] = 0; continue; }
      const a = m[k] / d[k], b = m[k + 1] / d[k], r = a * a + b * b;
      if (r > 9) { const t = 3 / Math.sqrt(r); m[k] = t * a * d[k]; m[k + 1] = t * b * d[k]; }
    }
  } else {
    // Natural cubic: solve the tridiagonal system for the slopes.
    const a = new Array(n).fill(0), b = new Array(n).fill(0), c = new Array(n).fill(0), r = new Array(n).fill(0);
    for (let k = 1; k + 1 < n; k++) {
      const h0 = xs[k] - xs[k - 1], h1 = xs[k + 1] - xs[k];
      a[k] = h1; b[k] = 2 * (h0 + h1); c[k] = h0;
      r[k] = 3 * (h1 * (ys[k] - ys[k - 1]) / h0 + h0 * (ys[k + 1] - ys[k]) / h1);
    }
    b[0] = 2; c[0] = 1; r[0] = 3 * (ys[1] - ys[0]) / (xs[1] - xs[0]);
    a[n - 1] = 1; b[n - 1] = 2; r[n - 1] = 3 * (ys[n - 1] - ys[n - 2]) / (xs[n - 1] - xs[n - 2]);
    for (let k = 1; k < n; k++) { const w = a[k] / b[k - 1]; b[k] -= w * c[k - 1]; r[k] -= w * r[k - 1]; }
    m[n - 1] = r[n - 1] / b[n - 1];
    for (let k = n - 2; k >= 0; k--) m[k] = (r[k] - c[k] * m[k + 1]) / b[k];
  }
  const seg = (x) => { let k = 0, hi = n - 2; while (k < hi) { const mid = (k + hi + 1) >> 1; if (xs[mid] <= x) k = mid; else hi = mid - 1; } return k; };
  const f = (x) => {
    if (x <= xs[0]) return ys[0]; if (x >= xs[n - 1]) return ys[n - 1];
    const k = seg(x), h = xs[k + 1] - xs[k], t = (x - xs[k]) / h, t2 = t * t, t3 = t2 * t;
    return (2 * t3 - 3 * t2 + 1) * ys[k] + (t3 - 2 * t2 + t) * h * m[k] + (-2 * t3 + 3 * t2) * ys[k + 1] + (t3 - t2) * h * m[k + 1];
  };
  f.d = (x) => {
    if (x <= xs[0] || x >= xs[n - 1]) return 0;
    const k = seg(x), h = xs[k + 1] - xs[k], t = (x - xs[k]) / h, t2 = t * t;
    return ((6 * t2 - 6 * t) * ys[k] + (3 * t2 - 4 * t + 1) * h * m[k] + (-6 * t2 + 6 * t) * ys[k + 1] + (3 * t2 - 2 * t) * h * m[k + 1]) / h;
  };
  return f;
}
/** A table of rows [x, a, b, ...] as one spline per column: returns f(x) -> [a, b, ...]. */
export function splineTable(rows, kind = "c2") {
  const xs = rows.map((r) => r[0]), fs = rows[0].slice(1).map((_, j) => spline1(xs, rows.map((r) => r[j + 1]), Array.isArray(kind) ? kind[j] : kind));
  return (x) => fs.map((f) => f(x));
}
/**
 * A smooth space (or plane) curve through points, parameterised 0..1 by chord length: C2 (natural cubic per
 * coordinate; periodic if `closed`). Returns c(t) -> point with c.d(t) the derivative and c.length (approximate).
 */
export function curve(points, closed = false) {
  const P = closed ? [...points.slice(-2), ...points, ...points.slice(0, 3)] : points, dim = P[0].length;
  const ts = [0]; for (let k = 1; k < P.length; k++) ts.push(ts[k - 1] + Math.max(1e-9, Math.hypot(...P[k].map((v, j) => v - P[k - 1][j]))));
  const fs = Array.from({ length: dim }, (_, j) => spline1(ts, P.map((p) => p[j])));
  const t0 = closed ? ts[2] : 0, t1 = closed ? ts[P.length - 3] : ts[ts.length - 1];
  const c = (t) => fs.map((f) => f(t0 + (t1 - t0) * (closed ? ((t % 1) + 1) % 1 : clamp(t))));
  c.d = (t) => fs.map((f) => f.d(t0 + (t1 - t0) * (closed ? ((t % 1) + 1) % 1 : clamp(t, 1e-6, 1 - 1e-6))) * (t1 - t0));
  Object.defineProperty(c, "length", { value: t1 - t0 });   // (a function's own `length` is read-only to assignment)
  return c;
}
/** Resample a polyline (array of points) to n + 1 points evenly by arc length (n points if closed). */
export function resample(pts, n, closed = false) {
  const P = closed ? [...pts, pts[0]] : pts, L = [0];
  for (let k = 1; k < P.length; k++) L.push(L[k - 1] + Math.hypot(...P[k].map((v, j) => v - P[k - 1][j])));
  const out = []; let k = 0;
  for (let i = 0; i < (closed ? n : n + 1); i++) {
    const s = L[L.length - 1] * i / n;
    while (k + 2 < P.length && L[k + 1] < s) k++;
    const t = (s - L[k]) / Math.max(1e-12, L[k + 1] - L[k]);
    out.push(P[k].map((v, j) => v + (P[k + 1][j] - v) * t));
  }
  return out;
}
/**
 * NACA four-digit section (e.g. naca4(0.02, 0.4, 0.12) = 2412), unit chord, x from the leading edge. The equations
 * are NACA Report 460 (public domain); `closed` uses the -0.1036 trailing-edge coefficient (zero thickness), else the
 * report's -0.1015 (blunt, 0.25 % of chord).
 *   yt(x) half thickness, yc(x) camber, at(x) -> { upper: [x, y], lower: [x, y] } offset perpendicular to the camber line.
 */
export function naca4(m, p, t, closed = false) {
  const a4 = closed ? -0.1036 : -0.1015;
  const yt = (x) => 5 * t * (0.2969 * Math.sqrt(Math.max(0, x)) - 0.1260 * x - 0.3516 * x * x + 0.2843 * x ** 3 + a4 * x ** 4);
  const yc = (x) => (m === 0 ? 0 : x < p ? m / (p * p) * (2 * p * x - x * x) : m / ((1 - p) ** 2) * (1 - 2 * p + 2 * p * x - x * x));
  const dyc = (x) => (m === 0 ? 0 : x < p ? 2 * m / (p * p) * (p - x) : 2 * m / ((1 - p) ** 2) * (p - x));
  const at = (x) => { const th = Math.atan(dyc(x)), h = yt(x), c = yc(x); return { upper: [x - h * Math.sin(th), c + h * Math.cos(th)], lower: [x + h * Math.sin(th), c - h * Math.cos(th)] }; };
  /** The section as one loop parameter w in -1..1: -1 the trailing edge's lower side, 0 the leading edge, +1 the
   *  trailing edge's upper side; x = w^2 (so the nose is finely and smoothly divided). Returns [x, y]. */
  const loop = (w) => { const q = at(w * w); return w >= 0 ? q.upper : q.lower; };
  return { yt, yc, dyc, at, loop };
}

// ---- the mesh ------------------------------------------------------------------------------------------------------
/** A model being built: named parts (each a draw node with its own motion), a material table, skin charts. */
export class Model {
  constructor(materials) {
    this.materials = materials;                        // [{ name, ... }]
    this.M = Object.fromEntries(materials.map((m, k) => [m.name, k]));
    this.parts = new Map();
    this.charts = [{ name: "none", lines: [[], []], features: [] }];   // chart 0: no skin detail
    this.detail = 1;                                   // tessellation multiplier (LODs re-run the generators at < 1)
    this.meta = {};
  }
  /** Material index by name (throws on a name the table lacks: a typo must not become material 0). */
  mat(name) { const k = this.M[name]; if (k === undefined) throw new Error("no material " + name); return k; }
  /** The part `name`, made on first use. opts: { group: "exterior" | "interior", anim, transparent, shadow }. */
  part(name, opts = null) {
    let p = this.parts.get(name);
    if (!p) this.parts.set(name, p = new Part(this, name, opts ?? {}));
    else if (opts) Object.assign(p.opts, opts);
    return p;
  }
  /**
   * A skin chart: the layout of seams, rivet rows and bays a painted or bare skin is detailed with, in that surface's
   * own (s, t) parameters (its vertices' uv). Returns its builder:
   *   .s(pos, o) a line of constant s;  .t(pos, o) a line of constant t.   o = { lo, hi (the range of the other
   *     parameter it runs over; default all), kind: "lap" | "butt" | "rivets" | "double" | "screws" | "hinge" | "none",
   *     pitch (m between fasteners; 0 none), off (m from the line to its fastener row), side (+1 / -1: which side the
   *     upper sheet of a lap and its rivets are on), strength (0..1) }
   *   .feature(o)  o = { kind: "rect" | "disc", at: [s, t], half: [metres along s, metres along t] (disc: radius in
   *     half[0]), r (corner radius, m), line: a line kind as above, pitch }   (an access panel, a cap, a fastener)
   *   .bays(o)  o = { depth (rad of normal tilt at a bay's edge, ~0.006..0.02: oil-canning), seed }
   *   .id  the chart id to pass to a primitive's `chart` option.
   */
  chart(name, o = {}) {
    const found = this.charts.findIndex((c) => c.name === name);
    const c = found >= 0 ? this.charts[found] : { name, lines: [[], []], features: [], bays: { depth: 0.01, seed: this.charts.length }, ...o };
    if (found < 0) this.charts.push(c);
    const id = found >= 0 ? found : this.charts.length - 1;
    const line = (axis) => (pos, opt = {}) => { c.lines[axis].push({ pos, lo: -1e9, hi: 1e9, kind: "rivets", pitch: 0.03, off: 0, side: 1, strength: 1, ...opt }); return api; };
    const api = { id, s: line(0), t: line(1), feature: (f) => { c.features.push({ kind: "rect", r: 0.01, line: "butt", pitch: 0, ...f }); return api; }, bays: (b) => { Object.assign(c.bays, b); return api; }, chart: c };
    return api;
  }
  /** Totals. */
  stats() { let v = 0, t = 0; const per = {}; for (const p of this.parts.values()) { v += p.count; t += p.idx.length / 3; per[p.name] = p.idx.length / 3; } return { vertices: v, triangles: t, parts: this.parts.size, per }; }
}

const CREASE_COS = Math.cos(35 * DEG);

export class Part {
  constructor(model, name, opts) {
    this.model = model; this.name = name; this.opts = { group: "exterior", ...opts };
    this.pos = []; this.nrm = []; this.uv = []; this.ids = []; this.idx = []; this.count = 0;
    this.xf = null;   // an optional frame every primitive's output is carried through (see within())
  }
  /** Run fn with every vertex it adds carried through frame f (a sub-assembly built in its own axes). */
  within(f, fn) { const prev = this.xf; this.xf = prev ? { o: toFrame(prev, f.o), x: dirFrame(prev, f.x), y: dirFrame(prev, f.y), z: dirFrame(prev, f.z) } : f; try { fn(this); } finally { this.xf = prev; } return this; }
  /** One vertex; returns its index. uv = [s, t, metres per s, metres per t]. */
  v(p, n, mat, uv = null, chart = 0) {
    if (this.xf) { p = toFrame(this.xf, p); n = dirFrame(this.xf, n); }
    this.pos.push(p[0], p[1], p[2]); this.nrm.push(n[0], n[1], n[2]);
    if (uv) this.uv.push(uv[0], uv[1], uv[2] ?? 1, uv[3] ?? 1); else this.uv.push(0, 0, 1, 1);
    this.ids.push(mat, 255, chart, 0);
    return this.count++;
  }
  tri(a, b, c) { this.idx.push(a, b, c); }
  quad(a, b, c, d) { this.idx.push(a, b, c, a, c, d); }

  /**
   * A parametric surface p = fn(u, v) sampled on the grid us x vs (arrays of parameter values; put values exactly on
   * features). Normals are the surface's own (central differences of fn in the parameters, independent of the
   * tessellation), pointing along dP/du x dP/dv, or the other way with `flip`.
   * o: { mat: index | (u, v, p, n) -> index,  flip,  chart: id,  uv: (u, v) -> [s, t] (default [u, v]; s must depend
   *      on u only and t on v only for the scales to be right),  eps: step for derivatives (default 1e-4 of each range),
   *      clip: (u, v) -> signed number, the surface is kept where it is > 0 (cut exactly along the zero line, to within
   *        the grid's chord error; make the grid fine near it),
   *      bands: ascending [height, material] pairs. Split the kept face at each Y plane after clipping,
   *        so material changes never create extra openings or interrupt a rim.
   *      other: { part, mat, chart } to emit the clipped-away side into as well (a door, a window pane),
   *      double: true to emit a back face too (thin sheet seen from both sides) }
   * Returns { loops }: the trim boundary as closed or open chains of { p, n, u, v, out } where `out` is the unit
   * vector in the tangent plane pointing from the kept side into the cut-away side (use with rim()).
   */
  surface(fn, us, vs, o = {}) {
    const nu = us.length, nv = vs.length, eu = (o.eps ?? 1e-4) * (us[nu - 1] - us[0] || 1), ev = (o.eps ?? 1e-4) * (vs[nv - 1] - vs[0] || 1);
    const sgn = o.flip ? -1 : 1, uvf = o.uv ?? ((u, v) => [u, v]), chart = o.chart ?? 0;
    const umin = Math.min(us[0], us[nu - 1]), umax = Math.max(us[0], us[nu - 1]), vmin = Math.min(vs[0], vs[nv - 1]), vmax = Math.max(vs[0], vs[nv - 1]);
    const evalAt = (u, v) => {
      const p = fn(u, v);
      const ua = Math.max(umin, u - eu), ub = Math.min(umax, u + eu), va = Math.max(vmin, v - ev), vb = Math.min(vmax, v + ev);
      let du = sub(fn(ub, v), fn(ua, v)), dv = sub(fn(u, vb), fn(u, va));
      let lu = len(du), lv = len(dv);
      // At a pole (a degenerate direction) take the derivative a little way in.
      if (lu < 1e-9 * (ub - ua + 1e-12) || lu < 1e-10) { const v2 = v + (v < (vmin + vmax) / 2 ? 1 : -1) * 20 * ev; du = sub(fn(ub, v2), fn(ua, v2)); lu = 0; }
      if (lv < 1e-9 * (vb - va + 1e-12) || lv < 1e-10) { const u2 = u + (u < (umin + umax) / 2 ? 1 : -1) * 20 * eu; dv = sub(fn(u2, vb), fn(u2, va)); lv = 0; }
      const n = unit(mul(cross(du, dv), sgn));
      const st = uvf(u, v), sa = uvf(ua, va), sb = uvf(ub, vb);
      const ds = Math.abs(sb[0] - sa[0]) || 1, dt = Math.abs(sb[1] - sa[1]) || 1;
      return { p, n, u, v, uv: [st[0], st[1], lu / ds, lv / dt] };
    };
    // Multiple material cuts on the same surface can reuse the sampled positions, normals and UVs.
    const G = o.grid ?? us.map((u) => vs.map((v) => evalAt(u, v)));
    const matOf = typeof o.mat === "function" ? o.mat : () => o.mat ?? 0;
    const emitTo = (part, matf, ch) => { const cache = new Map(); return (q) => { let k = cache.get(q); if (k === undefined) { k = part.v(q.p, q.n, matf(q.u, q.v, q.p, q.n), q.uv, ch); cache.set(q, k); } return k; }; };
    const keep = emitTo(this, matOf, chart);
    const oth = o.other ? emitTo(o.other.part, typeof o.other.mat === "function" ? o.other.mat : () => o.other.mat ?? 0, o.other.chart ?? chart) : null;
    const back = o.double ? (() => { const cache = new Map(); return (q) => { let k = cache.get(q); if (k === undefined) { k = this.v(q.p, mul(q.n, -1), matOf(q.u, q.v, q.p, q.n), q.uv, chart); cache.set(q, k); } return k; }; })() : null;
    const out3 = (part, e, a, b, c) => { if (sgn > 0) part.tri(e(a), e(b), e(c)); else part.tri(e(a), e(c), e(b)); };
    const bands = o.bands?.map(([y, mat]) => ({ y, emit: emitTo(this, () => mat, chart) }));
    const layered = (a, b, c, i = 0, emit = keep) => {
      if (i === bands.length) return out3(this, emit, a, b, c);
      const { y, emit: upper } = bands[i];
      if (Math.max(a.p[1], b.p[1], c.p[1]) <= y) return out3(this, emit, a, b, c);
      if (Math.min(a.p[1], b.p[1], c.p[1]) >= y) return layered(a, b, c, i + 1, upper);
      const lo = [], hi = [];
      for (const [v, w] of [[a, b], [b, c], [c, a]]) {
        const dv = v.p[1] - y, dw = w.p[1] - y;
        if (dv <= 0) lo.push(v);
        if (dv >= 0) hi.push(v);
        if (dv * dw >= 0) continue;
        const t = dv / (dv - dw);
        const q = { p: lerp(v.p, w.p, t), n: unit(lerp(v.n, w.n, t)),
          u: mix(v.u, w.u, t), v: mix(v.v, w.v, t), uv: v.uv.map((x, j) => mix(x, w.uv[j], t)) };
        lo.push(q); hi.push(q);
      }
      for (let k = 2; k < lo.length; k++) out3(this, emit, lo[0], lo[k - 1], lo[k]);
      for (let k = 2; k < hi.length; k++) layered(hi[0], hi[k - 1], hi[k], i + 1, upper);
    };
    const emitTri = (side, a, b, c) => {
      if (side > 0) {
        if (bands) layered(a, b, c); else out3(this, keep, a, b, c);
        if (back) { if (sgn > 0) this.tri(back(a), back(c), back(b)); else this.tri(back(a), back(b), back(c)); }
      }
      else if (oth) out3(o.other.part, oth, a, b, c);
    };
    const segs = [];
    if (!o.clip) {
      for (let i = 0; i + 1 < nu; i++) for (let j = 0; j + 1 < nv; j++) { const a = G[i][j], b = G[i + 1][j], c = G[i + 1][j + 1], d = G[i][j + 1]; emitTri(1, a, b, c); emitTri(1, a, c, d); }
      return { loops: [], grid: G };
    }
    const D = G.map((row) => row.map(o.gridClip ?? ((q) => o.clip(q.u, q.v))));
    const edge = new Map();
    const crossing = (i0, j0, i1, j1) => {
      const key = i0 < i1 || (i0 === i1 && j0 < j1) ? `${i0},${j0},${i1},${j1}` : `${i1},${j1},${i0},${j0}`;
      let q = edge.get(key); if (q) return q;
      let a = G[i0][j0], b = G[i1][j1], da = D[i0][j0], db = D[i1][j1];
      let ua = a.u, va = a.v, ub = b.u, vb = b.v, um = 0, vm = 0;
      for (let k = 0; k < 14; k++) {
        const t = clamp(da / (da - db), 0.02, 0.98); um = ua + (ub - ua) * t; vm = va + (vb - va) * t;
        const dm = o.clip(um, vm);
        if ((dm > 0) === (da > 0)) { ua = um; va = vm; da = dm; } else { ub = um; vb = vm; db = dm; }
        if (Math.abs(dm) < 1e-7) break;
      }
      q = evalAt(um, vm); edge.set(key, q); return q;
    };
    const tri = (A, B, C) => {
      // A, B, C: [i, j] grid indices. Split by the sign of D.
      const P = [A, B, C], d = P.map(([i, j]) => D[i][j]), s = d.map((x) => x > 0), n = s.filter(Boolean).length, g = (k) => G[P[k][0]][P[k][1]];
      if (n === 3) { emitTri(1, g(0), g(1), g(2)); return; }
      if (n === 0) { emitTri(-1, g(0), g(1), g(2)); return; }
      // Rotate so vertex 0 is the odd one out.
      const odd = s.findIndex((x) => x === (n === 1)), k0 = odd, k1 = (odd + 1) % 3, k2 = (odd + 2) % 3;
      const e1 = crossing(...P[k0], ...P[k1]), e2 = crossing(...P[k0], ...P[k2]);
      const sideOdd = n === 1 ? 1 : -1;
      emitTri(sideOdd, g(k0), e1, e2);
      emitTri(-sideOdd, e1, g(k1), g(k2)); emitTri(-sideOdd, e1, g(k2), e2);
      // Boundary segment, oriented with the kept side on its left seen from outside (along the normal).
      segs.push(sideOdd > 0 ? [e1, e2, g(k0)] : [e2, e1, g(k1)]);
    };
    for (let i = 0; i + 1 < nu; i++) for (let j = 0; j + 1 < nv; j++) { tri([i, j], [i + 1, j], [i + 1, j + 1]); tri([i, j], [i + 1, j + 1], [i, j + 1]); }
    return { loops: chain(segs, sgn), grid: G };
  }

  /**
   * Sweep a profile along a loop from surface(): at each loop point the profile's [a, b] is placed at
   * p + out * a + n * b (a: in the tangent plane, away from the kept skin, into the opening; b: along the surface's
   * normal, outwards). The profile is a polyline; corners sharper than 35 degrees are hard edges. The swept surface
   * faces to the LEFT of the profile's direction of travel seen with `out` to the right and `n` up, i.e. a profile
   * drawn from the skin's edge going into the opening and then down (inwards) faces the opening: [[0,0],[0,-0.02]].
   * o: { mat, flipOut (use -out: build on the kept side instead), flip, closed (override the loop's own), uvScale }.
   */
  rim(loop, profile, o = {}) {
    const pts = loop.pts, n = pts.length, closed = o.closed ?? loop.closed, so = o.flipOut ? -1 : 1;
    const rows = pts.map((q) => profileRows(profile).map((r) => ({ p: add(q.p, add(mul(q.out, r.a * so), mul(q.n, r.b))), n: unit(add(mul(q.out, r.na * so), mul(q.n, r.nb))), k: r.k })));
    const m = rows[0].length, mat = o.mat ?? 0;
    const ix = rows.map((row) => row.map((r) => this.v(r.p, o.flip ? mul(r.n, -1) : r.n, mat)));
    // Which way the loop runs round its opening decides the winding: `out` is either t x n or its opposite, the same all round.
    const hand = dot(cross(pts[0].t, pts[0].n), pts[0].out) > 0 ? 1 : -1;
    const flip = (hand * so > 0) !== !!o.flip;
    for (let i = 0; i < (closed ? n : n - 1); i++) {
      const i2 = (i + 1) % n;
      for (let j = 0; j + 1 < m; j++) {
        if (rows[0][j].k !== rows[0][j + 1].k) continue;   // a hard corner: the two rows are the same point, no face between
        if (flip) this.quad(ix[i][j], ix[i][j + 1], ix[i2][j + 1], ix[i2][j]); else this.quad(ix[i][j], ix[i2][j], ix[i2][j + 1], ix[i][j + 1]);
      }
    }
    return this;
  }

  /**
   * A surface of revolution: profile [[r, h], ...] (radius from the axis, height along it) turned about the line
   * through `origin` along `axis`, `segs` steps over `arc` radians (default all round) from the direction `ref`.
   * Faces outward when the profile runs with increasing h at positive r (flip otherwise). Corners in the profile
   * sharper than 35 degrees are hard edges.
   */
  lathe(profile, o = {}) {
    const f = frame(o.origin ?? [0, 0, 0], o.axis ?? [0, 1, 0], o.ref ?? null), segs = Math.max(3, Math.round((o.segs ?? 32) * (o.lod === false ? 1 : Math.sqrt(this.model.detail)))), arc = o.arc ?? 2 * Math.PI, full = Math.abs(arc - 2 * Math.PI) < 1e-9;
    const R = profileRows(profile), mat = o.mat ?? 0, a0 = o.start ?? 0, sg = o.flip ? -1 : 1;
    const cols = [];
    for (let i = 0; i <= segs; i++) {
      const a = a0 + arc * i / segs, c = Math.cos(a), s = Math.sin(a);
      cols.push(R.map((r) => this.v(toFrame(f, [r.a * c, r.a * s, r.b]), mul(dirFrame(f, [-r.na * c, -r.na * s, -r.nb]), sg), typeof mat === "function" ? mat(r, a) : mat, [a, r.s, Math.max(r.a, 1e-4), 1], o.chart ?? 0)));
    }
    for (let i = 0; i < segs; i++) for (let j = 0; j + 1 < R.length; j++) {
      if (R[j].k !== R[j + 1].k) continue;
      if (R[j].a < 1e-9 && R[j + 1].a < 1e-9) continue;
      if (sg > 0) this.quad(cols[i][j], cols[i + 1][j], cols[i + 1][j + 1], cols[i][j + 1]); else this.quad(cols[i][j], cols[i][j + 1], cols[i + 1][j + 1], cols[i + 1][j]);
    }
    void full;
    return this;
  }

  /**
   * A tube along a path (points; smooth it first with curve() if it bends), radius r (number or (t 0..1, k) ->
   * number or [rx, ry] for an elliptic or streamlined section), `segs` round. caps: "flat" | "round" | "none".
   * o.up: a hint vector fixing the section's orientation (its local y) for non-circular sections.
   * o.section: (angle) -> [x, y] unit section instead of a circle (e.g. a streamline strut section).
   */
  tube(path, r, o = {}) {
    const n = path.length, segs = Math.max(3, Math.round((o.segs ?? 16) * (o.lod === false ? 1 : Math.sqrt(this.model.detail)))), mat = o.mat ?? 0, caps = o.caps ?? "flat";
    const rad = (k) => { const v = typeof r === "function" ? r(k / (n - 1), k) : r; return Array.isArray(v) ? v : [v, v]; };
    const sec = o.section ?? ((a) => [Math.cos(a), Math.sin(a)]);
    // Parallel-transported frames.
    const T = path.map((_, k) => unit(sub(path[Math.min(n - 1, k + 1)], path[Math.max(0, k - 1)])));
    let x = o.up ? unit(sub(o.up, mul(T[0], dot(o.up, T[0])))) : perp(T[0]);
    const F = [];
    for (let k = 0; k < n; k++) { x = unit(sub(x, mul(T[k], dot(x, T[k])))); if (o.up) { const h = sub(o.up, mul(T[k], dot(o.up, T[k]))); if (len(h) > 1e-6) x = unit(h); } F.push({ o: path[k], x: cross(x, T[k]), y: x, z: T[k] }); }
    let L = 0; const rings = [];
    for (let k = 0; k < n; k++) {
      if (k) L += len(sub(path[k], path[k - 1]));
      const [rx, ry] = rad(k), [rx2, ry2] = rad(Math.min(n - 1, k + 1)), [rx0, ry0] = rad(Math.max(0, k - 1));
      const dl = len(sub(path[Math.min(n - 1, k + 1)], path[Math.max(0, k - 1)])) || 1, slope = ((rx2 + ry2) - (rx0 + ry0)) / 2 / dl;
      const ring = [];
      for (let i = 0; i <= segs; i++) {
        const a = 2 * Math.PI * i / segs, [cx, cy] = sec(a), [c2x, c2y] = sec(a + 1e-3), [c0x, c0y] = sec(a - 1e-3);
        // Normal of the section curve (scaled ellipse): perpendicular to its tangent, leaning with the taper.
        const tx = (c2x - c0x) * rx, ty = (c2y - c0y) * ry, nl = Math.hypot(tx, ty) || 1;
        const nn = unit([ty / nl, -tx / nl, -slope]);
        ring.push(this.v(toFrame(F[k], [cx * rx, cy * ry, 0]), dirFrame(F[k], nn), mat, [L, a, 1, (rx + ry) / 2], o.chart ?? 0));
      }
      rings.push(ring);
    }
    for (let k = 0; k + 1 < n; k++) for (let i = 0; i < segs; i++) this.quad(rings[k][i], rings[k][i + 1], rings[k + 1][i + 1], rings[k + 1][i]);
    if (caps !== "none") for (const end of [0, n - 1]) {
      const s = end ? 1 : -1, f = { o: F[end].o, x: F[end].x, y: F[end].y, z: mul(F[end].z, s) }, [rx, ry] = rad(end);
      const steps = caps === "round" ? 5 : 1, prev = [];
      for (let j = 0; j <= steps; j++) {
        const b = (Math.PI / 2) * j / steps, cr = caps === "round" ? Math.cos(b) : 1 - j, cz = caps === "round" ? Math.sin(b) * Math.min(rx, ry) : 0, ring = [];
        for (let i = 0; i <= segs; i++) { const a = 2 * Math.PI * i / segs, [cx, cy] = sec(a); ring.push(this.v(toFrame(f, [cx * rx * cr, cy * ry * cr, cz]), dirFrame(f, caps === "round" ? unit([cx * Math.cos(b), cy * Math.cos(b), Math.sin(b) + 1e-6]) : [0, 0, 1]), o.capMat ?? mat)); }
        prev.push(ring);
      }
      for (let j = 0; j < steps; j++) for (let i = 0; i < segs; i++) { if (s > 0) this.quad(prev[j][i], prev[j][i + 1], prev[j + 1][i + 1], prev[j + 1][i]); else this.quad(prev[j][i], prev[j + 1][i], prev[j + 1][i + 1], prev[j][i + 1]); }
    }
    return this;
  }

  /**
   * A prism: a closed outline [[x, y], ...] (counter-clockwise seen from +z of frame f) extruded from z = z0 to z1,
   * with its top and bottom edges bevelled by `bevel` metres (rounded in `bevelSegs` steps) and both ends capped.
   * Outline corners sharper than 35 degrees are hard edges unless `smoothOutline`. o: { frame, z0, z1, bevel, mat,
   * capMat, top: false / bottom: false to leave an end open }.
   */
  prism(outline, o = {}) {
    const f = o.frame ?? { o: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] }, z0 = o.z0 ?? 0, z1 = o.z1 ?? 0.01, bv = Math.min(o.bevel ?? 0, (z1 - z0) / 2 - 1e-6), bs = bv > 0 ? (o.bevelSegs ?? 3) : 0;
    const mat = o.mat ?? 0, capMat = o.capMat ?? mat, n = outline.length;
    // Outline normals (outward for a counter-clockwise outline), split at creases.
    const en = outline.map((p, k) => { const q = outline[(k + 1) % n], dx = q[0] - p[0], dy = q[1] - p[1], l = Math.hypot(dx, dy) || 1; return [dy / l, -dx / l]; });
    const vn = outline.map((_, k) => { const a = en[(k + n - 1) % n], b = en[k]; if (!o.smoothOutline && a[0] * b[0] + a[1] * b[1] < CREASE_COS) return [a, b]; const m = unit([a[0] + b[0], a[1] + b[1], 0]); return [[m[0], m[1]], [m[0], m[1]]]; });
    // The mitred inset direction at each vertex (for the bevel).
    const miter = outline.map((_, k) => { const a = en[(k + n - 1) % n], b = en[k], m = [a[0] + b[0], a[1] + b[1]], d = 1 + a[0] * b[0] + a[1] * b[1]; return d < 1e-6 ? [0, 0] : [m[0] / d, m[1] / d]; });
    // Side profile: (inset, z, normal out, normal z).
    const prof = [];
    for (let j = 0; j <= bs; j++) { const a = (Math.PI / 2) * (bs ? j / bs : 1); if (bs) prof.push([bv * (1 - Math.sin(a)), z0 + bv * (1 - Math.cos(a)), Math.sin(a), -Math.cos(a)]); }
    if (!bs) prof.push([0, z0, 1, 0]);
    for (let j = bs; j >= 0; j--) { const a = (Math.PI / 2) * (bs ? j / bs : 1); if (bs) prof.push([bv * (1 - Math.sin(a)), z1 - bv * (1 - Math.cos(a)), Math.sin(a), Math.cos(a)]); }
    if (!bs) prof.push([0, z1, 1, 0]);
    const at = (k, inset, z) => toFrame(f, [outline[k][0] - miter[k][0] * inset, outline[k][1] - miter[k][1] * inset, z]);
    for (let k = 0; k < n; k++) {
      const k2 = (k + 1) % n, na = vn[k][1], nb = vn[k2][0];
      const A = prof.map(([ins, z, no, nz]) => this.v(at(k, ins, z), dirFrame(f, unit([na[0] * no, na[1] * no, nz])), mat));
      const B = prof.map(([ins, z, no, nz]) => this.v(at(k2, ins, z), dirFrame(f, unit([nb[0] * no, nb[1] * no, nz])), mat));
      for (let j = 0; j + 1 < prof.length; j++) this.quad(A[j], B[j], B[j + 1], A[j + 1]);
    }
    const tris = earclip(outline);
    for (const [z, s, on] of [[z1, 1, o.top !== false], [z0, -1, o.bottom !== false]]) {
      if (!on) continue;
      const ix = outline.map((_, k) => this.v(at(k, bv, z), dirFrame(f, [0, 0, s]), capMat, [outline[k][0], outline[k][1], 1, 1]));
      for (const [a, b, c] of tris) { if (s > 0) this.tri(ix[a], ix[b], ix[c]); else this.tri(ix[a], ix[c], ix[b]); }
    }
    return this;
  }

  /** A box with rounded edges and corners: centre c, half extents h, edge radius r, in frame axes (o.frame, optional). */
  rbox(c, h, r = 0.002, o = {}) {
    const f = o.frame ? { ...o.frame, o: toFrame(o.frame, c) } : { o: c, x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] }, mat = o.mat ?? 0, seg = o.segs ?? 3;
    r = Math.min(r, h[0], h[1], h[2]);
    const cuts = (hh) => { const a = [-hh]; for (let k = 1; k <= seg; k++) a.push(-hh + r * (1 - Math.cos(Math.PI / 2 * k / seg))); const b = a.map((v) => -v).reverse(); return r >= hh - 1e-9 ? [...a.slice(0, -1), ...b] : [...a, ...b]; };
    for (let ax = 0; ax < 3; ax++) for (const s of [-1, 1]) {
      const a1 = (ax + 1) % 3, a2 = (ax + 2) % 3, U = cuts(h[a1]), W = cuts(h[a2]);
      const ix = U.map((u) => W.map((w) => {
        const p = [0, 0, 0]; p[ax] = s * h[ax]; p[a1] = u; p[a2] = w;
        const q = p.map((v, k) => clamp(v, -(h[k] - r), h[k] - r)), d = sub(p, q), l = len(d), nn = l > 1e-9 ? mul(d, 1 / l) : (() => { const e = [0, 0, 0]; e[ax] = s; return e; })();
        // Faces of the cube are projected onto the rounded shape: the point is q + nn * r.
        return this.v(toFrame(f, add(q, mul(nn, r))), dirFrame(f, nn), mat, [u, w, 1, 1]);
      }));
      for (let i = 0; i + 1 < U.length; i++) for (let j = 0; j + 1 < W.length; j++) { if (s > 0) this.quad(ix[i][j], ix[i + 1][j], ix[i + 1][j + 1], ix[i][j + 1]); else this.quad(ix[i][j], ix[i][j + 1], ix[i + 1][j + 1], ix[i + 1][j]); }
    }
    return this;
  }

  /** An ellipsoid: centre c, radii r = [rx, ry, rz] in frame axes. */
  ellipsoid(c, r, o = {}) {
    const f = o.frame ? { ...o.frame, o: toFrame(o.frame, c) } : { o: c, x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] }, n = o.segs ?? 24, m = Math.max(4, n >> 1), mat = o.mat ?? 0;
    const ix = [];
    for (let j = 0; j <= m; j++) { const b = Math.PI * j / m - Math.PI / 2, row = []; for (let i = 0; i <= n; i++) { const a = 2 * Math.PI * i / n, d = [Math.cos(b) * Math.cos(a), Math.sin(b), Math.cos(b) * Math.sin(a)]; row.push(this.v(toFrame(f, [d[0] * r[0], d[1] * r[1], d[2] * r[2]]), dirFrame(f, unit([d[0] / r[0], d[1] / r[1], d[2] / r[2]])), mat)); } ix.push(row); }
    for (let j = 0; j < m; j++) for (let i = 0; i < n; i++) this.quad(ix[j][i], ix[j + 1][i], ix[j + 1][i + 1], ix[j][i + 1]);
    return this;
  }

  /** A flat polygon (points in space, counter-clockwise seen from its normal n), triangulated; one material. */
  polygon(pts, n, mat, o = {}) {
    const f = frame(pts[0], n, sub(pts[1], pts[0])), flat = pts.map((p) => { const d = sub(p, f.o); return [dot(d, f.x), dot(d, f.y)]; });
    const ix = pts.map((p, k) => this.v(p, n, mat, [flat[k][0], flat[k][1], 1, 1], o.chart ?? 0));
    for (const [a, b, c] of earclip(flat)) this.tri(ix[a], ix[b], ix[c]);
    if (o.double) { const jx = pts.map((p, k) => this.v(p, mul(n, -1), o.backMat ?? mat, [flat[k][0], flat[k][1], 1, 1])); for (const [a, b, c] of earclip(flat)) this.tri(jx[a], jx[c], jx[b]); }
    return this;
  }

  /** Copy another part's geometry into this one through an optional point map `fp` and direction map `fn` (mirror: pass
   *  o.mirror = true with maps that reflect, and the winding is reversed). */
  copy(src, fp = (p) => p, fn = (n) => n, o = {}) {
    const base = this.count;
    for (let k = 0; k < src.count; k++) {
      const p = fp([src.pos[k * 3], src.pos[k * 3 + 1], src.pos[k * 3 + 2]]), n = fn([src.nrm[k * 3], src.nrm[k * 3 + 1], src.nrm[k * 3 + 2]]);
      this.pos.push(...p); this.nrm.push(...n); this.uv.push(src.uv[k * 4], src.uv[k * 4 + 1], src.uv[k * 4 + 2], src.uv[k * 4 + 3]);
      this.ids.push(o.mat ? o.mat(src.ids[k * 4]) : src.ids[k * 4], src.ids[k * 4 + 1], o.chart ? o.chart(src.ids[k * 4 + 2]) : src.ids[k * 4 + 2], src.ids[k * 4 + 3]); this.count++;
    }
    for (let k = 0; k < src.idx.length; k += 3) { if (o.mirror) this.idx.push(base + src.idx[k], base + src.idx[k + 2], base + src.idx[k + 1]); else this.idx.push(base + src.idx[k], base + src.idx[k + 1], base + src.idx[k + 2]); }
    return this;
  }
}
/** Mirror in the aircraft's plane of symmetry (z -> -z). */
export const mirrorZ = (p) => [p[0], p[1], -p[2]];

/** A profile polyline [[a, b], ...] as rows with normals (left of travel), hard corners split: [{ a, b, na, nb, s, k }]
 *  (s: length along; k: smoothing group, changes at a hard corner). */
function profileRows(profile) {
  const n = profile.length, seg = [];
  for (let k = 0; k + 1 < n; k++) { const dx = profile[k + 1][0] - profile[k][0], dy = profile[k + 1][1] - profile[k][1], l = Math.hypot(dx, dy) || 1; seg.push([-dy / l, dx / l, l]); }
  const out = []; let s = 0, g = 0;
  for (let k = 0; k < n; k++) {
    const a = seg[Math.max(0, k - 1)], b = seg[Math.min(n - 2, k)];
    if (k > 0) s += seg[k - 1][2];
    if (k > 0 && k < n - 1 && a[0] * b[0] + a[1] * b[1] < CREASE_COS) {
      out.push({ a: profile[k][0], b: profile[k][1], na: a[0], nb: a[1], s, k: g }); g++;
      out.push({ a: profile[k][0], b: profile[k][1], na: b[0], nb: b[1], s, k: g });
    } else { const m = unit([a[0] + b[0], a[1] + b[1], 0]); out.push({ a: profile[k][0], b: profile[k][1], na: m[0], nb: m[1], s, k: g }); }
  }
  return out;
}
/** An arc as profile points: centre [ca, cb], radius r, from angle a0 to a1 (radians, [cos, sin] in [a, b]), n steps. */
export const arc2 = (c, r, a0, a1, n = 6) => Array.from({ length: n + 1 }, (_, k) => { const a = a0 + (a1 - a0) * k / n; return [c[0] + r * Math.cos(a), c[1] + r * Math.sin(a)]; });
/** A rounded rectangle outline, counter-clockwise: half extents hx, hy, corner radius r, n steps per corner. */
export function roundRect(hx, hy, r, n = 6, c = [0, 0]) {
  r = Math.min(r, hx, hy); const out = [];
  for (const [sx, sy, a0] of [[1, -1, -Math.PI / 2], [1, 1, 0], [-1, 1, Math.PI / 2], [-1, -1, Math.PI]]) for (let k = 0; k <= n; k++) { const a = a0 + (Math.PI / 2) * k / n; out.push([c[0] + sx * (hx - r) + r * Math.cos(a), c[1] + sy * (hy - r) + r * Math.sin(a)]); }
  return out;
}
/** A circle outline, counter-clockwise. */
export const circle = (r, n = 24, c = [0, 0]) => Array.from({ length: n }, (_, k) => [c[0] + r * Math.cos(2 * Math.PI * k / n), c[1] + r * Math.sin(2 * Math.PI * k / n)]);
/** Signed distance to a rounded rectangle about the origin (negative inside). */
export function sdRoundRect(x, y, hx, hy, r) { const qx = Math.abs(x) - hx + r, qy = Math.abs(y) - hy + r; return Math.min(Math.max(qx, qy), 0) + Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) - r; }
/** Signed distance to a convex or simple polygon [[x, y], ...] with its corners rounded by r (negative inside). */
export function sdPolygon(x, y, poly, r = 0) {
  let d = Infinity, inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const ex = poly[j][0] - poly[i][0], ey = poly[j][1] - poly[i][1], wx = x - poly[i][0], wy = y - poly[i][1];
    const t = clamp((wx * ex + wy * ey) / (ex * ex + ey * ey)), bx = wx - ex * t, by = wy - ey * t;
    d = Math.min(d, bx * bx + by * by);
    if ((poly[i][1] > y) !== (poly[j][1] > y) && x < (poly[j][0] - poly[i][0]) * (y - poly[i][1]) / (poly[j][1] - poly[i][1]) + poly[i][0]) inside = !inside;
  }
  return (inside ? -1 : 1) * Math.sqrt(d) - r;
}
/** Inset a polygon by r and report the distance to that, plus r: a polygon whose corners are rounded with radius r
 *  while its straight edges stay where they are. */
export function sdRoundPolygon(x, y, poly, r) { return sdPolygon(x, y, insetPolygon(poly, r), r); }
const insetCache = new WeakMap();
function insetPolygon(poly, r) {
  let c = insetCache.get(poly); if (c && c.r === r) return c.out;
  const n = poly.length; let area = 0; for (let i = 0; i < n; i++) { const a = poly[i], b = poly[(i + 1) % n]; area += a[0] * b[1] - b[0] * a[1]; }
  const sg = area > 0 ? 1 : -1;
  const en = poly.map((p, k) => { const q = poly[(k + 1) % n], dx = q[0] - p[0], dy = q[1] - p[1], l = Math.hypot(dx, dy) || 1; return [-dy / l * sg, dx / l * sg]; });   // inward normals
  const out = poly.map((p, k) => { const a = en[(k + n - 1) % n], b = en[k], d = 1 + a[0] * b[0] + a[1] * b[1]; return [p[0] + (a[0] + b[0]) / d * r, p[1] + (a[1] + b[1]) / d * r]; });
  insetCache.set(poly, { r, out }); return out;
}

/**
 * Arc-length parameterisation of a plane or space curve c(tau), tau in [t0, t1]: returns { length, at(f) -> tau for
 * the fraction f (0..1) of the length, frac(tau) -> f }. n samples (chord sums).
 */
export function arcParam(c, t0, t1, n = 256) {
  const T = new Float64Array(n + 1), L = new Float64Array(n + 1); let prev = c(t0);
  T[0] = t0;
  for (let k = 1; k <= n; k++) {
    T[k] = t0 + (t1 - t0) * k / n;
    const p = c(T[k]);
    // The fuselage section tables alone sample millions of plane chords.
    // Keep the chord lengths identical without allocating a delta per sample.
    const d = p.length === 2 && Array.isArray(p)
      ? Math.hypot(p[0] - prev[0], p[1] - prev[1])
      : Math.hypot(...p.map((v, j) => v - prev[j]));
    L[k] = L[k - 1] + d;
    prev = p;
  }
  const length = L[n];
  const at = (f) => { const s = clamp(f) * length; let a = 0, b = n; while (b - a > 1) { const m = (a + b) >> 1; if (L[m] <= s) a = m; else b = m; } const d = L[b] - L[a]; return T[a] + (T[b] - T[a]) * (d > 0 ? (s - L[a]) / d : 0); };
  const frac = (tau) => { const x = clamp((tau - t0) / (t1 - t0)) * n, a = Math.min(n - 1, Math.floor(x)); return (L[a] + (L[a + 1] - L[a]) * (x - a)) / (length || 1); };
  return { length, at, frac };
}
/** Smooth intersection of half-spaces for trim outlines: ds are signed distances (negative inside each); the result is
 *  negative inside all of them, with the corners where they meet rounded to radius r. */
export function sdAll(ds, r = 0) { let m = -Infinity, s = 0; for (const d of ds) { const q = d + r; if (q > m) m = q; if (q > 0) s += q * q; } return Math.min(m, 0) + Math.sqrt(s) - r; }

/** Chain boundary segments [[a, b], ...] (shared endpoint objects) into loops: [{ pts: [{ p, n, u, v, out }], closed }]. */
function chain(segs, sgn) {
  const next = new Map(), prev = new Map(), ref = new Map();
  for (const [a, b, kept] of segs) { next.set(a, b); prev.set(b, a); ref.set(a, kept); ref.set(b, kept); }
  const seen = new Set(), loops = [];
  for (const [a0] of segs) {
    if (seen.has(a0)) continue;
    let start = a0; const guard = new Set();
    while (prev.has(start) && !guard.has(start)) { guard.add(start); start = prev.get(start); if (start === a0) break; }
    const pts = []; let q = start, closed = false;
    while (q && !seen.has(q)) { seen.add(q); pts.push(q); q = next.get(q); if (q === start) { closed = true; break; } }
    if (pts.length < 2) continue;
    const n = pts.length;
    const out = pts.map((pt, k) => {
      const a = pts[closed ? (k + n - 1) % n : Math.max(0, k - 1)], b = pts[closed ? (k + 1) % n : Math.min(n - 1, k + 1)];
      const t = unit(sub(b.p, a.p));
      // Kept side is on the left of travel seen from outside: out = t x n (right of travel), for an unflipped surface.
      // out: in the tangent plane, across the boundary, away from the kept side (decided by a kept vertex nearby).
      const out = unit(cross(t, pt.n)), kp = ref.get(pt);
      return { p: pt.p, n: pt.n, u: pt.u, v: pt.v, t, out, vote: kp ? dot(out, sub(kp.p, pt.p)) : 0 };
    });
    void sgn;
    // One decision for the whole loop (a point's own kept neighbour can lie almost along the boundary): t x n points
    // into the kept side if the votes say so, and is then turned round everywhere.
    let vote = 0; for (const q of out) vote += q.vote;
    if (vote > 0) for (const q of out) q.out = mul(q.out, -1);
    loops.push({ pts: out, closed });
  }
  return loops;
}

/** Ear clipping of a simple polygon [[x, y], ...] (either winding): triangles as index triples, counter-clockwise. */
export function earclip(poly) {
  const n = poly.length; if (n < 3) return [];
  let area = 0; for (let i = 0; i < n; i++) { const a = poly[i], b = poly[(i + 1) % n]; area += a[0] * b[1] - b[0] * a[1]; }
  const idx = Array.from({ length: n }, (_, k) => k); if (area < 0) idx.reverse();
  const cr = (a, b, c) => (poly[b][0] - poly[a][0]) * (poly[c][1] - poly[a][1]) - (poly[b][1] - poly[a][1]) * (poly[c][0] - poly[a][0]);
  const inTri = (p, a, b, c) => cr(a, b, p) > 1e-14 && cr(b, c, p) > 1e-14 && cr(c, a, p) > 1e-14;
  const out = []; let guard = 0;
  while (idx.length > 3 && guard++ < 100000) {
    let cut = false;
    for (let i = 0; i < idx.length; i++) {
      const a = idx[(i + idx.length - 1) % idx.length], b = idx[i], c = idx[(i + 1) % idx.length];
      if (cr(a, b, c) <= 1e-14) continue;
      let ok = true; for (const p of idx) if (p !== a && p !== b && p !== c && inTri(p, a, b, c)) { ok = false; break; }
      if (!ok) continue;
      out.push([a, b, c]); idx.splice(i, 1); cut = true; break;
    }
    if (!cut) { idx.splice(0, 1); }   // degenerate: drop a vertex and go on
  }
  if (idx.length === 3) out.push([idx[0], idx[1], idx[2]]);
  return out;
}

/**
 * Finish a model: typed arrays per part.
 *   { name, group, anim, transparent, positions, normals, uvs (4 per vertex), ids (4 bytes per vertex: material, ao,
 *     chart, spare), indices, bounds }
 */
export function finish(model) {
  const parts = [];
  for (const p of model.parts.values()) {
    if (!p.count) continue;
    const positions = new Float32Array(p.pos), min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < positions.length; i++) { const k = i % 3; if (positions[i] < min[k]) min[k] = positions[i]; if (positions[i] > max[k]) max[k] = positions[i]; }
    parts.push({ name: p.name, ...p.opts, positions, normals: new Float32Array(p.nrm), uvs: new Float32Array(p.uv), ids: new Uint8Array(p.ids), indices: new Uint32Array(p.idx), bounds: { min, max } });
  }
  return parts;
}
