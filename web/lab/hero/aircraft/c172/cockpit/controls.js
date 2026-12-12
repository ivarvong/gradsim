// The 172P's flight and engine controls, each moving piece its own part with its motion as data (geom/pose.js):
// both control wheels on their shafts, four rudder pedals with toe-brake pivots on their torque tubes, throttle,
// mixture, carburettor heat, the flap lever and its position pointer, the elevator trim wheel and its pointer in the
// pedestal, the fuel selector on the floor, the parking brake handle, the hand microphone on its hook.
//
// Positions and travels are the ones the sim already uses (web/aircraft/c172-cabin.js YOKE, KNOBS, PEDALS and
// partTransforms: the wheel 3.2 in fore and aft and 80 degrees either way, throttle 2.4 in, mixture 2.2 in, carb heat
// 1.8 in, flap lever 1.8 in, pedals 2.2 in, trim wheel 2.6 rad, selector 45 degrees a position), restated here in
// frame B. Shapes [E] from photographs of 172N/P cabins. Signs: controls.pitch > 0 wheel back, controls.roll > 0
// wheel turned right, controls.yaw > 0 right pedal forward, throttle / mixture 1 = pushed in, carbHeat 1 = pulled out.
import { add, mul, mad, unit, cross, linspace, curve, roundRect, toFrame, IN, DEG } from "../../geom/kernel.js";
import { YOKE, KNOBS, PEDALS } from "../../../../../aircraft/c172-cabin.js";
import { P, S, FLOOR_WL, PANEL_N, PANEL_U, PANEL_R, panelFrame, onPanel, smoothTube } from "./cabin-kit.js";

export const MATERIALS = [
  { name: "ctlYoke", baseColor: [0.022, 0.022, 0.024], metallic: 0, roughness: 0.5, coat: 0, kind: "plain", grain: "pebble" },
  { name: "ctlKnobBlack", baseColor: [0.02, 0.02, 0.022], metallic: 0, roughness: 0.35, coat: 0, kind: "plain" },
  { name: "ctlKnobRed", baseColor: [0.50, 0.025, 0.02], metallic: 0, roughness: 0.35, coat: 0, kind: "plain" },
  { name: "ctlKnobWhite", baseColor: [0.66, 0.65, 0.60], metallic: 0, roughness: 0.4, coat: 0, kind: "plain" },
  { name: "ctlPedal", baseColor: [0.60, 0.61, 0.61], metallic: 1, roughness: 0.5, coat: 0, kind: "metal", grain: "cast" },
  { name: "ctlPlacard", baseColor: [0.03, 0.03, 0.032], metallic: 0, roughness: 0.5, coat: 0, kind: "plain" },   // where placard art goes (see the report)
];

export function generate(model) {
  const M = (n) => model.mat(n), I = { group: "interior" }, q = Math.sqrt(model.detail);
  const fixed = model.part("controlsFixed", I);
  const inch = (a) => a.map((v) => v * IN);

  // ---- Control wheels --------------------------------------------------------------------------------------------------
  for (const [name, side] of [["yokeL", -1], ["yokeR", 1]]) {
    const f = panelFrame(side * YOKE.bl, YOKE.wl), L = (a) => toFrame(f, inch(a));
    const yoke = model.part(name, { ...I, anim: [
      { hinge: { point: f.o, axis: mul(PANEL_N, -1) }, input: "controls.roll", gain: YOKE.turn, clamp: [-YOKE.turn, YOKE.turn] },
      { slide: { axis: PANEL_N }, input: "controls.pitch", gain: YOKE.travel * IN, clamp: [-YOKE.travel * IN, YOKE.travel * IN] },
    ] });
    const out = YOKE.out;
    // The shaft: chromed tube from well ahead of the panel to the hub.
    yoke.tube([L([0, 0, -6.5]), L([0, 0, out - 0.6])], YOKE.shaft * IN * 0.92, { segs: 20, mat: M("chrome"), caps: "none" });
    // The hub: a collar on the shaft and the padded centre.
    yoke.lathe([[0.016, 0], [0.021, 0.003], [0.023, 0.03], [0.02, 0.034]], { origin: L([0, 0, out - 2.2]), axis: PANEL_N, segs: 20, mat: M("ctlYoke") });
    yoke.rbox(inch([0, 0.15, out - 0.2]), inch([2.7, 1.15, 0.95]), 0.012, { frame: f, mat: M("ctlYoke"), segs: 4 });
    yoke.rbox(inch([0, 0.15, out + 0.78]), inch([2.2, 0.8, 0.06]), 0.003, { frame: f, mat: M("ctlPlacard") });   // the centre pad's emblem plate (blank)
    // The ram's horns: each arm leaves the hub level, drops a little, and turns up into the grip.
    for (const k of [-1, 1]) {
      const pts = [[2.2, 0.15, out - 0.2], [3.6, -0.05, out - 0.25], [4.9, -0.15, out - 0.2], [5.75, 0.7, out - 0.05], [5.95, 2.3, out + 0.1], [5.75, 4.0, out + 0.15], [5.35, YOKE.rise, out + 0.1]].map((a) => L([a[0] * k, a[1], a[2]]));
      const c = curve(pts), n = Math.round(44 * q);
      yoke.tube(Array.from({ length: n + 1 }, (_, i) => c(i / n)), (t) => { const g = t > 0.5 ? 1 : t / 0.5; return [(0.42 + 0.14 * g) * IN, (0.5 + 0.16 * g) * IN]; }, { segs: 16, mat: M("ctlYoke"), caps: "round", up: PANEL_N });
      // Finger ridges on the grip's inner side are left to the material's grain; the thumb rest is a small swell.
      yoke.ellipsoid(c(0.94), [0.014, 0.014, 0.016], { mat: M("ctlYoke"), segs: 14 });
    }
    // Push-to-talk on the outboard horn's top.
    const ptt = L([side * 5.45, YOKE.rise + 0.35, out - 0.35]);
    yoke.lathe([[0, 0.012], [0.0045, 0.012], [0.005, 0.009], [0.005, 0]], { origin: ptt, axis: unit(add(mul(PANEL_U, 0.5), mul(PANEL_N, -0.85))), segs: 12, mat: M("ctlKnobRed") });
    // The bushing the shaft slides in (fixed), proud of the panel.
    fixed.lathe([[0.0145, 0], [0.024, 0], [0.024, 0.004], [0.018, 0.012], [0.0145, 0.012]], { origin: f.o, axis: PANEL_N, segs: 24, mat: M("plasticBlack") });
  }

  // ---- Push-pull engine controls ---------------------------------------------------------------------------------------
  const pushPull = (name, at, input, travelIn, inverted, knob) => {
    const f = panelFrame(at[0], at[1]), part = model.part(name, { ...I, anim: { slide: { axis: PANEL_N }, input, gain: (inverted ? -1 : 1) * travelIn * IN, offset: inverted ? travelIn * IN : 0, clamp: [0, travelIn * IN] } });
    // The rod (it runs on ahead through the panel) and the knob, 0.9 in proud when fully in.
    part.tube([toFrame(f, [0, 0, -0.09]), toFrame(f, [0, 0, 0.9 * IN])], 0.0042, { segs: 12, mat: M("chrome"), caps: "none" });
    knob(part, { ...f, o: toFrame(f, [0, 0, 0.9 * IN]) });
    // The friction / lock nut on the panel (fixed).
    fixed.lathe([[0.0048, 0], [0.011, 0], [0.011, 0.007], [0.008, 0.012], [0.0048, 0.012]], { origin: f.o, axis: PANEL_N, segs: 18, mat: M("steel") });
  };
  pushPull("throttle", KNOBS.throttle, "controls.throttle", 2.4, true, (p, f) => {
    p.lathe([[0.0042, 0], [0.009, 0.001], [0.0125, 0.008], [0.0215, 0.016], [0.0235, 0.024], [0.0225, 0.032], [0.016, 0.0375], [0, 0.039]], { origin: f.o, axis: f.z, segs: 32, mat: M("ctlKnobBlack") });
  });
  pushPull("mixture", KNOBS.mixture, "controls.mixture", 2.2, true, (p, f) => {
    // Red, with a scalloped rim (the vernier's grip) and the lock button in its face.
    const n = 12, rim = (a) => 0.0185 + 0.0016 * Math.cos(n * a);
    S(p, (a, h) => { const r = (h < 0.2 ? 0.0085 + (rim(a) - 0.0085) * (h / 0.2) : h > 0.85 ? rim(a) * (1 - 0.35 * ((h - 0.85) / 0.15) ** 2) : rim(a)); return add(f.o, add(mul(f.x, r * Math.cos(a)), add(mul(f.y, r * Math.sin(a)), mul(f.z, h * 0.03)))); }, linspace(0, 2 * Math.PI, 72), linspace(0, 1, 14), { mat: M("ctlKnobRed") }, { away: mad(f.o, f.z, 0.015) });
    p.lathe([[0, 0.0285], [0.0123, 0.0285]], { origin: f.o, axis: f.z, segs: 24, mat: M("ctlKnobRed") });
    p.lathe([[0, 0.034], [0.0045, 0.034], [0.005, 0.031], [0.005, 0.028]], { origin: f.o, axis: f.z, segs: 12, mat: M("chrome") });
  });
  pushPull("carbHeat", KNOBS.carbHeat, "controls.carbHeat", 1.8, false, (p, f) => {
    p.rbox([0, 0, 0.011], [0.0155, 0.0155, 0.0095], 0.005, { frame: f, mat: M("ctlKnobBlack"), segs: 4 });
    p.lathe([[0.0042, 0], [0.008, 0.0005], [0.0085, 0.004]], { origin: f.o, axis: f.z, segs: 12, mat: M("ctlKnobBlack") });
  });
  // Parking brake: a T-handle under the panel's left edge, pulled aft and down its own tube.
  {
    const o = onPanel(-17.2, -4.6, 0), ax = unit(add(mul(PANEL_N, 0.92), mul(PANEL_U, -0.38)));
    const f = { o, x: PANEL_R, y: cross(ax, PANEL_R), z: ax };
    const pb = model.part("parkBrake", { ...I, anim: { slide: { axis: ax }, input: "controls.parkBrake", gain: 1.6 * IN, clamp: [0, 1.6 * IN] } });
    pb.tube([toFrame(f, [0, 0, -0.07]), toFrame(f, [0, 0, 0.035])], 0.004, { segs: 10, mat: M("chrome"), caps: "none" });
    pb.tube([toFrame(f, [-0.03, 0, 0.04]), toFrame(f, [0.03, 0, 0.04])], 0.0075, { segs: 12, mat: M("ctlKnobBlack"), caps: "round" });
    fixed.lathe([[0.0046, 0], [0.009, 0], [0.009, 0.01], [0.0046, 0.01]], { origin: toFrame(f, [0, 0, -0.012]), axis: ax, segs: 12, mat: M("steelDark") });
  }

  // ---- Flap lever and its position pointer -----------------------------------------------------------------------------
  {
    const f = panelFrame(KNOBS.flap[0], KNOBS.flap[1]), tr = 1.8 * IN, down = mul(PANEL_U, -1);
    const lever = model.part("flapLever", { ...I, anim: { slide: { axis: down }, input: "controls.flaps", gain: tr, clamp: [0, tr] } });
    // A flat steel arm out of its slot, with the flap-shaped white handle.
    lever.rbox([0, 0, 0.012], [0.0016, 0.004, 0.014], 0.001, { frame: f, mat: M("steel") });
    lever.prism([[-0.019, -0.0056], [-0.012, -0.0099], [0.004, -0.0109], [0.017, -0.0072], [0.02, 0], [0.017, 0.0072], [0.004, 0.0109], [-0.012, 0.0099], [-0.019, 0.0056]], { frame: { o: toFrame(f, [0, 0, 0.034]), x: f.z, y: f.x, z: f.y }, z0: -0.0034, z1: 0.0034, bevel: 0.0016, bevelSegs: 3, mat: M("ctlKnobWhite"), smoothOutline: true });
    // The gate: a slotted plate with the four detent notches (0, 10, 20, 30) on its right edge; the pointer rides the left slot.
    const slot = (x0) => fixed.rbox([x0, -tr / 2, 0.0012], [0.0028, tr / 2 + 0.008, 0.0004], 0.0003, { frame: f, mat: M("cavity"), segs: 1 });
    fixed.prism(roundRect(0.021, tr / 2 + 0.017, 0.004, 4, [-0.004, -tr / 2]), { frame: f, z0: -0.0005, z1: 0.0012, bevel: 0.0005, bevelSegs: 1, mat: M("anodisedBlack") });
    slot(0); slot(-0.014);
    for (let k = 0; k < 4; k++) fixed.rbox([0.0045, -tr * k / 3, 0.0013], [0.003, 0.0034, 0.0004], 0.0003, { frame: f, mat: M("cavity"), segs: 1 });
    const ptr = model.part("flapPointer", { ...I, anim: { slide: { axis: down }, input: "flaps", map: [[0, 0], [30 * DEG, tr]] } });
    ptr.prism([[-0.0045, 0], [0.003, -0.0028], [0.003, 0.0028]], { frame: { ...f, o: toFrame(f, [-0.014, 0, 0.0012]) }, z0: 0, z1: 0.0022, bevel: 0.0005, bevelSegs: 1, mat: M("ctlKnobWhite") });
  }

  // ---- Pedestal, trim wheel, fuel selector -----------------------------------------------------------------------------
  {
    // The pedestal under the panel's middle: a moulded housing leaning aft, the trim wheel standing out of its left side.
    // The wheel's axle: [GEOM] has it at FS 21.2, WL -9.2, where it would be buried in the housing's foot; raised 2.2 in
    // so a third of the wheel stands out of the aft face, as on the aircraft.
    const top = onPanel(0, PANEL_WLB + 0.2, 0), hub = P(21.15, KNOBS.trim[0], KNOBS.trim[1] + 2.2);
    const foot = P(22.6, 0, FLOOR_WL), ax = unit([top[0] - foot[0], top[1] - foot[1], 0]), fz = cross([0, 0, 1], ax);   // fz: the housing's aft face normal
    const f = { o: mad(foot, ax, 0), x: [0, 0, 1], y: ax, z: fz };
    const H = Math.hypot(top[0] - foot[0], top[1] - foot[1]);
    fixed.rbox([0, H / 2, -0.035], [3.5 * IN, H / 2 + 0.01, 0.055], 0.012, { frame: f, mat: M("plasticBlack"), segs: 4 });
    // The wheel: a knurled disc on a lateral axle, a third of it showing through the housing's slot.
    const wheel = model.part("trimWheel", { ...I, anim: { hinge: { point: hub, axis: [0, 0, 1] }, input: "controls.trim", gain: 2.6 } });
    const R = 2.55 * IN, teeth = 40;
    S(wheel, (a, w) => { const r = R * (1 - 0.06 * w * w) + 0.0011 * Math.cos(teeth * a); return [hub[0] + r * Math.cos(a), hub[1] + r * Math.sin(a), hub[2] + w * 0.0085]; }, linspace(0, 2 * Math.PI, teeth * 6), linspace(-1, 1, 6), { mat: M("ctlKnobBlack") }, { away: hub });
    for (const s of [-1, 1]) wheel.lathe([[0.004, 0.0085], [R * 0.93, 0.0085]], { origin: hub, axis: [0, 0, s], segs: 48, mat: M("ctlKnobBlack") });
    wheel.tube([add(hub, [0, 0, -0.02]), add(hub, [0, 0, 0.02])], 0.004, { segs: 10, mat: M("steelDark") });
    // The slot's surround and the trim position indicator beside it: a window with a pointer that slides (nose up = up...
    // [GEOM] partTransforms moves it down with nose-up trim; kept).
    const hh = (hub[0] - foot[0]) * ax[0] + (hub[1] - foot[1]) * ax[1], bx = KNOBS.trim[0] * IN;
    fixed.rbox([bx, hh, 0.0203], [0.0125, R * 0.8, 0.0012], 0.001, { frame: f, mat: M("cavity"), segs: 1 });
    fixed.rbox([bx + 0.034, hh + 0.012, 0.0205], [0.0085, 0.036, 0.0016], 0.0012, { frame: f, mat: M("ctlPlacard") });
    const tp = model.part("trimPointer", { ...I, anim: { slide: { axis: mul(ax, -1) }, input: "controls.trim", gain: 1.1 * IN } });
    tp.rbox([bx + 0.034, hh + 0.012, 0.0226], [0.0075, 0.0016, 0.0008], 0.0006, { frame: f, mat: M("ctlKnobWhite"), segs: 1 });
    // Fuel selector: a round plate on the floor plinth and a pointer handle (OFF, LEFT, BOTH, RIGHT: 45 degrees a step).
    const c = P(KNOBS.fuel[0], KNOBS.fuel[1], FLOOR_WL + 1.1);
    fixed.lathe([[0, 0.0035], [0.058, 0.0035], [0.06, 0.002], [0.06, 0]], { origin: c, axis: [0, 1, 0], segs: 40, mat: M("ctlPlacard") });
    const sel = model.part("fuelSelector", { ...I, anim: { hinge: { point: c, axis: [0, -1, 0] }, input: "controls.fuel", map: [[0, -Math.PI / 2], [1, -Math.PI / 4], [2, 0], [3, Math.PI / 4]] } });
    sel.lathe([[0, 0.022], [0.012, 0.022], [0.015, 0.018], [0.016, 0.0035]], { origin: c, axis: [0, 1, 0], segs: 20, mat: M("ctlKnobRed") });
    sel.prism([[-0.03, -0.013], [0.02, -0.0105], [0.05, 0], [0.02, 0.0105], [-0.03, 0.013], [-0.036, 0]], { frame: { o: add(c, [0, 0.008, 0]), x: [1, 0, 0], y: [0, 0, -1], z: [0, 1, 0] }, z0: 0, z1: 0.017, bevel: 0.004, bevelSegs: 3, mat: M("ctlKnobRed"), smoothOutline: true });
  }

  // ---- Rudder pedals ---------------------------------------------------------------------------------------------------
  {
    // Two torque tubes across the floor ahead of the pedals (fixed); each pedal an arm up from them carrying a ribbed
    // plate that pivots at its foot for the toe brake.
    for (const dx of [-1.3, 1.3]) fixed.tube([P(PEDALS.fs - 1.5 + dx, -15.5, FLOOR_WL + 1.4 + (11 - PEDALS.fs + 1.5 - dx) * 0.5), P(PEDALS.fs - 1.5 + dx, 15.5, FLOOR_WL + 1.4 + (11 - PEDALS.fs + 1.5 - dx) * 0.5)], 0.011, { segs: 14, mat: M("paintGrey"), caps: "flat" });
    PEDALS.bl.forEach((bl, k) => {
      const name = ["pedalLL", "pedalLR", "pedalRL", "pedalRR"][k], sgn = k % 2 ? 1 : -1;
      const ped = model.part(name, { ...I, anim: { slide: { axis: [1, 0, 0] }, input: "controls.yaw", gain: sgn * PEDALS.travel * IN, clamp: [-PEDALS.travel * IN, PEDALS.travel * IN] } });
      const c = P(PEDALS.fs, bl, PEDALS.wl), tilt = 22 * DEG, n = [-Math.cos(tilt), Math.sin(tilt), 0], up = [Math.sin(tilt), Math.cos(tilt), 0];   // the plate faces aft and up
      const f = { o: c, x: [0, 0, 1], y: mul(up, 1), z: cross([0, 0, 1], up) };
      void n;
      // Plate 4 x 4.6 in, rounded, with raised ribs across.
      ped.prism(roundRect(2.0 * IN, 2.3 * IN, 0.014, 5), { frame: f, z0: -0.004, z1: 0.003, bevel: 0.002, mat: M("ctlPedal") });
      for (let i = -3; i <= 3; i++) ped.rbox([0, i * 0.0145, 0.0038], [1.7 * IN, 0.003, 0.0016], 0.0012, { frame: f, mat: M("ctlPedal"), segs: 2 });
      // The arm down to the torque tubes and the brake pivot's boss.
      ped.tube([toFrame(f, [0, -2.3 * IN, -0.004]), toFrame(f, [0, -2.3 * IN - 0.075, -0.03])], 0.0085, { segs: 10, mat: M("paintGrey"), caps: "round" });
      ped.tube([toFrame(f, [-0.045, -2.3 * IN + 0.004, -0.008]), toFrame(f, [0.045, -2.3 * IN + 0.004, -0.008])], 0.0065, { segs: 10, mat: M("steelDark"), caps: "flat" });
      // The brake master cylinder's pushrod behind the plate's top.
      ped.tube([toFrame(f, [0.02, 1.4 * IN, -0.004]), toFrame(f, [0.02, 0.2 * IN, -0.11])], 0.004, { segs: 8, mat: M("steel"), caps: "none" });
    });
  }

  // ---- Microphone on its hook under the panel, right of the pedestal, with its coiled cord ------------------------------
  {
    const o = onPanel(5.2, PANEL_WLB - 0.9, 0.6), f = { o, x: PANEL_R, y: PANEL_U, z: PANEL_N };
    fixed.rbox([0, 0.012, -0.004], [0.008, 0.012, 0.002], 0.001, { frame: f, mat: M("steel") });
    fixed.rbox([0, -0.022, 0.014], [0.0165, 0.034, 0.011], 0.007, { frame: f, mat: M("plasticBlack"), segs: 4 });
    fixed.rbox([0.0172, -0.012, 0.014], [0.0015, 0.011, 0.006], 0.001, { frame: f, mat: M("ctlKnobBlack") });
    for (let i = -2; i <= 2; i++) fixed.rbox([i * 0.0048, -0.006, 0.0253], [0.0012, 0.012, 0.0006], 0.0005, { frame: f, mat: M("cavity"), segs: 1 });
    // The cord: a coil hanging in a shallow loop to its jack on the pedestal's side.
    const a = toFrame(f, [0, -0.057, 0.014]), b = add(a, [-0.03, -0.11, -0.075]), e = add(a, [0.03, -0.03, -0.13]), path = curve([a, mad(a, PANEL_U, -0.05), b, e]);
    const turns = 34, n = Math.round(turns * 10 * Math.min(1, q)), pts = [];
    for (let i = 0; i <= n; i++) { const t = i / n, c = path(t), dd = unit(path.d(Math.min(0.999, Math.max(0.001, t)))), u = unit(cross(dd, [0.3, 0.2, 0.9])), w = cross(dd, u), an = 2 * Math.PI * turns * t; pts.push(add(c, add(mul(u, 0.0052 * Math.cos(an)), mul(w, 0.0052 * Math.sin(an))))); }
    fixed.tube(pts, 0.0016, { segs: 5, mat: M("rubber"), caps: "none", lod: false });
  }
  void smoothTube;
}
const PANEL_WLB = -5.5;   // the panel's lower edge [GEOM PANEL.bottomWL]
