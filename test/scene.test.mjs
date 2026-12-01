// The scene URL: every example round-trips, and the illegal ones name what is wrong.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createSky } from "../web/sky.js";
import {
  catalogFromWorld, parseScene, buildUrl, describeScene, usableWindow, ohioEclipse, solarDiscCovered, eclipseKind,
  angularSeparation, findSolarEclipse,
} from "../web/scene.js";
import { direction } from "../web/gfx/light.js";
import { elongation } from "../web/gfx/moon.js";

const read = (p) => JSON.parse(readFileSync(new URL(p, import.meta.url), "utf8"));
const regions = read("../web/world/regions.json");
const worlds = ["../web/world/world.json", "../web/world/nyc/world.json", "../web/world/kbab/world.json", "../web/world/bkl/world.json", "../web/world/conus/world.json"].map(read);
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
