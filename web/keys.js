// Every key the flight page takes, as one table. The page's key handler looks its keys up here and the key-help
// sheet is drawn from the same rows, so the help cannot say one thing while the handler does another. Pure: no DOM.
//
// A row is one line of the help:
//   group   the heading it is listed under
//   keys    how the keys are printed
//   does    what they do, in plain words
//   codes   { [KeyboardEvent.code]: argument }
//   hold    true: the keys act for as long as they are down. The argument is then a list of [name, value] pairs,
//           summed over the keys held (`heldValues`): axes -1..1 (pitch positive is pull, roll and rudder positive
//           right, throttle and trim and mixture as rates), brakes and the starter 0 or 1.
//   act     for a key that acts once per press: the name of the page's action, called with the argument
//   shift   true: only with Shift; false: only without; absent: either (the action is told which)
//   repeat  true: a held key repeats the action (a knob being turned)
//   main    true: one of the dozen to fly with, shown first; the others are under "All keys"
//   only    "c172" or "sr71": a key that one aircraft has and the other does not
//
// Where two rows could take a key, the first that matches wins (Shift+B before B).

export const KEYS = Object.freeze([
  { main: true, group: "Fly", keys: "Arrows", does: "Yoke: down pulls, up pushes, left and right roll. A tap is a small input. Let go and the Cessna stays as you put it (attitude hold); the SR-71's yoke centres", hold: true,
    codes: { ArrowDown: [["pitch", 1]], ArrowUp: [["pitch", -1]], ArrowRight: [["roll", 1]], ArrowLeft: [["roll", -1]] } },
  { group: "Fly", keys: "A  D", does: "Rudder left and right (they take the pedals from the auto-rudder while held)", hold: true,
    codes: { KeyA: [["rudder", -1]], KeyD: [["rudder", 1]] } },
  { main: true, group: "Fly", keys: "W  S", does: "Throttle up and down (hold)", hold: true, codes: { KeyW: [["throttle", 1]], KeyS: [["throttle", -1]] } },
  { main: true, group: "Fly", keys: "[  ]", does: "Trim nose down and nose up: a tap is a small step, holding runs the wheel", hold: true,
    codes: { BracketLeft: [["trim", -1]], BracketRight: [["trim", 1]] } },
  { main: true, group: "Fly", keys: "G  Y", does: "Flaps down and up a notch (0, 10, 20, 30 degrees)", act: "flaps", codes: { KeyG: 1, KeyY: -1 }, only: "c172" },
  { group: "Fly", keys: "Shift+\\", does: "Attitude hold on or off. On: the arrows set the pitch and the bank, and they stay when you let go (near level the wings level themselves). Off: the yoke centres when you let go", act: "keyHold", shift: true, codes: { Backslash: null }, only: "c172" },
  { group: "Fly", keys: "\\", does: "Auto-rudder on or off: it holds the centreline on the ground and the ball in the air", act: "assist", shift: false, codes: { Backslash: null } },
  { group: "Fly", keys: "Backspace", does: "Mouse yoke on or off: the mouse moves the yoke, a click centres it, Escape lets the mouse go", act: "mouseYoke", codes: { Backspace: null } },
  { main: true, group: "Fly", keys: "Q", does: "Autopilot on or off: it holds the heading and the height; the yoke takes the airplane back", act: "autopilot", codes: { KeyQ: null }, only: "c172" },
  { main: true, group: "Fly", keys: "Q", does: "Autopilot on or off: it holds the heading, and the Mach number or the pitch; the yoke moves its targets", act: "autopilot", codes: { KeyQ: null }, only: "sr71" },

  { group: "Brakes", keys: "Shift+B", does: "Parking brake on or off", act: "parkingBrake", shift: true, codes: { KeyB: null } },
  { main: true, group: "Brakes", keys: "B", does: "Both brakes (hold)", hold: true, shift: false, codes: { KeyB: [["brakeLeft", 1], ["brakeRight", 1]] } },
  { group: "Brakes", keys: ",  .", does: "Left and right brake (hold)", hold: true, codes: { Comma: [["brakeLeft", 1]], Period: [["brakeRight", 1]] } },

  { group: "Engine and systems", keys: "Z  X", does: "Mixture richer and leaner (hold)", hold: true, codes: { KeyZ: [["mixture", 1]], KeyX: [["mixture", -1]] }, only: "c172" },
  { group: "Engine and systems", keys: "H", does: "Carburettor heat on or off", act: "carbHeat", codes: { KeyH: null }, only: "c172" },
  { group: "Engine and systems", keys: "N", does: "Magnetos: both, left, right, off", act: "magnetos", codes: { KeyN: null }, only: "c172" },
  { group: "Engine and systems", keys: "U", does: "Fuel selector: both, left, right, off", act: "fuel", codes: { KeyU: null }, only: "c172" },
  { group: "Engine and systems", keys: "E", does: "Starter (hold)", hold: true, codes: { KeyE: [["starter", 1]] }, only: "c172" },
  { main: true, group: "Engine and systems", keys: "G", does: "Landing gear up or down", act: "sr71", codes: { KeyG: "KeyG" }, only: "sr71" },
  { group: "Engine and systems", keys: "K", does: "Drag chute; again to jettison it", act: "sr71", codes: { KeyK: "KeyK" }, only: "sr71" },
  { group: "Engine and systems", keys: "H", does: "Stability augmentation on or off", act: "sr71", codes: { KeyH: "KeyH" }, only: "sr71" },
  { group: "Engine and systems", keys: "U", does: "Inlet unstart test (left inlet)", act: "sr71", codes: { KeyU: "KeyU" }, only: "sr71" },
  { group: "Engine and systems", keys: "N", does: "Inlet restart switch", act: "sr71", codes: { KeyN: "KeyN" }, only: "sr71" },

  { group: "Instruments and radio", keys: "K", does: "Set the directional gyro to the compass", act: "cageDg", codes: { KeyK: null }, only: "c172" },
  { group: "Instruments and radio", keys: "V", does: "Nav mode: VOR, ILS, GPS (Shift: back)", act: "navMode", codes: { KeyV: null }, only: "c172" },
  { group: "Instruments and radio", keys: "`", does: "Next station (Shift: the one before)", act: "navStation", codes: { Backquote: null }, only: "c172" },
  { group: "Instruments and radio", keys: ";  '", does: "OBS down and up a degree (Shift: ten)", act: "obs", repeat: true, codes: { Semicolon: -1, Quote: 1 }, only: "c172" },
  { group: "Instruments and radio", keys: "J", does: "GPS direct-to from here", act: "directTo", codes: { KeyJ: null }, only: "c172" },
  { group: "Instruments and radio", keys: "-  =", does: "Altimeter setting down and up", act: "altimeter", shift: false, repeat: true, codes: { Minus: -1, Equal: 1 } },
  { group: "Instruments and radio", keys: "I", does: "Instruments on or off", act: "instruments", codes: { KeyI: null } },

  { main: true, group: "Flight", keys: "Space", does: "Pause and resume", act: "pause", codes: { Space: null } },
  { main: true, group: "Flight", keys: "R", does: "Reset: start this flight again", act: "reset", codes: { KeyR: null } },
  { group: "Flight", keys: "F", does: "Switch between the runway and final approach", act: "switchStart", codes: { KeyF: null } },
  { group: "Flight", keys: "P", does: "Replay the flight so far", act: "replay", codes: { KeyP: null } },
  { group: "Flight", keys: "L", does: "The flight's log", act: "log", codes: { KeyL: null } },
  { main: true, group: "Flight", keys: "O", does: "Copy a link to this instant", act: "copyLink", codes: { KeyO: null } },
  { group: "Flight", keys: "T", does: "Time of day, one hour later", act: "time", codes: { KeyT: null } },

  { main: true, group: "View and page", keys: "C", does: "Next view: cockpit, chase, tower, eye", act: "view", codes: { KeyC: null } },
  { main: true, group: "View and page", keys: "F2 / F3 / F4", does: "Instruments, power controls or radios. Drag knobs vertically. Repeat or Esc to return", act: "focus", codes: { F2: "panel", F3: "power", F4: "radios", Numpad5: "panel", Numpad2: "power", Numpad3: "radios" }, only: "c172" },
  { group: "View and page", keys: "Num 4 / 6", does: "Look left or right. Repeat to face forward", act: "glance", codes: { Numpad4: -1, Numpad6: 1 }, only: "c172" },
  { group: "View and page", keys: "PgUp  PgDn", does: "Seat up and down a centimetre (cockpit view)", act: "seat", repeat: true, codes: { PageUp: 1, PageDown: -1 }, only: "c172" },
  { group: "View and page", keys: "Home  End", does: "Lean towards the panel and sit back (cockpit view)", act: "lean", repeat: true, codes: { Home: 1, End: -1 }, only: "c172" },
  { group: "View and page", keys: "Shift+=  Shift+-", does: "Zoom in and out; the eye stays where it is (cockpit view)", act: "zoom", shift: true, repeat: true, codes: { Equal: 1, Minus: -1 }, only: "c172" },
  { main: true, group: "View and page", keys: "M", does: "The Flight sheet", act: "menu", codes: { KeyM: null } },
  { group: "View and page", keys: "?  F1", does: "This list of keys", act: "help", codes: { Slash: null, F1: null } },
  { group: "View and page", keys: "Escape", does: "Close a sheet; let the mouse go", act: "escape", codes: { Escape: null } },
]);

const suits = (row, vehicle) => !row.only || row.only === vehicle;
const shiftOk = (row, shift) => row.shift === undefined || row.shift === !!shift;

/** The row that takes `code` (with or without Shift) in `vehicle` ("c172" or "sr71"), or null. */
export function keyRow(code, shift = false, vehicle = "c172") {
  for (const row of KEYS) if (suits(row, vehicle) && shiftOk(row, shift) && Object.hasOwn(row.codes, code)) return row;
  return null;
}

/** A key that acts once per press: { act, arg, repeat } for the page's action table, or null (a held key, or no key). */
export function pressFor(code, shift = false, vehicle = "c172") {
  const row = keyRow(code, shift, vehicle);
  return row && !row.hold ? { act: row.act, arg: row.codes[code], repeat: row.repeat === true } : null;
}

/** Whether `code` is a key that acts while held (so the page keeps it in its set of keys down). */
export function isHoldKey(code, shift = false, vehicle = "c172") {
  return keyRow(code, shift, vehicle)?.hold === true;
}

/** The names a held key drives, e.g. BracketLeft: [["trim", -1]]; [] for any other key. */
export function holdPairs(code, vehicle = "c172") {
  for (const row of KEYS) if (row.hold && suits(row, vehicle) && Object.hasOwn(row.codes, code)) return row.codes[code];
  return [];
}

/** Every name a held key can drive, at rest. */
const REST = Object.freeze({ pitch: 0, roll: 0, rudder: 0, throttle: 0, trim: 0, mixture: 0, brakeLeft: 0, brakeRight: 0, starter: 0 });

/**
 * What the keys held ask for: `down` is the set (or array) of codes that are down. Opposite keys cancel (both
 * arrows held is no input), and nothing exceeds one.
 */
export function heldValues(down, vehicle = "c172") {
  const out = { ...REST };
  for (const code of down) for (const [name, value] of holdPairs(code, vehicle)) out[name] += value;
  for (const name of Object.keys(out)) out[name] = Math.max(-1, Math.min(1, out[name]));
  return out;
}

/** The help sheet's content: [{ group, rows: [{ keys, does, main? }] }] in the table's order, for one aircraft. */
export function helpGroups(vehicle = "c172") {
  const out = [];
  for (const row of KEYS) {
    if (!suits(row, vehicle)) continue;
    let g = out.find((x) => x.group === row.group);
    if (!g) out.push(g = { group: row.group, rows: [] });
    g.rows.push({ keys: row.keys, does: row.does, ...(row.main ? { main: true } : {}) });
  }
  return out;
}

/** Every code the page takes in `vehicle`: the keys whose browser default it prevents. */
export function allCodes(vehicle = "c172") {
  const out = new Set();
  for (const row of KEYS) if (suits(row, vehicle)) for (const code of Object.keys(row.codes)) out.add(code);
  return out;
}

/** What a finger does, for the same sheet on a touch screen: [[where, what]]. */
export const TOUCH = Object.freeze([
  ["Drag", "Fly: down pulls the nose up, sideways banks"], ["Right edge", "Throttle"], ["DN, UP", "Trim: hold to run the wheel"],
  ["BRAKE", "Hold to stop, once you're on the ground. Held on for a second after that, it stays on; a tap lets it off"], ["Drag sideways, slowly on the ground", "Steer the nosewheel"],
  ["SYS", "Autopilot, faster time, engine, fuel"], ["Drag the sky", "Look around: it comes back when you let go"], ["Tap the panel", "Come closer, to use its knobs and levers"],
]);
