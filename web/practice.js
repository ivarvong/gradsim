// Practice geometry is relative to the landing threshold, never the spawn anchor.
import { localFrame, runwayTerms } from "./world.js";
import { APPROACH, APPROACH_DEC_24, establishFinal, flySettle } from "./spawn-trim.js";

const FT = 0.3048, KT = 1852 / 3600, DEG = Math.PI / 180;
const downwind = (approach) => ({
  ...approach, kias: 85, flaps: 0,
  guess: { speed: 84 * KT, pitch: 3 * DEG, throttle: 0.52, trim: 0 },
  lead: { back: 525, up: 10 },
});
export const DOWNWIND = downwind(APPROACH);
/** The entry as it was on 24 December 2026, for links shared then (spawn-trim.js APPROACH_DEC_24). */
export const DOWNWIND_DEC_24 = downwind(APPROACH_DEC_24);

// Chosen exercise, not a published traffic pattern. Left traffic, clean, level,
// abeam the thousand-foot point. The core flies the entry in the selected air.
export function establishDownwind(core, runway, ground, entry = DOWNWIND) {
  const { threshold, bearing, elevation } = runway;
  const frame = localFrame(threshold.lat, threshold.lon, 0), b = bearing * DEG;
  const placeAt = (back, up, speed, right = 0) => {
    const x = 1000 * FT + back, y = -0.55 * 1852 + right;
    const [lat, lon] = frame.toGeodetic(x * Math.cos(b) - y * Math.sin(b), x * Math.sin(b) + y * Math.cos(b));
    return { lat, lon, heading: (bearing + 180) % 360,
      spawn: { kind: "airborne", height: elevation + 1000 * FT + up - ground(lat, lon), speed } };
  };
  const result = establishFinal(core, placeAt, 0, entry);
  // Remove the crosswind displacement during the recorded lead-in. The
  // pilot takes over with the actual drift, rates and power from the solve.
  const { place, hold } = result;
  const end = flySettle(core, place, hold, entry);
  const terms = runwayTerms(place, threshold, bearing);
  const [along, across] = terms(core.get("runway_along"), core.get("runway_across"));
  result.place = placeAt(result.end.covered + 1000 * FT - along, end.lost, place.spawn.speed, -0.55 * 1852 - across);
  return result;
}

// Mechanical energy per unit weight relative to the selected point on
// the runway. Air-relative kinetic energy, with standard gravity. This
// is not the distance achievable in a glide or the energy above stall.
export function energyHeight(s, targetElevation) {
  if (![s.altitude, s.true_airspeed, targetElevation].every(Number.isFinite)) return null;
  const heightFt = (s.altitude - targetElevation) / FT;
  const speedFt = s.true_airspeed ** 2 / (2 * 9.80665 * FT);
  return { heightFt, speedFt, totalFt: heightFt + speedFt };
}

export function energyMeter(hz, targetElevation) {
  const samples = [];
  return s => {
    const e = energyHeight(s, targetElevation);
    if (!e) { samples.length = 0; return null; }
    const last = samples.at(-1);
    if (last && (s.tick < last.tick || s.tick - last.tick > hz)) samples.length = 0;
    if (!samples.length || s.tick - samples.at(-1).tick >= hz / 10) samples.push({ tick: s.tick, value: e.totalFt });
    while (samples.length > 1 && s.tick - samples[1].tick >= 2 * hz) samples.shift();
    const elapsed = (s.tick - samples[0].tick) / hz;
    return { ...e, rateFpm: elapsed >= 1 ? (e.totalFt - samples[0].value) * 60 / elapsed : null };
  };
}

export const TARGET_FT = 1000;

// A circuit is rearmed by a departure, never by a landing bounce. The core
// latches touchdown time and terms even when contact falls between paints.
export function patternLog(runway, hz) {
  let armed = false, inbound = false, previousTime = -1, count = 0, previousTick = -1;
  const history = [], trail = [];
  return (s, [along, right], td) => {
    const heightFt = (s.altitude - runway.elevation) / FT;
    if (!s.contacts && heightFt > 100) armed = true;
    if (td && previousTime !== s.touchdown_time) {
      previousTime = s.touchdown_time;
      if (armed) {
        armed = false;
        history.unshift({ ...td, number: ++count, targetErrorFt: td.alongFt - TARGET_FT,
          onRunway: td.alongFt >= 0 && td.alongFt <= runway.lengthFt && Math.abs(td.acrossFt) <= runway.widthFt / 2 });
        if (history.length > 5) history.pop();
      }
    }
    // A stopped aircraft has no meaningful ground track. Use its nose
    // direction instead of the direction of millimetres of tyre motion.
    const direction = s.contacts && s.ground_speed < 0.5 && Number.isFinite(s.heading) ? s.heading : s.ground_track;
    const track = direction / DEG - runway.bearing;
    const relative = (track % 360 + 360) % 360;
    const leg = s.contacts ? "Ground" : ["Upwind", "Right crosswind", "Downwind", "Left crosswind"][Math.round(relative / 90) % 4];
    const towards = right * Math.sin(track * DEG) < 0;
    if (leg !== "Upwind" || along > runway.lengthFt * FT) inbound = false;
    else if (along < 0) inbound = true;
    const phase = inbound ? "Final" : leg.endsWith("crosswind") && towards ? "Base" : leg;
    if (!trail.length || s.tick - previousTick >= hz) {
      trail.push([right, along]); previousTick = s.tick;
      if (trail.length > 360) trail.shift();
    }
    return { runway: runway.name, phase, alongFt: along / FT, rightFt: right / FT, heightFt, trackDeg: relative,
      lengthFt: runway.lengthFt, targetFt: TARGET_FT, landings: count, history: history.slice(), trail };
  };
}
