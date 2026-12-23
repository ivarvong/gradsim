// The nacelles: the shell (lines.js NAC_PROFILE about the canted centre line) that the wing passes through, the cowl
// lip turned in to the inlet's duct, the translating spike, the ejector's ring of free-floating flaps at the back and
// the J58's afterburner nozzle seen inside it.
//
// The spike is its own part on a slide along the inlet's axis: input `inlet.spikeL` / `inlet.spikeR`, 0 = full forward
// (subsonic, below Mach ~1.6) .. 1 = full aft (Mach 3.2), 0.862 lip radii of travel [SRC: CR163106; lines.js NAC].
import { linspace, cosspace, merge, unit, sub, cross } from "../geom/kernel.js";
import { B, NAC, nacCentre, nacR, spikeAxis } from "./lines.js";

export const MATERIALS = [
  // The spike's bleed band: the porous "shock trap" of the centre body, a dark perforated ring [E: PHOTO, inlet views].
  { name: "spikeBleed", baseColor: [0.06, 0.06, 0.065], metallic: 1, roughness: 0.55, coat: 0, kind: "metal", grain: "cast" },
];

/** The spike's profile: [distance aft of its tip (m), radius]: a cone of 13 deg half angle that rounds over into the centre
 *  body, widest inside the lip [P976: tip, lip and the widest circle head-on (0.606 m); the close-up of the left inlet]. */
export const SPIKE = [[0, 0], [0.05, 0.0115], [1.0, 0.231], [1.7, 0.393], [2.1, 0.478], [2.5, 0.546], [2.8, 0.583], [3.1, 0.602], [3.35, 0.606], [3.7, 0.598], [4.3, 0.555], [4.9, 0.48]];
const BLEED = [2.98, 3.22];   // the porous band, distance aft of the tip [E: PHOTO, a ring of slots just ahead of the widest circle]
/** The blow-in doors: a row round the barrel ahead of the ejector, hinged at their front edges and hanging open on the ground
 *  [P976, projected onto the barrel from four sides]: their middles' angles (deg up from outboard) and half-widths. Fifteen on a
 *  22.2 deg pitch with a gap for the stub fin; the eight on the upper half are seen, the lower ones carry the row on [E]. */
export const DOORS = { at: Array.from({ length: 15 }, (_, k) => (127.7 + 22.164 * k) % 360), half: 7.7, depth: 0.13 };
/** The barrel's louvred openings [P976: from the left and from ahead]: stations, and angles as above. The bypass's ring, and
 *  three groups of three behind it. What the lower half has, no photograph shows. */
export const VENTS = [
  { s: [[19.41, 19.67]], at: [[28, 47.5], [54.4, 84.5], [111.5, 153.5], [157.7, 177]] },
  { s: [[20.33, 20.53], [20.57, 20.91], [20.97, 21.29]], at: [[28, 48], [89, 109.6], [156.7, 177]] },
];

export function generate(model) {
  const D = Math.sqrt(model.detail), M = (n) => model.mat(n);
  const ch = model.chart("nacelle", { kind: "nacelle" });
  for (const side of [-1, 1]) {
    const L = side < 0 ? "L" : "R", nac = model.part("nacelle" + L);
    const P = (s, r, th) => { const c = nacCentre(s); return B(s, c.h + r * Math.sin(th), side * (c.z + r * Math.cos(th))); };
    // ---- The shell: lip to exit, smooth and painted to the ejector's last few centimetres [P976].
    const sEj = NAC.exit - 0.035, d0 = NAC.blowIn.s0, d1 = NAC.blowIn.s1, RAD = Math.PI / 180;
    const us = merge([cosspace(NAC.lip, NAC.lip + 0.6, Math.round(14 * D)), linspace(NAC.lip + 0.6, NAC.exit, Math.round((NAC.exit - NAC.lip) / (0.06 / D))), [sEj, NAC.seam, d0, d1]], 1e-3);
    const ths = linspace(0, 2 * Math.PI, Math.round(120 * D));
    // A door's opening, a box in (s, angle) about its middle: positive outside.
    const door = (s, th) => { let m = 1; for (const a of DOORS.at) { const da = Math.abs(((th / RAD - a) % 360 + 540) % 360 - 180); m = Math.min(m, Math.max(Math.abs(s - (d0 + d1) / 2) - (d1 - d0) / 2, (da - DOORS.half) * RAD * 0.9)); } return m; };
    nac.surface((s, th) => P(s, nacR(s), th), us, ths, { clip: D > 0.6 ? door : undefined, mat: (s) => M(s > sEj ? "ejector" : "ironBall"), chart: ch.id, uv: (s, th) => [s, th], flip: side > 0 });
    if (D > 0.6) for (const a of DOORS.at) {   // the door itself, tilted in, its bay's sides and the dark behind it
      const t0 = (a - DOORS.half) * RAD, t1 = (a + DOORS.half) * RAD, ts = linspace(t0, t1, 6), ss = linspace(d0, d1, 6), dip = (s) => DOORS.depth * (s - d0) / (d1 - d0), R = (s, k) => nacR(s) - k * dip(s);
      nac.surface((s, th) => P(s, R(s, 1), th), ss, ts, { mat: M("ironBall"), flip: side > 0 });
      for (const [th, fl] of [[t0, side > 0], [t1, side < 0]]) nac.surface((s, k) => P(s, R(s, k), th), ss, [0, 1], { mat: M("cavity"), flip: fl, double: true });
      nac.surface((th, k) => P(d1, R(d1, k), th), ts, [0, 1], { mat: M("cavity"), double: true });
    }
    // ---- The cowl lip, turned in (a 6 mm radius) to the duct, which narrows to the throat and goes dark inside.
    const duct = [[NAC.rLip, NAC.lip], [NAC.rLip - 0.006, NAC.lip + 0.006], [NAC.rLip - 0.010, NAC.lip + 0.03], [0.742, NAC.lip + 0.3], [0.755, NAC.lip + 0.9], [0.745, NAC.lip + 1.8], [0.730, NAC.lip + 2.6]];
    const dl = duct.map(([r, s]) => [s, r]);
    nac.surface((t, th) => { const k = Math.min(dl.length - 1.0001, t * (dl.length - 1)), i = Math.floor(k), f = k - i, s = dl[i][0] + (dl[i + 1][0] - dl[i][0]) * f, r = dl[i][1] + (dl[i + 1][1] - dl[i][1]) * f; return P(s, r, th); },
      linspace(0, 1, 6 * (dl.length - 1)), ths, { mat: (t) => M(t < 0.12 ? "ironBall" : t < 0.5 ? "titanium" : "cavity"), flip: side < 0 });
    // The duct's far end: dark.
    nac.surface((t, th) => P(NAC.lip + 2.6, 0.73 * (1 - t), th), linspace(0, 1, 2), ths, { mat: M("cavity"), flip: side < 0 });

    // ---- The ejector's inside: the flaps' inner faces back to the J58's afterburner nozzle (a convergent iris), and
    // the dark nozzle beyond [SRC: Merlin p. 20: ejector flaps, Hastelloy-X inner faces; E: proportions].
    const ej = [[NAC.exit, NAC.rExit - 0.004], [NAC.exit - 0.01, NAC.rExit - 0.018], [NAC.exit - 0.5, 0.74], [NAC.exit - 1.3, 0.70], [NAC.exit - 1.32, 0.62], [NAC.exit - 1.36, 0.56], [NAC.exit - 1.9, 0.50], [NAC.exit - 2.6, 0.48]];
    nac.surface((t, th) => { const k = Math.min(ej.length - 1.0001, t * (ej.length - 1)), i = Math.floor(k), f = k - i, s = ej[i][0] + (ej[i + 1][0] - ej[i][0]) * f, r = ej[i][1] + (ej[i + 1][1] - ej[i][1]) * f; return P(s, r, th); },
      linspace(0, 1, 5 * (ej.length - 1)), ths, { mat: (t) => M(t < 0.55 ? "ejector" : t < 0.75 ? "nozzle" : "soot"), flip: side > 0 });
    // The exit's rim (the flaps' trailing edges, a thickness between outside and inside).
    nac.surface((t, th) => P(NAC.exit, NAC.rExit - 0.004 * t, th), [0, 1], ths, { mat: M("ejector"), flip: side > 0 });
    nac.surface((t, th) => P(NAC.exit - 2.6, 0.48 * (1 - t), th), linspace(0, 1, 2), ths, { mat: M("cavity"), flip: side > 0 });

    // ---- The spike, on its slide.
    const Q = (d) => { const [s, h, z] = spikeAxis(d); return B(s, h, side * z); }, axis = unit(sub(Q(1), Q(0))), e1 = unit(cross(axis, [0, 0, 1])), e2 = cross(axis, e1);
    // Radius r round the axis at the angle the barrel's P uses (outboard 0, up 90 deg).
    const PS = (d, r, th) => { const c = Q(d), u = r * Math.sin(th), w = r * Math.cos(th) * side; return [0, 1, 2].map((k) => c[k] + e1[k] * u * Math.sign(e1[1]) + e2[k] * w * Math.sign(e2[2])); };
    const spike = model.part("spike" + L, { anim: { slide: { axis }, input: "inlet.spike" + L, map: [[0, 0], [1, NAC.spikeTravel]] } });
    const ts = merge([cosspace(0, 1, Math.round(60 * D)), BLEED.map((b) => b / SPIKE[SPIKE.length - 1][0])], 1e-4);
    const total = SPIKE[SPIKE.length - 1][0];
    const rAt = (d) => { for (let k = 0; k + 1 < SPIKE.length; k++) if (d <= SPIKE[k + 1][0]) { const [d0, r0] = SPIKE[k], [d1, r1] = SPIKE[k + 1], f = (d - d0) / (d1 - d0), g = f * f * (3 - 2 * f); return r0 + (r1 - r0) * (k === 0 ? f : g * 0.5 + f * 0.5); } return SPIKE[SPIKE.length - 1][1]; };
    spike.surface((t, th) => { const d = t * total; return PS(d, rAt(d), th); }, ts, ths, {
      mat: (t) => { const d = t * total; return M(d > BLEED[0] && d < BLEED[1] ? "spikeBleed" : "ironBall"); }, flip: side > 0 });
  }
}
