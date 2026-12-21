// Estimated dimensions in metres. Both the moulding and the slide use the same
// datum, so the headliner can't show through the open end of the barrel.
import { frame, lerp, linspace, mad, toFrame } from "../../geom/kernel.js";
import { wallFrame } from "./cabin-kit.js";

const FS = 35.55, WL = 32.6;
export function ventFrame(side) {
  const wall = wallFrame(FS, WL, side);
  return frame(mad(wall.o, wall.z, 0.031), [-0.63, -0.38, -side * 0.68], wall.x);
}

export function ventilator(part, side) {
  const f = ventFrame(side), M = name => part.model.mat(name);
  const segs = Math.max(40, Math.round(64 * Math.sqrt(part.model.detail)));
  const turn = (name, profile) => part.lathe(profile, {
    origin: f.o, axis: f.z, ref: f.x, segs, lod: false, mat: M(name),
  });

  // The shoe follows the compound curve above the door. Start it just inside
  // the lining, then blend into the slanted circular seat of the pull tube.
  part.surface((a, t) => {
    const x = Math.cos(a), y = Math.sin(a);
    const w = wallFrame(FS - 2.05 * x, WL - side * 1.69 * y, side);
    const base = mad(w.o, w.z, -0.003);
    const lip = toFrame(f, [0.036 * x, 0.036 * y, 0]);
    return lerp(base, lip, t);
  }, linspace(0, 2 * Math.PI, segs), [0, 1], { mat: M("cabTrim") });
  turn("cabTrim", [[0.036, 0], [0.0355, 0.0013], [0.034, 0.002], [0.027, 0.002], [0.026, 0.001], [0.026, -0.004]]);
  turn("rubber", [[0.0266, 0], [0.0266, 0.002], [0.026, 0.003], [0.024, 0.003], [0.023, 0.002], [0.023, 0]]);
  for (const x of [-0.0305, 0.0305]) {
    part.lathe([[0.0024, 0.0018], [0.0024, 0.0026], [0.0017, 0.003], [0, 0.0031]],
      { origin: mad(f.o, f.x, x), axis: f.z, segs: 16, mat: M("steel") });
    for (const w of [1, -1]) part.rbox([x, 0, 0.0031], [w > 0 ? 0.00145 : 0.00024, w < 0 ? 0.00145 : 0.00024, 0.0001], 0,
      { frame: f, mat: M("cavity") });
  }

  // Sliding sleeve, ribbed finger grip, rolled lip and recessed dark throat.
  turn("steelDark", [[0.0236, -0.001], [0.0236, 0.027]]);
  turn("plasticBlack", [[0.0235, 0.025], [0.026, 0.026], [0.0267, 0.027],
    [0.0267, 0.029], [0.0261, 0.0296], [0.0267, 0.0302], [0.0267, 0.032],
    [0.0261, 0.0326], [0.0267, 0.0332], [0.0267, 0.035], [0.026, 0.036],
    [0.025, 0.0365], [0.022, 0.0365], [0.021, 0.0355], [0.021, 0.032]]);
  turn("cabGrille", [[0.021, 0.032], [0.0205, 0.007], [0.019, 0.003]]);
  turn("cavity", [[0.019, 0.003], [0, 0.003]]);
  for (const y of [-0.009, 0, 0.009]) {
    part.rbox([0, y, 0.015], [Math.sqrt(0.021 ** 2 - y ** 2), 0.00075, 0.005], 0.0006,
      { frame: f, mat: M("plasticBlack"), segs: 2 });
  }
}
