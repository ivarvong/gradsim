// The Cessna 172P's master lines, shared by every generator: the fuselage's outer mould line as a function, the
// wing's and the tail's placement, the openings cut in the skin. Frame B (x forward, y up, z right; metres; origin at
// the physics model's centre of gravity), with Cessna's own coordinates (fuselage station FS, butt line BL, waterline
// WL, inches) as the way dimensions are written down: at(FS, BL, WL) -> B.
//
// SOURCES (dimensions and shapes; photographs as visual reference only, nothing traced or imported):
//   [TCDS]  FAA Type Certificate Data Sheet 3A12 (models 172 through 172S): datum (front face of the firewall, FS 0),
//           control surface travels, propeller diameter (75 in max, McCauley 1C160/DTM7557), tyre sizes (6.00-6 mains,
//           5.00-5 nose), levelling means.
//   [POH]   Cessna 172P Pilot's Operating Handbook (1981..86), section 1 three-view and descriptive data: span 36 ft
//           1 in, length 26 ft 11 in, height 8 ft 9.5 in, tailplane span 11 ft 4 in, wheel track 8 ft 4.5 in, wheel
//           base 5 ft 5 in, wing area 174 sq ft, propeller ground clearance 11.75 in, wing incidence +1.5 deg at the
//           root and -1.5 at the tip, dihedral 1 deg 44 min; section 6 cabin dimensions (Figure 6-4) and the loading
//           arrangement's stations (front seats FS 34..46, rear seat FS 73, baggage FS 82..108 and 108..142).
//   [NACA]  NACA Report 460 / 824: the 2412 section's equations (kernel.js naca4), public domain.
//   [GEOM]  web/aircraft/c172-geometry.js: the numbers this repository already derived from the above (each tagged
//           there Q quoted / S scaled off the three-view / M measured on a simulator model / E estimated) and that the
//           pilot's sight picture, the camera and the physics model's lever arms depend on. Kept as they are.
//   [E]     estimated here from the three-view and from photographs of 172N/P airframes, to be refined by eye.
import { IN, DEG, clamp, mix, smooth, spline1, naca4, arcParam, sdAll } from "../geom/kernel.js";
import { REF_FS, REF_WL, SECTIONS as GEOM_SECTIONS, THRUST_WL, PROP_FS, SPINNER_TIP_FS, PROP_DIAMETER_IN, WING_STATION, GEAR_BODY, TAIL_WL, FIN_TIP_WL,
  EYE, SCREEN, PANEL, GLARE, CABIN } from "../../../../aircraft/c172-geometry.js";

export const X = (station) => (REF_FS - station) * IN;        // B x of a fuselage station
export const Y = (waterline) => (waterline - REF_WL) * IN;    // B y of a waterline
export const Z = (butt) => butt * IN;                         // B z of a butt line
export const at = (station, butt, waterline) => [X(station), Y(waterline), Z(butt)];
export const FS = (x) => REF_FS - x / IN, WL = (y) => y / IN + REF_WL, BL = (z) => z / IN;
/** A point of the page's body axes (x forward, y right, z down) in B. */
export const fromPage = (v) => [v[0], -v[2], v[1]];
export { IN, DEG };

// ---- Fuselage ------------------------------------------------------------------------------------------------------
/**
 * Sections: [FS, top WL, bottom WL, half breadth, WL of greatest breadth, exponent above it, exponent below it].
 * Each half of a section is a superellipse quadrant about the breadth line (so the sides are vertical there and the
 * crown and the belly are level on the centreline). Top, bottom and breadth are [GEOM]'s table (the cowl's deck line
 * and width are what the pilot sees over the glareshield); the breadth line and the two exponents are [E]: the cowl a
 * rounded box, the windscreen an arch over a square boot cowl, the cabin square below the sill with its sides leaning
 * in above, the tailcone an oval that narrows to the stinger.
 */
export const SECTIONS = [
  // FS     top    bot   half  breadth  eUp  eLow
  [-37.0,  11.2, -12.5, 14.0,  -1.0,   2.6, 2.8],
  [-31.0,  11.9, -15.5, 17.6,  -2.0,   3.0, 3.0],
  [-21.0,  12.8, -18.0, 19.6,  -2.5,   3.4, 3.4],
  [-9.0,   14.6, -19.5, 20.4,  -2.5,   3.8, 3.8],
  [0.0,    15.8, -20.0, 20.7,  -2.5,   4.0, 4.0],
  [7.0,    16.6, -20.5, 21.0,   0.0,   3.6, 4.2],
  [17.0,   26.2, -21.0, 21.3,   6.0,   2.6, 4.4],
  [27.0,   34.0, -21.5, 21.3,   4.0,   2.9, 4.6],
  [34.5,   39.0, -21.5, 21.3,   0.0,   3.6, 4.6],
  [44.0,   40.2, -21.5, 21.3,  -2.0,   4.0, 4.6],
  [56.0,   39.5, -21.3, 21.2,  -2.0,   4.0, 4.5],
  [70.0,   37.7, -21.0, 21.0,  -2.0,   4.0, 4.4],
  [90.0,   34.2, -18.5, 20.0,   0.0,   3.4, 4.0],
  [109.0,  24.0, -13.5, 17.5,   4.0,   2.8, 3.4],
  [133.0,  19.5,  -8.5, 13.5,   5.0,   2.6, 3.0],
  [172.0,  16.0,  -1.0,  9.0,   7.0,   2.5, 2.8],
  [209.0,  14.2,   3.2,  5.2,   9.0,   2.4, 2.6],
  // The tailcone ends at the rudder post (FS 230); aft of it the stinger (a moulded cap) under the rudder.
  [230.0,  13.5,   5.2,  3.3,   9.6,   2.3, 2.4],
  [242.0,  12.2,   7.4,  1.9,   9.9,   2.1, 2.2],
  [252.0,  10.8,   9.4,  0.45, 10.1,   2.0, 2.0],
];
void GEOM_SECTIONS;
/** Fuselage frames (bulkheads), FS: where the skins are riveted round the section. [E] from the type's structure as
 *  seen in photographs of bare airframes: firewall 0, door posts 17 and 65.3 [POH], baggage bulkheads 90 and 108, the
 *  tailcone's frames to the aft bulkhead at 230. */
export const FRAMES = [0, 8.1, 17, 27.6, 44, 65.3, 90, 108, 124, 142, 156, 172, 185.5, 209, 230.2];
export const NOSE_FS = -36.0, TAIL_FS = 252, FIREWALL_FS = 0;
/** The nose bowl's lip: ahead of FS -37 the section turns in through a quarter ellipse `depth` long to a front face
 *  inset `inset` from the body's outline. */
// r03: a 1.5 in roll read as a box's edge; the bowl's edge rolls over about 2.5 in in photographs of 172s [E]. The face
// stays at FS -38.7 (the spinner's place) and is domed forward (COWL.dome).
export const NOSE_LIP = { depth: 4.6, inset: 4.0 };
export const NOSE_FACE_FS = NOSE_FS - NOSE_LIP.depth;

const cols = [1, 2, 3, 4, 5, 6].map((j) => spline1(SECTIONS.map((r) => r[0]), SECTIONS.map((r) => r[j]), "mono"));
/** The section at a station (inches in, metres out): { top, bot, half, yb, eu, el } with y values in B. */
export function sectionAt(station) {
  const s = clamp(station, NOSE_FACE_FS, TAIL_FS);
  let [top, bot, half, br, eu, el] = cols.map((f) => f(Math.max(s, NOSE_FS)));
  if (s < NOSE_FS) {
    // The lip: every dimension drawn in towards the section's centre along a quarter ellipse.
    const t = (NOSE_FS - s) / NOSE_LIP.depth, k = NOSE_LIP.inset * (1 - Math.sqrt(Math.max(0, 1 - t * t)));
    top -= k; bot += k; half -= k;
  }
  return { top: Y(top), bot: Y(bot), half: Z(half), yb: Y(br), eu, el };
}
const quad = (sec, phi) => {
  // phi: 0 the crown, pi/2 the breadth line, pi the keel. Returns [y, z >= 0].
  const up = phi <= Math.PI / 2, b = up ? sec.top - sec.yb : sec.yb - sec.bot, e = up ? sec.eu : sec.el;
  const s = Math.abs(Math.sin(phi)), c = Math.abs(Math.cos(phi));
  const rho = Math.pow(Math.pow(s / sec.half, e) + Math.pow(c / b, e), -1 / e);
  return [sec.yb + (up ? 1 : -1) * rho * c, rho * s];
};
const girthCache = new Map();
function girthOf(x) {
  const key = Math.round(x * 1e6);
  let g = girthCache.get(key);
  // Evaluate the canonical micrometre station, independent of mesh generation order.
  if (!g) { const sec = sectionAt(FS(key / 1e6)); g = { sec, arc: arcParam((phi) => quad(sec, phi), 0, Math.PI, 192) }; if (girthCache.size > 40000) girthCache.clear(); girthCache.set(key, g); }
  return g;
}
/**
 * The fuselage's outer mould line: the point at B station x and girth fraction g in [-1, 1] (0 the crown's centreline,
 * +1 the keel's by the right side, -1 the keel's by the left side; |g| is the fraction of the half girth's arc length
 * from the crown, so rows of constant g are stringer-like lines and columns of constant x are frames).
 */
export function skin(x, g) {
  const G = girthOf(x), [y, z] = quad(G.sec, G.arc.at(Math.abs(g)));
  return [x, y, g < 0 ? -z : z];
}
/** Half girth (m) at x: the metres of skin per unit of g there. */
export const halfGirth = (x) => girthOf(x).arc.length;
/** The girth fraction g (>= 0) at which the skin at x is at height y on the side (the upper or the lower branch by
 *  `upper`), by bisection; and its inverse for a half breadth. */
export function gAtY(x, y, side = 1) {
  const G = girthOf(x), sec = G.sec;
  const yy = clamp(y, sec.bot, sec.top), up = yy >= sec.yb, b = up ? sec.top - sec.yb : sec.yb - sec.bot, e = up ? sec.eu : sec.el;
  // On the superellipse: |z / half|^e + |dy / b|^e = 1; the angle about the centre follows.
  const dy = Math.abs(yy - sec.yb), z = sec.half * Math.pow(Math.max(0, 1 - Math.pow(dy / b, e)), 1 / e);
  const phi = up ? Math.atan2(z, dy) : Math.PI - Math.atan2(z, dy);
  return side * G.arc.frac(phi);
}
/** The girth fraction at which the skin at x is z from the centreline, on the top (upper = true) or the belly. */
export function gAtZ(x, z, upper = true) {
  const G = girthOf(x), sec = G.sec, az = Math.min(Math.abs(z), sec.half), b = upper ? sec.top - sec.yb : sec.yb - sec.bot, e = upper ? sec.eu : sec.el;
  const dy = b * Math.pow(Math.max(0, 1 - Math.pow(az / sec.half, e)), 1 / e);
  const phi = upper ? Math.atan2(az, dy) : Math.PI - Math.atan2(az, dy);
  return (z < 0 ? -1 : 1) * G.arc.frac(phi);
}
/** The skin's height on the crown (upper) or keel at (x, z); null outside the breadth. */
export function skinY(x, z, upper = true) { const sec = sectionAt(FS(x)); if (Math.abs(z) >= sec.half) return null; return skin(x, gAtZ(x, z, upper))[1]; }
/** The skin's half breadth at (x, y). */
export function skinZ(x, y) { return Math.abs(skin(x, gAtY(x, y))[2]); }
/** The skin's outward unit normal at (x, g), by differences. */
export function skinNormal(x, g) {
  const e = 1e-3, a = skin(x + e, g), b = skin(x - e, g), c = skin(x, Math.min(1, g + e)), d = skin(x, Math.max(-1, g - e));
  const du = [a[0] - b[0], a[1] - b[1], a[2] - b[2]], dv = [c[0] - d[0], c[1] - d[1], c[2] - d[2]];
  const n = [du[1] * dv[2] - du[2] * dv[1], du[2] * dv[0] - du[0] * dv[2], du[0] * dv[1] - du[1] * dv[0]], l = Math.hypot(...n) || 1;
  return [-n[0] / l, -n[1] / l, -n[2] / l];   // dv x du with u = x (forward), v = g (crown, then down the right side): outward
}

// Shared section through the finished cabin wall, measured inward from the skin.
export const WALL = 0.016, GLASS_IN = 0.003, GLASS_T = 0.0032;

// ---- Openings in the fuselage skin (signed distances in metres on the side view or in plan; negative inside) --------
/**
 * The openings, each a function (p: point on the skin, B) -> signed distance (m, negative inside the opening). Side
 * openings exist on both sides unless `side` says which (z sign). Outlines are [GEOM]'s windows (POH Figure 6-4's sill
 * and head, the door posts) with corners rounded as the type's are ([E] radii).
 *   windscreen: one wrapped piece from the cowl deck to the wing, round to the front door posts.
 *   door: FS 28/33 (the post leans) to 65.3, sill WL -17 to the wing's underside (WL 30).  doorWindow: in the door.
 *   rearWindow (side), backWindow (the wrap-round rear glass), baggageDoor (left side only).
 */
const sideBox = (p, x0, x1, y0, y1, r, lean = 0, yRef = 0, topSlope = 0, backLean = 0) => {
  // x0 forward edge, x1 aft edge (B x: x0 > x1); the forward edge leans aft with height by `lean` (m per m).
  const y = p[1], x = p[0];
  return sdAll([x - (x0 - lean * Math.max(0, y - yRef)), (x1 - backLean * (y - yRef)) - x, y0 - y, y - (y1 + topSlope * (x0 - x))], r);
};
const POST_LEAN = (SCREEN.postHeadFS - SCREEN.postFootFS) / (SCREEN.headWL - SCREEN.footWL);   // the front door post: aft with height
export const OPENINGS = {
  door: { both: true, sd: (p) => sideBox(p, X(28.6), X(64.6), Y(-17.2), Y(29.8), 0.055, POST_LEAN, Y(14.2)) },
  doorWindow: { both: true, sd: (p) => sideBox(p, X(31.3), X(62.3), Y(13.2), Y(28.3), 0.06, POST_LEAN, Y(14.2)) },
  // The aft edge leans toward the wraparound pane. Its station is at
  // the sill, leaving a continuous post ahead of FS 91.5 at the head.
  rearWindow: { both: true, sd: (p) => sideBox(p, X(68.3), X(83.2), Y(13.6), Y(27.8), 0.06, 0, Y(13.6), -0.035, 0.50) },
  baggageDoor: { side: -1, sd: (p) => sideBox(p, X(91.5), X(106.5), Y(-9.5), Y(9.5), 0.04) },
  /** The windscreen: above the deck waterline, below the top edge, ahead of the posts. */
  windscreen: {
    centre: true,
    sd: (p) => {
      // Intersect the deck with the actual loft. Imposing an independent plan
      // curve as well raised the glass several inches at the shoulders.
      const st = FS(p[0]), u = Math.min(1, Math.abs(BL(p[2])) / SCREEN.postBL);
      const post = SCREEN.postFootFS + (WL(p[1]) - SCREEN.footWL) * POST_LEAN;
      const baseY = Y(SCREEN.baseWL - (SCREEN.baseWL - SCREEN.footWL) * u ** 2.5);
      return sdAll([(SCREEN.baseFS - st) * IN, baseY - p[1], p[1] - Y(SCREEN.topWL), (st - (post - 1)) * IN], 0.028);
    },
  },
  /** The rear window: the wrap-round glass behind the rear seats, from the cabin top's trailing edge down the tailcone's
   *  crown, across the centreline. */
  backWindow: {
    centre: true,
    sd: (p) => { const st = FS(p[0]), b = Math.abs(BL(p[2])); return sdAll([(91.5 - st) * IN, (st - 111) * IN, (b - (16.5 - (st - 91.5) * 0.12)) * IN, Y(21.5) - p[1]], 0.05); },
  },
};

// ---- The cowl's nose bowl ------------------------------------------------------------------------------------------
/**
 * The nose bowl's front face (at NOSE_FACE_FS, inside the lip) and its openings, as signed distances (m, negative
 * inside) in the face's plane: (z, y) of B. [E] from photographs of 172N/P cowls: a cooling inlet either side of the
 * spinner, the carburettor air filter's intake under it, the landing and taxi lamps side by side below that (the
 * 172P's dual cowl-mounted lamps), the hole the spinner's backplate turns in.
 */
const sdBox2 = (z, y, c, h, r) => { const qz = Math.abs(z - c[0]) - h[0] + r, qy = Math.abs(y - c[1]) - h[1] + r; return Math.min(Math.max(qz, qy), 0) + Math.hypot(Math.max(qz, 0), Math.max(qy, 0)) - r; };
export const COWL = {
  faceX: X(NOSE_FACE_FS),
  /** The face's crown: forward of faceX by dome(u) at the fraction u of the way from the thrust line to the lip
   *  (zero slope at the lip, so it meets the lip's quarter ellipse smoothly). */
  domeDepth: 0.055, dome(u) { return this.domeDepth * Math.pow(Math.max(0, 1 - u * u), 1.15); },   // r20: at ^1.5 the outer face went flat and read as a moulded pad under the spinner
  shaftHole: { c: [0, Y(THRUST_WL)], r: 5.25 * IN },
  // r04: rounded rectangles read as windows; the type's inlets are rounded and their inboard edges follow the spinner
  // (an arc concentric with the shaft, `hug` from its axis) [E, photographs].
  inlets: [-1, 1].map((s) => ({ c: [s * 8.75 * IN, Y(THRUST_WL + 0.9)], half: [3.0 * IN, 3.2 * IN], r: 2.1 * IN, hug: 6.4 * IN })),
  filter: { c: [0, Y(-4.4)], half: [3.7 * IN, 1.25 * IN], r: 0.7 * IN },
  lamps: [-1, 1].map((s) => ({ c: [s * 2.55 * IN, Y(-7.9)], r: 1.85 * IN })),
  /** Signed distance to the nearest opening at (z, y) of the face; `which` gets its name. */
  sd(z, y) {
    let d = Math.hypot(z - this.shaftHole.c[0], y - this.shaftHole.c[1]) - this.shaftHole.r;
    for (const i of this.inlets) d = Math.min(d, Math.max(sdBox2(z, y, i.c, i.half, i.r), i.hug - Math.hypot(z - this.shaftHole.c[0], y - this.shaftHole.c[1])));
    d = Math.min(d, sdBox2(z, y, this.filter.c, this.filter.half, this.filter.r));
    for (const l of this.lamps) d = Math.min(d, Math.hypot(z - l.c[0], y - l.c[1]) - l.r);
    return d;
  },
};

// ---- Wing ----------------------------------------------------------------------------------------------------------
/**
 * Planform [POH three-view, GEOM]: a constant 64 in chord from the root to wing station 100 (BL 100), tapering to
 * 44 in at the tip rib, BL 208 (the tip fairing carries the span to 216.5 in: 36 ft 1 in overall). The inboard
 * leading edge is unswept at FS 25.9; outboard the taper is shared [E]: 30 % at the leading edge. NACA 2412 throughout
 * [TCDS/POH], incidence +1.5 deg at the root to -1.5 at the tip rib (washout over the whole span), dihedral 1 deg 44 min.
 * Flap: BL 23 to 100, the aft 30 % of chord [E], single-slotted, 0..30 deg. Aileron: BL 100 to 208, the aft 25 % [E].
 */
export const WING = {
  rootBL: WING_STATION.rootBL, breakBL: 100, tipBL: 208, capBL: 216.5, leFS: WING_STATION.le, chordWL: WING_STATION.wl,
  rootChord: 64, tipChord: 44, leShare: 0.30, incRoot: 1.5 * DEG, incTip: -1.5 * DEG, dihedral: (1 + 44 / 60) * DEG,
  flap: { fromBL: 23.5, toBL: 100, chord: 0.30 }, aileron: { fromBL: 100, toBL: 208, chord: 0.25 },
  strut: WING_STATION.strut,
};
export const N2412 = naca4(0.02, 0.4, 0.12);
/** The wing section at span z (m from the centreline, either sign): { le: [x, y, z] leading edge, chord (m), inc (rad) }. */
export function wingAt(z) {
  const b = Math.abs(BL(z)), t = clamp((b - WING.breakBL) / (WING.tipBL - WING.breakBL), 0, 1.2);
  const chord = WING.rootChord + (WING.tipChord - WING.rootChord) * t;
  const leFS = WING.leFS + (WING.rootChord - WING.tipChord) * WING.leShare * t;
  const inc = mix(WING.incRoot, WING.incTip, clamp((b - WING.rootBL) / (WING.tipBL - WING.rootBL)));
  return { le: [X(leFS), Y(WING.chordWL) + Math.tan(WING.dihedral) * Math.max(0, b - WING.rootBL) * IN, z], chord: chord * IN, inc };
}
/** A point of the wing's surface: span z (m), section coordinates (cx, cy) in chords (cx aft of the leading edge along
 *  the chord line, cy up from it). */
export function wingXY(z, cx, cy) {
  const w = wingAt(z), c = Math.cos(w.inc), s = Math.sin(w.inc);
  return [w.le[0] - (cx * c + cy * s) * w.chord, w.le[1] + (cy * c - cx * s) * w.chord, z];
}
/** The wing's surface at span z and loop parameter w in [-1, 1] (kernel naca4().loop: -1 lower trailing edge, 0 the
 *  leading edge, +1 upper trailing edge). */
export function wingSurf(z, w) { const [cx, cy] = N2412.loop(w); return wingXY(z, cx, cy); }

// ---- Tail (placements; [GEOM] and [POH three-view]) ----------------------------------------------------------------
export const TAIL = {
  // Horizontal: span 11 ft 4 in [POH]; root chord 47 in at the centreline, tip 28 in [E, three-view]; the leading edge
  // sweeps, the hinge line is straight across. Chord plane WL 15.5 [GEOM]. Elevator: aft 42 % [E]; travel [TCDS] 28 up, 23 down.
  hSpan: 136, hRootChord: 47, hTipChord: 28, hRootLeFS: 198, hHingeFS: 225.5, hWL: TAIL_WL,
  // Fin: root at the tailcone's crown from FS 190 (its leading edge at the dorsal fillet) to the rudder post; tip WL
  // 65.5 [GEOM: gives 8 ft 9.5 in over the wheels]; swept 35 deg at the quarter chord [E, three-view].
  finTipWL: FIN_TIP_WL, finRootLeFS: 190, finRootChord: 58, finTipLeFS: 236, finTipChord: 28, rudderHingeRootFS: 229, rudderHingeTipFS: 250,
};

// ---- Propeller, gear, cabin references -----------------------------------------------------------------------------
export const PROP = { hub: at(PROP_FS, 0, THRUST_WL), radius: PROP_DIAMETER_IN * IN / 2, spinnerTip: at(SPINNER_TIP_FS, 0, THRUST_WL), spinnerRadius: 4.9 * IN, thrustY: Y(THRUST_WL) };
/** Wheels: the physics model's contact geometry [GEOM GEAR_BODY: page axes], as B points of the axle centres. */
export const GEAR = {
  mainR: GEAR_BODY.mainR, noseR: GEAR_BODY.noseR,
  mainAxle: (side) => [GEAR_BODY.main[0], -GEAR_BODY.main[2] + GEAR_BODY.mainR, side * GEAR_BODY.main[1]],
  noseAxle: [GEAR_BODY.nose[0], -GEAR_BODY.nose[2] + GEAR_BODY.noseR, 0],
  groundY: -GEAR_BODY.main[2],
};
export const EYE_B = fromPage(EYE);
export { SCREEN, PANEL, GLARE, CABIN, smooth };
