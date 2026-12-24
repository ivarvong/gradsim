// The instrument panel on screen: where things go (layoutPanel, pure and tested in node) and how the instruments
// are drawn (createPanel, Canvas 2D over the WebGL scene). It draws readings from instruments.js and decides nothing
// about what an instrument shows.
//
// Two layouts from one model:
//   - "strip" (portrait, a phone held upright): speed and altitude tapes at the screen edges either side of the
//     boresight, a VSI scale beside the altitude tape, and the turn coordinator, attitude and heading indicators as
//     small dials above the horizon. The middle of the screen, where the runway is on final, stays clear.
//   - "sixpack" (landscape and desktop): the six flight instruments in a row along the bottom, plus the tachometer
//     and trim indicator, as round dials laid out the way a 172's panel reads left to right.
// Both can be switched off. Sizes are CSS pixels; the canvas is backed at the device pixel ratio.
import { C172P, ENGINE, STANDARD_RATE } from "./instruments.js";
import { PFD_DRAW, PFD_KEYS, pfdDirty, withTrends, setPixelRatio } from "./pfd.js";

export const ROW = ["airspeed", "attitude", "altimeter", "turn", "heading", "vsi", "tach", "trim"];
const TOUCH = 48;                    // button and lever size: at least the 44 pt Apple HIG minimum, with margin
const GAP = 6;

/**
 * The controls, the same in every layout (README, "The interface"; 8-pt grid, every target at least 44 pt):
 *   quick     top left: Menu, autopilot          topright  top right: (where the air can be chosen) weather, Systems sheet, pause
 *   brake, flaps (a 4-position selector: up, 10, 20, 30) along the bottom under the left thumb
 *   trim      a rocker (nose down above, nose up below) in the bottom right corner, under the right thumb
 *   lever     the throttle, a lever on the right edge above the trim rocker
 */
export function controlRects(W, H, { top: T, right: R, bottom: B, left: L }, weather = false) {
  const top = T + GAP2;
  const quick = { x: L + GAP2, y: top, w: 44 + GAP2 + 52, h: 44, direction: "row" };
  const tw = (weather ? 3 : 2) * (44 + GAP2) - GAP2, topright = { x: W - R - GAP2 - tw, y: top, w: tw, h: 44, direction: "row" };
  const rowH = 52, rowY = H - B - GAP2 - rowH;
  const trim = { x: W - R - GAP2 - 56, y: H - B - GAP2 - (2 * 44 + 4), w: 56, h: 2 * 44 + 4, direction: "column" };
  const brakeW = W - L - R < 360 ? 56 : 84;
  const brake = { x: L + GAP2, y: rowY, w: brakeW, h: rowH };
  // The flap selector: four cells of at most 72 pt (on a desktop it would otherwise stretch across the screen).
  // They end left of the trim's scale (18 pt, left of the rocker), and are never under a thumb's 44 pt.
  const flaps = { x: brake.x + brakeW + GAP2, y: rowY, w: Math.min(4 * 72, Math.max(4 * 44, trim.x - 18 - 4 - (brake.x + brakeW + GAP2))), h: rowH };
  const thumbs = { x: brake.x, y: rowY, w: flaps.x + flaps.w - brake.x, h: rowH, direction: "row" };
  return { quick, topright, trim, brake, flaps, thumbs, top: top + 44 };
}
const GAP2 = 8;

/**
 * Where everything goes, from the viewport size in CSS pixels and the safe-area insets. `sill`: the glareshield's screen
 * y in the cockpit view (null outside it); `panel3d`: the cockpit view draws the airframe's own 3D panel.
 * Kinds: "pfd" (any outside view: the flight display over the world, pfd.js), "cockpit" (portrait cockpit view: the
 * six dials on the airframe's panel, large enough to read), "panel3d" (landscape and desktop cockpit view: the 3D
 * panel only), "none" (instruments off). Never two kinds of instrument at once. Also: the region of the outside view kept
 * clear for the runway on final, `cy` the boresight's height (45 % down), where the status caption, the mode line (FMA)
 * and the annunciation go.
 */
export function layoutPanel({ width: W, height: H, inset = { top: 0, right: 0, bottom: 0, left: 0 }, instruments = true, sill: sillIn = null, panel3d = false, primary = null, dials = null, cy: cyIn = null, weather = false }) {
  const { top: T, right: R, bottom: B, left: L } = inset;
  const cy = cyIn ?? H * 0.45, cx = W / 2, portrait = H > W;
  const half = Math.min(90, W * 0.22);
  const runway = { x: cx - half, y: cy - 30, w: 2 * half, h: 30 + Math.min(140, H * 0.23) };
  const C = controlRects(W, H, inset, weather);
  const base = { width: W, height: H, cy, runway, quick: C.quick, topright: C.topright, trim: C.trim, brake: C.brake, flaps: C.flaps, thumbs: C.thumbs, cockpit: null };
  // (14 pt short of its right edge: the trim rocker's scale stands left of the rocker, beside the strip's end.)
  const engineAbove = (rightEdge) => ({ x: L + GAP2, y: C.brake.y - GAP2 - 52, w: Math.min(rightEdge - 14 - (L + GAP2), 420), h: 52 });
  const fma = { x: L + GAP2, y: C.top + GAP2 };
  if (portrait && instruments && sillIn !== null && !panel3d) {
    // Portrait cockpit view: the dials on the airframe's panel under the sill, two rows of three; the engine strip under them.
    const sill = Math.max(sillIn, cy + 20);
    const held = { x: C.trim.x, y: sill + 10, w: 56, h: Math.max(44, C.trim.y - GAP2 - (sill + 10)) };
    // Over the airplane's own panel the lever stands under the dials, so that it hides none of them, and stays there while a finger
    // moves it: how far the finger goes for how much power is fly.js leverDrag's, not the strip's height.
    const foot = held.y + held.h, y = dials ? Math.min(Math.max(held.y, dials.bottom + GAP2), Math.max(held.y, foot - 72)) : held.y;
    const lever = { ...held, y, h: foot - y };
    const engine = engineAbove(lever.x - GAP2);
    const top = sill + 10, x0 = L + GAP2, x1 = lever.x - 10;
    const d = Math.max(40, Math.min(132, (x1 - x0 - 2 * GAP2) / 3, (engine.y - GAP2 - top - GAP2) / 2));
    const left = x0 + (x1 - x0 - 3 * d - 2 * GAP2) / 2;
    const dial = (i, row) => ({ x: left + i * (d + GAP2), y: top + row * (d + GAP2), w: d, h: d });
    const items = primary ? { ...primary, engine } : { airspeed: dial(0, 0), attitude: dial(1, 0), altimeter: dial(2, 0), turn: dial(0, 1), heading: dial(1, 1), vsi: dial(2, 1), engine };
    const clear = { x: runway.x, y: runway.y, w: runway.w, h: Math.max(10, sill - runway.y) };
    return { ...base, kind: "cockpit", runway: clear, lever, hub: dials?.hub ?? null, items, items3d: !!primary, fma, annunciate: { x: cx, y: C.top + GAP2 + 24 + GAP2 }, status: { x: L + GAP2 + 2, y: sill - 12 } };
  }
  // The throttle: on the right edge, above the trim rocker; in portrait below the altitude tape, in landscape the full
  // height from the top bar.
  const tapeTop0 = C.top + GAP2 + 22 + GAP2;
  const tapeH = portrait ? Math.min(H * 0.34, 300) : Math.min(H * 0.5, 300);
  const tapeY = Math.max(tapeTop0, cy - tapeH / 2);
  const lever = portrait ? { x: C.trim.x, y: tapeY + tapeH + 24 + GAP2, w: 56, h: 0 } : { x: C.trim.x, y: C.top + GAP2, w: 56, h: 0 };
  lever.h = Math.max(44, C.trim.y - GAP2 - lever.y);
  if (!instruments || panel3d) {
    // Instruments off, or the 3D panel (landscape and desktop cockpit view): the panel is the instrument. The brake and the
    // flap selector stand in a column at the left edge. No engine strip over the picture: the tachometer is on the panel.
    if (instruments && panel3d) {
      const flapsV = { x: L + GAP2, y: C.trim.y + C.trim.h - 4 * 44, w: 64, h: 4 * 44, vertical: true };
      const brakeV = { x: L + GAP2, y: flapsV.y - GAP2 - 52, w: 64, h: 52 };
      const thumbs = { x: brakeV.x, y: brakeV.y, w: 64, h: flapsV.y + flapsV.h - brakeV.y, direction: "column" };
      return { ...base, brake: brakeV, flaps: flapsV, thumbs, kind: "panel3d", lever, items: {}, items3d: true, fma,
        annunciate: { x: cx, y: C.top + GAP2 + 24 + GAP2 }, status: { x: L + GAP2 + 2, y: C.top + GAP2 + 24 + GAP2 + 22 } };
    }
    return { ...base, kind: "none", lever, items: {}, items3d: true, fma, annunciate: { x: cx, y: C.top + GAP2 + 24 + GAP2 }, status: { x: L + GAP2 + 2, y: C.top + GAP2 + 40 } };
  }
  // The flight display.
  const narrow = W - L - R < 360, vw = narrow ? 14 : 16, aw = narrow ? 60 : 72;
  const vsi = { x: (portrait ? W - R - GAP2 : lever.x - GAP2) - vw, y: tapeY, w: vw, h: tapeH };
  const altitudeTape = { x: vsi.x - 4 - aw, y: tapeY, w: aw, h: tapeH };
  const speedTape = { x: L + GAP2, y: tapeY, w: 64, h: tapeH };
  let strip = { x: C.quick.x + C.quick.w + GAP2, y: C.quick.y, w: C.topright.x - GAP2 - (C.quick.x + C.quick.w + GAP2), h: 44 };
  if (strip.w > 320) strip = { ...strip, x: cx - 160, w: 320 };
  const ownRow = strip.w < 150;
  if (ownRow) strip = { x: cx - 110, y: C.top + GAP2, w: 220, h: 40 };
  const fmaRow = ownRow ? { x: L + GAP2, y: strip.y + strip.h + GAP2 } : fma;
  const arcHalf = Math.max(40, Math.min(100, cx - (speedTape.x + speedTape.w + GAP2), altitudeTape.x - GAP2 - cx));
  const bankArc = { x: cx - arcHalf, y: runway.y - 4 - 78, w: 2 * arcHalf, h: 78 };
  const engineRight = portrait ? lever.x - GAP2 : runway.x - GAP2;
  // On its side: right of the speed tape, and of the caption under the tape (180 pt) where that comes down to the strip.
  const low = C.brake.y - GAP2 - 52, engineLeft = tapeY + tapeH + 22 > low ? L + 2 * GAP2 + 180 : speedTape.x + speedTape.w + GAP2;
  const engine = portrait ? engineAbove(engineRight) : { x: engineLeft, y: low, w: Math.min(300, engineRight - engineLeft), h: 52 };
  const items = { speedTape, altitudeTape, vsiScale: vsi, headingStrip: strip, bankArc, engine };
  if (bankArc.y < strip.y + strip.h + GAP2) delete items.bankArc;      // no room between the heading strip and the view
  // The annunciation line: its own row under the mode line (pills 24 pt) in portrait; in landscape above the thumb row.
  return { ...base, kind: "pfd", lever, items, fma: fmaRow, annunciate: portrait ? { x: cx, y: Math.max(strip.y + strip.h, fmaRow.y + 24) + GAP2 } : { x: cx, y: C.brake.y - GAP2 - 28 },
    status: { x: speedTape.x + 2, y: tapeY + tapeH + 14 } };
}

/** Rectangles overlap (touching edges do not count). */
export const overlaps = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

// ---- Palettes ------------------------------------------------------------------------------------------

/**
 * Day: white markings on black faces, as the real instruments. Night: the same faces under dimmed lighting,
 * from the end of civil twilight (Sun 6 degrees below the horizon, when 14 CFR 1.1 "night" begins).
 */
export const PALETTES = {
  day: { face: "#141516", bezel: "#2b2d30", rim: "#4a4d52", ink: "#f4f4f0", dim: "#b9bcbf", needle: "#ffffff",
    white: "#f4f4f0", green: "#2fb84f", yellow: "#f1c232", red: "#e5352b", sky: "#2f7fd0", ground: "#8a5a2c",
    symbol: "#ffb21e", tape: "rgba(8,12,18,.36)", tapeInk: "#ffffff", box: "#000000", halo: "rgba(0,0,0,.55)" },
  night: { face: "#0b0b0b", bezel: "#1a1b1c", rim: "#2b2c2e", ink: "#d6c9a8", dim: "#8f876f", needle: "#e6dcc0",
    white: "#cfc6ad", green: "#2a8a40", yellow: "#b7952e", red: "#b3332a", sky: "#1d4b7c", ground: "#563a1d",
    symbol: "#c98a1c", tape: "rgba(0,0,0,.36)", tapeInk: "#e6dcc0", box: "#050505", halo: "rgba(0,0,0,.6)" },
};
export const paletteFor = (sunAltitude) => (sunAltitude < -6 ? "night" : "day");

// ---- Dial geometry (clock angles: degrees clockwise from 12 o'clock) -----------------------------------

/** Airspeed: 0 to 40 kt compressed into the first 30 degrees, then 1.875 degrees a knot to 200 kt. */
export const asiAngle = (kt) => { const v = Math.max(0, Math.min(205, kt)); return v <= 40 ? v / 40 * 30 : 30 + (v - 40) * 1.875; };
/** VSI: zero at 9 o'clock, climb clockwise; 1,000 ft/min at 90 degrees, 2,000 at 165 (the scale tightens above 1,000). */
export const vsiAngle = (fpm) => {
  const v = Math.min(2000, Math.abs(fpm)), a = v <= 1000 ? v / 1000 * 90 : 90 + (v - 1000) / 1000 * 75;
  return 270 + Math.sign(fpm) * a;
};
/** Tachometer: 0 to 3,500 RPM over 270 degrees, starting at 7:30. */
export const tachAngle = (rpm) => 225 + Math.max(0, Math.min(3500, rpm)) / 3500 * 270;
/** Turn coordinator: the miniature aircraft's wing meets the standard-rate index at 20 degrees of tilt (CHOSEN). */
export const TC_INDEX = 20;
export const tcTilt = (rate) => Math.max(-2, Math.min(2, rate / STANDARD_RATE)) * TC_INDEX;

const RAD = Math.PI / 180;
const polar = (r, clock) => [r * Math.sin(clock * RAD), -r * Math.cos(clock * RAD)];
const FONT = "system-ui, -apple-system, 'Helvetica Neue', Arial, sans-serif";

function tick(c, r0, r1, clock, width, colour) {
  const [x0, y0] = polar(r0, clock), [x1, y1] = polar(r1, clock);
  c.lineCap = "round"; c.lineJoin = "round";
  c.strokeStyle = colour; c.lineWidth = Math.max(width, 1.25); c.beginPath(); c.moveTo(x0, y0); c.lineTo(x1, y1); c.stroke();
}
function label(c, text, x, y, size, colour, weight = 600) {
  c.fillStyle = colour; c.font = `${weight} ${size}px ${FONT}`; c.textAlign = "center"; c.textBaseline = "middle"; c.fillText(text, x, y);
}
function arc(c, r, from, to, width, colour) {
  c.strokeStyle = colour; c.lineWidth = width; c.lineCap = "butt";
  c.beginPath(); c.arc(0, 0, r, (from - 90) * RAD, (to - 90) * RAD); c.stroke();
}
function bezel(c, r, p) {
  c.fillStyle = p.bezel; c.beginPath(); c.arc(0, 0, r, 0, 7); c.fill();
  c.strokeStyle = p.rim; c.lineWidth = r * 0.03; c.beginPath(); c.arc(0, 0, r * 0.97, 0, 7); c.stroke();
  c.fillStyle = p.face; c.beginPath(); c.arc(0, 0, r * 0.9, 0, 7); c.fill();
}
/** A pointer: a tapered needle from the hub out to `len`, with a short tail. A dark copy, shifted down-right,
 *  is the needle's shadow on the face (the 2D panel and the cockpit atlas share this). */
function needle(c, clock, len, width, colour, tail = 0.18) {
  const draw = (ox, oy, col) => {
    c.save(); c.rotate(clock * RAD); c.translate(ox, oy);
    c.fillStyle = col; c.beginPath();
    c.moveTo(-width / 2, len * tail); c.lineTo(-width / 2, -len * 0.82); c.lineTo(0, -len); c.lineTo(width / 2, -len * 0.82); c.lineTo(width / 2, len * tail);
    c.closePath(); c.fill(); c.restore();
  };
  draw(width * 0.45, width * 0.7, "rgba(0,0,0,0.38)");
  draw(0, 0, colour);
}
function hub(c, r, p) { c.fillStyle = p.bezel; c.beginPath(); c.arc(0, 0, r, 0, 7); c.fill(); c.strokeStyle = p.dim; c.lineWidth = 1; c.stroke(); }

// ---- Static faces: drawn once per size and palette, then blitted -------------------------------------

const FACES = {
  airspeed(c, r, p) {
    bezel(c, r, p);
    const R = r * 0.86;
    arc(c, R - r * 0.18, asiAngle(C172P.vs0), asiAngle(C172P.vfe), r * 0.05, p.white);
    arc(c, R - r * 0.05, asiAngle(C172P.vs1), asiAngle(C172P.vno), r * 0.09, p.green);
    arc(c, R - r * 0.05, asiAngle(C172P.vno), asiAngle(C172P.vne), r * 0.09, p.yellow);
    tick(c, R - r * 0.16, R, asiAngle(C172P.vne), r * 0.035, p.red);
    for (let v = 40; v <= 200; v += 5) tick(c, R - (v % 10 ? r * 0.07 : r * 0.13), R, asiAngle(v), v % 10 ? r * 0.012 : r * 0.022, p.ink);
    for (let v = 40; v <= 200; v += 20) { const [x, y] = polar(R - r * 0.27, asiAngle(v)); label(c, String(v), x, y, r * 0.15, p.ink); }
    label(c, "AIRSPEED", 0, -r * 0.3, r * 0.1, p.dim, 500);
    label(c, "KNOTS", 0, r * 0.32, r * 0.1, p.dim, 500);
  },
  altimeter(c, r, p) {
    bezel(c, r, p);
    const R = r * 0.86;
    for (let i = 0; i < 50; i++) tick(c, R - (i % 5 ? r * 0.07 : r * 0.14), R, i * 7.2, i % 5 ? r * 0.014 : r * 0.026, p.ink);
    for (let i = 0; i < 10; i++) { const [x, y] = polar(R - r * 0.27, i * 36); label(c, String(i), x, y, r * 0.19, p.ink); }
    label(c, "ALT", 0, -r * 0.34, r * 0.1, p.dim, 500);
    label(c, "100 FEET", 0, -r * 0.22, r * 0.075, p.dim, 500);
    // The Kollsman window, at 3 o'clock; its figures are drawn live.
    c.fillStyle = p.box; c.fillRect(r * 0.18, -r * 0.1, r * 0.5, r * 0.2);
    c.strokeStyle = p.dim; c.lineWidth = 1; c.strokeRect(r * 0.18, -r * 0.1, r * 0.5, r * 0.2);
  },
  vsi(c, r, p) {
    bezel(c, r, p);
    const R = r * 0.86;
    for (let v = -2000; v <= 2000; v += 100) {
      const major = v % 500 === 0, skip = Math.abs(v) > 1000 && v % 500 !== 0 && v % 250 !== 0;
      if (!skip) tick(c, R - (major ? r * 0.14 : r * 0.07), R, vsiAngle(v), major ? r * 0.026 : r * 0.014, p.ink);
    }
    for (const v of [0, 5, 10, 15, 20]) for (const s of v ? [1, -1] : [1]) {
      const [x, y] = polar(R - r * 0.27, vsiAngle(s * v * 100)); label(c, String(v), x, y, r * 0.17, p.ink);
    }
    label(c, "UP", -r * 0.2, -r * 0.3, r * 0.1, p.dim, 500);
    label(c, "DOWN", -r * 0.2, r * 0.3, r * 0.1, p.dim, 500);
    label(c, "VERTICAL SPEED", 0, -r * 0.13, r * 0.065, p.dim, 500);
    label(c, "100 FT/MIN", 0, r * 0.13, r * 0.065, p.dim, 500);
  },
  tach(c, r, p) {
    bezel(c, r, p);
    const R = r * 0.86;
    arc(c, R - r * 0.05, tachAngle(ENGINE.green[0]), tachAngle(ENGINE.green[1]), r * 0.09, p.green);
    tick(c, R - r * 0.16, R, tachAngle(ENGINE.redline), r * 0.035, p.red);
    for (let v = 0; v <= 3500; v += 100) tick(c, R - (v % 500 ? r * 0.07 : r * 0.14), R, tachAngle(v), v % 500 ? r * 0.014 : r * 0.026, p.ink);
    for (let v = 0; v <= 35; v += 5) { const [x, y] = polar(R - r * 0.28, tachAngle(v * 100)); label(c, String(v), x, y, r * 0.16, p.ink); }
    label(c, "RPM", 0, r * 0.3, r * 0.11, p.dim, 500);
    label(c, "x100", 0, r * 0.44, r * 0.085, p.dim, 500);
  },
  heading(c, r, p) { bezel(c, r, p); },
  attitude(c, r, p) { bezel(c, r, p); },
  turn(c, r, p) {
    bezel(c, r, p);
    const R = r * 0.86;
    // Wings-level and standard-rate indices either side.
    for (const s of [-1, 1]) {
      for (const a of [90, 90 + TC_INDEX]) tick(c, R - r * 0.16, R, s * a, r * 0.04, p.ink);
    }
    label(c, "L", -R * 0.78, R * 0.56, r * 0.14, p.ink);
    label(c, "R", R * 0.78, R * 0.56, r * 0.14, p.ink);
    label(c, "TURN COORDINATOR", 0, -r * 0.5, r * 0.075, p.dim, 500);
    label(c, "2 MIN", 0, r * 0.72, r * 0.09, p.dim, 500);
    label(c, "NO PITCH INFORMATION", 0, r * 0.83 - r * 0.02, r * 0.05, p.dim, 500);
    // The inclinometer tube: an arc of a circle whose centre is above the face, so the ball's place on it is
    // its tilt.
    c.save(); c.translate(0, -r * 0.9);
    c.strokeStyle = p.dim; c.lineWidth = r * 0.17; c.lineCap = "round";
    c.beginPath(); c.arc(0, 0, r * 1.3, (90 + 17) * RAD, (90 - 17) * RAD, true); c.stroke();
    c.strokeStyle = p.face; c.lineWidth = r * 0.13;
    c.beginPath(); c.arc(0, 0, r * 1.3, (90 + 17) * RAD, (90 - 17) * RAD, true); c.stroke();
    for (const s of [-1, 1]) { const a = (90 + s * 3.4) * RAD; c.strokeStyle = p.ink; c.lineWidth = r * 0.02; c.beginPath(); c.moveTo(Math.cos(a) * r * 1.22, Math.sin(a) * r * 1.22); c.lineTo(Math.cos(a) * r * 1.38, Math.sin(a) * r * 1.38); c.stroke(); }
    c.restore();
  },
  trim(c, w, h, p) {
    c.fillStyle = p.bezel; roundRect(c, -w / 2, -h / 2, w, h, w * 0.25); c.fill();
    c.fillStyle = p.face; c.fillRect(-w * 0.18, -h * 0.34, w * 0.36, h * 0.68);
    label(c, "NOSE", 0, -h * 0.44, w * 0.2, p.dim, 500);
    label(c, "DN", 0, -h * 0.38, w * 0.2, p.dim, 500);
    label(c, "UP", 0, h * 0.42, w * 0.2, p.dim, 500);
    // Neutral, where the trim control is centred.
    c.strokeStyle = p.ink; c.lineWidth = 1.5; c.beginPath(); c.moveTo(-w * 0.32, 0); c.lineTo(-w * 0.2, 0); c.moveTo(w * 0.2, 0); c.lineTo(w * 0.32, 0); c.stroke();
  },
};

function roundRect(c, x, y, w, h, r) {
  c.beginPath(); c.moveTo(x + r, y); c.arcTo(x + w, y, x + w, y + h, r); c.arcTo(x + w, y + h, x, y + h, r);
  c.arcTo(x, y + h, x, y, r); c.arcTo(x, y, x + w, y, r); c.closePath();
}

// ---- Live parts --------------------------------------------------------------------------------------

const LIVE = {
  airspeed(c, r, p, v) { needle(c, asiAngle(v.airspeed), r * 0.8, r * 0.07, p.needle); hub(c, r * 0.08, p); },
  altimeter(c, r, p, v) {
    const a = v.altitude, mod = (x, m) => ((x % m) + m) % m;
    label(c, v.setting.toFixed(2), r * 0.43, r * 0.005, r * 0.14, p.ink, 700);
    // Ten-thousand-foot pointer: a thin line with a triangle at the rim.
    c.save(); c.rotate(mod(a, 100000) / 100000 * 360 * RAD);
    c.strokeStyle = p.needle; c.lineWidth = r * 0.02; c.beginPath(); c.moveTo(0, 0); c.lineTo(0, -r * 0.8); c.stroke();
    c.fillStyle = p.needle; c.beginPath(); c.moveTo(-r * 0.06, -r * 0.72); c.lineTo(r * 0.06, -r * 0.72); c.lineTo(0, -r * 0.84); c.fill();
    c.restore();
    needle(c, mod(a, 10000) / 10000 * 360, r * 0.5, r * 0.11, p.needle, 0.1);
    needle(c, mod(a, 1000) / 1000 * 360, r * 0.8, r * 0.065, p.needle);
    hub(c, r * 0.08, p);
  },
  vsi(c, r, p, v) { needle(c, vsiAngle(v.vsi), r * 0.8, r * 0.07, p.needle); hub(c, r * 0.08, p); },
  tach(c, r, p, v) { needle(c, tachAngle(v.rpm), r * 0.8, r * 0.07, p.needle); hub(c, r * 0.08, p); },
  heading(c, r, p, v) {
    const R = r * 0.84;
    c.save(); c.rotate(-v.heading * RAD);
    for (let h = 0; h < 360; h += 5) tick(c, R - (h % 10 ? r * 0.07 : r * 0.13), R, h, h % 10 ? r * 0.014 : r * 0.026, p.ink);
    const names = { 0: "N", 90: "E", 180: "S", 270: "W" };
    for (let h = 0; h < 360; h += 30) {
      c.save(); c.rotate(h * RAD);
      label(c, names[h] ?? String(h / 10), 0, -(R - r * 0.26), r * (names[h] ? 0.19 : 0.16), names[h] ? p.ink : p.ink);
      c.restore();
    }
    c.restore();
    // Fixed: lubber line and 45-degree marks on the case, the miniature aircraft in the middle.
    c.fillStyle = p.symbol; c.beginPath(); c.moveTo(0, -R + r * 0.02); c.lineTo(-r * 0.06, -R - r * 0.07); c.lineTo(r * 0.06, -R - r * 0.07); c.fill();
    for (const a of [45, 135, 225, 315]) tick(c, R + r * 0.01, R + r * 0.06, a, r * 0.03, p.ink);
    aircraftSymbol(c, r * 0.3, p.symbol);
    // The rose is the directional gyro. The wet compass is a number under the aircraft, so the two can disagree.
    const compass = Number.isFinite(v.compass) ? `C ${String(Math.round(v.compass)).padStart(3, "0")}` : (v.headingRef === "M" ? "MAG" : "TRUE");
    label(c, compass, 0, r * 0.47, r * 0.11, v.headingRef === "M" ? p.dim : p.yellow, 600);
  },
  attitude(c, r, p, v) {
    const R = r * 0.86, k = r * 0.03;               // pixels per degree of pitch
    c.save();
    c.beginPath(); c.arc(0, 0, R * 0.8, 0, 7); c.clip();
    c.rotate(-v.bank * RAD);
    const off = Math.max(-40, Math.min(40, v.pitch)) * k;
    c.fillStyle = p.sky; c.fillRect(-2 * r, -2 * r + off, 4 * r, 2 * r);
    c.fillStyle = p.ground; c.fillRect(-2 * r, off, 4 * r, 2 * r);
    c.strokeStyle = p.white; c.lineWidth = Math.max(1.5, r * 0.025);
    c.beginPath(); c.moveTo(-2 * r, off); c.lineTo(2 * r, off); c.stroke();
    c.lineWidth = Math.max(1, r * 0.015);
    for (let d = -20; d <= 20; d += 5) {
      if (!d) continue;
      const y = off - d * k, w = d % 10 ? r * 0.12 : r * 0.24;
      c.beginPath(); c.moveTo(-w, y); c.lineTo(w, y); c.stroke();
      if (!(d % 10)) { label(c, String(Math.abs(d)), -w - r * 0.1, y, r * 0.09, p.white, 600); label(c, String(Math.abs(d)), w + r * 0.1, y, r * 0.09, p.white, 600); }
    }
    // The bank pointer rotates with the card.
    c.fillStyle = p.white; c.beginPath(); c.moveTo(0, -R * 0.8); c.lineTo(-r * 0.06, -R * 0.69); c.lineTo(r * 0.06, -R * 0.69); c.fill();
    c.restore();
    // Fixed bank scale on the case, outside the card: 10, 20, 30, 60 degrees, triangles at 45 and 0.
    for (const a of [-60, -30, -20, -10, 10, 20, 30, 60]) tick(c, R * 0.82, Math.abs(a) % 30 ? R * 0.92 : R * 0.99, a, Math.abs(a) % 30 ? r * 0.02 : r * 0.035, p.white);
    for (const a of [-45, 45]) { c.save(); c.rotate(a * RAD); c.fillStyle = p.white; c.beginPath(); c.moveTo(0, -R * 0.82); c.lineTo(-r * 0.03, -R * 0.93); c.lineTo(r * 0.03, -R * 0.93); c.fill(); c.restore(); }
    c.fillStyle = p.white; c.beginPath(); c.moveTo(0, -R * 0.82); c.lineTo(-r * 0.055, -R * 0.97); c.lineTo(r * 0.055, -R * 0.97); c.fill();
    // The miniature aircraft: wings, centre dot.
    c.strokeStyle = p.symbol; c.lineWidth = Math.max(2.5, r * 0.05); c.lineCap = "round";
    c.beginPath(); c.moveTo(-r * 0.5, 0); c.lineTo(-r * 0.16, 0); c.lineTo(-r * 0.08, r * 0.08); c.moveTo(r * 0.5, 0); c.lineTo(r * 0.16, 0); c.lineTo(r * 0.08, r * 0.08); c.stroke();
    c.fillStyle = p.symbol; c.beginPath(); c.arc(0, 0, r * 0.04, 0, 7); c.fill();
  },
  turn(c, r, p, v) {
    // Ball, on the tube's arc (centre above the face): its angle on the arc is its tilt, limited by the tube.
    const b = Math.max(-15, Math.min(15, v.ball)) * RAD;
    c.save(); c.translate(0, -r * 0.9);
    c.fillStyle = p.ink; c.beginPath(); c.arc(-Math.sin(b) * r * 1.3 * -1, Math.cos(b) * r * 1.3, r * 0.062, 0, 7); c.fill();
    c.restore();
    c.save(); c.rotate(tcTilt(v.turnRate) * RAD);
    aircraftSymbol(c, r * 0.62, p.ink, true);
    c.restore();
  },
  trim(c, w, h, p, v) {
    const y = Math.max(-1, Math.min(1, v.trim)) * h * 0.32;
    c.fillStyle = p.needle; c.beginPath(); c.moveTo(-w * 0.18, y - h * 0.025); c.lineTo(w * 0.18, y); c.lineTo(-w * 0.18, y + h * 0.025); c.fill();
  },
};

/** A miniature aircraft seen from behind (turn coordinator) or above (heading indicator). */
function aircraftSymbol(c, span, colour, rear = false) {
  c.fillStyle = colour; c.strokeStyle = colour; c.lineCap = "round";
  if (rear) {
    c.lineWidth = span * 0.07; c.beginPath(); c.moveTo(-span, 0); c.lineTo(span, 0); c.stroke();
    c.beginPath(); c.arc(0, 0, span * 0.13, 0, 7); c.fill();
    c.lineWidth = span * 0.05; c.beginPath(); c.moveTo(0, -span * 0.13); c.lineTo(0, -span * 0.32); c.stroke();
    return;
  }
  c.lineWidth = span * 0.12;
  c.beginPath(); c.moveTo(0, -span * 0.6); c.lineTo(0, span * 0.55); c.moveTo(-span * 0.6, -span * 0.08); c.lineTo(span * 0.6, -span * 0.08);
  c.moveTo(-span * 0.25, span * 0.5); c.lineTo(span * 0.25, span * 0.5); c.stroke();
}

// ---- Tapes (portrait) -------------------------------------------------------------------------------

/** Text in the tape's ink with a thin dark halo, so it reads over a bright sky through the lighter tape. */
function haloText(c, text, x, y, p) {
  c.lineJoin = "round"; c.lineWidth = 3; c.strokeStyle = p.halo; c.strokeText(text, x, y);
  c.fillStyle = p.tapeInk; c.fillText(text, x, y);
}
function tapeBackground(c, b, p) { c.fillStyle = p.tape; roundRect(c, b.x, b.y, b.w, b.h, 6); c.fill(); }

function speedTape(c, b, p, v) {
  tapeBackground(c, b, p);
  const mid = b.y + b.h / 2, px = b.h / 50;                // 50 knots of scale over the tape
  c.save(); roundRect(c, b.x, b.y, b.w, b.h, 6); c.clip();
  const y = (kt) => mid - (kt - v.airspeed) * px;
  const band = (from, to, colour, x, w) => { c.fillStyle = colour; c.fillRect(x, y(to), w, y(from) - y(to)); };
  band(C172P.vs0, C172P.vfe, p.white, b.x + b.w - 10, 4);
  band(C172P.vs1, C172P.vno, p.green, b.x + b.w - 5, 5);
  band(C172P.vno, C172P.vne, p.yellow, b.x + b.w - 5, 5);
  band(C172P.vne, 400, p.red, b.x + b.w - 5, 5);
  c.strokeStyle = p.tapeInk; c.lineWidth = 1.5;
  const lo = Math.floor((v.airspeed - 26) / 5) * 5;
  for (let kt = Math.max(0, lo); kt <= v.airspeed + 26; kt += 5) {
    const yy = y(kt), long = kt % 10 === 0;
    c.beginPath(); c.moveTo(b.x + b.w - 12 - (long ? 9 : 5), yy); c.lineTo(b.x + b.w - 12, yy); c.stroke();
    if (long) { c.font = `600 15px ${FONT}`; c.textAlign = "right"; c.textBaseline = "middle"; haloText(c, String(kt), b.x + b.w - 25, yy, p); }
  }
  c.restore();
  readout(c, b.x + 2, mid, b.w - 12, Math.round(Math.max(0, v.airspeed)).toString(), p, "right");
  c.font = `700 11px ${FONT}`; c.textAlign = "center"; c.textBaseline = "alphabetic"; haloText(c, "KIAS", b.x + b.w / 2, b.y - 4, p);
}

function altitudeTape(c, b, p, v) {
  tapeBackground(c, b, p);
  const mid = b.y + b.h / 2, px = b.h / 600;               // 600 feet of scale over the tape
  c.save(); roundRect(c, b.x, b.y, b.w, b.h, 6); c.clip();
  c.strokeStyle = p.tapeInk; c.lineWidth = 1.5;
  const lo = Math.floor((v.altitude - 320) / 20) * 20;
  for (let ft = lo; ft <= v.altitude + 320; ft += 20) {
    const yy = mid - (ft - v.altitude) * px, long = ft % 100 === 0;
    c.beginPath(); c.moveTo(b.x, yy); c.lineTo(b.x + (long ? 10 : 5), yy); c.stroke();
    if (long) { c.font = `600 14px ${FONT}`; c.textAlign = "left"; c.textBaseline = "middle"; haloText(c, String(ft), b.x + 13, yy, p); }
  }
  c.restore();
  readout(c, b.x + 4, mid, b.w - 6, String(Math.round(v.altitude / 10) * 10), p, "left");
  c.font = `700 11px ${FONT}`; c.textAlign = "center"; c.textBaseline = "alphabetic";
  // Feet, and the altimeter setting the tape is referred to (below it is the throttle lever's label).
  haloText(c, "FT " + v.setting.toFixed(2), b.x + b.w / 2, b.y - 4, p);
}

function readout(c, x, y, w, text, p, align) {
  const h = 30;
  c.fillStyle = p.box; c.strokeStyle = p.tapeInk; c.lineWidth = 1.5;
  roundRect(c, x, y - h / 2, w, h, 4); c.fill(); c.stroke();
  c.fillStyle = p.tapeInk; c.font = `700 19px ${FONT}`; c.textBaseline = "middle";
  c.textAlign = align; c.fillText(text, align === "right" ? x + w - 5 : x + 5, y + 1);
}

/** VSI as a narrow scale beside the altitude tape: same non-linear law as the dial, +-2,000 ft/min. */
function vsiScale(c, b, p, v) {
  tapeBackground(c, b, p);
  const mid = b.y + b.h / 2, half = b.h / 2 - 8;
  const yOf = (fpm) => mid - Math.sign(fpm) * (vsiAngle(Math.abs(fpm)) - 270) / 165 * half;
  c.strokeStyle = p.tapeInk; c.lineWidth = 1.2;
  for (const f of [-2000, -1500, -1000, -500, 0, 500, 1000, 1500, 2000]) {
    const yy = yOf(f); c.beginPath(); c.moveTo(b.x + (f % 1000 ? 9 : 5), yy); c.lineTo(b.x + b.w, yy); c.stroke();
  }
  c.fillStyle = p.tapeInk; c.font = `600 9px ${FONT}`; c.textAlign = "left"; c.textBaseline = "middle";
  c.fillText("1", b.x + 1, yOf(1000)); c.fillText("2", b.x + 1, yOf(2000)); c.fillText("1", b.x + 1, yOf(-1000)); c.fillText("2", b.x + 1, yOf(-2000));
  const yy = yOf(Math.max(-2000, Math.min(2000, v.vsi)));
  c.strokeStyle = p.needle; c.lineWidth = 3; c.beginPath(); c.moveTo(b.x + b.w, mid); c.lineTo(b.x + 2, yy); c.stroke();
  const fpm = Math.round(v.vsi / 50) * 50;
  // The figure sits above the scale, ending at its right edge, clear of the altitude tape's own label.
  c.font = `700 11px ${FONT}`; c.textAlign = "right"; c.textBaseline = "alphabetic";
  haloText(c, fpm === 0 ? "VS 0" : (fpm > 0 ? "+" : "−") + Math.abs(fpm), b.x + b.w, b.y - 4, p);
}

function infoBox(c, b, p, v) {
  c.fillStyle = p.tape; roundRect(c, b.x, b.y, b.w, b.h, 6); c.fill();
  c.fillStyle = p.tapeInk; c.font = `600 12px ${FONT}`; c.textAlign = "left"; c.textBaseline = "middle";
  c.fillText(`${Math.round(v.rpm / 10) * 10} RPM`, b.x + 7, b.y + 12);
  // The flap position (the core's, as the indicator on the flap track shows it).
  if (b.w >= 90) { c.font = `600 11px ${FONT}`; c.textAlign = "right"; c.fillText(`F${Math.round(v.flaps ?? 0)}`, b.x + b.w - 6, b.y + 12); c.textAlign = "left"; }
  // Trim: a horizontal slot, nose down to the left, nose up to the right.
  const x0 = b.x + 34, w = b.w - 42, y = b.y + 29;
  c.font = `600 11px ${FONT}`; c.fillText("TRIM", b.x + 7, y);
  c.strokeStyle = p.tapeInk; c.lineWidth = 1.5; c.beginPath(); c.moveTo(x0, y); c.lineTo(x0 + w, y); c.moveTo(x0 + w / 2, y - 4); c.lineTo(x0 + w / 2, y + 4); c.stroke();
  const t = x0 + w / 2 + Math.max(-1, Math.min(1, v.trim)) * w / 2;
  c.fillStyle = p.needle; c.beginPath(); c.moveTo(t, y - 2); c.lineTo(t - 5, y - 9); c.lineTo(t + 5, y - 9); c.fill();
}

const TAPES = { speedTape, altitudeTape, vsiScale, info: infoBox };

/** The drawing toolkit, for instrument faces defined elsewhere (the SR-71's, aircraft/sr71.js). */
/** The Cessna's faces, for a panel that prints its own (lab/hero/aircraft/sr71/cockpit.js: the altimeter). */
export { FACES as INSTRUMENT_FACES };
export const TOOLKIT = { tick, label, arc, bezel, needle, hub, polar, roundRect, aircraftSymbol, FONT, RAD };

// ---- The instruments as a texture (the 3D panel: aircraft/cockpit.js) ----------------------------------------------

/**
 * Instruments drawn into square cells of an atlas for the 3D cockpit's panel, by the same face and needle functions as
 * the panel on screen (one implementation). `cells`: [{ id, x, y, size }] in atlas pixels; `sets`: extra instrument
 * definitions { FACES, LIVE, KEYS } (the SR-71's). Each cell has its own small canvas; `draw(readings, palette)` redraws
 * the cells whose quantised value changed and returns them, for the caller to upload (texSubImage2D) at their x, y.
 */
export function createInstrumentAtlas(cells, sets = []) {
  const faces = { ...FACES }, live = { ...LIVE }, keys = { ...KEYS };
  for (const set of sets) { Object.assign(faces, set.FACES); Object.assign(live, set.LIVE); Object.assign(keys, set.KEYS); }
  const make = (w, h) => (typeof OffscreenCanvas !== "undefined" ? new OffscreenCanvas(w, h) : Object.assign(document.createElement("canvas"), { width: w, height: h }));
  const items = cells.map((c) => ({ ...c, canvas: make(c.size, c.size), face: null, key: undefined }));
  let palette = null;
  const stats = { frames: 0, redrawn: 0, ms: 0 };
  return {
    items, stats,
    /** Redraw what changed; returns the redrawn items ({ id, x, y, size, canvas }). */
    draw(readingsIn, paletteName, extra = {}) {
      const t0 = performance.now();
      // The flight display's extras (pfd.js): trends, the engine's values, the autopilot's heading target.
      const readings = withTrends({ ...readingsIn, sys: extra.sys ?? null, apHeading: extra.apHeading ?? null }, t0 / 1000);
      if (paletteName !== palette) { palette = paletteName; for (const it of items) { it.face = null; it.key = undefined; } }
      const p = PALETTES[palette], out = [];
      for (const it of items) {
        const key = keys[it.id] ? keys[it.id](readings) : 0;
        if (key === it.key) continue;
        it.key = key;
        const r = it.size / 2;
        if (!it.face) {
          it.face = make(it.size, it.size);
          const fc = it.face.getContext("2d");
          fc.setTransform(1, 0, 0, 1, r, r);
          if (it.id === "trim") faces.trim(fc, it.size * 0.32, it.size, p); else faces[it.id]?.(fc, r, p);
        }
        const c = it.canvas.getContext("2d");
        c.setTransform(1, 0, 0, 1, 0, 0); c.clearRect(0, 0, it.size, it.size);
        c.fillStyle = p.face; c.fillRect(0, 0, it.size, it.size);
        c.drawImage(it.face, 0, 0);
        c.save(); c.translate(r, r);
        if (it.id === "trim") live.trim(c, it.size * 0.32, it.size, p, readings); else live[it.id]?.(c, r, p, readings);
        c.restore();
        out.push(it);
      }
      stats.frames++; stats.redrawn += out.length; stats.ms += performance.now() - t0;
      return out;
    },
    invalidate() { for (const it of items) it.key = undefined; },
  };
}

/** What an element may paint, as rectangles including labels just outside its box: cleared before it is redrawn. */
export function dirtyBoxes(id, b) {
  if (PFD_DRAW[id]) return pfdDirty(id, b);
  if (id === "speedTape" || id === "altitudeTape") return [{ x: b.x - 2, y: b.y - 18, w: b.w + 4, h: b.h + 20 }];
  // The VSI's figure sits above the scale and may reach left of it.
  if (id === "vsiScale") return [{ x: b.x - 36, y: b.y - 18, w: b.w + 38, h: 18 }, { x: b.x - 2, y: b.y, w: b.w + 4, h: b.h + 2 }];
  return [{ x: b.x - 1, y: b.y - 1, w: b.w + 2, h: b.h + 2 }];
}

// ---- What makes an element need redrawing ------------------------------------------------------------

/**
 * The value an element shows, quantised to what its face can resolve: when this is unchanged since the last
 * frame the element is not redrawn. Quanta are below half a pixel of needle travel at the largest dial size.
 */
const KEYS = {
  airspeed: (v) => Math.round(v.airspeed * 10),
  altimeter: (v) => `${Math.round(v.altitude)}|${v.setting}`,
  vsi: (v) => Math.round(v.vsi / 5),
  tach: (v) => Math.round(v.rpm / 5),
  heading: (v) => `${Math.round(v.heading * 10)}|${Math.round((v.compass ?? v.heading) * 10)}|${v.headingRef}`,
  attitude: (v) => `${Math.round(v.pitch * 10)}|${Math.round(v.bank * 10)}`,
  turn: (v) => `${Math.round(v.turnRate * 50)}|${Math.round(v.ball * 20)}`,
  trim: (v) => Math.round(v.trim * 200),
  speedTape: (v) => Math.round(v.airspeed * 10),
  altitudeTape: (v) => `${Math.round(v.altitude)}|${v.setting}`,
  vsiScale: (v) => Math.round(v.vsi / 5),
  info: (v) => `${Math.round(v.rpm / 10)}|${Math.round(v.trim * 100)}|${Math.round(v.flaps ?? 0)}`,
};

/**
 * The panel on `canvas`, a 2D canvas laid over the scene with pointer-events off. `setLayout` re-renders the static
 * faces; `draw(readings, paletteName)` redraws only the elements whose quantised value changed.
 */
export function createPanel(canvas) {
  const ctx = canvas.getContext("2d");
  let layout = null, dpr = 1, palette = null, faces = {}, last = {};
  const stats = { frames: 0, redrawn: 0, ms: 0, worstMs: 0 };

  function renderFaces() {
    faces = {};
    last = {};
    if (layout.items3d) return;
    const p = PALETTES[palette];
    for (const [id, b] of Object.entries(layout.items)) {
      const make = FACES[id];
      if (!make) continue;
      const cv = document.createElement("canvas");
      cv.width = Math.ceil(b.w * dpr); cv.height = Math.ceil(b.h * dpr);
      const c = cv.getContext("2d");
      c.setTransform(dpr, 0, 0, dpr, b.w * dpr / 2, b.h * dpr / 2);
      if (id === "trim") make(c, b.w, b.h, p); else make(c, b.w / 2, p);
      faces[id] = cv;
    }
  }

  return {
    stats,
    get layout() { return layout; },
    setLayout(next, pixelRatio) {
      layout = next; dpr = pixelRatio; setPixelRatio(pixelRatio);
      canvas.width = Math.round(next.width * dpr); canvas.height = Math.round(next.height * dpr);
      if (palette) renderFaces();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, next.width, next.height);
      last = {};
    },
    /** Draw `readings` (instruments.js readPanel). Returns the number of elements redrawn. */
    draw(readingsIn, paletteName, extra = {}) {
      const t0 = performance.now();
      // The flight display's extras (pfd.js): trends, the engine's values, the autopilot's heading target.
      const readings = withTrends({ ...readingsIn, sys: extra.sys ?? null, apHeading: extra.apHeading ?? null }, t0 / 1000);
      if (paletteName !== palette) { palette = paletteName; renderFaces(); }
      const p = PALETTES[palette];
      let n = 0;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      for (const [id, b] of Object.entries(layout.items)) {
        if (layout.items3d && !PFD_DRAW[id]) continue;
        const key = (PFD_KEYS[id] ?? KEYS[id])(readings);
        if (last[id] === key) continue;
        last[id] = key; n++;
        for (const d of dirtyBoxes(id, b)) ctx.clearRect(d.x, d.y, d.w, d.h);
        if (PFD_DRAW[id]) { PFD_DRAW[id](ctx, b, palette, readings); continue; }
        if (TAPES[id]) { TAPES[id](ctx, b, p, readings); continue; }
        ctx.drawImage(faces[id], b.x, b.y, b.w, b.h);
        ctx.save(); ctx.translate(b.x + b.w / 2, b.y + b.h / 2);
        if (id === "trim") LIVE.trim(ctx, b.w, b.h, p, readings); else LIVE[id](ctx, b.w / 2, p, readings);
        ctx.restore();
      }
      const ms = performance.now() - t0;
      stats.frames++; stats.redrawn += n; stats.ms += ms; stats.worstMs = Math.max(stats.worstMs, ms);
      return n;
    },
    /** The canvas's context and pixel ratio: the HUD draws on the same canvas (index.html), in CSS pixels. */
    context: () => ctx,
    /** Rectangles (CSS pixels) about to be cleared by another painter: the elements under them are redrawn next draw. */
    invalidateRects(rects) {
      if (!layout || !rects.length) return;
      for (const [id, b] of Object.entries(layout.items)) if (dirtyBoxes(id, b).some((d) => rects.some((r) => overlaps(d, r)))) delete last[id];
    },
    /** Forget what was drawn, so the next draw repaints every element (after a canvas is cleared or resized). */
    invalidate() { last = {}; ctx.setTransform(dpr, 0, 0, dpr, 0, 0); if (layout) ctx.clearRect(0, 0, layout.width, layout.height); },
  };
}
