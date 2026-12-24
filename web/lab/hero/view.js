// From the page's camera and aircraft to the matrices the shaders are given: numbers in, numbers out, no GPU. The renderer
// (renderer.js) draws with these and test/eye-page-*.test.mjs checks them on the real page against a second calculation.
import { m4, v3 } from "./gpu.js";
import { toW } from "./data/frame.js";
import { CORE_EYE } from "../../aircraft/c172-geometry.js";
import { SR71_HERO_EYE, SR71_SHIFT } from "../../camera.js";

const RAD = Math.PI / 180, neg = (a) => a.map((v) => -v);

/** Earth-centred metres -> [latitude, longitude (degrees), height above the WGS-84 ellipsoid (m)]. */
export function geodeticOf(p) {
  const a = 6378137, f = 1 / 298.257223563, e2 = f * (2 - f), r = Math.hypot(p[0], p[1]);
  let lat = Math.atan2(p[2], r * (1 - e2)), h = 0;
  for (let k = 0; k < 6; k++) { const s = Math.sin(lat), n = a / Math.sqrt(1 - e2 * s * s); h = r / Math.cos(lat) - n; lat = Math.atan2(p[2], r * (1 - e2 * n / (n + h))); }
  return [lat / RAD, Math.atan2(p[1], p[0]) / RAD, h];
}

/**
 * The page's scene frame (world.js localFrame: north-east-down about an anchor) into W. point(p) -> { w, lat, lon, h,
 * vec }: the point's place in W and `vec(v)`, a scene-frame direction as a W direction there (through north-east-down
 * at the point itself: W's axes are east, up and south of the chart of latitude and longitude).
 */
export function sceneToW(frame) {
  const O = frame.origin, [N, E, D] = frame.axes;
  return (p) => {
    const [lat, lon, h] = geodeticOf([0, 1, 2].map((i) => O[i] + N[i] * p[0] + E[i] * p[1] + D[i] * p[2]));
    const sl = Math.sin(lat * RAD), cl = Math.cos(lat * RAD), so = Math.sin(lon * RAD), co = Math.cos(lon * RAD);
    const n = [-sl * co, -sl * so, cl], e = [-so, co, 0], d = [-cl * co, -cl * so, -sl];
    const vec = (v) => {
      const x = [0, 1, 2].map((i) => N[i] * v[0] + E[i] * v[1] + D[i] * v[2]);
      return [v3.dot(e, x), -v3.dot(d, x), -v3.dot(n, x)];
    };
    return { w: toW(lat, lon, h), lat, lon, h, vec };
  };
}

/** The point the core calls the eye, in the drawn model's axes (forward, right, down of its centre of gravity). */
const coreEye = (type) => (type === "sr71" ? SR71_HERO_EYE : CORE_EYE);

/** A body of the page's scene (eye, fwd, right, down) in W: { cg: its centre of gravity (sceneToW), bodyToW (rows; forward, up, right) }. */
export function placed(body, type, toHero) {
  const E = coreEye(type), cg = toHero([0, 1, 2].map((i) => body.eye[i] - (body.fwd[i] * E[0] + body.right[i] * E[1] + body.down[i] * E[2])));
  const f = cg.vec(body.fwd), r = cg.vec(body.right), u = neg(cg.vec(body.down));
  return { cg, bodyToW: new Float32Array([f[0], u[0], r[0], f[1], u[1], r[1], f[2], u[2], r[2]]) };
}

/**
 * The page's camera in W. lens: { width, height, focal, cy } (pixels). aircraft: { body, type, posW, bodyToW, lift } or null.
 * floor(eye) -> the lowest the eye may be there, or -Infinity.
 */
export function cameraIn(camera, mode, { width, height, focal, cy }, toHero, aircraft, floor) {
  const e = toHero(camera.eye), eye = e.w.slice();
  if (aircraft) {
    // Near the aircraft the eye is placed from it by the true offset. W's metres are exact only at the airport's latitude
    // (a degree of longitude is 15 % longer at 30 N): between two positions taken there separately the seat, 14 m ahead of
    // the SR-71's centre, slid by half a metre 350 km to the south.
    const { body: b, type, posW, bodyToW: R, lift } = aircraft, E = coreEye(type);
    const d = e.vec([0, 1, 2].map((i) => camera.eye[i] - (b.eye[i] - (b.fwd[i] * E[0] + b.right[i] * E[1] + b.down[i] * E[2]))));
    if (Math.hypot(...d) < 400) for (let k = 0; k < 3; k++) eye[k] = posW[k] - (k === 1 ? lift : 0) + d[k];
    // The eye rides with the aircraft's lift when it is the aircraft's (the seat, the chase); never under the ground drawn.
    if (Math.hypot(eye[0] - posW[0], eye[2] - posW[2]) < 60) eye[1] += lift;
    // The seat drawn is not where the core's eye is on the SR-71 (camera.js SR71_SHIFT): move the camera, in body axes.
    if ((mode === "cockpit" || mode === "eye") && type === "sr71") {
      const [f, r, down] = SR71_SHIFT;
      for (let k = 0; k < 3; k++) eye[k] += R[k * 3] * f - R[k * 3 + 1] * down + R[k * 3 + 2] * r;
    }
  }
  if (mode !== "cockpit") eye[1] = Math.max(eye[1], floor(eye));
  return { eye, dir: v3.norm(e.vec(camera.fwd)), up: v3.norm(neg(e.vec(camera.down))), near: mode === "cockpit" && aircraft ? 0.08 : 0.3,
    tanX: width / 2 / focal, tanY: height / 2 / focal, centre: [0, 1 - 2 * cy / height] };
}

/** The view (turning only: everything is drawn relative to the eye) and the projection of that camera, reversed depth. */
export function matricesOf(cam, aspect) {
  // Symmetric from a field of view, or the page's (its own tangents, the boresight off the centre).
  const tanY = cam.tanY ?? Math.tan(cam.fov / 2), tanX = cam.tanX ?? tanY * aspect, [cx, cy] = cam.centre ?? [0, 0];
  const proj = cam.tanY === undefined ? m4.perspective(cam.fov, aspect, cam.near) : new Float32Array([1 / tanX, 0, 0, 0, 0, 1 / tanY, 0, 0, 0, 0, 0, -1, 0, 0, cam.near, 0]);
  proj[8] = -cx; proj[9] = -cy;
  const back = v3.scale(cam.dir, -1), right = v3.norm(v3.cross(cam.dir, cam.up)), up = v3.cross(right, cam.dir);
  const view = m4.viewFromBasis(right, up, back);
  return { tanX, tanY, cx, cy, proj, view, viewProj: m4.mul(proj, view), right, up, back };
}
