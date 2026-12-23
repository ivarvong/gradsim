// The engine cowl: the nose bowl's front face inside the lip (lines.js COWL) with its openings finished as they are
// on the aircraft (rolled lips into ducts, the two PAR-36 lamps behind their lenses in reflector bowls, the hole the
// spinner's backplate turns in), and the cowl's panel layout on the fuselage chart (nose bowl joint, the split line
// with its quarter-turn fasteners, the firewall joint, the oil filler door). [E]: placed from photographs.
import { linspace, cosspace, merge } from "../geom/kernel.js";
import { X, Y, IN, skin, gAtY, gAtZ, NOSE_FACE_FS, COWL, noseLean } from "./lines.js";

export function cowl(model, ctx) {
  const M = (n) => model.mat(n), fus = model.part("fuselage"), d = model.detail;
  const xf = COWL.faceX, c = [xf, COWL.shaftHole.c[1], 0];
  // ---- The face: from the thrust line out to the lip's inner edge, crowned a few millimetres, trimmed at the openings.
  const face = (u, g) => { const p = skin(xf, g), y = c[1] + (p[1] - c[1]) * u; return [xf + COWL.dome(u) - noseLean(xf, y), y, c[2] + (p[2] - c[2]) * u]; };
  const us = merge([linspace(0.30, 1, Math.round(64 * Math.sqrt(d))), cosspace(0.9, 1, 6)]), gs = linspace(-1, 1, Math.round(360 * Math.sqrt(d)));
  const { loops } = fus.surface(face, us, gs, { mat: M("fibreglass"), clip: (u, g) => { const p = face(u, g); return COWL.sd(p[2], p[1]); } });
  const lens = model.part("lensNose", { transparent: true });
  for (const loop of loops) {
    const q = loop.pts[0].p, z = q[2], y = q[1];
    const near = (o) => Math.hypot(z - o.c[0], y - o.c[1]);
    const lamp = COWL.lamps.find((l) => Math.abs(near(l) - l.r) < 0.004);
    if (lamp) {
      // A lamp: the lip, the reflector's bowl behind it, the lens a little inside the lip.
      // r20: lenses sunk 8 mm behind a rolled lip read as a pair of eyes; the cover sits nearly flush, in a thin bezel.
      fus.rim(loop, [[0, 0], [0.0010, -0.0004], [0.0018, -0.0016], [0.0020, -0.004]], { mat: M("fibreglass") });
      const o = [loop.pts.reduce((a, q) => a + q.p[0], 0) / loop.pts.length, lamp.c[1], lamp.c[0]], R = lamp.r - 0.0020;
      const bowl = Array.from({ length: 13 }, (_, k) => { const r = 0.010 + (R - 0.010) * Math.sqrt(k / 12); return [r, -0.052 + 0.042 * (r * r) / (R * R)]; });
      fus.lathe(bowl, { origin: o, axis: [1, 0, 0], segs: 40, flip: true, mat: M("reflector") });
      fus.lathe([[0.0001, -0.052], [0.010, -0.052]], { origin: o, axis: [1, 0, 0], segs: 16, flip: true, mat: M("reflector") });
      fus.ellipsoid([o[0] - 0.036, o[1], o[2]], [0.010, 0.006, 0.006], { mat: M("lampBulb"), segs: 12 });
      // The lens: a shallow dome, both faces (seen from in front only, but the back face keeps it closed for a path tracer).
      const dome = Array.from({ length: 7 }, (_, k) => { const r = R * k / 6; return [Math.max(r, 1e-4), -0.0025 + 0.0035 * (1 - (r * r) / (R * R))]; });
      lens.lathe(dome, { origin: o, axis: [1, 0, 0], segs: 40, flip: true, mat: M("lens") });
      continue;
    }
    const shaft = Math.abs(near(COWL.shaftHole) - COWL.shaftHole.r) < 0.004;
    if (shaft) {
      fus.rim(loop, [[0, 0], [0.0015, -0.0005], [0.0028, -0.0026], [0.0030, -0.006]], { mat: M("fibreglass") });
      fus.rim(loop, [[0.0030, -0.006], [0.0030, -0.04], [0.07, -0.07]], { mat: M("paintBlack") });   // closed behind: no engine glimpsed round the backplate
      continue;
    }
    // A cooling inlet or the filter intake: a rolled lip, then the duct's wall going aft in shadow.
    fus.rim(loop, [[0, 0], [0.0035, -0.0010], [0.0080, -0.0045], [0.0110, -0.0110], [0.0120, -0.020]], { mat: M("fibreglass") });
    // The duct turns up into the plenum over the cylinders: closed dark a hand-span in (the baffle seals), not open to the engine.
    fus.rim(loop, [[0.0120, -0.020], [0.0120, -0.16], [0.10, -0.24]], { mat: M("ductDark") });
  }

  // ---- The cowl's sheet-metal layout on the fuselage chart (s = B x, t = girth fraction).
  const ch = ctx.ch, xNose = X(-30.6), xFw = X(0);
  ch.s(xNose, { kind: "screws", pitch: 0.085, off: 0.011, side: -1 });           // nose bowl to the cowl skins
  ch.s(xFw, { kind: "screws", pitch: 0.095, off: 0.012, side: 1 });              // the cowl's trailing edge over the firewall flange
  for (const s of [-1, 1]) {
    const gSplit = gAtY(X(-15), Y(1.5), s);
    ch.t(gSplit, { lo: xFw, hi: xNose, kind: "screws", pitch: 0.105, off: 0.012, side: -s });   // upper / lower cowl split, quarter-turn fasteners
    ch.t(s * 0.40, { lo: xFw, hi: xNose, kind: "rivets", pitch: 0.03 });                        // a stiffener under the upper cowl
    ch.t(s * 0.78, { lo: xFw, hi: xNose, kind: "rivets", pitch: 0.03 });
  }
  ch.s(X(-15.5), { lo: -1, hi: 1, kind: "rivets", pitch: 0.03 });                 // a former midway
  // The oil filler door on the upper cowl's right side: a hinged flap with a push latch.
  const gDoor = gAtZ(X(-14), 0.20, true);
  ch.feature({ kind: "rect", at: [X(-14), gDoor], half: [0.060, 0.050], r: 0.012, line: "butt" });
  ch.feature({ kind: "disc", at: [X(-14) - 0.045, gDoor], half: [0.007, 0.007], line: "butt" });
  void IN; void NOSE_FACE_FS;
}
export const COWL_MATERIALS = [
  { name: "ductDark", baseColor: [0.035, 0.035, 0.037], metallic: 0, roughness: 0.7, coat: 0, kind: "plain" },
  { name: "lampBulb", baseColor: [0.9, 0.9, 0.85], metallic: 0, roughness: 0.2, coat: 0, kind: "plain" },
];
