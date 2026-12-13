// Cloud layer: volumetric fair-weather cumulus. Procedural (where the clouds are is not weather data): the
// parameters a METAR would set (base, tops, coverage, wind) are `CLOUDS` in render.js, from gfx/cloudnoise.js.
//
// Medium and high tiers: a ray march through the layer between two spheres (base and top on the curved Earth) at a
// fraction of the scene's resolution, then a temporal resolve, then a composite into the scene. Sources [S15], [H16]
// in gfx/cloudnoise.js:
//   Density: the plan's coverage (gfx/shading.js cloudCoverage: where columns stand) x a cumulus height profile
//     (rounded base, top rising with the column's coverage), carving the 3D Perlin-Worley shape noise by the
//     coverage (remap, [S15]) and eroding edges with its Worley octaves; the noise tile is 3.1 km and drifts with the
//     wind. One sample costs 2 texture reads (plan, shape) plus 1 for erosion near the eye.
//   Light: per sample, the optical depth towards the Sun (or the Moon at night) over `light` steps at growing
//     distances (a cone, 40 m to 640 m); in-scattering by the dual-lobe Henyey-Greenstein phase with three octaves
//     of multiple scattering (extinction, contribution and anisotropy halved each octave: a = b = c = 0.5 [H16]),
//     with Schneider's powder term on the first octave (half strength, CHOSEN) so sunward edges are not too bright;
//     ambient from the sky illuminance (darker towards the base) and from the ground below; each step's scattering
//     integrated analytically [H16] so thick steps neither gain nor lose energy; aerial perspective applied at the
//     transmittance-weighted depth.
//   Sampling: `steps` steps over at most 30 km of ray, offset per pixel and per frame by interleaved gradient noise
//     (Jimenez 2014) and a Halton (2, 3) sub-pixel jitter of the low-resolution grid; stops when transmittance < 1 %.
//   Temporal resolve: last frame's clouds reprojected through their depth (previous view-projection), clamped to
//     the current 3 x 3 neighbourhood's range (against ghosting), blended 85 % history. Reset on a jump (snap).
//   Composite: bilinear from the resolved texture (RGBA16F is filterable in WebGL2), premultiplied. When the eye is
//     below the base, only where nothing was drawn (depth at the far plane), so trees and hills in front of distant
//     clouds keep them behind; at or above the base, over everything (the ground is always below the clouds).
// Low tier: a 2.5D sheet at mid-layer with soft edges (the plan's smooth coverage), lit by two-stream slab
// reflectance and transmittance (Bohren 1987) and a forward lobe at thin edges. Shadows on ground and water on every
// tier come from the same plan (gfx/shading.js cloudShadow).
import { program } from "../render.js";
import { COMMON_GLSL, FRAME_GLSL, COVERAGE_OCTAVES } from "../gfx/shading.js";
import { FULLSCREEN_VS, fullscreen, texture2d, target, UNITS } from "../gfx/gl.js";
import { CLOUD_PHASE_GLSL } from "../gfx/cloudnoise.js";
import { texgen } from "../gfx/texgen.js";
import { SOLAR_ILLUMINANCE } from "../gfx/atmosphere.js";
import { MOON_TINT } from "../gfx/light.js";

export const SHAPE_SIZE = 48, SHAPE_TILE = 3100;      // voxels per side; metres per tile (CHOSEN: towers about 800 m across)
/**
 * Light from the lit towns below onto the clouds' bases at night: the upward illuminance of a wide plane of luminance
 * L is pi L. L CHOSEN 0.012 cd/m2, the region's mean: built-up land's own glow (terrain, 0.04 impervious^2) over this
 * tile's mix of land, plus the street lights' pools (about 3 lux under 9 % reflectance on the tenth of the land that is lit
 * street); in the street lamps' warm colour. It is why low clouds over a town glow orange.
 */
export const CITY_LUMINANCE = 0.012;
const CITY_UP = `(atmo.w * ${(Math.PI * CITY_LUMINANCE).toFixed(5)} * vec3(1.18, 0.95, 0.72))`;

// The volume's density at a point: shared by the march and the shadow map.
const DENSITY_GLSL = `
uniform sampler3D u_shape;
float profile(float hf, float cov) {
  // A cumulus: a flat, rounded base and a top that rises with the column's coverage (tall where it is thick).
  float topH = 0.35 + 0.65 * cov;
  return smoothstep(0.0, 0.08, hf) * (1.0 - smoothstep(0.55 * topH, topH, hf));
}
// fp: the sample's footprint (m): a march pixel's width at its distance, or the light step's length. Every noise read
// takes its mip level from it (textureLod): texture()'s own level, from screen derivatives inside the march loop, is
// meaningless there (neighbouring pixels sample other distances) and picked levels at random; and each erosion octave
// fades out once its voxels (14 m, 5 m) are smaller than the footprint, instead of aliasing into specks on distant
// clouds (the "small detached specks" seen on a real GPU, 29 November).
float density(vec3 p, bool erode, bool fine, float fp) {
  float hf = (altitudeOf(p) - cloud.x) / (cloud.y - cloud.x);
  if (hf < 0.0 || hf > 1.0) return 0.0;
  vec3 q = (p + vec3(cloudWind.x, 0.0, cloudWind.y)) / ${SHAPE_TILE}.0;
  const float VOX = ${(SHAPE_TILE / SHAPE_SIZE).toFixed(3)};
  vec4 sn = textureLod(u_shape, q, log2(max(fp / VOX, 1.0)));
  // The plan is read through a warp that grows with height (the shape noise's own octaves, up to 350 m, CHOSEN), so a
  // column's sides lean and bulge instead of rising as a straight extrusion of its outline.
  vec2 warp = (sn.gb - 0.5) * 700.0 * (0.3 + 0.7 * hf);
  // A cumulus is narrower at its flat base than a little above it (its sides curve in to the base, CHOSEN: the column's
  // coverage reduced to 55 % at the base, full by a quarter of the layer), so its edges are not vertical walls.
  float cov = cloudCoverageAt(p.xz + warp, clamp(log2(max(fp / 700.0, 1.0)), 0.0, 5.0)) * mix(0.55, 1.0, smoothstep(0.0, 0.25, hf));
  if (cov < 0.01) return 0.0;
  float w = sn.g * 0.625 + sn.b * 0.25 + sn.a * 0.125;
  float shape = remap(sn.r, w - 1.0, 1.0, 0.0, 1.0);
  float d = clamp(remap(shape * profile(hf, cov), 1.0 - cov, 1.0, 0.0, 1.0), 0.0, 1.0);
  float we = 1.0 - smoothstep(1.0, 3.0, fp / (VOX / 4.7));
  if (erode && d > 0.0 && we > 0.0) {
    vec4 dn = textureLod(u_shape, q * 4.7 + 0.37, log2(max(fp / (VOX / 4.7), 1.0)));
    float e = dn.g * 0.625 + dn.b * 0.25 + dn.a * 0.125;
    // Within 5 km a second, finer octave (a 240 m tile, 5 m voxels: CHOSEN), so a near cloud's edges and the texture
    // inside its outline come from the noise, not from more march resolution; one more read per sample in a cloud.
    float wf = 1.0 - smoothstep(1.0, 3.0, fp / (VOX / 12.9));
    if (fine && wf > 0.0) { vec4 dn2 = textureLod(u_shape, q * 12.9 + 0.71, log2(max(fp / (VOX / 12.9), 1.0))); e = mix(e, e * 0.62 + (dn2.g * 0.625 + dn2.b * 0.25 + dn2.a * 0.125) * 0.38, wf); }
    e = mix(1.0 - e, e, clamp(hf * 3.0, 0.0, 1.0));          // wispy at the base, billowy above
    // Faded with the footprint towards the erosion's mean effect (0.5 x 0.35), so far clouds keep their density.
    d = clamp(remap(d, mix(0.175, e * 0.35, we), 1.0, 0.0, 1.0), 0.0, 1.0);
  }
  return d;
}
`;

// The clouds' shadow on everything below them: the fraction of the Sun's beam that passes the volume (the same density
// the march draws), one ray per texel, addressed by where the ray crosses the reference height (shading.js cloudShadow:
// 35 % up the layer). The map is fixed in the clouds' drifting frame, so the wind costs nothing; it is drawn again
// when the Sun has moved its rays by half a texel at the ground, or the eye has moved an eighth of its side.
// u_map: centre (m, drifting frame), side (m). The beam's total transmission (shading.js cloudTransmission).
const SHADOW_FS = `#version 300 es
precision highp float;
precision highp sampler3D;
in vec2 v_uv;
${COMMON_GLSL}
${CLOUD_PHASE_GLSL}
${DENSITY_GLSL}
uniform vec3 u_map; uniform vec3 u_lightDir; uniform float u_steps; uniform float u_texel;
out vec4 o;
void main() {
  vec2 xz = u_map.xy + (v_uv - 0.5) * u_map.z - cloudWind.xy;
  float mid = cloud.x + 0.35 * (cloud.y - cloud.x);
  vec3 p0 = vec3(xz.x, mid - atmo.y - dot(xz, xz) / (2.0 * EARTH_R), xz.y);
  float s0 = (cloud.x - mid) / u_lightDir.y, s1 = (cloud.y - mid) / u_lightDir.y, ds = (s1 - s0) / u_steps;
  float tau = 0.0;
  for (int i = 0; i < 48; i++) {
    if (float(i) >= u_steps) break;
    float d = density(p0 + u_lightDir * (s0 + (float(i) + 0.5) * ds), false, false, u_texel);
    // The erosion's mean effect (density(), its far-field form): the map's texels are wider than the erosion's voxels.
    tau += clamp(remap(d, 0.175, 1.0, 0.0, 1.0), 0.0, 1.0);
  }
  tau *= cloud.w * ds;
  float t = cloudTransmission(tau * u_lightDir.y, u_lightDir.y);
  o = vec4(t, t, t, 1.0);
}`;

const MARCH_FS = `#version 300 es
precision highp float;
precision highp sampler3D;
in vec2 v_uv;
${COMMON_GLSL}
${CLOUD_PHASE_GLSL}
uniform vec2 u_jitter; uniform float u_steps; uniform float u_lightSteps; uniform float u_frame; uniform float u_pixel;
uniform vec3 u_lightDir; uniform vec3 u_lightE;
layout(location = 0) out vec4 o_col;
layout(location = 1) out vec4 o_depth;
vec2 sphere(vec3 o, vec3 d, float R) {
  float b = dot(o, d), c = dot(o, o) - R * R, h = b * b - c;
  if (h < 0.0) return vec2(1e9, -1e9);
  h = sqrt(h); return vec2(-b - h, -b + h);
}
${DENSITY_GLSL}
float eclipseBeam(float o) { return 1.0 - smoothstep(0.003, 0.02, length(vec2(dFdx(o), dFdy(o)))); }
void main() {
  vec2 uv = v_uv + u_jitter;
  vec3 dir = normalize(camFwd.xyz + mix(camRight.w, camUp.w, uv.x) * camRight.xyz + mix(camFwd.w, misc.x, uv.y) * camUp.xyz);
  vec3 C = vec3(0.0, -(EARTH_R + atmo.y), 0.0), o = eyeT.xyz - C;
  float Rb = EARTH_R + cloud.x, Rt = EARTH_R + cloud.y, r = length(o);
  vec2 tb = sphere(o, dir, Rb), tt = sphere(o, dir, Rt);
  float t0, t1;
  vec2 tg = sphere(o, dir, EARTH_R);
  bool ground = tg.x > 0.0;                                 // the ray meets the sea-level sphere: it ends there
  if (r < Rb) { t0 = ground ? 1.0 : tb.y; t1 = ground ? 0.0 : tt.y; }           // below the base: up through it
  else if (r < Rt) { t0 = 0.0; t1 = tb.x > 0.0 ? tb.x : tt.y; }               // inside: to the base or the top
  else if (tt.x > 0.0) { t0 = tt.x; t1 = tb.x > 0.0 ? tb.x : tt.y; }          // above: in through the top
  else { t0 = 1.0; t1 = 0.0; }
  if (t0 < 0.0) t0 = 0.0;
  t1 = min(t1, t0 + 30000.0);
  // The clouds' extent: 60 km around the eye, as the sky's tables reach.
  vec3 L = vec3(0.0); float T = 1.0, depthW = 0.0, wsum = 0.0;
  if (cloudWind.w > 0.5 && t1 > t0 && t0 < 60000.0) {
    // Steps grow with distance along the ray: sample k (of n) at t0 + len ((k + jitter) / n)^2, so the march is fine
    // where the layer is near (and large on screen) and coarse far away, where the aerial perspective and the pixel's
    // own footprint hide it. Uniform steps over a grazing path through the layer (up to 30 km from just below the base)
    // were 1 km long: wider than a cumulus tower, seen as vertical streaks on the clouds' sides.
    float n = u_steps, len = t1 - t0;
    float jit = fract(ign(gl_FragCoord.xy + 5.588238 * u_frame) );
    float c = dot(dir, u_lightDir);
    float ext = cloud.w;
    for (int i = 0; i < 128; i++) {
      if (float(i) >= n || T < 0.01) break;
      float u0 = (float(i) + jit) / n, u1 = (float(i) + 1.0 + jit) / n;
      float t = t0 + len * u0 * u0, dt = len * (u1 * u1 - u0 * u0);
      vec3 p = eyeT.xyz + dir * t;
      float d = density(p, t < 15000.0, t < 5000.0, max(t * u_pixel, 1.0));
      if (d <= 0.0) continue;
      float sigma = ext * d;
      // Optical depth towards the light: a cone of growing steps.
      float tauL = 0.0, s = 40.0, along = 0.0;
      for (int k = 0; k < 6; k++) {
        if (float(k) >= u_lightSteps) break;
        along += s;
        tauL += ext * density(p + u_lightDir * along, false, false, s) * s;
        s *= 2.0;
      }
      float hf = clamp((altitudeOf(p) - cloud.x) / (cloud.y - cloud.x), 0.0, 1.0);
      // The light's beam where the sample is, not at the eye: through the air above the cloud (the tables'
      // transmittance from the sample's height), so a cloud keeps its sunlight when the eye, below it, is in the haze
      // of sunset, and is lit pink after the Sun has set for the ground.
      vec3 Cp = p - C;
      float lp = length(Cp), rp = RG + max(lp - EARTH_R, 1.0) * 0.001;      // the tables' Earth is 6,360 km
      // The Moon's parallax (gfx/eclipse.js): a sample in the umbra loses the Sun. Outside an eclipse, eclipseOpen is 1.
      float eOpen = eclipseOpen(p);
      vec3 sunP = eclGeom.w < 0.5 ? sunE.rgb : sunFull.rgb * eclipseShown(eOpen), skyP = skyHere(p);
      vec3 Eground = (sunP * max(sunDir.y, 0.0) + moonE.rgb * max(moonDir.y, 0.0) + skyP) * skyE.w + ${CITY_UP};
      vec3 Elight = u_lightE * transmittanceTo(u_trans, rp, dot(u_lightDir, Cp) / lp) * eclipseShown(eOpen);
      if (eclGeom.w > 0.5) Elight *= eclipseBeam(eOpen);
      // Single scattering exactly (the beam, the phase function, the powder term), and everything scattered more than
      // once as the diffuse field of a conservatively scattering layer in the Eddington approximation (Shettle and
      // Weinman 1970; similarity-scaled depths tau' = (1 - g) tau, g = 0.85). In a layer of depth T' that passes the
      // fraction t = (2/3 + mu0) / (4/3 + T') of a beam of irradiance E at cosine mu0, the mean radiance at a point
      // with depth b' of cloud beyond it is (mu0 E / pi) t (1/2 + 3/4 b'): 1/2 + 3/4 mu0 of the beam's flux at the lit
      // face of a deep cloud (its albedo), t / 2 at its far face (its grey base). The column's t is the clouds' shadow
      // map's own value on the Sun's ray through the sample (shading.js cloudColumn); the depth already passed is the
      // light march's. Thin columns scatter once: the term fades in over tau' of a quarter (CHOSEN).
      // The three octaves this replaces [H16] gave a lit face about a third of this: from above, clouds as dark as
      // the ground under them. A tower's side faces a low Sun as its top a high one: mu0 no lower than 0.35 (CHOSEN).
      float mu0 = max(u_lightDir.y, 0.35);
      float tCol = clamp(cloudColumn(p, u_lightDir), 0.02, 1.0);
      // The map holds the column's transmission for the Sun's true cosine: inverted with it to the column's depth along
      // the ray, then measured along the lit face's normal (mu0), as the depth already passed is.
      float muR = max(u_lightDir.y, 0.05);
      float tauAll = max((2.0 / 3.0 + muR) / tCol - 4.0 / 3.0, 0.0) / muR * mu0, tauPast = 0.15 * tauL * mu0;
      float diffuse = min((2.0 / 3.0 + mu0) / (4.0 / 3.0 + tauAll), 1.0) * (0.5 + 0.75 * max(tauAll - tauPast, 0.0)) * (1.0 - exp(-4.0 * tauAll));
      float pw = mix(1.0, 1.0 - exp(-2.0 * sigma * 80.0), 0.5);
      // At a low Sun the forward lobe is lifted (CHOSEN, still times the beer term) so a cloud's sunward edge carries the beam.
      float lining = 1.0 + 0.85 * smoothstep(0.45, 0.92, c) * smoothstep(0.22, -0.02, sunDir.y);
      vec3 S = Elight * (dualLobe(c) * exp(-tauL) * pw * lining + mu0 / M_PI * diffuse);
      vec3 amb = skyP / M_PI * mix(0.45, 1.0, hf) + Eground / M_PI * (1.0 - hf) * 0.35;
      vec3 Lsc = S + amb;
      float absorb = 1.0 - exp(-sigma * dt);
      L += T * Lsc * absorb;
      depthW += T * absorb * t; wsum += T * absorb;
      T *= 1.0 - absorb;
    }
  }
  float depth = wsum > 1e-4 ? depthW / wsum : 30000.0;
  vec4 air = aerial(eyeT.xyz + dir * min(depth, atmo.z * 0.999));
  vec3 col = (L * exposure()) * air.a + air.rgb * (1.0 - T);
  o_col = vec4(min(col, vec3(60000.0)), T);
  o_depth = vec4(depth, wsum > 1e-4 ? 1.0 : 0.0, 0.0, 1.0);
}`;

// Temporal upsampling (after Schneider and Vos 2015's quarter-resolution clouds and Karis 2014's TAA): the march runs at
// 1 / `up` of the history's resolution in each axis; each frame its rays go through one of the up x up history pixels
// under each march pixel (cycling, so all are visited every up^2 frames), and only that history pixel takes the new
// sample; the others keep their history reprojected through the clouds' depth and clamped to the current march's 3 x 3
// neighbourhood. A still view converges to the history's resolution in up^2 frames for the march cost of 1 / up^2.
const RESOLVE_FS = `#version 300 es
precision highp float;
in vec2 v_uv;
uniform sampler2D u_cur; uniform sampler2D u_curDepth; uniform sampler2D u_hist;
uniform mat4 u_prevViewProj; uniform float u_histOn; uniform vec2 u_sub; uniform float u_up; uniform float u_fresh;
${FRAME_GLSL}
out vec4 o;
void main() {
  vec2 msize = vec2(textureSize(u_cur, 0)), texel = 1.0 / msize;
  ivec2 hp = ivec2(gl_FragCoord.xy), mp = hp / int(u_up);
  vec2 sub = vec2(hp - mp * int(u_up));
  // The current march, spatially: bilinear at this history pixel (the fallback where there is no history).
  vec4 c = texture(u_cur, v_uv);
  vec4 own = texelFetch(u_cur, mp, 0);
  bool fresh = all(equal(sub, u_sub));
  if (u_histOn < 0.5) { o = c; return; }
  vec4 lo = own, hi = own;
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    vec4 s = texelFetch(u_cur, clamp(mp + ivec2(x, y), ivec2(0), ivec2(msize) - 1), 0); lo = min(lo, s); hi = max(hi, s);
  }
  float depth = texelFetch(u_curDepth, mp, 0).r;
  vec3 dir = normalize(camFwd.xyz + mix(camRight.w, camUp.w, v_uv.x) * camRight.xyz + mix(camFwd.w, misc.x, v_uv.y) * camUp.xyz);
  vec4 pc = u_prevViewProj * vec4(eyeT.xyz + dir * depth, 1.0);
  vec2 puv = pc.xy / pc.w * 0.5 + 0.5;
  if (pc.w <= 0.0 || any(lessThan(puv, vec2(0.0))) || any(greaterThan(puv, vec2(1.0)))) { o = c; return; }
  vec4 h = clamp(texture(u_hist, puv), lo, hi);
  o = fresh ? mix(h, own, u_fresh) : h;
}`;

const COMPOSITE_VS = `#version 300 es
uniform float u_far;
out vec2 v_uv;
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  v_uv = p; gl_Position = vec4(p * 2.0 - 1.0, u_far, 1.0);
}`;
// The clouds onto the scene: Catmull-Rom from the history (Sigg and Hadwiger 2005's bilinear taps, 5 of them, corners
// dropped: Jimenez 2016), so a texel of the history is a smooth bump on screen, not a bilinear diamond; clamped to the
// centre 2 x 2's range against ringing. Two programs: below the base it writes no depth (so the GPU's early depth test
// skips the ground and objects before shading); in or above the layer it writes the clouds' own depth.
const COMPOSITE_FS = (depthOn) => `#version 300 es
precision highp float;
in vec2 v_uv;
uniform sampler2D u_clouds; uniform sampler2D u_depth;
${COMMON_GLSL}
out vec4 o;
vec4 catmullRom(sampler2D t, vec2 uv) {
  vec2 size = vec2(textureSize(t, 0)), p = uv * size - 0.5, f = fract(p), c = floor(p) + 0.5;
  vec2 w0 = f * (-0.5 + f * (1.0 - 0.5 * f)), w1 = 1.0 + f * f * (-2.5 + 1.5 * f), w2 = f * (0.5 + f * (2.0 - 1.5 * f)), w3 = f * f * (-0.5 + 0.5 * f);
  vec2 w12 = w1 + w2, t0 = (c - 1.0) / size, t3 = (c + 2.0) / size, t12 = (c + w2 / w12) / size;
  vec4 r = texture(t, vec2(t12.x, t0.y)) * w12.x * w0.y + texture(t, vec2(t0.x, t12.y)) * w0.x * w12.y
         + texture(t, t12) * w12.x * w12.y + texture(t, vec2(t3.x, t12.y)) * w3.x * w12.y + texture(t, vec2(t12.x, t3.y)) * w12.x * w3.y;
  return r / (w12.x * w0.y + w0.x * w12.y + w12.x * w12.y + w3.x * w12.y + w12.x * w3.y);
}
void main() {
  vec4 b = texture(u_clouds, v_uv);
  if (b.a > 0.999) discard;
  vec4 c = catmullRom(u_clouds, v_uv);
  // Against ringing: within the four texels the bilinear tap read (gather of their range).
  vec2 size = vec2(textureSize(u_clouds, 0));
  ivec2 q = ivec2(floor(v_uv * size - 0.5));
  vec4 lo = vec4(1e9), hi = vec4(-1e9);
  for (int k = 0; k < 4; k++) { vec4 s = texelFetch(u_clouds, clamp(q + ivec2(k & 1, k >> 1), ivec2(0), ivec2(size) - 1), 0); lo = min(lo, s); hi = max(hi, s); }
  c = clamp(c, lo, hi);
  if (c.a > 0.999) discard;
#if ${depthOn ? 1 : 0}
  // In or above the layer the clouds are depth-tested against the scene at their own depth (the march's
  // transmittance-weighted distance, nearest of the four texels around: the edge of a cloud in front of a hill keeps
  // the cloud's depth), so a hill or a building nearer than the cloud stays in front of it.
  vec2 ts = 1.0 / vec2(textureSize(u_depth, 0));
  float dmin = 1e9;
  for (int k = 0; k < 4; k++) { vec2 dd = texture(u_depth, v_uv + (vec2(k & 1, k >> 1) - 0.5) * ts).rg; if (dd.y > 0.5) dmin = min(dmin, dd.x); }
  vec3 dir = normalize(camFwd.xyz + mix(camRight.w, camUp.w, v_uv.x) * camRight.xyz + mix(camFwd.w, misc.x, v_uv.y) * camUp.xyz);
  vec4 cp = viewProj * vec4(eyeT.xyz + dir * min(dmin, atmo.z * 0.999), 1.0);
  gl_FragDepth = clamp(cp.z / cp.w * 0.5 + 0.5, 0.0, 1.0);
#endif
#ifdef LDR
  o = finish(c.rgb / max(1.0 - c.a, 1e-3), 1.0 - c.a);
  o.rgb *= o.a;
#else
  o = vec4(c.rgb, 1.0 - c.a);
#endif
}`;

// The low tier's sheet.
const N = 40, RADIUS = 60000;
const SHEET_VS = `#version 300 es
in vec2 a_grid;
${FRAME_GLSL}
out vec3 v_pos; out float v_edge;
void main() {
  vec2 g = a_grid * abs(a_grid);
  vec2 xz = eyeT.xz + g * ${RADIUS}.0;
  float mid = 0.5 * (cloud.x + cloud.y);
  float y = mid - atmo.y - dot(xz, xz) / (2.0 * 6371000.0);
  v_pos = vec3(xz.x, y, xz.y); v_edge = length(g);
  gl_Position = viewProj * vec4(v_pos, 1.0);
}`;
const SHEET_FS = `#version 300 es
precision highp float;
in vec3 v_pos; in float v_edge;
${COMMON_GLSL}
out vec4 o;
float hg(float c, float g) { return (1.0 - g * g) / (4.0 * M_PI * pow(1.0 + g * g - 2.0 * g * c, 1.5)); }
// A pixel that straddles the penumbra samples one side of a steep beam and clips to a white spark.
float eclipseBeam(float o) { return 1.0 - smoothstep(0.003, 0.02, length(vec2(dFdx(o), dFdy(o)))); }
void main() {
  float cov = cloudCoverageAt(v_pos.xz, clamp(log2(max(length(fwidth(v_pos.xz)) / 700.0, 1.0)), 0.0, 5.0)) * (1.0 - smoothstep(0.7, 1.0, v_edge));
  if (cov < 0.004) discard;
  vec3 toEye = eyeT.xyz - v_pos; float d = length(toEye); vec3 V = toEye / d;
  float tau = cloud.w * (cloud.y - cloud.x) * 0.45 * cov * cov * (0.4 + 0.6 * cov);
  float alpha = (1.0 - exp(-tau / max(abs(V.y), 0.06))) * smoothstep(0.0, 0.5, cov);
  bool above = atmo.x > 0.5 * (cloud.x + cloud.y);
  float muS = max(abs(sunDir.y), 0.05);
  float tp = 0.15 * tau, R = tp / (2.0 + tp);
  float Ts = max(0.0, 1.0 - R - exp(-tau / muS));
  bool sunSide = (sunDir.y > 0.0) == above;
  vec3 sunP = sunHere(v_pos), skyP = skyHere(v_pos);
  vec3 Esun = sunP * max(sunDir.y, 0.0) / max(sunDir.y, 0.05) * muS;
  vec3 Eground = (sunP * max(sunDir.y, 0.0) + moonE.rgb * max(moonDir.y, 0.0) + skyP) * skyE.w + ${CITY_UP};
  vec3 diffuse = Esun * (sunSide ? R : Ts) / M_PI + moonE.rgb * max(moonDir.y, 0.0) * R / M_PI;
  // Diffuse light from the far side reaches the eye only as the slab's DIFFUSE transmission, 1 - R - exp(-tau / mu): the
  // direct part is the sky or ground behind, already in the target and kept by the blend's (1 - alpha). The term was
  // 1 - R, which does not vanish as tau does: every pixel with any coverage got a veil of the sky's own luminance, cut
  // off hard where the coverage test discards (the "holes" of the phone's screenshots, 29 November).
  float Td = max(0.0, 1.0 - R - exp(-tau / max(abs(V.y), 0.06)));
  vec3 ambient = (skyP * (above ? R : Td) + Eground * (above ? Td : R)) / M_PI;
  float sunFace = dot(-V, sunDir.xyz);
  vec3 single = sunP * hg(sunFace, 0.6) * alpha * exp(-tau * 0.6);
  single *= 1.0 + 1.1 * smoothstep(0.45, 0.92, sunFace) * smoothstep(0.22, -0.02, sunDir.y);
  if (eclGeom.w > 0.5) single *= eclipseBeam(eclipseOpen(v_pos));
  vec4 a = aerial(v_pos);
  vec3 c = ((diffuse + ambient) * smoothstep(0.0, 0.5, cov) + single) * exposure() * a.a + a.rgb * alpha;
#ifdef LDR
  // Premultiplied for the blend (ONE, ONE_MINUS_SRC_ALPHA): the display transform of the cloud's own radiance, times alpha.
  o = finish(c / max(alpha, 1e-3), alpha); o.rgb *= alpha;
#else
  o = finish(c, alpha);
#endif
}`;

// The far deck (the continental world): the same clouds beyond the volume's 60 km, out to the horizon, seen from above
// as a lit, shadow-casting layer (the ground's cloud shadows, shading.js cloudShadow, read the same plan). A polar mesh
// round the eye at the layer's middle on the curved Earth, positions relative to the eye (drawn in the far pass too);
// shading as the low tier's sheet (two-stream slab, Bohren 1987), faded in from 40 to 55 km where the volume fades out.
// Driven by the same parameters as the volume (CLOUD_DEFAULTS: coverage, base, top); no weather data. How NOAA GOES
// imagery could drive it later: README, "Clouds from above".
const DECK = { az: 160, rings: 56, from: 38000 };
const DECK_VS = `#version 300 es
in vec2 a_polar;                         // azimuth (rad), distance (m)
${FRAME_GLSL}
uniform mat4 u_vp; uniform float u_reach;
out vec3 v_rel; out float v_d;
void main() {
  float d = a_polar.y * u_reach;
  vec2 xz = vec2(sin(a_polar.x), -cos(a_polar.x)) * d;
  float mid = 0.5 * (cloud.x + cloud.y);
  float y = mid - atmo.x - d * d / (2.0 * 6371000.0);
  v_rel = vec3(xz.x, y, xz.y); v_d = d;
  gl_Position = u_vp * vec4(v_rel, 1.0);
}`;
const DECK_FS = `#version 300 es
precision highp float;
in vec3 v_rel; in float v_d;
${COMMON_GLSL}
out vec4 o;
float hgd(float c, float g) { return (1.0 - g * g) / (4.0 * M_PI * pow(1.0 + g * g - 2.0 * g * c, 1.5)); }
float eclipseBeam(float o) { return 1.0 - smoothstep(0.003, 0.02, length(vec2(dFdx(o), dFdy(o)))); }
void main() {
  vec2 xz = eyeT.xz + v_rel.xz;
  float fade = smoothstep(40000.0, 55000.0, v_d);
  float cov = cloudCoverageAt(xz, clamp(log2(max(length(fwidth(xz)) / 700.0, 1.0)), 0.0, 5.0)) * fade;
  if (cov < 0.004) discard;
  float d = length(v_rel); vec3 V = -v_rel / d;
  vec3 up = normalize(vec3(v_rel.x, v_rel.y + 6371000.0 + atmo.x, v_rel.z));
  float tau = cloud.w * (cloud.y - cloud.x) * 0.45 * cov * cov * (0.4 + 0.6 * cov);
  float cosV = abs(dot(V, up));
  float alpha = (1.0 - exp(-tau / max(cosV, 0.06))) * smoothstep(0.0, 0.5, cov);
  bool above = atmo.x > 0.5 * (cloud.x + cloud.y);
  float sunUp = dot(sunDir.xyz, up), muS = max(abs(sunUp), 0.05);
  float tp = 0.15 * tau, R = tp / (2.0 + tp);
  float Ts = max(0.0, 1.0 - R - exp(-tau / muS));
  bool sunSide = (sunUp > 0.0) == above;
  vec3 deckP = eyeT.xyz + v_rel;
  vec3 sunP = sunHere(deckP), skyP = skyHere(deckP);
  vec3 Esun = sunP * max(sunUp, 0.0);
  vec3 Eground = (sunP * max(sunUp, 0.0) + skyP) * skyE.w + ${CITY_UP};
  vec3 diffuse = Esun * (sunSide ? R : Ts) / M_PI + moonE.rgb * max(dot(moonDir.xyz, up), 0.0) * R / M_PI;
  // As the sheet: the far side's light by the slab's diffuse transmission only (it vanishes with tau).
  float Td = max(0.0, 1.0 - R - exp(-tau / max(cosV, 0.06)));
  vec3 ambient = (skyP * (above ? R : Td) + Eground * (above ? Td : R)) / M_PI;
  float sunFace = dot(-V, sunDir.xyz);
  vec3 single = sunP * hgd(sunFace, 0.6) * alpha * exp(-tau * 0.6);
  single *= 1.0 + 1.1 * smoothstep(0.45, 0.92, sunFace) * smoothstep(0.22, -0.02, sunDir.y);
  if (eclGeom.w > 0.5) single *= eclipseBeam(eclipseOpen(deckP));
  vec4 a = aerialRel(v_rel);
  vec3 c = ((diffuse + ambient) * smoothstep(0.0, 0.5, cov) + single) * exposure() * a.a + a.rgb * alpha;
#ifdef LDR
  o = finish(c / max(alpha, 1e-3), alpha); o.rgb *= alpha;
#else
  o = finish(c, alpha);
#endif
}`;

/**
 * The noise threshold at which `coverage` of the plan is cloud: the quantile of the shader's plan noise
 * (COVERAGE_OCTAVES over the detail texture), computed from the texture's own bytes, bilinear as sampled.
 * A point counts as cloud where cloudCoverage passes one half (n = threshold + 0.02).
 */
export function coverageThreshold(bytes, size, coverage, octaves = COVERAGE_OCTAVES, tile = COVERAGE_OCTAVES[0][1]) {
  const at = (u, v, ch) => {
    const x = ((u * size - 0.5) % size + size) % size, y = ((v * size - 0.5) % size + size) % size;
    const x0 = Math.floor(x), y0 = Math.floor(y), tx = x - x0, ty = y - y0, x1 = (x0 + 1) % size, y1 = (y0 + 1) % size;
    const sx = tx, sy = ty;
    const b = (xx, yy) => bytes[4 * (yy * size + xx) + ch] / 255;
    return (b(x0, y0) * (1 - sx) + b(x1, y0) * sx) * (1 - sy) + (b(x0, y1) * (1 - sx) + b(x1, y1) * sx) * sy;
  };
  const values = [];
  for (let j = 0; j < 200; j++) for (let i = 0; i < 200; i++) {
    const x = (i + 0.37) / 200 * tile * 4.3, z = (j + 0.61) / 200 * tile * 4.3;
    values.push(octaves.reduce((s, [w, sc, o]) => s + w * at(x / sc + o, z / sc + o, o > 0.5 ? 1 : 0), 0));
  }
  values.sort((a, b) => a - b);
  return values[Math.min(values.length - 1, Math.max(0, Math.round((1 - coverage) * values.length)))] - 0.02;
}

/** Halton sequence value `i` in base `b`, for the sub-pixel jitter. */
export function halton(i, b) { let f = 1, r = 0; for (; i > 0; i = Math.floor(i / b)) { f /= b; r += f * (i % b); } return r; }

const SUBS = [[0, 0], [1, 1], [1, 0], [0, 1]];

/** The clouds' shape noise bytes, made in a worker (gfx/texgen.js); the page starts it at boot. */
export const cloudShape = () => texgen("shape", SHAPE_SIZE, 4, 11);

export function cloudLayer({ gl, caps, emptyVao }) {
  const march = caps.hdr ? program(gl, FULLSCREEN_VS, MARCH_FS) : null;
  const resolve = caps.hdr ? program(gl, FULLSCREEN_VS, RESOLVE_FS) : null;
  const composites = [program(gl, COMPOSITE_VS, COMPOSITE_FS(false)), program(gl, COMPOSITE_VS, COMPOSITE_FS(true))];
  const sheet = program(gl, SHEET_VS, SHEET_FS);
  // The shape noise (gfx/cloudnoise.js), made in a worker (gfx/texgen.js: it was 12 ms slices on the main thread
  // across the first frames of flight), then a 3D texture.
  const shapeTex = gl.createTexture();
  let shapeReady = false;
  const step = (bytes) => {
    gl.bindTexture(gl.TEXTURE_3D, shapeTex);
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA8, SHAPE_SIZE, SHAPE_SIZE, SHAPE_SIZE, 0, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
    gl.generateMipmap(gl.TEXTURE_3D);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    for (const w of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T, gl.TEXTURE_WRAP_R]) gl.texParameteri(gl.TEXTURE_3D, w, gl.REPEAT);
    gl.bindTexture(gl.TEXTURE_3D, null);
    shapeReady = true;
  };
  if (march) cloudShape().then(step).catch((err) => console.warn("cloud shape noise: " + err));
  // Targets: the march (colour + depth, MRT), and two resolved colours (ping-pong history).
  let size = null, histSize = null, up = 1, cur = null, curDepth = null, marchFb = null, hist = [], histFb = [], ping = 0, histValid = false, frameNo = 0;
  const prevViewProj = new Float32Array(16);
  const allocate = (w, h, k) => {
    for (const t of [cur, curDepth, ...hist]) if (t) gl.deleteTexture(t);
    for (const fb of [marchFb, ...histFb]) if (fb) gl.deleteFramebuffer(fb);
    cur = texture2d(gl, w, h, gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT, gl.LINEAR);
    curDepth = texture2d(gl, w, h, gl.RG16F, gl.RG, gl.HALF_FLOAT, gl.NEAREST);
    marchFb = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, marchFb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, cur, 0);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, curDepth, 0);
    gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);
    hist = [0, 1].map(() => texture2d(gl, w * k, h * k, gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT, gl.LINEAR));
    histFb = hist.map((t) => { const fb = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, fb); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0); return fb; });
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    size = [w, h]; histSize = [w * k, h * k]; up = k; histValid = false;
  };
  const release = () => {
    for (const t of [cur, curDepth, ...hist]) if (t) gl.deleteTexture(t);
    for (const fb of [marchFb, ...histFb]) if (fb) gl.deleteFramebuffer(fb);
    cur = curDepth = marchFb = null; hist = []; histFb = []; size = histSize = null; histValid = false;
  };
  // The low tier's sheet geometry.
  const grid = [];
  for (let j = 0; j <= N; j++) for (let i = 0; i <= N; i++) grid.push(-1 + 2 * i / N, -1 + 2 * j / N);
  const idx = [];
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) { const a = j * (N + 1) + i; idx.push(a, a + 1, a + N + 1, a + 1, a + N + 2, a + N + 1); }
  const vao = gl.createVertexArray();
  gl.bindVertexArray(vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(grid), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(sheet.p, "a_grid");
  gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(idx), gl.STATIC_DRAW);
  gl.bindVertexArray(null);

  // The far deck's mesh: rings from DECK.from growing geometrically to the reach (a_polar.y in units of it).
  const deckProg = program(gl, DECK_VS, DECK_FS);
  const dv = [], di = [];
  for (let r = 0; r < DECK.rings; r++) for (let a = 0; a <= DECK.az; a++) dv.push(a / DECK.az * 2 * Math.PI, Math.pow(r / (DECK.rings - 1), 1.6));
  for (let r = 0; r + 1 < DECK.rings; r++) for (let a = 0; a < DECK.az; a++) { const k = r * (DECK.az + 1) + a; di.push(k, k + DECK.az + 1, k + 1, k + 1, k + DECK.az + 1, k + DECK.az + 2); }
  const deckVao = gl.createVertexArray();
  gl.bindVertexArray(deckVao);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(dv), gl.STATIC_DRAW);
  const dl = gl.getAttribLocation(deckProg.p, "a_polar"); gl.enableVertexAttribArray(dl); gl.vertexAttribPointer(dl, 2, gl.FLOAT, false, 0, 0);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(di), gl.STATIC_DRAW);
  gl.bindVertexArray(null);
  /** The far deck, with a camera-relative view-projection (the far pass's or the near pass's): only above the layer. */
  const drawDeck = (f, vp) => {
    if (!f.light || !vp || f.eyeMsl < f.cloudTop) return;
    const reach = Math.min(1.2e6, Math.sqrt(2 * 6371000 * Math.max(f.eyeMsl, 0)) + 300000);
    gl.useProgram(deckProg.p);
    gl.uniformMatrix4fv(deckProg.uniforms.u_vp, false, vp); gl.uniform1f(deckProg.uniforms.u_reach, reach);
    gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.depthMask(false);
    gl.enable(gl.BLEND); gl.blendFuncSeparate(gl.ONE, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.disable(gl.CULL_FACE);
    gl.bindVertexArray(deckVao); gl.drawElements(gl.TRIANGLES, di.length, gl.UNSIGNED_SHORT, 0);
    gl.bindVertexArray(null);
    gl.disable(gl.BLEND); gl.depthMask(true);
  };
  let mode = "sheet", lastWork = null;
  const volumetric = (f) => march && shapeReady && f.tier.clouds?.scale > 0;
  // The shadow map (SHADOW_FS). `map.drawn` is what the texture holds; `map.want` what this frame asks for.
  const shadowProg = march ? program(gl, FULLSCREEN_VS, SHADOW_FS) : null;
  const lit = texture2d(gl, 1, 1, gl.R8, gl.RED, gl.UNSIGNED_BYTE, gl.LINEAR, new Uint8Array([255]));
  const map = { tex: null, fb: null, size: 0, drawn: null, want: null };
  const drawShadowMap = () => {
    const w = map.want;
    if (map.size !== w.size) {
      if (map.tex) { gl.deleteTexture(map.tex); gl.deleteFramebuffer(map.fb); }
      map.tex = texture2d(gl, w.size, w.size, gl.R8, gl.RED, gl.UNSIGNED_BYTE, gl.LINEAR);
      gl.bindTexture(gl.TEXTURE_2D, map.tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.bindTexture(gl.TEXTURE_2D, null);
      map.fb = target(gl, map.tex); map.size = w.size;
    }
    gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND);
    gl.bindFramebuffer(gl.FRAMEBUFFER, map.fb);
    gl.useProgram(shadowProg.p);
    const U = shadowProg.uniforms;
    gl.activeTexture(gl.TEXTURE0 + 13); gl.bindTexture(gl.TEXTURE_3D, shapeTex); gl.uniform1i(U.u_shape, 13);
    gl.uniform3f(U.u_map, w.cx, w.cz, w.side); gl.uniform3f(U.u_lightDir, ...w.dir);
    gl.uniform1f(U.u_steps, w.steps); gl.uniform1f(U.u_texel, w.side / w.size);
    fullscreen(gl, emptyVao, w.size, w.size);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.activeTexture(gl.TEXTURE0 + 13); gl.bindTexture(gl.TEXTURE_3D, null);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, map.tex); gl.generateMipmap(gl.TEXTURE_2D); gl.bindTexture(gl.TEXTURE_2D, null);
    // A coarse copy for the meter (render.js: the exposure follows the light where the eye is): the 32 x 32 mip level.
    const level = Math.round(Math.log2(w.size / 32));
    gl.bindFramebuffer(gl.FRAMEBUFFER, coarseFb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, map.tex, level);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE) { gl.readPixels(0, 0, 32, 32, gl.RGBA, gl.UNSIGNED_BYTE, coarse); w.coarse = true; }
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, null, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    map.drawn = w;
  };
  const coarseFb = gl.createFramebuffer(), coarse = new Uint8Array(32 * 32 * 4);
  return {
    id: "clouds", label: "Clouds", source: "Illustrative fair-weather cumulus, volumetric (no weather data yet)", phase: "late",
    /** Whether the shape noise is built (or will never be: no float targets). */
    settled: () => !march || shapeReady,
    /** Reset the history (a jump in view or time). */
    reset() { histValid = false; },
    inspect() {
      return { mode, shapeReady, drawCalls: mode === "volume" ? 1 : 1, passes: mode === "volume" ? 2 : 0, target: size, history: histSize, up,
        gpuBytes: size ? size[0] * size[1] * 12 + 2 * histSize[0] * histSize[1] * 8 : 0, ...(lastWork ?? {}),
        vertices: mode === "sheet" ? grid.length / 2 : 3, triangles: mode === "sheet" ? idx.length / 3 : 1 };
    },
    /**
     * The shadow map this frame's shading reads (the frame block's cloudMap: centre x, z in the drifting frame, 1 / side,
     * on), decided before the block is uploaded; prepare() draws it when it is stale. `drift`: the clouds' offset (m),
     * `groundMsl` the height the shadows mostly fall on, `clouds` the layer's parameters, `sunDir` in scene axes.
     */
    shadowPlan(f, eye, sunDir, drift, groundMsl, clouds) {
      const S = f.tier.clouds?.shadow;
      if (!volumetric(f) || !S || !(sunDir[1] > 0.02)) { map.want = null; return [0, 0, 0, 0]; }
      const mid = clouds.base + 0.35 * (clouds.top - clouds.base), reach = Math.max(mid - groundMsl, 0) / sunDir[1];
      const side = S.size * S.texel;
      // Where the rays that light the ground under the eye cross the reference height, in the drifting frame.
      const cx = eye[0] + sunDir[0] * reach + drift[0], cz = eye[2] + sunDir[2] * reach + drift[1];
      const d = map.drawn;
      const key = [clouds.base, clouds.top, clouds.threshold, clouds.extinction, S.size, S.texel, S.steps].join();
      // Stale: the Sun's rays have moved half a texel at the ground, or the wanted centre is an eighth of the side away.
      const turned = d ? Math.hypot(sunDir[0] / sunDir[1] - d.dir[0] / d.dir[1], sunDir[2] / sunDir[1] - d.dir[2] / d.dir[1]) * (mid - groundMsl) : Infinity;
      if (!d || d.key !== key || turned > 0.5 * S.texel || Math.max(Math.abs(cx - d.cx), Math.abs(cz - d.cz)) > side / 8) {
        const snap = (v) => Math.round(v / S.texel) * S.texel;
        map.want = { cx: snap(cx), cz: snap(cz), side, size: S.size, steps: S.steps, dir: [...sunDir], key };
      } else map.want = d;
      return [map.want.cx, map.want.cz, 1 / side, 1];
    },
    /**
     * The fraction of the Sun's beam that reaches a scene point (x, z at `msl` metres above sea) through the clouds, from
     * the drawn map's coarse copy (1.3 km cells, bilinear): for the meter. 1 with no map, above the layer or outside it.
     */
    beamAt(x, z, msl, sunDir, drift, clouds) {
      const d = map.drawn;
      if (!d || !d.coarse || !map.want || !(sunDir[1] > 0.02)) return 1;
      const mid = clouds.base + 0.35 * (clouds.top - clouds.base);
      if (msl > mid) return 1;
      const k = (mid - msl) / sunDir[1];
      const u = ((x + sunDir[0] * k + drift[0] - d.cx) / d.side + 0.5) * 32 - 0.5, v = ((z + sunDir[2] * k + drift[1] - d.cz) / d.side + 0.5) * 32 - 0.5;
      if (u < 0 || v < 0 || u > 31 || v > 31) return 1;
      const u0 = Math.min(30, Math.floor(u)), v0 = Math.min(30, Math.floor(v)), tu = u - u0, tv = v - v0, at = (i, j) => coarse[4 * (j * 32 + i)] / 255;
      return (at(u0, v0) * (1 - tu) + at(u0 + 1, v0) * tu) * (1 - tv) + (at(u0, v0 + 1) * (1 - tu) + at(u0 + 1, v0 + 1) * tu) * tv;
    },
    shadowTexture: () => (map.want && map.drawn === map.want ? map.tex : lit),
    prepare(f) {
      mode = volumetric(f) ? "volume" : "sheet";
      if (mode === "volume" && map.want && map.want !== map.drawn) drawShadowMap();
      if (mode !== "volume") {
        // A tier without volumetric clouds (low) gives their targets back: 7 MB at 1280 x 800, made by the tier the
        // page started on now that the shape noise is ready before the first frame (gfx/texgen.js).
        if (size && !(f.tier.clouds?.scale > 0)) release();
        lastWork = null; return;
      }
      const T = f.tier.clouds;
      const w = Math.max(16, Math.round(f.target[0] * T.scale)), h = Math.max(16, Math.round(f.target[1] * T.scale)), k = T.up ?? 1;
      if (!size || size[0] !== w || size[1] !== h || up !== k) allocate(w, h, k);
      frameNo++;
      // The light above the atmosphere (its transmittance is taken per sample): the Sun's until it is 4 degrees down
      // (a cloud 2 km up still sees it to -1.4 degrees, and is lit by the twilight sky after), then the Moon's.
      const L = f.light, sunUp = L.sunDir[1] > -0.07;
      const lightDir = sunUp ? L.sunDir : L.moonDir;
      const lightE = sunUp ? [SOLAR_ILLUMINANCE, SOLAR_ILLUMINANCE, SOLAR_ILLUMINANCE] : MOON_TINT.map((t) => t * L.moonTOA);
      // A capture after a jump marches twice the steps (no history to average with).
      const steps = histValid ? T.steps : T.steps * 2;
      gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND);
      gl.bindFramebuffer(gl.FRAMEBUFFER, marchFb);
      gl.useProgram(march.p);
      const U = march.uniforms;
      gl.activeTexture(gl.TEXTURE0 + 13); gl.bindTexture(gl.TEXTURE_3D, shapeTex); gl.uniform1i(U.u_shape, 13);
      // Which history pixel under each march pixel this frame's rays go through, and where inside it: with up = 2 the
      // four quarters in turn and, every four frames, the next of four places inside the quarter, so in 16 frames the
      // rays pass through each of the 4 x 4 scene pixels under a march pixel at a quarter of the scene's resolution.
      const sub = up === 2 ? SUBS[frameNo % 4] : [0, 0], inner = up === 2 ? SUBS[(frameNo >> 2) % 4] : null;
      const jx = up === 2 ? (sub[0] + (inner[0] + 0.5) / 2) / 2 - 0.5 : halton(frameNo % 8 + 1, 2) - 0.5;
      const jy = up === 2 ? (sub[1] + (inner[1] + 0.5) / 2) / 2 - 0.5 : halton(frameNo % 8 + 1, 3) - 0.5;
      gl.uniform2f(U.u_jitter, jx / w, jy / h);
      gl.uniform1f(U.u_pixel, f.pixel * f.target[0] / w);    // a march pixel's angle (tan) at the march's resolution
      gl.uniform1f(U.u_steps, steps); gl.uniform1f(U.u_lightSteps, T.light); gl.uniform1f(U.u_frame, frameNo % 64);
      gl.uniform3f(U.u_lightDir, ...lightDir); gl.uniform3f(U.u_lightE, ...lightE);
      fullscreen(gl, emptyVao, w, h);
      // Resolve into the history.
      const out = 1 - ping;
      gl.bindFramebuffer(gl.FRAMEBUFFER, histFb[out]);
      gl.useProgram(resolve.p);
      const R = resolve.uniforms;
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, cur); gl.uniform1i(R.u_cur, 0);
      gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, curDepth); gl.uniform1i(R.u_curDepth, 1);
      gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, hist[ping]); gl.uniform1i(R.u_hist, 2);
      gl.uniformMatrix4fv(R.u_prevViewProj, false, prevViewProj); gl.uniform1f(R.u_histOn, histValid ? 1 : 0);
      gl.uniform2f(R.u_sub, sub[0], sub[1]); gl.uniform1f(R.u_up, up);
      // The new sample's weight where it lands: 15 % a frame when every history pixel is marched each frame (as before),
      // 20 % when each is marched every fourth frame (CHOSEN: about 9 samples averaged, over a third of a second at 60 Hz;
      // faster changes are held off by the clamp).
      gl.uniform1f(R.u_fresh, up === 2 ? 0.2 : 0.15);
      fullscreen(gl, emptyVao, histSize[0], histSize[1]);
      gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, null);
      gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, null);
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, null);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      ping = out; histValid = true;
      prevViewProj.set(f.viewProj);
      lastWork = { pixels: w * h, steps, lightSteps: T.light, densityReadsPerPixelMax: steps * (1 + T.light), resolvePixels: histSize[0] * histSize[1] };
    },
    /** The far pass (render.js): the deck beyond the near pass's far plane. */
    drawFar(f, vp) { if (this.on) drawDeck(f, vp); },
    draw(f) {
      drawDeck(f, f.vpRelNear);
      if (mode === "volume") {
        const below = f.light && f.eyeMsl < f.cloudBase;
        const composite = composites[below ? 0 : 1];
        gl.useProgram(composite.p);
        gl.uniform1f(composite.uniforms.u_far, below ? 1.0 : 0.0);
        gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, curDepth); gl.uniform1i(composite.uniforms.u_depth, 1);
        gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL);
        gl.depthMask(false);
        gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, hist[ping]); gl.uniform1i(composite.uniforms.u_clouds, 0);
        gl.bindVertexArray(emptyVao); gl.drawArrays(gl.TRIANGLES, 0, 3);
        gl.disable(gl.BLEND); gl.depthMask(true); gl.enable(gl.DEPTH_TEST);
        gl.bindTexture(gl.TEXTURE_2D, null); gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, null); gl.activeTexture(gl.TEXTURE0);
        return;
      }
      gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.depthMask(false);
      gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.disable(gl.CULL_FACE);
      gl.useProgram(sheet.p);
      gl.bindVertexArray(vao); gl.drawElements(gl.TRIANGLES, idx.length, gl.UNSIGNED_SHORT, 0);
      gl.disable(gl.BLEND); gl.depthMask(true);
    },
  };
}
