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
//   [P976]    measured from photographs of 61-7976 (docs/sr71-photogrammetry.md): eight cameras solved together, scale from
//             [TMX3144]'s lip radius, the lenses and [Kock]'s all-moving tail; stations hold to 0.1 m at the cockpit and the main
//             wheels, 0.2 to 0.35 m at the tail, half-breadths and heights to 2 to 5 cm. s: metres aft of the joint between
//             the nose and its boom. h: metres above the chine and wing plane's crossing of the crank (s 15.45), along the
//             photographs' level: the drawn airframe is pitched as a whole by RIG (index.js).
//   [D]       derived here from cited numbers (the derivation is written beside it).
//   [E]       estimated from public-domain NASA Dryden photographs of NASA 844 / 61-7980 and 61-7967 (ramp and flight
//             photographs, EC9x series), proportions read off near-orthographic views; to be refined by eye.
import { DOORS } from "../../../../aircraft/sr71-marks.js";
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
export const BOOM = { fs0: FS_NOSE - (OVERALL_LENGTH - LENGTH) / IN, r0: 0.015, r1: 0.031, h0: 0.286, h1: 0.309 };   // bare metal, level [P976: its end from ahead, its line from the side]

/** Station s (m aft of the nose tip) of a fuselage station (in). */
export const S = (fs) => (fs - FS_NOSE) * IN;
export const FSof = (s) => s / IN + FS_NOSE;
// The frame's origin: the 25 % MAC reference, F.S. 900 [SRC: TM4749 p. 1].
export const S_CG = S(900);
/** Frame B from (station s, height h above the wing reference plane, half-breadth z). */
export const B = (s, h, z) => [S_CG - s, h, z];
export const sOf = (x) => S_CG - x;

// ---- The wing's theoretical delta and the planform ---------------------------------------------------------------------
// Kock's theoretical wing is a triangle: root chord 18.542 m on the centre line, tip chord 0 at 8.9915 m, its QUARTER CHORD
// swept 52.629 deg [SRC: Kock Table I p. 19], so its leading edge 61.3 deg and its trailing edge 13.3 deg forward [D; until the
// photographs were measured this file read 52.6 deg as the leading edge's]. Where it stands along the body [P976]: the crank
// at s 15.4, the outer panel's leading edge in three photographs, the elevons' corners in two (30.65, 30.18 and 29.41 m at
// half-breadths 0.46, 2.73 and 5.60).
const ROOT = 18.542, SEMI = 17.983 / 2, TAN_LE = Math.tan(52.629 * DEG) + 0.25 * ROOT / SEMI, TAN_TE = TAN_LE - ROOT / SEMI;
export const APEX = 12.06, TE_ROOT = 30.70;
export const DELTA = { apex: APEX, root: ROOT, semi: SEMI, tanLE: TAN_LE, tanTE: TAN_TE, teRoot: TE_ROOT };
/** Half-breadth of the theoretical leading edge at station s (0 ahead of the apex). */
export const leZ = (s) => Math.max(0, (s - APEX) / TAN_LE);
/** Station of the leading edge at half-breadth z. */
export const leS = (z) => APEX + z * TAN_LE;
/** Station of the trailing edge at half-breadth z, and the half-breadth of the trailing edge at station s. */
export const teS = (z) => TE_ROOT + z * TAN_TE;
export const teZ = (s) => Math.max(0, (s - TE_ROOT) / TAN_TE);
/** The real tip: the delta cut at the half span. */
export const TIP = { z: HALF_SPAN, le: leS(HALF_SPAN), te: teS(HALF_SPAN) };

// The chine's edge ahead of the wing [P976: its outline on both sides in two photographs from above, solved together for breadth
// and height every half metre; the four sightings agree to 2 px, 2 cm. Ahead of 2.5 m one of the two with the low head-on
// photograph, both sides, to 1 cm]: [s, half-breadth]. From s = 9 m it runs parallel; at 15.4 m it meets the wing's leading edge.
export const CHINE = [
  [0, 0.000], [0.04, 0.042], [0.165, 0.079], [0.33, 0.149], [0.47, 0.227], [0.585, 0.268], [1.134, 0.552], [1.28, 0.601], [1.5, 0.682], [1.72, 0.760], [1.92, 0.830],
  [2.325, 0.955], [2.5, 1.012], [3.0, 1.139], [3.5, 1.250], [4.0, 1.346], [4.5, 1.435], [5.0, 1.516], [5.5, 1.588], [6.0, 1.649], [7.0, 1.746], [8.0, 1.803], [9.0, 1.838], [10, 1.842], [12, 1.843], [20, 1.844],
];
const chineF = spline1(CHINE.map((r) => r[0]), CHINE.map((r) => r[1]), "mono");
const smaxk = (a, b, k) => { const h = Math.max(k - Math.abs(a - b), 0) / k; return Math.max(a, b) + h * h * k * 0.25; };
// The nacelle's own chine, outboard: a sharp fairing from the cowl's lip that runs into the outer wing's leading edge in a
// notch [P976: seen from ahead and above, both sides in one photograph and the right in another; the three agree to 5 cm].
export const STRAKE = [[17.51, 4.925], [17.70, 5.00], [18.45, 5.22], [19.30, 5.47], [20.15, 5.69], [20.70, 5.81], [21.40, 5.94], [22.00, 6.015], [22.70, 6.06], [23.40, 6.08], [24, 6.08]];
const strakeF = spline1(STRAKE.map((r) => r[0]), STRAKE.map((r) => r[1]), "mono");
// The tip: the leading edge rounds into it [P976: the head-on photograph's outline].
const TIP_R = [[8.05, 0], [8.22, 0.05], [8.36, 0.19], [8.44, 0.40], [HALF_SPAN, 0.72]];   // [z, aft of the straight edge]
const tipF = spline1(TIP_R.map((r) => r[0]), TIP_R.map((r) => r[1]), "mono");
const leT = (z) => leS(z) + (z > TIP_R[0][0] ? tipF(Math.min(z, HALF_SPAN)) : 0);
/** The planform's outer edge (chine, wing, nacelle chine, wing) at station s, up to the tip. For a grid's breadth (`grid`) the
 *  step out to the nacelle's chine at the lip is spread over the 3 m ahead of it. */
export const edgeZ = (s, grid = false) => {
  if (s <= 0) return 0;
  const e = smaxk(chineF(s), leZ(s), 0.12), t = grid ? clamp((s - NAC.lip + 3) / 3) : s > STRAKE[0][0] ? 1 : 0;
  return Math.min(HALF_SPAN, s < leS(6.08) ? Math.max(e, t * t * (3 - 2 * t) * strakeF(s)) : e);
};
export const chineAt = (s) => chineF(s);
export const strakeAt = (s) => strakeF(s);
/** The tail cone's half-breadth behind the elevons [P976: from behind and the left]. */
export const TAIL = [[30.45, 0.52], [30.80, 0.415], [31.20, 0.285], [31.50, 0.175], [31.72, 0.08], [LENGTH, 0]];

/** The half planform's outline as a closed polyline [[s, z], ...] (z >= 0) and each segment's kind ("edge" chine and
 *  leading edge, "tip", "te"; "centre" closes it on the plane of symmetry). Between the inner wing and the nacelle's chine it
 *  runs inside the nacelle, where the skin is cut away. */
export function planformOutline() {
  const pts = [], kind = [], add = (s, z, k) => { pts.push([s, z]); kind.push(k); };
  const sIn = leS(4.0);
  for (let k = 0; k <= 110; k++) { const s = sIn * (1 - Math.cos(Math.PI * k / 220)); add(s, s <= 0 ? 0 : smaxk(chineF(s), leZ(s), 0.12), "edge"); }
  add(STRAKE[0][0] + 0.02, 4.5, "edge");
  const sOut = leS(6.079);
  for (let k = 0; k <= 40; k++) { const s = STRAKE[0][0] + (sOut - STRAKE[0][0]) * k / 40; add(s, strakeF(s), "edge"); }
  for (let k = 1; k <= 50; k++) { const z = strakeF(sOut) + (HALF_SPAN - strakeF(sOut)) * Math.sin(Math.PI / 2 * k / 50); add(leT(z), z, k === 50 ? "tip" : "edge"); }
  add(TIP.te, HALF_SPAN, "te");
  add(teS(TAIL[0][1]), TAIL[0][1], "te");
  for (const [s, z] of TAIL.slice(1)) add(s, z, "te");
  kind[kind.length - 1] = "centre";
  return { pts, kind };
}

/** The outer wing's leading edge is drooped, more towards the tip (conical camber) [P976: the edge's height along the outer
 *  panel in the head-on photograph, both wings: 6 cm at half-breadth 6.2 m, 12 at 6.6, 21 at 7.4, 25 at 8; the two sides differ by up to 10]. In height (m), at
 *  station s and half-breadth z; it fades out along the chord [E: PHOTO, from the side]. */
const DROOP = spline1([6.05, 6.2, 6.6, 7.0, 7.4, 7.7, 8.1, HALF_SPAN + 0.1], [0.05, 0.065, 0.12, 0.17, 0.215, 0.235, 0.255, 0.255], "mono");
/** The nacelle chine's edge hangs 5 cm below the plane too [P976: 4 to 11 cm from the side, 0 to 5 from ahead and above]. */
export const droop = (s, z) => {
  if (z < 4.9 || s < NAC.lip) return 0;
  const l = leS(Math.max(z, 6.05)), q = clamp((teS(z) - s) / (teS(z) - l)), k = q * q;
  if (z >= 6.05) return DROOP(Math.min(z, HALF_SPAN)) * k;
  const root = nacCentre(s).z + nacR(s), e = Math.max(strakeF(s) - root, 0.02), w = clamp((z - root) / e);
  return 0.05 * clamp((s - 17.6) / 1.2) * w * w * k;
};

/** The navigation lights [E: at the tips' leading corners and the tail cone's end; none is lit or clear in a photograph]: [s, h, z]. */
export const LAMP = { get tip() { const s = TIP.le + 0.78; return [s, hRef(s) - droop(s, HALF_SPAN - 0.01), HALF_SPAN]; }, tail: [LENGTH, -0.15, 0] };

// ---- Fuselage body ----------------------------------------------------------------------------------------------------
// A circular fuselage carrying the chines as fairings [SRC: Merlin p. 17], 1.626 m across at its largest [SRC: Kock
// Table I p. 20]. The chines and the wing lie in one plane, which falls 1.15 deg going aft of the photographs' level [P976: the
// chine's edge from the side, the wing's leading edge and the elevons' hinges]: `hRef(s)`.
export const FUS_D = 1.626;
const REF_SLOPE = 0.0201, S_CRANK = 15.45;
export const hRef = (s) => REF_SLOPE * (S_CRANK - s);
/** Ahead of the wing the chine's edge bows up out of that plane, 10 cm at the most [P976: solved with its breadth, CHINE]. */
export const edgeRise = spline1([0, 0.165, 0.33, 0.585, 1.134, 1.5, 1.92, 2.5, 3.5, 4.5, 5.3, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15.2, LENGTH], [0, 0.009, 0.017, 0.027, 0.036, 0.0475, 0.0565, 0.062, 0.074, 0.096, 0.100, 0.096, 0.090, 0.087, 0.077, 0.068, 0.056, 0.043, 0.033, 0.018, 0, 0], "mono");
// [s, half-breadth, crown of the round body, keel], heights above the frame's level [P976: ahead of 6.2 m the side photograph;
// the keel from the low head-on photograph and from behind and the left; the half-breadths between 7 and 28 m are Kock's
// diameter and E: PHOTO]. The spine (CANOPY) stands on it.
export const BODY = [
  [0.000, 0.000, 0.311, 0.311], [0.429, 0.071, 0.390, 0.268], [1.031, 0.188, 0.512, 0.160], [1.669, 0.306, 0.632, 0.048], [2.329, 0.408, 0.744, -0.049],
  [3.030, 0.491, 0.835, -0.132], [3.401, 0.521, 0.867, -0.165], [4.559, 0.575, 0.941, -0.209], [5.349, 0.590, 0.953, -0.227], [6.180, 0.605, 0.952, -0.258],
  [8.33, 0.640, 0.945, -0.335], [10.1, 0.700, 0.985, -0.400], [12.65, 0.750, 1.000, -0.485], [15.2, 0.795, 0.990, -0.570], [17.7, 0.813, 0.930, -0.655],
  [21.5, 0.813, 0.800, -0.785], [24.0, 0.800, 0.670, -0.870], [26.1, 0.770, 0.540, -0.935], [27.9, 0.725, 0.400, -0.985], [28.7, 0.705, 0.310, -0.940],
  [29.5, 0.665, 0.190, -0.860], [30.1, 0.590, 0.090, -0.750], [30.65, 0.460, 0.000, -0.610], [31.2, 0.285, -0.080, -0.400], [31.6, 0.130, -0.130, -0.230], [LENGTH, 0.001, -0.150, -0.152],
];
const bodyF = [1, 2, 3].map((j) => spline1(BODY.map((r) => r[0]), BODY.map((r) => r[j]), "mono"));
const bodyCache = new Map();
/** The round body at station s: half-breadth, and its crown and keel from the chine plane. */
export const bodyAt = (s) => { const c0 = bodyCache.get(s); if (c0) return c0; if (bodyCache.size > 4096) bodyCache.clear(); const v = bodyAt0(s); bodyCache.set(s, v); return v; };
const bodyAt0 = (s0) => { const s = clamp(s0, 0, LENGTH), h = hRef(s); return { bw: Math.max(0, bodyF[0](s)), crown: Math.max(0, bodyF[1](s) - h), keel: Math.max(0, h - bodyF[2](s)) }; };

// The canopies and the spine behind them: [s, top above the wing plane, rho, m, k]. Across, the hump falls as
// sqrt(rho^2 + (m z)^2) - rho: round on top, then straight sides, which run out into the chines over a hollow of blend k. [P976]:
// the crown from the side photograph; the section at 4.85 m from the low head-on photograph's outline, both sides; from 9 to 27 m
// from points two photographs share: marks on the skin, and the red walkway line. It passes within 3 cm of all but three of
// 31 of them, 5 cm the middle error of the shape it had. Ahead it is cut down to the V windscreen's plane (COCKPITS.vee).
export const CANOPY = [
  [3.30, 1.340, 0.25, 1.42, 0.24], [4.20, 1.345, 0.25, 1.45, 0.32], [4.53, 1.376, 0.25, 1.45, 0.35], [4.92, 1.408, 0.25, 1.46, 0.37], [5.40, 1.416, 0.26, 1.43, 0.41],
  [6.20, 1.408, 0.26, 1.37, 0.46], [7.02, 1.370, 0.28, 1.29, 0.49], [7.93, 1.323, 0.30, 1.17, 0.50], [8.90, 1.275, 0.32, 1.06, 0.52], [10.40, 1.235, 0.34, 0.97, 0.49],
  [12.10, 1.187, 0.35, 0.97, 0.43], [14.00, 1.124, 0.36, 0.98, 0.37], [16.00, 1.045, 0.39, 1.07, 0.38], [17.50, 1.000, 0.48, 0.96, 0.32], [19.00, 0.940, 0.48, 1.05, 0.28],
  [20.80, 0.860, 0.47, 1.02, 0.26], [22.60, 0.780, 0.45, 0.97, 0.25], [24.50, 0.670, 0.41, 0.96, 0.26], [25.90, 0.590, 0.36, 1.05, 0.26], [27.70, 0.440, 0.33, 1.19, 0.26],
  [28.40, 0.390, 0.31, 1.25, 0.26], [29.20, 0.330, 0.29, 1.27, 0.26], [30.10, 0.215, 0.24, 1.29, 0.26], [31.20, 0.040, 0.13, 1.33, 0.26], [31.70, -0.070, 0.05, 1.43, 0.26],
];
const canF = [1, 2, 3, 4].map((j) => spline1(CANOPY.map((r) => r[0]), CANOPY.map((r) => r[j]), "mono")), CAN_END = CANOPY[CANOPY.length - 1][0];
const canCache = new Map();
export const canopyAt = (s) => { const c0 = canCache.get(s); if (c0) return c0; if (canCache.size > 4096) canCache.clear(); const v = s < CANOPY[0][0] || s > CAN_END ? null : { top: canF[0](Math.min(s, CAN_END)) - 0.10 * Math.max(0, s - CAN_END), rho: canF[1](Math.min(s, CAN_END)), m: canF[2](Math.min(s, CAN_END)), k: canF[3](Math.min(s, CAN_END)) }; canCache.set(s, v); return v; };
/** The cockpits [SRC: Merlin p. 9, 18: a V windscreen, aft-hinged clamshell canopies for the pilot and the RSO; P976 for the
 *  stations, corners and slopes]. The windscreen is two flat panes either side of a centre post: the hump is cut down to the
 *  plane h = h0 + rise (s - s0) - fall |z|, and between the panes the post stands 3 to 5 cm proud of them and rounds into the
 *  canopy's crown. Openings are given in plan, corners (s, |z|) on the upper skin. The stations of the windows' aft corners, the
 *  RSO's window and the canopies' seams are from the low photograph of the right side, canopies shut; the side photograph agrees
 *  with it to 5 cm, the head-on ones, which see them nearly end-on, to 15. Each canopy's foot is cut up aft on a slant. The RSO's
 *  aft end, where the photograph loses the seam, is read to 0.2 m at best [E]. */
export const COCKPITS = {
  vee: { s0: 3.61, s1: 4.75, rise: 0.50, fall: 1.20, h0: 0.915, post: { h0: 0.916, rise: 0.514, half: 0.012, side: 5, round: 0.06 } },
  windscreen: [[3.76, 0.034], [4.272, 0.036], [4.276, 0.261]],
  pilot: { canopy: { s0: 4.375, s1: 5.95, half: 0.53, poly: [[4.375, -0.5], [4.375, 0.43], [4.44, 0.50], [4.62, 0.523], [4.92, 0.530], [5.26, 0.518], [5.42, 0.442], [5.576, 0.368], [5.79, 0.262], [5.895, 0.158], [5.95, 0], [5.95, -0.5]] },
    window: { poly: [[4.410, 0.060], [4.707, 0.178], [4.823, 0.207], [5.130, 0.207], [5.120, 0.385], [4.836, 0.396], [4.716, 0.388], [4.435, 0.305]], r: 0.012 } },
  rso: { canopy: { s0: 6.02, s1: 7.85, half: 0.50, poly: [[6.02, -0.5], [6.02, 0.42], [6.06, 0.48], [6.143, 0.497], [6.77, 0.479], [7.16, 0.407], [7.40, 0.340], [7.58, 0.280], [7.76, 0.170], [7.85, 0], [7.85, -0.5]] },
    window: { poly: [[6.365, 0.200], [6.805, 0.167], [6.815, 0.333], [6.360, 0.366]], r: 0.03 } },
};
for (const k of ["pilot", "rso"]) { const w = COCKPITS[k].window, at = (j, f) => f(...w.poly.map((p) => p[j])); Object.assign(w, { s0: at(0, Math.min), s1: at(0, Math.max), z0: at(1, Math.min), z1: at(1, Math.max) }); }

// ---- Nacelles -------------------------------------------------------------------------------------------------------
// [P976]: the lip's circle in four photographs, the ejector's in three, the crown's line from three sides. The barrel's centre
// is at W.S. 170 and its greatest radius 36 in, as in [TMX2880 Table 3 p. 10, p. 3]; the cowl lip's radius is 74.62 cm [SRC:
// TMX3144 p. 2]. The spike's axis points 4.5 deg down and 3.4 deg in from the photographs' level (from the wing plane 3.4 deg
// down) [P976: the spikes' tips against the lips' centres; Moes02 p. 6 says canted down and in, not by how much]. It travels
// 0.862 lip radii = 64.3 cm (25.3 in) from full forward to full aft [SRC: CR163106; D], the "26 in" usually quoted.
export const NAC = {
  z: 170 * IN, h: 0.0, rMax: 36 * IN,
  lip: 17.51, rLip: 0.7462, exit: 29.00, rExit: 0.729,
  seam: 27.95,                                   // the ejector's joint with the barrel [P976]
  blowIn: { s0: DOORS.s[0], s1: DOORS.s[1] },              // the row of blow-in doors ahead of it [P976]
  spike: { tip: [15.07, -0.163, 4.027], through: [17.51, 0.020, 4.172] },   // [s, h, z] of its tip, forward, and a point on its axis
  spikeTip: 15.07, spikeTravel: 0.862 * 0.7462, spikeRMax: 0.606,
};
const NAC_LINE = [   // [s, h, z] of the centre
  [17.51, 0.020, 4.172], [19.0, -0.010, 4.240], [20.45, -0.015, 4.297], [21.9, 0.000, 4.325], [23.4, 0.030, 4.333], [24.7, 0.042, 4.336], [26.0, 0.028, 4.338], [27.0, 0.015, 4.340], [28.0, 0.002, 4.342], [29.0, -0.037, 4.343],
];
const nacL = [1, 2].map((j) => spline1(NAC_LINE.map((r) => r[0]), NAC_LINE.map((r) => r[j]), "mono"));
/** The nacelle's centre (z, h) at station s. */
export const nacCentre = (s0) => { const s = clamp(s0, NAC.lip, NAC.exit); return { z: nacL[1](s), h: nacL[0](s) }; };
/** A point of the spike's axis, d metres aft of its tip: [s, h, z]. */
export const spikeAxis = (d) => { const { tip: a, through: b } = NAC.spike, t = d / (b[0] - a[0]); return a.map((x, k) => x + (b[k] - x) * t); };
/** The nacelle's outer radius along its length [P976: the crown's line, with the lip's, the ejector's and the greatest radius]. */
export const NAC_PROFILE = [
  [NAC.lip, NAC.rLip], [NAC.lip + 0.25, 0.752], [18.3, 0.772], [19.0, 0.797], [20.45, 0.858], [21.9, 0.899], [23.4, NAC.rMax], [24.7, NAC.rMax], [26.0, 0.902], [27.0, 0.885], [NAC.seam, 0.848], [28.5, 0.796], [NAC.exit, NAC.rExit],
];
const nacF = spline1(NAC_PROFILE.map((r) => r[0]), NAC_PROFILE.map((r) => r[1]), "mono");
export const nacR = (s) => (s < NAC.lip - 1e-6 || s > NAC.exit + 1e-6 ? 0 : nacF(Math.min(Math.max(s, NAC.lip), NAC.exit)));

// ---- Elevons ----------------------------------------------------------------------------------------------------------
// Inboard (body to nacelle) and outboard (nacelle to the tip, which moves with it) on each side [P976: hinges and corners from
// behind and the left; the museum's hang about 25 deg down, taken out here]. `hinge`: its two ends [s, z]; `te`: the
// half-breadths of the ends at the trailing edge, for both ends are cut slantwise. Travel [SRC: Moes02 Table 1 p. 6]: inboard
// 20 deg trailing edge down, 35 up; outboard 35 down, 35 up.
export const ELEVONS = [
  { name: "In", hinge: [[29.33, 0.78], [28.98, 3.46]], te: [0.47, 2.74], down: 20 * DEG, up: 35 * DEG },
  { name: "Out", hinge: [[27.64, 5.24], [27.52, 8.60]], te: [5.61, 8.60], down: 35 * DEG, up: 35 * DEG },
];
for (const e of ELEVONS) { e.z0 = e.hinge[0][1]; e.z1 = e.hinge[1][1]; }
/** Station of an elevon's hinge line at half-breadth z. */
export const hingeS = (e, z) => { const [a, b] = e.hinge; return a[0] + (b[0] - a[0]) * (z - a[1]) / (b[1] - a[1]); };
/** Half-breadth of an elevon's inboard (k 0) or outboard (k 1) end at station s. */
export const endZ = (e, k, s) => { const h = e.hinge[k], t = e.te[k]; return h[1] + (t - h[1]) * (s - h[0]) / (teS(t) - h[0]); };

// ---- Vertical tails ---------------------------------------------------------------------------------------------------
// Each: a fixed stub on the nacelle and the all-moving rudder above it [SRC: Merlin p. 19-20]. The rudder's corners and the
// stub's [P976: six photographs, the rudders' own deflections on each day solved for], [s, h, z]; its chords and span are Kock's
// (4.512 and 2.387 m, 1.892 m) [SRC: Kock Table I], which were given to the solution. The cant comes out at 14.7 deg [TMX2880
// p. 2: about 15]. The stub's trailing edge is cut off below: from `heel` its lower edge runs forward and down to `toe`, and on
// ahead a hand's breadth clear of the ejector to `clear`. Travel +-20 deg [SRC: Moes02 Table 1 p. 6].
export const FIN = {
  LT: [26.87, 3.267, 3.504], TT: [29.24, 3.219, 3.511], LB: [25.02, 1.480, 3.974], TB: [29.51, 1.364, 3.998],
  heel: 1.155, toe: [28.95, 0.855], clear: [28.0, 0.900], travel: 20 * DEG,
  tc: 0.025,   // 2.5 % biconvex [SRC: Kock Table I]
  hinge: 0.375,   // the rudder's spindle, a fraction of its base chord [P976: 26.9 +/- 0.4 m]
};
/** The fin's edges at height h: { le, te: [s, z] }, straight through the rudder's corners and on down. */
export const finAt = (h) => { const L = (a, b) => { const t = (h - a[1]) / (b[1] - a[1]); return [a[0] + (b[0] - a[0]) * t, a[2] + (b[2] - a[2]) * t]; }; return { le: L(FIN.LB, FIN.LT), te: L(FIN.TB, FIN.TT) }; };

// ---- Landing gear ---------------------------------------------------------------------------------------------------
// Three wheels side by side on each main leg, two on the nose leg [P976: the wheels' feet in five photographs: the mains to
// 3 cm, the nose's station to 0.2 m]. The main axle falls at F.S. 936, within the wells' F.S. 914-954 [SRC: TMX2880 pp. 2-3].
// Tyres 27.5 x 7.5 and 25 x 6.75 in (core/src/sr71/mod.rs struts); silver, aluminium-filled rubber on the mains [E: PHOTO].
// The ground the wheels stand on is not the frame's level but 2.0 deg from it, nose down.
const GROUND = (s) => -1.779 - (s - 9.61) * 0.03494;
export const GEAR = {
  ground: GROUND, groundH: GROUND(S_CG),   // its height above the frame's level, at s and under the centre of gravity
  main: { s: 21.20, z: 2.556, tyreR: 0.349, tyreW: 0.190, wheels: 3, pitch: 0.293 },
  nose: { s: 9.61, tyreR: 0.318, tyreW: 0.171, wheels: 2, pitch: 0.193 },
};

// ---- How the whole is hung in the flight model's axes -------------------------------------------------------------------
// The core's body axes lie along the fuselage reference line, and the wing plane is 1.2 deg nose-down from that [SRC: Moes02
// p. 5; core/src/sr71/aero.rs]. The photographs' level is another line: their wing plane is 1.15 deg nose-UP from it, and the
// ground the wheels stand on 2.0 deg. So the drawn airframe, cockpit and all, is pitched nose-down about the centre of gravity
// by this much (index.js): 2.35 deg by the wing, 2.0 by the wheels standing level [P976]; the wheels' is used, so that all of
// them touch.
export const RIG_PITCH = Math.atan(0.03494);
