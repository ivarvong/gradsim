// Which frame the scene is drawn in, and the eye's own frame for the sky. Pure (no DOM, no WebGL).
//
// The scene's coordinates are a local tangent frame (x east, y up, z south): near a region, the region's own frame (its
// layers' vertices are baked in it, so nothing about them changes); farther than SWITCH from it, a frame re-anchored on
// the ellipsoid under the eye whenever the eye has moved REANCHOR from its origin (floating origin: Thorne 2005, "Using a
// floating origin to improve fidelity and performance of large, distributed virtual worlds"), so scene coordinates near
// the eye stay small and exact in single precision. Only the sky, the clouds and the continental base are drawn there;
// the region's layers are drawn in their own frame when it is the scene's.
//
// The sky's tables are computed in the eye's own east-up-south axes, which differ from the scene's by the angle between
// the verticals of the eye and of the frame's origin (0.9 degrees 100 km away): `localAxes` gives the eye's axes in scene
// coordinates, so the sky's horizon is where the drawn horizon is at any distance from the origin.
import { localFrame, relate } from "../world.js";
import { geodetic, ecef, enu } from "./lod.js";

export const SWITCH = 150000, HYSTERESIS = 10000, REANCHOR = 30000;

/** ECEF of a scene point (x east, y up, z south) of a frame from world.js localFrame. */
export function sceneToEcef(frame, p) {
  const [N, E, D] = frame.axes, o = frame.origin;
  const n = -p[2], e = p[0], d = -p[1];
  return [o[0] + N[0] * n + E[0] * e + D[0] * d, o[1] + N[1] * n + E[1] * e + D[1] * d, o[2] + N[2] * n + E[2] * e + D[2] * d];
}
/** A direction (scene axes) in ECEF. */
export function sceneDirToEcef(frame, v) {
  const [N, E, D] = frame.axes;
  return [N[0] * -v[2] + E[0] * v[0] + D[0] * -v[1], N[1] * -v[2] + E[1] * v[0] + D[1] * -v[1], N[2] * -v[2] + E[2] * v[0] + D[2] * -v[1]];
}
/** An ECEF direction in a frame's scene axes. */
export function ecefDirToScene(frame, v) {
  const [N, E, D] = frame.axes, dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  return [dot(E, v), -dot(D, v), -dot(N, v)];
}

/** The eye's own east, up and south axes in a frame's scene axes (rows of the scene-to-eye rotation). */
export function localAxes(frame, lat, lon) {
  const { north, east, up } = enu(lat, lon);
  return [ecefDirToScene(frame, east), ecefDirToScene(frame, up), ecefDirToScene(frame, north.map((v) => -v))];
}

/**
 * The frame chooser. `regionFrame` from world.js localFrame (the renderer's own), `centre` the middle of the region's
 * data (null: a base-only place, always the floating frame). `choose(eyeEcef)` returns
 * { frame, region: bool, changed: bool, geo: { lat, lon, h } }. In the region's frame within SWITCH of its origin
 * (horizontally), with HYSTERESIS; else the floating frame.
 */
export function createFrameChooser(regionFrame, centre = { lat: regionFrame.lat, lon: regionFrame.lon }) {
  let floating = null, inRegion = !!centre;
  return {
    choose(eye) {
      const geo = geodetic(eye);
      const g = ecef(geo.lat, geo.lon, 0), og = centre ? ecef(centre.lat, centre.lon, 0) : null;
      const d = og ? Math.hypot(g[0] - og[0], g[1] - og[1], g[2] - og[2]) : Infinity;
      const was = inRegion;
      inRegion = inRegion ? d < SWITCH + HYSTERESIS : d < SWITCH - HYSTERESIS;
      let changed = was !== inRegion;
      if (inRegion) return { frame: regionFrame, region: true, changed, geo };
      if (!floating) { floating = localFrame(geo.lat, geo.lon, 0); changed = true; }
      else {
        const fo = floating.origin;
        if (Math.hypot(g[0] - fo[0], g[1] - fo[1], g[2] - fo[2]) > REANCHOR) { floating = localFrame(geo.lat, geo.lon, 0); changed = true; }
      }
      return { frame: floating, region: false, changed, geo };
    },
    /** How a frame sits in another (world.js relate) for moving the camera between them. */
    relate,
  };
}

/** Elevation (rad, <= 0) of the atmosphere model's horizon from `h` metres above its ground sphere (radius km). */
export const modelHorizon = (h, RG = 6360) => -Math.acos(RG / (RG + Math.max(h, 1) * 0.001));

/**
 * The range the aerial-perspective table must reach (m): the far plane at the ground (unchanged there), and from
 * altitude the distance to the horizon plus the distance at which 4.5 km of terrain beyond it shows, with a margin.
 */
export function aerialRange(eyeMsl, far) {
  const R = 6371000, h = Math.max(eyeMsl, 0);
  const wanted = Math.max(far, Math.min(2.5e6, 1.1 * (Math.sqrt(2 * R * h) + Math.sqrt(2 * R * 4500))));
  // Below 3 km the haze (60 km visibility: 2 % contrast at 60 km, Koschmieder) hides what lies past the far plane: the
  // table keeps its range there, and so its resolution near the eye; it grows to the horizon's by 8 km.
  const t = Math.min(1, Math.max(0, (h - 3000) / 5000));
  return far + (wanted - far) * t * t * (3 - 2 * t);
}
