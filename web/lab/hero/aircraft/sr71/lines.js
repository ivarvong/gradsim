// The SR-71A's master lines, shared by every generator. Frame B (x forward, y up, z right; metres; origin at the
// reference centre of gravity, F.S. 900). Dimensions are written as Lockheed's fuselage stations (F.S., inches) where a
// source gives them, else as STATIONS s (metres aft of the nose cone's tip, F.S. 102); half-breadths z (metres from the
// plane of symmetry) and heights h (metres above the WING REFERENCE PLANE): B(s, h, z) -> frame B.
//
// SOURCES (all US government, public domain; nothing traced, nothing imported):
//   [Corda]   Corda et al., "The SR-71 Test Bed Aircraft: A Facility for High-Speed Flight Research", NASA/TP-2000-209023
//             (NTRS 20000064011): Table 1 p. 5 (length 107.4 ft, span 55.6 ft, height 18.5 ft, reference area
//             1605 sq ft, MAC 37.70 ft); p. 4 (61-7980 / NASA 844).
//   [FS030]   NASA Dryden Fact Sheet FS-030 "SR-71 Blackbird": the same dimensions in metric (PDF p. 3).
//   [NMUSAF]  National Museum of the USAF fact sheet "Lockheed SR-71A": 107 ft 5 in, 55 ft 7 in, 18 ft 6 in.
//   [Moes02]  Moes & Iliff, NASA/TP-2002-210718 (NTRS 20020057965): Table 1 p. 6 (elevon and rudder limits), p. 5
//             (wing reference plane 1.2 deg nose-down to the fuselage centre line), p. 6 (inlets canted slightly down
//             and inward).
//   [TM4749]  Moes et al., NASA TM-4749 (NTRS 19960038443): p. 1 (25 % MAC at F.S. 900), Fig. 5 p. 7 (stations: nose
//             F.S. 102, tailcone end F.S. 1355).
//   [Kock]    Kock, "Overview of the NASA YF-12 Program", NASA CP-2054 Vol. 1 (NTRS 19780024113), Table I pp. 19-20:
//             the YF-12's wing, tails, elevons and fuselage (the SR-71 shares the wing, nacelles and tails): theoretical
//             wing root chord 18.542 m, tip chord 0, span 17.983 m, LE sweep 52.629 deg, 2.5 % modified biconvex,
//             0 deg dihedral; fuselage diameter 1.626 m; movable vertical tail (each) 6.526 m^2, root chord 4.512 m,
//             tip chord 2.387 m, span 1.892 m; total vertical tail span 3.302 m, root chord 6.096 m, sweep 32.207 deg;
//             elevon areas (each) inboard 3.63 m^2, outboard 4.877 m^2.
//   [TMX2880] Wilson et al., NASA TM X-2880 (NTRS 19730021212): p. 2 (vertical tails canted inboard ~15 deg), p. 3 and
//             Table 3 p. 10 (nacelle structure W.S. 134-206, test points at W.S. 170.0; main wheel well F.S. 914-954).
//   [TMX3144] NASA TM X-3144 (NTRS 19750003899), Symbols p. 2: full-scale inlet cowl-lip radius 74.62 cm.
//   [CR163106] Bangert et al., NASA CR-163106 (NTRS 19810012550), spike-translation table near Fig. 13: spike forward
//             position 0.862 cowl-lip radii ahead of full aft.
//   [Merlin]  Merlin, "Design and Development of the Blackbird: Challenges and Lessons Learned", AIAA 2009-1522 (NTRS
//             20090007797): p. 9, 18 (aft-hinged clamshell canopies, V windscreen); p. 16 (high-emissivity black paint;
//             saw-tooth radar-absorbing edge panels); p. 17, 19-20 (outer wing skin beaded chordwise over a corrugated
//             inner skin); p. 19-20 (stub fin ~21 in above the nacelle, all-moving rudder ~75 in above the stub;
//             ejector flaps); p. 17 (chines as fairings on a circular fuselage).
//   [P976]    measured from photographs of 61-7976 (docs/sr71-photogrammetry.md): five cameras solved together, scale from
//             [TMX3144]'s lip radius and the lenses; stations hold to 0.1 m at the cockpit, 0.3 m at the wing, half-breadths
//             to 2 cm. Written as s, metres aft of the joint between the nose and its boom.
//   [D]       derived here from cited numbers (the derivation is written beside it).
//   [E]       estimated from public-domain NASA Dryden photographs of NASA 844 / 61-7980 and 61-7967 (ramp and flight
//             photographs, EC9x series), proportions read off near-orthographic views; to be refined by eye.
import { clamp, spline1, smooth, DEG, FT, IN } from "../geom/kernel.js";
export { DEG, FT, IN, clamp };

// ---- Overall ----------------------------------------------------------------------------------------------------------
export const OVERALL_LENGTH = 107 * FT + 5 * IN;   // 32.74 m, with the nose boom [SRC: NMUSAF; Corda Table 1 p. 5: 107.4 ft]
export const SPAN = 55 * FT + 7 * IN;              // 16.94 m [SRC: NMUSAF; Corda Table 1 p. 5: 55.6 ft]
export const HEIGHT = 18 * FT + 6 * IN;            // 5.64 m to the rudders' tops, parked [SRC: NMUSAF; FS030 p. 3]
export const HALF_SPAN = SPAN / 2;
export const FS_NOSE = 102, FS_TAIL = 1355;        // [SRC: TM4749 Fig. 5 p. 7]
export const LENGTH = (FS_TAIL - FS_NOSE) * IN;    // 31.83 m, nose cone tip to tailcone end [D]
/** The nose boom: the rest of the overall length ahead of F.S. 102 [D: 107.4 ft - (1355 - 102) in = 35 in]. */
export const BOOM = { fs0: FS_NOSE - (OVERALL_LENGTH - LENGTH) / IN, r0: 0.022, r1: 0.05 };

/** Station s (m aft of the nose tip) of a fuselage station (in). */
export const S = (fs) => (fs - FS_NOSE) * IN;
export const FSof = (s) => s / IN + FS_NOSE;
// The frame's origin: the 25 % MAC reference, F.S. 900 [SRC: TM4749 p. 1].
export const S_CG = S(900);
/** Frame B from (station s, height h above the wing reference plane, half-breadth z). */
export const B = (s, h, z) => [S_CG - s, h, z];
export const sOf = (x) => S_CG - x;

// ---- The wing's theoretical delta and the planform ---------------------------------------------------------------------
// Kock's theoretical wing is a triangle: root chord 18.542 m on the centre line, tip chord 0 at 8.9915 m, LE swept
// 52.629 deg [SRC: Kock Table I p. 19]. Its 25 % MAC (MAC 2/3 c_r = 12.361 m at y = b/6 = 2.997 m, LE 3.924 m aft of
// the apex) set at F.S. 900 [SRC: TM4749 p. 1] puts the apex at F.S. 623.9 and the root's trailing edge at F.S. 1353.9,
// within an inch of the tailcone's end at F.S. 1355 [D]: the trailing edge is one straight line from the tail cone's
// point to the tip, swept forward 37 deg, and the nacelles stand out behind it.
const ROOT = 18.542, SEMI = 17.983 / 2, LAMBDA = 52.629 * DEG;
export const APEX = S(900) - (SEMI / 3 * Math.tan(LAMBDA) + 0.25 * ROOT * 2 / 3);
export const DELTA = { apex: APEX, root: ROOT, semi: SEMI, sweep: LAMBDA, teRoot: APEX + ROOT, teSlope: SEMI / (ROOT - SEMI * Math.tan(LAMBDA)) };
/** Half-breadth of the theoretical leading edge at station s (0 ahead of the apex). */
export const leZ = (s) => Math.max(0, (s - APEX) / Math.tan(LAMBDA));
/** Station of the leading edge at half-breadth z. */
export const leS = (z) => APEX + z * Math.tan(LAMBDA);
/** Station of the trailing edge at half-breadth z, and the half-breadth of the trailing edge at station s. */
export const teS = (z) => DELTA.teRoot - z / DELTA.teSlope;
export const teZ = (s) => Math.max(0, (DELTA.teRoot - s) * DELTA.teSlope);
/** The real tip: the delta cut streamwise at the half span [D: chord there 1.07 m]. */
export const TIP = { z: HALF_SPAN, le: leS(HALF_SPAN), te: teS(HALF_SPAN) };

// The chine's edge ahead of the wing [P976: both edges, traced in the photograph from above and ahead; the two sides agree to
// 3 cm]: [s, half-breadth]. From s = 9 m it runs parallel; at 15.4 m it meets the wing's leading edge in a crank.
export const CHINE = [
  [0, 0.000], [0.21, 0.056], [0.66, 0.261], [1.18, 0.438], [1.72, 0.665], [2.29, 0.892], [2.88, 1.053], [3.50, 1.198], [4.15, 1.323],
  [4.84, 1.443], [5.56, 1.563], [6.31, 1.656], [7.12, 1.738], [7.96, 1.800], [8.85, 1.847], [9.80, 1.870], [10.8, 1.875], [13.0, 1.880], [20.0, 1.880],
];
const chineF = spline1(CHINE.map((r) => r[0]), CHINE.map((r) => r[1]), "mono");
const smaxk = (a, b, k) => { const h = Math.max(k - Math.abs(a - b), 0) / k; return Math.max(a, b) + h * h * k * 0.25; };
/** The planform's leading edge (chine, then the wing's) at station s, up to the tip. */
export const edgeZ = (s) => (s <= 0 ? 0 : Math.min(HALF_SPAN, smaxk(chineF(s), leZ(s), 0.12)));
export const chineAt = (s) => chineF(s);

/** The half planform's outline as a closed polyline [[s, z], ...] (z >= 0) and each segment's kind ("edge" chine and
 *  leading edge, "tip", "te"; "centre" closes it on the plane of symmetry). */
export function planformOutline() {
  const pts = [], kind = [];
  const sTip = TIP.le;
  for (let k = 0; k <= 140; k++) { const s = sTip * (1 - Math.cos(Math.PI * k / 280)); pts.push([s, edgeZ(s)]); kind.push("edge"); }
  kind[kind.length - 1] = "tip";
  pts.push([TIP.te, HALF_SPAN]); kind.push("te");
  pts.push([LENGTH, teZ(LENGTH)]); kind.push("centre");
  return { pts, kind };
}

// ---- Fuselage body ----------------------------------------------------------------------------------------------------
// A circular fuselage carrying the chines as fairings [SRC: Merlin p. 17], 1.626 m across at its largest [SRC: Kock
// Table I p. 20]. Ahead of F.S. 350 the crown and the keel are the side photograph's [P976]. Its centre line is 1.2 deg nose-up to the wing reference plane [SRC: Moes02 p. 5], so ahead of the
// wing the body, the chines and the nose ride on a plane tilted up from the wing's: `hRef(s)` [D]. Radii along the
// length and the centre's height above the chine plane [E: PHOTO side and front views].
export const FUS_D = 1.626;
export const BODY = [
  // F.S.   radius  centre above the chine plane
  [102,    0.000, 0.00],
  [118.9, 0.071, 0.017],
  [142.6, 0.188, 0.034],
  [167.7, 0.306, 0.049],
  [193.7, 0.408, 0.072],
  [221.3, 0.491, 0.094],
  [235.9, 0.521, 0.104],
  [281.5, 0.575, 0.147],
  [312.6, 0.590, 0.160],
  [345.3, 0.605, 0.160],
  [430,    0.660, 0.145],
  [500,    0.720, 0.120],
  [600,    0.770, 0.105],
  [700,    0.805, 0.105],
  [800,    0.813, 0.100],
  [950,    0.813, 0.085],
  [1050,   0.790, 0.060],
  [1130,   0.720, 0.030],
  [1200,   0.600, 0.000],
  [1260,   0.460, -0.020],
  [1310,   0.300, -0.030],
  [1345,   0.110, -0.025],
  [1355,   0.000, -0.020],
];
const bodyF = [1, 2].map((j) => spline1(BODY.map((r) => S(r[0])), BODY.map((r) => r[j]), "mono"));
/** The aft body is flattened into the "beaver tail" between the elevons: its crown and keel are less than its half
 *  breadth there [E: PHOTO]. */
const bodyCache = new Map();
export const bodyAt = (s) => { const c0 = bodyCache.get(s); if (c0) return c0; if (bodyCache.size > 4096) bodyCache.clear(); const v = bodyAt0(s); bodyCache.set(s, v); return v; };
const bodyAt0 = (s) => { const r = Math.max(0, bodyF[0](s)), c = bodyF[1](s), flat = 1 - 0.45 * smooth(S(1000), S(1300), s); return { bw: r, crown: Math.max(0, (r + c) * flat), keel: Math.max(0, (r - c) * flat * 0.94) }; };
/** The forebody's reference plane above the wing's: 1.2 deg nose-up ahead of the chine's junction with the wing (F.S.
 *  ~730), faded in over 2 m so the plane bends smoothly [SRC: Moes02 p. 5 for the angle; D for its use here]. */
const S_HINGE = S(730);
export const hRef = (s) => { const d = Math.max(0, S_HINGE - s), w = 2.0; return Math.tan(1.2 * DEG) * (d > w ? d - w / 2 : d * d / (2 * w)); };

// The canopies and the spine behind them [P976: the crown in the side photograph; the section from the windows' and the open
// canopy's corners]: [s, top above the wing plane, rho, m]. Across, the hump falls as sqrt(rho^2 + (m z)^2) - rho: round on
// top, then straight sides. Ahead it is cut down to the V windscreen's plane (COCKPITS.vee).
export const CANOPY = [
  [3.30, 1.340, 0.25, 1.35], [4.20, 1.340, 0.25, 1.35], [4.53, 1.360, 0.25, 1.35], [4.92, 1.394, 0.25, 1.35], [5.40, 1.403, 0.25, 1.35], [6.20, 1.402, 0.25, 1.33],
  [7.02, 1.370, 0.26, 1.28], [7.93, 1.323, 0.28, 1.20], [8.90, 1.275, 0.30, 1.12], [10.4, 1.235, 0.33, 1.00], [12.1, 1.187, 0.36, 0.92], [14.0, 1.124, 0.40, 0.85],
  [16.0, 1.068, 0.45, 0.80], [17.5, 1.010, 0.50, 0.80],
];
const canF = [1, 2, 3].map((j) => spline1(CANOPY.map((r) => r[0]), CANOPY.map((r) => r[j]), "mono")), CAN_END = CANOPY[CANOPY.length - 1][0];
const canCache = new Map();
export const canopyAt = (s) => { const c0 = canCache.get(s); if (c0) return c0; if (canCache.size > 4096) canCache.clear(); const v = s < CANOPY[0][0] || s > CAN_END + 3 ? null : { top: canF[0](Math.min(s, CAN_END)) - 0.10 * Math.max(0, s - CAN_END), rho: canF[1](Math.min(s, CAN_END)), m: canF[2](Math.min(s, CAN_END)) }; canCache.set(s, v); return v; };
/** The cockpits [SRC: Merlin p. 9, 18: a V windscreen, aft-hinged clamshell canopies for the pilot and the RSO; P976 for the
 *  stations, corners and slopes]. The windscreen is two flat panes either side of a centre post: the hump is cut down to the
 *  plane h = h0 + rise (s - s0) - fall |z|, and between the panes the post stands proud of them, up to 9 cm at its top, and runs
 *  out into the canopy's crown. Openings are given in plan, corners (s, |z|) on the upper skin. The RSO's window is
 *  from the side photograph alone; where the two canopies meet, and the RSO's ends, is read to 0.3 m at best [E]. */
export const COCKPITS = {
  vee: { s0: 3.61, s1: 4.75, rise: 0.50, fall: 1.20, h0: 0.915, post: { h0: 0.900, rise: 0.69, half: 0.012, side: 5 } },
  // Beside the post and aft from inside, in the forward cockpit view: the glass starts 28 +/- 3 mm from the centre line (the liner stands 4 mm in) and ends at s 4.30 +/- 0.01; from outside
  // 34 to 36 mm and 4.27 to 4.28.
  windscreen: [[3.76, 0.024], [4.288, 0.024], [4.292, 0.264]],
  pilot: { canopy: { s0: 4.375, s1: 5.98, half: 0.527 }, window: { poly: [[4.448, 0.071], [4.918, 0.214], [5.046, 0.397], [4.461, 0.307]], r: 0.012 } },
  rso: { canopy: { s0: 6.02, s1: 7.65, half: 0.54 }, window: { poly: [[6.26, 0.200], [6.67, 0.170], [6.74, 0.290], [6.25, 0.368]], r: 0.03 } },
};
for (const k of ["pilot", "rso"]) { const w = COCKPITS[k].window, at = (j, f) => f(...w.poly.map((p) => p[j])); Object.assign(w, { s0: at(0, Math.min), s1: at(0, Math.max), z0: at(1, Math.min), z1: at(1, Math.max) }); }

// ---- Nacelles -------------------------------------------------------------------------------------------------------
// Centre line at W.S. 170 [SRC: TMX2880 Table 3 p. 10: the nacelle's test points], its structure W.S. 134-206 (so the
// greatest radius is 36 in) [SRC: TMX2880 p. 3; D]. The cowl lip's radius 74.62 cm [SRC: TMX3144 p. 2]. The spike
// travels 0.862 lip radii = 64.3 cm (25.3 in) from full forward to full aft [SRC: CR163106; D], the "26 in" usually
// quoted. Lip and exit stations, the spike's length, the profile and the nacelle's height on the wing [E: PHOTO]. The
// inlet is canted slightly down and inward [SRC: Moes02 p. 6]; by how much is not given: 1.5 deg down, 1.0 deg in [E].
export const NAC = {
  z: 170 * IN,
  h: -0.12,
  rMax: 36 * IN,
  lip: S(652),
  rLip: 0.7462,
  exit: S(1330),
  rExit: 0.775,
  spikeTip: S(652) - 1.18,
  spikeTravel: 0.862 * 0.7462,
  spikeRMax: 0.505,
  cantDown: 1.5 * DEG, cantIn: 1.0 * DEG, cantHinge: S(900),
};
/** The nacelle's centre (z, h) at station s: straight aft of cantHinge, canted ahead of it. */
export const nacCentre = (s) => { const d = Math.max(0, NAC.cantHinge - s); return { z: NAC.z - d * Math.tan(NAC.cantIn), h: NAC.h - d * Math.tan(NAC.cantDown) }; };
/** The nacelle's outer radius along its length [E: PHOTO: the cowl's flare from the lip, the constant barrel, the
 *  ejector's taper]. */
export const NAC_PROFILE = [
  [NAC.lip, NAC.rLip],
  [NAC.lip + 0.25, 0.775],
  [NAC.lip + 1.2, 0.835],
  [NAC.lip + 3.2, 0.890],
  [NAC.lip + 5.0, NAC.rMax],
  [S(1180), NAC.rMax],
  [S(1260), 0.880],
  [S(1305), 0.830],
  [NAC.exit, NAC.rExit],
];
const nacF = spline1(NAC_PROFILE.map((r) => r[0]), NAC_PROFILE.map((r) => r[1]), "mono");
export const nacR = (s) => (s < NAC.lip - 1e-6 || s > NAC.exit + 1e-6 ? 0 : nacF(Math.min(Math.max(s, NAC.lip), NAC.exit)));

// ---- Elevons ----------------------------------------------------------------------------------------------------------
// Inboard (body to nacelle) and outboard (nacelle to near the tip) on each side; hinge lines [D: chords set so their
// areas are Kock's 3.63 and 4.877 m^2, Table I p. 19; spans E: PHOTO]. Travel [SRC: Moes02 Table 1 p. 6]: inboard 20 deg
// trailing edge down, 35 up; outboard 35 down, 35 up.
export const ELEVONS = [
  { name: "In", z0: 0.95, z1: 3.32, c0: 1.545, c1: 1.545, down: 20 * DEG, up: 35 * DEG },
  { name: "Out", z0: 5.32, z1: 7.94, c0: 2.10, c1: 1.62, down: 35 * DEG, up: 35 * DEG },
];
/** Station of an elevon's hinge line at half-breadth z. */
export const hingeS = (e, z) => teS(z) - (e.c0 + (e.c1 - e.c0) * clamp((z - e.z0) / (e.z1 - e.z0)));

// ---- Vertical tails ---------------------------------------------------------------------------------------------------
// Each: a fixed stub on the nacelle and the all-moving rudder above it [SRC: Merlin p. 19-20], canted 15 deg inboard
// [SRC: TMX2880 p. 2]. Kock's total tail is a trapezoid from the nacelle's centre line: root chord 6.096 m, tip
// 2.387 m, span 3.302 m; the movable part is its top 1.892 m (root 4.512 m, which the trapezoid gives exactly 1.41 m
// up: the stub's top is the nacelle's radius plus Merlin's 21 in) [SRC: Kock Table I; D]. Kock's 32.207 deg is read as
// the quarter-chord's sweep: LE 42.3 deg, TE leaning 12 deg forward [D; E: matches PHOTO side views]. The root's
// trailing edge stands over the nacelle 0.25 m ahead of the ejector's exit [E: PHOTO]. Travel +-20 deg [SRC: Moes02
// Table 1 p. 6].
export const FIN = {
  cant: 15 * DEG, root: 6.096, tip: 2.387, span: 3.302, sweepQ: 32.207 * DEG, movRoot: 1.41, travel: 20 * DEG,
  rootTE: S(1320),
  tc: 0.025,   // 2.5 % biconvex [SRC: Kock Table I]
};
FIN.rootLE = FIN.rootTE - FIN.root;
FIN.tipLE = FIN.rootLE + 0.25 * FIN.root + FIN.span * Math.tan(FIN.sweepQ) - 0.25 * FIN.tip;   // in the fin's own plane [D]

// ---- Landing gear ---------------------------------------------------------------------------------------------------
// The main wells are F.S. 914-954 [SRC: TMX2880 pp. 2-3]: the main axle at F.S. 934 [D]. Track, wheelbase, tyre size
// and the legs: not in the public-domain sources found [E: PHOTO]: three wheels side by side on each main leg, two on
// the nose leg; the tyres' rubber is silver (aluminium-filled). The wing plane's height above the ground follows from
// the parked height: the rudders' tops are 3.302 cos 15 deg = 3.19 m above the nacelle's centre line, so that line is
// 5.64 - 3.19 = 2.45 m up and the wing plane 2.57 m [D]: under the rudders, 8 m behind the main wheels. Where the wheels touch is
// [P976]: h -2.18 at the mains, -1.78 at the nose (+/- 4 cm): parked, the ground is 2.0 deg nose-up from this frame's x axis, which on the core's
// attitude is web/camera.js SR71_TILT.
export const GEAR = {
  groundH: -2.18, noseH: -1.78,   // the ground under the main and the nose wheels, as heights above the wing plane [P976]
  main: { s: S(934), z: 2.62, tyreR: 0.415, tyreW: 0.20, wheels: 3, pitch: 0.245 },
  nose: { s: S(480), tyreR: 0.330, tyreW: 0.16, wheels: 2, pitch: 0.21 },
};
