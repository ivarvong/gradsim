// Reference values from JPL Horizons (https://ssd.jpl.nasa.gov/api/horizons.api) for the almanac's validation rows.
// Writes test/fixtures/almanac/horizons.json: for each query, the exact URL, Horizons' header lines that state its
// conventions (ephemeris source, EOP file, refraction), and the parsed rows. Run: node bake/almanac/fetch_horizons.mjs
//
// Conventions requested: APPARENT='AIRLESS' (no refraction), ANG_FORMAT='DEG', EXTRA_PREC='YES'. Horizons' "R.A.
// (ICRF)" is the astrometric place (light-time only); "(a-app)" is the airless apparent place (light-time, light
// bending by the Sun, stellar aberration including the diurnal part, true equator and equinox of date for RA/Dec).
// Times: TIME_TYPE='UT' is UTC (after 1962) and uses Horizons' EOP for UT1; TIME_TYPE='TT' removes Delta T.
import { writeFileSync, mkdirSync } from "node:fs";

const API = "https://ssd.jpl.nasa.gov/api/horizons.api";
const SITES = {
  geocentre: null,
  greenwich: { lat: 51.4778, lon: -0.0015, h: 46 },
  cleveland: { lat: 41.4993, lon: -81.6944, h: 200 },
  maunakea: { lat: 19.8207, lon: -155.4681, h: 4205 },
  sydney: { lat: -33.8568, lon: 151.2153, h: 40 },
  tromso: { lat: 69.6496, lon: 18.9560, h: 20 },
  quito: { lat: -0.1807, lon: -78.4678, h: 2850 },
};
const BODIES = { sun: "10", moon: "301", mercury: "199", venus: "299", mars: "499", jupiter: "599", saturn: "699", uranus: "799", neptune: "899" };
// UTC instants spread over the page's baked window (2024-02-29 to 2028-01-05), as Julian dates.
const jd = (iso) => Date.parse(iso) / 86400000 + 2440587.5;
const WINDOW = ["2024-03-15T06:00:00Z", "2024-04-08T18:17:00Z", "2024-10-02T18:45:00Z", "2025-03-14T06:59:00Z",
  "2025-06-21T02:42:00Z", "2025-12-31T23:00:00Z", "2026-08-12T17:46:00Z", "2026-11-27T03:00:00Z",
  "2027-08-02T10:07:00Z", "2027-12-20T00:00:00Z"];
// TT instants across the whole DE440 span, for geocentric places with Delta T taken out.
const SPAN_TT = [2287200.5 + 20, 2341972.5, 2396758.5, 2422108.5, 2451545.0, 2524593.5, 2597641.5, 2670690.5, 2688960.5];

function url(body, site, times, timeType, quantities) {
  const q = new URLSearchParams({
    format: "text", COMMAND: `'${body}'`, OBJ_DATA: "'NO'", MAKE_EPHEM: "'YES'", EPHEM_TYPE: "'OBSERVER'",
    TLIST_TYPE: "'JD'", TIME_TYPE: `'${timeType}'`, QUANTITIES: `'${quantities}'`, ANG_FORMAT: "'DEG'",
    EXTRA_PREC: "'YES'", APPARENT: "'AIRLESS'", CSV_FORMAT: "'YES'", TIME_DIGITS: "'FRACSEC'", CAL_FORMAT: "'JD'",
  });
  if (site) { q.set("CENTER", "'coord@399'"); q.set("COORD_TYPE", "'GEODETIC'"); q.set("SITE_COORD", `'${site.lon},${site.lat},${site.h / 1000}'`); }
  else q.set("CENTER", "'500@399'");
  return API + "?" + q.toString() + "&TLIST=" + times.map((t) => `'${t}'`).join("%20");
}

function parse(text) {
  const lines = text.split("\n");
  const keep = lines.filter((l) => /^(Target body name|Center body name|Center geodetic|Atmos refraction|EOP file|EOP coverage|Target pole\/equ|Rel\. light bend)/.test(l)).map((l) => l.trim());
  const soe = lines.indexOf("$$SOE"), eoe = lines.indexOf("$$EOE");
  if (soe < 0) throw new Error("no $$SOE in Horizons reply:\n" + text.slice(0, 2000));
  const head = lines[soe - 2].split(",").map((s) => s.trim());
  const rows = lines.slice(soe + 1, eoe).map((l) => {
    const cells = l.split(",").map((s) => s.trim()), o = {};
    head.forEach((h, i) => { if (h) o[h] = /^-?[0-9.]+(e[-+]?\d+)?$/i.test(cells[i]) ? Number(cells[i]) : cells[i]; });
    return o;
  });
  return { header: keep, rows };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function get(u) {
  for (let k = 0; k < 4; k++) {
    const r = await fetch(u);
    if (r.ok) return r.text();
    await sleep(2000 * (k + 1));
  }
  throw new Error("Horizons failed: " + u);
}

const out = { fetched: new Date().toISOString(), api: API, sites: SITES, queries: [] };
const QA = "1,2,4,7,9,10,14,15,20,24";
for (const [name, site] of Object.entries(SITES)) {
  for (const [body, id] of Object.entries(BODIES)) {
    const u = url(id, site, WINDOW.map(jd), "UT", QA);
    const p = parse(await get(u));
    out.queries.push({ kind: "window", site: name, body, timeType: "UT", times: WINDOW, url: u, ...p });
    process.stdout.write(".");
    await sleep(300);
  }
}
// Across the span the outer planets are asked for as system barycentres (4 to 8), which is what DE440 stores; their
// centres (499 ... 899) depend on satellite ephemerides that Horizons does not carry before 1750 for Saturn.
const BARY = { mars: "4", jupiter: "5", saturn: "6", uranus: "7", neptune: "8" };
for (const [body, id0] of Object.entries(BODIES)) {
  // Horizons has planet ephemeris only from 1600 to 2600 (its reply says so); the Sun and Moon go back to 1550.
  const times = body === "sun" || body === "moon" ? SPAN_TT : [2305460.5, ...SPAN_TT.slice(1, -2), 2670600.5];
  const id = BARY[body] ?? id0;
  const u = url(id, null, times, "TT", "1,2,9,10,14,20,24");
  const p = parse(await get(u));
  out.queries.push({ kind: "span", site: "geocentre", body, timeType: "TT", times, url: u, ...p });
  process.stdout.write("+");
  await sleep(300);
}
mkdirSync(new URL("../../test/fixtures/almanac/", import.meta.url), { recursive: true });
writeFileSync(new URL("../../test/fixtures/almanac/horizons.json", import.meta.url), JSON.stringify(out, null, 1));
console.log(`\n${out.queries.length} Horizons queries saved`);
