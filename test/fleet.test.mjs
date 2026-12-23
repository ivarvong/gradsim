import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { aircraftFor, fleet } from "../web/aircraft/fleet.js";
import { flightRuntime } from "../web/aircraft/runtime.js";
import { buildUrl, catalogFromWorld, parseScene } from "../web/scene.js";
import { pilotCommand } from "../web/flight-deck.js";
import { loadCore } from "../web/sim-host.js";
import { wantsHero } from "../web/gfx/flight-renderer.js";
import { boot, frames } from "./support/page.mjs";

const read = path => readFileSync(new URL("../web/" + path, import.meta.url));
const catalog = catalogFromWorld(JSON.parse(read("world/regions.json")), JSON.parse(read("world/world.json")).ephemeris);

test("each registered installation round trips and validates against the actual core", async () => {
  const core = await loadCore(read("sim.wasm"));
  assert.deepEqual(fleet.map(a => a.id).sort(), [...core.vehicles].sort());
  for (const { id, installations } of fleet) {
    assert.equal(new Set(installations.map(i => i.id)).size, installations.length);
    assert.ok(aircraftFor(id).cockpit);
    for (const cockpit of installations) {
      const runtime = flightRuntime(id, cockpit.id);
      runtime.validate(core.schema);
      const parsed = parseScene("?mode=flight&vehicle=" + id + "&installation=" + cockpit.id, catalog);
      assert.equal(parsed.ok, true);
      assert.deepEqual(parseScene(buildUrl(parsed.scene, catalog), catalog).scene, parsed.scene);
      const channels = core.schema.vehicle_controls[id];
      assert.throws(() => runtime.validate({ vehicle_controls: { [id]: [...channels].reverse() } }), /layout/);
    }
  }
  assert.equal(parseScene("?vehicle=c172&installation=tdi", catalog).ok, false);
  assert.equal(parseScene("?vehicle=sr71&installation=analog", catalog).ok, false);
  // Both aircraft can fly in WebGPU; the SR-71 only when the address asks for it.
  assert.equal(wantsHero({vehicle:"sr71"}, "desktop", new URLSearchParams("r=2")), true);
  assert.equal(wantsHero({vehicle:"sr71"}, "desktop", new URLSearchParams("")), false);
});

test("the same keys operate the installed aircraft, and other switches fail closed", () => {
  const action = id => pilotCommand({ ms: 50, tap: ["KeyG", "KeyH"] }, 120, flightRuntime(id)).actions;
  assert.deepEqual(action("c172").map(x => x.act), ["flaps", "carbHeat"]);
  assert.deepEqual(action("sr71").map(x => x.arg), ["KeyG", "KeyH"]);
  assert.throws(() => pilotCommand({ ms: 50, hold: ["KeyZ"] }, 120, flightRuntime("sr71")));
  assert.equal(pilotCommand({ ms: 50, tap: ["KeyK"] }, 120, flightRuntime("c172")).actions[0].act, "cageDg");
});

test("the SR-71 pilot reads the rendered TDI and operates the SAS through the page", async () => {
  const sim = await boot("?mode=flight&vehicle=sr71&installation=tdi&start=final&pilot=dual");
  frames(2);
  const deck = window.flightDeck, start = deck.read();
  assert.equal(start.vehicle, "sr71");
  assert.equal(start.panel.mach, 3);
  assert.equal(start.panel.engines.length, 2);
  assert.equal(start.panel.rpm, undefined);
  assert.equal(start.panel.lat, undefined);
  assert.equal(deck.controls().tap["sas.toggle"], "KeyH");
  assert.throws(() => deck.step({ms: 200, tap: ["carbHeat.toggle"]}));
  const pending = deck.step({ms: 200, tap: ["sas.toggle"]});
  frames(30);
  const result = await pending;
  assert.equal(result.panel.sas, !start.panel.sas);
  assert.equal(result.panel.sas, !!sim.sr71().sas);
  assert.equal(result.elapsedMs, 200);
  assert.equal(result.paused, true);
});

test("Cessna mixture and starter move the declared control channels", () => {
  const runtime = flightRuntime("c172");
  const args = {
    input: { pitch: 0, roll: 0, throttle: 0, trim: 0, brakeLeft: 0, brakeRight: 0 }, rudder: 0,
    cab: { flaps: 0, heat: 0, startUntil: 0, mixture: 1, mags: "both", fuel: "both" },
    held: { mixture: -1, starter: 1 }, dt: 1, setting: 2992,
    schema: { magneto_positions: ["off", "both", "start"], fuel_positions: ["both"] },
  };
  assert.deepEqual(runtime.analog(args).slice(8), [0.75, 0, 2, 0, 2992]);
  args.held = { mixture: 1, starter: 0 };
  assert.deepEqual(runtime.analog(args).slice(8), [1, 0, 1, 0, 2992]);
});
