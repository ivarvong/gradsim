// The Cessna 172's cabin as a mesh, built from the stations and waterlines of c172-geometry.js: the instrument panel
// and its instruments, glareshield, one-piece windscreen, door posts, doors and windows, headliner, floor, seats,
// pedestal, and the controls that move (control wheels on their shafts, throttle, mixture, flap lever, trim wheel, fuel
// selector, rudder pedals). The production cockpit shares the panel dimensions
// below. buildCabin is retained for the legacy aircraft lab and its tests.
//
// A vertex is 12 floats: position (body axes, metres), normal, uv, material, instrument, part, occlusion.
// Every surface is wound so its front faces the way its normal points (checked in test/cockpit.test.mjs).
import { IN, at, EYE, PANEL, panelFS, GLARE, glareProfile, panelTopWL, COMPASS, glareWL, topWL, screenBaseFS, screenPoint, SCREEN, CABIN, LAMPS } from "./c172-geometry.js";
import { RADIO_BL, RADIO_HALF, RADIOS, radioFurniture } from "./c172-radios.js";
import { INST } from "./c172-faces-glsl.js";

export const MAT = { face: 0, panel: 1, bezel: 2, glare: 3, trim: 4, liner: 5, seat: 6, carpet: 7, black: 8, metal: 9, red: 10, white: 11, rubber: 12, label: 13, screen: 14, lens: 15, glass: 16, window: 17, post: 18, vent: 19 };
export const PARTS = { count: 16, fixed: 0, yokeL: 1, yokeR: 2, throttle: 3, mixture: 4, carbHeat: 5, flapLever: 6, flapPointer: 7, trimWheel: 8, trimPointer: 9, fuelSelector: 10, pedalLL: 11, pedalLR: 12, pedalRL: 13, pedalRR: 14 };

const RAD = Math.PI / 180;
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add3 = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const lerp = (a, b, t) => a + (b - a) * t;
const mix3 = (a, b, t) => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
const spow = (x, e) => Math.sign(x) * Math.abs(x) ** e;

// ---- The panel's frame and what is mounted in it ---------------------------------------------------------------

/** The panel's axes in body coordinates: right, up along its face, and its normal (towards the pilot). */
export const PANEL_R = [0, 1, 0], PANEL_U = [Math.sin(PANEL.lean), 0, -Math.cos(PANEL.lean)], PANEL_N = [-Math.cos(PANEL.lean), 0, -Math.sin(PANEL.lean)];
/** A point on the panel's face at butt line and waterline (inches), `proud` inches towards the pilot. */
export const onPanel = (butt, waterline, proud = 0) => add3(at(panelFS(waterline), butt, waterline), mul(PANEL_N, proud * IN));
export { panelTopWL };

const R3 = 3.125 / 2, R2 = 1.0;
/**
 * The instruments: [name, BL, WL, radius (in)], from photographs of real 172Ps (JA4081 and D-EEKL: docs/c172-photogrammetry.md,
 * "The panel"). Columns 3.6 in apart (measured 3.65, 3.59, 3.53) and rows 3.5 and 3.45 (3.50, 3.43), the tachometer under
 * the turn coordinator, the clock and the engine's small gauges in the left margin. `fuel` and `oil` are pairs of small
 * gauges behind one rectangular window each (c172 panel-layout.js TWIN); their radius here is only what must be seen of them.
 */
export const INSTRUMENTS = [
  ["asi", -13.1, 17.0, R3], ["attitude", -9.5, 17.0, R3], ["alt", -5.9, 17.0, R3],
  ["tc", -13.1, 13.5, R3], ["dg", -9.5, 13.5, R3], ["vsi", -5.9, 13.5, R3],
  ["cdi", -2.2, 17.0, R3], ["cdi2", -2.2, 13.5, R3], ["tach", -12.9, 10.05, R3],
  ["clock", -16.35, 16.6, 1.1], ["fuel", -17.15, 13.65, 0.72], ["oil", -17.15, 11.9, 0.72], ["amm", -17.55, 9.75, R2], ["suction", -18.35, 15.05, 0.66],
];
/** Holes in the panel's sheet (the shader cuts them): [BL, WL, radius], inches. */
export const HOLES = INSTRUMENTS.map(([, b, w, r]) => [b, w, r * 1.02]);
/** Control wheel shafts: BL, WL where they leave the panel (D-EEKL: 17.3 to 18.1 in apart, WL 10.7 to 11.6); and the controls'
 *  places on the lower panel (throttle, mixture, carburettor heat and flaps measured there, +/- 0.7 in across, 0.4 up). */
export const YOKE = { bl: 9.0, wl: 11.0, shaft: 0.55, out: 7.5, travel: 3.2, turn: 80 * RAD, span: 5.6, rise: 5.2 };
export const KNOBS = { carbHeat: [-1.85, 7.25], throttle: [0, 6.8], mixture: [2.35, 6.9], flap: [7.45, 7.4], trim: [-2.4, 0.6], fuel: [29, 0] };
export const PEDALS = { fs: 8.5, wl: -6.5, bl: [-12.9, -6.1, 6.1, 12.9], travel: 2.2 };

// ---- Moving parts ------------------------------------------------------------------------------------------------

const ident = (out, o) => { out.fill(0, o, o + 16); out[o] = out[o + 5] = out[o + 10] = out[o + 15] = 1; };
/** out[o..] = translate(t) . rotate(angle about unit axis a through point c), column-major. */
function pose(out, o, t, a = [1, 0, 0], angle = 0, c = [0, 0, 0]) {
  const s = Math.sin(angle), k = Math.cos(angle), m = 1 - k, [x, y, z] = a;
  const R = [k + x * x * m, y * x * m + z * s, z * x * m - y * s, x * y * m - z * s, k + y * y * m, z * y * m + x * s, x * z * m + y * s, y * z * m - x * s, k + z * z * m];
  for (let i = 0; i < 3; i++) { out[o + i] = R[i]; out[o + 4 + i] = R[3 + i]; out[o + 8 + i] = R[6 + i]; }
  out[o + 3] = out[o + 7] = out[o + 11] = 0; out[o + 15] = 1;
  for (let i = 0; i < 3; i++) out[o + 12 + i] = c[i] - (R[i] * c[0] + R[3 + i] * c[1] + R[6 + i] * c[2]) + t[i];
}
/**
 * The parts' transforms (PARTS.count column-major 4 x 4, body axes) from the control positions: pitch and roll -1..1
 * (pitch positive: wheel back; roll positive: wheel turned right), yaw -1..1 (right pedal forward), throttle and
 * mixture 0..1 (1 pushed in), flaps 0..1, trim -1..1 (positive nose up), fuel the selector's index (0 off, 1 left,
 * 2 both, 3 right). Pure; tested.
 */
export function partTransforms(c, r, out = new Float32Array(16 * PARTS.count)) {
  for (let k = 0; k < PARTS.count; k++) ident(out, k * 16);
  const cl = (x, lo = -1, hi = 1) => Math.max(lo, Math.min(hi, Number.isFinite(x) ? x : 0));
  const aft = (inches) => mul(PANEL_N, inches * IN);
  for (const [part, side] of [[PARTS.yokeL, -1], [PARTS.yokeR, 1]]) {
    pose(out, part * 16, aft(cl(c.pitch) * YOKE.travel), mul(PANEL_N, -1), cl(c.roll) * YOKE.turn, onPanel(side * YOKE.bl, YOKE.wl));
  }
  pose(out, PARTS.throttle * 16, aft((1 - cl(c.throttle ?? 0, 0, 1)) * 2.4));
  pose(out, PARTS.mixture * 16, aft((1 - cl(c.mixture ?? 1, 0, 1)) * 2.2));
  pose(out, PARTS.carbHeat * 16, aft(cl(c.carbHeat ?? 0, 0, 1) * 1.8));
  const flaps = cl(c.flaps ?? 0, 0, 1);
  pose(out, PARTS.flapLever * 16, mul(PANEL_U, -flaps * 1.8 * IN));
  pose(out, PARTS.flapPointer * 16, mul(PANEL_U, -cl((r?.flaps ?? flaps * 30) / 30, 0, 1) * 1.8 * IN));
  const trim = cl(c.trim ?? 0);
  pose(out, PARTS.trimWheel * 16, [0, 0, 0], [0, 1, 0], trim * 2.6, at(21.2, KNOBS.trim[0], KNOBS.trim[1]));
  pose(out, PARTS.trimPointer * 16, [0, 0, trim * 1.1 * IN]);
  const sel = [-Math.PI / 2, -Math.PI / 4, 0, Math.PI / 4][Math.max(0, Math.min(3, Math.round(c.fuel ?? 2)))] ?? 0;
  pose(out, PARTS.fuelSelector * 16, [0, 0, 0], [0, 0, 1], sel, at(KNOBS.fuel[0], KNOBS.fuel[1], CABIN.floorWL));
  const yaw = cl(c.yaw ?? 0);
  [PARTS.pedalLL, PARTS.pedalLR, PARTS.pedalRL, PARTS.pedalRR].forEach((p, k) => pose(out, p * 16, [(k % 2 ? 1 : -1) * yaw * PEDALS.travel * IN, 0, 0]));
  return out;
}

// ---- The mesh ----------------------------------------------------------------------------------------------------

/** Segment scale per tier. */
const DETAIL = { low: 0.5, medium: 1, high: 2 };

export function buildCabin(tier = "high") {
  const K = DETAIL[tier] ?? 1, seg = (n, min = 2) => Math.max(min, Math.round(n * K));
  // The low tier (a phone under load): coarser floors for the small round things, which are a few pixels there.
  const LOW = K < 1;
  const v = [], idx = [];
  let mat = 0, inst = 0, part = 0;
  const vert = (p, n, uv = [0, 0], ao = 1) => { v.push(p[0], p[1], p[2], n[0], n[1], n[2], uv[0], uv[1], mat, inst, part, ao); return v.length / 12 - 1; };
  const set = (m, pt = 0, i = 0) => { mat = m; part = pt; inst = i; };
  /**
   * A grid surface. point(u, v) for u, v in 0..1. Faces `toward` a point, `away` from a point, or along `dir`; `normal`
   * may give the normal exactly (then winding follows it). wrapU closes the surface in u.
   */
  function grid(nu, nv, point, { toward = null, away = null, dir = null, normal = null, wrapU = false, uv = null } = {}) {
    const C = wrapU ? nu : nu + 1, pts = [];
    for (let j = 0; j <= nv; j++) for (let i = 0; i < C; i++) pts.push(point(i / nu, j / nv));
    const P = (i, j) => pts[j * C + (wrapU ? (i + nu) % nu : Math.max(0, Math.min(nu, i)))];
    const ns = []; let score = 0;
    for (let j = 0; j <= nv; j++) for (let i = 0; i < C; i++) {
      const p = P(i, j);
      let n = normal ? normal(i / nu, j / nv, p) : norm(cross(sub(P(i + 1, j), P(i - 1, j)), sub(P(i, Math.min(nv, j + 1)), P(i, Math.max(0, j - 1)))));
      if (!Number.isFinite(n[0]) || (n[0] === 0 && n[1] === 0 && n[2] === 0)) n = [0, 0, -1];
      ns.push(n);
      const want = toward ? sub(toward, p) : away ? sub(p, away) : dir ?? n;
      score += dot(n, want);
    }
    const flip = score < 0 && !normal, first = v.length / 12;
    for (let j = 0; j <= nv; j++) for (let i = 0; i < C; i++) {
      const q = j * C + i;
      vert(pts[q], flip ? mul(ns[q], -1) : ns[q], uv ? uv(i / nu, j / nv, pts[q]) : [i / nu, j / nv]);
    }
    for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) {
      const a = first + j * C + i, b = first + j * C + (i + 1) % C, c = a + C, d = b + C;
      tri(a, b, d); tri(a, d, c);
    }
  }
  /** A triangle wound to face its vertices' normals. Degenerate ones are dropped. */
  function tri(a, b, c) {
    const pa = v.slice(a * 12, a * 12 + 3), pb = v.slice(b * 12, b * 12 + 3), pc = v.slice(c * 12, c * 12 + 3);
    const g = cross(sub(pb, pa), sub(pc, pa));
    if (dot(g, g) < 1e-16) return;
    const n = [v[a * 12 + 3] + v[b * 12 + 3] + v[c * 12 + 3], v[a * 12 + 4] + v[b * 12 + 4] + v[c * 12 + 4], v[a * 12 + 5] + v[b * 12 + 5] + v[c * 12 + 5]];
    if (dot(g, n) >= 0) idx.push(a, b, c); else idx.push(a, c, b);
  }
  /** A flat polygon fan (convex), facing n. uv from `uvOf(p)`. */
  function poly(points, n, uvOf = null) {
    const first = v.length / 12;
    points.forEach((p) => vert(p, n, uvOf ? uvOf(p) : [0, 0]));
    for (let k = 1; k + 1 < points.length; k++) tri(first, first + k, first + k + 1);
  }
  /** A disc with centre c in the plane of unit ex, ey (normal ex x ey), radius r: uv the unit disc. */
  function disc(c, ex, ey, r, n = 32, rx = 1, ry = 1) {
    const nn = norm(cross(ex, ey)), first = v.length / 12;
    vert(c, nn, [0, 0]);
    for (let k = 0; k < n; k++) { const a = 2 * Math.PI * k / n, x = Math.cos(a), y = Math.sin(a); vert(add3(c, add3(mul(ex, x * r * rx), mul(ey, y * r * ry))), nn, [x, y]); }
    for (let k = 0; k < n; k++) tri(first, first + 1 + k, first + 1 + (k + 1) % n);
  }
  /** A rectangle with centre c, half extents hx along ex and hy along ey: uv -1..1. */
  function rect(c, ex, ey, hx, hy) {
    const nn = norm(cross(ex, ey));
    poly([[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([x, y]) => add3(c, add3(mul(ex, x * hx), mul(ey, y * hy)))), nn, (p) => [dot(sub(p, c), ex) / hx, dot(sub(p, c), ey) / hy]);
  }
  /** A surface of revolution about the axis through c along unit ax: profile [[along, radius], ...] in metres. */
  function lathe(c, ax, profile, n = 24, opts = {}) {
    if (LOW && n <= 8) n = 5;
    const e1 = norm(cross(ax, Math.abs(ax[2]) < 0.9 ? [0, 0, 1] : [0, 1, 0])), e2 = cross(ax, e1), m = profile.length - 1;
    const centre = add3(c, mul(ax, profile.reduce((s, q) => s + q[0], 0) / profile.length));
    grid(n, m, (u, w) => {
      const [s, r] = profile[Math.round(w * m)], a = 2 * Math.PI * u;
      return add3(c, add3(mul(ax, s), add3(mul(e1, r * Math.cos(a)), mul(e2, r * Math.sin(a)))));
    }, { wrapU: true, away: centre, ...opts });
  }
  /** A rounded box (superellipsoid, exponent n) with centre c, unit axes ex, ey, ez and half sizes h. */
  function rbox(c, ex, ey, ez, h, n = 6, nu = 16, nv = 10) {
    const e = 2 / n;
    const at_ = (u, w) => { const a = (u - 0.5) * 2 * Math.PI, b = (w - 0.5) * Math.PI; return [spow(Math.cos(b), e) * spow(Math.cos(a), e), spow(Math.cos(b), e) * spow(Math.sin(a), e), spow(Math.sin(b), e)]; };
    const small = LOW && Math.max(h[0], h[1], h[2]) < 0.03;
    grid(seg(nu, small ? 4 : LOW ? 6 : 8), seg(nv, small ? 3 : LOW ? 4 : 6), (u, w) => { const q = at_(u, w); return add3(c, add3(mul(ex, q[0] * h[0]), add3(mul(ey, q[1] * h[1]), mul(ez, q[2] * h[2])))); }, {
      wrapU: true,
      normal: (u, w) => { const a = (u - 0.5) * 2 * Math.PI, b = (w - 0.5) * Math.PI, f = 2 - e; const q = [spow(Math.cos(b), f) * spow(Math.cos(a), f) / h[0], spow(Math.cos(b), f) * spow(Math.sin(a), f) / h[1], spow(Math.sin(b), f) / h[2]]; return norm(add3(mul(ex, q[0]), add3(mul(ey, q[1]), mul(ez, q[2])))); },
    });
  }
  /** A tube along a path of points with radii (rx across `side`, ry the other way), closed with caps. */
  function tube(path, rx, ry = rx, n = 10, side = [0, 1, 0], caps = true) {
    if (LOW) n = Math.min(n, 5);
    const m = path.length - 1, frames = [];
    for (let k = 0; k <= m; k++) {
      const t = norm(sub(path[Math.min(m, k + 1)], path[Math.max(0, k - 1)]));
      let a = sub(side, mul(t, dot(side, t)));
      if (dot(a, a) < 1e-6) a = cross(t, [0, 0, 1]);
      a = norm(a);
      frames.push([a, cross(t, a), t]);
    }
    const rad = (k) => (typeof rx === "function" ? rx(k / m) : rx), rad2 = (k) => (typeof ry === "function" ? ry(k / m) : ry);
    grid(n, m, (u, w) => {
      const k = Math.round(w * m), [a, b] = frames[k], ang = 2 * Math.PI * u;
      return add3(path[k], add3(mul(a, rad(k) * Math.cos(ang)), mul(b, rad2(k) * Math.sin(ang))));
    }, { wrapU: true, normal: (u, w) => { const k = Math.round(w * m), [a, b] = frames[k], ang = 2 * Math.PI * u; return norm(add3(mul(a, Math.cos(ang) / rad(k)), mul(b, Math.sin(ang) / rad2(k)))); } });
    if (caps) for (const [k, s] of [[0, -1], [m, 1]]) {
      const [a, b, t] = frames[k];
      poly(Array.from({ length: n }, (_, i) => { const ang = 2 * Math.PI * i / n; return add3(path[k], add3(mul(a, rad(k) * Math.cos(ang)), mul(b, rad2(k) * Math.sin(ang)))); }), mul(t, s));
    }
  }
  const curve = (f, n) => Array.from({ length: n + 1 }, (_, k) => f(k / n));
  const MIDDLE = at(46, 0, 14);

  // ---- Instrument panel: one sheet, the shader cuts the instruments' holes (uv is BL, WL in inches). ----
  set(MAT.panel);
  grid(seg(40), seg(14), (u, w) => { const b = lerp(-PANEL.halfWidth, PANEL.halfWidth, u); return onPanel(b, lerp(PANEL.bottomWL, panelTopWL(b), w)); },
    { dir: PANEL_N, uv: (u, w) => { const b = lerp(-PANEL.halfWidth, PANEL.halfWidth, u); return [b, lerp(PANEL.bottomWL, panelTopWL(b), w)]; } });
  // The lower edge: a rolled lip under the panel.
  set(MAT.black);
  tube(curve((t) => onPanel(lerp(-PANEL.halfWidth, PANEL.halfWidth, t), PANEL.bottomWL, -0.25), seg(12)), 0.35 * IN, 0.35 * IN, seg(8, 6), PANEL_U, false);

  // Instruments: a can behind the hole, the face at its bottom, a bezel round the hole, and the cover glass.
  const N = PANEL_N, back = mul(N, -1);
  for (const [name, b, w, r] of INSTRUMENTS) {
    const c = onPanel(b, w), R = r * IN, n = seg(r > 1.2 ? 28 : 20, LOW ? 10 : 12);
    set(MAT.black);
    lathe(c, N, [[0.0, R * 1.02], [-0.42 * IN, R * 1.02]], n, { toward: c });
    set(MAT.face, 0, INST[name]);
    disc(add3(c, mul(N, -0.40 * IN)), PANEL_R, PANEL_U, R * 1.02, LOW ? n : n * 2);
    set(MAT.bezel);
    if (LOW) lathe(c, N, [[0.0, R * 1.20], [0.12 * IN, R * 1.13], [0.09 * IN, R * 1.015], [-0.03 * IN, R * 1.0]], n);
    else lathe(c, N, [[0.0, R * 1.20], [0.07 * IN, R * 1.185], [0.12 * IN, R * 1.13], [0.13 * IN, R * 1.07], [0.09 * IN, R * 1.015], [-0.03 * IN, R * 1.0]], n * 2);
    set(MAT.glass, 0, INST[name]);
    disc(add3(c, mul(N, -0.05 * IN)), PANEL_R, PANEL_U, R * 1.0, n);
    // Mounting screws at the corners of the 3 1/8 in pattern.
    if (r > 1.2 && K >= 1) { set(MAT.black); for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) lathe(onPanel(b + sx * r * 1.0, w + sy * r * 1.0), N, [[0, 0.11 * IN], [0.04 * IN, 0.10 * IN], [0.05 * IN, 0.0001]], K > 1 ? 8 : 6); }
    // Knobs: the altimeter's setting, the directional gyro's and the course indicator's, the attitude's.
    const knob = name === "alt" || name === "dg" || name === "attitude" ? [-0.92, -0.92] : name === "cdi" || name === "cdi2" ? [-0.92, -0.92] : null;
    if (knob) { set(MAT.black); lathe(onPanel(b + knob[0] * r * (name === "attitude" ? 0 : 1), w + knob[1] * r * (name === "attitude" ? 1.12 : 1)), N, [[0, 0.20 * IN], [0.30 * IN, 0.22 * IN], [0.42 * IN, 0.19 * IN], [0.45 * IN, 0.0001]], seg(12, 8)); }
  }
  // The radio stack: the first NAV/COM display is driven by the receiver.
  for (const [index, [name, w, h]] of RADIOS.entries()) {
    set(MAT.black);
    rbox(onPanel(RADIO_BL, w, 0.1), PANEL_R, PANEL_U, N, [3.1 * IN, h * 0.48 * IN, 0.12 * IN], 10, 12, 6);
    set(MAT.screen, 0, index);
    rect(onPanel(RADIO_BL, w, 0.23), PANEL_R, PANEL_U, RADIO_HALF * IN, h * 0.46 * IN);
    const { knobs, buttons } = radioFurniture(name, h);
    for (const [dx, dy, width, height] of buttons) {
      set(MAT.bezel);
      rbox(onPanel(RADIO_BL + dx, w + dy, 0.28), PANEL_R, PANEL_U, N, [width * IN / 2, height * IN / 2, 0.08 * IN], 6, 6, 4);
    }
    for (const [dx, dy, r, concentric] of knobs) {
      set(MAT.black);
      const c = onPanel(RADIO_BL + dx, w + dy, 0.23);
      lathe(c, N, [[0, r * IN], [0.22 * IN, r * IN], [0.25 * IN, r * 0.9 * IN], [0.26 * IN, 0.0001]], seg(16, 8));
      if (concentric) {
        set(MAT.bezel);
        lathe(c, N, [[0.25 * IN, r * 0.63 * IN], [0.45 * IN, r * 0.63 * IN], [0.48 * IN, 0.0001]], seg(14, 8));
      }
    }
  }
  // The right side: the map compartment's door.
  set(MAT.bezel); rbox(onPanel(15.0, 10.95, 0.02), PANEL_R, PANEL_U, N, [4.1 * IN, 2.0 * IN, 0.06 * IN], 12, 12, 6);
  set(MAT.metal); lathe(onPanel(15.0, 12.35, 0.08), N, [[0, 0.3 * IN], [0.12 * IN, 0.28 * IN], [0.14 * IN, 0.0001]], seg(12, 8));

  // The switches' row on the lower left: the master (red, split rocker), then the white rockers and the breakers.
  for (let k = 0; k < 9; k++) {
    const c = onPanel(k === 0 ? -16.8 : -10.4 + k * 0.9, k === 0 ? 7.2 : 5.7, 0.08);
    set(k === 0 ? MAT.red : MAT.white); rbox(c, PANEL_R, PANEL_U, N, [0.3 * IN, 0.45 * IN, 0.14 * IN], 5, 8, 6);
  }
  set(MAT.black);
  for (let k = 0; k < 10; k++) lathe(onPanel(-11.6 + k * 0.76, 7.15), N, [[0, 0.2 * IN], [0.22 * IN, 0.2 * IN], [0.26 * IN, 0.0001]], 8);
  // Ignition switch and primer.
  set(MAT.metal); lathe(onPanel(-15.3, 5.55), N, [[0, 0.55 * IN], [0.1 * IN, 0.5 * IN], [0.12 * IN, 0.0001]], seg(14, 8));
  set(MAT.metal); lathe(onPanel(-18.7, 5.4), N, [[0, 0.16 * IN], [0.9 * IN, 0.16 * IN]], 8);
  set(MAT.black); lathe(onPanel(-18.7, 5.4, 0.9), N, [[0, 0.3 * IN], [0.5 * IN, 0.32 * IN], [0.56 * IN, 0.0001]], seg(12, 8));

  // The engine controls: a shaft through the panel and a knob. They slide along the panel's normal.
  const pushPull = (place, partId, material, knobR, knobL, out) => {
    const c = onPanel(place[0], place[1]);
    set(MAT.metal); lathe(c, N, [[0, 0.42 * IN], [0.18 * IN, 0.40 * IN], [0.2 * IN, 0.2 * IN]], seg(12, 8));           // the nut on the panel
    set(MAT.metal, partId); lathe(add3(c, mul(N, -2.6 * IN)), N, [[0, 0.11 * IN], [(2.6 + out) * IN, 0.11 * IN]], 8);
    set(material, partId);
    lathe(add3(c, mul(N, out * IN)), N, [[0, 0.16 * IN], [0.1 * IN, knobR * 0.8 * IN], [0.3 * IN, knobR * IN], [knobL * 0.8 * IN, knobR * IN], [knobL * IN, knobR * 0.7 * IN], [knobL * 1.04 * IN, 0.0001]], seg(16, 10));
  };
  pushPull(KNOBS.throttle, PARTS.throttle, MAT.black, 0.78, 0.9, 1.1);
  pushPull(KNOBS.mixture, PARTS.mixture, MAT.red, 0.6, 0.8, 1.1);
  pushPull(KNOBS.carbHeat, PARTS.carbHeat, MAT.black, 0.42, 0.5, 0.7);
  for (const bx of [9.85, 11.9]) pushPull([bx, 7.7], PARTS.fixed, MAT.black, 0.42, 0.5, 0.7);                     // cabin heat and air
  // The flap lever in its slot, and the pointer beside it.
  {
    const [b, w] = KNOBS.flap;
    set(MAT.black); rbox(onPanel(b, w - 0.9, 0.0), PANEL_R, PANEL_U, N, [0.14 * IN, 1.25 * IN, 0.02 * IN], 4, 8, 6);
    set(MAT.white, PARTS.flapLever); rbox(onPanel(b, w, 0.75), PANEL_R, PANEL_U, N, [0.55 * IN, 0.2 * IN, 0.75 * IN], 4, 10, 6);
    set(MAT.bezel); rbox(onPanel(b - 1.1, w - 0.9, 0.0), PANEL_R, PANEL_U, N, [0.3 * IN, 1.3 * IN, 0.03 * IN], 6, 8, 6);
    set(MAT.white, PARTS.flapPointer); rbox(onPanel(b - 1.1, w, 0.06), PANEL_R, PANEL_U, N, [0.24 * IN, 0.05 * IN, 0.02 * IN], 3, 8, 6);
  }

  // ---- Glareshield: the padded shelf, its rolled lip, and its underside back to the panel. ----
  set(MAT.glare);
  {
    const top = seg(8), roll = seg(8, 5), under = 2, nv = top + roll + under;
    grid(seg(56), nv, (u, w) => {
      const j = Math.round(w * nv);
      const profile = j <= top ? j / top : j <= top + roll ? 1 + (j - top) / roll : 2 + (j - top - roll) / under;
      return at(...glareProfile(lerp(-GLARE.halfWidth, GLARE.halfWidth, u), profile));
    }, { dir: [-0.3, 0, -1] });
  }
  // Close the windscreen reveal against the cowl, including the curved
  // shoulders. A square firewall behind this seam was visible from the seat.
  set(MAT.glare);
  grid(seg(56), 2, (u, w) => {
    const [f, b, z] = glareProfile(lerp(-GLARE.halfWidth, GLARE.halfWidth, u), 0);
    return at(f - 3.4 * w, b, lerp(z, Math.min(z - 0.2, (topWL(f - 3.4, b) ?? z - 2) - 0.2), w));
  }, { dir: [-0.3, 0, -1] });
  for (const side of [-1, 1]) {
    set(MAT.trim);
    rbox(at(21.7, side * 20.02, 2.65), [1, 0, 0], [0, 0, -1], [0, side, 0], [6.1 * IN, 9.25 * IN, 0.49 * IN], 12, 10, 4);
    // Return the windscreen sill into the door post. The shelf and
    // firewall alone leave an open line of sight down the outside skin.
    set(MAT.trim);
    grid(seg(24), 3, (u, w) => {
      const f = lerp(6, SCREEN.postFootFS + 1, u);
      const b = lerp(16.5, SCREEN.postBL, Math.min(1, u * 2.7));
      return at(f, side * (b - 0.32 * w), lerp(5, lerp(12.0, SCREEN.footWL, u), w));
    }, { toward: MIDDLE });
    set(MAT.post);
    tube(curve(u => at(lerp(6, SCREEN.postFootFS + 1, u),
      side * (lerp(16.5, SCREEN.postBL, Math.min(1, u * 2.7)) - 0.32),
      lerp(12, SCREEN.footWL, u)), seg(20)), 0.24 * IN, 0.25 * IN, seg(8, 6));
    set(MAT.vent);
    const b = 7.5 * side, f = screenBaseFS(b) + 1.65;
    const vent = at(f, b, glareWL(f, b) + 0.035);
    rbox(vent, [0, 1, 0], [1, 0, 0], [0, 0, -1], [2.2 * IN, 0.4 * IN, 0.04 * IN], 12, 10, 4);
    set(MAT.glare);
    for (let i = -5; i <= 5; i++) {
      const offset = side * i * 0.39;
      tube([at(f - 0.36, b + offset, glareWL(f, b) + 0.09), at(f + 0.36, b + offset, glareWL(f, b) + 0.09)], 0.03 * IN, 0.04 * IN, 6);
    }
  }
  // The flood lamps under the lip: small lenses facing down the panel (uv.x: 1 / the lens's area).
  set(MAT.lens);
  for (const p of LAMPS.flood) { const hx = 0.5 * IN, hy = 0.12 * IN; poly([[-hx, -hy], [hx, -hy], [hx, hy], [-hx, hy]].map(([y, x]) => [p[0] + x, p[1] + y, p[2] - 0.002]), [0, 0, 1], () => [1 / (4 * hx * hy), 0]); }
  // The magnetic compass on the glareshield's crown.
  {
    const c = at(COMPASS.fs, COMPASS.bl, COMPASS.wl), ex = [0, 1, 0], ey = [0, 0, -1], ez = [-1, 0, 0];
    set(MAT.post); rbox(c, ex, ey, ez, [COMPASS.half[1] * IN, COMPASS.half[2] * IN, COMPASS.half[0] * IN], 5, 14, 8);
    set(MAT.black); tube([at(COMPASS.fs, 0, COMPASS.wl - 0.9), at(COMPASS.fs, 0, glareWL(COMPASS.fs, 0) - 0.3)], 0.45 * IN, 0.45 * IN, 8);
    set(MAT.face, 0, INST.compass); rect(add3(c, mul(ez, 1.32 * IN)), ex, ey, 1.15 * IN, 0.62 * IN);
    set(MAT.glass, 0, INST.compass); rect(add3(c, mul(ez, 1.36 * IN)), ex, ey, 1.15 * IN, 0.62 * IN);
  }

  // ---- Windscreen: the glass, its frame along the top, and the door posts. ----
  set(MAT.window);
  grid(seg(28), seg(8), (u, w) => at(...screenPoint(u * 2 - 1, lerp(-0.1, 1, w))), { toward: MIDDLE });
  // The frame along the windscreen's top is a flat retainer strip, and the posts are 1.5 in across seen from the seat
  // (ref/DIMENSIONS.md: the door post's section), in dark grey vinyl.
  set(MAT.post);
  tube(curve((t) => at(...screenPoint(t * 2 - 1, 1.0)), seg(24)), 0.22 * IN, 0.5 * IN, seg(8, 6), [0, 0, 1]);
  for (const s of [-1, 1]) {
    const foot = [SCREEN.postFootFS + 0.6, s * (SCREEN.postBL - 0.5), SCREEN.footWL - 2.2], head = [SCREEN.postHeadFS + 0.6, s * (SCREEN.headBL - 0.5), SCREEN.headWL + 0.6];
    tube(curve((t) => at(...mix3(foot, head, t)), seg(6)), 0.8 * IN, 0.5 * IN, seg(10, 6), [1, 0, 0]);
  }

  // ---- Walls, doors and windows. ----
  const wallBL = (w) => lerp(CABIN.floorHalfWidth, CABIN.halfWidth + 0.45, Math.min(1, Math.max(0, (w - CABIN.floorWL) / (CABIN.sillWL - CABIN.floorWL))) ** 0.6);
  const sillAt = (f) => (f < SCREEN.postFootFS ? SCREEN.footWL - 0.3 - 0.42 * Math.max(0, GLARE.lipFS - f) : CABIN.sillWL);
  for (const s of [-1, 1]) {
    // Below the sill, from the firewall to the baggage wall.
    set(MAT.trim);
    grid(seg(30), seg(6), (u, w) => { const f = lerp(3.7, CABIN.aftFS + 4, u), wl_ = lerp(CABIN.floorWL, sillAt(f), w); return at(f, s * wallBL(wl_), wl_); }, { toward: MIDDLE });
    // The sill's ledge and the windows' frames.
    set(MAT.black);
    tube(curve((t) => at(lerp(SCREEN.postFootFS + 1, 98, t), s * (CABIN.halfWidth + 0.1), CABIN.sillWL), seg(10)), 0.45 * IN, 0.55 * IN, seg(8, 6), [0, 0, 1]);
    tube(curve((t) => at(lerp(SCREEN.postHeadFS + 1, 92, t), s * (CABIN.halfWidth + 0.0), CABIN.windowTopWL + (t > 0.55 ? -(t - 0.55) * 3 : 0)), seg(10)), 0.4 * IN, 0.5 * IN, seg(8, 6), [0, 0, 1]);
    // The rear door post and the post behind the rear window.
    set(MAT.trim);
    tube([at(62.2, s * (CABIN.halfWidth + 0.1), CABIN.sillWL - 0.5), at(65.3, s * (CABIN.halfWidth + 0.1), 21), at(66.2, s * (CABIN.halfWidth + 0.0), CABIN.windowTopWL + 0.5)], 2.6 * IN, 0.8 * IN, seg(10, 6), [1, 0, 0]);
    grid(2, 3, (u, w) => at(lerp(lerp(98, 90, w), CABIN.aftFS + 4, u), s * (CABIN.halfWidth + 0.3), lerp(CABIN.sillWL, CABIN.windowTopWL - 1.5, w)), { toward: MIDDLE });
    // The glass in the door and in the rear side window.
    set(MAT.window);
    grid(2, 2, (u, w) => at(lerp(lerp(SCREEN.postFootFS + 1, SCREEN.postHeadFS + 1, w), 98, u), s * (CABIN.halfWidth + 0.5 - 0.35 * w), lerp(CABIN.sillWL, CABIN.windowTopWL, w)), { toward: MIDDLE });
    // The arm rest and the door's handle.
    set(MAT.seat); rbox(at(46, s * (CABIN.halfWidth - 0.6), 3.2), [1, 0, 0], [0, 1, 0], [0, 0, 1], [7.5 * IN, 1.3 * IN, 1.1 * IN], 5, 14, 8);
    set(MAT.metal); rbox(at(38, s * (CABIN.halfWidth + 0.1), 8.6), [1, 0, 0], [0, 1, 0], [0, 0, 1], [2.2 * IN, 0.35 * IN, 0.4 * IN], 4, 10, 6);
  }
  // Headliner: from the windscreen's top edge back to the rear window, crowned.
  set(MAT.liner);
  grid(seg(20), seg(16), (u, w) => {
    const s = u * 2 - 1, front = screenPoint(s, 1.0), f = lerp(front[0] + 0.3, 92, w), edge = lerp(front[2] + 0.4, CABIN.windowTopWL + 0.6 - Math.max(0, f - 70) * 0.09, Math.min(1, w * 5));
    const crown = lerp(SCREEN.topWL + 0.5, CABIN.headWL, Math.min(1, (f - SCREEN.topFS) / 12)) - Math.max(0, f - 60) * 0.06;
    const a = s * Math.PI / 2;
    return at(f, (CABIN.halfWidth + 0.3) * spow(Math.sin(a), 2 / 3.2), edge + (crown - edge) * Math.abs(Math.cos(a)) ** (2 / 3.2));
  }, { toward: MIDDLE });
  // The dome lamp's lens.
  set(MAT.lens, 0, 1); { const p = LAMPS.dome, h = 1.1 * IN; poly([[-h, -h], [h, -h], [h, h], [-h, h]].map(([x, y]) => [p[0] + x, p[1] + y, p[2] + 0.004]), [0, 0, 1], () => [1 / (4 * h * h), 0]); }
  // Sun visors, stowed against the headliner.
  set(MAT.seat);
  for (const s of [-1, 1]) rbox(at(33.5, s * 10.5, 34.6), norm([1, 0, 0.16]), [0, 1, 0], norm([-0.16, 0, 1]), [2.6 * IN, 5.6 * IN, 0.25 * IN], 6, 14, 6);
  // Rear: the baggage wall, the shelf under the rear window, and the window.
  set(MAT.trim);
  poly([at(CABIN.aftFS + 4, -20.2, CABIN.floorWL), at(CABIN.aftFS + 4, 20.2, CABIN.floorWL), at(CABIN.aftFS + 4, 20.2, 22.5), at(CABIN.aftFS + 4, -20.2, 22.5)], [1, 0, 0]);
  for (const s of [-1, 1]) poly([at(112, s * 13, 22.5), at(112, s * 20.2, 22.5), at(92, s * 20.2, 27.5), at(92, s * 14, 34)], norm([0.5, 0, 0.86]));
  set(MAT.window);
  poly([at(112, -13, 22.5), at(112, 13, 22.5), at(92, 14, 34), at(92, -14, 34)], norm([0.5, 0, 0.86]));

  // ---- Floor, firewall and the tunnel under the panel. ----
  set(MAT.carpet);
  grid(seg(12), seg(6), (u, w) => at(lerp(3.7, CABIN.aftFS + 4, u), lerp(-CABIN.floorHalfWidth - 0.3, CABIN.floorHalfWidth + 0.3, w), CABIN.floorWL), { dir: [0, 0, -1] });
  set(MAT.black);
  poly([at(3.7, -20.5, CABIN.floorWL), at(3.7, 20.5, CABIN.floorWL), at(3.7, 20.5, 6), at(3.7, 14, 11.5), at(3.7, -14, 11.5), at(3.7, -20.5, 6)], [-1, 0, 0]);
  // The pedestal under the panel's centre, with the trim wheel and its indicator, and the fuel selector on the floor.
  set(MAT.panel);
  rbox(at(20.6, 0, -8.6), norm([1, 0, 0.35]), [0, 1, 0], norm([-0.35, 0, 1]), [2.3 * IN, 4.3 * IN, 3.6 * IN], 8, 14, 8);
  {
    const c = at(21.2, KNOBS.trim[0], KNOBS.trim[1]);
    set(MAT.black, PARTS.trimWheel);
    const teeth = seg(40, 20);
    grid(teeth, 4, (u, w) => { const a = 2 * Math.PI * u, r = (3.1 + (Math.round(u * teeth) % 2 ? 0.07 : 0)) * IN * [0.93, 1, 1, 0.93, 0.93][Math.round(w * 4)], y = [-0.32, -0.3, 0.3, 0.32, 0.32][Math.round(w * 4)] * IN; return [c[0] + r * Math.cos(a), c[1] + y, c[2] + r * Math.sin(a)]; }, { wrapU: true, away: c });
    for (const sy of [-1, 1]) disc([c[0], c[1] + sy * 0.32 * IN, c[2]], sy > 0 ? [0, 0, 1] : [1, 0, 0], sy > 0 ? [1, 0, 0] : [0, 0, 1], 2.9 * IN, seg(20, 12));
    set(MAT.bezel); rbox(at(24.6, KNOBS.trim[0] + 1.3, KNOBS.trim[1] + 0.6), [0, 1, 0], [0, 0, 1], [-1, 0, 0], [0.3 * IN, 1.5 * IN, 0.05 * IN], 6, 8, 6);
    set(MAT.white, PARTS.trimPointer); rbox(at(24.7, KNOBS.trim[0] + 1.3, KNOBS.trim[1] + 0.6), [0, 1, 0], [0, 0, 1], [-1, 0, 0], [0.26 * IN, 0.06 * IN, 0.04 * IN], 3, 8, 6);
  }
  {
    const c = at(KNOBS.fuel[0], KNOBS.fuel[1], CABIN.floorWL);
    set(MAT.bezel); lathe(c, [0, 0, -1], [[0.0, 2.6 * IN], [0.25 * IN, 2.5 * IN], [0.3 * IN, 0.0001]], seg(24, 12));
    set(MAT.red, PARTS.fuelSelector); rbox([c[0] + 0.5 * IN, c[1], c[2] - 0.7 * IN], [1, 0, 0], [0, 1, 0], [0, 0, 1], [1.7 * IN, 0.4 * IN, 0.4 * IN], 4, 10, 6);
  }

  // ---- Control wheels: the shaft out of the panel, the hub, and the wheel's two horns. ----
  for (const [partId, s] of [[PARTS.yokeL, -1], [PARTS.yokeR, 1]]) {
    const c = onPanel(s * YOKE.bl, YOKE.wl), hub = add3(c, mul(N, YOKE.out * IN));
    set(MAT.metal); lathe(c, N, [[0, 0.95 * IN], [0.25 * IN, 0.9 * IN], [0.3 * IN, YOKE.shaft * IN]], seg(14, 8));        // the panel's bushing
    set(MAT.metal, partId); lathe(add3(c, mul(N, -(YOKE.travel + 0.5) * IN)), N, [[0, YOKE.shaft * IN], [(YOKE.out + YOKE.travel + 0.5) * IN, YOKE.shaft * IN]], seg(12, 8));
    set(MAT.black, partId);
    rbox(hub, PANEL_R, PANEL_U, N, [1.9 * IN, 1.1 * IN, 0.9 * IN], 4, 14, 8);
    // The wheel: from the hub out along a bar, then up each horn, leaning a little towards the pilot.
    for (const h of [-1, 1]) {
      const pt = (x, y, z) => add3(hub, add3(mul(PANEL_R, x * IN), add3(mul(PANEL_U, y * IN), mul(N, z * IN))));
      const path = [pt(h * 1.4, -0.2, 0.2), pt(h * 3.4, -0.6, 0.5), pt(h * YOKE.span * 0.92, -0.5, 0.9), pt(h * YOKE.span, 0.6, 1.2), pt(h * YOKE.span, 2.4, 1.5), pt(h * YOKE.span * 0.99, YOKE.rise * 0.8, 1.7), pt(h * YOKE.span * 0.95, YOKE.rise, 1.75)];
      // A Catmull-Rom pass through the points, so the horn is a smooth bend.
      const smooth = [];
      for (let k = 0; k + 1 < path.length; k++) for (let j = 0; j < seg(4, 2); j++) {
        const t = j / seg(4, 2), p0 = path[Math.max(0, k - 1)], p1 = path[k], p2 = path[k + 1], p3 = path[Math.min(path.length - 1, k + 2)];
        smooth.push([0, 1, 2].map((i) => 0.5 * (2 * p1[i] + (p2[i] - p0[i]) * t + (2 * p0[i] - 5 * p1[i] + 4 * p2[i] - p3[i]) * t * t + (3 * p1[i] - p0[i] - 3 * p2[i] + p3[i]) * t * t * t)));
      }
      smooth.push(path.at(-1));
      tube(smooth, (t) => (t > 0.45 ? 0.62 : 0.5) * IN, (t) => (t > 0.45 ? 0.72 : 0.5) * IN, seg(10, 6), N);
    }
  }
  // ---- Rudder pedals. ----
  PEDALS.bl.forEach((b, k) => {
    const partId = [PARTS.pedalLL, PARTS.pedalLR, PARTS.pedalRL, PARTS.pedalRR][k];
    set(MAT.metal, partId); rbox(at(PEDALS.fs, b, PEDALS.wl), norm([0.35, 0, -1]), [0, 1, 0], norm([-1, 0, -0.35]), [2.3 * IN, 1.7 * IN, 0.25 * IN], 5, 10, 6);
    tube([at(PEDALS.fs + 0.3, b, PEDALS.wl - 2.2), at(PEDALS.fs + 0.2, b, CABIN.floorWL)], 0.3 * IN, 0.3 * IN, 6, [0, 1, 0], false);
  });

  // ---- Seats. ----
  set(MAT.seat);
  const X = [1, 0, 0], Y = [0, 1, 0], Z = [0, 0, 1];
  for (const s of [-1, 1]) {
    rbox(at(41.5, s * 9.8, -5.6), norm([1, 0, -0.1]), Y, norm([0.1, 0, 1]), [9.0 * IN, 8.6 * IN, 2.4 * IN], 4, 16, 10);
    const lean = 14 * RAD, up = [-Math.sin(lean), 0, -Math.cos(lean)], fwd = [Math.cos(lean), 0, -Math.sin(lean)];
    rbox(add3(at(52.5, s * 9.8, -4.5), mul(up, 12.5 * IN)), fwd, Y, up, [1.9 * IN, 8.4 * IN, 12.5 * IN], 4, 16, 10);
    set(MAT.metal); for (const y of [-6, 6]) tube([at(33, s * 9.8 + y, -9.8), at(50, s * 9.8 + y, -9.8)], 0.5 * IN, 0.5 * IN, 6, Z, true);
    set(MAT.seat);
  }
  rbox(at(77, 0, -6.2), X, Y, Z, [9.5 * IN, 18.5 * IN, 2.6 * IN], 5, 16, 10);
  { const lean = 18 * RAD, up = [-Math.sin(lean), 0, -Math.cos(lean)], fwd = [Math.cos(lean), 0, -Math.sin(lean)]; rbox(add3(at(88, 0, -5), mul(up, 11 * IN)), fwd, Y, up, [1.9 * IN, 18.5 * IN, 11 * IN], 5, 16, 10); }

  // Occlusion, per vertex, where the mesh's own shape says it without tracing: the well behind the panel's lower
  // edge and under the glareshield, the floor under the seats, the junction of wall and floor.
  const out = new Float32Array(v), n = out.length / 12;
  const sm = (a, b, x) => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
  const pFS = fsOf(PANEL.fs), floorZ = at(0, 0, CABIN.floorWL)[2], shelfZ = at(0, 0, 12)[2];
  for (let i = 0; i < n; i++) {
    const x = out[i * 12], z = out[i * 12 + 2];
    let ao = 1;
    if (z > shelfZ) ao *= lerp(0.25, 1, sm(pFS + 0.14, pFS + 0.06, x));     // ahead of the panel's face: the footwell
    ao *= lerp(0.55, 1, sm(floorZ, floorZ - 0.22, z));                      // near the floor
    out[i * 12 + 11] = ao;
  }
  return { v: out, idx: new Uint32Array(idx) };
}
const fsOf = (station) => at(station, 0, 0)[0];
export { EYE };

/**
 * Whether every instrument's face is in plain view from the design eye: the segments from the eye to the face's
 * centre and to four points at 0.6 of its radius meet no fixed opaque surface (the panel's sheet is cut at the faces
 * by the shader and the control wheels move, so neither counts). { ok, blocked: [names] }. Pure; tested.
 */
export function facesClear(tier = "high", eye = EYE) {
  const { v, idx } = buildCabin(tier), blocked = [];
  const tris = [];
  for (let t = 0; t < idx.length; t += 3) {
    const a = idx[t] * 12, m = v[a + 8];
    if (m === MAT.glass || m === MAT.window || m === MAT.panel || m === MAT.face || v[a + 10] !== PARTS.fixed) continue;
    tris.push([a, idx[t + 1] * 12, idx[t + 2] * 12]);
  }
  const hit = (to) => {
    const d = sub(to, eye);
    for (const [a, b, c] of tris) {
      const p0 = [v[a], v[a + 1], v[a + 2]], e1 = [v[b] - p0[0], v[b + 1] - p0[1], v[b + 2] - p0[2]], e2 = [v[c] - p0[0], v[c + 1] - p0[1], v[c + 2] - p0[2]];
      const h = cross(d, e2), det = dot(e1, h);
      if (Math.abs(det) < 1e-14) continue;
      const s = sub(eye, p0), u = dot(s, h) / det;
      if (u < 0 || u > 1) continue;
      const q = cross(s, e1), w = dot(d, q) / det;
      if (w < 0 || u + w > 1) continue;
      const t = dot(e2, q) / det;
      if (t > 1e-4 && t < 0.995) return true;
    }
    return false;
  };
  for (const [name, b, w, r] of INSTRUMENTS) {
    const pts = [[0, 0], [0.6, 0], [-0.6, 0], [0, 0.6], [0, -0.6]].map(([x, y]) => onPanel(b + x * r, w + y * r, -0.40));
    if (pts.some(hit)) blocked.push(name);
  }
  return { ok: blocked.length === 0, blocked };
}
