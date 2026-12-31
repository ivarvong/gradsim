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
  assert.equal(get.headers.get("cache-control"), "no-store");
  const note = await handleMcp(new Request("https://gradsim.com/mcp", {
    method: "POST", headers: { accept: "application/json", "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
  }), ctx);
  assert.equal(note.status, 202);
});

test("build_url carries the Cessna's weather (wx), and refuses it for the SR-71", async () => {
  const built = JSON.parse((await call("build_url", { kind: "flight", wx: "KHPN@2024-07-24T00:00Z" })).body.result.content[0].text);
  assert.equal(built.ok, true);
  assert.match(built.url, /wx=KHPN@2024-07-24T00:00Z&t=2024-07-24T00:00:00Z/);
  const sr = await call("build_url", { kind: "flight", vehicle: "sr71", wx: "cavu" });
  assert.equal(sr.body.result.isError, true);
  assert.equal(JSON.parse(sr.body.result.content[0].text).error.code, "illegal-combination");
  const places = JSON.parse((await call("list_places", {})).body.result.content[0].text);
  assert.deepEqual(places.coverage.weather.map((p) => p.id), ["cavu", "summer-thermals", "marine-layer", "cold-front-gusty", "inversion-haze", "microburst"]);
});

test("build_url and describe_url round-trip, and an illegal flight is the error", async () => {
  const ohio = await call("build_url", {
    kind: "observe", place: "bkl", lat: 41.4993, lon: -81.6944, h: 200,
    bearing: 222, el: 48.5, fov: 2, time: "2024-04-08T19:12:00Z", rate: 20,
  });
  const built = JSON.parse(ohio.body.result.content[0].text);
  assert.equal(built.ok, true);
  assert.match(built.url, /^https:\/\/gradsim\.com\/\?mode=observe/, "the whole address, on the host that was asked");
  assert.match(built.url, /2024-04-08T19:12:00Z/);
  const back = await call("describe_url", { url: built.url });
  const described = JSON.parse(back.body.result.content[0].text);
  assert.equal(described.ok, true);
  assert.equal(described.scene.lat, 41.4993);
  assert.equal(described.scene.time, "2024-04-08T19:12:00Z");
  assert.match(described.description, /Sky mode/);
  const nowhere = await call("build_url", { kind: "observe", place: "conus", lat: 39, lon: -98 });
  assert.equal(nowhere.body.result.isError, true, "a sky the page would refuse is not built");
  assert.equal(JSON.parse(nowhere.body.result.content[0].text).error.code, "not-drawn");
  const fly = await call("build_url", { kind: "flight", vehicle: "c172", place: "conus", lat: 41.4993, lon: -81.6944, h: 1500, time: "2024-04-08T19:14:00Z" });
  const refused = JSON.parse(fly.body.result.content[0].text);
  assert.equal(fly.body.result.isError, true);
  assert.equal(refused.error.code, "flight-not-baked");
  assert.match(refused.error.message, /cannot be flown/);
});

test("list_places is the bake, and find_event sees Cleveland and refuses Iceland", async () => {
  const places = JSON.parse((await call("list_places", {})).body.result.content[0].text);
  assert.deepEqual(places.places.map((p) => p.id), ["hpn", "nyc", "kbab", "bkl", "kjac", "conus"]);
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
  if (kansas.ok && kansas.event) { assert.equal(kansas.fly, undefined); assert.equal(kansas.watch, undefined); assert.match(kansas.notDrawn, /draws the sky from/); }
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

test("describe_url reads the flight state a link carries, without flying it; build_url carries one or refuses it", async () => {
  const { encodeState } = await import("../web/state-url.js");
  const { loadCore, buildId } = await import("../web/sim-host.js");
  const wasm = readFileSync(new URL("../web/sim.wasm", import.meta.url));
  const core = await loadCore(wasm);
  core.setTerrainLevel(120);
  core.setScenario("day 993 25");
  core.init({ lat: 41.067, lon: -73.7076, heading: 160, spawn: { kind: "airborne", height: 300, speed: 40 } });
  core.step(600, [0, 0, 0, 50, 700, 0]);
  const text = encodeState(core.saveState(), { paused: true, lightMs: Date.parse("2026-11-25T17:00:00Z"), view: { mode: "chase", yaw: 0, pitch: 0, distance: 16, height: 3.5 } });
  const url = `https://gradsim.com/?mode=flight&scenario=hot&t=2026-11-25T17:00:00Z&v=1#s=${text}`;
  const read = JSON.parse((await call("describe_url", { url })).body.result.content[0].text);
  assert.equal(read.ok, true);
  assert.equal(read.url, url, "the canonical URL keeps the state");
  assert.deepEqual(
    { ok: read.scene.state.ok, vehicle: read.scene.state.vehicle, tick: read.scene.state.tick, seconds: read.scene.state.seconds, build: read.scene.state.build, paused: read.scene.state.paused, view: read.scene.state.view, light: read.scene.state.light },
    { ok: true, vehicle: "c172", tick: 600, seconds: 5, build: buildId(wasm), paused: true, view: "chase", light: "2026-11-25T17:00:00.000Z" });
  assert.match(read.scene.state.terrain, /^[0-9a-f]{16}$/);
  assert.match(read.description, /tick 600/);
  assert.match(read.description, /on that build and terrain only/);
  // A bare query with a fragment reads the same.
  const bare = JSON.parse((await call("describe_url", { url: `?mode=flight&scenario=hot#s=${text}` })).body.result.content[0].text);
  assert.equal(bare.scene.state.tick, 600);
  // A cut state does not fail the scene: it is described, and it is not written back.
  const cut = JSON.parse((await call("describe_url", { url: url.slice(0, -40) })).body.result.content[0].text);
  assert.equal(cut.ok, true);
  assert.equal(cut.scene.state.ok, false);
  assert.equal(cut.scene.state.error.code, "bad-state");
  assert.match(cut.description, /cannot be used/);
  assert.equal(cut.url.includes("#"), false);
  // build_url carries a state that fits the scene, and refuses one that does not.
  const built = JSON.parse((await call("build_url", { kind: "flight", scenario: "hot", time: "2026-11-25T17:00:00Z", state: text })).body.result.content[0].text);
  assert.equal(built.url, read.url);
  const wrong = await call("build_url", { kind: "flight", vehicle: "sr71", state: text });
  assert.equal(wrong.body.result.isError, true);
  assert.equal(JSON.parse(wrong.body.result.content[0].text).error.code, "state-vehicle");
  const calm = await call("build_url", { kind: "flight", state: text });
  assert.equal(JSON.parse(calm.body.result.content[0].text).error.code, "state-scenario");
  // The rest of the start: scenario, wet, layers, a held sky.
  const whole = JSON.parse((await call("build_url", { kind: "flight", place: "kbab", scenario: "gusty", wet: 0.5, hide: ["clouds"] })).body.result.content[0].text);
  assert.equal(whole.url, "https://gradsim.com/?mode=flight&place=kbab&scenario=gusty&wet=0.5&hide=clouds&v=1");
  const held = JSON.parse((await call("build_url", { kind: "observe", place: "nyc", time: "2026-11-24T21:10:04Z", paused: true })).body.result.content[0].text);
  assert.match(held.url, /&t=2026-11-24T21:10:04Z&paused=1&v=1$/);
  const places = JSON.parse((await call("list_places", {})).body.result.content[0].text);
  assert.deepEqual(places.coverage.scenarios.map((sc) => sc.id), ["calm", "xwind", "gusty", "hot", "efato"]);
});
