// Grass near the eye: blades as geometry within a few tens of metres, standing on the drawn ground and coloured by it, so
// that a lawn at eye height is a sward with a silhouette and parallax and not a flat picture of one. Drawn by the terrain
// layer after its own passes (layers/terrain.js); beyond its range the terrain's turf fractal (GROUND_GLSL) carries on.
//
//   Geometry: one patch of blades (random roots in a square cell, each blade five vertices: two segments tapering to a
//     point), instanced once per 4 m world cell around the eye. A cell carries the drawn ground's height at its corners
//     (the physics surface on the airport's wheel cells, the fine terrain where it is in, else the drawn mesh), so blades
//     stand on the surface that is drawn and never move the one the wheels touch. Cells are turned in quarter turns so the
//     patch does not repeat visibly.
//   Level of detail: each blade has a rank in [0, 1); it stands while the density at its distance exceeds its rank, and
//     the survivors widen as their neighbours go (coverage is kept, Lagarde's and Jahrmann and Wimmer's 2017 thinning,
//     "Responsive real-time grass rendering for general 3D scenes"), so there is no ring and no pop: blades shrink into
//     the ground one by one. A cell draws only the first blades of the patch that its nearest corner can need.
//   Where: not on pavement (the airport's distance field, its edge ragged by noise: grass creeps onto the shoulder),
//     not on water, and where the photograph is vegetation or soil rather than grey (roofs, roads). MOWN short within a
//     band of the pavement (FAA AC 150/5300-13B's safety areas are kept mown), rough beyond (ILLUSTRATIVE heights:
//     CHOSEN 5 to 9 cm mown, 12 to 35 cm rough).
//   Colour: the ground's own under each root (the photograph moved to the season, as GROUND_GLSL does), darker at the
//     root and lighter at the tip, each blade its own tint. Light: the ground's irradiance and shadows at the root; a
//     blade lit from behind passes light (leaf transmittance about equals its reflectance in the visible and is yellower:
//     Jacquemoud and Baret 1990, PROSPECT), and its waxy cuticle gives the sheen of a lawn seen towards the Sun
//     (dielectric lobe, F0 0.04).
import { gl3 } from "../render.js";
import { program, UNITS } from "../gfx/gl.js";
import { COMMON_GLSL, FRAME_GLSL } from "../gfx/shading.js";
import { IMAGERY_GLSL } from "../gfx/imagery.js";
import { SURFACE_LIGHT_GLSL } from "../gfx/surface.js";
import { latLonOf } from "../airport.js";
import { meshHeight } from "../surroundings.js";
import { rng } from "../gfx/trees.js";

/** Cell side (m), blades in a patch, and per tier: range (m) and the share of the patch drawn at full density. */
/** `full`: the distance (m) within which every blade stands; beyond it the density falls as its inverse square (a constant
 * number of blades a screen area) and to nothing at `range`. */
export const GRASS = { cell: 2, blades: 4200, tiers: { 0: null, 1: { range: 20, full: 2.5 }, 2: { range: 40, full: 5 } } };
const U_FIELD = 0;

const VS = `#version 300 es
in vec4 a_root;     // root in the unit cell (x, z), rank, random
in vec4 a_blade;    // t along the blade (0 root, 1 tip), side (-1, 0, 1), facing (turns), height factor
in vec4 a_cell;     // cell origin x, z (scene m), quarter turns, seed
in vec4 a_h;        // drawn ground height (scene y) at the cell's corners: (0,0) (1,0) (0,1) (1,1)
${FRAME_GLSL}
${IMAGERY_GLSL}
uniform sampler2D u_detail; uniform highp sampler2DArray u_ground; uniform float u_coverOn; uniform float u_imageryOn; uniform float u_imgScale;
uniform sampler2D u_paveField; uniform vec4 u_paveGrid; uniform float u_paveBand; uniform float u_paveOn;
uniform vec4 u_grass;     // cell side (m), range (m), the distance of full density (m), 0
out vec3 v_pos; out vec3 v_root; out vec3 v_col; out vec3 v_n; out float v_t; out float v_green; out float v_far;
vec2 gridOf(vec2 xz) {
  float x = xz.x, z = xz.y;
  return vec2(grid0.x + grid0.y * x + grid0.z * z + grid0.w * x * x + grid1.x * x * z + grid1.y * z * z,
              grid1.z + grid1.w * x + grid2.x * z + grid2.y * x * x + grid2.z * x * z + grid2.w * z * z);
}
void main() {
  vec2 uv = a_root.xy;
  float q = a_cell.z;
  if (q > 2.5) uv = vec2(uv.y, 1.0 - uv.x); else if (q > 1.5) uv = 1.0 - uv; else if (q > 0.5) uv = vec2(1.0 - uv.y, uv.x);
  vec2 xz = a_cell.xy + uv * u_grass.x;
  float y = mix(mix(a_h.x, a_h.y, uv.x), mix(a_h.z, a_h.w, uv.x), uv.y);
  vec3 root = vec3(xz.x, y, xz.y);
  vec3 toEye = eyeT.xyz - root; float d = length(toEye);
  float rnd = fract(a_root.w + a_cell.w), rnd2 = fract(a_root.w * 7.31 + a_cell.w * 3.17);
  // Density at this distance; the blade stands while it exceeds its rank.
  float dens = min(1.0, u_grass.z * u_grass.z / (d * d)) * (1.0 - smoothstep(0.6 * u_grass.y, u_grass.y, d));
  float alive = smoothstep(0.0, 0.15, dens / max(a_root.z, 1e-4) - 1.0);
  // Where grass grows.
  float sd = 1e3; vec2 photoAt = xz;
  if (u_paveOn > 0.5) {
    vec2 fuv = (xz - u_paveGrid.xy) * u_paveGrid.zw;
    if (fuv.x > 0.0 && fuv.y > 0.0 && fuv.x < 1.0 && fuv.y < 1.0) {
      sd = (textureLod(u_paveField, fuv, 0.0).r - 0.5) * 2.0 * u_paveBand;
      // The photo's pavement reaches a metre or two past the FAA outline: within 2.5 m of it the ground's colour is read
      // from 2.5 m out along the field's gradient, as the ground pass reads it (layers/airport.js).
      if (sd < 2.5) {
        vec2 g = vec2(textureLod(u_paveField, fuv + vec2(u_paveGrid.z, 0.0), 0.0).r - textureLod(u_paveField, fuv - vec2(u_paveGrid.z, 0.0), 0.0).r,
                      textureLod(u_paveField, fuv + vec2(0.0, u_paveGrid.w), 0.0).r - textureLod(u_paveField, fuv - vec2(0.0, u_paveGrid.w), 0.0).r);
        photoAt += g / max(length(g), 1e-5) * (2.5 - sd);
        // A crease where two outlines abut is not an edge (as the ground pass): 0.6 m out must be outside.
        float sdOut = (textureLod(u_paveField, fuv + g / max(length(g), 1e-5) * 0.6 * u_paveGrid.zw, 0.0).r - 0.5) * 2.0 * u_paveBand;
        if (sd < 0.45 && sdOut < 0.3) sd = -1.0;
      }
    }
  }
  vec4 nz = textureLod(u_detail, xz / 9.7, 0.0), nz2 = textureLod(u_detail, mat2(0.8, 0.6, -0.6, 0.8) * xz / 53.0 + 0.31, 0.0);
  // The pavement's edge is ragged: tufts stand up to 0.25 m onto the shoulder here and stop 0.3 m short of it there.
  float edge = sd + (nz.r - 0.5) * 0.9 + (rnd - 0.5) * 0.25;
  float grows = smoothstep(0.0, 0.25, edge);
  vec2 cell = gridOf(photoAt), size = gridSize.xy;
  vec4 comp = u_coverOn > 0.5 ? textureLod(u_ground, vec3((cell + 0.5) / size, 2.0), 0.0) : vec4(0.0);
  grows *= 1.0 - smoothstep(0.3, 0.6, comp.a);
  vec3 a = vec3(0.055, 0.095, 0.032);
  vec3 dormantC = vec3(0.16, 0.13, 0.08);
  a = mix(dormantC, a, season.z);
  float greenness = 1.0;
  if (u_imageryOn > 0.5) {
    vec2 guv = cell / (size - 1.0);
    vec4 photo = imagery(guv, vec2(2e-6, 0.0), vec2(0.0, 2e-6));
    if (photo.a > 0.5) {
      vec3 ph = photo.rgb * u_imgScale;
      float mx = max(ph.r, max(ph.g, ph.b)), mn = min(ph.r, min(ph.g, ph.b));
      // Vegetation and soil have colour; pavement, roofs and gravel are grey.
      float chroma = (mx - mn) / max(mx, 1e-4);
      grows *= smoothstep(0.07, 0.15, chroma);
      float lum = dot(ph, vec3(0.2126, 0.7152, 0.0722));
      float green = clamp((ph.g - max(ph.r, ph.b)) / max(lum, 1e-4) * 1.6, 0.0, 1.0);
      vec3 dormant = dormantC / dot(dormantC, vec3(0.2126, 0.7152, 0.0722)) * lum * 1.2;
      a = mix(ph, mix(dormant, ph, season.z), green); greenness = green;
    }
  }
  // The turf fractal the ground itself is painted with (GROUND_GLSL's octaves, same scales, turns and offsets), so the
  // blades' patches are the ground's patches and the sward runs into the far field without a change of tone:
  // straw or green by patch, broad-leaved weeds (clover, plantain) in theirs, and thin, worn spots with few blades.
  #define TURNED(sc, o, c, sn) textureLod(u_detail, mat2(c, sn, -(sn), c) * xz / (sc) + (o), 0.0)
  float b1 = TURNED(0.61, 0.29, 0.28, 0.96).g, b2 = TURNED(1.7, 0.41, 0.9363, -0.3511).r, b3 = TURNED(4.9, 0.13, 0.6, -0.8).g;
  float patchy = textureLod(u_detail, xz / 61.0 + 0.37, 0.0).g, patchy3 = textureLod(u_detail, xz / 17.0 + 0.53, 0.0).r;
  float weed = smoothstep(0.56, 0.66, 0.5 * b2 + 0.5 * TURNED(2.7, 0.83, 0.5, 0.866).r) * greenness;
  vec3 hue = mix(vec3(1.14, 1.0, 0.76), vec3(0.92, 1.06, 0.9), smoothstep(0.38, 0.62, 0.35 * b3 + 0.35 * patchy3 + 0.3 * patchy));
  hue = mix(hue, vec3(0.74, 0.9, 0.78), weed * 0.6);
  // Thin spots: where the two finest octaves are both low the turf is worn to thatch (a few per cent of a lawn, CHOSEN).
  grows *= smoothstep(0.24, 0.33, 0.5 * b1 + 0.5 * b2 + 0.15 * (rnd - 0.5));
  // Height: mown near pavement, rough beyond 30 to 50 m of it (and everywhere without an airport's field).
  float rough = smoothstep(30.0, 50.0, sd + (nz2.g - 0.5) * 30.0);
  float mown = 0.06 + 0.05 * nz.g, wild = 0.12 + 0.23 * nz2.r * (0.5 + nz.r);
  float h = mix(mown, wild, rough) * (0.55 + 0.9 * a_blade.w) * mix(1.0, 0.6, weed) * alive * grows;
  // Width: 5.5 mm at the root (a real blade's 3 to 5 mm; broad-leaved weeds 2.6 times that), wider as
  // the sward thins, and never under 1.3 pixels.
  float w = 0.0055 * (1.0 + 0.6 * rough) * mix(1.0, 2.6, weed) * min(1.0 / sqrt(max(dens, 0.02)), 2.5);
  w = max(w, 0.55 * d * misc.y) * step(1e-4, h);
  float t = a_blade.x, ang = (a_blade.z + a_cell.w) * 6.2831853;
  vec2 face = vec2(cos(ang), sin(ang));
  // The blade leans the way it faces and bends over; a light air moves the tips (ILLUSTRATIVE, as the trees' breeze).
  float lean = 0.25 + 0.6 * rnd2 + 0.5 * rough * rnd;
  float gust = sin(eyeT.w * 1.7 + dot(xz, vec2(0.35, 0.21))) * 0.12 + sin(eyeT.w * 3.1 + dot(xz, vec2(-0.5, 0.83))) * 0.05;
  vec3 up = vec3(0.0, 1.0, 0.0), out_ = vec3(face.x, 0.0, face.y);
  // An arc: upright at the root, bending over towards the tip (the tip of a leaning blade droops below its shoulder).
  float bendT = t * t * (0.6 + 0.9 * t);
  vec3 p = root + up * (h * (t - 0.42 * lean * bendT)) + out_ * (h * (lean + gust) * bendT) + vec3(0.8, 0.0, 0.6) * (gust * h * t * t);
  // Across the blade: its own facing turned part of the way to the eye, so a blade seen edge-on still has width.
  vec3 side = vec3(-face.y, 0.0, face.x), ve = normalize(cross(up, toEye));
  if (dot(side, ve) < 0.0) side = -side;
  vec3 across = normalize(mix(side, ve, 0.6));
  p += across * (a_blade.y * w * (1.0 - 0.55 * t * t));
  v_pos = p; v_root = root; v_t = t;
  v_n = normalize(cross(across, up * (1.0 - 0.6 * t) + out_ * (0.4 + 1.2 * lean * t)));
  // Each blade its own tint: straw to green (as the turf fractal's hues), and its own brightness.
  vec3 tint = hue * mix(vec3(1.08, 1.0, 0.86), vec3(0.95, 1.03, 0.95), rnd) * (0.8 + 0.4 * rnd2);
  // Tips dry first: straw at the top of a rough blade.
  tint = mix(tint, tint * vec3(1.25, 1.1, 0.8), rough * t * t * 0.6);
  // Where the photograph is not green (dry grass, stubble), the ground's own colour with a little variation: the blades
  // must fade into the ground they stand on at the end of their range.
  tint = mix(vec3(0.82 + 0.3 * rnd2), tint, greenness);
  v_col = a * tint; v_green = greenness;
  // Towards the end of the range a blade is the ground's own tone and light (v_far 1): nothing changes where they stop.
  v_far = smoothstep(0.3 * u_grass.y, 0.8 * u_grass.y, d);
  gl_Position = viewProj * vec4(bend(p), 1.0);
}`;

const FS = `#version 300 es
precision highp float;
in vec3 v_pos; in vec3 v_root; in vec3 v_col; in vec3 v_n; in float v_t; in float v_green; in float v_far;
${COMMON_GLSL}
${SURFACE_LIGHT_GLSL}
out vec4 o;
void main() {
  vec3 V = normalize(eyeT.xyz - v_pos);
  vec3 nf = normalize(v_n);
  if (dot(nf, V) < 0.0) nf = -nf;
  vec3 up = vec3(0.0, 1.0, 0.0);
  // A sward scatters as a rough volume: the diffuse normal is mostly the ground's.
  vec3 n = normalize(mix(up, nf, 0.35 * (1.0 - v_far)));
  vec2 vis = sunVisibility(v_root);
  float cs = cloudShadow(v_root, sunDir.xyz);
  // Deep in the sward the sky and the Sun are hidden by the blades around: 35 % at the root (CHOSEN), all at the tip.
  // The root stands in its neighbours' shade, from the Sun as from the sky (20 % at the root, all at the tip; CHOSEN).
  // Dry, sparse grass (the photo not green) stands open: straw scatters light down between the stems.
  float open = mix(mix(mix(0.6, 0.2, v_green), 1.0, smoothstep(0.0, 0.75, v_t)), 1.0, v_far);
  vec3 E = irradiance(n, v_root, vis * vec2(mix(0.45, 1.0, open), 1.0), open);
  vec3 sunP = sunHere(v_root) * vis.x * cs * (1.0 - v_far);
  vec3 albedo = v_col * mix(mix(mix(1.0, 0.7, v_green), mix(1.35, 1.5, v_green), v_t), 1.0, v_far);
  vec3 L = albedo / M_PI * E;
  // Lit from behind: transmitted light, yellower than the reflected (chlorophyll absorbs the blue and red it passes less).
  // Strongest looking towards the Sun (the forward lobe of a thin leaf), with the tip and the edges brightest.
  float fwd = 0.4 + 0.8 * pow(max(dot(-V, sunDir.xyz), 0.0), 2.0);
  L += albedo * mix(vec3(1.0), vec3(1.0, 1.05, 0.6), v_green) / M_PI * sunP * max(dot(-nf, sunDir.xyz), 0.0) * 0.45 * fwd * open;
  // The cuticle's sheen, on the upper part of the blade.
  vec3 ns = normalize(mix(up, nf, 0.55));
  vec3 h = normalize(sunDir.xyz + V);
  float nh = max(dot(ns, h), 0.0), nl = max(dot(ns, sunDir.xyz), 0.0), a2 = 0.09;
  float D = a2 / (M_PI * pow(nh * nh * (a2 - 1.0) + 1.0, 2.0));
  float F = 0.04 + 0.96 * pow(1.0 - max(dot(V, h), 0.0), 5.0);
  L += sunP * D * F * nl * 0.25 * open * smoothstep(0.2, 0.7, v_t);
  o = finish(applyAerial(L * exposure(), v_pos), 1.0);
}`;

/** Vertices and indices of one blade: three segments tapering to a point. */
const VPB = 7, IPB = 15;
/** The patch: `n` blades with random roots in the unit square, in random order (so any prefix is a thinner sward). */
export function grassPatch(n = GRASS.blades, seed = 97) {
  const R = rng(seed), verts = new Float32Array(n * VPB * 8), idx = new Uint16Array(n * IPB), tri = new Uint16Array(n * 3);
  // Blades grow in clumps (the tillers of one plant): three to six from within 7 cm, fanning out from the clump's own
  // lean. Blades thin one by one with distance (ranks nearly independent of the clump): thinning by whole clumps left
  // bare ground between tufts in the mid-field.
  let cx = 0, cz = 0, lean = 0, rankC = 0, left = 0, hC = 0;
  for (let b = 0; b < n; b++) {
    if (left <= 0) { cx = R(); cz = R(); lean = R(); rankC = R(); hC = R(); left = 3 + Math.floor(R() * 4); }
    left--;
    const ux = (cx + (R() - 0.5) * 0.07 + 1) % 1, uz = (cz + (R() - 0.5) * 0.07 + 1) % 1;
    const rank = Math.min(0.999, Math.max(0.001, 0.25 * rankC + 0.75 * R())), rnd = R(), facing = (lean + (R() - 0.5) * 0.45 + 1) % 1, hf = 0.6 * hC + 0.4 * R();
    [[0, -1], [0, 1], [0.4, -1], [0.4, 1], [0.75, -1], [0.75, 1], [1, 0]].forEach(([t, side], k) => verts.set([ux, uz, rank, rnd, t, side, facing, hf], (b * VPB + k) * 8));
    idx.set([0, 1, 2, 1, 3, 2, 2, 3, 4, 3, 5, 4, 4, 5, 6].map((k) => b * VPB + k), b * IPB);
    tri.set([0, 1, 6].map((k) => b * VPB + k), b * 3);
  }
  return { verts, idx, tri, blades: n };
}

/**
 * `drawn(x, z)` -> scene y of the drawn ground; `field(x, z)` -> the airport's pavement field there ({ tex, gridU, band })
 * or null. Returns { draw(f, bindGround), inspect() }.
 */
export function createGrass({ gl, frame, tile, win, wheel = null, fineTerrain = null, field = null }) {
  const prog = program(gl, VS, FS), U = prog.uniforms;
  const patch = grassPatch();
  const vao = gl.createVertexArray();
  gl.bindVertexArray(vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, patch.verts, gl.STATIC_DRAW);
  const attr = (name, size, stride, offset, divisor) => {
    const loc = gl.getAttribLocation(prog.p, name);
    if (loc < 0) return;
    gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, size, gl.FLOAT, false, stride, offset); gl.vertexAttribDivisor(loc, divisor);
  };
  attr("a_root", 4, 32, 0, 0); attr("a_blade", 4, 32, 16, 0);
  // One index buffer: the blades as two segments, then the same blades as one triangle each (root to tip), which is all
  // a blade a few pixels tall needs.
  const both = new Uint16Array(patch.idx.length + patch.tri.length);
  both.set(patch.idx, 0); both.set(patch.tri, patch.idx.length);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, both, gl.STATIC_DRAW);
  const instBuf = gl.createBuffer();
  const MAX_CELLS = 1536, inst = new Float32Array(MAX_CELLS * 8);
  gl.bindBuffer(gl.ARRAY_BUFFER, instBuf); gl.bufferData(gl.ARRAY_BUFFER, inst.byteLength, gl.DYNAMIC_DRAW);
  gl.bindVertexArray(null);

  const C1 = tile.cols - 1, S = GRASS.cell;
  /** Scene y of the drawn ground at scene (x, z). */
  const drawn = (x, z) => {
    const [lat, lon] = latLonOf(frame, x, z);
    const i = (lat - tile.south) / tile.step, j = (lon - tile.west) / tile.step;
    if (!(i >= 0 && j >= 0 && i < tile.rows - 1 && j < tile.cols - 1)) return null;
    let h;
    if (wheel && wheel[Math.floor(i) * C1 + Math.floor(j)] > 0) h = tile.ground(lat, lon).height;
    else h = fineTerrain?.heightAt(i, j) ?? meshHeight(tile, win, i, j);
    return gl3(frame.toNed(lat, lon, h))[1];
  };
  const cells = new Map();
  const cellAt = (cx, cz) => {
    const key = cx * 65536 + cz;
    let c = cells.get(key);
    if (c === undefined) {
      if (cells.size > 4000) cells.clear();
      const x0 = cx * S, z0 = cz * S;
      const h = [drawn(x0, z0), drawn(x0 + S, z0), drawn(x0, z0 + S), drawn(x0 + S, z0 + S)];
      // A seeded quarter turn and phase per cell (an integer hash of the cell).
      let s = (Math.imul(cx, 0x8da6b343) ^ Math.imul(cz, 0xd8163841)) >>> 0;
      s ^= s >>> 16; s = Math.imul(s, 0x7feb352d); s ^= s >>> 15;
      c = h.some((v) => v === null) ? null : { x0, z0, h, turn: s & 3, seed: ((s >>> 8) & 1023) / 1024, fine: !!fineTerrain?.inspect().ready };
      cells.set(key, c);
    }
    return c;
  };
  const state = { cells: 0, blades: 0, drawCalls: 0, vertices: 0 };
  const TRI_FROM = 3;       // buckets from this one (density under 0.35: beyond about 1.9 x the full distance) draw triangles
  const BUCKETS = 14, lists = Array.from({ length: BUCKETS + 1 }, () => []);
  return {
    inspect: () => ({ ...state, patchBlades: patch.blades, gpuBytes: patch.verts.byteLength + patch.idx.byteLength + inst.byteLength }),
    draw(f, bindGround) {
      state.cells = 0; state.blades = 0; state.drawCalls = 0; state.vertices = 0;
      const T = GRASS.tiers[f.tier.detail];
      if (!T) return;
      const E = f.eye, range = T.range;
      const under = cellAt(Math.floor(E[0] / S), Math.floor(E[2] / S));
      if (!under || E[1] - Math.min(...under.h) > range || E[1] - Math.max(...under.h) < -5) return;
      // The fine terrain arrives after the first frames: cells made before it are remade on it.
      if (fineTerrain?.inspect().ready && !under.fine) { cells.clear(); return; }
      const F = f.fwd, tanH = Math.max(Math.abs(f.tan[0]), Math.abs(f.tan[1])), tanV = Math.max(Math.abs(f.tan[2]), Math.abs(f.tan[3]));
      const cosLimit = 1 / Math.sqrt(1 + tanH * tanH + tanV * tanV), sinLimit = Math.sqrt(1 - cosLimit * cosLimit);
      for (const l of lists) l.length = 0;
      const n = Math.ceil(range / S), ex = Math.floor(E[0] / S), ez = Math.floor(E[2] / S);
      for (let dz = -n; dz <= n; dz++) for (let dx = -n; dx <= n; dx++) {
        const c = cellAt(ex + dx, ez + dz);
        if (!c) continue;
        const vx = c.x0 + S / 2 - E[0], vy = (c.h[0] + c.h[3]) / 2 - E[1], vz = c.z0 + S / 2 - E[2];
        const dist = Math.hypot(vx, vy, vz), near = Math.max(0, dist - S * 0.75);
        if (near > range) continue;
        // Outside the view's cone (widened by the cell's radius)?
        const along = vx * F[0] + vy * F[1] + vz * F[2];
        if (dist > S && along < dist * cosLimit - S * 0.75 * sinLimit - 1e-3 && along * sinLimit < Math.sqrt(Math.max(dist * dist - along * along, 0)) * cosLimit - S) continue;
        // The densest the cell's nearest point can need (the shader's law), a quarter more for the blades still shrinking;
        // then the next of the geometric steps (each 1 / sqrt 2 of the one before).
        const dens = Math.min(1, 1.15 * T.full * T.full / Math.max(near * near, 1e-3));
        const b = Math.max(0, Math.min(BUCKETS, Math.floor(-2 * Math.log2(dens))));
        lists[b].push(c);
      }
      let k = 0;
      const ranges = [];
      for (let b = 0; b <= BUCKETS; b++) {
        const first = k;
        for (const c of lists[b]) {
          if (k >= MAX_CELLS) break;
          inst.set([c.x0, c.z0, c.turn, c.seed, c.h[0], c.h[1], c.h[2], c.h[3]], k * 8); k++;
        }
        if (k > first) ranges.push([first, k - first, Math.ceil(patch.blades * Math.pow(2, -b / 2)), b >= TRI_FROM]);
      }
      if (!k) return;
      gl.useProgram(prog.p);
      bindGround(U);
      const fld = field?.(E[0], E[2]) ?? null;
      gl.activeTexture(gl.TEXTURE0 + U_FIELD); gl.bindTexture(gl.TEXTURE_2D, fld ? fld.tex : null); gl.uniform1i(U.u_paveField, U_FIELD);
      gl.uniform1f(U.u_paveOn, fld ? 1 : 0);
      if (fld) { gl.uniform4f(U.u_paveGrid, ...fld.gridU); gl.uniform1f(U.u_paveBand, fld.band); }
      gl.uniform4f(U.u_grass, S, range, T.full, 0);
      gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.depthMask(true); gl.disable(gl.BLEND); gl.disable(gl.CULL_FACE);
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, instBuf);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, inst.subarray(0, k * 8));
      for (const [first, count, blades, tri] of ranges) {
        attr("a_cell", 4, 32, first * 32, 1); attr("a_h", 4, 32, first * 32 + 16, 1);
        if (tri) gl.drawElementsInstanced(gl.TRIANGLES, blades * 3, gl.UNSIGNED_SHORT, patch.idx.length * 2, count);
        else gl.drawElementsInstanced(gl.TRIANGLES, blades * IPB, gl.UNSIGNED_SHORT, 0, count);
        state.blades += blades * count; state.vertices += blades * count * (tri ? 3 : VPB); state.drawCalls++;
      }
      state.cells = k;
      gl.bindVertexArray(null);
      gl.activeTexture(gl.TEXTURE0 + U_FIELD); gl.bindTexture(gl.TEXTURE_2D, null);
      gl.activeTexture(gl.TEXTURE0);
    },
  };
}
