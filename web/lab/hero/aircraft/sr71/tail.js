// The vertical tails: on each nacelle a fixed stub and the all-moving rudder above it, canted 15 deg inboard, 2.5 %
// biconvex (lines.js FIN, with sources). The rudder turns on a spindle along its span at 40 % of its root chord [E];
// input `rudder` (rad, trailing edge right positive), +-20 deg [SRC: Moes02 Table 1 p. 6].
import { linspace, cosspace, merge, add, mul, unit, clamp } from "../geom/kernel.js";
import { B, NAC, FIN, nacCentre } from "./lines.js";
import { nacDist } from "./shape.js";

const GAP = 0.012;
export function generate(model) {
  const D = Math.sqrt(model.detail), M = (n) => model.mat(n);
  const ch = model.chart("fin", { kind: "fin" });
  for (const side of [-1, 1]) {
    const L = side < 0 ? "L" : "R";
    const c = nacCentre(FIN.rootLE);
    const o = B(FIN.rootLE, c.h, side * c.z);                 // the theoretical root's leading edge, on the nacelle's centre line
    const up = [0, Math.cos(FIN.cant), -side * Math.sin(FIN.cant)], aft = [-1, 0, 0], nrm = unit([0, Math.sin(FIN.cant), side * Math.cos(FIN.cant)]);   // span, chord, and the fin's outboard normal
    const le = (eta) => (FIN.tipLE - FIN.rootLE) * eta / FIN.span;   // the LE's distance aft of the root's at span eta (fin plane)
    const chord = (eta) => FIN.root + (FIN.tip - FIN.root) * eta / FIN.span;
    // A point of the fin at chord fraction xi, span eta, on the side sg (+1 outboard face).
    const F = (q) => (q <= 0 ? 0 : q >= 1 ? 1 : q * (2 - q));
    const pt = (xi, eta, sg) => {
      const c0 = chord(eta), h = 2 * FIN.tc * c0 * xi * (1 - xi) * F((FIN.span - eta) / 0.05);
      return add(add(o, add(mul(aft, le(eta) + xi * c0), mul(up, eta))), mul(nrm, sg * h));
    };
    const xs = cosspace(0, 1, Math.round(48 * D));
    const make = (part, e0, e1, clip) => {
      const es = linspace(e0, e1, Math.max(6, Math.round((e1 - e0) / (0.06 / D))));
      // xi aft x eta up points inboard on the right: the outboard face is flipped there.
      part.surface((xi, eta) => pt(xi, eta, 1), xs, es, { mat: M("ironBall"), chart: ch.id, clip, flip: side > 0 });
      part.surface((xi, eta) => pt(xi, eta, -1), xs, es, { mat: M("ironBall"), chart: ch.id, clip, flip: side < 0 });
    };
    // ---- The stub, from inside the nacelle to the rudder's root.
    const stub = model.part("finStub" + L);
    make(stub, 0.55, FIN.movRoot - GAP / 2, (xi, eta) => { const p = pt(xi, eta, 0); return nacDist(FIN.rootLE + (o[0] - p[0]), p[1], p[2]); });
    // Its top: a flat cap.
    stub.surface((xi, t) => { const a = pt(xi, FIN.movRoot - GAP / 2, 1), b = pt(xi, FIN.movRoot - GAP / 2, -1); return add(a, mul(add(b, mul(a, -1)), t)); }, xs, [0, 1], { mat: M("ironBall"), flip: side > 0 });
    // ---- The rudder (all-moving).
    const piv = pt(0.0, FIN.movRoot, 0), pivot = add(piv, mul(aft, 0.40 * chord(FIN.movRoot)));
    const rud = model.part("rudder" + L, { anim: { hinge: { point: pivot, axis: up }, input: "rudder", clamp: [-FIN.travel, FIN.travel] } });
    make(rud, FIN.movRoot + GAP / 2, FIN.span, null);
    rud.surface((xi, t) => { const a = pt(xi, FIN.movRoot + GAP / 2, 1), b = pt(xi, FIN.movRoot + GAP / 2, -1); return add(a, mul(add(b, mul(a, -1)), t)); }, xs, [0, 1], { mat: M("ironBall"), flip: side < 0 });
    void clamp; void merge; void NAC;
  }
}
