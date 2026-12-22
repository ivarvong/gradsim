// The instrument model against independent references: the ISA tables, Bernoulli, the hydrostatic equation,
// the physics of a steady turn, and the flight core itself.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  KT, FT, INHG, ISA, C172P, SETTING, calibratedAirspeed, pressureAltitude, indicatedAltitude, pressureAt, parseSetting, settingFor, datum,
  vsiAt, vsiStep, vsiRate, VSI_TAU, turnRate, ballAngle, parseVariation, ENGINE, KG_PER_GAL, PSI, readSystems, panelConfig, panelState, readPanel,
  compassDeviation, compassStep, compassAt, COMPASS_TAU, rateGyroStep, TC_TAU, dgStep, dgDrift, dgHeading, EARTH_RATE_DPS, attitudeStep, AI_ERECTION_TAU, apparentAttitude,
} from "../web/instruments.js";
import { loadCore, quantise } from "../web/sim-host.js";
import { localFrame, runwayTerms } from "../web/world.js";

const DEG = Math.PI / 180, G = 9.80665;
const near = (a, b, tol, what) => assert.ok(Math.abs(a - b) <= tol, `${what}: ${a} is not within ${tol} of ${b}`);

test("the airspeed indicator reads Bernoulli's speed at low speed and adds the compressibility term above it", () => {
  // Incompressible limit: q = 1/2 rho0 V^2 at sea level, so V = sqrt(2 q / rho0). At 30 kt, Mach 0.045, the
  // compressible reading is within 0.05 %.
  const v30 = 30 * KT, q30 = 0.5 * ISA.rho0 * v30 * v30;
  near(calibratedAirspeed(q30) / KT, 30, 30 * 5e-4, "30 kt");
  // [AND] qc = q (1 + M^2/4 + M^4/40 + ...): for a 100 kt flow at sea level the impact pressure exceeds q by
  // about 0.6 %, and the indicator, graduated for it, still reads 100 kt.
  const v = 100 * KT, m = v / ISA.a0, q = 0.5 * ISA.rho0 * v * v;
  const qc = q * (1 + m * m / 4 + m ** 4 / 40 + m ** 6 / 1600);
  near(calibratedAirspeed(qc) / KT, 100, 0.01, "100 kt");
  assert.equal(calibratedAirspeed(0), 0);
  assert.equal(calibratedAirspeed(-5), 0);
  assert.equal(calibratedAirspeed(NaN), 0);
});

test("the 172P's airspeed markings are the POH's: white 33-85, green 44-127, yellow to 158, red line 158", () => {
  assert.deepEqual(C172P, { vs0: 33, vfe: 85, vs1: 44, vno: 127, vne: 158 });
});

test("at 29.92 the altimeter shows the pressure altitude of the ISA table", () => {
  // [PHAK] standard atmosphere table: 24.90 in. Hg at 5,000 ft, 20.58 at 10,000 ft, 29.92 at sea level.
  // [ISA] 898.75 hPa at 1,000 m. The tables give four digits: tolerances are their last digit, in feet.
  near(indicatedAltitude(24.90 * INHG, SETTING.standard) / FT, 5000, 10, "24.90 in. Hg");
  near(indicatedAltitude(20.58 * INHG, SETTING.standard) / FT, 10000, 12, "20.58 in. Hg");
  near(indicatedAltitude(89875, SETTING.standard), 1000, 0.2, "898.75 hPa");
  near(indicatedAltitude(ISA.p0, SETTING.standard), 0, 1e-9, "1013.25 hPa");
  for (const p of [101325, 95000, 80000, 70000]) assert.equal(indicatedAltitude(p, SETTING.standard), pressureAltitude(p));
});

test("near sea level a change of setting moves the altimeter by the hydrostatic 925 ft per inch", () => {
  // Hydrostatic equation dp = -rho g dh: one inch of mercury (3386.4 Pa) is 3386.4 / (1.225 x 9.80665) = 281.9 m
  // = 924.8 ft at sea level ([PHAK] rounds it to "approximately 1,000 feet"). Per hundredth: 9.25 ft.
  const p = pressureAt(0), hydrostatic = INHG / (ISA.rho0 * ISA.g0) / FT;
  near(hydrostatic, 924.8, 0.1, "the reference itself");
  const perHundredth = (indicatedAltitude(p, 2993) - indicatedAltitude(p, 2992)) / FT;
  near(perHundredth * 100, hydrostatic, 2, "0.01 in. Hg step, per inch");
  // A whole inch is a little less, because the air above is thinner: 907 ft.
  const inch = (indicatedAltitude(p, 3092) - indicatedAltitude(p, 2992)) / FT;
  assert.ok(inch > 895 && inch < hydrostatic, `${inch}`);
  // Setting higher reads higher ([PHAK]: "the altimeter indicates ... higher with a higher setting").
  assert.ok(indicatedAltitude(p, 3010) > indicatedAltitude(p, 3000));
});

test("the local setting is the one that makes the altimeter read the field's elevation", () => {
  for (const hundredths of [2950, 2992, 3012, 3080]) for (const h of [0, 134, 1500]) {
    const p = pressureAt(h, datum(hundredths));
    assert.equal(settingFor(p, h), hundredths);
    near(indicatedAltitude(p, settingFor(p, h)), h, 1e-6, "reads the elevation");
  }
});

test("altimeter settings parse to hundredths inside the Kollsman window, or say why not", () => {
  assert.deepEqual(parseSetting("30.12"), { ok: true, hundredths: 3012 });
  assert.deepEqual(parseSetting(29.92), { ok: true, hundredths: 2992 });
  assert.equal(parseSetting("31.5").ok, false);
  assert.equal(parseSetting("abc").ok, false);
  assert.equal(parseSetting(undefined).ok, false);
});

test("the VSI's step response has its time constant, and reads the same at 30 and 120 frames a second", () => {
  // Level at 1000 m until t = 1 s, then a steady 500 ft/min climb. Sample the same flight at two frame rates.
  const hz = 120, rate = 500 * FT / 60;
  const h = (t) => 1000 + rate * Math.max(0, t - 1);
  const fly = (fps, seconds) => {
    let s = vsiAt(0, h(0));
    const every = hz / fps, out = new Map();
    for (let tick = every; tick <= seconds * hz; tick += every) { s = vsiStep(s, tick, h(tick / hz), hz); out.set(tick, vsiRate(s)); }
    return out;
  };
  const slow = fly(30, 20), fast = fly(120, 20);
  for (const [tick, v] of slow) near(fast.get(tick), v, 1e-9, `tick ${tick}`);
  // First order: after one time constant 63.2 % of the new rate, after three 95.0 %.
  const at = (t) => fast.get(Math.round((1 + t) * hz)) / rate;
  near(at(VSI_TAU), 1 - Math.exp(-1), 1e-9, "one time constant");
  near(at(3 * VSI_TAU), 1 - Math.exp(-3), 1e-9, "three");
  assert.ok(at(6) < 0.95 && at(9) > 0.95, "settles within the handbook's 6 to 9 seconds");
});

test("the VSI restarts at rest after a reset, a replay or a long pause, and ignores a repeated tick", () => {
  const s = vsiStep(vsiAt(1000, 300), 1012, 301, 120);
  assert.ok(vsiRate(s) > 0);
  assert.equal(vsiStep(s, 1012, 305, 120), s);
  assert.equal(vsiRate(vsiStep(s, 0, 50, 120)), 0);
  assert.equal(vsiRate(vsiStep(s, 1012 + 120 * 60, 400, 120)), 0);
  assert.equal(vsiRate(vsiStep(null, 5, 400, 120)), 0);
});

/** Body rates and specific force of a steady level turn at rate `omega` (rad/s), speed `v`, bank `phi`. */
function steadyTurn(omega, v, phi) {
  // In the local level frame the aircraft accelerates towards the centre at v omega, horizontally; specific force
  // is acceleration minus gravity: (v omega) to the right, g up. Rotate it into body axes banked by phi (pitch 0).
  const right = v * omega, up = G;
  return {
    p: 0, q: omega * Math.sin(phi), r: omega * Math.cos(phi),
    fy: right * Math.cos(phi) - up * Math.sin(phi), fz: -(right * Math.sin(phi) + up * Math.cos(phi)),
  };
}

test("a coordinated standard-rate turn centres the ball and shows 3 degrees a second", () => {
  const omega = 3 * DEG, v = 90 * KT, coordinated = Math.atan(v * omega / G);
  // The rule of thumb for standard-rate bank (FAA-H-8083-15B, Instrument Flying Handbook, turns): divide the
  // airspeed by 10 and add half the result, 13.5 degrees at 90 kt.
  near(coordinated / DEG, 90 / 10 * 1.5, 1, "standard-rate bank");
  const t = steadyTurn(omega, v, coordinated);
  near(turnRate(t.p, t.q, t.r, coordinated, 0) / DEG, 3, 1e-12, "rate of turn");
  near(ballAngle(t.fy, t.fz), 0, 1e-9, "ball");
  // The same turn flat (a skid) throws the ball to the outside, left; too much bank (a slip) to the inside, right.
  const skid = steadyTurn(omega, v, 0), slip = steadyTurn(omega, v, coordinated * 2);
  assert.ok(ballAngle(skid.fy, skid.fz) < -5, "skid: ball outside the turn");
  assert.ok(ballAngle(slip.fy, slip.fz) > 5, "slip: ball towards the low wing");
  // Straight flight, wings level, one g: the ball is centred and the rate is zero.
  near(ballAngle(0, -G), 0, 0, "ball, straight and level");
});

test("NASR's magnetic variation parses east-positive; anything else is refused, not guessed", () => {
  assert.deepEqual(parseVariation("13W"), { ok: true, east: -13 });
  assert.deepEqual(parseVariation("4E"), { ok: true, east: 4 });
  for (const bad of ["", null, "13", "W13", "200E", "13.5W"]) assert.equal(parseVariation(bad).ok, false, String(bad));
  assert.equal(panelConfig(undefined).variationEast, null);
});

test("the engine and systems readings: units, named bits from the schema, and the touchdown in runway terms", () => {
  const schema = { c172_limits: ["vne", "caution", "flaps"], c172_systems: ["engine", "flap_left"], c172_strikes: ["propeller", "left_wingtip"],
    c172_wheels: ["nose", "left", "right", "tail"], c172_categories: ["utility", "normal", "outside"] };
  const s = { engine_rpm: 2350, manifold_pressure: 24 * INHG, flap_left: 10, flap_right: 30, fuel_gauge_left: 10 * KG_PER_GAL, fuel_gauge_right: 0,
    fuel_flow: 8.5 * KG_PER_GAL / 3600, egt: (1400 - 32) * 5 / 9 + 273.15, oil_temperature: (180 - 32) * 5 / 9 + 273.15, oil_pressure: 70 * PSI,
    engine_running: 1, bus_voltage: 23.5, ammeter: -15, low_voltage: 1, stall_warning: 1, c172_limits: 0b101, failed_systems: 0b10, strikes: 0b1, strike_time: 12.5, strike_parts: 0b1,
    category: 1, touchdown: 1, touchdown_sink_rate: 1 * FT / 60 * 240, touchdown_ground_speed: 50 * KT, touchdown_drift: 0, touchdown_crab: 2 * DEG,
    touchdown_along: 1000 * FT, touchdown_across: -5 * FT, touchdown_pitch: 4 * DEG, touchdown_roll: 1 * DEG, touchdown_wheel: 1 };
  const y = readSystems(s, schema);
  near(y.rpm, 2350, 0, "rpm as the core gives it");
  near(y.manifold, 24, 1e-9, "manifold pressure, in. Hg");
  near(y.flaps, 20, 0, "mean flap"); near(y.flapSplit, 20, 0, "split flaps");
  near(y.fuelGal[0], 10, 1e-9, "left gauge, gal"); near(y.fuelFlowGph, 8.5, 1e-9, "fuel flow, gal/h");
  near(y.egtF, 1400, 1e-9, "EGT, F"); near(y.oilF, 180, 1e-9, "oil, F"); near(y.oilPsi, 70, 1e-9, "oil, psi");
  assert.deepEqual([y.stall, y.lowVoltage, y.running, y.category], [true, true, true, "normal"]);
  assert.deepEqual(y.limits, ["vne", "flaps"]); assert.deepEqual(y.failed, ["flap_left"]); assert.deepEqual(y.strikes, ["propeller"]);
  near(y.touchdown.sinkFpm, 240, 1e-9, "sink"); near(y.touchdown.acrossFt, -5, 1e-9, "left of the centreline"); assert.equal(y.touchdown.first, "left");
  near(y.touchdown.alongFt, 1000, 1e-9, "with the anchor at the threshold, along it is past the threshold");
  // A flight that began on final has its anchor before the runway (world.js runwayTerms makes it runway terms): one
  // begun 2259 m out on the centreline of runway 16 (bearing 150), touching down 2700 m on and 2 m right, is 441 m in.
  const out = localFrame(41.06, -73.70, 0).toGeodetic(-2259 * Math.cos(150 * DEG), -2259 * Math.sin(150 * DEG));
  const final = readSystems({ ...s, touchdown_along: 2700, touchdown_across: 2 }, schema, runwayTerms({ lat: out[0], lon: out[1], heading: 150 }, { lat: 41.06, lon: -73.70 }, 150)).touchdown;
  near(final.alongFt, 441 / FT, 0.5, "past the threshold, not from where the flight began"); near(final.acrossFt, 2 / FT, 1.5, "right of the centreline (to the 0.4 m by which north turns between the two places)");
  // And one begun abeam the threshold, 300 m to its right, heading at it across the runway (bearing 60): 100 m along
  // that heading is 200 m right of the centreline and 0 m in.
  const abeam = localFrame(41.06, -73.70, 0).toGeodetic(300 * Math.cos(240 * DEG), 300 * Math.sin(240 * DEG));
  const [in0, right0] = runwayTerms({ lat: abeam[0], lon: abeam[1], heading: 60 }, { lat: 41.06, lon: -73.70 }, 150)(100, 0);
  near(in0, 0, 0.05, "abeam the threshold"); near(right0, 200, 0.05, "200 m right of the centreline");
  assert.equal(readSystems({ ...s, touchdown: 0 }, schema).touchdown, null);
  assert.deepEqual(y.strike, { time: 12.5, parts: ["propeller"] }, "the last strike as an event");
  assert.equal(readSystems({ ...s, strike_time: -1 }, schema).strike, null);
  assert.equal(ENGINE.redline, 2700);
});

// ---- Compass, turn coordinator, directional gyro, horizon ---------------------------------------

test("a banked turn tilts the compass, pure yaw and static pitch do not", () => {
  const lat = 40, right = G * Math.tan(15 * DEG);
  const error = Math.atan(2 * Math.tan(lat * DEG) * Math.sin(15 * DEG)) / DEG;
  near(compassDeviation(0, 0, right, lat), -error, 1e-9, "north lags");
  near(compassDeviation(180, 0, right, lat), error, 1e-9, "south leads");
  near(compassDeviation(90, 0, right, lat), 0, 1e-9, "east");
  near(compassDeviation(90, right, 0, lat), -error, 1e-9, "accelerating east");
  near(compassDeviation(270, right, 0, lat), error, 1e-9, "accelerating west");
  const pitch = 12 * DEG;
  const { readings } = readPanel({ tick: 0, pitch, yaw_rate: 12 * DEG, lat: lat * DEG,
    specific_force_x: G * Math.sin(pitch), specific_force_z: -G * Math.cos(pitch) }, null, panelConfig(null), 120);
  near(readings.compass, 0, 1e-9, "yaw rate alone cannot drive the compass");
});

test("the compass card settles with its time constant and holds still when the tick does not move", () => {
  const hz = 120;
  let card = compassAt(0, 0);
  const steps = Math.round(COMPASS_TAU * hz);
  for (let i = 1; i <= steps; i++) card = compassStep(card, i, 0, 0, G / Math.sqrt(3), 40, hz);
  // One time constant toward a -40 deg deviation: the card has moved about 63% of the way, and lags.
  const moved = ((card.heading + 180) % 360) - 180;
  near(moved, -40 * (1 - Math.exp(-1)), 0.5, "one tau of northerly turning error");
  const held = compassStep(card, card.tick, 90, 0, 0, 40, hz);
  assert.equal(held, card, "a repeated read of the same tick does not move the card");
});

test("the turn coordinator is a lagged rate gyro and runs down when the bus dies", () => {
  const hz = 120;
  let g = rateGyroStep(null, 0, 0, true, hz);
  const steps = Math.round(TC_TAU * hz);
  for (let i = 1; i <= steps; i++) g = rateGyroStep(g, i, 3, true, hz);
  near(g.rate, 3 * (1 - Math.exp(-1)), 0.05, "one tau toward standard rate");
  for (let i = 1; i <= hz * 5; i++) g = rateGyroStep(g, steps + i, 3, true, hz);
  near(g.rate, 3, 0.02, "settled on the true rate");
  // The bus dies and the rotor coasts. Stepped in 10 s pieces, which is as long as one sample may be.
  let dead = g;
  for (let i = 1; i <= 9; i++) dead = rateGyroStep(dead, g.tick + i * 10 * hz, 3, false, hz);
  near(dead.spin, 1 / Math.E, 0.02, "rotor after one rundown time constant");
  near(dead.rate, 3 / Math.E, 0.05, "the needle falls with the rotor");
});

test("the directional gyro drifts at earth rate and cages to the compass", () => {
  const lat = 41;
  near(dgDrift(lat), EARTH_RATE_DPS * Math.sin(lat * DEG), 1e-12, "earth rate times sin(latitude)");
  assert.ok(dgDrift(lat) > 0, "northern hemisphere: the indication increases");
  const hz = 120;
  let dg = dgStep(null, 0, 0, lat, null, hz);
  // An hour, in 10 s steps: a gap longer than that restarts the gyro rather than integrating across it.
  for (let i = 1; i <= 360; i++) dg = dgStep(dg, i * 10 * hz, 0, lat, null, hz);
  near(dg.offset, dgDrift(lat) * 3600, 1e-4, "one hour of drift");
  const caged = dgStep(dg, dg.tick, 10, lat, 12, hz);
  near(dgHeading(caged.offset, 10), 12, 1e-9, "caged to the compass reading");
});

test("a failed directional gyro does not drag the magnetic compass", () => {
  const s = {
    tick: 0, static_pressure: 101325, impact_pressure: 0,
    heading: 0, heading_indicator: 40 * DEG, pitch: 0, roll: 0,
    roll_rate: 0, pitch_rate: 0, yaw_rate: 0,
    specific_force_x: 0, specific_force_y: 0, specific_force_z: -G,
    lat: 40 * DEG, engine_rpm: 0, flap_left: 0, flap_right: 0, trim: 0,
  };
  const { readings } = readPanel(s, panelState(s), panelConfig("0E"), 120);
  near(readings.compass, 0, 0.5, "the compass stays on the aircraft");
  near(readings.heading, 40, 0.5, "the gyro shows its own error");
});

test("the horizon erects toward the apparent attitude and stays aligned in unaccelerated flight", () => {
  // Parked, nose 2 deg up. The ground's push is g along the body, so the vanes and the aircraft agree.
  const hz = 120, pitch = 2 * DEG;
  const fx = G * Math.sin(pitch), fz = -G * Math.cos(pitch);
  let ai = attitudeStep(null, 0, 2, 0, fx, 0, fz, hz);
  for (let i = 1; i <= hz * 30; i++) ai = attitudeStep(ai, i, 2, 0, fx, 0, fz, hz);
  near(ai.pitch, 2, 1e-6, "pitch held");
  near(ai.bank, 0, 1e-6, "bank held");
  // A coordinated 30 deg bank: the ball is centred, so the vanes see wings level and the indication starts to erect.
  const bank = 30;
  const apparent = apparentAttitude(0, 0, -G);
  near(apparent.bank, 0, 1e-9, "coordinated: apparent bank is zero");
  let turned = attitudeStep(null, 0, 0, bank, 0, 0, -G, hz);
  const n = Math.round(AI_ERECTION_TAU * hz);
  for (let i = 1; i <= n; i++) turned = attitudeStep(turned, i, 0, bank, 0, 0, -G, hz);
  near(turned.bank, bank * Math.exp(-1), 0.05, "one erection time constant toward wings-level");
});

// ---- With the flight core ------------------------------------------------------------------------

const wasm = readFileSync(new URL("../web/sim.wasm", import.meta.url));
const core = await loadCore(wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.byteLength));
core.setTerrainLevel(100);
const hz = core.schema.tick_hz;

test("parked, the altimeter at 29.92 reads the core's pressure altitude, the ball is centred and the needles rest", () => {
  core.init({ lat: 41.07, lon: -73.71, heading: 160 });
  core.step(240, quantise(core, [0, 0, 0, 0, 0, 0]));
  const s = core.snapshot();
  const config = panelConfig("13W");
  const { readings } = readPanel(s, panelState(s), config, hz);
  // The core's standard atmosphere is a function of height above the ellipsoid (its constants put sea level
  // at 101323.7 Pa, 0.4 ft from the ICAO value).
  near(readings.altitude, s.altitude / FT, 1, "pressure altitude");
  near(readings.ball, 0, 0.5, "ball");
  near(readings.airspeed, 0, 0.5, "airspeed");
  near(readings.turnRate, 0, 0.05, "turn rate");
  near(readings.heading, 173, 0.5, "magnetic heading: 160 true + 13 W");
  assert.equal(readings.headingRef, "M");
});

test("in a turn flown by the core, the turn needle agrees with the heading's own rate of change and the airspeed with the core's", () => {
  core.init({ lat: 41.07, lon: -73.71, heading: 160, spawn: { kind: "airborne", height: 600, speed: 80 * KT } });
  const controls = quantise(core, [0.05, 0.25, 0.12, 0.1, 0.7, 0]);
  core.step(hz * 6, controls);
  const config = panelConfig("13W");
  const a = core.snapshot();
  let state = panelState(a);
  core.step(hz / 2, controls);
  const mid = core.snapshot();
  ({ state } = readPanel(mid, state, config, hz));
  core.step(hz / 2, controls);
  const b = core.snapshot();
  const { readings } = readPanel(mid, state, config, hz);
  const measured = (((b.heading - a.heading) / DEG + 540) % 360 - 180) / 1;
  assert.ok(Math.abs(readings.bank) > 5, `banked: ${readings.bank}`);
  // The core's turn coordinator (schema 8) is a canted rate gyro calibrated at a standard-rate turn's bank: in this
  // steep, slow turn it senses roll and yaw rate, not the heading's rate, so the dial shows the core's needle and the
  // heading's rate is only near it (within a fifth).
  near(readings.turnRate, (mid.turn_needle ?? 0) * 3, 1e-9, "the dial shows the core's turn needle");
  near(readings.turnRate, measured, 0.2 * Math.abs(measured), "turn rate against the heading's change over the second around it");
  // Low and slow, calibrated airspeed is within a tenth of a knot of the core's equivalent airspeed.
  near(readings.airspeed, mid.indicated_airspeed / KT, 0.1, "airspeed");
});

test("the tachometer reads the core's engine speed, and the flap indicator its flaps", () => {
  core.init({ lat: 41.07, lon: -73.71, heading: 160, spawn: { kind: "airborne", height: 600, speed: 80 * KT } });
  const at = (n) => core.schema.controls.indexOf(n);
  const controls = quantise(core, [0, 0, 0, 0, 0.7, 0]);
  controls[at("flaps")] = 1;
  core.step(hz * 6, controls);
  const s = core.snapshot();
  const { readings } = readPanel(s, panelState(s), panelConfig("13W"), hz);
  near(readings.rpm, s.engine_rpm, 0, "rpm");
  assert.ok(readings.rpm > 1800 && readings.rpm < 2700, `cruise rpm ${readings.rpm}`);
  near(readings.flaps, 10, 1e-9, "flaps 10 after 6 s");
});

test("a blocked static port freezes the altimeter the panel shows (schema 7: the instruments read what their ports see)", () => {
  core.setScenario("fail static at 1");
  core.init({ lat: 41.07, lon: -73.71, heading: 160, spawn: { kind: "airborne", height: 600, speed: 80 * KT } });
  // Hold a shallow climb by attitude. A fixed pull can take the aircraft through a stall.
  const climb = (seconds) => {
    for (let i = 0; i < seconds * 10; i++) {
      const pitch = 2 * (7 * DEG - core.get("pitch")) - 0.6 * core.get("pitch_rate");
      const roll = -1.5 * core.get("roll") - 0.4 * core.get("roll_rate");
      core.step(hz / 10, quantise(core, [pitch, roll, 0, -0.1, 1, 0]));
    }
  };
  climb(2);
  const a = core.snapshot();
  climb(20);
  const b = core.snapshot();
  const config = panelConfig("13W");
  const ra = readPanel(a, panelState(a), config, hz).readings, rb = readPanel(b, panelState(b), config, hz).readings;
  assert.ok((b.altitude - a.altitude) / FT > 50, "it climbed");
  near(rb.altitude, ra.altitude, 0.01, "the altimeter stayed");
  core.setScenario("");
});
