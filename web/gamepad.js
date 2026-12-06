// Gamepads, joysticks, HOTAS and rudder pedals through the Gamepad API: what each control is bound
// to (data, per device, kept on this device), how a raw axis becomes a control deflection, a reader
// that merges every connected device into one sample, and a small screen to rebind them.
//
// Sign conventions of a sample, the same as the keyboard's: pitch positive is PULL (nose up), roll
// positive is right wing down, rudder positive is right pedal, throttle 0 idle .. 1 full, brakes
// 0..1, look positive right and up, trim positive nose up.
//
// Raw conventions, from the W3C Gamepad specification (https://www.w3.org/TR/gamepad/, "Remapping":
// axes are -1 left/up and +1 right/down, so a stick pulled BACK reads +1 on its Y axis). USB HID
// joysticks follow the same sense. So pull-positive pitch is +axes[1], with no inversion.
//
// Nothing here touches `navigator`, `localStorage` or `document` at module level: pads, storage
// and the document are passed in, so all of it but the screen runs under `node --test`.

const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const num = (x, fallback = 0) => { const n = Number(x); return Number.isFinite(n) ? n : fallback; };
const isIndex = (i) => Number.isInteger(i) && i >= 0 && i < 256;
/** An own property only: device ids are untrusted strings and must never reach a prototype. */
const own = (o, k) => (o != null && typeof o === "object" && Object.hasOwn(o, k) ? o[k] : undefined);
/** `obj` with `key` set, built with data properties so a key of "__proto__" is only a key. */
const put = (obj, key, value) => Object.fromEntries([...Object.entries(obj ?? {}).filter(([k]) => k !== key), [key, value]]);

/**
 * The bindable controls. `kind`:
 *  - "axis": a deflection. `signed` ones are -1..1 and spring-centred; the rest are 0..1.
 *  - "rate": acts for as long as it is held, in proportion when the input is analogue (a trigger).
 *  - "button": acts once per press (the reader reports the edge, and also whether it is held).
 * `hint` is what the binding screen asks the pilot to do, chosen so the direction moved is the
 * positive direction of the control.
 */
export const CONTROLS = Object.freeze({
  pitch: { kind: "axis", signed: true, label: "Pitch", hint: "pull back" },
  roll: { kind: "axis", signed: true, label: "Roll", hint: "move right" },
  rudder: { kind: "axis", signed: true, label: "Rudder", hint: "push right pedal, or twist right" },
  throttle: { kind: "axis", signed: false, label: "Throttle lever", hint: "push to full" },
  brakeLeft: { kind: "axis", signed: false, label: "Left toe brake", hint: "press it" },
  brakeRight: { kind: "axis", signed: false, label: "Right toe brake", hint: "press it" },
  lookYaw: { kind: "axis", signed: true, label: "Look left/right", hint: "move right" },
  lookPitch: { kind: "axis", signed: true, label: "Look up/down", hint: "move up" },
  throttleUp: { kind: "rate", label: "Throttle up", hint: "press or move it" },
  throttleDown: { kind: "rate", label: "Throttle down", hint: "press or move it" },
  trimUp: { kind: "rate", label: "Trim nose up", hint: "press or move it" },
  trimDown: { kind: "rate", label: "Trim nose down", hint: "press or move it" },
  rudderLeft: { kind: "rate", label: "Rudder left (button)", hint: "press it" },
  rudderRight: { kind: "rate", label: "Rudder right (button)", hint: "press it" },
  flapsDown: { kind: "button", label: "Flaps down a notch", hint: "press it" },
  flapsUp: { kind: "button", label: "Flaps up a notch", hint: "press it" },
  brakes: { kind: "button", label: "Brakes (hold)", hint: "press it" },
  parkingBrake: { kind: "button", label: "Parking brake", hint: "press it" },
  view: { kind: "button", label: "Next view", hint: "press it" },
  pause: { kind: "button", label: "Pause", hint: "press it" },
  autopilot: { kind: "button", label: "Autopilot", hint: "press it" },
  assist: { kind: "button", label: "Auto-rudder on/off", hint: "press it" },
  reset: { kind: "button", label: "Reset the flight", hint: "press it" },
});
const NAMES = Object.keys(CONTROLS);
const AXIS_NAMES = NAMES.filter((n) => CONTROLS[n].kind === "axis");
const BUTTON_NAMES = NAMES.filter((n) => CONTROLS[n].kind === "button");

// ---- One axis -------------------------------------------------------------------------------

/**
 * A raw axis value to a control deflection, by an axis binding
 * `{ invert, deadzone: 0..0.5, curve: 0..1, range: "full" | "half" }`.
 *
 * "full": a spring-centred axis. |x| up to `deadzone` is exactly 0 (a resting stick sits a little
 * off centre), the rest of the travel is rescaled to 0..1 so the output is continuous at the edge
 * of the dead zone and exactly 1 at the stop, and then the response curve
 *   out = (1 - c) u + c u^3
 * which is the usual "expo" of RC transmitters and simulators: slope 1 - c at the centre for fine
 * control near trim, and the full throw still at the stop. It is monotonic for every c in 0..1
 * (slope 1 - c + 3 c u^2 >= 0). The touch stick's curve (fly.js shape) is this with c = 0.55.
 *
 * "half": a lever or a trigger that rests at one end: -1..1 becomes 0..1 first, the dead zone is
 * at the bottom (so a brake that does not quite return is still off), and the same curve follows.
 *
 * Anything that is not a finite number is 0: a control that cannot be read is at rest.
 */
export function applyAxis(raw, binding) {
  const b = binding ?? {};
  let x = Number(raw);
  if (!Number.isFinite(x)) return 0;
  x = clamp(x, -1, 1);
  if (b.invert) x = -x;
  const dz = clamp(num(b.deadzone), 0, 0.5), c = clamp(num(b.curve), 0, 1);
  const half = b.range === "half";
  const a = half ? (x + 1) / 2 : Math.abs(x);
  if (a <= dz) return 0;
  const u = (a - dz) / (1 - dz);
  // u + c (u^3 - u) is (1 - c) u + c u^3 arranged so that u = 1 gives exactly 1 in floating point.
  const y = u + c * (u * u * u - u);
  return half || x > 0 ? y : -y;
}

const HAT_X = [0, 1, 1, 1, 0, -1, -1, -1], HAT_Y = [1, 1, 0, -1, -1, -1, 0, 1];
const HAT_NAME = ["up", "up-right", "right", "down-right", "down", "down-left", "left", "up-left"];
const HAT_REST = Object.freeze({ x: 0, y: 0, name: null });

/**
 * A point-of-view hat reported as ONE axis. A HID hat switch is a number 0..7 clockwise from up
 * with an out-of-range "null" value at rest; Chrome scales that logical range onto -1..1, so the
 * axis reads -1 for up and steps by 2/7 clockwise (-1 up, -5/7 up-right, -3/7 right, ... 5/7 left,
 * 1 up-left) and rests at 9/7 = 1.2857, outside the range of any real axis. Returns `x` (right
 * positive) and `y` (up positive) as -1/0/1 and a `name`, or zeros and a null name at rest.
 * A value that is not near one of the eight steps (0 is not: it is what an absent axis reads) is
 * rest, so a dead axis never trims the airplane.
 */
export function hatDirection(value) {
  const v = Number(value);
  if (!Number.isFinite(v) || Math.abs(v) > 1.05) return HAT_REST;
  const k = (v + 1) * 3.5, i = Math.round(k);
  if (Math.abs(k - i) > 0.2) return HAT_REST; // CHOSEN: a fifth of a step, far wider than float32 rounding.
  return { x: HAT_X[i], y: HAT_Y[i], name: HAT_NAME[i] };
}
const hatHeld = (d, dir) => (dir === "up" ? d.y > 0 : dir === "down" ? d.y < 0 : dir === "left" ? d.x < 0 : dir === "right" ? d.x > 0 : false);

/** A button's analogue value 0..1. A digital button is 0 or 1; an analogue trigger is its travel. */
function buttonValue(buttons, i) {
  const b = buttons?.[i];
  if (b == null) return 0;
  if (typeof b === "number") return clamp(num(b), 0, 1);
  const v = num(b.value);
  return v > 0 ? Math.min(1, v) : b.pressed ? 1 : 0;
}
const buttonDown = (buttons, i) => {
  const b = buttons?.[i];
  return b != null && (b.pressed === true || buttonValue(buttons, i) > 0.5);
};
const axisRaw = (pad, i) => (pad?.axes && isIndex(i) && i < pad.axes.length ? pad.axes[i] : undefined);

/** One control on one device: a number, or null when the device has no such axis or button. */
function sense(pad, kind, b) {
  if (!pad || !b) return null;
  if (kind === "axis") {
    if (b.axis != null) { const raw = axisRaw(pad, b.axis); return raw === undefined ? null : applyAxis(raw, b); }
    if (b.button != null) return b.button < (pad.buttons?.length ?? 0) ? buttonValue(pad.buttons, b.button) : null;
    if (b.hat != null) { const raw = axisRaw(pad, b.hat); if (raw === undefined) return null; const d = hatDirection(raw); return b.along === "y" ? d.y : d.x; }
    return null;
  }
  let v = null;
  if (b.button != null) v = kind === "button" ? (buttonDown(pad.buttons, b.button) ? 1 : 0) : buttonValue(pad.buttons, b.button);
  else if (b.axis != null) {
    const raw = axisRaw(pad, b.axis);
    if (raw === undefined) return null;
    const t = clamp(num(b.threshold, 0.5), 0, 0.95), x = (b.dir < 0 ? -1 : 1) * clamp(num(raw), -1, 1);
    v = x <= t ? 0 : (x - t) / (1 - t);
  } else if (b.hat != null) {
    const raw = axisRaw(pad, b.hat);
    if (raw === undefined) return null;
    v = hatHeld(hatDirection(raw), b.dir) ? 1 : 0;
  }
  if (v === null) return null;
  return kind === "button" ? (v > 0 ? 1 : 0) : v;
}

/**
 * The processed value of one control on one device, for the binding screen's live bar: an axis
 * control's deflection, a rate's 0..1, a button's 0 or 1. 0 when unbound or absent.
 */
export function readControl(pad, name, binding) {
  const c = CONTROLS[name];
  return c ? sense(pad, c.kind, binding) ?? 0 : 0;
}

// ---- Defaults -------------------------------------------------------------------------------

// Tuning. None of these comes from a source; each is CHOSEN, and each is on a slider.
/** A thumbstick: the dead zone and the curve the old reader used (0.12, and the 0.55 cubic share of fly.js shape). Short throw, poor centring. */
const THUMB = { deadzone: 0.12, curve: 0.55 };
/** A hand-held stick or a yoke: long throw and better centring, so less of both. */
const STICK = { deadzone: 0.05, curve: 0.25 };
/** A twist grip: the hand turns it by accident while flying pitch and roll, so a wider dead zone. */
const TWIST = { deadzone: 0.1, curve: 0.3 };
/** Pedals: feet are coarse and pedals are long. */
const PEDAL = { deadzone: 0.05, curve: 0.2 };
/** A throttle lever: what the old reader did, (axis + 1) / 2 and nothing else. */
const LEVER = { deadzone: 0, curve: 0 };
/** A toe brake: a little dead travel so a pedal that does not quite return does not drag a wheel. */
const BRAKE = { deadzone: 0.05, curve: 0 };

const full = (axis, tune) => ({ axis, invert: false, deadzone: tune.deadzone, curve: tune.curve, range: "full" });
const half = (axis, tune) => ({ axis, invert: false, deadzone: tune.deadzone, curve: tune.curve, range: "half" });
const unbound = () => Object.fromEntries(NAMES.map((n) => [n, null]));

/** A device that is only pedals. */
const PEDALS_ID = /pedal|rudder/i;
/** Sticks whose throttle is the HID "slider" at the base and not a Z axis: Logitech Extreme 3D Pro, Thrustmaster T.16000M. */
const SLIDER_ID = /extreme ?3d|3d pro|t\.?16000/i;
/** Ids that say the grip twists. */
const TWIST_ID = /twist|extreme ?3d|3d pro|t\.?16000/i;

/** "standard gamepad", "rudder pedals" or "joystick/HOTAS": which default layout a device gets. */
export function padKind(pad) {
  if (pad?.mapping === "standard") return "standard gamepad";
  return PEDALS_ID.test(String(pad?.id ?? "")) ? "rudder pedals" : "joystick/HOTAS";
}

/**
 * The bindings a device starts with: every control of CONTROLS, null where unbound.
 *
 * W3C standard gamepad (button and axis numbers from the specification's "Remapping" figure):
 *
 *   left stick X / Y    axes 0 / 1    roll / pitch (back is pull)
 *   right stick X       axis 2        rudder
 *   right stick Y       axis 3        unbound
 *   RT / LT             buttons 7/6   throttle up / down, in proportion to the squeeze
 *   d-pad up / down     12 / 13       trim nose DOWN / nose UP, for as long as held
 *   d-pad left / right  14 / 15       flaps up / down a notch
 *   A                   0             brakes while held
 *   B                   1             parking brake
 *   X                   2             auto-rudder on/off
 *   Y                   3             next view
 *   Start               9             pause
 *   LB, RB, Back, stick clicks        unbound
 *
 * CHOSEN: the right stick is the rudder and not the view. A 172 cannot be landed in a crosswind or
 * held on a centreline without a proportional rudder, and a pad has no other spare axis; the view
 * has a button. Its Y axis stays unbound because a thumb pushing sideways always wanders up and
 * down, and a view that nods with every rudder input is worse than no view axis. With the rudder
 * on an axis the bumpers are not needed as rudder buttons and are left free.
 * Back is unbound because it sits where a thumb lands by accident and `reset` ends the flight.
 * Trim follows the airplane: the 172's trim wheel is rolled forward (up, as the pilot sees its
 * rim) for nose down, and a yoke's electric trim switch is pushed forward for nose down. So the
 * hat pushed UP trims nose DOWN.
 *
 * Anything else is a joystick, yoke or HOTAS, whose axis numbers depend on the browser. Chrome
 * numbers a HID device's axes by usage (index = usage - 0x30: X 0, Y 1, Z 2, Rx 3, Ry 4, Rz 5,
 * slider 6, dial 7, wheel 8, hat 9) and leaves the gaps reading 0; Firefox and Linux number only
 * the axes that exist, in report order. By the number of axes:
 *
 *   axes   read as                         roll/pitch  rudder        throttle           hat
 *   2      a bare stick                    0 / 1       -             -                  -
 *   3      stick and lever                 0 / 1       -             2                  -
 *   4..6   packed; id says it twists       0 / 1       2 (twist)     3 (slider)         axis 5 as up/down, if there
 *   4..6   packed; otherwise               0 / 1       5 if present  2                  -
 *   7+     by HID usage                    0 / 1       5 (Rz)        6 if the id is a   axis 9, if there
 *                                                                    slider stick, or 2
 *
 * The "otherwise" rows are what the reader before this one did for every device (throttle on axis
 * 2 read as (axis + 1) / 2, rudder on axis 5 when there are more than five axes), kept as the
 * fallback. The throttle is NOT inverted by default, as before; many levers read -1 at full
 * forward, and Invert on the binding screen is for them. Trigger (button 0) is the brakes and
 * buttons 2 / 3 are flaps down / up. These are guesses about hardware never seen; the binding
 * screen is the remedy when one is wrong.
 *
 * Rudder pedals (an id matching /pedal|rudder/i): axes 0 / 1 are the left / right toe brakes and
 * the rudder is axis 2 (Thrustmaster TFRP and T.Flight: X, Y, Z), or axis 5 where the device has
 * that many (Saitek and Logitech Pro Flight report the rudder as Rz, which Chrome puts at 5).
 * Toe brakes rest at -1, so they are "half" range. Nothing else is bound on pedals.
 */
export function defaultBindings(pad) {
  const b = unbound();
  const n = pad?.axes?.length ?? 0, id = String(pad?.id ?? "");
  if (pad?.mapping === "standard") {
    return Object.assign(b, {
      roll: full(0, THUMB), pitch: full(1, THUMB), rudder: full(2, THUMB),
      throttleUp: { button: 7 }, throttleDown: { button: 6 },
      trimDown: { button: 12 }, trimUp: { button: 13 },
      flapsUp: { button: 14 }, flapsDown: { button: 15 },
      brakes: { button: 0 }, parkingBrake: { button: 1 }, assist: { button: 2 }, view: { button: 3 }, pause: { button: 9 },
    });
  }
  if (PEDALS_ID.test(id)) {
    return Object.assign(b, { brakeLeft: half(0, BRAKE), brakeRight: half(1, BRAKE), rudder: full(n > 5 ? 5 : 2, PEDAL) });
  }
  if (n >= 2) { b.roll = full(0, STICK); b.pitch = full(1, STICK); }
  let rudder = null, throttle = n >= 3 ? 2 : null;
  if (n >= 7) {
    rudder = 5;
    if (SLIDER_ID.test(id)) throttle = 6;
    if (n >= 10) { b.trimDown = { hat: 9, dir: "up" }; b.trimUp = { hat: 9, dir: "down" }; }
  } else if (n >= 4 && TWIST_ID.test(id)) {
    rudder = 2; throttle = 3;
    // A packed layout reports the hat as two axes, X then Y, after the others; up is -1.
    if (n >= 6) { b.trimDown = { axis: 5, dir: -1, threshold: 0.5 }; b.trimUp = { axis: 5, dir: 1, threshold: 0.5 }; }
  } else if (n > 5) rudder = 5;
  if (rudder !== null) b.rudder = full(rudder, TWIST);
  if (throttle !== null) b.throttle = half(throttle, LEVER);
  return Object.assign(b, { brakes: { button: 0 }, flapsDown: { button: 2 }, flapsUp: { button: 3 } });
}

/** The defaults readPads uses for a device with no bindings given, remembered so a frame allocates none. */
const defaultsCache = new Map();
function cachedDefaults(pad) {
  const key = `${pad.mapping}\n${pad.axes?.length ?? 0}\n${pad.id}`;
  let b = defaultsCache.get(key);
  if (!b) { if (defaultsCache.size > 32) defaultsCache.clear(); defaultsCache.set(key, b = defaultBindings(pad)); }
  return b;
}

// ---- The reader -----------------------------------------------------------------------------

/** The devices worth reading, in order: connected, and with axes or buttons. Tolerates anything. */
export function connectedPads(pads) {
  const out = [];
  let list;
  try { list = Array.from(pads ?? []); } catch { list = []; }
  for (const p of list) if (p && p.connected !== false && (p.axes || p.buttons)) out.push(p);
  return out;
}

/**
 * How far a throttle lever must move from where it was last taken before it is the throttle
 * again, as a fraction of its travel. CHOSEN: 0.015 is four counts of an 8-bit potentiometer,
 * above its jitter and below anything a hand does on purpose. The comparison is with the position
 * last taken and not with the last sample, so a lever moved slowly still gets there.
 */
export const LEVER_EPSILON = 0.015;

/**
 * One sample of every connected device, merged.
 *
 * `pads` is `navigator.getGamepads()` (nulls, disconnected pads, short arrays and NaN are all
 * tolerated). `bindingsById` is `{ [pad.id]: bindings }`; a device not in it flies on
 * `defaultBindings`. `prev` is the `next` of the sample before, or nothing for the first.
 *
 * Merging: a signed axis takes the device deflected furthest (a twist grip at rest does not mask
 * the pedals), brakes, rates and buttons take the largest, and the throttle is the first lever
 * found. Returns
 *
 *   axes     { pitch, roll, rudder, lookYaw, lookPitch: -1..1, brakeLeft, brakeRight: 0..1,
 *              throttle: 0..1, or null when no lever is bound, present and known }
 *   rates    { throttle, trim (nose up positive), rudder (from buttons): -1..1 }
 *   pressed  the button controls that went down in this sample, each once per press
 *   held     { [button control]: boolean }
 *   has      { stick, rudderAxis, throttleAxis }: what the devices have, whatever they read
 *   moved    { throttle }: the lever moved since it was last taken. Take `axes.throttle` only
 *            then, so a parked lever does not fight the keyboard or the autopilot.
 *   active   something is deflected, held, pressed or moved in this sample. A pad resting in its
 *            dead zones is not active, and must not zero a keyboard the pilot is using.
 *   next     state for the next call
 *
 * A "half" range axis that reads exactly 0 and has never read anything else is taken as unknown:
 * Chrome reports 0 for an axis a device does not have, and some platforms report 0 for a lever
 * until it first moves, and either would otherwise be half throttle or half brake at the hold
 * short line. A real lever does not sit at exactly 0.
 */
export function readPads(pads, bindingsById, prev) {
  const list = connectedPads(pads);
  const was = prev?.down ?? {};
  let seen = prev?.seen ?? {}, lever = prev?.lever ?? null;
  const axes = { pitch: 0, roll: 0, rudder: 0, throttle: null, brakeLeft: 0, brakeRight: 0, lookYaw: 0, lookPitch: 0 };
  const has = { stick: false, rudderAxis: false, throttleAxis: false };
  const rate = { throttleUp: 0, throttleDown: 0, trimUp: 0, trimDown: 0, rudderLeft: 0, rudderRight: 0 };
  const held = {}, down = {}, pressed = [];
  for (const name of BUTTON_NAMES) held[name] = false;

  for (const pad of list) {
    const bindings = own(bindingsById, pad.id) ?? cachedDefaults(pad);
    for (const name of NAMES) {
      const b = bindings[name], kind = CONTROLS[name].kind;
      if (!b) continue;
      if (kind === "axis" && b.axis != null && b.range === "half") {
        const key = `${pad.index}\n${b.axis}\n${pad.id}`;
        if (!seen[key]) {
          const raw = axisRaw(pad, b.axis);
          if (raw === undefined || !(Math.abs(Number(raw)) > 0)) continue;
          seen = { ...seen, [key]: true };
        }
      }
      const v = sense(pad, kind, b);
      if (v === null) continue;
      if (kind === "button") { if (v) held[name] = true; continue; }
      if (kind === "rate") { if (v > rate[name]) rate[name] = v; continue; }
      if (name === "pitch" || name === "roll") has.stick = true;
      if (name === "rudder" && b.axis != null) has.rudderAxis = true;
      if (name === "throttle") { if (axes.throttle === null) { axes.throttle = v; has.throttleAxis = true; } continue; }
      if (Math.abs(v) > Math.abs(axes[name])) axes[name] = v;
    }
  }

  for (const name of BUTTON_NAMES) { down[name] = held[name]; if (held[name] && !was[name]) pressed.push(name); }
  const moved = { throttle: false };
  if (axes.throttle !== null) {
    if (lever === null) lever = axes.throttle;
    else if (Math.abs(axes.throttle - lever) > LEVER_EPSILON) { lever = axes.throttle; moved.throttle = true; }
  }
  const rates = {
    throttle: rate.throttleUp - rate.throttleDown,
    trim: rate.trimUp - rate.trimDown,
    rudder: rate.rudderRight - rate.rudderLeft,
  };
  let active = moved.throttle || pressed.length > 0 || rates.throttle !== 0 || rates.trim !== 0 || rates.rudder !== 0
    || rate.throttleUp > 0 || rate.trimUp > 0 || rate.rudderRight > 0;
  for (const name of AXIS_NAMES) if (name !== "throttle" && axes[name] !== 0) active = true;
  for (const name of BUTTON_NAMES) if (held[name]) active = true;
  return { axes, rates, pressed, held, has, moved, active, next: { down, seen, lever } };
}

// ---- Persistence ----------------------------------------------------------------------------

/** Where the bindings are kept: `{ [pad.id]: bindings }`, on this device only. Never in a link. */
export const STORAGE_KEY = "gradsim.gamepad.v1";
const HAT_DIRS = ["up", "down", "left", "right"];

/** A binding for `name` made safe (stored JSON is as untrusted as any other input), or null. */
function cleanBinding(name, b) {
  if (b == null || typeof b !== "object") return null;
  if (CONTROLS[name].kind === "axis") {
    if (isIndex(b.axis)) {
      return { axis: b.axis, invert: b.invert === true, deadzone: clamp(num(b.deadzone), 0, 0.5), curve: clamp(num(b.curve), 0, 1), range: b.range === "half" ? "half" : "full" };
    }
    if (isIndex(b.button)) return { button: b.button };
    if (isIndex(b.hat)) return { hat: b.hat, along: b.along === "y" ? "y" : "x" };
    return null;
  }
  if (isIndex(b.button)) return { button: b.button };
  if (isIndex(b.axis)) return { axis: b.axis, dir: b.dir < 0 ? -1 : 1, threshold: clamp(num(b.threshold, 0.5), 0, 0.95) };
  if (isIndex(b.hat)) return { hat: b.hat, dir: HAT_DIRS.includes(b.dir) ? b.dir : "up" };
  return null;
}

function readStore(storage) {
  try {
    const all = JSON.parse(storage?.getItem?.(STORAGE_KEY) ?? "null");
    return all && typeof all === "object" && !Array.isArray(all) ? all : {};
  } catch { return {}; }
}
function writeStore(storage, all) {
  try { storage.setItem(STORAGE_KEY, JSON.stringify(all)); return true; } catch { return false; }
}

/**
 * The bindings of `pad`: what was saved for its id, over the defaults. A control saved as null
 * stays unbound (the pilot cleared it); a control not in the saved object, or saved as something
 * that is not a binding, gets its default. Storage that throws and JSON that does not parse both
 * give the defaults.
 */
export function loadBindings(storage, pad) {
  const out = defaultBindings(pad);
  const saved = own(readStore(storage), String(pad?.id ?? ""));
  if (!saved || typeof saved !== "object") return out;
  for (const name of NAMES) {
    if (!Object.hasOwn(saved, name)) continue;
    out[name] = saved[name] === null ? null : cleanBinding(name, saved[name]) ?? out[name];
  }
  return out;
}

/** Keeps `bindings` for this device's id. False when the storage would not take it. */
export function saveBindings(storage, pad, bindings) {
  const clean = Object.fromEntries(NAMES.map((n) => [n, cleanBinding(n, bindings?.[n])]));
  return writeStore(storage, put(readStore(storage), String(pad?.id ?? ""), clean));
}

/** Forgets what was saved for this device and returns its defaults. */
export function resetBindings(storage, pad) {
  const id = String(pad?.id ?? "");
  writeStore(storage, Object.fromEntries(Object.entries(readStore(storage)).filter(([k]) => k !== id)));
  return defaultBindings(pad);
}

/** `{ [pad.id]: bindings }` for every connected device, loaded: what `readPads` takes. */
export function bindingsFor(storage, pads) {
  let out = {};
  for (const pad of connectedPads(pads)) out = put(out, String(pad.id), loadBindings(storage, pad));
  return out;
}

// ---- Capture --------------------------------------------------------------------------------

/** A copy of a device's axes and button values: browsers reuse or replace the pad object. */
export function snapshot(pad) {
  return {
    axes: Array.from(pad?.axes ?? [], (v) => num(v)),
    buttons: Array.from(pad?.buttons ?? [], (_, i) => buttonValue(pad.buttons, i)),
  };
}

/**
 * The input that moved most between two snapshots of one device, for "Set": `{ button: i }`,
 * `{ axis: i, dir: +1 | -1 }` (the direction it moved), `{ hat: i, dir: "up" | ... }` for a
 * one-axis hat pushed to a cardinal direction, or null when nothing moved by `threshold`.
 *
 * It is the CHANGE that counts, never the value: a throttle lever parked at -1, a trigger axis
 * resting at -1 and a hat resting at 9/7 are all far from zero and are all ignored until moved.
 * CHOSEN threshold 0.5: half a stick's throw from wherever it was, well clear of a hand resting
 * on a neighbouring axis, and a button counts when it is more than half pressed.
 */
export function detectInput(before, after, threshold = 0.5) {
  let best = null, most = 0;
  const take = (size, what) => { if (size > most) { most = size; best = what; } };
  const na = after?.axes?.length ?? 0;
  for (let i = 0; i < na; i++) {
    const a = Number(after.axes[i]), b = Number(before?.axes?.[i] ?? a);
    if (!Number.isFinite(a) || !Number.isFinite(b)) continue;
    if (Math.abs(a) > 1.05 || Math.abs(b) > 1.05) {
      // Out of an axis's range on either side: a hat leaving or returning to rest.
      const d = hatDirection(a);
      if (d.name && HAT_DIRS.includes(d.name) && d.name !== hatDirection(b).name) take(2, { hat: i, dir: d.name });
      continue;
    }
    if (Math.abs(a - b) >= threshold) take(Math.abs(a - b), { axis: i, dir: a > b ? 1 : -1 });
  }
  const nb = after?.buttons?.length ?? 0;
  for (let i = 0; i < nb; i++) {
    const a = buttonValue(after.buttons, i), b = buttonValue(before?.buttons, i);
    // A press outranks an axis that moved as far: the hand that pressed it nudged the stick.
    if (a > 0.5 && a - b >= Math.min(threshold, 0.5)) take(a - b + 1, { button: i });
  }
  return best;
}

/** What `detectInput` found, as a binding for `name`, keeping the tuning of `old`. Null when it does not suit the control. */
function bindingFrom(name, found, old, pad) {
  const c = CONTROLS[name];
  if (!found || !c) return null;
  if (c.kind === "axis") {
    if (found.button != null) return { button: found.button };
    if (found.hat != null) return c.signed && name.startsWith("look") ? { hat: found.hat, along: found.dir === "up" || found.dir === "down" ? "y" : "x" } : null;
    const lever = !c.signed;
    const tune = old?.axis != null ? old : lever ? (name === "throttle" ? LEVER : BRAKE) : pad?.mapping === "standard" ? THUMB : name === "rudder" ? PEDAL : STICK;
    // The pilot was asked to move it in the control's positive direction, so a fall in the raw value means it is reversed.
    return { axis: found.axis, invert: found.dir < 0, deadzone: tune.deadzone, curve: tune.curve, range: lever ? "half" : "full" };
  }
  if (found.button != null) return { button: found.button };
  if (found.hat != null) return { hat: found.hat, dir: found.dir };
  // CHOSEN: a rate starts early in the travel so most of it is proportional; a button needs a firm half.
  return { axis: found.axis, dir: found.dir, threshold: c.kind === "rate" ? 0.2 : 0.5 };
}

// ---- Words ----------------------------------------------------------------------------------

/** The W3C standard gamepad's buttons and axes, by index, as an Xbox pad labels them. */
const STANDARD_BUTTONS = ["A", "B", "X", "Y", "LB", "RB", "LT", "RT", "Back", "Start", "left stick click", "right stick click", "d-pad up", "d-pad down", "d-pad left", "d-pad right", "Home"];
const STANDARD_AXES = ["left stick X", "left stick Y", "right stick X", "right stick Y"];

/** A binding in words: "Axis 1 (left stick Y), inverted", "Button 7 (RT)", "Hat on axis 9, up", "not bound". */
export function describeBinding(binding, pad) {
  const b = binding;
  if (!b) return "not bound";
  const standard = pad?.mapping === "standard";
  const named = (list, i) => (standard && list[i] ? ` (${list[i]})` : "");
  if (b.button != null) return `Button ${b.button}${named(STANDARD_BUTTONS, b.button)}`;
  if (b.hat != null) return `Hat on axis ${b.hat}, ${b.dir ?? (b.along === "y" ? "up/down" : "left/right")}`;
  if (b.axis == null) return "not bound";
  const axis = `Axis ${b.axis}${named(STANDARD_AXES, b.axis)}`;
  if (b.dir != null) return `${axis}, ${b.dir < 0 ? "toward -1" : "toward +1"}`;
  return `${axis}${b.range === "half" ? ", lever" : ""}${b.invert ? ", inverted" : ""}`;
}

/** A device id short enough for a narrow column: Chrome's "(Vendor: … Product: …)" and Firefox's "045e-02fd-" are dropped. */
export function shortId(id) {
  const s = String(id ?? "").replace(/\s*\((?:[^()]*\b)?vendor:[^()]*\)\s*/i, " ").replace(/^[0-9a-f]{3,4}-[0-9a-f]{3,4}-/i, "").trim() || "Unnamed controller";
  return s.length > 40 ? `${s.slice(0, 39)}…` : s;
}

// ---- The binding screen ---------------------------------------------------------------------

const CSS = {
  root: "font:inherit;font-size:12px;line-height:1.3;color:inherit",
  note: "margin:6px 0;opacity:.75",
  device: "margin:8px 0 12px;padding:8px;border-radius:6px;background:rgba(0,0,0,.35);border:1px solid rgba(255,255,255,.14)",
  head: "display:flex;gap:6px;align-items:flex-start;justify-content:space-between;margin-bottom:4px",
  name: "font-weight:600;overflow-wrap:anywhere",
  muted: "opacity:.65;font-size:11px;overflow-wrap:anywhere",
  group: "margin:8px 0 2px;font-size:10px;letter-spacing:.08em;text-transform:uppercase;opacity:.55",
  row: "display:grid;grid-template-columns:minmax(0,1fr) 44px auto auto;gap:4px;align-items:center;padding:2px 0",
  track: "position:relative;height:8px;border-radius:2px;background:rgba(255,255,255,.14);overflow:hidden",
  fill: "position:absolute;top:0;bottom:0;left:0;width:0;min-width:2px;background:#8fd0ff",
  button: "font:inherit;font-size:11px;color:inherit;background:rgba(255,255,255,.1);border:1px solid rgba(255,255,255,.28);border-radius:4px;padding:1px 6px;cursor:pointer",
  tune: "display:flex;gap:8px;align-items:center;padding:0 0 4px 8px;font-size:11px;opacity:.85",
  tuneLabel: "display:flex;gap:3px;align-items:center;min-width:0",
  slider: "width:56px;min-width:0;margin:0",
};
const GROUPS = [["axis", "Axes"], ["rate", "While held"], ["button", "Buttons"]];
export const NO_CONTROLLER = "No controller connected. Plug one in and press any button on it — browsers reveal a controller only after its first input.";

/**
 * The binding screen, drawn into `container`: a section for each connected device, a row for each
 * control with what it is bound to in words, a live bar of the processed value (so a dead zone
 * and a curve can be seen working), Set (waits for the next input on that device), Clear, and for
 * an axis Invert and the dead-zone and curve sliders.
 *
 * `getPads` is `() => navigator.getGamepads()`. `storage` is `localStorage` or anything like it;
 * the screen also keeps what it changes in memory, so rebinding works where storage is refused.
 * `onChange(bindingsById)` is called with the bindings of every device the screen has shown, in
 * the shape `readPads` takes. The screen runs no loop of its own: the page calls `tick()` each
 * frame while it is open, and that is also what notices a device plugged in or pulled out.
 * Device ids are untrusted text and are only ever set as `textContent`.
 */
export function createBindingScreen(container, { getPads, storage, onChange, doc = globalThis.document } = {}) {
  let current = {}, rows = [], shown = null, capture = null;
  const el = (tag, css, text) => { const e = doc.createElement(tag); if (css) e.style.cssText = css; if (text != null) e.textContent = text; return e; };
  const button = (text, title, onClick) => { const b = el("button", CSS.button, text); b.type = "button"; b.title = title; b.addEventListener("click", onClick); return b; };
  const pads = () => { try { return connectedPads(getPads?.()); } catch { return []; } };
  const signature = (list) => list.map((p) => `${p.index}\n${p.id}\n${p.mapping}`).join("\n\n");
  const bindingsOf = (pad) => {
    const id = String(pad.id);
    if (!own(current, id)) current = put(current, id, loadBindings(storage, pad));
    return own(current, id);
  };
  const store = (pad, bindings, save = true) => {
    current = put(current, String(pad.id), bindings);
    if (save) saveBindings(storage, pad, bindings);
    onChange?.(current);
  };
  const capturing = (pad, name) => capture !== null && capture.index === pad.index && capture.id === pad.id && capture.name === name;
  const relabel = () => { for (const r of rows) r.words.textContent = capturing(r.pad, r.name) ? `Waiting: ${CONTROLS[r.name].hint}…` : describeBinding(bindingsOf(r.pad)[r.name], r.pad); };

  function slider(title, min, max, step, value, onInput, onDone) {
    const label = el("label", CSS.tuneLabel, title);
    const input = el("input", CSS.slider);
    input.type = "range"; input.min = String(min); input.max = String(max); input.step = String(step); input.value = String(value);
    input.title = title;
    input.addEventListener("input", () => onInput(num(input.value)));
    input.addEventListener("change", onDone);
    label.append(input);
    return label;
  }

  function addRow(section, pad, name) {
    const bindings = bindingsOf(pad), b = bindings[name], c = CONTROLS[name];
    const row = el("div", CSS.row);
    const text = el("div", "min-width:0"), words = el("div", CSS.muted);
    text.append(el("div", "", c.label), words);
    const track = el("div", CSS.track), fill = el("div", CSS.fill);
    track.append(fill);
    const waiting = capturing(pad, name);
    const set = button(waiting ? "Cancel" : "Set", waiting ? "Stop waiting" : `Bind ${c.label}: click, then ${c.hint}`, () => {
      const live = pads().find((p) => p.index === pad.index) ?? pad;
      capture = waiting ? null : { index: pad.index, id: pad.id, name, before: snapshot(live) };
      render(pads());
    });
    const clear = button("Clear", `Unbind ${c.label}`, () => { if (capturing(pad, name)) capture = null; store(pad, { ...bindingsOf(pad), [name]: null }); render(pads()); });
    row.append(text, track, set, clear);
    section.append(row);
    rows.push({ pad, name, words, fill, last: null });
    if (c.kind !== "axis" || b?.axis == null) return;
    // Sliders change the binding in place and do not redraw, or the thumb would be destroyed mid-drag.
    const change = (patch, save) => { store(pad, { ...bindingsOf(pad), [name]: { ...bindingsOf(pad)[name], ...patch } }, save); relabel(); };
    const tune = el("div", CSS.tune);
    const invert = el("label", CSS.tuneLabel), box = el("input");
    box.type = "checkbox"; box.checked = b.invert === true; box.title = `Invert ${c.label}`;
    box.addEventListener("change", () => change({ invert: box.checked === true }, true));
    invert.append(box, "Invert");
    tune.append(invert,
      slider("Dead", 0, 0.5, 0.01, b.deadzone, (v) => change({ deadzone: clamp(v, 0, 0.5) }, false), () => change({}, true)),
      slider("Curve", 0, 1, 0.05, b.curve, (v) => change({ curve: clamp(v, 0, 1) }, false), () => change({}, true)));
    section.append(tune);
  }

  function render(list) {
    shown = signature(list);
    rows = [];
    const root = el("div", CSS.root);
    if (list.length === 0) root.append(el("div", CSS.note, NO_CONTROLLER));
    for (const pad of list) {
      const section = el("div", CSS.device), head = el("div", CSS.head), title = el("div", "min-width:0");
      title.append(el("div", CSS.name, shortId(pad.id)), el("div", CSS.muted, padKind(pad)));
      head.append(title, button("Reset to defaults", "Put back this device's default bindings", () => {
        if (capture?.index === pad.index) capture = null;
        store(pad, resetBindings(storage, pad), false);
        render(pads());
      }));
      section.append(head);
      for (const [kind, heading] of GROUPS) {
        section.append(el("div", CSS.group, heading));
        for (const name of NAMES) if (CONTROLS[name].kind === kind) addRow(section, pad, name);
      }
      root.append(section);
    }
    container.replaceChildren(root);
    relabel();
  }

  function tick() {
    const list = pads();
    if (signature(list) !== shown) {
      if (capture && !list.some((p) => p.index === capture.index && p.id === capture.id)) capture = null;
      render(list);
    }
    const byIndex = new Map(list.map((p) => [p.index, p]));
    if (capture) {
      const pad = byIndex.get(capture.index);
      const found = pad ? detectInput(capture.before, snapshot(pad)) : null;
      const made = found ? bindingFrom(capture.name, found, bindingsOf(pad)[capture.name], pad) : null;
      if (made) { const { name } = capture; capture = null; store(pad, { ...bindingsOf(pad), [name]: made }); render(list); }
    }
    for (const r of rows) {
      const pad = byIndex.get(r.pad.index);
      const v = pad ? readControl(pad, r.name, bindingsOf(r.pad)[r.name]) : 0;
      if (v === r.last) continue;
      r.last = v;
      // A signed control grows from the middle of the track, the others from its left end.
      const signed = CONTROLS[r.name].signed === true;
      r.fill.style.left = `${signed ? Math.min(50, 50 + 50 * v) : 0}%`;
      r.fill.style.width = `${Math.abs(v) * (signed ? 50 : 100)}%`;
    }
  }

  render(pads());
  return {
    tick,
    refresh() { render(pads()); },
    destroy() { capture = null; rows = []; shown = null; container.replaceChildren(); },
  };
}
