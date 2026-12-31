// A flight without a page: the real core over the real ground, with programs aboard, in Node. The runner
// (programs/run.mjs), the tests and anybody's own script fly with it. Nothing in it is random or timed by a clock.
//
//   const flight = await createFlight({ start: "final" });
//   const { ok, error, program } = await flight.load("my_program.wasm");
//   flight.engage(program);
//   flight.run(60);                                   // seconds
//   flight.get("altitude_msl"), flight.log()          // the state now, and the flight as text that replays exactly
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { loadCore, Recorder, Replay, parseLog } from "../web/sim-host.js";
import { CONTROLS } from "../web/programs/names.js";
import { loadWorld, runwayEnd, bearingAndDistance, approachPlacement } from "../web/world.js";
import { establishFinal, flySettle, trimCruise, handsOff, APPROACH } from "../web/spawn-trim.js";
import { sceneryWind } from "../web/gfx/flight-renderer.js";
import { createAirspace, createPrograms, runwayRows } from "../web/programs/host.js";

const at = (p) => new URL("../" + p, import.meta.url), FT = 0.3048, KT = 0.514444, DEG = Math.PI / 180;
const file = async (p) => { const b = readFileSync(p); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); };
let shared = null;
/** The core's bytes and the world at Westchester, read once. */
/** `load` of a file or of bytes. */
const fromFile = ({ load }) => (path, name = basename(String(path), ".wasm")) => load(typeof path === "string" || path instanceof URL ? new Uint8Array(readFileSync(path)) : path, name);
const ground = () => (shared ??= loadWorld(at("web/world/").pathname, file, async (p) => JSON.parse(readFileSync(p, "utf8"))).then((world) => ({ world, wasm: readFileSync(at("web/sim.wasm")) })));

/** The callsigns given out, first aircraft first. */
export const CALLSIGNS = ["N172GS", "N52HP", "N734FG", "N9031L"];

/**
 * One airspace over Westchester with one aircraft or several. `aircraft`: a list of { start, runway, distance, callsign, vehicle };
 * `start`: "runway" (parked on it), "final" (established on the glide path `distance` metres out, 1852 unless given) or "air" (trimmed,
 * level, 100 kt, 1,000 m up, on the runway's heading). `scenario`: the Cessna's weather, as docs/deeplinks.md has it.
 * With one aircraft its functions are the flight's own.
 */
export async function createFlight({ aircraft = null, scenario = "", date = "2026-06-01T16:00:00Z", ...one } = {}) {
  const { world, wasm } = await ground(), epoch = new Date(date), wind = sceneryWind(scenario).surface;
  const airspace = createAirspace({ runways: runwayRows(world.manifest, bearingAndDistance), wind: () => ({ from: wind.dir * DEG, speed: wind.speed }), utc: (tick) => epoch.getTime() / 1000 + tick / 120 });
  const events = [], heard = (who) => (e) => events.push({ tick: airspace.tick, seconds: airspace.tick / 120, who, kind: e.kind, program: e.program.name, text: e.text });
  const crews = [];
  for (const [k, want] of (aircraft ?? [one]).entries()) crews.push(await crew(want, k));
  // Everybody begins at the same tick: a start on final has flown its first seconds, so the others wait them out where they are.
  const begin = Math.max(...crews.map((c) => c.core.get("tick")));
  for (const c of crews) { while (c.core.get("tick") < begin) c.idle(); c.programs.restart(begin); }

  async function crew({ start = "runway", runway = "16", distance = 1852, callsign = null, vehicle = "c172" }, k) {
    callsign ??= CALLSIGNS[Math.min(k, CALLSIGNS.length - 1)];
    const core = await loadCore(wasm), { end, other } = runwayEnd(world.manifest, "HPN", runway), height = (lat, lon) => world.tile.ground(lat, lon).height;
    core.setTerrainTile(world.tileBytes);
    core.setVehicle(vehicle);
    let place = { lat: end.lat, lon: end.lon, heading: end.true_heading }, recorder, wire;
    if (vehicle === "sr71") {
      core.setTerrainOutside(height(end.lat, end.lon));
      const caps = core.schema.sr71_tank_capacity_kg, all = caps.reduce((a, b) => a + b, 0), high = start !== "runway";
      core.setSr71Start({ fuel: caps.map((c) => c * (high ? 40000 : 45000) * 0.45359237 / all), power: high ? 0.71 : 0 });
      if (high) place.spawn = { kind: "airborne", height: 75000 * FT - height(end.lat, end.lon), speed: 3 * 296.9 };
      core.init(place); recorder = new Recorder(core, place, epoch);
      wire = [0, 0, 0, high ? Math.round(core.get("trim") * 1000) : 0, high ? 710 : 0, high ? 710 : 0, 0, high ? 0 : 1, 0, 0, 0, 1];
    } else {
      core.setScenario(scenario);
      if (start === "final") {
        const tch = (end.threshold_crossing_height_ft ?? 50) * FT, angle = end.glide_path_angle?.degrees ?? 3;
        const settled = establishFinal(core, approachPlacement({ end, other, metres: distance, tch, angle }, height), angle);
        place = settled.place; core.init(place); recorder = new Recorder(core, place, epoch);
        flySettle(core, place, settled.hold, APPROACH, (tick, w) => recorder.note(tick, w));
        wire = handsOff(core, settled.trim, settled.throttle); wire[7] = settled.flaps;
      } else if (start === "air") {
        const line = bearingAndDistance(end.lat, end.lon, other.lat, other.lon).bearing;
        place = { ...place, heading: line, spawn: { kind: "airborne", height: 1000 - height(end.lat, end.lon), speed: 100 * KT } };
        const trimmed = trimCruise(core, place, 0.7);
        place = { ...place, spawn: { ...place.spawn, speed: trimmed.speed } };
        core.init(place); recorder = new Recorder(core, place, epoch); wire = handsOff(core, trimmed.trim, trimmed.throttle);
      } else if (start === "runway") { core.init(place); recorder = new Recorder(core, place, epoch); wire = handsOff(core, 0, 0); }
      else throw new Error(`no start "${start}": runway, final or air`);
    }
    const me = airspace.join(callsign, core);
    const programs = createPrograms({ airspace, aircraft: me, schema: core.schema, vehicle, event: heard(callsign),
      set: (name, value) => { core.set(name, value); recorder.noteSet(core.get("tick"), name, value); } });
    const names = core.controls;
    return { callsign, core, programs, recorder, place,
      /** The pilot's own controls, on the wire: change them as a pilot would, before or between runs. */
      wire,
      /** Put a control of the pilot's somewhere: hand("throttle", 1). */
      hand(name, value) { const j = names.indexOf(name); if (j < 0) throw new Error("no control " + name); wire[j] = Math.round(value * CONTROLS[vehicle][name].scale); },
      load: fromFile(programs),
      engage: (p) => programs.engage(p), get: (name) => core.get(name),
      idle() { recorder.note(core.get("tick"), wire); core.step(1, wire); },
      tick(t) { const flown = programs.fly(t, wire); for (const [name, v] of programs.levers) wire[names.indexOf(name)] = v; recorder.note(t, flown); return flown; },
      /** The flight so far as a log that any copy of the simulator replays to the same bits, without the programs. */
      log() { recorder.seal(core.get("tick"), core.fingerprint()); return recorder.text(); },
      /** Fly the log again on a core of its own, no programs: "match" or "diverged". */
      async replay() { const again = await loadCore(wasm); again.setTerrainTile(world.tileBytes); if (vehicle === "sr71") again.setTerrainOutside(height(end.lat, end.lon)); return new Replay(again, parseLog(this.log())).finish(); },
    };
  }

  const tower = createPrograms({ airspace, schema: crews[0].core.schema, event: heard("tower") });
  tower.load = fromFile(tower);
  const all = {
    airspace, events, crews, world,
    /** Programs on the ground: a tower. They see the traffic, the runways and the radio, and have no aircraft. */
    tower,
    /** Say something on the frequency yourself. */
    say: (text, name = "you") => airspace.say({ name }, text),
    /** Fly on for `seconds`, or until `until()` is true. Stops for an aircraft that has crashed. */
    run(seconds, until = null) {
      for (let n = Math.round(seconds * 120); n > 0; n--) {
        const t = crews[0].core.get("tick");
        if (crews.some((c) => c.core.get("status") !== 0) || until?.()) return false;
        all.tower.fly(t, []);
        const flown = crews.map((c) => c.tick(t));
        crews.forEach((c, k) => c.core.step(1, flown[k]));
      }
      return true;
    },
    seconds: () => crews[0].core.get("tick") / 120,
  };
  all.tower.restart(begin);
  const { load, engage, get, log, replay, programs, core, wire, hand } = crews[0];
  return { ...all, load, engage, get, log, replay: replay.bind(crews[0]), programs, core, wire, hand };
}
