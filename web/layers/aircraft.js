// The aircraft itself: a Cessna 172 built in code (no downloaded model), drawn around the pilot's eye in the cockpit
// view and whole in the chase view, deflecting its control surfaces with the controls, turning its propeller with the
// engine-speed estimate, and casting its shadow (gfx/shadow.js), which converges on its wheels in the flare.
//
// Dimensions: Cessna 172P (FAA Type Certificate Data Sheet 3A12; Cessna 172P Pilot's Operating Handbook, section 1
// and the three-view in section 1): span 35 ft 10 in (10.92 m), length 26 ft 11 in (8.20 m), height 8 ft 9.5 in
// (2.68 m), wheel track 8 ft 4 in (2.54 m), propeller diameter 75 in (1.905 m), wing chord 64.9 in (1.65 m) inboard
// tapering to 44 in (1.12 m) at the tip, dihedral 1 deg 44 min; control travel (TCDS 3A12): elevator 28 deg up and
// 23 deg down, ailerons 20 deg up and 15 deg down, rudder 16 deg 10 min either way. Gear and the wing's span and
// stations are the physics model's (core/src/c172.rs): main wheels at 1.27 m either side, 0.30 m behind the centre of
// gravity, nose wheel 1.35 m ahead, contact 1.20 m below it. Cross-sections, the cowl, windows and tail outlines are
// APPROXIMATE, read off the POH three-view by eye; paint (white with a stripe) is ILLUSTRATIVE and carries no
// registration.
//
// The eye is the core's (c172.rs `eye`: 0.10 m ahead of and 0.29 m above the centre of gravity, on the centreline, from
// JSBSim). The airframe is placed around it so that the view over the glareshield is about 9.5 degrees down (the seat raised), as
// in the aircraft; the core's eye is about 0.25 m lower above the ground than a pilot's in a real 172, so the model's
// propeller clears the ground by about 0.09 m instead of the real 11 in (0.28 m): the view was kept, not the clearance.
//
// Body axes: x forward, y right, z down, metres from the centre of gravity.
import { program } from "../render.js";
import { COMMON_GLSL, FRAME_GLSL } from "../gfx/shading.js";
import { PBR_GLSL, METAL_F0 } from "../gfx/model.js";
import { CABIN_GLSL } from "../gfx/cabin.js";
import { createCockpit, c172Cockpit } from "../aircraft/cockpit.js";

const D = Math.PI / 180;

/** Control travel (radians), TCDS 3A12. Positive: trailing edge down (elevator, ailerons), to the right (rudder). */
export const TRAVEL = { elevatorUp: 28 * D, elevatorDown: 23 * D, aileronUp: 20 * D, aileronDown: 15 * D, rudder: 16.17 * D };

/** Fuselage stations: [x, top z, bottom z, half width, squareness exponent] (APPROXIMATE, see the header). */
export const STATIONS = [
  [2.02, 0.065, 0.32, 0.30, 2.4],
  [1.90, 0.025, 0.38, 0.42, 2.8],
  [1.70, -0.005, 0.41, 0.47, 3.2],
  [1.40, -0.05, 0.43, 0.50, 3.5],
  [1.00, -0.14, 0.46, 0.52, 3.6],
  [0.75, -0.42, 0.48, 0.53, 3.6],
  [0.50, -0.66, 0.50, 0.53, 3.6],
  [0.30, -0.80, 0.50, 0.53, 3.8],
  [-0.20, -0.82, 0.50, 0.53, 3.8],
  [-0.80, -0.82, 0.48, 0.52, 3.6],
  [-1.20, -0.76, 0.44, 0.49, 3.2],
  [-1.60, -0.64, 0.36, 0.43, 3.0],
  [-2.20, -0.50, 0.22, 0.32, 2.8],
  [-3.20, -0.40, 0.02, 0.22, 2.6],
  [-4.40, -0.34, -0.16, 0.13, 2.4],
  [-5.40, -0.32, -0.26, 0.06, 2.2],
  [-5.80, -0.30, -0.29, 0.015, 2.0],
];
export const THRUST_Z = 0.135, PROP_X = 2.06, PROP_R = 1.905 / 2;
const WING = { root: 0.55, le: 0.62, chord: 1.65, tipChord: 1.12, taperFrom: 2.55, tip: 5.46, z: -0.80, dihedral: 1.733 * D };
const GEAR = { main: [-0.30, 1.27, 1.20], nose: [1.35, 0, 1.20], mainR: 0.19, noseR: 0.16 };

// Parts (the vertex attribute): which rigid transform moves a vertex.
export const PART = { body: 0, leftAileron: 1, rightAileron: 2, elevator: 3, rudder: 4 };

/** NACA 4-digit (2412 wing, 0012 tail) thickness and camber at chord fraction t: [upper z offset, lower z offset] (z up, of chord). */
export function naca(t, camber, pos, thick) {
  const yt = 5 * thick * (0.2969 * Math.sqrt(t) - 0.126 * t - 0.3516 * t * t + 0.2843 * t ** 3 - 0.1015 * t ** 4);
  const yc = camber === 0 ? 0 : t < pos ? camber / (pos * pos) * (2 * pos * t - t * t) : camber / ((1 - pos) ** 2) * (1 - 2 * pos + 2 * pos * t - t * t);
  return [yc + yt, yc - yt];
}

/**
 * The airframe as triangles: Float32Array of [x y z, nx ny nz, r g b, material, part] per vertex (11 floats; body axes)
 * and Uint32 indices. Materials: 0 paint (the shader paints windows, stripe and seams on it from the body position),
 * 1 dark (tyres, interior trim), 2 metal (struts, legs), 3 interior (panel and glareshield). Pure; tested.
 */
export function c172Mesh() {
  const v = [], idx = [];
  const vert = (p, n, c, mat, part) => { v.push(p[0], p[1], p[2], n[0], n[1], n[2], c[0], c[1], c[2], mat, part); return v.length / 11 - 1; };
  const WHITE = [0.78, 0.78, 0.76], DARK = [0.03, 0.03, 0.03], METAL = [0.55, 0.56, 0.57], PANEL = [0.13, 0.13, 0.13];
  const unit = (a) => { const k = Math.hypot(...a) || 1; return a.map((x) => x / k); };
  // A grid surface: rows of points (each a list), normals by central differences, quads between.
  const surface = (rows, colour, mat, part, wrap, toward = null) => {
    // Normals and winding face outwards: away from the surface's centroid for a closed loop (wrap), or towards the
    // direction `toward` for an open sheet.
    const R = rows.length, C = rows[0].length, first = v.length / 11;
    const cen = [0, 0, 0];
    rows.forEach((r) => r.forEach((p) => { for (let k = 0; k < 3; k++) cen[k] += p[k] / (R * C); }));
    const ns = [];
    let score = 0;
    for (let i = 0; i < R; i++) for (let j = 0; j < C; j++) {
      const im = Math.max(0, i - 1), ip = Math.min(R - 1, i + 1);
      const jm = wrap ? (j - 1 + C) % C : Math.max(0, j - 1), jp = wrap ? (j + 1) % C : Math.min(C - 1, j + 1);
      const a = rows[ip][j].map((x, k) => x - rows[im][j][k]), b = rows[i][jp].map((x, k) => x - rows[i][jm][k]);
      const n = unit([a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]);
      ns.push(n);
      const out = toward ?? rows[i][j].map((x, k) => x - cen[k]);
      score += n[0] * out[0] + n[1] * out[1] + n[2] * out[2];
    }
    const flip = score < 0;
    let q = 0;
    for (let i = 0; i < R; i++) for (let j = 0; j < C; j++) vert(rows[i][j], flip ? ns[q].map((x) => -x) : ns[q], colour, mat, part), q++;
    for (let i = 0; i + 1 < R; i++) for (let j = 0; j < (wrap ? C : C - 1); j++) {
      const a = first + i * C + j, b = first + i * C + (j + 1) % C, c = a + C, d = b + C;
      if (flip) idx.push(a, b, c, b, d, c); else idx.push(a, c, b, b, c, d);
    }
  };
  // Fuselage: superellipse sections between the stations, resampled every 10 cm (25 around).
  const S = 28, section = (x, top, bot, hw, e) => {
    const zc = (top + bot) / 2, h = (bot - top) / 2, out = [];
    for (let k = 0; k < S; k++) {
      const a = 2 * Math.PI * k / S, c = Math.cos(a), s = Math.sin(a);
      out.push([x, hw * Math.sign(c) * Math.abs(c) ** (2 / e), zc + h * Math.sign(s) * Math.abs(s) ** (2 / e)]);
    }
    return out;
  };
  const rows = [];
  for (let k = 0; k + 1 < STATIONS.length; k++) {
    const a = STATIONS[k], b = STATIONS[k + 1], n = Math.max(1, Math.round((a[0] - b[0]) / 0.1));
    for (let i = 0; i < n; i++) {
      const t = i / n, sm = t * t * (3 - 2 * t), m = a.map((x, j) => x + (b[j] - x) * (j === 0 ? t : sm));
      rows.push(section(...m));
    }
  }
  rows.push(section(...STATIONS.at(-1)));
  surface(rows, WHITE, 0, PART.body, true);
  // Close the tail end and the nose bowl (behind the spinner) with fans.
  const fan = (ring, centre, n, colour, mat) => { const c = vert(centre, n, colour, mat, 0); const f0 = v.length / 11; ring.forEach((p) => vert(p, n, colour, mat, 0)); for (let k = 0; k < ring.length; k++) idx.push(c, f0 + k, f0 + (k + 1) % ring.length); };
  fan(rows[0], [STATIONS[0][0], 0, THRUST_Z], [1, 0, 0], [0.12, 0.12, 0.12], 1);
  // Spinner: a cone from the nose bowl to its point.
  const spin = [];
  for (let i = 0; i <= 6; i++) {
    const t = i / 6, r = 0.18 * Math.sqrt(1 - t * t) + 0.004, x = PROP_X + t * 0.26;
    spin.push(Array.from({ length: 16 }, (_, k) => [x, r * Math.cos(2 * Math.PI * k / 16), THRUST_Z + r * Math.sin(2 * Math.PI * k / 16)]));
  }
  surface(spin, WHITE, 0, PART.body, true);
  // Wings: NACA 2412, straight leading edge, taper outboard of 2.55 m, dihedral; the trailing 25 % is aileron outboard.
  const foil = (t) => naca(t, 0.02, 0.4, 0.12);
  const ts = [1, 0.9, 0.78, 0.75, 0.74, 0.6, 0.45, 0.3, 0.18, 0.09, 0.04, 0.012, 0];
  const wingRow = (y, from, to) => {
    const chord = Math.abs(y) <= WING.taperFrom ? WING.chord : WING.chord + (WING.tipChord - WING.chord) * (Math.abs(y) - WING.taperFrom) / (WING.tip - WING.taperFrom);
    const z0 = WING.z - Math.abs(y) * Math.tan(WING.dihedral), out = [];
    // Upper surface trailing edge to leading edge, then lower surface back: one loop.
    const t2 = ts.filter((t) => t >= from - 1e-9 && t <= to + 1e-9);
    for (const t of t2) out.push([WING.le - t * chord, y, z0 - foil(t)[0] * chord]);
    for (const t of [...t2].reverse().slice(1, -1)) out.push([WING.le - t * chord, y, z0 - foil(t)[1] * chord]);
    return out;
  };
  for (const side of [-1, 1]) {
    surface([0.5, 1.5, 2.55, 2.9].map((y) => wingRow(y * side, 0, 1)), WHITE, 0, PART.body, true);
    surface([2.9, 4.0, 5.1].map((y) => wingRow(y * side, 0, 0.74)), WHITE, 0, PART.body, true);
    surface([5.1, 5.4].map((y) => wingRow(y * side, 0, 1)), WHITE, 0, PART.body, true);
    const ail = [2.9, 4.0, 5.1].map((y) => y * side);
    surface(ail.map((y) => wingRow(y, 0.75, 1)), WHITE, 0, side < 0 ? PART.leftAileron : PART.rightAileron, true);
    // Wing tip cap.
    const tipRow = wingRow(5.4 * side, 0, 1), c = tipRow.reduce((a, p) => a.map((x, k) => x + p[k] / tipRow.length), [0, 0, 0]);
    fan(tipRow, [c[0], 5.46 * side, c[2]], [0, side, 0], WHITE, 0);
    // Struts: streamlined tubes from the fuselage's lower side to the wing.
    const a = [0.20, 0.50 * side, 0.42], b = [0.25, 2.55 * side, WING.z - 2.55 * Math.tan(WING.dihedral) + 0.02];
    tube(a, b, 0.045, 0.02, METAL, 2);
    // Main gear: a spring-steel leg out and down to the wheel; the wheel and its fairing.
    const wheel = [GEAR.main[0], GEAR.main[1] * side, GEAR.main[2] - GEAR.mainR];
    tube([GEAR.main[0], 0.45 * side, 0.46], [wheel[0], wheel[1] - 0.08 * side, wheel[2]], 0.045, 0.02, METAL, 2);
    wheelAt(wheel, GEAR.mainR, 0.13, DARK);
    fairing(wheel, GEAR.mainR, 0.13, side);
  }
  // Nose gear: strut and wheel.
  const nw = [GEAR.nose[0], 0, GEAR.nose[2] - GEAR.noseR];
  tube([GEAR.nose[0] + 0.05, 0, 0.40], [nw[0], 0, nw[2]], 0.035, 0.035, METAL, 2);
  wheelAt(nw, GEAR.noseR, 0.11, DARK);
  fairing(nw, GEAR.noseR, 0.11, 0);
  // Horizontal tail (NACA 0012): root chord 1.2 m, tip 0.9 m, span 3.45 m; the aft 42 % is elevator.
  const tailRow = (y, from, to, xle, chord, z) => {
    const out = [], t2 = ts.filter((t) => t >= from - 1e-9 && t <= to + 1e-9);
    for (const t of t2) out.push([xle - t * chord, y, z - naca(t, 0, 0.4, 0.10)[0] * chord]);
    for (const t of [...t2].reverse().slice(1, -1)) out.push([xle - t * chord, y, z - naca(t, 0, 0.4, 0.10)[1] * chord]);
    return out;
  };
  const tsT = [1, 0.9, 0.75, 0.6, 0.59, 0.58, 0.45, 0.3, 0.18, 0.09, 0.04, 0.012, 0];
  const htLe = (y) => -4.40 - Math.abs(y) * 0.12, htCh = (y) => 1.2 - Math.abs(y) / 1.725 * 0.3;
  for (const side of [-1, 1]) {
    const ys = [0.08, 0.9, 1.725].map((y) => y * side);
    const rowsH = ys.map((y) => tailRowS(y, 0, 0.58)), rowsE = ys.map((y) => tailRowS(y, 0.59, 1));
    surface(rowsH, WHITE, 0, PART.body, true);
    surface(rowsE, WHITE, 0, PART.elevator, true);
    fan(tailRowS(1.725 * side, 0, 1), [htLe(1.725) - 0.45, 1.73 * side, -0.33], [0, side, 0], WHITE, 0);
  }
  function tailRowS(y, from, to) { return tsT.filter((t) => t >= from - 1e-9 && t <= to + 1e-9).length ? tailRow(y, from, to, htLe(y), htCh(y), -0.33) : []; }
  // Fin and rudder: swept, from the tailcone's top to 2.68 m above the ground (z -1.48); the aft 38 % is rudder.
  const finRow = (h, from, to) => {
    const z = -0.36 - h * 1.12, xle = -3.95 - h * 1.15, chord = 1.55 - h * 0.75, out = [];
    const t2 = tsT.filter((t) => t >= from - 1e-9 && t <= to + 1e-9);
    for (const t of t2) out.push([xle - t * chord, naca(t, 0, 0.4, 0.10)[0] * chord, z]);
    for (const t of [...t2].reverse().slice(1, -1)) out.push([xle - t * chord, naca(t, 0, 0.4, 0.10)[1] * chord, z]);
    return out;
  };
  surface([0, 0.5, 1].map((h) => finRow(h, 0, 0.58)), WHITE, 0, PART.body, true);
  surface([0, 0.5, 1].map((h) => finRow(h, 0.59, 1)), WHITE, 0, PART.rudder, true);
  // Dorsal fin: a low wedge ahead of the fin, along the tailcone's top.
  for (const side of [-1, 1]) surface([[[-2.6, 0, -0.47], [-3.95, 0.035 * side, -0.37]], [[-2.6, 0, -0.47], [-3.97, 0, -0.66]]], WHITE, 0, 0, false, [0, side, 0]);
  // Cockpit: glareshield (a dark shelf over the panel) and the panel's face.
  const gs = [];
  for (const x of [0.62, 0.80, 0.98]) gs.push([-0.5, -0.25, 0, 0.25, 0.5].map((y) => [x, y, -0.13 + (x - 0.62) * 0.02 + y * y * 0.10]));
  surface(gs, PANEL, 3, 0, false, [0, 0, -1]);
  surface([[-0.5, -0.25, 0, 0.25, 0.5].map((y) => [0.62, y, -0.13 + y * y * 0.10]), [-0.5, -0.25, 0, 0.25, 0.5].map((y) => [0.60, y, 0.35])], PANEL, 3, 0, false, [-1, 0, 0]);
  return { vertices: new Float32Array(v), indices: new Uint32Array(idx) };

  function tube(a, b, r0, r1, colour, mat) {
    const d = unit(b.map((x, k) => x - a[k])), p = unit(Math.abs(d[2]) < 0.9 ? [d[1], -d[0], 0] : [0, d[2], -d[1]]);
    const q = [d[1] * p[2] - d[2] * p[1], d[2] * p[0] - d[0] * p[2], d[0] * p[1] - d[1] * p[0]];
    const ring = (c) => Array.from({ length: 8 }, (_, k) => { const t = 2 * Math.PI * k / 8; return c.map((x, i) => x + p[i] * Math.cos(t) * r0 + q[i] * Math.sin(t) * r1); });
    surface([ring(a), ring(b)], colour, mat, 0, true);
  }
  function wheelAt(c, r, w, colour) {
    const rowsW = [];
    for (const y of [-w / 2, -w / 2 + 0.02, w / 2 - 0.02, w / 2]) {
      const rr = Math.abs(y) > w / 2 - 0.01 ? r * 0.72 : r;
      rowsW.push(Array.from({ length: 16 }, (_, k) => { const t = 2 * Math.PI * k / 16; return [c[0] + rr * Math.cos(t), c[1] + y, c[2] + rr * Math.sin(t)]; }));
    }
    surface(rowsW, colour, 1, 0, true);
  }
  function fairing(c, r, w, side) {
    // A wheel fairing ("speed fairing"): an elongated shell over the upper wheel.
    const L = r * 3.4, rowsF = [];
    for (let i = 0; i <= 8; i++) {
      const t = i / 8, x = c[0] + L * (0.42 - t), s = Math.sin(Math.PI * Math.min(1, t * 1.15)) ** 0.6;
      const hw = (w / 2 + 0.05) * Math.max(0.05, s), hz = (r + 0.06) * Math.max(0.05, s);
      rowsF.push(Array.from({ length: 12 }, (_, k) => { const a = Math.PI + Math.PI * k / 11; return [x, c[1] + hw * Math.cos(a), c[2] + 0.05 + hz * Math.sin(a)]; }));
    }
    surface(rowsF, [0.78, 0.78, 0.76], 0, 0, false, [0, 0, -1]);
  }
}

/**
 * Control surfaces' rigid transforms (column-major 4 x 4, body axes) for control positions pitch, roll, yaw in -1..1
 * (pitch positive: stick back, elevator trailing edge up; roll positive: right wing down, right aileron up; yaw
 * positive: right rudder). Returns Float32Array(5 x 16): body, left aileron, right aileron, elevator, rudder. Pure.
 */
export function surfaceTransforms(pitch, roll, yaw, out = new Float32Array(5 * 16)) {
  const hinge = (k, p, axis, angle) => {
    // Rotation about the line through p along unit axis (Rodrigues), as a 4 x 4.
    const [x, y, z] = axis, c = Math.cos(angle), s = Math.sin(angle), t = 1 - c;
    const R = [t * x * x + c, t * x * y + s * z, t * x * z - s * y, t * x * y - s * z, t * y * y + c, t * y * z + s * x, t * x * z + s * y, t * y * z - s * x, t * z * z + c];
    const o = k * 16;
    out[o] = R[0]; out[o + 1] = R[1]; out[o + 2] = R[2]; out[o + 3] = 0;
    out[o + 4] = R[3]; out[o + 5] = R[4]; out[o + 6] = R[5]; out[o + 7] = 0;
    out[o + 8] = R[6]; out[o + 9] = R[7]; out[o + 10] = R[8]; out[o + 11] = 0;
    for (let i = 0; i < 3; i++) out[o + 12 + i] = p[i] - (R[i] * p[0] + R[3 + i] * p[1] + R[6 + i] * p[2]);
    out[o + 15] = 1;
  };
  const clamp = (x) => Math.max(-1, Math.min(1, x));
  hinge(0, [0, 0, 0], [0, 1, 0], 0);
  // Aileron hinge at 75 % chord, along the span (with dihedral). Trailing edge down is a positive rotation about +y
  // for the right wing (x forward, z down: rotating +x towards -z lifts the leading edge, lowering the trailing edge).
  const ail = (r) => (r > 0 ? r * TRAVEL.aileronUp : r * TRAVEL.aileronDown);
  const wingHinge = (side) => {
    const ya = 2.9, yb = 5.1, ch = (y) => WING.chord + (WING.tipChord - WING.chord) * (y - WING.taperFrom) / (WING.tip - WING.taperFrom);
    const pa = [WING.le - 0.75 * ch(ya), ya * side, WING.z - ya * Math.tan(WING.dihedral)], pb = [WING.le - 0.75 * ch(yb), yb * side, WING.z - yb * Math.tan(WING.dihedral)];
    const ax = pb.map((v, i) => v - pa[i]), l = Math.hypot(...ax);
    return { p: pa, axis: ax.map((v) => v / l * side) };
  };
  const roll1 = clamp(roll), L = wingHinge(-1), Rw = wingHinge(1);
  // Right stick: right aileron up (trailing edge up, negative), left aileron down.
  hinge(1, L.p, L.axis, roll1 > 0 ? roll1 * TRAVEL.aileronDown : roll1 * TRAVEL.aileronUp);
  hinge(2, Rw.p, Rw.axis, -ail(roll1));
  const p1 = clamp(pitch);
  hinge(3, [-4.40 - 0.58 * 1.15, 0, -0.33], [0, 1, 0], p1 > 0 ? -p1 * TRAVEL.elevatorUp : -p1 * TRAVEL.elevatorDown);
  // Rudder: hinge along the fin's 62 % chord line; right rudder swings the trailing edge to +y.
  const ra = [-3.95 - 0.62 * 1.55, 0, -0.36], rb = [-3.95 - 1.15 - 0.62 * 0.80, 0, -1.48];
  const rx = rb.map((v, i) => v - ra[i]), rl = Math.hypot(...rx);
  hinge(4, ra, rx.map((v) => v / rl), -clamp(yaw) * TRAVEL.rudder);
  return out;
}

const AC_VS = `#version 300 es
in vec3 a_pos; in vec3 a_normal; in vec3 a_col; in float a_mat; in float a_part; in float a_ao;
${FRAME_GLSL}
uniform mat4 u_model;          // body axes to scene
uniform mat4 u_parts[5];
uniform mat4 u_vp;             // the view-projection used (the cockpit's own near plane, or a light's)
out vec3 v_pos; out vec3 v_normal; out vec3 v_col; out float v_mat; out vec3 v_body; out vec3 v_bodyN; out float v_ao;
void main() {
  mat4 P = u_parts[int(a_part + 0.5)];
  vec3 b = (P * vec4(a_pos, 1.0)).xyz, bn = mat3(P) * a_normal;
  v_body = b; v_bodyN = bn;
  v_pos = (u_model * vec4(b, 1.0)).xyz; v_normal = mat3(u_model) * bn; v_col = a_col; v_mat = a_mat; v_ao = a_ao;
  gl_Position = u_vp * vec4(v_pos, 1.0);
}`;
const AC_FS = `#version 300 es
precision highp float;
in vec3 v_pos; in vec3 v_normal; in vec3 v_col; in float v_mat; in vec3 v_body; in vec3 v_bodyN; in float v_ao;
${COMMON_GLSL}
${PBR_GLSL}
${CABIN_GLSL}
uniform float u_cockpit;
uniform vec2 u_frame;
out vec4 o;
// Screen-space rounded window. p is NDC, b the half-extent, rad the corner radius.
float sdRoundBox(vec2 p, vec2 b, float rad) {
  vec2 q = abs(p) - b + rad;
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - rad;
}
// Paint scheme and glazing from the body position (ILLUSTRATIVE scheme; window outlines APPROXIMATE, POH three-view).
// 0 paint, 1 glass, 2 stripe, 3 seam.
float region(vec3 b, vec3 n) {
  if (b.x < 1.02 && b.x > 0.28 && b.z < -0.15 && n.x > 0.06 && abs(b.y) < 0.515) return 1.0;    // windshield
  bool side = abs(n.y) > 0.5;
  if (side && b.z < -0.26 && b.z > -0.77 && b.x < 1.00 + (b.z + 0.26) * 0.9 && b.x > -0.30) return 1.0;   // door windows
  if (side && b.z < -0.32 && b.z > -0.72 + max(0.0, -0.45 - b.x) * 0.25 && b.x < -0.42 && b.x > -1.40) return 1.0;  // rear side windows
  if (n.z < -0.45 && b.x < -0.95 && b.x > -1.95 && abs(b.y) < 0.36 && b.z < -0.45) return 1.0;    // rear window
  if (side && abs(b.x - 1.02 - (b.z + 0.26) * 0.9) < 0.012 && b.z > -0.80 && b.z < 0.45) return 3.0;  // door seam (front)
  if (side && abs(b.x + 0.34) < 0.010 && b.z > -0.80 && b.z < 0.45) return 3.0;                     // door seam (rear)
  // A generic 1980s 172 scheme (ILLUSTRATIVE, no operator's): a dark blue cheat line from the cowl sweeping up the
  // tailcone, a gold pinstripe under it, and the same pair across the fin.
  float sweep = max(0.0, -3.9 - b.x) * 0.22;
  if (side && b.z > -0.06 - sweep && b.z < 0.05 - sweep && b.x > -5.3 && b.x < 1.95) return 2.0;      // stripe
  if (side && b.z > 0.075 - sweep && b.z < 0.105 - sweep && b.x > -5.0 && b.x < 1.9) return 4.0;     // pinstripe
  if (b.x < -4.6 && abs(n.y) > 0.6 && b.z < -0.90 && b.z > -1.05) return 2.0;                       // fin stripe
  if (b.x < -4.6 && abs(n.y) > 0.6 && b.z < -1.08 && b.z > -1.12) return 4.0;                       // fin pinstripe
  return 0.0;
}
uniform sampler2D u_reg;    // the registration's letters (createAircraft: drawn once on a 2D canvas, mipmapped)
// The registration on the tailcone's sides, reading front to back on both sides; 0 where there are no letters.
float registration(vec3 b, vec3 n) {
  if (abs(n.y) < 0.5) return 0.0;
  float u = (b.x + 3.85) / 1.5, v = (b.z + 0.35) / 0.25;
  if (n.y < 0.0) u = 1.0 - u;
  if (u < 0.0 || u > 1.0 || v < 0.0 || v > 1.0) return 0.0;
  return texture(u_reg, vec2(u, v)).a;
}
void main() {
  vec3 n = normalize(v_normal);
  vec3 V = normalize(eyeT.xyz - v_pos);
  bool inside = !gl_FrontFacing;
  vec3 albedo = v_col; float glass = 0.0, rough = 0.5, spec = 0.04;
  if (v_mat < 0.5) {
    float r = region(v_body, normalize(v_bodyN));
    if (r > 0.5 && r < 1.5) glass = 1.0;
    else if (r > 1.5 && r < 2.5) albedo = vec3(0.03, 0.06, 0.16);
    else if (r > 3.5) albedo = vec3(0.50, 0.34, 0.08);
    else if (r > 2.5) albedo *= 0.35;
    if (glass < 0.5) albedo = mix(albedo, vec3(0.02, 0.03, 0.06), registration(v_body, normalize(v_bodyN)));
    rough = 0.32;
  } else if (v_mat < 1.5) { rough = 0.8; } else if (v_mat < 2.5) { rough = 0.35; spec = 0.5; } else {
    // Panel and glareshield (ILLUSTRATIVE): a powder-coat crinkle read from the mipmapped, anisotropically filtered detail
    // texture (1.6 mm texels, and a 5 cm mottle), so it fades by its own filtering at any distance and density. It was a
    // per-cell sin() hash of 4 mm cells, unfiltered once a cell spans more than a pixel: on a phone, the panel's coarse
    // square "noise" (screenshots of 29 November); sin() of large arguments is also imprecise on mobile GPUs.
    float wear = cabinWear(v_body);
    rough = mix(0.78, 0.42, wear);
    float g = texture(u_detail, v_body.yz / 0.41 + v_body.x * 0.37).r - 0.5, g2 = texture(u_detail, v_body.yz / 12.3).g - 0.5;
    albedo *= 1.0 + 0.16 * g + 0.10 * g2;
    albedo *= 1.0 - 0.38 * wear;
    bool shelf = normalize(v_bodyN).z < -0.5;
    if (shelf) albedo *= 0.40;                                            // the anti-glare top: darker, flatter
    else albedo *= 1.15 + 0.12 * smoothstep(0.35, -0.1, v_body.z);     // the face, lighter towards its top
    if (shelf && v_body.x < 0.70) albedo *= 1.7;                          // the lip, so the shelf's edge reads
  }
  // Totality: the real side window is too small to hold the corona and the ground, and
  // looking out of it left a black slab of shell. A rounded cutout fills the pane.
  // Inside it the shell is discarded (the world shows); the border is the frame,
  // with a lighter inner edge. Daylight never takes this path.
  if (eclGeom.w > 0.5 && u_cockpit > 0.5 && u_frame.x > 1.0) {
    vec2 uv = gl_FragCoord.xy / u_frame * 2.0 - 1.0;
    float d = sdRoundBox(uv, vec2(0.93, 0.90), 0.16);
    if (d < -0.012) { if (glass < 0.5) discard; }
    else {
      float lip = smoothstep(0.06, 0.0, d);
      vec3 frame = (vec3(0.006, 0.008, 0.012) + vec3(0.07, 0.078, 0.09) * lip) / max(white.rgb, vec3(0.25));
      o = finish(frame, 1.0);
      return;
    }
  }
  if (inside) {
    // From inside the cabin: the glass is not drawn (it is looked through); the rest is the cabin's lining and trim.
    if (glass > 0.5) discard;
    n = -n;
    if (v_mat < 2.5) {
      // The shell is a coarse loft. Shade the lining as a smooth section, with a little grain and a seam.
      vec3 bn = normalize(v_bodyN);
      vec2 rad = v_body.yz - vec2(0.0, -0.02);
      if (length(rad) > 0.05) {
        vec3 sb = normalize(vec3(bn.x * 0.20, normalize(rad)));
        if (dot(sb, bn) < 0.0) sb = -sb;
        n = normalize(mat3(u_model) * normalize(mix(bn, sb, 0.88)));
      }
      float grain = simHash(floor(v_body.yz * 70.0)), mottle = simHash(v_body.yz * 9.0);
      float seam = exp(-pow((v_body.z + 0.04) / 0.0035, 2.0));
      albedo = vec3(0.42, 0.40, 0.36) * (0.88 + 0.14 * grain) * (0.94 + 0.08 * mottle) * (1.0 - 0.35 * seam);
    } else albedo = vec3(0.018, 0.018, 0.017);
  }
  // The cabin's inside is lit through its windows only: 50 % of the light outside (CHOSEN).
  // The panel sees the sky through the windscreen more directly than the lining does (CHOSEN 0.8 against 0.5).
  float shade = v_mat > 2.5 ? 0.8 : (inside ? 0.5 : 1.0);
  vec2 vis = terrainShadow(v_pos);
  // The Sun reaches the cabin only through the glazing (gfx/cabin.js). The shadow map is too coarse to cut the windows.
  float win = (inside || v_mat > 2.5) ? cabinSun(v_body) : 1.0;
  float sunVis = vis.x;
  if (v_mat > 2.5) vis.x = 0.0;
  else if (inside) vis.x *= mix(0.04, 0.45, win);
  vec3 E = irradiance(n, v_pos, vis, inside ? 0.25 : 1.0);
  // The cabin's light comes through tinted glazing and off the lining: the sky's blue mostly gone (CHOSEN 70 %).
  // Its colour is the frame's illuminant (Sun plus sky), the light the eye is adapted to (tone.js chromatic adaptation):
  // a grey panel then shows grey. Colourless light (this was 70 % grey) is turned blue by that adaptation under a low,
  // yellow Sun: the navy panel and glareshield of the phone's screenshots (29 November).
  if (inside || v_mat > 2.5) {
    // Same split as the cockpit: ambient is the inverse of the display white balance, so lining greys stay grey.
    const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);
    float Ey = dot(E, LUMA);
    vec3 neutral = 1.0 / max(white.rgb, vec3(0.04));
    // The lining follows the cockpit: the sky sets exposure, and the cabin is the darker interior of the photo.
    float lift = mix(3.2, 4.4, smoothstep(0.08, 0.55, sunDir.y));
    E = neutral * (Ey / max(dot(neutral, LUMA), 1e-6)) * lift;
  }
  vec3 L;
  if (glass > 0.5) {
    // Tinted glazing over a dark cabin: the sky and ground reflected by Fresnel (Schlick, n = 1.5).
    vec3 R = reflect(-V, n);
    float F = 0.04 + 0.96 * pow(1.0 - max(dot(n, V), 0.0), 5.0);
    vec3 refl = R.y > 0.0 ? skyLookup(R) : vec3(dot(skyE.rgb, vec3(0.2126, 0.7152, 0.0722)) * 0.12 / M_PI) * exposure();
    L = vec3(0.01) / M_PI * E * exposure() + mix(0.08, 1.0, F) * refl;
    o = finish(applyAerial(L, v_pos), 1.0);
    return;
  }
  if (inside || v_mat > 2.5) {
    float ao = v_mat > 2.5 ? clamp(v_ao, 0.4, 1.0) * clamp(1.0 - length(fwidth(normalize(v_bodyN))) * 5.0, 0.6, 1.0) : 0.85;
    L = albedo / M_PI * E * shade * ao;
    // The panel and glareshield take the Sun as a real beam through the windows, with a satin highlight on the lip.
    if (v_mat > 2.5) {
      Surface su = Surface(albedo, 0.0, rough, 0.0, 0.0, ao, vec3(0.0));
      vec3 sun = sunE.rgb * win * sunVis * cloudShadow(v_pos, sunDir.xyz);
      // Body normal: the shelf faces up (-z), the panel face faces the pilot (-x). n is in scene axes.
      vec3 bn = normalize(transpose(mat3(u_model)) * n);
      float nl = dot(n, sunDir.xyz);
      float toward = clamp(0.06 * max(-bn.z, 0.0), 0.0, 1.0);
      float sunY = max(dot(sun, vec3(0.2126, 0.7152, 0.0722)), 0.0);
      L += albedo / M_PI * mix(vec3(sunY), sun, 0.58) * toward;
      // The shelf faces the sky. A full sun here is what blew the lip to white; a trace keeps the warm rim.
      if (nl > 0.0 && -bn.z > 0.25) L += pbrLight(su, n, V, sunDir.xyz, sun * 0.08);
      // The airframe's own shelf shows past the cockpit lip. Same charcoal hold as the interior.
      L *= mix(1.0, 0.012, smoothstep(0.1, 0.6, max(-bn.z, 0.0)));
      float Fr = 0.04 + 0.96 * pow(1.0 - abs(dot(n, V)), 5.0);
      L += Fr * 0.06 * E / M_PI;
    }
  } else {
    // Outside: the material model of gfx/pbr.js with the baked per-vertex occlusion (bake/aircraft.py c172_occlusion):
    // white paint under a glossy clear coat, rough tyres and trim, bare aluminium struts and legs (ILLUSTRATIVE values).
    Surface su = Surface(albedo, 0.0, 0.45, 1.0, 0.07, v_ao, vec3(0.0));
    if (v_mat > 0.5 && v_mat < 1.5) { su.roughness = 0.85; su.clearCoat = 0.0; }
    else if (v_mat > 1.5) { su.albedo = vec3(${METAL_F0.aluminium.join(", ")}) * 0.85; su.metallic = 1.0; su.roughness = 0.38; su.clearCoat = 0.0; }
    vec3 skyL = skyHere(v_pos);
    vec3 skyDiffuse = skyL * (0.5 + 0.5 * n.y) + (sunE.rgb * max(sunDir.y, 0.0) * cloudShadow(v_pos, sunDir.xyz) + moonE.rgb * max(moonDir.y, 0.0) + skyL) * skyE.w * (0.5 - 0.5 * n.y);
    L = pbrLight(su, n, V, sunDir.xyz, sunE.rgb * vis.x * cloudShadow(v_pos, sunDir.xyz)) + pbrLight(su, n, V, moonDir.xyz, moonE.rgb * vis.y) + lampLight(v_pos, n) * su.albedo / M_PI;
    L += pbrAmbient(su, n, V, skyDiffuse) / max(exposure(), 1e-9);
  }
  // The landing lamp's lens in the left wing's leading edge, seen from ahead when it is on: 3,000 cd/m2 (CHOSEN; it blooms).
  if (atmo.w > 0.0 && distance(v_body, vec3(0.63, -2.3, -0.86)) < 0.09) L += atmo.w * 3000.0 * vec3(1.0, 0.86, 0.68) * max(dot(normalize(v_bodyN), vec3(1.0, 0.0, 0.0)), 0.0);
  // Navigation lights (14 CFR 23.2530 colours): red at the left wing tip, green at the right, white at the tail; seen
  // from outside only, 300 cd/m2 on their lenses (CHOSEN: an LED lens's order of magnitude; visible by day as a spot).
  if (!inside && v_mat < 0.5) {
    // Lenses of about 8 cm: at the tip's leading edge, and at the tailcone's end (not the rudder's trailing edge above it).
    vec3 tipL = vec3(0.50, -5.44, ${(WING.z - 5.44 * Math.tan(WING.dihedral)).toFixed(3)}), tipR = tipL * vec3(1.0, -1.0, 1.0);
    if (distance(v_body, tipL) < 0.09) L += 300.0 * vec3(1.0, 0.05, 0.02);
    else if (distance(v_body, tipR) < 0.09) L += 300.0 * vec3(0.05, 1.0, 0.35);
    else if (distance(v_body, vec3(-5.80, 0.0, -0.30)) < 0.07) L += 300.0 * vec3(1.0);
  }
  // At night the panel's own lighting: a faint warm glow on the panel and glareshield (0.003 cd/m2, ILLUSTRATIVE).
  if (v_mat > 2.5) L += atmo.w * 0.003 * vec3(1.0, 0.7, 0.5);
  o = finish(applyAerial(L * exposure(), v_pos), 1.0);
}`;
const AC_SHADOW_FS = `#version 300 es
precision mediump float;
void main() {}`;

// The propeller: a disc with the two blades drawn analytically, blurred over the frame's rotation (a shutter of 1/60 s,
// as the eye integrates it), so idle shows smeared blades and cruise a faint disc with the tips' paint.
const PROP_VS = `#version 300 es
in vec2 a_disc;
${FRAME_GLSL}
uniform mat4 u_model; uniform mat4 u_vp; uniform vec2 u_hub;    // hub (x, z) in body axes
out vec2 v_disc; out vec3 v_pos;
void main() {
  vec3 b = vec3(u_hub.x, a_disc.x * ${PROP_R.toFixed(4)}, u_hub.y + a_disc.y * ${PROP_R.toFixed(4)});
  v_disc = a_disc; v_pos = (u_model * vec4(b, 1.0)).xyz;
  gl_Position = u_vp * vec4(v_pos, 1.0);
}`;
const PROP_FS = `#version 300 es
precision highp float;
in vec2 v_disc; in vec3 v_pos;
${COMMON_GLSL}
uniform vec3 u_prop;   // blade angle (rad), blur (rad swept in the shutter), seen from behind (1) or in front (0)
out vec4 o;
float overlap(float a0, float a1, float b0, float b1) { return max(0.0, min(a1, b1) - max(a0, b0)); }
void main() {
  float r = length(v_disc);
  if (r > 1.0 || r < 0.19) discard;
  float th = atan(v_disc.y, v_disc.x);
  // Blade chord: about 0.16 m at 0.7 R, narrowing to the tip and root (APPROXIMATE).
  float chord = (0.10 + 0.08 * sin(3.1416 * min(1.0, r * 1.05))) / ${PROP_R.toFixed(4)};
  float w = chord / r;
  float blur = max(u_prop.y, 0.002), cov = 0.0;
  for (int k = 0; k < 2; k++) {
    float phi = u_prop.x + 3.14159265 * float(k);
    // The blade's centre sweeps [phi - blur, phi]; it covers th while its centre is within w/2 of th (any turn).
    float d = mod(th - phi + 3.14159265, 6.2831853) - 3.14159265;
    cov += overlap(-blur, 0.0, d - w * 0.5, d + w * 0.5) / blur;
    cov += overlap(-blur, 0.0, d - w * 0.5 + 6.2831853, d + w * 0.5 + 6.2831853) / blur;
  }
  cov = min(cov, 1.0) * smoothstep(1.0, 0.985, r);
  // Paint: the back of the blades is matt black (anti-glare); the front grey, the tips painted (ILLUSTRATIVE).
  vec3 albedo = u_prop.z > 0.5 ? vec3(0.02) : vec3(0.35);
  if (r > 0.9) albedo = r > 0.95 ? vec3(0.5, 0.03, 0.03) : vec3(0.75);
  vec3 n = normalize(cross(dFdx(v_pos), dFdy(v_pos)));
  if (dot(n, eyeT.xyz - v_pos) < 0.0) n = -n;
  vec3 E = irradiance(n, v_pos, terrainShadow(v_pos), 1.0);
  o = finish(applyAerial(albedo / M_PI * E * exposure(), v_pos), cov);
#ifndef LDR
  o.rgb *= o.a;   // premultiplied for the blend (ONE, ONE_MINUS_SRC_ALPHA)
#endif
}`;

/** The Cessna's baked occlusion, if it matches this mesh (aircraft/aircraft.json c172_ao). */
async function loadOcclusion(mesh, base = "aircraft/") {
  if (typeof fetch === "undefined" || !globalThis.crypto?.subtle) return null;
  const manifest = await (await fetch(base + "aircraft.json")).json(), e = manifest.c172_ao;
  if (!e) return null;
  const n = mesh.vertices.length / 11, pos = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) pos[i * 3 + k] = mesh.vertices[i * 11 + k];
  const hex = async (b) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", b))].map((x) => x.toString(16).padStart(2, "0")).join("");
  if (e.vertices !== n || (await hex(pos.buffer)) !== e.positions_sha256) { console.warn("172 occlusion was baked from another mesh: not used (rerun bake/aircraft.py)"); return null; }
  let buffer;
  if (manifest.transport === "base64-json") buffer = Uint8Array.from(atob((await (await fetch(base + e.file + ".b64.json")).json()).data), (c) => c.charCodeAt(0)).buffer;
  else buffer = await (await fetch(base + e.file)).arrayBuffer();
  if ((await hex(buffer)) !== e.sha256) throw new Error(e.file + " does not match its hash");
  return new Uint8Array(buffer);
}

/** The renderer's aircraft: draw(f) (opaque), drawLate(f) (the propeller), drawShadow(f, cascade). Uses f.vehicle. */
export function createAircraft(gl) {
  const mesh = c172Mesh();
  const prog = program(gl, AC_VS, AC_FS), shadowProg = program(gl, AC_VS, AC_SHADOW_FS), propProg = program(gl, PROP_VS, PROP_FS);
  const vao = gl.createVertexArray();
  gl.bindVertexArray(vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, mesh.vertices, gl.STATIC_DRAW);
  for (const [name, size, at] of [["a_pos", 3, 0], ["a_normal", 3, 12], ["a_col", 3, 24], ["a_mat", 1, 36], ["a_part", 1, 40]]) {
    for (const p of [prog, shadowProg]) {
      const loc = gl.getAttribLocation(p.p, name);
      if (loc >= 0) { gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 44, at); }
    }
  }
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, mesh.indices, gl.STATIC_DRAW);
  gl.bindVertexArray(null);
  // Baked per-vertex occlusion (bake/aircraft.py c172_occlusion), used only when it was baked from this very mesh
  // (same vertex count and positions' SHA-256); until then, and otherwise, 1 (no occlusion).
  const aoLoc = gl.getAttribLocation(prog.p, "a_ao");
  if (aoLoc >= 0) gl.vertexAttrib1f(aoLoc, 1);
  loadOcclusion(mesh).then((ao) => {
    if (!ao || aoLoc < 0) return;
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, ao, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(aoLoc); gl.vertexAttribPointer(aoLoc, 1, gl.UNSIGNED_BYTE, true, 1, 0);
    gl.bindVertexArray(null);
  }).catch((err) => console.warn("172 occlusion: " + err));
  // Propeller disc: a fan of 48 triangles.
  const disc = [0, 0];
  for (let k = 0; k <= 48; k++) disc.push(Math.cos(2 * Math.PI * k / 48), Math.sin(2 * Math.PI * k / 48));
  const pvao = gl.createVertexArray();
  gl.bindVertexArray(pvao);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(disc), gl.STATIC_DRAW);
  const ploc = gl.getAttribLocation(propProg.p, "a_disc");
  gl.enableVertexAttribArray(ploc); gl.vertexAttribPointer(ploc, 2, gl.FLOAT, false, 8, 0);
  gl.bindVertexArray(null);

  // The registration (ILLUSTRATIVE): N0172, which no aircraft can carry (a US N-number cannot begin with zero), in a
  // plain block face like the 12-inch marks of 14 CFR 45.29, black on transparent, mip-mapped so it does not shimmer.
  const regTex = gl.createTexture();
  {
    const cv = typeof document !== "undefined" ? document.createElement("canvas") : null;
    gl.bindTexture(gl.TEXTURE_2D, regTex);
    if (cv) {
      cv.width = 512; cv.height = 96;
      const c2 = cv.getContext("2d");
      c2.clearRect(0, 0, 512, 96); c2.fillStyle = "#000"; c2.font = "700 82px Helvetica, Arial, sans-serif"; c2.textBaseline = "middle"; c2.textAlign = "center";
      c2.fillText("N0172", 256, 50, 500);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, cv);
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      const an = gl.getExtension("EXT_texture_filter_anisotropic");
      if (an) gl.texParameterf(gl.TEXTURE_2D, an.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(8, gl.getParameter(an.MAX_TEXTURE_MAX_ANISOTROPY_EXT)));
    } else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindTexture(gl.TEXTURE_2D, null);
  }
  const model = new Float32Array(16), vp = new Float32Array(16), parts = new Float32Array(5 * 16);
  const state = { drawn: false, view: null, vertices: mesh.vertices.length / 11, triangles: mesh.indices.length / 3, angle: 0, lastSeconds: null };
  let panel3d = null;
  const gl3 = (v) => [v[1], -v[2], -v[0]];
  /** The model matrix from the vehicle's body camera (eye and axes, north-east-down scene frame). */
  function pose(veh) {
    const b = veh.body, fwd = gl3(b.fwd), right = gl3(b.right), down = gl3(b.down), eye = gl3(b.eye);
    const cg = [0, 1, 2].map((i) => eye[i] - (fwd[i] * 0.10 + down[i] * -0.29));
    model.set([...fwd, 0, ...right, 0, ...down, 0, ...cg, 1]);
  }
  /** The cockpit's projection: the frame's view with a near plane at 5 cm, its depth squeezed in front of the world's. */
  function cockpitVP(f) {
    const [l, r, b, t] = f.tan, near = 0.05, far = 40;
    const P = new Float32Array(16);
    P[0] = 2 / (r - l); P[5] = 2 / (t - b); P[8] = (r + l) / (r - l); P[9] = (t + b) / (t - b);
    P[10] = -(far + near) / (far - near); P[11] = -1; P[14] = -2 * far * near / (far - near);
    const R = f.right, U = f.up, F = f.fwd, E = f.eye, V = new Float32Array(16);
    V[0] = R[0]; V[1] = U[0]; V[2] = -F[0]; V[4] = R[1]; V[5] = U[1]; V[6] = -F[1]; V[8] = R[2]; V[9] = U[2]; V[10] = -F[2];
    V[12] = -(R[0] * E[0] + R[1] * E[1] + R[2] * E[2]); V[13] = -(U[0] * E[0] + U[1] * E[1] + U[2] * E[2]); V[14] = F[0] * E[0] + F[1] * E[1] + F[2] * E[2]; V[15] = 1;
    for (let c = 0; c < 4; c++) for (let rr = 0; rr < 4; rr++) vp[c * 4 + rr] = P[rr] * V[c * 4] + P[4 + rr] * V[c * 4 + 1] + P[8 + rr] * V[c * 4 + 2] + P[12 + rr] * V[c * 4 + 3];
    return vp;
  }
  // The cockpit draws the airframe as the interior around the pilot. Chase and tower are outside, so the airplane is an ordinary object. The eye view draws no airframe at all.
  const cockpit = (f) => f.vehicle.view === "cockpit";
  // The landing light: in the left wing's leading edge (172P), aimed 4 degrees down from the body axis; 100,000 cd with a
  // beam about 14 degrees wide (CHOSEN, the order of a PAR-36 landing lamp); on when the street lights are (render.js
  // lightsOn: from civil dusk), as a pilot would switch it on at night (ILLUSTRATIVE rule: the sim has no light switch).
  const LAMP = { body: [0.62, -2.3, -0.86], aim: [Math.cos(4 * D), 0, Math.sin(4 * D)], intensity: 100000, cosHalf: Math.cos(7 * D) };
  const lampOut = { position: [0, 0, 0], direction: [0, 0, 0], intensity: 0, cosHalf: LAMP.cosHalf };
  return {
    /** For checks: what was drawn, and in the cockpit the screen heights (NDC y) of the glareshield's sill on the
     * centreline and of the scene's origin (the runway 16 threshold): the runway is clear while it is above the sill. */
    inspect: () => ({ aircraft: "c172", drawn: state.drawn, view: state.view, vertices: state.vertices, triangles: state.triangles, drawCalls: state.drawn ? 2 + (state.cockpitCalls ?? 0) : 0,
      sillY: state.sillY, thresholdY: state.thresholdY, worldFraction: state.worldFraction ?? 1,
      // The opaque edge in front of the pilot, left to right, in NDC: the glareshield lip or the cowl crown, whichever is higher.
      edge: state.edge ? state.edge.map((p) => ({ x: p.x, y: p.y })) : null,
      cockpit: panel3d && state.cockpitCalls ? { ...panel3d.stats, atlas: panel3d.atlasStats() } : null }),
    draw(f) {
      state.drawn = false;
      const veh = f.vehicle;
      state.worldFraction = 1;
      if (!veh?.body || veh.view === "eye") { state.edge = null; return; }
      pose(veh);
      surfaceTransforms(veh.pitch ?? 0, veh.roll ?? 0, veh.yaw ?? 0, parts);
      gl.useProgram(prog.p);
      gl.uniformMatrix4fv(prog.uniforms.u_model, false, model);
      gl.uniformMatrix4fv(prog.uniforms["u_parts[0]"], false, parts);
      const inCockpit = cockpit(f);
      gl.uniformMatrix4fv(prog.uniforms.u_vp, false, inCockpit ? cockpitVP(f) : f.viewProj);
      gl.uniform1f(prog.uniforms.u_cockpit, inCockpit ? 1 : 0);
      gl.uniform2f(prog.uniforms.u_frame, f.target[0], f.target[1]);
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, regTex); gl.uniform1i(prog.uniforms.u_reg, 0);
      gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.depthMask(true); gl.disable(gl.BLEND); gl.disable(gl.CULL_FACE);
      // In the cockpit, the airframe's depth lies in front of everything in the world (it is nearer than the world's
      // near plane of 1 m); in the chase view it is an ordinary object.
      if (inCockpit) {
        gl.depthRange(0, 0.0005);
        const ndcY = (m, p) => { const w = m[3] * p[0] + m[7] * p[1] + m[11] * p[2] + m[15]; return (m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13]) / w; };
        const ndcX = (m, p) => { const w = m[3] * p[0] + m[7] * p[1] + m[11] * p[2] + m[15]; return w > 0.05 ? (m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12]) / w : null; }
        const world = (b) => [0, 1, 2].map((i) => model[12 + i] + model[i] * b[0] + model[4 + i] * b[1] + model[8 + i] * b[2]);
        const sill = world([1.0, 0, -0.14]);
        state.sillY = ndcY(vp, sill); state.thresholdY = ndcY(f.viewProj, [0, 0, 0]);
        state.worldFraction = Math.min(1, Math.max(0, (1 - state.sillY) / 2));
        // The dash the pilot cannot see through: the glareshield lip, and the cowl crown where it rises above that lip.
        // The cabin roof (above the windshield cut, z < -0.25) is not part of it. NDC of the world projection, the same
        // one the runway lights use, so a light's screen position can be tested against this edge.
        state.edge = [-0.52, -0.34, -0.17, 0, 0.17, 0.34, 0.52].map((y) => {
          let best = null, ny = -Infinity;
          const consider = (b) => {
            if (b[2] < -0.25) return;
            const p = world(b), x = ndcX(f.viewProj, p);
            if (x === null) return;
            const yk = ndcY(f.viewProj, p);
            if (yk > ny) { ny = yk; best = { x, y: yk }; }
          };
          consider([0.98, y, -0.13 + (0.98 - 0.62) * 0.02 + y * y * 0.10]);
          for (const s of STATIONS) if (s[0] > 0.4 && Math.abs(y) <= s[3]) consider([s[0], y, s[1]]);
          return best;
        }).filter(Boolean);
      } else { state.sillY = null; state.thresholdY = null; state.worldFraction = 1; state.edge = null; }
      gl.bindVertexArray(vao);
      gl.drawElements(gl.TRIANGLES, mesh.indices.length, gl.UNSIGNED_INT, 0);
      gl.bindVertexArray(null);
      gl.depthRange(0, 1);
      state.drawn = true; state.view = veh.view;
      // The instrument panel in 3D (aircraft/cockpit.js): the instruments drawn into it from the panel's own faces.
      state.cockpitCalls = 0;
      // Totality uses the rounded cutout instead of the modelled posts and panel,
      // which otherwise sit in the pane as black slabs.
      const eclipseView = (f.light?.umbraWeight ?? 0) > 0.5;
      if (inCockpit && veh.view === "cockpit" && veh.panel3d !== false && !eclipseView) {
        // High on desktop, medium on a phone, low if the governor steps down. The mesh is rebuilt; the program is not.
        const lod = (f.tier?.detail ?? 0) >= 2 ? "high" : (f.tier?.detail ?? 0) >= 1 ? "medium" : "low";
        if (!panel3d) panel3d = createCockpit(gl, c172Cockpit(lod));
        else if (panel3d.lod !== lod) panel3d.rebuild(c172Cockpit(lod));
        panel3d.draw(f, model, vp, veh.readings ?? null, veh.palette ?? "day", 1 - (f.light?.day ?? 1), veh.controls ?? null);
        state.cockpitCalls = panel3d.stats.drawCalls;
      }
    },
    drawLate(f) {
      const veh = f.vehicle;
      if (!veh?.body || veh.view === "eye") return;
      // Blade angle from the engine speed estimate, integrated over simulation time; blur over a 1/60 s shutter.
      const w = (veh.rpm ?? 0) * 2 * Math.PI / 60;
      if (state.lastSeconds !== null) state.angle = (state.angle + w * Math.max(0, f.seconds - state.lastSeconds)) % (2 * Math.PI);
      state.lastSeconds = f.seconds;
      const inCockpit = cockpit(f);
      if (inCockpit && (f.light?.umbraWeight ?? 0) > 0.5) return;
      // From the seat a propeller over about 900 rpm is not seen (its disc is a faint shimmer at most): the painted tips'
      // ring and the arc of the blade over the cowling (the "ring" and "sliver" of the phone's screenshots) are not drawn.
      if (inCockpit && (veh.rpm ?? 0) > 900) return;
      gl.useProgram(propProg.p);
      gl.uniformMatrix4fv(propProg.uniforms.u_model, false, model);
      gl.uniformMatrix4fv(propProg.uniforms.u_vp, false, inCockpit ? cockpitVP(f) : f.viewProj);
      gl.uniform2f(propProg.uniforms.u_hub, PROP_X, THRUST_Z);
      // Seen from behind when the eye is aft of the disc along the body's x axis.
      const eyeAft = (f.eye[0] - model[12]) * model[0] + (f.eye[1] - model[13]) * model[1] + (f.eye[2] - model[14]) * model[2] < PROP_X;
      gl.uniform3f(propProg.uniforms.u_prop, state.angle, Math.min(2 * Math.PI, w / 60), eyeAft ? 1 : 0);
      gl.enable(gl.DEPTH_TEST); gl.depthMask(false); gl.enable(gl.BLEND);
      if (gl.simDefines) gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA); else gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      if (inCockpit) gl.depthRange(0, 0.0005);
      gl.bindVertexArray(pvao);
      gl.drawArrays(gl.TRIANGLE_FAN, 0, 50);
      gl.bindVertexArray(null);
      gl.depthRange(0, 1); gl.depthMask(true); gl.disable(gl.BLEND);
    },
    /** The landing light's pose and intensity for the frame (gfx/shadow.js lampLight), or null when off. */
    lamp(f) {
      const veh = f.vehicle;
      if (!veh?.body || !(f.light?.lightsOn > 0.5)) return null;
      pose(veh);
      for (let i = 0; i < 3; i++) {
        lampOut.position[i] = model[12 + i] + model[i] * LAMP.body[0] + model[4 + i] * LAMP.body[1] + model[8 + i] * LAMP.body[2];
        lampOut.direction[i] = model[i] * LAMP.aim[0] + model[8 + i] * LAMP.aim[2];
      }
      lampOut.intensity = LAMP.intensity * f.light.lightsOn;
      return lampOut;
    },
    drawShadow(f, cascade) {
      const veh = f.vehicle;
      if (!veh?.body) return 0;
      pose(veh);
      surfaceTransforms(veh.pitch ?? 0, veh.roll ?? 0, veh.yaw ?? 0, parts);
      gl.useProgram(shadowProg.p);
      gl.uniformMatrix4fv(shadowProg.uniforms.u_model, false, model);
      gl.uniformMatrix4fv(shadowProg.uniforms["u_parts[0]"], false, parts);
      gl.uniformMatrix4fv(shadowProg.uniforms.u_vp, false, cascade.viewProj);
      gl.bindVertexArray(vao);
      gl.drawElements(gl.TRIANGLES, mesh.indices.length, gl.UNSIGNED_INT, 0);
      gl.bindVertexArray(null);
      return 1;
    },
  };
}
