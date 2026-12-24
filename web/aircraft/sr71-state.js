// ==== The state interface (what the visuals and instruments read) ============================================
// What the SR-71's visuals and instruments read from a snapshot: a documented interface of field NAMES, each with
// aliases and a safe fallback, so this file works before the SR-71 physics ("sr71" branch) adds its fields and keeps
// working after. Pure; tested in test/aircraft.test.mjs.
//
// Every value says where it came from: "snapshot" (a field of that name exists), "derived" (computed here from fields
// the core already has, by the cited relation) or "stub" (a CHOSEN stand-in until the core provides it).

/**
 * The interface: our name -> the snapshot names tried in order. Units: Mach; knots (KEAS); degrees Celsius; pounds;
 * per cent of the mean aerodynamic chord; RPM; 0..1 fractions; inches of spike travel aft of fully forward; nozzle pressure
 * ratio (total over ambient); per engine, left then right.
 */
export const SR71_FIELDS = {
  mach: ["mach", "mach_number"],
  keas: ["keas", "equivalent_airspeed_kt"],
  cit: ["cit", "compressor_inlet_temperature"],
  fuel: ["fuel", "fuel_lb", "fuel_quantity"],
  cg: ["cg", "cg_mac", "centre_of_gravity_mac"],
  gear: ["gear", "gear_position"],
  chute: ["chute", "drag_chute"],
  rpm_left: ["rpm_left", "engine_rpm_left"], rpm_right: ["rpm_right", "engine_rpm_right"],
  egt_left: ["egt_left"], egt_right: ["egt_right"],
  nozzle_left: ["nozzle_left", "nozzle_position_left"], nozzle_right: ["nozzle_right", "nozzle_position_right"],
  afterburner_left: ["afterburner_left", "ab_left"], afterburner_right: ["afterburner_right", "ab_right"],
  spike_left: ["spike_left", "spike_position_left"], spike_right: ["spike_right", "spike_position_right"],
  bypass_left: ["forward_bypass_left", "bypass_left"], bypass_right: ["forward_bypass_right", "bypass_right"],
  npr_left: ["npr_left"], npr_right: ["npr_right"],
  fuel_flow_left: ["fuel_flow_left"], fuel_flow_right: ["fuel_flow_right"],
  unstart_left: ["unstart_left"], unstart_right: ["unstart_right"],
};

const KT = 0.514444, G = 9.80665;
/** ISA temperature (K) and density ratio at geopotential height h (m), troposphere and lower stratosphere (ICAO Doc 7488). */
export function isa(h) {
  const T = h < 11000 ? 288.15 - 0.0065 * h : 216.65;
  const p = h < 11000 ? (T / 288.15) ** 5.25588 : 0.22336 * Math.exp(-(h - 11000) * G / (287.053 * 216.65));
  return { T, p, sigma: p * 288.15 / T };
}

/**
 * Read the SR-71 state from snapshot `s` with `stub` overrides ({ afterburner, gear, chute }, for development until the
 * physics lands). Returns the values and `source` per name.
 */
export function readSr71(s, stub = {}) {
  const source = {};
  const get = (name, fallback, how = "stub") => {
    for (const alias of SR71_FIELDS[name] ?? [name]) if (s && Number.isFinite(s[alias])) { source[name] = "snapshot"; return s[alias]; }
    if (stub[name] !== undefined) { source[name] = "stub"; return stub[name]; }
    source[name] = how; return fallback;
  };
  const h = s?.altitude ?? s?.altitude_msl ?? 0, atm = isa(h);
  const a = Math.sqrt(1.4 * 287.053 * atm.T);
  // Mach from true airspeed and the ISA speed of sound; KEAS = TAS sqrt(sigma) (Anderson, Introduction to Flight, 3.12).
  const tas = s?.true_airspeed ?? 0;
  const mach = get("mach", tas / a, "derived");
  const keas = get("keas", tas * Math.sqrt(atm.sigma) / KT, "derived");
  // Compressor inlet temperature: the stagnation temperature T (1 + 0.2 M^2) (adiabatic, gamma 1.4).
  const cit = get("cit", atm.T * (1 + 0.2 * mach * mach) - 273.15, "derived");
  const throttle = s?.throttle ?? 0;
  const ab = Math.max(0, Math.min(1, (throttle - 0.85) / 0.15));
  const engine = (side) => {
    const spikeIn = Math.max(0, Math.min(26, (mach - 1.6) * 16.25));     // flight manual, section I "Spikes": fixed forward to Mach 1.6, then aft about 1-5/8 in per 0.1 Mach, about 26 in in all
    const abSide = stub.afterburner ?? ab;
    const npr = get("npr_" + side, (1 + 2.2 * Math.min(1, Math.max(throttle, abSide))) * (1 + 0.2 * mach * mach) ** 3.5, "stub");
    return {
      rpm: get("rpm_" + side, 3975 + 3325 * Math.min(1, throttle / 0.85)),   // stub: idle about 4,000, military 7,300 (CHOSEN)
      egt: get("egt_" + side, 400 + 420 * Math.min(1, throttle / 0.85)),
      nozzle: get("nozzle_" + side, ab > 0 ? 0.6 + 0.4 * ab : 0.3),
      afterburner: get("afterburner_" + side, stub.afterburner ?? ab),
      spike: get("spike_" + side, spikeIn, "derived"),
      bypass: get("bypass_" + side, Math.max(0, Math.min(1, (mach - 1.4) / 1.8))),
      npr: Math.min(npr, 40),
      fuelFlow: get("fuel_flow_" + side, 4000 + 8000 * Math.min(1, throttle / 0.85) + 26000 * ab),
      unstart: get("unstart_" + side, 0),
    };
  };
  const onGround = (s?.contacts ?? 1) > 0;
  const agl = s?.agl ?? 0;
  return {
    mach, keas, cit, throttle,
    fuel: get("fuel", 65000), cg: get("cg", 19.5),
    gear: get("gear", onGround || agl < 150 ? 1 : 0),
    chute: get("chute", 0),
    left: engine("left"), right: engine("right"), altitude: h, sigma: atm.sigma, source,
  };
}

/** What the cockpit's instruments show (sr71-faces.js): the panel model's readings and what only the SR-71 has. */
export function cockpitReadings(snapshot, readings, sr, date) {
  const s = snapshot ?? {}, atm = isa(s.altitude ?? 0);
  return { ...readings, sr, aoa: (s.alpha ?? 0) * 180 / Math.PI, g: -(s.specific_force_z ?? -9.80665) / 9.80665,
    clock: (date?.getTime?.() ?? 0) / 1000 % 86400, cip: atm.p * 14.696 * (1 + 0.2 * sr.mach * sr.mach) ** 3.5 };
}

/**
 * The afterburner plume's shock cells from the nozzle pressure ratio. The fully expanded jet Mach number from the
 * isentropic relation M_j = sqrt(2 / (g - 1) (NPR^((g - 1) / g) - 1)), g = 1.3 for the hot exhaust; the shock-cell spacing
 * by Prandtl and Pack: L = 1.306 D_j sqrt(M_j^2 - 1) (Pack 1950, "A note on Prandtl's formula for the wave-length of a
 * supersonic gas jet"; Tam, Jackson and Seiner 1985 give the same leading term). D_j is taken as the exit diameter
 * (CHOSEN: the exit is near the fully expanded size at take-off). No diamonds when the jet is subsonic (M_j <= 1).
 * Visible cells: 5 at full afterburner (CHOSEN), and the plume's brightness falls with ambient density (ILLUSTRATIVE).
 */
export function plume(npr, afterburner, exitDiameter, sigma = 1) {
  const g = 1.3;
  const mj = npr > 1 ? Math.sqrt(2 / (g - 1) * (npr ** ((g - 1) / g) - 1)) : 0;
  const spacing = mj > 1 ? 1.306 * exitDiameter * Math.sqrt(mj * mj - 1) : 0;
  const cells = mj > 1 ? 2 + 3 * afterburner : 0;
  const length = Math.max(exitDiameter * (1.5 + 4 * afterburner), cells * spacing * 1.3);
  return { mj, spacing, cells, length, brightness: afterburner * Math.min(1, Math.sqrt(sigma) * 1.2) };
}

/**
 * Gear, doors and chute as fractions of their travel for the frame, from the commanded state with a fixed travel time
 * (CHOSEN 8 s for the gear, 2 s for the chute's inflation), advanced by `dt`. Pure: returns the new state.
 */
export function animateTowards(current, target, dt, seconds) {
  const step = dt / seconds;
  return target > current ? Math.min(target, current + step) : Math.max(target, current - step);
}
