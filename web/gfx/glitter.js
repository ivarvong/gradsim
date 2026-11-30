// Point lights reflected by water: the glitter path. A light at distance from a wavy surface is reflected towards the eye
// by every facet tilted to the half vector between the eye and the light, with the probability the slope distribution
// gives that tilt; so its reflection is the microfacet BRDF of the Sun's glint (layers/water.js) with the light's own
// illuminance at each point of the water, evaluated per pixel over the patch of water where it is not negligible.
// At the grazing angles of an approach that patch is long towards the eye and narrow across: the streak a pilot sees
// under every light across a lake at night.
//
// Sources: Cox and Munk (1954) slope statistics (water.js); Walter et al. (2007) microfacet BRDF with Smith masking;
// Schlick (1994) Fresnel. The patch: along the line between the eye's and the light's feet, out to where the facet slope
// needed reaches s_max = sigma sqrt(ln(peak / floor)) (the Gaussian slope density falls to the display floor there);
// across, to the lateral offset that tilts the half vector by s_max. The water mask (water.js MASK_SIZE) cuts it at
// the shore. Lights are included if within REACH of water (a distance transform of the mask).

import { COMMON_GLSL } from "./shading.js";

/** Lights farther from water than this (m) are left out, CHOSEN: their reflections across a lake are on its far side. */
export const REACH = 2500;

/**
 * Chamfer distance (cells) from each cell of a size x size raster to the nearest non-zero cell (Borgefors 1986, the
 * 3-4 mask divided by 3), two passes, carrying the nearest cell's value along (which water feature it is).
 * Returns the distances (Float32Array); `nearest` (optional Uint8Array) receives the carried values.
 */
export function distanceToWater(raster, size, nearest = null) {
  const d = new Float32Array(size * size).fill(1e9), near = nearest ?? new Uint8Array(size * size);
  for (let k = 0; k < raster.length; k++) if (raster[k]) { d[k] = 0; near[k] = raster[k]; }
  const a = 1, b = 4 / 3;
  const relax = (k, q, w) => { if (d[q] + w < d[k]) { d[k] = d[q] + w; near[k] = near[q]; } };
  for (let i = 0; i < size; i++) for (let j = 0; j < size; j++) {
    const k = i * size + j;
    if (j > 0) relax(k, k - 1, a);
    if (i > 0) { relax(k, k - size, a); if (j > 0) relax(k, k - size - 1, b); if (j < size - 1) relax(k, k - size + 1, b); }
  }
  for (let i = size - 1; i >= 0; i--) for (let j = size - 1; j >= 0; j--) {
    const k = i * size + j;
    if (j < size - 1) relax(k, k + 1, a);
    if (i < size - 1) { relax(k, k + size, a); if (j < size - 1) relax(k, k + size + 1, b); if (j > 0) relax(k, k + size - 1, b); }
  }
  return d;
}

/** GLSL: the glitter patch's vertex and fragment work. Needs the frame block, COMMON_GLSL, and an intensity function. */
export const GLITTER_VS = (intensityGlsl) => `#version 300 es
in vec3 a_pos; in vec3 a_col; in vec3 a_light;                    // light position; colour; cd, kind, water level (y)
${COMMON_GLSL}
${intensityGlsl}
uniform sampler2D u_mask; uniform float u_sigma2; uniform float u_on;
out vec3 v_w; flat out vec3 v_lp; flat out vec3 v_col; flat out vec2 v_lamp;
float fresnelG(float c) { return 0.0204 + 0.9796 * pow(1.0 - clamp(c, 0.0, 1.0), 5.0); }
// Tangent of the facet slope that reflects the light at L to the eye from water point W.
float slopeAt(vec3 W, vec3 L) { vec3 h = normalize(normalize(eyeT.xyz - W) + normalize(L - W)); return length(h.xz) / max(h.y, 1e-3); }
void main() {
  float level = a_light.z;
  vec3 E = eyeT.xyz, L = a_pos;
  float he = E.y - level, hl = L.y - level;
  vec2 dEL = L.xz - E.xz; float D = length(dEL);
  bool ok = he > 0.5 && hl > 0.2 && D > 1.0 && u_on > 0.0;
  vec2 u = ok ? dEL / D : vec2(1.0, 0.0), side = vec2(-u.y, u.x);
  // The mirror point and its brightness: E_w F D(0) G / (4 cos) at slope 0.
  float s0 = D * he / (he + hl);
  vec3 W0 = vec3(E.xz + u * s0, level).xzy;
  vec3 toL = L - W0; float dl2 = dot(toL, toL);
  float cosV = he / length(E - W0);
  float I = a_light.x * glitterIntensity(normalize(toL), a_light.y);
  float peak = I * aerial(W0).a / dl2 * fresnelG(cosV) / (M_PI * u_sigma2) / (4.0 * max(cosV, 0.02)) * exposure();
  float floorV = 0.004;
  ok = ok && peak > floorV && textureLod(u_mask, gridUv(W0), 0.0).r > 0.2;
  if (!ok) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); v_w = vec3(0.0); v_lp = vec3(0.0); v_col = vec3(0.0); v_lamp = vec2(0.0); return; }
  float smax = sqrt(u_sigma2 * log(max(peak / floorV, 1.0001)));
  // Along the line: search each way for where the slope needed reaches smax (8 halvings, at most 1.5 km from W0).
  float lo = 0.0, hi = min(s0, 1500.0);
  for (int i = 0; i < 8; i++) { float m = 0.5 * (lo + hi); if (slopeAt(vec3(E.xz + u * (s0 - m), level).xzy, L) < smax) lo = m; else hi = m; }
  float back = hi;
  lo = 0.0; hi = min(D - s0, 1500.0);
  for (int i = 0; i < 8; i++) { float m = 0.5 * (lo + hi); if (slopeAt(vec3(E.xz + u * (s0 + m), level).xzy, L) < smax) lo = m; else hi = m; }
  float fwd = hi;
  float dE = length(E - W0), dL = sqrt(dl2);
  float halfW = 2.0 * smax / (1.0 / dE + 1.0 / dL) + 2.0 * dE * misc.y;
  vec2 corner = vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1));
  vec2 xz = E.xz + u * (s0 - back + corner.y * (back + fwd)) + side * halfW * (corner.x * 2.0 - 1.0);
  v_w = vec3(xz.x, level, xz.y);
  v_lp = L; v_col = a_col; v_lamp = a_light.xy;
  vec3 d = E - v_w; float dist = max(length(d), 1.0);
  gl_Position = ok ? viewProj * vec4(v_w + d / dist * min(0.5 + 3e-7 * dist * dist, 300.0), 1.0) : vec4(2.0, 2.0, 2.0, 1.0);
}`;
export const GLITTER_FS = (intensityGlsl) => `#version 300 es
precision highp float;
in vec3 v_w; flat in vec3 v_lp; flat in vec3 v_col; flat in vec2 v_lamp;
${COMMON_GLSL}
${intensityGlsl}
uniform sampler2D u_mask; uniform float u_sigma2;
out vec4 o;
float fresnelG(float c) { return 0.0204 + 0.9796 * pow(1.0 - clamp(c, 0.0, 1.0), 5.0); }
float lambdaB(float cosT, float s2) {
  float a = cosT / sqrt(max(s2 * (1.0 - cosT * cosT), 1e-6));
  return a < 1.6 ? (1.0 - 1.259 * a + 0.396 * a * a) / (3.535 * a + 2.181 * a * a) : 0.0;
}
void main() {
  float wet = smoothstep(0.35, 0.65, texture(u_mask, gridUv(v_w)).r);
  if (wet <= 0.0) discard;
  vec3 V = normalize(eyeT.xyz - v_w), toL = v_lp - v_w; float dl2 = dot(toL, toL); vec3 Lw = toL * inversesqrt(dl2);
  vec3 h = normalize(V + Lw);
  float c = max(h.y, 1e-3), c2 = c * c, tan2 = (1.0 - c2) / c2;
  float Dm = exp(-tan2 / u_sigma2) / (M_PI * u_sigma2 * c2 * c2);
  float G = 1.0 / (1.0 + lambdaB(max(V.y, 1e-3), u_sigma2) + lambdaB(max(Lw.y, 1e-3), u_sigma2));
  float E = v_lamp.x * glitterIntensity(Lw, v_lamp.y) / dl2;
  vec3 Lr = v_col * E * fresnelG(dot(h, V)) * Dm * G / (4.0 * max(V.y, 0.02));
  // Glitter: the BRDF is the mean over many facets; where a pixel covers few waves the light comes from a few of them.
  // Sparkle CHOSEN as a moving cell noise at the peak wavelength's scale (1.4 m), mean 1, faded to its mean where the
  // pixel's footprint covers many cells (illustrative texture over the physical mean).
  float foot = length(fwidth(v_w.xz));
  vec2 q = v_w.xz / 1.4 + vec2(0.7, 0.3) * eyeT.w;
  vec2 cellq = floor(q);
  float hsh = simHash(cellq);
  float spark = mix(pow(hsh, 6.0) * 7.0, 1.0, smoothstep(0.5, 4.0, foot / 1.4));
  o = finish(Lr * exposure() * aerial(v_w).a * wet * spark, 1.0);
}`;

/** Per-light vertex data for the glitter pass: position, colour, cd, kind, water level; 9 floats. */
export const GLITTER_FLOATS = 9;

/**
 * A glitter pass over a set of lights. `maps` from water.js waterMaps; `lights` [{ pos (scene), colour, cd, kind, i, j }]
 * with i, j their grid position; `level(index)` the scene y of water feature `index`. Returns { draw(f, on), count }.
 */
export function createGlitter(gl, prog, maps, tile, lights, frameLevel) {
  if (!maps) return null;
  const size = Math.round(Math.sqrt(maps.raster.length));
  if (!maps.distance) { maps.nearest = new Uint8Array(size * size); maps.distance = distanceToWater(maps.raster, size, maps.nearest); }
  const cell = Math.hypot(tile.rows * tile.step * 110950 / size, tile.cols * tile.step * 84000 / size) / Math.SQRT2;
  const near = [];
  for (const l of lights) {
    const r = Math.round((l.i + 0.5) * size / tile.rows - 0.5), c = Math.round((l.j + 0.5) * size / tile.cols - 0.5);
    if (r < 0 || c < 0 || r >= size || c >= size) continue;
    if (maps.distance[r * size + c] * cell > REACH) continue;
    // The level: the nearest water's (carried by the distance transform).
    const body = maps.nearest[r * size + c];
    if (!body) continue;
    near.push({ ...l, level: frameLevel(body - 1, l) });
  }
  const data = new Float32Array(near.length * GLITTER_FLOATS);
  near.forEach((l, k) => data.set([...l.pos, ...l.colour, l.cd, l.kind, l.level], k * GLITTER_FLOATS));
  const vao = gl.createVertexArray();
  gl.bindVertexArray(vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
  [["a_pos", 3, 0], ["a_col", 3, 3], ["a_light", 3, 6]].forEach(([name, n, at]) => {
    const loc = gl.getAttribLocation(prog.p, name);
    if (loc < 0) return;
    gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, n, gl.FLOAT, false, GLITTER_FLOATS * 4, at * 4); gl.vertexAttribDivisor(loc, 1);
  });
  gl.bindVertexArray(null);
  return {
    count: near.length,
    draw(sigma2, on) {
      if (!near.length) return;
      gl.useProgram(prog.p);
      gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, maps.mask); gl.uniform1i(prog.uniforms.u_mask, 1);
      gl.uniform1f(prog.uniforms.u_sigma2, sigma2);
      if (prog.uniforms.u_on) gl.uniform1f(prog.uniforms.u_on, on);
      gl.bindVertexArray(vao); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, near.length);
      gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, null); gl.activeTexture(gl.TEXTURE0);
    },
  };
}
