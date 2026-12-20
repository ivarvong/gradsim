import { test } from "node:test";
import assert from "node:assert/strict";
import { boot, frames, keyDown, keyUp, $, windowEvent } from "./support/page.mjs";
import { flightRuntime } from "../web/aircraft/runtime.js";
import { pilotCommand } from "../web/flight-deck.js";

test("a turn is bounded and only cockpit inputs are accepted", () => {
  for (const cmd of [{ ms: 0 }, { ms: 5001 }, { ms: 20, hold: ["KeyR"] }, { ms: 20, tap: ["KeyQ"] }]) {
    assert.throws(() => pilotCommand(cmd, 120, flightRuntime("c172")));
  }
});

test("dual flight uses the keyboard's wire, pauses between turns, yields to the human and replays", async () => {
  const sim = await boot("?mode=flight&start=final&pilot=dual");
  frames(2);
  const deck = window.flightDeck;
  const start = sim.core.get("tick");
  assert.equal(deck.read().panel.kias, 65);
  assert.equal(deck.read().pilot, "model");
  assert.equal(deck.read().paused, true);
  assert.equal(deck.read().panel.agl, undefined);
  assert.equal(deck.read().panel.lat, undefined);
  const cmd = deck.step({ hold: ["pitch.pull", "throttle.decrease"], ms: 200 });
  assert.throws(() => deck.step({ ms: 100 }));
  frames(20);
  assert.equal((await cmd).elapsedMs, 200);
  assert.equal(sim.core.get("tick") - start, 0.2 * sim.core.schema.tick_hz);
  const first = sim.core.fingerprint();
  frames(8);
  assert.equal(sim.core.fingerprint(), first);
  // Same Cessna, same spawn, this time the actual page key handlers.
  deck.handoff();
  sim.start("final");
  frames(1, 0);
  keyDown("ArrowDown"); keyDown("KeyS"); frames(12); keyUp("ArrowDown"); keyUp("KeyS");
  assert.equal(sim.core.fingerprint(), first);
  frames(1);
  $("pilotSeat").fire("click");
  const steer = deck.step({ ms: 2000, hold: ["ArrowLeft"] });
  frames(5);
  keyDown("ArrowRight");
  assert.equal((await steer).interrupted, true);
  assert.equal(deck.read().pilot, "human");
  assert.throws(() => deck.step({ ms: 100 }));
  frames(6); keyUp("ArrowRight"); frames(1);
  $("pilotSeat").fire("click");
  const more = deck.step({ ms: 1000 });
  frames(2);
  windowEvent("blur");
  assert.equal((await more).paused, true);
  assert.equal(deck.read().pilot, "human");
  sim.pause(false); sim.replay(); frames(120);
  assert.match(sim.message(), /matched bit-for-bit/);
});
