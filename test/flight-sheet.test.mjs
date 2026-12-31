// The Flight sheet's questions and the address their answers make (web/flight-sheet.js), against the real catalog and sky.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { vehicleOptions, startOptions, weatherOptions, timeOptions, dayTimes, flightAddress, placeName } from "../web/flight-sheet.js";
import { catalogFromWorld, parseScene, SCENARIOS } from "../web/scene.js";
import { PRESETS } from "../web/wx/presets.js";
import { fleet } from "../web/aircraft/fleet.js";
import { createSky } from "../web/sky.js";

const read = (p) => readFileSync(new URL("../web/world/" + p, import.meta.url)), world = JSON.parse(read("world.json"));
const catalog = catalogFromWorld(JSON.parse(read("regions.json")), world.ephemeris), scene = (q) => { const p = parseScene(q, catalog); assert.ok(p.ok, q + ": " + p.error?.message); return p.scene; };

test("every answer the sheet offers is a flight the page opens, for every vehicle", () => {
  for (const { id, weather } of fleet) {
    const from = scene("?mode=flight&vehicle=" + id);
    for (const [start] of startOptions(catalog, id, "hpn", "runway")) {
      const to = scene(flightAddress(from, { start }, catalog));
      assert.equal(`${to.place}/${to.start}`, start); assert.equal(to.vehicle, id);
    }
    for (const [vehicle] of vehicleOptions()) assert.equal(scene(flightAddress(from, { vehicle }, catalog)).vehicle, vehicle);
    if (weather) for (const [w] of weatherOptions("calm", null)) { const to = scene(flightAddress(from, { weather: w }, catalog)); assert.equal(w.startsWith("wx:") ? "wx:" + to.wx : to.scenario, w); }
  }
});

test("a flight the sheet does not offer is still named as it is, and an offered one is not listed twice", () => {
  assert.deepEqual(startOptions(catalog, "c172", "kjac", "ils")[0], ["kjac/ils", "Jackson Hole, ILS final"]);
  assert.equal(startOptions(catalog, "c172", "hpn", "runway").filter(([v]) => v === "hpn/runway").length, 1);
  assert.deepEqual(weatherOptions("efato", null)[0], ["efato", SCENARIOS.find((s) => s.id === "efato").label]);
  assert.deepEqual(weatherOptions("calm", "marine-layer")[0], ["wx:marine-layer", PRESETS.find((p) => p.id === "marine-layer").label]);
  assert.deepEqual(weatherOptions("calm", "KHPN@2024-07-24T00:00Z")[0], ["wx:KHPN@2024-07-24T00:00Z", "KHPN, 07-24 00:00Z"]);
  assert.equal(timeOptions(null)[0][0], "now"); assert.deepEqual(timeOptions(Date.parse("2026-12-31T18:30:00Z"))[0], ["set", "2026-12-31 18:30Z"]);
});

test("a change of vehicle leaves what only the old one had: practice starts, weather, scenario, installation", () => {
  const ils = scene("?mode=flight&place=kjac&start=ils&wx=marine-layer"), jet = scene(flightAddress(ils, { vehicle: "sr71" }, catalog));
  assert.deepEqual([jet.vehicle, jet.place, jet.start, jet.wx ?? null, jet.scenario], ["sr71", "kjac", "runway", null, "calm"]);
  const cruise = scene("?mode=flight&vehicle=sr71&start=final"), slow = scene(flightAddress(cruise, { vehicle: "c172" }, catalog));
  assert.deepEqual([slow.vehicle, slow.start], ["c172", "final"]);
});

test("places are named as a pilot says them, from the names in the world's own list", () => {
  assert.deepEqual(catalog.regions.filter((r) => r.modes.includes("flight")).map((r) => placeName(r.name)), ["Westchester County", "Beale AFB", "Burke Lakefront", "Jackson Hole"]);
});

test("the day's four lights are the Sun's where the airplane is, whatever hour it is asked at", () => {
  const b = read(world.ephemeris.file), sky = createSky(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength), world.ephemeris);
  for (const [lat, lon] of [[41.07, -73.71], [39.14, -121.44]]) for (const ask of ["2026-12-31T18:30:00Z", "2026-06-21T03:00:00Z"]) {
    const alt = (ms) => sky.at(new Date(ms), lat, lon, 100).sun.altitude, d = dayTimes(Date.parse(ask), lon, alt), all = [d.sunrise, d.noon, d.sunset];
    assert.deepEqual(all, [...all].sort((x, y) => x - y)); assert.ok(d.sunset - d.sunrise < 86400000);
    for (const t of [d.sunrise, d.sunset]) assert.ok(Math.abs(alt(t) - 3) < 1, `${ask} at ${lon}: the Sun is ${alt(t).toFixed(1)} degrees up`);
    assert.ok(alt(d.noon) > 24 && alt(d.night) < -24);
    assert.ok(Math.abs(d.noon - Date.parse(ask)) < 86400000, "the same day there");
  }
});
