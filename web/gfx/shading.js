// GLSL shared by every scene pass: the per-frame uniform block, aerial perspective, sunlight and skylight on a
// surface (with terrain and cloud shadows), and the pass's output. Units: illuminance in lux, luminance in cd/m2;
// every pass writes luminance multiplied by the frame's exposure ("pre-exposed", as in Lagarde and de Rousiers
// 2014, "Moving Frostbite to Physically Based Rendering", section 5.1), so values stay in half-float range.
import { TONE_GLSL } from "./tone.js";
import { atmosphere, atmosphereGlsl } from "./atmosphere.js";
import { SHADOW_GLSL } from "./shadow.js";
import { ECLIPSE_GLSL } from "./eclipse.js";
import { OCCLUSION_GLSL } from "./occlusion.js";

/** The cloud plan's noise octaves: weight, scale (m), offset. Shared with the coverage quantile (clouds.js). */
// Fair-weather cumulus are 0.3 to 1 km across, many small and few large (a power law: Benner and Curry 1998, "Characteristics
// of small tropical cumulus clouds and their impact on the environment", JGR 103), gathered in clusters with clear air
// between: most of the weight is on the octaves whose features (a tile's eighth) are 1.2 km and 0.5 km, the 4.6 km
// octave gathers them, the 0.2 km one breaks their outlines. (Before: 0.55 of the weight at 2.9 km, cumulus 3 to 10 km wide.)
export const COVERAGE_OCTAVES = [[0.30, 37000, 0.0], [0.32, 9700, 0.31], [0.26, 4100, 0.7], [0.12, 1700, 0.13]];

/** Float offsets of the frame block's members (std140: a mat4, then vec4s). */
export const FRAME = {
  viewProj: 0, eyeT: 16, sunDir: 20, sunE: 24, moonDir: 28, moonE: 32, skyE: 36, camRight: 40, camUp: 44, camFwd: 48,
  misc: 52, grid0: 56, grid1: 60, grid2: 64, gridSize: 68, atmo: 72, lightTOA: 76, cloud: 80, cloudWind: 84, season: 88, white: 92, observer: 96,
  localX: 100, localY: 104, localZ: 108, horizon: 112,
  sunFull: 116, skyFull: 120, eclGeom: 124, umbraE: 128, moonAt: 132, cloudMap: 136,
  prevViewProj: 140, occl: 156, depthInfo: 160, depthFront: 164,
  size: 168,
};

export const FRAME_GLSL = `
layout(std140) uniform Frame {
  mat4 viewProj;
  vec4 eyeT;       // eye (scene metres), seconds of simulation
  vec4 sunDir;     // unit vector to the Sun; w its angular radius (rad)
  vec4 sunE;       // illuminance (lux) of the Sun's beam at the eye, normal to it; w the exposure
  vec4 moonDir;    // unit vector to the Moon; w its angular radius as drawn (rad)
  vec4 moonE;      // illuminance (lux) of the Moon's beam at the eye; w its illuminated fraction
  vec4 skyE;       // illuminance (lux) of the sky on a horizontal surface; w the ground's albedo
  vec4 camRight;   // w: tangent of the view's left edge
  vec4 camUp;      // w: right edge
  vec4 camFwd;     // w: bottom edge
  vec4 misc;       // tangent of the top edge, radians per pixel, device pixel ratio, quality (0 low, 1 medium, 2 high)
  vec4 grid0; vec4 grid1; vec4 grid2;   // scene (x, z) -> terrain grid (column, row), quadratic
  vec4 gridSize;   // columns, rows, 1 / columns, 1 / rows
  vec4 atmo;       // eye height above sea (m), the scene origin's height above sea (m), aerial table range (m), lights-on 0..1
  vec4 lightTOA;   // Sun and Moon illuminance above the atmosphere (lux), sky glow at the zenith (cd/m2), visibility (m)
  vec4 cloud;      // base and top (m above sea), coverage threshold, extinction (1/m) at full density
  vec4 cloudWind;  // drift (m) east and south, unused, clouds on
  vec4 season;     // deciduous leaf 0..1, autumn colour 0..1, grass green 0..1, surface detail on
  vec4 white;      // chromatic adaptation gains (rgb), applied at display (tone.js)
  vec4 observer;   // terrestrial refraction k (0 in flight; observer mode 0.13: regions.js), city shadows on (0/1), city grid columns, rows
  // The continental world (render.js, world/frame.js): the eye's own east, up and south axes in scene axes (the sky's
  // tables are in the eye's frame; the scene's frame is the region's, or one re-anchored under the eye far from any).
  vec4 localX; vec4 localY; vec4 localZ;
  vec4 horizon;    // elevation of the atmosphere model's horizon from the eye (rad, <= 0), the aerial table's range (m), 0, 0
  // The eclipse (gfx/eclipse.js). eclGeom.w is 0 outside one, and then sunHere and skyHere are the eye's beams exactly.
  vec4 sunFull;    // the Sun's beam with the Moon out of the way (lux); w unused
  vec4 skyFull;    // the daylight sky's illuminance with the Moon out of the way (lux); w the eye's umbra weight
  vec4 eclGeom;    // Moon distance (m), Moon radius (m), fraction of the Sun covered at the eye, 1 while an eclipse is on
  vec4 umbraE;     // umbral sky illuminance on a horizontal surface (lux)
  vec4 moonAt;     // the Moon's position in scene metres, where the sky was computed (the aircraft, or this eye)
  vec4 cloudMap;   // the clouds' shadow map (layers/clouds.js): centre (m, in the drifting clouds' frame), 1 / its side (1/m), on (0/1)
  // Last frame, for what is read from it (gfx/occlusion.js: screen-space occlusion and the resolved depth).
  mat4 prevViewProj;   // scene point -> last frame's clip space
  vec4 occl;       // 1 when u_occlusion holds a frame; the contact shadow's light (0 none, 1 Sun, 2 Moon); 1 / the scene target's width, height
  vec4 depthInfo;  // last frame's near and far planes (m); unused; 1 when u_sceneDepth holds a frame
  vec4 depthFront; // near and far planes (m) of what last frame drew in the front depth range (the cockpit, or the airframe from high up); 0: nothing
};
/** A scene direction in the eye's own east-up-south axes (the sky's tables). */
vec3 toLocal(vec3 d) { return vec3(dot(localX.xyz, d), dot(localY.xyz, d), dot(localZ.xyz, d)); }
/** Terrestrial refraction (regions.js bendDrop): a scene point lifted by k d^2 / 2R, d its horizontal distance from the eye.
 * For gl_Position only; shading keeps the true point. k = 0 (flight) leaves it unchanged. */
vec3 bend(vec3 p) { vec2 d = p.xz - eyeT.xz; return vec3(p.x, p.y + observer.x * dot(d, d) / (2.0 * 6371000.0), p.z); }
`;

/** The aerial-perspective table's layout: azimuth bins (+2 wrap columns) per slice, elevation bins, distance slices. */
export const AERIAL = { az: 48, el: 32, slices: 16 };
/** The sky-view table's size: azimuth, elevation. */
export const SKY_VIEW = [192, 108];
/**
 * The two tables written every frame share one texture (u_sky: one sampler in every scene program instead of two): the
 * aerial table in the rows from 0, then `gap` empty rows, then the sky view from row `skyY` with one wrap column each
 * side (azimuth is periodic; the table's own texture had REPEAT). Lookups keep half a texel inside their own rows
 * (skyLookup, aerialRel below), as CLAMP_TO_EDGE did. Written by gfx/sky-luts.js.
 */
export const SKY_ATLAS = { w: Math.max((AERIAL.az + 2) * AERIAL.slices, SKY_VIEW[0] + 2), h: AERIAL.el + 2 + SKY_VIEW[1], skyY: AERIAL.el + 2, gap: 2 };

export const COMMON_GLSL = `
${FRAME_GLSL}
uniform sampler2D u_cityHeight; uniform sampler2D u_cloudShadow;
// The region's grid maps, one array (layers/terrain.js): layer 0 the terrain's shadow (r Sun, g Moon), 1 the terrain's
// normal (rg) and water mask (b), 2 the land cover's composition. One sampler instead of three.
uniform highp sampler2DArray u_ground;
uniform sampler2D u_detail; uniform sampler2D u_trans;
// The sky-view and aerial-perspective tables in one texture (gfx/sky-luts.js SKY_ATLAS).
uniform sampler2D u_sky;
${atmosphereGlsl(atmosphere())}
const float EARTH_R = 6371000.0;
const float M_PI = 3.14159265;
float exposure() { return sunE.w; }
/** Height above sea of a scene point: the scene's plane is tangent at its origin, the Earth falls away from it. */
float altitudeOf(vec3 p) { return p.y + atmo.y + dot(p.xz, p.xz) / (2.0 * EARTH_R); }
vec2 gridOf(vec2 xz) {
  float x = xz.x, z = xz.y;
  return vec2(grid0.x + grid0.y * x + grid0.z * z + grid0.w * x * x + grid1.x * x * z + grid1.y * z * z,
              grid1.z + grid1.w * x + grid2.x * z + grid2.y * x * x + grid2.z * x * z + grid2.w * z * z);
}
/** Texture coordinates of a scene point in any one-texel-per-terrain-node texture. */
vec2 gridUv(vec3 p) { return (gridOf(p.xz) + 0.5) * gridSize.zw; }
// Elevation to the tables' v: more rows near the horizon, where the sky changes fastest. The rows are centred on the
// horizon as the eye sees it (Hillaire 2020, 5.3: its elevation below the level grows with height, 4.9 degrees at 24 km),
// so the bright limb seen from high up is resolved; at the ground (horizon.x near 0) the mapping is the one before.
float elevationV(float y) {
  float el = asin(clamp(y, -1.0, 1.0)), h = horizon.x;
  return el >= h ? 0.5 + 0.5 * sqrt((el - h) / (0.5 * M_PI - h)) : 0.5 - 0.5 * sqrt((h - el) / (0.5 * M_PI + h));
}
float azimuthU(vec3 d) { return fract(atan(d.x, -d.z) / (2.0 * M_PI) + 1.0); }
vec4 lutUnpack(vec4 v) {
#ifdef LDR
  return vec4(v.rgb / max(1.0 - v.rgb, 1.0 / 255.0), v.a);
#else
  return v;
#endif
}
/** The sky's pre-exposed luminance in direction d (no Sun or Moon disc), from the sky-view table. */
vec3 skyLookup(vec3 d) {
  vec3 l = toLocal(d);
  vec2 px = vec2(1.0 + azimuthU(l) * ${SKY_VIEW[0]}.0, ${SKY_ATLAS.skyY}.0 + clamp(elevationV(l.y) * ${SKY_VIEW[1]}.0, 0.5, ${SKY_VIEW[1] - 0.5}));
  return lutUnpack(textureLod(u_sky, px / vec2(${SKY_ATLAS.w}.0, ${SKY_ATLAS.h}.0), 0.0)).rgb;
}
/** Aerial perspective between the eye and p: pre-exposed in-scattered luminance and transmittance. */
vec4 aerialRel(vec3 v) {
  float d = length(v); vec3 dir = toLocal(v / max(d, 1e-3));
  float s = float(${AERIAL.slices}) * sqrt(d / atmo.z) - 1.0;
  float u = azimuthU(dir) * float(${AERIAL.az}) + 1.0, vv = clamp(elevationV(dir.y) * ${AERIAL.el}.0, 0.5, ${AERIAL.el - 0.5}) / ${SKY_ATLAS.h}.0;
  float W = ${SKY_ATLAS.w}.0;
  float k0 = clamp(floor(s), 0.0, float(${AERIAL.slices - 1})), k1 = min(k0 + 1.0, float(${AERIAL.slices - 1}));
  vec4 a = lutUnpack(textureLod(u_sky, vec2((k0 * float(${AERIAL.az + 2}) + u) / W, vv), 0.0));
  vec4 b = lutUnpack(textureLod(u_sky, vec2((k1 * float(${AERIAL.az + 2}) + u) / W, vv), 0.0));
  if (s < 0.0) { float t = clamp(s + 1.0, 0.0, 1.0); return vec4(a.rgb * t, mix(1.0, a.a, t)); }
  return mix(a, b, clamp(s - k0, 0.0, 1.0));
}
vec4 aerial(vec3 p) { return aerialRel(p - eyeT.xyz); }
float eclipseOpen(vec3 p);
vec3 applyAerial(vec3 exposed, vec3 p) {
  vec4 a = aerial(p);
  // Daylight path is the line above, unchanged. In an eclipse the air along a ray into the
  // umbra scatters twilight, not the sunlit table, so the haze darkens toward the shadow.
  if (eclGeom.w < 0.5) return exposed * a.a + a.rgb;
  // Sample the surface, not mid-ray: a ray that ends in sunlight has its midpoint still in the
  // shadow column, and darkening that killed the sunlit ring. Umbra air keeps a quarter of the
  // table so the shadowed distance still has form.
  float o = eclipseOpen(p);
  float sh = 1.0 - smoothstep(0.0, 0.04, o);
  return exposed * a.a + a.rgb * mix(1.0, 0.25, sh);
}
/** The same for a position relative to the eye (camera-relative passes: the continental world, layers/globe.js). */
vec3 applyAerialRel(vec3 exposed, vec3 v) {
  vec4 a = aerialRel(v);
  if (eclGeom.w < 0.5) return exposed * a.a + a.rgb;
  float o = eclipseOpen(eyeT.xyz + v);
  float sh = 1.0 - smoothstep(0.0, 0.04, o);
  return exposed * a.a + a.rgb * mix(1.0, 0.25, sh);
}

// The detail texture with C2 interpolation between texels (Quilez, "improved texture interpolation"): bilinear's
// creases would show as straight edges where a threshold cuts the noise (cloud edges). Base level only.
vec4 smoothTexel(vec2 q) {
  vec2 tq = q * 256.0 + 0.5, iq = floor(tq), fq = tq - iq;
  fq = fq * fq * fq * (fq * (fq * 6.0 - 15.0) + 10.0);
  return textureLod(u_detail, (iq + fq - 0.5) / 256.0, 0.0);
}
// The clouds' plan: where cumulus columns stand (0 to 1), from three octaves of the detail noise (bilinear: the
// quintic interpolation of smoothTexel leaves flat plateaus at texel centres whose contours step along the texel grid) at scales of
// 23, 7.3 and 2.9 km (ratios not commensurate, so the field does not visibly repeat), thresholded softly so that
// the chosen coverage of the sky is cloud (cloud.z holds the threshold, render.js). The volume (clouds.js) carves its shapes
// inside these columns; the shadows below use the same field, so they fall where the clouds are.
float cloudCoverageAt(vec2 xz, float lod) {
  vec2 q = xz + cloudWind.xy;
  // Each octave is turned by its own angle, so the tiles of two octaves never line up into a lattice seen from altitude.
  // lod: log2 of the footprint over 700 m, 0 at and below it. Each octave takes its own level from the footprint and its
  // own texel (a 256-texel tile), half a level sharp: one level for all aliased the fine octaves to grain far away.
  float fpx = 700.0 * exp2(lod), on = smoothstep(0.0, 1.0, lod);
  float n = ${COVERAGE_OCTAVES.map(([w, s, o]) => `${w.toFixed(2)} * textureLod(u_detail, mat2(${Math.cos(o * 7 + 0.4).toFixed(5)}, ${Math.sin(o * 7 + 0.4).toFixed(5)}, ${(-Math.sin(o * 7 + 0.4)).toFixed(5)}, ${Math.cos(o * 7 + 0.4).toFixed(5)}) * q / ${s.toFixed(1)} + ${o.toFixed(2)}, on * max(log2(fpx * ${(256 / s).toFixed(5)}) - 0.5, 0.0)).${o > 0.5 ? "g" : "r"}`).join(" + ")};
  return smoothstep(cloud.z - 0.06, cloud.z + 0.10, n);
}
float cloudCoverage(vec2 xz) { return cloudCoverageAt(xz, 0.0); }
/** Cloud density (0 to 1) of the layer above a horizontal position, for the reflections and the low tier's sheet. */
float cloudDensity(vec2 xz) { float c = cloudCoverage(xz); return c * c; }
/**
 * Fraction of the beam from direction L that reaches p through the cloud layer, direct and diffuse together
 * (cloudTransmission below).
 * With the volume drawn (medium and high tiers) the optical depth is the volume's own, marched along the Sun's rays
 * into a map (layers/clouds.js, the shadow map: one texel per ray, addressed by where the ray crosses the reference
 * height), so a shadow lies under each cumulus the eye sees and the gaps between them are sunlit. The plan alone
 * (the low tier's sheet, and beyond the map's edge) gives the column's depth at mid-layer: extinction x the column's
 * thickness (taller where coverage is higher) x its density.
 */
/**
 * Total transmission (direct plus diffuse) of a cloud of vertical optical depth tau for a beam at cosine mu0 from the
 * vertical: the Eddington solution for conservative scattering (Shettle and Weinman 1970, "The transfer of solar
 * irradiance through inhomogeneous turbid atmospheres evaluated by Eddington's approximation", J. Atmos. Sci. 27;
 * Liou 2002, "An Introduction to Atmospheric Radiation", 6.5), asymmetry g = 0.85 for water droplets. Cloud droplets do
 * not absorb visible light: what does not come out of the top comes out of the base, so a cumulus of depth 15 under
 * a high Sun still passes 45 % of the beam, as diffuse light. (The form before this halved it: shadows 2.4x too dark.)
 */
float cloudTransmission(float tau, float mu0) {
  return ((2.0 / 3.0 + mu0) + (2.0 / 3.0 - mu0) * exp(-tau / mu0)) / (4.0 / 3.0 + 0.15 * tau);
}
/** The fraction of a beam from L that the whole cloud column on the ray through p passes (direct plus diffuse), wherever p is on it. */
float cloudColumn(vec3 p, vec3 L) {
  float ly = max(L.y, 0.02);
  float h = altitudeOf(p), mid = cloud.x + 0.35 * (cloud.y - cloud.x);
  vec2 at = p.xz + L.xz / ly * (mid - h);
  vec2 uv = (at + cloudWind.xy - cloudMap.xy) * cloudMap.z + 0.5;
  float m = textureLod(u_cloudShadow, uv, 0.0).r;
  if (cloudWind.w < 0.5 || L.y < 0.02) return 1.0;
  float edge = cloudMap.w > 0.5 ? smoothstep(0.40, 0.49, max(abs(uv.x - 0.5), abs(uv.y - 0.5))) : 1.0;
  if (edge <= 0.0) return m;
  float c = cloudCoverage(at);
  float tau = cloud.w * (cloud.y - cloud.x) * 0.45 * c * c * (0.4 + 0.6 * c);
  return mix(m, cloudTransmission(tau, L.y), edge);
}
float cloudShadow(vec3 p, vec3 L) {
  float ly = max(L.y, 0.02);
  float h = altitudeOf(p), mid = cloud.x + 0.35 * (cloud.y - cloud.x);
  vec2 at = p.xz + L.xz / ly * (mid - h);
  vec2 uv = (at + cloudWind.xy - cloudMap.xy) * cloudMap.z + 0.5;
  float m = texture(u_cloudShadow, uv).r;
  if (cloudWind.w < 0.5 || L.y < 0.02 || h > mid) return 1.0;
  float edge = cloudMap.w > 0.5 ? smoothstep(0.40, 0.49, max(abs(uv.x - 0.5), abs(uv.y - 0.5))) : 1.0;
  if (edge <= 0.0) return m;
  float c = cloudCoverage(at);
  float tau = cloud.w * (cloud.y - cloud.x) * 0.45 * c * c * (0.4 + 0.6 * c);
  return mix(m, cloudTransmission(tau, L.y), edge);
}
${SHADOW_GLSL}
${ECLIPSE_GLSL}
${OCCLUSION_GLSL}
/** Sun and Moon visibility past the terrain (r, g of the shadow texture) and past the objects (gfx/shadow.js) at p. */
/** The city's shadow on p from a low Sun (gfx/cityshadow.js): 1 lit, 0 shadowed; 1 when the region has no city grid. */
float cityShadow(vec3 p) {
  if (observer.y < 0.5 || sunDir.y < -0.02) return 1.0;
  float vis = 1.0, s = 35.0;
  for (int k = 0; k < 24; k++) {
    vec3 q = p + sunDir.xyz * s;
    // The city grid is the terrain grid at twice its posting: node (2 c, 2 r).
    float H = texture(u_cityHeight, (gridOf(q.xz) * 2.0 + 0.5) / observer.zw).r;
    vis = min(vis, clamp((altitudeOf(q) - H) / (s * 0.0093) + 0.5, 0.0, 1.0));
    if (vis <= 0.0) break;
    s *= 1.2;
  }
  return vis;
}
vec2 terrainShadow(vec3 p) { return textureLod(u_ground, vec3(gridUv(p), 0.0), 0.0).rg * objectShadow(p) * vec2(cityShadow(p), 1.0); }
/**
 * Illuminance (lux) on a surface with normal n at p: the Sun's and Moon's beams where they are not shadowed,
 * the sky (half the hemisphere's light for a vertical surface, none for one facing down), and light from the
 * ground below (the sky and Sun reflected at the ground's albedo).
 */
vec3 irradiance(vec3 n, vec3 p, vec2 vis, float skyVis) {
  float cs = cloudShadow(p, sunDir.xyz);
  vec3 sunP = sunHere(p), skyP = skyHere(p);
#ifndef OCCLUSION_OFF
  // Screen-space occlusion from last frame (gfx/occlusion.js): contact shadows on the casting light's beam, ambient
  // visibility (with the cavity's own bounce, for a mid albedo of 0.3) on the sky's light and the ground's.
  vec2 occ = sceneOcclusion(p);
  vis *= contactVis(occ);
  float av = multiBounce(occ.x, 0.3);
#else
  float av = 1.0;
#endif
  vec3 beam = sunP * max(dot(n, sunDir.xyz), 0.0) * vis.x * cs + moonE.rgb * max(dot(n, moonDir.xyz), 0.0) * vis.y;
  vec3 down = (sunP * max(sunDir.y, 0.0) * cs + moonE.rgb * max(moonDir.y, 0.0) + skyP) * skyE.w;
  return beam + (skyP * (0.5 + 0.5 * n.y) * skyVis + down * (0.5 - 0.5 * n.y)) * av + lampLight(p, n);
}
${TONE_GLSL}
/** A pass's output: pre-exposed luminance, alpha. Without float targets (LDR) the display transform happens here. */
// Fragment stage only (the dither reads gl_FragCoord): a vertex shader that includes this GLSL did not compile without
// float targets, so the page did not start there (found 6 December with ?ldr=1).
#ifdef SIM_FRAGMENT
vec4 finish(vec3 c, float alpha) {
#ifdef LDR
  vec3 s = srgbEncode(filmicTone(scotopic(c * white.rgb, exposure()), toeFor(exposure())));
  return vec4(s + (ign(gl_FragCoord.xy) - 0.5) / 255.0, alpha);
#else
  return vec4(min(c, vec3(60000.0)), alpha);
#endif
}
#endif
`;
