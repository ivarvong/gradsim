// The SR-71's surfaces in the hero renderer (render.js `model.shading`): the aircraft lab's own surface function
// (lab-shade.js sr71Wgsl: the satin black's panel-to-panel tone, gloss and waviness, the seams, the saw-tooth
// radar-absorbing edge panels, the wing's chordwise beads, the ejectors' heat tint and soot, the inlet's titanium, the
// spike's bleed band, the red markings) behind render.js's per-model hook:
//   fn modelSurface(ids, p (body), uv, nb (body normal), fw) -> MS { n (body), albedo, metal, rough, coat, occ, on }
// The lab's grazing "sheen" lobe has no slot in the G-buffer and is left out (folded into the coat it greyed the skin).
import { sr71Wgsl } from "./lab-shade.js";
import { GEAR } from "./lines.js";

const Q = new URLSearchParams(globalThis.location?.search ?? "");
// The iron-ball paint is a flat ferrite-loaded black with no clear topcoat [SRC: Merlin p. 16, "high-emissivity black
// paint"]: the lab's coat lobe at half weight and the satin a little rougher here, where the coat is the G-buffer's
// mirror-smooth layer (lighting.js clearcoat, roughness 0.06). Measured on the dusk rear view (r f10): the wing top's
// median at grazing 0.31 -> 0.27 (display), the pale sheen against a sunset sky reduced, not removed (that sheen is the
// sky's reflection at grazing incidence, as in photographs). ?srcoat= / ?srrough= override (tuning).
// index.js buildSR71 raises every point to stand on the physics' ground; the lab's surfaces are laid out in the lines' own
// frame, so take the raise off again (without this the markings sat 0.67 m low: the star on the chine, no serial).
const RAISE = (-1.9 - GEAR.groundH).toFixed(4);
const COAT_K = Number(Q.get("srcoat") ?? "0.5").toFixed(3);
const ROUGH_D = Number(Q.get("srrough") ?? "0.1").toFixed(3);

export const SHADING = {
  name: "sr71",
  wgsl: sr71Wgsl({ sampler: "linS" }) + /* wgsl */`
fn modelSurface(ids: vec4u, p: vec3f, uv: vec2f, nb: vec3f, fw: f32) -> MS {
  let r = sr71(ids, p - vec3f(0.0, ${RAISE}, 0.0), uv, nb, fw);
  var o: MS;
  o.n = r.n; o.albedo = r.albedo; o.metal = r.metal; o.rough = select(r.rough, min(r.rough + ${ROUGH_D}, 1.0), r.metal < 0.5); o.coat = r.coat * ${COAT_K}; o.occ = r.occ; o.on = r.on;
  return o;
}
`,
};
