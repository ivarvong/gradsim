// The skin: fuselage, chines, inboard and outboard wing as ONE loft (shape.js skinAt), an upper and a lower sheet that
// meet at the planform's edge, trimmed where the nacelles pass through the wing and where the elevons and the canopies
// are cut out. The elevons are the same loft inside their outlines, as their own hinged parts; the gaps show the cove
// walls and the elevons' rounded noses.
import { linspace, curve, cosspace, merge, unit, sub } from "../geom/kernel.js";
import { B, S, LENGTH, HALF_SPAN, NAC, TIP, ELEVONS, bodyAt, edgeZ, edgeRise, hingeS, endZ, teS, leS } from "./lines.js";
import { skinAt, camber, filletAt } from "./shape.js";
import { skinClip, sdWindscreen, FINE } from "./canopy.js";
import { wellClip, WELLS } from "./gear.js";

const GAP = 0.010;   // the elevons' gaps (m) [E]
/** Where the skin's rows stand 10 cm apart, not 5: ahead of the wing, but not at the cockpits or the nose gear's well. */
export const straight = (upper) => (upper ? [[FINE[1], 13.9]] : [[FINE[0], WELLS.nose.s0 - 0.2], [WELLS.nose.s1 + 0.2, 13.9]]);
/** Half-breadth of grid line v (-1..1) at station s: half the lines on the body (where the cross-section turns), half
 *  across the chine and the wing out to a little beyond the planform's edge there. */
export function zOf(s, v) {
  const zb = Math.max(0.05, 1.3 * bodyAt(s).bw + 0.02), ze = Math.max(zb + 0.06, (s >= TIP.le + 0.7 ? HALF_SPAN : edgeZ(s, true)) + 0.04);
  const a = Math.abs(v), sg = v < 0 ? -1 : 1;
  return sg * (a <= 0.5 ? zb * a / 0.5 : zb + (ze - zb) * (a - 0.5) / 0.5);
}
/** Signed distance (m, positive inside) to an elevon's outline less `gap`, in (s, |z|). */
export function elevonSd(e, s, az, gap = 0) { return Math.min(s - (hingeS(e, az) + gap), az - (endZ(e, 0, s) + gap), (endZ(e, 1, s) - gap) - az); }
/** The wing's skin is corrugated (chordwise beads over a corrugated inner skin) [SRC: Merlin p. 17, 19-20]: here on the
 *  wing's panels inboard and outboard of the nacelles, behind the leading edge's radar-absorbing strip and ahead of the
 *  elevons [E: PHOTO, the beads read on the wing's upper surface, not on the body, chines or nacelles]. */
export function isCorrugated(s, az) {
  const bw = bodyAt(s).bw;
  if (az < bw + 0.35) return false;
  if (Math.abs(az - NAC.z) < NAC.rMax + 0.12) return false;
  if (az > HALF_SPAN - 0.25) return false;
  const le = leS(az), te = teS(az);
  if (s < le + 0.55 || s > te - 0.05) return false;
  for (const e of ELEVONS) if (elevonSd(e, s, az, -0.08) > 0) return false;
  return s > S(700);
}

export function generate(model) {
  const D = Math.sqrt(model.detail), M = (n) => model.mat(n);
  const skin = model.part("skin");
  const ch = model.chart("skin", { kind: "sr71skin" });
  const ds = 0.05 / D;
  const feats = [NAC.lip, TIP.le, TIP.te, LENGTH, NAC.exit, ...ELEVONS.flatMap((e) => [hingeS(e, e.z0), hingeS(e, Math.min(e.z1, HALF_SPAN)), teS(e.te[0]), teS(Math.min(e.te[1], HALF_SPAN))])];
  // The forebody is nearly straight along its length: there every other row will do, to 0.1 mm (test/sr71-webgpu.test.mjs).
  // Only the upper sheet has the cockpits cut out of it, and only it carries their fine rows.
  const even = linspace(1.0, LENGTH, Math.round((LENGTH - 1.0) / ds));
  const rows = (upper) => merge([cosspace(0, 1.0, Math.round(24 * D)), even.filter((s, k) => k % 2 === 0 || ds > 0.06 || !straight(upper).some(([a, b]) => s > a && s < b)),
    upper ? linspace(FINE[0], FINE[1], Math.round((FINE[1] - FINE[0]) / (0.02 / D))) : [], feats], 2e-3);
  const us = rows(true), under = rows(false);
  const vs = linspace(-1, 1, 2 * Math.round(150 * D));
  const surfAt = (upper) => (s, v) => { const z = zOf(s, v), k = skinAt(s, z); return B(s, upper ? k.top : k.bot, z); };
  const top = surfAt(true), bot = surfAt(false);
  const elevonCut = (s, az) => { let m = 1; for (const e of ELEVONS) m = Math.min(m, -elevonSd(e, s, az, -GAP / 2)); return m; };
  // Round the nacelles the skin leaves room for the fillets (below); and behind the hinges nothing stands between an elevon's
  // slanted end and the nacelle [P976].
  const nacCut = (s, az) => {
    if (s < NAC.lip) return 1;
    let m = 1;
    if (s < NAC.exit) { const i = filletAt(s, false, true).far, o = filletAt(s, true, true).far; m = Math.max(i - az, az - o); }
    const [I, O] = ELEVONS;
    if (az > endZ(I, 1, s) && az < NAC.z) m = Math.min(m, hingeS(I, I.z1) - s); else if (az >= NAC.z && az < endZ(O, 0, s)) m = Math.min(m, hingeS(O, O.z0) - s);
    return m;
  };
  const clipOf = (fn, upper) => (s, v) => { const z = zOf(s, v), k = skinAt(s, z); return Math.min(k.d, nacCut(s, Math.abs(z)), elevonCut(s, Math.abs(z)), upper && s > FINE[0] && s < FINE[1] ? skinClip(s, Math.abs(z)) : 1, upper ? 1 : wellClip(s, Math.abs(z))); };
  const matOf = (s, v) => M(isCorrugated(s, Math.abs(zOf(s, v))) ? "ironBallCorr" : "ironBall");
  const uv = (s, v) => [s, v];
  const rTop = skin.surface(top, us, vs, { mat: matOf, chart: ch.id, uv, clip: clipOf(top, true) });
  skin.surface(bot, under, vs, { mat: matOf, chart: ch.id, uv, clip: clipOf(bot, false), flip: true });
  // ---- The antenna fairings: the chine's edge swells into a rounded pod either side of the nose [P976: from ahead, low and high;
  // its rings at 1.1 and 1.45 m].
  for (const side of [-1, 1]) {
    const ss = linspace(0.88, 1.85, Math.round(20 * D) + 4), r = curve([[0.88, 0.002], [0.98, 0.022], [1.10, 0.041], [1.28, 0.045], [1.45, 0.043], [1.62, 0.026], [1.85, 0.002]]);
    skin.tube(ss.map((s, k) => { const z = edgeZ(s) - Math.max(0, r(k / (ss.length - 1))[1]) - 0.002; return B(s, camber(s) + edgeRise(s) - 0.022, side * z); }), (t) => Math.max(0.001, r(t)[1]), { segs: Math.round(20 * D) + 8, mat: M("ironBall"), caps: "round" });
  }
  // ---- The fillets where the wing meets the nacelles; outboard ahead of the wing they are the nacelle's own chine.
  for (const side of [-1, 1]) for (const out of [false, true]) for (const upper of [true, false]) {
    const e = ELEVONS[out ? 1 : 0], s0 = out ? NAC.lip + 0.004 : leS(3.05), s1 = hingeS(e, out ? e.z0 : e.z1) - GAP / 2;
    const f = (s, t) => { const [z, h] = filletAt(s, out, upper).at(t); return B(s, h, side * z); };
    const clip = out ? undefined : (s, t) => skinAt(s, filletAt(s, out, upper).at(t)[0]).d;
    skin.surface(f, linspace(s0, s1, Math.round((s1 - s0) / ds)), linspace(0, 1, Math.round(16 * D) + 2), { mat: M("ironBall"), chart: ch.id, uv: (s, t) => [s, t], clip, flip: ((side > 0) !== out) === upper });
  }
  // The wells closed (gear up): the lower skin over the openings as its own part, shown instead of the open wells and
  // the legs while the gear is retracted (index.js showIf). The doors are flush with the skin when shut [E: PHOTO].
  {
    const s0 = Math.min(...Object.values(WELLS).map((w) => w.s0)) - 0.1, s1 = Math.max(...Object.values(WELLS).map((w) => w.s1)) + 0.1;
    model.part("gearDoorsUp").surface(bot, under.filter((s) => s > s0 && s < s1), vs, { mat: M("ironBall"), chart: ch.id, uv, clip: (s, v) => -wellClip(s, Math.abs(zOf(s, v))), flip: true });
  }
  // The cockpits' openings: the windscreen's frame gets a seal at each pane, the canopies' gaps the skin's edge turned
  // down and a dark floor.
  for (const lp of rTop.loops) {
    const q = lp.pts[Math.floor(lp.pts.length / 2)], s = B(0, 0, 0)[0] - q.p[0];
    if (s < FINE[0] || s > FINE[1]) continue;
    if (Math.abs(sdWindscreen(s, Math.abs(q.p[2]))) < 0.004) skin.rim(lp, [[-0.004, 0.0003], [-0.002, 0.0012], [0.002, 0.0012], [0.006, -0.002], [0.007, -0.006]], { mat: M("seal") });
    else { skin.rim(lp, [[0, 0], [0.0005, -0.0008], [0.0008, -0.03]], { mat: M("ironBall") }); skin.rim(lp, [[0.0008, -0.03], [0.006, -0.03]], { mat: M("cavity") }); }
  }

  // ---- The elevons: the loft inside their outlines, each hinged on its leading edge's line at mid-thickness.
  for (const e of ELEVONS) for (const side of [-1, 1]) {
    const L = side < 0 ? "L" : "R", name = `elevon${e.name}${L}`;
    const zA = e.z0, zB = Math.min(e.z1, HALF_SPAN - 0.02), tip = e.z1 > HALF_SPAN;
    const hp = (z) => { const s = hingeS(e, z), k = skinAt(s, z); return B(s, (k.top + k.bot) / 2, side * z); };
    const a0 = hp(zA), a1 = hp(zB), ax = unit(sub(a1, a0));
    // Trailing edge down positive: about the hinge line from outboard to inboard on the left, inboard to outboard on
    // the right, so a positive angle turns the trailing edge down on both.
    const axis = side > 0 ? ax : [-ax[0], -ax[1], -ax[2]];
    const part = model.part(name, { anim: { hinge: { point: a0, axis }, input: `elevon${L}`, clamp: [-e.up, e.down] } });
    const sLo = Math.min(hingeS(e, zA), hingeS(e, zB)) - 0.05, sHi = teS(e.te[0]) + 0.05, zLo = Math.min(e.z0, e.te[0]) - 0.02, zHi = Math.min(Math.max(e.z1, e.te[1]), HALF_SPAN) + 0.02;
    const su = linspace(sLo, sHi, Math.max(12, Math.round((sHi - sLo) / ds)));
    const n = Math.max(10, Math.round((zHi - zLo) / (0.05 / D)));
    const zv = side > 0 ? linspace(zLo, zHi, n) : linspace(-zHi, -zLo, n);
    const f = (upper) => (s, z) => { const k = skinAt(s, z); return B(s, upper ? k.top : k.bot, z); };
    const clipE = (s, z) => Math.min(skinAt(s, z).d, elevonSd(e, s, Math.abs(z), GAP / 2));
    part.surface(f(true), su, zv, { mat: M("ironBall"), chart: ch.id, clip: clipE });
    part.surface(f(false), su, zv, { mat: M("ironBall"), chart: ch.id, clip: clipE, flip: true });
    // Its front face along the hinge line (seen down the gap) and its end faces.
    const zn = side > 0 ? linspace(zA + GAP / 2, zB, n) : linspace(-zB, -zA - GAP / 2, n);
    part.surface((t, z) => { const s0 = hingeS(e, Math.abs(z)) + GAP / 2, k = skinAt(s0, z); return B(s0, k.top + (k.bot - k.top) * t, z); }, linspace(0, 1, 3), zn, { mat: M("ironBall"), flip: true });
    for (const k of tip ? [0] : [0, 1]) {
      const sgn = (k ? 1 : -1) * side, zEnd = (s) => endZ(e, k, s) + (k ? -GAP / 2 : GAP / 2), s1 = teS(e.te[k]) - 0.01;
      part.surface((s, t) => { const q = skinAt(s, side * zEnd(s)); return B(s, q.top + (q.bot - q.top) * t, side * zEnd(s)); }, linspace(hingeS(e, e.hinge[k][1]) + GAP / 2, s1, 12), linspace(0, 1, 3), { mat: M("ironBall"), flip: sgn < 0 });
    }
    // The wing's cove wall ahead of it and the side walls of its bay, dark.
    skin.surface((t, z) => { const s0 = hingeS(e, Math.abs(z)) - GAP / 2, k = skinAt(s0, z); return B(s0, k.top + (k.bot - k.top) * t, z); }, linspace(0, 1, 3), zn, { mat: M("cavity") });
  }

  // ---- The skin's layout for the hero renderer's analytic seams: frames along the body [E: PHOTO, the panel lines
  // across the chine and the body are at roughly these stations].
  for (const fs of [160, 244, 339, 403, 560, 652, 730, 812, 900, 1000, 1100, 1190, 1280]) ch.s(S(fs), { kind: "butt", pitch: 0 });
  ch.bays({ depth: 0.004 });
}
