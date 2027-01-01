// Every airport of the route chosen with a finger at a phone's size, from the page's plain address: Flight, Start, "Another airport…", its
// identifier typed, the first line tapped; then the page that opens, and Fly. Nothing is drawn. It needs the ground under them, which the
// repository has about Westchester alone (bake/country*.py makes the rest).
//   node tools/cross-country/fields.mjs            all of them, each in a process of its own
//   node tools/cross-country/fields.mjs KBKL       one
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const D = Math.PI / 180, FIELDS = ["KHPN", "KDXR", ...["UNV", "BKL", "DVN", "LNK", "LBF", "RWL", "OGD", "EKO", "RNO", "HAF", "SQI", "CBF", "SNY", "RKS", "ENV"].map((f) => "K" + f)];
const [id, address] = process.argv.slice(2), self = fileURLToPath(import.meta.url), run = (...a) => spawnSync(process.execPath, [...process.execArgv, self, ...a], { encoding: "utf8" });
if (!id) {
  let missed = 0;
  for (const f of FIELDS) { const r = run(f), line = r.stdout.trim().split("\n").at(-1); if (r.status) missed++; console.log(line || f + ": " + r.stderr.trim().split("\n").at(-1)); }
  console.log(`${FIELDS.length - missed} of ${FIELDS.length}`); process.exit(missed ? 1 : 0);
}
const page = await import("../../test/support/page.mjs"), { COUNTRY } = await import("../../web/files.js"), { $ } = page;
const sim = await page.boot(address ?? "", { width: 400, height: 800, coarse: true });
if (!address) {
  const went = []; location.assign = (a) => went.push(a);
  $("start").value = "other"; $("start").fire("change"); await page.idle(100);
  $("airportSearch").value = id; $("airportSearch").fire("input"); await page.idle(50);
  const first = $("airportList").children[0], says = first?.textContent || "nothing in the list";
  if (!/^K?\w+ {2}/.test(first?.text ?? "")) { process.stdout.write(`${id}: ${says}\n`); process.exit(1); }
  first.fire("click"); await page.idle(50);
  if (id === "KHPN" && !went.length) went.push("?mode=flight");      // where it stands already
  if (!went.length) { process.stdout.write(`${id}: the tap led nowhere\n`); process.exit(1); }
  const r = run(id, new URL(went[0], "http://localhost/").search); process.stdout.write(r.stdout || r.stderr); process.exit(r.status);
}
const read = (f) => JSON.parse(readFileSync(new URL("../../web/world/" + f, import.meta.url), "utf8"));
const a = read("country/" + COUNTRY.airports).find((f) => "K" + f.id === id || f.id === id) ?? read("regions.json").regions.find((r) => "K" + r.start?.airport === id)?.focus;      // Burke has a region of its own
$("fly").fire("click"); page.fly(2);
const c = sim.core, nm = Math.hypot(a.lat - c.get("lat") / D, (a.lon - c.get("lon") / D) * Math.cos(a.lat * D)) * 60, ok = nm < 2 && c.get("contacts") > 0 && c.get("status") === 0 && !sim.paused();
console.log(`${id}: ${ok ? "chosen by touch, and standing on its runway" : "NOT THERE"}, ${nm.toFixed(1)} NM from its middle, ${Math.round(c.get("altitude_msl") / 0.3048)} ft`); process.exit(ok ? 0 : 1);
