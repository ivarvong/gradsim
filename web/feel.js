// What the pilot's body would tell them, drawn and worded: the head's motion in the cockpit, a chase camera that
// follows like a camera aircraft, and the verdict on a landing. Pure: no DOM, no core, no clock of its own. All of it
// is the view's and the page's; the flight never reads any of it, so a replay's fingerprint cannot move with it.
//
// The head. A pilot's head is a mass on a neck and a torso in a seat: it lags the airframe's rotation, sinks under g,
// goes back under acceleration and forward under braking, nods when the wheels take the weight, and shakes with the
// airframe in the buffet and over the ground. Each is a damped spring driven by what the core computes (the specific
// force at the pilot, the body rates, its `buffet`, the wheels on the ground). Amplitudes are CHOSEN small: a
// centimetre or two and a degree at most in ordinary flying (a monitor is not a seat; more than this reads as a
// camera effect, and too little as a rigid tripod). `scale` (the Motion setting: 1 full, 0.5 reduced, 0 off)
// multiplies all of it.

const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const G = 9.80665, DEG = Math.PI / 180;

/**
 * Per-axis springs (natural frequency Hz, damping ratio) and gains. `sink`: metres of head travel per m/s2 of specific
 * force beyond 1 g, along each body axis (x forward, y right, z down); `lag`: seconds by which the view trails the
 * body's pitch and roll rate; `touch`: the nod and the compression per m/s of sink rate at touchdown, and their caps;
 * `buffet` and `ground`: metres and radians of shake at full strength.
 */
export const HEAD = Object.freeze({
  hz: 2.6, zeta: 0.55,
  sink: { x: 0.0030, y: 0.0025, z: 0.0022 }, limit: 0.035,
  lag: { pitch: 0.022, roll: 0.030 }, lagLimit: 1.2 * DEG, lagTau: 0.09,
  touch: { drop: 0.012, nod: 0.8 * DEG, maxDrop: 0.05, maxNod: 2.5 * DEG },
  buffet: { z: 0.004, y: 0.0015, pitch: 0.12 * DEG },
  ground: { z: 0.0016, pitch: 0.035 * DEG, rough: 2.5 },
  crash: { x: 0.10, nod: 7 * DEG, shake: 0.02, seconds: 0.9 },
});

/** A head at rest. */
export const createHead = () => ({ x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, pitch: 0, roll: 0, nod: 0, vnod: 0, phase: 0, crash: 0, out: { x: 0, y: 0, z: 0, pitch: 0, roll: 0 } });

/** A touchdown at `sink` m/s: the seat stops and the head goes on down, and nods. */
export function headTouchdown(h, sink) {
  const s = Math.max(0, sink), w = 2 * Math.PI * HEAD.hz;
  // The velocity that carries a spring of this frequency to the displacement wanted.
  h.vz += Math.min(HEAD.touch.maxDrop, HEAD.touch.drop * s) * w;
  h.vnod -= Math.min(HEAD.touch.maxNod, HEAD.touch.nod * s) * w;
  return h;
}
/** The flight ends on the ground: thrown forward against the straps, then shaken for `HEAD.crash.seconds`. */
export function headCrash(h) {
  const w = 2 * Math.PI * HEAD.hz;
  h.vx += HEAD.crash.x * w; h.vnod -= HEAD.crash.nod * w; h.crash = HEAD.crash.seconds;
  return h;
}

/**
 * One step of the head. `s`: { ax, ay, az (specific force at the pilot, body axes, m/s2; level and unaccelerated is
 * 0, 0, -g), pitchRate, rollRate (rad/s), buffet (0..1), onGround, groundSpeed (m/s), paved }. `dt` seconds (a frame;
 * stepped in slices of 1/240 s). Returns `h.out`: { x, y, z (m, body axes: forward, right, down), pitch (rad, nose up
 * positive), roll (rad, right wing down positive) } to add to the eye and the view.
 */
export function stepHead(h, s, dt, scale = 1) {
  const o = h.out;
  if (!(scale > 0)) { o.x = o.y = o.z = o.pitch = o.roll = 0; return o; }
  // No time has passed (a paused flight): the head stays where it is. Sent back to rest it jumped by pixels in the one frame a pause draws,
  // and that frame stood there smeared, and jumped back on resuming.
  if (!(dt > 0)) return o;
  const w = 2 * Math.PI * HEAD.hz, k = w * w, c = 2 * HEAD.zeta * w;
  // What moves the head relative to its seat is the specific force's departure from 1 g straight down, limited: an
  // impact's spike is the touchdown's and the crash's own event, not a sample of it.
  const fx = clamp(s.ax ?? 0, -1.5 * G, 1.5 * G), fy = clamp(s.ay ?? 0, -1 * G, 1 * G), fz = clamp(-(s.az ?? -G) - G, -1.5 * G, 2.5 * G);
  // Displacement wanted: back under forward acceleration, away from a sideways one, down under g.
  const wx = clamp(-HEAD.sink.x * fx, -HEAD.limit, HEAD.limit), wy = clamp(-HEAD.sink.y * fy, -HEAD.limit, HEAD.limit), wz = clamp(HEAD.sink.z * fz, -HEAD.limit, HEAD.limit);
  const lagP = clamp(-HEAD.lag.pitch * (s.pitchRate ?? 0), -HEAD.lagLimit, HEAD.lagLimit), lagR = clamp(-HEAD.lag.roll * (s.rollRate ?? 0), -HEAD.lagLimit, HEAD.lagLimit);
  for (let left = Math.min(dt, 0.1); left > 1e-9;) {
    const d = Math.min(left, 1 / 240); left -= d;
    h.vx += (k * (wx - h.x) - c * h.vx) * d; h.x += h.vx * d;
    h.vy += (k * (wy - h.y) - c * h.vy) * d; h.y += h.vy * d;
    h.vz += (k * (wz - h.z) - c * h.vz) * d; h.z += h.vz * d;
    h.vnod += (-k * h.nod - c * h.vnod) * d; h.nod += h.vnod * d;
    const a = 1 - Math.exp(-d / HEAD.lagTau);
    h.pitch += (lagP - h.pitch) * a; h.roll += (lagR - h.roll) * a;
  }
  h.phase += dt; if (h.crash > 0) h.crash = Math.max(0, h.crash - dt);
  // Shake: sums of a few sines at incommensurate frequencies, so it never repeats visibly and needs no random numbers.
  const t = h.phase, wave = (f1, f2, f3) => (Math.sin(2 * Math.PI * f1 * t) + 0.6 * Math.sin(2 * Math.PI * f2 * t + 1.3) + 0.4 * Math.sin(2 * Math.PI * f3 * t + 2.1)) / 2;
  const b = clamp(s.buffet ?? 0, 0, 1);
  const roll = s.onGround ? Math.min(1, Math.sqrt(Math.max(0, s.groundSpeed ?? 0) / 30)) * (s.paved === false ? HEAD.ground.rough : 1) * ((s.groundSpeed ?? 0) > 1 ? 1 : 0) : 0;
  const hit = h.crash > 0 ? (h.crash / HEAD.crash.seconds) ** 2 : 0;
  const shakeZ = b * HEAD.buffet.z * wave(10.3, 13.7, 17.9) + roll * HEAD.ground.z * wave(15.1, 21.7, 27.3) + hit * HEAD.crash.shake * wave(8.3, 12.1, 19.3);
  const shakeY = b * HEAD.buffet.y * wave(9.1, 12.9, 16.3) + hit * HEAD.crash.shake * 0.6 * wave(7.1, 11.3, 15.7);
  const shakeP = b * HEAD.buffet.pitch * wave(11.3, 14.9, 19.1) + roll * HEAD.ground.pitch * wave(13.3, 18.7, 24.1);
  o.x = scale * h.x; o.y = scale * (h.y + shakeY); o.z = scale * (h.z + shakeZ);
  o.pitch = scale * (h.pitch + h.nod + shakeP); o.roll = scale * h.roll;
  return o;
}

/**
 * Add the head's motion to a view camera `cam` ({ eye, fwd, right, down }, Float64Array(3) each, as camera.js
 * viewCamera writes it) riding in `body` (the same shape: the airframe's axes). Small angles. In place.
 */
export function applyHead(cam, body, o) {
  for (let i = 0; i < 3; i++) cam.eye[i] += body.fwd[i] * o.x + body.right[i] * o.y + body.down[i] * o.z;
  const p = o.pitch, r = o.roll;
  for (let i = 0; i < 3; i++) {
    // Pitch about the view's right axis (nose up: forward tips away from down), then roll about its forward axis.
    const f = cam.fwd[i] - cam.down[i] * p, d = cam.down[i] + cam.fwd[i] * p;
    const rt = cam.right[i] + d * r, dn = d - cam.right[i] * r;
    cam.fwd[i] = f; cam.right[i] = rt; cam.down[i] = dn;
  }
  for (const v of [cam.fwd, cam.right, cam.down]) { const n = Math.hypot(v[0], v[1], v[2]) || 1; v[0] /= n; v[1] /= n; v[2] /= n; }
  return cam;
}

// ---- The chase camera ----------------------------------------------------------------------------------------------
//
// A rigid camera 16 m behind the heading shows an aircraft nailed to the middle of the screen while the world swings:
// a turn reads as the scenery sliding, and nothing says the aircraft banked, pitched or accelerated. A camera aircraft
// in trail does three things: it turns after its subject (so in a turn the subject is seen from a little inside it),
// it banks part of the way with it, and it is left behind a little by an acceleration. `stepChase` is that.

/** `turn`: the time constant (s) with which the camera's heading follows; `bank`: the share of the aircraft's bank it
 * takes, and its time constant; `surge`: metres of extra distance per m/s2 along the flight path, and its limits;
 * `climb`: the share of the flight path angle the camera's height offset gives up (so a climb is seen from below). */
export const CHASE = Object.freeze({ turn: 0.45, bank: 0.35, bankTau: 0.5, bankLimit: 25 * DEG, surge: 0.35, surgeLimit: 2.5, surgeTau: 0.6, climb: 0.5, climbTau: 0.8 });

/** A chase camera that has not seen the aircraft yet. */
export const createChase = () => ({ heading: null, bank: 0, surge: 0, climb: 0, out: { heading: 0, bank: 0, back: 0, up: 0 } });

/**
 * One step. `s`: { heading (rad true), roll (rad), ax (m/s2 forward specific force less gravity's share: the
 * acceleration felt along the nose), fpa (rad, the flight path's angle) }. Returns `c.out`: { heading (rad: where the
 * camera stands behind), bank (rad), back (m more distance), up (m more height) }. `scale` as the head's.
 */
export function stepChase(c, s, dt, scale = 1) {
  const o = c.out;
  if (c.heading !== null && dt === 0 && scale > 0) return o;      // paused: as the head, it stays
  if (c.heading === null || !(dt > 0) || dt > 0.5 || !(scale > 0)) { c.heading = s.heading; c.bank = 0; c.surge = 0; c.climb = 0; o.heading = s.heading; o.bank = o.back = o.up = 0; return o; }
  let d = s.heading - c.heading; d = Math.atan2(Math.sin(d), Math.cos(d));
  c.heading += d * (1 - Math.exp(-dt / CHASE.turn));
  c.bank += (clamp(CHASE.bank * (s.roll ?? 0), -CHASE.bankLimit, CHASE.bankLimit) - c.bank) * (1 - Math.exp(-dt / CHASE.bankTau));
  c.surge += (clamp(CHASE.surge * (s.ax ?? 0), -CHASE.surgeLimit, CHASE.surgeLimit) - c.surge) * (1 - Math.exp(-dt / CHASE.surgeTau));
  c.climb += ((s.fpa ?? 0) - c.climb) * (1 - Math.exp(-dt / CHASE.climbTau));
  // The lag is the camera's; the setting scales how far it departs from the rigid one.
  let lag = c.heading - s.heading; lag = Math.atan2(Math.sin(lag), Math.cos(lag));
  o.heading = s.heading + scale * lag; o.bank = scale * c.bank; o.back = scale * c.surge; o.up = -scale * CHASE.climb * Math.tan(clamp(c.climb, -0.35, 0.35)) * 16;
  return o;
}

// ---- The landing's verdict -----------------------------------------------------------------------------------------

/** Sink rate at touchdown, ft/min, to a word. The design landing for this class of aeroplane is a descent of
 * 4.4 (W/S)^(1/4) ft/s, between 7 and 10 (14 CFR 23.473(d) as it stood before amendment 23-64; quoted from memory, not
 * fetched): 8.5 ft/s, 510 ft/min, for a 172 at 2,400 lb on 174 sq ft. "Hard" begins there. */
export const SINK_GRADES = Object.freeze([[100, "Greased it"], [200, "Smooth"], [350, "Good"], [510, "Firm"], [700, "Hard"], [Infinity, "Very hard"]]);

/**
 * A touchdown in plain words. `td`: instruments.js readSystems().touchdown ({ sinkFpm, groundKt, alongFt (past the
 * landing threshold), acrossFt (right of the centreline), pitchDeg, bankDeg, driftKt, first })). `runway`:
 * { lengthFt, widthFt } or null (not a runway this flight knows). `bounces`: touchdowns before this one in the same
 * landing. Returns { title, level ("good" | "fair" | "poor"), lines: [string], sink, where }.
 */
export function gradeLanding(td, runway = null, bounces = 0) {
  const sink = Math.max(0, td.sinkFpm), word = SINK_GRADES.find(([lim]) => sink < lim)[1];
  const notes = [];
  let level = sink < 350 ? "good" : sink < 510 ? "fair" : "poor";
  const worse = (to) => { if (to === "poor" || level === "good") level = to; };
  const side = Math.abs(td.acrossFt), sideWord = `${Math.round(side)} ft ${td.acrossFt >= 0 ? "right" : "left"} of the centreline`;
  let where;
  if (!runway) where = "Off the runway";
  else if (td.alongFt < 0) { where = `${Math.round(-td.alongFt)} ft short of the threshold`; worse("poor"); notes.push("Short of the runway"); }
  else if (td.alongFt > runway.lengthFt || side > runway.widthFt / 2) { where = side > runway.widthFt / 2 ? `Off the side: ${sideWord}` : "Past the end of the runway"; worse("poor"); }
  else {
    where = `${Math.round(td.alongFt)} ft past the threshold, ${side < 3 ? "on the centreline" : sideWord}`;
    if (td.alongFt > runway.lengthFt / 2) { worse("fair"); notes.push("Long: more than half the runway behind you"); }
    else if (td.alongFt > 1500) notes.push("A little long");
    if (side > runway.widthFt / 4) { worse("fair"); notes.push("Well off the centreline"); }
  }
  if (!runway) worse("fair");
  if (td.first === "nose") { worse("poor"); notes.push("Nose wheel first: hold the nose up in the flare"); }
  else if (td.pitchDeg < 0.5) notes.push("Flat: a little more flare");
  if (Math.abs(td.driftKt ?? 0) > 5) { worse("fair"); notes.push(`Drifting ${Math.round(Math.abs(td.driftKt))} kt sideways`); }
  if (bounces > 0) { worse("fair"); notes.push(bounces === 1 ? "Bounced once" : `Bounced ${bounces} times`); }
  if (sink >= 700) notes.unshift("Have the gear looked at");
  const title = td.first === "nose" && sink >= 350 ? "Nose-wheel landing" : word;
  return { title, level, sink: `${Math.round(sink)} ft/min`, where, speed: `${Math.round(td.groundKt)} kt`, notes: notes.slice(0, 2) };
}
