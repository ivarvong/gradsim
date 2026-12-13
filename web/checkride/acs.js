// What the checkride grades against, and where each number comes from. Three kinds of number, kept apart:
//   - ACS tolerances: quoted from FAA-S-ACS-6C, Private Pilot for Airplane Category Airman Certification Standards
//     (November 2023), kept in this repository as docs/sources/faa-s-acs-6c-private-airplane-2023.pdf (sha256 below,
//     fetched from faa.gov 2026-12-12). Every one is cited by ACS code and the page number printed on the page.
//   - The aeroplane's numbers (Vy, Va, the best glide): from the documents in docs/sources where they are there, and
//     said so where they are not.
//   - READINGS: where the ACS asks for something without a number ("promptly", "no side drift", "over the runway
//     centerline", "a full stall"), the number gradsim grades by. Each is labelled as gradsim's reading in the score,
//     never as the ACS's, with the reason for the number.
// Pure data; no imports.

export const ACS_DOC = Object.freeze({
  id: "FAA-S-ACS-6C",
  title: "Private Pilot for Airplane Category Airman Certification Standards",
  date: "November 2023",
  url: "https://www.faa.gov/training_testing/testing/acs/private_airplane_acs_6.pdf",
  file: "docs/sources/faa-s-acs-6c-private-airplane-2023.pdf",
  sha256: "46ed6625723b0b7f37b3274cdb5170519f88baf28aec1f925286ef24909ea824",
});

/** The ACS elements the scorer grades or reports: code -> { page (as printed), text (quoted) }. */
export const REF = Object.freeze({
  "PA.III.B.S2": { page: 17, text: "Comply with recommended traffic pattern procedures." },
  "PA.III.B.S5": { page: 17, text: "Maintain traffic pattern altitude, ±100 feet, and the appropriate airspeed, ±10 knots." },
  "PA.III.B.S6": { page: 17, text: "Maintain situational awareness and proper spacing from other aircraft in the traffic pattern." },
  "PA.IV.A.S9": { page: 19, text: "Rotate and lift off at the recommended airspeed and accelerate to VY." },
  "PA.IV.A.S11": { page: 19, text: "Establish a pitch attitude to maintain the manufacturer’s recommended speed or VY, +10/-5 knots." },
  "PA.IV.A.S13": { page: 19, text: "Maintain VY +10/-5 knots to a safe maneuvering altitude." },
  "PA.IV.A.S14": { page: 19, text: "Maintain directional control and proper wind-drift correction throughout takeoff and climb." },
  "PA.IV.B.S7": { page: 20, text: "Maintain manufacturer’s published approach airspeed or in its absence not more than 1.3 times the stalling speed or the minimum steady flight speed in the landing configuration (VSO), +10/-5 knots with gust factor applied." },
  "PA.IV.B.S10": { page: 20, text: "Touch down at a proper pitch attitude, within 400 feet beyond or on the specified point, with no side drift, and with the airplane’s longitudinal axis aligned with and over the runway center/landing path." },
  "PA.IV.F.S7": { page: 25, text: "Maintain manufacturer’s published approach airspeed or in its absence not more than 1.3 VSO, +10/-5 knots with gust factor applied." },
  "PA.IV.F.S10": { page: 25, text: "Touch down at a proper pitch attitude within 200 feet beyond or on the specified point, threshold markings, or runway numbers, with no side drift, minimum float, and with the airplane's longitudinal axis aligned with and over the runway centerline." },
  "PA.IV.N.S3": { page: 35, text: "Make a timely decision to discontinue the approach to landing." },
  "PA.IV.N.S4": { page: 35, text: "Apply takeoff power immediately and transition to climb pitch attitude for VX or VY as appropriate +10/-5 knots." },
  "PA.IV.N.S5": { page: 35, text: "Configure the airplane after a positive rate of climb has been verified or in accordance with airplane manufacturer’s instructions." },
  "PA.IV.N.S7": { page: 35, text: "Maintain VY +10/-5 knots to a safe maneuvering altitude." },
  "PA.V.A.S2": { page: 36, text: "Establish the manufacturer's recommended airspeed; or if one is not available, an airspeed not to exceed the maneuvering speed (VA)." },
  "PA.V.A.S3": { page: 36, text: "Roll into a coordinated 360° steep turn with approximately a 45° bank." },
  "PA.V.A.S4": { page: 36, text: "Perform the Task in the opposite direction, as specified by evaluator." },
  "PA.V.A.S5": { page: 36, text: "Maintain the entry altitude ±100 feet, airspeed ±10 knots, bank ±5°, and roll out on the entry heading ±10°." },
  "PA.VII.A.S2": { page: 42, text: "Select an entry altitude that allows the Task to be completed no lower than 1,500 feet above ground level (AGL) (ASEL, ASES)." },
  "PA.VII.A.S4": { page: 42, text: "Accomplish coordinated straight-and-level flight, turns, climbs, and descents with the aircraft configured as specified by the evaluator without a stall warning (e.g., aircraft buffet, stall horn, etc.)." },
  "PA.VII.A.S5": { page: 42, text: "Maintain the specified altitude, ±100 feet; specified heading, ±10°; airspeed, +10/-0 knots; and specified angle of bank, ±10°." },
  "PA.VII.B.S2": { page: 43, text: "Select an entry altitude that allows the Task to be completed no lower than 1,500 feet above ground level (AGL) (ASEL, ASES)." },
  "PA.VII.B.S3": { page: 43, text: "Configure the airplane in the approach or landing configuration, as specified by the evaluator, and maintain coordinated flight throughout the maneuver." },
  "PA.VII.B.S6": { page: 43, text: "Maintain a specified heading ±10° if in straight flight; maintain a specified angle of bank not to exceed 20°, ±10° if in turning flight, while inducing the stall." },
  "PA.VII.B.S7": { page: 43, text: "Acknowledge cues of the impending stall and then recover promptly after a full stall occurs." },
  "PA.VII.B.S8": { page: 43, text: "Execute a stall recovery in accordance with procedures set forth in the Pilot's Operating Handbook (POH) or Airplane Flight Manual (AFM)." },
  "PA.VII.C.S8": { page: 45, text: "Execute a stall recovery in accordance with procedures set forth in the Pilot's Operating Handbook (POH)/Flight Manual (FM)." },
  "PA.VII.B.S9": { page: 43, text: "Configure the airplane as recommended by the manufacturer, and accelerate to best angle of climb speed (VX) or best rate of climb speed (VY)." },
  "PA.VII.C.S2": { page: 44, text: "Select an entry altitude that allows the Task to be completed no lower than 1,500 feet above ground level (AGL) (ASEL, ASES)." },
  "PA.VII.C.S3": { page: 44, text: "Establish the takeoff, departure, or cruise configuration, as specified by the evaluator, and maintain coordinated flight throughout the maneuver." },
  "PA.VII.C.S4": { page: 44, text: "Set power (as assigned by the evaluator) to no less than 65 percent power." },
  "PA.VII.C.S6": { page: 44, text: "Maintain a specified heading, ±10° if in straight flight; maintain a specified angle of bank not to exceed 20°, ±10° if in turning flight, while inducing the stall." },
  "PA.VII.C.S7": { page: 44, text: "Acknowledge cues of the impending stall and then recover promptly after a full stall occurs." },
  "PA.VII.C.S9": { page: 45, text: "Configure the airplane as recommended by the manufacturer, and accelerate to best angle of climb speed (VX) or best rate of climb speed (VY)." },
  "PA.IX.B.S1": { page: 52, text: "Establish and maintain the recommended best glide airspeed, ±10 knots." },
  "PA.IX.B.S4": { page: 52, text: "Plan and follow a flightpath to the selected landing area considering altitude, wind, terrain, and obstructions." },
});

/** Unit conversions (exact definitions: the scorer compares in SI and reports in these). */
export const FT = 0.3048, KT = 1852 / 3600, DEG = Math.PI / 180;

/**
 * The Cessna 172P's numbers the tasks use, with where each is from.
 * `vy`: best rate of climb speed, KIAS, by pressure altitude (ft), 2,400 lb, flaps up, full throttle: the "climb speed"
 * column of POH figure 5-7, Time, Fuel and Distance to Climb, p. 5-17 (docs/sources/ntsb-docket-40478291-cessna-172p-poh-
 * pp-1-4-5-17-5-19.pdf). Read linearly between rows.
 */
export const C172 = Object.freeze({
  vy: Object.freeze([[0, 76], [1000, 76], [2000, 75], [3000, 75], [4000, 74], [5000, 74], [6000, 73], [7000, 72], [8000, 72], [9000, 71], [10000, 71], [11000, 70], [12000, 70]]),
  vySource: "C172P POH fig. 5-7, p. 5-17 (docs/sources)",
  /** Maneuvering speed, KCAS: FAA TCDS 3A12 rev. 89, section IX (Model 172P), p. 14 (docs/sources/faa-tcds-3a12-rev89.pdf). */
  va: 99, vaSource: "FAA TCDS 3A12 rev. 89, Model 172P airspeed limits, p. 14 (docs/sources)",
  /** Best glide, KIAS. The handbook's section 3 value is not among docs/sources (README: "recalled"). Checked on this
   * model instead (out/ measurements in docs/checkride.md): trimmed glides at idle, 2,400 lb, flaps up, reach their best
   * ratio, 10.4, between 67 and 71 KIAS; 65 KIAS ±10 contains that. */
  bestGlide: 65, bestGlideSource: "C172P POH section 3, 65 KIAS (recalled, not in docs/sources); this model's best idle glide 67-71 KIAS",
  /** Half the main wheels' track, m: the wheels at ±1.27 m (core/src/c172/airframe.rs gear()). */
  halfTrack: 1.27,
});

/** Vy (KIAS) at a pressure altitude (m), from the table above. */
export function vyAt(pressureAltitudeM) {
  const ft = pressureAltitudeM / FT, t = C172.vy;
  if (!(ft > t[0][0])) return t[0][1];
  for (let i = 1; i < t.length; i++) if (ft <= t[i][0]) return t[i - 1][1] + (t[i][1] - t[i - 1][1]) * (ft - t[i - 1][0]) / (t[i][0] - t[i - 1][0]);
  return t[t.length - 1][1];
}

/**
 * gradsim's readings of words the ACS leaves without a number. Each: the value and why. The score marks a criterion
 * graded by one of these as "reading", not "acs".
 */
export const READING = Object.freeze({
  centreline: { m: C172.halfTrack, why: "“Over the runway centerline” read as: the centreline passes between the main wheels (±1.27 m, this model's track)." },
  drift: { kt: 2, why: "“No side drift” read as: under 2 kt of sideways velocity over the runway at touchdown." },
  crab: { deg: 5, why: "“Longitudinal axis aligned with the runway” read as: heading within 5° of the track at touchdown." },
  sink: { fpm: 510, why: "Not an ACS tolerance: the touchdown sink rate under 510 ft/min, the start of “Hard” on the landing card (web/feel.js SINK_GRADES)." },
  wheels: { why: "“A proper pitch attitude” read as: main wheels first, not the nose wheel." },
  promptly: { s: 3, why: "“Recover promptly after a full stall” read as: the wing unstalled (separated area back under 2 %) within 3 s of the full stall." },
  fullStall: { buffet: 0.3, why: "“A full stall” read as: 30 % of the wing's area separated (the core's buffet measure)." },
  unstalled: { buffet: 0.02, why: "Unstalled: under 2 % of the wing's area separated." },
  immediately: { s: 3, why: "“Apply takeoff power immediately” read as: full throttle within 3 s of first advancing it." },
  rollCentreline: { m: 3.05, why: "“Directional control” on the take-off roll read as: within 10 ft of the centreline." },
  climbTrack: { m: 30.48, why: "“Wind-drift correction throughout the climb” read as: within 100 ft of the extended centreline until the first turn." },
  stabilisedGate: { from: 500, to: 50, why: "Approach speed is graded on final from 500 ft above the runway (stabilised by then) to 50 ft (the threshold crossing height); below that the round-out takes the speed off." },
  glideFrom: { s: 10, why: "Best glide is graded from 10 s after the engine stops (time to pitch for it) until flaps are lowered or 500 ft above the ground." },
  established: { s: 2, why: "Slow flight is graded once the airspeed has been inside its band for 2 s." },
});
