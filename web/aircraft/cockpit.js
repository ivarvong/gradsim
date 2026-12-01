// The cockpit for the pilot's eye: a panel with depth, glareshield, consoles and the instruments rendered INTO it.
// The instrument faces are the same drawing code as the 2D panel (panel.js createInstrumentAtlas), drawn into an
// atlas texture whose cells are redrawn and uploaded only when their quantised value changes; each instrument is a
// textured disc (or rectangle) recessed in the panel behind a raised bezel ring and a cover glass. Lit by the cockpit's
// light (the sky through the canopy and the Sun's patches, CHOSEN fractions below), readable by day; at night by a dim
// flood (CHOSEN: warm white in the Cessna, red in the SR-71, about 0.8 lux on the faces; ILLUSTRATIVE).
//
// Geometry is in the airframe's body axes (x forward, y right, z down, metres from the centre of gravity) and drawn
// with the airframe's own cockpit projection (5 cm near plane, depth squeezed in front of the world).
import { program } from "../render.js";
import { COMMON_GLSL, FRAME_GLSL } from "../gfx/shading.js";
import { PBR_GLSL } from "../gfx/model.js";
import { CABIN_GLSL } from "../gfx/cabin.js";
import { createInstrumentAtlas } from "../panel.js";
import * as SR71FACES from "./sr71.js";

const VS = `#version 300 es
in vec3 a_pos; in vec3 a_normal; in vec2 a_uv; in float a_mat;
${FRAME_GLSL}
uniform mat4 u_model; uniform mat4 u_vp;
out vec3 v_pos; out vec3 v_normal; out vec2 v_uv; out float v_mat; out vec3 v_body;
void main() {
  v_body = a_pos; v_pos = (u_model * vec4(a_pos, 1.0)).xyz; v_normal = mat3(u_model) * a_normal; v_uv = a_uv; v_mat = a_mat;
  gl_Position = u_vp * vec4(v_pos, 1.0);
}`;
const FS = `#version 300 es
precision highp float;
in vec3 v_pos; in vec3 v_normal; in vec2 v_uv; in float v_mat; in vec3 v_body;
${COMMON_GLSL}
${PBR_GLSL}
${CABIN_GLSL}
uniform sampler2D u_atlas;
uniform vec4 u_flood;        // night flood colour (rgb) x illuminance (lux) on the panel; w: 1 to draw only cover glass
uniform vec4 u_cabin;        // share of the sky's light reaching the panel, of the Sun's beam, panel albedo, crinkle on
out vec4 o;
void main() {
  vec3 n = normalize(v_normal);
  if (!gl_FrontFacing) n = -n;
  vec3 V = normalize(eyeT.xyz - v_pos);
  int mat = int(v_mat + 0.5);
  if ((u_flood.w > 0.5) != (mat == 3)) discard;      // pass 1: everything but the cover glass; pass 2: the glass only
  if (mat == 3) {
    // Cover glass: the sky reflected by Fresnel (n = 1.5), and the Sun as a glint when the glass mirrors it.
    vec3 R = reflect(-V, n);
    float F = 0.04 + 0.96 * pow(1.0 - max(dot(n, V), 0.0), 5.0);
    float glint = pow(max(dot(normalize(R), sunDir.xyz), 0.0), 56.0);
    vec3 L = pbrEnvironment(R, 0.05) * F * 0.65 + sunE.rgb * exposure() * glint * F * 2.2;
    o = vec4(min(L, vec3(60000.0)), 0.0);
    return;
  }
  vec3 albedo; float rough = 0.85, metal = 0.0;
  float wear = cabinWear(v_body);
  if (mat == 1) {
    // An instrument face from the atlas (sRGB texture: linear albedo), round faces cut at the cell's circle.
    vec4 t = texture(u_atlas, v_uv);
    albedo = t.rgb * 0.92;
    rough = 0.55;
  } else if (mat == 2) { albedo = vec3(0.045, 0.046, 0.048); rough = 0.30; metal = 0.82; }   // bezel: satin metal
  else if (mat == 4) { albedo = vec3(0.012); rough = 0.62; }
  else if (mat == 5) { albedo = vec3(0.05, 0.048, 0.045); rough = 0.95; }
  else {
    // Panel paint: powder-coat crinkle from the mipmapped detail texture, worn by scratches and scuffs.
    float g = texture(u_detail, v_body.yz / 0.41 + v_body.x * 0.37).r - 0.5, g2 = texture(u_detail, v_body.yz / 12.3).g - 0.5;
    albedo = vec3(u_cabin.z) * 1.2 * (1.0 + (0.16 * g + 0.10 * g2) * u_cabin.w);
    albedo *= 1.0 - 0.32 * wear;
    rough = mix(0.82, 0.46, wear);
  }
  float ao = clamp(1.0 - length(fwidth(n)) * 4.5, 0.62, 1.0);
  // The fill is sky through the glazing. The Sun is a separate beam, and only where the glazing lets it through.
  vec2 vis = terrainShadow(v_pos);
  float win = cabinSun(v_body);
  vec3 E = irradiance(n, v_pos, vec2(0.0, vis.y * 0.25), u_cabin.x);
  { vec3 ill = sunE.rgb * max(sunDir.y, 0.0) + moonE.rgb * max(moonDir.y, 0.0) + skyE.rgb; E = dot(E, vec3(0.2126, 0.7152, 0.0722)) * ill / max(dot(ill, vec3(0.2126, 0.7152, 0.0722)), 1e-9); }
  E += u_flood.rgb;
  Surface s = Surface(albedo, metal, rough, 0.0, 0.0, ao, vec3(0.0));
  vec3 L = albedo / M_PI * E * exposure() * ao;
  vec3 sun = sunE.rgb * win * vis.x * cloudShadow(v_pos, sunDir.xyz);
  vec3 bn = normalize(transpose(mat3(u_model)) * n);
  float nl = dot(n, sunDir.xyz);
  // Faces look back at the pilot. Brighter toward the glareshield, so the sun reads as coming from the windscreen.
  float height = smoothstep(0.16, -0.12, v_body.z);
  float toward = clamp(0.16 + 0.28 * height * max(-bn.x, 0.0) + 0.7 * max(-bn.z, 0.0), 0.0, 1.0);
  L += albedo / M_PI * sun * toward * exposure();
  if (nl > 0.0) L += pbrLight(s, n, V, sunDir.xyz, sun) * exposure();
  o = finish(L, 1.0);
}`;

/** Interleave [x y z, nx ny nz, u v, material] (9 floats). */
function geometry() {
  const v = [], idx = [];
  const add = (p, n, uv, m) => { v.push(p[0], p[1], p[2], n[0], n[1], n[2], uv[0], uv[1], m); return v.length / 9 - 1; };
  return {
    v, idx, add,
    quad(a, b, c, d, n, m, uvs = [[0, 0], [1, 0], [1, 1], [0, 1]]) { const i = [a, b, c, d].map((p, k) => add(p, n, uvs[k], m)); idx.push(i[0], i[1], i[2], i[0], i[2], i[3]); },
    fan(centre, ring, n, m) { const c = add(centre, n, [0, 0], m), f = v.length / 9; ring.forEach((p) => add(p, n, [0, 0], m)); for (let k = 0; k < ring.length; k++) idx.push(c, f + k, f + (k + 1) % ring.length); },
    strip(ringA, ringB, m) {
      // A band between two rings, normals from the ring's own geometry (outward from their common axis).
      const f = v.length / 9, N = ringA.length;
      const cen = ringA.reduce((s, p) => s.map((x, i) => x + p[i] / N), [0, 0, 0]);
      for (const r of [ringA, ringB]) for (const p of r) { const d = p.map((x, i) => x - cen[i]), l = Math.hypot(...d) || 1; add(p, d.map((x) => x / l), [0, 0], m); }
      for (let k = 0; k < N; k++) { const a = f + k, b = f + (k + 1) % N; idx.push(a, b, a + N, b, b + N, a + N); }
    },
  };
}
const sub = (a, b) => a.map((x, i) => x - b[i]), addv = (a, b) => a.map((x, i) => x + b[i]), mul = (a, k) => a.map((x) => x * k);
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a) => { const l = Math.hypot(...a) || 1; return a.map((x) => x / l); };

/**
 * An instrument on a panel: centre `c`, panel axes `u` (right), `w` (down) and normal `n` (towards the pilot), diameter
 * `d` (m), the atlas cell { x, y, size } of `atlasSize`; `shape` "round" or [width, height] (m) for rectangular ones.
 * Adds the face 2 mm proud of the panel at `c`, a bezel ring whose lip stands 12 mm out (so the face sits recessed
 * behind it) and the cover glass under the lip. Pure geometry.
 */
export function addInstrument(g, { c, u, w, n, d, cell, atlasSize, shape = "round" }) {
  const back = mul(n, 0.002), r = d / 2;
  const uv = (x, y) => [(cell.x + (x * 0.5 + 0.5) * cell.size) / atlasSize[0], (cell.y + (y * 0.5 + 0.5) * cell.size) / atlasSize[1]];
  if (shape === "round") {
    const K = 24, ring = [], rim = [], top = [], uvs = [];
    for (let k = 0; k < K; k++) {
      const a = 2 * Math.PI * k / K, ca = Math.cos(a), sa = Math.sin(a);
      ring.push(addv(addv(c, back), addv(mul(u, ca * r), mul(w, sa * r)))); uvs.push(uv(ca, sa));
      rim.push(addv(c, addv(mul(u, ca * r * 1.12), mul(w, sa * r * 1.12))));
      top.push(addv(addv(c, mul(n, 0.012)), addv(mul(u, ca * r * 1.04), mul(w, sa * r * 1.04))));
    }
    // Face: a fan with the atlas's UVs.
    const ci = g.add(addv(c, back), n, uv(0, 0), 1), f0 = g.v.length / 9;
    ring.forEach((p, k) => g.add(p, n, uvs[k], 1));
    for (let k = 0; k < K; k++) g.idx.push(ci, f0 + k, f0 + (k + 1) % K);
    // Bezel: from the face's edge up to the lip, then out and down to the panel.
    g.strip(ring, top, 2); g.strip(top, rim, 2);
    // Glass, flush with the lip.
    g.fan(addv(c, mul(n, 0.009)), top.map((p) => addv(p, mul(n, -0.003))), n, 3);
  } else {
    const [W, H] = shape, P = (x, y, lift) => addv(addv(c, mul(n, lift)), addv(mul(u, x * W / 2), mul(w, y * H / 2)));
    const s = Math.max(W, H);
    const uvq = (x, y) => uv(x * W / s, y * H / s);
    g.quad(P(-1, -1, 0.002), P(1, -1, 0.002), P(1, 1, 0.002), P(-1, 1, 0.002), n, 1, [uvq(-1, -1), uvq(1, -1), uvq(1, 1), uvq(-1, 1)]);
    const fr = [P(-1.08, -1.08, 0.012), P(1.08, -1.08, 0.012), P(1.08, 1.08, 0.012), P(-1.08, 1.08, 0.012)];
    const inner = [P(-1, -1, 0.002), P(1, -1, 0.002), P(1, 1, 0.002), P(-1, 1, 0.002)];
    for (let k = 0; k < 4; k++) g.quad(inner[k], inner[(k + 1) % 4], fr[(k + 1) % 4], fr[k], n, 2);
    g.quad(P(-1, -1, 0.009), P(1, -1, 0.009), P(1, 1, 0.009), P(-1, 1, 0.009), n, 3);
  }
}

/** Shelf-pack square cells (largest first) into an atlas `width` wide; returns { cells, size: [w, h] } (h a power of 2). */
export function packAtlas(items, width = 1024) {
  const sorted = [...items].sort((a, b) => b.size - a.size);
  let x = 0, y = 0, rowH = 0;
  const cells = {};
  for (const it of sorted) {
    if (x + it.size > width) { x = 0; y += rowH; rowH = 0; }
    cells[it.id] = { x, y, size: it.size }; x += it.size; rowH = Math.max(rowH, it.size);
  }
  let h = 1; while (h < y + rowH) h *= 2;
  return { cells, size: [width, h] };
}

/** The Cessna 172P's cockpit (APPROXIMATE): the six flight instruments and tachometer in front of the eye on the
 * airframe's panel face (layers/aircraft.js: x 0.60-0.62, the glareshield's sill 1.0 m ahead), trim beside them, yokes.
 * The core's eye is on the centreline (c172.rs), so the six-pack is centred on it, not 0.28 m left as in the aircraft. */
export function c172Cockpit() {
  const ids = [["airspeed", 256], ["attitude", 256], ["altimeter", 256], ["turn", 256], ["heading", 256], ["vsi", 256], ["tach", 128], ["trim", 128]];
  const atlas = packAtlas(ids.map(([id, size]) => ({ id, size })), 1024);
  const g = geometry();
  const n = [-1, 0, 0], u = [0, 1, 0], w = [0, 0, 1];
  // The panel's face leans from x 0.62 at its top (z -0.13) to 0.60 at z 0.35 (layers/aircraft.js): sit on it.
  const X = (z) => 0.62 - (z + 0.13) / 0.48 * 0.02 - 0.001;
  // Raised 3 cm toward the glareshield (z more negative): with the seat's downward look, the lower row stays inside
  // a landscape phone's view instead of running off the bottom of the screen.
  const pos = { airspeed: [-0.097, -0.092], attitude: [0, -0.092], altimeter: [0.097, -0.092], turn: [-0.097, 0.005], heading: [0, 0.005], vsi: [0.097, 0.005], tach: [-0.19, 0.005] };
  for (const [id, [y, z]] of Object.entries(pos)) addInstrument(g, { c: [X(z), y, z], u, w, n, d: id === "tach" ? 0.066 : 0.08, cell: atlas.cells[id], atlasSize: atlas.size });
  addInstrument(g, { c: [X(-0.095), -0.175, -0.092], u, w, n, d: 0.08, cell: atlas.cells.trim, atlasSize: atlas.size, shape: [0.026, 0.08] });
  // Yokes (ILLUSTRATIVE shape): a shaft from the panel and a ram's-horn grip, left and right of the centre.
  for (const yc of [-0.30, 0.30]) {
    const tube = (a, b, r) => { const ring = (p) => Array.from({ length: 8 }, (_, k) => [p[0], p[1] + r * Math.cos(k * Math.PI / 4), p[2] + r * Math.sin(k * Math.PI / 4)]); g.strip(ring(a), ring(b), 4); };
    tube([0.60, yc, 0.20], [0.42, yc, 0.20], 0.012);
    const grip = []; for (let k = 0; k <= 10; k++) { const a = Math.PI * (0.15 + 0.7 * k / 10); grip.push([0.42, yc - 0.12 * Math.cos(a), 0.20 - 0.07 * Math.sin(a)]); }
    for (let k = 0; k < 10; k++) { const a = grip[k], b = grip[k + 1], r = 0.014; const ring = (p) => Array.from({ length: 6 }, (_, j) => [p[0] + r * Math.cos(j * Math.PI / 3), p[1], p[2] + r * Math.sin(j * Math.PI / 3)]); g.strip(ring(a), ring(b), 4); }
  }
  return { id: "c172", atlas, cells: ids.map(([id]) => ({ id, ...atlas.cells[id] })), geometry: g, flood: [1.0, 0.82, 0.6], cabin: [0.35, 0.3, 0.11, 1] };
}

/** The SR-71's forward cockpit: the centre instrument panel after Figure 1-12, scaled 0.6 mm per pixel of the scan
 * (1,160 px wide: 0.70 m), 0.72 m ahead of the eye with its top 0.16 m below it, leaning back 15 degrees (APPROXIMATE);
 * glareshield coaming over it; the right side panel (Figure 1-13) with the fuel quantity and centre-of-gravity
 * indicators; consoles either side. `eye`: the pilot's eye in body axes (bake/aircraft.py header). */
export function sr71Cockpit(eye) {
  const P = SR71FACES.SR71_PANEL;
  const atlas = packAtlas(P.map(([id, , , , size]) => ({ id, size })), 1024);
  const g = geometry();
  const tilt = 15 * Math.PI / 180, S = 0.0006;
  const fwd = [1, 0, 0], down = [0, 0, 1], right = [0, 1, 0];
  const wv = norm(addv(mul(down, Math.cos(tilt)), mul(fwd, -Math.sin(tilt))));       // down the panel
  const nrm = norm(cross(wv, right));                                                  // towards the pilot
  const origin = addv(eye, addv(mul(fwd, 0.72), mul(down, 0.16)));
  const at = (fx, fy, lift = 0) => addv(addv(origin, addv(mul(right, (fx - 750) * S), mul(wv, (fy - 330) * S))), mul(nrm, lift));
  // Panel outline (scan pixels), its face and a 4 cm return behind its edge.
  const outline = [[165, 1305], [165, 660], [300, 600], [440, 590], [440, 480], [560, 330], [860, 330], [1040, 560], [1330, 600], [1330, 1305]];
  g.fan(at(750, 900), outline.map(([x, y]) => at(x, y)), nrm, 0);
  for (let k = 0; k < outline.length; k++) {
    const a = outline[k], b = outline[(k + 1) % outline.length];
    g.quad(at(...a), at(...b), addv(at(...b), mul(nrm, -0.04)), addv(at(...a), mul(nrm, -0.04)), norm(cross(sub(at(...b), at(...a)), nrm)), 0);
  }
  // Glareshield coaming: from the panel's top edge forward and up to the windscreen's sill (ILLUSTRATIVE depth).
  const topEdge = [[165, 660], [300, 600], [440, 590], [440, 480], [560, 330], [860, 330], [1040, 560], [1330, 600]];
  for (let k = 0; k + 1 < topEdge.length; k++) {
    const a = at(...topEdge[k], 0.01), b = at(...topEdge[k + 1], 0.01);
    const lift = (p) => addv(p, addv(mul(fwd, 0.28), mul(down, -0.035)));
    g.quad(a, b, lift(b), lift(a), [0, 0, -1], 4);
  }
  // Instruments.
  for (const [id, fx, fy, dpx, , where] of P) {
    if (where === "side") continue;
    const shape = id === "tdi" ? [dpx * S * 0.95, dpx * S * 0.95] : "round";
    addInstrument(g, { c: at(fx, fy), u: right, w: wv, n: nrm, d: dpx * S, cell: atlas.cells[id], atlasSize: atlas.size, shape });
  }
  // Right side panel (Figure 1-13), angled 40 degrees inward beside the main panel: fuel quantity and CG.
  const sideA = at(1330, 640), sideB = at(1330, 1300);
  const inward = norm(addv(mul(right, -Math.sin(0.7)), mul(fwd, -Math.cos(0.7))));
  const along = norm(addv(mul(right, Math.cos(0.7)), mul(fwd, -Math.sin(0.7))));
  const sp = (s, t) => addv(addv(sideA, mul(along, s)), mul(sub(sideB, sideA), t));
  g.quad(sp(0, 0), sp(0.3, 0), sp(0.3, 1), sp(0, 1), inward, 0);
  addInstrument(g, { c: addv(sp(0.13, 0.25), mul(inward, 0.002)), u: along, w: norm(sub(sideB, sideA)), n: inward, d: 0.11, cell: atlas.cells.fuel, atlasSize: atlas.size });
  addInstrument(g, { c: addv(sp(0.11, 0.55), mul(inward, 0.002)), u: along, w: norm(sub(sideB, sideA)), n: inward, d: 0.075, cell: atlas.cells.cg, atlasSize: atlas.size });
  // Consoles left and right (Figure 1-13's sketch), at the sill line under the canopy rails (ILLUSTRATIVE).
  for (const sd of [-1, 1]) {
    const y0 = sd * 0.30, y1 = sd * 0.42, z = eye[2] + 0.42;
    g.quad([eye[0] + 0.55, y0, z], [eye[0] - 0.5, y0, z], [eye[0] - 0.5, y1, z - 0.08], [eye[0] + 0.55, y1, z - 0.08], [0, -sd * 0.3, -1], 0);
  }
  // Control stick (ILLUSTRATIVE): a column between the knees.
  const st = (p) => Array.from({ length: 8 }, (_, k) => [p[0] + 0.016 * Math.cos(k * Math.PI / 4), p[1] + 0.016 * Math.sin(k * Math.PI / 4), p[2]]);
  g.strip(st([eye[0] + 0.42, 0, eye[2] + 0.62]), st([eye[0] + 0.36, 0, eye[2] + 0.30]), 4);
  return { id: "sr71", atlas, cells: P.map(([id, , , , size]) => ({ id, ...atlas.cells[id] })), geometry: g, flood: [0.8, 0.32, 0.26], cabin: [0.22, 0.2, 0.022, 1], sets: [{ FACES: SR71FACES.FACES, LIVE: SR71FACES.LIVE, KEYS: SR71FACES.KEYS }] };
}

/** The cockpit renderer for a definition from c172Cockpit / sr71Cockpit. draw(f, model, vp, readings, palette). */
export function createCockpit(gl, def) {
  const prog = program(gl, VS, FS);
  const vao = gl.createVertexArray();
  gl.bindVertexArray(vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(def.geometry.v), gl.STATIC_DRAW);
  for (const [name, size, at] of [["a_pos", 3, 0], ["a_normal", 3, 12], ["a_uv", 2, 24], ["a_mat", 1, 32]]) {
    const loc = gl.getAttribLocation(prog.p, name);
    if (loc >= 0) { gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 36, at); }
  }
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(def.geometry.idx), gl.STATIC_DRAW);
  gl.bindVertexArray(null);
  const count = def.geometry.idx.length;
  // The atlas: sRGB so the faces' colours are linearised by the sampler.
  const [AW, AH] = def.atlas.size;
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  // A full mip chain, regenerated after each upload: a 256-pixel face shown at 60 to 120 pixels was minified 2-4x by a
  // single level, and its ticks and figures shimmered.
  const LEVELS = Math.floor(Math.log2(Math.max(AW, AH))) + 1;
  gl.texStorage2D(gl.TEXTURE_2D, LEVELS, gl.SRGB8_ALPHA8, AW, AH);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  const aniso = gl.getExtension("EXT_texture_filter_anisotropic");
  if (aniso) gl.texParameterf(gl.TEXTURE_2D, aniso.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(4, gl.getParameter(aniso.MAX_TEXTURE_MAX_ANISOTROPY_EXT)));
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.bindTexture(gl.TEXTURE_2D, null);
  const atlas = createInstrumentAtlas(def.cells, def.sets ?? []);
  const stats = { triangles: count / 3, drawCalls: 0, uploads: 0, uploadedCells: 0, textureBytes: Math.round(AW * AH * 4 * 4 / 3), vertexBytes: def.geometry.v.length * 4 + count * 2 };
  return {
    stats,
    /** Redraw changed instruments into the atlas and upload them; then draw the panel, faces and bezels, then glass. */
    draw(f, model, vp, readings, palette, night) {
      stats.drawCalls = 0; stats.uploadedCells = 0;
      if (readings) {
        const changed = atlas.draw(readings, palette);
        if (changed.length) {
          gl.bindTexture(gl.TEXTURE_2D, tex);
          gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
          for (const it of changed) gl.texSubImage2D(gl.TEXTURE_2D, 0, it.x, it.y, gl.RGBA, gl.UNSIGNED_BYTE, it.canvas);
          gl.generateMipmap(gl.TEXTURE_2D);
          const err = gl.getError(); if (err) console.warn("cockpit atlas upload: GL error " + err);
          stats.uploads++; stats.uploadedCells += changed.length;
        }
      }
      gl.useProgram(prog.p);
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.uniform1i(prog.uniforms.u_atlas, 0);
      gl.uniformMatrix4fv(prog.uniforms.u_model, false, model);
      gl.uniformMatrix4fv(prog.uniforms.u_vp, false, vp);
      const flood = 0.8 * night;
      gl.uniform4f(prog.uniforms.u_flood, def.flood[0] * flood, def.flood[1] * flood, def.flood[2] * flood, 0);
      gl.uniform4f(prog.uniforms.u_cabin, ...def.cabin);
      gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.depthMask(true); gl.disable(gl.CULL_FACE);
      gl.depthRange(0, 0.0005);
      gl.bindVertexArray(vao);
      // Opaque first, then the cover glass's reflection added over the faces.
      gl.disable(gl.BLEND);
      gl.drawElements(gl.TRIANGLES, count, gl.UNSIGNED_SHORT, 0);
      gl.uniform4f(prog.uniforms.u_flood, def.flood[0] * flood, def.flood[1] * flood, def.flood[2] * flood, 1);
      gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE); gl.depthMask(false);
      gl.drawElements(gl.TRIANGLES, count, gl.UNSIGNED_SHORT, 0);
      gl.disable(gl.BLEND); gl.depthMask(true);
      stats.drawCalls = 2;
      gl.bindVertexArray(null);
      gl.depthRange(0, 1);
    },
    atlasStats: () => atlas.stats,
  };
}
