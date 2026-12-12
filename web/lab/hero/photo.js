// Photo mode: a cinematic camera for the hero renderer, its lens (focal length, aperture, focus: dof.js), exposure
// compensation, shot presets, and the `hero.photo` interface that reads and writes a framed shot as a compact object
// or a URL query. The page hooks it in three places (see createPhoto): the flight state passes through `pose`, the
// camera through `camera`, and each displayed frame calls `frame(dt)`.
//
// THE CAMERA STATE (what get() returns, set() takes, and `?pc=` encodes):
//   a      anchor frame: "h" the aircraft's position with its level heading (forward, up, right), "b" the airframe's
//          own axes (a camera bolted to it: the cockpit), "p" the aircraft's position with world axes (north, up, east:
//          the aircraft turns under a camera that does not), "w" the world (detached, free-fly; t is then W itself as
//          [north, up, east] = [-z, y, x]).
//   t      [forward, up, right] metres in that frame: the point the camera orbits (and looks at).
//   yaw, pitch   degrees: the direction the camera LOOKS, from the frame's forward, right and up positive.
//   dist   metres from the eye to t (0: the eye is at t and the drag looks around: cockpit, free-fly).
//   roll   degrees, clockwise horizon positive.
//   mm     focal length, full-frame equivalent (36 x 24 mm sensor, cropped to the output's aspect), 14..200.
//   N      f-number, 1.4..16.     focus   metres, or 0 for autofocus on the aircraft (outside when the eye is in it).
//   ev     exposure compensation, stops, -3..+3 (on top of the page's own ev).
//   dof    1 depth of field on, 0 off.     hex   1 hexagonal aperture, 0 circular.
// Every number eases to its goal as a critically damped spring (OMEGA), stepped exactly, so moves are filmic at any
// frame rate; set(o, { cut: true }), shots and a stopped page (loop=0 stills) jump.
//
// A PHOTO POSE IS NOT PHYSICS. The lab's flight (data/aircraft.js createFlight) can only start on the published final,
// so a shot elsewhere carries `pose`: a frozen kinematic placement (position in W, heading, pitch, bank; the propeller
// turning, flaps up, controls neutral) that replaces the flight's state for DRAWING only while photo mode is on. With
// time running it slides along its heading at its speed, level; nothing is flown, the cockpit's instruments still show
// the real flight underneath, and leaving photo mode (V) puts the real flight back on screen.
import { v3 } from "./gpu.js";

const RAD = Math.PI / 180;
const OMEGA = 7;   // rad/s: a move settles in about 0.7 s. CHOSEN.
const LIMIT = { mm: [14, 200], N: [1.4, 16], ev: [-3, 3], pitch: [-89, 89], dist: [0, 20000] };
const STOPS = [1.4, 2, 2.8, 4, 5.6, 8, 11, 16];
const clamp = (x, [a, b]) => Math.min(b, Math.max(a, x));
const r2 = (x, p = 100) => Math.round(x * p) / p;

/** The sensor height (mm) a frame of this aspect uses of a 36 x 24 mm sensor, and the lens's vertical field of view. */
export const sensorHeight = (aspect) => (aspect >= 1.5 ? 36 / aspect : 24);
export const fovOf = (mm, aspect) => 2 * Math.atan(sensorHeight(aspect) / 2 / mm);
export const mmOf = (fovY, aspect) => sensorHeight(aspect) / 2 / Math.tan(fovY / 2);

// Sun positions from JPL DE440 (the ephem service) at HPN, as main.js SUNS: azimuth and apparent altitude, degrees.
const SUN = {
  morning: { t: "2026-10-18T11:50:00Z", az: 108.91, el: 6.59 },
  evening: { t: "2026-07-15T23:40:00Z", az: 292.44, el: 7.04 },
};
/** Kensico Reservoir's surface, ellipsoidal metres (data/world.js water.features: 77.3; MSL 108.1). */
const KENSICO = 77.3;
/** Mean geoid height here (world.terrain.geoid, -30.74 m): ellipsoidal = MSL + GEOID. */
const GEOID = -30.74;

/**
 * Hero shots: aircraft placement (`pose`, absent = the real flight on final), time (`sun`, absent = the page's), the
 * page camera whose shadow cascades suit (`cam`), and the camera state. `approach` and `cockpit` take their camera
 * from the page's own (main.js CAMERAS, so its URL overrides still apply): see presetCamera.
 */
export const SHOTS = {
  approach: { cam: "chase", note: "The default chase shot on a two-mile final to HPN 16.", camera: { from: "chase", N: 4, focus: 0, dof: 1 } },
  cockpit: { cam: "cockpit", note: "The left seat's design eye, focused outside; the panel falls slightly soft.", camera: { from: "cockpit", N: 4, focus: 0, dof: 1 } },
  reservoir: {
    cam: "chase", sun: SUN.morning,
    note: "Low over Kensico Reservoir into the morning sun: glitter path and the east shore's treeline in the water.",
    // The main basin's water (world.water.nodeFeature, feature 1) runs x -4800..-3250 at z -2950 and -4900..-3600 at
    // z -2580; a line on the sun's azimuth (108.9) from here has about 1.2 km of water ahead of it.
    // Composition (rounds tD-02, tD-03): treeline on the upper third, the glitter path on the right third (the camera
    // looks 6.5 degrees left of the sun, which is just above the frame), the aircraft low on the left third, banked
    // toward the light with its wing leading into it.
    pose: { x: -4500, y: KENSICO + 62, z: -3020, hdg: 122, pitch: 2.5, bank: -10, kias: 105, rpm: 2400 },
    camera: { a: "p", t: [0, 0.8, 6], yaw: 102.5, pitch: -4.2, dist: 33, roll: 0, mm: 75, N: 2, focus: 0, ev: 0, dof: 1, hex: 0 },
  },
  above: {
    cam: "chase", sun: SUN.evening,
    note: "6,000 ft at golden hour, built to sit over a cloud deck that does not exist yet: haze, horizon and sun carry it for now.",
    // Composition (tD-03): the horizon and its haze band on the upper third, the sun on the upper left third with
    // its glitter on the Hudson (the far field's water) under it, the aircraft on the lower right flying into the light.
    pose: { x: -1500, y: 1830 + GEOID, z: -3200, hdg: 255, pitch: 2, bank: 4, kias: 110, rpm: 2400 },
    camera: { a: "p", t: [0, 1.8, -3.5], yaw: 299, pitch: -5.5, dist: 27, roll: 0, mm: 40, N: 4, focus: 0, ev: 0.5, dof: 1, hex: 0 },
    // For the volumetric deck (clouds/, not landed): what this frame wants under the aircraft. Not applied by anything yet.
    cloud: { deck: { baseMslM: 1150, topMslM: 1600, cover: 0.8 }, applied: false },
  },
};

/** Body -> W (row-major 3 x 3; columns nose, up, right wing) from heading (from north, clockwise), pitch and bank, degrees. */
export function attitude(hdg, pitch, bank) {
  const h = hdg * RAD, th = pitch * RAD, ph = bank * RAD;
  const hf = [Math.sin(h), 0, -Math.cos(h)], hr = [Math.cos(h), 0, Math.sin(h)], U = [0, 1, 0];
  const f = v3.add(v3.scale(hf, Math.cos(th)), v3.scale(U, Math.sin(th)));
  const u0 = v3.add(v3.scale(hf, -Math.sin(th)), v3.scale(U, Math.cos(th)));
  const r = v3.add(v3.scale(hr, Math.cos(ph)), v3.scale(u0, -Math.sin(ph)));
  const u = v3.add(v3.scale(u0, Math.cos(ph)), v3.scale(hr, Math.sin(ph)));
  return new Float32Array([f[0], u[0], r[0], f[1], u[1], r[1], f[2], u[2], r[2]]);
}

const KEYS = ["t0", "t1", "t2", "yaw", "pitch", "dist", "roll", "mm", "N", "focus", "ev", "dof", "hex"];
/** A camera state as the `pc` URL value: version 1, the anchor letter, then the numbers joined by "_". */
export function encodeState(c) {
  const n = [...c.t.map((x) => r2(x)), r2(c.yaw), r2(c.pitch), r2(c.dist), r2(c.roll), r2(c.mm, 10), r2(c.N, 10), r2(c.focus), r2(c.ev), c.dof ? 1 : 0, c.hex ? 1 : 0];
  return "1" + c.a + "_" + n.join("_");
}
export function decodeState(s) {
  const m = /^1([hbpw])_(.+)$/.exec(String(s));
  if (!m) return null;
  const n = m[2].split("_").map(Number);
  if (n.length < KEYS.length || n.some((x) => !Number.isFinite(x))) return null;
  return { a: m[1], t: [n[0], n[1], n[2]], yaw: n[3], pitch: n[4], dist: n[5], roll: n[6], mm: n[7], N: n[8], focus: n[9], ev: n[10], dof: n[11] ? 1 : 0, hex: n[12] ? 1 : 0 };
}
const POSE = ["x", "y", "z", "hdg", "pitch", "bank", "kias"];
export const encodePose = (p) => POSE.map((k) => r2(p[k] ?? 0)).join("_");
export function decodePose(s) {
  const n = String(s).split("_").map(Number);
  if (n.length < 6 || n.some((x) => !Number.isFinite(x))) return null;
  return Object.fromEntries(POSE.map((k, i) => [k, n[i] ?? 100]));
}

/**
 * host: { Q (URLSearchParams), S (the page's state: cam, ev, sunAz, sunEl, sunTime, time, playing, stopped), CAMERAS,
 * model (eye), canvas, post() (the current post chain: setDof, dof.pick), groundAt(x, z), flight (fly?), render(), cut() }.
 * Returns { pose(fs), camera(fs), frame(dt), api } - api is `hero.photo`.
 */
export function createPhoto(host) {
  const { Q, S, canvas } = host;
  const aspect = () => canvas.width / canvas.height;
  const base = { cam: S.cam, ev: S.ev, sunAz: S.sunAz, sunEl: S.sunEl, sunTime: S.sunTime };
  const sunFromUrl = Q.has("sun") || Q.has("az") || Q.has("el");
  let active = false, shotName = null, pose = null, poseT0 = 0;
  let goal = null, cur = null, vel = null, focusD = null, focusV = 0;   // focusD: the focus in dioptres (1 / m), eased
  let lastFs = null, lastCam = null, hud = true, hudEl = null, hudAt = 0, debug = Number(Q.get("dofdbg") ?? 0), maxFrac = Number(Q.get("dofmax") ?? 0) || undefined;
  const held = new Set();

  // ---- frames and evaluation ----
  function frameOf(a, fs) {
    const B = fs.bodyToW, P = fs.posW;
    if (a === "b") return { o: P, f: v3.norm([B[0], B[3], B[6]]), u: v3.norm([B[1], B[4], B[7]]), r: v3.norm([B[2], B[5], B[8]]) };
    if (a === "h") { const f = v3.norm([B[0], 0, B[6]]); return { o: P, f, u: [0, 1, 0], r: [-f[2], 0, f[0]] }; }
    return { o: a === "p" ? P : [0, 0, 0], f: [0, 0, -1], u: [0, 1, 0], r: [1, 0, 0] };
  }
  const along = (fr, t) => [0, 1, 2].map((i) => fr.f[i] * t[0] + fr.u[i] * t[1] + fr.r[i] * t[2]);
  const into = (fr, w) => [v3.dot(w, fr.f), v3.dot(w, fr.u), v3.dot(w, fr.r)];
  function dirOf(c, fr) {
    const y = c.yaw * RAD, p = c.pitch * RAD;
    return v3.norm(along(fr, [Math.cos(y) * Math.cos(p), Math.sin(p), Math.sin(y) * Math.cos(p)]));
  }
  /** Eye, direction, up (rolled), target and lens of a camera state against a flight state. */
  function evaluate(c, fs) {
    const fr = frameOf(c.a, fs), dir = dirOf(c, fr), target = v3.add(fr.o, along(fr, c.t)), eye = v3.sub(target, v3.scale(dir, c.dist));
    if (host.groundAt && c.a !== "b") eye[1] = Math.max(eye[1], host.groundAt(eye[0], eye[2]) + 0.5);
    const right = v3.norm(v3.cross(dir, fr.u)), up0 = v3.cross(right, dir), ro = c.roll * RAD;
    const up = v3.add(v3.scale(up0, Math.cos(ro)), v3.scale(right, Math.sin(ro)));
    const toAc = v3.sub(fs.posW, eye), inside = v3.len(toAc) < 3;
    return { eye, dir, up, right, up0, target, fov: fovOf(c.mm, aspect()), near: inside ? 0.08 : 0.3, acDepth: v3.dot(toAc, dir), inside };
  }
  /** A state looking from `eye` along `dir` in anchor `a`, orbiting the point `dist` ahead. */
  function stateFrom(a, eye, dir, dist, fs, rest) {
    const fr = frameOf(a, fs), d = into(fr, dir), target = v3.add(eye, v3.scale(dir, dist));
    return { ...rest, a, t: into(fr, v3.sub(target, fr.o)), yaw: Math.atan2(d[2], d[0]) / RAD, pitch: Math.asin(clamp(d[1], [-1, 1])) / RAD, dist };
  }
  /** The page's own chase or cockpit camera (main.js cameraOf, with the page's CAMERAS) as a camera state. */
  function presetCamera(p, fs) {
    const rest = { roll: 0, N: p.N ?? 4, focus: p.focus ?? 0, ev: p.ev ?? 0, dof: p.dof ?? 1, hex: p.hex ?? 0 };
    if (p.from === "cockpit") { const c = host.CAMERAS.cockpit; return { ...rest, a: "b", t: [...host.model.eye], yaw: c.yaw, pitch: c.pitch, dist: 0, mm: mmOf(c.fov * RAD, aspect()) }; }
    if (p.from === "chase") {
      const c = host.CAMERAS.chase, eye = [-c.back, c.up, c.right], tg = [c.ahead, c.lup, c.lright], d = v3.norm(v3.sub(tg, eye));
      // Orbit about the point of the sight line 14 m out, beside the aircraft.
      return { ...rest, a: "h", t: v3.add(eye, v3.scale(d, 14)), yaw: Math.atan2(d[2], d[0]) / RAD, pitch: Math.asin(d[1]) / RAD, dist: 14, mm: mmOf(c.fov * RAD, aspect()) };
    }
    return { roll: 0, ev: 0, dof: 1, hex: 0, focus: 0, N: 4, ...p, t: [...p.t] };
  }
  const tidy = (c) => ({ a: c.a, t: c.t.map(Number), yaw: +c.yaw, pitch: clamp(+c.pitch, LIMIT.pitch), dist: clamp(+c.dist, LIMIT.dist), roll: +c.roll, mm: clamp(+c.mm, LIMIT.mm), N: clamp(r2(+c.N, 1000), LIMIT.N),
    focus: Math.max(0, +c.focus), ev: clamp(+c.ev, LIMIT.ev), dof: c.dof ? 1 : 0, hex: c.hex ? 1 : 0 });

  // ---- easing: numbers as a vector; focal length and aperture in log, focus in dioptres ----
  const pack = (c) => [c.t[0], c.t[1], c.t[2], c.yaw, c.pitch, c.dist, c.roll, Math.log(c.mm), Math.log(c.N), c.ev];
  const unpack = (v, c) => ({ ...c, t: [v[0], v[1], v[2]], yaw: v[3], pitch: v[4], dist: Math.max(0, v[5]), roll: v[6], mm: Math.exp(v[7]), N: Math.exp(v[8]), ev: v[9] });
  function snap() { cur = { ...goal, t: [...goal.t] }; vel = new Array(10).fill(0); focusD = null; focusV = 0; }
  function spring(x, v, target, dt) {
    const e = Math.exp(-OMEGA * dt), d = x - target, k = (v + OMEGA * d) * dt;
    return [target + (d + k) * e, (v - OMEGA * k) * e];
  }
  /** The focus distance the lens is asked for: the manual one, or the aircraft (outside, when the eye is in it). */
  const focusWanted = (c, cam) => (c.focus > 0 ? c.focus : cam.inside || cam.acDepth < 2.5 ? Infinity : cam.acDepth);

  // ---- the page's three hooks ----
  /** The flight state as drawn: the photo pose while one is set and photo mode is on, else `fs` untouched. */
  function posed(fs) {
    if (!active || !pose) return fs;
    const t = S.time - poseT0, v = (pose.kias ?? 100) * 0.5144, h = pose.hdg * RAD, rpm = pose.rpm ?? 2400;
    const posW = [pose.x + Math.sin(h) * v * t, pose.y, pose.z - Math.cos(h) * v * t];
    const bodyToW = attitude(pose.hdg, pose.pitch ?? 0, pose.bank ?? 0), e = host.model.eye;
    const eyeW = [0, 1, 2].map((i) => posW[i] + bodyToW[i * 3] * e[0] + bodyToW[i * 3 + 1] * e[1] + bodyToW[i * 3 + 2] * e[2]);
    return { ...fs, posW, bodyToW, eyeW, rpm, propAngle: (t * rpm / 60 * 2 * Math.PI) % (2 * Math.PI), kias: pose.kias ?? 100, heading: pose.hdg, pitch: pose.pitch ?? 0, roll: pose.bank ?? 0,
      agl: host.groundAt ? pose.y - host.groundAt(posW[0], posW[2]) : fs.agl, onGround: false, flaps: 0, flapL: 0, flapR: 0, aileron: 0, aileronL: 0, aileronR: 0, elevator: 0, rudder: 0, photoPose: true };
  }
  /** The camera for this frame ({ eye, dir, up, fov, near }), or null when photo mode is off. Also sets the lens and EV. */
  function camera(fs) {
    lastFs = fs;
    if (!active || !cur) return null;
    const cam = lastCam = evaluate(cur, fs);
    const want = focusWanted(cur, cam);
    if (focusD === null || S.stopped) focusD = Number.isFinite(want) ? 1 / want : 0;
    cam.focus = focusD > 1e-5 ? 1 / focusD : Infinity;
    S.ev = base.ev + cur.ev;
    host.post?.()?.setDof(cur.dof ? { focalMm: cur.mm, N: cur.N, focus: cam.focus, sensorH: sensorHeight(aspect()), near: cam.near, hex: !!cur.hex, debug, maxFrac } : null);
    return cam;
  }
  /** One displayed frame: held keys move the goal, everything eases toward it. */
  function frame(dt) {
    if (!active || !goal || !(dt > 0)) return;
    if (held.size && lastCam) drive(dt);
    const g = pack(goal), c = pack(cur);
    for (let i = 0; i < g.length; i++) [c[i], vel[i]] = spring(c[i], vel[i], g[i], dt);
    cur = unpack(c, goal);
    if (lastCam) {
      const want = focusWanted(cur, lastCam), target = Number.isFinite(want) ? 1 / want : 0;
      [focusD, focusV] = spring(focusD ?? target, focusV, target, dt);
    }
    hudLine();
  }

  // ---- moves (all on the goal) ----
  const flying = () => !!host.flight?.fly && !host.flight.fly.paused;
  const moveBy = (w) => { const fr = frameOf(goal.a, lastFs), d = into(fr, w); goal.t = goal.t.map((x, i) => x + d[i]); };
  function drive(dt) {
    const k = held.has("ShiftLeft") || held.has("ShiftRight") ? 6 : 1, cam = lastCam, free = goal.dist < 0.01;
    const speed = (free ? 14 : Math.max(goal.dist, 2) * 0.6) * k * dt, ax = (a, b) => (held.has(a) ? 1 : 0) - (held.has(b) ? 1 : 0);
    const x = ax("KeyD", "KeyA") + ax("ArrowRight", "ArrowLeft"), y = ax("KeyE", "KeyQ") + ax("ArrowUp", "ArrowDown"), z = ax("KeyW", "KeyS");
    if (x) moveBy(v3.scale(cam.right, x * speed));
    if (y) moveBy(v3.scale(free ? [0, 1, 0] : cam.up0, y * speed));
    if (z) { if (free) moveBy(v3.scale(cam.dir, z * speed)); else goal.dist = clamp(goal.dist * Math.exp(-z * 1.2 * k * dt), [0.5, LIMIT.dist[1]]); }
    const ro = ax("BracketRight", "BracketLeft"); if (ro) goal.roll += ro * 25 * k * dt;
    const zm = ax("KeyX", "KeyZ"); if (zm) goal.mm = clamp(goal.mm * 2 ** (zm * 1.2 * dt), LIMIT.mm);
    const fo = ax("Quote", "Semicolon");
    if (fo) { const now = goal.focus > 0 ? goal.focus : Number.isFinite(cam.focus) ? cam.focus : 2000; goal.focus = Math.min(20000, Math.max(0.3, now * 2 ** (fo * 1.5 * dt))); }
  }
  /** Detach to a free camera where it is (world anchor), or back to orbiting the aircraft from where it is. */
  function detach(on = goal.a !== "w") {
    if (!lastFs || !cur) return;
    const cam = evaluate(cur, lastFs), rest = { roll: cur.roll, mm: cur.mm, N: cur.N, focus: goal.focus, ev: cur.ev, dof: goal.dof, hex: goal.hex };
    if (on) { goal = tidy(stateFrom("w", cam.eye, cam.dir, 0, lastFs, rest)); snap(); return; }
    // Back: orbit the aircraft from here. The view eases from where it points now to the aircraft.
    const to = v3.sub(lastFs.posW, cam.eye), d = Math.max(2, v3.len(to));
    goal = tidy({ ...stateFrom("p", cam.eye, v3.norm(to), d, lastFs, rest), t: [0, 0, 0] });
    if (S.stopped) return snap();
    cur = tidy(stateFrom("p", cam.eye, cam.dir, d, lastFs, rest)); vel = new Array(10).fill(0);
    goal.yaw = cur.yaw + ((goal.yaw - cur.yaw + 540) % 360) - 180;
  }

  function applySun(s) {
    if (s && !sunFromUrl) { S.sunAz = s.az; S.sunEl = s.el; S.sunTime = s.t; }
    else if (!s) { S.sunAz = base.sunAz; S.sunEl = base.sunEl; S.sunTime = base.sunTime; }
  }
  function shot(name) {
    const p = SHOTS[name];
    if (!p) return false;
    shotName = name; active = true;
    applySun(p.sun ?? null);
    S.cam = p.cam ?? base.cam;
    pose = p.pose ? { ...p.pose } : null; poseT0 = S.time;
    goal = tidy(presetCamera(p.camera, lastFs ?? host.flight.state()));
    snap(); host.cut?.(); hudLine(true);
    return true;
  }
  function on(v = true) {
    if (v === active) return;
    if (v) {
      active = true;
      if (!goal) { shotName = null; goal = tidy(presetCamera(SHOTS[S.cam === "cockpit" ? "cockpit" : "approach"].camera, lastFs ?? host.flight.state())); snap(); }
    } else {
      active = false; held.clear();
      S.ev = base.ev; S.cam = base.cam; applySun(null); host.post?.()?.setDof(null);
    }
    host.cut?.(); hudLine(true);
  }

  // ---- HUD line ----
  function hudLine(force = false) {
    const doc = globalThis.document;
    if (!doc) return;
    const now = performance.now();
    if (!force && now - hudAt < 125) return;
    hudAt = now;
    if (!hudEl) {
      hudEl = doc.createElement("div"); hudEl.id = "photo-hud";
      hudEl.style.cssText = "position:fixed;left:8px;top:6px;font:11px ui-monospace,monospace;color:#cdd;opacity:0.85;white-space:pre;pointer-events:none;text-shadow:0 0 3px #000";
      doc.body.appendChild(hudEl);
    }
    let text = "";
    if (active && hud && cur) {
      const f = lastCam?.focus, fo = f === undefined ? "" : Number.isFinite(f) ? (f < 100 ? f.toFixed(1) : f.toFixed(0)) + " m" : "inf";
      text = `PHOTO${shotName ? " " + shotName : ""}  ${cur.mm.toFixed(0)} mm  f/${cur.N.toFixed(1)}${goal.dof ? "" : " (dof off)"}  focus ${fo}${goal.focus > 0 ? "" : " AF"}  EV ${(cur.ev >= 0 ? "+" : "") + cur.ev.toFixed(1)}`
        + `  roll ${cur.roll.toFixed(0)}  ${goal.a === "w" ? "free" : goal.dist < 0.01 ? "on board" : "orbit " + cur.dist.toFixed(1) + " m"}${pose ? "  POSED (not flown)" : ""}\n`
        + (flying() ? "V exit  drag orbit  shift-drag pan  wheel dolly  shift-wheel lens  click focus  (keys fly the aircraft; P pauses for the photo keys)"
          : "V exit  drag orbit  shift-drag pan  wheel dolly  WASD QE move  Z X lens  , . aperture  - = EV  [ ] roll  \\ level  click focus  ; ' focus  G autofocus  F dof  B bokeh  T free  1-4 shots  0 reset  Enter save  L link  H hud");
    }
    if (hudEl.textContent !== text) hudEl.textContent = text;
    const st = doc.getElementById("status"); if (st) st.style.visibility = active && !hud ? "hidden" : "";
  }

  // ---- keys and mouse (capture phase: taken before the page's flying keys and mouse look when they are ours) ----
  const HOLD = new Set(["KeyW", "KeyA", "KeyS", "KeyD", "KeyQ", "KeyE", "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "BracketLeft", "BracketRight", "KeyZ", "KeyX", "Semicolon", "Quote", "ShiftLeft", "ShiftRight"]);
  const PASS = new Set(["KeyP", "Space"]);
  const TAP = {
    Comma() { goal.N = STOPS[Math.max(0, STOPS.findIndex((s) => s >= goal.N - 0.01) - 1)]; },
    Period() { goal.N = STOPS[Math.min(STOPS.length - 1, STOPS.findIndex((s) => s >= goal.N - 0.01) + 1)]; },
    Minus() { goal.ev = clamp(Math.round((goal.ev - 1 / 3) * 3) / 3, LIMIT.ev); },
    Equal() { goal.ev = clamp(Math.round((goal.ev + 1 / 3) * 3) / 3, LIMIT.ev); },
    Backslash() { goal.roll = 0; },
    KeyG() { goal.focus = 0; },
    KeyF() { goal.dof = goal.dof ? 0 : 1; cur.dof = goal.dof; },
    KeyB() { goal.hex = goal.hex ? 0 : 1; cur.hex = goal.hex; },
    KeyT() { detach(); },
    Digit1() { shot("approach"); }, Digit2() { shot("cockpit"); }, Digit3() { shot("reservoir"); }, Digit4() { shot("above"); },
    Digit0() { if (shotName) shot(shotName); else { goal = null; active = false; on(true); } },
    Enter() { api.download(); },
    KeyL() { const u = api.url(); try { history.replaceState(null, "", u); navigator.clipboard?.writeText(u).catch(() => {}); } catch { /* not a page */ } },
    KeyH() { hud = !hud; },
  };
  function keydown(e) {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.code === "KeyV" && !e.shiftKey) { e.preventDefault(); e.stopImmediatePropagation(); if (!e.repeat) on(!active); return; }
    if (!active) return;
    if (!host.flight?.fly && e.code === "KeyP") { e.preventDefault(); if (!e.repeat) S.playing = !S.playing; return; }
    if (flying() || PASS.has(e.code)) return;   // the sim is running: the keys are the pilot's
    e.stopImmediatePropagation();
    if (HOLD.has(e.code)) { held.add(e.code); e.preventDefault(); return; }
    const tap = TAP[e.code];
    if (tap) { e.preventDefault(); if (!e.repeat || e.code === "Minus" || e.code === "Equal") { tap(); if (S.stopped) snap(); hudLine(true); } }
  }
  function keyup(e) { held.delete(e.code); }
  let drag = null, clicks = 0;   // clicks: a double-click (autofocus) cancels its own two clicks' focus picks
  const mine = (e) => active && e.target === canvas;
  function pointerdown(e) {
    if (!mine(e) || e.button !== 0) return;
    e.stopPropagation();
    drag = { x: e.clientX, y: e.clientY, x0: e.clientX, y0: e.clientY, moved: 0 };
    canvas.setPointerCapture?.(e.pointerId);
  }
  function pointermove(e) {
    if (!drag || !active) return;
    e.stopPropagation();
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    drag.x = e.clientX; drag.y = e.clientY; drag.moved = Math.max(drag.moved, Math.hypot(e.clientX - drag.x0, e.clientY - drag.y0));
    if (drag.moved < 4 || !lastCam) return;
    if (e.shiftKey) {
      // Pan: the point under the pointer follows it, at the orbit distance.
      const mpp = 2 * Math.max(goal.dist, 4) * Math.tan(lastCam.fov / 2) / Math.max(200, canvas.clientHeight);
      moveBy(v3.add(v3.scale(lastCam.right, -dx * mpp), v3.scale(lastCam.up0, dy * mpp)));
    } else {
      // Degrees per pixel: a drag across the view is about a third of a turn at a normal lens, less at a long one.
      // Orbiting, the camera goes round the way the drag pulls the subject; on board or free, it looks where the drag goes.
      const k = 0.25 * 1280 / Math.max(320, canvas.clientWidth) * Math.min(1, 40 / goal.mm);
      goal.yaw += dx * k; goal.pitch = clamp(goal.pitch - dy * k, LIMIT.pitch);
    }
    if (S.stopped) snap();
  }
  function pointerup(e) {
    if (!drag) return;
    e.stopPropagation();
    const click = drag.moved < 4; drag = null;
    if (click && active) { const r = canvas.getBoundingClientRect(), n = ++clicks; api.focusAt((e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height, () => n === clicks); }
  }
  function wheel(e) {
    if (!mine(e)) return;
    e.preventDefault(); e.stopPropagation();
    const k = Math.exp(Math.max(-200, Math.min(200, e.deltaY)) * 0.0015);
    if (e.shiftKey || e.ctrlKey) goal.mm = clamp(goal.mm / k, LIMIT.mm);
    else if (goal.dist < 0.01) { if (lastCam) moveBy(v3.scale(lastCam.dir, -Math.sign(e.deltaY) * 3)); }
    else goal.dist = clamp(goal.dist * k, [0.5, LIMIT.dist[1]]);
    if (S.stopped) snap();
  }
  if (globalThis.addEventListener && globalThis.document) {
    addEventListener("keydown", keydown, true); addEventListener("keyup", keyup, true); addEventListener("blur", () => held.clear());
    addEventListener("pointerdown", pointerdown, true); addEventListener("pointermove", pointermove, true);
    addEventListener("pointerup", pointerup, true); addEventListener("pointercancel", () => { drag = null; }, true);
    addEventListener("wheel", wheel, { capture: true, passive: false });
    addEventListener("dblclick", (e) => { if (mine(e)) { e.stopPropagation(); clicks++; goal.focus = 0; if (S.stopped) snap(); hudLine(true); } }, true);
  }

  // ---- hero.photo ----
  const api = {
    SHOTS,
    get active() { return active; },
    /** Photo mode on or off (V). Off puts the page's own camera, sun and exposure back, and the real flight on screen. */
    on, toggle() { on(!active); },
    /** The camera state being eased toward (see the head of photo.js), a copy. */
    get() { return goal ? { ...goal, t: [...goal.t] } : null; },
    /** Change any of the state's fields; turns photo mode on. It eases unless `cut`, or the page is stopped. */
    set(o, { cut = false } = {}) {
      if (!active) on(true);
      const next = tidy({ ...goal, ...o, t: o.t ? [...o.t] : goal.t });
      if (next.a !== goal.a) cut = true;
      else if (o.yaw !== undefined && !cut && !S.stopped) next.yaw = cur.yaw + ((next.yaw - cur.yaw + 540) % 360) - 180;   // the short way round
      goal = next; cur.dof = goal.dof; cur.hex = goal.hex;
      if (cut || S.stopped) { snap(); if (cut) host.cut?.(); }
      hudLine(true);
      return api.get();
    },
    /** A named preset: placement, time and camera. */
    shot, get shotName() { return shotName; },
    /** The photo pose: null (the real flight), or { x, y, z (W, metres), hdg, pitch, bank (degrees), kias, rpm }. Not physics. */
    pose(p) { if (p !== undefined) { pose = p ? { ...(pose ?? { pitch: 0, bank: 0, kias: 100 }), ...p } : null; poseT0 = S.time; host.cut?.(); } return pose ? { ...pose } : null; },
    /** Free camera where it stands (true), back to the aircraft (false), or toggle. */
    detach,
    encode: () => (goal ? encodeState(goal) : null),
    decode: decodeState,
    /** The URL query that reproduces this shot: the preset (for its placement and time), the camera, and a changed pose. */
    query() {
      if (!goal) return "";
      const q = [];
      if (shotName) q.push("shot=" + shotName); else q.push("photo=1", "cam=" + S.cam);
      q.push("pc=" + encodeState(goal));
      if (pose && (!shotName || encodePose(pose) !== encodePose(SHOTS[shotName].pose ?? {}))) q.push("pp=" + encodePose(pose));
      return q.join("&");
    },
    url() { const u = new URL(globalThis.location.href); u.search = "?" + api.query(); return u.href; },
    /** Focus on what is under output uv (0..1 from the top left) in the last frame; resolves to the distance in metres. */
    async focusAt(u, v, still = () => true) {
      const dof = host.post?.()?.dof;
      if (!active || !lastCam || !dof) return null;
      const z = await dof.pick(u, v, lastCam.near);
      if (z === null || !still()) return null;
      goal.focus = Number.isFinite(z) ? Math.max(0.3, z) : 20000;
      if (S.stopped) snap();
      hudLine(true);
      return z;
    },
    /** The lens and camera as last drawn: focal length, field of view, focus, hyperfocal distance (0.03 mm), eye, direction. */
    info() {
      if (!cur || !lastCam) return null;
      const f = cur.mm / 1000;
      return { active, shot: shotName, mm: cur.mm, fovY: lastCam.fov / RAD, N: cur.N, focus: lastCam.focus, autofocus: !(goal.focus > 0), ev: cur.ev, hyperfocal: f * f / (cur.N * 0.00003) + f,
        eye: lastCam.eye, dir: lastCam.dir, acDepth: lastCam.acDepth, posed: !!pose, dof: !!goal.dof };
    },
    /** The frame as a PNG data URL at the output resolution. The canvas holds only the image: the HUD lines are DOM, never in it. */
    save() { host.render(); return canvas.toDataURL("image/png"); },
    download(name) {
      const a = document.createElement("a");
      a.href = api.save(); a.download = name ?? `gradsim-${shotName ?? "photo"}-${new Date().toISOString().replace(/[:.]/g, "-")}.png`; a.click();
    },
    /** Debug view of the depth-of-field pass: 0 none, 1 the circle of confusion (red near, blue far), 2 far field, 3 near field. */
    debug(v) { debug = v; },
    keys: "V photo mode | drag orbit, shift-drag pan, wheel dolly, shift-wheel focal length, click focus, double-click autofocus | (sim paused or not flying:) WASD QE arrows move, Z X focal length, , . aperture, - = EV, [ ] roll, \\ level, ; ' focus near/far, G autofocus, F dof, B bokeh shape, T free camera, 1-4 shots, 0 reset, Enter save PNG, L copy link, H hud",
  };

  // ---- from the URL ----
  if (Q.has("shot") && SHOTS[Q.get("shot")]) shot(Q.get("shot"));
  else if (Q.get("photo") === "1" || Q.has("pc")) on(true);
  if (active) {
    const pc = Q.has("pc") ? decodeState(Q.get("pc")) : null;
    if (pc) { goal = tidy(pc); snap(); }
    const pp = Q.has("pp") ? decodePose(Q.get("pp")) : null;
    if (pp) pose = { ...(pose ?? {}), ...pp };
    // Single fields over the preset: mm, fn (f-number), focus (m, 0 = autofocus), dof, hex, pev (exposure compensation).
    for (const [k, q] of Object.entries({ mm: "mm", N: "fn", focus: "focus", dof: "dof", hex: "hex", ev: "pev" })) if (Q.has(q)) { goal = tidy({ ...goal, [k]: Number(Q.get(q)) }); snap(); }
  }
  return { pose: posed, camera, frame, api };
}
