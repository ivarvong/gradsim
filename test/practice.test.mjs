import test from "node:test";
import assert from "node:assert/strict";
import { boot, frames } from "./support/page.mjs";
import { energyHeight, energyMeter, patternLog } from "../web/practice.js";
import { runwayTerms } from "../web/world.js";

test("energy height trades airspeed against height independent of ground speed and field elevation", () => {
  const speed = Math.sqrt(2 * 9.80665 * 30.48);
  const e = energyHeight({ altitude: 2000, true_airspeed: speed, ground_speed: 90 }, 2000);
  assert.ok(Math.abs(e.totalFt - 100) < 1e-9);
  assert.equal(energyHeight({ altitude: 100, true_airspeed: 0 }, 0).totalFt, 100 / .3048);
  assert.equal(energyHeight({ altitude: 0 }, 0), null);
  const sample = energyMeter(120, 2000);
  const at = tick => sample({ tick, altitude: 2000 + 30.48 - tick / 120 * 3.048, true_airspeed: 0 });
  for (let i = 0; i <= 240; i++) at(i);
  assert.ok(Math.abs(at(240).rateFpm + 600) < 1e-8);
  assert.equal(at(120).rateFpm, null);
  assert.equal(at(600).rateFpm, null);
});

test("a bounce counts once, a touch-and-go rearms the next lap and drift uses runway right", () => {
  const origin = { lat: 41, lon: -73 };
  assert.equal(runwayTerms({ ...origin, heading: 340 }, origin, 160).driftSign, -1);
  const sample = patternLog({ name: "16", elevation: 50, bearing: 160, lengthFt: 5000, widthFt: 100 }, 120);
  const run = (tick, height, contacts, touchdown_time, alongFt = 1050) => sample({
    tick, altitude: height + 50, contacts, ground_track: 160 * Math.PI / 180, touchdown_time,
  }, [100, 0], touchdown_time ? { alongFt, acrossFt: 8 } : null);
  run(0, 100, 0);
  assert.equal(run(120, 0, 1, 1).history[0].targetErrorFt, 50);
  run(240, 3, 0, 1);
  assert.equal(run(360, 0, 1, 3).landings, 1);
  run(4800, 80, 0, 3);
  const second = run(48000, 0, 1, 400, -10);
  assert.equal(second.landings, 2);
  assert.equal(second.history[0].onRunway, false);
  assert.equal(second.history[1].onRunway, true);
});

test("KJAC ILS in weather, dual AP handoff, two downwind entries and optional observations", async () => {
  const sim = await boot("?mode=flight&place=kjac&start=ils&wx=marine-layer&pilot=dual&show=energy,pattern,ils");
  frames(2);
  const deck = window.flightDeck, { nav } = sim.readings();
  assert.ok(sim.readings().vsi < -150);
  assert.equal(nav.ident, "IJAC");
  assert.equal(nav.freq, 109.1);
  assert.equal(nav.obs, 187);
  assert.ok(nav.valid && nav.glideslopeValid && Math.abs(nav.glideslope) < .15);
  assert.equal(deck.read().training.ils.ident, nav.ident);
  assert.equal("trail" in deck.read().training.pattern, false);
  const toggle = async () => {
    const step = deck.step({ tap: ["autopilot.toggle"], ms: 100 });
    frames(10);
    return (await step).autopilot;
  };
  assert.equal(await toggle(), true);
  assert.equal(await toggle(), false);
  deck.handoff();
  sim.start("downwind"); sim.pause(true); frames(1);
  const downwind = deck.read().training.pattern;
  assert.equal(downwind.phase, "Downwind");
  assert.ok(Math.abs(downwind.alongFt - 1000) < 100);
  assert.ok(Math.abs(downwind.rightFt + 0.55 * 1852 / .3048) < 100);
  assert.ok(sim.input.throttle > 0);
  sim.start("power180"); sim.pause(true); frames(1);
  assert.equal(sim.input.throttle, 0);
  assert.match(sim.link(), /start=power180/);
  sim.pause(false); frames(3);
  assert.equal(sim.core.get("throttle"), 0);
  const before = sim.core.fingerprint();
  for (const layer of ["pattern", "energy", "ils"]) sim.layer(layer, false);
  assert.equal(deck.read().training, undefined);
  assert.equal(sim.core.fingerprint(), before);
});

test("crossing the threshold on final is not a departure and a stopped symbol follows the nose", () => {
  const read = patternLog({ name: "16", elevation: 0, bearing: 160, lengthFt: 5000, widthFt: 100 }, 120);
  const run = (tick, x, contacts, speed) => read({ tick, contacts, altitude: 40, ground_speed: speed,
    ground_track: (speed ? 160 : 30) * Math.PI / 180, heading: 160 * Math.PI / 180 }, [x, 0], null);
  assert.equal(run(0, 10, 0, 32).phase, "Upwind");
  assert.equal(run(120, -10, 0, 32).phase, "Final");
  assert.equal(run(240, 25, 0, 31).phase, "Final");
  const stop = run(360, 150, 1, 0);
  assert.equal(stop.phase, "Ground");
  assert.equal(stop.trackDeg, 0);
  assert.equal(run(600, 700, 0, 33).phase, "Upwind");
});
