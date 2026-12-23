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
import { createC172Cockpit } from "../aircraft/c172-cockpit.js";
import { SECTIONS, sectionAt, fs, wl, IN, at as stationAt, THRUST_WL, PROP_FS as PROP_STATION, SPINNER_TIP_FS, PROP_DIAMETER_IN, WING_STATION, GEAR_BODY, TAIL, SCREEN, GLARE, COMPASS, glareWL, screenBaseFS, topWL, EYE_STATION } from "../aircraft/c172-geometry.js";

const D = Math.PI / 180;

/** Control travel (radians), TCDS 3A12. Positive: trailing edge down (elevator, ailerons), to the right (rudder). */
export const TRAVEL = { elevatorUp: 28 * D, elevatorDown: 23 * D, aileronUp: 20 * D, aileronDown: 15 * D, rudder: 16.17 * D };

/** Fuselage stations: [x, top z, bottom z, half width, squareness exponent], from the type's stations and waterlines
 *  (aircraft/c172-geometry.js SECTIONS, where each number's source is). */
export const STATIONS = SECTIONS.map(([station, top, bottom, half, e]) => [fs(station), wl(top), wl(bottom), half * IN, e]);
export const THRUST_Z = wl(THRUST_WL), PROP_X = fs(PROP_STATION), PROP_R = PROP_DIAMETER_IN * IN / 2;
// The wing's chord line at the root: 3.5 in above its lower surface there (NACA 2412 of 64 in chord).
const WING = { root: WING_STATION.rootBL * IN, le: fs(WING_STATION.le), chord: WING_STATION.chord * IN, tipChord: 1.12, taperFrom: 2.55, tip: 5.46, z: wl(WING_STATION.lower + 3.5), dihedral: 1.733 * D };
const GEAR = GEAR_BODY;
// The tail (aircraft/c172-geometry.js TAIL), body axes, metres. Fractions of the chord ahead of the hinge: stabilizer and fin.
const TAIL_HALF = TAIL.hSpan * IN / 2, FIN_FOOT_WL = 14, FIN_TIP_WL = TAIL.finTipWL;
const TAIL_BELLY_WL = SECTIONS.at(-1)[2];
const finFS = (line, waterline) => line[0] + (line[1] - line[0]) * (waterline - FIN_FOOT_WL) / (FIN_TIP_WL - FIN_FOOT_WL);
const htLe = (y) => fs(TAIL.hRootLeFS) - Math.abs(y) / TAIL_HALF * TAIL.hSweep * IN;
const htCh = (y) => (TAIL.hRootChord + (TAIL.hTipChord - TAIL.hRootChord) * Math.abs(y) / TAIL_HALF) * IN;
/** The stabilizer's chord plane at body x: the hinge line's height, leading edge down by its incidence. */
const htZ = (x) => wl(TAIL.hWL) + (x - fs(TAIL.hHingeFS)) * Math.tan(TAIL.hInc);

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
 * 1 dark (tyres), 2 metal (legs), 4 plain paint (struts). The cabin's interior is its own mesh. Pure; tested.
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
    const a = SECTIONS[k], b = SECTIONS[k + 1], n = Math.max(1, Math.round((b[0] - a[0]) * IN / 0.1));
    for (let i = 0; i < n; i++) {
      const [station, top, bottom, half, e] = sectionAt(a[0] + (b[0] - a[0]) * i / n);
      rows.push(section(fs(station), wl(top), wl(bottom), half * IN, e));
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
    const t = i / 6, r = 0.18 * Math.sqrt(1 - t * t) + 0.004, x = PROP_X - 0.03 + t * (fs(SPINNER_TIP_FS) - PROP_X + 0.03);
    spin.push(Array.from({ length: 16 }, (_, k) => [x, r * Math.cos(2 * Math.PI * k / 16), THRUST_Z + r * Math.sin(2 * Math.PI * k / 16)]));
  }
  surface(spin, WHITE, 0, PART.body, true);
  const cockpitOffset = idx.length; // The detailed cockpit includes the fuselage and spinner.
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
    surface([WING.root, 1.5, 2.55, 2.9].map((y) => wingRow(y * side, 0, 1)), WHITE, 0, PART.body, true);
    surface([2.9, 4.0, 5.1].map((y) => wingRow(y * side, 0, 0.74)), WHITE, 0, PART.body, true);
    surface([5.1, 5.4].map((y) => wingRow(y * side, 0, 1)), WHITE, 0, PART.body, true);
    const ail = [2.9, 4.0, 5.1].map((y) => y * side);
    surface(ail.map((y) => wingRow(y, 0.75, 1)), WHITE, 0, side < 0 ? PART.leftAileron : PART.rightAileron, true);
    // Wing tip cap.
    const tipRow = wingRow(5.4 * side, 0, 1), c = tipRow.reduce((a, p) => a.map((x, k) => x + p[k] / tipRow.length), [0, 0, 0]);
    fan(tipRow, [c[0], 5.46 * side, c[2]], [0, side, 0], WHITE, 0);
    // Struts: streamlined tubes from the fuselage's lower side to the wing.
    const foot = WING_STATION.strut.foot, head = WING_STATION.strut.head;
    const a = stationAt(foot[0], foot[1] * side, foot[2]), b = stationAt(head[0], head[1] * side, head[2]);
    // The head station locates the attachment in plan. Follow the
    // actual section and dihedral up into the lower skin, or the strut
    // ends in midair when looking out of the side window.
    const fraction = (WING.le - b[0]) / WING.chord;
    b[2] = WING.z - Math.abs(b[1]) * Math.tan(WING.dihedral) - WING.chord * foil(fraction)[1] - 0.02;
    tube(a, b, 0.0585, 0.02, WHITE, 4);
    // Main gear: a spring-steel leg out and down to the wheel; the wheel and its fairing.
    const wheel = [GEAR.main[0], GEAR.main[1] * side, GEAR.main[2] - GEAR.mainR];
    tube([GEAR.main[0], 0.45 * side, wl(-19)], [wheel[0], wheel[1] - 0.08 * side, wheel[2]], 0.045, 0.02, METAL, 2);
    wheelAt(wheel, GEAR.mainR, 0.13, DARK);
    fairing(wheel, GEAR.mainR, 0.13, side);
  }
  // Nose gear: strut and wheel.
  const nw = [GEAR.nose[0], 0, GEAR.nose[2] - GEAR.noseR];
  tube([GEAR.nose[0] + 0.05, 0, wl(-17)], [nw[0], 0, nw[2]], 0.035, 0.035, METAL, 2);
  wheelAt(nw, GEAR.noseR, 0.11, DARK);
  fairing(nw, GEAR.noseR, 0.11, 0);
  // Horizontal tail (NACA 0010), its elevator behind the straight hinge line.
  const thin = (t) => naca(t, 0, 0.4, 0.10)[0], tsT = [1, 0.9, 0.75, 0.68, 0.45, 0.3, 0.18, 0.09, 0.04, 0.012, 0];
  const tailRow = (y, from, to) => {
    const ch = htCh(y), at = (t, side) => { const x = htLe(y) - t * ch; return [x, y, htZ(x) - side * thin(t) * ch]; }, t2 = [to, ...tsT.filter((t) => t > from + 1e-9 && t < to - 1e-9), from];
    return [...t2.map((t) => at(t, 1)), ...t2.reverse().slice(1, -1).map((t) => at(t, -1))];
  };
  const hingeAt = (y) => (htLe(y) - fs(TAIL.hHingeFS)) / htCh(y);
  for (const side of [-1, 1]) {
    const ys = [0.08, 0.9, TAIL_HALF].map((y) => y * side);
    surface(ys.map((y) => tailRow(y, 0, hingeAt(y) - 0.005)), WHITE, 0, PART.body, true);
    surface(ys.map((y) => tailRow(y, hingeAt(y) + 0.005, 1)), WHITE, 0, PART.elevator, true);
    const xm = htLe(TAIL_HALF) - 0.45 * htCh(TAIL_HALF);
    fan(tailRow(TAIL_HALF * side, 0, 1), [xm, (TAIL_HALF + 0.005) * side, htZ(xm)], [0, side, 0], WHITE, 0);
  }
  // Fin and rudder: swept, from inside the tailcone's deck to the tip; the rudder runs down behind it to the belly's line.
  const finRow = (waterline, from, to) => {
    const le = finFS(TAIL.finLe, waterline), hinge = finFS(TAIL.rudderHinge, waterline), te = finFS(TAIL.rudderTe, waterline), chord = te - le, h = (hinge - le) / chord;
    const at = (t, side) => { const u = t <= 0.5 ? 2 * t * h : h + (2 * t - 1) * (1 - h); return [fs(le + u * chord), side * thin(u) * chord * IN, wl(waterline)]; };
    const t2 = [to, ...[0.9, 0.75, 0.6, 0.4, 0.28, 0.16, 0.08, 0.03, 0.01].filter((t) => t > from && t < to), from];
    return [...t2.map((t) => at(t, 1)), ...t2.reverse().slice(1, -1).map((t) => at(t, -1))];
  };
  surface([19, 46, FIN_TIP_WL].map((h) => finRow(h, 0, 0.495)), WHITE, 0, PART.body, true);
  surface([TAIL_BELLY_WL, 21, 46, FIN_TIP_WL].map((h) => finRow(h, 0.505, 1)), WHITE, 0, PART.rudder, true);
  // Dorsal fin: a low wedge ahead of the fin, along the tailcone's top.
  const deck = wl(20.9), apex = [fs(142), 0, deck], foot = fs(finFS(TAIL.finLe, 29));
  for (const side of [-1, 1]) surface([[apex, [fs(196), 0.035 * side, deck]], [apex, [foot, 0, wl(29)]]], WHITE, 0, 0, false, [0, side, 0]);
  return { vertices: new Float32Array(v), indices: new Uint32Array(idx), cockpitOffset };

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
  hinge(3, [fs(TAIL.hHingeFS), 0, wl(TAIL.hWL)], [0, 1, 0], p1 > 0 ? -p1 * TRAVEL.elevatorUp : -p1 * TRAVEL.elevatorDown);
  // Rudder: its hinge line; right rudder swings the trailing edge to +y.
  const ra = [fs(TAIL.rudderHinge[0]), 0, wl(FIN_FOOT_WL)], rb = [fs(TAIL.rudderHinge[1]), 0, wl(FIN_TIP_WL)];
  const rx = rb.map((v, i) => v - ra[i]), rl = Math.hypot(...rx);
  hinge(4, ra, rx.map((v) => v / rl), -clamp(yaw) * TRAVEL.rudder);
  return out;
}

const AC_VS = `#version 300 es
in vec3 a_pos; in vec3 a_normal; in vec3 a_col; in float a_mat; in float a_part; in float a_ao;
${FRAME_GLSL}
uniform mat4 u_model;          // body axes to scene
uniform mat4 u_parts[5];
uniform float u_cockpit; uniform mat4 u_vp;             // the view-projection used (the cockpit's own near plane, or a light's)
out vec3 v_pos; out vec3 v_normal; out vec3 v_col; out float v_mat; out vec3 v_body; out vec3 v_bodyN; out float v_ao;
void main() {
  mat4 P = u_parts[int(a_part + 0.5)];
  vec3 b = (P * vec4(a_pos, 1.0)).xyz, bn = mat3(P) * a_normal;
  v_body = b; v_bodyN = bn;
  v_pos = (u_model * vec4(b, 1.0)).xyz; v_normal = mat3(u_model) * bn; v_col = a_col; v_mat = a_mat; v_ao = a_ao;
  gl_Position = u_vp * vec4(u_cockpit > 0.5 ? b : v_pos, 1.0);
}`;
const AC_FS = `#version 300 es
precision highp float;
in vec3 v_pos; in vec3 v_normal; in vec3 v_col; in float v_mat; in vec3 v_body; in vec3 v_bodyN; in float v_ao;
// The airframe moves with the eye: last frame's occlusion is read at the fragment's own pixel (gfx/occlusion.js).
#define OCCLUSION_LOCKED 1
${COMMON_GLSL}
${PBR_GLSL}
uniform float u_cockpit;
out vec4 o;
// Paint scheme (ILLUSTRATIVE) and glazing from the body position; the outlines are the measured ones of the detailed model
// (lab/hero/aircraft/c172/lines.js OPENINGS), square cornered. 0 paint, 1 glass, 2 stripe, 3 seam.
float region(vec3 b, vec3 n) {
  float s = (${fs(0).toFixed(4)} - b.x) / 0.0254, w = (${wl(0).toFixed(4)} - b.z) / 0.0254, u = min(1.0, abs(b.y) / ${(SCREEN.postBL * IN).toFixed(4)});   // station and waterline, inches
  float lean = ${((SCREEN.postHeadFS - SCREEN.postFootFS) / (SCREEN.headWL - SCREEN.footWL)).toFixed(4)};                                        // the front door post, aft with height
  if (s > ${SCREEN.baseFS.toFixed(1)} && s < ${(SCREEN.postFootFS - 1).toFixed(1)} + (w - ${SCREEN.footWL.toFixed(1)}) * lean && w > ${SCREEN.baseWL.toFixed(1)} - ${(SCREEN.baseWL - SCREEN.footWL).toFixed(1)} * pow(u, 2.5) && w < ${SCREEN.topWL.toFixed(1)}) return 1.0;    // windscreen
  bool side = abs(n.y) > 0.5;
  if (side && w > 13.2 && w < 27.1 && s > 31.3 + max(0.0, w - 14.2) * lean && s < 62.3) return 1.0;       // door windows
  if (side && w > 12.9 && w < 25.6 - 0.035 * (s - 67.6) && s > 67.6 && s < 95.8 - 0.80 * (w - 15.7)) return 1.0;   // rear side windows
  if (s > 91.4 + max(0.0, 28.2 - w) * 0.90 && s < 110.4 && w > max(18.8, 17.6 + (s - 100.7) * 0.31)) return 1.0;    // the wrap-round rear window
  if (side && w > -11.7 && w < 28.9 && (abs(s - 28.6 - max(0.0, w - 14.2) * lean) < 0.45 || abs(s - 64.6) < 0.4)) return 3.0;   // door seams
  // A generic 1980s 172 scheme (ILLUSTRATIVE, no operator's): a dark blue cheat line from the cowl sweeping up the
  // tailcone, a gold pinstripe under it, and the same pair across the fin.
  float sweep = max(0.0, -3.9 - b.x) * 0.22;
  if (side && b.z > 0.10 - sweep && b.z < 0.21 - sweep && b.x > -5.3 && b.x < 1.95) return 2.0;      // stripe
  if (side && b.z > 0.235 - sweep && b.z < 0.265 - sweep && b.x > -5.0 && b.x < 1.9) return 4.0;     // pinstripe
  if (s > 186.0 && abs(n.y) > 0.6 && w > 44.0 && w < 50.0) return 2.0;                       // fin stripe
  if (s > 186.0 && abs(n.y) > 0.6 && w > 51.2 && w < 52.8) return 4.0;                       // fin pinstripe
  return 0.0;
}
uniform sampler2D u_reg;    // the registration's letters (createAircraft: drawn once on a 2D canvas, mipmapped)
// The registration on the tailcone's sides, reading front to back on both sides; 0 where there are no letters.
float registration(vec3 b, vec3 n) {
  if (abs(n.y) < 0.5) return 0.0;
  float u = (b.x + 3.85) / 1.5, v = (b.z + 0.15) / 0.25;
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
  } else if (v_mat < 1.5) { rough = 0.8; } else { rough = 0.35; spec = 0.5; }
  // From the seat the airframe is what is seen of it outside the glazing: the wings' undersides, the
  // struts and the wheels. The cabin's shell, seen from its inside, is the cabin's own mesh.
  if (u_cockpit > 0.5 && (inside || glass > 0.5)) discard;
  if (inside) { if (glass > 0.5) discard; n = -n; }
  vec2 vis = terrainShadow(v_pos);
  vec3 L;
  if (glass > 0.5) {
    // Tinted glazing over a dark cabin: the sky and ground reflected by Fresnel (Schlick, n = 1.5).
    vec3 E = irradiance(n, v_pos, vis, 1.0);
    vec3 R = reflect(-V, n);
    float F = 0.04 + 0.96 * pow(1.0 - max(dot(n, V), 0.0), 5.0);
    vec3 refl = R.y > 0.0 ? skyLookup(R) : vec3(dot(skyE.rgb, vec3(0.2126, 0.7152, 0.0722)) * 0.12 / M_PI) * exposure();
    L = vec3(0.01) / M_PI * E * exposure() + mix(0.08, 1.0, F) * refl;
    o = finish(applyAerial(L, v_pos), 1.0);
    return;
  }
  {
    // Outside: the material model of gfx/pbr.js with the baked per-vertex occlusion (bake/aircraft.py c172_occlusion):
    // white paint under a glossy clear coat, rough tyres and trim, bare aluminium struts and legs (ILLUSTRATIVE values).
    // The coat is a polyurethane that has weathered (clear-coat roughness 0.2, strength 0.6): it does not mirror the
    // ground at the grazing angles the cowl's deck is seen from the seat.
    Surface su = Surface(albedo, 0.0, 0.45, 0.6, 0.2, v_ao, vec3(0.0));
    if (v_mat > 0.5 && v_mat < 1.5) { su.roughness = 0.85; su.clearCoat = 0.0; }
    else if (v_mat > 1.5 && v_mat < 2.5) { su.albedo = vec3(${METAL_F0.aluminium.join(", ")}) * 0.85; su.metallic = 1.0; su.roughness = 0.38; su.clearCoat = 0.0; }
    // Screen-space occlusion (gfx/occlusion.js) with the baked one, the darker of the two: the baked knows the airframe's
    // own corners at any distance, the screen's knows the ground under the wheels and the belly. Contact shadows on the beams.
    vec2 occ = sceneOcclusion(v_pos);
    vis *= contactVis(occ);
    su.ao = min(su.ao, multiBounce(occ.x, dot(su.albedo, vec3(0.2126, 0.7152, 0.0722))));
    vec3 skyL = skyHere(v_pos);
    vec3 skyDiffuse = skyL * (0.5 + 0.5 * n.y) + (sunE.rgb * max(sunDir.y, 0.0) * cloudShadow(v_pos, sunDir.xyz) + moonE.rgb * max(moonDir.y, 0.0) + skyL) * skyE.w * (0.5 - 0.5 * n.y);
    L = pbrLight(su, n, V, sunDir.xyz, sunE.rgb * vis.x * cloudShadow(v_pos, sunDir.xyz)) + pbrLight(su, n, V, moonDir.xyz, moonE.rgb * vis.y) + lampLight(v_pos, n) * su.albedo / M_PI;
    L += pbrAmbient(su, n, V, skyDiffuse) / max(exposure(), 1e-9);
  }
  // The landing lamp's lens in the left wing's leading edge, seen from ahead when it is on: 3,000 cd/m2 (CHOSEN; it blooms).
  if (atmo.w > 0.0 && distance(v_body, vec3(${(WING.le + 0.01).toFixed(3)}, -2.3, ${(WING.z - 2.3 * Math.tan(WING.dihedral)).toFixed(3)})) < 0.09) L += atmo.w * 3000.0 * vec3(1.0, 0.86, 0.68) * max(dot(normalize(v_bodyN), vec3(1.0, 0.0, 0.0)), 0.0);
  // Navigation lights (14 CFR 23.2530 colours): red at the left wing tip, green at the right, white at the tail; seen
  // from outside only, 300 cd/m2 on their lenses (CHOSEN: an LED lens's order of magnitude; visible by day as a spot).
  if (!inside && v_mat < 0.5) {
    // Lenses of about 8 cm: at the tip's leading edge, and at the top of the rudder's trailing edge.
    vec3 tipL = vec3(${(WING.le - 0.12).toFixed(3)}, -5.44, ${(WING.z - 5.44 * Math.tan(WING.dihedral)).toFixed(3)}), tipR = tipL * vec3(1.0, -1.0, 1.0);
    if (distance(v_body, tipL) < 0.09) L += 300.0 * vec3(1.0, 0.05, 0.02);
    else if (distance(v_body, tipR) < 0.09) L += 300.0 * vec3(0.05, 1.0, 0.35);
    else if (distance(v_body, vec3(${fs(finFS(TAIL.rudderTe, 72)).toFixed(3)}, 0.0, ${wl(72).toFixed(3)})) < 0.07) L += 300.0 * vec3(1.0);
  }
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
uniform mat4 u_model; uniform float u_cockpit; uniform mat4 u_vp; uniform vec2 u_hub;    // hub (x, z) in body axes
out vec2 v_disc; out vec3 v_pos;
void main() {
  vec3 b = vec3(u_hub.x, a_disc.x * ${PROP_R.toFixed(4)}, u_hub.y + a_disc.y * ${PROP_R.toFixed(4)});
  v_disc = a_disc; v_pos = (u_model * vec4(b, 1.0)).xyz;
  gl_Position = u_vp * vec4(u_cockpit > 0.5 ? b : v_pos, 1.0);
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
/** The cabin's detail for a tier: high on desktop, medium on a phone, low if the governor steps down. */


export function createAircraft(gl, cockpitDetail = 1) {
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
  const model = new Float32Array(16), vp = new Float64Array(16), bodyVP = new Float32Array(16), parts = new Float32Array(5 * 16);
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
    // Project the cockpit directly from body space. Adding a sub-mm
    // needle offset to a 10 km world position in float32 lost the offset
    // before the view transform, so the gauges flickered on long finals.
    V[15] = 1;
    for (let c = 0; c < 4; c++) for (let rr = 0; rr < 4; rr++) vp[c * 4 + rr] = P[rr] * V[c * 4] + P[4 + rr] * V[c * 4 + 1] + P[8 + rr] * V[c * 4 + 2] + P[12 + rr] * V[c * 4 + 3];
    for (let row = 0; row < 4; row++) {
      for (let col = 0; col < 4; col++) {
        const j = col * 4, point = col === 3;
        bodyVP[j + row] = vp[row] * (model[j] - (point ? E[0] : 0))
          + vp[4 + row] * (model[j + 1] - (point ? E[1] : 0))
          + vp[8 + row] * (model[j + 2] - (point ? E[2] : 0)) + (point ? vp[12 + row] : 0);
      }
      vp[12 + row] -= vp[row] * E[0] + vp[4 + row] * E[1] + vp[8 + row] * E[2];
    }
    return bodyVP;
  }
  /**
   * A second aircraft, translucent: `f.vehicle.ghost` ({ body, pitch, roll, yaw, alpha }: the same pose a vehicle has,
   * checkride/ghost.js), the checkride's corrected flight flying alongside the pilot's replay. Always the outside of
   * the airframe, in the world's projection, blended at constant alpha over what was drawn (no depth written, so the
   * pilot's own aircraft and the world show through it); its control surfaces at its own controls. No shadow, no
   * propeller: a ghost.
   */
  function drawGhost(f) {
    const g = f.vehicle?.ghost;
    if (!g?.body) return;
    pose(g);
    surfaceTransforms(g.pitch ?? 0, g.roll ?? 0, g.yaw ?? 0, parts);
    gl.useProgram(prog.p);
    gl.uniformMatrix4fv(prog.uniforms.u_model, false, model);
    gl.uniformMatrix4fv(prog.uniforms["u_parts[0]"], false, parts);
    gl.uniformMatrix4fv(prog.uniforms.u_vp, false, f.viewProj);
    gl.uniform1f(prog.uniforms.u_cockpit, 0);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, regTex); gl.uniform1i(prog.uniforms.u_reg, 0);
    gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.depthMask(false); gl.disable(gl.CULL_FACE);
    gl.enable(gl.BLEND); gl.blendColor(0, 0, 0, g.alpha ?? 0.4); gl.blendFunc(gl.CONSTANT_ALPHA, gl.ONE_MINUS_CONSTANT_ALPHA);
    gl.bindVertexArray(vao);
    gl.drawElements(gl.TRIANGLES, mesh.indices.length, gl.UNSIGNED_INT, 0);
    gl.bindVertexArray(null);
    gl.depthMask(true); gl.disable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ZERO);
    state.ghostDrawn = true;
    // The pilot's own pose back for whatever reads it after (the lamp, the shadows pose again anyway).
    if (f.vehicle.body) { pose(f.vehicle); surfaceTransforms(f.vehicle.pitch ?? 0, f.vehicle.roll ?? 0, f.vehicle.yaw ?? 0, parts); }
  }
  // The cockpit draws the airframe as the interior around the pilot. Chase and tower are outside, so the airplane is an ordinary object. The eye view draws no airframe at all.
  const cockpit = (f) => f.vehicle.view === "cockpit";
  // The landing light: in the left wing's leading edge (172P), aimed 4 degrees down from the body axis; 100,000 cd with a
  // beam about 14 degrees wide (CHOSEN, the order of a PAR-36 landing lamp); on when the street lights are (render.js
  // lightsOn: from civil dusk), as a pilot would switch it on at night (ILLUSTRATIVE rule: the sim has no light switch).
  const LAMP = { body: [WING.le, -2.3, WING.z - 2.3 * Math.tan(WING.dihedral)], aim: [Math.cos(4 * D), 0, Math.sin(4 * D)], intensity: 100000, cosHalf: Math.cos(7 * D) };
  const lampOut = { position: [0, 0, 0], direction: [0, 0, 0], intensity: 0, cosHalf: LAMP.cosHalf };
  return {
    prepare(cabin) {
      if (!panel3d && !state.cockpitError) { try { panel3d = createC172Cockpit(gl, cockpitDetail); } catch (err) { state.cockpitError = String(err?.message ?? err); console.warn("172 cockpit: " + state.cockpitError); return; } }
      panel3d?.prepare(cabin);
    },
    /** The planes of the cockpit's projection (cockpitVP), drawn in the front depth range; null from outside. */
    frontPlanes: (f) => (cockpit(f) ? [0.05, 40] : null),
    /** For checks: what was drawn, and in the cockpit the screen heights (NDC y) of the glareshield's sill on the
     * centreline and of the scene's origin (the runway 16 threshold): the runway is clear while it is above the sill. */
    inspect: () => ({ aircraft: "c172", drawn: state.drawn, ghost: !!state.ghostDrawn, view: state.view, vertices: state.vertices, triangles: state.triangles, drawCalls: state.drawn ? 2 + (state.cockpitCalls ?? 0) : 0,
      sillY: state.sillY, thresholdY: state.thresholdY, worldFraction: state.worldFraction ?? 1,
      // The opaque edge in front of the pilot, left to right, in NDC: the glareshield lip or the cowl crown, whichever is higher.
      edge: state.edge ? state.edge.map((p) => ({ x: p.x, y: p.y })) : null, compass: state.compass ?? null,
      cockpit: panel3d && state.cockpitCalls ? { ...panel3d.stats, atlas: panel3d.atlasStats() } : null, cockpitError: state.cockpitError ?? null }),
    draw(f) {
      state.drawn = false; state.ghostDrawn = false;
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
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, regTex); gl.uniform1i(prog.uniforms.u_reg, 0);
      gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.depthMask(true); gl.disable(gl.BLEND); gl.disable(gl.CULL_FACE);
      // In the cockpit, the airframe's depth lies in front of everything in the world (it is nearer than the world's
      // near plane of 1 m); in the chase view it is an ordinary object.
      if (inCockpit) {
        gl.depthRange(0, 0.0005);
        const ndcY = (m, p) => { const w = m[3] * p[0] + m[7] * p[1] + m[11] * p[2] + m[15]; return (m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13]) / w; };
        const ndcX = (m, p) => { const w = m[3] * p[0] + m[7] * p[1] + m[11] * p[2] + m[15]; return w > 0.05 ? (m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12]) / w : null; }
        const world = (b) => [0, 1, 2].map((i) => model[12 + i] + model[i] * b[0] + model[4 + i] * b[1] + model[8 + i] * b[2]);
        // The cut-off straight ahead of the seat: the cowl's deck at the firewall or the glareshield's far edge.
        const eb = EYE_STATION.bl;
        state.sillY = Math.max(ndcY(vp, world(stationAt(0, eb, topWL(0, eb)))), ndcY(vp, world(stationAt(screenBaseFS(eb) + 0.5, eb, glareWL(screenBaseFS(eb) + 0.5, eb)))));
        state.thresholdY = ndcY(f.viewProj, [0, 0, 0]);
        state.worldFraction = Math.min(1, Math.max(0, (1 - state.sillY) / 2));
        // The dash the pilot cannot see through, left to right: the glareshield and the cowl's deck beyond it. NDC of the
        // world projection, the same one the runway lights use, so a light's screen position can be tested against this edge.
        state.edge = [-19, -13, -6.5, 0, 6.5, 13, 19].map((b) => {
          let best = null, ny = -Infinity;
          const consider = (station, waterline) => {
            if (waterline === null) return;
            const p = world(stationAt(station, b, waterline)), x = ndcX(f.viewProj, p);
            if (x === null) return;
            const yk = ndcY(f.viewProj, p);
            if (yk > ny) { ny = yk; best = { x, y: yk }; }
          };
          const base = screenBaseFS(b);
          consider(GLARE.lipFS, glareWL(GLARE.lipFS, b)); consider(base + 0.5, glareWL(base + 0.5, b));
          for (let station = Math.min(base, 7); station >= -36; station -= 6) consider(station, topWL(station, b));
          return best;
        }).filter(Boolean);
        // The compass's case stands on the glareshield in front of the world: its box on screen, NDC of the same projection.
        const box = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
        for (let k = 0; k < 8; k++) {
          const p = world(stationAt(COMPASS.fs + (k & 1 ? 1 : -1) * COMPASS.half[0], COMPASS.bl + (k & 2 ? 1 : -1) * COMPASS.half[1], COMPASS.wl + (k & 4 ? 1 : -1) * COMPASS.half[2]));
          const x = ndcX(f.viewProj, p); if (x === null) continue;
          const y = ndcY(f.viewProj, p);
          box.x0 = Math.min(box.x0, x); box.x1 = Math.max(box.x1, x); box.y0 = Math.min(box.y0, y); box.y1 = Math.max(box.y1, y);
        }
        state.compass = Number.isFinite(box.x0) ? box : null;
      } else { state.sillY = null; state.thresholdY = null; state.worldFraction = 1; state.edge = null; state.compass = null; }
      gl.bindVertexArray(vao);
      const first = inCockpit ? mesh.cockpitOffset : 0;
      state.triangles = (mesh.indices.length - first) / 3;
      gl.drawElements(gl.TRIANGLES, mesh.indices.length - first, gl.UNSIGNED_INT, first * 4);
      gl.bindVertexArray(null);
      gl.depthRange(0, 1);
      state.drawn = true; state.view = veh.view;
      // The C172 shell, cabin and live panel form one model.
      state.cockpitCalls = 0;
      // In every window's shape: a tall phone that shows its own large dials over the view (veh.panel3d false) still
      // sits in the same cabin, at the same eye; without it the cowl hung in the air under the dials.
      if (inCockpit) {
        if (!panel3d) this.prepare();
        if (!panel3d) return;
        const draw = () => panel3d.draw(f, model, bodyVP, veh);
        if (f.drawCabin) f.drawCabin(draw); else draw();
        state.cockpitCalls = panel3d.stats.drawCalls;
      }
    },
    drawLate(f) {
      this.drawPropeller(f);
      drawGhost(f);
    },
    drawPropeller(f) {
      const veh = f.vehicle;
      if (!veh?.body || veh.view === "eye") return;
      // Blade angle from the engine speed estimate, integrated over simulation time; blur over a 1/60 s shutter.
      const w = (veh.rpm ?? 0) * 2 * Math.PI / 60;
      if (state.lastSeconds !== null) state.angle = (state.angle + w * Math.max(0, f.seconds - state.lastSeconds)) % (2 * Math.PI);
      state.lastSeconds = f.seconds;
      const inCockpit = cockpit(f);
      // From the seat a propeller over about 900 rpm is not seen (its disc is a faint shimmer at most): the painted tips'
      // ring and the arc of the blade over the cowling (the "ring" and "sliver" of the phone's screenshots) are not drawn.
      if (inCockpit && (veh.rpm ?? 0) > 900) return;
      gl.useProgram(propProg.p);
      gl.uniformMatrix4fv(propProg.uniforms.u_model, false, model);
      gl.uniformMatrix4fv(propProg.uniforms.u_vp, false, inCockpit ? cockpitVP(f) : f.viewProj);
      gl.uniform1f(propProg.uniforms.u_cockpit, inCockpit ? 1 : 0);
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
