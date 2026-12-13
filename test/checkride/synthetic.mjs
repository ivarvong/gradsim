// Synthetic flights for the checkride scorer: sample streams built by hand, each task flown cleanly or with one
// criterion violated by a known amount at a known tick. No core: the scorer is a function of samples, and these pin
// each state machine and each tolerance down exactly (test/checkride.test.mjs).
import { FT, KT, DEG } from "../../web/checkride/acs.js";

const TAU = 2 * Math.PI;
export const BASE = Object.freeze({
  tick: 0, status: 0, contacts: 0, agl: 3500 * FT, altitude_msl: 3500 * FT, pressure_altitude: 3500 * FT, heading: 1, roll: 0, pitch: 0,
  indicated_airspeed: 95 * KT, calibrated_airspeed: 95 * KT, vertical_speed: 0, ground_speed: 50, beta: 0, specific_force_y: 0, stall_warning: 0, buffet: 0,
  flap_left: 0, engine_running: 1, throttle: 0.6, height_above_runway: 3500 * FT, runway_along: 0, runway_across: 0, touchdown: 0, touchdown_time: 0,
  touchdown_sink_rate: 0, touchdown_drift: 0, touchdown_crab: 0, touchdown_along: 0, touchdown_across: 0, touchdown_pitch: 0, first: "",
});

/** A stream builder: `push(fields)` adds the next tick's sample over the running state. */
export function stream(over = {}) {
  const out = [], state = { ...BASE, ...over };
  return { out, state, push(o = {}) { Object.assign(state, o); out.push({ ...state, tick: out.length }); return out.length - 1; } };
}
/** A bump: `size` at tick `at`, falling linearly to zero `width` ticks either side. */
export const bump = (k, at, size, width = 120) => (Math.abs(k - at) >= width ? 0 : size * (1 - Math.abs(k - at) / width));
const norm = (h) => ((h % TAU) + TAU) % TAU;

/**
 * A steep turn: 2 s level, 2 s roll-in, the turn, 2 s roll-out onto entry + `rolloutErr` (deg), 1 s level.
 * Flaws: dir (+1 right, -1 left), bank (deg), entryKcas, altDip { at (tick from the turn's start), ft }, iasDev
 * { at, kt }, bankPeak { at, deg } (added to the bank), rolloutErr (deg).
 */
export function steepTurn(f = {}) {
  const { dir = -1, bank = 45, entryKcas = 95, altDip = null, iasDev = null, bankPeak = null, rolloutErr = 0 } = f;
  const S = stream({ calibrated_airspeed: entryKcas * KT, indicated_airspeed: entryKcas * KT, heading: 1 });
  const h0 = 1, alt0 = S.state.altitude_msl, ias0 = S.state.indicated_airspeed, rate = 0.2 / 120;
  for (let k = 0; k < 240; k++) S.push();
  let turned = 0, k0 = S.out.length;
  const at = (k) => ({ altitude_msl: alt0 - (altDip ? bump(k - k0, altDip.at, altDip.ft) * FT : 0), indicated_airspeed: ias0 + (iasDev ? bump(k - k0, iasDev.at, iasDev.kt) * KT : 0) });
  for (let k = 0; k < 240; k++) { if (k > 30) turned += rate * k / 240; S.push({ roll: dir * bank * DEG * k / 240, heading: norm(h0 + dir * turned), ...at(S.out.length) }); }
  const target = TAU + rolloutErr * DEG;
  while (turned < target - 20 * DEG) {
    turned += rate;
    const k = S.out.length;
    S.push({ roll: dir * (bank + (bankPeak ? bump(k - k0, bankPeak.at, bankPeak.deg) : 0)) * DEG, heading: norm(h0 + dir * turned), ...at(k) });
  }
  const from = turned;
  for (let k = 1; k <= 240; k++) {
    const h = k >= 210 ? target : from + (target - from) * k / 210;
    S.push({ roll: dir * bank * DEG * (1 - k / 240), heading: norm(h0 + dir * h), ...at(S.out.length) });
  }
  for (let k = 0; k < 120; k++) S.push({ roll: 0 });
  return S.out;
}

/** Slow flight: 3,500 ft, heading 060, slow from 95 to 60 kt, hold for 40 s. Flaws: altDip, hdgOff { at, deg },
 * slowTo (kt, the held speed), bankPeak, horn { at, ticks }, low (the whole flight this much lower, ft). */
export function slowFlight(f = {}) {
  const { altDip = null, hdgOff = null, slowTo = 60, iasDip = null, bankPeak = null, horn = null, low = 0 } = f;
  const S = stream({ heading: 60 * DEG, altitude_msl: 3500 * FT, agl: (3500 - low) * FT });
  const alt0 = 3500 * FT;
  for (let k = 0; k < 120; k++) S.push();
  for (let v = 95; v > slowTo; v -= 0.1) S.push({ indicated_airspeed: v * KT });
  const k0 = S.out.length;
  for (let k = 0; k < 40 * 120; k++) {
    const i = S.out.length;
    S.push({ indicated_airspeed: (slowTo - (iasDip ? bump(k, iasDip.at, iasDip.kt) : 0)) * KT, altitude_msl: alt0 - (altDip ? bump(k, altDip.at, altDip.ft) * FT : 0), heading: (60 + (hdgOff ? bump(k, hdgOff.at, hdgOff.deg) : 0)) * DEG,
      roll: (bankPeak ? bump(k, bankPeak.at, bankPeak.deg) : 0) * DEG, stall_warning: horn && k >= horn.at && k < horn.at + horn.ticks ? 1 : 0, tick: i });
  }
  return { samples: S.out, holdFrom: k0 };
}

/** A stall: configure (5 s), the horn, the full stall at `stallAt` ticks after the horn, recovery, accelerate to Vy.
 * Options: on (power-on), flaps (deg), throttle, hdgOff { at (ticks after the horn), deg }, full (false: no full stall),
 * recoverTicks (from the full stall to unstalled), lowAgl (ft, the lowest AGL), accelerate (false: never reaches Vy). */
export function stall(f = {}) {
  const { on = false, flaps = on ? 0 : 10, throttle = on ? 1 : 0, hdgOff = null, full = true, recoverTicks = 60, lowAgl = 3000, accelerate = true } = f;
  const S = stream({ heading: 90 * DEG, agl: 3500 * FT });
  for (let k = 0; k < 600; k++) S.push({ flap_left: flaps, throttle, indicated_airspeed: (65 - k / 60) * KT });
  const hornAt = S.out.length;
  for (let k = 0; k < 360; k++) S.push({ stall_warning: 1, heading: (90 + (hdgOff ? bump(k, hdgOff.at, hdgOff.deg) : 0)) * DEG, buffet: full ? Math.min(0.5, k / 600) : Math.min(0.2, k / 600) });
  const fullAt = full ? hornAt + 180 : -1;
  // From here the buffet falls to zero over `recoverTicks`, the aircraft dips to lowAgl and accelerates.
  if (full) for (let k = 0; k < recoverTicks; k++) S.push({ buffet: 0.3 * (1 - (k + 1) / recoverTicks) + 0.025 * ((k + 1) === recoverTicks ? 0 : 1), agl: (3500 - (3500 - lowAgl) * k / recoverTicks) * FT });
  S.push({ buffet: 0, stall_warning: 0 });
  for (let v = 50; v < 80; v += 0.05) S.push({ indicated_airspeed: (accelerate ? v : Math.min(v, 60)) * KT, throttle: 1, agl: lowAgl * FT });
  return { samples: S.out, hornAt, fullAt };
}

/** The HPN 16 runway frame the landing streams use (missions.js). */
export const RUNWAY = { heading: 150, length: 6549 * FT, width: 150 * FT, aim: 414 };

/** An approach and landing on runway 16: from 2 km out at 3 degrees, 65 kt, to a touchdown at `along` m (default the
 * aim + 50 ft) and a stop. Flaws: ias { at (ticks from the start), kt } added, across (m), drift (m/s), crab (rad),
 * sink (m/s), first (wheel), goAround (a go-around instead of a touchdown: { at (along, m), powerTicks, flapsFirst }). */
export function approach(f = {}) {
  const { along = RUNWAY.aim + 50 * FT, ias = null, across = 0, drift = 0, crab = 0, sink = 1, first = "left", short = false } = f;
  const S = stream({ heading: 150 * DEG, flap_left: 30, throttle: 0.3, indicated_airspeed: 65 * KT, pressure_altitude: 500 * FT });
  const tan3 = 0.0524077792830412;
  let x = -2000;
  while (true) {
    const h = (along - x) * tan3;
    if (h <= 0) break;
    const k = S.out.length;
    S.push({ runway_along: x, runway_across: 0, height_above_runway: h, agl: h, altitude_msl: h + 130, indicated_airspeed: (65 + (ias ? bump(k, ias.at, ias.kt) : 0)) * KT, vertical_speed: -1.7 });
    x += 33 / 120;
  }
  const td = S.out.length;
  S.push({ contacts: 3, touchdown: 1, touchdown_time: td / 120, touchdown_along: along, touchdown_across: across, touchdown_drift: drift, touchdown_crab: crab, touchdown_sink_rate: sink, touchdown_pitch: 4 * DEG, first, height_above_runway: 0, agl: 0, vertical_speed: 0 });
  for (let gs = 30; gs > 0; gs -= 0.1) S.push({ ground_speed: gs, runway_along: (x += gs / 120) });
  S.push({ ground_speed: 0 });
  return { samples: S.out, td, short };
}

/** A go-around from a 3-degree final at 300 ft above the runway: throttle from 0.3 to full over `powerTicks`, flaps
 * from 30 retracting at `flapsAt` ticks after the decision (before or after the climb starts at 2 s), climb at Vy
 * + `vyOff` kt to 600 ft. */
export function goAround(f = {}) {
  const { powerTicks = 120, flapsAt = 600, vyOff = 0, touch = false } = f;
  const S = stream({ heading: 150 * DEG, flap_left: 30, throttle: 0.3, indicated_airspeed: 65 * KT, pressure_altitude: 500 * FT });
  let h = 400 * FT, x = -1500;
  for (let k = 0; k < 240; k++) { h -= 1.7 / 120; x += 0.3; S.push({ height_above_runway: h, runway_along: x, vertical_speed: -1.7, agl: h }); }
  if (touch) S.push({ touchdown: 1, touchdown_time: S.out.length / 120 });
  const dAt = S.out.length;
  let flap = 30;
  for (let k = 0; ; k++) {
    const vs = k < 240 ? -1.7 + 3.7 * k / 240 : 2.5;
    h += vs / 120; x += 0.3;
    if (k >= flapsAt && flap > 0) flap = Math.max(0, flap - 0.1);
    const ias = k < 240 ? 65 + (71 - 65) * k / 240 : 76 + vyOff;
    S.push({ throttle: Math.min(1, 0.3 + 0.7 * (k + 1) / powerTicks), vertical_speed: vs, height_above_runway: h, runway_along: x, flap_left: flap, indicated_airspeed: ias * KT, agl: h });
    if (h > 650 * FT) break;
  }
  return { samples: S.out, dAt };
}

/** A take-off roll and climb on runway 16: accelerate on the centreline (+ `rollOff` m at the 10th second), lift off,
 * climb at Vy + `vyOff` kt (from 20 s after lift-off for 5 s) to 600 ft, holding the centreline + `trackOff` m. */
export function takeoff(f = {}) {
  const { rollOff = 0, vyOff = 0, trackOff = 0 } = f;
  const S = stream({ heading: 150 * DEG, contacts: 3, throttle: 0, ground_speed: 0, indicated_airspeed: 0, height_above_runway: 1, agl: 1, pressure_altitude: 500 * FT, runway_along: 0 });
  for (let k = 0; k < 120; k++) S.push();
  let gs = 0, x = 0;
  for (let k = 0; k < 20 * 120; k++) { gs += 1.4 / 120; x += gs / 120; S.push({ throttle: 1, ground_speed: gs, indicated_airspeed: gs, runway_along: x, runway_across: bump(k, 1200, rollOff) }); }
  let h = 1;
  const lift = S.out.length;
  for (let k = 0; h < 650 * FT; k++) {
    h += 3.5 / 120; x += 38 / 120;
    const ias = 76 + (k > 2400 && k < 3000 ? vyOff : 0);
    S.push({ contacts: 0, height_above_runway: h, agl: h, runway_along: x, runway_across: bump(k, 1800, trackOff), indicated_airspeed: ias * KT, ground_speed: 38, vertical_speed: 3.5 });
  }
  return { samples: S.out, lift };
}

/** A left pattern after take-off at 1,000 ft above the field: upwind, crosswind, downwind (with `altDip` ft at
 * `at` ticks into it and airspeed `speed`), base, final. `skip` leaves out a leg (by name). */
export function pattern(f = {}) {
  const { altDip = 0, at = 1200, speed = 90, skip = null } = f;
  const S = stream({ heading: 150 * DEG, height_above_runway: 300 * FT, contacts: 0, indicated_airspeed: 76 * KT, runway_along: 1000, runway_across: 0 });
  const H = 150 * DEG, tpa = 1000 * FT;
  const leg = (name, n, fn) => { if (skip === name) return; for (let k = 0; k < n; k++) S.push(fn(k)); };
  leg("upwind", 1200, (k) => ({ heading: H, height_above_runway: (300 + 500 * k / 1200) * FT, runway_along: 1000 + k * 0.33 }));
  leg("crosswind", 1200, (k) => ({ heading: H - Math.PI / 2, height_above_runway: (800 + 200 * k / 1200) * FT, runway_across: -k * 0.8 }));
  leg("downwind", 6000, (k) => ({ heading: H + Math.PI, height_above_runway: tpa - bump(k, at, altDip) * FT, runway_across: -960, runway_along: 1400 - k * 0.6, indicated_airspeed: speed * KT }));
  leg("base", 1200, (k) => ({ heading: H + Math.PI / 2, height_above_runway: (1000 - 300 * k / 1200) * FT, runway_across: -960 + k * 0.7, runway_along: -2200, indicated_airspeed: 70 * KT }));
  leg("final", 600, (k) => ({ heading: H, height_above_runway: (700 - 400 * k / 600) * FT, runway_across: 0, runway_along: -2200 + k * 0.3, indicated_airspeed: 65 * KT }));
  return S.out;
}

/** An engine failure at 2,500 ft and a glide at `glide` kt (+ `dip` kt for 5 s at the 30th second) to a touchdown
 * at `along`, `across` m on the runway's frame. */
export function emergency(f = {}) {
  const { glide = 65, dip = 0, along = 600, across = 0 } = f;
  const S = stream({ heading: 150 * DEG, agl: 2500 * FT, height_above_runway: 2500 * FT, indicated_airspeed: 90 * KT });
  for (let k = 0; k < 600; k++) S.push();
  let h = 2500 * FT;
  const failAt = S.out.length;
  for (let k = 0; h > 400 * FT; k++) { h -= 3.3 / 120; S.push({ engine_running: 0, agl: h, height_above_runway: h, indicated_airspeed: (glide + (k > 3600 && k < 4200 ? dip : 0)) * KT }); }
  for (let k = 0; h > 0; k++) { h -= 3 / 120; S.push({ flap_left: 30, agl: Math.max(0, h), height_above_runway: Math.max(0, h) }); }
  const td = S.out.length;
  S.push({ contacts: 3, touchdown: 1, touchdown_time: td / 120, touchdown_along: along, touchdown_across: across, ground_speed: 25 });
  for (let gs = 25; gs > 0; gs -= 0.2) S.push({ ground_speed: gs });
  S.push({ ground_speed: 0 });
  return { samples: S.out, failAt, td };
}
