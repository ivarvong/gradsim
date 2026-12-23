// Moving parts: a part's `anim` (plain data, so it survives the bake) turned into a body-frame matrix from the sim's
// state each frame.
//
// anim: a step or a list of steps, applied to the part's points in order, then the parent's matrix if `parent`:
//   { hinge: { point: [x, y, z], axis: [x, y, z] }, input, gain?, offset?, map?, clamp? }   rotate about a line (right-handed, radians)
//   { slide: { axis: [x, y, z] }, input, gain?, offset?, map? }                             translate along an axis (metres)
//   { scale: { point: [x, y, z] }, input, ... }                                            grow from a point, the same every way
//   { parent: "partName" }                                                                  ride on another part
// `input` is a path into the state ("elevator", "controls.throttle", "instruments.kias"); a missing value is 0.
// value = map ? piecewise-linear lookup of the input in [[in, out], ...] : input; then value * gain + offset.
// State keys used by the 172 (data/aircraft.js createFlight().state()): aileronL, aileronR, elevator, rudder (rad,
// trailing edge down / right positive), flapL, flapR (rad), propAngle, wheelL, wheelR, noseWheel (rad), controls
// { pitch, roll, yaw (-1..1), throttle, mixture, carbHeat (0..1), flaps (0..1), trim (-1..1), fuel }, instruments {...}.

const get = (s, path) => { let v = s; for (const k of path.split(".")) { v = v?.[k]; if (v === undefined || v === null) return 0; } return typeof v === "number" ? v : v === true ? 1 : 0; };
function lookup(map, x) {
  if (x <= map[0][0]) return map[0][1];
  for (let k = 0; k + 1 < map.length; k++) if (x <= map[k + 1][0]) { const a = map[k], b = map[k + 1]; return a[1] + (b[1] - a[1]) * (x - a[0]) / (b[0] - a[0] || 1); }
  return map[map.length - 1][1];
}
const IDENT = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
/** a * b, column-major 4x4. */
export function mul4(a, b, o = new Float32Array(16)) {
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) o[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
  return o;
}
function stepMatrix(st, state) {
  let v = st.input ? get(state, st.input) : 0;
  if (st.map) v = lookup(st.map, v);
  v = v * (st.gain ?? 1) + (st.offset ?? 0);
  if (st.clamp) v = Math.min(st.clamp[1], Math.max(st.clamp[0], v));
  const o = new Float32Array(IDENT);
  if (st.hinge) {
    const [x, y, z] = st.hinge.axis, l = Math.hypot(x, y, z) || 1, ax = x / l, ay = y / l, az = z / l, c = Math.cos(v), s = Math.sin(v), t = 1 - c, p = st.hinge.point;
    o[0] = t * ax * ax + c; o[1] = t * ax * ay + s * az; o[2] = t * ax * az - s * ay;
    o[4] = t * ax * ay - s * az; o[5] = t * ay * ay + c; o[6] = t * ay * az + s * ax;
    o[8] = t * ax * az + s * ay; o[9] = t * ay * az - s * ax; o[10] = t * az * az + c;
    o[12] = p[0] - (o[0] * p[0] + o[4] * p[1] + o[8] * p[2]); o[13] = p[1] - (o[1] * p[0] + o[5] * p[1] + o[9] * p[2]); o[14] = p[2] - (o[2] * p[0] + o[6] * p[1] + o[10] * p[2]);
  } else if (st.scale) { const p = st.scale.point; o[0] = o[5] = o[10] = v; for (let k = 0; k < 3; k++) o[12 + k] = p[k] * (1 - v);
  } else if (st.slide) { const a = st.slide.axis; o[12] = a[0] * v; o[13] = a[1] * v; o[14] = a[2] * v; }
  return o;
}
/**
 * Body-frame matrices of every part that moves: parts [{ name, anim }] -> { name: Float32Array(16) } (column-major).
 * Parts without `anim` are absent (identity).
 */
export function poseMatrices(parts, state) {
  const byName = new Map(parts.map((p) => [p.name, p])), done = new Map();
  const of = (p, depth = 0) => {
    if (!p?.anim) return null;
    if (done.has(p.name)) return done.get(p.name);
    let m = new Float32Array(IDENT), parent = null;
    for (const st of Array.isArray(p.anim) ? p.anim : [p.anim]) { if (st.parent) { parent = st.parent; continue; } m = mul4(stepMatrix(st, state), m); }
    if (parent && depth < 8) { const pm = of(byName.get(parent), depth + 1); if (pm) m = mul4(pm, m); }
    done.set(p.name, m); return m;
  };
  const out = {};
  for (const p of parts) { const m = of(p); if (m) out[p.name] = m; }
  return out;
}
