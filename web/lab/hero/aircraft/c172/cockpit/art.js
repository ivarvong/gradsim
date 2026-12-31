// The instrument panel's artwork, drawn in code on a 2D canvas: what is PRINTED (dial faces without their pointers,
// cards, drums, the radios' faces and lit displays, placards, legends). Everything that moves is geometry (panel.js).
// One atlas; the cells and their uv rectangles are panel-layout.js ATLAS (uv 0..1, v down).
//
//   drawArt(makeCanvas?, opts?) -> { canvas, width, height, scale, cells }
//     makeCanvas(w, h): a 2D canvas factory (default OffscreenCanvas, else document.createElement("canvas")).
//     opts.scale: 1 (default; 4096 wide) or less for a lower tier: the uv layout does not change.
//     opts.text: { registration, hours, com1: [active, standby], nav1: [..], com2, nav2, adf, xpdr } overrides.
//
// Scales come from the validated drawing's own functions (web/panel.js asiAngle, vsiAngle, tachAngle, tcTilt;
// web/aircraft/c172-faces.js fuel/oil fractions, SUCTION), so the printed marks and the modelled pointers
// (which panel.js poses with the same functions) cannot disagree. Limits: Cessna 172P POH section 2 as web/instruments.js
// carries them (C172P: Vso 33, Vs1 44, Vfe 85, Vno 127, Vne 158 KIAS; ENGINE: green 2100..2700, red line 2700).
// The registration is fictitious (N172GS); no maker's marks are drawn.
import { asiAngle, vsiAngle, tachAngle, tcTilt } from "../../../../../panel.js";
import { C172P, ENGINE } from "../../../../../instruments.js";
import { oilTFraction, oilPFraction, OIL_T, OIL_P, SUCTION, CDI_FULL } from "../../../../../aircraft/c172-faces.js";
import { ATLAS, PPI, FACE_MARGIN, RADIOS, RADIO_HALF, PLATES, SWITCHES, BREAKER_ROWS, IGNITION, PRIMER, DIMMER, FLAP, CABIN_KNOBS, ALT_STATIC, JACKS, SOCKET,
  KOLLSMAN_DIAL, TWIN, ANNUNCIATOR, AI, CDI_FLAG, KNOBS } from "./panel-layout.js";

import { DEFAULT_TEXT, lines, drawRadio, radioText } from "../../../../../aircraft/c172-radios.js";
export { DEFAULT_TEXT, radioText, radioWindows, radioFurniture } from "../../../../../aircraft/c172-radios.js";

const RAD = Math.PI / 180, TAU = 2 * Math.PI;
const FONT = "'Helvetica Neue', Helvetica, Arial, sans-serif";
export const INK = "#e8e5db", FACE_BLACK = "#0a0a0b", OVERLAY = "#252629", GREEN = "#1d9a3a", YELLOW = "#e3b512", RED = "#c8161d", LIT = "#ff892e", SKY = "#4a7384", EARTH = "#33281e", CARD = "#c4b892";
/** A dial's tools: unit radius R about the cell's centre; clock angles in degrees; y up. */
function dial(c, w) {
  const R = w / 2 * FACE_MARGIN;
  const pol = (deg, r) => [Math.sin(deg * RAD) * r * R, -Math.cos(deg * RAD) * r * R];
  return {
    R, pol,
    bg(color = FACE_BLACK) { c.fillStyle = color; c.fillRect(-w / 2, -w / 2, w, w); c.fillStyle = INK; c.strokeStyle = INK; c.lineCap = "butt"; },
    tick(deg, r0, r1, wd, color = INK) { c.strokeStyle = color; c.lineWidth = wd * R; c.beginPath(); c.moveTo(...pol(deg, r0)); c.lineTo(...pol(deg, r1)); c.stroke(); },
    text(s, x, y, size, weight = 600, color = INK, align = "center") { lines(c, s, x * R, -y * R, size * R, color, align, weight); },
    at(s, deg, r, size, weight = 700, color = INK) { const [x, y] = pol(deg, r); lines(c, s, x, y, size * R, color, "center", weight); },
    radial(s, deg, r, size, weight = 700, color = INK) { c.save(); c.rotate(deg * RAD); lines(c, s, 0, -r * R, size * R, color, "center", weight); c.restore(); },
    /** A range arc from clock angle a0 to a1 (degrees, clockwise), between radii r0 and r1. */
    arc(a0, a1, r0, r1, color) { c.strokeStyle = color; c.lineWidth = (r1 - r0) * R; c.beginPath(); c.arc(0, 0, (r0 + r1) / 2 * R, (a0 - 90) * RAD, (a1 - 90) * RAD); c.stroke(); },
    dot(x, y, r, color = INK) { c.fillStyle = color; c.beginPath(); c.arc(x * R, -y * R, r * R, 0, TAU); c.fill(); },
  };
}

/** The instruments' names, in dial radii. CHOSEN, larger than the real dials' (0.07 to 0.10): on a 6.9-inch phone held at 32 cm the
 *  dial is 11 mm across, and at the real size its name is 3 arc minutes tall; 20/20 reads 5 (tools/picture/judge.py). */
const NAME = 0.12;
/** A film or a sheet of paper toned down as a whole. */
const aged = (c, w, h, color) => { c.globalCompositeOperation = "multiply"; c.fillStyle = color; c.fillRect(-w / 2 - 3, -h / 2 - 3, w + 6, h + 6); c.globalCompositeOperation = "source-over"; };
// ---- The cells' drawings: each (c, w, h, text) with the origin at the cell's centre ---------------------------------
const DRAW = {
  asi(c, w) {
    const d = dial(c, w); d.bg();
    d.arc(asiAngle(C172P.vs0), asiAngle(C172P.vfe), 0.885, 0.925, INK);
    d.arc(asiAngle(C172P.vs1), asiAngle(C172P.vno), 0.925, 0.985, GREEN);
    d.arc(asiAngle(C172P.vno), asiAngle(C172P.vne), 0.925, 0.985, YELLOW);
    for (let v = 40; v <= 200; v += 5) d.tick(asiAngle(v), v % 10 ? 0.80 : 0.74, 0.885, v % 10 ? 0.016 : 0.026);
    d.tick(asiAngle(C172P.vne), 0.74, 0.995, 0.028, RED);
    for (let v = 40; v <= 200; v += 20) d.at(String(v), asiAngle(v), 0.57, v >= 100 ? 0.175 : 0.195);
    d.text("AIRSPEED", 0, 0.30, NAME, 600); d.text("KNOTS", 0, -0.34, NAME, 600);
  },
  alt(c, w) {
    const d = dial(c, w), K = KOLLSMAN_DIAL.window; d.bg();
    for (let k = 0; k < 50; k++) d.tick(k * 7.2, k % 5 ? 0.86 : 0.78, 0.96, k % 5 ? 0.016 : 0.028);
    for (let k = 0; k < 10; k++) d.at(String(k), k * 36, 0.62, 0.22);
    d.text("ALT", -0.26, 0.10, NAME, 600); d.text("100 FEET", 0, 0.36, 0.062, 600);
    d.text("CALIBRATED\nTO\n20,000 FEET", -0.24, -0.26, 0.045, 500);
    d.text("IN.\nHG", K.x - K.hw - 0.11, 0, 0.045, 500);
    // The Kollsman window's frame (the window itself is cut in the face's geometry) and its index.
    c.strokeStyle = INK; c.lineWidth = 0.012 * d.R; c.strokeRect((K.x - K.hw - 0.012) * d.R, (-K.y - K.hh - 0.012) * d.R, (2 * K.hw + 0.024) * d.R, (2 * K.hh + 0.024) * d.R);
    c.fillStyle = INK; c.beginPath(); c.moveTo((K.x + K.hw + 0.03) * d.R, 0); c.lineTo((K.x + K.hw + 0.09) * d.R, -0.035 * d.R); c.lineTo((K.x + K.hw + 0.09) * d.R, 0.035 * d.R); c.closePath(); c.fill();
  },
  kollsman(c, w) {
    // The barometric dial: values on a circle, the one at 3 o'clock is read. Value v sits at clock angle 90 + (v - ref) * degPerIn.
    const d = dial(c, w), K = KOLLSMAN_DIAL; d.bg("#101011");
    for (let h = Math.round(K.lo * 50); h <= Math.round(K.hi * 50); h++) {
      const v = h / 50, a = 90 + (v - K.ref) * K.degPerIn, tenth = h % 5 === 0;
      d.tick(a, tenth ? 0.705 : 0.74, 0.79, tenth ? 0.012 : 0.007);
      if (tenth) { c.save(); c.rotate((a - 90) * RAD); lines(c, v.toFixed(1), 0.585 * d.R, 0, 0.072 * d.R, INK, "center", 700); c.restore(); }
    }
  },
  tc(c, w) {
    const d = dial(c, w); d.bg();
    for (const s of [-1, 1]) { d.tick(s * 90, 0.76, 0.93, 0.07); d.tick(s * (90 + tcTilt(3)), 0.76, 0.93, 0.07); }
    d.text("L", -0.80, -0.50, 0.15, 700); d.text("R", 0.80, -0.50, 0.15, 700);
    d.text("TURN\nCOORDINATOR", 0, 0.68, NAME, 600);
    d.text("2 MIN", 0, -0.72, 0.085, 700); d.text("NO PITCH\nINFORMATION", 0, -0.85, 0.05, 500);
    d.text("D.C.\nELEC.", 0, 0.44, 0.055, 500);
  },
  card(c, w) {
    const d = dial(c, w); d.bg("#0c0c0d");
    for (let a = 0; a < 360; a += 5) d.tick(a, a % 10 ? 0.90 : 0.84, 0.99, a % 10 ? 0.016 : 0.026);
    const names = { 0: "N", 90: "E", 180: "S", 270: "W" };
    for (let a = 0; a < 360; a += 30) d.radial(names[a] ?? String(a / 10), a, 0.69, names[a] ? 0.23 : 0.20);
  },
  obs(c, w) {
    // The omni bearing selector's card: a ring (the head's centre is the fixed face seen through it).
    const d = dial(c, w); d.bg("#0c0c0d");
    for (let a = 0; a < 360; a += 5) d.tick(a, a % 10 ? 0.92 : 0.87, 0.995, a % 10 ? 0.015 : 0.022);
    const names = { 0: "N", 90: "E", 180: "S", 270: "W" };
    for (let a = 0; a < 360; a += 30) d.radial(names[a] ?? String(a / 10), a, 0.765, names[a] ? 0.16 : 0.145);
  },
  vsi(c, w) {
    const d = dial(c, w); d.bg();
    for (const s of [-1, 1]) {
      for (let v = 100; v <= 2000; v += v < 1000 ? 100 : 500) d.tick(vsiAngle(s * v), v % 500 ? 0.86 : 0.78, 0.96, v % 500 ? 0.016 : 0.026);
      for (const v of [500, 1000, 1500]) d.at(String(v / 100), vsiAngle(s * v), 0.62, 0.19);
    }
    d.tick(270, 0.74, 0.96, 0.03); d.at("0", 270, 0.60, 0.19); d.at("20", 90, 0.62, 0.19);
    d.text("VERTICAL\nSPEED", 0.10, 0.27, NAME, 600); d.text("100 FEET\nPER MIN", 0.12, -0.25, 0.07, 500);
    d.text("UP", -0.34, 0.26, 0.085, 700); d.text("DN", -0.34, -0.26, 0.085, 700);
  },
  tach(c, w, h, T) {
    const d = dial(c, w); d.bg();
    d.arc(tachAngle(ENGINE.green[0]), tachAngle(ENGINE.green[1]), 0.92, 0.985, GREEN);
    for (let v = 0; v <= 3500; v += 100) d.tick(tachAngle(v), v % 500 ? 0.82 : 0.75, 0.91, v % 500 ? 0.016 : 0.026);
    d.tick(tachAngle(ENGINE.redline), 0.75, 0.995, 0.028, RED);
    for (let v = 0; v <= 3500; v += 500) d.at(String(v / 100), tachAngle(v), 0.58, 0.18);
    d.text("RPM", 0, 0.36, 0.11, 700); d.text("X 100", 0, 0.24, 0.07, 600);
    // The recording hour meter's window: five white-on-black wheels and a black-on-white tenths wheel.
    const hrs = String(T.hours).replace(".", ""), n = hrs.length, cw = 0.095, x0 = -n * cw / 2, y0 = -0.63;
    for (let k = 0; k < n; k++) {
      const last = k === n - 1;
      c.fillStyle = last ? "#d6d2c4" : "#050505"; c.fillRect((x0 + k * cw + 0.006) * d.R, (-y0 - 0.075) * d.R, (cw - 0.012) * d.R, 0.15 * d.R);
      d.text(hrs[k], x0 + (k + 0.5) * cw, y0, 0.115, 700, last ? "#0a0a0a" : INK);
    }
    c.strokeStyle = "#3a3a3a"; c.lineWidth = 0.012 * d.R; c.strokeRect((x0 - 0.01) * d.R, (-y0 - 0.085) * d.R, (n * cw + 0.02) * d.R, 0.17 * d.R);
    d.text("HOURS", 0, -0.79, 0.055, 500);
  },
  /** Two small gauges behind one window: each scale is swept by a pointer pivoted below the window (TWIN, inches). */
  twin(c, w, h, gauges) {
    const q = w / (2 * TWIN.hw), G = TWIN;
    c.fillStyle = FACE_BLACK; c.fillRect(-w / 2, -h / 2, w, h);
    gauges.forEach(({ title, under, marks, arcs = [] }, k) => {
      const px = (k ? 1 : -1) * G.gaugeX, py = G.pivotY, s = G.scale;
      for (const [f0, f1, color] of arcs) {
        c.strokeStyle = color; c.lineWidth = 0.07 * q; c.beginPath(); c.arc(px * q, -py * q, (s + 0.10) * q, (f0 * 2 - 1) * G.swing - Math.PI / 2, (f1 * 2 - 1) * G.swing - Math.PI / 2 + 1e-4); c.stroke();
      }
      for (const [frac, label, long, color] of marks) {
        const a = (frac * 2 - 1) * G.swing, dx = Math.sin(a), dy = Math.cos(a), r0 = long ? s - 0.09 : s - 0.03;
        c.strokeStyle = color ?? INK; c.lineWidth = (long ? 0.034 : 0.018) * q; c.beginPath(); c.moveTo((px + dx * r0) * q, -(py + dy * r0) * q); c.lineTo((px + dx * (s + 0.06)) * q, -(py + dy * (s + 0.06)) * q); c.stroke();
        if (label) lines(c, label, (px + dx * (s + 0.17)) * q, -(py + dy * (s + 0.17)) * q, 0.13 * q, INK, "center", 700);
      }
      lines(c, title, px * q, 0.30 * q, 0.105 * q, INK, "center", 700); lines(c, under, px * q, 0.44 * q, 0.085 * q, INK, "center", 600);
    });
    c.fillStyle = "#030303"; c.fillRect(-0.02 * q, -h / 2, 0.04 * q, h);
  },
  fuel(c, w, h) {
    const m = [[0, "E", true, RED], [0.25, "", false], [0.5, "", true], [0.75, "", false], [1, "F", true]];
    DRAW.twin(c, w, h, [{ title: "FUEL QTY", under: "LEFT TANK", marks: m }, { title: "FUEL QTY", under: "RIGHT TANK", marks: m }]);
  },
  oil(c, w, h) {
    DRAW.twin(c, w, h, [
      { title: "OIL TEMP", under: "°F", marks: [[oilTFraction(OIL_T.green[0]), "", true], [oilTFraction(170), "", false], [oilTFraction(OIL_T.red), "", true, RED]], arcs: [[oilTFraction(OIL_T.green[0]), oilTFraction(OIL_T.green[1]), GREEN]] },
      { title: "OIL PRESS", under: "PSI", marks: [[oilPFraction(0), "0", true], [oilPFraction(OIL_P.redLo), "", true, RED], [oilPFraction(OIL_P.green[0]), "", false], [oilPFraction(OIL_P.green[1]), "", false], [oilPFraction(OIL_P.redHi), "", true, RED]], arcs: [[oilPFraction(OIL_P.green[0]), oilPFraction(OIL_P.green[1]), GREEN]] }]);
  },
  amm(c, w) {
    const d = dial(c, w); d.bg();
    for (let a = -60; a <= 60; a += 10) d.tick(a, a % 30 ? 0.84 : 0.76, 0.95, a % 30 ? 0.016 : 0.03);
    d.at("60", -60, 0.56, 0.20); d.at("0", 0, 0.56, 0.20); d.at("60", 60, 0.56, 0.20);
    d.text("−", -0.44, 0.02, 0.26, 700); d.text("+", 0.44, 0.02, 0.26, 700); d.text("AMPERES", 0, -0.46, 0.11, 600);
  },
  suction(c, w) {
    const d = dial(c, w), ang = (v) => (v - 5) / 2 * 60; d.bg();
    d.arc(ang(SUCTION.green[0]), ang(SUCTION.green[1]), 0.95, 0.995, GREEN);
    for (let v = 30; v <= 70; v += 5) d.tick(ang(v / 10), v % 10 ? 0.84 : 0.76, 0.95, v % 10 ? 0.016 : 0.03);
    for (let v = 3; v <= 7; v++) d.at(String(v), ang(v), 0.56, 0.20);
    d.text("SUCTION", 0, -0.40, 0.12, 600); d.text("INCHES OF MERCURY", 0, -0.56, 0.065, 500);
  },
  clock(c, w) {
    const d = dial(c, w); d.bg();
    for (let k = 0; k < 60; k++) d.tick(k * 6, k % 5 ? 0.88 : 0.80, 0.96, k % 5 ? 0.012 : 0.03);
    for (let k = 1; k <= 12; k++) d.at(String(k), k * 30, 0.62, 0.20);
    d.text("8 DAY", 0, -0.30, 0.075, 500);
  },
  cdi(c, w) {
    const d = dial(c, w), F = CDI_FLAG; d.bg();
    c.strokeStyle = INK; c.lineWidth = 0.014 * d.R; c.beginPath(); c.arc(0, 0, 0.07 * d.R, 0, TAU); c.stroke();
    for (const s of [-1, 1]) for (let i = 1; i <= 5; i++) {
      d.dot(s * i / 5 * CDI_FULL, 0, 0.022);
      if (i % 2 === 0 || i === 5) d.dot(0, s * i / 5 * CDI_FULL, 0.018);
    }
    d.text("NAV", -0.36, 0.36, 0.075, 600); d.text("GS", 0.36, 0.36, 0.075, 600);
    c.strokeStyle = INK; c.lineWidth = 0.010 * d.R; c.strokeRect((F.x - F.hw - 0.012) * d.R, (-F.y - F.hh - 0.012) * d.R, (2 * F.hw + 0.024) * d.R, (2 * F.hh + 0.024) * d.R);
    d.text("OBS", -0.60, -0.56, 0.06, 500);
  },
  flags(c, w, h) {
    // Four tiles down the strip: blank (localizer), TO, FR, OFF (red and white bars).
    const th = h / 4; c.fillStyle = FACE_BLACK; c.fillRect(-w / 2, -h / 2, w, h);
    c.translate(0, th); c.fillStyle = "#e8e5db"; c.fillRect(-w / 2, -h / 2, w, th * 2);
    lines(c, "TO", 0, -h / 2 + th * 0.5, th * 0.62, "#0a0a0a", "center", 800); lines(c, "FR", 0, -h / 2 + th * 1.5, th * 0.62, "#0a0a0a", "center", 800);
    for (let k = 0; k < 6; k++) { c.fillStyle = k % 2 ? "#e8e5db" : RED; c.save(); c.beginPath(); c.rect(-w / 2, -h / 2 + 2 * th, w, th); c.clip(); c.translate(-w / 2 + k * w / 4 - w / 4, -h / 2 + 2 * th); c.transform(1, 0, -0.6, 1, 0, 0); c.fillRect(0, 0, w / 4 + 1, th); c.restore(); }
  },
  adf(c, w) {
    const d = dial(c, w); d.bg();
    for (let a = 0; a < 360; a += 45) d.tick(a, 0.30, 0.38, 0.016);
    d.text("ADF", 0, -0.22, 0.075, 600);
  },
  aiRing(c, w) {
    // The bank dial: sky above, earth below, the bank marks at 10, 20, 30, 60, 90 and the zero triangle.
    const d = dial(c, w); d.bg("#000");
    c.fillStyle = SKY; c.beginPath(); c.arc(0, 0, d.R * 1.02, Math.PI, TAU); c.closePath(); c.fill();
    c.fillStyle = EARTH; c.beginPath(); c.arc(0, 0, d.R * 1.02, 0, Math.PI); c.closePath(); c.fill();
    for (const a of [10, 20, 30, 60, 90]) for (const s of [-1, 1]) d.tick(s * a, a % 30 ? 0.90 : 0.84, 1.0, a % 30 ? 0.018 : 0.032, "#fff");
    c.fillStyle = "#fff"; c.beginPath(); c.moveTo(0, -0.82 * d.R); c.lineTo(-0.055 * d.R, -0.995 * d.R); c.lineTo(0.055 * d.R, -0.995 * d.R); c.closePath(); c.fill();
    c.strokeStyle = "#fff"; c.lineWidth = 0.012 * d.R; c.beginPath(); c.moveTo(-d.R * 1.02, 0); c.lineTo(d.R * 1.02, 0); c.stroke();
  },
  aiBall(c, w, h) {
    // The horizon card unrolled: v is the card's angle about the pitch axis, +-AI.span degrees over the cell's height.
    // A degree of pitch moves the horizon AI_PITCH face radii (c172-faces.js: 0.62 / 25); the card's radius is AI.cardR,
    // so a pitch line for p degrees is drawn at card angle asin(p * 0.0248 / cardR).
    const pxPerDeg = h / (2 * AI.span), yOf = (p) => -Math.asin(Math.max(-1, Math.min(1, p * (0.62 / 25) / AI.cardR))) / RAD * pxPerDeg;
    c.fillStyle = SKY; c.fillRect(-w / 2, -h / 2, w, h / 2); c.fillStyle = EARTH; c.fillRect(-w / 2, 0, w, h / 2);
    c.fillStyle = "#fff"; c.fillRect(-w / 2, -w * 0.006, w, w * 0.012);
    for (const p of [5, 10, 15, 20, 25, 30]) for (const s of [-1, 1]) {
      const y = yOf(s * p), half = (p % 10 ? 0.07 : 0.15) * w;
      c.fillRect(-half, y - w * 0.004, 2 * half, w * 0.008);
      if (p % 10 === 0) { lines(c, String(p), -half - w * 0.055, y, w * 0.058, "#fff", "center", 700); lines(c, String(p), half + w * 0.055, y, w * 0.058, "#fff", "center", 700); }
    }
    // Perspective lines on the earth, converging on the horizon's centre.
    c.strokeStyle = "rgba(255,255,255,0.55)"; c.lineWidth = w * 0.005;
    for (const a of [-60, -30, 30, 60]) { c.beginPath(); c.moveTo(0, w * 0.012); c.lineTo(Math.tan(a * RAD) * h / 2, h / 2); c.stroke(); }
  },
  compassStrip(c, w, h) {
    // The magnetic compass's card unrolled: 360 degrees across the cell, headings falling to the right (the card is read
    // from behind). u = 1 - heading / 360.
    c.fillStyle = "#070707"; c.fillRect(-w / 2, -h / 2, w, h);
    const names = { 0: "N", 90: "E", 180: "S", 270: "W" }, xOf = (deg) => w / 2 - deg / 360 * w;
    c.fillStyle = INK;
    for (let a = 0; a <= 360; a += 5) {
      const x = xOf(a), tall = a % 10 ? 0.16 : a % 30 ? 0.26 : 0.30;
      c.fillRect(x - h * 0.012, h / 2 - h * tall - h * 0.06, h * 0.024, h * tall);
      if (a % 30 === 0) { const dd = a % 360; for (const xx of dd === 0 ? [xOf(0), xOf(360)] : [x]) lines(c, names[dd] ?? String(dd / 10), xx, -h * 0.14, h * (names[dd] ? 0.44 : 0.36), INK, "center", 700); }
    }
  },
  compassFace(c, w, h) {
    // The compass's front plate round its window (the window is cut in the geometry): the two compensating screws' names beside them, and what it
    // is. (Its old legend ran under the screws' heads.) Letters 2 mm: 4 pixels from the seat.
    c.fillStyle = "#0b0b0c"; c.fillRect(-w / 2, -h / 2, w, h);
    lines(c, "N-S", -w * 0.33, h * 0.395, h * 0.095, "#b9b6ab", "center", 600); lines(c, "E-W", w * 0.33, h * 0.395, h * 0.095, "#b9b6ab", "center", 600);
  },
  hub(c, w, h) {
    // The badge in the middle of a control wheel: pressed aluminium gone dull, black behind the raised type number and rim, worn bright where
    // thumbs pass. No maker's name or mark: those are not ours to draw.
    const R = w / 2; c.fillStyle = "#0d0d0e"; c.fillRect(-R, -R, w, h);
    c.strokeStyle = "#4e4c47"; c.lineWidth = R * 0.05; c.beginPath(); c.arc(0, 0, R * 0.86, 0, 2 * Math.PI); c.stroke();
    c.strokeStyle = "#33322f"; c.lineWidth = R * 0.03; for (const y of [-0.42, 0.42]) { const x = Math.sqrt(0.74 ** 2 - y * y); c.beginPath(); c.moveTo(-x * R, y * R); c.lineTo(x * R, y * R); c.stroke(); }
    lines(c, "172", R * 0.018, R * 0.045, R * 0.72, "#2b2a28", "center", 700); lines(c, "172", 0, R * 0.025, R * 0.72, "#56544e", "center", 700);
    // (scratches, and the black rubbed through at the lower right)
    c.strokeStyle = "rgba(90,88,80,0.35)"; c.lineWidth = R * 0.012; for (let k = 0; k < 9; k++) { const a = 2.4 * k, x = R * 0.5 * Math.cos(a * 1.7), y = R * 0.5 * Math.sin(a); c.beginPath(); c.moveTo(x, y); c.lineTo(x + R * 0.22 * Math.cos(a * 3), y + R * 0.16 * Math.sin(a * 3)); c.stroke(); }
  },
  paper(c, w, h) {
    // A page of a checklist: a heading, short lines in pairs, a box, a coffee ring's arc. Words too small to read from a seat, so bars of a word's length.
    c.fillStyle = "#b9b29c"; c.fillRect(-w / 2, -h / 2, w, h); c.fillStyle = "#5d5a50"; c.fillRect(-w * 0.44, -h * 0.44, w * 0.42, h * 0.045); c.fillRect(w * 0.20, -h * 0.44, w * 0.22, h * 0.03);
    c.fillStyle = "#858071"; let r = 5; const next = () => (r = (r * 73 + 41) % 199) / 199;
    for (let j = 0; j < 24; j++) { const y = -h * 0.36 + j * h * 0.034; if (j % 6 === 5) { c.fillStyle = "#55524a"; c.fillRect(-w * 0.44, y, w * (0.18 + 0.12 * next()), h * 0.019); c.fillStyle = "#858071"; continue; }
      for (let x = -0.44; x < -0.05 - 0.12 * next();) { const l = 0.03 + 0.07 * next(); c.fillRect(x * w, y, l * w, h * 0.012); x += l + 0.014; } c.fillRect(w * 0.20, y, w * (0.06 + 0.16 * next()), h * 0.012); }
    c.strokeStyle = "#8d3a30"; c.lineWidth = h * 0.012; c.strokeRect(-w * 0.45, h * 0.26, w * 0.88, h * 0.18);
    c.strokeStyle = "rgba(120,86,48,0.35)"; c.lineWidth = h * 0.02; c.beginPath(); c.arc(w * 0.28, h * 0.10, h * 0.24, 0.4, 5.1); c.stroke();
    c.strokeStyle = "rgba(255,255,255,0.4)"; c.lineWidth = h * 0.01; c.beginPath(); c.moveTo(w * 0.05, -h / 2); c.lineTo(w * 0.052, h / 2); c.stroke();   // its fold
    aged(c, w, h, "#d2cbbb");
  },
  tape(c, w, h, T) {
    // Embossed label tape: the letters are the tape itself, stretched white, each struck a little differently; the feed's teeth mark the edges.
    c.fillStyle = "#5c1311"; c.fillRect(-w / 2, -h / 2, w, h); c.fillStyle = "#7a231e"; c.fillRect(-w / 2, -h / 2, w, h * 0.07); c.fillStyle = "#3c0a09"; c.fillRect(-w / 2, h * 0.42, w, h * 0.08);
    const t = [...T.registration]; t.forEach((ch, k) => { const x = (k - (t.length - 1) / 2) * w * 0.135, y = h * (0.03 + 0.03 * Math.sin(k * 2.7)); lines(c, ch, x + h * 0.02, y + h * 0.03, h * 0.66, "#4a0b09", "center", 700); lines(c, ch, x, y, h * 0.66, ["#ddd3c8", "#c9b4a9", "#e2dad0"][k % 3], "center", 500); });
    c.strokeStyle = "rgba(220,205,195,0.35)"; c.lineWidth = h * 0.03; c.beginPath(); c.moveTo(w * 0.40, -h * 0.4); c.lineTo(w * 0.47, h * 0.42); c.stroke();
  },
  decal(c, w, h) {
    // A printed film on the door's frame, thirty summers on: brown towards its edges, cracked across, one corner gone. (The panel's own words.)
    c.fillStyle = "#a58d57"; c.fillRect(-w / 2, -h / 2, w, h); c.fillStyle = "#c2b27f"; c.fillRect(-w * 0.47, -h * 0.455, w * 0.94, h * 0.91); c.fillStyle = "#cfc398"; c.beginPath(); c.moveTo(-w * 0.42, -h * 0.38); c.lineTo(w * 0.38, -h * 0.41); c.lineTo(w * 0.43, h * 0.25); c.lineTo(w * 0.1, h * 0.40); c.lineTo(-w * 0.43, h * 0.33); c.closePath(); c.fill();
    c.strokeStyle = "#7c2a20"; c.lineWidth = h * 0.022; c.strokeRect(-w * 0.44, -h * 0.40, w * 0.88, h * 0.80); c.fillStyle = "#7c2a20"; c.fillRect(-w * 0.44, -h * 0.40, w * 0.88, h * 0.26);
    lines(c, "NO SMOKING", 0, -h * 0.26, h * 0.17, "#d9cfa9", "center", 700); lines(c, "FASTEN\nSEAT BELTS", 0, h * 0.13, h * 0.17, "#4a3d2a", "center", 700);
    c.strokeStyle = "rgba(70,55,30,0.55)"; c.lineWidth = h * 0.010; for (const [a, b, e] of [[-0.31, -0.24, 0.05], [0.18, 0.12, -0.07], [0.36, 0.33, 0.04]]) { c.beginPath(); c.moveTo(a * w, -h / 2); c.lineTo((a + e) * w, -h * 0.1); c.lineTo(b * w, h / 2); c.stroke(); }
    aged(c, w, h, "#c4b79c");
  },
  notice(c, w, h) {
    // An owner's notice, typed, under clear film that has gone brown from its edges inward. (The words and the speed are the placard's: c172 POH section 2.)
    c.fillStyle = "#c9b988"; c.fillRect(-w / 2, -h / 2, w, h); c.fillStyle = "#d8cfae"; c.beginPath(); c.moveTo(-w * 0.47, -h * 0.36); c.lineTo(w * 0.36, -h * 0.40); c.lineTo(w * 0.43, h * 0.22); c.lineTo(w * 0.30, h * 0.40); c.lineTo(-w * 0.48, h * 0.36); c.closePath(); c.fill();
    c.strokeStyle = "#6e6238"; c.lineWidth = h * 0.035; c.strokeRect(-w * 0.475, -h * 0.37, w * 0.95, h * 0.74);
    lines(c, "MANEUVER SPEED", -w * 0.13, h * 0.02, h * 0.36, "#393426", "center", 600); lines(c, "99 KIAS", w * 0.32, h * 0.03, h * 0.38, "#443e2c", "center", 600);
  },
  amps(c, w, h) {
    // Three breaker caps side by side: 5, 10, 15 (white on black, a white ring).
    c.fillStyle = "#0a0a0a"; c.fillRect(-w / 2, -h / 2, w, h);
    ["5", "10", "15"].forEach((s, k) => { const x = -w / 2 + (k + 0.5) * w / 3; lines(c, s, x, h * 0.02, h * (s.length > 1 ? 0.46 : 0.52), INK, "center", 700); });
  },
  hourMeter(c, w, h, T) {
    c.fillStyle = "#0b0b0c"; c.fillRect(-w / 2, -h / 2, w, h);
    const s = String(T.hours).replace(".", ""), n = s.length, cw = w * 0.115, x0 = -n * cw / 2, y = -h * 0.10, ch = h * 0.34;
    c.fillStyle = "#030303"; c.fillRect(x0 - cw * 0.12, y - ch / 2 - h * 0.03, n * cw + cw * 0.24, ch + h * 0.06);
    for (let k = 0; k < n; k++) { const last = k === n - 1; c.fillStyle = last ? "#d6d2c4" : "#080808"; c.fillRect(x0 + k * cw + cw * 0.05, y - ch / 2, cw * 0.9, ch); lines(c, s[k], x0 + (k + 0.5) * cw, y + ch * 0.03, ch * 0.82, last ? "#0a0a0a" : INK, "center", 700); }
    lines(c, "HOURS", -w * 0.12, h * 0.30, h * 0.11, INK, "center", 600); lines(c, "1/10", x0 + (n - 0.5) * cw, h * 0.30, h * 0.085, INK, "center", 600);
  },
};

/**
 * Forty years on the lower strip, a moulded plastic of its own: scratches a key ring draws round the ignition and the fingers round each knob, corners knocked
 * to the pale core, a crack run in from a screw, dirt in a line along its top. [BL, WL, inches]: hard lines and chips with corners, nothing cloudy.
 */
function wearStrip(c, name, X, Y, q) {
  const h = (k) => Math.abs(Math.sin(k * 127.1 + 311.7) * 43758.5453) % 1;
  const chip = (b, w, r, k, color = "#77746b", long = 1.5) => { c.fillStyle = color; c.beginPath(); for (let j = 0; j < 7; j++) { const a = j / 7 * TAU, z = r * (0.45 + 0.55 * h(k * 9 + j)); c.lineTo(X(b + z * long * Math.cos(a)), Y(w + z * Math.sin(a))); } c.closePath(); c.fill(); };
  const line = (pts, wd, color) => { c.strokeStyle = color; c.lineWidth = wd * q; c.lineJoin = "round"; c.beginPath(); pts.forEach(([b, w], j) => (j ? c.lineTo(X(b), Y(w)) : c.moveTo(X(b), Y(w)))); c.stroke(); };
  const round = (b, w, r0, r1, n, k) => { for (let j = 0; j < n; j++) { const r = r0 + (r1 - r0) * h(k + j), a = TAU * h(k + j * 3 + 1), l = 0.3 + 0.9 * h(k + j * 5); c.strokeStyle = h(k + j * 7) > 0.6 ? "rgba(150,146,134,0.40)" : "rgba(110,107,99,0.32)"; c.lineWidth = (0.010 + 0.014 * h(k + j * 11)) * q; c.beginPath(); c.arc(X(b + 0.05 * h(j)), Y(w), r * q, a, a + l); c.stroke(); } };
  // A crack: it wanders, thins to nothing, and one lip of it catches the light.
  const crack = (b0, w0, b1, w1, k) => { const n = 14, at = (j, o) => { const t = j / n, e = (0.05 * Math.sin(k + t * 9) + 0.05 * (h(k + j) - 0.5)) * Math.sin(Math.PI * Math.min(1, t * 1.2)); return [b0 + (b1 - b0) * t + e + o, w0 + (w1 - w0) * t - e + o]; };
    for (let j = 0; j < n; j++) { line([at(j, 0), at(j + 1, 0)], 0.017 * (1 - 0.75 * j / n), "#080808"); if (h(k + j * 3) > 0.35) line([at(j, 0.013), at(j + 1, 0.013)], 0.007, "rgba(150,146,134,0.5)"); } };
  if (name === "plateSwitch") {
    round(IGNITION.bl, IGNITION.wl, 0.58, 1.25, 26, 3); round(PRIMER.bl, PRIMER.wl, 0.34, 0.5, 8, 90);
    [[IGNITION.bl + 0.42, IGNITION.wl - 0.62, 0.07], [IGNITION.bl - 0.7, IGNITION.wl - 0.2, 0.045], [-19.45, 8.1, 0.10], [-2.95, 4.75, 0.12], [-11.9, 8.22, 0.06], [-6.1, 8.24, 0.07], [-3.4, 7.2, 0.05]].forEach(([b, w, r], k) => chip(b, w, r, k + 5));
    crack(-19.3, 7.75, -18.45, 6.9, 5);
  } else if (name === "plateEngine") {
    for (const [k, r] of [["throttle", 0.5], ["mixture", 0.5], ["carbHeat", 0.45]]) round(KNOBS[k][0], KNOBS[k][1], r, r + 0.28, 12, 30 + 7 * r + KNOBS[k][0]);
    round(DIMMER.bl, DIMMER.wl, 0.38, 0.5, 8, 71);
    [[8.45, 8.12, 0.09], [1.9, 8.23, 0.06], [4.9, 8.22, 0.05], [KNOBS.mixture[0] + 0.62, KNOBS.mixture[1] - 0.4, 0.06], [KNOBS.throttle[0] - 0.55, KNOBS.throttle[1] + 0.35, 0.05], [8.5, 5.0, 0.08], [-2.6, 6.2, 0.05]].forEach(([b, w, r], k) => chip(b, w, r, k + 25));
    crack(8.35, 7.85, 7.35, 7.05, 17);
    line([[2.9, 7.3], [3.6, 7.42], [4.5, 7.40]], 0.010, "rgba(140,136,125,0.5)");
  } else {
    for (const [, b, w] of CABIN_KNOBS) round(b, w, 0.42, 0.56, 9, b);
    for (const [, b, w] of JACKS) round(b, w, 0.29, 0.5, 14, b * 2);
    [[19.4, 8.0, 0.10], [12.2, 8.22, 0.07], [16.0, 4.75, 0.08]].forEach(([b, w, r], k) => chip(b, w, r, k + 45));
  }
  c.fillStyle = "rgba(8,7,6,0.6)"; c.fillRect(X(-19.6), Y(8.28), 45 * q, 0.03 * q);
}
// ---- Plates: inches on the panel, the cell spanning (b0, w0)..(b1, w1) ---------------------------------------------------
function drawPlate(c, w, h, name, b0, w0, b1, w1, kind, T) {
  const q = w / (b1 - b0), X = (b) => -w / 2 + (b - b0) * q, Y = (wl) => -h / 2 + (w1 - wl) * q;
  const bgc = kind === "overlay" ? { plateSwitch: "#2a2927", plateEngine: "#272628", plateCabin: "#2d2b29" }[name] ?? OVERLAY : name === "placardSmoking" ? "#1a120f" : kind === "card" ? CARD : "#0b0b0c", ink = kind === "card" ? "#141414" : INK;
  c.fillStyle = bgc; c.fillRect(-w / 2, -h / 2, w, h);
  if (kind !== "overlay") { c.lineWidth = 0.012 * q; c.strokeStyle = kind === "card" ? "#555" : "#5a5953"; c.strokeRect(-w / 2 + 0.02 * q, -h / 2 + 0.02 * q, w - 0.04 * q, h - 0.04 * q); }
  if (kind === "overlay") wearStrip(c, name, X, Y, q);
  // Letters under 4 pixels from the seat (0.12 in) are thinner and greyer, as small print is: at full white and bold they read as rows of dashes.
  const label = (s, b, wl, size = 0.15, color = ink, align = "center", weight = 600) => lines(c, s, X(b), Y(wl), size * q, size < 0.12 && kind !== "card" && color === ink ? "#a8a59b" : color, align, size < 0.12 && weight === 600 ? 500 : weight);
  const mid = [(b0 + b1) / 2, (w0 + w1) / 2];
  switch (name) {
    case "plateSwitch": {
      // Legends stand under what they name, as on the airplane.
      for (const [name, legend, b, wl] of SWITCHES) if (name !== "master") label(legend, b, wl - 0.74, 0.115);
      { const [, , b, wl] = SWITCHES[0]; label("MASTER", b, wl + 0.72, 0.14); label("ALT", b - 0.17, wl - 0.58, 0.09); label("BAT", b + 0.17, wl - 0.58, 0.09); label("ON", b - 0.52, wl + 0.3, 0.10); label("OFF", b - 0.52, wl - 0.3, 0.10); }
      for (const [name, , b, wl] of SWITCHES) if (name === "strobe" || name === "landing") { label("ON", b + 0.42, wl + 0.3, 0.09); }
      for (const row of BREAKER_ROWS) row.items.forEach(([legend], k) => label(legend, row.b0 + k * row.pitch, row.wl - 0.47, 0.10));
      { const row = BREAKER_ROWS[1], x0 = row.b0 - 0.2, x1 = row.b0 + 4 * row.pitch + 0.2, y = row.wl - 0.70; c.strokeStyle = ink; c.lineWidth = 0.013 * q; for (const [a, b] of [[x0, x0 + 1.05], [x1 - 1.05, x1]]) { c.beginPath(); c.moveTo(X(a), Y(y)); c.lineTo(X(b), Y(y)); c.stroke(); } label("RADIOS", (x0 + x1) / 2, y, 0.115); }
      label("CIRCUIT BREAKERS  ·  PUSH TO RESET", -8.0, 8.08, 0.105);
      label("PRIMER", PRIMER.bl, PRIMER.wl + 0.62, 0.115); label("PUSH · LOCK", PRIMER.bl, PRIMER.wl - 0.62, 0.085);
      for (const [s, a] of IGNITION.positions) label(s, IGNITION.bl + Math.sin(a * RAD) * 1.0, IGNITION.wl + Math.cos(a * RAD) * 0.9, 0.12);
      for (const [, a] of IGNITION.positions) { c.strokeStyle = ink; c.lineWidth = 0.02 * q; c.beginPath(); c.moveTo(X(IGNITION.bl + Math.sin(a * RAD) * 0.62), Y(IGNITION.wl + Math.cos(a * RAD) * 0.62)); c.lineTo(X(IGNITION.bl + Math.sin(a * RAD) * 0.74), Y(IGNITION.wl + Math.cos(a * RAD) * 0.74)); c.stroke(); }
      break;
    }
    case "plateEngine": {
      label("CARB HEAT", KNOBS.carbHeat[0], 8.10, 0.13); label("PULL ON", KNOBS.carbHeat[0], KNOBS.carbHeat[1] - 0.78, 0.105);
      label("THROTTLE · PUSH OPEN", KNOBS.throttle[0] + 0.12, 8.10, 0.13);
      label("MIXTURE", KNOBS.mixture[0], 8.10, 0.13); label("PULL LEAN", KNOBS.mixture[0], KNOBS.mixture[1] - 1.0, 0.105);
      label("ALT STATIC AIR\nPULL ON", ALT_STATIC.bl + 0.42, ALT_STATIC.wl - 0.08, 0.10, ink, "left");
      label("PANEL LT", DIMMER.bl, DIMMER.wl + 0.50, 0.095); label("RADIO LT", DIMMER.bl, DIMMER.wl - 0.50, 0.095);
      label("WING FLAPS", 6.7, 8.10, 0.15);
      for (const [s, wl] of FLAP.detents) { label(s, FLAP.pointerBL - 0.42, wl, 0.15, ink, "right"); c.fillStyle = ink; c.fillRect(X(FLAP.pointerBL - 0.36), Y(wl) - 0.012 * q, 0.2 * q, 0.024 * q); }
      // The speeds beside the slot: 110 KIAS to 10 degrees, 85 beyond.
      label("110\nKIAS", 8.2, FLAP.upWL - 0.35, 0.105); label("85\nKIAS", 8.2, FLAP.upWL - 1.45, 0.105);
      break;
    }
    case "plateCabin":
      for (const [s, b, wl] of CABIN_KNOBS) { label(s, b, wl + 0.60, 0.115); label("PULL ON", b, wl - 0.62, 0.095); }
      for (const [s, b, wl] of JACKS) label(s, b, wl + 0.50, 0.115);
      label("12V  10A MAX", SOCKET.bl, SOCKET.wl - 0.72, 0.10);
      break;
    case "plateElt": label("ELT", b0 + 0.35, mid[1] + 0.25, 0.12); label("ON\n\nARM", b1 - 0.4, mid[1], 0.085); label("TEST / RESET", b0 + 0.75, w0 + 0.15, 0.065); break;
    case "plateLowVolt": label("LOW\nVOLTAGE", ANNUNCIATOR.bl - 0.28, mid[1], 0.115, ink, "right"); break;
    case "plateParkBrake": label("PARKING BRAKE  ·  PULL ON", mid[0], mid[1], 0.095); break;
    case "placardReg": label(T.registration, mid[0], mid[1] - 0.01, 0.27, ink, "center", 700); break;
    case "placardVa": label(`MANEUVER SPEED · 99 KIAS`, mid[0], mid[1], 0.115); break;
    case "placardManeuver": label("MANEUVERS: NORMAL CATEGORY\nNO ACROBATIC MANEUVERS\nINCLUDING SPINS APPROVED", mid[0], mid[1], 0.15, ink, "center", 500); break;
    case "placardSmoking": label("NO SMOKING", mid[0], mid[1] + 0.2, 0.19, ink, "center", 700); label("FASTEN SEAT BELTS", mid[0], mid[1] - 0.2, 0.16, ink, "center", 700); break;
    case "placardSpeeds":
      label("AIRSPEED LIMITATIONS  KIAS", mid[0], w1 - 0.22, 0.135, ink, "center", 700);
      label(`MANEUVERING  2400 LB   99\nMAX FLAPS EXTENDED   ${C172P.vfe}\nMAX STRUCTURAL CRUISE  ${C172P.vno}\nNEVER EXCEED   ${C172P.vne}`, mid[0], mid[1] - 0.14, 0.15, ink, "center", 500);
      break;
    case "placardLimits":
      label("THIS AIRPLANE MUST BE OPERATED AS A NORMAL OR UTILITY CATEGORY\nAIRPLANE IN COMPLIANCE WITH THE OPERATING LIMITATIONS STATED IN\nTHE FORM OF PLACARDS, MARKINGS AND MANUALS.\n\nNO ACROBATIC MANEUVERS APPROVED IN THE NORMAL CATEGORY.\nALTITUDE LOSS IN A STALL RECOVERY 180 FT.\nFLIGHT INTO KNOWN ICING CONDITIONS PROHIBITED.\nTHIS AIRPLANE IS CERTIFIED FOR DAY - NIGHT - VFR - IFR FLIGHT.", mid[0], mid[1], 0.15, ink, "center", 500);
      break;
    case "plateMap": label("MAP", mid[0], mid[1], 0.14); break;
    case "placardCompass": {
      // The deviation card over the altimeter [P: JA4081]: a row of courses and a row to steer.
      const dk = "#141414", cx = (k) => b0 + 0.30 + k * 0.235, rows = [["FOR", "N", "30", "60", "E", "120", "150", "S", "210", "240", "W", "300", "330"], ["STEER", "1", "29", "61", "92", "121", "149", "179", "209", "241", "272", "301", "329"]];
      label("COMPASS DEVIATION", mid[0], w1 - 0.11, 0.095, dk, "center", 700);
      rows.forEach((row, r) => row.forEach((s, k) => label(s, k ? cx(k) + 0.04 : b0 + 0.20, w1 - 0.32 - r * 0.22, k ? 0.115 : 0.085, dk, "center", r ? 500 : 700)));
      c.fillStyle = dk; for (const wl of [w1 - 0.205, w1 - 0.43]) c.fillRect(X(b0 + 0.06), Y(wl), (b1 - b0 - 0.12) * q, 0.010 * q);
      break;
    }
    default: break;
  }
}

/** Every cell's drawing by name: (c, w, h, text) with the origin at the cell's centre, clipped to the cell. */
export function cellDrawings() {
  const out = {};
  for (const n of ["paper", "tape", "decal", "notice", "asi", "alt", "kollsman", "tc", "card", "obs", "vsi", "tach", "fuel", "oil", "amm", "suction", "clock", "cdi", "flags", "adf", "aiRing", "aiBall", "compassStrip", "compassFace", "amps", "hub", "hourMeter"]) out[n] = DRAW[n];
  for (const [n, , h] of RADIOS) out[n] = (c, w, hp, T) => drawRadio(c, w, hp, n, h, T);
  for (const [n, b0, w0, b1, w1, kind] of PLATES) out[n] = (c, w, h, T) => drawPlate(c, w, h, n, b0, w0, b1, w1, kind, T);
  return out;
}

// Paint only dirty radio cells. No reference to the large static atlas survives the upload.
function radioUpdates(make, scale, initial) {
  let last;
  return (state, upload) => {
    if (!state.instruments && !state.systems) return;
    const text = radioText(state);
    if (last && text.dark === last.dark && (text.dark || (text.active === last.active && text.flightLevel === last.flightLevel))) return;
    const T = { ...initial, ...text, nav1: [text.active, initial.nav1[1]] };
    for (const [name, , h] of RADIOS) {
      if (name === "audio") continue;
      if (text.dark === (last?.dark ?? false) && !(name === "navcom1" && text.active !== last?.active)
          && !(name === "xpdr" && text.flightLevel !== last?.flightLevel)) continue;
      const r = ATLAS.cells[name], canvas = make(Math.round(r.w * scale), Math.round(r.h * scale));
      const ctx = canvas.getContext("2d");
      ctx.translate(canvas.width / 2, canvas.height / 2); ctx.scale(scale, scale);
      drawRadio(ctx, r.w, r.h, name, h, T);
      upload(canvas, Math.round(r.x * scale), Math.round(r.y * scale));
    }
    last = text;
  };
}

const AGED = { vsi: "#f4ead2", adf: "#f0e6cc", clock: "#e2dcc6", tach: "#e8e6de", tc: "#e9e7e0", cdi: "#e4e4e2", obs: "#ebe6d6", fuel: "#dcd6c2", oil: "#d8d4c6" };
/** Draw the whole atlas. See the head of this file. */
export function drawArt(makeCanvas = null, opts = {}) {
  const scale = opts.scale ?? 1, W = Math.round(ATLAS.width * scale), H = Math.round(ATLAS.height * scale), T = { ...DEFAULT_TEXT, ...(opts.text ?? {}) };
  const make = makeCanvas ?? ((w, h) => (typeof OffscreenCanvas !== "undefined" ? new OffscreenCanvas(w, h) : Object.assign(document.createElement("canvas"), { width: w, height: h })));
  const canvas = make(W, H), c = canvas.getContext("2d");
  c.fillStyle = "#0b0b0c"; c.fillRect(0, 0, W, H);
  const D = cellDrawings();
  for (const [name, r] of Object.entries(ATLAS.cells)) {
    const draw = D[name]; if (!draw) continue;
    c.save();
    // Clip a little outside the cell, so the cell's own background bleeds into the gutter (no dark fringes in the mips).
    c.beginPath(); c.rect((r.x - 3) * scale, (r.y - 3) * scale, (r.w + 6) * scale, (r.h + 6) * scale); c.clip();
    c.translate((r.x + r.w / 2) * scale, (r.y + r.h / 2) * scale); c.scale(scale, scale);
    c.lineCap = "butt"; c.lineJoin = "miter";
    draw(c, r.w, r.h, T);
    // Faces fade each in its own way: some whites have gone the colour of old paper, some are only dull.
    if (AGED[name]) { c.globalCompositeOperation = "multiply"; c.fillStyle = AGED[name]; c.fillRect(-r.w / 2 - 3, -r.h / 2 - 3, r.w + 6, r.h + 6); }
    c.restore();
  }
  return { canvas, width: W, height: H, scale, cells: ATLAS.cells, update: radioUpdates(make, scale, T) };
}
