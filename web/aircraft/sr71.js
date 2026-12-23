// The SR-71 as drawn: the baked model (bake/aircraft.py, gfx/model.js) with its moving parts (elevons, all-moving fins,
// spikes, gear and doors, drag chute), the physically based materials of gfx/pbr.js, markings painted procedurally in
// the fragment shader, the afterburner plumes with shock diamonds, and its shadow in the cascaded shadow maps.
//
// Paint and markings (ILLUSTRATIVE placement, after the USAF scheme of the late 1980s; no photograph copied): overall
// black radar-absorbing paint, a dark slightly glossy finish (albedo 0.025, roughness 0.45 with a thin, rough clear coat:
// CHOSEN to give the soft sheen seen in NASA photographs EC97-44295-84 and -100), panel lines, chordwise corrugations on
// the inboard wing, red no-step outlines on the upper wing, the serial 17972 in red on both fins, national insignia in
// white on the nacelles, bare titanium at the ejectors with heat tint, glazing by Fresnel. The SR-71A carried its serial
// in red on the fins (61-7972: the aircraft of the 6 March 1990 record flight, now at the Udvar-Hazy Center).
//
// What it reads (aircraft/sr71-state.js): Mach, afterburner, nozzle pressure ratio, spike position, gear and chute,
// controls from the vehicle object. Until the physics provides them, stubs (documented there).
import { program } from "../render.js";
import { COMMON_GLSL, FRAME_GLSL } from "../gfx/shading.js";
import { OCT_GLSL, uploadModel, chooseLevel, hingeMatrix, loadAircraftModel, PBR_GLSL, METAL_F0 } from "../gfx/model.js";
import { createCockpit, sr71Cockpit } from "./cockpit.js";
import { SR71_EYE_BODY } from "../camera.js";

const D = Math.PI / 180;
/** Control travel, CHOSEN (the flight manual's figures were not found): elevons 20 degrees either way in pitch and roll
 * combined, the all-moving fins 20 degrees. */
export const SR71_TRAVEL = { elevon: 20 * D, fin: 20 * D };

const VS = `#version 300 es
in vec3 a_pos; in vec2 a_oct; in float a_ao; in float a_mat; in float a_part;
${FRAME_GLSL}
${OCT_GLSL}
uniform vec3 u_centre; uniform vec3 u_half;
uniform mat4 u_model; uniform mat4 u_parts[16]; uniform mat4 u_vp;
out vec3 v_pos; out vec3 v_normal; out vec3 v_rest; out vec3 v_restN; out float v_ao; out float v_mat;
void main() {
  vec3 b = u_centre + a_pos * u_half, n = octDecode(a_oct);
  mat4 P = u_parts[int(a_part + 0.5)];
  v_rest = b; v_restN = n;
  vec3 bp = (P * vec4(b, 1.0)).xyz, bn = mat3(P) * n;
  v_pos = (u_model * vec4(bp, 1.0)).xyz; v_normal = mat3(u_model) * bn; v_ao = a_ao; v_mat = a_mat;
  gl_Position = u_vp * vec4(v_pos, 1.0);
}`;

const FS = `#version 300 es
precision highp float;
in vec3 v_pos; in vec3 v_normal; in vec3 v_rest; in vec3 v_restN; in float v_ao; in float v_mat;
// The airframe moves with the eye: last frame's occlusion is read at the fragment's own pixel (gfx/occlusion.js).
#define OCCLUSION_LOCKED 1
${COMMON_GLSL}
${PBR_GLSL}
uniform mat4 u_model;
uniform float u_cockpit;      // 1 when the eye is in the cockpit (the glazing is looked through)
uniform vec4 u_glow;          // afterburner 0..1 left, right; nozzle exit x (body); time
out vec4 o;
float hash(vec2 p) { return simHash(p); }
float vnoise(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y); }
// A line of width w (m) at distance d, antialiased by the footprint of d.
float aline(float d, float w) { float fw = max(fwidth(d), 1e-4); return 1.0 - smoothstep(w * 0.5 - fw, w * 0.5 + fw, abs(d)); }
// Seven-segment digit (ILLUSTRATIVE lettering), p in a 0.6 x 1.0 cell, stroke 0.14.
float seg(vec2 p, vec2 a, vec2 b) { vec2 pa = p - a, ba = b - a; float h = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0); return length(pa - ba * h); }
float digit(vec2 p, int n) {
  // segments a b c d e f g as bits of a mask
  int m = n == 0 ? 63 : n == 1 ? 6 : n == 2 ? 91 : n == 3 ? 79 : n == 4 ? 102 : n == 5 ? 109 : n == 6 ? 125 : n == 7 ? 7 : n == 8 ? 127 : 111;
  float d = 1e3;
  if ((m & 1) != 0) d = min(d, seg(p, vec2(0.08, 0.95), vec2(0.52, 0.95)));
  if ((m & 2) != 0) d = min(d, seg(p, vec2(0.55, 0.92), vec2(0.55, 0.53)));
  if ((m & 4) != 0) d = min(d, seg(p, vec2(0.55, 0.47), vec2(0.55, 0.08)));
  if ((m & 8) != 0) d = min(d, seg(p, vec2(0.08, 0.05), vec2(0.52, 0.05)));
  if ((m & 16) != 0) d = min(d, seg(p, vec2(0.05, 0.47), vec2(0.05, 0.08)));
  if ((m & 32) != 0) d = min(d, seg(p, vec2(0.05, 0.92), vec2(0.05, 0.53)));
  if ((m & 64) != 0) d = min(d, seg(p, vec2(0.08, 0.5), vec2(0.52, 0.5)));
  return d;
}
// Five-pointed star (Quilez's sdStar5), radius r.
float star5(vec2 p, float r, float rf) {
  const vec2 k1 = vec2(0.809016994375, -0.587785252292), k2 = vec2(-k1.x, k1.y);
  p.x = abs(p.x); p -= 2.0 * max(dot(k1, p), 0.0) * k1; p -= 2.0 * max(dot(k2, p), 0.0) * k2; p.x = abs(p.x); p.y -= r;
  vec2 ba = rf * vec2(-k1.y, k1.x) - vec2(0, 1); float h = clamp(dot(p, ba) / dot(ba, ba), 0.0, r);
  return length(p - ba * h) * sign(p.y * ba.x - p.x * ba.y);
}
void main() {
  vec3 n = normalize(v_normal);
  vec3 V = normalize(eyeT.xyz - v_pos);
  bool inside = !gl_FrontFacing;
  vec3 b = v_rest, bn = normalize(v_restN);
  int mat = int(v_mat + 0.5);
  Surface s = Surface(vec3(0.025), 0.0, 0.55, 0.2, 0.35, v_ao, vec3(0.0));
  bool glass = false;
  if (mat == 0) {
    // Black paint with wear and heat streaking (ILLUSTRATIVE), panel lines, markings.
    float w = vnoise(b.xy * vec2(0.6, 2.2)) * 0.6 + vnoise(b.xy * 7.0) * 0.4;
    s.albedo = vec3(0.022, 0.023, 0.026) * (0.8 + 0.5 * w);
    s.roughness = 0.52 + 0.16 * w;
    // Panel lines: frames every 1.2 m along the body and nacelles, a seam along each chine; slightly darker and rougher.
    float pl = max(aline(fract(b.x / 1.22 + 0.5) - 0.5, 0.005 / 1.22), aline(fract((b.y + 0.3) / 1.9 + 0.5) - 0.5, 0.004 / 1.9) * step(0.6, -bn.z));
    s.albedo *= 1.0 - 0.45 * pl; s.roughness += 0.2 * pl;
    // The inboard wing's chordwise corrugations (upper skin), as a ripple of the normal every 0.18 m (ILLUSTRATIVE).
    if (bn.z < -0.6 && abs(b.y) > 1.1 && abs(b.y) < 3.1 && b.x < -1.0 && b.x > -9.0) {
      float ph = b.y / 0.18 * 6.2832;
      n = normalize(n + mat3(u_model) * vec3(0.0, 0.03 * cos(ph), 0.0));
    }
    // Red no-step outlines on the upper wing beside the nacelles and over the inboard wing (ILLUSTRATIVE layout).
    if (bn.z < -0.5) {
      float ay = abs(b.y);
      float d1 = max(abs(b.x + 4.5) - 3.6, abs(ay - 2.15) - 0.95);           // inboard wing panel outline
      float d2 = max(abs(b.x + 6.8) - 2.2, abs(ay - 5.6) - 0.35);            // outboard wing beside the nacelle
      float red = max(aline(d1, 0.05), aline(d2, 0.05));
      s.albedo = mix(s.albedo, vec3(0.32, 0.03, 0.02), red); s.roughness = mix(s.roughness, 0.5, red);
    }
    // Serial in red on the fins' outboard faces near the top.
    if (abs(b.y) > 3.2 && abs(b.y) < 4.6 && b.z < -2.4 && b.y * bn.y > 0.0) {
      // Read left to right from either side: nose to tail on the left fin, tail to nose on the right.
      vec2 q = vec2(b.y < 0.0 ? -7.4 - b.x : b.x + 9.08, -b.z - 2.75) / 0.42;   // cell units: 0.42 m tall digits
      float dmin = 1e3;
      for (int k = 0; k < 5; k++) { int dig = k == 0 ? 1 : k == 1 ? 7 : k == 2 ? 9 : k == 3 ? 7 : 2; dmin = min(dmin, digit(q - vec2(float(k) * 0.8, 0.0), dig)); }
      if (q.x > -0.1 && q.x < 4.0 && q.y > -0.1 && q.y < 1.1) {
        float red = 1.0 - smoothstep(0.07 - fwidth(dmin), 0.07 + fwidth(dmin), dmin);
        s.albedo = mix(s.albedo, vec3(0.36, 0.03, 0.02), red);
      }
    }
    // National insignia on the nacelles' outboard sides, aft (white star in a ring with bars, low contrast).
    if (abs(b.y) > 4.9 && b.y * bn.y > 0.5) {
      vec2 q = vec2(b.x - 1.5, -b.z - 0.15);
      float st = star5(q, 0.34, 0.45), ring = abs(length(q) - 0.36) - 0.012;
      float bar = max(abs(q.y) - 0.09, abs(abs(q.x) - 0.62) - 0.24);
      float ins = min(min(st, ring), max(bar, -(length(q) - 0.38)));
      float white = 1.0 - smoothstep(-fwidth(ins), fwidth(ins), ins);
      s.albedo = mix(s.albedo, vec3(0.55), white * 0.85);
    }
    // Canopy glazing: the V windscreen (two flat panes) and the side panels of the pilot's canopy, the RSO's side
    // windows; frames left painted (APPROXIMATE outlines from EC91-0365-7 and Figure 1-13's sketch).
    float zc = -b.z;
    // Windscreen: stations 5.15 to 5.75 (body x 14.85 to 14.25), a centre post between its two flat panes; the
    // canopy behind it to station 7.6 (x 12.4) with no centre frame; frames along the sill and across at the joint.
    if (b.x < 14.85 && b.x > 12.4 && zc > 0.36) {
      bool frame = (b.x > 14.2 && abs(b.y) < 0.035) || abs(b.x - 14.22) < 0.035 || abs(b.x - 12.45) < 0.05 || zc < 0.42;
      if (!frame) glass = true;
    }
    if (b.x < 11.9 && b.x > 11.3 && zc > 0.42 && abs(b.y) > 0.22) glass = true;     // the RSO's side windows
  } else if (mat == 1) {
    // Titanium: measured F0 (gfx/pbr.js), heat tint towards the exit: straw, then blue temper colours (ILLUSTRATIVE).
    float t = clamp((-9.9 - b.x) / 1.0 + 0.5, 0.0, 1.0);
    vec3 tint = mix(vec3(${METAL_F0.titanium.join(", ")}), mix(vec3(0.55, 0.42, 0.25), vec3(0.28, 0.30, 0.48), t), 0.55 * t);
    s.albedo = tint * (0.85 + 0.3 * vnoise(b.yz * 9.0 + b.x * 3.0)); s.metallic = 1.0; s.roughness = 0.38; s.clearCoat = 0.0;
  } else if (mat == 2) { glass = true; }
  else if (mat == 3) { s.albedo = vec3(0.03); s.roughness = 0.85; s.clearCoat = 0.0; }
  else if (mat == 4) { s.albedo = vec3(${METAL_F0.aluminium.join(", ")}) * 0.8; s.metallic = 1.0; s.roughness = 0.42; s.clearCoat = 0.0; }
  else if (mat == 5) {
    // The nozzle's inner wall and the afterburner's flame holder: dark, glowing with the afterburner.
    s.albedo = vec3(0.04); s.roughness = 0.7; s.clearCoat = 0.0;
    float ab = b.y < 0.0 ? u_glow.x : u_glow.y;
    s.emission = ab * vec3(1.0, 0.55, 0.22) * 9000.0;
  } else if (mat == 6) { s.albedo = vec3(0.55, 0.38, 0.22); s.roughness = 0.9; s.clearCoat = 0.0; }
  else if (mat == 7) { s.albedo = vec3(0.05); s.roughness = 0.8; s.clearCoat = 0.0; }
  else { s.albedo = vec3(${METAL_F0.iron.join(", ")}) * 0.8; s.metallic = 1.0; s.roughness = 0.3; s.clearCoat = 0.0; }
  if (inside) {
    if (glass) discard;
    n = -n; s.clearCoat = 0.0;
    if (mat != 6) s.albedo = vec3(0.04);          // the cabin's lining; the chute's fabric is the same both sides
  }
  vec2 vis = terrainShadow(v_pos);
  float cs = cloudShadow(v_pos, sunDir.xyz);
  if (glass) {
    // Glazing over a dark cockpit: the environment reflected by Fresnel (Schlick, n = 1.5), a little of the cabin through it.
    vec3 R = reflect(-V, n);
    float F = 0.04 + 0.96 * pow(1.0 - max(dot(n, V), 0.0), 5.0);
    vec3 L = pbrEnvironment(R, 0.05) * F + vec3(0.004) * exposure();
    L += sunE.rgb * exposure() * vis.x * cs * pbrD(max(dot(n, normalize(sunDir.xyz + V)), 0.0), 0.05) * 0.25 * F * step(0.0, dot(n, sunDir.xyz));
    o = finish(applyAerial(L, v_pos), 1.0);
    return;
  }
  // Screen-space occlusion (gfx/occlusion.js): ambient visibility on the sky's light, contact shadows on the beams.
  vec2 occ = sceneOcclusion(v_pos);
  vis *= contactVis(occ);
  s.ao = min(s.ao, multiBounce(occ.x, dot(s.albedo, vec3(0.2126, 0.7152, 0.0722))));
  vec3 skyL = skyHere(v_pos);
  vec3 skyDiffuse = skyL * (0.5 + 0.5 * n.y) + (sunE.rgb * max(sunDir.y, 0.0) * cs + moonE.rgb * max(moonDir.y, 0.0) + skyL) * skyE.w * (0.5 - 0.5 * n.y);
  vec3 L = pbrLight(s, n, V, sunDir.xyz, sunE.rgb * vis.x * cs) + pbrLight(s, n, V, moonDir.xyz, moonE.rgb * vis.y);
  L = L * exposure() + pbrAmbient(s, n, V, skyDiffuse);
  if (inside && mat != 6) L *= 0.3;
  L += s.emission * exposure();
  o = finish(applyAerial(L, v_pos), 1.0);
}`;

const SHADOW_FS = `#version 300 es
precision mediump float;
void main() {}`;

// The afterburner plume: a cylinder around the jet's axis drawn with additive blending; each fragment integrates the
// emission along its view ray through the cylinder (8 steps), with the shock cells of aircraft/sr71-state.js `plume`.
// Colours and luminance ILLUSTRATIVE (a JP-7 afterburner flame: an orange core, pink-white diamonds), about 1,500 cd/m2.
const PLUME_VS = `#version 300 es
in vec3 a_cyl;            // x along the jet 0..1, y z on the unit circle
${FRAME_GLSL}
uniform mat4 u_model; uniform mat4 u_vp; uniform vec4 u_jet;   // nozzle exit (body x, y, z), radius
uniform vec4 u_shape;     // length, spacing, cells, brightness
out vec3 v_pos;
void main() {
  float R = u_jet.w * 1.6;
  vec3 b = vec3(u_jet.x - a_cyl.x * u_shape.x, u_jet.y + a_cyl.y * R, u_jet.z + a_cyl.z * R);
  v_pos = (u_model * vec4(b, 1.0)).xyz;
  gl_Position = u_vp * vec4(v_pos, 1.0);
}`;
const PLUME_FS = `#version 300 es
precision highp float;
in vec3 v_pos;
${COMMON_GLSL}
uniform mat4 u_model; uniform vec4 u_jet; uniform vec4 u_shape;
uniform vec3 u_origin; uniform vec3 u_axis;   // nozzle exit in the scene, unit jet direction (aft)
out vec4 o;
void main() {
  vec3 E = eyeT.xyz, dir = normalize(v_pos - E);
  float R = u_jet.w * 1.6, Lj = u_shape.x;
  // Ray-cylinder entry and exit (infinite cylinder about the axis, clipped to 0..Lj along it).
  vec3 oc = E - u_origin;
  vec3 dp = dir - u_axis * dot(dir, u_axis), op = oc - u_axis * dot(oc, u_axis);
  float a = dot(dp, dp), bq = 2.0 * dot(dp, op), c = dot(op, op) - R * R, disc = bq * bq - 4.0 * a * c;
  if (disc <= 0.0 || a < 1e-8) discard;
  float t0 = max((-bq - sqrt(disc)) / (2.0 * a), 0.0), t1 = (-bq + sqrt(disc)) / (2.0 * a);
  if (t1 <= t0) discard;
  vec3 sum = vec3(0.0);
  float dt = (t1 - t0) / 10.0;
  for (int k = 0; k < 10; k++) {
    vec3 p = E + dir * (t0 + (float(k) + 0.5) * dt) - u_origin;
    float x = dot(p, u_axis);
    if (x < 0.0 || x > Lj) continue;
    // The visible flame narrows downstream (the hot core); radius in nozzle radii.
    float rc = 0.85 * (1.0 - 0.55 * x / Lj);
    float r = length(p - u_axis * x) / u_jet.w / rc;
    float fade = 1.0 - smoothstep(0.45 * Lj, Lj, x);
    float core = exp(-r * r * 3.0) * fade;
    // Shock diamonds: bright where the cells' expansions meet the axis, every \`spacing\` metres.
    float cellsLen = u_shape.y * u_shape.z, dia = 0.0;
    if (u_shape.y > 0.0 && x < cellsLen) { float ph = fract(x / u_shape.y); dia = exp(-pow((ph - 0.6) / 0.07, 2.0)) * exp(-r * r * 7.0) * (1.0 - x / cellsLen * 0.5); }
    vec3 flame = vec3(1.0, 0.40, 0.15) * core * 0.12 + vec3(1.0, 0.66, 0.76) * dia * 1.3;
    sum += flame * dt;
  }
  dt *= 1.0;
  vec3 L = sum / R * u_shape.w * 1500.0 * exposure();
  vec4 a2 = aerial(v_pos);
  o = vec4(min(L * a2.a, vec3(60000.0)), 0.0);
}`;

/** The SR-71 renderer: draw(f), drawLate(f) (plumes), drawShadow(f, cascade), inspect(). Loads its model on creation. */
export function createSr71(gl, base = "aircraft/") {
  const prog = program(gl, VS, FS), shadowProg = program(gl, VS, SHADOW_FS), plumeProg = program(gl, PLUME_VS, PLUME_FS);
  const state = { ready: false, error: null, level: -1, triangles: 0, drawCalls: 0, plumes: 0, bytes: 0, gear: 1, chute: 0, sr: null, lastSeconds: null };
  let model = null, gpu = null, header = null, signs = {}, cockpit = null;
  loadAircraftModel(base, "sr71").then(({ model: m }) => {
    model = m; header = m.header;
    gpu = uploadModel(gl, m, [prog, shadowProg]);
    state.bytes = gpu.bytes; state.ready = true;
    // Hinge senses: which way a positive angle moves each part's trailing edge (so controls read the same way).
    const probe = (name, pt) => {
      const h = header.hinges[name], out = new Float32Array(16);
      hingeMatrix(out, 0, h.point, h.axis, 0.1);
      return [0, 1, 2].map((i) => out[i] * pt[0] + out[4 + i] * pt[1] + out[8 + i] * pt[2] + out[12 + i] - pt[i]);
    };
    for (const n of ["elevonLO", "elevonLI", "elevonRI", "elevonRO"]) { const h = header.hinges[n]; signs[n] = probe(n, [h.point[0] - 1, h.point[1], h.point[2]])[2] > 0 ? 1 : -1; }
    for (const n of ["finL", "finR"]) { const h = header.hinges[n]; signs[n] = probe(n, [h.point[0] - 2, h.point[1], h.point[2] - 1])[1] > 0 ? 1 : -1; }
  }).catch((err) => { state.error = String(err); console.warn("SR-71 model: " + err); });
  // The plume's cylinder: 24 around, 2 along (the fragment shader does the shape).
  const cyl = [], cidx = [];
  for (const x of [0, 1]) for (let k = 0; k < 24; k++) cyl.push(x, Math.cos(2 * Math.PI * k / 24), Math.sin(2 * Math.PI * k / 24));
  for (let k = 0; k < 24; k++) { const a = k, b2 = (k + 1) % 24; cidx.push(a, b2, 24 + a, b2, 24 + b2, 24 + a); }
  for (let k = 1; k < 23; k++) cidx.push(0, k + 1, k, 24, 24 + k, 24 + k + 1);
  const pvao = gl.createVertexArray();
  gl.bindVertexArray(pvao);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(cyl), gl.STATIC_DRAW);
  const ploc = gl.getAttribLocation(plumeProg.p, "a_cyl"); gl.enableVertexAttribArray(ploc); gl.vertexAttribPointer(ploc, 3, gl.FLOAT, false, 12, 0);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(cidx), gl.STATIC_DRAW);
  gl.bindVertexArray(null);

  const modelM = new Float32Array(16), parts = new Float32Array(16 * 16), vp = new Float32Array(16);
  const gl3 = (v) => [v[1], -v[2], -v[0]];
  /** Model matrix from the vehicle's body camera: the model's origin is the point the core reports as the eye, less where that point is on the model (camera.js). */
  function pose(veh) {
    const bd = veh.body, fwd = gl3(bd.fwd), right = gl3(bd.right), down = gl3(bd.down), eye = gl3(bd.eye), e = SR71_EYE_BODY;
    const cg = [0, 1, 2].map((i) => eye[i] - (fwd[i] * e[0] + right[i] * e[1] + down[i] * e[2]));
    modelM.set([...fwd, 0, ...right, 0, ...down, 0, ...cg, 1]);
  }
  function partTransforms(veh, sr) {
    for (let k = 0; k < 16; k++) hingeMatrix(parts, k, [0, 0, 0], [0, 1, 0], 0);
    const H = header.hinges, idx = (n) => header.parts.indexOf(n), clamp = (x) => Math.max(-1, Math.min(1, x ?? 0));
    const pitch = clamp(veh.pitch), roll = clamp(veh.roll), yaw = clamp(veh.yaw);
    // Elevons: stick back raises the trailing edges together; right stick raises the right ones, lowers the left.
    const el = (side) => Math.max(-1, Math.min(1, -pitch + side * -roll)) * SR71_TRAVEL.elevon;
    for (const [n, side] of [["elevonLO", -1], ["elevonLI", -1], ["elevonRI", 1], ["elevonRO", 1]]) hingeMatrix(parts, idx(n), H[n].point, H[n].axis, signs[n] * el(side));
    for (const n of ["finL", "finR"]) hingeMatrix(parts, idx(n), H[n].point, H[n].axis, signs[n] * yaw * SR71_TRAVEL.fin);
    for (const [n, e] of [["spikeL", sr.left], ["spikeR", sr.right]]) hingeMatrix(parts, idx(n), [0, 0, 0], [0, 1, 0], 0, [-e.spike * 0.0254, 0, 0]);
    // Gear: the nose leg swings forward into its bay, the main legs inboard; doors open while the gear is out.
    const up = 1 - state.gear, ease = up * up * (3 - 2 * up);
    hingeMatrix(parts, idx("noseGear"), H.noseGear.point, H.noseGear.axis, ease * Math.PI / 2);
    hingeMatrix(parts, idx("mainGearL"), H.mainGearL.point, H.mainGearL.axis, -ease * Math.PI / 2);
    hingeMatrix(parts, idx("mainGearR"), H.mainGearR.point, H.mainGearR.axis, ease * Math.PI / 2);
    const door = Math.min(1, state.gear * 3);    // the doors open first and close last
    hingeMatrix(parts, idx("mainDoorL"), H.mainDoorL.point, H.mainDoorL.axis, door * Math.PI / 2 * 0.98);
    hingeMatrix(parts, idx("mainDoorR"), H.mainDoorR.point, H.mainDoorR.axis, -door * Math.PI / 2 * 0.98);
    hingeMatrix(parts, idx("noseDoors"), H.noseDoors.point, [0, 1, 0], 0, null, state.gear > 0.02 ? 0 : 1);
    // Chute: grows from its compartment as it inflates; hidden when stowed.
    const c = state.chute;
    hingeMatrix(parts, idx("chute"), H.chute.point, [0, 0, 1], c > 0.001 ? 0.02 * Math.sin(veh.seconds ?? 0) : 0, null, c > 0.001 ? c : 0);
  }
  function cockpitVP(f) {
    const [l, r, b, t] = f.tan, near = 0.05, far = 80;
    const P = new Float32Array(16);
    P[0] = 2 / (r - l); P[5] = 2 / (t - b); P[8] = (r + l) / (r - l); P[9] = (t + b) / (t - b);
    P[10] = -(far + near) / (far - near); P[11] = -1; P[14] = -2 * far * near / (far - near);
    const R = f.right, U = f.up, F = f.fwd, E = f.eye, Vw = new Float32Array(16);
    Vw[0] = R[0]; Vw[1] = U[0]; Vw[2] = -F[0]; Vw[4] = R[1]; Vw[5] = U[1]; Vw[6] = -F[1]; Vw[8] = R[2]; Vw[9] = U[2]; Vw[10] = -F[2];
    Vw[12] = -(R[0] * E[0] + R[1] * E[1] + R[2] * E[2]); Vw[13] = -(U[0] * E[0] + U[1] * E[1] + U[2] * E[2]); Vw[14] = F[0] * E[0] + F[1] * E[1] + F[2] * E[2]; Vw[15] = 1;
    for (let c = 0; c < 4; c++) for (let rr = 0; rr < 4; rr++) vp[c * 4 + rr] = P[rr] * Vw[c * 4] + P[4 + rr] * Vw[c * 4 + 1] + P[8 + rr] * Vw[c * 4 + 2] + P[12 + rr] * Vw[c * 4 + 3];
    return vp;
  }
  // Outside views (chase, tower) draw the airframe as an object in the world. Only the cockpit view uses the interior projection.
  const inCockpit = (f) => f.vehicle.view === "cockpit";
  function prepare(f) {
    const veh = f.vehicle, sr = readSr71(veh.snapshot ?? null, veh.stub ?? {});
    const dt = state.lastSeconds === null ? 0 : Math.max(0, Math.min(0.5, f.seconds - state.lastSeconds));
    state.lastSeconds = f.seconds;
    state.gear = dt === 0 ? sr.gear : animateTowards(state.gear, sr.gear >= 0.5 ? 1 : 0, dt, 8);
    state.chute = dt === 0 ? (sr.chute >= 0.5 && sr.chute < 1.5 ? 1 : 0) : animateTowards(state.chute, sr.chute >= 0.5 && sr.chute < 1.5 ? 1 : 0, dt, 2);
    state.sr = sr;
    return sr;
  }
  return {
    /** The planes of the cockpit's projection (cockpitVP), drawn in the front depth range; null from outside. */
    frontPlanes: (f) => (inCockpit(f) ? [0.05, 80] : null),
    ready: () => state.ready,
    header: () => header,
    inspect: () => ({ aircraft: "sr71", ready: state.ready, error: state.error, level: state.level, triangles: state.triangles, drawCalls: state.drawCalls,
      plumes: state.plumes, gpuBytes: state.bytes, cockpit: cockpit ? { ...cockpit.stats, atlas: cockpit.atlasStats() } : null, gear: state.gear, chute: state.chute, sources: state.sr?.source ?? null,
      sillY: state.sillY ?? null, thresholdY: state.thresholdY ?? null, worldFraction: state.worldFraction ?? 1, drawn: state.level >= 0, view: state.view }),
    draw(f) {
      state.level = -1; state.drawCalls = 0; state.triangles = 0; state.worldFraction = 1;
      const veh = f.vehicle;
      if (!state.ready || !veh?.body || veh.view === "eye") return;
      const sr = prepare(f);
      pose(veh); partTransforms(veh, sr);
      const cock = inCockpit(f);
      const dist = Math.hypot(f.eye[0] - modelM[12], f.eye[1] - modelM[13], f.eye[2] - modelM[14]);
      const level = cock ? 0 : chooseLevel(32.7, dist, 1 / Math.max(f.pixel, 1e-6), gpu.vaos.length);
      gl.useProgram(prog.p);
      gl.uniform3fv(prog.uniforms.u_centre, header.centre); gl.uniform3fv(prog.uniforms.u_half, header.half);
      gl.uniformMatrix4fv(prog.uniforms.u_model, false, modelM);
      gl.uniformMatrix4fv(prog.uniforms["u_parts[0]"], false, parts);
      gl.uniformMatrix4fv(prog.uniforms.u_vp, false, cock ? cockpitVP(f) : f.viewProj);
      gl.uniform1f(prog.uniforms.u_cockpit, cock ? 1 : 0);
      gl.uniform4f(prog.uniforms.u_glow, sr.left.afterburner, sr.right.afterburner, header.nozzles[0][0], f.seconds);
      gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.depthMask(true); gl.disable(gl.BLEND); gl.disable(gl.CULL_FACE);
      if (cock) gl.depthRange(0, 0.0005);
      gl.bindVertexArray(gpu.vaos[level].vao);
      gl.drawElements(gl.TRIANGLES, gpu.vaos[level].count, gl.UNSIGNED_SHORT, 0);
      gl.bindVertexArray(null); gl.depthRange(0, 1);
      state.level = level; state.triangles = gpu.vaos[level].triangles; state.drawCalls = 1; state.view = veh.view;
      if (cock) {
        // The glareshield's sill on the centreline as for the Cessna (checks: the runway stands above it on final).
        const ndcY = (m, p) => { const w = m[3] * p[0] + m[7] * p[1] + m[11] * p[2] + m[15]; return (m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13]) / w; };
        const e = header.eye_body, sb = [e[0] + 0.72 + 0.28, 0, e[2] + 0.16 - 0.035];
        const sill = [0, 1, 2].map((i) => modelM[12 + i] + modelM[i] * sb[0] + modelM[4 + i] * sb[1] + modelM[8 + i] * sb[2]);
        state.sillY = ndcY(vp, sill); state.thresholdY = ndcY(f.viewProj, [0, 0, 0]);
        state.worldFraction = Math.min(1, Math.max(0, (1 - state.sillY) / 2));
      } else { state.sillY = null; state.thresholdY = null; }
      if (cock && veh.view === "cockpit" && veh.panel3d !== false) {
        cockpit ??= createCockpit(gl, sr71Cockpit(header.eye_body));
        const v = veh.readings ? cockpitReadings(veh.snapshot, veh.readings, sr, f.date) : null;
        cockpit.draw(f, modelM, vp, v, veh.palette ?? "day", 1 - (f.light?.day ?? 1));
        state.drawCalls += cockpit.stats.drawCalls;
      }
    },
    drawLate(f) {
      state.plumes = 0;
      const veh = f.vehicle, sr = state.sr;
      if (!state.ready || !veh?.body || !sr) return;
      const cock = inCockpit(f);
      if (cock && veh.view === "cockpit") { /* the plumes are behind the pilot: not seen from the cockpit */ return; }
      gl.useProgram(plumeProg.p);
      gl.uniformMatrix4fv(plumeProg.uniforms.u_model, false, modelM);
      gl.uniformMatrix4fv(plumeProg.uniforms.u_vp, false, f.viewProj);
      gl.enable(gl.DEPTH_TEST); gl.depthMask(false); gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE); gl.disable(gl.CULL_FACE);
      gl.bindVertexArray(pvao);
      for (const [k, e] of [[0, sr.left], [1, sr.right]]) {
        if (e.afterburner < 0.02) continue;
        const pl = plume(e.npr, e.afterburner, 2 * header.nozzle_radius, sr.sigma);
        const nz = header.nozzles[k];
        gl.uniform4f(plumeProg.uniforms.u_jet, nz[0], nz[1], nz[2], header.nozzle_radius);
        gl.uniform4f(plumeProg.uniforms.u_shape, pl.length, pl.spacing, pl.cells, pl.brightness);
        const origin = [0, 1, 2].map((i) => modelM[12 + i] + modelM[i] * nz[0] + modelM[4 + i] * nz[1] + modelM[8 + i] * nz[2]);
        gl.uniform3fv(plumeProg.uniforms.u_origin, origin);
        gl.uniform3f(plumeProg.uniforms.u_axis, -modelM[0], -modelM[1], -modelM[2]);
        gl.drawElements(gl.TRIANGLES, 24 * 6 + 22 * 6, gl.UNSIGNED_SHORT, 0);
        state.plumes++;
      }
      gl.bindVertexArray(null); gl.depthMask(true); gl.disable(gl.BLEND);
    },
    drawShadow(f, cascade) {
      const veh = f.vehicle;
      if (!state.ready || !veh?.body) return 0;
      const sr = state.sr ?? prepare(f);
      pose(veh); partTransforms(veh, sr);
      const level = Math.min(1, gpu.vaos.length - 1);
      gl.useProgram(shadowProg.p);
      gl.uniform3fv(shadowProg.uniforms.u_centre, header.centre); gl.uniform3fv(shadowProg.uniforms.u_half, header.half);
      gl.uniformMatrix4fv(shadowProg.uniforms.u_model, false, modelM);
      gl.uniformMatrix4fv(shadowProg.uniforms["u_parts[0]"], false, parts);
      gl.uniformMatrix4fv(shadowProg.uniforms.u_vp, false, cascade.viewProj);
      gl.bindVertexArray(gpu.vaos[level].vao);
      gl.drawElements(gl.TRIANGLES, gpu.vaos[level].count, gl.UNSIGNED_SHORT, 0);
      gl.bindVertexArray(null);
      return 1;
    },
    lamp: () => null,
  };
}

// ==== The state interface (what the visuals and instruments read) ============================================
// What the SR-71's visuals and instruments read from a snapshot: a documented interface of field NAMES, each with
// aliases and a safe fallback, so this file works before the SR-71 physics ("sr71" branch) adds its fields and keeps
// working after. Pure; tested in test/aircraft.test.mjs.
//
// Every value says where it came from: "snapshot" (a field of that name exists), "derived" (computed here from fields
// the core already has, by the cited relation) or "stub" (a CHOSEN stand-in until the core provides it).

/**
 * The interface: our name -> the snapshot names tried in order. Units: Mach; knots (KEAS); degrees Celsius; pounds;
 * per cent of the mean aerodynamic chord; RPM; 0..1 fractions; inches of spike travel aft of fully forward; nozzle pressure
 * ratio (total over ambient); per engine, left then right.
 */
export const SR71_FIELDS = {
  mach: ["mach", "mach_number"],
  keas: ["keas", "equivalent_airspeed_kt"],
  cit: ["cit", "compressor_inlet_temperature"],
  fuel: ["fuel", "fuel_lb", "fuel_quantity"],
  cg: ["cg", "cg_mac", "centre_of_gravity_mac"],
  gear: ["gear", "gear_position"],
  chute: ["chute", "drag_chute"],
  rpm_left: ["rpm_left", "engine_rpm_left"], rpm_right: ["rpm_right", "engine_rpm_right"],
  egt_left: ["egt_left"], egt_right: ["egt_right"],
  nozzle_left: ["nozzle_left", "nozzle_position_left"], nozzle_right: ["nozzle_right", "nozzle_position_right"],
  afterburner_left: ["afterburner_left", "ab_left"], afterburner_right: ["afterburner_right", "ab_right"],
  spike_left: ["spike_left", "spike_position_left"], spike_right: ["spike_right", "spike_position_right"],
  bypass_left: ["forward_bypass_left", "bypass_left"], bypass_right: ["forward_bypass_right", "bypass_right"],
  npr_left: ["npr_left"], npr_right: ["npr_right"],
  fuel_flow_left: ["fuel_flow_left"], fuel_flow_right: ["fuel_flow_right"],
  unstart_left: ["unstart_left"], unstart_right: ["unstart_right"],
};

const KT = 0.514444, G = 9.80665;
/** ISA temperature (K) and density ratio at geopotential height h (m), troposphere and lower stratosphere (ICAO Doc 7488). */
export function isa(h) {
  const T = h < 11000 ? 288.15 - 0.0065 * h : 216.65;
  const p = h < 11000 ? (T / 288.15) ** 5.25588 : 0.22336 * Math.exp(-(h - 11000) * G / (287.053 * 216.65));
  return { T, p, sigma: p * 288.15 / T };
}

/**
 * Read the SR-71 state from snapshot `s` with `stub` overrides ({ afterburner, gear, chute }, for development until the
 * physics lands). Returns the values and `source` per name.
 */
export function readSr71(s, stub = {}) {
  const source = {};
  const get = (name, fallback, how = "stub") => {
    for (const alias of SR71_FIELDS[name] ?? [name]) if (s && Number.isFinite(s[alias])) { source[name] = "snapshot"; return s[alias]; }
    if (stub[name] !== undefined) { source[name] = "stub"; return stub[name]; }
    source[name] = how; return fallback;
  };
  const h = s?.altitude ?? s?.altitude_msl ?? 0, atm = isa(h);
  const a = Math.sqrt(1.4 * 287.053 * atm.T);
  // Mach from true airspeed and the ISA speed of sound; KEAS = TAS sqrt(sigma) (Anderson, Introduction to Flight, 3.12).
  const tas = s?.true_airspeed ?? 0;
  const mach = get("mach", tas / a, "derived");
  const keas = get("keas", tas * Math.sqrt(atm.sigma) / KT, "derived");
  // Compressor inlet temperature: the stagnation temperature T (1 + 0.2 M^2) (adiabatic, gamma 1.4).
  const cit = get("cit", atm.T * (1 + 0.2 * mach * mach) - 273.15, "derived");
  const throttle = s?.throttle ?? 0;
  const ab = Math.max(0, Math.min(1, (throttle - 0.85) / 0.15));
  const engine = (side) => {
    const spikeIn = Math.max(0, Math.min(26, (mach - 1.6) * 16.25));     // flight manual, section I "Spikes": fixed forward to Mach 1.6, then aft about 1-5/8 in per 0.1 Mach, about 26 in in all
    const abSide = stub.afterburner ?? ab;
    const npr = get("npr_" + side, (1 + 2.2 * Math.min(1, Math.max(throttle, abSide))) * (1 + 0.2 * mach * mach) ** 3.5, "stub");
    return {
      rpm: get("rpm_" + side, 3975 + 3325 * Math.min(1, throttle / 0.85)),   // stub: idle about 4,000, military 7,300 (CHOSEN)
      egt: get("egt_" + side, 400 + 420 * Math.min(1, throttle / 0.85)),
      nozzle: get("nozzle_" + side, ab > 0 ? 0.6 + 0.4 * ab : 0.3),
      afterburner: get("afterburner_" + side, stub.afterburner ?? ab),
      spike: get("spike_" + side, spikeIn, "derived"),
      bypass: get("bypass_" + side, Math.max(0, Math.min(1, (mach - 1.4) / 1.8))),
      npr: Math.min(npr, 40),
      fuelFlow: get("fuel_flow_" + side, 4000 + 8000 * Math.min(1, throttle / 0.85) + 26000 * ab),
      unstart: get("unstart_" + side, 0),
    };
  };
  const onGround = (s?.contacts ?? 1) > 0;
  const agl = s?.agl ?? 0;
  return {
    mach, keas, cit, throttle,
    fuel: get("fuel", 65000), cg: get("cg", 19.5),
    gear: get("gear", onGround || agl < 150 ? 1 : 0),
    chute: get("chute", 0),
    left: engine("left"), right: engine("right"), altitude: h, sigma: atm.sigma, source,
  };
}

/** What the cockpit's instruments show (sr71-faces.js): the panel model's readings and what only the SR-71 has. */
export function cockpitReadings(snapshot, readings, sr, date) {
  const s = snapshot ?? {}, atm = isa(s.altitude ?? 0);
  return { ...readings, sr, aoa: (s.alpha ?? 0) * 180 / Math.PI, g: -(s.specific_force_z ?? -9.80665) / 9.80665,
    clock: (date?.getTime?.() ?? 0) / 1000 % 86400, cip: atm.p * 14.696 * (1 + 0.2 * sr.mach * sr.mach) ** 3.5 };
}

/**
 * The afterburner plume's shock cells from the nozzle pressure ratio. The fully expanded jet Mach number from the
 * isentropic relation M_j = sqrt(2 / (g - 1) (NPR^((g - 1) / g) - 1)), g = 1.3 for the hot exhaust; the shock-cell spacing
 * by Prandtl and Pack: L = 1.306 D_j sqrt(M_j^2 - 1) (Pack 1950, "A note on Prandtl's formula for the wave-length of a
 * supersonic gas jet"; Tam, Jackson and Seiner 1985 give the same leading term). D_j is taken as the exit diameter
 * (CHOSEN: the exit is near the fully expanded size at take-off). No diamonds when the jet is subsonic (M_j <= 1).
 * Visible cells: 5 at full afterburner (CHOSEN), and the plume's brightness falls with ambient density (ILLUSTRATIVE).
 */
export function plume(npr, afterburner, exitDiameter, sigma = 1) {
  const g = 1.3;
  const mj = npr > 1 ? Math.sqrt(2 / (g - 1) * (npr ** ((g - 1) / g) - 1)) : 0;
  const spacing = mj > 1 ? 1.306 * exitDiameter * Math.sqrt(mj * mj - 1) : 0;
  const cells = mj > 1 ? 2 + 3 * afterburner : 0;
  const length = Math.max(exitDiameter * (1.5 + 4 * afterburner), cells * spacing * 1.3);
  return { mj, spacing, cells, length, brightness: afterburner * Math.min(1, Math.sqrt(sigma) * 1.2) };
}

/**
 * Gear, doors and chute as fractions of their travel for the frame, from the commanded state with a fixed travel time
 * (CHOSEN 8 s for the gear, 2 s for the chute's inflation), advanced by `dt`. Pure: returns the new state.
 */
export function animateTowards(current, target, dt, seconds) {
  const step = dt / seconds;
  return target > current ? Math.min(target, current + step) : Math.max(target, current - step);
}

export { FACES, LIVE, KEYS, SR71_PANEL } from "./sr71-faces.js";
