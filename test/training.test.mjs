import { test } from "node:test";
import assert from "node:assert/strict";
import { approachGeometry, ilsMonitor } from "../web/training.js";
import { parseScene, buildUrl, catalogFromWorld } from "../web/scene.js";
import { wantsHero } from "../web/gfx/flight-renderer.js";
import { readFileSync } from "node:fs";
import { boot, frames, $ } from "./support/page.mjs";

const read = name => JSON.parse(readFileSync(new URL("../web/world/" + name, import.meta.url)));
const catalog = catalogFromWorld(read("regions.json"), read("world.json").ephemeris);
const rw = { name: "TEST 09", elevation: 100, crossing: 15, angle: 3, bearing: 90 };
const slope = Math.tan(3 * Math.PI / 180);
const s = { altitude: 115 + 1000 * slope, ground_track: Math.PI/2, ground_speed: 30, vertical_speed: -30 * slope, contacts: 0 };

test("aim, slope, height and convergence share a runway reference independent of terrain below the aircraft", () => {
  const a = approachGeometry({ ...s, agl: 600 }, [-1000, 0], rw);
  assert.equal(a.angleToAimDeg, 3);
  assert.equal(a.pathErrorFt, 0);
  assert.equal(a.pathErrorRateFpm, 0);
  assert.equal(a.pathRateFpm, -309);
  assert.equal(a.aimPastThresholdFt, 939);
  const b = approachGeometry({ ...s, altitude: s.altitude + 3.048, ground_track: 1.7, vertical_speed: -3 }, [-1000, 6.096], rw);
  assert.equal(b.lateralFt, 20);
  assert.equal(b.pathErrorFt, 10);
  assert.ok(b.driftKt > 0 && b.pathErrorRateFpm < 0);
  assert.ok(b.angleToAimDeg > a.angleToAimDeg);
  assert.equal(approachGeometry(s, [300, 1], rw).angleToAimDeg, null);
  assert.equal(approachGeometry({...s, contacts: 1}, [0, 0], rw).pathErrorFt, null);
  assert.equal(approachGeometry({...s, ground_track: -Math.PI/2}, [-100, 0], rw).phase, "outbound");
});

test("ILS monitor flags missing signals and shared-frequency reciprocal runways", () => {
  const nav = { index: 1, valid: true, needle: 0.4, glideslopeValid: true, glideslope: -0.5 };
  const core = { nav: () => nav };
  assert.equal(ilsMonitor(core, "HPN 16").localizer, null);
  assert.equal(ilsMonitor(core, "HPN 34").glideslope, -0.5);
  nav.glideslopeValid = false;
  assert.equal(ilsMonitor(core, "HPN 34").glideslope, null);
  assert.equal(ilsMonitor(core, "HPN 34").localizer, 0.4);
  assert.equal(ilsMonitor(core, "OTHER").ident, null);
});

test("training layers are flight-only and preserve WebGPU selection", () => {
  const q = "?mode=flight&show=approach,ils";
  const {scene} = parseScene(q, catalog);
  assert.equal(wantsHero(scene, "desktop", new URLSearchParams(q)), true);
  assert.deepEqual(parseScene(buildUrl(scene, catalog), catalog).scene.show, ["approach", "ils"]);
  assert.equal(parseScene("?mode=observe&show=approach", catalog).ok, false);
});

test("training is absent by default, independently toggled and shared with the pilot on the same tick", async () => {
  const sim = await boot("?mode=flight&start=final&pilot=dual");
  frames(2);
  const deck = window.flightDeck, before = sim.core.fingerprint();
  assert.equal("training" in deck.read(), false);
  assert.ok(sim.layers().filter(l => ["approach","ils"].includes(l.id)).every(l => !l.on));
  sim.layer("approach", true); frames(2);
  const a = deck.read().training;
  assert.equal(a.ils, undefined);
  assert.equal(a.approach.angleToAimDeg, 3);
  assert.equal($("aim").textContent, "3.00°");
  assert.equal($("approachCard").hidden, false);
  sim.layer("ils", true); frames(2);
  const r = deck.read().training.ils;
  assert.equal(r.ident, "IHPN");
  assert.ok(Number.isFinite(r.glideslope));
  assert.equal($("ilsCard").hidden, false);
  assert.match(location.search, /show=approach,ils/);
  sim.layer("approach", false);
  assert.equal($("approachCard").hidden, true);
  assert.equal(deck.read().training.approach, undefined);
  assert.deepEqual(deck.read().training.ils, r);
  sim.layer("ils", false);
  assert.equal("training" in deck.read(), false);
  assert.equal($("ilsCard").hidden, true);
  assert.doesNotMatch(location.search, /show=/);
  assert.equal(sim.core.fingerprint(), before);
});
