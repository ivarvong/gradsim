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
import { program } from "./gl.js";
import { COMMON_GLSL, FRAME_GLSL } from "./shading.js";
import { IMAGERY_GLSL } from "./imagery.js";

export const SHELL_STEP = 75;      // m between nodes (CHOSEN: the far forest seen from the pattern needs no finer)

/** The share of canopy cell k that is open to trees (bake/treemask.py's sub-cell mask; 1 without it). */
const openShare = (canopy, k) => {
  let c = canopy.closed ? canopy.closed[k] : 0, n = 0;
  for (; c; c &= c - 1) n++;
  return 1 - n / 16;
};

/**
 * The shell's nodes from the canopy grid: per node [height to raise by (m), cover, evergreen share, open canopy share],
 * row 0 south, `rows` x `cols` at SHELL_STEP. Cover and height are means over the cells within half a step and a
 * cell more (as before the mask), each cell weighted by its open share; the open canopy share is over the cells within half
 * a step exactly (the node's own ground, cells in part by the part). Pure; tested.
 */
export function shellNodes(canopy) {
  const h = canopy.header, { south, west, north, east } = h.bounds;
  const mLat = h.cell_m / h.dlat, mLon = h.cell_m / h.dlon;
  const rows = Math.floor((north - south) * mLat / SHELL_STEP) + 1, cols = Math.floor((east - west) * mLon / SHELL_STEP) + 1;
  const half = SHELL_STEP / h.cell_m / 2, r = Math.round(half);
  // A node stands on a cell's corner: cell a covers [a, a + 1) cells from it, and this much of it is within half a step.
  const within = (a) => Math.max(0, Math.min(a + 1, half) - Math.max(a, -half));
  const evCal = h.cover_calibration?.evergreen_by_share_level;
  const nodes = new Float32Array(rows * cols * 4);
  for (let i = 0; i < rows; i++) for (let j = 0; j < cols; j++) {
    const lat = south + i * SHELL_STEP / mLat, lon = west + j * SHELL_STEP / mLon;
    const ci = Math.round((lat - south) / h.dlat), cj = Math.round((lon - west) / h.dlon);
    let hs = 0, cs = 0, ev = 0, n = 0, open = 0, no = 0;
    for (let a = -r; a <= r; a++) for (let b = -r; b <= r; b++) {
      const ii = ci + a, jj = cj + b;
      if (ii < 0 || jj < 0 || ii >= h.rows || jj >= h.cols) continue;
      const k = ii * h.cols + jj, o = openShare(canopy, k), c = ((canopy.packed[k] >> 2) & 7) / 7 * o, share = ((canopy.packed[k] & 3) + 0.5) * 0.08;
      hs += canopy.height[k] * c; cs += c; ev += (evCal?.[canopy.packed[k] & 3] ?? Math.min(1, Math.max(0, (0.2 - share) / 0.15))) * c; n++;
      const w = within(a) * within(b);
      no += w; if (c > 0 && canopy.height[k] > 0) open += o * w;
    }
    const cov = n ? cs / n : 0, height = cs > 0 ? hs / cs : 0;
    // Tapered where the cover thins: full height from 50 % cover.
    nodes.set([height * Math.min(1, cov / 0.5) * 0.92, cov, cs > 0 ? ev / cs : 0, no ? open / no : 0], (i * cols + j) * 4);
  }
  return { rows, cols, nodes, lat: (i) => south + i * SHELL_STEP / mLat, lon: (j) => west + j * SHELL_STEP / mLon };
}

const EDGE = 0.5;                  // the surface ends where this share of the node spacing about a point is open canopy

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
 * Build the shell from the canopy grid (objects.js parseCanopy) and the drawn ground `place(lat, lon)` -> scene [x, y, z].
 * Returns { draw(f, fade, colours, imagery), stats }.
 */
export function createCanopyShell(gl, canopy, place) {
  const prog = program(gl, VS, FS);
  const { rows, cols, nodes, lat, lon } = shellNodes(canopy);
  const pos = new Float32Array(rows * cols * 6), cover = new Float32Array(rows * cols), open = new Float32Array(rows * cols);
  for (let i = 0; i < rows; i++) for (let j = 0; j < cols; j++) {
    const k = i * cols + j, p = place(lat(i), lon(j));
    pos.set([p[0], p[1] + nodes[4 * k], p[2], nodes[4 * k + 1], nodes[4 * k + 2], nodes[4 * k + 3]], k * 6);
    cover[k] = nodes[4 * k + 1]; open[k] = nodes[4 * k + 3];
  }
  const idx = [];
  for (let i = 0; i + 1 < rows; i++) for (let j = 0; j + 1 < cols; j++) {
    const a = i * cols + j, b = a + 1, c = a + cols, d = c + 1;
    if (Math.max(cover[a], cover[b], cover[c], cover[d]) < 0.25) continue;
    if (Math.max(open[a], open[b], open[c], open[d]) < EDGE - 0.05) continue;      // every fragment of it would be discarded
    idx.push(a, b, c, b, d, c);
  }
  const vao = gl.createVertexArray();
  gl.bindVertexArray(vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, pos, gl.STATIC_DRAW);
  for (const [name, size, at] of [["a_pos", 3, 0], ["a_attr", 3, 12]]) {
    const loc = gl.getAttribLocation(prog.p, name);
    if (loc >= 0) { gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 24, at); }
  }
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint32Array(idx), gl.STATIC_DRAW);
  gl.bindVertexArray(null);
  const stats = { vertices: rows * cols, triangles: idx.length / 3, bytes: pos.byteLength + idx.length * 4, step: SHELL_STEP };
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
