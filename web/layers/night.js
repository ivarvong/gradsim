// Night layer: once the Sun is below about -6 degrees, street lights along the real streets (TIGER/Line local streets
// and the primary and secondary roads) and building and yard lights over developed land (NLCD), each drawn twice:
// as a point source with the eye's point-spread function (gfx/glare.js) where the luminaire shows its lamp to the
// eye, and as the pool of light it casts on the ground (its candela distribution, I cos^3 / h^2, gfx/streetlights.js).
// Placement and photometry are illustrative (no public inventory of luminaires exists): see gfx/streetlights.js.
import { program, gl3 } from "../render.js";
import { COMMON_GLSL, FRAME_GLSL } from "../gfx/shading.js";
import { SPRITE_VS_GLSL, SPRITE_FS_GLSL, sprite, pointExposure } from "../gfx/glare.js";
import { relativeIntensity } from "../gfx/streetlights.js";
import { LAMPS, LUMINAIRES, LUMINAIRE_ORDER, LUMINAIRE_GLSL, streetLuminaires } from "../gfx/streetlights.js";
import { meshWindow, meshHeight, nightLights, cityLights, parseVectors } from "../surroundings.js";
import { GLITTER_VS, GLITTER_FS, createGlitter } from "../gfx/glitter.js";
import { slopeVariance, WIND } from "./water.js";

const FLOATS = 10;                                       // lamp position 3, ground height 1, colour 3, peak cd, kind, up share
/** Mean reflectance of what the pools fall on, CHOSEN: asphalt 0.05-0.10 (Oke 1987), mostly road, some verge and sidewalk. */
export const POOL_REFLECTANCE = 0.09;
/** A pool is drawn out to this many mounting heights, where its illuminance has fallen under 1 % of the peak's. */
const POOL_RADIUS = 3.5;

const POINT_VS = `#version 300 es
in vec4 a_pos; in vec3 a_col; in vec3 a_lamp;
${COMMON_GLSL}
${LUMINAIRE_GLSL}
${SPRITE_VS_GLSL}
uniform float u_on;
void main() {
  vec3 d = eyeT.xyz - a_pos.xyz;
  float dist = max(length(d), 1.0);
  float gamma = degrees(acos(clamp(-d.y / dist, -1.0, 1.0)));            // from the luminaire's nadir to the eye
  float I = a_lamp.x * relativeIntensity(gamma, a_lamp.y, a_lamp.z) * u_on;
  float E = I * aerial(a_pos.xyz).a / (dist * dist);
  vec3 p = a_pos.xyz + d / dist * min(dist * 0.25, 300.0);
  gl_PointSize = pointSprite(E, a_col);
  gl_Position = I > 0.0 && E * exposure() > 1e-9 ? viewProj * vec4(bend(p), 1.0) : vec4(2.0, 2.0, 2.0, 1.0);
}`;
const POINT_FS = `#version 300 es
precision highp float;
${COMMON_GLSL}
${SPRITE_FS_GLSL}
out vec4 o;
void main() { o = finish(pointSpriteColour(), 1.0); }`;

// The pool: one horizontal square per luminaire (instanced, corners from gl_VertexID) at the ground under it.
const POOL_VS = `#version 300 es
in vec4 a_pos; in vec3 a_col; in vec3 a_lamp;
${FRAME_GLSL}
uniform float u_on; uniform float u_heights[${LUMINAIRE_ORDER.length}];
out vec3 v_off; out vec3 v_col; out vec3 v_lamp; out vec3 v_ground; out float v_fade;
void main() {
  float h = u_heights[int(a_lamp.y + 0.5)], R = ${POOL_RADIUS.toFixed(2)} * h;
  vec2 corner = vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1)) * 2.0 - 1.0;
  vec3 g = vec3(a_pos.x + corner.x * R, a_pos.w, a_pos.z + corner.y * R);
  vec3 d = eyeT.xyz - g; float dist = max(length(d), 1.0);
  // Pools smaller than about two pixels are left to the terrain's average glow over built-up land (they would shimmer).
  float px = R / (length(eyeT.xyz - vec3(a_pos.x, a_pos.w, a_pos.z)) * misc.y);
  v_fade = smoothstep(1.5, 3.0, px) * u_on;
  v_off = vec3(corner * R, h); v_col = a_col; v_lamp = a_lamp; v_ground = g;
  // Towards the eye by more than the depth buffer resolves there (as the water), so the flat square is not cut by the
  // ground it lies on; the terrain's own relief within a pool (a few metres) still hides parts behind a crest.
  gl_Position = v_fade > 0.0 ? viewProj * vec4(bend(g + d / dist * min(0.6 + 3e-7 * dist * dist, 300.0)), 1.0) : vec4(2.0, 2.0, 2.0, 1.0);
}`;
const POOL_FS = `#version 300 es
precision highp float;
in vec3 v_off; in vec3 v_col; in vec3 v_lamp; in vec3 v_ground; in float v_fade;
${COMMON_GLSL}
${LUMINAIRE_GLSL}
out vec4 o;
void main() {
  float r = length(v_off.xy), h = v_off.z;
  if (r > ${POOL_RADIUS.toFixed(2)} * h) discard;
  float gamma = atan(r, h), c = cos(gamma);
  float E = v_lamp.x * relativeIntensity(degrees(gamma), v_lamp.y, v_lamp.z) * c * c * c / (h * h);
  vec3 L = ${POOL_REFLECTANCE} / M_PI * E * v_col * v_fade * (1.0 - smoothstep(0.8, 1.0, r / (${POOL_RADIUS.toFixed(2)} * h)));
  o = finish(L * exposure() * aerial(v_ground).a, 1.0);
}`;

function upload(gl, progs, data) {
  const buffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
  return progs.map(({ prog, instanced }) => {
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    [["a_pos", 4, 0], ["a_col", 3, 4], ["a_lamp", 3, 7]].forEach(([name, size, at]) => {
      const loc = gl.getAttribLocation(prog.p, name);
      if (loc < 0) return;
      gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, size, gl.FLOAT, false, FLOATS * 4, at * 4);
      if (instanced) gl.vertexAttribDivisor(loc, 1);
    });
    gl.bindVertexArray(null);
    return vao;
  });
}

// The street lights' reflections in water: their candela distribution towards the water point (gamma from the nadir).
const GLITTER_INTENSITY = `${LUMINAIRE_GLSL}
float glitterIntensity(vec3 Lw, float kind) { return relativeIntensity(degrees(acos(clamp(Lw.y, -1.0, 1.0))), kind, abs(kind - 1.0) < 0.5 ? ${LUMINAIRES.streetDrop.up} : 0.0); }`;

export function nightLayer({ gl, frame, tile, detail, surroundings, roads, later, water }) {
  const pointProg = program(gl, POINT_VS, POINT_FS);
  const glitterProg = water ? program(gl, GLITTER_VS(GLITTER_INTENSITY), GLITTER_FS(GLITTER_INTENSITY)) : null;
  const poolProg = program(gl, POOL_VS.replace("${FRAME_GLSL}", ""), POOL_FS);
  const win = meshWindow(tile, detail);
  const o = frame.toNed(tile.south, tile.west, 0), n = frame.toNed(tile.south + tile.step, tile.west, 0), e = frame.toNed(tile.south, tile.west + tile.step, 0);
  const perRow = Math.hypot(n[0] - o[0], n[1] - o[1]), perCol = Math.hypot(e[0] - o[0], e[1] - o[1]);
  const inTile = (l) => l.i >= 0 && l.j >= 0 && l.i <= tile.rows - 1 && l.j <= tile.cols - 1;
  // Building and yard lights over developed land (surroundings.js nightLights' "town" points, as before).
  const porches = nightLights([], surroundings?.cover ?? null, perRow, perCol).filter(inTile).map((l) => ({ ...l, kind: "porch", lamp: "warm" }));
  const counts = { street: 0, streetDrop: 0, arterial: 0, porch: 0, streetsLoaded: false };
  let parts = [];                                           // [{ vao points, vao pools, count, pools }]
  const build = (lights) => {
    const data = new Float32Array(lights.length * FLOATS);
    lights.forEach((l, k) => {
      const lum = LUMINAIRES[l.kind], ground = meshHeight(tile, win, l.i, l.j);
      const p = gl3(frame.toNed(tile.south + l.i * tile.step, tile.west + l.j * tile.step, ground + lum.height));
      const g = gl3(frame.toNed(tile.south + l.i * tile.step, tile.west + l.j * tile.step, ground + 0.3));
      data.set(p, k * FLOATS); data[k * FLOATS + 3] = g[1];
      data.set(LAMPS[l.lamp], k * FLOATS + 4);
      data[k * FLOATS + 7] = lum.peak; data[k * FLOATS + 8] = LUMINAIRE_ORDER.indexOf(l.kind); data[k * FLOATS + 9] = lum.up;
    });
    const [points, pools] = upload(gl, [{ prog: pointProg, instanced: false }, { prog: poolProg, instanced: true }], data);
    // Reflections: every luminaire within reach of water, at that water's level (scene y at the light).
    const levelAt = (body, l) => gl3(frame.toNed(tile.south + l.i * tile.step, tile.west + l.j * tile.step, water.levels[body]))[1];
    const glitter = glitterProg ? createGlitter(gl, glitterProg, water, tile, lights.map((l, k) => ({ i: l.i, j: l.j,
      pos: data.subarray(k * FLOATS, k * FLOATS + 3), colour: data.subarray(k * FLOATS + 4, k * FLOATS + 7), cd: data[k * FLOATS + 7], kind: data[k * FLOATS + 8] })), levelAt) : null;
    return { data, points, pools, glitter, count: lights.length, pooled: lights.filter((l) => LUMINAIRES[l.kind].pool).length, poolsFirst: lights.findIndex((l) => LUMINAIRES[l.kind].pool) };
  };
  // Order: luminaires with pools first, so the pool pass draws a prefix.
  const add = (lights) => {
    const sorted = [...lights].sort((a, b) => (LUMINAIRES[b.kind].pool ? 1 : 0) - (LUMINAIRES[a.kind].pool ? 1 : 0));
    for (const l of sorted) if (l.kind in counts) counts[l.kind]++;
    parts.push(build(sorted));
  };
  add([...streetLuminaires(null, roads?.lines ?? [], surroundings?.cover ?? null, tile.step, perRow, perCol).filter(inTile), ...porches]);
  // The local streets arrive after the first frame (a later product, bake/night.py).
  if (later) later("streets").then((buffer) => {
    if (!buffer) { counts.streetsLoaded = true; return; }      // a region without the product: nothing to wait for
    const streets = parseVectors(buffer);
    add(streetLuminaires(streets, [], surroundings?.cover ?? null, tile.step, perRow, perCol).filter(inTile));
    counts.streetsLoaded = true;
  }).catch((err) => console.warn("street lights: " + err));
  const heights = new Float32Array(LUMINAIRE_ORDER.map((k) => LUMINAIRES[k].height));
  let on = 0, lastF = null;
  /**
   * For the README's counts: an upper bound on the fragments the last frame's sprites and pools covered (no air, every
   * light in the frustum counted at its sprite's full square), from the same photometry and sprite as the shaders.
   */
  const work = () => {
    if (!lastF) return null;
    const f = lastF, m = f.viewProj, pixDeg = f.pixel * 180 / Math.PI, sigma = Math.max(0.6, 0.42 * f.dpr);
    let sprites = 0, spriteFragments = 0, poolsDrawn = 0, poolFragments = 0;
    for (const p of parts) for (let k = 0; k < p.count; k++) {
      const o = k * FLOATS, x = p.data[o], y = p.data[o + 1], z = p.data[o + 2];
      const cw = m[3] * x + m[7] * y + m[11] * z + m[15];
      if (cw <= 1) continue;
      const cx = (m[0] * x + m[4] * y + m[8] * z + m[12]) / cw, cy = (m[1] * x + m[5] * y + m[9] * z + m[13]) / cw;
      if (Math.abs(cx) > 1.05 || Math.abs(cy) > 1.05) continue;
      const dx = f.eye[0] - x, dy = f.eye[1] - y, dz = f.eye[2] - z, d = Math.max(Math.hypot(dx, dy, dz), 1);
      const kind = LUMINAIRE_ORDER[p.data[o + 8]], gamma = Math.acos(Math.max(-1, Math.min(1, -dy / d))) * 180 / Math.PI;
      const E = p.data[o + 7] * relativeIntensity(gamma, kind) / (d * d) * on;
      if (E * f.exposure > 1e-9) { const s = sprite(E * pointExposure(E, f.exposure), pixDeg, sigma); sprites++; spriteFragments += (2 * Math.max(s.radius, 3 * sigma)) ** 2; }
      if (LUMINAIRES[kind].pool) {
        const R = 3.5 * LUMINAIRES[kind].height / (d * f.pixel);
        if (R > 1.5) { poolsDrawn++; poolFragments += 4 * R * R; }
      }
    }
    return { sprites, spriteFragments: Math.round(spriteFragments), poolsDrawn, poolFragments: Math.round(poolFragments), target: f.target };
  };
  return {
    id: "night", label: "Night lights", phase: "late", source: "TIGER/Line streets and roads, NLCD developed land (illustrative placement and photometry)",
    settled: () => !later || counts.streetsLoaded,
    inspect() {
      const points = parts.reduce((s, p) => s + p.count, 0), pools = parts.reduce((s, p) => s + p.pooled, 0), reflected = parts.reduce((s, p) => s + (p.glitter?.count ?? 0), 0);
      return { ...counts, road: counts.arterial, town: counts.porch, points, pools, reflected, on, drawCalls: on > 0 ? 3 * parts.length : 0, work: work() };
    },
    draw(f) {
      on = cityLights(f.sky.sun.altitude); lastF = f;
      if (on <= 0) return;
      gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.depthMask(false);
      gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE);
      gl.useProgram(poolProg.p);
      gl.uniform1f(poolProg.uniforms.u_on, on); gl.uniform1fv(poolProg.uniforms["u_heights[0]"], heights);
      for (const p of parts) if (p.pooled) { gl.bindVertexArray(p.pools); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, p.pooled); }
      for (const p of parts) p.glitter?.draw(slopeVariance(WIND.speed), on);
      gl.useProgram(pointProg.p);
      gl.uniform1f(pointProg.uniforms.u_on, on);
      for (const p of parts) { gl.bindVertexArray(p.points); gl.drawArrays(gl.POINTS, 0, p.count); }
      gl.disable(gl.BLEND); gl.depthMask(true);
    },
  };
}
