// WGSL shared by every pass: the per-frame uniform, curvature, noise, and the atmosphere model.
// Units: world metres in frame W (x east, y up, z south); the atmosphere works in kilometres.
// Light: the sun's illuminance at the top of the atmosphere is F.sunE.rgb (lux); every LUT is stored per unit sun
// illuminance, so luminance (cd/m^2) = lut * F.sunE.rgb. F.sunE.w is the pre-exposure every HDR write is scaled by.
import { EARTH_R } from "../data/frame.js";

export const FRAME_FLOATS = 140;

export const FRAME_WGSL = /* wgsl */`
struct Frame {
  viewProj: mat4x4f,      // camera-relative curved world -> clip, jittered
  invViewProj: mat4x4f,
  prevViewProj: mat4x4f,  // previous frame, unjittered, relative to the previous camera
  viewProjNJ: mat4x4f,    // this frame, unjittered
  view: mat4x4f,          // rotation only
  camPos: vec4f,          // xyz in W; w = sea level (geoid) y
  prevCamPos: vec4f,
  sunDir: vec4f,          // toward the sun; w = cos(angular radius)
  sunE: vec4f,            // rgb lux at the top of the atmosphere; w = exposure
  res: vec4f,             // render w, h, 1/w, 1/h
  jitter: vec4f,          // xy this frame's jitter in uv, zw boresight in NDC
  misc: vec4f,            // time s, frame index, near m, mie scale
  proj: vec4f,            // tan(half fov x), tan(half fov y), render scale, taa blend
  outRes: vec4f,          // output w, h, 1/w, 1/h
  look: vec4f,            // tonemap id, exposure compensation (stops), bloom strength, vignette
  dbg: vec4f,
  craft: vec4f,   // the aircraft: world x, z; radius (m) inside which the canopy shell is pressed flat (0 = none); panel lamp level
  pad1: vec4f,    // x: 1 when the light is the Moon and stars.js draws its disc; y: a big city's air (cityAir); z: how much of its lights' light that air scatters (post.js)
  pad2: vec4f, pad3: vec4f,
}
const PI: f32 = 3.14159265358979;
const EARTH_R: f32 = ${EARTH_R.toFixed(1)};

/** Earth curvature about the camera: a point at horizontal distance d sits d^2/2R lower. rel is camera-relative. */
fn curve(rel: vec3f) -> vec3f { return vec3f(rel.x, rel.y - dot(rel.xz, rel.xz) / (2.0 * EARTH_R), rel.z); }
fn uncurveY(rel: vec3f) -> f32 { return rel.y + dot(rel.xz, rel.xz) / (2.0 * EARTH_R); }

fn hash21(p: vec2f) -> f32 { var q = fract(vec3f(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
fn hash22(p: vec2f) -> vec2f { var q = fract(vec3f(p.xyx) * vec3f(0.1031, 0.1030, 0.0973)); q += dot(q, q.yzx + 33.33); return fract((q.xx + q.yz) * q.zy); }
fn ign(px: vec2f, frame: f32) -> f32 { let p = px + 5.588238 * (frame % 64.0); return fract(52.9829189 * fract(0.06711056 * p.x + 0.00583715 * p.y)); }
fn vnoise(p: vec2f) -> f32 {
  let i = floor(p); let f = fract(p); let u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash21(i), hash21(i + vec2f(1, 0)), u.x), mix(hash21(i + vec2f(0, 1)), hash21(i + vec2f(1, 1)), u.x), u.y);
}
fn fbm(p: vec2f) -> f32 { var s = 0.0; var a = 0.5; var q = p; for (var i = 0; i < 4; i++) { s += a * vnoise(q); q = q * 2.03 + vec2f(17.1, 3.7); a *= 0.5; } return s; }
fn luma(c: vec3f) -> f32 { return dot(c, vec3f(0.2126, 0.7152, 0.0722)); }
fn sat(x: f32) -> f32 { return clamp(x, 0.0, 1.0); }
`;

export const ATMOS_WGSL = /* wgsl */`
const RG: f32 = 6371.0;
const RT: f32 = 6471.0;
const AP_MAX_KM: f32 = 120.0;
const AP_SLICES: f32 = 48.0;

struct Medium { sR: vec3f, sM: vec3f, ext: vec3f }
fn medium(h: f32, mie: f32) -> Medium {
  let dR = exp(-max(h, 0.0) / 8.0);
  let dM = exp(-max(h, 0.0) / 1.2) * mie;
  let dO = max(0.0, 1.0 - abs(h - 25.0) / 15.0);
  var m: Medium;
  // Rayleigh and ozone per CHANNEL, not at three wavelengths. Sampling 680/550/440 nm (Bruneton 2017's RGB shortcut)
  // put red outside the ozone's Chappuis band (peak ~600 nm), so twilight skies came out magenta (zenith at sun -6.7:
  // r/b 0.91 against the spectrum's 0.38). These are fitted so this 3-channel medium reproduces a spectral one
  // (360-830 nm / 10: ASTM G-173 sun, Serdyuchenko 233 K ozone, lambda^-4 Rayleigh, via the CIE 1931 observer to linear
  // sRGB, white = the sun above the air) over 13 sun elevations (-8 to 80 deg), 5 views and the sun's own colour:
  // chromaticity error rms 0.084 -> 0.0066 (lead notebook, spec/fit2.py; tables from Bruneton's demo, BSD-3).
  m.sR = vec3f(7.004e-3, 14.578e-3, 32.976e-3) * dR;
  // Aerosol: Bruneton's 3.996e-3 / km at 550 nm (x the mie scale; scale height 1.2 km), now wavelength-dependent by
  // Angstrom's law (Angstrom 1929, "On the atmospheric transmission of sun radiation and on dust in the air"):
  // beta(lambda) = beta(550) (lambda / 550 nm)^-alpha, alpha = 1.3 (continental aerosol), at the channels' 680, 550,
  // 440 nm (the Rayleigh coefficients' wavelengths). Grey aerosol scattered only the reddened sunlight's colour and
  // read as a yellow-brown sheet toward a low sun; the real haze is bluer than the light it scatters.
  // Vertical optical depth at 550 nm = 4.44e-3 x 1.2 x mie: mie 5 -> AOD 0.027 (very clear; ~115 km visibility).
  let ang = vec3f(0.7589, 1.0, 1.3365);   // (680/550)^-1.3, 1, (440/550)^-1.3
  m.sM = 3.996e-3 * dM * ang;
  m.ext = m.sR + m.sM + vec3f(4.4e-4 * dM) * ang + vec3f(2.483e-3, 1.851e-3, 0.0) * dO;
  return m;
}
fn phaseR(c: f32) -> f32 { return 3.0 / (16.0 * PI) * (1.0 + c * c); }
fn phaseHG(c: f32, g: f32) -> f32 { let k = 3.0 / (8.0 * PI) * (1.0 - g * g) / (2.0 + g * g); return k * (1.0 + c * c) / pow(1.0 + g * g - 2.0 * g * c, 1.5); }
/** Haze phase: a forward lobe and a broad one, so the aureole is tight and the far sky still warms. */
fn phaseM(c: f32) -> f32 { return mix(phaseHG(c, 0.80), phaseHG(c, 0.35), 0.35); }

/** Distance to a sphere of radius rad centred on the planet, from height r along zenith cosine mu; -1 if missed. */
fn hitSphere(r: f32, mu: f32, rad: f32, nearest: bool) -> f32 {
  let disc = r * r * (mu * mu - 1.0) + rad * rad;
  if (disc < 0.0) { return -1.0; }
  let s = sqrt(disc);
  if (nearest) { return -r * mu - s; }
  return -r * mu + s;
}
fn transUv(r: f32, mu: f32) -> vec2f {
  let H = sqrt(RT * RT - RG * RG);
  let rho = sqrt(max(0.0, r * r - RG * RG));
  let disc = r * r * (mu * mu - 1.0) + RT * RT;
  let d = max(0.0, -r * mu + sqrt(max(disc, 0.0)));
  let dmin = RT - r; let dmax = rho + H;
  return vec2f((d - dmin) / (dmax - dmin), rho / H);
}
fn transLut(t: texture_2d<f32>, s: sampler, h: f32, mu: f32) -> vec3f {
  let r = RG + clamp(h, 0.0005, RT - RG - 0.001);
  return textureSampleLevel(t, s, transUv(r, mu), 0.0).rgb;
}
/** Aerial perspective's transmittance from the camera (altKm) along dir to a surface dist metres away: the froxel
 *  value apA near; past the froxels' 120 km the transmittance LUT along the actual ray, T(point, -v) / T(camera, -v)
 *  (Bruneton & Neyret 2008, eq. 3 with the ray reversed), per channel, cross-faded in from 90 km. Every pass that
 *  draws a surface applies it (lighting.js, world/water.js) so distant surfaces fade alike. */
fn apTransmit(t: texture_2d<f32>, s: sampler, apA: f32, dist: f32, dir: vec3f, altKm: f32) -> vec3f {
  var T = vec3f(apA);
  if (dist > 90000.0) {
    let pk = vec3f(0.0, RG + altKm, 0.0) + dir * (dist * 0.001);
    let r1 = length(pk);
    let Tl = transLut(t, s, r1 - RG, -dot(pk, dir) / r1) / max(transLut(t, s, altKm, -dir.y), vec3f(1e-6));
    T = mix(T, clamp(Tl, vec3f(0.0), vec3f(1.0)), smoothstep(90000.0, 120000.0, dist));
  }
  return T;
}
/** The light the air adds in front of a surface dist metres along dir, per unit of the sun's E0. Near: the froxels.
 *  Far: the sky-view LUT, by the share of the ray's air that lies in front. From low down that is the LUT just above the
 *  horizon (a long level path, whose radiance both agree on). From high up a level look is nearly black, and the ray's own
 *  row of the LUT, which ends at the ground, is the haze in front of it: cross-faded between 2 and 6 km up. */
fn airLight(ap: vec4f, t: texture_2d<f32>, s: sampler, dir: vec3f, altKm: f32, Tap: vec3f, dist: f32) -> vec3f {
  let far = smoothstep(6000.0, 20000.0, dist); let high = smoothstep(2.0, 6.0, altKm);
  if (far <= 0.0) { return ap.rgb; }
  var L = vec3f(0.0);
  if (high < 1.0) { L = skyLut(t, s, normalize(vec3f(dir.x, max(dir.y, 0.004), dir.z)), altKm) * (vec3f(1.0) - Tap) * (1.0 - high); }
  if (high > 0.0) { let own = skyLut4(t, s, dir, altKm); L += own.rgb * clamp((1.0 - luma(Tap)) / max(1.0 - own.a, 1e-3), 0.0, 1.0) * high; }
  return mix(ap.rgb, L, far);
}
/** Round a big city the far ground goes blue with distance. MEASURED on nine photographs from its towers by day and dusk (tools/city): CIE b* falls from 0 at 5 km to -14
 *  at 20 km, where ours, blue at 6 km from the clear air alone, came back up to +3 in the horizon's whitish haze. w: how much of it, F.pad1.y. */
fn cityAir(c: vec3f, dist: f32, w: f32) -> vec3f {
  return mix(c, vec3f(dot(c, vec3f(0.2126, 0.7152, 0.0722))), 0.65 * w) * mix(vec3f(1.0), vec3f(0.80, 0.97, 1.27), w * smoothstep(3000.0, 22000.0, dist));
}
/** Sun transmittance to a point at height h (km) with the planet's own shadow, softened over the sun's disc. */
fn sunTrans(t: texture_2d<f32>, s: sampler, h: f32, mu: f32) -> vec3f {
  let r = RG + max(h, 0.0005);
  let horizon = -sqrt(max(0.0, 1.0 - (RG / r) * (RG / r)));
  return transLut(t, s, h, mu) * smoothstep(-0.0046, 0.0046, mu - horizon);
}
fn msLut(t: texture_2d<f32>, s: sampler, h: f32, muS: f32) -> vec3f {
  return textureSampleLevel(t, s, vec2f(muS * 0.5 + 0.5, sat(h / (RT - RG))), 0.0).rgb;
}
/** Sky-view LUT lookup. dir is a unit world direction, alt the camera height in km. */
fn skyUv(dir: vec3f, alt: f32) -> vec2f {
  let r = RG + max(alt, 0.0005);
  let dip = acos(clamp(RG / r, 0.0, 1.0));
  let l = clamp(asin(clamp(dir.y, -1.0, 1.0)) + dip, -PI / 2.0, PI / 2.0);
  let v = 0.5 - 0.5 * sign(l) * sqrt(abs(l) / (PI / 2.0));
  let u = atan2(dir.x, -dir.z) / (2.0 * PI) + 0.5;
  return vec2f(u, v);
}
fn skyLut(t: texture_2d<f32>, s: sampler, dir: vec3f, alt: f32) -> vec3f { return skyLut4(t, s, dir, alt).rgb; }
/** With the transmittance of the whole ray in a. */
fn skyLut4(t: texture_2d<f32>, s: sampler, dir: vec3f, alt: f32) -> vec4f {
  var uv = skyUv(dir, alt);
  uv.y = clamp(uv.y, 0.5 / 128.0, 1.0 - 0.5 / 128.0);
  return textureSampleLevel(t, s, uv, 0.0);
}
/** How far the froxels reach (km). From low down everything past 120 km is one haze; from high up the air is at the far end
 *  of the ray (a line of sight 5 degrees down from 85,000 ft is still at 54,000 ft after 120 km), so above 10,000 ft the
 *  range grows with the height until it passes the horizon (660 km there). Up to 10,000 ft it is exactly as it was. */
fn apReachKm() -> f32 { return AP_MAX_KM + 23.5 * max((F.camPos.y - F.camPos.w) * 0.001 - 3.0, 0.0); }
/** Aerial perspective for a surface dist metres away at screen uv: rgb in-scatter per unit sun, a = transmittance. */
fn apLut(t: texture_3d<f32>, s: sampler, uv: vec2f, dist: f32) -> vec4f {
  let w = sqrt(sat(dist * 0.001 / apReachKm()));
  let a = textureSampleLevel(t, s, vec3f(uv, w - 0.5 / AP_SLICES), 0.0);
  let k = sat(w * AP_SLICES);
  return vec4f(a.rgb * k, mix(1.0, a.a, k));
}
/** In-scattered luminance per unit sun illuminance and transmittance along a ray, marched. */
struct Scatter { L: vec3f, T: vec3f }
fn marchSky(tt: texture_2d<f32>, ms: texture_2d<f32>, s: sampler, alt: f32, dir: vec3f, sun: vec3f, tMax: f32, n: i32, mie: f32) -> Scatter {
  let r0 = RG + alt;
  let cosVS = dot(dir, sun);
  let pR = phaseR(cosVS); let pM = phaseM(cosVS);
  var L = vec3f(0.0); var T = vec3f(1.0);
  var t0 = 0.0;
  for (var i = 0; i < n; i++) {
    let f1 = f32(i + 1) / f32(n);
    let t1 = tMax * f1 * f1;
    let tm = mix(t0, t1, 0.4);
    let dt = t1 - t0;
    let p = vec3f(0.0, r0, 0.0) + dir * tm;
    let r = length(p);
    let h = r - RG;
    let muS = dot(p, sun) / r;
    let m = medium(h, mie);
    let Ts = sunTrans(tt, s, h, muS);
    let psi = msLut(ms, s, h, muS);
    let S = (m.sR * pR + m.sM * pM) * Ts + psi * (m.sR + m.sM);
    let Tstep = exp(-m.ext * dt);
    L += T * (S - S * Tstep) / max(m.ext, vec3f(1e-7));
    T *= Tstep;
    t0 = t1;
  }
  var o: Scatter; o.L = L; o.T = T; return o;
}
`;

/** GGX, Fresnel, env BRDF: the surface model shared by the deferred lighting pass and the forward (glass) pass. */
export const BRDF_WGSL = /* wgsl */`
fn dGGX(nh: f32, a: f32) -> f32 { let a2 = a * a; let d = nh * nh * (a2 - 1.0) + 1.0; return a2 / (PI * d * d + 1e-7); }
fn vSmith(nv: f32, nl: f32, a: f32) -> f32 { let a2 = a * a; let gv = nl * sqrt(nv * nv * (1.0 - a2) + a2); let gl = nv * sqrt(nl * nl * (1.0 - a2) + a2); return 0.5 / (gv + gl + 1e-5); }
fn fSchlick(f0: vec3f, vh: f32) -> vec3f { let f = pow(1.0 - vh, 5.0); return f0 + (vec3f(1.0) - f0) * f; }
fn envBRDF(f0: vec3f, rough: f32, nv: f32) -> vec3f {
  let c0 = vec4f(-1.0, -0.0275, -0.572, 0.022); let c1 = vec4f(1.0, 0.0425, 1.04, -0.04);
  let r = rough * c0 + c1; let a004 = min(r.x * r.x, exp2(-9.28 * nv)) * r.x + r.y;
  let ab = vec2f(-1.04, 1.04) * a004 + r.zw; return f0 * ab.x + vec3f(ab.y);
}
fn envUv(d: vec3f) -> vec2f { return vec2f(atan2(d.x, -d.z) / (2.0 * PI) + 0.5, 0.5 - asin(clamp(d.y, -1.0, 1.0)) / PI); }
`;

/** A thin high cloud deck (cirrus and cirrostratus at 9 km) for sky pixels: lit by the sun through the air below it,
 *  veiled by the air between it and the eye. Needs FRAME_WGSL and ATMOS_WGSL. amount 0 = clear sky. */
export const CLOUD_WGSL = /* wgsl */`
const CLOUD_KM: f32 = 9.0;
fn cirrus(p: vec2f, amount: f32) -> f32 {
  // p in km. Long streaks along the upper wind, in patches tens of kilometres across.
  let w = vec2f(fbm(p * 0.035 + vec2f(3.1, 9.2)), fbm(p * 0.035 + vec2f(-7.7, 1.3))) - 0.5;
  let q = p + w * 26.0;
  let streak = fbm(vec2f(q.x * 0.045 + q.y * 0.02, q.y * 0.30 - q.x * 0.11));
  let fine = fbm(q * vec2f(0.5, 1.6) + 11.0);
  let field = fbm(p * 0.012 + vec2f(20.0, 5.0));
  let cov = smoothstep(1.0 - amount, 1.15 - amount * 0.6, field * 0.75 + streak * 0.45);
  return cov * (0.25 + 0.75 * streak) * (0.55 + 0.45 * fine);
}
/** The sky with the deck composited: L is the clear-sky luminance per unit sun illuminance; so is the result. */
fn skyWithCloud(L: vec3f, dir: vec3f, altKm: f32, camXZ: vec2f, sun: vec3f, amount: f32, tt: texture_2d<f32>, s: sampler) -> vec3f {
  if (amount <= 0.0 || altKm >= CLOUD_KM - 0.1) { return L; }
  let r0 = RG + altKm;
  let t = hitSphere(r0, dir.y, RG + CLOUD_KM, false);
  if (t <= 0.0 || dir.y < -0.02) { return L; }
  let P = vec3f(0.0, r0, 0.0) + dir * t;
  let up = P / length(P);
  let mu = max(dot(up, dir), 0.03);
  let d = cirrus(camXZ * 0.001 + P.xz, amount);
  if (d <= 0.001) { return L; }
  let tau = d * 0.55 / mu;
  let alpha = 1.0 - exp(-tau);
  let Ts = sunTrans(tt, s, CLOUD_KM, dot(up, sun));
  let c = dot(dir, sun);
  // Ice crystals: a strong forward lobe, a broad one, and what many scatterings even out.
  let ph = mix(phaseHG(c, 0.82), phaseHG(c, 0.25), 0.45) + 0.045;
  let lit = Ts * ph * (1.0 - exp(-tau * 1.6)) * 2.2;
  // The air between the eye and the deck dims it; the light that air adds is already in the clear sky L.
  let Tpath = transLut(tt, s, altKm, dir.y) / max(transLut(tt, s, CLOUD_KM, dot(up, dir)), vec3f(1e-4));
  return L * (1.0 - alpha * 0.85 * luma(Tpath)) + lit * Tpath;
}
`;
