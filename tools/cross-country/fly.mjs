// Fly legs of the crossing in the WebAssembly core with no picture, record each as a flight log, and write what happened.
// Usage: node tools/cross-country/fly.mjs <directory of tiles, bake/country.py> <out directory> [leg number ...]
//   --scenario "<line>;<line>"   weather and loading (default: standard day, calm, 170 lb pilot, full fuel)
//   --limit <seconds>            stop early
//   --route <file>, --index <file>  another route than route.json, another index than the page's
// Each leg starts parked at the runway's end with the engine warm and the tanks full: taxi, fuelling and the walk round
// are not flown. The log replays natively: core/target/release/replay <log> --country web/world/country/country.simland <tiles>
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { loadCore, GroundWanted, Recorder } from "../../web/sim-host.js";
import { createPilot } from "./pilot.mjs";

const here = import.meta.dirname, args = process.argv.slice(2), option = (name, otherwise) => { const i = args.indexOf(name); return i < 0 ? otherwise : args.splice(i, 2)[1]; };
const scenario = option("--scenario", "load 170 0 0 0;fuel 21.5 21.5").split(";").join("\n"), limit = Number(option("--limit", 6 * 3600)), tag = option("--tag", ""), indexFile = option("--index", here + "/../../web/world/country/country.simland");
const web = here + "/../../web/";
const route = JSON.parse(readFileSync(option("--route", here + "/route.json"), "utf8")), D = Math.PI / 180, FT = 0.3048, KT = 0.514444, GAL = 2.72155;
const [tiles, out, ...which] = args;
const signed = (v, n) => (v < 0 ? "-" : "+") + String(Math.abs(v)).padStart(n, "0"), file = ([r, c]) => `${tiles}/n${signed(r, 3)}e${signed(c, 4)}.simtile`;
mkdirSync(out, { recursive: true });

for (const number of which.length ? which.map(Number) : route.map((_, i) => i + 1)) {
  const leg = route[number - 1], started = performance.now();
  const core = await loadCore(readFileSync(web + "sim.wasm"));
  const index = readFileSync(indexFile);
  core.setCountry(index); core.setScenario(scenario);
  let read = 0, refused = 0, held = new Set(), most = 0;
  /** Do `what`; where it lacks ground, read the ground it asks for and do the rest: `what` is told where it stands. */
  const over = (what) => { for (;;) { try { return what(); } catch (e) {
    if (!(e instanceof GroundWanted)) throw e;
    refused++;
    for (const c of core.wantedGround()) { if (!existsSync(file(c))) throw new Error("no ground made at " + c); core.countryTile(readFileSync(file(c))); read++; held.add(c.join()); }
    most = Math.max(most, held.size);
  } } };
  // Thirty metres in from the end, on the centreline.
  const h = leg.departure.heading * D, place = { lat: leg.departure.lat + 30 * Math.cos(h) / 111132, lon: leg.departure.lon + 30 * Math.sin(h) / (111320 * Math.cos(leg.departure.lat * D)), heading: leg.departure.heading };
  over(() => core.init(place));
  const rec = new Recorder(core, place), every = 12, pilot = createPilot(core, leg, { every }), trace = [], hz = core.schema.tick_hz;
  let x = core.snapshot(), low = { agl: Infinity }, cell = "", why = null; const fuel0 = x.fuel_total, start = x.altitude_msl;
  let peak = 0, worst = 0, strikes = 0;
  while (!pilot.done) {
    const wire = pilot.fly(x); rec.note(x.tick, wire);
    const until = x.tick + every;
    over(() => core.step(until - core.get("tick"), wire));
    x = core.snapshot();
    const lat = x.lat / D, lon = x.lon / D, t = x.tick / hz, now = Math.floor(lat * 4) + "," + Math.floor(lon * 4);
    if (now !== cell) { cell = now; core.keepGround(lat, lon, 1); const [r, c] = now.split(",").map(Number); held = new Set([...held].filter((k) => { const [i, j] = k.split(",").map(Number); return Math.abs(i - r) <= 1 && Math.abs(j - c) <= 1; })); }
    peak = Math.max(peak, x.altitude_msl); worst = Math.max(worst, Math.abs(x.roll));
    if (pilot.phase === "cruise" && x.agl < low.agl) low = { agl: x.agl, lat, lon };
    if (x.tick % 1200 === 0) trace.push([t, lat.toFixed(5), lon.toFixed(5), (x.altitude_msl / FT).toFixed(0), (x.agl / FT).toFixed(0), (x.indicated_airspeed / KT).toFixed(1), (x.true_airspeed / KT).toFixed(1), (x.vertical_speed / FT * 60).toFixed(0), (x.fuel_total / GAL).toFixed(2), x.engine_rpm.toFixed(0), x.charge_phi.toFixed(3), (x.pitch / D).toFixed(1), (x.roll / D).toFixed(1), pilot.phase].join());
    if (core.statusLabel(x.status) === "crashed" || x.strikes) { why = core.statusLabel(x.status) + (x.strikes ? " strike " + x.strikes : ""); break; }
    if (!x.engine_running && pilot.phase !== "stopped") { why = "engine stopped"; break; }
    if (t > limit) { why = "time limit"; break; }
  }
  rec.seal(x.tick, core.fingerprint());
  const name = `${out}/leg-${number}-${leg.from}-${leg.to}${tag}`, log = rec.text(), seconds = (performance.now() - started) / 1000;
  writeFileSync(name + ".simlog", log);
  writeFileSync(name + ".csv", "s,lat,lon,msl_ft,agl_ft,kias,ktas,fpm,fuel_gal,rpm,phi,pitch,roll,phase\n" + trace.join("\n") + "\n");
  const result = { leg: number, from: leg.from, to: leg.to, planned_nm: leg.distance_nm, ended: why ?? "stopped on the runway", hours: +(x.tick / hz / 3600).toFixed(3), ticks: x.tick,
    fuel_used_gal: +((fuel0 - x.fuel_total) / GAL).toFixed(2), fuel_left_usable_gal: +(x.fuel_total / GAL - 3).toFixed(2), highest_ft: Math.round(peak / FT), lowest_in_cruise_ft: Math.round(low.agl / FT), lowest_at: [low.lat, low.lon].map((v) => +(v ?? 0).toFixed(3)),
    steepest_bank_deg: +(worst / D).toFixed(1), touchdown: pilot.touch && Object.fromEntries(Object.entries(pilot.touch).map(([k, v]) => [k, +v.toFixed(2)])), stopped_m_past_end: pilot.stopped && +pilot.stopped.along.toFixed(0), stopped_right_m: pilot.stopped && +pilot.stopped.right.toFixed(1),
    runway_m: +(leg.arrival.length_ft * FT).toFixed(0), tiles_read: read, steps_refused_for_ground: refused, most_tiles_held: most, log_bytes: log.length, log_rows: rec.rows.length, state_bytes: core.saveState().length, wall_seconds: +seconds.toFixed(1), times_real: +(x.tick / hz / seconds).toFixed(1), end: core.fingerprint(), events: pilot.events };
  writeFileSync(name + ".json", JSON.stringify(result, null, 1));
  const { events, ...brief } = result; console.log(JSON.stringify(brief));
}
