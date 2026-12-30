// What is printed in the SR-71's cockpit: every dial face, the attitude balls and the compass card, and the panels
// themselves, with their lettering, lines and wear, drawn into the aircraft's one art atlas under its markings (livery.js).
// Where each word, line and hole stands is measured (web/aircraft/sr71-976.js); all of it is drawn in code, no
// photograph's pixels. The wear (paint worn from edges, dust, scratches) is of the photographed KIND, not traced: seeded.
import { hash } from "../geom/kernel.js";
import * as D from "../../../../aircraft/sr71-976.js";
import { SR71_PANEL, FACES, LIVE, KEYS, GAUGES, PANEL_976, SHIFT, drawCard, drawStandby } from "../../../../aircraft/sr71-faces.js";
import { TOOLKIT, PALETTES } from "../../../../panel.js";
import { engrave } from "../../../../aircraft/gothic.js";
import { ATLAS } from "./livery.js";

const { tick, arc, roundRect, RAD } = TOOLKIT, label = engrave;
/** The printed panels: the part of each plane drawn (mm on the plane: x right, y down) and pixels a millimetre. */
export const PRINTS = {
  M: { box: [-263, -134, 284, 284], k: 3 }, L: { box: [-263, -18, -14, 329], k: 3 }, R: { box: [36, -16, 282, 304], k: 3 }, P: { box: [-107, 210, 120, 502], k: 3 },
  RC: { box: [292, -428, 442, 330], k: 2.5 }, LC: { box: [-406, -206, -256, 435], k: 2.5 }, RO: { plane: "RC", box: [440, -430, 526, -48], k: 2.5 }, LO: { plane: "LC", box: [-522, -205, -399, 232], k: 2.5 },
  S: { box: [-111, -116, -51, -53], k: 4 }, B: { box: [-262, -148, -80, -82], k: 3 }, X: { box: [-328, -348, -230, -198], k: 3 }, Q: { box: [284, -446, 376, -378], k: 3 }, hsi: { box: [-63, -50, 63, 58], k: 4 },
};
const cellSize = (id) => { const g = PANEL_976[id]; return Math.round(Math.max(g.w, g.h) * 4 / 8) * 8; };   // 4 px a millimetre
let layout = null;
/** Cells (atlas pixels): the balls and the card, a face for each instrument, the panels, the T handles. Pure, so the
 *  worker's texture coordinates and the page's drawing agree. */
export function artLayout() {
  if (layout) return layout;
  const cells = {}, y0 = ATLAS.marks + 128; let x = 0, y = y0, row = 0;
  const put = (id, w, h) => { if (x + w > ATLAS.W) { x = 0; y += row; row = 0; } cells[id] = { x, y, w, h }; x += w; row = Math.max(row, h); };
  put("adiBall", 1024, 512); put("hsiCard", 512, 512); put("stbyBall", 512, 512); x = 0; y += row; row = 0;
  for (const id of SR71_PANEL.map((r) => r[0]).sort((a, b) => cellSize(b) - cellSize(a) || (a < b ? -1 : 1))) put(id, cellSize(id), cellSize(id));
  const print = (id, X, Y) => { const p = PRINTS[id], w = Math.ceil((p.box[2] - p.box[0]) * p.k), h = Math.ceil((p.box[3] - p.box[1]) * p.k); cells["print" + id] = { x: X, y: Y, w, h }; return [X + w, Y + h]; };
  const top = y + row, [m1, mb] = print("M", 0, top), [, rb] = print("RC", m1 + 8, top), [l1, lb] = print("L", 0, mb + 8), [r1] = print("R", l1 + 8, mb + 8);
  void r1; const p0 = Math.max(lb, rb) + 8, [p1] = print("P", 0, p0), [lc1] = print("LC", p1 + 8, p0), [lo1] = print("LO", lc1 + 8, p0), [ro1] = print("RO", lo1 + 8, p0), [, bb] = print("X", ro1 + 8, p0);
  const [, sb] = print("S", ro1 + 8, bb + 8), [, eb] = print("Q", ro1 + 8, sb + 8); print("B", 0, p0 + 884); print("hsi", 0, p0 + 1092);
  ["drag", "surf", "gear", "canopy"].forEach((id, k) => { cells["tee" + id] = { x: ro1 + 8, y: eb + 8 + k * 56, w: 256, h: 48 }; });
  const end = Math.max(...Object.values(cells).map((c) => c.y + c.h));
  if (end > ATLAS.H) throw new Error(`sr71 cockpit art: ${end} px past the atlas's ${ATLAS.H}`);
  return layout = cells;
}
/** Texture coordinates of a point of a printed panel (mm). */
export const printUV = (id, x, y) => { const c = artLayout()["print" + id], p = PRINTS[id]; return [(c.x + (x - p.box[0]) * p.k) / ATLAS.W, (c.y + (y - p.box[1]) * p.k) / ATLAS.H, 1, 1]; };

/** A dial's printing about its rim's centre, in radii. */
export const shiftOf = (id) => { const s = SHIFT[id], r = PANEL_976[id].d / 2; return s ? [s[0] / r, s[1] / r] : [0, 0]; };
const drumsAt = (x, id, r, v) => { const [u, w] = shiftOf(id); x.save(); x.translate(u * r, w * r); GAUGES[id].drums(x, r, v); x.restore(); };
const INK = "#e9e6dc", PLATE = "#2c2b2a";
const rnd = (seed, k) => hash(seed, k);
/** One printed panel: its paint, wear, then lines, rings, words. */
function drawPrint(x, id) {
  const p = PRINTS[id], plane = p.plane ?? id, c = artLayout()["print" + id], k = p.k, [bx0, by0, bx1, by1] = p.box, seed = id.charCodeAt(0) * 131 + id.length, on = (u, v) => u > bx0 - 4 && u < bx1 + 4 && v > by0 - 4 && v < by1 + 4;
  x.save(); x.beginPath(); x.rect(c.x, c.y, c.w, c.h); x.clip(); x.translate(c.x - bx0 * k, c.y - by0 * k); x.scale(k, k);
  x.fillStyle = PLATE; x.fillRect(bx0, by0, bx1 - bx0, by1 - by0);
  // Dust and rubbed paint: soft lighter patches, then fine scratches, heavier on the consoles (elbows and maps).
  const area = (bx1 - bx0) * (by1 - by0), worn = "LC RC RO LO".includes(id) ? 2.4 : 1;
  for (let n = 0; n < area / 700; n++) { const u = bx0 + rnd(seed, n * 4) * (bx1 - bx0), v = by0 + rnd(seed, n * 4 + 1) * (by1 - by0), r = 4 + 16 * rnd(seed, n * 4 + 2), g = x.createRadialGradient(u, v, 0, u, v, r); g.addColorStop(0, `rgba(120,116,104,${0.035 * worn})`); g.addColorStop(1, "rgba(120,116,104,0)"); x.fillStyle = g; x.fillRect(u - r, v - r, 2 * r, 2 * r); }
  x.lineCap = "round";
  for (let n = 0; n < area / 500 * worn; n++) { const u = bx0 + rnd(seed, 9000 + n * 5) * (bx1 - bx0), v = by0 + rnd(seed, 9001 + n * 5) * (by1 - by0), a = rnd(seed, 9002 + n * 5) * 3.14, l = 1 + 7 * rnd(seed, 9003 + n * 5) ** 3; x.strokeStyle = `rgba(165,160,146,${0.05 + 0.2 * rnd(seed, 9004 + n * 5) ** 2})`; x.lineWidth = 0.15; x.beginPath(); x.moveTo(u, v); x.lineTo(u + l * Math.cos(a), v + l * Math.sin(a)); x.stroke(); }
  if (D.PLATES[id]) {   // the edge's paint, worn through in places
    const q = D.PLATES[id]; x.lineWidth = 0.7;
    for (let e = 0; e < q.length; e++) { const a = q[e], b = q[(e + 1) % q.length], L = Math.hypot(b[0] - a[0], b[1] - a[1]); for (let s = 0; s < L; s += 6) if (rnd(seed, 77 + e * 100 + s) > 0.55) { const t0 = s / L, t1 = Math.min(1, (s + 7 * rnd(seed, 78 + e * 100 + s)) / L); x.strokeStyle = `rgba(150,146,134,${0.2 + 0.4 * rnd(seed, 79 + e * 100 + s)})`; x.beginPath(); x.moveTo(a[0] + (b[0] - a[0]) * t0, a[1] + (b[1] - a[1]) * t0); x.lineTo(a[0] + (b[0] - a[0]) * t1, a[1] + (b[1] - a[1]) * t1); x.stroke(); } }
  }
  if (id === "P") {   // the annunciator column: unlit legends, dark olive between black bars
    const col = [-61.5, 222, 72, 426], n = 17, h = (col[3] - col[1]) / n; x.fillStyle = "#0b0b0b"; x.fillRect(col[0], col[1], col[2] - col[0], col[3] - col[1]);
    for (let r = 0; r < n; r++) for (const s of [0, 1]) { const u = col[0] + 1 + s * (col[2] - col[0]) / 2, w = (col[2] - col[0]) / 2 - 2, g = x.createLinearGradient(0, col[1] + r * h, 0, col[1] + r * h + h); g.addColorStop(0, "#4a493f"); g.addColorStop(1, "#33322b"); x.fillStyle = g; x.fillRect(u, col[1] + r * h + 0.8, w, h - 1.6); }
  }
  if (id === "RC" || id === "LC") { x.strokeStyle = "#0c0c0c"; x.lineWidth = 0.9; for (const j of D.CONSOLES[id].joints) { x.beginPath(); x.moveTo(bx0, j); x.lineTo(bx1, j); x.stroke(); } }
  if (id === "LC") { const g = x.createLinearGradient(0, 200, 0, 435); g.addColorStop(0, "rgba(150,140,118,0.08)"); g.addColorStop(1, "rgba(150,140,118,0.30)"); x.fillStyle = g; x.fillRect(bx0, 208, bx1 - bx0, by1 - 208); }   // the aft breaker panels, rubbed pale
  if (id === "R") { const [u, v] = [57.5, 8]; x.fillStyle = "#d9d8d2"; x.beginPath(); x.arc(u, v, 17, 0, 7); x.fill(); for (let k = 0; k < 4; k++) label(x, "J A C F"[k * 2] + "   600", u, v - 8 + k * 5.4, 3.4, "#34332f", 600); }   // the correction card: its figures are not legible
  if (id === "hsi") {   // the black glass behind the case's cut-off window: the two counters, the fixed marks; and the knobs' caps
    x.fillStyle = "#0e0f10"; x.fillRect(bx0, by0, bx1 - bx0, 90);
    x.fillStyle = "#050505"; x.fillRect(38.5, -32.6, 15, 6.4); label(x, "069", 46, -29.4, 6.2, INK, 700, 0.42); label(x, "COURSE", 46, -22.2, 4.0, INK, 600); label(x, "MILES", -50, -21.3, 3.8, "#8d8a80", 600);
    x.fillStyle = "#1b1b1a"; x.fillRect(-45.5, -33, 6, 9);
    x.fillStyle = INK; for (const a of [-45, 45, 90, 135, -90]) { x.save(); x.rotate(a * RAD); x.fillRect(-0.35, -48.5, 0.7, 3.8); x.restore(); }
    for (const [s, t] of [[-1, "HEADING"], [1, "COURSE"]]) { x.fillStyle = "#121211"; x.beginPath(); x.arc(s * 46, 45.5, 9, 0, 7); x.fill(); x.save(); x.translate(s * 46, 45.5); x.rotate((s < 0 ? 12 : 80) * RAD); label(x, t, 0, -1.9, 3.3, INK, 700, 0.12); label(x, "SET", 0, 2.1, 3.3, INK, 700, 0.12); x.restore(); }
  }
  x.strokeStyle = INK;
  for (const [pl, w, pts] of D.LINES) if (pl === plane && id !== "hsi") { x.lineWidth = Math.max(0.55, w); x.lineCap = "butt"; x.beginPath(); pts.forEach((q, j) => (j ? x.lineTo(...q) : x.moveTo(...q))); x.stroke(); }
  for (const [pl, u, v, r, a, b] of D.RINGS) if (pl === plane) { x.save(); x.translate(u, v); arc(x, r, a, b < a ? b + 360 : b, 0.6, INK); x.restore(); }
  for (const [pl, u, v, t, h, turn] of D.TEXTS) if (pl === plane && on(u, v)) { x.save(); x.translate(u, v); if (turn) x.rotate(turn * RAD); label(x, t, 0, 0, h * 0.78 / 0.72, INK, 600); x.restore(); }
  for (const [pl, u, v, w, h, col, words, ink] of D.BUTTONS) if (pl === plane && on(u, v)) {
    x.fillStyle = { dark: "#171716", red: "#5e0f1c", maroon: "#3a2228", white: "#a7a8a6", black: "#0c0c0b", grey: "#3a3937" }[col] ?? "#171716"; x.fillRect(u - w / 2, v - h / 2, w, h); x.strokeStyle = "#6b6860"; x.lineWidth = 0.35; x.strokeRect(u - w / 2 + 0.6, v - h / 2 + 0.6, w - 1.2, h - 1.2);
    const split = col === "white" && words.length === 2; if (split) { x.fillStyle = "#33342f"; x.fillRect(u - w / 2, v - 0.25, w, 0.5); }
    words.forEach((t, j) => label(x, t, u, v + (j - (words.length - 1) / 2) * h * (split ? 0.48 : 0.32), Math.min(h * (split ? 0.2 : 0.3), w * 1.45 / t.length), ink || INK, 700));
  }
  x.restore();
}
/** The attitude ball's whole surface, longitude across and latitude down: grey-white sky with a short black scale, black
 *  ground crossed by lines that converge on the horizon ahead, CLIMB and DIVE. */
function drawBall(x, c) {
  const kx = c.w / 360, ky = c.h / 180, X = (lon) => c.x + c.w / 2 + lon * kx, Y = (lat) => c.y + c.h / 2 - lat * ky, sky = "#c3c8c1", ink = "#17181a", pale = "#ecebe4";
  x.save(); x.beginPath(); x.rect(c.x, c.y, c.w, c.h); x.clip();
  x.fillStyle = sky; x.fillRect(c.x, c.y, c.w, c.h / 2); x.fillStyle = "#101112"; x.fillRect(c.x, c.y + c.h / 2, c.w, c.h / 2); x.fillStyle = pale; x.fillRect(c.x, c.y + c.h / 2 - 1.5, c.w, 3);
  // Ground lines: great circles through the point ahead on the horizon, and two rows that bow down in the middle [both read off
  // the photograph at the ball's radius of 47 mm].
  x.strokeStyle = "#a9aaa2"; x.lineWidth = 1.7;
  for (const a of [-79, -59, 59, 79]) { x.beginPath(); for (let t = 6; t <= 90; t += 4) { const lat = -Math.asin(Math.sin(t * RAD) * Math.cos(a * RAD)) / RAD, lon = Math.atan2(Math.sin(t * RAD) * Math.sin(a * RAD), Math.cos(t * RAD)) / RAD; if (t === 6) x.moveTo(X(lon), Y(lat)); else x.lineTo(X(lon), Y(lat)); } x.stroke(); }
  for (const [lat, up] of [[-20.4, 4.9], [-41, 5.3]]) { x.beginPath(); for (let lon = -75; lon <= 75; lon += 5) { const y = Y(lat + up * (lon / 55) ** 2); if (lon === -75) x.moveTo(X(lon), y); else x.lineTo(X(lon), y); } x.stroke(); }
  const wide = (t, lon, lat, size, col, gap) => { x.save(); x.translate(X(lon), Y(lat)); x.scale(1 / Math.max(0.2, Math.cos(lat * RAD)), 1); label(x, t, 0, 0, size, col, 600, gap); x.restore(); };
  for (let lat = -85; lat <= 85; lat += 5) { if (!lat) continue; const half = (lat % 30 ? lat % 10 ? 1.3 : 2.4 : 2.6) / Math.max(0.2, Math.cos(lat * RAD)); x.fillStyle = lat > 0 ? ink : pale; x.fillRect(X(-half), Y(lat) - 0.9, 2 * half * kx, 1.8);
    if (!(lat % 30)) for (const s of [-1, 1]) wide(s < 0 ? String(Math.abs(lat) / 10) : "0", s * 7.1 / Math.max(0.2, Math.cos(lat * RAD)), lat, 21, lat > 0 ? ink : pale); }
  wide("CLIMB", 0, 41, 21, ink, 0.62); wide("DIVE", 0, -47, 21, pale, 0.72);
  x.restore();
}
function at(x, t, px, py, size, color) { x.save(); x.translate(px, py); label(x, t, 0, 0, size, color, 700); x.restore(); }
const TEES = { drag: ["DRAG   CHUTE", 0.55], surf: ["SURF LIMIT  RELEASE", 1], gear: ["GEAR  RELEASE", 1], canopy: ["CANOPY  JETTISON", 1] };
/** Draw every printed cell into the atlas's canvas (drawMarkings' own, by index.js through build.js meta.art), at that canvas's scale. */
export function drawArt(canvas) {
  const x = canvas.getContext("2d"), cells = artLayout(), p = PALETTES.day, k = canvas.width / ATLAS.W;
  const cell = (id, f) => { const c = cells[id], r = c.w / 2; x.save(); x.beginPath(); x.rect(c.x, c.y, c.w, c.h); x.clip(); x.translate(c.x + r, c.y + c.h / 2); x.fillStyle = "#121314"; x.fillRect(-r, -r, 2 * r, 2 * r); f(r); x.restore(); };
  x.save(); x.setTransform(k, 0, 0, k, 0, 0);
  drawBall(x, cells.adiBall);
  cell("hsiCard", (r) => drawCard(x, r * 0.985, p));
  cell("stbyBall", (r) => drawStandby(x, r / 1.5, r / 60, 0));   // 60 degrees either way
  for (const [id] of SR71_PANEL) cell(id, (r) => { FACES[id](x, r, p, shiftOf(id)); if (id === "tdi") LIVE.tdi(x, r, p, OFF); else if (GAUGES[id]?.drums) drumsAt(x, id, r, OFF); });
  for (const id of Object.keys(PRINTS)) drawPrint(x, id);
  for (const [id, [text, yellow]] of Object.entries(TEES)) { const c = cells["tee" + id]; x.save(); x.beginPath(); x.rect(c.x, c.y, c.w, c.h); x.clip(); x.fillStyle = "#c9a30e"; x.fillRect(c.x, c.y, c.w, c.h); x.fillStyle = "#141311"; if (yellow < 1) x.fillRect(c.x + c.w * yellow, c.y, c.w, c.h); else for (let k = -2; k < 12; k++) if (k < 1 || k > 6 || id === "canopy") { x.beginPath(); x.moveTo(c.x + k * 30, c.y + c.h); x.lineTo(c.x + k * 30 + 24, c.y); x.lineTo(c.x + k * 30 + 38, c.y); x.lineTo(c.x + k * 30 + 14, c.y + c.h); x.fill(); }
    if (yellow < 1) { at(x, "DRAG", c.x + 68, c.y + 25, 25, "#141311"); at(x, "CHUTE", c.x + 194, c.y + 25, 25, "#d8b21a"); } else { x.fillStyle = "#c9a30e"; x.fillRect(c.x + 34, c.y + 11, c.w - 68, 26); at(x, text, c.x + c.w / 2, c.y + 25, 17, "#141311"); } x.restore(); }
  x.restore();
  return canvas;
}
const OFF = { altitude: 0, sr: { keas: 0, mach: 0, fuel: 0, left: { egt: 0, fuelFlow: 0 }, right: { egt: 0, fuelFlow: 0 } } };

/** The live cells: the triple display and the counters on the exhaust temperature, fuel flow and fuel quantity dials.
 *  update(state, upload) redraws the ones whose figures changed, at most every 100 ms and only in the cockpit (state.dials
 *  is null elsewhere). On the wall clock: a paused or moved flight still ends on the right figures. `scale`: the atlas's (a dial's
 *  cell is whole multiples of 8 pixels, so at any number of eighths it stands on whole pixels). */
export const LIVE_CELLS = ["tdi", "egtL", "egtR", "ffL", "ffR", "fuel"];
export function liveArt(scale = 1) {
  const cells = artLayout(), p = PALETTES.day, items = LIVE_CELLS.map((id) => ({ id, c: cells[id], key: null, canvas: null, face: null })); let next = 0;
  const figures = (id, v) => (id === "tdi" ? KEYS.tdi(v) : KEYS[id](v).split("|").pop());
  return (s, upload) => {
    const now = performance.now(); if (!s.dials || now < next) return;
    let any = false;
    for (const it of items) {
      const k = figures(it.id, s.dials); if (k === it.key) continue;
      it.key = k; any = true;
      const c = it.c, r = c.w / 2;
      it.canvas ??= new OffscreenCanvas(c.w * scale, c.h * scale); const x = it.canvas.getContext("2d");
      x.setTransform(scale, 0, 0, scale, r * scale, r * scale); x.fillStyle = p.face; x.fillRect(-r, -r, c.w, c.h); FACES[it.id](x, r, p, shiftOf(it.id));
      if (it.id === "tdi") LIVE.tdi(x, r, p, s.dials); else drumsAt(x, it.id, r, s.dials);
      upload(it.canvas, c.x * scale, c.y * scale);
    }
    if (any) next = now + 100;
  };
}
void tick; void roundRect;
