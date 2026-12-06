// The light housing assembly (LHA) of a PAPI unit as geometry: a box on three frangible legs over a concrete pad,
// its two lenses in the front face under a visor. Pure (no WebGL): layers/lights.js places and draws it.
//
// Sources: aids.js PAPI_UNIT (FAA AC 150/5345-28H 3.2.2, 3.2.3, 3.7 and AC 150/5340-30J 7.5.4.7 for what they fix; the
// rest CHOSEN there). The unit frame: x out along the beam's axis towards the approaching aircraft (horizontal), y up,
// z to the left of x (so x, y, z is right-handed), the origin on the ground under the middle of the housing.
import { PAPI_UNIT } from "../aids.js";

/**
 * Linear albedos. International Orange, Federal Color 12197 ([28H] 3.7): APPROXIMATE, the colour chip's nominal sRGB
 * of about (228, 80, 36). Galvanised conduit, cured concrete and an unlit lens: CHOSEN, ordinary values.
 */
export const LHA_ALBEDO = { housing: [0.77, 0.080, 0.018], leg: [0.42, 0.43, 0.44], pad: [0.40, 0.39, 0.37], lens: [0.03, 0.03, 0.035] };

/** A box from `lo` to `hi` (unit frame), pitched up by `tilt` radians about z through `pivot`: pushes 24 vertices. */
function box(out, lo, hi, colour, tilt = 0, pivot = [0, 0, 0]) {
  const c = Math.cos(tilt), s = Math.sin(tilt);
  const turn = ([x, y, z]) => { const dx = x - pivot[0], dy = y - pivot[1]; return [pivot[0] + dx * c - dy * s, pivot[1] + dx * s + dy * c, z]; };
  const dir = ([x, y, z]) => [x * c - y * s, x * s + y * c, z];
  const P = (i, j, k) => [i ? hi[0] : lo[0], j ? hi[1] : lo[1], k ? hi[2] : lo[2]];
  // Each face: its normal and four corners, counter-clockwise seen from outside.
  const faces = [
    [[1, 0, 0], P(1, 0, 0), P(1, 1, 0), P(1, 1, 1), P(1, 0, 1)], [[-1, 0, 0], P(0, 0, 1), P(0, 1, 1), P(0, 1, 0), P(0, 0, 0)],
    [[0, 1, 0], P(0, 1, 0), P(0, 1, 1), P(1, 1, 1), P(1, 1, 0)], [[0, -1, 0], P(0, 0, 0), P(1, 0, 0), P(1, 0, 1), P(0, 0, 1)],
    [[0, 0, 1], P(0, 0, 1), P(1, 0, 1), P(1, 1, 1), P(0, 1, 1)], [[0, 0, -1], P(0, 0, 0), P(0, 1, 0), P(1, 1, 0), P(1, 0, 0)],
  ];
  for (const [n, ...corners] of faces) {
    const base = out.positions.length / 3, nn = dir(n);
    for (const p of corners) { out.positions.push(...turn(p)); out.normals.push(...nn); out.colours.push(...colour); }
    out.indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
}

/**
 * One unit's mesh in the unit frame, the housing pitched up to its setting angle `aimDeg` about the lens centre.
 * Returns { positions, normals, colours, indices } (plain arrays; the opaque parts) and `lenses`: [{ centre, right,
 * up, normal, radius }], the lit apertures in the front face, and `source`, the point the light is taken to leave
 * from (between the lenses).
 */
export function lhaMesh(aimDeg = 3, unit = PAPI_UNIT) {
  const out = { positions: [], normals: [], colours: [], indices: [] };
  const { length: L, width: W, height: H, lens, leg, pad } = unit, tilt = aimDeg * Math.PI / 180;
  const front = L / 2, pivot = [front, lens, 0], bottom = lens - H / 2;
  // The pad: a slab to the frost line in life, its top just proud of the grade here (CHOSEN 5 cm; a foot wider than the unit).
  box(out, [-L / 2 - 0.3, -0.3, -W / 2 - 0.3], [L / 2 + 0.3, pad, W / 2 + 0.3], LHA_ALBEDO.pad);
  // Three legs ([28H] 3.2.3.1): two under the front, one under the back, from the pad to the housing.
  for (const [x, z] of [[front - 0.12, W / 2 - 0.06], [front - 0.12, -W / 2 + 0.06], [-L / 2 + 0.12, 0]]) {
    box(out, [x - leg, pad, z - leg], [x + leg, bottom + 0.01, z + leg], LHA_ALBEDO.leg);
    // The frangible coupling and floor flange at the foot: a wider collar (2-in coupling, about 9 cm across the flange).
    box(out, [x - 1.5 * leg, pad, z - 1.5 * leg], [x + 1.5 * leg, pad + 0.07, z + 1.5 * leg], LHA_ALBEDO.leg);
  }
  box(out, [-L / 2, bottom, -W / 2], [front, lens + H / 2, W / 2], LHA_ALBEDO.housing, tilt, pivot);
  // The visor ([28H] 3.2.2 item 4: an overhang keeps rain and snow off the lenses): CHOSEN 12 cm.
  box(out, [front, lens + H / 2 - 0.015, -W / 2], [front + 0.12, lens + H / 2, W / 2], LHA_ALBEDO.housing, tilt, pivot);
  const c = Math.cos(tilt), s = Math.sin(tilt), normal = [c, s, 0], up = [-s, c, 0];
  const lenses = [];
  for (let i = 0; i < unit.lamps; i++) {
    const z = (i - (unit.lamps - 1) / 2) * W / unit.lamps;
    // A millimetre proud of the face so the aperture is not fought over by the box behind it.
    lenses.push({ centre: [front + 0.002 * c, lens + 0.002 * s, z], right: [0, 0, 1], up, normal, radius: unit.lensRadius });
  }
  return { ...out, lenses, source: [front, lens, 0] };
}

/** Area of a unit's lenses, m2: the lit aperture its intensity leaves from (luminance = cd / area). */
export const lensArea = (unit = PAPI_UNIT) => unit.lamps * Math.PI * unit.lensRadius ** 2;
