// Any airport with ground under it, by touch: to start at, or to go to, with the bearing, the distance, the time and the fuel left there.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as page from "./support/page.mjs";
import { ago, fieldList, findFields, route, routeLines, way, whereabouts } from "../web/airports.js";
import { COUNTRY } from "../web/files.js";
import { parseCountry, NOT_MADE } from "../web/country.js";
import { parseScene, catalogFromWorld } from "../web/scene.js";
import { layoutPanel } from "../web/panel.js";

const WEB = new URL("../web/", import.meta.url), read = (f) => readFileSync(new URL(f, WEB)), json = (f) => JSON.parse(read(f));
const catalog = catalogFromWorld(json("world/regions.json"), json("world/world.json").ephemeris), airports = json(COUNTRY.base + COUNTRY.airports), b = read(COUNTRY.base + COUNTRY.index), index = parseCountry(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
const made = (lat, lon) => (index.cells.get(Math.floor(lat * 4) + "," + Math.floor(lon * 4)) ?? NOT_MADE) !== NOT_MADE, HPN = { lat: 41.0755, lon: -73.7133 };

test("the list is every airport whose ground is made, each once, with a start the page opens", () => {
  assert.equal(index.perDegree, 4);
  const nowhere = { id: "XYZ", city: "Nowhere", state: "KS", lat: 38, lon: -98, runways: [{ length_ft: 5000, ends: [{ id: "01", lat: 38, lon: -98 }] }] }, fields = fieldList([...airports, nowhere], catalog.regions, made);
  assert.equal(fields.some((f) => f.id === "XYZ"), false, "no ground, no field"); assert.equal(new Set(fields.map((f) => f.id)).size, fields.length);
  for (const a of airports) assert.ok(fields.some((f) => f.id === a.id), a.id);
  assert.deepEqual(fields.find((f) => f.id === "HPN"), { id: "HPN", name: "Westchester County", town: "White Plains, NY", lat: 41.07555311, lon: -73.71330558, start: "hpn/runway" }, "a surveyed airport keeps its own start");
  for (const f of fields) { const [from] = f.start.split("/"), p = parseScene(from.startsWith("@") ? "?mode=flight&airport=" + from.slice(1) : "?mode=flight&place=" + from, catalog); assert.ok(p.ok, f.start); }
});

test("found by identifier, by ICAO's, by name and by town; with nothing typed, the nearest first", () => {
  const fields = fieldList(airports, catalog.regions, made), ids = (typed, here = HPN) => findFields(fields, typed, here).map((f) => f.id);
  assert.equal(ids("dxr")[0], "DXR"); assert.equal(ids("KDXR")[0], "DXR"); assert.equal(ids("danb")[0], "DXR"); assert.equal(ids("44n")[0], "44N"); assert.equal(ids("westch")[0], "HPN"); assert.equal(ids("white plains")[0], "HPN"); assert.equal(ids("new york ny")[0], "LGA"); assert.deepEqual(ids("zzzz"), []);
  assert.equal(ids("")[0], "HPN"); assert.equal(ids("", { lat: 41.37, lon: -73.48 })[0], "DXR");
  const near = findFields(fields, "", HPN).map((f) => f.nm); assert.deepEqual(near, [...near].sort((x, y) => x - y));
  // Eight thousand of them, as the whole country has, are searched between two key presses.
  const many = Array.from({ length: 8000 }, (_, i) => ({ id: "A" + i, name: "Field " + i, town: "Town " + i % 700, lat: 25 + i % 240 / 10, lon: -125 + i % 550 / 10 })), t = performance.now(); findFields(many, "town 3", HPN); assert.ok(performance.now() - t < 250);
});

test("the way there: a great circle, the magnetic course, and what is left in the tanks", () => {
  const bkl = { id: "BKL", lat: 41.5179, lon: -81.6826 }, sfo = { lat: 37.6188, lon: -122.3754 }, jfk = { lat: 40.6399, lon: -73.7787 };
  assert.ok(Math.abs(way(jfk, sfo).nm - 2247) < 10, `${way(jfk, sfo).nm}: JFK to SFO is 2,247 NM`);
  const r = route({ ...HPN, groundSpeed: 55, fuelGal: 38, gph: 8.7, variation: -12.7 }, bkl);
  assert.ok(Math.abs(r.nm - 361) < 3, `${r.nm}`); assert.ok(Math.abs(r.bearing - r.course - 12.7) < 1e-9); assert.ok(Math.abs(r.minutes - r.nm / 106.9 * 60) < 0.2); assert.ok(Math.abs(r.gallons - (38 - r.minutes / 60 * 8.7)) < 1e-9); assert.equal(r.planned, false);
  assert.match(routeLines(r, "BKL").top, /^KBKL 29\d° 36\d NM$/); assert.match(routeLines(r, "BKL").below, /^3:2\d · 8 gal left$/); assert.equal(routeLines(r, "BKL").low, false);
  const dry = route({ ...HPN, groundSpeed: 55, fuelGal: 20, gph: 8.7, variation: 0 }, bkl); assert.match(routeLines(dry, "BKL").below, /· short \d+ gal$/); assert.equal(routeLines(dry, "BKL").low, true);
  assert.equal(route({ ...HPN, groundSpeed: 0, fuelGal: 40, gph: 0.8 }, bkl).planned, true, "standing, it is a plan and says so"); assert.match(routeLines(route({ ...HPN, groundSpeed: 0, fuelGal: 40, gph: 0 }, bkl), "BKL").below, /^~/);
  const fields = fieldList(airports, catalog.regions, made); assert.equal(whereabouts(fields, HPN), "at Westchester County"); assert.match(whereabouts(fields, { lat: 41.5, lon: -73.4833 }), /NM (north|south|east|west)\w* of /);
  assert.deepEqual([1e4, 61e3, 3 * 3.6e6, 3 * 864e5].map(ago), ["just now", "1 minute ago", "3 hours ago", "3 days ago"]);
});

test("a finger picks a start and a place to go to, and reads the way between the buttons", { skip: !page.supported }, async () => {
  const { $ } = page, sim = await page.boot("?mode=flight", { width: 400, height: 800, coarse: true }), went = []; location.assign = (a) => went.push(a);
  const start = $("start"); assert.deepEqual([start.children.at(-1).value, start.children.at(-1).textContent], ["other", "Another airport…"]);
  start.value = "other"; start.fire("change"); await page.idle(100); assert.ok($("airports").classList.contains("open") && !$("menu").classList.contains("open"));
  assert.match($("airportList").children[0].text, /^KHPN {2}Westchester County\nWhite Plains, NY\nhere$/, "the nearest first, before a letter is typed");
  $("airportSearch").value = "danbury"; $("airportSearch").fire("input"); await page.idle(20); $("airportList").children[0].fire("click");
  assert.equal(went.length, 1); assert.match(went[0], /airport=KDXR/); assert.match(went[0], /mode=flight/);
  $("toBtn").fire("click"); await page.idle(20); $("airportSearch").value = "zzz"; $("airportSearch").fire("input"); await page.idle(20); assert.match($("airportList").text, /Nothing called “zzz” has ground/);
  $("airportSearch").value = "44n"; $("airportSearch").fire("input"); await page.idle(20); $("airportList").children[0].fire("click");
  assert.ok($("menu").classList.contains("open"), "back under the flight's own sheet"); assert.equal($("toBtn").textContent, "44N"); assert.match($("toWords").textContent, /^Millbrook: \d{3}°, 38 NM, about 0:24 at cruise\. 3\d gallons left there\.$/);
  $("going").setAttribute = (k, v) => { $("going")[k] = v; }; $("fly").fire("click"); page.fly(1); assert.equal($("going").hidden, false); assert.match($("going")["aria-label"], /^Going to Millbrook: \d{3}°, 38 NM/); assert.match($("goingTop").textContent, /^44N \d{3}° 38 NM$/); assert.match($("goingBelow").textContent, /^~0:24 · ~3\d gal left$/);
  // Longer than the strip has room for? At 12 and 13 px a figure is under 7.5 and 8 px wide.
  const r = sim.layout().going; assert.ok(r.w >= 104 && $("goingTop").textContent.length * 8 <= r.w && $("goingBelow").textContent.length * 7 <= r.w + 8, `${r.w} points`);
  $("going").fire("pointerdown"); await page.idle(20); assert.ok($("airports").classList.contains("open")); assert.match($("airportList").children[0].text, /^Nowhere in particular/); $("airportList").children[0].fire("click"); page.fly(1); assert.equal($("going").hidden, true); assert.equal(sim.going(), null);
  assert.ok(layoutPanel({ width: 430, height: 932, going: true }).items.headingStrip.y > 52);
});
