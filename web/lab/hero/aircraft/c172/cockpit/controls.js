// The 172P's flight and engine controls, each moving piece its own part with its motion as data (geom/pose.js):
// both control wheels on their shafts, four rudder pedals with toe-brake pivots on their torque tubes, throttle,
// mixture, carburettor heat, the elevator trim wheel and its pointer in the
// pedestal, the fuel selector on the floor, the parking brake handle, the hand microphone on its hook.
//
// Positions and travels are the ones the sim already uses (web/aircraft/c172-cabin.js YOKE, KNOBS, PEDALS and
// partTransforms: the wheel 3.2 in fore and aft and 80 degrees either way, throttle 2.4 in, mixture 2.2 in, carb heat
// 1.8 in, pedals 2.2 in, trim wheel 2.6 rad, selector 45 degrees a position), restated here in
// frame B. Shapes [E] from photographs of 172N/P cabins. Signs: controls.pitch > 0 wheel back, controls.roll > 0
// wheel turned right, controls.yaw > 0 right pedal forward, throttle / mixture 1 = pushed in, carbHeat 1 = pulled out.
import { add, mul, mad, unit, cross, linspace, curve, roundRect, toFrame, IN, DEG } from "../../geom/kernel.js";
import { PUSH_PULL, TRIM_WHEEL, PARK_BRAKE, cellUV } from "./panel-layout.js";
import { PANEL } from "../../../../../aircraft/c172-geometry.js";
import { YOKE, KNOBS, PEDALS } from "../../../../../aircraft/c172-cabin.js";
import { P, S, FLOOR_WL, PANEL_N, PANEL_U, PANEL_R, panelFrame, onPanel, smoothTube } from "./cabin-kit.js";

export const MATERIALS = [
  { name: "ctlGrip", baseColor: [0.022, 0.022, 0.024], metallic: 0, roughness: 0.46, coat: 0, kind: "plain", grain: "grip" },
  { name: "ctlYoke", baseColor: [0.022, 0.022, 0.024], metallic: 0, roughness: 0.5, coat: 0, kind: "plain", grain: "pebble" },
  { name: "ctlHub", baseColor: [0.030, 0.030, 0.032], metallic: 0, roughness: 0.56, coat: 0, kind: "trim" },   // the wheel's moulded cover: the door panels' pressed grain and knocks, in black
  { name: "ctlKnobBlack", baseColor: [0.02, 0.02, 0.022], metallic: 0, roughness: 0.35, coat: 0, kind: "plain" },
  { name: "ctlKnobRed", baseColor: [0.32, 0.011, 0.007], metallic: 0, roughness: 0.35, coat: 0, kind: "plain" },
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
    // The hub [E, photographs of 1970s and 80s 172 wheels]: a box of black plastic in two halves, wider at its shoulders than its foot, with the
    // moulding's joint round it, a shallow step across its face, a round embossed centre (blank: no maker's marks) and a screw at each lower corner.
    const outline = (k) => { const w = 2.62 + k, h = 1.12 + k, foot = 2.25 + k, c = 0.42, o = []; for (const [x, y, a0] of [[w - c, h - c, 0], [-w + c, h - c, 90], [-foot + c, -h + c, 180], [foot - c, -h + c, 270]]) for (let i = 0; i <= 4; i++) { const a = (a0 + 22.5 * i) * DEG; o.push(inch([x + c * Math.cos(a), y + c * Math.sin(a)])); } return o; };
    const half = (k, z0, z1, mat, bevel, bevelSegs = 3) => yoke.prism(outline(k), { frame: { ...f, o: L([0, 0.15, 0]) }, z0: z0 * IN, z1: z1 * IN, bevel, bevelSegs, mat: M(mat), smoothOutline: true });
    half(-0.02, out - 1.15, out - 0.33, "ctlHub", 0.004); half(-0.08, out - 0.36, out - 0.20, "cavity", 0.0001, 1); half(0, out - 0.30, out + 0.72, "ctlHub", 0.0085, 4);
    const face = out + 0.72;
    yoke.lathe([[0.0205, -0.0004], [0.0198, 0.0010], [0.0186, 0.0012], [0.0180, 0.0002], [0.0120, 0.0004], [0.00001, 0.0012]], { origin: L([0, 0.22, face]), axis: PANEL_N, segs: 32, mat: (r) => M(r.a > 0.0184 && r.a < 0.0200 ? "buttonGrey" : "ctlYoke") });
    // Its badge, a hair above the dish (art.js hub).
    { const at = (x, y) => { const p = [x / IN, 0.22 + y / IN, face], u = cellUV("hub", 0.5 + x / 0.0352, 0.5 - y / 0.0352); const o = L(p); return yoke.v(mad(o, PANEL_N, 0.0014), PANEL_N, M("artPlate"), [u[0], u[1], 1, 1]); };
      const n = 28, mid = at(0, 0), rim = Array.from({ length: n + 1 }, (_, k) => at(0.0172 * Math.cos(2 * Math.PI * k / n), 0.0172 * Math.sin(2 * Math.PI * k / n)));
      for (let k = 0; k < n; k++) yoke.tri(mid, rim[k], rim[k + 1]); }
    yoke.rbox(inch([0, -0.56, face + 0.004]), inch([1.75, 0.016, 0.006]), 0.0001, { frame: f, mat: M("cavity"), segs: 1 });
    for (const k of [-1, 1]) yoke.lathe([[0.0036, 0], [0.0034, 0.0005], [0.0014, 0.0007], [0.0011, 0.0002], [0, 0.0002]], { origin: L([1.72 * k, -0.42, face]), axis: PANEL_N, segs: 12, mat: M(k * side > 0 ? "steelDark" : "ctlKnobBlack") });
    // The ram's horns: each arm leaves the hub level, drops a little, and turns up into the grip. Moulded, not bent from tube: oval with flat sides
    // (a superellipse), thickest where it turns, deeper fore and aft than it is wide, three faint hollows for the fingers, the top cut nearly square.
    const flat = (a) => { const c = Math.cos(a), n = Math.sin(a), e = 2 / 3.4; return [Math.sign(c) * Math.abs(c) ** e, Math.sign(n) * Math.abs(n) ** e]; };
    const step = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
    for (const k of [-1, 1]) {
      const pts = [[2.2, 0.15, out - 0.2], [3.6, -0.02, out - 0.25], [4.85, -0.10, out - 0.2], [5.72, 0.62, out - 0.05], [5.95, 2.2, out + 0.1], [5.72, 4.0, out + 0.22], [5.28, YOKE.rise + 0.12, out + 0.30]].map((a) => L([a[0] * k, a[1], a[2]]));
      const c = curve(pts), n = Math.round(42 * q), ts = [...Array.from({ length: n + 1 }, (_, i) => 0.975 * i / n), 0.987, 0.995, 1];
      const size = (t) => {
        const bend = Math.exp(-(((t - 0.47) / 0.13) ** 2)), grip = step(0.45, 0.68, t), top = step(0.86, 0.97, t), end = t > 0.975 ? 1 - 0.34 * ((t - 0.975) / 0.025) ** 2 : 1, hollow = grip * (1 - top) * 0.011 * Math.cos(2 * Math.PI * (t - 0.60) / 0.105);
        return [(0.40 + 0.17 * bend + 0.05 * grip + 0.05 * top + hollow) * end * IN, (0.44 + 0.14 * bend + 0.19 * grip + 0.05 * top + hollow) * end * IN];
      };
      yoke.tube(ts.map((t) => c(t)), (_, i) => size(ts[i]), { segs: 24, mat: M("ctlGrip"), caps: "flat", up: PANEL_N, section: flat });
      // The talk switch's wire comes down the inside of the outboard horn, slack, under a band of black tape and a nylon tie.
      if (k === side && model.detail >= 0.75) {
        const wire = [0.955, 0.90, 0.84, 0.77, 0.70, 0.62, 0.54, 0.46, 0.38, 0.30, 0.20, 0.06].map((t, i) => { const r = size(t), tied = i === 3 || i === 8, up = step(0.5, 0.38, t); return add(c(t), add(mul(PANEL_R, -k * (1 - up) * (r[0] + (tied ? 0.0012 : 0.0022 + 0.0016 * (i % 2)))), add(mul(PANEL_U, up * (r[0] + (tied ? 0.0012 : 0.0030))), mul(PANEL_N, 0.0045 + 0.003 * Math.sin(i * 2.1))))); }), w = curve(wire);
        yoke.tube(linspace(0, 1, 34).map((t) => w(t)), 0.0016, { segs: 5, mat: M("rubber"), caps: "none", lod: false });
        for (const [t, half, mat, proud] of [[0.77, 0.017, "seal", 0.0012], [0.38, 0.0036, "buttonWorn", 0.0011]]) yoke.tube(linspace(t - half, t + half, 4).map((v) => c(v)), () => size(t).map((v) => v + proud), { segs: 18, mat: M(mat), caps: "flat", up: PANEL_N, section: flat });
      }
    }
    // The talk switch's lead: out of the hub's back, a coil round the column that has lost its spring, and a clip.
    if (model.detail >= 0.75) {
      const turns = 9, m = turns * 11, r0 = YOKE.shaft * IN * 0.92;
      const lead = Array.from({ length: m + 1 }, (_, i) => { const t = i / m, a = 2 * Math.PI * turns * t, r = r0 + 0.0034 + 0.0028 * Math.sin(t * 7 + side) ** 2, z = 5.55 - 2.15 * (t + 0.05 * Math.sin(t * 9)); return L([0, 0, z]).map((v, j) => v + PANEL_R[j] * r * Math.cos(a) + PANEL_U[j] * (r * Math.sin(a) - 0.0022 * Math.sin(Math.PI * t))); });
      yoke.tube([L([-1.3 * side, -0.5, out - 1.1]), L([-1.25 * side, -0.75, out - 1.5]), L([-0.7 * side, -0.62, 5.8]), ...lead, L([0.62, -0.2, 3.1]), L([0.55, -0.35, 2.2]), L([0.4, -0.5, 0.9])], 0.0021, { segs: 6, mat: M("rubber"), caps: "round", lod: false });
    }
    // Push-to-talk on the outboard horn's top.
    const ptt = L([side * 5.42, YOKE.rise + 0.02, out - 0.30]);
    yoke.lathe([[0.005, 0], [0.005, 0.009], [0.0045, 0.012], [0, 0.012]], { origin: ptt, axis: unit(add(mul(PANEL_U, 0.5), mul(PANEL_N, -0.85))), segs: 12, mat: M("ctlKnobRed") });
    // The bushing the shaft slides in (fixed), proud of the panel.
    fixed.lathe([[0.0145, 0], [0.024, 0], [0.024, 0.004], [0.018, 0.012], [0.0145, 0.012]], { origin: f.o, axis: PANEL_N, segs: 24, mat: M("plasticBlack") });
  }

  // ---- Push-pull engine controls ---------------------------------------------------------------------------------------
  const pushPull = (name, knob) => {
    const { travel: travelIn, inverted } = PUSH_PULL[name], at = KNOBS[name], input = "controls." + name;
    const f = panelFrame(at[0], at[1]), part = model.part(name, { ...I, anim: { slide: { axis: PANEL_N }, input, gain: (inverted ? -1 : 1) * travelIn * IN, offset: inverted ? travelIn * IN : 0, clamp: [0, travelIn * IN] } });
    // The rod (it runs on ahead through the panel) and the knob, 0.9 in proud when fully in.
    part.tube([toFrame(f, [0, 0, -0.09]), toFrame(f, [0, 0, 0.9 * IN])], 0.0042, { segs: 12, mat: M("chrome"), caps: "none" });
    knob(part, { ...f, o: toFrame(f, [0, 0, 0.9 * IN]) });
    // The friction / lock nut on the panel (fixed).
    fixed.lathe([[0.0048, 0], [0.011, 0], [0.011, 0.007], [0.008, 0.012], [0.0048, 0.012]], { origin: f.o, axis: PANEL_N, segs: 18, mat: M("steel") });
  };
  pushPull("throttle", (p, f) => {
    p.lathe([[0.0042, 0], [0.009, 0.001], [0.0125, 0.008], [0.0215, 0.016], [0.0235, 0.024], [0.0225, 0.032], [0.016, 0.0375], [0, 0.039]], { origin: f.o, axis: f.z, segs: 32, mat: M("ctlKnobBlack") });
  });
  pushPull("mixture", (p, f) => {
    // Red, with a scalloped rim (the vernier's grip) and the lock button in its face.
    const n = 12, rim = (a) => 0.0185 + 0.0016 * Math.cos(n * a);
    S(p, (a, h) => { const r = (h < 0.2 ? 0.0085 + (rim(a) - 0.0085) * (h / 0.2) : h > 0.85 ? rim(a) * (1 - 0.35 * ((h - 0.85) / 0.15) ** 2) : rim(a)); return add(f.o, add(mul(f.x, r * Math.cos(a)), add(mul(f.y, r * Math.sin(a)), mul(f.z, h * 0.03)))); }, linspace(0, 2 * Math.PI, 72), linspace(0, 1, 14), { mat: M("ctlKnobRed") }, { away: mad(f.o, f.z, 0.015) });
    p.lathe([[0.0132, 0.0297], [0.0116, 0.0304], [0.0054, 0.0304], [0.005, 0.029], [0, 0.029]], { origin: f.o, axis: f.z, segs: 24, mat: M("ctlKnobRed") });
    p.lathe([[0.005, 0.028], [0.005, 0.0325], [0.0045, 0.034], [0.0038, 0.0343], [0, 0.0343]], { origin: f.o, axis: f.z, segs: 12, mat: M("chrome") });
  });
  pushPull("carbHeat", (p, f) => {
    p.rbox([0, 0, 0.011], [0.0155, 0.0155, 0.0095], 0.005, { frame: f, mat: M("ctlKnobBlack"), segs: 4 });
    p.lathe([[0.0042, 0], [0.008, 0.0005], [0.0085, 0.004]], { origin: f.o, axis: f.z, segs: 12, mat: M("ctlKnobBlack") });
  });
  // Parking brake: a T-handle under the panel's foot, left of the pedestal, pulled aft and down its own tube.
  {
    const o = onPanel(PARK_BRAKE.bl, PARK_BRAKE.wl, 0), ax = unit(add(mul(PANEL_N, 0.92), mul(PANEL_U, -0.38)));
    const f = { o, x: PANEL_R, y: cross(ax, PANEL_R), z: ax };
    const pb = model.part("parkBrake", { ...I, anim: { slide: { axis: ax }, input: "controls.parkBrake", gain: 1.6 * IN, clamp: [0, 1.6 * IN] } });
    pb.tube([toFrame(f, [0, 0, -0.07]), toFrame(f, [0, 0, 0.035])], 0.004, { segs: 10, mat: M("chrome"), caps: "none" });
    pb.tube([toFrame(f, [-0.03, 0, 0.04]), toFrame(f, [0.03, 0, 0.04])], 0.0075, { segs: 12, mat: M("ctlKnobBlack"), caps: "round" });
    fixed.lathe([[0.0046, 0], [0.009, 0], [0.009, 0.01], [0.0046, 0.01]], { origin: toFrame(f, [0, 0, -0.012]), axis: ax, segs: 12, mat: M("steelDark") });
  }

  // ---- Pedestal, trim wheel, fuel selector -----------------------------------------------------------------------------
  {
    // The pedestal under the panel's middle: a moulded housing leaning aft, the trim wheel standing out of its left side.
    // The wheel stands in the housing's top, about half of it out of the aft face [E, photograph of an F172].
    const top = onPanel(0, PANEL_WLB + 0.2, 0), hub = P(...TRIM_WHEEL.hub);
    const foot = P(22.6, 0, FLOOR_WL), ax = unit([top[0] - foot[0], top[1] - foot[1], 0]), fz = cross([0, 0, 1], ax);   // fz: the housing's aft face normal
    const f = { o: mad(foot, ax, 0), x: [0, 0, 1], y: ax, z: fz };
    const H = Math.hypot(top[0] - foot[0], top[1] - foot[1]);
    fixed.rbox([0, H / 2, -0.035], [3.5 * IN, H / 2 + 0.01, 0.055], 0.012, { frame: f, mat: M("plasticBlack"), segs: 4 });
    // The wheel: a knurled disc on a lateral axle, a third of it showing through the housing's slot.
    const wheel = model.part("trimWheel", { ...I, anim: { hinge: { point: hub, axis: [0, 0, 1] }, input: "controls.trim", gain: 2.6 } });
    const R = TRIM_WHEEL.radius * IN, teeth = 40;
    S(wheel, (a, w) => { const r = R * (1 - 0.06 * w * w) + 0.0011 * Math.cos(teeth * a); return [hub[0] + r * Math.cos(a), hub[1] + r * Math.sin(a), hub[2] + w * 0.0085]; }, linspace(0, 2 * Math.PI, teeth * 6), linspace(-1, 1, 6), { mat: M("ctlKnobBlack") }, { away: hub });
    for (const s of [-1, 1]) wheel.lathe([[0.004, 0.0085], [R * 0.93, 0.0085]], { origin: hub, axis: [0, 0, s], segs: 48, mat: M("ctlKnobBlack") });
    wheel.tube([add(hub, [0, 0, -0.02]), add(hub, [0, 0, 0.02])], 0.004, { segs: 10, mat: M("steelDark") });
    // Aft edge of the wheel moves down for nose-up trim. The pointer follows the wheel.
    const hh = (hub[0] - foot[0]) * ax[0] + (hub[1] - foot[1]) * ax[1], bx = KNOBS.trim[0] * IN;
    fixed.rbox([bx, hh, 0.0203], [0.0125, R * 0.8, 0.0012], 0.001, { frame: f, mat: M("cavity"), segs: 1 });
    fixed.rbox([bx + 0.034, hh + 0.012, 0.0205], [0.0085, 0.036, 0.0016], 0.0012, { frame: f, mat: M("ctlPlacard") });
    for (let tick = -5; tick <= 5; tick++) {
      const length = tick === 0 ? 0.007 : Math.abs(tick) === 5 ? 0.005 : 0.003;
      fixed.rbox([bx + 0.042 - length / 2, hh + 0.012 + tick * 0.22 * IN, 0.0222], [length / 2, 0.00038, 0.0002], 0.0001, { frame: f, mat: M("ctlKnobWhite"), segs: 1 });
    }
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
const PANEL_WLB = PANEL.bottomWL;
