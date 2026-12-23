// The SR-71 as drawn: the baked model (bake/aircraft.py, gfx/model.js) with its moving parts (elevons, all-moving fins,
// spikes, gear and doors, drag chute), the physically based materials of gfx/pbr.js, markings painted procedurally in
// the fragment shader, the afterburner plumes with shock diamonds, and its shadow in the cascaded shadow maps.
//
// The airframe is 61-7976 as photographs of it measure: the WebGPU renderer's model (lab/hero/aircraft/sr71/), thinned
// (bake/sr71-mesh.mjs, bake/aircraft.py). Its paint and markings, with their places, are sr71-marks.js's, which both renderers draw
// from: black paint, a dark slightly glossy finish (albedo 0.025, roughness 0.45 with a thin, rough clear coat: CHOSEN to give the
// soft sheen seen in NASA photographs EC97-44295-84 and -100), the walkway's red line, the serial on the rudders, the louvres, the
// wing's beads. The colours and the wear are ILLUSTRATIVE.
//
// What it reads (aircraft/sr71-state.js): Mach, afterburner, nozzle pressure ratio, spike position, gear and chute,
// controls from the vehicle object. Until the physics provides them, stubs (documented there).
import { program } from "../render.js";
import { COMMON_GLSL, FRAME_GLSL } from "../gfx/shading.js";
import { OCT_GLSL, uploadModel, chooseLevel, hingeMatrix, loadAircraftModel, PBR_GLSL, METAL_F0 } from "../gfx/model.js";
import { createCockpit, sr71Cockpit } from "./cockpit.js";
import { SR71_EYE_BODY, SR71_PILOT, FRAMING } from "../camera.js";
import { PLACE, DOORS, VENTS, EJECTOR, BARREL, HANG } from "./sr71-marks.js";

const D = Math.PI / 180;
/** Control travel, CHOSEN (the flight manual's figures were not found): elevons 20 degrees either way in pitch and roll
 * combined, the all-moving fins 20 degrees. */
export const SR71_TRAVEL = { elevon: 20 * D, fin: 20 * D };

const g = (v) => { const t = Number(v).toFixed(5); return t.includes(".") ? t : t + ".0"; };
const v2 = (a) => `vec2(${a.map(g).join(", ")})`, v4 = (a) => `vec4(${a.map(g).join(", ")})`, v3 = (a) => `vec3(${a.map(g).join(", ")})`;
// Arc lengths round the barrel, from angles up from outboard.
const arc = (deg) => deg * D * BARREL.r;
/** The marks and seams of sr71-marks.js as GLSL: st = (station, height, half-breadth signed), sn its normal, footprints from fwidth. */
const MARKS_GLSL = `
const vec2 WALK[${PLACE.walk.length}] = vec2[${PLACE.walk.length}](${PLACE.walk.map(v2).join(", ")});
${PLACE.seams.map((q, n) => `const vec2 SEAM${n}[${q.length}] = vec2[${q.length}](${q.map(v2).join(", ")});`).join("\n")}
float segd(vec2 q, vec2 a, vec2 b) { vec2 e = b - a; return length(q - a - e * clamp(dot(q - a, e) / dot(e, e), 0.0, 1.0)); }
// How much of a pixel of footprint fw a box (x0, x1, y0, y1) covers; and a line of half-width w at distance d.
float boxc(vec2 q, vec4 b, float fw) { vec2 c = clamp(min(q - b.xz, b.yw - q) / fw + 0.5, 0.0, 1.0); return c.x * c.y; }
float lined(float d, float w, float fw) { return clamp((w - d) / fw + 0.5, 0.0, 1.0) * min(1.0, 2.0 * w / fw); }
// x: red paint; y: yellow; z: a dark seam; w: a dark opening.
vec4 marks(vec3 st, vec3 sn, float fw) {
  float s = st.x, h = st.y, az = abs(st.z), ob = st.z < 0.0 ? -sn.z : sn.z;
  vec4 m = vec4(0.0);
  if (s > ${g(PLACE.serial.s[0] - 0.02)} && s < ${g(PLACE.serial.s[1] + 0.02)} && h > ${g(PLACE.serial.h[0] - 0.02)} && h < ${g(PLACE.serial.h[1] + 0.02)} && ob > 0.5) {
    // The serial reads nose to tail on the left rudder, tail to nose on the right.
    vec2 q = vec2(st.z < 0.0 ? s - ${g(PLACE.serial.s[0])} : ${g(PLACE.serial.s[1])} - s, h - ${g(PLACE.serial.h[0])}) / ${g(PLACE.serial.h[1] - PLACE.serial.h[0])};
    float d = 1e3; const float P = ${g((PLACE.serial.s[1] - PLACE.serial.s[0]) / (PLACE.serial.h[1] - PLACE.serial.h[0]) / 4.85)};
    ${[...PLACE.serial.text].map((c, k) => `d = min(d, digit(q - vec2(${k}.0 * P, 0.0), ${c}));`).join(" ")}
    m.x = lined(d * ${g(PLACE.serial.h[1] - PLACE.serial.h[0])}, 0.0125, fw);
  }
  bool barrel = s > ${g(EJECTOR.seam - 10.5)} && s < ${g(EJECTOR.exit)} && abs(length(vec2(h - ${g(BARREL.h)}, az - ${g(BARREL.z)})) - ${g(BARREL.r)}) < 0.16;
  if (barrel) {
    float a = atan(h - ${g(BARREL.h)}, az - ${g(BARREL.z)}); a += a < ${g(-Math.PI / 2)} ? 6.2831853 : 0.0;
    vec2 q = vec2(s, a * ${g(BARREL.r)});
    if (s < 21.4) { ${VENTS.flatMap(({ s, at }) => s.flatMap(([a, b]) => at.map(([c, d]) => `m.w = max(m.w, boxc(q, ${v4([a, b, arc(c), arc(d)])}, fw));`))).join(" ")} }
    float r = min(min(abs(s - ${g(DOORS.s[0])}), abs(s - ${g(DOORS.s[1])})), min(abs(s - ${g(EJECTOR.seam)}), abs(s - ${g(EJECTOR.exit - 0.07)})));
    if (s > ${g(EJECTOR.seam)}) r = min(r, abs(fract(a / 0.5235988 + 0.5) - 0.5) * 0.5235988 * ${g(BARREL.r)});
    m.z = lined(r, 0.0015, fw);
  }
  if (sn.y > 0.05 && !barrel && h < 1.6) {
    if (s < 2.0) m.x = lined(abs(max(abs(s - ${g((PLACE.nose.s[0] + PLACE.nose.s[1]) / 2)}) - ${g((PLACE.nose.s[1] - PLACE.nose.s[0]) / 2)}, az - ${g(PLACE.nose.z)})), 0.004, fw);
    else if (s < 5.4 && st.z < 0.0) {
      // The rescue arrow's outline, pointing forward (its letters are drawn by the WebGPU renderer).
      vec2 q = vec2(s - ${g(PLACE.rescue.s[0])}, abs(az - ${g((PLACE.rescue.z[0] + PLACE.rescue.z[1]) / 2)}));
      const float HW = ${g(0.42 * (PLACE.rescue.z[1] - PLACE.rescue.z[0]))}, LN = ${g(PLACE.rescue.s[1] - PLACE.rescue.s[0])};
      float d = min(segd(q, vec2(0.012, 0.0), vec2(0.13 * LN, HW)), min(segd(q, vec2(0.13 * LN, HW), vec2(0.98 * LN, HW)), segd(q, vec2(0.98 * LN, HW), vec2(0.98 * LN, 0.0))));
      m.x = lined(d, 0.005, fw);
    } else if (s < 6.05 && st.z > 0.0) {
      // The framed warning and the ejection seats' triangle.
      vec2 q = vec2(s, az), c = ${v2([(PLACE.warning.s[0] + PLACE.warning.s[1]) / 2, (PLACE.warning.z[0] + PLACE.warning.z[1]) / 2])}, w = abs(q - c) - ${v2([0.46 * (PLACE.warning.s[1] - PLACE.warning.s[0]), 0.44 * (PLACE.warning.z[1] - PLACE.warning.z[0])])};
      float d = min(abs(max(w.x, w.y)) + 0.008, min(segd(q, ${v2(PLACE.triangle[0])}, ${v2(PLACE.triangle[1])}), min(segd(q, ${v2(PLACE.triangle[1])}, ${v2(PLACE.triangle[2])}), segd(q, ${v2(PLACE.triangle[2])}, ${v2(PLACE.triangle[0])}))));
      m.x = lined(d, 0.011, fw);
    } else if (s < 6.0) m.y = clamp((${g(PLACE.disc.r)} - length(vec2(s, st.z) - ${v2([PLACE.disc.s, PLACE.disc.z])})) / fw + 0.5, 0.0, 1.0);
    else if (az < 0.3 && s < ${g(PLACE.receptacle.s[1] + 0.1)}) {
      m.x = boxc(vec2(s, az), ${v4([...PLACE.receptacle.s, ...PLACE.receptacle.z])}, fw);
      m.z = lined(abs(max(abs(s - ${g((PLACE.receptacle.door[0] + PLACE.receptacle.door[1]) / 2)}) - ${g((PLACE.receptacle.door[1] - PLACE.receptacle.door[0]) / 2)}, az - ${g(PLACE.receptacle.door[2])})), 0.002, fw);
    } else if (s > WALK[0].x && s < 28.6 && az > 0.9) {
      if (az < 1.8) {
        float d = 1e3;
        for (int k = 0; k < ${PLACE.walk.length - 1}; k++) if (s > WALK[k].x - 0.1 && s < WALK[k + 1].x + 0.1) d = min(d, segd(vec2(s, az), WALK[k], WALK[k + 1]));
        m.x = lined(d, s < ${g(PLACE.thin)} ? 0.010 : 0.025, fw);
      } else if (az < 4.0) m.x = boxc(vec2(s, az), ${v4([...PLACE.root.s, PLACE.root.z - 0.025, PLACE.root.z + 0.025])}, fw) * step(0.8, sn.y);
      else m.x = boxc(vec2(s, az), ${v4([PLACE.cross.s - 0.02, PLACE.cross.s + 0.02, ...PLACE.cross.z])}, fw);
    }
  }
  if (az < 1.0 && sn.y > 0.05) {
    ${PLACE.seams.map((q, n) => `for (int k = 0; k < ${q.length - 1}; k++) if (s >= SEAM${n}[k].x && s < SEAM${n}[k + 1].x) m.z = max(m.z, lined(abs(az - mix(SEAM${n}[k].y, SEAM${n}[k + 1].y, (s - SEAM${n}[k].x) / (SEAM${n}[k + 1].x - SEAM${n}[k].x))), 0.0015, fw));`).join("\n    ")}
  }
  return m;
}`;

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
// Seven-segment digit (ILLUSTRATIVE lettering at the measured height and spacing), p in a 0.6 x 1.0 cell.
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
${MARKS_GLSL}
void main() {
  vec3 n = normalize(v_normal);
  vec3 V = normalize(eyeT.xyz - v_pos);
  bool inside = !gl_FrontFacing;
  vec3 b = v_rest, bn = normalize(v_restN);
  int mat = int(v_mat + 0.5);
  // The stations' frame (sr71-marks.js HANG): s aft of the nose joint, height, half-breadth; the normal (aft, up, right).
  vec2 hx = vec2(b.x, -b.z - ${g(HANG.dy)});
  vec3 st = vec3(${g(HANG.s0)} - (${g(HANG.c)} * hx.x - ${g(HANG.sn)} * hx.y), ${g(HANG.sn)} * hx.x + ${g(HANG.c)} * hx.y, b.y);
  vec3 sn = vec3(-(${g(HANG.c)} * bn.x + ${g(HANG.sn)} * bn.z), ${g(HANG.sn)} * bn.x - ${g(HANG.c)} * bn.z, bn.y);
  float fw = max(max(length(dFdx(b)), length(dFdy(b))) * 0.7, 1e-4);
  Surface s = Surface(vec3(0.025), 0.0, 0.55, 0.2, 0.35, v_ao, vec3(0.0));
  bool glass = false;
  if (mat == 0) {
    // Black paint, all but one shade over a soft mottle [measured: no patchwork shows on 61-7976].
    float w = vnoise(b.xy * vec2(0.6, 1.1)) * 0.6 + vnoise(b.xy * 3.0) * 0.4;
    s.albedo = vec3(0.024, 0.0245, 0.026) * (0.92 + 0.16 * w);
    s.roughness = 0.52 + 0.08 * w;
    // The wing's chordwise beads on their measured pitch, outboard of the body and clear of the nacelles, as a ripple of the normal.
    float az = abs(st.z), le = 12.06 + az * 1.8248, te = 30.70 - az * 0.2373;
    float wing = step(1.15, az) * step(0.98, abs(az - ${g(BARREL.z)})) * step(az, 8.2) * step(le + 0.55, st.x) * step(st.x, te - 0.05) * step(0.6, abs(sn.y));
    float fade = clamp(1.5 - fw * 3.0 / ${g(PLACE.beads)}, 0.0, 1.0);
    n = normalize(n + mat3(u_model) * vec3(0.0, 0.045 * wing * fade * sin(st.z / ${g(PLACE.beads)} * 6.2831853), 0.0));
    vec4 m = marks(st, sn, fw);
    s.albedo *= (1.0 - 0.6 * m.z) * (1.0 - 0.72 * m.w); s.roughness += 0.2 * max(m.z, m.w); s.ao *= 1.0 - 0.45 * m.w;
    s.albedo = mix(s.albedo, ${v3(PLACE.yellow)}, m.y);
    s.albedo = mix(s.albedo, ${v3(PLACE.red)}, m.x); s.roughness = mix(s.roughness, 0.55, max(m.x, m.y));
  } else if (mat == 1) {
    // Titanium: measured F0 (gfx/pbr.js), heat tint towards the exit: straw, then blue temper colours (ILLUSTRATIVE).
    float t = clamp(st.x - ${g(EJECTOR.exit - 1)}, 0.0, 1.0);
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
    // Gear: the nose leg swings forward into its bay, the main legs inboard. Nothing of them is drawn behind shut doors.
    const out = state.gear > 0.02 ? 1 : 0;
    const up = 1 - state.gear, ease = up * up * (3 - 2 * up);
    hingeMatrix(parts, idx("noseGear"), H.noseGear.point, H.noseGear.axis, ease * Math.PI / 2, null, out);
    hingeMatrix(parts, idx("mainGearL"), H.mainGearL.point, H.mainGearL.axis, -ease * Math.PI / 2, null, out);
    hingeMatrix(parts, idx("mainGearR"), H.mainGearR.point, H.mainGearR.axis, ease * Math.PI / 2, null, out);
    // The bays' doors are drawn shut (over the wells) or open (with the wells), as in the WebGPU renderer.
    hingeMatrix(parts, idx("gearUp"), [0, 0, 0], [0, 1, 0], 0, null, 1 - out);
    hingeMatrix(parts, idx("gearDown"), [0, 0, 0], [0, 1, 0], 0, null, out);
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
        // The hood's edge on the centreline, as the Cessna's sill (checks: the runway stands above it on final).
        const ndcY = (m, p) => { const w = m[3] * p[0] + m[7] * p[1] + m[11] * p[2] + m[15]; return (m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13]) / w; };
        const e = SR71_PILOT, sb = [e[0] + 1, 0, e[2] + FRAMING.sr71.sillTan];
        const sill = [0, 1, 2].map((i) => modelM[12 + i] + modelM[i] * sb[0] + modelM[4 + i] * sb[1] + modelM[8 + i] * sb[2]);
        state.sillY = ndcY(vp, sill); state.thresholdY = ndcY(f.viewProj, [0, 0, 0]);
        state.worldFraction = Math.min(1, Math.max(0, (1 - state.sillY) / 2));
      } else { state.sillY = null; state.thresholdY = null; }
      if (cock && veh.view === "cockpit" && veh.panel3d !== false) {
        cockpit ??= createCockpit(gl, sr71Cockpit(SR71_PILOT));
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
