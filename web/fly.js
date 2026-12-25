// What the flight page needs to put the pilot's devices on the aircraft, apart from the virtual yoke and the
// auto-rudder themselves (pilot.js) and the gamepad reader (gamepad.js): the reference speed for the yoke's shaping,
// the trim keys, the runways as the auto-rudder wants them, whether the auto-rudder is on, the mouse as a yoke, the
// words of the briefing, and the small control-position indicator. Everything but `drawControls` is pure, and that
// takes a 2D context in CSS pixels; nothing here touches the DOM, the core or storage at module level.

const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const KT = 0.514444, FT = 0.3048;

/**
 * A spring-centred axis from a drag: `deadzone` is the share of the travel that stays zero, and past it the curve
 * the touch stick has always had, soft in the middle and full at the stop: u (0.45 + 0.55 u^2). `x` is -1..1.
 */
export function shape(x, deadzone = 0) {
  if (!Number.isFinite(x)) return 0;
  const s = Math.sign(x), a = Math.min(1, Math.abs(x)), dz = deadzone > 0 && deadzone < 1 ? deadzone : 0;
  if (a <= dz) return 0;
  const u = (a - dz) / (1 - dz);
  return s * u * (0.45 + 0.55 * u * u);
}

// ---- The yoke's reference speed --------------------------------------------------------------------------------

/**
 * Rotation speed by vehicle, KIAS: the speed at which the keyboard yoke (pilot.js) has its full throw; faster than
 * this a key commands less. C172P: 55 (POH section 4, normal take-off). SR-71A: 210, the flight manual's take-off speed
 * (T.O. SR-71A-1 fig 2-6: the wheels leave there). The nose comes up from 180 (sr71-page.js brief), where the throw is full too.
 */
export const ROTATE_KT = Object.freeze({ c172: 55, sr71: 210 });

/** Dynamic pressure at the rotation speed at sea level, Pa: the `qRef` of pilot.js stepYoke. */
export function qRefFor(vehicle) {
  const v = (ROTATE_KT[vehicle] ?? ROTATE_KT.c172) * KT;
  return 0.5 * 1.225 * v * v;
}

// ---- Trim keys -------------------------------------------------------------------------------------------------

/**
 * The trim keys ([ and ]) and buttons. A tap is one small step, `tap` of the wheel's -1..1 (CHOSEN: five counts of
 * the core's thousandths, a change in trimmed speed of a knot or two in the 172). Held longer than `delay` seconds
 * (CHOSEN: longer than a deliberate tap) the wheel runs at `rate` per second (CHOSEN: stop to stop in 17 s, about
 * what a hand rolling a 172's wheel does; fast enough to retrim for flaps, slow enough to stop where wanted).
 */
export const TRIM = Object.freeze({ tap: 0.005, rate: 0.12, delay: 0.3 });

/** The trim keys at rest. */
export const createTrimKey = () => ({ dir: 0, held: 0 });

/**
 * One frame of a held trim key: `dir` is -1 (nose down), 0 or 1 (nose up). Returns the change in trim for this
 * frame from holding. The tap's own step is `trimTap`, taken when the key goes down, so a key pressed and let go
 * between two frames still trims.
 */
export function stepTrimKey(t, dir, dt) {
  dir = Math.sign(dir);
  if (dir === 0 || dir !== t.dir) { t.dir = dir; t.held = 0; if (dir === 0) return 0; }
  const before = t.held;
  t.held += dt;
  if (t.held <= TRIM.delay) return 0;
  return dir * TRIM.rate * (t.held - Math.max(before, TRIM.delay));
}

/** The step of one tap in direction `dir`. */
export const trimTap = (dir) => Math.sign(dir) * TRIM.tap;

// ---- Runways for the auto-rudder ----------------------------------------------------------------------------------

const RAD = Math.PI / 180;
// WGS-84.
const A = 6378137, E2 = 6.69437999014e-3;

/**
 * Every runway of a world manifest (`manifest.airports[].runways[]`, bake/airport.py: each with two `ends` in
 * degrees and a `width_ft`) as { a: { lat, lon }, b: { lat, lon } (radians), width (metres), id }. Built once per
 * world. A runway without two located ends is left out.
 */
export function runwayList(manifest) {
  const out = [];
  for (const airport of manifest?.airports ?? []) {
    for (const r of airport.runways ?? []) {
      const [p, q] = r.ends ?? [];
      if (![p?.lat, p?.lon, q?.lat, q?.lon].every(Number.isFinite)) continue;
      // A runway with no width given is taken as 75 ft, the narrowest paved runway NASR commonly lists.
      const width = (Number.isFinite(r.width_ft) && r.width_ft > 0 ? r.width_ft : 75) * FT;
      out.push({ a: { lat: p.lat * RAD, lon: p.lon * RAD }, b: { lat: q.lat * RAD, lon: q.lon * RAD }, width, id: `${airport.id} ${r.id}` });
    }
  }
  return out;
}

/** How far from the aircraft a runway end may be and still be considered, metres. CHOSEN: longer than any runway. */
export const RUNWAY_RANGE = 6000;

/**
 * The runways near the aircraft in its own local frame, as pilot.js groundLine takes them: { a: [north, east],
 * b: [north, east], width } in metres with the aircraft at [0, 0]. `lat` and `lon` are the aircraft's, radians.
 * Equirectangular about the aircraft with the ellipsoid's radii of curvature there: the map is linear and keeps the
 * origin, so the distance of the aircraft from a centreline it stands near is right to a few millimetres.
 */
export function localRunways(list, lat, lon, range = RUNWAY_RANGE) {
  const s = Math.sin(lat), w = Math.sqrt(1 - E2 * s * s);
  const north = A * (1 - E2) / (w * w * w), east = A / w * Math.cos(lat);
  const wrap = (d) => d - 2 * Math.PI * Math.round(d / (2 * Math.PI));
  const local = (p) => [(p.lat - lat) * north, wrap(p.lon - lon) * east];
  const out = [];
  for (const r of list) {
    const a = local(r.a), b = local(r.b);
    if (Math.min(Math.hypot(a[0], a[1]), Math.hypot(b[0], b[1])) > range) continue;
    out.push({ a, b, width: r.width, id: r.id });
  }
  return out;
}

// ---- Whether the auto-rudder is on --------------------------------------------------------------------------------

/**
 * The auto-rudder's default from the devices present: on for a pilot with no proportional rudder (a keyboard, a
 * touch screen, a gamepad or stick with no rudder axis bound), off when there is one. `has` is gamepad.js
 * readPads' `has`, or nothing when no device has been read.
 */
export const assistDefault = (has) => !(has?.rudderAxis === true);

/**
 * Whether the auto-rudder flies: what the page was told for this load (`session`, true or false), else the pilot's
 * own stored choice (`stored`), else the default from the devices. Null and undefined mean "not said".
 */
export function assistWanted({ session = null, stored = null, has = null } = {}) {
  if (typeof session === "boolean") return session;
  if (typeof stored === "boolean") return stored;
  return assistDefault(has);
}

/** Device-local settings (never in a link): the keys in `localStorage`. */
export const SETTING_KEYS = Object.freeze({ assist: "gradsim.assist.v1", mouseYoke: "gradsim.mouseyoke.v1", runwayLights: "gradsim.runwaylights.v1", keyHold: "gradsim.keyhold.v1", volume: "gradsim.volume.v1", mute: "gradsim.mute.v1", motion: "gradsim.motion.v1", pilotHeight: "gradsim.pilotheight.v1", pilotSitting: "gradsim.pilotsitting.v1" });

/** A stored on/off choice: true, false, or null when nothing (or nothing readable) was stored. */
export function loadChoice(storage, key) {
  try { const v = storage?.getItem?.(key); return v === "on" ? true : v === "off" ? false : null; } catch { return null; }
}

/** Keeps an on/off choice; null forgets it. False when the storage would not take it. */
export function saveChoice(storage, key, on) {
  try { if (on === null) storage.removeItem(key); else storage.setItem(key, on ? "on" : "off"); return true; } catch { return false; }
}

// ---- The mouse (and a finger) as a yoke -----------------------------------------------------------------------------

/**
 * A drag: full throw `radius` px from where the pointer went down, with a dead zone at the centre so a click that
 * wanders a few pixels is no input and the centre can be found again. In pointer-lock flying the mouse moves the
 * yoke itself, which stays where it is put: full throw is `lockRadius` px of travel from the centre. All CHOSEN:
 * 70 px is the touch stick's size since the first version; 8 % of it is 6 px, a mouse's or a thumb's resting
 * wander; 220 px keeps a full aileron throw inside a wrist's movement at an ordinary pointer speed.
 */
export const MOUSE = Object.freeze({ radius: 70, dead: 0.08, lockRadius: 220 });

/** A drag of (dx, dy) px from where it began, as raw yoke travel { x, y } in -1..1 (y positive is down, a pull). */
export const dragTravel = (dx, dy, radius = MOUSE.radius) => ({ x: clamp(dx / radius, -1, 1), y: clamp(dy / radius, -1, 1) });

/** Pointer-lock flying: the yoke's travel after the mouse moved (mx, my) px. It does not centre by itself. */
export const lockTravel = (pos, mx, my, radius = MOUSE.lockRadius) => ({ x: clamp(pos.x + mx / radius, -1, 1), y: clamp(pos.y + my / radius, -1, 1) });

/** Raw travel to control positions: { pitch (pull positive), roll (right positive) }. */
export const travelToYoke = (pos, dead = MOUSE.dead) => ({ pitch: shape(pos.y, dead), roll: shape(pos.x, dead) });

/** Raw travel to the hand's (pilot.js stepHand, which has the curve): linear past the dead centre, -1..1. */
export const travelToHand = (pos, dead = MOUSE.dead) => {
  const lin = (x) => { const a = Math.min(1, Math.abs(x)); return a <= dead ? 0 : Math.sign(x) * (a - dead) / (1 - dead); };
  return { pitch: lin(pos.y), roll: lin(pos.x) };
};

// ---- The device in hand, and the briefing ---------------------------------------------------------------------------

/**
 * What the pilot is flying with, for the briefing and the checks: "gamepad" when a stick is connected, "mouse" in
 * pointer-lock flying, "touch" on a screen without a fine pointer, else "keyboard".
 */
export function deviceOf({ stick = false, locked = false, coarse = false } = {}) {
  return stick ? "gamepad" : locked ? "mouse" : coarse ? "touch" : "keyboard";
}

/**
 * The briefing: a few plain lines that are enough to fly from this start with the device present.
 * `device`: deviceOf's answer; `start`: "runway", "final", or anything else for a flight that begins in the air somewhere;
 * `vehicle`: "c172"; `assist`: whether the auto-rudder is on; `elevationFt`: the field's; `runway`: its name;
 * `finalKt`: the speed a final start begins at; `flapsDeg`: the flaps it begins with (above zero: it starts trimmed
 * on the glide path, spawn-trim.js, and the words say so).
 */
export function briefFor({ device = "keyboard", start = "runway", vehicle = "c172", assist = true, elevationFt = null, runway = "", finalKt = 70, flapsDeg = 0 } = {}) {
  const vr = ROTATE_KT[vehicle] ?? ROTATE_KT.c172;
  const field = Number.isFinite(elevationFt) ? `Field elevation ${elevationFt.toFixed(0)} ft. ` : "";
  const feet = assist ? "The rudder is flown for you" : "The rudder is yours";
  const pedals = assist ? `${feet} (\\ turns that off; A and D are the pedals).` : `${feet}: A and D, or your pedals (\\ turns the auto-rudder on).`;
  if (start !== "runway" && start !== "final") {
    // In the air somewhere (a link to a place): there is no runway ahead to talk about, only the controls.
    if (device === "touch") return ["In flight. Drag anywhere to fly: down pulls. The throttle is on the right edge.", `${feet}; the trim rocker is at the bottom right. The flight waits until you tap Fly.`];
    const hands = device === "gamepad" ? "The stick flies (back is pull); the triggers or the lever are the power."
      : device === "mouse" ? "The mouse is the yoke (back is pull, click centres it). W and S: power." : "Arrows: yoke (down is pull). W and S: power.";
    return [`In flight. ${hands} [ and ]: trim.`, `${pedals} ?: all keys. F: start on the runway instead.`, "The flight waits: Space or Enter starts it."];
  }
  const onFinal = start === "final";
  const out = `On final for runway ${runway}, a mile out${flapsDeg ? `, trimmed at ${finalKt} kt with flaps ${flapsDeg}` : ` at ${finalKt} kt`}.`;
  const land = flapsDeg ? "It holds the glide path as it is: keep the wings level and aim at the numbers; over the threshold close the throttle" : "Hold about 65 kt and aim at the numbers; over the threshold close the throttle";
  if (device === "touch") {
    return onFinal
      ? [`${out} Drag anywhere to fly: down pulls. The throttle is on the right edge.`,
        `${flapsDeg ? "" : "Flaps are at the bottom: 10, then 20. "}${land} and pull gently.`,
        `${feet}. Hold BRAKE to stop. The flight waits until you tap Fly.`]
      : [`${field}Drag anywhere to fly: down pulls. The throttle is on the right edge: push it to the top.`,
        `Pull gently at ${vr} kt and climb at 73 kt. ${feet}; the trim rocker is at the bottom right.`,
        "Flaps and BRAKE are at the bottom; mixture, magnetos and fuel under Systems. The flight waits until you tap Fly."];
  }
  if (device === "gamepad") {
    return onFinal
      ? [`${out} The stick flies (back is pull); the triggers or the lever are the power.`,
        `G: flaps down a notch (d-pad right on a gamepad). ${land} and pull gently.`,
        `${pedals} B or the A button: brakes. ? lists every key; the menu has the controller's bindings.`,
        "The flight waits: Space, Enter or Start begins it."]
      : [`${field}The stick flies (back is pull). Full power: the right trigger or the lever, or hold W.`,
        `Pull gently at ${vr} kt and climb at 73 kt. Trim: the d-pad or the hat, or [ and ].`,
        `${pedals} B or the A button: brakes. ? lists every key; the menu has the controller's bindings.`,
        "The flight waits: Space, Enter or Start begins it."];
  }
  const yoke = device === "mouse" ? "The mouse is the yoke (back is pull, click centres it); the arrows work too." : "Arrows: yoke (down is pull). A tap is a small input.";
  return onFinal
    ? [`${out} ${yoke} W and S: power.`,
      `G: flaps down a notch (Y: up). ${land} (hold S) and pull gently. B: brakes.`,
      `${pedals} [ and ]: trim. ?: all keys. F: back to the runway.`,
      "The flight waits: Space or Enter starts it."]
    : [`${field}Hold W for full power. ${yoke}`,
      `Pull gently at ${vr} kt and climb at 73 kt. [ and ]: trim. G and Y: flaps. B: brakes.`,
      `${pedals} ?: all keys. F: start on final instead. R: start again.`,
      "The flight waits: Space or Enter starts it."];
}

/**
 * One line for the annunciation row when the start is switched in flight (F, or the menu): short, because it is
 * shown at the top edge and never over the view. `flapsDeg`: the flaps a final start begins with.
 */
export function startHint({ start = "runway", device = "keyboard", runway = "", finalKt = 65, flapsDeg = 0, vehicle = "c172" } = {}) {
  const vr = ROTATE_KT[vehicle] ?? ROTATE_KT.c172;
  if (start === "runway") return device === "touch" ? `RWY ${runway}: FULL THROTTLE, PULL AT ${vr} KT` : `RWY ${runway}: HOLD W, PULL AT ${vr} KT`;
  const set = `FINAL RWY ${runway}: ${finalKt} KT${flapsDeg ? `, FLAPS ${flapsDeg}` : ""}`;
  return device === "touch" ? set : `${set}. S: LESS POWER`;
}

// ---- The view's centre is kept clear ---------------------------------------------------------------------------------

/**
 * The part of the screen nothing of the HUD may cover: the middle 40 % of the width and the middle 50 % of the
 * height, where the runway, its lights and the horizon ahead are on final (CHOSEN: the owner's standard is a sight
 * picture with nothing on it; tapes and readouts live at the edges). In a cockpit view the picture ends at the
 * glareshield: with `sill` (its screen y) the region stops there, and the panel below is the airframe's.
 */
export function keepOut(W, H, sill = null) {
  const y = 0.25 * H, bottom = sill === null ? 0.75 * H : Math.min(0.75 * H, sill);
  return { x: 0.3 * W, y, w: 0.4 * W, h: Math.max(0, bottom - y) };
}

/**
 * Where the flight display's bank scale goes (pfd.js bankArc draws inside whatever box it is given): small, at the
 * bottom, to the left of the control indicator and its words, instead of over the boresight.
 */
export function bankRect(layout, W, H) {
  const box = indicatorBox(indicatorRect(layout, W, H)), w = 96, h = 48;
  return { x: box.x - 8 - w, y: box.y + box.h - h, w, h };
}

/**
 * The flight display's elements (panel.js layout.items) with the middle of the view cleared: the bank scale moved
 * to the bottom edge, and an engine strip that would reach into the middle cut short of it, or left out when what
 * remains is too narrow to read (under 180 pt: a phone on its side), in which case `rpmCaption` asks the page for
 * the engine speed as a caption instead. Other layouts' items are returned as they are.
 */
export function hudItems(layout, W, H) {
  if (layout.kind !== "pfd") return { items: layout.items, rpmCaption: false };
  const items = { ...layout.items, bankArc: bankRect(layout, W, H) }, keep = keepOut(W, H), e = items.engine;
  let rpmCaption = false;
  if (e && e.x < keep.x + keep.w && keep.x < e.x + e.w && e.y < keep.y + keep.h && keep.y < e.y + e.h) {
    const w = keep.x - 4 - e.x;
    if (w >= 180) items.engine = { ...e, w }; else { delete items.engine; rpmCaption = true; }
  }
  return { items, rpmCaption };
}

// ---- Whose hands: a finger's controls on the screen, or none -----------------------------------------------------------

/**
 * What the pilot flies with decides whether the screen carries controls for a finger: "touch" (the brake button, the
 * flap selector, the throttle lever and the trim rocker are shown) or "keys" (a keyboard or a controller has them: they are hidden,
 * and their state is told by the indicator, a caption and a passing annunciation). Before any input, the device's
 * pointer decides: a coarse one is a finger.
 */
export const handsDefault = (coarse) => (coarse ? "touch" : "keys");
/** The hands after an input of `kind`: "touch" (a finger or a pen), "key", "pad", or "mouse" (which changes nothing). */
export const handsAfter = (hands, kind) => (kind === "touch" ? "touch" : kind === "key" || kind === "pad" ? "keys" : hands);

/**
 * The brake and the flap selector for a finger. In the landscape cockpit view (panel.js "panel3d") the layout's own
 * column at the left edge stands on the tachometer's side of the panel: there they go to the bottom right instead,
 * left of the throttle lever and the trim rocker: the brake beside a two-by-two flap selector, 88 pt tall, so the
 * block is under the glareshield and not in the view. It must also be right of the six instruments
 * (aircraft/panel-layout.js: centred on the eye, their outer edge 0.137 m to the side). How far that is on the screen
 * depends on the eye's distance from the panel, which this module does not know: CHOSEN, the block starts no nearer
 * the middle than 0.27 of the focal length (the page's F, 0.46 of the diagonal), which is that edge seen from 0.5 m.
 * On a screen too narrow for that the brake goes over the selector instead (narrower, 144 pt tall). Every other
 * layout's row under the left thumb is kept. CHOSEN sizes: 44 pt cells and rows (at 48 the brake lay over a fifth of the ADF on a 6.1 in phone).
 */
export function touchControls(layout, W, H) {
  if (layout.kind !== "panel3d") return { brake: layout.brake, flaps: layout.flaps, thumbs: layout.thumbs };
  const cell = 44, right = layout.trim.x - 18 - 4, bottom = layout.trim.y + layout.trim.h, clear = W / 2 + TOUCH_CLEAR * 0.46 * Math.hypot(W, H);
  // The brake's word needs 64 pt (seen in a browser at 844 x 390: at 48 pt "BRAKE" ran under the flap selector).
  const wide = 64;
  if (right - (2 * cell + 4 + wide) >= clear) {
    const flaps = { x: right - 2 * cell, y: bottom - 88, w: 2 * cell, h: 88, grid: true };
    const brake = { x: flaps.x - 4 - wide, y: flaps.y, w: wide, h: 88 };
    return { brake, flaps, thumbs: { x: brake.x, y: brake.y, w: right - brake.x, h: 88, direction: "row" } };
  }
  const flaps = { x: right - 2 * cell, y: bottom - 88, w: 2 * cell, h: 88, grid: true };
  const brake = { x: flaps.x, y: flaps.y - 4 - 52, w: 2 * cell, h: 52 };
  return { brake, flaps, thumbs: { x: brake.x, y: brake.y, w: 2 * cell, h: bottom - brake.y, direction: "column" } };
}
export const TOUCH_CLEAR = 0.27;

/**
 * The throttle under a finger, in points (6 to the millimetre on a 460 ppi phone). On a 65 kt approach a tenth of the throttle is
 * 260 rpm (test/lever.test.mjs), so at LEVER_TRAVEL a 100 rpm correction is 3 mm of thumb. Full travel at that rate would be 80 mm,
 * more than a thumb has: past the first stretch it quickens, and LEVER_STROKE, 40 mm, is always enough for full or idle.
 */
export const LEVER_TRAVEL = 480, LEVER_STROKE = 240;
/**
 * The throttle (0..1) for a finger that came down on the lever at `y0` with the throttle at `from` and is now at `y`. A touch changes
 * nothing. `top`, `bottom`: how far the finger can go on this glass; where that is less than a stroke, the stroke is that much.
 */
export function leverDrag(from, y0, y, top, bottom) {
  const up = y0 - y, left = up > 0 ? 1 - from : from, room = clamp(up > 0 ? y0 - top : bottom - y0, 1, LEVER_STROKE), d = Math.min(room, Math.abs(up));
  return clamp(from + Math.sign(up) * (d / LEVER_TRAVEL + Math.max(0, left - room / LEVER_TRAVEL) * (d / room) ** 3), 0, 1);
}
const SHORT = 140;
/**
 * Where the power is written while the thumb at `y` hides the lever's own figure: in the end of a long lever that the thumb is not
 * on, and left of a short one's head.
 */
export const leverFigure = ({ x, y: top, w, h }, y) => (h < SHORT ? { x: x - 8 - 48, y: top, w: 48, h: 30 }
  : { x: x + 4, y: y > top + h / 2 ? top + 18 : top + h - 32, w: w - 8, h: 30 });

/** The right end of the mode line's row: the screen's margin, or the throttle where it stands that high. */
const modeRowEnd = ({ topright, lever, fma }) => (lever.y < fma.y + 25 ? lever.x - 8 : topright.x + topright.w);

/**
 * Where the one annunciation goes: on the mode line's row at the top (panel.js `fma`), to the right of whatever
 * mode pills are showing (`pillsRight`: the right edge of the last, or nothing), centred on the screen when there
 * is room. Returns { x (the pill's centre), y, maxW }. The stall warning uses the same place.
 */
export function annunciationSlot(layout, W, pillsRight = null) {
  const left = pillsRight === null ? layout.fma.x : pillsRight + 8, right = modeRowEnd(layout);
  const maxW = Math.max(60, Math.min(340, right - left));
  return { x: clamp(W / 2, left + maxW / 2, Math.max(left + maxW / 2, right - maxW / 2)), y: layout.fma.y - 1, maxW };
}

/**
 * Every rectangle the page's HUD and controls may occupy in `layout` (panel.js layoutPanel, with the bank scale
 * moved by `bankRect`), by name, for the test that none of them is in `keepOut`. `portrait` captions are two short
 * lines; a landscape caption is one.
 */
export function hudRects(layout, W, H, hands = "touch") {
  // The caption's lines (16 pt each): the height and the clock (two lines upright), the engine speed where the strip
  // gave way to it, and the throttle's percent when no lever is drawn.
  const cleared = hudItems(layout, W, H), lines = (H > W ? 2 : 1) + (cleared.rpmCaption ? 1 : 0) + (hands === "keys" ? 1 : 0);
  const out = { ...cleared.items, quick: layout.quick, topright: layout.topright, indicator: indicatorBox(indicatorRect(layout, W, H, hands)),
    modeRow: { x: layout.fma.x, y: layout.fma.y - 1, w: modeRowEnd(layout) - layout.fma.x, h: 26 },
    caption: { x: layout.status.x - 2, y: layout.status.y - 8, w: H > W ? 100 : 180, h: 16 * lines } };
  if (hands === "touch") {
    const t = touchControls(layout, W, H);
    if (layout.lever.h < SHORT) out.leverFigure = leverFigure(layout.lever, 0);
    Object.assign(out, { brake: t.brake, flaps: t.flaps, lever: layout.lever, trim: layout.trim, trimScale: { x: layout.trim.x - 18, y: layout.trim.y, w: 14, h: layout.trim.h } });
  }
  return out;
}

// ---- The control-position indicator ---------------------------------------------------------------------------------

/**
 * Where the indicator goes in a layout of panel.js (`layout`, with the screen's `W` and `H`): a square for the yoke
 * with the trim's scale on its left and the rudder's bar under it, and room for two short words. Small on a phone.
 *   portrait cockpit view   on the yoke's hub, which hides nothing the pilot reads (`layout.hub`); with no hub, at the right edge just
 *                           above the glareshield, the words above it
 *   any landscape layout    at the bottom, left of the trim rocker's own scale, the words to its left
 *   any other portrait      left of the throttle lever, above the engine strip, the words to its left
 * With a finger's controls on the screen (`hands` "touch") in the landscape cockpit view, they have the bottom right
 * (touchControls) and the indicator the bottom left corner, the words above it.
 * Never on the region kept clear for the runway on final, nor on a control or an instrument (test/fly.test.mjs).
 */
export function indicatorRect(layout, W, H, hands = "keys") {
  const size = Math.min(W, H) < 500 ? 44 : 56;
  // Under the square: a gap of 4 and the rudder's bar of 6.
  const under = 10;
  if (layout.kind === "panel3d" && hands === "touch") return { x: layout.quick.x + 2 + 74 - size, y: layout.trim.y + layout.trim.h - under - size, size, words: "above" };
  if (layout.kind === "cockpit" && layout.hub) {
    const [x, y] = layout.hub, tall = size + under;
    // The words are wider than the square and end where it ends: the two together stand in the hub's middle, clear of the tachometer.
    return { x: x - 3, y: Math.min(y - (tall - WORD_H) / 2, (layout.items.engine?.y ?? H) - 4 - tall), size, words: "above" };
  }
  if (layout.kind === "cockpit") return { x: layout.lever.x + layout.lever.w - size, y: layout.lever.y - 10 - 8 - under - size, size, words: "above" };
  // On a narrow desktop the space reserved for touch trim is free. Keep
  // the yoke cue there, clear of the installed instruments.
  if (layout.kind === "panel3d" && W <= H) return { x: layout.trim.x + layout.trim.w - size, y: layout.trim.y + layout.trim.h - under - size, size, words: "above" };
  if (W > H) return { x: layout.trim.x - 14 - 4 - 8 - size, y: layout.trim.y + layout.trim.h - under - size, size, words: "left" };
  return { x: layout.lever.x - 8 - size, y: layout.brake.y - 8 - 52 - 4 - under - size, size, words: "left" };
}

const WORD_W = 74, WORD_H = 13, SCALE_W = 12;

/** Everything `drawControls` may paint for `r`: the square, the trim's scale, the rudder's bar and the words. */
export function indicatorBox(r) {
  // Words above the square are right-aligned to its right edge and may be wider than it.
  const left = r.words === "left" ? r.x - SCALE_W - WORD_W - 4 : Math.min(r.x - SCALE_W, r.x + r.size - WORD_W), top = r.y - (r.words === "above" ? 2 * WORD_H + 4 : 0) - 1;
  return { x: left - 1, y: top, w: r.x + r.size + 2 - left, h: r.y + r.size + 10 + 2 - top };
}

const INK = "#f4f6f8", DIM = "rgba(244,246,248,.64)", FAINT = "rgba(244,246,248,.26)", CYAN = "#3fd0ff", AMBER = "#ffb020";
const FONT = "-apple-system, system-ui, 'SF Pro Text', 'Helvetica Neue', Arial, sans-serif";

/**
 * Draw the indicator at `r` (indicatorRect). `c`: { pitch, roll, rudder, trim } as flown, -1..1 (pull, right wing
 * down, right pedal and nose up positive); `assist`: the auto-rudder is flying the pedals (its bar is cyan);
 * `words`: up to two of [{ text, level: "info" | "caution" }]. Returns the rectangle painted.
 *   The dot is the yoke: down the square is pull, as a hand moves it.
 */
export function drawControls(ctx, r, c, { assist = false, words = [] } = {}) {
  const { x, y, size } = r, half = size / 2, cx = x + half, cy = y + half, lim = (v) => clamp(Number.isFinite(v) ? v : 0, -1, 1);
  ctx.save();
  ctx.fillStyle = "rgba(6,10,16,.5)"; ctx.fillRect(x, y, size, size);
  ctx.strokeStyle = FAINT; ctx.lineWidth = 1; ctx.strokeRect(x + 0.5, y + 0.5, size - 1, size - 1);
  ctx.beginPath(); ctx.moveTo(cx + 0.5, y + 4); ctx.lineTo(cx + 0.5, y + size - 4); ctx.moveTo(x + 4, cy + 0.5); ctx.lineTo(x + size - 4, cy + 0.5); ctx.stroke();
  const travel = half - 5;
  ctx.fillStyle = INK; ctx.beginPath(); ctx.arc(cx + lim(c.roll) * travel, cy + lim(c.pitch) * travel, 4, 0, 2 * Math.PI); ctx.fill();
  // The rudder: a slot under the square, the pedal's position on it; cyan while the auto-rudder is on the pedals.
  const by = y + size + 4;
  ctx.fillStyle = "rgba(6,10,16,.5)"; ctx.fillRect(x, by, size, 6);
  ctx.fillStyle = DIM; ctx.fillRect(Math.round(cx), by, 1, 6);
  ctx.fillStyle = assist ? CYAN : INK; ctx.fillRect(cx + lim(c.rudder) * (half - 4) - 4, by, 8, 6);
  // The trim: a slot on the left, nose up at the top, the take-off mark in the middle (as hud-status.js drawTrimScale).
  const tx = x - 9;
  ctx.fillStyle = "rgba(6,10,16,.5)"; ctx.fillRect(tx, y, 5, size);
  ctx.fillStyle = DIM; ctx.fillRect(tx - 2, Math.round(cy), 9, 1);
  const ty = cy - lim(c.trim) * (half - 3);
  ctx.fillStyle = CYAN; ctx.beginPath(); ctx.moveTo(tx + 6, ty); ctx.lineTo(tx - 2, ty - 4); ctx.lineTo(tx - 2, ty + 4); ctx.fill();
  // The words: right-aligned, above the square or to the left of the trim's scale.
  ctx.font = "700 10px " + FONT; ctx.textAlign = "right"; ctx.textBaseline = "middle"; ctx.lineJoin = "round";
  const list = words.slice(0, 2), wx = r.words === "above" ? x + size : x - SCALE_W - 4;
  list.forEach((word, i) => {
    const wy = r.words === "above" ? y - 4 - (list.length - i - 0.5) * WORD_H : y + size - (list.length - i - 0.5) * WORD_H;
    ctx.lineWidth = 3; ctx.strokeStyle = "rgba(0,0,0,.6)"; ctx.strokeText(word.text, wx, wy, WORD_W);
    ctx.fillStyle = word.level === "caution" ? AMBER : CYAN; ctx.fillText(word.text, wx, wy, WORD_W);
  });
  ctx.restore();
  return indicatorBox(r);
}
