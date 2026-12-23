// What is painted and cut on the outside of SR-71A 61-7976, and where: measured from photographs of it by projecting them onto
// the airframe those photographs also gave (web/lab/hero/aircraft/sr71/lines.js; docs/sr71-photogrammetry.md). Metres; stations s
// aft of the nose's joint with its boom, half-breadths z, heights h; angles round a nacelle in degrees up from its outboard side.
// Both renderers draw from this one list: sr71.js (WebGL2) and lab/hero/aircraft/sr71/ (WebGPU).
//   There: the serial "17976" in 157 mm figures on the rudders; the red line round the spine and along the inner wing that says
//   where to walk; a rescue arrow beside each canopy sill; the refuelling receptacle's red edges; a yellow disc on the left chine.
//   Not there: "U.S. AIR FORCE" and the star and bars, which both drawings used to have.
//   Left out: the painted tiger's head under the serial, a signed work whose artist's leave this public repository has not got;
//   and the small red lettering round the cockpits, which no photograph shows well enough to read.
export const PLACE = {
  serial: { text: "17976", s: [27.452, 28.047], h: [2.457, 2.614] },
  // Beside the pilot's sill, both sides: the arrow's box.
  rescue: { s: [4.72, 5.30], z: [0.640, 0.810] },
  // The walkway's line, [s, half-breadth], thin round the spine's foot to the corner, then 5 cm wide [three photographs agree
  // to 3 cm, both sides]; a short one at the nacelle's root; one across the nacelle's outer fillet, ahead of the blow-in doors.
  walk: [[13.9, 0.97], [14.6, 1.13], [15.1, 1.27], [15.6, 1.38], [16.1, 1.49], [16.6, 1.60], [16.78, 1.635], [17.1, 1.585], [17.5, 1.49], [18.0, 1.435], [18.5, 1.405], [19.5, 1.36], [20.5, 1.335], [21.5, 1.313], [23.5, 1.255], [25.5, 1.222], [27.5, 1.165], [28.5, 1.080]],
  thin: 16.72, root: { s: [25.7, 27.6], z: 3.42 }, cross: { s: 26.25, z: [5.12, 5.36] },
  nose: { s: [1.32, 1.755], z: 0.040 },   // a red outline on the nose's crown
  receptacle: { s: [9.36, 10.32], z: [0.165, 0.216], door: [9.60, 10.32, 0.085] },
  disc: { s: 5.74, z: -1.02, r: 0.075 },
  // The long seam along each side of the body [three photographs, 3 cm].
  seam: [[0, 0.30], [4.1, 0.50], [5.5, 0.60], [7, 0.62], [10, 0.64], [13, 0.65], [16, 0.68], [19, 0.70], [22, 0.70], [32, 0.70]],
  beads: 0.074,   // the wing's chordwise beads, their pitch [eleven patches in three photographs, 73 to 76 mm]
  red: [0.42, 0.045, 0.045], yellow: [0.55, 0.38, 0.04],   // linear, faded
};
/** The blow-in doors: a row round the barrel ahead of the ejector, hinged at their front edges and hanging open on the ground:
 *  their middles' angles and half-widths. Fifteen on a 22.2 deg pitch with a gap for the stub fin; the eight on the upper half are
 *  seen, the lower ones carry the row on [E]. */
export const DOORS = { s: [26.36, 26.87], at: Array.from({ length: 15 }, (_, k) => (127.7 + 22.164 * k) % 360), half: 7.7, depth: 0.13 };
/** The barrel's louvred openings, stations and angles: the bypass's ring, and three groups of three behind it. What the lower
 *  half has, no photograph shows. */
export const VENTS = [
  { s: [[19.41, 19.67]], at: [[28, 47.5], [54.4, 84.5], [111.5, 153.5], [157.7, 177]] },
  { s: [[20.33, 20.53], [20.57, 20.91], [20.97, 21.29]], at: [[28, 48], [89, 109.6], [156.7, 177]] },
];
/** The ejector's front seam and its exit; twelve flaps, 30 deg each. */
export const EJECTOR = { seam: 27.95, exit: 29.00 };
/** How the stations' frame hangs in the drawn airframe's body axes (lab/hero/aircraft/sr71/rig.js, checked against it in
 *  test/sr71-photogrammetry.test.mjs): x forward = c (s0 - s) + sn h, up = c h - sn (s0 - s) + dy. */
export const HANG = { s0: 20.2692, c: 0.9993902, sn: 0.0349187, dy: 0.2501204 };
