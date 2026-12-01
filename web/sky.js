// Where the Sun and Moon are, computed live from JPL DE440 by the vendored @ephem/core.
// The baked world supplies raw DE440 blocks; nothing here is tabulated or approximated.
import { position, DE440 } from "./vendor/ephem-core.js";
import { brightPlanets } from "./gfx/planets.js";

const DAY = 86400000;
const jdToMs = (jd) => (jd - 2440587.5) * DAY;

/** `blocks` is the bytes of the baked DE440 file; `info` is the manifest's `ephemeris` entry. */
export function createSky(blocks, info) {
  if (blocks.byteLength !== info.blocks * DE440.recBytes) throw new Error("ephemeris file has the wrong length");
  // One stable ArrayBuffer per block: the evaluator caches decoded coefficients by buffer identity.
  const parts = Array.from({ length: info.blocks }, (_, k) => blocks.slice(k * DE440.recBytes, (k + 1) * DE440.recBytes));
  const source = (index) => {
    const part = parts[index - info.first_block];
    if (!part) throw new RangeError(`DE440 block ${index} is not in the baked ephemeris`);
    return part;
  };
  // Usable span, one day inside each end so light-time and time-scale offsets never reach past the data.
  const from = jdToMs(DE440.jdStart + info.first_block * DE440.blockDays) + DAY;
  const to = jdToMs(DE440.jdStart + (info.first_block + info.blocks) * DE440.blockDays) - DAY;
  const clampMs = (ms) => Math.min(to, Math.max(from, ms));
  return {
    from: new Date(from), to: new Date(to),
    /** True when `date` is inside the usable span (one day inside the baked blocks). */
    covers(date) { const ms = date.getTime(); return ms >= from && ms <= to; },
    /**
     * `date` itself when the ephemeris covers it, otherwise the nearest endpoint of the usable span.
     * An instant outside the span is not a different day with the same clock time: that used to be drawn
     * without saying so, and the picture was a real sky for the wrong day.
     */
    clamp(date) { const ms = date.getTime(); return ms >= from && ms <= to ? date : new Date(clampMs(ms)); },
    /** @deprecated use clamp. Kept so older callers still receive an instant the ephemeris can evaluate. */
    within(date) { return this.clamp(date); },
    /**
     * Sun and Moon for an observer: lat and lon in degrees, height in metres above the ellipsoid.
     * Altitudes include refraction when the body is above the horizon. Angles in degrees.
     * `horizon` (degrees, optional): the lowest apparent altitude refraction is applied down to (the vendored core's
     * `horizon`; default 0 as before). Observer mode passes the model's floor, -1.6963, so a body below the level
     * but above a dipped sea horizon is refracted too (web/observer.js).
     */
    at(date, lat, lon, height, horizon = undefined) {
      const used = this.clamp(date);
      const p = position(source, { utcMs: used.getTime(), geo: { lat, lon, height }, ...(horizon === undefined ? {} : { horizon }) });
      const body = (b) => ({ azimuth: b.azimuth, altitude: b.apparentAltitude ?? b.altitude, trueAltitude: b.altitude, refracted: b.apparentAltitude !== null, distanceKm: b.distanceKm });
      const sky = {
        sun: body(p.sun), moon: body(p.moon), sunRadius: p.sun.angularRadius, moonRadius: p.moon.angularRadius,
        illuminated: p.moon.phase.illuminatedFraction, phase: p.moon.phase.name,
        brightLimbFromVertical: p.moon.brightLimbAngleFromVertical,
        used, outside: used.getTime() !== date.getTime(),
      };
      // Venus and Jupiter, computed only when something reads them (the sky pass). The eclipse search calls at()
      // a few hundred times and never draws.
      let planets = null;
      Object.defineProperty(sky, "planets", { get() { return planets ?? (planets = brightPlanets(source, used.getTime(), sky)); } });
      return sky;
    },
  };
}
