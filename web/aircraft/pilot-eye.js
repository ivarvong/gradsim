// Where a pilot's eye is in the Cessna, for a pilot of a given height. Pure; tested in test/pilot-eye.test.mjs.
// The reasoning, the checks against other sources and what stays estimated: docs/pilot-eye.md.
//
// The body. ANSUR II (the US Army's 2012 anthropometric survey, public release; Gordon et al., NATICK/TR-15/007): 4,082 men,
// ordinary least squares on standing height, in cm. `se` is the spread that is left when only the height is known.
import { EYE_STATION, SEAT, IN, at, CABIN } from "./c172-geometry.js";

export const BODY = Object.freeze({
  height: { mean: 175.6, sd: 6.9 },
  /** Seat to the outer corner of the eye, sitting erect. r 0.761. */
  eye: { a: 15.80, b: 0.3681, se: 2.15 },
  /** Back of the buttocks to the sole, leg out straight ("functional leg length"). r 0.818. */
  leg: { a: -4.63, b: 0.6699, se: 3.23 },
  /** Wall behind the shoulders to the thumb's tip, arm level ("thumbtip reach"). r 0.691. */
  reach: { a: 3.85, b: 0.4404, se: 3.16 },
  /** Eye to the top of the head: the medians of sitting height (91.8) less sitting eye height (80.4). */
  crown: 11.4,
});
export const bodyAt = (what, height) => BODY[what].a + BODY[what].b * height;

/** The pilot that today's design eye (c172-geometry.js EYE_STATION) is taken to be: the survey's average man. */
export const AVERAGE = BODY.height.mean;
/**
 * The seat goes back 0.50 cm for each cm of height: the mean of two estimates. 0.433 is measured on car drivers who chose their
 * own seat (Manary et al., SAE 983163; 3.0 cm of spread left). 0.57 keeps the average pilot's knee angle at this cabin's pedals
 * with ANSUR II's leg length. ESTIMATED for the 172, +/- 0.07.
 */
export const SEAT_PER_CM = 0.50;
/** The line from the hips to the eye leans back this far (ESTIMATED, +/- 5 deg: the seat back leans 14, the head comes forward). */
export const EYE_LEAN = 10 * Math.PI / 180;
/** How far the seat can go from where the average occupant has it, m: the type's arm for the front occupants is FS 34 to 46
 *  (TCDS 3A12) and 37 for the average one (the 172P handbook's loading arrangements). */
export const SEAT_RANGE = Object.freeze([-(37 - 34) * IN, (46 - 37) * IN]);
/** Heights the setting takes, cm, and sitting eye heights. */
export const HEIGHTS = Object.freeze([140, 215]), SITTING = Object.freeze([60, 105]);

const clamp = (x, [lo, hi]) => Math.max(lo, Math.min(hi, x));
/**
 * The seat and the eye for a pilot `height` cm tall: `sitting`, cm from a hard seat to the outer corner of the eye when that
 * has been measured, replaces the survey's estimate. With no height: today's design eye, unchanged.
 * { up, aft (the eye's shift from the design eye, m), slide (the seat's, m, aft positive), seat (camera.js `view.seat`),
 *   station { fs, bl, wl } (in), eye (body axes, m), headRoom (m, top of the head to the headliner) }
 */
export function pilotEye(height = null, sitting = null) {
  const known = Number.isFinite(height), h = known ? clamp(height, HEIGHTS) : AVERAGE;
  const tall = (Number.isFinite(sitting) ? clamp(sitting, SITTING) : bodyAt("eye", h)) - bodyAt("eye", AVERAGE);
  const slide = clamp(SEAT_PER_CM * (h - AVERAGE) / 100, SEAT_RANGE);
  const aft = slide + tall / 100 * Math.sin(EYE_LEAN);
  // Nobody's head goes through the roof: a pilot that tall slides down in the seat.
  const roof = (CABIN.headWL - EYE_STATION.wl) * IN - BODY.crown / 100;
  const up = Math.min(roof, tall / 100 * Math.cos(EYE_LEAN));
  const station = { fs: EYE_STATION.fs + aft / IN, bl: EYE_STATION.bl, wl: EYE_STATION.wl + up / IN };
  return { height: known ? h : null, up, aft, slide, seat: [SEAT[0] - aft, SEAT[1], SEAT[2] - up], station,
    eye: at(station.fs, station.bl, station.wl), headRoom: roof - up };
}

/** How far the eye of someone this tall may be from pilotEye's answer when only the height is known: one standard deviation, m.
 *  Height: the survey's spread. Fore and aft: drivers of one height, seat and lean together (Reed et al. 2002, eye against pedal). */
export const EYE_SPREAD = Object.freeze({ up: BODY.eye.se / 100, aft: 0.051 });

/** A height as people write it, in cm: 193, 193 cm, 1.93 m, 6'4", 6 4, 6 ft 4 in, 76 in. Null when it is none of these. */
export function parseLength(text) {
  const t = String(text ?? "").trim().toLowerCase().replace(",", ".").replace(/[’′`]/g, "'").replace(/[”″]|''/g, '"');
  if (!t) return null;
  let m = /^(\d+)\s*(?:'|ft|feet|foot|\s)\s*(?:(\d+(?:\.\d+)?)\s*(?:"|in|inches)?)?$/.exec(t);
  if (m && +m[1] >= 3 && +m[1] <= 8 && +(m[2] ?? 0) < 12) return +((+m[1] * 12 + +(m[2] ?? 0)) * 2.54).toFixed(1);
  m = /^(\d+(?:\.\d+)?)\s*("|in|inches|cm|m)?$/.exec(t);
  if (!m) return null;
  const v = +m[1], cm = m[2] === "cm" ? v : m[2] === "m" ? v * 100 : m[2] ? v * 2.54 : v < 3 ? v * 100 : v;
  return +cm.toFixed(1);
}
const within = (cm, [lo, hi]) => (cm !== null && cm >= lo && cm <= hi ? cm : null);
export const parseHeight = (text) => within(parseLength(text), HEIGHTS);
export const parseSitting = (text) => within(parseLength(text), SITTING);
