// The SR-71's front cockpit, for the pilot's eye: 61-7976's, measured from four photographs of it (web/aircraft/
// sr71-976.js holds every position, docs/sr71-photogrammetry.md how it was measured and how far it is off). Every part is
// `only: "cockpit"`: render.js draws it in the cockpit view alone, on top of whichever tier of the airframe is drawn, so
// it costs an outside view nothing. (From outside, the dark tub of canopy.js stands in for it.)
//
// What the photographs settle: where everything on the panels and consoles is, to a millimetre or two. What they do not,
// all four being taken from ONE point: how far things stand off the panels. Those depths are inferred (scripts/
// photogrammetry/solids.py says by what rule) and wrong ones would show only from another eye point. IN NO PHOTOGRAPH, so
// ILLUSTRATIVE here: the seat, the floor, the rudder pedals, the wall behind the pilot, the canopy's inside.
//
// Instruments: the faces are printed once into the aircraft's art atlas (cockpit-art.js) by web/aircraft/sr71-faces.js;
// the needles, the balls and the compass card are modelled and moved by a matrix (state.dial, dialAngles). In a frame of
// flight nothing is redrawn but the counters, at most ten times a second.
import { add, sub, mul, unit, cross, dot, linspace, merge, lerp, circle, roundRect, earclip, DEG } from "../geom/kernel.js";
import * as D from "../../../../aircraft/sr71-976.js";
import { TDI_WINDOW, SR71_PANEL, GAUGES, PANEL_976 } from "../../../../aircraft/sr71-faces.js";
import { B, COCKPITS } from "./lines.js";
import { skinAt } from "./shape.js";
import { sdWindow, sdWindscreen } from "./canopy.js";
import { ATLAS } from "./livery.js";
import { artLayout, printUV, shiftOf, PRINTS } from "./cockpit-art.js";
export { artLayout, drawArt, liveArt } from "./cockpit-art.js";

/** The photographs' viewpoint in the lines' frame: 14.5 mm left of the aircraft's centre line [measured]; its station and
 *  height put the foot of the windscreen's frame and the canopy's sills, seen from it, on the same corners solved from the
 *  outside photographs [P976 in lines.js: 5 cm either way]. */
export const VIEWPOINT = B(4.88, 1.02, -D.CENTRE / 1000);
/** The pilot's eye [docs/pilot-eye.md, "The SR-71's eye": measured twice in a photograph of a helmeted pilot under the closed canopy, once from
 *  where the helmet stands between the windows, once from what its visor mirrors: 6 cm either way fore and aft, 2.5 cm in height]. The core's
 *  eye (web/camera.js SR71_HERO_EYE) is elsewhere: renderer.js moves the drawn camera only, never the core's. */
export const EYE = B(4.80, 1.185, 0);

export const MATERIALS = [
  { name: "ckPanel", baseColor: [0.026, 0.025, 0.023], metallic: 0, roughness: 0.62, coat: 0, kind: "plain", grain: "wrinkle" },
  { name: "ckLiner", baseColor: [0.013, 0.0125, 0.0115], metallic: 0, roughness: 0.82, coat: 0, kind: "plain", grain: "wrinkle" },
  { name: "ckGlare", baseColor: [0.014, 0.0135, 0.0125], metallic: 0, roughness: 0.88, coat: 0, kind: "plain", grain: "wrinkle" },
  { name: "ckBezel", baseColor: [0.016, 0.0155, 0.0145], metallic: 0, roughness: 0.38, coat: 0, kind: "plain" },
  { name: "ckFace", baseColor: [1, 1, 1], metallic: 0, roughness: 0.55, coat: 0, kind: "art" },
  { name: "ckPlate", inkOnly: true, baseColor: [1, 1, 1], metallic: 0, roughness: 0.6, coat: 0, kind: "art" },
  { name: "ckNeedle", panelLit: true, baseColor: [0.84, 0.83, 0.76], metallic: 0, roughness: 0.55, coat: 0, kind: "plain" },
  { name: "ckYellow", panelLit: true, baseColor: [0.55, 0.36, 0.02], metallic: 0, roughness: 0.5, coat: 0, kind: "plain" },
  { name: "ckBlack", baseColor: [0.014, 0.0135, 0.0125], metallic: 0, roughness: 0.42, coat: 0, kind: "plain" },
  { name: "ckSteel", baseColor: [0.52, 0.52, 0.53], metallic: 1, roughness: 0.34, coat: 0, kind: "metal", grain: "brushed" },
  { name: "ckScrew", baseColor: [0.055, 0.054, 0.050], metallic: 0.3, roughness: 0.42, coat: 0, kind: "plain" },
  { name: "ckBar", panelLit: true, baseColor: [0.60, 0.52, 0.20], metallic: 0, roughness: 0.5, coat: 0, kind: "plain" },
  { name: "ckRed", baseColor: [0.165, 0.032, 0.018], metallic: 0, roughness: 0.5, coat: 0, kind: "plain" },
  { name: "ckLampRed", baseColor: [0.24, 0.012, 0.011], metallic: 0, roughness: 0.35, coat: 0, kind: "plain" },
  { name: "ckWall", baseColor: [0.112, 0.126, 0.150], metallic: 0, roughness: 0.55, coat: 0, kind: "plain", grain: "orangepeel" },
  { name: "ckPrimer", baseColor: [0.20, 0.175, 0.022], metallic: 0, roughness: 0.6, coat: 0, kind: "plain" },
  { name: "ckSealant", baseColor: [0.55, 0.09, 0.012], metallic: 0, roughness: 0.45, coat: 0, kind: "plain" },
  { name: "ckBat", baseColor: [0.36, 0.35, 0.30], metallic: 0, roughness: 0.35, coat: 0, kind: "plain" },
  { name: "ckIvory", baseColor: [0.50, 0.47, 0.35], metallic: 0, roughness: 0.4, coat: 0, kind: "plain" },
  { name: "ckAmber", baseColor: [0.35, 0.10, 0.01], metallic: 0, roughness: 0.2, coat: 0, kind: "plain" },
  { name: "ckGreen", baseColor: [0.008, 0.035, 0.022], metallic: 0, roughness: 0.18, coat: 0, kind: "plain" },
  { name: "ckScreen", baseColor: [0.19, 0.22, 0.20], metallic: 0, roughness: 0.35, coat: 0, kind: "plain" },
  { name: "ckSeat", baseColor: [0.075, 0.080, 0.062], metallic: 0, roughness: 0.9, coat: 0, kind: "plain", grain: "fabric" },
];

// ---- What moves -------------------------------------------------------------------------------------------------------
/** The angle of every needle, card and ball (rad) for the instruments' readings `v` (web/aircraft/sr71.js
 *  cockpitReadings), as state.dial for the parts' `anim`. A second needle on a dial is its id and name: "alt" + ":10k". */
export function dialAngles(v) {
  const out = {};
  for (const id in GAUGES) for (const n of GAUGES[id].needles) out[needleKey(id, n)] = (n.angle(v) || 0) * DEG;
  return Object.assign(out, { pitch: (v.pitch ?? 0) * DEG, bank: (v.bank ?? 0) * DEG, heading: (v.heading ?? 0) * DEG, stbyPitch: Math.max(-50, Math.min(50, v.pitch ?? 0)) * DEG });
}
export const needleKey = (id, n) => (n.name ? id + "_" + n.name : id);

// ---- Frames -----------------------------------------------------------------------------------------------------------
/** A point and a direction of the measurements (millimetres: right, down, ahead of the viewpoint) in frame B. */
export const at = ([r, d, a]) => add(VIEWPOINT, [a / 1000, -d / 1000, r / 1000]);
const dir = ([r, d, a]) => [a, -d, r];
const DEPTH = 6;   // mm: the plates lie this far behind the plane of the instruments' rims, on which everything was measured
/** The frame of a measured plane, z towards the pilot, `behind` it; and the scale that keeps a point on its line of sight. */
const frameOf = (key, behind = 0) => { const [o, x, y, n] = D.PLANES[key], d = Math.hypot(...o); return { o: at(o.map((q, k) => q + n[k] * behind)), x: dir(x), y: mul(dir(y), -1), z: mul(dir(n), -1), k: (d + behind) / d / 1000 }; };
const FLAT = { M: DEPTH, L: DEPTH, R: DEPTH, S: DEPTH, P: 0, RC: 0, LC: 0, B: 0, X: 0, Q: 0 };
export const FRAMES = Object.fromEntries(Object.entries(FLAT).map(([k, d]) => [k, frameOf(k, d)]));
/** The centre panel's rims: the instruments' own plane. x to the right, y up the panel, z towards the pilot. */
export const PANEL = frameOf("M");
const on = (f, x, y, z = 0) => ({ ...f, o: add(f.o, add(add(mul(f.x, x), mul(f.y, y)), mul(f.z, z))) });
const FLOOR = VIEWPOINT[1] - 0.80;

export function generate(model) {
  if (!model.seat) return;   // one tier carries the cockpit and the others ride with it (render.js): asked for, not told from the detail,
                             // which is half on a phone: from 24 to 30 December 2026 a phone's SR-71 had no cockpit at all
  const M = (n) => model.mat(n), cells = artLayout(), ONLY = { group: "interior", only: "cockpit" };
  const P = (name, o = {}) => model.part(name, { ...ONLY, ...o });
  const mm = (q) => q / 1000;

  shell(P, M);

  // ---- The printed plates. One hole, the attitude ball's.
  const plates = P("ckPlates"), edges = P("ckEdges");
  const uvOf = (c, x, y) => [(c.x + (0.5 + x * 0.5) * c.w) / ATLAS.W, (c.y + (0.5 - y * 0.5) * c.h) / ATLAS.H, 1, 1];
  /** A flat printed polygon: pts in mm on the plane (y down), counter-clockwise or not. */
  const sheet = (f, pts, uv, z = 0) => plates.within(f, (p) => {
    const q = pts.map(([x, y]) => [x * f.k, -y * f.k]), ix = q.map(([x, y], k) => p.v([x, y, z], [0, 0, 1], M("ckPlate"), uv(...pts[k])));
    for (const [a, b, c] of earclip(q)) p.tri(ix[a], ix[b], ix[c]);
  });
  const ccw = (pts) => { let a = 0; pts.forEach((p, k) => { const q = pts[(k + 1) % pts.length]; a += p[0] * q[1] - q[0] * p[1]; }); return a < 0 ? [...pts].reverse() : pts; };
  const rimmed = (f, pts, depth = 0.03) => edges.prism(ccw(pts.map(([x, y]) => [x * f.k, -y * f.k])), { frame: f, z0: -depth, z1: -0.0004, mat: M("ckPanel") });
  const adi = PANEL_976.adi, HOLE = 0.75 * adi.d / 2;
  const ring = Array.from({ length: 41 }, (_, k) => [adi.x + HOLE * Math.sin(2 * Math.PI * k / 40), adi.y + HOLE * Math.cos(2 * Math.PI * k / 40)]);   // from its foot, against the outline's turn
  const M0 = D.PLATES.M, low = M0.findIndex(([x, y]) => x < 0 && y > 270);
  const seam = [ring[0][0], M0[low][1] + (M0[low - 1][1] - M0[low][1]) * (ring[0][0] - M0[low][0]) / (M0[low - 1][0] - M0[low][0])];
  sheet(FRAMES.M, [...M0.slice(0, low), seam, ...ring, seam, ...M0.slice(low)], (x, y) => printUV("M", x, y));
  edges.prism(ccw(M0.map(([x, y]) => [x * FRAMES.M.k, -y * FRAMES.M.k])), { frame: FRAMES.M, z0: -0.03, z1: -0.0004, mat: M("ckPanel"), top: false, bottom: false });
  for (const k of ["L", "R", "P"]) { sheet(FRAMES[k], D.PLATES[k], (x, y) => printUV(k, x, y)); rimmed(FRAMES[k], D.PLATES[k]); }
  const box4 = ([x0, y0, x1, y1]) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
  const AFT = { RC: 330, LC: 435 };
  for (const k of ["RC", "LC"]) { const q = box4([D.CONSOLES[k].x[0], k === "RC" ? -427 : -205, D.CONSOLES[k].x[1], AFT[k]]); sheet(FRAMES[k], q, (x, y) => printUV(k, x, y)); rimmed(FRAMES[k], q, 0.02); }
  for (const [k, q] of D.OUTER) { sheet(FRAMES[k], q, (x, y) => printUV(k === "RC" ? "RO" : "LO", x, y)); rimmed(FRAMES[k], q, 0.012); }
  sheet(FRAMES.S, box4(PRINTS.S.box), (x, y) => printUV("S", x, y)); rimmed(FRAMES.S, box4(PRINTS.S.box), 0.045);
  const planar = (f, p3) => { const d = sub(at(p3), f.o); return [dot(d, f.x) / f.k, -dot(d, f.y) / f.k]; };
  const strip = D.SOLIDS.strip.map((q) => planar(FRAMES.B, q)); sheet(FRAMES.B, strip, (x, y) => printUV("B", x, y)); rimmed(FRAMES.B, strip, 0.01);
  // The fuel quantity selector's box, on the front of the right console [level: inferred].
  const sel = [[285, -439], [352, -441], [378, -385], [297, -383]].map(([x, y]) => [x, y]); sheet(FRAMES.Q, sel, (x, y) => printUV("Q", x, y)); rimmed(FRAMES.Q, sel, 0.05);

  // ---- The instruments: rim, glass's depth, face, square flange with its screws.
  const bezels = P("ckBezels"), faces = P("ckFaces"), bits = P("ckBits");
  const FACE_Z = -0.005;   // the faces stand 5 mm behind their rims [measured: the hubs' parallax]
  const disc = (part, f, r, z, cell, share = 1, mat = "ckFace") => part.within(f, () => {
    const c = part.v([0, 0, z], [0, 0, 1], M(mat), uvOf(cell, 0, 0)), n = 48;
    const rr = circle(1, n).map(([x, y]) => part.v([x * r, y * r, z], [0, 0, 1], M(mat), uvOf(cell, x * share, y * share)));
    for (let k = 0; k < n; k++) part.tri(c, rr[k], rr[(k + 1) % n]);
  });
  /** A flat ring from a circle of radius r out to a square flange (half sizes hx, hy, its corners cut or rounded). */
  const collar = (f, [cx, cy], hx, hy, r, z, cut, thick) => {
    const outline = cut ? [[hx - cut, -hy], [hx, -hy + cut], [hx, hy - cut], [hx - cut, hy], [-hx + cut, hy], [-hx, hy - cut], [-hx, -hy + cut], [-hx + cut, -hy]] : roundRect(hx, hy, 0.003, 3);
    const outer = outline.map(([x, y]) => [x + cx, y + cy]);
    bezels.prism(ccw(outer), { frame: f, z0: z - thick, z1: z, bevel: 0.0008, mat: M("ckBezel"), top: false, bottom: false });
    const angles = merge([linspace(-Math.PI, Math.PI, 48), outer.map(([x, y]) => Math.atan2(y, x))], 1e-6);
    const reach = (a) => { let best = 1; const c = Math.cos(a), s = Math.sin(a); outer.forEach((p, k) => { const q = outer[(k + 1) % outer.length], ex = q[0] - p[0], ey = q[1] - p[1], det = c * ey - s * ex; if (Math.abs(det) < 1e-12) return; const t = (p[0] * ey - p[1] * ex) / det, u = (p[0] * s - p[1] * c) / det; if (t > 0 && u > -1e-6 && u < 1 + 1e-6) best = Math.min(best, t); }); return best; };
    bezels.within(f, (p) => { const ix = angles.map((a) => { const t = reach(a), c = Math.cos(a), s = Math.sin(a); return [p.v([r * c, r * s, z], [0, 0, 1], M("ckBezel")), p.v([t * c, t * s, z], [0, 0, 1], M("ckBezel"))]; }); for (let k = 0; k + 1 < ix.length; k++) p.quad(ix[k][0], ix[k][1], ix[k + 1][1], ix[k + 1][0]); });
  };
  /** A black Phillips head [the photographs']. */
  const screw = (f, x, y, r = 0.0032, mat = "ckScrew") => { const q = on(f, x, y); bits.lathe([[r, 0], [r * 0.9, 0.0010], [0, 0.0013]], { origin: q.o, axis: q.z, segs: 10, mat: M(mat) }); for (const [u, v] of [[0.55, 0.10], [0.10, 0.55]]) bits.prism([[-u, -v], [u, -v], [u, v], [-u, v]].map(([a, b]) => [a * r, b * r]), { frame: { ...q, x: unit(add(q.x, mul(q.y, 0.4))), y: unit(sub(q.y, mul(q.x, 0.4))) }, z0: 0.00105, z1: 0.00145, mat: M("ckBlack"), bottom: false }); }   // 0.6 mm wide: nobody sees its corners' rounding;
  const moving = (name, f, key) => P(name, { anim: { hinge: { point: f.o, axis: mul(f.z, -1) }, input: "dial." + key } });
  const pointer = (id, n, f, r, z) => moving("ckN_" + needleKey(id, n), f, needleKey(id, n)).within(f, (p) => {
    const L = r * n.len, t = r * n.tail, hw = r * n.width / 2, mat = M(n.colour === "#77777a" ? "ckSteel" : "ckNeedle");
    p.prism([[-hw, -t], [hw, -t], [hw, L * 0.78], [0, L], [-hw, L * 0.78]], { z0: z, z1: z + 0.0005, bevel: 0.0001, mat });
    if (n.kind === "stripe") for (let y = 0.12; y < n.len * 0.75; y += 0.16) p.prism([[-hw, y * r], [hw, (y + 0.05) * r], [hw, (y + 0.12) * r], [-hw, (y + 0.07) * r]], { z0: z + 0.0005, z1: z + 0.0007, mat: M("ckBlack") });
  });
  /** A rolling ball behind a round window: turned by pitch about the panel's lateral axis, then by bank about the line of
   *  sight, anticlockwise for a right bank. `wrap`: degrees of the printed cell either side of its middle. */
  const ball = (name, f, rb, window, cell, pitch, full) => {
    // Its front stands 2 mm behind the ring, a black tunnel round it.
    const c = add(f.o, mul(f.z, FACE_Z - 0.002 - rb)), h = full ? Math.PI : 70 * DEG, v = full ? Math.PI / 2 : 60 * DEG;
    P(name, { anim: [{ hinge: { point: c, axis: f.x }, input: "dial." + pitch }, { hinge: { point: c, axis: f.z }, input: "dial.bank" }] })
      .surface((lon, la) => add(c, add(mul(f.x, rb * Math.cos(la) * Math.sin(lon)), add(mul(f.y, rb * Math.sin(la)), mul(f.z, rb * Math.cos(la) * Math.cos(lon))))),
        linspace(-h, h, full ? 64 : 32), linspace(-Math.PI / 2, Math.PI / 2, 32), { mat: M("ckFace"), uv: (lon, la) => [(cell.x + (0.5 + lon / (2 * h)) * cell.w) / ATLAS.W, (cell.y + (0.5 - Math.max(-0.5, Math.min(0.5, la / (2 * v)))) * cell.h) / ATLAS.H] });
    bezels.lathe([[window, FACE_Z + 0.0018], [window, FACE_Z - 0.002 - rb + Math.sqrt(rb * rb - window * window)]], { origin: f.o, axis: f.z, segs: 40, mat: M("ckBlack") });
  };
  const wings = (f, pts, w, z, mat = "ckNeedle") => P("ckMarks").within(f, (p) => { for (let k = 0; k + 1 < pts.length; k++) { const a = pts[k], b = pts[k + 1], L = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, nx = -(b[1] - a[1]) / L * w, ny = (b[0] - a[0]) / L * w; p.prism(ccw([[a[0] + nx, a[1] + ny], [b[0] + nx, b[1] + ny], [b[0] - nx, b[1] - ny], [a[0] - nx, a[1] - ny]]), { z0: z, z1: z + 0.0004, mat: M(mat) }); } });

  for (const [id] of SR71_PANEL) {
    const g = PANEL_976[id], f0 = { ...frameOf(g.plane) }, r = mm(g.d) / 2, f = on(f0, mm(g.x), -mm(g.y)), cell = cells[id], fl = g.flange, FD = DEPTH / 1000;
    const wide = id === "tdi" || id === "aoa";
    if (fl) {   // the square case's front: 1.5 mm behind the rim
      const off = [mm(fl[0] - g.x), -mm(fl[1] - g.y)], hx = mm(fl[2]) / 2, hy = mm(fl[3]) / 2, cut = g.corners === "cut" ? 0.011 : 0;
      if (!wide) collar(f, off, hx, hy, id === "adi" || id === "stby" ? 0.72 * r : r * 0.96, id === "adi" || id === "stby" ? FACE_Z + 0.0015 : -0.0015, cut, g.plane === "S" ? 0.045 : id === "adi" ? 0.003 : FD - 0.0015);
      for (const a of [-1, 1]) for (const b of [-1, 1]) screw(on(f, 0, 0, id === "adi" || id === "stby" ? FACE_Z + 0.0015 : -0.0015), off[0] + a * (hx - (cut ? 0.0095 : 0.0055)), off[1] + b * (hy - (cut ? 0.0095 : 0.0055)), Math.min(0.0032, r * 0.09));
    }
    if (id === "tdi") {   // one tall window in a square case: the counters' cell shows the whole of it
      const hx = mm(fl[2]) / 2, c = on(f, mm(fl[0] - g.x), -mm(fl[1] - g.y), -0.0014), hy = mm(fl[3]) / 2;
      bezels.prism(ccw(roundRect(hx, hy, 0.003, 3)), { frame: c, z0: -0.005, z1: 0, bevel: 0.0008, mat: M("ckBezel"), top: false });
      faces.within(c, (p) => p.quad(...[[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => p.v([a * hx, b * hy, 0], [0, 0, 1], M("ckPlate"), uvOf(cell, a, b * hy / hx)))));
      wings(c, [...TDI_WINDOW, TDI_WINDOW[0]].map(([x, y]) => [x * hx * 1.012, -y * hx * 1.012]), 0.0008, 0.0002, "ckBezel");
      continue;
    }
    if (id === "aoa") {
      const hx = mm(fl[2]) / 2, hy = mm(fl[3]) / 2, c = on(f, mm(fl[0] - g.x), -mm(fl[1] - g.y));
      bezels.prism(ccw(roundRect(hx, hy, 0.003, 3)), { frame: c, z0: -0.050, z1: -0.0016, bevel: 0.0008, mat: M("ckBezel") });
      const glass = roundRect(r, r, r * 0.34, 5);   // the round-cornered glass, smaller than the case
      faces.within(on(f, 0, 0, -0.0014), (p) => { const o = p.v([0, 0, 0], [0, 0, 1], M("ckFace"), uvOf(cell, 0, 0)), q = ccw(glass).map(([x, y]) => p.v([x, y, 0], [0, 0, 1], M("ckFace"), uvOf(cell, x / r, y / r))); q.forEach((a, k) => p.tri(o, a, q[(k + 1) % q.length])); });
      wings(f, [...glass, glass[0]], 0.0006, -0.0013, "ckBezel");
      const n = GAUGES.aoa.needles[0]; pointer("aoa", n, on(f, n.pivot[0] * r, -n.pivot[1] * r), r, -0.0008);
      continue;
    }
    // The rim. Panel-mounted ones stand on the plate; flanged ones on their case.
    const foot = fl ? -0.0016 : -FD;
    if (id !== "hsi") bezels.lathe([[r * 1.0, foot], [r * 1.0, -0.0008], [r * 0.975, 0], [r * 0.95, 0], [r * 0.93, -0.0008], [r * 0.925, FACE_Z]], { origin: f.o, axis: f.z, ref: f.x, segs: 40, mat: M("ckBezel") });
    if (id === "adi" || id === "stby") {
      const main = id === "adi", win = main ? 0.68 : 0.70;
      disc(faces, on(f, 0, 0, FACE_Z), 0, 0, cell);
      faces.within(f, (p) => {   // the ring between window and rim, with the bank scale at its foot
        const n = 48, rows = [win, 0.93].map((q) => Array.from({ length: n + 1 }, (_, k) => { const a = 2 * Math.PI * k / n, x = q * Math.cos(a), y = q * Math.sin(a); return p.v([x * r, y * r, FACE_Z + 0.0018], [0, 0, 1], M("ckFace"), uvOf(cell, x, y)); }));
        for (let k = 0; k < n; k++) p.quad(rows[0][k], rows[1][k], rows[1][k + 1], rows[0][k + 1]);
      });
      ball(main ? "ckBall" : "ckStbyBall", f, r * (main ? 0.80 : 0.80), win * r, cells[main ? "adiBall" : "stbyBall"], main ? "pitch" : "stbyPitch", main);
      const marks = P("ckMarks");
      /** A flat piece on the ring: corners (mm, right and up of the dial's centre), turned `a` degrees clockwise from the foot. */
      const flat = (pts, a = 0, mat = "ckNeedle", z = 0) => marks.within(on(f, 0, 0, FACE_Z + 0.0020), (p) => { const c = Math.cos(a * DEG), s = Math.sin(a * DEG); p.prism(ccw(pts.map(([x, y]) => [(x * c + y * s) / 1000, (y * c - x * s) / 1000])), { z0: z, z1: z + 0.0002, mat: M(mat) }); });
      const box = (x, y, hx, hy) => [[x - hx, y - hy], [x + hx, y - hy], [x + hx, y + hy], [x - hx, y + hy]], R0 = win * r * 1000;
      for (const a of [-20, -10, 10, 20]) flat(box(0, -R0 - 3.0, 0.35, 1.6), a);
      for (const a of [-90, -60, -30, 30, 60, 90]) flat(box(0, -R0 - 4.0, 0.75, 2.8), a);
      if (main) {   // [measured on the photograph's crop: +/- 0.5 mm]
        for (const a of [-45, 45]) flat([[0, -R0 - 6.6], [1.7, -R0 - 4.4], [0, -R0 - 2.2], [-1.7, -R0 - 4.4]], a);
        flat([[-2.3, -47.5], [2.3, -47.5], [0, -42.2]]);
        // Turn and slip, under the ring: the turn needle's index and doublets, the ball in its tube. Parked: the sim has no such reading.
        flat(box(0, -53.5, 23, 4.6), 0, "ckBlack", 0.0036); for (const x of [-12.7, 13.2]) flat(box(x, -52.4, 3.3, 1.5), 0, "ckNeedle", 0.0039);
        flat(box(0, -52.4, 3.2, 2.5), 0, "ckBezel", 0.0038); flat(box(0, -57.0, 3.2, 1.7), 0, "ckNeedle", 0.0039); for (const x of [-3.4, 3.4]) flat(box(x, -52.4, 0.25, 2.6), 0, "ckNeedle", 0.0041);
        // Glide slope: the dots down the left of the case.
        for (const y of [25.5, 14.5, -8.2, -20.4]) flat(box(-51, y, 0.55, 0.55), 0, "ckNeedle", 0.0036); flat([[-54.5, 2.2], [-49, 3.4], [-44.8, 2.6], [-49, 1.6]], 0, "ckNeedle", 0.0036);
        // The aeroplane: wing bars and two chevrons, black edged white; the flight director's two bars.
        for (const s of [-1, 1]) { wings(f, [[s * 37.5, 0], [s * 26, 0]].map((q) => q.map(mm)), 0.0011, -0.0014, "ckBlack"); wings(f, [[s * 37.5, -1.3], [s * 27, -1.3]].map((q) => q.map(mm)), 0.0003, -0.0010);
          wings(f, [[s * 11, 0.2], [s * 6, -4.4], [s * 1.2, 0.2]].map((q) => q.map(mm)), 0.0013, -0.0014, "ckBlack"); wings(f, [[s * 11, 0.2], [s * 6, -4.4], [s * 1.2, 0.2]].map((q) => q.map(mm)), 0.00045, -0.0010); }
        wings(f, [[-25, 1.6], [26, 1.6]].map((q) => q.map(mm)), 0.0003, -0.0007, "ckBar"); wings(f, [[-0.2, 27], [-0.2, -27]].map((q) => q.map(mm)), 0.0003, -0.0006, "ckBar");
        // The bank pointer rides with the ball's roll.
        P("ckRoll", { anim: { hinge: { point: f.o, axis: f.z }, input: "dial.bank" } }).within(on(f, 0, 0, FACE_Z + 0.0021), (p) => { p.prism(ccw([[-2, -33.2], [2, -33.2], [0, -R0]].map((q) => q.map(mm))), { z0: 0, z1: 0.0002, mat: M("ckNeedle") }); p.prism(ccw([[-1.6, 34.5], [1.6, 34.5], [0, R0 + 1.4]].map((q) => q.map(mm))), { z0: 0, z1: 0.0002, mat: M("ckNeedle") }); });
        knob("ivory", on(f, 0.0485, -0.0485, -0.0035), 0.0098, 0.013);
      } else { wings(f, [[-0.55, 0], [-0.2, 0], [-0.1, -0.09], [0, 0], [0.1, -0.09], [0.2, 0], [0.55, 0]].map((q) => q.map((k) => k * r)), 0.0006, -0.002); knob("round", on(f, 0.0345, -0.0235, -0.0015), 0.0085, 0.016); }
      continue;
    }
    if (id === "hsi") {
      const heading = { hinge: { point: f.o, axis: f.z }, input: "dial.heading" }, card = P("ckHsiCard", { anim: heading }), R1 = 38.7;   // the card's edge, mm
      disc(card, f, R1 / 1000, FACE_Z, cells.hsiCard, 0.985);
      // The window: an octagon of black glass about the card.
      const off = [mm(fl[0] - g.x), -mm(fl[1] - g.y)], hx = 0.0575, hy = 0.0462, k = 0.0125, oct = [[hx - k, -hy], [hx, -hy + k], [hx, hy - k], [hx - k, hy], [-hx + k, hy], [-hx, hy - k], [-hx, -hy + k], [-hx + k, -hy]].map(([x, y]) => [x + off[0], y + off[1]]);
      faces.within(on(f, 0, 0, -0.0011), (p) => {
        const angles = merge([linspace(-Math.PI, Math.PI, 48), oct.map(([x, y]) => Math.atan2(y, x))], 1e-6), ri = 0.0392;
        const reach = (a) => { let best = 1; const c = Math.cos(a), s = Math.sin(a); oct.forEach((o, n) => { const q = oct[(n + 1) % 8], ex = q[0] - o[0], ey = q[1] - o[1], det = c * ey - s * ex; if (Math.abs(det) < 1e-12) return; const t = (o[0] * ey - o[1] * ex) / det, u = (o[0] * s - o[1] * c) / det; if (t > 0 && u > -1e-6 && u < 1 + 1e-6) best = Math.min(best, t); }); return best; };
        const v = (a, t) => { const x = t * Math.cos(a), y = t * Math.sin(a); return p.v([x, y, 0], [0, 0, 1], M("ckFace"), printUV("hsi", x * 1000, -y * 1000)); };
        const ix = angles.map((a) => [v(a, ri), v(a, reach(a))]); for (let n = 0; n + 1 < ix.length; n++) p.quad(ix[n][0], ix[n][1], ix[n + 1][1], ix[n + 1][0]);
      });
      wings(f, [...oct, oct[0]], 0.0007, -0.0010, "ckBezel"); bezels.lathe([[0.0392, -0.0011], [0.0392, FACE_Z]], { origin: f.o, axis: f.z, segs: 40, mat: M("ckBlack") });
      P("ckMarks").within(on(f, 0, 0, FACE_Z), (p) => p.prism(circle(0.027, 36), { z0: 0.0002, z1: 0.0006, mat: M("ckBezel"), smoothOutline: true }));
      // Fixed: the lubber lines and the aeroplane. With the card: the course arrow at 069, its (unpowered) deviation bar, the heading marker.
      wings(f, [[0, 0.0387], [0, 0.0445]], 0.0004, -0.0009); wings(f, [[0, -0.0387], [0, -0.0445]], 0.0004, -0.0009);
      wings(f, [[-0.0064, -0.0004], [0.0064, -0.0004]], 0.0005, FACE_Z + 0.0014); wings(f, [[0, 0.004], [0, -0.0072]], 0.0005, FACE_Z + 0.0014); wings(f, [[-0.0028, -0.0070], [0.0028, -0.0070]], 0.0005, FACE_Z + 0.0014);
      const q0 = on(f, 0, 0, FACE_Z + 0.0008), turned = (deg) => { const a = deg * DEG; return { o: q0.o, x: add(mul(q0.x, Math.cos(a)), mul(q0.y, -Math.sin(a))), y: add(mul(q0.x, Math.sin(a)), mul(q0.y, Math.cos(a))), z: q0.z }; };
      card.within(turned(68), (p) => { const bar = (x, y0, y1, w, mat, z = 0) => p.prism([[x - w, y0], [x + w, y0], [x + w, y1], [x - w, y1]], { z0: z, z1: z + 0.0003, mat: M(mat) }); bar(0, -0.0275, 0.0205, 0.0006, "ckNeedle", 0.0002); p.prism([[-0.0022, 0.0195], [0.0022, 0.0195], [0, 0.0268]], { z0: 0.0002, z1: 0.0005, mat: M("ckNeedle") }); });
      card.within(turned(-21.5), (p) => p.prism([[-0.0179, -0.0165], [-0.0161, -0.0165], [-0.0161, 0.0165], [-0.0179, 0.0165]], { z0: 0, z1: 0.0002, mat: M("ckBlack") }));
      card.within(turned(34.7), (p) => { for (const x of [-0.0021, 0.0021]) p.prism([[x - 0.0016, 0.0392], [x + 0.0016, 0.0392], [x + 0.0016, 0.0422], [x - 0.0016, 0.0422]], { z0: 0.0035, z1: 0.0038, mat: M("ckNeedle") }); });
      card.within(turned(165), (p) => p.prism([[-0.0026, 0.0392], [0, 0.0432], [0.0026, 0.0392]], { z0: 0.0035, z1: 0.0038, mat: M("ckNeedle") }));
      for (const s of [-1, 1]) { const q = on(f, s * 0.046, -0.0455, -0.0015); knob("cap", q, 0.0108, 0.012); faces.within(on(q, 0, 0, 0.0122), (p) => { const c = p.v([0, 0, 0], [0, 0, 1], M("ckFace"), printUV("hsi", s * 46, 45.5)), rr = circle(0.0090, 24).map(([x, y]) => p.v([x, y, 0], [0, 0, 1], M("ckFace"), printUV("hsi", s * 46 + x * 1000, 45.5 - y * 1000))); for (let n = 0; n < 24; n++) p.tri(c, rr[n], rr[(n + 1) % 24]); }); }
      continue;
    }
    disc(faces, f, r * 0.925, FACE_Z, cell, 0.925);
    const g2 = GAUGES[id], [su, sv] = shiftOf(id), hub = on(f, su * r, -sv * r); g2.needles.forEach((n, k) => pointer(id, n, hub, r, FACE_Z + 0.0009 + 0.0009 * k));
    if (g2.needles.length) bezels.lathe([[r * 0.12, FACE_Z], [r * 0.12, FACE_Z + 0.0036], [r * 0.10, FACE_Z + 0.0040], [0, FACE_Z + 0.0040]], { origin: hub.o, axis: f.z, segs: 16, mat: M("ckBlack") });
    if (!fl) for (const a of [[-1, 1], [1, 1], [-1, -1], [1, -1]]) screw(on(f, 0, 0, -FD), a[0] * r * 0.86, a[1] * r * 0.86, 0.0028);
    if (id === "altimeter" || id === "asi" || id === "clock") knob("round", on(f, (id === "asi" ? 0.71 : -0.62) * r * (id === "clock" ? 1.02 : 1.12), (id === "asi" ? -0.72 : -0.74) * r * (id === "clock" ? 0.98 : 1.06), -0.0015), id === "clock" ? 0.0052 : 0.0062, 0.010);
    if (id === "accel") knob("cap", on(f, -0.0215, -0.0235, -0.0015), 0.0055, 0.008);
  }

  // ---- Switches, lamps, knobs, buttons, breakers: each where it stands.
  function knob(kind, q, r, h, clock = 0) {
    const mat = kind === "ivory" ? "ckIvory" : "ckBlack";
    bits.lathe([[r, 0], [r * 0.97, h * 0.8], [r * 0.85, h], [0, h]], { origin: q.o, axis: q.z, segs: 20, mat: M(mat) });
    if (kind !== "cap" && kind !== "round") line(q, r * 0.2, r * 0.9, 0.0006, h, clock);
  }
  function line(q, r0, r1, w, z, clock) { const s = Math.sin(clock * DEG), c = Math.cos(clock * DEG); bits.within(q, (p) => p.prism(ccw([[-w, r0], [w, r0], [w, r1], [-w, r1]].map(([x, y]) => [x * c + y * s, -x * s + y * c])), { z0: z, z1: z + 0.0003, mat: M("ckNeedle") })); }
  const LEVER = { u: [0, 1], d: [0, -1], l: [-1, 0], r: [1, 0], c: [0, 0], dl: [-0.6, -0.8] };
  for (const [pl, x, y, way, size] of D.TOGGLES) {
    const f = FRAMES[pl], q = on(f, x * f.k, -y * f.k), big = size === "b", L = big ? 0.018 : 0.015, [lx, ly] = LEVER[way] ?? [0, 0];
    bits.lathe([[0.0062, 0], [0.0062, 0.0018], [0.0042, 0.0020], [0.0042, 0.0050], [0.0030, 0.0056]], { origin: q.o, axis: q.z, segs: 10, mat: M("ckSteel") });
    const a = add(q.o, mul(q.z, 0.005)), v = unit(add(q.z, add(mul(q.x, lx * 0.36), mul(q.y, ly * 0.36))));
    bits.tube([a, add(a, mul(v, L * 0.55)), add(a, mul(v, L))], (t) => (big ? 0.0018 + 0.0024 * t : 0.0014 + 0.0012 * t), { segs: 10, mat: M("ckBat"), caps: "round" });
  }
  const LAMP = { post: ["ckBlack", 0.0052, 0.008], green: ["ckGreen", 0.0060, 0.0050], white: ["ckNeedle", 0.0060, 0.0050], copper: ["ckIvory", 0.0062, 0.0045], amber: ["ckAmber", 0.0062, 0.0055], orange: ["ckSealant", 0.0066, 0.0060] };
  for (const [pl, x, y, kind] of D.LAMPS) {
    const f = FRAMES[pl], q = on(f, x * f.k, -y * f.k), [mat, r, h] = LAMP[kind] ?? LAMP.post;
    bits.lathe([[r * 1.35, 0], [r * 1.35, 0.0025], [r * 1.05, 0.003]], { origin: q.o, axis: q.z, segs: 14, mat: M(kind === "post" ? "ckBezel" : "ckSteel") });
    bits.lathe([[r, 0], [r, h * 0.75], [r * 0.75, h], [0, h * 1.05]], { origin: q.o, axis: q.z, segs: 14, mat: M(mat) });
  }
  for (const [pl, x, y, d, clock, kind] of D.KNOBS) {
    const f = FRAMES[pl], q = on(f, x * f.k, -y * f.k), r = mm(d) / 2;
    if (kind === "ivory") { bits.lathe([[r, 0], [r * 0.95, 0.011], [r * 0.8, 0.013], [0, 0.013]], { origin: q.o, axis: q.z, segs: 14, mat: M("ckIvory") }); continue; }
    if (kind === "flute") { bits.prism(Array.from({ length: 24 }, (_, k) => { const a = 2 * Math.PI * k / 24, s = r * (k % 2 ? 0.9 : 1); return [s * Math.cos(a), s * Math.sin(a)]; }), { frame: q, z0: 0, z1: 0.014, bevel: 0.0012, mat: M("ckBlack") }); line(q, 0, r * 0.85, 0.0006, 0.014, clock); continue; }
    if (kind === "spike") { bits.lathe([[r, 0], [r, 0.004], [r * 0.55, 0.0062], [r * 0.45, 0.017], [0, 0.0175]], { origin: q.o, axis: q.z, segs: 20, mat: M("ckBlack") }); }
    else bits.lathe([[r, 0], [r, 0.004], [r * 0.93, 0.0052], [0, 0.0052]], { origin: q.o, axis: q.z, segs: 28, mat: M("ckBezel") });
    const c = Math.cos(clock * DEG), s = Math.sin(clock * DEG), g = { o: q.o, x: add(mul(q.x, c), mul(q.y, -s)), y: add(mul(q.x, s), mul(q.y, c)), z: q.z };
    bits.prism([[-r * 0.30, -r * 0.8], [r * 0.30, -r * 0.8], [r * 0.30, r * 0.55], [0, r * 0.95], [-r * 0.30, r * 0.55]], { frame: g, z0: 0.004, z1: 0.016, bevel: 0.0014, mat: M("ckBlack") });
    line(q, 0, r * 0.88, 0.0006, 0.016, clock);
  }
  for (const [pl, x, y, w, h] of D.BUTTONS) {
    const f = FRAMES[pl], q = on(f, x * f.k, -y * f.k), id = pl === "RC" && x > 442 ? "RO" : pl, z = 0.0035;
    bits.prism(roundRect(w * f.k / 2, h * f.k / 2, 0.0008, 1), { frame: q, z0: 0, z1: z, mat: M("ckBlack"), top: false });
    if (pl === "S" && x > 0) { bits.rbox([0, 0, -0.02], [w * f.k / 2, h * f.k / 2, 0.0235], 0.001, { frame: q, mat: M("ckBezel"), segs: 1 }); continue; }
    sheet({ ...f, o: add(f.o, mul(f.z, z)) }, box4([x - w / 2, y - h / 2, x + w / 2, y + h / 2]), (u, v) => printUV(id, u, v));
  }
  for (const [pl, x, y] of D.BREAKERS) { const f = FRAMES[pl], q = on(f, x * f.k, -y * f.k); bits.lathe([[0.0064, 0], [0.0060, 0.0030], [0.0044, 0.0034], [0.0044, 0.0095], [0.0036, 0.0104], [0, 0.0104]], { origin: q.o, axis: q.z, segs: 12, mat: M("ckBlack") }); bits.lathe([[0.0028, 0.0104], [0.0026, 0.0107], [0, 0.0107]], { origin: q.o, axis: q.z, segs: 8, mat: M("ckBat") }); }
  for (const k of ["RC", "LC"]) { const f = FRAMES[k], [x0, x1] = D.CONSOLES[k].x, js = [k === "RC" ? -427 : -205, ...D.CONSOLES[k].joints, AFT[k]]; for (let j = 0; j + 1 < js.length; j++) for (const x of [x0 + 5, x1 - 5]) for (const y of [js[j] + 6, js[j + 1] - 6]) screw(f, x * f.k, -y * f.k, 0.0038); }

  solids(P, M, cells, { sheet, uvOf, screw, ccw });
  // The shield's ends and the walls' upper edges, whose depths are inferred, come within the airframe lines' own uncertainty of
  // the skin: what lies from 26 mm over it to 34 mm under is pressed in between 6 and 34 mm under, in order (32 mm at most).
  for (const name of ["ckShield", "ckWalls", "ckPrimer"]) {
    const p = P(name).pos;
    for (let k = 0; k < p.length; k += 3) { const top = skinAt(B(0, 0, 0)[0] - p[k], p[k + 2]).top, d = top - p[k + 1]; if (d < 0.034) p[k + 1] = top - Math.max(0.005, 0.006 + (d + 0.026) * 28 / 60); }
  }
}

/** The skin's inside with its openings: the canopy, the windscreen, down to the sills. INFERRED from the airframe's lines. */
const S0 = 3.72, S1 = 5.95;   // the stations the cockpit is closed at, ahead and behind
function shell(P, M) {
  const topAt = (s, z) => B(s, skinAt(s, z).top, z);
  const inward = (s, z) => { const e = 2e-3; return unit(cross(sub(topAt(s, z + e), topAt(s, z - e)), sub(topAt(s + e, z), topAt(s - e, z)))); };   // right x aft = down
  const part = P("ckShell"), DEEP = 0.018, HALF = 0.53, w = COCKPITS.pilot.window;
  // Straight down: no folds under the post's ridge. At most 45 mm, but 20 at the windscreen: in the forward view [P976], from 0.18 m under the skin, the glass beside the post
  // still shows 17 degrees up. 45 mm there hung over the pilot's own line of sight and hid the horizon ahead.
  const most = (s) => 0.020 + 0.025 * Math.max(0, Math.min(1, (s - 4.34) / 0.08));
  const lined = (s, z) => add(topAt(s, z), [0, -Math.min(most(s), DEEP / Math.max(0.3, Math.abs(inward(s, z)[1]))), 0]);
  const us = merge([linspace(S0, S1, 130), [w.s0, w.s1]], 1e-4), vs = merge([linspace(-HALF, HALF, 72), [-0.028, -0.012, 0.012, 0.028]], 1e-4);
  const open = (s, z) => Math.max(sdWindow("pilot", s, Math.abs(z)), sdWindscreen(s, Math.abs(z))) - 0.004;
  const r = part.surface(lined, us, vs, { mat: M("ckLiner"), flip: true, clip: (s, z) => -open(s, z) });   // aft x right points up and out: flipped, the liner faces the pilot
  for (const loop of r.loops) {
    // The windscreen's edges go straight up to the skin: along the liner's normal, the post's steep flank, they would stand 14 mm sideways into the glass.
    const q = loop.pts.map((k) => k.p), ahead = Math.max(...q.map((k) => B(0, 0, 0)[0] - k[0])) < 4.36;
    if (!ahead) { part.rim(loop, [[0, 0], [0.001, -0.001], [0.0015, -(DEEP - 0.004)]], { mat: M("ckBlack") }); continue; }
    q.push(q[0]); part.surface((u, v) => { const [x, y, z] = q[Math.round(u)]; return [x, y + v * Math.max(0, topAt(B(0, 0, 0)[0] - x, z)[1] - 0.005 - y), z]; }, q.map((_, k) => k), [0, 1], { mat: M("ckBlack"), double: true });
  }
  const X = (s) => B(s, 0, 0)[0], zw = HALF;
  // Below the liner's lower edges, down to the floor: seen only looking back past the consoles, where no photograph shows the wall.
  for (const z of [-HALF, HALF]) part.surface((s, t) => { const q = lined(s, z); return [q[0], q[1] + (FLOOR - q[1]) * t, z]; }, linspace(S0, S1, 40), linspace(0, 1, 3), { mat: M("ckWall"), double: true });
  part.polygon([[X(S0), FLOOR, -zw], [X(S1), FLOOR, -zw], [X(S1), FLOOR, zw], [X(S0), FLOOR, zw]].reverse(), [0, 1, 0], M("ckGlare"));
  for (const [s, n] of [[S0 + 0.01, -1], [S1 - 0.01, 1]]) {
    const arc = linspace(-HALF, HALF, 24).map((z) => { const q = lined(s, z); return [X(s), q[1], q[2]]; }), ring = [...arc, [X(s), FLOOR, zw], [X(s), FLOOR, -zw]];
    part.polygon(n > 0 ? ring.reverse() : ring, [n, 0, 0], M("ckBlack"));
  }
}

/** Everything that stands off the panels (D.SOLIDS): line of sight measured, depth inferred. */
function solids(P, M, cells, { sheet, uvOf, screw, ccw }) {
  const K = D.SOLIDS, w = (q) => at(q);
  /** A slab cut to an outline read in the photograph, `thick` (m) deep behind it. */
  const slab = (part, pts, thick, mat, o = {}) => {
    const q = pts.map(w), x = unit(sub(q[Math.floor(q.length / 2)], q[0])); let n = [0, 0, 0];
    q.forEach((a, k) => { n = add(n, cross(a.map((v, j) => v - q[0][j]), sub(q[(k + 1) % q.length], q[0]))); }); n = unit(n);
    if (dot(n, sub(VIEWPOINT, q[0])) < 0) n = mul(n, -1);
    const f = { o: q[0], x: unit(sub(x, mul(n, dot(x, n)))), z: n }; f.y = cross(n, f.x);
    let flat = q.map((a) => { const d = sub(a, f.o); return [dot(d, f.x), dot(d, f.y)]; }), area = 0; flat.forEach((a, k) => { const b = flat[(k + 1) % flat.length]; area += a[0] * b[1] - b[0] * a[1]; });
    if (area < 0) flat = flat.reverse();
    part.prism(flat, { frame: f, z0: -thick, z1: o.lift ?? 0, bevel: o.bevel ?? 0.0015, bevelSegs: 2, mat: M(mat) }); return f;
  };
  // ---- The glareshield: two wings with rubbed rims, the hood over the standby, their lamps, the drilled brackets.
  const gl = P("ckShield");
  for (const s of ["L", "R"]) {
    slab(gl, K["wing" + s], 0.004, "ckGlare");
    const [a, b] = K["rim" + s].map(w); gl.tube([a, lerp(a, b, 0.33), lerp(a, b, 0.66), b], [0.0055, 0.008], { segs: 10, mat: M("ckBlack"), caps: "round" });
    const [c, e] = K["lamp" + s].map(w), body = unit(sub(e, c));
    gl.tube([c, lerp(c, e, 0.62)], 0.0098, { segs: 18, mat: M("ckBlack") }); gl.tube([lerp(c, e, 0.62), lerp(c, e, 0.9)], 0.0068, { segs: 14, mat: M("ckBezel") }); gl.tube([lerp(c, e, 0.9), add(e, mul(body, 0.004))], 0.0085, { segs: 14, mat: M("ckBlack"), caps: "round" });
    for (const t of [0.12, 0.5, 0.8]) gl.lathe([[0.0105, -0.002], [0.0108, 0], [0.0105, 0.002]], { origin: lerp(c, e, t), axis: body, segs: 18, mat: M("ckBezel") });
    slab(gl, K["bracket" + s], 0.008, "ckBlack");
  }
  slab(gl, K.hood, 0.13, "ckGlare", { bevel: 0.002 });
  // The coaming: black skin from the panels' top edges out to the sills.
  const skirt = (top, low) => gl.surface((u, v) => { const g = (line) => { const t = u * (line.length - 1), k = Math.min(line.length - 2, Math.floor(t)); return lerp(line[k], line[k + 1], t - k); }; return lerp(w(g(top)), w(g(low)), v); }, linspace(0, 1, 24), linspace(0, 1, 6), { mat: M("ckGlare"), double: true });
  const edge = (key, ids) => ids.map((k) => { const [x, y] = D.PLATES[key][k], [o, a, b, n] = D.PLANES[key]; return o.map((q, j) => q + a[j] * x + b[j] * y + n[j] * 10); });
  skirt(K.coamL, edge("L", [0, 1, 3, 5, 6])); skirt(K.coamR, edge("R", [0, 2, 3, 6, 7]));
  // The bolts of the windscreen's aft frame: each where its line of sight meets the liner.
  const frame = P("ckFrame");
  for (const [r, d, a] of D.SIGHTS.bolts) {
    let lo = 0.1, hi = 1.4; const on = (t) => add(VIEWPOINT, [a * t, -d * t, r * t]), over = (t) => { const p = on(t); return skinAt(B(0, 0, 0)[0] - p[0], p[2]).top - 0.024 - p[1]; };
    if (over(lo) < 0) continue; for (let k = 0; k < 40; k++) { const m = (lo + hi) / 2; if (over(m) > 0) lo = m; else hi = m; }
    const p = on(lo), s0 = B(0, 0, 0)[0] - p[0]; if (sdWindscreen(s0, Math.abs(p[2])) > -0.006 || sdWindow("pilot", s0, Math.abs(p[2])) > -0.006) continue;
    // Each bolt under a rough dab of orange sealant [the photographs'], no two alike.
    const h = (k) => 0.75 + 0.5 * Math.abs(Math.sin(r * 91.7 + k * 12.9898) * 43758.5453 % 1);
    frame.lathe([[0.0098 * h(1), 0], [0.0092 * h(1), 0.0022], [0.0068 * h(2), 0.0044 * h(3)], [0.0030 * h(4), 0.0060 * h(3)], [0, 0.0062 * h(3)]], { origin: p, axis: unit([-a * 0.3, d - 0.6, -r * 1.2]), segs: 9, mat: M("ckSealant") });
  }

  // ---- Side walls: from the sill in to the ledge, and under it out behind the consoles.
  const wall = P("ckWalls"), prim = P("ckPrimer");
  const interp = (pts) => { const q = [...pts].sort((a, b) => a[2] - b[2]); return (a) => { if (a <= q[0][2]) return q[0][1] + (q[1][1] - q[0][1]) * (a - q[0][2]) / (q[1][2] - q[0][2]); for (let k = 1; k < q.length; k++) if (a <= q[k][2] || k === q.length - 1) return q[k - 1][1] + (q[k][1] - q[k - 1][1]) * (a - q[k - 1][2]) / (q[k][2] - q[k - 1][2]); return q[0][1]; }; };
  for (const [s, sill, ledge, foot0] of [[-1, interp(K.sillL), interp(K.ledgeL), 444], [1, interp(K.sillR), interp(K.ledgeR), 427]]) {
    // The consoles' boxes end at the quadrant (left) and the selector (right); ahead of them the wells go down to the panels' feet.
    const cut = s < 0 ? 346 : 440, A = merge([linspace(-360, 480, 32), [cut - 0.5, cut + 0.5]], 0.1), foot = (a) => (a < cut ? foot0 + 5 : 512), low = (a) => Math.max(sill(a) + 25, Math.min(foot0 - 60, ledge(a)));
    wall.surface((a, t) => w([s * (440 + 34 * t), sill(a) + (low(a) - sill(a)) * t, a]), A, linspace(0, 1, 6), { mat: M("ckWall"), double: true });
    wall.surface((a, t) => w([s * (474 + 12 * t), low(a) + 6 * t, a]), A, [0, 1], { mat: M("ckWall"), double: true });
    wall.surface((a, t) => w([s * (486 + 36 * Math.sin(t * Math.PI / 2)), low(a) + 6 + (foot(a) - low(a) - 6) * t, a]), A, linspace(0, 1, 6), { mat: M("ckWall"), double: true });
    wall.surface((a, t) => w([s * (522 - (522 - 255) * t), foot(a), a]), A, [0, 0.5, 1], { mat: M("ckWall"), double: true });   // the shelf the consoles sit in
    prim.tube(A.map((a) => w([s * 439, sill(a) + 3, a])), [0.0045, 0.0075], { segs: 8, mat: M("ckPrimer") });                    // the worn edge, primer showing
    // The leg tunnel's side.
    const z = s < 0 ? -257 : 292; wall.surface((a, t) => w([z, foot(a) + (800 - foot(a)) * t, a]), A, [0, 0.5, 1], { mat: M("ckWall"), double: true });
    for (let a = -280; a < 460; a += 92) { const y = low(a) + 40; if (y < foot0 - 12) { const q = { o: w([s * 505, y, a]), z: unit([0, 0.35, -s]), x: [1, 0, 0] }; q.y = cross(q.z, q.x); screw(q, 0, 0, 0.0042); } }
  }

  // ---- The throttle quadrant: a half drum across the front of the left console, with two slots, and the crosswise grips.
  const [[dx, dd, da], dr] = K.drum, far = K.drumFar[0][0], q = P("ckQuadrant"), hub = (x) => w([x, dd, da]);
  const lathe = (x0, x1, r, mat) => { const a = hub(x0), b = hub(x1); q.tube([a, b], r / 1000, { segs: 56, mat: M(mat) }); };
  lathe(dx, dx - 14, dr, "ckWall"); lathe(dx - 14, dx - 16, dr - 3, "ckPrimer"); lathe(dx - 16, K.slots[0][0] + 3, dr - 1.5, "ckWall");
  lathe(K.slots[0][0] + 3, K.slots[0][0] - 3, dr - 10, "ckBlack"); lathe(K.slots[0][0] - 3, K.slots[1][0] + 5, dr - 1, "ckBezel"); lathe(K.slots[1][0] + 5, K.slots[1][0] - 5, dr - 12, "ckPrimer");
  lathe(K.slots[1][0] - 5, K.slots[2][0] + 5, dr - 1, "ckBezel"); lathe(K.slots[2][0] + 5, K.slots[2][0] - 5, dr - 12, "ckPrimer"); lathe(K.slots[2][0] - 5, far, dr - 1, "ckWall");
  // Photographed at idle, the levers aft: the grips stand 129 mm from the drum's axis and swing forward with power.
  const th = P("ckThrottles", { anim: { hinge: { point: hub(0), axis: [0, 0, 1] }, input: "controls.throttle", gain: -62 * DEG } });
  const [g0, g1, g2, [r0, r1]] = K.grips, G0 = w(g0), G1 = w(g1), G2 = w(g2), ax = unit(sub(G2, G0));
  th.tube([G0, G1], r0 / 1000, { segs: 22, mat: M("ckSteel"), caps: "round" }); th.tube([G1, lerp(G1, G2, 0.06), lerp(G1, G2, 0.94), G2], (t, k) => (r1 - (k === 0 || k === 3 ? 1.6 : 0)) / 1000, { segs: 26, mat: M("ckSteel") });
  th.lathe([[0.0062, 0], [0.0062, 0.002], [0, 0.0022]], { origin: G2, axis: ax, segs: 14, mat: M("ckBlack") });
  for (const s of [K.slots[1], K.slots[2]]) { const top = w([s[0], g2[1], g2[2]]); th.tube([lerp(hub(s[0]), top, 0.55), top], [0.003, 0.009], { segs: 10, mat: M("ckSteel") }); }

  // ---- The exhaust temperature and inlet aft bypass box, outboard of the quadrant: its top printed, four controls on it.
  const box = P("ckBox"), bf = FRAMES.X, top = K.box.map((c) => { const d = sub(w(c), bf.o); return [dot(d, bf.x) / bf.k, -dot(d, bf.y) / bf.k]; });
  sheet(bf, top, (x, y) => printUV("X", x, y), 0.0002); box.prism(ccw(top.map(([x, y]) => [x * bf.k, -y * bf.k])), { frame: bf, z0: -0.09, z1: 0, mat: M("ckPanel"), top: false });
  const n = bf.z;
  K.boxBits.forEach((c, k) => { const p0 = w(c);
    if (k > 1) { box.lathe([[0.010, 0], [0.010, 0.002], [0.006, 0.0025]], { origin: p0, axis: n, segs: 18, mat: M("ckBlack") }); box.lathe([[0.0042, 0], [0.0042, 0.018], [0.0068, 0.020], [0.0068, 0.025], [0.005, 0.026], [0, 0.026]], { origin: p0, axis: n, segs: 18, mat: M("ckIvory") }); }
    else { const v = unit(sub(w(K.boxTips[k]), p0)); box.lathe([[k ? 0.017 : 0.0125, 0], [k ? 0.017 : 0.0125, 0.007], [0.010, 0.012], [0, 0.012]], { origin: p0, axis: n, segs: 22, mat: M(k ? "ckBlack" : "ckIvory") }); box.tube([add(p0, mul(n, 0.012)), add(p0, add(mul(n, 0.010), mul(v, 0.024)))], [0.0035, k ? 0.006 : 0.0045], { segs: 10, mat: M(k ? "ckBlack" : "ckIvory"), caps: "round" }); if (k) box.tube([add(p0, mul(n, 0.0165)), add(p0, add(mul(n, 0.0145), mul(v, 0.023)))], 0.0007, { segs: 6, mat: M("ckNeedle") }); } });
  for (const c of K.oos) { box.lathe([[0.0085, -0.004], [0.0085, 0.004], [0.0065, 0.0055]], { origin: w(c), axis: n, segs: 16, mat: M("ckSteel") }); box.lathe([[0.0065, 0], [0.006, 0.007], [0, 0.008]], { origin: w(c), axis: n, segs: 16, mat: M("ckAmber") }); }
  for (const t of K.teb) slab(q, t, 0.045, "ckPanel", { bevel: 0.004 });
  slab(box, K.mach, 0.012, "ckPanel"); { const [a, b, c] = K.machBits.map(w), z = unit([-0.05, 0.42, 0.9]); box.lathe([[0.007, 0], [0.007, 0.003], [0, 0.0032]], { origin: a, axis: z, segs: 14, mat: M("ckSealant") }); box.tube([a, add(a, mul(z, 0.012))], 0.0024, { segs: 10, mat: M("ckBat"), caps: "round" }); for (const e of [b, c]) box.lathe([[0.0062, 0], [0.0062, 0.006], [0.004, 0.008], [0, 0.008]], { origin: e, axis: z, segs: 14, mat: M("ckBlack") }); }

  // ---- The two spot lamps on their necks, a red dimmer at the end of each.
  const lamps = P("ckSpots");
  for (const s of ["L", "R"]) {
    const n = K["neck" + s].map(w), k = s === "L" ? 5 : 5, neck = n.slice(0, k), path = []; for (let i = 0; i + 1 < neck.length; i++) for (let t = 0; t < 1; t += 0.2) path.push(lerp(neck[i], neck[i + 1], t)); path.push(neck[k - 1]);
    lamps.lathe([[0.012, 0], [0.012, 0.010], [0.008, 0.012]], { origin: neck[0], axis: unit(sub(neck[1], neck[0])), segs: 6, mat: M("ckSteel") });
    lamps.tube(path, 0.0052, { segs: 12, mat: M("ckSteel") });
    for (let i = 2; i < path.length - 1; i++) lamps.lathe([[0.0052, -0.0012], [0.0060, 0], [0.0052, 0.0012]], { origin: path[i], axis: unit(sub(path[i + 1], path[i])), segs: 10, mat: M("ckSteel") });
    const a = n[k - 1], b = n[5 + (s === "R" ? 1 : 0)], v = unit(sub(b, a)), e = add(b, mul(v, 0.0));
    lamps.tube([a, lerp(a, e, 0.28), lerp(a, e, 0.30), e], (t, i) => [0.009, 0.017, 0.0215, 0.0215][i], { segs: 24, mat: M("ckBlack") });
    lamps.tube([e, add(e, mul(v, 0.016))], (t, i) => (i ? 0.0165 : 0.0195), { segs: 24, mat: M("ckLampRed") });
    lamps.lathe([[0.003, 0], [0.003, 0.004], [0, 0.005]], { origin: add(e, mul(v, 0.016)), axis: v, segs: 10, mat: M("ckLampRed") });
    lamps.rbox(add(lerp(a, e, 0.65), [0, 0.021, 0]), [0.020, 0.006, 0.013], 0.002, { mat: M("ckPanel"), segs: 2 });
  }

  // ---- Handles. The four T handles, printed; the canopy's and the vent's levers on the right wall; the seal's placard.
  const hands = P("ckHandles");
  const tee = (name, [a, b], z, stem, h = 0.0066) => { const A = w(a), Bp = w(b), c = lerp(A, Bp, 0.5), x = unit(sub(Bp, A)), zz = unit(sub(z, mul(x, dot(z, x)))), y = cross(zz, x), L = Math.hypot(...sub(Bp, A)) / 2, f = { o: c, x, y, z: zz }, cell = cells["tee" + name];
    hands.prism(roundRect(L, h, h * 0.8, 4), { frame: f, z0: -0.009, z1: 0, bevel: 0.002, mat: M("ckYellow") });
    P("ckPlates").within(f, (p) => p.quad(...[[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([i, j]) => p.v([i * L * 0.93, j * h * 0.72, 0.0002], [0, 0, 1], M("ckFace"), uvOf(cell, i, j)))));
    hands.tube([c, sub(c, mul(zz, stem))], 0.0048, { segs: 14, mat: M("ckSteel") }); };
  tee("drag", K.drag, PANEL.z, 0.034); tee("surf", K.surf, FRAMES.P.z, 0.03); tee("gear", K.gear, FRAMES.P.z, 0.025); tee("canopy", K.canopyT, unit([0, 0.75, 0.66]), 0.02);
  for (const [[a, b], r, tip] of [[K.vent, 0.012, "ckBlack"], [K.latch, 0.013, "ckBat"]]) { const A = w(a), C = w(b); hands.tube([A, lerp(A, C, 0.6)], r, { segs: 18, mat: M("ckBlack"), caps: "round" }); hands.tube([lerp(A, C, 0.6), C], r, { segs: 18, mat: M(tip), caps: "round" }); }
  hands.tube(K.cable.map(w), 0.0042, { segs: 10, mat: M("ckBat") });
  { const [a, b, c, d] = K.wheels.map(w), wheel = (p0, p1) => { const v = unit(sub(p1, p0)), c0 = lerp(p0, p1, 0.5), ax = unit(cross(v, [0, 1, 0])), L = Math.hypot(...sub(p1, p0)) / 2; hands.lathe([[L * 1.25, -0.005], [L * 1.3, 0], [L * 1.25, 0.005]], { origin: add(c0, [0, -L * 0.9, 0]), axis: ax, segs: 40, mat: M("ckBat") }); }; wheel(a, b); wheel(c, d); }   // the autopilot's pitch and turn wheels
  // Red guards over the pedestal's computer resets, and over the switches that have one on the panels.
  for (const g of K.guards) slab(hands, g, 0.010, "ckRed", { bevel: 0.0025 });
  const guard = (key, x, y, hx, hy, z = 0.014) => { const f = FRAMES[key]; hands.rbox([x * f.k, -y * f.k, z / 2], [hx, hy, z / 2], 0.0025, { frame: f, mat: M("ckRed"), segs: 2 }); };
  guard("M", -222, 90, 0.0085, 0.0125); guard("R", 193, 152, 0.0085, 0.019); guard("R", 217, 150, 0.0085, 0.019); guard("RC", 470, -395, 0.013, 0.010, 0.018);
  // The landing gear's lever, in its slot on the left side panel: a clear grip, down with the gear.
  const lf = FRAMES.L, gy = 243, gh = on(lf, -85 * lf.k, -gy * lf.k);
  P("ckGearHandle", { anim: { hinge: { point: gh.o, axis: gh.x }, input: "gear", map: [[0, -0.55], [1, 0.55]] } }).within(gh, (p) => {
    p.tube([[0, 0, 0], [0, 0, 0.036]], 0.0032, { segs: 10, mat: M("ckSteel") }); p.tube([[0, 0, 0.034], [0, 0, 0.042], [0, 0, 0.072], [0, 0, 0.080]], (t, k) => [0.006, 0.0105, 0.0105, 0.007][k], { segs: 18, mat: M("ckBat"), caps: "round" });
  });

  // ---- The map display's screen under the horizontal situation indicator, behind the stick.
  slab(P("ckScreen"), K.screen, 0.004, "ckScreen", { bevel: 0.0006 });

  // ---- The stick: shaft, guard ring, ball. Back for nose up, right for right bank, about a pivot under the ball.
  const s = K.stick.map(w), foot = w([14, 770, 454]), R = K.stickR.map((x) => x / 1000);
  const stick = P("ckStick", { anim: [{ hinge: { point: foot, axis: [0, 0, 1] }, input: "controls.pitch", gain: 0.16 }, { hinge: { point: foot, axis: [1, 0, 0] }, input: "controls.roll", gain: 0.16 }] });
  stick.tube([s[1], s[2], s[3], s[4]], [R[0], R[0] * 0.92], { segs: 24, mat: M("ckBlack") });
  stick.tube([add(s[4], [0, 0.004, 0]), s[5], s[6]], (t, k) => [R[0], R[1], R[1] * 0.62][k], { segs: 32, mat: M("ckBlack") });
  stick.tube([s[6], s[7]], R[2], { segs: 28, mat: M("ckBezel") });
  stick.ellipsoid(s[8], [R[3], R[3] * 1.02, R[3]], { segs: 36, mat: M("ckBlack") });
  stick.tube([s[8], s[10]], R[4], { segs: 24, mat: M("ckBlack") });
  const headF = slab(stick, K.grip, 0.017, "ckBlack", { lift: 0.015, bevel: 0.013 });
  const face = (c, z) => add(w([c[0], c[1], 454]), mul(headF.z, z));
  const [inph, trim, csc] = K.gripBits;
  stick.rbox([0, 0, 0], [0.0095, 0.0125, 0.003], 0.002, { frame: { ...headF, o: face(inph, 0.0165) }, mat: M("ckBat"), segs: 2 });
  stick.lathe([[0.0145, 0], [0.0145, 0.002], [0.011, 0.004], [0.006, 0.007], [0.004, 0.008], [0, 0.0082]], { origin: face(trim, 0.0145), axis: headF.z, segs: 24, mat: M("ckBat") });
  stick.lathe([[0.0055, 0], [0.0055, 0.006], [0.0045, 0.0075], [0, 0.0078]], { origin: face(csc, 0.0145), axis: headF.z, segs: 16, mat: M("ckIvory") });

  // ---- ILLUSTRATIVE, in no photograph: the seat's head box, back and pan, the rudder pedals.
  const seat = P("ckSeat");
  seat.rbox([EYE[0] - 0.33, EYE[1] - 0.05, 0], [0.05, 0.13, 0.16], 0.03, { mat: M("ckSeat"), segs: 4 });
  seat.rbox([EYE[0] - 0.36, EYE[1] - 0.48, 0], [0.05, 0.30, 0.21], 0.03, { mat: M("ckSeat"), segs: 4 });
  seat.rbox([EYE[0] - 0.08, EYE[1] - 0.86, 0], [0.26, 0.05, 0.21], 0.03, { mat: M("ckSeat"), segs: 4 });
  for (const sd of [-1, 1]) P("ckPedal" + (sd < 0 ? "L" : "R"), { anim: { slide: { axis: [1, 0, 0] }, input: "controls.yaw", gain: sd * 0.05 } }).rbox([EYE[0] + 0.80, FLOOR + 0.12, sd * 0.15], [0.012, 0.07, 0.055], 0.008, { mat: M("ckSteel"), segs: 2 });
}

/** Panel lamps (render.js defaultLamps, red at night): two floods under the glareshield and one over each console.
 *  Dim (CHOSEN): they stand a hand's breadth from the canopy's frame, which a brighter red floods across the view once the
 *  eye is dark-adapted. The faces are read by the instrument lighting (lighting.js, F.craft.w), which follows the exposure. */
export function lights() {
  return { panelFlood: [[0.36, 0.02, -0.26], [0.36, 0.02, 0.26], [-0.02, 0.05, -0.33], [-0.02, 0.05, 0.33]].map((d) => ({ position: add(EYE, d), candela: 0.012 })) };
}
/** The box the cabin's lamps light and are kept to (B, lines' frame): [min, max]. */
export const BOX = [[EYE[0] - 1.08, FLOOR - 0.02, -0.55], [EYE[0] + 1.18, EYE[1] + 0.22, 0.55]];
