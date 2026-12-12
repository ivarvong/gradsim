// Water layer: lakes, reservoirs, rivers and the Sound from the USGS National Hydrography Dataset, each a flat
// surface at its own level on the curved Earth, shaded as a rough mirror:
//   Waves: eight wave trains from a fetch-limited JONSWAP spectrum (Hasselmann et al. 1973) for a CHOSEN 2 m/s wind
//     over a 2 km fetch (a calm night or day on the reservoirs; the scenario's wind, which the flight model flies in, is not read here), with a cos^2 directional
//     spread (CHOSEN), as slopes; each train fades as the pixel's footprint stops resolving it, and the slope variance
//     it carries is handed to the Cox-Munk distribution instead (LEAN mapping's principle, Olano and Baker 2010), so
//     the surface is the same statistically at every distance: sharp waves near, a glossy mirror far.
//   Reflection: what the reflected ray meets. It is marched over a height field of the ground plus what stands on it
//     (gfx/watermap.js reflectorHeights: 3DEP and NLCD-derived canopy and building heights), out to 3 km; what it hits
//     is looked up in the previous frame's image where that point was on screen (the scene as it was drawn: the
//     photo, the measured trees, the lights), and estimated where it was not. A ray that escapes looks up the previous
//     frame in its direction (the sky and the clouds as drawn), else the sky's table and the cloud plan. A reprojected
//     height-field reflection after the screen-space reflections of Sousa, Kasyan and Schulz (2011, "Secrets of
//     CryENGINE 3 graphics technology", SIGGRAPH) and McGuire and Mara (2014, "Efficient GPU screen-space ray tracing",
//     JCGT 3(4)), with the height field standing in for the depth buffer an MSAA target does not give.
//   Fresnel by Schlick's approximation (n = 1.333); Sun and Moon glint as a microfacet BRDF (Cox and Munk 1954 slopes,
//     Walter et al. 2007 Smith masking) with the slope variance left unresolved.
//   Body: light scattered back from inside the water, 2 % of the light on it (CHOSEN, dark reservoir water), lighter and
//     greener within about 20 m of the shore where the bottom shows (illustrative: no bathymetry is used).
//   Point lights' reflections are drawn by the lights and night layers' glitter pass (gfx/glitter.js).
import { program, gl3 } from "../render.js";
import { COMMON_GLSL, FRAME_GLSL } from "../gfx/shading.js";
import { triangulate, refine } from "../triangulate.js";
import { texture2d } from "../gfx/gl.js";
import { waterRaster, reflectorHeights } from "../gfx/watermap.js";
import { CLOUD_DEFAULTS } from "../gfx/cloudnoise.js";

/** Largest triangle edge in metres: a 1 km chord sags 2 cm below the curved surface it stands for. */
const MAX_EDGE = 1000;
/** Wind (m/s) and fetch (m), CHOSEN (see the header); the wind blows the way the clouds drift. */
export const WIND = { speed: 2, fetch: 2000 };
/** Cox-Munk (1954) mean-square slope for a clean surface, sigma^2 = 0.003 + 0.00512 U. */
export const slopeVariance = (U) => 0.003 + 0.00512 * U;
/** Water mask raster size (cells over the tile's width and height): 1024, about 21 x 27 m a cell here. */
export const MASK_SIZE = 1024;
/** Largest share of the Cox-Munk slope variance the resolved wave trains carry, CHOSEN: 0.7. */
export const RESOLVED_SHARE = 0.25;
/**
 * Share of the Cox-Munk variance carried by the chop: short waves and ripples of every heading (a fractal slope field,
 * four octaves from 23 m to 1.7 m a tile, each as two layers crossing at their own headings and speeds), CHOSEN 0.45. A few
 * sinusoidal trains alone read as a washboard: a real wind sea a few hundred metres from the shore is short-crested,
 * its energy spread +-60 degrees and more about the wind (Mitsuyasu et al. 1975; Donelan et al. 1985).
 */
export const CHOP_SHARE = 0.45;

/**
 * Eight wave trains from the JONSWAP spectrum (Hasselmann et al. 1973): peak frequency fp = 3.5 (g^2 / (U F))^(1/3) / (2 pi)
 * scaled (nu = fp U / g = 3.5 chi^-0.33 with chi = g F / U^2), Phillips constant alpha = 0.076 chi^-0.22, peak
 * enhancement gamma 3.3, sigma 0.07 / 0.09. Frequencies from 0.7 fp to 4 fp in equal log steps; amplitude
 * a = sqrt(2 S(f) df); directions spread about the wind by +-40 degrees (cos^2, CHOSEN), phases hashed.
 * Returns [{ dir: [x, z], k, amp, omega, phase }] with k in rad/m and omega in rad/s (deep water: omega^2 = g k).
 */
export function waveTrains(U = WIND.speed, F = WIND.fetch, windDir = [CLOUD_DEFAULTS.wind[0], CLOUD_DEFAULTS.wind[1]]) {
  const g = 9.81, chi = g * F / (U * U);
  const fp = 3.5 * Math.pow(chi, -0.33) * g / U, alpha = 0.076 * Math.pow(chi, -0.22);
  const w = Math.hypot(windDir[0], windDir[1]), wx = windDir[0] / w, wz = windDir[1] / w;
  const n = 8, f0 = 0.7 * fp, f1 = 4 * fp, out = [];
  for (let i = 0; i < n; i++) {
    const f = f0 * Math.pow(f1 / f0, (i + 0.5) / n), df = f * Math.log(f1 / f0) / n;
    const s = f <= fp ? 0.07 : 0.09, r = Math.exp(-((f - fp) ** 2) / (2 * s * s * fp * fp));
    const S = alpha * g * g / ((2 * Math.PI) ** 4 * f ** 5) * Math.exp(-1.25 * (fp / f) ** 4) * Math.pow(3.3, r);
    const amp = Math.sqrt(2 * S * df), omega = 2 * Math.PI * f, k = omega * omega / g;
    const spread = (((i * 0.618034) % 1) - 0.5) * 2 * 65 * Math.PI / 180;
    const c = Math.cos(spread), sn = Math.sin(spread);
    out.push({ dir: [wx * c - wz * sn, wx * sn + wz * c], k, amp, omega, phase: (i * 2.399963) % (2 * Math.PI) });
  }
  // The trains' mean-square slope is held to RESOLVED_SHARE of Cox and Munk's measured total for this wind (the
  // spectrum's f^-5 tail and its constants are less certain than that measurement); the rest stays unresolved.
  const variance = out.reduce((s, w) => s + 0.5 * (w.amp * w.k) ** 2, 0), cap = RESOLVED_SHARE * slopeVariance(U);
  if (variance > cap) for (const w of out) w.amp *= Math.sqrt(cap / variance);
  return { trains: out, fp, alpha, peakWavelength: g / (2 * Math.PI * fp * fp) };
}

const VS = `#version 300 es
in vec3 a_pos;
${FRAME_GLSL}
out vec3 v_pos;
void main() {
  v_pos = a_pos;
  vec3 d = eyeT.xyz - a_pos; float dist = max(length(d), 1.0);
  // The water's level is the hydro-flattened ground's: move each vertex along its line of sight towards the
  // eye by more than the depth buffer's resolution there (about dist^2 / 2^24 m with a 1 m near plane), so it
  // wins against the coincident ground without moving on screen.
  gl_Position = viewProj * vec4(bend(a_pos + d / dist * min(0.25 + 1.5e-7 * dist * dist, 300.0)), 1.0);
}`;
const FS = `#version 300 es
precision highp float;
in vec3 v_pos;
${COMMON_GLSL}
uniform float u_sigma2; uniform vec3 u_chop;      // the wind's heading (x, z) and the chop's share of the slope variance
uniform vec4 u_waves[8]; uniform vec2 u_wavePhase[8];          // dir.xz, k, amplitude; omega, phase
uniform sampler2D u_hf; uniform sampler2D u_mask; uniform sampler2D u_prev; uniform sampler2D u_prevBlur; uniform float u_blurScale;
uniform mat4 u_prevVP; uniform float u_prevOn; uniform float u_prevScale;
out vec4 o;
float fresnel(float c) { return 0.0204 + 0.9796 * pow(1.0 - clamp(c, 0.0, 1.0), 5.0); }
float lambdaBeckmann(float cosT, float s2) {
  float a = cosT / sqrt(max(s2 * (1.0 - cosT * cosT), 1e-6));
  return a < 1.6 ? (1.0 - 1.259 * a + 0.396 * a * a) / (3.535 * a + 2.181 * a * a) : 0.0;
}
// Slope variance the pixel actually resolves. Toksvig (2004): the shading normal's screen-space variance is
// unresolved roughness, and a pixel that covers many metres cannot hold a sub-pixel glint (it aliases to white
// noise). Close water, a footprint under a few metres, keeps the Cox-Munk variance the reservoir probe sees.
float filteredS2(vec3 n, vec3 h, float s2, float foot) {
  vec3 dx = dFdx(n), dy = dFdy(n);
  float nvar = 0.5 * (dx.x * dx.x + dx.z * dx.z + dy.x * dy.x + dy.z * dy.z);
  float dNh = length(vec2(dFdx(dot(n, h)), dFdy(dot(n, h))));
  float px = dNh * dNh / max(dot(n, h) * dot(n, h), 1e-3);
  float lod = smoothstep(6.0, 60.0, foot);
  return mix(s2 + nvar + px, max(s2 + nvar + px, 0.10), lod);
}
// Reflected luminance from a light of illuminance E (normal to the beam) in direction L, slope variance s2 about n.
vec3 glint(vec3 V, vec3 L, vec3 n, vec3 E, float s2) {
  if (L.y <= 0.0) return vec3(0.0);
  vec3 h = normalize(L + V);
  float c = max(dot(h, n), 1e-3), c2 = c * c, tan2 = (1.0 - c2) / c2;
  float D = exp(-tan2 / s2) / (M_PI * s2 * c2 * c2);
  float G = 1.0 / (1.0 + lambdaBeckmann(max(dot(V, n), 1e-3), s2) + lambdaBeckmann(max(dot(L, n), 1e-3), s2));
  return E * fresnel(dot(h, V)) * D * G / (4.0 * max(dot(V, n), 0.02));
}
float cloudCover(vec3 R) {
  if (cloudWind.w < 0.5 || R.y < 0.02) return 0.0;
  float h = 0.5 * (cloud.x + cloud.y) - altitudeOf(v_pos);
  return 0.8 * cloudDensity(v_pos.xz + R.xz / R.y * h);
}
vec3 cloudSeen() { return (sunE.rgb * max(sunDir.y, 0.0) * 0.25 + skyE.rgb * 0.6) / M_PI; }
// The previous frame's screen position of a scene point (w = 1) or a direction (w = 0), and whether it was on screen.
vec3 previousUv(vec4 p) {
  vec4 c = u_prevVP * p;
  if (c.w <= 0.0) return vec3(0.0);
  vec2 uv = c.xy / c.w * 0.5 + 0.5;
  return vec3(uv, 1.0);
}
// The previous frame blurred along the screen direction in which the reflection spreads: the unresolved slopes
// (variance s2) tilt the reflected ray by twice their angle, mostly in elevation (the glitter path's stretch).
// Where that spread is under a few pixels, the sharp image; wider, four taps at +-0.6 and +-1.8 standard deviations
// (Gaussian weights) of the bloom chain's quarter-resolution blur (pipeline.js previousBlurred), so the stretch is a
// smear, not repeated images. Each tap fades out within 8 % of the screen's edge.
// Each tap's luminance is limited to 8 display units: the Sun's and the Moon's discs (the Moon drawn three times its size)
// are reflected by the glint's BRDF, not as mirror images, which would show the enlarged disc and, through the blur's
// taps, copies of it.
vec4 previousTap(sampler2D t, vec2 uv, float scale) {
  float edge = smoothstep(0.0, 0.08, min(min(uv.x, uv.y), min(1.0 - uv.x, 1.0 - uv.y)));
  vec3 c = texture(t, clamp(uv, 0.0, 1.0)).rgb * scale;
  c *= min(1.0, 8.0 / max(dot(c, vec3(0.2126, 0.7152, 0.0722)), 1e-6));
  return vec4(c * edge, edge);
}
vec4 previousBlur(vec3 at, vec2 spread, float upOnly) {
  if (at.z < 0.5) return vec4(0.0);
  float px = length(spread * vec2(textureSize(u_prev, 0)));
  float sharp = u_blurScale > 0.0 ? 1.0 - smoothstep(1.5, 6.0, px) : 1.0;
  vec4 sum = sharp * previousTap(u_prev, at.xy, u_prevScale);
  if (sharp < 1.0) {
    vec4 b = vec4(0.0);
    // Eight taps 0.6 standard deviations apart, Gaussian weights, of an image already blurred to a quarter of the
    // resolution: close enough together that a bright source is a smear and not copies. They are not jittered: a
    // per-pixel jitter showed on the water as a hatch, and fed itself back through the next frame's reflection.
    for (int k = 0; k < 8; k++) {
      float x = (float(k) - 3.5) * 0.6, w = exp(-0.5 * x * x);
      // A ray that met the land spreads upward only: tilted down it meets the land lower, never the water in front,
      // whose own image in the previous frame it would otherwise average in (a grey band along every shore).
      x = mix(x, abs(x), upOnly);
      b += vec4(w) * previousTap(u_prevBlur, at.xy + spread * x, u_prevScale * u_blurScale);
    }
    sum += (1.0 - sharp) * b / 4.116;
  }
  return sum;
}
// What the reflected ray R from the water at W shows (pre-exposed luminance); s2 the unresolved slope variance.
vec3 reflected(vec3 W, vec3 R, vec3 Ein, float s2) {
  float t = 4.0, tPrev = 0.0; bool hit = false; vec3 P = W;
  if (R.y < 0.35) {
    for (int k = 0; k < 14; k++) {
      vec3 p = W + R * t;
      float above = altitudeOf(p) - texture(u_hf, gridUv(p)).r;
      if (above < 0.0) {
        // One secant step between the last sample above and this one below.
        vec3 q = W + R * tPrev; float aq = altitudeOf(q) - texture(u_hf, gridUv(q)).r;
        P = mix(q, p, clamp(aq / max(aq - above, 1e-3), 0.0, 1.0));
        // The height field ramps over one 30 m cell from the water up to the canopy, so the ray meets that ramp out over
        // the water, in front of the trees it stands for: looked up there, the previous frame showed this same water,
        // which fed itself back as a flat grey band along every shore. One cell further along the ray is in the trees.
        P += R * (30.0 / max(length(R.xz), 0.2));
        hit = true; break;
      }
      tPrev = t; t *= 1.55;
    }
  }
  // The blur's screen direction: where R tilted up by the reflection's standard deviation (2 sqrt(s2)) lands.
  vec2 spread = vec2(0.0);
  if (u_prevOn > 0.5) {
    vec3 up = normalize(vec3(0.0, 1.0, 0.0) - R * R.y);
    vec3 a = previousUv(vec4(R, 0.0)), b = previousUv(vec4(normalize(R + up * 2.0 * sqrt(s2)), 0.0));
    spread = a.z > 0.5 && b.z > 0.5 ? b.xy - a.xy : vec2(0.0);
  }
  if (hit) {
    vec4 seen = u_prevOn > 0.5 ? previousBlur(previousUv(vec4(P, 1.0)), spread, 1.0) : vec4(0.0);
    // Off screen: what stands there, dark (CHOSEN albedo 0.08 for woods: canopy in leaf 0.03 with its own shade, bare 0.04) under this frame's light, plus the
    // glow of built-up land at night (as the terrain's) seen through the air between.
    // (Was a neutral 0.08: the reflected shore read as a flat grey band round every lake.)
    vec3 woods = mix(vec3(0.045, 0.040, 0.036), vec3(0.020, 0.034, 0.014), season.x);
    vec3 est = applyAerial(woods / M_PI * Ein * exposure() + atmo.w * 0.01 * exposure(), P);
    return seen.rgb + est * (1.0 - seen.a);
  }
  vec4 seen = u_prevOn > 0.5 ? previousBlur(previousUv(vec4(R, 0.0)), spread, 0.0) : vec4(0.0);
  vec3 sky = mix(skyLookup(R), cloudSeen() * exposure(), 0.7 * cloudCover(R));
  return seen.rgb + sky * (1.0 - seen.a);
}
void main() {
  vec3 toEye = eyeT.xyz - v_pos; float d = length(toEye); vec3 V = toEye / d;
  float t = eyeT.w;
  // Wave slopes resolved at this pixel; what the pixel cannot resolve goes to the Cox-Munk variance.
  float foot = max(length(fwidth(v_pos.xz)), 1e-3);
  vec2 slope = vec2(0.0); float resolved = 0.0;
  for (int k = 0; k < 8; k++) {
    vec4 w = u_waves[k];
    float lambda = 6.2831853 / w.z;
    float keep = 1.0 - smoothstep(0.12, 0.25, foot / lambda);         // four pixels a wavelength or more (fewer alias)
    if (keep <= 0.0) continue;
    float s = w.z * w.w;                                                 // slope amplitude a k
    slope += keep * s * cos(w.z * dot(w.xy, v_pos.xz) - u_wavePhase[k].x * t + u_wavePhase[k].y) * w.xy;
    resolved += keep * 0.5 * s * s;
  }
  // Gusts: the wind reaches the water in patches a few hundred metres across that drift with it (cat's paws); between
  // them the surface is nearly slick. The slope variance follows the patch (0.15 to 1.9 times the mean, CHOSEN).
  vec2 wdir = u_chop.xy, drift = wdir * t;
  float gust = textureLod(u_detail, (v_pos.xz - drift * 1.5) / 2900.0, 0.0).r * 0.6 + textureLod(u_detail, (v_pos.xz - drift * 2.5) / 830.0 + 0.37, 0.0).g * 0.4;
  gust = 0.15 + 1.75 * smoothstep(0.3, 0.7, gust);
  slope *= sqrt(gust); resolved *= gust;
  // The chop: octaves of the detail noise as slopes (its two fractal channels, about zero), each octave two layers
  // crossing; a layer the pixel no longer resolves fades through its own mipmaps and hands its variance to the glint.
  float chopVar = 0.0;
  {
    float tot = u_chop.z * u_sigma2 * gust;                // the chop's variance: most of it in the short waves
        vec2 px = dFdx(v_pos.xz), py = dFdy(v_pos.xz);
    for (int k = 0; k < 4; k++) {
      if (u_chop.z <= 0.0) break;
      float sc = k == 0 ? 23.0 : k == 1 ? 9.7 : k == 2 ? 4.1 : 1.7;
      float per = tot * (k == 0 ? 0.08 : k == 1 ? 0.17 : k == 2 ? 0.30 : 0.45);
      float A = sqrt(per / 0.115);                         // a layer pair of amplitude A carries 0.115 A^2 (fbm, sigma 0.12)
      float keep = 1.0 - smoothstep(0.5, 2.0, foot / (sc / 48.0));
      if (keep <= 0.0) continue;
      float ca = k == 0 ? 0.8 : k == 1 ? 0.28 : k == 2 ? 0.9363 : 0.6, sa = k == 0 ? 0.6 : k == 1 ? 0.96 : k == 2 ? -0.3511 : -0.8;
      mat2 r1 = mat2(ca, sa, -sa, ca), r2 = mat2(sa, ca, -ca, sa);
      float sp = 0.35 * sqrt(sc);                          // m/s: shorter waves run slower (deep water, c ~ sqrt(lambda))
      vec2 q1 = r1 * (v_pos.xz - drift * sp) / sc, q2 = r2 * (v_pos.xz - drift * sp * 0.6 + wdir.yx * t * 0.3) / (sc * 0.83) + 0.41;
      vec2 a = textureGrad(u_detail, q1, r1 * px / sc, r1 * py / sc).rg - 0.5, b = textureGrad(u_detail, q2, r2 * px / (sc * 0.83), r2 * py / (sc * 0.83)).gr - 0.5;
      slope += keep * A * 2.0 * (a * r1 + b * r2);
      chopVar += keep * per;
    }
  }
  float s2 = max(u_sigma2 * gust - resolved - chopVar, 0.12 * u_sigma2);
  vec3 n = normalize(vec3(-slope.x, 1.0, -slope.y));
  vec3 R = reflect(-V, n); R.y = abs(R.y);
  float F = fresnel(dot(n, V));
  float ex = exposure();
  vec3 cs = vec3(cloudShadow(v_pos, sunDir.xyz));
  // The eye's beams outside an eclipse (sunHere/skyHere return them). In one, this point's penumbra.
  vec3 sunW = sunHere(v_pos), skyW = skyHere(v_pos);
  vec3 Ein = sunW * max(sunDir.y, 0.0) * cs + moonE.rgb * max(moonDir.y, 0.0) + skyW;
  // Near the shore (the mask's coarse mips fall below 1 within about 20-40 m), the bottom shows: lighter, greener body.
  vec2 uv = gridUv(v_pos);
  float shore = 1.0 - smoothstep(0.55, 0.95, textureLod(u_mask, uv, 1.5).r);
  vec3 body = mix(vec3(0.012, 0.020, 0.020), vec3(0.035, 0.045, 0.030), shore) * Ein / M_PI;
  vec3 c = (1.0 - F) * body * ex + F * reflected(v_pos, R, Ein, s2);
  vec2 vis = terrainShadow(v_pos);
  // Glitter (ILLUSTRATIVE, mean 1): the glint's BRDF is the expectation over the unresolved wave facets; a pixel that covers
  // few facets sees a few of them flash, not their mean. Facets of 0.35 m (CHOSEN, the 1.4 m waves' faces), each turned
  // towards the light with probability 0.22 and redrawn about six times a second, as soft spots; the contrast falls as
  // 1 / sqrt(facets in the pixel), so distant water averages back to the BRDF. It was a smooth column at many times white.
  float cellM = 0.35, nf = max(foot * foot / (cellM * cellM), 1.0), wsp = 1.0 / sqrt(nf);
  vec2 gq = v_pos.xz / cellM, gi = floor(gq);
  uvec2 ui = uvec2(ivec2(gi) + 32768);
  uint hh = ui.x * 1664525u ^ ui.y * 1013904223u ^ uint(floor(t * 6.0 + fract(gi.x * 0.618 + gi.y * 0.382) * 6.0)) * 2654435761u;
  hh ^= hh >> 16; hh *= 0x7feb352du; hh ^= hh >> 15; hh *= 0x846ca68bu; hh ^= hh >> 16;
  float spot = smoothstep(0.5, 0.15, length(fract(gq) - 0.5)) / 0.36;
  float sparkle = mix(1.0, float(hh & 0xffffu) / 65535.0 < 0.22 ? spot / 0.22 : 0.0, wsp);
  // Only the glint beyond display white (0.8 display units, CHOSEN) sparkles: the blown-out column becomes glitter, while
  // water under a moderate glint keeps its colour exactly (browser_check.py's reservoir probe).
  vec3 Hs = normalize(sunDir.xyz + V), Hm = normalize(moonDir.xyz + V);
  float sSun = filteredS2(n, Hs, s2, foot), sMoon = filteredS2(n, Hm, s2, foot);
  vec3 gs = glint(V, sunDir.xyz, n, sunW * vis.x * cs, sSun) * ex, gb = min(gs, vec3(0.8));
  c += gb + (gs - gb) * sparkle + glint(V, moonDir.xyz, n, moonE.rgb * vis.y, sMoon) * ex;
  o = finish(applyAerial(c, v_pos), 1.0);
}`;

/** Every water feature as triangles in scene coordinates: [{ name, positions: Float32Array, triangles, inside }]. */
export function waterMeshes(water, frame) {
  if (!water) return [];
  const { south, west, north, east } = water.bounds;
  // Triangulate in metres (an affine copy of the quantised lat/lon), then place each vertex on the Earth.
  const mid = (south + north) / 2;
  const mx = 111320 * Math.cos(mid * Math.PI / 180) * (east - west) / water.q, my = 110950 * (north - south) / water.q;
  return water.features.map((f) => {
    const rings = f.parts.map(([start, n]) => Array.from({ length: n }, (_, k) => [water.coords[2 * (start + k)] * mx, water.coords[2 * (start + k) + 1] * my]));
    const tri = refine(triangulate(rings), MAX_EDGE);
    const positions = new Float32Array(tri.points.length * 3);
    tri.points.forEach(([x, y], k) => {
      const lat = south + y / my / water.q * (north - south), lon = west + x / mx / water.q * (east - west);
      positions.set(gl3(frame.toNed(lat, lon, f.height)), 3 * k);
    });
    return { name: f.name, type: f.type, height: f.height, positions, triangles: tri.triangles, inside: f.inside };
  });
}

/** The water mask (R8, mipmapped) and reflector heights (R16F) over the tile, shared with the glitter passes. */
export function waterMaps(gl, tile, surroundings) {
  const raster = waterRaster(surroundings?.water, tile, MASK_SIZE);
  const bytes = new Uint8Array(raster.length);
  for (let k = 0; k < raster.length; k++) bytes[k] = raster[k] ? 255 : 0;
  const mask = texture2d(gl, MASK_SIZE, MASK_SIZE, gl.R8, gl.RED, gl.UNSIGNED_BYTE, gl.LINEAR, bytes);
  gl.bindTexture(gl.TEXTURE_2D, mask);
  gl.generateMipmap(gl.TEXTURE_2D);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.bindTexture(gl.TEXTURE_2D, null);
  const heights = reflectorHeights(tile, surroundings?.cover);
  // Half floats (0.125 m steps up to 256 m above sea, more than this tile's 140 m of relief plus 22 m of canopy need),
  // filterable in WebGL2 without an extension, so the reflected shore is smooth between the 30 m nodes.
  const hf = texture2d(gl, tile.cols, tile.rows, gl.R16F, gl.RED, gl.FLOAT, gl.LINEAR, heights);
  return { raster, mask, hf, levels: (surroundings?.water?.features ?? []).map((f) => f.height) };
}

export function waterLayer({ gl, frame, tile, surroundings, previous, previousBlurred }) {
  const prog = program(gl, VS, FS), U = prog.uniforms;
  const parts = waterMeshes(surroundings?.water, frame);
  const maps = waterMaps(gl, tile, surroundings);
  const { trains } = waveTrains();
  const windLen = Math.hypot(CLOUD_DEFAULTS.wind[0], CLOUD_DEFAULTS.wind[1]) || 1, windX = CLOUD_DEFAULTS.wind[0] / windLen, windZ = CLOUD_DEFAULTS.wind[1] / windLen;
  const waveData = new Float32Array(trains.flatMap((w) => [w.dir[0], w.dir[1], w.k, w.amp]));
  const wavePhase = new Float32Array(trains.flatMap((w) => [w.omega, w.phase]));
  let vertices = 0;
  const all = [], idx = [];
  for (const m of parts) {
    for (const t of m.triangles) idx.push(t + vertices);
    all.push(m.positions); vertices += m.positions.length / 3;
  }
  const data = new Float32Array(vertices * 3);
  let at = 0;
  for (const p of all) { data.set(p, at); at += p.length; }
  const vao = gl.createVertexArray();
  gl.bindVertexArray(vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(prog.p, "a_pos");
  gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 3, gl.FLOAT, false, 12, 0);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint32Array(idx), gl.STATIC_DRAW);
  gl.bindVertexArray(null);
  // For checks: where each named body's inside point lands on screen in the last frame.
  const probes = parts.filter((m) => m.name).map((m) => ({ name: m.name, at: gl3(frame.toNed(m.inside[0], m.inside[1], m.height)) }));
  const last = new Float32Array(16), prevVP = new Float32Array(16);
  let drawn = false, prevExposure = 0, havePrev = false;
  return {
    id: "water", label: "Water", source: "USGS NHD waterbodies and areas",
    maps,
    inspect() {
      const W = gl.canvas.width, H = gl.canvas.height;
      return {
        bodies: parts.length, vertices, triangles: idx.length / 3, drawCalls: 1, drawn, reflection: havePrev ? "height field + previous frame" : "sky",
        probes: probes.map(({ name, at: [x, y, z] }) => {
          const cx = last[0] * x + last[4] * y + last[8] * z + last[12], cy = last[1] * x + last[5] * y + last[9] * z + last[13];
          const cw = last[3] * x + last[7] * y + last[11] * z + last[15];
          return { name, px: (cx / cw + 1) / 2 * W, py: (1 - cy / cw) / 2 * H, front: cw > 0 };
        }),
      };
    },
    /**
     * For checks (sim.debug("water", "outline")): each named body's triangles as drawn in the last frame, in canvas
     * pixels ([x0, y0, x1, y1, x2, y2] per triangle; triangles with a corner behind the eye are left out), so a check
     * can sample the body's projected interior instead of one point. Computed only when asked.
     */
    debug(what) {
      if (what !== "outline") return null;
      const W = gl.canvas.width, H = gl.canvas.height, L = last;
      return parts.filter((m) => m.name).map((m) => {
        const p = m.positions, scr = [], tris = [];
        for (let k = 0; k < p.length; k += 3) {
          const x = p[k], y = p[k + 1], z = p[k + 2], w = L[3] * x + L[7] * y + L[11] * z + L[15];
          scr.push(w > 0 ? [((L[0] * x + L[4] * y + L[8] * z + L[12]) / w + 1) / 2 * W, (1 - (L[1] * x + L[5] * y + L[9] * z + L[13]) / w) / 2 * H] : null);
        }
        for (let t = 0; t < m.triangles.length; t += 3) {
          const a = scr[m.triangles[t]], b = scr[m.triangles[t + 1]], c = scr[m.triangles[t + 2]];
          if (a && b && c) tris.push([a[0], a[1], b[0], b[1], c[0], c[1]]);
        }
        return { name: m.name, tris };
      });
    },
    /** A jump (start, reset, capture): the previous frame no longer shows this view. */
    reset() { havePrev = false; },
    draw(f) {
      last.set(f.viewProj); drawn = true;
      gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.depthMask(true); gl.disable(gl.BLEND);
      gl.useProgram(prog.p);
      gl.uniform1f(U.u_sigma2, slopeVariance(WIND.speed)); gl.uniform3f(U.u_chop, windX, windZ, CHOP_SHARE);
      gl.uniform4fv(U["u_waves[0]"], waveData); gl.uniform2fv(U["u_wavePhase[0]"], wavePhase);
      const prev = previous?.() ?? null, usePrev = !!prev && havePrev && prevExposure > 0;
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, maps.hf); gl.uniform1i(U.u_hf, 0);
      gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, maps.mask); gl.uniform1i(U.u_mask, 1);
      gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, usePrev ? prev : null); gl.uniform1i(U.u_prev, 2);
      const blur = usePrev ? previousBlurred?.() ?? null : null;
      gl.activeTexture(gl.TEXTURE0 + 14); gl.bindTexture(gl.TEXTURE_2D, blur ? blur.t : null); gl.uniform1i(U.u_prevBlur, 14);
      gl.uniform1f(U.u_blurScale, blur ? blur.scale : 0);
      gl.uniformMatrix4fv(U.u_prevVP, false, prevVP); gl.uniform1f(U.u_prevOn, usePrev ? 1 : 0);
      gl.uniform1f(U.u_prevScale, usePrev ? f.exposure / prevExposure : 1);
      gl.bindVertexArray(vao); gl.drawElements(gl.TRIANGLES, idx.length, gl.UNSIGNED_INT, 0);
      for (const u of [14, 2, 1, 0]) { gl.activeTexture(gl.TEXTURE0 + u); gl.bindTexture(gl.TEXTURE_2D, null); }
      prevVP.set(f.viewProj); prevExposure = f.exposure; havePrev = !!prev;
    },
  };
}
