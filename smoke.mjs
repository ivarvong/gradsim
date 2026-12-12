// Fly the shipped WebAssembly over the baked terrain through the same host modules the page uses,
// record a log, replay it in WebAssembly, and write the log so the native build can replay it too.
// Usage: node smoke.mjs <sim.wasm> <world dir> <log out>
import { readFileSync, writeFileSync } from "node:fs";
import { loadCore, quantise, Recorder, Replay, parseLog } from "./web/sim-host.js";
import { loadWorld, runwayEnd } from "./web/world.js";
import { createSky } from "./web/sky.js";
import { loadOrbit, circularSpeed, hohmannThrust } from "./web/orbit-host.js";
import { validationRow } from "./test/support/validation-row.mjs";

const [wasmPath, worldDir, logPath] = process.argv.slice(2);
const KT = 0.514444, FT = 0.3048;
const bytes = async (path) => { const b = readFileSync(path); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); };
const world = await loadWorld(worldDir + "/", bytes, async (path) => JSON.parse(readFileSync(path, "utf8")));
const core = await loadCore(readFileSync(wasmPath));
core.setTerrainTile(world.tileBytes);
const { airport, end } = runwayEnd(world.manifest, "HPN", "16");
const place = { lat: end.lat, lon: end.lon, heading: end.true_heading };

core.init(place);
const onRunway = core.snapshot();
const rec = new Recorder(core, place);
// Take off, climb, then a turn with rudder so all three axes are exercised.
for (let tick = 0; tick < 9600; tick += 4) {
  const s = core.snapshot();
  const t = tick / core.schema.tick_hz;
  const pitch = s.contacts > 0 ? (s.indicated_airspeed > 55 * KT ? 0.35 : 0) : Math.max(-0.5, Math.min(0.6, (0.14 - s.pitch) * 4 + 0.1));
  const roll = t > 50 && t < 62 ? Math.max(-0.4, Math.min(0.4, (0.35 - s.roll) * 1.5)) : s.contacts > 0 ? 0 : Math.max(-0.4, Math.min(0.4, -s.roll * 1.5));
  const controls = quantise(core, [pitch, roll, roll * 0.4, 0, 1, 0]);
  rec.note(tick, controls);
  core.step(4, controls);
}
rec.seal(core.get("tick"), core.fingerprint());
const live = core.snapshot();
const text = rec.text();
writeFileSync(logPath, text);

const verdict = new Replay(core, parseLog(text)).finish();
console.log(`core ${core.schema.core} build ${core.build}, schema ${core.schema.schema}, terrain ${core.terrain}`);
console.log(`start: ${airport.id} runway ${end.id}, altimeter ${(onRunway.altitude_msl / FT).toFixed(0)} ft (FAA ${end.elevation_ft} ft plus the aircraft's height)`);
console.log(`flight: ${rec.rows.length} log rows to tick ${live.tick}, ${core.statusLabel(live.status)}, ${(live.indicated_airspeed / KT).toFixed(0)} kt, ${(live.altitude_msl / FT).toFixed(0)} ft MSL, ${(live.agl / FT).toFixed(0)} ft above ground`);
console.log(`wasm replay: ${verdict} (${core.fingerprint()})`);

// The vendored ephemeris against a value recorded from the live ephem API (GET /v1/position,
// lat 41.075, lon -73.713, at sea level, 2026-11-25T17:00:00Z): the two must be the same computation.
const golden = { sunAz: 184.79112676920724, sunAlt: 27.940077323090588, moonAz: 349.19832020355193, moonAlt: -21.552599380912046, height: -31.66552799999992 };
const sky = createSky(world.ephemerisBytes, world.manifest.ephemeris).at(new Date("2026-11-25T17:00:00Z"), 41.075, -73.713, golden.height);
const worst = Math.max(Math.abs(sky.sun.azimuth - golden.sunAz), Math.abs(sky.sun.trueAltitude - golden.sunAlt), Math.abs(sky.moon.azimuth - golden.moonAz), Math.abs(sky.moon.trueAltitude - golden.moonAlt));
console.log(`sky: Sun azimuth ${sky.sun.azimuth.toFixed(4)} altitude ${sky.sun.trueAltitude.toFixed(4)}, Moon ${sky.phase} ${(sky.illuminated * 100).toFixed(0)}% lit; worst difference from the live ephem API ${worst.toExponential(1)} degrees`);
validationRow({ item: "Ephemeris: vendored @ephem/core (DE440) against the live ephem API, Sun and Moon azimuth and altitude at HPN, 2026-11-25T17:00Z, worst of four", reference: 0, measured: worst, tolerance: 1e-9, unit: "deg", digits: 12, source: "ephem API GET /v1/position (JPL DE440), recorded; smoke.mjs golden values" });
if (worst > 1e-9) { console.error("vendored ephemeris disagrees with the ephem API"); process.exit(1); }

// The Cessna's gate flight: a crosswind with gusts and turbulence, a short-field take-off with flaps 10, flaps up in
// the climb, carburettor heat, a magneto check and the fuel selector in flight, a powered descent with flaps 20.
// Recorded, replayed in WebAssembly and written for native replay; and a fork: the state saved half-way, a new
// session started from it, the rest of the flight's controls flown again, the same fingerprint at the end.
const circuitScenario = "wind surface 250 10\nwind 3000 270 18\ngusts 18 11\nturbulence 5 moderate";
core.setScenario(circuitScenario);
core.init(place);
const circuit = new Recorder(core, place);
const flown = [];
let blob = null, savedAt = 0;
const clampC = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
for (let tick = 0; tick < 12000; tick += 4) {
  const s = core.snapshot(), t = tick / core.schema.tick_hz;
  const ground = s.contacts > 0, agl = s.agl / FT;
  const descent = t > 70;
  const pitch = ground ? (s.indicated_airspeed > 51 * KT ? clampC((0.12 - s.pitch) * 4 + 0.3, -1, 1) : 0.1)
    : clampC(((descent ? 0.0 : 0.13) + (s.indicated_airspeed - (descent ? 70 : 70) * KT) * 0.02 - s.pitch) * 4 - s.pitch_rate * 0.8 + 0.1, -1, 1);
  const heading = place.heading * Math.PI / 180 + (t > 45 && t < 70 ? -0.6 : 0);
  const err = Math.atan2(Math.sin(heading - s.heading), Math.cos(heading - s.heading));
  const roll = ground ? clampC(-s.roll * 2 + 0.3, -1, 1) : clampC((clampC(err * 1.5, -0.4, 0.4) - s.roll) * 2 - s.roll_rate * 0.4, -1, 1);
  const yaw = ground ? clampC(err * 3 - s.yaw_rate, -1, 1) : clampC(s.beta * 3 - s.yaw_rate * 0.5, -1, 1);
  const flaps = t < 2 ? 0 : agl < 300 && !descent ? 1 : descent ? 2 : 0;
  const carb = t > 30 && t < 40 ? 1 : 0;
  const mags = t > 55 && t < 58 ? 1 : t > 60 && t < 63 ? 2 : 3;
  const selector = t > 50 && t < 65 ? 1 : 2;
  const mixture = t > 80 ? 0.85 : 1;
  const throttle = descent ? 0.55 : 1;
  const controls = quantise(core, [pitch, roll, yaw, 0, throttle, 0, 0, flaps, mixture, carb, mags, selector, 2992]);
  if (tick === 6000) { blob = core.saveState(); savedAt = tick; }
  circuit.note(tick, controls);
  flown.push(controls);
  core.step(4, controls);
}
circuit.seal(core.get("tick"), core.fingerprint());
const circuitEnd = core.snapshot(), circuitPrint = core.fingerprint();
const circuitText = circuit.text();
writeFileSync(logPath.replace(/[^/]*$/, "c172-circuit.simlog"), circuitText);
const circuitVerdict = new Replay(core, parseLog(circuitText)).finish();
core.setScenario(circuitScenario);
core.init(place);
core.loadState(blob);
for (let tick = savedAt; tick < 12000; tick += 4) core.step(4, flown[tick / 4]);
const forkVerdict = core.fingerprint() === circuitPrint ? "match" : "MISMATCH";
console.log(`c172 circuit: ${circuit.rows.length} rows to tick ${circuitEnd.tick}, ${core.statusLabel(circuitEnd.status)}, ${(circuitEnd.indicated_airspeed / KT).toFixed(0)} KIAS, ${(circuitEnd.altitude_msl / FT).toFixed(0)} ft, flaps ${circuitEnd.flap_left.toFixed(0)}, ${circuitEnd.engine_rpm.toFixed(0)} rpm; wasm replay: ${circuitVerdict} (${circuitPrint}); fork from tick ${savedAt} (${blob.length} bytes): ${forkVerdict}`);
core.setScenario("");

const t0 = performance.now();
core.init(place);
core.step(120 * 300, quantise(core, [0.1, 0, 0, 0, 1, 0]));
console.log(`speed: ${(300 / ((performance.now() - t0) / 1000)).toFixed(0)}x real time`);

// The SR-71A: a take-off and climb segment from the same runway, and a cruise segment started airborne at Mach 3.2,
// each flown by a simple JavaScript pilot (no SAS), recorded, replayed here in WebAssembly and written for native replay.
// The world tile is small: outside it the ground is level at the runway's height (the layered chain).
core.setVehicle("sr71");
core.setTerrainOutside(onRunway.altitude - 2.05);
const caps = core.schema.sr71_tank_capacity_kg;
const sr71Flight = (name, start, spawn, seconds, pilot) => {
  core.setSr71Start(start);
  const at = { ...place, ...(spawn ? { spawn } : {}) };
  core.init(at);
  const r = new Recorder(core, at);
  for (let tick = 0; tick < seconds * 120; tick += 4) {
    const controls = quantise(core, pilot(core.snapshot(), tick / 120));
    r.note(tick, controls);
    core.step(4, controls);
  }
  r.seal(core.get("tick"), core.fingerprint());
  const end = core.snapshot(), text = r.text();
  writeFileSync(logPath.replace(/[^/]*$/, name + ".simlog"), text);
  const v = new Replay(core, parseLog(text)).finish();
  console.log(`sr71 ${name}: ${r.rows.length} rows to tick ${end.tick}, ${core.statusLabel(end.status)}, Mach ${end.mach.toFixed(2)}, ${(end.equivalent_airspeed / KT).toFixed(0)} KEAS, ${(end.altitude_msl / FT).toFixed(0)} ft, fuel ${(end.fuel_total / 0.45359237).toFixed(0)} lb; wasm replay: ${v} (${core.fingerprint()})`);
  return { v, end };
};
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
// Take-off at about 95 000 lb (35 000 lb of fuel, as NASA's SR-71 flights did before refuelling), maximum afterburner,
// rotate at 200 KIAS to 9 deg, gear up passing 250 KEAS, then a 400 KEAS climb.
const takeoffFuel = caps.map((c) => c * 15876 / caps.reduce((a, b) => a + b, 0));
const takeoff = sr71Flight("sr71-takeoff", { fuel: takeoffFuel, power: 0 }, null, 75, (s, t) => {
  const kias = s.calibrated_airspeed / KT, keas = s.equivalent_airspeed / KT;
  const target = s.contacts > 0 ? (kias > 200 ? 0.157 : s.pitch) : clamp(0.17 + (keas - 400) * 0.003, 0.12, 0.35);
  const pitch = clamp((target - s.pitch) * 3 - s.pitch_rate * 1.5, -1, 1);
  const roll = clamp(-s.roll * 1.5 - s.roll_rate * 0.3, -0.5, 0.5);
  // Maximum afterburner for the take-off run, military power once the gear is coming up ("a military power climb
  // conserves fuel", T.O. SR-71A-1 section II).
  const power = s.contacts > 0 || s.gear === 0 ? 1 : 0.7;
  return [pitch, roll, clamp(-s.yaw_rate * 2, -0.3, 0.3), 0, power, power, 0, keas > 250 && s.contacts === 0 ? 0 : 1, 0, 0, 0, 0];
});
// Cruise: Mach 3.2 at 78 000 ft and 100 000 lb, the engines at cruise power; hold attitude and wings level, and command
// a left inlet unstart at 30 s so the restart sequence is in the recorded flight.
const cruiseFuel = caps.map((c) => c * 17972 / caps.reduce((a, b) => a + b, 0));
const cruise = sr71Flight("sr71-cruise", { fuel: cruiseFuel, power: 0.72 }, { kind: "airborne", height: 78000 * FT - onRunway.altitude + 2, speed: 3.2 * 299.5 }, 45, (s, t) => {
  const target = 0.076 + clamp((78000 * FT - s.altitude_msl) * 0.0001 - s.vertical_speed * 0.002, -0.03, 0.03);
  const pitch = clamp((target - s.pitch) * 3 - s.pitch_rate * 2 + 0.08, -1, 1);
  const roll = clamp(-s.roll * 1.0 - s.roll_rate * 0.5, -0.5, 0.5);
  return [pitch, roll, clamp(s.yaw_rate * -3 + s.specific_force_y * 0.05, -0.4, 0.4), 0, 0.72, 0.72, 0, 0, 0, t > 30 && t < 31 ? 1 : 0, 0, 0];
});
if (verdict !== "match" || live.status !== 0 || takeoff.v !== "match" || cruise.v !== "match") process.exit(1);
if (circuitVerdict !== "match" || forkVerdict !== "match" || circuitEnd.status !== 0) process.exit(1);

// The orbit sandbox is a second session in the same wasm (core/src/orbit.rs). A coast and a short Hohmann burn
// replay to the same fingerprint. The full transfer is the Rust test.
const orbit = await loadOrbit(readFileSync(wasmPath));
const coastAlt = 400000;
const coast0 = orbit.spawn(coastAlt, circularSpeed(coastAlt), 0, 400);
const coast1 = orbit.step(200, 0, 0);
orbit.spawn(coastAlt, circularSpeed(coastAlt), 0, 400);
const coast2 = orbit.step(200, 0, 0);
const radiusError = Math.abs(coast1.radius - (6378137 + coastAlt));
if (coast1.fingerprint !== coast2.fingerprint || radiusError > 1) {
  console.error(`orbit coast mismatch ${coast1.fingerprint} ${coast2.fingerprint} radius error ${radiusError}`);
  process.exit(1);
}
const thrust = hohmannThrust(400000, 800000, 400, 20);
orbit.spawn(400000, circularSpeed(400000), 0, 400);
const burn = orbit.step(20, thrust, 1);
const after = orbit.step(30, 0, 0);
orbit.spawn(400000, circularSpeed(400000), 0, 400);
orbit.step(20, thrust, 1);
const again = orbit.step(30, 0, 0);
if (after.fingerprint !== again.fingerprint) { console.error("orbit burn replay mismatch"); process.exit(1); }
console.log(`orbit: coast 200 s, radius error ${radiusError.toExponential(2)} m, fingerprint ${coast1.fingerprint}; Hohmann burn ${thrust.toFixed(1)} N, replay ${after.fingerprint}; spawn tick ${coast0.tick}, burn tick ${burn.tick}`);
