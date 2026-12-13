// Region style records for roads, their furniture and the traffic on them. Nothing in roads.js / life.js knows a
// place: a region names a style (world manifest `road_style`, URL ?roadstyle=, default "US") and everything that
// differs between countries (which side traffic keeps to, lane widths, paint, lamp practice, vehicle mix, obstruction
// lighting rules) is read from the record. Add a table for another region; do not branch in code.
//
// Sources for the US table (dimensions are standards, not measurements of these roads):
//   lane and shoulder widths   AASHTO "A Policy on Geometric Design of Highways and Streets" (12 ft lanes on
//                              freeways, 10-11 ft on parkways and local streets; 10 ft right, 4 ft left shoulders)
//   paint                      FHWA MUTCD 11th ed. part 3: 4-6 in lines, broken lines 10 ft on / 30 ft off, double
//                              yellow centre on two-way roads, yellow left / white right edge lines on one-way
//                              carriageways, 12-24 in stop lines 4 ft before a crosswalk, 6 ft crosswalks
//   lamps                      IES RP-8 practice: 25-30 ft mounting on streets at about 4-5 mounting heights' spacing,
//                              40 ft on arterials; high-pressure sodium 2100 K against LED 3000-4000 K
//   obstruction lights         FAA AC 70/7460-1M: L-810 steady red (32.5 cd), L-864 flashing red (2,000 cd, 20-40
//                              fpm), L-865 medium white (20,000 cd day, 2,000 night, 40 fpm), L-856 high white
//                              (270,000 cd day, 2,000 night), by height class
// CHOSEN values (age, wear, densities, vehicle mix) are marked; they are looks, not data.

const MPH = 0.44704;

export const ROAD_STYLES = {
  US: {
    drive: 1,                               // +1 keep right, -1 keep left
    /** TIGER class + name -> class index below. First match wins. */
    classify: [
      { mtfcc: "S1100", name: /(^|\s)(I-\s?\d+|Interstate|Expy|Expressway|Tpke|Turnpike|Thruway|Fwy)/i, cls: 0 },
      { mtfcc: "S1100", name: /(Pkwy|Parkway)/i, cls: 1 },
      { mtfcc: "S1100", cls: 0 },
      { mtfcc: "S1200", cls: 2 },
      { mtfcc: "S1400", cls: 3 },
    ],
    // centre: 0 none, 1 double yellow, 2 broken yellow, 3 one-way carriageway (yellow left edge, white right edge)
    classes: [
      { name: "freeway carriageway", lanes: 3, laneW: 3.66, shL: 1.2, shR: 3.0, centre: 3, edge: 1, dash: [3.05, 12.2], line: 0.15, oneway: 1, kerb: 0, sidewalk: 0,
        age: 0.45, wear: 0.25, speed: 65 * MPH, step: 14, far: 30000, rail: 1, lamps: null, access: "limited" },
      { name: "parkway carriageway", lanes: 2, laneW: 3.35, shL: 0.5, shR: 0.9, centre: 3, edge: 1, dash: [3.05, 12.2], line: 0.12, oneway: 1, kerb: 0, sidewalk: 0,
        age: 0.6, wear: 0.35, speed: 55 * MPH, step: 14, far: 30000, rail: 1, lamps: null, access: "limited", noTrucks: true },
      { name: "arterial", lanes: 2, laneW: 3.5, shL: 1.0, shR: 1.0, centre: 1, edge: 1, dash: [3.05, 12.2], line: 0.11, oneway: 0, kerb: 0.18, sidewalk: 1.5,
        age: 0.55, wear: 0.4, speed: 38 * MPH, step: 14, far: 16000, rail: 0, lamps: { spacing: 52, height: 9.5, arm: 2.4, cd: 2600, minDev: 22, pool: 30 } },
      { name: "local street", lanes: 2, laneW: 3.3, shL: 0.35, shR: 0.35, centre: 0, edge: 0, dash: [3.05, 12.2], line: 0.1, oneway: 0, kerb: 0.15, sidewalk: 1.4,
        age: 0.7, wear: 0.6, speed: 25 * MPH, step: 18, far: 7000, rail: 0, lamps: { spacing: 64, height: 7.6, arm: 1.8, cd: 1500, minDev: 23, pool: 24 } },
      // An undivided limited-access road drawn as one line (old parkways): two lanes each way, double yellow.
      { name: "undivided highway", lanes: 4, laneW: 3.35, shL: 0.6, shR: 0.6, centre: 1, edge: 1, dash: [3.05, 12.2], line: 0.12, oneway: 0, kerb: 0, sidewalk: 0,
        age: 0.6, wear: 0.35, speed: 50 * MPH, step: 14, far: 30000, rail: 1, lamps: null, access: "limited", noTrucks: true },
    ],
    undivided: { 0: 4, 1: 4 },              // a limited-access line with no opposite carriageway beside it becomes this class
    pairSearch: 60,                          // m: how far to look for the opposite carriageway
    urbanCover: [23, 24],                    // NLCD classes where streets have kerbs and sidewalks
    paint: { white: [0.62, 0.62, 0.6], yellow: [0.52, 0.36, 0.035] },
    stop: { bar: 0.45, setback: 1.2, crosswalk: 3.0, ladder: [0.6, 1.2] },
    lampMix: { cell: 2400, led: 0.45, hps: [1.0, 0.55, 0.18], ledColour: [1.0, 0.86, 0.68] },   // CHOSEN: share of LED districts
    signal: { cycle: 70, amber: 4, height: 5.6, cd: 400 },
    rail: { gauge: 1.435, ballast: 3.4, trackSpacing: 4.0, sleeper: 0.6, catenary: { mast: 55, height: 6.7, wire: 5.6 } },
    // Vehicles: length, width, height (m), share by road class [freeway, parkway, arterial, street, undivided]. CHOSEN mix.
    vehicles: [
      { kind: "car", size: [4.6, 1.82, 1.45], share: [0.42, 0.52, 0.48, 0.5, 0.52] },
      { kind: "suv", size: [4.8, 1.95, 1.72], share: [0.33, 0.4, 0.36, 0.38, 0.4] },
      { kind: "van", size: [5.6, 2.0, 2.3], share: [0.08, 0.07, 0.09, 0.09, 0.07] },
      { kind: "truck", size: [16.0, 2.55, 3.9], share: [0.14, 0, 0.04, 0.01, 0] },
      { kind: "bus", size: [12.0, 2.55, 3.2], share: [0.03, 0.01, 0.03, 0.02, 0.01] },
    ],
    // Vehicles per km per lane at the busiest hour, by class; the share of that by local hour 0..23 (CHOSEN, shaped
    // like a weekday commuter count: two peaks, a quiet small-hours floor).
    density: [22, 20, 9, 1.6, 18],
    hourly: [0.07, 0.05, 0.04, 0.04, 0.07, 0.2, 0.5, 0.9, 1.0, 0.8, 0.65, 0.65, 0.7, 0.7, 0.75, 0.9, 1.0, 1.0, 0.8, 0.6, 0.45, 0.33, 0.2, 0.12],
    utcOffset: -5,
    // AC 70/7460-1M by height above ground (m): what a structure carries when the obstacle file says only "lighted".
    obstruction: {
      redSteady: { cd: 32.5, colour: [1, 0.03, 0.01] },
      redFlash: { cd: 2000, period: 2.0, on: 0.33, colour: [1, 0.03, 0.01] },
      whiteMedium: { cdDay: 20000, cdNight: 2000, period: 1.5, colour: [1, 1, 1] },
      whiteHigh: { cdDay: 270000, cdNight: 2000, period: 1.5, colour: [1, 1, 1] },
      tiers: 106.7,                          // m between intermediate light levels on a tall structure (350 ft)
    },
  },
};

export function roadStyle(ctx) {
  const name = ctx.Q.get("roadstyle") ?? ctx.world?.manifest?.road_style ?? "US";
  return ROAD_STYLES[name] ?? ROAD_STYLES.US;
}
