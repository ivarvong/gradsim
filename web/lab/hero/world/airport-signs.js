// Airfield guidance signs: a stroke font drawn in code into a distance-field atlas, the sign panels of
// FAA AC 150/5340-18G (Standards for Airport Sign Systems) laid out from text, and where the signs stand, derived from
// the airport's records (holding positions, runway ends and lengths). Pure JS: no GPU, no font file.
//
// Sources:
//   [S] AC 150/5340-18G: sign types and colours (ch. 1: mandatory = white on red; location = yellow on black with a
//       yellow border; direction/destination = black on yellow; runway distance remaining = white on black), the
//       order of a holding-position array (location sign outboard of the mandatory sign), the designator nearer a
//       runway end written on that end's side, sizes and distance from the pavement edge (Table 1-3... size 2:
//       25-35 ft; size 4 distance-remaining: 50-75 ft from the runway edge), distance-remaining signs every 1,000 ft.
//   [F] AC 150/5345-44K (Specification for Runway and Taxiway Signs): legend heights (size 1: 12 in on an 18 in face;
//       size 2: 15 in / 24 in; size 3: 18 in / 30 in; size 4: 40 in / 48 in), stroke width about 1/7 of the legend
//       height (APPROXIMATE: the AC draws each character on a grid; these strokes follow its proportions, not its
//       outlines), internally lit faces of 10 to 30 foot-lamberts (34 to 103 cd/m^2).
//   Distance fields for text: Green, "Improved Alpha-Tested Magnification for Vector Textures and Special Effects",
//       SIGGRAPH 2007 course notes (Valve).
import { KIND, mat, frame, toW } from "./airport-mesh.js";
import { insideRings } from "./airport-data.js";

const FT = 0.3048, IN = 0.0254;
const arc = (cx, cy, rx, ry, a0, a1, n = 14) => { const o = []; for (let k = 0; k <= n; k++) { const a = (a0 + (a1 - a0) * k / n) * Math.PI / 180; o.push([cx + rx * Math.cos(a), cy + ry * Math.sin(a)]); } return o; };
const O = arc(2, 3, 2, 3, 0, 360, 28);
const P = [[0, 0], [0, 6], [2.4, 6], ...arc(2.4, 4.4, 1.6, 1.6, 90, -90, 10), [0, 2.8]];
// Strokes on a grid 6 units tall (the legend height); w = the advance width.
const STROKES = {
  A: { w: 4.4, s: [[[0, 0], [2.2, 6], [4.4, 0]], [[0.75, 2], [3.65, 2]]] },
  B: { w: 4, s: [[[0, 0], [0, 6], [2.3, 6], ...arc(2.3, 4.55, 1.45, 1.45, 90, -90, 10), [0, 3.1]], [[2.3, 3.1], ...arc(2.4, 1.55, 1.6, 1.55, 90, -90, 10), [0, 0]]] },
  C: { w: 4, s: [arc(2, 3, 2, 3, 48, 312, 22)] },
  D: { w: 4, s: [[[0, 0], [0, 6], [1.6, 6], ...arc(1.6, 3, 2.4, 3, 90, -90, 16), [0, 0]]] },
  E: { w: 3.8, s: [[[3.8, 6], [0, 6], [0, 0], [3.8, 0]], [[0, 3.1], [3, 3.1]]] },
  F: { w: 3.8, s: [[[3.8, 6], [0, 6], [0, 0]], [[0, 3.1], [3, 3.1]]] },
  G: { w: 4, s: [arc(2, 3, 2, 3, 48, 322, 22), [[3.95, 1.1], [3.95, 2.9], [2.4, 2.9]]] },
  H: { w: 4, s: [[[0, 0], [0, 6]], [[4, 0], [4, 6]], [[0, 3.1], [4, 3.1]]] },
  I: { w: 0.9, s: [[[0.45, 0], [0.45, 6]]] },
  J: { w: 3.4, s: [[[3.4, 6], [3.4, 1.7], ...arc(1.7, 1.7, 1.7, 1.7, 0, -180, 12)]] },
  K: { w: 4, s: [[[0, 0], [0, 6]], [[4, 6], [0, 2.3]], [[1.45, 3.6], [4, 0]]] },
  L: { w: 3.6, s: [[[0, 6], [0, 0], [3.6, 0]]] },
  M: { w: 5, s: [[[0, 0], [0, 6], [2.5, 1.6], [5, 6], [5, 0]]] },
  N: { w: 4, s: [[[0, 0], [0, 6], [4, 0], [4, 6]]] },
  O: { w: 4, s: [O] },
  P: { w: 4, s: [P] },
  Q: { w: 4, s: [O, [[2.5, 1.6], [4.1, -0.2]]] },
  R: { w: 4, s: [P, [[2.2, 2.8], [4, 0]]] },
  S: { w: 4, s: [[...arc(2, 4.5, 1.9, 1.5, 25, 270, 14), ...arc(2, 1.5, 1.95, 1.5, 90, -155, 14)]] },
  T: { w: 4, s: [[[0, 6], [4, 6]], [[2, 6], [2, 0]]] },
  U: { w: 4, s: [[[0, 6], [0, 2], ...arc(2, 2, 2, 2, 180, 360, 12), [4, 6]]] },
  V: { w: 4.4, s: [[[0, 6], [2.2, 0], [4.4, 6]]] },
  W: { w: 5.6, s: [[[0, 6], [1.3, 0], [2.8, 4.8], [4.3, 0], [5.6, 6]]] },
  X: { w: 4, s: [[[0, 0], [4, 6]], [[0, 6], [4, 0]]] },
  Y: { w: 4.2, s: [[[0, 6], [2.1, 3], [4.2, 6]], [[2.1, 3], [2.1, 0]]] },
  Z: { w: 4, s: [[[0, 6], [4, 6], [0, 0], [4, 0]]] },
  0: { w: 3.8, s: [arc(1.9, 3, 1.9, 3, 0, 360, 28)] },
  1: { w: 1.9, s: [[[0.1, 4.7], [1.45, 6], [1.45, 0]]] },
  2: { w: 3.8, s: [[...arc(1.9, 4.2, 1.85, 1.8, 165, -42, 14), [0, 0], [3.8, 0]]] },
  3: { w: 3.8, s: [[...arc(1.85, 4.5, 1.75, 1.5, 150, -90, 12), ...arc(1.85, 1.5, 1.9, 1.5, 90, -150, 12)]] },
  4: { w: 4, s: [[[3, 0], [3, 6], [0, 1.8], [4, 1.8]]] },
  5: { w: 3.8, s: [[[3.6, 6], [0.5, 6], [0.25, 3.4], ...arc(1.9, 1.9, 1.9, 1.9, 125, -150, 16)]] },
  6: { w: 3.8, s: [arc(1.9, 1.9, 1.9, 1.9, 0, 360, 24), [[0.05, 2.3], [1.1, 4.5], [2.9, 6]]] },
  7: { w: 3.8, s: [[[0, 6], [3.8, 6], [1.4, 0]]] },
  8: { w: 3.8, s: [arc(1.9, 4.55, 1.55, 1.45, 0, 360, 20), arc(1.9, 1.6, 1.9, 1.6, 0, 360, 22)] },
  9: { w: 3.8, s: [arc(1.9, 4.1, 1.9, 1.9, 0, 360, 24), [[3.75, 3.7], [2.7, 1.5], [0.9, 0]]] },
  "-": { w: 2.6, s: [[[0.2, 3], [2.4, 3]]] },
  ".": { w: 1.2, s: [[[0.6, 3], [0.6, 3.01]]] },
  " ": { w: 2.2, s: [] },
};
// Arrows: one right-pointing arrow turned to the eight directions about the centre of a 6 x 6 box.
const ARROW = [[[0.4, 3], [5.3, 3]], [[3.3, 5], [5.5, 3], [3.3, 1]]];
export const ARROWS = { ">": 0, "^>": 45, "^": 90, "<^": 135, "<": 180, "<v": 225, "v": 270, "v>": 315 };
for (const [name, deg] of Object.entries(ARROWS)) {
  const c = Math.cos(deg * Math.PI / 180), s = Math.sin(deg * Math.PI / 180);
  STROKES[name] = { w: 6, s: ARROW.map((st) => st.map(([x, y]) => [3 + (x - 3) * c - (y - 3) * s, 3 + (x - 3) * s + (y - 3) * c])) };
}
const CELL_UNITS = 8, MARGIN = 1, HALF_STROKE = 6 / 14, SPREAD = 1;

/**
 * The font: an r8 atlas (value 0.5 on the stroke's edge, +-SPREAD grid units across the byte range) and each
 * character's cell. px: pixels per cell (96: 12 px per grid unit, 72 px legend height).
 */
export function buildFont(px = 96) {
  const names = Object.keys(STROKES), cols = 8, rows = Math.ceil(names.length / cols), w = cols * px, h = rows * px;
  const data = new Uint8Array(w * h), glyphs = {};
  names.forEach((name, n) => {
    const g = STROKES[name], cx = n % cols, cy = Math.floor(n / cols), segs = [];
    for (const st of g.s) for (let k = 0; k + 1 < st.length; k++) segs.push([st[k][0], st[k][1], st[k + 1][0] - st[k][0], st[k + 1][1] - st[k][1]]);
    for (let j = 0; j < px; j++) for (let i = 0; i < px; i++) {
      const x = (i + 0.5) / px * CELL_UNITS - MARGIN, y = (px - j - 0.5) / px * CELL_UNITS - MARGIN;
      let d = 1e9;
      for (const [ax, ay, dx, dy] of segs) { const l2 = dx * dx + dy * dy, t = l2 > 0 ? Math.min(1, Math.max(0, ((x - ax) * dx + (y - ay) * dy) / l2)) : 0; d = Math.min(d, Math.hypot(x - ax - dx * t, y - ay - dy * t)); }
      data[(cy * px + j) * w + cx * px + i] = Math.round(255 * Math.min(1, Math.max(0, 0.5 + (HALF_STROKE - d) / (2 * SPREAD))));
    }
    glyphs[name] = { w: g.w, cx, cy };
  });
  /** uv of grid point (x, y) of a character's cell. */
  const uv = (name, x, y) => { const g = glyphs[name]; return [(g.cx + (x + MARGIN) / CELL_UNITS) / cols, (g.cy + 1 - (y + MARGIN) / CELL_UNITS) / rows]; };
  return { w, h, data, glyphs, uv, cols, rows };
}

/** Split a legend into characters: arrows are written in braces, "{<^}A" = an up-left arrow then A. */
export function tokens(text) {
  const out = [];
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "{") { const j = text.indexOf("}", i); out.push(text.slice(i + 1, j)); i = j; } else out.push(text[i].toUpperCase());
  }
  return out.filter((t) => STROKES[t]);
}

const COL = { yellow: [0.62, 0.44, 0.03], red: [0.48, 0.03, 0.025], black: [0.012, 0.012, 0.012], white: [0.8, 0.8, 0.76] };
/** [S] the panel types: background, legend (the props shader's legend ids: 0 white, 1 black, 2 yellow, 3 red), border. */
export const PANEL = {
  mandatory: { bg: COL.red, legend: 0 },
  location: { bg: COL.black, legend: 2, border: COL.yellow },
  direction: { bg: COL.yellow, legend: 1 },
  destination: { bg: COL.yellow, legend: 1 },
  distance: { bg: COL.black, legend: 0 },
};
/** [F] sizes: legend height and face height, metres. */
export const SIZES = { 1: [12 * IN, 18 * IN], 2: [15 * IN, 24 * IN], 3: [18 * IN, 30 * IN], 4: [40 * IN, 48 * IN], 5: [25 * IN, 30 * IN] };

/**
 * Add a sign to a mesh. at: W [x, y, z] of the ground under its centre; yaw: the direction its face looks (radians
 * from +x towards +z); panels: [{ type, text }] left to right as read; size: 1..5; back: panels for the other face
 * (absent: a blank back). Returns the sign's width, m.
 */
export function addSign(mesh, font, { at, yaw, panels, size = 2, back = null }) {
  const [legendH, faceH] = SIZES[size], u = legendH / 6, depth = size >= 4 ? 0.28 : 0.2, clear = size >= 4 ? 0.25 : 0.3;
  const layout = (list) => {
    let x = 0; const out = [];
    for (const p of list) { const ch = tokens(p.text); let w = 1.6; for (const c of ch) w += STROKES[c].w + 1.0; w += 0.6; out.push({ ...p, ch, x, w }); x += w; }
    return { panels: out, w: x };
  };
  const front = layout(panels), rear = back ? layout(back) : null, W = Math.max(front.w, rear?.w ?? 0) * u;
  const body = mat([0.05, 0.05, 0.055], 0.6), leg = mat([0.45, 0.45, 0.46], 0.5, { metal: 1 });
  const f0 = frame(at, yaw);
  // The cabinet and its legs on frangible couplings.
  mesh.box(f0, [-depth / 2, clear, -W / 2 - 0.03], [depth / 2 - 0.004, clear + faceH + 0.06, W / 2 + 0.03], body);
  const nLeg = Math.max(2, Math.round(W / 1.2) + 1);
  for (let k = 0; k < nLeg; k++) { const z = -W / 2 + 0.15 + (W - 0.3) * k / (nLeg - 1); mesh.tube(toW(f0, [0, 0, z]), toW(f0, [0, clear, z]), 0.03, 0.03, 6, leg, false); mesh.box(f0, [-0.09, 0, z - 0.09], [0.09, 0.02, z + 0.09], leg); }
  const face = (lay, f) => {
    const x0 = depth / 2, y0 = clear + 0.03, yL = y0 + (faceH - legendH) / 2, off = -lay.w * u / 2;
    const P = (t, y, dx = 0) => toW(f, [x0 + dx, y, -(off + t)]);
    for (const p of lay.panels) {
      const st = PANEL[p.type] ?? PANEL.direction, m = mat(st.bg, 0.4, { kind: KIND.glyph, p1: st.legend, p2: 255 });
      const blank = font.uv(" ", -0.5, -0.5);
      const rect = (t0, t1, ya, yb, uvs, mm = m, dx = 0) => mesh.quad(P(t0, ya, dx), P(t1, ya, dx), P(t1, yb, dx), P(t0, yb, dx), mm, uvs ?? [blank, blank, blank, blank]);
      const a = p.x * u, b = (p.x + p.w) * u, pad = 0.75;
      rect(a, b, y0, yL - pad * u); rect(a, b, yL + legendH + pad * u, y0 + faceH);
      let t = p.x + 1.6 - 0.5;
      rect(a, t * u - pad * u + 0.5 * u, yL - pad * u, yL + legendH + pad * u);
      t = p.x + 1.6;
      let cursor = (t - pad) * u; rect(a, cursor, yL - pad * u, yL + legendH + pad * u, null, m, 0.0001);
      for (const c of p.ch) {
        const g = STROKES[c], t0 = (t - pad) * u, t1 = (t + g.w + pad) * u;
        // Neighbouring cells overlap by their padding: each takes its half.
        const lo = Math.max(t0, cursor), hi = t1 - (c === p.ch.at(-1) ? 0 : (2 * pad - 1.0) * u / 2);
        const ux = (tt) => tt / u - t;
        rect(lo, hi, yL - pad * u, yL + legendH + pad * u, [font.uv(c, ux(lo), -pad), font.uv(c, ux(hi), -pad), font.uv(c, ux(hi), 6 + pad), font.uv(c, ux(lo), 6 + pad)]);
        cursor = hi; t += g.w + 1.0;
      }
      rect(cursor, b, yL - pad * u, yL + legendH + pad * u);
      if (st.border) {
        const bm = mat(st.border, 0.4, { kind: KIND.glyph, p1: 2, p2: 255 }), k = 0.35 * u, i = 0.35 * u, d = 0.002;
        rect(a + i, b - i, y0 + i, y0 + i + k, null, bm, d); rect(a + i, b - i, y0 + faceH - i - k, y0 + faceH - i, null, bm, d);
        rect(a + i, a + i + k, y0 + i, y0 + faceH - i, null, bm, d); rect(b - i - k, b - i, y0 + i, y0 + faceH - i, null, bm, d);
      } else if (lay.panels.length > 1 && p !== lay.panels.at(-1)) {
        // A black line between panels of one colour ([S] 1.6: the vertical message divider).
        const bm = mat(COL.black, 0.4, { kind: KIND.glyph, p1: 1, p2: 255 }), k = 0.3 * u;
        if ((PANEL[lay.panels[lay.panels.indexOf(p) + 1].type] ?? PANEL.direction).bg === st.bg) rect(b - k / 2, b + k / 2, y0, y0 + faceH, null, bm, 0.002);
      }
    }
  };
  face(front, f0);
  if (rear) face(rear, frame(at, yaw + Math.PI));
  return W;
}

/**
 * Where signs stand, from the airport's records. Returns [{ at: [x, z], yaw, panels, back, size, kind }].
 *   Holding positions: a mandatory sign with both designators, the one nearer on the left written first ([S] 1.3),
 *   on the left of the taxiway abeam the hold line, with the taxiway's location sign outboard when the taxiway is
 *   named in the records.
 *   Runway distance remaining ([S] 1.9): every 1,000 ft, double-faced, on one side.
 */
export function planSigns(data) {
  const out = [];
  const nameAt = (x, z) => { for (const p of data.pavements) if (p.kind === "taxiway" && /^[A-Z]{1,2}[0-9]?$/.test(p.name) && insideRings(p.rings, x, z)) return p.name; return null; };
  for (const h of data.holds) {
    const rw = data.runways.find((r) => r.id === h.runway); if (!rw) continue;
    const [a, b] = rw.id.split("/"), left = [h.dir[1], -h.dir[0]];
    const leftIsFar = rw.axis[0] * left[0] + rw.axis[1] * left[1] > 0;          // +axis runs towards the second end's threshold
    const text = leftIsFar ? `${b}-${a}` : `${a}-${b}`;
    const name = nameAt(h.at[0] - h.dir[0] * 6, h.at[1] - h.dir[1] * 6);
    const panels = name ? [{ type: "location", text: name }, { type: "mandatory", text }] : [{ type: "mandatory", text }];
    const yaw = Math.atan2(-h.dir[1], -h.dir[0]);
    for (const side of [1, -1]) {
      // [S] Table 1-3 (APPROXIMATE): size 2 signs stand 25 to 35 ft from the pavement edge. Both sides on wide taxiways.
      if (side < 0 && h.halfWidth < 14) continue;
      const d = (h.halfWidth + 30 * FT) * side;
      out.push({ at: [h.at[0] + left[0] * d, h.at[1] + left[1] * d], yaw, size: 2, kind: "hold", panels: side > 0 ? panels : [...panels].reverse() });
    }
  }
  for (const rw of data.runways) {
    const Lft = rw.length, n = Math.floor((Lft - 1) / 1000);
    const side = -(rw.width / 2 * FT + 60 * FT);
    for (let k = 1; k <= n; k++) {
      // Seen from the first end the board at s shows what is left beyond it; the other face, for the opposite direction, shows s.
      const s = Lft - k * 1000, back = Math.round(s / 1000);
      if (s < 500) continue;
      const at = rw.xz(s, side), yaw = Math.atan2(-rw.axis[1], -rw.axis[0]);
      out.push({ at, yaw, size: 4, kind: "distance", panels: [{ type: "distance", text: String(k) }], back: back >= 1 ? [{ type: "distance", text: String(back) }] : null });
    }
  }
  return out;
}
