// The fuselage: the outer mould line of lines.js lofted as one surface and trimmed along the openings (windscreen,
// door and rear windows, the rear glass, the doors with their gaps, the baggage door), each opening finished with what
// is really there: the skin's turned edge, a seal, the acrylic set in behind it, the door as its own hinged part.
// The cowl's nose bowl and its openings are in cowl.js.
import { add, sub, mul, mad, unit, linspace, cosspace, merge, clamp } from "../geom/kernel.js";
import { X, Y, FS, IN, skin, skinNormal, gAtY, gAtZ, OPENINGS, FRAMES, NOSE_FS, NOSE_FACE_FS, TAIL_FS, NOSE_LIP, SCREEN, WALL, GLASS_IN, GLASS_T } from "./lines.js";
import { cowl, COWL_MATERIALS } from "./cowl.js";

export const MATERIALS = [...COWL_MATERIALS];
const GAP = 0.003;          // door gaps (m)
/** Mirror a side opening's test to the side the point is on. */
const sideSd = (o, p, side) => (o.side && o.side !== side ? 1 : o.sd([p[0], p[1], Math.abs(p[2])]));

export function generate(model) {
  const d = model.detail, M = (n) => model.mat(n);
  const fus = model.part("fuselage");
  const ch = model.chart("fuselage", { kind: "fuselage" });

  // ---- The grid: stations every 15 mm through the cabin (where the trims are), 30 mm on the cowl, 90 mm on the
  // tailcone (its lines are straight: lines.js [NASA]), the frames exactly.
  const fine = 0.015 / Math.sqrt(d), coarse = 0.03 / Math.sqrt(d);
  const xs = merge([
    cosspace(X(NOSE_FS), X(NOSE_FACE_FS), 12).map((x) => x),
    linspace(X(4), X(NOSE_FS), Math.round((X(NOSE_FS) - X(4)) / coarse)),
    linspace(X(113), X(4), Math.round((X(4) - X(113)) / fine)),
    linspace(X(TAIL_FS), X(113), Math.round((X(113) - X(TAIL_FS)) / (3 * coarse))),
    FRAMES.map((f) => X(f)),
  ], 1e-4);
  const NG = Math.round(132 * Math.sqrt(d));
  const gs = linspace(-1, 1, 2 * NG);

  const inCabin = (x) => x < X(5) && x > X(113);
  const sideOf = (g) => (g < 0 ? -1 : 1);
  const onSide = (g) => Math.abs(g) > 0.12 && Math.abs(g) < 0.95;
  const clipSkin = (x, g) => {
    if (!inCabin(x)) return 1;
    const p = skin(x, g), s = sideOf(g);
    let m = Math.min(OPENINGS.windscreen.sd(p), OPENINGS.backWindow.sd(p));
    if (onSide(g)) m = Math.min(m, sideSd(OPENINGS.door, p, s) - GAP / 2, sideSd(OPENINGS.rearWindow, p, s), sideSd(OPENINGS.baggageDoor, p, s) - GAP / 2);
    return m;
  };
  const uv = (x, g) => [x, g];
  const { loops } = fus.surface(skin, xs, gs, { flip: true, mat: M("paint"), chart: ch.id, uv, clip: clipSkin });

  // ---- What each trim loop is, by the opening nearest its first point.
  const which = (loop) => {
    const q = loop.pts[Math.floor(loop.pts.length / 2)], p = q.p, s = p[2] < 0 ? -1 : 1;
    const cand = [["windscreen", OPENINGS.windscreen.sd(p)], ["backWindow", OPENINGS.backWindow.sd(p)], ["door", sideSd(OPENINGS.door, p, s) - GAP / 2], ["rearWindow", sideSd(OPENINGS.rearWindow, p, s)], ["baggageDoor", sideSd(OPENINGS.baggageDoor, p, s) - GAP / 2]];
    cand.sort((a, b) => Math.abs(a[1]) - Math.abs(b[1]));
    return cand[0][0];
  };
  // Profiles ([a, b]: a into the opening, b outward along the normal).
  const bead = [[-0.0045, 0.0004], [-0.003, 0.0016], [0.001, 0.0019], [0.006, 0.0010], [0.0105, -0.0016], [0.0115, -GLASS_IN]];   // a sealant bead lapping the skin's edge, falling to the glass
  // The outside bead alone is an open strip from the left seat. Turn
  // it around the acrylic and return under the moulded window reveal.
  // Both sides share the same edge on the trim loop, including the corners.
  const SEAL = [...bead, [0.0115, -GLASS_IN - GLASS_T], [0.009, -0.007], [-0.003, -0.007]];
  // Both folded edges must finish behind the inner lining and weatherstrip.
  const fold = WALL - 0.005;
  const EDGE = [[0, 0], [0.0005, -0.0002], [0.0007, -0.0009], [0.0007, -fold]];
  const FLOOR = [[0.0007, -fold], [GAP + 0.004, -fold]];
  for (const loop of loops) {
    const k = which(loop);
    if (k === "door" || k === "baggageDoor") { fus.rim(loop, EDGE, { mat: M("paint") }); fus.rim(loop, FLOOR, { mat: M("cavity") }); }
    else fus.rim(loop, SEAL, { mat: M("seal") });
  }

  // ---- Glazing: the acrylic's outer face a little below the skin, its inner face a thickness further in.
  const glass = model.part("glass", { transparent: true }), glassIn = model.part("glassIn", { transparent: true, group: "interior" });
  const off = (dist) => (x, g) => mad(skin(x, g), skinNormal(x, g), -dist);
  const pane = (xa, xb, ga, gb, sd, step = 0.012) => {
    const us = linspace(xa, xb, Math.max(4, Math.round(Math.abs(xb - xa) / (step / Math.sqrt(d))))), vs = linspace(ga, gb, Math.max(4, Math.round(Math.abs(gb - ga) * 1.6 / (step / Math.sqrt(d)))));
    const clip = (x, g) => -sd(skin(x, g)) + 0.004;   // the pane runs 4 mm under the seal
    glass.surface(off(GLASS_IN), us, vs, { flip: true, mat: M("glass"), clip });
    glassIn.surface(off(GLASS_IN + GLASS_T), us, vs, { mat: M("glass"), clip });
  };
  const gSpan = (xa, xb, ya, yb, side) => { const g = []; for (const x of [xa, (xa + xb) / 2, xb]) for (const y of [ya, yb]) g.push(gAtY(x, y, side)); return [Math.min(...g), Math.max(...g)]; };
  {
    const gm = Math.abs(gAtY(X(30), Y(12.5), 1));
    pane(X(35), X(5.5), -gm, gm, OPENINGS.windscreen.sd);
    const gb = Math.abs(gAtZ(X(100), 0.47, true));
    pane(X(113), X(90), -gb, gb, OPENINGS.backWindow.sd);
  }
  for (const s of [-1, 1]) {
    const sd = (o) => (p) => sideSd(o, p, s);
    let [g0, g1] = gSpan(X(70), X(100), Y(12), Y(29.5), s);
    pane(X(100), X(66.5), g0, g1, sd(OPENINGS.rearWindow));

    // ---- The door: its own part (hinged at its forward edge), the same skin inside the outline less the gap, its
    // window cut in it and glazed.
    const name = s < 0 ? "doorL" : "doorR";
    const hingeTop = skin(X(31.6), gAtY(X(31.6), Y(24), s)), hingeBot = skin(X(28.9), gAtY(X(28.9), Y(-12), s));
    const door = model.part(name, { anim: { hinge: { point: hingeBot, axis: unit(sub(hingeTop, hingeBot)) }, input: name, gain: s } });
    const dch = model.chart("door", { kind: "door" });
    [g0, g1] = gSpan(X(27), X(66), Y(-18.5), Y(31), s);
    const us = linspace(X(66), X(26.5), Math.round((X(26.5) - X(66)) / fine)), vs = linspace(g0, g1, Math.round(Math.abs(g1 - g0) * 1.7 / fine));
    const clipDoor = (x, g) => { const p = skin(x, g); return Math.min(-sideSd(OPENINGS.door, p, s) - GAP / 2, sideSd(OPENINGS.doorWindow, p, s)); };
    const r = door.surface(skin, us, vs, { flip: true, mat: M("paint"), chart: dch.id, uv, clip: clipDoor });
    for (const loop of r.loops) {
      const p = loop.pts[0].p, isWindow = Math.abs(sideSd(OPENINGS.doorWindow, p, s)) < Math.abs(sideSd(OPENINGS.door, p, s) + GAP / 2);
      if (isWindow) door.rim(loop, SEAL, { mat: M("seal") }); else door.rim(loop, EDGE, { mat: M("paint") });
    }
    // The door's glass rides with the door.
    const dg = model.part(name + "Glass", { transparent: true, anim: { parent: name } }), dgi = model.part(name + "GlassIn", { transparent: true, group: "interior", anim: { parent: name } });
    const [h0, h1] = gSpan(X(30), X(63.5), Y(12), Y(29.5), s);
    const us2 = linspace(X(63.5), X(30), Math.round((X(30) - X(63.5)) / fine)), vs2 = linspace(h0, h1, Math.max(4, Math.round(Math.abs(h1 - h0) * 1.7 / fine)));
    const clipG = (x, g) => -sideSd(OPENINGS.doorWindow, skin(x, g), s) + 0.004;
    dg.surface(off(GLASS_IN), us2, vs2, { flip: true, mat: M("glass"), clip: clipG });
    dgi.surface(off(GLASS_IN + GLASS_T), us2, vs2, { mat: M("glass"), clip: clipG });

    if (s < 0) {
      // The baggage door (left side only), flush in its opening.
      const bag = model.part("baggageDoor");
      const [b0, b1] = gSpan(X(90), X(108), Y(-11), Y(11), s);
      const ub = linspace(X(108), X(90), Math.round((X(90) - X(108)) / fine)), vb = linspace(b0, b1, Math.max(4, Math.round(Math.abs(b1 - b0) * 1.7 / fine)));
      const rb = bag.surface(skin, ub, vb, { flip: true, mat: M("paint"), chart: dch.id, uv, clip: (x, g) => -sideSd(OPENINGS.baggageDoor, skin(x, g), s) - GAP / 2 });
      for (const loop of rb.loops) bag.rim(loop, EDGE, { mat: M("paint") });
    }
  }

  // ---- The tail end: closed.
  {
    const xe = X(TAIL_FS), c = skin(xe, 0), c2 = skin(xe, 1), mid = mul(add(c, c2), 0.5);
    fus.surface((u, g) => { const p = skin(xe, g); return [mid[0] - 0.004 * (1 - u * u), mid[1] + (p[1] - mid[1]) * u, mid[2] + (p[2] - mid[2]) * u]; }, linspace(0.02, 1, 4), linspace(-1, 1, 24), { mat: M("paint") });
  }

  // ---- The skin's layout: frames (laps with a rivet row), stringer rows, the long laps. [E] placement.
  const gLo = 0.02;
  for (const f of FRAMES) {
    if (f <= 0) continue;
    ch.s(X(f), { kind: f === 108 || f === 65.3 || f === 142 || f === 185.5 ? "lap" : "rivets", pitch: 0.025, off: 0.009, side: 1 });
  }
  // Tailcone stringers and laps (aft of the baggage bulkhead), both sides; the crown's and the keel's centre laps.
  for (const s of [-1, 1]) {
    for (const g of [0.16, 0.34, 0.66, 0.84]) ch.t(s * g, { lo: X(230.2), hi: X(108), kind: "rivets", pitch: 0.03 });
    ch.t(s * 0.5, { lo: X(230.2), hi: X(90), kind: "lap", pitch: 0.025, off: 0.009, side: s });
    // Cabin: the belly's skins and the sill line.
    ch.t(s * 0.80, { lo: X(108), hi: X(0), kind: "lap", pitch: 0.025, off: 0.009, side: s });
    ch.t(s * 0.90, { lo: X(108), hi: X(0), kind: "rivets", pitch: 0.03 });
    // The boot cowl (firewall to the door post): a lap under the windscreen's base, a row mid-height.
    ch.t(s * 0.46, { lo: X(27), hi: X(0), kind: "rivets", pitch: 0.025 });
  }
  ch.t(0, { lo: X(TAIL_FS), hi: X(112), kind: "lap", pitch: 0.025, off: 0.009 });
  ch.bays({ depth: 0.02 });   // r09: 0.012 (0.7 deg) vanished in white paint; photographs show reflections breaking at each frame

  cowl(model, { xs, gs, ch });
  void gLo; void clamp; void NOSE_LIP; void SCREEN; void IN; void FS;
}
