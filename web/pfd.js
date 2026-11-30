// The flight display drawn over the outside view (README, "The interface"): one design system for everything the page
// draws on its 2D canvas. Speed tape (V-speed bands and bugs, a 6-second trend), altitude tape (trend, the altimeter
// setting in cyan), vertical speed, heading strip (the autopilot's heading bug in magenta), bank scale with the slip
// indicator, and the engine strip (quiet bars with their normal ranges; colour only when a value leaves them).
//
// The system, used by panel.js, hud-status.js and index.html's CSS (the same values as CSS custom properties there):
//   type   one family, the platform's UI sans (SF Pro on Apple), with the UI monospace only where digits must align
//          (readout boxes, the engine values); scale 9 (micro), 11 (caption), 13 (label), 15 (body), 20 (readout)
//   colour white = current value; cyan = selected (altimeter setting, flap lever); magenta = autopilot target and
//          trend vectors (as Garmin's G1000); green = normal range; amber = caution; red = warning
//   shape  one corner radius (10, 6 inside small boxes), one translucent surface, hairlines of 1 device-aligned pixel
//   grid   8 pt
// Pure layout facts are in panel.js layoutPanel (tested); the drawers here take a context in CSS pixels.
import { C172P } from "./instruments.js";

export const UI = {
  white: "#f4f6f8", dim: "rgba(244,246,248,.64)", faint: "rgba(244,246,248,.26)", cyan: "#3fd0ff", magenta: "#ff5adc",
  green: "#38d67a", amber: "#ffb020", red: "#ff4a42", surface: "rgba(10,14,20,.42)", surfaceStrong: "rgba(10,14,20,.78)",
  hair: "rgba(255,255,255,.18)", box: "#05070a", halo: "rgba(0,0,0,.55)", radius: 10, small: 6,
  font: "-apple-system, system-ui, 'SF Pro Text', 'Helvetica Neue', Arial, sans-serif",
  mono: "ui-monospace, 'SF Mono', SFMono-Regular, Menlo, monospace",
};
/** Night: the same system dimmed to a red-free warm white (CHOSEN 65 % luminance), so the display does not glare. */
export const UI_NIGHT = { ...UI, white: "#d9d2c0", dim: "rgba(217,210,192,.6)", faint: "rgba(217,210,192,.22)", surface: "rgba(6,8,10,.5)" };
export const theme = (palette) => (palette === "night" ? UI_NIGHT : UI);

/** V-speeds for the bugs (KIAS, Cessna 172P POH section 4 at 2,400 lb; marked (recalled) in instruments.js C172P where so). */
export const VBUGS = [["R", 55], ["X", 59], ["G", 65], ["Y", 73]];
/** Engine ranges (Lycoming O-320-D2J in the 172P, POH section 2 instrument markings): green bands and red limits. */
export const ENGINE_RANGES = { rpm: { green: [2100, 2700], red: 2700, max: 2800 }, oilT: { green: [100, 245], red: 245, max: 260 }, oilP: { green: [60, 90], redLo: 25, redHi: 115, max: 120 }, fuel: { max: 21.5, amber: 5, red: 2 } };

let DPR = 1;
/** The canvas's device pixels per CSS pixel, for hairline alignment (panel.js setLayout). */
export function setPixelRatio(r) { DPR = r || 1; }
/** A coordinate snapped so a line of `w` CSS pixels lies on whole device pixels. */
export const snap = (x, w = 1) => { const d = Math.round(w * DPR); return (Math.round(x * DPR) + (d % 2 ? 0.5 : 0)) / DPR; };

const rr = (c, x, y, w, h, r) => { c.beginPath(); c.moveTo(x + r, y); c.arcTo(x + w, y, x + w, y + h, r); c.arcTo(x + w, y + h, x, y + h, r); c.arcTo(x, y + h, x, y, r); c.arcTo(x, y, x + w, y, r); c.closePath(); };
const font = (size, weight = 600, mono = false) => `${weight} ${size}px ${mono ? UI.mono : UI.font}`;
function text(c, s, x, y, size, colour, align = "center", weight = 600, mono = false, halo = true) {
  c.font = font(size, weight, mono); c.textAlign = align; c.textBaseline = "middle";
  if (halo) { c.lineJoin = "round"; c.lineWidth = 3; c.strokeStyle = UI.halo; c.strokeText(s, x, y); }
  c.fillStyle = colour; c.fillText(s, x, y);
}
function surface(c, b, t, strong = false) {
  c.fillStyle = strong ? t.surfaceStrong : t.surface; rr(c, b.x, b.y, b.w, b.h, t.small); c.fill();
  c.strokeStyle = t.hair; c.lineWidth = 1; rr(c, snap(b.x) , snap(b.y), Math.round(b.w), Math.round(b.h), t.small); c.stroke();
}
function readoutBox(c, x, y, w, h, s, t, align) {
  c.fillStyle = UI.box; c.strokeStyle = t.white; c.lineWidth = 1.5; rr(c, x, y - h / 2, w, h, t.small); c.fill(); c.stroke();
  c.font = font(20, 700, true); c.fillStyle = t.white; c.textBaseline = "middle"; c.textAlign = align;
  c.fillText(s, align === "right" ? x + w - 6 : x + 6, y + 1);
}

// ---- Trends: rates filtered over about a second, projected 6 s ahead (the G1000's trend vectors) ----------------------
const trend = { t: null, kt: 0, ft: 0, dkt: 0, dft: 0 };
/** Adds `speedTrend` (kt in 6 s) and `altTrend` (ft in 6 s) to a copy of the readings. `now` in seconds. */
export function withTrends(v, now) {
  if (trend.t === null || now - trend.t > 1 || now < trend.t) { Object.assign(trend, { t: now, kt: v.airspeed, ft: v.altitude, dkt: 0, dft: 0 }); }
  else {
    const dt = now - trend.t;
    if (dt > 0) {
      const k = Math.min(1, dt / 1.0);                 // first-order filter, 1 s (CHOSEN)
      trend.dkt += k * ((v.airspeed - trend.kt) / dt - trend.dkt); trend.dft += k * ((v.altitude - trend.ft) / dt - trend.dft);
      Object.assign(trend, { t: now, kt: v.airspeed, ft: v.altitude });
    }
  }
  return { ...v, speedTrend: trend.dkt * 6, altTrend: trend.dft * 6 };
}

// ---- The drawers: (c, b, p (palette name), v (readings + extras)) --------------------------------------------------
export function speedTape(c, b, p, v) {
  const t = theme(p); surface(c, b, t);
  const mid = b.y + b.h / 2, px = b.h / 60, kt = Math.max(0, v.airspeed);
  c.save(); rr(c, b.x, b.y, b.w, b.h, t.small); c.clip();
  const y = (k) => mid - (k - kt) * px;
  const band = (from, to, colour, x, w) => { c.fillStyle = colour; c.fillRect(x, y(to), w, y(from) - y(to)); };
  const xr = b.x + b.w - 7;
  band(C172P.vs0, C172P.vfe, t.white, xr - 4, 3);
  band(C172P.vs1, C172P.vno, t.green, xr, 5);
  band(C172P.vno, C172P.vne, t.amber, xr, 5);
  band(C172P.vne, 400, t.red, xr, 5);
  c.strokeStyle = t.white; c.lineWidth = 1;
  for (let k = Math.max(0, Math.floor((kt - 32) / 5) * 5); k <= kt + 32; k += 5) {
    const yy = snap(y(k)), long = k % 10 === 0;
    c.beginPath(); c.moveTo(xr - 6 - (long ? 8 : 4), yy); c.lineTo(xr - 6, yy); c.stroke();
    if (long) text(c, String(k), xr - 18, yy, 15, t.white, "right");
  }
  // V-speed bugs (cyan: reference values set for this aircraft) on the tape's edge.
  for (const [n, s] of VBUGS) { const yy = y(s); if (yy > b.y + 6 && yy < b.y + b.h - 6) { c.fillStyle = t.cyan; c.fillRect(b.x + b.w - 3, yy - 1, 3, 2); text(c, n, b.x + b.w - 12, yy, 9, t.cyan, "center", 700); } }
  // Trend: magenta from the readout's edge to where the speed will be in 6 s.
  if (Math.abs(v.speedTrend ?? 0) > 1) { c.fillStyle = t.magenta; const y1 = y(kt + v.speedTrend); c.fillRect(xr - 3, Math.min(mid, y1), 3, Math.abs(y1 - mid)); }
  c.restore();
  readoutBox(c, b.x + 3, mid, b.w - 12, 32, String(Math.round(kt)), t, "right");
  text(c, "IAS KT", b.x + 2, b.y - 8, 10, t.dim, "left", 700);
}

export function altitudeTape(c, b, p, v) {
  const t = theme(p); surface(c, b, t);
  const mid = b.y + b.h / 2, px = b.h / 700, ft = v.altitude;
  c.save(); rr(c, b.x, b.y, b.w, b.h, t.small); c.clip();
  c.strokeStyle = t.white; c.lineWidth = 1;
  for (let a = Math.floor((ft - 380) / 20) * 20; a <= ft + 380; a += 20) {
    const yy = snap(mid - (a - ft) * px), long = a % 100 === 0;
    c.beginPath(); c.moveTo(b.x + 3, yy); c.lineTo(b.x + 3 + (long ? 9 : 5), yy); c.stroke();
    if (long) text(c, String(a), b.x + 16, yy, 14, t.white, "left");
  }
  if (Math.abs(v.altTrend ?? 0) > 10) { c.fillStyle = t.magenta; const y1 = mid - v.altTrend * px; c.fillRect(b.x, Math.min(mid, y1), 3, Math.abs(y1 - mid)); }
  c.restore();
  readoutBox(c, b.x + 5, mid, b.w - 8, 32, String(Math.round(ft / 10) * 10), t, "left");
  text(c, "ALT FT", b.x + 2, b.y - 8, 10, t.dim, "left", 700);
  // The altimeter setting (selected: cyan) under the tape.
  text(c, `${v.setting.toFixed(2)} IN`, b.x + b.w / 2, b.y + b.h + 11, 12, t.cyan, "center", 700, true);
}

/** Vertical speed: a narrow scale at the screen's edge, +-2,000 ft/min, tighter above 1,000 (as the dial). */
export function vsiScale(c, b, p, v) {
  const t = theme(p); surface(c, b, t);
  const mid = b.y + b.h / 2, half = b.h / 2 - 10;
  const yOf = (fpm) => { const a = Math.min(2000, Math.abs(fpm)), u = a <= 1000 ? a / 1000 * 0.6 : 0.6 + (a - 1000) / 1000 * 0.4; return mid - Math.sign(fpm) * u * half; };
  c.strokeStyle = t.dim; c.lineWidth = 1;
  for (const f of [-2000, -1000, -500, 0, 500, 1000, 2000]) { const yy = snap(yOf(f)); c.beginPath(); c.moveTo(b.x + (f % 1000 ? 9 : 4), yy); c.lineTo(b.x + b.w - 2, yy); c.stroke(); }
  const yy = yOf(Math.max(-2000, Math.min(2000, v.vsi)));
  c.strokeStyle = t.white; c.lineWidth = 2.5; c.lineCap = "round"; c.beginPath(); c.moveTo(b.x + b.w - 2, mid); c.lineTo(b.x + 3, yy); c.stroke(); c.lineCap = "butt";
  const fpm = Math.round(v.vsi / 50) * 50;
  if (Math.abs(fpm) >= 100) text(c, (fpm > 0 ? "+" : "−") + Math.abs(fpm), b.x + b.w, b.y - 9, 11, t.white, "right", 700, true);
}

const CARD = { 0: "N", 90: "E", 180: "S", 270: "W" };
/** Heading strip: 60 degrees across, the current heading boxed in the middle, the autopilot's bug in magenta. */
export function headingStrip(c, b, p, v) {
  const t = theme(p); surface(c, b, t);
  const cx = b.x + b.w / 2, px = b.w / 64, h = v.heading;
  c.save(); rr(c, b.x, b.y, b.w, b.h, t.small); c.clip();
  c.strokeStyle = t.white; c.lineWidth = 1;
  for (let d = Math.ceil((h - 34) / 5) * 5; d <= h + 34; d += 5) {
    const x = snap(cx + (d - h) * px), n = ((d % 360) + 360) % 360, long = n % 10 === 0;
    c.beginPath(); c.moveTo(x, b.y + b.h); c.lineTo(x, b.y + b.h - (long ? 9 : 5)); c.stroke();
    if (n % 30 === 0 && Math.abs(d - h) > 10) text(c, CARD[n] ?? String(n / 10), x, b.y + b.h - 20, 13, CARD[n] ? t.white : t.dim, "center", 700);
  }
  if (v.apHeading !== null && v.apHeading !== undefined) {
    let d = ((v.apHeading - h + 540) % 360) - 180; d = Math.max(-32, Math.min(32, d));
    const x = cx + d * px; c.fillStyle = t.magenta;
    c.beginPath(); c.moveTo(x - 6, b.y + b.h); c.lineTo(x - 6, b.y + b.h - 6); c.lineTo(x, b.y + b.h - 2); c.lineTo(x + 6, b.y + b.h - 6); c.lineTo(x + 6, b.y + b.h); c.fill();
  }
  c.restore();
  const s = String(Math.round(((h % 360) + 360) % 360) || 360).padStart(3, "0") + "°";
  c.fillStyle = UI.box; c.strokeStyle = t.white; c.lineWidth = 1.5; rr(c, cx - 28, b.y + 3, 56, 24, t.small); c.fill(); c.stroke();
  text(c, s, cx, b.y + 15.5, 16, t.white, "center", 700, true, false);
  text(c, v.headingRef === "T" ? "TRU" : "MAG", b.x + 8, b.y + 12, 9, t.dim, "left", 700, false, false);
}

/** Bank scale over the boresight: fixed marks at 10, 20, 30, 45 and 60 degrees; the sky pointer turns with the bank; the
 * slip indicator (the turn coordinator's ball, as a bar) under it. Amber past 30 degrees, red past 45. */
export function bankArc(c, b, p, v) {
  const t = theme(p), cx = b.x + b.w / 2, r = b.w / 2 - 8, cy = b.y + r + 12;
  c.strokeStyle = t.white; c.lineWidth = 1.5; c.lineCap = "round";
  c.beginPath(); c.arc(cx, cy, r, (-90 - 60) * Math.PI / 180, (-90 + 60) * Math.PI / 180); c.stroke();
  for (const a of [-60, -45, -30, -20, -10, 10, 20, 30, 45, 60]) {
    const k = (a - 90) * Math.PI / 180, l = Math.abs(a) % 30 === 0 ? 9 : 5;
    c.beginPath(); c.moveTo(cx + Math.cos(k) * r, cy + Math.sin(k) * r); c.lineTo(cx + Math.cos(k) * (r + l), cy + Math.sin(k) * (r + l)); c.stroke();
  }
  c.fillStyle = t.white; c.beginPath(); c.moveTo(cx, cy - r - 1); c.lineTo(cx - 5, cy - r - 9); c.lineTo(cx + 5, cy - r - 9); c.fill();
  const bank = Math.max(-65, Math.min(65, v.bank)), k = (-bank - 90) * Math.PI / 180, col = Math.abs(v.bank) > 45 ? t.red : Math.abs(v.bank) > 30 ? t.amber : t.white;
  const px = cx + Math.cos(k) * (r - 2), py = cy + Math.sin(k) * (r - 2), nx = Math.cos(k), ny = Math.sin(k);
  c.fillStyle = col; c.beginPath(); c.moveTo(px, py); c.lineTo(px - nx * 11 - ny * 6, py - ny * 11 + nx * 6); c.lineTo(px - nx * 11 + ny * 6, py - ny * 11 - nx * 6); c.fill();
  // Slip: the ball's displacement (degrees of tube) as the bar's offset under the pointer, 1 pt per degree.
  const off = Math.max(-12, Math.min(12, v.ball ?? 0));
  const bx = px - nx * 15 - ny * off, by = py - ny * 15 + nx * off;
  c.save(); c.translate(bx, by); c.rotate(-bank * Math.PI / 180); c.fillStyle = Math.abs(off) > 6 ? t.amber : col; c.fillRect(-7, -1.5, 14, 3); c.restore();
  c.lineCap = "butt";
}

/** The engine strip: RPM over the full width, then fuel left and right, oil temperature and pressure; each a thin bar
 * with its green range, the value white, and amber or red only out of range. */
export function engineStrip(c, b, p, v) {
  const t = theme(p), s = v.sys; surface(c, b, t);
  if (!s) return;
  const R = ENGINE_RANGES, pad = 8;
  const bar = (x, y, w, val, max, green, colour, label, shown) => {
    text(c, label, x, y - 6, 9, t.dim, "left", 700, false, false);
    text(c, shown, x + w, y - 6, 12, colour, "right", 700, true, false);
    c.fillStyle = t.faint; c.fillRect(x, y + 2, w, 3);
    if (green) { c.fillStyle = "rgba(56,214,122,.55)"; c.fillRect(x + w * green[0] / max, y + 2, w * (green[1] - green[0]) / max, 3); }
    c.fillStyle = colour === t.white ? t.white : colour; c.fillRect(x + Math.max(0, Math.min(1, val / max)) * w - 1.5, y, 3, 7);
  };
  const rpm = s.rpm, rc = rpm > R.rpm.red ? t.red : t.white;
  const w2 = (b.w - 2 * pad - 3 * 10) / 4, y1 = b.y + b.h * 0.36, y2 = b.y + b.h * 0.8;
  bar(b.x + pad, y1, b.w - 2 * pad, rpm, R.rpm.max, R.rpm.green, rc, "RPM", String(Math.round(rpm / 10) * 10));
  const fc = (g) => (g < R.fuel.red ? t.red : g < R.fuel.amber ? t.amber : t.white);
  bar(b.x + pad, y2, w2, s.fuelGal[0], R.fuel.max, null, fc(s.fuelGal[0]), "FUEL L", s.fuelGal[0].toFixed(0));
  bar(b.x + pad + (w2 + 10), y2, w2, s.fuelGal[1], R.fuel.max, null, fc(s.fuelGal[1]), "R", s.fuelGal[1].toFixed(0));
  const ot = s.oilF, op = s.oilPsi;
  bar(b.x + pad + 2 * (w2 + 10), y2, w2, ot, R.oilT.max, R.oilT.green, ot > R.oilT.red ? t.red : t.white, "OIL °F", String(Math.round(ot)));
  bar(b.x + pad + 3 * (w2 + 10), y2, w2, op, R.oilP.max, R.oilP.green, op < R.oilP.redLo || op > R.oilP.redHi ? t.red : t.white, "PSI", String(Math.round(op)));
}

/** Quantised values each drawer shows (panel.js redraws an element only when its key changes). */
export const PFD_KEYS = {
  speedTape: (v) => `${Math.round(v.airspeed * 4)}|${Math.round((v.speedTrend ?? 0) * 2)}`,
  altitudeTape: (v) => `${Math.round(v.altitude)}|${v.setting}|${Math.round((v.altTrend ?? 0) / 5)}`,
  vsiScale: (v) => Math.round(v.vsi / 5),
  headingStrip: (v) => `${Math.round(v.heading * 5)}|${v.headingRef}|${v.apHeading === null || v.apHeading === undefined ? "-" : Math.round(v.apHeading)}`,
  bankArc: (v) => `${Math.round(v.bank * 4)}|${Math.round((v.ball ?? 0) * 4)}`,
  engine: (v) => (v.sys ? `${Math.round(v.sys.rpm / 10)}|${v.sys.fuelGal.map((g) => g.toFixed(1)).join()}|${Math.round(v.sys.oilF)}|${Math.round(v.sys.oilPsi)}` : "-"),
};
export const PFD_DRAW = { speedTape, altitudeTape, vsiScale, headingStrip, bankArc, engine: engineStrip };
/** What each paints beyond its box (labels outside it), for clearing before a redraw. */
export function pfdDirty(id, b) {
  if (id === "altitudeTape" || id === "speedTape") return [{ x: b.x - 2, y: b.y - 16, w: b.w + 4, h: b.h + (id === "altitudeTape" ? 36 : 18) }];
  if (id === "vsiScale") return [{ x: b.x - 40, y: b.y - 18, w: b.w + 40, h: 16 }, { x: b.x - 1, y: b.y - 1, w: b.w + 2, h: b.h + 2 }];
  return [{ x: b.x - 2, y: b.y - 2, w: b.w + 4, h: b.h + 4 }];
}
