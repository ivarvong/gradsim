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
import { C172_PANEL, PANEL_AXES, panelX } from "./panel-layout.js";
import { addC172Interior, bezelSegments, occludedInstruments } from "./c172-interior.js";
import { NAV_FACE } from "../nav.js";
import * as SR71FACES from "./sr71.js";
import { PLANES, PLATES, CONSOLES, SOLIDS, CENTRE } from "./sr71-976.js";
import { PANEL_976 } from "./sr71-faces.js";
import { SR71_TILT } from "../camera.js";

const VS = `#version 300 es
in vec3 a_pos; in vec3 a_normal; in vec2 a_uv; in float a_mat;
${FRAME_GLSL}
uniform mat4 u_model; uniform mat4 u_vp;
uniform vec4 u_ctrl;   // pitch, roll (-1..1), throttle, mixture (0..1)
uniform vec4 u_ctrl2;  // trim (-1..1), flaps (0..1 across the four detents), fuel selector (0..3)
uniform vec4 u_yoke;   // pivot x, pivot z, left y, right y (panel-layout.js CONTROLS)
out vec3 v_pos; out vec3 v_normal; out vec2 v_uv; out float v_mat; out vec3 v_body;
// The mesh is built at rest. Material ids 4 and 6..10 are the Cessna's controls (addC172Cabin).
void pose(inout vec3 p, inout vec3 nr) {
  int part = int(a_mat + 0.5);
  if (part == 4) {
    vec3 piv = vec3(u_yoke.x, p.y < 0.0 ? u_yoke.z : u_yoke.w, u_yoke.y);
    vec3 q = p - piv;
    float ap = -u_ctrl.x * 0.18, cp = cos(ap), sp = sin(ap);
    q.xz = mat2(cp, -sp, sp, cp) * q.xz;
    nr.xz = mat2(cp, -sp, sp, cp) * nr.xz;
    float ar = u_ctrl.y * 0.45, cr = cos(ar), sr = sin(ar);
    q.yz = mat2(cr, sr, -sr, cr) * q.yz;
    nr.yz = mat2(cr, sr, -sr, cr) * nr.yz;
    p = piv + q;
  } else if (part == 6 || part == 7) {
    float lever = part == 6 ? u_ctrl.z : u_ctrl.w;
    p.z -= (lever - 0.5) * 0.020;
  } else if (part == 8) {
    vec2 c = vec2(-0.28, 0.07);
    vec2 q = p.yz - c; float a = u_ctrl2.x * 0.9, ca = cos(a), sa = sin(a);
    p.yz = c + mat2(ca, -sa, sa, ca) * q;
  } else if (part == 9) {
    vec3 base = vec3(u_yoke.x, 0.16, 0.082);
    vec3 q = p - base; float a = u_ctrl2.y * 0.55, ca = cos(a), sa = sin(a);
    q.xz = mat2(ca, sa, -sa, ca) * q.xz;
    p = base + q;
  } else if (part == 10) {
    vec2 c = vec2(-0.30, 0.10);
    vec2 q = p.yz - c; float a = u_ctrl2.z * 0.40, ca = cos(a), sa = sin(a);
    p.yz = c + mat2(ca, -sa, sa, ca) * q;
  }
}
void main() {
  vec3 p = a_pos, nr = a_normal;
  pose(p, nr);
  v_body = p; v_pos = (u_model * vec4(p, 1.0)).xyz; v_normal = mat3(u_model) * nr; v_uv = a_uv; v_mat = a_mat;
  gl_Position = u_vp * vec4(v_pos, 1.0);
}`;
const FS = `#version 300 es
precision highp float;
in vec3 v_pos; in vec3 v_normal; in vec2 v_uv; in float v_mat; in vec3 v_body;
// The airframe moves with the eye: last frame's occlusion is read at the fragment's own pixel (gfx/occlusion.js).
#define OCCLUSION_LOCKED 1
${COMMON_GLSL}
${PBR_GLSL}
${CABIN_GLSL}
uniform sampler2D u_atlas;
uniform vec4 u_flood;        // night flood colour (rgb) x illuminance (lux) on the panel; w: 1 to draw only cover glass
uniform vec4 u_cabin;        // share of the sky's light reaching the panel, of the Sun's beam, panel albedo, crinkle on
uniform vec4 u_yoke;         // pivot x, pivot z, left y, right y (the shaft uses it; the horn is black)
float segRay(vec3 p, vec3 d, vec3 a, vec3 b) {
  vec3 ab = b - a, pa = p - a;
  float ab2 = max(dot(ab, ab), 1e-6), d2 = max(dot(d, d), 1e-6), dab = dot(d, ab);
  float t = (dab * dot(pa, ab) - ab2 * dot(pa, d)) / max(d2 * ab2 - dab * dab, 1e-6);
  float s = clamp((dot(pa, ab) + max(t, 0.0) * dab) / ab2, 0.0, 1.0);
  return length(p + d * max(t, 0.0) - (a + ab * s));
}
out vec4 o;
// Value noise from the page hash. Continuous, so dFdx of it is a normal instead of a block.
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = simHash(i), b = simHash(i + vec2(1.0, 0.0)), c = simHash(i + vec2(0.0, 1.0)), d = simHash(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}
// The plane of the surface, so the grain follows the panel, the glareshield and the sidewalls alike.
vec2 surfUv(vec3 p, vec3 nrm) {
  vec3 a = abs(nrm);
  return a.x > a.y && a.x > a.z ? p.yz : a.y > a.z ? p.xz : p.xy;
}
float crinkle(vec2 p) {
  float n = vnoise(p);
  vec2 w = vec2(vnoise(p + 4.2), vnoise(p + 8.7));
  return vnoise(p * 2.6 + w * 0.85) * 0.55 + n * 0.45;
}
// Leather pores: distance to the nearest jittered cell centre.
float pores(vec2 p) {
  vec2 i = floor(p);
  float m = 1.0;
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    vec2 c = i + vec2(float(x), float(y));
    vec2 o = vec2(simHash(c + 1.7), simHash(c + 9.2));
    m = min(m, length(p - c - o));
  }
  return m;
}
float sdSeg(vec2 p, vec2 a, vec2 b) {
  vec2 pa = p - a, ba = b - a;
  float h = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-5), 0.0, 1.0);
  return length(pa - ba * h);
}
float glyph(int id, vec2 p) {
  if (id == 0) return min(sdSeg(p, vec2(-0.30, -0.46), vec2(-0.30, 0.46)), min(sdSeg(p, vec2(-0.30, 0.46), vec2(0.32, -0.46)), sdSeg(p, vec2(0.32, -0.46), vec2(0.32, 0.46))));
  if (id == 1) return min(sdSeg(p, vec2(-0.32, -0.46), vec2(0.0, 0.46)), min(sdSeg(p, vec2(0.0, 0.46), vec2(0.32, -0.46)), sdSeg(p, vec2(-0.16, -0.02), vec2(0.16, -0.02))));
  if (id == 2) return min(sdSeg(p, vec2(-0.30, 0.46), vec2(0.0, -0.46)), sdSeg(p, vec2(0.0, -0.46), vec2(0.30, 0.46)));
  if (id == 3) return min(sdSeg(p, vec2(-0.16, 0.46), vec2(0.22, 0.46)), min(sdSeg(p, vec2(-0.16, -0.46), vec2(0.22, -0.46)), min(sdSeg(p, vec2(-0.28, 0.46), vec2(-0.28, -0.46)), sdSeg(p, vec2(0.22, 0.30), vec2(0.22, -0.30)))));
  if (id == 4) return abs(length(p * vec2(1.15, 0.85)) - 0.34);
  if (id == 6) return min(min(sdSeg(p, vec2(-0.28, 0.46), vec2(-0.28, -0.46)), sdSeg(p, vec2(-0.28, 0.46), vec2(0.20, 0.46))), min(sdSeg(p, vec2(-0.28, -0.46), vec2(0.12, -0.46)), sdSeg(p, vec2(0.20, 0.46), vec2(0.20, 0.02))));
  if (id == 7) return min(sdSeg(p, vec2(-0.26, -0.46), vec2(-0.26, 0.46)), min(sdSeg(p, vec2(-0.26, 0.46), vec2(0.24, 0.46)), sdSeg(p, vec2(-0.26, 0.02), vec2(0.16, 0.02))));
  return min(sdSeg(p, vec2(-0.32, -0.46), vec2(-0.32, 0.46)), min(sdSeg(p, vec2(-0.32, 0.46), vec2(0.0, -0.08)), min(sdSeg(p, vec2(0.0, -0.08), vec2(0.32, 0.46)), sdSeg(p, vec2(0.32, 0.46), vec2(0.32, -0.46)))));
}
// Three letters across a screen. ids: 0 N, 1 A, 2 V, 3 C, 4 O, 5 M, 6 D, 7 F.
float word(vec2 uv, int a, int b, int c) {
  vec2 s = vec2(5.2, 2.4);
  float d = glyph(a, (uv - vec2(0.22, 0.58)) * s);
  d = min(d, glyph(b, (uv - vec2(0.50, 0.58)) * s));
  d = min(d, glyph(c, (uv - vec2(0.78, 0.58)) * s));
  return d;
}
void main() {
  vec3 n = normalize(v_normal);
  if (!gl_FrontFacing) n = -n;
  vec3 V = normalize(eyeT.xyz - v_pos);
  int mat = int(v_mat + 0.5);
  if ((u_flood.w > 0.5) != (mat == 3)) discard;      // pass 1: everything but the cover glass; pass 2: the glass only
  if (mat == 3) {
    // Glass. Schlick, n = 1.5, reflecting the sky along the reflected view. The windscreen sheet is only that
    // reflection, kept faint. Gauge glass adds a little dust and a sun glint. Both are additive, so you look through.
    vec3 R = reflect(-V, n);
    float F = 0.04 + 0.96 * pow(1.0 - max(dot(n, V), 0.0), 5.0);
    vec3 sky = R.y > -0.02 ? skyLookup(R) : vec3(dot(skyE.rgb, vec3(0.2126, 0.7152, 0.0722)) * 0.10 / M_PI) * exposure();
    bool screen = (v_body.z < -0.20 && v_body.x > 0.72) || abs(v_body.y) > 0.42;
    vec3 L = sky * F * (screen ? 0.42 : 0.55);
    if (!screen) {
      // A reflection band across the gauge glass, and the bezel's contact reads as a darker ring outside the glass.
      float band = exp(-pow((v_body.z + 0.055) / 0.012, 2.0)) + 0.65 * exp(-pow((v_body.z - 0.012) / 0.010, 2.0));
      L += sky * band * 0.28;
      float glint = pow(max(dot(normalize(R), sunDir.xyz), 0.0), 64.0);
      vec2 gp = v_body.yz;
      float dust = smoothstep(0.72, 0.94, vnoise(gp * 70.0)) * smoothstep(0.55, 0.9, vnoise(gp * 14.0 + 3.0));
      float lane = abs(fract(gp.y * 46.0 + vnoise(gp * 9.0) * 1.4) - 0.5);
      float scratch = smoothstep(0.018, 0.0, lane) * step(0.78, simHash(vec2(floor(gp.y * 46.0), 2.3)));
      L += sunE.rgb * exposure() * glint * F * 1.15;
      L += vec3(0.02) * dust * exposure();
      L += sunE.rgb * exposure() * scratch * F * 0.35;
      L *= 1.0 - dust * 0.18;
    }
    o = vec4(min(L, vec3(60000.0)), 0.0);
    return;
  }
  vec3 nGeo = n;
  // Sidewalls and the glareshield are lofts. Shade them with the section's curvature so a coarse triangle is not a facet.
  {
    vec3 bn0 = normalize(transpose(mat3(u_model)) * nGeo);
    float side = smoothstep(0.26, 0.44, abs(v_body.y));
    if (side > 0.0 && mat != 1) {
      vec2 rad = v_body.yz - vec2(0.0, -0.02);
      vec3 radial = normalize(vec3(bn0.x * 0.16, rad));
      if (dot(radial, bn0) < 0.0) radial = -radial;
      bn0 = normalize(mix(bn0, radial, side * 0.92));
    }
    if (mat == 11 && v_body.z < -0.05) {
      // The shelf is a coarse loft, so shade it as one up-facing surface. The lip is a swept round: where its
      // geometric normal rolls toward the pilot, keep that normal so the thickness reads.
      vec3 shelf = normalize(vec3(0.03, 0.18 * v_body.y, -1.0));
      float upFacing = smoothstep(-0.05, 0.55, -bn0.z);
      bn0 = normalize(mix(bn0, shelf, 0.82 * upFacing));
    }
    n = normalize(mat3(u_model) * bn0);
    nGeo = n;
  }
  vec3 albedo; float rough = 0.85, metal = 0.0, glow = 0.0;
  vec3 lamp = vec3(1.0);
  float wear = cabinWear(v_body);
  vec2 su = surfUv(v_body, nGeo);
  bool c172 = u_cabin.z > 0.06;
  if (mat == 1) {
    // One mip sharper than the pixel footprint, so a tick stays a line. fwidth of the atlas uv is that footprint;
    // the chosen level is still filtered, which is the antialiasing.
    vec2 fw = fwidth(v_uv);
    float px = max(length(fw * vec2(textureSize(u_atlas, 0))), 1e-4);
    float lod = max(log2(px) - 0.45, 0.0);
    albedo = textureLod(u_atlas, v_uv, lod).rgb * 0.92;
    rough = 0.55;
  } else if (mat == 2) { albedo = vec3(0.010, 0.010, 0.011); rough = 0.42; metal = c172 ? 0.15 : 0.84; }
  else if (mat == 4) {
    float sideY = v_body.y < 0.05 ? u_yoke.z : u_yoke.w;
    float radial = length(vec2(v_body.y - sideY, v_body.z - u_yoke.y));
    // The shaft is the part back toward the panel. The wheel, further forward, stays black.
    bool shaft = c172 && radial < 0.014 && v_body.x > u_yoke.x - 0.096;
    float grain = vnoise(su * 48.0);
    albedo = shaft ? vec3(0.62, 0.63, 0.64) : vec3(0.018, 0.018, 0.019) * (0.90 + 0.12 * grain);
    rough = shaft ? 0.18 : 0.48;
    metal = shaft ? 1.0 : 0.0;
  } else if (mat == 5) {
    float cloth = vnoise(su * vec2(36.0, 28.0));
    float fine = vnoise(su * vec2(140.0, 110.0));
    bool ceiling = v_body.z < -0.42;
    vec3 fabric = ceiling ? vec3(0.50, 0.45, 0.38) : vec3(0.42, 0.37, 0.31);
    float shade = smoothstep(0.18, 0.52, abs(v_body.y)) * 0.40 + smoothstep(0.25, 0.85, v_body.x) * 0.30;
    albedo = (c172 ? fabric : vec3(0.055)) * (0.86 + 0.16 * cloth) * (0.94 + 0.08 * fine) * (1.0 - (c172 ? shade : 0.0));
    rough = c172 ? 0.88 : 0.92;
  } else if (mat == 6) { albedo = vec3(0.012, 0.012, 0.013); rough = 0.45; }
  else if (mat == 7) { albedo = vec3(0.42, 0.040, 0.034); rough = 0.42; }
  else if (mat == 8) {
    float knurl = 0.5 + 0.5 * sin(atan(v_body.y + 0.28, v_body.z - 0.07) * 26.0);
    albedo = vec3(0.030, 0.030, 0.032) * (0.70 + 0.45 * knurl);
    rough = 0.38;
  } else if (mat == 9 || mat == 10) { albedo = vec3(0.028, 0.028, 0.030); rough = 0.46; }
  else if (mat == 11) {
    float pore = pores(su * vec2(38.0, 30.0));
    float grain = vnoise(su * vec2(90.0, 70.0));
    float fine = vnoise(su * vec2(240.0, 190.0) + 4.0);
    float pit = smoothstep(0.16, 0.34, pore);
    bool seat = v_body.z > 0.02;
    // Glareshield: dark matte charcoal, crinkle. Seats: darker grey vinyl. Not the panel's grey.
    vec3 base = seat ? vec3(0.045, 0.044, 0.042) : vec3(0.040, 0.040, 0.038);
    albedo = base * (0.82 + 0.20 * grain) * (0.94 + 0.08 * fine) * (1.0 - 0.22 * pit);
    float seam = exp(-pow((v_body.x - 0.70) / 0.0035, 2.0));
    albedo *= 1.0 - 0.45 * seam * (seat ? 0.0 : 1.0);
    rough = seat ? 0.62 : mix(0.78, 0.92, pit);
  } else if (mat == 12) { albedo = vec3(0.72, 0.71, 0.66); rough = 0.16; metal = 1.0; }
  else if (mat == 15) {
    // Clock face. uv is centred; 12 o'clock is -y (up the panel, which is -z).
    vec2 uv = v_uv - 0.5;
    float d = length(uv);
    float ang = atan(uv.x, -uv.y);
    float sector = abs(fract(ang * 1.909859 + 0.5) - 0.5);
    float tick = (1.0 - smoothstep(0.012, 0.04, sector)) * smoothstep(0.30, 0.40, d) * (1.0 - smoothstep(0.46, 0.49, d));
    float hand = 1.0 - smoothstep(0.018, 0.045, sdSeg(uv, vec2(0.0), vec2(0.0, -0.30)));
    hand = max(hand, 1.0 - smoothstep(0.014, 0.038, sdSeg(uv, vec2(0.0), vec2(0.22, 0.06))));
    float rim = smoothstep(0.42, 0.46, d) * (1.0 - smoothstep(0.49, 0.50, d));
    float face = 1.0 - smoothstep(0.48, 0.50, d);
    vec3 dial = mix(vec3(0.05, 0.048, 0.045), vec3(0.82, 0.80, 0.74), max(tick, hand));
    dial = mix(dial, vec3(0.72, 0.70, 0.64), rim);
    albedo = mix(vec3(0.02), dial, face);
    rough = 0.40;
  }
  else if (mat == 13) { albedo = vec3(0.008, 0.008, 0.009); rough = 0.72; }
  else if (mat == 14) {
    // A lit radio face. floor(v) picks the unit: 0 audio, 1 GPS, 2 transponder. Digits are SDF, not a texture.
    float unit = floor(v_uv.y);
    vec2 uv = vec2(fract(v_uv.x), fract(v_uv.y));
    bool onScreen = uv.x > 0.06 && uv.x < 0.72 && uv.y > 0.18 && uv.y < 0.84;
    lamp = unit < 0.5 ? vec3(0.25, 0.95, 0.40) : vec3(1.0, 0.28, 0.06);
    // Seven-segment faces, one pattern per unit: comm 121.50, nav 118.10, transponder 1200.
    int seq = unit < 0.5 ? 12150 : (unit < 1.5 ? 11810 : 1200);
    int place = 10000;
    float digits = 0.0;
    for (int i = 0; i < 5; i++) {
      int d = (seq / place) - (seq / place / 10) * 10;
      place /= 10;
      if (unit >= 1.5 && i == 0) continue;
      int g = d == 1 ? 6 : d == 2 ? 91 : d == 3 ? 79 : d == 4 ? 102 : d == 5 ? 109 : d == 6 ? 125 : d == 7 ? 7 : d == 8 ? 127 : d == 9 ? 111 : 63;
      vec2 p = (uv - vec2(0.16 + float(i) * 0.11, 0.52)) * vec2(10.0, -3.4);
      float col = 2.0;
      if ((g & 1) != 0) col = min(col, sdSeg(p, vec2(-0.26, 0.40), vec2(0.26, 0.40)));
      if ((g & 2) != 0) col = min(col, sdSeg(p, vec2(0.26, 0.02), vec2(0.26, 0.40)));
      if ((g & 4) != 0) col = min(col, sdSeg(p, vec2(0.26, -0.40), vec2(0.26, -0.02)));
      if ((g & 8) != 0) col = min(col, sdSeg(p, vec2(-0.26, -0.40), vec2(0.26, -0.40)));
      if ((g & 16) != 0) col = min(col, sdSeg(p, vec2(-0.26, -0.40), vec2(-0.26, -0.02)));
      if ((g & 32) != 0) col = min(col, sdSeg(p, vec2(-0.26, 0.02), vec2(-0.26, 0.40)));
      if ((g & 64) != 0) col = min(col, sdSeg(p, vec2(-0.26, 0.0), vec2(0.26, 0.0)));
      digits = max(digits, 1.0 - smoothstep(0.06, 0.14, col));
      if (i == 2 && unit < 1.5) {
        float dotd = length(p - vec2(0.55, -0.55));
        digits = max(digits, 1.0 - smoothstep(0.08, 0.16, dotd));
      }
    }
    float knob = 0.0;
    knob = max(knob, 1.0 - smoothstep(0.045, 0.07, length(uv - vec2(0.86, 0.40))));
    knob = max(knob, 1.0 - smoothstep(0.045, 0.07, length(uv - vec2(0.86, 0.68))));
    albedo = onScreen ? mix(vec3(0.004, 0.005, 0.006), lamp, digits) : vec3(0.015, 0.015, 0.016);
    albedo = mix(albedo, vec3(0.03, 0.03, 0.032), knob);
    rough = onScreen ? 0.22 : 0.5;
    glow = onScreen ? digits : 0.0;
  } else {
    // Instrument panel: flat medium-dark grey. The glareshield is a different, darker material.
    float c = crinkle(su * 28.0);
    float micro = vnoise(su * 120.0 + 2.0);
    // Posts and the header sit above the panel (z < -0.15). They are the dark frame, not the panel's grey.
    bool post = c172 && v_body.z < -0.15 && v_body.x > 0.70;
    vec3 paint = c172 ? (post ? vec3(0.010, 0.010, 0.011) : vec3(0.055, 0.056, 0.058)) : vec3(u_cabin.z);
    albedo = paint * (0.94 + 0.06 * c) * (0.97 + 0.04 * micro);
    albedo *= 1.0 - 0.15 * wear;
    rough = c172 ? 0.90 : mix(0.84, 0.48, wear);
  }
  if (mat == 12) {
    // Worn edges: where the normal changes quickly in screen space the coating is gone and the metal is bright.
    float edge = smoothstep(0.010, 0.16, length(fwidth(nGeo)));
    albedo = mix(albedo, vec3(0.64, 0.62, 0.56), edge * 0.80);
    rough = mix(rough, 0.20, edge);
    metal = mix(metal, 1.0, edge * 0.35);
  }
  // Bump from a height computed on every fragment. dFdx inside a material branch is undefined where the branch differs
  // across a pixel quad, and that showed up as sparkle on the bezel edge.
  // Finer across the glareshield's width than along its depth: the shelf is seen nearly edge-on,
  // and an isotropic frequency turns into horizontal streaks.
  float h = crinkle(su * vec2(34.0, 96.0)) * 0.55 + crinkle(su * vec2(120.0, 280.0));
  float amp = mat == 11 ? 0.55 : mat == 5 ? 0.85 : mat == 0 ? 0.70 : 0.0;
  vec3 bumped = nGeo - (dFdx(h) * dFdx(v_pos) + dFdy(h) * dFdy(v_pos)) * amp;
  if (amp > 0.0 && length(bumped) > 1e-4) n = normalize(bumped);
  float ao = clamp(1.0 - length(fwidth(n)) * 5.0, 0.55, 1.0);
  // Footwell, the cavity under the glareshield, and a contact ring at each bezel. Analytic, no extra pass.
  float foot = smoothstep(0.00, 0.22, v_body.z) * smoothstep(0.72, 0.32, v_body.x);
  float bezel = 0.0;
  if (mat == 0 || mat == 2) {
    vec2 yz = v_body.yz;
    float ring = abs(length(yz - vec2(-0.097, -0.092)) - 0.046);
    ring = min(ring, abs(length(yz - vec2( 0.000, -0.092)) - 0.046));
    ring = min(ring, abs(length(yz - vec2( 0.097, -0.092)) - 0.046));
    ring = min(ring, abs(length(yz - vec2(-0.097,  0.005)) - 0.046));
    ring = min(ring, abs(length(yz - vec2( 0.000,  0.005)) - 0.046));
    ring = min(ring, abs(length(yz - vec2( 0.097,  0.005)) - 0.046));
    ring = min(ring, abs(length(yz - vec2(-0.190,  0.005)) - 0.039));
    bezel = smoothstep(0.012, 0.0, ring);
  }
  ao *= mix(1.0, 0.46, foot) * mix(1.0, 0.38, bezel);
  if (c172 && (mat == 0 || mat == 2 || mat == 15)) {
    // The coaming throws a shadow down the panel: darkest under the lip, easing toward the bottom.
    float coaming = smoothstep(0.08, -0.15, v_body.z);
    coaming *= coaming;
    // Corners of the panel, and the gap around the radio stack.
    float corner = smoothstep(0.18, 0.48, abs(v_body.y)) * smoothstep(0.10, -0.08, v_body.z);
    float dy = max(max(0.20 - v_body.y, v_body.y - 0.36), 0.0);
    float dzs = max(max(-0.10 - v_body.z, v_body.z - 0.09), 0.0);
    float stack = 1.0 - smoothstep(0.0, 0.016, abs(length(vec2(dy, dzs)) - 0.006));
    ao *= mix(1.0, 0.48, coaming) * mix(1.0, 0.62, corner) * mix(1.0, 0.55, stack);
  }
  // The fill is sky through the glazing. The Sun is a separate beam, and only where the glazing lets it through.
  vec2 vis = terrainShadow(v_pos);
  float win = cabinSun(v_body);
  vec3 E = irradiance(n, v_pos, vec2(0.0, vis.y * 0.25), u_cabin.x);
  {
    // Ambient takes the inverse of the display white balance, so a grey albedo stays grey. The Sun is added
    // separately and stays warm. A colourless fill is pushed blue under a low sun (the navy panel of 29 November).
    // A high sun leaves the panel in shade while exposure is set for the sky, so the fill opens with sun elevation.
    const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);
    float Ey = dot(E, LUMA);
    vec3 neutral = 1.0 / max(white.rgb, vec3(0.04));
    // The sky sets the exposure. The cabin sits about two and a half stops under it (the photo), so the fill
    // that used to lift the panel up to the sky is cut. The SR-71 cabin keeps the previous fill.
    float lift = c172 ? mix(4.8, 6.2, smoothstep(0.08, 0.55, sunDir.y)) : mix(14.0, 20.0, smoothstep(0.08, 0.55, sunDir.y));
    E = neutral * (Ey / max(dot(neutral, LUMA), 1e-6)) * lift;
  }
  // 0.8 lux is the instrument flood. The whole cabin used to be only the bezels, so the same term could wash
  // every fragment; on this interior it lifts the panel to daylight at night. Faces take it all, paint a trace.
  E += u_flood.rgb * (mat == 1 ? 1.0 : 0.06);
  Surface s = Surface(albedo, metal, rough, 0.0, 0.0, ao, vec3(0.0));
  vec3 L = albedo / M_PI * E * exposure() * ao;
  vec3 sun = sunE.rgb * win * vis.x * cloudShadow(v_pos, sunDir.xyz);
  vec3 sunB = normalize(transpose(mat3(u_model)) * sunDir.xyz);
  // The three windscreen posts, as capsules. They cut the sun, not the sky fill.
  float postD = segRay(v_body, sunB, vec3(0.86, -0.50, -0.16), vec3(0.74, -0.16, -0.62));
  postD = min(postD, segRay(v_body, sunB, vec3(0.86, 0.50, -0.16), vec3(0.74, 0.16, -0.62)));
  postD = min(postD, segRay(v_body, sunB, vec3(0.84, 0.0, -0.18), vec3(0.74, 0.0, -0.60)));
  float framed = smoothstep(0.006, 0.028, postD);
  sun *= framed;
  vec3 bn = normalize(transpose(mat3(u_model)) * n);
  float nl = dot(n, sunDir.xyz);
  // Only upward surfaces (the glareshield) take the warm key. The panel and the sidewalls stay on the neutral fill,
  // so a grey stays grey and a beige wall stays beige.
  float up = smoothstep(0.35, 0.9, max(-bn.z, 0.0));
  float sunY = max(dot(sun, vec3(0.2126, 0.7152, 0.0722)), 0.0);
  vec3 sunKey = mix(vec3(sunY) * vec3(1.06, 0.97, 0.84), sun, 0.45);
  if (mat != 2) L += albedo / M_PI * sunKey * up * 0.05 * exposure();
  if (nl > 0.0 && up > 0.2 && mat != 2 && mat != 12) L += pbrLight(s, n, V, sunDir.xyz, sun * 0.08) * exposure();
  // Satin screws face the pilot, so the upward-only key misses them. A tight specular off the sun.
  if (mat == 12 && nl > 0.0) L += pbrLight(s, n, V, sunDir.xyz, sun * 0.55) * exposure();
  if (c172 && mat == 5 && v_body.z < -0.40) L *= mix(0.62, 1.0, smoothstep(0.75, 0.28, v_body.x));
  if (c172 && mat == 4) {
    float sideY = v_body.y < 0.05 ? u_yoke.z : u_yoke.w;
    float radial = length(vec2(v_body.y - sideY, v_body.z - u_yoke.y));
    if (!(radial < 0.014 && v_body.x > u_yoke.x - 0.096)) {
      float rim = pow(1.0 - clamp(dot(n, V), 0.0, 1.0), 2.0);
      L += vec3(0.62, 0.64, 0.66) * rim * 0.28 * exposure();
    }
  }
  // Lit displays. Added after exposure so they stay readable when the cabin is dark.
  if (glow > 0.0) L += lamp * glow * mix(1.4, 0.35, clamp(sunDir.y * 2.0, 0.0, 1.0));
  // The shelf faces the sky, so the same fill that reads as grey on the panel blows a dark albedo to white.
  // Upward faces are held to charcoal. The lip's normal rolls from up to toward the pilot, so it keeps a
  // highlight on the round and a darker underside: that gradient is the lip, and the analytic AO is the shadow line.
  if (c172 && mat == 11 && v_body.z < 0.02) {
    // Linear in the up-component, so the crinkle normal is not crushed by a saturated step.
    // The underside stays darker; the panel's own occlusion is the shadow under the lip.
    float skyFace = clamp(-bn.z, 0.0, 1.0);
    L *= mix(0.38, 0.92, skyFace);
  }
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
 * behind it) and the cover glass under the lip. `well` (m) sinks the face into the panel instead, with the lip
 * 3 mm proud: the Cessna's panel has holes, so the face stays visible at the bottom of the well. `rims`: the lip's and the
 * bezel's outer radius over the face's, where instruments stand rim to rim. Pure geometry.
 */
export function addInstrument(g, { c, u, w, n, d, cell, atlasSize, shape = "round", well = 0, segments = 24, profile = 0, rims = null }) {
  const faceLift = well > 0 ? -well : 0.002, lipLift = well > 0 ? 0.003 : 0.012, glassLift = well > 0 ? 0.001 : 0.009;
  const back = mul(n, faceLift), r = d / 2;
  const uv = (x, y) => [(cell.x + (x * 0.5 + 0.5) * cell.size) / atlasSize[0], (cell.y + (y * 0.5 + 0.5) * cell.size) / atlasSize[1]];
  if (shape === "round") {
    const K = segments, ring = [], rim = [], top = [], uvs = [];
    const [lipR, rimR] = rims ?? (well > 0 ? [1.16, 1.20] : [1.04, 1.12]), rimLift = well > 0 ? 0.002 : 0;
    for (let k = 0; k < K; k++) {
      const a = 2 * Math.PI * k / K, ca = Math.cos(a), sa = Math.sin(a);
      ring.push(addv(addv(c, back), addv(mul(u, ca * r), mul(w, sa * r)))); uvs.push(uv(ca, sa));
      rim.push(addv(addv(c, mul(n, rimLift)), addv(mul(u, ca * r * rimR), mul(w, sa * r * rimR))));
      top.push(addv(addv(c, mul(n, lipLift)), addv(mul(u, ca * r * lipR), mul(w, sa * r * lipR))));
    }
    // Face: a fan with the atlas's UVs.
    const ci = g.add(addv(c, back), n, uv(0, 0), 1), f0 = g.v.length / 9;
    ring.forEach((p, k) => g.add(p, n, uvs[k], 1));
    for (let k = 0; k < K; k++) g.idx.push(ci, f0 + k, f0 + (k + 1) % K);
    // Bezel. profile >= 3 sweeps a rounded lip (the Cessna). The default two strips are the SR-71's.
    if (profile >= 3) {
      const steps = profile, samples = [];
      for (let s = 0; s <= steps; s++) {
        const t = s / steps;
        let lift, rad;
        if (t <= 0.6) {
          const ang = (t / 0.6) * Math.PI * 0.5;
          lift = faceLift + Math.sin(ang) * (lipLift - faceLift);
          rad = r + (1 - Math.cos(ang)) * (r * lipR - r);
        } else {
          const u = (t - 0.6) / 0.4;
          lift = lipLift + (rimLift - lipLift) * u;
          rad = r * lipR + (r * rimR - r * lipR) * u;
        }
        samples.push({ lift, rad });
      }
      const base = g.v.length / 9;
      for (let s = 0; s <= steps; s++) {
        const prev = samples[Math.max(0, s - 1)], next = samples[Math.min(steps, s + 1)];
        const dRad = next.rad - prev.rad, dLift = next.lift - prev.lift, ln = Math.hypot(dRad, dLift) || 1;
        for (let k = 0; k < K; k++) {
          const a = 2 * Math.PI * k / K, radial = addv(mul(u, Math.cos(a)), mul(w, Math.sin(a)));
          const p = addv(addv(c, mul(n, samples[s].lift)), mul(radial, samples[s].rad));
          g.add(p, norm(addv(mul(n, dRad / ln), mul(radial, -dLift / ln))), [k / K, s / steps], 2);
        }
      }
      for (let s = 0; s < steps; s++) for (let k = 0; k < K; k++) {
        const k1 = (k + 1) % K;
        const a = base + s * K + k, b = base + s * K + k1, c2 = base + (s + 1) * K + k1, d2 = base + (s + 1) * K + k;
        g.idx.push(a, b, c2, a, c2, d2);
      }
    } else { g.strip(ring, top, 2); g.strip(top, rim, 2); }
    // Glass, flush with the lip.
    g.fan(addv(c, mul(n, glassLift)), top.map((p) => addv(p, mul(n, -0.002))), n, 3);
  } else {
    const [W, H] = shape, P = (x, y, lift) => addv(addv(c, mul(n, lift)), addv(mul(u, x * W / 2), mul(w, y * H / 2)));
    const s = Math.max(W, H);
    const uvq = (x, y) => uv(x * W / s, y * H / s);
    g.quad(P(-1, -1, faceLift), P(1, -1, faceLift), P(1, 1, faceLift), P(-1, 1, faceLift), n, 1, [uvq(-1, -1), uvq(1, -1), uvq(1, 1), uvq(-1, 1)]);
    const fr = [P(-1.08, -1.08, lipLift), P(1.08, -1.08, lipLift), P(1.08, 1.08, lipLift), P(-1.08, 1.08, lipLift)];
    const inner = [P(-1, -1, faceLift), P(1, -1, faceLift), P(1, 1, faceLift), P(-1, 1, faceLift)];
    for (let k = 0; k < 4; k++) g.quad(inner[k], inner[(k + 1) % 4], fr[(k + 1) % 4], fr[k], n, 2);
    g.quad(P(-1, -1, glassLift), P(1, -1, glassLift), P(1, 1, glassLift), P(-1, 1, glassLift), n, 3);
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

// The Cessna cabin mesh is aircraft/c172-interior.js. Labels on the blank radios are SDF in the shader above.
const c172Built = new Map();

/** The Cessna 172P cockpit. `lod` is "high" (desktop), "medium" (phone) or "low".
 *  The six-pack stays on the centreline (the eye is there; panel-layout.js). Panel and glareshield albedos are
 *  dark greys; the sunlight does the warming. */
export function c172Cockpit(lod = "high") {
  const key = lod === "low" || lod === "medium" ? lod : "high";
  if (c172Built.has(key)) return c172Built.get(key);
  const ids = [["airspeed", 256], ["attitude", 256], ["altimeter", 256], ["turn", 256], ["heading", 256], ["vsi", 256], ["tach", 128], ["trim", 128], ["nav", 256]];
  const atlas = packAtlas(ids.map(([id, size]) => ({ id, size })), 1024);
  const g = geometry();
  const { n, u, w } = PANEL_AXES;
  const bez = bezelSegments(key);
  for (const [id, h] of Object.entries(C172_PANEL.instruments)) {
    addInstrument(g, { c: [panelX(h.z), h.y, h.z], u, w, n, d: h.d, cell: atlas.cells[id], atlasSize: atlas.size, well: 0.007, segments: bez.segments, profile: bez.profile });
  }
  const t = C172_PANEL.trim;
  addInstrument(g, { c: [panelX(t.z), t.y, t.z], u, w, n, d: 0.08, cell: atlas.cells.trim, atlasSize: atlas.size, shape: [t.w, t.h], well: 0.007 });
  addC172Interior(g, key);
  // The CDI fills the radio well and nothing outside it (nav.js, panel-layout.js RADIOS).
  const rad = C172_PANEL.radios, S = atlas.size, nav = atlas.cells.nav;
  const xw = (z) => panelX(z) + rad.recess;
  const rw = (y, z) => [xw(z) - 0.001, y, z];
  const nuv = (x, y) => [(nav.x + x * nav.size) / S[0], (nav.y + y * nav.size) / S[1]];
  // The CDI sits in the middle of the stack. The audio, GPS and transponder faces are drawn with it (c172-interior.js).
  g.quad(rw(rad.y0 + 0.006, -0.008), rw(rad.y1 - 0.006, -0.008), rw(rad.y1 - 0.006, 0.048), rw(rad.y0 + 0.006, 0.048), n, 1, [nuv(0, 0), nuv(1, 0), nuv(1, 1), nuv(0, 1)]);
  const def = { id: "c172", lod: key, atlas, cells: ids.map(([id]) => ({ id, ...atlas.cells[id] })), geometry: g, flood: [0.72, 0.64, 0.58], cabin: [0.35, 0.3, 0.125, 1], sets: [NAV_FACE] };
  c172Built.set(key, def);
  return def;
}

/** Every primary face, the tachometer and the trim card, unoccluded from the pilot's eye. See c172-interior.js. */
export function facesClear(lod = "high") {
  return occludedInstruments(c172Cockpit(lod).geometry);
}

/** A square tube between two points, material `m`. Axis-aligned rings, so a post or a header reads as a frame. */
function tubeAlong(g, a, b, rx, ry, m, kN = 6) {
  const d = sub(b, a);
  const axis = Math.abs(d[0]) >= Math.abs(d[1]) && Math.abs(d[0]) >= Math.abs(d[2]) ? 0 : Math.abs(d[1]) >= Math.abs(d[2]) ? 1 : 2;
  const ring = (p) => Array.from({ length: kN }, (_, k) => {
    const t = 2 * Math.PI * k / kN, c = Math.cos(t), s = Math.sin(t), o = [0, 0, 0];
    if (axis === 0) { o[1] = c * rx; o[2] = s * ry; }
    else if (axis === 1) { o[0] = c * rx; o[2] = s * ry; }
    else { o[0] = c * rx; o[1] = s * ry; }
    return addv(p, o);
  });
  g.strip(ring(a), ring(b), m);
}


/** The SR-71's forward cockpit, a lighter copy of the WebGPU one from the same measurements of 61-7976 (sr71-976.js): the
 * centre and side panels with every instrument in its measured place and size, the pedestal, the consoles, the glareshield's
 * wings and hood, the stick, the throttles and the windscreen's frame. No switches and no lettering. The photographs'
 * viewpoint stands 165 mm under the pilot's eye and 80 aft of it (lab/hero/aircraft/sr71/cockpit.js VIEWPOINT, EYE). `eye`: the pilot's eye in
 * body axes, forward, right, down (bake/aircraft.py header). */
export function sr71Cockpit(eye) {
  const P = SR71FACES.SR71_PANEL, atlas = packAtlas(P.map(([id, size]) => ({ id, size })), 1024), g = geometry();
  // Offsets from the eye along the photographs' level (forward, right, down), pitched as the airframe is hung: `tip`.
  const c0 = Math.cos(SR71_TILT), s0 = Math.sin(SR71_TILT), tip = ([a, r, d]) => [c0 * a - s0 * d, r, c0 * d + s0 * a], put = (q) => addv(eye, tip(q));
  const at = ([r, d, a]) => put([a / 1000 - 0.080, (r - CENTRE) / 1000, 0.165 + d / 1000]), dir = ([r, d, a]) => tip([a, r, d]);
  const plane = (k) => { const [o, x, y, n] = PLANES[k]; return { at: (u, v, back = 0) => at(o.map((q, j) => q + x[j] * u + y[j] * v + n[j] * back)), u: dir(x), w: dir(y), n: mul(dir(n), -1) }; };
  const plate = (k, pts, m = 0, back = 6, depth = 30) => {
    const f = plane(k), c = pts.reduce((q, p) => [q[0] + p[0] / pts.length, q[1] + p[1] / pts.length], [0, 0]);
    g.fan(f.at(...c, back), pts.map((p) => f.at(...p, back)), f.n, m);
    for (let j = 0; j < pts.length; j++) { const a = pts[j], b = pts[(j + 1) % pts.length], A = f.at(...a, back), B = f.at(...b, back), out = norm(cross(sub(B, A), f.n)); g.quad(A, B, f.at(...b, back + depth), f.at(...a, back + depth), out, m); }
  };
  for (const k of ["M", "L", "R"]) plate(k, PLATES[k]);
  plate("P", PLATES.P, 0, 0);
  for (const [id] of P) {
    const i = PANEL_976[id], f = plane(i.plane), fl = i.flange, square = id === "tdi" || id === "aoa", back = i.plane === "S" ? 0 : 2;
    if (fl && !square) { const [x, y, w, h] = fl; plate(i.plane, [[x - w / 2, y - h / 2], [x + w / 2, y - h / 2], [x + w / 2, y + h / 2], [x - w / 2, y + h / 2]], 2, back, i.plane === "S" ? 45 : 4); }
    const c = square ? f.at(fl[0], fl[1], back) : f.at(i.x, i.y, back);
    addInstrument(g, { c, u: f.u, w: f.w, n: f.n, d: i.d / 1000, cell: atlas.cells[id], atlasSize: atlas.size, shape: square ? [fl[2] / 1000, fl[3] / 1000] : "round", rims: [1.0, 1.02] });
  }
  // Consoles, each a box between its measured edges.
  for (const k of ["LC", "RC"]) { const [x0, x1] = CONSOLES[k].x, y0 = k === "RC" ? -427 : -205; plate(k, [[x0, y0], [x1, y0], [x1, 420], [x0, 420]], 0, 0, 90); }
  // The glareshield: its two wings, the hood over the standby attitude indicator, and coaming out to the sills.
  const poly = (pts, n, m) => { const q = pts.map(at); g.fan(q.reduce((c, p) => c.map((x, j) => x + p[j] / q.length), [0, 0, 0]), q, n, m); };
  for (const s of ["wingL", "wingR"]) poly(SOLIDS[s], tip(norm([-1, 0, 0.1])), 4);
  const hood = SOLIDS.hood.map(at), front = hood.map((p) => addv(p, tip([0.13, 0, 0])));
  for (let k = 0; k + 1 < 6; k++) g.quad(hood[k], hood[k + 1], front[k + 1], front[k], norm(cross(sub(hood[k + 1], hood[k]), tip([1, 0, 0]))), 4);
  // The stick: shaft, guard ring and ball; its grip a stub.
  const ring = ([r, d, a], rad) => Array.from({ length: 10 }, (_, k) => at([r + rad * Math.cos(k * Math.PI / 5), d, a + rad * Math.sin(k * Math.PI / 5)]));
  const st = SOLIDS.stick, R = SOLIDS.stickR;
  for (const [i, j, a, b] of [[0, 1, 22, 20], [1, 3, 20, R[0]], [3, 4, R[0], R[0]], [4, 5, R[0], R[1]], [5, 6, R[1], R[2]], [6, 7, R[2], R[2]], [7, 8, R[2], R[3]], [8, 9, R[3], R[4]], [9, 10, R[4], R[4]]]) g.strip(ring(st[j], b), ring(st[i], a), 4);
  // The throttle quadrant's drum and the grips on it.
  const [[dx, dd, da], dr] = SOLIDS.drum, far = SOLIDS.drumFar[0][0], hoop = (x) => Array.from({ length: 24 }, (_, k) => at([x, dd + dr * Math.cos(k * Math.PI / 12), da + dr * Math.sin(k * Math.PI / 12)]));
  g.strip(hoop(far), hoop(dx), 5); g.fan(at([dx, dd, da]), hoop(dx), [0, 1, 0], 5);
  const [g0, , g2] = SOLIDS.grips, grip = (c, r) => Array.from({ length: 12 }, (_, k) => at([c[0], c[1] + r * Math.cos(k * Math.PI / 6), c[2] + r * Math.sin(k * Math.PI / 6)]));
  g.strip(grip(g0, 16), grip(g2, 16), 5); g.fan(at(g2), grip(g2, 16), [0, 1, 0], 5);
  // The windscreen's post and aft frame, and the sills: the corners solved from the outside photographs (lab/hero/aircraft/sr71/
  // lines.js COCKPITS), less the liner. They stay ahead of the eye's test limit (eye.x - 0.6).
  const F = (s, h, z) => put([4.80 - s, z, 1.185 - h]);
  tubeAlong(g, F(3.64, 0.90, 0), F(4.26, 1.22, 0), 0.016, 0.022, 5, 4);
  for (const z of [-1, 1]) {
    tubeAlong(g, F(4.38, 1.25, z * 0.04), F(4.44, 0.90, z * 0.30), 0.016, 0.026, 5, 4);
    tubeAlong(g, F(4.44, 0.90, z * 0.30), F(5.10, 0.90, z * 0.44), 0.014, 0.016, 5, 4);
    tubeAlong(g, F(5.10, 0.90, z * 0.44), F(5.36, 0.94, z * 0.44), 0.014, 0.016, 5, 4);
  }
  return { id: "sr71", atlas, cells: P.map(([id]) => ({ id, ...atlas.cells[id] })), geometry: g, flood: [0.8, 0.32, 0.26], cabin: [0.22, 0.2, 0.022, 1], sets: [{ FACES: SR71FACES.FACES, LIVE: SR71FACES.LIVE, KEYS: SR71FACES.KEYS }] };
}

/** The cockpit renderer for a definition from c172Cockpit / sr71Cockpit. draw(f, model, vp, readings, palette). */
export function createCockpit(gl, def) {
  const prog = program(gl, VS, FS);
  const vao = gl.createVertexArray();
  const vbo = gl.createBuffer(), ebo = gl.createBuffer();
  gl.bindVertexArray(vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
  for (const [name, size, at] of [["a_pos", 3, 0], ["a_normal", 3, 12], ["a_uv", 2, 24], ["a_mat", 1, 32]]) {
    const loc = gl.getAttribLocation(prog.p, name);
    if (loc >= 0) { gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 36, at); }
  }
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ebo);
  gl.bindVertexArray(null);
  // Opaque and glass are separate ranges of one index buffer, so each triangle is submitted once. Above 65535
  // vertices the desktop mesh uses 32-bit indices (WebGL2). The phone meshes stay in 16-bit.
  let indexType = gl.UNSIGNED_SHORT, indexBytes = 2, opaqueN = 0, glassN = 0;
  const upload = (mesh) => {
    const v = mesh.v, idx = mesh.idx, opaque = [], glass = [];
    for (let i = 0; i < idx.length; i += 3) (Math.round(v[idx[i] * 9 + 8]) === 3 ? glass : opaque).push(idx[i], idx[i + 1], idx[i + 2]);
    const big = v.length / 9 > 65535;
    const all = new (big ? Uint32Array : Uint16Array)(opaque.length + glass.length);
    all.set(opaque, 0); all.set(glass, opaque.length);
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(v), gl.STATIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ebo); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, all, gl.STATIC_DRAW);
    indexType = big ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT; indexBytes = big ? 4 : 2;
    opaqueN = opaque.length; glassN = glass.length;
    stats.triangles = idx.length / 3; stats.vertexBytes = v.length * 4 + all.byteLength;
  };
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
  const stats = { triangles: 0, drawCalls: 0, uploads: 0, uploadedCells: 0, textureBytes: Math.round(AW * AH * 4 * 4 / 3), vertexBytes: 0 };
  upload(def.geometry);
  const api = {
    stats,
    lod: def.lod ?? null,
    /** Swap the mesh when the quality tier changes. The program and the atlas stay. */
    rebuild(next) { upload(next.geometry); api.lod = next.lod ?? null; },
    /** Redraw changed instruments into the atlas and upload them; then draw the panel, faces and bezels, then glass.
     *  `controls` poses the Cessna's yokes and levers (panel-layout.js). Absent, they sit at rest. */
    draw(f, model, vp, readings, palette, night, controls = null) {
      stats.drawCalls = 0; stats.uploadedCells = 0;
      if (readings) {
        const changed = atlas.draw(readings, palette);
        if (changed.length) {
          if (stats.uploads === 0) while (gl.getError()) { /* errors raised before this upload are not its own */ }
          gl.bindTexture(gl.TEXTURE_2D, tex);
          gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
          for (const it of changed) gl.texSubImage2D(gl.TEXTURE_2D, 0, it.x, it.y, gl.RGBA, gl.UNSIGNED_BYTE, it.canvas);
          gl.generateMipmap(gl.TEXTURE_2D);
          // getError is a synchronous round trip to the GPU process and reports the oldest error of the whole context,
          // whoever raised it: asked once, after the first upload, with the context's earlier errors drained before it.
          if (stats.uploads === 0) { const err = gl.getError(); if (err) console.warn("cockpit atlas upload: GL error " + err); }
          stats.uploads++; stats.uploadedCells += changed.length;
        }
      }
      gl.useProgram(prog.p);
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.uniform1i(prog.uniforms.u_atlas, 0);
      gl.uniformMatrix4fv(prog.uniforms.u_model, false, model);
      gl.uniformMatrix4fv(prog.uniforms.u_vp, false, vp);
      const c = controls ?? {};
      const yL = C172_PANEL.controls.yokeL;
      gl.uniform4f(prog.uniforms.u_ctrl, c.pitch ?? 0, c.roll ?? 0, c.throttle ?? 0, c.mixture ?? 1);
      gl.uniform4f(prog.uniforms.u_ctrl2, c.trim ?? 0, c.flaps ?? 0, c.fuel ?? 2, 0);
      gl.uniform4f(prog.uniforms.u_yoke, panelX(yL.z), yL.z, yL.y, C172_PANEL.controls.yokeR.y);
      const flood = 0.8 * night;
      gl.uniform4f(prog.uniforms.u_flood, def.flood[0] * flood, def.flood[1] * flood, def.flood[2] * flood, 0);
      gl.uniform4f(prog.uniforms.u_cabin, ...def.cabin);
      gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.depthMask(true); gl.disable(gl.CULL_FACE);
      gl.depthRange(0, 0.0005);
      gl.bindVertexArray(vao);
      // Opaque first, then the cover glass's reflection added over the faces. Two draws, whatever the LOD.
      gl.disable(gl.BLEND);
      gl.drawElements(gl.TRIANGLES, opaqueN, indexType, 0);
      gl.uniform4f(prog.uniforms.u_flood, def.flood[0] * flood, def.flood[1] * flood, def.flood[2] * flood, 1);
      gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE); gl.depthMask(false);
      gl.drawElements(gl.TRIANGLES, glassN, indexType, opaqueN * indexBytes);
      gl.disable(gl.BLEND); gl.depthMask(true);
      stats.drawCalls = 2;
      gl.bindVertexArray(null);
      gl.depthRange(0, 1);
    },
    atlasStats: () => atlas.stats,
  };
  return api;
}
