// Programs in the page (web/programs/page.js in flight-page.js): the menu's part, the AP button as one program among others,
// a visitor's file beside it, what a program says and draws, a state link and a replay.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { boot, supported, press, fly, frames, $ } from "./support/page.mjs";
import { program, f64, i32 } from "./support/wasm.mjs";

const skip = supported ? false : "needs node 22.15 (module.registerHooks)";
const sim = supported ? await boot("?start=final") : null, wasm = (name) => readFileSync(new URL(name, import.meta.url));
const all = (e) => [e, ...e.children.flatMap((c) => (typeof c === "string" ? [] : all(c)))], texts = () => all($("programs")).map((e) => e.textContent).filter(Boolean);
const click = (text) => { const b = all($("programs")).find((e) => e.textContent === text); assert.ok(b, `a button ${text} in: ${texts().join(" | ")}`); b.fire("click"); frames(2); };
const get = (n) => sim.core.get(n), aboard = (name) => sim.programs.host.programs.find((p) => p.name === name);

test("the Cessna comes with its autopilot aboard as a program, and Q engages it", { skip }, () => {
  assert.deepEqual(sim.programs.host.programs.map((p) => p.name), ["autopilot"]);
  assert.equal(sim.paused(), true); $("menuBtn").fire("pointerdown"); assert.ok(texts().includes("autopilot"), "listed while the flight waits"); $("menuBtn").fire("pointerdown");
  press("Space"); fly(1); press("KeyQ"); fly(2);
  assert.equal(sim.ap().on, true); assert.ok(Math.abs(sim.ap().heading - get("heading")) < 0.1);
  assert.ok($("ap").classList.contains("on"));
  press("KeyQ"); fly(0.1); assert.equal(sim.ap().on, false); assert.ok(!$("ap").classList.contains("on"));
});

test("the menu says what each program may do, and works it", { skip }, () => {
  $("menuBtn").fire("pointerdown"); fly(0.2);
  assert.ok(texts().some((t) => /flies the pitch, roll, yaw, trim/.test(t)), texts().join(" | "));
  click("Engage"); fly(1); assert.equal(sim.ap().on, true);
  const heading = sim.ap().heading; click("+"); fly(0.5);
  assert.ok(Math.abs(sim.ap().heading - heading - Math.PI / 180) < 1e-6, "one click is a degree");
  click("Let go"); assert.equal(sim.ap().on, false);
});

test("a visitor's file that can't be loaded says why, and one that can takes the controls when engaged", { skip }, async () => {
  const no = await sim.programs.load(new Uint8Array([0, 1, 2]), "notes");
  assert.match(no.error, /notes was not loaded: it is not a WebAssembly module/);
  const lever = program({ imports: [["fly", "throttle", [f64], []], ["fly", "flaps", [f64], []]], body: [f64.const(0.4), ["call", 0], f64.const(1), ["call", 1], i32.const(4)] });
  const { program: mine } = await sim.programs.load(lever, "mine");
  sim.programs.host.engage(mine); fly(0.5);
  assert.ok(mine.engaged, mine.why ?? "still engaged after its own levers moved"); assert.ok(Math.abs(get("throttle") - 0.4) < 1e-6);
  sim.programs.host.release(mine); fly(0.2);
  assert.ok(Math.abs(get("throttle") - 0.4) < 1e-6, "the lever stays where it was put");
  assert.equal(aboard("mine").engaged, false); sim.programs.remove(mine);
});

test("one that hangs is stopped, the pilot is told, and the flight goes on", { skip }, async () => {
  const { program: bad } = await sim.programs.load(wasm("./fixtures/programs/bad.wasm"), "bad");
  sim.programs.host.engage(bad); fly(0.5); sim.programs.host.turn(bad, "fault", 1); fly(0.5);
  assert.equal(bad.running, false); assert.match($("msg").textContent, /bad stopped: it ran too long .* You have the controls\./);
  assert.equal(get("status"), 0); assert.ok(texts().some((t) => /Stopped: it ran too long/.test(t)));
  sim.programs.remove(bad);
});

test("a tower and an approach pilot from the menu's examples talk, and the display draws on the view", { skip }, async () => {
  sim.start("final"); fly(0.5);
  for (const [name, title] of [["tower", "Tower"], ["approach", "Approach pilot"], ["display", "Flight display"]]) {
    click(title); for (let k = 0; k < 200 && !aboard(name); k++) await new Promise((r) => setImmediate(r));
    assert.ok(aboard(name), `${name}: ${texts().join(" | ")}`);
  }
  sim.programs.host.engage(aboard("approach")); fly(5);
  const said = sim.programs.airspace.transcript().map((m) => m.text).join("\n");
  assert.match(said, /N172GS, Westchester Tower, .*cleared to land/); assert.match(said, /N172GS, cleared to land runway 16/);
  assert.equal(sim.programs.host.holds("pitch"), true); assert.equal($("pictures").children.length, 1);
});

test("the flight they flew replays to the bit with them only watching", { skip }, () => {
  fly(2); const end = sim.core.fingerprint(), tick = get("tick");
  $("replay").fire("click"); fly(0.5);
  assert.ok(sim.programs.host.programs.every((p) => !p.engaged));
  for (let k = 0; k < 40 && !/matched bit-for-bit|DIVERGED/.test($("msg").textContent); k++) fly(0.5);
  assert.match($("msg").textContent, /matched bit-for-bit/); assert.equal(get("tick"), tick); assert.equal(sim.core.fingerprint(), end);
});
