// The drag chute: a ribbon canopy streaming behind its compartment on the upper aft body [web/aircraft/sr71.js draws the same
// one: 9 m across, 24 m behind; bake/aircraft.py: Flight Manual Figure 1-1 item 27 for the place, ILLUSTRATIVE for the size
// and colour]. One part, grown from its compartment by state.chute (0 stowed .. 1 open, renderer.js) and drawn only while
// it is out. `loose`: it is not part of the airframe's size (the shadow box, the level of detail, the occlusion bake).
import { linspace, curve } from "../geom/kernel.js";
import { B } from "./lines.js";
import { skinAt } from "./shape.js";

export const MATERIALS = [{ name: "chuteNylon", baseColor: [0.55, 0.38, 0.22], metallic: 0, roughness: 0.9, coat: 0, kind: "plain", grain: "fabric" }];
const S0 = 22.0, R = 4.5, SKIRT = 24.0, CONFLUENCE = 6.0, GORES = 24, RIBBONS = 11;

export function generate(model) {
  const D = Math.sqrt(model.detail), at = B(S0, skinAt(S0, 0).top, 0), M = model.mat("chuteNylon");
  const part = model.part("dragChute", { loose: true, shadow: false,
    anim: { scale: { point: at }, input: "chute" } });
  const n = Math.max(12, Math.round(GORES * 4 * D)), prof = curve([[0, 0.98], [1.4, 0.94], [2.8, 0.76], [3.9, 0.40], [4.2, 0.05]]);
  // Behind the attachment by x, out from the axis by r; the skirt between two lines bellies out by a few per cent.
  const cloth = (v, a) => { const [x, r] = prof(v), q = r * R * (1 + 0.035 * Math.abs(Math.sin(a * GORES / 2)) * (1 - v)); return [at[0] - SKIRT - x, at[1] + 0.6 + q * Math.cos(a), at[2] + q * Math.sin(a)]; };
  // Ribbons with open slots between, and the vent at the crown.
  part.surface(cloth, linspace(0, 1, Math.max(12, Math.round(RIBBONS * 6 * D))), linspace(0, 2 * Math.PI, n),
    { mat: M, double: true, clip: D < 0.4 ? undefined : (v) => Math.min(0.94 - v, Math.abs(((v * RIBBONS) % 1) - 0.5) * -1 + 0.42) });
  const knot = [at[0] - CONFLUENCE, at[1] + 0.3, at[2]];
  for (let k = 0; k < GORES; k += D < 0.4 ? 3 : 1) part.tube([knot, cloth(0, 2 * Math.PI * k / GORES)], [0.012, 0.012], { segs: 4, mat: M, caps: "none" });
  part.tube([at, knot], [0.035, 0.035], { segs: 6, mat: M, caps: "none" });
}
