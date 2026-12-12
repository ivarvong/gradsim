// The small things on the fuselage's outside: the two VHF com antennas on the cabin roof, the ELT's whip, the VOR/LOC
// "cat whiskers" on the fin, the transponder and DME blades and the marker beacon's sled under the belly, the OAT
// probe, the static port, the fuel strainer's drain, the breather and belly drains, the door hinges and flush handles,
// the baggage door's hinge and lock.
//
// SOURCES. What a 172P carries and roughly where, from photographs and the POH's descriptions (static port on the left
// forward fuselage; strainer drain under the firewall; hinges on the doors' forward edges, two a door). Every position
// and size here is [E]: typical general-aviation antenna sizes (com whip about 22 in, transponder blade about 3 in,
// VOR element about 20 in a side), placed on lines.js's skin. Original geometry, no maker's shapes.
//
// Parts: "fittings" (fixed), "doorLFittings" and "doorRFittings" (ride on the doors: the door leaf of each hinge, the
// handle, the lock). DOOR_HINGE gives the hinge pins' line on each side.
import { add, sub, mul, mad, unit, cross, curve, linspace, cosspace, frame, roundRect, circle, DEG } from "../geom/kernel.js";
import { X, Y, skin, skinNormal, gAtY, gAtZ } from "./lines.js";
import { bolt, disc, screw, skinFrame, sleeve } from "./gear-util.js";

export const MATERIALS = [
  { name: "antennaWhite", baseColor: [0.80, 0.80, 0.77], metallic: 0, roughness: 0.4, coat: 0.5, kind: "plain" },
  { name: "gasket", baseColor: [0.035, 0.035, 0.035], metallic: 0, roughness: 0.8, coat: 0, kind: "plain", grain: "rubber" },
];

const DOOR_EDGE_FS = 28.6;
/** The hinge pins' line on side s (-1 left, +1 right): the two hinge centres, on the gap at the door's forward edge. */
export function DOOR_HINGE(s) {
  const x = X(DOOR_EDGE_FS), at = (wl) => { const g = gAtY(x, Y(wl), s); return mad(skin(x, g), skinNormal(x, g), 0.0045); };
  const bottom = at(-10), top = at(10);
  return { bottom, top, axis: unit(sub(top, bottom)) };
}

export function generate(model) {
  const M = (n) => model.mat(n), d = Math.sqrt(model.detail), sm = model.detail < 0.3;
  const f = model.part("fittings");
  const onTop = (x, z, lift = 0) => skinFrame(x, gAtZ(x, z, true), lift), onBelly = (x, z, lift = 0) => skinFrame(x, gAtZ(x, z, false), lift);
  const onSide = (x, y, s, lift = 0) => skinFrame(x, gAtY(x, y, s), lift);
  const ellipse = (a, b, n = 28) => Array.from({ length: n }, (_, k) => [a * Math.cos(2 * Math.PI * k / n), b * Math.sin(2 * Math.PI * k / n)]);
  // An outline is counter-clockwise seen from the frame's +z whatever the frame's handedness in the world.
  const pad = (part, fr, outline, h, mat, bevel = 0) => part.prism(outline, { frame: fr, z0: -0.0006, z1: h, bevel, bevelSegs: 2, mat, smoothOutline: true });
  /** A streamlined base moulded to the skin: gasket, a low boss, four screws. */
  const base = (part, fr, a, b, h, mat) => {
    pad(part, fr, ellipse(a + 0.003, b + 0.003), 0.0012, M("gasket"));
    part.ellipsoid([0, 0, 0], [a, b, h], { frame: fr, mat, segs: Math.round(24 * d) });
    if (!sm) for (const [u, v] of [[0.72, 0.42], [0.72, -0.42], [-0.72, 0.42], [-0.72, -0.42]]) { const p = add(fr.o, add(mul(fr.x, u * a), mul(fr.y, v * b))); screw(part, mad(p, fr.z, h * 0.62), fr.z, 0.0028, M("steel"), M("steelDark")); }
  };
  /** A blade: a streamlined fin of height h standing on fr, root chord c0, tip chord c1, swept aft by `sweep` (m at the tip). */
  const blade = (part, fr, h, c0, c1, t0, sweep, mat) => {
    const tip = add(fr.o, add(mul(fr.z, h), mul(fr.x, -sweep)));
    const c = curve([mad(fr.o, fr.z, -0.002), mad(add(fr.o, mul(sub(tip, fr.o), 0.5)), fr.x, sweep * 0.08), tip]);
    const round = (t) => Math.sqrt(Math.max(0.0004, 1 - Math.pow(Math.max(0, (t - 0.86) / 0.14), 2)));
    sleeve(part, c, (t) => (c0 + (c1 - c0) * t) * round(t), (t) => t0 * (c0 + (c1 - c0) * t) * round(t), { us: cosspace(0, 1, Math.round(16 * d), 0.5), ws: cosspace(-1, 1, Math.round(26 * d)), mat, aft: mul(fr.x, -1), pivot: 0.35 });
  };
  const whip = (part, p, dir, L, r0, r1, mat, bend = 0) => {
    const c = curve([p, mad(p, dir, L * 0.5), add(mad(p, dir, L), [-bend, 0, 0])]);
    part.tube(linspace(0, 1, Math.max(4, Math.round(14 * d))).map((t) => c(t)), (t) => r0 + (r1 - r0) * t, { segs: 10, mat, caps: "round" });
  };

  // ---- VHF com antennas: two on the cabin roof, side by side; white rods raked aft on streamlined bases.
  for (const s of [-1, 1]) {
    const fr = onTop(X(63), s * 0.29);
    base(f, fr, 0.050, 0.021, 0.016, M("antennaWhite"));
    const dir = unit(add(mul(fr.z, Math.cos(32 * DEG)), mul(fr.x, -Math.sin(32 * DEG))));
    f.lathe([[0.0105, 0], [0.0085, 0.030], [0.0062, 0.034]], { origin: mad(fr.o, fr.z, 0.008), axis: dir, segs: 16, mat: M("antennaWhite") });
    whip(f, mad(mad(fr.o, fr.z, 0.008), dir, 0.030), dir, 0.53, 0.0062, 0.0036, M("antennaWhite"), 0.03);
  }
  // ---- The ELT's antenna: a steel wire whip on the tailcone's crown, right of the centreline.
  {
    const fr = onTop(X(128), 0.07);
    pad(f, fr, circle(0.019, 20), 0.0012, M("gasket"));
    disc(f, fr.o, fr.z, 0.016, 0.006, M("plasticBlack"), { segs: 20 });
    bolt(f, mad(fr.o, fr.z, 0.006), fr.z, 0.0065, 0.010, M("steel"));
    const dir = unit(add(mul(fr.z, Math.cos(18 * DEG)), mul(fr.x, -Math.sin(18 * DEG))));
    whip(f, mad(fr.o, fr.z, 0.016), dir, 0.42, 0.0019, 0.0012, M("steel"), 0.035);
    f.ellipsoid(add(mad(mad(fr.o, fr.z, 0.016), dir, 0.42), [-0.035, 0, 0]), [0.003, 0.003, 0.003], { mat: M("steel"), segs: 8 });
  }
  // ---- VOR/LOC: the "cat whiskers" near the fin's top: a block through the fin, a rod each side swept aft and out.
  {
    const c = [X(238.5), Y(58.5), 0];
    f.rbox(c, [0.036, 0.011, 0.034], 0.008, { mat: M("antennaWhite"), segs: 4 });
    for (const s of [-1, 1]) {
      const root = add(c, [-0.004, 0, s * 0.031]), dir = unit([-0.62, 0.05, s * 0.78]);
      f.lathe([[0.0085, -0.004], [0.0085, 0.016], [0.0050, 0.030]], { origin: root, axis: dir, segs: 14, mat: M("antennaWhite") });
      whip(f, mad(root, dir, 0.028), dir, 0.47, 0.0040, 0.0034, M("aluminium"));
      f.ellipsoid(mad(root, dir, 0.50), [0.0055, 0.0055, 0.0055], { mat: M("plasticBlack"), segs: 8 });
    }
  }
  // ---- Under the belly: the transponder's blade, the DME's blade, the marker beacon's sled.
  {
    const tx = onBelly(X(38), 0.12);
    base(f, tx, 0.036, 0.016, 0.006, M("antennaWhite"));
    blade(f, tx, 0.082, 0.058, 0.026, 0.16, 0.040, M("antennaWhite"));
    const dme = onBelly(X(84), -0.10);
    base(f, dme, 0.050, 0.018, 0.006, M("antennaWhite"));
    blade(f, dme, 0.105, 0.085, 0.034, 0.13, 0.060, M("antennaWhite"));
    // Marker beacon: a rod along the belly on two standoffs, its forward end turned up into the skin.
    const a = onBelly(X(116), 0), b = onBelly(X(142), 0), drop = 0.052;
    for (const fr of [a, b]) { pad(f, fr, circle(0.014, 16), 0.001, M("gasket")); f.lathe([[0.011, 0], [0.008, 0.012], [0.0055, drop - 0.004]], { origin: fr.o, axis: fr.z, segs: 14, mat: M("antennaWhite") }); }
    const pa = mad(a.o, a.z, drop), pb = mad(b.o, b.z, drop);
    f.tube([add(pa, [0.03, 0, 0]), pa, pb, add(pb, [-0.30, 0.012, 0])], 0.0042, { segs: 10, mat: M("aluminium"), caps: "round" });
  }
  // ---- OAT probe (left forward fuselage) and the static port below it.
  {
    const fr = onSide(X(20), Y(9), -1);
    bolt(f, fr.o, fr.z, 0.010, 0.005, M("steel"));
    f.lathe([[0.0042, 0.004], [0.0042, 0.034], [0.003, 0.0375], [0, 0.038]], { origin: fr.o, axis: fr.z, segs: 12, mat: M("steel") });
    const sp = onSide(X(13), Y(-2), -1);
    f.lathe([[0.019, -0.0004], [0.019, 0.0006], [0.017, 0.0012], [0.0016, 0.0012]], { origin: sp.o, axis: sp.z, segs: 28, mat: M("aluminiumPolished") });
    f.lathe([[0.0016, 0.0012], [0, 0.0011]], { origin: sp.o, axis: sp.z, segs: 10, mat: M("cavity") });
    if (!sm) for (let k = 0; k < 4; k++) { const an = k * Math.PI / 2 + 0.6, p = add(sp.o, add(mul(sp.x, 0.0135 * Math.cos(an)), mul(sp.y, 0.0135 * Math.sin(an)))); disc(f, mad(p, sp.z, 0.0011), sp.z, 0.0021, 0.0004, M("aluminium"), { segs: 8 }); }
  }
  // ---- Drains under the nose and belly: the fuel strainer's drain, the crankcase breather, the battery's vent, sump drains.
  {
    const pipe = (fr, r, L, mat, rake = 0) => {
      const dir = unit(add(fr.z, mul(fr.x, -rake)));
      pad(f, fr, circle(r + 0.006, 16), 0.001, M("gasket"));
      f.lathe([[r, -0.004], [r, L - 0.0004], [r - 0.0004, L], [r * 0.72, L]], { origin: fr.o, axis: dir, segs: 14, mat });
      f.lathe([[r * 0.72, L], [r * 0.72, L - 0.012]], { origin: fr.o, axis: dir, segs: 14, mat: M("cavity") });
      f.lathe([[r * 0.72, L - 0.012], [0, L - 0.012]], { origin: fr.o, axis: dir, segs: 14, mat: M("cavity") });
    };
    pipe(onBelly(X(-4), -0.13), 0.0048, 0.020, M("brass"));                 // fuel strainer drain
    pipe(onBelly(X(-7), 0.05), 0.0095, 0.045, M("aluminium"), 0.35);        // crankcase breather
    pipe(onBelly(X(-2), -0.22), 0.004, 0.022, M("plasticBlack"), 0.2);      // battery box vent
    pipe(onBelly(X(46), 0.0), 0.0045, 0.012, M("brass"));                   // fuel selector drain
    pipe(onBelly(X(49), 0.05), 0.0035, 0.016, M("aluminium"), 0.2);         // fuel reservoir vent
  }

  // ---- Doors: two hinges each on the forward edge (the body's leaf and the pin here; the door's leaf on the door),
  // the flush handle and its lock on the door.
  for (const s of [-1, 1]) {
    const dp = model.part(s < 0 ? "doorLFittings" : "doorRFittings", { anim: { parent: s < 0 ? "doorL" : "doorR" } });
    const H = DOOR_HINGE(s);
    for (const o of [H.bottom, H.top]) {
      const x = X(DOOR_EDGE_FS), g = gAtY(x, o[1], s), n = skinNormal(x, g), fwd = unit(cross(H.axis, n).map((v) => v * (cross(H.axis, n)[0] > 0 ? 1 : -1)));
      const fr = frame(skin(x, g), n, fwd), yax = fr.y, leaf = (part, sign) => {
        const c = add(fr.o, mul(fwd, sign * 0.0165));
        const lf = frame(c, n, fwd);
        part.rbox([0, 0, 0.0012], [0.0135, 0.023, 0.0016], 0.0012, { frame: lf, mat: M("paint"), segs: 2 });
        if (!sm) for (const v of [-0.013, 0.013]) screw(part, add(mad(c, yax, v), mul(n, 0.0027)), n, 0.0032, M("steel"), M("steelDark"));
        // The leaf's knuckles: three on the body's leaf, two on the door's, interleaved along the pin.
        const ks = sign > 0 ? [[-0.023, -0.014], [-0.0045, 0.0045], [0.014, 0.023]] : [[-0.0135, -0.005], [0.005, 0.0135]];
        for (const [a, b] of ks) part.tube([mad(o, H.axis, a), mad(o, H.axis, b)], 0.0046, { segs: 12, mat: M("paint"), caps: "flat" });
      };
      leaf(f, 1); leaf(dp, -1);
      f.tube([mad(o, H.axis, -0.0245), mad(o, H.axis, 0.0245)], 0.0021, { segs: 8, mat: M("steel"), caps: "round" });
    }
    // The handle: a shallow pan below the window's aft corner, the lever lying flush in it; the key lock beside it.
    {
      const fr = onSide(X(58.8), Y(8.0), s);
      pad(dp, fr, roundRect(0.066, 0.023, 0.012, 5), 0.0016, M("aluminium"), 0.0006);
      pad(dp, fr, roundRect(0.060, 0.017, 0.009, 5), 0.0018, M("cavity"));
      dp.rbox([0.006, 0, 0.0036], [0.050, 0.0105, 0.0022], 0.0018, { frame: fr, mat: M("chrome"), segs: 3 });
      disc(dp, add(fr.o, mul(fr.x, -0.050)), fr.z, 0.0075, 0.0046, M("chrome"), { segs: 14 });
      if (s < 0) {
        const lk = onSide(X(58.8), Y(4.6), s);
        disc(dp, lk.o, lk.z, 0.0105, 0.0022, M("chrome"), { segs: 18 });
        dp.rbox([0, 0, 0.0023], [0.0009, 0.0045, 0.0004], 0.0002, { frame: lk, mat: M("cavity"), segs: 1 });
      }
    }
  }

  // ---- Baggage door (left): a piano hinge down its forward edge, the lock and a flush latch at its aft edge.
  {
    const s = -1, x = X(91.5) + 0.004, n = 14;
    const pts = linspace(Y(-8.2), Y(8.2), n + 1).map((y) => { const g = gAtY(x, y, s); return mad(skin(x, g), skinNormal(x, g), 0.0026); });
    for (let k = 0; k < n; k++) {
      const a = pts[k], b = pts[k + 1], gapk = 0.0012 / Math.hypot(...sub(b, a));
      f.tube([add(a, mul(sub(b, a), gapk)), add(b, mul(sub(a, b), gapk))], 0.0030, { segs: 10, mat: M("paint"), caps: "flat" });
    }
    f.tube(pts, 0.0013, { segs: 6, mat: M("steel"), caps: "round" });
    const lk = onSide(X(104.6), Y(0.5), s);
    disc(f, lk.o, lk.z, 0.0105, 0.0022, M("chrome"), { segs: 18 });
    f.rbox([0, 0, 0.0023], [0.0009, 0.0045, 0.0004], 0.0002, { frame: lk, mat: M("cavity"), segs: 1 });
    const lt = onSide(X(104.2), Y(-3.2), s);
    pad(f, lt, roundRect(0.021, 0.014, 0.006, 4), 0.0014, M("aluminium"), 0.0005);
    f.rbox([0, 0, 0.0026], [0.015, 0.0065, 0.0014], 0.0012, { frame: lt, mat: M("chrome"), segs: 2 });
  }
}
