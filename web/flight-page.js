import { loadCore, quantise, Recorder, Replay, parseLog, c172Wire } from "./sim-host.js";
import { loadWorld, runwayEnd, localFrame, relate, finalApproach } from "./world.js";
import { createSky } from "./sky.js";
import { createAutopilot } from "./autopilot.js";
import { createSr71Page } from "./sr71-page.js";
import { loadCoarsePhysics } from "./world/conus.js";
import { createRenderer, cameraFromSnapshot, newCamera } from "./render.js";
import { readPanel, readSystems, panelConfig, panelState, parseSetting, settingFor, SETTING } from "./instruments.js";
import { createRadio } from "./nav.js";
import { layoutPanel, createPanel, paletteFor } from "./panel.js";
import { createPapiOverlay } from "./papi-overlay.js";
import { frameTimes, frameProfile } from "./gfx/frametime.js";
import { VIEWS, viewCamera, defaultView, SILL_TAN, look, recentre, looksAround, placeTower } from "./camera.js";
import { createSound } from "./sound.js";
import { deviceClass } from "./gfx/quality.js";
import { createGovernor } from "./gfx/governor.js";
import { createGyro } from "./gyro.js";
import { installGlCounters } from "./bench.js";
import { gatherFacts, reportLines, drawReportPanel } from "./gfx/report.js";
import { annunciator, systemAlerts, drawModes, drawAnnunciationLine, drawCaption, drawLever, drawTrimScale } from "./hud-status.js";
import { visualAircraft, scaffolded, scaffoldBody, FRAMING, SR71_EYE_BODY, C172_EYE_BODY, cockpitBoresight, cockpitFocal } from "./camera.js";
import { buildUrl, SCENARIOS } from "./scene.js";
import { trimCruise } from "./spawn-trim.js";
import { chooseCore, wantsCurrentCore, kinematicNote } from "./core-archive.js";
import { encodeState, decodeState, readHeader, headerMismatch, mismatchError, packPanel, unpackPanel, heldControls, encodeLog, decodeLog, URL_LIMIT } from "./state-url.js";
import { shape, keyAxis, readDevice, primaryDevice, deviceActive } from "./stick.js";
import { facesClear } from "./aircraft/c172-cabin.js";

// Where to start: an airport and runway end from the baked FAA data, parked on it or on final to it.
const START = { airport: "HPN", runway: "16" };
const KT = 0.514444, FT = 0.3048, DEG = Math.PI / 180;
// On final: one nautical mile out on the published visual glide path, at 70 kt, flaps up. Power and trim that give
// about 62 kt and a 3-degree descent hands off for the first seconds in this simulator (CALIBRATED by flying it, not
// from a handbook; the c172 branch's model holds 62 kt where the old one held 70: flaps are the pilot's to lower).
const FINAL = { distance: 1852, speed: 70 * KT, throttle: 0.25, trim: 0.2 };
let PLACES = null;         // { runway, final }: spawn places filled from the world manifest
let where = "runway";      // which of PLACES the next reset uses
let PLACE = null;          // the place the current flight started from
let toScene = null;        // relates the core's anchor frame to the scene frame
const camera = newCamera();
// The view: from the pilot's eye or outside (camera.js); the aircraft's controls as last flown, for its control surfaces.
const view = { mode: "cockpit", yaw: 0, pitch: 0, distance: 16, height: 3.5, towerEye: null };
const sound = createSound();
const viewCam = newCamera();
let flownControls = null;

// #c takes the touches; it is not drawn on (1 x 1 pixels). The HUD is drawn on the instruments' canvas (#inst), which is
// backed at up to 3x: one 2D canvas the size of the screen instead of two (5.4 MB less on a 393 x 852 phone at 2x).
const canvas = document.getElementById("c");
let ctx = null;
const $ = (id) => document.getElementById(id);
const showMsg = (t) => { $("msg").textContent = t; $("msg").style.display = t ? "block" : "none"; };
addEventListener("gamepadconnected", (e) => {
  showMsg((e.gamepad.mapping === "standard" ? "Gamepad" : "HOTAS") + " connected. The bindings are in the menu.");
});

// ---- Input: produces analogue control positions, nothing else --------------
const keys = new Set();
const input = { pitch: 0, roll: 0, rudder: 0, trim: 0, throttle: 0, brake: 0 };
const stick = { id: null, ox: 0, oy: 0, x: 0, y: 0 };
// Look-around (cockpit) and orbit (chase) by dragging the upper part of the screen or with the right mouse button;
// the head recentres on release, a double tap recentres the orbit too (camera.js look, recentre, looksAround).
const head = { id: null, x: 0, y: 0, lastTap: 0, held: false };
const lever = { id: null };
let brakeHeld = false;
const nudgeTrim = (d) => { input.trim = Math.max(-1, Math.min(1, input.trim + d)); };
let padHeld = {};
// The Cessna's cockpit controls beyond stick, rudder, throttle and trim (schema 7 controls, by name): the flap lever's
// detent (0..3 for 0, 10, 20, 30 degrees), mixture (1 full rich .. 0 idle cut-off), carburettor heat, the magneto
// switch and the fuel selector (named positions from the schema), the starter held, differential toe brakes.
const cab = { flaps: 0, mixture: 1, heat: 0, mags: "both", fuel: "both", startUntil: 0, brakeLeft: false, brakeRight: false };
const MAGS = ["both", "left", "right", "off"], FUELS = ["both", "left", "right", "off"];
const nextOf = (list, v) => list[(list.indexOf(v) + 1) % list.length];
const flapStep = (d) => { cab.flaps = Math.max(0, Math.min(3, cab.flaps + d)); paintCockpit(); };
const cycleMix = () => { cab.mixture = cab.mixture > 0.95 ? 0.85 : cab.mixture > 0.8 ? 0.7 : 1; paintCockpit(); };
function paintCockpit() {
  $("flapUp").textContent = "Flap↑"; $("flapDn").textContent = "Flap↓"; $("flapDn").title = `lever at ${[0, 10, 20, 30][cab.flaps]} deg`;
  $("heat").classList.toggle("on", cab.heat > 0); $("mix").textContent = cab.mixture >= 0.995 ? "Rich" : cab.mixture < 0.05 ? "Cut" : `Mix ${Math.round(cab.mixture * 100)}`;
  $("mags").textContent = cab.startUntil > performance.now() ? "START" : "Mag " + { both: "B", left: "L", right: "R", off: "Off" }[cab.mags];
  $("fuel").textContent = "Fuel " + { both: "B", left: "L", right: "R", off: "Off" }[cab.fuel];
  $("mHeat").classList.toggle("on", cab.heat > 0);
}

addEventListener("keydown", (e) => {
  sound.resume();
  if (e.target instanceof HTMLTextAreaElement) return;
  // Held keys repeat; switches must not toggle back and forth while held.
  if (e.repeat && /^(Space|Escape|Key[MIRPLQTFCGYHNUKVXJO]|Digit[0-9])$/.test(e.code)) { e.preventDefault(); return; }
  keys.add(e.code);
  if (sr71?.key(e.code, e.repeat)) { e.preventDefault(); return; }   // ?vehicle=sr71: its own switches
  if (e.code === "KeyR") { reset(); noteFlight(); }
  if (e.code === "KeyP") startReplay();
  if (e.code === "KeyL") showLog();
  if (e.code === "KeyO") copyLink();
  if (e.code === "KeyQ") toggleAutopilot();
  if (e.code === "KeyT") {
    if (sky && core) {
      const next = new Date(epoch.getTime() + core.get("tick") / core.schema.tick_hz * 1000 + (skyShift + 1) * 3600000);
      if (!sky.covers(next)) { showMsg("The ephemeris ends " + sky.to.toISOString().slice(0, 10) + ".\nThe clock stays inside it."); }
      else { skyShift += 1; timeTouched = true; noteFlight(); }
    } else { skyShift += 1; timeTouched = true; noteFlight(); }
  }
  if (e.code === "KeyF") switchStart();
  if (e.code === "KeyC") cycleView();
  if (/^Digit[0-9]$/.test(e.code)) toggleLayer((Number(e.code.slice(5)) + 9) % 10);
  if (e.code === "BracketLeft") nudgeTrim(-0.02);
  if (e.code === "BracketRight") nudgeTrim(0.02);
  if (briefShown && (e.code === "Space" || e.code === "Enter")) { closeBrief(); setPaused(false); e.preventDefault(); return; }
  if (e.code === "Space") setPaused(!paused);
  if (e.code === "KeyM") openMenu(!menuOpen());
  if (e.code === "KeyI") setInstruments(!instrumentsOn);
  if (e.code === "Minus") nudgeSetting(-1);
  if (e.code === "Equal") nudgeSetting(1);
  if (e.code === "Escape") openMenu(false);
  if (!sr71) {
    if (e.code === "KeyG") flapStep(1);
    if (e.code === "KeyY") flapStep(-1);
    if (e.code === "KeyH") { cab.heat = cab.heat ? 0 : 1; paintCockpit(); }
    if (e.code === "KeyN") { cab.mags = nextOf(MAGS, cab.mags); paintCockpit(); }
    if (e.code === "KeyU") { cab.fuel = nextOf(FUELS, cab.fuel); paintCockpit(); }
    if (e.code === "KeyK") panelCfg.cageDg = true;
    // The nav radio: V cycles VOR, ILS, GPS; X the tuned station; comma and period the OBS; J a GPS direct-to.
    if (e.code === "KeyV") radio.mode(e.shiftKey ? -1 : 1);
    if (e.code === "KeyX") radio.step(e.shiftKey ? -1 : 1);
    if (e.code === "Comma") radio.obs(e.shiftKey ? -10 : -1);
    if (e.code === "Period") radio.obs(e.shiftKey ? 10 : 1);
    if (e.code === "KeyJ") radio.directTo({ lat: core.get("lat") * 180 / Math.PI, lon: core.get("lon") * 180 / Math.PI });
  }
  if (e.code.startsWith("Arrow") || e.code === "Space") e.preventDefault();
});
addEventListener("keyup", (e) => keys.delete(e.code));

const leverRect = () => layout.lever;
const setLever = (y) => { const r = leverRect(); input.throttle = Math.min(1, Math.max(0, 1 - (y - r.y) / r.h)); };
/** The lever's touch zone: its rectangle widened for a thumb, to the screen edge on the right. */
const onLever = (x, y) => { const r = leverRect(); return x >= r.x - 20 && y >= r.y - 16 && y <= r.y + r.h + 16; };
canvas.addEventListener("pointerdown", (e) => {
  sound.resume();
  canvas.setPointerCapture(e.pointerId);
  if (menuOpen()) { openMenu(false); return; }
  if (onLever(e.clientX, e.clientY)) { lever.id = e.pointerId; setLever(e.clientY); }
  else if (head.id === null && (e.button === 2 || looksAround(view.mode, e.clientY, layout.cy))) {
    head.id = e.pointerId; head.x = e.clientX; head.y = e.clientY; head.held = true;
    const now = performance.now();
    if (now - head.lastTap < 300) gyro.recentre();
    if (now - head.lastTap < 300) Object.assign(view, view.mode === "chase" ? { yaw: 0, height: FRAMING[VISUAL].height } : FRAMING[VISUAL].rest);
    head.lastTap = now;
  }
  else if (stick.id === null) { stick.id = e.pointerId; stick.ox = e.clientX; stick.oy = e.clientY; stick.x = stick.y = 0; }
});
canvas.addEventListener("pointermove", (e) => {
  if (e.pointerId === lever.id) setLever(e.clientY);
  if (e.pointerId === head.id) { Object.assign(view, look(view, e.clientX - head.x, e.clientY - head.y)); head.x = e.clientX; head.y = e.clientY; }
  if (e.pointerId === stick.id) {
    stick.x = Math.max(-1, Math.min(1, (e.clientX - stick.ox) / 70));
    stick.y = Math.max(-1, Math.min(1, (e.clientY - stick.oy) / 70));
  }
});
const release = (e) => {
  if (e.pointerId === lever.id) lever.id = null;
  if (e.pointerId === head.id) { head.id = null; head.held = false; }
  if (e.pointerId === stick.id) { stick.id = null; stick.x = stick.y = 0; }
};
canvas.addEventListener("pointerup", release);
canvas.addEventListener("pointercancel", release);

const press = (id, down, up) => {
  const b = $(id);
  b.addEventListener("pointerdown", (e) => { e.preventDefault(); down(b); });
  if (up) for (const ev of ["pointerup", "pointercancel", "pointerleave"]) b.addEventListener(ev, () => up(b));
};
press("brake", (b) => { brakeHeld = true; b.classList.add("on"); }, (b) => { brakeHeld = false; b.classList.remove("on"); });
press("trimUp", () => nudgeTrim(0.02));
press("flapUp", () => flapStep(-1));
press("flapDn", () => flapStep(1));
press("heat", () => { cab.heat = cab.heat ? 0 : 1; paintCockpit(); });
press("mix", () => cycleMix());
press("mags", () => { cab.mags = nextOf(MAGS, cab.mags); paintCockpit(); });
press("fuel", () => { cab.fuel = nextOf(FUELS, cab.fuel); paintCockpit(); });
press("trimDn", () => nudgeTrim(-0.02));
press("ap", () => toggleAutopilot());
press("pause", () => setPaused(!paused));
press("menuBtn", () => openMenu(!menuOpen()));
// Menu items act on release (click), so a scroll of the menu does not press them.
const tap = (id, f) => $(id).addEventListener("click", (e) => { e.preventDefault(); f($(id)); });
tap("resume", () => openMenu(false));
tap("reset", () => { reset(); noteFlight(); openMenu(false); });
tap("replay", () => { startReplay(); openMenu(false); });
tap("log", () => { openMenu(false); showLog(); });
tap("time", () => {
  // The baked DE440 has a finite span (sky.js). Past the end the button does nothing: the clock cannot show a day the ephemeris does not cover.
  if (sky && core) {
    const next = new Date(epoch.getTime() + core.get("tick") / core.schema.tick_hz * 1000 + (skyShift + 1) * 3600000);
    if (!sky.covers(next)) { showMsg("The ephemeris ends " + sky.to.toISOString().slice(0, 10) + ".\nThe clock stays inside it."); return; }
  }
  skyShift += 1;
  timeTouched = true;
  noteFlight();
});
// Copy link (the menu, or O): the URL of this instant. The query is the scene; the fragment is the flight (state-url.js).
async function copyLink() {
  noteFlight(true);
  try { await navigator.clipboard.writeText(location.href); showMsg(location.hash ? "Link to this instant copied.\nIt opens paused, here." : "Link copied."); }
  catch { showMsg(location.href); }
}
tap("share", () => copyLink());
// The tab going away is the other moment worth keeping: the address then names where the flight was.
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") noteFlight(true); });
tap("modes", () => { location.assign(location.pathname); });
tap("where", () => { switchStart(); openMenu(false); });
tap("instBtn", () => setInstruments(!instrumentsOn));
tap("mFlapUp", () => flapStep(-1));
tap("mFlapDn", () => flapStep(1));
tap("mRich", () => { cab.mixture = 1; paintCockpit(); });
tap("mCut", () => { cab.mixture = 0; paintCockpit(); });
tap("mStart", () => { cab.startUntil = performance.now() + 2000; paintCockpit(); setTimeout(paintCockpit, 2100); });
tap("mMags", () => { cab.mags = nextOf(MAGS, cab.mags); paintCockpit(); });
tap("mFuel", () => { cab.fuel = nextOf(FUELS, cab.fuel); paintCockpit(); });
tap("mHeat", () => { cab.heat = cab.heat ? 0 : 1; paintCockpit(); });
// Scenario presets (scene.js SCENARIOS; `?scenario=<id>`): weather, the day and a failure, for the next flight.
let scenarioId = "calm";
function buildScenarioMenu() {
  $("scenarios").replaceChildren(...SCENARIOS.map((sc) => {
    const b = document.createElement("button");
    b.textContent = sc.label; b.classList.toggle("on", sc.id === scenarioId);
    b.addEventListener("click", (e) => { e.preventDefault(); scenarioId = sc.id; buildScenarioMenu(); reset(); noteFlight(); openMenu(false); });
    return b;
  }));
}
tap("altDn", () => nudgeSetting(-1));
tap("altUp", () => nudgeSetting(1));
tap("altStd", () => setSetting(SETTING.standard));
tap("altQnh", () => setSetting(localSetting()));
tap("fpsBtn", () => setFps(!fpsOn));
tap("reportBtn", () => { setReport(!reportOn); openMenu(false); });
tap("viewBtn", () => cycleView());
// Gyro look (gyro.js): the turn of the phone since it was switched on (or since a double tap) turns the head.
const gyro = createGyro();
tap("gyroBtn", async (b) => {
  if (gyro.on) { gyro.disable(); view.pinned = false; Object.assign(view, view.mode === "chase" ? { yaw: 0 } : FRAMING[VISUAL].rest); b.textContent = "Gyro look off"; return; }
  const why = await gyro.enable();
  b.textContent = why === null ? "Gyro look on" : "Gyro look off";
  if (why !== null) showMsg(why);
});
tap("benchBtn", () => { const q = new URLSearchParams(location.search); q.set("bench", "1"); location.search = q.toString(); });
for (const b of document.querySelectorAll("#tiers button")) b.addEventListener("click", (e) => { e.preventDefault(); setTier(b.dataset.tier); });
$("logclose").addEventListener("click", () => { $("logbox").style.display = "none"; });

// ---- The interface's controls (README, "The interface"): flap selector, Systems sheet, briefing --------------------
// The flap lever: four detents, the selected one in cyan (cab.flaps 0..3 for 0, 10, 20, 30 degrees).
for (const b of document.querySelectorAll("#flaps button")) b.addEventListener("pointerdown", (e) => { e.preventDefault(); cab.flaps = Number(b.dataset.flap); paintCockpit(); syncControls(true); });
// The Systems sheet: the Cessna's switches in plain words, and the engine's and electrical system's readings.
const sheetOpen = (id, on) => { $(id).classList.toggle("open", on); };
const sysOn = () => $("systems").classList.contains("open");
press("sysBtn", () => { sheetOpen("systems", !sysOn()); openMenu(false); syncControls(true); });
tap("sysClose", () => sheetOpen("systems", false));
const segs = { sMix: (v) => { cab.mixture = Number(v); }, sHeat: (v) => { cab.heat = Number(v); }, sMags: (v) => { cab.mags = v; }, sFuel: (v) => { cab.fuel = v; } };
for (const [id, set] of Object.entries(segs)) for (const b of $(id).querySelectorAll("button")) b.addEventListener("click", (e) => { e.preventDefault(); set(b.dataset.v); paintCockpit(); syncControls(true); });
press("sStart", (b) => { cab.startUntil = Infinity; b.classList.add("on"); paintCockpit(); }, (b) => { if (cab.startUntil === Infinity) cab.startUntil = 0; b.classList.remove("on"); paintCockpit(); });
let syncedAt = 0, syncedKey = "";
/** The controls' selected states from the aircraft's (cab, the autopilot), and the Systems sheet's readings. */
function syncControls(force = false) {
  const key = `${cab.flaps}|${cab.mixture}|${cab.heat}|${cab.mags}|${cab.fuel}`;
  if (force || key !== syncedKey) {
    syncedKey = key;
    for (const b of document.querySelectorAll("#flaps button")) b.classList.toggle("on", Number(b.dataset.flap) === cab.flaps);
    const mix = [1, 0.85, 0].reduce((a, v) => (Math.abs(v - cab.mixture) < Math.abs(a - cab.mixture) ? v : a), 1);
    for (const b of $("sMix").querySelectorAll("button")) b.classList.toggle("on", Number(b.dataset.v) === mix);
    for (const b of $("sHeat").querySelectorAll("button")) b.classList.toggle("on", Number(b.dataset.v) === (cab.heat ? 1 : 0));
    for (const b of $("sMags").querySelectorAll("button")) b.classList.toggle("on", b.dataset.v === cab.mags);
    for (const b of $("sFuel").querySelectorAll("button")) b.classList.toggle("on", b.dataset.v === cab.fuel);
  }
  const now = performance.now();
  if (sysOn() && core?.schema?.c172_systems && (force || now - syncedAt > 500)) {
    syncedAt = now;
    const y = readSystems(core.snapshot(), core.schema), row = (k, v, warn) => `<span class="cap" style="align-self:center">${k}</span><span class="val"${warn ? ' style="color:var(--amber)"' : ""}>${v}</span>`;
    $("sysRead").innerHTML = [row("RPM", Math.round(y.rpm / 10) * 10), row("Manifold", y.manifold.toFixed(1) + " in"), row("Fuel flow", y.fuelFlowGph.toFixed(1) + " gph"),
      row("Fuel L / R", `${y.fuelGal[0].toFixed(1)} / ${y.fuelGal[1].toFixed(1)} gal`), row("EGT", Math.round(y.egtF) + " °F"), row("Oil", `${Math.round(y.oilF)} °F  ${Math.round(y.oilPsi)} psi`),
      row("Bus", y.volts.toFixed(1) + " V", y.lowVoltage), row("Ammeter", (y.amps >= 0 ? "+" : "") + y.amps.toFixed(1) + " A"), row("Engine", y.running ? "running" : "stopped", !y.running),
      row("Failed", y.failed.length ? y.failed.join(", ") : "none", y.failed.length > 0)].join("");
  }
}
// The briefing: a sheet with the place and three short lines, and one button. It goes when flown or when a flight starts.
let briefShown = false;
function openBrief(title, lines) { $("briefTitle").textContent = title; $("briefLines").innerHTML = lines.map((l) => `<span style="display:block">${l}</span>`).join(""); sheetOpen("brief", true); briefShown = true; holdForBrief(); }
function closeBrief() { sheetOpen("brief", false); briefShown = false; if (briefHeld) { briefHeld = false; setPaused(false); } }
// The flight waits while the briefing is up: reading it does not cost the take-off roll or the approach. Not under
// automation (navigator.webdriver): the checks load the page and fly without dismissing anything.
let briefHeld = false;
function holdForBrief() { if (navigator.webdriver || paused || !core) return; briefHeld = true; setPaused(true, true); }
tap("briefGo", () => { closeBrief(); setPaused(false); });

// No page zoom, scroll, selection or callouts while flying; the menu and the log may still scroll.
const scrollable = (t) => t instanceof Element && t.closest("#menu, #logbox");
document.addEventListener("touchmove", (e) => { if (!scrollable(e.target)) e.preventDefault(); }, { passive: false });
for (const ev of ["gesturestart", "gesturechange", "dblclick", "contextmenu", "selectstart"]) document.addEventListener(ev, (e) => { if (!scrollable(e.target)) e.preventDefault(); });

// ---- Graphics: quality tier and the frame-time readout ------------------------------------------------
// Streaming (world/stream.js): tiles in flight, decoded and waiting, uploaded, the cache's fill and the worst upload.
function streamLine(r) {
  const c = r.counters(), cache = c.cache;
  return `stream ${c.inFlight ?? 0} in flight  ${c.decoded ?? 0} decoded  ${c.uploaded ?? 0} up  ` + (cache ? `cache t${cache.terrain} c${cache.color} n${cache.night}  ` : "") + `worst up ${(c.worstUploadMs ?? 0).toFixed(1)} ms`;
}
const params = new URLSearchParams(location.search);
const frameClock = frameTimes(4), profile = frameProfile(4);
// The airframe drawn (camera.js visualAircraft): the Cessna, or the SR-71 (`?vehicle=sr71`; `?visual=sr71` is TEMPORARY
// scaffolding that draws it on the Cessna's physics). Its chase framing; stub state for the SR-71's effects until the
// physics has the fields (aircraft/sr71.js readSr71): `?ab=` afterburner 0..1, `?gear=0|1`, `?chute=1`.
const VISUAL = visualAircraft(params), SCAFFOLD = scaffolded(params), scaffoldCam = newCamera();
Object.assign(view, FRAMING[VISUAL], FRAMING[VISUAL].rest, { eyeBody: VISUAL === "sr71" ? SR71_EYE_BODY : C172_EYE_BODY });
const visualStub = {};
// Benchmark mode (bench.js): the page's own GPU accounting (bench.js installGlCounters) is installed before the renderer's context
// exists, also for ?count=1 (the gate's budget check); the page's own loop stands still while the benchmark runs.
// Installed on every page since the device report (gfx/report.js) shows GPU memory by this accounting (a few map
// updates per GL call).
const glCounts = installGlCounters();
let benchActive = false;
for (const [k, name] of [["ab", "afterburner"], ["gear", "gear"], ["chute", "chute"]]) if (params.has(k)) visualStub[name] = Number(params.get(k));
// This frame's main-thread work by part (ms), for the readout's worst-frame line: physics, the autopilot's call, the
// scene (by part, render.js timing), the instruments and the HUD.
const work = { step: 0, autopilot: 0, panel: 0, hud: 0 };
let countsBefore = { tiles: 0, cells: 0 };
let fpsOn = params.get("fps") === "1";
function setFps(on) { fpsOn = on; $("fpsBtn").textContent = on ? "Frame time on" : "Frame time off"; $("fpsBtn").classList.toggle("on", on); }
// The frame-rate governor (gfx/governor.js) on phones and tablets unless a tier was asked for (?quality=, the menu,
// sim.tier) or ?governor=0; it steps the scene's resolution, then the tier, down when frames are sustainedly late.
let governor = null, govStep = null;
function setTier(name, byHand = true) {
  if (!renderer) return;
  if (byHand) governor?.disable();
  renderer.setTier(name, byHand ? null : govStep);
  for (const b of document.querySelectorAll("#tiers button")) b.classList.toggle("on", b.dataset.tier === name);
}
setFps(fpsOn);
// The device report (gfx/report.js): Menu, Graphics, "Device report", or ?report=1. Facts refreshed twice a second.
let reportOn = params.get("report") === "1", reportFacts = null, reportAt = 0;
function setReport(on) { reportOn = on; $("reportBtn").textContent = on ? "Device report on" : "Device report off"; $("reportBtn").classList.toggle("on", on); if (!on) renderer?.setReport(null); hudClear = true; }
function drawDeviceReport(now) {
  if (!reportAt || now - reportAt > 500) {
    reportAt = now;
    const g = governor ? { ...governor.state, steps: governor.steps.length, label: governor.step().label ?? "" } : null;
    reportFacts = gatherFacts(sceneCanvas.getContext("webgl2"), renderer, sceneCanvas, { device: deviceKind, governor: g, frame: frameClock.stats(), counts: glCounts });
  }
  const lines = reportLines(reportFacts), x = (layout.status?.x ?? 8) - 4, w = Math.min(W - 2 * x, 300);
  const r = drawReportPanel(ctx, x, Math.max(insets().top, 4), w, lines);
  mark(r.x, r.y, r.w, r.h, 1);
  // Patches under the panel (drawn in the scene: render.js setReport), labelled here.
  renderer.setReport(r.y + r.h + 6);
  ctx.font = "600 10px system-ui, sans-serif"; ctx.fillStyle = "#fff"; ctx.textBaseline = "top";
  for (const [t, xx, yy] of [["A", 10, 98], ["B", 114, 48], ["C hi/med/lo", 114, 98]]) { ctx.fillText(t, xx, r.y + r.h + 6 + yy); mark(xx, r.y + r.h + 6 + yy, 70, 12, 1); }
  mark(0, r.y + r.h + 4, 310, 116, 0);
}
let viewChosen = false;       // until the pilot picks a view, each layout gets its own default (camera.js defaultView)
function setView(mode) { viewChosen = true; view.mode = mode; showView(); if (W) relayout(); noteFlight(); }
function showView() { const mode = view.mode; $("viewBtn").textContent = "View: " + mode; $("viewBtn").classList.toggle("on", mode !== "cockpit"); }
function cycleView() { setView(VIEWS[(VIEWS.indexOf(view.mode) + 1) % VIEWS.length]); }

// ---- Menu, pause, instruments, altimeter ------------------------------------------------------------
const menuOpen = () => $("menu").classList.contains("open");
function openMenu(open) {
  $("menu").classList.toggle("open", open); $("menuBtn").classList.toggle("on", open); $("menuBtn").setAttribute("aria-expanded", String(open));
}
let paused = false;
const PAUSE_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6v12M15 6v12"/></svg>', PLAY_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5l11 6.5-11 6.5z"/></svg>';
function setPaused(on, quiet = false) { paused = on; $("pause").classList.toggle("on", on); $("pause").innerHTML = on ? PLAY_ICON : PAUSE_ICON; $("pause").setAttribute("aria-label", on ? "Resume the flight" : "Pause the flight"); if (on && !quiet) noteFlight(); ensureFrame(); }
let instrumentsOn = true;
function setInstruments(on) { instrumentsOn = on; $("instBtn").textContent = on ? "Instruments on" : "Instruments off"; $("instBtn").classList.toggle("on", on); resize(); }
let panelCfg = panelConfig(null), panelNow = null, readings = null;
const radio = createRadio();
function setSetting(hundredths) {
  const parsed = parseSetting(hundredths / 100);
  if (!parsed.ok) return;
  panelCfg = { ...panelCfg, hundredths: parsed.hundredths };
  $("altVal").textContent = (parsed.hundredths / 100).toFixed(2);
}
const nudgeSetting = (d) => setSetting(panelCfg.hundredths + d);
/** The local setting: the one that makes the altimeter read the aircraft's height above sea level where it is now. */
const localSetting = () => { const s = core.snapshot(); return settingFor(s.static_pressure, s.altitude_msl); };
$("logcopy").addEventListener("click", async () => {
  try { await navigator.clipboard.writeText($("logtext").value); $("logcopy").textContent = "Copied"; }
  catch { $("logtext").focus(); $("logtext").select(); $("logcopy").textContent = "Select all, then copy"; }
});

function readInput(dt, onGround) {
  const ramp = (cur, target) => cur + Math.max(-dt * 2.5, Math.min(dt * 2.5, target - cur));
  const held = (code) => keys.has(code);
  let pads = [];
  try { pads = navigator.getGamepads?.() ?? []; } catch { pads = []; }
  const sample = readDevice(primaryDevice(() => pads), padHeld);
  if (sample) padHeld = sample.held;
  if (deviceActive(sample)) {
    input.pitch = sample.pitch; input.roll = sample.roll; input.rudder = sample.rudder;
    if (sample.throttle != null) input.throttle = sample.throttle;
    else if (sample.throttleRate) input.throttle = Math.min(1, Math.max(0, input.throttle + dt * 0.6 * sample.throttleRate));
    if (sample.trimStep) nudgeTrim(sample.trimStep);
  } else if (stick.id !== null) {
    input.pitch = shape(stick.y); input.roll = shape(stick.x);
    input.rudder = ramp(input.rudder, shape(keyAxis(held, "KeyD", "KeyA")));
  } else {
    // The keys go to the stop. Pull is positive (ArrowDown). The stick moves at a limited rate, so a tap is not a full throw.
    input.pitch = ramp(input.pitch, shape(keyAxis(held, "ArrowDown", "ArrowUp")));
    input.roll = ramp(input.roll, shape(keyAxis(held, "ArrowRight", "ArrowLeft")));
    input.rudder = ramp(input.rudder, shape(keyAxis(held, "KeyD", "KeyA")));
  }
  if (!deviceActive(sample)) {
    if (keys.has("KeyW")) input.throttle = Math.min(1, input.throttle + dt * 0.6);
    if (keys.has("KeyS")) input.throttle = Math.max(0, input.throttle - dt * 0.6);
  }
  input.brake = brakeHeld || keys.has("KeyB") ? 1 : 0;
  // Auto-rudder, unless the pilot is already on the pedals: the stick steers the nosewheel on the ground and coordinates turns in the air.
  const yaw = input.rudder + (Math.abs(input.rudder) > 0.05 ? 0 : input.roll * (onGround ? 1 : 0.5));
  const legacy = [input.pitch, input.roll, yaw, input.trim, input.throttle, input.brake];
  if (sr71) return legacy;
  // The Cessna: mixture held with Z (richer) and X (leaner); the starter while E is held (or the menu's two seconds);
  // differential braking with comma (left) and full stop (right).
  if (keys.has("KeyX")) cab.mixture = Math.max(0, cab.mixture - dt * 0.25);
  if (keys.has("KeyZ")) cab.mixture = Math.min(1, cab.mixture + dt * 0.25);
  const starting = keys.has("KeyE") || cab.startUntil > performance.now();
  const pos = (list, name) => Math.max(0, (core.schema[list] ?? []).indexOf(name));
  const left = input.brake || keys.has("Comma") ? 1 : 0, right = input.brake || keys.has("Period") ? 1 : 0;
  return [input.pitch, input.roll, yaw, input.trim, input.throttle, left, right, cab.flaps, cab.mixture, cab.heat,
    pos("magneto_positions", starting ? "start" : cab.mags), pos("fuel_positions", cab.fuel), panelCfg.hundredths];
}

// ---- Flight: live, replaying, or stopped -----------------------------------
let core = null, renderer = null, recorder = null, replay = null, world = null, deviceKind = "?";
// The autopilot is a Tape program (autopilot.js). `stick` is its latest answer, in the core's wire units.
let autopilot = null;
let sr71 = null;             // ?vehicle=sr71: the SR-71A's hooks (sr71-page.js), or null for the C172
const ap = { on: false, heading: 0, pitch: 0, stick: null, asked: false, calls: 0, micros: 0, cpu: 0, wait: 0 };
let sky = null, skyNow = null, skyKey = -1;   // live Sun and Moon from DE440
let epoch = new Date();        // UTC instant of tick zero
let skyShift = 0;              // hours added by the Time button: changes the light, not the flight
let flightScene = null, timeTouched = false;
// A flight opened from a state link (state-url.js): `forked` until the next reset (its log does not start at tick zero),
// what the page says about a state it refused, and how long a paused start keeps drawing while the world streams in.
let flightCatalog = null, forked = false, stateNote = null, settleUntil = 0, layerDefault = {};
// Which core this page flies and why (core-archive.js): the current one, the archived build a link was saved on, or
// the current one started from a link's motion.
let coreChoice = { how: "current", why: null, build: null, wanted: null };
// Whether the last link written carried the flight's log.
let linkLog = false;
let sceneOn = true;
let mode = "live";          // "live" | "replay" | "stopped"
let acc = 0, last = 0, govFrames = 0;
// Telemetry marks (web/telemetry.js reads them): the first frame drawn, and the world settled (checked every 32nd frame).
let markedFrame = false, markedWorld = false, telFrames = 0;

/** The core reports positions relative to the ground below its spawn point; the scene has its own anchor. */
function useCoreAnchor(place) {
  const g = world.tile.ground(place.lat, place.lon).height;
  toScene = relate(localFrame(place.lat, place.lon, g), renderer.frame);
}
function reset() {
  if (briefShown && core) closeBrief();
  renderer?.jumped?.();
  if (!core) return;
  PLACE = PLACES[where];
  sr71?.start(where);
  // A cruise spawn starts in trim (spawn-trim.js): solved once per place, in calm air, with the core itself.
  if (PLACE.cruise && !PLACE.trimmed) {
    core.setScenario?.("");
    PLACE.trimmed = trimCruise(core, PLACE);
    PLACE.spawn = { ...PLACE.spawn, speed: PLACE.trimmed.speed };
  }
  if (!sr71 && core.setScenario) core.setScenario(SCENARIOS.find((sc) => sc.id === scenarioId)?.text ?? "");
  core.init(PLACE);
  useCoreAnchor(PLACE);
  epoch = sky.within(new Date());
  recorder = new Recorder(core, PLACE, epoch); replay = null; mode = "live"; acc = 0; forked = false;
  panelNow = null;            // a new flight: the instruments start from rest
  view.towerEye = null;       // the tower is placed again, beside wherever this flight starts
  setAutopilot(false);
  const airborne = PLACE.spawn?.kind === "airborne";
  // Cruise links hold the trim and throttle the spawn was solved with, instead of the final's nose-up trim and 25 percent.
  const cruise = PLACE.trimmed ?? null;
  Object.assign(input, { pitch: 0, roll: 0, rudder: 0, trim: airborne ? (cruise ? cruise.trim : FINAL.trim) : 0, throttle: airborne ? (cruise ? cruise.throttle : FINAL.throttle) : 0 });
  sr71?.reset(input, airborne);
  // A new flight: flaps up, full rich, heat off, both magnetos, both tanks.
  Object.assign(cab, { flaps: 0, mixture: 1, heat: 0, mags: "both", fuel: "both", startUntil: 0 });
  if (!sr71) paintCockpit();
  if (!sr71 && scenarioId === "hot") showMsg(`Density altitude ${Math.round(core.get("density_altitude") / FT / 100) * 100} ft`);
  $("where").textContent = airborne ? "Runway" : "Final";
  $("altQnh").textContent = "QNH " + (localSetting() / 100).toFixed(2);
  showMsg("");
}
function switchStart() { where = where === "runway" ? "final" : "runway"; reset(); noteFlight(); }
/**
 * Write the flight into the address. The query is the scene as it starts; with `withState` (a pause, Copy link, the tab
 * going away) the fragment is this instant: the core's saved state and the page's own (state-url.js). Not per frame.
 */
function noteFlight(withState = paused) {
  if (!flightScene || !epoch || !sky) return;
  const base = epoch.getTime();
  let ms = base + skyShift * 3600000;
  const lo = sky.from.getTime(), hi = sky.to.getTime();
  if (ms < lo) { skyShift = (lo - base) / 3600000; ms = lo; }
  else if (ms > hi) { skyShift = (hi - base) / 3600000; ms = hi; }
  const sec = Math.min(hi, Math.max(lo, Math.round(ms / 1000) * 1000));
  const placed = where === "view" && flightScene.lat != null;
  let state = null;
  if (withState && core) {
    // A link to an instant pins the light too: `t` is the light at tick zero, and the fragment has it to the millisecond.
    try { state = { ok: true, text: encodeState(core.saveState(), pageState(ms)) }; timeTouched = true; }
    catch (err) { console.warn("no flight state for the link: " + err); }
    // How the flight got here, when the whole link still fits: a reader can then replay it from the spawn.
    if (state && !forked && mode === "live" && recorder.rows.length) { try { state.log = encodeLog(recorder.rows); } catch { /* the link goes without */ } }
  }
  const url = (st) => buildUrl({
    kind: "flight", vehicle: flightScene.vehicle, place: flightScene.place,
    start: where === "final" ? "final" : "runway", scenario: sr71 ? "calm" : scenarioId, wet: flightScene.wet, view: viewChosen ? view.mode : null,
    hide: renderer.layers().filter((l) => !l.on && layerDefault[l.id]).map((l) => l.id),
    show: renderer.layers().filter((l) => l.on && layerDefault[l.id] === false).map((l) => l.id),
    // Always the light at tick zero: a link without it would show its reader their own wall clock.
    time: new Date(sec).toISOString().replace(".000Z", "Z"),
    lat: placed ? flightScene.lat : null, lon: placed ? flightScene.lon : null, h: placed ? flightScene.h : null,
    ref: placed ? flightScene.ref : "ellipsoid", tools: flightScene.tools, state: st,
  }, flightCatalog);
  let next = url(state);
  linkLog = !!state?.log;
  if (state?.log && (location.origin + location.pathname + next).length >= URL_LIMIT) { next = url({ ...state, log: null }); linkLog = false; }
  if (location.search + location.hash !== next) history.replaceState(null, "", next);
}
/** What the page keeps outside the core, for a state link: the light, the look, the panel's gyros, the SR-71's SAS memory. */
function pageState(lightMs) {
  return {
    // The vehicle's own numbers (the SR-71's six of SAS memory, or none), then the autopilot: engaged, and its targets.
    paused, lightMs, instruments: sr71 ? [] : packPanel(panelNow), vehicle: [...(sr71 ? sr71.saved() : []), ap.on ? 1 : 0, ap.heading, ap.pitch],
    view: { mode: view.mode, yaw: view.yaw, pitch: view.pitch, distance: view.distance, height: view.height, pinned: !!view.pinned, towerEye: view.mode === "tower" ? view.towerEye : null },
  };
}
/**
 * Continue from the state a link carries (`scene.state`, scene.js), paused at that instant. The session was just started
 * as the query says; the state must be that session's: same vehicle, core build, terrain, scenario and start. Otherwise
 * nothing is restored, the query's start stays, and the page says why.
 */
function restoreState(saved) {
  const refuse = (error) => { stateNote = { code: error.code, text: error.message + (error.hint ? "\n" + error.hint : "") }; return false; };
  if (!saved.ok) return refuse(saved.error);
  const decoded = decodeState(saved.text);
  if (!decoded.ok) return refuse(decoded.error);
  const st = decoded.state, here = readHeader(core.saveState());
  const what = headerMismatch(st.words, here.words);
  if (what === "vehicle") return refuse(mismatchError(what, st.header, here.header).error);
  const w = heldControls(st.blob, core.controls.length), scale = core.schema.control_scale;
  // Exactly, on the build, terrain and start that saved it. Otherwise the state lends its motion to a new flight on
  // this core: where the aircraft was, how it was moving, and the controls as they were held.
  let approximate = null;
  if (coreChoice.how !== "kinematic" && !what) {
    try { core.loadState(st.blob); }
    catch (err) { return refuse({ code: "state-rejected", message: `The core refused the flight state in this link (${err.message}). It was not restored.`, hint: "The link's starting scene was opened instead." }); }
  } else {
    try {
      core.adoptMotion(st.blob);
      const s = core.snapshot();
      if (s.contacts === 0 && s.agl > 3) {
        // Airborne: start this session as a flight at that height and speed (engines and systems as in flight), then put it there.
        if (sr71 && core.sr71Start) core.setSr71Start({ fuel: core.sr71Start.fuel, power: Math.max(w[4], w[5]) / scale });
        core.init({ lat: PLACE.lat, lon: PLACE.lon, heading: PLACE.heading, spawn: { kind: "airborne", height: s.agl, speed: Math.max(s.true_airspeed, 20) } });
        core.adoptMotion(st.blob);
      }
    } catch (err) { return refuse({ code: "state-rejected", message: `The core could not start from the flight state in this link (${err.message}).`, hint: "The link's starting scene was opened instead." }); }
    approximate = kinematicNote(coreChoice.how === "kinematic" ? coreChoice.why : what === "anchor" ? "start" : what, st.header.build, core.build);
    stateNote = { code: "state-approximate", text: approximate };
  }
  const page = st.page;
  epoch = new Date(page.lightMs); skyShift = 0; timeTouched = true; skyKey = -1;
  recorder = new Recorder(core, PLACE, epoch); forked = true;
  // With the log the link carried, an exact restore is still the whole flight: Replay and Log stay.
  const rows = !approximate && saved.log ? decodeLog(saved.log) : null;
  if (rows?.length && rows[0].tick === 0 && rows[0].controls.length === core.controls.length && rows[rows.length - 1].tick <= st.header.tick) { recorder.rows = rows; forked = false; }
  panelNow = sr71 ? null : unpackPanel(page.instruments, st.header.tick);
  flownControls = w;
  // The levers and switches where the held controls had them, so the first step after the pause flies the same inputs.
  Object.assign(input, { pitch: w[0] / scale, roll: w[1] / scale, rudder: 0, trim: w[3] / scale, throttle: w[4] / scale });
  // The last three of the vehicle's numbers are the autopilot (links before that have none: it stays off).
  const own = page.vehicle.length % 6 === 3 ? page.vehicle.slice(0, -3) : page.vehicle, auto = page.vehicle.length % 6 === 3 ? page.vehicle.slice(-3) : null;
  if (sr71) sr71.restore({ gear: w[7], chute: w[8], restart: w[10], sas: w[11] }, own);
  else {
    const name = (list, i, start) => { const n = (core.schema[list] ?? [])[i]; return !n || n === "start" ? start : n; };
    Object.assign(cab, { flaps: w[7], mixture: w[8] / scale, heat: w[9] / scale, mags: name("magneto_positions", w[10], "both"), fuel: name("fuel_positions", w[11], "both"), startUntil: 0 });
    setSetting(w[12]); paintCockpit();
  }
  if (auto && auto[0] === 1 && autopilot && !approximate) { setAutopilot(true); ap.heading = auto[1]; ap.pitch = auto[2]; } else setAutopilot(false);
  Object.assign(view, { yaw: page.view.yaw, pitch: page.view.pitch, distance: page.view.distance, height: page.view.height, pinned: page.view.pinned, towerEye: page.view.towerEye });
  setView(page.view.mode);
  settleUntil = performance.now() + 30000;
  setPaused(true);
  const at = `${(st.header.tick / st.header.hz).toFixed(1)} s into the flight`;
  if (approximate) showMsg(`${approximate}\nPaused, ${at}.`);
  else showMsg(`Paused at the linked instant, ${at}.\nSpace or the play button flies on from here.`);
  if (coreChoice.how === "archived") coreNote();
  return approximate ? "approximate" : true;
}

/** The quiet note of a flight on an archived core, with the way to the current one. */
function coreNote() {
  const box = document.createElement("div");
  box.id = "coreNote";
  box.style.cssText = "position:fixed;left:12px;bottom:calc(env(safe-area-inset-bottom) + 150px);z-index:9;font:12px system-ui,sans-serif;color:#dfe6ee;background:rgba(18,22,28,.72);border-radius:8px;padding:6px 8px;display:flex;gap:8px;align-items:center";
  const text = document.createElement("span"), go = document.createElement("button");
  text.textContent = `Flying on core ${coreChoice.build}, the build that saved this flight.`;
  go.textContent = "Continue on the current core";
  go.title = "Starts from this instant's position, attitude, speed and controls on the current core. Approximate.";
  go.style.cssText = "font:inherit;padding:3px 8px;border-radius:6px;border:1px solid #6f7b88;background:transparent;color:inherit;cursor:pointer";
  go.addEventListener("click", () => {
    noteFlight(true);
    const h = location.hash.replace(/^#/, "").split("&").filter((part) => part && part !== "core=current");
    location.hash = [...h, "core=current"].join("&");
    location.reload();
  });
  box.append(text, go); document.body.append(box);
}

// ---- Layers: the renderer's registry, listed and toggled here ---------------
function toggleLayer(i, on) {
  const layer = renderer?.layers()[i];
  if (!layer) return;
  renderer.setLayer(layer.id, on ?? !layer.on);
  buildLayerMenu();
  noteFlight();
}
function buildLayerMenu() {
  const box = $("layers");
  box.replaceChildren(...renderer.layers().map((layer, i) => {
    const label = document.createElement("label"), box = document.createElement("input");
    box.type = "checkbox"; box.checked = layer.on; box.title = layer.source;
    box.addEventListener("change", () => toggleLayer(i, box.checked));
    label.append(box, i < 10 ? `${(i + 1) % 10} ${layer.label}` : layer.label);
    return label;
  }));
}
const NO_LOG = "This flight was opened from a link to an instant, so its log does not start at take-off.\nReplay and Log come back after Reset.";
function sealed() {
  if (forked) return null;
  if (mode === "live") recorder.seal(core.get("tick"), core.fingerprint());
  return recorder.end ? recorder.text() : null;
}
function startReplay() {
  if (forked) return showMsg(NO_LOG);
  if (!core || mode === "replay" || recorder.rows.length === 0) return;
  const log = parseLog(sealed());
  replay = new Replay(core, log); mode = "replay"; acc = 0; showMsg("");
  panelNow = null;
  useCoreAnchor(log.place);
  if (log.epoch) epoch = new Date(log.epoch);
}
function showLog() {
  if (forked) return showMsg(NO_LOG);
  if (!core || mode === "replay") return;
  const text = sealed();
  if (!text) return;
  $("logtext").value = text; $("logcopy").textContent = "Copy"; $("logbox").style.display = "flex";
}
function setAutopilot(on, why) {
  ap.on = on; ap.stick = null; ap.asked = false;
  $("ap").classList.toggle("on", on);
  if (why) { showMsg(why); setTimeout(() => { if ($("msg").textContent === why) showMsg(""); }, 3500); }
}
function toggleAutopilot() {
  if (!autopilot || mode !== "live") return;
  if (ap.on) return setAutopilot(false);
  if (sr71) { const why = sr71.engage(); return setAutopilot(!why, why); }
  if (core.get("contacts") > 0) return setAutopilot(false, "The autopilot engages once you are airborne.");
  ap.heading = core.get("heading"); ap.pitch = Math.max(-0.05, Math.min(0.2, core.get("pitch")));
  setAutopilot(true);
}
/** With the autopilot on, the stick moves its targets and the Tape program's answer flies the aircraft. */
function flown(analog, dt) {
  const controls = quantise(core, analog);
  if (!ap.on) return controls;
  if (core.get("contacts") > 0) { setAutopilot(false, "Autopilot off: on the ground."); return controls; }
  ap.heading = (ap.heading + analog[1] * dt * 0.35 + 2 * Math.PI) % (2 * Math.PI);
  ap.pitch = Math.max(-0.1, Math.min(0.25, ap.pitch + analog[0] * dt * 0.05));
  if (!ap.asked) {
    ap.asked = true;
    const started = performance.now();
    autopilot.steer({ roll: core.get("roll"), pitch: core.get("pitch"), heading: core.get("heading"), target_heading: ap.heading, target_pitch: ap.pitch }).then((answer) => {
      if (!ap.on) return;
      // The call's own main-thread time (the synchronous part, autopilot.js), averaged over calls: a browser's clock may be
      // coarse (Safari: 1 ms), and the time until this callback runs includes the rest of the frame (it is a microtask).
      ap.asked = false; ap.calls++; ap.cpu += autopilot.cpuMs; ap.micros = ap.cpu / ap.calls * 1000; ap.wait = (performance.now() - started) * 1000;
      if (answer.ok) ap.stick = answer;
      else setAutopilot(false, answer.why === "disengaged" ? "The autopilot let go: banked past 60 degrees." : "Autopilot off: " + answer.why);
    });
  }
  if (!ap.stick) return controls;
  // Its pitch and roll, rudder to match, and no trim: the program's pitch law assumes a centred trim.
  controls[0] = ap.stick.pitch; controls[1] = ap.stick.roll; controls[2] = Math.round(ap.stick.roll * 0.4); controls[3] = 0;
  return controls;
}
function stepLive(ticks, dt) {
  const ta = performance.now();
  const analog = readInput(dt, core.get("contacts") > 0);
  const controls = sr71 ? sr71.flown(analog, ap, dt, (why) => setAutopilot(false, why)) : flown(analog, dt);
  work.autopilot = performance.now() - ta;
  if (ticks === 0 || paused || core.get("status") !== 0) return;
  recorder.note(core.get("tick"), controls);
  flownControls = controls;
  try { core.step(ticks, controls); }
  catch (err) { mode = "stopped"; showMsg("Simulation stopped: " + err.message + "\nTap Reset."); return; }
  const status = core.get("status");
  if (status !== 0) showMsg(core.statusLabel(status) + ".\nReset to fly again, or Replay to watch it back.");
}
function stepReplay(ticks) {
  const verdict = replay.advance(ticks);
  flownControls = sr71 ? replay.controls : c172Wire(core.schema, replay.controls);
  input.throttle = replay.controls[4] / core.schema.control_scale;
  if (verdict === null) return;
  mode = "stopped";
  const headline = verdict === "match" ? "Replay matched bit-for-bit" : replay.sameBuild ? "Replay DIVERGED" : "Replay diverged: the log is from a different build";
  showMsg(`${headline}\n${replay.log.rows.length} input changes, ${replay.log.end.tick} ticks\nstate ${core.fingerprint()}\nReset to fly again.`);
}

// ---- Display: the 3D scene (render.js), the instruments (panel.js), and this canvas for the HUD and touch ----
const sceneCanvas = document.getElementById("scene"), instCanvas = document.getElementById("inst");
const panel = createPanel(instCanvas);
let papiOverlay = null;
let W = 0, H = 0, F = 0, DPR = 1, layout = layoutPanel({ width: innerWidth, height: innerHeight });
/** The safe-area insets in CSS pixels, from the probe element's env() padding. */
function insets() {
  const cs = getComputedStyle($("safe")), px = (v) => parseFloat(v) || 0;
  return { top: px(cs.paddingTop), right: px(cs.paddingRight), bottom: px(cs.paddingBottom), left: px(cs.paddingLeft) };
}
function place(el, r) {
  if (!r) { el.style.display = "none"; return; }
  Object.assign(el.style, { display: "flex", left: r.x + "px", top: r.y + "px", width: r.w + "px", height: r.h + "px" });
  el.classList.toggle("column", r.direction === "column");
}
function resize() {
  // The scene canvas at the screen's own density (up to 3x), so the browser never stretches it: the scene itself is drawn
  // at up to 2x (render.js SCENE_DENSITY) and upscaled into it by the composite's Catmull-Rom (gfx/pipeline.js).
  DPR = Math.min(3, devicePixelRatio || 1);
  W = innerWidth; H = innerHeight;
  sceneCanvas.width = Math.round(W * DPR); sceneCanvas.height = Math.round(H * DPR);
  canvas.width = 1; canvas.height = 1;
  F = Math.hypot(W, H) * 0.46;
  document.body.classList.toggle("portrait", H > W);
  if (!viewChosen) { view.mode = defaultView(H > W ? "portrait" : "landscape"); showView(); }
  relayout();
}
/** The instruments' layout for the size and the view: in portrait's cockpit view they sit on the airframe's panel. */
function relayout() {
  // The view axis on screen: 45 % down, and in the Cessna's seat lower in the window so the panel is in it (camera.js).
  // The focal length: 0.46 of the diagonal, and in the Cessna's seat on a landscape window the one that fits sky and panel.
  const seat = view.mode === "cockpit" && VISUAL === "c172" && W > H;
  F = seat ? cockpitFocal(W, H, view.zoom ?? 1) : Math.hypot(W, H) * 0.46;
  const cy = seat ? cockpitBoresight(W, H, F) : H * 0.45;
  // The glareshield's sill on screen in the cockpit view (each airframe's own angle, camera.js FRAMING), with the head's pitch.
  const sill = view.mode === "cockpit" ? cy + F * Math.tan(Math.atan(FRAMING[VISUAL].sillTan) + (view.pitch ?? 0)) : null;
  // Portrait: the 2D dials, large, on the airframe's panel (about 120 CSS px each on a 440-wide phone, against 57 for the
  // 3D panel's own at the seat's true distance: unreadable on the owner's phone, 29 November); the 3D instruments only in
  // landscape and on a desktop, where the panel is large enough to read.
  layout = layoutPanel({ width: W, height: H, inset: insets(), instruments: instrumentsOn, sill, cy, panel3d: view.mode === "cockpit" && W > H });
  layout.sill = sill;
  hudClear = true;
  panel.setLayout(layout, Math.min(3, devicePixelRatio || 1));
  place($("quick"), layout.quick); place($("topright"), layout.topright); place($("thumbs"), layout.thumbs); place($("trims"), layout.trim);
  place($("cockpit"), null);
  // The brake's own size, and the flap selector across (thumb row) or down (beside the 3D panel).
  $("brake").style.flex = `0 0 ${layout.thumbs.direction === "column" ? layout.brake.h : layout.brake.w}px`;
  $("flaps").style.flexDirection = layout.flaps.vertical ? "column" : "row";
  $("flaps").classList.toggle("vertical", !!layout.flaps.vertical);
}
addEventListener("resize", resize);
addEventListener("orientationchange", () => { resize(); setTimeout(resize, 350); });
visualViewport?.addEventListener("resize", resize);
screen.orientation?.addEventListener?.("change", resize);

function hud(s) {
  const cx = W / 2, cy = layout.cy, ui = "600 13px system-ui, -apple-system, 'Helvetica Neue', Arial, sans-serif";
  // The boresight: the aircraft's reference mark, dark-edged so it reads over sky and ground alike.
  ctx.lineCap = "round"; ctx.lineJoin = "round";
  for (const [w, c] of [[4.5, "rgba(0,0,0,.45)"], [2, "rgba(255,210,90,.95)"]]) {
    ctx.strokeStyle = c; ctx.lineWidth = w;
    ctx.beginPath(); ctx.moveTo(cx - 34, cy); ctx.lineTo(cx - 12, cy); ctx.lineTo(cx, cy + 8); ctx.lineTo(cx + 12, cy); ctx.lineTo(cx + 34, cy); ctx.stroke();
  }
  ctx.lineCap = "butt"; ctx.lineJoin = "miter";
  mark(cx - 34, cy - 2, 68, 12);
  // The PAPI the pilot flies is the photometric sprite (layers/lights.js): colour from the eye's angle, the point-spread
  // for glare, and the depth test, so the cockpit hides a light the glareshield covers. The canvas overlay has no depth.
  // It stays the enlarged aid in the eye and tower views, where there is no airframe in front of it. The cockpit used to
  // clip that canvas to the glareshield; it is not drawn there now (below = -1 still projects, so a check can see where
  // the lights fall). Not in the chase view, where it would float over the wing.
  if (sceneOn && view.mode !== "chase") {
    papiOverlay.draw(ctx, W, H, view.mode === "cockpit" ? -1 : H, Object.values(layout.items));
    for (const d of papiOverlay.inspect()) mark(d.x - d.d / 2, d.y - d.d / 2, d.d, d.d);
  }

  // The readout (hud-status.js, in the design system of pfd.js): the mode line (autopilot, pause, replay), one
  // annunciation line that clears, a quiet caption with the height above the ground and the time. The engine strip and
  // the flight display are the panel's (panel.js). The device report (gfx/report.js) takes the caption's place.
  const ys = !sr71 && core.schema.c172_systems ? readSystems(s, core.schema) : null;
  for (const r of drawModes(ctx, layout.fma, { ap: { on: ap.on, headingDeg: ap.heading / DEG - (panelCfg.variationEast ?? 0), pitchDeg: ap.pitch / DEG }, paused, replay: mode === "replay" ? `REPLAY ${s.tick}/${replay.log.end.tick}` : null })) mark(r.x, r.y, r.w, r.h, 1);
  const shown = alerts.update(performance.now(), [...systemAlerts(ys, s.contacts > 0), ...(ys && cab.heat ? [{ key: "heat", text: "CARB HEAT ON", level: "info" }] : [])]);
  lastShown = shown;
  for (const r of drawAnnunciationLine(ctx, layout.annunciate, shown, Math.min(340, W - 24), Number(params.get("annhold")) || undefined)) mark(r.x, r.y, r.w, r.h, 1);
  if (reportOn) drawDeviceReport(performance.now());
  else {
    let { x, y } = layout.status;
    const cap = (t) => { const r = drawCaption(ctx, x, y, t); mark(r.x, r.y, r.w, r.h, 1); y += 16; };
    cap((s.contacts > 0 ? "ON GROUND" : `${Math.round(s.agl / FT)} FT AGL`) + "   " + simDate(s).toISOString().slice(11, 16) + "Z");
    if (layout.kind === "none" || layout.kind === "panel3d") {
      const vs = Math.round(s.vertical_speed / FT * 6) * 10;
      if (layout.kind === "none") cap(`${(s.indicated_airspeed / KT).toFixed(0)} KT  ${(s.altitude_msl / FT).toFixed(0)} FT  ${vs >= 0 ? "+" : ""}${vs} FPM`);
    }
    if (fpsOn) {
      const t = frameClock.stats(), sc = renderer.sceneSize();
      cap(`${renderer.tier()} ${t.median.toFixed(1)} ms p95 ${t.p95.toFixed(1)} p99 ${t.p99.toFixed(1)} (${t.n})`);
      cap(`scene ${sc.size ? sc.size.join("x") : "-"} ${governor ? governor.label() + " " + (sc.step ?? "") : "governor off"}`);
      const w = profile.worst();
      if (w) cap(`worst ${w.interval.toFixed(0)} ms: ` + w.parts.slice(0, 3).map(([k, ms]) => `${k} ${ms.toFixed(1)}`).join(" ") + (w.counts.tiles ? ` +${w.counts.tiles} tiles` : "") + (w.counts.cells ? ` +${w.counts.cells} cells` : ""));
      cap(streamLine(renderer));
      if (ap.on && ap.stick) cap(`Tape AP ${ap.micros.toFixed(0)} µs`);
    }
  }
  // The stall warning horn (the core's `stall_warning`: the reed on the left wing's leading edge); a vehicle without it
  // (the SR-71) keeps the angle-of-attack cue.
  const horn = core.schema.c172_systems && !sr71 ? s.stall_warning > 0.5 : s.contacts === 0 && s.alpha > 13.5 * DEG;
  sound.step(s.engine_rpm ?? 0, (s.indicated_airspeed ?? 0) / KT, s.mach ?? 0, (s.afterburner_left > 0.5) || (s.afterburner_right > 0.5), horn && s.status === 0);
  if (horn && s.status === 0) {
    ctx.font = "700 22px system-ui, -apple-system, sans-serif"; ctx.textAlign = "center";
    ctx.lineWidth = 4; ctx.strokeStyle = "rgba(0,0,0,.6)"; ctx.strokeText("STALL", cx, cy - 60);
    ctx.fillStyle = "#ff4a42"; ctx.fillText("STALL", cx, cy - 60); ctx.textAlign = "left";
    mark(cx - 45, cy - 82, 90, 28);
  }

  { const r = drawLever(ctx, leverRect(), input.throttle); mark(r.x, r.y, r.w, r.h, 0); }
  if (!sr71 && layout.trim) { const r = drawTrimScale(ctx, layout.trim, input.trim); mark(r.x, r.y, r.w, r.h, 1); }

  if (stick.id !== null) {
    ctx.strokeStyle = "rgba(232,241,245,.5)"; ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.arc(stick.ox, stick.oy, 70, 0, 7); ctx.stroke();
    ctx.fillStyle = "rgba(232,241,245,.6)";
    ctx.beginPath(); ctx.arc(stick.ox + stick.x * 70, stick.oy + stick.y * 70, 16, 0, 7); ctx.fill();
    mark(stick.ox - 72, stick.oy - 72, 144, 144);
  }
}
function roundRect(x, y, w, h, r) {
  ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}

const simDate = (s) => new Date(epoch.getTime() + s.tick / core.schema.tick_hz * 1000 + skyShift * 3600000);
/** Sun and Moon as seen from the aircraft right now. Recomputed twice a second of flight time. */
function skyAt(s) {
  const when = simDate(s), key = Math.floor(when.getTime() / 500);
  if (key !== skyKey) { skyNow = sky.at(when, s.lat / DEG, s.lon / DEG, s.altitude); skyKey = key; }
  return skyNow;
}
const cost = { panelMs: 0, frames: 0 };
// What the HUD painted last frame (CSS pixel rectangles, with margins), and what it paints this frame.
let hudRects = [], hudClear = true;
// ?annhold=<ms>: a longer hold for captures on a slow software renderer (a frame can take seconds there).
const alerts = annunciator(Number(params.get("annhold")) || undefined);
let lastShown = [];
const drawn = [];
const mark = (x, y, w, h, m = 3) => drawn.push({ x: x - m, y: y - m, w: w + 2 * m, h: h + 2 * m });
// For screenshots only (sim.pose): a camera placed by latitude, longitude, height above the ground, heading and pitch,
// instead of the aircraft's eye. Physics is untouched.
let pose = null;
function posed(cam) {
  if (!pose) return cam;
  const D = Math.PI / 180, h = pose.heading * D, p = pose.pitch * D;
  const ned = renderer.frame.toNed(pose.lat, pose.lon, world.tile.ground(pose.lat, pose.lon).height + pose.agl);
  cam.eye.set(ned);
  cam.fwd.set([Math.cos(p) * Math.cos(h), Math.cos(p) * Math.sin(h), -Math.sin(p)]);
  cam.right.set([-Math.sin(h), Math.cos(h), 0]);
  cam.down.set([cam.fwd[1] * cam.right[2] - cam.fwd[2] * cam.right[1], cam.fwd[2] * cam.right[0] - cam.fwd[0] * cam.right[2], cam.fwd[0] * cam.right[1] - cam.fwd[1] * cam.right[0]]);
  return cam;
}
function paint() {
  const s = core.snapshot(), seen = skyAt(s);
  if (sceneOn) {
    // The aircraft as drawn (layers/aircraft.js): its pose is the pilot's eye and the body axes; controls by schema name.
    let body = cameraFromSnapshot(s, toScene, camera);
    if (SCAFFOLD) body = scaffoldBody(body, scaffoldCam);
    if (view.mode === "tower" && !view.towerEye) view.towerEye = placeTower(body, view.eyeBody);
    const names = core.controls ?? core.schema.controls, scale = core.schema.control_scale;
    const raw = (name) => { const i = names.indexOf(name); return flownControls && i >= 0 ? flownControls[i] : 0; };
    const control = (name) => raw(name) / scale;
    // flaps and fuel_selector are position indices (core/src/controls.rs), not thousandths. The cockpit poses from these.
    const controls = { pitch: control("pitch"), roll: control("roll"), throttle: control("throttle"), mixture: control("mixture"),
      trim: control("trim"), flaps: raw("flaps") / 3, fuel: raw("fuel_selector"), yaw: control("yaw") };
    const vehicle = { body, view: view.mode, pitch: control("pitch"), roll: control("roll"), yaw: control("yaw"), brake: sr71 ? control("brake") : Math.max(control("brake_left"), control("brake_right")),
      throttle: s.throttle, rpm: readings?.rpm ?? 0, onGround: s.contacts > 0, airspeed: s.true_airspeed, controls,
      type: VISUAL, snapshot: sr71 ? Object.assign(Object.create(s), sr71.visual(s)) : s, stub: visualStub, seconds: s.tick / core.schema.tick_hz,
      readings, systems: !sr71 && core.schema.c172_systems ? readSystems(s, core.schema) : null, date: simDate(s), palette: paletteFor(seen.sun.altitude), panel3d: !(layout.kind === "cockpit" && !layout.items3d) };
    renderer.draw(posed(viewCamera(body, view, viewCam)), W, H, F, layout.cy, seen, s.tick / core.schema.tick_hz, simDate(s), vehicle);
  }
  // The instruments: the model's readings, then only what changed is redrawn.
  const t0 = performance.now();
  work.panel = 0; work.hud = 0;
  ({ readings, state: panelNow } = readPanel(s, panelNow ?? panelState(s), panelCfg, core.schema.tick_hz));
  const navReading = sr71 ? null : radio.read(core);
  if (navReading) readings.nav = navReading;
  panelCfg.cageDg = false;
  // The HUD shares the instruments' canvas: last frame's HUD is cleared and the instruments under it redrawn first.
  ctx = panel.context();
  const pr = Math.min(3, devicePixelRatio || 1);
  ctx.setTransform(pr, 0, 0, pr, 0, 0);
  // After a relayout (a view or size change) everything is cleared and redrawn, so nothing drawn for the old layout lingers.
  if (hudClear) { hudRects = [{ x: 0, y: 0, w: W, h: H }]; hudClear = false; panel.invalidate(); }
  for (const r of hudRects) ctx.clearRect(r.x, r.y, r.w, r.h);
  panel.invalidateRects(hudRects);
  panel.draw(readings, paletteFor(seen.sun.altitude), { sys: !sr71 && core.schema.c172_systems ? readSystems(s, core.schema) : null, apHeading: ap.on ? ap.heading / DEG - (panelCfg.variationEast ?? 0) : null });
  ctx.setTransform(pr, 0, 0, pr, 0, 0);
  work.panel = performance.now() - t0;
  cost.panelMs += work.panel; cost.frames++;
  const t1 = performance.now();
  hud(s);
  if (sr71) sr71.draw(ctx, s, mark, ap.on);
  hudRects = drawn.splice(0);
  syncControls();
  work.hud = performance.now() - t1;
}
/** For checks: draw one frame now and return it, scene, instruments and HUD together, as a PNG data URL. */
function capture() {
  const was = sceneOn; sceneOn = true; panel.invalidate(); renderer.snap(); paint(); sceneOn = was;
  const out = document.createElement("canvas");
  out.width = instCanvas.width; out.height = instCanvas.height;
  const c2 = out.getContext("2d");
  for (const cv of [sceneCanvas, instCanvas, canvas]) c2.drawImage(cv, 0, 0, out.width, out.height);
  return out.toDataURL("image/png");
}

// One frame queued at a time. A paused flight draws the frame that shows the pause, then stops, so a screenshot is
// not waiting on a software renderer that never goes idle. Looking around, or the gyro, keeps the frames coming.
let frameQueued = false;
function ensureFrame() {
  if (frameQueued) return;
  frameQueued = true;
  requestAnimationFrame((t) => { frameQueued = false; frame(t); });
}
function frame(now) {
  if (benchActive) return;
  // The frame timestamp can predate `last` on the first frame, so clamp both ways.
  const dt = Math.min(0.1, Math.max(0, (now - last) / 1000)); last = now;
  frameClock.tick(now);
  const turned = gyro.turn();
  if (turned) {
    const rest = FRAMING[VISUAL].rest;
    view.pinned = true;
    if (view.mode === "chase") view.yaw = turned.yaw;
    else { view.yaw = Math.max(-2.36, Math.min(2.36, rest.yaw + turned.yaw)); view.pitch = Math.max(-0.96, Math.min(1.05, rest.pitch + turned.pitch)); }
    if (view.mode === "cockpit") relayout();
  }
  if (!head.held && view.mode === "cockpit" && (view.yaw !== FRAMING[VISUAL].rest.yaw || view.pitch !== FRAMING[VISUAL].rest.pitch) && !view.pinned) Object.assign(view, recentre(view, FRAMING[VISUAL].rest, dt));
  if (governor && ++govFrames % 30 === 0) {
    const step = governor.update(now, frameClock.stats());
    if (step !== govStep) { govStep = step; setTier(step.tier, false); }
  }
  acc = paused ? 0 : acc + dt;
  const hz = core.schema.tick_hz, ticks = Math.floor(acc * hz);
  acc -= ticks / hz;
  profile.tick(now);
  const t0 = performance.now();
  work.autopilot = 0;
  if (mode === "live") stepLive(ticks, dt);
  else if (mode === "replay") stepReplay(ticks);
  work.step = performance.now() - t0 - work.autopilot;
  paint();
  if (!markedFrame) { markedFrame = true; performance.mark("sim:frame1"); window.gradsimBoot?.frame(); }
  if (!markedWorld && (++telFrames & 31) === 0 && renderer.settled()) { markedWorld = true; performance.mark("sim:world"); }
  if (fpsOn && renderer) {
    const c = renderer.counters();
    profile.record({ ...work, ...(sceneOn ? renderer.timing() : {}) }, { tiles: c.tiles - countsBefore.tiles, cells: c.cells - countsBefore.cells });
    countsBefore = c;
  }
  // A flight opened paused from a link keeps drawing until the world it shows has streamed in.
  if (!paused || gyro.on || head.held || (now < settleUntil && !renderer.settled())) ensureFrame();
}

/** Benchmark mode (bench.js): runs every scenario at every tier, then shows the report; Close resumes flying. */
async function startBench() {
  benchActive = true; openMenu(false);
  const { runBench, showReport, SCENARIOS } = await import("./bench.js");
  // For quick runs (and this machine's checks): ?benchTiers=low,high, ?benchFrames=n (measured frames per scenario).
  const n = Number(params.get("benchFrames")) || 0;
  const opts = { tiers: params.get("benchTiers")?.split(",") ?? undefined, scenarios: n ? SCENARIOS.map((sc) => ({ ...sc, frames: n, warmup: Math.min(sc.warmup, n) })) : undefined };
  const host = { core, renderer, canvas: sceneCanvas, paint, work, vehicle: VISUAL, counts: glCounts,
    setTier: (n) => setTier(n), governorOff: () => governor?.disable(),
    startAt: (st) => { if (st === "runway") window.sim.start("runway"); else if (st.final) window.sim.start("final", st.final); else window.sim.view(st.view); },
    setView: (m) => setView(m), setTime: (iso) => window.sim.setTime(iso), pause: (on) => setPaused(on) };
  const doc = await runBench(host, { ...Object.fromEntries(Object.entries(opts).filter(([, v]) => v)), onProgress: (t) => showMsg("Benchmark: " + t + "\nThe same frames on every device.") });
  showMsg(""); window.__benchReport = doc;
  showReport(doc, { again: startBench, close: () => { benchActive = false; setPaused(false); last = performance.now(); ensureFrame(); } });
}

export async function bootFlight(scene, catalog = null) {
  flightScene = scene; flightCatalog = catalog; scenarioId = scene.scenario ?? "calm";
  resize();
  // Observer mode is started by index.html, which loads this module only for a flight. The splash (gradsimBoot) is already painted.
  window.gradsimBoot?.mark("modules");
  try {
    const bytes = async (url) => (await fetch(url)).arrayBuffer();
    window.gradsimBoot?.working("wasm");
    window.gradsimBoot?.working("terrain");
    window.gradsimBoot?.working("ephemeris");
    let wasm;
    // A region that can be flown, by `?place=<id>&mode=flight` (web/world/regions.json: its manifest and start runway);
    // without a place, Westchester exactly as before.
    let worldBase = "world/";
    if (scene.place) {
      const regions = await (await fetch("world/regions.json")).json(), r = regions.regions.find((x) => x.id === scene.place);
      if (r && r.modes.includes("flight") && r.start) { const k = r.manifest.lastIndexOf("/"); worldBase = k < 0 ? "world/" : "world/" + r.manifest.slice(0, k + 1); START.airport = r.start.airport; START.runway = r.start.runway; }
    }
    const note = (kind, phase) => { if (phase === "done" && (kind === "terrain" || kind === "ephemeris")) window.gradsimBoot?.mark(kind); };
    [wasm, world] = await Promise.all([
      bytes("sim.wasm").then((b) => { window.gradsimBoot?.mark("wasm"); return b; }),
      loadWorld(worldBase, bytes, async (url) => (await fetch(url)).json(), note),
    ]);
    // A link to an instant names the build that saved it: fly that build from the archive when this page can drive it.
    const archived = async (path) => { const res = await fetch(path); return res.ok ? res.arrayBuffer() : null; };
    coreChoice = await chooseCore(scene.state, wasm, archived, { preferCurrent: wantsCurrentCore(location.hash) });
    core = coreChoice.core; wasm = coreChoice.bytes;
    // The autopilot is optional: without it the page still flies, and the AP button is hidden.
    try { autopilot = createAutopilot(await bytes("ext/autopilot.wasm")); } catch (err) { console.warn("no autopilot: " + err); $("ap").hidden = true; }
    core.setTerrainTile(world.tileBytes);
    const { airport, end, other } = runwayEnd(world.manifest, START.airport, START.runway);
    const ground = (lat, lon) => world.tile.ground(lat, lon).height;
    // The published visual glide path; 50 ft and 3 degrees where NASR gives none.
    const tch = (end.threshold_crossing_height_ft ?? 50) * FT, gpa = end.glide_path_angle?.degrees ?? 3;
    PLACES = {
      runway: { lat: end.lat, lon: end.lon, heading: end.true_heading },
      final: finalApproach(end, other, FINAL.distance, tch, gpa, FINAL.speed, ground),
    };
    if (params.get("vehicle") === "sr71") {
      // The continental base's coarse physics tile (world/conus/manifest.json physics, bake/conus.py): ground under the
      // SR-71 anywhere in the conterminous US, consulted where the region's tile does not reach (core: tile, else coarse
      // tile, else level). Without it (a copy without the base) the chain is tile, else level, as before.
      try { core.setCoarseTile(await loadCoarsePhysics("world/conus/", bytes, async (url) => (await fetch(url)).json())); }
      catch (err) { console.warn("no continental physics tile: " + err); }
      sr71 = await createSr71Page(core, { bytes, end, ground, places: PLACES });
      // The SR-71's switches for touch (the keys G, H, K do the same): a row above the buttons, left.
      const sw = document.createElement("div");
      sw.id = "sr71sw";
      // In the thumb row in place of the Cessna's flap selector (the SR-71 has none), in the same style.
      sw.style.cssText = "display:flex; gap:8px; flex:1 1 0"; $("flaps").style.display = "none";
      const labels = { KeyG: () => "Gear " + (sr71.state().gear ? "dn" : "up"), KeyH: () => "SAS " + (sr71.state().sas ? "on" : "off"), KeyK: () => "Chute" };
      for (const code of Object.keys(labels)) {
        const b = document.createElement("button");
        b.style.cssText = "flex:1 1 0";
        const paint = () => { b.textContent = labels[code](); };
        b.addEventListener("click", (e) => { e.preventDefault(); sr71.key(code, false); for (const c of sw.children) c.paint(); });
        b.paint = paint; paint(); sw.appendChild(b);
      }
      $("thumbs").appendChild(sw);
      setInterval(() => { for (const c of sw.children) c.paint(); }, 500);   // keys and resets change them too
      $("keys").textContent += " · " + sr71.keys;
    }
    // The scene is built in the local frame of the runway threshold, on the ground.
    const anchor = { lat: end.lat, lon: end.lon, elevation: ground(end.lat, end.lon) };
    const device = deviceClass({ coarse: matchMedia("(pointer: coarse)").matches, anyCoarse: matchMedia("(any-pointer: coarse)").matches,
      touchPoints: navigator.maxTouchPoints ?? 0, ua: navigator.userAgent, shortSide: Math.min(screen.width || Infinity, screen.height || Infinity) });
    deviceKind = device;
    renderer = createRenderer(sceneCanvas, world, anchor, airport, { tier: params.get("quality"), device, base: worldBase });
    if (device !== "desktop" && !params.get("quality") && params.get("governor") !== "0") { governor = createGovernor(renderer.tier()); govStep = governor.step(); }
    setTier(renderer.tier(), false);
    setReport(reportOn);
    papiOverlay = createPapiOverlay(world, renderer);
    // The heading indicator is magnetic with the airport's NASR variation; without one it is labelled true.
    panelCfg = panelConfig(airport.magnetic_variation, panelCfg.hundredths);
    // Layers the link switches (`hide`, `show`), against the renderer's defaults; the menu's toggles are written back the same way.
    layerDefault = Object.fromEntries(renderer.layers().map((l) => [l.id, l.on]));
    const noLayer = [...(scene.hide ?? []), ...(scene.show ?? [])].filter((id) => !(id in layerDefault));
    for (const id of scene.hide ?? []) if (id in layerDefault) renderer.setLayer(id, false);
    for (const id of scene.show ?? []) if (id in layerDefault) renderer.setLayer(id, true);
    buildLayerMenu();
    if (!sr71 && core.schema.c172_systems) buildScenarioMenu(); else $("scenarios").previousElementSibling.style.display = "none";
    relayout();
    sky = createSky(world.ephemerisBytes, world.manifest.ephemeris);
    window.gradsimBoot?.working("buildings");
    window.gradsimBoot?.working("imagery");
    window.gradsimBoot?.watch(() => renderer.unsettled());
    where = params.get("start") === "final" ? "final" : "runway";
    reset();
    if (scene.lat != null) {
      const g = world.tile.ground(scene.lat, scene.lon);
      const h = scene.h ?? 300;
      const ell = scene.ref === "msl" ? h + g.geoid : scene.ref === "ground" ? g.height + h : h;
      const agl = Math.max(2, ell - g.height);
      // A position link above the pattern is a cruise, not the 70 kt final. At 9,000 ft a C172
      // indicating 70 kt is below a useful cruise, and the same link on the SR-71 is its Mach 3
      // cruise (sr71-page.js), not the Cessna's approach speed.
      const high = agl > 500;
      const speed = sr71 ? (high ? 3 * 296.9 : 180) : (high ? 120 * KT : FINAL.speed);
      PLACES.view = { lat: scene.lat, lon: scene.lon, heading: end.true_heading, spawn: { kind: "airborne", height: agl, speed }, cruise: high && !sr71 };
      where = "view"; reset();
    }
    if (scene.time) { timeTouched = true; skyShift = (Date.parse(scene.time) - epoch.getTime()) / 3600000; }
    if (scene.view) setView(scene.view);
    // A link to an instant (`#s=`): continue from it, paused, or say why not and stay on the query's start.
    const restored = scene.state ? restoreState(scene.state) : false;
    noteFlight();
    if (sr71) setInstruments(false);
    // The briefing sheet (the data's credits are in the menu, About). A state link shows its instant, or its refusal, instead.
    // The tab says what is flown and where, not the default place.
    document.title = `${sr71 ? "SR-71A" : "Cessna 172"}: ${airport.name}`;
    if (!scene.state) {
      // The instructions of the device in hand: keys where there is a keyboard and a fine pointer, touch otherwise.
      const touchFirst = matchMedia("(pointer: coarse)").matches;
      openBrief(`Runway ${end.id}, ${airport.name}`, touchFirst
        ? [`Field elevation ${airport.elevation_ft.toFixed(0)} ft. Drag anywhere to fly; the throttle is on the right edge.`,
          "Full power, rotate at 55 kt, climb at 73 kt (Vy).", "Flaps and trim are at the bottom; mixture, magnetos and fuel under Systems.", "The flight waits until you tap Fly."]
        : [`Field elevation ${airport.elevation_ft.toFixed(0)} ft. Arrow keys move the stick (down pulls), W and S the throttle, A and D the rudder, B the brakes.`,
          "Full power, rotate at 55 kt, climb at 73 kt (Vy).", "[ and ] trim. Flaps are at the bottom; mixture, magnetos and fuel under Systems. M opens the menu, which lists every key.",
          "The flight waits: Space or Enter starts it."]);
      if (sr71) openBrief("SR-71A", sr71.welcome.split("\n").filter(Boolean));
    }
    if (stateNote) showMsg(stateNote.text);
    else if (noLayer.length) showMsg(`This place has no layer “${noLayer.join("”, “")}”. The rest of the link was opened.`);
    else setTimeout(() => { if (mode === "live" && core.get("status") === 0) showMsg(""); }, 7000);
    // For automated checks: the same objects the page flies with.
    window.sim = {
      /** The Tape autopilot: toggle it, and read what it is doing. */
      autopilot: () => toggleAutopilot(), ap: () => ({ loaded: autopilot !== null, on: ap.on, calls: ap.calls, micros: ap.micros, heading: ap.heading, stick: ap.stick }),
      sr71: () => sr71?.state() ?? null,
      /** The address of this instant, written now (Copy link without the clipboard), and what became of the state this page was opened with. */
      link: () => { noteFlight(true); return location.href; }, linkLog: () => ({ carried: linkLog, rows: recorder.rows.length }),
      state: () => ({ carried: !!scene.state, restored, forked, refused: restored ? null : stateNote, note: stateNote, core: { how: coreChoice.how, build: core.build, wanted: coreChoice.wanted, why: coreChoice.why } }),
      core, input, capture, log: () => sealed(), mode: () => mode, replay: () => startReplay(), message: () => $("msg").textContent,
      /** The nav radio: its state, and mode/step/obs/directTo. */
      radio,
      /** Aim the view: setView(mode) and a look yaw (right positive) and pitch, degrees, for checks. */
      look: (mode, yaw = 0, pitch = 0) => { setView(mode); view.yaw = yaw * Math.PI / 180; view.pitch = pitch * Math.PI / 180; },
      scene: (on) => { sceneOn = on; ensureFrame(); }, shiftHours: (h) => { skyShift = h; ensureFrame(); }, sky: () => skyAt(core.snapshot()),
      /** Start again on the runway ("runway") or on final approach ("final"). */
      start: (kind, metres) => {
        if (!PLACES[kind]) throw new Error("no start " + kind);
        if (kind === "final") PLACES.final = finalApproach(end, other, metres ?? FINAL.distance, tch, gpa, FINAL.speed, ground);
        where = kind; reset();
      },
      /** For views and checks: start in level flight anywhere, `agl` metres above the ground, heading in degrees true. */
      view: ({ lat, lon, heading, agl, speed }) => {
        PLACES.view = { lat, lon, heading, spawn: { kind: "airborne", height: agl, speed: speed ?? FINAL.speed } };
        where = "view"; reset();
      },
      /** Set the light to a UTC instant (ISO 8601) without touching the flight: the Time button's shift, computed. */
      setTime: (iso) => {
        const want = Date.parse(iso);
        const used = Math.min(sky.to.getTime(), Math.max(sky.from.getTime(), want));
        skyShift = (used - epoch.getTime() - core.get("tick") / core.schema.tick_hz * 1000) / 3600000;
        if (used !== want) showMsg("Outside the ephemeris (" + sky.from.toISOString().slice(0, 10) + " to " + sky.to.toISOString().slice(0, 10) + ").\nShowing the nearest covered instant.");
        ensureFrame();
      },
      layers: () => renderer.layers(), layer: (id, on) => { renderer.setLayer(id, on); buildLayerMenu(); },
      /** Graphics quality tier ("low", "medium", "high"), and the frame-time statistics shown by the readout. */
      tier: (name) => { if (name) setTier(name); return renderer.tier(); }, frameTimes: () => frameClock.stats(), fps: (on) => setFps(on),
      /** The device class the page detected and the frame-rate governor's state (null when it is off). */
      device: () => device, governor: () => governor && { ...governor.state, steps: governor.steps.length },
      /** The annunciator's active keys (hud-status.js), for checks. */
      annunciations: () => alerts.active(), annunciationsShown: () => lastShown,
      /** For captures (headless timing means nothing): put the governor on rung `i` of its ladder and hold it there. */
      governStep: (i) => { if (!governor) governor = createGovernor(renderer.tier()); governor.force(i); govStep = governor.step(); setTier(govStep.tier, false); governor.disable(); return { ...govStep }; },
      inspect: (id) => renderer.inspect(id), debug: (id, what) => renderer.debug(id, what),
      /** The last frame's main-thread work by part (ms) and the streaming counters; the readout's worst frame. */
      timing: () => ({ ...work, ...renderer.timing(), ...renderer.counters() }), worstFrame: () => profile.worst(),
      /** The view: { mode: "cockpit" | "chase", yaw, pitch (radians), distance, height (m) }; returns the current one. */
      camera: (v) => { if (v) { Object.assign(view, v); view.pinned = v.yaw !== undefined || v.pitch !== undefined; if (v.mode) setView(v.mode); else relayout(); ensureFrame(); } return { ...view }; },
      /** The fraction of the viewport that shows the world (not the airframe), from the last frame's aircraft pass. */
      coverage: () => renderer.inspect("aircraft").worldFraction ?? 1,
      /** Primary faces, tachometer and trim, clear of the cabin mesh at the rest eye. Every LOD. */
      facesClear: () => {
        const blocked = {};
        for (const lod of ["low", "medium", "high"]) {
          const r = facesClear(lod);
          if (!r.ok) blocked[lod] = r.blocked;
        }
        return { ok: Object.keys(blocked).length === 0, blocked };
      },
      /** Screenshots: place the camera ({ lat, lon, agl, heading, pitch } in degrees and metres), or null for the aircraft's eye. */
      pose: (p) => { pose = p; ensureFrame(); },
      /** For checks and screenshots: draw frames until the streamed imagery for this view is in (or `ms` pass). */
      settle: async (ms = 20000) => {
        // One frame sets the view; then only streaming runs (the page's own loop keeps the scene as it was).
        const t0 = performance.now(), draw = () => { const was = sceneOn; sceneOn = true; paint(); sceneOn = was; };
        draw();
        while (performance.now() - t0 < ms) { renderer.pump(64); if (renderer.settled()) { draw(); return true; } await new Promise((r) => setTimeout(r, 15)); }
        return false;
      },
      /** The instruments: last readings, the layout, what the panel redrew, and the PAPI as drawn on screen. */
      readings: () => readings, layout: () => layout, panelStats: () => ({ ...panel.stats, paintPanelMs: cost.panelMs, paintFrames: cost.frames }),
      resetStats: () => { Object.assign(panel.stats, { frames: 0, redrawn: 0, ms: 0, worstMs: 0 }); cost.panelMs = 0; cost.frames = 0; },
      papi: () => papiOverlay.inspect(), papiProjected: () => papiOverlay.projected(), instruments: (on) => { setInstruments(on); ensureFrame(); }, setting: (hundredths) => setSetting(hundredths),
      localSetting: () => localSetting(), pause: (on) => setPaused(on), paused: () => paused, menu: (open) => openMenu(open),
      config: () => ({ ...panelCfg }),
      /** The airframe drawn and its stand-in state for effects the physics does not have yet (aircraft/sr71.js readSr71). */
      visual: () => VISUAL,
      /** Runway wetness, 0 dry to 1 soaked. Omit the argument to read it. */
      wet: (w) => (w === undefined ? renderer.wet() : (renderer.wet(w), ensureFrame(), renderer.wet())),
      /** One frame drawn now with the page's own counts (?count=1 or ?bench=1): draw calls, vertices, GPU memory by kind. */
      count: () => { if (!glCounts) return null; const was = sceneOn; sceneOn = true; glCounts.beginFrame(); paint(); sceneOn = was; return { ...glCounts.frame, memory: glCounts.memory() }; },
      benchReport: () => window.__benchReport ?? null, visualStub: (o) => { if (o) Object.assign(visualStub, o); return { ...visualStub }; },
      /** For measuring: `n` frames of the panel redrawing everything, then `n` of it redrawing what changed. ms per frame. */
      benchPanel: (n) => {
        const s0 = core.snapshot(), time = (f) => { const t = performance.now(); for (let i = 0; i < n; i++) f(i); return (performance.now() - t) / n; };
        const full = time(() => { panel.invalidate(); panel.draw(readPanel(s0, panelState(s0), panelCfg, core.schema.tick_hz).readings, "day"); });
        const still = time(() => panel.draw(readPanel(s0, panelState(s0), panelCfg, core.schema.tick_hz).readings, "day"));
        const moving = time((i) => panel.draw(readPanel({ ...s0, roll: s0.roll + i * 1e-3, heading: s0.heading + i * 1e-3, impact_pressure: s0.impact_pressure * (1 + i * 1e-3) }, panelState(s0), panelCfg, core.schema.tick_hz).readings, "day"));
        return { full, still, moving, elements: Object.keys(layout.items).length };
      },
    };
    performance.mark("sim:ready");
    last = performance.now();
    if (params.get("bench")) startBench(); else ensureFrame();
    // The places and scenes of observer mode (web/world/regions.json), fetched after the first frame for the menu.
    setTimeout(() => fetch("world/regions.json").then((r) => r.json()).then((regions) => {
      const go = (q, text) => { const b = document.createElement("button"); b.textContent = text; b.addEventListener("click", (e) => { e.preventDefault(); location.search = q; }); return b; };
      const aircraft = params.get("vehicle") === "sr71"
        ? [go("?mode=flight", "Fly the Cessna 172"), go("?mode=flight&vehicle=sr71&start=final", "SR-71A: Mach 3 at 75,000 ft")]
        : [go("?mode=flight&vehicle=sr71", "Fly the SR-71A (parked, runway 16)"), go("?mode=flight&vehicle=sr71&start=final", "SR-71A: Mach 3 at 75,000 ft")];
      $("places").replaceChildren(...aircraft, ...regions.regions.filter((r) => r.modes.includes("observe")).map((r) => go("?place=" + r.id, "Look from " + r.name)),
        ...(regions.presets ?? []).map((p) => go("?preset=" + encodeURIComponent(p.id), p.name)));
    }).catch(() => {}), 1500);
  } catch (err) {
    showMsg("Could not start.\n" + err);
    document.getElementById("boot")?.classList.add("is-done");
    dispatchEvent(new CustomEvent("sim:fatal", { detail: err }));
  }
}
