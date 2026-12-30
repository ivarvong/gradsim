// The SR-71's markings, those of 61-7976: what and where is web/aircraft/sr71-marks.js. An atlas canvas holds the letters,
// stroke-built here (no font file decides the look, no pixel is a photograph's); lines and simple shapes are drawn in the shader
// (lab-shade.js).
import { PLACE as MARKS } from "../../../../aircraft/sr71-marks.js";

/** Atlas layout: [u0, v0, u1, v1] of each marking (fractions of the canvas). The markings take the top 2048 x 512; the
 *  cockpit's faces lie under them (cockpit.js artLayout), past a gutter that keeps their mips apart. */
const MARK_H = 512;
export const ATLAS = { W: 2048, H: 6400, marks: MARK_H, serial: [0, 0, 0.5, 0.5], rescue: [0.5, 0, 1, 0.5], arrow: [0, 0.5, 0.5, 1], warning: [0.5, 0.5, 1, 1] };
for (const k of ["serial", "rescue", "arrow", "warning"]) for (const j of [1, 3]) ATLAS[k][j] *= MARK_H / ATLAS.H;
/** Where they go; the serial's cell in the rudder's own coordinates, chord fraction and span fraction [D from its corners]. */
export const PLACE = { ...MARKS, serial: { xi: [0.395, 0.621], eta: [0.561, 0.661] } };

// Glyphs on a unit box (0..1 across, 0..1 down), as polylines. Block capitals and figures designed here.
const G = {
  U: [[[0, 0], [0, 0.82], [0.16, 1], [0.84, 1], [1, 0.82], [1, 0]]],
  S: [[[1, 0.18], [0.84, 0], [0.16, 0], [0, 0.16], [0, 0.36], [0.16, 0.5], [0.84, 0.5], [1, 0.64], [1, 0.84], [0.84, 1], [0.16, 1], [0, 0.82]]],
  A: [[[0, 1], [0.5, 0], [1, 1]], [[0.2, 0.62], [0.8, 0.62]]],
  I: [[[0.5, 0], [0.5, 1]]],
  N: [[[0, 1], [0, 0], [1, 1], [1, 0]]],
  W: [[[0, 0], [0.25, 1], [0.5, 0.35], [0.75, 1], [1, 0]]],
  G: [[[1, 0.18], [0.84, 0], [0.16, 0], [0, 0.16], [0, 0.84], [0.16, 1], [0.84, 1], [1, 0.84], [1, 0.55], [0.6, 0.55]]],
  R: [[[0, 1], [0, 0], [0.82, 0], [1, 0.14], [1, 0.38], [0.82, 0.52], [0, 0.52]], [[0.55, 0.52], [1, 1]]],
  F: [[[1, 0], [0, 0], [0, 1]], [[0, 0.5], [0.75, 0.5]]],
  O: [[[0.16, 0], [0.84, 0], [1, 0.16], [1, 0.84], [0.84, 1], [0.16, 1], [0, 0.84], [0, 0.16], [0.16, 0]]],
  C: [[[1, 0.16], [0.84, 0], [0.16, 0], [0, 0.16], [0, 0.84], [0.16, 1], [0.84, 1], [1, 0.84]]],
  E: [[[1, 0], [0, 0], [0, 1], [1, 1]], [[0, 0.5], [0.75, 0.5]]],
  ".": [[[0.5, 0.9], [0.5, 1]]],
  "1": [[[0.25, 0.18], [0.55, 0], [0.55, 1]]],
  "7": [[[0, 0], [1, 0], [0.35, 1]]],
  "9": [[[1, 0.5], [0.16, 0.5], [0, 0.36], [0, 0.14], [0.16, 0], [0.84, 0], [1, 0.14], [1, 0.84], [0.84, 1], [0.1, 1]]],
  "6": [[[1, 0.14], [0.84, 0], [0.16, 0], [0, 0.16], [0, 0.84], [0.16, 1], [0.84, 1], [1, 0.86], [1, 0.62], [0.84, 0.48], [0, 0.48]]],
  "8": [[[0.16, 0.5], [0.04, 0.38], [0.04, 0.12], [0.18, 0], [0.82, 0], [0.96, 0.12], [0.96, 0.38], [0.84, 0.5], [0.16, 0.5], [0, 0.64], [0, 0.86], [0.16, 1], [0.84, 1], [1, 0.86], [1, 0.64], [0.84, 0.5]]],
  "0": [[[0.16, 0], [0.84, 0], [1, 0.16], [1, 0.84], [0.84, 1], [0.16, 1], [0, 0.84], [0, 0.16], [0.16, 0]]],
  " ": [],
};
function text(x, str, box, wRel = 0.62, gapRel = 0.22, weight = 0.15, fill = 0.86) {
  const [u0, v0, u1, v1] = box, W = (u1 - u0) * ATLAS.W, H = (v1 - v0) * ATLAS.H;
  const ws = [...str].map((ch) => (ch === "1" || ch === "I" ? 0.32 : ch === "." ? 0.2 : ch === " " ? 0.45 : 1) * wRel);
  const total = ws.reduce((a, b) => a + b, 0) + gapRel * (str.length - 1);
  const h = Math.min(H * fill, W * 0.96 / total), t = h * weight, y0 = v0 * ATLAS.H + (H - h) / 2;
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
/** The rescue arrow's outline, its point forward: a box with a pointed end. */
function arrow(x, box) {
  const [u0, v0, u1, v1] = box, X = (u) => (u0 + (u1 - u0) * u) * ATLAS.W, Y = (v) => (v0 + (v1 - v0) * v) * ATLAS.H;
  x.lineWidth = 0.045 * (Y(1) - Y(0)); x.lineJoin = "miter"; x.beginPath();
  for (const [u, v] of [[0.02, 0.5], [0.13, 0.08], [0.98, 0.08], [0.98, 0.92], [0.13, 0.92]]) x.lineTo(X(u), Y(v));
  x.closePath(); x.stroke();
}
/** The atlas: white strokes, coverage in alpha (the shader tints it), at `scale` of its layout. Needs OffscreenCanvas (the browser). */
export function drawMarkings(scale = 1) {
  const c = new OffscreenCanvas(ATLAS.W * scale, ATLAS.H * scale), x = c.getContext("2d");
  x.scale(scale, scale);
  x.clearRect(0, 0, ATLAS.W, ATLAS.H);
  x.strokeStyle = "#fff"; x.fillStyle = "#fff";
  text(x, "17976", ATLAS.serial, 0.66, 0.21, 0.15);
  text(x, "RESCUE", ATLAS.rescue, 0.62, 0.24, 0.16, 0.60);
  arrow(x, ATLAS.arrow);
  { const [u0, v0, u1, v1] = ATLAS.warning, w = (u1 - u0) * ATLAS.W, h = (v1 - v0) * ATLAS.H; x.lineWidth = 0.05 * h; x.strokeRect(u0 * ATLAS.W + 0.04 * w, v0 * ATLAS.H + 0.06 * h, 0.92 * w, 0.88 * h); }
  text(x, "WARNING", [ATLAS.warning[0], ATLAS.warning[1], ATLAS.warning[2], ATLAS.warning[1] + (ATLAS.warning[3] - ATLAS.warning[1]) * 0.62], 0.56, 0.22, 0.16, 0.62);
  return c;
}
