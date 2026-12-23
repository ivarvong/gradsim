// The SR-71's instrument faces, drawn with the same toolkit as the Cessna's (panel.js). Both renderers use them: WebGL
// draws face, needles and counters into its panel atlas (aircraft/cockpit.js); WebGPU prints the face, moves modelled
// needles by the same scales and redraws the counters (lab/hero/aircraft/sr71/cockpit.js). No WebGL here: a worker loads it.
//
// They are the faces of ONE aircraft, 61-7976, read off the photographs that sr71-976.js was measured from (docs/
// sr71-photogrammetry.md): each scale is a table [value, clock angle] of what could be read, to about 2 degrees; figures
// and words stand where they stand there (coordinates below: pixels of a rectified picture, 139.8 to the rim's radius).
// NOT IN ANY PHOTOGRAPH, so left out or stated: the maker's names; the airspeed indicator's Mach scale (its window shows
// one figure); what the red OFF flags uncover (they show, the aircraft being unpowered; here they are away).
// NOT SIMULATED, so parked as photographed: cockpit temperature, liquid nitrogen and oxygen, tank and cabin pressure, the
// roll and yaw trims. Hydraulic and oil pressures stand at a fixed normal reading.
//
// Readings (`v`): aircraft/sr71.js cockpitReadings: the panel model's (instruments.js readPanel: airspeed, altitude,
// setting, vsi, pitch, bank, heading, turnRate, ball, trim), `v.sr` from readSr71 (Mach, KEAS, CIT, fuel, CG, per engine
// RPM, EGT, nozzle, spike, bypass, fuel flow), `v.aoa` (degrees), `v.g` (load factor), `v.cip` (psia), `v.clock` (s).
import { TOOLKIT } from "../panel.js";
import { engrave } from "./gothic.js";
import { GAUGES as PLACES } from "./sr71-976.js";

const { tick, arc, needle, hub, RAD } = TOOLKIT, label = engrave;
const PX = 139.8, CAP = 0.72;   // rectified pixels to the rim's radius; a capital's height in ems
const FACE = "#121314", GREEN = "#3fcf52", RED = "#e8586a", FLAG = "#e2552f";

/** Straight lines through a scale's table [[value, clock], ...], held at its ends. */
export function scaleOf(map) {
  return (x) => {
    if (!(x > map[0][0])) return map[0][1];
    for (let k = 1; k < map.length; k++) if (x <= map[k][0]) { const [a, p] = map[k - 1], [b, q] = map[k]; return p + (q - p) * (x - a) / (b - a); }
    return map[map.length - 1][1];
  };
}
/** The rim: a turned black ring with a worn edge, and the face inside it. */
function rim(c, r, face = FACE) {
  c.fillStyle = "#1b1c1d"; c.beginPath(); c.arc(0, 0, r, 0, 7); c.fill();
  c.strokeStyle = "#55575a"; c.lineWidth = r * 0.02; c.beginPath(); c.arc(0, 0, r * 0.975, 0, 7); c.stroke();
  c.fillStyle = face; c.beginPath(); c.arc(0, 0, r * 0.93, 0, 7); c.fill();
}
/** Drums in a window: `text` across w x h about (x, y), each figure on its own drum, `roll` (0 to 1) turning the last. */
function drums(c, x, y, w, h, text, size) {
  c.fillStyle = "#050505"; c.fillRect(x - w / 2, y - h / 2, w, h);
  const n = text.replace(".", "").length, cell = w / n; let k = 0;
  c.save(); c.beginPath(); c.rect(x - w / 2, y - h / 2, w, h); c.clip();
  for (const ch of text) {
    if (ch === ".") continue;
    const cx = x - w / 2 + cell * (k + 0.5);
    const g = c.createLinearGradient(0, y - h / 2, 0, y + h / 2); g.addColorStop(0, "#08090a"); g.addColorStop(0.5, "#26282a"); g.addColorStop(1, "#08090a");
    c.fillStyle = g; c.fillRect(cx - cell * 0.46, y - h / 2, cell * 0.92, h); label(c, ch, cx, y + size * 0.04, size, "#f2f1ea", 700); k++;
  }
  if (text.includes(".")) { c.fillStyle = "#f2f1ea"; c.beginPath(); c.arc(x - w / 2 + cell * text.indexOf("."), y + size * 0.44, size * 0.075, 0, 7); c.fill(); }
  c.restore();
}

/**
 * A round gauge. `hub`: the pointer's centre in the rectified picture; `map` its scale; `ticks`: [from, to, step, length,
 * width]; `figs`: [text, x, y] (cap height `cap`), `words`: [text, x, y, cap height]; `arcs`: [from clock, to clock,
 * colour]; `needles`: { name, value, map, len, tail, width, colour, kind }; `counter`: { x, y, w, h, cap, text(v) }.
 */
function gauge({ hub: [hx, hy], map, ticks = [], figs = [], cap = 21, words = [], arcs = [], marks = [], needles, counter = null, disc = 0, art = null, more = null }) {
  const ang = scaleOf(map), at = (x, y) => [(x - hx) / PX, (y - hy) / PX], R = 0.9;
  const layout = { numerals: figs.map(([text, x, y]) => ({ text, x: at(x, y)[0], y: at(x, y)[1], size: cap / PX / CAP })),
    words: words.map(([text, x, y, h]) => ({ text, x: at(x, y)[0], y: at(x, y)[1], size: h / PX / CAP })) };
  const hands = needles.map((n) => ({ len: 0.8, tail: 0.16, width: 0.085, colour: "#f4f3ec", kind: "spear", ...n, angle: ((f) => (v) => f(n.value(v)))(n.map ? scaleOf(n.map) : ang) }));
  const window = counter && { x: at(counter.x, counter.y)[0], y: at(counter.x, counter.y)[1], w: counter.w / PX, h: counter.h / PX };
  const g = {
    layout, needles: hands, window,
    /** `at`: where the printing stands about the rim's centre (radii); the pointer goes with it. */
    face(c, r, p, at0 = null) {
      rim(c, r);
      if (at0) { c.save(); c.beginPath(); c.arc(0, 0, r * 0.93, 0, 7); c.clip(); c.translate(at0[0] * r, at0[1] * r); }
      if (disc) { c.fillStyle = "#0d0e0f"; c.beginPath(); c.arc(0, 0, r * disc, 0, 7); c.fill(); c.strokeStyle = "#2c2e30"; c.lineWidth = r * 0.012; c.stroke(); }
      for (const [a, b, col] of arcs) { arc(c, r * (R - 0.02), a, b, r * 0.075, "#f1efe9"); arc(c, r * (R - 0.02), a, b, r * 0.05, col); }
      for (const [from, to, step, l, w] of ticks) for (let x = from; x <= to + 1e-9; x += step) tick(c, r * (R - l), r * R, ang(x), r * w, p.ink);
      for (const [a, col, l] of marks) { arc(c, r * (R - (l ?? 0.16) / 2), a - 2.6, a + 2.6, r * (l ?? 0.16), col); }
      art?.(c, r, p, at);
      for (const n of layout.numerals) label(c, n.text, n.x * r, n.y * r, n.size * r, p.ink, 700);
      for (const w of layout.words) label(c, w.text, w.x * r, w.y * r, w.size * r, p.ink, 700);
      if (window) { c.strokeStyle = "#3a3c3e"; c.lineWidth = r * 0.02; c.strokeRect((window.x - window.w / 2) * r, (window.y - window.h / 2) * r, window.w * r, window.h * r); }
      if (at0) c.restore();
    },
    /** The counter alone, in face radii about the hub. */
    drums: counter && ((c, r, v) => drums(c, window.x * r, window.y * r, window.w * r, window.h * r, counter.text(v), counter.cap / PX / CAP * r)),
    live(c, r, p, v) {
      g.drums?.(c, r, v);
      for (const n of hands) {
        needle(c, n.angle(v), r * n.len, r * n.width, n.colour, n.tail / n.len);
        if (n.kind === "stripe") { c.save(); c.rotate(n.angle(v) * RAD); c.fillStyle = "#111"; for (let y = 0.1; y < n.len; y += 0.14) { c.beginPath(); c.moveTo(-r * n.width / 2, -r * y); c.lineTo(r * n.width / 2, -r * (y + 0.05)); c.lineTo(r * n.width / 2, -r * (y + 0.11)); c.lineTo(-r * n.width / 2, -r * (y + 0.06)); c.fill(); } c.restore(); }
      }
      if (hands.length) hub(c, r * 0.13, { bezel: "#1a1b1c", dim: "#333" });
      more?.(c, r, p, v);
    },
    key: (v) => hands.map((n) => Math.round(n.angle(v) * 4)).join("|") + (counter ? "|" + counter.text(v) : ""),
    angle: (v) => hands[0].angle(v), from: map[0][1],
  };
  return g;
}

const pad = (x, n) => String(Math.max(0, Math.min(10 ** n - 1, Math.round(x)))).padStart(n, "0"), parked = (x) => () => x;
const engine = (k) => (v) => v.sr[k];
export const GAUGES = {
  // Airspeed: knots IAS, x100. The fixed white pointer reads the outer scale; the inner disc carries the Mach window.
  asi: gauge({ hub: [171, 165], map: [[0, -14], [60, 20.6], [70, 31.8], [80, 42.6], [90, 54], [100, 64.4], [110, 75.7], [120, 86.5], [150, 119], [200, 162], [300, 226], [400, 273.5], [450, 292], [500, 310], [550, 326], [600, 340.4]],
    ticks: [[60, 200, 10, 0.07, 0.016], [200, 500, 10, 0.08, 0.016], [500, 600, 50, 0.09, 0.018], [100, 600, 100, 0.12, 0.03]],
    figs: [["6", 134, 65], [".6", 206, 67], ["5", 87, 100], ["4", 63, 163], ["3", 95, 240], ["2", 205, 266], ["1.5", 264, 221], ["1", 270, 116]], cap: 21, disc: 0.64,
    words: [["KNOTS", 171, 53, 9], ["X100", 171, 65, 9], ["IAS", 168, 270, 10]], marks: [[104, RED, 0.12]],
    art(c, r) {
      c.fillStyle = "#1f2123"; c.beginPath(); c.arc(0, 0, r * 0.58, (-38 - 90) * RAD, (30 - 90) * RAD); c.arc(0, 0, r * 0.36, (30 - 90) * RAD, (-38 - 90) * RAD, true); c.fill();
      for (const [t, a] of [["MACH", -58], ["NO.", 62]]) { c.save(); c.rotate(a * RAD); label(c, t, 0, -r * 0.4, r * 0.11, "#c9c8c1", 600); c.restore(); }
      c.save(); c.rotate(296 * RAD); c.fillStyle = "#f1efe9"; for (let k = 0; k < 3; k++) c.fillRect((k - 1) * r * 0.05 - r * 0.013, -r * 0.9, r * 0.026, r * 0.16); c.restore();   // the limit pointer's bars
    },
    needles: [{ value: (v) => v.airspeed, len: 0.93, tail: 0.1, width: 0.075 }] }),
  altimeter: gauge({ hub: [158, 163], map: [[0, 0], [1000, 360]], ticks: [[0, 980, 20, 0.07, 0.014], [0, 900, 100, 0.12, 0.024]],
    figs: [["0", 154, 63], ["1", 210, 84], ["2", 246, 120], ["3", 246, 206], ["4", 210, 243], ["5", 157, 257], ["6", 101, 241], ["7", 63, 196], ["8", 64, 134], ["9", 101, 91]], cap: 24,
    words: [["ALT", 197, 139, 16], ["100 FEET", 187, 52, 5], ["1000 FEET", 124, 52, 5]], disc: 0.53,
    art(c, r, p, at) {
      const [x, y] = at(103, 165); c.save(); c.beginPath(); c.arc(0, 0, r * 0.51, Math.PI * 0.8, Math.PI * 1.2); c.arc(0, 0, r * 0.2, Math.PI * 1.2, Math.PI * 0.8, true); c.clip();
      c.strokeStyle = "#d6d4cc"; c.lineWidth = r * 0.055; for (let k = -4; k < 5; k++) { c.beginPath(); c.moveTo((x - 0.3) * r, (y + k * 0.11 + 0.2) * r); c.lineTo((x + 0.3) * r, (y + k * 0.11 - 0.2) * r); c.stroke(); } c.restore();
      c.fillStyle = "#1c1e20"; c.fillRect(r * 0.5, -r * 0.2, r * 0.3, r * 0.4);   // the barometric scale's window
      for (let k = -4; k <= 4; k++) { c.fillStyle = p.ink; c.fillRect(r * 0.72, k * r * 0.042, r * (k % 2 ? 0.05 : 0.08), r * 0.012); }
    },
    needles: [{ name: "10k", map: [[0, 0], [1e5, 360]], value: (v) => mod(v.altitude, 1e5), len: 0.88, tail: 0, width: 0.03 }, { name: "1000", map: [[0, 0], [1e4, 360]], value: (v) => mod(v.altitude, 1e4), len: 0.42, tail: 0.2, width: 0.15 },
      { name: "100", value: (v) => mod(v.altitude, 1000), len: 0.8, tail: 0.24, width: 0.075 }] }),
  ivsi: gauge({ hub: [155, 160], map: [[-6, 101], [-4, 144], [-2, 193.5], [-1, 228], [0, 270], [1, 312], [2, 346.5], [4, 396], [6, 439]],
    ticks: [[-1, 1, 0.1, 0.07, 0.014], [-6, 6, 0.5, 0.1, 0.018], [-6, 6, 1, 0.13, 0.026]],
    figs: [["0", 73, 163], ["1", 100, 101], ["2", 147, 81], ["4", 211, 99], ["6", 238, 165], ["1", 98, 220], ["2", 140, 243], ["4", 206, 225]], cap: 19,
    words: [["IVSI", 158, 127, 21], ["VERTICAL", 155, 192, 12.5], ["SPEED", 155, 212, 12.5]],
    art(c, r, p) { arc(c, r * 0.79, 79, 101, r * 0.02, p.ink); },
    needles: [{ value: (v) => v.vsi / 1000, len: 0.68, tail: 0.3, width: 0.085 }] }),
  aoa: { square: true, layout: null, ...angleOfAttack() },
  cit: gauge({ hub: [170, 160], map: [[0, 214], [100, 238], [200, 260], [300, 286], [350, 342], [400, 399], [450, 455], [500, 507]],
    ticks: [[0, 300, 50, 0.2, 0.034], [300, 500, 10, 0.12, 0.026], [350, 500, 50, 0.19, 0.036]],
    figs: [["100", 112, 216], ["200", 101, 184], ["300", 101, 143], ["350", 137, 88], ["400", 201, 88], ["450", 237, 183], ["500", 213, 234]], cap: 19,
    words: [["COMP INLET", 168, 111, 17], ["TEMP", 170, 198, 16], ["°C", 170, 223, 16]], marks: [[69, RED, 0.2]],
    needles: [{ value: (v) => v.sr.cit, len: 0.84, tail: 0.36, width: 0.13 }] }),
  cip: gauge({ hub: [168, 155], map: [[0, 192.5], [30, 518]], ticks: [[0, 30, 1, 0.12, 0.026], [0, 30, 5, 0.19, 0.036]],
    figs: [["0", 149, 226], ["5", 96, 184], ["10", 107, 102], ["15", 167, 75], ["20", 225, 100], ["25", 239, 182], ["30", 196, 226]], cap: 19,
    words: [["PSIA", 170, 203, 14], ["CIP", 172, 262, 13]], arcs: [[197, 235, RED], [127, 168, RED]], marks: [[275, GREEN, 0.18]],
    needles: [{ name: "normal", value: (v) => v.cip, len: 0.8, tail: 0.18, width: 0.1, kind: "stripe" }, { value: (v) => v.cip, len: 0.8, tail: 0.18, width: 0.075 }] }),
  accel: gauge({ hub: [155, 155], map: [[-1, 102.7], [0, 185], [3, 432]], ticks: [[-1, 3, 0.25, 0.09, 0.02], [-1, 3, 1, 0.14, 0.032]],
    figs: [["2", 149, 60], ["3", 247, 117], ["1", 80, 150], ["0", 149, 227], ["1", 247, 172]], cap: 24, words: [["ACCELERATION", 156, 96, 9], ["G UNITS", 156, 109, 9]],
    art(c, r, p) { arc(c, r * 0.84, 71, 104, r * 0.02, p.ink); label(c, "-", r * 0.55, r * 0.12, r * 0.2, p.ink, 700); },
    needles: [{ value: (v) => v.g, len: 0.8, tail: 0.3, width: 0.1 }] }),
  ckptTemp: gauge({ hub: [160, 155], map: [[30, 232.5], [160, 486]], ticks: [[30, 160, 5, 0.09, 0.02], [40, 160, 20, 0.14, 0.03]],
    figs: [["40", 95, 187], ["60", 98, 130], ["80", 133, 90], ["100", 190, 80], ["120", 238, 111], ["140", 248, 160], ["160", 238, 215]], cap: 18, words: [["°F", 175, 252, 17]], disc: 0.42,
    needles: [{ value: parked(35), len: 0.88, tail: 0.75, width: 0.045 }] }),
  trimP: gauge({ hub: [167, 145], map: [[-5, 237], [10, 366]], ticks: [[-5, 10, 1, 0.1, 0.024], [-5, 10, 5, 0.17, 0.038]],
    figs: [["10", 175, 82], ["0", 100, 145], ["5", 125, 197]], cap: 22, words: [["PITCH", 242, 130, 15], ["TRIM", 243, 166, 15]], needles: [{ value: (v) => 10 * (v.trim ?? 0), len: 0.72, tail: 0, width: 0.17 }] }),
  trimR: gauge({ hub: [168, 145], map: [[-10, 205], [9, 346]], ticks: [[-10, 9, 1, 0.12, 0.026]],
    figs: [["0", 97, 147], ["0", 240, 147], ["9", 148, 80], ["9", 194, 80]], cap: 22, words: [["ROLL", 170, 104, 15], ["TRIM", 168, 198, 15]],
    art(c, r, p) { for (let u = -10; u <= 9; u++) tick(c, r * 0.78, r * 0.9, 80 - (u * 7.3), r * 0.026, p.ink); },
    needles: [{ value: parked(0), len: 0.72, tail: 0, width: 0.17 }, { name: "right", map: [[-10, 153], [9, 14]], value: parked(0), len: 0.72, tail: 0, width: 0.17 }] }),
  trimY: gauge({ hub: [166, 145], map: [[-10, 294], [10, 426]], ticks: [[-10, 10, 1, 0.09, 0.022], [-10, 10, 5, 0.15, 0.034]],
    figs: [["10", 93, 116], ["10", 244, 124]], cap: 21, words: [["YAW", 166, 89, 16], ["R", 200, 110, 13], ["TRIM", 166, 189, 15]], needles: [{ value: parked(0), len: 0.82, tail: 0, width: 0.17 }] }),
  fuel: gauge({ hub: [160, 160], map: [[0, 257.5], [10, 282], [20, 306], [30, 330], [40, 353], [50, 377.5], [60, 402], [70, 428], [80, 455]], ticks: [[0, 80, 5, 0.09, 0.016], [0, 80, 10, 0.16, 0.026]],
    figs: [["0", 70, 186], ["10", 66, 147], ["20", 78, 105], ["30", 105, 80], ["40", 140, 66], ["50", 185, 72], ["60", 212, 97], ["70", 231, 130], ["80", 232, 171]], cap: 16,
    words: [["FUEL", 154, 86, 11], ["POUNDS", 154, 101, 11], ["X1000", 154, 115, 9]], counter: { x: 156, y: 212, w: 82, h: 28, cap: 18, text: (v) => pad(v.sr.fuel / 100, 3) + "00" },
    needles: [{ value: (v) => v.sr.fuel / 1000, len: 0.86, tail: 0, width: 0.1 }] }),
  cg: gauge({ hub: [162, 160], map: [[14, 234], [16, 265.5], [18, 297], [20, 327], [22, 358.5], [24, 391.5], [26, 425], [28, 460], [30, 497]], ticks: [[14, 30, 1, 0.12, 0.026], [14, 30, 2, 0.19, 0.036]],
    figs: [["14", 106, 216], ["16", 86, 172], ["18", 92, 128], ["20", 115, 99], ["22", 161, 86], ["24", 205, 103], ["26", 225, 135], ["28", 226, 174], ["30", 206, 214]], cap: 17,
    words: [["CG", 160, 116, 18], ["% M.A.C.", 135, 250, 13]], arcs: [[53, 140, RED]], needles: [{ value: (v) => v.sr.cg, len: 0.82, tail: 0, width: 0.12 }] }),
  tankPress: gauge({ hub: [160, 150], map: [[-2, 107], [0, 185], [1, 223], [2, 259], [3, 290], [4, 319], [5, 348], [6, 376], [7, 404], [8, 436]], ticks: [[-2, 8, 0.5, 0.09, 0.022], [-2, 8, 1, 0.15, 0.034]],
    figs: [["0", 158, 220], ["2", 87, 172], ["3", 83, 129], ["4", 103, 94], ["5", 145, 77], ["6", 184, 77], ["7", 221, 98], ["+8", 227, 141], ["-2", 227, 175]], cap: 19,
    words: [["FUEL TANK", 160, 112, 12], ["PRESS", 180, 181, 11], ["PSI", 180, 198, 11]], marks: [[347, RED, 0.12], [165, RED, 0.2]], needles: [{ value: parked(0.6), len: 0.72, tail: 0, width: 0.13 }] }),
  ln2S: gauge({ hub: [163, 160], map: [[0, 255], [10, 304.5], [20, 340], [30, 370], [40, 406.5], [50, 452]], ticks: [[0, 50, 10, 0.2, 0.04]],
    figs: [["0", 81, 184], ["10", 100, 120], ["20", 133, 95], ["30", 175, 93], ["40", 205, 120], ["50", 217, 165]], cap: 22, words: [["LIQ N", 149, 195, 17]], needles: [{ value: parked(0), len: 0.66, tail: 0, width: 0.14 }] }),
  ln2B: gauge({ hub: [157, 155], map: [[0, 234], [20, 275.5], [40, 321], [60, 366.5], [80, 414.5], [100, 468], [110, 496]], ticks: [[0, 110, 5, 0.1, 0.024], [0, 110, 10, 0.15, 0.03], [0, 100, 20, 0.21, 0.038]],
    figs: [["20", 90, 152], ["40", 104, 86], ["60", 175, 70], ["80", 230, 115], ["100", 226, 190]], cap: 20, words: [["LITERS", 155, 117, 16], ["LIQ", 153, 209, 17], ["N", 153, 245, 17]], needles: [{ value: parked(0), len: 0.9, tail: 0.4, width: 0.12 }] }),
  cabinAlt: gauge({ hub: [177, 143], map: [[0, 176], [10, 237], [20, 293], [30, 366], [40, 418], [50, 454]], ticks: [[0, 50, 1, 0.1, 0.022], [0, 50, 5, 0.17, 0.03]],
    figs: [["10", 114, 195], ["20", 107, 110], ["30", 177, 60], ["40", 251, 106], ["50", 259, 176]], cap: 23, words: [["CABIN", 180, 87, 12], ["PRESS ALT", 182, 197, 12]], needles: [{ value: parked(0), len: 0.94, tail: 0, width: 0.14 }] }),
  lox: gauge({ hub: [168, 150], map: [[0, 175], [2, 222], [4, 262], [6, 299], [8, 329], [10, 360]], ticks: [[0, 10, 0.5, 0.14, 0.03], [0, 10, 2, 0.2, 0.04]],
    figs: [["2", 121, 204], ["4", 86, 164], ["6", 81, 106], ["8", 113, 62], ["10", 168, 58]], cap: 20, words: [["LIQUID", 170, 95, 16], ["LITERS", 238, 116, 14], ["OXYGEN", 172, 184, 16]], needles: [{ value: parked(0), len: 0.88, tail: 0.3, width: 0.13 }] }),
};
const mod = (x, m) => (((x ?? 0) % m) + m) % m;
for (const [side, k] of [["L", "left"], ["R", "right"]]) {
  const e = engine(k);
  GAUGES["rpm" + side] = gauge({ hub: [158, 165], map: [[0, 0], [10, 26], [20, 53], [30, 82], [40, 111], [50, 141], [60, 171], [70, 200], [80, 225], [90, 246], [100, 266]], ticks: [[0, 100, 2, 0.1, 0.026], [0, 100, 10, 0.16, 0.034]],
    figs: [["10", 187, 91], ["20", 215, 117], ["30", 227, 153], ["40", 221, 197], ["50", 206, 227], ["60", 174, 251], ["70", 127, 251], ["80", 90, 232], ["90", 74, 205], ["100", 69, 176]], cap: 18,
    words: [["RPM", 148, 204, 16], ["X100", 148, 226, 12]], marks: [[205, RED, 0.12]],
    art(c, r, p, at) { const [x, y] = at(107, 122); c.save(); c.translate(x * r, y * r); for (let d = 0; d < 10; d++) { tick(c, r * 0.17, r * 0.2, d * 36, r * 0.018, p.ink); if (d % 1 === 0) label(c, String(d), 0.27 * r * Math.sin(d * 36 * RAD), -0.27 * r * Math.cos(d * 36 * RAD), r * 0.085, p.ink, 700); } c.restore(); },
    needles: [{ value: (v) => e(v).rpm / 100, len: 0.86, tail: 0.1, width: 0.13 }] });
  GAUGES["egt" + side] = gauge({ hub: [163, 163], map: [[0, 0], [1, 0]], words: [["EGT °C", 163, 150, 15]], needles: [], counter: { x: 170, y: 104, w: 125, h: 42, cap: 27, text: (v) => pad(e(v).egt, 3) },
    art(c, r) { c.fillStyle = "#1c1e1f"; c.beginPath(); c.arc(0, 0, r * 0.92, -Math.PI + 0.55, -0.55); c.fill(); for (const x of [-0.45, 0.4]) { c.fillStyle = "#2b2d2f"; c.fillRect(x * r, r * 0.0, r * 0.1, r * 0.36); c.fillStyle = "#050505"; c.fillRect((x + 0.025) * r, r * 0.02, r * 0.04, r * 0.32); } } });
  // The exhaust nozzle position: the simulator's fraction open on the scale's 0 to 10.
  GAUGES["noz" + side] = gauge({ hub: [163, 162], map: [[0, 182], [10, 354]], ticks: [[0, 10, 0.5, 0.1, 0.026], [0, 10, 1, 0.16, 0.034]],
    figs: [["0", 151, 246], ["1", 128, 242], ["2", 109, 233], ["3", 90, 216], ["4", 78, 193], ["5", 74, 164], ["6", 80, 132], ["7", 96, 108], ["8", 112, 95], ["9", 134, 85], ["10", 163, 81]], cap: 17,
    words: [["ENP", 148, 121, 16], ["PERCENT", 153, 195, 9], ["OPEN X 10", 153, 211, 9]],
    art(c, r, p) { for (const a of [10, 19, 27, 36, 45, 71, 131, 141, 151, 161, 171]) { c.fillStyle = p.ink; c.beginPath(); c.arc(0.84 * r * Math.sin(a * RAD), -0.84 * r * Math.cos(a * RAD), r * 0.018, 0, 7); c.fill(); } },
    needles: [{ value: (v) => e(v).nozzle * 10, len: 0.76, tail: 0, width: 0.17 }] });
  GAUGES["ff" + side] = gauge({ hub: [160, 160], map: [[0, 45], [90, 294]], ticks: [[0, 90, 5, 0.09, 0.022], [0, 90, 10, 0.17, 0.034]],
    figs: [["0", 240, 101], ["10", 241, 139], ["20", 234, 180], ["30", 217, 212], ["40", 189, 234], ["50", 149, 240], ["60", 114, 225], ["70", 88, 205], ["80", 73, 174], ["90", 77, 131]], cap: 18,
    words: [["FUEL FLOW", 155, 188, 12], ["PPH X 1000", 155, 203, 9]], counter: { x: 160, y: 98, w: 114, h: 28, cap: 20, text: (v) => pad(e(v).fuelFlow / 100, 3) + "00" }, needles: [{ value: (v) => e(v).fuelFlow / 1000, len: 0.84, tail: 0, width: 0.13 }] });
  GAUGES["oil" + side] = gauge({ hub: [150, 165], map: [[0, 160], [100, 402]], ticks: [[0, 100, 5, 0.09, 0.022], [0, 100, 20, 0.17, 0.036]],
    figs: [["0", 186, 236], ["20", 111, 236], ["40", 80, 180], ["60", 96, 107], ["80", 154, 74], ["100", 224, 104]], cap: 20,
    words: [["P.S.I.", 158, 107, 15], ["OIL PRESS.", 148, 212, 15]], arcs: [[255, 295, GREEN], [222, 235, RED]], needles: [{ value: parked(45), len: 0.8, tail: 0, width: 0.12 }] });
}
const hyd = (name, a, b) => gauge({ hub: [158, 165], map: [[0, 114], [1, 197], [2, 270], [3, 346], [4, 431]], ticks: [[0, 1.5, 0.1, 0.08, 0.02], [0, 4, 0.5, 0.12, 0.026], [3.5, 4, 0.1, 0.08, 0.02], [0, 4, 1, 0.18, 0.034]],
  figs: [["3", 145, 93], ["2", 78, 166], ["4", 228, 141]], cap: 21, words: [["HYD", 157, 115, 17], ["PRESS", 157, 137, 17], [name, 155, 203, 14], ["PSI X 1000", 155, 222, 13]],
  arcs: [[350, 397, GREEN]], marks: [[280, RED, 0.2], [58, RED, 0.2]], needles: [{ name: "right", value: parked(b), len: 0.78, tail: 0, width: 0.17, colour: "#77777a" }, { value: parked(a), len: 0.78, tail: 0, width: 0.11 }] });
GAUGES.hydA = hyd("SPIKE", 3.2, 3.15); GAUGES.hydL = hyd("SURF CONT", 3.1, 3.2);
// One gauge for both spikes and one for both forward bypass doors: a needle for each side.
const two = (f, o) => [{ name: "R", value: (v) => f(v.sr.right), colour: "#b9b8b0", ...o }, { value: (v) => f(v.sr.left), ...o, len: o.len * 0.97 }];
GAUGES.spike = gauge({ hub: [162, 160], map: [[0, 239], [26, 479.5]], ticks: [[0, 26, 1, 0.16, 0.034], [0, 25, 5, 0.21, 0.04]],
  figs: [["5", 105, 136], ["10", 129, 95], ["15", 189, 90], ["20", 225, 128], ["25", 222, 186]], cap: 20, words: [["SPIKE", 165, 113, 17], ["INCHES", 167, 194, 12], ["AFT", 222, 222, 13]], needles: two((e) => e.spike, { len: 0.8, tail: 0, width: 0.16 }) });
GAUGES.byp = gauge({ hub: [163, 152], map: [[0, 482], [100, 238]], ticks: [[0, 100, 10, 0.15, 0.034], [0, 100, 20, 0.2, 0.038]],
  figs: [["100", 118, 199], ["80", 97, 134], ["60", 139, 83], ["40", 213, 83], ["20", 243, 139]], cap: 18, words: [["FWD BYPASS", 170, 102, 12], ["DOOR", 170, 116, 11], ["PERCENT", 165, 187, 9], ["OPEN", 131, 223, 13]], needles: two((e) => e.bypass * 100, { len: 0.86, tail: 0, width: 0.17 }) });

/** The angle of attack's square case (Figure 1-12 has it round): a long pointer from the right-hand side to an arc of
 *  ticks on the left. Radii here are half the case's window. */
function angleOfAttack() {
  const at = (x, y) => [(x - 165) / PX, (y - 165) / PX], pivot = at(250, 218), map = [[-5, 250], [0, 268], [5, 285], [10, 301], [15, 316], [20, 333]], ang = scaleOf(map), ticks = [1.06, 1.17];
  const g = { needles: [{ name: null, pivot, angle: (v) => ang(v.aoa), len: 1.02, tail: 0, width: 0.17, colour: "#f4f3ec", kind: "spear" }], window: null, drums: null, pivot,
    face(c, r, p) {
      c.fillStyle = "#1b1c1d"; c.fillRect(-r, -r, 2 * r, 2 * r); c.fillStyle = FACE; TOOLKIT.roundRect(c, -r * 0.95, -r * 0.95, r * 1.9, r * 1.9, r * 0.3); c.fill();
      c.save(); c.translate(pivot[0] * r, pivot[1] * r);
      for (let a = -5; a <= 20; a++) tick(c, r * ticks[0], r * (a % 5 ? ticks[1] : ticks[1] + 0.03), ang(a), r * (a % 5 ? 0.022 : 0.032), p.ink);
      arc(c, r * 1.13, ang(14.6) - 1.4, ang(14.6) + 1.4, r * 0.2, "#e2265c"); c.restore();
      for (const [t, x, y, h] of [["20", 165, 56, 18], ["15", 120, 86, 18], ["10", 85, 130, 18], ["5", 70, 175, 18], ["0", 68, 223, 18], ["5", 74, 268, 18], ["ANGLE", 210, 127, 20], ["OF", 208, 157, 20], ["ATTACK", 208, 188, 20]]) { const [u, w] = at(x, y); label(c, t, u * r, w * r, h / PX / CAP * r, p.ink, 700); }
    },
    live(c, r, p, v) { c.save(); c.translate(pivot[0] * r, pivot[1] * r); needle(c, ang(v.aoa), r * 1.02, r * 0.17, "#f4f3ec", 0); c.restore(); },
    key: (v) => Math.round(ang(v.aoa) * 4), angle: (v) => ang(v.aoa), from: 268 };
  return g;
}
GAUGES.clock = { ...gauge({ hub: [152, 171], map: [[0, 0], [12, 360]], figs: Array.from({ length: 12 }, (_, k) => [String(k + 1), 152 + 75 * Math.sin((k + 1) * 30 * RAD), 171 - 75 * Math.cos((k + 1) * 30 * RAD)]), cap: 19,
  art(c, r, p) { c.strokeStyle = "#1f2122"; c.lineWidth = r * 0.17; c.beginPath(); c.arc(0, 0, r * 0.845, 0, 7); c.stroke(); for (let k = 0; k < 60; k++) tick(c, r * (k % 5 ? 0.7 : 0.66), r * 0.72, k * 6, r * 0.018, p.ink); },
  needles: [{ name: "hour", value: (v) => mod((v.clock ?? 0) / 3600, 12), len: 0.42, tail: 0.08, width: 0.1 }, { name: "minute", map: [[0, 0], [60, 360]], value: (v) => mod((v.clock ?? 0) / 60, 60), len: 0.64, tail: 0.1, width: 0.06 }] }) };

export const FACES = {}, LIVE = {}, KEYS = {};
for (const [id, g] of Object.entries(GAUGES)) { FACES[id] = g.face; LIVE[id] = g.live; KEYS[id] = g.key; }

// ---- The two attitude indicators ----------------------------------------------------------------------------------------
/** The main ball's surface at (longitude, latitude), light above and black below with lines converging on the pilot. For WebGL's flat ball. */
const SKY = "#c3c8c1", GROUND = "#101112";
FACES.adi = (c, r) => rim(c, r, "#1a1b1c");
LIVE.adi = (c, r, p, v) => {
  const R = r * 0.7, k = R / 57.3;
  c.save(); c.beginPath(); c.arc(0, 0, R, 0, 7); c.clip(); c.rotate(-v.bank * RAD);
  const off = Math.max(-90, Math.min(90, v.pitch)) * k;
  c.fillStyle = SKY; c.fillRect(-2 * r, -3 * r + off, 4 * r, 3 * r); c.fillStyle = GROUND; c.fillRect(-2 * r, off, 4 * r, 3 * r);
  for (let d = -80; d <= 80; d += 5) { if (!d) continue; const y = off - d * k, w = r * (d % 30 ? d % 10 ? 0.03 : 0.06 : 0.1), col = d > 0 ? "#1a1a1a" : "#ecebe4"; c.strokeStyle = col; c.lineWidth = r * 0.012; c.beginPath(); c.moveTo(-w, y); c.lineTo(w, y); c.stroke();
    if (!(d % 30)) { label(c, String(Math.abs(d) / 10), -r * 0.09, y, r * 0.1, col, 700); label(c, "0", r * 0.09, y, r * 0.1, col, 700); } }
  label(c, "CLIMB", 0, off - 45 * k, r * 0.1, "#1a1a1a", 700); label(c, "DIVE", 0, off + 45 * k, r * 0.1, "#ecebe4", 700);
  c.restore();
  for (const a of [180 - 60, 180 - 30, 180 - 20, 180 - 10, 180, 190, 200, 210, 240]) tick(c, R * 1.02, R * (a % 30 ? 1.1 : 1.16), a, r * 0.02, p.white);
  c.strokeStyle = "#f2f1ea"; c.lineWidth = r * 0.02; c.beginPath(); c.moveTo(-r * 0.16, 0); c.lineTo(-r * 0.08, r * 0.05); c.lineTo(0, 0); c.lineTo(r * 0.08, r * 0.05); c.lineTo(r * 0.16, 0); c.stroke();
};
KEYS.adi = (v) => `${Math.round(v.pitch * 10)}|${Math.round(v.bank * 10)}`;
FACES.stby = (c, r) => rim(c, r, "#1a1b1c");
LIVE.stby = (c, r, p, v) => {
  const R = r * 0.72, k = R / 40;
  c.save(); c.beginPath(); c.arc(0, 0, R, 0, 7); c.clip(); c.rotate(-v.bank * RAD); drawStandby(c, r, k, Math.max(-60, Math.min(60, v.pitch)) * k); c.restore();
  c.strokeStyle = "#f2f1ea"; c.lineWidth = r * 0.03; c.beginPath(); c.moveTo(-r * 0.4, 0); c.lineTo(-r * 0.18, 0); c.lineTo(-r * 0.09, r * 0.08); c.lineTo(0, 0); c.lineTo(r * 0.09, r * 0.08); c.lineTo(r * 0.18, 0); c.lineTo(r * 0.4, 0); c.stroke();
};
/** The standby's drum: grey sky and black ground, a line every 10 degrees, CLI-MB and DI-VE [the photograph's own break]. */
export function drawStandby(c, r, k, off) {
  c.fillStyle = "#8b9192"; c.fillRect(-2 * r, -4 * r + off, 4 * r, 4 * r); c.fillStyle = "#17191a"; c.fillRect(-2 * r, off, 4 * r, 4 * r);
  for (let d = -60; d <= 60; d += 10) { const y = off - d * k, w = r * (d ? 0.46 : 0.9), col = d > 0 ? "#17191a" : "#ecebe4"; c.fillStyle = col; c.fillRect(-w, y - r * 0.009, 2 * w, r * 0.018); }
  label(c, "CLI-MB", 0, off - 15 * k, r * 0.15, "#17191a", 700); label(c, "DI-VE", 0, off + 15 * k, r * 0.15, "#ecebe4", 700);
}
KEYS.stby = KEYS.adi;

// ---- The horizontal situation indicator: the card turns with heading under a lubber line. The course arrow lies along the
// heading and MILES and COURSE stay blank (no navigation source is modelled).
export function drawCard(c, R, p) {
  for (let h = 0; h < 360; h += 5) tick(c, R * (h % 10 ? 0.93 : 0.87), R, h, R * (h % 10 ? 0.012 : 0.02), p.ink);
  for (let h = 0; h < 360; h += 30) { c.save(); c.rotate(h * RAD); label(c, { 0: "N", 90: "E", 180: "S", 270: "W" }[h] ?? String(h / 10), 0, -R * 0.75, R * (h % 90 ? 0.195 : 0.24), p.ink, 600); c.restore(); }
}
FACES.hsi = (c, r) => rim(c, r, "#0f1011");
LIVE.hsi = (c, r, p, v) => {
  const R = r * 0.93; c.save(); c.rotate(-v.heading * RAD); drawCard(c, R, p); c.restore();
  c.fillStyle = "#1a1c1d"; c.beginPath(); c.arc(0, 0, R * 0.62, 0, 7); c.fill();
  c.strokeStyle = "#f2f1ea"; c.lineWidth = r * 0.03; c.beginPath(); c.moveTo(0, R * 0.62); c.lineTo(0, -R * 0.62); c.moveTo(-r * 0.12, 0); c.lineTo(r * 0.12, 0); c.stroke();
};
KEYS.hsi = (v) => Math.round(v.heading * 10);

// ---- The triple display: EAS, altitude and Mach on drums behind one window. Its case: 83 mm wide, 74 high.
/** The window's outline in half widths of the case, from the photograph's crop: straight sides, arched top and foot. */
export const TDI_WINDOW = (() => { const [a, b, t0, t1, u1, u0] = [-0.435, 0.50, -0.718, -0.54, 0.725, 0.907], m = (a + b) / 2, h = (b - a) / 2, o = []; for (let k = 0; k <= 12; k++) { const x = -1 + k / 6; o.push([m + x * h, t0 + (t1 - t0) * x ** 2 * Math.abs(x) ** 0.6]); } for (let k = 0; k <= 12; k++) { const x = 1 - k / 6; o.push([m + x * h, u0 + (u1 - u0) * x ** 2 * Math.abs(x) ** 0.6]); } return o; })();
const TDI_X = 0.046;
FACES.tdi = (c, r, p) => {
  c.fillStyle = "#1c1d1e"; c.fillRect(-r, -r, 2 * r, 2 * r);
  c.save(); c.beginPath(); TDI_WINDOW.forEach(([x, y], k) => (k ? c.lineTo(x * r, y * r) : c.moveTo(x * r, y * r))); c.closePath(); c.fillStyle = "#070808"; c.fill(); c.clip();
  c.fillStyle = "#1a1b1b"; c.fillRect(-0.29 * r, -r, 0.69 * r, 2 * r); c.fillStyle = "#2b2e33"; c.fillRect(-0.375 * r, -r, 0.05 * r, 2 * r); c.fillRect(0.405 * r, -r, 0.07 * r, 2 * r);   // the mask, and the glass's edges beside it
  c.restore();
  label(c, "EAS-KNOTS", TDI_X * r, -r * 0.30, r * 0.128, p.ink, 700); label(c, "ALTITUDE-FT", TDI_X * r, r * 0.27, r * 0.128, p.ink, 700, 0.13); label(c, "MACH", TDI_X * r, r * 0.84, r * 0.128, p.ink, 700, 0.14);
};
LIVE.tdi = (c, r, p, v) => {
  const h = r * 0.21, t = r * 0.21, x = TDI_X * r;
  drums(c, x, -r * 0.48, r * 0.33, h, pad(v.sr.keas, 3), t); drums(c, x, r * 0.105, r * 0.50, h, pad(Math.round(v.altitude / 50) * 50, 5), t); drums(c, x, r * 0.66, r * 0.33, h, Math.max(0, v.sr.mach).toFixed(2), t);
};
KEYS.tdi = (v) => `${Math.round(v.sr.keas)}|${Math.round(v.altitude / 50)}|${Math.round(v.sr.mach * 100)}`;

// ---- Where they are -----------------------------------------------------------------------------------------------------
/** Every instrument as measured: { plane, x, y (mm on the plane), d (the rim's diameter, mm), w, h, flange, corners }. */
export const PANEL_976 = Object.fromEntries(PLACES.map(([id, plane, x, y, w, h, flange, corners]) => [id, { plane, x, y, d: (w + h) / 2, w, h, flange: flange || null, corners }]));
/** Where each dial's printing and pointer stand about its rim's centre as the photographs show it (mm right, down): the close
 *  view of the panel slid against this model's drawing, the forward view agreeing to 0.3 mm (scripts/photogrammetry/rims.py).
 *  Mostly the dials' depth behind their rims, which is not measured one by one. */
export const SHIFT = { cit: [-0.5, -0.1], cip: [-0.9, 0.0], asi: [1.1, 0.6], altimeter: [-1.0, -0.2], clock: [-2.4, 1.2], ivsi: [-2.0, -0.7], hsi: [-0.6, 0.9], accel: [-0.3, -0.7], spike: [0.8, 1.3], byp: [-1.2, -0.2], trimP: [-1.3, 0.4], trimR: [0.0, 0.1], trimY: [0.3, -0.0], ckptTemp: [-3.4, -0.8], rpmL: [-0.7, 0.4], rpmR: [0.9, 0.2], egtL: [0.5, 0.9], egtR: [1.7, 1.1], nozL: [4.5, 0.9], nozR: [3.6, 0.7], ffL: [1.8, 1.7], ffR: [0.3, 1.8], oilL: [-0.4, 2.6], oilR: [-1.4, 2.6], hydA: [-0.7, 2.2], hydL: [-0.4, 2.5], fuel: [2.1, 0.0], cg: [-0.1, 1.0], tankPress: [0.1, -0.8], ln2S: [1.5, 0.1], ln2B: [0.3, -0.1], cabinAlt: [2.0, -1.2], lox: [-0.8, 0.7] };
/** The ones both renderers draw: [id, WebGL's atlas cell]. The two console oxygen gauges have no readable face. */
export const SR71_PANEL = [["adi", 256], ["asi", 256], ["tdi", 256], ["hsi", 256], ["altimeter", 192], ["ivsi", 192], ["fuel", 192], ["stby", 192],
  ...["aoa", "clock", "cit", "cip", "accel", "spike", "byp", "trimP", "trimR", "trimY", "ckptTemp", "rpmL", "rpmR", "egtL", "egtR", "nozL", "nozR", "ffL", "ffR", "oilL", "oilR", "hydA", "hydL", "cg", "tankPress", "ln2S", "ln2B", "cabinAlt", "lox"].map((id) => [id, 128])];
