// Reflections in the C172 pilot's view. Use the same flat apertures and dash
// as the WebGL light transport. Geometry in B, in metres. Soften each edge
// by the angular spread of the glass, so it stays stable while turning.
import { WINDOWS, GLARESHIELD_TOP } from "../../../../aircraft/c172-geometry.js";
import { fromPage } from "./lines.js";

const vec = p => "vec3f(" + fromPage(p).map(v => v.toFixed(6)).join(",") + ")";
const quad = points => "aperture(p, ray, " + points.map(vec).join(", ") + ")";

export const REFLECTION_WGSL = /* wgsl */`
fn aperture(p: vec3f, ray: vec3f, a: vec3f, b: vec3f, c: vec3f, d: vec3f) -> f32 {
  let normal = normalize(cross(b - a, d - a));
  let dn = dot(ray, normal);
  if (abs(dn) < 1e-5) { return 0.0; }
  let t = dot(a - p, normal) / dn;
  if (t <= 0.001) { return 0.0; }
  let hit = p + ray * t;
  let x = min(dot(hit - a, cross(normal, normalize(b - a))), dot(hit - c, cross(normal, normalize(d - c))));
  let y = min(dot(hit - b, cross(normal, normalize(c - b))), dot(hit - d, cross(normal, normalize(a - d))));
  let spread = 0.003 + 0.022 * t;
  return smoothstep(-spread, spread, min(x, y));
}
fn dashReflection(p: vec3f, ray: vec3f) -> f32 {
  return ${quad(GLARESHIELD_TOP)};
}
fn dialReflection(p: vec3f, ray: vec3f) -> f32 {
  var visible = 0.0;
  ${WINDOWS.filter(w => !w.name.startsWith("windscreen")).map(w => `visible = max(visible, ${quad(w.quad)});`).join("\n  ")}
  return visible;
}`;
