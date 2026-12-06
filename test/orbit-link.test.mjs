// An instant of an orbit is a URL: the spawn is the query, the burns since are the fragment (#o=). A fresh WebAssembly
// instance plays them and arrives on the same fingerprint, with the same propellant, and flies on the same.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadOrbit, circularSpeed, hohmannThrust } from "../web/orbit-host.js";
import { buildId } from "../web/sim-host.js";
import { catalogFromWorld, parseScene, buildUrl, describeScene } from "../web/scene.js";
import { encodeOrbit, decodeOrbit, orbitText, playOrbit, ORBIT_LINK_VERSION } from "../web/orbit-link.js";

const at = (p) => new URL(p, import.meta.url);
const wasm = readFileSync(at("../web/sim.wasm"));
const json = (p) => JSON.parse(readFileSync(at(p), "utf8"));
const catalog = catalogFromWorld(json("../web/world/regions.json"), json("../web/world/world.json").ephemeris);
const ORIGIN = "https://gradsim.com/";

/** Fly as the page does (orbit-page.js): hold a burn for some seconds, and keep the run-length log. */
function flight(orbit, spawn, plan) {
  let state = orbit.spawn(spawn.alt, spawn.speed, spawn.fpa, spawn.prop);
  const log = [];
  for (const [ticks, thrust, axis] of plan) {
    state = orbit.step(ticks, thrust, axis);
    const last = log[log.length - 1];
    if (last && last.thrust === thrust && last.axis === axis) last.ticks += ticks; else log.push({ ticks, thrust, axis });
  }
  return { state, log };
}

test("an orbit instant goes through a URL into a fresh instance: tick, burns and propellant, on the same fingerprint", async () => {
  const scene = parseScene("?mode=orbit&setup=hohmann&warp=60", catalog).scene;
  const spawn = { alt: scene.alt, speed: scene.spd ?? circularSpeed(scene.alt), fpa: scene.fpa, prop: scene.prop };
  const first = hohmannThrust(400000, 800000, scene.prop, 20);
  const plan = [[20, first, 1], [1500, 0, 0], [1250, 0, 0], [15, 2000, 1], [600, 0, 0], [8, 2000, 2], [333, 0, 0]];
  const whole = await loadOrbit(wasm), { state, log } = flight(whole, spawn, plan);
  assert.equal(log.length, 6, "two coasts in a row are one segment");
  assert.ok(state.propellant < scene.prop && state.propellant > 0);
  const text = encodeOrbit({ build: buildId(wasm), tick: state.tick, propellant: state.propellant, fingerprint: state.fingerprint, paused: true, held: { thrust: 0, axis: 0 }, log });
  const url = ORIGIN + buildUrl({ ...scene, orbit: { ok: true, text } }, catalog);
  assert.match(url, /^https:\/\/gradsim\.com\/\?mode=orbit&setup=hohmann&warp=60&v=1#o=[A-Za-z0-9_-]+$/);

  const u = new URL(url), parsed = parseScene(u.search, catalog, u.hash);
  assert.equal(parsed.ok, true);
  assert.deepEqual({ ...parsed.scene.orbit, text: null }, { ok: true, text: null, build: buildId(wasm), tick: 3726, propellant: state.propellant, burns: 3, segments: 6, fingerprint: state.fingerprint, paused: true });
  assert.equal(buildUrl(parsed.scene, catalog), u.search + u.hash, "canonical");
  assert.match(describeScene(parsed.scene, catalog), /3726 s later, after 3 burns, with \d+\.\d kg of propellant left/);
  const decoded = decodeOrbit(orbitText(u.hash));
  assert.deepEqual(decoded.orbit.log, log);
  const fresh = await loadOrbit(wasm), played = playOrbit(fresh, spawn, decoded.orbit);
  assert.equal(played.exact, true);
  assert.deepEqual(played.state, state, "position, velocity, mass, propellant, tick and fingerprint");
  assert.ok(played.trail.length > 60, "with a trail to draw");
  const a = whole.step(900, 1500, 1), b = fresh.step(900, 1500, 1);
  assert.equal(b.fingerprint, a.fingerprint, "and both fly on to the same bits");
  assert.notEqual(a.fingerprint, state.fingerprint);
  console.log(`orbit: ${log.length} segments to t ${state.tick} s, ${state.propellant.toFixed(2)} kg left, URL ${url.length} characters, replayed ${played.state.fingerprint}, flown on ${b.fingerprint}`);

  // Another log to the same time is another orbit, and the link says so rather than passing it off.
  const other = playOrbit(await loadOrbit(wasm), spawn, { ...decoded.orbit, log: [{ ticks: 3726, thrust: 0, axis: 0 }] });
  assert.equal(other.exact, false);
});

test("a cut, altered or misplaced orbit fragment is an error in words, and the scene still opens", async () => {
  const text = encodeOrbit({ build: "86ecba31", tick: 30, propellant: 390.5, fingerprint: "0123456789abcdef", paused: false, held: { thrust: 2000, axis: 1 }, log: [{ ticks: 10, thrust: 0, axis: 0 }, { ticks: 20, thrust: 2000, axis: 1 }] });
  const good = decodeOrbit(text);
  assert.deepEqual(good.orbit, { build: "86ecba31", tick: 30, propellant: 390.5, held: { thrust: 2000, axis: 1 }, paused: false, log: [{ ticks: 10, thrust: 0, axis: 0 }, { ticks: 20, thrust: 2000, axis: 1 }], fingerprint: "0123456789abcdef" });
  for (let n = 0; n < text.length; n++) assert.equal(decodeOrbit(text.slice(0, n)).error.code, "bad-orbit-state", `cut to ${n}`);
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  for (let n = 0; n < text.length; n++) assert.equal(decodeOrbit(text.slice(0, n) + alphabet[(alphabet.indexOf(text[n]) + 1 + (n % 62)) % 64] + text.slice(n + 1)).ok, false, `altered at ${n}`);
  const raw = Buffer.from(text, "base64url"), fnv = (b, n) => { let h = 0x811c9dc5; for (let i = 0; i < n; i++) h = Math.imul(h ^ b[i], 0x01000193) >>> 0; return h; };
  raw[2] = ORBIT_LINK_VERSION + 1; raw.writeUInt32LE(fnv(raw, raw.length - 4), raw.length - 4);
  assert.equal(decodeOrbit(raw.toString("base64url")).error.code, "orbit-state-version");
  const cut = parseScene("?mode=orbit", catalog, "#o=" + text.slice(0, 20));
  assert.equal(cut.ok, true);
  assert.equal(cut.scene.orbit.error.code, "bad-orbit-state");
  assert.equal(buildUrl(cut.scene, catalog), "?mode=orbit&v=1", "a refused orbit is not written back");
  assert.equal(parseScene("?mode=flight", catalog, "#o=" + text).scene.orbit.error.code, "orbit-state-without-orbit");
  assert.equal(parseScene("?mode=orbit", catalog, "").scene.orbit, undefined);
  assert.throws(() => encodeOrbit({ build: "86ecba31", tick: 31, propellant: 1, fingerprint: "00", log: [{ ticks: 30, thrust: 0, axis: 0 }] }), /the log is 30 s/);
});

test("the longest orbit link stays under 2,000 characters, and a longer log is not made into a link", () => {
  const log = Array.from({ length: 96 }, (_, i) => ({ ticks: 1000 + i, thrust: i % 2 ? 2000.123456789 : 0, axis: i % 3 }));
  const tick = log.reduce((a, s) => a + s.ticks, 0);
  const text = encodeOrbit({ build: "ffffffff", tick, propellant: 123.456789, fingerprint: "ffffffffffffffff", paused: true, held: { thrust: 2000, axis: 2 }, log });
  const scene = parseScene("?mode=orbit&alt=35786000.5&spd=3074.6601&fpa=-12.5&prop=400&warp=600", catalog).scene;
  const url = ORIGIN + buildUrl({ ...scene, orbit: { ok: true, text } }, catalog);
  console.log(`longest orbit link: ${url.length} characters for 96 burn changes over ${tick} s`);
  assert.ok(url.length < 2000, `${url.length}`);
  assert.deepEqual(decodeOrbit(text).orbit.log, log);
  assert.equal(encodeOrbit({ build: "ffffffff", tick: tick + 5, propellant: 1, fingerprint: "00", log: [...log, { ticks: 5, thrust: 1, axis: 1 }] }), null);
});
