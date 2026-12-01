// The Cessna 172P panel, in body axes (x forward, y right, z down, metres from the centre of gravity).
// One description, used by the cockpit mesh (aircraft/cockpit.js) and by anything that has to draw into a slot.
//
// The eye is on the centreline (core c172.rs), so the six-pack is centred on it. A later radio / CDI draws into
// `radios` only: that well is empty on purpose. Do not move the six-pack to make room; phone landscape already
// has the lower row at the bottom of the view (camera.js FRAMING.c172.rest.pitch).
//
// `x(z)` is the panel face, a few millimetres toward the pilot of the airframe's panel (layers/aircraft.js).

/** Panel face x at a given z. Twelve millimetres toward the pilot of the airframe panel (layers/aircraft.js),
 *  which leans from x 0.62 at z -0.13 to x 0.60 at z 0.35. The instrument wells sit in that gap, still in
 *  front of the airframe, so the solid shell cannot hide them. */
export const panelX = (z) => 0.62 - (z + 0.13) / 0.48 * 0.02 - 0.012;

/** Axes of the face: u right, w down, n toward the pilot. */
export const PANEL_AXES = { u: [0, 1, 0], w: [0, 0, 1], n: [-1, 0, 0] };

// Six primary flight instruments, the tachometer and the trim indicator. y, z, and the diameter (m).
// Positions are the ones the phone landscape view was framed for. Do not spread them.
const FLIGHT = {
  airspeed: { y: -0.097, z: -0.092, d: 0.08 },
  attitude: { y: 0, z: -0.092, d: 0.08 },
  altimeter: { y: 0.097, z: -0.092, d: 0.08 },
  turn: { y: -0.097, z: 0.005, d: 0.08 },
  heading: { y: 0, z: 0.005, d: 0.08 },
  vsi: { y: 0.097, z: 0.005, d: 0.08 },
  tach: { y: -0.19, z: 0.005, d: 0.066 },
};

/** Rectangular trim indicator, left of the airspeed indicator. */
export const TRIM_SLOT = { y: -0.175, z: -0.092, w: 0.026, h: 0.08 };

/**
 * The empty avionics well, right of the six-pack. A nav radio, a com radio or a CDI draws into this rectangle
 * and nowhere else on the panel. Coordinates are the face of the well (the back is 12 mm into the panel).
 * y0..y1 rightward, z0..z1 downward.
 */
export const RADIOS = { y0: 0.20, y1: 0.36, z0: -0.10, z1: 0.09, recess: 0.008 };

/** Rocker switches under the six-pack, left to right. Poses are static (up or down); they are not wired to the kernel. */
export const SWITCHES = [
  { name: "beacon", y: -0.15, up: true },
  { name: "land", y: -0.105, up: false },
  { name: "taxi", y: -0.06, up: false },
  { name: "nav", y: -0.015, up: true },
  { name: "strobe", y: 0.03, up: true },
  { name: "pitot", y: 0.075, up: false },
].map((s) => ({ ...s, z: 0.062 }));

/**
 * Controls that move with the sim. Pivots are in body axes. The vertex shader poses them (aircraft/cockpit.js):
 * yoke by pitch and roll, throttle and mixture by their levers (0..1), trim by the trim axis (-1..1),
 * the flap lever by the detent (0..1 across the four stops), the fuel handle by the selector position (0..3).
 */
export const CONTROLS = {
  // Shafts leave the panel just under the lower row of the six-pack, not from the footwell corners.
  yokeL: { y: -0.30, z: 0.048 },
  yokeR: { y: 0.44, z: 0.048 },
  throttle: { y: 0.145, z: 0.02 },
  mixture: { y: 0.185, z: 0.02 },
  trim: { y: -0.28, z: 0.07 },
  flaps: { y: 0.16, z: 0.078 },
  fuel: { y: -0.30, z: 0.10 },
};

export const C172_PANEL = {
  instruments: FLIGHT,
  trim: TRIM_SLOT,
  radios: RADIOS,
  switches: SWITCHES,
  controls: CONTROLS,
  /** True when a circle overlaps the radio well. For the layout test. */
  radiosClear() {
    const r = RADIOS;
    for (const h of Object.values(FLIGHT)) {
      const dy = h.y < r.y0 ? r.y0 - h.y : h.y > r.y1 ? h.y - r.y1 : 0;
      const dz = h.z < r.z0 ? r.z0 - h.z : h.z > r.z1 ? h.z - r.z1 : 0;
      if (Math.hypot(dy, dz) < h.d / 2 + 0.008) return false;
    }
    return r.y0 > 0.15;
  },
};
