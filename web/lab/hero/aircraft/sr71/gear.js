// The landing gear, down: the nose leg with two wheels side by side, each main leg with three on one axle under a fork
// that straddles the middle wheel (lines.js GEAR: where the wheels stand and their sizes; the legs [E: PHOTO]). The tyres are silver (aluminium-filled rubber) [E: PHOTO].
import { add, mul, linspace } from "../geom/kernel.js";
import { B, GEAR } from "./lines.js";
import { skinAt } from "./shape.js";

/** A wheel (tyre and hub) on an axle along z at centre c, radius R, width W. */
function wheel(part, model, c, R, W) {
  const M = (n) => model.mat(n), segs = Math.round(48 * Math.sqrt(model.detail));
  const h = W / 2, rr = 0.11 * R / 0.415;
  // The tyre's section: bead, sidewall bulging out, the shoulder rounded, a flat-ish crown.
  const tyre = [[R - rr, -h * 0.82], [R - rr * 0.55, -h * 0.98], [R - rr * 0.2, -h * 0.94], [R - 0.012, -h * 0.72], [R, -h * 0.35], [R, h * 0.35], [R - 0.012, h * 0.72], [R - rr * 0.2, h * 0.94], [R - rr * 0.55, h * 0.98], [R - rr, h * 0.82]];
  part.lathe(tyre, { origin: c, axis: [0, 0, 1], segs, mat: M("tyreSilver") });
  // The hub: a dished wheel half each side.
  for (const sg of [-1, 1]) {
    const hub = [[R - rr, sg * h * 0.82], [R - rr - 0.012, sg * h * 0.84], [R * 0.55, sg * h * 0.70], [R * 0.30, sg * h * 0.80], [R * 0.16, sg * h * 0.95], [0.001, sg * h * 0.95]];
    part.lathe(sg > 0 ? hub : hub.slice().reverse(), { origin: c, axis: [0, 0, 1], segs, mat: M("wheelHub") });
  }
}

// The wells: openings in the lower skin [E: PHOTO: the mains retract inboard into the body's sides, the nose aft into
// the forebody under the cockpits], in plan (s, |z|), and how deep they go.
export const WELLS = {
  nose: { s0: GEAR.nose.s - 0.95, s1: GEAR.nose.s + 0.45, z0: 0, z1: 0.30, depth: 0.55 },
  // The mains' big inboard doors close again once the gear is down; what stays open is the slot the leg swings
  // through, with the leg's door hanging outboard of it: 1.47 m long, 12 deg out from the upright [P976: from ahead].
  main: { s0: GEAR.main.s - 0.75, s1: GEAR.main.s + 0.55, z0: GEAR.main.z - 0.32, z1: GEAR.main.z + 0.36, depth: 0.42 },
};
/** What the lower skin keeps (positive outside the wells' openings): a box's signed distance in plan. */
export function wellClip(s, az) {
  let d = 1;
  for (const w of Object.values(WELLS)) {
    const z0 = w.z0 === 0 ? -w.z1 : w.z0;
    const qs = Math.abs(s - (w.s0 + w.s1) / 2) - (w.s1 - w.s0) / 2, qz = Math.abs(az - (z0 + w.z1) / 2) - (w.z1 - z0) / 2;
    d = Math.min(d, Math.hypot(Math.max(qs, 0), Math.max(qz, 0)) + Math.min(Math.max(qs, qz), 0));
  }
  return d;
}

/** A well: walls up from the lower skin's opening and a ceiling; and its doors, open (both faces). */
function well(model, part, w, side, doors) {
  const M = (n) => model.mat(n), D = Math.sqrt(model.detail);
  const bot = (s, z) => skinAt(s, z).bot, deep = (s, z) => { const k = skinAt(s, z); return Math.min(w.depth, 0.85 * (k.top - k.bot)); };
  const zA = w.z0 === 0 ? -w.z1 : side * w.z0, zB = w.z0 === 0 ? w.z1 : side * w.z1, zl = Math.min(zA, zB), zh = Math.max(zA, zB);
  const ns = Math.max(8, Math.round((w.s1 - w.s0) / (0.06 / D))), nz = Math.max(6, Math.round((zh - zl) / (0.06 / D)));
  const ss = linspace(w.s0, w.s1, ns), zs = linspace(zl, zh, nz), ts = linspace(0, 1, 6);
  const o = { mat: M("wellDark"), double: true };
  part.surface((s, z) => B(s, bot(s, z) + deep(s, z), z), ss, zs, o);
  for (const z of [zl, zh]) part.surface((s, t) => B(s, bot(s, z) + t * deep(s, z), z), ss, ts, o);
  for (const s of [w.s0, w.s1]) part.surface((z, t) => B(s, bot(s, z) + t * deep(s, z), z), zs, ts, o);
  for (const { hingeZ, width, angle, s0, s1 } of doors) {
    const sg = Math.sign(width), W = Math.abs(width), dy = -Math.sin(angle), dz = sg * Math.cos(angle), ny = -Math.cos(angle), nz2 = -sg * Math.sin(angle);
    const pt = (s, u, off) => B(s, bot(s, hingeZ) - 0.005 + u * W * dy - off * ny, hingeZ + u * W * dz - off * nz2);
    const us = linspace(s0, s1, Math.max(6, Math.round((s1 - s0) / (0.08 / D)))), vs = linspace(0, 1, 6);
    part.surface((s, u) => pt(s, u, 0), us, vs, { mat: M("ironBall"), double: true });
    part.surface((s, u) => pt(s, u, 0.03), us, vs, { mat: M("wellDark"), double: true });
  }
}

export function generate(model) {
  const M = (n) => model.mat(n);
  // ---- Wells and doors [E: PHOTO].
  {
    const w = WELLS.nose;
    well(model, model.part("gearNoseWell"), w, 1, [-1, 1].map((sg) => ({ hingeZ: sg * w.z1, width: sg * 0.32, angle: 88 * Math.PI / 180, s0: w.s0 + 0.05, s1: w.s1 - 0.05 })));
    for (const side of [-1, 1]) {
      const m = WELLS.main;
      well(model, model.part(side < 0 ? "gearMainWellL" : "gearMainWellR"), m, side, [{ hingeZ: side * (GEAR.main.z + 0.12), width: side * 1.47, angle: 78 * Math.PI / 180, s0: m.s0 + 0.10, s1: m.s1 - 0.25 }]);
    }
  }
  // ---- Nose gear.
  {
    const n = GEAR.nose, g = GEAR.ground(n.s), part = model.part("gearNose"), axle = B(n.s, g + n.tyreR, 0);
    const top = B(n.s - 0.35, skinAt(n.s - 0.35, 0).bot + 0.25, 0);
    part.tube([top, add(axle, [0.06, n.tyreR * 0.25, 0])], (t) => 0.085 - 0.02 * t, { segs: 20, mat: M("gearMetal"), caps: "flat" });
    part.tube([add(axle, [0.06, n.tyreR * 0.85, 0]), add(axle, [0.0, 0, 0])], 0.06, { segs: 16, mat: M("chromeOleo"), caps: "round" });
    part.tube([add(axle, [0, 0, -n.pitch - n.tyreW / 2]), add(axle, [0, 0, n.pitch + n.tyreW / 2])], 0.032, { segs: 14, mat: M("steelDark"), caps: "flat" });
    for (const sg of [-1, 1]) wheel(part, model, add(axle, [0, 0, sg * n.pitch]), n.tyreR, n.tyreW);
  }
  // ---- Main gear.
  for (const side of [-1, 1]) {
    const m = GEAR.main, g = GEAR.ground(m.s), part = model.part(side < 0 ? "gearMainL" : "gearMainR"), axle = B(m.s, g + m.tyreR, side * m.z);
    const top = B(m.s - 0.25, skinAt(m.s - 0.25, side * m.z).bot + 0.25, side * m.z);
    const forkTop = add(axle, [0.02, m.tyreR + 0.16, 0]);
    part.tube([top, forkTop], (t) => 0.115 - 0.02 * t, { segs: 22, mat: M("gearMetal"), caps: "flat" });
    // The oleo's chromed piston, the fork's crown and its two arms down either side of the middle wheel.
    part.tube([add(forkTop, [0, 0.55, 0]), add(forkTop, [0, 0.02, 0])], 0.083, { segs: 20, mat: M("chromeOleo"), caps: "none" });
    part.rbox(add(forkTop, [0, -0.03, 0]), [0.10, 0.05, m.tyreW / 2 + 0.06], 0.02, { mat: M("gearMetal") });
    for (const sg of [-1, 1]) part.tube([add(forkTop, [0, -0.05, sg * (m.tyreW / 2 + 0.03)]), add(axle, [0, 0, sg * (m.tyreW / 2 + 0.03)])], 0.034, { segs: 12, mat: M("gearMetal"), caps: "round" });
    part.tube([add(axle, [0, 0, -m.pitch - m.tyreW / 2]), add(axle, [0, 0, m.pitch + m.tyreW / 2])], 0.04, { segs: 14, mat: M("steelDark"), caps: "flat" });
    for (const k of [-1, 0, 1]) wheel(part, model, add(axle, [0, 0, k * m.pitch]), m.tyreR, m.tyreW);
    // The side brace, from 0.6 m down the leg inboard and up into the body [P976: from ahead].
    { const at = B(m.s - 0.2, skinAt(m.s - 0.2, side * m.z).bot - 0.36, side * (m.z - 0.08)); part.tube([at, add(at, [0.05, 0.36, -side * 0.86])], 0.035, { segs: 12, mat: M("gearMetal"), caps: "round" }); }
  }
  void mul; void linspace;
}
