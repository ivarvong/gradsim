// The hero prototype, flyable: the browser's side of fly-sim.js. Keys (the flight page's table and key timing), the
// sim at its own fixed step decoupled from the display's frames (rendered between the last two ticks), a smooth chase
// camera and a cockpit camera with a mouse look, the HUD line in #status, frame pacing and an unattended approach.
//
// createFly wraps data/aircraft.js createFlight's answer: with flying off (loop=0 without fly=1, or fly=0) step() and
// state() are the flight's own, untouched, so stills and the capture interface are what they were.
import { pressFor, isHoldKey, holdPairs } from "../../keys.js";
import { createKeyTimeline, keyEvent, advanceKeys, settleKeys, clearKeys, tickTime } from "../../keytime.js";
import { GEAR_BODY } from "../../aircraft/c172-geometry.js";
import { createFlySim } from "./fly-sim.js";

const RAD = Math.PI / 180;
const norm = (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const mixv = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const wrapPi = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const quant = (a, p) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(s.length * p))]; };
const r2 = (x) => Math.round(x * 100) / 100;

/** The chase camera's heading follows the aircraft's as a critically damped spring of this natural frequency, rad/s. CHOSEN. */
const CHASE_OMEGA = 3.5;
/** Keys of this page's own, taken before the flight page's table: H (there: carburettor heat) is the HUD line; P (there: replay) pauses, as Space does. */
const OWN = { KeyH: "hud", KeyP: "pause", Space: "pause", KeyR: "reset", KeyC: "view", KeyQ: "autopilot" };

/**
 * `flight`: createFlight's answer. `Q`: the page's URLSearchParams. Flying is on with fly=1, and by default when the
 * page runs its frame loop (not loop=0); fly=0 turns it off. It starts paused (Space or P) unless fly=1 asked for it.
 * Returns the flight with step() and state() through the pilot when flying, and `fly` (null when off): see attach.
 */
export function createFly(flight, Q) {
  const on = Q.get("fly") === "1" || (Q.get("fly") !== "0" && Q.get("loop") !== "0");
  if (!on || !flight.core) return { ...flight, fly: null };
  const sim = createFlySim(flight), hz = sim.hz, line = createKeyTimeline(), pressed = new Set(), none = new Set();
  const fly = { sim, paused: Q.get("fly") !== "1", hud: Q.get("hud") !== "0", look: { yaw: 0, pitch: 0 } };
  let acc = 0, lastNow = null, host = null;
  /**
   * The pilot's state as it is DRAWN. The core flies over its own baked tile; the renderer draws its own height field
   * (terrain.js makeGroundAt: a coarser grid plus a residual in 0.1 m steps), and the two differ by a step here and
   * there (MEASURED at rest on HPN 16: drawn 0.100 m above the core's). Near the ground the aircraft is drawn raised by
   * that difference (all of it below LIFT.full metres of the core's height above ground, none above LIFT.none), so the
   * wheels stand on the pavement that is drawn. A presentation's correction: nothing the core flies or reports changes.
   */
  const LIFT = { full: 3, none: 30 };
  function drawnState() {
    const st = sim.state();
    if (!host?.groundAt) return st;
    const k = Math.min(1, Math.max(0, (LIFT.none - st.agl) / (LIFT.none - LIFT.full)));
    if (k <= 0) return st;
    const lift = k * (host.groundAt(st.posW[0], st.posW[2]) - flight.world.tile.ground(st.lat, st.lon).height);
    st.posW = [st.posW[0], st.posW[1] + lift, st.posW[2]]; st.eyeW = [st.eyeW[0], st.eyeW[1] + lift, st.eyeW[2]]; st.lift = lift;
    return st;
  }
  let A = drawnState(), B = A, shown = A;
  // Chase heading (rad, about W's up, from the level nose) and its rate.
  const headingOf = (st) => Math.atan2(st.bodyToW[0], -st.bodyToW[6]);
  let chase = { yaw: headingOf(A), rate: 0 };

  // ---- pacing and the per-frame record ----
  const pace = { raf: [], cpu: [], sim: [], t0: 0, frameStart: 0, simMs: 0 };
  let run = null;   // an autofly in progress

  /** The state drawn: between the last two ticks, by how far the display's clock is into the next one. */
  function blend() {
    const a = Math.min(1, Math.max(0, acc * hz));
    if (A === B || a >= 1) return B;
    const m = new Float32Array(9);
    for (let i = 0; i < 9; i++) m[i] = A.bodyToW[i] + (B.bodyToW[i] - A.bodyToW[i]) * a;
    // Orthonormal again: columns are the nose, up and the right wing.
    const f = norm([m[0], m[3], m[6]]), r = norm(cross(f, [m[1], m[4], m[7]])), u = cross(r, f);
    for (let i = 0; i < 3; i++) { m[i * 3] = f[i]; m[i * 3 + 1] = u[i]; m[i * 3 + 2] = r[i]; }
    return { ...B, posW: mixv(A.posW, B.posW, a), eyeW: mixv(A.eyeW, B.eyeW, a), bodyToW: m };
  }

  /** Fly `n` ticks whose keys are those of the page's clock from `from` to `to` (keytime.js), keeping the last two states. */
  function ticks(n, from, to) {
    for (let k = 0; k < n; k++) {
      const down = from === null ? none : advanceKeys(line, tickTime(k, n, from, to));
      if (k === n - 1) A = n === 1 ? B : drawnState();
      if (!sim.tick(down)) { A = B = drawnState(); return false; }
    }
    if (n > 0) B = drawnState();
    return true;
  }

  function reset() {
    sim.reset(); acc = 0; A = B = shown = drawnState(); chase = { yaw: headingOf(A), rate: 0 }; fly.look.yaw = fly.look.pitch = 0;
    pace.raf.length = pace.cpu.length = pace.sim.length = 0; lastNow = null;
    host?.cut();
  }

  /** One displayed frame at the display's time `now` (requestAnimationFrame's): the sim caught up to it, the cameras eased. */
  function frame(now) {
    pace.frameStart = performance.now();
    const from = lastNow ?? now, real = (now - from) / 1000, dt = Math.min(real, 0.1);
    if (lastNow !== null && !fly.paused) { pace.raf.push(real * 1000); if (run) run.total.push(r2(real * 1000)); }
    lastNow = now;
    if (fly.paused) settleKeys(line);
    else {
      acc += dt;
      const n = Math.floor(acc * hz + 1e-6);
      acc -= n / hz;
      ticks(n, from, now);
      if (host) host.S.time += dt;
    }
    pace.simMs = performance.now() - pace.frameStart;
    shown = blend();
    // The chase camera's heading: a critically damped spring to the aircraft's (exact step, any frame length).
    if (dt > 0) {
      const w = CHASE_OMEGA, e = Math.exp(-w * dt), d = wrapPi(chase.yaw - headingOf(shown)), k = (chase.rate + w * d) * dt;
      chase.yaw = headingOf(shown) + (d + k) * e; chase.rate = (chase.rate - w * k) * e;
    }
    if (run) run.step();
  }

  /** After the frame is drawn: its main-thread time, and the HUD line. */
  function drawn() {
    const cpu = performance.now() - pace.frameStart;
    if (!fly.paused && lastNow !== null) { pace.cpu.push(cpu); pace.sim.push(pace.simMs); if (run) run.cpu.push(r2(cpu)); }
    hudLine();
  }

  let hudAt = 0, hudText = null;
  function hudLine(force = false) {
    const el = globalThis.document?.getElementById("status");
    if (!el) return;
    const now = performance.now();
    if (!force && now - hudAt < 125) return;
    hudAt = now;
    let text = "";
    if (fly.hud) {
      const last = pace.raf.slice(-60), ms = quant(last, 0.5) ?? 0, cpu = quant(pace.cpu.slice(-60), 0.5) ?? 0;
      const vs = shown.verticalSpeed / 0.00508, st = shown.status === "Flying" ? "" : `  ${String(shown.status).toUpperCase()} (R: reset)`;
      text = `${shown.kias.toFixed(0).padStart(3)} KIAS  AGL ${Math.max(0, (shown.agl - GEAR_BODY.main[2]) / 0.3048).toFixed(0).padStart(4)} ft  VS ${(vs >= 0 ? "+" : "") + (Math.round(vs / 10) * 10)} fpm  `
        + `THR ${(sim.input.throttle * 100).toFixed(0)}%  FLAPS ${[0, 10, 20, 30][sim.cab.flaps]}  TRIM ${(sim.input.trim * 100).toFixed(0)}  `
        + `${ms ? (1000 / ms).toFixed(0) : "--"} fps ${ms.toFixed(1)} ms (cpu ${cpu.toFixed(1)})`
        + (sim.auto.on ? `  AP ${sim.auto.phase.toUpperCase()}` : "") + (sim.parking ? "  PARK BRAKE" : shown.brakes > 0 ? "  BRAKES" : "") + (sim.assistOn ? "" : "  RUDDER YOURS")
        + (fly.paused ? "  PAUSED (Space)" : "") + st + (host?.gpu.errors.length ? `  gpu err ${host.gpu.errors.length}` : "");
    }
    if (text !== hudText || el.textContent !== text) el.textContent = hudText = text;
  }

  // ---- keys: the flight page's handler (flight-page.js keydown/keyup), with this page's own few first ----
  const stamp = (e) => { const now = performance.now(); return e.timeStamp > 0 && e.timeStamp < now ? e.timeStamp : now; };
  const drop = () => { pressed.clear(); clearKeys(line); };
  const ACTIONS = {
    hud() { fly.hud = !fly.hud; },
    pause() { fly.paused = !fly.paused; lastNow = null; },
    reset() { reset(); },
    view() { if (host) { host.hero.camera(host.S.cam === "cockpit" ? "chase" : "cockpit"); fly.look.yaw = fly.look.pitch = 0; } },
    autopilot() { sim.engage(!sim.auto.on); },
  };
  function keydown(e) {
    if (e.metaKey) drop();
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const own = OWN[e.code];
    if (own && !(e.shiftKey && e.code !== "Space")) { e.preventDefault(); if (!e.repeat) { ACTIONS[own](); hudLine(true); } return; }
    if (isHoldKey(e.code, e.shiftKey, "c172")) {
      if (!e.repeat && !pressed.has(e.code)) for (const [name, dir] of holdPairs(e.code, "c172")) if (name === "trim") sim.trimTap(dir);
      if (!pressed.has(e.code)) { pressed.add(e.code); keyEvent(line, e.code, true, stamp(e)); }
      e.preventDefault(); return;
    }
    const k = pressFor(e.code, e.shiftKey, "c172");
    if (!k || (e.repeat && !k.repeat)) return;
    if (sim.press(k.act, k.arg)) { e.preventDefault(); hudLine(true); }
  }
  function keyup(e) {
    if (e.code === "MetaLeft" || e.code === "MetaRight") return drop();
    if (pressed.delete(e.code)) keyEvent(line, e.code, false, stamp(e));
  }
  if (globalThis.addEventListener && globalThis.document) {
    addEventListener("keydown", keydown); addEventListener("keyup", keyup); addEventListener("blur", drop);
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") { drop(); lastNow = null; } });
  }

  /** The camera `name` for the state drawn, or null for the page's own (the orbit camera). */
  function camera(name, CAMERAS, eyeB) {
    const st = shown, Bm = st.bodyToW, P = st.posW, col = (k) => [Bm[k], Bm[3 + k], Bm[6 + k]];
    const fwd = norm(col(0)), up = norm(col(1));
    if (name === "cockpit") {
      const c = CAMERAS.cockpit, e = eyeB, eye = [0, 1, 2].map((i) => P[i] + Bm[i * 3] * e[0] + Bm[i * 3 + 1] * e[1] + Bm[i * 3 + 2] * e[2]);
      const right = norm(cross(fwd, up)), pitch = (c.pitch + fly.look.pitch) * RAD, yaw = (c.yaw + fly.look.yaw) * RAD;
      // Yaw about the airframe's up, then pitch: a head turning on a level neck.
      const level = [0, 1, 2].map((i) => fwd[i] * Math.cos(yaw) + right[i] * Math.sin(yaw));
      const dir = norm([0, 1, 2].map((i) => level[i] * Math.cos(pitch) + up[i] * Math.sin(pitch)));
      return { eye, dir, up, fov: c.fov * RAD, near: 0.08 };
    }
    if (name !== "chase") return null;
    const c = CAMERAS.chase, y = chase.yaw + fly.look.yaw * RAD, hf = [Math.sin(y), 0, -Math.cos(y)], hr = [-hf[2], 0, hf[0]];
    const at = (a, r, u) => [P[0] + hf[0] * a + hr[0] * r, P[1] + u, P[2] + hf[2] * a + hr[2] * r];
    const eye = at(-c.back, c.right, c.up + Math.max(0, fly.look.pitch) * 0.15), target = at(c.ahead, c.lright, c.lup);
    // Never under the ground it stands over.
    if (host?.groundAt) eye[1] = Math.max(eye[1], host.groundAt(eye[0], eye[2]) + 0.6);
    return { eye, dir: norm([target[0] - eye[0], target[1] - eye[1], target[2] - eye[2]]), up: [0, 1, 0], fov: c.fov * RAD, near: 0.3 };
  }

  /** rAF intervals (ms) over the flight so far: a dropped frame is an interval of 1.5 or more of the median. */
  function pacing() {
    const d = pace.raf, median = quant(d, 0.5);
    let dropped = 0, missed = 0;
    for (const x of d) if (x > 1.5 * median) { dropped++; missed += Math.max(1, Math.round(x / median) - 1); }
    return { n: d.length, median: median === null ? null : r2(median), p95: r2(quant(d, 0.95) ?? 0), p99: r2(quant(d, 0.99) ?? 0), max: r2(d.length ? Math.max(...d) : 0), dropped, missedVsyncs: missed,
      cpu: { median: r2(quant(pace.cpu, 0.5) ?? 0), p95: r2(quant(pace.cpu, 0.95) ?? 0), max: r2(pace.cpu.length ? Math.max(...pace.cpu) : 0) }, simMedian: r2(quant(pace.sim, 0.5) ?? 0) };
  }

  /**
   * Fly the approach hands-free from the two-mile start (reset first unless opts.reset === false) for at most
   * `seconds`, or until the aircraft has stopped after touchdown (opts.stop !== false) or the flight is over. Resolves to
   * the per-frame times (rAF interval and main-thread milliseconds), the GPU's per-pass breakdown from the page's
   * profiler, the pacing, and how the landing went. opts.at: { name: seconds | "flare" | "touchdown" | "rollout" | "stopped" }
   * asks for stills (PNG data URLs in `stills`), taken as the canvas is drawn.
   */
  function autofly(seconds = 150, opts = {}) {
    if (!host) return Promise.reject(new Error("the page has not attached the pilot yet"));
    if (opts.reset !== false) reset();
    if (opts.cam) host.hero.camera(opts.cam);
    sim.engage(true); fly.paused = false; lastNow = null;
    host.hero.start();
    return new Promise((resolve) => {
      const want = Object.entries(opts.at ?? {}), passes = {}, t0 = B.t;
      const done = () => {
        const r = run; run = null;
        const ps = Object.fromEntries(Object.entries(passes).map(([k, v]) => [k, { median: quant(v, 0.5), p95: quant(v, 0.95), max: Math.max(...v), n: v.length }]));
        resolve({ seconds: r2(B.t - t0), frames: r.total.length, status: B.status, touchdown: sim.events.touchdown, stopped: sim.events.stopped,
          res: [host.canvas.width, host.canvas.height], pacing: pacing(), total: r.total, cpu: r.cpu, passes: ps, gpuPassSumMedian: Object.values(ps).reduce((s, p) => s + p.median, 0),
          gpuSamples: r.gpuSamples, stills: r.stills, errors: host.gpu.errors.length, adapter: host.gpu.info });
      };
      run = {
        total: [], cpu: [], stills: {}, shots: [], gpuSamples: 0,
        gpu(t) { this.gpuSamples++; for (const [k, v] of Object.entries(t)) (passes[k] ??= []).push(v); },
        step() {
          const t = B.t - t0, ph = sim.auto.phase, ev = sim.events;
          for (const w of want) {
            if (w.done) continue;
            const [name, when] = w;
            const hit = typeof when === "number" ? t >= when : when === "flare" ? ph === "flare" : when === "touchdown" ? !!ev.touchdown : when === "rollout" ? !!ev.touchdown && B.t > ev.touchdown.t + 3 : when === "stopped" ? !!ev.stopped : false;
            if (hit) { w.done = true; this.shots.push(name); }
          }
          if (t >= seconds || B.status !== "Flying" || (opts.stop !== false && ev.stopped && B.t > ev.stopped.t + 1)) this.over = true;
        },
        // Called after the frame is drawn, in the same task (the canvas still holds it).
        drawn() { for (const name of this.shots.splice(0)) this.stills[name] = host.canvas.toDataURL("image/png"); if (this.over) done(); },
      };
    });
  }

  /**
   * The page's side: `h` is { S, CAMERAS, model, hero (window.hero), canvas, gpu, groundAt }. Adds hero.fly, hero.pacing,
   * hero.autofly and hero.gearGap, the mouse look, and returns nothing.
   */
  function attach(h) {
    host = { ...h, cut() { h.hero.camera(h.S.cam); } };
    A = B = shown = drawnState();
    Object.assign(h.hero, { fly, pacing, autofly, gearGap });
    const cv = h.canvas;
    let drag = null;
    cv.addEventListener("pointerdown", (e) => { drag = { x: e.clientX, y: e.clientY, yaw: fly.look.yaw, pitch: fly.look.pitch }; cv.setPointerCapture?.(e.pointerId); });
    cv.addEventListener("pointermove", (e) => {
      if (!drag) return;
      const k = 0.2 * 1280 / Math.max(320, cv.clientWidth);   // degrees per pixel: a drag across the view is about a quarter turn
      fly.look.yaw = Math.max(-150, Math.min(150, drag.yaw + (e.clientX - drag.x) * k));
      fly.look.pitch = Math.max(-50, Math.min(60, drag.pitch - (e.clientY - drag.y) * k));
    });
    const up = () => { drag = null; };
    cv.addEventListener("pointerup", up); cv.addEventListener("pointercancel", up);
    cv.addEventListener("dblclick", () => { fly.look.yaw = fly.look.pitch = 0; });
    hudLine(true);
  }

  /**
   * The wheels against the ground that is drawn: each wheel's lowest point (the physics model's gear, in W) less the
   * renderer's own height function there (terrain.js makeGroundAt), metres; positive is above the ground. With the
   * core's own ground (the baked tile the core flies over) at the same places, for the difference between the two.
   */
  function gearGap() {
    const st = drawnState(), W = sim.wheelsW(st), names = ["mainLeft", "mainRight", "nose"], out = { onGround: st.onGround, groundSpeed: st.groundSpeed, coreAgl: st.agl, liftApplied: st.lift ?? 0, wheels: {} };
    W.forEach((w, i) => {
      const drawn = host.groundAt(w[0], w[2]);
      out.wheels[names[i]] = { y: w[1], drawnGround: drawn, gapToDrawn: w[1] - drawn, gapWithoutLift: w[1] - (st.lift ?? 0) - drawn };
    });
    const g = flight.world.tile.ground(st.lat, st.lon).height, d = host.groundAt(st.posW[0], st.posW[2]);
    out.coreGroundUnderCg = g; out.drawnGroundUnderCg = d; out.drawnMinusCore = d - g;
    return out;
  }

  Object.assign(fly, { frame, drawn, camera: (name, CAMERAS, eyeB) => camera(name, CAMERAS, eyeB), gpu(t) { run?.gpu(t); }, attach, reset, pacing, autofly, gearGap,
    after() { drawn(); run?.drawn(); } });
  return {
    ...flight, fly,
    /** The capture interface's fixed steps (hero.stepCapture, hero.bench) fly through the same pilot, with no keys. */
    step(dt) { acc += dt; const n = Math.floor(acc * hz + 1e-6); acc -= n / hz; ticks(n, null, null); shown = B; },
    state() { return shown; },
  };
}
