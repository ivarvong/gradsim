// The landing gear: tubular spring-steel main legs under streamline fairings, steps, brakes, wheels and tyres with a
// ribbed tread, speed fairings; the nose gear's oleo, torque links, shimmy damper, steering rods, fork and wheel.
//
// SOURCES. Axle positions and tyre radii are the physics model's (lines.js GEAR; the radii are loaded radii, about
// 0.86 of the unloaded 6.00-6 / 5.00-5 tyres' [TCDS 3A12 tyre sizes], and every wheel dimension here is scaled with
// them so the tyres stand on the ground the physics stands on). Track 8 ft 4.5 in and wheel base 5 ft 5 in [POH] are
// what GEAR gives. Everything else is [E]: estimated from photographs of 172N/P gear (tube diameters, the fairings'
// shapes, the oleo's exposed length, the links, the damper), original geometry.
//
// Parts: "gear" (fixed), "wheelL", "wheelR", "noseWheel" (turn about their axles, inputs of the same names, radians,
// rolling forward positive), "noseFork" (everything that steers: piston, fork, torque links, the nose fairing; input
// "controls.yaw", +-10 degrees, right pedal turns the wheel right).
import { add, sub, mul, mad, unit, cross, curve, linspace, cosspace, merge, circle, roundRect, sdRoundRect, frame, DEG, clamp } from "../geom/kernel.js";
import { GEAR } from "./lines.js";
import { seg, surf, bolt, disc, sleeve, linkOutline } from "./gear-util.js";

export const MATERIALS = [
  { name: "antiSlip", baseColor: [0.035, 0.035, 0.035], metallic: 0, roughness: 0.95, coat: 0, kind: "plain", grain: "pebble", f0cut: 0.5 },
  { name: "brakeDisc", baseColor: [0.50, 0.47, 0.44], metallic: 1, roughness: 0.42, coat: 0, kind: "metal", grain: "brushed" },
  { name: "fairingInside", baseColor: [0.42, 0.41, 0.37], metallic: 0, roughness: 0.8, coat: 0, kind: "plain" },
  { name: "hose", baseColor: [0.03, 0.03, 0.03], metallic: 0, roughness: 0.6, coat: 0, kind: "plain", grain: "rubber" },
];

/** The steering axis of the nose gear: a point on it and its direction (up, raked 6 degrees: the top aft). [E] */
const NOSE_RAKE = 6 * DEG;
export const NOSE_AXIS = { point: [GEAR.noseAxle[0] + 0.012, GEAR.noseAxle[1], 0], dir: [-Math.sin(NOSE_RAKE), Math.cos(NOSE_RAKE), 0] };
const onAxis = (y) => mad(NOSE_AXIS.point, NOSE_AXIS.dir, (y - NOSE_AXIS.point[1]) / NOSE_AXIS.dir[1]);

/** A tyre's meridian [[r, h], ...] from the inboard bead round the tread to the outboard bead: R outer radius, W
 *  section width, Rr bead seat radius; four circumferential grooves (a rib tread), two moulding rings on each wall. */
function tyreProfile(R, W, Rr) {
  const H = R - Rr, tw = 0.335 * W, gw = 0.034 * W, gd = 0.022 * R;
  const crown = (h) => R - 0.055 * R * (h / tw) ** 2;
  const half = [[crown(0), 0]];
  let h = 0;
  for (const gc of [0.085 * W, 0.235 * W]) {
    for (const q of linspace(h, gc - gw / 2, 3).slice(1)) half.push([crown(q), q]);
    half.push([crown(gc) - gd, gc - gw / 2 + 0.0006], [crown(gc) - gd, gc + gw / 2 - 0.0006], [crown(gc + gw / 2), gc + gw / 2]);
    h = gc + gw / 2;
  }
  for (const q of linspace(h, tw, 3).slice(1)) half.push([crown(q), q]);
  // The shoulder and the wall: a smooth curve from the tread's edge to the bead.
  const wall = curve([[crown(tw), tw], [R - 0.105 * H, 0.425 * W], [Rr + 0.66 * H, 0.488 * W], [Rr + 0.42 * H, 0.5 * W], [Rr + 0.17 * H, 0.445 * W], [Rr + 0.03 * H, 0.365 * W], [Rr - 0.03 * H, 0.33 * W]]);
  const ring = (t) => 0.0012 * (Math.exp(-(((t - 0.36) / 0.018) ** 2)) + Math.exp(-(((t - 0.72) / 0.018) ** 2)));   // moulded rings stand out of the wall
  for (let k = 1; k <= 40; k++) { const t = k / 40, p = wall(t), d = wall.d(t), l = Math.hypot(d[0], d[1]) || 1, b = ring(t); half.push([p[0] + d[1] / l * b, p[1] - d[0] / l * b]); }
  return [...half.slice(1).reverse().map(([r, q]) => [r, -q]), ...half];
}

/** One wheel in its own axes (origin the axle's centre, z outboard): the rotating things into `wheel`, the fixed
 *  (brake caliper, torque plate, axle) into `fixed`. */
function wheel(model, wheel, fixed, R, W, o = {}) {
  const M = (n) => model.mat(n), Rr = 0.36 * R, sm = model.detail < 0.3;
  const lat = { origin: [0, 0, 0], axis: [0, 0, 1], ref: [1, 0, 0] };
  wheel.lathe(tyreProfile(R, W, Rr), { ...lat, segs: 96, mat: (r) => (Math.abs(r.b) < 0.34 * W ? M("tyre") : M("tyreWall")) });
  // The wheel halves: the outboard face (flange, dished web, bearing cap), the inboard face.
  const hb = 0.335 * W;
  wheel.lathe([[Rr + 0.004, hb - 0.014], [Rr + 0.011, hb - 0.004], [Rr + 0.010, hb + 0.003], [Rr + 0.004, hb + 0.005], [Rr - 0.004, hb - 0.002], [Rr - 0.008, hb - 0.016], [0.66 * Rr, 0.2 * W], [0.50 * Rr, 0.2 * W], [0.47 * Rr, 0.25 * W], [0.44 * Rr, 0.33 * W], [0.40 * Rr, 0.355 * W], [0.2 * Rr, 0.365 * W], [0, 0.366 * W]],
    { ...lat, segs: 48, mat: M("aluminiumCast") });
  wheel.lathe([[0, -0.17 * W], [0.6 * Rr, -0.17 * W], [0.68 * Rr, -0.2 * W], [Rr - 0.008, -hb + 0.016], [Rr - 0.004, -hb + 0.002], [Rr + 0.004, -hb - 0.005], [Rr + 0.010, -hb - 0.003], [Rr + 0.011, -hb + 0.004], [Rr + 0.004, -hb + 0.014]],
    { ...lat, segs: 48, mat: M("aluminiumCast") });
  if (!sm) {
    // Three through-bolts, the valve stem.
    for (let k = 0; k < 3; k++) { const a = k * 2 * Math.PI / 3 + 0.4, p = [0.58 * Rr * Math.cos(a), 0.58 * Rr * Math.sin(a), 0.2 * W]; bolt(wheel, p, [0, 0, 1], 0.0065, 0.005, M("steelDark")); }
    const va = 1.9, vp = [(Rr - 0.014) * Math.cos(va), (Rr - 0.014) * Math.sin(va), hb - 0.03];
    wheel.tube([vp, add(vp, [-0.012 * Math.cos(va), -0.012 * Math.sin(va), 0.022])], 0.0035, { segs: 8, mat: M("rubber"), caps: "flat" });
    wheel.tube([add(vp, [-0.012 * Math.cos(va), -0.012 * Math.sin(va), 0.022]), add(vp, [-0.016 * Math.cos(va), -0.016 * Math.sin(va), 0.03])], 0.0028, { segs: 8, mat: M("brass"), caps: "flat" });
  }
  if (o.brake) {
    // The brake disc (turns with the wheel) and its bolted flange.
    const h0 = -(hb + 0.030), h1 = h0 + 0.005, ro = 1.17 * Rr, ri = 0.6 * Rr;
    wheel.lathe([[ri, h0], [ro, h0], [ro, h1], [ri, h1], [ri, h0]], { ...lat, segs: 56, mat: M("brakeDisc") });
    wheel.lathe([[ri + 0.003, h1], [ri + 0.003, -0.2 * W], [ri - 0.002, -0.2 * W]], { ...lat, segs: 40, mat: M("steelDark"), flip: true });
    wheel.lathe([[ri - 0.002, h1 + 0.0005], [ri + 0.003, h1 + 0.0005]], { ...lat, segs: 40, mat: M("steelDark"), flip: true });
    // Fixed: the caliper astride the disc behind the axle, the torque plate, the bleed nipple.
    const ca = 200 * DEG, cr = 0.93 * Rr, cf = { o: [cr * Math.cos(ca), cr * Math.sin(ca), (h0 + h1) / 2], x: [Math.cos(ca), Math.sin(ca), 0], y: [-Math.sin(ca), Math.cos(ca), 0], z: [0, 0, 1] };
    fixed.rbox([0, 0, -0.016], [0.030, 0.036, 0.013], 0.005, { frame: cf, mat: M("aluminiumCast") });
    fixed.rbox([0.012, 0, 0.004], [0.018, 0.034, 0.012], 0.004, { frame: cf, mat: M("aluminiumCast") });
    fixed.rbox([0, 0, 0.012], [0.026, 0.030, 0.0045], 0.002, { frame: cf, mat: M("steelDark") });
    for (const q of [-0.022, 0.022]) bolt(fixed, [cf.o[0] + cf.y[0] * q, cf.o[1] + cf.y[1] * q, cf.o[2] - 0.029], [0, 0, -1], 0.006, 0.005, M("steelDark"));
    fixed.lathe([[0, h0 - 0.026], [0.62 * Rr, h0 - 0.026], [0.62 * Rr, h0 - 0.020], [0.3 * Rr, h0 - 0.020]], { ...lat, segs: 28, mat: M("steelDark"), flip: true });
    fixed.lathe([[0.62 * Rr, h0 - 0.026], [0.62 * Rr, h0 - 0.020]], { ...lat, segs: 28, mat: M("steelDark") });
    wheel.meta = { caliper: cf, h0 };
  }
}

/**
 * A speed fairing about a wheel (axle centre A, tyre radius R, width W; B axes): a closed teardrop shell with the
 * tyre standing out of a cut-out underneath, its inside, the cut-out's edge. `len` overall length.
 */
function fairing(model, part, A, R, W, len, o = {}) {
  const M = (n) => model.mat(n), d = Math.sqrt(model.detail);
  const tm = o.tm ?? 0.37, xn = A[0] + (o.ahead ?? 0.43) * len, top = A[1] + R + (o.over ?? 0.03), yb = A[1] - 0.60 * R, hh = (top - yb) / 2, hw = W / 2 + (o.side ?? 0.034);
  // Thickness along the length: a bullet nose, the greatest section at tm, a long taper to a small blunt tail.
  const th = (t) => (t < tm ? Math.pow(Math.max(0, 1 - Math.pow((tm - t) / tm, 2.3)), 0.52) : 0.06 + 0.94 * Math.pow(Math.max(0, 1 - Math.pow((t - tm) / (1 - tm), 1.75)), 1.2));
  // The bottom line stays nearly level (it rises a little to the nose and to the tail); the top line carries the taper.
  const lift = (t) => (t < tm ? 0.22 * R * ((tm - t) / tm) ** 2.4 : 0.30 * R * ((t - tm) / (1 - tm)) ** 2);
  const yc = (t) => yb + lift(t) + hh * th(t);
  const shell = (inset) => (t, a) => {
    const s = th(t), c = Math.cos(a), sn = Math.sin(a), up = c >= 0, e = up ? 2.25 : 3.2;
    const b = Math.max(1e-5, (hh - inset) * s), hz = Math.max(1e-5, (hw - inset) * (0.25 * s + 0.75 * Math.pow(s, 0.8)));
    const rho = Math.pow(Math.pow(Math.abs(sn) / hz, e) + Math.pow(Math.abs(c) / b, e), -1 / e);
    return [xn - t * len, yc(t) + rho * c, A[2] + rho * sn];
  };
  const us = merge([cosspace(0, tm, Math.round(22 * d)), linspace(tm, 1, Math.round(34 * d))]), vs = linspace(0, 2 * Math.PI, Math.round(72 * d));
  const hx = 0.87 * R + 0.016, hz = W / 2 + 0.013;
  const cut = (fn) => (t, a) => { if (Math.cos(a) > -0.72) return 1; const p = fn(t, a); return sdRoundRect(p[0] - A[0], p[2] - A[2], hx, hz, 0.028); };
  const axisPt = (t) => [xn - t * len, yc(t), A[2]];
  const r = surf(part, shell(0), us, vs, { mat: M("fibreglass"), clip: cut(shell(0)) }, axisPt);
  for (const loop of r.loops) part.rim(loop, [[0, 0], [0.0004, -0.0006], [0.0004, -0.0035]], { mat: M("fibreglass") });
  surf(part, shell(0.0035), us, vs, { mat: M("fairingInside"), clip: cut(shell(0.0035)), inward: true }, axisPt);
  // The tail's blunt end, closed.
  { const pe = axisPt(1), re = shell(0)(1, 0)[1] - pe[1]; part.lathe([[re, 0], [re * 0.6, 0.004], [0, 0.005]], { origin: pe, axis: [-1, 0, 0], segs: 16, mat: M("fibreglass") }); }
  return { top, yb, hw };
}

export function generate(model) {
  const M = (n) => model.mat(n), d = Math.sqrt(model.detail), sm = model.detail < 0.3;
  const gear = model.part("gear");
  const R = GEAR.mainR, W = 0.155, Rn = GEAR.noseR, Wn = 0.118;

  // ---- Main gear, each side.
  for (const s of [-1, 1]) {
    const A = GEAR.mainAxle(s), name = s < 0 ? "wheelL" : "wheelR";
    const wh = model.part(name, { anim: { hinge: { point: A, axis: [0, 0, -1] }, input: name } });
    const wf = { o: A, x: [1, 0, 0], y: [0, s, 0], z: [0, 0, s] };   // z outboard (a half turn about x for the left wheel)
    wh.within(wf, () => gear.within(wf, () => wheel(model, wh, gear, R, W, { brake: true })));
    // The axle through the wheel, its outboard nut under the bearing cap; inboard it carries the leg's end fitting.
    gear.tube([[A[0], A[1], A[2] - s * (W / 2 + 0.085)], [A[0], A[1], A[2] + s * 0.3 * W]], 0.017 * R / 0.19, { segs: 16, mat: M("steel"), caps: "flat" });

    // The leg: a tapered spring-steel tube from the fuselage's gear box (inside the belly) out and down to the axle.
    const zEnd = A[2] - s * (W / 2 + 0.082);
    const leg = curve([[A[0] + 0.03, -0.625, s * 0.20], [A[0] + 0.024, -0.700, s * 0.40], [A[0] + 0.016, -0.795, s * 0.65], [A[0] + 0.008, -0.890, s * 0.90], [A[0] + 0.002, -0.972, zEnd - s * 0.045], [A[0], A[1] - 0.003, zEnd + s * 0.005], [A[0], A[1], zEnd + s * 0.04]]);
    const N = Math.round(36 * d), path = linspace(0, 1, N).map((t) => leg(t));
    gear.tube(path, (t) => 0.027 - 0.008 * t, { segs: 20, mat: M("paintGrey"), caps: "flat" });
    // The axle fitting on the leg's end: a collar and four bolts.
    gear.lathe([[0.030, -0.012], [0.030, 0.012], [0.022, 0.016]], { origin: [A[0], A[1], zEnd + s * 0.035], axis: [0, 0, s], segs: 20, mat: M("steelDark") });
    gear.lathe([[0.022, -0.016], [0.030, -0.012]], { origin: [A[0], A[1], zEnd + s * 0.035], axis: [0, 0, s], segs: 20, mat: M("steelDark") });
    // The leg's fairing: a streamline sleeve from the fuselage (flared into a cuff there) to just short of the wheel.
    const t0 = 0.13, t1 = 0.915, flare = (t) => Math.max(0, 1 - (t - t0) / 0.13) ** 2, tip = (t) => Math.max(0, (t - (t1 - 0.08)) / 0.08) ** 2;
    sleeve(gear, leg, (t) => 0.158 - 0.050 * t + 0.10 * flare(t), (t) => 0.060 - 0.016 * t + 0.045 * flare(t) + 0.0 * tip(t),
      { us: merge([linspace(t0, t0 + 0.14, Math.round(10 * d)), linspace(t0 + 0.14, t1, Math.round(22 * d))]), ws: cosspace(-1, 1, Math.round(40 * d)), mat: M("fibreglass"), pivot: 0.33 });
    // Its lower end cap (the sleeve is open-ended: close it with a streamline plug).
    {
      const p = leg(t1), T = unit(leg.d(t1)), ec = unit(sub([-1, 0, 0], mul(T, -T[0]))), ch = 0.158 - 0.050 * t1, thk = 0.060 - 0.016 * t1;
      const f = { o: p, x: ec, y: cross(T, ec), z: T };
      const outl = []; for (let k = 0; k < 28; k++) { const w = -1 + 2 * k / 28, x = w * w; outl.push([(x - 0.33) * ch, Math.sign(w) * (5 * (0.2969 * Math.sqrt(x) - 0.126 * x - 0.3516 * x * x + 0.2843 * x ** 3 - 0.1036 * x ** 4)) * thk]); }
      gear.prism(outl, { frame: f, z0: -0.002, z1: 0.004, bevel: 0.003, mat: M("fibreglass"), smoothOutline: true, bottom: false });
    }
    // The step: a non-skid plate on a strap round the leg, a hand's breadth out from the fuselage.
    {
      const ts = 0.36, p = leg(ts), up = [0, 1, 0];
      const c = [p[0] + 0.012, p[1] + 0.052, p[2]];
      gear.rbox(c, [0.060, 0.004, 0.042], 0.003, { mat: M("paintGrey") });
      gear.rbox([c[0], c[1] + 0.0042, c[2]], [0.054, 0.0012, 0.037], 0.001, { mat: M("antiSlip"), segs: 1 });
      for (const q of [-0.03, 0.03]) gear.rbox([c[0] + q, c[1] - 0.026, c[2]], [0.003, 0.026, 0.016], 0.002, { mat: M("paintGrey"), segs: 2 });
      gear.rbox([c[0], c[1] - 0.012, c[2]], [0.034, 0.002, 0.012], 0.001, { mat: M("paintGrey"), segs: 1 });
      void up;
    }
    // The brake line: out of the fairing's foot, a loop of hose to the caliper.
    if (!sm) {
      const p = leg(t1 + 0.01), cal = [A[0] - 0.062, A[1] - 0.026, A[2] - s * (0.335 * W + 0.045)];
      const hose = curve([[p[0] - 0.03, p[1] - 0.012, p[2]], [p[0] - 0.045, p[1] - 0.04, p[2] + s * 0.03], [cal[0] - 0.012, cal[1] + 0.03, cal[2] - s * 0.012], [cal[0], cal[1] + 0.012, cal[2]]]);
      gear.tube(linspace(0, 1, 14).map((t) => hose(t)), 0.0035, { segs: 8, mat: M("hose"), caps: "flat" });
      disc(gear, hose(1), [0, 1, 0], 0.005, 0.006, M("brass"), { segs: 8 });
    }
    // The speed fairing with its mounting plate on the inboard side, and the scraper behind the tyre.
    const fr = fairing(model, gear, A, R, W, 0.80);
    disc(gear, [A[0], A[1] + 0.01, A[2] - s * (fr.hw - 0.002)], [0, 0, -s], 0.062, 0.004, M("fibreglass"), { segs: 28, bevel: 0.002 });
    if (!sm) for (let k = 0; k < 4; k++) { const a = k * Math.PI / 2 + 0.6; disc(gear, [A[0] + 0.048 * Math.cos(a), A[1] + 0.01 + 0.048 * Math.sin(a), A[2] - s * (fr.hw + 0.002)], [0, 0, -s], 0.005, 0.002, M("steel"), { segs: 10 }); }
    gear.rbox([A[0] - R - 0.010, A[1] - 0.12 * R, A[2]], [0.002, 0.03, W / 2 - 0.012], 0.001, { mat: M("steelDark"), segs: 1 });
  }

  // ---- Nose gear.
  const A = GEAR.noseAxle, ax = NOSE_AXIS.dir;
  const fork = model.part("noseFork", { anim: { hinge: { point: NOSE_AXIS.point, axis: ax }, input: "controls.yaw", gain: -10 * DEG } });
  const nw = model.part("noseWheel", { anim: [{ hinge: { point: A, axis: [0, 0, -1] }, input: "noseWheel" }, { parent: "noseFork" }] });
  nw.within({ o: A, x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] }, () => wheel(model, nw, fork, Rn, Wn, {}));
  const yCrown = A[1] + Rn + 0.034, yBarrel = yCrown + 0.088, yCollar = yBarrel + 0.012;
  // Fork: a crown block over the tyre, two arms down to the axle, the axle bolt.
  const pc = onAxis(yCrown);
  fork.rbox([pc[0], yCrown + 0.004, 0], [0.030, 0.016, 0.052], 0.008, { mat: M("paintWhite") });
  for (const s of [-1, 1]) {
    const zo = Wn / 2 + 0.017;
    const arm = curve([[pc[0], yCrown + 0.004, s * 0.040], [pc[0] - 0.002, yCrown - 0.006, s * (zo - 0.012)], [pc[0] - 0.004, yCrown - 0.035, s * zo], [A[0] + 0.004, A[1] + 0.06, s * zo], [A[0], A[1] - 0.012, s * zo]]);
    fork.tube(linspace(0, 1, Math.round(18 * d)).map((t) => arm(t)), (t) => [0.019 - 0.004 * t, 0.008], { segs: 16, mat: M("paintWhite"), caps: "round", up: [0, 0, s] });
    fork.lathe([[0.020, -0.004], [0.020, 0.004], [0.016, 0.007], [0, 0.007]], { origin: [A[0], A[1], s * (zo + 0.008)], axis: [0, 0, s], segs: 20, mat: M("paintWhite") });
    bolt(fork, [A[0], A[1], s * (zo + 0.015)], [0, 0, s], 0.0095, 0.007, M("steelDark"));
  }
  fork.tube([[A[0], A[1], -(Wn / 2 + 0.03)], [A[0], A[1], Wn / 2 + 0.03]], 0.0085, { segs: 12, mat: M("steel"), caps: "none" });
  // The piston: chromed, from the fork's crown up into the barrel.
  fork.tube([onAxis(yCrown + 0.015), onAxis(yBarrel + 0.05)], 0.0205, { segs: 28, mat: M("chrome"), caps: "none" });
  fork.lathe([[0.0205, 0], [0.027, 0.002], [0.027, 0.008], [0.0205, 0.011]], { origin: onAxis(yCrown + 0.018), axis: ax, segs: 24, mat: M("steelDark") });
  // The barrel (fixed), up through the cowl's floor to its mount on the firewall; its lower gland nut; the steering collar.
  gear.lathe([[0.0215, 0], [0.031, 0.0005], [0.033, 0.004], [0.033, 0.016], [0.030, 0.019], [0.030, 0.42]], { origin: onAxis(yBarrel), axis: ax, segs: 32, mat: M("paintWhite") });
  gear.lathe([[0.030, 0], [0.039, 0.002], [0.039, 0.020], [0.030, 0.022]], { origin: onAxis(yCollar + 0.014), axis: ax, segs: 28, mat: M("steelDark") });
  // Torque links (scissors) behind the strut: the upper from the collar's lugs, the lower from the fork's crown, bolted at the apex.
  {
    const up2 = (() => { const p = onAxis(yCollar + 0.024); return [p[0] - 0.046, p[1]]; })(), lo2 = [pc[0] - 0.040, yCrown + 0.008], apex = [(up2[0] + lo2[0]) / 2 - 0.074, (up2[1] + lo2[1]) / 2];
    const link = (part, a, b, mat) => { let o = linkOutline(a, b, 0.0125, 0.0095, 8); let ar = 0; for (let i = 0; i < o.length; i++) { const p = o[i], q = o[(i + 1) % o.length]; ar += p[0] * q[1] - q[0] * p[1]; } if (ar < 0) o = o.reverse(); for (const zz of [-0.021, 0.014]) part.prism(o, { z0: zz, z1: zz + 0.007, bevel: 0.0015, mat, smoothOutline: true }); };
    link(fork, up2, apex, M("paintWhite")); link(fork, lo2, apex, M("paintWhite"));
    for (const p of [up2, lo2, apex]) {
      fork.tube([[p[0], p[1], -0.025], [p[0], p[1], 0.025]], 0.0045, { segs: 10, mat: M("steelDark"), caps: "flat" });
      bolt(fork, [p[0], p[1], 0.0245], [0, 0, 1], 0.0075, 0.005, M("steelDark")); bolt(fork, [p[0], p[1], -0.0245], [0, 0, -1], 0.0075, 0.005, M("steelDark"));
    }
    // Lugs: on the collar (rides with the fork: the collar under it turns with the piston's links) and on the crown.
    fork.rbox([up2[0] + 0.016, up2[1], 0], [0.020, 0.011, 0.012], 0.003, { mat: M("steelDark") });
    fork.rbox([lo2[0] + 0.014, lo2[1], 0], [0.018, 0.011, 0.012], 0.003, { mat: M("paintWhite") });
  }
  // Shimmy damper: a small hydraulic cylinder across the front of the strut, its rod to an arm on the steering collar.
  {
    const p = onAxis(yCollar + 0.024), c = [p[0] + 0.052, p[1] + 0.004, 0];
    gear.tube([[c[0], c[1], -0.075], [c[0], c[1], 0.030]], 0.0125, { segs: 18, mat: M("aluminium"), caps: "round" });
    gear.tube([[c[0], c[1], 0.030], [c[0], c[1], 0.082]], 0.0045, { segs: 10, mat: M("chrome"), caps: "flat" });
    gear.rbox([c[0] - 0.012, c[1], 0.082], [0.020, 0.006, 0.007], 0.002, { mat: M("steelDark") });
    gear.rbox([c[0] - 0.014, c[1], -0.070], [0.018, 0.008, 0.006], 0.002, { mat: M("steelDark") });
    bolt(gear, [c[0], c[1] + 0.006, 0.082], [0, 1, 0], 0.006, 0.004, M("steelDark"));
    // Steering rods (with their rubber boots) from the collar's arms up and aft into the cowl, to the rudder bars.
    for (const s of [-1, 1]) {
      const a = [p[0] - 0.006, p[1] + 0.004, s * 0.046], b = [p[0] - 0.19, p[1] + 0.20, s * 0.085];
      gear.rbox([p[0] - 0.004, p[1] + 0.002, s * 0.040], [0.010, 0.006, 0.012], 0.002, { mat: M("steelDark") });
      gear.tube([a, b], 0.006, { segs: 10, mat: M("steel"), caps: "flat" });
      const m = mad(a, sub(b, a), 0.42), m2 = mad(a, sub(b, a), 0.72);
      gear.tube(linspace(0, 1, 12).map((t) => mad(m, sub(m2, m), t)), (t, k) => 0.011 + 0.0025 * (k % 2), { segs: 12, mat: M("rubber"), caps: "flat" });
    }
  }
  // The nose wheel's fairing (steers with the fork), bolted through to the fork's arms.
  const fr = fairing(model, fork, A, Rn, Wn, 0.66, { over: 0.085, tm: 0.40, ahead: 0.45, side: 0.046 });
  if (!sm) for (const s of [-1, 1]) for (const q of [[0.0, 0.045], [-0.03, 0.02], [0.03, 0.02]]) disc(fork, [A[0] + q[0], A[1] + q[1], s * (fr.hw - 0.001)], [0, 0, s], 0.005, 0.0022, M("steel"), { segs: 10 });
  fork.rbox([A[0] - Rn - 0.010, A[1] - 0.12 * Rn, 0], [0.002, 0.026, Wn / 2 - 0.010], 0.001, { mat: M("steelDark"), segs: 1 });
  // Where the piston comes out of the fairing's top: a rubber boot ring.
  fork.lathe([[0.0215, 0], [0.036, 0.001], [0.038, 0.006], [0.030, 0.012], [0.0215, 0.013]], { origin: onAxis(fr.top - 0.004), axis: ax, segs: 24, mat: M("rubber") });
  void circle; void roundRect; void frame; void seg;
}
