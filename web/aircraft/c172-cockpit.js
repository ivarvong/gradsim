// The Cessna 172's cabin as the pilot sees it: one mesh (aircraft/c172-cabin.js), one program, two draws (everything
// opaque, then the glass), lit by the scene through the same photometric pipeline as the world outside.
//
// Light. Nothing here is a colour chosen for an hour of the day. A cabin surface receives:
//   - the sky and the ground through each window: the window is a polygon of uniform luminance (the sky-view table
//     along the directions through it, the ground's luminance below the horizon), and its irradiance at a point is
//     Lambert's polygon formula, evaluated per vertex. The glazing passes GLASS_T of it;
//   - the Sun's (and the Moon's) beam where the ray towards it leaves through a window and is not stopped by the
//     glareshield or the wing, per fragment, with the terrain's and the clouds' shadow of the scene;
//   - what the cabin's own surfaces send back (one bounce: the windows' light and the Sun's entering flux spread over
//     the interior);
//   - the panel flood under the glareshield's lip and the dome lamp: point sources of stated intensity (cd), dimmed by
//     `lights` (0..1), whose lenses are drawn as emitters of the matching luminance.
// A face is paint (c172-faces-glsl.js); its cover glass reflects the windows behind the pilot by Fresnel's law.
// The eye looking into the cabin from under a bright sky adapts part of the way to the cabin (u_light.w, computed in
// `adaptation` below from the same illuminances): local adaptation, the reason a pilot can read a shaded panel.
import { program } from "../render.js";
import { FRAME_GLSL, COMMON_GLSL, SKY_VIEW, SKY_ATLAS } from "../gfx/shading.js";
import { PBR_GLSL } from "../gfx/model.js";
import { FACES_GLSL } from "./c172-faces-glsl.js";
import { buildAtlas, instrumentState, GRID, STATE_VEC4 } from "./c172-faces.js";
import { buildCabin, MAT, PARTS, partTransforms, HOLES } from "./c172-cabin.js";
import { WINDOWS, BLOCKERS, GLARESHIELD_TOP, LAMPS } from "./c172-geometry.js";

/** Transmittance of the acrylic glazing at normal incidence (clear 3 mm cast acrylic, 0.92). */
export const GLASS_T = 0.92;
/** Mean reflectance of the cabin's surfaces, for the bounce (grey plastic, carpet, vinyl, dark panel; ESTIMATE). */
export const CABIN_ALBEDO = 0.22;
/** The cabin's interior surface area, m2 (ESTIMATE from the mesh: floor, walls, roof, panel, seats). */
export const CABIN_AREA = 14;

const v3 = (p) => `vec3(${p.map((x) => x.toFixed(4)).join(", ")})`;
const quads = (name, list) => `const vec3 ${name}[${Math.max(1, list.length) * 4}] = vec3[${Math.max(1, list.length) * 4}](${(list.length ? list : [{ quad: [[0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0]] }]).flatMap((w) => w.quad.map(v3)).join(", ")});`;

const VS = `#version 300 es
precision highp float;
in vec3 a_pos; in vec3 a_normal; in vec2 a_uv; in vec4 a_misc;       // misc: material, instrument, part, occlusion
${FRAME_GLSL}
uniform highp sampler2D u_sky;
uniform mat4 u_model; uniform mat4 u_vp;
uniform mat4 u_part[${PARTS.count}];
out vec3 v_pos; out vec3 v_normal; out vec2 v_uv; out vec3 v_body; out vec3 v_bodyN; out vec3 v_sky; out vec3 v_fill;
flat out vec3 v_ids; out float v_ao;
const float M_PI = 3.14159265;
const int NW = ${WINDOWS.length};
${quads("WIN", WINDOWS)}
// The sky-view table, as gfx/shading.js skyLookup reads it (the shared GLSL is a fragment stage's; this is its copy).
float elevationV(float y) {
  float el = asin(clamp(y, -1.0, 1.0)), h = horizon.x;
  return el >= h ? 0.5 + 0.5 * sqrt((el - h) / (0.5 * M_PI - h)) : 0.5 - 0.5 * sqrt((h - el) / (0.5 * M_PI + h));
}
vec3 skyLookup(vec3 d) {
  vec3 l = toLocal(d);
  vec2 px = vec2(1.0 + fract(atan(l.x, -l.z) / (2.0 * M_PI) + 1.0) * ${SKY_VIEW[0]}.0, ${SKY_ATLAS.skyY}.0 + clamp(elevationV(l.y) * ${SKY_VIEW[1]}.0, 0.5, ${SKY_VIEW[1] - 0.5}));
  vec4 v = textureLod(u_sky, px / vec2(${SKY_ATLAS.w}.0, ${SKY_ATLAS.h}.0), 0.0);
#ifdef LDR
  return v.rgb / max(1.0 - v.rgb, 1.0 / 255.0);
#else
  return v.rgb;
#endif
}
/** Pre-exposed luminance seen along scene direction d: the sky, or the ground (the scene's albedo under the
 *  horizontal illuminance) below the horizon. */
vec3 outside(vec3 d) {
  const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);
  vec3 Eh = skyE.rgb + sunE.rgb * max(sunDir.y, 0.0) + moonE.rgb * max(moonDir.y, 0.0);
  vec3 ground = Eh * skyE.w / M_PI * sunE.w;
  return mix(ground, skyLookup(vec3(d.x, max(d.y, 0.004), d.z)), smoothstep(-0.03, 0.03, d.y));
}
void main() {
  mat4 P = u_part[int(a_misc.z + 0.5)];
  vec3 p = (P * vec4(a_pos, 1.0)).xyz, nb = mat3(P) * a_normal;
  v_body = p; v_bodyN = nb;
  v_pos = (u_model * vec4(p, 1.0)).xyz; v_normal = mat3(u_model) * nb; v_uv = a_uv; v_ids = a_misc.xyz; v_ao = a_misc.w;
  // Each window: Lambert's formula for a polygon of uniform luminance. G is the vector whose dot with a normal is the
  // irradiance per unit luminance (pi for the whole hemisphere).
  vec3 sky = vec3(0.0), fill = vec3(0.0);
  mat3 M = mat3(u_model);
  for (int w = 0; w < NW; w++) {
    vec3 G = vec3(0.0), c = vec3(0.0);
    for (int k = 0; k < 4; k++) {
      vec3 a = normalize(WIN[w * 4 + k] - p), b = normalize(WIN[w * 4 + (k + 1) % 4] - p);
      vec3 x = cross(a, b); float l = length(x);
      if (l > 1e-6) G += x / l * acos(clamp(dot(a, b), -1.0, 1.0));
      c += WIN[w * 4 + k] * 0.25;
    }
    G *= 0.5;
    if (dot(G, c - p) < 0.0) G = -G;                 // towards the window, whichever way its corners wind
    // The window's luminance: through its upper and its lower half, seen from here.
    vec3 hi = mix(c, 0.5 * (WIN[w * 4 + 2] + WIN[w * 4 + 3]), 0.5), lo = mix(c, 0.5 * (WIN[w * 4] + WIN[w * 4 + 1]), 0.5);
    vec3 Lw = 0.5 * (outside(M * normalize(hi - p)) + outside(M * normalize(lo - p))) * ${GLASS_T.toFixed(2)};
    float e = max(dot(G, nb), 0.0);
    sky += Lw * e;
    fill += Lw * length(G);
  }
  v_sky = sky; v_fill = fill;
  gl_Position = u_vp * vec4(v_pos, 1.0);
}`;

const FS = `#version 300 es
precision highp float;
in vec3 v_pos; in vec3 v_normal; in vec2 v_uv; in vec3 v_body; in vec3 v_bodyN; in vec3 v_sky; in vec3 v_fill;
flat in vec3 v_ids; in float v_ao;
${COMMON_GLSL}
${PBR_GLSL}
${FACES_GLSL}
uniform mat4 u_model;
uniform vec4 u_light;        // panel flood (cd), dome (cd), 1 to draw the glass pass, the eye's adaptation gain in the cabin
uniform vec4 u_bounce;       // the Sun's light off the cabin's own surfaces: illuminance (lux) rgb; w unused
out vec4 o;
const int NW = ${WINDOWS.length};
${quads("WIN", WINDOWS)}
const int NB = ${BLOCKERS.length};
${quads("BLK", BLOCKERS)}
${quads("GS", [{ quad: GLARESHIELD_TOP }])}
const vec3 FLOOD[${LAMPS.flood.length}] = vec3[${LAMPS.flood.length}](${LAMPS.flood.map(v3).join(", ")});
const vec3 DOME = ${v3(LAMPS.dome)};
// The instruments' holes in the panel's sheet: butt line, waterline, radius (inches; the sheet's uv is in the same).
const vec3 HOLE[${HOLES.length}] = vec3[${HOLES.length}](${HOLES.map(v3).join(", ")});
// Colours of the lamps: an incandescent bulb (2,700 K) relative to the display's white, and the same behind a red filter.
const vec3 WARM = vec3(1.0, 0.72, 0.42);
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(simHash(i), simHash(i + vec2(1.0, 0.0)), f.x), mix(simHash(i + vec2(0.0, 1.0)), simHash(i + vec2(1.0, 1.0)), f.x), f.y);
}
/** How far inside quad q (4 corners from index i of arr) the ray p + t d passes, metres (negative outside), and t. */
vec2 through(vec3 a, vec3 b, vec3 c, vec3 d4, vec3 p, vec3 d) {
  vec3 n = normalize(cross(b - a, d4 - a));
  float dn = dot(d, n);
  if (abs(dn) < 1e-5) return vec2(-1.0, 0.0);
  float t = dot(a - p, n) / dn;
  if (t <= 1e-3) return vec2(-1.0, t);
  vec3 h = p + d * t;
  float e0 = dot(cross(b - a, h - a), n) / length(b - a), e1 = dot(cross(c - b, h - b), n) / length(c - b);
  float e2 = dot(cross(d4 - c, h - c), n) / length(d4 - c), e3 = dot(cross(a - d4, h - d4), n) / length(a - d4);
  return vec2(min(min(e0, e1), min(e2, e3)), t);
}
/** 1 where the ray from body point p along body direction d leaves through the glazing unobstructed. The edges are
 *  as soft as a source of angular radius 'rad' makes them at that distance. */
float glazing(vec3 p, vec3 d, float rad) {
  float open = 0.0;
  for (int w = 0; w < NW; w++) {
    vec2 h = through(WIN[w * 4], WIN[w * 4 + 1], WIN[w * 4 + 2], WIN[w * 4 + 3], p, d);
    float pen = max(h.y * rad, 0.002);
    open = max(open, smoothstep(-pen, pen, h.x));
  }
  for (int k = 0; k < NB; k++) {
    vec2 h = through(BLK[k * 4], BLK[k * 4 + 1], BLK[k * 4 + 2], BLK[k * 4 + 3], p, d);
    float pen = max(h.y * rad, 0.002);
    open *= 1.0 - smoothstep(-pen, pen, h.x);
  }
  return open;
}
vec3 lampE(vec3 p, vec3 nb) {
  // The flood: small lamps under the glareshield's lip, each of u_light.x candela, shining down the panel.
  vec3 E = vec3(0.0);
  for (int k = 0; k < ${LAMPS.flood.length}; k++) {
    vec3 L = FLOOD[k] - p; float d2 = max(dot(L, L), 1e-4); L *= inversesqrt(d2);
    float down = smoothstep(-0.05, 0.25, -L.z);                       // the lip hides the lamp from above
    E += WARM * u_light.x * max(dot(nb, L), 0.0) / d2 * down;
  }
  vec3 L = DOME - p; float d2 = max(dot(L, L), 1e-4); L *= inversesqrt(d2);
  E += WARM * u_light.y * max(dot(nb, L), 0.0) / d2 * max(-L.z, 0.0);
  return E;
}
/**
 * The eye's adaptation to the cabin. The frame is exposed for the world outside; looking into the cabin the eye
 * adapts locally, in level and in colour. A dark surface is raised by u_light.w (adaptation() below); the gain falls
 * to 1 for a surface as bright as the world outside (pre-exposed luminance 0.5: a sunlit white), and the Sun's
 * direct light (Lsun) is never raised, so a patch of sunlight in the cabin is as bright as the same surface outside
 * and no brighter. The cabin's own illuminant (the
 * light through its windows and from its lamps, fill) is taken half way to white (von Kries with D = 0.5: CIECAM02's
 * incomplete adaptation runs from 0.6 in the dark to 1; less is CHOSEN here so a tungsten flood still reads warm and a
 * magenta dusk does not turn the lamp-lit panel green), by the same weight.
 */
vec3 adapt(vec3 L, vec3 Lsun, vec3 fill) {
  const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);
  float Y = dot(L + Lsun, LUMA), fy = dot(fill, LUMA), G = u_light.w;
  vec3 wb = fy > 1e-9 ? mix(vec3(1.0), clamp(vec3(fy) / max(fill, vec3(fy * 0.25)), 0.25, 4.0), 0.5) : vec3(1.0);
  wb /= max(dot(wb, LUMA), 1e-6);
  // The shade's light is raised; the Sun's own is what the frame is exposed for and is left as it is.
  float w = 1.0 / (1.0 + (G - 1.0) * Y / 0.5);
  return L * mix(vec3(1.0), wb, w) * (G * w) + Lsun;
}
void main() {
  int mat = int(v_ids.x + 0.5), inst = int(v_ids.y + 0.5);
  bool glassPass = u_light.z > 0.5, isGlass = mat == ${MAT.glass} || mat == ${MAT.window};
  if (glassPass != isGlass) discard;
  if (mat == ${MAT.panel}) for (int k = 0; k < ${HOLES.length}; k++) if (distance(v_uv, HOLE[k].xy) < HOLE[k].z) discard;
  vec3 n = normalize(v_normal), nb = normalize(v_bodyN);
  if (!gl_FrontFacing) { n = -n; nb = -nb; }
  vec3 V = normalize(eyeT.xyz - v_pos);
  mat3 M = mat3(u_model), Mt = transpose(M);
  vec3 Vb = Mt * V, sunB = normalize(Mt * sunDir.xyz), moonB = normalize(Mt * moonDir.xyz);
  float gain = u_light.w, ex = exposure();
  if (isGlass) {
    // Glass adds what it reflects (Schlick, n = 1.49) and passes the rest (the blend multiplies what is behind by a).
    vec3 Rb = reflect(-Vb, nb);
    float F = 0.039 + 0.961 * pow(1.0 - max(dot(nb, Vb), 0.0), 5.0);
    vec3 L = vec3(0.0);
    if (mat == ${MAT.window}) {
      // The windscreen and the windows mirror the cabin. The one bright thing in it is the glareshield under the Sun.
      vec2 h = through(GS[0], GS[1], GS[2], GS[3], v_body, Rb);
      if (h.x > 0.0) {
        vec3 hp = v_body + Rb * h.y;
        vec3 E = sunHere(v_pos) * max(-sunB.z, 0.0) * glazing(hp + vec3(0.0, 0.0, -0.004), sunB, sunDir.w) * terrainShadow(v_pos).x * cloudShadow(v_pos, sunDir.xyz) * ${GLASS_T.toFixed(2)};
        L = F * 0.045 / M_PI * (E * ex + v_fill * 0.5) * smoothstep(0.0, 0.03, h.x);
      }
      o = vec4(min(L, vec3(60000.0)), 1.0 - F);
      return;
    }
    // An instrument's cover glass mirrors what is behind the pilot: a window's sky, or the dim cabin.
    float open = glazing(v_body, Rb, 0.01);
    vec3 env = pbrEnvironment(M * Rb, 0.05) * ${GLASS_T.toFixed(2)};
    L = F * (env * open + CABIN_L(v_fill) * (1.0 - open));
    o = vec4(min(adapt(L, vec3(0.0), v_fill), vec3(60000.0)), 1.0);
    return;
  }
  vec3 albedo = vec3(0.05); float rough = 0.8, metal = 0.0, bump = 0.0, emit = 0.0;
  vec3 ab = abs(nb);
  vec2 su = ab.x > ab.y && ab.x > ab.z ? v_body.yz : ab.y > ab.z ? v_body.xz : v_body.xy;
  if (mat == ${MAT.face}) { Face fc = instrument(inst, v_uv); albedo = fc.albedo; rough = fc.rough; }
  else if (mat == ${MAT.panel}) { float c = vnoise(su * 900.0) * 0.6 + vnoise(su * 2300.0) * 0.4; albedo = vec3(0.095, 0.096, 0.100) * (0.9 + 0.2 * c); rough = 0.86; bump = 0.5; }
  else if (mat == ${MAT.bezel}) { albedo = vec3(0.016); rough = 0.38; }
  else if (mat == ${MAT.glare}) { float c = vnoise(su * 600.0) * 0.5 + vnoise(su * 1700.0) * 0.5; albedo = vec3(0.032, 0.032, 0.031) * (0.85 + 0.3 * c); rough = 0.9; bump = 0.8; }
  else if (mat == ${MAT.trim}) { float c = vnoise(su * 700.0); albedo = vec3(0.42, 0.40, 0.36) * (0.95 + 0.1 * c); rough = 0.62; bump = 0.25; }
  else if (mat == ${MAT.post}) { float c = vnoise(su * 900.0); albedo = vec3(0.105, 0.105, 0.11) * (0.92 + 0.16 * c); rough = 0.7; bump = 0.3; }
  else if (mat == ${MAT.liner}) { float c = vnoise(su * vec2(900.0, 1300.0)); albedo = vec3(0.55, 0.53, 0.48) * (0.93 + 0.14 * c); rough = 0.95; bump = 0.4; }
  else if (mat == ${MAT.seat}) { float c = vnoise(su * vec2(1400.0, 900.0)); albedo = vec3(0.16, 0.17, 0.20) * (0.88 + 0.24 * c); rough = 0.9; bump = 0.5; }
  else if (mat == ${MAT.carpet}) { float c = vnoise(su * 1800.0); albedo = vec3(0.07, 0.075, 0.085) * (0.7 + 0.6 * c); rough = 1.0; bump = 0.9; }
  else if (mat == ${MAT.black}) { float c = vnoise(su * 1500.0); albedo = vec3(0.022) * (0.9 + 0.2 * c); rough = 0.5; }
  else if (mat == ${MAT.metal}) { albedo = vec3(0.78, 0.78, 0.76); rough = 0.22; metal = 1.0; }
  else if (mat == ${MAT.red}) { albedo = vec3(0.50, 0.025, 0.02); rough = 0.4; }
  else if (mat == ${MAT.white}) { albedo = vec3(0.70, 0.70, 0.68); rough = 0.5; }
  else if (mat == ${MAT.rubber}) { albedo = vec3(0.018); rough = 0.85; }
  else if (mat == ${MAT.label}) {
    // White print on the panel's paint, from the atlas (v_uv is the atlas position).
    float ink_ = texture(u_faces, v_uv).r;
    albedo = mix(vec3(0.095, 0.096, 0.100), INK, ink_); rough = 0.8;
  }
  else if (mat == ${MAT.screen}) { albedo = vec3(0.012, 0.014, 0.013); rough = 0.25; }
  else if (mat == ${MAT.lens}) { albedo = vec3(0.6); rough = 0.3; emit = v_uv.x; }
  // The paint's and the fabric's grain, as a height whose screen-space slope tilts the normal.
  if (bump > 0.0) {
    float h = vnoise(su * 1100.0) + 0.5 * vnoise(su * 2600.0);
    vec3 t = n - (dFdx(h) * dFdx(v_pos) + dFdy(h) * dFdy(v_pos)) * bump * 0.35;
    if (dot(t, t) > 1e-6) { vec3 n2 = normalize(t); nb = normalize(Mt * n2); n = n2; }
  }
  float ao = clamp(v_ao, 0.0, 1.0);
  // Illuminance, pre-exposed. The windows (per vertex, with the mesh's normal), the bounce, the lamps.
  vec3 fillE = v_fill * (${CABIN_ALBEDO.toFixed(2)} / (1.0 - ${CABIN_ALBEDO.toFixed(2)})) * 0.35 + u_bounce.rgb * ex;
  vec3 lamps = lampE(v_body, nb) * ex;
  vec3 E = (v_sky + fillE) * ao + lamps * mix(1.0, ao, 0.5);
  vec3 L = albedo * (1.0 - metal) / M_PI * E, Lsun = vec3(0.0);
  // The Sun and the Moon through the glazing.
  // The scene's shadows (terrain, things, clouds) are looked up only where a beam gets in through the glazing: most
  // of the cabin faces away from the Sun or sits in the airframe's own shade.
  Surface s = Surface(albedo, metal, rough, 0.0, 0.0, ao, vec3(0.0));
  float nls = dot(nb, sunB);
  if (nls > 0.0 && sunDir.y > -0.05) {
    float open = glazing(v_body + nb * 0.002, sunB, max(sunDir.w, 0.0046));
    if (open > 0.0) Lsun = pbrLight(s, n, V, sunDir.xyz, sunHere(v_pos) * (open * terrainShadow(v_pos).x * cloudShadow(v_pos, sunDir.xyz) * ${GLASS_T.toFixed(2)})) * ex;
  }
  if (dot(nb, moonB) > 0.0 && moonDir.y > 0.0) {
    float open = glazing(v_body + nb * 0.002, moonB, 0.0046);
    if (open > 0.0) L += pbrLight(s, n, V, moonDir.xyz, moonE.rgb * (open * terrainShadow(v_pos).y * ${GLASS_T.toFixed(2)})) * ex;
  }
  // Gloss: what the surface mirrors, a window's sky or the cabin.
  if (rough < 0.6 || metal > 0.5) {
    vec3 Rb = reflect(-Vb, nb);
    float F0 = mix(0.04, 0.8, metal), F = F0 + (1.0 - F0) * pow(1.0 - max(dot(nb, Vb), 0.0), 5.0);
    float open = glazing(v_body, Rb, 0.02 + rough * 0.5);
    vec3 env = pbrEnvironment(M * Rb, rough) * ${GLASS_T.toFixed(2)};
    L += F * (1.0 - rough) * mix(vec3(1.0), albedo, metal) * (env * open + CABIN_L(v_fill) * (1.0 - open)) * ao;
  }
  // A lamp's lens: the luminance that gives its intensity over its area (emit = 1 / area, m-2).
  if (emit > 0.0) L += WARM * (inst == 1 ? u_light.y : u_light.x) * emit * ex;
  // The illuminant the eye adapts to here: the windows' light and the lamps' together.
  o = finish(adapt(L, Lsun, v_fill + lamps), 1.0);
}`.replace(/CABIN_L\(([^)]+)\)/g, `($1 * ${(CABIN_ALBEDO / Math.PI).toFixed(4)})`);

/**
 * The eye's adaptation to the cabin, as a gain on the cabin's luminance. The frame's exposure is set for the world
 * outside (gfx/light.js). The cabin's own adapting luminance is its mean reflectance under the light that gets in:
 * `skyLux` and `sunLux` (horizontal sky illuminance and the Sun's beam, lux) through glazing that the point sees over
 * about a twenty-fifth of its hemisphere (ESTIMATE: the panel faces aft, away from the windscreen), plus the lamps' `lampLux` on the panel. The eye, glancing between the
 * two, adapts 70 % of the way in log luminance (CHOSEN: with less the shaded panel's white marks sit under a
 * mid grey and are hard to read; with all of it the cabin looks floodlit), never below the outside exposure and never
 * by more than 3.5 stops. Pure; tested.
 */
export function adaptation(skyLux, sunLux, lampLux, exposure) {
  const outside = 0.18 / Math.max(exposure, 1e-12);                                  // the luminance shown at mid grey
  const cabin = CABIN_ALBEDO / Math.PI * (0.04 * (skyLux + 0.3 * sunLux) + lampLux);
  return Math.max(1, Math.min(11.3, Math.pow(outside / Math.max(cabin, 1e-9), 0.7)));
}

/** The cockpit renderer. draw(f, model, vp, vehicle) draws both passes with the frame's light. */
export function createC172Cockpit(gl) {
  const prog = program(gl, VS, FS);
  const vao = gl.createVertexArray(), vbo = gl.createBuffer(), ebo = gl.createBuffer();
  // The attributes' locations need the linked program: asked at the first draw, so a cabin made at boot (`prepare`)
  // is linked by the renderer's warm-up (gfx/gl.js warmPrograms) and not waited for here.
  let wired = false;
  const wire = () => {
    if (wired) return;
    wired = true;
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    for (const [name, size, at] of [["a_pos", 3, 0], ["a_normal", 3, 12], ["a_uv", 2, 24], ["a_misc", 4, 32]]) {
      const loc = gl.getAttribLocation(prog.p, name);
      if (loc >= 0) { gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 48, at); }
    }
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ebo);
    gl.bindVertexArray(null);
  };
  const stats = { triangles: 0, vertices: 0, drawCalls: 0, uploads: 0, uploadedCells: 0, textureBytes: 0, vertexBytes: 0, lights: 0, gain: 1 };
  let opaqueN = 0, glassN = 0, lod = null, tex = null, texS = 0;
  const upload = (mesh) => {
    const v = mesh.v, n = v.length / 12, opaque = [], glass = [];
    for (let i = 0; i < mesh.idx.length; i += 3) {
      const m = Math.round(v[mesh.idx[i] * 12 + 8]);
      (m === MAT.glass || m === MAT.window ? glass : opaque).push(mesh.idx[i], mesh.idx[i + 1], mesh.idx[i + 2]);
    }
    const all = new Uint32Array(opaque.length + glass.length);
    all.set(opaque, 0); all.set(glass, opaque.length);
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo); gl.bufferData(gl.ARRAY_BUFFER, v instanceof Float32Array ? v : new Float32Array(v), gl.STATIC_DRAW);
    gl.bindVertexArray(vao); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ebo); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, all, gl.STATIC_DRAW); gl.bindVertexArray(null);
    opaqueN = opaque.length; glassN = glass.length;
    stats.triangles = mesh.idx.length / 3; stats.vertices = n; stats.vertexBytes = n * 48 + all.byteLength;
  };
  // The faces' atlas: one channel, a full mip chain, uploaded once per size. 512-pixel cells on the high tier (a face
  // leaned into fills more than 256 pixels), 256 below.
  const atlas = (S) => {
    if (tex && texS === S) return;
    const data = buildAtlas(S), N = GRID * S;
    if (tex) gl.deleteTexture(tex);
    tex = gl.createTexture(); texS = S;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    const levels = Math.floor(Math.log2(N)) + 1;
    gl.texStorage2D(gl.TEXTURE_2D, levels, gl.R8, N, N);
    if (data) {
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, N, N, gl.RED, gl.UNSIGNED_BYTE, data);
      gl.generateMipmap(gl.TEXTURE_2D);
    }
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const aniso = gl.getExtension("EXT_texture_filter_anisotropic");
    if (aniso) gl.texParameterf(gl.TEXTURE_2D, aniso.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(8, gl.getParameter(aniso.MAX_TEXTURE_MAX_ANISOTROPY_EXT)));
    gl.bindTexture(gl.TEXTURE_2D, null);
    stats.textureBytes = Math.round(N * N * 4 / 3); stats.uploads++;
  };
  const state = new Float32Array(4 * STATE_VEC4), parts = new Float32Array(16 * PARTS.count);
  const LUMA = [0.2126, 0.7152, 0.0722], lum = (c) => c[0] * LUMA[0] + c[1] * LUMA[1] + c[2] * LUMA[2];
  // The sampler's unit: one past the page's shared units (gfx/gl.js UNITS), so no shared binding is disturbed.
  const FACE_UNIT = 2;
  return {
    stats,
    get lod() { return lod; },
    /**
     * `veh`: the frame's vehicle (readings, systems, controls, date, lights 0..1 or null for the pilot's own hand on
     * the dimmer). `tier`: "low" | "medium" | "high".
     */
    /** The cabin's mesh and faces for `tier`, made now (at boot) rather than at the first draw. */
    prepare(tier) {
      if (lod !== tier) { upload(buildCabin(tier)); lod = tier; }
      atlas(tier === "high" ? 512 : 256);
    },
    draw(f, model, vp, veh, tier) {
      wire();
      this.prepare(tier);
      instrumentState(veh.readings ?? null, veh.systems ?? null, veh.date ?? null, state);
      partTransforms(veh.controls ?? {}, veh.readings ?? {}, parts);
      const L = f.light ?? {}, exposure = f.exposure ?? 1;
      const skyLux = L.skyE ? lum(L.skyE) : 0, sunUp = L.sunDir ? Math.max(L.sunDir[1], 0) : 0, sunLux = L.sunE ? lum(L.sunE) : 0;
      // The dimmer. A pilot turns the panel lights up as the cabin darkens: full by the time the windows give the panel
      // under 5 lux, off above 50 (CHOSEN; about the illuminances of deep twilight and of sunset on a shaded panel).
      const ambient = 0.10 * (skyLux + 0.3 * sunLux * sunUp);
      const auto = Math.max(0, Math.min(1, (Math.log10(50) - Math.log10(Math.max(ambient, 1e-6))) / (Math.log10(50) - Math.log10(5))));
      // And no further than the eye wants: adapted to the night outside (the frame's exposure), the faces' white marks
      // (reflectance 0.8) are set under mid grey (pre-exposed luminance 0.1 before the cabin gain, CHOSEN 12 December 2026; 0.3 lit the whole panel as by day), not to a glare that would cost
      // the view outside. In deep night that is a small fraction of the lamps' full output, as a real dimmer is set.
      const fullLux = LAMPS.floodCd * LAMPS.flood.length / (0.25 * 0.25) * 0.5;    // on the faces, a quarter of a metre below
      const comfort = Math.min(1, 0.1 * Math.PI / 0.8 / Math.max(exposure, 1e-12) / fullLux);
      const dim = veh.lights ?? auto * comfort;
      const flood = LAMPS.floodCd * dim, dome = LAMPS.domeCd * (veh.dome ?? 0);
      const lampLux = fullLux * dim;
      const gain = adaptation(skyLux, sunLux * sunUp, lampLux, exposure);
      stats.lights = dim; stats.gain = gain;
      // The Sun's flux entering through the glazing, spread over the cabin's surfaces after one reflection.
      let enter = 0;
      if (L.sunDir && sunLux > 0) {
        const m = model, sb = [0, 1, 2].map((k) => m[k * 4] * L.sunDir[0] + m[k * 4 + 1] * L.sunDir[1] + m[k * 4 + 2] * L.sunDir[2]);
        for (const w of WINDOWS) enter += w.area * Math.max(0, w.normal[0] * sb[0] + w.normal[1] * sb[1] + w.normal[2] * sb[2]) * (w.sunShare ?? 1);
      }
      const k = enter * GLASS_T * CABIN_ALBEDO / (1 - CABIN_ALBEDO) / CABIN_AREA * (L.cloudBeam ?? 1);
      gl.useProgram(prog.p);
      gl.activeTexture(gl.TEXTURE0 + FACE_UNIT); gl.bindTexture(gl.TEXTURE_2D, tex); gl.uniform1i(prog.uniforms.u_faces, FACE_UNIT);
      gl.uniformMatrix4fv(prog.uniforms.u_model, false, model);
      gl.uniformMatrix4fv(prog.uniforms.u_vp, false, vp);
      gl.uniformMatrix4fv(prog.uniforms["u_part[0]"], false, parts);
      gl.uniform4fv(prog.uniforms["u_i[0]"], state);
      gl.uniform4f(prog.uniforms.u_bounce, (L.sunE?.[0] ?? 0) * k, (L.sunE?.[1] ?? 0) * k, (L.sunE?.[2] ?? 0) * k, 0);
      gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.depthMask(true); gl.enable(gl.CULL_FACE); gl.cullFace(gl.BACK); gl.disable(gl.BLEND);
      gl.depthRange(0, 0.0005);
      gl.bindVertexArray(vao);
      gl.uniform4f(prog.uniforms.u_light, flood, dome, 0, gain);
      gl.drawElements(gl.TRIANGLES, opaqueN, gl.UNSIGNED_INT, 0);
      // The glass: what it reflects is added, what is behind it is multiplied by its alpha.
      gl.uniform4f(prog.uniforms.u_light, flood, dome, 1, gain);
      gl.disable(gl.CULL_FACE); gl.enable(gl.BLEND); gl.blendFuncSeparate(gl.ONE, gl.SRC_ALPHA, gl.ZERO, gl.ONE); gl.depthMask(false);
      gl.drawElements(gl.TRIANGLES, glassN, gl.UNSIGNED_INT, opaqueN * 4);
      gl.disable(gl.BLEND); gl.depthMask(true); gl.blendFunc(gl.ONE, gl.ZERO);
      gl.bindVertexArray(null); gl.activeTexture(gl.TEXTURE0);
      gl.depthRange(0, 1);
      stats.drawCalls = 2;
    },
    atlasStats: () => ({ cells: 0, redrawn: 0 }),
  };
}
