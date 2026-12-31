// The wings: the fixed panels (NACA 2412 from lines.js, trimmed behind the rear spar where the flaps and ailerons
// live, with the coves they sit in), the single-slotted flaps on their tracks, the Frise ailerons, the tip fairings
// with their lamps, the struts with cuffs, and the small things (fuel caps, pitot, vent, stall-warning inlet,
// tie-down rings, static wicks, root fairings).
//
// DIMENSIONS. Planform, section, incidence, dihedral: lines.js WING ([POH], [TCDS], [NACA]). Everything else here is
// [E], estimated from the POH three-view's proportions and photographs of 172N/P airframes (nothing traced):
//   rear spar / cove wall 66.5 % chord inboard, 72 % outboard; flap nose at 70 %, its shroud to 74.5 %; aileron nose
//   at 75 %; rib stations; the beads' pitch (70 mm), width (28 mm) and height (4.5 mm); flap travel on the tracks
//   (0.18 m aft and 0.04 m down at 30 degrees); strut section 117 x 40 mm; fuel filler at BL 47, 33 % chord.
import { add, sub, mul, mad, unit, cross, len, lerp, linspace, merge, clamp, smooth, curve, arcParam, frame, IN, DEG } from "../geom/kernel.js";
import { X, Y, Z, at, WING, N2412, wingAt, wingXY, wingSurf, skinZ, skinY } from "./lines.js";

export const MATERIALS = [
  // The filler cap: cast aluminium, weathered (r03: red plastic, which no 172P carries) [E, photographs].
  { name: "fuelCapRed", baseColor: [0.72, 0.72, 0.70], metallic: 1, roughness: 0.38, coat: 0, kind: "metal", grain: "cast" },
  { name: "wick", baseColor: [0.03, 0.03, 0.03], metallic: 0, roughness: 0.6, coat: 0, kind: "plain" },
];

// ---- Sections (chord units: cx aft of the leading edge, cy up from the chord line) ---------------------------------
const YU = (x) => N2412.yc(x) + N2412.yt(x), YL = (x) => N2412.yc(x) - N2412.yt(x);
const ARC = arcParam((w) => N2412.loop(w), -1, 1, 1024);
/** Arc fraction round the wing section (0 lower trailing edge .. 1 upper trailing edge) of chord fraction x. */
export const sOf = (x, upper) => ARC.frac((upper ? 1 : -1) * Math.sqrt(x));
export const FLAP = { z0: Z(WING.flap.fromBL), z1: Z(99.7), x0: 0.70, xa: 0.77, xb: 0.718, cu: 0.745, cl: 0.694, xs: 0.665, nose: 0.36 };
export const AIL = { z0: Z(100.3), z1: Z(206.5), x0: 0.75, xa: 0.80, xb: 0.79, cu: 0.765, cl: 0.745, xs: 0.72, nose: 0.24 };
// The control surfaces' swaged stiffening beads: a low, wide swell (r17 beside ?pt=1: at 4.5 mm on 28 mm the flank
// tilted 27 deg and every bead drew a shadow line like a louvre slot, in the reference as in the raster).
export const BEAD = { pitch: 0.070, width: 0.036, height: 0.0028 };
/** Rib stations, BL inches [E]. */
const RIBS = [23.6, 31.5, 39.4, 47.2, 56.1, 65.1, 74.6, 85.6, 100, 118, 136, 154, 172, 190, 208];

/** A moving surface's section: the wing's own contour aft of a rounded nose. q in [-1, 1] (lower trailing edge, nose,
 *  upper trailing edge), x = x0 + (1 - x0) q^2. Returns [cx, cy]. */
function ctrlSection(S) {
  const yc0 = YL(S.x0) + (YU(S.x0) - YL(S.x0)) * S.nose;
  return (q) => {
    const x = S.x0 + (1 - S.x0) * q * q, up = q >= 0, xe = up ? S.xa : S.xb, t = clamp((x - S.x0) / (xe - S.x0)), f = Math.sqrt(Math.max(0, 1 - (1 - t) * (1 - t)));
    return [x, yc0 + ((up ? YU(x) : YL(x)) - yc0) * f];
  };
}
/** Raised beads across the span: 0..1 at az, for a surface from z0 to z1 (flat for 25 mm at each end). */
export function beadAt(az, z0, z1) {
  const n = Math.max(1, Math.round((z1 - z0 - 0.05) / BEAD.pitch)), p = (z1 - z0 - 0.05) / n, u = az - z0 - 0.025;
  if (u < 0 || u > n * p) return 0;
  const d = Math.abs((u % p) - p / 2);
  return d < BEAD.width / 2 ? 0.5 * (1 + Math.cos(2 * Math.PI * d / BEAD.width)) : 0;
}
/** Span stations that resolve the beads (k steps across each bead, the flats between left to two quads). */
export function beadGrid(z0, z1, k) {
  const n = Math.max(1, Math.round((z1 - z0 - 0.05) / BEAD.pitch)), p = (z1 - z0 - 0.05) / n, out = [z0, z1];
  for (let i = 0; i < n; i++) { const c = z0 + 0.025 + (i + 0.5) * p; for (let j = 0; j <= k; j++) out.push(c - BEAD.width / 2 + BEAD.width * j / k); out.push(c - p / 2); }
  return merge([out], 1e-5);
}
const asc = (a) => [...a].sort((p, q) => p - q);
/** Outward unit normal of the wing's surface at (z, chord fraction, upper). */
function wingNormal(z, x, upper) {
  const e = 1e-3, y = upper ? YU : YL, a = wingXY(z, x - e, y(x - e)), b = wingXY(z, x + e, y(x + e)), c = wingXY(z + e, x, y(x)), d = wingXY(z - e, x, y(x));
  const n = unit(cross(sub(b, a), sub(c, d)));   // aft x right = up
  return upper ? n : mul(n, -1);
}

/** A static wick: a thin conductive rod trailing from p along dir. */
export function wick(part, model, p, dir, L = 0.11) {
  if (model.detail < 0.3) return;
  const d = unit(dir);
  part.tube([mad(p, d, -0.012), mad(p, d, 0.02)], 0.0028, { segs: 8, mat: model.mat("steelDark"), caps: "flat", lod: false });
  part.tube([mad(p, d, 0.02), mad(p, d, L)], (t) => 0.0016 - 0.0006 * t, { segs: 6, mat: model.mat("wick"), caps: "flat", lod: false });
}

export function generate(model) {
  const D = Math.sqrt(model.detail), M = (n) => model.mat(n), small = model.detail >= 0.3;
  const ch = model.chart("wing", { kind: "wing" });
  const chF = model.chart("flap", { kind: "control" }), chA = model.chart("aileron", { kind: "control" });
  const struts = model.part("struts");
  const zRoot = 0, zTip = Z(WING.tipBL), zCap = Z(WING.capBL);

  // ---- The chart: ribs (constant span), spars and stringers (constant arc fraction). Both wings share it (t = z).
  for (const side of [-1, 1]) {
    const lo = side < 0 ? -zTip : Z(21.5), hi = side < 0 ? -Z(21.5) : zTip;
    for (const up of [true, false]) {
      ch.s(sOf(0.255, up), { lo, hi, kind: "lap", pitch: 0.022, off: 0.008, side: up ? 1 : -1 });   // front spar: the nose skin laps here
      ch.s(sOf(0.45, up), { lo, hi, kind: "rivets", pitch: 0.03 });
      ch.s(sOf(0.648, up), { lo, hi, kind: "double", pitch: 0.022 });                                 // rear spar
    }
    for (const r of RIBS) ch.t(side * Z(r), { kind: r === 100 || r === 65.1 ? "lap" : "rivets", pitch: r === 208 ? 0.02 : 0.03, off: 0.008, side });
    // The integral tank's cover (top, between the spars) and the filler's ring; inspection plates underneath.
    ch.feature({ kind: "rect", at: [sOf(0.40, true), side * Z(45)], half: [0.21, 0.50], r: 0.03, line: "screws", pitch: 0.045 });
    ch.feature({ kind: "disc", at: [sOf(0.33, true), side * Z(47)], half: [0.062, 0.062], line: "screws", pitch: 0.032 });
    for (const [bl, x] of [[52, 0.42], [92, 0.42], [127, 0.40], [163, 0.40], [199, 0.40], [108, 0.60]]) ch.feature({ kind: "disc", at: [sOf(x, false), side * Z(bl)], half: [0.055, 0.055], line: "screws", pitch: 0.043 });
  }
  ch.feature({ kind: "rect", at: [sOf(0.016, false), -Z(88)], half: [0.028, 0.045], r: 0.006, line: "screws", pitch: 0.03 });   // the stall-warning plate
  ch.bays({ depth: 0.012 });
  for (const [c, S] of [[chF, FLAP], [chA, AIL]]) { void S; c.bays({ depth: 0 }); }

  const lamps = {};
  for (const side of [-1, 1]) {
    const L = side < 0 ? "L" : "R", wing = model.part("wing" + L);
    const zz = (az) => side * az;

    // ---- The fixed panel: the whole section lofted, cut away behind the shroud (top) and the cove's lip (bottom).
    const ws = linspace(-1, 1, 2 * Math.round(44 * D)), ss = merge([ws.map((w) => ARC.frac(w)), [sOf(FLAP.cu, true), sOf(FLAP.cl, false), sOf(AIL.cu, true), sOf(AIL.cl, false)]], 1e-5);
    const azs = merge([linspace(zRoot, zTip, Math.round((zTip - zRoot) / (0.045 / D))), linspace(0.32, 0.52, 12), RIBS.map((r) => Z(r)), [FLAP.z0, AIL.z1, Z(100)]], 2e-3);
    const eps = 2e-5;
    const boxes = [{ z0: FLAP.z0 + eps, z1: Z(100.05), cu: FLAP.cu + eps, cl: FLAP.cl + eps }, { z0: Z(99.95), z1: AIL.z1 - eps, cu: AIL.cu + eps, cl: AIL.cl + eps }];
    const clip = (s, z) => {
      const az = Math.abs(z), w = ARC.at(s), x = w * w, c = wingAt(z).chord; let d = 1e9;
      for (const b of boxes) { const dz = Math.max(b.z0 - az, az - b.z1), dx = ((w > 0 ? b.cu : b.cl) - x) * c; d = Math.min(d, dz < 0 && dx < 0 ? Math.max(dz, dx) : Math.hypot(Math.max(dz, 0), Math.max(dx, 0))); }
      // Follow the actual crown, including the narrowing aft section. Leave a small
      // lap inside the outer skin, well short of the liner on both sides.
      if (az < 0.56) {
        const [px, py] = wingSurf(z, w), roof = skinY(px, z);
        if (roof !== null) d = Math.min(d, py - roof + 0.005);
      }
      return d;
    };
    const skinFn = (s, z) => wingSurf(z, ARC.at(s));
    const { loops } = wing.surface(skinFn, ss, asc(azs.map(zz)), { mat: M("paint"), chart: ch.id, clip });
    for (const lp of loops) wing.rim(lp, [[0, 0], [0, -0.0012]], { mat: M("paint") });   // the skins' edges

    // ---- The coves: the shroud's underside, the rear spar's web curving down to the lower skin's lip.
    for (const S of [FLAP, AIL]) {
      const cove = (z) => { const e = 0.0012 / wingAt(z).chord, m = (YU(S.xs) + YL(S.xs)) / 2, h = (YU(S.xs) - YL(S.xs)) / 2;
        return curve([[S.cu, YU(S.cu) - e], [(S.cu + S.xs) / 2 + 0.01, YU((S.cu + S.xs) / 2 + 0.01) - e], [S.xs + 0.012, YU(S.xs + 0.012) - e - 0.002], [S.xs, m + 0.55 * h], [S.xs, m - 0.55 * h], [S.xs + 0.008, YL(S.xs + 0.008) + e + 0.002], [S.cl, YL(S.cl) + e]]); };
      const cache = new Map(), cv = (z) => { let c = cache.get(z); if (!c) cache.set(z, c = cove(z)); return c; };
      const a0 = S === FLAP ? S.z0 : Z(100), a1 = S === FLAP ? Z(100) : S.z1;
      wing.surface((k, z) => { const [cx, cy] = cv(z)(k); return wingXY(z, cx, cy); }, linspace(0, 1, Math.round(22 * D)), asc(linspace(a0, a1, Math.round((a1 - a0) / (0.08 / D))).map(zz)), { mat: M("paintWhite") });
    }
    // The ribs that close the cut-outs' ends.
    for (const [az, S, dir] of [[FLAP.z0, FLAP, 1], [AIL.z1, AIL, -1]]) {
      const xs = linspace(S.xs, 1, 14), pts = [...xs.map((x) => wingXY(zz(az), x, YU(x) - 0.0008)), ...xs.reverse().map((x) => wingXY(zz(az), x, YL(x) + 0.0008))];
      wing.polygon(pts, [0, 0, side * dir], M("paintWhite"));
    }
    // The open slit of the blunt trailing edge where the panel runs whole (inboard of the flap, outboard of the aileron).
    for (const [a0, a1] of [[zRoot, FLAP.z0], [AIL.z1, zTip]]) wing.surface((k, z) => lerp(wingSurf(z, 1), wingSurf(z, -1), k), [0, 1], asc([a0, a1].map(zz)), { mat: M("paint") });

    // ---- Flap and aileron: beaded skins on both faces, closed ends, a closed trailing edge.
    const moving = (name, S, chart, hingeAt, anim) => {
      const part = model.part(name + L, { anim }), sec = ctrlSection(S), arc = arcParam(sec, -1, 1, 512);
      const fn = (s, z) => {
        const q = arc.at(s), [cx, cy] = sec(q), x = cx, az = Math.abs(z), c = wingAt(z).chord;
        const fade = smooth(S.xa + 0.012, S.xa + 0.045, x) * (1 - smooth(0.93, 0.965, x));
        return wingXY(z, cx, cy + (q >= 0 ? 1 : -1) * BEAD.height / c * fade * (fade > 0 && small ? beadAt(az, S.z0, S.z1) : 0));
      };
      const qs = linspace(-1, 1, 2 * Math.round(20 * D)), sg = merge([qs.map((q) => arc.frac(q)), [arc.frac(Math.sqrt((0.972 - S.x0) / (1 - S.x0))), arc.frac(-Math.sqrt((0.972 - S.x0) / (1 - S.x0)))]], 1e-5);
      const zg = model.detail >= 0.3 ? beadGrid(S.z0, S.z1, Math.max(4, Math.round(8 * D))) : linspace(S.z0, S.z1, 24);
      part.surface(fn, sg, asc(zg.map(zz)), { mat: M("paint"), chart: chart.id });
      part.surface((k, z) => lerp(fn(1, z), fn(0, z), k), [0, 1], asc([S.z0, S.z1].map(zz)), { mat: M("paint") });
      for (const [az, dir] of [[S.z0, -1], [S.z1, 1]]) part.polygon(linspace(-1, 1, 48).map((q) => { const [cx, cy] = sec(q); return wingXY(zz(az), cx, cy); }), [0, 0, side * dir], M("paint"));
      // The chart: a rivet row along the trailing-edge strip on each face, and at each end rib.
      if (side > 0) for (const q of [-1, 1]) chart.s(arc.frac(q * Math.sqrt((0.958 - S.x0) / (1 - S.x0))), { kind: "rivets", pitch: 0.025 });
      for (const az of [S.z0 + 0.012, S.z1 - 0.012]) chart.t(zz(az), { kind: "rivets", pitch: 0.025 });
      void hingeAt;
      return { part, sec, fn };
    };
    // Flap: turns about a line low in its nose while the tracks carry it aft and down (single-slotted, Fowler-like).
    const hp = (S, x, f, az) => wingXY(zz(az), x, YL(x) + (YU(x) - YL(x)) * f);
    const fa = hp(FLAP, FLAP.x0 + 0.03, 0.25, FLAP.z0), fb = hp(FLAP, FLAP.x0 + 0.03, 0.25, FLAP.z1), fAxis = unit(mul(sub(fb, fa), side));
    const R30 = 30 * DEG, inc = wingAt(zz(Z(60))).inc, aft = [-Math.cos(inc), -Math.sin(inc), 0];
    const flap = moving("flap", FLAP, chF, null, [
      { hinge: { point: fa, axis: fAxis }, input: "flap" + L },
      { slide: { axis: aft }, input: "flap" + L, map: [[0, 0], [R30 / 3, 0.105], [2 * R30 / 3, 0.152], [R30, 0.18]] },
      { slide: { axis: [0, -1, 0] }, input: "flap" + L, map: [[0, 0], [R30 / 3, 0.012], [R30, 0.04]] },
    ]);
    // The tracks: plates fixed to the wing, inside the flap's slots when it is up, bare above its nose when it is down.
    for (const bl of [37.5, 87]) {
      const z = zz(Z(bl)), xs = linspace(FLAP.xs - 0.01, 0.875, 10), c = wingAt(z).chord, m = 0.014 / c;
      const top = (x) => YU(x) - m, bot = (x) => Math.min(top(x) - 0.004, Math.max(YL(x) + m, top(x) - 0.048 / c));
      const o = wingXY(z, 0, 0), f = { o, x: [-Math.cos(inc), -Math.sin(inc), 0], y: [-Math.sin(inc), Math.cos(inc), 0], z: [0, 0, 1] };
      const outline = [...xs.map((x) => [x * c, bot(x) * c]), ...xs.reverse().map((x) => [x * c, top(x) * c])];
      wing.prism(outline, { frame: f, z0: -0.003, z1: 0.003, bevel: 0.0008, mat: M("steel") });
      if (small) for (const x of [0.76, 0.84]) flap.part.tube([add(wingXY(z, x, (top(x) + bot(x)) / 2), [0, 0, -0.012]), add(wingXY(z, x, (top(x) + bot(x)) / 2), [0, 0, 0.012])], 0.011, { segs: 14, mat: M("steelDark"), lod: false });
    }
    // Aileron: Frise nose, hinged low behind it on three brackets.
    const ha = hp(AIL, 0.772, 0.30, AIL.z0), hb = hp(AIL, 0.772, 0.30, AIL.z1);
    const ail = moving("aileron", AIL, chA, null, { hinge: { point: ha, axis: unit(mul(sub(hb, ha), side)) }, input: "aileron" + L });
    for (const bl of [108, 153, 199]) {
      const z = zz(Z(bl)), c = wingAt(z).chord, i2 = wingAt(z).inc, f = { o: wingXY(z, 0, 0), x: [-Math.cos(i2), -Math.sin(i2), 0], y: [-Math.sin(i2), Math.cos(i2), 0], z: [0, 0, 1] };
      const hy = YL(0.772) + (YU(0.772) - YL(0.772)) * 0.30;
      wing.prism([[AIL.xs * c, (YL(AIL.xs) + 0.004) * c], [0.772 * c + 0.012, hy * c - 0.010], [0.772 * c + 0.012, hy * c + 0.010], [AIL.xs * c, (YU(AIL.xs) - 0.012) * c]], { frame: f, z0: -0.002, z1: 0.002, mat: M("aluminium") });
    }
    for (const bl of [150, 180]) { const z = zz(Z(bl)); wick(ail.part, model, wingXY(z, 0.995, (YU(0.995) + YL(0.995)) / 2), [-1, -0.03, 0]); }

    // ---- The tip fairing: the section drawn down to an edge through a quarter ellipse, drooping as it goes.
    const tipFn = (s, th) => {
      const [cx, cy] = N2412.loop(ARC.at(s)), t = Math.sin(th), k = Math.cos(th);
      const x = 0.60 + (cx - 0.60) * (1 - 0.66 * (1 - k)), y = 0.012 - 0.036 * t * t + (cy - 0.012) * k;
      const w = wingAt(side * zTip), c = Math.cos(w.inc), sn = Math.sin(w.inc), dz = (zCap - zTip) * t;
      return [w.le[0] - (x * c + y * sn) * w.chord, w.le[1] + (y * c - x * sn) * w.chord + Math.tan(WING.dihedral) * dz, side * (zTip + dz)];
    };
    wing.surface(tipFn, ws.filter((_, k) => k % 2 === 0).map((w) => ARC.frac(w)), linspace(0, Math.PI / 2, Math.round(14 * D)), { mat: M("fibreglass"), flip: side < 0 });
    // Position lamp on the tip's forward corner (red left, green right) and the strobe behind it, each on a base.
    const lens = model.part("lens" + L, { transparent: true });
    const navP = tipFn(sOf(0.0, true), 1.02), nd = unit([0.75, 0, side * 0.66]);
    const nf = frame(mad(navP, nd, -0.004), nd, [0, 1, 0]);
    wing.lathe([[0.024, -0.03], [0.024, 0.004], [0.02, 0.008], [0, 0.008]], { origin: nf.o, axis: nf.z, segs: 20, mat: M("aluminium") });
    lens.lathe([[0.0195, 0.008], [0.0195, 0.022], [0.017, 0.034], [0.011, 0.043], [0, 0.047]], { origin: nf.o, axis: nf.z, segs: 20, mat: M(side < 0 ? "lensRed" : "lensGreen") });
    const stP = tipFn(sOf(0.30, true), 1.5), sd = unit([-0.1, 0.25, side]);
    const sf = frame(mad(stP, sd, -0.01), sd, [1, 0, 0]);
    wing.lathe([[0.02, -0.02], [0.02, 0.006], [0.016, 0.009], [0, 0.009]], { origin: sf.o, axis: sf.z, segs: 18, mat: M("aluminium") });
    lens.lathe([[0.0155, 0.009], [0.0155, 0.03], [0.012, 0.04], [0, 0.044]], { origin: sf.o, axis: sf.z, segs: 18, mat: M("lens") });
    lamps[side < 0 ? "navLeft" : "navRight"] = { position: mad(nf.o, nf.z, 0.03), color: side < 0 ? [1, 0.05, 0.02] : [0.05, 1, 0.35], lensRadius: 0.03, luminance: 300 };
    (lamps.strobes ??= []).push({ position: mad(sf.o, sf.z, 0.03), color: [1, 1, 1], candela: 400, period: 1.2, duration: 0.03, phase: 0 });

    // ---- Root fairings: a strip over the joint on top, a fillet bead along the cabin's side underneath.
    const chR = model.chart("wingRootStrip", { kind: "strip" });
    wing.surface((s, z) => mad(wingSurf(z, ARC.at(s)), wingNormal(z, ARC.at(s) ** 2, true), 0.0011), linspace(sOf(0.012, true), sOf(0.985, true), Math.round(50 * D)), asc([Z(19.4), Z(20.2), Z(21.4), Z(22.0)].map(zz)), { mat: M("paint"), chart: chR.id, double: false });
    if (side > 0) { chR.t(Z(21.2), { kind: "screws", pitch: 0.06 }); chR.t(-Z(21.2), { kind: "screws", pitch: 0.06 }); chR.bays({ depth: 0 }); }
    {
      const path = linspace(0.22, 0.97, 24).map((x) => { const p = wingXY(zz(Z(21.6)), x, YL(x)), hz = skinZ(p[0], p[1] - 0.006); return [p[0], p[1] - 0.004, side * (hz + 0.004)]; });
      wing.tube(path, 0.011, { segs: 10, mat: M("plasticWhite"), caps: "round" });
    }

    // ---- Fuel filler: a flush ring with a tabbed cap, on top at BL 47.
    {
      const z = zz(Z(47)), p = wingXY(z, 0.33, YU(0.33)), n = wingNormal(z, 0.33, true), f = frame(p, n, [1, 0, 0]);
      wing.lathe([[0.050, -0.002], [0.050, 0.0016], [0.047, 0.0028], [0.040, 0.0028], [0.0385, 0.0012], [0.0375, 0.0012]], { origin: p, axis: n, segs: 40, mat: M("aluminium") });
      wing.lathe([[0.0375, 0.0006], [0.0375, 0.0042], [0.035, 0.0058], [0, 0.0058]], { origin: p, axis: n, segs: 40, mat: M("fuelCapRed") });
      wing.rbox([0, 0, 0.0085], [0.022, 0.0045, 0.0032], 0.0018, { frame: f, mat: M("fuelCapRed") });
    }
    // ---- Tie-down ring under the strut's attachment.
    const head0 = at(...WING.strut.head.map((v, k) => (k === 1 ? side * v : v)));
    const hx = (wingAt(head0[2]).le[0] - head0[0]) / wingAt(head0[2]).chord, head = wingXY(head0[2], hx, YL(hx));
    if (small) {
      const c = add(head, [-0.10, -0.026, side * 0.03]);
      wing.tube([add(c, [0, 0.03, 0]), add(c, [0, 0.016, 0])], 0.004, { segs: 8, mat: M("steel"), lod: false });
      wing.tube(linspace(0, 2 * Math.PI, 20).map((a) => add(c, [0, 0.016 * Math.cos(a), 0.016 * Math.sin(a)])), 0.0032, { segs: 8, mat: M("steel"), caps: "none", lod: false });
    }

    // ---- The strut: a streamline tube from the fuselage's foot to the wing, cuffed at both ends.
    {
      const foot = at(...WING.strut.foot.map((v, k) => (k === 1 ? side * v : v))), top = mad(head, [0, 1, 0], 0.02), dir = unit(sub(top, foot)), Ls = len(sub(top, foot));
      const sect = (a) => [-Math.sin(a) * (1 + 0.38 * Math.cos(a)) / 1.075, Math.cos(a)];   // counter-clockwise, the blunt edge forward
      const path = linspace(0, 1, 16).map((t) => lerp(mad(foot, dir, -0.05), top, t));
      struts.tube(path, [0.020, 0.0585], { segs: 40, section: sect, up: [1, 0, 0], mat: M("paint"), caps: "none" });
      const cuff = (t0, t1, grow0, grow1, mat) => struts.tube(linspace(t0, t1, 10).map((t) => lerp(foot, top, t)), (t) => { const g = grow0 + (grow1 - grow0) * smooth(0, 1, t); return [0.020 * g + 0.002, 0.0585 * g + 0.003]; }, { segs: 40, section: sect, up: [1, 0, 0], mat, caps: "flat" });
      cuff(-0.03, 0.17 / Ls, 1.45, 1.0, M("fibreglass"));
      cuff(1 - 0.27 / Ls, 1.0, 1.0, 1.5, M("fibreglass"));
      // Each cuff stands 2 mm proud of the tube, the step filled with sealant that has gone dark.
      for (const [t, d] of [[0.17 / Ls, 1], [1 - 0.27 / Ls, -1]]) struts.tube([mad(lerp(foot, top, t), dir, -0.0015 * d), mad(lerp(foot, top, t), dir, 0.0035 * d)], [0.0222, 0.0618], { segs: 40, section: sect, up: [1, 0, 0], mat: M("cavity"), caps: "none" });
      if (small) for (const t of [0.105 / Ls, 1 - 0.12 / Ls, 1 - 0.23 / Ls]) { const p = lerp(foot, top, t); for (const s2 of [-1, 1]) struts.lathe([[0.0045, 0], [0.0045, 0.0018], [0.0025, 0.003], [0, 0.003]], { origin: mad(mad(p, [0, 0, 1], s2 * 0.0265), [1, 0, 0], 0.01), axis: [0, 0, s2], segs: 10, mat: M("steelDark"), lod: false }); }
    }

    if (side < 0) {
      // ---- Left wing only. Pitot: a mast under the leading edge with the tube turned forward.
      const zp = -Z(112), p0 = wingXY(zp, 0.13, YL(0.13));
      const pc = curve([add(p0, [0, 0.01, 0]), add(p0, [0.004, -0.04, 0]), add(p0, [0.02, -0.078, 0]), add(p0, [0.06, -0.09, 0]), add(p0, [0.21, -0.092, 0])]);
      wing.tube(linspace(0, 1, 26).map((t) => pc(t)), (t) => { const k = smooth(0.30, 0.50, t), r = 0.0062 - 0.002 * smooth(0.9, 1, t); return [0.016 + (r - 0.016) * k, 0.0042 + (r - 0.0042) * k]; }, { segs: 16, up: [0, 0, 1], mat: M("aluminium"), caps: "flat", capMat: M("cavity") });
      // Fuel vent: a small tube behind the strut, turned into the airflow.
      const v0 = wingXY(-Z(94), 0.34, YL(0.34)), vc = curve([add(v0, [0, 0.01, 0]), add(v0, [0, -0.03, 0]), add(v0, [0.012, -0.052, 0]), add(v0, [0.04, -0.056, 0])]);
      wing.tube(linspace(0, 1, 14).map((t) => vc(t)), 0.0042, { segs: 10, mat: M("aluminium"), caps: "flat", capMat: M("cavity") });
      // Stall warning: the reed's slot in the leading edge, in its adjustable plate (the plate is the chart's).
      const s0 = sOf(0.016, false), sw = 0.004 / (ARC.length * wingAt(-Z(88)).chord);
      wing.surface((s, z) => mad(wingSurf(z, ARC.at(s)), wingNormal(z, Math.max(0.004, ARC.at(s) ** 2), false), 0.0004), linspace(s0 - sw, s0 + sw, 3), linspace(-Z(88) - 0.016, -Z(88) + 0.016, 3), { mat: M("cavity") });
    }
  }
  model.meta.wingLights = lamps;
  void Y; void X; void zCap;
}

/** Lamps at the modelled lenses (frame B): { position, direction?, color?, candela, ... }. */
export function lights(model) { return model.meta.wingLights ?? {}; }
