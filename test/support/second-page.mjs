// Another page load, in a process of its own (a page keeps its flight in module state): what a person finds who comes back.
//   node test/support/second-page.mjs < { address, stored, press: ["goOn"], until }      prints one line of JSON
import { readFileSync } from "node:fs";
import * as page from "./page.mjs";
const { address, stored, press = [], until = 0 } = JSON.parse(readFileSync(0, "utf8")), alive = setInterval(() => {}, 1000), { $ } = page;
for (const [k, v] of stored) page.stored.set(k, v);
const sim = await page.boot(address, { width: 400, height: 800, coarse: true });
let reloads = 0; location.reload = () => { reloads++; };
await page.idle(50);
const at = () => ({ tick: sim.core.get("tick"), fingerprint: sim.core.fingerprint(), paused: sim.paused(), forked: sim.state().forked, going: $("goingTop").textContent, steers: $("sSteer").querySelectorAll("button").find((b) => b.classList.contains("on"))?.dataset.v ?? null, rate: sim.rate(), ap: sim.ap().on });
const out = { offer: $("goOn").hidden ? null : $("goOnWords").textContent, sheet: $("menu").classList.contains("open") };
$("sysBtn").fire("pointerdown"); out.opened = at(); $("sysBtn").fire("pointerdown");
for (const id of press) $(id).fire("click");
Object.assign(out, { reloads, href: location.search + location.hash });
if (until) { sim.pause(false); for (let i = 0; sim.core.get("tick") < until; i++) { page.frames(1); if (i % 60 === 0) await new Promise((ok) => setTimeout(ok, 0)); } out.later = at(); out.log = sim.log(); }
console.log(JSON.stringify(out)); clearInterval(alive); process.exit(0);
