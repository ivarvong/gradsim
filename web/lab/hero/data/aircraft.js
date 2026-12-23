// The hero prototype's aircraft: the Cessna 172 as CPU meshes for a PBR deferred renderer (buildC172), its instrument
// faces as a 2D-canvas atlas (panelAtlas), and a flight on final to the home runway flown by the real core (createFlight).
// No WebGL, no DOM at import time; runs in node (test with `node`), and in a browser as a plain ES module.
//
// BODY FRAME B of everything this module returns (meshes, hinges, eye, lights, bodyToW):
//     x forward, y up, z right (to the right wing), metres, right-handed (x cross y = z),
//     origin at the physics model's centre of gravity (the point whose lat/lon/height the core reports).
// The page's own body axes are x forward, y right, z down (aircraft/c172-geometry.js); B = (x, -z, y) of those, a proper
// rotation, so windings are unchanged. Triangles are counter-clockwise seen from their front (the side their normals
// point to): draw every part with back faces culled (see buildC172 on why that matters for the two glass layers).
//
// A HINGE { point, axis, kind } is a line in B. A deflection `a` (radians) is the right-handed rotation by `a` about
// `axis` through `point` (hingeMatrix). Sign conventions, the same in createFlight().state():
//     aileronL, aileronR, elevator, flapL, flapR: positive = trailing edge DOWN;  rudder: positive = trailing edge RIGHT;
//     prop (and the spinner): positive = clockwise seen from the cockpit, the way the engine turns it;
//     wheelL, wheelR, noseWheel: positive = rolling forward.
import { toW } from "./frame.js";
import { IN, fs, wl, at as stationAt, SECTIONS, sectionAt, THRUST_WL, PROP_FS, SPINNER_TIP_FS, PROP_DIAMETER_IN, WING_STATION, GEAR_DRAWN,
  TAIL_WL, FIN_TIP_WL, EYE, CORE_EYE, LAMPS, PANEL, SCREEN, screenPoint, topWL, GLARE, glareWL } from "../../../aircraft/c172-geometry.js";
import { buildCabin, MAT as CAB, PARTS as CABPART, partTransforms, HOLES, INSTRUMENTS, PANEL_N, PANEL_R, PANEL_U, onPanel, panelTopWL } from "../../../aircraft/c172-cabin.js";
import { INST } from "../../../aircraft/c172-faces-glsl.js";
import { drawFaces, CELLS, GRID as INK_GRID, DUAL, fuelFraction, oilTFraction, oilPFraction, OIL_T, OIL_P, ammAngle, SUCTION, suctionAngle,
  suctionEstimate, ballTravel, AI_PITCH, CDI_FULL, altimeterAngles } from "../../../aircraft/c172-faces.js";
import { asiAngle, vsiAngle, tachAngle, tcTilt } from "../../../panel.js";
import { C172P, ENGINE, readPanel, panelState, panelConfig, readSystems } from "../../../instruments.js";
import { loadCore, quantise } from "../../../sim-host.js";
import { parseTile, runwayEnd, finalApproach, bearingAndDistance, localFrame, relate } from "../../../world.js";
import { establishFinal, flySettle, APPROACH } from "../../../spawn-trim.js";
import { createAssist, stepAssist, ballOf } from "../../../pilot.js";

const D = Math.PI / 180, KT = 0.514444, FT = 0.3048;

// ---- small vector helpers ------------------------------------------------------------------------------------------
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const mix = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
/** The page's body axes (x forward, y right, z down) to B (x forward, y up, z right). */
const toB = (v) => [v[0], -v[2], v[1]];

// =====================================================================================================================
// A. The Cessna 172
// =====================================================================================================================

/**
 * Materials. baseColor is linear (not sRGB). Paint values are the page's own (layers/aircraft.js AC_FS: white under a
 * weathered polyurethane clear coat, roughness 0.45, coat 0.6 at roughness 0.2; the stripe and pinstripe colours of its
 * `region`); cabin values are aircraft/c172-cockpit.js's. `texture: "panelAtlas"` marks the one textured material.
 * ILLUSTRATIVE: the scheme is a generic 1980s 172's, no operator's.
 */
export const MATERIALS = [
  { name: "paintWhite", baseColor: [0.78, 0.78, 0.76], metallic: 0, roughness: 0.45, clearcoat: 0.6, clearcoatRoughness: 0.2, transmission: 0, emissive: [0, 0, 0] },
  { name: "paintStripe", baseColor: [0.012, 0.05, 0.135], metallic: 0, roughness: 0.45, clearcoat: 0.6, clearcoatRoughness: 0.2, transmission: 0, emissive: [0, 0, 0] },
  { name: "paintPinstripe", baseColor: [0.58, 0.12, 0.015], metallic: 0, roughness: 0.45, clearcoat: 0.6, clearcoatRoughness: 0.2, transmission: 0, emissive: [0, 0, 0] },
  { name: "doorSeam", baseColor: [0.27, 0.27, 0.265], metallic: 0, roughness: 0.6, clearcoat: 0, clearcoatRoughness: 0, transmission: 0, emissive: [0, 0, 0] },
  { name: "aluminiumPolished", baseColor: [0.913, 0.922, 0.924], metallic: 1, roughness: 0.12, clearcoat: 0, clearcoatRoughness: 0, transmission: 0, emissive: [0, 0, 0] },
  { name: "aluminiumBare", baseColor: [0.776, 0.784, 0.785], metallic: 1, roughness: 0.38, clearcoat: 0, clearcoatRoughness: 0, transmission: 0, emissive: [0, 0, 0] },
  { name: "rubber", baseColor: [0.03, 0.03, 0.03], metallic: 0, roughness: 0.85, clearcoat: 0, clearcoatRoughness: 0, transmission: 0, emissive: [0, 0, 0] },
  { name: "matteBlack", baseColor: [0.016, 0.016, 0.017], metallic: 0, roughness: 1.0, clearcoat: 0, clearcoatRoughness: 0, transmission: 0, emissive: [0, 0, 0] },
  { name: "darkTrim", baseColor: [0.12, 0.12, 0.12], metallic: 0, roughness: 0.85, clearcoat: 0, clearcoatRoughness: 0, transmission: 0, emissive: [0, 0, 0] },
  { name: "glass", baseColor: [1, 1, 1], metallic: 0, roughness: 0.03, clearcoat: 0, clearcoatRoughness: 0, transmission: 1, ior: 1.5, transmittance: 0.92, emissive: [0, 0, 0] },
  { name: "propTipWhite", baseColor: [0.75, 0.75, 0.75], metallic: 0, roughness: 0.5, clearcoat: 0, clearcoatRoughness: 0, transmission: 0, emissive: [0, 0, 0] },
  { name: "propTipRed", baseColor: [0.5, 0.03, 0.03], metallic: 0, roughness: 0.5, clearcoat: 0, clearcoatRoughness: 0, transmission: 0, emissive: [0, 0, 0] },
  // The cabin.
  { name: "instrumentFace", baseColor: [1, 1, 1], texture: "panelAtlas", metallic: 0, roughness: 0.55, clearcoat: 0, clearcoatRoughness: 0, transmission: 0, emissive: [0, 0, 0] },
  { name: "instrumentPanel", detail: "wrinkle", baseColor: [0.095, 0.096, 0.100], metallic: 0, roughness: 0.86, clearcoat: 0, clearcoatRoughness: 0, transmission: 0, emissive: [0, 0, 0] },
  { name: "bezel", baseColor: [0.016, 0.016, 0.016], metallic: 0, roughness: 0.38, clearcoat: 0, clearcoatRoughness: 0, transmission: 0, emissive: [0, 0, 0] },
  { name: "glareshield", detail: "leather", baseColor: [0.008, 0.010, 0.014], metallic: 0.85, roughness: 1.0, clearcoat: 0, clearcoatRoughness: 0, transmission: 0, emissive: [0, 0, 0] },
  { name: "interiorPlastic", detail: "pebble", baseColor: [0.42, 0.40, 0.36], metallic: 0, roughness: 0.62, clearcoat: 0, clearcoatRoughness: 0, transmission: 0, emissive: [0, 0, 0] },
  { name: "headliner", detail: "fabric", baseColor: [0.55, 0.53, 0.48], metallic: 0, roughness: 0.95, clearcoat: 0, clearcoatRoughness: 0, transmission: 0, emissive: [0, 0, 0] },
  { name: "seatFabric", detail: "fabric", baseColor: [0.16, 0.17, 0.20], metallic: 0, roughness: 0.9, clearcoat: 0, clearcoatRoughness: 0, transmission: 0, emissive: [0, 0, 0] },
  { name: "carpet", detail: "fabric", baseColor: [0.07, 0.075, 0.085], metallic: 0, roughness: 1, clearcoat: 0, clearcoatRoughness: 0, transmission: 0, emissive: [0, 0, 0] },
  { name: "blackPlastic", baseColor: [0.022, 0.022, 0.022], metallic: 0, roughness: 0.5, clearcoat: 0, clearcoatRoughness: 0, transmission: 0, emissive: [0, 0, 0] },
  { name: "cabinMetal", baseColor: [0.78, 0.78, 0.76], metallic: 1, roughness: 0.22, clearcoat: 0, clearcoatRoughness: 0, transmission: 0, emissive: [0, 0, 0] },
  { name: "redPlastic", baseColor: [0.50, 0.025, 0.02], metallic: 0, roughness: 0.4, clearcoat: 0, clearcoatRoughness: 0, transmission: 0, emissive: [0, 0, 0] },
  { name: "whitePlastic", baseColor: [0.70, 0.70, 0.68], metallic: 0, roughness: 0.5, clearcoat: 0, clearcoatRoughness: 0, transmission: 0, emissive: [0, 0, 0] },
  { name: "radioScreen", baseColor: [0.012, 0.014, 0.013], metallic: 0, roughness: 0.25, clearcoat: 0, clearcoatRoughness: 0, transmission: 0, emissive: [0, 0, 0] },
  // The flood and dome lamps' lenses: unlit here (emissive 0); LIGHTS gives their candela for a renderer that lights them.
  { name: "lampLens", baseColor: [0.6, 0.6, 0.6], metallic: 0, roughness: 0.3, clearcoat: 0, clearcoatRoughness: 0, transmission: 0, emissive: [0, 0, 0] },
  { name: "postVinyl", baseColor: [0.105, 0.105, 0.11], metallic: 0, roughness: 0.7, clearcoat: 0, clearcoatRoughness: 0, transmission: 0, emissive: [0, 0, 0] },
  { name: "instrumentGlass", baseColor: [1, 1, 1], metallic: 0, roughness: 0.05, clearcoat: 0, clearcoatRoughness: 0, transmission: 1, ior: 1.5, transmittance: 0.96, emissive: [0, 0, 0] },
  // Added for the hero's detail pass (appended: the indices above are unchanged). `detail` names a procedural grain the
  // renderer may add ("leather", "fabric", "pebble", "wrinkle"); `glow` is the luminance scale of a textured face's lit
  // (orange) display segments, the only emissive thing in the cabin. All ILLUSTRATIVE.
  { name: "panelSheet", detail: "wrinkle", baseColor: [1, 1, 1], texture: "panelAtlas", metallic: 0, roughness: 0.82, clearcoat: 0, clearcoatRoughness: 0, transmission: 0, emissive: [0, 0, 0] },
  { name: "avionicsFace", baseColor: [1, 1, 1], texture: "panelAtlas", glow: 0.03, metallic: 0, roughness: 0.42, clearcoat: 0, clearcoatRoughness: 0, transmission: 0, emissive: [0, 0, 0] },
  { name: "postPaint", baseColor: [0.13, 0.13, 0.125], metallic: 0, roughness: 0.5, clearcoat: 0, clearcoatRoughness: 0, transmission: 0, emissive: [0, 0, 0] },
  { name: "antennaWhite", baseColor: [0.72, 0.72, 0.70], metallic: 0, roughness: 0.4, clearcoat: 0, clearcoatRoughness: 0, transmission: 0, emissive: [0, 0, 0] },
  { name: "exhaustSteel", baseColor: [0.30, 0.24, 0.19], metallic: 1, roughness: 0.55, clearcoat: 0, clearcoatRoughness: 0, transmission: 0, emissive: [0, 0, 0] },
  // Task C (hero): the cowl deck's anti-glare panel (flat black paint, a little chalked), lamp lenses, tyre sidewalls,
  // the chromed oleo, the stitched edge of the glareshield. All ILLUSTRATIVE values.
  { name: "antiGlare", detail: "pebble", baseColor: [0.010, 0.012, 0.016], metallic: 0.6, roughness: 1.0, clearcoat: 0, clearcoatRoughness: 0, transmission: 0, emissive: [0, 0, 0] },
  { name: "lensRed", baseColor: [0.45, 0.012, 0.008], metallic: 0, roughness: 0.12, clearcoat: 0, clearcoatRoughness: 0, transmission: 0, emissive: [0, 0, 0] },
  { name: "lensGreen", baseColor: [0.01, 0.30, 0.10], metallic: 0, roughness: 0.12, clearcoat: 0, clearcoatRoughness: 0, transmission: 0, emissive: [0, 0, 0] },
  { name: "lensClear", baseColor: [0.62, 0.64, 0.66], metallic: 0, roughness: 0.10, clearcoat: 0, clearcoatRoughness: 0, transmission: 0, emissive: [0, 0, 0] },
  { name: "reflector", baseColor: [0.90, 0.90, 0.88], metallic: 1, roughness: 0.16, clearcoat: 0, clearcoatRoughness: 0, transmission: 0, emissive: [0, 0, 0] },
  { name: "chrome", baseColor: [0.93, 0.93, 0.93], metallic: 1, roughness: 0.07, clearcoat: 0, clearcoatRoughness: 0, transmission: 0, emissive: [0, 0, 0] },
  { name: "tyre", detail: "tyre", baseColor: [0.022, 0.022, 0.024], metallic: 0, roughness: 0.82, clearcoat: 0, clearcoatRoughness: 0, transmission: 0, emissive: [0, 0, 0] },
  // A cavity's darkness (the cowl's inlets: light that goes in does not come out). `metallic` on the matt blacks is
  // not metal: it lowers the lighting pass's fixed 4 % dielectric reflectance towards the albedo (see the report).
  { name: "void", baseColor: [0.004, 0.004, 0.004], metallic: 0.8, roughness: 1.0, clearcoat: 0, clearcoatRoughness: 0, transmission: 0, emissive: [0, 0, 0] },
  { name: "stitch", baseColor: [0.16, 0.15, 0.13], metallic: 0, roughness: 0.9, clearcoat: 0, clearcoatRoughness: 0, transmission: 0, emissive: [0, 0, 0] },
];
const M = Object.fromEntries(MATERIALS.map((m, i) => [m.name, i]));
/** aircraft/c172-cabin.js MAT -> MATERIALS index. */
const CAB_MAT = { [CAB.face]: M.instrumentFace, [CAB.panel]: M.instrumentPanel, [CAB.bezel]: M.bezel, [CAB.glare]: M.glareshield, [CAB.trim]: M.interiorPlastic,
  [CAB.liner]: M.headliner, [CAB.seat]: M.seatFabric, [CAB.carpet]: M.carpet, [CAB.black]: M.blackPlastic, [CAB.metal]: M.cabinMetal, [CAB.red]: M.redPlastic,
  [CAB.white]: M.whitePlastic, [CAB.rubber]: M.rubber, [CAB.label]: M.instrumentPanel, [CAB.screen]: M.radioScreen, [CAB.lens]: M.lampLens, [CAB.glass]: M.instrumentGlass,
  [CAB.window]: M.glass, [CAB.post]: M.postVinyl };

// ---- The airframe's numbers, as layers/aircraft.js has them (page axes: x forward, y right, z down) --------------------
const STATIONS = SECTIONS.map(([station, top, bottom, half, e]) => [fs(station), wl(top), wl(bottom), half * IN, e]);
const THRUST_Z = wl(THRUST_WL), PROP_X = fs(PROP_FS), PROP_R = PROP_DIAMETER_IN * IN / 2;
const WING = { root: WING_STATION.rootBL * IN, le: fs(WING_STATION.le), chord: WING_STATION.chord * IN, tipChord: 1.12, taperFrom: 2.55, tip: 5.46, z: wl(WING_STATION.lower + 3.5), dihedral: 1.733 * D };
const GEAR = GEAR_DRAWN;
const TAIL_Z = wl(TAIL_WL), FIN_Z = wl(TAIL_WL - 1), FIN_TIP_Z = wl(FIN_TIP_WL);
const PART = { body: 0, leftAileron: 1, rightAileron: 2, elevator: 3, rudder: 4 };
/** Control travel (radians), TCDS 3A12; flaps 0, 10, 20, 30 degrees. */
export const TRAVEL = { elevatorUp: 28 * D, elevatorDown: 23 * D, aileronUp: 20 * D, aileronDown: 15 * D, rudder: 16.17 * D, flap: 30 * D };
/** Where the pieces are cut: flap and aileron spans (m from the centreline), and the chord fractions of their noses. */
/** The landing and taxi lamps' bay in the left wing's leading edge: span (m from the centreline) and chord fraction. */
const LAMP_BAY = { y0: 2.17, y1: 2.43, t: 0.07 };
const CUT = { flapTo: 2.9, aileronTo: 5.1, tipFrom: 5.4, flapT: 0.70, aileronT: 0.75, gap: 0.005, elevatorT: 0.59, rudderT: 0.59, tailFixedT: 0.58, spinnerR: 0.15 };

/** NACA 4-digit thickness and camber at chord fraction t: [upper, lower] offsets (up positive, of chord). */
function naca(t, camber, pos, thick) {
  const yt = 5 * thick * (0.2969 * Math.sqrt(t) - 0.126 * t - 0.3516 * t * t + 0.2843 * t ** 3 - 0.1015 * t ** 4);
  const yc = camber === 0 ? 0 : t < pos ? camber / (pos * pos) * (2 * pos * t - t * t) : camber / ((1 - pos) ** 2) * (1 - 2 * pos + 2 * pos * t - t * t);
  return [yc + yt, yc - yt];
}
const wingChord = (y) => (Math.abs(y) <= WING.taperFrom ? WING.chord : WING.chord + (WING.tipChord - WING.chord) * (Math.abs(y) - WING.taperFrom) / (WING.tip - WING.taperFrom));
const wingZ = (y) => WING.z - Math.abs(y) * Math.tan(WING.dihedral);
const htLe = (y) => -4.40 - Math.abs(y) * 0.12, htCh = (y) => 1.2 - Math.abs(y) / 1.725 * 0.3;
const finAt = (h) => ({ z: FIN_Z + h * (FIN_TIP_Z - FIN_Z), xle: -3.95 - h * 1.15, chord: 1.55 - h * 0.75 });

// Paint classes: 0 paint, 1 glass, 2 the band, 3 door seam, 4 the pinstripe, 5 the anti-glare panel on the cowl's deck
// (from the nose bowl to the windscreen's base, 0.24 m either side; ILLUSTRATIVE), 6 window seal.
/** The glazing of the fuselage skin (the page's own windows): windscreen, door windows, rear side windows, rear window. */
function glazed(b, n) {
  const [x, y, z] = b, ay = Math.abs(y);
  if (x < fs(7.5) && x > fs(33) && z < wl(16.4) + ay * 0.16 && n[0] > 0.06) return true;
  const side = Math.abs(n[1]) > 0.5;
  if (side && z < wl(13) && z > wl(28.5) && x < fs(30.5) + (z - wl(13)) * 0.29 && x > fs(62.5)) return true;
  if (side && z < wl(13.5) && z > wl(28) + Math.max(0, fs(88) - x) * 0.25 && x < fs(68.5) && x > fs(98) + (z - wl(13.5)) * 0.6) return true;
  return n[2] < -0.45 && x < fs(92) && x > fs(112) && ay < 0.34 && z < wl(22.5);
}
/**
 * The livery (ORIGINAL to this repo, designed here; no operator's or maker's scheme): white, with a deep blue band low on
 * the fuselage that starts as a point at the nose bowl, runs under the doors and sweeps up over the tailcone through the
 * fin and rudder, and an orange pinstripe riding above it; the fin's cap blue over an orange line.
 * sweep(x) -> [centre z, width] of the band in the side view (page axes, z down).
 */
const smooth = (a, b, x) => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
function sweep(x) {
  const u = Math.max(0, -0.8 - x);
  return [0.30 - 0.025 * Math.max(0, x) ** 2 - 0.012 * u ** 2.6, 0.20 * (1 - 0.85 * smooth(0.3, 2.05, x)) * (1 - 0.35 * smooth(1.0, 2.6, u)) * (1 + 0.5 * smooth(3.4, 4.6, u))];
}
function paintRegion(b, n, antiGlare) {
  const [x, y, z] = b, ay = Math.abs(y);
  if (glazed(b, n)) return 1;
  // The windows' rubber seals: 16 mm of black round every pane.
  for (let k = 0; k < 3; k++) for (const s of [-0.016, 0.016]) { const q = [x, y, z]; q[k] += s; if (glazed(q, n)) return 6; }
  const side = Math.abs(n[1]) > 0.5;
  if (side && Math.abs(x - fs(28) - (z - wl(13)) * 0.29) < 0.006 && z > wl(40) && z < wl(-19)) return 3;
  if (side && Math.abs(x - fs(65.3)) < 0.005 && z > wl(40) && z < wl(-19)) return 3;
  if (Math.abs(n[1]) > 0.3 && x < 2.08) {
    const [zc, w] = sweep(x), d = z - zc, t = Math.min(0.045, Math.max(0.018, 0.25 * w));
    if (Math.abs(d) < w / 2) return 2;
    if (d < -w / 2 - 0.028 && d > -w / 2 - 0.028 - t) return 4;
  }
  if (x < -4.6 && Math.abs(n[1]) > 0.6 && z < FIN_TIP_Z + 0.15) return 2;
  if (x < -4.6 && Math.abs(n[1]) > 0.6 && z > FIN_TIP_Z + 0.175 && z < FIN_TIP_Z + 0.205) return 4;
  if (antiGlare && n[2] < -0.7 && ay < 0.24 && x >= fs(7.5) && x < fs(-30)) return 5;
  return 0;
}
const REGION_MAT = [M.paintWhite, M.glass, M.paintStripe, M.doorSeam, M.paintPinstripe, M.antiGlare, M.rubber];

// ---- Mesh tools --------------------------------------------------------------------------------------------------------

/**
 * Indexed vertices with normals from loose triangles: positions are welded (10 micrometres), and a corner's normal is
 * the angle-weighted mean of the face normals around its vertex that lie within `crease` degrees of its own face's.
 * So a surface is smooth where it is smooth and an edge sharper than the crease is a hard edge (the vertex is split).
 */
function creased(tris, crease = 40) {
  const cosC = Math.cos(crease * D), ids = new Map(), P = [], faces = [], around = [];
  const id = (p) => { const k = Math.round(p[0] * 1e5) + "," + Math.round(p[1] * 1e5) + "," + Math.round(p[2] * 1e5); let i = ids.get(k); if (i === undefined) { i = P.push(p) - 1; ids.set(k, i); around.push([]); } return i; };
  for (const t of tris) {
    const a = id(t[0]), b = id(t[1]), c = id(t[2]);
    if (a === b || b === c || c === a) continue;
    const g = cross(sub(P[b], P[a]), sub(P[c], P[a])), l = Math.hypot(g[0], g[1], g[2]);
    if (l < 1e-12) continue;
    const f = faces.push({ v: [a, b, c], n: [g[0] / l, g[1] / l, g[2] / l], tag: t[3] }) - 1;
    [a, b, c].forEach((v, k) => {
      const e1 = unit(sub(P[[a, b, c][(k + 1) % 3]], P[v])), e2 = unit(sub(P[[a, b, c][(k + 2) % 3]], P[v]));
      around[v].push([f, Math.acos(Math.max(-1, Math.min(1, dot(e1, e2))))]);
    });
  }
  const V = [], T = [], seen = new Map();
  for (const f of faces) {
    const out = [];
    for (const v of f.v) {
      let n = [0, 0, 0];
      for (const [g, w] of around[v]) if (dot(faces[g].n, f.n) >= cosC) n = add(n, mul(faces[g].n, w));
      n = unit(n);
      const k = v + ":" + Math.round(n[0] * 500) + "," + Math.round(n[1] * 500) + "," + Math.round(n[2] * 500);
      let i = seen.get(k);
      if (i === undefined) { i = V.push({ p: P[v], n }) - 1; seen.set(k, i); }
      out.push(i);
    }
    T.push([out[0], out[1], out[2], f.tag]);
  }
  return { V, T };
}

/**
 * Cut an indexed mesh along the boundaries of `classify(vertex) -> integer`, so that every triangle lies in one class
 * and the boundary is the classifier's own line, not the mesh's edges. First `rounds` passes halve every edge that a
 * boundary crosses (an edge is probed at its quarter points, so a band narrower than the mesh is found); then every
 * edge whose ends differ gets a vertex where the class changes (bisection), and its triangles are split there. An edge
 * is decided on its own, so neighbours stay joined. Returns T as [a, b, c, class]; V grows (attributes interpolated).
 */
function splitByClass(V, T, classify, rounds = 2) {
  const cls = V.map(classify), K = 67108864;
  const lerpV = (a, b, t) => {
    const A = V[a], B = V[b], v = { p: mix(A.p, B.p, t), n: unit(mix(A.n, B.n, t)) };
    if (A.uv) v.uv = [A.uv[0] + (B.uv[0] - A.uv[0]) * t, A.uv[1] + (B.uv[1] - A.uv[1]) * t];
    if (A.ao !== undefined) v.ao = A.ao + (B.ao - A.ao) * t;
    return v;
  };
  let tris = T.map((t) => [t[0], t[1], t[2]]);
  for (let r = 0; r < rounds; r++) {
    const mid = new Map();
    const halve = (a, b) => {
      const lo = Math.min(a, b), hi = Math.max(a, b), k = lo * K + hi;
      let m = mid.get(k);
      if (m === undefined) {
        let need = cls[lo] !== cls[hi];
        if (!need) for (const t of [0.25, 0.5, 0.75]) if (classify(lerpV(lo, hi, t)) !== cls[lo]) { need = true; break; }
        if (need) { const v = lerpV(lo, hi, 0.5); m = V.push(v) - 1; cls.push(classify(v)); } else m = -1;
        mid.set(k, m);
      }
      return m;
    };
    const next = [];
    for (const [a, b, c] of tris) {
      const ab = halve(a, b), bc = halve(b, c), ca = halve(c, a), n = (ab >= 0) + (bc >= 0) + (ca >= 0);
      if (n === 0) next.push([a, b, c]);
      else if (n === 3) next.push([a, ab, ca], [ab, b, bc], [ca, bc, c], [ab, bc, ca]);
      else if (n === 1) { if (ab >= 0) next.push([a, ab, c], [ab, b, c]); else if (bc >= 0) next.push([a, b, bc], [a, bc, c]); else next.push([a, b, ca], [ca, b, c]); }
      else if (ab < 0) next.push([c, ca, bc], [ca, a, bc], [a, b, bc]);
      else if (bc < 0) next.push([a, ab, ca], [ab, b, ca], [b, c, ca]);
      else next.push([b, bc, ab], [bc, c, ab], [c, a, ab]);
    }
    tris = next;
  }
  const cuts = new Map();
  const cut = (a, b) => {
    const lo = Math.min(a, b), hi = Math.max(a, b), k = lo * K + hi;
    let m = cuts.get(k);
    if (m === undefined) {
      let t0 = 0, t1 = 1;
      for (let i = 0; i < 14; i++) { const tm = (t0 + t1) / 2; if (classify(lerpV(lo, hi, tm)) === cls[lo]) t0 = tm; else t1 = tm; }
      m = V.push(lerpV(lo, hi, (t0 + t1) / 2)) - 1; cls.push(-1);
      cuts.set(k, m);
    }
    return m;
  };
  const out = [];
  for (const [a, b, c] of tris) {
    const A = cls[a], B = cls[b], C = cls[c];
    if (A === B && B === C) { out.push([a, b, c, A]); continue; }
    // One corner alone in its class: p, with q and r after it in winding order.
    const lone = (p, q, r, cp, cq) => { const pq = cut(p, q), rp = cut(r, p); out.push([p, pq, rp, cp], [pq, q, r, cq], [pq, r, rp, cq]); };
    if (A === B) lone(c, a, b, C, A);
    else if (B === C) lone(a, b, c, A, B);
    else if (C === A) lone(b, c, a, B, C);
    else {
      const ab = cut(a, b), bc = cut(b, c), ca = cut(c, a), g = { p: mul(add(add(V[a].p, V[b].p), V[c].p), 1 / 3), n: unit(add(add(V[a].n, V[b].n), V[c].n)), uv: V[a].uv };
      out.push([a, ab, ca, A], [b, bc, ab, B], [c, ca, bc, C], [ab, bc, ca, classify(g)]);
    }
  }
  return out;
}

/** The triangles of a grid of points (rows of equal length), wound to face away from the grid's centroid, or along `toward`. */
function gridTris(rows, wrap, toward = null) {
  const R = rows.length, C = rows[0].length, tris = [], cen = [0, 0, 0];
  rows.forEach((r) => r.forEach((p) => { for (let k = 0; k < 3; k++) cen[k] += p[k] / (R * C); }));
  for (let i = 0; i + 1 < R; i++) for (let j = 0; j < (wrap ? C : C - 1); j++) {
    const a = rows[i][j], b = rows[i][(j + 1) % C], c = rows[i + 1][j], d = rows[i + 1][(j + 1) % C];
    tris.push([a, c, b], [b, c, d]);
  }
  return faceOut(tris, toward, cen);
}
/** Wind a set of triangles so that, summed, they face away from `cen` (or along `toward`). */
function faceOut(tris, toward, cen) {
  let score = 0;
  for (const [a, b, c] of tris) { const g = cross(sub(b, a), sub(c, a)); score += dot(g, toward ?? sub(mul(add(add(a, b), c), 1 / 3), cen)); }
  return score < 0 ? tris.map(([a, b, c, ...tag]) => [a, c, b, ...tag]) : tris;
}
/** A fan over a closed ring from `centre`, facing along `n`. */
function fanTris(ring, centre, n) {
  const tris = ring.map((p, k) => [centre, p, ring[(k + 1) % ring.length]]);
  return faceOut(tris, n, centre);
}
const ringCentre = (ring) => ring.reduce((s, p) => add(s, mul(p, 1 / ring.length)), [0, 0, 0]);

/** One output part being filled (page axes until `finish`). A vertex is emitted once per material it is used with. */
function partBuilder(name, group) {
  const pos = [], nrm = [], uv = [], ao = [], mat = [], idx = [];
  let hasUv = false;
  return {
    name, group,
    /** Add indexed triangles: V [{ p, n, uv?, ao? }], T [[a, b, c, material]]. */
    add(V, T, useUv = false) {
      const seen = new Map();
      const emit = (i, m) => {
        const k = i * 64 + m; let j = seen.get(k);
        if (j === undefined) {
          const v = V[i]; j = mat.length;
          pos.push(v.p[0], v.p[1], v.p[2]); nrm.push(v.n[0], v.n[1], v.n[2]); uv.push(useUv && v.uv ? v.uv[0] : 0, useUv && v.uv ? v.uv[1] : 0); ao.push(v.ao ?? 1); mat.push(m);
          if (useUv && v.uv) hasUv = true;
          seen.set(k, j);
        }
        return j;
      };
      for (const [a, b, c, m] of T) {
        // Wound to face the normals; slivers dropped.
        const g = cross(sub(V[b].p, V[a].p), sub(V[c].p, V[a].p));
        if (dot(g, g) < 1e-18) continue;
        const flip = dot(g, add(add(V[a].n, V[b].n), V[c].n)) < 0;
        idx.push(emit(a, m), emit(flip ? c : b, m), emit(flip ? b : c, m));
      }
    },
    /** Loose triangles of one material (or [p0, p1, p2, material] each), with creased normals. */
    soup(tris, material, crease = 40, ao = 1) { const { V, T } = creased(tris, crease); if (ao !== 1) for (const v of V) v.ao = ao; this.add(V, T.map((t) => [t[0], t[1], t[2], t[3] ?? material])); },
    get vertexCount() { return mat.length; },
    raw: { pos, nrm, ao },
    finish(extra = {}) {
      const n = mat.length, positions = new Float32Array(n * 3), normals = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) {
        const p = toB([pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]]), q = toB([nrm[i * 3], nrm[i * 3 + 1], nrm[i * 3 + 2]]);
        positions.set(p, i * 3); normals.set(q, i * 3);
      }
      const part = { name, group, positions, normals, ao: new Float32Array(ao), material: new Uint8Array(mat), indices: new Uint32Array(idx), ...extra };
      if (hasUv) part.uvs = new Float32Array(uv);
      return part;
    },
  };
}

/** A hinge from page axes: the line through `point` along `axis`. */
const hinge = (kind, point, axis) => ({ kind, point: toB(point), axis: toB(unit(axis)) });

/**
 * The 4 x 4 (column-major Float32Array(16), frame B) that deflects a part by `angle` radians about its hinge:
 * the right-handed rotation about hinge.axis through hinge.point.
 */
export function hingeMatrix(h, angle, out = new Float32Array(16)) {
  const [x, y, z] = h.axis, c = Math.cos(angle), s = Math.sin(angle), t = 1 - c, p = h.point;
  const R = [t * x * x + c, t * x * y + s * z, t * x * z - s * y, t * x * y - s * z, t * y * y + c, t * y * z + s * x, t * x * z + s * y, t * y * z - s * x, t * z * z + c];
  out[0] = R[0]; out[1] = R[1]; out[2] = R[2]; out[3] = 0; out[4] = R[3]; out[5] = R[4]; out[6] = R[5]; out[7] = 0; out[8] = R[6]; out[9] = R[7]; out[10] = R[8]; out[11] = 0;
  for (let i = 0; i < 3; i++) out[12 + i] = p[i] - (R[i] * p[0] + R[3 + i] * p[1] + R[6 + i] * p[2]);
  out[15] = 1;
  return out;
}

/**
 * The page's own airframe mesh, VERBATIM from layers/aircraft.js c172Mesh (which cannot be imported without the page's
 * WebGL renderer): 3,759 vertices of [x y z, nx ny nz, r g b, material, part] in the page's axes. Kept only because the
 * baked occlusion (aircraft/c172-ao-*.bin) is per vertex of exactly this mesh; loadC172Ao checks the copy against the
 * bake's SHA-256 of the positions, so a change to the page's mesh shows as a warning, not as wrong shading.
 */
function legacyC172Mesh() {
  const v = [], idx = [];
  const vert = (p, n, c, mat, part) => { v.push(p[0], p[1], p[2], n[0], n[1], n[2], c[0], c[1], c[2], mat, part); return v.length / 11 - 1; };
  const WHITE = [0.78, 0.78, 0.76], DARK = [0.03, 0.03, 0.03], METAL = [0.55, 0.56, 0.57], PANEL = [0.13, 0.13, 0.13];
  const unit = (a) => { const k = Math.hypot(...a) || 1; return a.map((x) => x / k); };
  // A grid surface: rows of points (each a list), normals by central differences, quads between.
  const surface = (rows, colour, mat, part, wrap, toward = null) => {
    // Normals and winding face outwards: away from the surface's centroid for a closed loop (wrap), or towards the
    // direction `toward` for an open sheet.
    const R = rows.length, C = rows[0].length, first = v.length / 11;
    const cen = [0, 0, 0];
    rows.forEach((r) => r.forEach((p) => { for (let k = 0; k < 3; k++) cen[k] += p[k] / (R * C); }));
    const ns = [];
    let score = 0;
    for (let i = 0; i < R; i++) for (let j = 0; j < C; j++) {
      const im = Math.max(0, i - 1), ip = Math.min(R - 1, i + 1);
      const jm = wrap ? (j - 1 + C) % C : Math.max(0, j - 1), jp = wrap ? (j + 1) % C : Math.min(C - 1, j + 1);
      const a = rows[ip][j].map((x, k) => x - rows[im][j][k]), b = rows[i][jp].map((x, k) => x - rows[i][jm][k]);
      const n = unit([a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]);
      ns.push(n);
      const out = toward ?? rows[i][j].map((x, k) => x - cen[k]);
      score += n[0] * out[0] + n[1] * out[1] + n[2] * out[2];
    }
    const flip = score < 0;
    let q = 0;
    for (let i = 0; i < R; i++) for (let j = 0; j < C; j++) vert(rows[i][j], flip ? ns[q].map((x) => -x) : ns[q], colour, mat, part), q++;
    for (let i = 0; i + 1 < R; i++) for (let j = 0; j < (wrap ? C : C - 1); j++) {
      const a = first + i * C + j, b = first + i * C + (j + 1) % C, c = a + C, d = b + C;
      if (flip) idx.push(a, b, c, b, d, c); else idx.push(a, c, b, b, c, d);
    }
  };
  // Fuselage: superellipse sections between the stations, resampled every 10 cm (25 around).
  const S = 28, section = (x, top, bot, hw, e) => {
    const zc = (top + bot) / 2, h = (bot - top) / 2, out = [];
    for (let k = 0; k < S; k++) {
      const a = 2 * Math.PI * k / S, c = Math.cos(a), s = Math.sin(a);
      out.push([x, hw * Math.sign(c) * Math.abs(c) ** (2 / e), zc + h * Math.sign(s) * Math.abs(s) ** (2 / e)]);
    }
    return out;
  };
  const rows = [];
  for (let k = 0; k + 1 < STATIONS.length; k++) {
    const a = SECTIONS[k], b = SECTIONS[k + 1], n = Math.max(1, Math.round((b[0] - a[0]) * IN / 0.1));
    for (let i = 0; i < n; i++) {
      const [station, top, bottom, half, e] = sectionAt(a[0] + (b[0] - a[0]) * i / n);
      rows.push(section(fs(station), wl(top), wl(bottom), half * IN, e));
    }
  }
  rows.push(section(...STATIONS.at(-1)));
  surface(rows, WHITE, 0, PART.body, true);
  // Close the tail end and the nose bowl (behind the spinner) with fans.
  const fan = (ring, centre, n, colour, mat) => { const c = vert(centre, n, colour, mat, 0); const f0 = v.length / 11; ring.forEach((p) => vert(p, n, colour, mat, 0)); for (let k = 0; k < ring.length; k++) idx.push(c, f0 + k, f0 + (k + 1) % ring.length); };
  fan(rows[0], [STATIONS[0][0], 0, THRUST_Z], [1, 0, 0], [0.12, 0.12, 0.12], 1);
  // Spinner: a cone from the nose bowl to its point.
  const spin = [];
  for (let i = 0; i <= 6; i++) {
    const t = i / 6, r = 0.18 * Math.sqrt(1 - t * t) + 0.004, x = PROP_X - 0.03 + t * (fs(SPINNER_TIP_FS) - PROP_X + 0.03);
    spin.push(Array.from({ length: 16 }, (_, k) => [x, r * Math.cos(2 * Math.PI * k / 16), THRUST_Z + r * Math.sin(2 * Math.PI * k / 16)]));
  }
  surface(spin, WHITE, 0, PART.body, true);
  // Wings: NACA 2412, straight leading edge, taper outboard of 2.55 m, dihedral; the trailing 25 % is aileron outboard.
  const foil = (t) => naca(t, 0.02, 0.4, 0.12);
  const ts = [1, 0.9, 0.78, 0.75, 0.74, 0.6, 0.45, 0.3, 0.18, 0.09, 0.04, 0.012, 0];
  const wingRow = (y, from, to) => {
    const chord = Math.abs(y) <= WING.taperFrom ? WING.chord : WING.chord + (WING.tipChord - WING.chord) * (Math.abs(y) - WING.taperFrom) / (WING.tip - WING.taperFrom);
    const z0 = WING.z - Math.abs(y) * Math.tan(WING.dihedral), out = [];
    // Upper surface trailing edge to leading edge, then lower surface back: one loop.
    const t2 = ts.filter((t) => t >= from - 1e-9 && t <= to + 1e-9);
    for (const t of t2) out.push([WING.le - t * chord, y, z0 - foil(t)[0] * chord]);
    for (const t of [...t2].reverse().slice(1, -1)) out.push([WING.le - t * chord, y, z0 - foil(t)[1] * chord]);
    return out;
  };
  for (const side of [-1, 1]) {
    surface([WING.root, 1.5, 2.55, 2.9].map((y) => wingRow(y * side, 0, 1)), WHITE, 0, PART.body, true);
    surface([2.9, 4.0, 5.1].map((y) => wingRow(y * side, 0, 0.74)), WHITE, 0, PART.body, true);
    surface([5.1, 5.4].map((y) => wingRow(y * side, 0, 1)), WHITE, 0, PART.body, true);
    const ail = [2.9, 4.0, 5.1].map((y) => y * side);
    surface(ail.map((y) => wingRow(y, 0.75, 1)), WHITE, 0, side < 0 ? PART.leftAileron : PART.rightAileron, true);
    // Wing tip cap.
    const tipRow = wingRow(5.4 * side, 0, 1), c = tipRow.reduce((a, p) => a.map((x, k) => x + p[k] / tipRow.length), [0, 0, 0]);
    fan(tipRow, [c[0], 5.46 * side, c[2]], [0, side, 0], WHITE, 0);
    // Struts: streamlined tubes from the fuselage's lower side to the wing.
    const foot = WING_STATION.strut.foot, head = WING_STATION.strut.head;
    const a = stationAt(foot[0], foot[1] * side, foot[2]), b = stationAt(head[0], head[1] * side, head[2]);
    tube(a, b, 0.045, 0.02, METAL, 2);
    // Main gear: a spring-steel leg out and down to the wheel; the wheel and its fairing.
    const wheel = [GEAR.main[0], GEAR.main[1] * side, GEAR.main[2] - GEAR.mainR];
    tube([GEAR.main[0], 0.45 * side, wl(-19)], [wheel[0], wheel[1] - 0.08 * side, wheel[2]], 0.045, 0.02, METAL, 2);
    wheelAt(wheel, GEAR.mainR, 0.13, DARK);
    fairing(wheel, GEAR.mainR, 0.13, side);
  }
  // Nose gear: strut and wheel.
  const nw = [GEAR.nose[0], 0, GEAR.nose[2] - GEAR.noseR];
  tube([GEAR.nose[0] + 0.05, 0, wl(-17)], [nw[0], 0, nw[2]], 0.035, 0.035, METAL, 2);
  wheelAt(nw, GEAR.noseR, 0.11, DARK);
  fairing(nw, GEAR.noseR, 0.11, 0);
  // Horizontal tail (NACA 0012): root chord 1.2 m, tip 0.9 m, span 3.45 m; the aft 42 % is elevator.
  const tailRow = (y, from, to, xle, chord, z) => {
    const out = [], t2 = ts.filter((t) => t >= from - 1e-9 && t <= to + 1e-9);
    for (const t of t2) out.push([xle - t * chord, y, z - naca(t, 0, 0.4, 0.10)[0] * chord]);
    for (const t of [...t2].reverse().slice(1, -1)) out.push([xle - t * chord, y, z - naca(t, 0, 0.4, 0.10)[1] * chord]);
    return out;
  };
  const tsT = [1, 0.9, 0.75, 0.6, 0.59, 0.58, 0.45, 0.3, 0.18, 0.09, 0.04, 0.012, 0];
  const htLe = (y) => -4.40 - Math.abs(y) * 0.12, htCh = (y) => 1.2 - Math.abs(y) / 1.725 * 0.3;
  for (const side of [-1, 1]) {
    const ys = [0.08, 0.9, 1.725].map((y) => y * side);
    const rowsH = ys.map((y) => tailRowS(y, 0, 0.58)), rowsE = ys.map((y) => tailRowS(y, 0.59, 1));
    surface(rowsH, WHITE, 0, PART.body, true);
    surface(rowsE, WHITE, 0, PART.elevator, true);
    fan(tailRowS(1.725 * side, 0, 1), [htLe(1.725) - 0.45, 1.73 * side, TAIL_Z], [0, side, 0], WHITE, 0);
  }
  function tailRowS(y, from, to) { return tsT.filter((t) => t >= from - 1e-9 && t <= to + 1e-9).length ? tailRow(y, from, to, htLe(y), htCh(y), TAIL_Z) : []; }
  // Fin and rudder: swept, from the tailcone's top to its tip (2.64 m above the wheels); the aft 38 % is rudder.
  const finRow = (h, from, to) => {
    const z = FIN_Z + h * (FIN_TIP_Z - FIN_Z), xle = -3.95 - h * 1.15, chord = 1.55 - h * 0.75, out = [];
    const t2 = tsT.filter((t) => t >= from - 1e-9 && t <= to + 1e-9);
    for (const t of t2) out.push([xle - t * chord, naca(t, 0, 0.4, 0.10)[0] * chord, z]);
    for (const t of [...t2].reverse().slice(1, -1)) out.push([xle - t * chord, naca(t, 0, 0.4, 0.10)[1] * chord, z]);
    return out;
  };
  surface([0, 0.5, 1].map((h) => finRow(h, 0, 0.58)), WHITE, 0, PART.body, true);
  surface([0, 0.5, 1].map((h) => finRow(h, 0.59, 1)), WHITE, 0, PART.rudder, true);
  // Dorsal fin: a low wedge ahead of the fin, along the tailcone's top.
  for (const side of [-1, 1]) surface([[[-2.6, 0, FIN_Z - 0.09], [-3.95, 0.035 * side, FIN_Z]], [[-2.6, 0, FIN_Z - 0.09], [-3.97, 0, FIN_Z - 0.30]]], WHITE, 0, 0, false, [0, side, 0]);
  return { vertices: new Float32Array(v), indices: new Uint32Array(idx) };

  function tube(a, b, r0, r1, colour, mat) {
    const d = unit(b.map((x, k) => x - a[k])), p = unit(Math.abs(d[2]) < 0.9 ? [d[1], -d[0], 0] : [0, d[2], -d[1]]);
    const q = [d[1] * p[2] - d[2] * p[1], d[2] * p[0] - d[0] * p[2], d[0] * p[1] - d[1] * p[0]];
    const ring = (c) => Array.from({ length: 8 }, (_, k) => { const t = 2 * Math.PI * k / 8; return c.map((x, i) => x + p[i] * Math.cos(t) * r0 + q[i] * Math.sin(t) * r1); });
    surface([ring(a), ring(b)], colour, mat, 0, true);
  }
  function wheelAt(c, r, w, colour) {
    const rowsW = [];
    for (const y of [-w / 2, -w / 2 + 0.02, w / 2 - 0.02, w / 2]) {
      const rr = Math.abs(y) > w / 2 - 0.01 ? r * 0.72 : r;
      rowsW.push(Array.from({ length: 16 }, (_, k) => { const t = 2 * Math.PI * k / 16; return [c[0] + rr * Math.cos(t), c[1] + y, c[2] + rr * Math.sin(t)]; }));
    }
    surface(rowsW, colour, 1, 0, true);
  }
  function fairing(c, r, w, side) {
    // A wheel fairing ("speed fairing"): an elongated shell over the upper wheel.
    const L = r * 3.4, rowsF = [];
    for (let i = 0; i <= 8; i++) {
      const t = i / 8, x = c[0] + L * (0.42 - t), s = Math.sin(Math.PI * Math.min(1, t * 1.15)) ** 0.6;
      const hw = (w / 2 + 0.05) * Math.max(0.05, s), hz = (r + 0.06) * Math.max(0.05, s);
      rowsF.push(Array.from({ length: 12 }, (_, k) => { const a = Math.PI + Math.PI * k / 11; return [x, c[1] + hw * Math.cos(a), c[2] + 0.05 + hz * Math.sin(a)]; }));
    }
    surface(rowsF, [0.78, 0.78, 0.76], 0, 0, false, [0, 0, -1]);
  }
}

/**
 * The baked per-vertex occlusion of the page's own airframe mesh (bake/aircraft.py c172_occlusion; aircraft/aircraft.json
 * c172_ao), for buildC172({ ao }). It was baked for the page's 3,759-vertex mesh, so it is checked against a copy of
 * that mesh's positions (SHA-256) and carried over to this module's finer mesh by buildC172. Returns a Uint8Array, or
 * null (with a warning) when the file is not the one the manifest names or was baked from another mesh.
 * `base`: the directory of aircraft.json (default: web/aircraft/ beside this module).
 */
export async function loadC172Ao(base = new URL("../../../aircraft/", import.meta.url).href, fetchBytes = async (u) => (await fetch(u)).arrayBuffer(), fetchJson = async (u) => (await fetch(u)).json()) {
  const manifest = await fetchJson(base + "aircraft.json"), e = manifest.c172_ao;
  if (!e) return null;
  let buffer;
  if (manifest.transport === "base64-json") buffer = Uint8Array.from(atob((await fetchJson(base + e.file + ".b64.json")).data), (c) => c.charCodeAt(0)).buffer;
  else buffer = await fetchBytes(base + e.file);
  const bytes = new Uint8Array(buffer.buffer ?? buffer, buffer.byteOffset ?? 0, buffer.byteLength);
  const legacy = legacyC172Mesh(), n = legacy.vertices.length / 11, pos = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) pos[i * 3 + k] = legacy.vertices[i * 11 + k];
  if (e.vertices !== n || bytes.length !== n) { console.warn("172 occlusion was baked from another mesh: not used"); return null; }
  if (globalThis.crypto?.subtle) {
    const hex = async (b) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", b))].map((x) => x.toString(16).padStart(2, "0")).join("");
    if ((await hex(pos.buffer)) !== e.positions_sha256) { console.warn("172 occlusion was baked from another mesh: not used"); return null; }
    if ((await hex(bytes.slice().buffer)) !== e.sha256) throw new Error(e.file + " does not match its hash");
  }
  return bytes.slice();
}

/** Occlusion at the points of `raw` ({ pos, nrm } flat, page axes) from the page's mesh and its baked bytes: the four
 *  nearest baked vertices, weighted by nearness and by how alike their normals are. */
function transferAo(raw, legacy, bytes) {
  const n = legacy.vertices.length / 11, L = legacy.vertices, cell = 0.25, grid = new Map();
  const key = (i, j, k) => (i + 512) * 1048576 + (j + 512) * 1024 + (k + 512);
  for (let v = 0; v < n; v++) {
    const k = key(Math.floor(L[v * 11] / cell), Math.floor(L[v * 11 + 1] / cell), Math.floor(L[v * 11 + 2] / cell));
    let list = grid.get(k); if (!list) grid.set(k, list = []);
    list.push(v);
  }
  const m = raw.pos.length / 3, out = new Array(m);
  for (let q = 0; q < m; q++) {
    const x = raw.pos[q * 3], y = raw.pos[q * 3 + 1], z = raw.pos[q * 3 + 2], ci = Math.floor(x / cell), cj = Math.floor(y / cell), ck = Math.floor(z / cell);
    const best = [];   // [d2, vertex], the four nearest
    for (let ring = 1; ring <= 3 && best.length < 4; ring++) {
      best.length = 0;
      for (let i = ci - ring; i <= ci + ring; i++) for (let j = cj - ring; j <= cj + ring; j++) for (let k = ck - ring; k <= ck + ring; k++) {
        const list = grid.get(key(i, j, k)); if (!list) continue;
        for (const v of list) {
          const dx = L[v * 11] - x, dy = L[v * 11 + 1] - y, dz = L[v * 11 + 2] - z, d2 = dx * dx + dy * dy + dz * dz;
          if (best.length < 4) { best.push([d2, v]); best.sort((a, b) => a[0] - b[0]); }
          else if (d2 < best[3][0]) { best[3] = [d2, v]; best.sort((a, b) => a[0] - b[0]); }
        }
      }
    }
    let sum = 0, wsum = 0;
    for (const [d2, v] of best) {
      const align = raw.nrm[q * 3] * L[v * 11 + 3] + raw.nrm[q * 3 + 1] * L[v * 11 + 4] + raw.nrm[q * 3 + 2] * L[v * 11 + 5];
      const w = Math.max(0.05, align) / (d2 + 1e-4);
      sum += w * bytes[v] / 255; wsum += w;
    }
    out[q] = wsum > 0 ? sum / wsum : 1;
  }
  return out;
}

/**
 * Lamps, in B. landing, navLeft, navRight, navTail, panelFlood, dome: the page's (unchanged). HERO adds, for a renderer
 * to draw as sprites: `beacon` (the red flashing beacon on the fin's tip) and `strobes` (white, one on each wing tip
 * behind the position lamp): { position, color (linear), candela (effective intensity of the flash), period (s between
 * flashes), duration (s the flash lasts), phase (0..1 of the period at which it fires) }. 400 cd is the minimum
 * effective intensity of an anticollision light in the horizontal plane (14 CFR 23.1401(f)), and its flash rate must be
 * 40 to 100 per minute (23.1401(c)): 50 per minute here; the strobes fire together, the beacon half a period later.
 * Durations ILLUSTRATIVE (a xenon tube's flash is under a millisecond; 30 ms survives a frame). `taxi` is the second
 * lamp in the landing lamp's bay (ILLUSTRATIVE: 12 degrees down, a wider beam).
 */
function lights() {
  const tip = [WING.le - 0.12, -5.44, wingZ(5.44)], tail = [STATIONS.at(-1)[0], 0, (STATIONS.at(-1)[1] + STATIONS.at(-1)[2]) / 2];
  const ft = finAt(1), beacon = [ft.xle - 0.36 * ft.chord, 0, ft.z - 0.035], strobe = (side) => [tip[0] - 0.12, side * 5.452, tip[2]];
  const bayY = (f) => -(LAMP_BAY.y0 + (LAMP_BAY.y1 - LAMP_BAY.y0) * f);
  return {
    // PAR-36 landing lamp in the left wing's leading edge, aimed 4 degrees below the body axis; 100,000 cd, 14 degree beam (CHOSEN by the page).
    landing: { position: toB([WING.le, -2.3, wingZ(2.3)]), direction: toB([Math.cos(4 * D), 0, Math.sin(4 * D)]), candela: 100000, beamDeg: 14, lensRadius: 0.09,
      lamp: toB([WING.le - 0.05, bayY(0.25), wingZ(2.3)]) },
    taxi: { position: toB([WING.le - 0.05, bayY(0.75), wingZ(2.3)]), direction: toB([Math.cos(12 * D), 0, Math.sin(12 * D)]), candela: 20000, beamDeg: 40, lensRadius: 0.05 },
    navLeft: { position: toB(tip), color: [1, 0.05, 0.02], lensRadius: 0.09, luminance: 300 },
    navRight: { position: toB([tip[0], -tip[1], tip[2]]), color: [0.05, 1, 0.35], lensRadius: 0.09, luminance: 300 },
    navTail: { position: toB(tail), color: [1, 1, 1], lensRadius: 0.07, luminance: 300 },
    beacon: { position: toB(beacon), color: [1, 0.06, 0.02], candela: 400, period: 1.2, duration: 0.12, phase: 0.5 },
    strobes: [-1, 1].map((side) => ({ position: toB(strobe(side)), color: [1, 1, 1], candela: 400, period: 1.2, duration: 0.03, phase: 0 })),
    // The cabin's lamps: four panel floods under the glareshield's lip (0.12 cd each) and the dome lamp (8 cd). ESTIMATES of the page.
    panelFlood: LAMPS.flood.map((p) => ({ position: toB(p), candela: LAMPS.floodCd })),
    dome: { position: toB(LAMPS.dome), candela: LAMPS.domeCd },
  };
}

/**
 * The Cessna 172: exterior and cabin as parts for a deferred PBR renderer. Synchronous and pure (about 0.6 s).
 *   opts.ao: the baked occlusion's bytes (loadC172Ao), carried to the exterior's vertices; without it exterior ao is 1.
 *   opts.cabin: "high" (default), "medium" or "low": aircraft/c172-cabin.js's tier.  opts.antiGlare: false to leave the
 *   cowl's deck white, as the page's scheme has it.
 * Returns { parts, materials, propDisc, eye, coreEye, bounds, lights, instruments, atlas, triangles, vertices, frame,
 *   cabinFit: { moved, of, most } (how many cabin vertices were drawn inside the skin, and by how much at most, m) }.
 *
 * A part: { name, group: "exterior" | "interior", positions Float32Array xyz (B, metres), normals Float32Array,
 *   uvs? Float32Array ("instrumentFaces", and "cabin" for its textured panel sheet and radio faces: panelAtlas
 *   coordinates, v down; zero on every other vertex), ao Float32Array 0..1,
 *   material Uint8Array (index into materials, per vertex), indices Uint32Array, hinge? { point, axis, kind },
 *   transparent? true, cabinPart? (name of its transform in cabinPose) }.
 *
 * Glass is three parts, all `transparent`, to draw after the opaque ones with back faces culled:
 *   "glass"            the exterior glazing: the fuselage skin's windscreen, door, rear side and rear windows, facing OUT;
 *   "glassCabin"       the cabin's own windscreen and windows a little inside the skin, facing IN;
 *   "glassInstruments" the instruments' cover glasses.
 * The cabin's surfaces face inwards and the skin's outwards, so with back-face culling the eye in the seat sees the
 * cabin, through "glassCabin", and the cowl, wings and struts beyond; and a camera outside sees the skin, and through
 * "glass" the far side of the cabin. Without culling the two shells hide each other.
 *
 * Hero detail (ILLUSTRATIVE, added for the look-dev page): fittings on the exterior (two com whips, the ELT's whip, the
 * nav "cat whiskers" and the beacon's lens on the fin, the pitot tube under the left wing, fuel caps, strut cuffs, static
 * wicks, the exhaust stack, the nose bowl's inlets); in the cabin the windscreen's posts and retainer are flat sheet-metal
 * sections, the panel's sheet is textured from the atlas (labels, placards, the map door) and the radios have faces.
 * The skin's panel lines, rivets, beaded control surfaces and the registration are the renderer's (lab/hero/aircraft.js),
 * from body-space position: see REGISTRATION and decals().
 *
 * Task C (hero, all code-built here from the dimensions cited in aircraft/c172-geometry.js: TCDS 3A12 and the POH's
 * three-view; shapes ILLUSTRATIVE where so marked at each block): the nose bowl's rolled rim and recessed cooling inlets
 * and filter intake; a 0.30 m spinner; full wheel fairings with the tyres below; tubular main legs with steps and
 * brakes; the nose oleo with torque links and fork; the landing/taxi lamp bay in the left wing's leading edge (the
 * wing-mounted variant, as lights().landing has always said) under a clear cover in "glass"; rounded wing tips with
 * position and strobe lenses; flap-track fairings and aileron hinge brackets; the long dorsal fillet; door handles;
 * window seals (paintRegion class 6); the livery (sweep()); in the cabin the glareshield's stitching and the walls'
 * furniture. lights() gains `beacon`, `strobes`, `taxi`.
 *
 * Normals. Fuselage: analytic, from central differences of the lofted sections (smooth everywhere). Every other
 * exterior surface: angle-weighted face normals averaged across faces within 40 degrees of each other, so airfoils,
 * tubes and tyres are smooth and trailing edges, cut faces, caps and rims are hard edges (split vertices). Cabin:
 * aircraft/c172-cabin.js's own (analytic for its lathes, tubes and rounded boxes; flat for its polygons).
 */
export function buildC172(opts = {}) {
  const antiGlare = opts.antiGlare !== false;
  const parts = new Map();
  const part = (name, group = "exterior") => { let p = parts.get(name); if (!p) parts.set(name, p = partBuilder(name, group)); return p; };
  const extras = {};
  const painted = (V, T) => splitByClass(V, T, (v) => paintRegion(v.p, v.n, antiGlare), 2);
  /** Put painted geometry in `name`, its glass in "glass". */
  const paint = (name, V, T) => {
    const cut = painted(V, T);
    part(name).add(V, cut.filter((t) => t[3] !== 1).map((t) => [t[0], t[1], t[2], REGION_MAT[t[3]]]));
    part("glass").add(V, cut.filter((t) => t[3] === 1).map((t) => [t[0], t[1], t[2], M.glass]));
  };

  // ---- Fuselage: the page's superellipse sections, lofted every 5 cm with 96 points round (evenly in angle about
  // the section's centre, so the flat sides are as finely divided as the corners). Analytic normals.
  {
    const S = 96, rows = [];
    const section = (x, top, bot, hw, e) => {
      const zc = (top + bot) / 2, h = (bot - top) / 2, out = [];
      for (let k = 0; k < S; k++) {
        const a = 2 * Math.PI * k / S, c = Math.cos(a), s = Math.sin(a), rho = (Math.abs(c) ** e + Math.abs(s) ** e) ** (-1 / e);
        out.push([x, hw * rho * c, zc + h * rho * s]);
      }
      return out;
    };
    for (let k = 0; k + 1 < SECTIONS.length; k++) {
      const a = SECTIONS[k], b = SECTIONS[k + 1], n = Math.max(1, Math.round((b[0] - a[0]) * IN / 0.05));
      for (let i = 0; i < n; i++) { const [station, top, bottom, half, e] = sectionAt(a[0] + (b[0] - a[0]) * i / n); rows.push(section(fs(station), wl(top), wl(bottom), half * IN, e)); }
    }
    rows.push(section(...STATIONS.at(-1)));
    // HERO: the nose bowl. The page's loft ends in a flat face at FS -37; here its rim is rolled over a 35 mm radius
    // (four rings), so the cowl's front has a lip that catches the light. ILLUSTRATIVE radius.
    const BOWL_R = 0.035, [bx, btop, bbot, bhw, be] = STATIONS[0];
    rows[0] = section(bx - BOWL_R, btop, bbot, bhw, be);
    rows.unshift(...[80, 60, 40, 20].map((deg) => { const c = BOWL_R * (1 - Math.cos(deg * D)); return section(bx - BOWL_R + BOWL_R * Math.sin(deg * D), btop + c, bbot - c, bhw - c, be); }));
    const R = rows.length, V = [], T = [];
    for (let i = 0; i < R; i++) for (let j = 0; j < S; j++) {
      const im = Math.max(0, i - 1), ip = Math.min(R - 1, i + 1), a = sub(rows[ip][j], rows[im][j]), b = sub(rows[i][(j + 1) % S], rows[i][(j + S - 1) % S]);
      let n = unit(cross(a, b));
      // Outwards: away from the section's own centre.
      if (dot(n, sub(rows[i][j], [rows[i][j][0], 0, (rows[i][0][2] + rows[i][S / 2][2]) / 2])) < 0) n = mul(n, -1);
      V.push({ p: rows[i][j], n });
    }
    for (let i = 0; i + 1 < R; i++) for (let j = 0; j < S; j++) { const a = i * S + j, b = i * S + (j + 1) % S; T.push([a, a + S, b], [b, a + S, b + S]); }
    paint("fuselage", V, T);
    // HERO: the nose bowl's face, from the rolled rim in to the spinner's backplate, with real depth: the two cooling
    // inlets beside the spinner (0.12 x 0.12 m, 75 mm deep, their lips rounded by the same displacement) and the
    // induction air filter's intake under it (0.22 x 0.07 m), as a 172N/P's nose bowl has them. ILLUSTRATIVE sizes
    // (by eye from the type; the bowl is 0.71 m across at FS -37 by the page's section).
    {
      const ring = rows[0].flatMap((q, j) => [q, mix(q, rows[0][(j + 1) % S], 1 / 3), mix(q, rows[0][(j + 1) % S], 2 / 3)]), N2 = ring.length, NR = 36, RB = CUT.spinnerR + 0.012;
      const f1 = (y, z) => Math.abs((Math.abs(y) - 0.219) / 0.057) ** 3 + Math.abs((z - THRUST_Z + 0.015) / 0.088) ** 3;
      const f2 = (y, z) => Math.abs(y / 0.13) ** 4 + Math.abs((z - THRUST_Z - 0.262) / 0.036) ** 4;
      const face = Array.from({ length: NR + 1 }, (_, k) => ring.map((q, j) => {
        const a = 2 * Math.PI * j / N2, g = mix(q, [q[0], RB * Math.cos(a), THRUST_Z + RB * Math.sin(a)], k / NR);
        return [g[0] - 0.08 * smooth(1, 0.12, f1(g[1], g[2])) - 0.05 * smooth(1, 0.12, f2(g[1], g[2])), g[1], g[2]];
      }));
      const { V: FV, T: FT } = creased(gridTris(face, true, [1, 0, 0]), 88);
      for (const v of FV) v.ao = 1 - 0.9 * Math.max(smooth(1, 0.12, f1(v.p[1], v.p[2])), smooth(1, 0.12, f2(v.p[1], v.p[2])));
      const cls = (v) => (f1(v.p[1], v.p[2]) < 0.3 ? 1 : f2(v.p[1], v.p[2]) < 0.3 ? 2 : 0);
      part("fuselage").add(FV, splitByClass(FV, FT, cls, 1).map((t) => [t[0], t[1], t[2], [M.paintWhite, M.void, M.void][t[3]]]));
      part("fuselage").soup(fanTris(face[NR], [bx - 0.004, 0, THRUST_Z], [1, 0, 0]), M.matteBlack);
    }
    part("fuselage").soup(fanTris(rows[R - 1], ringCentre(rows[R - 1]), [-1, 0, 0]), M.paintWhite);
  }

  // ---- Wings: NACA 2412, straight leading edge, taper outboard of 2.55 m, dihedral. Each is cut into the fixed wing,
  // a flap (inboard, the aft 30 %) and an aileron (outboard, the aft 25 %), every piece closed at its ends.
  const cosTs = Array.from({ length: 33 }, (_, k) => (1 - Math.cos(Math.PI * k / 32)) / 2);
  const span = (from, to) => [from, ...cosTs.filter((t) => t > from + 1e-6 && t < to - 1e-6), to];
  /** A closed section loop at span y between chord fractions from..to: upper surface from the back forwards, lower back again. */
  const loopOf = (pt) => (y, from, to) => {
    const ts = span(from, to), up = [...ts].reverse().map((t) => pt(y, t, 0)), lo = ts.map((t) => pt(y, t, 1));
    return from === 0 ? [...up, ...lo.slice(1)] : [...up, ...lo];
  };
  /** A lofted piece between two or more section loops, capped at both ends. */
  const piece = (loops, dirA, dirB) => [...gridTris(loops, true), ...fanTris(loops[0], ringCentre(loops[0]), dirA), ...fanTris(loops.at(-1), ringCentre(loops.at(-1)), dirB)];
  const wingLoop = loopOf((y, t, lower) => { const c = wingChord(y); return [WING.le - t * c, y, wingZ(y) - naca(t, 0.02, 0.4, 0.12)[lower] * c]; });
  for (const side of [-1, 1]) {
    const sfx = side < 0 ? "L" : "R", wing = part("wing" + sfx), inb = [0, -side, 0], outb = [0, side, 0];
    if (side < 0) {
      // HERO: the landing and taxi lamps' bay in the left wing's leading edge (as the 172's wing-mounted pair: two PAR-36
      // lamps, 4.5 in across, behind one clear cover). The bay is the leading 7 % of the chord between 2.17 and 2.43 m
      // out; the cover follows the airfoil and goes to "glass". ILLUSTRATIVE placement (the page's LIGHTS.landing).
      const y0 = LAMP_BAY.y0, y1 = LAMP_BAY.y1, tb = LAMP_BAY.t, aft = CUT.flapT - CUT.gap;
      wing.soup(piece([WING.root, y0].map((y) => wingLoop(y * side, 0, aft)), inb, outb), M.paintWhite);
      wing.soup(piece([y0, y1].map((y) => wingLoop(y * side, tb, aft)), inb, outb), M.reflector);
      wing.soup(piece([y1, WING.taperFrom, CUT.flapTo].map((y) => wingLoop(y * side, 0, aft)), inb, outb), M.paintWhite);
      const nose = (y) => { const ts = span(0, tb), c = wingChord(y), pt = (t, lower) => [WING.le - t * c, y * side, wingZ(y) - naca(t, 0.02, 0.4, 0.12)[lower] * c]; return [...[...ts].reverse().map((t) => pt(t, 0)), ...ts.slice(1).map((t) => pt(t, 1))]; };
      part("glass").soup(gridTris([y0, (y0 + y1) / 2, y1].map(nose), false, [1, 0, 0]), M.glass, 60);
      for (const y of [(3 * y0 + y1) / 4, (y0 + 3 * y1) / 4]) {
        const c = wingChord(y), xb = WING.le - tb * c, zc = wingZ(y) - (naca(tb, 0.02, 0.4, 0.12)[0] + naca(tb, 0.02, 0.4, 0.12)[1]) / 2 * c, cen = [xb, y * side, zc];
        const rg = (x, r) => Array.from({ length: 20 }, (_, k) => [x, y * side + r * Math.cos(2 * Math.PI * k / 20), zc + r * Math.sin(2 * Math.PI * k / 20)]);
        wing.soup(gridTris([rg(xb, 0.057), rg(xb + 0.012, 0.057), rg(xb + 0.012, 0.05)], true, [1, 0, 0]), M.aluminiumBare, 40);
        wing.soup([...gridTris([rg(xb + 0.012, 0.05), rg(xb + 0.018, 0.03)], true, [1, 0, 0]), ...fanTris(rg(xb + 0.018, 0.03), add(cen, [0.02, 0, 0]), [1, 0, 0])], M.lensClear, 60);
      }
    } else wing.soup(piece([WING.root, WING.taperFrom, CUT.flapTo].map((y) => wingLoop(y * side, 0, CUT.flapT - CUT.gap)), inb, outb), M.paintWhite);
    wing.soup(piece([CUT.flapTo, CUT.aileronTo].map((y) => wingLoop(y * side, 0, CUT.aileronT - CUT.gap)), inb, outb), M.paintWhite);
    const tipLoop = wingLoop(CUT.tipFrom * side, 0, 1), tc = ringCentre(tipLoop);
    wing.soup([...gridTris([wingLoop(CUT.aileronTo * side, 0, 1), tipLoop], true), ...fanTris(wingLoop(CUT.aileronTo * side, 0, 1), ringCentre(wingLoop(CUT.aileronTo * side, 0, 1)), inb)], M.paintWhite);
    // HERO: the tip's cap, rounded over (the 172's moulded tip), in the band's blue.
    {
      const caps = [0, 20, 40, 60, 78].map((deg) => tipLoop.map((q) => [tc[0] + (q[0] - tc[0]) * (1 - 0.05 * (1 - Math.cos(deg * D))), q[1] + side * (WING.tip - CUT.tipFrom) * Math.sin(deg * D), tc[2] + (q[2] - tc[2]) * Math.cos(deg * D)]));
      wing.soup([...gridTris(caps, true), ...fanTris(caps.at(-1), [tc[0], WING.tip * side, tc[2]], outb)], M.paintStripe, 60);
    }
    part("flap" + sfx).soup(piece([WING.root + 0.01, WING.taperFrom, CUT.flapTo - 0.01].map((y) => wingLoop(y * side, CUT.flapT, 1)), inb, outb), M.paintWhite);
    part("aileron" + sfx).soup(piece([CUT.flapTo + 0.01, CUT.aileronTo - 0.01].map((y) => wingLoop(y * side, CUT.aileronT, 1)), inb, outb), M.paintWhite);
    // Hinges. Aileron: the page's line, along the 75 % chord. Flap: the 172's flap runs aft on tracks as it lowers; here it
    // turns about a line 0.10 m under the chord at 70 %, which carries its nose aft and down (APPROXIMATE).
    const line = (t, y0, y1, drop) => {
      const a = [WING.le - t * wingChord(y0), y0 * side, wingZ(y0) + drop], b = [WING.le - t * wingChord(y1), y1 * side, wingZ(y1) + drop];
      return [a, mul(sub(b, a), side)];
    };
    extras["aileron" + sfx] = { hinge: hinge("aileron" + sfx, ...line(CUT.aileronT, CUT.flapTo, CUT.aileronTo, 0)) };
    extras["flap" + sfx] = { hinge: hinge("flap" + sfx, ...line(CUT.flapT, WING.root, CUT.flapTo, 0.10)) };
    // Struts: streamlined tubes from the fuselage's lower side to the wing.
    const foot = WING_STATION.strut.foot, head = WING_STATION.strut.head;
    part("struts").soup(tube(stationAt(foot[0], foot[1] * side, foot[2]), stationAt(head[0], head[1] * side, head[2]), 0.045, 0.02, 16), M.paintWhite);
    // Main gear: a leg out and down to the wheel, the wheel, and its fairing.
    const wheel = [GEAR.main[0], GEAR.main[1] * side, GEAR.main[2] - GEAR.mainR];
    // HERO: the main leg: the 172's tapered tubular spring-steel leg (1971 on) under its sheet fairing, so an elliptic
    // section 110 x 44 mm at the fuselage tapering to 64 x 30 mm at the axle (ILLUSTRATIVE sizes), a cuff where it leaves
    // the belly, the cabin step on it, and the brake's disc and calliper inboard of the wheel.
    {
      const a = [GEAR.main[0], 0.42 * side, wl(-19.5)], b = [wheel[0], wheel[1] - 0.085 * side, wheel[2] - 0.02], d = unit(sub(b, a));
      part("gear").soup(taperTube(a, b, [0.055, 0.022], [0.032, 0.015], 16, 6), M.paintWhite, 60);
      part("gear").soup(spindle(add(a, mul(d, 0.05)), d, 0.13, 0.085, 0.04), M.paintWhite, 60);
      const st = mix(a, b, 0.36);
      part("gear").soup(slab(add(st, [0.07, 0, -0.012]), [0.075, 0.045, 0.006]), M.matteBlack, 30);
      part("gear").soup(taperTube(add(st, [0.07, 0, -0.008]), add(st, [0.0, 0, 0.0]), [0.012, 0.006], [0.012, 0.006], 6, 1), M.aluminiumBare, 60);
      const ax = [wheel[0], wheel[1] - 0.075 * side, wheel[2]];
      part("gear").soup(disc(ax, [0, side, 0], 0.085, 0.006), M.exhaustSteel, 40);
      part("gear").soup(slab(add(ax, [-0.07, 0, -0.03]), [0.022, 0.018, 0.03]), M.aluminiumBare, 30);
      part("gear").soup(taperTube(b, [wheel[0], wheel[1] - 0.05 * side, wheel[2]], [0.016, 0.016], [0.016, 0.016], 8, 1), M.aluminiumBare, 60);
    }
    wheelInto(part("wheel" + sfx), wheel, GEAR.mainR, 0.13);
    extras["wheel" + sfx] = { hinge: hinge("wheel" + sfx, wheel, [0, -1, 0]) };
    fairingInto(part("gear"), wheel, GEAR.mainR, 0.13);
  }
  // Nose gear: strut, wheel, fairing.
  {
    const nw = [GEAR.nose[0], 0, GEAR.nose[2] - GEAR.noseR];
    // HERO: the nose leg: the oleo's cylinder out of the cowl, its chromed piston, the torque links behind, the fork's
    // crown going into the fairing. ILLUSTRATIVE sizes.
    {
      const top = [GEAR.nose[0] + 0.06, 0, wl(-17) - 0.03], crown = [nw[0] + 0.012, 0, nw[2] - GEAR.noseR - 0.035], mid = mix(top, crown, 0.52), d = unit(sub(crown, top));
      part("gear").soup(taperTube(top, mid, [0.031, 0.031], [0.031, 0.031], 16, 1), M.paintWhite, 60);
      part("gear").soup(disc(mid, d, 0.035, 0.012), M.aluminiumBare, 40);
      part("gear").soup(taperTube(mid, crown, [0.019, 0.019], [0.019, 0.019], 14, 1), M.chrome, 60);
      part("gear").soup(disc(add(crown, mul(d, -0.03)), d, 0.03, 0.03), M.aluminiumBare, 40);
      const k0 = add(mix(top, mid, 0.85), [-0.03, 0, 0]), k1 = add(crown, [-0.03, 0, -0.03]), knee = add(mix(k0, k1, 0.5), [-0.085, 0, 0]);
      for (const y of [-0.014, 0.014]) for (const [p0, p1] of [[k0, knee], [knee, k1]]) part("gear").soup(taperTube(add(p0, [0, y, 0]), add(p1, [0, y, 0]), [0.008, 0.008], [0.008, 0.008], 6, 1), M.aluminiumBare, 60);
    }
    wheelInto(part("noseWheel"), nw, GEAR.noseR, 0.11);
    extras.noseWheel = { hinge: hinge("noseWheel", nw, [0, -1, 0]) };
    fairingInto(part("gear"), nw, GEAR.noseR, 0.11);
    // The fork's arms from the crown down either side of the tyre to the axle (inside the fairing but for their tops).
    for (const y of [-0.075, 0.075]) part("gear").soup(taperTube([nw[0] + 0.012, y * 0.6, nw[2] - GEAR.noseR - 0.035], [nw[0], y, nw[2]], [0.014, 0.010], [0.014, 0.010], 8, 1), M.aluminiumBare, 60);
  }

  // ---- Tail: NACA 0010 surfaces. Horizontal: root chord 1.2 m, tip 0.9 m, span 3.45 m, the aft 41 % elevator.
  const tailLoop = loopOf((y, t, lower) => { const c = htCh(y); return [htLe(y) - t * c, y, TAIL_Z - naca(t, 0, 0.4, 0.10)[lower] * c]; });
  for (const side of [-1, 1]) {
    const inb = [0, -side, 0], outb = [0, side, 0], ys = [0.08 * side, 1.725 * side];
    part("tail").soup(piece(ys.map((y) => tailLoop(y, 0, CUT.tailFixedT)), inb, outb), M.paintWhite);
    part("elevator").soup(piece(ys.map((y) => tailLoop(y, CUT.elevatorT, 1)), inb, outb), M.paintWhite);
  }
  // The elevator's hinge: the page turns it about a point 0.16 m above its chord plane (a number left from an older
  // tail); here the line is on the chord plane at the cut, which sweeps 3 cm over the half span: its mean, straight across.
  extras.elevator = { hinge: hinge("elevator", [(htLe(0) - 0.585 * htCh(0) + htLe(1.725) - 0.585 * htCh(1.725)) / 2, 0, TAIL_Z], [0, 1, 0]) };
  // Fin and rudder: swept, from the tailcone's top to the tip; the aft 41 % is rudder. Painted (the fin's stripes).
  const finLoop = loopOf((h, t, lower) => { const f = finAt(h); return [f.xle - t * f.chord, naca(t, 0, 0.4, 0.10)[lower] * f.chord, f.z]; });
  // (Thirteen sections up the fin, though it is a ruled surface: the stripes are cut where the mesh's edges find them.)
  const finHs = Array.from({ length: 13 }, (_, k) => k / 12);
  { const { V, T } = creased(piece(finHs.map((h) => finLoop(h, 0, CUT.tailFixedT)), [0, 0, 1], [0, 0, -1])); paint("tail", V, T); }
  { const { V, T } = creased(piece(finHs.map((h) => finLoop(h, CUT.rudderT, 1)), [0, 0, 1], [0, 0, -1])); paint("rudder", V, T); }
  {
    const p = (h) => { const f = finAt(h); return [f.xle - 0.585 * f.chord, 0, f.z]; };
    extras.rudder = { hinge: hinge("rudder", p(0), sub(p(1), p(0))) };
  }
  // Dorsal fin (HERO: the 172's long dorsal fillet): its ridge leaves the tailcone's top 1.65 m ahead of where it meets
  // the fin's leading edge 0.34 m up, in a curve; a thin wedge section sunk a little into the skin. ILLUSTRATIVE shape.
  {
    const N = 14, top = (x) => wl(topWL((fs(0) - x) / IN, 0)), xr = (s) => -2.6 - s * 1.652;
    for (const side of [-1, 1]) {
      const rows = Array.from({ length: N + 1 }, (_, k) => { const s = k / N, x = xr(s), zt = top(x); return [[x, side * (0.012 + 0.03 * Math.sqrt(s)), zt + 0.012], [x, 0, zt - 0.34 * s ** 1.7 - 0.002]]; });
      part("tail").soup(gridTris(rows, false, [0, side, 0]), M.paintWhite, 60);
    }
  }

  // ---- Spinner and propeller. The page draws the propeller as a flat disc with two analytic blades (PROP_FS); here are
  // two real blades with the same plan (chord 0.10 + 0.08 sin(pi r/R) m), twisted to a 57 in pitch (the 172P's McCauley
  // 1C160/DTM7557), on the page's spinner. ILLUSTRATIVE sections; the back of a blade is matt black, the tips banded.
  const hub = [PROP_X, 0, THRUST_Z];
  {
    const rows = [];
    for (let i = 0; i <= 14; i++) {
      const t = Math.sin(Math.PI / 2 * i / 14), r = CUT.spinnerR * Math.sqrt(Math.max(0, 1 - t * t)) + 0.004 * (1 - t), x = PROP_X - 0.03 + t * (fs(SPINNER_TIP_FS) - PROP_X + 0.03);
      rows.push(Array.from({ length: 32 }, (_, k) => [x, r * Math.cos(2 * Math.PI * k / 32), THRUST_Z + r * Math.sin(2 * Math.PI * k / 32)]));
    }
    part("spinner").soup(gridTris(rows, true), M.aluminiumPolished, 60);
    extras.spinner = { hinge: hinge("prop", hub, [1, 0, 0]) };
  }
  {
    const pitch = 57 * IN, radii = [0.13, 0.19, 0.26, 0.34, 0.42, 0.50, 0.58, 0.66, 0.74, 0.82, 0.90, 0.95, 0.975, 0.99, 1.0].map((f) => f * PROP_R);
    const bts = span(0, 1).filter((_, k) => k % 2 === 0 || k < 6);
    for (const phi of [0, Math.PI]) {
      const tris = [];
      const er = [0, Math.cos(phi), Math.sin(phi)], et = [0, -Math.sin(phi), Math.cos(phi)];
      const loops = radii.map((r) => {
        const f = r / PROP_R, chord = (0.10 + 0.08 * Math.sin(Math.PI * Math.min(1, f * 1.05))) * (f > 0.9 ? Math.sqrt(Math.max(0.04, 1 - ((f - 0.9) / 0.1) ** 2 * 0.75)) : 1);
        const beta = Math.atan(pitch / (2 * Math.PI * r)), thick = 0.22 - 0.16 * Math.min(1, (f - 0.13) / 0.6);
        const cd = add(mul(et, Math.cos(beta)), mul([1, 0, 0], Math.sin(beta))), nd = sub(mul([1, 0, 0], Math.cos(beta)), mul(et, Math.sin(beta)));
        const pt = (t, lower) => add(add(hub, mul(er, r)), add(mul(cd, (0.4 - t) * chord), mul(nd, naca(t, 0.03, 0.4, thick)[lower] * chord)));
        return [...[...bts].reverse().map((t) => [pt(t, 0), 0]), ...bts.slice(1).map((t) => [pt(t, 1), 1])];
      });
      const C = loops[0].length;
      for (let i = 0; i + 1 < loops.length; i++) for (let j = 0; j < C; j++) {
        const a = loops[i][j], b = loops[i][(j + 1) % C], c = loops[i + 1][j], d = loops[i + 1][(j + 1) % C], f = (radii[i] + radii[i + 1]) / 2 / PROP_R;
        // The quad's face: front (the cambered surface, facing forward) or back (and the trailing edge's closure).
        const back = a[1] === 1 || b[1] === 1;
        const m = f > 0.95 ? M.propTipRed : f > 0.9 ? M.propTipWhite : back ? M.matteBlack : M.aluminiumBare;
        tris.push([a[0], c[0], b[0], m], [b[0], c[0], d[0], m]);
      }
      const tip = loops.at(-1).map((q) => q[0]), all = loops.flat().map((q) => q[0]);
      part("prop").soup([...faceOut(tris, null, ringCentre(all)), ...fanTris(tip, ringCentre(tip), er).map((t) => [...t, M.propTipRed])], M.aluminiumBare, 50);
    }
    extras.prop = { hinge: hinge("prop", hub, [1, 0, 0]) };
  }

  // ---- Occlusion for the exterior, from the page's bake.
  if (opts.ao) {
    const legacy = legacyC172Mesh();
    if (opts.ao.length !== legacy.vertices.length / 11) console.warn("172 occlusion does not fit the page's mesh: not used");
    else for (const [name, p] of parts) { if (name === "prop") continue; const ao = transferAo(p.raw, legacy, opts.ao); for (let i = 0; i < ao.length; i++) p.raw.ao[i] *= ao[i]; }
  }

  // ---- Fittings (ILLUSTRATIVE: placed by eye from photographs of 172N/P airframes, not from drawings). Added after the
  // occlusion transfer, so they keep ao = 1. Page axes (x forward, y right, z down), as everything above.
  {
    const frameOf = (d) => { const p = unit(Math.abs(d[2]) < 0.9 ? [d[1], -d[0], 0] : [0, d[2], -d[1]]); return [p, cross(d, p)]; };
    const ringAt = (c, d, r0, r1, n) => { const [p, q] = frameOf(d); return Array.from({ length: n }, (_, k) => { const t = 2 * Math.PI * k / n; return add(c, add(mul(p, Math.cos(t) * r0), mul(q, Math.sin(t) * r1))); }); };
    /** A round rod from a to b, radius ra to rb, capped. */
    const rod = (a, b, ra, rb, n = 6) => { const d = unit(sub(b, a)), A = ringAt(a, d, ra, ra, n), B = ringAt(b, d, rb, rb, n); return [...gridTris([A, B], true), ...fanTris(B, b, d), ...fanTris(A, a, mul(d, -1))]; };
    /** A spindle (an ellipsoid of half length L along d, radii r0 across and r1 through): a fairing's cuff. */
    const cuff = (c, d, L, r0, r1) => gridTris(Array.from({ length: 9 }, (_, i) => { const s = -1 + 2 * i / 8, k = Math.sqrt(Math.max(1e-4, 1 - s * s)); return ringAt(add(c, mul(d, s * L)), d, r0 * k, r1 * k, 14); }), true);
    const skinTop = (station, butt) => [fs(station), butt * IN, wl(topWL(station, butt))];
    const foil = (t) => naca(t, 0.02, 0.4, 0.12);
    // Two communication whips on the cabin roof, raked aft, and the locator transmitter's whip on the tailcone.
    for (const [station, butt] of [[50, -6.5], [63, 6.5]]) {
      const b = skinTop(station, butt), neck = add(b, [-0.012, 0, -0.035]);
      part("fuselage").soup([...rod(add(b, [0, 0, 0.006]), neck, 0.021, 0.008, 10), ...rod(neck, add(b, [-0.27, 0, -0.56]), 0.0055, 0.0025, 6)], M.antennaWhite, 50);
    }
    { const b = skinTop(124, 0); part("fuselage").soup([...rod(add(b, [0, 0, 0.004]), add(b, [-0.006, 0, -0.02]), 0.012, 0.005, 8), ...rod(add(b, [-0.006, 0, -0.02]), add(b, [-0.12, 0, -0.42]), 0.003, 0.0015, 5)], M.matteBlack, 50); }
    // The navigation receiver's "cat whisker" pair near the fin's tip, and the beacon's red lens on the tip (unlit).
    {
      const f = finAt(0.9), x0 = f.xle - 0.28 * f.chord;
      for (const s of [-1, 1]) part("tail").soup(rod([x0, s * 0.015, f.z], [x0 - 0.36, s * 0.27, f.z], 0.005, 0.0035, 6), M.aluminiumBare, 50);
      const t = finAt(1), c = [t.xle - 0.36 * t.chord, 0, t.z + 0.004];
      const rows = Array.from({ length: 6 }, (_, i) => { const a = i / 5 * Math.PI / 2; return ringAt(add(c, [0, 0, -0.012 - 0.045 * Math.sin(a)]), [0, 0, -1], 0.03 * Math.cos(a) + 1e-4, 0.03 * Math.cos(a) + 1e-4, 12); });
      part("tail").soup(gridTris([ringAt(c, [0, 0, -1], 0.03, 0.03, 12), ...rows], true), M.lensRed, 50);
    }
    // The pitot tube under the left wing: a blade down from the lower surface and the head pointing forward.
    {
      const y = -2.95, c = wingChord(y), x = WING.le - 0.18 * c, zl = wingZ(y) - foil(0.18)[1] * c;
      part("wingL").soup([...tube([x, y, zl - 0.012], [x + 0.02, y, zl + 0.09], 0.005, 0.024, 10), ...rod([x - 0.01, y, zl + 0.09], [x + 0.19, y, zl + 0.09], 0.009, 0.0065, 8)], M.aluminiumBare, 50);
    }
    // HERO: the lamps' lenses: red (left) and green (right) position lamps on the tips' leading corners with the strobes'
    // clear lenses behind them, and the white tail lamp on the tailcone's end. Where lights() says they are.
    for (const side of [-1, 1]) {
      const c = [WING.le - 0.12, side * (WING.tip - 0.012), wingZ(WING.tip)];
      part(side < 0 ? "wingL" : "wingR").soup(spindle(c, [1, 0, 0], 0.07, 0.022, 0.026, 12), side < 0 ? M.lensRed : M.lensGreen, 60);
      part(side < 0 ? "wingL" : "wingR").soup(spindle(add(c, [-0.12, side * 0.004, 0]), [1, 0, 0], 0.04, 0.018, 0.02, 12), M.lensClear, 60);
    }
    // HERO: under each wing the flap tracks' fairings (two a side) and the aileron's hinge brackets (two a side): thin
    // blades at the cut lines; and the doors' outside handles (a chromed flush lever on each door's aft edge). ILLUSTRATIVE.
    for (const side of [-1, 1]) {
      for (const [y, t, L] of [[1.05, CUT.flapT, 0.15], [2.45, CUT.flapT, 0.15], [3.25, CUT.aileronT, 0.09], [4.75, CUT.aileronT, 0.09]]) {
        const c = wingChord(y), x = WING.le - (t - 0.02) * c, zl = wingZ(y) - naca(t - 0.02, 0.02, 0.4, 0.12)[1] * c;
        part(side < 0 ? "wingL" : "wingR").soup(spindle([x, y * side, zl + 0.012], [1, 0, 0], L, 0.007, 0.032, 10), M.paintWhite, 60);
      }
      const hs = 60, hw = sectionAt(hs)[3] * IN;
      part("fuselage").soup(slab([fs(hs), side * (hw + 0.002), wl(7)], [0.055, 0.005, 0.011]), M.chrome, 30);
      part("fuselage").soup(slab([fs(hs) - 0.02, side * (hw + 0.0005), wl(7)], [0.085, 0.004, 0.02]), M.matteBlack, 30);
    }
    { const e = STATIONS.at(-1); part("fuselage").soup(spindle([e[0] - 0.004, 0, (e[1] + e[2]) / 2], [1, 0, 0], 0.03, 0.014, 0.014, 10), M.lensClear, 60); }
    const wick = (p, droop) => rod(add(p, [0.012, 0, 0]), add(p, [-0.13, 0, droop]), 0.0022, 0.0012, 3);
    for (const side of [-1, 1]) {
      const sfx = side < 0 ? "L" : "R";
      // Fuel filler caps on the tanks' upper skins.
      { const y = side * 1.22, c = wingChord(y), x = WING.le - 0.34 * c, zu = wingZ(y) - foil(0.34)[0] * c;
        part("wing" + sfx).soup(rod([x, y, zu + 0.004], [x, y, zu - 0.007], 0.043, 0.040, 16), M.aluminiumBare, 50);
        part("wing" + sfx).soup(rod([x, y, zu - 0.007], [x, y, zu - 0.013], 0.014, 0.011, 8), M.redPlastic, 50); }
      // Strut fairings: a cuff where the strut meets the fuselage and another under the wing.
      { const foot = WING_STATION.strut.foot, head = WING_STATION.strut.head, F = stationAt(foot[0], foot[1] * side, foot[2]), H = stationAt(head[0], head[1] * side, head[2]), d = unit(sub(H, F));
        part("struts").soup(cuff(add(F, mul(d, 0.02)), d, 0.12, 0.06, 0.032), M.paintWhite, 60);
        part("struts").soup(cuff(sub(H, mul(d, 0.0)), d, 0.11, 0.058, 0.03), M.paintWhite, 60); }
      // Static wicks on the trailing edges.
      for (const y of [3.3, 4.75]) part("aileron" + sfx).soup(wick([WING.le - wingChord(y), y * side, wingZ(y)], 0.012), M.rubber);
      for (const y of [0.75, 1.55]) part("elevator").soup(wick([htLe(y) - htCh(y), y * side, TAIL_Z], 0.012), M.rubber);
    }
    for (const h of [0.35, 0.8]) { const f = finAt(h); part("rudder").soup(wick([f.xle - f.chord, 0, f.z], 0), M.rubber); }
    // The exhaust stack out of the lower cowl on the right, its bore dark.
    {
      const a = [fs(-10), 0.16, 0.68], b = [fs(-10) - 0.055, 0.16, 0.85], d = unit(sub(b, a));
      part("fuselage").soup(rod(a, b, 0.029, 0.029, 14), M.exhaustSteel, 50);
      part("fuselage").soup(fanTris(ringAt(add(b, mul(d, 0.0015)), d, 0.024, 0.024, 14), add(b, mul(d, 0.0015)), d), M.matteBlack);
    }
  }

  // ---- The cabin (aircraft/c172-cabin.js buildCabin), sorted into parts; the panel's sheet cut at the instruments.
  const atlas = atlasLayout(opts.atlasCell ?? 256);
  let cabinFit = null;
  {
    const { v, idx } = buildCabin(opts.cabin ?? "high"), n = v.length / 12, V = new Array(n);
    // The page draws the cabin only from the seat, and some of it stands outside the skin (the baggage wall's and the
    // firewall's corners, the walls aft of the rear door post, by up to a few centimetres). Seen from outside that shows,
    // so every cabin point is kept within 0.97 of the skin's section at its station (drawn in towards the section's centre).
    let moved = 0, most = 0;
    const within = (p) => {
      const station = (fs(0) - p[0]) / IN;
      if (station < SECTIONS[0][0] || station > SECTIONS.at(-1)[0]) return p;
      const [, top, bot, hw, e] = sectionAt(station), zc = (wl(top) + wl(bot)) / 2, h = (wl(bot) - wl(top)) / 2;
      const rho = (Math.abs(p[1] / (hw * IN)) ** e + Math.abs((p[2] - zc) / h) ** e) ** (1 / e);
      if (rho <= 0.97) return p;
      const s = 0.97 / rho, q = [p[0], p[1] * s, zc + (p[2] - zc) * s];
      moved++; most = Math.max(most, Math.hypot(q[1] - p[1], q[2] - p[2]));
      return q;
    };
    for (let i = 0; i < n; i++) V[i] = { p: within([v[i * 12], v[i * 12 + 1], v[i * 12 + 2]]), n: [v[i * 12 + 3], v[i * 12 + 4], v[i * 12 + 5]], uv: [v[i * 12 + 6], v[i * 12 + 7]], ao: v[i * 12 + 11] };
    cabinFit = { moved, of: n, most };
    const partName = Object.fromEntries(Object.entries(CABPART).filter(([k]) => k !== "count").map(([k, i]) => [i, k]));
    const panel0 = onPanel(0, 6), onSheet = (i) => Math.abs(dot(sub([v[i * 12], v[i * 12 + 1], v[i * 12 + 2]], panel0), PANEL_N)) < 1e-5 && dot(V[i].n, PANEL_N) > 0.9999;
    const sheet = [], faceUv = new Set(), lists = new Map();
    // Where a cabin point is on the panel: [BL, WL, inches proud of the face].
    const P0 = onPanel(0, 0), cosL = Math.cos(PANEL.lean);
    const panelCoord = (i) => { const r = sub([v[i * 12], v[i * 12 + 1], v[i * 12 + 2]], P0); return [v[i * 12 + 1] / IN, dot(r, PANEL_U) * cosL / IN, dot(r, PANEL_N) / IN]; };
    const into = (name, tri) => { let l = lists.get(name); if (!l) lists.set(name, l = []); l.push(tri); };
    for (let t = 0; t < idx.length; t += 3) {
      const a = idx[t], b = idx[t + 1], c = idx[t + 2], m = v[a * 12 + 8], pid = v[a * 12 + 10];
      if (m === CAB.panel && onSheet(a) && onSheet(b) && onSheet(c)) { sheet.push([a, b, c]); continue; }
      // Replaced below: the windscreen's tubular posts and retainer (thin sheet-metal ones), the radios' blank displays
      // (faces from the atlas) and the map compartment's raised door (drawn on the sheet).
      if (m === CAB.post || m === CAB.screen) continue;
      // HERO: the round tube along the side windows' heads (25 mm across, a hand's width from the pilot's temple) is
      // replaced below by a flat trim strip.
      if (m === CAB.black && [a, b, c].every((i) => v[i * 12] < fs(33.5) && v[i * 12] > fs(93.5) && Math.abs(v[i * 12 + 1]) > 19.1 * IN && v[i * 12 + 2] > wl(29.3) && v[i * 12 + 2] < wl(24.3))) continue;
      if (m === CAB.bezel) { const q = panelCoord(a); if (q[0] > 8 && q[0] < 18.4 && q[1] > 4.4 && q[1] < 10 && Math.abs(q[2]) < 0.3) continue; }
      if (m === CAB.face) {
        // The face's unit-disc coordinates (x right, y up) to its cell of the atlas (v down).
        const cell = atlas.cells[v[a * 12 + 9]];
        for (const i of [a, b, c]) if (!faceUv.has(i)) { faceUv.add(i); const q = V[i].uv; V[i] = { ...V[i], uv: [cell.cx + q[0] * cell.ru, cell.cy - q[1] * cell.rv] }; }
        into("instrumentFaces", [a, b, c, M.instrumentFace]);
      } else if (m === CAB.glass) into("glassInstruments", [a, b, c, M.instrumentGlass]);
      else if (m === CAB.window) into("glassCabin", [a, b, c, M.glass]);
      else {
        const name = pid === CABPART.fixed ? "cabin" : partName[pid];
        into(name, [a, b, c, CAB_MAT[m] ?? M.blackPlastic]);
        if (pid !== CABPART.fixed) extras[name] = { cabinPart: name };
      }
    }
    for (const [name, list] of lists) part(name, "interior").add(V, list, name === "instrumentFaces");
    // The sheet's uv is (BL, WL) in inches; the page's shader discards it inside HOLES. Here the holes are cut.
    const hole = (q) => { for (const [b, w, r] of HOLES) if (Math.hypot(q.uv[0] - b, q.uv[1] - w) < r) return 1; return 0; };
    const cut = splitByClass(V, sheet, hole, 1).filter((t) => t[3] === 0);
    const used = new Map(), SV = [];
    // The sheet is textured: its (BL, WL) to the atlas's drawing of the panel (labels, placards, the map door).
    const T = cut.map((t) => [0, 1, 2].map((k) => { let j = used.get(t[k]); if (j === undefined) { j = SV.push({ p: V[t[k]].p, n: V[t[k]].n, ao: V[t[k]].ao, uv: atlas.sheetUv(V[t[k]].uv[0], V[t[k]].uv[1]) }) - 1; used.set(t[k], j); } return j; }).concat(M.panelSheet));
    part("cabin", "interior").add(SV, T, true);
    // The radios' faces, on the front of c172-cabin.js's trays.
    RADIO_STACK.forEach(([w, h], k) => {
      const reg = atlas.radios[k], Q = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([sx, sy]) => ({ p: onPanel(3.6 + sx * RADIO_FACE.halfWidth, w + sy * h * RADIO_FACE.halfHeight, 0.232), n: PANEL_N, ao: 1, uv: [sx < 0 ? reg.u0 : reg.u1, sy > 0 ? reg.v0 : reg.v1] }));
      part("cabin", "interior").add(Q, [[0, 1, 2, M.avionicsFace], [0, 2, 3, M.avionicsFace]], true);
    });
    // The windscreen's posts and the retainer along its top edge: flat sheet-metal sections (a real 172's post is a
    // formed channel about an inch across from the seat), where c172-cabin.js has tubes.
    const boxStrip = (path, widthDir, half, thick) => {
      const m = path.length - 1, rings = path.map((c, k) => {
        const t = unit(sub(path[Math.min(m, k + 1)], path[Math.max(0, k - 1)])), w = typeof widthDir === "function" ? widthDir(t) : widthDir;
        const a = unit(sub(w, mul(t, dot(w, t)))), b = cross(t, a);
        return [[1, 1], [-1, 1], [-1, -1], [1, -1]].map(([sa, sb]) => add(c, add(mul(a, sa * half), mul(b, sb * thick / 2))));
      });
      return [...gridTris(rings, true), ...fanTris(rings[0], path[0], sub(path[0], path[1])), ...fanTris(rings[m], path[m], sub(path[m], path[m - 1]))];
    };
    for (const s of [-1, 1]) {
      const foot = [SCREEN.postFootFS + 0.6, s * (SCREEN.postBL - 0.25), SCREEN.footWL - 2.2], head = [SCREEN.postHeadFS + 0.6, s * (SCREEN.headBL - 0.25), SCREEN.headWL + 0.6];
      part("cabin", "interior").soup(boxStrip(Array.from({ length: 7 }, (_, k) => stationAt(...mix(foot, head, k / 6))), [1, 0, 0], 0.62 * IN, 0.32 * IN), M.postPaint, 30, 0.45);
    }
    for (const s of [-1, 1]) part("cabin", "interior").soup(boxStrip(Array.from({ length: 13 }, (_, k) => { const t = k / 12; return stationAt(34 + 58 * t, s * 19.6, 28.5 - Math.max(0, t - 0.55) * 3); }), [0, 0, 1], 0.32 * IN, 0.18 * IN), M.postPaint, 30, 0.45);
    part("cabin", "interior").soup(boxStrip(Array.from({ length: 25 }, (_, k) => { const q = screenPoint(k / 12 - 1, 1.0); return stationAt(q[0] + 0.12, q[1], q[2] + 0.08); }), (t) => cross(t, [0, 0, 1]), 0.42 * IN, 0.14 * IN), M.postPaint, 30, 0.45);
  }

  // HERO: the glareshield's stitched edge: a row of 6 mm stitches 9 mm apart along the top, 15 mm ahead of the lip
  // (pale thread on the black vinyl). ILLUSTRATIVE.
  {
    const tris = [];
    for (let b = -GLARE.halfWidth + 1.2; b < GLARE.halfWidth - 1.2; b += 0.36) {
      const q = stationAt(GLARE.lipFS - GLARE.roll - 0.6, b, glareWL(GLARE.lipFS - GLARE.roll - 0.6, b) + 0.035);
      tris.push(...slab(q, [0.0009, 0.003, 0.0009]));
    }
    part("cabin", "interior").soup(tris, M.stitch, 30);
    // HERO: the side walls' furniture, so they are not bare sheets from the seats: the door's forward edge (a dark
    // gasket strip down the wall at the hinge post), a carpeted kick strip along the floor, a map pocket on each door
    // and a trim strip under the sill. The wall leans (c172-cabin.js wallBL); pieces are set on it by eye. ILLUSTRATIVE.
    const wallBL = (w) => 17 + (19.75 + 0.45 - 17) * Math.min(1, Math.max(0, (w + 11) / 24)) ** 0.6;
    for (const side of [-1, 1]) {
      const strip = (f0, f1, w0, w1, proud, mat) => {
        const N = 6, rows = Array.from({ length: N + 1 }, (_, k) => { const w = w0 + (w1 - w0) * k / N, b = wallBL(w); return [f0, f1].map((f) => [stationAt(f, side * (b - 0.05), w), stationAt(f, side * (b - proud), w)]); });
        const inner = rows.map((r) => [r[0][1], r[1][1]]), fwd = rows.map((r) => [r[0][0], r[0][1]]), aft = rows.map((r) => [r[1][1], r[1][0]]);
        const top = [[rows[N][0][0], rows[N][1][0]], [rows[N][0][1], rows[N][1][1]]], bot = [[rows[0][0][0], rows[0][1][0]], [rows[0][0][1], rows[0][1][1]]];
        part("cabin", "interior").soup([...gridTris(inner, false, [0, -side, 0]), ...gridTris(fwd, false, [1, 0, 0]), ...gridTris(aft, false, [-1, 0, 0]), ...gridTris(top, false, [0, 0, -1]), ...gridTris(bot, false, [0, 0, 1])], mat, 30, 0.8);
      };
      strip(28.2, 29.3, -10.5, 12.4, 0.45, M.rubber);
      strip(64.2, 65.3, -10.5, 12.4, 0.45, M.rubber);
      strip(6, 100, -10.9, -7.6, 0.3, M.carpet);
      strip(36, 57, -6.5, 0.5, 1.1, M.seatFabric);
      strip(30.5, 63, 10.6, 11.5, 0.35, M.cabinMetal);
    }
  }

  // ---- Finish: to frame B, typed arrays, bounds.
  const order = ["fuselage", "wingL", "wingR", "flapL", "flapR", "aileronL", "aileronR", "tail", "elevator", "rudder", "struts", "gear", "wheelL", "wheelR", "noseWheel", "spinner", "prop",
    "cabin", "instrumentFaces", ...Object.keys(CABPART).filter((k) => k !== "count" && k !== "fixed" && parts.has(k)), "glass", "glassCabin", "glassInstruments"];
  const out = [], min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  let triangles = 0, vertices = 0;
  for (const name of order) {
    const p = parts.get(name); if (!p || !p.vertexCount) continue;
    const done = p.finish({ ...(extras[name] ?? {}), ...(name.startsWith("glass") ? { transparent: true } : {}) });
    for (let i = 0; i < done.positions.length; i++) { const k = i % 3; if (done.positions[i] < min[k]) min[k] = done.positions[i]; if (done.positions[i] > max[k]) max[k] = done.positions[i]; }
    triangles += done.indices.length / 3; vertices += done.material.length;
    out.push(done);
  }
  const chordAt = (f) => 0.10 + 0.08 * Math.sin(Math.PI * Math.min(1, f * 1.05));
  return {
    frame: "B: x forward, y up, z right; metres from the centre of gravity",
    parts: out, materials: MATERIALS,
    // The propeller's disc for a blurred-disc pass: hide the "prop" part above a few hundred rpm and draw this instead.
    propDisc: { centre: toB(hub), axis: [1, 0, 0], radius: PROP_R, hubRadius: CUT.spinnerR, bladeCount: 2, bladeChordFraction: chordAt(0.75) / PROP_R,
      chord: { root: chordAt(0.19), at75: chordAt(0.75), tip: chordAt(1) }, pitch: 57 * IN, rotation: "clockwise seen from the cockpit: positive about +x" },
    // The left seat's design eye (aircraft/c172-geometry.js EYE: FS 46, BL -9.5, WL 26), which the cabin is built around;
    // and the core's own eye point, on the centreline (what the snapshot's eye_north/east/down is).
    eye: toB(EYE), coreEye: toB(CORE_EYE),
    bounds: { min, max },
    lights: lights(),
    // The instruments' faces: where each is, and its cell in the atlas (uv 0..1, v down).
    instruments: INSTRUMENTS.map(([name, b, w, r]) => ({ name, id: INST[name], centre: toB(onPanel(b, w, -0.40)), radius: r * IN * 1.02, cell: atlas.cells[INST[name]] }))
      .concat([{ name: "compass", id: INST.compass, cell: atlas.cells[INST.compass] }]),
    atlas,
    triangles, vertices, cabinFit,
  };

  function tube(a, b, r0, r1, n) {
    const d = unit(sub(b, a)), p = unit(Math.abs(d[2]) < 0.9 ? [d[1], -d[0], 0] : [0, d[2], -d[1]]), q = cross(d, p);
    const ring = (c) => Array.from({ length: n }, (_, k) => { const t = 2 * Math.PI * k / n; return add(c, add(mul(p, Math.cos(t) * r0), mul(q, Math.sin(t) * r1))); });
    return gridTris([ring(a), ring(b)], true);
  }
  /** A tyre (a rounded tread between two shoulders) and its hubs: turns about the axle through c along y. */
  function wheelInto(target, c, r, w) {
    const prof = [[-0.5, 0.56], [-0.49, 0.66], [-0.47, 0.76], [-0.43, 0.85], [-0.36, 0.925], [-0.22, 0.985], [0, 1], [0.22, 0.985], [0.36, 0.925], [0.43, 0.85], [0.47, 0.76], [0.49, 0.66], [0.5, 0.56]], N = 48;
    const rows = prof.map(([y, f]) => Array.from({ length: N }, (_, k) => { const t = 2 * Math.PI * k / N; return [c[0] + r * f * Math.cos(t), c[1] + y * w, c[2] + r * f * Math.sin(t)]; }));
    target.soup(gridTris(rows, true), M.tyre, 50);
    for (const s of [-1, 1]) {
      const rim = rows[s < 0 ? 0 : rows.length - 1], dish = rim.map((p) => [c[0] + (p[0] - c[0]) * 0.35, c[1] + s * w * 0.36, c[2] + (p[2] - c[2]) * 0.35]);
      target.soup([...gridTris([rim, dish], true, [0, s, 0]), ...fanTris(dish, [c[0], c[1] + s * w * 0.40, c[2]], [0, s, 0])], M.aluminiumBare, 30);
    }
  }
  /** A tube from a to b whose elliptic section goes from radii ra [across, through] to rb, in `rows` steps (open ends). */
  function taperTube(a, b, ra, rb, n, rows = 1) {
    const d = unit(sub(b, a)), p = unit(Math.abs(d[2]) < 0.9 ? [d[1], -d[0], 0] : [0, d[2], -d[1]]), q = cross(d, p);
    const ring = (f) => Array.from({ length: n }, (_, k) => { const t = 2 * Math.PI * k / n; return add(mix(a, b, f), add(mul(p, Math.cos(t) * (ra[0] + (rb[0] - ra[0]) * f)), mul(q, Math.sin(t) * (ra[1] + (rb[1] - ra[1]) * f)))); });
    return gridTris(Array.from({ length: rows + 1 }, (_, k) => ring(k / rows)), true);
  }
  /** A spindle: an ellipsoid of half length L along d, radii r0 across and r1 through. */
  function spindle(c, d, L, r0, r1, n = 16) {
    const p = unit(Math.abs(d[2]) < 0.9 ? [d[1], -d[0], 0] : [0, d[2], -d[1]]), q = cross(d, p);
    return gridTris(Array.from({ length: 11 }, (_, i) => { const s = -Math.cos(Math.PI * i / 10), k = Math.sqrt(Math.max(1e-6, 1 - s * s)); return Array.from({ length: n }, (_, j) => { const t = 2 * Math.PI * j / n; return add(add(c, mul(d, s * L)), add(mul(p, Math.cos(t) * r0 * k), mul(q, Math.sin(t) * r1 * k))); }); }), true);
  }
  /** An axis-aligned box about c with half extents h. */
  function slab(c, h) {
    const P = (i, j, k) => [c[0] + i * h[0], c[1] + j * h[1], c[2] + k * h[2]], out = [];
    for (let ax = 0; ax < 3; ax++) for (const s of [-1, 1]) {
      const q = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([u, v]) => { const e = [0, 0, 0]; e[ax] = s; e[(ax + 1) % 3] = u; e[(ax + 2) % 3] = v; return P(...e); }), n = [0, 0, 0]; n[ax] = s;
      out.push(...faceOut([[q[0], q[1], q[2]], [q[0], q[2], q[3]]], n, c));
    }
    return out;
  }
  /** A capped disc (a short cylinder) about c, axis d, radius r, thickness h. */
  function disc(c, d, r, h, n = 20) {
    const p = unit(Math.abs(d[2]) < 0.9 ? [d[1], -d[0], 0] : [0, d[2], -d[1]]), q = cross(d, p);
    const ring = (o) => Array.from({ length: n }, (_, k) => { const t = 2 * Math.PI * k / n; return add(add(c, mul(d, o)), add(mul(p, Math.cos(t) * r), mul(q, Math.sin(t) * r))); });
    const A = ring(-h / 2), B = ring(h / 2);
    return [...gridTris([A, B], true), ...fanTris(B, add(c, mul(d, h / 2)), d), ...fanTris(A, add(c, mul(d, -h / 2)), mul(d, -1))];
  }
  /**
   * A wheel fairing (HERO: a full "speed fairing", where the page has a half shell): a closed teardrop 4.6 wheel radii
   * long with its greatest section a little ahead of the axle, the tyre standing 0.3 of its radius out of the opening
   * underneath (drawn dark round the tyre). Blue below a rising line with the orange pinstripe over it, as the fuselage.
   * ILLUSTRATIVE shape, from the type's look; sized on the model's wheel radii.
   */
  function fairingInto(target, c, r, w) {
    const ahead = 1.75 * r, behind = 2.85 * r, NX = 28, NS = 24, e = 2.5, rowsF = [];
    const thick = (t) => (0.2969 * Math.sqrt(t) - 0.126 * t - 0.3516 * t * t + 0.2843 * t ** 3 - 0.1036 * t ** 4) / 0.10003;
    for (let i = 0; i <= NX; i++) {
      const t = (1 - Math.cos(Math.PI * i / NX)) / 2, s = Math.max(1e-4, thick(t)), x = c[0] + ahead - t * (ahead + behind);
      const hw = (w / 2 + 0.04) * s, hz = (0.86 * r + 0.028) * s, zc = c[2] - 0.20 * r - 0.03 - 0.10 * r * Math.max(0, t - 0.4);
      rowsF.push(Array.from({ length: NS }, (_, k) => { const a = 2 * Math.PI * k / NS, cs = Math.cos(a), sn = Math.sin(a), rho = (Math.abs(cs) ** e + Math.abs(sn) ** e) ** (-1 / e); return [x, c[1] + hw * rho * cs, zc + hz * rho * sn]; }));
    }
    const { V, T } = creased(gridTris(rowsF, true), 60);
    const cls = (v) => {
      const dx = v.p[0] - c[0], dy = v.p[1] - c[1], dz = v.p[2] - c[2];
      if (v.n[2] > 0.55 && Math.abs(dx) < r * 0.93 && Math.abs(dy) < w / 2 + 0.018) return 1;
      const d = dz + 0.34 * r + 0.16 * dx;
      return d > 0 ? 2 : d > -0.030 && d < -0.014 ? 3 : 0;
    };
    target.add(V, splitByClass(V, T, cls, 2).map((t) => [t[0], t[1], t[2], [M.paintWhite, M.matteBlack, M.paintStripe, M.paintPinstripe][t[3]]]));
  }
}

/**
 * The cabin's moving parts for a set of control positions: { partName: Float32Array(16) } (column-major, frame B), one
 * per part that has `cabinPart` (yokeL, yokeR, throttle, mixture, carbHeat, flapLever, flapPointer, trimWheel,
 * trimPointer, fuelSelector, pedalLL, pedalLR, pedalRL, pedalRR). `c`: { pitch, roll, yaw (-1..1), throttle, mixture
 * (0..1), carbHeat, flaps (0..1 of the lever), trim (-1..1), fuel (selector index) }; `flapsDeg` the surfaces' own
 * position for the indicator. aircraft/c172-cabin.js partTransforms, turned into B.
 */
export function cabinPose(c = {}, flapsDeg = null) {
  const m = partTransforms(c, flapsDeg === null ? null : { flaps: flapsDeg }), out = {};
  for (const [name, k] of Object.entries(CABPART)) {
    if (name === "count" || name === "fixed") continue;
    // M' = C M C^-1 with C: (x, y, z) -> (x, -z, y). Column-major in and out.
    const a = (r, col) => m[k * 16 + col * 4 + r], o = new Float32Array(16);
    const map = [[0, 1], [2, -1], [1, 1]];   // row of B from row of the page's axes, with sign
    for (let r = 0; r < 3; r++) {
      for (let col = 0; col < 3; col++) o[col * 4 + r] = map[r][1] * map[col][1] * a(map[r][0], map[col][0]);
      o[12 + r] = map[r][1] * a(map[r][0], 3);
    }
    o[15] = 1;
    out[name] = o;
  }
  return out;
}

// ---- The instruments' faces as a 2D canvas ------------------------------------------------------------------------------

/** The atlas: a 4 x 4 grid of square cells, cell k for instrument id k (aircraft/c172-faces-glsl.js INST). A face's
 *  unit radius is 0.94 of the half cell. uv 0..1, v DOWN (the canvas's rows, a WebGPU texture's). */
/** The radio stack's trays as aircraft/c172-cabin.js builds them: [WL of the centre, height], inches, at BL 3.6; and the
 *  face drawn on each (half extents: inches across, and a fraction of the tray's height). Top to bottom: audio panel,
 *  two nav/coms, ADF receiver, transponder. */
const RADIO_STACK = [[13.0, 1.3], [11.05, 2.3], [8.5, 2.0], [6.25, 2.0], [4.25, 1.6]];
const RADIO_FACE = { halfWidth: 3.0, halfHeight: 0.46 };
/** The registration painted on the tailcone's sides: plainly fictional. Frame B: the forward end of the text at x0, the
 *  aft end at x1; its centre line from yc0 to yc1 (it follows the tailcone); `height` of the letters, metres. */
export const REGISTRATION = { text: "N172GS", x0: -1.80, x1: -3.02, yc0: 0.115, yc1: 0.045, height: 0.20 };

/**
 * The atlas: 16 x 8 cells' worth of canvas (4096 x 2048 at the default 256 px cell). uv 0..1, v DOWN.
 *   dials: a 4 x 4 grid of square cells in the top left corner, cell k for instrument id k (c172-faces-glsl.js INST);
 *     a face's unit radius is 0.94 of the half cell (cells[id]: cx, cy, and the radius ru along u, rv along v). The only
 *     part that changes: `dial` is its size in pixels, for a partial upload.
 *   sheet: the instrument panel's sheet, 77 px per inch at the default cell: sheetUv(BL, WL) (inches) -> uv.
 *   radios[k]: the face of RADIO_STACK[k].   registration: REGISTRATION.text, white on black (a mask).
 */
function atlasLayout(cell) {
  const G = 4, MARGIN = 0.94, cells = {}, k = cell / 256, W = 16 * cell, H = 8 * cell;
  for (const [name, id] of Object.entries(INST)) {
    const col = id % G, row = Math.floor(id / G);
    cells[id] = { name, id, cx: (col + 0.5) * cell / W, cy: (row + 0.5) * cell / H, r: 0.5 * MARGIN * cell / W, ru: 0.5 * MARGIN * cell / W, rv: 0.5 * MARGIN * cell / H, u0: col * cell / W, v0: row * cell / H, u1: (col + 1) * cell / W, v1: (row + 1) * cell / H };
  }
  const ppi = 77 * k, sx = 1028 * k, sy = 4 * k;
  const sheet = { x: sx, y: sy, ppi, w: 2 * PANEL.halfWidth * ppi, h: (PANEL.topWL - PANEL.bottomWL) * ppi };
  const rect = (x, y, w, h) => ({ x, y, w, h, u0: x / W, v0: y / H, u1: (x + w) / W, v1: (y + h) / H });
  const radios = RADIO_STACK.map(([, h], i) => ({ ...rect((1032 + i * 600) * k, 1590 * k, 2 * RADIO_FACE.halfWidth * 96 * k, 2 * RADIO_FACE.halfHeight * h * 96 * k), ppi: 96 * k, heightIn: h }));
  return { grid: G, cell, width: W, height: H, dial: { width: G * cell, height: G * cell }, margin: MARGIN, cells, sheet,
    sheetUv: (b, w) => [(sx + (b + PANEL.halfWidth) * ppi) / W, (sy + (PANEL.topWL - w) * ppi) / H], radios, registration: rect(8 * k, 1056 * k, 1008 * k, 240 * k), colorSpace: "srgb" };
}
/** What a shader needs to place the atlas's decals: the registration's place on the airframe (B) and its uv rectangle. */
export function decals() { const a = atlasLayout(256).registration; return { registration: { ...REGISTRATION, uv: [a.u0, a.v0, a.u1, a.v1] } }; }
const srgb = (v) => Math.round(255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055));
const css = (c, a = 1) => `rgba(${srgb(c[0])},${srgb(c[1])},${srgb(c[2])},${a})`;
const COL = { ink: [0.82, 0.81, 0.77], dial: [0.012, 0.012, 0.013], green: [0.04, 0.36, 0.07], yellow: [0.78, 0.58, 0.03], red: [0.62, 0.02, 0.015], orange: [0.85, 0.33, 0.02],
  sky: [0.07, 0.25, 0.62], earth: [0.20, 0.10, 0.035], dark: [0.02, 0.02, 0.02] };

/**
 * Draw every instrument's face for `readings` into the 2D context `c` (a canvas of layout.width square).
 * `ink`: a canvas holding aircraft/c172-faces.js drawFaces' printed marks at cell size `layout.cell` (white on black).
 * A port to canvas of the page's per-fragment faces (aircraft/c172-faces-glsl.js): the same scales, pointer shapes and
 * colours; simplified where noted (no Kollsman drum: the setting is written in its window; no glideslope needle).
 * Exported so it can be exercised without a browser.
 */
export function drawPanelAtlas(c, ink, layout, readings = {}, sys = null, date = null) {
  const S = layout.cell, R = S / 2 * layout.margin, rd = readings ?? {}, TAU = 2 * Math.PI;
  const powered = sys ? sys.volts >= 18 : true;
  c.save();
  c.fillStyle = css(COL.dial); c.fillRect(0, 0, layout.dial?.width ?? layout.width, layout.dial?.height ?? layout.height);
  const cell = (id, draw, round = true) => {
    c.save();
    c.translate((id % layout.grid + 0.5) * S, (Math.floor(id / layout.grid) + 0.5) * S);
    c.beginPath(); if (round) c.arc(0, 0, S / 2 * 0.995, 0, TAU); else c.rect(-S / 2, -S / 2, S, S); c.clip();
    c.fillStyle = css(COL.dial); c.fillRect(-S / 2, -S / 2, S, S);
    draw();
    c.restore();
  };
  /** The printed marks of the page's cell `name`, turned by `turn` radians (clockwise) and scaled. */
  const printed = (name, turn = 0, scale = 1) => {
    if (!ink) return;
    const i = CELLS[name];
    c.save(); c.rotate(turn); c.scale(scale, scale); c.globalCompositeOperation = "lighter"; c.globalAlpha = 0.9;
    c.drawImage(ink, (i % INK_GRID) * S, Math.floor(i / INK_GRID) * S, S, S, -S / 2, -S / 2, S, S);
    c.restore();
  };
  /** A tapered pointer along clock angle a (radians), in face units; then its shadow first. */
  const pointer = (a, tail, len, w0, w1, colour, ox = 0, oy = 0) => {
    const shape = (dx, dy, style) => {
      c.save(); c.translate((ox + dx) * R, -(oy + dy) * R); c.rotate(a);
      const wt = w0 + (w1 - w0) * 0.9;
      c.beginPath(); c.moveTo(-w0 * R, tail * R); c.lineTo(-wt * R, -len * 0.9 * R); c.lineTo(0, -len * R); c.lineTo(wt * R, -len * 0.9 * R); c.lineTo(w0 * R, tail * R); c.closePath();
      c.fillStyle = style; c.fill(); c.restore();
    };
    shape(0.022, -0.030, "rgba(0,0,0,0.45)"); shape(0, 0, colour);
  };
  const hub = (r) => { c.beginPath(); c.arc(0, 0, r * R, 0, TAU); c.fillStyle = css(COL.dark); c.fill(); };
  /** A band of the ring r0..r1 between clock angles a0..a1 (radians), about (ox, oy). */
  const band = (r0, r1, a0, a1, colour, ox = 0, oy = 0) => { c.beginPath(); c.arc(ox * R, -oy * R, (r0 + r1) / 2 * R, a0 - Math.PI / 2, a1 - Math.PI / 2); c.lineWidth = (r1 - r0) * R; c.strokeStyle = css(colour); c.stroke(); };
  const INK = css(COL.ink), ORANGE = css(COL.orange);
  const seg = (x0, y0, x1, y1, w, style) => { c.beginPath(); c.moveTo(x0 * R, -y0 * R); c.lineTo(x1 * R, -y1 * R); c.lineWidth = w * R; c.strokeStyle = style; c.stroke(); };
  const text = (s, x, y, size, style = INK) => { c.font = `700 ${size * R}px Helvetica Neue, Helvetica, Arial, sans-serif`; c.textAlign = "center"; c.textBaseline = "middle"; c.fillStyle = style; c.fillText(s, x * R, -y * R); };

  cell(INST.asi, () => {
    printed("asi");
    band(0.885, 0.925, asiAngle(C172P.vs0) * D, asiAngle(C172P.vfe) * D, COL.ink);
    band(0.925, 0.985, asiAngle(C172P.vs1) * D, asiAngle(C172P.vno) * D, COL.green);
    band(0.925, 0.985, asiAngle(C172P.vno) * D, asiAngle(C172P.vne) * D, COL.yellow);
    band(0.80, 0.985, asiAngle(C172P.vne) * D - 0.016, asiAngle(C172P.vne) * D + 0.016, COL.red);
    pointer(asiAngle(rd.airspeed ?? 0) * D, 0.20, 0.80, 0.040, 0.014, INK); hub(0.085);
  });
  cell(INST.attitude, () => {
    const b = (rd.bank ?? 0) * D, pitch = rd.pitch ?? 0;
    c.save(); c.rotate(-b);
    // The ring: sky over earth, no pitch. Then the sphere inside it, the horizon dropped as the nose rises.
    c.fillStyle = css(COL.sky); c.fillRect(-S, -S, 2 * S, S); c.fillStyle = css(COL.earth); c.fillRect(-S, 0, 2 * S, S);
    seg(-1, 0, 1, 0, 0.016, INK);
    for (const s of [-1, 1]) for (const [deg, r0] of [[10, 0.86], [20, 0.86], [30, 0.80], [60, 0.80], [90, 0.80]]) {
      const a = s * deg * D; seg(Math.sin(a) * r0, Math.cos(a) * r0, Math.sin(a) * 0.98, Math.cos(a) * 0.98, deg % 30 ? 0.03 : 0.05, INK);
    }
    c.beginPath(); c.moveTo(0, -0.80 * R); c.lineTo(-0.07 * R, -0.98 * R); c.lineTo(0.07 * R, -0.98 * R); c.closePath(); c.fillStyle = INK; c.fill();
    c.save(); c.beginPath(); c.arc(0, 0, 0.76 * R, 0, TAU); c.clip();
    const h = pitch * AI_PITCH * R;
    c.fillStyle = css(COL.sky); c.fillRect(-S, -2 * S + h, 2 * S, 2 * S); c.fillStyle = css(COL.earth); c.fillRect(-S, h, 2 * S, 2 * S);
    c.beginPath(); c.moveTo(-S, h); c.lineTo(S, h); c.lineWidth = 0.016 * R; c.strokeStyle = INK; c.stroke();
    for (let n = -4; n <= 4; n++) if (n) { const y = h - n * 5 * AI_PITCH * R, half = n % 2 ? 0.10 : 0.20; c.beginPath(); c.moveTo(-half * R, y); c.lineTo(half * R, y); c.lineWidth = 0.014 * R; c.stroke(); }
    c.restore(); c.restore();
    // Fixed to the case: the bank pointer and the miniature aircraft.
    c.fillStyle = ORANGE; c.beginPath(); c.moveTo(0, -0.76 * R); c.lineTo(-0.06 * R, -0.64 * R); c.lineTo(0.06 * R, -0.64 * R); c.closePath(); c.fill();
    for (const s of [-1, 1]) { seg(s * 0.18, 0, s * 0.48, 0, 0.04, ORANGE); seg(s * 0.18, 0.015, s * 0.18, -0.085, 0.036, ORANGE); }
    c.beginPath(); c.arc(0, 0, 0.035 * R, 0, TAU); c.fill();
  });
  cell(INST.alt, () => {
    printed("alt");
    c.fillStyle = "#000"; c.fillRect(0.42 * R, -0.085 * R, 0.40 * R, 0.17 * R);
    text((rd.setting ?? 29.92).toFixed(2), 0.62, 0, 0.12);
    const [a100, a1k, a10k] = altimeterAngles(rd.altitude ?? 0);
    c.save(); c.rotate(a10k); seg(0, 0, 0, 0.90, 0.016, INK); c.beginPath(); c.moveTo(0, -0.84 * R); c.lineTo(-0.065 * R, -0.97 * R); c.lineTo(0.065 * R, -0.97 * R); c.closePath(); c.fillStyle = INK; c.fill(); c.restore();
    pointer(a1k, 0.0, 0.50, 0.075, 0.050, INK); pointer(a100, 0.16, 0.86, 0.030, 0.012, INK); hub(0.07);
  });
  cell(INST.tc, () => {
    printed("tc");
    c.save(); c.rotate(tcTilt(rd.turnRate ?? 0) * D);
    c.fillStyle = INK; c.beginPath(); c.moveTo(-0.74 * R, -0.018 * R); c.lineTo(0, -0.045 * R); c.lineTo(0.74 * R, -0.018 * R); c.lineTo(0.74 * R, 0.018 * R); c.lineTo(0, 0.045 * R); c.lineTo(-0.74 * R, 0.018 * R); c.closePath(); c.fill();
    c.beginPath(); c.arc(0, 0, 0.105 * R, 0, TAU); c.fill(); seg(0, 0, 0, 0.26, 0.032, INK); seg(-0.20, 0.20, 0.20, 0.20, 0.028, INK);
    c.restore();
    // The inclinometer: a curved tube under the aircraft, its cage lines, and the ball.
    const cy = -0.92 * R, RT = 1.30 * R, ba = ballTravel(rd.ball ?? 0) * 0.27;
    c.beginPath(); c.arc(0, cy, RT, Math.PI / 2 - 0.36, Math.PI / 2 + 0.36); c.lineWidth = 0.17 * R; c.strokeStyle = css([0.5, 0.5, 0.46]); c.stroke();
    for (const s of [-1, 1]) { const a = Math.PI / 2 + s * 0.105 / 1.30; c.beginPath(); c.arc(0, cy, RT, a - 0.008, a + 0.008); c.strokeStyle = css(COL.dark); c.stroke(); }
    c.beginPath(); c.arc(RT * Math.sin(ba), cy + RT * Math.cos(ba), 0.080 * R, 0, TAU); c.fillStyle = css(COL.dark); c.fill();
  });
  cell(INST.dg, () => {
    c.save(); c.beginPath(); c.arc(0, 0, 0.90 * R, 0, TAU); c.clip(); printed("card", -(rd.heading ?? 0) * D, 0.90); c.restore();
    for (let k = 0; k < 8; k++) { const a = k * Math.PI / 4; seg(Math.sin(a) * 0.92, Math.cos(a) * 0.92, Math.sin(a) * 0.99, Math.cos(a) * 0.99, 0.024, INK); }
    c.fillStyle = INK; c.beginPath(); c.moveTo(0, -0.90 * R); c.lineTo(-0.054 * R, -0.99 * R); c.lineTo(0.054 * R, -0.99 * R); c.closePath(); c.fill();
    seg(0, -0.40, 0, 0.44, 0.028, ORANGE);
    for (const s of [-1, 1]) { seg(0, 0.12, s * 0.36, -0.02, 0.028, ORANGE); seg(0, -0.33, s * 0.13, -0.38, 0.028, ORANGE); }
  });
  cell(INST.vsi, () => { printed("vsi"); pointer(vsiAngle(rd.vsi ?? 0) * D, 0.18, 0.82, 0.040, 0.014, INK); hub(0.085); });
  cell(INST.tach, () => {
    printed("tach");
    band(0.925, 0.985, tachAngle(ENGINE.green[0]) * D, tachAngle(ENGINE.green[1]) * D, COL.green);
    band(0.80, 0.985, tachAngle(ENGINE.redline) * D - 0.016, tachAngle(ENGINE.redline) * D + 0.016, COL.red);
    pointer(tachAngle(rd.rpm ?? 0) * D, 0.18, 0.80, 0.040, 0.014, INK); hub(0.085);
  });
  const dual = (sx, frac) => {
    const a = (frac * 2 - 1) * DUAL.swing, px = sx * DUAL.pivotX, py = DUAL.pivotY, dx = Math.sin(a), dy = Math.cos(a);
    c.save(); c.beginPath(); c.rect(-S, -S, 2 * S, S + 0.36 * R); c.clip();
    seg(px + dx * 0.30, py + dy * 0.30, px + dx * DUAL.length, py + dy * DUAL.length, 0.045, INK);
    c.restore();
  };
  const dualBand = (sx, f0, f1, colour) => band(1.215, 1.275, (f0 * 2 - 1) * DUAL.swing, (f1 * 2 - 1) * DUAL.swing, colour, sx * DUAL.pivotX, DUAL.pivotY);
  cell(INST.fuel, () => {
    printed("fuel");
    for (const s of [-1, 1]) dualBand(s, -0.03, 0.03, COL.red);
    dual(-1, powered && sys ? fuelFraction(sys.fuelGal[0]) : -0.04); dual(1, powered && sys ? fuelFraction(sys.fuelGal[1]) : -0.04);
  });
  cell(INST.oil, () => {
    printed("oil");
    dualBand(-1, oilTFraction(OIL_T.green[0]), oilTFraction(OIL_T.green[1]), COL.green); dualBand(-1, oilTFraction(OIL_T.red), oilTFraction(OIL_T.red) + 0.03, COL.red);
    dualBand(1, oilPFraction(OIL_P.green[0]), oilPFraction(OIL_P.green[1]), COL.green);
    for (const p of [OIL_P.redLo, OIL_P.redHi]) dualBand(1, oilPFraction(p) - 0.015, oilPFraction(p) + 0.015, COL.red);
    dual(-1, powered && sys ? oilTFraction(sys.oilF) : -0.04); dual(1, sys ? oilPFraction(sys.oilPsi) : -0.04);
  });
  cell(INST.amm, () => { printed("amm"); pointer(ammAngle(sys ? sys.amps : 0), 0.16, 0.80, 0.045, 0.016, INK); hub(0.10); });
  cell(INST.suction, () => {
    printed("suction");
    band(0.87, 0.95, (SUCTION.green[0] - 5) / 2 * 60 * D, (SUCTION.green[1] - 5) / 2 * 60 * D, COL.green);
    pointer(suctionAngle(suctionEstimate(rd.rpm ?? 0, sys ? sys.failed.includes("vacuum") : false)), 0.16, 0.80, 0.045, 0.016, INK); hub(0.10);
  });
  cell(INST.clock, () => {
    printed("clock");
    const t = date instanceof Date && Number.isFinite(date.getTime()) ? date : new Date(0);
    const sec = t.getUTCSeconds(), mn = t.getUTCMinutes() + sec / 60, hr = t.getUTCHours() % 12 + mn / 60;
    pointer(hr / 12 * TAU, 0.10, 0.46, 0.050, 0.030, INK); pointer(mn / 60 * TAU, 0.12, 0.76, 0.036, 0.018, INK); pointer(sec / 60 * TAU, 0.20, 0.82, 0.012, 0.008, ORANGE); hub(0.06);
  });
  cell(INST.cdi, () => {
    const nav = rd.nav ?? null;
    printed("card", -(nav?.obs ?? 0) * D, 1);
    c.fillStyle = css([0.02, 0.02, 0.02]); c.beginPath(); c.arc(0, 0, 0.60 * R, 0, TAU); c.fill();
    c.fillStyle = INK; c.beginPath(); c.moveTo(0, -0.56 * R); c.lineTo(-0.07 * R, -0.68 * R); c.lineTo(0.07 * R, -0.68 * R); c.closePath(); c.fill();
    c.save(); c.beginPath(); c.arc(0, 0, 0.58 * R, 0, TAU); c.clip();
    printed("cdi", 0, 0.58);
    c.scale(0.58, 0.58);
    // No station: the striped flag, and the needle centred.
    const valid = !!(nav && nav.valid);
    if (!valid) { for (let k = 0; k < 4; k++) { c.fillStyle = k % 2 ? INK : css(COL.red); c.fillRect((0.29 + k * 0.065) * R, 0.25 * R, 0.065 * R, 0.22 * R); } }
    else { const sg = nav.flag === 0 ? 1 : -1; c.fillStyle = INK; c.beginPath(); c.moveTo(0.42 * R, (0.36 - sg * 0.07) * R); c.lineTo(0.36 * R, (0.36 + sg * 0.07) * R); c.lineTo(0.48 * R, (0.36 + sg * 0.07) * R); c.closePath(); c.fill(); }
    seg(0, 1.25, (valid ? Math.max(-1.2, Math.min(1.2, nav.needle)) : 0) * CDI_FULL, -0.72, 0.036, INK);
    c.restore();
  });
  cell(INST.compass, () => {
    // The card through its window (1.15 by 0.62 in on the mesh, a square cell here: figures are drawn narrow to read true).
    const hdg = rd.compass ?? rd.heading ?? 0, names = { 0: "N", 90: "E", 180: "S", 270: "W" }, squash = 0.62 / 1.15;
    c.fillStyle = css([0.006, 0.006, 0.006]); c.fillRect(-S / 2, -S / 2, S, S);
    for (let d = 0; d < 360; d += 5) {
      const off = ((hdg - d + 540) % 360) - 180;
      if (Math.abs(off) > 52) continue;
      const x = Math.sin(off * D / 0.62) / 0.94; if (!(Math.abs(off * D / 0.62) < Math.PI / 2)) continue;
      const shade = Math.sqrt(Math.max(0, 1 - x * x * 0.75));
      seg(x, 0.95, x, d % 10 ? 0.62 : 0.45, 0.02, css(mul(COL.ink, shade)));
      if (d % 30 === 0) { c.save(); c.translate(x * R, 0.15 * R); c.scale(squash, 1); text(names[d] ?? String(d / 10), 0, 0, 0.62, css(mul(COL.ink, shade))); c.restore(); }
    }
    seg(0, -1.1, 0, 1.1, 0.024, INK);
  }, false);
  c.restore();
}

/**
 * The atlas's static art, drawn once: the panel's sheet (labels, placards, the map compartment's door, screws), the
 * radios' faces and the registration's mask. ILLUSTRATIVE: generic 1980s 172 placarding and avionics, no maker's; the
 * frequencies and counts are made up. Lit display segments are drawn in one saturated orange, which the renderer may
 * key its (modest) emission on. Positions agree with aircraft/c172-cabin.js's switches, breakers and controls.
 */
export function drawPanelStatic(c, layout) {
  const { sheet, radios, registration } = layout, q = sheet.ppi, HW = PANEL.halfWidth, TAU = 2 * Math.PI;
  const X = (b) => sheet.x + (b + HW) * q, Y = (w) => sheet.y + (PANEL.topWL - w) * q;
  const INKC = css(COL.ink), FONT = "Helvetica Neue, Helvetica, Arial, sans-serif", LIT = css([0.95, 0.20, 0.02]);
  const rr = (x, y, w, h, r) => { c.beginPath(); if (c.roundRect) c.roundRect(x, y, w, h, r); else c.rect(x, y, w, h); };
  const lines = (s, x, y, px, color, align = "center", weight = 600) => {
    c.font = `${weight} ${px}px ${FONT}`; c.textAlign = align; c.textBaseline = "middle"; c.fillStyle = color;
    String(s).split("\n").forEach((line, i, all) => c.fillText(line, x, y + (i - (all.length - 1) / 2) * px * 1.1));
  };
  c.save();
  // ---- The sheet.
  c.fillStyle = css([0.095, 0.096, 0.100]); c.fillRect(sheet.x - 4, sheet.y - 4, sheet.w + 8, sheet.h + 8);
  const label = (s, b, w, size = 0.15, color = INKC, align = "center") => lines(s, X(b), Y(w), size * q, color, align);
  const plate = (b0, w0, b1, w1, fill, r = 0.15) => {
    rr(X(b0), Y(w1), (b1 - b0) * q, (w1 - w0) * q, r * q); c.fillStyle = css(fill); c.fill();
    c.lineWidth = 0.03 * q; c.strokeStyle = css([0.02, 0.02, 0.02]); c.stroke();
    rr(X(b0) + 0.035 * q, Y(w1) + 0.035 * q, (b1 - b0) * q - 0.07 * q, (w1 - w0) * q - 0.07 * q, r * q); c.lineWidth = 0.012 * q; c.strokeStyle = css([0.17, 0.17, 0.175]); c.stroke();
  };
  const screw = (b, w, r = 0.085) => {
    c.beginPath(); c.arc(X(b), Y(w), r * q, 0, TAU); c.fillStyle = css([0.028, 0.028, 0.03]); c.fill();
    c.beginPath(); c.arc(X(b), Y(w), r * q * 0.8, -2.6, -0.6); c.lineWidth = 0.014 * q; c.strokeStyle = css([0.22, 0.22, 0.22]); c.stroke();
    c.beginPath(); c.moveTo(X(b) - r * q * 0.6, Y(w) + r * q * 0.3); c.lineTo(X(b) + r * q * 0.6, Y(w) - r * q * 0.3); c.lineWidth = 0.02 * q; c.strokeStyle = css([0.008, 0.008, 0.008]); c.stroke();
  };
  const placard = (b0, w0, b1, w1, text, size, fill = [0.012, 0.012, 0.013], ink = INKC) => {
    rr(X(b0), Y(w1), (b1 - b0) * q, (w1 - w0) * q, 0.04 * q); c.fillStyle = css(fill); c.fill();
    c.lineWidth = 0.012 * q; c.strokeStyle = css([0.30, 0.30, 0.29]); c.stroke();
    lines(text, X((b0 + b1) / 2), Y((w0 + w1) / 2), size * q, ink);
  };
  // The shock-mounted flight group's plate, and the perimeter's screws.
  plate(-15.05, 5.45, -0.35, 13.25, [0.088, 0.089, 0.093], 0.5);
  for (const b of [-19.2, -14.5, -9.5, -4.5, 0.2, 7.2, 12, 16.5, 19.2]) { screw(b, PANEL.bottomWL + 0.45); if (Math.abs(b) < 13) screw(b, 14.2); }
  for (const [b, w] of [[-14.7, 5.75], [-0.7, 5.75], [-14.7, 12.95], [-0.7, 12.95], [-7.7, 5.75]]) screw(b, w, 0.07);
  // Left: the annunciator, the switches and their names, the breakers, the ignition switch, the primer.
  { c.beginPath(); c.arc(X(-11.3), Y(13.72), 0.17 * q, 0, TAU); c.fillStyle = css([0.10, 0.012, 0.008]); c.fill(); c.lineWidth = 0.03 * q; c.strokeStyle = css([0.02, 0.02, 0.02]); c.stroke(); label("LOW VOLTAGE", -10.95, 13.72, 0.12, INKC, "left"); }
  ["MASTER", "FUEL\nPUMP", "BCN", "LAND", "NAV", "STROBE", "PITOT\nHEAT", "TAXI", "AVN\nPWR"].forEach((s, k) => label(s, -17.6 + k * 1.05, 1.52, 0.135));
  ["ALT", "BAT"].forEach((s, k) => label(s, -17.6 + (k - 0.5) * 0.3, -0.12, 0.085));
  label("ON", -18.45, 0.95, 0.10); label("OFF", -18.45, 0.25, 0.10);
  { c.lineWidth = 0.014 * q; c.strokeStyle = INKC; c.strokeRect(X(-18.15), Y(-1.38), 9.65 * q, 1.75 * q); }
  ["FLAP", "INST", "AVN", "NAV\nLTS", "COM 1", "COM 2", "XPDR", "ADF", "TURN\nCOORD", "ALT\nFLD"].forEach((s, k) => label(s, -17.6 + k * 0.95, -1.68, 0.095));
  ["10", "5", "15", "10", "10", "10", "5", "5", "5", "5"].forEach((s, k) => label(s, -17.6 + k * 0.95, -2.78, 0.10));
  label("CIRCUIT BREAKERS  ·  PUSH TO RESET", -13.3, -3.42, 0.11);
  for (const [s, a] of [["OFF", -70], ["R", -35], ["L", 0], ["BOTH", 35], ["START", 70]]) label(s, -17.8 + Math.sin(a * D) * 1.02, 3.0 + Math.cos(a * D) * 0.92, 0.12);
  label("PRIMER", -19.0, -3.6, 0.10);
  // The control wheels' escutcheons, the engine controls' and the flaps' placards.
  for (const b of [-9.5, 9.5]) { c.beginPath(); c.arc(X(b), Y(3.4), 0.95 * q, 0, TAU); c.fillStyle = css([0.03, 0.03, 0.032]); c.fill(); c.lineWidth = 0.02 * q; c.strokeStyle = css([0.15, 0.15, 0.15]); c.stroke(); }
  label("CARB HEAT", -3.4, -1.72, 0.125); label("PULL ON", -3.4, -3.5, 0.10);
  label("THROTTLE", 0, -1.62, 0.135); label("PUSH OPEN", 0, -4.25, 0.10);
  label("MIXTURE", 3.2, -1.80, 0.135); label("PULL LEAN", 3.2, -4.1, 0.10);
  label("WING FLAPS", 7.05, -0.82, 0.125);
  for (const [s, w] of [["UP", -1.45], ["10°", -2.15], ["20°", -2.85], ["FULL", -3.55]]) { label(s, 5.75, w, 0.105, INKC, "right"); c.fillStyle = INKC; c.fillRect(X(5.85), Y(w) - 0.012 * q, 0.22 * q, 0.024 * q); }
  label("CABIN HT", 11.2, -1.95, 0.115); label("CABIN AIR", 13.6, -1.95, 0.115); label("PULL ON", 12.4, -4.05, 0.095);
  // Right: the hour meter, the call sign and limitation placards, the compass card, the map compartment's door.
  {
    plate(7.9, 11.45, 10.5, 12.95, [0.02, 0.02, 0.022], 0.12);
    c.fillStyle = css([0.006, 0.006, 0.006]); c.fillRect(X(8.15), Y(12.55), 2.1 * q, 0.5 * q);
    "02417".split("").forEach((d, k) => { c.fillStyle = css([0.008, 0.008, 0.008]); c.fillRect(X(8.2 + k * 0.34), Y(12.52), 0.31 * q, 0.44 * q); lines(d, X(8.355 + k * 0.34), Y(12.3), 0.33 * q, INKC); });
    c.fillStyle = css([0.72, 0.71, 0.66]); c.fillRect(X(8.2 + 5 * 0.34), Y(12.52), 0.31 * q, 0.44 * q); lines("3", X(8.355 + 5 * 0.34), Y(12.3), 0.33 * q, css([0.01, 0.01, 0.01]));
    label("HOURS", 9.2, 11.75, 0.11); label("1/10", 10.07, 11.75, 0.085);
  }
  placard(11.2, 12.05, 14.0, 12.85, REGISTRATION.text, 0.42);
  placard(11.2, 10.75, 14.0, 11.85, "MANEUVERS: NORMAL CATEGORY\nNO ACROBATIC MANEUVERS\nINCLUDING SPINS APPROVED", 0.105);
  {
    placard(14.6, 10.7, 18.2, 12.9, "", 0.1, [0.62, 0.60, 0.52]);
    const dk = css([0.03, 0.03, 0.03]);
    lines("COMPASS DEVIATION", X(16.4), Y(12.62), 0.12 * q, dk);
    ["FOR", "N", "30", "60", "E", "120", "150"].forEach((s, k) => lines(s, X(14.95 + k * 0.48), Y(12.25), 0.105 * q, dk));
    ["STEER", "001", "029", "061", "092", "121", "149"].forEach((s, k) => lines(s, X(14.95 + k * 0.48), Y(11.95), 0.10 * q, dk, "center", 400));
    ["FOR", "S", "210", "240", "W", "300", "330"].forEach((s, k) => lines(s, X(14.95 + k * 0.48), Y(11.5), 0.105 * q, dk));
    ["STEER", "179", "209", "241", "272", "301", "329"].forEach((s, k) => lines(s, X(14.95 + k * 0.48), Y(11.2), 0.10 * q, dk, "center", 400));
    c.fillStyle = dk; for (const w of [12.42, 11.72, 11.02]) c.fillRect(X(14.7), Y(w), 3.4 * q, 0.012 * q);
  }
  plate(8.2, 4.6, 18.2, 9.8, [0.105, 0.106, 0.110], 0.35);
  placard(9.9, 5.25, 16.5, 7.55, "THIS AIRPLANE MUST BE OPERATED AS A NORMAL OR UTILITY CATEGORY\nAIRPLANE IN COMPLIANCE WITH THE OPERATING LIMITATIONS STATED IN\nTHE FORM OF PLACARDS, MARKINGS AND MANUALS.\n\nNO ACROBATIC MANEUVERS APPROVED IN THE NORMAL CATEGORY.\nALTITUDE LOSS IN A STALL RECOVERY 180 FT.\nFLIGHT INTO KNOWN ICING CONDITIONS PROHIBITED.\nTHIS AIRPLANE IS CERTIFIED FOR DAY - NIGHT - VFR - IFR FLIGHT.", 0.118);
  label("MAP", 13.2, 8.25, 0.12);
  // The jacks and the cabin's small things on the far right.
  for (const [b, s] of [[16.6, "MIC"], [18.2, "PHONE"]]) {
    c.beginPath(); c.arc(X(b), Y(2.3), 0.27 * q, 0, TAU); c.fillStyle = css([0.35, 0.35, 0.34]); c.fill();
    c.beginPath(); c.arc(X(b), Y(2.3), 0.15 * q, 0, TAU); c.fillStyle = css([0.004, 0.004, 0.004]); c.fill(); label(s, b, 2.85, 0.11);
  }
  { c.beginPath(); c.arc(X(17.4), Y(-2.6), 0.42 * q, 0, TAU); c.fillStyle = css([0.012, 0.012, 0.012]); c.fill(); c.lineWidth = 0.05 * q; c.strokeStyle = css([0.25, 0.25, 0.24]); c.stroke(); label("12V  10A MAX", 17.4, -3.3, 0.095); }
  placard(15.3, 0.25, 19.3, 1.05, "ALT STATIC AIR  ·  PULL ON", 0.11);

  // ---- The radios. Each face in its own inches: x right, y up from the face's centre.
  radios.forEach((R, i) => {
    const p = R.ppi, h = R.heightIn, cx = R.x + R.w / 2, cy = R.y + R.h / 2, px = (x) => cx + x * p, py = (y) => cy - y * p;
    c.save(); c.beginPath(); c.rect(R.x - 2, R.y - 2, R.w + 4, R.h + 4); c.clip();
    c.fillStyle = css([0.016, 0.016, 0.018]); c.fillRect(R.x - 2, R.y - 2, R.w + 4, R.h + 4);
    rr(R.x + 0.04 * p, R.y + 0.04 * p, R.w - 0.08 * p, R.h - 0.08 * p, 0.08 * p); c.lineWidth = 0.015 * p; c.strokeStyle = css([0.10, 0.10, 0.105]); c.stroke();
    const txt = (s, x, y, size, color = INKC, align = "center", weight = 600) => lines(s, px(x), py(y), size * p, color, align, weight);
    const win = (x0, y0, x1, y1) => { rr(px(x0), py(y1), (x1 - x0) * p, (y1 - y0) * p, 0.05 * p); c.fillStyle = css([0.010, 0.0035, 0.003]); c.fill(); c.lineWidth = 0.02 * p; c.strokeStyle = css([0.05, 0.05, 0.052]); c.stroke(); };
    const lit = (s, x, y, size, align = "center") => { c.font = `italic 700 ${size * p}px ${FONT}`; c.textAlign = align; c.textBaseline = "middle"; c.fillStyle = LIT; c.fillText(s, px(x), py(y)); };
    const button = (x, y, w, hh, s = "", size = 0.1) => { rr(px(x - w / 2), py(y + hh / 2), w * p, hh * p, 0.04 * p); c.fillStyle = css([0.085, 0.085, 0.09]); c.fill(); c.lineWidth = 0.012 * p; c.strokeStyle = css([0.2, 0.2, 0.2]); c.stroke(); if (s) txt(s, x, y, size); };
    const knobRing = (x, y, s, side) => { c.beginPath(); c.arc(px(x), py(y), 0.36 * p, 0, TAU); c.lineWidth = 0.02 * p; c.strokeStyle = css([0.09, 0.09, 0.09]); c.stroke(); txt(s, x + side * 0.5, y, 0.085, INKC, side > 0 ? "left" : "right"); };
    if (i === 0) {
      txt("AUDIO", -2.72, 0.40, 0.09, INKC, "left");
      ["COM 1", "COM 2", "BOTH", "NAV 1", "NAV 2", "MKR", "ADF", "SPKR"].forEach((s, k) => {
        const x = -2.45 + k * 0.7; button(x, -0.16, 0.5, 0.36); txt(s, x, 0.20, 0.10);
        if (k === 0 || k === 7) { c.beginPath(); c.arc(px(x), py(-0.16), 0.05 * p, 0, TAU); c.fillStyle = LIT; c.fill(); }
      });
    } else if (i === 1 || i === 2) {
      const f = i === 1 ? ["118.30", "121.70", "110.50", "114.10"] : ["124.85", "121.50", "112.30", "108.90"], y0 = 0.02 * h, y1 = 0.40 * h, ym = (y0 + y1) / 2;
      win(-2.78, y0, -0.12, y1); win(0.12, y0, 2.78, y1);
      lit(f[0], -2.12, ym - 0.02, 0.30); lit(f[1], -0.78, ym - 0.02, 0.30); lit(f[2], 0.78, ym - 0.02, 0.30); lit(f[3], 2.12, ym - 0.02, 0.30);
      txt("COMM", -2.12, y0 - 0.12, 0.085); txt("STBY", -0.78, y0 - 0.12, 0.085); txt("NAV", 0.78, y0 - 0.12, 0.085); txt("STBY", 2.12, y0 - 0.12, 0.085);
      knobRing(-2.4, -0.24 * h, "OFF · VOL\nPULL TEST", 1); knobRing(2.3, -0.24 * h, "VOL\nPULL IDENT", -1);
      for (const x of [-0.42, 0.42]) { button(x, -0.27 * h, 0.5, 0.26); c.fillStyle = INKC; c.beginPath(); c.moveTo(px(x - 0.15), py(-0.27 * h)); c.lineTo(px(x - 0.04), py(-0.27 * h + 0.06)); c.lineTo(px(x - 0.04), py(-0.27 * h - 0.06)); c.closePath(); c.fill(); c.beginPath(); c.moveTo(px(x + 0.15), py(-0.27 * h)); c.lineTo(px(x + 0.04), py(-0.27 * h + 0.06)); c.lineTo(px(x + 0.04), py(-0.27 * h - 0.06)); c.closePath(); c.fill(); }
      txt(i === 1 ? "NAV / COMM 1" : "NAV / COMM 2", 0, -0.42 * h + 0.02, 0.075);
    } else if (i === 3) {
      const y0 = 0.02 * h, y1 = 0.40 * h, ym = (y0 + y1) / 2;
      win(-2.78, y0, 0.9, y1); lit("350", -2.0, ym - 0.02, 0.34); lit("ADF", -0.95, ym + 0.14, 0.13); lit("FLT  0:12", 0.05, ym - 0.1, 0.17);
      txt("ADF", 1.9, ym, 0.16);
      ["ADF", "BFO", "FRQ", "FLT/ET", "SET/RST"].forEach((s, k) => button(-1.3 + k * 0.65, -0.27 * h, 0.56, 0.28, s, 0.085));
      knobRing(-2.4, -0.24 * h, "", 1); knobRing(2.3, -0.24 * h, "", -1); txt("OFF · VOL", -2.4, -0.24 * h + 0.47, 0.075);
    } else {
      const y0 = 0.0 * h, y1 = 0.40 * h, ym = (y0 + y1) / 2;
      win(-1.5, y0, 1.5, y1); lit("1200", 0.25, ym - 0.02, 0.36); lit("ALT", -1.05, ym + 0.12, 0.12); lit("FL 025", -0.98, ym - 0.14, 0.12);
      button(-2.3, ym, 0.7, 0.34, "IDENT", 0.10); button(2.3, ym, 0.7, 0.34, "VFR", 0.10);
      for (let k = 0; k < 8; k++) button(-1.33 + k * 0.38, -0.27 * h, 0.32, 0.27, String(k), 0.12);
      txt("OFF  SBY  ON  ALT", -2.4, -0.24 * h + 0.45, 0.06, INKC, "left");
    }
    c.restore();
  });

  // ---- The registration: white on black, fitted to its rectangle.
  {
    const R = registration, pad = 0.03 * R.w;
    c.fillStyle = "#000"; c.fillRect(R.x - 8, R.y - 8, R.w + 16, R.h + 16);
    c.font = `700 ${R.h}px ${FONT}`; c.textAlign = "left"; c.textBaseline = "alphabetic";
    const m = c.measureText(REGISTRATION.text), wide = m.width || R.w, up = m.actualBoundingBoxAscent || R.h * 0.72, sx = (R.w - 2 * pad) / wide, sy = (R.h - 2 * pad) / up;
    c.save(); c.translate(R.x + pad, R.y + R.h - pad); c.scale(sx, sy); c.fillStyle = "#fff"; c.fillText(REGISTRATION.text, 0, 0); c.restore();
  }
  c.restore();
}

let atlasCache = null;
/**
 * The instruments' faces as a texture, in a browser: draws them for `state` and returns
 *   { canvas (an OffscreenCanvas, or a <canvas> where there is none), width, height, dial, cells, colorSpace: "srgb" }.
 * Only the dials (the top left `dial.width` x `dial.height` pixels) are redrawn by a later call; the rest (the panel's
 * sheet, the radios, the registration: atlasLayout, drawPanelStatic) is drawn once, so upload it whole the first time.
 * cells[id] = { name, cx, cy, r, u0, v0, u1, v1 } (uv 0..1, v down): the same numbers the "instrumentFaces" part's uvs
 * were made with (a face's unit disc is centre (cx, cy), radius r). Upload with copyExternalImageToTexture to an
 * rgba8unorm-srgb texture; the colours are the page's linear reflectances encoded as sRGB. The canvas is reused: call
 * again each frame (or when the readings change) and re-upload. Returns null where there is no 2D canvas (node).
 * `state`: createFlight().state() (its `instruments`, `systems` and `date`), or { readings, systems, date } directly,
 * or nothing for the faces at rest. `opts.cell`: the cell's size in pixels (default 256: a 1024 px atlas).
 * The printed marks are the page's own (aircraft/c172-faces.js drawFaces); the pointers, arcs, horizon and cards are
 * drawPanelAtlas's canvas port of the page's shader faces.
 */
export function panelAtlas(state = null, opts = {}) {
  const cell = opts.cell ?? atlasCache?.layout.cell ?? 256;
  if (!atlasCache || atlasCache.layout.cell !== cell) {
    const make = (w, h) => (typeof OffscreenCanvas !== "undefined" ? new OffscreenCanvas(w, h) : typeof document !== "undefined" ? Object.assign(document.createElement("canvas"), { width: w, height: h }) : null);
    const layout = atlasLayout(cell), canvas = make(layout.width, layout.height), ink = make(INK_GRID * cell, INK_GRID * cell);
    if (!canvas || !ink) return null;
    drawFaces(ink.getContext("2d"), cell);
    atlasCache = { layout, canvas, ink, ctx: canvas.getContext("2d") };
    atlasCache.ctx.fillStyle = "#000"; atlasCache.ctx.fillRect(0, 0, layout.width, layout.height);
    try { drawPanelStatic(atlasCache.ctx, layout); } catch (e) { console.warn("panel atlas (static art):", e); }
  }
  const { layout, canvas, ink, ctx } = atlasCache;
  drawPanelAtlas(ctx, ink, layout, state?.instruments ?? state?.readings ?? null, state?.systems ?? null, state?.date ?? null);
  return { canvas, width: layout.width, height: layout.height, dial: layout.dial, cells: layout.cells, colorSpace: "srgb" };
}

// =====================================================================================================================
// B. The flight
// =====================================================================================================================

/** The manifest and terrain tile of a baked world, as web/world.js loadWorld reads them (hash checked), and nothing else. */
async function loadTerrain(base, fetchBytes, fetchJson) {
  const manifest = await fetchJson(base + "world.json"), entry = manifest.terrain;
  let buffer;
  if (manifest.transport === "base64-json") buffer = Uint8Array.from(atob((await fetchJson(base + entry.file + ".b64.json")).data), (c) => c.charCodeAt(0)).buffer;
  else buffer = await fetchBytes(base + entry.file);
  if (!(buffer instanceof ArrayBuffer)) buffer = buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
  if (globalThis.crypto?.subtle) {
    const hex = [...new Uint8Array(await crypto.subtle.digest("SHA-256", buffer))].map((b) => b.toString(16).padStart(2, "0")).join("");
    if (hex !== entry.sha256) throw new Error(entry.file + " does not match the hash in the world manifest");
  }
  return { manifest, tileBytes: buffer, tile: parseTile(buffer) };
}

/** Surface deflections (radians; see the conventions at the top) from the wire's control positions, by the type's travel. */
export function surfaceAngles(pitch, roll, yaw) {
  const cl = (x) => Math.max(-1, Math.min(1, x)), p = cl(pitch), r = cl(roll);
  return {
    aileronL: r > 0 ? r * TRAVEL.aileronDown : r * TRAVEL.aileronUp,
    aileronR: -(r > 0 ? r * TRAVEL.aileronUp : r * TRAVEL.aileronDown),
    elevator: p > 0 ? -p * TRAVEL.elevatorUp : -p * TRAVEL.elevatorDown,
    rudder: cl(yaw) * TRAVEL.rudder,
  };
}

/**
 * The Cessna on final to the home runway, started the way the flight page starts "on final" (flight-page.js reset:
 * world.js finalApproach on the published glide path, spawn-trim.js establishFinal solving pitch, power and spawn speed
 * with the core itself, then flySettle flying the first twelve seconds: 65 KIAS, flaps 20, trimmed), `opts.distance`
 * metres before the landing threshold (default 3219, two statute miles) when the returned flight begins (t = 0).
 *
 *   wasmUrl: web/sim.wasm.  worldBase: a baked world's directory, with its trailing slash (web/world/).
 *   opts.fetchBytes(url) -> ArrayBuffer, opts.fetchJson(url) -> object: default `fetch`; pass file readers in node.
 *   opts.airport, opts.runway: default "HPN", "16" (the page's START).  opts.scenario: the core's scenario text
 *   (default "": calm, standard).  opts.autoRudder: default true.  opts.world: { manifest, tileBytes, tile } if already loaded.
 *
 *   opts.hold: "hands-off" (default) | "attitude" | "path".
 *
 * What holds the glide path after t = 0. With the default, as on the page with no pilot input: NOTHING. The yoke is
 * centred and the trim, throttle and flap detent the established start solved are held fixed; the only feedback is the
 * page's auto-rudder (pilot.js stepAssist: the ball and its integral to the pedals, at most 0.6 of their travel; on by
 * default on the page for a pilot without pedals). The aircraft is in trim, so it stays on the path for a few seconds
 * and then leaves it in a slow left spiral, which nothing on the page stops but the pilot. MEASURED here (HPN 16, calm,
 * 3219 m out): at 5 s 1.0 m left of the centreline, heading 148.5 (from 149.9), path angle 3.00; at 10 s 9 m left,
 * heading 145; at 30 s 314 m left, banked 20 degrees; on the ground at about 55 s, 2.7 km short. Use it for a few seconds.
 * The approach autopilot of spawn-trim.js flies only the twelve seconds of settle before t = 0. To fly the whole final:
 *   hold "attitude": that same autopilot keeps flying (flySettle's law and APPROACH.gains, ten decisions a second: the
 *     solved pitch attitude held with the elevator, the elevator's force trimmed away, wings levelled towards the
 *     runway's heading, the ball centred with the rudder). MEASURED: within 0.07 degrees of the glide path and 5 m of
 *     the centreline to 1.1 km out, over the threshold 6 m left and 3 m high, 65 KIAS throughout.
 *   hold "path": the same, with the pitch and heading it asks for leaned towards the glide path (a degree of pitch per
 *     degree above it) and the centreline (a point 400 m ahead on it). NOT the page's; CHOSEN here. MEASURED: within
 *     0.8 m of the centreline all the way and 0.06 degrees of the path to 1.1 km.
 * Neither flares: both fly the 3 degree path into the runway (about 1.7 m/s of sink). step() stops advancing once the
 * core's status is no longer "flying" (state().status).
 *
 * state(): { t (s since the established point), tick, status, posW [x, y, z] (frame W, of the CENTRE OF GRAVITY: the
 *   core's lat, lon and ellipsoidal height through frame.js toW; the meshes' origin), bodyToW Float32Array(9) (row-major:
 *   W = bodyToW * B; its columns are the nose, the body's up and the right wing in W), eyeW (the left seat's design eye),
 *   lat, lon (degrees), h (m, ellipsoid), kias, ktas, groundSpeed, verticalSpeed (m/s), agl (m, of the CG), rpm,
 *   propAngle (rad, integrated, 0..2 pi), heading, pitch, roll, alpha, beta (degrees), flaps, flapL, flapR (rad, the
 *   surfaces' own position, which runs to the detent over seconds), flapNotch (0..3), aileron (= aileronR), aileronL,
 *   aileronR, elevator, rudder (rad, from the wire's control positions by the type's travel: the core does not report
 *   surface positions; signs as at the top of this file), controls (for cabinPose), gearCompression: null (the core does
 *   not report strut travel), onGround, instruments (instruments.js readPanel: knots, feet, ft/min, degrees), systems
 *   (readSystems), snapshot (the core's own, radians and SI) }.
 */
export async function createFlight(wasmUrl, worldBase, opts = {}) {
  const fetchBytes = opts.fetchBytes ?? (async (u) => (await fetch(u)).arrayBuffer());
  const fetchJson = opts.fetchJson ?? (async (u) => (await fetch(u)).json());
  const [wasm, world] = await Promise.all([fetchBytes(wasmUrl), opts.world ?? loadTerrain(worldBase, fetchBytes, fetchJson)]);
  const core = await loadCore(wasm);
  core.setTerrainTile(world.tileBytes);
  const scenario = opts.scenario ?? "";
  core.setScenario?.(scenario);
  const { airport, runway: rw, end, other } = runwayEnd(world.manifest, opts.airport ?? "HPN", opts.runway ?? "16");
  const ground = (lat, lon) => world.tile.ground(lat, lon).height;
  const tch = (end.threshold_crossing_height_ft ?? 50) * FT, gpa = end.glide_path_angle?.degrees ?? 3, distance = opts.distance ?? 3219;
  // flight-page.js finalPlace: the point on the glide path, and the same point from further out and higher for the solve.
  const placeAt = (back, up, speed) => { const p = finalApproach(end, other, distance + back, tch, gpa, speed, ground); return { ...p, spawn: { ...p.spawn, height: p.spawn.height + up } }; };
  const established = establishFinal(core, placeAt, gpa), place = established.place;
  core.setScenario?.(scenario);
  core.init(place);
  flySettle(core, place, established.hold, APPROACH);
  const hz = core.schema.tick_hz, tick0 = core.get("tick");
  const pos = (list, name) => Math.max(0, (core.schema[list] ?? []).indexOf(name));
  const held = { pitch: 0, roll: 0, rudder: 0, trim: established.trim, throttle: established.throttle, flaps: established.flaps };
  const assist = createAssist(), autoRudder = opts.autoRudder !== false;
  // The core's attitude is about its anchor: north-east-down at the place the flight began, on the ground there.
  const anchor = localFrame(place.lat, place.lon, ground(place.lat, place.lon));
  const thr = end.displaced_threshold ?? end, bearing = bearingAndDistance(end.lat, end.lon, other.lat, other.lon).bearing;
  const thrH = ground(thr.lat, thr.lon);
  const cfg = panelConfig(airport.magnetic_variation ?? null);
  let acc = 0, propAngle = 0, panel = null, readings = null, wire = null;
  const read = () => { const s = core.snapshot(); ({ readings, state: panel } = readPanel(s, panel ?? panelState(s), cfg, hz)); return s; };
  read();

  // opts.hold other than "hands-off": the settle's own autopilot (spawn-trim.js flySettle's law and APPROACH.gains,
  // decided ten times a second) keeps flying after t = 0. "attitude" holds the solved pitch and the runway's heading;
  // "path" also leans the pitch and heading it asks for towards the glide path and the centreline (see createFlight).
  const hold = opts.hold ?? "hands-off", k = APPROACH.gains, lim = (v, a = 1) => Math.max(-a, Math.min(a, v)), every = APPROACH.every;
  const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
  let untilDecision = 0, before = null;
  function decide() {
    const x = core.snapshot(), dt = every / hz;
    let pitchWant = established.hold.pitch, headingWant = bearing * D;
    if (hold === "path") {
      const [n, e] = localFrame(thr.lat, thr.lon, 0).toNed(x.lat / D, x.lon / D, 0), b = bearing * D;
      const along = -(n * Math.cos(b) + e * Math.sin(b)), right = e * Math.cos(b) - n * Math.sin(b);
      // Above the path: nose down, a degree for a degree, three at most. Right of the centreline: turn left towards a point 400 m ahead on it.
      if (along > 30) pitchWant -= lim(Math.atan2(x.altitude - thrH - tch, along) - gpa * D, 3 * D);
      headingWant -= lim(Math.atan2(right, 400), 12 * D);
    }
    const pitchRate = before ? (x.pitch - before.pitch) / dt : 0, rollRate = before ? (x.roll - before.roll) / dt : 0;
    held.pitch = lim(k.pitch * (pitchWant - x.pitch) - k.pitchRate * pitchRate);
    held.trim = lim(held.trim + k.trim * held.pitch * dt);
    held.rudder = lim(held.rudder + k.slip * x.beta * dt);
    held.roll = lim(k.roll * (lim(k.heading * wrap(headingWant - x.heading), k.bank) - x.roll) - k.rollRate * rollRate);
    before = x;
  }

  function step(dt) {
    acc += dt;
    let n = Math.floor(acc * hz + 1e-6);
    if (n <= 0) return;
    acc -= n / hz;
    while (n > 0 && core.get("status") === 0) {
      let m = n;
      if (hold === "hands-off") {
        if (autoRudder) held.rudder = stepAssist(assist, { onGround: core.get("contacts") > 0, heading: core.get("heading"), yawRate: core.get("yaw_rate"), groundSpeed: core.get("ground_speed"), ball: ballOf(core.get("specific_force_y")) }, null, 0, n / hz);
      } else {
        if (untilDecision === 0) { decide(); untilDecision = every; }
        m = Math.min(n, untilDecision); untilDecision -= m;
      }
      wire = quantise(core, [held.pitch, held.roll, held.rudder, held.trim, held.throttle, 0, 0, held.flaps, 1, 0, pos("magneto_positions", "both"), pos("fuel_positions", "both"), 2992]);
      const rpm0 = core.get("engine_rpm");
      core.step(m, wire);
      propAngle = (propAngle + (rpm0 + core.get("engine_rpm")) / 2 * 2 * Math.PI / 60 * m / hz) % (2 * Math.PI);
      n -= m;
    }
    read();
  }

  function state() {
    const s = core.snapshot(), lat = s.lat / D, lon = s.lon / D, h = s.altitude;
    const posW = toW(lat, lon, h);
    // Body axes in the anchor's north-east-down (the quaternion's columns), carried to north-east-down at the aircraft
    // (frame W is the chart of latitude and longitude, so its axes there are east, up and south), then into W.
    const w = s.view_w, x = s.view_x, y = s.view_y, z = s.view_z;
    const cols = [[1 - 2 * (y * y + z * z), 2 * (x * y + w * z), 2 * (x * z - w * y)], [2 * (x * y - w * z), 1 - 2 * (x * x + z * z), 2 * (y * z + w * x)], [2 * (x * z + w * y), 2 * (y * z - w * x), 1 - 2 * (x * x + y * y)]];
    const m = relate(anchor, localFrame(lat, lon, h)).rotation;
    const here = cols.map((c) => [0, 1, 2].map((i) => m[i * 3] * c[0] + m[i * 3 + 1] * c[1] + m[i * 3 + 2] * c[2]));
    const inW = (ned) => [ned[1], -ned[2], -ned[0]];
    const fwd = inW(here[0]), right = inW(here[1]), up = inW(here[2]).map((v) => -v);
    const bodyToW = new Float32Array([fwd[0], up[0], right[0], fwd[1], up[1], right[1], fwd[2], up[2], right[2]]);
    const e = toB(EYE), eyeW = [0, 1, 2].map((i) => posW[i] + bodyToW[i * 3] * e[0] + bodyToW[i * 3 + 1] * e[1] + bodyToW[i * 3 + 2] * e[2]);
    const scale = core.schema.control_scale, c = wire ? { pitch: wire[0] / scale, roll: wire[1] / scale, yaw: wire[2] / scale } : { pitch: 0, roll: 0, yaw: 0 };
    const surf = surfaceAngles(c.pitch, c.roll, c.yaw);
    return {
      t: (s.tick - tick0) / hz, tick: s.tick, status: core.statusLabel(s.status),
      posW, bodyToW, eyeW,
      lat, lon, h,
      kias: s.indicated_airspeed / KT, ktas: s.true_airspeed / KT, groundSpeed: s.ground_speed, verticalSpeed: s.vertical_speed,
      agl: s.agl, rpm: s.engine_rpm, propAngle,
      heading: s.heading / D, pitch: s.pitch / D, roll: s.roll / D, alpha: s.alpha / D, beta: s.beta / D,
      flaps: (s.flap_left + s.flap_right) / 2 * D, flapL: s.flap_left * D, flapR: s.flap_right * D, flapNotch: held.flaps,
      aileron: surf.aileronR, aileronL: surf.aileronL, aileronR: surf.aileronR, elevator: surf.elevator, rudder: surf.rudder,
      controls: { ...c, trim: held.trim, throttle: held.throttle, flaps: held.flaps / 3, mixture: 1, carbHeat: 0, fuel: 2 },
      gearCompression: null, onGround: s.contacts > 0,
      instruments: readings, systems: readSystems(s, core.schema), date: null,
      snapshot: s,
    };
  }

  const thresholdW = toW(thr.lat, thr.lon, thrH);
  return {
    core, world, place, established: { trim: established.trim, throttle: established.throttle, flaps: established.flaps, trials: established.trials, settleSeconds: established.ticks / hz, end: established.end },
    runway: { airport: airport.id, id: rw.id, end, other, thresholdW, bearingDeg: bearing, lengthM: rw.length_ft * FT, widthM: rw.width_ft * FT, elevation: thrH,
      elevationMsl: thrH - world.tile.geoid(thr.lat, thr.lon), glidePathDeg: gpa, thresholdCrossingHeight: tch, distance },
    step, state,
  };
}
