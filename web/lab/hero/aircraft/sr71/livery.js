// The SR-71's markings: those of 61-7976 as it stands in the museum of the US Air Force [P976: read off the photographs of it
// projected onto this airframe; lines.js SOURCES]. An atlas canvas holds the letters, stroke-built here (no font file decides the
// look, no pixel is a photograph's); lines and simple shapes are drawn in the shader (lab-shade.js) from the stations below.
//   There: the serial "17976" in 157 mm figures on the rudders; the red line round the spine and along the inner wing that says
//   where to walk; a rescue arrow beside each canopy sill; the refuelling receptacle's red edges; a yellow disc on the left chine.
//   Not there, and so gone from here: "U.S. AIR FORCE" and the star and bars.
//   Left out: the painted tiger's head under the serial, a signed work whose artist's leave this public repository has not got;
//   and the small red lettering round the cockpits, which no photograph shows well enough to read.
/** Atlas layout: [u0, v0, u1, v1] of each marking (fractions of the canvas). The markings take the top 2048 x 512; the
 *  cockpit's faces lie under them (cockpit.js artLayout), past a gutter that keeps their mips apart. */
const MARK_H = 512;
export const ATLAS = { W: 2048, H: 6400, marks: MARK_H, serial: [0, 0, 0.5, 0.5], rescue: [0.5, 0, 1, 0.5], arrow: [0, 0.5, 0.5, 1] };
for (const k of ["serial", "rescue", "arrow"]) for (const j of [1, 3]) ATLAS[k][j] *= MARK_H / ATLAS.H;
/** Where they go. */
export const PLACE = {
  // On the rudder, chord fraction and span fraction of the cell: the figures then stand at s 27.45-28.05, h 2.46-2.61.
  serial: { xi: [0.395, 0.621], eta: [0.561, 0.661] },
  // Beside the pilot's sill, both sides, stations and half-breadths of the arrow's box.
  rescue: { s: [4.72, 5.30], z: [0.640, 0.810] },
  // The walkway's line, [s, half-breadth], thin round the spine's foot to the corner, then 5 cm wide [three photographs agree
  // to 3 cm, both sides]; a short one at the nacelle's root; one across the nacelle's outer fillet, ahead of the blow-in doors.
  walk: [[13.9, 0.97], [14.6, 1.13], [15.1, 1.27], [15.6, 1.38], [16.1, 1.49], [16.6, 1.60], [16.78, 1.635], [17.1, 1.585], [17.5, 1.49], [18.0, 1.435], [18.5, 1.405], [19.5, 1.36], [20.5, 1.335], [21.5, 1.313], [23.5, 1.255], [25.5, 1.222], [27.5, 1.165], [28.5, 1.080]],
  thin: 16.72, root: { s: [25.7, 27.6], z: 3.42 }, cross: { s: 26.25, z: [5.12, 5.36] },
  receptacle: { s: [9.36, 10.32], z: [0.165, 0.216], door: [9.60, 10.32, 0.085] },
  disc: { s: 5.74, z: -1.02, r: 0.075 },
  red: [0.42, 0.045, 0.045], yellow: [0.55, 0.38, 0.04],   // linear [P976: faded]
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
/** The atlas: white strokes, coverage in alpha (the shader tints it). Needs OffscreenCanvas (the browser). */
export function drawMarkings() {
  const c = new OffscreenCanvas(ATLAS.W, ATLAS.H), x = c.getContext("2d");
  x.clearRect(0, 0, ATLAS.W, ATLAS.H);
  x.strokeStyle = "#fff"; x.fillStyle = "#fff";
  text(x, "17976", ATLAS.serial, 0.66, 0.21, 0.15);
  text(x, "RESCUE", ATLAS.rescue, 0.62, 0.24, 0.16, 0.60);
  arrow(x, ATLAS.arrow);
  return c;
}
