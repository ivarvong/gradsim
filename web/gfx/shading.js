// GLSL shared by every scene pass: the per-frame uniform block, aerial perspective, sunlight and skylight on a
// surface (with terrain and cloud shadows), and the pass's output. Units: illuminance in lux, luminance in cd/m2;
// every pass writes luminance multiplied by the frame's exposure ("pre-exposed", as in Lagarde and de Rousiers
// 2014, "Moving Frostbite to Physically Based Rendering", section 5.1), so values stay in half-float range.
import { TONE_GLSL } from "./tone.js";
import { atmosphere, atmosphereGlsl } from "./atmosphere.js";
import { SHADOW_GLSL } from "./shadow.js";
import { ECLIPSE_GLSL } from "./eclipse.js";

/** The cloud plan's noise octaves: weight, scale (m), offset. Shared with the coverage quantile (clouds.js). */
export const COVERAGE_OCTAVES = [[0.55, 23000, 0.0], [0.30, 7300, 0.31], [0.15, 2900, 0.7]];

/** Float offsets of the frame block's members (std140: a mat4, then vec4s). */
export const FRAME = {
  viewProj: 0, eyeT: 16, sunDir: 20, sunE: 24, moonDir: 28, moonE: 32, skyE: 36, camRight: 40, camUp: 44, camFwd: 48,
  misc: 52, grid0: 56, grid1: 60, grid2: 64, gridSize: 68, atmo: 72, lightTOA: 76, cloud: 80, cloudWind: 84, season: 88, white: 92, observer: 96,
  localX: 100, localY: 104, localZ: 108, horizon: 112,
  sunFull: 116, skyFull: 120, eclGeom: 124, umbraE: 128, moonAt: 132,
  size: 136,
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
};
/** A scene direction in the eye's own east-up-south axes (the sky's tables). */
vec3 toLocal(vec3 d) { return vec3(dot(localX.xyz, d), dot(localY.xyz, d), dot(localZ.xyz, d)); }
/** Terrestrial refraction (regions.js bendDrop): a scene point lifted by k d^2 / 2R, d its horizontal distance from the eye.
 * For gl_Position only; shading keeps the true point. k = 0 (flight) leaves it unchanged. */
vec3 bend(vec3 p) { vec2 d = p.xz - eyeT.xz; return vec3(p.x, p.y + observer.x * dot(d, d) / (2.0 * 6371000.0), p.z); }
`;

/** The aerial-perspective table's layout: azimuth bins (+2 wrap columns) per slice, elevation bins, distance slices. */
export const AERIAL = { az: 48, el: 32, slices: 16 };

export const COMMON_GLSL = `
${FRAME_GLSL}
uniform sampler2D u_cityHeight;
uniform sampler2D u_detail; uniform sampler2D u_shadow; uniform sampler2D u_trans; uniform sampler2D u_skyView; uniform sampler2D u_aerial;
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
vec3 skyLookup(vec3 d) { vec3 l = toLocal(d); return lutUnpack(texture(u_skyView, vec2(azimuthU(l), elevationV(l.y)))).rgb; }
/** Aerial perspective between the eye and p: pre-exposed in-scattered luminance and transmittance. */
vec4 aerialRel(vec3 v) {
  float d = length(v); vec3 dir = toLocal(v / max(d, 1e-3));
  float s = float(${AERIAL.slices}) * sqrt(d / atmo.z) - 1.0;
  float u = azimuthU(dir) * float(${AERIAL.az}) + 1.0, vv = elevationV(dir.y);
  float W = float(${(AERIAL.az + 2) * AERIAL.slices});
  float k0 = clamp(floor(s), 0.0, float(${AERIAL.slices - 1})), k1 = min(k0 + 1.0, float(${AERIAL.slices - 1}));
  vec4 a = lutUnpack(texture(u_aerial, vec2((k0 * float(${AERIAL.az + 2}) + u) / W, vv)));
  vec4 b = lutUnpack(texture(u_aerial, vec2((k1 * float(${AERIAL.az + 2}) + u) / W, vv)));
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
  // Below 8 km this is the ground-level aerial, as before the altitude grade. The cockpit
  // totality view uses it. Above that the shadowed ground stays dark: a transmittance floor
  // and a strong in-scatter lit the umbra back up to a yellow-green photograph.
  if (atmo.x < 8000.0) {
    float shLow = 1.0 - smoothstep(0.0, 0.04, o);
    return exposed * a.a + a.rgb * mix(1.0, 0.25, shLow);
  }
  float sh = 1.0 - smoothstep(0.0, 0.25, o);
  float trans = mix(a.a, a.a * 0.30, sh);
  return exposed * trans + a.rgb * mix(1.0, 0.05, sh);
}
/** The same for a position relative to the eye (camera-relative passes: the continental world, layers/globe.js). */
vec3 applyAerialRel(vec3 exposed, vec3 v) {
  vec4 a = aerialRel(v);
  if (eclGeom.w < 0.5) return exposed * a.a + a.rgb;
  float o = eclipseOpen(eyeT.xyz + v);
  if (atmo.x < 8000.0) {
    float shLow = 1.0 - smoothstep(0.0, 0.04, o);
    return exposed * a.a + a.rgb * mix(1.0, 0.25, shLow);
  }
  float sh = 1.0 - smoothstep(0.0, 0.25, o);
  float trans = mix(a.a, a.a * 0.30, sh);
  return exposed * trans + a.rgb * mix(1.0, 0.05, sh);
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
float hash21(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
float valueNoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = hash21(i), b = hash21(i + vec2(1.0, 0.0)), c = hash21(i + vec2(0.0, 1.0)), d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}
// foot is the pixel's footprint in metres (distance times radians per pixel). Each octave is
// band-limited to that footprint and faded once the pixel is coarser than its features, so a
// far deck is a soft field and not the finest octave aliased to a grid. At foot 0 this is the
// three texture octaves exactly, which is what coverageThreshold quantiles.
float cloudCoverageAt(vec2 xz, float foot) {
  vec2 q = xz + cloudWind.xy;
  float n = 0.0, wsum = 0.0;
  ${COVERAGE_OCTAVES.map(([w, s, o]) => {
    const ch = o > 0.5 ? "g" : "r";
    return `{
    float feature = ${s.toFixed(1)} * 0.22;
    float keep = 1.0 - smoothstep(feature * 0.45, feature * 1.6, foot);
    if (keep > 0.02) {
      vec2 uv = q / ${s.toFixed(1)} + ${o.toFixed(2)};
      float texel = ${s.toFixed(1)} / 256.0;
      float lod = clamp(log2(max(foot / texel, 1.0)), 0.0, 8.0);
      float tex = textureLod(u_detail, uv, lod).${ch};
      // Past a couple of texels a pixel, the mip is not trusted: a value noise
      // at least four pixels across cannot alias into a grid.
      float wave = max(feature, foot * 4.0);
      float analytic = valueNoise(q / wave + ${o.toFixed(2)});
      float far = smoothstep(texel * 1.5, texel * 5.0, foot);
      n += ${w.toFixed(2)} * keep * mix(tex, analytic, far);
      wsum += ${w.toFixed(2)} * keep;
    }
  }`;
  }).join("\n  ")}
  n = n / max(wsum, 1e-3);
  float edge = 0.06 + min(foot / 9000.0, 0.10);
  return smoothstep(cloud.z - edge, cloud.z + 0.10 + edge, n);
}
float cloudCoverage(vec2 xz) { return cloudCoverageAt(xz, 0.0); }
/** Cloud density (0 to 1) of the layer above a horizontal position, for the reflections and the low tier's sheet. */
float cloudDensity(vec2 xz) { float c = cloudCoverage(xz); return c * c; }
/**
 * Fraction of the direct beam from direction L that passes the cloud layer to reach p: optical depth of the column
 * the beam crosses at mid-layer, extinction x the column's thickness (taller where coverage is higher, as in the
 * volume) x its density; the direct beam plus forward-scattered light (two-stream diffuse transmission, asymmetry
 * 0.85; Bohren 1987).
 */
float cloudShadow(vec3 p, vec3 L) {
  if (cloudWind.w < 0.5 || L.y < 0.02) return 1.0;
  float h = altitudeOf(p), mid = cloud.x + 0.35 * (cloud.y - cloud.x);
  if (h > mid) return 1.0;
  vec2 at = p.xz + L.xz / L.y * (mid - h);
  // misc.y is radians a pixel. The footprint (and, through it, the distance) band-limits the
  // coverage octaves, so a shadow from altitude is a soft field and not a tiled speckle.
  float dist = length(p - eyeT.xyz);
  float foot = dist * max(misc.y, 1e-5);
  float c = cloudCoverageAt(at, foot);
  float tau = cloud.w * (cloud.y - cloud.x) * 0.45 * c * c * (0.4 + 0.6 * c);
  float sh = mix(exp(-tau / L.y), 1.0 / (1.0 + 0.75 * 0.15 * tau), 0.5);
  // A shadow cast tens of kilometres away is a soft stain; it must not punch a black hole.
  // From orbit the coverage noise is a camouflage pattern. A broad, faint stain instead.
  if (dist > 30000.0) {
    float broad = valueNoise(at / 220000.0);
    return mix(0.86, 1.0, smoothstep(0.35, 0.75, broad));
  }
  return mix(sh, max(sh, 0.55), smoothstep(10000.0, 40000.0, dist));
}
${SHADOW_GLSL}
${ECLIPSE_GLSL}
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
vec2 terrainShadow(vec3 p) { return texture(u_shadow, gridUv(p)).rg * objectShadow(p) * vec2(cityShadow(p), 1.0); }
/**
 * Illuminance (lux) on a surface with normal n at p: the Sun's and Moon's beams where they are not shadowed,
 * the sky (half the hemisphere's light for a vertical surface, none for one facing down), and light from the
 * ground below (the sky and Sun reflected at the ground's albedo).
 */
vec3 irradiance(vec3 n, vec3 p, vec2 vis, float skyVis) {
  float cs = cloudShadow(p, sunDir.xyz);
  vec3 sunP = sunHere(p), skyP = skyHere(p);
  vec3 beam = sunP * max(dot(n, sunDir.xyz), 0.0) * vis.x * cs + moonE.rgb * max(dot(n, moonDir.xyz), 0.0) * vis.y;
  vec3 down = (sunP * max(sunDir.y, 0.0) * cs + moonE.rgb * max(moonDir.y, 0.0) + skyP) * skyE.w;
  return beam + skyP * (0.5 + 0.5 * n.y) * skyVis + down * (0.5 - 0.5 * n.y) + lampLight(p, n);
}
${TONE_GLSL}
/** A pass's output: pre-exposed luminance, alpha. Without float targets (LDR) the display transform happens here. */
vec4 finish(vec3 c, float alpha) {
#ifdef LDR
  vec3 s = srgbEncode(neutralTone(scotopic(c * white.rgb, exposure())));
  return vec4(s + (ign(gl_FragCoord.xy) - 0.5) / 255.0, alpha);
#else
  return vec4(min(c, vec3(60000.0)), alpha);
#endif
}
`;
