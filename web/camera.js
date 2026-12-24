// Where the view is taken from: the pilot's eye (cockpit), or outside the aircraft (chase). Pure functions on the
// camera that cameraFromSnapshot fills: { eye, fwd, right, down }, Float64Array(3) each, in the scene's
// north-east-down frame. Physics never sees any of this.
import { SEAT, SEAT_TRAVEL, EYE_STATION, CORE_EYE, PANEL, GEAR_DRAWN, cutoff, IN } from "./aircraft/c172-geometry.js";
import { pilotEye } from "./aircraft/pilot-eye.js";

/** The camera modes, in the order the key and the menu cycle through them: the pilot's seat with the airframe around it,
 * outside behind the aircraft, and the pilot's eye with no airframe drawn (an unobstructed view). */
export const VIEWS = ["cockpit", "chase", "tower", "eye"];

/**
 * The view a layout starts in, until the pilot picks one. Portrait (a phone held upright): "eye", the outside view to
 * the bottom of the screen with the instruments over it. The screen is tall and narrow, so its vertical field is wide
 * (88 degrees on a 440 x 956 phone); a 172's glareshield is 9.5 degrees under the boresight, so the airframe would fill
 * the lower 45 % of the screen with panel, where a phone's 2D instruments already are. Landscape and desktop: "cockpit".
 * The vertical field is 49 degrees (852 x 393) to 60 (1280 x 800), the panel takes the lower 37-40 %, and the instrument
 * row is drawn over that part, so the airframe costs little of the world and gives the nose and wings as references.
 */
export function defaultView(orientation) { return orientation === "portrait" ? "eye" : "cockpit"; }

/** The point the core reports as the Cessna's eye, from the airframe's origin, body axes (m): core/src/c172/airframe.rs `eye`.
 * It is a fixed point of the airframe, whatever the loading does to the centre of gravity (test/eye-chain.test.mjs), and
 * not where the pilot's eye is drawn from: that is this plus the seat (FRAMING, viewCamera). */
export const EYE_BODY = CORE_EYE;
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a) => { const k = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / k, a[1] / k, a[2] / k]; };

/**
 * Where a tower camera stands the moment the pilot selects it: 180 m out to the aircraft's right and 18 m above
 * the centre of gravity, in scene NED. The caller stores this and passes it back as `view.towerEye`, so the tower
 * stays put while the airplane moves. CHOSEN (a light-aircraft pattern, close enough to read the attitude).
 */
export function placeTower(body, eyeBody = EYE_BODY) {
  const cg = centreOfGravity(body, eyeBody);
  let right = [body.right[0], body.right[1], 0];
  if (Math.hypot(right[0], right[1]) < 1e-3) right = [1, 0, 0];
  right = unit(right);
  return [cg[0] + right[0] * 180, cg[1] + right[1] * 180, cg[2] - 18];
}

/** Eye at `eye`, looking at `target`, then yawed about world-down and pitched. Writes `out`. */
function lookAt(eye, target, yaw, pitch, out) {
  const to = [target[0] - eye[0], target[1] - eye[1], target[2] - eye[2]];
  const c = Math.cos(yaw), s = Math.sin(yaw);
  const yawed = [to[0] * c - to[1] * s, to[0] * s + to[1] * c, to[2]];
  const horiz = Math.hypot(yawed[0], yawed[1]) || 1;
  const cp = Math.cos(pitch), sp = Math.sin(pitch);
  const fwd = unit([yawed[0] * cp, yawed[1] * cp, yawed[2] * cp - horiz * sp]);
  const r = unit(cross([0, 0, 1], fwd));
  const down = cross(fwd, r);
  out.eye.set(eye); out.fwd.set(fwd); out.right.set(r); out.down.set(down);
  return out;
}

/** The centre of gravity in the scene's NED frame from a body camera (the eye and the body axes); `eyeBody` the eye's
 * offset from it in body axes (the Cessna's by default; SR71_EYE_BODY below has the SR-71's). */
export function centreOfGravity(body, eyeBody = EYE_BODY) {
  const out = [0, 0, 0];
  for (let i = 0; i < 3; i++) out[i] = body.eye[i] - (body.fwd[i] * eyeBody[0] + body.right[i] * eyeBody[1] + body.down[i] * eyeBody[2]);
  return out;
}

/**
 * The view camera for `view` = { mode, yaw, pitch, distance, height } (radians, metres) from the body camera `body`.
 * cockpit: the pilot's eye, turned by yaw (right positive) about the body's down axis and pitch (up positive).
 * chase: behind the aircraft along its heading (not its roll or pitch, as a chase aircraft would fly), `distance`
 * back and `height` up, turned about the vertical by yaw, looking at the centre of gravity.
 * tower: a fixed eye (`view.towerEye`, scene NED, from `placeTower` once) that looks at the centre of gravity.
 * Writes into `out`.
 */
export function viewCamera(body, view, out) {
  const mode = view?.mode ?? "cockpit", yaw = view?.yaw ?? 0, pitch = view?.pitch ?? 0;
  if (mode === "tower") {
    const cg = centreOfGravity(body, view?.eyeBody);
    const eye = view?.towerEye ?? placeTower(body, view?.eyeBody);
    return lookAt(eye, [cg[0], cg[1], cg[2] - 0.6], yaw, pitch, out);
  }
  if (mode === "chase") {
    const cg = centreOfGravity(body, view?.eyeBody);
    // The heading in the horizontal plane (NED: z down), from the body's forward axis, or its down axis when vertical.
    let h = [body.fwd[0], body.fwd[1], 0];
    if (Math.hypot(h[0], h[1]) < 1e-3) h = [-body.down[0], -body.down[1], 0];
    h = unit(h);
    // A camera in trail (feel.js stepChase, `view.chase`): it stands behind where the heading was a moment ago, banks
    // part of the way with the aircraft, and is left a little behind and below by an acceleration and a climb.
    const trail = view?.chase ?? null;
    if (trail) h = [Math.cos(trail.heading), Math.sin(trail.heading), 0];
    const c = Math.cos(yaw), s = Math.sin(yaw);
    const dir = [h[0] * c - h[1] * s, h[0] * s + h[1] * c, 0];        // turned clockwise seen from above (NED)
    const d = (view?.distance ?? 16) + (trail?.back ?? 0), up = (view?.height ?? 3.5) + (trail?.up ?? 0);
    const eye = [cg[0] - dir[0] * d, cg[1] - dir[1] * d, cg[2] - up];
    const target = [cg[0], cg[1], cg[2] - (view?.target ?? 0.6)];
    const fwd = unit([target[0] - eye[0], target[1] - eye[1], target[2] - eye[2]]);
    // North-east-down is right-handed: right = down x forward (forward north gives east), down = forward x right.
    let r = unit(cross([0, 0, 1], fwd));
    let down = cross(fwd, r);
    if (trail?.bank) {
      // Rolled about its own axis, right wing down positive, as the aircraft's bank is.
      const cb = Math.cos(trail.bank), sb = Math.sin(trail.bank);
      const r2 = [0, 1, 2].map((i) => r[i] * cb + down[i] * sb), d2 = [0, 1, 2].map((i) => down[i] * cb - r[i] * sb);
      r = r2; down = d2;
    }
    out.eye.set(eye); out.fwd.set(fwd); out.right.set(r); out.down.set(down);
    return out;
  }
  // Cockpit and eye: rotate the forward and right axes about the body's down axis by yaw, then forward and down about the new
  // right axis by pitch.
  const c = Math.cos(yaw), s = Math.sin(yaw);
  const f1 = [0, 1, 2].map((i) => body.fwd[i] * c + body.right[i] * s);
  const r1 = [0, 1, 2].map((i) => body.right[i] * c - body.fwd[i] * s);
  const cp = Math.cos(pitch), sp = Math.sin(pitch);
  const f2 = [0, 1, 2].map((i) => f1[i] * cp - body.down[i] * sp);
  const d2 = [0, 1, 2].map((i) => body.down[i] * cp + f1[i] * sp);
  // The seat (`view.seat`: the design eye's offset from the core's eye in body axes, metres; aircraft/c172-geometry.js),
  // the seat's height adjustment (`view.seatHeight`, metres up) and a lean towards the panel (`view.lean`, metres
  // forward along the body's axis, dropping a fifth as much, as a torso does about the hips). The eyes sit ahead of the
  // neck's pivot (NECK, CHOSEN 0.09 m: atlanto-occipital joint to the corneas), so a turned head also moves the eye.
  const seat = view?.seat ?? null, lean = view?.lean ?? 0, up = view?.seatHeight ?? 0;
  const neck = seat ? NECK : 0;
  // A shoulder check rotates the torso too. With a fixed neck pivot the eye
  // actually enters the headrest. Ease forward as the head turns past 55°,
  // sharing the existing lean travel, without changing the normal panel scan.
  const turn = seat ? Math.max(0, Math.min(1, (Math.abs(yaw) - 0.96) / 1.16)) : 0;
  const shoulder = Math.max(0, 0.126 - lean) * turn * turn * (3 - 2 * turn);
  const bx = (seat?.[0] ?? 0) + lean + shoulder - neck, by = seat?.[1] ?? 0, bz = (seat?.[2] ?? 0) - up + lean * 0.2;
  // `view.eyeShift` (body axes, m): from the point the core calls the eye to the drawn cockpit's, where they differ (the SR-71).
  const [sx, sy, sz] = view?.eyeShift ?? NO_SHIFT;
  for (let i = 0; i < 3; i++) out.eye[i] = body.eye[i] + body.fwd[i] * (bx + sx) + body.right[i] * (by + sy) + body.down[i] * (bz + sz) + f2[i] * neck;
  out.fwd.set(f2); out.right.set(r1); out.down.set(d2);
  return out;
}
const NO_SHIFT = [0, 0, 0];
/** The eyes ahead of the neck's pivot, m (CHOSEN; see viewCamera). */
export const NECK = 0.09;

/**
 * Look-around and orbit by dragging (index.html): `dx`, `dy` in CSS pixels moved since the last event. Cockpit and eye
 * views turn the head within limits (yaw 135 degrees either way, pitch 55 down to 60 up; CHOSEN, about what a strapped-in
 * pilot can see); the chase view orbits the aircraft (any azimuth, elevation from 5 degrees below to 80 above, kept as
 * `height` over `distance`). 0.25 degrees a pixel (CHOSEN). Returns the new view; pure.
 */
export function look(view, dx, dy) {
  const k = 0.25 * Math.PI / 180, out = { ...view };
  if (view.mode === "chase") {
    out.yaw = ((view.yaw ?? 0) - dx * k + 3 * Math.PI) % (2 * Math.PI) - Math.PI;
    const d = view.distance ?? 16, elev = Math.atan2(view.height ?? 3.5, d) + dy * k;
    out.height = d * Math.tan(Math.max(-5, Math.min(80, elev * 180 / Math.PI)) * Math.PI / 180);
    return out;
  }
  out.yaw = soft(view.yaw ?? 0, dx * k, -2.36, 2.36);
  out.pitch = soft(view.pitch ?? 0, -dy * k, -0.96, 1.05);
  return out;
}

/** Move `x` by `d` towards limits that ease in: within `band` (0.2 rad, CHOSEN) of a stop the step shrinks in
 * proportion to the room left, so the head slows into its stop instead of hitting it. Never past [lo, hi]. */
export function soft(x, d, lo, hi, band = 0.2) {
  const room = d > 0 ? hi - x : x - lo;
  return Math.max(lo, Math.min(hi, x + d * Math.max(0, Math.min(1, room / band))));
}

/** The head returning to `rest` ({ yaw, pitch }) after a look-around: exponential, time constant 0.12 s (CHOSEN). Pure. */
export function recentre(view, rest, dt) {
  const a = 1 - Math.exp(-dt / 0.12), out = { ...view };
  out.yaw = view.yaw + (rest.yaw - view.yaw) * a; out.pitch = view.pitch + (rest.pitch - view.pitch) * a;
  if (Math.abs(out.yaw - rest.yaw) < 1e-3 && Math.abs(out.pitch - rest.pitch) < 1e-3) { out.yaw = rest.yaw; out.pitch = rest.pitch; }
  return out;
}

/** Whether a press at screen y starts a look-around rather than the stick: in the cockpit and chase views, above the
 * boresight's band (the upper part of the screen, where the stick is not used in practice). */
export const looksAround = (mode, y, cy) => (mode === "cockpit" || mode === "chase" || mode === "tower") && y < cy - 60;

// ==== Which airframe, and how it is framed ====================================
// Which airframe is drawn, and how each is framed. Pure; tested.
//
// TEMPORARY SCAFFOLDING (remove at merge with the "sr71" branch): `?visual=sr71` draws the SR-71 on the Cessna's
// physics (position and attitude from the 172's snapshot), with the eye moved to the SR-71's pilot so the cockpit view
// is right; `scaffoldBody` does that move. With `?vehicle=sr71` (the "sr71" branch's parameter) the snapshot's eye is
// taken to be the SR-71's already and nothing is moved.

/** The airframe to draw from the page's parameters: "sr71" or "c172". */
export function visualAircraft(params) {
  const v = params.get("vehicle") ?? params.get("visual");
  return v === "sr71" ? "sr71" : "c172";
}
/** Whether the SR-71 is drawn on the Cessna's physics (the scaffolding above). */
export const scaffolded = (params) => params.get("visual") === "sr71" && params.get("vehicle") !== "sr71";

/** Chase-view framing per airframe: distance behind and height above the centre of gravity (m), orbit limits. */
export const FRAMING = {
  // The Cessna's seat: the left seat's design eye (aircraft/c172-geometry.js SEAT, the offset from the core's eye),
  // looking along the longitudinal axis. The sill is the cut-off over the nose straight ahead of that eye.
  c172: { distance: 16, height: 3.5, target: 0.6, rest: { yaw: 0, pitch: 0 }, sillTan: Math.tan(cutoff(0).deg * Math.PI / 180), seat: SEAT, seatHeight: 0, lean: 0 },
  // The SR-71's cockpit view rests 16.6 degrees down (CHOSEN): from there it has the panel down to the three digital readouts and the
  // horizon near the top. Its sill is the hood over the standby attitude indicator, 10.9 degrees down [measured].
  sr71: { distance: 46, height: 8, target: 1.0, rest: { yaw: 0, pitch: -0.29 }, sillTan: Math.tan(10.9 * Math.PI / 180) },
};

/**
 * Where the view's axis meets the screen in the Cessna's cockpit, pixels from the top, for a W x H view of focal
 * length F pixels. The eye looks along the aircraft's longitudinal axis; a screen is a window much smaller than the
 * eye's field, so the window is placed lower than centred on that axis (an off-axis projection, the shift of a view
 * camera: still one true perspective from the one eye, nothing tilted) until it reaches down to the panel's
 * foot, and never higher than a quarter of the way down so the sky keeps its share.
 */
export function cockpitBoresight(W, H, F, bottom = 0, station = EYE_STATION) {
  const down = panelDown(station);
  // Reserve the bottom 128 CSS pixels for touch controls and engine data.
  if (H > W) return Math.max(0.20 * H, Math.min(0.38 * H, H - bottom - 128 - down * F));
  return Math.max(0.25 * H, Math.min(0.45 * H, H - down * F));
}
/** What the window's bottom edge reaches: just above the panel's foot, so all three rows of dials and the switches show. */
const PANEL_LOW_WL = 4.75;
/** The tangent of the angle under the axis of that line on the panel, from an eye at `station` (fs, wl: inches). */
const panelDown = (station) => (station.wl - PANEL_LOW_WL) / (station.fs - PANEL.fs);
/**
 * The focal length, pixels, of the Cessna's cockpit view in a W x H landscape window: the longest (the largest
 * instruments, the nearest to their true angular size on a monitor) that still holds, with the axis a quarter of the
 * way down, both the sky over the nose and the panel's foot: F = 0.75 H / tan(down to it) = 1.04 H.
 * 1280 x 800: 833 px, 75 degrees across and 51 tall (14 above the axis, 36 below); a 3.125 in face 31 in from the
 * eye (33 in from the top row) is 5.4 degrees: about 85 px, 195 px on a 2960-wide screen. Never shorter than 0.40 of the diagonal (a very wide window crops the panel's foot
 * instead of bending the view), and `zoom` multiplies it (the head forward, or a look through binoculars: the eye
 * does not move).
 */
export function cockpitFocal(W, H, zoom = 1, bottom = 0, station = EYE_STATION) {
  const down = panelDown(station);
  // Portrait is width-limited. The outer bezel lies about 0.18 focal
  // lengths from centre. Allow 72 px on the right for the throttle.
  if (H > W) return Math.max(1, Math.min((W / 2 - 72) / 0.18, (0.8 * H - bottom - 128) / down)) * zoom;
  // A phone on its side: 0.45, where the airspeed's figures reach the 5 arc minutes that 20/20 reads at 32 cm (docs/phone-picture.md).
  return Math.max(0.75 * H / down, (H < 500 ? 0.45 : 0.40) * Math.hypot(W, H)) * zoom;
}

/**
 * The Cessna's cockpit view for a pilot of a given height (aircraft/pilot-eye.js; cm, null for today's design eye): what
 * FRAMING.c172 has, from that pilot's eye. `station`: the eye for cockpitFocal and cockpitBoresight; `slide`: how far aft the
 * drawn seat has gone with the pilot (m).
 */
export function pilotFraming(height = null, sitting = null) {
  if (!Number.isFinite(height) && !Number.isFinite(sitting)) return { seat: SEAT, sillTan: FRAMING.c172.sillTan, station: EYE_STATION, slide: 0 };
  const p = pilotEye(height, sitting);
  return { seat: p.seat, sillTan: Math.tan(cutoff(0, p.eye).deg * Math.PI / 180), station: p.station, slide: p.slide };
}

/**
 * The SR-71. The core knows its airframe by fuselage station: its "eye" is the point at FS 230, 0.9 m above the centre of
 * gravity's water line; its main wheels are at FS 920 and stand 2.05 m under that line at rest (core/src/sr71/mod.rs EYE, struts,
 * REST_HEIGHT; test/eye-chain.test.mjs reads all three from the flying core). FS 230 is 3 m ahead of the pilot: only a label for a
 * point of the airframe. Each drawn model is put on the physics by that point, and the view is taken from the model's own seat.
 * Both renderers draw one airframe, measured from photographs of 61-7976 (lab/hero/aircraft/sr71/, from which bake/aircraft.py makes
 * the WebGL2 one), its origin at FS 900 on the core's centre of gravity's water line, hung by rig.js at SR71_TILT.
 *   SR71_HERO_EYE, SR71_EYE_BODY   the core's point in its axes.
 *   SR71_PILOT      the drawn pilot's eye (lab/hero/aircraft/sr71/cockpit.js EYE as rig.js hangs it), and SR71_SHIFT from the core's
 *                   point to it; the WebGPU renderer makes that move itself (renderer.js viewOf). It is at FS 290, 60 in aft of the core's.
 * SR71_CONTACT_Z, SR71_MAINS_X: the drawn wheels. The mains stand at FS 940 [measured], the core's at FS 920 [its estimate].
 */
export const SR71_CORE = Object.freeze({ eye: 230, mains: 920, up: 0.9, rest: 2.05 });
export const SR71_CONTACT_Z = 1.9, SR71_MAINS_X = -1.0214;
export const SR71_PILOT = [15.505, 0.0, -0.779];
const SR71_CORE_Z = SR71_CONTACT_Z - SR71_CORE.rest - SR71_CORE.up;
export const SR71_HERO_EYE = [(900 - SR71_CORE.eye) * IN, 0.0, SR71_CORE_Z], SR71_EYE_BODY = SR71_HERO_EYE;
export const SR71_SHIFT = SR71_PILOT.map((v, i) => v - SR71_EYE_BODY[i]);
/**
 * The drawn airframe's lines have their x axis along the photographs' level. Measured on 61-7976 that axis is 2.4 degrees nose-up of the
 * attitude the core flies (its fuselage reference line): the wing lies 1.2 degrees nose-up of the axis, and the core's reference line 1.2 above the wing
 * (NASA TP-2002-210718). The wheels say the same: parked, the ground is 2.0 degrees nose-up of the axis, and the core stands at 0.4 to 0.7. ESTIMATED
 * +/- 0.6 (docs/pilot-eye.md). lab/hero/aircraft/sr71/rig.js applies it, once, to everything drawn: SR71_PILOT and SR71_MAINS_X have it in them.
 */
export const SR71_TILT = 2.4 * Math.PI / 180;
/** The Cessna's (core/src/c172/airframe.rs eye; the drawn main wheels). */
export const C172_EYE_BODY = CORE_EYE, C172_CONTACT_Z = GEAR_DRAWN.main[2];

/**
 * SCAFFOLDING: the body camera of an SR-71 standing where the Cessna's physics is: same attitude, its wheels on the
 * Cessna's contact plane, the eye at the point the SR-71's core reports. Writes into `out` (same shape as the input). Pure.
 */
export function scaffoldBody(body, out) {
  for (const k of ["fwd", "right", "down"]) out[k].set(body[k]);
  for (let i = 0; i < 3; i++) {
    const cg = body.eye[i] - (body.fwd[i] * C172_EYE_BODY[0] + body.right[i] * C172_EYE_BODY[1] + body.down[i] * C172_EYE_BODY[2]);
    const cgSr = cg + body.down[i] * (C172_CONTACT_Z - SR71_CONTACT_Z);
    out.eye[i] = cgSr + body.fwd[i] * SR71_EYE_BODY[0] + body.right[i] * SR71_EYE_BODY[1] + body.down[i] * SR71_EYE_BODY[2];
  }
  return out;
}

/**
 * The pilot's own adjustments of the seat view, each with its range and the step one key press makes:
 * `seatHeight` (metres up; the seat's travel, aircraft/c172-geometry.js), `lean` (metres towards the panel: as far
 * as a strapped-in torso goes, CHOSEN 0.25 m) and `zoom` (times the focal length, the eye where it is; steps of a
 * sixth of a stop of field, CHOSEN, from the whole panel at 1 to a single instrument at 4).
 */
export const SEAT_VIEW = Object.freeze({
  seatHeight: { min: -SEAT_TRAVEL, max: SEAT_TRAVEL, step: 0.01, rest: 0 },
  lean: { min: 0, max: 0.25, step: 0.025, rest: 0 },
  zoom: { min: 1, max: 4, factor: Math.pow(2, 1 / 4), rest: 1 },
});
/** One press: `what` of SEAT_VIEW moved one step in direction `dir` (+1 or -1) from `value`, kept in its range. */
export function seatViewStep(what, value, dir) {
  const r = SEAT_VIEW[what], v = value ?? r.rest;
  const next = r.factor ? v * Math.pow(r.factor, dir) : v + r.step * dir;
  // Snap to the step grid (so ten presses up and ten down come back exactly) and to the range.
  const snapped = r.factor ? Math.pow(r.factor, Math.round(Math.log(next) / Math.log(r.factor))) : Math.round(next / r.step) * r.step;
  return Math.min(r.max, Math.max(r.min, +snapped.toFixed(6)));
}

/**
 * The camera in the scene's north-east-down frame from a snapshot. `rel` relates the core's anchor frame to the
 * scene frame (world.js `relate`). Writes into `out` = { eye, fwd, right, down }, each a Float64Array(3).
 */
export function cameraFromSnapshot(s, rel, out) {
  const w = s.view_w, x = s.view_x, y = s.view_y, z = s.view_z, m = rel.rotation;
  // Columns of the body-to-anchor rotation are the body axes in the anchor frame.
  rotateInto(out.fwd, m, 1 - 2 * (y * y + z * z), 2 * (x * y + w * z), 2 * (x * z - w * y));
  rotateInto(out.right, m, 2 * (x * y - w * z), 1 - 2 * (x * x + z * z), 2 * (y * z + w * x));
  rotateInto(out.down, m, 2 * (x * z + w * y), 2 * (y * z - w * x), 1 - 2 * (x * x + y * y));
  rotateInto(out.eye, m, s.eye_north, s.eye_east, s.eye_down);
  for (let i = 0; i < 3; i++) out.eye[i] += rel.offset[i];
  return out;
}
function rotateInto(target, m, c0, c1, c2) {
  for (let i = 0; i < 3; i++) target[i] = m[i * 3] * c0 + m[i * 3 + 1] * c1 + m[i * 3 + 2] * c2;
}
export const newCamera = () => ({ eye: new Float64Array(3), fwd: new Float64Array(3), right: new Float64Array(3), down: new Float64Array(3) });
