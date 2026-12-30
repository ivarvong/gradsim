// The empennage: stabiliser and elevator (one part, both halves, beaded skins, horn balances, the right-hand trim
// tab), fin with its long dorsal fillet, rudder (beaded, horn-balanced at the top), the beacon, the tail position
// lamp, the tie-down ring, static wicks.
//
// DIMENSIONS (inches, Cessna's FS / BL / WL; lines.js TAIL where it has them):
//   [POH three-view] tailplane span 11 ft 4 in (BL +-68); height 8 ft 9.5 in (with the nose strut compressed; level, the fin's tip
//     stands higher); overall length 26 ft 11 in.
//   [TCDS 3A12] travels: elevator 28 up / 23 down, rudder 16 deg 10 min each way, trim tab 22 up / 19 down.
//   [NASA] (lines.js TAIL: a laser scan of a 172M and Langley's dimensioned three-view): the planforms, heights, the
//     stabiliser's -3.5 degrees, the rudder down to the belly line, its horn's step at WL 65 to 68.5, the position lamp
//     at the top of the rudder's trailing edge, the dorsal's rise from behind the rear window (scan).
//   [E]: horns outboard of BL 61; NACA 0009 sections; trim tab BL 12..40, 4.6 in chord; beads as the wing's.
import { add, sub, mul, mad, unit, lerp, linspace, merge, clamp, smooth, naca4, arcParam, spline1, IN, DEG } from "../geom/kernel.js";
import { X, Y, Z, TAIL, skinY } from "./lines.js";
import { beadAt, beadGrid, BEAD, wick } from "./wing.js";

export const MATERIALS = [];
const SEC = naca4(0, 0, 0.09, true), ARC = arcParam((w) => SEC.loop(w), -1, 1, 512);
const sOf = (x, upper) => ARC.frac((upper ? 1 : -1) * Math.sqrt(x));
const GAP = 0.22;   // inches between a fixed surface's closing wall and a control's nose

/** A fixed surface and the control behind it, as functions of the span coordinate v (inches). */
function lines(o) {
  const chord = (v) => o.te(v) - o.le(v);
  const half = (v, fs) => SEC.yt(clamp((fs - o.le(v)) / chord(v))) * chord(v) * IN * o.round(v);   // half thickness (m) at a station
  const rNose = (v) => half(v, o.hinge(v)) * 0.97;
  /** The fixed surface: arc fraction s round the whole section, v. */
  const fixed = (s, v) => { const w = ARC.at(s), fs = o.le(v) + w * w * chord(v); return o.map(v, fs, Math.sign(w) * half(v, fs)); };
  /** The control's section: q in [-1, 1] -> [fs, n]: a round nose about the hinge line, flat sides to the trailing edge. */
  const ctrl = (q, v, bead = 0, c = o.hinge(v), r = rNose(v), te = o.te(v)) => {
    const e = 0.0009, L = (te - c) * IN, al = Math.asin(clamp((r - e) / L, -1, 1)), q0 = 0.28, aq = Math.abs(q), sg = q < 0 ? -1 : 1;
    if (aq < q0) { const ph = aq / q0 * (Math.PI / 2 + al); return [c - r * Math.cos(ph) / IN, sg * r * Math.sin(ph)]; }
    const t = (aq - q0) / (1 - q0), fade = smooth(0.06, 0.2, t) * (1 - smooth(0.86, 0.93, t));
    return [c + (r * Math.sin(al) + (L + (e - r) * Math.sin(al)) * t) / IN, sg * (r * Math.cos(al) * (1 - t) + e * Math.cos(al) * t + BEAD.height * bead * fade)];
  };
  return { chord, half, rNose, fixed, ctrl };
}

export function generate(model) {
  const D = Math.sqrt(model.detail), M = (n) => model.mat(n), small = model.detail >= 0.3;
  const tail = model.part("tail"), lens = model.part("lensTail", { transparent: true });
  const asc = (a) => [...a].sort((p, q) => p - q);
  const ws = linspace(-1, 1, 2 * Math.round(30 * D)), ssAll = ws.map((w) => ARC.frac(w));
  const qs = linspace(-1, 1, 2 * Math.round(22 * D));
  const beadV = (v0, v1, k) => (small ? beadGrid(v0 * IN, v1 * IN, k).map((m) => m / IN) : linspace(v0, v1, 16));
  const lamps = {};

  // ================================================================================================= horizontal ====
  const H = { half: TAIL.hSpan / 2, y: Y(TAIL.hWL), stabTo: 60.8, hornFrom: 61.2, in: 4.6 };
  const TI = Math.tan(TAIL.hInc);
  const leH = (b) => TAIL.hRootLeFS + TAIL.hSweep * Math.abs(b) / H.half, teH = (b) => TAIL.hRootLeFS + TAIL.hRootChord + (TAIL.hSweep + TAIL.hTipChord - TAIL.hRootChord) * Math.abs(b) / H.half;
  const yH = (fs) => H.y + (fs - TAIL.hHingeFS) * TI * IN;   // the chord plane: the leading edge down by the incidence
  const hl = lines({
    le: leH, hinge: () => TAIL.hHingeFS, te: teH,
    map: (b, fs, n) => [X(fs), yH(fs) + n, Z(b)], round: (b) => Math.sqrt(Math.max(0.05, 1 - clamp((Math.abs(b) - 65.6) / 2.45) ** 2)),
  });
  const cutH = (b) => TAIL.hHingeFS - hl.rNose(b) / IN - GAP;
  const chS = model.chart("stabiliser", { kind: "tail" });
  {
    // The stabiliser: one surface across the tailcone, trimmed at the closing wall ahead of the elevator's nose.
    const bs = merge([linspace(-H.stabTo, H.stabTo, Math.round(2 * H.stabTo * IN / (0.04 / D)))], 1e-4);
    const r = tail.surface(hl.fixed, ssAll, bs, { mat: M("paint"), chart: chS.id, clip: (s, b) => { const w = ARC.at(s); return (cutH(b) - (leH(b) + w * w * hl.chord(b))) * IN; } });
    for (const lp of r.loops) tail.rim(lp, [[0, 0], [0, -0.001]], { mat: M("paint") });
    tail.surface((k, b) => [X(cutH(b)), yH(cutH(b)) + k * hl.half(b, cutH(b)), Z(b)], linspace(-1, 1, 6), bs.filter((_, i) => i % 3 === 0 || i === bs.length - 1), { mat: M("paintWhite"), flip: true });
    for (const s of [-1, 1]) tail.polygon(linspace(-1, 1, 40).map((w) => hl.fixed(ARC.frac(w * 0.999), s * H.stabTo)).filter((p) => p[0] >= X(cutH(H.stabTo)) - 1e-6), [0, 0, s], M("paint"));
    for (const up of [true, false]) { chS.s(sOf(0.2, up), { kind: "lap", pitch: 0.022, off: 0.008, side: up ? 1 : -1 }); chS.s(sOf(0.52, up), { kind: "rivets", pitch: 0.025 }); }
    for (const b of [8, 17.5, 27, 36.5, 46, 55.5, 60.2]) for (const s of [-1, 1]) chS.t(s * b, { kind: "rivets", pitch: 0.028 });
    chS.bays({ depth: 0.007 });
  }
  // The elevator: both halves on one torque tube. Right-handed about +z: positive = trailing edge down.
  const elev = model.part("elevator", { anim: { hinge: { point: [X(TAIL.hHingeFS), H.y, 0], axis: [0, 0, 1] }, input: "elevator" } });
  const chE = model.chart("elevator", { kind: "control" }); chE.bays({ depth: 0 });
  const TAB = { b0: 12, b1: 40, chord: 4.6 };
  for (const s of [-1, 1]) {
    const bz = (b) => s * b, v0 = H.in, v1 = H.hornFrom;
    const fn = (q, b) => { const [fs, n] = hl.ctrl(q, b, small ? beadAt(Math.abs(b) * IN, v0 * IN, v1 * IN) : 0); return [X(fs), yH(fs) + n, Z(b)]; };
    const clip = (q, b) => {
      const ab = Math.abs(b), fs = hl.ctrl(q, b)[0], te = teH(ab);
      let d = ((ab - 4.4) / 5 - (fs - (te - 8)) / 8) * 0.1;                         // the inboard corner, cut back to clear the rudder
      if (s > 0) { const dz = Math.max(TAB.b0 - ab, ab - TAB.b1), dx = (te - TAB.chord) - fs; d = Math.min(d, (dz < 0 && dx < 0 ? Math.max(dz, dx) : Math.hypot(Math.max(dz, 0), Math.max(dx, 0))) * IN); }
      return d;
    };
    const bg = merge([beadV(v0, v1, Math.max(4, Math.round(8 * D))), s > 0 ? [TAB.b0 + 1e-3, TAB.b1 - 1e-3] : []], 1e-5);
    const qg = merge([qs, [-1, 1].map((k) => k * (0.28 + 0.72 * (1 - TAB.chord / 17)))], 1e-4);
    const r = elev.surface(fn, qg, asc(bg.map(bz)), { mat: M("paint"), chart: chE.id, clip });
    for (const lp of r.loops) elev.rim(lp, [[0, 0], [0, -0.019]], { mat: M("paint") });
    // Closed trailing edge (where it is whole), closed ends.
    for (const [a, b] of s > 0 ? [[9.6, TAB.b0], [TAB.b1, v1]] : [[9.6, v1]]) elev.surface((k, bb) => lerp(fn(1, bb), fn(-1, bb), k), [0, 1], asc([a, b].map(bz)), { mat: M("paint") });
    elev.polygon(linspace(-1, 1, 40).map((q) => fn(q, bz(v0))).filter((p) => p[0] > X(TAIL.hHingeFS + 12.5)), [0, 0, -s], M("paint"));
    // The horn: the whole section outboard of the stabiliser's tip, drawn down to a rounded edge.
    const hb = merge([linspace(v1, 65.6, 4), linspace(65.6, H.half, Math.round(10 * D)).map((b, i, a) => 65.6 + (H.half - 65.6) * Math.sin(Math.PI / 2 * i / (a.length - 1)))], 1e-4);
    elev.surface(hl.fixed, ssAll, asc(hb.map(bz)), { mat: M("fibreglass") });
    elev.polygon(linspace(-1, 1, 48).map((w) => hl.fixed(ARC.frac(w), bz(v1))), [0, 0, -s], M("paint"));
    elev.polygon(linspace(-1, 1, 48).map((w) => hl.fixed(ARC.frac(w), bz(H.half))), [0, 0, s], M("fibreglass"));
    chE.t(bz(v0 + 0.5), { kind: "rivets", pitch: 0.025 }); chE.t(bz(v1 - 0.5), { kind: "rivets", pitch: 0.025 });
    for (const b of [34, 55]) wick(elev, model, [X(hl.ctrl(1, b)[0] - 0.2), yH(hl.ctrl(1, b)[0]), Z(bz(b))], [-1, 0, 0]);
  }
  for (const k of [-1, 1]) chE.s(k * 0.955, { kind: "rivets", pitch: 0.025 });
  // Hinge brackets in the gaps (three a side on the elevator, three on the rudder further down).
  if (small) for (const b of [-56, -33, -12, 12, 33, 56]) tail.rbox([X(TAIL.hHingeFS - hl.rNose(b) / IN * 0.55 - 0.2), H.y, Z(b)], [0.034, 0.011, 0.0018], 0.0008, { mat: M("aluminium") });
  elev.tube([[X(TAIL.hHingeFS), H.y, -Z(H.in + 0.2)], [X(TAIL.hHingeFS), H.y, Z(H.in + 0.2)]], 0.019, { segs: 16, mat: M("steelDark"), caps: "none" });
  {
    // The trim tab (right elevator): a plain wedge on a piano hinge along its upper leading edge; rides on the elevator.
    const teOf = teH, nose = (b) => teOf(b) - TAB.chord;
    const rT = (b) => Math.abs(hl.ctrl(0.28 + 0.72 * (1 - TAB.chord / (teOf(b) - TAIL.hHingeFS)), b)[1]);
    const b0 = TAB.b0 + 0.12, b1 = TAB.b1 - 0.12, hp = (b) => [X(nose(b)), yH(nose(b)) + rT(b), Z(b)];
    const tab = model.part("trimTab", { anim: [{ hinge: { point: hp(b0), axis: unit(sub(hp(b1), hp(b0))) }, input: "controls.trim", gain: 20 * DEG }, { parent: "elevator" }] });
    const fn = (q, b) => { const r = rT(b), [fs, n] = hl.ctrl(q, b, 0, nose(b) + r / IN, r, teOf(b)); return [X(fs), yH(fs) + n, Z(b)]; };
    tab.surface(fn, linspace(-1, 1, 2 * Math.round(10 * D)), linspace(b0, b1, 8), { mat: M("paint") });
    tab.surface((k, b) => lerp(fn(1, b), fn(-1, b), k), [0, 1], [b0, b1], { mat: M("paint") });
    for (const [b, dir] of [[b0, -1], [b1, 1]]) tab.polygon(linspace(-1, 1, 24).map((q) => fn(q, b)), [0, 0, dir], M("paint"));
    // Its actuator rod, from the elevator's underside to a horn on the tab.
    if (small) { const b = 23; tab.tube([[X(nose(b) - 3.2), yH(nose(b) - 3.2) - rT(b) - 0.014, Z(b)], [X(nose(b) + 0.9), yH(nose(b) + 0.9) - rT(b) - 0.010, Z(b)]], 0.0028, { segs: 8, mat: M("steel"), lod: false }); tab.rbox([X(nose(b) + 0.9), yH(nose(b) + 0.9) - rT(b) - 0.006, Z(b)], [0.008, 0.008, 0.0015], 0.0008, { mat: M("aluminium") }); }
  }

  // =================================================================================================== vertical ====
  const V = { bot: 17.5, top: TAIL.finTipWL, cap: 72.3, hornFrom: 66.8, rudBot: 7.8, hornFwd: 5.4 };   // bot: under the crown's skin
  const lin = (a, b) => (wl) => a + (b - a) * (wl - 14) / (V.top - 14);
  const vl = lines({
    le: lin(...TAIL.finLe), hinge: lin(...TAIL.rudderHinge), te: lin(...TAIL.rudderTe),
    map: (wl, fs, n) => [X(fs), Y(wl), n], round: (wl) => Math.sqrt(Math.max(0.03, 1 - clamp((wl - V.cap) / 1.92) ** 2)),
  });
  const hingeV = lin(...TAIL.rudderHinge), leV = lin(...TAIL.finLe), teV = lin(...TAIL.rudderTe);
  const cutLow = (wl) => hingeV(wl) - vl.rNose(wl) / IN - GAP, cutHigh = (wl) => hingeV(wl) - V.hornFwd - GAP;
  const topGrid = (a) => linspace(0, 1, Math.round(10 * D)).map((t) => a + (V.top - a) * Math.sin(Math.PI / 2 * t));
  const chV = model.chart("fin", { kind: "tail" });
  {
    const wls = merge([linspace(V.bot, V.cap, Math.round((V.cap - V.bot) * IN / (0.04 / D))), topGrid(V.cap), [V.hornFrom]], 1e-4);
    const fsOf = (s, wl) => { const w = ARC.at(s); return leV(wl) + w * w * vl.chord(wl); };
    const clip = (s, wl) => { const fs = fsOf(s, wl); return Math.min(cutLow(wl) - fs, Math.max(V.hornFrom + 1e-4 - wl, cutHigh(wl) - fs)) * IN; };
    const r = tail.surface(vl.fixed, ssAll, wls, { mat: (u, v) => (v > 70.9 ? M("fibreglass") : M("paint")), chart: chV.id, flip: true, clip });
    for (const lp of r.loops) tail.rim(lp, [[0, 0], [0, -0.001]], { mat: M("paint") });
    // The closing walls behind the rudder post and ahead of the horn, and the shelf between them.
    tail.surface((k, wl) => [X(cutLow(wl)), Y(wl), k * vl.half(wl, cutLow(wl))], linspace(-1, 1, 6), linspace(V.bot, V.hornFrom, 20), { mat: M("paintWhite") });
    tail.surface((k, wl) => [X(cutHigh(wl)), Y(wl), k * vl.half(wl, cutHigh(wl))], linspace(-1, 1, 6), topGrid(V.hornFrom), { mat: M("paintWhite") });
    const shelf = linspace(cutHigh(V.hornFrom), cutLow(V.hornFrom), 8);
    tail.polygon([...shelf.map((fs) => [X(fs), Y(V.hornFrom), vl.half(V.hornFrom, fs)]), ...shelf.reverse().map((fs) => [X(fs), Y(V.hornFrom), -vl.half(V.hornFrom, fs)])], [0, 1, 0], M("paintWhite"));
    for (const up of [true, false]) { chV.s(sOf(0.2, up), { kind: "lap", pitch: 0.022, off: 0.008, side: up ? 1 : -1 }); chV.s(sOf(0.42, up), { lo: 21, hi: 70.6, kind: "rivets", pitch: 0.025 }); }
    for (const wl of [29, 38, 47, 56, 64.5, 70.9]) chV.t(wl, { kind: wl === 70.9 ? "screws" : "rivets", pitch: wl === 70.9 ? 0.05 : 0.028 });
    chV.bays({ depth: 0.007 });
  }
  {
    // The dorsal fillet: a thin ridge rising from the tailcone's crown to the fin's leading edge.
    // Its crest is the laser scan's, and the photograph of that aircraft shows the same line: it leaves the deck just behind
    // the rear window, is WL 23.8 at FS 137, rises 1.25 in every 8 in to WL 33 at FS 196, then sweeps up into the fin.
    const f0 = 114, f1 = 209, crest = spline1([114, 121, 129, 137, 145, 153, 161, 169, 177, 185, 193, 201, 209], [21.6, 22.3, 22.9, 23.7, 24.9, 26.1, 27.3, 28.6, 29.9, 31.1, 32.6, 34.9, 39.6], "mono"), rise = (fs) => Y(crest(fs)) - skinY(X(fs), 0, true) + 0.004;
    tail.surface((fs, a) => { const x = X(fs), w = (0.011 + 0.018 * smooth(f0, f1, fs)) * smooth(f0 - 1, f0 + 14, fs), z = a * w, base = skinY(x, z, true) - 0.004; return [x, base + rise(fs) * (1 - Math.pow(Math.abs(a), 1.7)), z]; },
      linspace(f0, f1, Math.round(84 * D)), linspace(-1, 1, 2 * Math.round(8 * D)), { mat: M("paint"), flip: true });
  }
  // The rudder. Right-handed about the hinge line (pointing up): positive = trailing edge right.
  const hb = [X(hingeV(V.rudBot)), Y(V.rudBot), 0], ht = [X(hingeV(V.top)), Y(V.top), 0];
  const rud = model.part("rudder", { anim: { hinge: { point: hb, axis: unit(sub(ht, hb)) }, input: "rudder" } });
  const chR = model.chart("rudder", { kind: "control" }); chR.bays({ depth: 0 });
  {
    const v0 = V.rudBot, v1 = V.hornFrom + 0.12;
    // The lower edge carries on the belly's line: up 0.23 in per inch aft of the hinge [NASA three-view].
    const fn = (q, wl) => { const [fs, n] = vl.ctrl(q, wl, small ? beadAt((wl - v0) * IN, 0, (v1 - v0) * IN) : 0); return [X(fs), Y(wl + 0.23 * Math.max(0, fs - hingeV(wl)) * clamp(1 - (wl - v0) / 14)), n]; };
    rud.surface(fn, qs, small ? beadGrid(0, (v1 - v0) * IN, Math.max(4, Math.round(8 * D))).map((m) => v0 + m / IN) : linspace(v0, v1, 16), { mat: M("paint"), chart: chR.id, flip: true });
    rud.surface((k, wl) => lerp(fn(-1, wl), fn(1, wl), k), [0, 1], [v0, v1], { mat: M("paint") });
    rud.polygon(linspace(-1, 1, 40).map((q) => fn(q, v0)), [0, -1, 0], M("paint"));
    rud.polygon(linspace(-1, 1, 40).map((q) => fn(q, v1)), [0, 1, 0], M("paint"));
    // The horn: the section aft of a line ahead of the hinge, to the fin's tip, rounded over the top.
    const fsOf = (s, wl) => { const w = ARC.at(s); return leV(wl) + w * w * vl.chord(wl); }, noseH = (wl) => hingeV(wl) - V.hornFwd;
    const hw = topGrid(v1).map((wl, i, a) => (i < a.length ? wl : wl));
    const r = rud.surface(vl.fixed, ssAll, hw, { mat: M("fibreglass"), flip: true, clip: (s, wl) => (fsOf(s, wl) - noseH(wl)) * IN });
    for (const lp of r.loops) rud.rim(lp, [[0, 0], [0, -0.001]], { mat: M("fibreglass") });
    rud.surface((k, wl) => [X(noseH(wl)), Y(wl), k * vl.half(wl, noseH(wl))], linspace(-1, 1, 6), hw, { mat: M("fibreglass"), flip: true });
    // Closed over the top: the fin's cap and the horn's.
    const capF = linspace(leV(V.top) + 0.02, cutHigh(V.top), 10), capR = linspace(noseH(V.top), teV(V.top) - 0.02, 12);
    tail.polygon([...capF.map((fs) => [X(fs), Y(V.top), vl.half(V.top, fs)]), ...capF.reverse().map((fs) => [X(fs), Y(V.top), -vl.half(V.top, fs)])], [0, 1, 0], M("fibreglass"));
    rud.polygon([...capR.map((fs) => [X(fs), Y(V.top), vl.half(V.top, fs)]), ...capR.reverse().map((fs) => [X(fs), Y(V.top), -vl.half(V.top, fs)])], [0, 1, 0], M("fibreglass"));
    const sh = linspace(noseH(v1), teV(v1) - 0.05, 12);
    rud.polygon([...sh.map((fs) => [X(fs), Y(v1), vl.half(v1, fs)]), ...sh.reverse().map((fs) => [X(fs), Y(v1), -vl.half(v1, fs)])], [0, -1, 0], M("fibreglass"));
    for (const k of [-1, 1]) chR.s(k * 0.955, { kind: "rivets", pitch: 0.025 });
    if (small) for (const wl of [25, 43, 60]) tail.rbox([X(hingeV(wl) - vl.rNose(wl) / IN * 0.55 - 0.2), Y(wl), 0], [0.034, 0.0018, 0.011], 0.0008, { mat: M("aluminium") });
    for (const wl of [36, 56]) wick(rud, model, [X(vl.ctrl(1, wl)[0] - 0.2), Y(wl), 0], [-1, 0, 0]);
  }

  // ---- The beacon on the fin's cap, the tail position lamp on the stinger, the tie-down ring under the tailcone.
  {
    const fs = leV(V.top) + 5.2, o = [X(fs), Y(V.top) - 0.012, 0];
    tail.lathe([[0.030, -0.01], [0.030, 0.006], [0.026, 0.014], [0.021, 0.017], [0, 0.017]], { origin: o, axis: [0, 1, 0], segs: 28, mat: M("fibreglass") });
    tail.lathe([[0.0195, 0.017], [0.0195, 0.021], [0, 0.021]], { origin: o, axis: [0, 1, 0], segs: 24, mat: M("aluminium") });
    lens.lathe([[0.0185, 0.021], [0.0185, 0.045], [0.016, 0.058], [0.010, 0.066], [0, 0.069]], { origin: o, axis: [0, 1, 0], segs: 28, mat: M("lensRed") });
    lamps.beacon = { position: add(o, [0, 0.045, 0]), color: [1, 0.06, 0.02], candela: 400, period: 1.2, duration: 0.12, phase: 0.5 };
    // The tail position lamp: at the top of the rudder's trailing edge [NASA three-view], turning with it.
    const t = [X(teV(72.0)) + 0.002, Y(72.0), 0];
    rud.lathe([[0.012, -0.02], [0.012, 0.004], [0.0105, 0.007], [0, 0.007]], { origin: t, axis: [-1, 0, 0], segs: 18, mat: M("aluminium") });
    model.part("lensRudder", { transparent: true, anim: { parent: "rudder" } }).lathe([[0.0098, 0.007], [0.0098, 0.016], [0.007, 0.024], [0, 0.027]], { origin: t, axis: [-1, 0, 0], segs: 18, mat: M("lens") });
    lamps.navTail = { position: add(t, [-0.02, 0, 0]), color: [1, 1, 1], lensRadius: 0.012, luminance: 300 };
    if (small) {
      const x = X(221), c = [x, skinY(x, 0, false) - 0.022, 0];
      tail.tube([add(c, [0, 0.03, 0]), add(c, [0, 0.016, 0])], 0.004, { segs: 8, mat: M("steel"), lod: false });
      tail.tube(linspace(0, 2 * Math.PI, 20).map((a) => add(c, [0.016 * Math.sin(a), 0.016 * Math.cos(a), 0])), 0.0032, { segs: 8, mat: M("steel"), caps: "none", lod: false });
    }
  }
  model.meta.tailLights = lamps;
  void mul; void mad; void Z;
}

/** Lamps at the modelled lenses (frame B): { position, direction?, color?, candela, ... }. */
export function lights(model) { return model.meta.tailLights ?? {}; }
