// Where the view is taken from: the pilot's eye (cockpit), or outside the aircraft (chase). Pure functions on the
// camera that render.js's cameraFromSnapshot fills: { eye, fwd, right, down }, Float64Array(3) each, in the scene's
// north-east-down frame. Physics never sees any of this.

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

/** The pilot's eye relative to the centre of gravity, body axes (m): core/src/c172.rs `eye`. */
export const EYE_BODY = [0.10, 0.0, -0.29];
/** The glareshield's sill on the centreline (layers/aircraft.js: 1.0 m ahead of the centre of gravity, 0.14 m above it),
 * as the tangent of its angle under the eye's boresight: 0.15 / 0.90, 9.5 degrees. */
export const SILL_TAN = (EYE_BODY[2] - -0.14) / (EYE_BODY[0] - 1.0);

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
    const c = Math.cos(yaw), s = Math.sin(yaw);
    const dir = [h[0] * c - h[1] * s, h[0] * s + h[1] * c, 0];        // turned clockwise seen from above (NED)
    const d = view?.distance ?? 16, up = view?.height ?? 3.5;
    const eye = [cg[0] - dir[0] * d, cg[1] - dir[1] * d, cg[2] - up];
    const target = [cg[0], cg[1], cg[2] - (view?.target ?? 0.6)];
    const fwd = unit([target[0] - eye[0], target[1] - eye[1], target[2] - eye[2]]);
    // North-east-down is right-handed: right = down x forward (forward north gives east), down = forward x right.
    const r = unit(cross([0, 0, 1], fwd));
    const down = cross(fwd, r);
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
  out.eye.set(body.eye);
  // The left seat (view.seat, body axes). The head still yaws and pitches about that point.
  const seat = view?.seat;
  if (seat) for (let i = 0; i < 3; i++) out.eye[i] += body.fwd[i] * (seat[0] || 0) + body.right[i] * (seat[1] || 0) + body.down[i] * (seat[2] || 0);
  out.fwd.set(f2); out.right.set(r1); out.down.set(d2);
  return out;
}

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
  out.yaw = Math.max(-2.36, Math.min(2.36, (view.yaw ?? 0) + dx * k));
  out.pitch = Math.max(-0.96, Math.min(1.05, (view.pitch ?? 0) - dy * k));
  return out;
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
  // The left seat looks 9 degrees down and 9 degrees right (CHOSEN): the six-pack stays in front of the pilot,
  // the stack comes into a 78 degree frame, and the sill stays above 40 % of the viewport (cockpit_check).
  c172: { distance: 16, height: 3.5, target: 0.6, rest: { yaw: 0.16, pitch: -0.16 }, sillTan: 0.15 / 0.90 },
  // The SR-71's cockpit view rests 10 degrees down (CHOSEN): its instruments sit 25 to 45 degrees under the eye line.
  // Its sill: the coaming's edge 1.0 m ahead of and 0.125 m under the eye (aircraft/cockpit.js sr71Cockpit).
  sr71: { distance: 46, height: 8, target: 1.0, rest: { yaw: 0, pitch: -0.17 }, sillTan: 0.125 / 1.0 },
};

/** The SR-71 model's pilot eye and gear contact in its body axes (bake/aircraft.py header; checked against the baked
 * file in test/aircraft.test.mjs), and the Cessna's (core/src/c172.rs: eye; gear contact 1.20 m below the CG). */
export const SR71_EYE_BODY = [13.45, 0.0, -0.9], SR71_CONTACT_Z = 1.9;
export const C172_EYE_BODY = [0.10, 0.0, -0.29], C172_CONTACT_Z = 1.20;
/** Where the left-seat pilot sits relative to the physics eye (body axes, metres). The physics eye stays on the
 *  centreline (core c172.rs); chase and tower still derive the centre of gravity from C172_EYE_BODY. The cockpit
 *  and the eye view add this, so the camera is the left seat. x is aft, so an 80 mm instrument is about
 *  75 cm from the eye. At 78° that is about 87 px on a 1280-wide frame, and the whole panel stays in view. */
export const C172_SEAT = [-0.22, -0.25, 0];
/** Horizontal field of the seat view, the framing of the reference 172 photo. Portrait keeps the older focal length. */
export const C172_HFOV = 78 * Math.PI / 180;
export function flightFocal(width, height) {
  if (width >= height) return (width / 2) / Math.tan(C172_HFOV / 2);
  return Math.hypot(width, height) * 0.46;
}

/**
 * SCAFFOLDING: the body camera of an SR-71 standing where the Cessna's physics is: same attitude, its wheels on the
 * Cessna's contact plane, the eye at the SR-71's pilot. Writes into `out` (same shape as the input). Pure.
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
