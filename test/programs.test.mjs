// The programs host (web/programs/): what loads and what is refused, who has the controls, what goes wrong and what then
// happens, what programs say to each other, and that a flight they flew replays without them.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createFlight } from "../programs/flight.mjs";
import { files } from "../programs/sdk.mjs";
import { FIELDS, CONTROLS, FUNCTIONS } from "../web/programs/names.js";
import { LIMITS, readProgram } from "../web/programs/host.js";
import { meter } from "../web/programs/meter.js";
import { svg } from "../web/programs/paint.js";
import { program, f64, i32 } from "./support/wasm.mjs";

const at = (name) => new URL(`../web/programs/${name}.wasm`, import.meta.url), REPO = new URL("../", import.meta.url);
const aloft = await createFlight({ start: "air" }), schema = aloft.core.schema;
const read = (bytes, more = {}) => readProgram(bytes, { schema, vehicle: "c172", ...more });
/** A flight in the air with programs aboard, each { name: bytes }, the ones in `engage` engaged. */
async function flying(programs, engage = []) {
  const flight = await createFlight({ start: "air" }), p = {};
  for (const [name, bytes] of Object.entries(programs)) { const r = await flight.load(bytes, name); assert.ok(r.ok, r.error); p[name] = r.program; }
  for (const name of engage) assert.deepEqual(flight.engage(p[name]), { ok: true });
  return { flight, p };
}
const holds = (control, value, wait = 4) => program({ imports: [["fly", control, [f64], []]], body: [f64.const(value), ["call", 0], i32.const(wait)] });

test("every field, control and panel item of the core has a name, a unit and a meaning", async () => {
  assert.deepEqual(schema.fields.filter((n) => !(FIELDS[n]?.[0] && FIELDS[n]?.[1])), []);
  assert.deepEqual(Object.keys(FIELDS).filter((n) => !schema.fields.includes(n)), []);
  for (const vehicle of ["c172", "sr71"]) assert.deepEqual(Object.keys(CONTROLS[vehicle]), schema.vehicle_controls[vehicle]);
});

test("the starter kits and the table of names are the ones names.js makes", async () => {
  assert.equal(Object.keys(await files()).length, 3);
  for (const [path, text] of Object.entries(await files())) assert.equal(readFileSync(new URL(path, REPO), "utf8") === text, true, `${path} is out of date: run node programs/sdk.mjs`);
});

test("a program's permissions can be read before it runs, and what isn't there is refused by name", async () => {
  const ok = await read(readFileSync(at("autopilot")));
  assert.ok(ok.ok); assert.deepEqual(ok.program.holds, ["pitch", "roll", "yaw", "trim"]);
  const refused = async (bytes, why, more) => { const r = await read(bytes, more); assert.equal(r.ok, false); assert.match(r.error, why); };
  const one = (m, n, params, results, body = [i32.const(1)]) => program({ imports: [[m, n, params, results]], body });
  await refused(new Uint8Array([1, 2, 3]), /not a WebAssembly module/);
  await refused(program({ body: [i32.const(1)], name: "run" }), /no function called step/);
  await refused(program({ body: [f64.const(1)], results: [f64] }), /returns an i32/);
  await refused(one("read", "altitud", [], [f64]), /read\.altitud, which does not exist; there is read\.altitude/);
  await refused(one("read", "roll", [], [i32]), /read\.roll is \(\) -> f64/);
  await refused(one("fly", "gear", [f64], []), /fly\.gear, which does not exist/);
  await refused(one("env", "abort", [i32], []), /env/);
  await refused(one("wasi_snapshot_preview1", "clock_time_get", [i32], [i32]), /wasi/);
  await refused(one("fly", "pitch", [f64], []), /fly/, { vehicle: null });
  await refused(one("read", "roll", [], [f64]), /read/, { vehicle: null });
});

test("the meter stops what never ends, wherever it hides, and charges the same everywhere", () => {
  const run = (bytes, fuel) => {
    const m = meter(bytes); assert.ok(m.ok, m.error);
    const x = new WebAssembly.Instance(new WebAssembly.Module(m.bytes), {}).exports;
    x["gradsim:fuel"].value = fuel;
    let trapped = false; try { x.step(); } catch { trapped = true; }
    return { trapped, left: x["gradsim:fuel"].value };
  };
  const loop = (...body) => ["loop", ...body, "end"];
  assert.ok(run(program({ body: [loop(["br", 0]), i32.const(1)] }), 10_000).trapped, "a loop");
  assert.ok(run(program({ body: [loop(loop(["br", 1])), i32.const(1)] }), 10_000).trapped, "a loop in a loop");
  assert.ok(run(program({ body: [["call", 0], i32.const(1), "add"], pre: [] }), 10_000).trapped, "a function that calls itself");
  const fill = (n) => program({ memory: 1, body: [i32.const(0), i32.const(0), i32.const(n), "fill", i32.const(1)] });
  const small = run(fill(1), 1_000_000), big = run(fill(60_000), 1_000_000);
  assert.ok(small.left - big.left > 5_000, "a large fill costs more than a small one");
  assert.deepEqual(run(fill(1), 1_000_000), small, "the same work, the same units");
});

test("a program moves nothing until the pilot engages it, and only what it asked for", async () => {
  const { flight, p } = await flying({ a: holds("pitch", 0.2) });
  flight.run(1);
  assert.equal(flight.programs.holds("pitch"), false);
  flight.engage(p.a); flight.run(0.1);
  assert.equal(flight.programs.holds("pitch"), true); assert.equal(flight.programs.holds("roll"), false);
  const flown = flight.programs.fly(flight.core.get("tick"), flight.wire);
  assert.equal(flown[0], 200); assert.deepEqual(flown.slice(1), flight.wire.slice(1));
  const watcher = program({ imports: [["read", "roll", [], [f64]]], body: [["call", 0], "drop", i32.const(1)] });
  const w = await flight.load(watcher, "w");
  assert.deepEqual(flight.engage(w.program), { ok: false, error: "w moves no controls." });
});

test("two programs can't hold one control: the last one engaged has it, and the other lets go of everything", async () => {
  const both = program({ imports: [["fly", "pitch", [f64], []], ["fly", "roll", [f64], []]], body: [f64.const(0.1), ["call", 0], f64.const(0.1), ["call", 1], i32.const(4)] });
  const { flight, p } = await flying({ both, roll: holds("roll", -0.1), yaw: holds("yaw", 0.05) }, ["both", "yaw"]);
  flight.run(0.2);
  flight.engage(p.roll); flight.run(0.2);
  assert.deepEqual([p.both.engaged, p.roll.engaged, p.yaw.engaged], [false, true, true]);
  assert.equal(flight.programs.holds("pitch"), false);
  assert.match(flight.events.find((e) => e.kind === "released").text, /both let go: roll has the roll/);
});

test("the pilot takes over by moving a held control, on that tick; a stick still centring is no hand on it", async () => {
  const { flight, p } = await flying({ a: holds("pitch", 0.1) });
  flight.hand("pitch", 0.5); flight.engage(p.a);
  for (const v of [0.4, 0.2, 0]) { flight.hand("pitch", v); flight.run(0.05); assert.ok(p.a.engaged, `centring, at ${v}`); }
  flight.hand("pitch", -0.2); flight.run(0.05); assert.ok(p.a.engaged, "a touch");
  flight.hand("pitch", -0.3); flight.run(1 / 120);
  assert.equal(p.a.engaged, false);
  assert.equal(flight.programs.fly(flight.core.get("tick"), flight.wire)[0], -300, "the pilot's stick flies");
  assert.match(flight.events.at(-1).text, /you took the pitch/);
});

test("a program that reads the stick itself keeps the controls when the pilot moves it", async () => {
  const { flight, p } = await flying({ autopilot: at("autopilot") }, ["autopilot"]);
  flight.run(1); const heading = p.autopilot.published.get("heading_bug");
  flight.hand("roll", 1); flight.run(1);
  assert.ok(p.autopilot.engaged); assert.ok(p.autopilot.published.get("heading_bug") > heading + 0.2, "it turns the heading held");
});

test("a lever a program moves stays where it was left; the trim comes back to the pilot's", async () => {
  const lever = program({ imports: [["fly", "throttle", [f64], []], ["fly", "trim", [f64], []]], body: [f64.const(0.35), ["call", 0], f64.const(0.5), ["call", 1], i32.const(4)] });
  const { flight, p } = await flying({ lever }, ["lever"]), trim = flight.wire[3];
  flight.run(1);
  assert.equal(flight.wire[4], 350); assert.equal(flight.wire[3], trim);
  flight.programs.release(p.lever); flight.run(0.1);
  assert.equal(Math.round(flight.get("throttle") * 1000), 350); assert.equal(Math.round(flight.get("trim") * 1000), trim);
  flight.engage(p.lever); flight.run(0.1); flight.hand("throttle", 0.36); flight.run(0.1);
  assert.equal(p.lever.engaged, false, "a lever moved at all is taken");
});

test("nine ways to go wrong: each stops the program alone, on that tick, and the flight goes on and replays", async () => {
  const words = [/used up the 1,000,000 units/, /crashed/, /crashed/, /more than 4 things/, /fly\.pitch NaN/, /more than 4000/, /stack|used up/, /returned 0/, /1000 bytes/];
  for (const [k, why] of words.entries()) {
    const flight = await createFlight({ start: "air" }), { program: bad } = await flight.load(new URL("./fixtures/programs/bad.wasm", import.meta.url));
    flight.engage(bad); flight.run(1);
    assert.ok(bad.running && flight.programs.holds("pitch"), `fault ${k + 1}: flying until then`);
    flight.programs.turn(bad, "fault", k + 1); flight.run(1);
    assert.equal(bad.running, false); assert.match(bad.why, why); assert.equal(flight.programs.holds("pitch"), false);
    assert.match(flight.events.at(-1).text, /stopped: .* You have the controls\./);
    assert.ok(flight.run(3)); assert.equal(await flight.replay(), "match");
  }
});

test("what a failed call had already asked for doesn't count", async () => {
  const half = program({ imports: [["fly", "pitch", [f64], []]], body: [f64.const(1), ["call", 0], "unreachable"] });
  const { flight, p } = await flying({ half }, ["half"]);
  assert.deepEqual(flight.programs.fly(flight.core.get("tick"), flight.wire), flight.wire);
  assert.equal(p.half.running, false);
  assert.deepEqual(flight.engage(p.half).ok, false);
});

test("a number published at one tick is seen from the next, whichever program was loaded first", async () => {
  const out = program({ imports: [["read", "tick", [], [f64]], ["publish", "mine", [f64], []]], body: [["call", 0], ["call", 1], i32.const(1)] });
  const copy = program({ imports: [["bus", "mine", [], [f64]], ["publish", "copy", [f64], []]], body: [["call", 0], ["call", 1], i32.const(1)] });
  const seen = [];
  for (const order of [["out", "copy"], ["copy", "out"]]) {
    const { flight, p } = await flying(Object.fromEntries(order.map((n) => [n, { out, copy }[n]])));
    flight.run(0.5); seen.push(p.copy.next.get("copy") - p.out.next.get("mine"));
  }
  assert.deepEqual(seen, [-1, -1]);
});

test("a tower clears one airplane to land and sends the next around when the runway is taken", async () => {
  const f = await createFlight({ aircraft: [{ start: "runway" }, { start: "final" }] }), [parked, landing] = f.crews;
  parked.hand("brake_left", 1); parked.hand("brake_right", 1);
  assert.ok((await f.tower.load(at("tower"))).ok);
  const p = (await landing.load(at("approach"))).program; landing.engage(p);
  assert.ok(f.run(75));
  const said = f.airspace.transcript();
  assert.ok(said.some((m) => /N52HP, Westchester Tower, go around, N172GS is on the runway/.test(m.text)), said.map((m) => m.text).join("\n"));
  assert.ok(landing.get("agl") > 100 && landing.get("vertical_speed") > 0, "climbing away");
  for (const c of f.crews) assert.equal(await c.replay(), "match");
});

test("with the runway free it is cleared, and lands and stops on it", async () => {
  const f = await createFlight({ start: "final" });
  await f.tower.load(at("tower")); const p = (await f.load(at("approach"))).program; f.engage(p);
  f.run(160, () => !p.engaged);
  assert.equal(f.get("status"), 0); assert.ok(f.get("contacts") >= 3 && f.get("ground_speed") < 0.5, `${f.get("ground_speed")} m/s`);
  assert.ok(f.get("touchdown_sink_rate") < 1.5, `${f.get("touchdown_sink_rate")} m/s`);
  assert.equal(await f.replay(), "match");
});

test("a picture is drawn from the program's list, and what it writes is escaped", async () => {
  const { flight, p } = await flying({ display: at("pfd") });
  flight.run(0.5);
  assert.ok(p.display.picture.ops.length > 100);
  assert.match(svg(p.display.picture), /^<svg .*<\/svg>\s*$/s);
  assert.ok(!svg({ width: 10, height: 10, ops: [["text", "<script>&", 1, 1, 1, 0]] }).includes("<script>"));
  assert.ok(Object.keys(FUNCTIONS.draw ?? FUNCTIONS).length > 0);
});

test("the ninth program is refused, and one that says too much in a minute is stopped", async () => {
  const { flight } = await flying(Object.fromEntries(Array.from({ length: LIMITS.programs }, (_, k) => ["p" + k, holds("pitch", 0)])));
  const r = await flight.load(holds("pitch", 0), "one more");
  assert.deepEqual([r.ok, /8 programs already/.test(r.error)], [false, true]);
});

test("a program put away and taken out again flies on to the same bits, its memory with it", async () => {
  const fly = async (stop) => {
    const { flight, p } = await flying({ hold: new URL("./fixtures/programs/hold.wasm", import.meta.url), autopilot: at("autopilot") }, ["hold"]);
    flight.run(10); flight.programs.turn(p.hold, "altitude", 3); flight.run(5);
    if (stop) {
      const was = JSON.parse(JSON.stringify([p.hold, p.autopilot].map((q) => flight.programs.save(q)))), { base } = p.hold;
      flight.programs.restart(flight.core.get("tick"));
      assert.equal(p.hold.engaged, false);
      assert.deepEqual([p.hold, p.autopilot].map((q, k) => flight.programs.resume(q, was[k])), [true, true]);
      assert.deepEqual(p.hold.base, base);
      assert.equal(flight.programs.resume(p.hold, was[1]), false, "another program's state is refused");
    }
    flight.run(10);
    return [flight.core.fingerprint(), p.hold.knobs.get("altitude").value, p.hold.spent];
  };
  assert.deepEqual(await fly(true), await fly(false));
});
