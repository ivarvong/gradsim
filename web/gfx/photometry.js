// Airport light fixtures as photometric sources: luminous intensity (cd) by colour at full brightness, beam shape,
// and the brightness step a tower sets. Pure (no WebGL); lights.js draws from it.
//
// Sources:
//   [46F]   FAA AC 150/5345-46F (2024), Specification for Runway and Taxiway Light Fixtures: Table 3-1 (in-pavement),
//           3-2 (elevated directional), 3-3 (elevated omnidirectional): minimum average intensity in the main beam
//           and the angles of the main beam and of the 10 % curve.
//   [UFC]   UFC 3-535-01 (2005), Visual Air Navigation Facilities, Table 12-2: percent of full intensity at each step of a
//           5-step series circuit (0.16, 0.8, 4, 20, 100) and of a 3-step one (10, 30, 100); 3-5.3.3 and Figure 3-9: the
//           MALSR's RAIL, five sequenced flashers on the centreline 1,600 to 2,400 ft out, 200 ft apart, and its bars of
//           150 W PAR-38 spot lamps.
//   [7110]  FAA Order JO 7110.65, 3-4: intensity settings by visibility. At night with visibility over 5 miles: HIRL,
//           centreline and touchdown zone step 1 (TBL 3-4-8), MIRL step 1 (TBL 3-4-10), MALS and REIL setting 1 of 3
//           (TBL 3-4-7, 3-4-1); PAPI step 3 of 5 (TBL 3-4-4). The scene's visibility (60 km) is over 5 miles.
// Values not in these are CHOSEN and say so.

/**
 * Beams: horizontal angle h (degrees, positive towards the runway's centreline: a toed-in fixture) and vertical v
 * (degrees above the fixture's horizontal). `main` [h0, h1, v0, v1] is the region of the minimum average intensity,
 * `ten` the 10 % curve's extremes; `omni` the share of the main intensity seen in every direction (none if 0).
 */
export const BEAMS = {
  // [46F] Table 3-2, L-862 (HIRL): main -2 to 9 / 0 to 7, 10 %: -4 to 11 / -2.5 to 9.5; 50 cd omnidirectional (of 10,000).
  hirl: { main: [-2, 9, 0, 7], ten: [-4, 11, -2.5, 9.5], omni: 0.005 },
  // [46F] Table 3-3, L-861 (MIRL) and L-860 (LIRL): omnidirectional, 2 to 10 degrees (CHOSEN: full from 0 to 10, then a
  // fall to the 10-15 degree minimum's share, 40 / 125).
  omni: { main: [-180, 180, -2, 10], ten: [-180, 180, -6, 15], omni: 0 },
  // [46F] Table 3-2, L-862E threshold (the -2 to 9 / 1 to 10 row; its 10 % extremes CHOSEN as L-862's).
  threshold: { main: [-2, 9, 1, 10], ten: [-4, 11, -2.5, 11.5], omni: 0 },
  // [46F] Table 3-2, L-862E runway end (red): +-6 / 0.2 to 4.7, 10 %: +-7.5 / -2.5 to 7.5.
  end: { main: [-6, 6, 0.2, 4.7], ten: [-7.5, 7.5, -2.5, 7.5], omni: 0 },
  // [46F] Table 3-1, L-850A centreline: +-5 / 0.2 to 9, 10 %: +-7 / -4 to 13.
  centreline: { main: [-5, 5, 0.2, 9], ten: [-7, 7, -4, 13], omni: 0 },
  // [46F] Table 3-1, L-850B touchdown zone (toed): -1 to 9 / 2 to 9, 10 %: -3 to 11 / -0.5 to 11.5.
  touchdown: { main: [-1, 9, 2, 9], ten: [-3, 11, -0.5, 11.5], omni: 0 },
  // MALS bar lamps, 150 W PAR-38 spot [UFC]: CHOSEN +-7 / 2 to 10 main, +-15 / -2 to 16 at 10 % (a spot lamp aimed up the approach).
  approach: { main: [-7, 7, 2, 10], ten: [-15, 15, -2, 16], omni: 0 },
  // Condenser-discharge flashers (REIL, sequenced flashers, RAIL), CHOSEN: +-15 / 0 to 10 main, +-30 / -5 to 20 at 10 %.
  flasher: { main: [-15, 15, 0, 10], ten: [-30, 30, -5, 20], omni: 0 },
};
export const BEAM_ORDER = ["hirl", "omni", "threshold", "end", "centreline", "touchdown", "approach", "flasher"];

/** Brightness systems: each light is dimmed by its circuit's step. */
export const SYSTEMS = ["runway", "mirl", "approach", "flasher", "papi"];
/** [UFC] Table 12-2: fraction of full intensity at each step, 5-step and 3-step circuits. */
export const STEP5 = [0.0016, 0.008, 0.04, 0.2, 1], STEP3 = [0.1, 0.3, 1];
/**
 * Steps at night (visibility over 5 miles [7110]) and by day. By day in clear weather [7110] leaves the setting to the
 * pilot's request; CHOSEN: the top step, so the lights read against daylight as before this slice.
 */
export const STEPS = {
  night: { runway: STEP5[0], mirl: STEP3[0], approach: STEP3[0], flasher: STEP3[0], papi: STEP5[2] },
  day: { runway: STEP5[4], mirl: STEP3[2], approach: STEP3[2], flasher: STEP3[2], papi: STEP5[3] },
};
/** The step fraction for a system between night (day = 0) and day (1), log-linear so twilight has no jump. */
export function stepFraction(system, day) {
  const n = STEPS.night[system], d = STEPS.day[system];
  return n * Math.pow(d / n, Math.min(1, Math.max(0, day)));
}

/**
 * Intensity at full step (cd) by colour. [46F]: L-862 white 10,000, yellow 5,000, green 2,500, red 2,000; L-862E
 * threshold green 3,200 (the row's colour is read from the matching L-850D row), end red 2,500; L-861 white 125,
 * yellow 67, green 46, red 5; L-860 white 25; L-850A white 5,000, red 750; L-850B white 5,000.
 * CHOSEN where the ACs give no figure: MALS PAR-38 bars 10,000 cd (a 150 W spot lamp's centre beam), condenser-discharge
 * flashers 20,000 cd effective, PAPI 20,000 white and 4,000 red (red filters pass about a fifth).
 */
export const FIXTURES = {
  edge: { HIGH: { beam: "hirl", system: "runway", cd: { white: 10000, yellow: 5000, green: 2500, red: 2000 } },
          MED: { beam: "omni", system: "mirl", cd: { white: 125, yellow: 67, green: 46, red: 5 } },
          LOW: { beam: "omni", system: "mirl", cd: { white: 25, yellow: 13, green: 15, red: 5 } } },
  threshold: { HIGH: { beam: "threshold", system: "runway", cd: { green: 3200, red: 2500 } },
               MED: { beam: "omni", system: "mirl", cd: { green: 46, red: 5 } },
               LOW: { beam: "omni", system: "mirl", cd: { green: 15, red: 5 } } },
  "runway end": { HIGH: { beam: "end", system: "runway", cd: { red: 2500 } },
                  MED: { beam: "omni", system: "mirl", cd: { red: 5 } }, LOW: { beam: "omni", system: "mirl", cd: { red: 5 } } },
  centreline: { beam: "centreline", system: "runway", cd: { white: 5000, red: 750 } },
  "touchdown zone": { beam: "touchdown", system: "runway", cd: { white: 5000 } },
  approach: { beam: "approach", system: "approach", cd: { white: 10000, green: 2500 } },
  "approach threshold": { beam: "threshold", system: "approach", cd: { green: 3200 } },
  "approach flasher": { beam: "flasher", system: "flasher", cd: { white: 20000 } },
  REIL: { beam: "flasher", system: "flasher", cd: { white: 20000 } },
  RAIL: { beam: "flasher", system: "flasher", cd: { white: 20000 } },
  PAPI: { beam: "omni", system: "papi", cd: { white: 20000, red: 4000 } },
};
/** The fixture for a light of aids.js runwayLights (`kind`) on a runway whose edge lights are `edge` (HIGH, MED, LOW). */
export function fixtureFor(kind, edge) {
  const f = FIXTURES[kind];
  if (!f) throw new Error("no fixture for " + kind);
  return f.beam ? f : (f[edge] ?? f.MED);
}

/**
 * Share of the main-beam intensity in direction (h, v): 1 inside the main region; outside it falling by a decade from
 * its edge to the 10 % curve and on at that rate, measured along the ray from the main region's centre (both regions
 * as ellipses, as [46F] notes allow); never below `omni`. CHOSEN interpolation: [46F] gives only the two contours.
 */
export function beamFactor(h, v, beam) {
  const [h0, h1, v0, v1] = beam.main, [t0, t1, u0, u1] = beam.ten;
  const hc = 0.5 * (h0 + h1), vc = 0.5 * (v0 + v1);
  const r = Math.hypot((h - hc) / (0.5 * (h1 - h0)), (v - vc) / (0.5 * (v1 - v0)));
  if (r <= 1) return 1;
  // The 10 % ellipse, centred on its own middle; its radius along the same ray from the main centre, by bisection.
  const tc = 0.5 * (t0 + t1), uc = 0.5 * (u0 + u1), tw = 0.5 * (t1 - t0), uw = 0.5 * (u1 - u0);
  const dh = (h - hc) / r, dv = (v - vc) / r;           // the ray at main-ellipse radius 1, per unit of r
  const inTen = (k) => Math.hypot((hc + dh * k - tc) / tw, (vc + dv * k - uc) / uw) <= 1;
  let lo = 1, hi = 1;
  while (inTen(hi) && hi < 64) hi *= 2;
  for (let i = 0; i < 30; i++) { const m = 0.5 * (lo + hi); if (inTen(m)) lo = m; else hi = m; }
  const k10 = Math.max(lo, 1 + 1e-3);
  return Math.max(Math.pow(10, -(r - 1) / (k10 - 1)), beam.omni);
}

/** GLSL twin of beamFactor with the bisection replaced by its closed form (two centred ellipses along a ray). */
export const BEAM_GLSL = `
float beamFactor(float h, float v, vec4 mainB, vec4 tenB, float omni) {
  vec2 c = 0.5 * (mainB.xz + mainB.yw), w = 0.5 * (mainB.yw - mainB.xz);
  vec2 d = vec2(h, v) - c;
  float r = length(d / w);
  if (r <= 1.0) return 1.0;
  vec2 tc = 0.5 * (tenB.xz + tenB.yw), tw = 0.5 * (tenB.yw - tenB.xz);
  // Where the ray c + (d / r) k leaves the 10 % ellipse: |(c - tc + e k) / tw| = 1, a quadratic in k.
  vec2 e = d / r / tw, o = (c - tc) / tw;
  float A = dot(e, e), B = dot(o, e), C = dot(o, o) - 1.0;
  float k10 = max((-B + sqrt(max(B * B - A * C, 0.0))) / A, 1.001);
  return max(pow(10.0, -(r - 1.0) / (k10 - 1.0)), omni);
}`;
