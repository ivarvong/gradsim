// The SR-71's surfaces in the hero renderer (render.js `model.shading`): the aircraft lab's own surface function
// (lab-shade.js sr71Wgsl: the satin black's panel-to-panel tone, gloss and waviness, the seams, the saw-tooth
// radar-absorbing edge panels, the wing's chordwise beads, the ejectors' heat tint and soot, the inlet's titanium, the
// spike's bleed band, the red markings) behind render.js's per-model hook:
//   fn modelSurface(ids, p (body), uv, nb (body normal), fw) -> MS { n (body), albedo, metal, rough, coat, occ, on }
// The lab's grazing "sheen" lobe has no slot in the G-buffer; it is folded into the clear coat's weight (a broad,
// rough coat reads the same at the hero's distances).
import { sr71Wgsl } from "./lab-shade.js";

export const SHADING = {
  name: "sr71",
  wgsl: sr71Wgsl({ sampler: "linS" }) + /* wgsl */`
fn modelSurface(ids: vec4u, p: vec3f, uv: vec2f, nb: vec3f, fw: f32) -> MS {
  let r = sr71(ids, p, uv, nb, fw);
  var o: MS;
  o.n = r.n; o.albedo = r.albedo; o.metal = r.metal; o.rough = r.rough; o.coat = r.coat; o.occ = r.occ; o.on = r.on;
  return o;
}
`,
};
