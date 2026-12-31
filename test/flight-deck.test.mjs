import { test } from "node:test";
import assert from "node:assert/strict";
import { boot, frames, drawn, keyDown, keyUp, $, windowEvent, documentEvent } from "./support/page.mjs";
import { flightRuntime } from "../web/aircraft/runtime.js";
import { pilotCommand } from "../web/flight-deck.js";

test("a turn is bounded and only cockpit inputs are accepted", () => {
  for (const cmd of [{ ms: 0 }, { ms: 5001 }, { ms: 20, hold: ["KeyR"] }, { ms: 20, tap: ["KeyP"] }]) {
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
  assert.deepEqual(deck.controls().axes.trim, [-1, 1]);
  for (const axes of [{ pitch: NaN }, { trim: 1.1 }, { throttle: -1 }, { altitude: 3000 }, []])
    assert.throws(() => deck.step({ ms: 100, axes }));
  assert.throws(() => deck.step({ ms: 100, hold: ["ArrowDown"], axes: { pitch: 0.1 } }));
  const cmd = deck.step({ hold: ["pitch.pull", "throttle.decrease"], ms: 200 });
  assert.throws(() => deck.step({ ms: 100 }));
  drawn.length = 0;
  frames(12);
  assert.equal((await cmd).elapsedMs, 200);
  assert.ok(!drawn.includes("PAUSED"), "no pause flash on the last frame of a piloting turn");
  frames(1);
  assert.ok(drawn.includes("PAUSED"), "show the pause when no new command arrives");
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
  // 150 ms elapsed across the first 100 ms command. The next command
  // should finish with one more 50 ms frame, without losing any ticks.
  sim.frameLog(true);
  const pair = (async () => {
    assert.equal((await deck.step({ ms: 100 })).elapsedMs, 100);
    assert.equal((await deck.step({ ms: 100 })).elapsedMs, 100);
  })();
  frames(1, 50); frames(1, 100);
  await Promise.resolve();
  frames(1, 50);
  assert.deepEqual(sim.frameLog().ticks, [6, 6, 12]);
  await pair;
  const trim = deck.read().controls.trim;
  for (let i = 1; i <= 5; i++) {
    const axes = { pitch: 0.02, roll: -0.015, trim: 0.5, throttle: 0.36 };
    const next = deck.step({ ms: 100, axes });
    frames(6);
    const { controls, paused } = await next;
    assert.equal(paused, true);
    assert.equal(controls.pitch, axes.pitch);
    assert.equal(controls.roll, axes.roll);
    assert.equal(controls.throttle, axes.throttle);
    assert.ok(Math.abs(controls.trim - trim - i * 0.006) < 1e-9);
  }
  const steer = deck.step({ ms: 2000, hold: ["ArrowLeft"] });
  frames(5);
  keyDown("ArrowRight");
  assert.equal((await steer).interrupted, true);
  assert.equal(deck.read().pilot, "human");
  assert.throws(() => deck.step({ ms: 100 }));
  frames(6); keyUp("ArrowRight"); frames(1);
  $("pilotSeat").fire("click");
  // Typing into the browser's console takes the window's focus. It takes neither the turn nor the seat.
  const more = deck.step({ ms: 200 });
  frames(2);
  windowEvent("blur");
  frames(12);
  assert.equal((await more).elapsedMs, 200);
  assert.equal(deck.read().pilot, "model");
  windowEvent("blur");
  const typed = deck.step({ ms: 100 }); frames(8);
  assert.equal((await typed).elapsedMs, 100, "a command given while the window is elsewhere flies");
  // A page put away draws no frames: its turn ends there, and the seat is still the model's.
  const away = deck.step({ ms: 1000 }); frames(2);
  document.visibilityState = "hidden"; documentEvent("visibilitychange"); document.visibilityState = "visible";
  const cut = await away;
  assert.deepEqual([cut.interrupted, cut.paused, cut.pilot], [true, true, "model"]);
  deck.handoff();
  assert.throws(() => deck.step({ ms: 100 }), /The pilot has the controls/);
  sim.pause(false); sim.replay(); frames(120);
  assert.match(sim.message(), /matched bit-for-bit/);
});
