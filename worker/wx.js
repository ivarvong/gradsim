// GET /wx?station=KHPN[&time=<ISO 8601 UTC>|live], or /wx?lat=<deg>&lon=<deg>[&time=...] for the nearest station that
// reports (worker/stations.js, NOAA AWC's list; the next nearest, up to three, when one has no report): the weather at a station and hour, reduced to the `wxs` record
// (web/wx/blob.js) and everything the page makes of it (web/wx/map.js), with the raw reports and where each came from.
//
// Sources (all public domain; no key; User-Agent "wx-client/1.0", nothing that names this site or its users):
//   METAR   NOAA Aviation Weather Center Data API (aviationweather.gov/api/data/metar) for the last 29 days;
//           Iowa Environmental Mesonet ASOS archive (mesonet.agron.iastate.edu/cgi-bin/request/asos.py) before that.
//   TAF     AWC (api/data/taf, date=) for the last 29 days; IEM TAF archive (cgi-bin/request/taf.py) before that.
//   Profile NOAA NCEP GFS 0.25 deg through the NOMADS grib filter (11 isobaric levels, 1000-500 hPa, the 2x2 grid
//           around the station, bilinear), the latest cycle at or before the hour that is at least 5 h old, forecast
//           hour floor(hour - cycle), while NOMADS keeps it (10 days; 9.5 used); otherwise the nearest radiosonde
//           (RAOB_SITES, from IEM's RAOB network list) at the nearest 00Z or 12Z launch, from IEM's RAOB JSON.
//           A GFS failure falls back to the radiosonde; a missing profile leaves the record surface-only, said so.
//
// Upstream subrequests per cache miss: METAR 1, then TAF 1 and profile 1 in parallel: 3; 4 when GFS fails and the
// radiosonde is tried. A cache hit makes none. Each has an 8 s timeout (AbortSignal.timeout); nothing hangs.
//
// Cache (caches.default, keyed by the canonical request: station and the hour, `live` resolved to the current hour):
//   live                       s-maxage 600 (10 min), max-age 60
//   an hour less than 3 h ago  s-maxage 600 (later reports and the TAF may still arrive)
//   an hour 3 h or more ago    s-maxage and max-age 30 days, immutable
// Errors are JSON { error, message } with a 4xx or 5xx status, never cached.
//
// Land cover (`wx land`, the sun's heating) at the station from NLCD (web/wx/land.js, 0.1 deg majority class); grass
// outside the conterminous US. A lat/lon request resolves to a station first, so it shares that station's cache entry.

import { decodeMetar, decodeTaf } from "../web/wx/metar.js";
import { encodeWx, completeWx, quantiseWx } from "../web/wx/blob.js";
import { mapWeather, dewPoint } from "../web/wx/map.js";
import { surfaceFromMetar, levelsFrom, windFromUV, seedFor, hourIso } from "../web/wx/reduce.js";
import { decodeGrib2, sampleField } from "./grib2.js";
import { nearestStation } from "./stations.js";
import { landAt } from "../web/wx/land.js";

const UA = "wx-client/1.0";
const AWC = "https://aviationweather.gov/api/data";
const IEM = "https://mesonet.agron.iastate.edu";
const NOMADS = "https://nomads.ncep.noaa.gov/cgi-bin/filter_gfs_0p25.pl";
const DAY = 86400, HOUR = 3600;
const AWC_DAYS = 29;          // AWC keeps 30 days; a day of margin
const GFS_DAYS = 9.5;         // NOMADS keeps 10
const GFS_LAG = 5 * HOUR;     // a cycle's 0.25 deg files are complete about 4 h after it (judgement, with margin)
const GFS_LEVELS = [1000, 975, 950, 925, 900, 850, 800, 750, 700, 600, 500];
const TIMEOUT_MS = 8000;
const CACHE_VERSION = 1;

/** US radiosonde sites launching today (IEM RAOB network list, US, online, no archive end; ranges and Lamont left out). */
export const RAOB_SITES = [
  ["KABQ", 35.05, -106.6], ["KABR", 45.45, -98.4], ["KALB", 42.75, -73.8], ["KAMA", 35.23, -101.7], ["KAPX", 45.07, -82.4],
  ["KBIS", 46.77, -100.7], ["KBMX", 33.18, -86.78], ["KBNA", 36.13, -86.6], ["KBOI", 43.57, -116.2], ["KBRO", 25.9, -97.4],
  ["KBUF", 42.93, -78.7], ["KCAR", 46.87, -68], ["KCHS", 32.9, -80], ["KCRP", 27.77, -97.5], ["KDDC", 37.77, -99.9],
  ["KDRT", 29.37, -100.9], ["KDTX", 42.7, -83.4], ["KDVN", 41.62, -90.5], ["KEPZ", 31.87, -106.7], ["KFFC", 33.37, -84.5],
  ["KFGZ", 35.23, -111.8], ["KFWD", 32.79, -96.7], ["KGGW", 48.22, -106.6], ["KGJT", 39.13, -108.5], ["KGRB", 44.48, -88.1],
  ["KGSO", 36.08, -79.9], ["KGYX", 43.89, -70.26], ["KIAD", 38.95, -77.4], ["KILN", 39.43, -83.8], ["KILX", 40.15, -88.6],
  ["KINL", 48.57, -93.3], ["KJAN", 32.32, -90], ["KJAX", 30.5, -81.7], ["KKEY", 24.55, -81.7], ["KLBF", 41.13, -100.6],
  ["KLCH", 30.12, -93.2], ["KLIX", 30.25, -89.7], ["KLKN", 40.87, -114.2], ["KLZK", 34.83, -92.2], ["KMAF", 31.95, -102.2],
  ["KMFL", 25.82, -80.2], ["KMFR", 42.37, -122.8], ["KMHX", 34.78, -76.88], ["KMPX", 44.83, -93.55], ["KNKX", 32.85, -117.1],
  ["KOAK", 37.73, -122.2], ["KOAX", 41.32, -95.6], ["KOKX", 40.87, -72.86], ["KOTX", 47.7, -116.4], ["KOUN", 35.22, -97.4],
  ["KPIT", 40.5, -80.2], ["KPSR", 33.45, -111.95], ["KREV", 39.57, -118.2], ["KRIW", 43.07, -108.4], ["KRNK", 37.2, -79.5],
  ["KSGF", 37.23, -93.3], ["KSHV", 32.47, -93.8], ["KSLC", 40.78, -111.9], ["KSLE", 44.92, -123], ["KTBW", 27.7, -82.4],
  ["KTFX", 47.46, -110.6], ["KTOP", 39.07, -95.6], ["KTUS", 32.12, -110.9], ["KUIL", 47.95, -124.5], ["KUNR", 44.07, -102.8],
  ["KVBG", 34.73, -120.5], ["KVEF", 36.05, -115.18], ["KWAL", 37.93, -75.4],
  ["PADQ", 57.75, -152.4], ["PAKN", 58.68, -156.6], ["PANC", 61.17, -150], ["PANN", 55.03, -131.5], ["PASN", 57.15, -170.22],
  ["PBET", 60.78, -161.8], ["PBRW", 71.3, -156.7], ["PCDB", 55.2, -162.7], ["PFAI", 64.82, -147.8], ["PHLI", 21.99, -159.35],
  ["PITO", 19.72, -155], ["PMCG", 62.97, -155.6], ["POME", 64.5, -165.4], ["POTZ", 66.87, -162.6], ["PYAK", 59.52, -139.6],
];

const LICENCE = {
  awc: "US Government work, public domain (NOAA Aviation Weather Center)",
  iem: "Public domain (Iowa Environmental Mesonet disclaimer); attribution appreciated: Iowa Environmental Mesonet of Iowa State University",
  gfs: "US Government work, public domain (NOAA NCEP)",
};

class WxError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}

const json = (body, status, cacheControl) => new Response(JSON.stringify(body), {
  status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": cacheControl, "access-control-allow-origin": "*" },
});
const errorResponse = (e) => json({ error: e.code, message: e.message }, e.status, "no-store");
const iso = (sec) => new Date(sec * 1000).toISOString().replace(".000Z", "Z");

/** Great-circle distance (km). */
function km(lat1, lon1, lat2, lon2) {
  const r = Math.PI / 180;
  const a = Math.sin((lat2 - lat1) * r / 2) ** 2 + Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin((lon2 - lon1) * r / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(a)));
}
export function nearestRaob(lat, lon) {
  let best = null;
  for (const [id, a, b] of RAOB_SITES) { const d = km(lat, lon, a, b); if (!best || d < best.km) best = { id, lat: a, lon: b, km: d }; }
  return best;
}

/** The GFS run and forecast hour for an hour T at a wall clock `now` (UTC s), or null when NOMADS no longer has it. */
export function gfsRun(T, now) {
  if (T > now || now - T > GFS_DAYS * DAY) return null;
  let cycle = Math.floor(T / (6 * HOUR)) * 6 * HOUR;
  while (cycle + GFS_LAG > now) cycle -= 6 * HOUR;
  const fhour = Math.floor((T - cycle) / HOUR);
  if (fhour > 120 || now - cycle > 10 * DAY) return null;
  return { cycle, fhour };
}

export function gfsUrl({ cycle, fhour }, lat, lon) {
  const d = new Date(cycle * 1000);
  const ymd = d.toISOString().slice(0, 10).replace(/-/g, ""), hh = String(d.getUTCHours()).padStart(2, "0");
  const left = Math.floor(lon * 4) / 4, bottom = Math.floor(lat * 4) / 4;
  const levels = GFS_LEVELS.map((p) => `&lev_${p}_mb=on`).join("");
  return `${NOMADS}?dir=%2Fgfs.${ymd}%2F${hh}%2Fatmos&file=gfs.t${hh}z.pgrb2.0p25.f${String(fhour).padStart(3, "0")}`
    + `&var_HGT=on&var_RH=on&var_TMP=on&var_UGRD=on&var_VGRD=on${levels}`
    + `&subregion=&leftlon=${left}&rightlon=${left + 0.25}&toplat=${bottom + 0.25}&bottomlat=${bottom}`;
}

/** Sounding points [{ h, t, td, dir, kt, p }] from the decoded GRIB fields at (lat, lon). */
export function gfsProfile(fields, lat, lon) {
  const R = 6356766;
  const by = new Map();
  for (const f of fields) {
    if (f.surface !== "isobaric" || !f.name) continue;
    if (!by.has(f.level)) by.set(f.level, {});
    by.get(f.level)[f.name] = sampleField(f, lat, lon);
  }
  const out = [];
  for (const [pa, v] of by) {
    if ([v.HGT, v.TMP, v.RH, v.UGRD, v.VGRD].some((x) => x === undefined)) continue;
    const t = v.TMP - 273.15;
    // RH as GFS gives it; the dew point by the Magnus form over water (GFS's RH treatment below 0 C is not checked).
    const td = dewPoint(t, Math.min(1, Math.max(0.01, v.RH / 100)));
    const w = windFromUV(v.UGRD, v.VGRD);
    out.push({ h: R * v.HGT / (R - v.HGT), t, td, dir: w.dir, kt: w.kt, p: pa / 100 });
  }
  return out.sort((a, b) => a.h - b.h);
}

/** Sounding points from IEM's RAOB JSON. */
export function raobProfile(body) {
  const prof = body?.profiles?.[0]?.profile ?? [];
  return prof
    .filter((x) => [x.hght, x.tmpc, x.dwpc, x.drct, x.sknt].every((v) => typeof v === "number" && Number.isFinite(v)))
    .map((x) => ({ h: x.hght, t: x.tmpc, td: x.dwpc, dir: x.drct, kt: x.sknt, p: x.pres }));
}

/** A CSV line's fields, with double-quoted fields (which may hold commas). */
function csvLine(line) {
  const out = [];
  let cur = "", q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) { if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (c === '"') q = false; else cur += c; }
    else if (c === '"') q = true;
    else if (c === ",") { out.push(cur); cur = ""; }
    else cur += c;
  }
  out.push(cur);
  return out;
}
function csv(text) {
  const lines = text.trim().split(/\r?\n/).filter((l) => l && !l.startsWith("#"));
  if (!lines.length) return [];
  const head = csvLine(lines[0]);
  return lines.slice(1).map((l) => { const f = csvLine(l); return Object.fromEntries(head.map((h, i) => [h, f[i] ?? ""])); });
}
const iemTime = (s) => Date.parse(s.replace(" ", "T") + ":00Z") / 1000;

/** The METARs IEM's ASOS archive returned: [{ raw, time, lat, lon, elev }]. */
export function iemMetars(text) {
  return csv(text).filter((r) => r.metar && r.metar !== "M").map((r) => ({ raw: r.metar, time: iemTime(r.valid), lat: Number(r.lat), lon: Number(r.lon), elev: Number(r.elevation) }));
}

/** The TAF in force at T from IEM's TAF archive CSV: the last product issued at or before T, its rows joined. */
export function iemTaf(text, station, T) {
  const rows = csv(text);
  const products = new Map();
  for (const r of rows) { if (!products.has(r.product_id)) products.set(r.product_id, []); products.get(r.product_id).push(r); }
  let best = null;
  for (const [id, rs] of products) {
    const issued = iemTime(rs[0].valid);
    if (issued <= T && (!best || issued > best.issued)) best = { id, issued, rows: rs };
  }
  if (!best) return null;
  const d = new Date(best.issued * 1000);
  const ddhhmm = [d.getUTCDate(), d.getUTCHours(), d.getUTCMinutes()].map((n) => String(n).padStart(2, "0")).join("");
  const body = best.rows.map((r) => r.raw.trim().replace(/\s+/g, " ")).join(" ");
  return { raw: `TAF ${station} ${ddhhmm}Z ${body}`, issued: best.issued, product: best.id };
}

/** One upstream GET: its timeout, our User-Agent, the count. Throws WxError on a network failure or a timeout. */
async function get(ctx, url, what) {
  ctx.subrequests.push({ what, url });
  let res;
  try {
    res = await ctx.fetch(url, { headers: { "user-agent": UA, accept: "*/*" }, signal: AbortSignal.timeout(ctx.timeoutMs) });
  } catch (err) {
    const timeout = err?.name === "TimeoutError" || err?.name === "AbortError";
    throw new WxError(timeout ? 504 : 502, timeout ? "upstream-timeout" : "upstream-error", `${what}: ${timeout ? `no answer in ${ctx.timeoutMs / 1000} s` : String(err?.message ?? err)} (${new URL(url).host})`);
  }
  return res;
}

async function fetchMetar(ctx, station, T, live) {
  if (live || ctx.now - T <= AWC_DAYS * DAY) {
    const url = `${AWC}/metar?ids=${station}&format=json&hours=3${live ? "" : `&date=${iso(T + HOUR)}`}`;
    const res = await get(ctx, url, "METAR (AWC)");
    if (res.status === 204) return null;
    if (!res.ok) throw new WxError(502, "upstream-error", `METAR (AWC): HTTP ${res.status}`);
    const obs = await res.json().catch(() => null);
    if (!Array.isArray(obs)) throw new WxError(502, "upstream-error", "METAR (AWC): not a JSON list");
    const usable = obs.filter((o) => typeof o.rawOb === "string" && (live || o.obsTime <= T + 600)).sort((a, b) => b.obsTime - a.obsTime);
    const o = usable[0];
    return o ? { raw: o.rawOb, time: o.obsTime, lat: o.lat, lon: o.lon, elev: o.elev, source: "awc", url } : null;
  }
  const id = /^K[A-Z]{3}$/.test(station) ? station.slice(1) : station;
  const url = `${IEM}/cgi-bin/request/asos.py?station=${id}&data=metar&sts=${hourIso(T - 3 * HOUR)}&ets=${hourIso(T + HOUR)}&report_type=3,4&format=onlycomma&latlon=yes&elev=yes`;
  const res = await get(ctx, url, "METAR (IEM)");
  if (!res.ok) throw new WxError(502, "upstream-error", `METAR (IEM): HTTP ${res.status}`);
  const all = iemMetars(await res.text()).filter((m) => m.time <= T + 600).sort((a, b) => b.time - a.time);
  return all[0] ? { ...all[0], source: "iem", url } : null;
}

async function fetchTaf(ctx, station, T, live) {
  try {
    if (live || ctx.now - T <= AWC_DAYS * DAY) {
      const url = `${AWC}/taf?ids=${station}&format=json${live ? "" : `&date=${iso(T)}`}`;
      const res = await get(ctx, url, "TAF (AWC)");
      if (res.status === 204) return { taf: null, url, source: "awc" };
      if (!res.ok) return { taf: null, url, source: "awc", warning: `TAF (AWC): HTTP ${res.status}` };
      const list = await res.json().catch(() => null);
      const t = Array.isArray(list) ? list.filter((x) => typeof x.rawTAF === "string").sort((a, b) => Date.parse(b.issueTime) - Date.parse(a.issueTime))[0] : null;
      return { taf: t ? { raw: t.rawTAF, issued: Date.parse(t.issueTime) / 1000 } : null, url, source: "awc" };
    }
    const url = `${IEM}/cgi-bin/request/taf.py?station=${station}&sts=${hourIso(T - 12 * HOUR)}&ets=${hourIso(T + HOUR)}&fmt=csv`;
    const res = await get(ctx, url, "TAF (IEM)");
    if (!res.ok) return { taf: null, url, source: "iem", warning: `TAF (IEM): HTTP ${res.status}` };
    return { taf: iemTaf(await res.text(), station, T), url, source: "iem" };
  } catch (err) {
    if (err instanceof WxError) return { taf: null, url: null, source: null, warning: err.message };
    throw err;
  }
}

async function fetchRaob(ctx, lat, lon, T) {
  const site = nearestRaob(lat, lon);
  const launch = Math.min(Math.round(T / (12 * HOUR)) * 12 * HOUR, Math.floor(ctx.now / (12 * HOUR)) * 12 * HOUR);
  const url = `${IEM}/json/raob.py?station=${site.id}&ts=${iso(launch)}`;
  const res = await get(ctx, url, "sounding (IEM RAOB)");
  if (!res.ok) throw new WxError(502, "upstream-error", `sounding (IEM RAOB): HTTP ${res.status}`);
  const points = raobProfile(await res.json().catch(() => null));
  if (points.length < 3) throw new WxError(502, "upstream-error", `sounding (IEM RAOB): ${site.id} has no ${iso(launch)} launch`);
  return { source: "raob", points, url, site: site.id, siteKm: Math.round(site.km), valid: launch };
}

async function fetchProfile(ctx, lat, lon, T) {
  const run = gfsRun(T, ctx.now);
  const warnings = [];
  if (run) {
    const url = gfsUrl(run, lat, lon);
    try {
      const res = await get(ctx, url, "profile (GFS)");
      if (!res.ok) throw new WxError(502, "upstream-error", `profile (GFS): HTTP ${res.status}`);
      const fields = decodeGrib2(new Uint8Array(await res.arrayBuffer()));
      const ref = fields[0]?.refTime, fh = fields[0]?.forecastHours;
      if (ref !== run.cycle || fh !== run.fhour) throw new WxError(502, "upstream-error", `profile (GFS): the file is ${iso(ref)} f${fh}, ${iso(run.cycle)} f${run.fhour} was asked for`);
      const points = gfsProfile(fields, lat, lon);
      if (points.length < 3) throw new WxError(502, "upstream-error", "profile (GFS): fewer than 3 complete levels");
      return { source: "gfs", points, url, cycle: run.cycle, fhour: run.fhour, valid: run.cycle + run.fhour * HOUR, warnings };
    } catch (err) {
      warnings.push(`${err.message}; the nearest radiosonde was used instead`);
    }
  }
  try {
    return { ...(await fetchRaob(ctx, lat, lon, T)), warnings };
  } catch (err) {
    warnings.push(`${err.message}; the record has no levels aloft (surface only)`);
    return { source: "none", points: [], url: null, warnings };
  }
}

function canonical(url, now) {
  const allowed = new Set(["station", "time", "lat", "lon"]);
  for (const k of url.searchParams.keys()) if (!allowed.has(k)) throw new WxError(400, "unknown-parameter", `Unknown parameter “${k}”. /wx takes station or lat and lon, and time.`);
  const q = url.searchParams;
  if (q.has("lat") || q.has("lon")) {
    if (q.has("station")) throw new WxError(400, "bad-station", "Give station, or lat and lon: not both.");
    const lat = Number(q.get("lat")), lon = Number(q.get("lon"));
    if (!(Math.abs(lat) <= 90 && Math.abs(lon) <= 180) || !q.has("lat") || !q.has("lon")) throw new WxError(400, "bad-position", "lat and lon are degrees, -90..90 and -180..180.");
    const near = [];
    const skip = new Set();
    for (let i = 0; i < 3; i++) { const s = nearestStation(lat, lon, skip); if (!s) break; near.push(s); skip.add(s.icao); }
    if (!near.length || near[0].km > 300) throw new WxError(404, "no-station", `No station that reports within 300 km of ${lat}, ${lon}.`);
    return { ...canonicalAt(near[0].icao, q, now), near: near.filter((s) => s.km <= 300).map((s) => ({ icao: s.icao, km: Math.round(s.km * 10) / 10 })), at: { lat, lon } };
  }
  return canonicalAt((q.get("station") ?? "").toUpperCase(), q, now);
}

function canonicalAt(station, q, now) {
  if (!/^[A-Z][A-Z0-9]{3}$/.test(station)) throw new WxError(400, "bad-station", "station is a four-character ICAO identifier, such as KHPN.");
  const url = { searchParams: q };
  const raw = url.searchParams.get("time") ?? "live";
  if (raw === "live") return { station, live: true, T: Math.floor(now / HOUR) * HOUR, key: `${station}/live/${hourIso(now)}` };
  const m = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2})(:\d{2})?Z$/.exec(raw);
  const ms = m ? Date.parse(m[1] + (m[2] ?? ":00") + "Z") : NaN;
  if (!Number.isFinite(ms)) throw new WxError(400, "bad-time", "time is live or a UTC instant, YYYY-MM-DDTHH:MMZ.");
  const T = Math.round(ms / 1000 / HOUR) * HOUR;
  if (T > now + 1800) throw new WxError(400, "time-in-future", `${hourIso(T)} has not happened yet; /wx serves observations, not forecasts.`);
  if (T < Date.UTC(1990, 0, 1) / 1000) throw new WxError(400, "time-too-early", "Reports before 1990 are not served.");
  return { station, live: false, T, key: `${station}/${hourIso(T)}` };
}

/**
 * The handler. `opts`: fetch (upstream, default the global), cache (default caches.default when present), now (UTC
 * ms), waitUntil (to store in the cache after answering), timeoutMs.
 */
export async function handleWx(request, opts = {}) {
  if (request.method !== "GET" && request.method !== "HEAD") return new Response(null, { status: 405, headers: { allow: "GET, HEAD" } });
  const url = new URL(request.url);
  const nowMs = opts.now ?? Date.now();
  const ctx = { fetch: opts.fetch ?? globalThis.fetch.bind(globalThis), now: Math.floor(nowMs / 1000), timeoutMs: opts.timeoutMs ?? TIMEOUT_MS, subrequests: [] };
  const cache = opts.cache !== undefined ? opts.cache : globalThis.caches?.default ?? null;
  let req;
  try { req = canonical(url, ctx.now); } catch (e) { return errorResponse(e); }
  const cacheKey = new Request(`${url.origin}/wx/v${CACHE_VERSION}/${req.key}`);
  if (cache) {
    const hit = await cache.match(cacheKey);
    if (hit) { const h = new Headers(hit.headers); h.set("x-wx-cache", "hit"); return new Response(hit.body, { status: hit.status, headers: h }); }
  }
  let body, fellBack = false;
  try {
    // A position's nearest station may have no report for the hour: the next nearest, up to three.
    for (let i = 0; ; i++) {
      try { body = await build(ctx, req); break; } catch (e) {
        if (!(e instanceof WxError && e.code === "no-report" && req.near?.[i + 1])) throw e;
        const next = canonicalAt(req.near[i + 1].icao, url.searchParams, ctx.now);
        req = { ...next, near: req.near, at: req.at };
        fellBack = true;
      }
    }
  } catch (e) {
    if (e instanceof WxError) return errorResponse(e);
    return errorResponse(new WxError(500, "internal", String(e?.message ?? e)));
  }
  const old = !req.live && ctx.now - req.T >= 3 * HOUR;
  const cc = req.live ? "public, max-age=60, s-maxage=600" : old ? "public, max-age=2592000, s-maxage=2592000, immutable" : "public, max-age=60, s-maxage=600";
  body.cache = { key: req.key, cacheControl: cc };
  const res = json(body, 200, cc);
  res.headers.set("x-wx-cache", "miss");
  // A fallback's answer is another station's: not stored under the nearest one's key (that station had no report).
  if (cache && !fellBack) {
    const put = cache.put(cacheKey, res.clone());
    if (opts.waitUntil) opts.waitUntil(put); else await put;
  }
  return res;
}

async function build(ctx, req) {
  const { station, T, live } = req;
  const metar = await fetchMetar(ctx, station, T, live);
  if (!metar) throw new WxError(404, "no-report", `No METAR from ${station} within 3 hours before ${live ? "now" : hourIso(T)}.`);
  let decoded;
  try { decoded = decodeMetar(metar.raw); } catch (e) { throw new WxError(502, "bad-report", `${station}'s report could not be read: ${e.message}`); }
  let surface;
  try { surface = surfaceFromMetar(decoded); } catch (e) { throw new WxError(422, "incomplete-report", `${e.message}. The core needs temperature, dew point and altimeter.`); }
  const lat = Number(metar.lat), lon = Number(metar.lon), elevation = Math.round(Number(metar.elev));
  if (![lat, lon, elevation].every(Number.isFinite)) throw new WxError(502, "upstream-error", `${station}: the report came without the station's position`);
  const [tafResult, profile] = await Promise.all([fetchTaf(ctx, station, T, live), fetchProfile(ctx, lat, lon, live ? ctx.now : T)]);
  const time = live ? metar.time : T;
  const { levels, error } = levelsFrom(profile.points, elevation);
  const record = quantiseWx(completeWx({
    ...surface, station, time, lat, lon, elevation, levels,
    land: landAt(lat, lon) ?? "grass", turbulence: "auto", seed: seedFor(station, hourIso(T)),
    sources: { obs: metar.source, profile: profile.source },
  }));
  const blob = encodeWx(record);
  const mapped = mapWeather(record);
  let taf = null;
  if (tafResult.taf) {
    try { const d = decodeTaf(tafResult.taf.raw); taf = { raw: tafResult.taf.raw, issued: iso(tafResult.taf.issued), groups: d.groups.map((g) => ({ kind: g.kind, probability: g.probability, from: g.from, to: g.to, elements: g.elements })), unparsed: d.unparsed }; }
    catch (e) { taf = { raw: tafResult.taf.raw, issued: iso(tafResult.taf.issued), error: e.message }; }
  }
  const warnings = [...profile.warnings, ...(tafResult.warning ? [tafResult.warning] : [])];
  if (decoded.unparsed.length) warnings.push(`METAR groups not decoded: ${decoded.unparsed.join(" ")}`);
  const sources = [
    { use: "surface (METAR)", name: metar.source === "awc" ? "NOAA Aviation Weather Center Data API" : "Iowa Environmental Mesonet ASOS archive", url: metar.url, licence: LICENCE[metar.source] },
    tafResult.url ? { use: "forecast (TAF)", name: tafResult.source === "awc" ? "NOAA Aviation Weather Center Data API" : "Iowa Environmental Mesonet TAF archive", url: tafResult.url, licence: LICENCE[tafResult.source] } : null,
    profile.source === "gfs" ? { use: `levels aloft (GFS 0.25 deg ${iso(profile.cycle)} f${String(profile.fhour).padStart(3, "0")}, valid ${iso(profile.valid)})`, name: "NOAA NCEP GFS via NOMADS grib filter", url: profile.url, licence: LICENCE.gfs } : null,
    profile.source === "raob" ? { use: `levels aloft (radiosonde ${profile.site}, ${profile.siteKm} km away, launch ${iso(profile.valid)})`, name: "Iowa Environmental Mesonet RAOB archive", url: profile.url, licence: LICENCE.iem } : null,
  ].filter(Boolean);
  return {
    station, time: iso(time), requested: live ? "live" : hourIso(T),
    blob, scenario: mapped.scenario, clouds: mapped.clouds, atmosphere: mapped.atmosphere, wind: mapped.wind, briefing: mapped.briefing,
    record,
    metar: { raw: metar.raw, time: iso(metar.time), source: metar.source, elements: decoded.elements, remarks: decoded.remarks?.elements ?? [] },
    taf,
    profile: { source: profile.source, points: profile.points.length, levels: levels.length, thinningErrorK: Number(error.toFixed(2)), site: profile.site ?? null, valid: profile.valid ? iso(profile.valid) : null },
    sources, warnings,
    subrequests: ctx.subrequests.length,
    fetchedAt: iso(ctx.now),
  };
}

