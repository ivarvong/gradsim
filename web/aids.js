// What a pilot sees of a runway's visual aids: markings, lights and the PAPI, decided from the baked
// FAA NASR data and the FAA's published standards. Pure functions; nothing here touches WebGL.
//
// Geometry is in a runway frame, in metres: `s` along the runway from the physical end of its first
// end (ends[0]) towards the second, `c` to the right of the centreline when facing along +s.
// Elements that belong to one runway end are first laid out in that end's own frame (x from its
// physical end in the landing direction, y to the landing pilot's right) and then mapped.
//
// Sources, cited where each number is used:
//   [M]  FAA AC 150/5340-1M Change 1, Standards for Airport Markings (12/23/2020).
//   [L]  FAA AC 150/5340-30J, Design and Installation Details for Airport Visual Aids (2/12/2018).
//   [P]  FAA AC 150/5345-28H, Precision Approach Path Indicator (PAPI) Systems (7/29/2019).
//   [N]  FAA NASR APT CSV record layout ("APT DATA LAYOUT.pdf" in the NASR zip) for what codes mean.
// Anything not taken from these is marked CHOSEN (a value inside a published range),
// APPROXIMATE (read off a drawing without a dimension) or CALIBRATED (set by eye for the renderer).
import { bearingAndDistance } from "./world.js";

export const FT = 0.3048;
const DEG = Math.PI / 180, ARCMIN = 1 / 60;

// ---- Parsing the baked NASR record into what the model needs -----------------------------------

/** NASR marking type -> the approach category whose marking scheme is painted ([M] Table 2-1). */
const CATEGORY = { PIR: "precision", NPI: "nonprecision", BSC: "visual", NRS: "numbers" };

/** "16" -> { number: "16", letter: null }; "9L" -> { number: "9", letter: "L" }; null if not a runway designator. */
export function parseDesignator(id) {
  const m = /^0?([1-9]|[1-2][0-9]|3[0-6])([LCR])?$/.exec(id ?? "");
  return m ? { number: m[1], letter: m[2] ?? null } : null;
}

/** "P4L" -> { boxes: 4, side: "left" }. Other VGSI codes are not PAPIs and give null. */
export function parsePapiCode(code) {
  const m = /^P([24])([LR])$/.exec(code ?? "");
  return m ? { boxes: Number(m[1]), side: m[2] === "L" ? "left" : "right" } : null;
}

/** A runway from world.json as a typed value. Codes the model cannot draw are listed in `notDrawn`. */
export function parseRunway(rw) {
  if (!rw || rw.ends?.length !== 2) throw new Error("a runway needs exactly two ends");
  const [a, b] = rw.ends;
  const { bearing, distance } = bearingAndDistance(a.lat, a.lon, b.lat, b.lon);
  const notDrawn = [];
  const note = (what, coded) => coded && notDrawn.push({ what, code: coded.code, meaning: coded.meaning });
  const edgeCode = rw.edge_lights?.code ?? null;
  if (edgeCode && !["HIGH", "MED", "LOW", "NONE"].includes(edgeCode)) note("edge lights", rw.edge_lights);
  const end = (e) => {
    const papi = parsePapiCode(e.vgsi?.code);
    if (e.vgsi && !papi && !["N", "NONE"].includes(e.vgsi.code)) note(`runway ${e.id} glide slope indicator`, e.vgsi);
    const alsCode = e.approach_lights?.code ?? null;
    if (alsCode && !["MALS", "MALSF", "MALSR", "NONE"].includes(alsCode)) note(`runway ${e.id} approach lights`, e.approach_lights);
    if (alsCode === "MALSR") notDrawn.push({ what: `runway ${e.id} runway alignment indicator lights (the R of MALSR)`, code: "MALSR", meaning: e.approach_lights.meaning });
    const category = CATEGORY[e.marking?.code] ?? null;
    if (e.marking && !category && e.marking.code !== "NONE") note(`runway ${e.id} markings`, e.marking);
    const ft = (v) => (v === null || v === undefined ? null : v * FT);
    return {
      id: e.id,
      designator: parseDesignator(e.id),
      elevation: ft(e.elevation_ft),
      thresholdElevation: ft(e.displaced_threshold ? e.displaced_threshold.elevation_ft : e.elevation_ft),
      category,
      threshold: (e.displaced_ft ?? 0) * FT,
      papi: papi && e.glide_path_angle && e.threshold_crossing_height_ft
        ? { ...papi, angle: e.glide_path_angle.degrees, tch: e.threshold_crossing_height_ft * FT } : null,
      approachLights: ["MALS", "MALSF", "MALSR"].includes(alsCode) ? alsCode : null,
      reil: e.reil?.code === "Y",
      centerlineLights: e.centerline_lights?.code === "Y",
      touchdownZoneLights: e.touchdown_zone_lights?.code === "Y",
    };
  };
  return {
    id: rw.id, bearing, length: distance, width: rw.width_ft * FT,
    edgeLights: ["HIGH", "MED", "LOW"].includes(edgeCode) ? edgeCode : null,
    origin: { lat: a.lat, lon: a.lon },
    ends: [end(a), end(b)],
    notDrawn,
  };
}

/** Map a point (x, y) in end `k`'s own frame to the runway frame (s, c). */
const toRunway = (rw, k, x, y) => (k === 0 ? [x, y] : [rw.length - x, -y]);

// ---- The PAPI -------------------------------------------------------------------------------------

/**
 * Light units of a PAPI, inboard first, in the runway frame. Each unit has its aiming angle in degrees (the
 * elevation above which it shows white and below which red) and its height in metres relative to the threshold.
 */
export function papiUnits(rw, k) {
  const e = rw.ends[k], other = rw.ends[1 - k], p = e.papi;
  if (!p) return [];
  // [L] 7.5.4.6 Table 7-2 (L-880, standard installation): unit nearest the runway 30' above the glide path,
  // then 10' above, 10' below, 30' below. Table 7-3 (L-881): 15' above, 15' below.
  // (Table 7-2's alternative 35'/15' setting for height group 4 aircraft on ILS runways is not used: NASR does not say.)
  const offsets = p.boxes === 4 ? [30, 10, -10, -30] : [15, -15];
  // [L] 7.5.4.3.1: D1 = TCH x cot(lowest on-course angle); the lowest on-course unit is the third (L-880)
  // or the outer (L-881) one. [L] 7.5.4.7.6 and Figure A-83 correct this for the runway's longitudinal gradient:
  // d = TCH / (tan(angle) - S) where the runway falls away from the threshold by S (and + S where it rises).
  // S here is the average gradient between the threshold and the far end from NASR elevations (APPROXIMATE:
  // the figure means the gradient between the threshold and the PAPI, which NASR does not give).
  const lowest = p.angle + (p.boxes === 4 ? -10 : -15) * ARCMIN;
  const fall = e.thresholdElevation !== null && other.elevation !== null ? (e.thresholdElevation - other.elevation) / (rw.length - e.threshold) : 0;
  const d = p.tch / (Math.tan(lowest * DEG) - fall);
  const along = e.threshold + d;
  // [L] 7.4.4.1 and 7.5.4.7.1: inboard unit 50 ft from the runway edge. 7.5.4.7.2: 20 to 30 ft between units, CHOSEN 25 ft.
  const side = p.side === "left" ? -1 : 1;
  return offsets.map((minutes, i) => {
    const [s, c] = toRunway(rw, k, along, side * (rw.width / 2 + 50 * FT + i * 25 * FT));
    // [L] 7.5.4.7.4 item 2: the units' horizontal plane is at the runway's elevation where the path meets it.
    return { s, c, aim: p.angle + minutes * ARCMIN, elevation: -fall * d };
  });
}

/** [P] 3.2.1 item 3: the red-to-white transition is within 3 minutes of arc at the beam centre. */
export const PAPI_TRANSITION_DEG = 3 * ARCMIN;

/** How white a unit aimed at `aimDeg` looks from `elevationDeg` above it: 0 red, 1 white, between in the transition band. */
export function papiWhiteness(aimDeg, elevationDeg) {
  const t = (elevationDeg - aimDeg) / PAPI_TRANSITION_DEG + 0.5;
  return t <= 0 ? 0 : t >= 1 ? 1 : t;
}

/** Elevation angle in degrees of a point `up` metres above and `across` metres away horizontally. */
export const elevationAngle = (up, across) => Math.atan2(up, across) / DEG;

/**
 * What a pilot sees of a PAPI from an eye at (s, c) in the runway frame, `height` metres above the landing
 * threshold. Returns the units inboard first, each "red", "white" or "transition".
 */
export function papiSignal(units, eye) {
  return units.map((u) => {
    const w = papiWhiteness(u.aim, elevationAngle(eye.height - u.elevation, Math.hypot(eye.s - u.s, eye.c - u.c)));
    return w === 0 ? "red" : w === 1 ? "white" : "transition";
  });
}

/**
 * The PAPI on a small screen. Seen from a mile out the four units, 25 ft apart, subtend about 14 minutes of arc each:
 * the eye resolves them easily (and their intensity makes each one a bright point), but a phone held at arm's length
 * maps that to under 2 pixels, so they merge and their colours cannot be read. The display keeps what the PAPI shows
 * and where: each unit's colour, their order, and the bar's centre where it truly projects. It only enforces a minimum
 * on-screen size and spacing, as intensity does for the eye. CHOSEN display minimums: 5 px discs 8 px apart
 * (CSS pixels), the smallest at which four coloured points stay separate and their colours readable on a phone.
 */
export const PAPI_DISPLAY = { diameter: 5, spacing: 8 };

/**
 * Screen positions for a PAPI's units from their true projections `points` ([{ x, y }], inboard first).
 * Returns [{ x, y, d }]: unchanged where the units are already far enough apart, otherwise spread along the line
 * through them, symmetrically about their centroid, to the minimum spacing.
 */
export function papiOnScreen(points, display = PAPI_DISPLAY) {
  const n = points.length;
  if (n === 0) return [];
  const cx = points.reduce((a, p) => a + p.x, 0) / n, cy = points.reduce((a, p) => a + p.y, 0) / n;
  const dx = points[n - 1].x - points[0].x, dy = points[n - 1].y - points[0].y, len = Math.hypot(dx, dy);
  const spacing = n > 1 ? len / (n - 1) : Infinity;
  if (spacing >= display.spacing) return points.map((p) => ({ x: p.x, y: p.y, d: display.diameter }));
  // A degenerate line (all units on one pixel) spreads horizontally, outboard to the right as for a left-side PAPI.
  const ux = len > 1e-9 ? dx / len : 1, uy = len > 1e-9 ? dy / len : 0;
  return points.map((_, i) => {
    const k = (i - (n - 1) / 2) * display.spacing;
    return { x: cx + ux * k, y: cy + uy * k, d: display.diameter };
  });
}

// ---- Runway designators ([M] 2.3 and Figure A-6) -------------------------------------------------

// Glyphs as convex polygons in feet: x across (0 at the left as the landing pilot reads it), y along
// (0 at the end nearest the threshold, 60 at the far end). [M] Figure A-6 note 2: 60 ft high, 20 ft wide,
// vertical strokes 5 ft, horizontal strokes 10 ft. Widths of 1 (7 ft), 4 (25 ft) and 7 (23 ft) are from
// [M] Painting Note No. 2. 6 and 9 are 63 ft with the 3-ft tip outside the 0-60 box ([M] 2.3.6, Rule of 69).
// Interior vertices are APPROXIMATE: traced from the figure, which dimensions only some of them.
const R = (x0, y0, x1, y1) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
const SIX = [R(0, 0, 20, 10), R(0, 10, 5, 48), R(15, 10, 20, 30), R(5, 23, 15, 30), [[0, 48], [5, 43], [20, 58], [20, 63], [15, 63]]];
export const GLYPHS = {
  0: { width: 20, polys: [R(0, 0, 5, 60), R(15, 0, 20, 60), R(5, 50, 15, 60), R(5, 0, 15, 10)] },
  1: { width: 7, polys: [R(2, 0, 7, 60), [[0, 50], [2, 50], [2, 60], [0, 58]]] },
  2: { width: 20, polys: [R(0, 50, 20, 60), R(0, 44, 5, 50), R(15, 30, 20, 50), [[0, 10], [5, 10], [20, 30], [15, 30]], R(0, 0, 20, 10)] },
  3: { width: 20, polys: [R(0, 50, 20, 60), R(0, 0, 20, 10), R(15, 10, 20, 50), R(6, 26, 15, 34)] },
  4: { width: 25, polys: [R(15, 0, 20, 60), R(0, 13, 25, 20), [[0, 20], [6, 20], [15, 50], [15, 60], [5, 60]]] },
  5: { width: 20, polys: [R(0, 50, 20, 60), R(0, 20, 5, 50), R(0, 20, 20, 28), R(15, 0, 20, 20), R(0, 0, 20, 10)] },
  6: { width: 20, polys: SIX },
  7: { width: 23, polys: [R(0, 50, 23, 60), [[2, 0], [8, 0], [23, 50], [17, 50]]] },
  8: { width: 20, polys: [R(0, 0, 5, 60), R(15, 0, 20, 60), R(5, 50, 15, 60), R(5, 26, 15, 33), R(5, 0, 15, 10)] },
  9: { width: 20, polys: SIX.map((p) => p.map(([x, y]) => [20 - x, 60 - y])) },
  L: { width: 20, polys: [R(0, 0, 5, 60), R(5, 0, 20, 10)] },
  R: { width: 20, polys: [R(0, 0, 5, 60), R(5, 50, 20, 60), R(15, 25, 20, 50), R(5, 25, 15, 35), [[15, 0], [20, 0], [13, 25], [8, 25]]] },
  C: { width: 20, polys: [R(0, 0, 5, 60), R(5, 50, 20, 60), R(5, 0, 20, 10), R(15, 46, 20, 50), R(15, 10, 20, 14)] },
};
// [M] Figure A-6 note 5: a lone "1" has a horizontal base to tell it from the centreline. Base size APPROXIMATE.
const LONE_ONE = { width: 15, polys: [R(0, 0, 15, 10), R(7, 10, 12, 60), [[5, 50], [7, 50], [7, 60], [5, 58]]] };

/**
 * The characters of a designator laid out in a box centred on the centreline ([M] Painting Note No. 2):
 * numerals 15 ft apart ([M] Figure A-6 note 3), except "11", whose numerals' left edges are 27 ft apart.
 * Returns { width (ft), chars: [{ char, x (ft from the box's left edge), glyph }] }.
 */
export function designatorBox(text) {
  if (text === "1") return { width: LONE_ONE.width, chars: [{ char: "1", x: 0, glyph: LONE_ONE }] };
  const chars = [];
  let x = 0;
  for (const [i, ch] of [...text].entries()) {
    const glyph = GLYPHS[ch];
    if (!glyph) throw new Error("no glyph for " + ch);
    if (i > 0) x += text === "11" ? 27 - GLYPHS[1].width : 15;
    chars.push({ char: ch, x, glyph });
    x += glyph.width;
  }
  return { width: x, chars };
}

// ---- Markings ([M] chapter 2) ---------------------------------------------------------------------

/** [M] Table 2-2: threshold stripes for standard widths; Painting Note No. 4 narrows the pattern on 75-ft runways. */
function thresholdStripeOffsets(widthFt) {
  const standard = { 60: 4, 75: 6, 100: 8, 150: 12, 200: 16 };
  const unit = widthFt === 75 ? 5.5 : 5.75;
  const out = [];
  // [M] 2.5.5: stripes and gaps of 5.75 ft, the innermost pair 11.5 ft apart; for other widths keep adding
  // stripes until the outermost would be closer than 4 ft to the edge, and never beyond 92 ft from the centreline.
  for (let k = 0; ; k++) {
    const inner = unit + 2 * unit * k, outer = inner + unit;
    const fits = standard[widthFt] ? 2 * (k + 1) <= standard[widthFt] : outer <= widthFt / 2 - 4 && outer <= 92;
    if (!fits) break;
    out.push([inner, outer]);
  }
  return out;
}

/** Touchdown zone bar groups ([M] 2.7, Figure A-1): bars per side, starting distance from the threshold in ft. */
const TDZ_GROUPS = [[3, 520], [2, 1520], [2, 2020], [1, 2520], [1, 3020]];

/** Markings painted for end `k`, as convex polygons in the runway frame. Kinds name the marking. */
function endMarkings(rw, k) {
  const e = rw.ends[k], other = rw.ends[1 - k];
  const out = [];
  const W = rw.width / FT;                                   // runway width in feet
  const t = e.threshold / FT;                               // landing threshold, ft from this end
  const between = (rw.length - e.threshold - other.threshold) / FT;   // distance between thresholds, ft
  const poly = (kind, pts) => out.push({ kind, end: e.id, points: pts.map(([x, y]) => toRunway(rw, k, x * FT, y * FT)) });
  const rect = (kind, x0, x1, y0, y1) => poly(kind, R(y0, x0, y1, x1).map(([y, x]) => [x, y]));
  if (!e.category) return { out, centrelineStart: null };

  const instrument = e.category === "precision" || e.category === "nonprecision";
  let base = t + 20;                                         // [M] Figure A-3: designator 20 ft from the threshold when there are no stripes
  if (t > 0) {
    // [M] 2.9.1: a 10-ft white bar across the runway at the displaced threshold, on the landing side.
    rect("threshold bar", t, t + 10, -W / 2, W / 2);
    // [M] Figure A-7: arrows on the centreline before the displaced threshold, 120 ft long with 80-ft gaps,
    // the last ending 100 ft before it; arrowheads 45 ft long; a row of arrowheads across the runway,
    // 4 on runways 100 ft or wider (3 under 100, 2 under 60) at W/4 spacing, W/8 from the edge.
    // Arrowhead width and the row's distance from the bar are APPROXIMATE.
    const head = (tipX, y) => {
      poly("displaced threshold arrow", [[tipX - 45, y - 7.5], [tipX - 45, y - 4.5], [tipX, y + 1.5], [tipX, y - 1.5]]);
      poly("displaced threshold arrow", [[tipX - 45, y + 4.5], [tipX - 45, y + 7.5], [tipX, y + 1.5], [tipX, y - 1.5]]);
    };
    for (let tip = t - 100; tip - 120 >= 0; tip -= 200) { rect("displaced threshold arrow", tip - 120, tip - 45, -0.75, 0.75); head(tip, 0); }
    const n = W >= 100 ? 4 : W >= 60 ? 3 : 2;
    for (let i = 0; i < n; i++) head(t - 5, -W / 2 + W / (2 * n) + (i * W) / n);
  }
  if (instrument) {
    // [M] 2.5.2: stripes start 20 ft from the threshold and are 150 ft long.
    for (const [inner, outer] of thresholdStripeOffsets(W)) {
      rect("threshold stripe", t + 20, t + 170, inner, outer);
      rect("threshold stripe", t + 20, t + 170, -outer, -inner);
    }
    base = t + 210;                                          // [M] Figure A-1: 20 + 150 + 40 ft to the bottom of the designator
  }
  // [M] Figure A-1: a letter sits nearest the threshold, 20 ft below the numbers.
  let top = base;
  if (e.designator) {
    const rows = e.designator.letter ? [e.designator.letter, e.designator.number] : [e.designator.number];
    for (const text of rows) {
      const box = designatorBox(text);
      for (const ch of box.chars) for (const p of ch.glyph.polys) poly("designator", p.map(([gx, gy]) => [top + gy, -box.width / 2 + ch.x + gx]));
      top += 60 + 20;
    }
    top -= 20;
  }
  // [M] 2.6: aiming point 1,020 ft from the threshold on precision runways, and on non-precision runways
  // 4,200 ft or longer. 150 ft long (100 ft under 4,200 ft between thresholds); 30 ft wide with inner sides
  // 72 ft apart on 150-ft runways, both scaled by width below that (Painting Note No. 5), spacing never under 30 ft.
  if (e.category === "precision" || (e.category === "nonprecision" && between >= 4200)) {
    const scale = Math.min(1, W / 150), len = between >= 4200 ? 150 : 100;
    const half = Math.max(72 * scale, W >= 75 ? 30 : 0) / 2, wide = 30 * scale;
    rect("aiming point", t + 1020, t + 1020 + len, half, half + wide);
    rect("aiming point", t + 1020, t + 1020 + len, -half - wide, -half);
  }
  // [M] 2.7: touchdown zone bars on precision runways: 75 ft long, 6 ft wide, 5 ft apart, inner sides 72 ft
  // apart, all scaled by width under 150 ft. Groups that would come within 900 ft of the midpoint between
  // thresholds are left out (2.7.3.1); with only this end precision the other end keeps 2,070 ft (Table 2-3 note 1).
  if (e.category === "precision") {
    const scale = Math.min(1, W / 150);
    const limit = other.category === "precision" ? between / 2 : between - 2070;
    for (const [bars, at] of TDZ_GROUPS) {
      if (at + 75 + 900 > limit) continue;
      for (let i = 0; i < bars; i++) {
        const y0 = (36 + i * 11) * scale, y1 = y0 + 6 * scale;
        rect("touchdown zone", t + at, t + at + 75, y0, y1);
        rect("touchdown zone", t + at, t + at + 75, -y1, -y0);
      }
    }
  }
  return { out, centrelineStart: top + 40 };                 // [M] Figure A-1: centreline begins 40 ft beyond the designator
}

/** Every marking on a runway, as convex polygons in the runway frame. */
export function runwayMarkings(rw) {
  const ends = [endMarkings(rw, 0), endMarkings(rw, 1)];
  const out = [...ends[0].out, ...ends[1].out];
  const cats = rw.ends.map((e) => e.category);
  if (cats.every((c) => !c)) return out;
  const W = rw.width / FT;
  // [M] 2.4.5: centreline 36 in wide on precision runways, 18 in non-precision, 12 in visual.
  const clWidth = cats.includes("precision") ? 3 : cats.includes("nonprecision") ? 1.5 : 1;
  // [M] 2.4.5: 120-ft stripes and 80-ft gaps from each end; the pattern is adjusted near the midpoint,
  // with stripes no shorter than 80 ft and gaps no shorter than 40 ft. The adjustment here is SIMPLIFIED:
  // full stripes from both ends, then one centred stripe if the remaining gap allows it.
  const a = (ends[0].centrelineStart ?? rw.ends[0].threshold / FT) * FT;
  const b = rw.length - (ends[1].centrelineStart ?? rw.ends[1].threshold / FT) * FT;
  const mid = (a + b) / 2, stripe = 120 * FT, gap = 80 * FT, min = 40 * FT;
  const strip = (s0, s1) => out.push({ kind: "centreline", end: null, points: R(-clWidth / 2 * FT, s0, clWidth / 2 * FT, s1).map(([c, s]) => [s, c]) });
  let lo = a, hi = b;
  for (; lo + stripe <= mid - min / 2; lo += stripe + gap) strip(lo, lo + stripe);
  for (; hi - stripe >= mid + min / 2; hi -= stripe + gap) strip(hi - stripe, hi);
  const g = hi - lo;                                           // unpainted length left in the middle
  const g2 = Math.min(gap, Math.max(min, (g - stripe) / 2)), m = g - 2 * g2;
  if (m >= 80 * FT) strip(lo + g2, lo + g2 + m);
  // [M] 2.8: edge stripes on precision runways, 3 ft wide on runways 100 ft or wider (18 in otherwise), full length.
  if (cats.includes("precision")) {
    const w = (W >= 100 ? 3 : 1.5) * FT;
    for (const side of [-1, 1]) {
      const c0 = side * rw.width / 2, c1 = c0 - side * w;
      out.push({ kind: "edge", end: null, points: [[0, Math.min(c0, c1)], [rw.length, Math.min(c0, c1)], [rw.length, Math.max(c0, c1)], [0, Math.max(c0, c1)]] });
    }
  }
  return out;
}

// ---- Lights ([L]) ---------------------------------------------------------------------------------

/**
 * Relative brightness of each kind of light, CALIBRATED by eye for the renderer (not photometric values).
 * Edge light intensity follows the NASR code: HIGH, MED, LOW.
 */
export const BRIGHTNESS = { HIGH: 1.0, MED: 0.55, LOW: 0.3, centreline: 0.8, touchdown: 0.8, approach: 1.2, flasher: 2.0, reil: 2.0, papi: 1.6 };

/**
 * Every steady or flashing light of a runway except the PAPI, in the runway frame. `seen.a` is the colour an
 * observer on the first end's side (s below the light) sees, `seen.b` the second end's side; null means dark
 * from that side. `flash` is null or { period, phase } in seconds.
 */
export function runwayLights(rw) {
  const out = [];
  const L = rw.length, W = rw.width;
  const instrument = (e) => e.category === "precision" || e.category === "nonprecision";
  // [L] 2.3.1.2.1: edge lights 2 to 10 ft outside the full-strength pavement; 10 ft recommended where jets
  // operate. CHOSEN: 10 ft on runways 100 ft or wider, 2 ft on narrower ones (NASR does not say who operates).
  const edgeOffset = W / 2 + (W >= 100 * FT ? 10 : 2) * FT;
  const add = (kind, s, c, a, b, brightness, flash = null) => out.push({ kind, s, c, seen: { a, b }, brightness, flash });
  // Place a light belonging to end k at (x, y) in that end's frame, visible towards that end's approach as
  // `approach` and towards the runway as `runway`.
  const fromEnd = (k, kind, x, y, approach, runway, brightness, flash) => {
    const [s, c] = toRunway(rw, k, x, y);
    if (k === 0) add(kind, s, c, approach, runway, brightness, flash); else add(kind, s, c, runway, approach, brightness, flash);
  };

  if (rw.edgeLights) {
    // [L] 2.3.1.2.1 item 4: spacing not over 200 ft, measured from the threshold/end lights.
    const n = Math.ceil(L / (200 * FT)), caution = Math.min(2000 * FT, L / 2), cautionLit = rw.edgeLights !== "LOW";
    // [L] 2.3.1.1.2: MIRL and HIRL show yellow towards an instrument approach in the last 2,000 ft or half the
    // runway, whichever is less. [L] 2.3.2.1.2 and 2.3.2.2.2 item 2: in a displaced area, red towards that
    // approach and yellow the other way (assumed usable for takeoff: NASR gives only declared distances).
    const colour = (inOwn, inOther, remaining, instrumentEnd) =>
      inOwn ? "red" : inOther ? "yellow" : cautionLit && instrumentEnd && remaining < caution ? "yellow" : "white";
    for (let i = 1; i < n; i++) {
      const s = (L * i) / n, inA = s < rw.ends[0].threshold, inB = L - s < rw.ends[1].threshold;
      const a = colour(inA, inB, L - s, instrument(rw.ends[0])), b = colour(inB, inA, s, instrument(rw.ends[1]));
      for (const side of [-1, 1]) add("edge", s, side * edgeOffset, a, b, BRIGHTNESS[rw.edgeLights]);
    }
  }

  rw.ends.forEach((e, k) => {
    const t = e.threshold;
    // [L] 2.3.2.2.1: threshold lights 2 to 10 ft before the threshold, CHOSEN 5 ft. Two groups; the outermost
    // light in line with the edge lights, the rest on 10-ft centres towards the centreline; four per group on
    // instrument runways with MIRL/HIRL, three on visual ones. Green outward, red towards the runway (2.3.2.1.1).
    const x = t - 5 * FT, per = instrument(e) && rw.edgeLights !== "LOW" ? 4 : 3;
    const lit = rw.edgeLights !== null;
    if (lit && t === 0) {
      for (const side of [-1, 1]) for (let i = 0; i < per; i++) fromEnd(k, "threshold", x, side * (edgeOffset - i * 10 * FT), "green", "red", BRIGHTNESS[rw.edgeLights]);
    } else if (lit) {
      // [L] 2.3.2.2.2: at a displaced threshold the groups sit outboard, innermost in line with the edge lights.
      for (const side of [-1, 1]) for (let i = 0; i < per; i++) fromEnd(k, "threshold", x, side * (edgeOffset + i * 10 * FT), "green", null, BRIGHTNESS[rw.edgeLights]);
      for (const side of [-1, 1]) for (let i = 0; i < per; i++) fromEnd(k, "runway end", -5 * FT, side * (edgeOffset - i * 10 * FT), null, "red", BRIGHTNESS[rw.edgeLights]);
    }
    if (e.approachLights) {
      // [L] 7.4.1 and Figure A-78 (MALSF; MALS and the MALS part of MALSR are assumed to share its layout):
      // a green bar across the threshold on 10-ft centres, then seven white bars of five lights on the
      // extended centreline every 200 ft from 200 to 1,400 ft, two 5-light wing bars at 1,000 ft starting
      // 28 ft beyond the centre bar. All face the approach. Light spacing within a bar (2.5 ft) is APPROXIMATE.
      // MALSF flashes the three outermost bars in sequence; the sequence rate is not in [L] and is CHOSEN (2 per second).
      for (let y = -edgeOffset; y <= edgeOffset + 1e-6; y += 10 * FT) {
        if (t > 0 || Math.abs(y) < edgeOffset - (per - 0.5) * 10 * FT) fromEnd(k, "threshold", x, y, "green", null, BRIGHTNESS.approach);
      }
      for (let bar = 1; bar <= 7; bar++) {
        const xb = t - bar * 200 * FT;
        for (let i = -2; i <= 2; i++) fromEnd(k, "approach", xb, i * 2.5 * FT, "white", null, BRIGHTNESS.approach);
        if (bar === 5) for (const side of [-1, 1]) for (let i = 0; i < 5; i++) fromEnd(k, "approach", xb, side * (5 + 28 + i * 2.5) * FT, "white", null, BRIGHTNESS.approach);
        if (e.approachLights === "MALSF" && bar >= 5) fromEnd(k, "approach flasher", xb, 0, "white", null, BRIGHTNESS.flasher, { period: 0.5, phase: (7 - bar) * 0.05 });
      }
    }
    if (e.reil) {
      // [L] 7.4.2: two flashing lights 40 ft outside the runway edges, in line with the threshold lights.
      // The flash rate is not in [L]; CHOSEN as 2 per second, both together.
      for (const side of [-1, 1]) fromEnd(k, "REIL", x, side * (W / 2 + 40 * FT), "white", null, BRIGHTNESS.reil, { period: 0.5, phase: 0 });
    }
    if (e.touchdownZoneLights) {
      // [L] 3.3.2 and Figure A-35: transverse bars of three lights facing the landing threshold, every 100 ft
      // from 100 ft to 3,000 ft (or half the runway under 6,000 ft); 5 ft apart, inner lights 72 ft apart.
      const last = L < 6000 * FT ? L / 2 : 3000 * FT;
      for (let d = 100 * FT; d <= last + 1e-6; d += 100 * FT) {
        for (const side of [-1, 1]) for (let i = 0; i < 3; i++) fromEnd(k, "touchdown zone", t + d, side * (36 + i * 5) * FT, "white", null, BRIGHTNESS.touchdown);
      }
    }
  });

  if (rw.ends.some((e) => e.centerlineLights)) {
    // [L] 3.3.1: every 50 ft. Colour as seen by a pilot rolling towards an end: red in the last 1,000 ft,
    // alternating red and white (starting with red) from 3,000 ft to 1,000 ft, white before that (3.3.1.2).
    // [L] 3.3.1.3: in a displaced area they are dark towards the approach.
    const n = Math.round(L / (50 * FT)), spacing = L / n;
    const coded = (remaining, index) => (remaining <= 1000 * FT ? "red" : remaining <= 3000 * FT ? (index % 2 === 0 ? "red" : "white") : "white");
    const firstCodedA = Math.ceil((L - 3000 * FT) / spacing - 1e-9), lastCodedB = Math.floor((3000 * FT) / spacing + 1e-9);
    for (let i = 1; i < n; i++) {
      const s = i * spacing;
      const a = s < rw.ends[0].threshold ? null : coded(L - s, i - firstCodedA);
      const b = L - s < rw.ends[1].threshold ? null : coded(s, lastCodedB - i);
      add("centreline", s, 0, a, b, BRIGHTNESS.centreline);
    }
  }
  return out;
}
