// The airport's ground: the cells the wheels can reach, drawn on the physics surface itself, with the pavement as a
// material inside the FAA's paved outline and the paint on it. Three layers share it (render.js):
//   - the ground mesh is drawn by the terrain layer (terrain.js calls `ground.draw`), since it is terrain;
//   - "runways" switches the pavement material (off: the photo shows, as before this slice);
//   - "markings" switches the paint: runway markings (aids.js, AC 150/5340-1M) and taxiway lines (airport.js).
// Data and derivations: web/airport.js and bake/airport.py. Materials: gfx/pavement.js. Lighting: gfx/surface.js.
import { program, gl3 } from "../render.js";
import { COMMON_GLSL, FRAME_GLSL } from "../gfx/shading.js";
import { SURFACE_LIGHT_GLSL } from "../gfx/surface.js";
import { PAVEMENT_GLSL, ALBEDO } from "../gfx/pavement.js";
import { texgen } from "../gfx/texgen.js";
/** The pavement micro-texture's bytes, made in a worker (gfx/texgen.js); the page starts it at boot. */
export const pavementMicro = () => texgen("micro", 512);
const ALB_ASPHALT = ALBEDO.asphalt;
import { GROUND_GLSL } from "./terrain.js";
import { parseRunway, runwayMarkings } from "../aids.js";
import { parseAirport, sceneXZ, latLonOf, pavementField, runwayGroups, wheelCells, groundMesh, runwayPaints, taxiwayLines, toneInto, WHEEL_REACH, PAVEMENT_FIELD, PAINT_FIELD, FIELD_MAX_TEXELS } from "../airport.js";
import { UNITS } from "../gfx/gl.js";

const MAX_RUNWAYS = 2;
/** Texture units of this layer's own textures (gl.js: layers use 0 to 2). */
const U_FIELD = 0, U_PAINT = 1, U_MICRO = 2;

const GROUND_VS = `#version 300 es
in vec3 a_pos; in vec2 a_cell;
${FRAME_GLSL}
out vec3 v_pos; out vec2 v_cell;
void main() { v_pos = a_pos; v_cell = a_cell; gl_Position = viewProj * vec4(bend(a_pos), 1.0); }`;

// Built when first used: terrain.js and this module import each other through render.js.
const groundFs = () => `#version 300 es
precision highp float;
in vec3 v_pos; in vec2 v_cell;
${COMMON_GLSL}
${SURFACE_LIGHT_GLSL}
${GROUND_GLSL}
${PAVEMENT_GLSL}
uniform sampler2D u_paveField; uniform vec4 u_paveGrid; uniform float u_paveBand;
uniform sampler2D u_paint;
uniform float u_paveOn, u_paintOn, u_wet, u_paveScale;
uniform vec4 u_rwA[${MAX_RUNWAYS}];   // first end x, z; unit axis x, z
uniform vec4 u_rwB[${MAX_RUNWAYS}];   // length, half-width, landing threshold from the first end, from the second end
uniform vec4 u_rwP[${MAX_RUNWAYS}];   // paint atlas: s0, c0, 1 / (atlas width x ds), 1 / (atlas height x dc)
uniform vec2 u_rwR[${MAX_RUNWAYS}];   // paint atlas: first row, unused
uniform int u_rwCount;
uniform vec2 u_atlasSize;
out vec4 o;
void main() {
  vec3 p = v_pos;
  vec2 uv = v_cell / (gridSize.xy - 1.0), uvdx = dFdx(uv), uvdy = dFdy(uv);
  // The pavement's edge: the distance field's zero, antialiased over its own screen-space rate of change.
  float sd = (texture(u_paveField, (p.xz - u_paveGrid.xy) * u_paveGrid.zw).r - 0.5) * 2.0 * u_paveBand;
  // The edge is not a ruled line: turf and soil creep over the shoulder and the mat's edge crumbles (ILLUSTRATIVE,
  // CHOSEN up to 12 cm over a metre or two and 3 cm over decimetres; the physics surface is not moved).
  // Only at a true edge: where two outlines abut (a runway and its shoulder) the field is a shallow crease near zero, not
  // an edge, and the ground must not show through it: the field 0.6 m further out along its gradient has to be outside.
  if (abs(sd) < 0.3) {
    vec2 euv = (p.xz - u_paveGrid.xy) * u_paveGrid.zw;
    vec2 eg = vec2(textureLod(u_paveField, euv + vec2(u_paveGrid.z, 0.0), 0.0).r - textureLod(u_paveField, euv - vec2(u_paveGrid.z, 0.0), 0.0).r,
                   textureLod(u_paveField, euv + vec2(0.0, u_paveGrid.w), 0.0).r - textureLod(u_paveField, euv - vec2(0.0, u_paveGrid.w), 0.0).r);
    float sdOut = (textureLod(u_paveField, euv + eg / max(length(eg), 1e-5) * 0.6 * u_paveGrid.zw, 0.0).r - 0.5) * 2.0 * u_paveBand;
    sd += smoothstep(0.15, 0.4, sdOut) * ((textureLod(u_micro, p.xz / 37.0, 0.0).b - 0.5) * 0.24 + (textureLod(u_micro, p.xz / 0.9, 0.0).g - 0.5) * 0.06);
  }
  float fw = max(fwidth(sd), 1e-4);
  float paved = u_paveOn * clamp(0.5 - sd / fw, 0.0, 1.0);
  // The runway this point belongs to (the first, longest, wins at an intersection), in its own frame.
  vec2 rs = vec2(0.0); float onRw = 0.0; int rk = -1;
  for (int k = 0; k < ${MAX_RUNWAYS}; k++) {
    if (k >= u_rwCount || rk >= 0) continue;
    vec2 d = p.xz - u_rwA[k].xy;
    float s = dot(d, u_rwA[k].zw), c = d.x * u_rwA[k].w - d.y * u_rwA[k].z;
    if (s > -2.0 && s < u_rwB[k].x + 2.0 && abs(c) < u_rwB[k].y + 2.0) { rs = vec2(s, -c); rk = k; onRw = 1.0; }
  }
  vec3 albedo = vec3(0.0), n = vec3(0.0, 1.0, 0.0);
  float trees = 0.0, rough = 0.8, specW = 0.0;
  // Derivatives are taken only where a whole 2 x 2 quad agrees on the branch for every pixel whose result is used
  // (a pixel uses the ground if sd > -fw/2, its neighbours then have sd > -1.5 fw).
  if (sd > -2.0 * fw || u_paveOn < 0.5) {
    // The photo's pavement reaches a metre or two past the FAA outline (its registration, its blur): just outside the
    // edge the ground's photo is read from 2.5 m out, along the field's gradient, so grass meets the pavement.
    vec2 cell = v_cell;
    if (u_paveOn > 0.5 && sd > 0.0 && sd < 2.5) {
      vec2 fuv = (p.xz - u_paveGrid.xy) * u_paveGrid.zw;
      vec2 g = vec2(texture(u_paveField, fuv + vec2(u_paveGrid.z, 0.0)).r - texture(u_paveField, fuv - vec2(u_paveGrid.z, 0.0)).r,
                    texture(u_paveField, fuv + vec2(0.0, u_paveGrid.w)).r - texture(u_paveField, fuv - vec2(0.0, u_paveGrid.w)).r);
      vec2 dir = g / max(length(g), 1e-5) * (2.5 - sd);          // metres, x east and z south
      cell += vec2(dir.x / ${(1 / 3600 * 111320 * Math.cos(41.07 * Math.PI / 180)).toFixed(4)}, -dir.y / ${(1 / 3600 * 110950).toFixed(4)});
    }
    Ground G = groundMaterial(p, cell, vec3(0.6), vec4(0.0));
    albedo = G.albedo; n = G.n; trees = G.trees;
  }
  if (paved > 0.0 || sd < 2.0 * fw) {
    // The pavement's own shade, measured: on a runway the photo's paint-free tone in the runway's frame (bake/airport.py),
    // elsewhere the photo itself (parked aircraft and taxiway lines taken off by bake/imagery.py), both scaled so that
    // the runways' median is the asphalt's albedo.
    vec4 RP = rk >= 0 ? u_rwP[rk] : vec4(0.0);
    vec2 st = vec2((rs.x - RP.x) * RP.z, (rs.y - RP.y) * RP.w + (rk >= 0 ? u_rwR[rk].x : 0.0) / u_atlasSize.y);
    vec4 atl = textureGrad(u_paint, st, dFdx(st), dFdy(st));
    vec3 shade = vec3(1.0); float concrete = 0.0;
    // With the markings off, a runway shows the photo itself, its own paint included: what our paint covers, for
    // checking registration (browser_check.py).
    bool tone = rk >= 0 && u_paintOn > 0.5;
    vec4 photo = u_imageryOn > 0.5 && !tone ? imagery(uv, uvdx, uvdy) : vec4(0.0);
    if (tone) {
      // The photographed tone, its contrast eased by a quarter (CHOSEN): at 0.5 m its rubber reads as a smear next to
      // crisp paint, and NAIP's processing steepens contrast.
      shade = vec3(1.0 + (atl.b * 2.0 - 1.0) * 0.75);
    } else if (photo.a > 0.5) {
      shade = photo.rgb * u_paveScale / ALB_ASPHALT;
      float ratio = dot(shade, vec3(0.2126, 0.7152, 0.0722));
      concrete = smoothstep(1.45, 2.0, ratio);
      shade /= mix(1.0, ALB_CONCRETE / ALB_ASPHALT, concrete);
    }
    vec2 td = rk >= 0 ? vec2(rs.x - u_rwB[rk].z, u_rwB[rk].x - rs.x - u_rwB[rk].w) : vec2(-1.0);
    Pave P = pavement(p, rs, onRw, rk >= 0 ? u_rwB[rk].x : 0.0, rk >= 0 ? u_rwB[rk].y : 0.0, shade, concrete, td);
    vec3 pa = P.albedo; float prough = P.rough;
    // Runway paint: the distance field (sharp, near) and the mipmapped coverage (far), from the runway's atlas rows.
    if (rk >= 0 && u_paintOn > 0.5) {
      float psd = (textureLod(u_paint, st, 0.0).r - 0.5) * 2.0;
      // Worn, slightly ragged paint edges: the edge moved by up to 1.5 cm over about 10 cm (CHOSEN).
      psd += (texture(u_micro, p.xz / 6.0).g - 0.5) * 0.03;
      float pfw = max(fwidth(psd), 1e-4);
      float near = clamp(0.5 - psd / pfw, 0.0, 1.0);
      // The field is exact while a pixel spans less than about 0.3 m of distance; beyond, the coverage mips are.
      float paint = mix(near, atl.g, smoothstep(0.15, 0.45, pfw));
      // Wear: weathered where the micro-texture's stains say (CHOSEN up to 25 %); rubber covers paint.
      paint *= 1.0 - 0.25 * smoothstep(0.55, 0.85, texture(u_micro, p.xz / 23.0).b);
      paint *= 1.0 - 0.8 * P.paint;
      // Traffic paint is a thin film over the aggregate: its texture shows through (CHOSEN 35 %), and it greys with
      // dirt where the stains are (CHOSEN up to 20 %).
      vec3 white = vec3(ALB_WHITE) * vec3(1.0, 0.995, 0.985) * mix(1.0, 0.75 + 0.5 * P.agg, 0.35) * (1.0 - 0.2 * texture(u_micro, p.xz / 31.0 + 0.2).b);
      pa = mix(pa, white, paint);
      prough = mix(prough, 0.6, paint);
    }
    // Wet pavement (weather is not simulated; the default is a light film, and ?wet= sets it, 0 dry to 1 soaked).
    // Lekner and Dorf 1988: water filling a rough surface's pores darkens it (CHOSEN 45 %) and leaves a smooth film,
    // so the sky reflection in surfaceSpecular reads as a sheen instead of a dull highlight.
    pa *= mix(1.0, 0.55, u_wet); prough = mix(prough, 0.05, u_wet);
    albedo = mix(albedo, pa, paved);
    rough = mix(rough, prough, paved);
    n = normalize(mix(n, vec3(0.0, 1.0, 0.0), paved));
    specW = paved;
  }
  vec3 L = surfaceLight(albedo, n, p, 1.0 - 0.25 * trees);
  if (specW > 0.0) L += specW * surfaceSpecular(n, p, rough, 0.04);
  o = finish(applyAerial(L * exposure(), p), 1.0);
}`;

// Taxiway paint as ribbons over the ground (like roads.js): each vertex carries its offset across the line (m) and
// its distance along it, so the fragment computes the stripe's exact coverage of its footprint across and the dash
// pattern's along (box filter); lines thinner than a pixel fade to their mean instead of breaking up.
const LINE_FLOATS = 9;                // position 3, side 2, half width (m), across (-1 or 1), along (m), dash code
const LINE_VS = `#version 300 es
in vec3 a_pos; in vec2 a_side; in vec4 a_info;
${FRAME_GLSL}
out float v_x; out float v_half; out float v_along; out float v_dash; out vec3 v_pos;
void main() {
  float d = max(distance(eyeT.xyz, a_pos), 1.0);
  // Widen the ribbon to cover at least 1.5 pixels (its coverage stays exact inside), then lift it towards the eye
  // by more than the depth buffer resolves there (3 cm plus d^2 x 2e-7: 24-bit depth, near plane 1 m).
  float halfDraw = max(a_info.x + 0.05, 0.75 * misc.y * d);
  vec3 p = a_pos + vec3(a_side.x, 0.0, a_side.y) * a_info.y * halfDraw;
  vec3 toEye = eyeT.xyz - p; float dd = max(length(toEye), 1.0);
  p += toEye / dd * min(0.03 + 2e-7 * dd * dd, 300.0);
  v_x = a_info.y * halfDraw; v_half = a_info.x; v_along = a_info.z; v_dash = a_info.w; v_pos = a_pos + vec3(a_side.x, 0.0, a_side.y) * a_info.y * halfDraw;
  gl_Position = viewProj * vec4(bend(p), 1.0);
}`;
const LINE_FS = `#version 300 es
precision highp float;
in float v_x; in float v_half; in float v_along; in float v_dash; in vec3 v_pos;
${COMMON_GLSL}
${SURFACE_LIGHT_GLSL}
${PAVEMENT_GLSL}
uniform sampler2D u_paveField; uniform vec4 u_paveGrid; uniform float u_paveBand;
out vec4 o;
void main() {
  float fx = max(fwidth(v_x), 1e-4), fs = max(fwidth(v_along), 1e-4);
  float cover = stripeCover(v_x, fx, -v_half, v_half);
  // Dashes: code 0 solid; otherwise period (cm) x 1000 + on-length (cm).
  if (v_dash > 0.0) {
    float period = floor(v_dash / 1000.0 + 1e-3) * 0.01, on = (v_dash - floor(v_dash / 1000.0 + 1e-3) * 1000.0) * 0.01;
    cover *= mix(pulseCover(v_along, fs, period, on), on / period, smoothstep(0.5, 2.0, fs / period));
  }
  // Only on pavement (the hold lines run to the taxiway's edges).
  float sd = (texture(u_paveField, (v_pos.xz - u_paveGrid.xy) * u_paveGrid.zw).r - 0.5) * 2.0 * u_paveBand;
  cover *= clamp(0.5 - (sd + 0.15) / max(fwidth(sd), 1e-4), 0.0, 1.0);
  cover *= 1.0 - 0.3 * smoothstep(0.55, 0.85, texture(u_micro, v_pos.xz / 23.0).b);       // wear (CHOSEN)
  // Paint is a thin film over the aggregate: its texture shows through (CHOSEN 35 %).
  float agg = texture(u_micro, v_pos.xz / MICRO_M).r;
  vec3 albedo = ALB_YELLOW * (0.92 + 0.16 * texture(u_micro, v_pos.xz / 0.7).g) * mix(1.0, 0.75 + 0.5 * agg, 0.35);
  vec3 n = vec3(0.0, 1.0, 0.0);
  vec3 L = surfaceLight(albedo, n, v_pos, 1.0) + surfaceSpecular(n, v_pos, 0.45, 0.04);
  o = finish(applyAerial(L * exposure(), v_pos) * cover, cover);
}`;

/** Ribbon vertices for taxiway lines, every vertex on the physics surface; long segments cut to 3 m. */
function lineRibbons(lines, tile, frame) {
  const verts = [], idx = [];
  const place = (x, z) => { const [lat, lon] = latLonOf(frame, x, z); return gl3(frame.toNed(lat, lon, tile.ground(lat, lon).height)); };
  for (const l of lines) {
    // Resample: pieces of at most 3 m, offset to the side by l.offset.
    const P = [];
    for (let k = 0; k + 1 < l.points.length; k++) {
      const [a, b] = [l.points[k], l.points[k + 1]], n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 3));
      for (let t = 0; t < n; t++) P.push([a[0] + (b[0] - a[0]) * t / n, a[1] + (b[1] - a[1]) * t / n]);
    }
    P.push(l.points[l.points.length - 1]);
    if (P.length < 2) continue;
    const dash = l.dash ? Math.round(l.dash[1] * 100) * 1000 + Math.round(l.dash[0] * 100) : 0;
    const first = verts.length / LINE_FLOATS;
    let along = 0;
    for (let k = 0; k < P.length; k++) {
      const a = P[Math.max(k - 1, 0)], b = P[Math.min(k + 1, P.length - 1)];
      let tx = b[0] - a[0], tz = b[1] - a[1]; const len = Math.hypot(tx, tz) || 1; tx /= len; tz /= len;
      const side = [-tz, tx];
      const cx = P[k][0] + side[0] * l.offset, cz = P[k][1] + side[1] * l.offset;
      const pos = place(cx, cz);
      for (const s of [-1, 1]) verts.push(...pos, side[0], side[1], l.width / 2, s, along, dash);
      if (k + 1 < P.length) along += Math.hypot(P[k + 1][0] - P[k][0], P[k + 1][1] - P[k][1]);
    }
    for (let k = 0; k + 1 < P.length; k++) { const v = first + 2 * k; idx.push(v, v + 1, v + 2, v + 1, v + 3, v + 2); }
  }
  return [new Float32Array(verts), new Uint32Array(idx)];
}

/** The pavement outline when the manifest has no airport product: NASR's runway rectangles, one group per airport. */
function runwayOutline(manifest, frame) {
  return runwayGroups(manifest.airports, frame);
}

/**
 * Build the airport's ground, pavement and paint. `product`: the parsed airport product (or null: runways only).
 * Returns { ground (for terrain.js), runways, markings } where the last two are scene layers.
 */
export function airportLayers({ gl, frame, tile, manifest, caps, product, base = "world/", fetchBytes = async (u) => (await fetch(u)).arrayBuffer() }) {
  const model = product ? parseAirport(product) : null;
  // One group per airport. A product is one airport; NASR runways are grouped so each field covers that airport
  // and not the ground between airports (New York's three fields are a few kilometres each, not 26 km square).
  const groups = model ? [model.outline.map((poly) => poly.map((r) => r.map((ll) => sceneXZ(frame, ll))))] : runwayOutline(manifest, frame);
  const maxTex = Math.min(FIELD_MAX_TEXELS, gl.getParameter(gl.MAX_TEXTURE_SIZE) || FIELD_MAX_TEXELS);
  const built = groups.filter((g) => g.length).map((group) => {
    const cells = wheelCells(tile, frame, group, WHEEL_REACH);
    return { cells, mesh: groundMesh(tile, frame, cells), field: pavementField(group, PAVEMENT_FIELD, maxTex) };
  });
  const cells = new Uint8Array(built[0].cells.length);
  for (const b of built) for (let k = 0; k < cells.length; k++) if (b.cells[k] > cells[k]) cells[k] = b.cells[k];
  const mesh = {
    vertices: { length: built.reduce((s, b) => s + b.mesh.vertices.length, 0) },
    indices: { length: built.reduce((s, b) => s + b.mesh.indices.length, 0) },
    cells: built.reduce((s, b) => s + b.mesh.cells, 0),
  };

  // Runways, longest first (it owns an intersection), each with its paint laid out into one atlas.
  const raws = manifest.airports.flatMap((a) => a.runways).map((raw) => ({ raw, rw: parseRunway(raw) })).sort((a, b) => b.rw.length - a.rw.length).slice(0, MAX_RUNWAYS);
  const PAD = 8;
  const laid = runwayPaints(raws.map(({ rw }) => ({ markings: runwayMarkings(rw), length: rw.length, width: rw.width })), PAINT_FIELD, maxTex, PAD);
  const paints = laid.paints, atlasW = laid.atlasW, atlasH = laid.atlasH;
  // RGBA: R the paint's distance field, G its coverage, B the runway's photographed tone (128 = its median), A unused.
  const atlas = new Uint8Array(atlasW * atlasH * 4);
  for (let k = 0; k < atlas.length; k += 4) { atlas[k] = 255; atlas[k + 2] = 128; atlas[k + 3] = 255; }
  let row = 0;
  const rows = paints.map((p) => {
    const r0 = row;
    for (let r = 0; r < p.h; r++) for (let c = 0; c < p.w; c++) {
      const a = ((r0 + r) * atlasW + c) * 4, b = (r * p.w + c) * 2;
      atlas[a] = p.bytes[b]; atlas[a + 1] = p.bytes[b + 1];
    }
    row += p.h + PAD;
    return r0;
  });
  const rwUniforms = raws.map(({ raw, rw }, k) => {
    const [A, B] = raw.ends.map((e) => sceneXZ(frame, [e.lat, e.lon]));
    const L = Math.hypot(B[0] - A[0], B[1] - A[1]);
    const p = paints[k];
    return {
      A: [A[0], A[1], (B[0] - A[0]) / L, (B[1] - A[1]) / L],
      B: [rw.length, rw.width / 2, rw.ends[0].threshold, rw.ends[1].threshold],
      P: [p.s0 - p.ds / 2, p.c0 - p.dc / 2, 1 / (atlasW * p.ds), 1 / (atlasH * p.dc)],
      R: [rows[k], 0],
    };
  });

  // GPU resources. One mesh and one distance texture per airport; the draw binds each in turn.
  const prog = program(gl, GROUND_VS, groundFs()), U = prog.uniforms;
  const tex = (w, h, internal, format, data, mips, wrap) => {
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, internal, w, h, 0, format, gl.UNSIGNED_BYTE, data);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    if (mips) gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, mips ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    for (const p of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, p, wrap);
    if (mips && caps.anisotropy) gl.texParameterf(gl.TEXTURE_2D, caps.anisotropy.ext.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(8, caps.anisotropy.max));
    gl.bindTexture(gl.TEXTURE_2D, null);
    return t;
  };
  const parts = built.map((b) => {
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, b.mesh.vertices, gl.STATIC_DRAW);
    for (const [name, size, at] of [["a_pos", 3, 0], ["a_cell", 2, 12]]) {
      const loc = gl.getAttribLocation(prog.p, name);
      if (loc >= 0) { gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 20, at); }
    }
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, b.mesh.indices, gl.STATIC_DRAW);
    gl.bindVertexArray(null);
    const fg = b.field.grid;
    const uploaded = tex(fg.w, fg.h, gl.R8, gl.RED, b.field.bytes, false, gl.CLAMP_TO_EDGE);
    b.field.bytes = null;
    return {
      vao, count: b.mesh.indices.length, mesh: b.mesh, tex: uploaded, band: b.field.band, grid: fg,
      gridU: [fg.x0 - fg.texel / 2, fg.z0 - fg.texel / 2, 1 / (fg.w * fg.texel), 1 / (fg.h * fg.texel)],
    };
  });
  const paintTex = tex(atlasW, atlasH, gl.RGBA8, gl.RGBA, atlas, true, gl.CLAMP_TO_EDGE);
  // The micro-texture is made in a worker (gfx/texgen.js) and replaces a flat stand-in when it comes; the renderer
  // waits for it before the first frame (render.js warm), so the stand-in is not seen.
  const MICRO = 512, microTex = tex(MICRO, MICRO, gl.RGBA8, gl.RGBA, new Uint8Array(MICRO * MICRO * 4).fill(128), true, gl.REPEAT);
  pavementMicro().then((bytes) => {
    gl.bindTexture(gl.TEXTURE_2D, microTex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, MICRO, MICRO, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.bindTexture(gl.TEXTURE_2D, null);
  }).catch((err) => console.warn("pavement micro-texture: " + err));

  // Taxiway lines.
  const lines = model ? taxiwayLines(model, frame) : [];
  const [lineVerts, lineIdx] = lineRibbons(lines, tile, frame);
  const lineProg = program(gl, LINE_VS, LINE_FS), LU = lineProg.uniforms;
  const lineVao = gl.createVertexArray();
  gl.bindVertexArray(lineVao);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, lineVerts, gl.STATIC_DRAW);
  for (const [name, size, at] of [["a_pos", 3, 0], ["a_side", 2, 3], ["a_info", 4, 5]]) {
    const loc = gl.getAttribLocation(lineProg.p, name);
    if (loc >= 0) { gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, size, gl.FLOAT, false, LINE_FLOATS * 4, at * 4); }
  }
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, lineIdx, gl.STATIC_DRAW);
  gl.bindVertexArray(null);

  // Taxiway lines belong to the product's one airport, so they sample that field. Each ground part binds its own.
  const bindTextures = (P, part) => {
    gl.activeTexture(gl.TEXTURE0 + U_FIELD); gl.bindTexture(gl.TEXTURE_2D, part.tex); gl.uniform1i(P.u_paveField, U_FIELD);
    gl.activeTexture(gl.TEXTURE0 + U_PAINT); gl.bindTexture(gl.TEXTURE_2D, paintTex); if (P.u_paint) gl.uniform1i(P.u_paint, U_PAINT);
    gl.activeTexture(gl.TEXTURE0 + U_MICRO); gl.bindTexture(gl.TEXTURE_2D, microTex); gl.uniform1i(P.u_micro, U_MICRO);
    gl.activeTexture(gl.TEXTURE0);
    gl.uniform4f(P.u_paveGrid, ...part.gridU); gl.uniform1f(P.u_paveBand, part.band);
  };
  // CHOSEN 0.4: a light film, so the runway carries a sky sheen. ?wet=0 is dry. Not weather; there is no rain model.
  const state = { wet: 0.4, tone: product?.runway_tone ? "loading" : "none" };
  // The runways' photographed tone (bake/airport.py), after the first frame: resampled into the atlas's B channel.
  // Until it arrives the runways are a plain mean shade. The pavement's albedo scale comes from its median.
  const toneInfo = product?.runway_tone ?? null;
  const medians = toneInfo ? toneInfo.runways.map((r) => r.median_linear).filter((v) => v > 0) : [];
  const paveScale = medians.length ? ALB_ASPHALT / (medians.reduce((a, b) => a + b, 0) / medians.length) : ALB_ASPHALT / 0.2;
  if (toneInfo && typeof createImageBitmap === "function") (async () => {
    try {
      const bytes = await fetchBytes(base + toneInfo.file);
      if (globalThis.crypto?.subtle) {
        const hex = [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map((b) => b.toString(16).padStart(2, "0")).join("");
        if (hex !== toneInfo.sha256) throw new Error(toneInfo.file + " does not match its hash");
      }
      const bmp = await createImageBitmap(new Blob([bytes], { type: "image/webp" }), { colorSpaceConversion: "none" });
      const cv = typeof OffscreenCanvas === "function" ? new OffscreenCanvas(bmp.width, bmp.height) : Object.assign(document.createElement("canvas"), { width: bmp.width, height: bmp.height });
      const g = cv.getContext("2d"); g.drawImage(bmp, 0, 0);
      const px = g.getImageData(0, 0, bmp.width, bmp.height).data;
      raws.forEach(({ raw }, k) => {
        const t = toneInfo.runways.find((r) => r.runway === raw.id), p = paints[k];
        if (!t) return;
        toneInto(atlas, atlasW, rows[k], p, px, bmp.width, t);
      });
      gl.bindTexture(gl.TEXTURE_2D, paintTex);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, atlasW, atlasH, gl.RGBA, gl.UNSIGNED_BYTE, atlas);
      gl.generateMipmap(gl.TEXTURE_2D); gl.bindTexture(gl.TEXTURE_2D, null);
      state.tone = "loaded";
    } catch (err) { state.tone = "failed: " + err; }
  })();
  const runways = { id: "runways", label: "Runways", source: model ? "FAA AIS Airport Mapping pavement outlines, FAA NASR runways" : "FAA NASR runway ends and widths",
    draw() {}, inspect: () => ({ drawCalls: 0, pavedCells: cells.reduce((n, c) => n + (c === 2), 0), outlinePolygons: groups.reduce((n, g) => n + g.length, 0), wet: state.wet, tone: state.tone }) };
  const markings = { id: "markings", label: "Markings", source: "FAA NASR marking codes, AC 150/5340-1M; taxiway lines from FAA AIS outlines",
    draw(f) {
      if (!lineIdx.length) return;
      gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.depthMask(false);
      gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.useProgram(lineProg.p); bindTextures(LU, parts[0]);
      gl.bindVertexArray(lineVao); gl.drawElements(gl.TRIANGLES, lineIdx.length, gl.UNSIGNED_INT, 0);
      gl.disable(gl.BLEND); gl.depthMask(true);
    },
    inspect: () => ({ drawCalls: lineIdx.length ? 1 : 0, lines: lines.length, vertices: lineVerts.length / LINE_FLOATS, triangles: lineIdx.length / 3,
      paintAtlas: [atlasW, atlasH], holds: model?.holds.length ?? 0 }) };
  const ground = {
    cells, mesh, partCount: parts.length,
    /** Draw the wheel cells with the terrain pass's shared state already bound (terrain.js `bindGround`). */
    draw(f, bindGround) {
      gl.useProgram(prog.p);
      bindGround(U);
      gl.uniform1f(U.u_paveScale, paveScale);
      gl.uniform1f(U.u_paveOn, runways.on ? 1 : 0); gl.uniform1f(U.u_paintOn, markings.on ? 1 : 0); gl.uniform1f(U.u_wet, state.wet);
      gl.uniform1i(U.u_rwCount, rwUniforms.length);
      gl.uniform2f(U.u_atlasSize, atlasW, atlasH);
      gl.uniform4fv(U["u_rwA[0]"], rwUniforms.flatMap((r) => r.A)); gl.uniform4fv(U["u_rwB[0]"], rwUniforms.flatMap((r) => r.B));
      gl.uniform4fv(U["u_rwP[0]"], rwUniforms.flatMap((r) => r.P)); gl.uniform2fv(U["u_rwR[0]"], rwUniforms.flatMap((r) => r.R));
      for (const p of parts) {
        bindTextures(U, p);
        gl.bindVertexArray(p.vao); gl.drawElements(gl.TRIANGLES, p.count, gl.UNSIGNED_INT, 0);
      }
    },
    inspect() {
      const histogram = {};
      for (const p of parts) for (const [k, v] of Object.entries(p.mesh.histogram)) histogram[k] = (histogram[k] ?? 0) + v;
      const fieldBytes = parts.reduce((s, p) => s + p.grid.w * p.grid.h, 0);
      return {
        cells: mesh.cells, vertices: mesh.vertices.length / 5, triangles: mesh.indices.length / 3,
        maxDeparture: Math.max(...parts.map((p) => p.mesh.maxDeparture)), histogram,
        fields: parts.map((p) => ({ texels: [p.grid.w, p.grid.h], texel: p.grid.texel })),
        fieldTexels: [Math.max(...parts.map((p) => p.grid.w)), Math.max(...parts.map((p) => p.grid.h))],
        gpuBytes: mesh.vertices.length * 4 + mesh.indices.length * 4 + fieldBytes + Math.round(atlasW * atlasH * 2 * 4 / 3) + Math.round(MICRO * MICRO * 4 * 4 / 3) + lineVerts.byteLength + lineIdx.byteLength,
      };
    },
    setWet: (w) => { state.wet = Math.min(1, Math.max(0, w)); },
    /** The pavement distance field covering scene (x, z), for passes that keep off the pavement (layers/grass.js), or null. */
    field(x, z) {
      for (const p of parts) { const g = p.grid; if (x > g.x0 && z > g.z0 && x < g.x0 + g.w * g.texel && z < g.z0 + g.h * g.texel) return { tex: p.tex, gridU: p.gridU, band: p.band }; }
      return null;
    },
  };
  return { ground, runways, markings };
}
