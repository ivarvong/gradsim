// The vertical tails: on each nacelle a fixed stub and the all-moving rudder above it (lines.js FIN: their corners, measured), 2.5 %
// biconvex. The rudder turns on a spindle along its span; input `rudder` (rad, trailing edge right positive), +-20 deg [SRC:
// Moes02 Table 1 p. 6].
import { linspace, cosspace, add, sub, mul, unit, cross } from "../geom/kernel.js";
import { B, FIN, finAt } from "./lines.js";
import { nacDist } from "./shape.js";

const GAP = 0.012, SPAN = 1.9;
export function generate(model) {
  const D = Math.sqrt(model.detail), M = (n) => model.mat(n);
  const ch = model.chart("fin", { kind: "fin" });
  for (const side of [-1, 1]) {
    const L = side < 0 ? "L" : "R", at = (q) => B(q[0], q[1], side * q[2]);
    const nrm = (() => { const n = unit(cross(sub(at(FIN.TB), at(FIN.LB)), sub(at(FIN.LT), at(FIN.LB)))); return n[2] * side < 0 ? mul(n, -1) : n; })();   // outboard
    const F = (q) => (q <= 0 ? 0 : q >= 1 ? 1 : q * (2 - q));
    // Chord lines run from the leading to the trailing edge along the rudder's base below it and its tip above: eta -1 .. 0 is
    // the stub (from inside the nacelle to the split), 0 .. 1 the rudder.
    const edge = (eta) => {
      const hAt = (b, t) => b[1] + (eta >= 0 ? (t[1] - b[1]) * eta : 0.95 * eta), hl = hAt(FIN.LB, FIN.LT), ht = hAt(FIN.TB, FIN.TT), a = finAt(hl).le, b = finAt(ht).te;
      return [[a[0], hl, a[1]], [b[0], ht, b[1]]];
    };
    const pt = (xi, eta, sg) => {
      const [a, b] = edge(eta), h = 2 * FIN.tc * (b[0] - a[0]) * xi * (1 - xi) * F((1 - eta) / 0.027);
      return add(at(a.map((v, k) => v + (b[k] - v) * xi)), mul(nrm, sg * h));
    };
    const xs = cosspace(0, 1, Math.round(48 * D));
    const make = (part, e0, e1, clip) => {
      const es = linspace(e0, e1, Math.max(6, Math.round((e1 - e0) * SPAN / (0.06 / D))));
      // xi aft x eta up points inboard on the right: the outboard face is flipped there.
      part.surface((xi, eta) => pt(xi, eta, 1), xs, es, { mat: M("ironBall"), chart: ch.id, clip, flip: side > 0 });
      part.surface((xi, eta) => pt(xi, eta, -1), xs, es, { mat: M("ironBall"), chart: ch.id, clip, flip: side < 0 });
    };
    // ---- The stub, cut off below by its lower edge (lines.js FIN heel, toe, clear) and by the nacelle.
    const heelS = finAt(FIN.heel).te[0], low = [FIN.clear, FIN.toe, [heelS, FIN.heel]];
    const under = (s) => { if (s < low[0][0]) return -9; const k = s < low[1][0] ? 0 : 1, a = low[k], b = low[k + 1]; return a[1] + (b[1] - a[1]) * (s - a[0]) / (b[0] - a[0]); };
    const s0 = B(0, 0, 0)[0], clipS = (xi, eta) => { const p = pt(xi, eta, 0), s = s0 - p[0]; return Math.min(nacDist(s, p[1], p[2]), p[1] - under(s)); };
    const stub = model.part("finStub" + L), g = GAP / 2 / SPAN;
    make(stub, -1, -g, clipS);
    // Its lower edge closed, and its top: flat caps.
    const lowPt = (s, sg) => { const h = under(s), { le, te } = finAt(h), xi = (s - le[0]) / (te[0] - le[0]); return add(at([s, h, le[1] + (te[1] - le[1]) * xi]), mul(nrm, sg * 2 * FIN.tc * (te[0] - le[0]) * xi * (1 - xi))); };
    stub.surface((s, t) => { const a = lowPt(s, 1), b = lowPt(s, -1); return add(a, mul(sub(b, a), t)); }, [...linspace(FIN.clear[0], FIN.toe[0], 6), ...linspace(FIN.toe[0] + 0.05, heelS - 0.005, 6)], [0, 1], { mat: M("ironBall"), double: true });
    stub.surface((xi, t) => { const a = pt(xi, -g, 1), b = pt(xi, -g, -1); return add(a, mul(sub(b, a), t)); }, xs, [0, 1], { mat: M("ironBall"), flip: side > 0 });
    // ---- The rudder (all-moving).
    const base = (xi) => pt(xi, 0, 0), up = (() => { const c = unit(sub(base(1), base(0))), v = sub(pt(0, 1, 0), base(0)); return unit(sub(v, mul(c, v[0] * c[0] + v[1] * c[1] + v[2] * c[2]))); })();
    const rud = model.part("rudder" + L, { anim: { hinge: { point: base(FIN.hinge), axis: up }, input: "rudder", clamp: [-FIN.travel, FIN.travel] } });
    make(rud, g, 1, null);
    rud.surface((xi, t) => { const a = pt(xi, g, 1), b = pt(xi, g, -1); return add(a, mul(sub(b, a), t)); }, xs, [0, 1], { mat: M("ironBall"), flip: side < 0 });
  }
}
