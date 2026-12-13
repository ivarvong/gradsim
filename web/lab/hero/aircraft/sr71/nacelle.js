// The nacelles: the shell (lines.js NAC_PROFILE about the canted centre line) that the wing passes through, the cowl
// lip turned in to the inlet's duct, the translating spike, the ejector's ring of free-floating flaps at the back and
// the J58's afterburner nozzle seen inside it.
//
// The spike is its own part on a slide along the inlet's axis: input `inlet.spikeL` / `inlet.spikeR`, 0 = full forward
// (subsonic, below Mach ~1.6) .. 1 = full aft (Mach 3.2), 0.862 lip radii of travel [SRC: CR163106; lines.js NAC].
import { linspace, cosspace, merge, unit, sub, clamp, smooth } from "../geom/kernel.js";
import { B, S, NAC, NAC_PROFILE, nacCentre, nacR } from "./lines.js";

export const MATERIALS = [
  // The spike's bleed band: the porous "shock trap" of the centre body, a dark perforated ring [E: PHOTO, inlet views].
  { name: "spikeBleed", baseColor: [0.06, 0.06, 0.065], metallic: 1, roughness: 0.55, coat: 0, kind: "metal", grain: "cast" },
];

/** The spike's profile: [distance aft of its tip (m), radius] [E: PHOTO: a cone of about 21 deg half angle that rounds
 *  over into a near-cylindrical centre body, its widest point a little inside the lip when forward]. */
export const SPIKE = [[0, 0], [0.05, 0.012], [0.35, 0.130], [0.75, 0.290], [1.05, 0.400], [1.30, 0.470], [1.55, 0.500], [1.85, 0.505], [2.4, 0.490], [3.2, 0.440], [3.9, 0.36]];
const BLEED = [1.62, 1.98];   // the porous band, distance aft of the tip [E]

export function generate(model) {
  const D = Math.sqrt(model.detail), M = (n) => model.mat(n);
  const ch = model.chart("nacelle", { kind: "nacelle" });
  for (const side of [-1, 1]) {
    const L = side < 0 ? "L" : "R", nac = model.part("nacelle" + L);
    const P = (s, r, th) => { const c = nacCentre(s); return B(s, c.h + r * Math.sin(th), side * (c.z + r * Math.cos(th))); };
    // ---- The shell: lip to exit; the ejector's flaps are the last 0.9 m, scalloped (24 flaps) [E: PHOTO].
    const sEj = NAC.exit - 0.90;
    const us = merge([cosspace(NAC.lip, NAC.lip + 0.6, Math.round(14 * D)), linspace(NAC.lip + 0.6, NAC.exit, Math.round((NAC.exit - NAC.lip) / (0.06 / D))), [sEj]], 1e-3);
    const ths = linspace(0, 2 * Math.PI, Math.round(120 * D));
    const scal = (s, th) => (s > sEj ? 0.007 * smooth(sEj, sEj + 0.15, s) * Math.cos(24 * th) : 0);
    nac.surface((s, th) => P(s, nacR(s) + scal(s, th), th), us, ths, { mat: (s) => M(s > sEj ? "ejector" : "ironBall"), chart: ch.id, uv: (s, th) => [s, th], flip: side > 0 });
    // ---- The cowl lip, turned in (a 6 mm radius) to the duct, which narrows to the throat and goes dark inside.
    const duct = [[NAC.rLip, NAC.lip], [NAC.rLip - 0.006, NAC.lip + 0.006], [NAC.rLip - 0.012, NAC.lip + 0.03], [0.715, NAC.lip + 0.3], [0.680, NAC.lip + 0.9], [0.650, NAC.lip + 1.8], [0.640, NAC.lip + 2.6]];
    const dl = duct.map(([r, s]) => [s, r]);
    nac.surface((t, th) => { const k = Math.min(dl.length - 1.0001, t * (dl.length - 1)), i = Math.floor(k), f = k - i, s = dl[i][0] + (dl[i + 1][0] - dl[i][0]) * f, r = dl[i][1] + (dl[i + 1][1] - dl[i][1]) * f; return P(s, r, th); },
      linspace(0, 1, 6 * (dl.length - 1)), ths, { mat: (t) => M(t < 0.12 ? "ironBall" : t < 0.5 ? "titanium" : "cavity"), flip: side < 0 });
    // The duct's far end: dark.
    nac.surface((t, th) => P(NAC.lip + 2.6, 0.64 * (1 - t), th), linspace(0, 1, 2), ths, { mat: M("cavity"), flip: side < 0 });

    // ---- The ejector's inside: the flaps' inner faces back to the J58's afterburner nozzle (a convergent iris), and
    // the dark nozzle beyond [SRC: Merlin p. 20: ejector flaps, Hastelloy-X inner faces; E: proportions].
    const ej = [[NAC.exit, NAC.rExit - 0.004], [NAC.exit - 0.01, NAC.rExit - 0.018], [NAC.exit - 0.5, 0.74], [NAC.exit - 1.3, 0.70], [NAC.exit - 1.32, 0.62], [NAC.exit - 1.36, 0.56], [NAC.exit - 1.9, 0.50], [NAC.exit - 2.6, 0.48]];
    nac.surface((t, th) => { const k = Math.min(ej.length - 1.0001, t * (ej.length - 1)), i = Math.floor(k), f = k - i, s = ej[i][0] + (ej[i + 1][0] - ej[i][0]) * f, r = ej[i][1] + (ej[i + 1][1] - ej[i][1]) * f; return P(s, r + (t < 0.15 ? scal(NAC.exit - 0.2, th) : 0), th); },
      linspace(0, 1, 5 * (ej.length - 1)), ths, { mat: (t) => M(t < 0.55 ? "ejector" : t < 0.75 ? "nozzle" : "soot"), flip: side > 0 });
    // The exit's rim (the flaps' trailing edges, a thickness between outside and inside).
    nac.surface((t, th) => P(NAC.exit, NAC.rExit + scal(NAC.exit, th) - 0.004 * t, th), linspace(0, 1, 1), ths, { mat: M("ejector"), flip: side > 0 });
    nac.surface((t, th) => P(NAC.exit - 2.6, 0.48 * (1 - t), th), linspace(0, 1, 2), ths, { mat: M("cavity"), flip: side > 0 });

    // ---- The spike, on its slide.
    const c0 = nacCentre(NAC.spikeTip), c1 = nacCentre(NAC.spikeTip + 1), axis = unit(sub(B(NAC.spikeTip + 1, c1.h, side * c1.z), B(NAC.spikeTip, c0.h, side * c0.z)));
    const spike = model.part("spike" + L, { anim: { slide: { axis }, input: "inlet.spike" + L, map: [[0, 0], [1, NAC.spikeTravel]] } });
    const sp = SPIKE.map(([d, r]) => [NAC.spikeTip + d, r]);
    const ts = merge([cosspace(0, 1, Math.round(60 * D)), BLEED.map((b) => b / SPIKE[SPIKE.length - 1][0])], 1e-4);
    const total = SPIKE[SPIKE.length - 1][0];
    const rAt = (d) => { for (let k = 0; k + 1 < SPIKE.length; k++) if (d <= SPIKE[k + 1][0]) { const [d0, r0] = SPIKE[k], [d1, r1] = SPIKE[k + 1], f = (d - d0) / (d1 - d0), g = f * f * (3 - 2 * f); return r0 + (r1 - r0) * (k === 0 ? f : g * 0.5 + f * 0.5); } return SPIKE[SPIKE.length - 1][1]; };
    spike.surface((t, th) => { const d = t * total; return P(NAC.spikeTip + d, rAt(d), th); }, ts, ths, {
      mat: (t) => { const d = t * total; return M(d > BLEED[0] && d < BLEED[1] ? "spikeBleed" : d < 1.4 ? "ramEdge" : "ironBall"); }, flip: side > 0 });
    void sp; void clamp; void S; void NAC_PROFILE;
  }
}
