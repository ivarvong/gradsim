// A Cessna leaves Westchester's region on the flight page (web/country.js, core/src/country.rs): the ground under it is the
// country's, asked for ahead of it; a step whose ground has not come waits and is flown when it has; the flight's own
// log replays to the bit; and a reset is at home again.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as page from "./support/page.mjs";
import { loadCore, GroundWanted, Replay, parseLog } from "../web/sim-host.js";
import { parseCountry, unpackTile, gunzip, tileFile, openCountry } from "../web/country.js";
import { COUNTRY } from "../web/files.js";
import { parseTile } from "../web/world.js";
import { createPilot } from "../tools/cross-country/pilot.mjs";

const WEB = new URL("../web/", import.meta.url), D = Math.PI / 180;
const read = (f) => { const b = readFileSync(new URL(f, WEB)); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); };
const settle = () => new Promise((r) => setImmediate(r));

test("a packed tile unpacks to the tile the index names, and stands where the region's own does", async () => {
  const index = parseCountry(read("world/country/" + COUNTRY.index)), f = index.cells.get("164,-295");
  const tile = unpackTile(await gunzip(new Uint8Array(read("world/country/" + tileFile(164, -295, f)))));
  assert.equal([...tile.slice(-8)].reverse().map((b) => b.toString(16).padStart(2, "0")).join(""), f);
  const country = parseTile(tile.buffer), region = parseTile(read("world/N40.95W073.85-1s-d04d1ec43d1b.simtile.bin"));
  let worst = 0;
  for (let k = 0; k < 2000; k++) { const lat = 41.01 + (k * 37 % 1000) / 1000 * 0.18, lon = -73.74 + (k * 91 % 1000) / 1000 * 0.13; worst = Math.max(worst, Math.abs(country.ground(lat, lon).height - region.ground(lat, lon).height)); }
  // Every file is named by what is in it, and the one the start asks for is the one it stands on (web/files.js).
  assert.equal(COUNTRY.index, `country-${index.root}.simland`); assert.equal(COUNTRY.under["world/"], tileFile(164, -295, f));
  assert.ok(worst < 0.2, `the two are ${worst.toFixed(2)} m apart somewhere`);
});

test("a tile of high mountains unpacks: its first post alone is more than a signed 16-bit difference", () => {
  // Three by three posts, the lowest at 2,900 m: what bake/country.py `pack` makes of them, differences wrapped in 16 bits.
  const n = 3, HEAD = 64 + 4 * 36, a = [34000, 34010, 33000, 36000, 41000, 9, 65535, 0, 40000], b = new Uint8Array(HEAD + 8 + 2 * n * n);
  new DataView(b.buffer).setUint32(8, n, true);
  a.forEach((v, k) => { const i = k / n | 0, j = k % n, p = i ? a[k - n] + (j ? a[k - 1] - a[k - n - 1] : 0) : j ? a[k - 1] : 0, d = (v - p) << 16 >> 16, z = (d << 1) ^ (d >> 31); b[HEAD + 8 + k] = z; b[HEAD + 8 + n * n + k] = z >> 8; });
  assert.deepEqual([...new Uint16Array(unpackTile(b).slice(HEAD, HEAD + 2 * n * n).buffer)], a);
});

test("a core over the country goes on past the made ground, over the coarse tile, and never waits there", async () => {
  const core = await loadCore(read("sim.wasm"));
  const stream = await openCountry(core, { country: COUNTRY, lat: 41.0757, lon: -73.7133, fetchBytes: async (f) => read(f) });
  assert.match(core.terrain, /^country [0-9a-f]{16} [0-9a-f]{16}$/);
  assert.equal(stream.what(41.07, -73.71), "land"); assert.equal(stream.what(40.0, -100.0), "not made"); assert.equal(stream.what(40.0, -60.0), "sea");
  core.init({ lat: 40.0, lon: -100.0, heading: 270, spawn: { kind: "airborne", height: 600, speed: 55 } });
  core.step(240, [0, 0, 0, 0, 600, 0]);
  assert.ok(core.get("altitude_msl") > 1000 && core.get("altitude_msl") < 2000, "over Kansas, not over the sea");
  // Made and not here is another matter: no flight starts there, and none is flown on a guess.
  assert.throws(() => core.init({ lat: 41.6, lon: -73.1, heading: 0 }), GroundWanted);
  assert.ok(await stream.wanted());
  core.init({ lat: 41.6, lon: -73.1, heading: 0 });
});

test("the page flies out of its region: the ground comes ahead, a late tile stops the clock and nothing else", { skip: !page.supported }, async () => {
  const sim = await page.boot("?mode=flight"), land = sim.ground();
  assert.ok(land, "the Cessna is over the country");
  const { core } = sim;
  sim.pause?.(false); page.frames(2);
  assert.ok(land.tiles.size >= 1, "the ground it stands on is here");
  await Promise.all(land.coming.values());
  assert.ok(land.tiles.size >= 2, "and the ground about the start follows by itself");
  // Cut the network and take the ground away, as if none of it had come in time.
  const real = land.fetchBytes, held = [];
  page.frames(40); await Promise.all(land.coming.values());
  land.fetchBytes = (f) => new Promise((ok) => held.push(() => real(f).then(ok)));
  land.tiles.clear(); core.keepGround(0, 0, 1); land.at = null;
  const before = core.get("tick"), { host } = sim.programs, fly = host.fly, called = [];
  host.fly = (tick, ...rest) => { called.push(tick); return fly.call(host, tick, ...rest); };
  page.frames(30);
  assert.equal(core.get("tick"), before, "no ground, no step: the flight stands still");
  assert.equal(sim.mode(), "live");
  assert.ok(held.length, "and the ground it needs has been asked for");
  land.fetchBytes = real; const coming = [...land.coming.values()]; for (const go of held.splice(0)) go();
  await Promise.all(coming); await settle();
  page.frames(60);
  assert.ok(core.get("tick") > before + 60, "it comes, and the flight goes on");
  host.fly = fly; assert.ok(called[0] === before && called.every((t, k) => t === before + k), "and the programs aboard were called once for each tick, the refused one too");
  // The log is the flight, whatever came when.
  const other = await loadCore(read("sim.wasm"));
  await openCountry(other, { country: COUNTRY, lat: 41.0757, lon: -73.7133, fetchBytes: async (f) => read(f) });
  assert.equal(new Replay(other, parseLog(sim.log())).finish(), "match");
  // Down again and stopped, the engine off: the truck comes, the clock goes on, and the log has it.
  sim.reset?.(); sim.pause(false); const truck = page.$("fillTanks");
  sim.input.throttle = 0.8; page.keyDown("KeyB"); page.fly(50);
  const burning = core.get("fuel_left"); truck.fire("click");
  assert.equal(core.get("fuel_left"), burning, "nobody brings fuel to a running engine");
  sim.input.throttle = 0; page.hold("KeyX", 6); page.fly(12);
  assert.ok(core.get("engine_rpm") < 1, "the engine is cut: " + core.get("engine_rpm"));
  const tick = core.get("tick"), fuel = core.get("fuel_left") + core.get("fuel_right");
  truck.fire("click");
  assert.ok(core.get("fuel_left") + core.get("fuel_right") > fuel + 0.05); assert.equal(core.get("tick"), tick);
  page.fly(2); page.keyUp("KeyB");
  const log = parseLog(sim.log());
  assert.deepEqual(log.sets.map((s) => s.name), ["fuel.left", "fuel.right"]);
  assert.equal(new Replay(other, log).finish(), "match");
});

test("a landing at another airport is told by that airport's runway", { skip: !page.supported }, async () => {
  const sim = await page.boot("?mode=flight"), land = sim.ground(), { core } = sim;
  sim.pause(true);
  const pilot = createPilot(core, JSON.parse(readFileSync(new URL("../tools/cross-country/hpn-dxr.json", import.meta.url), "utf8"))[0]);
  let x = core.snapshot(), card = null;
  for (let n = 0; !card && !pilot.done && n < 36000; n++) {
    const wire = pilot.fly(x), until = x.tick + 12;
    while (core.get("tick") < until) try { core.step(until - core.get("tick"), wire); } catch (e) { if (!(e instanceof GroundWanted)) throw e; await land.wanted(); }
    x = core.snapshot(); if (n % 50 === 0) land.follow(x.lat / D, x.lon / D);
    if (n % 600 === 0) await page.idle(1);
    if (n > 600 && x.agl < 30) { sim.scene(true); page.frames(1); card = sim.feel().card; }
  }
  const said = card?.lines.join(" ") ?? "", past = +said.match(/(\d+) ft past the threshold/)?.[1];
  assert.ok(past > 0 && past < 3000, "past Danbury's own threshold: " + JSON.stringify(card) + x.contacts);
});
