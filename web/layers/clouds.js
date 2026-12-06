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
import { SOLAR_ILLUMINANCE } from "../gfx/atmosphere.js";
import { MOON_TINT } from "../gfx/light.js";

/** The shape noise: voxels a side and metres a tile (33 m voxels); the fine erosion noise likewise (7.5 m voxels). */
export const SHAPE_SIZE = 96, SHAPE_TILE = 3200, FINE_SIZE = 64, FINE_TILE = 480;
/**
 * Light from the lit towns below onto the clouds' bases at night: the upward illuminance of a wide plane of luminance
 * L is pi L. L CHOSEN 0.012 cd/m2, the region's mean: built-up land's own glow (terrain, 0.04 impervious^2) over this
 * tile's mix of land, plus the street lights' pools (about 3 lux under 9 % reflectance on the tenth of the land that is lit
 * street); in the street lamps' warm colour. It is why low clouds over a town glow orange.
 */
export const CITY_LUMINANCE = 0.012;
const CITY_UP = `(atmo.w * ${(Math.PI * CITY_LUMINANCE).toFixed(5)} * vec3(1.18, 0.95, 0.72))`;

// The noise volumes, drawn on the GPU one slice a draw (integer hashing: the same voxels on every machine).
// u_what 0, the shape (tile SHAPE_TILE): R Perlin-Worley [S15] (Perlin fBm at 4 cells dilated by Worley), G, B, A
// inverted Worley fBm at 8, 16 and 24 cells (billows: 1 at the cell's centre). u_what 1, the fine volume (tile
// FINE_TILE): R, G, B inverted Worley fBm at 4, 8 and 16 cells, A Perlin at 4 (a turbulence the wisps follow).
const NOISE_FS = `#version 300 es
in vec2 v_uv;
uniform float u_z; uniform int u_what;
out vec4 o;
uvec3 pcg3d(uvec3 v) {
  v = v * 1664525u + 1013904223u; v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  v ^= v >> 16u; v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y; return v;
}
vec3 cellHash(ivec3 c, int period, uint seed) {
  ivec3 m = ((c % period) + period) % period;
  return vec3(pcg3d(uvec3(m) + seed * 7919u) >> 8u) * (1.0 / 16777216.0);
}
float worley(vec3 p, int period, uint seed) {
  p *= float(period); ivec3 ci = ivec3(floor(p)); vec3 f = p - vec3(ci); float best = 9.0;
  for (int k = -1; k <= 1; k++) for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
    vec3 d = vec3(i, j, k) + cellHash(ci + ivec3(i, j, k), period, seed) - f; best = min(best, dot(d, d));
  }
  return 1.0 - min(sqrt(best), 1.0);
}
float worleyFbm(vec3 p, int period, uint seed) {
  return 0.625 * worley(p, period, seed) + 0.25 * worley(p, period * 2, seed + 1u) + 0.125 * worley(p, period * 4, seed + 2u);
}
float perlin(vec3 p, int period, uint seed) {
  p *= float(period); ivec3 ci = ivec3(floor(p)); vec3 f = p - vec3(ci), u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  float n[8];
  for (int k = 0; k < 8; k++) {
    ivec3 c = ivec3(k & 1, (k >> 1) & 1, k >> 2);
    n[k] = dot(normalize(cellHash(ci + c, period, seed) * 2.0 - 1.0 + 1e-4), f - vec3(c));
  }
  return mix(mix(mix(n[0], n[1], u.x), mix(n[2], n[3], u.x), u.y), mix(mix(n[4], n[5], u.x), mix(n[6], n[7], u.x), u.y), u.z);
}
float remap(float x, float a, float b, float c, float d) { return c + (x - a) / (b - a) * (d - c); }
void main() {
  vec3 p = vec3(v_uv, u_z);
  if (u_what == 0) {
    float pf = perlin(p, 4, 11u) + 0.5 * perlin(p, 8, 12u) + 0.25 * perlin(p, 16, 13u);
    pf = clamp(0.5 + 0.62 * pf, 0.0, 1.0);
    float pw = clamp(remap(pf, -worleyFbm(p, 4, 21u), 1.0, 0.0, 1.0), 0.0, 1.0);
    o = vec4(pw, worleyFbm(p, 8, 31u), 0.7 * worley(p, 16, 41u) + 0.3 * worley(p, 32, 42u), worley(p, 24, 51u));
  } else {
    o = vec4(worleyFbm(p, 4, 61u), 0.7 * worley(p, 8, 71u) + 0.3 * worley(p, 16, 72u), worley(p, 16, 81u),
             clamp(0.5 + 0.9 * (perlin(p, 4, 91u) + 0.5 * perlin(p, 8, 92u)), 0.0, 1.0));
  }
}`;

// The volume's density at a point: shared by the march and the shadow map.
// u_kind: x how stratiform the layer is (0 cumulus: tops rise with the column's coverage, 1 stratus: a slab), y the
// edge's sharpness (density per unit of carved noise), z the erosion's strength, w the layer's mean density in cloud.
const DENSITY_GLSL = `
uniform highp sampler3D u_shape; uniform highp sampler3D u_fine;
uniform vec4 u_kind;
float g_cov, g_x, g_top;                                     // the last density()'s column: coverage, height in it, its top
float g_probe = 0.0;
// fp: the sample's footprint (m): a march pixel's width at its distance, or the step's length. Every noise read takes
// its mip level from it (textureLod), and each octave fades to its mean once its voxels are smaller than the footprint.
// q: 0 the shape alone (the erosion's mean effect), 1 with the fine volume's erosion, 2 with its second octave too.
float density(vec3 p, int q, float fp) {
  float hf = (altitudeOf(p) - cloud.x) / (cloud.y - cloud.x);
  if (hf <= 0.0 || hf >= 1.0) return 0.0;
  vec3 w = p + vec3(cloudWind.x, 0.0, cloudWind.y);
  // The wind is stronger aloft: the tops lean downwind by a tenth of a tile (CHOSEN).
  vec3 qs = (w + vec3(hf * 320.0, 0.0, hf * 90.0)) / ${SHAPE_TILE}.0;
  const float VOX = ${(SHAPE_TILE / SHAPE_SIZE).toFixed(3)}, FVOX = ${(FINE_TILE / FINE_SIZE).toFixed(3)};
  vec4 sn = textureLod(u_shape, qs, log2(max(fp / VOX, 1.0)));
  // The plan is read through a warp that grows with height, so a column's sides lean and bulge.
  vec2 warp = (sn.gb - 0.5) * 520.0 * (0.25 + 0.75 * hf);
  float lod = clamp(log2(max(fp / 700.0, 1.0)), 0.0, 5.0);
  float cov = cloudCoverageAt(p.xz + warp, lod);
  if (cov < 0.01) return 0.0;
  float st = u_kind.x;
  // The column: a cumulus rises higher where its plan is thicker; a stratiform layer fills its slab.
  // A dome over a patch of the plan (a parabola: steep sides, a round top), as high as its cell is vigorous (a slow
  // noise of the plan's own, 11 km: fields of humilis beside mediocris that reach the layer's top), with turrets.
  float vigour = smoothstep(0.25, 0.75, textureLod(u_detail, w.xz / 11000.0 + 0.37, 0.0).g);
  float top = mix((0.18 + 0.82 * cov * (2.0 - cov)) * mix(0.42, 1.0, vigour) * (0.7 + 0.3 * sn.g), 1.0, st), x = hf / top;
  g_cov = cov; g_x = x; g_top = top;
  if (x >= 1.0) return 0.0;
  // Its envelope: a flat base at the condensation level, widest a little above it, narrowing into a dome.
  float env = smoothstep(0.0, mix(0.07, 0.25, st), x - 0.07 * (sn.b - 0.45) * (1.0 - st)) * (1.0 - smoothstep(mix(0.35, 0.6, st), 1.0, x) * mix(0.85, 1.0, st));
  float c = cov * env;
  // g_probe (the march's coarse steps): the shape read at a coarse step's footprint is lifted by what its blurred-away
  // octaves could add, so a probe finds every cloud its step could cross (a turret or a wisp narrower than the step was
  // found by some frames' jitter and missed by others: bristles along every outline).
  float shape = remap(sn.r, (sn.g * 0.625 + sn.b * 0.25 + sn.a * 0.125) - 1.0, 1.0, 0.0, 1.0) + g_probe;
  float d = clamp(remap(shape, 1.0 - c, 1.0, 0.0, 1.0), 0.0, 1.0);
  // Billows: the shape's own finer cells (200 and 130 m; inverted Worley, 1 at a cell's centre) are taken from the
  // boundary, more above the base, so a tower's flank is lobes with creases between them and not a smooth dome. Their
  // mips take them out as the footprint passes them.
  d = clamp(remap(d, 0.42 * (1.0 - (sn.b * 0.6 + sn.a * 0.4)) * clamp(x * 3.0, 0.2, 1.0) * (1.0 - 0.6 * st), 1.0, 0.0, 1.0), 0.0, 1.0);
  // Far away a march pixel is wider than a cloud: the shape's mips tend to its mean and would carve nothing, so the
  // density goes to the plan's own (the layer's mean), which the plan's level of detail keeps at the coverage asked for.
  float far = smoothstep(260.0, 1100.0, fp);
  d = mix(d, c * c * u_kind.w, far);
  if (d <= 0.0) return 0.0;
  float er = u_kind.z * (1.0 - far);
  // The erosion's octaves leave by their own mips as the footprint grows (the level asked for is the footprint's);
  // the term as a whole fades to its mean only once the coarsest (120 m) is under a footprint.
  float we = q > 0 ? 1.0 - smoothstep(6.0, 16.0, fp / FVOX) : 0.0;
  float e = 0.5;
  if (we > 0.0 && d < 0.75) {
    // Wisps follow a turbulence (the shape's own octaves displace the fine volume's lookup, more at the base).
    vec3 qf = w / ${FINE_TILE}.0 + (sn.gba - 0.5) * 0.35 * (1.0 - 0.6 * x);
    vec4 fn = textureLod(u_fine, qf, log2(max(fp / FVOX, 1.0)));
    e = fn.r * 0.55 + fn.g * 0.30 + fn.b * 0.15;
    float wf = q > 1 ? 1.0 - smoothstep(4.0, 12.0, fp / (FVOX / 4.3)) : 0.0;
    if (wf > 0.0) { vec4 f2 = textureLod(u_fine, qf * 4.3 + 0.37, log2(max(fp / (FVOX / 4.3), 1.0))); e = mix(e, e * 0.7 + (f2.r * 0.6 + f2.g * 0.4) * 0.3, wf); }
    // Billows (cauliflower) where the cloud is rising, wisps at the evaporating base and in a stratiform layer.
    e = mix(e, 1.0 - e, clamp(x * 4.0, 0.0, 1.0) * (1.0 - 0.7 * st));
    e = mix(0.5, e, we);
  }
  d = clamp(remap(d, er * e, 1.0, 0.0, 1.0), 0.0, 1.0);
  // Liquid water rises with height above the base (adiabatic): tops dense, bases thin. The edge is the carved and
  // eroded field itself, a ramp some tens of metres wide through which the wisps show (u_kind.y: its slope); what
  // keeps it from aliasing is the noise's own level of detail (every read is at the sample's footprint), not a
  // threshold.
  return clamp(d * u_kind.y, 0.0, 1.0) * mix(mix(0.45, 1.0, clamp(x * 1.6, 0.0, 1.0)), 0.8, st);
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
    tau += density(p0 + u_lightDir * (s0 + (float(i) + 0.5) * ds), 0, u_texel);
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
uniform vec3 u_lightDir; uniform vec3 u_lightE; uniform vec4 u_march;      // fine step: fraction of the distance, least (m); first light step (m); reach (m)
layout(location = 0) out vec4 o_col;
layout(location = 1) out vec4 o_depth;
vec2 sphere(vec3 o, vec3 d, float R) {
  float b = dot(o, d), c = dot(o, o) - R * R, h = b * b - c;
  if (h < 0.0) return vec2(-1e9, -1e9);                      // a miss: both behind (a "1e9 ahead" here read as "the ray meets the ground" for every ray between the horizon and its mirror above eye level, and no cloud was marched there: the band at the horizon)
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
  // The layer is marched as far as it is seen: to where the ray leaves it, or the reach (the horizon's distance from
  // the eye and the layer, render-side), where the air has taken everything.
  t1 = min(t1, u_march.w);
  vec3 col = vec3(0.0); float T = 1.0, depthW = 0.0, wsum = 0.0;
  if (cloudWind.w > 0.5 && t1 > t0) {
    // Two kinds of step. Coarse ones (5 % of the distance, at least 60 m) look for cloud with the shape alone, read at
    // the step's own footprint so nothing between two samples is missed for long; on finding some the march goes back
    // one coarse step and takes fine ones (u_march.x of the distance, at least u_march.y m) through the cloud with the
    // erosion on, until it has been in clear air for five of them. Steps grow with distance, as a pixel's footprint does.
    float jit = fract(ign(gl_FragCoord.xy) + 0.61803399 * u_frame);
    float c = dot(dir, u_lightDir), ext = cloud.w, thick = cloud.y - cloud.x;
    float t = t0 + jit * clamp(t0 * 0.05, 60.0, 4000.0), tDone = t0, gap = 0.0, airT = -1.0;
    bool fine = false; vec4 air = vec4(0.0, 0.0, 0.0, 1.0);
    float mu0 = max(u_lightDir.y, 0.35);
    for (int i = 0; i < 160; i++) {
      if (float(i) >= u_steps || T < 0.01 || t >= t1) break;
      float sC = clamp(t * 0.05, 60.0, 4000.0), sF = min(max(t * u_march.x, u_march.y) * (3.0 - 2.0 * T), sC);   // longer steps behind cloud: what is seen through 90 % cover needs a third of the care
      // A fine step's sample is placed in its interval by the pixel's and the frame's offset (a fine march that begins
      // at the layer's edge or where the last one ended would otherwise sample every frame on the same shells around
      // the eye: terraces across a cloud's face and teeth along its outline that no number of frames averages away).
      vec3 p = eyeT.xyz + dir * (fine ? min(t + jit * sF, t1) : t);
      float fp = max(t * u_pixel, 1.0);
      if (!fine) {
        g_probe = 0.25;
        float found = density(p, 0, max(fp, 0.5 * sC));
        g_probe = 0.0;
        if (found > 0.0) { fine = true; gap = 0.0; t = max(t - sC, tDone); continue; }
        t += sC; continue;
      }
      float d = density(p, fp < 6.0 ? 2 : 1, max(fp, 0.35 * sF));
      float dt = min(sF, t1 - t);
      t += sF;
      if (d <= 0.0) { gap += 1.0; if (gap > 5.0) { fine = false; tDone = t; } continue; }
      gap = 0.0;
      float cov = g_cov, x = g_x, top = g_top;
      float sigma = ext * d;
      // Optical depth towards the light: steps doubling from u_march.z, the nearest two with the erosion (near the eye).
      float tauL = 0.0, s = u_march.z, along = 0.0;
      for (int k = 0; k < 6; k++) {
        if (float(k) >= u_lightSteps) break;
        tauL += density(p + u_lightDir * (along + 0.5 * s), (k < 2 && fp < 12.0) ? 1 : 0, max(fp, 0.5 * s)) * s;
        along += s; s *= 2.0;
      }
      tauL *= ext;
      // The light's beam where the sample is, not at the eye: through the air above the cloud (the tables'
      // transmittance from the sample's height), so a cloud keeps its sunlight when the eye, below it, is in the haze
      // of sunset, and is lit pink after the Sun has set for the ground.
      vec3 Cp = p - C;
      float lp = length(Cp), rp = RG + max(lp - EARTH_R, 1.0) * 0.001;      // the tables' Earth is 6,360 km
      // The Moon's parallax (gfx/eclipse.js): a sample in the umbra loses the Sun. Outside an eclipse, eclipseOpen is 1.
      float eOpen = eclipseOpen(p);
      vec3 sunP = eclGeom.w < 0.5 ? sunE.rgb : sunFull.rgb * eclipseShown(eOpen), skyP = skyHere(p);
      vec3 Elight = u_lightE * transmittanceTo(u_trans, rp, dot(u_lightDir, Cp) / lp) * eclipseShown(eOpen);
      if (eclGeom.w > 0.5) Elight *= eclipseBeam(eOpen);
      // The column the sample stands in, from the plan (its coverage and top) at the layer's mean density: its optical
      // depth above and below the sample, measured along the vertical.
      float tauCol = ext * thick * top * cov * u_kind.w * 1.6, tauUp = tauCol * (1.0 - x), tauDn = tauCol * x;
      // Light scattered a few times keeps the beam's direction and dies with the depth towards the Sun, so a billow's
      // sunward face is bright and the crease behind it dark: the single scattering exactly (the beam, the phase
      // function), and two more octaves of it with the extinction and the anisotropy halved each time (Wrenninge et
      // al. 2013, [H16]). Everything scattered many times is the diffuse field of a conservatively scattering layer in
      // the Eddington approximation (Shettle and Weinman 1970; similarity-scaled depths tau' = (1 - g) tau, g = 0.85):
      // in a layer of depth T' that passes the fraction t = (2/3 + mu0) / (4/3 + T') of a beam of irradiance E at
      // cosine mu0, the mean radiance at a point with depth b' of cloud beyond it is (mu0 E / pi) t (1/2 + 3/4 b'):
      // most at the lit face of a deep cloud, t / 2 at its far face (its grey base). A tower's side faces a low Sun as
      // its top a high one: mu0 no lower than 0.35 (CHOSEN).
      // 1. The beam scattered once: the phase function, exactly.
      // 2. Light scattered a few to many times near where it entered: it has lost the beam's direction and travels
      //    further than the beam (Wrenninge et al. 2013's octaves, here three depths: e-folding over 2.5, 8 and 33 of
      //    optical depth towards the Sun), leaving as from a white surface of albedo 0.85 where nothing shades it. So
      //    a face turned from the Sun, behind tens of depth, is dark, and a face the Sun grazes is dimmer than one it
      //    strikes: the depth towards the Sun under a grazed surface is the greater.
      // 3. Deep in a thick cloud and at its base, what is left is the diffuse field of a conservatively scattering
      //    layer (Eddington: Shettle and Weinman 1970; scaled depth (1 - g) tau, g = 0.85): the fraction
      //    t = (2/3 + mu0) / (4/3 + T') of the beam's flux comes out below, half of it as radiance towards the base.
      //    It takes over only as (2) dies (by the same depth), so it never lifts a lit or a shaded face.
      float ms = 0.68 * exp(-0.4 * tauL) + 0.24 * exp(-0.12 * tauL) + 0.08 * exp(-0.03 * tauL);
      float tauAll = 0.15 * max(tauCol, tauL * mu0);
      float deep = min((2.0 / 3.0 + mu0) / (4.0 / 3.0 + tauAll), 1.0) * 0.5 * mu0 * (1.0 - exp(-0.1 * tauL));
      vec3 S = Elight * (dualLobe(c) * exp(-tauL) + (0.85 * ms + deep) / M_PI);
      // The sky lights the cloud from above and the ground from below, each through the column between (the diffuse
      // transmission of a conservative layer, 1 / (1 + 3/4 tau')), and less the deeper in the cloud the sample is
      // (its own density: a crease sees less sky than a crest).
      vec3 Eground = (sunP * max(sunDir.y, 0.0) * cloudTransmission(tauCol, max(sunDir.y, 0.05)) + moonE.rgb * max(moonDir.y, 0.0) + skyP) * skyE.w + ${CITY_UP};
      float open = 1.0 - 0.6 * smoothstep(0.1, 0.7, d);
      vec3 amb = (skyP / (1.0 + 0.1125 * tauUp) + Eground / (1.0 + 0.1125 * tauDn)) / M_PI * open;
      vec3 Lsc = S + amb;
      float absorb = 1.0 - exp(-sigma * dt);
      // The air between the eye and the sample (aerial perspective), looked up again when the distance has grown by a fifth.
      float tm = t - sF + 0.5 * dt;
      // (Past the table: shading.js aerialRel.)
      if (tm > airT * 1.2) {
        air = aerial(eyeT.xyz + dir * tm); airT = tm;
      }
      col += T * absorb * (Lsc * exposure() * air.a + air.rgb);
      depthW += T * absorb * tm; wsum += T * absorb;
      T *= 1.0 - absorb;
    }
  }
  float depth = wsum > 1e-4 ? depthW / wsum : 30000.0;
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

// Development probe (sim.debug("clouds", { column: u })): down one screen column, the two models of the air that a far
// cloud and the sky behind it are drawn from. Columns of the output: the aerial table at 20, 60, 110 and 250 km along
// the pixel's ray (pre-exposed in-scatter, transmittance); the sky-view table that way (rgb) and the ray's elevation
// (rad); the table's range (m), the horizon's dip (rad), the exposure.
const PROBE_FS = `#version 300 es
precision highp float;
in vec2 v_uv;
uniform float u_x;
${COMMON_GLSL}
out vec4 o;
void main() {
  vec2 uv = vec2(u_x, v_uv.y);
  vec3 dir = normalize(camFwd.xyz + mix(camRight.w, camUp.w, uv.x) * camRight.xyz + mix(camFwd.w, misc.x, uv.y) * camUp.xyz);
  int c = int(gl_FragCoord.x);
  if (c < 4) o = aerial(eyeT.xyz + dir * (c == 0 ? 20000.0 : c == 1 ? 60000.0 : c == 2 ? 110000.0 : 250000.0));
  else if (c == 4) o = vec4(skyLookup(dir), asin(clamp(toLocal(dir).y, -1.0, 1.0)));
  else o = vec4(atmo.z, horizon.x, exposure(), 0.0);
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

export function cloudLayer({ gl, caps, emptyVao }) {
  const march = caps.hdr ? program(gl, FULLSCREEN_VS, MARCH_FS) : null;
  const resolve = caps.hdr ? program(gl, FULLSCREEN_VS, RESOLVE_FS) : null;
  const composites = [program(gl, COMPOSITE_VS, COMPOSITE_FS(false)), program(gl, COMPOSITE_VS, COMPOSITE_FS(true))];
  const sheet = program(gl, SHEET_VS, SHEET_FS);
  // The noise volumes (NOISE_FS), drawn a few slices a frame from the first prepare(), then mipmapped.
  const noiseProg = march ? program(gl, FULLSCREEN_VS, NOISE_FS) : null;
  const volumeTex = (n) => {
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_3D, t);
    gl.texStorage3D(gl.TEXTURE_3D, Math.floor(Math.log2(n)) + 1, gl.RGBA8, n, n, n);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    for (const w of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T, gl.TEXTURE_WRAP_R]) gl.texParameteri(gl.TEXTURE_3D, w, gl.REPEAT);
    gl.bindTexture(gl.TEXTURE_3D, null);
    return t;
  };
  const shapeTex = march ? volumeTex(SHAPE_SIZE) : null, fineTex = march ? volumeTex(FINE_SIZE) : null;
  const noiseFb = march ? gl.createFramebuffer() : null;
  let shapeReady = false, noiseSlice = 0;
  const buildNoise = () => {
    gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND);
    gl.bindFramebuffer(gl.FRAMEBUFFER, noiseFb);
    gl.useProgram(noiseProg.p);
    for (let k = 0; k < 24 && noiseSlice < SHAPE_SIZE + FINE_SIZE; k++, noiseSlice++) {
      const fineOne = noiseSlice >= SHAPE_SIZE, n = fineOne ? FINE_SIZE : SHAPE_SIZE, z = fineOne ? noiseSlice - SHAPE_SIZE : noiseSlice;
      gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, fineOne ? fineTex : shapeTex, 0, z);
      gl.uniform1f(noiseProg.uniforms.u_z, (z + 0.5) / n); gl.uniform1i(noiseProg.uniforms.u_what, fineOne ? 1 : 0);
      fullscreen(gl, emptyVao, n, n);
    }
    gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, null, 0, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    if (noiseSlice < SHAPE_SIZE + FINE_SIZE) return;
    for (const t of [shapeTex, fineTex]) { gl.bindTexture(gl.TEXTURE_3D, t); gl.generateMipmap(gl.TEXTURE_3D); }
    gl.bindTexture(gl.TEXTURE_3D, null);
    shapeReady = true;
  };
  /** The two volumes on their units (13, 14: 3D targets, the 2D textures of those units are untouched), or off them. */
  const bindVolumes = (U, on) => {
    gl.activeTexture(gl.TEXTURE0 + 13); gl.bindTexture(gl.TEXTURE_3D, on ? shapeTex : null); if (on) gl.uniform1i(U.u_shape, 13);
    gl.activeTexture(gl.TEXTURE0 + 14); gl.bindTexture(gl.TEXTURE_3D, on ? fineTex : null); if (on) gl.uniform1i(U.u_fine, 14);
    gl.activeTexture(gl.TEXTURE0);
  };
  /** The layer's kind for the density (DENSITY_GLSL u_kind), from the frame's weather (render.js f.clouds). */
  const kindOf = (f) => f?.clouds?.kind ?? [0, 2.2, 0.5, 0.6];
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
  // The development probe (PROBE_FS): armed by debug({ column }), drawn and read at the end of the next prepare().
  let probeProg = null, probeTex = null, probeFb = null, probeWant = null, probeOut = null;
  const runProbe = (h) => {
    probeProg ??= program(gl, FULLSCREEN_VS, PROBE_FS);
    if (!probeTex) { probeTex = texture2d(gl, 6, 256, gl.RGBA32F, gl.RGBA, gl.FLOAT, gl.NEAREST); probeFb = target(gl, probeTex); }
    gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND);
    gl.bindFramebuffer(gl.FRAMEBUFFER, probeFb);
    gl.useProgram(probeProg.p); gl.uniform1f(probeProg.uniforms.u_x, probeWant);
    fullscreen(gl, emptyVao, 6, 256);
    const air = new Float32Array(6 * 256 * 4); gl.readPixels(0, 0, 6, 256, gl.RGBA, gl.FLOAT, air);
    // The resolved clouds down the same column (premultiplied pre-exposed radiance, transmittance) and their depth (m).
    const hx = Math.min(histSize[0] - 1, Math.floor(probeWant * histSize[0])), mx = Math.min(size[0] - 1, Math.floor(probeWant * size[0]));
    const clouds = new Float32Array(histSize[1] * 4), depth = new Float32Array(size[1] * 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, histFb[ping]); gl.readPixels(hx, 0, 1, histSize[1], gl.RGBA, gl.FLOAT, clouds);
    gl.bindFramebuffer(gl.FRAMEBUFFER, marchFb); gl.readBuffer(gl.COLOR_ATTACHMENT1); gl.readPixels(mx, 0, 1, size[1], gl.RGBA, gl.FLOAT, depth); gl.readBuffer(gl.COLOR_ATTACHMENT0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    probeOut = { column: probeWant, air: Array.from(air), clouds: Array.from(clouds), depth: Array.from(depth), error: gl.getError() };
    probeWant = null;
  };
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
    bindVolumes(U, true);
    gl.uniform3f(U.u_map, w.cx, w.cz, w.side); gl.uniform3f(U.u_lightDir, ...w.dir); gl.uniform4f(U.u_kind, ...w.kind);
    gl.uniform1f(U.u_steps, w.steps); gl.uniform1f(U.u_texel, w.side / w.size);
    fullscreen(gl, emptyVao, w.size, w.size);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    bindVolumes(U, false);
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
    debug(what) { if (what && what.column !== undefined) { probeWant = what.column; probeOut = null; return "armed"; } return probeOut; },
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
      const kind = clouds.kind ?? kindOf(null);
      const key = [clouds.base, clouds.top, clouds.threshold, clouds.extinction, ...kind, S.size, S.texel, S.steps].join();
      // Stale: the Sun's rays have moved half a texel at the ground, or the wanted centre is an eighth of the side away.
      const turned = d ? Math.hypot(sunDir[0] / sunDir[1] - d.dir[0] / d.dir[1], sunDir[2] / sunDir[1] - d.dir[2] / d.dir[1]) * (mid - groundMsl) : Infinity;
      if (!d || d.key !== key || turned > 0.5 * S.texel || Math.max(Math.abs(cx - d.cx), Math.abs(cz - d.cz)) > side / 8) {
        const snap = (v) => Math.round(v / S.texel) * S.texel;
        map.want = { cx: snap(cx), cz: snap(cz), side, size: S.size, steps: S.steps, dir: [...sunDir], key, kind };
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
      if (march && !shapeReady) buildNoise();
      mode = volumetric(f) ? "volume" : "sheet";
      if (mode === "volume" && map.want && map.want !== map.drawn) drawShadowMap();
      if (mode !== "volume") { lastWork = null; return; }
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
      bindVolumes(U, true);
      gl.uniform4f(U.u_kind, ...kindOf(f));
      // The march's reach: to the layer's horizon (where a ray from the eye grazing the sea leaves the layer's top).
      const RE = 6371000, reach = Math.min(600000, Math.sqrt(2 * RE * Math.max(f.eyeMsl, 2)) + Math.sqrt(2 * RE * f.cloudTop));
      gl.uniform4f(U.u_march, T.fine?.[0] ?? 0.006, T.fine?.[1] ?? 14, T.fine?.[2] ?? 22, reach);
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
      bindVolumes(U, false);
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
      gl.uniform1f(R.u_fresh, up === 2 ? 0.2 : 0.08);
      fullscreen(gl, emptyVao, histSize[0], histSize[1]);
      gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, null);
      gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, null);
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, null);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      ping = out; histValid = true;
      prevViewProj.set(f.viewProj);
      if (probeWant !== null) runProbe();
      lastWork = { pixels: w * h, steps, lightSteps: T.light, densityReadsPerPixelMax: steps * (1 + T.light), resolvePixels: histSize[0] * histSize[1] };
    },
    /** The far pass (render.js): the deck beyond the near pass's far plane. */
    drawFar() {},
    draw(f) {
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
