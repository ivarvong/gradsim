// The cloud lab: one modelled cumulus in a box, to look at, cut open and compare against a path-traced reference.
//   stages   1 skeleton (the plume model's bubbles)   2 distance (the baked signed distance field)
//            3 voxels (density from the field)         4 erosion (the octaves the march adds)
//            5 shadows (transmittance toward the sun)  6 single scattering   7 multiple scattering   8 composite
//   section  a plane that slices the cloud open; its face shows the stage's own field
//   compare  a split against an unbiased path tracer (delta tracking, next-event estimation, the same density and
//            phase function, the sky as its environment), accumulating while the view is still
// The real-time side uses the production march's lighting (clouds/index.js): what differs from the reference here
// differs in the sky. URL: kind=0..7 stage= section= el= az= split= size= oaz= oel= dist= w= h= (for scripted stills);
// window.lab = { ready, set(o), frames(n), capture(n) }.
import { initGPU, shader, FULLSCREEN_VS } from "../gpu.js";
import { createCloudNoise } from "./noise.js";
import { createSpecimens, PUFF_WGSL, SPECIMENS, VOX, TILE_X, MAX_SPHERES, decodeD, SPEC_DECODE_WGSL } from "./specimen.js";

const Q = new URLSearchParams(globalThis.location?.search ?? ""), num = (k, d) => (Q.has(k) ? Number(Q.get(k)) : d);
const STAGES = ["Skeleton", "Distance", "Voxels", "Erosion", "Shadows", "Single scattering", "Multiple scattering", "Composite"];
const RAD = Math.PI / 180;

const COMMON = PUFF_WGSL + SPEC_DECODE_WGSL + /* wgsl */`
struct Lab {
  eye: vec4f,     // xyz, tan(half fov)
  right: vec4f,   // xyz, aspect
  up: vec4f,      // xyz, path tracer: most collisions a path
  fwd: vec4f,
  sun: vec4f,     // unit, toward the sun; w = extinction per column radius
  p0: vec4f,      // stage, section x, puff reach, split (share of the width that is path traced)
  p1: vec4f,      // slot, box height (radii), slots, frame
  p2: vec4f,      // column radius m, body height (radii), path-traced frames so far, spheres
  res: vec4f,     // canvas w, h; path tracer w, h
  test: vec4f,    // checks against an independent Monte Carlo (notebook L16-L17, sphere_mc.py / sphere_bw.py): x 1 = an
                  // analytic sphere (radius 0.7, centre 0.75 up); y 1 = ratio-tracked sun all the way; z 1 = two HG lobes
                  // only; w 1 = exact sphere density and transmittance, no sky
  view: vec4f,    // x: exposure the view applies before its tone curve (xs=; the fit measures at a tenth so nothing clips);
                  // y 1 = no sky light on escaped paths (nosky=; implied by exact=); z 1 = raw (the view writes linear
                  // cloud radiance and opacity, no backdrop, no tone: lab.modelImage); w = liquid-water profile z0 m (lwc=, 0 off)
  spheres: array<vec4f, ${MAX_SPHERES}>,
}
@group(0) @binding(0) var<uniform> U: Lab;
@group(0) @binding(1) var atlasT: texture_3d<f32>;
@group(0) @binding(2) var detailT: texture_3d<f32>;
@group(0) @binding(3) var linC: sampler;
@group(0) @binding(4) var linR: sampler;
@group(0) @binding(7) var baseT: texture_3d<f32>;
const PI: f32 = 3.14159265;
const TILT = mat3x3f(vec3f(0.6667, 0.6667, 0.3333), vec3f(-0.6667, 0.3333, 0.6667), vec3f(0.3333, -0.6667, 0.6667));
fn sat(x: f32) -> f32 { return clamp(x, 0.0, 1.0); }
fn luma(c: vec3f) -> f32 { return dot(c, vec3f(0.2126, 0.7152, 0.0722)); }

// ---- the sky the cloud sits in (the lab's own: an analytic clear sky and a sun reddened by its path) ----
fn sunE() -> vec3f {
  let m = 1.0 / max(U.sun.y + 0.06, 0.03);
  return vec3f(20.0) * exp(-vec3f(0.05, 0.105, 0.24) * m) * smoothstep(-0.06, 0.02, U.sun.y);
}
fn skyL(d: vec3f) -> vec3f {
  let day = smoothstep(-0.12, 0.25, U.sun.y);
  if (d.y < 0.0) { return mix(vec3f(0.035, 0.04, 0.045), vec3f(0.11, 0.12, 0.10), day) * (1.0 + 0.6 * luma(sunE()) / 20.0); }
  let t = pow(1.0 - d.y, 3.0);
  let zen = mix(vec3f(0.02, 0.035, 0.09), vec3f(0.16, 0.36, 0.9), day);
  let hor = mix(vec3f(0.5, 0.28, 0.16), vec3f(0.8, 0.9, 1.05), smoothstep(0.0, 0.5, U.sun.y)) * mix(0.25, 1.0, day);
  let c = dot(d, U.sun.xyz);
  let glow = sunE() * (0.012 * pow(max(c, 0.0), 6.0) + 0.08 * pow(max(c, 0.0), 180.0));
  return mix(zen, hor, t) + glow;
}

// ---- the cloud ----
/** 1 while the eye's ray is being followed (the section cuts the cloud away), 0 while light is (it does not: a cut
 *  is a way of looking, and the sun must still be shadowed by the half that is not drawn). */
var<private> gCut: f32 = 1.0;
fn inBox(p: vec3f) -> bool { return abs(p.x) < 1.0 && abs(p.z) < 1.0 && p.y > 0.0 && p.y < U.p1.y && (p.x < U.p0.y || gCut < 0.5); }
/** The baked volume at p (column radii): distance outside the surface, sky visibility up, down. */
fn voxel(p: vec3f) -> vec4f {
  if (U.test.x > 0.5) { return vec4f(length(p - vec3f(0.0, 0.75, 0.0)) - 0.7, 1.0, 1.0, 0.0); }
  let box = U.p1.y;
  let e = vec3f(abs(p.x) - 1.0, max(-p.y, p.y - box), abs(p.z) - 1.0);
  let outside = length(max(e, vec3f(0.0)));
  let lim = vec3f(0.5 / ${VOX}.0);
  let u = clamp(vec3f(p.x * 0.5 + 0.5, p.y / box, p.z * 0.5 + 0.5), lim, 1.0 - lim);
  let v = specDecode(textureSampleLevel(atlasT, linC, specUvw(u, U.p1.x, U.p1.z), 0.0));
  if (outside > 0.0) { return vec4f(max(v.r, 0.0) + outside, 1.0, 1.0, 0.0); }
  return v;
}
fn gate(s: f32, lim: f32, spacing: f32) -> f32 { return (1.0 - smoothstep(0.8, 1.1, s / lim)) * (1.0 - smoothstep(0.22, 0.45, spacing / s)); }
/** Distance outside the surface in metres, with the octaves the voxels are too coarse for (from stage 4 on). */
fn surface(Dr: f32, p: vec3f, spacing: f32) -> f32 {
  let R = U.p2.x;
  var D = Dr * R;
  if (U.p0.x < 3.5 || D > 700.0) { return D; }
  let reach = U.p0.z; let lim = 0.22 * R;
  let nb = textureSampleLevel(baseT, linR, TILT * (p * R) / 6000.0, 0.0);
  // (As the march takes them on a modelled cloud: only the fine octaves, as billows on the baked lobes.)
  let pd = TILT * (p * R) / 400.0 + (vec3f(nb.b, nb.g, nb.a) - vec3f(0.5, 0.42, 0.42)) * 0.18;
  let dn = textureSampleLevel(detailT, linR, pd, 0.0);
  D = billow(D, dn.r, 200.0, reach * 1.8, gate(200.0, lim, spacing));
  D = billow(D, dn.g, 100.0, reach * 2.0, gate(100.0, lim, spacing));
  D = billow(D, dn.b, 50.0, reach * 2.0, gate(50.0, lim, spacing));
  if (spacing < 11.0) {
    let d2 = textureSampleLevel(detailT, linR, pd * 4.3 + 0.37, 0.0);
    D = billow(D, d2.g, 23.3, reach * 1.6, gate(23.3, lim, spacing));
    D = billow(D, d2.b, 11.6, reach * 1.45, gate(11.6, lim, spacing));
  }
  return max(D, (0.03 - p.y) * R);
}
/** Extinction with height z (m) above the base, relative to the core value: as production's lwc() (index.js): the
 *  old 0.75..1 ramp, or with lwc= z0 the adiabatic (z / z0)^(2/3) in [0.4, 3]. */
fn lwcK(z: f32) -> f32 {
  if (U.view.w <= 0.0) { return mix(0.75, 1.0, smoothstep(0.0, 250.0, z)); }
  return clamp(pow(max(z, 0.0) / U.view.w, 0.6667), 0.4, 3.0);
}
/** Density 0..1 (x) and the distance in metres (y) at p; spacing: the sample spacing in metres. */
fn dens(p: vec3f, spacing: f32) -> vec2f {
  if (!inBox(p)) { return vec2f(0.0, 100.0); }
  if (U.test.w > 0.5) { let D0 = (length(p - vec3f(0.0, 0.75, 0.0)) - 0.7) * U.p2.x; return vec2f(select(0.0, 1.0, D0 < 0.0), D0); }
  let v = voxel(p);
  let D = surface(v.x, p, spacing);
  if (D >= 0.0) { return vec2f(0.0, D); }
  let up = p.y / U.p2.y;
  let ramp = max(4.0 + 12.0 * (1.0 - smoothstep(0.02, 0.2, up)), spacing * 0.5);
  return vec2f(sat(-D / ramp) * lwcK(p.y * U.p2.x), D);
}
fn hgP(c: f32, g: f32) -> f32 { return (1.0 - g * g) / (4.0 * PI * pow(1.0 + g * g - 2.0 * g * c, 1.5)); }
/** Water droplets, 12 um: the HG + Draine fit of Jendersie and d'Eon (2023). gH: the forward lobe's g. */
fn phaseCloud(c: f32, gH: f32) -> f32 {
  let gD = 0.5669; let al = 23.38; let wD = 0.4874;
  let dr = hgP(c, gD) * (1.0 + al * c * c) / (1.0 + al * (1.0 + 2.0 * gD * gD) / 3.0);
  return mix(hgP(c, gH), dr, wD);
}
fn boxHit(o: vec3f, d: vec3f) -> vec2f {
  let lo = vec3f(-1.0, 0.0, -1.0); let hi = vec3f(min(1.0, U.p0.y), U.p1.y, 1.0);
  let inv = 1.0 / d;
  let a = (lo - o) * inv; let b = (hi - o) * inv;
  let tn = max(max(min(a.x, b.x), min(a.y, b.y)), min(a.z, b.z));
  let tf = min(min(max(a.x, b.x), max(a.y, b.y)), max(a.z, b.z));
  return vec2f(max(tn, 0.0), tf);
}
fn rayOf(px: vec2f, res: vec2f) -> vec3f {
  let ndc = vec2f(px.x / res.x * 2.0 - 1.0, 1.0 - px.y / res.y * 2.0);
  return normalize(U.fwd.xyz + U.right.xyz * (ndc.x * U.eye.w * U.right.w) + U.up.xyz * (ndc.y * U.eye.w));
}
fn pcg(v: u32) -> u32 { let s = v * 747796405u + 2891336453u; let w = ((s >> ((s >> 28u) + 4u)) ^ s) * 277803737u; return (w >> 22u) ^ w; }
`;

// The sun's optical depth through the cloud, for every voxel of the specimen in view: the shadow volume. The path
// tracer's next-event estimate reads it (one look-up a bounce), and stage 5 shows it.
const SHADOW_CS = COMMON + /* wgsl */`
@group(0) @binding(5) var outT: texture_storage_3d<rgba16float, write>;
@compute @workgroup_size(4, 4, 4) fn cs(@builtin(global_invocation_id) id: vec3u) {
  if (any(id >= vec3u(${VOX}u))) { return; }
  let u = (vec3f(id) + 0.5) / ${VOX}.0;
  gCut = 0.0;
  let p = vec3f(u.x * 2.0 - 1.0, u.y * U.p1.y, u.z * 2.0 - 1.0);
  var tau = 0.0; var t = 0.0; var dt = 0.012;
  for (var s = 0; s < 72; s++) {
    let q = p + U.sun.xyz * (t + 0.5 * dt);
    tau += dens(q, dt * U.p2.x).x * dt;
    t += dt; dt = min(dt * 1.04, 0.06);
  }
  textureStore(outT, id, vec4f(tau * U.sun.w, 0.0, 0.0, 1.0));   // (gCut: see SHADOW_CS's head)
}`;

const SHADOW_LOOKUP = /* wgsl */`
@group(0) @binding(5) var shadowT: texture_3d<f32>;
fn shadowTau(p: vec3f) -> f32 {
  return textureSampleLevel(shadowT, linC, vec3f(p.x * 0.5 + 0.5, p.y / U.p1.y, p.z * 0.5 + 0.5), 0.0).r;
}`;

// The reference: volumetric path tracing. Free paths by delta tracking against the density's majorant (empty space
// stepped over by the distance field), the sun by next-event estimation through the shadow volume, directions from
// the phase function's two lobes with the exact phase as the weight, no cap on the orders of scattering short of
// events= collisions a path (600; real and null). A path cut there contributes nothing more, so the reference loses
// the light of the very deepest orders: raise events= for stills. One path a pixel a frame, averaged while still.
const PT_FS = COMMON + SHADOW_LOOKUP + /* wgsl */`
@group(0) @binding(6) var prevT: texture_2d<f32>;
var<private> seed: u32;
// A PCG stream: the state advances by the LCG and the output is its permutation. (It was the hash iterated on its
// own output, which falls into short cycles and correlated the random walks: half the light in a thick cloud
// went missing, L16.)
fn rnd() -> f32 {
  seed = seed * 747796405u + 2891336453u;
  let w = ((seed >> ((seed >> 28u) + 4u)) ^ seed) * 277803737u;
  return f32(((w >> 22u) ^ w) >> 8u) / 16777216.0;
}
fn sampleHG(g: f32, u: f32) -> f32 { let s = (1.0 - g * g) / (1.0 - g + 2.0 * g * u); return clamp((1.0 + g * g - s * s) / (2.0 * g), -1.0, 1.0); }
fn turn(d: vec3f, c: f32, phi: f32) -> vec3f {
  let s = sqrt(max(1.0 - c * c, 0.0));
  let a = select(vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), abs(d.x) > 0.9);
  let t = normalize(cross(a, d)); let b = cross(d, t);
  return normalize(d * c + (t * cos(phi) + b * sin(phi)) * s);
}
/** Transmittance toward the sun for next-event estimation: unbiased ratio tracking through the full density over
 *  the first tenth of a column radius (where the light that reaches a lit face is decided, and where a voxel volume
 *  would blur it), then the shadow volume from there on. */
fn nee(p0: vec3f) -> f32 {
  if (U.test.w > 0.5) { let c = p0 - vec3f(0.0, 0.75, 0.0); let pd = dot(c, U.sun.xyz); let ex = -pd + sqrt(max(pd * pd - dot(c, c) + 0.49, 0.0)); return exp(-U.sun.w * ex); }
  let sig = U.sun.w; var T = 1.0; var t = 0.0; let tmax = select(0.1, 10.0, U.test.y > 0.5);
  for (var k = 0; k < select(64, 4096, U.test.y > 0.5); k++) {
    t += -log(1.0 - rnd()) / sig;
    if (t >= tmax) { break; }
    let q = p0 + U.sun.xyz * t;
    if (!inBox(q)) { return T; }
    T *= 1.0 - dens(q, 2.0).x;
    if (T < 1e-3) { return 0.0; }
  }
  let q = p0 + U.sun.xyz * tmax;
  if (!inBox(q)) { return T; }
  return T * exp(-shadowTau(q));
}
@fragment fn fs(i: FsOut) -> @location(0) vec4f {
  let px = floor(i.pos.xy);
  seed = pcg(u32(px.x) + pcg(u32(px.y) + pcg(u32(U.p1.w))));
  var d = rayOf(px + vec2f(rnd(), rnd()), U.res.zw);
  var pos = U.eye.xyz;
  let h = boxHit(pos, d);
  var L = vec3f(0.0); var thr = vec3f(1.0); var scattered = false; var alive = h.y > h.x;
  if (alive) { pos += d * (h.x + 1e-4); }
  let sig = U.sun.w; let gH = 0.99045; let gD = 0.5669; let wD = 0.4874;
  let margin = U.p0.z * 800.0 / U.p2.x + 0.02;
  let E = sunE();
  for (var k = 0; k < i32(U.up.w) && alive; k++) {
    if (!inBox(pos)) { break; }
    let v = voxel(pos);
    if (v.x > margin + 0.02) { pos += d * (v.x - margin); continue; }
    pos += d * (-log(1.0 - rnd()) / sig);
    if (!inBox(pos)) { break; }
    if (rnd() >= dens(pos, 2.0).x) { continue; }
    scattered = true;
    let cs0 = dot(d, U.sun.xyz);
    L += thr * E * select(phaseCloud(cs0, gH), mix(hgP(cs0, gH), hgP(cs0, gD), wD), U.test.z > 0.5) * nee(pos);
    // A direction from one of two HG lobes; the weight is the true phase over the mixture it was drawn from.
    let lobe = select(gH, gD, rnd() < wD);
    let c = sampleHG(lobe, rnd());
    if (U.test.z < 0.5) { thr *= phaseCloud(c, gH) / mix(hgP(c, gH), hgP(c, gD), wD); }
    d = turn(d, c, rnd() * 2.0 * PI);
  }
  if (!inBox(pos) || !alive) { L += thr * select(vec3f(0.0), skyL(d), scattered && U.test.w < 0.5 && U.view.y < 0.5); }
  let a = select(0.0, 1.0, scattered);
  let n = U.p2.z;
  let prev = textureLoad(prevT, vec2i(px), 0);
  // (No clamp. It was 60: with a forward lobe of g 0.99 the sun's estimate at a vertex whose path heads sunward is
  // ~15000, rare and a third of a thick cloud's light; clamped, a front-lit cloud came out 0.30 of the sun where the
  // Monte Carlo says 0.44, L17. The fireflies average out; references need their frames.)
  return mix(prev, vec4f(min(L, vec3f(1e7)), a), 1.0 / (n + 1.0));
}`;

const VIEW_FS = COMMON + SHADOW_LOOKUP + /* wgsl */`
@group(0) @binding(6) var ptT: texture_2d<f32>;
fn tone(c: vec3f) -> vec3f { let x = c * 0.55 * U.view.x; let y = x * (1.0 + x / 16.0) / (1.0 + x); return pow(y, vec3f(1.0 / 2.2)); }
fn ramp3(t: f32) -> vec3f {   // dark blue through amber to white: the section's scalar fields
  let a = vec3f(0.03, 0.05, 0.12); let b = vec3f(0.85, 0.42, 0.12); let c = vec3f(1.0, 0.97, 0.9);
  return mix(mix(a, b, smoothstep(0.0, 0.55, t)), c, smoothstep(0.5, 1.0, t));
}
fn backdrop(d: vec3f, stage: f32) -> vec3f {
  if (stage > 7.5) { let c = dot(d, U.sun.xyz); return skyL(d) + sunE() * 40.0 * smoothstep(0.99996, 0.99999, c); }
  return mix(vec3f(0.035, 0.04, 0.05), vec3f(0.10, 0.115, 0.14), sat(d.y * 0.7 + 0.45));
}
/** Optical depth toward the sun as the production march takes it: eight samples, each step longer than the last. */
fn sunTau(p: vec3f) -> f32 {
  var tau = 0.0; var t = 0.0;
  // Billow scale first, as the production march: 5, 10, 20, 40 m through the full detail.
  var dsf = 5.0 / U.p2.x;
  for (var k = 0; k < 4; k++) { tau += dens(p + U.sun.xyz * (t + 0.5 * dsf), dsf * U.p2.x).x * dsf; t += dsf; dsf *= 2.0; }
  var ds = 40.0 / U.p2.x;
  for (var k = 0; k < 8; k++) { tau += dens(p + U.sun.xyz * (t + 0.5 * ds), max(ds * U.p2.x, 120.0)).x * ds; t += ds; ds *= 1.75; }
  return tau * U.sun.w + shadowTau(p + U.sun.xyz * t);
}
/** The sky's mean radiance over the hemisphere about n (four looks at 45 degrees and one along n). */
fn skyMean(n: vec3f) -> vec3f {
  let t = normalize(cross(n, select(vec3f(1.0, 0.0, 0.0), vec3f(0.0, 0.0, 1.0), abs(n.x) > 0.9))); let b = cross(n, t);
  return (skyL(n) + skyL(normalize(n + t)) + skyL(normalize(n - t)) + skyL(normalize(n + b)) + skyL(normalize(n - b))) * 0.2;
}
/** The outward normal of the baked surface near p (central differences on the distance volume, a voxel apart). */
fn nrmAt(p: vec3f) -> vec3f {
  let e = 1.5 / ${VOX}.0 * 2.0;
  return normalize(vec3f(voxel(p + vec3f(e, 0.0, 0.0)).x - voxel(p - vec3f(e, 0.0, 0.0)).x, voxel(p + vec3f(0.0, e, 0.0)).x - voxel(p - vec3f(0.0, e, 0.0)).x, voxel(p + vec3f(0.0, 0.0, e)).x - voxel(p - vec3f(0.0, 0.0, e)).x) + vec3f(0.0, 1e-5, 0.0));
}
/** Optical depth from p along d (away from the eye) to where the ray leaves the cloud (cut at 20 free paths). */
fn tauAlong(p: vec3f, d: vec3f) -> f32 {
  var tau = 0.0; var t = 0.0; var ds = 0.4 / U.sun.w;
  for (var k = 0; k < 24; k++) {
    let q = p + d * (t + 0.5 * ds);
    if (!inBox(q) || tau > 20.0) { break; }
    tau += dens(q, ds * U.p2.x).x * ds * U.sun.w; t += ds; ds *= 1.3;
  }
  return tau;
}
/** One term of the source function, unweighted (the fit to the path tracer, labfit.py, sets the weights):
 *  0 first scattering; 1-4 the later orders as octaves (Wrenninge et al. 2013), each slower through the cloud and
 *  broader in angle, scaled by the baked openness; 5 the sky from above, 6 the ground from below, through the baked
 *  visibility. 99: nothing (the backdrop through the cloud, for the fit). */
fn term(k: i32, p: vec3f, d: vec3f, tau: f32) -> vec3f {
  let c = dot(d, U.sun.xyz); let E = sunE(); let v = voxel(p); let o = 0.4 + 0.6 * v.g;
  switch k {
    case 0: { return E * phaseCloud(c, 0.95) * exp(-tau); }
    case 1: { return E * o * exp(-tau) / (4.0 * PI); }
    case 2: { return E * o * hgP(c, 0.5) * exp(-0.3 * tau); }
    case 3: { return E * o * exp(-0.1 * tau) / (4.0 * PI); }
    case 4: { return E * o * exp(-0.03 * tau) / (4.0 * PI); }
    case 7: { return E * exp(-tau) / (4.0 * PI); }
    case 8: { return E * hgP(c, 0.5) * exp(-0.3 * tau); }
    // 9, 10: the surface's own orientation to the sun (the baked field's gradient): light diffusing out of a lit face
    // is brighter the more squarely the face meets the sun (Lommel-Seeliger, Bouthors et al. 2008's low orders).
    case 9: { return E * sat(dot(nrmAt(p), U.sun.xyz)) * exp(-0.1 * tau) / PI; }
    case 10: { let n = nrmAt(p); let m0 = sat(dot(n, U.sun.xyz)); let m = sat(-dot(n, d)); return E * m0 / (m0 + m + 0.05) * exp(-0.1 * tau) / PI; }
    // 11, 12 (F05): a sun-facing face's diffuse light, slower through the cloud (the droplets' forward lobe lets the
    // sun's light in far deeper than its optical depth says), and an isotropic octave between 1 and 2.
    case 11: { return E * sat(dot(nrmAt(p), U.sun.xyz)) * exp(-0.03 * tau) / PI; }
    case 12: { return E * o * exp(-0.3 * tau) / (4.0 * PI); }
    // 13-16 (R01): the forward-scattered rim of a backlit cloud. The path tracer's backlit cloud has a bright edge
    // that terms 1-12 do not make (N03). Light the forward lobe carries through a thin part: a narrower lobe (g 0.8)
    // through the optical depth toward the sun at two rates, and through the optical depth behind p along the view
    // ray (to where the ray leaves the cloud: thin near the silhouette), which the sun's direction only approximates.
    case 13: { return E * hgP(c, 0.8) * exp(-0.3 * tau); }
    case 14: { return E * hgP(c, 0.8) * exp(-tau); }
    case 15: { return E * hgP(c, 0.8) * exp(-tauAlong(p, d)); }
    case 16: { return E * o * hgP(c, 0.8) * exp(-0.1 * tau); }
    // 17, 18 (R01): the slow octaves scaled by the cloud's optical size tR = sigma R: a small cloud loses its deep light
    // out of its sides (humilis over-lit 1.6x, N02).
    case 17: { let tR = U.sun.w; return E * o * exp(-0.03 * tau) / (4.0 * PI) * tR / (tR + 30.0); }
    case 18: { let tR = U.sun.w; return E * o * hgP(c, 0.5) * exp(-0.3 * tau) * tR / (tR + 30.0); }
    // 19-20 (R03): the rim's lobe, broader and narrower than 15's, for views 5-10 degrees off the sun; 21-22: slower
    // diffuse light, for the backlit tower whose body the fit left at half the reference (R01 hb).
    case 19: { return E * hgP(c, 0.6) * exp(-tauAlong(p, d)); }
    case 20: { return E * hgP(c, 0.9) * exp(-tauAlong(p, d)); }
    case 21: { return E * o * exp(-0.01 * tau) / (4.0 * PI); }
    case 22: { return E * exp(-0.03 * tau) / (4.0 * PI); }
    case 5: { return skyMean(vec3f(0.0, 1.0, 0.0)) * v.g; }
    case 6: { return skyMean(vec3f(0.0, -1.0, 0.0)) * v.b; }
    default: { return vec3f(0.0); }
  }
}
/** The source function at p for a ray along d: what stage shows which terms. */
fn source(p: vec3f, d: vec3f, stage: f32) -> vec3f {
  gCut = 0.0;
  let tau = sunTau(p);
  gCut = 1.0;
  if (stage < 5.5 && stage > 4.5) { return vec3f(exp(-tau)) * 0.35; }
  if (U.fwd.w > 0.5) { return term(i32(U.fwd.w) - 1, p, d, tau); }
  var S = term(0, p, d, tau);
  if (stage > 6.5 || stage < 4.5) {
    // The orders after the first and the sky and ground, with the weights fitted to the path tracer (MS_FIT).
    for (var k = 1; k < 11; k++) { S += MS_FIT[k - 1] * term(k, p, d, tau); }
    // R01: the forward rim, and the terms scaled by the cloud's optical size.
    let g = sizeG(U.sun.w);
    S += MS_FIT[10] * term(15, p, d, tau) + g * (MS_FIT[11] * term(4, p, d, tau) + MS_FIT[12] * term(9, p, d, tau) + MS_FIT[13] * (term(5, p, d, tau) + term(6, p, d, tau)));
  }
  return S;
}
fn sectionColor(p: vec3f, d: vec3f, stage: f32) -> vec4f {
  let v = voxel(p);
  if (stage < 2.5) {
    if (v.x > 0.0) { return vec4f(0.0); }
    let band = 0.5 + 0.5 * cos(v.x * 120.0);
    return vec4f(mix(vec3f(0.10, 0.16, 0.30), vec3f(0.95, 0.6, 0.25), sat(-v.x * 3.0)) * (0.75 + 0.25 * band), 1.0);
  }
  let de = dens(p, 3.0);
  if (de.x <= 0.0) { return vec4f(0.0); }
  // Density stages: the skin, by depth under the surface (the first 150 m, where the voxels' shape and the erosion are)
  if (stage < 4.5) { return vec4f(ramp3(sat(-de.y / 150.0)) * (0.55 + 0.45 * de.x), 1.0); }
  if (stage < 5.5) { gCut = 0.0; let tr = exp(-sunTau(p)); gCut = 1.0; return vec4f(ramp3(tr), 1.0); }
  return vec4f(tone(source(p, d, stage)), 1.0);
}
@fragment fn fs(i: FsOut) -> @location(0) vec4f {
  let stage = U.p0.x;
  let px = i.pos.xy;
  if (px.x > U.res.x * (1.0 - U.p0.w) && U.view.z < 0.5) {
    // The path-traced side: the running mean, over the same backdrop.
    let uv = px / U.res.xy;
    let pd = vec2f(textureDimensions(ptT)); let pt = textureLoad(ptT, vec2i(min(uv * pd, pd - 1.0)), 0);   // (f32: a running mean over a thousand frames loses its small increments in f16)
    let d0 = rayOf(px, U.res.xy);
    return vec4f(tone(pt.rgb + backdrop(d0, 8.0) * (1.0 - pt.a)), 1.0);
  }
  let d = rayOf(px, U.res.xy);
  let o = U.eye.xyz;
  var col = backdrop(d, stage);
  let R = U.p2.x;
  if (stage < 1.5) {
    // The skeleton: the plume model's bubbles, as they are.
    var tb = 1e9; var nb = vec3f(0.0);
    let n = i32(U.p2.w);
    for (var k = 0; k < n; k++) {
      let s = U.spheres[k]; let oc = o - s.xyz; let b = dot(oc, d); let c = dot(oc, oc) - s.w * s.w; let h = b * b - c;
      if (h > 0.0) { let t = -b - sqrt(h); if (t > 0.0 && t < tb) { tb = t; nb = normalize(o + d * t - s.xyz); } }
    }
    if (tb < 1e8) { col = vec3f(0.78, 0.8, 0.84) * (0.18 + 0.75 * max(dot(nb, U.sun.xyz), 0.0)) + vec3f(0.05, 0.07, 0.11) * (0.5 + 0.5 * nb.y); }
    return vec4f(pow(col, vec3f(1.0 / 2.2)), 1.0);
  }
  let h = boxHit(o, d);
  if (U.view.z > 0.5 && h.y <= h.x) { return vec4f(0.0); }
  if (h.y <= h.x) { return vec4f(select(pow(col, vec3f(1.0 / 2.2)), tone(col), stage > 7.5), 1.0); }
  // The section's face, where the ray comes in through the cutting plane.
  let pin = o + d * (h.x + 1e-4);
  if (U.p0.y < 0.999 && abs(pin.x - U.p0.y) < 2e-3 && d.x < 0.0) {
    let sc = sectionColor(pin, d, stage);
    if (sc.a > 0.0) { return vec4f(sc.rgb, 1.0); }
  }
  if (stage < 2.5) {
    // The distance field's zero surface, sphere traced.
    var t = h.x + 1e-4; var hit = false;
    for (var k = 0; k < 160; k++) { let v = voxel(o + d * t).x; if (v < 0.002) { hit = true; break; } t += max(v * 0.8, 0.003); if (t > h.y) { break; } }
    if (hit) {
      let p = o + d * t; let e = 0.012;
      let nrm = normalize(vec3f(voxel(p + vec3f(e, 0.0, 0.0)).x - voxel(p - vec3f(e, 0.0, 0.0)).x, voxel(p + vec3f(0.0, e, 0.0)).x - voxel(p - vec3f(0.0, e, 0.0)).x, voxel(p + vec3f(0.0, 0.0, e)).x - voxel(p - vec3f(0.0, 0.0, e)).x));
      let vis = voxel(p - nrm * 0.02).g;
      col = vec3f(0.8, 0.82, 0.86) * (0.12 + 0.7 * max(dot(nrm, U.sun.xyz), 0.0)) + vec3f(0.08, 0.11, 0.17) * (0.4 + 0.6 * nrm.y) * (0.4 + 0.6 * vis);
    }
    return vec4f(pow(col, vec3f(1.0 / 2.2)), 1.0);
  }
  // The volume. Steps a pixel and a half long near the surface, striding the clear air by the field's distance.
  let jit = fract(52.9829189 * fract(0.06711056 * px.x + 0.00583715 * px.y) + U.p1.w * 0.61803);
  let foot = 1.5 * 2.0 * U.eye.w / U.res.y;
  var t = h.x + 1e-4; var T = 1.0; var Lc = vec3f(0.0);
  var first = true; var tPrev = t;
  for (var k = 0; k < 480; k++) {
    if (t >= h.y || T < 0.004) { break; }
    let dtM = max(t * foot * R, 2.0);
    var p = o + d * t;
    var de = dens(p, dtM);
    if (de.x <= 0.0) { tPrev = t; t += max(dtM * 2.0, de.y / 1.3) / R; first = true; continue; }
    if (first) {
      // Entered in the last stride: find where (the stride can land two footprints deep, and a lit face's light is
      // decided in its first few metres), then start a jittered fraction of a step in.
      var ta = tPrev; var tb = t;
      for (var b = 0; b < 6; b++) { let tm = 0.5 * (ta + tb); if (dens(o + d * tm, dtM).x > 0.0) { tb = tm; } else { ta = tm; } }
      t = tb + jit * min(dtM, 4.0) / R; p = o + d * t; de = dens(p, dtM);
      if (de.x <= 0.0) { de.x = 1e-3; }
    }
    first = false;
    let sigma = de.x * U.sun.w / R;
    // No step thicker than half an optical depth: the source is taken at the step's start, and a lit face's source
    // falls by e within one optical depth.
    var dt = min(dtM, 0.5 / sigma);
    // Deep inside nothing more is seen: lengthen the step as the transmittance falls.
    dt *= 1.0 + 3.0 * (1.0 - T);
    let Ts = exp(-sigma * dt);
    Lc += T * (1.0 - Ts) * source(p, d, stage);
    T *= Ts;
    t += dt / R;
  }
  if (U.view.z > 0.5) { return vec4f(Lc, 1.0 - select(T, 0.0, T < 0.004)); }
  col = Lc + col * select(T, 0.0, T < 0.004);
  return vec4f(tone(col), 1.0);
}`;

export const WGSL = { "lab.shadow.compute": SHADOW_CS, "lab.pt": FULLSCREEN_VS + PT_FS, "lab.view": FULLSCREEN_VS + VIEW_FS };

async function boot() {
  const canvas = document.getElementById("c"), status = (s) => { document.getElementById("status").textContent = s; };
  const fixed = Q.has("w");
  const size = () => { const dpr = Math.min(devicePixelRatio || 1, 2); canvas.width = fixed ? num("w", 1600) : Math.round(innerWidth * dpr); canvas.height = fixed ? num("h", 1000) : Math.round(innerHeight * dpr); };
  size();
  const gpu = await initGPU(canvas), { device } = gpu;
  status("growing clouds");
  const noise = await createCloudNoise(gpu);
  const spec = await createSpecimens(gpu, noise, { seed: num("seed", 1) });
  const U32 = GPUTextureUsage, SS = GPUShaderStage;
  const shadowT = device.createTexture({ label: "lab shadow volume", format: "rgba16float", dimension: "3d", size: [VOX, VOX, VOX], usage: U32.TEXTURE_BINDING | U32.STORAGE_BINDING });
  const linC = device.createSampler({ minFilter: "linear", magFilter: "linear" });
  const linR = device.createSampler({ minFilter: "linear", magFilter: "linear", mipmapFilter: "linear", addressModeU: "repeat", addressModeV: "repeat", addressModeW: "repeat" });
  const UF = new Float32Array(11 * 4 + MAX_SPHERES * 4);
  const ubuf = device.createBuffer({ size: UF.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const shared = (vis) => [
    { binding: 0, visibility: vis, buffer: {} }, { binding: 1, visibility: vis, texture: { viewDimension: "3d" } }, { binding: 2, visibility: vis, texture: { viewDimension: "3d" } },
    { binding: 3, visibility: vis, sampler: {} }, { binding: 4, visibility: vis, sampler: {} }, { binding: 7, visibility: vis, texture: { viewDimension: "3d" } }];
  const lCompute = device.createBindGroupLayout({ entries: [...shared(SS.COMPUTE), { binding: 5, visibility: SS.COMPUTE, storageTexture: { format: "rgba16float", viewDimension: "3d" } }] });
  const lDraw = device.createBindGroupLayout({ entries: [...shared(SS.FRAGMENT), { binding: 5, visibility: SS.FRAGMENT, texture: { viewDimension: "3d" } }, { binding: 6, visibility: SS.FRAGMENT, texture: { sampleType: "unfilterable-float" } }] });
  const pShadow = device.createComputePipeline({ label: "lab shadow", layout: device.createPipelineLayout({ bindGroupLayouts: [lCompute] }), compute: { module: await shader(gpu, "lab shadow", SHADOW_CS), entryPoint: "cs" } });
  const draw = async (label, code, format) => { const module = await shader(gpu, label, FULLSCREEN_VS + code); return device.createRenderPipeline({ label, layout: device.createPipelineLayout({ bindGroupLayouts: [lDraw] }), vertex: { module, entryPoint: "vsFull" }, fragment: { module, entryPoint: "fs", targets: [{ format }] } }); };
  const pPT = await draw("lab path tracer", PT_FS, "rgba32float"), pView = await draw("lab view", VIEW_FS, gpu.format);
  const pRaw = await draw("lab view raw", VIEW_FS, "rgba32float");
  let rawMode = 0;
  const base = [{ binding: 0, resource: { buffer: ubuf } }, { binding: 1, resource: spec.view }, { binding: 2, resource: noise.detail.createView() }, { binding: 3, resource: linC }, { binding: 4, resource: linR }, { binding: 7, resource: noise.base.createView() }];
  const gShadow = device.createBindGroup({ layout: lCompute, entries: [...base, { binding: 5, resource: shadowT.createView() }] });
  let acc = [], gPT = [], gView = [], ptW = 0, ptH = 0;
  function targets() {
    for (const t of acc) t.destroy();
    ptW = Math.ceil(canvas.width / 2); ptH = Math.ceil(canvas.height / 2);
    acc = [0, 1].map((k) => device.createTexture({ label: "lab accumulation " + k, format: "rgba32float", size: [ptW, ptH], usage: U32.RENDER_ATTACHMENT | U32.TEXTURE_BINDING | U32.COPY_SRC }));
    const g = (k) => device.createBindGroup({ layout: lDraw, entries: [...base, { binding: 5, resource: shadowT.createView() }, { binding: 6, resource: acc[k].createView() }] });
    gPT = [g(1), g(0)]; gView = [g(0), g(1)];   // gPT[k] reads the other texture while writing acc[k]
  }
  targets();

  // ---- state ----
  const S = {
    kind: num("kind", 6), stage: num("stage", 8), section: num("section", 1), reach: num("reach", 0.28), split: num("split", 0), el: num("el", 24), az: num("az", 130), size: num("size", 0),
    term: num("term", 0), sphere: num("sphere", 0), fullnee: num("fullnee", 0), hgonly: num("hgonly", 0), exact: num("exact", 0), xs: num("xs", 1), nosky: num("nosky", 0), lwc: num("lwc", 0), oaz: num("oaz", 35), oel: num("oel", 8), dist: num("dist", 0), fov: num("fov", 21), events: num("events", 600), mode: "orbit", fly: null,
  };
  const DEFAULT_SIZE = { humilis: 450, mediocris: 800, congestus: 1500, tower: 2300 };
  let key = "", shadowKey = "", ptFrames = 0, flip = 0, frame = 0;
  const sp = () => spec.specimens[S.kind];
  const radius = () => S.size || DEFAULT_SIZE[sp().kind];

  function camera() {
    const s = sp(), c = [0, s.box * 0.42, 0];
    if (S.fly) { const { pos, yaw, pitch } = S.fly; return { eye: pos, fwd: [Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch)] }; }
    const dist = S.dist || (1.9 + s.box * 1.15), a = S.oaz * RAD, e = S.oel * RAD;
    const eye = [c[0] + dist * Math.sin(a) * Math.cos(e), c[1] + dist * Math.sin(e), c[2] - dist * Math.cos(a) * Math.cos(e)];
    const f = [c[0] - eye[0], c[1] - eye[1], c[2] - eye[2]], l = Math.hypot(...f);
    return { eye, fwd: f.map((x) => x / l) };
  }
  function uniforms() {
    const { eye, fwd } = camera(), s = sp();
    let r = [-fwd[2], 0, fwd[0]]; const rl = Math.hypot(...r) || 1; r = r.map((x) => x / rl);
    const up = [r[1] * fwd[2] - r[2] * fwd[1], r[2] * fwd[0] - r[0] * fwd[2], r[0] * fwd[1] - r[1] * fwd[0]];
    const el = S.el * RAD, az = S.az * RAD, sun = [Math.sin(az) * Math.cos(el), Math.sin(el), -Math.cos(az) * Math.cos(el)];
    const R = radius();
    UF.set([...eye, Math.tan(S.fov * RAD)], 0); UF.set([...r, canvas.width / canvas.height], 4); UF.set([...up, S.events], 8); UF.set([...fwd, S.term], 12);
    UF.set([...sun, 0.05 * R], 16);
    UF.set([S.stage, S.section >= 0.999 ? 2 : S.section, S.reach, S.split], 20);
    UF.set([S.kind, s.box, spec.count, frame], 24);
    UF.set([R, s.H, ptFrames, s.spheres.length], 28);
    UF.set([canvas.width, canvas.height, ptW, ptH], 32);
    UF.set([S.sphere, S.fullnee, S.hgonly, S.exact], 36);
    UF.set([S.xs, S.nosky, rawMode, S.lwc], 40);
    s.spheres.forEach((b, k) => UF.set(b, 44 + k * 4));
    device.queue.writeBuffer(ubuf, 0, UF);
    return { eye, fwd, sun };
  }
  function render() {
    const u = uniforms();
    const k = JSON.stringify([S.term, S.kind, S.stage, S.section, S.reach, S.el, S.az, S.size, S.lwc, canvas.width, canvas.height, u.eye, u.fwd]);
    const sk = JSON.stringify([S.kind, S.section, S.reach, S.el, S.az, S.size, S.lwc, S.stage >= 3.5]);
    const enc = device.createCommandEncoder();
    if (sk !== shadowKey) {
      shadowKey = sk;
      const cp = enc.beginComputePass(); cp.setPipeline(pShadow); cp.setBindGroup(0, gShadow); cp.dispatchWorkgroups(VOX / 4, VOX / 4, VOX / 4); cp.end();
    }
    if (k !== key) { key = k; ptFrames = 0; uniforms(); }
    if (S.split > 0.002) {
      flip = 1 - flip;
      const pass = enc.beginRenderPass({ colorAttachments: [{ view: acc[flip].createView(), loadOp: "clear", storeOp: "store", clearValue: [0, 0, 0, 0] }] });
      pass.setPipeline(pPT); pass.setBindGroup(0, gPT[flip]); pass.draw(3); pass.end();
      ptFrames++;
    }
    const pass = enc.beginRenderPass({ colorAttachments: [{ view: gpu.context.getCurrentTexture().createView(), loadOp: "clear", storeOp: "store", clearValue: [0, 0, 0, 1] }] });
    pass.setPipeline(pView); pass.setBindGroup(0, gView[flip]); pass.draw(3); pass.end();
    device.queue.submit([enc.finish()]);
    frame++;
    const sl = document.getElementById("split");
    sl.style.display = S.split > 0.002 && S.split < 0.998 ? "block" : "none"; sl.style.left = (1 - S.split) * 100 + "%";
    status(`${sp().kind} ${S.kind}  radius ${radius()} m  ${sp().spheres.length} bubbles  ${VOX}^3 voxels` + (S.split > 0.002 ? `  path traced ${ptFrames} spp` : "") + (gpu.errors.length ? `  ERRORS ${gpu.errors.length}` : ""));
  }

  // ---- transects: density and transmittance along the cloud's x axis, from the baked voxels ----
  const plot = document.getElementById("plot"), ctx = plot.getContext("2d");
  let voxels = null, voxKind = -1;
  const half = (v) => { const ex = (v >> 10) & 31, m = v & 1023; return (v & 0x8000 ? -1 : 1) * (ex === 0 ? m * 2 ** -24 : ex === 31 ? Infinity : (1 + m / 1024) * 2 ** (ex - 15)); };
  async function readVoxels() {
    if (voxKind === S.kind) return;
    const want = S.kind, row = Math.ceil(VOX * 4 / 256) * 256, buf = device.createBuffer({ size: row * VOX * VOX, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    const e = device.createCommandEncoder();
    e.copyTextureToBuffer({ texture: spec.atlas, origin: [(want % TILE_X) * VOX, 0, Math.floor(want / TILE_X) * VOX] }, { buffer: buf, bytesPerRow: row, rowsPerImage: VOX }, [VOX, VOX, VOX]);
    device.queue.submit([e.finish()]);
    await buf.mapAsync(GPUMapMode.READ);
    const d = new Uint8Array(buf.getMappedRange()), out = new Float32Array(VOX * VOX * VOX);
    for (let i = 0; i < out.length; i++) out[i] = decodeD(d[Math.floor(i / VOX) * row + (i % VOX) * 4] / 255);
    buf.unmap(); buf.destroy();
    voxels = out; voxKind = want;
  }
  async function drawPlot() {
    await readVoxels();
    const W = plot.width, H = plot.height, R = radius(), s = sp(), m = { l: 56, r: 18, t: 34, b: 40 };
    const iy = Math.min(VOX - 1, Math.floor(0.38 * s.H / s.box * VOX)), iz = VOX >> 1;
    const dens = [], dist = [];
    for (let x = 0; x < VOX; x++) { const D = voxels[(iz * VOX + iy) * VOX + x] * R; dist.push(D); dens.push(Math.min(1, Math.max(0, -D / 12))); }
    const trans = []; let tau = 0;
    for (let x = 0; x < VOX; x++) { tau += dens[x] * 0.05 * (2 * R / VOX); trans.push(Math.exp(-tau)); }
    ctx.clearRect(0, 0, W, H);
    ctx.font = "20px ui-sans-serif, -apple-system, sans-serif"; ctx.fillStyle = "#8d97a6";
    ctx.fillText(`TRANSECT  y = ${(0.38 * s.H * R).toFixed(0)} m above the base, along x`, m.l, 24);
    const X = (i) => m.l + (W - m.l - m.r) * i / (VOX - 1), Y = (v) => H - m.b - (H - m.t - m.b) * v;
    ctx.strokeStyle = "rgba(255,255,255,.12)"; ctx.lineWidth = 1; ctx.beginPath(); for (const v of [0, 0.5, 1]) { ctx.moveTo(m.l, Y(v)); ctx.lineTo(W - m.r, Y(v)); } ctx.stroke();
    ctx.fillStyle = "#8d97a6"; ctx.font = "18px ui-monospace, monospace";
    for (const v of [0, 0.5, 1]) ctx.fillText(v.toFixed(1), 14, Y(v) + 6);
    ctx.fillText(`${-R} m`, m.l, H - 12); ctx.fillText(`${R} m`, W - m.r - 70, H - 12);
    ctx.beginPath(); ctx.moveTo(X(0), Y(0)); dens.forEach((v, i) => ctx.lineTo(X(i), Y(v))); ctx.lineTo(X(VOX - 1), Y(0)); ctx.closePath(); ctx.fillStyle = "rgba(255,184,107,.28)"; ctx.fill();
    ctx.beginPath(); dens.forEach((v, i) => (i ? ctx.lineTo(X(i), Y(v)) : ctx.moveTo(X(i), Y(v)))); ctx.strokeStyle = "#ffb86b"; ctx.lineWidth = 2; ctx.stroke();
    ctx.beginPath(); trans.forEach((v, i) => (i ? ctx.lineTo(X(i), Y(v)) : ctx.moveTo(X(i), Y(v)))); ctx.strokeStyle = "#7fd4ff"; ctx.stroke();
    ctx.fillStyle = "#ffb86b"; ctx.fillText("density", W - 250, 24); ctx.fillStyle = "#7fd4ff"; ctx.fillText("transmittance", W - 160, 24);
  }

  // ---- controls ----
  const kinds = document.getElementById("kinds"), stages = document.getElementById("stages");
  SPECIMENS.forEach((k, i) => { const b = document.createElement("button"); b.textContent = k.slice(0, 3) + " " + (i - SPECIMENS.indexOf(k) + 1); b.title = k; b.onclick = () => { S.kind = i; S.fly = null; sync(); }; kinds.appendChild(b); });
  STAGES.forEach((n, i) => { const b = document.createElement("button"); b.innerHTML = `<i>0${i + 1}</i>${n}`; b.onclick = () => { S.stage = i + 1; sync(); }; stages.appendChild(b); });
  const bind = (id, k, fmt) => { const el = document.getElementById(id), out = el.nextElementSibling; el.oninput = () => { S[k] = Number(el.value); out.textContent = fmt(S[k]); if (k === "size") drawPlot(); }; return () => { el.value = k === "size" ? radius() : S[k]; out.textContent = fmt(k === "size" ? radius() : S[k]); }; };
  const syncs = [bind("section", "section", (v) => (v >= 0.999 ? "off" : v.toFixed(2))), bind("reach", "reach", (v) => v.toFixed(2)), bind("split-in", "split", (v) => Math.round(v * 100) + "%"), bind("sunEl", "el", (v) => v.toFixed(0) + "°"), bind("sunAz", "az", (v) => v.toFixed(0) + "°"), bind("size", "size", (v) => v + " m")];
  function sync() {
    [...kinds.children].forEach((b, i) => b.classList.toggle("on", i === S.kind)); [...stages.children].forEach((b, i) => b.classList.toggle("on", i + 1 === S.stage));
    [...document.getElementById("modes").children].forEach((b) => b.classList.toggle("on", b.dataset.m === S.mode));
    syncs.forEach((f) => f()); drawPlot();
  }
  document.getElementById("modes").onclick = (e) => {
    const m = e.target.dataset.m; if (!m) return;
    S.mode = m;
    if (m === "fly") { const c = camera(); S.fly = { pos: [...c.eye], yaw: Math.atan2(c.fwd[0], -c.fwd[2]), pitch: Math.asin(c.fwd[1]) }; } else S.fly = null;
    sync();
  };
  let drag = null; const keys = new Set();
  canvas.onpointerdown = (e) => { drag = [e.clientX, e.clientY]; canvas.setPointerCapture(e.pointerId); };
  canvas.onpointerup = () => { drag = null; };
  canvas.onpointermove = (e) => {
    if (!drag) return;
    const dx = e.clientX - drag[0], dy = e.clientY - drag[1]; drag = [e.clientX, e.clientY];
    if (S.mode === "orbit") { S.oaz -= dx * 0.3; S.oel = Math.max(-25, Math.min(85, S.oel + dy * 0.3)); }
    else if (S.mode === "sun") { S.az = (S.az + dx * 0.4 + 360) % 360; S.el = Math.max(-2, Math.min(80, S.el - dy * 0.3)); syncs.forEach((f) => f()); }
    else if (S.fly) { S.fly.yaw += dx * 0.004; S.fly.pitch = Math.max(-1.4, Math.min(1.4, S.fly.pitch - dy * 0.004)); }
  };
  canvas.onwheel = (e) => { e.preventDefault(); const s = sp(); S.dist = Math.max(0.4, (S.dist || (1.9 + s.box * 1.15)) * Math.exp(e.deltaY * 0.001)); };
  addEventListener("keydown", (e) => keys.add(e.key.toLowerCase())); addEventListener("keyup", (e) => keys.delete(e.key.toLowerCase()));
  addEventListener("resize", () => { if (!fixed) { size(); targets(); key = ""; } });
  function fly(dt) {
    if (!S.fly) return;
    const c = camera(), f = c.fwd, r = [-f[2], 0, f[0]], v = (keys.has("shift") ? 1.2 : 0.4) * dt;
    const mv = (d, k) => { S.fly.pos = S.fly.pos.map((x, i) => x + d[i] * k); };
    if (keys.has("w")) mv(f, v); if (keys.has("s")) mv(f, -v); if (keys.has("d")) mv(r, v); if (keys.has("a")) mv(r, -v); if (keys.has("e")) mv([0, 1, 0], v); if (keys.has("q")) mv([0, 1, 0], -v);
  }
  sync();
  let last = performance.now(), running = Q.get("loop") !== "0";
  const tick = (now) => { fly(Math.min(0.1, (now - last) / 1000)); last = now; render(); if (running) requestAnimationFrame(tick); };
  async function readF32(tex, w, h) {
    const bpr = Math.ceil(w * 16 / 256) * 256, buf = device.createBuffer({ size: bpr * h, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    const enc = device.createCommandEncoder(); enc.copyTextureToBuffer({ texture: tex }, { buffer: buf, bytesPerRow: bpr }, [w, h]); device.queue.submit([enc.finish()]);
    await buf.mapAsync(GPUMapMode.READ); const src = new Uint8Array(buf.getMappedRange()), out = new Uint8Array(w * h * 16);
    for (let y = 0; y < h; y++) out.set(src.subarray(y * bpr, y * bpr + w * 16), y * w * 16);
    buf.unmap(); buf.destroy();
    let s = ""; for (let i = 0; i < out.length; i += 0x8000) s += String.fromCharCode.apply(null, out.subarray(i, i + 0x8000));
    return btoa(s);
  }
  window.lab = {
    S, gpu, spec,
    ready: device.queue.onSubmittedWorkDone().then(() => true),
    set(o) { Object.assign(S, o); sync(); },
    errors: () => gpu.errors.slice(),
    async frames(n) { for (let i = 0; i < n; i++) { render(); await device.queue.onSubmittedWorkDone(); } },
    /** A still as a PNG data URL after n frames (the path-traced side has n samples a pixel by then). */
    async capture(n = 4) { await this.frames(n); render(); return canvas.toDataURL("image/png"); },
    /** The path tracer's accumulated radiance read back in f32 (no tone curve, nothing clipped): over the pixels whose
     *  path scattered, mean luminance as pi L / E with E the sun's luminance illuminance (the sphere regression test,
     *  notebook spheretest.py, compares it with sphere_mc.py / sphere_bw.py). */
    /** Float images for the fit (labfit3.py), base64 of little-endian f32 rgba rows: the path tracer's accumulation
     *  (ptW x ptH), or the real-time model's cloud alone (canvas size; term k as term= does, 0: the full model),
     *  linear radiance and opacity with no backdrop and no tone. Neither touches the path tracer's running mean. */
    async ptImage() { return { w: ptW, h: ptH, data: await readF32(acc[flip], ptW, ptH) }; },
    async modelImage(term = 0) {
      const W = canvas.width, H = canvas.height, keep = S.term;
      const tex = device.createTexture({ format: "rgba32float", size: [W, H], usage: U32.RENDER_ATTACHMENT | U32.COPY_SRC });
      S.term = term; rawMode = 1; uniforms(); device.queue.writeBuffer(ubuf, 0, UF);
      const enc = device.createCommandEncoder();
      const pass = enc.beginRenderPass({ colorAttachments: [{ view: tex.createView(), loadOp: "clear", storeOp: "store", clearValue: [0, 0, 0, 0] }] });
      pass.setPipeline(pRaw); pass.setBindGroup(0, gView[flip]); pass.draw(3); pass.end(); device.queue.submit([enc.finish()]);
      S.term = keep; rawMode = 0; uniforms(); device.queue.writeBuffer(ubuf, 0, UF);
      const data = await readF32(tex, W, H); tex.destroy();
      return { w: W, h: H, data };
    },
    async ptStats() {
      const bpr = Math.ceil(ptW * 16 / 256) * 256, buf = device.createBuffer({ size: bpr * ptH, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
      const enc = device.createCommandEncoder(); enc.copyTextureToBuffer({ texture: acc[flip] }, { buffer: buf, bytesPerRow: bpr }, [ptW, ptH]); device.queue.submit([enc.finish()]);
      await buf.mapAsync(GPUMapMode.READ); const f = new Float32Array(buf.getMappedRange().slice(0)); buf.destroy();
      let n = 0, sum = 0;
      for (let y = 0; y < ptH; y++) for (let x = 0; x < ptW; x++) { const i = (y * bpr) / 4 + x * 4; if (f[i + 3] > 0.5) { n++; sum += 0.2126 * f[i] + 0.7152 * f[i + 1] + 0.0722 * f[i + 2]; } }
      const sy = Math.sin(S.el * Math.PI / 180), m = 1 / Math.max(sy + 0.06, 0.03), sm = Math.min(1, Math.max(0, (sy + 0.06) / 0.08)), st = sm * sm * (3 - 2 * sm);
      const E = [0.05, 0.105, 0.24].map((k) => 20 * Math.exp(-k * m) * st), EL = 0.2126 * E[0] + 0.7152 * E[1] + 0.0722 * E[2];
      return { pixels: n, frames: ptFrames, E: EL, piLE: n ? Math.PI * sum / n / EL : 0 };
    },
  };
  if (running) requestAnimationFrame(tick); else render();
}
if (typeof document !== "undefined") boot().catch((e) => { document.getElementById("status").textContent = "FAILED: " + (e?.stack ?? e); window.labError = String(e?.stack ?? e); });
