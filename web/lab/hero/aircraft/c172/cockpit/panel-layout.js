// The instrument panel's layout: where everything is on the panel's face, and the art atlas's cells. Pure data, shared
// by the geometry (panel.js) and the artwork (art.js); no canvas, no kernel.
//
// PANEL COORDINATES: (BL, WL) in inches on the panel's face as web/aircraft/c172-cabin.js has them (onPanel(BL, WL)):
// BL right of the centreline, WL the waterline (the face leans 6 degrees, so an inch of WL is 1 / cos(6 deg) inches up
// the face). The positions of the instruments, the radio trays, the control wheels and the engine controls are that
// file's (INSTRUMENTS, YOKE, KNOBS).
//
// WHERE THE POSITIONS COME FROM (docs/c172-photogrammetry.md, "The panel"): [P] measured on the photographs of two real
// 172Ps, JA4081 (the reference airplane) and D-EEKL, +/- 0.4 in up and 0.7 across; [V] seen in a photograph, its place
// judged by eye; [E] estimated: no photograph we have shows it. Everything right of the radios but the control wheel and
// the cabin heat knob is [E].
import { INSTRUMENTS, YOKE, KNOBS } from "../../../../../aircraft/c172-cabin.js";
import { PANEL } from "../../../../../aircraft/c172-geometry.js";

export { INSTRUMENTS, YOKE, KNOBS, PANEL };
export const R3 = 3.125 / 2, R2 = 1.0;
/** The ADF, under the second course indicator [P]; it is present only in the detailed cabin. */
export const EXTRA_INSTRUMENTS = [["adf", -2.2, 10.05, R3]];
export const ALL_INSTRUMENTS = [...INSTRUMENTS, ...EXTRA_INSTRUMENTS];
export const instrument = (name) => { const q = ALL_INSTRUMENTS.find((i) => i[0] === name); return { name, bl: q[1], wl: q[2], r: q[3] }; };
/** The spare instrument hole's cover, third row [V: JA4081, and a 172N; D-EEKL has an intercom in it]. */
export const BLANK = { bl: -5.75, wl: 10.05, r: R3 };

/** The left panel's moulded cover, which carries every flight and engine instrument: from the left wall to the radios, from
 *  under the glareshield to the lower strip [P: right edge BL 0.0 to 0.5, foot WL 7.7 to 8.4]. Its top follows the panel's. */
export const FLIGHT_PLATE = { b0: -19.65, w0: 8.42, b1: 0.3, w1: 19.7, r: 0.5, top: 0.12 };
/** The radio stack: trays at BL 3.6, [name, WL of centre, height], and the faces' half width. */
import { RADIO_BL, RADIO_HALF, RADIOS } from "../../../../../aircraft/c172-radios.js";
export { RADIO_BL, RADIO_HALF, RADIOS };
/** The switches: [name, legend, BL, WL]. The master, red and split, at the left [P]; four white rockers in the lower row and
 *  the two lamps' above their right end [P]; the avionics switch left of the breakers [V: a 172N]. */
export const SWITCHES = [["master", "MASTER", -16.8, 7.15], ["avionics", "AVN\nPWR", -12.75, 5.75], ["pitot", "PITOT\nHT", -5.55, 5.7], ["nav", "NAV\nLT", -4.87, 5.7], ["beacon", "BCN\nLT", -4.19, 5.7], ["strobe", "STROBE\nLT", -3.51, 5.7],
  ["taxi", "TAXI\nLT", -3.86, 7.45], ["landing", "LDG\nLT", -3.18, 7.45]];
/** Circuit breakers in two rows [P: both rows' ends and pitch; the legends read on D-EEKL, some amperes estimated]:
 *  [legend, amperes], BL = b0 + k * pitch at the row's WL. */
export const BREAKER_ROWS = [
  { b0: -10.95, pitch: 0.76, wl: 7.2, items: [["ALT", 15], ["FLAP", 10], ["PITOT\nHT", 10], ["INST", 5], ["INT\nLT", 5], ["NAV\nLT", 5], ["BCN\nLT", 10], ["LAND\nLT", 15], ["STROBE\nAVN FAN", 5]] },
  { b0: -11.6, pitch: 0.76, wl: 5.7, items: [["1", 10], ["2", 10], ["3", 5], ["4", 5], ["5", 5], ["ALT\nFLD", 5], ["AUTO\nPILOT", 10], ["TURN\nCOORD", 5]] },
];
export const IGNITION = { bl: -15.3, wl: 5.6, positions: [["OFF", -70], ["R", -35], ["L", 0], ["BOTH", 35], ["START", 70]] };   // [P: from the place of its START legend]
export const PRIMER = { bl: -18.7, wl: 5.6 };     // [V: a 172N]
export const DIMMER = { bl: -2.3, wl: 5.3 };      // [V: a 172N]
export const FLAP = { leverBL: KNOBS.flap[0], pointerBL: 6.25, upWL: KNOBS.flap[1], fullWL: KNOBS.flap[1] - 2.1, detents: [["UP", 0], ["10°", 0.7], ["20°", 1.4], ["FULL", 2.1]].map(([s, d]) => [s, KNOBS.flap[1] - d]) };   // [P: the legend's left end, BL 5.9, WL 7.4]
export const CABIN_KNOBS = [["CABIN HT", 9.85, 7.5], ["CABIN AIR", 11.9, 7.5]];   // the first [P], the second [V]
export const ALT_STATIC = { bl: -0.95, wl: 5.05 };   // [P]
export const JACKS = [["MIC", 17.0, 7.1], ["PHONE", 18.6, 7.1]];
export const SOCKET = { bl: 14.6, wl: 7.0 };
export const MAP_DOOR = { b0: 10.9, w0: 8.95, b1: 19.1, w1: 12.95, r: 0.35, latch: [15.0, 12.35] };   // its left edge [P]
export const HOUR_METER = { b0: 7.9, w0: 16.95, b1: 10.5, w1: 18.35 };
export const ANNUNCIATOR = { bl: -15.45, wl: 8.85 };   // under the ammeter [V: a 172N]
export const ELT = { b0: 11.3, w0: 13.7, b1: 13.5, w1: 14.8 };
export const PARK_BRAKE = { bl: -10.0, wl: 3.0 };      // under the panel's foot [V: D-EEKL and a 172N]
// Shared by the meshes, their animated travel and the pilot's reach targets. The trim wheel stands in the pedestal's top,
// close under the panel, about half of it out of the housing [V: an F172].
export const TRIM_WHEEL = { hub: [19.6, KNOBS.trim[0], KNOBS.trim[1]], radius: 2.55 };
export const PUSH_PULL = {
  throttle: { travel: 2.4, inverted: true, grip: 0.024, radius: 0.0235 },
  mixture: { travel: 2.2, inverted: true, grip: 0.019, radius: 0.020 },
  carbHeat: { travel: 1.8, inverted: false, grip: 0.011, radius: 0.0155 },
};
export const knobMount = (name, side = -1) => {
  const { bl, wl, r } = instrument(name);
  return [bl + side * r * 0.86, wl - r * 0.86];
};
/** Post lights [BL, WL], a hooded post beside the shoulder of each dial [P: JA4081]. */
export const POST_LIGHTS = [[-14.8, 18.1], [-11.3, 18.15], [-7.7, 18.15], [-4.05, 18.15], [-11.3, 14.65], [-7.7, 14.65], [-4.05, 14.65], [-14.75, 11.55]];

/**
 * Printed plates: black plastic overlays and placards standing on the sheet, each with one art cell.
 * [name, BL0, WL0, BL1, WL1, kind]: kind "overlay" (the lower strip, whose legends are printed on it), "placard" (a thin
 * engraved or printed plate), "card" (paper in a holder).
 */
export const PLATES = [
  ["plateSwitch", -19.6, 4.62, -2.82, 8.28, "overlay"],
  ["plateEngine", -2.76, 4.62, 8.6, 8.28, "overlay"],
  ["plateCabin", 8.66, 4.62, 19.6, 8.28, "overlay"],
  ["plateElt", ELT.b0, ELT.w0, ELT.b1, ELT.w1, "placard"],
  ["plateLowVolt", -16.35, 8.55, -14.55, 9.15, "placard"],
  ["plateParkBrake", -11.25, 4.17, -8.75, 4.55, "placard"],
  ["placardReg", -10.3, 18.7, -8.5, 19.06, "placard"],
  ["placardVa", -12.95, 18.63, -10.85, 18.84, "placard"],
  ["placardCompass", -6.95, 18.68, -3.75, 19.36, "card"],
  ["placardManeuver", 14.2, 15.35, 17.3, 16.65, "placard"],
  ["placardSmoking", 7.9, 15.7, 10.6, 16.65, "placard"],
  ["placardLimits", 11.7, 9.35, 18.3, 11.65, "placard"],
  ["placardSpeeds", 10.95, 16.4, 13.95, 17.75, "placard"],
  ["plateMap", 12.0, 12.15, 13.2, 12.55, "placard"],
];

/**
 * The fuel and the oil gauges: two small gauges side by side behind one rectangular window [P: JA4081 and D-EEKL; the window
 * 3.3 x 1.1 in]. Half extents (in), each gauge's centre from the window's, and its pointer, pivoted below the window and
 * sweeping +-swing about the vertical over a scale of radius `scale` (in, about the pivot). What fraction of the scale a
 * pointer shows is c172-faces.js's (fuelFraction, oilTFraction, oilPFraction).
 */
export const TWIN = { hw: 1.65, hh: 0.55, gaugeX: 0.82, pivotY: -0.78, scale: 1.02, swing: 30 * Math.PI / 180, length: 1.05, names: ["fuel", "oil"] };

// ---- The art atlas -------------------------------------------------------------------------------------------------
/** Pixels per inch of the plates' art at scale 1, and the faces' cell sizes. */
export const PPI = 180, FACE = 768, SMALL = 512, FACE_MARGIN = 0.965;
const cells = [];
const cell = (name, w, h) => cells.push({ name, w: Math.ceil(w), h: Math.ceil(h) });
for (const n of ["asi", "alt", "tc", "card", "vsi", "tach", "cdi", "obs", "aiRing", "adf", "kollsman"]) cell(n, FACE, FACE);
cell("aiBall", FACE, 1344);
for (const n of ["amm", "suction", "clock"]) cell(n, SMALL, SMALL);
for (const n of TWIN.names) cell(n, 2 * TWIN.hw * 260, 2 * TWIN.hh * 260);
cell("compassStrip", 2400, 200);
cell("compassFace", 520, 280);
cell("flags", 160, 480);
cell("hub", 200, 200);              // the control wheels' badge
cell("paper", 300, 220); cell("tape", 336, 57); cell("decal", 260, 170); cell("notice", 354, 51);     // a checklist's page; an embossed tape; a door's decal; an owner's notice
cell("amps", 384, 128);          // "5", "10", "15" breaker caps
cell("hourMeter", (HOUR_METER.b1 - HOUR_METER.b0) * 260, (HOUR_METER.w1 - HOUR_METER.w0) * 260);
for (const [n, , h] of RADIOS) cell(n, 2 * RADIO_HALF * 240, h * 0.92 * 240);
for (const [n, b0, w0, b1, w1] of PLATES) cell(n, (b1 - b0) * PPI, (w1 - w0) * PPI);
/** Shelf packing, deterministic: tallest first, rows across ATLAS_W. */
const ATLAS_W = 4096, PAD = 6;
function pack() {
  const order = cells.map((c, k) => ({ ...c, k })).sort((a, b) => b.h - a.h || a.k - b.k), out = {};
  let x = PAD, y = PAD, rowH = 0;
  for (const c of order) {
    if (x + c.w + PAD > ATLAS_W) { x = PAD; y += rowH + PAD; rowH = 0; }
    out[c.name] = { x, y, w: c.w, h: c.h }; x += c.w + PAD; rowH = Math.max(rowH, c.h);
  }
  const H = Math.ceil((y + rowH + PAD) / 256) * 256;
  for (const c of Object.values(out)) { c.u0 = c.x / ATLAS_W; c.v0 = c.y / H; c.u1 = (c.x + c.w) / ATLAS_W; c.v1 = (c.y + c.h) / H; }
  return { width: ATLAS_W, height: H, cells: out };
}
/** The atlas: { width, height (pixels at scale 1), cells: { name: { x, y, w, h, u0, v0, u1, v1 } } }; uv 0..1, v DOWN. */
export const ATLAS = pack();
/** uv of the point (fx, fy) of a cell, each 0..1 from its left and its top. */
export const cellUV = (name, fx, fy) => { const c = ATLAS.cells[name]; if (!c) throw new Error("no art cell " + name); return [c.u0 + (c.u1 - c.u0) * fx, c.v0 + (c.v1 - c.v0) * fy]; };

// ---- Scales the faces and the pointers share (those the validated drawing does not already export) ------------------
/** Kollsman dial: an annulus concentric with the altimeter, read at 3 o'clock; degrees of dial per inch of mercury. */
export const KOLLSMAN_DIAL = { ref: 29.92, degPerIn: 100, lo: 28.1, hi: 31.0, r0: 0.40, r1: 0.80, window: { x: 0.60, y: 0, hw: 0.17, hh: 0.085 } };
/** Attitude: the horizon card is a cylinder of this radius (in face radii) about the pitch axis; the art covers
 *  +-AI_SPAN degrees of card angle. */
export const AI = { cardR: 1.25, span: 62, open: 0.78 };
/** The TO / FROM / OFF flag window on a VOR head's face (face radii), and the tile height. */
export const CDI_FLAG = { x: 0.34, y: -0.36, hw: 0.11, hh: 0.085 };
