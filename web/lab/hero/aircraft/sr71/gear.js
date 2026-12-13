// The landing gear, down: the nose leg with two wheels side by side, each main leg with three on one axle under a fork
// that straddles the middle wheel (lines.js GEAR: the main axle's station from the wells' [SRC: TMX2880 pp. 2-3];
// everything else [E: PHOTO]). The tyres are silver (aluminium-filled rubber) [E: PHOTO].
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

export function generate(model) {
  const M = (n) => model.mat(n), g = GEAR.groundH;
  // ---- Nose gear.
  {
    const n = GEAR.nose, part = model.part("gearNose"), axle = B(n.s, g + n.tyreR, 0);
    const top = B(n.s - 0.35, skinAt(n.s - 0.35, 0).bot + 0.25, 0);
    part.tube([top, add(axle, [0.06, n.tyreR * 0.25, 0])], (t) => 0.085 - 0.02 * t, { segs: 20, mat: M("gearMetal"), caps: "flat" });
    part.tube([add(axle, [0.06, n.tyreR * 0.85, 0]), add(axle, [0.0, 0, 0])], 0.06, { segs: 16, mat: M("chromeOleo"), caps: "round" });
    part.tube([add(axle, [0, 0, -n.pitch - n.tyreW / 2]), add(axle, [0, 0, n.pitch + n.tyreW / 2])], 0.032, { segs: 14, mat: M("steelDark"), caps: "flat" });
    for (const sg of [-1, 1]) wheel(part, model, add(axle, [0, 0, sg * n.pitch]), n.tyreR, n.tyreW);
  }
  // ---- Main gear.
  for (const side of [-1, 1]) {
    const m = GEAR.main, part = model.part(side < 0 ? "gearMainL" : "gearMainR"), axle = B(m.s, g + m.tyreR, side * m.z);
    const top = B(m.s - 0.25, skinAt(m.s - 0.25, side * m.z).bot + 0.25, side * m.z);
    const forkTop = add(axle, [0.02, m.tyreR + 0.16, 0]);
    part.tube([top, forkTop], (t) => 0.115 - 0.02 * t, { segs: 22, mat: M("gearMetal"), caps: "flat" });
    // The oleo's chromed piston, the fork's crown and its two arms down either side of the middle wheel.
    part.tube([add(forkTop, [0, 0.55, 0]), add(forkTop, [0, 0.02, 0])], 0.083, { segs: 20, mat: M("chromeOleo"), caps: "none" });
    part.rbox(add(forkTop, [0, -0.03, 0]), [0.10, 0.05, m.tyreW / 2 + 0.06], 0.02, { mat: M("gearMetal") });
    for (const sg of [-1, 1]) part.tube([add(forkTop, [0, -0.05, sg * (m.tyreW / 2 + 0.03)]), add(axle, [0, 0, sg * (m.tyreW / 2 + 0.03)])], 0.034, { segs: 12, mat: M("gearMetal"), caps: "round" });
    part.tube([add(axle, [0, 0, -m.pitch - m.tyreW / 2]), add(axle, [0, 0, m.pitch + m.tyreW / 2])], 0.04, { segs: 14, mat: M("steelDark"), caps: "flat" });
    for (const k of [-1, 0, 1]) wheel(part, model, add(axle, [0, 0, k * m.pitch]), m.tyreR, m.tyreW);
    // A drag brace from the leg forward and up into the well [E].
    part.tube([add(top, [0.9, -0.05, 0]), add(forkTop, [0.04, 0.75, 0])], 0.035, { segs: 12, mat: M("gearMetal"), caps: "round" });
  }
  void mul; void linspace;
}
