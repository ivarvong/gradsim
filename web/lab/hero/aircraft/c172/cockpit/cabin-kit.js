// Helpers shared by cabin.js and controls.js: oriented surfaces, upholstered pads, webbing, the cabin's inner mould
// line (the fuselage skin of lines.js set in by the wall's thickness, under the headliner).
import { add, sub, mul, mad, dot, cross, unit, len, linspace, clamp, curve, IN } from "../../geom/kernel.js";
import { X, Y, at, skin, skinNormal, gAtY } from "../lines.js";
import { PANEL, panelFS } from "../../../../../aircraft/c172-geometry.js";

export const P = at;   // P(FS, BL, WL) inches -> B metres
export const WALL = 0.016;                 // skin to trim, m
export const FLOOR_WL = -11, HEAD_WL = 37;
/** The panel's axes in B: R to the right, U up along its face, N its normal (towards the pilot). */
export const PANEL_R = [0, 0, 1], PANEL_U = [Math.sin(PANEL.lean), Math.cos(PANEL.lean), 0], PANEL_N = [-Math.cos(PANEL.lean), Math.sin(PANEL.lean), 0];
/** A point on the panel's face at butt line and waterline (inches), `proud` inches towards the pilot. */
export const onPanel = (bl, wl, proud = 0) => mad(at(panelFS(wl), bl, wl), PANEL_N, proud * IN);
/** A frame on the panel at (BL, WL): x right, y up the face, z towards the pilot. */
export const panelFrame = (bl, wl, proud = 0) => ({ o: onPanel(bl, wl, proud), x: PANEL_R, y: PANEL_U, z: PANEL_N });

const smin = (a, b, k) => -k * Math.log(Math.exp(-a / k) + Math.exp(-b / k));
/** The headliner's bows: faint transverse ridges every 11 in. */
const bow = (x) => 0.0035 * Math.pow(Math.abs(Math.cos(Math.PI * (X(0) - x) / (11 * IN))), 10);
/** The cabin's inner surface at station x (B) and girth fraction g: the skin set in by `t`, held under the headliner. */
export function liner(x, g, t = WALL) {
  const p = mad(skin(x, g), skinNormal(x, g), -t);
  // The spar carry-throughs cross the roof as two low boxes under the headliner (front spar FS 30, rear FS 64.5).
  const st = (X(0) - x) / IN, spar = 0.024 * Math.exp(-(((st - 30) / 2.6) ** 4)) + 0.02 * Math.exp(-(((st - 64.5) / 2.2) ** 4));
  const yh = Y(HEAD_WL) + bow(x) - spar;
  p[1] = smin(p[1], yh, 0.02);
  return p;
}
/** The girth fraction (>= 0) where the wall meets a waterline. */
export const gAtWL = (x, wl) => Math.abs(gAtY(x, Y(wl), 1));
/** A point on the wall trim at (FS, WL) on side s, with a frame: x forward, y up along the wall, z into the cabin. */
export function wallFrame(fs, wl, s, t = WALL) {
  const x = X(fs), g = gAtY(x, Y(wl), s), o = liner(x, g, t), n = mul(skinNormal(x, g), -1);
  const fx = unit(sub([1, 0, 0], mul(n, n[0])));
  return { o, x: fx, y: cross(n, fx), z: n };
}

/**
 * part.surface with the facing chosen for you: `want` is a direction the surface should face (a vector), or
 * { toward: point } / { away: point }.
 */
export function S(part, fn, us, vs, o = {}, want = [0, 1, 0]) {
  const um = (us[0] + us[us.length - 1]) / 2 + 1e-4 * (us[us.length - 1] - us[0]), vm = (vs[0] + vs[vs.length - 1]) / 2 + 1e-4 * (vs[vs.length - 1] - vs[0]);
  const eu = 1e-3 * (us[us.length - 1] - us[0]), ev = 1e-3 * (vs[vs.length - 1] - vs[0]);
  let q = o.probe ?? [um, vm];
  const p = fn(q[0], q[1]), n = cross(sub(fn(q[0] + eu, q[1]), fn(q[0] - eu, q[1])), sub(fn(q[0], q[1] + ev), fn(q[0], q[1] - ev)));
  const w = Array.isArray(want) ? want : want.toward ? sub(want.toward, p) : sub(p, want.away);
  return part.surface(fn, us, vs, { ...o, flip: dot(n, w) < 0 });
}

/** A rounded rectangle's outline by perimeter fraction s in [0, 1): { p: [x, y], n: [nx, ny] } (counter-clockwise from +x). */
export function rrect(hx, hy, r, s) {
  r = Math.min(r, hx, hy);
  const a = 2 * (hy - r), b = 2 * (hx - r), q = Math.PI / 2 * r, per = 2 * a + 2 * b + 4 * q;
  let d = (((s % 1) + 1) % 1) * per + a / 2;   // start at the middle of the +x side
  d %= per;
  const segs = [[a, 0], [q, 1], [b, 0], [q, 1], [a, 0], [q, 1], [b, 0], [q, 1]];
  const corners = [[hx - r, hy - r], [-(hx - r), hy - r], [-(hx - r), -(hy - r)], [hx - r, -(hy - r)]];
  let k = 0; while (d > segs[k][0] && k < 7) { d -= segs[k][0]; k++; }
  const side = k >> 1, ang0 = side * Math.PI / 2;
  if (segs[k][1]) { const c = corners[side], an = ang0 + d / r; return { p: [c[0] + r * Math.cos(an), c[1] + r * Math.sin(an)], n: [Math.cos(an), Math.sin(an)] }; }
  const n = [Math.cos(ang0), Math.sin(ang0)], t = [-n[1], n[0]], start = side === 0 ? [hx, -(hy - r)] : side === 1 ? [hx - r, hy] : side === 2 ? [-hx, hy - r] : [-(hx - r), -hy];
  return { p: [start[0] + t[0] * d, start[1] + t[1] * d], n };
}

/**
 * An upholstered pad: a cushion with a crowned top, a rolled edge of radius `r`, sides `depth` deep and a flat back,
 * in frame f (z out of the top), half extents hx, hy, plan corner radius `corner`.
 * o: { crown (m at the centre), mat (bolsters, sides), inner: material of the sewn-in centre panel (a rectangle
 *      `inset` = [fx, fy] of the half extents, default [0.66, 0.8]), pleat: { pitch, depth, along: "x" | "y" } rolls
 *      across the centre panel, backMat, piping: material of a welt along the top's edge, seg: [round, radial],
 *      back: false to leave it open }.
 */
export function pad(part, f, hx, hy, o = {}) {
  const r = o.r ?? 0.025, depth = o.depth ?? 0.06, corner = Math.max(o.corner ?? 0.05, r + 0.002), crown = o.crown ?? 0.012, v0 = 0.45;
  const d = part.model.detail, NR = Math.round((o.seg?.[0] ?? 72) * Math.sqrt(d)), NV = Math.round((o.seg?.[1] ?? 14) * Math.sqrt(d));
  const arcL = Math.PI / 2 * r, sideL = Math.max(1e-4, depth - r);
  const ins = o.inset ?? [0.66, 0.8], ax = hx * ins[0], ay = hy * ins[1], mat = o.mat ?? 0, inner = o.inner ?? mat;
  const pl = o.pleat, sm = (a, b, x) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t); };
  const h = (x, y) => {
    let z = crown * (1 - (x / (hx - r)) ** 2) * (1 - (y / (hy - r)) ** 2);
    // A shallow stitched groove round the centre panel, and the rolls across it.
    const e = Math.max(Math.abs(x) / ax, Math.abs(y) / ay);
    if (o.inner !== undefined) z -= 0.0022 * Math.exp(-(((e - 1) / 0.035) ** 2));
    if (pl && e < 1) { const c = pl.along === "x" ? x : y, win = sm(1, 0.9, Math.abs(x) / ax) * sm(1, 0.9, Math.abs(y) / ay); z -= win * pl.depth * Math.pow(0.5 + 0.5 * Math.cos(2 * Math.PI * c / pl.pitch), 4); }
    return z;
  };
  const toB = (q) => [f.o[0] + f.x[0] * q[0] + f.y[0] * q[1] + f.z[0] * q[2], f.o[1] + f.x[1] * q[0] + f.y[1] * q[1] + f.z[1] * q[2], f.o[2] + f.x[2] * q[0] + f.y[2] * q[1] + f.z[2] * q[2]];
  const local = (tt, v) => {
    const e = rrect(hx, hy, corner, tt);
    if (v <= v0) {
      const i = rrect(ax, ay, 0.0001, tt), k = v / v0, x = i.p[0] + (e.p[0] - e.n[0] * r - i.p[0]) * k, y = i.p[1] + (e.p[1] - e.n[1] * r - i.p[1]) * k;
      return [x, y, h(x, y)];
    }
    const s = (v - v0) / (1 - v0) * (arcL + sideL);
    if (s < arcL) { const a = s / r; return [e.p[0] - e.n[0] * r * (1 - Math.sin(a)), e.p[1] - e.n[1] * r * (1 - Math.sin(a)), -r * (1 - Math.cos(a))]; }
    return [e.p[0], e.p[1], -r - (s - arcL)];
  };
  // The centre panel: a rectangular grid (fine across the rolls).
  const nAcross = (len, fineDir) => Math.max(6, Math.round((fineDir && pl ? 2 * len / pl.pitch * 14 : 2 * len / 0.02) * Math.sqrt(d)));
  S(part, (x, y) => toB([x, y, h(x, y)]), linspace(-ax, ax, nAcross(ax, pl?.along === "x")), linspace(-ay, ay, nAcross(ay, pl && pl.along !== "x")), { mat: inner }, f.z);
  // The bolster ring, the rolled edge and the sides.
  const us = linspace(0, 1, NR), vs = [...linspace(0, v0, Math.max(4, Math.round(NV * 0.6))), ...linspace(v0, 1, Math.max(6, NV)).slice(1)];
  S(part, (u, v) => toB(local(u, v)), us, vs, { mat, probe: [0.13, 0.2] }, f.z);
  if (o.back !== false) part.polygon(Array.from({ length: 48 }, (_, k) => toB(local(1 - k / 48, 1))), mul(f.z, -1), o.backMat ?? mat);
  if (o.piping !== undefined) {
    const path = Array.from({ length: NR + 1 }, (_, k) => { const q = local(k / NR, v0 + 0.03); return toB([q[0], q[1], q[2] + 0.0012]); });
    part.tube(path, 0.0026, { segs: 6, mat: o.piping, caps: "none", lod: false });
  }
  return { local, toB, h };
}

/**
 * Webbing: a flat strap `width` wide and `thick` thick along a smooth path through `pts`; its face is turned to `face`
 * (a vector, or a function of t 0..1 returning one: the direction the strap's flat side looks).
 */
export function ribbon(part, pts, width, mat, face = [0, 1, 0], thick = 0.0016) {
  const c = curve(pts), n = Math.max(8, Math.round(c.length / 0.012 * Math.sqrt(part.model.detail)));
  const faceAt = typeof face === "function" ? face : () => face;
  const fr = (t) => { const d = unit(c.d(t)); let nn = faceAt(t); nn = unit(sub(nn, mul(d, dot(nn, d)))); return { d, nn, w: cross(d, nn) }; };
  for (const sgn of [1, -1]) {
    const fn = (t, w) => { const q = fr(t), bulge = 1 - 0.0 * w * w; return add(c(t), add(mul(q.w, w * width / 2), mul(q.nn, sgn * thick / 2 * bulge))); };
    S(part, fn, linspace(0, 1, n), [-1, -0.9, 0, 0.9, 1], { mat, probe: [0.5, 0.1] }, mul(fr(0.5).nn, sgn));
  }
  void len; void clamp;
}

/** A closed loop of tube through points (a ring, a handle). */
export function loopTube(part, pts, r, mat, segs = 8) { const c = curve(pts, true), n = Math.max(12, pts.length * 6); part.tube(Array.from({ length: n + 1 }, (_, k) => c(k / n)), r, { segs, mat, caps: "none" }); }
/** A smooth tube through points. */
export function smoothTube(part, pts, r, mat, o = {}) { const c = curve(pts), n = o.n ?? Math.max(8, pts.length * 8); part.tube(Array.from({ length: n + 1 }, (_, k) => c(k / n)), r, { segs: o.segs ?? 10, mat, caps: o.caps ?? "round", up: o.up, section: o.section }); }
