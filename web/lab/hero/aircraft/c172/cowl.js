// The engine cowl's nose bowl: the front face inside the lip, with its openings. (First pass: a closed face.)
import { linspace } from "../geom/kernel.js";
import { X, skin, NOSE_FACE_FS, PROP } from "./lines.js";

export function cowl(model, ctx) {
  const M = (n) => model.mat(n), fus = model.part("fuselage");
  const xf = X(NOSE_FACE_FS), c = [xf + 0.012, PROP.thrustY, 0];
  // The face: from the lip's inner edge in to the thrust line, a little domed.
  fus.surface((u, g) => { const p = skin(xf, g); return [xf + 0.012 * (1 - u * u), c[1] + (p[1] - c[1]) * u, c[2] + (p[2] - c[2]) * u]; }, linspace(0.02, 1, 12), ctx.gs.filter((_, k) => k % 2 === 0), { flip: true, mat: M("fibreglass") });
}
