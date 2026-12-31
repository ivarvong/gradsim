// A flight begins at any airport whose ground has been made (`?airport=`, web/country.js fieldOf): on the runway's own end, over
// the country's ground, and its link opens there again. An airport with no ground yet says so and is no error.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as page from "./support/page.mjs";
import { fieldOf } from "../web/country.js";
import { COUNTRY, nearestWorld } from "../web/files.js";

const WEB = new URL("../web/", import.meta.url), D = Math.PI / 180, json = (f) => JSON.parse(readFileSync(new URL(f, WEB)));

test("a field is found by the FAA's name and by ICAO's, and flown in the nearest region's world", () => {
  const all = json(COUNTRY.base + COUNTRY.airports);
  assert.equal(fieldOf(all, "KDXR").airport.id, "DXR"); assert.equal(fieldOf(all, "44N").airport.id, "44N"); assert.equal(fieldOf(all, "KZZZ"), null);
  const { runway, end, other } = fieldOf(all, "DXR");
  assert.ok(runway.length_ft >= Math.max(...all.find((a) => a.id === "DXR").runways.map((r) => r.length_ft))); assert.notEqual(end.id, other.id);
  const regions = json("world/regions.json");
  assert.equal(nearestWorld(regions, end), "hpn"); assert.equal(nearestWorld(regions, { lat: 39.5, lon: -119.77 }), "kbab"); assert.equal(nearestWorld(regions, { lat: 41.8, lon: -107.2 }), "kjac");
});

test("the page starts at Danbury: on its runway, at the FAA's height, and the link says where", { skip: !page.supported }, async () => {
  const sim = await page.boot("?mode=flight&airport=kdxr"), { core } = sim, { end } = fieldOf(json(COUNTRY.base + COUNTRY.airports), "DXR");
  assert.ok(Math.abs(core.get("lat") / D - end.lat) < 1e-6 && Math.abs(core.get("lon") / D - end.lon) < 1e-6);
  // Danbury's runway 8 begins 457 ft above the sea (FAA); the Cessna stands on it.
  assert.ok(Math.abs((core.get("altitude_msl") - core.get("agl")) / 0.3048 - 457) < 4, `${(core.get("altitude_msl") - core.get("agl")) / 0.3048} ft`);
  assert.equal(core.get("contacts"), 3);
  assert.match(new URL(sim.link(), "http://x/").search, /airport=KDXR/);
  sim.pause(false); sim.input.throttle = 1; page.fly(25);
  assert.equal(core.get("status"), 0); assert.ok(core.get("ground_speed") > 25, "it rolls");
  const heading = core.get("heading") / D; assert.ok(Math.abs(heading - end.true_heading) < 4, `held on the runway by the auto-rudder: ${heading.toFixed(1)}`);
});
