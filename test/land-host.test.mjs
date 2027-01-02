// The land between the airports is on a host of its own (land/README.md): the squares around HPN come with the site, every other is asked
// for at the far address, by everything that reads the ground or draws it; and land/check.mjs tells a file that is not what its name says.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { COUNTRY } from "../web/files.js";
import { landAt, parseCountry, tileFile, openCountry, NOT_MADE } from "../web/country.js";
import { buildNear } from "../web/lab/hero/data/near.js";
import { buildMade } from "../web/lab/hero/data/made.js";
import { squareAt } from "../web/lab/hero/data/region.js";
import { airportOf } from "../web/lab/hero/world/country-airport-made.js";
import { loadCore } from "../web/sim-host.js";
import { fnv, wrong } from "../land/check.mjs";

globalThis.Float16Array ??= Uint16Array;      // (Node 22 has none; the packed slopes are not looked at here)
const WEB = new URL("../web/", import.meta.url), LAND = new URL("world/country/", WEB), FAR = "https://land.example/";
const far = { base: "world/country/", far: FAR, home: [162, -298, 166, -293] };
const file = (f) => { const b = readFileSync(new URL(f, LAND)); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); };

test("a square around HPN is the site's; every other is the far host's; with no far host all are the site's", () => {
  for (const f of ["162_-298-a.land.gz", "166_-293-a.webp", "164_-295-a.cover.gz"]) assert.equal(landAt(far, f), "world/country/" + f);
  for (const f of ["161_-295-a.land.gz", "167_-295-a.webp", "164_-299-a.roads.gz", "164_-292-a.cover.gz", "149_-490-a.land.gz"]) assert.equal(landAt(far, f), FAR + f);
  assert.equal(landAt({ base: "world/country/" }, "149_-490-a.land.gz"), "world/country/149_-490-a.land.gz");
  assert.equal(landAt(COUNTRY, COUNTRY.under["world/"]), COUNTRY.base + COUNTRY.under["world/"]);   // the one the start asks for
});

test("the site holds every square it says it holds, whole", () => {
  const index = parseCountry(file(COUNTRY.index)), picture = JSON.parse(new TextDecoder().decode(file(COUNTRY.picture))), there = new Set(readdirSync(LAND)), [s, w, n, e] = COUNTRY.home;
  let squares = 0;
  for (let r = s; r <= n; r++) for (let c = w; c <= e; c++) {
    const key = r + "," + c, f = index.cells.get(key); if (!f || f === NOT_MADE) continue;
    squares++; for (const name of [tileFile(r, c, f), picture.cells[key], picture.cover[key]]) assert.ok(there.has(name), `${key}: ${name}`);
  }
  assert.ok(squares >= 25, squares + " squares");
});

// The real squares around HPN, with only its middle columns called the site's: what is asked for where.
test("the ground felt, the ground drawn, the woods and towns, and an airport each ask the right host", async () => {
  const country = { ...COUNTRY, far: FAR, home: [162, -296, 166, -295] }, asked = [], DXR = [41.3715, -73.4822];
  const fetchBytes = async (u) => { asked.push(u); return file(u.split("/").pop()); };
  const sent = (what, kinds) => {
    const squares = asked.splice(0).filter((u) => /\/-?\d+_-?\d+-/.test(u)), there = { far: 0, home: 0 };
    for (const u of squares) { const c = +/_(-?\d+)-/.exec(u)[1], home = c === -296 || c === -295; there[home ? "home" : "far"]++; assert.equal(u.startsWith(FAR), !home, `${what}: ${u}`); }
    for (const k of kinds) assert.ok(squares.some((u) => u.endsWith(k)), `${what}: no ${k}`);
    return there;
  };
  const decode = async () => ({ width: 960, height: 720, data: new Uint8Array(960 * 720 * 4) });
  assert.ok(await buildNear({ country, box: { south: 41, north: 41.5, west: -74, east: -73.5 }, every: 64 }, { fetchBytes, decode }));
  assert.equal(sent("drawn", [".land.gz", ".webp"]).home, 8);
  assert.ok(await buildNear({ country, box: { south: 41, north: 41.5, west: -73.75, east: -73.25 }, every: 64 }, { fetchBytes, decode }));
  assert.deepEqual(sent("drawn, at the edge", [".land.gz", ".webp"]), { far: 4, home: 4 });
  assert.ok(await buildMade({ country, ...squareAt(...DXR), origin: DXR }, { fetchBytes }));
  assert.ok(sent("woods and towns", [".land.gz", ".cover.gz", ".roads.gz"]).far >= 3);
  const airport = JSON.parse(new TextDecoder().decode(file(COUNTRY.airports))).find((a) => a.id === "DXR");
  assert.ok((await airportOf({ country, airport, origin: DXR, maxTexture: 2048 }, fetchBytes)).airport.pavements.made);
  assert.ok(sent("airport", [".land.gz"]).far >= 1);
  const core = await loadCore(readFileSync(new URL("sim.wasm", WEB)));
  const read = async (u) => (/\/-?\d+_|country-/.test(u) ? fetchBytes(u) : (asked.push(u), readFileSync(new URL(u, WEB)).buffer.slice(0)));
  const land = await openCountry(core, { country, lat: DXR[0], lon: DXR[1], fetchBytes: read });
  assert.ok(land && sent("felt", [".land.gz"]).far >= 1);
});

test("a file that is not what its name says is told from one that is", async () => {
  assert.equal(fnv(new Uint8Array()), "cbf29ce484222325"); assert.equal(fnv(new TextEncoder().encode("foobar")), "85944171f73967e8");
  const names = readdirSync(LAND).filter((f) => f.startsWith("164_-295-")); assert.ok(names.length >= 3);
  for (const name of names) {
    const b = new Uint8Array(file(name)); assert.equal(await wrong(name, b), null, name);
    assert.ok(await wrong(name.replace(/(?<=\d-)([0-9a-f])(?=[0-9a-f]{11,15}\.)/, (d) => (d === "0" ? "1" : "0")), b), name + " under another name");
  }
});
