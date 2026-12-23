// How the drawn SR-71 is hung in the flight model's body axes: B' = R B + d, one rigid motion for every vertex, pose, lamp and
// the eye (index.js buildSR71), undone where its surfaces are laid out (hero-shade.js).
//   R: the lines' level is the photographs'. The core's x axis is its fuselage reference line, from which the wing plane is 1.2 deg
//      nose-down [SRC: Moes02 p. 5; core/src/sr71/aero.rs] and in the photographs' level 1.15 nose-UP; and the ground the wheels
//      stand on is 2.0 deg nose-up from that level [P976], while the parked core stands at 0.4 to 0.7. Both ask for 2.4 deg
//      nose-down: web/camera.js SR71_TILT, applied here and nowhere else.
//   d: the drawn main wheels stand SR71_CONTACT_Z under the origin, where the physics' ground is (web/camera.js).
import { SR71_CONTACT_Z, SR71_TILT } from "../../../../camera.js";
import { GEAR, S_CG } from "./lines.js";

const C = Math.cos(SR71_TILT), S = Math.sin(SR71_TILT);
export const RIG = Object.freeze({ c: C, s: S, dy: -SR71_CONTACT_Z - (GEAR.ground(GEAR.main.s) * C - (S_CG - GEAR.main.s) * S) });
/** A direction and a point, from the lines' frame B to the body's. */
export const turned = ([x, y, z]) => [C * x + S * y, C * y - S * x, z];
export const hung = (q) => { const v = turned(q); v[1] += RIG.dy; return v; };
/** Every vertex and normal of a part, and its box. In place. */
export function hangPart(p) {
  for (const [a, dy] of [[p.positions, RIG.dy], [p.normals, 0]]) for (let k = 0; k < a.length; k += 3) { const x = a[k], y = a[k + 1]; a[k] = C * x + S * y; a[k + 1] = C * y - S * x + dy; }
  if (!p.bounds) return;
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity], P = p.positions;
  for (let k = 0; k < P.length; k++) { const i = k % 3; if (P[k] < min[i]) min[i] = P[k]; if (P[k] > max[i]) max[i] = P[k]; }
  Object.assign(p.bounds, { min, max });
}
/** A part's pose M (column-major) in the lines' frame, as one in the body's: T M T^-1. */
export function hangPose(M) {
  const o = new Float32Array(16), t = [0, 0, 0, 0];
  for (let j = 0; j < 4; j++) {          // M T^-1, then T from the left; T^-1 q = R' (q - d)
    if (j === 0) for (let i = 0; i < 4; i++) t[i] = C * M[i] + S * M[4 + i];
    else if (j === 1) for (let i = 0; i < 4; i++) t[i] = C * M[4 + i] - S * M[i];
    else if (j === 2) for (let i = 0; i < 4; i++) t[i] = M[8 + i];
    else for (let i = 0; i < 4; i++) t[i] = M[12 + i] - RIG.dy * (C * M[4 + i] - S * M[i]);
    o[j * 4] = C * t[0] + S * t[1]; o[j * 4 + 1] = C * t[1] - S * t[0] + RIG.dy * t[3]; o[j * 4 + 2] = t[2]; o[j * 4 + 3] = t[3];
  }
  return o;
}
/** The same, undone, in the surface shader: the lines' point and direction of a body's, and the body's direction of a line's. */
const f = (v) => v.toFixed(6);
export const RIG_WGSL = /* wgsl */`
fn unhung(q: vec3f) -> vec3f { let y = q.y - (${f(RIG.dy)}); return vec3f(${f(C)} * q.x - ${f(S)} * y, ${f(S)} * q.x + ${f(C)} * y, q.z); }
fn unturned(v: vec3f) -> vec3f { return vec3f(${f(C)} * v.x - ${f(S)} * v.y, ${f(S)} * v.x + ${f(C)} * v.y, v.z); }
fn turned(v: vec3f) -> vec3f { return vec3f(${f(C)} * v.x + ${f(S)} * v.y, ${f(C)} * v.y - ${f(S)} * v.x, v.z); }
`;
