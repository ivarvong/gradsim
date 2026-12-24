// The flight's weather in the renderer's terms: the wind it moves by, the clouds and the haze.
import { cloudState } from "../wx/map.js";
import { seaLevelVisibility } from "../wx/flight.js";

// Authored presets use a surface wind and at most one upper level. The scenery
// takes m/s and a fractional gust strength. Cloud drift follows the upper wind.
export function sceneryWind(text) {
  const knots = 1852 / 3600;
  let dir = 0, speed = 0, peak = 0, upper;
  for (const line of text.split("\n")) {
    const [kind, level, from, kt] = line.trim().split(/\s+/);
    if (kind === "gusts") peak = Number(level);
    if (kind !== "wind") continue;
    if (level === "surface") { dir = Number(from); speed = Number(kt); }
    else upper = [Number(from), Number(kt) * knots];
  }
  return { surface: { dir, speed: speed * knots, gust: Math.max(0, (peak - speed) / Math.max(1, peak)) },
    aloft: upper ?? [dir, speed * knots] };
}

// Aerosol extinction at sea level per unit of the atmosphere's haze (lab/hero/shaders/common.js medium: 4.44e-3 / km) and
// the air's own (Rayleigh and what seaLevelVisibility takes with it), per km.
const HAZE_UNIT = 4.44e-3, AIR = 0.013558, HAZE_CLEAR = 5;
/** The atmosphere's haze for a visibility at sea level (km; Koschmieder's 2 %), and back. */
export const hazeOf = (km) => Math.min(400, Math.max(1, (3.912 / km - AIR) / HAZE_UNIT));
export const visibilityOf = (haze) => 3.912 / (AIR + haze * HAZE_UNIT);
/** Metres above sea level Westchester's authored fair-weather clouds were set for; elsewhere they ride with the field. */
const HOME_ELEVATION = 134, HIGHEST = 13000;
/**
 * What lab/hero/renderer.js setSky takes. `record` (web/wx): the report flown, or null for the authored fair weather;
 * `elevation`: the field's, metres above sea level.
 */
export function heroSky(record, elevation) {
  if (!record) {
    const up = Math.max(0, Math.round(elevation - HOME_ELEVATION));
    return { clouds: up ? { base: 1500 + up, deckBase: 1700 + up, cirrusAlt: Math.min(HIGHEST, 9800 + up) } : null, mie: HAZE_CLEAR };
  }
  return { clouds: cloudState(record), mie: hazeOf(seaLevelVisibility(record)) };
}
