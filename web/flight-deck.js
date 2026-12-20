// Only named flight controls resolve here. Keep keyboard codes as aliases
// for pilots replaying hand-written keyboard sequences.
import { isHoldKey, pressFor } from "./keys.js";

export function pilotBindings(vehicle, { axes, switches }) {
  const hold = {
    "pitch.pull": "ArrowDown", "pitch.push": "ArrowUp", "roll.left": "ArrowLeft", "roll.right": "ArrowRight",
    "rudder.left": "KeyA", "rudder.right": "KeyD", "trim.down": "BracketLeft", "trim.up": "BracketRight",
    "throttle.increase": "KeyW", "throttle.decrease": "KeyS", "brakes.both": "KeyB", ...axes,
  };
  for (const code of Object.values(hold)) {
    if (!isHoldKey(code, false, vehicle)) throw new Error("Missing held control " + code);
  }
  for (const code of Object.values(switches)) {
    if (!pressFor(code, false, vehicle)) throw new Error("Missing cockpit switch " + code);
  }
  return { hold, tap: switches };
}

function resolve(bindings, id) {
  if (typeof id !== "string") throw new TypeError("Expected a control name");
  if (Object.hasOwn(bindings, id)) return bindings[id];
  if (Object.values(bindings).includes(id)) return id;
  throw new Error("Unknown pilot control " + id);
}

export function pilotCommand({ hold = [], tap = [], ms }, hz, { vehicle, bindings }) {
  if (!Number.isInteger(ms) || ms < 1 || ms > 5000) throw new RangeError("ms must be 1–5000");
  if (!Array.isArray(hold) || !Array.isArray(tap) || hold.length > 16 || tap.length > 4) throw new TypeError("Expected hold and tap lists");
  const keys = new Set(hold.map(id => resolve(bindings.hold, id)));
  const actions = tap.map(id => pressFor(resolve(bindings.tap, id), false, vehicle));
  return { keys, actions, ticks: Math.max(1, Math.round(ms * hz / 1000)) };
}
