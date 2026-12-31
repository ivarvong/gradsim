// Both renderers use the same physical trays, controls, legends and live receiver.
import { pressureAltitude } from "../instruments.js";

const TAU = 2 * Math.PI;
const FONT = "'Helvetica Neue', Helvetica, Arial, sans-serif";
const INK = "#e8e5db", LIT = "#ff892e";
export const RADIO_BL = 3.6, RADIO_HALF = 3.05;   // the trays are 6.25 in wide (D-EEKL); the faces a little less
/** The stack, top to foot: [name, WL of its centre, height]. The top (WL 18.85), the audio panel's height and the two
 *  2.45 in NAV/COMs are JA4081's and D-EEKL's; the two under them are ours (both aircraft carry other makes there). */
export const RADIOS = [["audio", 18.05, 1.6], ["navcom1", 16.0, 2.45], ["navcom2", 13.5, 2.45], ["adfRx", 11.3, 1.85], ["xpdr", 9.5, 1.65]];
export const DEFAULT_TEXT = { registration: "N172GS", hours: "02417.3", com1: ["118.30", "121.70"], nav1: ["110.50", "114.10"], com2: ["124.85", "121.50"], nav2: ["112.30", "108.90"], adf: "350", xpdr: "1200" };

/** Seven-segment characters (digits, minus, blank) with a decimal point: drawn as slanted bars, height h, at left x, baseline y. Returns the advance. */
const SEG = { 0: "abcdef", 1: "bc", 2: "abdeg", 3: "abcdg", 4: "bcfg", 5: "acdfg", 6: "acdefg", 7: "abc", 8: "abcdefg", 9: "abcdfg", "-": "g", " ": "" };
function seg7(c, str, x, y, h, color, ghost = "rgba(255,90,20,0.10)") {
  const w = h * 0.52, t = h * 0.14, sl = 0.10, gap = h * 0.02, adv = w + h * 0.22;
  const bar = (x0, y0, x1, y1) => {   // a hexagonal bar between two points
    const dx = x1 - x0, dy = y1 - y0, l = Math.hypot(dx, dy), ux = dx / l, uy = dy / l, px = -uy * t / 2, py = ux * t / 2, e = t / 2;
    c.beginPath(); c.moveTo(x0 + ux * gap, y0 + uy * gap); c.lineTo(x0 + ux * (gap + e) + px, y0 + uy * (gap + e) + py); c.lineTo(x1 - ux * (gap + e) + px, y1 - uy * (gap + e) + py);
    c.lineTo(x1 - ux * gap, y1 - uy * gap); c.lineTo(x1 - ux * (gap + e) - px, y1 - uy * (gap + e) - py); c.lineTo(x0 + ux * (gap + e) - px, y0 + uy * (gap + e) - py); c.closePath(); c.fill();
  };
  let cx = x;
  for (const ch of String(str)) {
    if (ch === ".") { c.fillStyle = color; c.beginPath(); c.arc(cx - h * 0.09, y - t / 2, t * 0.62, 0, TAU); c.fill(); continue; }
    const on = SEG[ch] ?? "";
    const P = (fx, fy) => [cx + fx * w + (1 - fy) * h * sl, y - (1 - fy) * h];   // fy 0 top .. 1 bottom
    const S = { a: [P(0, 0), P(1, 0)], b: [P(1, 0), P(1, 0.5)], c: [P(1, 0.5), P(1, 1)], d: [P(0, 1), P(1, 1)], e: [P(0, 0.5), P(0, 1)], f: [P(0, 0), P(0, 0.5)], g: [P(0, 0.5), P(1, 0.5)] };
    for (const k of "abcdefg") { c.fillStyle = on.includes(k) ? color : ghost; bar(...S[k][0], ...S[k][1]); }
    cx += adv;
  }
  return cx - x;
}
/** The double arrow that swaps a radio's two frequencies, on its key. */
function swap(c, x, y, r, color) { c.strokeStyle = color; c.fillStyle = color; c.lineWidth = r * 0.28; c.beginPath(); c.moveTo(x - r * 0.7, y); c.lineTo(x + r * 0.7, y); c.stroke(); for (const s of [-1, 1]) { c.beginPath(); c.moveTo(x + s * r * 1.25, y); c.lineTo(x + s * r * 0.45, y - r * 0.55); c.lineTo(x + s * r * 0.45, y + r * 0.55); c.closePath(); c.fill(); } }
/** Each box is another year's: its face, its print, the line round its edge. */
const TRIM = { audio: ["#19181a", "#c9c5b8", "#3b3a3b"], navcom1: ["#0e0e10", INK, "#2a2a2c"], navcom2: ["#1d1c1b", "#c4beab", "#46443f"], adfRx: ["#26272a", "#d8d5ca", "#141416"], xpdr: ["#121215", "#d9d6cc", "#333336"] };
const seg7Width = (str, h) => [...String(str)].filter((ch) => ch !== ".").length * (h * 0.52 + h * 0.22);

function rr(c, x, y, w, h, r) { r = Math.min(r, w / 2, h / 2); c.beginPath(); c.moveTo(x + r, y); c.arcTo(x + w, y, x + w, y + h, r); c.arcTo(x + w, y + h, x, y + h, r); c.arcTo(x, y + h, x, y, r); c.arcTo(x, y, x + w, y, r); c.closePath(); }
export function lines(c, s, x, y, px, color, align = "center", weight = 600, lead = 1.12) {
  c.font = `${weight} ${px}px ${FONT}`; c.textAlign = align; c.textBaseline = "middle"; c.fillStyle = color;
  String(s).split("\n").forEach((line, i, all) => c.fillText(line, x, y + (i - (all.length - 1) / 2) * px * lead));
}

// ---- Radio faces: inches from the face's centre, x right, y up -------------------------------------------------------
/** The lit windows of each radio (inches about the face's centre): [x0, y0, x1, y1]; panel.js cuts and recesses them. */
export function radioWindows(name, h) {
  if (name === "navcom1" || name === "navcom2") return [[-2.78, 0.02 * h, -0.12, 0.40 * h], [0.12, 0.02 * h, 2.78, 0.40 * h]];
  if (name === "adfRx") return [[-2.78, 0.02 * h, 0.9, 0.40 * h]];
  if (name === "xpdr") return [[-1.5, 0.0, 1.5, 0.40 * h]];
  return [];
}
/** Knobs and buttons of each radio, for the geometry: { knobs: [[x, y, r, concentric]], buttons: [[x, y, w, h, legend]] }. */
export function radioFurniture(name, h) {
  if (name === "audio") return { knobs: [], buttons: ["COM 1", "COM 2", "BOTH", "NAV 1", "NAV 2", "MKR", "ADF", "SPKR"].map((s, k) => [-2.45 + k * 0.7, -0.16, 0.5, 0.36, s]) };
  if (name === "navcom1" || name === "navcom2") return { knobs: [[-2.4, -0.24 * h, 0.27, true], [2.3, -0.24 * h, 0.27, true]], buttons: [[-0.42, -0.27 * h, 0.5, 0.26, "<>"], [0.42, -0.27 * h, 0.5, 0.26, "<>"]], caps: true, light: name === "navcom2" ? ["<>"] : null };
  if (name === "adfRx") return { knobs: [[-2.4, -0.24 * h, 0.25, false], [2.3, -0.24 * h, 0.27, true]], buttons: ["ADF", "BFO", "FRQ", "FLT/ET", "SET/RST"].map((s, k) => [-1.3 + k * 0.65, -0.27 * h, 0.56, 0.28, s]) };
  return { knobs: [[-2.5, -0.26 * h, 0.22, false]], caps: true, light: "01234567", buttons: [[-2.3, 0.2 * h, 0.7, 0.34, "IDENT"], [2.3, 0.2 * h, 0.7, 0.34, "VFR"], ...Array.from({ length: 8 }, (_, k) => [-1.33 + k * 0.38, -0.27 * h, 0.32, 0.27, String(k)])] };
}
export function drawRadio(c, w, hpx, name, h, T) {
  const p = w / (2 * RADIO_HALF), px = (x) => x * p, py = (y) => -y * p;
  const [face, print, rim] = TRIM[name];
  c.fillStyle = face; c.fillRect(-w / 2, -hpx / 2, w, hpx);
  rr(c, -w / 2 + 0.04 * p, -hpx / 2 + 0.04 * p, w - 0.08 * p, hpx - 0.08 * p, 0.08 * p); c.lineWidth = 0.012 * p; c.strokeStyle = rim; c.stroke();
  // Its edges are knocked bright where the tray slides past the rack, more on some boxes than on others.
  c.fillStyle = "#6a675f"; for (let k = 0; k < 9; k++) { const u = Math.abs(Math.sin(k * 12.9 + h * 71) * 4375.5) % 1, l = 0.04 + 0.16 * (u * 7 % 1), top = k % 3 ? -1 : 1; if (u < 0.75) c.fillRect(px((u / 0.75 - 0.5) * 5.9), top * hpx / 2 - (top > 0 ? 0.03 * p : 0), l * p, (0.012 + 0.02 * (u * 13 % 1)) * p); }
  const txt = (s, x, y, size, color = INK, align = "center", weight = 600) => lines(c, s, px(x), py(y), size * p * (size < 0.1 ? 1.25 : 1), size < 0.1 ? "#a39f94" : color === INK ? print : color, align, size < 0.1 ? 500 : weight);   // small print is greyer and thinner
  for (const [x0, y0, x1, y1] of radioWindows(name, h)) { c.fillStyle = name === "navcom2" ? "#1b0a05" : "#120603"; c.fillRect(px(x0) - 0.03 * p, py(y1) - 0.03 * p, (x1 - x0 + 0.06) * p, (y1 - y0 + 0.06) * p); }
  const lit = (s, xc, yc, hh) => { if (!s || T.dark) return; const ww = seg7Width(s, hh * p); seg7(c, s, px(xc) - ww / 2, py(yc) + hh * p / 2, hh * p, LIT); };
  const litText = (s, x, y, size) => !T.dark && lines(c, s, px(x), py(y), size * p, LIT, "center", 700);
  const F = radioFurniture(name, h);
  // The keys' caps: drawn on the face just where each stands, which it hides; panel.js lays this print on the key.
  if (F.caps) F.buttons.forEach(([x, y, bw, bh, s], k) => {
    const pale = F.light?.includes(s); c.fillStyle = pale ? ["#b9b4a4", "#aca692", "#b3ad9c"][k % 3] : "#2f2f31"; c.fillRect(px(x - bw / 2), py(y + bh / 2), bw * p, bh * p);
    if (s === "<>") swap(c, px(x), py(y), 0.10 * p, pale ? "#26241f" : "#aaa699"); else lines(c, s, px(x), py(y), (s.length > 1 ? 0.13 : 0.19) * p, pale ? "#201f1b" : "#b9b5a8", "center", 700);
  });
  if (name === "audio") {
    txt("AUDIO", -2.72, 0.42, 0.085, INK, "left");
    F.buttons.forEach(([x, y, , , s]) => txt(s, x, y + 0.36, 0.095));
  } else if (name === "navcom1" || name === "navcom2") {
    const f = name === "navcom1" ? [...T.com1, ...T.nav1] : [...T.com2, ...T.nav2], y0 = 0.02 * h, y1 = 0.40 * h, ym = (y0 + y1) / 2;
    lit(f[0], -2.12, ym, 0.30); lit(f[1], -0.78, ym, 0.30); lit(f[2], 0.78, ym, 0.30); lit(f[3], 2.12, ym, 0.30);
    txt("COMM", -2.12, y0 - 0.13, 0.085); txt("STBY", -0.78, y0 - 0.13, 0.085); txt("NAV", 0.78, y0 - 0.13, 0.085); txt("STBY", 2.12, y0 - 0.13, 0.085);
    txt("OFF · VOL\nPULL TEST", -1.9, -0.24 * h, 0.075, INK, "left"); txt("VOL\nPULL IDENT", 1.8, -0.24 * h, 0.075, INK, "right");
    txt(name === "navcom1" ? "NAV / COMM 1" : "NAV / COMM 2", 0, -0.42 * h + 0.02, 0.075);
  } else if (name === "adfRx") {
    const y0 = 0.02 * h, y1 = 0.40 * h, ym = (y0 + y1) / 2;
    lit(T.adf, -2.0, ym, 0.32); litText("ADF", -0.95, ym + 0.14, 0.13); litText("FLT", -0.3, ym - 0.12, 0.13); lit("0.12", 0.35, ym - 0.10, 0.17);
    txt("ADF", 1.9, ym, 0.16); txt("OFF · VOL", -2.4, -0.24 * h + 0.43, 0.07);
    F.buttons.forEach(([x, y, , , s]) => txt(s, x, y + 0.24, 0.07));
  } else {
    const y0 = 0, y1 = 0.40 * h, ym = (y0 + y1) / 2;
    lit(T.xpdr, 0.25, ym, 0.36); litText("ALT", -1.05, ym + 0.13, 0.12); litText(T.flightLevel ?? "FL 025", -0.98, ym - 0.14, 0.12);
    txt("OFF  SBY  ON  ALT", -2.5, -0.26 * h + 0.36, 0.06, INK, "center");
    txt("TRANSPONDER", 2.2, -0.27 * h, 0.07);
  }
}

// Use the receiver frequency even when its signal is flagged. GPS has no VHF frequency.
// Mode C uses pressure altitude, independent of the altimeter setting.
export function radioText(state) {
  const freq = state.instruments?.nav?.freq;
  const pressure = state.snapshot?.static_indicated ?? state.snapshot?.static_pressure;
  const level = pressure > 0 ? Math.round(pressureAltitude(pressure) / 30.48) : null;
  return { dark: (state.systems?.volts ?? 28) < 18, active: freq > 0 ? freq.toFixed(2) : "",
    flightLevel: level === null ? "" : "FL " + String(level).padStart(3, "0") };
}
