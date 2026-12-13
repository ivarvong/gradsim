// GET /wx (worker/wx.js) with the network stubbed by the recorded fixtures (test/fixtures/wx/): the reduction, the
// sources, the subrequest count, the cache and every error. No test touches the network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { handleWx, gfsRun, gfsUrl, nearestRaob, iemTaf, gfsProfile } from "../worker/wx.js";
import worker from "../worker/index.js";
import { decodeWx } from "../web/wx/blob.js";
import { mapWeather } from "../web/wx/map.js";
import { decodeGrib2 } from "../worker/grib2.js";
import { checkContract } from "./support/wxcontract.mjs";

const fx = (name) => readFileSync(new URL(`./fixtures/wx/${name}`, import.meta.url));
const NOW_LIVE = Date.parse("2026-12-12T23:05:00Z");   // after the AWC fixture's 22:56 report; GFS 18Z f005 is the run

/** A fetch that answers from the fixtures by URL, records what was asked, and refuses anything else. */
function stub(over = {}) {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push(String(url));
    assert.equal(init.headers["user-agent"], "wx-client/1.0", "no identifying User-Agent");
    assert.ok(init.signal instanceof AbortSignal, "every subrequest has a timeout");
    const u = new URL(url);
    for (const [k, f] of Object.entries(over)) if (u.href.includes(k)) return f(u, init);
    if (u.host === "aviationweather.gov" && u.pathname === "/api/data/metar") return new Response(fx("awc_metar_khpn.json"));
    if (u.host === "aviationweather.gov" && u.pathname === "/api/data/taf") return new Response(fx("awc_taf_khpn.json"));
    if (u.host === "nomads.ncep.noaa.gov") return new Response(fx("gfs_khpn_2026121218_f005.grb2"));
    if (u.pathname === "/cgi-bin/request/asos.py") return new Response(fx("iem_asos_hpn.csv"));
    if (u.pathname === "/cgi-bin/request/taf.py") return new Response(fx("iem_taf_khpn.csv"));
    if (u.pathname === "/json/raob.py") return new Response(fx("iem_raob_okx.json"));
    throw new Error("unexpected URL " + url);
  };
  return { fetch, calls };
}
function memoryCache() {
  const m = new Map();
  return { m, match: async (req) => m.get(req.url)?.clone() ?? undefined, put: async (req, res) => { m.set(req.url, res.clone()); } };
}
const get = (q) => new Request(`https://gradsim.test/wx?${q}`);

test("live at KHPN: AWC METAR and TAF, GFS 18Z f005; 3 subrequests; a record that meets the contract", async () => {
  const s = stub(), cache = memoryCache();
  const res = await handleWx(get("station=KHPN"), { fetch: s.fetch, cache, now: NOW_LIVE });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "public, max-age=60, s-maxage=600");
  const b = await res.json();
  assert.equal(b.subrequests, 3);
  assert.equal(s.calls.length, 3);
  assert.match(s.calls[0], /^https:\/\/aviationweather\.gov\/api\/data\/metar\?ids=KHPN&format=json&hours=3$/);
  assert.ok(s.calls.some((c) => c.includes("gfs.20261212%2F18%2Fatmos&file=gfs.t18z.pgrb2.0p25.f005")), "the 18Z run, 5 h on: the latest at least 5 h old");
  assert.equal(b.metar.raw, "METAR KHPN 122256Z 00000KT 10SM CLR 03/M04 A3027 RMK AO2 SLP255 T00281039");
  assert.equal(b.time, "2026-12-12T22:56:00Z");
  assert.equal(b.profile.source, "gfs");
  assert.ok(b.profile.levels >= 8 && b.profile.levels <= 12, `${b.profile.levels} levels`);
  assert.match(b.taf.raw, /^TAF KHPN 122040Z/);
  assert.deepEqual(b.sources.map((x) => x.use.split(" ")[0]), ["surface", "forecast", "levels"]);
  for (const x of b.sources) { assert.match(x.url, /^https:\/\//); assert.match(x.licence, /public domain/i); }
  // The record: what the page flies. Decoding the blob gives the same record and the same mapping.
  const d = decodeWx(b.blob);
  assert.equal(d.ok, true);
  assert.deepEqual(d.state, b.record);
  assert.ok(b.blob.length < 300, `${b.blob.length} characters`);
  assert.deepEqual(mapWeather(d.state).scenario, b.scenario);
  checkContract(b.scenario);
  assert.equal(b.scenario[0], "wx station 113 1025.1 2.8 -3.9 0 0", "AWC's elevation (113 m), A3027, the T-group's tenths, calm");
  assert.equal(d.state.sources.obs, "awc");
  assert.equal(d.state.sources.profile, "gfs");
  // Levels: strictly above the field, rising, from the GFS profile.
  for (const l of d.state.levels) assert.ok(l.h > 113 + 50);
  assert.equal(b.briefing.category, "VFR");
  assert.equal(b.clouds.cover, 0, "CLR: no cumulus");
  // Second request: from the cache, no upstream call.
  const again = await handleWx(get("station=khpn&time=live"), { fetch: s.fetch, cache, now: NOW_LIVE + 20 * 60000 });
  assert.equal(again.headers.get("x-wx-cache"), "hit");
  assert.equal(s.calls.length, 3);
  assert.equal((await again.json()).blob, b.blob);
});

test("a past hour beyond AWC's 30 days: IEM METAR and TAF archives, the nearest radiosonde (KOKX), immutable", async () => {
  const s = stub(), cache = memoryCache();
  const res = await handleWx(get("station=KHPN&time=2024-07-24T00:00Z"), { fetch: s.fetch, cache, now: NOW_LIVE });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "public, max-age=2592000, s-maxage=2592000, immutable");
  const b = await res.json();
  assert.equal(b.subrequests, 3);
  assert.match(s.calls[0], /asos\.py\?station=HPN&data=metar&sts=2024-07-23T21:00Z&ets=2024-07-24T01:00Z&report_type=3,4/);
  assert.ok(s.calls.includes("https://mesonet.agron.iastate.edu/json/raob.py?station=KOKX&ts=2024-07-24T00:00:00Z"));
  assert.equal(b.metar.raw, "KHPN 232356Z 09003KT 10SM BKN024 BKN046 22/21 A3010 RMK AO2 SLP188 60012 T02220206 10261 20222 51011");
  assert.equal(b.time, "2024-07-24T00:00:00Z");
  assert.match(b.taf.raw, /^TAF KHPN 232340Z VRB03KT P6SM BKN025 FM240200 VRB03KT 5SM BR BKN015/, "the last product issued by the hour, reassembled");
  assert.equal(b.profile.source, "raob");
  assert.equal(b.profile.site, "KOKX");
  assert.match(b.sources[2].use, /radiosonde KOKX, \d+ km away/);
  const d = decodeWx(b.blob).state;
  assert.equal(d.station, "KHPN");
  assert.equal(d.elevation, 134);
  assert.equal(d.t, 22.2);
  assert.equal(d.td, 20.6);
  assert.deepEqual(d.clouds, [{ cover: "BKN", base: 2400, type: null }, { cover: "BKN", base: 4600, type: null }]);
  assert.equal(d.sources.obs, "iem");
  checkContract(b.scenario);
  assert.equal(b.briefing.category, "MVFR");
  // The worst miss of the twelve levels against the 31 recorded ones: 1.47 (dew point aloft at half weight, so about
  // 3 K of a noisy dew point near 4-6 km; temperature and wind are closer). Reported in the response, held under 2.
  assert.ok(b.profile.thinningErrorK < 2, `the twelve levels reproduce the sounding to ${b.profile.thinningErrorK} K`);
  console.log(`RAOB KOKX 2024-07-24 00Z: ${b.profile.points} points to ${b.profile.levels} levels, worst weighted miss ${b.profile.thinningErrorK} K`);
  assert.ok(b.clouds.deck > 0, "BKN024 on a 1.6 K spread is a deck");
});

test("a GFS failure falls back to the radiosonde (4 subrequests); a missing profile leaves a surface-only record", async () => {
  const s = stub({ "nomads.ncep.noaa.gov": () => new Response("<html>busy</html>", { status: 200 }) });
  const b = await (await handleWx(get("station=KHPN"), { fetch: s.fetch, cache: null, now: NOW_LIVE })).json();
  assert.equal(b.subrequests, 4);
  assert.equal(b.profile.source, "raob");
  assert.match(b.warnings[0], /no "GRIB".*radiosonde was used instead/);
  const t = stub({ "nomads.ncep.noaa.gov": () => new Response("", { status: 503 }), "raob.py": () => new Response('{"profiles":[]}') });
  const c = await (await handleWx(get("station=KHPN"), { fetch: t.fetch, cache: null, now: NOW_LIVE })).json();
  assert.equal(c.profile.source, "none");
  assert.equal(decodeWx(c.blob).state.levels.length, 0);
  assert.equal(c.warnings.length, 2);
  checkContract(c.scenario);
  // A GRIB from another run than the one asked for is refused, not used.
  const u = stub();
  const later = await (await handleWx(get("station=KHPN"), { fetch: u.fetch, cache: null, now: NOW_LIVE + 6 * 3600000 })).json();
  assert.equal(later.profile.source, "raob");
  assert.match(later.warnings[0], /the file is 2026-12-12T18:00:00Z f5, 2026-12-13T00:00:00Z f5 was asked for/);
});

test("errors are JSON with a code, never a hang, never cached", async () => {
  const s = stub(), cache = memoryCache();
  const call = async (q, o = {}) => { const r = await handleWx(get(q), { fetch: s.fetch, cache, now: NOW_LIVE, ...o }); return [r.status, await r.json(), r.headers.get("cache-control")]; };
  for (const [q, status, code] of [
    ["", 400, "bad-station"], ["station=HPN", 400, "bad-station"], ["station=KHPN&time=yesterday", 400, "bad-time"],
    ["station=KHPN&time=2027-01-01T00:00Z", 400, "time-in-future"], ["station=KHPN&time=1975-01-01T00:00Z", 400, "time-too-early"],
    ["station=KHPN&hours=3", 400, "unknown-parameter"],
  ]) {
    const [st, body, cc] = await call(q);
    assert.equal(st, status, q);
    assert.equal(body.error, code, q);
    assert.ok(body.message.length > 10);
    assert.equal(cc, "no-store");
  }
  const none = stub({ "api/data/metar": () => new Response(null, { status: 204 }) });
  let [st, body] = await call("station=KXYZ", { fetch: none.fetch });
  assert.equal(st, 404); assert.equal(body.error, "no-report");
  const down = stub({ "api/data/metar": () => new Response("err", { status: 500 }) });
  [st, body] = await call("station=KHPN", { fetch: down.fetch });
  assert.equal(st, 502); assert.equal(body.error, "upstream-error");
  // An upstream that never answers: the AbortSignal ends it.
  const hang = stub({ "api/data/metar": (u, init) => new Promise((_, reject) => init.signal.addEventListener("abort", () => reject(init.signal.reason))) });
  const t0 = Date.now();
  [st, body] = await call("station=KHPN", { fetch: hang.fetch, timeoutMs: 50 });
  assert.equal(st, 504); assert.equal(body.error, "upstream-timeout");
  assert.ok(Date.now() - t0 < 2000);
  const nodew = stub({ "api/data/metar": () => new Response(JSON.stringify([{ rawOb: "KHPN 122256Z 00000KT 10SM CLR A3027", obsTime: 1797116160, lat: 41, lon: -73, elev: 100 }])) });
  [st, body] = await call("station=KHPN", { fetch: nodew.fetch });
  assert.equal(st, 422); assert.equal(body.error, "incomplete-report");
  assert.equal(cache.m.size, 0, "no error was cached");
  assert.equal((await handleWx(new Request("https://gradsim.test/wx?station=KHPN", { method: "POST" }), { fetch: s.fetch, cache })).status, 405);
});

test("a TAF failure does not fail the weather; a recent hour is cached for 10 minutes only", async () => {
  const s = stub({ "api/data/taf": () => new Response("", { status: 500 }) });
  const res = await handleWx(get("station=KHPN&time=2026-12-12T22:00Z"), { fetch: s.fetch, cache: null, now: NOW_LIVE });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "public, max-age=60, s-maxage=600");
  const b = await res.json();
  assert.equal(b.taf, null);
  assert.match(b.warnings.join(" "), /TAF \(AWC\): HTTP 500/);
  assert.equal(b.metar.raw, "METAR KHPN 122156Z 00000KT 10SM CLR 04/M04 A3025 RMK AO2 SLP249 T00441044", "the report at or before the hour (+10 min)");
  assert.match(s.calls[0], /&date=2026-12-12T23:00:00Z$/);
});

test("the pieces: GFS run choice, the request URL, the nearest radiosonde, the IEM TAF, the GRIB profile", () => {
  const T = Date.parse("2026-12-12T23:00:00Z") / 1000;
  assert.deepEqual(gfsRun(T, T + 300), { cycle: Date.parse("2026-12-12T18:00:00Z") / 1000, fhour: 5 });
  assert.deepEqual(gfsRun(T - 3 * 3600, T + 300), { cycle: Date.parse("2026-12-12T18:00:00Z") / 1000, fhour: 2 });
  assert.equal(gfsRun(T - 11 * 86400, T), null, "NOMADS keeps 10 days");
  assert.equal(gfsRun(T + 3600, T), null);
  const url = gfsUrl({ cycle: Date.parse("2026-12-12T18:00:00Z") / 1000, fhour: 5 }, 41.0624, -73.7045);
  // The URL the fixture was recorded from with curl --http1.1.
  assert.equal(url, "https://nomads.ncep.noaa.gov/cgi-bin/filter_gfs_0p25.pl?dir=%2Fgfs.20261212%2F18%2Fatmos&file=gfs.t18z.pgrb2.0p25.f005&var_HGT=on&var_RH=on&var_TMP=on&var_UGRD=on&var_VGRD=on&lev_1000_mb=on&lev_975_mb=on&lev_950_mb=on&lev_925_mb=on&lev_900_mb=on&lev_850_mb=on&lev_800_mb=on&lev_750_mb=on&lev_700_mb=on&lev_600_mb=on&lev_500_mb=on&subregion=&leftlon=-73.75&rightlon=-73.5&toplat=41.25&bottomlat=41");
  assert.match(url, /leftlon=-73.75&rightlon=-73.5&toplat=41.25&bottomlat=41$/);
  assert.equal(nearestRaob(41.0624, -73.7045).id, "KOKX");
  assert.equal(nearestRaob(39.136, -121.437).id, "KOAK");
  assert.equal(nearestRaob(41.5179, -81.6826).id, "KPIT");
  const taf = iemTaf(fx("iem_taf_khpn.csv").toString(), "KHPN", Date.parse("2024-07-23T20:00:00Z") / 1000);
  assert.match(taf.raw, /^TAF KHPN 231939Z 18005KT P6SM BKN020 OVC050 FM232300/);
  const prof = gfsProfile(decodeGrib2(fx("gfs_khpn_2026121218_f005.grb2")), 41.0624, -73.7045);
  assert.equal(prof.length, 11);
  for (let k = 1; k < prof.length; k++) assert.ok(prof[k].h > prof[k - 1].h && prof[k].p < prof[k - 1].p);
  for (const p of prof) assert.ok(p.td <= p.t + 1e-9);
});

test("the Worker routes /wx", async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error("no network in tests"); };
  try {
    const res = await worker.fetch(new Request("https://gradsim.test/wx?station=no"), {}, { waitUntil() {} });
    assert.equal(res.status, 400);
    assert.equal((await res.json()).error, "bad-station");
  } finally { globalThis.fetch = realFetch; }
});

test("a position finds the nearest station that reports; land cover from NLCD; bad positions are refused", async () => {
  const s = stub(), cache = memoryCache();
  // HPN's runway 16 threshold is about 1.6 km from KHPN's reference point: the nearest station.
  const res = await handleWx(get("lat=41.0613&lon=-73.7027"), { fetch: s.fetch, cache, now: NOW_LIVE });
  assert.equal(res.status, 200);
  const b = await res.json();
  assert.equal(b.station, "KHPN");
  assert.match(s.calls[0], /ids=KHPN/);
  // White Plains' 0.1 degree cell is mostly developed (NLCD 22-24): urban.
  assert.equal(decodeWx(b.blob).state.land, "urban");
  assert.ok(b.scenario.includes("wx land urban"));
  // The station's own request is now a hit: a position shares its station's entry.
  const again = await handleWx(get("station=KHPN"), { fetch: s.fetch, cache, now: NOW_LIVE });
  assert.equal(again.headers.get("x-wx-cache"), "hit");
  for (const q of ["lat=41&lon=-500", "lat=41", "lat=41&lon=-73&station=KHPN", "lat=0&lon=-150"]) {
    const r = await handleWx(get(q), { fetch: s.fetch, cache, now: NOW_LIVE });
    assert.ok(r.status === 400 || r.status === 404, `${q}: ${r.status}`);
    assert.ok((await r.json()).error);
  }
});
