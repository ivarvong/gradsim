// find_event's catalogue search (worker/mcp.js over web/world/eclipses/): "fly the 1919 Principe eclipse", "the next
// total eclipse over Spain", a point inside a path, a lunar eclipse by date. The context is built as the Worker builds it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { handleMcp } from "../worker/mcp.js";
import { catalogFromWorld } from "../web/scene.js";
import { eclipseRows } from "../web/almanac/catalogue.js";

const read = (p) => JSON.parse(readFileSync(new URL(p, import.meta.url), "utf8"));
const HAVE = existsSync(new URL("../web/world/eclipses/index.json", import.meta.url));
const catalog = catalogFromWorld(read("../web/world/regions.json"), read("../web/world/world.json").ephemeris);
const ctx = {
  catalog,
  now: Date.parse("2026-12-12T00:00:00Z"),
  eclipses: {
    rows: async () => eclipseRows(read("../web/world/eclipses/index.json")),
    paths: async (c) => read(`../web/world/eclipses/paths/${c}.json`),
  },
};
async function find(args) {
  const res = await handleMcp(new Request("https://gradsim.com/mcp", {
    method: "POST", headers: { accept: "application/json", "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "find_event", arguments: args } }),
  }), ctx);
  return JSON.parse((await res.json()).result.content[0].text);
}

test("find_event, catalogue: the 1919 eclipse by id; outside the page's window it says why there is no URL", { skip: !HAVE }, async () => {
  const r = await find({ id: "SE1919-05-29" });
  assert.equal(r.eclipses.length, 1);
  const e = r.eclipses[0];
  assert.equal(e.type, "T"); assert.equal(e.saros, 136);
  // GSFC: greatest eclipse 13:08:55 TD, Delta T 21 s (canon); ours uses the almanac's Delta T model.
  assert.ok(Math.abs(Date.parse(e.time) - Date.parse("1919-05-29T13:08:34Z")) < 5000, e.time);
  assert.ok(Math.abs(e.durationSeconds - 411) < 2, String(e.durationSeconds));   // GSFC 06m51s
  assert.equal(e.watch, undefined);
  assert.ok(e.scene && e.scene.ok === false && e.scene.error.code, JSON.stringify(e.scene));
});

test("find_event, catalogue: the next total eclipse over Spain is 2026 Aug 12", { skip: !HAVE }, async () => {
  const r = await find({ kind: "solar", types: "T", over: { south: 36, west: -9.5, north: 43.8, east: 3.3 }, after: "2025-01-01T00:00:00Z" });
  assert.equal(r.eclipses[0].id, "SE2026-08-12");
  const two = await find({ kind: "solar", types: "T", over: { south: 36, west: -9.5, north: 43.8, east: 3.3 }, after: "2025-01-01T00:00:00Z", limit: 2 });
  assert.equal(two.eclipses[1].id, "SE2027-08-02");   // Cadiz and Tarifa
});

test("find_event, catalogue: a point inside a path, with the page's URL when the page can show it", { skip: !HAVE }, async () => {
  const r = await find({ catalogue: true, lat: 41.4993, lon: -81.6944, types: "T", after: "2024-01-01T00:00:00Z" });
  const e = r.eclipses[0];
  assert.equal(e.id, "SE2024-04-08");
  assert.match(e.watch, /mode=observe/);
  assert.ok(Math.abs(Date.parse(e.at.time) - Date.parse("2024-04-08T19:15:30Z")) < 120e3, e.at.time);   // USNO maximum 19:15:34.7
});

test("find_event, catalogue: a lunar eclipse by date; and the old point search still answers without catalogue", { skip: !HAVE }, async () => {
  const r = await find({ date: "2025-03-14", kind: "lunar" });
  assert.equal(r.eclipses[0].id, "LE2025-03-14"); assert.equal(r.eclipses[0].type, "T");
  const bad = await find({ over: { south: 1 } });
  assert.equal(bad.ok, false);
});
