// The flight instruments of a Cessna 172P as pure functions: what each one physically senses, from the
// snapshot, turned into what its face shows. No DOM, no clock: instruments with dynamics (the VSI) carry
// their state explicitly and advance it by simulation ticks, so they read the same at any frame rate.
//
// Sources, cited where each number is used:
//   [ISA]  ICAO Doc 7488/3, Manual of the ICAO Standard Atmosphere (sea-level values, lapse rate, gas constant).
//   [PHAK] FAA-H-8083-25B, Pilot's Handbook of Aeronautical Knowledge (2016), Chapter 8, Flight Instruments.
//   [POH]  Cessna Model 172P Pilot's Operating Handbook (1981), Section 2, Limitations: Figure 2-2 airspeed
//          indicator markings (KIAS) and the powerplant limits.
//   [AND]  J. D. Anderson, Fundamentals of Aerodynamics: the isentropic pitot relation and its low-Mach series.
// Anything not taken from these is marked CHOSEN (a value inside a published range), CALIBRATED (fitted to a
// published figure) or ESTIMATE (a model of something the core does not simulate).

export const KT = 1852 / 3600;            // m/s per knot (exact)
export const FT = 0.3048;                 // m per foot (exact)
export const INHG = 3386.389;             // Pa per inch of mercury at 0 deg C [ISA]
const DEG = Math.PI / 180;

/** [ISA] sea-level standard values. */
export const ISA = { p0: 101325, t0: 288.15, rho0: 1.225, lapse: 0.0065, g0: 9.80665, r: 287.05287, gamma: 1.4 };
ISA.a0 = Math.sqrt(ISA.gamma * ISA.r * ISA.t0);     // 340.294 m/s
const N = ISA.r * ISA.lapse / ISA.g0;              // 0.190263: the exponent of the barometric relation

// ---- Airspeed indicator ------------------------------------------------------------------------------

/**
 * [POH] Figure 2-2, KIAS: white arc 33-85 (full-flap operating range: Vs0 at maximum weight to Vfe),
 * green arc 44-127 (Vs1 to Vno), yellow arc 127-158 (caution, smooth air only), red line 158 (Vne).
 */
export const C172P = { vs0: 33, vfe: 85, vs1: 44, vno: 127, vne: 158 };

/**
 * Calibrated airspeed in m/s from impact pressure (pitot minus static, Pa): the ISA sea-level inversion of the
 * isentropic pitot relation [AND], which is how an airspeed indicator's dial is graduated. Zero or negative
 * impact pressure (still air, or flying backwards) reads zero: the capsule cannot go below its stop.
 */
export function calibratedAirspeed(qc) {
  if (!(qc > 0)) return 0;
  return ISA.a0 * Math.sqrt(5 * (Math.pow(qc / ISA.p0 + 1, 2 / 7) - 1));
}

// ---- Altimeter -------------------------------------------------------------------------------------

/** The Kollsman window: the setting in hundredths of an inch, 28.10 to 31.00 in. (the usual range of the scale). */
export const SETTING = { standard: 2992, min: 2810, max: 3100 };

/**
 * Parse an altimeter setting given in inches of mercury (number or text such as "30.12") into hundredths.
 * Returns { ok: true, hundredths } or { ok: false, why }.
 */
export function parseSetting(value) {
  const x = typeof value === "string" ? Number(value.trim()) : value;
  if (typeof x !== "number" || !Number.isFinite(x)) return { ok: false, why: "not a number" };
  const hundredths = Math.round(x * 100);
  if (hundredths < SETTING.min || hundredths > SETTING.max) return { ok: false, why: `outside ${SETTING.min / 100} to ${SETTING.max / 100} in. Hg` };
  return { ok: true, hundredths };
}

/**
 * The pressure the altimeter's scale treats as zero altitude, Pa, for a setting in hundredths of an inch. The scale
 * is anchored so that 29.92 is the standard datum, 1013.25 hPa, as the standard setting is meant
 * (29.92 in. Hg is 1013.21 hPa, 1.2 ft away, which an altimeter's 20-ft graduations cannot show).
 */
export const datum = (hundredths) => ISA.p0 * hundredths / SETTING.standard;

/** [ISA] pressure altitude in metres for a static pressure in Pa (troposphere). */
export const pressureAltitude = (p) => ISA.t0 / ISA.lapse * (1 - Math.pow(p / ISA.p0, N));

/**
 * What a sensitive altimeter shows, in metres: the ISA height of static pressure `p` above the level where the
 * pressure is the setting's datum. At 29.92 this is the pressure altitude ([PHAK] "Pressure altitude").
 */
export const indicatedAltitude = (p, hundredths) => ISA.t0 / ISA.lapse * (1 - Math.pow(p / datum(hundredths), N));

/**
 * The altimeter setting (hundredths of an inch) that makes the altimeter read `h` metres above mean sea level where
 * the static pressure is `p`: what a tower or ATIS gives as the local setting, rounded to the window's resolution.
 */
export const settingFor = (p, h) => Math.round(p / Math.pow(1 - ISA.lapse * h / ISA.t0, 1 / N) / ISA.p0 * SETTING.standard);

/** Static pressure in Pa at ISA height `h` metres above the level where the pressure is `datumPa`. */
export const pressureAt = (h, datumPa = ISA.p0) => datumPa * Math.pow(1 - ISA.lapse * h / ISA.t0, 1 / N);

// ---- Vertical speed indicator ---------------------------------------------------------------------

/**
 * A VSI is a capsule open to static pressure inside a case that leaks to static through a calibrated
 * restriction: the case pressure lags, and the needle shows the difference as a rate. [PHAK] the rate reading
 * takes 6 to 9 seconds to stabilise after a change. Modelled as a first-order lag of the case's pressure
 * altitude behind the static line's: d(hc)/dt = (h - hc) / tau, indicating (h - hc) / tau.
 * CHOSEN tau = 2.5 s: within 5 % of the new rate after 3 tau = 7.5 s, inside the handbook's 6 to 9 s.
 */
export const VSI_TAU = 2.5;
/** A gap this long (a pause, a stall in the page) or a tick going backwards (reset, replay) restarts the VSI. */
const VSI_RESTART = 10;

/** A VSI at rest at pressure altitude `h` (m) at `tick`. */
export const vsiAt = (tick, h) => ({ tick, h, hc: h });

/**
 * Advance the VSI to a new sample: pressure altitude `h` (m) at `tick`. Exact for altitude varying linearly
 * between samples, so the reading depends on simulation time, not on how often it is sampled.
 * Returns the new state; read it with vsiRate.
 */
export function vsiStep(state, tick, h, tickHz) {
  const dt = state ? (tick - state.tick) / tickHz : NaN;
  if (!(dt >= 0) || dt > VSI_RESTART) return vsiAt(tick, h);
  if (dt === 0) return state;
  const rate = (h - state.h) / dt, k = Math.exp(-dt / VSI_TAU);
  // Solution of d(hc)/dt = (h0 + rate t - hc) / tau over dt, starting from hc.
  const hc = h - rate * VSI_TAU + (state.hc - state.h + rate * VSI_TAU) * k;
  return { tick, h, hc };
}
/** The VSI's indication in m/s. */
export const vsiRate = (state) => (state.h - state.hc) / VSI_TAU;

// ---- Gyro instruments -----------------------------------------------------------------------------

/**
 * Rate of turn in rad/s: the rate of change of heading, from body rates by the Euler kinematic relation
 * psi' = (q sin(phi) + r cos(phi)) / cos(theta). [PHAK] standard rate is 3 degrees per second.
 */
export const turnRate = (p, q, r, roll, pitch) => (q * Math.sin(roll) + r * Math.cos(roll)) / Math.cos(pitch);
export const STANDARD_RATE = 3;           // deg/s [PHAK]
/** Standard rate in rad/s, for the compass and the turn coordinator. */
export const STANDARD_RATE_RAD = STANDARD_RATE * DEG;

// ---- Magnetic compass ---------------------------------------------------------------------------------
//
// Project a dipole field onto the compass card. Use the simulated specific
// force, resolved in a level heading frame. A gust can yaw the aircraft
// sharply without the lateral acceleration of a sustained banked turn.
// The dipole is an approximation, not a local magnetic survey.
export function compassDeviation(magDeg, forward, right, latDeg, up = 9.80665) {
  const h = magDeg * DEG, horizontal = Math.hypot(forward, right);
  if (horizontal < 1e-6 || up <= 0) return 0;
  const x = forward / horizontal, y = right / horizontal;
  const tilt = Math.atan2(horizontal, up);
  const dip = 2 * Math.tan(Math.max(-85, Math.min(85, latDeg)) * DEG);
  const northX = Math.cos(h), northY = -Math.sin(h);
  const delta = (northX * x + northY * y) * (Math.cos(tilt) - 1) + dip * Math.sin(tilt);
  const indicated = Math.atan2(-(northY + y * delta), northX + x * delta) / DEG;
  return ((indicated - magDeg + 540) % 360) - 180;
}

/** Card damping, s. CHOSEN: a wet compass swings and is usable again in about a second. */
export const COMPASS_TAU = 0.5;

/** A compass card showing `heading` degrees at `tick`. */
export const compassAt = (tick, heading) => ({ tick, heading: wrap360(heading) });

/**
 * Advance the card. Exact exponential between samples, on simulation ticks, so a pause or a replay
 * restarts it rather than integrating wall-clock time.
 */
export function compassStep(state, tick, magDeg, forward, right, latDeg, tickHz, up) {
  const target = wrap360(magDeg + compassDeviation(magDeg, forward, right, latDeg, up));
  const dt = state ? (tick - state.tick) / tickHz : NaN;
  if (!(dt >= 0) || dt > VSI_RESTART) return compassAt(tick, target);
  if (dt === 0) return state;
  const k = 1 - Math.exp(-dt / COMPASS_TAU);
  const err = ((target - state.heading + 540) % 360) - 180;
  return { tick, heading: wrap360(state.heading + err * k) };
}

// ---- Turn coordinator: an electric rate gyro ----------------------------------------------------------

/** Indication lag, s. CHOSEN: a turn coordinator is quick, and settled well inside a second. */
export const TC_TAU = 0.3;
/** Rotor rundown after the bus dies, s. ESTIMATE (an electric gyro is usable for a minute or so). */
export const TC_RUNDOWN = 90;

/** A rate gyro at `rate` deg/s with rotor fraction `spin`, at `tick`. */
export const rateGyroAt = (tick, rate, spin = 1) => ({ tick, rate, spin });

/**
 * Advance the rate gyro. `powered` is the electrical bus: dead, the rotor decays and the needle
 * falls with it. A restart (a gap, a rewind) shows the rate it is given, rotor up if powered.
 */
export function rateGyroStep(state, tick, rateDeg, powered, tickHz) {
  const dt = state ? (tick - state.tick) / tickHz : NaN;
  if (!(dt >= 0) || dt > VSI_RESTART) return rateGyroAt(tick, rateDeg, powered ? 1 : (state?.spin ?? 1));
  if (dt === 0) return state;
  const spin = powered ? 1 : state.spin * Math.exp(-dt / TC_RUNDOWN);
  const target = rateDeg * spin;
  const k = 1 - Math.exp(-dt / TC_TAU);
  return { tick, rate: state.rate + (target - state.rate) * k, spin };
}

// ---- Directional gyro ---------------------------------------------------------------------------------

/** Sidereal earth rate, deg/s. The vertical component is this times sin(latitude). */
export const EARTH_RATE_DPS = 15.041 / 3600;

/**
 * Apparent drift of an unslaved directional gyro, deg/s. Northern hemisphere: the indication
 * increases (PHAK chapter 8: earth rate makes a free gyro drift, and it is reset to the compass).
 * Magnitude is earth rate times sin(latitude).
 */
export const dgDrift = (latDeg) => EARTH_RATE_DPS * Math.sin(latDeg * DEG);

/**
 * Advance the gyro's offset from magnetic heading (degrees; indicated = magnetic + offset).
 * `cageTo`, when a number, is the compass reading the pilot sets the gyro to.
 */
export function dgStep(state, tick, magDeg, latDeg, cageTo, tickHz) {
  const dt = state ? (tick - state.tick) / tickHz : NaN;
  // A gap or a rewind starts the gyro aligned with magnetic heading again, the way a new flight does.
  let offset = dt >= 0 && dt <= VSI_RESTART ? (state?.offset ?? 0) : 0;
  if (dt > 0 && dt <= VSI_RESTART) offset += dgDrift(latDeg) * dt;
  if (typeof cageTo === "number" && Number.isFinite(cageTo)) offset = ((cageTo - magDeg + 540) % 360) - 180;
  return { tick, offset };
}

export const dgHeading = (offset, magDeg) => wrap360(magDeg + (offset ?? 0));

// ---- Attitude indicator: pendulous erection -----------------------------------------------------------

/**
 * Erection time constant, s. A vacuum horizon erects at a few degrees a minute; 180 s is about
 * 3 deg/min toward a 10 deg error. CHOSEN inside that description ([PHAK] ch. 8, pendulous vanes).
 */
export const AI_ERECTION_TAU = 180;

/** Apparent pitch and bank (degrees) from specific force, body axes: what the vanes erect toward. */
export function apparentAttitude(fx, fy, fz) {
  return {
    pitch: Math.atan2(fx, Math.hypot(fy, fz) || 1) / DEG,
    bank: Math.atan2(-fy, -fz) / DEG,
  };
}

/**
 * The horizon's indication. It follows the aircraft immediately except for an error that erects
 * toward the apparent attitude. `pitchDeg` and `bankDeg` are the gyro's own input (the kernel's
 * horizon, including a vacuum failure). A gap restarts aligned with that input.
 */
export function attitudeStep(state, tick, pitchDeg, bankDeg, fx, fy, fz, tickHz) {
  const dt = state ? (tick - state.tick) / tickHz : NaN;
  const apparent = apparentAttitude(fx, fy, fz);
  if (!(dt >= 0) || dt > VSI_RESTART) return { tick, pitch: pitchDeg, bank: bankDeg, errP: 0, errB: 0 };
  if (dt === 0) return state;
  const k = 1 - Math.exp(-dt / AI_ERECTION_TAU);
  const errP = state.errP + (apparent.pitch - pitchDeg - state.errP) * k;
  const errB = state.errB + (apparent.bank - bankDeg - state.errB) * k;
  return { tick, pitch: pitchDeg + errP, bank: bankDeg + errB, errP, errB };
}

/**
 * The inclinometer ball, in degrees right of centre: the ball settles where the apparent gravity (minus the
 * specific force) points in the body's lateral-vertical plane. A slip lets it fall towards the low wing; in a
 * coordinated turn the lateral specific force is zero and it sits in the middle ([PHAK] "Inclinometer").
 */
export const ballAngle = (fy, fz) => Math.atan2(-fy, -fz) / DEG;

/**
 * Magnetic variation as NASR writes it ("13W", "4E") in degrees east-positive.
 * Returns { ok: true, east } or { ok: false, why }.
 */
export function parseVariation(text) {
  const m = /^(\d{1,3})([EW])$/.exec(String(text ?? "").trim());
  if (!m || Number(m[1]) > 180) return { ok: false, why: `not a magnetic variation: ${JSON.stringify(text)}` };
  return { ok: true, east: m[2] === "E" ? Number(m[1]) : -Number(m[1]) };
}

/** A heading in degrees, 0 (inclusive) to 360 (exclusive). */
export const wrap360 = (d) => ((d % 360) + 360) % 360;

// ---- Tachometer and the engine instruments ------------------------------------------------------------

/**
 * The core models the engine and propeller (README, "The Cessna 172P"): the tachometer shows the core's crankshaft
 * speed, `engine_rpm`, as it is. The face's arcs [POH] section 2: green 2100-2700 RPM, red line 2700.
 */
export const ENGINE = { redline: 2700, green: [2100, 2700] };

/** Avgas at the handbook's 6 lb per US gallon: kg per gallon. */
export const KG_PER_GAL = 6 * 0.45359237;
export const PSI = 6894.757293168;         // Pa per pound per square inch
const fahrenheit = (k) => (k - 273.15) * 9 / 5 + 32;

/**
 * The Cessna's engine and systems indications and annunciations from a snapshot `s`, by the schema's names
 * (schema 7): engine speed, manifold pressure, flaps, the fuel gauges (electric: zero with a dead bus), EGT, oil,
 * the electrical system, the stall warning horn, the core's limit, failure and strike bits named from the schema's
 * lists, and the last touchdown in runway terms (alongFt: past the threshold; acrossFt: right of the centreline). Units: RPM, in. Hg, degrees, US gallons, deg F, psi, V, A, ft, kt.
 */
export function readSystems(s, schema, toRunway = null) {
  const named = (value, list) => (schema[list] ?? []).filter((_, i) => (value >>> i) & 1);
  // The core's touchdown is along and across its anchor (where the flight began); `toRunway` (world.js runwayTerms)
  // makes it past the threshold and right of the centreline. Without it the anchor is taken to be the threshold.
  const [tdAlong, tdAcross, tdDrift] = toRunway ? toRunway(s.touchdown_along, s.touchdown_across) : [s.touchdown_along, s.touchdown_across];
  const td = s.touchdown > 0.5 ? {
    sinkFpm: s.touchdown_sink_rate / FT * 60, groundKt: s.touchdown_ground_speed / KT, driftKt: tdDrift ?? (toRunway?.driftSign ?? 1) * s.touchdown_drift / KT,
    crabDeg: s.touchdown_crab / DEG, alongFt: tdAlong / FT, acrossFt: tdAcross / FT,
    pitchDeg: s.touchdown_pitch / DEG, bankDeg: s.touchdown_roll / DEG, first: (schema.c172_wheels ?? [])[s.touchdown_wheel] ?? "?",
  } : null;
  return {
    rpm: s.engine_rpm,
    manifold: s.manifold_pressure / INHG,
    flaps: (s.flap_left + s.flap_right) / 2,
    flapSplit: Math.abs(s.flap_left - s.flap_right),
    fuelGal: [s.fuel_gauge_left / KG_PER_GAL, s.fuel_gauge_right / KG_PER_GAL],
    fuelFlowGph: s.fuel_flow * 3600 / KG_PER_GAL,
    egtF: fahrenheit(s.egt),
    oilF: fahrenheit(s.oil_temperature),
    oilPsi: s.oil_pressure / PSI,
    running: s.engine_running > 0.5,
    volts: s.bus_voltage,
    amps: s.ammeter,
    lowVoltage: s.low_voltage > 0.5,
    stall: s.stall_warning > 0.5,
    limits: named(s.c172_limits, "c172_limits"),
    failed: named(s.failed_systems, "c172_systems"),
    strikes: named(s.strikes, "c172_strikes"),
    // The last strike as an event: when (s into the flight, null before any) and what began touching then.
    strike: s.strike_time >= 0 ? { time: s.strike_time, parts: named(s.strike_parts, "c172_strikes") } : null,
    category: (schema.c172_categories ?? [])[s.category] ?? "?",
    touchdown: td,
  };
}

// ---- All of them -------------------------------------------------------------------------------------

/**
 * The instrument panel's configuration: altimeter setting (hundredths of an inch) and the magnetic variation
 * (degrees east, or null when the world data has none: the heading indicator is then labelled true).
 */
export const panelConfig = (variationText, hundredths = SETTING.standard) => {
  const v = parseVariation(variationText);
  return { hundredths, variationEast: v.ok ? v.east : null };
};

/** The instruments' own state: the VSI, the compass card, the rate gyro, the directional gyro and the horizon. */
export const panelState = (s) => ({ vsi: vsiAt(s.tick, pressureAltitude(s.static_indicated ?? s.static_pressure)), compass: null, gyro: null, dg: null, ai: null });

/**
 * One reading of every instrument from a snapshot `s` (the core's field names), the panel's state and its
 * configuration. Returns { readings, state }: the new state to pass in next time. Units are the dials': knots,
 * feet, feet per minute, degrees, degrees per second, RPM.
 */
export function readPanel(s, state, config, tickHz) {
  // What the static port and pitot feed the instruments (schema 7: blockages included), else the true air.
  const staticSeen = s.static_indicated ?? s.static_pressure;
  const ph = pressureAltitude(staticSeen);
  const vsi = vsiStep(state?.vsi, s.tick, ph, tickHz);
  // The aircraft's heading, and the vacuum directional gyro's (schema 7: it drifts after a vacuum failure).
  // The compass follows the aircraft. The gyro's rose starts from the kernel's gyro and adds earth-rate drift.
  const trueDeg = wrap360((s.heading ?? 0) / DEG);
  const gyroDeg = wrap360((s.heading_indicator ?? s.heading ?? 0) / DEG);
  const magnetic = config.variationEast !== null;
  const toMag = (deg) => magnetic ? wrap360(deg - config.variationEast) : deg;
  const rate = turnRate(s.roll_rate ?? 0, s.pitch_rate ?? 0, s.yaw_rate ?? 0, s.roll ?? 0, s.pitch ?? 0);
  const latDeg = (s.lat ?? 0) / DEG;
  const ax = s.specific_force_x ?? 0;
  const powered = (s.bus_voltage ?? 28) >= 18;
  const roll = s.roll ?? 0, pitch = s.pitch ?? 0;
  const ay = s.specific_force_y ?? 0, az = s.specific_force_z ?? -9.80665;
  const right = ay * Math.cos(roll) - az * Math.sin(roll);
  const down = ay * Math.sin(roll) + az * Math.cos(roll);
  const forward = ax * Math.cos(pitch) + down * Math.sin(pitch);
  const up = ax * Math.sin(pitch) - down * Math.cos(pitch);
  const compass = compassStep(state?.compass, s.tick, toMag(trueDeg), forward, right, latDeg, tickHz, up);
  const gyro = rateGyroStep(state?.gyro, s.tick, rate / DEG, powered, tickHz);
  const magGyro = toMag(gyroDeg);
  const dg = dgStep(state?.dg, s.tick, magGyro, latDeg, config.cageDg ? compass.heading : null, tickHz);
  const pitchIn = (s.attitude_pitch ?? s.pitch ?? 0) / DEG;
  const bankIn = (s.attitude_roll ?? s.roll ?? 0) / DEG;
  const ai = attitudeStep(state?.ai, s.tick, pitchIn, bankIn, ax, s.specific_force_y ?? 0, s.specific_force_z ?? -9.80665, tickHz);
  // A core with schema 8's instruments (core/src/c172/instruments.rs) computes the gyros, the compass and the turn
  // coordinator itself: free gyros with Earth rate and erection, a heading indicator set to magnetic at the start,
  // a pendulous compass in the WMM2025 field. Then the dials show the core's readings, not the models above.
  const fromCore = s.compass !== undefined;
  const coreHeading = config.cageDg ? (fromCore ? wrap360(s.compass / DEG) : compass.heading) : gyroDeg;
  return {
    state: { vsi, compass, gyro, dg, ai },
    readings: {
      // The core's indicated airspeed: through the 172P's airspeed calibration, with any pitot-static blockage.
      airspeed: (s.indicated_airspeed ?? calibratedAirspeed(s.impact_pressure)) / KT,
      altitude: indicatedAltitude(staticSeen, config.hundredths) / FT,
      setting: config.hundredths / 100,
      vsi: vsiRate(vsi) / FT * 60,
      pitch: fromCore ? pitchIn : ai.pitch,
      bank: fromCore ? bankIn : ai.bank,
      // The directional gyro: magnetic heading plus earth-rate drift, or caged to the compass card.
      heading: fromCore ? coreHeading : dgHeading(dg.offset, magGyro),
      compass: fromCore ? wrap360(s.compass / DEG) : compass.heading,
      headingRef: fromCore || magnetic ? "M" : "T",
      turnRate: fromCore ? (s.turn_needle ?? 0) * 3 : gyro.rate,
      ball: fromCore ? (s.ball ?? 0) / DEG : ballAngle(s.specific_force_y ?? 0, s.specific_force_z ?? -9.80665),
      rpm: s.engine_rpm ?? 0,
      flaps: ((s.flap_left ?? 0) + (s.flap_right ?? 0)) / 2,
      trim: s.trim,
    },
  };
}

// ---- SR-71A ------------------------------------------------------------------------------------------
//
// The SR-71A's indications as pure functions of the snapshot. Sources, cited where each number is used:
//   [US76] NOAA-S/T 76-1562, U.S. Standard Atmosphere 1976 (NTRS 19770009539): layers to 47 km geopotential.
//   [TO]   T.O. SR-71A-1, SR-71A flight manual (Issue E 1986, change 2 1989), section I (instruments: the triple
//          display indicator shows KEAS, Mach and altitude; CIT and CIP per engine) and section V (limits).
//   [AND]  J. D. Anderson, Modern Compressible Flow: the Rayleigh pitot formula behind a normal shock.
// The core computes what is exceeded (the `limits` bits, named in `schema.limits`); this model only turns
// pressures, temperatures and masses into the units on the dials, and recomputes Mach and KEAS from the pitot
// and static pressures the way an air-data computer does, so the core's own Mach can be checked against it.

export const LB = 0.45359237;              // kg per pound (exact)

/** [US76] Geopotential layer bases (m), lapse rates (K/m) and base temperatures (K), to 47 km. */
const LAYERS = [
  { h: 0, lapse: -0.0065, t: 288.15 },
  { h: 11000, lapse: 0, t: 216.65 },
  { h: 20000, lapse: 0.001, t: 216.65 },
  { h: 32000, lapse: 0.0028, t: 228.65 },
  { h: 47000, lapse: 0, t: 270.65 },
];
// [US76] R* / M0 = 8314.32 / 28.9644 J/(kg K): the standard's own gas constant (not ICAO's 287.05287).
const R76 = 8314.32 / 28.9644;
const layerPressure = (b, p0, dh) => b.lapse === 0
  ? p0 * Math.exp(-ISA.g0 * dh / (R76 * b.t))
  : p0 * Math.pow(b.t / (b.t + b.lapse * dh), ISA.g0 / (R76 * b.lapse));
// Base pressures, integrated from sea level by the standard's hydrostatic relation.
for (let i = 0, p = ISA.p0; i < LAYERS.length; i++) {
  LAYERS[i].p = p;
  if (i + 1 < LAYERS.length) p = layerPressure(LAYERS[i], p, LAYERS[i + 1].h - LAYERS[i].h);
}

/** [US76] Pressure at geopotential height h (m), 0 to 51 km. */
export function pressure76(h) {
  const b = [...LAYERS].reverse().find((l) => h >= l.h) ?? LAYERS[0];
  return layerPressure(b, b.p, h - b.h);
}

/** [US76] Pressure altitude (geopotential m) for a static pressure (Pa): the inverse of pressure76. */
export function pressureAltitude76(p) {
  if (!(p > 0)) return NaN;
  const b = LAYERS.find((l, i) => i + 1 === LAYERS.length || p > LAYERS[i + 1].p);
  if (b.lapse === 0) return b.h - R76 * b.t / ISA.g0 * Math.log(p / b.p);
  return b.h + b.t / b.lapse * (Math.pow(p / b.p, -R76 * b.lapse / ISA.g0) - 1);
}

/** [US76] Geopotential height for a geometric height (both m), with the standard's Earth radius. */
export const geopotential76 = (z) => 6356766 * z / (6356766 + z);

/**
 * Mach number from impact pressure qc (pitot minus static) and static pressure p, gamma 1.4: the isentropic
 * relation while it gives Mach 1 or less, otherwise the Rayleigh pitot formula [AND] (the probe sits behind a
 * normal shock), solved by its usual fixed-point iteration (converges in a few steps above Mach 1).
 */
export function machFromPressures(qc, p) {
  if (!(qc > 0) || !(p > 0)) return 0;
  const ratio = qc / p + 1;
  const subsonic = Math.sqrt(5 * (Math.pow(ratio, 2 / 7) - 1));
  if (subsonic <= 1) return subsonic;
  // pt2 / p = 166.92158 M^7 / (7 M^2 - 1)^2.5, rearranged as M = 0.881284 sqrt(ratio (1 - 1 / (7 M^2))^2.5).
  let m = subsonic;
  for (let i = 0; i < 40; i++) {
    const next = 0.8812848543 * Math.sqrt(ratio * Math.pow(1 - 1 / (7 * m * m), 2.5));
    if (Math.abs(next - m) < 1e-12) return next;
    m = next;
  }
  return m;
}

/** Equivalent airspeed (m/s) from Mach and static pressure: a0 M sqrt(p / p0). */
export const equivalentAirspeed = (mach, p) => ISA.a0 * mach * Math.sqrt(p / ISA.p0);

/**
 * [TO] section V markings: Mach 3.2 limit (3.3 with authorisation), CIT 427 C. The KEAS limit depends on Mach
 * (figure 5-3) and is evaluated by the core; its exceedance arrives as a `limits` bit.
 */
export const SR71A = { machLimit: 3.2, citLimit: 427 };

/**
 * The c.g. the automatic fuel sequencing steers toward, % MAC: 20 % subsonic, 24.5 % supersonic, blended between
 * Mach 0.9 and 1.5 (the core's `fuel::target_cg`; [TO] section V gives 17-22 % subsonic and 25 % aft supersonic).
 */
export function cgTarget(mach) {
  const x = Math.max(0, Math.min(1, (mach - 0.9) / 0.6));
  return 20 + 4.5 * x * x * (3 - 2 * x);
}

/**
 * One reading of the SR-71A's indications from a snapshot `s` and the core's schema (for tank and state names).
 * Units are the cockpit's: Mach, KEAS, KIAS, feet, g, deg C, psi, pounds, pounds per hour, % MAC, inches.
 */
export function readSr71(s, schema) {
  const mach = machFromPressures(s.impact_pressure, s.static_pressure);
  const side = (k) => [s[`${k}_left`], s[`${k}_right`]];
  const name = (list, code) => list?.[code] ?? `state ${code}`;
  const tanks = (schema.sr71_tanks ?? []).map((tank, i) => ({
    tank,
    lb: s[`fuel_${tank.toLowerCase()}`] / LB,
    full: s[`fuel_${tank.toLowerCase()}`] / schema.sr71_tank_capacity_kg[i],
  }));
  const engines = [0, 1].map((i) => ({
    side: i === 0 ? "left" : "right",
    power: side("power")[i],
    afterburner: side("afterburner")[i] === 1,
    cit: side("cit")[i] - 273.15,
    cip: side("cip")[i] / PSI,
    inlet: name(schema.inlet_states, side("inlet")[i]),
    spike: side("spike")[i] / 0.0254,
    bypass: side("bypass")[i],
  }));
  return {
    tdi: {
      mach,
      keas: equivalentAirspeed(mach, s.static_pressure) / KT,
      altitude: pressureAltitude76(s.static_pressure) / FT,
    },
    kias: s.calibrated_airspeed / KT,
    g: s.load_factor,
    engines,
    fuel: { total: s.fuel_total / LB, flow: s.fuel_flow / LB * 3600, tanks },
    cg: s.cg_mac * 100,
    cgTarget: cgTarget(mach),
    gear: name(schema.gear_states, s.gear),
    chute: name(schema.chute_states, s.chute),
    warnings: (schema.limits ?? []).filter((_, i) => (s.limits & (1 << i)) !== 0),
  };
}
