// The skin: fuselage, chines, inboard and outboard wing as ONE loft (shape.js skinAt), an upper and a lower sheet that
// meet at the planform's edge, trimmed where the nacelles pass through the wing and where the elevons and the canopies
// are cut out. The elevons are the same loft inside their outlines, as their own hinged parts; the gaps show the cove
// walls and the elevons' rounded noses.
import { linspace, cosspace, merge, unit, sub } from "../geom/kernel.js";
import { B, S, LENGTH, HALF_SPAN, NAC, TIP, ELEVONS, bodyAt, edgeZ, hingeS, teS, leS } from "./lines.js";
import { skinAt, nacDist } from "./shape.js";
import { skinClip, sdWindscreen, FINE } from "./canopy.js";
import { wellClip, WELLS } from "./gear.js";

const GAP = 0.010;   // the elevons' gaps (m) [E]
/** Half-breadth of grid line v (-1..1) at station s: half the lines on the body (where the cross-section turns), half
 *  across the chine and the wing out to a little beyond the planform's edge there. */
export function zOf(s, v) {
  const zb = Math.max(0.05, 1.3 * bodyAt(s).bw + 0.02), ze = Math.max(zb + 0.06, (s >= TIP.le ? HALF_SPAN : edgeZ(s)) + 0.04);
  const a = Math.abs(v), sg = v < 0 ? -1 : 1;
  return sg * (a <= 0.5 ? zb * a / 0.5 : zb + (ze - zb) * (a - 0.5) / 0.5);
}
/** Signed distance (m, positive inside) to an elevon's outline less `gap`, in (s, |z|). */
export function elevonSd(e, s, az, gap = 0) { return Math.min(s - (hingeS(e, az) + gap), az - (e.z0 + gap), (e.z1 - gap) - az); }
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
  const feats = [NAC.lip, TIP.le, TIP.te, LENGTH, ...ELEVONS.flatMap((e) => [hingeS(e, e.z0), hingeS(e, e.z1), teS(e.z0), teS(e.z1)])];
  const us = merge([cosspace(0, 1.0, Math.round(24 * D)), linspace(1.0, LENGTH, Math.round((LENGTH - 1.0) / ds)), linspace(FINE[0], FINE[1], Math.round((FINE[1] - FINE[0]) / (0.02 / D))), feats], 2e-3);
  const vs = linspace(-1, 1, 2 * Math.round(150 * D));
  const surfAt = (upper) => (s, v) => { const z = zOf(s, v), k = skinAt(s, z); return B(s, upper ? k.top : k.bot, z); };
  const top = surfAt(true), bot = surfAt(false);
  const elevonCut = (s, az) => { let m = 1; for (const e of ELEVONS) m = Math.min(m, -elevonSd(e, s, az, -GAP / 2)); return m; };
  const clipOf = (fn, upper) => (s, v) => { const z = zOf(s, v), p = fn(s, v); return Math.min(skinAt(s, z).d, nacDist(s, p[1], z), elevonCut(s, Math.abs(z)), upper && s > FINE[0] && s < FINE[1] ? skinClip(s, Math.abs(z)) : 1, upper ? 1 : wellClip(s, Math.abs(z))); };
  const matOf = (s, v) => M(isCorrugated(s, Math.abs(zOf(s, v))) ? "ironBallCorr" : "ironBall");
  const uv = (s, v) => [s, v];
  const rTop = skin.surface(top, us, vs, { mat: matOf, chart: ch.id, uv, clip: clipOf(top, true) });
  skin.surface(bot, us, vs, { mat: matOf, chart: ch.id, uv, clip: clipOf(bot, false), flip: true });
  // The wells closed (gear up): the lower skin over the openings as its own part, shown instead of the open wells and
  // the legs while the gear is retracted (index.js showIf). The doors are flush with the skin when shut [E: PHOTO].
  {
    const s0 = Math.min(...Object.values(WELLS).map((w) => w.s0)) - 0.1, s1 = Math.max(...Object.values(WELLS).map((w) => w.s1)) + 0.1;
    model.part("gearDoorsUp").surface(bot, us.filter((s) => s > s0 && s < s1), vs, { mat: M("ironBall"), chart: ch.id, uv, clip: (s, v) => -wellClip(s, Math.abs(zOf(s, v))), flip: true });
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
    const hp = (z) => { const s = hingeS(e, z), k = skinAt(s, z); return B(s, (k.top + k.bot) / 2, side * z); };
    const a0 = hp(e.z0), a1 = hp(e.z1), ax = unit(sub(a1, a0));
    // Trailing edge down positive: about the hinge line from outboard to inboard on the left, inboard to outboard on
    // the right, so a positive angle turns the trailing edge down on both.
    const axis = side > 0 ? ax : [-ax[0], -ax[1], -ax[2]];
    const part = model.part(name, { anim: { hinge: { point: a0, axis }, input: `elevon${L}`, clamp: [-e.up, e.down] } });
    const sLo = hingeS(e, e.z1) - 0.05, sHi = teS(e.z0) + 0.05;
    const su = linspace(sLo, sHi, Math.max(12, Math.round((sHi - sLo) / ds)));
    const n = Math.max(10, Math.round((e.z1 - e.z0) / (0.05 / D)));
    const zv = side > 0 ? linspace(e.z0 - 0.02, e.z1 + 0.02, n) : linspace(-e.z1 - 0.02, -e.z0 + 0.02, n);
    const f = (upper) => (s, z) => { const k = skinAt(s, z); return B(s, upper ? k.top : k.bot, z); };
    const clipE = (s, z) => Math.min(skinAt(s, z).d, elevonSd(e, s, Math.abs(z), GAP / 2));
    part.surface(f(true), su, zv, { mat: M("ironBall"), chart: ch.id, clip: clipE });
    part.surface(f(false), su, zv, { mat: M("ironBall"), chart: ch.id, clip: clipE, flip: true });
    // Its front face along the hinge line (seen down the gap) and its end faces.
    const zn = side > 0 ? linspace(e.z0 + GAP / 2, e.z1 - GAP / 2, n) : linspace(-e.z1 + GAP / 2, -e.z0 - GAP / 2, n);
    part.surface((t, z) => { const s0 = hingeS(e, Math.abs(z)) + GAP / 2, k = skinAt(s0, z); return B(s0, k.top + (k.bot - k.top) * t, z); }, linspace(0, 1, 3), zn, { mat: M("ironBall"), flip: true });
    for (const zEnd of [e.z0 + GAP / 2, e.z1 - GAP / 2]) {
      const sgn = (zEnd < (e.z0 + e.z1) / 2 ? -1 : 1) * side;
      part.surface((s, t) => { const k = skinAt(s, side * zEnd); return B(s, k.top + (k.bot - k.top) * t, side * zEnd); }, linspace(hingeS(e, zEnd) + GAP / 2, teS(zEnd), 12), linspace(0, 1, 3), { mat: M("ironBall"), flip: sgn < 0 });
    }
    // The wing's cove wall ahead of it and the side walls of its bay, dark.
    skin.surface((t, z) => { const s0 = hingeS(e, Math.abs(z)) - GAP / 2, k = skinAt(s0, z); return B(s0, k.top + (k.bot - k.top) * t, z); }, linspace(0, 1, 3), zn, { mat: M("cavity") });
  }

  // ---- The skin's layout for the hero renderer's analytic seams: frames along the body [E: PHOTO, the panel lines
  // across the chine and the body are at roughly these stations].
  for (const fs of [160, 250, 286, 366, 452, 560, 652, 730, 812, 900, 1000, 1100, 1190, 1280]) ch.s(S(fs), { kind: "butt", pitch: 0 });
  ch.bays({ depth: 0.004 });
  model.meta.zOf = zOf;
}
