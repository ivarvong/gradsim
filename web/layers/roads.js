// Road layer: Census TIGER/Line primary and secondary roads (MTFCC S1100, S1200) as ribbons laid exactly on the
// terrain mesh as drawn. Width by class in metres, never thinner than about a pixel and a half on screen (thinner
// roads get fainter instead, so the line's weight stays honest), fading out with distance by class.
import { program, gl3 } from "../render.js";
import { COMMON_GLSL, FRAME_GLSL } from "../gfx/shading.js";
import { FINE_HEIGHT_GLSL } from "./terrain-fine.js";
import { SURFACE_LIGHT_GLSL } from "../gfx/surface.js";
import { meshWindow, roadLines, ROAD_CLASSES } from "../surroundings.js";

const FLOATS = 10;                                    // position 3, side 3, half width, side (-1 or 1), class, metres along

// Roads as surfaces: aged asphalt (albedo 0.11, inside Oke 1987's 0.05-0.20), with the lane lines of the MUTCD
// (2009 edition): normal lines 6 in (0.15 m) wide (3A.05); broken lines 10 ft segments with 30 ft gaps (3A.06);
// on a two-lane road (S1200) a double yellow centre line and white edge lines; on a carriageway of a divided highway
// (S1100) two broken white lane lines and white edge lines (the left edge's yellow, 3B.06, is not drawn: TIGER's
// direction of digitising does not say which side is the median). Paint retroreflects at night; by day white paint
// is CHOSEN at albedo 0.55, yellow at (0.50, 0.38, 0.08). Every stripe, and the road's own edges, are drawn by their
// exact coverage of the pixel's footprint (a box filter, in metres across and along), so lines narrower than a pixel
// fade to their average instead of shimmering, and the road's weight on screen is right at every distance.
const VS = `#version 300 es
in vec3 a_pos; in vec3 a_side; in vec4 a_info;
${FRAME_GLSL}
${FINE_HEIGHT_GLSL}
uniform vec4 u_fade; uniform float u_fineOn, u_h0;
vec2 gridOfScene(vec2 xz) {     // scene (x, z) to grid (column, row): the frame's quadratic map (shading.js gridOf)
  float x = xz.x, z = xz.y;
  return vec2(grid0.x + grid0.y * x + grid0.z * z + grid0.w * x * x + grid1.x * x * z + grid1.y * z * z,
              grid1.z + grid1.w * x + grid2.x * z + grid2.y * x * x + grid2.z * x * z + grid2.w * z * z);
}
out float v_metres; out float v_half; out float v_alpha; out float v_class; out float v_along; out vec3 v_pos;
void main() {
  float d = max(distance(eyeT.xyz, a_pos), 1.0);
  float halfWidth = max(a_info.x, 0.75 * misc.y * d);
  vec3 p = a_pos + a_side * a_info.y * halfWidth;
  // On the fine terrain (terrain-fine.js) where it is drawn: its height under this vertex.
  if (u_fineOn > 0.5) {
    vec2 g = gridOfScene(p.xz);
    if (fineInside(g)) p.y = fineHeight(g, 0.0) - u_h0 - dot(p.xz, p.xz) / (2.0 * 6371000.0);
  }
  vec3 toEye = eyeT.xyz - p; float dd = max(length(toEye), 1.0);
  // Towards the eye by more than the water layer moves, so a road over a causeway stays on top of it.
  p += toEye / dd * min(0.5 + 2.5e-7 * dd * dd, 500.0);
  vec2 fade = a_info.z < 0.5 ? u_fade.xy : u_fade.zw;
  v_alpha = 1.0 - smoothstep(fade.x, fade.y, d);
  v_metres = a_info.y * halfWidth; v_half = a_info.x; v_class = a_info.z; v_along = a_info.w; v_pos = p;
  gl_Position = viewProj * vec4(bend(p), 1.0);
}`;
const FS = `#version 300 es
precision highp float;
in float v_metres; in float v_half; in float v_alpha; in float v_class; in float v_along; in vec3 v_pos;
${COMMON_GLSL}
${SURFACE_LIGHT_GLSL}
uniform float u_photo;
out vec4 o;
// Coverage of [x - f/2, x + f/2] by the interval [lo, hi].
float cover(float x, float f, float lo, float hi) { return clamp((min(x + 0.5 * f, hi) - max(x - 0.5 * f, lo)) / max(f, 1e-4), 0.0, 1.0); }
float stripe(float x, float f, float c) { return cover(x, f, c - 0.075, c + 0.075); }
// Broken line: 3.05 m on in a 12.19 m period, its average 0.25 once the footprint spans a period.
float dashes(float s, float f) {
  float ph = fract(s / 12.19) * 12.19;
  return mix(cover(ph, f, 0.0, 3.05) + cover(ph, f, 12.19, 15.24) + cover(ph, f, -12.19, -9.14), 0.25, smoothstep(3.0, 12.0, f));
}
void main() {
  float x = v_metres, fx = max(fwidth(x), 1e-3), fs = max(fwidth(v_along), 1e-3);
  float road = cover(x, fx, -v_half, v_half);
  float white = 0.0, yellow = 0.0;
  if (v_class < 0.5) {
    white = stripe(x, fx, -v_half + 0.3) + stripe(x, fx, v_half - 0.3)
          + (stripe(x, fx, -1.85) + stripe(x, fx, 1.85)) * dashes(v_along, fs);
  } else {
    yellow = stripe(x, fx, -0.15) + stripe(x, fx, 0.15);
    white = stripe(x, fx, -v_half + 0.3) + stripe(x, fx, v_half - 0.3);
  }
  vec3 asphalt = vec3(0.11) * (0.9 + 0.2 * texture(u_detail, v_pos.xz / 61.0).r);
  vec3 albedo = mix(asphalt, vec3(0.55), min(white, 1.0));
  albedo = mix(albedo, vec3(0.50, 0.38, 0.08), min(yellow, 1.0));

  // At night: road surface lit by street lights, averaged along the road: 0.06 cd/m2 on secondary roads and 0.02 on
  // the primaries (CHOSEN: suburban roads are lit in stretches, so their mean is well below EN 13201-2's 0.3 to 2
  // cd/m2 for continuously lit roads; most of the parkways are unlit), to the extent the night layer's lights are on.
  vec3 L = surfaceLight(albedo, vec3(0.0, 1.0, 0.0), v_pos, 1.0) + atmo.w * vec3(1.0, 0.75, 0.5) * (v_class < 0.5 ? 0.02 : 0.06);
  // Over the aerial photograph, which shows the real road, the ribbon steps back by day: its surface at 50 %
  // (TIGER's centrelines are within metres, not exact, so a full ribbon would double the photo's road), its paint as
  // close-range detail within 400 to 900 m (CHOSEN). At night (lights on) it is drawn in full: the photo is summer
  // daylight and the lit road is the night's information.
  float a = road * v_alpha;
  if (u_photo > 0.5) {
    float paint = min(white + yellow, 1.0) * (1.0 - smoothstep(400.0, 900.0, distance(eyeT.xyz, v_pos)));
    a *= max(mix(0.5, 1.0, atmo.w), paint);
  }
  o = finish(applyAerial(L * exposure(), v_pos) * a, a);
}`;

/** Points [i, j, h] of a line with extra points so no piece in `region` (tile nodes) is longer than `metres` (heights interpolated). */
export function densify(points, tile, metres, region) {
  const mi = tile.step * 110950, mj = tile.step * 111320 * Math.cos((tile.south + tile.step * tile.rows / 2) * Math.PI / 180);
  const out = [points[0]];
  for (let k = 1; k < points.length; k++) {
    const a = points[k - 1], b = points[k];
    const inside = (p) => p[0] >= region.i0 && p[0] <= region.i1 && p[1] >= region.j0 && p[1] <= region.j1;
    const n = inside(a) || inside(b) ? Math.ceil(Math.hypot((b[0] - a[0]) * mi, (b[1] - a[1]) * mj) / metres) : 1;
    for (let t = 1; t < n; t++) out.push(a.map((v, q) => v + (b[q] - v) * t / n));
    out.push(b);
  }
  return out;
}

/** Ribbon vertices and indices for road centrelines in scene coordinates. */
export function ribbons(lines, tile, frame) {
  const verts = [], idx = [];
  for (const line of lines) {
    const cls = ROAD_CLASSES[line.mtfcc];
    const pts = line.points.map(([i, j, h]) => gl3(frame.toNed(tile.south + i * tile.step, tile.west + j * tile.step, h)));
    const first = verts.length / FLOATS;
    let along = 0;
    for (let k = 0; k < pts.length; k++) {
      const a = pts[Math.max(k - 1, 0)], b = pts[Math.min(k + 1, pts.length - 1)];
      let tx = b[0] - a[0], tz = b[2] - a[2];
      const l = Math.hypot(tx, tz) || 1; tx /= l; tz /= l;
      // Horizontal and to the right of the direction of travel: (x east, z south) rotated a quarter turn.
      const side = [-tz, 0, tx];
      for (const s of [-1, 1]) verts.push(...pts[k], ...side, cls.width / 2, s, cls.index, along);
      if (k + 1 < pts.length) along += Math.hypot(pts[k + 1][0] - pts[k][0], pts[k + 1][1] - pts[k][1], pts[k + 1][2] - pts[k][2]);
    }
    for (let k = 0; k + 1 < pts.length; k++) {
      const v = first + 2 * k;
      idx.push(v, v + 1, v + 2, v + 1, v + 3, v + 2);
    }
  }
  return [new Float32Array(verts), new Uint32Array(idx)];
}

export function roadLayer({ gl, frame, tile, detail, surroundings, manifest }) {
  const prog = program(gl, VS, FS), U = prog.uniforms;
  const lines = surroundings?.roads ? roadLines(surroundings.roads, tile, meshWindow(tile, detail)) : [];
  // Primary roads last, so they lie over the secondary roads they cross.
  lines.sort((a, b) => ROAD_CLASSES[b.mtfcc].index - ROAD_CLASSES[a.mtfcc].index);
  // Pieces of at most 4 m, so that a ribbon can follow the fine terrain's 2.6 m relief where that is drawn.
  const region = manifest?.fine_terrain?.region_nodes;
  const dense = region ? lines.map((l) => ({ ...l, points: densify(l.points, tile, 4, region) })) : lines;
  const [data, indices] = ribbons(dense, tile, frame);
  const vao = gl.createVertexArray();
  gl.bindVertexArray(vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
  [["a_pos", 3, 0], ["a_side", 3, 3], ["a_info", 4, 6]].forEach(([name, size, at]) => {
    const loc = gl.getAttribLocation(prog.p, name);
    if (loc < 0) return;
    gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, size, gl.FLOAT, false, FLOATS * 4, at * 4);
  });
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);
  gl.bindVertexArray(null);
  const layer = {
    id: "roads", label: "Roads", source: "US Census TIGER/Line 2025 primary and secondary roads",
    /** The draped centrelines, for checks and for the night layer. */
    lines,
    inspect() { return { lines: lines.length, vertices: data.length / FLOATS, triangles: indices.length / 3, drawCalls: 1 }; },
    draw(f) {
      gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.depthMask(false);
      gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.useProgram(prog.p);
      gl.uniform4f(U.u_fade, ...ROAD_CLASSES.S1100.fade, ...ROAD_CLASSES.S1200.fade);
      gl.uniform1f(U.u_photo, layer.photo?.() ? 1 : 0);
      const fine = layer.fine?.();
      const fineOn = !!fine && fine.active(f);
      gl.uniform1f(U.u_fineOn, fineOn ? 1 : 0); gl.uniform1f(U.u_h0, frame.h);
      if (fineOn) fine.bind(gl, U);
      gl.bindVertexArray(vao); gl.drawElements(gl.TRIANGLES, indices.length, gl.UNSIGNED_INT, 0);
      gl.disable(gl.BLEND); gl.depthMask(true);
    },
  };
  return layer;
}
