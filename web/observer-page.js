// Observer mode: no aircraft and no physics stepping. An eye at a place, looking along a bearing, with a clock the
// user runs (an instant, "now", time-lapse forwards and backwards). The flight page (index.html) hands over to this
// module when the URL names a place, a preset or mode=observe; the core is not loaded, so physics, replay and both
// fingerprints are untouched. Phone portrait first: the readout at the top, the time bar under the thumbs.
import { loadWorld, localFrame, relate } from "./world.js";
import { createSky } from "./sky.js";
import { newCamera } from "./camera.js";
import { heroSky, hazeOf, visibilityOf } from "./gfx/flight-renderer.js";
import { regionOf, presetsOf, supports, regionBase } from "./regions.js";
import {
  createClock, direction, observerCamera, focalFor, viewFromParams, clockText, refractedDisc, moonOrientation, seaDip,
  RATES, FOV, TERRESTRIAL_K, REFRACTION,
} from "./observer.js";
import { phaseAngle, lommelSeeligerDiscMean } from "./gfx/moon.js";
import { frameTimes, frameProfile } from "./gfx/frametime.js";
import { usageSwitch } from "./usage.js";
import { createGyro } from "./gyro.js";
import { deviceClass } from "./gfx/quality.js";
import { createGovernor } from "./gfx/governor.js";
import { buildUrl } from "./scene.js";
import { watchGraphics } from "./again.js";

const RAD = Math.PI / 180;
const ICON = {
  back: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14.5 6.5 8 12l6.5 5.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  fwd: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9.5 6.5 16 12l-6.5 5.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  play: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.8v12.4L18.2 12 8 5.8z" fill="currentColor"/></svg>`,
  menu: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 7h14M5 12h14M5 17h14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>`,
};
const STYLE = `
  #obsTop { position: fixed; z-index: 5; pointer-events: none; display: flex; flex-direction: column; gap: 8px; align-items: flex-start;
    left: calc(env(safe-area-inset-left, 0px) + 12px); top: calc(env(safe-area-inset-top, 0px) + 12px);
    width: min(320px, calc(100vw - env(safe-area-inset-left, 0px) - env(safe-area-inset-right, 0px) - 24px)); }
  #obsRead, #obsFps, #obsBar, #obsNotice { background: var(--surface); border: 1px solid var(--hair); border-radius: var(--radius);
    box-shadow: 0 10px 30px rgba(0, 0, 0, .28); -webkit-backdrop-filter: blur(22px) saturate(1.4); backdrop-filter: blur(22px) saturate(1.4); }
  #obsRead { padding: 12px 14px 11px; width: 100%; box-sizing: border-box; }
  #obsPlace { font: 600 11px/1 var(--font); letter-spacing: .12em; text-transform: uppercase; color: var(--dim); }
  #obsClock { margin-top: 4px; font: 600 32px/1 var(--font); letter-spacing: -.03em; font-variant-numeric: tabular-nums; }
  #obsSub { display: flex; flex-wrap: wrap; gap: 6px 10px; margin-top: 5px; font: 600 12px/1.3 var(--font); font-variant-numeric: tabular-nums; color: var(--dim); }
  #obsBodies { margin-top: 11px; display: grid; gap: 4px; font: 600 13px/1.25 var(--font); font-variant-numeric: tabular-nums; }
  #obsBodies div { display: grid; grid-template-columns: 44px 1fr; column-gap: 8px; align-items: baseline; }
  #obsBodies .k { color: var(--dim); font: 600 11px/1 var(--font); letter-spacing: .06em; text-transform: uppercase; }
  #obsStream { margin-top: 8px; font: 500 11px/1.3 var(--font); color: var(--dim); }
  #obsFps { padding: 8px 10px; font: 500 11px/1.35 var(--mono); white-space: pre-wrap; color: var(--dim); }
  #obsBar { position: fixed; z-index: 5; left: calc(env(safe-area-inset-left, 0px) + 12px); right: calc(env(safe-area-inset-right, 0px) + 12px);
    bottom: calc(env(safe-area-inset-bottom, 0px) + 12px); display: flex; flex-direction: column; gap: 2px; padding: 4px 10px 10px; }
  #obsBar .row { display: flex; gap: 6px; }
  #obsBar .row button { flex: 1 1 0; min-width: 44px; display: inline-flex; align-items: center; justify-content: center; gap: 6px; font-variant-numeric: tabular-nums; }
  #obsBar svg { width: 22px; height: 22px; display: block; }
  #obsScrub { -webkit-appearance: none; appearance: none; width: 100%; height: 44px; margin: 0; background: transparent; cursor: pointer; touch-action: none; }
  #obsScrub:focus-visible { outline: 2px solid var(--cyan); outline-offset: 2px; }
  #obsScrub::-webkit-slider-runnable-track { height: 3px; border-radius: 999px; background: rgba(255, 255, 255, .35); }
  #obsScrub::-webkit-slider-thumb { -webkit-appearance: none; appearance: none; width: 22px; height: 22px; margin-top: -9.5px; border-radius: 50%; background: #f4f6f8; box-shadow: 0 1px 4px rgba(0, 0, 0, .45); }
  #obsScrub::-moz-range-track { height: 3px; border: 0; border-radius: 999px; background: rgba(255, 255, 255, .35); }
  #obsScrub::-moz-range-thumb { width: 22px; height: 22px; border: 0; border-radius: 50%; background: #f4f6f8; }
  #obsNotice { position: fixed; z-index: 6; left: calc(env(safe-area-inset-left, 0px) + 12px); right: calc(env(safe-area-inset-right, 0px) + 12px);
    bottom: calc(env(safe-area-inset-bottom, 0px) + 148px); width: min(440px, calc(100vw - 24px)); padding: 14px 16px 12px; box-sizing: border-box; }
  #obsNotice h2 { margin: 0 0 6px; font: 600 15px/1.3 var(--font); letter-spacing: 0; text-transform: none; color: var(--ink); }
  #obsNotice p { margin: 0; font: 500 13px/1.45 var(--font); color: var(--dim); }
  #obsNotice .row { display: flex; justify-content: flex-end; margin-top: 12px; }
  #obsNotice .row button { flex: 0 0 auto; min-width: 72px; }
  #obsMenu { position: fixed; display: none; flex-direction: column; gap: 8px; overflow-y: auto; touch-action: pan-y; z-index: 12;
    top: calc(env(safe-area-inset-top, 0px) + 12px); bottom: calc(env(safe-area-inset-bottom, 0px) + 12px); left: 50%; transform: translateX(-50%);
    width: min(440px, calc(100% - 24px)); max-height: none;
    box-sizing: border-box; padding: 16px; background: var(--surface-strong); border: 1px solid var(--hair); border-radius: 16px;
    -webkit-backdrop-filter: blur(24px); backdrop-filter: blur(24px); }
  #obsMenu.open { display: flex; max-height: calc(100dvh - env(safe-area-inset-top, 0px) - env(safe-area-inset-bottom, 0px) - 24px); }
  #obsBar[hidden] { display: none !important; }
  #obsMenu .row { display: flex; gap: 6px; align-items: center; } #obsMenu .row > button { flex: 1 1 0; }
  #obsMenu h1 { font: 600 22px/1.2 var(--font); margin: 0; letter-spacing: -.02em; }
  #obsMenu h2 { font: 700 11px/1 var(--font); letter-spacing: .08em; text-transform: uppercase; color: var(--dim); margin: 8px 0 0; }
  #obsMenu label { background: var(--panel); border: 1px solid var(--line); border-radius: var(--radius); display: flex; align-items: center; gap: 10px; min-height: 44px; padding: 0 10px; }
  #obsKeys { opacity: .7; font-size: 11px; } @media (pointer: coarse) { #obsKeys { display: none; } }
  @media (max-height: 500px) {
    #obsClock { font-size: 22px; } #obsBodies { margin-top: 6px; }
    #obsNotice { top: calc(env(safe-area-inset-top, 0px) + 12px); bottom: auto; left: auto; width: min(340px, 48vw); }
  }
  @media (prefers-contrast: more) {
    #obsScrub::-webkit-slider-runnable-track, #obsScrub::-moz-range-track { background: #fff; height: 4px; }
    #obsPlace, #obsSub, #obsBodies .k, #obsNotice p { color: var(--ink); }
  }
`;

export async function runObserver({ params, scene, sceneCanvas, touch, showMsg }) {
  window.gradsimBoot?.mark("modules");
  const $ = (id) => document.getElementById(id);
  const fetchJson = async (url) => { const r = await fetch(url); if (!r.ok) throw new Error(url + ": " + r.status); return r.json(); };
  const bytes = async (url) => { const r = await fetch(url); if (!r.ok) throw new Error(url + ": " + r.status); return r.arrayBuffer(); };
  const regions = await fetchJson("world/regions.json");
  const presets = presetsOf(regions);
  const want = viewFromParams(params, presets, (id) => regions.regions.find((r) => r.id === id)?.focus);
  const region = regionOf(regions, want.place);
  if (!supports(region, "observe")) throw new Error(`region ${region.id} has no observer mode`);
  const base = regionBase("world/", region);
  window.gradsimBoot?.working("terrain");
  window.gradsimBoot?.working("ephemeris");
  const world = await loadWorld(base, bytes, fetchJson, (kind, phase) => {
    if (phase === "done" && (kind === "terrain" || kind === "ephemeris")) window.gradsimBoot?.mark(kind);
  });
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
  // Meteorological visibility (km): the URL's `vis`, else the preset's, else the renderer's clear air.
  const preset = presets.find((p) => p.id === want.preset);
  const visibility = Number(params.get("vis")) || preset?.visibility || undefined;
  globalThis.gradsimRefraction = TERRESTRIAL_K;   // before the shaders are written (lab/hero/data/frame.js EARTH_R)
  const [hero, surface, veg] = await Promise.all([import("./lab/hero/renderer.js"), import("./lab/hero/world/index.js"), import("./lab/hero/veg/index.js")]);
  const url = (path) => new URL(path, location.href).href;
  let tell = null, save = () => {};   // both are made further down
  watchGraphics({ save: () => save(), say: (t) => tell?.("The picture has stopped", t), phone: device !== "desktop" });
  const renderer = await hero.createHeroRenderer(sceneCanvas, {
    base: url(base), root: url("world/"), strict: true, aircraft: null, page: { world, anchor, controlGlass: null },
    // An eye high in a building stands inside it: that building is not drawn.
    observer: { hide: { lat, lon } },
    sceneryModules: [{ name: "surface", prepare: surface.prepareWorld, create: surface.worldModule }, { name: "vegetation", prepare: veg.prepareVegetation, create: veg.createVegetation }],
    vegetationModule: true, clouds: { weather: "scattered", quality: { tier: "high" } },
  });
  // A clear day over New York: the far shore of the photographs people take (docs/city-picture.md) is blue with the air's own scattering and not white with haze. CHOSEN, km.
  const CITY_AIR = 170;
  const air = heroSky(null, g.height - g.geoid); air.mie = visibility ? hazeOf(visibility) : world.manifest.citysky ? hazeOf(CITY_AIR) : air.mie;
  renderer.setSky(air);
  // A clear sky by default: the clouds are procedural (not weather) and would hide the event being watched.
  if (params.get("clouds") !== "1") renderer.setLayer("clouds", false);
  // Layers the link switches (`hide`, `show`), against the defaults above; a toggle in the menu is written back the same way.
  const layerDefault = Object.fromEntries(renderer.layers().map((l) => [l.id, l.on]));
  const noLayer = [...(scene?.hide ?? []), ...(scene?.show ?? [])].filter((id) => !(id in layerDefault));
  for (const id of scene?.hide ?? []) if (id in layerDefault) renderer.setLayer(id, false);
  for (const id of scene?.show ?? []) if (id in layerDefault) renderer.setLayer(id, true);
  const sky = createSky(world.ephemerisBytes, world.manifest.ephemeris);
  window.gradsimBoot?.working("buildings");
  window.gradsimBoot?.working("imagery");
  window.gradsimBoot?.watch(() => renderer.unsettled());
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
  // The URL's instant, then the nearest one the baked ephemeris can represent. The clock is built on the second, so
  // the scrubber cannot be moved back to a day the file does not contain.
  const rawMs = want.utcMs ?? Date.now();
  const spanFrom = sky.from.getTime(), spanTo = sky.to.getTime();
  const startMs = Math.min(spanTo, Math.max(spanFrom, rawMs));
  const outside = startMs !== rawMs;
  const clock = createClock({ utcMs: startMs, rate: want.rate, live: want.live && !outside, from: spanFrom, to: spanTo }, Date.now());
  // `paused=1`: the link is that instant, held.
  let paused = scene?.paused === true, pausedAt = paused ? startMs : null;
  const nowMs = () => (paused ? pausedAt : clock.now(Date.now()));
  const setRate = (r) => { if (paused) { paused = false; clock.set(pausedAt, Date.now()); } clock.setRate(r, Date.now()); ui(); publish(); };
  const setPaused = (on) => { if (on && !paused) { pausedAt = clock.now(Date.now()); paused = true; } else if (!on && paused) { clock.set(pausedAt, Date.now()); paused = false; } ui(); publish(); };
  const setTime = (ms) => { ms = Math.min(spanTo, Math.max(spanFrom, ms)); if (paused) pausedAt = ms; else clock.set(ms, Date.now()); renderer.jumped(); renderer.snap(); publish(); };   // the eye has had the time it takes
  const round = (n, d) => { const p = 10 ** d; return Math.round(n * p) / p; };
  const stamp = (ms) => new Date(ms).toISOString().replace(".000Z", "Z");
  /** `now`: Copy link. The link is then the instant on the clock, not the one the page was opened with. */
  function writeUrl(now = false) {
    const live = clock.live() && !paused;
    let ms = !edited && !now && want.utcMs != null ? Math.round(want.utcMs / 1000) * 1000 : Math.round(nowMs() / 1000) * 1000;
    ms = Math.min(sky.to.getTime(), Math.max(sky.from.getTime(), ms));
    const url = buildUrl({
      kind: "observe", place: region.id, preset: want.preset,
      lat: round(lat, 5), lon: round(lon, 5), h: round(h0, 2), ref,
      bearing: round(view.bearing, 2), el: round(view.elevation, 2), fov: round(view.fov, 2),
      vis: visibility ?? null, time: live ? null : stamp(ms), rate: clock.rate(), live, paused,
      hide: renderer.layers().filter((l) => !l.on && layerDefault[l.id]).map((l) => l.id),
      show: renderer.layers().filter((l) => l.on && !layerDefault[l.id]).map((l) => l.id),
      tools: scene?.tools ?? {},
    });
    if (location.search !== url) history.replaceState(null, "", url);
  }
  let pubTimer = 0, edited = false;
  save = () => writeUrl();
  const publish = () => { edited = true; clearTimeout(pubTimer); pubTimer = setTimeout(writeUrl, 200); };

  // ---- DOM: hide the flight controls, add ours ----
  for (const id of ["quick", "topright", "thumbs", "trims", "menu", "inst", "systems", "brief"]) { const el = $(id); if (el) el.style.display = "none"; }
  document.title = "Observer: " + region.name;
  const style = document.createElement("style"); style.textContent = STYLE; document.head.append(style);
  const top = document.createElement("div"); top.id = "obsTop";
  top.innerHTML = `<div id="obsRead"><div id="obsPlace"></div><div id="obsClock"></div><div id="obsSub"><span id="obsZone"></span><span id="obsWhen"></span></div><div id="obsBodies"><div><span class="k">Sun</span><span id="obsSun"></span></div><div><span class="k">Moon</span><span id="obsMoon"></span></div><div><span class="k">Look</span><span id="obsLook"></span></div></div><div id="obsStream" hidden></div></div><div id="obsFps" hidden></div>`;
  const placeName = { nyc: "New York", hpn: "Westchester", kbab: "Beale", bkl: "Cleveland", conus: "Continental US" };
document.body.append(top);
  $("obsPlace").textContent = placeName[region.id] || region.name;
  const bar = document.createElement("div"); bar.id = "obsBar";
  bar.innerHTML = `<input id="obsScrub" type="range" min="-10800" max="10800" step="1" value="0" aria-label="Time, within three hours and within the ephemeris">
    <div class="row"><button id="obsSlower" aria-label="Slower, or backwards">${ICON.back}</button><button id="obsRate" aria-label="Pause or run">1×</button>
    <button id="obsFaster" aria-label="Faster">${ICON.fwd}</button><button id="obsNow" aria-label="Now, in real time">Now</button>
    <button id="obsMenuBtn" aria-label="Menu">${ICON.menu}</button></div>`;
  document.body.append(bar);
  const scrubLimit = (ms) => Math.round((ms - startMs) / 1000);
  $("obsScrub").min = String(Math.max(-10800, scrubLimit(spanFrom)));
  $("obsScrub").max = String(Math.min(10800, scrubLimit(spanTo)));
  const notice = document.createElement("div");
  notice.id = "obsNotice"; notice.hidden = true; notice.setAttribute("role", "status");
  const noticeTitle = document.createElement("h2"), noticeBody = document.createElement("p");
  const noticeRow = document.createElement("div"); noticeRow.className = "row";
  const noticeOk = document.createElement("button");
  noticeOk.type = "button"; noticeOk.className = "primary"; noticeOk.textContent = "OK";
  noticeOk.addEventListener("click", () => { notice.hidden = true; });
  noticeRow.append(noticeOk); notice.append(noticeTitle, noticeBody, noticeRow);
  document.body.append(notice);
  const civil = (ms) => {
    const d = new Date(ms), p = (n) => String(n).padStart(2, "0");
    const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    return d.getUTCDate() + " " + months[d.getUTCMonth()] + " " + d.getUTCFullYear() + ", " + p(d.getUTCHours()) + ":" + p(d.getUTCMinutes()) + " UTC";
  };
  tell = (title, body) => { noticeTitle.textContent = title; noticeBody.textContent = body; notice.hidden = false; };
  const showNotice = (askedMs, shownMs, because) => {
    noticeTitle.textContent = "Outside the ephemeris";
    const range = civil(spanFrom) + " through " + civil(spanTo);
    noticeBody.textContent = because === "now"
      ? "The present (" + civil(askedMs) + ") is outside the baked ephemeris (" + range + "). Showing " + civil(shownMs) + "."
      : "This link asks for " + civil(askedMs) + ", outside the baked ephemeris (" + range + "). Showing " + civil(shownMs) + ".";
    notice.hidden = false;
  };
  if (outside) showNotice(rawMs, startMs, "link");
  const menu = document.createElement("div"); menu.id = "obsMenu"; menu.setAttribute("role", "dialog");
  document.body.append(menu);

  const tap = (el, f) => el.addEventListener("click", (e) => { e.preventDefault(); f(); });
  tap($("obsSlower"), () => setRate(RATES[Math.max(0, RATES.indexOf(nearestRate()) - 1)] || -1));
  tap($("obsFaster"), () => setRate(RATES[Math.min(RATES.length - 1, RATES.indexOf(nearestRate()) + 1)] || 1));
  tap($("obsRate"), () => setPaused(!paused));
  tap($("obsNow"), () => {
    const real = Date.now();
    if (!clock.goLive(real)) { showNotice(real, clock.now(real), "now"); setPaused(true); return; }
    paused = false; renderer.jumped(); ui();
  });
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
    const head = document.createElement("div"); head.className = "row";
    const title = document.createElement("h1"); title.textContent = "Menu"; title.style.flex = "1";
    const done = btn("Done", () => openMenu(false)); done.className = "primary"; done.style.flex = "0 0 96px";
    head.append(title, done);
    const items = [head, row(btn("Copy link", async () => {
      clearTimeout(pubTimer); writeUrl(true);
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
      box.addEventListener("change", () => { renderer.setLayer(l.id, box.checked); publish(); });
      label.append(box, l.label); items.push(label);
    }
    const usage = document.createElement("button"), note = document.createElement("p"); note.className = "usageNote";
    usageSwitch(usage, note); items.push(h("Privacy"), row(usage), note);
    const keys = document.createElement("div"); keys.id = "obsKeys";
    keys.textContent = "Drag or arrows: look - wheel or +/-: zoom - [ ]: slower/faster - Space: pause - N: now - M: menu";
    items.push(keys);
    menu.replaceChildren(...items);
  }
  const openMenu = (open) => { if (open) buildMenu(); menu.classList.toggle("open", open); bar.hidden = !!open; };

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
    s.observer = { moonR: s.moonRadius * RAD, moonRv: md.semiVertical * RAD, sunR: s.sunRadius * RAD, sunRv: sd.semiVertical * RAD,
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
  const num = (x, d) => x.toFixed(d) + "°";
  function ui() {
    const b = $("obsRate");
    if (paused) { b.innerHTML = ICON.play; b.setAttribute("aria-label", "Paused"); }
    else { const text = clock.live() ? "Live" : clock.rate() + "×"; b.textContent = text; b.setAttribute("aria-label", text); }
    b.classList.toggle("on", paused);
  }
  function readout(ms, s) {
    const c = clockText(ms, region.tz);
    const parsed = c.local.match(/^(.*),\s*(\d{2}:\d{2}:\d{2})\s+(\S+)$/);
    const year = new Date(ms).toLocaleString("en-US", { timeZone: region.tz, year: "numeric" });
    $("obsClock").textContent = parsed ? parsed[2] : c.local;
    $("obsZone").textContent = parsed ? parsed[3] : "";
    $("obsWhen").textContent = (parsed ? parsed[1] + ", " + year + "  ·  " : "") + c.utc.replace("Z", " UTC");
    $("obsSun").textContent = num(s.sun.azimuth, 1) + " az  ·  " + num(s.sun.altitude, Math.abs(s.sun.altitude) < 5 ? 2 : 1) + " el";
    $("obsMoon").textContent = num(s.moon.azimuth, 0) + " az  ·  " + num(s.moon.altitude, 0) + " el  ·  " + (s.illuminated * 100).toFixed(0) + "%";
    $("obsLook").textContent = num(view.bearing, 1) + "  ·  " + num(view.elevation, 1) + "  ·  " + num(view.fov, view.fov < 10 ? 2 : 1) + "  ·  " + Math.round(visibility ?? visibilityOf(air.mie)) + " km";
    const pending = renderer.unsettled();
    const streamName = { imagery: "photographs", globe: "horizon", clouds: "clouds", skyline: "buildings", objects: "buildings", horizon: "horizon", night: "lights", sky: "sky" };
    const words = [...new Set(pending.map((id) => streamName[id] || id))];
    $("obsStream").hidden = words.length === 0;
    if (words.length) $("obsStream").textContent = "Still streaming " + words.join(", ");
    const fps = $("obsFps");
    if (fpsOn) {
      const t = frameClock.stats(), sc = renderer.sceneSize();
      fps.hidden = false;
      const counts = renderer.counters(), cache = counts.cache;
      fps.textContent = `${renderer.tier()}  frame ${t.median.toFixed(1)} ms  p95 ${t.p95.toFixed(1)}  p99 ${t.p99.toFixed(1)}  scene ${sc.size ? sc.size.join("x") : "-"}  governor ${governor ? governor.label() : "off"}\n`
        + `stream ${counts.inFlight ?? 0} in flight  ${counts.decoded ?? 0} decoded  ${counts.uploaded ?? 0} up  ` + (cache ? `cache t${cache.terrain} c${cache.color} n${cache.night}  ` : "") + `worst up ${(counts.worstUploadMs ?? 0).toFixed(1)} ms`;
    } else fps.hidden = true;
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
    renderer.draw(camera, W, H, focalFor(view.fov, H), H / 2, moonHidden ? { ...s, moon: null } : s, (ms - startMs) / 1000, new Date(ms), null);
    const real = performance.now();
    if (force || real - lastReadout > 120) {
      readout(ms, s); lastReadout = real;
      if (document.activeElement !== scrub) scrub.value = String(Math.max(Number(scrub.min), Math.min(Number(scrub.max), Math.round((ms - startMs) / 1000))));
    }
  }
  let bootedFrame = false;
  function frame(now) {
    frameClock.tick(now); profile.tick(now);
    if (!paused && !clock.live() && clock.rate() !== 0) {
      const t = clock.now(Date.now());
      if (t <= spanFrom || t >= spanTo) { clock.setRate(0, Date.now()); setPaused(true); }
    }
    if (governor && ++govFrames % 30 === 0) {
      const step = governor.update(now, frameClock.stats());
      if (step !== govStep) { govStep = step; renderer.setTier(step.tier, step.scale ?? 1); }
    }
    const turned = gyro.turn();
    if (turned) { view.bearing = gyroBase.bearing + turned.yaw * 180 / Math.PI; view.elevation = gyroBase.elevation + turned.pitch * 180 / Math.PI; clampView(); }
    paint();
    if (!bootedFrame) {
      bootedFrame = true; window.gradsimBoot?.frame();
      // The first frame compiles the shaders, which takes seconds. The link's instant is where the picture starts, so a
      // clock that is not following the wall starts counting here, not when the page began to load.
      if (!clock.live() && !paused && !edited) clock.set(startMs, Date.now());
      if (noLayer.length) showMsg?.(`This place has no layer “${noLayer.join("”, “")}”. The rest of the link was opened.`);
    }
    if (fpsOn) profile.record({ ...renderer.timing() }, { tiles: 0, cells: 0 });
    requestAnimationFrame(frame);
  }
  ui();

  // For automated checks and screenshots: the same objects the page draws with.
  const project = (dir) => {
    // A unit direction (scene axes) to CSS pixels with the camera of the last frame.
    const on = (axis) => -axis[0] * dir[2] + axis[1] * dir[0] - axis[2] * dir[1],   // (north, east, down) with (east, up, south)
      ahead = on(camera.fwd), f = focalFor(view.fov, H);
    return ahead <= 0 ? null : { x: W / 2 + f * on(camera.right) / ahead, y: H / 2 + f * on(camera.down) / ahead };
  };
  window.sim = {
    observer: true, renderer: () => "hero", pause: setPaused, scene() {}, region: () => region.id, presets: () => presets, regions: () => regions.regions,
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
    ephemeris: () => ({ from: sky.from.toISOString(), to: sky.to.toISOString(), outside }),
    /** The sky of one hour, for drawing the view of a photograph: clouds (lab/hero/clouds/weather.js, null for none) and the visibility in km. */
    weather: ({ clouds = null, vis = null } = {}) => { renderer.setLayer("clouds", !!clouds); renderer.setSky({ ...(clouds ? { clouds } : {}), mie: vis ? hazeOf(vis) : air.mie }); },
    tonemap: (id) => renderer.setTonemap(id),
    /** For the check that finds the drawn disc by difference (observer_check.py): draw without the Moon. */
    hideMoon: (on) => { moonHidden = !!on; },
  };
  writeUrl();
  requestAnimationFrame(frame);
}
