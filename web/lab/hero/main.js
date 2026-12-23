// gradsim hero shot: a WebGPU renderer prototype. One instant (C172 on a two-mile final to HPN runway 16 at golden
// hour), two cameras. window.hero is the capture and measurement interface (see shoot scripts in the lab notebook).
// The render core is renderer.js (shared with the flight page's ?r=2); this page owns its URL parameters, its
// cameras, the flight (data/aircraft.js createFlight, flown by fly.js), the frame loop and window.hero.
import { v3 } from "./gpu.js";
import { createHeroRenderer, PASSES } from "./renderer.js";
import { createFlight } from "./data/aircraft.js";
import { toGeo } from "./data/frame.js";
import { createFly } from "./fly.js";
import { createPhoto } from "./photo.js";
import { worldModule } from "./world/index.js";
import { weatherFromMetar } from "./clouds/index.js";
import { createVegetation } from "./veg/index.js";
import { chargePasses, chargeFeatures, FEATURES } from "../../gfx/frame-budget.js";

const Q = new URLSearchParams(location.search);
const num = (k, d) => (Q.has(k) ? Number(Q.get(k)) : d);
const RAD = Math.PI / 180;
const SKIP = new Set((Q.get("skip") ?? "").split(","));
// Sun positions from JPL DE440 (the ephem service, 2026-12-12) at HPN: azimuth and apparent altitude in degrees.
const SUNS = {
  morning: { t: "2026-10-18T11:50:00Z", az: 108.91, el: 6.59 },
  evening: { t: "2026-07-15T23:40:00Z", az: 292.44, el: 7.04 },
};
const CAMERAS = {
  // Offsets in the aircraft's heading frame (metres): back, right, up from the aircraft; look target ahead, right, up.
  chase: { back: num("cb", 13.5), right: num("cr", 5.2), up: num("cu", 1.6), ahead: num("la", 60), lright: num("lr", -9), lup: num("lu", -3.5), fov: num("fov", 40) },
  cockpit: { fov: num("fov", 62), pitch: num("cp", -6), yaw: num("cy", 0) },
  // A free camera for look development: position east, up, north of the aircraft, looking at it.
  orbit: { east: num("oe", 30), upm: num("ou", 8), north: num("on", -30), fov: num("fov", 40) },
};

const status = (s) => { const e = document.getElementById("status"); if (e) e.textContent = s; console.log("[hero]", s); };

async function boot() {
  const canvas = document.getElementById("c");
  const OW = num("w", 2560), OH = num("h", 1600), SCALE = num("scale", 1);
  canvas.width = OW; canvas.height = OH;
  const t0 = performance.now();
  const base = new URL("../../world/", location.href).href;
  const sunPreset = SUNS[Q.get("sun") ?? "morning"] ?? SUNS.morning;
  // Vegetation (veg/): the module replaces scenery.js's trees unless ?veg=0.
  let veg = null;
  const modules = Q.get("veg") === "0" ? [] : [async (ctx) => (veg = await createVegetation(ctx))];
  const R = await createHeroRenderer(canvas, {
    // ?world=0: without world/ (water, ground materials, lamps, buildings): the frame-budget ablation (tools/budget.py).
    modules: [...(Q.get("world") === "0" ? [] : [worldModule]), ...modules], vegetationModule: modules.length > 0,
    base, width: OW, height: OH, scale: SCALE, month: 10, shadow: num("shadow", 2048), skip: SKIP, imagery: Q.get("imagery") !== "0", status,
    // Clouds: wx= a weather preset (clouds/weather.js PRESETS, or "off"), cq= quality fields, cw= weather fields (JSON).
    clouds: { weather: Q.get("wx") ?? "scattered", quality: JSON.parse(Q.get("cq") ?? "{}") },
    state: {
      cam: Q.get("cam") ?? "chase", sunAz: num("az", sunPreset.az), sunEl: num("el", sunPreset.el), sunTime: sunPreset.t,
      // By night (el below the horizon): the Moon's azimuth, altitude and lit fraction (?moon=az,el,fraction), or none.
      moon: Q.has("moon") ? (([az, el, illuminated = 1]) => ({ az, el, illuminated }))(Q.get("moon").split(",").map(Number)) : null,
      mie: num("mie", 5), ev: num("ev", 0), tonemap: num("tm", 0), bloom: num("bloom", 0.05), vignette: num("vig", 0.35), sharpen: num("sharp", 1), cloud: num("cloud", 0),
      exposure: 1e-4, autoExposure: Q.get("ae") !== "0", taa: Q.get("taa") !== "0", time: 0, frame: 0, playing: false, debug: num("dbg", 0),
      pt: Q.get("pt") === "1", ptSpp: num("spp", 512), ptBounces: num("bounces", 4), ptView: num("ptv", 0),
    },
  });
  // ?tier=medium|low: the modules' quality step of that name (the page's scales it goes with: &scale=0.8, 0.55).
  if (Q.has("tier")) R.setTier(Q.get("tier"));
  const { S, gpu, world, objects, scenery, prof, groundAt } = R, { device } = gpu;
  // ?vehicle=sr71: the SR-71A (aircraft/index.js buildSR71) where the flight has the Cessna, its CG raised so its wheels
  // stand on the Cessna's contact plane (1.9 m against 1.2 m); ?ab= afterburner 0..1, ?gear=0|1 (else down below
  // 150 m above the ground), the chase pulled back to its size.
  const SR71 = Q.get("vehicle") === "sr71" && await R.loadAircraft("sr71");
  if (SR71) for (const [k, f] of [["back", 2.6], ["right", 2.2], ["up", 2.2], ["lright", 2.0], ["lup", 1.5]]) if (!Q.has({ back: "cb", right: "cr", up: "cu", lright: "lr", lup: "lu" }[k])) CAMERAS.chase[k] *= f;
  const model = R.model;
  function vehicleState(st) {
    if (!SR71) return st;
    const fns = R.sr71(), ab = num("ab", 0), h = st.h ?? (st.posW[1] - world.terrain.geoid);
    const sr = fns.readSr71({ altitude: h, throttle: ab > 0 ? 0.85 + 0.15 * ab : 0.6, true_airspeed: num("tas", 0), agl: st.agl ?? 0, contacts: st.onGround ? 1 : 0 }, { afterburner: ab });
    const jet = (e) => ({ ...fns.plume(e.npr, e.afterburner, 1.1, sr.sigma), afterburner: e.afterburner });
    const up = st.bodyToW, lift = 0.7;
    return { ...st, posW: [st.posW[0] + up[1] * lift, st.posW[1] + up[4] * lift, st.posW[2] + up[7] * lift], rpm: 0, propAngle: 0,
      elevonL: 0, elevonR: 0, rudder: 0, inlet: { spikeL: sr.left.spike / 26, spikeR: sr.right.spike / 26 }, canopy: { pilot: 0, rso: 0 },
      gear: Q.has("gear") ? num("gear", 1) : sr.gear, jets: [jet(sr.left), jet(sr.right)] };
  }
  // metar= a report's text: the sky it describes (clouds/met.js), at the field's elevation.
  if (Q.has("metar")) R.clouds.setWeather(weatherFromMetar(Q.get("metar"), { elevation: 134 }));
  if (Q.has("cw")) R.clouds.setWeather(JSON.parse(Q.get("cw")));
  // The core's thermals (web/wx/thermals.js): the page's (window.gradsimWx.convection, published after a session
  // starts) or conv= {seed, wstar, zi, drift: [n, e], elevation, cloudBase} for look-dev. None: the clouds' own field.
  {
    const c = Q.has("conv") ? JSON.parse(Q.get("conv")) : globalThis.gradsimWx?.convection;
    if (c) R.clouds.setConvection({ ...c, seed: BigInt(c.seed ?? 1) }, { world: c.world ?? [0, 0] });
  }
  if (veg) { veg.host = S; R.veg = veg; }
  status("loading flight");
  // Flyable (fly.js): flight.fly is null with loop=0 or fly=0, and the flight is then createFlight's own, untouched.
  const flight = createFly(await createFlight(new URL("../../sim.wasm", location.href).href, base, { distance: num("dist", 3219), hold: Q.get("hold") ?? "hands-off" }), Q);

  let fs = flight.state();
  const NEAR = 0.3;
  // Photo mode (photo.js: V, ?photo=1, ?shot=, ?pc=): its camera replaces cameraOf's, its pose (if a shot has one) the flight's state as drawn.
  const photo = createPhoto({ Q, S, CAMERAS, model, canvas, post: R.post, groundAt, flight, render: () => render(), cut: () => R.cut() });

  // Look-dev pose (render only; the flight is untouched): alt= metres above sea level, hdg= degrees true, pit= degrees,
  // px=, pz= metres east and south of where the flight has the aircraft.
  const POSE = ["alt", "hdg", "pit", "px", "pz"].some((k) => Q.has(k));
  function posed(st) {
    if (!POSE) return st;
    const o = { ...st }, P = st.posW;
    o.posW = [P[0] + num("px", 0), Q.has("alt") ? num("alt", 0) + world.terrain.geoid : P[1], P[2] + num("pz", 0)];
    if (Q.has("hdg") || Q.has("pit")) {
      const h = num("hdg", 159) * RAD, t = num("pit", 0) * RAD, f0 = [Math.sin(h), 0, -Math.cos(h)], r = [Math.cos(h), 0, Math.sin(h)];
      const f = [f0[0] * Math.cos(t), Math.sin(t), f0[2] * Math.cos(t)], u = [-f0[0] * Math.sin(t), Math.cos(t), -f0[2] * Math.sin(t)];
      o.bodyToW = [f[0], u[0], r[0], f[1], u[1], r[1], f[2], u[2], r[2]];
    }
    return o;
  }

  const FREE = { east: num("fe", 0), up: num("fu", 0), north: num("fn", 0), yaw: num("fy", 0), pitch: num("fp", 0), fov: num("fov", 50) };
  function cameraOf(name) {
    const flown = flight.fly?.camera(name, CAMERAS, model.eye);   // flying: the smoothed chase and the mouse look (fly.js)
    if (flown) return flown;
    const B = fs.bodyToW;   // row-major 3x3, body -> W
    const col = (k) => [B[k], B[3 + k], B[6 + k]];
    const fwd = v3.norm(col(0)), upA = v3.norm(col(1));   // body frame B: x forward, y up, z right
    const hf = v3.norm([fwd[0], 0, fwd[2]]), hr = [-hf[2], 0, hf[0]];   // heading and its right, level
    const P = fs.posW;
    if (name === "cockpit") {
      const c = CAMERAS.cockpit;
      // The left seat's design eye, which the cabin is built around.
      const e = model.eye, eye = [P[0] + B[0] * e[0] + B[1] * e[1] + B[2] * e[2], P[1] + B[3] * e[0] + B[4] * e[1] + B[5] * e[2], P[2] + B[6] * e[0] + B[7] * e[1] + B[8] * e[2]];
      const right = v3.norm(v3.cross(fwd, upA));
      let d = v3.add(v3.scale(fwd, Math.cos(c.pitch * RAD)), v3.scale(upA, Math.sin(c.pitch * RAD)));
      d = v3.norm(v3.add(v3.scale(d, Math.cos(c.yaw * RAD)), v3.scale(right, Math.sin(c.yaw * RAD))));
      return { eye, dir: d, up: upA, fov: c.fov * RAD, near: 0.08 };
    }
    if (name === "free") {
      // A free camera for cloud look-dev (hero.free, from fe, fu, fn metres east, up, north of the aircraft; fy yaw
      // in degrees true, fp pitch): a script may turn it between frames.
      const y = FREE.yaw * RAD, pt = FREE.pitch * RAD;
      const eye = [P[0] + FREE.east, P[1] + FREE.up, P[2] - FREE.north];
      return { eye, dir: [Math.sin(y) * Math.cos(pt), Math.sin(pt), -Math.cos(y) * Math.cos(pt)], up: [0, 1, 0], fov: FREE.fov * RAD, near: NEAR };
    }
    if (name === "orbit") {
      const c = CAMERAS.orbit;
      const eye = [P[0] + c.east, P[1] + c.upm, P[2] - c.north];
      return { eye, dir: v3.norm(v3.sub(P, eye)), up: [0, 1, 0], fov: c.fov * RAD, near: NEAR };
    }
    const c = CAMERAS.chase;
    const eye = v3.add(P, v3.add(v3.scale(hf, -c.back), v3.add(v3.scale(hr, c.right), [0, c.up, 0])));
    const target = v3.add(P, v3.add(v3.scale(hf, c.ahead), v3.add(v3.scale(hr, c.lright), [0, c.lup, 0])));
    return { eye, dir: v3.norm(v3.sub(target, eye)), up: [0, 1, 0], fov: c.fov * RAD, near: NEAR };
  }

  function render() {
    fs = vehicleState(posed(photo.pose(flight.state())));
    R.render({ cam: photo.camera(fs) ?? cameraOf(S.cam), fs, mode: S.cam });
    if (!flight.fly) status(`frame ${S.frame} cam ${S.cam} exp ${S.exposure.toExponential(2)} err ${gpu.errors.length}`);
  }
  const meterAndAdapt = R.meterAndAdapt;

  // ---- loop ----
  let last = performance.now(), gpuMs = null;
  const frameTimes = [];
  async function tick(now) {
    const dt = Math.min((now - last) / 1000, 0.1); last = now;
    frameTimes.push(now); if (frameTimes.length > 600) frameTimes.shift();
    if (flight.fly) flight.fly.frame(now); else if (S.playing) { flight.step(dt); S.time += dt; }
    photo.frame(dt);
    render();
    flight.fly?.after();
    meterAndAdapt();
    prof.read().then((t) => { if (t) { gpuMs = t; flight.fly?.gpu(t); } });
    if (!S.stopped) requestAnimationFrame(tick);
  }

  // Converge exposure and the TAA history on a still frame.
  const settle = (frames = 24) => R.settle(frames, render);
  window.hero = {
    S, gpu, world, objects, flight, model, scenery, PASSES, renderer: R, photo: photo.api, clouds: R.clouds, free: FREE,
    ready: (async () => { await R.imageryReady; status(`ready in ${((performance.now() - t0) / 1000).toFixed(1)} s`); return true; })(),
    errors: () => gpu.errors.slice(),
    stop() { S.stopped = true; },
    start() { if (S.stopped) { S.stopped = false; requestAnimationFrame(tick); } },
    set(o) { Object.assign(S, o); },
    camera(name, o = {}) { S.cam = name; Object.assign(CAMERAS[name] ?? {}, o); R.cut(); },
    settle,
    /** A settled still as a PNG data URL (the canvas is read in the same task as its last render). */
    async capture(frames = 24) { await settle(frames); render(); return canvas.toDataURL("image/png"); },
    /** Advance the flight by dt and render one frame; for motion sequences at a fixed step. */
    async stepCapture(dt) { flight.step(dt); S.time += dt; render(); const url = canvas.toDataURL("image/png"); await device.queue.onSubmittedWorkDone(); meterAndAdapt(); return url; },
    /** Unthrottled frame cost: n frames back to back, each waited to completion on the GPU. */
    async bench(n = 200, moving = true) {
      const cpu = [], total = [], pass = {};
      for (let i = 0; i < n; i++) {
        const a = performance.now();
        if (moving) { flight.step(1 / 60); S.time += 1 / 60; }
        render();
        const b = performance.now();
        await device.queue.onSubmittedWorkDone();
        total.push(performance.now() - a); cpu.push(b - a);
        const t = await prof.read();
        if (t) for (const [k, v] of Object.entries(t)) (pass[k] ??= []).push(v);
        meterAndAdapt();
      }
      const q = (a, p) => { const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(s.length * p))]; };
      // ?split=1: module passes "gb:m1" are named after their module ("gb:veg"; world/ has no name: "world").
      const names = R.moduleNames?.() ?? [];
      const nm = (k) => k.replace(/:m(\d)$/, (_, i) => ":" + (names[+i] === "m" + i && +i === 0 && Q.get("world") !== "0" ? "world" : names[+i] ?? "m" + i));
      const passes = Object.fromEntries(Object.entries(pass).map(([k, v]) => [nm(k), v]).map(([k, v]) => [k, { median: q(v, 0.5), p95: q(v, 0.95), p99: q(v, 0.99), max: Math.max(...v), n: v.length }]));
      const gpuSum = Object.values(passes).reduce((s, p) => s + p.median, 0);
      return { n, res: [OW, OH], render: R.size().render, total: { median: q(total, 0.5), p95: q(total, 0.95), p99: q(total, 0.99), max: Math.max(...total) }, cpu: { median: q(cpu, 0.5), p95: q(cpu, 0.95) }, gpuPassSumMedian: gpuSum, passes, stats: { ...scenery.stats }, adapter: gpu.info, features: [...gpu.features] };
    },
    /**
     * The frame budget's measurement (tools/budget.py, README "Frame budget"): a frozen frame (nothing moves, TAA and
     * every cache settled) rendered n times, each alone on the GPU (submitted, then waited to completion), and the
     * MINIMUM taken, per pass (GPU timestamps) and for the frame (submit to completion). Contention from other GPU work
     * on the machine only ever adds time, so the minimum over enough repeats is the frame's own cost without a quiet
     * machine. `sumOverFrame` checks that the passes add up to the frame (within 10 %: Apple's tiler can overlap a pass's
     * vertex work with the previous pass's fragment work, and a frame has gaps between command buffers).
     */
    async budget(n = 60, settleFrames = 40, gapMs = 40) {
      await settle(settleFrames);
      const wall = [], span = [], ratio = [], union = [], charges = [], pass = {}, ivs = [];
      for (let i = 0; i < n; i++) {
        // Spaced repeats: another GPU client's work comes in bursts; a gap lets some frames land between them.
        await new Promise((r) => setTimeout(r, gapMs));
        await device.queue.onSubmittedWorkDone();
        const a = performance.now();
        render();
        await device.queue.onSubmittedWorkDone();
        wall.push(performance.now() - a);
        const t = await prof.read();
        if (t) {
          for (const [k, v] of Object.entries(t)) (pass[k] ??= []).push(v);
          if (t.$span) { span.push(t.$span); ratio.push(Object.values(t).reduce((x, y) => x + y, 0) / t.$span); }
          if (t.$iv) {
            ivs.push(t.$iv);
            // Exclusive time, by the end of each pass (gfx/frame-budget.js chargePasses): the charges add up to the busy time.
            const { busy, span: covers, charge: ch } = chargePasses(t.$iv), f = chargeFeatures(t.$iv, { modules: R.moduleNames() });
            union.push(busy); charges.push({ busy, covers, ch, features: Array.from(f.out), unowned: f.unowned });
          }
        }
      }
      const min = (a) => Math.min(...a), med = (a) => { const s = [...a].sort((x, y) => x - y); return s[s.length >> 1]; };
      // A pass that runs only in some frames (a cached shadow cascade's refresh) is amortised: min x its share of frames.
      const frames = Math.max(1, span.length || wall.length);
      // ?split=1: module passes "gb:m1" are named after their module ("gb:veg"; world/ has no name: "world").
      const names = R.moduleNames?.() ?? [];
      const nm = (k) => k.replace(/:m(\d)$/, (_, i) => ":" + (names[+i] === "m" + i && +i === 0 && Q.get("world") !== "0" ? "world" : names[+i] ?? "m" + i));
      // Which pass a stretch of time is charged to flips with the order passes land in (independent cascades run
      // side by side), so per-pass minima across frames under-count. Instead: the quietest quarter of frames (least
      // busy time), each pass's median charge over them; those add up to their busy time by construction.
      const quiet = [...charges].sort((x, y) => x.busy - y.busy).slice(0, Math.max(1, charges.length >> 2));
      const excl = {};
      for (const f of quiet) for (const k of Object.keys(pass)) (excl[k] ??= []).push(f.ch[k] ?? 0);
      const quietBusy = quiet.length ? med(quiet.map((f) => f.busy)) : null;
      const passes = Object.fromEntries(Object.entries(pass).map(([k, v]) => [k, { min: min(v), median: med(v), n: v.length, share: v.length / frames, amortised: min(v) * v.length / frames,
        exclusive: excl[k] ? med(excl[k]) : null }]).map(([k, v]) => [nm(k), v]));
      // The same quiet frames by feature (gfx/frame-budget.data.js), for tools/budget.py and tools/baseline.py.
      const features = quiet.length ? Object.fromEntries(FEATURES.map((id, i) => [id, med(quiet.map((f) => f.features[i]))])) : null;
      const exclSum = Object.values(passes).reduce((s, p) => s + (p.exclusive ?? 0), 0);
      // The frame: the GPU's span (first pass start to last pass end) at its minimum; the wall time (submit to done,
      // with the CPU's encoding) beside it.
      const sum = Object.values(passes).reduce((s, p) => s + p.amortised, 0), frame = span.length ? min(span) : min(wall);
      return { n, res: [OW, OH], render: R.size().render, frame: { min: frame, median: span.length ? med(span) : med(wall) }, wall: { min: min(wall), median: med(wall) }, passSumMin: sum, intervals: quiet.length ? ivs[charges.indexOf(quiet[0])] : null, union: union.length ? { min: min(union), median: med(union) } : null, exclusiveSum: exclSum,
        // The 10 % check: the per-pass exclusive minima must add up to the minimum busy time.
        exclusiveOverUnion: quietBusy ? exclSum / quietBusy : null, quietBusy, sumOverFrame: ratio.length ? med(ratio) : sum / frame,
        features, unclocked: quiet.length ? med(quiet.map((f) => f.covers - f.busy)) : null, unowned: [...new Set(charges.flatMap((f) => f.unowned))],
        memory: Object.fromEntries(Object.entries(R.ledger.read()).map(([id, l]) => [id, l.bytes])),
        passes, stats: { ...scenery.stats }, veg: R.veg?.stats ?? null, adapter: gpu.info, timestamps: prof.on };
    },
    /** rAF intervals over the last frames (vsync-limited). */
    raf() { const d = frameTimes.slice(1).map((t, i) => t - frameTimes[i]); const s = [...d].sort((a, b) => a - b); return { n: d.length, median: s[s.length >> 1], p95: s[Math.floor(s.length * 0.95)] }; },
    gpuMs: () => gpuMs,
    info: () => ({ cam: S.cam, exposure: S.exposure, sun: [S.sunAz, S.sunEl, S.sunTime], pos: fs.posW, kias: fs.kias, agl: fs.agl, geo: toGeo(fs.posW[0], fs.posW[2]), stats: scenery.stats, adapter: gpu.info }),
  };
  flight.fly?.attach({ S, CAMERAS, model, hero: window.hero, canvas, gpu, groundAt });
  await settle(8);
  if (Q.get("loop") !== "0") requestAnimationFrame(tick); else S.stopped = true;
}

boot().catch((e) => { status("FAILED: " + (e?.stack ?? e)); window.heroError = String(e?.stack ?? e); });
