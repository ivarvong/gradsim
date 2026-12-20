// The propeller and spinner: a two-blade fixed-pitch aluminium propeller of the McCauley 1C160/DTM7557 kind (75 in
// diameter, 57 in pitch [TCDS 3A12]) and its spinner with the blade slots, bulkhead and screws.
//
// SOURCES. Diameter and pitch: TCDS 3A12 (the designation DTM7557 is diameter 75, pitch 57 at the 75 % station). The
// geometric pitch angle at radius r is atan(pitch / (2 pi r)) (17.9 degrees at 75 %); inboard of 20 % it is held, the
// shank there being round. Planform, thickness and section are [E]: a flat-faced (Clark-Y-like) section 7 % thick at
// 75 % radius thickening to a round shank, chord greatest (6 in) at 45 % radius, an elliptical tip: the shape of such
// blades in photographs, original numbers. Spinner: lines.js PROP (radius 5.9 in, tip FS -51) [GEOM]; its base is set
// 6 mm ahead of the nose bowl's face as lines.js has it, and the blades' plane 50 mm ahead of the base.
//
// Parts: "prop" (blades and hub) and "spinner" (shell, bulkhead, screws); both turn about the thrust line, input
// "propAngle", positive clockwise seen from the cockpit (right-handed about +x). model.meta.propDisc is set for the
// renderer's blurred disc.
import { Part, add, mul, linspace, cosspace, merge, spline1, sdRoundRect, clamp, mix, IN } from "../geom/kernel.js";
import { PROP, COWL } from "./lines.js";
import { surf, bolt, screw } from "./gear-util.js";

export const MATERIALS = [
  { name: "propFace", baseColor: [0.62, 0.63, 0.64], metallic: 1, roughness: 0.30, coat: 0, kind: "metal", grain: "brushed" },   // the cambered (forward) face: bare, satin
  { name: "propBack", baseColor: [0.018, 0.018, 0.019], metallic: 0, roughness: 0.85, coat: 0, kind: "plain", f0cut: 0.5 },       // the flat (aft) face: matt black against glare
  { name: "propTipWhite", baseColor: [0.78, 0.78, 0.76], metallic: 0, roughness: 0.5, coat: 0, kind: "plain" },
  { name: "propTipRed", baseColor: [0.55, 0.03, 0.025], metallic: 0, roughness: 0.5, coat: 0, kind: "plain" },
  { name: "spinnerPaint", baseColor: [0.80, 0.80, 0.78], metallic: 0, roughness: 0.3, coat: 1, kind: "plain", grain: "orangepeel" },
];

const R = PROP.radius, PITCH = 57 * IN;
/** Where things are along the thrust line (B x): the spinner's base just clear of the nose bowl, the blades' plane, the tip. */
export const SPIN = (() => { const base = Math.max(COWL.faceX + COWL.dome(0.3) + 0.012, PROP.hub[0] - 0.050), plane = base + 0.050; return { base, plane, tip: Math.max(PROP.spinnerTip[0], base + 0.27), r: PROP.spinnerRadius, y: PROP.hub[1] }; })();

const chordOf = spline1([0.058, 0.10, 0.16, 0.25, 0.35, 0.45, 0.60, 0.75, 0.88, 0.94], [0.086, 0.086, 0.094, 0.122, 0.144, 0.152, 0.146, 0.129, 0.103, 0.086], "mono");
const thickOf = spline1([0.058, 0.10, 0.16, 0.25, 0.35, 0.45, 0.60, 0.75, 0.90, 1.0], [1.0, 1.0, 0.70, 0.33, 0.18, 0.125, 0.09, 0.072, 0.058, 0.05], "mono");
const TIP0 = 0.925;
/** Chord (m) at the fraction rho of the radius, with the elliptical tip. */
export const bladeChord = (rho) => chordOf(Math.min(rho, 0.94)) * (rho > TIP0 ? Math.sqrt(Math.max(0, 1 - ((rho - TIP0) / (1 - TIP0)) ** 2)) * 0.93 + 0.07 * (1 - (rho - TIP0) / (1 - TIP0)) : 1);
const pitchAngle = (rho) => Math.atan(PITCH / (2 * Math.PI * Math.pow(rho ** 4 + 0.2 ** 4, 0.25) * R));
const yt1 = (x) => 2.5 * (0.2969 * Math.sqrt(Math.max(0, x)) - 0.1260 * x - 0.3516 * x * x + 0.2843 * x ** 3 - 0.1036 * x ** 4);   // half thickness for unit thickness

/** The blade along +y from the hub: (rho, w) with w in [-1, 1] round the section (0 the leading edge, w > 0 the
 *  cambered forward face, w < 0 the flat aft face). */
function blade(rho, w) {
  const r = rho * R, c = bladeChord(rho), tau = thickOf(rho), s = 1 - clamp((rho - 0.10) / 0.20), s2 = s * s * (3 - 2 * s);
  const x = (1 - Math.cos(Math.PI * Math.abs(w))) / 2, up = w >= 0;
  const foil = (up ? 1.85 : -0.15) * yt1(x), round = (up ? 0.5 : -0.5) * Math.sqrt(Math.max(0, 1 - (2 * x - 1) ** 2));
  const h = (mix(foil, round, s2) - 0.40 * (1 - s2)) * tau * c, cc = (mix(0.40, 0.5, s2) - x) * c;
  const b = pitchAngle(rho), sb = Math.sin(b), cb = Math.cos(b);
  return [SPIN.plane + sb * cc + cb * h, SPIN.y + r, cb * cc - sb * h];
}

export function generate(model) {
  const M = (n) => model.mat(n), d = Math.sqrt(model.detail);
  const anim = { hinge: { point: [SPIN.plane, SPIN.y, 0], axis: [1, 0, 0] }, input: "propAngle" };
  const prop = model.part("prop", { anim }), spinner = model.part("spinner", { anim });

  // ---- One blade, in bands along the radius so the tip's stripes are cut cleanly; then its twin, half a turn round.
  const one = new Part(model, "blade", {});
  const bands = [[0.058, 0.86, null], [0.86, 0.905, "propTipWhite"], [0.905, 0.955, "propTipRed"], [0.955, 0.9992, "propTipWhite"]];
  for (const [a, b, tip] of bands) {
    const us = a < 0.5 ? merge([linspace(a, 0.30, Math.round(26 * d)), linspace(0.30, b, Math.round(40 * d))]) : (b > 0.99 ? cosspace(a, b, Math.round(14 * d), 0.5) : linspace(a, b, Math.max(3, Math.round(5 * d))));
    const axis = (rho) => [SPIN.plane, SPIN.y + rho * R, 0];
    surf(one, blade, us, cosspace(0, 1, Math.round(22 * d)), { mat: M(tip ?? "propFace") }, axis);
    surf(one, blade, us, cosspace(-1, 0, Math.round(16 * d)), { mat: M(tip ?? "propBack") }, axis);
  }
  const half = (p) => [p[0], 2 * SPIN.y - p[1], -p[2]], halfN = (n) => [n[0], -n[1], -n[2]];
  prop.copy(one); prop.copy(one, half, halfN);
  // The hub: a forged boss between the shanks, six bolts and the crush plate on its face.
  const hub = { origin: [SPIN.plane, SPIN.y, 0], axis: [1, 0, 0] };
  prop.lathe([[0.020, -0.052], [0.058, -0.052], [0.064, -0.046], [0.064, 0.046], [0.058, 0.052], [0.050, 0.052], [0.050, 0.058], [0.020, 0.058], [0, 0.058]], { ...hub, segs: 40, mat: M("propFace") });
  // The spacer back to the crankshaft's flange, through the nose bowl.
  prop.lathe([[0.052, -0.125], [0.052, -0.052]], { ...hub, segs: 32, mat: M("steelDark") });
  for (let k = 0; k < 6; k++) { const a = k * Math.PI / 3 + 0.26; bolt(prop, [SPIN.plane + 0.058, SPIN.y + 0.036 * Math.cos(a), 0.036 * Math.sin(a)], [1, 0, 0], 0.0085, 0.007, M("steelDark")); }

  // ---- The spinner: an ogive shell slotted from its base for each blade, its inside, the bulkhead it screws to.
  const L = SPIN.tip - SPIN.base, rs = (t) => SPIN.r * Math.pow(Math.max(0, 1 - Math.pow(t, 2.2)), 0.55);   // r06: (1 - t^1.7)^0.68 read as a pointed cone; fuller, a rounded tip [E, photographs]
  const shell = (inset) => (t, a) => { const r = Math.max(0, rs(t) - inset); return [SPIN.base + 0.003 + t * (L - 0.003), SPIN.y + r * Math.cos(a), r * Math.sin(a)]; };
  const tp = (SPIN.plane - SPIN.base - 0.003) / (L - 0.003), slotW = 0.112;
  const slot = (fn) => (t, a) => {
    const p = fn(t, a); let m = 1e9;
    for (const a0 of [0, Math.PI]) { let da = a - a0; da = Math.atan2(Math.sin(da), Math.cos(da)); m = Math.min(m, sdRoundRect(p[0] - (SPIN.plane - 0.05), da * SPIN.r, 0.05 + slotW / 2 + 0.004, slotW / 2, slotW / 2)); }
    return m;
  };
  const ts = merge([linspace(0, Math.min(0.5, tp * 2.6), Math.round(34 * d)), cosspace(Math.min(0.5, tp * 2.6), 1, Math.round(30 * d), 0.4)]), as = linspace(0, 2 * Math.PI, Math.round(120 * d));
  const cen = (t) => [SPIN.base + t * L, SPIN.y, 0];
  const sr = surf(spinner, shell(0), ts, as, { mat: M("spinnerPaint"), clip: slot(shell(0)) }, cen);
  for (const loop of sr.loops) spinner.rim(loop, [[0, 0], [0.0003, -0.0004], [0.0003, -0.0016]], { mat: M("aluminium") });
  surf(spinner, shell(0.0016), ts, as, { mat: M("aluminium"), clip: slot(shell(0.0016)), inward: true }, cen);
  // The bulkhead (backplate): a spun disc with a forward flange inside the shell's base; the slot's filler behind each blade.
  spinner.lathe([[0.030, 0], [SPIN.r - 0.004, 0], [SPIN.r - 0.0018, 0.002], [SPIN.r - 0.0018, 0.024], [SPIN.r - 0.0034, 0.024], [SPIN.r - 0.0034, 0.004], [SPIN.r - 0.006, 0.0025], [0.030, 0.0025]], { origin: [SPIN.base, SPIN.y, 0], axis: [1, 0, 0], segs: 72, mat: M("aluminium") });
  // The screws that hold the shell to the bulkhead's flange, between the slots.
  const ns = 5;
  for (const a0 of [0, Math.PI]) for (let k = 0; k < ns; k++) {
    const a = a0 + 0.62 + (Math.PI - 1.24) * k / (ns - 1), t = 0.012 / L, r = rs(t), n = [0.12, Math.cos(a), Math.sin(a)];
    screw(spinner, [SPIN.base + 0.003 + t * (L - 0.003), SPIN.y + r * Math.cos(a), r * Math.sin(a)], n, 0.0048, M("steel"), M("steelDark"));
  }
  model.meta.propDisc = {
    centre: [SPIN.plane, SPIN.y, 0], axis: [1, 0, 0], radius: R,
    // The blur starts inside the spinner (it is depth-tested against it), so the blade roots in the spinner's cutouts
    // blur too (r04: the cutouts showed empty while the blades were hidden behind the disc).
    hubRadius: 0.5 * rs(tp), bladeCount: 2, bladeChordFraction: bladeChord(0.75) / R,
    chord: { root: bladeChord(0.2), at75: bladeChord(0.75), tip: bladeChord(0.97) }, pitch: PITCH, rotation: "clockwise seen from the cockpit: positive about +x",
    tipBands: [[0.86, 0.905, "white"], [0.905, 0.955, "red"], [0.955, 1, "white"]],
  };
  void add; void mul;
}
