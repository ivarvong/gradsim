// Programs in the page (web/programs/page.js in flight-page.js): their sheet, the autopilot as one program among others, a
// visitor's file beside it, what a program says and draws, a second airplane, a replay, and a flight carried on another day.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { boot, supported, press, fly, frames, idle, stored, $ } from "./support/page.mjs";
import { program, f64, i32 } from "./support/wasm.mjs";

const skip = supported ? false : "needs node 22.15 (module.registerHooks)";
const sim = supported ? await boot("?mode=flight&start=final") : null, wasm = (name) => readFileSync(new URL(name, import.meta.url));
const all = (e) => [e, ...e.children.flatMap((c) => (typeof c === "string" ? [] : all(c)))], texts = () => all($("aboard")).map((e) => e.textContent).filter(Boolean);
const has = (id) => all($("aboard")).find((e) => e.id === id), click = (id) => { const b = has(id); assert.ok(b, `a control ${id} in: ${texts().join(" | ")}`); b.fire("click"); frames(2); };
const get = (n) => sim.core.get(n), aboard = (name) => sim.programs.host.programs.find((p) => p.name === name);
const until = async (done, what) => { for (let k = 0; k < 400 && !done(); k++) await idle(10); assert.ok(done(), `${what}: ${texts().join(" | ")}`); };

test("the Cessna comes with no program aboard, and the heading hold is an example", { skip }, async () => {
  assert.deepEqual(sim.programs.host.programs, []);
  $("fly").fire("click"); fly(1); $("programsBtn").fire("pointerdown"); fly(0.2); click("example-heading_hold"); await until(() => aboard("heading_hold"), "the heading hold");
  frames(2); click("program-heading_hold"); fly(2);
  assert.equal(sim.ap().on, true); assert.ok(Math.abs(sim.ap().heading - get("heading")) < 0.1);
  assert.ok($("programsBtn").classList.contains("on"));
  click("program-heading_hold"); fly(0.1); assert.equal(sim.ap().on, false); assert.ok(!$("programsBtn").classList.contains("on"));
});

test("the sheet says what the heading hold does, and works it", { skip }, () => {
  fly(0.2);
  assert.ok(texts().some((t) => /Holds heading and pitch/.test(t)), texts().join(" | "));
  click("program-heading_hold"); fly(1); assert.equal(sim.ap().on, true);
  assert.ok(texts().includes("Heading hold has the controls"), texts().join(" | "));
  const heading = sim.ap().heading; click("knob-heading_hold-heading-up"); fly(0.5);
  assert.ok(Math.abs(sim.ap().heading - heading - Math.PI / 180) < 1e-6, "one click is a degree");
  click("program-heading_hold"); assert.equal(sim.ap().on, false); click("remove-heading_hold"); assert.equal(aboard("heading_hold"), undefined);
});

test("a visitor's file that can't be loaded says why, and one that can takes the controls when engaged", { skip }, async () => {
  const no = await sim.programs.load(new Uint8Array([0, 1, 2]), "notes");
  assert.match(no.error, /notes was not loaded: it is not a WebAssembly module/);
  assert.ok(texts().includes(no.error), "in the sheet");
  const lever = program({ imports: [["fly", "throttle", [f64], []], ["fly", "flaps", [f64], []]], body: [f64.const(0.4), ["call", 0], f64.const(1), ["call", 1], i32.const(4)] });
  const { program: mine } = await sim.programs.load(lever, "mine");
  frames(2); assert.ok(texts().includes("flies the throttle, flaps"), texts().join(" | "));
  click("program-mine"); fly(0.5);
  assert.ok(mine.engaged, mine.why ?? "still engaged after its own levers moved"); assert.ok(Math.abs(get("throttle") - 0.4) < 1e-6);
  assert.ok(texts().includes("mine has the controls"));
  sim.programs.host.release(mine); fly(0.2);
  assert.ok(Math.abs(get("throttle") - 0.4) < 1e-6, "the lever stays where it was put");
  click("remove-mine"); assert.equal(aboard("mine"), undefined);
});

test("one that hangs is stopped, the pilot is told, and the flight goes on", { skip }, async () => {
  const { program: bad } = await sim.programs.load(wasm("./fixtures/programs/bad.wasm"), "bad");
  sim.programs.host.engage(bad); fly(0.5); sim.programs.host.turn(bad, "fault", 1); fly(0.5);
  assert.equal(bad.running, false); assert.match($("msg").textContent, /bad stopped: it ran too long .* You have the controls\./);
  assert.equal(get("status"), 0); assert.ok(texts().some((t) => /^bad stopped: it ran too long/.test(t)), texts().join(" | "));
  click("remove-bad");
});

test("a tower and an approach pilot from the examples talk, and the display draws on the view", { skip }, async () => {
  sim.start("final"); fly(0.5);
  for (const name of ["tower", "approach", "display"]) { click("example-" + name); await until(() => aboard(name), name); }
  frames(2); click("program-approach"); fly(5);
  const said = sim.programs.airspace.transcript().map((m) => m.text).join("\n");
  assert.match(said, /N172GS, Westchester Tower, .*cleared to land/); assert.match(said, /N172GS, cleared to land runway 16/);
  assert.equal(sim.programs.host.holds("pitch"), true); assert.equal($("pictures").children.length, 1);
});

test("another airplane flies in, and the tower talks to both", { skip }, async () => {
  click("addAirplane"); await until(() => sim.programs.other(), "a second airplane");
  const { core } = sim.programs.other(), at = [core.get("lat"), core.get("lon")];
  assert.equal(sim.programs.airspace.aircraft.length, 2);
  fly(12);
  assert.equal(core.get("status"), 0); assert.ok(core.get("contacts") === 0);
  assert.ok(Math.hypot((core.get("lat") - at[0]) * 6.37e6, (core.get("lon") - at[1]) * 4.8e6) > 250, "it has flown on");
  const said = sim.programs.airspace.transcript().filter((m) => m.name === "tower").map((m) => m.text).join("\n");
  assert.match(said, /N172GS/);
  click("addAirplane"); assert.equal(sim.programs.other(), null); assert.equal(sim.programs.airspace.aircraft.length, 1);
});

test("the flight they flew replays to the bit with them only watching", { skip }, () => {
  fly(2); const end = sim.core.fingerprint(), tick = get("tick");
  $("replay").fire("click"); fly(0.5);
  assert.ok(sim.programs.host.programs.every((p) => !p.engaged));
  for (let k = 0; k < 60 && !/matched bit-for-bit|DIVERGED/.test($("msg").textContent); k++) fly(0.5);
  assert.match($("msg").textContent, /matched bit-for-bit/); assert.equal(get("tick"), tick); assert.equal(sim.core.fingerprint(), end);
});

test("a flight put away here goes on another day with its programs where they were", { skip }, async () => {
  for (const name of ["tower", "approach", "display"]) sim.programs.remove(aboard(name));
  sim.start("final"); fly(1);
  await sim.programs.load(wasm("./fixtures/programs/hold.wasm"), "hold");
  sim.programs.host.engage(aboard("hold")); fly(3); sim.programs.host.turn(aboard("hold"), "altitude", 4); fly(5);
  const link = sim.link(), here = sim.core.fingerprint();
  fly(5); const then = [get("altitude_msl"), get("heading")], knob = aboard("hold").knobs.get("altitude").value;
  // The same address and the same device's storage, in a page of its own.
  const { spawnSync } = await import("node:child_process"), run = spawnSync(process.execPath, ["--input-type=module", "-e", `
    import { boot, stored, fly, press } from ${JSON.stringify(new URL("./support/page.mjs", import.meta.url).href)};
    stored.set("gradsim:programs", process.env.KEPT);
    const sim = await boot(process.env.LINK), at = sim.core.fingerprint(), p = sim.programs.host.programs.find((q) => q.name === "hold");
    const engaged = p?.engaged; sim.pause(false); fly(5);
    console.log("RESULT " + JSON.stringify({ at, engaged, after: [sim.core.get("altitude_msl"), sim.core.get("heading")], knob: p?.knobs.get("altitude").value }));`],
  { env: { ...process.env, KEPT: stored.get("gradsim:programs"), LINK: link.slice(link.indexOf("?")) }, encoding: "utf8" });
  const out = JSON.parse(/^RESULT (.*)$/m.exec(run.stdout)?.[1] ?? assert.fail(run.stderr.slice(-2000)));
  assert.equal(out.at, here, "the same instant"); assert.equal(out.engaged, true, "with the program flying");
  assert.equal(out.knob, knob); // The page's own help with the rudder starts afresh, so this is close and not to the bit; programs alone are (programs.test.mjs).
  assert.ok(Math.abs(out.after[0] - then[0]) < 0.5 && Math.abs(out.after[1] - then[1]) < 0.01, `${out.after} and ${then}`);
});

/** What index.html's stylesheet says of a canvas `within` (an element's id, or null for the page itself) with this `id`: its declarations, the strongest rule's last. */
function styled(id, within) {
  const css = [...readFileSync(new URL("../web/index.html", import.meta.url), "utf8").matchAll(/<style>([\s\S]*?)<\/style>/g)].map((m) => m[1]).join("\n").replace(/\/\*[\s\S]*?\*\//g, "");
  const is = (part, names) => names.includes(part.replace(/:.*/, "")), hits = [];
  for (const [, selectors, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) for (const one of selectors.split(",")) {
    const parts = one.trim().split(/[\s>]+/), last = parts.pop();
    if (!is(last, ["*", "canvas", ...(id ? ["#" + id] : ["canvas.picture", ".picture"])]) || !parts.every((p) => is(p, ["html", "body", ...(within ? ["#" + within] : [])]))) continue;
    hits.push([(one.match(/#/g) ?? []).length * 100 + (one.match(/[.:]/g) ?? []).length * 10 + parts.length + 1, body]);
  }
  return Object.fromEntries(hits.sort((a, b) => a[0] - b[0]).flatMap(([, body]) => body.split(";").map((d) => d.split(/:(.*)/s).slice(0, 2).map((t) => t?.trim())).filter(([k, v]) => k && v)));
}

test("a program's picture has the shape the program gave it, on a laptop and on a phone, and only the view fills the window", { skip }, async () => {
  sim.start("final"); fly(0.5); if (!aboard("display")) { click("example-display"); await until(() => aboard("display"), "display"); }
  const slab = program({ imports: [["draw", "frame", [f64, f64], []]], body: [f64.const(10), f64.const(4000), ["call", 0], i32.const(4)] });
  await sim.programs.load(slab, "slab"); fly(0.5);
  const css = styled(null, "pictures"), was = [globalThis.innerWidth, globalThis.innerHeight];
  assert.ok(!css.position && !css.inset, "it stands in its place among the pictures"); assert.ok(!css.height || css.height === "auto", `its height is its own, not ${css.height}`);
  const [, vw, px] = css.width.match(/^min\((\d+)vw, (\d+)px\)$/), tallest = Number(css["max-height"].match(/^(\d+)vh$/)[1]) / 100;
  assert.equal(css["object-fit"], "contain", "where its height is cut, it is made smaller, not squeezed");
  try {
    for (const [w, h] of [[1440, 900], [390, 844]]) {
      globalThis.innerWidth = w; globalThis.innerHeight = h;
      const wide = Math.min(vw / 100 * w, Number(px)); for (const c of $("pictures").children) Object.defineProperty(c, "clientWidth", { value: wide, configurable: true });
      fly(0.5);
      for (const p of [aboard("display"), aboard("slab")]) {
        const { width, height } = p.picture, c = $("pictures").children.findLast((e) => e.style.aspectRatio === `${width} / ${height}`);
        assert.ok(c, `${p.name} is ${width} to ${height} on the page`);
        assert.ok(c.width <= wide + 1 && c.height <= tallest * h + 1, `${p.name} is ${c.width} by ${c.height} in a window of ${w} by ${h}`);
        assert.ok(Math.abs(c.height - c.width * height / width) <= Math.max(1, height / width), `${p.name} is ${c.width} by ${c.height}`);
      }
    }
  } finally { [globalThis.innerWidth, globalThis.innerHeight] = was; }
  // The frame-budget view makes a canvas with only a width of its own, put on the page itself.
  assert.equal(styled(null, null).height, undefined, "no other canvas is told to fill the window");
  for (const id of ["scene", "inst", "c"]) assert.deepEqual([styled(id, null).position, styled(id, null).height, styled(id, null).width], ["fixed", "100%", "100%"], id);
  sim.programs.remove(aboard("slab")); assert.equal(aboard("slab"), undefined);
});
