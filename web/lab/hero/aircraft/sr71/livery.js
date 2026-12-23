// The SR-71's markings, drawn in code: an atlas canvas of stroke-built glyphs (no font file decides the look) and where
// each marking sits on the airframe. Only public-domain markings [brief: USAF insignia, "U.S. AIR FORCE", the serial of
// a real aircraft]: the scheme of 61-7980 (NASA 844 in its NASA years [SRC: FS030 p. 3; Corda p. 4]) in USAF service,
// red on black: the serial "17980" on the rudders' outer faces, "U.S. AIR FORCE" on the forebody's sides, the national
// insignia (star and bars) in red outline. Sizes and stations [E: PHOTO, USAF-era photographs of the type].
import { S } from "./lines.js";

/** Atlas layout: [u0, v0, u1, v1] of each marking (fractions of the canvas). The markings take the top 2048 x 1024 (2.3 mm
 *  a texel on the forebody, 1.2 mm on the rudders); the cockpit's faces lie under them (cockpit.js artLayout), past a
 *  gutter that keeps their mips apart. One texture for the whole aircraft, 29 MB with its mips (it was 45 MB of markings). */
const MARK_H = 1024;
export const ATLAS = { W: 2048, H: 2688, marks: MARK_H, serial: [0, 0, 1, 0.25], usaf: [0, 0.25, 1, 0.5], star: [0, 0.5, 0.5, 1] };
for (const k of ["serial", "usaf", "star"]) for (const j of [1, 3]) ATLAS[k][j] *= MARK_H / ATLAS.H;
/** Where they go. Rudder: chord fraction and span (m from the nacelle's centre line, in the fin's plane) of the serial's
 *  box; forebody: station range and the height of the band's centre above the wing plane (m) and its height. */
export const PLACE = {
  serial: { xi: [0.20, 0.80], eta: [2.10, 2.42] },
  usaf: { s: [S(455), S(640)], h: 0.30, height: 0.20 },
  star: { s: [S(700), S(790)], h: 0.28, height: 0.48 },
  red: [0.50, 0.035, 0.030],   // linear [E: insignia red, faded]
};

// Glyphs on a unit box (0..1 across, 0..1 down), as polylines. Block capitals and figures designed here.
const G = {
  U: [[[0, 0], [0, 0.82], [0.16, 1], [0.84, 1], [1, 0.82], [1, 0]]],
  S: [[[1, 0.18], [0.84, 0], [0.16, 0], [0, 0.16], [0, 0.36], [0.16, 0.5], [0.84, 0.5], [1, 0.64], [1, 0.84], [0.84, 1], [0.16, 1], [0, 0.82]]],
  A: [[[0, 1], [0.5, 0], [1, 1]], [[0.2, 0.62], [0.8, 0.62]]],
  I: [[[0.5, 0], [0.5, 1]]],
  R: [[[0, 1], [0, 0], [0.82, 0], [1, 0.14], [1, 0.38], [0.82, 0.52], [0, 0.52]], [[0.55, 0.52], [1, 1]]],
  F: [[[1, 0], [0, 0], [0, 1]], [[0, 0.5], [0.75, 0.5]]],
  O: [[[0.16, 0], [0.84, 0], [1, 0.16], [1, 0.84], [0.84, 1], [0.16, 1], [0, 0.84], [0, 0.16], [0.16, 0]]],
  C: [[[1, 0.16], [0.84, 0], [0.16, 0], [0, 0.16], [0, 0.84], [0.16, 1], [0.84, 1], [1, 0.84]]],
  E: [[[1, 0], [0, 0], [0, 1], [1, 1]], [[0, 0.5], [0.75, 0.5]]],
  ".": [[[0.5, 0.9], [0.5, 1]]],
  "1": [[[0.25, 0.18], [0.55, 0], [0.55, 1]]],
  "7": [[[0, 0], [1, 0], [0.35, 1]]],
  "9": [[[1, 0.5], [0.16, 0.5], [0, 0.36], [0, 0.14], [0.16, 0], [0.84, 0], [1, 0.14], [1, 0.84], [0.84, 1], [0.1, 1]]],
  "8": [[[0.16, 0.5], [0.04, 0.38], [0.04, 0.12], [0.18, 0], [0.82, 0], [0.96, 0.12], [0.96, 0.38], [0.84, 0.5], [0.16, 0.5], [0, 0.64], [0, 0.86], [0.16, 1], [0.84, 1], [1, 0.86], [1, 0.64], [0.84, 0.5]]],
  "0": [[[0.16, 0], [0.84, 0], [1, 0.16], [1, 0.84], [0.84, 1], [0.16, 1], [0, 0.84], [0, 0.16], [0.16, 0]]],
  " ": [],
};
function text(x, str, box, wRel = 0.62, gapRel = 0.22, weight = 0.15) {
  const [u0, v0, u1, v1] = box, W = (u1 - u0) * ATLAS.W, H = (v1 - v0) * ATLAS.H;
  const ws = [...str].map((ch) => (ch === "1" || ch === "I" ? 0.32 : ch === "." ? 0.2 : ch === " " ? 0.45 : 1) * wRel);
  const total = ws.reduce((a, b) => a + b, 0) + gapRel * (str.length - 1);
  const h = Math.min(H * 0.86, W * 0.96 / total), t = h * weight, y0 = v0 * ATLAS.H + (H - h) / 2;
  let px = u0 * ATLAS.W + (W - total * h) / 2;
  x.lineWidth = t; x.lineCap = "square"; x.lineJoin = "miter";
  [...str].forEach((ch, k) => {
    const cw = ws[k] * h;
    for (const path of G[ch] ?? []) {
      x.beginPath();
      path.forEach(([u, v], j) => { const X = px + t / 2 + u * (cw - t), Y = y0 + t / 2 + v * (h - t); if (j) x.lineTo(X, Y); else x.moveTo(X, Y); });
      x.stroke();
    }
    px += cw + gapRel * h;
  });
}
/** The national insignia in outline: a five-pointed star in a circle, with bars either side (the 1947 form). */
function star(x, box) {
  const [u0, v0, u1, v1] = box, W = (u1 - u0) * ATLAS.W, H = (v1 - v0) * ATLAS.H, cx = u0 * ATLAS.W + W / 2, cy = v0 * ATLAS.H + H / 2;
  const R = Math.min(W / 4.2, H / 2.2), t = R * 0.07;
  x.lineWidth = t; x.lineJoin = "miter";
  // The bars (2R long each side, R/2 high) and the circle, as one outline: draw the circle and the bars, then the star.
  const bh = R / 2, bl = R * 1.0;
  x.beginPath();
  const a = Math.asin(bh / R);
  x.arc(cx, cy, R, -Math.PI + a, -a);                       // top arc, left bar's top to the right bar's top
  x.lineTo(cx + R * Math.cos(a) + bl, cy - bh); x.lineTo(cx + R * Math.cos(a) + bl, cy + bh); x.lineTo(cx + R * Math.cos(a), cy + bh);
  x.arc(cx, cy, R, a, Math.PI - a);
  x.lineTo(cx - R * Math.cos(a) - bl, cy + bh); x.lineTo(cx - R * Math.cos(a) - bl, cy - bh); x.closePath();
  x.stroke();
  // The bars' red stripe (a centre line), drawn as a thin outline.
  for (const sg of [-1, 1]) x.strokeRect(sg > 0 ? cx + R * Math.cos(a) + t : cx - R * Math.cos(a) - bl + t, cy - bh / 4, bl - 2 * t, bh / 2);
  x.beginPath();
  for (let k = 0; k <= 10; k++) { const r = k % 2 ? R * 0.382 : R * 0.94, th = -Math.PI / 2 + k * Math.PI / 5; x.lineTo(cx + r * Math.cos(th), cy + r * Math.sin(th)); }
  x.closePath(); x.stroke();
}
/** The atlas: white strokes, coverage in alpha (the shader tints it). Needs OffscreenCanvas (the browser). */
export function drawMarkings() {
  const c = new OffscreenCanvas(ATLAS.W, ATLAS.H), x = c.getContext("2d");
  x.clearRect(0, 0, ATLAS.W, ATLAS.H);
  x.strokeStyle = "#fff"; x.fillStyle = "#fff";
  text(x, "17980", ATLAS.serial, 0.62, 0.22, 0.15);
  text(x, "U.S. AIR FORCE", ATLAS.usaf, 0.62, 0.24, 0.15);
  star(x, ATLAS.star);
  return c;
}
