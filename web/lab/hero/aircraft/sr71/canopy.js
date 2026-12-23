// The cockpits: the pilot's V windscreen (two flat panes either side of a centre post), the pilot's and the RSO's
// aft-hinged clamshell canopies [SRC: Merlin p. 9, 18] with their side windows, the glazing set in behind the frames, a
// dark cockpit under it, and the nose boom. Stations and sizes: lines.js COCKPITS [P976].
//
// The canopies are the upper skin's own loft inside their outlines (so they close flush), cut out of the skin with a
// 4 mm gap, each its own part hinged at its aft edge: input `canopy.pilot` / `canopy.rso` (rad, 0 closed).
import { add, sub, mul, unit, cross, linspace, merge, sdRoundRect, sdRoundPolygon, DEG } from "../geom/kernel.js";
import { B, S, BOOM, COCKPITS, hRef } from "./lines.js";
import { skinAt } from "./shape.js";
import { zOf } from "./body.js";

export const GAP = 0.004;
const C = COCKPITS;
/** Signed distances in plan (s, |z|), positive inside. */
export const sdCanopy = (k, s, az) => { const c = C[k].canopy; return -sdRoundRect(s - (c.s0 + c.s1) / 2, az, (c.s1 - c.s0) / 2, c.half, 0.06); };
export const sdWindow = (k, s, az) => { const w = C[k].window; return -sdRoundPolygon(s, az, w.poly, w.r); };
export const sdWindscreen = (s, az) => -sdRoundPolygon(s, az, C.windscreen, 0.010);
/** What the skin keeps (positive): everything but the canopies (less their gap) and the windscreen's panes. */
export const skinClip = (s, az) => Math.min(-sdCanopy("pilot", s, az) - GAP / 2, -sdCanopy("rso", s, az) - GAP / 2, -sdWindscreen(s, az));
/** Stations the skin's grid should carry finely (the cockpits' outlines). */
export const FINE = [3.55, 7.75];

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
  // The cockpit's inside, seen through the glazing: a dark tub at the consoles' height [P976: 0.44 m under the photographs' viewpoint].
  const tub = model.part("cockpitTub", { group: "interior", only: "outside" });   // the pilot sees cockpit.js's instead
  const tubOf = (s0, s1, half) => {
    const us = linspace(s0, s1, Math.max(6, Math.round((s1 - s0) / (0.04 / D)))), vs = linspace(-half, half, Math.max(6, Math.round(2 * half / (0.03 / D))));
    tub.surface((s, z) => B(s, Math.min(0.52 + 0.25 * (z / half) ** 4, topAt(s, z)[1] - 0.03), z), us, vs, { mat: M("cockpitDark") });   // level with the consoles, its sides turned up
  };
  tubOf(3.75, 5.96, 0.46); tubOf(6.04, 7.62, 0.46);

  // ---- The windscreen's panes (fixed).
  const ws = model.part("windscreenGlass", { transparent: true });
  for (const sg of [-1, 1]) glassOf(ws, 3.72, 4.32, sg > 0 ? 0.02 : -0.30, sg > 0 ? 0.30 : -0.02, (s, z) => sdWindscreen(s, Math.abs(z)) + 0.006);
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
  boom.tube([B(s0, BOOM.h0, 0), B(-0.45, (BOOM.h0 + BOOM.h1) / 2, 0), B(0.03, BOOM.h1, 0)], (t) => BOOM.r0 + (BOOM.r1 - BOOM.r0) * t, { segs: 20, mat: M("titanium"), caps: "round" });
  // The small elbow beside it, its mouth forward, on the left [P976: from ahead].
  boom.tube([B(-0.62, BOOM.h0, 0), B(-0.68, BOOM.h0 - 0.012, -0.055), B(-0.72, BOOM.h0 - 0.015, -0.066), B(-0.86, BOOM.h0 - 0.017, -0.066)], () => 0.0085, { segs: 12, mat: M("titanium"), caps: "flat" });
  void zOf;
}
const S_of = (x) => B(0, 0, 0)[0] - x;
