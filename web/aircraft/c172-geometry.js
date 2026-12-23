// The Cessna 172's geometry that the pilot's sight picture depends on, in one place and in true scale: where the eye
// is, and where the cowling, glareshield, panel, windscreen, door posts and wing are around it. The exterior mesh
// (layers/aircraft.js), the cabin mesh (aircraft/c172-cabin.js), the camera (camera.js) and the cabin's lighting
// (aircraft/c172-cockpit.js) all read these numbers; test/cockpit.test.mjs holds the eye-to-cowling geometry.
//
// Coordinates are Cessna's: fuselage station FS (inches aft of the lower front face of the firewall, the type's datum:
// FAA TCDS 3A12, "Data pertinent to models 172 thru 172Q"), waterline WL (inches up, on the axes of the levelled side
// view in the 172R Pilot's Operating Handbook, Figure 6-1, where the thrust line is at WL +4) and butt line BL (inches
// from the centreline, right positive). `fs`, `wl`, `bl` turn them into the page's body axes (x forward, y right,
// z down, metres from the physics model's centre of gravity).
//
// Where the airframe sits in the body axes. The physics model (core/src/c172) mixes sources for its lever arms, so
// the airframe is anchored where the model touches the world: the main wheels' contact points. The drawing's own axes have
// them 0.30 m behind and 1.20 m below the origin. The 172's main axle is at FS 58.2 (JSBSim c172p; 58.5 scaled off Figure 6-1),
// so FS 46.3 is at x = 0; the main tyres' lowest point is at WL -38.6 (scaled off Figure 6-1), so WL 8.6 is at z = 0.
// How those axes sit on the physics model's (4 cm further aft, 8 cm higher) is CORE_EYE below, and nowhere else.
// The same x places the model's nose wheel (FS -6.8, x = 1.35) and propeller hub (2.1 m) within 2 cm.
//
// Tags, as in the notes (lab_notebook .../cockpit/ref/DIMENSIONS.md): Q quoted from the document; S scaled off the
// cited drawing (+/- 1.5 in); M from a simulator model's geometry (FlightGear c172p, JSBSim c172p); E estimated here.

export const IN = 0.0254;
export const REF_FS = 46.3, REF_WL = 8.64;
export const fs = (station) => (REF_FS - station) * IN;
export const wl = (waterline) => (REF_WL - waterline) * IN;
export const bl = (butt) => butt * IN;
/** A point from (FS, BL, WL) in inches to body axes in metres. */
export const at = (station, butt, waterline) => [fs(station), bl(butt), wl(waterline)];

// ---- The eye ---------------------------------------------------------------------------------------------------

/**
 * The left seat's design eye position, inches.
 *   FS 46: the type's front-seat arm is +37 (+34 to +46: TCDS 3A12 p. 15; 37 is the handbook's loading default), which
 *     is the occupant's centre of gravity; a seated person's eye is about 9 in behind it (the eye is over the
 *     seat-back / cushion intersection, the body's centre of gravity ahead of that over the thighs). FlightGear's
 *     hand-set pilot view is at FS 48.2 (M). E, +/- 3 in.
 *   WL 26: floor at WL -11 (S) and 48 in of cabin height at the front seats (Q, POH Figure 6-4) put the headliner at
 *     WL 37; a 50th-percentile man's eye is 4.8 in under the top of his head (ANSUR 1988: sitting height less sitting
 *     eye height) and sits with 4 to 6 in of head room: WL 26 to 28. JSBSim's eye point is WL 25.4, FlightGear's
 *     26.4 (M). E, +/- 3 in: this is what `seatHeight` adjusts.
 *   BL -9.5: the FAA's cockpit vision survey places the eye "in line with the longitudinal axis of the control column"
 *     (FAA-CT-81-40, Figure 55); the attitude and heading indicators' column is at BL -8.7 in FlightGear's panel
 *     (M) and the control wheel's shaft under it; a seat centred in half of the 39.5 in cabin is at BL -9.9. +/- 1.5 in.
 */
export const EYE_STATION = { fs: 46, bl: -9.5, wl: 26 };
export const EYE = at(EYE_STATION.fs, EYE_STATION.bl, EYE_STATION.wl);
/** How far the main legs give under the aircraft's weight, m: 1.20 m under the core's origin unloaded, 1.121 m standing
 *  (test/eye-chain.test.mjs reads it from the flying core and from its springs). */
export const GEAR_SETTLE = 0.079;
/** The core's origin (its reference loading's centre of mass, core/src/c172/mass.rs), by fuselage station: 1.7 in ahead of REF_FS.
 *  Read from the flying core at three fuel loads in test/eye-chain.test.mjs. */
export const CORE_FS = 44.587;
/**
 * The point the core calls the eye (core/src/c172/airframe.rs: JSBSim's EYEPOINT, 0.10 m ahead of and 0.29 m above its origin, on
 * the centreline), in the drawn airframe's axes. It is only a point of the airframe that both know: the drawn airframe is hung on the
 * physics by it. By station: the core's origin is at CORE_FS and the drawing's at REF_FS. By height: the drawing and a photograph
 * show the 172 standing, its tyres at WL -38.6 with the weight on them, so the drawn airframe rides GEAR_SETTLE above the core's origin.
 */
export const CORE_EYE = [(REF_FS - CORE_FS) * IN + 0.10, 0, -0.29 + GEAR_SETTLE];
/** The design eye relative to the core's eye, body axes: what the camera adds (camera.js viewCamera `seat`). */
export const SEAT = EYE.map((v, i) => v - CORE_EYE[i]);
/** The seat's height adjustment, metres either way (the 172's vertically adjustable seat cranks a few centimetres;
 *  its range is not published: CHOSEN). */
export const SEAT_TRAVEL = 0.03;

// ---- The fuselage's sections ------------------------------------------------------------------------------------

/**
 * Sections of the fuselage: [FS, top WL on the centreline, bottom WL, half width (in), superellipse exponent].
 * Top line: nose bowl WL 10 at FS -36, the cowl's deck rising evenly to WL 15.8 at the firewall and WL 16.6 at the
 * windscreen's base, FS 7 (S, within the drawing's 1.5 in; a deck falling away from the glass all the way, as the
 * photographs from the seat need: see GLARE), windscreen top FS 27 WL 34, cabin top WL 41.5 (all S, POH Figure 6-1). Width: the cowling is 41.4 in across at the firewall (M,
 * FlightGear); the cabin is 39.5 in inside at the window line (Q, Figure 6-4) under about an inch of door each side.
 * Bottom line: belly WL -20 at the firewall (S), floor WL -11 (S) over about 10 in of structure. The exponent squares
 * the section's shoulders: the cowl's top is 0.1 in lower at BL 8 and about 2.5 in lower at BL 18 than on the
 * centreline (M, FlightGear's cowling). Aft of the cabin the tailcone is APPROXIMATE (the three-view by eye).
 */
export const SECTIONS = [
  [-37.0, 9.5, -12.5, 14.0, 2.6],
  [-31.0, 11.0, -15.5, 17.6, 3.2],
  [-21.0, 12.8, -18.0, 19.6, 4.0],
  [-9.0, 14.6, -19.5, 20.4, 4.4],
  [0.0, 15.8, -20.0, 20.7, 4.6],
  [7.0, 16.6, -20.5, 21.0, 4.6],
  [17.0, 26.2, -21.0, 21.3, 4.2],
  [27.0, 34.0, -21.5, 21.3, 4.0],
  [34.5, 39.0, -21.5, 21.3, 4.0],
  [44.0, 41.5, -21.5, 21.3, 4.0],
  [70.0, 40.0, -21.0, 21.0, 4.0],
  [90.0, 35.0, -18.5, 20.0, 3.6],
  [109.0, 24.0, -13.5, 17.5, 3.0],
  [133.0, 19.5, -8.5, 13.5, 2.8],
  [172.0, 16.0, -1.0, 9.0, 2.6],
  [219.5, 13.8, 6.0, 5.0, 2.4],
  [259.0, 12.6, 10.4, 2.2, 2.2],
  [274.6, 12.0, 11.5, 0.6, 2.0],
];
export const FIREWALL_FS = 0, SCREEN_BASE_FS = 7;

/** The section at a station, as the mesh is lofted (layers/aircraft.js uses this function). Inches. */
export function sectionAt(station) {
  const S = SECTIONS;
  if (station <= S[0][0]) return S[0].slice();
  for (let k = 0; k + 1 < S.length; k++) {
    const a = S[k], b = S[k + 1];
    if (station <= b[0]) {
      const h = b[0] - a[0], t = (station - a[0]) / h, t2 = t * t, t3 = t2 * t;
      return a.map((v, j) => (j === 0 ? station
        : (2 * t3 - 3 * t2 + 1) * v + (t3 - 2 * t2 + t) * h * SLOPES[k][j] + (-2 * t3 + 3 * t2) * b[j] + (t3 - t2) * h * SLOPES[k + 1][j]));
    }
  }
  return S.at(-1).slice();
}
/** The loft between the table's rows: a monotone cubic (Fritsch and Carlson 1980) through each column, so the skin
 *  has no step at a row and no overshoot between rows. SLOPES[row][column] is the column's slope per inch there. */
const SLOPES = (() => {
  const S = SECTIONS, n = S.length, out = S.map(() => [0, 0, 0, 0, 0]);
  for (let j = 1; j < 5; j++) {
    const d = []; for (let k = 0; k + 1 < n; k++) d.push((S[k + 1][j] - S[k][j]) / (S[k + 1][0] - S[k][0]));
    const m = S.map((_, k) => (k === 0 ? d[0] : k === n - 1 ? d[n - 2] : d[k - 1] * d[k] <= 0 ? 0 : (d[k - 1] + d[k]) / 2));
    for (let k = 0; k + 1 < n; k++) {
      if (d[k] === 0) { m[k] = 0; m[k + 1] = 0; continue; }
      const a = m[k] / d[k], b = m[k + 1] / d[k], r = a * a + b * b;
      if (r > 9) { const t = 3 / Math.sqrt(r); m[k] = t * a * d[k]; m[k + 1] = t * b * d[k]; }
    }
    for (let k = 0; k < n; k++) out[k][j] = m[k];
  }
  return out;
})();
/** The skin's upper surface: WL at (FS, BL), or null outside the section's width. */
export function topWL(station, butt) {
  const [, top, bot, hw, e] = sectionAt(station);
  const u = Math.abs(butt) / hw;
  if (u >= 1) return null;
  return (top + bot) / 2 + (top - bot) / 2 * Math.pow(1 - Math.pow(u, e), 1 / e);
}

// ---- Propeller, wing, gear --------------------------------------------------------------------------------------

/** Thrust line WL 4 (S); propeller plane FS -38.8 (S; JSBSim -37.7), 75 in diameter (Q, TCDS); spinner tip FS -52 (S). */
export const THRUST_WL = 4, PROP_FS = -38.3, SPINNER_TIP_FS = -51, PROP_DIAMETER_IN = 75;
/**
 * Wing: leading edge at FS 25.9 inboard (Q: the leading edge of the mean aerodynamic chord, POH Figure 6-1; the
 * leading edge is unswept), the chord line there at WL 36 (S), root chord 64 in (M), lower surface at the root about
 * WL 30 (S), dihedral 1 deg 44 min. Strut: fuselage FS 25.5, WL -15 (S) to the wing at FS 36, 100 in out (E).
 */
export const WING_STATION = { le: 25.9, wl: 36, chord: 64, lower: 30.5, rootBL: 20.5, strut: { foot: [25.5, 20.3, -15], head: [36, 100, 31.5] } };
/** Wheels, as the physics model has them (core/src/c172/airframe.rs gear: FS 58.2 and -6.8), unloaded: metres, the drawing's axes. */
export const GEAR_BODY = { main: [-0.30, 1.27, 1.20], nose: [1.35, 0, 1.20], mainR: 0.19, noseR: 0.16 };
/** The wheels as they are drawn, in the drawn airframe's axes: standing. The nose leg gives 0.108 m, 0.029 more than the main ones.
 *  In flight the real ones hang that much lower; that is not drawn. */
export const GEAR_DRAWN = { ...GEAR_BODY, nose: [1.35, 0, 1.171] };
/** Horizontal tail's chord plane (on the tailcone's top) and the fin's tip, WL (APPROXIMATE; the tip gives the
 *  type's 8 ft 9.5 in over the wheels). */
export const TAIL_WL = 15.5, FIN_TIP_WL = 65.5;

// ---- Panel, glareshield, windscreen ----------------------------------------------------------------------------

/**
 * Instrument panel: its face at FS 16.5 at mid height (Q + E: POH Figure 6-4 dimensions the forward cabin station
 * 48 3/4 in ahead of FS 65.3), leaning its top 6 degrees forward of vertical (E from photographs), from under the
 * glareshield (WL 14.6) down to WL -5.5, the width of the cabin.
 */
export const PANEL = { fs: 16.5, topWL: 14.6, bottomWL: -5.5, lean: 6 * Math.PI / 180, midWL: 6, halfWidth: 19.9 };
/** The second row of instruments, WL: the view is framed to hold it (camera.js cockpitFocal, cockpitBoresight). */
export const PANEL_ROW2_WL = 7.35;
/** The panel face's station at a waterline (it leans: lower is further aft). */
export const panelFS = (waterline) => PANEL.fs + (PANEL.midWL - waterline) * Math.tan(PANEL.lean);
/**
 * Glareshield: a padded shelf from the windscreen's base back over the panel, its lip 3.5 in aft of the panel's face
 * (FS 20: M, FlightGear's glareshield), drooping towards the cabin's sides as the panel's corners do. Its heights are
 * set by three observations that agree. The lip is 20 degrees below the eye in FlightGear's model (M) and 21 to 24 in
 * the FAA's binocular photograph of a 172 (FAA-CT-81-40 Figure 55): WL 16.5 at FS 20 from an eye at FS 46, WL 26. In a
 * photograph from the left seat in level cruise (Wikimedia Commons, "Cessna 172 cockpit view in flight", ref/05) the
 * cowl's deck stands above the glareshield's far edge by 0.22 of that edge's depth below the horizon: with the deck
 * 11 degrees down, the edge is 14 down, WL 16.3 at the windscreen's base. So the shelf is nearly level, and it meets
 * the glass where the glass meets the cowl's deck (WL 16.6): the deck must fall away from there to the nose bowl for
 * any of it to show over the shelf (a deck that rose to the glass would hide itself, and the eye would look in under
 * the skin), and its crown near the nose bowl is the cut-off.
 */
export const GLARE = { lipFS: 20, lipWL: 16.5, baseWL: 16.3, roll: 1.0, droopFrom: 13, droop: 4.5, halfWidth: 19.9 };
/** The magnetic compass on the glareshield's crown: its case's centre and half extents along FS, BL, WL (inches). */
export const COMPASS = { fs: 13.5, bl: 0, wl: GLARE.baseWL + 2.0, half: [1.3, 1.45, 1.15] };
/** The glareshield's top surface: WL at (FS, BL). */
export function glareWL(station, butt) {
  const b = Math.abs(butt), d = b > GLARE.droopFrom ? Math.pow((b - GLARE.droopFrom) / (GLARE.halfWidth - GLARE.droopFrom), 2) * GLARE.droop : 0;
  const base = screenBaseFS(butt), t = Math.max(0, Math.min(1, (GLARE.lipFS - station) / Math.max(1e-6, GLARE.lipFS - base)));
  return GLARE.lipWL + (GLARE.baseWL - GLARE.lipWL) * t - d;
}
/**
 * Windscreen: one piece, wrapped round to the front door posts. Its base runs from FS 7, WL 16.6 on the centreline (S)
 * round the cowl deck's corners to the posts at FS 28, BL 20.3 (M: FlightGear's door edge; the door opening is 37 in
 * wide at the bottom and 32 at the top ahead of the rear post at FS 65.3: Q, Figure 6-4), and its top edge from FS 27,
 * WL 34 (S) to the posts' heads at FS 33. In plan both edges are superellipses (exponent 2.6: E from photographs).
 */
export const SCREEN = { baseFS: 7, baseWL: 16.6, topFS: 27, topWL: 34, postFootFS: 28, postHeadFS: 33, postBL: 20.3, headBL: 19.6, footWL: 14.2, headWL: 30.2, n: 2.6 };
/** The windscreen's base in plan: FS at a butt line. */
export function screenBaseFS(butt) {
  const u = Math.min(1, Math.abs(butt) / SCREEN.postBL);
  return SCREEN.postFootFS - (SCREEN.postFootFS - SCREEN.baseFS) * Math.pow(1 - Math.pow(u, SCREEN.n), 1 / SCREEN.n);
}
/** The windscreen as a surface: u in -1..1 round from the left post to the right, v 0 at the base to 1 at the top. */
export function screenPoint(u, v) {
  const a = u * Math.PI / 2, s = Math.sign(Math.sin(a)) * Math.pow(Math.abs(Math.sin(a)), 2 / SCREEN.n), c = Math.pow(Math.abs(Math.cos(a)), 2 / SCREEN.n);
  const drop = Math.pow(Math.abs(s), 2.5);
  const base = [SCREEN.postFootFS - (SCREEN.postFootFS - SCREEN.baseFS) * c, SCREEN.postBL * s, SCREEN.baseWL - (SCREEN.baseWL - SCREEN.footWL) * drop];
  const top = [SCREEN.postHeadFS - (SCREEN.postHeadFS - SCREEN.topFS) * c, SCREEN.headBL * s, SCREEN.topWL - (SCREEN.topWL - SCREEN.headWL) * drop];
  // A little crown between base and top, as the blown acrylic has.
  const bow = Math.sin(Math.PI * v) * 0.8 * c;
  return [base[0] + (top[0] - base[0]) * v - bow * 0.6, base[1] + (top[1] - base[1]) * v, base[2] + (top[2] - base[2]) * v + bow];
}
/** Cabin: floor WL -11 (S); headliner WL 37 at the front seats (Q + S); 39.5 in wide inside at the window line and
 *  34 in at the floor (Q); the doors' window sill WL 13 and head WL 28.5 (S); rear door post FS 65.3 (Q). */
export const CABIN = { floorWL: -11, headWL: 37, sillWL: 13, windowTopWL: 28.5, halfWidth: 19.75, floorHalfWidth: 17, rearPostFS: 65.3, aftFS: 108 };

// ---- The cut-off ------------------------------------------------------------------------------------------------

const RAD = Math.PI / 180;
/**
 * The over-the-nose cut-off: the angle below the eye's horizontal (the body's x-y plane through the eye), in degrees,
 * of the highest opaque thing ahead along azimuth `yawDeg` (right positive): the glareshield or the cowling. Also what
 * and where it is. `eye` in body axes. Marches the sight plane over the glareshield's top and the skin's top.
 */
export function cutoff(yawDeg = 0, eye = EYE) {
  const dx = Math.cos(yawDeg * RAD), dy = Math.sin(yawDeg * RAD);
  const eFS = REF_FS - eye[0] / IN, eBL = eye[1] / IN, eWL = REF_WL - eye[2] / IN;
  let best = { deg: 90, what: null, fs: null };
  for (let r = 10; r <= 110; r += 0.25) {
    const station = eFS - r * dx, butt = eBL + r * dy;
    let h = null, what = null;
    if (station <= GLARE.lipFS && station >= screenBaseFS(butt) && Math.abs(butt) <= GLARE.halfWidth) { h = glareWL(station, butt); what = "glareshield"; }
    else if (station < screenBaseFS(butt) && station >= SECTIONS[0][0]) {
      // Ahead of the windscreen's base: the cowl's deck, and beside the wrapped corners the skin under the glass.
      h = topWL(station, butt); what = "cowling";
      if (h !== null && station > SCREEN_BASE_FS) h = Math.min(h, screenPoint(Math.sign(butt) * Math.min(1, Math.abs(butt) / SCREEN.postBL), 0)[2]);
    }
    if (h === null) continue;
    const deg = Math.atan2(eWL - h, r) / RAD;
    if (deg < best.deg) best = { deg, what, fs: station };
  }
  return best;
}

// ---- What the cabin's lighting needs ----------------------------------------------------------------------------

const sub = (a, b) => a.map((x, i) => x - b[i]);
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
function window_(name, corners, towards, sunShare = 1) {
  const quad = corners.map((c) => at(...c));
  const n = cross(sub(quad[1], quad[0]), sub(quad[3], quad[0])), l = Math.hypot(...n);
  let normal = n.map((x) => x / l);
  const centre = quad.reduce((s, p) => s.map((x, i) => x + p[i] / 4), [0, 0, 0]);
  // The outward normal: away from the cabin's middle.
  const out = sub(centre, at(...towards));
  if (normal[0] * out[0] + normal[1] * out[1] + normal[2] * out[2] < 0) normal = normal.map((x) => -x);
  const area = 0.5 * (Math.hypot(...cross(sub(quad[1], quad[0]), sub(quad[2], quad[0]))) + Math.hypot(...cross(sub(quad[2], quad[0]), sub(quad[3], quad[0]))));
  return { name, quad, normal, area, sunShare };
}
const MID = [48, 0, 12];
/**
 * The glazing as flat quadrilaterals (corners in order: lower pair, then upper pair back the other way), for the
 * light that comes in: the windscreen's middle and its two wrapped corners, the door windows, the rear side windows
 * and the rear window (the last three APPROXIMATE).
 */
export const WINDOWS = [
  window_("windscreen", [[7.5, -13.5, 16.5], [7.5, 13.5, 16.5], [27.5, 12.5, 34], [27.5, -12.5, 34]], MID),
  window_("windscreen left", [[27.5, -20.2, 14.5], [10.5, -13.5, 16.4], [28, -12.5, 34], [32.5, -19.5, 30.2]], MID),
  window_("windscreen right", [[10.5, 13.5, 16.4], [27.5, 20.2, 14.5], [32.5, 19.5, 30.2], [28, 12.5, 34]], MID),
  window_("left door", [[62.5, -20.3, 13], [30.5, -20.3, 13], [35, -19.9, 28.5], [62.5, -19.9, 28.5]], MID),
  window_("right door", [[30.5, 20.3, 13], [62.5, 20.3, 13], [62.5, 19.9, 28.5], [35, 19.9, 28.5]], MID),
  window_("left rear", [[98, -19.4, 15], [68.5, -20.2, 13.5], [68.5, -19.8, 28], [90, -19.2, 27]], MID),
  window_("right rear", [[68.5, 20.2, 13.5], [98, 19.4, 15], [90, 19.2, 27], [68.5, 19.8, 28]], MID),
  window_("rear", [[112, -13, 22.5], [112, 13, 22.5], [92, 14, 34], [92, -14, 34]], MID),
];
/** What stops the Sun on its way to a window: the glareshield's shelf, and each wing's lower surface. */
export const GLARESHIELD_TOP = [[GLARE.lipFS, -19, GLARE.lipWL], [GLARE.lipFS, 19, GLARE.lipWL], [9, 14, GLARE.baseWL], [9, -14, GLARE.baseWL]].map((c) => at(...c));
export const BLOCKERS = [
  { name: "glareshield", quad: GLARESHIELD_TOP },
  { name: "left wing", quad: [[WING_STATION.le, -20.5, WING_STATION.lower], [WING_STATION.le + 64, -20.5, WING_STATION.lower], [WING_STATION.le + 60, -215, WING_STATION.lower + 6], [WING_STATION.le, -215, WING_STATION.lower + 6]].map((c) => at(...c)) },
  { name: "right wing", quad: [[WING_STATION.le + 64, 20.5, WING_STATION.lower], [WING_STATION.le, 20.5, WING_STATION.lower], [WING_STATION.le, 215, WING_STATION.lower + 6], [WING_STATION.le + 60, 215, WING_STATION.lower + 6]].map((c) => at(...c)) },
];
/**
 * Lamps. The panel flood: small lamps under the glareshield's lip (the 172's glareshield-mounted flood), each
 * `floodCd` candela at full: 0.12 cd puts 2 to 4 lux on the faces 0.2 m below, the order of an instrument flood
 * (ESTIMATE; SAE ARP1161's 1 to 10 lux for integrally lit panels). The dome lamp on the headliner: 8 cd (a 5 W bulb
 * behind a lens, ESTIMATE), about 20 lux on the pilot's lap.
 */
export const LAMPS = {
  flood: [[GLARE.lipFS + 0.4, -15, 15.0], [GLARE.lipFS + 0.4, -5, 15.0], [GLARE.lipFS + 0.4, 6, 15.0], [GLARE.lipFS + 0.4, 15, 15.0]].map((c) => at(...c)),
  floodCd: 0.12,
  dome: at(52, 0, 36.6), domeCd: 8,
};

// Common sweep in inches. The profile parameter runs from the windscreen
// to the lip (0..1), around the roll (1..2), then back under it (2..3).
const rho = 0.82;
const interpolate = (x, y, t) => x + (y - x) * t;
export const glareBase = (bl) => Math.min(screenBaseFS(bl) + 0.35, GLARE.lipFS - rho - 0.8);
const under = (bl) => panelFS(glareWL(GLARE.lipFS, bl) - 2) - 0.12;
// Sweep one cross section round the shoulders. Rotate the underside
// towards the centreline as the edge becomes vertical at the jamb.
const shoulder = 17.5, bend = GLARE.halfWidth - shoulder;
export function glareProfile(a, b) {
  const turn = Math.max(0, (Math.abs(a) - shoulder) / bend) * Math.PI / 2;
  const bl = turn ? Math.sign(a) * (shoulder + bend * Math.sin(turn)) : a;
  // The side returns recede into the panel instead of hanging out
  // over the outer instrument row at the full depth of the centre lip.
  const f1 = GLARE.lipFS - rho - 1.85 * (1 - Math.cos(turn));
  const f0 = Math.min(glareBase(bl), f1 - 0.8);
  const drop = 1.7 * (1 - Math.cos(turn));
  if (b <= 1) {
    const fs = interpolate(f0, f1, b);
    return [fs, bl, glareWL(fs, bl) - drop];
  }
  const arc = Math.min(1, b - 1) * Math.PI, back = Math.max(0, b - 2);
  const depth = rho * (1 - Math.cos(arc)) + 0.65 * back;
  const fs = interpolate(f1 + rho * Math.sin(arc), under(bl), back);
  return [fs, bl - Math.sign(a) * depth * Math.sin(turn) * 0.39,
    glareWL(f1, bl) - drop - depth * Math.cos(turn)];
}
