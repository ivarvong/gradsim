// The cockpits: the pilot's V windscreen (two flat panes either side of a centre post), the pilot's and the RSO's
// aft-hinged clamshell canopies [SRC: Merlin p. 9, 18] with their side windows, the glazing set in behind the frames, a
// dark cockpit under it, and the nose boom. Stations and sizes: lines.js COCKPITS [E: PHOTO].
//
// The canopies are the upper skin's own loft inside their outlines (so they close flush), cut out of the skin with a
// 4 mm gap, each its own part hinged at its aft edge: input `canopy.pilot` / `canopy.rso` (rad, 0 closed).
import { add, sub, mul, unit, cross, linspace, merge, sdRoundRect, sdPolygon, DEG } from "../geom/kernel.js";
import { B, S, BOOM, COCKPITS, hRef } from "./lines.js";
import { skinAt } from "./shape.js";
import { zOf } from "./body.js";

export const GAP = 0.004;
const C = COCKPITS;
/** Signed distances in plan (s, |z|), positive inside. */
export const sdCanopy = (k, s, az) => { const c = C[k].canopy; return -sdRoundRect(s - (c.s0 + c.s1) / 2, az, (c.s1 - c.s0) / 2, c.half, 0.06); };
export const sdWindow = (k, s, az) => { const w = C[k].window; return -sdRoundRect(s - (w.s0 + w.s1) / 2, az - (w.z0 + w.z1) / 2, (w.s1 - w.s0) / 2, (w.z1 - w.z0) / 2, w.r); };
export const sdWindscreen = (s, az) => -sdPolygon(s, az, C.windscreen, 0.012);
/** What the skin keeps (positive): everything but the canopies (less their gap) and the windscreen's panes. */
export const skinClip = (s, az) => Math.min(-sdCanopy("pilot", s, az) - GAP / 2, -sdCanopy("rso", s, az) - GAP / 2, -sdWindscreen(s, az));
/** Stations the skin's grid should carry finely (the cockpits' outlines). */
export const FINE = [S(282), S(458)];

const topAt = (s, z) => B(s, skinAt(s, z).top, z);
/** The upper skin's outward normal at (s, z) (B), by differences. */
function nTop(s, z) {
  const e = 2e-3, a = topAt(s - e, z), b = topAt(s + e, z), c = topAt(s, z - e), d = topAt(s, z + e);
  return unit(cross(sub(b, a), sub(d, c)));   // aft x right = up
}

export function generate(model) {
  const D = Math.sqrt(model.detail), M = (n) => model.mat(n);
  const ds = 0.012 / D, dz = 0.012 / D;
  const rimSeal = [[-0.004, 0.0003], [-0.002, 0.0012], [0.002, 0.0012], [0.006, -0.002], [0.007, -0.006]];
  const glassOf = (part, s0, s1, z0, z1, clip, depth = 0.006) => {
    const us = linspace(s0, s1, Math.max(6, Math.round((s1 - s0) / ds))), vs = linspace(z0, z1, Math.max(6, Math.round((z1 - z0) / dz)));
    part.surface((s, z) => sub(topAt(s, z), mul(nTop(s, z), depth)), us, vs, { mat: M("glass"), clip });
  };
  // The cockpit's inside, seen through the glazing: a dark tub 0.35 m under the skin [E].
  const tub = model.part("cockpitTub", { group: "interior", only: "outside" });   // the pilot sees cockpit.js's instead
  const tubOf = (s0, s1, half) => {
    const us = linspace(s0, s1, Math.max(6, Math.round((s1 - s0) / (0.04 / D)))), vs = linspace(-half, half, Math.max(6, Math.round(2 * half / (0.03 / D))));
    tub.surface((s, z) => sub(topAt(s, z), mul(nTop(s, z), 0.30 + 0.25 * (1 - (z / half) ** 2))), us, vs, { mat: M("cockpitDark") });
  };
  tubOf(S(286), S(366), 0.40); tubOf(S(392), S(452), 0.41);

  // ---- The windscreen's panes (fixed).
  const ws = model.part("windscreenGlass", { transparent: true });
  for (const sg of [-1, 1]) glassOf(ws, S(288), S(313), sg > 0 ? 0.02 : -0.34, sg > 0 ? 0.34 : -0.02, (s, z) => sdWindscreen(s, Math.abs(z)) + 0.006);
  // The windscreen's frame edges: a seal turned in at each pane's opening, on the skin (body.js trims the panes out).

  // ---- The canopies.
  for (const k of ["pilot", "rso"]) {
    const c = C[k].canopy, w = C[k].window, name = k === "pilot" ? "canopyPilot" : "canopyRso";
    const hinge = topAt(c.s1, 0);
    const part = model.part(name, { anim: { hinge: { point: add(hinge, [0, -0.03, 0]), axis: [0, 0, 1] }, input: "canopy." + k, clamp: [0, 50 * DEG] } });
    const us = merge([linspace(c.s0 - 0.01, c.s1 + 0.01, Math.round((c.s1 - c.s0) / ds)), [w.s0, w.s1]], 1e-4);
    const vs = linspace(-1, 1, 2 * Math.round(80 * D)).map((v) => v * (c.half + 0.01));
    const clip = (s, z) => Math.min(sdCanopy(k, s, Math.abs(z)) - GAP / 2, -sdWindow(k, s, Math.abs(z)));
    const r = part.surface(topAt, us, vs, { mat: M("ironBall"), clip });
    // The frame's edges: the canopy's sides turned down (its sill), the windows' seals.
    for (const lp of r.loops) {
      const q = lp.pts[Math.floor(lp.pts.length / 2)], isWin = Math.abs(sdWindow(k, S_of(q.p), Math.abs(q.p[2]))) < Math.abs(sdCanopy(k, S_of(q.p), Math.abs(q.p[2])) - GAP / 2);
      if (isWin) part.rim(lp, rimSeal, { mat: M("seal") }); else part.rim(lp, [[0, 0], [0.0005, -0.0008], [0.0008, -0.03]], { mat: M("ironBall") });
    }
    // Its glazing rides with it.
    const g = model.part(name + "Glass", { transparent: true, anim: { parent: name } });
    for (const sg of [-1, 1]) glassOf(g, w.s0 - 0.01, w.s1 + 0.01, sg > 0 ? w.z0 - 0.01 : -w.z1 - 0.01, sg > 0 ? w.z1 + 0.01 : -w.z0 + 0.01, (s, z) => sdWindow(k, s, Math.abs(z)) + 0.006);
  }

  // ---- The nose boom (the pitot-static probe ahead of F.S. 102) [lines.js BOOM].
  const boom = model.part("noseBoom");
  const s0 = S(BOOM.fs0);
  boom.tube([B(s0, hRef(s0), 0), B(0.06, hRef(0.06), 0)], (t) => BOOM.r0 + (BOOM.r1 - BOOM.r0) * t * t, { segs: 16, mat: M("ironBall"), caps: "round" });
  void zOf;
}
const S_of = (x) => B(0, 0, 0)[0] - x;
