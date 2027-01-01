// A long cruise with nobody's hands on it: the Cessna's own autopilot (core/src/c172/avionics.rs, the panel's `autopilot` items),
// worked as its pilot would work it, and how fast time may run meanwhile.
//
// The airplane's autopilot turns to a heading bug, climbs at a rate and holds the height it has. What a pilot does around that is
// here, once a second of flight: keep the bug on the course to a field, drift and all; climb or descend to a height and then have it
// held; and never ask for a climb the engine can't give. Each is a turn of the airplane's own knobs, so it is in the flight's log
// as any switch is, a replay needs none of this, and a flight with nothing to correct writes nothing. Pure: no DOM, no core.
const FT = 0.3048, KT = 0.514444, DEG = Math.PI / 180, clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
export const wrap180 = (d) => ((d % 360) + 540) % 360 - 180;
const card = (d) => ((Math.round(d) % 360) + 360) % 360;
/** The modes' numbers on the panel (docs/systems-state.md). */
export const HDG = 1, CLIMB = 0, HOLD = 1;
export const RULE = Object.freeze({
  every: 120,                 // ticks between two looks
  climb: 500,                 // ft/min, the most it climbs or descends
  close: 20, away: 60,        // ft: held from this near, and flown to again from this far
  slow: 70, quick: 76,        // KIAS: under the first the climb gives way 100 ft/min a second, over the second it comes back
  sink: -1000,                // ft/min, as far as it gives way: a stopped engine is a glide and not a stall
  take: 0.25,                 // of the stick's travel: a hand on it, and the autopilot lets go (docs/programs.md, "Who has the controls")
  over: 60 * DEG,             // of bank: outside what it was built for, as the program's own limit (programs/autopilot.rs)
  step: { heading: 5, altitude: 500 }, ceiling: 14000,
});

/** Off. `altitude`: feet on the altimeter; `course`: steer for the field, not the bug's heading; `lid`: the climb the airspeed allows. */
export const createCruise = () => ({ on: false, course: false, altitude: null, lid: RULE.climb });

/** Why it can't have the airplane as it is, or null: it turns at a standard rate and has no way out of a stall or a steep bank. */
export const refuses = (s) => (s.contacts > 0 ? "THE AUTOPILOT ENGAGES ONCE YOU ARE AIRBORNE"
  : Math.abs(s.roll) > 45 * DEG || Math.abs(s.pitch) > 20 * DEG || s.indicated_airspeed < 60 * KT ? "FLY LEVEL ABOVE 60 KT, THEN THE AUTOPILOT" : null);
/** The panel items that engage it as the airplane is, `[name, value]` each. `s`: the core's snapshot. */
export function engage(c, s) {
  Object.assign(c, { on: true, altitude: Math.round(s.altimeter_altitude / FT / 100) * 100, lid: RULE.climb });
  return [["heading_bug", card(s.heading_indicator / DEG)], ["ap_lateral", HDG], ["ap_vertical", CLIMB], ["ap_vs", 0], ["autopilot", 1]];
}
export const release = (c) => { Object.assign(c, { on: false, course: false }); return [["autopilot", 0]]; };

/**
 * One look, a second after the last: the items to move now. `s`: the core's snapshot; `at`: the panel's items as they stand;
 * `course`: the true course to the field, degrees, or null.
 */
export function look(c, s, at, course) {
  const out = [], put = (name, value) => { if (at[name] !== value) out.push([name, value]); };
  if (c.course && course !== null && s.ground_speed > 15) put("heading_bug", card(s.heading_indicator / DEG + wrap180(course - s.ground_track / DEG)));
  const off = c.altitude - s.altimeter_altitude / FT, kias = s.indicated_airspeed / KT;
  if (kias < RULE.slow) c.lid = Math.max(RULE.sink, c.lid - 100); else if (kias > RULE.quick) c.lid = Math.min(RULE.climb, c.lid + 100);
  const held = at.ap_vertical === HOLD;
  if (Math.abs(off) <= (held ? RULE.away : RULE.close) && c.lid > 0) { put("ap_vertical", HOLD); return out; }
  const want = clamp(Math.sign(off) * Math.max(100, Math.round(Math.abs(off) * 2.5 / 100) * 100), -RULE.climb, RULE.climb);
  put("ap_vs", Math.min(want, c.lid)); put("ap_vertical", CLIMB);
  return out;
}
/**
 * High ground on the way the airplane is going, or null: the first within eight miles that it passes less than 500 ft over, the
 * climb or descent it is in going on to `to` (m, the height asked for). `{ ft, nm }`: that ground's height and how far off it is. `ground(lat, lon)`: radians, its
 * height in m, or null where it is not known. The autopilot holds a height and a heading, and looks at neither.
 */
export function risingGround(s, to, ground) {
  const level = s.vertical_speed < 0 ? Math.max : Math.min, end = s.vertical_speed < 0 ? Math.min(to, s.altitude_msl) : Math.max(to, s.altitude_msl);
  if (!(s.ground_speed > 15)) return null;
  for (let nm = 0.5; nm <= 8; nm += 0.5) {
    const d = nm * 1852, lat = s.lat + d * Math.cos(s.ground_track) / 6.371e6, h = ground(lat, s.lon + d * Math.sin(s.ground_track) / (6.371e6 * Math.cos(lat)));
    if (h !== null && level(end, s.altitude_msl + d / s.ground_speed * s.vertical_speed) - h < 500 * FT) return { ft: Math.round(h / FT / 100) * 100, nm };
  }
  return null;
}
/** A knob's next stop from where it is, `by` steps on: 042 goes to 045 and then 050. */
export const nextStop = (value, step, by) => (by > 0 ? Math.floor(value / step + 1e-9) + by : Math.ceil(value / step - 1e-9) + by) * step;

/** How many seconds of flight go by in one of the pilot's. The core is stepped more often a frame and is told nothing: the same ticks, the same log. */
export const RATES = Object.freeze([1, 2, 4, 8]);
export const LOW = 1000 * FT;
/**
 * Why time runs as it is, in words, or null when it may run faster. `f`: { live, flown (an autopilot has the stick), agl (m), contacts,
 * high (risingGround), waiting (the ground ahead is late), hands (somebody is on the controls), engine (it runs), near (nautical miles to the field, or null) }.
 */
export function slowly(f) {
  if (!f.live) return "Time runs faster only in a flight.";
  if (!f.flown) return "Time runs faster while an autopilot flies: switch one on first.";
  if (f.contacts > 0 || f.agl < LOW) return "Time runs faster above 1,000 ft over the ground.";
  if (f.high) return "High ground ahead: time as it is.";
  if (f.waiting) return "Waiting for the ground ahead: time as it is.";
  if (f.hands) return "You have the controls: time as it is.";
  if (!f.engine) return "The engine has stopped: time as it is.";
  if (f.near !== null && f.near < 10) return "10 NM to go: time as it is.";
  return null;
}

// ---- The screen ---------------------------------------------------------------------------------------------------------
// The screen stays on while something flies: a phone left alone on a long leg locks after half a minute, and a locked phone draws
// no frames, so nothing flies either. Where the browser has no wake lock, or refuses it (iOS does in low power mode), the phone does
// what it always did and the flight waits, kept (flight-history.js).
const AGAIN = 30000;      // ms before a refusal is asked again

/** `want(true)` while flying in sight, `want(false)` for a pause, a hidden page or the end: call it as often as you like. */
export function createAwake(nav = globalThis.navigator, now = () => performance.now()) {
  let lock = null, asking = false, wanted = false, refused = -Infinity;
  async function ask() {
    if (lock || asking || !wanted || !nav?.wakeLock || now() - refused < AGAIN) return;
    asking = true;
    try {
      const got = await nav.wakeLock.request("screen");
      // The browser lets go of it by itself when the page is hidden.
      got.addEventListener?.("release", () => { if (lock === got) lock = null; });
      lock = got;
    } catch { refused = now(); } finally { asking = false; }
    if (!wanted) drop();
  }
  function drop() { const l = lock; lock = null; l?.release?.()?.catch?.(() => {}); }
  return { want(on) { wanted = on; if (on) ask(); else if (lock) drop(); }, get held() { return lock !== null; } };
}
