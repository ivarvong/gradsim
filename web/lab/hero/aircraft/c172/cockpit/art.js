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
// web/aircraft/c172-faces.js DUAL, fuel/oil fractions, SUCTION), so the printed marks and the modelled pointers
// (which panel.js poses with the same functions) cannot disagree. Limits: Cessna 172P POH section 2 as web/instruments.js
// carries them (C172P: Vso 33, Vs1 44, Vfe 85, Vno 127, Vne 158 KIAS; ENGINE: green 2100..2700, red line 2700).
// The registration is fictitious (N172GS); no maker's marks are drawn.
import { asiAngle, vsiAngle, tachAngle, tcTilt } from "../../../../../panel.js";
import { C172P, ENGINE } from "../../../../../instruments.js";
import { oilTFraction, oilPFraction, OIL_T, OIL_P, SUCTION, CDI_FULL } from "../../../../../aircraft/c172-faces.js";
import { ATLAS, PPI, FACE_MARGIN, RADIOS, RADIO_HALF, PLATES, SWITCH, SWITCHES, BREAKER, BREAKERS, IGNITION, PRIMER, DIMMER, FLAP, CABIN_KNOBS, ALT_STATIC, JACKS, SOCKET,
  KOLLSMAN_DIAL, DUAL_GEO, AI, CDI_FLAG, KNOBS } from "./panel-layout.js";

import { DEFAULT_TEXT, lines, drawRadio, radioText } from "../../../../../aircraft/c172-radios.js";
export { DEFAULT_TEXT, radioText, radioWindows, radioFurniture } from "../../../../../aircraft/c172-radios.js";

const RAD = Math.PI / 180, TAU = 2 * Math.PI;
const FONT = "'Helvetica Neue', Helvetica, Arial, sans-serif";
export const INK = "#e8e5db", FACE_BLACK = "#0a0a0b", OVERLAY = "#252629", GREEN = "#1d9a3a", YELLOW = "#e3b512", RED = "#c8161d", LIT = "#ff892e", SKY = "#2c6fb8", EARTH = "#5a3b20", CARD = "#cfc9b4";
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
    d.text("AIRSPEED", 0, 0.30, 0.085, 600); d.text("KNOTS", 0, -0.34, 0.085, 600);
  },
  alt(c, w) {
    const d = dial(c, w), K = KOLLSMAN_DIAL.window; d.bg();
    for (let k = 0; k < 50; k++) d.tick(k * 7.2, k % 5 ? 0.86 : 0.78, 0.96, k % 5 ? 0.016 : 0.028);
    for (let k = 0; k < 10; k++) d.at(String(k), k * 36, 0.62, 0.22);
    d.text("ALT", -0.26, 0.10, 0.10, 600); d.text("100 FEET", 0, 0.36, 0.062, 600);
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
    d.text("TURN COORDINATOR", 0, 0.66, 0.072, 600);
    d.text("2 MIN", 0, -0.72, 0.085, 700); d.text("NO PITCH\nINFORMATION", 0, -0.85, 0.05, 500);
    d.text("D.C.\nELEC.", 0, 0.47, 0.055, 500);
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
    d.text("VERTICAL SPEED", 0.12, 0.20, 0.068, 600); d.text("100 FEET PER MIN", 0.12, -0.20, 0.058, 500);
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
  /** A dual indicator's printed face: two scales, each swept by a pointer pivoted below (DUAL). */
  dual(c, w, title, left, right, marksL, marksR, arcsL = [], arcsR = []) {
    const d = dial(c, w), G = DUAL_GEO, s = G.scale; d.bg();
    for (const [sx, marks, name, arcs] of [[-1, marksL, left, arcsL], [1, marksR, right, arcsR]]) {
      const px = sx * G.pivotX, py = G.pivotY;
      for (const [f0, f1, color] of arcs) {
        const a0 = (f0 * 2 - 1) * G.swing, a1 = (f1 * 2 - 1) * G.swing;
        c.strokeStyle = color; c.lineWidth = 0.05 * d.R; c.beginPath(); c.arc(px * d.R, -py * d.R, (s + 0.075) * d.R, a0 - Math.PI / 2, a1 - Math.PI / 2 + 1e-4); c.stroke();
      }
      for (const [frac, label, long, color] of marks) {
        const a = (frac * 2 - 1) * G.swing, dx = Math.sin(a), dy = Math.cos(a);
        c.strokeStyle = color ?? INK; c.lineWidth = (long ? 0.03 : 0.016) * d.R; c.beginPath();
        c.moveTo((px + dx * (long ? s - 0.08 : s - 0.03)) * d.R, -(py + dy * (long ? s - 0.08 : s - 0.03)) * d.R); c.lineTo((px + dx * (s + 0.05)) * d.R, -(py + dy * (s + 0.05)) * d.R); c.stroke();
        if (label) d.text(label, px + dx * (s - 0.20), py + dy * (s - 0.20), 0.12, 700);
      }
      d.text(name, sx * 0.40, -0.34, 0.095, 700);
    }
    d.text(title, 0, -0.60, 0.085, 600);
    c.strokeStyle = INK; c.lineWidth = 0.012 * d.R; c.beginPath(); c.moveTo(0, -0.48 * d.R); c.lineTo(0, 0.62 * d.R); c.stroke();
  },
  fuel(c, w) {
    const m = [[0, "E", true, RED], [0.25, "", false], [0.5, "½", true], [0.75, "", false], [1, "F", true]];
    DRAW.dual(c, w, "FUEL QTY", "LEFT", "RIGHT", m, m);
  },
  oil(c, w) {
    DRAW.dual(c, w, "OIL", "TEMP", "PRESS",
      [[oilTFraction(OIL_T.green[0]), "", true], [oilTFraction(170), "", false], [oilTFraction(OIL_T.red), "", true, RED]],
      [[oilPFraction(0), "0", true], [oilPFraction(OIL_P.redLo), "", true, RED], [oilPFraction(OIL_P.green[0]), "", false], [oilPFraction(OIL_P.green[1]), "", false], [oilPFraction(OIL_P.redHi), "", true, RED]],
      [[oilTFraction(OIL_T.green[0]), oilTFraction(OIL_T.green[1]), GREEN]], [[oilPFraction(OIL_P.green[0]), oilPFraction(OIL_P.green[1]), GREEN]]);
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
    // The compass's front plate round its window (the window is cut in the geometry): only a legend.
    c.fillStyle = "#0b0b0c"; c.fillRect(-w / 2, -h / 2, w, h);
    lines(c, "STEER BY COMPASS CARD", 0, h * 0.40, h * 0.07, "#8f8c84", "center", 500);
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

// ---- Plates: inches on the panel, the cell spanning (b0, w0)..(b1, w1) ---------------------------------------------------
function drawPlate(c, w, h, name, b0, w0, b1, w1, kind, T) {
  const q = w / (b1 - b0), X = (b) => -w / 2 + (b - b0) * q, Y = (wl) => -h / 2 + (w1 - wl) * q;
  const bgc = kind === "overlay" ? OVERLAY : kind === "card" ? CARD : "#0b0b0c", ink = kind === "card" ? "#141414" : INK;
  c.fillStyle = bgc; c.fillRect(-w / 2, -h / 2, w, h);
  if (kind !== "overlay") { c.lineWidth = 0.012 * q; c.strokeStyle = kind === "card" ? "#555" : "#5a5953"; c.strokeRect(-w / 2 + 0.02 * q, -h / 2 + 0.02 * q, w - 0.04 * q, h - 0.04 * q); }
  const label = (s, b, wl, size = 0.15, color = ink, align = "center", weight = 600) => lines(c, s, X(b), Y(wl), size * q, color, align, weight);
  const mid = [(b0 + b1) / 2, (w0 + w1) / 2];
  switch (name) {
    case "plateSwitch": {
      SWITCHES.forEach(([, s], k) => label(s, SWITCH.b0 + k * SWITCH.pitch, 1.50, 0.13));
      ["ALT", "BAT"].forEach((s, k) => label(s, SWITCH.b0 + (k - 0.5) * 0.34, -0.14, 0.085));
      label("ON", SWITCH.b0 - 0.9, 0.95, 0.10); label("OFF", SWITCH.b0 - 0.9, 0.25, 0.10);
      const bx0 = BREAKER.b0 - 0.55, bx1 = BREAKER.b0 + (BREAKERS.length - 1) * BREAKER.pitch + 0.55;
      c.lineWidth = 0.014 * q; c.strokeStyle = ink; c.strokeRect(X(bx0), Y(-1.36), (bx1 - bx0) * q, 1.8 * q);
      BREAKERS.forEach(([s], k) => label(s, BREAKER.b0 + k * BREAKER.pitch, -1.66, 0.092));
      label("CIRCUIT BREAKERS  ·  PUSH TO RESET", (bx0 + bx1) / 2, -3.42, 0.11);
      label("PRIMER", PRIMER.bl + 0.05, PRIMER.wl - 0.95, 0.095); label("PULL", PRIMER.bl + 0.05, PRIMER.wl + 0.75, 0.08);
      break;
    }
    case "plateIgnition":
      for (const [s, a] of IGNITION.positions) label(s, IGNITION.bl + Math.sin(a * RAD) * 1.0, IGNITION.wl + Math.cos(a * RAD) * 0.9, 0.12);
      for (const [, a] of IGNITION.positions) { c.strokeStyle = ink; c.lineWidth = 0.02 * q; c.beginPath(); c.moveTo(X(IGNITION.bl + Math.sin(a * RAD) * 0.62), Y(IGNITION.wl + Math.cos(a * RAD) * 0.62)); c.lineTo(X(IGNITION.bl + Math.sin(a * RAD) * 0.74), Y(IGNITION.wl + Math.cos(a * RAD) * 0.74)); c.stroke(); }
      break;
    case "plateEngine": {
      label("CARB HEAT", KNOBS.carbHeat[0], -1.23, 0.20); label("PULL ON", KNOBS.carbHeat[0], -3.75, 0.145);
      label("THROTTLE", KNOBS.throttle[0], -1.23, 0.20); label("PUSH OPEN", KNOBS.throttle[0], -4.28, 0.145);
      label("MIXTURE", KNOBS.mixture[0], -1.23, 0.20); label("PULL LEAN", KNOBS.mixture[0], -4.18, 0.145);
      label("WING FLAPS", 6.85, -0.82, 0.20);
      for (const [s, wl] of FLAP.detents) { label(s, FLAP.pointerBL - 0.42, wl, 0.16, ink, "right"); c.fillStyle = ink; c.fillRect(X(FLAP.pointerBL - 0.36), Y(wl) - 0.012 * q, 0.2 * q, 0.024 * q); }
      // The flap indicator's white-arc reminder and the 0..10 degree range mark (110 KIAS) beside the slot.
      label("110\nKIAS", 8.15, -1.8, 0.105); label("85\nKIAS", 8.15, -2.9, 0.105);
      break;
    }
    case "plateCabin": for (const [s, b] of CABIN_KNOBS) label(s, b, -1.98, 0.115); label("PULL ON", 12.4, -4.1, 0.095); break;
    case "plateDimmer": label("PANEL LT", DIMMER.bl, -1.78, 0.10); label("RADIO LT", DIMMER.bl, -3.68, 0.10); label("INCR", DIMMER.bl + 0.95, DIMMER.wl, 0.07); break;
    case "plateAltStatic": label("ALT STATIC AIR  ·  PULL ON", mid[0], mid[1], 0.11); break;
    case "plateJacks": for (const [s, b] of JACKS) label(s, b, 2.9, 0.11); break;
    case "plateSocket": label("12V  10A MAX", SOCKET.bl, -3.5, 0.095); break;
    case "plateElt": label("ELT", b0 + 0.35, mid[1] + 0.25, 0.12); label("ON\n\nARM", b1 - 0.4, mid[1], 0.085); label("TEST / RESET", b0 + 0.75, w0 + 0.15, 0.065); break;
    case "plateLowVolt": label("LOW VOLTAGE", b0 + 0.55, mid[1], 0.12, ink, "left"); break;
    case "plateParkBrake": label("PARKING BRAKE  ·  PULL ON", mid[0], mid[1], 0.095); break;
    case "placardReg": label(T.registration, mid[0], mid[1] - 0.02, 0.44, ink, "center", 700); break;
    case "placardManeuver": label("MANEUVERS: NORMAL CATEGORY\nNO ACROBATIC MANEUVERS\nINCLUDING SPINS APPROVED", mid[0], mid[1], 0.105); break;
    case "placardSmoking": label("NO SMOKING", mid[0], mid[1] + 0.2, 0.15, ink, "center", 700); label("FASTEN SEAT BELTS", mid[0], mid[1] - 0.2, 0.12, ink, "center", 700); break;
    case "placardSpeeds":
      label("AIRSPEED LIMITATIONS  KIAS", mid[0], w1 - 0.2, 0.095, ink, "center", 700);
      label(`MANEUVERING  2400 LB   99\nMAX FLAPS EXTENDED   ${C172P.vfe}\nMAX STRUCTURAL CRUISE  ${C172P.vno}\nNEVER EXCEED   ${C172P.vne}`, mid[0], mid[1] - 0.14, 0.092);
      break;
    case "placardLimits":
      label("THIS AIRPLANE MUST BE OPERATED AS A NORMAL OR UTILITY CATEGORY\nAIRPLANE IN COMPLIANCE WITH THE OPERATING LIMITATIONS STATED IN\nTHE FORM OF PLACARDS, MARKINGS AND MANUALS.\n\nNO ACROBATIC MANEUVERS APPROVED IN THE NORMAL CATEGORY.\nALTITUDE LOSS IN A STALL RECOVERY 180 FT.\nFLIGHT INTO KNOWN ICING CONDITIONS PROHIBITED.\nTHIS AIRPLANE IS CERTIFIED FOR DAY - NIGHT - VFR - IFR FLIGHT.", mid[0], mid[1], 0.118);
      break;
    case "plateMap": label("MAP", mid[0], mid[1], 0.14); break;
    case "placardCompass": {
      const dk = "#141414", cx = (k) => b0 + 0.38 + k * 0.42;
      label("COMPASS DEVIATION", mid[0], w1 - 0.24, 0.115, dk, "center", 700);
      ["FOR", "N", "30", "60", "E", "120", "150"].forEach((s, k) => label(s, cx(k), w1 - 0.62, 0.10, dk));
      ["STEER", "001", "029", "061", "092", "121", "149"].forEach((s, k) => label(s, cx(k), w1 - 0.92, 0.095, dk, "center", 400));
      ["FOR", "S", "210", "240", "W", "300", "330"].forEach((s, k) => label(s, cx(k), w1 - 1.34, 0.10, dk));
      ["STEER", "179", "209", "241", "272", "301", "329"].forEach((s, k) => label(s, cx(k), w1 - 1.64, 0.095, dk, "center", 400));
      c.fillStyle = dk; for (const wl of [w1 - 0.44, w1 - 1.13, w1 - 1.84]) c.fillRect(X(b0 + 0.12), Y(wl), (b1 - b0 - 0.24) * q, 0.012 * q);
      break;
    }
    default: break;
  }
}

/** Every cell's drawing by name: (c, w, h, text) with the origin at the cell's centre, clipped to the cell. */
export function cellDrawings() {
  const out = {};
  for (const n of ["asi", "alt", "kollsman", "tc", "card", "obs", "vsi", "tach", "fuel", "oil", "amm", "suction", "clock", "cdi", "flags", "adf", "aiRing", "aiBall", "compassStrip", "compassFace", "amps", "hourMeter"]) out[n] = DRAW[n];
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
    c.restore();
  }
  return { canvas, width: W, height: H, scale, cells: ATLAS.cells, update: radioUpdates(make, scale, T) };
}
