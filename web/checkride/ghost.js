// The ghost: the coach's corrected flight flown alongside the pilot's replay, in step with it, as a second aircraft.
//
// The interface to a renderer is one field: the frame's vehicle carries `ghost`, a vehicle-shaped pose
//   { body: { eye, fwd, right, down } (render.js cameraFromSnapshot, the scene frame), pitch, roll, yaw (the
//     controls, -1..1: the control surfaces), snapshot, alpha (0..1), tick }
// or nothing. The WebGL renderer draws it translucent (layers/aircraft.js drawGhost); any renderer that can draw the
// vehicle from `vehicle.body` can draw the ghost from `vehicle.ghost.body` the same way. Nothing else changes.
//
// The ghost has its own core (a second instance of the same build), replaying the corrected log. It starts from the
// saved state at the corrected stretch's start (the coach returns it): before that tick the two flights are one, and
// the ghost is not shown; after the corrected log's end there is nothing more to show either.
import { Replay, parseLog } from "../sim-host.js";
import { cameraFromSnapshot, newCamera } from "../render.js";

/** `makeCore()`: a promise of a fresh core of the current build with the terrain set (the page's). */
export function createGhost(makeCore) {
  let core = null, log = null, replay = null, start = null, from = 0, end = 0, alpha = 0.42;
  const camera = newCamera();
  const rewind = () => { replay = new Replay(core, log); core.loadState(start); };
  return {
    get active() { return !!log; },
    get span() { return log ? [from, end] : null; },
    /** Fly `logText` as the ghost, from the saved state `state` (the stretch's start, flight tick `a`; null: flown there). */
    async load(logText, state, a) {
      core ??= await makeCore();
      log = parseLog(logText); from = a; end = log.end.tick;
      if (!state) { new Replay(core, log).advance(a); state = core.saveState(); }
      start = state;
      rewind();
    },
    clear() { log = null; replay = null; },
    /** The ghost at the pilot's tick `tick`, posed in the scene by `toScene` (render.js's relation), or null. */
    at(tick, toScene) {
      if (!log || tick < from || tick > end) return null;
      let now = core.get("tick");
      if (tick < now) { rewind(); now = core.get("tick"); }
      if (tick > now) replay.advance(tick - now);
      const s = core.snapshot(), scale = core.schema.control_scale ?? 1000, u = replay.controls;
      return { body: cameraFromSnapshot(s, toScene, camera), pitch: u[0] / scale, roll: u[1] / scale, yaw: u[2] / scale, snapshot: s, alpha, tick: s.tick };
    },
  };
}
