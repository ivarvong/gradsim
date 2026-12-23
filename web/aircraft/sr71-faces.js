// The SR-71's instrument faces, drawn with the same toolkit as the Cessna's (panel.js) into the 3D panel's atlas.
// Both renderers use them: WebGL draws face and needle (aircraft/cockpit.js); WebGPU prints the face and moves modelled
// needles by the same scales (lab/hero/aircraft/sr71/cockpit.js reads GAUGES). No WebGL here, so a worker can load it.
// Layout after SR-71A-1 Flight Manual Figure 1-12 ("Center instrument panel - forward cockpit") and Figure 1-13
// ("Instrument side panels"); scales and markings APPROXIMATE (read off those figures), switch-level detail omitted.
//
// Readings (`v`): aircraft/sr71.js cockpitReadings: the panel model's readings (instruments.js readPanel: airspeed,
// altitude, setting, vsi, pitch, bank, heading, turnRate, ball, trim), `v.sr` from readSr71 (Mach, KEAS, CIT, fuel, CG,
// per engine RPM, EGT, nozzle, spike, bypass, fuel flow), `v.aoa` (degrees), `v.g` (normal load factor), `v.cip`
// (psia), `v.clock` (s).
import { TOOLKIT } from "../panel.js";

const { tick, label, arc, bezel, needle, hub, polar, roundRect, aircraftSymbol, RAD } = TOOLKIT;

/**
 * Where a round gauge's words go, in radii: { numerals: [{ text, x, y }], words: [{ text, y, size }] }. Each numeral stands
 * just inside its tick whatever its width. The caption takes the largest type, and the fewest lines, that keep it off the
 * numerals, the hub and the ticks: below the hub, or above it where the scale leaves no room (the vertical speed's).
 * Widths are bounds (0.7 em a letter, 0.62 a figure: wider than Helvetica or DejaVu bold), so no canvas is needed.
 */
const NUMERAL = 0.17, TICKS = 0.71;   // the numerals' type; the major ticks' inner end
export function gaugeLayout({ title, unit = "", side = "", figures }) {
  const boxes = [], numerals = figures.map(({ text, clock }) => {
    const w = text.length * 0.62 * NUMERAL / 2, h = 0.38 * NUMERAL, s = Math.sin(clock * RAD), c = -Math.cos(clock * RAD), R = TICKS - 0.04 - Math.abs(s) * w - Math.abs(c) * h;
    boxes.push([s * R - w, c * R - h, s * R + w, c * R + h]);
    return { text, x: s * R, y: c * R };
  });
  boxes.push([-0.13, -0.13, 0.13, 0.13]);
  if (side) boxes.push([-0.08, -0.42, 0.08, -0.26]);
  const clear = (w, h, y) => Math.hypot(w, Math.abs(y) + h) < TICKS - 0.01 && boxes.every(([a, b, c, d]) => w + 0.03 < a || -w - 0.03 > c || y + h + 0.03 < b || y - h - 0.03 > d);
  const place = (lines, sizes, from, to) => {
    const total = sizes.reduce((a, x) => a + x * 1.15, 0), step = from < to ? 0.01 : -0.01;
    for (let y0 = from; step > 0 ? y0 <= to : y0 >= to; y0 += step) {
      let y = y0 - total / 2; const out = [];
      for (let k = 0; k < lines.length; k++) { y += sizes[k] * 0.575; if (!clear(lines[k].length * 0.35 * sizes[k], sizes[k] * 0.38, y)) break; out.push({ text: lines[k], y, size: sizes[k] }); y += sizes[k] * 0.575; }
      if (out.length === lines.length) return out;
    }
    return null;
  };
  const words = title.split(" "), breaks = [[title]];
  for (let k = 1; k < words.length; k++) breaks.push([words.slice(0, k).join(" "), words.slice(k).join(" ")]);
  breaks.sort((a, b) => a.length - b.length || Math.max(...a.map((t) => t.length)) - Math.max(...b.map((t) => t.length)));
  for (let size = 0.13; size > 0.075; size -= 0.005) for (const lines of breaks) {
    const together = place([...lines, ...(unit ? [unit] : [])], [...lines.map(() => size), ...(unit ? [size * 0.85] : [])], 0.3, 0.56);
    if (together) return { numerals, words: together };
    const above = side ? null : place(lines, lines.map(() => size), -0.26, -0.5), below = unit ? place([unit], [size * 0.85], 0.2, 0.6) : [];
    if (above && below) return { numerals, words: [...above, ...below] };
  }
  throw new Error("no room for " + title);
}

/** A round gauge: `from` clock angle (degrees clockwise from 12) of `min`, `sweep` degrees to `max`. */
function gauge({ title, unit = "", min, max, from = 225, sweep = 270, major, minor, every, scale = 1, arcs = [], value, quantum, side = "" }) {
  const ang = (x) => from + (Math.max(min, Math.min(max, x)) - min) / (max - min) * sweep, figures = [];
  for (let x = min; x <= max + 1e-9; x += every) figures.push({ text: String(Math.round(x / scale * 10) / 10), clock: ang(x) });
  const layout = gaugeLayout({ title, unit, side, figures });
  return {
    layout,
    face(c, r, p) {
      bezel(c, r, p);
      const R = r * 0.86;
      for (const [a, b, col] of arcs) arc(c, R - r * 0.05, ang(a), ang(b), r * 0.08, p[col]);
      for (let x = min; x <= max + 1e-9; x += minor) {
        const isMajor = Math.abs(x / major - Math.round(x / major)) < 1e-6;
        tick(c, R - (isMajor ? r * 0.15 : r * 0.08), R, ang(x), isMajor ? r * 0.03 : r * 0.016, p.ink);
      }
      for (const n of layout.numerals) label(c, n.text, n.x * r, n.y * r, r * NUMERAL, p.ink);
      for (const w of layout.words) label(c, w.text, 0, w.y * r, w.size * r, p.dim, w.text === unit ? 500 : 600);
      if (side) label(c, side, 0, -r * 0.34, r * 0.17, p.ink, 700);
    },
    live(c, r, p, v) { needle(c, ang(value(v)), r * 0.8, r * 0.08, p.needle); hub(c, r * 0.09, p); },
    key: (v) => Math.round(value(v) / quantum),
    /** The needle's clock angle (degrees clockwise from 12) for a set of readings. */
    angle: (v) => ang(value(v)), from: ang(min),
  };
}

/** A rectangular counter window with figures (the triple display's drums, the fuel totaliser). */
function counter(c, x, y, w, h, text, p, size) {
  c.fillStyle = "#000"; c.fillRect(x, y, w, h);
  c.strokeStyle = p.dim; c.lineWidth = Math.max(1, h * 0.04); c.strokeRect(x, y, w, h);
  c.fillStyle = p.white; c.font = `700 ${size}px ui-monospace, Menlo, monospace`; c.textAlign = "center"; c.textBaseline = "middle";
  c.fillText(text, x + w / 2, y + h / 2 + size * 0.04);
}

export const GAUGES = {
  asi: gauge({ title: "KNOTS", min: 50, max: 550, major: 50, minor: 10, every: 100, from: 210, sweep: 300, arcs: [[450, 550, "red"]], value: (v) => v.airspeed, quantum: 0.5 }),
  ivsi: gauge({ title: "VERTICAL SPEED", unit: "1000 FPM", min: -6, max: 6, from: 100, sweep: 340, major: 1, minor: 0.5, every: 2, value: (v) => v.vsi / 1000, quantum: 0.005 }),
  aoa: gauge({ title: "ANGLE OF ATTACK", min: -5, max: 20, major: 5, minor: 1, every: 5, from: 240, sweep: 240, value: (v) => v.aoa, quantum: 0.05 }),
  cit: gauge({ title: "COMP INLET", unit: "TEMP °C", min: 0, max: 500, major: 100, minor: 25, every: 100, from: 225, sweep: 270, arcs: [[427, 500, "red"]], value: (v) => v.sr.cit, quantum: 1 }),
  cip: gauge({ title: "COMP INLET", unit: "PSIA", min: 0, max: 30, major: 5, minor: 1, every: 10, from: 225, sweep: 270, value: (v) => v.cip, quantum: 0.05 }),
  accel: gauge({ title: "G", min: -3, max: 6, major: 1, minor: 0.5, every: 3, from: 225, sweep: 270, arcs: [[3.5, 6, "red"]], value: (v) => v.g, quantum: 0.01 }),
  fuel: gauge({ title: "FUEL", unit: "LB x1000", min: 0, max: 80, major: 10, minor: 5, every: 20, from: 225, sweep: 270, value: (v) => v.sr.fuel / 1000, quantum: 0.1 }),
  cg: gauge({ title: "C.G.", unit: "% MAC", min: 14, max: 30, major: 2, minor: 1, every: 4, from: 225, sweep: 270, arcs: [[16, 17, "yellow"], [25, 26, "yellow"]], value: (v) => v.sr.cg, quantum: 0.02 }),
  hydA: gauge({ title: "HYD A B", unit: "PSI x1000", min: 0, max: 4, major: 1, minor: 0.5, every: 1, value: () => 3.2, quantum: 1 }),
  hydL: gauge({ title: "HYD L R", unit: "PSI x1000", min: 0, max: 4, major: 1, minor: 0.5, every: 1, value: () => 3.1, quantum: 1 }),
};
for (const [side, k] of [["L", "left"], ["R", "right"]]) {
  GAUGES["rpm" + side] = gauge({ title: "RPM", unit: "x1000", side, min: 0, max: 8, major: 1, minor: 0.5, every: 2, arcs: [[7.1, 7.45, "green"], [7.45, 8, "red"]], value: (v) => v.sr[k].rpm / 1000, quantum: 0.005 });
  GAUGES["egt" + side] = gauge({ title: "EGT", unit: "°C x100", side, min: 0, max: 10, major: 1, minor: 0.5, every: 2, arcs: [[8.6, 10, "red"]], value: (v) => v.sr[k].egt / 100, quantum: 0.02 });
  GAUGES["noz" + side] = gauge({ title: "NOZZLE", unit: "% OPEN", side, min: 0, max: 100, major: 25, minor: 5, every: 50, from: 240, sweep: 240, value: (v) => v.sr[k].nozzle * 100, quantum: 0.5 });
  GAUGES["ff" + side] = gauge({ title: "FUEL FLOW", unit: "PPH x1000", side, min: 0, max: 80, major: 10, minor: 5, every: 20, value: (v) => v.sr[k].fuelFlow / 1000, quantum: 0.1 });
  GAUGES["oil" + side] = gauge({ title: "OIL", unit: "PSI", side, min: 0, max: 100, major: 20, minor: 10, every: 40, value: () => 45, quantum: 1 });
  GAUGES["spike" + side] = gauge({ title: "SPIKE", unit: "IN AFT", side, min: 0, max: 26, major: 2, minor: 1, every: 6, from: 210, sweep: 300, value: (v) => v.sr[k].spike, quantum: 0.05 });
  GAUGES["byp" + side] = gauge({ title: "FWD BYPASS", unit: "% OPEN", side, min: 0, max: 100, major: 25, minor: 5, every: 50, from: 240, sweep: 240, value: (v) => v.sr[k].bypass * 100, quantum: 0.5 });
}

export const FACES = {}, LIVE = {}, KEYS = {};
for (const [id, g] of Object.entries(GAUGES)) { FACES[id] = g.face; LIVE[id] = g.live; KEYS[id] = g.key; }

// Attitude director: a ball, light grey sky and black ground (the SR-71's ADI), pitch ladder every 10 degrees,
// bank scale, fixed miniature aircraft; CLIMB / DIVE legends (Figure 1-12 item 19).
FACES.adi = (c, r, p) => { bezel(c, r, p); };
LIVE.adi = (c, r, p, v) => {
  const R = r * 0.84, k = r * 0.022;
  c.save(); c.beginPath(); c.arc(0, 0, R, 0, 7); c.clip();
  c.rotate(-v.bank * RAD);
  const off = Math.max(-90, Math.min(90, v.pitch)) * k;
  c.fillStyle = "#b9bdc0"; c.fillRect(-2 * r, -3 * r + off, 4 * r, 3 * r);
  c.fillStyle = "#151617"; c.fillRect(-2 * r, off, 4 * r, 3 * r);
  c.strokeStyle = p.white; c.lineWidth = Math.max(1.5, r * 0.02); c.beginPath(); c.moveTo(-2 * r, off); c.lineTo(2 * r, off); c.stroke();
  for (let d = -80; d <= 80; d += 10) {
    if (!d) continue;
    const y = off - d * k, w = d % 30 ? r * 0.16 : r * 0.3, col = d > 0 ? "#202020" : p.white;
    c.strokeStyle = col; c.lineWidth = Math.max(1, r * 0.014); c.beginPath(); c.moveTo(-w, y); c.lineTo(w, y); c.stroke();
    if (!(d % 30)) { label(c, String(Math.abs(d)), -w - r * 0.1, y, r * 0.08, col, 700); label(c, String(Math.abs(d)), w + r * 0.1, y, r * 0.08, col, 700); }
  }
  label(c, "CLIMB", 0, off - r * 0.5, r * 0.08, "#202020", 700); label(c, "DIVE", 0, off + r * 0.5, r * 0.08, p.white, 700);
  c.restore();
  for (const a of [-60, -30, -20, -10, 0, 10, 20, 30, 60]) tick(c, R * 1.0, R * 1.08, a, r * 0.025, p.white);
  c.strokeStyle = "#ffb21e"; c.lineWidth = Math.max(2.5, r * 0.04); c.lineCap = "round";
  c.beginPath(); c.moveTo(-r * 0.55, 0); c.lineTo(-r * 0.18, 0); c.lineTo(-r * 0.09, r * 0.09); c.moveTo(r * 0.55, 0); c.lineTo(r * 0.18, 0); c.lineTo(r * 0.09, r * 0.09); c.stroke();
  c.fillStyle = "#ffb21e"; c.beginPath(); c.arc(0, 0, r * 0.035, 0, 7); c.fill();
};
KEYS.adi = (v) => `${Math.round(v.pitch * 10)}|${Math.round(v.bank * 10)}`;
// Horizontal situation indicator: compass card turning with heading, lubber line, aircraft symbol; course arrow on the
// heading (no navigation source is modelled), MILES and COURSE windows blank.
FACES.hsi = (c, r, p) => { bezel(c, r, p); counter(c, -r * 0.78, -r * 0.92, r * 0.42, r * 0.2, "---", p, r * 0.12); counter(c, r * 0.36, -r * 0.92, r * 0.42, r * 0.2, "---", p, r * 0.12); };
LIVE.hsi = (c, r, p, v) => {
  const R = r * 0.8;
  c.save(); c.rotate(-v.heading * RAD);
  for (let h = 0; h < 360; h += 5) tick(c, R - (h % 10 ? r * 0.06 : r * 0.12), R, h, h % 10 ? r * 0.012 : r * 0.022, p.ink);
  for (let h = 0; h < 360; h += 30) { c.save(); c.rotate(h * RAD); label(c, { 0: "N", 90: "E", 180: "S", 270: "W" }[h] ?? String(h / 10), 0, -(R - r * 0.22), r * 0.13, p.ink); c.restore(); }
  c.restore();
  c.fillStyle = p.yellow; c.beginPath(); c.moveTo(0, -R * 0.95); c.lineTo(-r * 0.05, -R * 0.72); c.lineTo(r * 0.05, -R * 0.72); c.fill();
  c.strokeStyle = p.yellow; c.lineWidth = r * 0.025; c.beginPath(); c.moveTo(0, -R * 0.72); c.lineTo(0, R * 0.72); c.stroke();
  aircraftSymbol(c, r * 0.22, p.white);
};
KEYS.hsi = (v) => Math.round(v.heading * 10);
// Triple display indicator (Figure 1-12 item 43): KEAS, altitude and Mach on counters.
FACES.tdi = (c, r, p) => {
  c.fillStyle = p.bezel; roundRect(c, -r, -r, 2 * r, 2 * r, r * 0.08); c.fill();
  label(c, "EAS - KNOTS", 0, -r * 0.48, r * 0.1, p.dim, 600); label(c, "ALTITUDE - FT", 0, r * 0.02, r * 0.1, p.dim, 600); label(c, "MACH", 0, r * 0.6, r * 0.1, p.dim, 600);
};
LIVE.tdi = (c, r, p, v) => {
  counter(c, -r * 0.42, -r * 0.86, r * 0.84, r * 0.3, String(Math.round(v.sr.keas)).padStart(3, "0"), p, r * 0.22);
  counter(c, -r * 0.7, -r * 0.36, r * 1.4, r * 0.3, String(Math.max(0, Math.round(v.altitude / 10) * 10)).padStart(5, "0"), p, r * 0.22);
  counter(c, -r * 0.42, r * 0.22, r * 0.84, r * 0.3, v.sr.mach.toFixed(2), p, r * 0.22);
};
KEYS.tdi = (v) => `${Math.round(v.sr.keas)}|${Math.round(v.altitude / 10)}|${Math.round(v.sr.mach * 100)}`;
// Clock and the three trim indicators (small).
FACES.clock = (c, r, p) => { bezel(c, r, p); for (let h = 0; h < 12; h++) tick(c, r * 0.68, r * 0.84, h * 30, r * 0.04, p.ink); };
LIVE.clock = (c, r, p, v) => { const t = (v.clock ?? 0) / 3600; needle(c, (t % 12) * 30, r * 0.5, r * 0.08, p.needle); needle(c, (t * 60 % 60) * 6, r * 0.78, r * 0.05, p.needle); hub(c, r * 0.07, p); };
KEYS.clock = (v) => Math.floor((v.clock ?? 0) / 10);
const trimGauge = (title, f) => ({ face(c, r, p) { bezel(c, r, p); for (let a = -60; a <= 60; a += 20) tick(c, r * 0.6, r * 0.82, a, r * 0.03, p.ink); label(c, title, 0, r * 0.35, r * 0.15, p.dim, 600); },
  live(c, r, p, v) { needle(c, this.angle(v), r * 0.75, r * 0.08, p.needle); hub(c, r * 0.08, p); }, key: (v) => Math.round(f(v) * 200),
  angle: (v) => Math.max(-1, Math.min(1, f(v))) * 60, from: 0 });
for (const [id, g] of Object.entries({ trimP: trimGauge("PITCH", (v) => v.trim ?? 0), trimR: trimGauge("ROLL", () => 0), trimY: trimGauge("YAW", () => 0) })) { GAUGES[id] = g; FACES[id] = g.face; LIVE[id] = (...a) => g.live(...a); KEYS[id] = g.key; }

/** The SR-71's instruments: id, centre on Figure 1-12 (pixels of the 1528 x 2139 scan at 110 dpi), diameter in pixels,
 * and the atlas cell size. Side-panel instruments (Figure 1-13) are placed on the right console: `side`. */
export const SR71_PANEL = [
  ["adi", 750, 690, 235, 256], ["hsi", 750, 885, 220, 256], ["tdi", 540, 880, 170, 256], ["asi", 510, 680, 205, 256],
  ["altimeter", 965, 690, 170, 192], ["ivsi", 965, 880, 170, 192], ["aoa", 615, 415, 110, 128], ["clock", 965, 515, 125, 128],
  ["cit", 370, 680, 115, 128], ["cip", 370, 880, 100, 128], ["accel", 555, 1040, 90, 128],
  ["spikeL", 240, 1165, 100, 128], ["spikeR", 345, 1165, 100, 128], ["bypL", 455, 1165, 100, 128], ["bypR", 560, 1165, 100, 128],
  ["trimP", 380, 1250, 80, 128], ["trimR", 480, 1250, 80, 128], ["trimY", 575, 1250, 80, 128],
  ["rpmL", 1115, 705, 110, 128], ["rpmR", 1235, 705, 110, 128], ["egtL", 1115, 875, 100, 128], ["egtR", 1235, 875, 100, 128],
  ["nozL", 1125, 995, 100, 128], ["nozR", 1240, 995, 100, 128], ["ffL", 1125, 1110, 100, 128], ["ffR", 1240, 1110, 100, 128],
  ["oilL", 1125, 1235, 100, 128], ["oilR", 1240, 1235, 100, 128], ["hydA", 1010, 1110, 100, 128], ["hydL", 1010, 1230, 100, 128],
  ["fuel", 0, 0, 0, 192, "side"], ["cg", 0, 0, 0, 128, "side"],
];
