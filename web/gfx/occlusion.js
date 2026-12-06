// Screen-space occlusion from the resolved scene depth: ambient occlusion and contact shadows, and the GLSL every scene
// pass reads them through.
//
// What it is for. The scene is forward-shaded: each surface computes its own light (gfx/shading.js irradiance), with
// the sky's light unoccluded and the Sun's shadows only from the terrain's horizon map and the cascaded object maps
// (0.2 to 1 m a texel). Nothing darkened the ground under a wing, a wall's foot, the corner where a hangar meets the
// apron, or the well behind a yoke: objects floated. This module gives every pass two numbers at any scene point:
//   ambient visibility  the cosine-weighted fraction of the hemisphere the sky's light arrives from (1 open, 0 closed)
//   contact visibility  whether the casting light (the Sun, or the Moon at night) is blocked within a short reach
// Both are computed after the frame from its depth buffer, and read by the NEXT frame's surfaces, reprojected with the
// previous view-projection (the frame block's prevViewProj): a forward renderer cannot read its own depth while drawing
// without drawing the scene twice or breaking the render pass in the middle (a full store and reload of the multisampled
// target on a tile-based GPU). A surface that was not visible last frame, or the first frame after a cut, gets 1.
//
// Technique:
//   - Ground-truth ambient occlusion: horizon-based, cosine-weighted, integrated analytically per slice (Jimenez, Wu,
//     Pesce and Jarabo 2016, "Practical real-time strategies for accurate indirect occlusion", SIGGRAPH course, eq. 3-7;
//     the slice integral and sampling as in Intel's XeGTAO, Filip Strugar 2021). Normals from depth by the smaller of the
//     two one-sided differences each way. Done at a fraction of the scene's resolution (tier `ao.scale`).
//   - Contact shadows: a short march in view space towards the light through the same depth, with a thickness limit so a
//     near object does not shadow what is far behind it.
//   - Noise: interleaved gradient noise (Jimenez 2014) shifted each frame; removed by a 3 x 3 depth-aware filter that
//     follows the surface's depth slope, then accumulated over time with the history reprojected through depth, rejected
//     where the depth disagrees and clamped to the new frame's neighbourhood.
//   - Upsampling is done by the reader: four taps of the low-resolution result weighted by bilinear weight and by
//     agreement with the reader's own depth (joint bilateral upsampling, Kopf et al. 2007), so an edge keeps its side.
//   - Applied by gfx/shading.js irradiance(): ambient visibility on the sky's and the ground's light with the
//     multi-bounce correction (Jimenez et al. 2016 eq. 10), contact visibility on the casting light's beam only. Never a
//     multiply over the finished picture: sunlit ground in a corner stays sunlit.
//
// THE INTERFACE (for every scene pass; all of it is in COMMON_GLSL, gfx/shading.js):
//   uniform sampler2D u_occlusion    unit UNITS.u_occlusion; last frame, low resolution: r ambient visibility, g contact
//                                    visibility, b and a the pixel's view depth (16-bit log, occlDepth() decodes metres)
//   uniform sampler2D u_sceneDepth   unit UNITS.u_sceneDepth; last frame's depth buffer at the scene's resolution
//                                    (DEPTH_COMPONENT24, NEAREST). A 1 x 1 texture of 1.0 when the tier has none.
//   Frame block: mat4 prevViewProj (scene point -> last frame's clip space), vec4 occl (x: 1 when u_occlusion is valid;
//     y: which light the contact term is for, 0 none, 1 Sun, 2 Moon; z, w: 1 / the scene target's size), vec4 depthInfo
//     (last frame's near and far plane (m); w: 1 when u_sceneDepth is valid), vec4 depthFront (near and far plane of what
//     was drawn in the front depth range last frame, the cockpit or the airframe; 0 when nothing was).
//   vec2 sceneOcclusion(vec3 p)      (ambient, contact) at scene point p; (1, 1) when unknown. Fragment stage only (the
//                                    vertex stage gets (1, 1)). irradiance() already applies it: call it yourself only
//                                    for light that does not go through irradiance() (a specular term, a custom ambient).
//   vec2 occlusionAt(vec2 uv, float z, float tol)   the same at a screen uv of last frame, for a surface at view depth z.
//   float sceneDepth(vec2 uv)        last frame's view depth (metres along the view axis) at uv; 1e9 where nothing was
//                                    drawn (the sky, and the continental base beyond the far plane). Check depthInfo.w.
//   vec3 prevUv(vec3 p)              where scene point p was on last frame's screen: uv, and its view depth then.
//   vec2 contactVis(vec2 occ)        the contact term as (Sun, Moon) visibility, to multiply a pass's own shadow pair by.
//   float multiBounce(float v, float albedo)   ambient visibility with the cavity's own bounce put back.
//   #define OCCLUSION_LOCKED 1       before COMMON_GLSL: sceneOcclusion reads at the fragment's own pixel instead of
//                                    reprojecting (things that move with the camera: the airframe, the cockpit).
//   #define OCCLUSION_OFF 1          before COMMON_GLSL: irradiance() does not apply it (a pass with its own occlusion).
// A reader that wants this frame's depth (a soft particle against the ground) has only last frame's here; reproject with
// prevUv(). Translucent passes (water, clouds) should not write themselves into what they read: the depth holds whatever
// wrote depth last frame, trees and water included.
//
// GROUND TRUTH (dataset capture): pipeline.buffers() returns linear depth and world normals of the last frame at the
// scene's resolution; render.js adds a class id per pixel. See docs/render-buffers.md.
import { program, texture2d, target, FULLSCREEN_VS, fullscreen } from "./gl.js";

/** The log depth packed into two bytes of u_occlusion: from Z_MIN metres over LOG_RANGE natural-log units (to 200 km). */
export const Z_MIN = 0.05, LOG_RANGE = Math.log(200000 / Z_MIN);
/** The front depth range: what is drawn with its own projection in front of the world's is squeezed into window depth 0
 * to this (the cockpit, near 5 cm: layers/aircraft.js cockpitVP; the airframe when the world's near plane has moved out:
 * render.js withAircraftDepth). The frame's `depthFront` holds that projection's planes. */
export const AIRCRAFT_DEPTH_RANGE = 0.0005;
/**
 * CHOSEN. Ambient occlusion's reach: RADIUS_PX scene-resolution pixels at the surface's distance (so a building's foot
 * is grounded at any range and any field of view), not less than RADIUS_MIN nor more than RADIUS_MAX metres. Occluders
 * fade out over the outer 60 % of it. Contact shadows reach CONTACT_REACH of the view depth, within the same kind of
 * limits. History weight of a new frame: BLEND.
 */
export const AO = { radiusPx: 110, radiusMin: 0.3, radiusMax: 60, contactReach: 0.06, contactMin: 0.12, contactMax: 6, blend: 0.1 };

/** For gfx/shading.js COMMON_GLSL: after the frame block, before irradiance(). */
export const OCCLUSION_GLSL = `
uniform sampler2D u_occlusion; uniform sampler2D u_sceneDepth;
float occlDepth(vec4 t) { return ${Z_MIN} * exp((t.b * 65280.0 + t.a * 255.0) * ${(LOG_RANGE / 65535).toExponential(8)}); }
/** Last frame's view depth (m) at screen uv; 1e9 where nothing was drawn. */
float sceneDepth(vec2 uv) {
  float d = textureLod(u_sceneDepth, uv, 0.0).r;
  if (d >= 1.0) return 1e9;
  float n = depthInfo.x, f = depthInfo.y;
  if (depthFront.x > 0.0 && d < ${AIRCRAFT_DEPTH_RANGE}) { d /= ${AIRCRAFT_DEPTH_RANGE}; n = depthFront.x; f = depthFront.y; }
  return 2.0 * f * n / (f + n - (2.0 * d - 1.0) * (f - n));
}
/** Where scene point p was on last frame's screen (uv), and its view depth (m) then; z <= 0: behind that eye. */
vec3 prevUv(vec3 p) { vec4 c = prevViewProj * vec4(bend(p), 1.0); return vec3(c.xy / max(c.w, 1e-6) * 0.5 + 0.5, c.w); }
/** (ambient, contact) visibility from last frame at screen uv for a surface at view depth z (m), depths agreeing within tol (m). */
vec2 occlusionAt(vec2 uv, float z, float tol) {
  ivec2 size = textureSize(u_occlusion, 0);
  vec2 q = uv * vec2(size) - 0.5, fl = floor(q), f = q - fl; ivec2 i = ivec2(fl);
  vec2 acc = vec2(0.0); float ws = 0.0;
  for (int k = 0; k < 4; k++) {
    ivec2 o = ivec2(k & 1, k >> 1);
    vec4 t = texelFetch(u_occlusion, clamp(i + o, ivec2(0), size - 1), 0);
    float dz = (occlDepth(t) - z) / tol;
    float w = ((o.x == 1 ? f.x : 1.0 - f.x) * (o.y == 1 ? f.y : 1.0 - f.y) + 0.02) * max(0.0, 1.0 - dz * dz * 0.25);
    acc += t.rg * w; ws += w;
  }
  return ws > 1e-4 ? acc / ws : vec2(1.0);
}
vec2 sceneOcclusion(vec3 p) {
#ifdef SIM_FRAGMENT
  if (occl.x < 0.5) return vec2(1.0);
#ifdef OCCLUSION_LOCKED
  vec3 c = vec3(gl_FragCoord.xy * occl.zw, dot(p - eyeT.xyz, camFwd.xyz));
#else
  vec3 c = prevUv(p);
  if (c.z < 0.05 || any(greaterThan(abs(c.xy - 0.5), vec2(0.5)))) return vec2(1.0);
#endif
  return occlusionAt(c.xy, c.z, 0.02 * c.z + 2.0 * fwidth(c.z));
#else
  return vec2(1.0);
#endif
}
/** The contact term as (Sun, Moon) visibility: it is the casting light's only (occl.y). */
vec2 contactVis(vec2 occ) { return occl.y < 0.5 ? vec2(1.0) : (occl.y < 1.5 ? vec2(occ.y, 1.0) : vec2(1.0, occ.y)); }
/** Ambient visibility with the light that bounces inside the occluded cavity put back, for a surface of grey albedo a
 * (Jimenez et al. 2016, eq. 10). */
float multiBounce(float v, float a) {
  float x = 2.0404 * a - 0.3324, y = -4.7951 * a + 0.6417, z = 2.7552 * a + 0.6903;
  return max(v, ((v * x + y) * v + z) * v);
}
`;

const LIN_FS = `#version 300 es
uniform sampler2D u_depth; uniform vec4 u_proj;   // near, far; near, far of what was drawn in the front depth range (0: nothing)
uniform vec2 u_out;       // this pass's size
in vec2 v_uv; out vec4 o;
void main() {
  // One sample at a fixed place in the footprint (not the nearest or farthest of it): normals from differences stay smooth.
  // From the pixel's integer coordinate: at half size the pixel's centre lies on the edge between two depth texels, and
  // an interpolated uv picks either by its rounding (rows and stripes of depth half a texel off, read as occlusion).
  ivec2 ds = textureSize(u_depth, 0);
  ivec2 at = ivec2((floor(gl_FragCoord.xy) + 0.25) * vec2(ds) / u_out);
  float d = texelFetch(u_depth, min(at, ds - 1), 0).r, n = u_proj.x, f = u_proj.y;
  if (d >= 1.0) { o = vec4(1e9); return; }
  if (u_proj.z > 0.0 && d < ${AIRCRAFT_DEPTH_RANGE}) { d /= ${AIRCRAFT_DEPTH_RANGE}; n = u_proj.z; f = u_proj.w; }
  o = vec4(2.0 * f * n / (f + n - (2.0 * d - 1.0) * (f - n)));
}`;

const VIEW_GLSL = `
uniform sampler2D u_lin; uniform vec4 u_tan; uniform vec4 u_size;   // tangents l, r, b, t; w, h, 1 / w, 1 / h of this pass
float zAt(vec2 uv) { return textureLod(u_lin, uv, 0.0).r; }
/** The centre of the texel uv falls in: a depth is its texel's, and placing it at any other uv tilts a surface seen at a
 * grazing angle (stripes of false occlusion across flat ground). */
vec2 snap(vec2 uv) { return (floor(uv * u_size.xy) + 0.5) * u_size.zw; }
vec3 viewPos(vec2 uv, float z) { return vec3(mix(u_tan.x, u_tan.y, uv.x), mix(u_tan.z, u_tan.w, uv.y), 1.0) * z; }
float ign(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }
/** The surface's normal in view axes (x right, y up, z forward), facing the eye, from the smaller one-sided differences. */
vec3 viewNormal(vec2 uv, float zc, vec3 P) {
  vec2 dx = vec2(u_size.z, 0.0), dy = vec2(0.0, u_size.w);
  float zl = zAt(uv - dx), zr = zAt(uv + dx), zd = zAt(uv - dy), zu = zAt(uv + dy);
  vec3 a = abs(zl - zc) < abs(zr - zc) ? P - viewPos(uv - dx, zl) : viewPos(uv + dx, zr) - P;
  vec3 b = abs(zd - zc) < abs(zu - zc) ? P - viewPos(uv - dy, zd) : viewPos(uv + dy, zu) - P;
  vec3 n = normalize(cross(a, b));
  return dot(n, P) > 0.0 ? -n : n;
}`;

const GTAO_FS = `#version 300 es
${VIEW_GLSL}
uniform vec4 u_radius;    // pixels (of this pass) of reach, min and max reach (m), this frame's noise shift
uniform vec4 u_light;     // the casting light's direction in view axes; w: 0 no contact shadows
uniform vec4 u_contact;   // reach as a fraction of depth, min, max (m), unused
uniform ivec3 u_counts;   // slices, steps a side, contact steps
in vec2 v_uv; out vec4 o;
const float PI = 3.14159265, HALF_PI = 1.57079633;
void main() {
  float zc = zAt(v_uv);
  if (zc > 1e8) { o = vec4(1.0); return; }
  vec3 P = viewPos(v_uv, zc), V = normalize(-P), N = viewNormal(v_uv, zc, P);
  float pxPerM = u_size.x / ((u_tan.y - u_tan.x) * zc);
  // Nearer than a metre or so (the cockpit) the least reach shrinks with the distance: a panel's recesses are centimetres.
  float R = clamp(u_radius.x / pxPerM, min(u_radius.y, 0.25 * zc), u_radius.z), rpx = R * pxPerM;
  vec2 fc = gl_FragCoord.xy + u_radius.w * vec2(5.588238, 3.1415927);
  float nA = ign(fc), nS = ign(fc.yx * 1.31 + 17.0);
  float vis = 1.0;
  if (rpx > 1.5) {
    // A slice's share of the open hemisphere depends on its direction against the normal (pl x (cos n + n sin n), which is
    // 1 only averaged over all directions), so with a few slices a pixel the sum is divided by the same slices' open
    // sum instead of their count: an unoccluded surface gets exactly 1 whatever the noise, also seen at a grazing angle.
    float sum = 0.0, open = 0.0;
    float fallMul = -1.0 / (0.6 * R), fallAdd = 0.4 / 0.6 + 1.0;
    for (int s = 0; s < u_counts.x; s++) {
      float phi = (float(s) + nA) / float(u_counts.x) * PI;
      vec2 om = vec2(cos(phi), sin(phi));
      vec3 dirV = vec3(om, 0.0), ortho = dirV - dot(dirV, V) * V, axis = normalize(cross(dirV, V));
      vec3 projN = N - axis * dot(N, axis);
      float pl = max(length(projN), 1e-5);
      float n = sign(dot(ortho, projN)) * acos(clamp(dot(projN, V) / pl, 0.0, 1.0));
      float low0 = cos(n + HALF_PI), low1 = cos(n - HALF_PI), hc0 = low0, hc1 = low1;
      for (int j = 0; j < u_counts.y; j++) {
        float t = (float(j) + nS) / float(u_counts.y);
        vec2 off = om * max(t * t * rpx, 1.0 + float(j)) * u_size.zw;
        vec2 u0 = snap(v_uv + off), u1 = snap(v_uv - off);
        vec3 d0 = viewPos(u0, zAt(u0)) - P, d1 = viewPos(u1, zAt(u1)) - P;
        float l0 = length(d0), l1 = length(d1);
        hc0 = max(hc0, mix(low0, dot(d0, V) / l0, clamp(l0 * fallMul + fallAdd, 0.0, 1.0)));
        hc1 = max(hc1, mix(low1, dot(d1, V) / l1, clamp(l1 * fallMul + fallAdd, 0.0, 1.0)));
      }
      float h0 = n + clamp(-acos(clamp(hc1, -1.0, 1.0)) - n, -HALF_PI, HALF_PI), h1 = n + clamp(acos(clamp(hc0, -1.0, 1.0)) - n, -HALF_PI, HALF_PI);
      float cn = cos(n), sn = sin(n);
      sum += pl * ((cn + 2.0 * h0 * sn - cos(2.0 * h0 - n)) + (cn + 2.0 * h1 * sn - cos(2.0 * h1 - n))) * 0.25;
      open += pl * (cn + n * sn);
    }
    vis = clamp(sum / max(open, 1e-4), 0.0, 1.0);
  }
  float contact = 1.0;
  if (u_light.w > 0.5 && dot(N, u_light.xyz) > 0.02) {
    float len = clamp(u_contact.x * zc, u_contact.y, u_contact.z), px = 1.0 / pxPerM;   // metres a pixel covers here
    vec3 P0 = P + N * (1.5 * px) + u_light.xyz * (1.0 * px);
    float nC = ign(fc * 0.73 + 31.0);
    for (int k = 0; k < u_counts.z; k++) {
      float t = (float(k) + nC) / float(u_counts.z);
      vec3 Q = P0 + u_light.xyz * (len * t * t);
      if (Q.z < 0.05) break;
      vec2 uv = vec2((Q.x / Q.z - u_tan.x) / (u_tan.y - u_tan.x), (Q.y / Q.z - u_tan.z) / (u_tan.w - u_tan.z));
      if (any(greaterThan(abs(uv - 0.5), vec2(0.5)))) break;
      float dz = Q.z - zAt(uv);
      if (dz > 0.5 * px && dz < max(len * 0.6, 4.0 * px)) { contact = smoothstep(0.55, 1.0, t); break; }
    }
  }
  o = vec4(vis, contact, 0.0, 1.0);
}`;

const RESOLVE_FS = `#version 300 es
${VIEW_GLSL}
uniform sampler2D u_raw; uniform sampler2D u_hist;
uniform mat4 u_reproj;    // this frame's view position -> last frame's clip space
uniform vec3 u_history;   // history valid (0/1), weight of the new frame, the frame's number (the rounding's noise)
in vec2 v_uv; out vec4 o;
float histDepth(vec4 t) { return ${Z_MIN} * exp((t.b * 65280.0 + t.a * 255.0) * ${(LOG_RANGE / 65535).toExponential(8)}); }
vec3 histAt(vec2 uv, float z, float tol) {
  vec2 q = uv * u_size.xy - 0.5, fl = floor(q), f = q - fl; ivec2 i = ivec2(fl), m = ivec2(u_size.xy) - 1;
  vec2 acc = vec2(0.0); float ws = 0.0;
  for (int k = 0; k < 4; k++) {
    ivec2 c = ivec2(k & 1, k >> 1);
    vec4 t = texelFetch(u_hist, clamp(i + c, ivec2(0), m), 0);
    float dz = (histDepth(t) - z) / tol;
    float w = ((c.x == 1 ? f.x : 1.0 - f.x) * (c.y == 1 ? f.y : 1.0 - f.y) + 0.02) * max(0.0, 1.0 - dz * dz * 0.25);
    acc += t.rg * w; ws += w;
  }
  return ws > 1e-3 ? vec3(acc / ws, 1.0) : vec3(1.0, 1.0, 0.0);
}
void main() {
  float zc = zAt(v_uv);
  if (zc > 1e8) { o = vec4(1.0); return; }
  vec2 dx = vec2(u_size.z, 0.0), dy = vec2(0.0, u_size.w);
  float zl = zAt(v_uv - dx), zr = zAt(v_uv + dx), zd = zAt(v_uv - dy), zu = zAt(v_uv + dy);
  vec2 g = vec2(abs(zr - zc) < abs(zc - zl) ? zr - zc : zc - zl, abs(zu - zc) < abs(zc - zd) ? zu - zc : zc - zd);
  float tol = 0.015 * zc;
  vec2 sum = vec2(0.0), lo = vec2(1.0), hi = vec2(0.0); float ws = 0.0;
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    vec2 uv = v_uv + vec2(x, y) * u_size.zw;
    float dz = (zAt(uv) - zc - dot(g, vec2(x, y))) / tol;
    float w = exp(-dz * dz);
    vec2 r = textureLod(u_raw, uv, 0.0).rg;
    sum += r * w; ws += w; if (w > 0.3) { lo = min(lo, r); hi = max(hi, r); }
  }
  vec2 now = sum / ws;
  if (u_history.x > 0.5) {
    vec4 c = u_reproj * vec4(viewPos(v_uv, zc), 1.0);
    vec2 puv = c.xy / max(c.w, 1e-6) * 0.5 + 0.5;
    float slope = abs(g.x) + abs(g.y);
    vec3 h = c.w > 0.05 && all(lessThan(abs(puv - 0.5), vec2(0.5))) ? histAt(puv, c.w, 0.02 * c.w + slope) : vec3(1.0, 1.0, 0.0);
    // What moves with the camera (the airframe in a chase view, the cockpit) is where it was on screen.
    if (h.z < 0.5) h = histAt(v_uv, zc, 0.01 * zc + 0.5 * slope);
    if (h.z > 0.5) now = mix(clamp(h.xy, lo - 0.05, hi + 0.05), now, u_history.y);
  }
  float e = clamp(log(zc / ${Z_MIN}) / ${LOG_RANGE.toFixed(8)}, 0.0, 1.0) * 65535.0, hiB = floor(e / 256.0);
  // Rounded to 8 bits with noise, not to the nearest: a running mean that moves a tenth of the way each frame otherwise
  // stops up to five steps short of its target (flat open ground settled at 0.98, not 1).
  now = clamp(now + (vec2(simHash(gl_FragCoord.xy + u_history.z), simHash(gl_FragCoord.yx + u_history.z + 71.0)) - 0.5) / 255.0, 0.0, 1.0);
  o = vec4(now, hiB / 255.0, (e - hiB * 256.0) / 255.0);
}`;

/** Debug views to the canvas (render.js debug("pipeline", { view })): "ao", "contact", "depth", "normal". */
const DEBUG_FS = `#version 300 es
uniform sampler2D u_occ; uniform sampler2D u_depth; uniform vec4 u_proj; uniform vec4 u_tan; uniform int u_view;
uniform mat3 u_basis;     // view axes (right, up, forward) in scene axes
in vec2 v_uv; out vec4 o;
float lin(vec2 uv) {
  float d = textureLod(u_depth, uv, 0.0).r, n = u_proj.x, f = u_proj.y;
  if (d >= 1.0) return 1e9;
  if (u_proj.z > 0.0 && d < ${AIRCRAFT_DEPTH_RANGE}) { d /= ${AIRCRAFT_DEPTH_RANGE}; n = u_proj.z; f = u_proj.w; }
  return 2.0 * f * n / (f + n - (2.0 * d - 1.0) * (f - n));
}
vec3 viewPos(vec2 uv, float z) { return vec3(mix(u_tan.x, u_tan.y, uv.x), mix(u_tan.z, u_tan.w, uv.y), 1.0) * z; }
/** World normal (scene axes) from depth; a: the view depth (m). u_view 4 writes this for capture. */
vec4 normalDepth(vec2 uv) {
  float zc = lin(uv);
  if (zc > 1e8) return vec4(0.0, 0.0, 0.0, 1e9);
  vec2 ts = 1.0 / vec2(textureSize(u_depth, 0)), dx = vec2(ts.x, 0.0), dy = vec2(0.0, ts.y);
  vec3 P = viewPos(uv, zc);
  float zl = lin(uv - dx), zr = lin(uv + dx), zd = lin(uv - dy), zu = lin(uv + dy);
  vec3 a = abs(zl - zc) < abs(zr - zc) ? P - viewPos(uv - dx, zl) : viewPos(uv + dx, zr) - P;
  vec3 b = abs(zd - zc) < abs(zu - zc) ? P - viewPos(uv - dy, zd) : viewPos(uv + dy, zu) - P;
  vec3 n = normalize(cross(a, b)); if (dot(n, P) > 0.0) n = -n;
  return vec4(u_basis * n, zc);
}
void main() {
  vec4 t = texture(u_occ, v_uv);
  if (u_view == 0) o = vec4(vec3(t.r), 1.0);
  else if (u_view == 1) o = vec4(vec3(t.g), 1.0);
  else if (u_view == 2) { float z = lin(v_uv); o = vec4(vec3(z > 1e8 ? 0.0 : fract(log2(max(z, 0.1)) * 0.5) * 0.6 + 0.4 * clamp(1.0 - log2(max(z, 1.0)) / 17.0, 0.0, 1.0)), 1.0); }
  else if (u_view == 3) { vec4 n = normalDepth(v_uv); o = vec4(n.a > 1e8 ? vec3(0.0) : n.xyz * 0.5 + 0.5, 1.0); }
  else o = normalDepth(v_uv);
}`;

/**
 * The occlusion passes for a pipeline. `allocate(w, h, tierAo)` sizes the targets (scene size; tierAo null frees them);
 * `run(depthTex, view)` after the frame's depth is resolved; `texture()` is what the next frame's surfaces read.
 * view: { tan [l, r, b, t], near, far, front ([near, far] of what was drawn in the front depth range, or null), right, up, fwd, eye (scene axes),
 * prevViewProj (Float32Array 16 or null), light: { dir (scene axes), kind 0 | 1 | 2 } }.
 */
export function createOcclusion(gl, caps, vao) {
  const float32 = !!gl.getExtension("EXT_color_buffer_float");
  const lin = program(gl, FULLSCREEN_VS, LIN_FS), gtao = program(gl, FULLSCREEN_VS, GTAO_FS), resolve = program(gl, FULLSCREEN_VS, RESOLVE_FS);
  let debugProg = null;
  const stub = texture2d(gl, 1, 1, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, gl.NEAREST, new Uint8Array([255, 255, 255, 255]));
  let T = null, frame = 0, historyOk = false, valid = false;
  const reproj = new Float32Array(16);
  const free = () => {
    if (!T) return;
    for (const x of [T.lin, T.raw, T.hist[0], T.hist[1]]) { gl.deleteFramebuffer(x.fb); gl.deleteTexture(x.t); }
    T = null; historyOk = false; valid = false;
  };
  const make = (w, h, internal, format, type) => { const t = texture2d(gl, w, h, internal, format, type, gl.NEAREST); return { t, fb: target(gl, t), w, h }; };
  const bindTex = (unit, t, loc) => { gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, t); gl.uniform1i(loc, unit); };
  return {
    stub,
    allocate(w, h, ao) {
      free();
      if (!ao || !caps.hdr) return;
      const aw = Math.max(1, Math.round(w * ao.scale)), ah = Math.max(1, Math.round(h * ao.scale));
      T = { w: aw, h: ah, ao,
        lin: float32 ? make(aw, ah, gl.R32F, gl.RED, gl.FLOAT) : make(aw, ah, gl.R16F, gl.RED, gl.HALF_FLOAT),
        raw: make(aw, ah, gl.RG8, gl.RG, gl.UNSIGNED_BYTE),
        hist: [make(aw, ah, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE), make(aw, ah, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE)], cur: 0 };
    },
    describe: () => (T ? { size: [T.w, T.h], slices: T.ao.slices, steps: T.ao.steps, contact: T.ao.contact, bytes: T.w * T.h * ((float32 ? 4 : 2) + 2 + 8) } : null),
    /** Forget the history: the view jumped or the scene's frame changed. The next frame's surfaces read no occlusion. */
    reset() { historyOk = false; valid = false; },
    /** What the next frame's surfaces read, and whether it holds a frame. */
    texture: () => (T && valid ? T.hist[T.cur].t : stub), valid: () => !!(T && valid),
    run(depthTex, v) {
      if (!T) return;
      const px = [T.w, T.h, 1 / T.w, 1 / T.h];
      gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND); gl.depthMask(false);
      gl.bindFramebuffer(gl.FRAMEBUFFER, T.lin.fb);
      gl.useProgram(lin.p); bindTex(0, depthTex, lin.uniforms.u_depth);
      gl.uniform4f(lin.uniforms.u_proj, v.near, v.far, v.front?.[0] ?? 0, v.front?.[1] ?? 0);
      gl.uniform2f(lin.uniforms.u_out, T.w, T.h);
      fullscreen(gl, vao, T.w, T.h);
      // View axes: x right, y up, z forward.
      const toView = (d) => [d[0] * v.right[0] + d[1] * v.right[1] + d[2] * v.right[2], d[0] * v.up[0] + d[1] * v.up[1] + d[2] * v.up[2], d[0] * v.fwd[0] + d[1] * v.fwd[1] + d[2] * v.fwd[2]];
      gl.bindFramebuffer(gl.FRAMEBUFFER, T.raw.fb);
      gl.useProgram(gtao.p); bindTex(0, T.lin.t, gtao.uniforms.u_lin);
      gl.uniform4fv(gtao.uniforms.u_tan, v.tan); gl.uniform4fv(gtao.uniforms.u_size, px);
      gl.uniform4f(gtao.uniforms.u_radius, AO.radiusPx * T.ao.scale, AO.radiusMin, AO.radiusMax, frame % 64);
      gl.uniform4f(gtao.uniforms.u_light, ...(v.light.kind ? toView(v.light.dir) : [0, 0, 1]), v.light.kind && T.ao.contact ? 1 : 0);
      gl.uniform4f(gtao.uniforms.u_contact, AO.contactReach, AO.contactMin, AO.contactMax, 0);
      gl.uniform3i(gtao.uniforms.u_counts, T.ao.slices, T.ao.steps, T.ao.contact);
      fullscreen(gl, vao, T.w, T.h);
      // Last frame's clip position of a view-space point of this frame: prevViewProj x [right up fwd eye].
      const useHistory = historyOk && !!v.prevViewProj;
      if (useHistory) {
        const m = v.prevViewProj, cols = [v.right, v.up, v.fwd, v.eye];
        for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) {
          const a = cols[c];
          reproj[c * 4 + r] = m[r] * a[0] + m[4 + r] * a[1] + m[8 + r] * a[2] + (c === 3 ? m[12 + r] : 0);
        }
      }
      const out = T.hist[1 - T.cur];
      gl.bindFramebuffer(gl.FRAMEBUFFER, out.fb);
      gl.useProgram(resolve.p);
      bindTex(0, T.lin.t, resolve.uniforms.u_lin); bindTex(1, T.raw.t, resolve.uniforms.u_raw); bindTex(2, T.hist[T.cur].t, resolve.uniforms.u_hist);
      gl.uniform4fv(resolve.uniforms.u_tan, v.tan); gl.uniform4fv(resolve.uniforms.u_size, px);
      gl.uniformMatrix4fv(resolve.uniforms.u_reproj, false, reproj);
      gl.uniform3f(resolve.uniforms.u_history, useHistory ? 1 : 0, AO.blend, frame % 64);
      fullscreen(gl, vao, T.w, T.h);
      for (let u = 2; u >= 0; u--) { gl.activeTexture(gl.TEXTURE0 + u); gl.bindTexture(gl.TEXTURE_2D, null); }
      T.cur = 1 - T.cur; frame++; historyOk = true; valid = true;
    },
    /** A debug view to the bound framebuffer (cw x ch): 0 ao, 1 contact, 2 depth, 3 normal, 4 (float target) normal and depth. */
    debug(view, depthTex, v, cw, ch) {
      debugProg ??= program(gl, FULLSCREEN_VS, DEBUG_FS);
      gl.useProgram(debugProg.p);
      bindTex(0, T && valid ? T.hist[T.cur].t : stub, debugProg.uniforms.u_occ); bindTex(1, depthTex, debugProg.uniforms.u_depth);
      gl.uniform4f(debugProg.uniforms.u_proj, v.near, v.far, v.front?.[0] ?? 0, v.front?.[1] ?? 0); gl.uniform4fv(debugProg.uniforms.u_tan, v.tan);
      gl.uniform1i(debugProg.uniforms.u_view, view);
      gl.uniformMatrix3fv(debugProg.uniforms.u_basis, false, [...v.right, ...v.up, ...v.fwd]);
      fullscreen(gl, vao, cw, ch);
      gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, null); gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, null);
    },
  };
}
