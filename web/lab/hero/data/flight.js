// A flight on final to the home runway flown by the real core (createFlight), for the hero's lab pages and tools/webgpu, and the Cessna's
// surface angles, which the flight page's renderer draws too. No DOM; runs in node and in a browser.
//
// BODY FRAME B: x forward, y up, z right (to the right wing), metres, right-handed (x cross y = z), its origin at the physics
// model's centre of gravity (the point whose lat, lon and height the core reports). aircraft/c172-geometry.js has x forward,
// y right, z down: B = (x, -z, y) of those.
//
// Sign conventions (radians): aileronL, aileronR, elevator, flapL, flapR: positive = trailing edge DOWN; rudder: positive =
// trailing edge RIGHT; prop: positive = clockwise seen from the cockpit, the way the engine turns it.
import { toW } from "./frame.js";
import { EYE } from "../../../aircraft/c172-geometry.js";
import { readPanel, panelState, panelConfig, readSystems } from "../../../instruments.js";
import { loadCore, quantise } from "../../../sim-host.js";
import { parseTile, runwayEnd, finalApproach, bearingAndDistance, localFrame, relate } from "../../../world.js";
import { establishFinal, flySettle, APPROACH } from "../../../spawn-trim.js";
import { createAssist, stepAssist, ballOf } from "../../../pilot.js";

const D = Math.PI / 180, KT = 0.514444, FT = 0.3048;
/** Control travel (radians), TCDS 3A12; flaps 0, 10, 20, 30 degrees. */
const TRAVEL = { elevatorUp: 28 * D, elevatorDown: 23 * D, aileronUp: 20 * D, aileronDown: 15 * D, rudder: 16.17 * D, flap: 30 * D };
const toB = (v) => [v[0], -v[2], v[1]];

/** The manifest and terrain tile of a baked world, as web/world.js loadWorld reads them (hash checked), and nothing else. */
async function loadTerrain(base, fetchBytes, fetchJson) {
  const manifest = await fetchJson(base + "world.json"), entry = manifest.terrain;
  let buffer;
  if (manifest.transport === "base64-json") buffer = Uint8Array.from(atob((await fetchJson(base + entry.file + ".b64.json")).data), (c) => c.charCodeAt(0)).buffer;
  else buffer = await fetchBytes(base + entry.file);
  if (!(buffer instanceof ArrayBuffer)) buffer = buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
  if (globalThis.crypto?.subtle) {
    const hex = [...new Uint8Array(await crypto.subtle.digest("SHA-256", buffer))].map((b) => b.toString(16).padStart(2, "0")).join("");
    if (hex !== entry.sha256) throw new Error(entry.file + " does not match the hash in the world manifest");
  }
  return { manifest, tileBytes: buffer, tile: parseTile(buffer) };
}

/** Surface deflections (radians; see the conventions at the top) from the wire's control positions, by the type's travel. */
export function surfaceAngles(pitch, roll, yaw) {
  const cl = (x) => Math.max(-1, Math.min(1, x)), p = cl(pitch), r = cl(roll);
  return {
    aileronL: r > 0 ? r * TRAVEL.aileronDown : r * TRAVEL.aileronUp,
    aileronR: -(r > 0 ? r * TRAVEL.aileronUp : r * TRAVEL.aileronDown),
    elevator: p > 0 ? -p * TRAVEL.elevatorUp : -p * TRAVEL.elevatorDown,
    rudder: cl(yaw) * TRAVEL.rudder,
  };
}

/**
 * The Cessna on final to the home runway, started the way the flight page starts "on final" (flight-page.js reset:
 * world.js finalApproach on the published glide path, spawn-trim.js establishFinal solving pitch, power and spawn speed
 * with the core itself, then flySettle flying the first twelve seconds: 65 KIAS, flaps 20, trimmed), `opts.distance`
 * metres before the landing threshold (default 3219, two statute miles) when the returned flight begins (t = 0).
 *
 *   wasmUrl: web/sim.wasm.  worldBase: a baked world's directory, with its trailing slash (web/world/).
 *   opts.fetchBytes(url) -> ArrayBuffer, opts.fetchJson(url) -> object: default `fetch`; pass file readers in node.
 *   opts.airport, opts.runway: default "HPN", "16" (the page's START).  opts.scenario: the core's scenario text
 *   (default "": calm, standard).  opts.autoRudder: default true.  opts.world: { manifest, tileBytes, tile } if already loaded.
 *
 *   opts.hold: "hands-off" (default) | "attitude" | "path".
 *
 * What holds the glide path after t = 0. With the default, as on the page with no pilot input: NOTHING. The yoke is
 * centred and the trim, throttle and flap detent the established start solved are held fixed; the only feedback is the
 * page's auto-rudder (pilot.js stepAssist: the ball and its integral to the pedals, at most 0.6 of their travel; on by
 * default on the page for a pilot without pedals). The aircraft is in trim, so it stays on the path for a few seconds
 * and then leaves it in a slow left spiral, which nothing on the page stops but the pilot. MEASURED here (HPN 16, calm,
 * 3219 m out): at 5 s 1.0 m left of the centreline, heading 148.5 (from 149.9), path angle 3.00; at 10 s 9 m left,
 * heading 145; at 30 s 314 m left, banked 20 degrees; on the ground at about 55 s, 2.7 km short. Use it for a few seconds.
 * The approach autopilot of spawn-trim.js flies only the twelve seconds of settle before t = 0. To fly the whole final:
 *   hold "attitude": that same autopilot keeps flying (flySettle's law and APPROACH.gains, ten decisions a second: the
 *     solved pitch attitude held with the elevator, the elevator's force trimmed away, wings levelled towards the
 *     runway's heading, the ball centred with the rudder). MEASURED: within 0.07 degrees of the glide path and 5 m of
 *     the centreline to 1.1 km out, over the threshold 6 m left and 3 m high, 65 KIAS throughout.
 *   hold "path": the same, with the pitch and heading it asks for leaned towards the glide path (a degree of pitch per
 *     degree above it) and the centreline (a point 400 m ahead on it). NOT the page's; CHOSEN here. MEASURED: within
 *     0.8 m of the centreline all the way and 0.06 degrees of the path to 1.1 km.
 * Neither flares: both fly the 3 degree path into the runway (about 1.7 m/s of sink). step() stops advancing once the
 * core's status is no longer "flying" (state().status).
 *
 * state(): { t (s since the established point), tick, status, posW [x, y, z] (frame W, of the CENTRE OF GRAVITY: the
 *   core's lat, lon and ellipsoidal height through frame.js toW; the meshes' origin), bodyToW Float32Array(9) (row-major:
 *   W = bodyToW * B; its columns are the nose, the body's up and the right wing in W), eyeW (the left seat's design eye),
 *   lat, lon (degrees), h (m, ellipsoid), kias, ktas, groundSpeed, verticalSpeed (m/s), agl (m, of the CG), rpm,
 *   propAngle (rad, integrated, 0..2 pi), heading, pitch, roll, alpha, beta (degrees), flaps, flapL, flapR (rad, the
 *   surfaces' own position, which runs to the detent over seconds), flapNotch (0..3), aileron (= aileronR), aileronL,
 *   aileronR, elevator, rudder (rad, from the wire's control positions by the type's travel: the core does not report
 *   surface positions; signs as at the top of this file), controls (for cabinPose), gearCompression: null (the core does
 *   not report strut travel), onGround, instruments (instruments.js readPanel: knots, feet, ft/min, degrees), systems
 *   (readSystems), snapshot (the core's own, radians and SI) }.
 */
export async function createFlight(wasmUrl, worldBase, opts = {}) {
  const fetchBytes = opts.fetchBytes ?? (async (u) => (await fetch(u)).arrayBuffer());
  const fetchJson = opts.fetchJson ?? (async (u) => (await fetch(u)).json());
  const [wasm, world] = await Promise.all([fetchBytes(wasmUrl), opts.world ?? loadTerrain(worldBase, fetchBytes, fetchJson)]);
  const core = await loadCore(wasm);
  core.setTerrainTile(world.tileBytes);
  const scenario = opts.scenario ?? "";
  core.setScenario?.(scenario);
  const { airport, runway: rw, end, other } = runwayEnd(world.manifest, opts.airport ?? "HPN", opts.runway ?? "16");
  const ground = (lat, lon) => world.tile.ground(lat, lon).height;
  const tch = (end.threshold_crossing_height_ft ?? 50) * FT, gpa = end.glide_path_angle?.degrees ?? 3, distance = opts.distance ?? 3219;
  // flight-page.js finalPlace: the point on the glide path, and the same point from further out and higher for the solve.
  const placeAt = (back, up, speed) => { const p = finalApproach(end, other, distance + back, tch, gpa, speed, ground); return { ...p, spawn: { ...p.spawn, height: p.spawn.height + up } }; };
  const established = establishFinal(core, placeAt, gpa), place = established.place;
  core.setScenario?.(scenario);
  core.init(place);
  flySettle(core, place, established.hold, APPROACH);
  const hz = core.schema.tick_hz, tick0 = core.get("tick");
  const pos = (list, name) => Math.max(0, (core.schema[list] ?? []).indexOf(name));
  const held = { pitch: 0, roll: 0, rudder: 0, trim: established.trim, throttle: established.throttle, flaps: established.flaps };
  const assist = createAssist(), autoRudder = opts.autoRudder !== false;
  // The core's attitude is about its anchor: north-east-down at the place the flight began, on the ground there.
  const anchor = localFrame(place.lat, place.lon, ground(place.lat, place.lon));
  const thr = end.displaced_threshold ?? end, bearing = bearingAndDistance(end.lat, end.lon, other.lat, other.lon).bearing;
  const thrH = ground(thr.lat, thr.lon);
  const cfg = panelConfig(airport.magnetic_variation ?? null);
  let acc = 0, propAngle = 0, panel = null, readings = null, wire = null;
  const read = () => { const s = core.snapshot(); ({ readings, state: panel } = readPanel(s, panel ?? panelState(s), cfg, hz)); return s; };
  read();

  // opts.hold other than "hands-off": the settle's own autopilot (spawn-trim.js flySettle's law and APPROACH.gains,
  // decided ten times a second) keeps flying after t = 0. "attitude" holds the solved pitch and the runway's heading;
  // "path" also leans the pitch and heading it asks for towards the glide path and the centreline (see createFlight).
  const hold = opts.hold ?? "hands-off", k = APPROACH.gains, lim = (v, a = 1) => Math.max(-a, Math.min(a, v)), every = APPROACH.every;
  const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
  let untilDecision = 0, before = null;
  function decide() {
    const x = core.snapshot(), dt = every / hz;
    let pitchWant = established.hold.pitch, headingWant = bearing * D;
    if (hold === "path") {
      const [n, e] = localFrame(thr.lat, thr.lon, 0).toNed(x.lat / D, x.lon / D, 0), b = bearing * D;
      const along = -(n * Math.cos(b) + e * Math.sin(b)), right = e * Math.cos(b) - n * Math.sin(b);
      // Above the path: nose down, a degree for a degree, three at most. Right of the centreline: turn left towards a point 400 m ahead on it.
      if (along > 30) pitchWant -= lim(Math.atan2(x.altitude - thrH - tch, along) - gpa * D, 3 * D);
      headingWant -= lim(Math.atan2(right, 400), 12 * D);
    }
    const pitchRate = before ? (x.pitch - before.pitch) / dt : 0, rollRate = before ? (x.roll - before.roll) / dt : 0;
    held.pitch = lim(k.pitch * (pitchWant - x.pitch) - k.pitchRate * pitchRate);
    held.trim = lim(held.trim + k.trim * held.pitch * dt);
    held.rudder = lim(held.rudder + k.slip * x.beta * dt);
    held.roll = lim(k.roll * (lim(k.heading * wrap(headingWant - x.heading), k.bank) - x.roll) - k.rollRate * rollRate);
    before = x;
  }

  function step(dt) {
    acc += dt;
    let n = Math.floor(acc * hz + 1e-6);
    if (n <= 0) return;
    acc -= n / hz;
    while (n > 0 && core.get("status") === 0) {
      let m = n;
      if (hold === "hands-off") {
        if (autoRudder) held.rudder = stepAssist(assist, { onGround: core.get("contacts") > 0, heading: core.get("heading"), yawRate: core.get("yaw_rate"), groundSpeed: core.get("ground_speed"), ball: ballOf(core.get("specific_force_y")) }, null, 0, n / hz);
      } else {
        if (untilDecision === 0) { decide(); untilDecision = every; }
        m = Math.min(n, untilDecision); untilDecision -= m;
      }
      wire = quantise(core, [held.pitch, held.roll, held.rudder, held.trim, held.throttle, 0, 0, held.flaps, 1, 0, pos("magneto_positions", "both"), pos("fuel_positions", "both"), 2992]);
      const rpm0 = core.get("engine_rpm");
      core.step(m, wire);
      propAngle = (propAngle + (rpm0 + core.get("engine_rpm")) / 2 * 2 * Math.PI / 60 * m / hz) % (2 * Math.PI);
      n -= m;
    }
    read();
  }

  function state() {
    const s = core.snapshot(), lat = s.lat / D, lon = s.lon / D, h = s.altitude;
    const posW = toW(lat, lon, h);
    // Body axes in the anchor's north-east-down (the quaternion's columns), carried to north-east-down at the aircraft
    // (frame W is the chart of latitude and longitude, so its axes there are east, up and south), then into W.
    const w = s.view_w, x = s.view_x, y = s.view_y, z = s.view_z;
    const cols = [[1 - 2 * (y * y + z * z), 2 * (x * y + w * z), 2 * (x * z - w * y)], [2 * (x * y - w * z), 1 - 2 * (x * x + z * z), 2 * (y * z + w * x)], [2 * (x * z + w * y), 2 * (y * z - w * x), 1 - 2 * (x * x + y * y)]];
    const m = relate(anchor, localFrame(lat, lon, h)).rotation;
    const here = cols.map((c) => [0, 1, 2].map((i) => m[i * 3] * c[0] + m[i * 3 + 1] * c[1] + m[i * 3 + 2] * c[2]));
    const inW = (ned) => [ned[1], -ned[2], -ned[0]];
    const fwd = inW(here[0]), right = inW(here[1]), up = inW(here[2]).map((v) => -v);
    const bodyToW = new Float32Array([fwd[0], up[0], right[0], fwd[1], up[1], right[1], fwd[2], up[2], right[2]]);
    const e = toB(EYE), eyeW = [0, 1, 2].map((i) => posW[i] + bodyToW[i * 3] * e[0] + bodyToW[i * 3 + 1] * e[1] + bodyToW[i * 3 + 2] * e[2]);
    const scale = core.schema.control_scale, c = wire ? { pitch: wire[0] / scale, roll: wire[1] / scale, yaw: wire[2] / scale } : { pitch: 0, roll: 0, yaw: 0 };
    const surf = surfaceAngles(c.pitch, c.roll, c.yaw);
    return {
      t: (s.tick - tick0) / hz, tick: s.tick, status: core.statusLabel(s.status),
      posW, bodyToW, eyeW,
      lat, lon, h,
      kias: s.indicated_airspeed / KT, ktas: s.true_airspeed / KT, groundSpeed: s.ground_speed, verticalSpeed: s.vertical_speed,
      agl: s.agl, rpm: s.engine_rpm, propAngle,
      heading: s.heading / D, pitch: s.pitch / D, roll: s.roll / D, alpha: s.alpha / D, beta: s.beta / D,
      flaps: (s.flap_left + s.flap_right) / 2 * D, flapL: s.flap_left * D, flapR: s.flap_right * D, flapNotch: held.flaps,
      aileron: surf.aileronR, aileronL: surf.aileronL, aileronR: surf.aileronR, elevator: surf.elevator, rudder: surf.rudder,
      controls: { ...c, trim: held.trim, throttle: held.throttle, flaps: held.flaps / 3, mixture: 1, carbHeat: 0, fuel: 2 },
      gearCompression: null, onGround: s.contacts > 0,
      instruments: readings, systems: readSystems(s, core.schema), date: null,
      snapshot: s,
    };
  }

  const thresholdW = toW(thr.lat, thr.lon, thrH);
  return {
    core, world, place, established: { trim: established.trim, throttle: established.throttle, flaps: established.flaps, trials: established.trials, settleSeconds: established.ticks / hz, end: established.end },
    runway: { airport: airport.id, id: rw.id, end, other, thresholdW, bearingDeg: bearing, lengthM: rw.length_ft * FT, widthM: rw.width_ft * FT, elevation: thrH,
      elevationMsl: thrH - world.tile.geoid(thr.lat, thr.lon), glidePathDeg: gpa, thresholdCrossingHeight: tch, distance },
    step, state,
  };
}
