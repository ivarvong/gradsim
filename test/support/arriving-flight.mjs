// One scripted flight on the page, its scenery all in from the start or arriving until frame `n` of it, printed as the core's
// whole state after every frame, its log and what a replay of it came to (test/flight-page-arriving.test.mjs runs it once for each: a process has one page).
//   node test/support/arriving-flight.mjs <address> <n>
import { createHash } from "node:crypto";
import * as page from "./page.mjs";
import { seen } from "./render-stub.mjs";

const [address, n] = [process.argv[2], Number(process.argv[3])], turn = (ms = 5) => new Promise((r) => setTimeout(r, ms));
const alive = setInterval(() => {}, 50); let arrive = null, booted = false;
{ const world = n > 0 ? new Promise((r) => { arrive = r; }) : Promise.resolve(); seen.finish = () => world; }
const boot = page.boot(address).then(() => { booted = true; });
if (n > 0) for (let k = 0; k < 4000 && seen.draws < 2; k++) { page.frames(1); await turn(); } else { while (!booted) { await turn(); if (seen.draws < 1) page.frames(1); } }
if (n > 0 && booted) throw new Error("the page did not go on while its world arrived");
page.press("Enter");   // Fly, on the briefing
page.frames(1);
const states = [], hash = () => { const s = seen.vehicle.snapshot; states.push(s.tick + ":" + createHash("sha256").update(JSON.stringify(s, (k, v) => (typeof v === "bigint" ? String(v) : v))).digest("hex").slice(0, 16)); };
const HANDS = { 20: ["keyDown", "KeyW"], 110: ["keyUp", "KeyW"], 140: ["keyDown", "ArrowLeft"], 171: ["keyUp", "ArrowLeft"], 420: ["keyDown", "ArrowDown"], 480: ["keyUp", "ArrowDown"], 600: ["keyDown", "ArrowRight"], 655: ["keyUp", "ArrowRight"] };
for (let k = 0; k < 900; k++) {
  if (k === n) { arrive?.(); await boot; }
  const h = HANDS[k]; if (h) page[h[0]](h[1]);
  page.frames(1); await turn(0); hash();
}
// All of the log but the hour it was flown at. Its own check: flown again from its inputs it ends on the state it was sealed with, or the page says that it does not.
const { sim } = globalThis, log = sim.log(), rows = log.split("\n").filter((l) => !l.startsWith("epoch ")).join("\n"); sim.replay();
for (let k = 0; k < 4000 && sim.mode() === "replay"; k++) { page.frames(1); if (k % 50 === 0) await turn(0); }
console.log(JSON.stringify({ states, log: createHash("sha256").update(rows).digest("hex"), replayed: sim.message(), mode: sim.mode() }));
clearInterval(alive); process.exit(0);
