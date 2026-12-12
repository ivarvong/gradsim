// Volumetric clouds for the hero renderer. A self-contained pass:
//
//   const clouds = await createClouds(gpu, frameBuffer, atmo, { depthView, hdrView, width, height, weather });
//   clouds.setWeather("scattered" | { cover, growth, towers, deck, cirrus, base, wind: [fromDeg, m/s], seed, ... });
//   per frame, after the Frame uniform is written:
//     clouds.update({ eye: [x, y, z] (W), seaY, time (s) });
//     clouds.encodeShadow(enc, prof);     // before lighting: the sun-transmittance maps the scene's lighting reads
//     clouds.encode(enc, prof);           // README step 6: march (1/4 res), temporal resolve (1/2 res), composite
//   clouds.shadow = { view (2d-array, 2 cascades), buffer (uniform), wgsl(bindings) }: see cloudShadowWGSL below.
//   clouds.cover(): mean sky fraction asked for (0..1), for dimming ambient under an overcast.
//
// What is marched: one shell from the cumulus base to the highest top the weather can grow, on a true sphere about
// the camera's nadir (so a deck meets the horizon and the march ends where the shell does, never at a set distance).
// Density is an implicit surface in metres: the weather map's dome height minus the height above the base, displaced
// by Perlin-Worley billows and eroded by finer Worley (weather.js, noise.js). Light: the sun through the transmittance
// LUT at the sample's own altitude, a 6-sample march toward it continued by the cloud shadow map, a fitted Mie phase
// for the first scattering and three slower, broader octaves for the rest, sky and ground irradiance as ambient.
// Each lit step is integrated analytically (Hillaire 2016) and carries the air's transmittance and in-scatter to it,
// so a far cloud converges on the sky-view radiance behind it.
//
// The march does NOT read scene depth. It returns, per ray, in-scattered light, transmittance, the distance at which
// the cloud begins and the opacity-weighted mean distance; the composite turns those into how much of the cloud is in
// front of each full-resolution pixel (none before the front, 1 - exp(-(z - front) / (mean - front)) after: exact
// for a uniform cloud about the camera). So the history never sees the aircraft, nothing ghosts when it crosses, and
// thin geometry (struts, antennas) costs nothing. The limit of that model is stated in the lab notes.
import { fullscreenPipeline } from "../gpu.js";
import { FRAME_WGSL, ATMOS_WGSL } from "../shaders/common.js";
import { createCloudNoise, WGSL as NOISE_WGSL } from "./noise.js";
import { createWeatherMap, WX_SAMPLE_WGSL, PRESETS, DEFAULT_STATE, shellThickness, WGSL as WX_WGSL } from "./weather.js";

export { PRESETS };
const CU_FLOATS = 72;
export const SHADOW_N = 512, SHADOW_EXTENT = [24000, 320000];

const CLOUD_U_WGSL = /* wgsl */`
struct CloudU {
  wx: array<vec4f, 3>,   // weather levels: x0, z0 (advected m), 1 / extent, texel m
  adv: vec4f,            // wind drift now (xy, m), at the previous frame (zw)
  layer: vec4f,          // cumulus base (m above sea level), shell thickness, deck base, deck thickness
  dens: vec4f,           // core extinction 1/m, cumulus scale, deck scale, cirrus amount
  shape: vec4f,          // base noise tile m, detail tile m, billow amplitude m, erosion m
  wind: vec4f,           // unit downwind direction (xz), shear, time s
  res: vec4f,            // half-res w, h; quarter-res w, h
  march: vec4f,          // max steps, light steps, shortest far step m, step growth per metre of distance
  sh: array<vec4f, 2>,   // shadow cascades: x0, z0 (world m), 1 / extent, extent
  sun: vec4f,            // shadow projection: sun.xz / max(sun.y, floor); sun.y floor; cirrus altitude m
  misc: vec4f,           // history valid, debug view, edge ramp m, optical depth cap per step
  light: vec4f,          // multiple-scattering scale, ambient scale, forward lobe g cap, far-shadow strength
  ext: vec4f,            // shell bottom m, shell top m, 0, 0
  pad: vec4f,            // skin samples after entering a cloud, share of a fresh sample in the resolve, 0, 0
}`;

/** The density field, shared by the view march and the shadow march. Bindings 0..6 of group 0. */
const DENSITY_WGSL = FRAME_WGSL + ATMOS_WGSL + CLOUD_U_WGSL + /* wgsl */`
@group(0) @binding(0) var<uniform> F: Frame;
@group(0) @binding(1) var<uniform> CU: CloudU;
@group(0) @binding(2) var wxT: texture_2d_array<f32>;
@group(0) @binding(3) var baseT: texture_3d<f32>;
@group(0) @binding(4) var detailT: texture_3d<f32>;
@group(0) @binding(5) var linC: sampler;
@group(0) @binding(6) var linR: sampler;
` + WX_SAMPLE_WGSL + /* wgsl */`
/** Whether (h, weather w) is where cloud can be: inside a cumulus column between its base and the highest its
 *  billows reach, or inside the deck's slab where the deck is present. The march steps finely only here. */
fn cuReach(top: f32) -> f32 { return top + min(CU.shape.z, top * 0.4 + 60.0) * 1.3 + 450.0 * smoothstep(1200.0, 3000.0, top); }
/** The noise lattices are tilted off the world's axes, so that their cells and the trilinear facets of their coarse
 *  mips never line up with the horizon (seen edge-on from far away they read as terraces). */
const TILT = mat3x3f(vec3f(0.6667, 0.6667, 0.3333), vec3f(-0.6667, 0.3333, 0.6667), vec3f(0.3333, -0.6667, 0.6667));
fn cloudNear(h: f32, w: vec4f) -> bool {
  let hr = h - CU.layer.x;
  let top = w.g * CU.layer.y;
  let inCu = top > 1.0 && hr > -70.0 && hr < cuReach(top);
  let inDeck = w.b > 0.01 && h > CU.layer.z - 60.0 && h < CU.layer.z + CU.layer.w * w.b + 170.0;
  return inCu || inDeck;
}
/** Density 0..1 at advected xz q, height h above sea level. w = wxAt(q). spacing: the spacing of the samples being
 *  taken (m): the noise is read at the mip that spacing can resolve, and the edge is never thinner than half of it.
 *  Outside cloud the value is negative: about minus the distance (m) to the nearest cloud surface, which the view
 *  march uses to stride over clear air (callers that integrate take max(d, 0)). */
fn cloudDensity(q: vec2f, h: f32, w: vec4f, spacing: f32, fine: bool) -> f32 {
  let hr = h - CU.layer.x;
  let top = w.g * CU.layer.y;
  let ampMax = CU.shape.z;
  let amp = min(ampMax, top * 0.4 + 60.0);
  let inCu = top > 1.0 && hr > -70.0 && hr < cuReach(top);
  let dTop = CU.layer.z + CU.layer.w * w.b;
  let inDeck = w.b > 0.01 && h > CU.layer.z - 60.0 && h < dTop + 170.0;
  if (!inCu && !inDeck) { return -1e4; }
  let ls = log2(max(spacing, 1.0));
  let drift = CU.wind.xy * (hr * CU.wind.z);
  let pw = vec3f(q.x - drift.x, h, q.y - drift.y);
  let pn = TILT * pw / CU.shape.x;
  let nb = textureSampleLevel(baseT, linR, pn, max(ls - 5.95, 0.0));      // base voxel 47 m (2^5.55), half a level sharp
  var er = 0.65;
  if (fine) {
    // The fine field drifts up through the cloud, slowly: edges evolve without the mass moving. A second copy five
    // times finer carries the surface down to ~15 m cells where the steps are short enough to resolve it.
    let pd = TILT * vec3f(q.x - drift.x * 1.3, h - CU.wind.w * 1.2, q.y - drift.y * 1.3) / CU.shape.y;
    let dn = textureSampleLevel(detailT, linR, pd, max(ls - 4.8, 0.0));   // detail voxel 20 m (2^4.32)
    er = dn.r * 0.7 + dn.g * 0.3;
    let near = 1.0 - smoothstep(10.0, 24.0, spacing);
    if (near > 0.0) { er += (textureSampleLevel(detailT, linR, pd * 5.3 + 0.37, 0.0).r - 0.65) * 0.4 * near; }
  }
  let ramp = max(CU.misc.z, spacing * 0.5);
  var d = 0.0; var away = -1e4;
  if (inCu) {
    // The dome as a solid: the weather map gives the radial position x (0 centre, 1 rim) and the top here, which
    // name an ellipsoid; f is about the distance inside its surface, in metres, so the billows displace sides and
    // top alike (a height field alone gives haystacks with fluted walls).
    let x = 1.0 - w.r;
    let hn = max(hr, 0.0) / top;
    // Towers are fuller than an ellipsoid (a superellipse: steep flanks, a broad crown) and carry lumps a
    // kilometre and more across, which the humilis have no room for.
    let tower = smoothstep(1200.0, 3000.0, top);
    var f = (1.0 - sqrt(x * x + hn * hn)) * min(top, 900.0);
    if (tower > 0.0) {
      let pe = 2.0 + 1.6 * tower;
      f = (1.0 - pow(pow(x, pe) + pow(hn, pe), 1.0 / pe)) * 900.0;
      let nl = textureSampleLevel(baseT, linR, pn * 0.37 + vec3f(0.31, 0.57, 0.13), max(ls - 7.4, 0.0));
      f += ((nl.g - 0.65) * 2.2 + (nl.a - 0.65) * 1.0) * 420.0 * tower * smoothstep(0.0, 600.0, hr);
    }
    // Billows: caps of three sizes (1500, 750, 375 m cells and their octaves), each about as tall as half its
    // width, so the surface is bulges with creases between them. Weaker low on the flanks, absent at the base.
    let big = sat((top - 250.0) / 600.0);
    f += ((nb.b - 0.5) * 0.7 + (nb.r - 0.65) * 1.2 * big + (nb.g - 0.65) * 2.3 + (nb.a - 0.65) * 1.25) * amp * mix(0.45, 1.0, smoothstep(0.0, 300.0, hr));
    f = min(f, (hr + 25.0 + (nb.b - 0.5) * 70.0) * 2.5);
    // Erosion by the fine cells: inverted (billows) everywhere but the lowest tens of metres, where the same cells
    // hang as wisps under the base.
    let e = mix(er, 1.0 - er, smoothstep(30.0, 90.0, hr));
    f -= (e - 0.2) * min(CU.shape.w, top * 0.3 + 40.0);
    // Liquid water grows with height above the base (adiabatic): bases are thin, cores dense.
    d = sat(f / ramp) * mix(0.35, 1.0, smoothstep(0.0, 500.0, hr)) * CU.dens.y;
    away = f;
  }
  if (inDeck) {
    var f = min((h - CU.layer.z + 15.0 + (nb.b - 0.5) * 60.0) * 2.0, dTop - h + ((nb.g - 0.65) * 2.2 + (nb.a - 0.65) * 1.0) * 150.0 * sat(w.b * 2.5));
    f -= (0.8 - er) * CU.shape.w * 0.6;
    d = max(d, sat(f / ramp) * mix(0.45, 1.0, smoothstep(0.0, 250.0, h - CU.layer.z)) * CU.dens.z);
    away = max(away, f);
  }
  if (d > 0.0) { return d; }
  return min(away, 0.0);
}
`;

/** Scene-side lookup of the cloud shadow maps: what lighting.js includes. The host supplies the binding slots.
 *  Each texel is a sun ray named by where it meets sea level: r = optical depth of all cloud along it (capped at 8),
 *  g and b = r times the lowest and highest height (m above sea level) at which that ray is in cloud. A receiver at
 *  height h takes the part of the cloud above it, taken as evenly spread between those heights: an aircraft on top
 *  of a deck is in the sun, one under it is not, one inside is in between. */
export function cloudShadowWGSL({ group = 0, uniform, texture, sampler }) {
  return /* wgsl */`
struct CloudShadowU { sh: array<vec4f, 2>, sun: vec4f, on: vec4f }
@group(${group}) @binding(${uniform}) var<uniform> CSU: CloudShadowU;
@group(${group}) @binding(${texture}) var cloudShadowT: texture_2d_array<f32>;
fn cloudShadowTau(xz: vec2f, h: f32) -> f32 {
  let g = xz - CSU.sun.xy * max(h, 0.0);
  var v = vec4f(0.0);
  let a = (g - CSU.sh[0].xy) * CSU.sh[0].z; let b = (g - CSU.sh[1].xy) * CSU.sh[1].z;
  let ea = max(abs(a.x - 0.5), abs(a.y - 0.5)) * 2.0;
  if (ea < 1.0) { v = textureSampleLevel(cloudShadowT, ${sampler}, a, 0, 0.0); }
  if (ea > 0.85) { v = mix(v, textureSampleLevel(cloudShadowT, ${sampler}, b, 1, 0.0), clamp((ea - 0.85) / 0.15, 0.0, 1.0)); }
  if (v.r < 1e-4) { return 0.0; }
  let lo = v.g / v.r; let hi = v.b / v.r;
  return v.r * clamp((hi - h) / max(hi - lo, 30.0), 0.0, 1.0);
}
/** Fraction of direct sunlight reaching world xz at height h (m above sea level) through the clouds. */
fn cloudShadow(xz: vec2f, h: f32) -> f32 { if (CSU.on.x < 0.5) { return 1.0; } return exp(-cloudShadowTau(xz, h)); }
`;
}

const SHADOW_FS = DENSITY_WGSL + /* wgsl */`
@fragment fn fs(i: FsOut) -> @location(0) vec4f {
  let k = i32(i.pos.z * 2.0 + 0.5);
  let r = CU.sh[k];
  let g = r.xy + i.pos.xy * (r.w / ${SHADOW_N}.0);
  let sy = CU.sun.z + F.misc.x * 0.0;
  let slope = CU.sun.xy;                       // horizontal metres per metre of height, toward the sun
  let h0 = CU.ext.x; let h1 = CU.ext.y;
  let n = 40;
  let dh = (h1 - h0) / f32(n);
  let ds = dh / sy;
  var sum = 0.0; var lo = 0.0; var hi = 0.0; var wsum = 0.0;
  // No jitter: the map is filtered on lookup and must neither boil nor dimple what it shades.
  let j = 0.5;
  for (var s = 0; s < n; s++) {
    let h = h0 + (f32(s) + j) * dh;
    let q = g + slope * h - CU.adv.xy;
    let w = wxAt(q);
    let d = cloudDensity(q, h, w, ds, false);
    if (d > 0.0) { if (wsum == 0.0) { lo = h - 0.5 * dh; } hi = h + 0.5 * dh; sum += d; wsum += 1.0; }
  }
  let tau = min(sum * ds * CU.dens.x, 8.0);
  return vec4f(tau, tau * lo, tau * hi, 1.0);
}`;

const MARCH_FS = DENSITY_WGSL + cloudShadowWGSL({ uniform: 13, texture: 11, sampler: "linC" }) + /* wgsl */`
@group(0) @binding(7) var transT: texture_2d<f32>;
@group(0) @binding(8) var skyT: texture_2d<f32>;
@group(0) @binding(9) var apT: texture_3d<f32>;
@group(0) @binding(10) var irrT: texture_2d<f32>;
@group(0) @binding(12) var linW: sampler;

/** Height above sea level of camera-relative p, on the sphere (exact, and stable in f32). */
fn heightOf(p: vec3f, alt: f32) -> f32 { let a = alt + p.y; let d2 = dot(p.xz, p.xz); let ra = EARTH_R + a; return a + d2 / (sqrt(ra * ra + d2) + ra); }
/** Distances along a ray with vertical cosine dy from altitude alt to the sphere at height H: (near, far); a miss is (1e30, -1e30). */
fn shellHit(alt: f32, dy: f32, H: f32) -> vec2f {
  let b = (EARTH_R + alt) * dy;
  let c = (alt - H) * (2.0 * EARTH_R + alt + H);
  let disc = b * b - c;
  if (disc < 0.0) { return vec2f(1e30, -1e30); }
  let s = sqrt(disc);
  let q = -(b + select(-s, s, b >= 0.0));
  if (abs(q) < 1e-6) { return vec2f(0.0, 0.0); }
  let r0 = q; let r1 = c / q;
  return vec2f(min(r0, r1), max(r0, r1));
}
fn hgP(c: f32, g: f32) -> f32 { return (1.0 - g * g) / (4.0 * PI * pow(1.0 + g * g - 2.0 * g * c, 1.5)); }
/** Water-droplet phase function: the HG + Draine fit of Jendersie and d'Eon (2023) for 12 um droplets, with the
 *  forward lobe's g capped (the unresolved peak is a few solar radii wide; quarter-resolution cannot carry it). */
fn phaseCloud(c: f32) -> f32 {
  let gH = min(0.99045, CU.light.z); let gD = 0.5669; let al = 23.38; let wD = 0.4874;
  let dr = hgP(c, gD) * (1.0 + al * c * c) / (1.0 + al * (1.0 + 2.0 * gD * gD) / 3.0);
  return mix(hgP(c, gH), dr, wD);
}
/** Optical depth of the air (per km units folded in) between two heights h0, h1 (km) over a path of len km along
 *  which height is taken as linear: closed form for the two exponential species, trapezoid for the ozone tent. */
fn airTauSeg(h0: f32, h1: f32, len: f32, mie: f32) -> vec3f {
  let dh = h1 - h0;
  var iR = exp(-max(h0, 0.0) / 8.0); var iM = exp(-max(h0, 0.0) / 1.2);
  if (abs(dh) > 1e-3) {
    iR = 8.0 * (exp(-max(h0, 0.0) / 8.0) - exp(-max(h1, 0.0) / 8.0)) / dh;
    iM = 1.2 * (exp(-max(h0, 0.0) / 1.2) - exp(-max(h1, 0.0) / 1.2)) / dh;
  }
  let o = 0.5 * (max(0.0, 1.0 - abs(h0 - 25.0) / 15.0) + max(0.0, 1.0 - abs(h1 - 25.0) / 15.0));
  return (vec3f(5.802e-3, 13.558e-3, 33.1e-3) * iR + vec3f(4.436e-3 * mie * iM) + vec3f(0.650e-3, 1.881e-3, 0.085e-3) * o) * len;
}
/** Air transmittance from the camera to distance t (m) along dir: the same medium as ATMOS_WGSL's, integrated in
 *  four pieces whose heights follow the sphere (ratios of the transmittance LUT are not smooth near the horizon). */
fn airT(dir: vec3f, t: f32, alt: f32) -> vec3f {
  var tau = vec3f(0.0);
  var h0 = alt * 0.001;
  for (var k = 1; k <= 4; k++) {
    let h1 = heightOf(dir * (t * f32(k) * 0.25), alt) * 0.001;
    tau += airTauSeg(h0, h1, t * 0.00025, F.misc.w);
    h0 = h1;
  }
  return exp(-tau);
}
/** Optical depth toward the sun from (q advected, h): a short march, then the shadow map from where it ends. */
fn sunTau(q: vec2f, h: f32, s0: f32, jit: f32) -> f32 {
  let sun = F.sunDir.xyz;
  var sum = 0.0; var d = 0.0; var ds = s0;
  let n = i32(CU.march.y);
  var qe = q; var he = h;
  for (var k = 0; k < n; k++) {
    let dm = d + ds * jit;
    qe = q + sun.xz * dm; he = h + sun.y * dm + dm * dm / (2.0 * EARTH_R);
    d += ds;
    if (he > CU.ext.y || he < CU.ext.x) { break; }
    let w = wxAt(qe);
    sum += max(cloudDensity(qe, he, w, ds, k < 2), 0.0) * ds;
    ds *= 1.75;
  }
  var tau = sum * CU.dens.x;
  if (CU.light.w > 0.0) {
    qe = q + sun.xz * d; he = h + sun.y * d;
    tau += cloudShadowTau(qe + CU.adv.xy, he) * CU.light.w;
  }
  return tau;
}

struct MarchOut { @location(0) color: vec4f, @location(1) aux: vec4f }
fn bayer(k: u32) -> vec2f { return vec2f(f32(((k + 1u) >> 1u) & 1u), f32(k & 1u)); }

@fragment fn fs(i: FsOut) -> MarchOut {
  var o: MarchOut;
  // This frame's ray goes through one of the four half-resolution pixels this quarter-resolution pixel covers.
  let fi = u32(F.misc.y) % 4u;
  let hp = floor(i.pos.xy) * 2.0 + bayer(fi) + 0.5;
  let uv = hp / CU.res.xy;
  let ndc = vec2f(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0);
  let dv = vec3f(ndc.x * F.proj.x, ndc.y * F.proj.y, -1.0);
  let dir = normalize(transpose(mat3x3f(F.view[0].xyz, F.view[1].xyz, F.view[2].xyz)) * dv);
  let alt = F.camPos.y - F.camPos.w;
  let altKm = max(alt * 0.001, 0.0005);
  let sun = F.sunDir.xyz;
  let cosVS = dot(dir, sun);
  let jit = ign(floor(i.pos.xy), F.misc.y);
  let camAdv = F.camPos.xz - CU.adv.xy;

  var T = 1.0; var L = vec3f(0.0);
  var front = -1.0; var wd = 0.0; var ws = 0.0; var dbgC = vec3f(0.0);

  // Air and ambient terms that do not change along the ray.
  let skyS = textureSampleLevel(skyT, linW, vec2f(skyUv(dir, altKm).x, clamp(skyUv(dir, altKm).y, 0.5 / 128.0, 1.0 - 0.5 / 128.0)), 0.0);
  let Eup = textureSampleLevel(irrT, linW, vec2f(0.5, 0.03), 0.0).rgb;
  let Edn = textureSampleLevel(irrT, linW, vec2f(0.5, 0.97), 0.0).rgb;
  let pSun = phaseCloud(cosVS);
  let p1 = hgP(cosVS, 0.55); let p2 = hgP(cosVS, 0.25); let p3 = 1.0 / (4.0 * PI);
  let msK = CU.light.x;

  // ---- cirrus: one thin sheet on its own sphere, in front of the shell or behind it ----
  let cirH = CU.sun.w; let cirAmt = CU.dens.w;
  var cirT = -1.0; var cirA = 0.0; var cirL = vec3f(0.0);
  if (cirAmt > 0.001) {
    let ch = shellHit(alt, dir.y, cirH);
    let tc = select(ch.y, ch.x, alt > cirH);
    let tg0 = shellHit(alt, dir.y, 0.0);
    let blocked = alt > 0.0 && tg0.x > 0.0 && tg0.x < tc;
    if (tc > 0.0 && tc < 1.2e6 && !blocked) {
      let p = dir * tc;
      // Streaks along the upper wind (taken as the low wind veered 25 degrees), in patches tens of km across.
      let wdir = normalize(vec2f(CU.wind.x * 0.906 - CU.wind.y * 0.423, CU.wind.x * 0.423 + CU.wind.y * 0.906));
      let qc = camAdv + p.xz - CU.adv.xy * 1.6;
      let al = dot(qc, wdir); let ac = dot(qc, vec2f(-wdir.y, wdir.x));
      let warp = textureSampleLevel(baseT, linR, vec3f(qc.x / 61000.0, 0.31, qc.y / 61000.0), 1.0).bg - 0.5;
      let s1 = textureSampleLevel(baseT, linR, vec3f(al / 47000.0 + warp.x * 0.35, 0.63, ac / 9000.0 + warp.y * 0.5), 0.0);
      let s2 = textureSampleLevel(baseT, linR, vec3f(al / 9100.0 + warp.y * 0.6, 0.17, ac / 2300.0 + warp.x * 0.4), 0.0);
      let patchy = textureSampleLevel(baseT, linR, vec3f(qc.x / 173000.0 + 0.4, 0.83, qc.y / 131000.0), 2.0).b
                 * 0.6 + textureSampleLevel(baseT, linR, vec3f(qc.y / 67000.0, 0.47, qc.x / 83000.0 + 0.2), 2.0).b * 0.4;
      let streak = s1.b * 0.65 + s2.b * 0.35;
      let cov = smoothstep(0.98 - cirAmt * 0.75, 1.12 - cirAmt * 0.55, patchy * 0.95 + streak * 0.55);
      let dens = cov * (0.2 + 0.8 * smoothstep(0.3, 0.75, streak)) * (0.5 + 0.5 * s2.r);
      if (dens > 0.002) {
        let pr = vec3f(p.x, EARTH_R + alt + p.y, p.z); let up = normalize(pr);
        let muP = dot(up, dir);
        let tau = dens * 0.6 / max(abs(muP), 0.06);
        cirA = 1.0 - exp(-tau);
        let Es = sunTrans(transT, linC, cirH * 0.001, dot(up, sun));
        // Ice crystals: a strong forward lobe and a broad one; a thin sheet is close to single scattering.
        let ph = mix(hgP(cosVS, 0.80), hgP(cosVS, 0.2), 0.5) + 0.02;
        let amb = (Eup + Edn * 0.6) / (4.0 * PI) * 1.2;
        let Ta = airT(dir, tc, alt);
        let inS = skyS.rgb * clamp((1.0 - luma(Ta)) / max(1.0 - skyS.a, 1e-3), 0.0, 1.0);
        cirL = (Es * ph * (1.0 - exp(-tau * 1.5)) / 1.5 * 2.0 + amb * cirA) * Ta + inS * cirA;
        cirT = tc;
      }
    }
  }
  let cirFirst = alt > cirH;
  if (cirT > 0.0 && cirFirst) {
    L += cirL; T *= 1.0 - cirA; front = cirT; wd += cirA * cirT; ws += cirA;
  }

  // ---- the shell ----
  let hBot = CU.ext.x; let hTop = CU.ext.y;
  let tTop = shellHit(alt, dir.y, hTop);
  let tBot = shellHit(alt, dir.y, hBot);
  let tGnd = shellHit(alt, dir.y, 0.0);
  var tEnd = min(tTop.y, 1.1e6);
  var tStart = max(tTop.x, 0.0);
  if (alt > 0.0 && tGnd.x > 0.0) { tEnd = min(tEnd, tGnd.x); }
  // Under the shell's floor there is nothing: start where the ray comes up through it, or stop where it goes under
  // for good; a grazing ray from above can dip under and come back (curvature).
  var gapA = 1e30; var gapB = -1e30;
  if (tBot.y > 0.0) {
    if (tBot.x <= 0.0) { tStart = max(tStart, tBot.y); } else { gapA = tBot.x; gapB = tBot.y; }
  }
  let N = i32(CU.march.x);
  let dMin = CU.march.z;
  if (tEnd > tStart) {
    // Step = a fraction of the distance (the pixel's footprint grows with it), so the count is logarithmic in range.
    // The second half of the budget is spent so that the ray reaches the end of the shell whatever it has met:
    // the far field coarsens under a heavy sky, but the march never stops short of the horizon.
    let k0 = CU.march.w;
    var t = tStart;
    var dt = max(min(5.0 + 0.045 * t, dMin), t * k0);
    t += dt * jit;
    var prevEmpty = true; var tPrev = tStart; var skin = 0; var used = 0;
    for (var s = 0; s < N; s++) {
      if (t >= tEnd || T < 0.004) { break; }
      used = s + 1;
      if (t > gapA && t < gapB) { t = gapB + dt * jit; prevEmpty = true; tPrev = gapB; if (t >= tEnd) { break; } }
      var kNow = k0;
      if (s >= N / 2) { kNow = max(k0, log(tEnd / t) / f32(N - s)); }
      dt = max(min(5.0 + 0.045 * t, dMin), t * kNow);
      let dtFull = dt;
      var p = dir * t;
      var h = heightOf(p, alt);
      var q = camAdv + p.xz;
      var w = wxAt(q);
      let mu = (dot(p.xz, dir.xz) + (EARTH_R + alt + p.y) * dir.y) / (EARTH_R + h);
      if (!cloudNear(h, w)) {
        // Nowhere near cloud: skip. Outside every cumulus column, by the weather map's distance to the nearest one;
        // inside a column but above or below what it holds, by the height to go (no further than 250 m sideways,
        // the neighbouring part of the dome may be taller); and when a deck is up, by the height to its slab.
        let horiz = max(sqrt(max(1.0 - mu * mu, 0.0)), 0.02);
        var skip = w.a * SDF_M / horiz;
        let top = w.g * CU.layer.y;
        if (top > 1.0) {
          let hr = h - CU.layer.x;
          let hiC = cuReach(top);
          var vd = 1e9;
          if (hr > hiC && mu < 0.0) { vd = (hr - hiC) / -mu; } else if (hr < -70.0 && mu > 0.0) { vd = (-70.0 - hr) / mu; }
          skip = min(vd, 250.0 / horiz);
        }
        if (CU.dens.z > 0.0) {
          let lo = CU.layer.z - 60.0; let hi2 = CU.layer.z + CU.layer.w + 170.0;
          var vs = 0.0;
          if (h > hi2) { vs = select(dt * 6.0, (h - hi2) / max(-mu, 1e-4), mu < 0.0); }
          else if (h < lo) { vs = select(dt * 6.0, (lo - h) / max(mu, 1e-4), mu > 0.0); }
          skip = min(skip, vs);
        }
        tPrev = t; prevEmpty = true; skin = 0;
        t += max(dt * 0.5, skip * 0.9);
        continue;
      }
      // Where cloud can be, the steps are short until one is found; inside the first few free paths of a cloud (its
      // visible skin) shorter still, so the erosion cells are resolved and not averaged into a fringe; past the
      // skin the full step again.
      let dtNear = dtFull;   // finding a cloud needs no finer step: the entry is bisected
      let dtSkin = clamp(t * CU.pad.z, min(dtFull, 3.0), dtFull * 0.3);   // about one and a half pixels of the march
      if (skin > 0) { dt = dtSkin; skin -= 1; } else if (prevEmpty) { dt = dtNear; }
      var fine = dt < 90.0;
      var d = cloudDensity(q, h, w, dt, fine);
      if (d <= 0.0) {
        // Clear air inside a column: stride by the distance to the surface (the field's slope is under 3, and the
        // fine cells it was read without can add 60 m), never less than the near step.
        tPrev = t; prevEmpty = true; skin = 0; t += max(dtNear, (-d - 60.0) / 3.0); continue;
      }
      if (prevEmpty) {
        // The ray has entered a cloud somewhere in the last step: find where, and take the skin steps from there, so
        // the skin is lit where the eye sees it and the silhouette is not a function of the step phase.
        var ta = tPrev; var tb = t;
        for (var b = 0; b < 5; b++) {
          let tm = 0.5 * (ta + tb);
          let pm = dir * tm; let hm = heightOf(pm, alt); let qm = camAdv + pm.xz;
          if (cloudDensity(qm, hm, wxAt(qm), dt, fine) > 0.0) { tb = tm; } else { ta = tm; }
        }
        skin = i32(CU.pad.x);
        dt = dtSkin; fine = dt < 90.0;
        t = tb + dt * 0.5 * jit;
        p = dir * t; h = heightOf(p, alt); q = camAdv + p.xz; w = wxAt(q);
        d = max(cloudDensity(q, h, w, dt, fine), 0.01);
      }
      prevEmpty = false;
      if (CU.misc.y > 1.5 && front < 0.0) { dbgC = textureSampleLevel(baseT, linR, vec3f(q.x, h, q.y) / CU.shape.x, 0.0).rgb * 0.05; }
      if (CU.misc.y > 0.5 && CU.misc.y < 1.5) { dbgC += vec3f(0.002); }
      // Extinction: physical near the eye; where a step is longer than a few free paths the cloud is opaque within
      // it either way, so the optical depth per step is capped (keeps far clouds from being lit at a dead depth).
      let sig0 = CU.dens.x;
      let sig = d * min(sig0, CU.misc.w / dt);
      let Tstep = exp(-sig * dt);
      let hKm = max(h * 0.001, 0.0005);
      let up = normalize(vec3f(p.x, EARTH_R + alt + p.y, p.z));
      let Esun = sunTrans(transT, linC, hKm, dot(up, sun));
      var S = vec3f(0.0);
      if (luma(Esun) > 1e-5) {
        let tau = sunTau(q, h, max(30.0, dtFull * 0.4), jit);
        // First scattering with the droplet phase function; then the low orders that stay near the surface, as an
        // isotropic source with the same attenuation (which is what makes a face turned from the sun darker than one
        // turned to it: Lommel-Seeliger); then two slower, broader octaves and a deep one for the glow inside
        // (Wrenninge's octaves; the weights sum to the fluence a conservative medium holds near its lit surface).
        S += Esun * (pSun * exp(-tau) + msK * (2.2 * p3 * exp(-tau) + 1.0 * p1 * exp(-0.4 * tau) + 1.0 * p2 * exp(-0.16 * tau) + 0.9 * p3 * exp(-0.06 * tau)));
        if (CU.misc.y > 2.5 && CU.misc.y < 3.5) { dbgC += T * (1.0 - Tstep) * vec3f(tau / 40.0); }
      }
      if (CU.misc.y > 4.5) { S = vec3f(0.0); }
      // Ambient: the sky's irradiance from above through what is overhead, the ground's and the low air's from below.
      let hr = h - CU.layer.x;
      let topH = max(w.g * CU.layer.y, (CU.layer.z + CU.layer.w * w.b - CU.layer.x) * step(0.01, w.b));
      let tauUp = sig0 * d * max(topH - hr, 0.0) * 0.5;
      let tauDn = sig0 * d * max(hr, 0.0) * 0.5;
      S += (Eup * (0.75 * exp(-0.09 * tauUp) + 0.25 * exp(-0.6 * tauUp)) + Edn * exp(-0.12 * tauDn)) * (CU.light.y / (4.0 * PI));
      // Energy-conserving integration of the step; the air between the eye and the step dims it and adds its own light
      // in proportion to the opacity gained here (integration by parts of the air's in-scatter behind the cloud).
      if (CU.misc.y > 3.5 && CU.misc.y < 4.5) { S = S - S; }
      let Sint = S * (1.0 - Tstep);
      let Ta = airT(dir, t, alt);
      let ap = apLut(apT, linC, uv, t);
      let far = smoothstep(6000.0, 20000.0, t);
      let inFar = skyS.rgb * clamp((1.0 - luma(Ta)) / max(1.0 - skyS.a, 1e-3), 0.0, 1.0);
      let inS = mix(ap.rgb, inFar, far);
      let gain = T * (1.0 - Tstep);
      L += T * Ta * Sint + gain * inS;
      if (front < 0.0) { front = t; }
      wd += gain * t; ws += gain;
      T *= Tstep;
      tPrev = t;
      t += dt;
    }
    if (CU.misc.y > 5.5) { let u = f32(used) / f32(N); dbgC = vec3f(select(0.0, 0.06, used >= N && T >= 0.004 && t < tEnd), select(0.0, 0.02, u > 0.25) + select(0.0, 0.03, u > 0.5), select(0.0, 0.06, u > 0.75)); }
    if (T < 0.004) { T = 0.0; }
  }
  if (cirT > 0.0 && !cirFirst) {
    L += T * cirL; wd += T * cirA * cirT; ws += T * cirA; if (front < 0.0) { front = cirT; }
    T *= 1.0 - cirA;
  }
  let A = 1.0 - T;
  let mean = select(0.0, wd / max(ws, 1e-6), ws > 0.0);
  o.color = vec4f(L, T);
  // Distances in km, weighted by opacity so they filter correctly.
  o.aux = vec4f(max(front, 0.0) * 0.001 * A, mean * 0.001 * A, 0.0, 1.0);
  if (CU.misc.y > 0.5 && CU.misc.y < 3.5) { o.color = vec4f(dbgC, T); }
  if (CU.misc.y > 5.5) { o.color = vec4f(dbgC, 0.0); }
  return o;
}`;

const RESOLVE_FS = FRAME_WGSL + CLOUD_U_WGSL + /* wgsl */`
@group(0) @binding(0) var<uniform> F: Frame;
@group(0) @binding(1) var<uniform> CU: CloudU;
@group(0) @binding(2) var curT: texture_2d<f32>;
@group(0) @binding(3) var curAuxT: texture_2d<f32>;
@group(0) @binding(4) var histT: texture_2d<f32>;
@group(0) @binding(5) var histAuxT: texture_2d<f32>;
@group(0) @binding(6) var linC: sampler;
struct ResOut { @location(0) color: vec4f, @location(1) aux: vec4f }
fn bayer(k: u32) -> vec2f { return vec2f(f32(((k + 1u) >> 1u) & 1u), f32(k & 1u)); }
@fragment fn fs(i: FsOut) -> ResOut {
  var o: ResOut;
  let px = floor(i.pos.xy);
  let off = bayer(u32(F.misc.y) % 4u);
  let block = floor(px * 0.5);
  let fresh = all(px - block * 2.0 == off);
  let qres = CU.res.zw;
  // This frame's samples sit at half-res positions 2 b + off + 0.5: interpolate them at this pixel.
  let uvq = ((px - off) * 0.5 + 0.5) / qres;
  var cur = textureSampleLevel(curT, linC, uvq, 0.0);
  var curAux = textureSampleLevel(curAuxT, linC, uvq, 0.0);
  let bi = vec2i(block); let qmax = vec2i(qres) - 1;
  if (fresh) { cur = textureLoad(curT, bi, 0); curAux = textureLoad(curAuxT, bi, 0); }
  // Neighbourhood bounds of this frame's samples (3 x 3 quarter-res texels).
  var lo = vec4f(1e9); var hi = vec4f(-1e9);
  for (var y = -1; y <= 1; y++) { for (var x = -1; x <= 1; x++) {
    let s = textureLoad(curT, clamp(bi + vec2i(x, y), vec2i(0), qmax), 0);
    lo = min(lo, s); hi = max(hi, s);
  } }
  // Where this piece of cloud was last frame: its opacity-weighted mean distance along the ray, minus the wind's drift.
  let uv = (px + 0.5) / CU.res.xy;
  let ndc = vec2f(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0);
  let dv = vec3f(ndc.x * F.proj.x, ndc.y * F.proj.y, -1.0);
  let dir = normalize(transpose(mat3x3f(F.view[0].xyz, F.view[1].xyz, F.view[2].xyz)) * dv);
  let A = 1.0 - cur.a;
  let distM = select(60000.0, curAux.y / max(A, 1e-4) * 1000.0, A > 0.02);
  let drift = CU.adv.xy - CU.adv.zw;
  let pPrev = dir * distM + (F.camPos.xyz - F.prevCamPos.xyz) - vec3f(drift.x, 0.0, drift.y);
  let c = F.prevViewProj * vec4f(pPrev, 1.0);
  let huv = c.xy / c.w * vec2f(0.5, -0.5) + 0.5;
  let valid = CU.misc.x > 0.5 && c.w > 0.0 && all(huv > vec2f(0.0)) && all(huv < vec2f(1.0));
  if (!valid) { o.color = cur; o.aux = curAux; return o; }
  var hist = textureSampleLevel(histT, linC, huv, 0.0);
  let histAux = textureSampleLevel(histAuxT, linC, huv, 0.0);
  // Keep the history inside what this frame's neighbourhood allows, with room for the per-frame jitter noise.
  let pad = (hi - lo) * 0.25 + vec4f(0.004);
  let clamped = clamp(hist, lo - pad, hi + pad);
  let moved = length(clamped - hist);
  hist = clamped;
  // A freshly marched pixel takes a share of its new sample. The other three keep their history untouched (pulling
  // them toward this frame's interpolated neighbours would blur the image by a third at equilibrium) unless the
  // clamp says the history is wrong there, when the neighbours are the best estimate.
  let k = select(sat(moved * 6.0) * 0.6, CU.pad.y, fresh);
  o.color = mix(hist, cur, k);
  o.aux = mix(histAux, curAux, max(k, 0.1));
  return o;
}`;

const COMPOSITE_FS = FRAME_WGSL + /* wgsl */`
@group(0) @binding(0) var<uniform> F: Frame;
@group(0) @binding(1) var cloudT: texture_2d<f32>;
@group(0) @binding(2) var auxT: texture_2d<f32>;
@group(0) @binding(3) var depthT: texture_depth_2d;
@group(0) @binding(4) var linC: sampler;
@fragment fn fs(i: FsOut) -> @location(0) vec4f {
  let uv = i.pos.xy * F.res.zw;
  let c = textureSampleLevel(cloudT, linC, uv, 0.0);
  let A = 1.0 - c.a;
  if (A < 1e-4 && luma(c.rgb) < 1e-7) { discard; }
  var frac = 1.0;
  let depth = textureLoad(depthT, vec2i(i.pos.xy), 0);
  if (depth > 0.0) {
    // How much of the cloud along this ray lies in front of the surface here.
    let aux = textureSampleLevel(auxT, linC, uv, 0.0);
    let ndc = vec2f(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0);
    let z = F.misc.z / depth * length(vec3f(ndc.x * F.proj.x, ndc.y * F.proj.y, 1.0)) * 0.001;
    let front = aux.x / max(A, 1e-4); let mean = aux.y / max(A, 1e-4);
    frac = select(1.0 - exp(-(z - front) / max(mean - front, 1e-4)), 0.0, z <= front);
  }
  let Lc = min(c.rgb * frac * F.sunE.rgb * F.sunE.w, vec3f(400.0));
  return vec4f(Lc, 1.0 - A * frac);
}`;

export const WGSL = { ...Object.fromEntries(Object.entries(NOISE_WGSL).map(([k, v]) => ["noise-" + k, v])), "weather-gen": WX_WGSL.gen, shadow: SHADOW_FS, march: MARCH_FS, resolve: RESOLVE_FS, composite: COMPOSITE_FS };
export const PASS_NAMES = ["cloud-shadow", "cloud-march", "cloud-resolve", "cloud-composite"];

export async function createClouds(gpu, frameBuffer, atmo, { depthView, hdrView = null, width, height, weather = "scattered", quality = {} }) {
  const { device } = gpu;
  const F16 = "rgba16float";
  let hw = 0, hh = 0, qw = 0, qh = 0;
  const U = GPUTextureUsage;
  const mk = (label, w, h, layers = 1) => device.createTexture({ label, format: F16, size: [w, h, layers], usage: U.RENDER_ATTACHMENT | U.TEXTURE_BINDING });
  const noise = await createCloudNoise(gpu);
  const wx = await createWeatherMap(gpu);
  const shadowT = mk("cloud shadow", SHADOW_N, SHADOW_N, 2);
  const shadowLayers = [0, 1].map((k) => shadowT.createView({ dimension: "2d", baseArrayLayer: k, arrayLayerCount: 1 }));
  const shadowView = shadowT.createView({ dimension: "2d-array" });
  // A second, empty map for the march's own lookup while the real one is being written in the same frame is not
  // needed: the shadow pass and the march are separate passes, and the march reads the finished map.
  const linC = device.createSampler({ minFilter: "linear", magFilter: "linear", mipmapFilter: "linear", addressModeU: "clamp-to-edge", addressModeV: "clamp-to-edge", addressModeW: "clamp-to-edge" });
  const linR = device.createSampler({ minFilter: "linear", magFilter: "linear", mipmapFilter: "linear", addressModeU: "repeat", addressModeV: "repeat", addressModeW: "repeat" });

  const CUf = new Float32Array(CU_FLOATS);
  const cuBuf = device.createBuffer({ size: CUf.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const CSf = new Float32Array(16);
  const csBuf = device.createBuffer({ size: CSf.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });

  const blendOver = { color: { srcFactor: "one", dstFactor: "src-alpha" }, alpha: { srcFactor: "zero", dstFactor: "one" } };
  const pShadow = await fullscreenPipeline(gpu, "cloud shadow", SHADOW_FS, [F16]);
  const pMarch = await fullscreenPipeline(gpu, "cloud march", MARCH_FS, [F16, F16]);
  const pResolve = await fullscreenPipeline(gpu, "cloud resolve", RESOLVE_FS, [F16, F16]);
  const pComposite = await fullscreenPipeline(gpu, "cloud composite", COMPOSITE_FS, [{ format: F16, blend: blendOver }]);

  const FB = { binding: 0, resource: { buffer: frameBuffer } }, CB = { binding: 1, resource: { buffer: cuBuf } };
  const dens = [FB, CB, { binding: 2, resource: wx.view }, { binding: 3, resource: noise.base.createView() }, { binding: 4, resource: noise.detail.createView() }, { binding: 5, resource: linC }, { binding: 6, resource: linR }];
  const gShadow = device.createBindGroup({ layout: pShadow.getBindGroupLayout(0), entries: dens });
  const gMarch = device.createBindGroup({ layout: pMarch.getBindGroupLayout(0), entries: [...dens,
    { binding: 7, resource: atmo.trans.createView() }, { binding: 8, resource: atmo.sky.createView() }, { binding: 9, resource: atmo.ap.createView() },
    { binding: 10, resource: atmo.irr.createView() }, { binding: 11, resource: shadowView }, { binding: 12, resource: atmo.linWrapU }, { binding: 13, resource: { buffer: csBuf } }] });
  // What depends on the output's size: the quarter-resolution march targets, the half-resolution history, and the
  // groups that read them and the scene's depth. resize() rebuilds them (the noise, weather and shadow maps stay).
  let sized = [], marchView, marchAuxView, histViews, gResolve, gComposite;
  function resize({ depthView, hdrView: hv = null, width, height }) {
    for (const t of sized) t.destroy();
    hw = Math.ceil(width / 2); hh = Math.ceil(height / 2); qw = Math.ceil(hw / 2); qh = Math.ceil(hh / 2);
    const marchT = mk("cloud march", qw, qh), marchAuxT = mk("cloud march aux", qw, qh);
    const hist = [0, 1].map((k) => ({ color: mk("cloud hist" + k, hw, hh), aux: mk("cloud hist aux" + k, hw, hh) }));
    sized = [marchT, marchAuxT, ...hist.flatMap((h) => [h.color, h.aux])];
    marchView = marchT.createView(); marchAuxView = marchAuxT.createView();
    histViews = hist.map((h) => ({ color: h.color.createView(), aux: h.aux.createView() }));
    gResolve = [0, 1].map((k) => device.createBindGroup({ layout: pResolve.getBindGroupLayout(0), entries: [FB, CB,
      { binding: 2, resource: marchView }, { binding: 3, resource: marchAuxView }, { binding: 4, resource: histViews[1 - k].color }, { binding: 5, resource: histViews[1 - k].aux }, { binding: 6, resource: linC }] }));
    gComposite = [0, 1].map((k) => device.createBindGroup({ layout: pComposite.getBindGroupLayout(0), entries: [FB,
      { binding: 1, resource: histViews[k].color }, { binding: 2, resource: histViews[k].aux }, { binding: 3, resource: depthView }, { binding: 4, resource: linC }] }));
    hdrView = hv ?? hdrView; histValid = false;
  }

  let flip = 0, histValid = false, lastAdv = [0, 0], frames = 0, shadowCleared = false;
  if (depthView) resize({ depthView, hdrView, width, height });
  const state = { ...DEFAULT_STATE };
  const Qd = { steps: 160, lightSteps: 6, minStep: 36, growth: 0.014, tauCap: 3.0, ramp: 5, billow: 230, erosion: 190, ms: 1.0, ambient: 2.4, gCap: 0.9, farShadow: 1.0, sigma: 0.05, skin: 8, blend: 0.22, on: true, ...quality };

  function setWeather(w) {
    if (typeof w === "string") { if (PRESETS[w]) Object.assign(state, PRESETS[w], { preset: w }); else if (w === "off") Qd.on = false; }
    else if (w) Object.assign(state, w);
    histValid = false;
  }
  setWeather(weather);

  const RAD = Math.PI / 180;
  function update({ eye, seaY, time, sun, tanY = 0.364 }) {
    const alt = eye[1] - seaY;
    // Wind: meteorological "from" direction, degrees true; W is x east, z south.
    const to = (state.wind[0] + 180) * RAD, wdir = [Math.sin(to), -Math.cos(to)];
    const adv = [wdir[0] * state.wind[1] * time + state.offset[0], wdir[1] * state.wind[1] * time + state.offset[1]];
    const shell = shellThickness(state);
    wx.update([eye[0] - adv[0], eye[2] - adv[1]], alt, state, shell);
    const r = wx.rects();
    for (let k = 0; k < 3; k++) CUf.set(r[k], k * 4);
    CUf.set([adv[0], adv[1], lastAdv[0], lastAdv[1]], 12);
    CUf.set([state.base, shell, state.deckBase, state.deckThick], 16);
    CUf.set([Qd.sigma * state.density, state.cover > 0.001 || state.towers > 0.001 ? 1 : 0, state.deck > 0.001 ? 0.8 : 0, state.cirrus], 20);
    CUf.set([6000, 640, Qd.billow, Qd.erosion], 24);
    CUf.set([wdir[0], wdir[1], state.shear, time], 28);
    CUf.set([hw, hh, qw, qh], 32);
    CUf.set([Qd.steps, Qd.lightSteps, Qd.minStep, Qd.growth], 36);
    const sy = Math.max(sun[1], 0.06), slope = [sun[0] / sy, sun[2] / sy];
    const hBot = Math.min(state.base, state.deck > 0.001 ? state.deckBase : 1e9) - 80, hTop = state.base + shell + Qd.billow * 0.6;
    for (let k = 0; k < 2; k++) {
      const ext = SHADOW_EXTENT[k], texel = ext / SHADOW_N, snap = texel * 4;
      // Centre the map on where the camera's own sun ray meets sea level, so what shades the view is inside it.
      const cx = Math.round(eye[0] / snap) * snap, cz = Math.round(eye[2] / snap) * snap;
      const rect = [cx - ext / 2, cz - ext / 2, 1 / ext, ext];
      CUf.set(rect, 40 + k * 4); CSf.set(rect, k * 4);
    }
    CUf.set([slope[0], slope[1], sy, state.cirrusAlt], 48);
    CUf.set([histValid ? 1 : 0, Qd.debug ?? 0, Qd.ramp, Qd.tauCap], 52);
    CUf.set([Qd.ms, Qd.ambient, Qd.gCap, Qd.farShadow], 56);
    CUf.set([hBot, hTop, 0, 0], 60);
    CUf.set([Qd.skin, Qd.blend, 1.5 * 2 * tanY / qh, 0], 64);
    CSf.set([slope[0], slope[1], sy, 0], 8); CSf.set([Qd.on ? 1 : 0, 0, 0, 0], 12);
    device.queue.writeBuffer(cuBuf, 0, CUf);
    device.queue.writeBuffer(csBuf, 0, CSf);
    lastAdv = adv;
  }

  function encodeShadow(enc, prof) {
    if (!Qd.on && shadowCleared) return;
    for (let k = 0; k < 2; k++) {
      const pass = enc.beginRenderPass({ colorAttachments: [{ view: shadowLayers[k], loadOp: "clear", storeOp: "store", clearValue: [0, 0, 0, 1] }], timestampWrites: k === 0 ? prof?.writes("cloud-shadow") : undefined });
      if (Qd.on) { pass.setViewport(0, 0, SHADOW_N, SHADOW_N, k * 0.5, k * 0.5); pass.setPipeline(pShadow); pass.setBindGroup(0, gShadow); pass.draw(3); }
      pass.end();
    }
    shadowCleared = true;
  }

  function encode(enc, prof) {
    if (!Qd.on || !gResolve || !hdrView) return;
    flip = 1 - flip;
    let pass = enc.beginRenderPass({ colorAttachments: [marchView, marchAuxView].map((view) => ({ view, loadOp: "clear", storeOp: "store", clearValue: [0, 0, 0, 1] })), timestampWrites: prof?.writes("cloud-march") });
    pass.setPipeline(pMarch); pass.setBindGroup(0, gMarch); pass.draw(3); pass.end();
    pass = enc.beginRenderPass({ colorAttachments: [histViews[flip].color, histViews[flip].aux].map((view) => ({ view, loadOp: "clear", storeOp: "store", clearValue: [0, 0, 0, 1] })), timestampWrites: prof?.writes("cloud-resolve") });
    pass.setPipeline(pResolve); pass.setBindGroup(0, gResolve[flip]); pass.draw(3); pass.end();
    pass = enc.beginRenderPass({ colorAttachments: [{ view: hdrView, loadOp: "load", storeOp: "store" }], timestampWrites: prof?.writes("cloud-composite") });
    pass.setPipeline(pComposite); pass.setBindGroup(0, gComposite[flip]); pass.draw(3); pass.end();
    histValid = true; frames++;
  }

  return {
    state, quality: Qd, setWeather, update, encodeShadow, encode, resize,
    /** The HDR target to composite into, when it did not exist yet at creation. */
    setTarget(view) { hdrView = view; },
    resetHistory() { histValid = false; },
    shadow: { view: shadowView, buffer: csBuf, extents: SHADOW_EXTENT },
    cover: () => Math.min(1, state.cover * 0.8 + state.deck),
    noiseMeans: noise.means, noiseStats: noise.stats,
    info: () => ({ preset: state.preset, shell: shellThickness(state), weatherRedraws: wx.redraws(), res: { march: [qw, qh], resolve: [hw, hh] }, quality: { ...Qd } }),
  };
}
