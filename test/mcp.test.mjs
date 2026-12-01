// The scene MCP: the same parser as the page, over JSON-RPC, with no session.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { handleMcp } from "../worker/mcp.js";
import { catalogFromWorld, angularSeparation } from "../web/scene.js";
import { createSky } from "../web/sky.js";

const read = (p) => JSON.parse(readFileSync(new URL(p, import.meta.url), "utf8"));
const regions = read("../web/world/regions.json");
const world = read("../web/world/world.json");
const catalog = catalogFromWorld(regions, world.ephemeris);
const buf = readFileSync(new URL("../web/world/" + world.ephemeris.file, import.meta.url));
const bytes = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
const sky = createSky(bytes, world.ephemeris);
const ctx = {
  catalog,
  at: (lat, lon, h) => (ms) => {
    const s = sky.at(new Date(ms), lat, lon, h);
    return {
      sepDeg: angularSeparation({ azimuth: s.sun.azimuth, altitude: s.sun.trueAltitude }, { azimuth: s.moon.azimuth, altitude: s.moon.trueAltitude }),
      sunAlt: s.sun.trueAltitude, sunAz: s.sun.azimuth, sunR: s.sunRadius, moonR: s.moonRadius,
    };
  },
};

async function rpc(method, params, accept = "application/json") {
  const res = await handleMcp(new Request("https://gradsim.com/mcp", {
    method: "POST", headers: { accept, "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  }), ctx);
  const text = await res.text();
  return { status: res.status, type: res.headers.get("content-type"), text, body: JSON.parse(accept.includes("text/event-stream") ? text.replace(/^event: message\ndata: /, "").trim() : text) };
}
const call = (name, args) => rpc("tools/call", { name, arguments: args });

test("initialize, tools, and a refused GET", async () => {
  const init = await rpc("initialize", { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "test", version: "0" } });
  assert.equal(init.body.result.protocolVersion, "2025-03-26");
  assert.equal(init.body.result.capabilities.tools.listChanged, false);
  const list = await rpc("tools/list", {});
  assert.deepEqual(list.body.result.tools.map((t) => t.name), ["build_url", "describe_url", "list_places", "find_event"]);
  const get = await handleMcp(new Request("https://gradsim.com/mcp", { method: "GET" }), ctx);
  assert.equal(get.status, 405);
  const note = await handleMcp(new Request("https://gradsim.com/mcp", {
    method: "POST", headers: { accept: "application/json", "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
  }), ctx);
  assert.equal(note.status, 202);
});

test("build_url and describe_url round-trip, and an illegal flight is the error", async () => {
  const ohio = await call("build_url", {
    kind: "observe", place: "conus", lat: 41.4993, lon: -81.6944, h: 200,
    bearing: 222, el: 48.5, fov: 2, time: "2024-04-08T19:12:00Z", rate: 20,
  });
  const built = JSON.parse(ohio.body.result.content[0].text);
  assert.equal(built.ok, true);
  assert.match(built.url, /mode=observe/);
  assert.match(built.url, /2024-04-08T19:12:00Z/);
  const back = await call("describe_url", { url: "https://gradsim.com/" + built.url });
  const described = JSON.parse(back.body.result.content[0].text);
  assert.equal(described.ok, true);
  assert.equal(described.scene.lat, 41.4993);
  assert.equal(described.scene.time, "2024-04-08T19:12:00Z");
  assert.match(described.description, /Sky mode/);
  const fly = await call("build_url", { kind: "flight", vehicle: "c172", place: "conus", lat: 41.4993, lon: -81.6944, h: 1500, time: "2024-04-08T19:14:00Z" });
  const refused = JSON.parse(fly.body.result.content[0].text);
  assert.equal(fly.body.result.isError, true);
  assert.equal(refused.error.code, "flight-not-baked");
  assert.match(refused.error.message, /not flown/);
});

test("list_places is the bake, and find_event sees Cleveland and refuses Iceland", async () => {
  const places = JSON.parse((await call("list_places", {})).body.result.content[0].text);
  assert.deepEqual(places.places.map((p) => p.id), ["hpn", "nyc", "kbab", "bkl", "conus"]);
  assert.deepEqual(places.coverage.ephemeris.usable, ["2024-02-29T00:00:00Z", "2028-01-05T00:00:00Z"]);
  assert.ok(places.coverage.notedEvents.some((e) => e.region === null && /Iceland/.test(e.name)));
  const hit = JSON.parse((await call("find_event", { lat: 41.4993, lon: -81.6944, h: 200, from: "2024-04-08T00:00:00Z", to: "2024-04-09T00:00:00Z" })).body.result.content[0].text);
  assert.equal(hit.ok, true);
  assert.equal(hit.event.kind, "total");
  assert.equal(hit.event.time.slice(0, 10), "2024-04-08");
  assert.equal(hit.place, "bkl");
  const flown = JSON.parse((await call("describe_url", { url: hit.fly })).body.result.content[0].text);
  assert.equal(flown.ok, true);
  assert.equal(flown.scene.kind, "flight");
  assert.equal(flown.scene.place, "bkl");
  assert.equal(flown.scene.view, "cockpit");
  const kansas = JSON.parse((await call("find_event", { lat: 39.0, lon: -98.0, from: "2024-04-08T00:00:00Z", to: "2024-04-09T00:00:00Z" })).body.result.content[0].text);
  if (kansas.ok && kansas.event) assert.equal(kansas.fly, undefined);
  const watch = JSON.parse((await call("describe_url", { url: hit.watch })).body.result.content[0].text);
  assert.equal(watch.ok, true);
  assert.equal(watch.scene.kind, "observe");
  const spain = JSON.parse((await call("find_event", { lat: 64.1466, lon: -21.9426 })).body.result.content[0].text);
  assert.equal(spain.ok, false);
  assert.equal(spain.error.code, "outside-coverage");
  assert.match(spain.error.message, /Iceland/);
});

test("a streamable client gets one SSE message", async () => {
  const res = await rpc("tools/list", {}, "application/json, text/event-stream");
  assert.equal(res.status, 200);
  assert.match(res.type, /text\/event-stream/);
  assert.match(res.text, /^event: message\ndata: /);
  assert.equal(res.body.result.tools.length, 4);
});
