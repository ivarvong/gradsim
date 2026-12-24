// The scene URL: every example round-trips, and the illegal ones name what is wrong.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createSky } from "../web/sky.js";
import {
  catalogFromWorld, parseScene, buildUrl, describeScene, usableWindow, ohioEclipse, solarDiscCovered, eclipseKind,
  angularSeparation, findSolarEclipse, weatherOf, SCENARIOS,
} from "../web/scene.js";
import { encodeWx } from "../web/wx/blob.js";
import { wxScenarioText } from "../web/wx/map.js";
import { presetWeather } from "../web/wx/presets.js";
import { checkContract } from "./support/wxcontract.mjs";
import { direction } from "../web/gfx/light.js";
import { elongation } from "../web/gfx/moon.js";

const read = (p) => JSON.parse(readFileSync(new URL(p, import.meta.url), "utf8"));
const regions = read("../web/world/regions.json");
const worlds = regions.regions.map(r => read("../web/world/" + r.manifest));
const catalog = catalogFromWorld(regions, worlds[0].ephemeris);

test("the ephemeris window is one bake, shared by every region", () => {
  const usable = usableWindow(worlds[0].ephemeris.covers);
  assert.deepEqual(usable, ["2024-02-29T00:00:00Z", "2028-01-05T00:00:00Z"]);
  for (const w of worlds) {
    assert.equal(w.ephemeris.first_block, worlds[0].ephemeris.first_block);
    assert.equal(w.ephemeris.blocks, worlds[0].ephemeris.blocks);
    assert.deepEqual(w.ephemeris.covers, worlds[0].ephemeris.covers);
    assert.equal(w.ephemeris.sha256, worlds[0].ephemeris.sha256);
  }
  assert.deepEqual(catalog.regions.map((r) => r.id), regions.regions.map((r) => r.id));
  assert.deepEqual(catalog.presets.map((p) => p.id), regions.presets.map((p) => p.id));
  for (const r of regions.regions) {
    const c = catalog.regions.find((x) => x.id === r.id);
    assert.deepEqual(c.bounds, r.bounds);
    assert.deepEqual(c.modes, r.modes);
  }
});

function roundTrip(search) {
  const a = parseScene(search, catalog);
  assert.equal(a.ok, true, a.ok ? "" : a.error.message);
  const b = parseScene(buildUrl(a.scene), catalog);
  assert.equal(b.ok, true, b.ok ? "" : b.error.message);
  assert.deepEqual(b.scene, a.scene);
  assert.equal(describeScene(a.scene, catalog).length > 10, true);
  return a.scene;
}

test("a query with no scene is the launcher, and the flight tools still open the airplane", () => {
  assert.equal(parseScene("", catalog).scene.kind, "home");
  assert.equal(parseScene("?", catalog).scene.kind, "home");
  assert.equal(roundTrip("?quality=low").kind, "flight");
  assert.equal(roundTrip("?count=1").kind, "flight");
  assert.equal(roundTrip("?mode=flight").place, "hpn");
  assert.equal(roundTrip("?vehicle=sr71&start=final").vehicle, "sr71");
  assert.equal(roundTrip("?vehicle=sr71&start=final").start, "final");
  for (const start of ["downwind", "power180", "ils"]) {
    assert.equal(roundTrip("?mode=flight&place=kjac&start=" + start + "&show=energy,pattern").start, start);
    assert.equal(parseScene("?mode=flight&vehicle=sr71&start=" + start, catalog).ok, false);
  }
  assert.equal(parseScene("?mode=flight&place=bkl&start=ils", catalog).ok, false);
  assert.equal(roundTrip("?place=kbab&mode=flight").place, "kbab");
  assert.equal(roundTrip("?place=nyc").kind, "observe");
  assert.equal(roundTrip("?place=nyc").place, "nyc");
  assert.equal(roundTrip("?mode=observer").kind, "observe");
  const preset = roundTrip("?preset=wtc-moonrise-2026-11-24&quality=low");
  assert.equal(preset.kind, "observe");
  assert.equal(preset.place, "nyc");
  assert.equal(preset.time, "2026-11-24T21:10:04Z");
  assert.equal(preset.tools.quality, "low");
  const live = roundTrip("?preset=wtc-moonrise-2026-11-24&live=1");
  assert.equal(live.live, true);
  assert.equal(live.time, "2026-11-24T21:10:04Z");
  const liveUrl = new URLSearchParams(buildUrl(live).slice(1));
  assert.equal(liveUrl.get("live"), "1");
  assert.equal(liveUrl.has("t"), false);
});

test("Ohio totality is a sky URL, and flying it is refused in words", () => {
  const watch = roundTrip("?mode=observe&place=conus&lat=41.4993&lon=-81.6944&h=200&bearing=222&el=48.5&fov=2&t=2024-04-08T19:12:00Z&rate=20");
  assert.equal(watch.kind, "observe");
  assert.equal(watch.place, "conus");
  assert.equal(watch.time, "2024-04-08T19:12:00Z");
  const fly = parseScene("?mode=flight&vehicle=c172&place=conus&lat=41.4993&lon=-81.6944&h=1500&t=2024-04-08T19:14:00Z", catalog);
  assert.equal(fly.ok, false);
  assert.equal(fly.error.code, "flight-not-baked");
  assert.match(fly.error.message, /not flown/);
  assert.match(fly.error.message, /hpn/);
  assert.match(fly.error.hint, /mode=observe/);
  const pair = ohioEclipse(catalog);
  assert.equal(parseScene(pair.watch, catalog).ok, true);
  assert.equal(pair.watch.includes("place=conus"), true);
  const flown = parseScene(pair.fly, catalog);
  assert.equal(flown.ok, true, flown.ok ? "" : flown.error.message);
  assert.equal(flown.scene.kind, "flight");
  assert.equal(flown.scene.place, "bkl");
  assert.equal(flown.scene.view, "cockpit");
  assert.equal(flown.scene.h, 3000);
  const above = parseScene(pair.above, catalog);
  assert.equal(above.ok, true, above.ok ? "" : above.error.message);
  assert.equal(above.scene.vehicle, "sr71");
  assert.equal(above.scene.place, "bkl");
  assert.equal(above.scene.h, 22860);
  assert.equal(above.scene.view, "chase");
});

test("a point or a time the bake does not have is an error, not a guess", () => {
  const old = parseScene("?mode=flight&t=2020-01-01T00:00:00Z", catalog);
  assert.equal(old.ok, false);
  assert.match(old.error.message, /2024-02-29T00:00:00Z/);
  const spain = parseScene("?mode=observe&lat=64.1466&lon=-21.9426&t=2026-08-12T17:47:00Z", catalog);
  assert.equal(spain.ok, false);
  assert.equal(spain.error.code, "outside-coverage");
  assert.match(spain.error.message, /Iceland/);
  const junk = parseScene("?mode=teleport", catalog);
  assert.equal(junk.ok, false);
  assert.match(junk.error.message, /Unknown mode/);
  const both = parseScene("?mode=observe&vehicle=c172", catalog);
  assert.equal(both.ok, false);
  assert.match(both.error.message, /no vehicle/);
  const orbitPlace = parseScene("?mode=orbit&place=hpn", catalog);
  assert.equal(orbitPlace.ok, false);
  const unknown = parseScene("?foo=1", catalog);
  assert.equal(unknown.error.code, "unknown-parameter");
});

test("every parameter the flight page reads is one a link may carry", () => {
  const page = readFileSync(new URL("../web/flight-page.js", import.meta.url), "utf8");
  const keys = new Set([...page.matchAll(/\bparams\.(?:get|has)\("(\w+)"\)/g)].map((m) => m[1]));
  assert.ok(keys.size > 15, `${keys.size} found`);
  for (const k of keys) assert.notEqual(parseScene(`?${k}=1`, catalog).error?.code, "unknown-parameter", k);
});

test("the orbit URL round-trips, and a Hohmann setup is not a place", () => {
  const leo = roundTrip("?mode=orbit");
  assert.equal(leo.kind, "orbit");
  assert.equal(leo.alt, 400000);
  assert.equal(leo.spd, null);
  assert.equal(leo.setup, "leo");
  const burn = roundTrip("?mode=orbit&setup=hohmann&warp=60");
  assert.equal(burn.setup, "hohmann");
  assert.equal(burn.warp, 60);
});

test("two discs: clear, partial, total, and the angle matches the light model", () => {
  assert.equal(solarDiscCovered(1, 0.266, 0.28), 0);
  assert.equal(eclipseKind(1, 0.266, 0.28), "none");
  const partial = solarDiscCovered(0.2, 0.266, 0.28);
  assert.ok(partial > 0.5 && partial < 1, partial);
  assert.equal(eclipseKind(0.2, 0.266, 0.28), "partial");
  assert.equal(solarDiscCovered(0.003, 0.266, 0.28), 1);
  assert.equal(eclipseKind(0.003, 0.266, 0.28), "total");
  const a = { azimuth: 10, altitude: 40 }, b = { azimuth: 12, altitude: 41 };
  const via = angularSeparation(a, b);
  const viaLight = elongation(direction(a), direction(b));
  assert.ok(Math.abs(via - viaLight) < 1e-9, `${via} ${viaLight}`);
});

test("Cleveland sees a total eclipse on 8 Apr 2024, inside the widened ephemeris", () => {
  const buf = readFileSync(new URL("../web/world/" + worlds[0].ephemeris.file, import.meta.url));
  const bytes = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  const sky = createSky(bytes, worlds[0].ephemeris);
  const at = (ms) => {
    const s = sky.at(new Date(ms), 41.4993, -81.6944, 200);
    return { sepDeg: angularSeparation({ azimuth: s.sun.azimuth, altitude: s.sun.trueAltitude }, { azimuth: s.moon.azimuth, altitude: s.moon.trueAltitude }), sunAlt: s.sun.altitude, sunR: s.sunRadius, moonR: s.moonRadius };
  };
  const t0 = performance.now();
  const hit = findSolarEclipse({ fromMs: Date.parse("2024-04-08T00:00:00Z"), toMs: Date.parse("2024-04-09T00:00:00Z"), at });
  const ms = performance.now() - t0;
  assert.ok(hit, "no eclipse");
  assert.equal(hit.kind, "total");
  assert.equal(hit.time.slice(0, 10), "2024-04-08");
  assert.ok(hit.covered === 1, hit.covered);
  assert.ok(ms < 5000, `search took ${ms.toFixed(0)} ms`);
  console.log(`ohio eclipse: ${hit.time} separation ${hit.sepDeg.toFixed(4)} deg, sun altitude ${hit.sunAlt.toFixed(2)} deg, covered ${hit.covered}, search ${ms.toFixed(0)} ms`);
});

test("a built URL says its version, and a later version is refused rather than guessed at", () => {
  assert.equal(buildUrl(parseScene("?mode=flight", catalog).scene, catalog), "?mode=flight&v=1");
  assert.equal(buildUrl(parseScene("?place=nyc", catalog).scene, catalog).endsWith("&v=1"), true);
  assert.equal(buildUrl(parseScene("?mode=orbit", catalog).scene, catalog), "?mode=orbit&v=1");
  assert.equal(buildUrl(parseScene("", catalog).scene, catalog), "?", "the launcher is the empty query");
  assert.equal(roundTrip("?mode=flight&v=1").kind, "flight");
  assert.equal(parseScene("?v=1", catalog).scene.kind, "home", "a version by itself names no scene");
  assert.equal(roundTrip("?v=1&quality=low").kind, "flight");
  const later = parseScene("?mode=flight&v=2", catalog);
  assert.equal(later.ok, false);
  assert.equal(later.error.code, "bad-version");
  assert.match(later.error.message, /version 1/);
});

test("the default place is the catalog's, not a name in the code", () => {
  const hpn = parseScene("?mode=flight", catalog).scene, kbab = parseScene("?mode=flight&place=kbab", catalog).scene;
  assert.equal(catalog.defaultPlace, "hpn");
  assert.equal(buildUrl(hpn, catalog), "?mode=flight&v=1");
  assert.equal(buildUrl(kbab, catalog), "?mode=flight&place=kbab&v=1");
  // Another bake, another default: the same scenes still say where they are.
  const moved = { ...catalog, defaultPlace: "kbab" };
  assert.equal(buildUrl(hpn, moved), "?mode=flight&place=hpn&v=1");
  assert.equal(buildUrl(kbab, moved), "?mode=flight&v=1");
  assert.equal(parseScene("?mode=flight", moved).scene.place, "kbab");
  // Without a catalog nothing is assumed.
  assert.equal(buildUrl(hpn), "?mode=flight&place=hpn&v=1");
});

test("the start of a flight is whole: scenario, wet runway and layers are scene, and round-trip", () => {
  const gusty = roundTrip("?mode=flight&scenario=gusty&wet=0.6&hide=clouds,objects");
  assert.equal(gusty.scenario, "gusty");
  assert.equal(gusty.wet, 0.6);
  assert.deepEqual(gusty.hide, ["clouds", "objects"]);
  assert.equal(buildUrl(gusty, catalog), "?mode=flight&scenario=gusty&wet=0.6&hide=clouds,objects&v=1");
  assert.equal(roundTrip("?mode=flight").scenario, "calm");
  assert.equal(roundTrip("?scenario=hot").kind, "flight", "a scenario is something only an aircraft has");
  assert.equal(roundTrip("?wet=1").kind, "flight");
  assert.match(describeScene(gusty, catalog), /scenario gusty/);
  for (const [bad, code] of [["?mode=flight&scenario=typhoon", "bad-parameter"], ["?mode=flight&wet=2", "bad-parameter"], ["?mode=flight&wet=damp", "bad-parameter"],
    ["?mode=flight&vehicle=sr71&scenario=gusty", "illegal-combination"], ["?mode=observe&place=nyc&scenario=gusty", "illegal-combination"], ["?mode=observe&place=nyc&wet=1", "illegal-combination"],
    ["?mode=orbit&wet=1", "illegal-combination"], ["?mode=flight&hide=fog", "bad-parameter"], ["?mode=flight&hide=clouds,clouds", "bad-parameter"],
    ["?mode=flight&hide=clouds&show=clouds", "illegal-combination"], ["?mode=orbit&hide=clouds", "illegal-combination"], ["?mode=flight&paused=1", "illegal-combination"]]) {
    const r = parseScene(bad, catalog);
    assert.equal(r.ok, false, bad);
    assert.equal(r.error.code, code, bad);
  }
  assert.deepEqual(catalog.scenarios.map((sc) => sc.id), ["calm", "xwind", "gusty", "hot", "efato"]);
});

test("weather: wx (live, a station, a station at an hour, a preset) and wxs (a record), C172 flights only", () => {
  const live = roundTrip("?mode=flight&wx=live");
  assert.equal(live.wx, "live");
  assert.equal(live.time, null, "live keeps the page's clock");
  assert.deepEqual(weatherOf(live), { fetch: "/wx?station=KHPN&time=live", live: true });
  assert.equal(weatherOf(roundTrip("?mode=flight&place=kbab&wx=live")).fetch, "/wx?station=KBAB&time=live");
  const hour = roundTrip("?wx=KHPN@2024-07-24T00:00Z");
  assert.equal(hour.kind, "flight", "weather is something only an aircraft flies in");
  assert.equal(hour.time, "2024-07-24T00:00:00Z", "without t the light is the weather's hour");
  assert.equal(weatherOf(hour).fetch, "/wx?station=KHPN&time=2024-07-24T00:00:00Z");
  assert.equal(buildUrl(hour, catalog), "?mode=flight&wx=KHPN@2024-07-24T00:00Z&t=2024-07-24T00:00:00Z&v=1");
  assert.equal(roundTrip("?mode=flight&wx=KHPN@2024-07-24T00:00Z&t=2024-07-24T12:00:00Z").time, "2024-07-24T12:00:00Z", "t is the light, and may differ");
  // A preset is its own record, at the flight's field, with its own hour.
  const cavu = roundTrip("?mode=flight&wx=cavu&scenario=efato");
  assert.equal(cavu.time, "2026-10-10T16:00:00Z");
  const rec = weatherOf(cavu).record;
  assert.equal(rec.elevation, 134);
  assert.equal(rec.sources.obs, "synthetic");
  assert.match(describeScene(cavu, catalog), /weather cavu/);
  assert.deepEqual(catalog.weather.map((p) => p.id), ["cavu", "summer-thermals", "marine-layer", "cold-front-gusty", "inversion-haze", "microburst"]);
  // A fetched record in the link: the same air with no fetch.
  const wxs = encodeWx(presetWeather("summer-thermals"));
  const linked = roundTrip(`?mode=flight&wxs=${wxs}`);
  assert.equal(linked.wxs, wxs);
  assert.equal(linked.time, "2026-07-15T18:00:00Z");
  assert.deepEqual(weatherOf(linked).record, presetWeather("summer-thermals"));
  const named = encodeWx({ ...presetWeather("cavu"), station: "KHPN", time: Date.parse("2024-07-24T00:00:00Z") / 1000 });
  assert.equal(roundTrip(`?mode=flight&wx=KHPN@2024-07-24T00:00Z&wxs=${named}`).wxs, named);
  for (const [bad, code] of [
    ["?mode=flight&wx=typhoon", "bad-parameter"], ["?mode=flight&wx=khpn", "bad-parameter"], ["?mode=flight&wx=KHPN@2024-02-30T00:00Z", "bad-parameter"],
    ["?mode=flight&wx=KHPN@2024-07-24T00:00", "bad-parameter"], ["?mode=flight&vehicle=sr71&wx=live", "illegal-combination"],
    ["?mode=flight&wx=live&scenario=gusty", "illegal-combination"], ["?mode=flight&wx=cavu&scenario=hot", "illegal-combination"], ["?mode=flight&wx=cavu&scenario=xwind", "illegal-combination"],
    ["?mode=observe&place=nyc&wx=live", "illegal-combination"], ["?mode=orbit&wx=live", "illegal-combination"],
    [`?mode=flight&wx=cavu&wxs=${wxs}`, "illegal-combination"], [`?mode=flight&wx=live&wxs=${wxs}`, "illegal-combination"],
    [`?mode=flight&wx=KBAB@2024-07-24T00:00Z&wxs=${named}`, "wx-mismatch"], [`?mode=flight&wx=KHPN@2024-07-25T00:00Z&wxs=${named}`, "wx-mismatch"],
    [`?mode=flight&wxs=${wxs.slice(0, -3)}AAA`, "bad-wx"], ["?mode=flight&wx=KHPN@2021-07-24T00:00Z", "outside-ephemeris"],
  ]) {
    const r = parseScene(bad, catalog);
    assert.equal(r.ok, false, bad);
    assert.equal(r.error.code, code, `${bad}: ${r.error.message}`);
  }
});

test("a wx scenario keeps the preset's failure and loading lines and drops its weather; the lines meet the contract", () => {
  for (const p of catalog.weather) {
    const text = wxScenarioText(SCENARIOS.find((s) => s.id === "efato").text, presetWeather(p.id));
    const lines = text.split("\n");
    assert.equal(lines[0], "fail engine above 400");
    checkContract(lines.slice(1));
  }
  // A state saved under a preset's weather is checked against that scenario text's hash.
  const scene = parseScene("?mode=flight&wx=marine-layer", catalog).scene;
  assert.ok(weatherOf(scene).record);
});

test("a sky link can be the held instant, with its layers", () => {
  const held = roundTrip("?mode=observe&place=conus&lat=41.4993&lon=-81.6944&h=200&bearing=222&el=48.5&fov=2&show=clouds&t=2024-04-08T19:15:14Z&rate=20&paused=1");
  assert.equal(held.paused, true);
  assert.equal(held.live, false);
  assert.deepEqual(held.show, ["clouds"]);
  assert.match(buildUrl(held, catalog), /&show=clouds&t=2024-04-08T19:15:14Z&rate=20&paused=1&v=1$/);
  assert.equal(roundTrip("?place=nyc&t=2026-11-24T21:10:04Z").paused, false);
  assert.equal(parseScene("?place=nyc&live=1&paused=1", catalog).error.code, "illegal-combination");
  assert.equal(parseScene("?place=nyc&paused=yes", catalog).error.code, "bad-parameter");
  // Paused with no time is paused now: not live, so the page writes the instant it holds.
  assert.equal(parseScene("?place=nyc&paused=1", catalog).scene.live, false);
});

test("a vehicle chooses flight, also with a place: the SR-71 at Beale", () => {
  const beale = roundTrip("?vehicle=sr71&place=kbab");
  assert.equal(beale.kind, "flight");
  assert.equal(beale.vehicle, "sr71");
  assert.equal(beale.place, "kbab");
  assert.equal(buildUrl(beale, catalog), "?mode=flight&place=kbab&vehicle=sr71&v=1");
  for (const start of ["downwind", "power180", "ils"]) {
    assert.equal(roundTrip("?mode=flight&place=kjac&start=" + start + "&show=energy,pattern").start, start);
    assert.equal(parseScene("?mode=flight&vehicle=sr71&start=" + start, catalog).ok, false);
  }
  assert.equal(parseScene("?mode=flight&place=bkl&start=ils", catalog).ok, false);
  assert.equal(roundTrip("?place=kbab&start=final").kind, "flight");
  for (const start of ["downwind", "power180", "ils"]) {
    assert.equal(roundTrip("?mode=flight&place=kjac&start=" + start + "&show=energy,pattern").start, start);
    assert.equal(parseScene("?mode=flight&vehicle=sr71&start=" + start, catalog).ok, false);
  }
  assert.equal(parseScene("?mode=flight&place=bkl&start=ils", catalog).ok, false);
  assert.equal(roundTrip("?place=kbab&view=chase").kind, "flight");
  for (const start of ["downwind", "power180", "ils"]) {
    assert.equal(roundTrip("?mode=flight&place=kjac&start=" + start + "&show=energy,pattern").start, start);
    assert.equal(parseScene("?mode=flight&vehicle=sr71&start=" + start, catalog).ok, false);
  }
  assert.equal(parseScene("?mode=flight&place=bkl&start=ils", catalog).ok, false);
  assert.equal(roundTrip("?place=kbab").kind, "observe", "a place alone is still the sky");
  // A vehicle somewhere with no runway is the flight error, which names where to fly, not "observe mode has no vehicle".
  const nyc = parseScene("?vehicle=sr71&place=nyc", catalog);
  assert.equal(nyc.error.code, "flight-not-baked");
  // The launcher's chips are scenes, and each is the place and vehicle its label says.
  const launcher = readFileSync(new URL("../web/launcher.js", import.meta.url), "utf8");
  const chips = [...launcher.matchAll(/\["(\?[^"]*)", "([^"]+)"\]/g)].map((m) => [m[1], m[2]]);
  assert.ok(chips.length >= 3, `found ${chips.length} chips`);
  for (const [query] of chips) assert.equal(parseScene(query, catalog).ok, true, query);
  const sr71 = parseScene(chips.find(([, label]) => label === "SR-71A")[0], catalog).scene;
  assert.deepEqual([sr71.kind, sr71.vehicle, sr71.place], ["flight", "sr71", "kbab"]);
  const bealeChip = parseScene(chips.find(([, label]) => label === "Beale")[0], catalog).scene;
  assert.deepEqual([bealeChip.kind, bealeChip.place], ["flight", "kbab"]);
});
