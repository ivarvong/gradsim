// The atmosphere's look-up tables on the GPU, after Hillaire (2020) [H20]:
//   transmittance   256 x 64   once                   [H20] 5.1, Bruneton's parameterisation
//   multiple scat.   32 x 32   once                   [H20] 5.5
//   sky view        192 x 108  every frame, ~30 steps [H20] 5.3; absolute azimuth (not relative to the Sun) so the
//                              Sun and the Moon light it together; below the horizon it shows the lit ground.
//   aerial          (48+2)x16 x 32  every frame, 12 steps: in-scattering and transmittance from the eye to 16 distances
//                              (to 90 km, quadratic) for 48 azimuths and 32 elevations: [H20] 5.4's froxel volume,
//                              laid out by world direction instead of screen position, so it needs no 3D texture,
//                              does not change as the view turns, and also serves reflections and clouds.
// Sky view and aerial tables are written pre-exposed. Without float render targets they are packed x / (1 + x).
import { program, texture2d, target, FULLSCREEN_VS, fullscreen } from "./gl.js";
import { atmosphereGlsl } from "./atmosphere.js";
import { FRAME_GLSL, AERIAL, SKY_VIEW, SKY_ATLAS } from "./shading.js";
import { GLOW_BINS } from "./skyglow.js";

// The sky glow's azimuthal shape (skyglow.js), interpolated between bins; 1 everywhere until set.
const GLOW_GLSL = `
uniform float u_glow[${GLOW_BINS}];
float glowAt(vec3 d) {
  float x = fract(atan(d.x, -d.z) / 6.2831853 + 1.0) * ${GLOW_BINS}.0 - 0.5;
  float f = fract(x); int i0 = int(mod(floor(x), ${GLOW_BINS}.0)), i1 = int(mod(floor(x) + 1.0, ${GLOW_BINS}.0));
  return mix(u_glow[i0], u_glow[i1], f);
}`;

export const SIZES = { trans: [256, 64], ms: [32, 32], skyView: SKY_VIEW, aerial: [(AERIAL.az + 2) * AERIAL.slices, AERIAL.el] };

const head = (a) => `#version 300 es
precision highp float;
${FRAME_GLSL}
${atmosphereGlsl(a)}
in vec2 v_uv; out vec4 o;
vec4 lutPack(vec4 v) {
#ifdef LDR
  return vec4(v.rgb / (1.0 + v.rgb), v.a);
#else
  return v;
#endif
}
`;

const TRANS_FS = (a) => `${head(a)}
void main() {
  vec2 uv = (gl_FragCoord.xy - 0.5) / (vec2(${SIZES.trans[0]}, ${SIZES.trans[1]}) - 1.0);
  float rho = ATM_H * uv.y, r = sqrt(rho * rho + RG * RG);
  float dMin = RT - r, dMax = rho + ATM_H, d = dMin + uv.x * (dMax - dMin);
  float mu = d == 0.0 ? 1.0 : clamp((ATM_H * ATM_H - rho * rho - d * d) / (2.0 * r * d), -1.0, 1.0);
  vec3 tau = vec3(0.0);
  const int N = 40;
  float dt = distanceToTop(r, mu) / float(N);
  for (int i = 0; i < N; i++) {
    float t = (float(i) + 0.5) * dt, rr = sqrt(r * r + t * t + 2.0 * r * mu * t);
    vec3 rs, ext; vec3 ms; medium(rr - RG, rs, ms, ext);
    tau += ext * dt;
  }
  o = vec4(exp(-tau), 1.0);
}`;

// [H20] 5.5: for each height and Sun zenith angle, second-order light gathered isotropically over 64 directions,
// and the transfer factor f_ms; Psi_ms = L2 / (1 - f_ms). Stored scaled by 100 for 8-bit fallbacks.
const MS_FS = (a) => `${head(a)}
uniform sampler2D u_trans;
void main() {
  vec2 uv = (gl_FragCoord.xy - 0.5) / (vec2(${SIZES.ms[0]}, ${SIZES.ms[1]}) - 1.0);
  float muS = uv.x * 2.0 - 1.0, r = RG + max(uv.y, 0.002) * (RT - RG);
  vec3 sun = vec3(sqrt(1.0 - muS * muS), muS, 0.0);
  vec3 L2 = vec3(0.0), fms = vec3(0.0);
  const int N = 8; const int STEPS = 20; const float iso = 1.0 / (4.0 * PI);
  for (int p = 0; p < N; p++) for (int q = 0; q < N; q++) {
    float cosT = 1.0 - 2.0 * (float(p) + 0.5) / float(N), sinT = sqrt(1.0 - cosT * cosT), phi = 2.0 * PI * (float(q) + 0.5) / float(N);
    vec3 dir = vec3(sinT * cos(phi), cosT, sinT * sin(phi));
    bool ground = hitsGround(r, cosT);
    float tMax = ground ? distanceToGround(r, cosT) : distanceToTop(r, cosT);
    vec3 L = vec3(0.0), F = vec3(0.0), Tv = vec3(1.0);
    float t = 0.0;
    for (int s = 0; s < STEPS; s++) {
      float tn = tMax * (float(s) + 0.3) / float(STEPS), dt = tn - t; t = tn;
      vec3 pos = vec3(0.0, r, 0.0) + dir * t; float rr = length(pos);
      float mus = dot(pos / rr, sun);
      vec3 rs, ext; vec3 ms; medium(rr - RG, rs, ms, ext);
      vec3 Ts = transmittanceTo(u_trans, rr, mus), st = exp(-dt * ext), integ = (1.0 - st) / ext;
      L += Tv * (rs + ms) * iso * Ts * integ;
      F += Tv * (rs + ms) * integ;
      Tv *= st;
    }
    if (ground) {
      vec3 g = vec3(0.0, r, 0.0) + dir * tMax; float mus = dot(normalize(g), sun);
      L += Tv * transmittanceTo(u_trans, RG, mus) * max(mus, 0.0) * GROUND_ALBEDO / PI;
    }
    L2 += L / float(N * N); fms += F / float(N * N);
  }
  o = vec4(100.0 * L2 / (1.0 - fms), 1.0);
}`;

// In-scattered light along a ray from the eye for both lights; shared by the sky-view and aerial passes.
const MARCH = `
uniform sampler2D u_trans; uniform sampler2D u_ms;
vec3 msLookup(float r, float muS) { return multipleScattering(u_ms, r, muS) * 0.01; }
// March from radius r (eye on the y axis) along dir for tMax km in N steps (power-2 spacing when 'square').
vec4 march(float r, vec3 dir, float tMax, int N, bool square) {
  vec3 L = vec3(0.0), Tv = vec3(1.0);
  vec3 sunL = toLocal(sunDir.xyz), moonL = toLocal(moonDir.xyz);          // the tables are in the eye's own axes
  float cs = dot(dir, sunL), cm = dot(dir, moonL);
  float prS = rayleighPhase(cs), pmS = miePhase(cs), prM = rayleighPhase(cm), pmM = miePhase(cm);
  float t = 0.0;
  for (int s = 0; s < 32; s++) {
    if (s >= N) break;
    float f = (float(s) + 0.3) / float(N);
    float tn = tMax * (square ? f * f : f), dt = tn - t; t = tn;
    vec3 pos = vec3(0.0, r, 0.0) + dir * t; float rr = length(pos); vec3 up = pos / rr;
    vec3 rs, ext; vec3 ms; medium(rr - RG, rs, ms, ext);
    float muS = dot(up, sunL), muM = dot(up, moonL);
    vec3 TsS = transmittanceTo(u_trans, rr, muS), msS = msLookup(rr, muS);
    vec3 S = lightTOA.x * (rs * (prS * TsS + msS) + ms * (pmS * TsS + msS));
    if (lightTOA.y > 0.0) {
      vec3 TsM = transmittanceTo(u_trans, rr, muM), msM = msLookup(rr, muM);
      S += lightTOA.y * (rs * (prM * TsM + msM) + ms * (pmM * TsM + msM));
    }
    vec3 st = exp(-dt * ext);
    L += Tv * S * (1.0 - st) / ext;
    Tv *= st;
  }
  return vec4(L, dot(Tv, vec3(1.0 / 3.0)));
}
float eyeRadius() { return RG + max(atmo.x, 1.0) * 0.001; }
// The inverse of shading.js elevationV: rows centred on the eye's horizon (Hillaire 2020, 5.3).
float elevationOf(float v) {
  float s = v * 2.0 - 1.0, h = horizon.x;
  return s >= 0.0 ? h + (0.5 * PI - h) * s * s : h - (0.5 * PI + h) * s * s;
}
`;

const SKYVIEW_FS = (a) => `${head(a)}
${GLOW_GLSL}
${MARCH}
void main() {
  // The pass covers the table and a wrap column each side (SKY_ATLAS): column j is azimuth (j - 1 + 0.5) / width, wrapped.
  float az = fract((v_uv.x * ${SIZES.skyView[0] + 2}.0 - 1.0) / ${SIZES.skyView[0]}.0) * 2.0 * PI, el = elevationOf(v_uv.y);
  vec3 dir = vec3(sin(az) * cos(el), sin(el), -cos(az) * cos(el));
  float r = eyeRadius();
  bool ground = hitsGround(r, dir.y);
  float tMax = ground ? distanceToGround(r, dir.y) : distanceToTop(r, dir.y);
  vec4 m = march(r, dir, tMax, 30, true);
  vec3 L = m.rgb;
  if (ground) {
    // The ground beyond the drawn terrain: lit by the Sun, the Moon and the sky at the ground's albedo.
    vec3 g = vec3(0.0, r, 0.0) + dir * tMax; vec3 up = normalize(g);
    float muS = dot(up, toLocal(sunDir.xyz)), muM = dot(up, toLocal(moonDir.xyz));
    vec3 E = lightTOA.x * transmittanceTo(u_trans, RG, muS) * max(muS, 0.0) + lightTOA.y * transmittanceTo(u_trans, RG, muM) * max(muM, 0.0) + skyE.rgb;
    L += m.a * E * GROUND_ALBEDO / PI;
  }
  // Artificial sky glow (light.js SKY_GLOW): brightest at the horizon, falling off towards the zenith; the horizon's dome
  // is brighter towards the towns and the city (gfx/skyglow.js, Walker 1977; mean 1 over azimuth, so the zenith and the
  // glow's illuminance are unchanged).
  L += lightTOA.z * vec3(1.0, 0.72, 0.45) * (1.0 + 4.0 * exp(-max(dir.y, 0.0) * 8.0) * glowAt(dir));
  o = lutPack(vec4(L * sunE.w, 1.0));
}`;

const AERIAL_FS = (a) => `${head(a)}
${GLOW_GLSL}
${MARCH}
void main() {
  const float AZ = ${AERIAL.az}.0, W = ${AERIAL.az + 2}.0, SL = ${AERIAL.slices}.0;
  float x = gl_FragCoord.x - 0.5, slice = floor(x / W), col = x - slice * W - 1.0;   // col -1 and AZ wrap
  float az = (mod(col + AZ, AZ) + 0.5) / AZ * 2.0 * PI;
  float el = elevationOf(v_uv.y);
  vec3 dir = vec3(sin(az) * cos(el), sin(el), -cos(az) * cos(el));
  float k = (slice + 1.0) / SL, dist = atmo.z * k * k * 0.001;   // km
  // Not through the sea-level sphere: a slice past it (seen from high up, a few hundred km on a grazing ray) would march
  // underground, where the density model grows without bound, and the lookup's blend towards it washed the far ground
  // out to white. Past the sphere the slice holds the value at it.
  float r0 = eyeRadius();
  if (hitsGround(r0, dir.y)) dist = min(dist, distanceToGround(r0, dir.y));
  vec4 m = march(r0, dir, dist, 12, false);
  // Sky glow scatters into the path in proportion to how much the path itself extinguishes.
  vec3 glow = lightTOA.z * vec3(1.0, 0.72, 0.45) * 3.0 * (1.0 - m.a) * mix(1.0, glowAt(dir), 0.7);
  o = lutPack(vec4((m.rgb + glow) * sunE.w, m.a));
}`;

/** `a` is the atmosphere (atmosphere.js); `fmt` the colour format for tables written every frame. */
export function createSkyLuts(gl, a, fmt, vao) {
  const half = fmt.type === gl.HALF_FLOAT;
  const make = ([w, h], f = fmt) => { const t = texture2d(gl, w, h, f.internal, f.format, f.type); return { t, fb: target(gl, t), w, h }; };
  const trans = make(SIZES.trans), ms = make(SIZES.ms), sky = make([SKY_ATLAS.w, SKY_ATLAS.h]);
  const skyView = { fb: sky.fb, x: 0, y: SKY_ATLAS.skyY, w: SIZES.skyView[0] + 2, h: SIZES.skyView[1] }, aerial = { fb: sky.fb, x: 0, y: 0, w: SIZES.aerial[0], h: SIZES.aerial[1] };
  const progs = { trans: program(gl, FULLSCREEN_VS, TRANS_FS(a)), ms: program(gl, FULLSCREEN_VS, MS_FS(a)),
    skyView: program(gl, FULLSCREEN_VS, SKYVIEW_FS(a)), aerial: program(gl, FULLSCREEN_VS, AERIAL_FS(a)) };
  const run = (p, out, inputs) => {
    gl.bindFramebuffer(gl.FRAMEBUFFER, out.fb);
    gl.useProgram(p.p);
    inputs.forEach(([name, tex], k) => { gl.activeTexture(gl.TEXTURE0 + 10 + k); gl.bindTexture(gl.TEXTURE_2D, tex); gl.uniform1i(p.uniforms[name], 10 + k); });
    if (p.uniforms["u_glow[0]"]) gl.uniform1fv(p.uniforms["u_glow[0]"], glow);
    // A table of the shared texture is a viewport of it; fullscreen() sets the viewport from the origin.
    if (out.x === undefined) fullscreen(gl, vao, out.w, out.h);
    else { gl.viewport(out.x, out.y, out.w, out.h); gl.bindVertexArray(vao); gl.drawArrays(gl.TRIANGLES, 0, 3); }
  };
  gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND);
  run(progs.trans, trans, []);
  run(progs.ms, ms, [["u_trans", trans.t]]);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  const glow = new Float32Array(GLOW_BINS).fill(1);
  return {
    half, transmittance: trans.t, sky: sky.t,
    /** The sky glow's relative brightness by azimuth (skyglow.js glowByAzimuth). */
    setGlow(table) { glow.set(table); },
    /** Render the per-frame tables (the frame block must be bound and current). 2 passes. */
    update() {
      gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND);
      run(progs.skyView, skyView, [["u_trans", trans.t], ["u_ms", ms.t]]);
      run(progs.aerial, aerial, [["u_trans", trans.t], ["u_ms", ms.t]]);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    },
  };
}
