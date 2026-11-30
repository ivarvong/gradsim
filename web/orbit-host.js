// Host for the orbit sandbox exports (core/src/orbit.rs, the ffi at the bottom of core/src/ffi.rs).
// The flight session is a different set of exports; loading this does not start one.
// Works in a browser and in Node. The numbers are the kernel test's planet and tug.

export const ORBIT_MU = 3.986004418e14;
export const ORBIT_RADIUS = 6378137;
export const ORBIT_DT = 1;
export const ORBIT_DRY = 600;
export const ORBIT_EXHAUST = 3000;

const ERRORS = ["ok", "orbit_spawn has not been called", "spawn rejected", "burn rejected", "tick count rejected", "integration diverged"];

/** Circular speed at `alt` metres above the sphere, m/s. */
export const circularSpeed = (alt) => Math.sqrt(ORBIT_MU / (ORBIT_RADIUS + alt));

/**
 * Thrust, newtons, that spends the rocket-equation propellant of a Hohmann burn from `alt1` to `alt2`
 * in `seconds`. The same arithmetic as core/src/orbit.rs `hohmann_thrust`.
 */
export function hohmannThrust(alt1, alt2, propellant, seconds) {
  const r1 = ORBIT_RADIUS + alt1, r2 = ORBIT_RADIUS + alt2;
  const dv = circularSpeed(alt1) * (Math.sqrt(2 * r2 / (r1 + r2)) - 1);
  const mass = ORBIT_DRY + propellant;
  return (mass - mass * Math.exp(-dv / ORBIT_EXHAUST)) * ORBIT_EXHAUST / seconds;
}

export async function loadOrbit(bytes) {
  const buffer = bytes instanceof ArrayBuffer ? bytes : bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  const { instance } = await WebAssembly.instantiate(buffer, {});
  const x = instance.exports;
  if (typeof x.orbit_spawn !== "function") throw new Error("this sim.wasm has no orbit sandbox; rebuild it");
  const view = () => new Float64Array(x.memory.buffer, x.orbit_state_ptr(), x.orbit_state_len());
  const check = (code) => { if (code !== 0) throw new Error(ERRORS[code] ?? "orbit error " + code); };
  const read = () => {
    const s = view();
    const fp = BigInt(x.orbit_fingerprint_lo() >>> 0) + (BigInt(x.orbit_fingerprint_hi() >>> 0) << 32n);
    return {
      tick: s[0], pos: [s[1], s[2], s[3]], vel: [s[4], s[5], s[6]], mass: s[7], propellant: s[8],
      radius: s[9], speed: s[10], energy: s[11], fingerprint: fp.toString(16).padStart(16, "0"),
    };
  };
  return {
    spawn(alt, speed, fpa, prop) { check(x.orbit_spawn(alt, speed, fpa, prop)); return read(); },
    step(ticks, thrust, axis) { check(x.orbit_step(ticks | 0, thrust, axis | 0)); return read(); },
    state: read,
  };
}
