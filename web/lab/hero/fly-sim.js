// The hero prototype's pilot: the keyboard (and an approach autopilot) on the real core, one tick at a time. Pure: no
// DOM, no GPU; runs in node (see fly.js for the browser's side: keys, cameras, the HUD line and frame pacing).
//
// REUSED VERBATIM from the flight page (imported, unchanged): the key table (keys.js heldValues), held keys in the
// flight's own time (keytime.js), the virtual yoke and the auto-rudder (pilot.js stepYoke, stepAssist, groundLine,
// ballOf), the yoke's reference speed, the trim keys and the runways for the auto-rudder (web/fly.js qRefFor,
// stepTrimKey, trimTap, runwayList, localRunways), the wire's quantisation (sim-host.js quantise) and core.step(1, wire).
// RE-IMPLEMENTED here, because flight-page.js is a page (DOM, storage, the old renderer) and cannot be imported: its
// readInput (the order in which those are combined into the thirteen C172 controls) and flyRun (one tick: keys as of
// that tick, the pilot's laws stepped by one tick, that tick flown). Left out: gamepad, touch, the mouse yoke, the
// Tape autopilot, the recorder and replay.
import { heldValues } from "../../keys.js";
import { createYoke, stepYoke, YOKES, createAssist, stepAssist, groundLine, ballOf, ASSIST } from "../../pilot.js";
import { qRefFor, createTrimKey, stepTrimKey, trimTap, runwayList, localRunways } from "../../fly.js";
import { quantise } from "../../sim-host.js";
import { localFrame } from "../../world.js";
import { APPROACH } from "../../spawn-trim.js";
import { readPanel, panelState, panelConfig } from "../../instruments.js";
import { GEAR_BODY } from "../../aircraft/c172-geometry.js";
import { surfaceAngles } from "./data/aircraft.js";

const D = Math.PI / 180, KT = 0.514444;
const lim = (v, a = 1) => Math.max(-a, Math.min(a, v));
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const MAGS = ["both", "left", "right", "off"], FUELS = ["both", "left", "right", "off"];
const nextOf = (list, v) => list[(list.indexOf(v) + 1) % list.length];

/**
 * The flare and roll-out the approach autopilot adds to createFlight's "path" hold (which flies the glide path into the
 * runway). CHOSEN here on the core (node, HPN 16, calm): below `height` metres of wheel height the throttle closes at
 * `close` per second and the pitch asked for rises towards `pitch` as the height goes; on the ground the yoke is eased
 * to `groundYoke`, the brakes go to `brake` below `brakeBelow` m/s, and the page's auto-rudder holds the centreline.
 */
export const FLARE = { height: 6, pitch: 6.5 * D, close: 0.25, groundYoke: 0.25, brake: 0.6, brakeBelow: 28 };

/**
 * `flight`: data/aircraft.js createFlight's answer, at its t = 0 (nothing stepped yet). Returns the pilot:
 *   input, cab            the levers and switches as held (as flight-page.js has them)
 *   tick(down)            fly ONE tick with the set of key codes `down`; false when nothing was flown (flight over)
 *   press(act, arg)       a key that acts once: "flaps" (+1 / -1), "parkingBrake", "assist", "magnetos", "fuel", "carbHeat"
 *   trimTap(dir)          the tap of a trim key going down
 *   reset()               back to the established start (the core's own saved state at t = 0)
 *   auto                  { on, phase }: the approach autopilot; engage(on)
 *   state()               createFlight().state() with what this pilot flew: surfaces, levers, propeller, instruments
 *   events                { touchdown, stopped }: filled in as they happen (see `note`)
 */
export function createFlySim(flight) {
  const core = flight.core, hz = core.schema.tick_hz, dt = 1 / hz, rw = flight.runway;
  const tick0 = core.get("tick");
  const pos = (list, name) => Math.max(0, (core.schema[list] ?? []).indexOf(name));
  const qRef = qRefFor("c172"), runways = runwayList(flight.world.manifest);
  const thr = rw.end.displaced_threshold ?? rw.end, bearing = rw.bearingDeg * D, thrFrame = localFrame(thr.lat, thr.lon, 0);
  const airport = (flight.world.manifest.airports ?? []).find((a) => a.id === rw.airport);
  const cfg = panelConfig(airport?.magnetic_variation ?? null);
  // The start, to come back to: the core's own state (sim-host.js saveState; loaded after an init at the same place).
  const start = { blob: core.saveState ? (() => { try { return core.saveState(); } catch { return null; } })() : null, pitch: core.get("pitch"),
    trim: flight.established.trim, throttle: flight.established.throttle, flaps: flight.established.flaps };

  const input = { pitch: 0, roll: 0, rudder: 0, trim: start.trim, throttle: start.throttle, brakeLeft: 0, brakeRight: 0 };
  const cab = { flaps: start.flaps, mixture: 1, heat: 0, mags: "both", fuel: "both" };
  const sim = { input, cab, core, hz, assistOn: true, parking: false, wire: null, events: { touchdown: null, stopped: null }, auto: { on: false, phase: "off" } };
  let yoke, assist, trimKey, propAngle = 0, panel = null, readings = null, ap, wasGround;
  function rest() {
    yoke = createYoke(); assist = createAssist(); trimKey = createTrimKey(); panel = null; sim.wire = null;
    Object.assign(input, { pitch: 0, roll: 0, rudder: 0, trim: start.trim, throttle: start.throttle, brakeLeft: 0, brakeRight: 0 });
    Object.assign(cab, { flaps: start.flaps, mixture: 1, heat: 0, mags: "both", fuel: "both" });
    sim.parking = false; sim.events.touchdown = sim.events.stopped = null;
    ap = { until: 0, before: null, pitch: 0, roll: 0, rudder: 0, flare: false };
    wasGround = core.get("contacts") > 0;
    read();
  }
  function read() { const s = core.snapshot(); ({ readings, state: panel } = readPanel(s, panel ?? panelState(s), cfg, hz)); return s; }
  rest();

  /** Where the aircraft is about the landing threshold: metres past it along the runway, and right of the centreline. */
  function onRunway(latRad, lonRad) {
    const [n, e] = thrFrame.toNed(latRad / D, lonRad / D, 0);
    return { along: n * Math.cos(bearing) + e * Math.sin(bearing), right: e * Math.cos(bearing) - n * Math.sin(bearing) };
  }

  // ---- The approach autopilot: createFlight's "path" hold (the same law and gains, spawn-trim.js APPROACH, decided
  // ten times a second), re-stated here because createFlight keeps its own inside a closure with the hold fixed at
  // load; plus FLARE. The pitch it holds is the attitude the established start ended its settle with.
  function decide(onGround) {
    const x = core.snapshot(), k = APPROACH.gains, t = APPROACH.every / hz, b = ap.before;
    const { along, right } = onRunway(x.lat, x.lon), wheels = x.agl - GEAR_BODY.main[2];
    const pitchRate = b ? (x.pitch - b.pitch) / t : 0, rollRate = b ? (x.roll - b.roll) / t : 0;
    ap.before = x;
    if (onGround) {
      sim.auto.phase = "rollout";
      ap.pitch = lim(ap.pitch + (FLARE.groundYoke - ap.pitch) * 0.2); ap.roll = 0;
      return;
    }
    let pitchWant = start.pitch, headingWant = bearing;
    if (-along > 30) pitchWant -= lim(Math.atan2(x.altitude - rw.elevation - rw.thresholdCrossingHeight, -along) - rw.glidePathDeg * D, 3 * D);
    headingWant -= lim(Math.atan2(right, 400), 12 * D);
    if (wheels < FLARE.height) ap.flare = true;
    if (ap.flare) pitchWant = Math.max(pitchWant, start.pitch + (FLARE.pitch - start.pitch) * lim(1 - wheels / FLARE.height));
    sim.auto.phase = ap.flare ? "flare" : "path";
    ap.pitch = lim(k.pitch * (pitchWant - x.pitch) - k.pitchRate * pitchRate);
    if (!ap.flare) input.trim = lim(input.trim + k.trim * ap.pitch * t);
    ap.rudder = lim(ap.rudder + k.slip * x.beta * t);
    ap.roll = lim(k.roll * (lim(k.heading * wrap(headingWant - x.heading), k.bank) - x.roll) - k.rollRate * rollRate);
  }

  /** Fly one tick with the key codes `down` (a Set or array). */
  function tick(down) {
    if (core.get("status") !== 0) return false;
    const onGround = core.get("contacts") > 0, held = heldValues(down, "c172"), q = core.get("impact_pressure");
    // flight-page.js readInput, the keyboard's part.
    stepYoke(yoke, { pitch: held.pitch, roll: held.roll, rudder: lim(held.rudder) }, dt, q, qRef, YOKES.c172);
    input.pitch = lim(yoke.pitch); input.roll = lim(yoke.roll);
    const feet = lim(yoke.rudder), auto = sim.auto.on;
    let rudder = feet;
    if (sim.assistOn && (!auto || onGround)) {
      const line = onGround ? groundLine(localRunways(runways, core.get("lat"), core.get("lon")), [0, 0], core.get("heading")) : null;
      rudder = stepAssist(assist, { onGround, heading: core.get("heading"), yawRate: core.get("yaw_rate"), groundSpeed: core.get("ground_speed"), ball: ballOf(core.get("specific_force_y")) }, line, feet, dt);
    } else { assist.wasGround = onGround; assist.hold = null; assist.rudder = 0; }
    if (held.throttle) input.throttle = Math.min(1, Math.max(0, input.throttle + dt * 0.6 * held.throttle));
    const wheel = stepTrimKey(trimKey, lim(held.trim), dt);
    if (wheel) input.trim = lim(input.trim + wheel);
    const both = sim.parking ? 1 : 0;
    input.brakeLeft = Math.max(both, held.brakeLeft); input.brakeRight = Math.max(both, held.brakeRight);
    if (held.mixture) cab.mixture = Math.min(1, Math.max(0, cab.mixture + dt * 0.25 * held.mixture));
    let pitch = input.pitch, roll = input.roll;
    if (auto) {
      // The autopilot has the yoke (the pilot's own is added, to nudge it), the throttle in the flare and the brakes after.
      if (ap.until <= 0) { decide(onGround); ap.until = APPROACH.every; }
      ap.until--;
      pitch = lim(ap.pitch + input.pitch); roll = lim(ap.roll + input.roll);
      if (!onGround) rudder = Math.abs(feet) > ASSIST.takeover ? feet : ap.rudder;
      if (ap.flare || onGround) input.throttle = Math.max(0, input.throttle - FLARE.close * dt);
      if (onGround && core.get("ground_speed") < FLARE.brakeBelow) { input.brakeLeft = Math.max(input.brakeLeft, FLARE.brake); input.brakeRight = Math.max(input.brakeRight, FLARE.brake); }
    }
    input.rudder = rudder;
    const analog = [pitch, roll, rudder, input.trim, input.throttle, input.brakeLeft, input.brakeRight, cab.flaps, cab.mixture, cab.heat,
      pos("magneto_positions", held.starter > 0 ? "start" : cab.mags), pos("fuel_positions", cab.fuel), cfg.hundredths];
    const wire = sim.wire = quantise(core, analog);
    const rpm0 = core.get("engine_rpm"), sink = core.get("vertical_speed");
    core.step(1, wire);
    propAngle = (propAngle + (rpm0 + core.get("engine_rpm")) / 2 * 2 * Math.PI / 60 * dt) % (2 * Math.PI);
    note(sink);
    return true;
  }

  /** Touchdown (the first contact after flight) and the stop after it, as they happen. */
  function note(sinkBefore) {
    const ground = core.get("contacts") > 0, ev = sim.events;
    if (ground && !wasGround && !ev.touchdown) {
      const s = core.snapshot(), p = onRunway(s.lat, s.lon);
      ev.touchdown = { t: (s.tick - tick0) / hz, kias: s.indicated_airspeed / KT, sinkFpm: -sinkBefore / 0.00508, pitchDeg: s.pitch / D,
        pastThresholdM: p.along, rightOfCentrelineM: p.right, onRunway: p.along > 0 && p.along < rw.lengthM && Math.abs(p.right) < rw.widthM / 2 };
    }
    if (ground && ev.touchdown && !ev.stopped && core.get("ground_speed") < 0.2) {
      const s = core.snapshot(), p = onRunway(s.lat, s.lon);
      ev.stopped = { t: (s.tick - tick0) / hz, pastThresholdM: p.along, rightOfCentrelineM: p.right, rollM: p.along - ev.touchdown.pastThresholdM,
        onRunway: p.along > 0 && p.along < rw.lengthM && Math.abs(p.right) < rw.widthM / 2, status: core.statusLabel(s.status) };
    }
    wasGround = ground;
  }

  function reset() {
    // The core's place is the solve's own; its state at t = 0 is the settle's end, saved when this pilot was made.
    core.init(flight.place);
    if (start.blob) core.loadState(start.blob);
    propAngle = 0;
    rest();
    sim.auto.phase = sim.auto.on ? "path" : "off";
    return !!start.blob;
  }

  function state() {
    const s = flight.state(), scale = core.schema.control_scale, w = sim.wire;
    read();
    const c = w ? { pitch: w[0] / scale, roll: w[1] / scale, yaw: w[2] / scale } : { pitch: 0, roll: 0, yaw: 0 }, surf = surfaceAngles(c.pitch, c.roll, c.yaw);
    return { ...s, propAngle, flapNotch: cab.flaps, aileron: surf.aileronR, aileronL: surf.aileronL, aileronR: surf.aileronR, elevator: surf.elevator, rudder: surf.rudder,
      controls: { ...c, trim: input.trim, throttle: input.throttle, flaps: cab.flaps / 3, mixture: cab.mixture, carbHeat: cab.heat, fuel: [2, 1, 3, 0][FUELS.indexOf(cab.fuel)] ?? 2 },
      instruments: readings, brakes: Math.max(input.brakeLeft, input.brakeRight) };
  }

  return Object.assign(sim, {
    tick, reset, state, onRunway,
    trimTap(dir) { input.trim = lim(input.trim + trimTap(dir)); },
    press(act, arg) {
      if (act === "flaps") cab.flaps = Math.max(0, Math.min(3, cab.flaps + arg));
      else if (act === "parkingBrake") sim.parking = !sim.parking;
      else if (act === "assist") sim.assistOn = !sim.assistOn;
      else if (act === "magnetos") cab.mags = nextOf(MAGS, cab.mags);
      else if (act === "fuel") cab.fuel = nextOf(FUELS, cab.fuel);
      else return false;
      return true;
    },
    engage(on) { sim.auto.on = !!on; sim.auto.phase = on ? "path" : "off"; ap = { until: 0, before: null, pitch: 0, roll: 0, rudder: assist.rudder, flare: false }; },
    /** The wheels' lowest points in W (left main, right main, nose), from a state's position and attitude. */
    wheelsW(st) {
      const B = st.bodyToW, P = st.posW;
      return [[GEAR_BODY.main[0], -GEAR_BODY.main[1], GEAR_BODY.main[2]], GEAR_BODY.main, GEAR_BODY.nose].map(([x, y, z]) => {
        const b = [x, -z, y];   // the page's body axes (x forward, y right, z down) to B (x forward, y up, z right)
        return [0, 1, 2].map((i) => P[i] + B[i * 3] * b[0] + B[i * 3 + 1] * b[1] + B[i * 3 + 2] * b[2]);
      });
    },
  });
}
