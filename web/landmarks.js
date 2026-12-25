// Landmarks to check the drawn city against, from facts published independently of the data the city is drawn from
// (test/skyline.test.mjs, and the separate shots_observer.py). Coordinates and heights as published (each source named);
// building heights are above the street at the entrance (`street`: NAVD88 m, the middle of the 2017 lidar's ground within 90 m), bridge towers above mean high water (taken as 0.7 m NAVD88,
// NOAA's MHW at The Battery, station 8518750, CHOSEN for the East River). Pure (no DOM).
import { readPart } from "./skyline.js";
import { bearingAndDistance } from "./world.js";

const RAD = Math.PI / 180, R = 6371000, K = 0.13;
export const MHW_NAVD88 = 0.7;

export const LANDMARKS = [
  { name: "Empire State Building", lat: 40.7484333, lon: -73.9856556, top: 381.0, tip: 443.2, street: 15.0, ref: "street", kind: "building",
    source: "Wikipedia infobox (coordinates; roof 1,250 ft / 381.0 m; tip 443.2 m), CTBUH Skyscraper Center 381 m architectural", bearingTol: 0.6, elevationTol: 0.25 },
  { name: "Chrysler Building", lat: 40.75167, lon: -73.97528, top: 282, tip: 319, street: 12.7, ref: "street", kind: "building",
    source: "Wikipedia infobox (coordinates; roof 925 ft / 282 m; spire 1,046 ft / 319 m)", bearingTol: 0.6, elevationTol: 0.35 },
  { name: "One Court Square", lat: 40.747083, lon: -73.94389, top: 205, street: 4.8, ref: "street", kind: "building",
    source: "Wikipedia infobox (coordinates; roof 673 ft / 205 m)", bearingTol: 0.4, elevationTol: 0.2 },
  { name: "Williamsburg Bridge (towers)", lat: 40.71356, lon: -73.97197, top: 94.5, ref: "mhw", kind: "bridge", radius: 400,
    source: "Wikipedia (coordinates of the bridge's centre); NYC DOT: towers 310 ft (94.5 m) above mean high water", bearingTol: 1.0, elevationTol: 0.25 },
  { name: "Bronx-Whitestone Bridge (towers)", lat: 40.80111, lon: -73.82917, top: 115, ref: "mhw", kind: "bridge", radius: 500,
    source: "Wikipedia (coordinates of the bridge's centre); MTA: towers 377 ft (115 m) above mean high water", bearingTol: 0.5, elevationTol: 0.1 },
];

/** Apparent elevation (degrees) from an eye `eyeMsl` m above the sea of a point `topMsl` m above the sea `d` m away, with
 * the Earth's curvature and terrestrial refraction k = 0.13 (as the scene draws it: regions.js bend). */
export const elevationTo = (eyeMsl, topMsl, d) => Math.atan2(topMsl - eyeMsl - d * d * (1 - K) / (2 * R), d) / RAD;

const inside = (pts, x, y) => {
  let c = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i], [xj, yj] = pts[j];
    if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) c = !c;
  }
  return c;
};

/**
 * What the city draws at a landmark, seen from `eye` ({ lat, lon, h ellipsoidal }): for a building the highest part
 * whose outline holds the published point (its centroid's bearing, its top's elevation); for a bridge the tower parts
 * within `radius` (their mean position, their highest top). `frame` gives the geoid-free local geometry; the geoid is
 * taken from the parts' own ellipsoidal heights against `geoid` (m, default -32.8 at the eye, GEOID18 here varies by
 * under 1 m over the city). Returns { bearing, elevation, wantBearing, wantElevation, top, wantTop } or null.
 */
export function landmarkFrom(rings, L, eye, frame, geoid = -32.8, groundAt = null) {
  const eyeMsl = eye.h - geoid;
  let best = null, tipTop = -Infinity, low = Infinity;
  const towers = [], decks = [];
  for (const sky of rings) for (const cell of sky.cells) {
    const mlat = 111132.954 - 559.822 * Math.cos(2 * cell.lat * RAD), mlon = 111412.84 * Math.cos(cell.lat * RAD);
    const x = (L.lon - cell.lon) * mlon, y = (L.lat - cell.lat) * mlat;
    const far = L.radius ?? 0;
    if (x < -200 - far || y < -200 - far || x > 1200 + far || y > 1200 + far) continue;
    for (let k = 0; k < cell.parts; k++) {
      const p = readPart(sky, cell, k);
      // The published point is one point of a building whose footprint may be cut into several parts (USA Structures
      // splits some): every part holding it or with its centroid within 50 m counts, and the highest is the roof.
      const pcx = p.pts.reduce((s, q) => s + q[0], 0) / p.pts.length, pcy = p.pts.reduce((s, q) => s + q[1], 0) / p.pts.length;
      // The street at a building made of prisms standing on each other (SIMSKY2) is the lowest base about the point, which the bake sinks by a metre.
      if (L.kind === "building" && p.kind !== 2 && p.kind !== 3 && Math.hypot(pcx - x, pcy - y) < 400 && (inside(p.pts, x, y) || Math.hypot(pcx - x, pcy - y) < 50)) {
        // A spire (kind 1, a 3 m square on the highest lidar cell) counts towards the tip, a building part towards the roof; a crown's frustum (kind 4) towards the
        // one of the two published heights it comes nearer to.
        low = Math.min(low, p.base + (sky.format === 2 ? 1 : 0));
        if (p.kind === 1 || (p.kind === 4 && L.tip && p.top - low > (L.top + L.tip) / 2)) { tipTop = Math.max(tipTop, p.top); continue; }
        const top = p.top;
        if (!best || top > best.top) {
          const cx = p.pts.reduce((s, q) => s + q[0], 0) / p.pts.length, cy = p.pts.reduce((s, q) => s + q[1], 0) / p.pts.length;
          best = { top, lat: cell.lat + cy / mlat, lon: cell.lon + cx / mlon };
        }
      }
      if (L.kind === "bridge" && (p.kind === 3 || p.kind === 2)) {
        const cx = p.pts.reduce((s, q) => s + q[0], 0) / p.pts.length, cy = p.pts.reduce((s, q) => s + q[1], 0) / p.pts.length;
        if (Math.hypot(cx - x, cy - y) < L.radius) (p.kind === 3 ? towers : decks).push({ top: p.top, lat: cell.lat + cy / mlat, lon: cell.lon + cx / mlon });
      }
    }
  }
  if (L.kind === "bridge") {
    // Its towers when the bake found them; otherwise its deck over the water (placement only: no height to compare).
    const use = towers.length ? towers : decks;
    if (!use.length) return null;
    best = { top: Math.max(...use.map((t) => t.top)), lat: use.reduce((s, t) => s + t.lat, 0) / use.length, lon: use.reduce((s, t) => s + t.lon, 0) / use.length, towers: towers.length, decks: decks.length };
  }
  if (!best) return null;
  best.base = low;
  const got = bearingAndDistance(eye.lat, eye.lon, best.lat, best.lon), want = bearingAndDistance(eye.lat, eye.lon, L.lat, L.lon);
  const ground = L.ref === "street" ? (groundAt ? groundAt(L.lat, L.lon) : L.street ?? best.base - geoid) : MHW_NAVD88;
  const wantTopMsl = ground + L.top, topMsl = best.top - geoid;
  return {
    bearing: got.bearing, wantBearing: want.bearing, distance: want.distance,
    elevation: elevationTo(eyeMsl, topMsl, got.distance), wantElevation: elevationTo(eyeMsl, wantTopMsl, want.distance),
    top: topMsl - ground, wantTop: L.top, towers: best.towers, decks: best.decks,
    tip: Number.isFinite(tipTop) ? tipTop - geoid - ground : null, wantTip: L.tip ?? null,
    tipElevation: Number.isFinite(tipTop) ? elevationTo(eyeMsl, tipTop - geoid, got.distance) : null,
    wantTipElevation: L.tip ? elevationTo(eyeMsl, ground + L.tip, want.distance) : null,
  };
}
