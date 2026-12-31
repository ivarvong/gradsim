// The fields a flight can begin at or be flown to, and the way there: what the Airports sheet lists and what the pilot reads on
// the way. Pure: no DOM, no core. web/flight-page.js puts it on the screen.
import { bearingAndDistance } from "./world.js";
import { placeName } from "./flight-sheet.js";

const KT = 0.514444, DEG = Math.PI / 180;
/** The name a pilot files: ICAO's, which for a field of the lower 48 with three letters is a K before the FAA's. */
export const icao = (id) => (/^[A-Z]{3}$/.test(id) ? "K" + id : id);

/**
 * Every field with ground under it, in one list: { id, name, town, lat, lon, start }. `airports`: the country's
 * (files.js COUNTRY.airports); `regions`: the catalog's, whose own airports are drawn from surveys and so come instead of the
 * country's same ones; `made(lat, lon)`: whether the ground there has been made. `start`: the Flight sheet's answer for its runway.
 */
export function fieldList(airports, regions, made, home = "HPN") {
  const own = regions.filter((r) => r.modes.includes("flight")).map((r) => ({ id: r.start?.airport ?? home, name: placeName(r.name), town: "", lat: r.focus.lat, lon: r.focus.lon, start: r.id + "/runway" }));
  const there = new Map(own.map((f) => [f.id, f])), out = [...own];
  for (const a of airports) {
    const town = [a.city, a.state].filter(Boolean).join(", "), had = there.get(a.id);
    if (had) { had.town = town; continue; }
    // Where it begins is its longest runway's first end (country.js fieldOf): that is the ground that must be there.
    const end = a.runways.length ? a.runways.reduce((x, y) => (y.length_ft > x.length_ft ? y : x)).ends[0] : null;
    if (end && made(end.lat, end.lon)) out.push({ id: a.id, name: a.name ? placeName(a.name) : a.city, town, lat: a.lat, lon: a.lon, start: `@${icao(a.id)}/runway` });
  }
  return out;
}

/**
 * The fields for what has been typed, at most `most`, each with its `nm` from `here`: nothing typed, the nearest; else the one whose
 * identifier it is, then identifiers that begin so, then names and towns with a word that begins so. Every word typed has to be found.
 */
export function findFields(fields, typed, here, most = 30) {
  const words = typed.toUpperCase().split(/[\s,]+/).filter(Boolean), rank = (f) => {
    if (!words.length) return 0;
    const text = `${f.name} ${f.town}`.toUpperCase().split(/[\s,()]+/);
    if (words.length === 1 && [f.id, icao(f.id)].includes(words[0])) return 0;
    if (words.length === 1 && [f.id, icao(f.id)].some((id) => id.startsWith(words[0]))) return 1;
    return words.every((w) => f.id === w || icao(f.id) === w || text.some((t) => t.startsWith(w))) ? 2 : -1;
  };
  return fields.map((f) => ({ f, rank: rank(f) })).filter((x) => x.rank >= 0).map(({ f, rank }) => ({ ...f, rank, nm: apart(here, f) }))
    .sort((a, b) => a.rank - b.rank || a.nm - b.nm).slice(0, most);
}

/** Nautical miles between two places, and the true course from the first, degrees. */
export const way = (a, b) => ({ course: bearingAndDistance(a.lat, a.lon, b.lat, b.lon).bearing, nm: apart(a, b) });
/** Along the great circle, on a sphere of 60 NM to the degree: within 0.4 % of the ellipsoid. (world.js measures on the plane touching at the first place: 6 % short from coast to coast.) */
function apart(a, b) {
  const h = Math.sin((b.lat - a.lat) * DEG / 2) ** 2 + Math.cos(a.lat * DEG) * Math.cos(b.lat * DEG) * Math.sin((b.lon - a.lon) * DEG / 2) ** 2;
  return 2 * Math.asin(Math.min(1, Math.sqrt(h))) / DEG * 60;
}

/** The Cessna's cruise for a plan before there is a speed to go by: the mean of ten legs flown in this simulator, take-off to the stop: 2,289 NM in 24.2 hours on 189 gallons. */
export const PLAN = { kt: 95, gph: 7.8 };
/**
 * The way from `here` { lat, lon, groundSpeed (m/s), fuelGal (usable), gph, variation (deg, east positive) } to a field:
 * { bearing (magnetic), nm, minutes, gallons (left on arrival, negative when it runs out before), planned }. `planned`: by the plan's figures, because the airplane is not on its way.
 */
export function route(here, field) {
  const { course, nm } = way(here, field), kt = here.groundSpeed / KT, planned = !(kt > 40 && here.gph > 2), hours = nm / (planned ? PLAN.kt : kt);
  return { course, bearing: ((course - (here.variation ?? 0)) % 360 + 360) % 360, nm, minutes: hours * 60, gallons: here.fuelGal - hours * (planned ? PLAN.gph : here.gph), planned };
}
const degrees = (d) => String(Math.round(d) % 360 || 360).padStart(3, "0") + "°";
const clock = (minutes) => `${Math.floor(Math.round(minutes) / 60)}:${String(Math.round(minutes) % 60).padStart(2, "0")}`;
const miles = (nm) => (nm < 10 ? nm.toFixed(1) : Math.round(nm)) + " NM";
/** The two short lines the pilot flies by, and whether the fuel lasts with half an hour to spare. */
export function routeLines(r, id) {
  const about = r.planned ? "~" : "", low = r.gallons < PLAN.gph / 2;
  return { top: `${icao(id)} ${degrees(r.bearing)} ${miles(r.nm)}`, below: `${about}${clock(r.minutes)} · ${r.gallons < 0 ? `short ${Math.ceil(-r.gallons)} gal` : `${about}${Math.floor(r.gallons)} gal left`}`, low };
}
/** The same in a sentence, for the sheet. */
export const routeWords = (r) => `${degrees(r.bearing)}, ${miles(r.nm)}, ${r.planned ? "about " : ""}${clock(r.minutes)}${r.planned ? " at cruise" : ""}. ${r.gallons < 0 ? `The fuel runs out ${Math.ceil(-r.gallons)} gallons before it.` : `${Math.floor(r.gallons)} gallons left there.`}`;

const EIGHT = ["north", "northeast", "east", "southeast", "south", "southwest", "west", "northwest"];
/** Where a place is, by the nearest field: "at Danbury", "8 NM north of Danbury", or null with no fields. */
export function whereabouts(fields, here) {
  let best = null, nm = Infinity;
  for (const f of fields) { const d = apart(here, f); if (d < nm) { nm = d; best = f; } }
  return best && (nm < 1.5 ? `at ${best.name}` : `${Math.round(nm)} NM ${EIGHT[Math.round(way(best, here).course / 45) % 8]} of ${best.name}`);
}
/** "just now", "5 minutes ago", "2 hours ago", "3 days ago". */
export function ago(ms) {
  const m = Math.floor(ms / 60000), of = (n, unit) => `${n} ${unit}${n === 1 ? "" : "s"} ago`;
  return m < 1 ? "just now" : m < 60 ? of(m, "minute") : m < 48 * 60 ? of(Math.floor(m / 60), "hour") : of(Math.floor(m / 1440), "day");
}
