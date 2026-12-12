// gradsim hero shot: a WebGPU renderer prototype. One instant (C172 on a two-mile final to HPN runway 16 at golden
// hour), two cameras. window.hero is the capture and measurement interface (see shoot scripts in the lab notebook).
import { initGPU, tex, makeMipper, makeProfiler, m4, v3 } from "./gpu.js";
import { FRAME_FLOATS } from "./shaders/common.js";
import { createAtmosphere } from "./atmosphere.js";
import { createLighting } from "./lighting.js";
import { createPost } from "./post.js";
import { createTerrain, makeGroundAt } from "./terrain.js";
import { createScenery } from "./scenery.js";
import { createAircraft } from "./aircraft.js";
import { createLights } from "./lights.js";
import { loadHeroWorld } from "./data/world.js";
import { loadHeroObjects } from "./data/objects.js";
import { buildC172, createFlight, loadC172Ao } from "./data/aircraft.js";
import { toGeo, LAT0, LON0, M_EAST, M_NORTH } from "./data/frame.js";
import { createFly } from "./fly.js";
import { createClouds, PASS_NAMES as CLOUD_PASSES } from "./clouds/index.js";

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
  const RW = Math.round(OW * SCALE), RH = Math.round(OH * SCALE);
  const gpu = await initGPU(canvas);
  const { device } = gpu;
  const t0 = performance.now();
  const mipper = await makeMipper(gpu);
  const PASSES = ["sky-lut", "aerial", "env", "shadow0", "shadow1", "shadow2", "shadow3", "gbuffer", "ao", "ao-blur", "lighting", "forward", "taa", "bloom", "final", ...CLOUD_PASSES];
  const prof = makeProfiler(gpu, PASSES);

  // ---- uniforms ----
  const FU = new Float32Array(FRAME_FLOATS);
  const frameBuffer = device.createBuffer({ size: FU.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const shadowFrames = [0, 1, 2, 3].map(() => device.createBuffer({ size: FU.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }));
  const SU = new Float32Array(80);
  const shadowBuffer = device.createBuffer({ size: SU.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });

  // ---- data ----
  status("loading world");
  const base = new URL("../../world/", location.href).href;
  const world = await loadHeroWorld(base, { month: 10 });
  const groundAt = makeGroundAt(world);
  status("loading objects");
  const objects = await loadHeroObjects(base, { groundAt: (lat, lon) => groundAt((lon - LON0) * M_EAST, -(lat - LAT0) * M_NORTH) });
  status("loading flight");
  // Flyable (fly.js): flight.fly is null with loop=0 or fly=0, and the flight is then createFlight's own, untouched.
  const flight = createFly(await createFlight(new URL("../../sim.wasm", location.href).href, base, { distance: num("dist", 3219), hold: Q.get("hold") ?? "hands-off" }), Q);
  let acAo = null; try { acAo = await loadC172Ao(); } catch (e) { console.warn("aircraft AO:", e); }
  const model = buildC172(acAo ? { ao: acAo } : {});

  // ---- targets ----
  const GB = ["rgba8unorm-srgb", "rgba16float", "rgba8unorm", "rg16float"];
  const gAlbedo = tex(gpu, "g albedo", GB[0], RW, RH, "rs"), gNormal = tex(gpu, "g normal", GB[1], RW, RH, "rs"), gMat = tex(gpu, "g mat", GB[2], RW, RH, "rs"), gMotion = tex(gpu, "g motion", GB[3], RW, RH, "rs");
  const depth = tex(gpu, "depth", "depth32float", RW, RH, "rs");
  const g = { w: RW, h: RH, albedoView: gAlbedo.createView(), normalView: gNormal.createView(), matView: gMat.createView(), motionView: gMotion.createView(), depthView: depth.createView() };
  const SHADOW = num("shadow", 2048);
  const shadowT = tex(gpu, "shadow", "depth32float", SHADOW, SHADOW, "rs", { layers: 4 });
  const shadowViews = [0, 1, 2, 3].map((k) => shadowT.createView({ dimension: "2d", baseArrayLayer: k, arrayLayerCount: 1 }));

  // ---- systems ----
  status("building renderer");
  const atmo = await createAtmosphere(gpu, frameBuffer, mipper);
  const terrain = await createTerrain(gpu, frameBuffer, shadowFrames, world, objects, mipper, GB, status);
  const scenery = await createScenery(gpu, frameBuffer, shadowFrames, objects, GB, world.imagery.albedoScale);
  const aircraft = await createAircraft(gpu, frameBuffer, shadowFrames, model, GB, atmo);
  const clouds = await createClouds(gpu, frameBuffer, atmo, { depthView: g.depthView, width: RW, height: RH, weather: Q.get("wx") ?? "scattered", quality: JSON.parse(Q.get("cq") ?? "{}") });
  if (Q.has("cw")) clouds.setWeather(JSON.parse(Q.get("cw")));   // wx= a preset, cw= weather fields, cq= quality fields (JSON)
  const lighting = await createLighting(gpu, frameBuffer, shadowBuffer, atmo, g, clouds);
  clouds.setTarget(lighting.hdrView);
  lighting.bind(shadowT.createView({ dimension: "2d-array" }), terrain.farShadowT.createView());
  const lights = await createLights(gpu, frameBuffer, objects.airport.lights, atmo);
  const post = await createPost(gpu, frameBuffer, { ow: OW, oh: OH });
  post.setInputs(lighting.hdrView, g.motionView, g.depthView);
  const imageryReady = Q.get("imagery") === "0" ? Promise.resolve(0) : terrain.loadImagery();

  // ---- state ----
  const sunPreset = SUNS[Q.get("sun") ?? "morning"] ?? SUNS.morning;
  const S = {
    cam: Q.get("cam") ?? "chase", sunAz: num("az", sunPreset.az), sunEl: num("el", sunPreset.el), sunTime: sunPreset.t,
    mie: num("mie", 5), ev: num("ev", 0), tonemap: num("tm", 0), bloom: num("bloom", 0.05), vignette: num("vig", 0.35), sharpen: num("sharp", 1), cloud: num("cloud", 0),
    exposure: 1e-4, autoExposure: Q.get("ae") !== "0", taa: Q.get("taa") !== "0", time: 0, frame: 0, playing: false, debug: num("dbg", 0),
  };
  let fs = flight.state();
  let prev = null;
  const HALTON = Array.from({ length: 16 }, (_, i) => { const h = (b) => { let f = 1, r = 0, k = i + 1; while (k > 0) { f /= b; r += f * (k % b); k = Math.floor(k / b); } return r; }; return [h(2) - 0.5, h(3) - 0.5]; });
  const NEAR = 0.3;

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
      // A free camera for cloud look-dev: fe, fu, fn metres east, up, north of the aircraft; fy yaw (degrees true), fp pitch.
      const y = num("fy", 0) * RAD, pt = num("fp", 0) * RAD;
      const eye = [P[0] + num("fe", 0), P[1] + num("fu", 0), P[2] - num("fn", 0)];
      return { eye, dir: [Math.sin(y) * Math.cos(pt), Math.sin(pt), -Math.cos(y) * Math.cos(pt)], up: [0, 1, 0], fov: num("fov", 50) * RAD, near: NEAR };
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

  function cascadeMatrix(cam, n, f, tanD, sun, k, res) {
    let c = Math.min((f + n) * (1 + tanD * tanD) / 2, f);
    const r = Math.ceil(Math.sqrt((f - c) ** 2 + (f * tanD) ** 2) * 1.02);
    const centre = v3.add(cam.eye, v3.scale(cam.dir, c));
    const right = v3.norm(v3.cross([0, 1, 0], sun)), up = v3.cross(sun, right);
    const texel = 2 * r / res;
    // Snap the centre to whole texels in light space, in absolute world coordinates, so the map does not swim.
    const sx = Math.round(v3.dot(centre, right) / texel) * texel, sy = Math.round(v3.dot(centre, up) / texel) * texel, sz = v3.dot(centre, sun);
    const snapped = v3.add(v3.add(v3.scale(right, sx), v3.scale(up, sy)), v3.scale(sun, sz));
    const off = v3.sub(snapped, cam.eye);
    const view = m4.viewFromBasis(right, up, sun);
    const tr = m4.identity(); tr[12] = -off[0]; tr[13] = -off[1]; tr[14] = -off[2];
    const back = gpu.features.has("depth-clip-control") ? 2500 : 7000;
    const proj = m4.ortho(-r, r, -r, r, -(r + back), r);
    return { m: m4.mul(proj, m4.mul(view, tr)), r, texel, centre: snapped };
  }

  function planesOf(vp) {
    const row = (i) => [vp[i], vp[4 + i], vp[8 + i], vp[12 + i]];
    const r0 = row(0), r1 = row(1), r3 = row(3);
    const mk = (a, b, s) => { const p = [a[0] + s * b[0], a[1] + s * b[1], a[2] + s * b[2], a[3] + s * b[3]]; const l = Math.hypot(p[0], p[1], p[2]); return p.map((x) => x / l); };
    return [mk(r3, r0, 1), mk(r3, r0, -1), mk(r3, r1, 1), mk(r3, r1, -1)];
  }

  let cascades = [];
  function updateUniforms() {
    fs = posed(flight.state());
    const cam = cameraOf(S.cam);
    const aspect = OW / OH;
    const jit = S.taa ? HALTON[S.frame % 8] : [0, 0];
    const jx = jit[0] * 2 / RW, jy = jit[1] * 2 / RH;
    const proj = m4.perspective(cam.fov, aspect, cam.near);
    const projJ = new Float32Array(proj); projJ[8] = -jx; projJ[9] = -jy;
    const back = v3.scale(cam.dir, -1), right = v3.norm(v3.cross(cam.dir, cam.up)), up = v3.cross(right, cam.dir);
    const view = m4.viewFromBasis(right, up, back);
    const vp = m4.mul(projJ, view), vpNJ = m4.mul(proj, view);
    const sun = [Math.sin(S.sunAz * RAD) * Math.cos(S.sunEl * RAD), Math.sin(S.sunEl * RAD), -Math.cos(S.sunAz * RAD) * Math.cos(S.sunEl * RAD)];
    FU.set(vp, 0); FU.set(m4.invert(vp), 16); FU.set(prev ? prev.vpNJ : vpNJ, 32); FU.set(vpNJ, 48); FU.set(view, 64);
    FU.set([...cam.eye, world.terrain.geoid], 80); FU.set(prev ? [...prev.eye, 0] : [...cam.eye, 0], 84);
    FU.set([...sun, Math.cos(0.2666 * RAD)], 88);
    // The sun above the atmosphere: 128 klx, slightly warm of D65.
    FU.set([128000 * 1.03, 128000 * 1.0, 128000 * 0.955, S.exposure], 92);
    FU.set([RW, RH, 1 / RW, 1 / RH], 96);
    FU.set([jx * 0.5, -jy * 0.5, 0, 0], 100);
    FU.set([S.time, S.frame, cam.near, S.mie], 104);
    const tanY = Math.tan(cam.fov / 2);
    FU.set([tanY * aspect, tanY, SCALE, S.taa ? 0.1 : 1], 108);
    FU.set([OW, OH, 1 / OW, 1 / OH], 112);
    FU.set([S.tonemap, S.ev, S.bloom, S.vignette], 116);
    FU.set([S.sharpen, S.debug, S.cloud, 0], 120);
    device.queue.writeBuffer(frameBuffer, 0, FU);
    // Cascades.
    const splits = S.cam === "cockpit" ? [14, 220, 1800, 9000] : [70, 520, 2300, 9000];
    const tanD = Math.hypot(tanY, tanY * aspect);
    cascades = splits.map((f, k) => cascadeMatrix(cam, k === 0 ? cam.near : splits[k - 1] * 0.85, f, tanD, sun, k, SHADOW));
    cascades.forEach((c, k) => {
      SU.set(c.m, k * 16); SU[64 + k] = splits[k]; SU[68 + k] = c.texel;
      const sf = new Float32Array(FU); sf.set(c.m, 0);
      device.queue.writeBuffer(shadowFrames[k], 0, sf);
    });
    SU.set(terrain.farMap, 72); SU.set([SHADOW, 1, 0, 0], 76);
    device.queue.writeBuffer(shadowBuffer, 0, SU);
    clouds.update({ eye: cam.eye, seaY: world.terrain.geoid, time: S.time, sun, tanY });
    terrain.update(cam.eye, sun);
    aircraft.update(fs, prev?.fs ?? fs, S.time);
    {
      // The aircraft's own lamps, from the model's positions (body frame) through the flight's attitude.
      const B = fs.bodyToW, P = fs.posW, L = model.lights;
      const w = (b) => [P[0] + B[0] * b[0] + B[1] * b[1] + B[2] * b[2], P[1] + B[3] * b[0] + B[4] * b[1] + B[5] * b[2], P[2] + B[6] * b[0] + B[7] * b[1] + B[8] * b[2]];
      const d = (b) => [B[0] * b[0] + B[1] * b[1] + B[2] * b[2], B[3] * b[0] + B[4] * b[1] + B[5] * b[2], B[6] * b[0] + B[7] * b[1] + B[8] * b[2]];
      lights.setDynamic([
        { pos: w(L.navLeft.position), color: [1, 0.05, 0.02], cd: 40 }, { pos: w(L.navRight.position), color: [0.05, 1, 0.35], cd: 40 },
        { pos: w(L.navTail.position), color: [1, 1, 1], cd: 20 },
      ]);
    }
    lights.update(cam.eye, S.lightStep ?? 0.3);
    const state = { cam, sun, vpNJ, eye: cam.eye, planes: planesOf(vpNJ), fs };
    return state;
  }

  const gbufAttach = () => ({
    colorAttachments: [g.albedoView, g.normalView, g.matView, g.motionView].map((view) => ({ view, loadOp: "clear", storeOp: "store", clearValue: [0, 0, 0, 0] })),
    depthStencilAttachment: { view: g.depthView, depthLoadOp: "clear", depthStoreOp: "store", depthClearValue: 0 },
  });

  function render() {
    const st = updateUniforms();
    atmo.buildStatic(S.mie);
    const enc = device.createCommandEncoder();
    atmo.update(enc, prof);
    clouds.encodeShadow(enc, prof);
    scenery.stats.shadowTris = 0;
    for (let k = 0; k < 4; k++) {
      const pass = enc.beginRenderPass({ colorAttachments: [], depthStencilAttachment: { view: shadowViews[k], depthLoadOp: "clear", depthStoreOp: "store", depthClearValue: 0 }, timestampWrites: prof.writes("shadow" + k) });
      if (!SKIP.has("shadow")) {
        if (!SKIP.has("terrain")) terrain.drawShadow(pass, k);
        if (!SKIP.has("scenery")) scenery.drawShadow(pass, k, cascades[k].centre, cascades[k].r, st.sun);
        if (!SKIP.has("aircraft")) aircraft.drawShadow(pass, k);
      }
      pass.end();
    }
    {
      const pass = enc.beginRenderPass({ ...gbufAttach(), timestampWrites: prof.writes("gbuffer") });
      // Planes are camera-relative: hand the scenery a camera at the origin's equivalent by shifting the test.
      if (!SKIP.has("terrain")) terrain.draw(pass);
      if (!SKIP.has("scenery")) scenery.draw(pass, st.eye, st.planes.map((p) => [p[0], p[1], p[2], p[3] - (p[0] * st.eye[0] + p[1] * st.eye[1] + p[2] * st.eye[2])]));
      if (!SKIP.has("aircraft")) aircraft.draw(pass, S.cam);
      pass.end();
    }
    lighting.encode(enc, prof);
    {
      const pass = enc.beginRenderPass({ colorAttachments: [{ view: lighting.hdrView, loadOp: "load", storeOp: "store" }], depthStencilAttachment: { view: g.depthView, depthReadOnly: true }, timestampWrites: prof.writes("forward") });
      if (!SKIP.has("lights")) lights.draw(pass);
      if (!SKIP.has("aircraft")) aircraft.drawForward(pass, S.cam);
      pass.end();
    }
    clouds.encode(enc, prof);
    post.encode(enc, gpu.context.getCurrentTexture().createView(), prof);
    prof.resolve(enc);
    device.queue.submit([enc.finish()]);
    prev = { vpNJ: st.vpNJ, eye: st.eye, fs: st.fs };
    S.frame++;
    if (!flight.fly) status(`frame ${S.frame} cam ${S.cam} exp ${S.exposure.toExponential(2)} err ${gpu.errors.length}`);
  }

  // ---- exposure ----
  async function meterAndAdapt(instant = false) {
    const m = await post.meter();
    if (!m || !S.autoExposure) return m;
    // Scene log-average luminance in cd/m^2, then the exposure that puts it at middle grey (with compensation).
    const scene = m.logAvg / S.exposure;
    const target = 0.16 / Math.max(scene, 1e-3) * 2 ** S.ev;
    S.exposure = instant ? target : S.exposure * (target / S.exposure) ** 0.25;
    return m;
  }

  // ---- loop ----
  let last = performance.now(), gpuMs = null;
  const frameTimes = [];
  async function tick(now) {
    const dt = Math.min((now - last) / 1000, 0.1); last = now;
    frameTimes.push(now); if (frameTimes.length > 600) frameTimes.shift();
    if (flight.fly) flight.fly.frame(now); else if (S.playing) { flight.step(dt); S.time += dt; }
    render();
    flight.fly?.after();
    meterAndAdapt();
    prof.read().then((t) => { if (t) { gpuMs = t; flight.fly?.gpu(t); } });
    if (!S.stopped) requestAnimationFrame(tick);
  }

  const settle = async (frames = 24) => {
    // Converge exposure and the TAA history on a still frame.
    for (let i = 0; i < frames || !terrain.farShadowDone(); i++) { render(); await device.queue.onSubmittedWorkDone(); await meterAndAdapt(i < 6); }
  };
  window.hero = {
    S, gpu, world, objects, flight, model, scenery, PASSES, clouds,
    ready: (async () => { await imageryReady; status(`ready in ${((performance.now() - t0) / 1000).toFixed(1)} s`); return true; })(),
    errors: () => gpu.errors.slice(),
    stop() { S.stopped = true; },
    start() { if (S.stopped) { S.stopped = false; requestAnimationFrame(tick); } },
    set(o) { Object.assign(S, o); },
    camera(name, o = {}) { S.cam = name; Object.assign(CAMERAS[name] ?? {}, o); prev = null; clouds.resetHistory(); },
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
      const passes = Object.fromEntries(Object.entries(pass).map(([k, v]) => [k, { median: q(v, 0.5), p95: q(v, 0.95), n: v.length }]));
      const gpuSum = Object.values(passes).reduce((s, p) => s + p.median, 0);
      return { n, res: [OW, OH], render: [RW, RH], total: { median: q(total, 0.5), p95: q(total, 0.95) }, cpu: { median: q(cpu, 0.5), p95: q(cpu, 0.95) }, gpuPassSumMedian: gpuSum, passes, stats: { ...scenery.stats }, adapter: gpu.info, features: [...gpu.features] };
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
