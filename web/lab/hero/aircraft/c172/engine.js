// What is seen of the engine: through the cowl's cooling inlets, the filter intake, the gap round the spinner, and
// under the cowl. A Lycoming O-320 (flat four, 160 hp: the 172P's O-320-D2J [TCDS 3A12]) as far as light reaches it:
// four finned cylinders with heads, rocker covers, pushrod tubes and plugs, the crankcase and its nose, the starter
// ring gear with the alternator's belt, the alternator, baffles and their rubber seals, the filter element and air
// box, intake pipes, the exhaust risers, muffler and tailpipe; and the cowl's dark inner surface and the firewall, so
// no opening shows sky.
//
// SOURCES. Layout and overall size from Lycoming's published O-320 installation data as generally known (width
// 32.2 in over the rocker covers, bore 5.125 in, cylinders staggered with No. 1 right front) and photographs of
// uncowled 172s; every dimension here is [E], fitted inside lines.js's cowl with clearance to the nose bowl's ducts
// (cowl.js). Original geometry.
//
// Part: "engine" (fixed). The tailpipe leaves the lower cowl on the right: EXHAUST gives the hole the cowl's skin needs.
import { add, sub, mul, mad, unit, curve, linspace, frame } from "../geom/kernel.js";
import { X, skin, skinNormal, skinY, skinZ, COWL, PROP, noseLean } from "./lines.js";
import { surf, bolt, disc, linkOutline } from "./gear-util.js";
import { SPIN } from "./prop.js";

export const MATERIALS = [
  { name: "engineGrey", baseColor: [0.22, 0.24, 0.26], metallic: 0, roughness: 0.5, coat: 0.2, kind: "plain" },            // Lycoming grey enamel
  { name: "engineBay", baseColor: [0.06, 0.06, 0.06], metallic: 0, roughness: 0.8, coat: 0, kind: "plain", f0cut: 0.5 },   // the cowl's inside
  { name: "baffleSeal", baseColor: [0.03, 0.03, 0.032], metallic: 0, roughness: 0.75, coat: 0, kind: "plain", grain: "rubber" },
  { name: "filterFoam", baseColor: [0.10, 0.10, 0.11], metallic: 0, roughness: 0.95, coat: 0, kind: "plain", grain: "fabric", f0cut: 0.6 },
  { name: "ignitionLead", baseColor: [0.16, 0.05, 0.03], metallic: 0, roughness: 0.6, coat: 0, kind: "plain" },
  { name: "beltRubber", baseColor: [0.025, 0.025, 0.025], metallic: 0, roughness: 0.8, coat: 0, kind: "plain", grain: "rubber" },
];

const YC = PROP.thrustY;                      // the crankshaft's height
/** Cylinder centres (B x): No. 1 right front, 2 left front, 3 right rear, 4 left rear. */
const CYL = [[1.900, 1], [1.870, -1], [1.735, 1], [1.705, -1]];
/** The tailpipe: where its axis crosses the lower cowl's skin, its direction (down and aft), outer radius; the hole to cut. */
export const EXHAUST = { exit: [1.385, -0.722, 0.16], dir: unit([-0.50, -0.86, 0]), radius: 0.027, hole: { centre: [1.385, -0.722, 0.16], across: 0.066, along: 0.082 } };

/** Fins as a lathe profile: n fins from h0, pitch p, root radius r0, tip radius r1 (each fin tapering to a flat tip). */
function fins(h0, n, p, r0, r1) {
  const out = [[r0, h0 - 0.002]];
  for (let k = 0; k < n; k++) { const h = h0 + k * p; out.push([r0, h], [r1, h + 0.30 * p], [r1, h + 0.48 * p], [r0, h + 0.78 * p]); }
  out.push([r0, h0 + n * p + 0.001]);
  return out;
}

export function generate(model) {
  const M = (n) => model.mat(n), d = Math.sqrt(model.detail), sm = model.detail < 0.3;
  const e = model.part("engine");
  const xFace = COWL.faceX;

  // The far and phone LODs (detail < 0.08): from outside only the tailpipe shows (the ducts and the backplate's hole are
  // closed dark in cowl.js), so the engine bay is left out.
  if (model.detail >= 0.08) {
  // ---- The cowl's inside (so the openings look into a dark bay, not at the sky) and the firewall.
  {
    const x0 = X(-0.4), x1 = X(-36.6), inset = 0.010;
    const inner = (x, g) => mad(skin(x, g), skinNormal(x, g), -inset);
    surf(e, inner, linspace(x0, x1, Math.round(30 * d)), linspace(-1, 1, Math.round(96 * d)), { mat: M("engineBay"), inward: true }, (x) => [x, YC - 0.1, 0]);
    const c = [x0, YC - 0.12, 0];
    surf(e, (u, g) => { const p = inner(x0, g); return [x0, c[1] + (p[1] - c[1]) * u, p[2] * u]; }, linspace(0.02, 1, 5), linspace(-1, 1, Math.round(64 * d)), { mat: M("engineBay") }, [x0 - 1, c[1], 0]);
  }

  // ---- Crankcase, its nose, the crankshaft flange, the starter ring gear with the belt groove behind it.
  e.rbox([1.865, YC - 0.012, 0], [0.245, 0.118, 0.105], 0.05, { mat: M("engineGrey"), segs: 5 });
  e.rbox([1.83, YC - 0.19, 0], [0.19, 0.07, 0.115], 0.035, { mat: M("engineGrey"), segs: 4 });   // the sump
  const xRing = Math.min(xFace - 0.030, SPIN.base - 0.045);
  e.lathe([[0.105, -0.085], [0.085, -0.03], [0.058, -0.012], [0.058, 0.0]], { origin: [xRing, YC, 0], axis: [1, 0, 0], segs: 36, mat: M("engineGrey") });
  {
    // Ring gear: teeth round a flywheel-like support, a vee groove for the belt on its aft side.
    const r0 = 0.142, teeth = 122, n = Math.round(teeth * 4 * Math.min(1, d));
    const gearFn = (a, v) => { const tooth = 0.5 + 0.5 * Math.cos(a * teeth), r = r0 + 0.0042 * Math.min(1, Math.max(0, tooth * 2.4 - 0.7)); const h = [0, 0, 0.010, 0.010][v], rr = [r0 - 0.004, r, r, r0 - 0.004][v]; return [xRing + h, YC + rr * Math.cos(a), rr * Math.sin(a)]; };
    if (!sm) for (const v of [0, 1, 2]) surf(e, (a, t) => { const p = gearFn(a, v), q = gearFn(a, v + 1); return add(p, mul(sub(q, p), t)); }, linspace(0, 2 * Math.PI, n), [0, 1], { mat: M("steelDark") }, (a) => [xRing + 0.005, YC + 0.12 * Math.cos(a), 0.12 * Math.sin(a)]);
    e.lathe([[0.040, 0.010], [0.140, 0.010]], { origin: [xRing, YC, 0], axis: [1, 0, 0], segs: 48, mat: M("steelDark"), flip: true });
    e.lathe([[0.140, 0], [0.118, -0.002], [0.110, -0.012], [0.118, -0.022], [0.050, -0.024]], { origin: [xRing, YC, 0], axis: [1, 0, 0], segs: 48, mat: M("steelDark"), flip: true });
    if (!sm) for (let k = 0; k < 6; k++) { const a = k * Math.PI / 3; e.lathe([[0.020, 0.0105], [0.016, 0.0105]], { origin: [xRing, YC + 0.075 * Math.cos(a), 0.075 * Math.sin(a)], axis: [1, 0, 0], segs: 12, mat: M("cavity") }); }
  }
  // ---- The alternator low on the right, its pulley, the belt from the ring gear's groove.
  const alt = [xRing - 0.012, YC - 0.140, 0.205];
  e.lathe([[0, -0.125], [0.050, -0.125], [0.058, -0.115], [0.058, -0.030], [0.050, -0.022], [0.022, -0.022], [0.022, -0.008], [0.036, -0.008], [0.030, 0], [0.036, 0.008], [0.014, 0.008], [0.014, 0.014], [0, 0.014]], { origin: alt, axis: [1, 0, 0], segs: 32, mat: M("aluminiumCast") });
  if (!sm) for (let k = 0; k < 12; k++) { const a = k * Math.PI / 6; e.rbox([0, 0, 0], [0.0012, 0.006, 0.030], 0.0005, { mat: M("cavity"), segs: 1, frame: frame([alt[0] - 0.072, alt[1] + 0.0585 * Math.cos(a), alt[2] + 0.0585 * Math.sin(a)], [1, 0, 0], [0, Math.cos(a), Math.sin(a)]) }); }
  {
    let o = linkOutline([0, YC], [alt[2], alt[1]], 0.112, 0.032, 14);
    const path = [...o, o[0], o[1]].map(([z, y]) => [xRing - 0.012, y, z]);
    e.tube(path, [0.0035, 0.006], { segs: 8, mat: M("beltRubber"), caps: "none", up: [1, 0, 0] });
    // The alternator's bracket and tension arm.
    e.rbox([alt[0] - 0.07, alt[1] + 0.085, alt[2] - 0.05], [0.012, 0.035, 0.012], 0.004, { mat: M("steelDark") });
    e.rbox([alt[0] - 0.02, alt[1] - 0.045, alt[2] - 0.075], [0.004, 0.010, 0.075], 0.002, { mat: M("steelDark") });
  }

  // ---- Cylinders: finned steel barrels, finned aluminium heads, rocker covers, pushrod tubes, plugs and leads, pipes.
  for (const [xc, s] of CYL) {
    const o = [xc, YC, 0], ax = [0, 0, s], front = xc > 1.9;
    e.lathe([[0.070, 0.100], ...fins(0.118, 13, 0.0082, 0.069, 0.0825).slice(1)], { origin: o, axis: ax, segs: front ? 56 : 36, mat: M("engineGrey") });
    e.lathe([...fins(0.232, 12, 0.0096, 0.074, 0.092), [0.060, 0.352]], { origin: o, axis: ax, segs: front ? 56 : 36, mat: M("aluminiumCast") });
    // Rocker box and its cover, with the cover's screws.
    e.rbox([xc, YC, s * 0.358], [0.056, 0.070, 0.012], 0.008, { mat: M("aluminiumCast"), segs: 3 });
    e.rbox([xc, YC, s * 0.378], [0.052, 0.066, 0.014], 0.012, { mat: M("engineGrey"), segs: 4 });
    if (!sm) for (const [dx, dy] of [[-0.040, -0.054], [0.040, -0.054], [-0.040, 0.054], [0.040, 0.054]]) bolt(e, [xc + dx, YC + dy, s * 0.3915], [0, 0, s], 0.005, 0.004, M("steelDark"));
    // Pushrod shroud tubes under the barrel, from the case to the head.
    for (const dx of [-0.028, 0.028]) e.tube([[xc + dx, YC - 0.080, s * 0.100], [xc + dx * 1.15, YC - 0.090, s * 0.245]], 0.0095, { segs: 12, mat: M("aluminium"), caps: "flat" });
    // Spark plug (top) with its lead back to the harness; the lower plug's lead is out of sight.
    {
      const p = [xc + 0.018, YC + 0.084, s * 0.292], n = unit([0.15, 1, s * 0.25]);
      bolt(e, p, n, 0.011, 0.014, M("steel"));
      e.tube([mad(p, n, 0.014), mad(p, n, 0.036)], 0.0075, { segs: 10, mat: M("steelDark"), caps: "flat" });
      const lead = curve([mad(p, n, 0.036), mad(p, n, 0.06), [xc - 0.05, YC + 0.11, s * 0.24], [xc - 0.12, YC + 0.105, s * 0.16], [1.66, YC + 0.10, s * 0.09]]);
      e.tube(linspace(0, 1, 16).map((t) => lead(t)), 0.0042, { segs: 8, mat: M("ignitionLead"), caps: "flat" });
    }
    // Exhaust riser from the head's underside down to the muffler; the intake pipe from the sump up to the head.
    const ex = curve([[xc + 0.030, YC - 0.075, s * 0.305], [xc + 0.032, YC - 0.17, s * 0.30], [xc - 0.05 - (xc - 1.61) * 0.5, YC - 0.285, s * 0.22], [1.60, YC - 0.345, s * 0.15]]);
    e.tube(linspace(0, 1, 14).map((t) => ex(t)), 0.0215, { segs: 16, mat: M("stainlessHeat"), caps: "flat" });
    e.lathe([[0.0215, 0], [0.034, 0.001], [0.034, 0.006], [0.0215, 0.007]], { origin: [xc + 0.030, YC - 0.082, s * 0.305], axis: [0, -1, 0], segs: 16, mat: M("stainlessHeat") });
    const inp = curve([[xc - 0.032, YC - 0.075, s * 0.300], [xc - 0.036, YC - 0.15, s * 0.27], [xc - 0.03, YC - 0.215, s * 0.17], [xc - 0.02, YC - 0.225, s * 0.10]]);
    e.tube(linspace(0, 1, 12).map((t) => inp(t)), 0.019, { segs: 14, mat: M("engineGrey"), caps: "flat" });
  }

  // ---- Baffles: sheet aluminium round the cylinders up to the cowl, with rubber seal strips along their free edges.
  {
    const top = (x, z) => (skinY(x, z, true) ?? skin(x, 0)[1] - 0.2) - 0.030;   // a little under the cowl's inside
    const sheet = (pts, n) => e.polygon(pts, n, M("aluminium"), { double: true });
    const strip = (a, b, lean) => { const up = [0, 0.028, 0], q = add(up, lean); e.polygon([a, b, add(b, q), add(a, q)], unit([lean[2] !== 0 ? -Math.sign(lean[2]) : 0, 0.3, lean[0] !== 0 ? -Math.sign(lean[0]) : 0]), M("baffleSeal"), { double: true }); };
    const zr = 0.428, xr = 1.60, xf = xFace - 0.118, yb = YC - 0.105, zf = Math.min(zr, skinZ(xf + 0.03, YC + 0.03) - 0.032);
    for (const s of [-1, 1]) {
      // The side wall outboard of the rocker covers, the seal leaning inboard along its top.
      const a = [xf + 0.03, top(xf + 0.03, zf), s * zf], b = [xr, top(xr, zr), s * zr];
      sheet([[xf + 0.03, yb, s * zf], [xr, yb, s * zr], b, a], unit([zr - zf, 0, -s * (xf + 0.03 - xr)]));
      strip(a, b, [0, 0, -s * 0.016]);
      // The floor ramp from under the inlet's duct back to the front cylinder's underside.
      sheet([[xf, YC - 0.062, s * 0.13], [xf, YC - 0.062, s * 0.33], [CYL[0][0] + 0.02, YC - 0.088, s * 0.33], [CYL[0][0] + 0.02, YC - 0.088, s * 0.13]], [0, s, 0]);
      // The front wall outboard of the inlet's duct.
      sheet([[xf + 0.03, yb, s * 0.305], [xf + 0.03, yb, s * zf], [xf + 0.03, top(xf + 0.03, zf), s * zf], [xf + 0.03, top(xf + 0.03, 0.305), s * 0.305]], [s, 0, 0]);
    }
    // The rear wall across the engine behind the aft cylinders, its seal leaning forward.
    const ra = [xr, top(xr, zr), -zr], rm = [xr, top(xr, 0), 0], rb = [xr, top(xr, zr), zr];
    sheet([[xr, yb, -zr], [xr, yb, zr], rb, rm, ra], [1, 0, 0]);
    strip(ra, rm, [0.016, 0, 0]); strip(rm, rb, [0.016, 0, 0]);
    // The front wall between the inlets, over the crankcase's nose.
    sheet([[xf + 0.03, YC + 0.10, -0.15], [xf + 0.03, YC + 0.10, 0.15], [xf + 0.03, top(xf + 0.03, 0.15), 0.15], [xf + 0.03, top(xf + 0.03, 0), 0], [xf + 0.03, top(xf + 0.03, 0.15), -0.15]], [-1, 0, 0]);
  }

  // ---- The carburettor air filter behind its intake: a pleated element in a frame, the air box behind it.
  {
    const f = COWL.filter, xe = xFace - noseLean(xFace, f.c[1]) - 0.070, hz = f.half[0] + 0.012, hy = f.half[1] + 0.012, pitch = 0.0075;
    const pleat = (z, y) => { return [xe + 0.0050 * Math.cos(2 * Math.PI * z / pitch), y, z]; };
    const n = Math.round(2 * hz / pitch) * 8;
    surf(e, pleat, linspace(-hz, hz, n).map((z) => f.c[0] + z), linspace(f.c[1] - hy, f.c[1] + hy, 2), { mat: M("filterFoam") }, [xe - 1, f.c[1], 0]);
    e.rbox([xe - 0.075, f.c[1] - 0.005, f.c[0]], [0.065, hy + 0.02, hz + 0.01], 0.012, { mat: M("engineBay") });
  }

  }

  // ---- Muffler and tailpipe. The pipe is a real tube at its mouth: wall, lip, a dark bore.
  {
    e.tube([[1.60, YC - 0.36, -0.20], [1.60, YC - 0.36, 0.20]], 0.062, { segs: 24, mat: M("stainlessHeat"), caps: "round" });
    const E = EXHAUST, end = mad(E.exit, E.dir, 0.085);
    const run = curve([[1.585, YC - 0.40, 0.16], [1.53, YC - 0.47, 0.16], mad(E.exit, E.dir, -0.14), mad(E.exit, E.dir, -0.06)]);
    e.tube(linspace(0, 1, 14).map((t) => run(t)), E.radius, { segs: 24, mat: M("stainlessHeat"), caps: "none" });
    const lat = { origin: end, axis: E.dir, segs: 32 };
    e.lathe([[E.radius, -0.146], [E.radius, -0.0008], [E.radius - 0.0005, 0], [E.radius - 0.0013, 0]], { ...lat, mat: M("stainlessHeat") });
    e.lathe([[E.radius - 0.0013, 0], [E.radius - 0.0013, -0.03]], { ...lat, mat: M("stainlessHeat") });
    e.lathe([[E.radius - 0.0013, -0.03], [E.radius - 0.0013, -0.14]], { ...lat, mat: M("cavity") });
    e.lathe([[E.radius - 0.0013, -0.14], [0, -0.14]], { ...lat, mat: M("cavity") });
    // The clamp where the pipe's support strap takes it, just inside the cowl.
    e.lathe([[E.radius, -0.012], [E.radius + 0.003, -0.011], [E.radius + 0.003, 0.011], [E.radius, 0.012]], { origin: mad(E.exit, E.dir, -0.02), axis: E.dir, segs: 24, mat: M("steel") });
  }
  void disc;
}
