// Artificial sky glow by direction: brighter towards the towns and the city than away from them. Pure.
//
// Sources:
//   [W77]  M. F. Walker (1977), "The effects of urban lighting on the brightness of the night sky", PASP 89: the sky glow a
//          city adds at 45 degrees elevation towards it grows with its population and falls as distance^-2.5.
//   [G86]  R. H. Garstang (1986), "Model for artificial night-sky illumination", PASP 98: the glow of a distant city is a dome
//          low over the horizon in its direction, falling with elevation.
//   [NLCD] The land-cover grid (impervious share per class, surroundings.js NLCD) for the towns in the tile.
//   [CEN]  US Census Bureau, 2020 Census: New York City 8,804,190; Nassau County 1,395,774; Bronx 1,472,654 (included
//          in New York City's); Westchester County 1,004,457 over about 1,110 km2 of land.
// The weight of built-up land against population is DERIVED: Westchester's impervious area (its NLCD mean impervious share,
// about 0.2, over its land) per resident gives PEOPLE_PER_KM2_IMPERVIOUS; places beyond the tile enter by population.

const RAD = Math.PI / 180;
/** Azimuth bins of the glow table. */
export const GLOW_BINS = 32;
export const GLOW_FLOOR = 0.35;
/** Residents per km2 of impervious surface (DERIVED, see the header: 1.0 million over about 220 km2). */
export const PEOPLE_PER_KM2_IMPERVIOUS = 4500;
/** Places beyond the tile [CEN]: latitude, longitude, population. */
export const DISTANT = [
  { name: "New York City", lat: 40.7484, lon: -73.9857, population: 8804190 },
  { name: "Nassau County", lat: 40.7300, lon: -73.5900, population: 1395774 },
];

/**
 * Relative sky glow towards each azimuth bin (from north through east), mean 1, from the built-up land of the tile and
 * the distant places, each weighted by impervious area (or population) x distance^-2.5 [W77], with distances under 2 km
 * taken as 2 km (overhead glow, not a dome). `cover` the NLCD grid on the tile's nodes, `impervious(code)` its share.
 */
export function glowByAzimuth(cover, tile, lat0, lon0, impervious) {
  const bins = new Float64Array(GLOW_BINS);
  const kmLat = 110.95, kmLon = 111.32 * Math.cos(lat0 * RAD);
  const add = (lat, lon, weight) => {
    const n = (lat - lat0) * kmLat, e = (lon - lon0) * kmLon, d = Math.max(Math.hypot(n, e), 2);
    const az = (Math.atan2(e, n) / RAD + 360) % 360;
    // Spread over neighbouring bins by the dome's angular width, about 2 km / d radians wide plus a bin (CHOSEN).
    const w = weight * Math.pow(d, -2.5), width = Math.max(360 / GLOW_BINS, 2 / d / RAD);
    for (let b = 0; b < GLOW_BINS; b++) {
      const c = (b + 0.5) * 360 / GLOW_BINS, da = ((c - az + 540) % 360) - 180;
      bins[b] += w * Math.exp(-0.5 * (da / width) ** 2);
    }
  };
  if (cover) {
    const step = 4, cellKm2 = (tile.step * kmLat) * (tile.step * kmLon) * step * step;
    for (let i = 0; i < cover.rows; i += step) for (let j = 0; j < cover.cols; j += step) {
      const imp = impervious(cover.values[i * cover.cols + j]);
      if (imp > 0) add(tile.south + i * tile.step, tile.west + j * tile.step, imp * cellKm2);
    }
  }
  for (const p of DISTANT) add(p.lat, p.lon, p.population / PEOPLE_PER_KM2_IMPERVIOUS);
  // A floor: light scattered more than once and the glow of the whole region reach every direction ([G86]'s models never
  // fall to zero on the horizon). CHOSEN: 35 % of the mean everywhere, the rest by direction.
  const mean = bins.reduce((s, x) => s + x, 0) / GLOW_BINS;
  return Float32Array.from(bins, (x) => (mean > 0 ? GLOW_FLOOR + (1 - GLOW_FLOOR) * x / mean : 1));
}
