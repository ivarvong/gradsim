// Queries over the eclipse catalogue (web/world/eclipses/, baked by bake/almanac/eclipse_catalogue.mjs): by date,
// kind and type, and, for solar eclipses, whether the central path covers a point or crosses a box. Pure functions:
// the caller loads index.json and, for path questions, paths/<century>.json.

const DAY_MS = 86400e3;
const UNIX_JD = 2440587.5;

/** Catalogue rows as objects, with the instant of greatest eclipse as UTC (or UT1 before 1972) ms and ISO text. */
export function eclipseRows(index) {
  return index.rows.map((r) => {
    const o = Object.fromEntries(index.cols.map((c, i) => [c, r[i]]));
    o.ms = Math.round((o.greatest - o.deltaT / 86400 - UNIX_JD) * DAY_MS);
    o.time = new Date(o.ms).toISOString().replace(/\.\d{3}Z$/, "Z");
    o.century = Math.floor(new Date(o.ms).getUTCFullYear() / 100) * 100;
    return o;
  });
}

const RAD = Math.PI / 180;
function km(a, b) {
  const dlat = (b[0] - a[0]) * RAD, dlon = (b[1] - a[1]) * RAD;
  const h = Math.sin(dlat / 2) ** 2 + Math.cos(a[0] * RAD) * Math.cos(b[0] * RAD) * Math.sin(dlon / 2) ** 2;
  return 2 * 6371.0 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * Whether a solar eclipse's central path covers the point (lat, lon): the point is within half the local path width
 * of the central line, the width taken from the limit points at the nearest sample. Returns { tMs, distanceKm,
 * halfWidthKm } at the nearest central-line sample, or null.
 */
export function pathCovers(path, lat, lon, deltaT = 0) {
  let best = null;
  for (let k = 0; k < path.central.length; k++) {
    const c = path.central[k];
    if (!c) continue;
    const d = km(c, [lat, lon]);
    if (!best || d < best.d) best = { k, d };
  }
  if (!best) return null;
  const { k, d } = best, n = path.north[k], s = path.south[k];
  const half = n && s ? km(n, s) / 2 : n ? km(n, path.central[k]) : s ? km(s, path.central[k]) : 0;
  if (d > half) return null;
  return { tMs: Math.round((path.t[k] - deltaT / 86400 - UNIX_JD) * DAY_MS), distanceKm: d, halfWidthKm: half, point: path.central[k] };
}

/** The first central-line sample inside a box { south, west, north, east } (degrees; west > east wraps), or null. */
export function pathCrossesBox(path, box) {
  const inLon = (lon) => (box.west <= box.east ? lon >= box.west && lon <= box.east : lon >= box.west || lon <= box.east);
  for (let k = 0; k < path.central.length; k++) {
    for (const p of [path.central[k], path.north[k], path.south[k]]) {
      if (p && p[0] >= box.south && p[0] <= box.north && inLon(p[1])) return { k, point: path.central[k] ?? p, jd: path.t[k] };
    }
  }
  return null;
}

/**
 * Filter catalogue rows. q: { id, kind, types (letters T A H P N), date (YYYY-MM-DD, the nearest eclipse to it),
 * after / before (ISO instants), limit }. Rows stay in time order.
 */
export function filterEclipses(rows, q = {}) {
  let out = rows;
  if (q.id) out = out.filter((r) => r.id.toLowerCase() === String(q.id).toLowerCase());
  if (q.kind) out = out.filter((r) => r.kind === q.kind);
  if (q.types) { const t = new Set([...String(q.types).toUpperCase()]); out = out.filter((r) => t.has(r.type[0])); }
  if (q.after) { const a = Date.parse(q.after); out = out.filter((r) => r.ms >= a); }
  if (q.before) { const b = Date.parse(q.before); out = out.filter((r) => r.ms <= b); }
  if (q.date) {
    const d = Date.parse(q.date + (q.date.length <= 10 ? "T12:00:00Z" : ""));
    out = [...out].sort((a, b) => Math.abs(a.ms - d) - Math.abs(b.ms - d)).slice(0, 1);
  }
  return out;
}
