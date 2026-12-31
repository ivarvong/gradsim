#!/usr/bin/env node
// Fly programs from the command line, with the real simulator and the real ground around Westchester. No browser.
//
//   node programs/run.mjs my_program.wasm                     90 s from the runway, throttle at idle
//   node programs/run.mjs autopilot.wasm --start air --engage --knob autopilot.heading=20
//   node programs/run.mjs approach.wasm --start final --engage --tower programs/out/tower.wasm --seconds 180
//   node programs/run.mjs --names                             every name a program can use
//
// Prints what the flight did, what the programs said and what they cost, then flies the recording again without the
// programs to check that it is the same flight. The exit code is 1 when a program was refused or stopped, or that differs.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { createFlight } from "./flight.mjs";
import { LIMITS } from "../web/programs/host.js";
import { svg } from "../web/programs/paint.js";

const HELP = `node programs/run.mjs <program.wasm> … [options]
  --start runway|final|air   where the flight begins (runway)
  --vehicle c172|sr71        the aircraft (c172)
  --seconds 90               how long to fly
  --engage                   hand the controls to every program that moves some
  --set throttle=1           put a control of the pilot's somewhere; repeat for more
  --knob name.knob=3         turn a program's knob by 3 clicks; repeat for more
  --tower tower.wasm         a program on the ground, on the same frequency
  --say "N172GS, hello"      say something on the frequency at the start
  --wind "180 8"             wind at the surface, true degrees and knots
  --show agl,heading         fields to print, by their names in read.*
  --picture out.svg          the last picture a program drew
  --log out.simlog           the flight, as a file that replays
  --json                     everything as JSON instead of text
  --names                    every name a program can use`;

const fail = (text) => { console.error(text); process.exit(1); };
const { values: o, positionals: files } = (() => {
  const text = { type: "string" }, many = { type: "string", multiple: true, default: [] }, flag = { type: "boolean", default: false };
  try { return parseArgs({ allowPositionals: true, options: { start: text, vehicle: text, seconds: text, engage: flag, set: many, knob: many, tower: text, say: many, wind: text, show: text, picture: text, log: text, json: flag, names: flag, help: flag } }); }
  catch (err) { return fail(`${err.message}\n${HELP}`); }
})();
if (o.names) { process.stdout.write(readFileSync(new URL("../docs/programs-names.md", import.meta.url), "utf8")); process.exit(0); }
if (o.help || (!files.length && !o.tower)) { console.log(HELP); process.exit(o.help ? 0 : 1); }
const pair = (text) => { const k = text.indexOf("="); return k > 0 && text.slice(k + 1).trim() !== "" && Number.isFinite(Number(text.slice(k + 1))) ? [text.slice(0, k), Number(text.slice(k + 1))] : fail(`"${text}" is not name=number`); };
const seconds = Number(o.seconds ?? 90);
if (!(seconds > 0 && seconds <= 3600)) fail("--seconds is a number up to 3600");
const vehicle = o.vehicle ?? "c172", start = o.start ?? "runway";

const flight = await createFlight({ start, vehicle, scenario: o.wind ? `wind surface ${o.wind}` : undefined }).catch((err) => fail(err.message));
const load = async (host, path) => { if (!existsSync(path)) fail(`there is no file ${path}`); const r = await host.load(path); if (!r.ok) fail(r.error); return r.program; };
const tower = o.tower ? await load(flight.tower, o.tower) : null;
const programs = [];
for (const file of files) programs.push(await load(flight, file));
for (const [name, value] of o.set.map(pair)) { try { flight.hand(name, value); } catch (err) { fail(err.message); } }
if (o.engage) for (const p of programs) if (p.program.holds.length || p.program.sets.length) flight.engage(p);
for (const line of o.say) flight.say(line);
const names = o.show ? o.show.split(",") : vehicle === "sr71" ? ["altitude_msl", "indicated_airspeed", "heading", "pitch", "roll"] : ["agl", "indicated_airspeed", "vertical_speed", "heading", "pitch", "roll", "throttle"];
for (const n of names) if (!flight.core.schema.fields.includes(n)) fail(`there is no field "${n}"; see --names`);
const rows = [], look = () => rows.push([flight.seconds(), ...names.map((n) => flight.get(n))]);
look();
// Knobs exist once a program has offered them: turn them after its first call.
let flown = flight.run(0.5);
for (const [name, clicks] of o.knob.map(pair)) {
  const [who, knob] = name.split("."), p = programs.find((q) => q.name === who);
  if (!p?.knobs.has(knob)) fail(`there is no knob ${name}${p ? `; ${who} has ${[...p.knobs.keys()].join(", ") || "none"}` : ""}`);
  flight.programs.turn(p, knob, clicks);
}
for (let t = 0.5; flown && t < seconds; t += seconds / 10) { flown = flight.run(Math.min(seconds / 10, seconds - t)); look(); }

const all = [...programs, ...(tower ? [tower] : [])], ticks = flight.core.get("tick") - (rows[0][0] * 120);
const replay = await flight.replay(), drawn = programs.findLast((p) => p.picture);
const result = {
  seconds: flight.seconds(), crashed: flight.get("status") !== 0, replay, fields: names, rows,
  programs: all.map((p) => ({ name: p.name, running: p.running, engaged: p.engaged, why: p.why, calls: p.calls, workPerTick: Math.round(p.spent / Math.max(1, ticks)), mostInOneCall: p.peak, knobs: Object.fromEntries([...p.knobs].map(([n, k]) => [n, k.value])), draws: p.picture?.ops?.length ?? 0 })),
  radio: flight.airspace.transcript().map((m) => ({ seconds: m.tick / 120, from: m.name, text: m.text })), notes: flight.events.filter((e) => e.text).map(({ seconds, who, text }) => ({ seconds, who, text })),
};
if (o.log) writeFileSync(o.log, flight.log());
if (o.picture) { if (drawn) writeFileSync(o.picture, svg(drawn.picture, "#101418")); else console.error("no program drew a picture"); }
if (o.json) console.log(JSON.stringify(result, null, 1));
else {
  const width = names.map((n) => Math.max(9, n.length));
  console.log(["seconds", ...names.map((n, k) => n.padStart(width[k]))].join("  "));
  for (const [t, ...v] of rows) console.log([t.toFixed(1).padStart(7), ...v.map((x, k) => x.toFixed(3).padStart(width[k]))].join("  "));
  if (result.radio.length) console.log("\nradio"); for (const m of result.radio) console.log(`${m.seconds.toFixed(1).padStart(7)}  ${m.from}: ${m.text}`);
  if (result.notes.length) console.log("\nnotes"); for (const m of result.notes) console.log(`${m.seconds.toFixed(1).padStart(7)}  ${m.who}: ${m.text}`);
  console.log("");
  for (const p of result.programs) console.log(`${p.name}: ${p.running ? p.engaged ? "running, engaged" : "running" : "stopped, " + p.why}. ${p.calls} calls, ${p.workPerTick.toLocaleString("en-US")} units of work a tick of the ${LIMITS.perTick.toLocaleString("en-US")} it may use${p.draws ? `, ${p.draws} shapes in its picture` : ""}${Object.keys(p.knobs).length ? `, knobs ${Object.entries(p.knobs).map(([n, v]) => `${n} ${+v.toFixed(3)}`).join(", ")}` : ""}`);
  console.log(`${result.crashed ? "the flight ended in a crash" : "flying"} at ${result.seconds.toFixed(1)} s; flown again from its recording without the programs: ${replay === "match" ? "the same flight" : replay}`);
}
process.exit(replay === "match" && all.every((p) => p.running) ? 0 : 1);
