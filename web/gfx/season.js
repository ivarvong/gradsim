// The season's colour from the date: how much of the deciduous canopy is in leaf, how autumn-coloured it is,
// and how green the grass is, for the lower Hudson Valley (about 41 degrees north).
//
// A simple documented model, not data: piecewise smooth ramps between day-of-year dates CHOSEN as typical for the
// region (leaf-out late April to mid May; peak autumn colour late October; leaves down by mid November; cool-season
// grass greening in April and going dormant brown from mid October to mid December). These are in line with the regional
// phenology published by the USA National Phenology Network and NOAA's fall foliage reports, but not taken from a
// dataset. The sim's date is 26 November: bare deciduous trees, mostly brown grass.

const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

/** Day of the year (1 = 1 January) of a Date, in UTC. */
export function dayOfYear(date) {
  const start = Date.UTC(date.getUTCFullYear(), 0, 1);
  return Math.floor((date.getTime() - start) / 86400000) + 1;
}

/** CHOSEN dates (day of year, non-leap). */
export const PHENOLOGY = {
  leafOut: [112, 138],          // 22 April to 18 May: buds to full canopy
  colour: [272, 296],           // 29 September to 23 October: colour builds to its peak
  leafFall: [296, 318],         // 23 October to 14 November: leaves come down
  grassUp: [85, 120],           // late March to end of April: dormant to green
  grassDown: [290, 350],        // mid October to mid December: green to dormant (unirrigated airport and roadside turf)
};

/**
 * { leaf, autumn, grass } in [0, 1] for a date: leaf is canopy in leaf (0 bare), autumn how much of that canopy
 * is in autumn colour, grass how green the grass is (0 dormant brown).
 */
export function season(date) {
  const d = dayOfYear(date), P = PHENOLOGY;
  const leaf = smooth(...P.leafOut, d) * (1 - smooth(...P.leafFall, d));
  const autumn = smooth(...P.colour, d);
  const grass = smooth(...P.grassUp, d) * (1 - 0.8 * smooth(...P.grassDown, d));
  return { leaf, autumn, grass };
}
