// web/wx/flight.js, the page's one weather module, with /wx answered by the Worker's own handler over the recorded
// fixtures (no network): the scenario the core is given, the link written back, and a failed fetch flying calm.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { prepareFlightWeather } from "../web/wx/flight.js";
import { handleWx } from "../worker/wx.js";
import { checkContract } from "./support/wxcontract.mjs";

const fx = (name) => readFileSync(new URL(`./fixtures/wx/${name}`, import.meta.url));
const NOW = Date.parse("2026-12-12T23:05:00Z");
const upstream = async (url) => {
  const u = new URL(url);
  if (u.pathname === "/api/data/metar") return new Response(fx("awc_metar_khpn.json"));
  if (u.pathname === "/api/data/taf") return new Response(fx("awc_taf_khpn.json"));
  if (u.host === "nomads.ncep.noaa.gov") return new Response(fx("gfs_khpn_2026121218_f005.grb2"));
  throw new Error("unexpected " + url);
};
const asked = [];
const pageFetch = async (path) => { asked.push(path); return handleWx(new Request("https://gradsim.test" + path), { fetch: upstream, now: NOW }); };

test("a preset: the scenario is the preset's other lines and the wx lines; no fetch", async () => {
  const scene = { kind: "flight", vehicle: "c172", place: "hpn", wx: "summer-thermals" };
  const w = await prepareFlightWeather(scene, { fetch: () => { throw new Error("no fetch"); }, win: {} });
  assert.equal(w.source, "preset");
  const text = w.scenario("fail engine 30\nwind surface 270 10");
  assert.match(text, /^fail engine 30\nwx station /);
  assert.ok(!/^wind /m.test(text), "the older weather lines are dropped");
  assert.ok(/^wx thermals /m.test(text));
});

test("wx=live: the station nearest the start through /wx; the link then names the station and hour and carries the record", async () => {
  asked.length = 0;
  const scene = { kind: "flight", vehicle: "c172", place: "hpn", wx: "live" };
  const w = await prepareFlightWeather(scene, { at: { lat: 41.0613, lon: -73.7027 }, fetch: pageFetch, win: {} });
  assert.equal(asked[0], "/wx?lat=41.0613&lon=-73.7027&time=live");
  assert.equal(w.source, "fetched");
  assert.equal(scene.wx, "KHPN@2026-12-12T22:00Z");
  assert.ok(scene.wxs && scene.wxs.length < 260);
  const text = w.scenario("");
  assert.match(text, /^wx station 113 1025\.1 2\.8 -3\.9 0 0\n/);   // the METAR: T00281039 (2.8, -3.9 C), A3027, 00000KT; AWC elevation 113 m
  assert.ok(text.includes("wx land urban"));
  // A link from this scene needs no fetch: weatherOf finds the record.
  const again = await prepareFlightWeather({ ...scene }, { fetch: () => { throw new Error("no fetch"); }, win: {} });
  assert.equal(again.scenario(""), text);
  checkContract(text.split("\n"));
});

test("a failed fetch flies calm standard air and says why", async () => {
  const scene = { kind: "flight", vehicle: "c172", place: "hpn", wx: "KXYZ" };
  const fail = async () => new Response(JSON.stringify({ error: "no-report", message: "No METAR from KXYZ" }), { status: 404 });
  const w = await prepareFlightWeather(scene, { fetch: fail, win: {} });
  assert.equal(w.record, null);
  assert.match(w.error, /No METAR from KXYZ.*calm standard air/);
  assert.equal(w.scenario("wind surface 270 10"), "wind surface 270 10");
});

test("started publishes the core's thermals for the renderer", async () => {
  const win = {};
  const w = await prepareFlightWeather({ kind: "flight", vehicle: "c172", place: "hpn", wx: "summer-thermals" }, { win });
  const conv = { seed: "42", wstar: 2.2, zi: 1400, drift: [1, 2], origin: [41, -73.7], elevation: 120, cloud_base: 1300 };
  w.started({ wxConvection: () => conv });
  assert.equal(win.gradsimWx.convection.cloudBase, 1300);
  assert.equal(typeof win.gradsimWx.field.at, "function");
  assert.ok(Array.isArray(win.gradsimWx.cumulus(0, [[-2000, 2000], [-2000, 2000]])));
  w.started({ wxConvection: () => null });
  assert.equal(win.gradsimWx.convection, null);
});

// What the page is given to put on the Flight sheet: an element that can hold others.
function holder() {
  const doc = { createElement: (tag) => ({ tag, kids: [], style: {}, dataset: {}, textContent: "", className: "", classList: { add() {} }, ownerDocument: doc, append(...k) { this.kids.push(...k); }, replaceChildren(...k) { this.kids = k; }, setAttribute() {}, addEventListener() {} }) };
  return doc.createElement("div");
}
test("the day's report is folded on the Flight sheet; without one there is nothing, and a failed fetch says why in the open", async () => {
  const mount = async (scene, fetch) => { const at = holder(), w = await prepareFlightWeather({ kind: "flight", vehicle: "c172", place: "hpn", ...scene }, { panel: at, fetch, win: {} }); return { kids: at.kids, ...w.briefing }; };
  const calm = await mount({}); assert.deepEqual([calm.kids.length, calm.shown], [0, false]);
  const day = await mount({ wx: "marine-layer" }); assert.deepEqual([day.kids.map((k) => k.tag), day.shown], [["details"], true]); assert.ok(day.panel, "with the report in it");
  const none = await mount({ wx: "KXYZ" }, async () => new Response(JSON.stringify({ message: "No METAR from KXYZ" }), { status: 404 }));
  assert.equal(none.shown, true); assert.equal(none.kids[0].tag, "p"); assert.match(none.kids[0].textContent, /No METAR from KXYZ.*calm standard air/);
});
