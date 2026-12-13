// Missions: a checkride is data. Where the flight starts (a place, a spawn and the core's scenario text, which the flight
// log carries), what the pilot is told before it (the briefing), the tasks in order with the evaluator's numbers, and the
// runway the tasks measure against. The scorer (scorer.js) reads only this and the flight.
//
// The runway frame: the core reports `runway_along` and `runway_across` against the flight's anchor, which is where it
// was spawned, along the spawn heading. Every mission here spawns over (or on) the threshold of runway 16 at
// Westchester County (HPN) on the runway's heading, or does not use the runway. Its numbers are the world's
// (web/world airport data: 6,549 by 150 ft, true heading 150, field 439 ft; test/checkride.test.mjs checks them against
// the manifest). They are literals so that a score never depends on arithmetic done while loading the world.
import { FT } from "./acs.js";

const HPN16 = Object.freeze({ airport: "HPN", runway: "16", lat: 41.07555311, lon: -73.71330558, heading: 150, length: 6549 * FT, width: 150 * FT,
  // The specified touchdown point: runway 16's PAPI aiming point, 414 m past the threshold (web/aids.js papiUnits; the
  // keyboard pilot of test/circuit.test.mjs aims there).
  aim: 414 });

export const MISSIONS = Object.freeze({
  "first-solo": {
    id: "first-solo", version: 1,
    title: "First solo: one circuit at KHPN",
    place: { lat: HPN16.lat, lon: HPN16.lon, heading: HPN16.heading },
    scenario: "",
    runway: HPN16,
    briefing: [
      "Runway 16, Westchester County. Calm, standard day. You are alone.",
      "Take off and climb at VY (76 kt) to 500 ft. Turn left crosswind, then downwind at 1,000 ft above the field and 90 kt.",
      "Abeam the numbers: power back, flaps. Base, final at 65 kt, and land within 400 ft past the PAPI's aiming point (1,358 ft down the runway), on the centreline.",
      "Graded against the Private Pilot ACS (FAA-S-ACS-6C): take-off and climb, traffic pattern, approach and landing.",
    ],
    tasks: [
      { kind: "takeoff", concurrent: true, safeAltitudeFt: 500 },
      { kind: "pattern", concurrent: true, side: -1, altitudeFt: 1000, downwindKias: 90 },
      { kind: "landing", concurrent: true, approachKias: 65 },
    ],
  },
  "airwork": {
    id: "airwork", version: 1,
    title: "Private checkride: air work",
    place: { lat: 41.0, lon: -73.62, heading: 60, spawn: { kind: "airborne", height: 1100, speed: 50 } },
    scenario: "trim level",
    runway: null,
    briefing: [
      "Over Long Island Sound at 3,500 ft, trimmed for level flight. Clear of everything; the ground is the water.",
      "1. Steep turn left: 45° bank, a full 360°, hold your entry altitude and airspeed, roll out on your entry heading.",
      "2. Steep turn right, the same.",
      "3. Slow flight: 55 kt, flaps up, straight and level on the heading and altitude you are given, for 30 s, without the stall horn.",
      "4. Power-off stall: flaps 10 or more, throttle closed, hold the heading, to a full stall; recover and accelerate to VY.",
      "5. Power-on stall: full throttle, flaps 10 or less, hold the heading, to a full stall; recover and accelerate to VY.",
      "Stay above 1,500 ft above the water throughout.",
    ],
    tasks: [
      { kind: "steepTurn", direction: "left" },
      { kind: "steepTurn", direction: "right" },
      { kind: "slowFlight", airspeedKias: 55, holdSeconds: 30 },
      { kind: "powerOffStall", flapsMinDeg: 10 },
      { kind: "powerOnStall", throttle: 0.9, flapsMaxDeg: 10 },
    ],
  },
  "engine-out": {
    id: "engine-out", version: 1,
    title: "Engine failure over the field",
    place: { lat: HPN16.lat, lon: HPN16.lon, heading: HPN16.heading, spawn: { kind: "airborne", height: 760, speed: 50 } },
    scenario: "trim level\nfail engine at 5",
    runway: HPN16,
    briefing: [
      "2,500 ft over the threshold of runway 16, Westchester County, heading down the runway. The engine will stop.",
      "Pitch for the best glide, 65 kt. Plan a pattern to runway 16 (or 34) and land on it.",
    ],
    tasks: [{ kind: "emergencyApproach" }],
  },
});

/** A mission by id, or null. */
export const missionById = (id) => MISSIONS[id] ?? null;
