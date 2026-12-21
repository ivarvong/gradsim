// The far forest: beyond the distance at which trees are drawn one by one (impostors), the canopy as a lit,
// self-shadowing surface: a height field over the whole tile at 75 m, raised from the drawn ground by the canopy height
// measured by the lidar (bake/wide.py, 15 m cells: the mean of the cells near each node, tapered where the cover thins),
// drawn only where the cover is over 25 %. Its normals come from its own slopes, so a stand's sunlit side and its shaded
// side read at a distance, and it receives the terrain's horizon shadows. Its colour is the photograph under it (the same
// virtual texture the ground reads, gfx/imagery.js), moved to the date's season as a bare broadleaf crown or an
// evergreen one (the leaf-off ground share decides how much of each), keeping the photo's texture of crowns and gaps.
// It appears by the same screen-space noise with which the impostors disappear (gfx/forest.js), so the hand-over has no
// line. Measured: heights and cover. Derived: the colour's season.
// Where the bake closed part of a cell (water, pavement, a building: bake/treemask.py, canopy.closed) that part carries no
// canopy here either, and the surface ends where under half of the 75 m about a point is open canopy: at a straight shore
// or wood edge that is the edge itself (the share falls linearly across it), not a skirt sloping out over the lake.
import { program, linked } from "./gl.js";
import { COMMON_GLSL, FRAME_GLSL } from "./shading.js";
import { IMAGERY_GLSL } from "./imagery.js";

import { EDGE } from "../objectgeom.js";
export { SHELL_STEP, shellNodes } from "../objectgeom.js";

const VS = `#version 300 es
in vec3 a_pos; in vec3 a_attr;     // scene position (raised), cover, evergreen share, share of the 75 m about it that is open canopy
${FRAME_GLSL}
out vec3 v_pos; out vec3 v_attr;
void main() { v_pos = a_pos; v_attr = a_attr; gl_Position = viewProj * vec4(a_pos, 1.0); }`;
const FS = `#version 300 es
precision highp float;
in vec3 v_pos; in vec3 v_attr;
${COMMON_GLSL}
${IMAGERY_GLSL}
uniform vec2 u_fade;          // impostor distance, its fade width: the shell is drawn where the impostors are not
uniform float u_imageryOn; uniform float u_imgScale;
uniform vec3 u_leafOff;       // the bare broadleaf crowns' mean albedo (from the impostor atlas)
uniform vec3 u_evergreen;     // the evergreens' mean albedo
out vec4 o;
void main() {
  float d = distance(eyeT.xz, v_pos.xz);
  float fade = smoothstep(u_fade.x - u_fade.y, u_fade.x, d);
  float noise = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  if (noise <= 1.0 - fade) discard;     // the impostors keep noise <= 1 - fade (forest.js): the shell takes the rest
  if (v_attr.z < ${(EDGE - 0.05).toFixed(2)} + 0.1 * noise) discard;   // the wood's edge, dithered over a tenth
  vec3 n = normalize(cross(dFdx(v_pos), dFdy(v_pos)));
  if (n.y < 0.0) n = -n;
  vec2 g = gridOf(v_pos.xz) / (gridSize.xy - 1.0);
  vec4 photo = u_imageryOn > 0.5 ? imagery(g, dFdx(g), dFdy(g)) : vec4(0.0);
  float lum = dot(photo.rgb, vec3(0.2126, 0.7152, 0.0722)) * u_imgScale;
  float ev = v_attr.y;
  vec3 crown = mix(u_leafOff, u_evergreen, ev);
  // The photo's crowns and gaps as a brightness pattern around the season's crown colour (its leaf-on green replaced).
  float rel = photo.a > 0.5 ? clamp(lum / 0.07, 0.5, 1.8) : 1.0;
  vec3 albedo = mix(crown, crown * rel, 0.8);
  // Leaf-on: the photo's own colour.
  albedo = mix(albedo, photo.rgb * u_imgScale, season.x * (1.0 - ev) * photo.a);
  vec2 vis = terrainShadow(v_pos);
  // A canopy is rough: light enters its gaps and is lost (about 30 % less than a smooth surface of its albedo, CHOSEN).
  vec3 E = irradiance(normalize(mix(n, vec3(0.0, 1.0, 0.0), 0.3)), v_pos, vis, 0.85) * 0.7;
  o = finish(applyAerial(albedo / M_PI * E * exposure(), v_pos), 1.0);
}`;

/**
 * The shell on the GPU: `geo` from objectgeom.js canopyShellGeometry (made in the page's workers). Resolves, once its
 * program is linked, to { draw(f, fade, colours, imagery), stats }.
 */
export async function createCanopyShell(gl, geo) {
  const prog = program(gl, VS, FS);
  await linked([prog]);
  const { pos, idx } = geo;
  const vao = gl.createVertexArray();
  gl.bindVertexArray(vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, pos, gl.STATIC_DRAW);
  for (const [name, size, at] of [["a_pos", 3, 0], ["a_attr", 3, 12]]) {
    const loc = gl.getAttribLocation(prog.p, name);
    if (loc >= 0) { gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 24, at); }
  }
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idx, gl.STATIC_DRAW);
  gl.bindVertexArray(null);
  const stats = geo.stats;
  return {
    stats,
    /** fade: [impostor distance, fade width]; colours: { leafOff, evergreen } linear albedos; img: the imagery layer or null. */
    draw(f, fade, colours, img) {
      gl.useProgram(prog.p);
      gl.uniform2f(prog.uniforms.u_fade, fade[0], fade[1]);
      gl.uniform1f(prog.uniforms.u_imageryOn, img?.on ? 1 : 0);
      gl.uniform1f(prog.uniforms.u_imgScale, img?.scale ?? 1);
      img?.uniforms?.(prog.uniforms);
      gl.uniform3f(prog.uniforms.u_leafOff, ...colours.leafOff);
      gl.uniform3f(prog.uniforms.u_evergreen, ...colours.evergreen);
      gl.enable(gl.DEPTH_TEST); gl.depthMask(true); gl.disable(gl.BLEND); gl.enable(gl.CULL_FACE); gl.cullFace(gl.BACK);
      gl.bindVertexArray(vao);
      gl.drawElements(gl.TRIANGLES, idx.length, gl.UNSIGNED_INT, 0);
      gl.bindVertexArray(null);
      gl.disable(gl.CULL_FACE);
      return 1;
    },
  };
}
