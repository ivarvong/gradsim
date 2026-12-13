// Helpers shared by gear.js, prop.js, engine.js and fittings.js: small hardware and oriented surfaces.
import { add, sub, mul, mad, dot, cross, unit, frame, circle } from "../geom/kernel.js";
import { skin, skinNormal } from "./lines.js";

/** A count scaled with the model's detail (tessellation goes with its square root). */
export const seg = (model, n, min = 3) => Math.max(min, Math.round(n * Math.sqrt(model.detail)));

/**
 * part.surface() with its facing decided by a point known to be inside the shape (`inside`: a point or (u, v) ->
 * point): the surface faces away from it, or towards it with o.inward (the inside of a shell).
 */
export function surf(part, fn, us, vs, o, inside) {
  let vote = 0;
  const pick = (a, f) => a[Math.min(a.length - 1, Math.max(0, Math.round((a.length - 1) * f)))];
  for (const fu of [0.23, 0.5, 0.71]) for (const fv of [0.13, 0.37, 0.61, 0.87]) {
    const u = pick(us, fu), v = pick(vs, fv), eu = 1e-4 * (us[us.length - 1] - us[0]), ev = 1e-4 * (vs[vs.length - 1] - vs[0]);
    const p = fn(u, v), n = cross(sub(fn(u + eu, v), fn(u - eu, v)), sub(fn(u, v + ev), fn(u, v - ev)));
    const c = typeof inside === "function" ? inside(u, v) : inside;
    const d = dot(unit(n), unit(sub(p, c)));
    if (Number.isFinite(d)) vote += d;
  }
  const flip = (vote < 0) !== !!o.inward;
  return part.surface(fn, us, vs, { ...o, flip });
}

/** A hexagonal bolt head (or nut) standing h out of point p along n, r across its corners. */
export function bolt(part, p, n, r, h, mat, xHint = null) {
  return part.prism(circle(r, 6), { frame: frame(p, n, xHint), z0: -0.0004, z1: h, bevel: Math.min(h * 0.3, r * 0.2), bevelSegs: 2, mat });
}
/** A round boss (a washer, a puck, a button): radius r, height h along n from p, its top edge bevelled by b. */
export function disc(part, p, n, r, h, mat, o = {}) {
  const b = Math.min(o.bevel ?? Math.min(h, r) * 0.3, h, r);
  const prof = [[r, o.z0 ?? -0.0004], [r, h - b], [r - b * 0.3, h - b * 0.3], [r - b, h], [0, h]];
  return part.lathe(prof, { origin: p, axis: n, segs: o.segs ?? 20, mat, ref: o.ref ?? null });
}
/** A pan-head screw with a cross recess suggested by a darker centre disc: for fastener rings. */
export function screw(part, p, n, r, mat, slotMat = null) {
  part.lathe([[r, -0.0003], [r, r * 0.18], [r * 0.8, r * 0.42], [r * 0.4, r * 0.5], [0, r * 0.5]], { origin: p, axis: n, segs: 10, mat });
  if (slotMat !== null) { const f = frame(mad(p, unit(n), r * 0.5), n); part.rbox([0, 0, 0], [r * 0.55, r * 0.09, r * 0.05], r * 0.03, { frame: f, mat: slotMat, segs: 1 }); part.rbox([0, 0, 0], [r * 0.09, r * 0.55, r * 0.05], r * 0.03, { frame: f, mat: slotMat, segs: 1 }); }
  return part;
}
/** A frame standing on the fuselage skin at (x, g): z out along the normal, x forward along the skin. */
export function skinFrame(x, g, lift = 0) {
  const n = skinNormal(x, g);
  return frame(mad(skin(x, g), n, lift), n, [1, 0, 0]);
}
/** The outline (counter-clockwise) of a link: two circles of radii ra, rb about 2D points A and B, and their tangents. */
export function linkOutline(A, B, ra, rb, n = 8) {
  const d = [B[0] - A[0], B[1] - A[1]], L = Math.hypot(d[0], d[1]), a0 = Math.atan2(d[1], d[0]), k = Math.asin(Math.max(-1, Math.min(1, (ra - rb) / L)));
  const out = [];
  for (let i = 0; i <= n; i++) { const a = a0 + Math.PI / 2 - k + (Math.PI + 2 * k) * i / n; out.push([A[0] + ra * Math.cos(a), A[1] + ra * Math.sin(a)]); }
  for (let i = 0; i <= n; i++) { const a = a0 - Math.PI / 2 + k + (Math.PI - 2 * k) * i / n; out.push([B[0] + rb * Math.cos(a), B[1] + rb * Math.sin(a)]); }
  return out;
}
/** Symmetric streamline thickness (NACA four-digit form, closed trailing edge) at chord fraction x for a unit thickness ratio. */
export const streamline = (x) => 5 * (0.2969 * Math.sqrt(Math.max(0, x)) - 0.1260 * x - 0.3516 * x * x + 0.2843 * x ** 3 - 0.1036 * x ** 4);
/**
 * A streamline sleeve along a path: c(t) a kernel curve (t 0..1), chord(t) and thick(t) in metres; the section's chord
 * lies along `aft` (made perpendicular to the path), the path passing through the chord at `pivot` of its length from
 * the leading edge. Returns what part.surface returns.
 */
export function sleeve(part, c, chord, thick, o = {}) {
  const aft = o.aft ?? [-1, 0, 0], pivot = o.pivot ?? 0.3, us = o.us, ws = o.ws;
  const fn = (t, w) => {
    const p = c(t), T = unit(c.d(t)), ec = unit(sub(aft, mul(T, dot(aft, T)))), et = cross(T, ec), x = w * w;
    return add(p, add(mul(ec, (x - pivot) * chord(t)), mul(et, Math.sign(w) * streamline(x) * thick(t))));
  };
  return surf(part, fn, us, ws, { mat: o.mat }, (t) => c(t));
}
