// The same C172 parts, atlas and animation graph as the WebGPU flight.
// WebGL batches the cockpit into an opaque draw and a glass draw.
//
// Light. Nothing here is a colour chosen for an hour of the day. A cabin surface receives:
//   - the sky and the ground through each window: the window is a polygon of uniform luminance (the sky-view table
//     along the directions through it, the ground's luminance below the horizon), and its irradiance at a point is
//     Lambert's polygon formula, evaluated per vertex. The glazing passes GLASS_T of it;
//   - the Sun's (and the Moon's) beam where the ray towards it leaves through a window and is not stopped by the
//     glareshield or the wing, per fragment, with the terrain's and the clouds' shadow of the scene;
//   - what the cabin's own surfaces send back (one bounce: the windows' light and the Sun's entering flux spread over
//     the interior);
//   - the overhead flood, instrument post lights and dome lamp: point sources of stated intensity (cd), dimmed by
//     `lights` (0..1), whose lenses are drawn as emitters of the matching luminance.
// Each instrument's cover glass reflects the windows behind the pilot by Fresnel's law.
// The eye looking into the cabin from under a bright sky adapts part of the way to the cabin (u_light.w, computed in
// `adaptation` below from the same illuminances): local adaptation, the reason a pilot can read a shaded panel.
import { program } from "../render.js";
import { FRAME_GLSL, COMMON_GLSL, SKY_VIEW, SKY_ATLAS } from "../gfx/shading.js";
import { PBR_GLSL } from "../gfx/model.js";
import { VERT_BYTES } from "../lab/hero/aircraft/geom/pack.js";
import { ATLAS } from "../lab/hero/aircraft/c172/cockpit/panel-layout.js";
import { attachModel } from "../lab/hero/aircraft/c172/build.js";
import { buildCockpitBatches, MAX_MATERIALS, MAX_POSES, SURFACE, FINISH } from "./c172-batches.js";
import { lights as panelLights } from "../lab/hero/aircraft/c172/cockpit/panel.js";
import { uploadCellMips } from "./c172-mips.js";
import { c172State } from "./c172-state.js";
import { WINDOWS, BLOCKERS, GLARESHIELD_TOP, LAMPS, COMPASS, IN, at } from "./c172-geometry.js";

/** Transmittance of the acrylic glazing at normal incidence (clear 3 mm cast acrylic, 0.92). */
export const GLASS_T = 0.92;
/** Mean reflectance of the cabin's surfaces, for the bounce (grey plastic, carpet, vinyl, dark panel; ESTIMATE). */
export const CABIN_ALBEDO = 0.22;
/** The cabin's interior surface area, m2 (ESTIMATE from the mesh: floor, walls, roof, panel, seats). */
export const CABIN_AREA = 14;

const v3 = (p) => `vec3(${p.map((x) => x.toFixed(4)).join(", ")})`;
const quads = (name, list) => `const vec3 ${name}[${Math.max(1, list.length) * 4}] = vec3[${Math.max(1, list.length) * 4}](${(list.length ? list : [{ quad: [[0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0]] }]).flatMap((w) => w.quad.map(v3)).join(", ")});`;

const { panelFlood: [floodLamp], panelPosts } = panelLights();
const toPage = ([x, y, z]) => [x, z, -y];
// Same soft beam edges as the WebGPU lamp pass. The posts share a hood
// orientation, colour and intensity across the panel.
const coneEdges = lamp => [1.25, 0.6].map(f => Math.cos(lamp.beamDeg * Math.PI / 360 * f).toFixed(6)).join(", ");
const VS = `#version 300 es
precision highp float;
in vec3 a_pos; in vec2 a_normal; in vec2 a_uv; in vec4 a_misc;
${FRAME_GLSL}
uniform highp sampler2D u_sky;
uniform mat4 u_model; uniform mat4 u_vp;
struct Material { vec4 tint; vec4 properties; };
layout(std140) uniform Materials { Material u_mat[${MAX_MATERIALS}]; };
layout(std140) uniform Poses { mat4 u_part[${MAX_POSES}]; };
out vec3 v_pos; out vec3 v_normal; out vec2 v_uv; out vec3 v_body; out vec3 v_bodyN; out vec3 v_sky; out vec3 v_fill;
flat out vec2 v_finish; out vec3 v_local; out vec3 v_restN; flat out vec4 v_tint; flat out vec3 v_ids; out float v_ao;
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
  vec3 normal = vec3(a_normal, 1.0 - abs(a_normal.x) - abs(a_normal.y));
  if (normal.z < 0.0) normal.xy = (1.0 - abs(normal.yx)) * mix(vec2(-1.0), vec2(1.0), step(vec2(0.0), normal.xy));
  vec3 p = (P * vec4(a_pos, 1.0)).xyz, nb = mat3(P) * normalize(normal);
  // Poses are in the model frame (forward, up, right). The page and
  // the window lighting use forward, right, down.
  p = vec3(p.x, p.z, -p.y); nb = vec3(nb.x, nb.z, -nb.y);
  Material m = u_mat[int(a_misc.x)];
  v_finish = m.properties.zw;
  // Anchor the grain in the part's rest frame even when a control moves.
  v_local = a_pos; v_restN = normal;
  v_tint = m.tint; v_ids = vec3(a_misc.w, m.properties.xy); v_ao = a_misc.y / 255.0;
  v_body = p; v_bodyN = nb;
  v_pos = (u_model * vec4(p, 1.0)).xyz; v_normal = mat3(u_model) * nb; v_uv = a_uv;
  gl_Position = u_vp * vec4(p, 1.0);
  if (int(a_misc.w) == ${SURFACE.exterior}) {
    v_sky = vec3(0.0); v_fill = vec3(0.0); return;
  }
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
}`;

const FS = `#version 300 es
precision highp float;
in vec3 v_pos; in vec3 v_normal; in vec2 v_uv; in vec3 v_body; in vec3 v_bodyN; in vec3 v_sky; in vec3 v_fill;
flat in vec2 v_finish; in vec3 v_local; in vec3 v_restN; flat in vec4 v_tint; flat in vec3 v_ids; in float v_ao;
${COMMON_GLSL}
${PBR_GLSL}
uniform mat4 u_model;
uniform highp sampler2D u_faces;
uniform vec4 u_light;        // panel flood (cd), dome (cd), 1 to draw the glass pass, the eye's adaptation gain in the cabin
uniform vec4 u_bounce;       // the Sun's light off the cabin's own surfaces: illuminance (lux) rgb; w unused
out vec4 o;
const int NW = ${WINDOWS.length};
${quads("WIN", WINDOWS)}
const int NB = ${BLOCKERS.length};
${quads("BLK", BLOCKERS)}
${quads("GS", [{ quad: GLARESHIELD_TOP }])}
const vec3 FLOOD = ${v3(toPage(floodLamp.position))};
const vec3 BEAM = ${v3(toPage(floodLamp.direction))};
const vec3 POST_BEAM = ${v3(toPage(panelPosts[0].direction))};
const vec3 POSTS[${panelPosts.length}] = vec3[${panelPosts.length}](${panelPosts.map(l => v3(toPage(l.position))).join(", ")});
const vec3 DOME = ${v3(LAMPS.dome)};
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
// The compass housing sits above the dash. Intersect in body metres, so
// the shadow moves with the sun, never the camera. Soften the silhouette
// by the angular radius of the source and a millimetre of edge rounding.
const vec3 caseCentre = ${v3(at(COMPASS.fs, COMPASS.bl, COMPASS.wl))};
const vec3 caseHalf = ${v3(COMPASS.half.map(x => x * IN))};
float compassVisibility(vec3 offset, vec3 d, float rad) {
  vec3 ad = max(abs(d), vec3(0.00001));
  vec3 centre = -offset * mix(vec3(-1.0), vec3(1.0), step(vec3(0.0), d)) / ad;
  vec3 nearT = centre - caseHalf / ad, farT = centre + caseHalf / ad;
  float enter = max(max(nearT.x, nearT.y), nearT.z);
  float leave = min(min(farT.x, farT.y), farT.z);
  if (enter <= 0.0 || leave < 0.0) return 1.0;
  vec3 margin = caseHalf - abs(offset + d * (0.5 * (enter + leave)));
  float pen = 0.001 + rad * enter;
  return 1.0 - smoothstep(-pen, pen, min(min(margin.x, margin.y), margin.z));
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
  vec3 offset = p - caseCentre;
  if (open > 0.0 && offset.z > caseHalf.z && d.z < 0.0) open *= compassVisibility(offset, d, rad);
  return open;
}
vec3 lampE(vec3 p, vec3 nb, bool dial) {
  vec3 E = vec3(0.0);
  if (u_light.x > 0.0) {
    vec3 L = FLOOD - p;
    float d2 = max(dot(L, L), 0.0001);
    L *= inversesqrt(d2);
    float cone = smoothstep(${coneEdges(floodLamp)}, dot(-L, BEAM)) * (1.0 - smoothstep(1.12, 1.6, sqrt(d2)));
    vec2 hit = through(GS[0], GS[1], GS[2], GS[3], p, L);
    if (hit.y > 0.0 && hit.y * hit.y < d2) cone *= 1.0 - smoothstep(-0.01, 0.01, hit.x);
    E += vec3(1.0, 0.25, 0.12) * u_light.x * max(dot(nb, L), 0.0) * cone / d2;
    // A little scattered light and the local pools under the hooded posts.
    // Integrate the posts over a finite emitter to avoid hot pixels.
    // Scattered light in an instrument recess should not also
    // illuminate the door trim or the roof.
    float posts = dial ? 0.50 : 0.045;
    for (int k = 0; k < ${panelPosts.length}; k++) {
      vec3 d = POSTS[k] - p;
      float r2 = dot(d, d);
      if (r2 >= 0.25) continue;
      vec3 l = d * inversesqrt(max(1e-8, r2));
      float beam = smoothstep(${coneEdges(panelPosts[0])}, dot(-l, POST_BEAM));
      float fade = 1.0 - smoothstep(0.35, 0.50, sqrt(r2));
      posts += ${panelPosts[0].candela} * max(dot(l, nb), 0.0) * beam * fade / max(r2, 0.0025);
    }
    E += WARM * posts * u_light.x;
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
  int mat = int(v_ids.x + 0.5);
  bool isGlass = u_light.z > 0.5;
  float footprint = sqrt(length(dFdx(v_local)) * length(dFdy(v_local)));
  vec2 du = dFdx(v_uv) * 0.18, dv = dFdy(v_uv) * 0.18;
  vec3 n = normalize(v_normal), nb = normalize(v_bodyN);
  if (!gl_FrontFacing) { n = -n; nb = -nb; }
  vec3 V = normalize(eyeT.xyz - v_pos);
  mat3 M = mat3(u_model), Mt = transpose(M);
  vec3 Vb = Mt * V, sunB = normalize(Mt * sunDir.xyz), moonB = normalize(Mt * moonDir.xyz);
  float gain = u_light.w, ex = exposure();
  if (mat == ${SURFACE.exterior}) {
    Surface shell = Surface(v_tint.rgb, v_tint.a, v_ids.y, 0.0, 0.0, v_ao, vec3(0.0));
    vec2 vis = terrainShadow(v_pos);
    vec3 sun = sunHere(v_pos) * cloudShadow(v_pos, sunDir.xyz);
    vec3 sky = skyHere(v_pos);
    vec3 ground = (sky + sun * max(sunDir.y, 0.0) + moonE.rgb * max(moonDir.y, 0.0)) * skyE.w;
    vec3 airframe = pbrLight(shell, n, V, sunDir.xyz, sun * vis.x)
                  + pbrLight(shell, n, V, moonDir.xyz, moonE.rgb * vis.y);
    o = finish(airframe * ex + pbrAmbient(shell, n, V, mix(ground, sky, 0.5 + 0.5 * n.y)), 1.0);
    return;
  }
  if (isGlass) {
    // Glass adds what it reflects (Schlick, n = 1.49) and passes the rest (the blend multiplies what is behind by a).
    vec3 Rb = reflect(-Vb, nb);
    float F = 0.039 + 0.961 * pow(1.0 - max(dot(nb, Vb), 0.0), 5.0);
    vec3 L = vec3(0.0);
    if (mat == ${SURFACE.window}) {
      // The windscreen and the windows mirror the cabin. The one bright thing in it is the glareshield under the Sun.
      vec2 h = through(GS[0], GS[1], GS[2], GS[3], v_body, Rb);
      if (h.x > 0.0) {
        vec3 hp = v_body + Rb * h.y;
        vec3 E = sunHere(v_pos) * max(-sunB.z, 0.0) * glazing(hp + vec3(0.0, 0.0, -0.004), sunB, sunDir.w) * terrainShadow(v_pos).x * cloudShadow(v_pos, sunDir.xyz) * ${GLASS_T.toFixed(2)};
        L = F * 0.045 / M_PI * (E * ex + v_fill * 0.5) * smoothstep(0.0, 0.03, h.x);
      }
      o = vec4(min(L, vec3(60000.0)), F);
      return;
    }
    // An instrument's cover glass mirrors what is behind the pilot: a window's sky, or the dim cabin.
    float open = glazing(v_body, Rb, 0.01);
    vec3 env = pbrEnvironment(M * Rb, 0.05) * ${GLASS_T.toFixed(2)};
    L = F * (env * open + CABIN_L(v_fill) * (1.0 - open));
    o = vec4(min(adapt(L, vec3(0.0), v_fill), vec3(60000.0)), 0.0);
    return;
  }
  vec3 albedo = v_tint.rgb, discharge = vec3(0.0);
  float rough = v_ids.y, metal = max(v_tint.a, 0.0);
  if (mat == ${SURFACE.art} || mat == ${SURFACE.display}) {
    // Match the four-tap rotated footprint of the WebGPU instrument atlas.
    vec2 a = du + dv * 0.5, b = dv - du * 0.5;
    albedo = 0.25 * (textureGrad(u_faces, v_uv + a, 2.0 * du, 2.0 * dv)
                   + textureGrad(u_faces, v_uv - a, 2.0 * du, 2.0 * dv)
                   + textureGrad(u_faces, v_uv + b, 2.0 * du, 2.0 * dv)
                   + textureGrad(u_faces, v_uv - b, 2.0 * du, 2.0 * dv)).rgb;
    if (mat == ${SURFACE.display}) {
      float lit = smoothstep(0.015, 0.12, albedo.r - albedo.g);
      discharge = lit * albedo;
      albedo = mix(albedo, vec3(0.006), lit);
    }
  } else if (mat == ${SURFACE.solid} && v_finish.x > 0.5) {
    int grain = int(v_finish.x);
    vec3 ab = abs(v_restN);
    vec2 su = ab.x > ab.y && ab.x > ab.z ? v_local.yz : ab.y > ab.z ? v_local.xz : v_local.xy;
    vec2 freq = grain == ${FINISH.brushed} ? vec2(12.0, 2100.0) :
        vec2(grain == ${FINISH.pebble} || grain == ${FINISH.grip} ? 1500.0 : 900.0);
    float fade = clamp(1.6 - footprint * freq.y * 1.2, 0.0, 1.0);
    float variation = (vnoise(su * freq) - 0.5) * fade;
    if (grain == ${FINISH.fabric}) variation += 0.16 * sin(6900.0 * su.x) * sin(6900.0 * su.y) * fade;
    if (grain == ${FINISH.grip}) {
      float wear = smoothstep(0.095, 0.155, v_uv.x) * (0.72 + 0.28 * vnoise(su * 84.0));
      variation *= 1.0 - 0.65 * wear;
      rough -= 0.15 * wear;
    }
    albedo *= 1.0 + 0.19 * variation;
    rough = clamp(rough + variation * 0.1, 0.04, 1.0);
  }
  float ao = clamp(v_ao, 0.0, 1.0);
  // The case also blocks a patch of the diffuse sky immediately under it.
  vec3 toCase = caseCentre - v_body;
  float r2 = caseHalf.y * caseHalf.y;
  if (-toCase.z > caseHalf.z && nb.z < -0.5) {
    ao *= 1.0 - max(dot(nb, normalize(toCase)), 0.0) * r2 / (r2 + dot(toCase, toCase));
  }
  // Illuminance, pre-exposed. The windows (per vertex, with the mesh's normal), the bounce, the lamps.
  vec3 fillE = v_fill * (${CABIN_ALBEDO.toFixed(2)} / (1.0 - ${CABIN_ALBEDO.toFixed(2)})) * 0.35 + u_bounce.rgb * ex;
  vec3 lamps = lampE(v_body, nb, mat == ${SURFACE.art}) * ex;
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
  // Fade the reflected lobe continuously. A hard cutoff at 0.6 turns
  // small changes in vinyl roughness into bright moving speckles.
  float gloss = max(metal, 1.0 - smoothstep(0.46, 0.72, rough));
  if (gloss > 0.0) {
    vec3 Rb = reflect(-Vb, nb);
    float F0 = mix(0.04 * (1.0 - v_finish.y), 0.8, metal), F = F0 + (1.0 - F0) * pow(1.0 - max(dot(nb, Vb), 0.0), 5.0);
    float open = glazing(v_body, Rb, 0.02 + rough * 0.5);
    vec3 env = pbrEnvironment(M * Rb, rough) * ${GLASS_T.toFixed(2)};
    L += gloss * F * (1.0 - rough) * mix(vec3(1.0), albedo, metal) * (env * open + CABIN_L(v_fill) * (1.0 - open)) * ao;
  }
  if (mat == ${SURFACE.lamp}) L += albedo * v_ids.z * u_light.x / ${floodLamp.candela.toFixed(4)} * ex;
  // The illuminant the eye adapts to here: the windows' light and the lamps' together.
  vec3 adapted = adapt(L, Lsun, v_fill + lamps);
  adapted += discharge * 0.52;
  o = finish(adapted, 1.0);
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
export function createC172Cockpit(gl, detail = 1) {
  const prog = program(gl, VS, FS);
  const poseBuffer = gl.createBuffer(), poses = new Float32Array(16 * MAX_POSES);
  poses[0] = poses[5] = poses[10] = poses[15] = 1;
  const POSE_BINDING = 2, MATERIAL_BINDING = 3, materialBuffer = gl.createBuffer();
  gl.bindBuffer(gl.UNIFORM_BUFFER, poseBuffer);
  gl.bufferData(gl.UNIFORM_BUFFER, poses.byteLength, gl.DYNAMIC_DRAW);
  const vao = gl.createVertexArray(), vbo = gl.createBuffer(), ebo = gl.createBuffer();
  // The attributes' locations need the linked program: asked at the first draw, so a cabin made at boot (`prepare`)
  // is linked by the renderer's warm-up (gfx/gl.js warmPrograms) and not waited for here.
  let wired = false;
  const wire = () => {
    if (wired) return;
    gl.uniformBlockBinding(prog.p, gl.getUniformBlockIndex(prog.p, "Poses"), POSE_BINDING);
    gl.uniformBlockBinding(prog.p, gl.getUniformBlockIndex(prog.p, "Materials"), MATERIAL_BINDING);
    wired = true;
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    for (const [name, size, at, type, normalized] of [
      ["a_pos", 3, 0, gl.FLOAT, false], ["a_normal", 2, 12, gl.SHORT, true],
      ["a_uv", 2, 16, gl.FLOAT, false], ["a_misc", 4, 28, gl.UNSIGNED_BYTE, false],
    ]) {
      const loc = gl.getAttribLocation(prog.p, name);
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, size, type, normalized, VERT_BYTES, at);
    }
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ebo);
    gl.bindVertexArray(null);
  };
  const stats = { triangles: 0, vertices: 0, drawCalls: 0, uploads: 0, uploadedCells: 0, textureBytes: 0, vertexBytes: 0, lights: 0, gain: 1 };
  const FACE_UNIT = 2, tex = gl.createTexture();
  let opaqueN, glassN, rig, updateArt, cells, levels;
  const LUMA = [0.2126, 0.7152, 0.0722], lum = (c) => c[0] * LUMA[0] + c[1] * LUMA[1] + c[2] * LUMA[2];

  return {
    stats,
    prepare(prepared) {
      if (rig) return;
      const { vertices, indices, opaque, materials, ...animation } = prepared ?? buildCockpitBatches(detail);
      // Don't retain a second copy of the mesh on the CPU.
      rig = attachModel(animation);
      gl.bindBuffer(gl.UNIFORM_BUFFER, materialBuffer);
      gl.bufferData(gl.UNIFORM_BUFFER, materials, gl.STATIC_DRAW);
      gl.bindBuffer(gl.ARRAY_BUFFER, vbo); gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.STATIC_DRAW);
      gl.bindVertexArray(vao); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ebo);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW); gl.bindVertexArray(null);
      opaqueN = opaque; glassN = indices.length - opaque;
      stats.triangles = indices.length / 3; stats.vertices = vertices.byteLength / VERT_BYTES;
      stats.vertexBytes = vertices.byteLength + indices.byteLength + materials.byteLength + poses.byteLength;
      let scale = detail < 1 ? 0.5 : 1;
      const limit = gl.getParameter(gl.MAX_TEXTURE_SIZE);
      while (scale * Math.max(ATLAS.width, ATLAS.height) > limit) scale *= 0.5;
      const art = rig.meta.art({ scale });
      updateArt = art.update; cells = Object.keys(art.cells).length;
      gl.bindTexture(gl.TEXTURE_2D, tex);
      levels = 1 + Math.floor(Math.log2(Math.max(art.width, art.height)));
      gl.texStorage2D(gl.TEXTURE_2D, levels, gl.SRGB8_ALPHA8, art.width, art.height);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, art.canvas);
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      const aniso = gl.getExtension("EXT_texture_filter_anisotropic");
      if (aniso) gl.texParameterf(gl.TEXTURE_2D, aniso.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(8, gl.getParameter(aniso.MAX_TEXTURE_MAX_ANISOTROPY_EXT)));
      gl.bindTexture(gl.TEXTURE_2D, null);
      stats.textureBytes = Math.round(art.width * art.height * 4 * 4 / 3); stats.uploads++;
    },
    draw(f, model, vp, veh) {
      wire();
      const state = c172State(veh, f.light?.lightsOn > 0.5);
      const matrices = rig.pose(state);
      for (let i = 0; i < rig.parts.length; i++) poses.set(matrices[rig.parts[i].name], 16 * (i + 1));
      gl.bindBufferBase(gl.UNIFORM_BUFFER, MATERIAL_BINDING, materialBuffer);
      gl.bindBufferBase(gl.UNIFORM_BUFFER, POSE_BINDING, poseBuffer);
      gl.bufferSubData(gl.UNIFORM_BUFFER, 0, poses, 0, (rig.parts.length + 1) * 16);
      const L = f.light ?? {}, exposure = f.exposure ?? 1;
      const skyLux = L.skyE ? lum(L.skyE) : 0, sunUp = L.sunDir ? Math.max(L.sunDir[1], 0) : 0, sunLux = L.sunE ? lum(L.sunE) : 0;
      // The dimmer. A pilot turns the panel lights up as the cabin darkens: full by the time the windows give the panel
      // under 5 lux, off above 50 (CHOSEN; about the illuminances of deep twilight and of sunset on a shaded panel).
      const ambient = 0.10 * (skyLux + 0.3 * sunLux * sunUp);
      const auto = Math.max(0, Math.min(1, (Math.log10(50) - Math.log10(Math.max(ambient, 1e-6))) / (Math.log10(50) - Math.log10(5))));
      // And no further than the eye wants: adapted to the night outside (the frame's exposure), the faces' white marks
      // (reflectance 0.8) are set under mid grey (pre-exposed luminance 0.13 before the cabin gain, CHOSEN 12 December 2026; 0.3 lit the whole panel as by day), not to a glare that would cost
      // the view outside. In deep night that is a small fraction of the lamps' full output, as a real dimmer is set.
      const fullLux = floodLamp.candela / (0.75 * 0.75);    // centre of the panel
      const comfort = Math.min(1, 0.13 * Math.PI / 0.8 / Math.max(exposure, 1e-12) / fullLux);
      const dim = (veh.systems?.volts ?? 28) < 18 ? 0 : veh.lights ?? auto * comfort;
      const flood = floodLamp.candela * dim, dome = LAMPS.domeCd * (veh.dome ?? 0);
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
      updateArt(state, (canvas, x, y) => {
        uploadCellMips(canvas, x, y, levels, (src, u, v, level) => {
          gl.texSubImage2D(gl.TEXTURE_2D, level, u, v, gl.RGBA, gl.UNSIGNED_BYTE, src);
        });
        stats.uploadedCells++;
      });
      gl.uniform4f(prog.uniforms.u_bounce, (L.sunE?.[0] ?? 0) * k, (L.sunE?.[1] ?? 0) * k, (L.sunE?.[2] ?? 0) * k, 0);
      gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.depthMask(true); gl.enable(gl.CULL_FACE); gl.cullFace(gl.BACK); gl.disable(gl.BLEND);
      gl.depthRange(0, f.drawCabin ? 1 : 0.0005);
      gl.bindVertexArray(vao);
      gl.uniform4f(prog.uniforms.u_light, flood, dome, 0, gain);
      gl.drawElements(gl.TRIANGLES, opaqueN, gl.UNSIGNED_INT, 0);
      // The glass: what it reflects is added, what is behind it is attenuated by Fresnel opacity.
      gl.uniform4f(prog.uniforms.u_light, flood, dome, 1, gain);
      gl.disable(gl.CULL_FACE); gl.enable(gl.BLEND); gl.blendFuncSeparate(gl.ONE, gl.ONE_MINUS_SRC_ALPHA, f.drawCabin ? gl.ONE : gl.ZERO, f.drawCabin ? gl.ONE_MINUS_SRC_ALPHA : gl.ONE); gl.depthMask(false);
      gl.drawElements(gl.TRIANGLES, glassN, gl.UNSIGNED_INT, opaqueN * 4);
      gl.disable(gl.BLEND); gl.depthMask(true); gl.blendFunc(gl.ONE, gl.ZERO);
      gl.bindVertexArray(null); gl.activeTexture(gl.TEXTURE0);
      gl.depthRange(0, 1);
      stats.drawCalls = 2;
    },
    atlasStats: () => ({ cells, redrawn: stats.uploadedCells }),
  };
}
