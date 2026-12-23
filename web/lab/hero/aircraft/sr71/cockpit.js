// The SR-71's front cockpit, for the pilot's eye: the canopy's and the windscreen's inside with their openings, the
// instrument panel with its two side panels and glareshield, the consoles, the stick and the throttles, the seat's head
// box and the walls and floor that close it. Every part is `only: "cockpit"`: render.js draws it in the cockpit view
// alone, on top of whichever tier of the airframe is drawn, so it costs an outside view nothing. (From outside, the dark
// tub of canopy.js stands in for it.)
//
// Layout: the panel's outline and every instrument's place and size are SR-71A-1 Flight Manual Figure 1-12 and 1-13 as
// web/aircraft/sr71-faces.js reads them (SR71_PANEL), so both renderers show the same panel. The consoles, stick, throttles, seat and switches are ILLUSTRATIVE.
//
// Instruments: the faces are printed once into the aircraft's art atlas (drawArt) by the same functions as WebGL's; the
// needles, the attitude ball and the compass card are modelled and moved by a matrix (state.dial, dialAngles). In a
// frame of flight nothing is redrawn but the triple display's counters, at most ten times a second.
import { add, sub, mul, unit, cross, linspace, merge, lerp, circle, sdPolygon, DEG } from "../geom/kernel.js";
import { SR71_PANEL, FACES, LIVE, KEYS, GAUGES } from "../../../../aircraft/sr71-faces.js";
import { TOOLKIT, PALETTES, INSTRUMENT_FACES } from "../../../../panel.js";
import { B, S, COCKPITS } from "./lines.js";
import { skinAt } from "./shape.js";
import { sdWindow, sdWindscreen } from "./canopy.js";
import { ATLAS } from "./livery.js";

/** The pilot's eye in the lines' frame. F.S. 350, 0.16 m under the canopy's crown [D: room for a pressure helmet; the panel
 *  fits inside the skin at arm's length ahead of it, and the windscreen's sill is 8 degrees down]. The core's eye
 *  (web/camera.js SR71_EYE_BODY) stands 0.52 m behind and 0.78 m below it, under this canopy: renderer.js moves the drawn
 *  camera only, never the core's. */
export const EYE = B(S(350), 1.011, 0);

// Black throughout [E]. A little warm, because what lights it is the sky: neutral values read navy blue.
export const MATERIALS = [
  { name: "ckPanel", baseColor: [0.031, 0.028, 0.024], metallic: 0, roughness: 0.72, coat: 0, kind: "plain", grain: "wrinkle" },
  { name: "ckLiner", baseColor: [0.019, 0.017, 0.014], metallic: 0, roughness: 0.82, coat: 0, kind: "plain", grain: "wrinkle" },
  { name: "ckGlare", baseColor: [0.010, 0.0092, 0.0080], metallic: 0, roughness: 0.92, coat: 0, kind: "plain" },
  { name: "ckBezel", baseColor: [0.015, 0.0135, 0.0115], metallic: 0, roughness: 0.42, coat: 0, kind: "plain" },
  { name: "ckFace", baseColor: [1, 1, 1], metallic: 0, roughness: 0.5, coat: 0, kind: "art" },
  { name: "ckNeedle", panelLit: true, baseColor: [0.84, 0.83, 0.76], metallic: 0, roughness: 0.55, coat: 0, kind: "plain" },
  { name: "ckYellow", panelLit: true, baseColor: [0.80, 0.52, 0.05], metallic: 0, roughness: 0.5, coat: 0, kind: "plain" },
  { name: "ckBlack", baseColor: [0.016, 0.014, 0.012], metallic: 0, roughness: 0.5, coat: 0, kind: "plain" },
  { name: "ckSteel", baseColor: [0.52, 0.52, 0.53], metallic: 1, roughness: 0.34, coat: 0, kind: "metal", grain: "brushed" },
  { name: "ckRed", baseColor: [0.42, 0.03, 0.02], metallic: 0, roughness: 0.45, coat: 0, kind: "plain" },
  { name: "ckSeat", baseColor: [0.075, 0.080, 0.062], metallic: 0, roughness: 0.9, coat: 0, kind: "plain", grain: "fabric" },
];

// ---- The art atlas --------------------------------------------------------------------------------------------------
/** Cells under the markings (atlas pixels): the attitude ball's whole sphere, the compass card, the triple display and one
 *  face per instrument. Pure, so the worker's texture coordinates and the page's drawing agree. */
export function artLayout() {
  const y0 = ATLAS.marks + 128, cells = {}, big = 320, small = 192, gap = 0;
  cells.adiBall = { x: 0, y: y0, w: 1024, h: 512 };
  cells.hsiCard = { x: 1024, y: y0, w: 512, h: 512 };
  cells.tdi = { x: 1536, y: y0, w: 256, h: 256 };
  const place = (ids, size, x, y) => { for (const id of ids) { if (x + size > ATLAS.W) { x = 0; y += size + gap; } cells[id] = { x, y, w: size, h: size }; x += size + gap; } return y + size + gap; };
  const isBig = (id) => ["adi", "asi", "altimeter", "ivsi", "hsi"].includes(id), ids = SR71_PANEL.map((p) => p[0]).filter((id) => id !== "tdi");
  const y1 = place(ids.filter(isBig), big, 0, y0 + 512), y2 = place(ids.filter((id) => !isBig(id)), small, 0, y1);
  if (y2 > ATLAS.H) throw new Error(`sr71 cockpit art: ${y2} px past the atlas's ${ATLAS.H}`);
  return cells;
}
const { tick, label, bezel, RAD } = TOOLKIT;
/** The attitude ball's whole surface, longitude across and latitude down: light sky, black ground, a line every 10 degrees. */
function drawBall(x, c) {
  const kx = c.w / 360, ky = c.h / 180, X = (lon) => c.x + c.w / 2 + lon * kx, Y = (lat) => c.y + c.h / 2 - lat * ky;
  x.save(); x.beginPath(); x.rect(c.x, c.y, c.w, c.h); x.clip();
  x.fillStyle = "#b9bdc0"; x.fillRect(c.x, c.y, c.w, c.h / 2); x.fillStyle = "#151617"; x.fillRect(c.x, c.y + c.h / 2, c.w, c.h / 2);
  x.fillStyle = "#f4f4f0"; x.fillRect(c.x, c.y + c.h / 2 - 2, c.w, 4);
  for (let lat = -80; lat <= 80; lat += 10) {
    if (!lat) continue;
    const ink = lat > 0 ? "#202020" : "#f4f4f0", half = (lat % 30 ? 9 : 17) / Math.max(0.2, Math.cos(lat * RAD));   // the same length on the ball at every latitude
    x.fillStyle = ink; x.fillRect(X(-half), Y(lat) - 1.5, 2 * half * kx, 3);
    if (!(lat % 30)) for (const sd of [-1, 1]) label2(x, String(Math.abs(lat)), X(sd * (half + 7)), Y(lat), 15, ink);
  }
  for (const lon of [-90, 90, 180, -180]) { x.fillStyle = "#6a6d70"; x.fillRect(X(lon) - 1, c.y, 2, c.h); }
  label2(x, "CLIMB", X(0), Y(23), 14, "#202020"); label2(x, "DIVE", X(0), Y(-23), 14, "#f4f4f0");
  x.restore();
}
function label2(x, t, px, py, size, color) { x.save(); x.translate(px, py); label(x, t, 0, 0, size, color, 700); x.restore(); }
/** Draw every printed face into the atlas's canvas (drawMarkings' own, by index.js through build.js meta.art). */
export function drawArt(canvas) {
  const x = canvas.getContext("2d"), cells = artLayout(), p = PALETTES.day;
  const at = (id, f) => { const c = cells[id], r = c.w / 2; x.save(); x.beginPath(); x.rect(c.x, c.y, c.w, c.h); x.clip(); x.translate(c.x + r, c.y + r); x.fillStyle = p.face; x.fillRect(-r, -r, 2 * r, 2 * r); f(r); x.restore(); };
  x.save(); x.setTransform(1, 0, 0, 1, 0, 0);
  drawBall(x, cells.adiBall);
  at("hsiCard", (r) => {
    const R = r * 0.97;
    for (let h = 0; h < 360; h += 5) tick(x, R - (h % 10 ? r * 0.07 : r * 0.14), R, h, h % 10 ? r * 0.014 : r * 0.026, p.ink);
    for (let h = 0; h < 360; h += 30) { x.save(); x.rotate(h * RAD); label(x, { 0: "N", 90: "E", 180: "S", 270: "W" }[h] ?? String(h / 10), 0, -(R - r * 0.27), r * 0.17, p.ink); x.restore(); }
  });
  for (const [id] of SR71_PANEL) {
    if (id === "tdi") continue;
    at(id, (r) => {
      if (id === "altimeter") { INSTRUMENT_FACES.altimeter(x, r, p); label(x, "29.92", r * 0.43, r * 0.005, r * 0.14, p.ink, 700); }
      else if (id === "adi") { bezel(x, r, p); for (const a of [-60, -30, -20, -10, 0, 10, 20, 30, 60]) tick(x, r * 0.74, r * 0.84, a, r * 0.03, p.white); }
      else FACES[id](x, r, p);
    });
  }
  x.restore();
  return canvas;
}
/** The atlas's one live cell: update(state, upload) redraws the triple display when a figure on it changes, at most every
 *  100 ms, and only in the cockpit (state.dials is null elsewhere). On the wall clock: a paused or moved flight, whose own
 *  time stands still, still ends on the right figures. */
export function liveArt() {
  const c = artLayout().tdi, p = PALETTES.day; let canvas = null, key = null, next = 0;
  return (s, upload) => {
    const now = performance.now(); if (!s.dials || now < next) return;
    const k = KEYS.tdi(s.dials); if (k === key) return;
    key = k; next = now + 100;
    canvas ??= new OffscreenCanvas(c.w, c.h);
    const x = canvas.getContext("2d"), r = c.w / 2;
    x.setTransform(1, 0, 0, 1, 0, 0); x.fillStyle = p.face; x.fillRect(0, 0, c.w, c.h); x.setTransform(1, 0, 0, 1, r, r);
    FACES.tdi(x, r, p); LIVE.tdi(x, r, p, s.dials);
    upload(canvas, c.x, c.y);
  };
}

// ---- What moves -------------------------------------------------------------------------------------------------------
/** The angle of every needle, card and ball (rad) for the instruments' readings `v` (web/aircraft/sr71.js
 *  cockpitReadings), as state.dial for the parts' `anim`. */
export function dialAngles(v) {
  const out = {};
  for (const id in GAUGES) out[id] = (GAUGES[id].angle(v) || 0) * DEG;
  const turn = 2 * Math.PI, frac = (x, m) => (((x % m) + m) % m) / m * turn, h = v.altitude ?? 0, t = (v.clock ?? 0) / 3600;
  return Object.assign(out, { alt10k: frac(h, 1e5), alt1000: frac(h, 1e4), alt100: frac(h, 1e3), hour: frac(t, 12), minute: frac(t, 1),
    pitch: (v.pitch ?? 0) * DEG, bank: (v.bank ?? 0) * DEG, heading: (v.heading ?? 0) * DEG });
}

/** SR71_PANEL's rows here: [id, x, y, diameter, cell, where]. The two big instruments, a few pixels smaller and further
 *  apart than WebGL's flat discs: with modelled bezels they stood through each other. */
const ROWS = SR71_PANEL.map((r) => (r[0] === "adi" ? ["adi", 750, 680, 208, ...r.slice(4)] : r[0] === "hsi" ? ["hsi", 750, 915, 205, ...r.slice(4)] : r));

// ---- Geometry ---------------------------------------------------------------------------------------------------------
// Metres a pixel of Figure 1-12: its attitude indicator, 235 px there, is a 5 in instrument [D] (WebGL's panel is drawn at 0.60 mm,
// which would stand through the skin here). The panel's lean is web/aircraft/cockpit.js sr71Cockpit's.
const K = 5 * 0.0254 / 235, TILT = 15 * DEG;
/** The panel's frame: x to the right, y up the panel, z towards the pilot; its origin the figure's (750, 330), 0.64 m ahead
 *  of the eye and 0.165 m under it. */
export const PANEL = { o: add(EYE, [0.64, -0.165, 0]), x: [0, 0, 1], y: [Math.sin(TILT), Math.cos(TILT), 0], z: [-Math.cos(TILT), Math.sin(TILT), 0] };
const at = (fx, fy) => [(fx - 750) * K, (330 - fy) * K];
const OUTLINE = [[165, 1305], [1330, 1305], [1330, 600], [1090, 535], [900, 330], [560, 330], [440, 480], [440, 590], [300, 600], [165, 660]];
/** A side panel (Figure 1-13), from the main panel's edge aft along the wall. side: 1 right, -1 left. Its frame: x to the
 *  reader's right, y up, z towards the pilot; origin its top edge at the main panel. */
const sidePanel = (side) => {
  const top = add(PANEL.o, add(mul(PANEL.x, side * 0.318), mul(PANEL.y, at(0, 640)[1])));
  const aft = unit([-0.27, 0, side * 0.085]), x = mul(aft, side);
  return { o: top, x, y: [0, 1, 0], z: cross(x, [0, 1, 0]), aft: side };
};
const CONSOLE = { y: EYE[1] - 0.545, x0: EYE[0] + 0.40, x1: EYE[0] - 0.45, z0: 0.235, z1: 0.405 };
const FLOOR = EYE[1] - 0.93;

export function generate(model) {
  if (model.detail < 1) return;   // the airframe's lower tiers ride with the top tier's cockpit (render.js)
  const M = (n) => model.mat(n), cells = artLayout(), ONLY = { group: "interior", only: "cockpit" };
  const P = (name, o = {}) => model.part(name, { ...ONLY, ...o });
  const topAt = (s, z) => B(s, skinAt(s, z).top, z);
  const inward = (s, z) => { const e = 2e-3; return unit(cross(sub(topAt(s, z + e), topAt(s, z - e)), sub(topAt(s + e, z), topAt(s - e, z)))); };   // right x aft = down

  // ---- The shell: the inside of the skin and the canopy, 18 mm in, open at the windows and the windscreen's panes.
  const shell = P("ckShell"), DEEP = 0.018, HALF = 0.45, w = COCKPITS.pilot.window;
  const lined = (s, z) => add(topAt(s, z), mul(inward(s, z), DEEP));
  const us = merge([linspace(S(284), S(372), 130), [w.s0, w.s1]], 1e-4), vs = linspace(-HALF, HALF, 64);
  const open = (s, z) => Math.max(sdWindow("pilot", s, Math.abs(z)), sdWindscreen(s, Math.abs(z))) - 0.004;
  // aft x right points up and out: flipped, the liner faces the pilot.
  const r = shell.surface(lined, us, vs, { mat: M("ckLiner"), flip: true, clip: (s, z) => -open(s, z) });
  for (const loop of r.loops) shell.rim(loop, [[0, 0], [0.001, -0.001], [0.0015, -(DEEP - 0.004)]], { mat: M("ckBlack") });
  // The walls down to the floor, the floor, and the plates ahead of the pedals and behind the seat.
  const lo = S(284), hi = S(372);
  for (const sd of [-1, 1]) shell.surface((s, t) => { const q = lined(s, sd * HALF); return [q[0], q[1] + (FLOOR - q[1]) * t, q[2]]; }, linspace(lo, hi, 20), linspace(0, 1, 6), { mat: M("ckLiner"), flip: sd > 0 });
  const X = (s) => B(s, 0, 0)[0], zw = Math.abs(lined(S(330), HALF)[2]);
  shell.polygon([[X(lo), FLOOR, -zw], [X(hi), FLOOR, -zw], [X(hi), FLOOR, zw], [X(lo), FLOOR, zw]].reverse(), [0, 1, 0], M("ckGlare"));
  for (const [s, n] of [[S(291), -1], [S(371), 1]]) {
    const arc = linspace(-HALF, HALF, 24).map((z) => { const q = lined(s, z); return [X(s), q[1], q[2]]; }), ring = [...arc, [X(s), FLOOR, zw], [X(s), FLOOR, -zw]];
    shell.polygon(n > 0 ? ring.reverse() : ring, [n, 0, 0], M(n > 0 ? "ckLiner" : "ckBlack"));
  }
  // The canopy's front bow and the sill rails: what the pilot sees as the frame.
  const frame = P("ckFrame");
  frame.tube(linspace(-0.40, 0.40, 28).map((z) => add(topAt(S(315.2), z), mul(inward(S(315.2), z), 0.034))), [0.016, 0.020], { segs: 10, mat: M("ckLiner") });
  for (const sd of [-1, 1]) frame.tube(linspace(S(316), S(370), 16).map((s) => add(topAt(s, sd * 0.405), mul(inward(s, sd * 0.405), 0.036))), [0.014, 0.022], { segs: 10, mat: M("ckLiner") });

  // ---- The panel, its glareshield and the two side panels.
  const panel = P("ckPanelPlate");
  // A plate with one hole, the attitude ball's; the other instruments stand on it.
  const outline = OUTLINE.map(([x, y]) => at(x, y)), adi = ROWS.find((p) => p[0] === "adi"), adiR = adi[3] * K / 2, hole = { c: at(adi[1], adi[2]), r: 0.76 * adiR };
  panel.prism(outline, { frame: PANEL, z0: -0.04, z1: 0, mat: M("ckPanel"), top: false });
  const near = (c) => linspace(c - hole.r * 1.1, c + hole.r * 1.1, 24), span = (k) => [Math.min(...outline.map((q) => q[k])), Math.max(...outline.map((q) => q[k]))];
  panel.within(PANEL, (p) => {
    p.surface((x, y) => [x, y, 0], merge([linspace(...span(0), 24), outline.map((q) => q[0]), near(hole.c[0])], 1e-3), merge([linspace(...span(1), 20), outline.map((q) => q[1]), near(hole.c[1])], 1e-3),
      { mat: M("ckPanel"), clip: (x, y) => Math.min(-sdPolygon(x, y, outline) + 1e-5, Math.hypot(x - hole.c[0], y - hole.c[1]) - hole.r) });
    p.lathe([[hole.r, 0], [hole.r, -0.04]], { origin: [...hole.c, 0], axis: [0, 0, 1], segs: 40, mat: M("ckBlack") });
  });
  const inPanel = (x, y, z) => add(PANEL.o, add(mul(PANEL.x, x), add(mul(PANEL.y, y), mul(PANEL.z, z))));
  // The shield: from a rolled lip over the panel's top edge, forward and down to the windscreen's sill.
  const edge = [[150, 668], [300, 598], [440, 586], [441, 478], [560, 324], [903, 324], [1092, 529], [1345, 596]].map(([x, y]) => at(x, y));
  const run = [0]; for (let k = 1; k < edge.length; k++) run.push(run[k - 1] + Math.hypot(edge[k][0] - edge[k - 1][0], edge[k][1] - edge[k - 1][1]));
  const along = (u) => { const d = u * run[run.length - 1]; let k = 0; while (k + 2 < run.length && run[k + 1] < d) k++; const t = (d - run[k]) / (run[k + 1] - run[k]); return [edge[k][0] + (edge[k + 1][0] - edge[k][0]) * t, edge[k][1] + (edge[k + 1][1] - edge[k][1]) * t]; };
  const sS = S(290), sillY = skinAt(sS, 0).top - 0.04, shield = (u, v) => {
    const [ex, ey] = along(u), a = inPanel(ex, ey + 0.010, 0.045);
    if (v < 0) { const q = -v; return add(a, add(mul(PANEL.y, -0.016 * q), mul(PANEL.z, 0.006 * Math.sin(q * Math.PI)))); }   // the lip's turn-down
    // Forward it keeps under the skin: as wide as the skin is at its height, less 25 mm.
    const x = a[0] + (B(sS, 0, 0)[0] - a[0]) * v, y = a[1] + (sillY - a[1]) * v - 0.05 * Math.abs(a[2]) * v, st = B(0, 0, 0)[0] - x;
    let lo = 0, hi = 0.45; for (let k = 0; k < 14; k++) { const m = (lo + hi) / 2; if (skinAt(st, m).top - 0.025 > y) lo = m; else hi = m; }
    return [x, y, a[2] * Math.min(1, lo / 0.325)];
  };
  const eu = merge([linspace(0, 1, 60), run.map((d) => d / run[run.length - 1])], 1e-4);
  P("ckShield").surface(shield, eu, [-1, -0.66, -0.33, 0, 0.05, 0.15, 0.3, 0.45, 0.6, 0.75, 0.88, 1], { mat: M("ckGlare"), double: true });
  const sides = [-1, 1].map((sd) => sidePanel(sd));
  for (const f of sides) panel.prism((f.aft > 0 ? [[0, -0.40], [0.27, -0.40], [0.27, -0.215], [0, 0]] : [[-0.27, -0.40], [0, -0.40], [0, 0], [-0.27, -0.215]]), { frame: f, z0: -0.03, z1: 0, bevel: 0.003, mat: M("ckPanel") });

  // ---- The instruments.
  const bezels = P("ckBezels"), faces = P("ckFaces");
  const uvOf = (c, x, y) => [(c.x + (0.5 + x * 0.5) * c.w) / ATLAS.W, (c.y + (0.5 - y * 0.5) * c.h) / ATLAS.H, 1, 1];
  /** A printed disc of radius r (m) in frame f at height z, showing `part` of its cell's half width. */
  const disc = (part, f, r, z, cell, share = 1) => part.within(f, () => {
    const c = part.v([0, 0, z], [0, 0, 1], M("ckFace"), uvOf(cell, 0, 0)), n = 40;
    const ring = circle(1, n).map(([x, y]) => part.v([x * r, y * r, z], [0, 0, 1], M("ckFace"), uvOf(cell, x * share, y * share)));
    for (let k = 0; k < n; k++) part.tri(c, ring[k], ring[(k + 1) % n]);
  });
  const ring = (f, r) => bezels.lathe([[r * 1.13, -0.002], [r * 1.13, 0.006], [r * 1.10, 0.0085], [r * 1.03, 0.0088], [r * 1.0, 0.007], [r * 0.985, 0.0006]], { origin: f.o, axis: f.z, ref: f.x, segs: 36, mat: M("ckBezel") });
  /** A part turned clockwise, as the pilot sees it, by state.dial[key]. */
  const moving = (name, f, key, extra = null) => P(name, { anim: extra ?? { hinge: { point: f.o, axis: mul(f.z, -1) }, input: "dial." + key } });
  const pointer = (name, f, r, key, o = {}) => moving(name, f, key).within(f, (p) => {
    const L = r * (o.len ?? 0.8), t = r * (o.tail ?? 0.2), hw = r * (o.width ?? 0.075) / 2, z = o.z ?? 0.003;
    p.prism([[-hw, -t], [hw, -t], [hw, L * 0.62], [0, L], [-hw, L * 0.62]], { z0: z, z1: z + 0.0006, bevel: 0.0001, mat: M("ckNeedle") });
    if (o.hub !== false) p.prism(circle(r * 0.09, 16), { z0: z, z1: z + 0.0012, bevel: 0.0003, mat: M("ckBezel"), smoothOutline: true });
  });
  const frameAt = (f, x, y) => ({ ...f, o: add(f.o, add(mul(f.x, x), mul(f.y, y))) });
  /** The attitude indicator: its printed ring about the hole, and in the hole a ball that pitch turns about the panel's
   *  lateral axis, then bank about the line of sight, anticlockwise for a right bank. */
  const attitude = (f, r) => {
    const cell = cells.adi, n = 40, at2 = (q, k) => { const a = 2 * Math.PI * k / n; return [q * Math.cos(a), q * Math.sin(a)]; };
    faces.within(f, (p) => {
      const rows = [0.75, 0.99].map((q) => Array.from({ length: n + 1 }, (_, k) => { const [x, y] = at2(q, k); return p.v([x * r, y * r, 0.0008], [0, 0, 1], M("ckFace"), uvOf(cell, x * 0.945, y * 0.945)); }));
      for (let k = 0; k < n; k++) p.quad(rows[0][k], rows[1][k], rows[1][k + 1], rows[0][k + 1]);
    });
    const rb = r * 0.80, c = add(f.o, mul(f.z, 0.0045 - rb)), b = cells.adiBall;
    P("ckBall", { anim: [{ hinge: { point: c, axis: f.x }, input: "dial.pitch" }, { hinge: { point: c, axis: f.z }, input: "dial.bank" }] })
      .surface((lon, lat) => add(c, add(mul(f.x, rb * Math.cos(lat) * Math.sin(lon)), add(mul(f.y, rb * Math.sin(lat)), mul(f.z, rb * Math.cos(lat) * Math.cos(lon))))),
        linspace(-Math.PI, Math.PI, 64), linspace(-Math.PI / 2, Math.PI / 2, 32), { mat: M("ckFace"), uv: (lon, lat) => [(b.x + (0.5 + lon / (2 * Math.PI)) * b.w) / ATLAS.W, (b.y + (0.5 - lat / Math.PI) * b.h) / ATLAS.H] });
    P("ckMarks").within(f, (p) => {
      const Z = { z0: 0.0060, z1: 0.0066, mat: M("ckYellow") };
      for (const sd of [-1, 1]) p.prism((sd > 0 ? [[0.16, -0.02], [0.52, -0.02], [0.52, 0.02], [0.16, 0.02]] : [[-0.52, -0.02], [-0.16, -0.02], [-0.16, 0.02], [-0.52, 0.02]]).map(([a, d]) => [a * r, d * r]), Z);
      p.prism(circle(r * 0.035, 12), Z);
    });
  };
  const round = (id, f, r) => {
    ring(f, r);
    if (id === "adi") return attitude(f, r);
    disc(faces, f, r * 0.99, 0.0008, cells[id], 0.985 * 0.95);
    if (id === "altimeter") {
      pointer("ckAlt10k", f, r, "alt10k", { len: 0.86, tail: 0, width: 0.03, z: 0.002, hub: false });
      pointer("ckAlt1000", f, r, "alt1000", { len: 0.52, tail: 0.1, width: 0.13, z: 0.0032, hub: false });
      pointer("ckAlt100", f, r, "alt100", { z: 0.0044 });
    } else if (id === "clock") {
      pointer("ckHour", f, r, "hour", { len: 0.5, tail: 0.1, z: 0.002, hub: false }); pointer("ckMinute", f, r, "minute", { width: 0.05, z: 0.0032 });
    } else if (id === "hsi") {
      disc(moving("ckHsiCard", f, "heading", { hinge: { point: f.o, axis: f.z }, input: "dial.heading" }), f, r * 0.78, 0.0018, cells.hsiCard, 0.97);
      P("ckMarks").within(f, (p) => {
        const Z = { z0: 0.0030, z1: 0.0036, mat: M("ckYellow") }, R = r * 0.78;
        p.prism([[-0.045 * r, 0.70 * R], [0.045 * r, 0.70 * R], [0, 0.95 * R]], Z);                                             // the course arrow, on the heading
        p.prism([[-0.012 * r, -0.70 * R], [0.012 * r, -0.70 * R], [0.012 * r, 0.70 * R], [-0.012 * r, 0.70 * R]], Z);
        const W = { ...Z, z0: 0.0038, z1: 0.0044, mat: M("ckNeedle") };                                                        // the aircraft
        for (const [x, y, hx, hy] of [[0, 0.01, 0.012, 0.13], [0, 0.03, 0.15, 0.014], [0, -0.09, 0.06, 0.012]]) p.prism([[x - hx, y - hy], [x + hx, y - hy], [x + hx, y + hy], [x - hx, y + hy]].map(([a, b]) => [a * r, b * r]), W);
      });
    } else pointer("ckN_" + id, f, r, id);
  };
  for (const [id, fx, fy, d, , where] of ROWS) {
    if (where === "side") continue;
    const [x, y] = at(fx, fy), f = frameAt(PANEL, x, y), rr = d * K / 2;
    if (id !== "tdi") { round(id, f, rr); continue; }
    const h = rr * 0.95, c = cells.tdi;
    faces.within(f, (p) => { const q = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => p.v([a * h, b * h, 0.004], [0, 0, 1], M("ckFace"), uvOf(c, a, b))); p.quad(...q); });
    for (const [cx, cy, hx, hy] of [[0, 1.04, 1.08, 0.05], [0, -1.04, 1.08, 0.05], [1.04, 0, 0.05, 1.08], [-1.04, 0, 0.05, 1.08]]) bezels.rbox([cx * h, cy * h, 0.004], [hx * h, hy * h, 0.005], 0.0015, { frame: f, mat: M("ckBezel"), segs: 2 });
  }
  const right = sides[1], left = sides[0];
  round("fuel", frameAt(right, 0.082, -0.150), 0.050);
  round("cg", frameAt(right, 0.082, -0.262), 0.0375);

  // ---- Switches, knobs, screws (one still part), the gear's handle, the stick, the throttles.
  const bits = P("ckBits");
  const toggle = (f, x, y, up = true) => { const q = frameAt(f, x, y); bits.lathe([[0.0055, 0], [0.0055, 0.003], [0.0035, 0.0034], [0.0035, 0.005]], { origin: q.o, axis: q.z, segs: 10, mat: M("ckSteel") });
    const a = add(q.o, mul(q.z, 0.004)), b = add(q.o, add(mul(q.z, 0.017), mul(q.y, up ? 0.007 : -0.007))); bits.tube([a, b], [0.0014, 0.0014], { segs: 8, mat: M("ckSteel"), caps: "round" }); };
  const knob = (f, x, y, kr = 0.010) => { const q = frameAt(f, x, y); bits.lathe([[kr * 1.25, 0], [kr * 1.25, 0.003], [kr, 0.0035], [kr * 0.92, 0.014], [kr * 0.8, 0.0155], [0, 0.0155]], { origin: q.o, axis: q.z, segs: 18, mat: M("ckBlack") });
    bits.within(q, (p) => p.prism([[-0.0008, 0.2 * kr], [0.0008, 0.2 * kr], [0.0008, 0.9 * kr], [-0.0008, 0.9 * kr]], { z0: 0.0155, z1: 0.016, mat: M("ckNeedle") })); };
  const screw = (f, x, y) => { const q = frameAt(f, x, y); bits.lathe([[0.004, 0], [0.0036, 0.0011], [0, 0.0014]], { origin: q.o, axis: q.z, segs: 10, mat: M("ckSteel") }); };
  for (const [x, y] of [[185, 690], [185, 1285], [1310, 1285], [1310, 625], [590, 350], [870, 350], [700, 1285], [900, 1285]]) screw(PANEL, ...at(x, y));
  for (let k = 0; k < 6; k++) toggle(PANEL, ...at(690 + k * 42, 1090), k % 3 !== 1);
  for (let k = 0; k < 6; k++) toggle(PANEL, ...at(690 + k * 42, 1150), k % 4 !== 2);
  for (const [x, y] of [[720, 1220], [800, 1220], [880, 1220], [240, 1040], [340, 1040], [240, 790]]) knob(PANEL, ...at(x, y));
  for (let k = 0; k < 4; k++) { toggle(left, -0.06 - k * 0.045, -0.29); toggle(left, -0.06 - k * 0.045, -0.35, k % 2); toggle(right, 0.06 + k * 0.045, -0.35, k !== 2); }
  for (const f of sides) for (const [x, y] of [[0.012, -0.03], [0.255, -0.235], [0.012, -0.385], [0.255, -0.385]]) screw(f, x * f.aft, y);
  // The landing gear's handle, on the left side panel: a bar with a wheel-shaped knob, down with the gear.
  const gh = frameAt(left, -0.085, -0.165);
  P("ckGearHandle", { anim: { hinge: { point: gh.o, axis: gh.x }, input: "gear", map: [[0, -0.5], [1, 0.5]] } }).within(gh, (p) => {
    p.tube([[0, 0, 0], [0, 0, 0.055]], [0.004, 0.004], { segs: 10, mat: M("ckSteel") });
    p.lathe([[0.006, -0.007], [0.015, -0.007], [0.018, -0.003], [0.018, 0.003], [0.015, 0.007], [0.006, 0.007]], { origin: [0, 0, 0.066], axis: [1, 0, 0], segs: 20, mat: M("ckRed") });
    p.lathe([[0.006, 0.0068], [0.0, 0.0072]], { origin: [0, 0, 0.066], axis: [1, 0, 0], segs: 14, mat: M("ckBlack") }); p.lathe([[0.0, -0.0072], [0.006, -0.0068]], { origin: [0, 0, 0.066], axis: [1, 0, 0], segs: 14, mat: M("ckBlack") });
  });
  // Consoles: boxes along the walls, each with panels of knobs and switches.
  const consoles = P("ckConsoles"), cx = (CONSOLE.x0 + CONSOLE.x1) / 2, cz = (CONSOLE.z0 + CONSOLE.z1) / 2;
  for (const sd of [-1, 1]) {
    consoles.rbox([cx, CONSOLE.y - 0.12, sd * cz], [(CONSOLE.x0 - CONSOLE.x1) / 2, 0.12, (CONSOLE.z1 - CONSOLE.z0) / 2], 0.006, { mat: M("ckPanel") });
    const top = { o: [CONSOLE.x0, CONSOLE.y, sd * cz], x: [0, 0, 1], y: [1, 0, 0], z: [0, 1, 0] };
    for (let k = 0; k < 6; k++) {
      const y = -0.09 - k * 0.145;
      consoles.prism([[-0.083, y - 0.066], [0.083, y - 0.066], [0.083, y + 0.066], [-0.083, y + 0.066]], { frame: top, z0: 0, z1: 0.003, bevel: 0.001, mat: M("ckBezel") });
      if (sd < 0 && k < 2) continue;   // the throttles' quadrant
      const f = frameAt(top, 0, 0); f.o = add(f.o, [0, 0.003, 0]);
      if (k % 2) for (let j = 0; j < 4; j++) { toggle(f, -0.057 + j * 0.038, y + 0.028, j % 2); toggle(f, -0.057 + j * 0.038, y - 0.028); }
      else for (let j = 0; j < 3; j++) knob(f, -0.05 + j * 0.05, y, j === 1 ? 0.014 : 0.010);
      for (const a of [-1, 1]) for (const b of [-1, 1]) screw(f, a * 0.076, y + b * 0.059);
    }
  }
  // The throttles, left hand: two levers on one quadrant, forward with power.
  const tx = CONSOLE.x0 - 0.17, tq = [tx, CONSOLE.y - 0.06, -cz];
  P("ckThrottles", { anim: { hinge: { point: tq, axis: [0, 0, 1] }, input: "controls.throttle", gain: -0.85, offset: 0.42 } });
  const th = model.part("ckThrottles");
  for (const k of [-1, 1]) {
    const z = -cz + k * 0.021;
    th.rbox([tx, CONSOLE.y + 0.020, z], [0.006, 0.085, 0.004], 0.002, { mat: M("ckSteel"), segs: 2 });
    th.rbox([tx, CONSOLE.y + 0.125, z], [0.018, 0.028, 0.015], 0.009, { mat: M("ckBlack"), segs: 4 });
  }
  // The stick, between the knees: back for nose up, right for right bank.
  const sb = [EYE[0] + 0.36, FLOOR + 0.02, 0], sg = [EYE[0] + 0.29, EYE[1] - 0.47, 0];
  const stick = P("ckStick", { anim: [{ hinge: { point: sb, axis: [0, 0, 1] }, input: "controls.pitch", gain: 0.16 }, { hinge: { point: sb, axis: [1, 0, 0] }, input: "controls.roll", gain: 0.16 }] });
  stick.tube([sb, lerp(sb, [sg[0] + 0.05, sg[1] - 0.12, 0], 0.6), [sg[0] + 0.02, sg[1] - 0.07, 0], sg], (t) => 0.014 - 0.002 * t, { segs: 14, mat: M("ckSteel") });
  const gripUp = unit([-0.18, 1, 0]);
  stick.tube(linspace(0, 1, 8).map((t) => add(sg, mul(gripUp, -0.01 + 0.115 * t))), (t) => [0.017 + 0.004 * Math.sin(t * 7), 0.021 + 0.004 * Math.sin(t * 7 + 0.6)], { segs: 18, mat: M("ckBlack"), caps: "round" });
  stick.rbox(add(sg, mul(gripUp, 0.118)), [0.024, 0.014, 0.022], 0.009, { mat: M("ckBlack"), segs: 4 });
  stick.lathe([[0.006, 0], [0.0055, 0.004], [0, 0.0052]], { origin: add(sg, add(mul(gripUp, 0.112), [-0.024, 0, 0.008])), axis: [-1, 0.2, 0], segs: 12, mat: M("ckRed") });
  // The seat: its head box behind the helmet, and the pan's front under the knees.
  const seat = P("ckSeat");
  seat.rbox([EYE[0] - 0.33, EYE[1] - 0.05, 0], [0.05, 0.13, 0.16], 0.03, { mat: M("ckSeat"), segs: 4 });
  seat.rbox([EYE[0] - 0.36, EYE[1] - 0.48, 0], [0.05, 0.30, 0.21], 0.03, { mat: M("ckSeat"), segs: 4 });
  seat.rbox([EYE[0] - 0.08, EYE[1] - 0.80, 0], [0.26, 0.06, 0.21], 0.03, { mat: M("ckSeat"), segs: 4 });
  // Rudder pedals.
  for (const sd of [-1, 1]) P("ckPedal" + (sd < 0 ? "L" : "R"), { anim: { slide: { axis: [1, 0, 0] }, input: "controls.yaw", gain: sd * 0.05 } }).rbox([EYE[0] + 0.93, FLOOR + 0.16, sd * 0.15], [0.012, 0.07, 0.055], 0.008, { mat: M("ckSteel"), segs: 2 });
}

/** Panel lamps (render.js defaultLamps, red at night): two floods under the glareshield and one over each console. */
export function lights() {
  return { panelFlood: [[0.36, 0.02, -0.26], [0.36, 0.02, 0.26], [-0.02, 0.05, -0.33], [-0.02, 0.05, 0.33]].map((d) => ({ position: add(EYE, d), candela: 0.10 })) };
}
/** The box the cabin's lamps light and are kept to (B, lines' frame): [min, max]. */
export const BOX = [[EYE[0] - 0.80, FLOOR - 0.02, -0.47], [EYE[0] + 1.32, EYE[1] + 0.20, 0.47]];
