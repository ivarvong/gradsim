// The airplane's sound, synthesised: no samples, nothing downloaded. What each voice does is a pure function of what
// the aircraft is doing (the functions exported first, tested without a speaker); `createSound` builds the WebAudio
// graph and writes those numbers into it. The context is created on the first gesture and never on import: a phone
// that has not been touched does not pay for it, and iOS will not start it sooner anyway. Nothing here is read by the
// flight: the simulation and its replay are the same with the sound off.
//
// The voices, each from something the core computes:
//   engine      a four-cylinder direct-drive engine: two firings a revolution, as a harmonic series (the exhaust) with a
//               half-order component (uneven cylinders), brighter and louder with manifold pressure, and never quite
//               steady; the propeller's two blades beat at the same frequency as broadband noise
//   wind        broadband, rising with the square of airspeed and brighter with it; sideslip adds the rush past the
//               cabin's side
//   ground      the wheels on the surface: a low rumble with ground speed, rougher off the pavement, and the airframe
//               rattling with it
//   touchdown   a thump scaled by sink rate, and the tyres' chirp as they spin up, scaled by ground speed
//   flaps       the electric flap motor while the flaps travel
//   buffet      the airframe shaken by separated flow near the stall (the core's `buffet`), under the reed's horn
//   crash       an impact, when the flight ends on the ground
// Levels are CHOSEN by analysis (scripts/feel/audio.mjs renders the graph offline and measures level, spectrum and
// clipping); as of 12 December 2026 no person has listened to it.

/** A four-cylinder exhaust note: two pulses a revolution. Returns hertz and a gain in 0..0.3. */
export function propVoice(rpm) {
  const n = Math.max(0, Number(rpm) || 0);
  return { hz: (n / 60) * 2, gain: Math.min(0.3, (n / 2700) * 0.28) };
}

/** Wind, from indicated airspeed in knots. Quiet at the hold, present in the cruise. Gain in 0..0.22. */
export function windGain(iasKt) {
  const k = Math.max(0, Number(iasKt) || 0);
  return Math.min(0.22, (k / 100) ** 2 * 0.12);
}

/** A jet with no propeller rpm: noise from Mach, a little more in afterburner. Gain in 0..0.3. */
export function jetGain(mach, afterburner) {
  const m = Math.max(0, Number(mach) || 0);
  return Math.min(0.3, m * 0.07 + (afterburner ? 0.08 : 0));
}

/** The stall horn is on when the core's reed says so. */
export const hornOn = (stall) => !!stall;

const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

/**
 * The engine's voice from its speed and how hard it is working (`load` 0..1: manifold pressure over ambient, or the
 * throttle): the firing frequency, the exhaust's gain, the cut-off of the filter over its harmonics (a closed
 * throttle is a muffled engine, an open one barks), and the propeller's noise.
 */
export function engineVoice(rpm, load = 0.5) {
  const v = propVoice(rpm), l = clamp(Number(load) || 0, 0, 1), running = v.hz > 8;
  return { hz: v.hz, gain: running ? (0.09 + 0.19 * Math.min(1, rpm / 2700)) * (0.6 + 0.4 * l) : 0, cutoff: 380 + 1900 * l + 4 * v.hz, prop: running ? Math.min(0.12, 0.015 + (rpm / 2700) ** 2 * (0.05 + 0.07 * l)) : 0 };
}

/** The wind's second voice: the flow past the cabin's side in a slip. `betaDeg` sideslip, `iasKt`. Gain in 0..0.12. */
export function slipGain(betaDeg, iasKt) {
  const k = Math.max(0, Number(iasKt) || 0), b = Math.min(15, Math.abs(Number(betaDeg) || 0));
  return Math.min(0.12, (k / 100) ** 2 * b * 0.012);
}

/**
 * The wheels on the ground at `groundKt`: the rumble's gain (0..0.25) and its filter's cut-off, and the rattle's gain.
 * `paved` false is grass or dirt: louder, lower and rougher. Nothing at rest or in the air.
 */
export function groundVoice(onGround, groundKt, paved = true) {
  const k = Math.max(0, Number(groundKt) || 0);
  if (!onGround || k < 0.5) return { rumble: 0, cutoff: 60, rattle: 0 };
  const u = Math.min(1, k / 60), rough = paved ? 1 : 2.2;
  return { rumble: Math.min(0.25, 0.085 * rough * Math.sqrt(u)), cutoff: (paved ? 55 : 40) + 110 * u, rattle: Math.min(0.06, 0.016 * rough * u) };
}

/**
 * A touchdown: the thump's gain from the sink rate (ft/min; 100 is a greaser, 600 is firm, 1000 and more is hard) and
 * the chirp's from the ground speed the tyres spin up to (kt). Gains in 0..1 of each voice's own level.
 */
export function touchdownVoice(sinkFpm, groundKt) {
  const s = Math.max(0, Number(sinkFpm) || 0), k = Math.max(0, Number(groundKt) || 0);
  return { thump: clamp(0.12 + s / 700, 0.12, 1), chirp: k < 15 ? 0 : clamp((k - 15) / 45, 0, 1) * clamp(0.5 + s / 600, 0.5, 1) };
}

/** The buffet's gain (0..0.2) from the core's `buffet` (0 none .. 1 full). */
export const buffetGain = (buffet) => 0.2 * clamp(Number(buffet) || 0, 0, 1);

/** The master gain for a volume setting 0..1 (a square law: the slider's middle is a quarter of the power). */
export const masterGain = (volume, muted) => (muted ? 0 : clamp(Number(volume), 0, 1) ** 2);

const HZ_IDLE = 4;
// A filtered noise carries only its band's share of the noise's power: what each such voice is multiplied by so that
// the gain its function gives is about the level heard. MEASURED by scripts/feel/audio.py (levels in the lab notebook).
const TRIM = { wind: 2, slip: 4, rumble: 9, rattle: 3, buffet: 10, flap: 3, chirp: 5 };
// The exhaust's harmonics on the firing frequency (index 2 here, because the wave's fundamental is one revolution's
// worth: half the firing frequency, where the uneven cylinders show). CHOSEN: twenty firing orders falling as
// 1 / n^0.9 (an exhaust pulse is sharp, and small speakers carry nothing under 150 Hz: the note has to live in its
// harmonics), with the half orders between them at a fifth of that.
const EXHAUST = Array.from({ length: 41 }, (_, k) => (k === 0 ? 0 : k % 2 === 0 ? 1 / (k / 2) ** 0.9 : 0.22 / ((k + 1) / 2) ** 0.9));

/**
 * The sound. `opts.context`: an AudioContext to build in at once (an OfflineAudioContext, for analysis); without one
 * a real context is made on `resume` (a gesture). `opts.volume` 0..1 and `opts.muted`: the starting settings.
 * No allocation on the frame path but for the one-shot events.
 */
export function createSound(opts = {}) {
  let ctx = null, master = null, out = null, noiseBuf = null;
  let volume = opts.volume ?? 0.7, muted = opts.muted ?? false;
  const n = {};                      // the graph's nodes by name
  const events = [];                 // one-shot events as they were scheduled: { type, at (context time), ... }
  const state = { flap: null, flapUntil: 0, crashed: false, quiet: false };
  const set = (param, value, tau = 0.05) => param.setTargetAtTime(value, ctx.currentTime, tau);

  function build(context) {
    ctx = context;
    master = ctx.createGain(); master.gain.value = masterGain(volume, muted);
    // A limiter after the master: an impact over a loud engine does not clip.
    const limit = ctx.createDynamicsCompressor();
    limit.threshold.value = -8; limit.knee.value = 6; limit.ratio.value = 12; limit.attack.value = 0.003; limit.release.value = 0.15;
    master.connect(limit).connect(ctx.destination);
    out = master;
    const gain = (to = out, v = 0) => { const g = ctx.createGain(); g.gain.value = v; g.connect(to); return g; };
    const filter = (type, hz, q = 0.7) => { const f = ctx.createBiquadFilter(); f.type = type; f.frequency.value = hz; f.Q.value = q; return f; };
    // Two seconds of white noise from a fixed generator: the same buffer on every device.
    const len = Math.round(ctx.sampleRate * 2);
    noiseBuf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = noiseBuf.getChannelData(0);
    let x = 1;
    for (let i = 0; i < len; i++) { x = (x * 16807) % 2147483647; data[i] = x / 2147483647 * 2 - 1; }
    const noise = (offset = 0) => { const b = ctx.createBufferSource(); b.buffer = noiseBuf; b.loop = true; b.start(0, offset); return b; };

    // ---- Engine: the exhaust's harmonic series through a filter that opens with load, never quite steady ----
    const real = new Float32Array(EXHAUST.length), imag = Float32Array.from(EXHAUST);
    n.exhaust = ctx.createOscillator(); n.exhaust.setPeriodicWave(ctx.createPeriodicWave(real, imag)); n.exhaust.frequency.value = HZ_IDLE;
    n.exhaustFilter = filter("lowpass", 400, 0.9);
    n.exhaustGain = gain();
    n.exhaust.connect(n.exhaustFilter).connect(n.exhaustGain);
    // Roughness: slow noise moves the level a few per cent and the pitch a few cents, as no engine fires evenly.
    const wobble = noise(0.31), wobbleLp = filter("lowpass", 9, 0.5);
    n.wobbleLevel = ctx.createGain(); n.wobbleLevel.gain.value = 0; n.wobblePitch = ctx.createGain(); n.wobblePitch.gain.value = 0;
    wobble.connect(wobbleLp); wobbleLp.connect(n.wobbleLevel).connect(n.exhaustGain.gain); wobbleLp.connect(n.wobblePitch).connect(n.exhaust.detune);
    // The propeller: broadband noise beaten at the blade-passing frequency (two blades: the firing frequency).
    n.propBand = filter("bandpass", 320, 0.8); n.propGain = gain();
    n.propBeat = ctx.createOscillator(); n.propBeat.type = "sine"; n.propBeat.frequency.value = HZ_IDLE * 2;
    n.propDepth = ctx.createGain(); n.propDepth.gain.value = 0;
    noise(0.07).connect(n.propBand).connect(n.propGain); n.propBeat.connect(n.propDepth).connect(n.propGain.gain);
    n.exhaust.start(); n.propBeat.start();

    // ---- Wind: broadband, brighter with speed; and the slip's rush ----
    n.windBand = filter("bandpass", 500, 0.5); n.windGain = gain();
    noise(0.53).connect(n.windBand).connect(n.windGain);
    n.slipBand = filter("bandpass", 1400, 1.2); n.slipGain = gain();
    noise(0.91).connect(n.slipBand).connect(n.slipGain);
    // ---- A jet's roar (the SR-71) ----
    n.jetGain = gain(); noise(1.13).connect(filter("bandpass", 180, 0.7)).connect(n.jetGain);
    // ---- The stall warning's reed ----
    n.horn = ctx.createOscillator(); n.horn.type = "square"; n.horn.frequency.value = 420; n.hornGain = gain();
    n.horn.connect(filter("lowpass", 2400, 0.7)).connect(n.hornGain); n.horn.start();
    // ---- Ground roll: rumble and rattle ----
    n.rumbleLp = filter("lowpass", 60, 0.9); n.rumbleGain = gain();
    noise(1.37).connect(n.rumbleLp).connect(n.rumbleGain);
    n.rattleGain = gain();
    const rattleLfo = noise(1.61), rattleLp = filter("lowpass", 14, 0.5);
    n.rattleDepth = ctx.createGain(); n.rattleDepth.gain.value = 0;
    noise(0.17).connect(filter("bandpass", 2300, 2.5)).connect(n.rattleGain); rattleLfo.connect(rattleLp).connect(n.rattleDepth).connect(n.rattleGain.gain);
    // ---- Buffet: the airframe shaken at a few hertz ----
    n.buffetGain = gain(); n.buffetLp = filter("lowpass", 70, 1.2);
    n.buffetBeat = ctx.createOscillator(); n.buffetBeat.type = "sine"; n.buffetBeat.frequency.value = 11; n.buffetDepth = ctx.createGain(); n.buffetDepth.gain.value = 0;
    noise(0.77).connect(n.buffetLp).connect(n.buffetGain); n.buffetBeat.connect(n.buffetDepth).connect(n.buffetGain.gain); n.buffetBeat.start();
    // ---- Flap motor: a small electric motor through its gearbox ----
    n.flap = ctx.createOscillator(); n.flap.type = "sawtooth"; n.flap.frequency.value = 310; n.flapGain = gain();
    n.flap.connect(filter("bandpass", 930, 3)).connect(n.flapGain); n.flap.start();
    return true;
  }
  if (opts.context) build(opts.context);

  function ensure() {
    if (ctx) return true;
    const AC = globalThis.AudioContext || globalThis.webkitAudioContext;
    if (!AC) return false;
    return build(new AC());
  }
  /** A burst of filtered noise with an exponential decay, starting at `at`. */
  function burst(at, type, hz, q, peak, decay, to = out, sweepTo = null) {
    const src = ctx.createBufferSource(); src.buffer = noiseBuf; src.loop = true;
    const f = ctx.createBiquadFilter(); f.type = type; f.frequency.setValueAtTime(hz, at); f.Q.value = q;
    if (sweepTo) f.frequency.exponentialRampToValueAtTime(sweepTo, at + decay);
    const g = ctx.createGain(); g.gain.setValueAtTime(0, at); g.gain.linearRampToValueAtTime(peak, at + 0.004); g.gain.exponentialRampToValueAtTime(0.0001, at + decay);
    src.connect(f).connect(g).connect(to); src.start(at, (at * 0.37) % 1.5); src.stop(at + decay + 0.05);
  }
  /** A struck low tone falling in pitch: a tyre and an oleo taking a load, or an airframe meeting the ground. */
  function thud(at, hz, peak, decay, to = out) {
    const o = ctx.createOscillator(); o.type = "sine"; o.frequency.setValueAtTime(hz, at); o.frequency.exponentialRampToValueAtTime(hz * 0.55, at + decay);
    const g = ctx.createGain(); g.gain.setValueAtTime(0, at); g.gain.linearRampToValueAtTime(peak, at + 0.006); g.gain.exponentialRampToValueAtTime(0.0001, at + decay);
    o.connect(g).connect(to); o.start(at); o.stop(at + decay + 0.05);
  }

  return {
    /**
     * Make the context now, suspended (the browser lets it play only after a key or a pointer: `resume`). Making one
     * takes the main thread 0.2 s on macOS; in the first key's handler that was the first key's response
     * (gradsim-pacing-2026-12-12), so the page makes it while it waits for its shaders at boot.
     */
    prepare() { return ensure(); },
    /** Start or resume. Call from a key or a pointer. Returns whether a context exists. */
    resume() {
      if (!ensure()) return false;
      if (ctx.state === "suspended") ctx.resume?.();
      return true;
    },
    /**
     * rpm, indicated knots, Mach, afterburner (bool), stall (bool), and the rest in `x`: { load (0..1), onGround,
     * groundKt, paved, betaDeg, buffet (0..1), flapDeg, paused, ended (the flight is over) }.
     */
    step(rpm, iasKt, mach, afterburner, stall, x = {}) {
      if (!ctx) return;
      // Paused, or over: silence, quickly, and nothing else moves.
      const quiet = !!x.paused;
      if (quiet !== state.quiet) { state.quiet = quiet; set(master.gain, quiet ? 0 : masterGain(volume, muted), 0.04); }
      const e = engineVoice(x.ended ? 0 : rpm, x.load ?? 0.5), propOn = e.hz > 8;
      set(n.exhaust.frequency, Math.max(HZ_IDLE, e.hz / 2), 0.06);
      set(n.propBeat.frequency, Math.max(HZ_IDLE, e.hz), 0.06);
      set(n.exhaustFilter.frequency, e.cutoff, 0.08);
      set(n.exhaustGain.gain, e.gain, 0.08);
      n.wobbleLevel.gain.value = e.gain * 5; n.wobblePitch.gain.value = propOn ? 600 : 0;
      set(n.propGain.gain, e.prop, 0.08); n.propDepth.gain.value = e.prop * 0.8;
      set(n.propBand.frequency, 220 + 3 * e.hz, 0.1);
      // The flight over, the wreck is still: its last speed is not wind or rolling wheels, and nothing warns or shakes.
      if (x.ended) { iasKt = 0; stall = false; x = { ...x, onGround: false, groundKt: 0, betaDeg: 0, buffet: 0 }; }
      const wind = windGain(iasKt);
      set(n.windGain.gain, wind * TRIM.wind, 0.15); set(n.windBand.frequency, 320 + 6 * Math.min(200, Math.max(0, iasKt)), 0.2);
      set(n.slipGain.gain, slipGain(x.betaDeg, iasKt) * TRIM.slip, 0.12);
      set(n.jetGain.gain, propOn || x.ended ? 0 : jetGain(mach, afterburner), 0.1);
      set(n.hornGain.gain, hornOn(stall) ? 0.1 : 0, 0.02);
      const gr = groundVoice(x.onGround, x.groundKt, x.paved !== false);
      set(n.rumbleGain.gain, gr.rumble * TRIM.rumble, 0.06); set(n.rumbleLp.frequency, gr.cutoff, 0.1);
      set(n.rattleGain.gain, gr.rattle * 0.4 * TRIM.rattle, 0.06); n.rattleDepth.gain.value = gr.rattle * 30 * TRIM.rattle;
      const bg = buffetGain(x.buffet);
      set(n.buffetGain.gain, bg * 0.5 * TRIM.buffet, 0.05); n.buffetDepth.gain.value = bg * 0.4 * TRIM.buffet;
      // The flap motor runs while the flaps travel (and a moment after the last change seen).
      if (Number.isFinite(x.flapDeg)) {
        if (state.flap !== null && Math.abs(x.flapDeg - state.flap) > 0.01) state.flapUntil = ctx.currentTime + 0.15;
        state.flap = x.flapDeg;
      }
      set(n.flapGain.gain, ctx.currentTime < state.flapUntil ? 0.035 * TRIM.flap : 0, 0.03);
    },
    /** The wheels meet the ground at `sinkFpm` and `groundKt`. `first`: "left", "right", "nose" or "both" mains. */
    touchdown(sinkFpm, groundKt, first = "both") {
      if (!ctx) return null;
      const v = touchdownVoice(sinkFpm, groundKt), at = ctx.currentTime + 0.005;
      thud(at, 62, 0.55 * v.thump, 0.28);
      burst(at, "lowpass", 260, 0.7, 0.5 * v.thump, 0.22);
      burst(at, "bandpass", 2600, 2, 0.1 * v.thump, 0.12);                      // the airframe's rattle with it
      if (v.chirp > 0) {
        // One chirp per main wheel, the second a few hundredths later (the other wheel), each a rubber squeal falling in pitch.
        burst(at, "bandpass", 2100, 4, 0.26 * TRIM.chirp * v.chirp, 0.16, out, 1500);
        burst(at + (first === "both" ? 0.035 : 0.11), "bandpass", 1900, 4, 0.2 * TRIM.chirp * v.chirp, 0.14, out, 1400);
      }
      const ev = { type: "touchdown", at, sinkFpm, groundKt, thump: v.thump, chirp: v.chirp };
      events.push(ev);
      return ev;
    },
    /** The flight ends on the ground: one impact, then the engine's voice is gone (`step` with `ended`). */
    crash(speedKt = 60) {
      if (!ctx || state.crashed) return null;
      state.crashed = true;
      const at = ctx.currentTime + 0.005, k = clamp(speedKt / 80, 0.4, 1);
      thud(at, 48, 0.9 * k, 0.6);
      burst(at, "lowpass", 900, 0.6, 0.8 * k, 0.7, out, 180);                   // the crunch, darkening as it dies
      burst(at + 0.02, "bandpass", 3200, 4, 0.22 * k, 0.35);                    // torn metal
      burst(at + 0.18, "lowpass", 400, 0.7, 0.35 * k, 0.9);                     // what follows it along the ground
      const ev = { type: "crash", at, speedKt };
      events.push(ev);
      return ev;
    },
    /** A new flight: the next crash sounds again. */
    reset() { state.crashed = false; state.flap = null; },
    /** The volume (0..1) and mute: set either, read both. The page keeps them. */
    volume(v) { if (v !== undefined) { volume = clamp(Number(v) || 0, 0, 1); if (ctx && !state.quiet) set(master.gain, masterGain(volume, muted), 0.03); } return volume; },
    mute(on) { if (on !== undefined) { muted = !!on; if (ctx && !state.quiet) set(master.gain, masterGain(volume, muted), 0.03); } return muted; },
    /** For checks: the one-shot events scheduled so far, the context, and the gains as last set. */
    events: () => events.slice(),
    context: () => ctx, output: () => master,
    levels: () => (ctx ? { master: master.gain.value, exhaust: n.exhaustGain.gain.value, prop: n.propGain.gain.value, wind: n.windGain.gain.value, slip: n.slipGain.gain.value, rumble: n.rumbleGain.gain.value,
      rattle: n.rattleGain.gain.value, buffet: n.buffetGain.gain.value, flap: n.flapGain.gain.value, horn: n.hornGain.gain.value, hz: n.exhaust.frequency.value * 2, state: ctx.state } : null),
  };
}
