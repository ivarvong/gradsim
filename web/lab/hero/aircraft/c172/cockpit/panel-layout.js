// The instrument panel's layout: where everything is on the panel's face, and the art atlas's cells. Pure data, shared
// by the geometry (panel.js) and the artwork (art.js); no canvas, no kernel.
//
// PANEL COORDINATES: (BL, WL) in inches on the panel's face as web/aircraft/c172-cabin.js has them (onPanel(BL, WL)):
// BL right of the centreline, WL the waterline (the face leans 6 degrees, so an inch of WL is 1 / cos(6 deg) inches up
// the face). The positions of the instruments, the radio trays, the control wheels and the engine controls are that
// file's (INSTRUMENTS, YOKE, KNOBS), kept as they are: the sim's sight picture and camera are built on them.
import { INSTRUMENTS, YOKE, KNOBS } from "../../../../../aircraft/c172-cabin.js";
import { PANEL } from "../../../../../aircraft/c172-geometry.js";

export { INSTRUMENTS, YOKE, KNOBS, PANEL };
export const R3 = 3.125 / 2, R2 = 1.0;
/** The lower ADF is present only in the detailed cabin. */
export const EXTRA_INSTRUMENTS = [["adf", -2.2, 3.35, R3]];
export const ALL_INSTRUMENTS = [...INSTRUMENTS, ...EXTRA_INSTRUMENTS];
export const instrument = (name) => { const q = ALL_INSTRUMENTS.find((i) => i[0] === name); return { name, bl: q[1], wl: q[2], r: q[3] }; };

/** The shock-mounted flight-instrument sub-panel: its outline on the face (BL0, WL0, BL1, WL1), corner radius, inches. */
export const FLIGHT_PLATE = { b0: -15.05, w0: 5.45, b1: -0.35, w1: 13.25, r: 0.5 };
/** The radio stack: trays at BL 3.6 [c172-cabin.js], [name, WL of centre, height], and the faces' half width. */
import { RADIO_BL, RADIO_HALF, RADIOS } from "../../../../../aircraft/c172-radios.js";
export { RADIO_BL, RADIO_HALF, RADIOS };
/** The switch row [name, legend], BL = SWITCH.b0 + k * SWITCH.pitch at WL SWITCH.wl. The 172P has no electric fuel
 *  pump (gravity feed): the existing art's "FUEL PUMP" is dropped. */
export const SWITCH = { b0: -17.6, pitch: 1.05, wl: 0.6 };
export const SWITCHES = [["master", "MASTER"], ["pitot", "PITOT\nHEAT"], ["nav", "NAV\nLIGHTS"], ["strobe", "STROBE\nLIGHTS"], ["beacon", "BCN"], ["taxi", "TAXI\nLIGHT"], ["landing", "LDG\nLIGHT"], ["avionics", "AVN\nPWR"]];
/** Circuit breakers: [legend, amperes], BL = BREAKER.b0 + k * BREAKER.pitch at WL BREAKER.wl. */
export const BREAKER = { b0: -17.6, pitch: 0.95, wl: -2.2 };
export const BREAKERS = [["FLAP", 10], ["INST", 5], ["AVN", 15], ["NAV\nLTS", 10], ["COM 1", 10], ["COM 2", 10], ["XPDR", 5], ["ADF", 5], ["TURN\nCOORD", 5], ["ALT\nFLD", 5]];
export const IGNITION = { bl: -17.8, wl: 3.0, positions: [["OFF", -70], ["R", -35], ["L", 0], ["BOTH", 35], ["START", 70]] };
export const PRIMER = { bl: -19.0, wl: -2.5 };
export const DIMMER = { bl: -6.6, wl: -2.85 };
export const FLAP = { leverBL: 7.45, pointerBL: 6.25, upWL: -1.45, fullWL: -3.55, detents: [["UP", -1.45], ["10°", -2.15], ["20°", -2.85], ["FULL", -3.55]] };
export const CABIN_KNOBS = [["CABIN HT", 11.2, -3.0], ["CABIN AIR", 13.6, -3.0]];
export const ALT_STATIC = { bl: 17.3, wl: -0.55 };
export const JACKS = [["MIC", 16.6, 2.3], ["PHONE", 18.2, 2.3]];
export const SOCKET = { bl: 17.4, wl: -2.5 };
export const MAP_DOOR = { b0: 8.2, w0: 4.6, b1: 18.2, w1: 9.8, r: 0.35, latch: [13.2, 9.0] };
export const HOUR_METER = { b0: 7.9, w0: 11.45, b1: 10.5, w1: 12.95 };
export const ANNUNCIATOR = { bl: -11.3, wl: 13.75 };
export const ELT = { b0: 11.3, w0: 0.15, b1: 13.5, w1: 1.25 };
// Shared by the meshes, their animated travel and the pilot's reach targets.
export const TRIM_WHEEL = { hub: [21.15, KNOBS.trim[0], KNOBS.trim[1] + 2.2], radius: 2.55 };
export const PUSH_PULL = {
  throttle: { travel: 2.4, inverted: true, grip: 0.024, radius: 0.0235 },
  mixture: { travel: 2.2, inverted: true, grip: 0.019, radius: 0.020 },
  carbHeat: { travel: 1.8, inverted: false, grip: 0.011, radius: 0.0155 },
};
export const knobMount = (name, side = -1) => {
  const { bl, wl, r } = instrument(name);
  return [bl + side * r * 0.86, wl - r * 0.86];
};
/** Post lights [BL, WL]: in the gaps between the instruments they light. [E] */
export const POST_LIGHTS = [[-11.3, 9.33], [-7.7, 9.33], [-4.05, 9.33], [-15.0, 9.0], [-17.4, 6.4], [-7.75, 4.75], [-3.9, 5.2]];

/**
 * Printed plates: black plastic overlays and placards standing on the sheet, each with one art cell.
 * [name, BL0, WL0, BL1, WL1, kind]: kind "overlay" (black, satin: the Royalite-style covers the legends are printed
 * on), "placard" (a thin engraved or printed plate), "card" (paper in a holder).
 */
export const PLATES = [
  ["plateSwitch", -19.6, -3.9, -8.3, 1.88, "overlay"],
  ["plateIgnition", -19.5, 1.93, -16.1, 4.15, "overlay"],
  ["plateEngine", -4.9, -4.6, 8.6, -0.4, "overlay"],
  ["plateCabin", 10.0, -4.4, 14.8, -1.6, "overlay"],
  ["plateDimmer", -7.9, -3.9, -5.3, -1.5, "overlay"],
  ["plateAltStatic", 15.3, 0.2, 19.3, 1.0, "placard"],
  ["plateJacks", 15.8, 1.75, 19.0, 3.15, "overlay"],
  ["plateSocket", 16.2, -3.75, 18.6, -1.6, "overlay"],
  ["plateElt", ELT.b0, ELT.w0, ELT.b1, ELT.w1, "placard"],
  ["plateLowVolt", -11.75, 13.5, -8.6, 14.0, "placard"],
  ["plateParkBrake", -13.9, -5.3, -11.3, -4.85, "placard"],
  ["placardReg", 11.2, 12.05, 14.0, 12.85, "placard"],
  ["placardManeuver", 11.0, 10.55, 14.1, 11.85, "placard"],
  ["placardCompass", 14.4, 10.3, 17.7, 12.3, "card"],
  ["placardSmoking", 7.9, 10.25, 10.6, 11.2, "placard"],
  ["placardLimits", 9.9, 5.25, 16.5, 7.55, "placard"],
  ["placardSpeeds", 8.6, 8.15, 11.7, 9.5, "placard"],
  ["plateMap", 12.6, 8.05, 13.8, 8.45, "placard"],
];

// ---- The art atlas -------------------------------------------------------------------------------------------------
/** Pixels per inch of the plates' art at scale 1, and the faces' cell sizes. */
export const PPI = 200, FACE = 768, SMALL = 512, FACE_MARGIN = 0.965;
const cells = [];
const cell = (name, w, h) => cells.push({ name, w: Math.ceil(w), h: Math.ceil(h) });
for (const n of ["asi", "alt", "tc", "card", "vsi", "tach", "cdi", "obs", "aiRing", "adf", "kollsman"]) cell(n, FACE, FACE);
cell("aiBall", FACE, 1344);
for (const n of ["fuel", "oil", "amm", "suction", "clock"]) cell(n, SMALL, SMALL);
cell("compassStrip", 2400, 200);
cell("compassFace", 520, 280);
cell("flags", 160, 480);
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
/** The dual indicators (fuel, oil) on a round face: each pointer is pivoted below the face's centre and sweeps
 *  +-swing about the vertical; its scale is an arc of radius `scale` about the pivot (face radii). The pointer's
 *  FRACTION of scale is c172-faces.js's (fuelFraction, oilTFraction, oilPFraction); only this geometry is the panel's,
 *  because the validated drawing's own (DUAL there) overruns a round 2.25 in face. A mask covers the face below maskY. */
export const DUAL_GEO = { swing: 22 * Math.PI / 180, pivotX: 0.42, pivotY: -0.62, scale: 1.0, length: 1.03, maskY: -0.14 };
/** Attitude: the horizon card is a cylinder of this radius (in face radii) about the pitch axis; the art covers
 *  +-AI_SPAN degrees of card angle. */
export const AI = { cardR: 1.25, span: 62, open: 0.78 };
/** The TO / FROM / OFF flag window on a VOR head's face (face radii), and the tile height. */
export const CDI_FLAG = { x: 0.34, y: -0.36, hw: 0.11, hh: 0.085 };
