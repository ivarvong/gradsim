// Observer mode: no aircraft and no physics stepping. An eye at a place, looking along a bearing, with a clock the
// user runs (an instant, "now", time-lapse forwards and backwards). The flight page (index.html) hands over to this
// module when the URL names a place, a preset or mode=observe; the core is not loaded, so physics, replay and both
// fingerprints are untouched. Phone portrait first: the readout at the top, the time bar under the thumbs.
import { loadWorld, localFrame, relate } from "./world.js";
import { createSky } from "./sky.js";
import { createRenderer, newCamera } from "./render.js";
import { regionOf, presetsOf, supports, regionBase } from "./regions.js";
import {
  createClock, observerCamera, focalFor, viewFromParams, clockText, refractedDisc, moonOrientation, seaDip,
  RATES, FOV, TERRESTRIAL_K, REFRACTION,
} from "./observer.js";
import { direction } from "./gfx/light.js";
import { phaseAngle, lommelSeeligerDiscMean } from "./gfx/moon.js";
import { frameTimes, frameProfile } from "./gfx/frametime.js";
import { createGyro } from "./gyro.js";
import { deviceClass } from "./gfx/quality.js";
import { createGovernor } from "./gfx/governor.js";
import { buildUrl } from "./scene.js";

const RAD = Math.PI / 180;
const STYLE = `
  #obsTop { position: fixed; left: calc(env(safe-area-inset-left, 0px) + 8px); top: calc(env(safe-area-inset-top, 0px) + 8px);
    right: calc(env(safe-area-inset-right, 0px) + 8px); pointer-events: none; display: flex; flex-direction: column; gap: 3px; align-items: flex-start; }
  #obsTop div { background: var(--surface); border-radius: 6px; padding: 2px 8px; font: 600 12px/1.35 var(--font); white-space: pre; -webkit-backdrop-filter: blur(14px); backdrop-filter: blur(14px); }
  #obsBar { position: fixed; left: calc(env(safe-area-inset-left, 0px) + 8px); right: calc(env(safe-area-inset-right, 0px) + 8px);
    bottom: calc(env(safe-area-inset-bottom, 0px) + 8px); display: flex; flex-direction: column; gap: 8px; }
  #obsBar .row { display: flex; gap: 8px; } #obsBar .row button { flex: 1 1 0; }
  #obsScrub { width: 100%; height: 36px; accent-color: var(--cyan); touch-action: none; }
  #obsMenu { position: fixed; display: none; flex-direction: column; gap: 8px; overflow-y: auto; touch-action: pan-y;
    top: calc(env(safe-area-inset-top, 0px) + 8px); bottom: calc(env(safe-area-inset-bottom, 0px) + 8px); left: 50%; transform: translateX(-50%);
    width: min(420px, calc(100% - 16px)); max-height: max-content; box-sizing: border-box; padding: 16px; background: var(--surface-strong); z-index: 10;
    border: 1px solid var(--hair); border-radius: 16px; -webkit-backdrop-filter: blur(24px); backdrop-filter: blur(24px); }
  #obsMenu.open { display: flex; } #obsMenu .row { display: flex; gap: 6px; } #obsMenu .row > button { flex: 1 1 0; }
  #obsMenu h2 { font: 700 11px/1 var(--font); letter-spacing: .08em; text-transform: uppercase; color: var(--dim); margin: 8px 0 0; }
  #obsMenu label { background: var(--panel); border: 1px solid var(--line); border-radius: var(--radius); display: flex; align-items: center; gap: 10px; min-height: 44px; padding: 0 10px; }
  #obsKeys { opacity: .7; font-size: 11px; } @media (pointer: coarse) { #obsKeys { display: none; } }
`;

export async function runObserver({ params, scene, sceneCanvas, touch, showMsg }) {
  const $ = (id) => document.getElementById(id);
  const fetchJson = async (url) => { const r = await fetch(url); if (!r.ok) throw new Error(url + ": " + r.status); return r.json(); };
  const bytes = async (url) => { const r = await fetch(url); if (!r.ok) throw new Error(url + ": " + r.status); return r.arrayBuffer(); };
  const regions = await fetchJson("world/regions.json");
  const presets = presetsOf(regions);
  const want = viewFromParams(params, presets);
  const region = regionOf(regions, want.place);
  if (!supports(region, "observe")) throw new Error(`region ${region.id} has no observer mode`);
  const base = regionBase("world/", region);
  const world = await loadWorld(base, bytes, fetchJson);
  const tile = world.tile;
  // The eye: the URL's or preset's place, else the region's focus; heights above the ellipsoid, sea level or ground.
  let lat = want.lat ?? region.focus.lat, lon = want.lon ?? region.focus.lon;
  let g = tile.ground(lat, lon);
  const ref = want.heightRef, h0 = want.height ?? 1.7;
  let hEll = ref === "msl" ? h0 + g.geoid : ref === "ground" ? g.height + h0 : h0;
  let eyeMsl = hEll - g.geoid;
  // The scene is anchored on the ground under the eye: its tangent plane is the eye's horizontal.
  const anchor = { lat, lon, elevation: g.height };
  const device = deviceClass({ coarse: matchMedia("(pointer: coarse)").matches, anyCoarse: matchMedia("(any-pointer: coarse)").matches,
    touchPoints: navigator.maxTouchPoints ?? 0, ua: navigator.userAgent, shortSide: Math.min(screen.width || Infinity, screen.height || Infinity) });
  const moon = regions.sky?.moon_albedo;
  // Meteorological visibility (km): the URL's `vis`, else the preset's, else the renderer's default (60 km, CHOSEN).
  const preset = presets.find((p) => p.id === want.preset);
  const visibility = Number(params.get("vis")) || preset?.visibility || undefined;
  const renderer = createRenderer(sceneCanvas, world, anchor, { lat, lon }, {
    tier: params.get("quality"), device, base, visibility,
    observer: { k: TERRESTRIAL_K, near: 20, far: 170000, hide: { lat, lon },
      moonAlbedo: moon ? { url: "world/" + moon.file, near_side_mean: moon.near_side_mean } : null },
  });
  // A clear sky by default: the clouds are procedural (not weather) and would hide the event being watched.
  if (params.get("clouds") !== "1") renderer.setLayer("clouds", false);
  const sky = createSky(world.ephemerisBytes, world.manifest.ephemeris);
  let eyeNed = renderer.frame.toNed(lat, lon, hEll);
  /** Move the eye (checks and screenshots: a descent, a tour of the continent): heights as the URL's `ref`. */
  const placeEye = (p) => {
    lat = p.lat ?? lat; lon = p.lon ?? lon; g = tile.ground(lat, lon);
    const r = p.ref ?? ref, h = p.h ?? h0;
    hEll = r === "msl" ? h + g.geoid : r === "ground" ? g.height + h : h; eyeMsl = hEll - g.geoid;
    eyeNed = renderer.frame.toNed(lat, lon, hEll);
  };

  // ---- State: view and clock ----
  const view = { bearing: want.bearing, elevation: want.elevation, fov: want.fov };
  const startMs = want.utcMs ?? Date.now();
  const clock = createClock({ utcMs: startMs, rate: want.rate, live: want.live }, Date.now());
  let paused = false, pausedAt = null;
  const nowMs = () => (paused ? pausedAt : clock.now(Date.now()));
  const setRate = (r) => { if (paused) { paused = false; clock.set(pausedAt, Date.now()); } clock.setRate(r, Date.now()); ui(); publish(); };
  const setPaused = (on) => { if (on && !paused) { pausedAt = clock.now(Date.now()); paused = true; } else if (!on && paused) { clock.set(pausedAt, Date.now()); paused = false; } ui(); publish(); };
  const setTime = (ms) => { if (paused) pausedAt = ms; else clock.set(ms, Date.now()); renderer.jumped(); publish(); };
  const round = (n, d) => { const p = 10 ** d; return Math.round(n * p) / p; };
  const stamp = (ms) => new Date(ms).toISOString().replace(".000Z", "Z");
  function writeUrl() {
    const live = clock.live() && !paused;
    let ms = !edited && want.utcMs != null ? Math.round(want.utcMs / 1000) * 1000 : Math.round(nowMs() / 1000) * 1000;
    ms = Math.min(sky.to.getTime(), Math.max(sky.from.getTime(), ms));
    const url = buildUrl({
      kind: "observe", place: region.id, preset: want.preset,
      lat: round(lat, 5), lon: round(lon, 5), h: round(h0, 2), ref,
      bearing: round(view.bearing, 2), el: round(view.elevation, 2), fov: round(view.fov, 2),
      vis: visibility ?? null, time: live ? null : stamp(ms), rate: clock.rate(), live,
      tools: scene?.tools ?? {},
    });
    if (location.search !== url) history.replaceState(null, "", url);
  }
  let pubTimer = 0, edited = false;
  const publish = () => { edited = true; clearTimeout(pubTimer); pubTimer = setTimeout(writeUrl, 200); };

  // ---- DOM: hide the flight controls, add ours ----
  for (const id of ["quick", "topright", "thumbs", "trims", "menu", "inst", "systems", "brief"]) { const el = $(id); if (el) el.style.display = "none"; }
  document.title = "Observer: " + region.name;
  const style = document.createElement("style"); style.textContent = STYLE; document.head.append(style);
  const top = document.createElement("div"); top.id = "obsTop"; document.body.append(top);
  const lines = [0, 1, 2, 3, 4].map(() => { const d = document.createElement("div"); top.append(d); return d; });
  const bar = document.createElement("div"); bar.id = "obsBar";
  bar.innerHTML = `<input id="obsScrub" type="range" min="-10800" max="10800" step="1" value="0" aria-label="Time: three hours either side of the start">
    <div class="row"><button id="obsSlower" aria-label="Slower, or backwards">&laquo;</button><button id="obsRate" aria-label="Pause or run">1x</button>
    <button id="obsFaster" aria-label="Faster">&raquo;</button><button id="obsNow" aria-label="Now, in real time">Now</button><button id="obsMenuBtn">Menu</button></div>`;
  document.body.append(bar);
  const menu = document.createElement("div"); menu.id = "obsMenu"; menu.setAttribute("role", "dialog");
  document.body.append(menu);

  const tap = (el, f) => el.addEventListener("click", (e) => { e.preventDefault(); f(); });
  tap($("obsSlower"), () => setRate(RATES[Math.max(0, RATES.indexOf(nearestRate()) - 1)] || -1));
  tap($("obsFaster"), () => setRate(RATES[Math.min(RATES.length - 1, RATES.indexOf(nearestRate()) + 1)] || 1));
  tap($("obsRate"), () => setPaused(!paused));
  tap($("obsNow"), () => { paused = false; clock.goLive(Date.now()); renderer.jumped(); ui(); });
  tap($("obsMenuBtn"), () => openMenu(!menu.classList.contains("open")));
  const nearestRate = () => RATES.reduce((a, b) => (Math.abs(b - clock.rate()) < Math.abs(a - clock.rate()) ? b : a));
  const scrub = $("obsScrub");
  scrub.addEventListener("input", () => setTime(startMs + Number(scrub.value) * 1000));
  for (const ev of ["pointerdown", "touchstart"]) scrub.addEventListener(ev, (e) => e.stopPropagation());

  let fpsOn = params.get("fps") === "1";
  const frameClock = frameTimes(4), profile = frameProfile(4);
  let governor = null, govStep = null, govFrames = 0;
  if (device !== "desktop" && !params.get("quality") && params.get("governor") !== "0") { governor = createGovernor(renderer.tier()); govStep = governor.step(); }
  const presetUrl = (p) => `?preset=${encodeURIComponent(p.id)}` + (params.get("quality") ? `&quality=${params.get("quality")}` : "");
  const gyro = createGyro();
  let gyroBase = { bearing: 0, elevation: 0 };     // what the phone's reference orientation looks at (gyro.js)
  function buildMenu() {
    const h = (t) => { const e = document.createElement("h2"); e.textContent = t; return e; };
    const row = (...els) => { const r = document.createElement("div"); r.className = "row"; r.append(...els); return r; };
    const btn = (t, f, on = false) => { const b = document.createElement("button"); b.textContent = t; b.classList.toggle("on", on); tap(b, f); return b; };
    const items = [row(btn("Close", () => openMenu(false))), row(btn("Copy link", async () => {
      writeUrl();
      try { await navigator.clipboard.writeText(location.href); showMsg?.("Link copied."); }
      catch { showMsg?.(location.href); }
    }), btn("All modes", () => { location.assign(location.pathname); }))];
    items.push(h("Scenes"));
    for (const p of presets) items.push(row(btn(p.name, () => { location.search = presetUrl(p); }, p.id === want.preset)));
    items.push(h("Places"));
    for (const r of regions.regions) {
      const b = [btn("Look from " + r.name, () => { location.search = `?place=${r.id}`; }, r.id === region.id)];
      if (supports(r, "flight")) b.push(btn("Fly", () => { location.search = r.id === regions.default ? "?mode=flight" : `?mode=flight&place=${r.id}`; }));
      items.push(row(...b));
    }
    items.push(h("Look"));
    items.push(row(btn(gyro.on ? "Gyro look on" : "Gyro look off", async () => {
      if (gyro.on) gyro.disable();
      else { gyroBase = { bearing: view.bearing, elevation: view.elevation }; const why = await gyro.enable(); if (why !== null) showMsg?.(why); }
      buildMenu();
    }, gyro.on)));
    items.push(h("Graphics"));
    items.push(row(...["low", "medium", "high"].map((t) => btn(t, () => { governor?.disable(); renderer.setTier(t); buildMenu(); }, renderer.tier() === t))));
    items.push(row(btn(fpsOn ? "Frame time on" : "Frame time off", () => { fpsOn = !fpsOn; buildMenu(); }, fpsOn)));
    items.push(h("Layers"));
    for (const l of renderer.layers()) {
      const label = document.createElement("label"), box = document.createElement("input");
      box.type = "checkbox"; box.checked = l.on; box.title = l.source;
      box.addEventListener("change", () => renderer.setLayer(l.id, box.checked));
      label.append(box, l.label); items.push(label);
    }
    const keys = document.createElement("div"); keys.id = "obsKeys";
    keys.textContent = "Drag or arrows: look - wheel or +/-: zoom - [ ]: slower/faster - Space: pause - N: now - M: menu";
    items.push(keys);
    menu.replaceChildren(...items);
  }
  const openMenu = (open) => { if (open) buildMenu(); menu.classList.toggle("open", open); };

  // ---- Input: drag to look, pinch or wheel to zoom ----
  const pointers = new Map();
  let pinch = null;
  const clampView = () => {
    view.fov = Math.min(FOV.max, Math.max(FOV.min, view.fov));
    view.elevation = Math.min(89, Math.max(-89, view.elevation));
    view.bearing = ((view.bearing % 360) + 360) % 360;
  };
  touch.addEventListener("pointerdown", (e) => {
    touch.setPointerCapture(e.pointerId);
    if (menu.classList.contains("open")) { openMenu(false); return; }
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 2) { const [a, b] = [...pointers.values()]; pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), fov: view.fov }; }
  });
  touch.addEventListener("pointermove", (e) => {
    const p = pointers.get(e.pointerId);
    if (!p) return;
    if (pointers.size === 1) {
      const k = view.fov / innerHeight;          // degrees per CSS pixel
      // With gyro look on, a drag moves the direction the phone's reference orientation stands for.
      const t = gyro.on ? gyroBase : view;
      t.bearing -= (e.clientX - p.x) * k; t.elevation += (e.clientY - p.y) * k;
    }
    p.x = e.clientX; p.y = e.clientY;
    if (pointers.size === 2 && pinch) { const [a, b] = [...pointers.values()]; view.fov = pinch.fov * pinch.d / Math.max(Math.hypot(a.x - b.x, a.y - b.y), 1); }
    clampView();
  });
  const up = (e) => { pointers.delete(e.pointerId); if (pointers.size < 2) pinch = null; publish(); };
  touch.addEventListener("pointerup", up); touch.addEventListener("pointercancel", up);
  addEventListener("wheel", (e) => { if (e.target.closest("#obsMenu, #obsBar")) return; e.preventDefault(); view.fov *= Math.exp(e.deltaY * 0.0015); clampView(); publish(); }, { passive: false });
  addEventListener("keydown", (e) => {
    const k = view.fov / 10;
    if (e.code === "ArrowLeft") view.bearing -= k; if (e.code === "ArrowRight") view.bearing += k;
    if (e.code === "ArrowUp") view.elevation += k; if (e.code === "ArrowDown") view.elevation -= k;
    if (e.code === "Equal" || e.code === "NumpadAdd") view.fov /= 1.25; if (e.code === "Minus" || e.code === "NumpadSubtract") view.fov *= 1.25;
    if (e.code === "BracketLeft") $("obsSlower").click(); if (e.code === "BracketRight") $("obsFaster").click();
    if (e.code === "Space") setPaused(!paused); if (e.code === "KeyN") $("obsNow").click(); if (e.code === "KeyM") openMenu(!menu.classList.contains("open"));
    if (e.code.startsWith("Arrow") || e.code === "Space") e.preventDefault();
    clampView();
    publish();
  });

  // ---- The sky for the eye, with what observer mode adds (web/observer.js) ----
  const FLOOR = REFRACTION.floor;
  let skyNow = null, moonHidden = false;
  function skyAt(ms) {
    const date = new Date(ms);
    const s = sky.at(date, lat, lon, hEll, FLOOR);
    const md = refractedDisc(s.moon.trueAltitude, s.moonRadius), sd = refractedDisc(s.sun.trueAltitude, s.sunRadius);
    const toMoon = direction({ azimuth: s.moon.azimuth, altitude: s.moon.trueAltitude });
    const orient = moonOrientation(date, lat, lon, toMoon);
    const alpha = phaseAngle(direction(s.sun), direction(s.moon));
    s.observer = { moonR: moonHidden ? 1e-9 : s.moonRadius * RAD, moonRv: md.semiVertical * RAD, sunR: s.sunRadius * RAD, sunRv: sd.semiVertical * RAD,
      moonBody: orient.matrix, lsNorm: 1 / Math.max(lommelSeeligerDiscMean(alpha), 1e-3), orientation: orient, moonDisc: md, sunDisc: sd };
    skyNow = s;
    return s;
  }

  // ---- Frames ----
  const camera = newCamera();
  let W = 0, H = 0, DPR = 1;
  function resize() {
    DPR = Math.min(2, devicePixelRatio || 1); W = innerWidth; H = innerHeight;
    sceneCanvas.width = Math.round(W * DPR); sceneCanvas.height = Math.round(H * DPR);
  }
  resize();
  addEventListener("resize", resize);
  const fmt = (x, d = 2) => (x >= 0 ? " " : "") + x.toFixed(d);
  function ui() {
    $("obsRate").textContent = paused ? "Paused" : clock.live() ? "Live" : `${clock.rate()}x`;
    $("obsRate").classList.toggle("on", paused);
  }
  function readout(ms, s) {
    const c = clockText(ms, region.tz);
    lines[0].textContent = `${c.local}   ${c.utc}`;
    lines[1].textContent = `Look ${view.bearing.toFixed(1)}° el ${fmt(view.elevation, 2)}°  fov ${view.fov.toFixed(view.fov < 10 ? 2 : 1)}°  ${paused ? "paused" : clock.live() ? "live" : clock.rate() + "x"}  vis ${renderer.visibility()} km`;
    lines[2].textContent = `Sun  az ${s.sun.azimuth.toFixed(2)}° alt ${fmt(s.sun.altitude)}° (true ${fmt(s.sun.trueAltitude)})`;
    lines[3].textContent = `Moon az ${s.moon.azimuth.toFixed(2)}° alt ${fmt(s.moon.altitude)}° (true ${fmt(s.moon.trueAltitude)})  ${(s.illuminated * 100).toFixed(1)}% lit`;
    if (fpsOn) {
      const t = frameClock.stats(), sc = renderer.sceneSize();
      lines[4].style.display = "";
      const c = renderer.counters(), cache = c.cache;
      lines[4].textContent = `${renderer.tier()}  frame ${t.median.toFixed(1)} ms  p95 ${t.p95.toFixed(1)}  p99 ${t.p99.toFixed(1)}  scene ${sc.size ? sc.size.join("x") : "-"}  governor ${governor ? governor.label() : "off"}\n`
        + `stream ${c.inFlight ?? 0} in flight  ${c.decoded ?? 0} decoded  ${c.uploaded ?? 0} up  ` + (cache ? `cache t${cache.terrain} c${cache.color} n${cache.night}  ` : "") + `worst up ${(c.worstUploadMs ?? 0).toFixed(1)} ms`;
    } else lines[4].style.display = "none";
  }
  let lastReadout = 0;
  function paint(force = false) {
    const ms = nowMs(), s = skyAt(ms);
    observerCamera(eyeNed, view.bearing, view.elevation, camera);
    // An eye moved away from the scene's anchor (sim.set with lat, lon): bearing and elevation are the eye's own.
    if (Math.abs(lat - anchor.lat) > 1e-6 || Math.abs(lon - anchor.lon) > 1e-6) {
      const m = relate(localFrame(lat, lon, hEll), renderer.frame).rotation;
      for (const v of [camera.fwd, camera.right, camera.down]) { const a = [v[0], v[1], v[2]]; for (let i = 0; i < 3; i++) v[i] = m[i * 3] * a[0] + m[i * 3 + 1] * a[1] + m[i * 3 + 2] * a[2]; }
    }
    renderer.draw(camera, W, H, focalFor(view.fov, H), H / 2, s, (ms - startMs) / 1000, new Date(ms), null);
    const real = performance.now();
    if (force || real - lastReadout > 120) {
      readout(ms, s); lastReadout = real;
      if (document.activeElement !== scrub) scrub.value = String(Math.max(-10800, Math.min(10800, Math.round((ms - startMs) / 1000))));
    }
  }
  function frame(now) {
    frameClock.tick(now); profile.tick(now);
    if (governor && ++govFrames % 30 === 0) {
      const step = governor.update(now, frameClock.stats());
      if (step !== govStep) { govStep = step; renderer.setTier(step.tier, step.scale ?? 1); }
    }
    const turned = gyro.turn();
    if (turned) { view.bearing = gyroBase.bearing + turned.yaw * 180 / Math.PI; view.elevation = gyroBase.elevation + turned.pitch * 180 / Math.PI; clampView(); }
    paint();
    if (fpsOn) profile.record({ ...renderer.timing() }, { tiles: 0, cells: 0 });
    requestAnimationFrame(frame);
  }
  ui();
  showMsg(want.preset ? presets.find((p) => p.id === want.preset).name : region.name);
  setTimeout(() => showMsg(""), 3500);

  // For automated checks and screenshots: the same objects the page draws with.
  const project = (dir) => {
    // A unit direction (scene axes) to CSS pixels with the camera of the last frame.
    const f = renderer.frameState(); if (!f) return null;
    const m = f.viewProj, x = dir[0], y = dir[1], z = dir[2];
    const cx = m[0] * x + m[4] * y + m[8] * z, cy = m[1] * x + m[5] * y + m[9] * z, cw = m[3] * x + m[7] * y + m[11] * z;
    if (cw <= 0) return null;
    return { x: (cx / cw * 0.5 + 0.5) * W, y: (0.5 - cy / cw * 0.5) * H };
  };
  window.sim = {
    observer: true, region: () => region.id, presets: () => presets, regions: () => regions.regions,
    eye: () => ({ lat, lon, heightEllipsoid: hEll, heightMsl: eyeMsl, ground: g.height, geoid: g.geoid, seaDip: seaDip(eyeMsl) }),
    /** The view and clock: { bearing, elevation, fov, t (ISO or ms), rate, paused }; returns the current state. */
    set: (v = {}) => {
      if (v.lat !== undefined || v.lon !== undefined || v.h !== undefined) placeEye(v);
      if (v.bearing !== undefined) view.bearing = v.bearing; if (v.elevation !== undefined) view.elevation = v.elevation; if (v.fov !== undefined) view.fov = v.fov;
      clampView();
      if (v.t !== undefined) setTime(typeof v.t === "number" ? v.t : Date.parse(v.t));
      if (v.rate !== undefined) setRate(v.rate);
      if (v.paused !== undefined) setPaused(v.paused);
      return window.sim.state();
    },
    state: () => ({ ...view, t: new Date(nowMs()).toISOString(), rate: clock.rate(), live: clock.live(), paused }),
    sky: () => { const s = skyNow ?? skyAt(nowMs()); return { sun: s.sun, moon: s.moon, illuminated: s.illuminated, moonRadius: s.moonRadius, sunRadius: s.sunRadius, moonDisc: s.observer.moonDisc, sunDisc: s.observer.sunDisc, libration: s.observer.orientation.libration, axisFromVertical: s.observer.orientation.axisFromVertical, brightLimbFromVertical: s.brightLimbFromVertical }; },
    /** Where the renderer puts the Moon's (and Sun's) disc centre on screen, CSS pixels, from the last frame's matrices. */
    screenOf: (body) => { const s = skyNow; if (!s) return null; return project(direction(s[body])); },
    /** Screen position of a direction given as azimuth and apparent altitude (degrees). */
    project: (az, alt) => project(direction({ azimuth: az, altitude: alt })),
    capture: () => { renderer.snap(); paint(true); return sceneCanvas.toDataURL("image/png"); },
    settle: async (ms = 20000) => {
      // One frame sets the view; then streaming and mesh building run without drawing (a frame costs a second in a
      // software renderer), with a frame now and then so the layers see the view (the clouds' and water's history).
      const t0 = performance.now();
      paint(true);
      let n = 0;
      while (performance.now() - t0 < ms) {
        renderer.pump(64);
        if (++n % 8 === 0) paint();
        if (renderer.settled()) { paint(true); paint(true); return true; }
        await new Promise((r) => setTimeout(r, 15));
      }
      return false;
    },
    layers: () => renderer.layers(), layer: (id, on) => renderer.setLayer(id, on), inspect: (id) => renderer.inspect(id),
    tier: (name) => { if (name) { governor?.disable(); renderer.setTier(name); } return renderer.tier(); }, frameTimes: () => frameClock.stats(), fps: (on) => { fpsOn = on; },
    timing: () => renderer.timing(), menu: (open) => openMenu(open), device: () => device, unsettled: () => renderer.unsettled(),
    /** For the check that finds the drawn disc by difference (observer_check.py): draw without the Moon. */
    hideMoon: (on) => { moonHidden = !!on; },
  };
  writeUrl();
  requestAnimationFrame(frame);
}
