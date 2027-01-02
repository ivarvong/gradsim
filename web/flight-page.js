import { askForFlight, bytes, COUNTRY, flightWorld, forget, json, nearestWorld } from "./files.js";
import { loadCore, quantise, Recorder, Replay, parseLog, c172Wire, GroundWanted } from "./sim-host.js";
import { fieldOf, openCountry, parseCountry, NOT_MADE } from "./country.js";
import { createHistory, database } from "./flight-history.js";
import { fieldList, findFields, icao, route, routeLines, routeWords, way, whereabouts, ago } from "./airports.js";
import { createCruise, engage, release as letGo, look as lookAhead, refuses, nextStop, slowly, risingGround, createAwake, RULE } from "./cruise.js";
import { loadWorld, runwayEnd, localFrame, relate, finalApproach, approachPlacement, runwayTerms, bearingAndDistance } from "./world.js";
import { createSky } from "./sky.js";
import { createSr71Page } from "./sr71-page.js";
import { loadCoarsePhysics } from "./world/conus.js";
import { vehicleOptions, startOptions, weatherOptions, timeOptions, dayTimes, flightAddress } from "./flight-sheet.js";
import { closeLook, gripPositions, projectGrips, gripAt, lookTargets } from "./aircraft/c172-reach.js";
import { flightRuntime } from "./aircraft/runtime.js";
import { trainingLayers, approachGeometry, ilsMonitor, displayTraining } from "./training.js";
import { pilotCommand } from "./flight-deck.js";
import { prepareAsset } from "./gfx/jobs.js";
import { heroSky, sceneryWind } from "./gfx/flight-renderer.js";
import { readPanel, readSystems, panelConfig, panelState, parseSetting, settingFor, SETTING } from "./instruments.js";
import { DOWNWIND_DEC_24, DOWNWIND, establishDownwind, energyMeter, patternLog, TARGET_FT } from "./practice.js";
import { createRadio, APPROACHES, VORS } from "./nav.js";
import { layoutPanel, createPanel, paletteFor } from "./panel.js";

import { frameTimes, frameProfile } from "./gfx/frametime.js";
import { VIEWS, viewCamera, DEFAULT_VIEW, look, recentre, looksAround, placeTower, cameraFromSnapshot, newCamera } from "./camera.js";
import { createSound } from "./sound.js";
import { deviceClass } from "./gfx/quality.js";
import { createGovernor } from "./gfx/governor.js";
import { watchGraphics } from "./again.js";
import { IS_SMALLER } from "./lab/hero/fit.js";
import { createPacer, createRefresh } from "./gfx/pacer.js";
import { gatherFacts, reportLines, drawReportPanel } from "./gfx/report.js";
import { createRecorder, watchLongTasks } from "./gfx/recorder.js";
import { usageSwitch, noticeLine, noticeSeen, showNotice } from "./usage.js";
import { annunciator, systemAlerts, drawModes, drawAnnunciationLine, drawCaption, drawLever, drawLeverFigure, drawTrimScale } from "./hud-status.js";
import { visualAircraft, scaffolded, scaffoldBody, FRAMING, SR71_EYE_BODY, C172_EYE_BODY, cockpitBoresight, cockpitFocal, pilotFraming, seatViewStep } from "./camera.js";
import { pilotEye, parseHeight, parseSitting } from "./aircraft/pilot-eye.js";
import { at as stationAt } from "./aircraft/c172-geometry.js";
import { buildUrl, SCENARIOS } from "./scene.js";
import { prepareFlightWeather } from "./wx/flight.js";
import { trimCruise, trimAir, establishFinal, flySettle, APPROACH, APPROACH_DEC_9, APPROACH_DEC_24 } from "./spawn-trim.js";
import { chooseCore, wantsCurrentCore, kinematicNote } from "./core-archive.js";
import { encodeState, decodeState, readHeader, headerMismatch, mismatchError, packPanel, unpackPanel, heldControls, encodeLog, decodeLog, URL_LIMIT } from "./state-url.js";
import { createKeyTimeline, keyEvent, advanceKeys, settleKeys, clearKeys, tickTime } from "./keytime.js";
import { createYoke, stepYoke, YOKES, createHand, stepHand, fingerSteer, createAssist, stepAssist, groundLine, ballOf, ASSIST, createKeyHold, stepKeyHold } from "./pilot.js";
import { readPads, bindingsFor, connectedPads, createBindingScreen } from "./gamepad.js";
import { pressFor, isHoldKey, holdPairs, heldValues, helpGroups, TOUCH } from "./keys.js";
import { qRefFor, TRIM, createTrimKey, stepTrimKey, trimTap, runwayList, localRunways, assistWanted, SETTING_KEYS, loadChoice, saveChoice, MOUSE,
  dragTravel, lockTravel, travelToYoke, travelToHand, deviceOf, hintsFor, dueHint, startHint, indicatorRect, drawControls, hudItems, annunciationSlot, handsDefault, handsAfter, touchControls, leverDrag, leverFigure } from "./fly.js";
import { checkCockpitSight, primaryBounds, dialsOnScreen } from "./aircraft/c172-sight.js";
import { createHead, stepHead, headTouchdown, headCrash, applyHead, createChase, stepChase, gradeLanding } from "./feel.js";
import { createCheckride } from "./checkride/page.js";

// Where to start: an airport and runway end from the baked FAA data, parked on it or on final to it.
const START = { airport: "HPN", runway: "16" };
const KT = 0.514444, FT = 0.3048, DEG = Math.PI / 180;
// On final: one nautical mile out on the published visual glide path, at 70 kt, flaps up. Power and trim that give
// about 62 kt and a 3-degree descent hands off for the first seconds in this simulator (CALIBRATED by flying it, not
// from a handbook; the c172 branch's model holds 62 kt where the old one held 70: flaps are the pilot's to lower).
const FINAL = { distance: 1852, speed: 70 * KT, throttle: 0.25, trim: 0.2 };
let wxFlight = null;       // the link's weather (web/wx/flight.js): its scenario lines and its report
/** The Cessna's scenario text: the preset's, with the weather's lines when the link has weather. */
const scenarioText = (id) => { const t = SCENARIOS.find((sc) => sc.id === id)?.text ?? ""; return wxFlight ? wxFlight.scenario(t) : t; };
let PLACES = null;         // { runway, final }: spawn places filled from the world manifest
let finalPlace = null;     // (metres) => the start on final that far before the threshold
let where = "runway";      // which of PLACES the next reset uses
let PLACE = null;          // the place the current flight started from
let readEnergy, readPattern;
let flownFrom = 0;         // the tick at which the pilot's own flying began (after an established start's settle)
let land = null;           // the country's ground under a Cessna's flight (country.js GroundStream), where there is one
let drawnFrames = 0, landWait = false;      // the flight stands still: the ground ahead has not come yet
let toScene = null;        // relates the core's anchor frame to the scene frame
let landing = null;        // the start runway's landing threshold and bearing: { threshold: { lat, lon }, bearing }
let toRunway = null;       // a touchdown along and across the core's anchor, as past that threshold and right of the centreline
let landedOn = null;       // the last touchdown on another runway: { past its threshold, right of its centreline (m), driftKt, lengthFt, widthFt }
/** As toRunway, for the last touchdown, wherever it was (instruments.js readSystems): not a number where no runway known is under it, 20 km and more from the start. */
const touched = (along, across) => landedOn ? [landedOn.past, landedOn.right, landedOn.driftKt]
  : Math.hypot(along, across) > 20e3 ? [NaN, NaN, NaN] : toRunway?.(along, across) ?? [along, across];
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
const showMsg = (t, graphics = false) => { $("msg").textContent = t; $("msg").style.display = t ? "block" : "none"; $("msg").classList.toggle("graphics", graphics); };
/** About the graphics: a small line under the buttons, clear of every control and behind an open sheet. The instruments fly on. */
const showGraphicsMsg = (t) => showMsg(t, true);
// What the page tells the pilot in passing (a hint for the start, a controller plugged in, a lever moved by a key) is
// an annunciation: one short line on the mode row at the top edge, gone in a few seconds. Never a box over the view.
const said = [];
let saidSeq = 0;
/** `tag`: a later line with the same tag takes the earlier one's place (the flaps stepped twice say one thing). */
/** One press of a seat-view key: only in the Cessna's cockpit view, where the seat is. */
function seatView(what, dir, words) {
  if (sr71 || view.mode !== "cockpit") return;
  view[what] = seatViewStep(what, view[what], dir);
  say(words(view[what]), "info", "seatview"); relayout(); ensureFrame();
}
function say(text, level = "info", tag = null) {
  if (tag) for (let i = said.length - 1; i >= 0; i--) if (said[i].tag === tag) said.splice(i, 1);
  said.push({ key: "say:" + (++saidSeq), text, level, tag, until: performance.now() + 7000 }); ensureFrame();
}
// Whose hands (fly.js handsAfter): a finger has the brake button, the flap selector and the throttle lever on the screen;
// a keyboard or a controller has none of them over the panel, and is told what changed instead. The last input decides,
// and before any, the device's pointer.
let hands = handsDefault(matchMedia("(pointer: coarse)").matches);
let stickHands = hands === "touch" ? "hand" : "keys";
function sawInput(kind) {
  const next = handsAfter(hands, kind);
  if (next === hands) return;
  hands = next;
  if (layout) { relayout(); ensureFrame(); }
}
addEventListener("pointerdown", (e) => sawInput(e.pointerType === "touch" || e.pointerType === "pen" ? "touch" : "mouse"), true);
// Settings kept on this device and never in a link (fly.js SETTING_KEYS, gamepad.js STORAGE_KEY). A browser may refuse storage.
const store = (() => { try { return window.localStorage; } catch { return null; } })();
const history_ = createHistory(store, database());      // how a flight too long for its link got here (flight-history.js)
// ---- What the pilot feels (feel.js, sound.js): the head's motion, the chase camera's, the sound's events and the
// landing's verdict. All of it reads the flight and none of it is read by it. The settings are kept on this device:
// the volume (0..1), mute, and the camera's motion (1 full, 0.5 reduced, 0 off; reduced when the system asks for less).
const readNumber = (key, fallback) => { try { const v = store?.getItem?.(key); const n = v === null || v === undefined ? NaN : Number(v); return Number.isFinite(n) ? n : fallback; } catch { return fallback; } };
const keep = (key, value) => { try { store?.setItem?.(key, String(value)); } catch { /* a browser may refuse storage */ } };
const feel = { head: createHead(), chase: createChase(), motion: readNumber(SETTING_KEYS.motion, matchMedia("(prefers-reduced-motion: reduce)").matches ? 0.5 : 1),
  wall: 0, tick: -1, air: 0, wasGround: null, status: 0, vs: 0, lastTouch: -1e9, bounces: 0, crashAt: 0, cardUntil: 0, card: null, paved: true };
sound.volume(readNumber(SETTING_KEYS.volume, 0.7)); sound.mute(loadChoice(store, SETTING_KEYS.mute) === true);
function paintFeel() {
  $("volume").value = String(sound.mute() ? 0 : Math.round(sound.volume() * 100));
  $("motion").value = String(feel.motion >= 1 ? 1 : feel.motion > 0 ? 0.5 : 0);
}
function setMotion(m) { feel.motion = m; keep(SETTING_KEYS.motion, m); paintFeel(); ensureFrame(); }
/** The pilot's height and seat-to-eye height, cm, as typed in Settings and kept on this device; null: not said, today's design
 * eye. They move the Cessna's seat and the eye with it (camera.js pilotFraming). The SR-71's seat is taken to be raised or
 * lowered until the eye is at the cockpit's design point, whoever sits in it. */
const pilotSet = { height: parseHeight(readText(SETTING_KEYS.pilotHeight)), sitting: parseSitting(readText(SETTING_KEYS.pilotSitting)) };
let pilotSeat = pilotFraming(pilotSet.height, pilotSet.sitting);
function readText(key) { try { return store?.getItem?.(key) ?? ""; } catch { return ""; } }
function setPilot(what, text) {
  const cm = (what === "height" ? parseHeight : parseSitting)(text), key = what === "height" ? SETTING_KEYS.pilotHeight : SETTING_KEYS.pilotSitting;
  if (cm === null && String(text).trim()) return paintPilot(what);      // not a height: said, and nothing changed
  pilotSet[what] = cm;
  if (cm === null) { try { store?.removeItem?.(key); } catch { /* a browser may refuse storage */ } } else keep(key, cm);
  pilotSeat = pilotFraming(pilotSet.height, pilotSet.sitting);
  if (VISUAL === "c172") view.seat = pilotSeat.seat;
  paintPilot(); relayout(); ensureFrame();
}
function paintPilot(refused = null) {
  $("pilotSection").hidden = VISUAL !== "c172";
  for (const [id, what] of [["pilotHeight", "height"], ["pilotSitting", "sitting"]]) if (refused !== what) $(id).value = pilotSet[what] === null ? "" : `${pilotSet[what]} cm`;
  const { height, sitting } = pilotSet, p = pilotEye(height, sitting), cm = (v) => `${Math.abs(v * 100).toFixed(0)} cm`;
  $("sittingLine").hidden = height === null && sitting === null;      // asked only of someone who has said how tall they are
  $("pilotNote").hidden = !refused && $("sittingLine").hidden;
  $("pilotNote").textContent = refused === "height" ? "Type a height like 6'4\" or 193 cm." : refused === "sitting" ? "Type the distance from a hard seat to the corner of your eye, like 34 in or 87 cm."
    : height === null && sitting === null ? ""
    : `Eye ${cm(p.up)} ${p.up < 0 ? "lower" : "higher"} and ${cm(p.aft)} ${p.aft < 0 ? "forward" : "back"} from an average man's.`;
}
/** The result card (index.html #result): a landing's verdict or the end of the flight, large enough to read at a glance. */
function showCard(card, seconds) {
  const el = $("result");
  feel.card = card; feel.cardUntil = seconds ? performance.now() + seconds * 1000 : Infinity;
  if (!card) { el.classList.remove("open"); return; }
  const line = (cls, text) => { const d = document.createElement("div"); d.className = cls; d.textContent = text; return d; };
  el.replaceChildren(line("title", card.title), line("big", card.big), ...card.lines.map((t) => line("line", t)));
  el.dataset.level = card.level; el.classList.add("open");
}
/**
 * Once per frame drawn, before the view is taken: the events (a touchdown, the end of the flight) as sound, head
 * motion and the card, and the head's and the chase camera's own motion on the page's clock (still while paused).
 */
function feelFrame(s) {
  // The head and the chase camera move by the frame's own span (the whole refreshes it is shown for, from the loop),
  // not by the wall clock at the time this runs, which wanders a millisecond or two a frame and made them beat.
  const now = performance.now(), dt = paused || waiting ? 0 : Math.min(0.1, Math.max(0, paintSpan ?? (now - feel.wall) / 1000));
  feel.wall = now;
  const onGround = s.contacts > 0, hz = core.schema.tick_hz;
  // A new flight (a reset, a restored state, a replay begun): nothing carries over, and no event is made of the start.
  if (s.tick < feel.tick || feel.wasGround === null) {
    Object.assign(feel, { head: createHead(), chase: createChase(), air: 0, wasGround: onGround, status: s.status, bounces: 0, lastTouch: -1e9, crashAt: 0 });
    sound.reset(); showCard(null); $("impact").classList.remove("on");
  }
  const ticks = s.tick - feel.tick; feel.tick = s.tick;
  if (!onGround) feel.air += ticks / hz;
  if (onGround && !feel.wasGround && feel.air > 0.4 && s.status === 0) {
    const line = groundLine(localRunways(runways, s.lat, s.lon), [0, 0], s.heading), [past, right] = toRunway?.(s.touchdown_along, s.touchdown_across) ?? [];
    landedOn = line && !(past > -60 && past < (landing.lengthFt ?? 0) * FT + 60 && Math.abs(right) < landing.widthFt * FT)
      ? { past: line.past, right: line.offset, driftKt: s.ground_speed / KT * Math.sin(s.ground_track - line.heading), lengthFt: line.length / FT, widthFt: line.runway.width / FT } : null;
    const ys = !sr71 && core.schema.c172_systems ? readSystems(s, core.schema, touched) : null, td = ys?.touchdown ?? null;
    const sink = td ? td.sinkFpm * FT / 60 : Math.max(0, -feel.vs), groundKt = (td ? td.groundKt : s.ground_speed / KT);
    sound.touchdown(sink / FT * 60, groundKt, td?.first === "left" || td?.first === "right" ? td.first : "both");
    headTouchdown(feel.head, sink);
    feel.bounces = s.tick - feel.lastTouch < 10 * hz ? feel.bounces + 1 : 0; feel.lastTouch = s.tick;
    if (td && !training.find(l => l.id === "pattern")?.on) {
      const v = gradeLanding(td, landedOn ?? (landing?.lengthFt && Number.isFinite(td.alongFt) ? { lengthFt: landing.lengthFt, widthFt: landing.widthFt } : null), feel.bounces);
      showCard({ title: v.title, level: v.level, big: `${v.sink}  ·  ${v.speed}`, lines: [v.where, ...v.notes] }, 9);
    }
    feel.touchdowns = (feel.touchdowns ?? 0) + 1;
  }
  if (onGround !== feel.wasGround) { feel.wasGround = onGround; if (onGround) feel.air = 0; }
  if (!onGround) feel.vs = s.vertical_speed;
  // The end of the flight is an event: the impact is heard and felt, and then the report, not a box at once.
  if (s.status !== 0 && feel.status === 0) {
    sound.crash(s.ground_speed / KT); showCard(null);
    if (feel.motion > 0) { headCrash(feel.head); $("impact").classList.add("on"); }
    if (mode === "live") {
      $("msg").style.display = "none"; feel.crashAt = now + 1100;
      feel.crash = { title: core.statusLabel(s.status), level: "poor", big: `${Math.round(s.ground_speed / KT)} kt  ·  ${Math.round(Math.abs(feel.vs) / FT * 60)} ft/min down`,
        lines: [hands === "touch" ? "Flight, then Start over flies again; Replay watches it back" : "R: fly again  ·  P: watch it back"] };
    }
  }
  feel.status = s.status;
  if (feel.crashAt && now >= feel.crashAt) { feel.crashAt = 0; showCard(feel.crash); }
  if (feel.card && now > feel.cardUntil) showCard(null);
  // The surface under the wheels, for the rumble: a runway of the world, or not.
  if (onGround && s.ground_speed > 0.5 && (feel.frames = (feel.frames ?? 0) + 1) % 8 === 0) feel.paved = groundLine(localRunways(runways, s.lat, s.lon), [0, 0], s.heading) !== null;
  // Over, the core's last tick stands frozen: its forces and speeds are not the wreck's, which lies still.
  stepHead(feel.head, s.status !== 0 ? { onGround: true, groundSpeed: 0 } : { ax: s.specific_force_x, ay: s.specific_force_y, az: s.specific_force_z, pitchRate: s.pitch_rate, rollRate: s.roll_rate, buffet: s.buffet ?? 0, onGround, groundSpeed: s.ground_speed, paved: feel.paved }, dt, feel.motion);
  if (view.mode === "chase") view.chase = stepChase(feel.chase, { heading: s.heading, roll: s.roll, ax: (s.specific_force_x ?? 0) - 9.80665 * Math.sin(s.pitch), fpa: Math.atan2(s.vertical_speed, Math.max(5, s.ground_speed)) }, dt, feel.motion);
  else { view.chase = null; feel.chase.heading = null; }
}
// Controllers (gamepad.js): every connected device is read each frame through its bindings, which are loaded when a
// device is plugged in or pulled out and changed on the Controls sheet.
const getPads = () => { try { return navigator.getGamepads?.() ?? []; } catch { return []; } };
let padBindings = {}, padPrev = null, padNow = null, padAt = 0, pausePoll = 0;
function refreshPads() { padBindings = bindingsFor(store, getPads()); bindScreen?.refresh(); armPausePoll(); }
addEventListener("gamepadconnected", (e) => {
  refreshPads(); sawInput("pad");
  say((e.gamepad.mapping === "standard" ? "GAMEPAD" : "CONTROLLER") + " CONNECTED: BINDINGS IN THE MENU");
});
addEventListener("gamepaddisconnected", () => refreshPads());
/** One sample of the controllers (gamepad.js readPads); a button's press does what its key does. Not while a sheet is open: a press there is for the binding screen. */
function pollPads() {
  padAt = performance.now();
  padNow = readPads(getPads(), padBindings, padPrev);
  padPrev = padNow.next;
  if (modelSeat && (padNow.pressed.length || padNow.held.brakes || padNow.moved.throttle ||
      Object.values(padNow.rates).some(Boolean) || Object.entries(padNow.axes).some(([k, v]) => k !== "throttle" && v))) humanSeat();
  if (padNow.pressed.length) sawInput("pad");
  if (core && !helpOpen()) for (const name of padNow.pressed) PAD_ACTIONS[name]?.();
  return padNow;
}
/** A paused flight draws no frames, so nothing would read the controller's pause button: read it slowly meanwhile. */
function armPausePoll() {
  if (!paused || pausePoll || connectedPads(getPads()).length === 0) return;
  pausePoll = setInterval(() => { if (performance.now() - padAt > 60) pollPads(); }, 80);
}

// ---- Input: produces analogue control positions, nothing else --------------
// Held keys (keytime.js): `pressed` is the keyboard as the window last heard it; `keys` is what the flight has been
// told, tick by tick, from the events' own times, so a key held for 0.2 s is 24 ticks of input at any frame rate.
const keyline = createKeyTimeline(), keys = keyline.down, pressed = new Set();
let keyWall = 0;                     // the page's clock at the last frame: where this frame's keys begin
// An event's own time, on the page's clock, never ahead of it (a script's event may carry none).
const keyStamp = (e) => { const now = performance.now(); return e.timeStamp > 0 && e.timeStamp < now ? e.timeStamp : now; };
/** The window has lost the keyboard, or may have: no key stays down, and nothing waits to be flown. */
function dropKeys() { pressed.clear(); clearKeys(keyline); }
// What is flown: the yoke and the pedals as they stand after every device and the auto-rudder, and the levers.
const input = { pitch: 0, roll: 0, rudder: 0, trim: 0, throttle: 0, brake: 0, brakeLeft: 0, brakeRight: 0 };
const stick = { id: null, ox: 0, oy: 0, x: 0, y: 0 };
// The pilot's hands and feet (pilot.js, fly.js): the keyboard's virtual yoke, the auto-rudder, the trim keys and the
// rocker, the mouse in pointer-lock flying, the parking brake, and what the last frame did (the indicator, sim.controls).
let yoke = createYoke(), handYoke = createHand(), assist = createAssist(), trimKey = createTrimKey();
// The keys' hand (pilot.js stepKeyHold): the arrow keys hold the attitude they set. The Cessna's, with the keys in hand,
// unless the pilot turned it off (kept on this device); sim.keyHold is for this page load only.
let keyHold = createKeyHold();
const holdSet = { session: null, stored: loadChoice(store, SETTING_KEYS.keyHold) };
const keyHoldIsOn = () => holdSet.session ?? holdSet.stored ?? true;
function toggleKeyHold() {
  const on = !keyHoldIsOn();
  holdSet.session = null; holdSet.stored = on; saveChoice(store, SETTING_KEYS.keyHold, on);
  say(on ? "ATTITUDE HOLD ON: LET GO AND IT STAYS" : "ATTITUDE HOLD OFF: THE YOKE CENTRES", "info", "keyhold"); paintBrake(); ensureFrame();
}
let trimBtn = 0;                     // the touch rocker held: -1 nose down, 1 nose up
let parking = false;
let runways = [];                    // fly.js runwayList: built once per world, for the auto-rudder's centreline
let aboardFields = null;              // with `airport=`: the region's airports and the one the flight starts from, for the programs aboard
let startField = null;                // the airport of the country this flight starts from (`airport=`), for the Flight sheet: { id, name, runway }
let startName = "";                  // the runway end the flight starts on or approaches, for the hints
const mouse = { want: loadChoice(store, SETTING_KEYS.mouseYoke) === true, locked: false, pos: { x: 0, y: 0 } };
// The auto-rudder: `session` is sim.assist's word for this page load, `stored` the pilot's own choice on this device.
const assistSet = { session: null, stored: loadChoice(store, SETTING_KEYS.assist) };
let assistSay = 0, assistSeq = 0;    // which announcement of its state is showing (0: none)
const pilot = { yoke: { pitch: 0, roll: 0, rudder: 0 }, assistOn: false, assistFlying: false, assistRudder: 0, line: false, horn: false };
const assistIsOn = () => assistWanted({ session: assistSet.session, stored: assistSet.stored, has: padNow?.has });
function toggleAssist() {
  const on = !assistIsOn();
  assistSet.session = null; assistSet.stored = on; saveChoice(store, SETTING_KEYS.assist, on);
  assistSay = ++assistSeq; paintBrake(); ensureFrame();
}
// The runway's lights by day (lab/hero/renderer.js runwayLightsByDay): off, as an airport has them in good visibility. For checks: sim.runwayLights.
let runwayLights = false;
function setRunwayLights(on) {
  runwayLights = !!on;
  if (renderer?.runwayLightsByDay) runwayLights = !!renderer.runwayLightsByDay(runwayLights);
  ensureFrame();
  return runwayLights;
}
function setParking(on) { parking = on; if (!on && hands === "keys") say("PARK BRAKE OFF", "info", "park"); paintBrake(); ensureFrame(); }
const deviceNow = () => deviceOf({ stick: (padNow ?? pollPads()).has.stick, locked: mouse.locked, coarse: matchMedia("(pointer: coarse)").matches });
/** The brake button, as the state is: a parking brake set with the keys shows on it, and pressing it lets that off. */
function paintBrake() { $("brake").textContent = parking ? "PARK" : "BRAKE"; $("brake").classList.toggle("on", brakeHeld || parking); }
// Mouse yoke (fly.js lockTravel): with the pointer locked the mouse moves the yoke, which stays where it is put; a
// click centres it. The setting is the pilot's and is kept; Escape only lets the mouse go, and the next click on the
// view takes it again. Backspace turns the setting off.
function setMouseWant(on) { mouse.want = on; saveChoice(store, SETTING_KEYS.mouseYoke, on); paintBrake(); }
function lockMouse() {
  try { const asked = canvas.requestPointerLock?.(); asked?.catch?.(() => say("MOUSE YOKE: CLICK THE VIEW")); }
  catch { say("MOUSE YOKE: THE BROWSER REFUSED THE MOUSE", "caution"); }
}
function toggleMouseYoke() {
  if (mouse.want) { setMouseWant(false); if (mouse.locked) document.exitPointerLock?.(); return; }
  setMouseWant(true); lockMouse();
}
document.addEventListener("pointerlockchange", () => {
  mouse.locked = document.pointerLockElement === canvas; mouse.pos = { x: 0, y: 0 };
  paintBrake(); ensureFrame();
  if (mouse.locked) say("MOUSE YOKE: CLICK CENTRES, BACKSPACE OFF");
});
document.addEventListener("mousemove", (e) => { if (mouse.locked) mouse.pos = lockTravel(mouse.pos, e.movementX || 0, e.movementY || 0); });
// Look-around (cockpit) and orbit (chase) by dragging the upper part of the screen or with the right mouse button;
// the head recentres on release, a double tap recentres the orbit too (camera.js look, recentre, looksAround).
const head = { id: null, x: 0, y: 0, lastTap: 0, held: false };
const lever = { id: null, y0: 0, y: 0, from: 0 };
let brakeHeld = false, brakeTap = false;   // brakeTap: touched since the last tick flown, so a tap between two slow frames still brakes for a tick
const nudgeTrim = (d) => { input.trim = Math.max(-1, Math.min(1, input.trim + d)); };
// The Cessna's cockpit controls beyond stick, rudder, throttle and trim (schema 7 controls, by name): the flap lever's
// detent (0..3 for 0, 10, 20, 30 degrees), mixture (1 full rich .. 0 idle cut-off), carburettor heat, the magneto
// switch and the fuel selector (named positions from the schema), the starter held, differential toe brakes.
const cab = { flaps: 0, mixture: 1, heat: 0, mags: "both", fuel: "both", startUntil: 0, brakeLeft: false, brakeRight: false };
const MAGS = ["both", "left", "right", "off"], FUELS = ["both", "left", "right", "off"];
const nextOf = (list, v) => list[(list.indexOf(v) + 1) % list.length];
const flapStep = (d) => {
  cab.flaps = Math.max(0, Math.min(3, cab.flaps + d)); syncControls(true);
  // No selector on the screen to show it: said once, at the top edge.
  if (hands === "keys") say(cab.flaps ? `FLAPS ${[0, 10, 20, 30][cab.flaps]}` : "FLAPS UP", "info", "flaps");
};
/** Move a panel item now, between two ticks, and write it in the log: a replay moves it at the same tick. */
const setItem = (name, value) => { core.set(name, value); recorder.noteSet(core.get("tick"), name, value); };
/** What the fuel truck still waits for, in words, or null when both tanks can be filled (the core looks again). */
function fuelWaits() {
  if (!core || mode !== "live" || !core.settable.includes("fuel.left")) return "The tanks can't be filled now.";
  const s = core.snapshot();
  if (s.status !== 0) return "This airplane is past fuelling. Start over to fly again.";
  if (s.contacts === 0) return "Land first: the truck comes to an airplane standing with its engine off.";
  if (s.ground_speed >= 0.3) return "Stop first: the truck comes to an airplane standing with its engine off.";
  if (s.engine_rpm >= 1) return "Stop the engine first: mixture to Cut-off.";
  return Math.min(s.fuel_left, s.fuel_right) < FULL_KG - 0.1 ? null : "Both tanks are full.";
}
const FULL_TENTHS = 215, FULL_KG = 21.5 * 6 * 0.45359237;    // each tank, tenths of a US gallon and kg (core/src/c172/mass.rs)
/** Both tanks filled, now: the flight's clock and its log go on. */
function fillTanks() {
  const waits = fuelWaits();
  if (waits) return void say(waits);
  for (const tank of ["fuel.left", "fuel.right"]) setItem(tank, FULL_TENTHS);
  syncControls(true); noteFlight(); ensureFrame();
  say("Both tanks full, 40 usable gallons. Mixture rich, magnetos both, then start.");
}

/** One hour later in the day, inside the baked DE440's span (sky.js): past its end the clock cannot show the day. */
function advanceTime() {
  if (sky && core) {
    const next = new Date(epoch.getTime() + core.get("tick") / core.schema.tick_hz * 1000 + (skyShift + 1) * 3600000);
    if (!sky.covers(next)) { showMsg("The ephemeris ends " + sky.to.toISOString().slice(0, 10) + ".\nThe clock stays inside it."); return; }
  }
  skyShift += 1; timeTouched = true; timeName = "set"; renderer?.snap(); noteFlight();
}
// What each key that acts once per press does, by the action names of the key table (keys.js KEYS): the handler below
// looks a key up there and calls its action here with the row's argument and whether Shift is down. The help sheet is
// drawn from the same table (test/flight-page.test.mjs holds the two together).
const KEY_ACTIONS = {
  reset() { reset(); noteFlight(); },
  replay() { startReplay(); },
  log() { showLog(); },
  copyLink() { copyLink(); },
  autopilot() { toggleAutopilot(); },
  time() { advanceTime(); },
  switchStart() { switchStart(); },
  view() { cycleView(); },
  focus(name) { selectLook(name); },
  glance(dir) {
    if (focusName) selectLook(null);
    if (view.mode !== "cockpit") return;
    const yaw = dir * Math.PI / 2;
    view.pinned = !(view.pinned && view.yaw === yaw);
    Object.assign(view, view.pinned ? { yaw, pitch: -14 * DEG } : FRAMING[VISUAL].rest);
    ensureFrame();
  },
  pause() { if (briefShown) { closeBrief(); setPaused(false); } else setPaused(!paused); },
  menu() { showSheet(sheet === "menu" ? null : "menu"); },
  help() { showSheet(helpOpen() ? null : "help"); },
  escape() { if (sheet) showSheet(null); else if (focusName) selectLook(null); },
  instruments() { setInstruments(!instrumentsOn); },
  altimeter(d) { nudgeSetting(d); },
  // The seat view's own adjustments (camera.js SEAT_VIEW): the seat's height, a lean towards the panel, the zoom.
  seat(d) { seatView("seatHeight", d, (v) => `SEAT ${v > 0 ? "+" : ""}${Math.round(v * 100)} CM`); },
  lean(d) { seatView("lean", d, (v) => `LEAN ${Math.round(v * 100)} CM`); },
  zoom(d) { seatView("zoom", d, (v) => `ZOOM ${v.toFixed(1)}`); },
  assist() { toggleAssist(); },
  keyHold() { if (!sr71) toggleKeyHold(); },
  mouseYoke() { toggleMouseYoke(); },
  parkingBrake() { setParking(!parking); },
  flaps(d) { if (!sr71) flapStep(d); },
  carbHeat() { cab.heat = cab.heat ? 0 : 1; syncControls(true); },
  magnetos() { cab.mags = nextOf(MAGS, cab.mags); syncControls(true); },
  fuel() { cab.fuel = nextOf(FUELS, cab.fuel); syncControls(true); },
  cageDg() { panelCfg.cageDg = true; },
  // The nav radio: the mode (VOR, ILS, GPS), the tuned station, the OBS (Shift: ten degrees), a GPS direct-to.
  navMode(_, shift) { radio.mode(shift ? -1 : 1); },
  navStation(_, shift) { radio.step(shift ? -1 : 1); },
  obs(d, shift) { radio.obs(d * (shift ? 10 : 1)); },
  directTo() { radio.directTo({ lat: core.get("lat") * 180 / Math.PI, lon: core.get("lon") * 180 / Math.PI }); },
  sr71(code) { sr71?.key(code, false); },
};
// A controller's buttons (gamepad.js CONTROLS of kind "button") do what the keys do. `brakes` is held, not pressed.
const PAD_ACTIONS = {
  flapsDown: () => KEY_ACTIONS.flaps(1), flapsUp: () => KEY_ACTIONS.flaps(-1), parkingBrake: () => KEY_ACTIONS.parkingBrake(),
  view: () => KEY_ACTIONS.view(), pause: () => KEY_ACTIONS.pause(), autopilot: () => KEY_ACTIONS.autopilot(),
  assist: () => KEY_ACTIONS.assist(), reset: () => KEY_ACTIONS.reset(),
};
// Keys are taken from any keydown on the window, a script's as well as a keyboard's (the checks fly with them).
addEventListener("keydown", (e) => {
  sound.resume();
  if (e.target instanceof HTMLTextAreaElement || (e.target instanceof HTMLInputElement && e.target.type === "range")) return;
  if (/^(SELECT|SUMMARY|A)$/.test(e.target?.tagName) && e.code !== "Escape") return;   // a sheet's list, fold or link has its own keys
  // The browser's own shortcuts (reload, find, back) are not the aircraft's.
  // (macOS sends no keyup for a key let go while Command is down: with Command, nothing is held any more.)
  if (e.metaKey) dropKeys();
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const vehicle = runtime.vehicle;
  const k = pressFor(e.code, e.shiftKey, vehicle);
  const viewing = k?.act === "focus" || (k?.act === "escape" && focusName);
  if (modelSeat && !viewing && (isHoldKey(e.code, e.shiftKey, vehicle) || k)) humanSeat(e.code === "Space" && paused);
  if (briefShown && e.code === "Enter") { closeBrief(); setPaused(false); e.preventDefault(); return; }
  if (isHoldKey(e.code, e.shiftKey, vehicle) || pressFor(e.code, e.shiftKey, vehicle)) sawInput("key");
  if (isHoldKey(e.code, e.shiftKey, vehicle)) {
    // A trim key's tap is taken here, so one pressed and let go between two frames still trims (fly.js TRIM).
    if (!e.repeat && !pressed.has(e.code)) for (const [name, dir] of holdPairs(e.code, vehicle)) if (name === "trim") nudgeTrim(trimTap(dir));
    // A repeat of a key already down says nothing new; after the window was away it is how a key still held comes back.
    if (!pressed.has(e.code)) { pressed.add(e.code); keyEvent(keyline, e.code, true, keyStamp(e)); }
    e.preventDefault(); return;
  }
  if (!k) return;
  e.preventDefault();
  // Held keys repeat; a switch must not toggle back and forth while held. A knob (the OBS, the altimeter) turns on.
  if (e.repeat && !k.repeat) return;
  if (!core && !["menu", "help", "escape"].includes(k.act)) return;
  KEY_ACTIONS[k.act](k.arg, e.shiftKey);
});
addEventListener("keyup", (e) => {
  if (e.code === "MetaLeft" || e.code === "MetaRight") return dropKeys();
  if (pressed.delete(e.code)) keyEvent(keyline, e.code, false, keyStamp(e));
});
// A key let go while the window is elsewhere is never heard: no key stays down across that.
addEventListener("blur", dropKeys);
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") dropKeys(); });
// The same for fingers: a page that is hidden or loses the window while a finger is down (a call, the app switcher,
// a notification pulled over it) may never be told the finger lifted. No stick, lever, brake or trim rocker stays
// held across that; the parking brake is a switch and stays as it was set.
function dropPointers() {
  releaseGrip();
  stick.id = null; stick.x = stick.y = 0; lever.id = null; head.id = null; head.held = false;
  if (brakeHeld || trimBtn) { brakeHeld = brakeTap = false; trimBtn = 0; paintBrake(); }
}
addEventListener("blur", dropPointers);
addEventListener("pagehide", dropPointers);
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") dropPointers(); });

// A temporary optical look. Preserve seat, personal zoom and pinned head position.
let focusName = null, focusPose = null, returnView = null, grips = [], grasp = null, tapped = null;
function selectLook(name) {
  if (VISUAL !== "c172" || sr71) return;
  if (mouse.locked) document.exitPointerLock();
  releaseGrip();
  grips = [];
  if (name && !focusName) {
    returnView = view.mode;
    view.mode = "cockpit";
  }
  tapped = null;
  focusName = name === focusName ? null : name;
  if (!focusName && returnView) {
    view.mode = returnView;
    returnView = null;
  }
  showView();
  $("returnLook").hidden = !focusName;
  relayout(); ensureFrame();
}
function releaseGrip() {
  grasp = null;
  canvas.style.cursor = "";
  $("gripHint").hidden = true;
}
function hitGrip(e) {
  if (!focusName || mode !== "live" || sheet || pose) return null;
  const id = gripAt(grips, e.clientX, e.clientY, e.pointerType !== "mouse");
  return id === "navStation" && radio.state.mode === 2 ? null : id;
}
function hintGrip(id, e) {
  const hint = $("gripHint");
  if (!id) return releaseGrip();
  const text = {
    throttle: "Throttle " + Math.round(input.throttle * 100) + "%",
    mixture: "Mixture " + Math.round(cab.mixture * 100) + "%",
    carbHeat: "Carb heat " + (cab.heat ? "on" : "off"),
    trim: "Elevator trim · pull down for nose up",
    flaps: "Flap selector " + cab.flaps * 10 + "°",
    altimeter: "Altimeter " + (panelCfg.hundredths / 100).toFixed(2) + " inHg",
    obs: "OBS " + String(radio.state.obs).padStart(3, "0") + "°",
    navStation: radio.state.mode === 1 ? "ILS approach" : "VOR station",
    cageDg: "Sync gyro to compass",
  };
  const tap = id === "carbHeat" || id === "cageDg";
  canvas.style.cursor = tap ? "pointer" : "ns-resize";
  hint.textContent = text[id] + (tap ? "" : "  ↕");
  hint.hidden = false;
  hint.style.left = Math.max(4, Math.min(W - hint.offsetWidth - 8, e.clientX + 16)) + "px";
  hint.style.top = Math.max(4, e.clientY - 48) + "px";
}
function takeGrip(e) {
  const id = hitGrip(e);
  if (!id || modelSeat) return;
  grasp = { id, pointer: e.pointerId, y: e.clientY, x: e.clientX, moved: false, steps: 0,
    start: id === "throttle" ? input.throttle : id === "mixture" ? cab.mixture : cab.flaps };
  hintGrip(id, e);
}
const dials = { altimeter: 5, obs: 3, navStation: 18, trim: 9 };
function turnDial(id, steps) {
  if (!steps) return;
  if (id === "altimeter") setSetting(Math.max(SETTING.min, Math.min(SETTING.max, panelCfg.hundredths + steps)));
  else if (id === "trim") nudgeTrim(-steps * TRIM.tap);
  else if (id === "obs") radio.obs(steps);
  else if (id === "navStation") radio.step(steps % (radio.state.mode === 1 ? APPROACHES.length : VORS.length));
}
function moveGrip(e) {
  if (mode !== "live" || modelSeat || sheet) return releaseGrip();
  const { id, start, y, x } = grasp, dy = y - e.clientY;
  if (!grasp.moved && Math.hypot(dy, x - e.clientX) < 4) return;
  grasp.moved = true;
  if (id === "throttle" || id === "mixture") {
    const value = Math.min(1, Math.max(0, start + dy / Math.min(240, 0.39 * H)));
    if (id === "throttle") input.throttle = value;
    else cab.mixture = value;
  } else if (id === "flaps") {
    const notch = Math.max(0, Math.min(3, start - Math.round(dy / 32)));
    if (notch !== cab.flaps) flapStep(notch - cab.flaps);
  } else if (dials[id]) {
    const steps = Math.round(dy / dials[id]);
    turnDial(id, steps - grasp.steps);
    grasp.steps = steps;
  }
  syncControls(true); hintGrip(id, e); ensureFrame();
}
// Trackpads send many tiny pixel deltas for a single detent.
let scrollDial = null, scrollPixels = 0, scrollTime = 0;
canvas.addEventListener("wheel", e => {
  if (!focusName || grasp || mouse.locked || modelSeat || e.ctrlKey || !e.deltaY) return;
  const id = hitGrip(e);
  if (!dials[id]) return;
  e.preventDefault();
  if (scrollDial !== id || e.timeStamp - scrollTime > 200 || Math.sign(scrollPixels) !== Math.sign(e.deltaY)) scrollPixels = 0;
  scrollDial = id; scrollTime = e.timeStamp;
  scrollPixels += e.deltaMode ? Math.sign(e.deltaY) * 40 : e.deltaY;
  if (Math.abs(scrollPixels) < 40) return;
  scrollPixels %= 40;
  turnDial(id, -Math.sign(e.deltaY));
  hintGrip(id, e); ensureFrame();
}, { passive: false });

const leverRect = () => layout.lever;
const setLever = (y) => { lever.y = y; input.throttle = leverDrag(lever.from, lever.y0, y, 24, H - 24); ensureFrame(); };
/** The lever's touch zone: its rectangle widened for a thumb, to the screen edge on the right. */
const onLever = (x, y) => { const r = leverRect(); return hands === "touch" && x >= r.x - 20 && y >= r.y - 16 && y <= r.y + r.h + 16; };
canvas.addEventListener("pointerdown", (e) => {
  sound.resume();
  canvas.setPointerCapture(e.pointerId);
  // A sheet is up: a touch beside it closes it. The one a flight waits under stays until Fly; with no pilot to press it
  // (holdForBrief: a script's page does not wait) the touch closes it and flies.
  if (briefHeld) { showSheet(null); return; }
  if (briefShown) closeBrief();
  else if (sheet) { showSheet(null); return; }
  tapped = !modelSeat && e.button !== 2 && onPanel(e) ? { id: e.pointerId, x: e.clientX, y: e.clientY, at: performance.now() } : null;
  // Mouse yoke: a click centres the yoke; with the setting on and the mouse free, a left click on the view takes it.
  if (mouse.locked) { mouse.pos = { x: 0, y: 0 }; return; }
  if (focusName && (hitGrip(e) || !onLever(e.clientX, e.clientY))) {
    if (e.button === 2) selectLook(null);
    else if (e.button === 0 && !grasp) takeGrip(e);
    return;
  }
  if (mouse.want && e.pointerType === "mouse" && e.button === 0 && !onLever(e.clientX, e.clientY)) { lockMouse(); return; }
  if (onLever(e.clientX, e.clientY)) { lever.id = e.pointerId; lever.y0 = e.clientY; lever.from = input.throttle; setLever(e.clientY); }
  else if (head.id === null && (e.button === 2 || looksAround(view.mode, e.clientY, layout.cy))) {
    head.id = e.pointerId; head.x = e.clientX; head.y = e.clientY; head.held = true;
    const now = performance.now();
    if (now - head.lastTap < 300) Object.assign(view, view.mode === "chase" ? { yaw: 0, height: FRAMING[VISUAL].height } : FRAMING[VISUAL].rest);
    head.lastTap = now;
  }
  else if (stick.id === null) { stick.id = e.pointerId; stick.ox = e.clientX; stick.oy = e.clientY; stick.x = stick.y = 0; stick.touch = e.pointerType !== "mouse"; }
});
canvas.addEventListener("pointermove", (e) => {
  if (focusName && !mouse.locked) {
    if (grasp?.pointer === e.pointerId) moveGrip(e);
    else if (!grasp && !e.buttons) hintGrip(hitGrip(e), e);
  }
  if (e.pointerId === lever.id) setLever(e.clientY);
  if (e.pointerId === head.id) { Object.assign(view, look(view, e.clientX - head.x, e.clientY - head.y)); head.x = e.clientX; head.y = e.clientY; }
  if (e.pointerId === stick.id) Object.assign(stick, dragTravel(e.clientX - stick.ox, e.clientY - stick.oy));
});
/** Over the instrument panel in the Cessna's seat, on none of its grips and none of the page's own controls. */
const onPanel = (e) => !sr71 && VISUAL === "c172" && view.mode === "cockpit" && mode === "live" && !mouse.want && !(view.pinned && !focusName)
  && !onLever(e.clientX, e.clientY) && !hitGrip(e) && (focusName || e.clientY > layout.sill);
/** A tap on the panel comes closer to the part of it that was tapped (F2 to F4 do the same); a drag there flies, as anywhere. */
function tapPanel(e) {
  const tap = tapped; tapped = null;
  if (e.type !== "pointerup" || tap?.id !== e.pointerId || performance.now() - tap.at > 300 || Math.hypot(e.clientX - tap.x, e.clientY - tap.y) > 8) return;
  const near = projectGrips(lookTargets, camera, viewCam, W, layout.cy, F).map((t) => [t.id, Math.hypot(t.x - e.clientX, t.y - e.clientY)]).sort((a, b) => a[1] - b[1])[0][0];
  if (near !== focusName) selectLook(near);
}
const release = (e) => {
  if (grasp?.pointer === e.pointerId) {
    if (e.type === "pointerup" && !grasp.moved && mode === "live" && !modelSeat && ["carbHeat", "cageDg"].includes(grasp.id)) KEY_ACTIONS[grasp.id]();
    releaseGrip();
    ensureFrame();
  }
  if (e.pointerId === lever.id) { lever.id = null; ensureFrame(); }
  if (e.pointerId === head.id) { head.id = null; head.held = false; }
  if (e.pointerId === stick.id) { stick.id = null; stick.x = stick.y = 0; }
  if (tapped) tapPanel(e);
};
canvas.addEventListener("pointerup", release);
canvas.addEventListener("pointercancel", release);
canvas.addEventListener("lostpointercapture", release);
canvas.addEventListener("pointerleave", () => { if (!grasp) releaseGrip(); });

const press = (id, down, up) => {
  const b = $(id);
  b.addEventListener("pointerdown", (e) => { e.preventDefault(); down(b); });
  if (up) for (const ev of ["pointerup", "pointercancel", "pointerleave"]) b.addEventListener(ev, () => up(b));
};
// The brake button: held, it brakes; pressed with the parking brake set, it lets the parking brake off.
// Held on for a second after the airplane has stopped, it stays on: that is a finger's parking brake (parkByHand).
press("brake", () => { if (parking) parking = false; brakeHeld = brakeTap = true; stoodAt = null; paintBrake(); }, () => { brakeHeld = false; paintBrake(); });
let stoodAt = null;      // the tick since which the button has been held with the airplane standing still
function parkByHand(tick) {
  if (!brakeHeld || parking || core.get("contacts") === 0 || core.get("ground_speed") > 0.2) { stoodAt = null; return; }
  stoodAt ??= tick;
  if (tick - stoodAt < core.schema.tick_hz) return;
  parking = true; paintBrake(); say("BRAKES STAY ON. A TAP LETS THEM OFF", "info", "park");
}
// The trim rocker: a tap is a step, held it runs the wheel (fly.js TRIM), as the [ and ] keys do.
press("trimUp", () => { nudgeTrim(trimTap(1)); trimBtn = 1; }, () => { if (trimBtn === 1) trimBtn = 0; });
press("trimDn", () => { nudgeTrim(trimTap(-1)); trimBtn = -1; }, () => { if (trimBtn === -1) trimBtn = 0; });
press("pause", () => KEY_ACTIONS.pause());
press("menuBtn", () => KEY_ACTIONS.menu());
press("programsBtn", () => showSheet(sheet === "programs" ? null : "programs"));
// A sheet's items act on release (click), so a scroll of it does not press them.
const tap = (id, f) => $(id).addEventListener("click", (e) => { e.preventDefault(); f($(id)); });
tap("fillTanks", fillTanks);
// Copy link (the Flight sheet, or O): the URL of this instant. The query is the scene; the fragment is the flight (state-url.js).
async function copyLink() {
  noteFlight(!briefShown);   // before the first tick it is the flight as chosen; after it, this instant, which opens paused
  try { await navigator.clipboard.writeText(location.href); say("LINK COPIED", "info", "link"); $("share").textContent = "Link copied"; setTimeout(() => { $("share").textContent = "Copy link"; }, 2500); }
  catch { showMsg(location.href); }
}
tap("share", () => copyLink());
// The tab going away is the other moment worth keeping: the address then names where the flight was.
// Under the Flight sheet there is no instant yet: an address with one would open that in place of the sheet.
const leave = () => { hiddenAt ??= Date.now(); awake.want(false); noteFlight(!briefShown); };
let hiddenAt = null;
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") return leave();
  // A phone that was locked, or lay in another app, for more than a glance: the flight stands where it was, and waits for the pilot.
  if (hiddenAt !== null && Date.now() - hiddenAt > 3000 && !paused && mode === "live" && core?.get("status") === 0 && !modelSeat) setPaused(true, true);
  hiddenAt = null;
});
addEventListener("pagehide", leave);
tap("settingsBtn", () => showSheet("settings"));
tap("settingsDone", () => showSheet("menu"));
tap("helpBtn", () => showSheet("help"));
tap("helpClose", () => showSheet("settings"));
$("volume").addEventListener("input", () => {
  sound.resume(); const v = Number($("volume").value) / 100;
  if (v > 0) { sound.volume(v); keep(SETTING_KEYS.volume, v); }      // all the way left is silent, and keeps the level it had
  if (sound.mute() !== (v === 0)) { sound.mute(v === 0); saveChoice(store, SETTING_KEYS.mute, v === 0); }
});
/** A list on a sheet: `f` gets what was chosen, and the keys are the flight's again at once. */
const choose = (id, f) => $(id).addEventListener("change", () => { $(id).blur?.(); f($(id).value); });
choose("motion", (v) => setMotion(Number(v)));
choose("view", (v) => setView(v));
for (const [id, what] of [["pilotHeight", "height"], ["pilotSitting", "sitting"]]) {
  $(id).addEventListener("change", () => setPilot(what, $(id).value));
  // What is typed here flies nothing: the page takes its keys from the window.
  for (const type of ["keydown", "keyup"]) $(id).addEventListener(type, (e) => { if (e.key !== "Escape") e.stopPropagation?.(); if (type === "keydown" && e.key === "Enter") setPilot(what, $(id).value); });
}
// ---- The Flight sheet: what is flown, from where, in what air and light (flight-sheet.js) ------------------------------
let scenarioId = "calm", flightWind = null, timeName = "now", staged = {};
const fill = (select, options, value) => {
  select.replaceChildren(...options.map(([v, words]) => { const o = document.createElement("option"); o.value = v; o.textContent = words; return o; }));
  select.value = value;
};
/** The weather the flight has from its link or a report: a preset's id, "KHPN@hour", "record", or null. */
const linkedWeather = () => (wxFlight?.record ? flightScene.wx ?? "record" : null);
function paintFlight() {
  if (!core || !flightScene) return;
  const wx = linkedWeather(), place = flightScene.place ?? flightCatalog.defaultPlace;
  $("vehicleLine").hidden = $("weatherLine").hidden = false;
  fill($("vehicle"), vehicleOptions(), staged.vehicle ?? runtime.vehicle);
  fill($("start"), [...startOptions(flightCatalog, runtime.vehicle, place, where, { field: startField, chosen: staged.start && chosenStart }), ...(runtime.vehicle === "c172" ? [["other", "Another airport…"]] : [])], staged.start ?? `${startField ? "@" + startField.id : place}/${where}`);
  $("weatherLine").hidden = !runtime.aircraft.weather; $("weatherReport").hidden = !wxFlight?.briefing?.shown;
  fill($("weather"), weatherOptions(scenarioId, wx), staged.weather ?? (wx ? "wx:" + wx : scenarioId));
  fill($("time"), timeOptions(timeName === "set" ? simDate(core.snapshot()).getTime() : null), timeName);
  $("toLine").hidden = runtime.vehicle !== "c172"; paintGoing();
  // In flight a choice is only set out: the flight goes on until the button is pressed.
  const other = Object.keys(staged).length > 0;
  $("reset").textContent = other ? "Fly this instead" : "Start over"; $("reset").classList.toggle("primary", other);
}
/** Before the first tick a choice is made at once: here when only the start or the air changes, by its address for anything else. In flight it waits. */
function pick(what, value) {
  staged[what] = value;
  if (briefShown) flyStaged(); else paintFlight();
}
function flyStaged() {
  const choice = staged, [place, start] = (choice.start ?? "").split("/"), wx = linkedWeather(); staged = {};
  const here = !choice.vehicle && (!place || place === (startField ? "@" + startField.id : flightScene.place ?? flightCatalog.defaultPlace)) && !(choice.weather && (wx || choice.weather.startsWith("wx:")));
  if (!here) { location.assign(location.pathname + flightAddress({ ...sceneNow(), time: timeName === "now" ? null : new URLSearchParams(location.search).get("t") }, choice, flightCatalog)); return; }
  if (start) where = start;
  if (choice.weather) scenarioId = choice.weather;
  const waits = briefShown;
  reset(null, waits); noteFlight(false);
  if (waits) { paintFlight(); ensureFrame(); } else { showSheet(null); setPaused(false); hintStart(); }
}
for (const what of ["vehicle", "start", "weather"]) choose(what, (v) => { if (v !== "other") return pick(what, v); paintFlight(); openAirports("start"); });
choose("time", (v) => {
  timeName = v;
  const now = Date.now(), ticked = epoch.getTime() + core.get("tick") / core.schema.tick_hz * 1000, s = core.snapshot();
  const want = v === "now" ? now : dayTimes(simDate(s).getTime(), s.lon / DEG, (ms) => sky.at(new Date(ms), s.lat / DEG, s.lon / DEG, s.altitude).sun.altitude)[v];
  if (want === undefined) return;
  timeTouched = v !== "now"; skyShift = (want - ticked) / 3600000; renderer?.snap(); noteFlight(); ensureFrame();
});
tap("reset", () => { if (Object.keys(staged).length) return flyStaged(); reset(); noteFlight(); showSheet(null); setPaused(false); });
tap("replay", () => { startReplay(); showSheet(null); setPaused(false); });
tap("fly", () => { closeBrief(); setPaused(false); });
// A flight this device still has: its own address, opened as any other (the state in it picks the core, the ground and the log).
let kept = null;
function offerKept() {
  kept = checkride ? null : history_.unfinished();
  $("goOn").hidden = !kept; $("fly").classList.toggle("primary", !kept);
  if (kept) $("goOnWords").textContent = [kept.where, `${(kept.tick / core.schema.tick_hz / 60).toFixed(0)} min flown`, ago(Date.now() - kept.at)].filter(Boolean).join(", ");
}
tap("goOn", () => { if (!kept) return; history.replaceState(null, "", kept.link); location.reload(); });

// ---- Any airport, to start at or to go to (airports.js) ------------------------------------------------------------------
let going = null;                     // the field the flight is going to, one of `fields`
let fields = null, airportsFor = "start", chosenStart = null, countryFields = null;
/** The country's airports, once: for the lists here, the auto-rudder's centrelines, and where a kept flight is. */
const askCountryFields = () => (countryFields ??= bytes(COUNTRY.base + COUNTRY.airports, "low").then((b) => JSON.parse(new TextDecoder().decode(b))).catch((e) => { countryFields = null; throw e; }));
async function askFields() {
  if (fields) return fields;
  const all = await askCountryFields();
  // Over a region's own tile (an old link) no index was read: it is now.
  const index = land?.index ?? parseCountry(await bytes(COUNTRY.base + COUNTRY.index, "low")), k = index.perDegree;
  countryFields = null;      // eight thousand airports with their runways: a phone keeps the short list alone
  return fields ??= fieldList(all, flightCatalog.regions, (lat, lon) => (index.cells.get(Math.floor(lat * k) + "," + Math.floor(lon * k)) ?? NOT_MADE) !== NOT_MADE);
}
const hereNow = () => ({ lat: core.get("lat") / DEG, lon: core.get("lon") / DEG });
function openAirports(what) {
  airportsFor = what; $("airportsTitle").textContent = what === "start" ? "Start at" : "Going to"; $("airportSearch").value = "";
  showSheet("airports"); listAirports();
}
async function listAirports() {
  const box = $("airportList"), note = (text) => { const p = document.createElement("p"); p.textContent = text; return p; };
  if (!fields) box.replaceChildren(note("Fetching the airports…"));
  try { await askFields(); } catch { return box.replaceChildren(note("The list of airports did not load. Close this and try again.")); }
  if (sheet !== "airports" || !core) return;
  const typed = $("airportSearch").value, rows = findFields(fields, typed, hereNow());
  const row = (left, small, right, act) => {
    const b = document.createElement("button"), l = document.createElement("span"), r = document.createElement("span"), m = document.createElement("small");
    m.textContent = small; l.append(left, m); r.textContent = right; b.append(l, r); b.addEventListener("click", (e) => { e.preventDefault(); act(); }); return b;
  };
  box.replaceChildren(...(airportsFor === "going" && going && !typed ? [row("Nowhere in particular", "Clear " + going.name, "", () => goTo(null))] : []),
    ...rows.map((f) => row(`${icao(f.id)}  ${f.name}`, f.town, f.nm < 0.5 ? "here" : Math.round(f.nm) + " NM", () => (airportsFor === "start" ? startFrom(f) : goTo(f)))),
    ...(rows.length ? [] : [note(`Nothing called “${typed.trim()}” has ground to fly over yet.`)]));
}
$("airportSearch").addEventListener("input", listAirports);
for (const type of ["keydown", "keyup"]) $("airportSearch").addEventListener(type, (e) => { if (e.key !== "Escape") e.stopPropagation?.(); if (type === "keydown" && e.key === "Enter") $("airportSearch").blur?.(); });
tap("airportsDone", () => showSheet(airportsFor === "start" || briefShown ? "menu" : null));
tap("toBtn", () => openAirports("going"));
press("going", () => openAirports("going"));
function startFrom(f) { chosenStart = [f.start, `${f.name}, longest runway`]; showSheet("menu"); pick("start", f.start); }
function goTo(f) {
  going = f; if (!f) cruise.course = false;
  relayout(); showSheet(briefShown ? "menu" : null); paintGoing(); paintCruise(); ensureFrame();
}
/** The way to the field as it is now, or null. */
function wayThere() {
  if (!going || !core) return null;
  const s = core.snapshot(), gal = 6 * 0.45359237;
  return route({ ...hereNow(), groundSpeed: s.ground_speed, fuelGal: Math.max(0, s.fuel_left / gal - 1.5) + Math.max(0, s.fuel_right / gal - 1.5), gph: s.fuel_flow * 3600 / gal, variation: (s.magnetic_variation || 0) / DEG }, going);
}
let goingAt = 0;
/** The two lines between the buttons, twice a second, and the sheet's own while that is open. */
function paintGoing() {
  const r = wayThere(); goingAt = performance.now();
  $("going").hidden = !r || !layout.going;
  if (r) { const l = routeLines(r, going.id); $("goingTop").textContent = l.top; $("goingBelow").textContent = l.below; $("going").classList.toggle("low", l.low); $("going").setAttribute("aria-label", `Going to ${going.name}: ${routeWords(r)}`); }
  if (sheet !== "menu") return;
  $("toBtn").textContent = going ? icao(going.id) : "Choose"; $("toWords").hidden = !r; $("toWords").textContent = r ? `${going.name}: ${routeWords(r)}` : "";
}

// ---- The airplane's own autopilot, and faster time under it (cruise.js) ----------------------------------------------------
let cruise = createCruise(), rate = 1, engagedAt = 0;
const hasCruise = () => !sr71 && !!core?.settable.includes("ap_vertical");
/** Whether an autopilot has the stick: the airplane's own, or a program. */
const autopilotFlies = () => (cruise.on && core.get("autopilot_engaged") > 0.5) || !!(programs?.flies("pitch") && programs.flies("roll"));
let high = null;                      // the ground ahead that it would pass too low over (cruise.js risingGround)
function setCruise(on, why = "") {
  high = null; if (on === cruise.on) return;
  if (on) {
    const no = refuses(core.snapshot());
    if (no) return say(no);
    for (const p of programs?.host.programs ?? []) if (p.engaged && p.program.holds.some((n) => ["pitch", "roll", "yaw", "trim"].includes(n))) programs.host.release(p);
    notePrograms();
  }
  for (const [name, value] of on ? engage(cruise, core.snapshot()) : letGo(cruise)) setItem(name, value);
  engagedAt = core.get("tick");
  if (!on) rate = 1;
  if (why) say(why, "caution", "cruise");
  if (paused) noteFlight();
  paintCruise(); ensureFrame();
}
/** Before a tick is flown: the pilot's hand takes the stick back at once, and once a second the airplane's knobs are turned as the cruise wants them. */
function stepCruise(tick, hand) {
  if (!cruise.on) return;
  if (Math.abs(hand[0]) > RULE.take || Math.abs(hand[1]) > RULE.take) return setCruise(false, "AUTOPILOT OFF: YOU HAVE THE STICK");
  if (core.get("contacts") > 0) return setCruise(false, "AUTOPILOT OFF: ON THE GROUND");
  if (Math.abs(core.get("roll")) > RULE.over) return setCruise(false, "AUTOPILOT OFF: BANKED PAST 60 DEGREES");
  if (tick % RULE.every) return;
  if (programs?.flies("pitch", "roll", "trim")) return setCruise(false);
  if (tick - engagedAt > core.schema.tick_hz && core.get("autopilot_engaged") < 0.5) return setCruise(false, "THE AUTOPILOT LET GO: NO POWER TO IT");
  for (const [name, value] of lookAhead(cruise, core.snapshot(), core.panel(), going && way(hereNow(), going).course)) setItem(name, value);
  high = risingGround(core.snapshot(), cruise.altitude * FT, (lat, lon) => { const g = land?.ground(lat / DEG, lon / DEG); return g ? g.height - g.geoid : null; });
}
function steer(v) {
  if (v === "course" && !going) return openAirports("going");
  if (v === "off") return setCruise(false);
  setCruise(true);
  if (cruise.on) { cruise.course = v === "course"; if (paused) noteFlight(); }
  paintCruise(); ensureFrame();
}
function turnHeading(by) {
  if (!cruise.on) return;
  cruise.course = false; setItem("heading_bug", (nextStop(core.panel().heading_bug, RULE.step.heading, by) + 360) % 360);
  if (paused) noteFlight(); paintCruise(); ensureFrame();
}
function turnAltitude(by) { if (cruise.on) { cruise.altitude = Math.max(0, Math.min(RULE.ceiling, nextStop(cruise.altitude, RULE.step.altitude, by))); if (paused) noteFlight(); paintCruise(); ensureFrame(); } }
/** A knob on a sheet: a tap is one stop, held it goes on. */
const dial = (id, f) => { let again = 0; const stop = () => { clearInterval(again); again = 0; }; press(id, () => { f(); stop(); again = setInterval(() => (sheet === "systems" && cruise.on ? f() : stop()), 220); }, stop); addEventListener("blur", stop); };
dial("apHeadingDown", () => turnHeading(-1)); dial("apHeadingUp", () => turnHeading(1)); dial("apAltitudeDown", () => turnAltitude(-1)); dial("apAltitudeUp", () => turnAltitude(1));
/** Why time can't run faster now, or null. A hand on the stick, the yoke's keys or the trim is the pilot flying; the throttle is only set. */
function whySlowly() {
  const f = travelToHand(stick), k = heldValues(keys, runtime.vehicle);
  return slowly({ live: mode === "live" && !modelSeat, flown: autopilotFlies(), agl: core.get("agl"), contacts: core.get("contacts"), high, waiting: landWait || waiting,
    hands: (stick.id !== null && (f.pitch !== 0 || f.roll !== 0)) || !!(k.pitch || k.roll || k.rudder || k.trim || trimBtn), engine: sr71 || core.get("engine_running") > 0.5, near: going ? way(hereNow(), going).nm : null });
}
function askRate(n) {
  const why = n > 1 ? whySlowly() : null;
  if (why) say(why.toUpperCase().replace(/\.$/, ""), "info", "rate"); else rate = n;
  paintCruise(); ensureFrame();
}
/** At the start of every frame: back to the pilot's own pace the moment anything asks for them. */
function keepRate() {
  if (rate === 1) return;
  const why = whySlowly();
  if (why) { rate = 1; say(why.toUpperCase().replace(/\.$/, ""), "caution", "rate"); paintCruise(); }
}
for (const [id, f] of [["sSteer", steer], ["sRate", (v) => askRate(Number(v))]]) for (const b of $(id).querySelectorAll("button")) b.addEventListener("click", (e) => { e.preventDefault(); f(b.dataset.v); });
function paintCruise() {
  $("cruise").hidden = !hasCruise(); $("sysBtn").classList.toggle("on", cruise.on);
  if (!core || !hasCruise() || sheet !== "systems") return;
  const air = core.get("contacts") === 0, bug = core.panel().heading_bug, set = !cruise.on ? "off" : cruise.course ? "course" : "heading";
  $("systems").classList.toggle("flying", air);
  for (const b of $("sSteer").querySelectorAll("button")) b.classList.toggle("on", b.dataset.v === set);
  for (const b of $("sRate").querySelectorAll("button")) b.classList.toggle("on", Number(b.dataset.v) === rate);
  $("steerCourse").textContent = going ? "To " + icao(going.id) : "Course";
  $("apHeading").textContent = cruise.on ? String(bug || 360).padStart(3, "0") + "°" : "–"; $("apAltitude").textContent = cruise.on ? cruise.altitude.toLocaleString("en-US") + " ft" : "–";
  const theirs = !cruise.on && !!programs?.replaces(); $("steerRow").hidden = theirs;   // one switch by this name
  // What only an autopilot that flies can do is there while one does.
  for (const id of ["apHeadingRow", "apAltitudeRow"]) $(id).hidden = !cruise.on;
  $("rateRow").hidden = !autopilotFlies();
  $("apNote").textContent = theirs ? "Your own program has its place. The switch is in Programs." : cruise.on ? "The throttle and the mixture stay yours. The stick takes the airplane back." : air ? "Time can run faster while it flies." : "It engages once you are airborne. Time can run faster while it flies.";
}

// ---- The Programs sheet: what can fly or draw beside the pilot, each with one switch ---------------------------------
// The programs aboard are listed by programs/page.js. Under them, the page's own four training displays:
// a display's row is { id, name, does, on, set }.
function programRows() {
  const row = (id, name, does) => { const l = training.find((t) => t.id === id); return { id, name, does, on: l.on, set: (on) => { setFlightLayer(id, on); ensureFrame(); noteFlight(); } }; };
  return [
    row("approach", "Approach path", "Your angle to the runway, and how far off it you are"),
    row("pattern", "Circuit map", "Your track around the field, and each landing"),
    row("energy", "Energy", "Height and speed added up, against the runway"),
    ...(landing && APPROACHES.some((a) => a.runway === landing.name) ? [row("ils", "ILS monitor", "The needles for this runway, whatever the radio is on")] : []),
  ];
}
function paintPrograms() {
  $("programsBtn").classList.toggle("on", programs?.host.programs.some((p) => p.engaged && (p !== programs.own() || ap.on)) ?? false);
  if (sheet !== "programs") return;
  programs?.show(true, performance.now());   // a paused flight draws no frame that would
  $("programLines").replaceChildren(...programRows().map(({ id, name, does, on, set }) => {
    const line = document.createElement("div"), words = document.createElement("span"), more = document.createElement("small"), b = document.createElement("button");
    line.className = "line"; more.textContent = does; words.append(name, more);
    b.id = "program-" + id; b.className = on ? "value" : "value off"; b.textContent = on ? "On" : "Off"; b.setAttribute("role", "switch"); b.setAttribute("aria-checked", String(on)); b.setAttribute("aria-label", name);
    b.addEventListener("click", (e) => { e.preventDefault(); set(!on); paintPrograms(); });
    line.append(words, b); return line;
  }));
}
tap("returnLook", () => selectLook(null));
$("logclose").addEventListener("click", () => { $("logbox").style.display = "none"; });

// ---- The flap selector and the Systems sheet --------------------------------------------------------------------------
// The flap lever: four detents, the selected one in cyan (cab.flaps 0..3 for 0, 10, 20, 30 degrees).
for (const b of document.querySelectorAll("#flaps button")) b.addEventListener("pointerdown", (e) => { e.preventDefault(); cab.flaps = Number(b.dataset.flap); syncControls(true); });
// The Systems sheet: the Cessna's switches in plain words, and the engine's and electrical system's readings. It goes when the
// magnetos, the fuel selector and the starter can be worked on the panel itself.
const sysOn = () => sheet === "systems";
press("sysBtn", () => showSheet(sysOn() ? null : "systems"));
tap("sysClose", () => showSheet(null));
const segs = { sMix: (v) => { cab.mixture = Number(v); }, sHeat: (v) => { cab.heat = Number(v); }, sMags: (v) => { cab.mags = v; }, sFuel: (v) => { cab.fuel = v; } };
for (const [id, set] of Object.entries(segs)) for (const b of $(id).querySelectorAll("button")) b.addEventListener("click", (e) => { e.preventDefault(); set(b.dataset.v); syncControls(true); });
press("sStart", (b) => { cab.startUntil = Infinity; b.classList.add("on"); }, (b) => { if (cab.startUntil === Infinity) cab.startUntil = 0; b.classList.remove("on"); });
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
  // The key turns to START for an engine that stands. One that runs would hear nothing of it, so the row goes, but never from under a finger.
  if (sysOn() && core?.schema?.c172_systems) $("startRow").hidden = core.get("engine_running") > 0.5 && cab.startUntil !== Infinity;
  const now = performance.now(), brake = parking || !core || core.get("contacts") > 0 ? "" : "hidden";
  if ($("brake").style.visibility !== brake) $("brake").style.visibility = brake;       // a brake is for the ground
  if (sysOn() && core?.schema?.c172_systems && (force || now - syncedAt > 500)) {
    syncedAt = now; paintCruise();
    const y = readSystems(core.snapshot(), core.schema, touched), row = (k, v, warn) => `<span class="cap" style="align-self:center">${k}</span><span class="val"${warn ? ' style="color:var(--amber)"' : ""}>${v}</span>`;
    $("sysRead").innerHTML = [row("RPM", Math.round(y.rpm / 10) * 10), row("Manifold", y.manifold.toFixed(1) + " in"), row("Fuel flow", y.fuelFlowGph.toFixed(1) + " gph"),
      row("Fuel L / R", `${y.fuelGal[0].toFixed(1)} / ${y.fuelGal[1].toFixed(1)} gal`), row("EGT", Math.round(y.egtF) + " °F"), row("Oil", `${Math.round(y.oilF)} °F  ${Math.round(y.oilPsi)} psi`),
      row("Bus", y.volts.toFixed(1) + " V", y.lowVoltage), row("Ammeter", (y.amps >= 0 ? "+" : "") + y.amps.toFixed(1) + " A"), row("Engine", y.running ? "running" : "stopped", !y.running),
      row("Failed", y.failed.length ? y.failed.join(", ") : "none", y.failed.length > 0)].join("");
  }
}
// ---- The sheets: one at a time ------------------------------------------------------------------------------------------
const SHEETS = ["menu", "airports", "programs", "settings", "systems", "help"];
let sheet = null, bindTimer = 0, bindScreen = null;
const menuOpen = () => sheet === "menu", helpOpen = () => sheet === "help";
/** Open one, or none (`null`). While a flight waits for Fly, none is the Flight sheet: there is nothing else to go back to. */
function showSheet(name) {
  if (briefShown && !name && !briefOwn) name = "menu";
  if (name) releaseGrip(); else document.activeElement?.blur?.();
  if (name !== "menu") staged = {};
  sheet = name;
  for (const id of SHEETS) $(id).classList.toggle("open", id === name);
  for (const [button, id] of [["menuBtn", "menu"], ["programsBtn", "programs"]]) $(button).setAttribute("aria-expanded", String(id === name));
  if (name === "menu") paintFlight();
  if (name === "systems") { syncControls(true); paintCruise(); }
  if (name === "programs") paintPrograms();
  if (name === "settings") { paintFeel(); showView(); $("helpBtn").textContent = { touch: "Touch", gamepad: "Controller", mouse: "Mouse", keyboard: "Keys" }[deviceNow()]; }
  // The controllers' binding screen (gamepad.js) is on the Controls sheet and runs only while that is open.
  if (name === "help") {
    paintHelp();
    bindScreen ??= createBindingScreen($("padScreen"), { getPads, storage: store, onChange: (all) => { padBindings = { ...padBindings, ...all }; } });
    bindScreen.refresh(); if (!bindTimer) bindTimer = setInterval(() => bindScreen.tick(), 50);
  } else if (bindTimer) { clearInterval(bindTimer); bindTimer = 0; }
}
const openMenu = (open) => showSheet(open ? "menu" : null);
// Before the first tick the flight waits under a sheet: the Flight sheet, or a checkride's own (`briefOwn`).
let briefShown = false, briefOwn = false, briefHeld = false;
function openBrief(title, lines) {
  $("briefTitle").textContent = title;
  $("briefLines").replaceChildren(...lines.map((l) => { const line = document.createElement("span"); line.style.cssText = "display:block; margin-top:6px"; line.textContent = l; return line; }));
  $("brief").classList.toggle("open", true); briefShown = briefOwn = true; showSheet(null); before(true); holdForBrief();
}
/** `note`: what this start is for, when it is an exercise a link opened. */
function openFlight(note = "") {
  $("flightNote").textContent = note; $("flightNote").hidden = !note; offerKept();
  briefShown = true; briefOwn = false; before(true); showSheet("menu"); holdForBrief();
}
const before = (on) => document.body.classList.toggle("before", on);
// The usage-data notice stands on it until the first flight, and its switch in Settings for good (usage.js).
$("briefUsage").replaceChildren(noticeLine()); usageSwitch($("usageBtn"), $("usageNote"));
function closeBrief() {
  if (!briefShown) return;
  noticeSeen(); $("briefUsage").replaceChildren(); $("flightNote").hidden = true; $("brief").classList.toggle("open", false);
  briefShown = briefOwn = false; before(false); showSheet(null); hintStart();
  if (briefHeld) { briefHeld = false; setPaused(false); }
}
// The flight waits while the sheet is up: choosing does not cost the take-off roll or the approach. Not under automation
// (navigator.webdriver): the checks load the page and fly without dismissing anything.
function holdForBrief() { if (navigator.webdriver || paused || !core) return; briefHeld = true; setPaused(true, true); settleUntil = performance.now() + 60000; }   // the world streams in behind the sheet
tap("briefGo", () => { closeBrief(); setPaused(false); });
// How to fly, a line at a time as it is needed, on the first flight of a visit (fly.js hintsFor).
let hints = null;
function hintStart() {
  if (hints || modelSeat || checkride || stateNote || forked) return;
  const final = where === "final";
  hints = hintsFor({ device: deviceNow(), start: where, vehicle: runtime.vehicle, runway: startName, finalKt: APPROACH.kias, flapsDeg: final ? [0, 10, 20, 30][cab.flaps] : 0 });
}
function hintNow() {
  if (!hints?.length || paused || mode !== "live" || modelSeat) return;
  if (dueHint(hints[0], { kias: core.get("indicated_airspeed") / KT, agl: core.get("agl"), contacts: core.get("contacts") })) say(hints.shift().text, "info", "hint");
}
// The Controls sheet (the ? key, F1, or Settings): what flies this vehicle with the device in hand, the dozen that matter
// first, and every key folded under them, from the table the handler reads (keys.js). It does not pause the flight.
function paintHelp() {
  const cells = (rows) => rows.flatMap(([keys, does]) => { const k = document.createElement("span"), d = document.createElement("span"); k.className = "k"; k.textContent = keys; d.textContent = does; return [k, d]; });
  const groups = helpGroups(runtime.vehicle), touch = deviceNow() === "touch";
  $("helpMain").replaceChildren(...cells(touch ? TOUCH : groups.flatMap((g) => g.rows).filter((r) => r.main).map((r) => [r.keys, r.does])));
  $("helpBody").replaceChildren(...groups.flatMap((g) => { const h = document.createElement("h2"); h.textContent = g.group; return [h, ...cells(g.rows.map((r) => [r.keys, r.does]))]; }));
}

// No page zoom, scroll, selection or callouts while flying; the menu and the log may still scroll.
const scrollable = (t) => t instanceof Element && t.closest(".sheet, #logbox");
document.addEventListener("touchmove", (e) => { if (!scrollable(e.target)) e.preventDefault(); }, { passive: false });
for (const ev of ["gesturestart", "gesturechange", "dblclick", "contextmenu", "selectstart"]) document.addEventListener(ev, (e) => { if (!scrollable(e.target)) e.preventDefault(); });

// ---- Graphics: quality tier and the frame-time readout ------------------------------------------------
// Streaming (world/stream.js): tiles in flight, decoded and waiting, uploaded, the cache's fill and the worst upload.
function streamLine(r) {
  const c = r.counters(), cache = c.cache;
  return `stream ${c.inFlight ?? 0} in flight  ${c.decoded ?? 0} decoded  ${c.uploaded ?? 0} up  ` + (cache ? `cache t${cache.terrain} c${cache.color} n${cache.night}  ` : "") + `worst up ${(c.worstUploadMs ?? 0).toFixed(1)} ms`;
}
const params = new URLSearchParams(location.search);
let liveTrace = null, traceState = null, traceDrawMs = 0;
const frameClock = frameTimes(4), profile = frameProfile(4);
// The recorder (gfx/recorder.js): what every feature spends, every frame, and whether the picture was on time. Always
// on (?rec=0 turns it off), in memory only: nothing it holds is sent. The session's target is 60 pictures a second, or
// 120 with ?hz=120, whatever the pacer settles for. The live view (gfx/budget-view.js): ?budget=1.
const targetHz = params.get("hz") === "120" ? 120 : 60;
// `recording`: this frame is being recorded (flying, in view, the world loaded), from its start in frame() to endFrame().
let meter = null, budgetView = null, splitEvery = 0, timedFrames = 0, recording = false, wasRecording = false;
function startRecorder() {
  if (meter || params.get("rec") === "0") return;
  meter = createRecorder({ tier: renderer?.tier() ?? "high", hz: targetHz, vehicle: VISUAL,
    modules: () => renderer?.moduleNames?.() ?? [], memory: () => renderer?.ledger?.read() });
  watchLongTasks(meter);
}
async function setBudgetView(on) {
  if (!meter) return;   // ?rec=0
  if (on && !budgetView) { const { createBudgetView } = await import("./gfx/budget-view.js"); budgetView ??= createBudgetView(meter, { heap: pageMemory }); }
  budgetView?.show(on);
  // With the view open one timed frame in 30 is split, so that shared passes are measured by feature and not estimated.
  splitEvery = on || params.get("split") === "sample" ? 30 : 0;
}
// A planted overrun (gfx/plant.js), to check that the recorder names its feature.
let planted = null;
async function plant(text) {
  const P = await import("./gfx/plant.js"), p = P.parsePlant(text);
  if (!p) throw new Error("not a plant: " + text);
  planted = { feature: p.feature, cpu: p.side === "cpu" ? () => P.spin(p.ms) : null, named: (iv) => iv };
  if (p.side === "cpu") return;
  const g = P.createGpuPlant(renderer.gpu.device, p.ms), as = P.passFor(p.feature);
  renderer.onTail((enc, prof) => g.encode(enc, prof));
  planted.named = (iv) => g.named(iv, as);
}
/** JS heap (Chrome only) and the flight core's memory, bytes. */
const pageMemory = () => ({ heap: performance.memory?.usedJSHeapSize ?? null, limit: performance.memory?.jsHeapSizeLimit ?? null, wasm: core?.memoryBytes ?? null });
// The airframe drawn (camera.js visualAircraft): the Cessna, or the SR-71 (`?vehicle=sr71`; `?visual=sr71` is TEMPORARY
// scaffolding that draws it on the Cessna's physics). Its chase framing; stub state for the SR-71's effects until the
// physics has the fields (aircraft/sr71.js readSr71): `?ab=` afterburner 0..1, `?gear=0|1`, `?chute=1`.
let runtime;
const SCAFFOLD = scaffolded(params), scaffoldCam = newCamera();
let VISUAL;
const visualStub = {};
// Benchmark mode (bench.js): the page's own GPU accounting (bench.js installGlCounters) is installed before the renderer's context
// exists, also for ?count=1 (the gate's budget check); the page's own loop stands still while the benchmark runs.
let gpuCounts = null;
let benchActive = false;
for (const [k, name] of [["ab", "afterburner"], ["gear", "gear"], ["chute", "chute"]]) if (params.has(k)) visualStub[name] = Number(params.get(k));
// This frame's main-thread work by part (ms), for the readout's worst-frame line: physics, the autopilot's call, the
// scene, the instruments and the HUD.
const work = { step: 0, autopilot: 0, panel: 0, hud: 0 };
let countsBefore = { tiles: 0, cells: 0 };
let fpsOn = params.get("fps") === "1";
const setFps = (on) => { fpsOn = on; };
// The frame pacer (gfx/pacer.js) on every device: it draws on every nth refresh of the display, n held, so frames are
// evenly spaced, and on a desktop it moves the scene's resolution to keep a frame inside that interval. The picture is
// the pacer's to change unless a tier was asked for (?quality=, sim.tier) or ?governor=0: then the tier
// stays at full scale and only the rate is paced. On phones and tablets the picture is the frame-rate governor's
// (gfx/governor.js: it sheds work down its ladder when frames are sustainedly late), and the pacer lowers the rate
// only when that ladder is spent. Under automation (navigator.webdriver: the checks and captures draw every frame at
// scale 1, and headless timing means nothing) there is no pacer unless ?governor=1 (all of it) or ?pace=1 (the rate
// only); ?pace=0 turns it off for a pilot too. sim.renderScale(1) pins the scale by hand.
let governor = null, govStep = null, pacing = null, paceStep = null, gpuTimer = null;
/** The renderer's one GPU timer, for the pacer, the live trace and the recorder. */
function startGpuTimer() {
  if (pacing || liveTrace || meter) {
    gpuTimer = renderer.gpuTimer?.((ms, token, intervals) => {
      pacing?.gpu(ms);
      if (token?.trace) liveTrace.gpu(token.trace, ms, intervals);
      if (intervals && token && token.frame !== null) meter?.gpu(token.frame, planted ? planted.named(intervals) : intervals, token.split);
    }) ?? null;
    if (!gpuTimer && liveTrace) { const queue = liveTrace.queueTimer(renderer.gpu.device.queue); gpuTimer = { ...queue, begin(token) { queue.begin(token.trace); } }; }
  }
}
/** The pacer's step to the renderer: its tier if that changed, and its render scale (the seam: "The loop and the renderer"). */
function applyPace(step) {
  paceStep = step;
  if (step.tier !== renderer.tier()) setTier(step.tier, false); else renderer.setRenderScale?.(step.scale);
  meter?.changed();
}
// The display's refresh interval (gfx/pacer.js createRefresh), learned from the frames before the scene is up (nothing
// is drawn in them, so their spacing is the display's own) and kept up by the pacer afterwards.
const refresh = createRefresh();
if (typeof requestAnimationFrame === "function") {
  const probe = (t) => { if (renderer) return; refresh.sample(t, true); requestAnimationFrame(probe); };
  requestAnimationFrame(probe);
}
function setTier(name, byHand = true) {
  if (!renderer) return;
  if (byHand) { governor?.disable(); pacing?.fix(name); }
  renderer.setTier(name, byHand ? null : govStep); meter?.setTier(name);
  renderer.setRenderScale?.(byHand || !paceStep ? 1 : paceStep.scale);
}
// The device report (gfx/report.js): ?report=1. Facts refreshed twice a second.
let reportOn = params.get("report") === "1", reportFacts = null, reportAt = 0;
function setReport(on) { reportOn = on; hudClear = true; }
function drawDeviceReport(now) {
  if (!reportAt || now - reportAt > 500) {
    reportAt = now;
    const gov = governor ?? pacing, g = gov ? { ...gov.state, steps: gov.steps.length, label: gov.step().label ?? "" } : null;
    reportFacts = gatherFacts(renderer, sceneCanvas, { device: deviceKind, governor: g, frame: frameClock.stats(), counts: gpuCounts });
  }
  const lines = reportLines(reportFacts), x = (layout.status?.x ?? 8) - 4, w = Math.min(W - 2 * x, 300);
  const r = drawReportPanel(ctx, x, Math.max(insets().top, 4), w, lines);
  mark(r.x, r.y, r.w, r.h, 1);
}
let viewChosen = false;       // the pilot, or the link, picked a view: then links name it
function setView(mode) { if (focusName) selectLook(null); viewChosen = true; view.mode = mode; showView(); if (W) relayout(); noteFlight(); }
/** Settings has two views, the seat and outside; the tower and the bare eye, on the C key, are listed while they are up. */
const VIEW_WORDS = { cockpit: "Cockpit", chase: "Outside", tower: "Tower", eye: "No airplane" };
function showView() { fill($("view"), VIEWS.filter((m) => m === "cockpit" || m === "chase" || m === view.mode).map((m) => [m, VIEW_WORDS[m]]), view.mode); }
function cycleView() { setView(VIEWS[(VIEWS.indexOf(view.mode) + 1) % VIEWS.length]); }

// ---- Pause, instruments, altimeter ------------------------------------------------------------------
let paused = false;
// The picture is up and the rest of the world is still coming in behind it (renderer.js finish). The flight does not wait for it: the core
// flies on its own ground, weather and start (loadWorld), all in before the first picture, and nothing that comes in later is known to it,
// so the same hands fly the same flight whatever has been drawn by then (test/flight-page-arriving.test.mjs).
// Only a flight that begins low over the land waits at its first tick (`waiting`): from the runway the trees are a line on the horizon that
// fills in, but on an approach bare ground turned to forest all round the airplane (CHOSEN from the pictures, 24 December 2026).
let arriving = false, waiting = false, saidWaiting = false;
const LOW = 900;   // metres above the ground: under it single trees and houses are seen from the seat
// Dual controls are opt-in. The model gets a turn on the same virtual keyboard.
// The person at the controls can interrupt on any frame and must explicitly hand back.
let dual = false, modelSeat = false, turn = null, deckHud = null, deckPanel = null;
function deckRead() {
  // The map's polyline belongs to the canvas, not every observation.
  const training = trainingData && { ...trainingData };
  if (training?.pattern) {
    const { trail, ...pattern } = training.pattern;
    training.pattern = pattern;
  }
  return {
    controls: { pitch: input.pitch, roll: input.roll, trim: input.trim, throttle: input.throttle },
    pilot: modelSeat ? "model" : "human", paused, mode, view: view.mode, focus: focusName,
    vehicle: runtime.vehicle, installation: runtime.cockpit.id, station: runtime.cockpit.station,
    panel: deckPanel ? structuredClone(deckPanel) : null,
    ...(training ? { training: structuredClone(training) } : {}),
    hud: deckHud && !reportOn ? { ...deckHud } : null,
    stallHorn: pilot.horn, autoRudder: assistIsOn(), attitudeHold: !sr71 && keyHoldIsOn(), autopilot: ap.on || cruise.on,
    parkingBrake: parking, result: feel.card ? [feel.card.title, feel.card.big, ...feel.card.lines] : null,
  };
}
function seatLabel() {
  $("pilotSeat").textContent = modelSeat ? (turn ? "Model flying · Take over" : "Model waiting · Take over") : "Give controls to model";
}
function humanSeat(freeze = false) {
  if (!modelSeat) return;
  const pending = turn;
  modelSeat = false; turn = null;
  seatLabel();
  setPaused(freeze, true);
  pending?.resolve({ ...deckRead(), interrupted: true });
}
/** End the model's turn where it is, without taking its seat. */
function suspendTurn() {
  if (!turn) return;
  const pending = turn; turn = null;
  setPaused(true, true); seatLabel();
  pending.resolve({ ...deckRead(), interrupted: true });
}
function modelReady() {
  if (mode !== "live" || (sr71 && ap.on) || core.get("status") !== 0 || pressed.size || stick.id !== null || grasp || mouse.locked || (sheet && !briefShown)) return false;
  return true;
}
// Consecutive turns often arrive in the same microtask checkpoint.
// Preserve the display clock across them. Starting from performance.now()
// each time loses the cost of rendering the last frame of every command.
let betweenTurns = null;
function pilotStep(command) {
  if (!modelSeat) throw new Error("The pilot has the controls. Press “Give controls to model” on the page to hand them back");
  if (turn || !paused || !modelReady()) throw new Error("The model's last turn has not finished");
  const cmd = pilotCommand(command, core.schema.tick_hz, runtime);
  for (const { act, arg } of cmd.actions) KEY_ACTIONS[act](arg, false);
  for (const code of cmd.keys) for (const [name, dir] of holdPairs(code, runtime.vehicle)) if (name === "trim") nudgeTrim(trimTap(dir));
  const start = core.get("tick");
  return new Promise(resolve => {
    turn = { ...cmd, start, end: start + cmd.ticks, resolve };
    if (betweenTurns) {
      // A late display frame can extend past the end of a command.
      // Give its unused whole ticks to the next immediate command only.
      last -= betweenTurns.unusedMs;
      paused = false;
    } else {
      seatLabel();
      last = performance.now();
      setPaused(false, true);
    }
  });
}
function enableDeck() {
  dual = true;
  const button = $("pilotSeat");
  button.hidden = false;
  const offer = () => {
    if (!modelReady()) return say("Release controls and disengage AP first");
    if (briefShown) closeBrief();
    modelSeat = true; seatLabel(); setPaused(true, true);
  };
  tap("pilotSeat", () => modelSeat ? humanSeat() : offer());
  addEventListener("pointerdown", e => { if (e.target !== button && e.target !== $("returnLook")) humanSeat(e.target !== sceneCanvas); }, true);
  // Losing the window's focus takes nothing (until 31 December 2026 it took the seat, so a command typed into the browser's
  // console could never fly). A hidden page draws no frames: the turn ends there, said to be interrupted, and the seat stays.
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") suspendTurn(); });
  window.flightDeck = Object.freeze({ controls: () => structuredClone(runtime.bindings), read: deckRead, step: pilotStep, handoff: () => humanSeat() });
  seatLabel(); offer();
}

const PAUSE_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6v12M15 6v12"/></svg>', PLAY_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5l11 6.5-11 6.5z"/></svg>';
function setPaused(on, quiet = false) {
  if (on && !paused) liveTrace?.cut("paused");
  paused = on; $("pause").classList.toggle("on", on); $("pause").innerHTML = on ? PLAY_ICON : PAUSE_ICON; $("pause").setAttribute("aria-label", on ? "Resume the flight" : "Pause the flight");
  if (on) armPausePoll(); else if (pausePoll) { clearInterval(pausePoll); pausePoll = 0; }
  if (on && !quiet) noteFlight();
  if (on) { acc = 0; alpha = 1; rate = 1; }
  awake.want(!on && document.visibilityState !== "hidden");
  ensureFrame();
}
const awake = createAwake();      // the screen stays on while something flies
let instrumentsOn = true;
function setInstruments(on) { instrumentsOn = on; resize(); }
let panelCfg = panelConfig(null), panelNow = null, readings = null;
const radio = createRadio();
function setSetting(hundredths) {
  const parsed = parseSetting(hundredths / 100);
  if (!parsed.ok) return;
  panelCfg = { ...panelCfg, hundredths: parsed.hundredths };
}
const nudgeSetting = (d) => setSetting(panelCfg.hundredths + d);
/** The local setting: the one that makes the altimeter read the aircraft's height above sea level where it is now. */
const localSetting = () => { const s = core.snapshot(); return settingFor(s.static_pressure, s.altitude_msl); };
$("logcopy").addEventListener("click", async () => {
  try { await navigator.clipboard.writeText($("logtext").value); $("logcopy").textContent = "Copied"; }
  catch { $("logtext").focus(); $("logtext").select(); $("logcopy").textContent = "Select all, then copy"; }
});

/**
 * This frame's control positions from every device: the keyboard's virtual yoke (pilot.js stepYoke: a tap is a small
 * input, the throw falls with dynamic pressure, it centres when let go), a drag or the locked mouse, a controller's
 * axes, added and held to the stops; the pedals from A and D and a rudder axis, or the auto-rudder's (pilot.js
 * stepAssist) while the pilot is off them; the levers, the trim and the brakes. Everything ends as ordinary positions,
 * which `flown` quantises and the recorder notes: a replay runs none of this.
 */
function readInput(dt, onGround) {
  const vehicle = runtime.vehicle, held = heldValues(turn?.keys ?? keys, vehicle), pad = padNow ?? pollPads();
  const lim = (v) => Math.max(-1, Math.min(1, v)), flying = !paused && core.get("status") === 0;
  const q = core.get("impact_pressure"), qRef = qRefFor(vehicle);
  stepYoke(yoke, { pitch: held.pitch, roll: held.roll, rudder: lim(held.rudder + pad.rates.rudder) }, dt, q, qRef, YOKES[vehicle]);
  // The Cessna's arrow keys hold the attitude they set (pilot.js stepKeyHold) while the keys alone are flying: no
  // finger or mouse on the stick, no controller's stick, no program. Otherwise the sprung yoke above is the keys'.
  // Whose stick it is: the last of the arrow keys, a hand (finger, dragging or locked mouse) or a controller's stick
  // to have moved it. A controller lying idle, or a finger that once touched a button, does not take it from the keys.
  const axes = turn?.axes, analog = axes?.pitch != null || axes?.roll != null;
  const handOn = stick.id !== null || mouse.locked || handYoke.pitch !== 0 || handYoke.roll !== 0, padOn = pad.axes.pitch !== 0 || pad.axes.roll !== 0;
  if (handOn) stickHands = "hand"; else if (padOn || analog) stickHands = "pad"; else if (held.pitch || held.roll) stickHands = "keys";
  const holding = !sr71 && stickHands === "keys" && keyHoldIsOn() && !programs?.flies("pitch", "roll") && !cruise.on && !handOn && !padOn;
  if (holding && flying) {
    stepKeyHold(keyHold, held, { pitch: core.get("pitch"), roll: core.get("roll"), pitchRate: core.get("pitch_rate"), rollRate: core.get("roll_rate"), yawRate: core.get("yaw_rate"),
      onGround, stall: core.get("stall_warning") > 0.5, agl: core.get("agl"), throttle: input.throttle }, dt, q, qRef);
    yoke.pitch = keyHold.pitch; yoke.roll = keyHold.roll;
  } else if (!holding) { keyHold = createKeyHold(); keyHold.pitch = yoke.pitch; keyHold.roll = yoke.roll; }
  if (axes?.pitch != null) yoke.pitch = axes.pitch;
  if (axes?.roll != null) yoke.roll = axes.roll;
  pilot.hold = holding;
  Object.assign(pilot.yoke, { pitch: yoke.pitch, roll: yoke.roll, rudder: yoke.rudder });
  // A finger (or a dragging mouse) is the stick through the hand's law (pilot.js stepHand: the keys' authority with
  // airspeed, a short follow, the yoke's own centring when it lifts). The locked mouse is the yoke itself, as before.
  // Low, at idle and airborne, a pull let go is held (pilot.js handHolds): the Cessna's flare.
  stepHand(handYoke, stick.id !== null ? travelToHand(stick) : null, dt, q, qRef, YOKES[vehicle], { agl: sr71 ? Infinity : core.get("agl"), throttle: input.throttle, onGround });
  const hand = mouse.locked ? travelToYoke(mouse.pos) : handYoke;
  input.pitch = lim(pad.axes.pitch + hand.pitch + yoke.pitch);
  input.roll = lim(pad.axes.roll + hand.roll + yoke.roll);
  // The pedals. The auto-rudder holds the centreline on the ground and the ball in the air; the SR-71 has its own
  // yaw damper in the air (its SAS), so there it only holds the centreline. It learns nothing while the flight is
  // paused or a program has the pedals.
  const steering = onGround && hands === "touch" && stick.id !== null ? fingerSteer(travelToHand(stick).roll, core.get("ground_speed")) : 0;
  const feet = lim(pad.axes.rudder + yoke.rudder + steering), on = assistIsOn() && !programs?.flies("yaw");
  let rudder = feet, line = null;
  if (on && (onGround || !sr71)) {
    if (flying) {
      if (onGround) line = groundLine(localRunways(runways, core.get("lat"), core.get("lon")), [0, 0], core.get("heading"));
      rudder = stepAssist(assist, { onGround, heading: core.get("heading"), yawRate: core.get("yaw_rate"), groundSpeed: core.get("ground_speed"), ball: ballOf(core.get("specific_force_y")) }, line, feet, dt);
    } else rudder = Math.abs(feet) > ASSIST.takeover ? feet : assist.rudder;
  } else { assist.wasGround = onGround; assist.hold = null; assist.rudder = 0; }
  input.rudder = rudder;
  Object.assign(pilot, { assistOn: assistIsOn(), assistFlying: on && (onGround || !sr71) && Math.abs(feet) <= ASSIST.takeover, assistRudder: assist.rudder, line: line !== null });
  // The throttle: W and S or a controller's triggers at 0.6 of the travel per second (CHOSEN: idle to full in under two
  // seconds, slow enough to set a power), or a lever when it has moved (a parked lever does not fight the keys).
  const power = lim(held.throttle + pad.rates.throttle);
  if (power) input.throttle = Math.min(1, Math.max(0, input.throttle + dt * 0.6 * power));
  if (axes?.throttle != null) input.throttle = axes.throttle;
  if (pad.moved.throttle && pad.axes.throttle !== null) input.throttle = pad.axes.throttle;
  // The trim: a held key or rocker runs the wheel after its tap (fly.js TRIM); a controller's trim is a held rate.
  const wheel = stepTrimKey(trimKey, lim(held.trim + trimBtn), dt) + lim(pad.rates.trim + (axes?.trim ?? 0)) * TRIM.rate * dt;
  if (wheel) nudgeTrim(wheel);
  // The brakes: B, the brake button or a controller's button for both; comma and full stop or toe-brake axes for one
  // side; the parking brake holds both until it is let off.
  if (flying) parkByHand(core.get("tick"));
  const both = brakeHeld || brakeTap || pad.held.brakes || parking ? 1 : 0;
  brakeTap = false;
  input.brakeLeft = Math.max(both, held.brakeLeft, pad.axes.brakeLeft);
  input.brakeRight = Math.max(both, held.brakeRight, pad.axes.brakeRight);
  input.brake = Math.max(input.brakeLeft, input.brakeRight);
  return runtime.analog({ input, rudder, cab, held, dt, schema: core.schema, setting: panelCfg.hundredths });
}
/** The controls as last flown (the wire's, so the autopilot's and a replay's too), or as held before the first step. */
function flownNow() {
  const w = flownControls, scale = core.schema.control_scale, at = (i) => w[i] / scale;
  if (!w) return { pitch: input.pitch, roll: input.roll, rudder: input.rudder, trim: input.trim, throttle: input.throttle, brakeLeft: input.brakeLeft, brakeRight: input.brakeRight, flaps: sr71 ? 0 : [0, 10, 20, 30][cab.flaps] };
  return sr71 ? { pitch: at(0), roll: at(1), rudder: at(2), trim: at(3), throttle: Math.max(at(4), at(5)), brakeLeft: at(6), brakeRight: at(6), flaps: 0 }
    : { pitch: at(0), roll: at(1), rudder: at(2), trim: at(3), throttle: at(4), brakeLeft: at(5), brakeRight: at(6), flaps: [0, 10, 20, 30][w[7]] ?? 0 };
}

// ---- Flight: live, replaying, or stopped -----------------------------------
let core = null, renderer = null, recorder = null, replay = null, world = null, deviceKind = "?";
/** The checkride (checkride/page.js), when the link names a mission (`?mission=`) or carries a flight to verify (`#c=`). */
let checkride = null;
// What flies, draws and talks from outside the page: the SR-71's autopilot and whatever the visitor has loaded
// (programs/page.js; docs/programs.md). `ap` is what the autopilot among them is doing now, for the readout and the heading bug.
let programs = null;
let sr71 = null;             // ?vehicle=sr71: the SR-71A's hooks (sr71-page.js), or null for the C172
const ap = { on: false, heading: 0, pitch: 0, mach: NaN };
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
// The picture at the frame's own time. The flight advances in ticks of 1/120 s and a frame is shown at a time of its
// own: when the two do not divide (a 144 Hz display, a 90 Hz one, a frame that came late) the newest tick is up to a
// tick ahead of the frame, by a different amount every frame, and a picture drawn from it moves unevenly however even
// the frames are (measured before this: displacement per frame anywhere from 0 to 7 times its neighbours'). So the
// flight is stepped until it has reached the frame's time, and the eye is drawn between the last two ticks at exactly
// that time (`alpha`: 1 at the newest tick, towards 0 at the one before). Interpolated, not extrapolated: it shows
// only states the flight was in (no overshoot at a touchdown or a bounce), and costs under one tick of age, none at
// all when the frame falls on a tick (every frame, at 120, 60, 40 and 30 Hz). Only the drawing reads these; the
// flight, its log and its fingerprint are the ticks alone.
let alpha = 1;
const posePrev = new Float64Array(8), poseNow = new Float64Array(8);
const poseDrawn = { eye_north: 0, eye_east: 0, eye_down: 0, view_w: 1, view_x: 0, view_y: 0, view_z: 0 };
/** The eye's pose `a` of the way from the tick before to the newest one, or null when the newest is to be drawn as it is. */
function poseAt(a) {
  core.pose(poseNow);
  const p = posePrev, n = poseNow;
  // Only between two successive ticks of one flight: not across a reset, a restored state or a replay's start.
  if (!(a < 1) || p[7] !== n[7] - 1 || Math.abs(n[0] - p[0]) + Math.abs(n[1] - p[1]) + Math.abs(n[2] - p[2]) > 60) return null;
  const o = poseDrawn;
  o.eye_north = p[0] + (n[0] - p[0]) * a; o.eye_east = p[1] + (n[1] - p[1]) * a; o.eye_down = p[2] + (n[2] - p[2]) * a;
  // The attitude along the shorter arc; a tick turns it by well under a degree, so the chord, made a unit again, is the arc.
  const sign = p[3] * n[3] + p[4] * n[4] + p[5] * n[5] + p[6] * n[6] < 0 ? -1 : 1;
  const w = p[3] + (sign * n[3] - p[3]) * a, x = p[4] + (sign * n[4] - p[4]) * a, y = p[5] + (sign * n[5] - p[5]) * a, z = p[6] + (sign * n[6] - p[6]) * a;
  const k = 1 / Math.hypot(w, x, y, z);
  o.view_w = w * k; o.view_x = x * k; o.view_y = y * k; o.view_z = z * k;
  return o;
}
// What each presented frame was, for measuring the loop (sim.frameLog): its time, the ticks it flew, where between
// ticks it was drawn, the view's eye and axis, the stick as flown and the frame's main-thread time. A ring, no garbage.
const FLOG = 1 << 15, FLOG_FIELDS = ["t", "ticks", "alpha", "ex", "ey", "ez", "fx", "fy", "fz", "pitch", "roll", "cpu"];
const flog = Object.fromEntries(FLOG_FIELDS.map((k) => [k, new Float64Array(FLOG)]));
let frameCount = 0, flogFrom = 0;
function logFrame(now, ticks, cpu) {
  const i = frameCount++ & (FLOG - 1), scale = core.schema.control_scale;
  flog.t[i] = now; flog.ticks[i] = ticks; flog.alpha[i] = alpha; flog.cpu[i] = cpu;
  flog.ex[i] = viewCam.eye[0]; flog.ey[i] = viewCam.eye[1]; flog.ez[i] = viewCam.eye[2];
  flog.fx[i] = viewCam.fwd[0]; flog.fy[i] = viewCam.fwd[1]; flog.fz[i] = viewCam.fwd[2];
  flog.pitch[i] = flownControls ? flownControls[0] / scale : 0; flog.roll[i] = flownControls ? flownControls[1] / scale : 0;
}
// Telemetry marks (web/telemetry.js reads them): the first frame drawn, and the world settled (checked every 32nd frame). sim:fly, the
// first tick flown, is for the load budget and tools/flight_startup.py: it waits for the visitor's Fly, so it is not sent.
let markedFrame = false, markedWorld = false, markedFlown = false, telFrames = 0;

/** The ground at a place as the core has it, { height, geoid }: the country's where this flight is over it, else the region's tile. */
const groundAt = (lat, lon) => land?.ground(lat, lon) ?? world.tile.ground(lat, lon);
/** The core reports positions relative to the ground below its spawn point; the scene has its own anchor. */
function useCoreAnchor(place) {
  const g = groundAt(place.lat, place.lon).height;
  toScene = relate(localFrame(place.lat, place.lon, g), renderer.frame);
  feel.wasGround = null; feel.touchdowns = 0;
  if (landing) {
    readEnergy = energyMeter(core.schema.tick_hz, landing.targetElevation);
    readPattern = patternLog(landing, core.schema.tick_hz);
  }
  landedOn = null; toRunway = landing ? runwayTerms(place, landing.threshold, landing.bearing) : null; touched.driftSign = toRunway?.driftSign;
}
/**
 * Start the flight again from PLACES[where]. `old` is for links to flights that began on final before: "level", as it
 * was before the start was established, or "dec-9" and "dec-24", established by that day's rule (spawn-trim.js
 * APPROACH_DEC_9 and APPROACH_DEC_24; the downwind entry has only the second). `waiting`: under the Flight sheet still.
 */
function reset(old = null, waiting = false) {
  liveTrace?.cut("reset"); meter?.cut();
  if (focusName) selectLook(null);
  humanSeat(true);
  if (briefShown && core && !waiting) closeBrief();
  renderer?.jumped?.();
  if (!core) return;
  land?.home(); landWait = false; rate = 1; cruise = createCruise(); stoodAt = null; keptAt = 0; keptOver = false;
  PLACE = PLACES[where];
  const mission = sr71 ? null : checkride?.start() ?? null;
  if (mission) PLACE = mission.place;
  sr71?.start(where);
  // "On final" in the Cessna starts established (spawn-trim.js establishFinal): trimmed on the glide path at the approach
  // speed with approach flaps. Solved once per place, in the air the flight will have (the scenario's), with the core
  // itself; the flight then starts further out and flies its first seconds, recorded like any others, before a frame.
  // The solve depends on nothing but the place and the scenario, so a link to such a flight finds the same start.
  let approach = null;
  const downwind = !!PLACE?.downwind;   // asked now: the solved place below no longer says it
  const entry = downwind ? (old === "dec-24" ? DOWNWIND_DEC_24 : DOWNWIND) : old === "dec-9" ? APPROACH_DEC_9 : old === "dec-24" ? APPROACH_DEC_24 : APPROACH;
  if (!mission && PLACE.downwind) {
    core.setScenario(trimAir(scenarioText(scenarioId)));
    const solve = () => ({ ...establishDownwind(core, landing, (lat, lon) => groundAt(lat, lon).height, entry), scenario: scenarioId });
    if (!old && PLACE.established?.scenario !== scenarioId) PLACE.established = solve();
    approach = old ? solve() : PLACE.established;
    PLACE = approach.place;
  }
  if (downwind) {
    view.pinned = false;
    if (view.mode === "cockpit") Object.assign(view, FRAMING[VISUAL].rest);
  }
  if (!mission && where === "ils") {
    const index = APPROACHES.findIndex(a => a.runway === landing.name);
    Object.assign(radio.state, { mode: 1, approach: index, obs: Math.round((landing.bearing - (panelCfg.variationEast ?? 0) + 360) % 360) });
  }
  if (!sr71 && PLACE.approach && old === "dec-9" && !mission) {
    core.setScenario?.(scenarioText(scenarioId));
    approach = establishFinal(core, PLACE.approach.placeAt, PLACE.approach.angle, entry);
    PLACE = approach.place;
  } else if (!sr71 && PLACE.approach && old !== "level" && !mission) {
    if (core.setScenario) core.setScenario(trimAir(scenarioText(scenarioId)));
    const solve = () => ({ ...establishFinal(core, PLACE.approach.placeAt, PLACE.approach.angle, entry), scenario: scenarioId });
    if (!old && PLACE.established?.scenario !== scenarioId) PLACE.established = solve();
    approach = old ? solve() : PLACE.established;
    PLACE = approach.place;
  }
  // A cruise spawn starts in trim (spawn-trim.js): solved once per place, in calm air, with the core itself.
  if (PLACE.cruise && !PLACE.trimmed) {
    core.setScenario?.("");
    PLACE.trimmed = trimCruise(core, PLACE);
    PLACE.spawn = { ...PLACE.spawn, speed: PLACE.trimmed.speed };
  }
  const scenario = sr71 ? "" : mission ? mission.scenario : scenarioText(scenarioId);
  if (!sr71 && core.setScenario) core.setScenario(scenario);
  flightWind = sceneryWind(scenario);
  try { core.init(PLACE); } catch (err) {
    // Asked for in the air somewhere (a link, a check) whose ground is not here: it starts when it is.
    if (!(err instanceof GroundWanted) || !land) throw err;
    const of = land; landWait = true;
    of.wanted().then(() => { if (land === of) { reset(old); ensureFrame(); } }, () => showMsg("The ground there did not load.\nTap Reset to try again."));
    return;
  }
  if (!sr71) wxFlight?.started(core);
  useCoreAnchor(PLACE);
  epoch = sky.within(new Date());
  recorder = new Recorder(core, PLACE, epoch); replay = null; mode = "live"; acc = 0; forked = false; history_.begin();
  // The pilot inherits a flying panel. Feed the actual lead-in through the
  // same pressure lag and gyro models so the VSI already shows the descent.
  panelNow = null;
  if (approach) flySettle(core, PLACE, approach.hold, entry, (tick, wire, sample) => {
    recorder.note(tick, wire);
    panelNow = readPanel(sample, panelNow, panelCfg, core.schema.tick_hz).state;
  });
  flownFrom = approach ? core.get("tick") : 0;
  view.towerEye = null;       // the tower is placed again, beside wherever this flight starts
  const airborne = PLACE.spawn?.kind === "airborne";
  // Cruise links hold the trim and throttle the spawn was solved with, instead of the final's nose-up trim and 25 percent.
  const steady = PLACE.trimmed ?? null;
  // A mission's start holds what its scenario trimmed the core to.
  const set = mission ? { trim: core.get("trim"), throttle: core.get("throttle") } : approach ?? steady ?? (airborne ? FINAL : { trim: 0, throttle: 0 });
  Object.assign(input, { pitch: 0, roll: 0, rudder: 0, trim: set.trim, throttle: !mission && where === "power180" ? 0 : set.throttle, brake: 0, brakeLeft: 0, brakeRight: 0 });
  // Hands and feet at rest, the parking brake off, nothing flown yet; the auto-rudder says so when it is on.
  yoke = createYoke(); handYoke = createHand(); assist = createAssist(); trimKey = createTrimKey(); mouse.pos = { x: 0, y: 0 }; parking = false; flownControls = null;
  keyHold = createKeyHold();
  assistSay = assistIsOn() ? ++assistSeq : 0;
  paintBrake();
  sr71?.reset(input, airborne);
  // A new flight: flaps up, full rich, heat off, both magnetos, both tanks.
  Object.assign(cab, { flaps: approach ? approach.flaps : 0, mixture: 1, heat: 0, mags: "both", fuel: "both", startUntil: 0 });
  if (!sr71) syncControls(true);
  if (!sr71 && scenarioId === "hot") showMsg(`Density altitude ${Math.round(core.get("density_altitude") / FT / 100) * 100} ft`);
  checkride?.started();
  programs?.restart(core.get("tick")); notePrograms();
  showMsg("");
}
/** Start again on the runway or on final ("put me on final"), with a line that says what to do there. */
function startAt(kind) {
  if (!core || !PLACES?.[kind]) return;
  where = kind; reset(); noteFlight();
  if (PLACES[kind].downwind || kind === "ils") return say(practiceHint(kind));
  if (!sr71) say(startHint({ start: kind, device: deviceNow(), runway: startName, finalKt: APPROACH.kias, flapsDeg: [0, 10, 20, 30][cab.flaps], vehicle: "c172" }));
}
function practiceHint(kind) {
  if (kind === "ils") return "ILS " + landing.name + " · " + APPROACHES[radio.state.approach].freq.toFixed(2) + " MHz · 5.5 NM";
  return "LEFT DOWNWIND · " + landing.name + " · " + (kind === "power180" ? "IDLE" : "LEVEL") + " · TARGET +1,000 FT";
}
function switchStart() { startAt(where === "runway" ? "final" : "runway"); }
/** This flight as a scene (scene.js buildUrl), but for its light and its state. */
function sceneNow() {
  const placed = where === "view" && flightScene.lat != null;
  return {
    kind: "flight", vehicle: flightScene.vehicle, installation: flightScene.installation, place: flightScene.place, airport: flightScene.airport, wx: flightScene.wx, wxs: flightScene.wxs,
    start: where === "view" ? "runway" : where, scenario: sr71 ? "calm" : scenarioId, wet: flightScene.wet, view: viewChosen ? view.mode : null,
    hide: flightLayers().filter((l) => !l.on && layerDefault[l.id]).map((l) => l.id),
    show: flightLayers().filter((l) => l.on && layerDefault[l.id] === false).map((l) => l.id),
    lat: placed ? flightScene.lat : null, lon: placed ? flightScene.lon : null, h: placed ? flightScene.h : null,
    ref: placed ? flightScene.ref : "ellipsoid", tools: flightScene.tools,
  };
}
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
  let state = null;
  if (withState && core) {
    // A link to an instant pins the light too: `t` is the light at tick zero, and the fragment has it to the millisecond.
    try { state = { ok: true, text: encodeState(core.saveState(), pageState(ms)) }; timeTouched = true; if (mode === "live") programs?.keep(core.fingerprint(), { assist }); }
    catch (err) { console.warn("no flight state for the link: " + err); }
    // How the flight got here, when the whole link still fits: a reader can then replay it from the spawn.
    // (A link's log has the controls alone: a flight with a tank filled, or whose programs set panel items, is kept on the device.)
    if (state && !forked && mode === "live" && recorder.rows.length && !recorder.parts.length && !recorder.sets.length) { try { state.log = encodeLog(recorder.rows); } catch { /* the link goes without */ } }
  }
  const url = (st) => buildUrl({ ...sceneNow(), time: new Date(sec).toISOString().replace(".000Z", "Z"), state: st }, flightCatalog);
  // Always the light at tick zero: a link without it would show its reader their own wall clock.
  let next = url(state);
  linkLog = !!state?.log;
  if (state?.log && (location.origin + location.pathname + next).length >= URL_LIMIT) { next = url({ ...state, log: null }); linkLog = false; }
  if (state && mode === "live") keepFlight(true, next);
  if (location.search + location.hash !== next) history.replaceState(null, "", next);
}
const KEEP_EVERY = 3000, NO_ROOM = 60000;   // ms of the pilot's own time between two saves in flight, and after one that found no room
let keptAt = 0, keptOver = false, toldRoom = false, opened = false;      // `opened`: what a link carries is all in, and there is a flight to keep
/**
 * Keep the flight as it is now on this device, whole: its log (flight-history.js), and `last`, what it takes to go on with it from its plain
 * address: the state's own link, the hands and levers, what each program remembers, where it was going. `leaving`: `link` is in the address.
 */
function keepFlight(leaving, link = null) {
  const tick = core.get("tick"), now = performance.now(), over = core.get("status") !== 0;
  if (!opened || checkride || tick <= flownFrom) return;
  let last = null;
  try {
    link ??= addressNow();
    const here = hereNow(), at = (fields && whereabouts(fields, here)) || null, high = core.get("contacts") > 0 ? "" : `, ${(Math.round(core.get("altitude_msl") / FT / 100) * 100).toLocaleString("en-US")} ft`;
    last = { link, spot: { lat: core.get("lat") / DEG, lon: core.get("lon") / DEG }, at: Date.now(), where: at && at + high, over, hands: { input, yoke, handYoke, assist, keyHold, trimKey, cab: { ...cab, startUntil: 0 }, stickHands }, cruise, going,
      programs: programs?.host.programs.map((p) => [p.name, programs.host.save(p)]) ?? [] };
    // (A program may remember 16 MB. One that does goes on afresh after an end without a word; a pause keeps it, where there is room.)
    if (!leaving) last.programs = last.programs.filter(([, s]) => !((s?.memory?.bytes.length ?? 0) > 60000));
  } catch (err) { console.warn("this instant is not kept: " + err); }
  const ok = history_.save(forked ? null : recorder, tick, core.fingerprint(), leaving, last);
  keptAt = ok ? now : now + NO_ROOM; keptOver = over;
  if (ok) history_.pack().catch(() => {});
  else if (store && last && !toldRoom) { toldRoom = true; say("NO ROOM ON THIS DEVICE TO KEEP THE FLIGHT", "caution", "room"); }
  // Kept without the address: one that names an earlier instant of this flight would open that. Its start and the button there open this.
  if (ok && last && !leaving && /[#&]s=/.test(location.hash)) noteFlight(false);
}
/** The address of this instant, without its log. */
function addressNow() {
  const ms = epoch.getTime() + skyShift * 3600000, sec = Math.min(sky.to.getTime(), Math.max(sky.from.getTime(), Math.round(ms / 1000) * 1000));
  return buildUrl({ ...sceneNow(), time: new Date(sec).toISOString().replace(".000Z", "Z"), state: { ok: true, text: encodeState(core.saveState(), pageState(ms)) } }, flightCatalog);
}
/** What this device kept at exactly the instant that was just opened: the hands, the programs and the way go on as they were. */
function resumeKept(last) {
  if (last?.hands) {
    const { cab: c, stickHands: whose, ...h } = last.hands;
    Object.assign(input, h.input); yoke = h.yoke; handYoke = h.handYoke; assist = h.assist; keyHold = h.keyHold; trimKey = h.trimKey; stickHands = whose; if (!sr71) Object.assign(cab, c);
    for (const [name, was] of last.programs ?? []) { const p = programs?.keptAs(name); if (p && was) programs.host.resume(p, was); }
    notePrograms(); going = last.going ?? null; Object.assign(cruise, last.cruise);
  }
  // From a link alone: what its panel says the autopilot is doing, at the height it is at.
  if (hasCruise() && !cruise.on && core.panel().autopilot === 1) Object.assign(cruise, { on: true, altitude: Math.round(core.get("altimeter_altitude") / FT / 100) * 100 });
  engagedAt = core.get("tick"); syncControls(true); relayout(); paintGoing();
}
/** What the page keeps outside the core, for a state link: the light, the look, the panel's gyros, the autopilot. */
function pageState(lightMs) {
  return {
    // The SR-71 had six numbers of its SAS here, which now starts afresh; then the autopilot: engaged, and its targets.
    paused, parkingBrake: parking, lightMs, instruments: sr71 ? [] : packPanel(panelNow), vehicle: [...(sr71 ? [0, 0, 0, 0, 0, 0] : []), ap.on ? 1 : 0, ap.heading, ap.pitch],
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
  const st = decoded.state;
  let here = readHeader(core.saveState()), what = headerMismatch(st.words, here.words);
  // A link to a flight that began on final or downwind by an earlier rule: start as it did, and its state and its log are that
  // flight's exactly. (None of them fits: the start as it is now, again.)
  const rules = sr71 ? null : PLACES[where]?.approach ? ["dec-24", "dec-9", "level", null] : PLACES[where]?.downwind ? ["dec-24", null] : null;
  if (what === "anchor" && rules) {
    for (const old of rules) {
      reset(old);
      here = readHeader(core.saveState()); what = headerMismatch(st.words, here.words);
      if (!what) break;
    }
  }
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
  // A link made on the exact handoff tick still holds the powered trim
  // lead-in's wire. The exercise's first pilot command is idle.
  if (!approximate && where === "power180" && st.header.tick === flownFrom) w[4] = 0;
  flownControls = w;
  // The levers and switches where the held controls had them, so the first step after the pause flies the same inputs.
  Object.assign(input, { pitch: w[0] / scale, roll: w[1] / scale, rudder: 0, trim: w[3] / scale, throttle: w[4] / scale });
  // The keyboard's yoke starts where the stick was held and centres from there, as a hand letting go would.
  yoke = createYoke(); yoke.pitch = w[0] / scale; yoke.roll = w[1] / scale; handYoke = createHand();
  keyHold = createKeyHold(); keyHold.pitch = yoke.pitch; keyHold.roll = yoke.roll;
  // The last three of the vehicle's numbers are the autopilot (links before that have none: it stays off).
  const auto = page.vehicle.length % 6 === 3 ? page.vehicle.slice(-3) : null;
  if (sr71) sr71.restore({ gear: w[7], chute: w[8], restart: w[10], sas: w[11] });
  else {
    const name = (list, i, start) => { const n = (core.schema[list] ?? [])[i]; return !n || n === "start" ? start : n; };
    Object.assign(cab, { flaps: w[7], mixture: w[8] / scale, heat: w[9] / scale, mags: name("magneto_positions", w[10], "both"), fuel: name("fuel_positions", w[11], "both"), startUntil: 0 });
    setSetting(w[12]); syncControls(true);
  }
  programs?.restart(core.get("tick"));
  // Put away on this device, every program goes on where it was, and the page's own feet on the pedals.
  const kept = approximate ? null : programs?.resume(core.fingerprint());
  if (kept) { if (kept.assist) Object.assign(assist, kept.assist); notePrograms(); }
  else if (auto && auto[0] === 1 && !approximate) { programs?.restore({ on: true, heading: auto[1], pitch: auto[2] }); Object.assign(ap, { on: programs?.aboard() ?? false, heading: auto[1], pitch: auto[2] }); paintPrograms(); } else notePrograms();
  Object.assign(view, { yaw: page.view.yaw, pitch: page.view.pitch, distance: page.view.distance, height: page.view.height, pinned: page.view.pinned, towerEye: page.view.towerEye });
  setView(page.view.mode);
  // The parking brake as the link has it (a link from before 7 December 2026 has none: off, as the page starts).
  parking = page.parkingBrake === true; paintBrake();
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
const training = trainingLayers.map(l => ({ ...l, on: false }));
let trainingData = null;
function flightLayers() {
  return [...renderer.layers(), ...training.map(l => ({ ...l }))];
}
function setFlightLayer(id, on) {
  const layer = training.find(l => l.id === id);
  if (!layer) return renderer.setLayer(id, on);
  layer.on = Boolean(on);
  // Clear immediately, including between paused frames.
  if (!on && trainingData) {
    delete trainingData[id];
    if (!Object.keys(trainingData).length) trainingData = null;
    displayTraining(trainingData);
  }
}
const NO_LOG = "This flight was opened from a link to an instant, so its log does not start at take-off.\nReplay and Log come back after Reset.";
function sealed() {
  if (forked) return null;
  if (mode === "live") recorder.seal(core.get("tick"), core.fingerprint());
  return recorder.end ? recorder.text() : null;
}
function startReplay() {
  if (forked) return showMsg(NO_LOG);
  if (!core || mode === "replay" || recorder.count === 0) return;
  if (mode === "live") recorder.seal(core.get("tick"), core.fingerprint());
  const log = recorder.flight();
  land?.home(); landWait = false;
  replay = new Replay(core, log); mode = "replay"; acc = 0; showMsg("");
  // An established start's settle is flown again at once, as it was the first time: the replay shows the pilot's flight.
  if (flownFrom && !forked) replay.advance(flownFrom);
  programs?.restart(core.get("tick"));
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
/** Something the pilot should read now: a program's word, or why one stopped. It goes by itself. */
function tellPilot(text) { showMsg(text); setTimeout(() => { if ($("msg").textContent === text) showMsg(""); }, 1500 + 60 * text.length); }
/** What the autopilot among the programs is doing now. */
function notePrograms() {
  const was = ap.on, now = programs?.autopilot();
  ap.on = now?.on ?? false;
  if (Number.isFinite(now?.heading)) { ap.heading = now.heading; ap.pitch = now.pitch; ap.mach = now.mach; }
  if (was !== ap.on) paintPrograms();
}
/** The Q key, and a controller's button: the airplane's own, or the visitor's program in its place. */
function toggleAutopilot() {
  if (mode !== "live") return;
  if (hasCruise() && (cruise.on || !programs?.replaces())) setCruise(!cruise.on);
  else if (programs) { programs.toggle(); notePrograms(); }
}
/** A program has moved a lever or a switch: the pilot's own is there now. */
function moveLever(name, wire) {
  if (sr71) return sr71.lever(name, wire, input);
  const scale = core.schema.control_scale, at = (list) => (core.schema[list] ?? [])[wire];
  if (name === "throttle") input.throttle = wire / scale;
  else if (name === "flaps") cab.flaps = wire;
  else if (name === "mixture") cab.mixture = wire / scale;
  else if (name === "carb_heat") cab.heat = wire / scale;
  else if (name === "magnetos") { cab.mags = at("magneto_positions"); cab.startUntil = 0; }
  else if (name === "fuel_selector") cab.fuel = at("fuel_positions");
  else if (name === "altimeter") setSetting(wire);
  syncControls();
}
/** The controls to fly this tick: the pilot's, with what the engaged programs hold in place of theirs. */
function flown(analog) {
  const pilots = sr71 ? sr71.wire(analog) : quantise(core, analog);
  if (!programs) return pilots;
  const out = programs.fly(core.get("tick"), pilots);
  notePrograms();
  return out;
}
/**
 * The core refused a step because the ground there has not come (GroundWanted): nothing was flown. The flight stands
 * still, as in a pause, until it has, and goes on from the same tick; what was flown is the same flight either way. False: another error.
 */
function waitForGround(err) {
  if (!(err instanceof GroundWanted) || !land) return false;
  if (landWait) return true;
  landWait = true;
  const of = land, told = setTimeout(() => say("Waiting for the ground ahead", "info", "ground"), 400);
  of.wanted().then(() => { clearTimeout(told); if (land === of) landWait = false; }, () => { clearTimeout(told); say("The ground ahead did not load. Trying again.", "info", "ground"); setTimeout(() => { landWait = false; ensureFrame(); }, 3000); });
  return true;
}
/**
 * The tick that was refused, with the controls it was to be flown with: { tick, controls, recorder }. When its ground has come it is
 * flown with those, so that no program is called twice for one tick.
 */
let held = null;
/**
 * A live frame of `ticks` ticks. The pilot's part runs once per tick, not once per frame: the keys as they stood at
 * that tick (keytime.js; the frame's ticks stand for the page's clock from `from` to `to`), the yoke, the auto-rudder,
 * the levers and the control law each stepped by one tick, and that tick flown and noted. So what a held key, a tap
 * or the auto-rudder does is the same at 15 frames per second as at 120, and the log is what was flown, tick by tick.
 * (Positions that are sampled, a controller's axes, a finger, the mouse, are the frame's for all of its ticks.) The
 * programs aboard are called between those ticks (programs/host.js), at the ticks they asked for whatever the frame rate.
 */
function flyLive(ticks, dt, from, to) {
  if (modelSeat && !turn) return;
  if (paused || waiting || landWait || core.get("status") !== 0) {
    // Nothing is flown. The controls still follow the hands (the levers can be set under a pause), a frame at a time.
    settleKeys(keyline);
    readInput(dt, core.get("contacts") > 0);
    return;
  }
  if (!markedFlown && ticks > 0) { markedFlown = true; performance.mark("sim:fly"); }
  const step = 1 / core.schema.tick_hz;
  for (let k = 0; k < ticks && mode === "live"; k++) {
    advanceKeys(keyline, tickTime(k, ticks, from, to));
    const tick = core.get("tick"), analog = readInput(step, core.get("contacts") > 0), again = held?.recorder === recorder && held.tick === tick;
    if (!again) stepCruise(tick, analog);
    const controls = again ? held.controls : flown(analog);
    held = null;
    if (programs && !again) work.autopilot += programs.ms;
    recorder.note(tick, controls);
    flownControls = controls;
    core.pose(posePrev);
    try { core.step(1, controls); }
    catch (err) { if (waitForGround(err)) { held = { tick, controls, recorder }; return; } mode = "stopped"; showMsg("Simulation stopped: " + err.message + "\nTap Reset."); break; }
    // Advance the mechanical instruments on the physics clock. paint()
    // samples the last tick. Missing the intermediate samples otherwise
    // changes the gyro and VSI indications a feedback pilot steers by.
    if (!sr71 && k + 1 < ticks) {
      const s = core.snapshot();
      panelNow = readPanel(s, panelNow ?? panelState(s), panelCfg, core.schema.tick_hz).state;
    }
    checkride?.tick();
    const status = core.get("status");
    if (status !== 0) { showMsg(core.statusLabel(status) + ".\nReset to fly again, or Replay to watch it back."); break; }
  }
}
function stepReplay(ticks) {
  // All but the last tick, the eye before it (the frame is drawn between the two), then the last. Programs watch it go by.
  if (landWait) return;
  let verdict = null;
  for (let k = 0; k < ticks && verdict === null; k++) {
    if (k === ticks - 1) core.pose(posePrev);
    const tick = core.get("tick");
    if (replay.controls && !(held?.recorder === replay && held.tick === tick)) programs?.fly(tick, replay.controls, true);
    held = null;
    try { verdict = replay.advance(1); }
    catch (err) { if (waitForGround(err)) { held = { tick, controls: replay.controls, recorder: replay }; return; } throw err; }
  }
  flownControls = sr71 ? replay.controls : c172Wire(core.schema, replay.controls);
  input.throttle = replay.controls[4] / core.schema.control_scale;
  if (verdict === null) return;
  mode = "stopped";
  const headline = verdict === "match" ? "Replay matched bit-for-bit" : replay.sameBuild ? "Replay DIVERGED" : "Replay diverged: the log is from a different build";
  showMsg(`${headline}\n${replay.log.count ?? replay.log.rows.length} input changes, ${replay.log.end.tick} ticks\nstate ${core.fingerprint()}\nReset to fly again.`);
}

// ---- Display: the 3D scene (lab/hero/renderer.js), the instruments (panel.js), and this canvas for the HUD and touch ----
const sceneCanvas = document.getElementById("scene"), instCanvas = document.getElementById("inst");
const panel = createPanel(instCanvas);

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
  // at up to 2x and brought up to it by the temporal filter (lab/hero/post.js).
  // (A phone whose graphics have failed, again.js: 2x.)
  DPR = Math.min(IS_SMALLER ? 2 : 3, devicePixelRatio || 1);
  W = innerWidth; H = innerHeight;
  // Even assigning the current width discards the canvas. Window and
  // visualViewport often announce the same resize.
  const width = Math.round(W * DPR), height = Math.round(H * DPR);
  if (sceneCanvas.width !== width) sceneCanvas.width = width;
  if (sceneCanvas.height !== height) sceneCanvas.height = height;
  if (canvas.width !== 1) canvas.width = 1;
  if (canvas.height !== 1) canvas.height = 1;
  F = Math.hypot(W, H) * 0.46;
  document.body.classList.toggle("portrait", H > W);
  relayout();
  // A settled, paused flight has no next frame. Reproject the same tick
  // and let the renderer finish rebuilding its targets and history.
  if (recorder && renderer && W && H) ensureFrame();
}
/** The instruments' layout for the size and the view: in portrait's cockpit view they sit on the airframe's panel. */
function relayout() {
  // The view axis on screen: 45 % down, and in the Cessna's seat lower in the window so the panel is in it (camera.js).
  // The focal length: 0.46 of the diagonal, and in the Cessna's seat on a landscape window the one that fits sky and panel.
  const seat = view.mode === "cockpit" && VISUAL === "c172", inset = insets();
  focusPose = seat && focusName ? closeLook(focusName, view, W, H) : null;
  F = focusPose ? focusPose.focal : seat ? cockpitFocal(W, H, view.zoom ?? 1, inset.bottom, pilotSeat.station) : Math.hypot(W, H) * 0.46;
  const cy = focusPose ? H / 2 : seat ? cockpitBoresight(W, H, F, inset.bottom, pilotSeat.station) : H * 0.45;
  // The glareshield's sill on screen in the cockpit view (each airframe's own angle, camera.js FRAMING), with the head's pitch.
  const sill = view.mode === "cockpit" ? cy + F * Math.tan(Math.atan(VISUAL === "c172" ? pilotSeat.sillTan : FRAMING[VISUAL].sillTan) + (focusPose?.pitch ?? view.pitch ?? 0)) : null;
  // Keep the portrait thumb controls and engine strip, with the six
  // installed instruments filling the space between the stick and throttle.
  const eye = seat && H > W ? stationAt(pilotSeat.station.fs, pilotSeat.station.bl, pilotSeat.station.wl) : null;
  layout = layoutPanel({ width: W, height: H, inset, instruments: instrumentsOn, sill, cy, systems: !!runtime?.aircraft?.systems, going: !!going,
    panel3d: view.mode === "cockpit" && (W >= H || (seat && hands !== "touch")), primary: eye && primaryBounds(W, cy, F, eye), dials: eye && dialsOnScreen(W, cy, F, eye) });
  layout.sill = sill;
  if (focusPose && H > W) {
    // Keep the controls and status in the margins, clear of NAV 1 and the flap gate.
    layout.status = { ...layout.status, y: inset.top + 126 };
    const lever = layout.lever, foot = lever.y + lever.h, top = Math.min(foot - 104, Math.max(layout.kind === "cockpit" ? sill + 10 : lever.y, 0.62 * H));
    layout.lever = { ...lever, y: top, h: foot - top }; layout.hub = null;
  }
  // Reserve the speed tape and heading strip in external views. The flight
  // instruments and alert row must remain readable with dual controls on.
  $("training").classList.toggle("tapes", !!layout.items.speedTape);
  $("pilotSeat").classList.toggle("tapes", !!layout.items.headingStrip);
  // The middle of the view is the runway's and the horizon's (fly.js keepOut, hudItems): the flight display's bank scale
  // stands at the bottom edge beside the control indicator, not over the boresight, and an engine strip that would reach
  // into the middle is cut short or, on a phone on its side, gives way to the engine speed as a caption.
  const cleared = hudItems(layout, W, H);
  layout.items = cleared.items; layout.rpmCaption = cleared.rpmCaption;
  // A finger's controls (fly.js touchControls): where the layout has them, or in the landscape cockpit view at the bottom
  // right, clear of the six instruments. With a keyboard or a controller they are not on the screen at all.
  layout.hands = hands;
  if (hands === "touch") Object.assign(layout, touchControls(layout, W, H));
  hudClear = true;
  panel.setLayout(layout, Math.min(3, devicePixelRatio || 1));
  place($("quick"), layout.quick); place($("topright"), layout.topright); place($("thumbs"), hands === "touch" ? layout.thumbs : null); place($("trims"), hands === "touch" ? layout.trim : null);
  // Between the buttons at the top, clear of the heading strip and of the dual controls' button.
  if (going && !dual) {
    const x = layout.quick.x + layout.quick.w + 8, strip = layout.items.headingStrip, end = Math.min(layout.topright.x, strip && strip.y < layout.quick.y + 44 && strip.x > x ? strip.x : Infinity) - 8;
    if (end - x >= 104) layout.going = { x, y: layout.quick.y, w: Math.min(168, end - x), h: 44 };
  }
  if (layout.going) place($("going"), layout.going);
  $("flaps").classList.toggle("grid", !!layout.flaps.grid);
  // The brake's own size, and the flap selector across (thumb row) or down (beside the 3D panel).
  $("thumbs").style.gap = layout.flaps.grid ? "4px" : "";
  $("brake").style.flex = `0 0 ${layout.thumbs.direction === "column" ? layout.brake.h : layout.brake.w}px`;
  $("flaps").style.flexDirection = layout.flaps.vertical ? "column" : "row";
  $("flaps").classList.toggle("vertical", !!layout.flaps.vertical);
}
addEventListener("resize", resize);
addEventListener("orientationchange", () => { resize(); setTimeout(resize, 350); });
visualViewport?.addEventListener("resize", resize);
screen.orientation?.addEventListener?.("change", resize);

function hud(s, ys) {
  // Nothing is drawn over the middle of the view (fly.js keepOut; test/fly.test.mjs): no boresight mark, no bank scale,
  // no warning text, no message. In a cockpit view the panel has the attitude; outside, the horizon itself is the pitch
  // reference and the bank scale is at the bottom edge. A boresight mark on the glareshield told nothing they do not.
  // The PAPI is in the scene and nowhere else (lab/hero/lights.js): each unit a photometric point source where its
  // housing stands, in every view. Nothing of it is drawn on this canvas.

  // The readout (hud-status.js, in the design system of pfd.js): the mode line (autopilot, pause, replay), one
  // annunciation line that clears, a quiet caption with the height above the ground and the time. The engine strip and
  // the flight display are the panel's (panel.js). The device report (gfx/report.js) takes the caption's place.
  let pills = null;
  for (const r of drawModes(ctx, layout.fma, { ap: { on: ap.on, headingDeg: ap.heading / DEG - (panelCfg.variationEast ?? 0), pitchDeg: ap.pitch / DEG }, rate, cruise: cruise.on && mode === "live" ? { to: cruise.course && going ? icao(going.id) : null, heading: core.panel().heading_bug || 360, altitude: cruise.altitude } : null, paused, replay: mode === "replay" ? `REPLAY ${s.tick}/${replay.log.end.tick}` : null })) { mark(r.x, r.y, r.w, r.h, 1); pills = Math.max(pills ?? 0, r.x + r.w); }
  // The pilot's own controls, announced when they change: the auto-rudder's state (at the start of a flight when it is
  // on, and whenever it is switched), the brakes while held, the parking brake, and a take-off roll begun against it.
  const fl = flownNow(), braking = Math.max(fl.brakeLeft, fl.brakeRight) > 0, own = [];
  if (mode === "live") {
    for (const p of programs?.host.programs ?? []) if (p.engaged && p !== programs.own()) own.push({ key: "program:" + p.name, text: p.name.toUpperCase().replaceAll("_", " ") + " IS FLYING", level: "info" });
    if (assistSay) own.push({ key: "assist:" + assistSay, text: assistIsOn() ? "AUTO RUDDER ON" : "AUTO RUDDER OFF", level: "info" });
    if (high) own.push({ key: "high:" + Math.ceil(high.nm / 2), text: `GROUND AHEAD ${high.ft.toLocaleString("en-US")} FT, ${high.nm} NM`, level: high.nm > 3 ? "caution" : "warning" });
    if (parking) own.push({ key: "park", text: "PARK BRAKE", level: "caution" });
    else if (braking) own.push({ key: "brakes", text: "BRAKES", level: "info" });
    if (parking && s.contacts > 0 && input.throttle > 0.25) own.push({ key: "parkroll", text: "PARKING BRAKE SET", level: "warning" });
  }
  const nowMs = performance.now();
  while (said.length && said[0].until <= nowMs) said.shift();
  const shown = alerts.update(nowMs, [...systemAlerts(ys, s.contacts > 0), ...(ys && cab.heat ? [{ key: "heat", text: "CARB HEAT ON", level: "info" }] : []), ...own, ...said]);
  lastShown = shown;
  // The stall warning horn (the core's `stall_warning`: the reed on the left wing's leading edge); a vehicle without it
  // (the SR-71) keeps the angle-of-attack cue. Its word is on the screen for as long as the horn sounds.
  const horn = (core.schema.c172_systems && !sr71 ? s.stall_warning > 0.5 : s.contacts === 0 && s.alpha > 13.5 * DEG) && s.status === 0;
  pilot.horn = horn;
  // One place for the annunciation and for the stall warning, which takes it while it lasts: the mode line's row at the
  // top edge, right of the mode pills (fly.js annunciationSlot).
  const slot = annunciationSlot(layout, W, pills);
  for (const r of drawAnnunciationLine(ctx, slot, horn ? [{ key: "stall", text: "STALL", level: "warning", age: 1000 }] : shown, slot.maxW, Number(params.get("annhold")) || undefined)) mark(r.x, r.y, r.w, r.h, 1);
  if (reportOn) drawDeviceReport(performance.now());
  else {
    let { x, y } = layout.status;
    const cap = (t) => { const r = drawCaption(ctx, x, y, t); mark(r.x, r.y, r.w, r.h, 1); y += 16; };
    // Upright, the caption stands beside the middle of the view: two short lines there, one line elsewhere.
    const height = s.contacts > 0 ? "ON GROUND" : `${Math.round(s.agl / FT)} FT AGL`, clock = simDate(s).toISOString().slice(11, 16) + "Z";
    if (dual) deckHud = { height, throttlePct: hands === "keys" ? Math.round(input.throttle * 100) : null };
    if (H > W) { cap(height); cap(clock); } else cap(height + "   " + clock);
    if (layout.rpmCaption && !sr71) cap(`${Math.round((s.engine_rpm ?? 0) / 10) * 10} RPM`);
    // No lever on the screen: the throttle as a number.
    if (hands === "keys") cap(`THR ${Math.round(input.throttle * 100)} %`);
    if (layout.kind === "none" || layout.kind === "panel3d") {
      const vs = Math.round(s.vertical_speed / FT * 6) * 10;
      if (layout.kind === "none") cap(`${(s.indicated_airspeed / KT).toFixed(0)} KT  ${(s.altitude_msl / FT).toFixed(0)} FT  ${vs >= 0 ? "+" : ""}${vs} FPM`);
    }
    if (fpsOn) {
      const t = frameClock.stats(), sc = renderer.sceneSize();
      cap(`${frameClock.fps().toFixed(1)} fps  WebGPU ${renderer.tier()}  ${t.median.toFixed(1)} ms p95 ${t.p95.toFixed(1)} p99 ${t.p99.toFixed(1)}`);
      cap(`scene ${sc.size ? sc.size.join("x") : "-"} ${governor ? governor.label() + " " + (sc.step ?? "") + " " : ""}${pacing ? pacing.label() : "pacer off"}`);
      const w = profile.worst();
      if (w) cap(`worst ${w.interval.toFixed(0)} ms: ` + w.parts.slice(0, 3).map(([k, ms]) => `${k} ${ms.toFixed(1)}`).join(" ") + (w.counts.tiles ? ` +${w.counts.tiles} tiles` : "") + (w.counts.cells ? ` +${w.counts.cells} cells` : ""));
      cap(streamLine(renderer));
      if (programs?.host.programs.length) cap(`programs ${programs.ms.toFixed(2)} ms`);
    }
  }
  sound.step(s.engine_rpm ?? 0, (s.indicated_airspeed ?? 0) / KT, s.mach ?? 0, (s.afterburner_left > 0.5) || (s.afterburner_right > 0.5), horn, {
    // How hard the engine works: manifold pressure over the ambient (0.3 at idle to 1 wide open), or the lever.
    load: s.manifold_pressure > 0 && s.static_pressure > 0 ? (s.manifold_pressure / s.static_pressure - 0.3) / 0.65 : input.throttle,
    onGround: s.contacts > 0, groundKt: s.ground_speed / KT, paved: feel.paved, betaDeg: (s.beta ?? 0) / DEG, buffet: s.contacts > 0 ? 0 : s.buffet ?? 0,
    flapDeg: sr71 ? NaN : (s.flap_left + s.flap_right) / 2, paused, ended: s.status !== 0 });
  // The headset: the stations' idents as the audio panel selects them (a core before schema 9 has no audio fields).
  if (s.audio_nav1 !== undefined) sound.radios(s.tick / core.schema.tick_hz, s.audio_nav1, s.audio_nav2, s.audio_adf, s.audio_dme, s.audio_marker);

  if (hands === "touch") { const r = drawLever(ctx, leverRect(), input.throttle); mark(r.x, r.y, r.w, r.h, 0); }
  if (hands === "touch" && lever.id !== null) { const r = drawLeverFigure(ctx, leverFigure(leverRect(), lever.y), input.throttle); mark(r.x, r.y, r.w, r.h, 1); }
  // The trim rocker and its scale are a finger's too: with the keys the trim's mark is on the control indicator.
  if (layout.trim && hands === "touch") { const r = drawTrimScale(ctx, layout.trim, input.trim); mark(r.x, r.y, r.w, r.h, 1); }
  // The controls as flown, whatever the device (fly.js drawControls): the yoke's dot, the rudder's bar (cyan while the
  // auto-rudder has the pedals), the trim's mark, and in words what is not a position: the brakes and the auto-rudder.
  {
    const words = [];
    if (mode === "live" && parking) words.push({ text: "PARK BRAKE", level: "caution" });
    else if (braking) words.push({ text: "BRAKES", level: "caution" });
    if (mode === "live" && pilot.assistOn) words.push({ text: "AUTO RUDDER", level: "info" });
    const indicator = indicatorRect(layout, W, H, hands);
    if (focusPose && H > W) { indicator.y = layout.status.y; indicator.words = "left"; }
    const r = drawControls(ctx, indicator, fl, { assist: mode === "live" && pilot.assistFlying, words });
    mark(r.x, r.y, r.w, r.h, 1);
  }

  // A finger's drag shows its ring under the finger. A mouse's does not: the indicator has the yoke, and the pointer
  // is usually on the runway.
  if (stick.id !== null && stick.touch) {
    const R = MOUSE.radius;
    ctx.strokeStyle = "rgba(232,241,245,.5)"; ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.arc(stick.ox, stick.oy, R, 0, 7); ctx.stroke();
    // The dead centre (fly.js MOUSE.dead): inside it the drag is no input.
    ctx.beginPath(); ctx.arc(stick.ox, stick.oy, R * MOUSE.dead, 0, 7); ctx.stroke();
    ctx.fillStyle = "rgba(232,241,245,.6)";
    ctx.beginPath(); ctx.arc(stick.ox + stick.x * R, stick.oy + stick.y * R, 16, 0, 7); ctx.fill();
    mark(stick.ox - R - 18, stick.oy - R - 18, 2 * R + 36, 2 * R + 36);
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
  const ned = renderer.frame.toNed(pose.lat, pose.lon, groundAt(pose.lat, pose.lon).height + pose.agl);
  cam.eye.set(ned);
  cam.fwd.set([Math.cos(p) * Math.cos(h), Math.cos(p) * Math.sin(h), -Math.sin(p)]);
  cam.right.set([-Math.sin(h), Math.cos(h), 0]);
  cam.down.set([cam.fwd[1] * cam.right[2] - cam.fwd[2] * cam.right[1], cam.fwd[2] * cam.right[0] - cam.fwd[0] * cam.right[2], cam.fwd[0] * cam.right[1] - cam.fwd[1] * cam.right[0]]);
  return cam;
}
/** Draw the flight as it is. `a`: where between the last two ticks the frame's time falls (1: the newest tick as it is). */
function paint(a = 1) {
  const s = core.snapshot(), seen = skyAt(s);
  if (liveTrace) traceState = s;
  feelFrame(s);
  // The Cessna's systems as read from this snapshot: once a frame, for the scene's cockpit, the panel and the HUD.
  const systems = !sr71 && core.schema.c172_systems ? readSystems(s, core.schema, touched) : null;
  // Sample once before either panel draws so the cockpit and pilot see the same tick.
  ({ readings, state: panelNow } = readPanel(s, panelNow ?? panelState(s), panelCfg, core.schema.tick_hz));
  const navReading = sr71 ? null : radio.read(core);
  if (navReading) readings.nav = navReading;
  panelCfg.cageDg = false;
  if (sceneOn) {
    // The aircraft as drawn (lab/hero/aircraft/): its pose is the pilot's eye and the body axes; controls by schema name.
    const between = poseAt(a), seconds = (s.tick - (between ? 1 - a : 0)) / core.schema.tick_hz;
    let body = cameraFromSnapshot(between ?? s, toScene, camera);
    if (SCAFFOLD) body = scaffoldBody(body, scaffoldCam);
    if (view.mode === "tower" && !view.towerEye) view.towerEye = placeTower(body, view.eyeBody);
    const names = core.controls ?? core.schema.controls, scale = core.schema.control_scale;
    // Before the first tick, draw the same lever positions the first tick will receive.
    const wire = flownControls ?? (!sr71 && quantise(core, runtime.analog({ input, rudder: input.rudder, cab,
      held: {}, dt: 0, schema: core.schema, setting: panelCfg.hundredths })));
    const raw = (name) => { const i = names.indexOf(name); return wire && i >= 0 ? wire[i] : 0; };
    const control = (name) => raw(name) / scale;
    // flaps and fuel_selector are position indices (core/src/controls.rs), not thousandths. The cockpit poses from these.
    const controls = { pitch: control("pitch"), roll: control("roll"), throttle: control("throttle"), mixture: control("mixture"),
      trim: control("trim"), flaps: raw("flaps") / 3, fuel: raw("fuel_selector"), carbHeat: control("carb_heat"), seat: pilotSeat.slide,
      magnetos: core.schema.magneto_positions?.[raw("magnetos")], parkBrake: Number(parking), yaw: control("yaw") };
    // Paused lever edits move the handles. The actual flaps and gauges still follow the core.
    if (focusPose && paused && mode === "live" && !modelSeat) Object.assign(controls, {
      throttle: input.throttle, mixture: cab.mixture, carbHeat: cab.heat, flaps: cab.flaps / 3, trim: input.trim,
    });
    const vehicle = { body, wind: flightWind, view: view.mode, pitch: control("pitch"), roll: control("roll"), yaw: control("yaw"), brake: sr71 ? control("brake") : Math.max(control("brake_left"), control("brake_right")),
      throttle: s.throttle, rpm: readings?.rpm ?? 0, onGround: s.contacts > 0, airspeed: s.true_airspeed, controls,
      type: VISUAL, snapshot: sr71 ? Object.assign(Object.create(s), sr71.visual(s)) : s, stub: visualStub, seconds,
      readings, systems, date: simDate(s), palette: paletteFor(seen.sun.altitude), panel3d: !(layout.kind === "cockpit" && !layout.items3d) };
    // The checkride coach's corrected flight, a second aircraft in step with the replay (checkride/ghost.js).
    if (checkride) vehicle.ghost = checkride.ghost(s.tick, toScene);
    const cam = viewCamera(body, focusPose ? { ...view, ...focusPose } : view, viewCam);
    // The pilot's head rides in the airframe (feel.js stepHead): in the seat and at the bare eye, not outside.
    if (!pose && (view.mode === "cockpit" || view.mode === "eye")) applyHead(cam, body, feel.head.out);
    if (focusPose) grips = pose ? [] : projectGrips(gripPositions(focusName, controls), body, cam, W, layout.cy, F);
    const drawStart = liveTrace ? performance.now() : 0;
    renderer.draw(posed(cam), W, H, F, layout.cy, seen, seconds, simDate(s), vehicle);
    if (liveTrace) traceDrawMs = performance.now() - drawStart;
  }
  // The instruments: the model's readings, then only what changed is redrawn.
  const t0 = performance.now();
  if (recording) meter.enter("panel");
  work.panel = 0; work.hud = 0;
  // The HUD shares the instruments' canvas: last frame's HUD is cleared and the instruments under it redrawn first.
  ctx = panel.context();
  const pr = Math.min(3, devicePixelRatio || 1);
  ctx.setTransform(pr, 0, 0, pr, 0, 0);
  // After a relayout (a view or size change) everything is cleared and redrawn, so nothing drawn for the old layout lingers.
  if (hudClear) { hudRects = [{ x: 0, y: 0, w: W, h: H }]; hudClear = false; panel.invalidate(); }
  for (const r of hudRects) ctx.clearRect(r.x, r.y, r.w, r.h);
  panel.invalidateRects(hudRects);
  panel.draw(readings, paletteFor(seen.sun.altitude), { sys: systems, apHeading: headingBug() });
  ctx.setTransform(pr, 0, 0, pr, 0, 0);
  work.panel = performance.now() - t0;
  cost.panelMs += work.panel; cost.frames++;
  const t1 = performance.now();
  hud(s, systems);
  if (training.some(l => l.on)) {
    trainingData = {};
    for (const layer of training) {
      if (!layer.on) continue;
      if (layer.id === "energy") trainingData.energy = readEnergy(s);
      if (layer.id === "pattern") trainingData.pattern = readPattern(s, toRunway(s.runway_along, s.runway_across), systems?.touchdown);
      if (layer.id === "approach") trainingData.approach = approachGeometry(s, toRunway(s.runway_along, s.runway_across), landing);
      if (layer.id === "ils") trainingData.ils = ilsMonitor(core, landing.name);
    }
    displayTraining(trainingData);
  }
  const jet = sr71?.draw(ctx, s, mark, ap);
  if (dual) deckPanel = runtime.observe({ readings: instrumentsOn ? readings : null, jet, sas: !!sr71?.state().sas });
  hudRects = drawn.splice(0);
  syncControls(); hintNow();
  if ((going || sheet === "menu") && t1 - goingAt > 500) paintGoing();
  programs?.show(sheet === "programs", t1);
  work.hud = performance.now() - t1;
  if (recording) meter.leave();
}
// Captures omit the DOM buttons, including their frosted backgrounds.
let capturing = false;
/** For checks: draw one frame now and return it, scene, instruments and HUD together, as a PNG data URL. */
function capture() {
  const was = sceneOn;
  capturing = true;
  sceneOn = true;
  try { panel.invalidate(); renderer.snap(); paint(); }
  finally { sceneOn = was; capturing = false; }
  const out = document.createElement("canvas");
  out.width = instCanvas.width; out.height = instCanvas.height;
  const c2 = out.getContext("2d");
  for (const cv of [sceneCanvas, instCanvas, canvas]) c2.drawImage(cv, 0, 0, out.width, out.height);
  return out.toDataURL("image/png");
}

// One frame queued at a time. A paused flight draws the frame that shows the pause, then stops, so a screenshot is
// not waiting on a software renderer that never goes idle. Looking around keeps the frames coming.
let frameQueued = false;
function ensureFrame(converge = true) {
  // The renderer's picture converges over frames (temporal AA, auto exposure). A frame asked for while paused
  // (a new time, view or layer) keeps frames coming until the renderer is settled, for at most 10 s, as a link does.
  if (converge && renderer) settleUntil = Math.max(settleUntil, performance.now() + 10000);
  if (frameQueued) return;
  frameQueued = true;
  requestAnimationFrame((t) => { frameQueued = false; frame(t); });
}
let frameTicks = 0;                  // the ticks this frame flies (for the frame log)
/** Whether the head is still on its way back to looking ahead. Paused too it gets there: the loop runs until it has. */
const recentring = () => !focusName && !head.held && view.mode === "cockpit" && !view.pinned && (view.yaw !== FRAMING[VISUAL].rest.yaw || view.pitch !== FRAMING[VISUAL].rest.pitch);
let paintSpan = null;                // the span (s) the frame being painted stands for, from the loop; null outside it
// THE LOOP AND THE RENDERER. The loop below owns time; a renderer owns pixels. What passes between them, and all that
// does (so another renderer can be mounted in its place without touching the loop, the pacer or the flight):
//
//   the picture   paint(alpha) gives renderer.draw a camera and `seconds`. The camera is the flight's eye at the
//                 frame's presentation time: its position and attitude between the last two ticks (poseAt; `alpha`
//                 is 1 on the newest tick), then the pilot's view applied. `seconds` is the flight's time at that same
//                 instant (a fraction of a tick behind the newest when alpha < 1): anything the renderer animates
//                 (water, clouds, propeller) should move by it and not by a clock of its own. Everything else in
//                 the scene comes from the newest tick's snapshot.
//   the rate      the loop decides which refreshes of the display get a new picture (gfx/pacer.js vsync). A renderer
//                 draws when draw() is called and never schedules frames itself.
//   the quality   renderer.setRenderScale(s), 0 < s <= 1: the scene's linear resolution as a share of full. It is the
//                 pacer's one knob for holding the rate; how a renderer honours it (a smaller target and an upscale,
//                 here) and what a change costs are its own. Optional: without it the pacer still holds the rate.
//                 renderer.setTier(name) is the named quality level (the menu, the phone governor, and the pacer
//                 when its smallest scale fails); renderer.tier() reads it.
//   the cost      renderer.gpuTimer(sample), optional: an object with begin() (a frame's drawing starts), end(giveUp)
//                 (its last command is issued; giveUp: ms after which the measurement is dropped) and poll() (called
//                 every animation frame), which calls sample(ms) with the time from begin() to the GPU having finished
//                 the frame. timestamp queries, one frame in four. Without
//                 it the pacer goes by late frames alone.
//   loading       renderer.settled(): the world for this view is in. The pacer judges nothing before it.
//   optional      renderer.hold(on) and renderer.again(): finish a frame without showing it, and show it (?present=late,
//                 for measuring). A renderer without them is always presented in the frame that drew it.
//
// How a frame reaches the canvas when the pacer draws on every second (or third) refresh: in the frame that drew it
// ("now"), or on the refresh after, the composite pass alone (?present=late: hold, again). The browser shows
// a canvas frame on the first refresh after the GPU has finished it, so a frame that takes about one refresh to finish
// is shown early one time and late the next; "late" was built to take that out. Measured three times over on a busy
// machine it was no steadier than "now" (lab notebook, gradsim-pacing-2026-12-12), so "now" is what ships and "late"
// stays for measuring on a quiet one.
const PRESENT = ["now", "late"];
let present = PRESENT.includes(params.get("present")) ? params.get("present") : "now";
let owed = false;                    // a frame is finished in the renderer's targets and not yet on the canvas
let shown = 0;                       // new pictures put on the canvas (for measuring: window.sim.shown)
function frame(now) {
  // Renderer setup can request a paint while the worker still solves trim.
  // The core has no valid snapshot until reset() starts the recorder.
  if (benchActive || !recorder) return;
  gpuTimer?.poll();
  // The pacer (gfx/pacer.js): this refresh of the display is one to draw on, or one to let pass.
  // A refresh the pacer lets pass: a frame drawn on the refresh before and not yet on the canvas is put there now.
  if (pacing && !pacing.vsync(now)) {
    liveTrace?.skip();
    if (owed) { owed = false; shown++; renderer.again(); }
    ensureFrame(); return;
  }
  if (owed) { owed = false; shown++; renderer.again(); }
  const began = performance.now();
  // Loading, a pause and a hidden tab are not flying: nothing is due in them.
  recording = !!meter && sceneOn && markedWorld && !paused && !document.hidden && (mode === "live" || mode === "replay");
  const metered = recording ? meter.begin(now) : null, token = { trace: liveTrace && !paused && !document.hidden ? frameCount + 1 : null, frame: metered, split: false };
  if (!recording && wasRecording) meter.cut();
  wasRecording = recording;
  if (gpuTimer?.begin(token) && recording && splitEvery && ++timedFrames % splitEvery === 0) { token.split = true; renderer.splitNext?.(); }
  if (recording && planted?.cpu) { meter.enter(planted.feature); planted.cpu(); meter.leave(); }
  if (recording) meter.enter("flight");
  // The frame timestamp can predate `last` on the first frame, so clamp both ways. A frame's timestamp wanders a
  // millisecond or two about the refresh it belongs to; the time the picture is shown for does not. So the flight is
  // advanced by the whole number of refreshes the frame spans when it is within 0.4 of a refresh of one: at 120, 60, 40
  // and 30 Hz that is a whole number of ticks, every frame the same, and such a frame is drawn on its newest tick
  // (`whole`: what was left over from frames before it is dropped, so no part of a tick stays between the flight and
  // the picture for the rest of the session).
  let span = Math.min(100, Math.max(0, now - last)); last = now;
  const period = pacing?.targetMs ? pacing.periodMs : null;
  let whole = false;
  if (period) {
    const n = Math.round(span / period);
    if (n >= 1 && Math.abs(span - n * period) < 0.4 * period && n * period <= 100) { span = n * period; const k = span * core.schema.tick_hz / 1000; whole = Math.abs(k - Math.round(k)) < 1e-6; }
  }
  const dt = span / 1000;
  paintSpan = dt;
  frameClock.tick(now);
  if (recentring()) Object.assign(view, recentre(view, FRAMING[VISUAL].rest, dt));
  if (pacing) {
    const step = pacing.drawn(now);
    if (!governor && step !== paceStep && pacing.targetMs !== null) applyPace(step);
  }
  if (governor && !arriving && ++govFrames % 30 === 0) {   // as the pacer: frames drawn while parts arrive are not judged
    const step = governor.update(now, frameClock.stats());
    if (step !== govStep) { govStep = step; setTier(step.tier, false); }
  }
  // The flight is stepped until it has reached the frame's time (never short of it), and drawn `alpha` of the way from
  // the tick before to the newest: 1 when the frame falls on a tick.
  // Faster time (cruise.js) is more of the same ticks a frame, each flown as any other: the log cannot tell.
  keepRate();
  acc = paused || waiting ? 0 : (whole ? 0 : acc) + dt * rate;
  const hz = core.schema.tick_hz, ticks = Math.max(0, Math.ceil(acc * hz - 1e-6));
  acc -= ticks / hz;
  alpha = Math.min(1, Math.max(0, 1 + acc * hz));
  frameTicks = ticks;
  profile.tick(now);
  const t0 = began;
  work.autopilot = 0;
  pollPads();
  const keysFrom = keyWall; keyWall = performance.now();
  if (mode === "live") {
    const budget = turn ? Math.min(ticks, turn.end - core.get("tick")) : ticks;
    if (turn) turn.unusedMs = (ticks - budget) * 1000 / hz;
    frameTicks = budget;
    flyLive(budget, dt, keysFrom, keyWall);
  } else if (mode === "replay") stepReplay(ticks);
  if (++drawnFrames % 32 === 0) {
    if (!paused) awake.want(document.visibilityState !== "hidden");
    land?.follow(core.get("lat") / DEG, core.get("lon") / DEG);
    // The autopilot's heading is shown magnetic: by the field here (the core's), not by the one the flight left.
    if (land) { const east = core.get("magnetic_variation") / DEG; if (Math.abs(east - (panelCfg.variationEast ?? 1e3)) > 1) panelCfg.variationEast = east; }
  }
  // A phone ends a page without a word: the flight is on the device every few seconds, and once more when it is over.
  if (mode === "live" && !paused && !waiting && !keptOver && (performance.now() - keptAt > KEEP_EVERY || core.get("status") !== 0)) keepFlight(false);
  work.step = performance.now() - t0 - work.autopilot;
  if (recording) meter.leave();
  // "late" only while the loop is sure to run again on the next refresh: flying, paced, more than one refresh a frame.
  const late = present === "late" && !!renderer.hold && sceneOn && !paused && (mode === "live" || mode === "replay") && (pacing?.every ?? 1) > 1;
  renderer.hold?.(late);
  const done = turn && (core.get("tick") >= turn.end || core.get("status") !== 0 || mode !== "live") ? turn : null;
  // The last frame belongs to the flying turn. Pause after presenting its
  // exact endpoint. If another command follows immediately the next paint
  // is live too, so PAUSED never flashes between consecutive commands.
  paint(done || (mode !== "live" && mode !== "replay") ? 1 : alpha);
  if (done) {
    // Publish the paused state synchronously. Defer DOM, SVG and timer
    // changes until the pilot has had a chance to send the next command.
    turn = null; paused = true; acc = 0; alpha = 1; ensureFrame(false);
    betweenTurns = { unusedMs: done.unusedMs };
    done.resolve({ ...deckRead(), elapsedMs: 1000 * (core.get("tick") - done.start) / core.schema.tick_hz });
    queueMicrotask(() => {
      betweenTurns = null;
      if (!turn && modelSeat && paused) { seatLabel(); setPaused(true, true); }
    });
  }
  paintSpan = null;
  renderer.hold?.(false);
  owed = late; if (!late) shown++;
  // One frame in a few is timed on the GPU for the pacer (gfx/gputime.js): the fence goes after the frame's last command.
  if (gpuTimer && sceneOn) gpuTimer.end(2.5 * (pacing?.targetMs ?? 16.7));
  const cpu = performance.now() - t0;
  logFrame(now, frameTicks, cpu);
  if (recording) { meter.end(); recording = false; }
  if (liveTrace && !paused && !document.hidden) {
    const s = traceState, [along, right] = toRunway?.(s.runway_along, s.runway_across) ?? [];
    liveTrace.draw({
      frame: frameCount, now, lag: t0 - now, cpu, ...work, draw: sceneOn ? traceDrawMs : 0, ticks: frameTicks, tick: s.tick,
      view: view.mode, mode, runway: landing?.name, alongFt: Math.round(along / FT), rightFt: Math.round(right / FT),
      heightFt: Math.round((s.altitude - landing?.elevation) / FT), kias: Math.round(s.indicated_airspeed / KT),
      out: [sceneCanvas.width, sceneCanvas.height], render: renderer.sceneSize().size, tier: renderer.tier(),
      every: pacing?.every, target: pacing?.targetMs, refresh: pacing?.periodMs, loaded: markedWorld || renderer.settled(),
    });
  }
  if (!markedFrame && renderer.drew?.() !== false) {
    markedFrame = true; performance.mark("sim:frame1");
    Promise.resolve(renderer.caughtUp?.()).then(() => window.gradsimBoot?.frame());   // the loading picture stays until the chip has drawn this one: seconds on a slow one, black meanwhile
  }
  if (!markedWorld && (++telFrames & 31) === 0 && renderer.settled()) { markedWorld = true; performance.mark("sim:world"); }
  // The pacer judges nothing until the world is in (or 30 s have gone): loading frames are not flying frames.
  if (pacing && !markedWorld && telFrames < 3600 && sceneOn) pacing.rest(now);
  if (fpsOn && renderer) {
    const c = renderer.counters();
    profile.record({ ...work, ...(sceneOn ? renderer.timing() : {}) }, { tiles: c.tiles - countsBefore.tiles, cells: c.cells - countsBefore.cells });
    countsBefore = c;
  }
  if (waiting && !paused && !briefShown && !saidWaiting) { saidWaiting = true; showMsg("The land is still coming in.\nYour flight starts when it's all there."); }
  // A flight opened paused from a link keeps drawing until the world it shows has streamed in.
  if (!paused || arriving || head.held || recentring() || (now < settleUntil && !renderer.settled())) ensureFrame(false);
  else if (!markedWorld && renderer.settled()) { markedWorld = true; performance.mark("sim:world"); }   // no 32nd frame may follow
}

/** Benchmark mode (bench.js): runs every scenario at every tier, then shows the report; Close resumes flying. */
async function startBench() {
  if (arriving) return void showMsg("The benchmark can start once the whole world is in.");
  benchActive = true; showSheet(null);
  const { runBench, showReport, SCENARIOS } = await import("./bench.js");
  gpuCounts ??= (await import("./lab/hero/gate-hooks.js")).installGpuCounters();
  // For quick runs (and this machine's checks): ?benchTiers=low,high, ?benchFrames=n (measured frames per scenario).
  const n = Number(params.get("benchFrames")) || 0;
  const opts = { tiers: params.get("benchTiers")?.split(",") ?? undefined, scenarios: n ? SCENARIOS.map((sc) => ({ ...sc, frames: n, warmup: Math.min(sc.warmup, n) })) : undefined };
  const host = { core, renderer, canvas: sceneCanvas, paint, work, vehicle: VISUAL,
    counts: gpuCounts && { get frame() { return gpuCounts.frame; }, beginFrame: () => gpuCounts.beginFrame(), memory: () => ({ all: renderer.ledger.total() }) },
    setTier: (n) => setTier(n), governorOff: () => { governor?.disable(); pacing?.disable(); },
    startAt: (st) => { if (st === "runway") window.sim.start("runway"); else if (st.final) window.sim.start("final", st.final); else window.sim.view(st.view); },
    setView: (m) => setView(m), setTime: (iso) => window.sim.setTime(iso), pause: (on) => setPaused(on) };
  const doc = await runBench(host, { ...Object.fromEntries(Object.entries(opts).filter(([, v]) => v)), onProgress: (t) => showMsg("Benchmark: " + t + "\nThe same frames on every device.") });
  startGpuTimer();
  showMsg(""); window.__benchReport = doc;
  showReport(doc, { again: startBench, close: () => { benchActive = false; setPaused(false); last = performance.now(); ensureFrame(); } });
}

/** The programs aboard. The page flies without them too: a failure here is a warning. `hold`: the flight goes on with the heading hold (programs/page.js). */
async function boardPrograms(hold = false) {
  try {
    const { createProgramsPage } = await import("./programs/page.js");
    programs = await createProgramsPage({ core, vehicle: runtime.vehicle, manifest: aboardFields ?? world.manifest, bearingAndDistance, bytes, box: $("aboard"), glass: $("pictures"),
      wind: () => ({ from: flightWind.surface.dir * DEG, speed: flightWind.surface.speed }), utc: (tick) => epoch.getTime() / 1000 + tick / core.schema.tick_hz,
      set: (name, value) => { core.set(name, value); recorder.noteSet(core.get("tick"), name, value); }, lever: moveLever, message: tellPilot, changed: () => { notePrograms(); paintPrograms(); paintCruise(); ensureFrame(); }, store, hold,
      // Another Cessna, three miles out on this runway's final, for whoever works the tower.
      arrival: sr71 ? null : async () => {
        const second = await loadCore(await bytes("sim.wasm"));
        second.setTerrainTile(world.tileBytes);
        const wire = quantise(second, [0, 0, 0, FINAL.trim, FINAL.throttle, 0, 0, 2, 1, 0, 3, 2, 2992]);
        return { core: second, wire, start: () => { second.setScenario?.(scenarioText(scenarioId)); second.init(finalPlace(3 * 1852)); } };
      } });
    if (recorder) programs.restart(core.get("tick"));
  } catch (err) { console.warn("no programs: " + err); }
  paintPrograms(); paintCruise();
}
/** The heading a program aboard says it holds, magnetic degrees, or null. */
function headingBug() { if (cruise.on) return core.panel().heading_bug; const v = programs?.host.bus("heading_bug") ?? NaN; return Number.isFinite(v) ? v / DEG - (panelCfg.variationEast ?? 0) : null; }
const drawModules = () => Promise.all([import("./lab/hero/renderer.js"), import("./lab/hero/world/index.js"), params.get("veg") !== "0" ? import("./lab/hero/veg/index.js") : null]);
/** Let a frame be drawn, then go on. A hidden tab draws none: go on anyway. True if one was. */
const nextFrame = () => new Promise((done) => { const t = setTimeout(done, 100, false); requestAnimationFrame(() => setTimeout(() => { clearTimeout(t); done(true); }, 0)); });
/** Wait for the first picture: it comes after the clouds' map and a frame that isn't shown (lab/hero/renderer.js). Where no frames are drawn at all, go on after 2 s. */
async function firstPicture() { for (let none = 0; none < 20 && renderer.drew?.() === false;) { ensureFrame(); none = (await nextFrame()) ? 0 : none + 1; } }

export async function bootFlight(scene, catalog = null) {
  runtime = flightRuntime(scene.vehicle, scene.installation);
  $("training").classList.toggle("jet", runtime.vehicle === "sr71");
  VISUAL = SCAFFOLD ? visualAircraft(params) : runtime.vehicle;
  Object.assign(view, FRAMING[VISUAL], FRAMING[VISUAL].rest, { eyeBody: VISUAL === "sr71" ? SR71_EYE_BODY : C172_EYE_BODY }, VISUAL === "c172" ? { seat: pilotSeat.seat } : null);
  paintPilot();
  flightScene = scene; flightCatalog = catalog; scenarioId = scene.scenario ?? "calm";
  const device = deviceClass({ coarse: matchMedia("(pointer: coarse)").matches, anyCoarse: matchMedia("(any-pointer: coarse)").matches,
    touchPoints: navigator.maxTouchPoints ?? 0, ua: navigator.userAgent, shortSide: Math.min(screen.width || Infinity, screen.height || Infinity) });
  deviceKind = device;
  const again = watchGraphics({ save: () => noteFlight(true), say: showGraphicsMsg, phone: device !== "desktop" });
  resize();
  // Observer mode is started by index.html, which loads this module only for a flight. The splash (gradsimBoot) is already painted.
  window.gradsimBoot?.mark("modules");
  try {
    // A region that can be flown, by `?place=<id>&mode=flight` (web/world/regions.json: its manifest and start runway);
    // without a place, Westchester exactly as before.
    // An airport of the country is flown from in the world of the region nearest to it: the picture counts metres from there.
    const regions = scene.place || scene.airport ? await json("world/regions.json") : null;
    const field = scene.airport ? fieldOf(await json(COUNTRY.base + COUNTRY.airports), scene.airport) : null;
    const { base: worldBase, start: from } = flightWorld(field ? nearestWorld(regions, field.end) : scene.place, regions);
    if (from) { START.airport = from.airport; START.runway = from.runway; }
    askForFlight(worldBase).catch(() => {});   // index.html has asked already; a file that fails is told by the loader that needs it
    // The renderer's hundred modules are asked for now, beside the core and the terrain, not after them.
    const drawing = drawModules();
    const prepared = drawing.then(([hero]) => hero.prepareAircraft?.(VISUAL, { late: params.get("late") !== "0" }));   // the first picture waits longest for its meshes
    for (const p of [drawing, prepared]) p.catch(() => {});   // each is awaited, and its failure told, below
    window.gradsimBoot?.working("wasm");
    window.gradsimBoot?.working("terrain");
    window.gradsimBoot?.working("ephemeris");
    let wasm;
    const note = (kind, phase) => { if (phase === "done" && (kind === "terrain" || kind === "ephemeris")) window.gradsimBoot?.mark(kind); };
    [wasm, world] = await Promise.all([
      bytes("sim.wasm").then((b) => { window.gradsimBoot?.mark("wasm"); return b; }),
      loadWorld(worldBase, bytes, json, note),
    ]);
    // A link to an instant names the build that saved it: fly that build from the archive when this page can drive it.
    const archived = async (path) => { const res = await fetch(path); return res.ok ? res.arrayBuffer() : null; };
    coreChoice = await chooseCore(scene.state, wasm, archived, { preferCurrent: wantsCurrentCore(location.hash) });
    core = coreChoice.core; wasm = coreChoice.bytes;
    runtime.validate(core.schema);
    sound.stations(core.schema.stations ?? []);
    // The Cessna's ground is the whole country's where that has been made (country.js). A checkride's is the airport's own
    // tile, and so is that of a flight whose link was saved over it. A start on the runway waits for the tile it stands on.
    const task = scene.tools?.mission || /[#&]c=/.test(location.hash), begun = field ?? runwayEnd(world.manifest, START.airport, START.runway), begin = scene.lat != null ? { ...begun.end, lat: scene.lat, lon: scene.lon } : begun.end;
    const flown = scene.state?.ok ? decodeState(scene.state.text) : null, sameGround = () => {
      core.init({ lat: begin.lat, lon: begin.lon, heading: begin.true_heading });
      return readHeader(core.saveState()).header.terrain === flown.state.header.terrain;
    }, overTile = flown?.ok && (core.setTerrainTile(world.tileBytes), sameGround());
    const over = (index) => openCountry(core, { country: { ...COUNTRY, index }, lat: begin.lat, lon: begin.lon, fetchBytes: bytes, ...(scene.start === "runway" && scene.lat == null && !field ? { metres: 300 } : {}) })
      .catch((err) => { console.warn("the country's ground did not load, the airport's alone is flown: " + err); return null; });
    if (runtime.vehicle === "c172" && !task && !overTile) {
      land = await over(COUNTRY.index);
      // A flight that goes on goes on over the index it was flown over, when there was less of the country, or nothing of it is exact.
      if (land && flown?.ok && !sameGround()) {
        let was = null;
        for (const index of COUNTRY.before) if ((was = await over(index)) && sameGround()) break; else was = null;
        land = was ?? await over(COUNTRY.index);
      }
    } else land = null;
    if (!land) core.setTerrainTile(world.tileBytes);
    refreshPads();
    // An airport nobody has made the ground for, or nobody knows, is said and the usual start is flown.
    const elsewhere = scene.airport && !(field && land) ? `There is no start at ${scene.airport} yet. This is the usual one.` : null;
    if (elsewhere) scene.airport = undefined; else if (field) START.airport = field.airport.id;
    const { airport, end, other } = elsewhere || !field ? runwayEnd(world.manifest, START.airport, START.runway) : field;
    // The auto-rudder's centrelines: the region's now, the country's when they have come.
    runways = runwayList(world.manifest);
    if (land) askCountryFields().then((all) => {
      const own = new Set(world.manifest.airports.map((a) => a.id));
      runways = runwayList({ airports: [...world.manifest.airports, ...all.filter((a) => !own.has(a.id))] });
      return askFields();
    }).catch(() => {});
    // The weather (web/wx/flight.js), fetched alongside the rest and resolved before the renderer exists, so no frame
    // runs against an unstarted core while it is fetched: today's at the station nearest the start for wx=live.
    const wxReady = runtime.aircraft.weather ? prepareFlightWeather(scene, { at: { lat: scene.lat ?? end.lat, lon: scene.lon ?? end.lon }, panel: $("weatherReport") }) : null;
    startName = end.id;
    if (field && !elsewhere) aboardFields = { airports: [...world.manifest.airports.filter((a) => a.id !== airport.id), airport] };
    if (field && !elsewhere) startField = { id: scene.airport, name: airport.name, runway: end.id };
    landing = { threshold: end.displaced_threshold ?? end, bearing: bearingAndDistance(end.lat, end.lon, other.lat, other.lon).bearing };
    // The landing distance available and the width, for the landing's verdict (feel.js gradeLanding).
    { const rw = airport.runways.find((r) => r.ends.includes(end)), thr = landing.threshold; landing.widthFt = rw?.width_ft ?? 0;
      landing.lengthFt = rw ? bearingAndDistance(thr.lat, thr.lon, other.lat, other.lon).distance / FT : 0; }
    const ground = (lat, lon) => groundAt(lat, lon).height;
    // The published visual glide path; 50 ft and 3 degrees where NASR gives none.
    const tch = (end.threshold_crossing_height_ft ?? 50) * FT, gpa = end.glide_path_angle?.degrees ?? 3;
    Object.assign(landing, { name: START.airport + " " + end.id, angle: gpa, crossing: tch,
      elevation: ground(landing.threshold.lat, landing.threshold.lon) });
    const b = landing.bearing * DEG, target = localFrame(landing.threshold.lat, landing.threshold.lon, 0)
      .toGeodetic(TARGET_FT * FT * Math.cos(b), TARGET_FT * FT * Math.sin(b));
    landing.targetElevation = ground(...target);
    // On final, `metres` before the threshold on the glide path. The Cessna's carries what an established start is solved
    // from (reset; spawn-trim.js): the same point from `back` metres further out and `up` metres above the glide path.
    const path = { end, other, metres: FINAL.distance, tch, angle: gpa };
    finalPlace = (metres) => {
      const place = finalApproach(end, other, metres, tch, gpa, FINAL.speed, ground);
      if (runtime.vehicle === "sr71") return place;
      const placeAt = approachPlacement({ ...path, metres }, ground);
      return { ...place, approach: { placeAt, angle: gpa } };
    };
    PLACES = {
      runway: { lat: end.lat, lon: end.lon, heading: end.true_heading },
      final: finalPlace(FINAL.distance),
    };
    const station = APPROACHES.find(a => a.runway === landing.name);
    const practice = runtime.vehicle === "c172" && !scene.tools?.mission && !/[#&]c=/.test(location.hash);
    if (practice) {
      PLACES.downwind = PLACES.power180 = { downwind: true };
      if (station) {
        const instrument = { ...path, ...station.path, metres: 5.5 * 1852 };
        PLACES.ils = { approach: { placeAt: approachPlacement(instrument, ground), angle: instrument.angle, path: instrument } };
      }
    }
    if (runtime.vehicle === "sr71") {
      // The continental base's coarse physics tile (world/conus/manifest.json physics, bake/conus.py): ground under the
      // SR-71 anywhere in the conterminous US, consulted where the region's tile does not reach (core: tile, else coarse
      // tile, else level). Without it (a copy without the base) the chain is tile, else level, as before.
      try { core.setCoarseTile(await loadCoarsePhysics("world/conus/", bytes, json)); }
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
    }
    // The scene is built in the local frame of the runway threshold, on the ground.
    if (wxReady) wxFlight = await wxReady;
    // Only trial runs happen off-thread. The live core still flies and records
    // the entire settle. If preparation fails, reset() solves it locally.
    const initialScenario = scenarioId;
    const initialPlace = PLACES[scene.start];
    const solve = (initialPlace?.approach || initialPlace?.downwind) && practice
      ? prepareAsset("approach", { wasm, tileBytes: world.tileBytes, country: land?.same, scenario: scenarioText(initialScenario),
        path: initialPlace.approach?.path ?? path, downwind: initialPlace.downwind ? landing : null }) : null;
    const anchor = { lat: end.lat, lon: end.lon, elevation: ground(end.lat, end.lon) };
    window.gradsimBoot?.working("cockpit");
    // The renderer (lab/hero/renderer.js). It takes the scene canvas only once everything else of it has started.
    startRecorder();
    window.gradsimBoot?.working("buildings");
    const [hero, surface, veg] = await drawing, vegetationModule = !!veg;
    const sceneryModules = [{ name: "surface", prepare: surface.prepareWorld, create: surface.worldModule }];
    if (veg) sceneryModules.push({ name: "vegetation", prepare: veg.prepareVegetation, create: veg.createVegetation });
    // The page's own count of GPU work (sim.count(), budget_check.py), on before the device exists.
    if (params.has("count") || params.has("bench")) gpuCounts = (await import("./lab/hero/gate-hooks.js")).installGpuCounters();
    renderer = await hero.createHeroRenderer(sceneCanvas, {
      base: new URL(worldBase, location.href).href, root: new URL("world/", location.href).href, strict: true, aircraft: VISUAL, prepared,
      page: { world, anchor, wind: sceneryWind(sr71 ? "" : scenarioText(initialScenario)).surface, controlGlass: device === "desktop" ? () => !capturing && hands === "keys" : null },
      begin: land ? history_.spot(location.hash) ?? { lat: scene.lat ?? end.lat, lon: scene.lon ?? end.lon } : null,
      country: land ? { ...COUNTRY, index: land.file, base: new URL(COUNTRY.base, location.href).href } : null,
      sceneryModules, vegetationModule, recorder: meter, late: params.get("late") !== "0",   // ?late=0: no picture until all of it is ready
      clouds: { weather: "scattered", quality: { tier: "high" } },
      status: phase => {
        if (phase === "scenery") window.gradsimBoot?.mark("buildings");
        if (phase === "aircraft") window.gradsimBoot?.mark("cockpit");
      },
    });
    renderer.setSky(heroSky(wxFlight?.record, airport.elevation_ft * FT));
    // The renderer's programs compile in the driver while the page waits here, not in its first frames (gfx/gl.js).
    // Each its own task (scheduler.yield, where there is one): what the first view draws, and the audio context
    // (sound.js prepare: a key's handler no longer makes it), while the driver compiles.
    await globalThis.scheduler?.yield?.();
    // A paused first frame may be redrawn repeatedly without another camera
    // update. Finish the selected model before taking that first snapshot.
    if (!await renderer.loadAircraft(VISUAL)) throw new Error("Could not load " + VISUAL);
    await globalThis.scheduler?.yield?.();
    window.gradsimBoot?.mark("cockpit");
    sound.prepare();
    performance.mark("sim:warm0"); await renderer.warm?.(); performance.mark("sim:warm1");
    if (params.get("gpuTrace") === "live" && location.hostname === "127.0.0.1") {
      const { startLiveTrace } = await import("./gfx/live-trace.js");
      liveTrace = startLiveTrace("WebGPU");
    }
    const chosen = !!params.get("quality") || params.get("governor") === "0";
    if (device !== "desktop" && !chosen) { governor = createGovernor(renderer.tier()); govStep = governor.step(); }
    if (params.get("pace") !== "0" && (!navigator.webdriver || params.get("governor") === "1" || params.get("pace") === "1")) {
      const density = Math.min(devicePixelRatio || 1, 2);
      const auto = device === "desktop" && renderer.tier() !== "low" && !chosen && params.get("pace") !== "1";
      pacing = createPacer({ tier: renderer.tier(), pixels: sceneCanvas.clientWidth * sceneCanvas.clientHeight * density * density,
        startNative: true, refresh, quality: auto ? "auto" : "fixed",
        // ?hz=120: the pacer gives up resolution to hold 120 as it does to hold 60. ?burn=1: it steps down on a fast burn
        // of the error budget (gfx/slo.js) in place of its count of bad seconds: under trial, off by default.
        ...(targetHz === 120 ? { holdHz: 100 } : {}), burn: params.get("burn") === "1" && meter ? () => meter.slo.firing(meter.slo.S.windows[0]) : null,
        spend: governor ? () => { const g = governor.state; return g.enabled && g.index < governor.steps.length - 1; } : null });
      if (auto) paceStep = pacing.step();
    }
    startGpuTimer();
    setTier(renderer.tier(), false);
    setReport(reportOn);
    if (meter && params.has("plant") && location.hostname === "127.0.0.1") await plant(params.get("plant"));
    if (meter && params.get("otlp") === "1" && location.hostname === "127.0.0.1") (await import("./gfx/otlp.js")).postOtlp(meter, { memory: pageMemory, resource: { "gradsim.renderer": "webgpu", "gradsim.vehicle": VISUAL } });
    if (params.get("budget") === "1" || params.get("split") === "sample") setBudgetView(params.get("budget") === "1");
    setRunwayLights(runwayLights, false);

    // The heading indicator is magnetic with the airport's NASR variation; without one it is labelled true.
    panelCfg = panelConfig(airport.magnetic_variation, panelCfg.hundredths);
    // Layers the link switches (`hide`, `show`), against the renderer's defaults; the menu's toggles are written back the same way.
    const known = (id) => renderer.layerNamed(id);   // a link saved with the old renderer's name for a layer
    layerDefault = Object.fromEntries(flightLayers().map((l) => [l.id, l.on]));
    const noLayer = [...(scene.hide ?? []), ...(scene.show ?? [])].filter((id) => !(known(id) in layerDefault));
    for (const id of scene.hide ?? []) if (known(id) in layerDefault) setFlightLayer(known(id), false);
    for (const id of scene.show ?? []) if (known(id) in layerDefault) setFlightLayer(known(id), true);
    relayout();
    sky = createSky(world.ephemerisBytes, world.manifest.ephemeris);
    window.gradsimBoot?.working("buildings");
    window.gradsimBoot?.working("imagery");
    window.gradsimBoot?.watch(() => renderer.unsettled());
    where = initialPlace ? scene.start : "runway";
    if (!sr71 && (flightScene.tools?.mission || /[#&]c=/.test(location.hash))) checkride = createCheckride({
      core, logText: () => sealed(), pause: (on) => setPaused(on, true), openBrief,
      secondCore: async () => { const c = await loadCore(await bytes("sim.wasm")); c.setTerrainTile(world.tileBytes); return c; },
      restart: () => { reset(); noteFlight(); checkride.briefing(); },
      // The debrief's replay: the flight from its nearest saved state at or before `tick`, paused there.
      replayAt: (text, tick, checkpoints = []) => {
        const log = parseLog(text);
        replay = new Replay(core, log); mode = "replay"; acc = 0; showMsg("");
        const from = checkpoints.filter((c) => c.tick <= tick).at(-1);
        if (from) { try { core.loadState(from.blob); } catch { replay = new Replay(core, log); } }
        replay.advance(Math.max(0, tick - core.get("tick")));
        panelNow = null; useCoreAnchor(log.place);
        setPaused(true, true);
      },
    }, { missionId: flightScene.tools?.mission ?? null, hash: location.hash });
    const established = await solve;
    if (established) initialPlace.established = { ...established, scenario: initialScenario };
    // The SR-71 flies with its stability system from the first tick, and a link may have the autopilot on. Otherwise programs come
    // aboard behind the first picture, which doesn't wait for them.
    const atOnce = !!(sr71 || scene.state);
    // A link from when a program was the Cessna's autopilot goes on with it, and so does one whose core has no autopilot the page can work.
    const then = !sr71 && scene.state?.ok ? decodeState(scene.state.text) : null, auto = then?.ok && then.state.page.vehicle.length % 6 === 3 ? then.state.page.vehicle.slice(-3) : [];
    if (atOnce) await boardPrograms(!!then && (!hasCruise() || auto[0] === 1));
    performance.mark("sim:spawn-start");
    reset();
    performance.mark("sim:spawn-ready");
    if (scene.lat != null) {
      const g = groundAt(scene.lat, scene.lon);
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
    if (scene.time) { timeTouched = true; timeName = "set"; skyShift = (Date.parse(scene.time) - epoch.getTime()) / 3600000; }
    if (scene.view) setView(scene.view);
    // A link to an instant (`#s=`): continue from it, paused, or say why not and stay on the query's start.
    const restored = scene.state ? restoreState(scene.state) : false;
    if (restored && land) await land.around(core.get("lat") / DEG, core.get("lon") / DEG).catch(() => {});   // the flight stands anywhere in the country
    // Too long for the link: this device may have how the flight got here. Then it is the whole flight again, Replay and Log too.
    if (restored && !stateNote) {
      const last = history_.last(core.get("tick"), core.fingerprint()), log = await history_.find(core.get("tick"), core.fingerprint()).catch(() => null);
      if (log) { Object.assign(recorder, log); forked = false; }
      resumeKept(last);
    }
    opened = true;
    noteFlight();
    if (sr71) setInstruments(false);
    // The Flight sheet, over the flight it describes. A state link shows its instant, or its refusal, instead.
    // The tab says what is flown and where, not the default place.
    document.title = `${sr71 ? "SR-71A" : "Cessna 172"}: ${airport.name}`;
    $("sysBtn").hidden = !runtime.aircraft.systems;
    const exercise = { ils: "Established on the final segment, with NAV 1 tuned. Fly by hand, or use the autopilot for heading and height. It does not capture the beam.",
      power180: "Abeam the target, 1,000 ft up, 85 KIAS, flaps up. Power starts at idle, and stays yours.",
      downwind: "Abeam the target, 1,000 ft up, 85 KIAS, flaps up. Fly a touch-and-go and carry on round." }[where];
    if (checkride && (checkride.verifyHash() || checkride.briefing())) { /* the checkride's own sheet */ }
    else if (!scene.state) openFlight(exercise);
    if (!briefShown) before(false);
    if (!briefShown) showNotice(hands === "touch" ? { below: $("quick") } : { above: $("thumbs") });   // a link to an instant, or a checkride's own sheet, has no briefing
    if (stateNote) showMsg(stateNote.text);
    else if (elsewhere) showMsg(elsewhere);
    else if (again) showGraphicsMsg(again);
    else if (noLayer.length) showMsg(`This place has no layer “${noLayer.join("”, “")}”. The rest of the link was opened.`);
    else setTimeout(() => { if (mode === "live" && core.get("status") === 0) showMsg(""); }, 7000);
    // The first picture: the airport, the land, the sky and the aircraft, and a flight from the runway can begin. Everything else comes in
    // behind it, a part at a time; checks and measurements (window.sim, sim:ready) begin once it is all there. A page a script drives
    // waits at its first tick for that, as it gets no briefing (holdForBrief), so that a check finds the flight where it starts.
    if (renderer.finish) {
      const s = core.snapshot();
      arriving = true; waiting = !!navigator.webdriver || (!(s.contacts > 0) && s.agl < LOW);
      last = performance.now();
      ensureFrame(); await nextFrame(); await firstPicture();
      await nextFrame();   // the flight's first tick, before anything else is asked for
      if (!atOnce) await boardPrograms();
      // While nothing is flown (the briefing, a pause) a part may take its time; in flight its work is cut so that a frame keeps its rate.
      await renderer.finish(nextFrame, { slice: () => (paused || waiting ? 24 : 5) });
      arriving = waiting = false; settleUntil = performance.now() + 60000; forget();
      if (saidWaiting) showMsg("");
    } else if (!atOnce) await boardPrograms();
    // For automated checks: the same objects the page flies with.
    window.sim = {
      /** The programs aboard (programs/page.js): programs.load(bytes, name), programs.host.engage(program), programs.airspace. */
      programs,
      /** The airplane's own autopilot as the Systems sheet has it (cruise.js), how many times as fast time runs, and the field the flight goes to. */
      cruise: () => ({ ...cruise }), rate: () => rate, going: () => going,
      /** What the Q key does; and what the autopilot among the programs is doing (the SR-71's, a visitor's own, the heading hold). */
      autopilot: () => toggleAutopilot(), unsettled: () => renderer.unsettled(), ap: () => { const p = programs?.own() ?? null; return { loaded: p !== null, on: ap.on, calls: p?.calls ?? 0, ms: p?.ms ?? 0, heading: ap.heading, pitch: ap.pitch }; },
      sr71: () => sr71?.state() ?? null,
      /** The address of this instant, written now (Copy link without the clipboard), and what became of the state this page was opened with. */
      link: () => { noteFlight(true); return location.href; }, linkLog: () => ({ carried: linkLog, rows: recorder.count }),
      state: () => ({ carried: !!scene.state, restored, forked, refused: restored ? null : stateNote, note: stateNote, core: { how: coreChoice.how, build: core.build, wanted: coreChoice.wanted, why: coreChoice.why } }),
      core, input, capture, ground: () => land, log: () => sealed(), mode: () => mode, replay: () => startReplay(), message: () => $("msg").textContent,
      /**
       * The pilot's controls for the last frame: the keyboard's virtual yoke; what was flown (the wire's values: -1..1
       * and 0..1, flaps in degrees); the auto-rudder (on, its own rudder, whether it has a runway's centreline); the
       * parking brake; the device in hand ("keyboard", "mouse", "touch", "gamepad"); the stall warning; the mouse yoke.
       */
      controls: () => ({ yoke: { ...pilot.yoke }, flown: flownNow(), assist: { on: assistIsOn(), rudder: pilot.assistRudder, line: pilot.line },
        parkingBrake: parking, device: deviceNow(), stall: pilot.horn, mouseYoke: { on: mouse.want, locked: mouse.locked } }),
      /** Switch the auto-rudder for this page load only (nothing is stored); returns its state. */
      assist: (on) => {
        if (typeof on === "boolean") { assistSet.session = on; assistSay = ++assistSeq; paintBrake(); ensureFrame(); }
        return { on: assistIsOn(), rudder: pilot.assistRudder, line: pilot.line };
      },
      /** What the pilot feels (feel.js, sound.js), for checks: the head's offsets, the chase camera's, the result card, the sound's levels and events, the settings. */
      feel: () => ({ head: { ...feel.head.out }, chase: view.chase ? { ...view.chase } : null, card: feel.card, touchdowns: feel.touchdowns ?? 0, bounces: feel.bounces, motion: feel.motion, paved: feel.paved,
        sound: sound.levels(), events: sound.events(), volume: sound.volume(), muted: sound.mute() }),
      motion: (m) => { if (m !== undefined) setMotion(m); return feel.motion; }, sound,
      /** The keys' attitude hold (pilot.js stepKeyHold): switch it for this page load only (nothing is stored); returns its state. */
      keyHold: (on) => {
        if (typeof on === "boolean") { holdSet.session = on; paintBrake(); ensureFrame(); }
        return { on: keyHoldIsOn(), flying: !!pilot.hold, pitch: keyHold.p.target, roll: keyHold.r.target };
      },
      /** The key help: its content (keys.js helpGroups for this aircraft), and open or close the sheet. */
      /** The hold keys the flight has down as of its last tick, and those heard but not yet flown: for a script that presses keys. */
      held: () => ({ flown: [...keys], heard: [...pressed] }),
      keys: () => helpGroups(runtime.vehicle), help: (open) => { openHelp(open); return helpOpen(); },
      /** The nav radio: its state, and mode/step/obs/directTo. */
      radio,
      /** Aim the view: setView(mode) and a look yaw (right positive) and pitch, degrees, for checks. */
      look: (mode, yaw = 0, pitch = 0) => { setView(mode); view.yaw = yaw * Math.PI / 180; view.pitch = pitch * Math.PI / 180; },
      scene: (on) => { sceneOn = on; ensureFrame(); }, shiftHours: (h) => { skyShift = h; renderer.snap(); ensureFrame(); }, sky: () => skyAt(core.snapshot()),
      /** Start again on the runway ("runway") or on final approach ("final"). */
      start: (kind, metres) => {
        if (!PLACES[kind]) throw new Error("no start " + kind);
        if (kind === "final") PLACES.final = finalPlace(metres ?? FINAL.distance);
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
        renderer.snap();
        if (used !== want) showMsg("Outside the ephemeris (" + sky.from.toISOString().slice(0, 10) + " to " + sky.to.toISOString().slice(0, 10) + ").\nShowing the nearest covered instant.");
        ensureFrame();
      },
      layers: () => flightLayers(), layer: (id, on) => { setFlightLayer(id, on); paintPrograms(); ensureFrame(); noteFlight(); },
      /** Graphics quality tier ("low", "medium", "high"), and the frame-time statistics shown by the readout. */
      tier: (name) => { if (name) setTier(name); return renderer.tier(); }, frameTimes: () => frameClock.stats(), fps: (on) => setFps(on),
      /** The recorder (gfx/recorder.js; null with ?rec=0): features(), slo.state(), overruns(), rows(), gpuRows(), blocks(), cost(); `memory`: the page's heap and wasm bytes; `budget(on)`: the live view. */
      meter, memory: pageMemory, otlp: async () => meter && (await import("./gfx/otlp.js")).exportOtlp(meter, { timeOrigin: performance.timeOrigin, memory: pageMemory() }), budget: (on = true) => setBudgetView(on),
      /** The device class the page detected and the frame-rate governor's state (null when it is off). */
      device: () => device, governor: () => { const g = governor ?? pacing; return g && { ...g.state, steps: g.steps.length }; },
      /** The frame pacer's state (gfx/pacer.js: the display's refresh, the rate held, the scale, the last measured frame cost) and the GPU timer's; null when there is none. */
      pacing: () => pacing && { ...pacing.state, label: pacing.label(), gpu: gpuTimer?.stats() ?? null },
      /** For measuring: hold `divisor` refreshes per frame and scale step `index` and stop the pacer deciding. */
      pace: (divisor, index) => { if (!pacing) return null; const step = pacing.hold(divisor, index); if (!governor) applyPace(step); return { ...pacing.state }; },
      /**
       * The presented frames since the log was last emptied (`frameLog(true)` empties it): per frame its timestamp, the
       * ticks flown, `alpha` (where between the last two ticks it was drawn), the view's eye and forward axis in the
       * scene's frame, the stick flown and the frame's main-thread ms. `first`: the count of the first frame in it.
       */
      frameLog: (empty) => {
        if (empty) { flogFrom = frameCount; return null; }
        const from = Math.max(flogFrom, frameCount - FLOG), out = { first: from };
        for (const k of FLOG_FIELDS) { out[k] = []; for (let n = from; n < frameCount; n++) out[k].push(flog[k][n & (FLOG - 1)]); }
        return out;
      },
      frameCount: () => frameCount, shown: () => shown, present: (how) => { if (PRESENT.includes(how)) present = how; return present; },
      /** The runway's lights by day: set them on or off for this page load (nothing is stored); returns the setting. */
      runwayLights: (on) => (on === undefined ? runwayLights : setRunwayLights(on, false)),
      /** The annunciator's active keys (hud-status.js), for checks. */
      annunciations: () => alerts.active(), annunciationsShown: () => lastShown,
      /** Hold the scene at `scale` of the tier's resolution (1: full, for captures; the pacer's nearest step) and stop pacing; returns the scale drawn. */
      renderScale: (scale) => {
        if (scale !== undefined) { pacing ??= createPacer({ tier: renderer.tier(), enabled: false }); governor?.disable(); govStep = null; paceStep = pacing.pin(scale); setTier(renderer.tier(), false); }
        return renderer.sceneSize().factor;
      },
      /** For captures (headless timing means nothing): put the governor on rung `i` of its ladder and hold it there. */
      governStep: (i) => { if (!governor) governor = createGovernor(renderer.tier()); governor.force(i); govStep = governor.step(); setTier(govStep.tier, false); governor.disable(); return { ...govStep }; },
      inspect: (id) => renderer.inspect(id), debug: (id, what) => renderer.debug(id, what), tonemap: (id) => renderer.setTonemap(id),
      /** The last frame's main-thread work by part (ms) and the streaming counters; the readout's worst frame. */
      timing: () => ({ ...work, ...renderer.timing(), ...renderer.counters() }), worstFrame: () => profile.worst(),
      /** The pilot's height and seat-to-eye height in cm ({ height, sitting }; null: not said); returns them with the seat they give. */
      pilot: (v) => { if (v) for (const what of ["height", "sitting"]) if (what in v) setPilot(what, v[what] ?? ""); return { ...pilotEye(pilotSet.height, pilotSet.sitting), ...pilotSet }; },
      /** The view: { mode: "cockpit" | "chase", yaw, pitch (radians), distance, height (m) }; returns the current one. */
      camera: (v) => { if (v) { Object.assign(view, v); view.pinned = v.yaw !== undefined || v.pitch !== undefined; if (v.mode) setView(v.mode); else relayout(); ensureFrame(); } return { ...view }; },
      /** The fraction of the viewport that shows the world (not the airframe), from the last frame's aircraft pass. */
      coverage: () => renderer.inspect("aircraft").worldFraction ?? 1,
      /** Check sight lines through the installed C172 mesh at both device detail levels. */
      facesClear: checkCockpitSight,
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
      readings: () => readings, layout: () => layout, hands: () => hands, panelStats: () => ({ ...panel.stats, paintPanelMs: cost.panelMs, paintFrames: cost.frames }),
      resetStats: () => { Object.assign(panel.stats, { frames: 0, redrawn: 0, ms: 0, worstMs: 0 }); cost.panelMs = 0; cost.frames = 0; },
      /** The PAPI's units as the scene drew them in the last frame (lab/hero/gate-hooks.js: colour, cd, distance, CSS x and y). */
      papi: () => renderer.inspect("lights").papiUnits, instruments: (on) => { setInstruments(on); ensureFrame(); }, setting: (hundredths) => setSetting(hundredths),
      localSetting: () => localSetting(), pause: (on) => setPaused(on), paused: () => paused, menu: (open) => openMenu(open),
      config: () => ({ ...panelCfg }),
      /** The airframe drawn and its stand-in state for effects the physics does not have yet (aircraft/sr71.js readSr71). */
      visual: () => VISUAL,
      /** Runway wetness, 0 dry to 1 soaked. Omit the argument to read it. */
      wet: (w) => (w === undefined ? renderer.wet() : (renderer.wet(w), ensureFrame(), renderer.wet())),
      /** One frame drawn now with the page's own counts (?count=1 or ?bench=1): draw calls, vertices, GPU memory by kind. */
      /** The checkride (checkride/page.js), when the page has one. */
      checkride: () => checkride,
      count: () => { const c = gpuCounts; if (!c) return null; const was = sceneOn; sceneOn = true; c.beginFrame(); paint(); sceneOn = was; return { ...c.frame, memory: c.memory() }; },
      /** What draws the scene: always "hero" (lab/hero). Kept for the checks and the telemetry that ask. */
      renderer: () => "hero", lightSeen: () => renderer.lightSeen?.() ?? "",
      /** The GPU's family as WebGPU names it ({ vendor, architecture }: "apple", "metal-3"). */
      adapter: () => ({ vendor: renderer.gpu?.info?.vendor ?? "", architecture: renderer.gpu?.info?.architecture ?? "", maxTexture: renderer.gpu?.adapter?.limits.maxTextureDimension2D, max3d: renderer.gpu?.adapter?.limits.maxTextureDimension3D }),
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
    if (params.get("pilot") === "dual" && !checkride) enableDeck();
    performance.mark("sim:ready");
    if (!renderer.finish) last = performance.now();   // the first frame: the flight's time begins here (else at the first picture, above)
    if (params.get("bench")) startBench(); else ensureFrame();
  } catch (err) {
    showMsg("Could not start.\n" + err);
    document.getElementById("boot")?.classList.add("is-done");
    dispatchEvent(new CustomEvent("sim:fatal", { detail: err }));
  }
}
