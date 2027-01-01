// One switch is called Autopilot on the Cessna: the airplane's own, on the Systems sheet and the Q key. A person's own autopilot is a program
// among others, or has the place of the airplane's if it is called that; and what was flown while a program was the Cessna's goes on to the bit.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import * as page from "./support/page.mjs";

const { $, supported, press, fly, frames, idle } = page, skip = supported ? false : "needs node 22.15 (module.registerHooks)";
const sim = supported ? await page.boot("?mode=flight&start=final", { width: 400, height: 800, coarse: true }) : null;
const all = (e) => [e, ...(e.children ?? []).flatMap((c) => (typeof c === "string" ? [] : all(c)))], has = (id) => all($("aboard")).find((e) => e.id === id);
const click = (id) => { const b = has(id); assert.ok(b, id + " in " + all($("aboard")).map((e) => e.id).filter(Boolean)); b.fire("click"); frames(2); }, aboard = () => sim.programs.host.programs.map((p) => p.name);
const steers = () => $("sSteer").querySelectorAll("button").find((b) => b.classList.contains("on"))?.dataset.v, sheet = (id) => { $(id).fire("pointerdown"); fly(0.2); };
const until = async (done) => { for (let k = 0; k < 400 && !done(); k++) await idle(10); assert.ok(done()); frames(2); };

test("the switch on the Systems sheet and the Q key are one thing, the airplane's own, and Programs has no other", { skip }, () => {
  assert.deepEqual(aboard(), []); $("fly").fire("click"); fly(1); sheet("programsBtn");
  assert.ok(!all($("aboard")).some((e) => /^autopilot/i.test(e.getAttribute?.("aria-label") ?? "")), "no Autopilot in Programs"); sheet("programsBtn");
  sheet("sysBtn"); assert.equal(steers(), "off"); press("KeyQ"); fly(1); assert.equal(steers(), "heading"); assert.equal(sim.core.panel().autopilot, 1); assert.ok($("sysBtn").classList.contains("on"));
  press("KeyQ"); fly(0.1); assert.equal(steers(), "off"); assert.equal(sim.core.panel().autopilot, 0); assert.ok(!$("sysBtn").classList.contains("on"));
});

test("a program that holds a heading is loaded, engaged and taken back in Programs, and Q gives the airplane to its own", { skip }, async () => {
  sheet("sysBtn"); sheet("programsBtn"); click("example-heading_hold"); await until(() => aboard().includes("heading_hold"));
  assert.ok(!has("knob-heading_hold-heading-up"), "no knobs before it flies");
  // With the keyboard's focus on the switch, as after a press in Chrome.
  const list = $("aboard").children[0]; list.contains = (e) => all(list).includes(e); click("program-heading_hold"); document.activeElement = has("program-heading_hold"); fly(1);
  assert.equal(sim.ap().on, true); assert.ok($("programsBtn").classList.contains("on")); const was = sim.ap().heading; click("knob-heading_hold-heading-up"); fly(0.5); assert.ok(Math.abs(sim.ap().heading - was - Math.PI / 180) < 1e-6); document.activeElement = null;
  press("KeyQ"); fly(1); assert.deepEqual([sim.ap().on, sim.cruise().on], [false, true], "one at a time");
  click("program-heading_hold"); fly(1.1); assert.deepEqual([sim.ap().on, sim.cruise().on], [true, false]);
  click("program-heading_hold"); assert.equal(sim.ap().on, false); assert.equal(sim.programs.flies("pitch"), false, "taken back"); click("remove-heading_hold"); assert.deepEqual(aboard(), []);
});

test("a person's own program called autopilot has the airplane's place, Q key and all, until it is removed", { skip }, async () => {
  const hold = readFileSync(new URL("./fixtures/programs/hold.wasm", import.meta.url));
  assert.ok((await sim.programs.load(hold, "autopilot")).ok); press("KeyQ"); fly(1);
  assert.deepEqual([sim.programs.own().engaged, sim.cruise().on], [true, false]); sheet("programsBtn"); sheet("sysBtn");
  assert.equal($("steerRow").hidden, true, "one switch by that name"); assert.match($("apNote").textContent, /Your own program has its place/); assert.equal($("rateRow").hidden, false, "time runs faster under it as under any");
  press("KeyQ"); fly(0.1); assert.equal(sim.programs.own().engaged, false);
  sim.programs.remove(sim.programs.own()); assert.equal($("steerRow").hidden, false); sim.start("final"); fly(1); press("KeyQ"); fly(1); assert.equal(sim.cruise().on, true); press("KeyQ"); sheet("sysBtn");
});

test("links and kept flights from when a program was the Cessna's autopilot go on with it, to the bit those versions flew", { skip, concurrency: true }, async (t) => {
  const { flights } = JSON.parse(readFileSync(new URL("./fixtures/autopilot-program.json", import.meta.url), "utf8"));
  const second = (input) => new Promise((ok, no) => { const p = spawn(process.execPath, [fileURLToPath(new URL("support/second-page.mjs", import.meta.url))]); let out = "", err = ""; p.stdout.on("data", (d) => { out += d; }); p.stderr.on("data", (d) => { err += d; }); p.on("close", () => { try { ok(JSON.parse(out.trim().split("\n").at(-1))); } catch { no(new Error(err.slice(-2000))); } }); p.stdin.end(JSON.stringify(input)); });
  await Promise.all(flights.flatMap((f) => [["kept", f.stored], ["bare", []]].map(([how, stored]) => t.test(`${f.from}, ${how}`, async () => {
    const { opened, later } = await second({ address: f.link, stored, until: f.until });
    assert.deepEqual([opened.tick, opened.fingerprint, opened.ap, opened.steers], [f.at.tick, f.at.fingerprint, true, "off"]); assert.deepEqual([later.tick, later.fingerprint], [f.until, f[how]]);
  }))));
});
