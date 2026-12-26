// Every file a flight's page asks for early (web/files.js) is one its place has. A name that isn't there costs a visitor a failed request,
// and says so in their console, for every flight from that place.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";

const root = new URL("../web/", import.meta.url), regions = JSON.parse(readFileSync(new URL("world/regions.json", root)));
test("what a flight's page asks for early is there, from every place that has a flight", async () => {
  const asked = [], real = globalThis.fetch;
  globalThis.fetch = async (u) => { const file = new URL(String(u.url ?? u).replace(/^https?:\/\/[^/]+\//, ""), root); asked.push(file); return new Response(existsSync(file) ? readFileSync(file) : null, { status: existsSync(file) ? 200 : 404 }); };
  try {
    const { askForFlight, flightWorld } = await import("../web/files.js");
    const places = regions.regions.filter((r) => r.modes.includes("flight") && r.start).map((r) => r.id);
    assert.ok(places.length >= 3, places.join());
    for (const place of [null, ...places]) {
      asked.length = 0;
      await askForFlight(flightWorld(place, regions).base);
      assert.deepEqual(asked.filter((f) => !existsSync(f)).map((f) => f.pathname.split("/web/")[1]), [], `${place ?? "Westchester"}: asked for and not there`);
      assert.ok(asked.length > 5, `${place}: ${asked.length} files asked for`);   // files that every place shares are asked for once
    }
  } finally { globalThis.fetch = real; }
});
