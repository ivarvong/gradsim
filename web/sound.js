// The airplane's sound. The pitches and gains are pure functions of the snapshot, so they can be
// tested without a speaker. The context itself is created on the first gesture and never on import:
// a phone that has not been touched does not pay for it, and iOS will not start it sooner anyway.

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

const HZ_IDLE = 40;

/**
 * One audio context, created on `resume` (a gesture). `step` only writes the gains it already owns.
 * No allocation on the frame path: the smoothers are the object's own fields.
 */
export function createSound() {
  let ctx = null;
  let eng = null, engGain = null, body = null, bodyGain = null;
  let noise = null, wind = null, jet = null, horn = null, hornGain = null;
  const s = { hz: HZ_IDLE, eng: 0, body: 0, wind: 0, jet: 0, horn: 0 };
  function ensure() {
    if (ctx) return true;
    const AC = globalThis.AudioContext || globalThis.webkitAudioContext;
    if (!AC) return false;
    ctx = new AC();
    const osc = (type) => { const o = ctx.createOscillator(); o.type = type; o.frequency.value = HZ_IDLE; o.start(); return o; };
    const gain = () => { const g = ctx.createGain(); g.gain.value = 0; g.connect(ctx.destination); return g; };
    eng = osc("sawtooth"); engGain = gain(); eng.connect(engGain);
    body = osc("triangle"); bodyGain = gain(); body.connect(bodyGain);
    horn = osc("square"); horn.frequency.value = 420; hornGain = gain(); horn.connect(hornGain);
    const n = Math.min(ctx.sampleRate, 22050);
    const buf = ctx.createBuffer(1, n, ctx.sampleRate);
    const data = buf.getChannelData(0);
    let x = 1;
    for (let i = 0; i < n; i++) { x = (x * 16807) % 2147483647; data[i] = x / 2147483647 * 2 - 1; }
    const src = () => { const b = ctx.createBufferSource(); b.buffer = buf; b.loop = true; b.start(); return b; };
    const band = (hz) => { const f = ctx.createBiquadFilter(); f.type = "bandpass"; f.frequency.value = hz; f.Q.value = 0.7; return f; };
    noise = src(); wind = gain(); noise.connect(band(700)).connect(wind);
    const jetSrc = src(); jet = gain(); jetSrc.connect(band(180)).connect(jet);
    return true;
  }
  const ease = (cur, target) => cur + (target - cur) * 0.15;
  return {
    /** Start or resume. Call from a key or a pointer. Returns whether a context exists. */
    resume() {
      if (!ensure()) return false;
      if (ctx.state === "suspended") ctx.resume();
      return true;
    },
    /** rpm, indicated knots, Mach, afterburner (bool), stall (bool). */
    step(rpm, iasKt, mach, afterburner, stall) {
      if (!ctx) return;
      const prop = propVoice(rpm);
      const propOn = prop.hz > 8;
      s.hz = ease(s.hz, Math.max(HZ_IDLE, prop.hz));
      s.eng = ease(s.eng, propOn ? prop.gain : 0);
      s.body = ease(s.body, propOn ? prop.gain * 0.45 : 0);
      s.wind = ease(s.wind, windGain(iasKt));
      s.jet = ease(s.jet, propOn ? 0 : jetGain(mach, afterburner));
      s.horn = ease(s.horn, hornOn(stall) ? 0.12 : 0);
      eng.frequency.value = s.hz;
      body.frequency.value = s.hz * 0.5;
      engGain.gain.value = s.eng;
      bodyGain.gain.value = s.body;
      wind.gain.value = s.wind;
      jet.gain.value = s.jet;
      hornGain.gain.value = s.horn;
    },
  };
}
