// The PAPI made legible on a small screen: its units drawn over the scene at a minimum size and spacing
// (aids.js papiOnScreen), in the colours the lights layer computed for this eye, where they truly project.
// It shows nothing the lights layer does not: when that layer is off, or the PAPI is behind the eye, out of
// view or beyond its range, it draws nothing.
// This canvas has no depth, so the cockpit does not draw it (flight-page.js passes below = -1 and nothing is kept).
// The photometric sprites are the lights there: angle from the eye, the point-spread, and the depth test, so the
// glareshield hides a unit it covers. The eye and tower views, which have no airframe in front, pass the full height
// and this overlay enlarges the same colours. `below` is a screen y, or a function of screen x: a unit under it is not drawn.
import { runwayPlacer } from "./render.js";
import { parseRunway, papiUnits, papiOnScreen } from "./aids.js";

const LIFT = 0.4;                 // as the lights layer places its units, m above the ground
// CHOSEN: 4 NM, inside the daytime range a PAPI is designed to be seen from; beyond it, nothing is enlarged.
const RANGE = 4 * 1852;
const COLOURS = { red: "#ff2a17", white: "#fff3d6", transition: "#ff9c8a" };

/** `world` is the loaded world, `renderer` the scene renderer whose last frame the units are projected with. */
export function createPapiOverlay(world, renderer) {
  const papis = [];
  for (const airport of world.manifest.airports) for (const raw of airport.runways) {
    const rw = parseRunway(raw), placer = runwayPlacer(world.tile, renderer.frame, raw, rw.length);
    rw.ends.forEach((end, k) => {
      const units = papiUnits(rw, k).map((u) => placer.at(u.s, u.c, LIFT));
      // A PAPI shines towards its own approach only: seen from the far side of its runway it is dark, as in the lights layer.
      if (units.length) papis.push({ end: end.id, units, axis: placer.axis, towards: k === 0 ? -1 : 1 });
    });
  }
  const shown = [], placed = [];
  return {
    /** For checks: what was drawn last frame, per runway end: [{ x, y, d, colour }]. */
    inspect: () => shown.map((s) => ({ ...s })),
    /** Where each unit projects, drawn or not: the dash probe looks here for lights that must not be painted. */
    projected: () => placed.map((s) => ({ ...s })),
    /** Draw on a 2D context whose transform is in CSS pixels, over a scene `width` x `height` CSS pixels.
     * `below`: a unit with screen y greater than this is behind the glareshield (a number, or (screen x) => y). */
    draw(ctx, width, height, below = height, avoid = []) {
      shown.length = 0; placed.length = 0;
      const limit = typeof below === "function" ? below : () => below;
      const lights = renderer.layers().find((l) => l.id === "lights");
      const f = renderer.frameState();
      if (!lights?.on || !f?.light) return;
      const colours = renderer.inspect("lights")?.papi ?? {};
      const m = f.viewProj, e = f.eye;
      for (const p of papis) {
        const seen = colours[p.end];
        if (!seen) continue;
        const [ux, uy, uz] = p.units[0];
        if (Math.sign((e[0] - ux) * p.axis[0] + (e[1] - uy) * p.axis[1] + (e[2] - uz) * p.axis[2]) !== p.towards) continue;
        const pts = [];
        for (const [x, y, z] of p.units) {
          if (Math.hypot(x - e[0], y - e[1], z - e[2]) > RANGE) break;
          const w = m[3] * x + m[7] * y + m[11] * z + m[15];
          if (w <= 1) break;
          const nx = (m[0] * x + m[4] * y + m[8] * z + m[12]) / w, ny = (m[1] * x + m[5] * y + m[9] * z + m[13]) / w;
          if (Math.abs(nx) > 1 || Math.abs(ny) > 1) break;
          pts.push({ x: (nx + 1) / 2 * width, y: (1 - ny) / 2 * height });
        }
        if (pts.length !== p.units.length) continue;
        pts.forEach((q, i) => placed.push({ end: p.end, x: q.x, y: q.y, colour: seen[i] ?? "transition" }));
        // An instrument rect hides the whole bar, as before. The glareshield hides only the units behind it.
        if (pts.some((q) => avoid.some((r) => q.x > r.x - 6 && q.x < r.x + r.w + 6 && q.y > r.y - 6 && q.y < r.y + r.h + 6))) continue;
        const keep = pts.map((_, i) => i).filter((i) => pts[i].y <= limit(pts[i].x));
        if (!keep.length) continue;
        const discs = papiOnScreen(keep.map((i) => pts[i]));
        discs.forEach((d, j) => {
          const i = keep[j];
          const colour = COLOURS[seen[i]] ?? COLOURS.transition;
          // A light, not a disc: a bright core of a third of the spacing and a glow falling to nothing at half of it, in
          // the unit's colour (was a flat disc with a dark outline, "huge flat discs" on a real GPU, 29 November). The
          // spacing (papiOnScreen) is what keeps four units apart on a small screen; the core stays a few pixels.
          const r = d.d / 2, core = Math.max(1.4, Math.min(3.2, r * 0.38));
          // A soft shade behind the core (not an outline) so a white unit reads over sunlit concrete.
          const sh = ctx.createRadialGradient(d.x, d.y, core, d.x, d.y, core * 2.2);
          sh.addColorStop(0, "rgba(0,0,0,.42)"); sh.addColorStop(1, "rgba(0,0,0,0)");
          ctx.fillStyle = sh; ctx.beginPath(); ctx.arc(d.x, d.y, core * 2.2, 0, 7); ctx.fill();
          const g = ctx.createRadialGradient(d.x, d.y, 0, d.x, d.y, r);
          g.addColorStop(0, colour); g.addColorStop(core / r, colour); g.addColorStop(Math.min(0.99, core / r + 0.18), colour + "88"); g.addColorStop(1, colour + "00");
          ctx.fillStyle = g; ctx.beginPath(); ctx.arc(d.x, d.y, r, 0, 7); ctx.fill();
          ctx.fillStyle = "#ffffff"; ctx.globalAlpha = 0.55; ctx.beginPath(); ctx.arc(d.x, d.y, core * 0.45, 0, 7); ctx.fill(); ctx.globalAlpha = 1;
          shown.push({ end: p.end, x: d.x, y: d.y, d: d.d, colour: seen[i] });
        });
      }
    },
  };
}
