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
//   [NASA]  measured on real aircraft, public domain: NASA NTRS 20170001234 Figure 4 (laser scan of a 172M) and NASA
//           TP-1927 (NTRS 19820008195) Table I and Figure 1 (Langley's own 172, dimensioned three-view).
//   [NACA]  NACA Report 460 / 824: the 2412 section's equations (kernel.js naca4), public domain.
//   [GEOM]  web/aircraft/c172-geometry.js: the numbers this repository already derived from the above (each tagged
//           there Q quoted / S scaled off the three-view / M measured on a simulator model / E estimated) and that the
//           pilot's sight picture, the camera and the physics model's lever arms depend on. Kept as they are.
//   [E]     estimated here from the three-view and from photographs of 172N/P airframes, to be refined by eye.
import { IN, DEG, clamp, mix, smooth, spline1, naca4, arcParam, sdAll } from "../geom/kernel.js";
import { REF_FS, REF_WL, SECTIONS as GEOM_SECTIONS, THRUST_WL, PROP_FS, PROP_DIAMETER_IN, WING_STATION, GEAR_DRAWN,
  EYE, SCREEN, PANEL, GLARE, CABIN, TAIL } from "../../../../aircraft/c172-geometry.js";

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
 * in above, the tailcone an oval that narrows to the rudder post.
 * Aft of FS 44, [NASA]: two independent public-domain sources that agree to about 1.5 in. (1) A laser scan of a real
 * 172M, side view (NASA NTRS 20170001234, Figure 4): the belly from FS 65 to the rudder post is one straight line
 * (0.17 in rms). (2) NASA Langley's dimensioned three-view of its own 172 (NASA TP-1927, NTRS 19820008195, Figure 1),
 * whose water line and 8.20 m length give its axes and scale; the plan view gives the half breadths. The deck behind
 * the rear window is level at WL 21 to 22 as far as the rudder post. docs/c172-photogrammetry.md has the numbers.
 */
export const SECTIONS = [
  // FS     top    bot   half  breadth  eUp  eLow
  [-37.0,  11.2, -12.5, 14.0,  -1.0,   2.6, 2.8],
  [-31.0,  11.9, -15.5, 17.6,  -2.0,   3.0, 3.0],
  [-21.0,  12.8, -18.0, 19.6,  -2.5,   3.4, 3.4],
  [-9.0,   14.6, -19.5, 20.4,  -2.5,   3.8, 3.8],
  [0.0,    15.8, -20.0, 20.7,  -2.5,   4.0, 4.0],
  // The windscreen bulges ahead of a straight line from its base to the wing [NASA three-view: WL 24.2 at FS 11, 28 at FS 16].
  [7.0,    16.6, -20.5, 21.0,   0.0,   3.6, 4.2],
  [8.9,    20.6, -20.6, 21.0,   1.5,   3.2, 4.2],
  [11.0,   23.9, -20.7, 21.1,   3.0,   2.9, 4.3],
  [16.5,   28.0, -21.0, 21.3,   5.5,   2.7, 4.4],
  [22.0,   30.7, -21.3, 21.3,   5.0,   2.75, 4.5],
  [27.0,   32.6, -21.5, 21.3,   4.0,   2.9, 4.6],
  [34.5,   36.0, -21.5, 21.3,   0.0,   3.6, 4.6],
  // The roof [NASA scan: 36.9 at FS 38, 34.7 at 63, 31.9 at 83; JA4081's photograph: 36.4 to 37.7].
  [44.0,   36.9, -20.3, 21.3,  -2.0,   4.0, 4.6],
  // From here aft [NASA]: see the note above the table.
  [56.0,   36.5, -18.3, 21.3,  -1.0,   4.0, 4.5],
  [70.0,   34.4, -16.2, 21.4,   0.0,   4.0, 4.4],
  [83.0,   31.9, -14.3, 21.4,   1.0,   3.8, 4.2],
  [90.0,   29.8, -13.2, 21.3,   2.0,   3.5, 4.0],
  [97.0,   27.6, -12.2, 21.0,   3.0,   3.2, 3.8],
  [104.0,  24.6, -11.2, 20.1,   4.0,   3.0, 3.6],
  [111.0,  21.7, -10.1, 19.2,   5.0,   2.8, 3.4],
  [125.0,  21.4,  -8.1, 17.3,   6.2,   2.7, 3.2],
  [142.0,  21.3,  -5.6, 15.0,   7.6,   2.6, 3.0],
  [172.0,  21.1,  -1.1, 11.0,  10.0,   2.5, 2.8],
  [209.0,  20.9,   4.4,  6.0,  12.6,   2.4, 2.6],
  // The tailcone ends at the rudder post's bulkhead; the rudder runs down behind it to the belly line.
  [229.5,  20.7,   7.4,  3.3,  14.0,   2.4, 2.5],
];
void GEOM_SECTIONS;
/** Fuselage frames (bulkheads), FS: where the skins are riveted round the section. [E] from the type's structure as
 *  seen in photographs of bare airframes: firewall 0, door posts 17 and 65.3 [POH], baggage bulkheads 90 and 108, the
 *  tailcone's frames to the aft bulkhead at 230. */
export const FRAMES = [0, 8.1, 17, 27.6, 44, 65.3, 90, 108, 124, 142, 156, 172, 185.5, 209, 228.7];
export const NOSE_FS = -34.2, TAIL_FS = 229.5, FIREWALL_FS = 0;
/** The nose bowl's lip: ahead of FS -37 the section turns in through a quarter ellipse `depth` long to a front face
 *  inset `inset` from the body's outline. */
// r03: a 1.5 in roll read as a box's edge; the bowl's edge rolls over about 2.5 in in photographs of 172s [E]. The face
// stands at FS -38.8 [NASA three-view and scan: the bowl's front at -37 to -39] and is domed forward (COWL.dome).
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
/** The nose bowl leans: below the spinner the chin falls away aft. Metres to move a point of the loft aft, from the
 *  laser scan and the three-view [NASA] (chin at FS -35.7 at WL -6, -34 at WL -10, -31 at WL -13.5). The loft's own
 *  stations stay upright, so the panel lines and the openings are laid out as before. */
export const noseLean = (x, y) => {
  const d = Math.max(0, Y(THRUST_WL - 1) - y), toe = 9 * IN;   // eases in over 9 in: a curve, no crease
  return 0.60 * (d < toe ? d * d / (2 * toe) : d - toe / 2) * smooth(X(-21), X(-36), x);
};
const girthCache = new Map();
/** Let go of the sections worked out so far (70 MB after a full build). They are only for speed: any is worked out again when asked for. */
export const forgetSections = () => { girthCache.clear(); lastKey = NaN; last = null; };
// A full build asks for some 50,000 sections, 193 points round each: the angles and their sines are the same every time,
// so they are worked out once, and the powers are taken through logarithms. The result is quad's and geom/kernel.js
// arcParam's to 1e-12 (test/startup.test.mjs).
const ARC = 192, PHI = Float64Array.from({ length: ARC + 1 }, (_, k) => Math.PI * k / ARC);
const SIN = PHI.map((p) => Math.abs(Math.sin(p))), COS = PHI.map((p) => Math.abs(Math.cos(p))), LS = SIN.map(Math.log), LC = COS.map(Math.log);
export function sectionArc(sec) {
  const L = new Float64Array(ARC + 1), { yb, half, eu, el } = sec, bu = sec.top - yb, bl = yb - sec.bot;
  const hs = Math.log(half), hu = Math.log(bu), hl = Math.log(bl);
  let y0 = 0, z0 = 0;
  for (let k = 0; k <= ARC; k++) {
    const up = k <= ARC / 2, e = up ? eu : el, s = SIN[k], c = COS[k];
    const rho = Math.exp(-Math.log(Math.exp(e * (LS[k] - hs)) + Math.exp(e * (LC[k] - (up ? hu : hl)))) / e);
    const y = yb + (up ? 1 : -1) * rho * c, z = rho * s;
    if (k) L[k] = L[k - 1] + Math.hypot(y - y0, z - z0);
    y0 = y; z0 = z;
  }
  const length = L[ARC];
  return {
    length,
    at: (f) => { const q = clamp(f) * length; let a = 0, b = ARC; while (b - a > 1) { const m = (a + b) >> 1; if (L[m] <= q) a = m; else b = m; } const d = L[b] - L[a]; return PHI[a] + (PHI[b] - PHI[a]) * (d > 0 ? (q - L[a]) / d : 0); },
    frac: (tau) => { const x = clamp(tau / Math.PI) * ARC, a = Math.min(ARC - 1, Math.floor(x)); return (L[a] + (L[a + 1] - L[a]) * (x - a)) / (length || 1); },
  };
}
let lastKey = NaN, last = null;   // a surface is sampled a station at a time: the same section is asked for many times running
function girthOf(x) {
  const key = Math.round(x * 1e6);
  if (key === lastKey) return last;
  let g = girthCache.get(key);
  // Evaluate the canonical micrometre station, independent of mesh generation order.
  if (!g) { const sec = sectionAt(FS(key / 1e6)); g = { sec, arc: sectionArc(sec) }; if (girthCache.size > 40000) girthCache.clear(); girthCache.set(key, g); }
  lastKey = key; last = g;
  return g;
}
/**
 * The fuselage's outer mould line: the point at B station x and girth fraction g in [-1, 1] (0 the crown's centreline,
 * +1 the keel's by the right side, -1 the keel's by the left side; |g| is the fraction of the half girth's arc length
 * from the crown, so rows of constant g are stringer-like lines and columns of constant x are frames).
 */
export function skin(x, g) {
  const G = girthOf(x), [y, z] = quad(G.sec, G.arc.at(Math.abs(g)));
  return [x - noseLean(x, y), y, g < 0 ? -z : z];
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
  // The sill is at the cabin floor, WL -11.7: -12.1 in [NASA]'s three-view, -11.2 to -12.6 in its photograph of the open door
  // (NTRS 20160005895, Figure 25); head to sill is then the handbook's 40.5 in.
  door: { both: true, sd: (p) => sideBox(p, X(28.6), X(64.6), Y(-11.7), Y(28.9), 0.055, POST_LEAN, Y(14.2)) },
  doorWindow: { both: true, sd: (p) => sideBox(p, X(31.3), X(62.3), Y(13.2), Y(27.1), 0.06, POST_LEAN, Y(14.2)) },
  // [NASA] three-view: the lower aft corner is the furthest aft (FS 95.5), the edge leaning forward to FS 89.3 at the
  // head, parallel to the front edge of the wrap-round pane behind it, with the post between them.
  rearWindow: { both: true, sd: (p) => sideBox(p, X(67.6), X(95.8), Y(12.9), Y(25.6), 0.06, 0, Y(15.7), -0.035, -0.80) },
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
      // Its top edge runs under the wing's nose, so no glass stands where the wing passes through the mould line.
      const wing = wingXY(p[2], ...N2412.at(clamp((st - WING.leFS + 1) / WING.rootChord, 0, 0.3)).lower)[1] - 0.2 * IN;
      const k = 0.5 * IN, top = Y(SCREEN.topWL + 0.2), edge = Math.min(top, wing) - k * Math.log1p(Math.exp(-Math.abs(top - wing) / k));
      return sdAll([(SCREEN.baseFS - st) * IN, baseY - p[1], p[1] - edge, (st - (post - 1)) * IN], 0.028);
    },
  },
  /** The rear window: the wrap-round glass behind the rear seats, from the cabin top's trailing edge down the tailcone's
   *  crown, across the centreline. */
  backWindow: {
    centre: true,
    sd: (p) => {
      const st = FS(p[0]), front = 91.4 + Math.max(0, 28.2 - WL(p[1])) * 0.90, low = 17.6 + (st - 100.7) * 0.31;   // [NASA] three-view: its front edge down the side and its sill
      return sdAll([(front - st) * 0.74 * IN, (st - 110.4) * IN, (low - WL(p[1])) * IN, Y(18.8) - p[1]], 0.085);   // the last blunts the sharp lower corner
    },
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
 * leading edge is unswept at FS 25.9; outboard the leading edge takes 0.12 m of the taper's 0.50 m [NASA TP-1927 Fig. 1]. NACA 2412 throughout
 * [TCDS/POH], incidence +1.5 deg at the root to -1.5 at the tip rib (washout over the whole span), dihedral 1 deg 44 min.
 * Flap: BL 23 to 100, the aft 30 % of chord [E], single-slotted, 0..30 deg. Aileron: BL 100 to 208, the aft 25 % [E].
 */
export const WING = {
  rootBL: WING_STATION.rootBL, breakBL: 100, tipBL: 208, capBL: 216.5, leFS: WING_STATION.le, chordWL: WING_STATION.wl,
  rootChord: 64, tipChord: 44, leShare: 0.24, incRoot: 1.5 * DEG, incTip: -1.5 * DEG, dihedral: (1 + 44 / 60) * DEG,
  flap: { fromBL: 23.5, toBL: 100, chord: 0.30 }, aileron: { fromBL: 100, toBL: 208, chord: 0.25 },
  // The strut's head [NASA three-view, front and side], confirmed on the photograph of the scanned 172M to 2 in; the foot is [GEOM]'s.
  strut: { foot: WING_STATION.strut.foot, head: [32.4, 97, WING_STATION.strut.head[2]] },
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
export { TAIL };

// ---- Propeller, gear, cabin references -----------------------------------------------------------------------------
export const PROP = { hub: at(PROP_FS, 0, THRUST_WL), radius: PROP_DIAMETER_IN * IN / 2, spinnerTip: at(-53.3, 0, THRUST_WL)  /* [NASA]: scan -53.0, three-view -53.6 */, spinnerRadius: 4.9 * IN, thrustY: Y(THRUST_WL) };
/** Wheels: the physics model's contacts, standing [GEOM GEAR_DRAWN: page axes], as B points of the axle centres. */
export const GEAR = {
  mainR: GEAR_DRAWN.mainR, noseR: GEAR_DRAWN.noseR,
  mainAxle: (side) => [GEAR_DRAWN.main[0], -GEAR_DRAWN.main[2] + GEAR_DRAWN.mainR, side * GEAR_DRAWN.main[1]],
  noseAxle: [GEAR_DRAWN.nose[0], -GEAR_DRAWN.nose[2] + GEAR_DRAWN.noseR, 0],
  groundY: -GEAR_DRAWN.main[2],
};
export const EYE_B = fromPage(EYE);
export { SCREEN, PANEL, GLARE, CABIN, smooth };
