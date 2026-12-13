// Reference values from the US Naval Observatory's Astronomical Applications API (https://aa.usno.navy.mil/data/api,
// a US Government work) for the almanac's validation rows: rise, set, transit and civil twilight (to the minute),
// the dates of the Moon's phases (to the minute), sidereal time (to 0.1 ms, for a given UT1), and solar eclipse
// local circumstances (to 0.1 s, with USNO's own Delta T, which each reply states).
// Writes test/fixtures/almanac/usno.json with every request's URL. Run: node bake/almanac/fetch_usno.mjs
import { writeFileSync } from "node:fs";

const API = "https://aa.usno.navy.mil/api";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function get(url) {
  for (let k = 0; k < 4; k++) {
    const r = await fetch(url);
    if (r.ok) return r.json();
    await sleep(2000 * (k + 1));
  }
  return null;
}

const SITES = {
  washington: [38.9214, -77.0669], cleveland: [41.4993, -81.6944], reykjavik: [64.1466, -21.9426],
  tromso: [69.6496, 18.9560], quito: [-0.1807, -78.4678], sydney: [-33.8568, 151.2153], capetown: [-33.9249, 18.4241],
  anchorage: [61.2181, -149.9003],
};
const DATES = ["2024-03-20", "2024-06-21", "2025-01-15", "2025-09-22", "2026-05-03", "2026-12-21", "2027-07-11"];
const out = { fetched: new Date().toISOString(), api: API, rstt: [], phases: [], sidereal: [], eclipses: [] };

for (const [name, [lat, lon]] of Object.entries(SITES)) {
  for (const date of DATES) {
    const url = `${API}/rstt/oneday?date=${date}&coords=${lat},${lon}&tz=0`;
    const j = await get(url);
    if (j) out.rstt.push({ site: name, lat, lon, date, url, data: j.properties.data });
    await sleep(150);
  }
  process.stdout.write(".");
}
for (const year of [2024, 2025, 2026, 2027]) {
  const url = `${API}/moon/phases/year?year=${year}`;
  const j = await get(url);
  if (j) out.phases.push({ year, url, data: j.phasedata });
}
for (const [date, time] of [["2024-04-08", "18:00:00"], ["2025-01-01", "00:00:00"], ["2026-08-12", "17:46:00"], ["2027-12-31", "12:34:56"]]) {
  for (const name of ["washington", "tromso", "sydney"]) {
    const [lat, lon] = SITES[name];
    const url = `${API}/siderealtime?date=${date}&time=${time}&coords=${lat},${lon}&reps=1&intv_mag=1&intv_unit=hours`;
    const j = await get(url);
    if (j) out.sidereal.push({ site: name, lat, lon, date, time, url, data: j.properties.data });
    await sleep(150);
  }
}
const ECL = [
  ["2024-04-08", "cleveland", 41.4993, -81.6944, 200], ["2024-04-08", "dallas", 32.7767, -96.7970, 140],
  ["2024-04-08", "mazatlan", 23.2494, -106.4111, 10], ["2024-04-08", "washington", 38.9214, -77.0669, 50],
  ["2017-08-21", "nashville", 36.1627, -86.7816, 170], ["2017-08-21", "casper", 42.8501, -106.3252, 1560],
  ["2026-08-12", "reykjavik", 64.1466, -21.9426, 20], ["2026-08-12", "burgos", 42.3439, -3.6969, 860],
  ["2026-08-12", "madrid", 40.4168, -3.7038, 650], ["2027-08-02", "luxor", 25.6872, 32.6396, 80],
  ["2023-10-14", "albuquerque", 35.0844, -106.6504, 1520],
];
for (const [date, name, lat, lon, h] of ECL) {
  const url = `${API}/eclipses/solar/date?date=${date}&coords=${lat},${lon}&height=${h}`;
  const j = await get(url);
  if (j) out.eclipses.push({ date, site: name, lat, lon, h, url, data: j.properties });
  await sleep(200);
}
writeFileSync(new URL("../../test/fixtures/almanac/usno.json", import.meta.url), JSON.stringify(out));
console.log(`\nrstt ${out.rstt.length}, phase years ${out.phases.length}, sidereal ${out.sidereal.length}, eclipses ${out.eclipses.length}`);
