// The thermals the aircraft flies, for the renderer: the same updrafts as the core (core/src/atmos/thermals.rs, Allen
// 2006 placed by a spelled-out hash), so a cumulus drawn here sits on the lift the Cessna feels.
//
// API
//   convectionFromCore(core)  -> params | null
//       The core's own numbers for the current session (sim_wx_convection): { seed (BigInt), wstar m/s, zi m,
//       drift [north, east] m/s, origin [lat, lon] deg, elevation m MSL, cloudBase m MSL }. `core` is the page's
//       sim-host (web/sim-host.js wxConvection) or raw wasm exports. null when the air has no thermals. The page
//       publishes it as window.gradsimWx.convection after each session start (web/wx/flight.js).
//   createThermals(params)    -> field
//       field.at(t, north, east, agl)       vertical air velocity, m/s up (bit-for-bit the core's in the same f64 ops
//                                           but for Math.pow and Math.sin against the core's libm: within 1e-12)
//       field.updraft(i, j, t)              { centre: [north, east] m, strength } of cell (i, j)
//       field.centres(t, [n0, n1], [e0, e1]) the updrafts whose cells meet the box
//       field.cell, field.density           cell side (m), updrafts per m^2
//   cumulus(params, t, box)   -> [{ north, east, lat, lon, base, top, radius, strength }]
//       One cloud per living updraft in the box, where the mixed layer reaches the condensation level: base at the
//       LCL (cloudBase, m MSL), top at the mixed layer's top plus an overshoot growing with strength (judgement:
//       0.15 z_i at strength 1), radius the updraft's outer radius at 0.9 z_i (Allen eq. 12). Blue thermals (z_i below
//       the LCL) make none.
//   toGeodetic(origin, north, east) -> { lat, lon }   local metres (the core's frame at the start) to degrees.
//
// Times `t` are seconds since the session's tick 0 (snapshot tick / tick rate); north and east are metres from the
// start (the core's local frame: WGS84 meridian and prime-vertical radii at the start, as Weather::anchored).

const M64 = (1n << 64n) - 1n;
const mul = (a, b) => (a * b) & M64;

/** SplitMix64, as core/src/atmos/turbulence.rs Rng. */
class Rng {
  constructor(state) { this.s = state & M64; }
  draw() {
    this.s = (this.s + 0x9E3779B97F4A7C15n) & M64;
    let z = this.s;
    z = mul(z ^ (z >> 30n), 0xBF58476D1CE4E5B9n);
    z = mul(z ^ (z >> 27n), 0x94D049BB133111EBn);
    return z ^ (z >> 31n);
  }
  uniform() { return Number(this.draw() >> 11n) * (1 / 2 ** 53); }
}

const u64 = (i) => BigInt.asUintN(64, BigInt(i));
const EPOCH_PHASE = -(2n ** 63n);   // i64::MIN

/** The hash of a cell in a life (thermals.rs cell_hash). `seed` BigInt, i, j, epoch integers (BigInt or Number). */
export function cellHash(seed, i, j, epoch) {
  const r = new Rng(BigInt(seed) ^ mul(u64(i), 0x9E3779B97F4A7C15n) ^ mul(u64(j), 0xC2B2AE3D27D4EB4Fn) ^ mul(u64(epoch), 0x165667B19E3779F9n));
  return r.draw();
}

const K = [
  [0.14, [1.5352, 2.5826, -0.0113, -0.1950]],
  [0.25, [1.5265, 3.6054, -0.0176, -0.1265]],
  [0.36, [1.4866, 4.8356, -0.0320, -0.0818]],
  [0.47, [1.2042, 7.7904, 0.0848, -0.0445]],
  [0.58, [0.8816, 13.9720, 0.3404, -0.0216]],
  [0.69, [0.7067, 23.9940, 0.5689, -0.0099]],
  [0.80, [0.6189, 42.7965, 0.7157, -0.0033]],
];
export const LIFE = 1200;
const RAMP = 0.1;

function shapeK(ratio) {
  if (ratio <= K[0][0]) return K[0][1];
  for (let n = 1; n < K.length; n++) {
    if (ratio <= K[n][0]) {
      const f = (ratio - K[n - 1][0]) / (K[n][0] - K[n - 1][0]);
      return K[n - 1][1].map((a, i) => a + (K[n][1][i] - a) * f);
    }
  }
  return K[K.length - 1][1];
}

/** Allen eq. 12: the outer radius at `z` m above the ground in a mixed layer `zi` m deep. */
export function outerRadius(z, zi) {
  const r = Math.max(z / zi, 1e-6);
  return Math.max(0.102 * Math.pow(r, 1 / 3) * (1 - 0.25 * r) * zi, 10);
}

export function createThermals({ seed, wstar, zi, drift = [0, 0] }) {
  seed = BigInt(seed);
  const density = 0.6 / (zi * outerRadius(0.4 * zi, zi));
  const cell = 1 / Math.sqrt(density);
  const ramp = (x) => { x = Math.min(Math.max(x, 0), 1); return x * x * (3 - 2 * x); };
  function updraft(i, j, t) {
    const phase = new Rng(cellHash(seed, i, j, EPOCH_PHASE));
    const age = t / LIFE + phase.uniform();
    const epoch = Math.floor(age), frac = age - epoch;
    const r = new Rng(cellHash(seed, i, j, epoch));
    const u = r.uniform(), v = r.uniform(), k = r.uniform();
    const life = ramp(frac / RAMP) * ramp((1 - frac) / RAMP);
    const strength = (0.6 + 0.8 * k) * life / (1 - RAMP);
    return { centre: [(i + u) * cell + drift[0] * t, (j + v) * cell + drift[1] * t], strength };
  }
  function centres(t, north, east) {
    const dn = drift[0] * t, de = drift[1] * t, out = [];
    const i0 = Math.floor((north[0] - dn) / cell), i1 = Math.floor((north[1] - dn) / cell);
    const j0 = Math.floor((east[0] - de) / cell), j1 = Math.floor((east[1] - de) / cell);
    for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) out.push({ i, j, ...updraft(i, j, t) });
    return out;
  }
  function at(t, north, east, agl) {
    const z = agl;
    if (wstar <= 0 || z <= 0 || z >= zi) return 0;
    const dn = drift[0] * t, de = drift[1] * t;
    const ci = Math.floor((north - dn) / cell), cj = Math.floor((east - de) / cell);
    let best = null, bestD = Infinity;
    for (let i = ci - 1; i <= ci + 1; i++) for (let j = cj - 1; j <= cj + 1; j++) {
      const up = updraft(i, j, t);
      const dx = north - up.centre[0], dy = east - up.centre[1], d2 = dx * dx + dy * dy;
      if (best === null || d2 < bestD) { best = up; bestD = d2; }
    }
    const zr = z / zi;
    const wbar = Math.pow(zr, 1 / 3) * (1 - zr * 1.1) * wstar * best.strength;
    const r2 = outerRadius(z, zi);
    const ratio = r2 < 600 ? 0.0011 * r2 + 0.14 : 0.8;
    const r1 = ratio * r2;
    const wpeak = wbar * (3 * (r2 * r2 * r2 - r2 * r2 * r1) / (r2 * r2 * r2 - r1 * r1 * r1));
    const [k1, k2, k3, k4] = shapeK(ratio);
    const x = north - best.centre[0], y = east - best.centre[1];
    const r = Math.sqrt(x * x + y * y + 1e-9);
    const rr = r / r2;
    const ws = Math.max(1 / (1 + Math.pow(Math.abs(rr + k3) * k1, k2)) + rr * k4, 0);
    const w1 = r > r1 && r < 2 * r2 ? Math.sin(rr * Math.PI) * (Math.PI / 6) : 0;
    const wd = zr > 0.5 && zr < 0.9 ? Math.min(w1 * (zr - 0.5) * 2.5, 0) : 0;
    const w2 = ws * wpeak + wd * wbar;
    if (r <= r1) return w2;
    const swd = zr > 0.5 && zr <= 0.9 ? 2.5 * (zr - 0.5) : 0;
    const cover = density * Math.PI * r2 * r2;
    const we = Math.min(-(wbar * cover * (1 - swd)) / Math.max(1 - cover, 0.05), 0);
    if (Math.abs(wpeak) < 1e-9) return w2 + we;
    return w2 * (1 - we / wpeak) + we;
  }
  return { seed, wstar, zi, drift, density, cell, updraft, centres, at };
}

/** Local metres from the start to degrees (the core's frame: WGS84 radii of curvature at the start). */
export function toGeodetic(origin, north, east) {
  const rad = Math.PI / 180, lat0 = origin[0] * rad;
  const a = 6378137, e2 = 6.69437999014e-3, s = Math.sin(lat0), w = Math.sqrt(1 - e2 * s * s);
  const m = a * (1 - e2) / (w * w * w), n = a / w * Math.cos(lat0);
  return { lat: origin[0] + north / m / rad, lon: origin[1] + east / n / rad };
}

/** The cumulus over the living updrafts in a box ([n0, n1], [e0, e1] m) at time t (see the header). */
export function cumulus(params, t, box) {
  if (!params || params.elevation + params.zi < params.cloudBase) return [];
  const field = createThermals(params);
  const top = params.elevation + params.zi;
  return field.centres(t, box[0], box[1]).filter((u) => u.strength > 0.05).map((u) => ({
    north: u.centre[0], east: u.centre[1], ...toGeodetic(params.origin, u.centre[0], u.centre[1]),
    base: params.cloudBase, top: Math.max(params.cloudBase + 50, top + 0.15 * params.zi * u.strength),
    radius: outerRadius(0.9 * params.zi, params.zi), strength: u.strength,
  }));
}

/** The core's convective weather for the session, or null (sim_wx_convection; the outbox holds JSON). */
export function convectionFromCore(core) {
  let j;
  if (typeof core?.wxConvection === "function") j = core.wxConvection();     // the page's sim-host
  else {
    const x = core?.exports ?? core;
    if (!x?.sim_wx_convection || x.sim_wx_convection() !== 0) return null;
    j = JSON.parse(new TextDecoder().decode(new Uint8Array(x.memory.buffer, x.sim_outbox_ptr(), x.sim_outbox_len())));
  }
  if (!j) return null;
  return { seed: BigInt(j.seed), wstar: j.wstar, zi: j.zi, drift: j.drift, origin: j.origin, elevation: j.elevation, cloudBase: j.cloud_base };
}
