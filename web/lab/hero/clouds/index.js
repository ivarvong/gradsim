// Volumetric clouds for the hero renderer. A self-contained pass:
//
//   const clouds = await createClouds(gpu, frameBuffer, atmo, { weather, quality });   // "off": nothing is drawn
//   clouds.resize({ depthView, hdrView, width, height });   // the render size's targets; again whenever it changes
//   clouds.setWeather("scattered" | { cover, growth, towers, deck, cirrus, base, wind: [fromDeg, m/s], seed, ... });
//   per frame, after the Frame uniform is written:
//     clouds.update({ eye: [x, y, z] (W), seaY, time (s), sun (unit, W), tanY });
//     clouds.encodeShadow(enc, prof);     // before lighting: the sun-transmittance maps the scene's lighting reads
//     clouds.encodeMarch(enc, prof);      // after shadow maps, independent of geometry
//     clouds.encode(enc, prof);           // after forward rendering: temporal resolve and depth-aware composite
//   clouds.resetHistory()                 // a camera cut, a jump: drop the temporal history, and the shadow maps where they no longer serve
//   clouds.shadow = { view (2d-array: two pairs of cascades, one in use, one being redrawn a strip a frame),
//                     buffer (uniform) }: the scene's lighting includes cloudShadowWGSL (below) and binds both.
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
import { FIT, FIT_NAME } from "../fit.js";
import { fullscreenPipeline, shader } from "../gpu.js";
import { FRAME_WGSL, ATMOS_WGSL } from "../shaders/common.js";
import { createCloudNoise, WGSL as NOISE_WGSL } from "./noise.js";
import { createSpecimens, PUFF_WGSL, KINDS, SPECIMENS, VOX, SLOT_BASE, SPEC_DECODE_WGSL } from "./specimen.js";
const SPECIMEN_WGSL = PUFF_WGSL + `
fn specBox(slot: f32) -> f32 { return 1.3 * select(select(select(${KINDS.tower.H}, ${KINDS.congestus.H}, slot < ${SLOT_BASE[3]}.0 - 0.5), ${KINDS.mediocris.H}, slot < ${SLOT_BASE[2]}.0 - 0.5), ${KINDS.humilis.H}, slot < ${SLOT_BASE[1]}.0 - 0.5) + 0.2; }
` + SPEC_DECODE_WGSL + /* wgsl */`
`;
import { createWeatherMap, WX_SAMPLE_WGSL, TOPS_WGSL, PRESETS, DEFAULT_STATE, shellThickness, WGSL as WX_WGSL } from "./weather.js";
import { createThermals } from "../../../wx/thermals.js";

export { PRESETS };
export { parseMetar, weatherFromMetar, weatherFromAir, lcl } from "./met.js";
export const CU_FLOATS = 84;
export const SHADOW_N = FIT.cloudShadow, SHADOW_EXTENT = [24000, 200000], SHADOW_SLICES = 64;

const CLOUD_U_WGSL = /* wgsl */`
struct CloudU {
  wx: array<vec4f, 3>,   // weather levels: x0, z0 (advected m), 1 / extent, texel m
  adv: vec4f,            // wind drift now (xy, m), at the previous frame (zw)
  layer: vec4f,          // cumulus base (m above sea level), shell thickness, deck base, deck thickness
  dens: vec4f,           // core extinction 1/m, cumulus scale, deck scale, cirrus amount
  shape: vec4f,          // base noise tile m, detail tile m, puff reach (cells), soft edge m (low on a cloud)
  wind: vec4f,           // unit downwind direction (xz), shear, time s
  res: vec4f,            // half-res w, h; quarter-res w, h
  march: vec4f,          // max steps, light steps, shortest far step m, step growth per metre of distance
  sh: array<vec4f, 2>,   // shadow cascades being drawn: x0, z0 (advected m), 1 / extent, extent
  sun: vec4f,            // their projection: sun.xz / max(sun.y, floor); sun.y floor; cirrus altitude m
  misc: vec4f,           // history valid, debug view, edge ramp m, optical depth cap per step
  light: vec4f,          // multiple-scattering scale, ambient scale, forward lobe g cap, far-shadow strength
  ext: vec4f,            // shell bottom m, shell top m; the eye (advected xz, m, in 1 km steps) of the shadow maps being drawn
  pad: vec4f,            // skin samples after entering a cloud, share of a fresh sample in the resolve, skin step / distance, crepuscular ray strength
  prof: vec4f,           // liquid water with height above the base: density (z / x)^y, clamped to [z, w]; x 0: the old 0.75..1 ramp
  far: vec4f,            // x: scale of the distances at which the small clouds thin out (0: off); y: history pixels per march texel each way (2 quarter, 4 sixteenth); z: transmittance at which the march stops; w: lit steps per surface normal
  lit: vec4f,            // x: lit steps one look toward the sun serves behind the skin; y: lit steps in a cloud that each take their own; z: 1 under a deck over a city
  opt: vec4f,            // WIP levers, 0 = off: x rim look-ahead from the pixel footprint through the fine field (r46 sticker rims); y coarse-first clear-air search, z its margin m; w fine light steps (4)
}`;

/** The density field, shared by the view march and the shadow march. Bindings 0..6 of group 0. */
const DENSITY_WGSL = FRAME_WGSL + ATMOS_WGSL + CLOUD_U_WGSL + /* wgsl */`
// Specialize the two passes for the usual density profile with no deck.
// The shadow, volume and diagnostic pipelines retain the full model.
override standard: bool = false;
@group(0) @binding(0) var<uniform> F: Frame;
@group(0) @binding(1) var<uniform> CU: CloudU;
@group(0) @binding(2) var wxT: texture_2d_array<f32>;
@group(0) @binding(3) var baseT: texture_3d<f32>;
@group(0) @binding(4) var detailT: texture_3d<f32>;
@group(0) @binding(5) var linC: sampler;
@group(0) @binding(6) var linR: sampler;
@group(0) @binding(14) var instAT: texture_2d_array<f32>;
@group(0) @binding(15) var instBT: texture_2d_array<f32>;
@group(0) @binding(16) var atlasT: texture_3d<f32>;
@group(0) @binding(17) var instCT: texture_2d_array<f32>;
` + SPECIMEN_WGSL + WX_SAMPLE_WGSL + /* wgsl */`
/** Whether (h, weather w) is where cloud can be: inside a cumulus column between its base and the highest its
 *  billows reach, or inside the deck's slab where the deck is present. The march steps finely only here. */
/** The highest a cumulus whose dome is top thick can reach above its base: the dome plus the puffs it can carry. */
fn cuReach(top: f32) -> f32 {
  // Where every cloud is a modelled one (weather.js instAt's two levels), it stands in its box: 1.3 H + 0.2 radii, no more than 1.8 of its top.
  if (CU.wx[1].w <= 300.0) { return top * 1.8 + 30.0; }
  return top + (min(1.4 * top, 840.0) + 700.0 * smoothstep(1200.0, 3000.0, top)) * (CU.shape.z / 0.28) + 30.0; }
/** The noise lattices are tilted off the world's axes, so that their cells and the trilinear facets of their coarse
 *  mips never line up with the horizon (seen edge-on from far away they read as terraces). */
const TILT = mat3x3f(vec3f(0.6667, 0.6667, 0.3333), vec3f(-0.6667, 0.3333, 0.6667), vec3f(0.3333, -0.6667, 0.6667));
fn cloudNear(h: f32, w: vec4f) -> bool {
  let hr = h - CU.layer.x;
  let top = w.g * CU.layer.y;
  let inCu = top > 1.0 && hr > -70.0 && hr < cuReach(top);
  let inDeck = !standard && w.b > 0.01 && h > CU.layer.z - 120.0 && h < CU.layer.z + CU.layer.w * w.b + 260.0;
  return inCu || inDeck;
}
// Instance properties don't depend on the sample point. In particular all
// four atlas probes for a normal share the fade, rotation and shape seed.
struct SpecTransform {
  centre: vec2f, R: f32, slot: f32, vs: f32, cs: f32, sn: f32, seed: vec4f,
}
// The shadow maps thin the small clouds about a point that follows the eye in 1 km steps (CU.ext.zw), not about the eye
// itself: between two steps nothing in a map depends on where the eye is, so the next map can take it over whole.
override steppedEye: bool = false;
fn specTransform(I: vec4f) -> SpecTransform {
  if (I.z <= 0.0) { return SpecTransform(); }
  let code = u32(I.w + 0.5);
  let slot = f32(code >> 8u); let ang = f32((code >> 4u) & 15u) * 0.392699; let vs = 0.55 + 0.05 * f32(code & 15u);
  // Toward the horizon the small clouds thin out (coordinator on r41: the far field was a dense band of same-size
  // humilis ending in a cliff where the first instance map does). Each humilis and mediocris has its own distance
  // from the eye, drawn from its code, beyond which it shrinks away over 2.5 km: humilis between 4 and 12 km,
  // mediocris between 70 and 110, so neither population ends at a map's edge and what is left far off is the
  // bigger clouds. Continuous in the camera's position (no pop when a map is redrawn).
  var R = I.z;
  if (slot < ${SLOT_BASE[2]}.0 - 0.5 && CU.far.x > 0.0) {
    let u = fract(f32(code) * 0.6180339 + fract(I.z * 0.0123));
    let small = slot < ${SLOT_BASE[1]}.0 - 0.5;
    // (The mediocris used to go too, between 14 and 40 km: what was left on the horizon was a row of the biggest and
    // tallest alone. A fair-weather sky is flat clouds, closing up, all the way out.)
    let d0 = select(mix(70000.0, 110000.0, u), mix(7000.0, 22000.0, u), small) * CU.far.x;
    let distance = length(I.xy - select(F.camPos.xz - CU.adv.xy, CU.ext.zw, steppedEye));
    let sc = 1.0 - smoothstep(d0, d0 + 2500.0, distance);
    if (sc <= 0.01) { return SpecTransform(); }
    R *= sc;
  }
  // Every cloud its own shape from the 8 baked ones (r31): a squash along a seeded axis, a lean with height, and a
  // bend of the column, all seeded by smooth functions of the cloud's centre. Smooth, not hashed: the centre comes
  // back from an f16 map with a metre or two of error that differs between texels, and a hash of it would seam a
  // cloud; a sine at ~7 rad/km changes by 0.01 over that error and is as good as random between clouds a km apart.
  let ph = I.xy * 0.001;
  let sv = 0.5 + 0.25 * (sin(vec4f(7.31 * ph.x + 5.17 * ph.y, -4.9 * ph.x + 8.3 * ph.y + 1.7, 9.1 * ph.x - 2.3 * ph.y + 4.1, 3.3 * ph.x + 6.7 * ph.y + 2.9))
                       + sin(vec4f(-6.1 * ph.x + 3.9 * ph.y + 0.5, 5.6 * ph.x + 6.2 * ph.y + 3.3, 2.7 * ph.x + 8.8 * ph.y + 5.9, -8.4 * ph.x + 1.9 * ph.y + 0.8)));
  // (r32: the squash is area-keeping, narrower one way and wider the other, and nothing shrinks for the lean: the
  // instance maps list a cloud out to 1.2 column radii, weather.js, so a leaned or widened cloud is not cut.)
  return SpecTransform(I.xy, R, slot, vs, cos(ang), sin(ang), sv);
}
/** A modelled cloud at advected xz q, hr above the cumulus base: distance outside its surface (m), and the sky's
 *  and the ground's light reaching the point through the cloud (baked). I: an instance (weather.js). */
fn sampleSpec(q: vec2f, hr: f32, tr: SpecTransform) -> vec3f {
  if (tr.R <= 0.0) { return vec3f(2000.0, 1.0, 1.0); }
  let R = tr.R; let slot = tr.slot; let vs = tr.vs; let sv = tr.seed;
  let rel = (q - tr.centre) / R; let cs = tr.cs; let sn = tr.sn;
  var p = vec3f(cs * rel.x - sn * rel.y, hr / (R * vs), sn * rel.x + cs * rel.y);
  let box = specBox(slot);
  let squash = 1.0 + 0.4 * sv.x;
  let lean = (sv.yz - 0.5) * 0.18;
  let yr = sat(p.y / box);
  p = vec3f(p.x * squash - lean.x * yr + 0.05 * sin(p.y * 3.1 + sv.w * 6.28), p.y, p.z / sqrt(squash) - lean.y * yr + 0.05 * cos(p.y * 2.7 + sv.w * 9.0));
  let k = R * min(vs, 1.0) / (squash * 1.1);
  let e = vec3f(abs(p.x) - 1.0, max(-p.y, p.y - box), abs(p.z) - 1.0);
  let outside = length(max(e, vec3f(0.0)));
  // (Outside the volume: the distance at its nearest face plus the distance to that face.)
  if (outside * k > 90.0) { return vec3f(outside * k, 1.0, 1.0); }   // well clear of its box: no need to read it
  let lim = vec3f(0.5 / ${VOX}.0);
  let u = clamp(vec3f(p.x * 0.5 + 0.5, p.y / box, p.z * 0.5 + 0.5), lim, 1.0 - lim);
  let v = specDecode(textureSampleLevel(atlasT, linC, specUvw(u, slot, ${SPECIMENS.length}.0), 0.0));
  if (outside > 0.0) { return vec3f((max(v.r, 0.0) + outside) * k, 1.0, 1.0); }
  return vec3f(v.r * k, v.g, v.b);
}
fn specAt(q: vec2f, hr: f32, I: vec4f) -> vec3f {
  return sampleSpec(q, hr, specTransform(I));
}
/** The baked sky visibility (up, down) at the last point cloudDensity was asked about; 1, 1 where no modelled cloud is. */
var<private> gVis: vec2f;
/** The far-field share (0: a modelled cloud, 1: the smooth-field body) at that point: debug view 8. */
var<private> gBody: f32;
/** The instances at that point (for the surface normal, specNormal). */
var<private> gInst: Inst;
/** The nearer of the two. */
var<private> gNear: vec4f;
/** How far gone it is (0: growing, 1: dissolving), its light then too even to need the finest looks. */
var<private> gOld: f32;
/** The bake's own reading (VOL_FIELD_CS): no cap on the clear distance (it builds occupancy, not a stride). */
var<private> gNoCap: bool;
/** The march's choice (VU.e.w): cap the clear distance by the nearest unlisted cloud, not by the texel. */
var<private> gOtherCap: bool;
/** The outward normal of the modelled clouds' surface at advected q, hr above the base: a tetrahedral gradient of
 *  the baked distance (four looks at the atlas), a step of 3% of the radius (about a voxel). */
fn specNormal(q: vec2f, hr: f32, I: Inst) -> vec3f {
  // (Of the nearer cloud alone: the other's share shows only in the crease between two.)
  let e = 0.03 * max(I.a.z, I.b.z);
  let k1 = vec3f(1.0, -1.0, -1.0); let k2 = vec3f(-1.0, -1.0, 1.0); let k3 = vec3f(-1.0, 1.0, -1.0); let k4 = vec3f(1.0, 1.0, 1.0);
  let a = specTransform(gNear);
  let f1 = sampleSpec(q + k1.xz * e, hr + k1.y * e, a).x; let f2 = sampleSpec(q + k2.xz * e, hr + k2.y * e, a).x;
  let f3 = sampleSpec(q + k3.xz * e, hr + k3.y * e, a).x; let f4 = sampleSpec(q + k4.xz * e, hr + k4.y * e, a).x;
  return normalize(k1 * f1 + k2 * f2 + k3 * f3 + k4 * f4 + vec3f(0.0, 1e-4, 0.0));
}
/** Extinction with height z above the cloud base, relative to the core value (CU.dens.x). Liquid water grows about
 *  linearly with height in a rising parcel (adiabatic, ~2 g/m^3 per km; real cumulus some half of that) at a near
 *  constant droplet count, so the extinction ~ LWC^(2/3): thin at the base, dense in the crowns. */
fn lwc(z: f32) -> f32 {
  if (standard || CU.prof.x <= 0.0) { return mix(0.75, 1.0, smoothstep(0.0, 250.0, z)); }
  return clamp(pow(max(z, 0.0) / CU.prof.x, CU.prof.y), CU.prof.z, CU.prof.w);
}
/** An octave's weight: the cloud is thick enough to carry it, and the samples are close enough to resolve it. */
fn under(s: f32, lim: f32) -> f32 { return 1.0 - smoothstep(0.8, 1.1, s / lim); }
fn octave(s: f32, thick: f32, spacing: f32) -> f32 { return smoothstep(0.35, 0.75, thick / s) * (1.0 - smoothstep(0.4, 0.8, spacing / s)); }
/** Density 0..1 at advected xz q, height h above sea level. w = wxAt(q). spacing: the spacing of the samples being
 *  taken (m): octaves finer than it can resolve are left out, and the edge is never thinner than half of it.
 *  Outside cloud the value is negative: minus the distance (m) to the nearest cloud surface, which the view march
 *  strides over clear air by (callers that integrate take max(d, 0)). */
fn cloudDensity(q: vec2f, h: f32, w: vec4f, spacing: f32, fine: bool) -> f32 {
  gVis = vec2f(1.0); gBody = 1.0; gOld = 0.0;
  let hr = h - CU.layer.x;
  let top = w.g * CU.layer.y;
  let inCu = top > 1.0 && hr > -70.0 && hr < cuReach(top);
  let dTop = CU.layer.z + CU.layer.w * w.b;
  let inDeck = !standard && w.b > 0.01 && h > CU.layer.z - 120.0 && h < dTop + 260.0;
  if (!inCu && !inDeck) { return -1e4; }
  let ls = log2(max(spacing, 1.0));
  let drift = CU.wind.xy * (hr * CU.wind.z);
  let pw = vec3f(q.x - drift.x, h, q.y - drift.y);
  let pn = TILT * pw / CU.shape.x;
  // The smooth body: a distance outside it, in metres.
  var D = 1e4; var thick = 1.0; var baseH = CU.layer.z; var dens = select(CU.dens.z, 0.0, standard);
  let tower = smoothstep(1200.0, 3000.0, top);
  var body = 1.0; var Rm = 1e5; var cap = 1e5; var old = 0.0;
  if (inCu) {
    // The modelled clouds here (Nubis-style: each a baked distance volume grown from a plume skeleton), the two
    // whose columns this point is deepest in, joined.
    let I = instAt(q);
    body = I.body;
    gInst = I;
    gBody = body;
    if (body < 1.0) {
      let ta = specTransform(I.a); let tb = specTransform(I.b);
      let sa = sampleSpec(q, hr, ta); let sb = sampleSpec(q, hr, tb);
      // A texel knows its own two clouds only: the clear distance it reports must not reach past the next texel's.
      // (CU... VU.e.w, perf: no closer than the nearest cloud the maps do not list, from anywhere in the texel.)
      // (Well inside a cloud no stride is asked for.)
      D = smin(sa.x, sb.x, 60.0);
      if (I.b.z <= 0.0 && !gNoCap && D > -60.0) { cap = w.a * SDF_M + 0.75 * CU.wx[0].w; if (gOtherCap) { cap = max(cap, unlisted(I) - 0.75 * CU.wx[0].w); } }
      gVis = select(sb.yz, sa.yz, sa.x < sb.x); gNear = select(I.b, I.a, sa.x < sb.x);
      Rm = select(max(I.a.z, I.b.z), I.a.z, sa.x < sb.x);
      // Its age: a cumulus lives some twenty minutes, and at any time a part of a field is dissolving, thin veils with no crown (CHOSEN: a
      // quarter of them, the small ones sooner).
      old = smoothstep(0.5, 0.78, select(tb.seed.w, ta.seed.w, sa.x < sb.x) + 0.14 * (1.0 - smoothstep(150.0, 600.0, Rm))); gOld = old;
    }
    // Clear air beside a modelled cloud is settled here, before the noise is read: the world's octaves only move its
    // surface out by this much at the most (billow: 0.45 of amplitude x cell, each octave at its weight; the fray), and not at all
    // in the coarse field. Most of a march is spent in this air.
    if (body <= 0.0 && !inDeck) {
      let l = 0.4 * Rm;
      let most = select(0.0, 50.0 * under(200.0, l) + 32.0 * under(100.0, l) + 20.0 * under(50.0, l) + 52.0, fine);
      if (D > most) { return -min(D, cap); }
    }
    if (body > 0.0) {
      // The far field, where the maps no longer resolve a cloud: an ellipsoid on the cloud base from the smooth
      // fields (radial position x, 0 centre to 1 rim; towers fuller, a superellipse), and all the octaves below.
      let x = (1.0 - w.r) / 0.7;
      let hn = max(hr, 0.0) / top;
      let pe = 2.0 + 1.6 * tower;
      let Db = (pow(pow(x, pe) + pow(hn, pe), 1.0 / pe) - 1.0) * min(top, 900.0);
      D = mix(D, Db, body);
      gVis = mix(gVis, vec2f(1.0), body);
    }
    thick = top; baseH = CU.layer.x; dens = CU.dens.y;
  }
  if (inDeck) {
    // The deck: a slab whose top the weather map sets; open where the map says so.
    let Dd = max(CU.layer.z - h, h - dTop) + (1.0 - smoothstep(0.0, 0.12, w.b)) * 200.0;
    // (Deck matter inside a cumulus's column is deck, lit and billowed as the rest of it: it used to show the column as an oval stain.)
    if (Dd < D) { dens = max(dens, CU.dens.z); body = 1.0; gBody = 1.0; gVis = vec2f(1.0); }
    D = min(D, Dd);
    thick = max(thick, dTop - CU.layer.z);
    if (!inCu) { baseH = CU.layer.z; }
  }
  // (The coarse field of a modelled cloud, all that the light and the shadows march through, takes the noise's mean: it would move its base by 35 m at the most.)
  var nb = vec4f(0.5, 0.42, 0.5, 0.42);
  if (fine || body > 0.0 || inDeck) { nb = textureSampleLevel(baseT, linR, pn, max(ls - 6.6, 0.0)); }       // base voxel 47 m (2^5.55): a level sharp
  // Cauliflower, coarse to fine: 4 km lumps on towers, then 1500, 750 and 375 m from the base volume.
  let reach = CU.shape.z;
  if (tower > 0.0 && body > 0.0) {
    let nl = textureSampleLevel(baseT, linR, pn * 0.37 + vec3f(0.31, 0.57, 0.13), max(ls - 8.0, 0.0));
    D = puff(D, nl.r, 4050.0, reach * 0.6, tower * body * octave(4050.0, thick, spacing));
  }
  // (A modelled cloud carries its own turrets, lobes and sub-lobes, down to a tenth of its radius: of the world's
  // octaves it takes only the fine ones, and those as texture on its lobes, at part weight. At full weight they
  // grew a uniform foam of 50 m puffs over every surface and hid the hierarchy: r17 and the lab, L06.)
  let lim = 0.4 * Rm;
  // How torn the cloud is here: whole stretches of margin are crisp and others fray to nothing over a hundred metres, most
  // of them low on the flanks, where the cloud evaporates; a small cloud is torn all through.
  let tear = max(0.9 * old, smoothstep(0.44, 0.6, nb.b + 0.12 * (1.0 - smoothstep(150.0, 500.0, Rm))) * (1.0 - 0.6 * smoothstep(150.0, 500.0, hr))) * (1.0 - body);
  D = puff(D, nb.r, 1500.0, reach * 0.8, body * octave(1500.0, thick, spacing));
  D = puff(D, nb.g, 750.0, reach, body * octave(750.0, thick, spacing));
  D = puff(D, nb.a, 375.0, reach, body * octave(375.0, thick, spacing));
  if (fine) {
    // 200, 100 and 50 m from the detail volume, which drifts up through the cloud slowly (edges evolve without the
    // mass moving) and is carried sideways by the coarse field (edges curl); then 23 and 12 m from a finer copy
    // where the samples are close enough.
    let pd = TILT * vec3f(q.x - drift.x * 1.3, h - CU.wind.w * 1.2, q.y - drift.y * 1.3) / CU.shape.y
           + (vec3f(nb.b, nb.g, nb.a) - vec3f(0.5, 0.42, 0.42)) * 0.18;
    let dn = textureSampleLevel(detailT, linR, pd, max(ls - 4.6, 0.0));  // detail voxel 6.25 m (2^2.64): two levels sharp, as half the samples' spacing
    // (Four frames' rays, half a march texel apart, fill the picture: it resolves half the spacing of one frame's.)
    let sp = 0.5 * spacing;
    D = puff(D, dn.r, 200.0, reach, body * octave(200.0, thick, sp));
    D = billow(D, dn.r, 200.0, 0.55, (1.0 - body) * under(200.0, lim) * octave(200.0, thick, sp));
    D = puff(D, dn.g, 100.0, reach, body * octave(100.0, thick, sp));
    D = billow(D, dn.g, 100.0, 0.7, (1.0 - body) * under(100.0, lim) * octave(100.0, thick, sp));
    D = puff(D, dn.b, 50.0, reach, body * octave(50.0, thick, sp));
    D = billow(D, dn.b, 50.0, 0.9, (1.0 - body) * under(50.0, lim) * octave(50.0, thick, sp));
    D += (1.0 - body) * (0.3 + 1.3 * tear) * 130.0 * max(dn.a - 0.5, -0.25) * (1.0 - smoothstep(35.0, 80.0, spacing));   // the fray: smooth noise 100, 50 and 25 m across
    if (spacing < 11.0) {
      let d2 = textureSampleLevel(detailT, linR, pd * 4.3 + 0.37, 0.0);
      D = puff(D, d2.g, 23.3, reach, body * octave(23.3, thick, spacing));
      D = billow(D, d2.g, 23.3, 0.45, (1.0 - body) * octave(23.3, thick, spacing));
      D = puff(D, d2.b, 11.6, reach, body * octave(11.6, thick, spacing));
      D = billow(D, d2.b, 11.6, 0.4, (1.0 - body) * octave(11.6, thick, spacing));
    }
  }
  // The base: flat (the condensation level), gently undulating; puffs do not hang under it.
  D = smax(D, baseH - h + (nb.b - 0.5) * 70.0, 35.0);
  if (D >= 0.0) { return -min(D, cap); }
  // Liquid water grows with height above the base (adiabatic): bases are thin, cores dense. The edge is crisp on
  // the growing crown and soft low on the flanks and under the base, where the cloud is evaporating.
  let up = (h - baseH) / max(thick, 1.0);
  let ramp = max(CU.misc.z + CU.shape.w * (1.0 - smoothstep(0.02, 0.2, up)) * (0.4 + 1.2 * nb.b) + (110.0 * tear + 130.0 * old) * min(Rm / 500.0, 1.0), spacing * 0.5);
  return sat(-D / ramp) * lwc(h - baseH) * dens * (1.0 - 0.6 * old);
}
`;

/** Scene-side lookup of the cloud shadow maps: what lighting.js includes. The host supplies the binding slots.
 *  Each texel is a sun ray named by where it meets sea level: r = optical depth of all cloud along it (capped at 8),
 *  g and b = r times the first and second moments of the height its optical depth sits at (u = (h - base) / span of
 *  the shell, base and span in on.zw). A receiver at height h takes the part of the cloud above it, the cloud taken
 *  as evenly spread over mean +- sqrt(3) sd: an aircraft on top of a deck is in the sun, one under it is not, one
 *  inside is in between. (Moments, not the first and last heights in cloud: those jumped between the map's 128
 *  sample heights from texel to texel and striped a tower in another's shadow, r38.) a: (1 - g) 3/4 times the vertical optical
 *  depth, uncapped: a conservative cloud lets 1 / (1 + a) of what falls on it through (the two-stream limit; g = 0.85, droplets). */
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
  let L = i32(CSU.on.y);   // the finished pair of layers (the other pair is being redrawn, a strip a frame)
  if (ea < 1.0) { v = textureSampleLevel(cloudShadowT, ${sampler}, a, L, 0.0); }
  if (ea > 0.85) { v = mix(v, textureSampleLevel(cloudShadowT, ${sampler}, b, L + 1, 0.0), clamp((ea - 0.85) / 0.15, 0.0, 1.0)); }
  // Past the outer map (100 km from the eye: seen from altitude) the clamped edge drew stripes of shadow to the horizon.
  v.r *= 1.0 - smoothstep(0.94, 1.0, max(abs(b.x - 0.5), abs(b.y - 0.5)) * 2.0);
  if (v.r < 1e-4) { return 0.0; }
  let m = v.g / v.r; let sd = sqrt(max(v.b / v.r - m * m, 0.0));
  let w = max(1.732 * sd, 15.0 / CSU.on.w);
  let u = (h - CSU.on.z) / CSU.on.w;
  return v.r * clamp((m + w - u) / (2.0 * w), 0.0, 1.0);
}
/** The outer map at g: (scattered sunlight, all light) let through by the cloud above height h. */
fn cloudAbove(g: vec2f, L: i32, h: f32) -> vec2f {
  let v = textureSampleLevel(cloudShadowT, ${sampler}, g, L, 0.0);
  if (v.r < 1e-4) { return vec2f(0.0, 1.0); }
  let m = v.g / v.r; let w = max(1.732 * sqrt(max(v.b / v.r - m * m, 0.0)), 15.0 / CSU.on.w);
  let part = clamp((m + w - (h - CSU.on.z) / CSU.on.w) / (2.0 * w), 0.0, 1.0);
  let through = 1.0 / (1.0 + v.a * part);
  return vec2f(max(through - exp(-0.5 * v.r * part), 0.0), through);
}
/** Fraction of direct sunlight reaching world xz at height h (m above sea level) through the clouds. */
fn cloudShadow(xz: vec2f, h: f32) -> f32 { if (CSU.on.x < 0.5) { return 1.0; } return exp(-cloudShadowTau(xz, h)); }

/** What clouds do to the light on a surface at xz, height h. x: the share of the sun that still comes from about the sun's
 *  direction. Half of what a droplet scatters is diffraction, within a few degrees (van de Hulst 1957: the extinction paradox):
 *  it lights the ground as the beam does, so the beam dies with half the optical depth. y: the sunlight that arrives scattered
 *  down through the clouds round about, as a share of the clear sun's on level ground; z: the share of the sky's light they let past.
 *  Without y and z a cloud's shadow was lit by the clear blue sky alone: near black, blue and hard at its edge. Pyranometers under
 *  fair-weather cumulus read about a quarter to a third of the clear value. */
fn cloudLight(xz: vec2f, h: f32) -> vec3f {
  if (CSU.on.x < 0.5) { return vec3f(1.0, 0.0, 1.0); }
  let beam = exp(-0.5 * cloudShadowTau(xz, h));
  // A cloud's base shines evenly in all directions: from height H the light at distance r goes as H^2 / (H^2 + r^2)^2, whose share
  // within r is r^2 / (H^2 + r^2). Eight looks of an eighth each: the middle one, three at 0.67 H and four at 1.73 H. The outer map's
  // 195 m texels are fine enough for light spread this wide.
  let H = max(CSU.on.z - h, 250.0);
  let g = (xz - CSU.sun.xy * max(h, 0.0) - CSU.sh[1].xy) * CSU.sh[1].z; let s = H * CSU.sh[1].z;
  let L = i32(CSU.on.y) + 1;
  let v = cloudAbove(g, L, h) + cloudAbove(g + s * vec2f(0.67, 0.0), L, h) + cloudAbove(g + s * vec2f(-0.335, 0.58), L, h) + cloudAbove(g + s * vec2f(-0.335, -0.58), L, h)
    + cloudAbove(g + s * vec2f(1.22, 1.22), L, h) + cloudAbove(g + s * vec2f(-1.22, 1.22), L, h) + cloudAbove(g + s * vec2f(1.22, -1.22), L, h) + cloudAbove(g + s * vec2f(-1.22, -1.22), L, h);
  let far = smoothstep(0.94, 1.0, max(abs(g.x - 0.5), abs(g.y - 0.5)) * 2.0);
  return vec3f(beam, v.x * 0.125 * (1.0 - far), mix(v.y * 0.125, 1.0, far));
}
`;
}

/** The cloud volume (perf, Qd.vol): the coarse field baked into a camera-centred 3D texture in the advected frame,
 *  VOL_N x VOL_NY x VOL_N texels over the shell, addressed toroidally (texel i of world column i lives at i mod N, so
 *  as the camera moves only the newly uncovered slabs are baked). fieldT: r = clear distance to the coarse cloud
 *  (m, as cloudDensity reports it: slope up to 1.4), g = coarse density. lightT: r = optical depth toward the sun from
 *  the texel's centre to the top of the shell (through the baked field inside the window, the shadow maps beyond).
 *  The view march strides empty air by the distance (less the texel's diagonal and what the fine octaves can add)
 *  and the light reads its optical depth in one look instead of eight coarse steps. */
export const VOL_N = 256, VOL_NY = 64;
const VOL_U_WGSL = /* wgsl */`
struct VolU {
  g: vec4f,   // texel m (xz), texel m (y), N, NY
  b: vec4f,   // bottom, top of the volume (m above sea level), the baked window's first world texel column (i, k)
  c: vec4f,   // on, band (m: texel diagonal + fine margin), light on, coarse light steps before the volume's
  d: vec4f,   // unit vector toward the sun; w: the rim's look-ahead from the volume
  e: vec4f,   // occupancy threshold (m of coarse distance), half the texel's diagonal (m), light LOD (m of step; 0 off), cap by the nearest unlisted cloud
}
fn volUvw(q: vec2f, h: f32) -> vec3f { return vec3f(q.x / (VU.g.x * VU.g.z), (h - VU.b.x) / (VU.g.y * VU.g.w), q.y / (VU.g.x * VU.g.z)); }
/** Whether advected q, height h is inside the baked window, a texel in from its sides (trilinear never wraps). */
fn volIn(q: vec2f, h: f32) -> bool {
  let c = (VU.b.zw + 0.5 * VU.g.z) * VU.g.x;
  let e = (0.5 * VU.g.z - 1.0) * VU.g.x;
  return all(abs(q - c) < vec2f(e)) && h > VU.b.x && h < VU.b.y;
}
`;
const VOL_FIELD_CS = DENSITY_WGSL + VOL_U_WGSL + /* wgsl */`
@group(0) @binding(19) var<uniform> VU: VolU;
@group(0) @binding(20) var<uniform> BR: vec4f;   // the region: first world texel column (i, k), count (i, k)
@group(0) @binding(21) var outF: texture_storage_3d<rgba16float, write>;
@compute @workgroup_size(4, 4, 4) fn field(@builtin(global_invocation_id) id: vec3u) {
  if (f32(id.x) >= BR.z || f32(id.z) >= BR.w || f32(id.y) >= VU.g.w) { return; }
  let i = i32(BR.x) + i32(id.x); let k = i32(BR.y) + i32(id.z);
  let q = (vec2f(f32(i), f32(k)) + 0.5) * VU.g.x;
  let h = VU.b.x + (f32(id.y) + 0.5) * VU.g.y;
  let w = wxAt(q);
  var dist = 0.0; var dens = 0.0;
  if (!cloudNear(h, w)) {
    // Outside every column, the weather map's distance to the nearest; inside one but above or below what it holds,
    // the height to go (a neighbouring, taller dome marks its own cells: the distance transform finds it).
    // Outside a column the height matters too: no cloud stands above the reach of the tallest column within the
    // occupancy threshold (the weather is looked at there, four ways).
    let hr = h - CU.layer.x;
    let r = VU.e.x;
    var topN = w.g;
    topN = max(topN, wxAt(q + vec2f(r, 0.0)).g); topN = max(topN, wxAt(q - vec2f(r, 0.0)).g);
    topN = max(topN, wxAt(q + vec2f(0.0, r)).g); topN = max(topN, wxAt(q - vec2f(0.0, r)).g);
    let vN = select(max(-70.0 - hr, 0.0), hr - cuReach(topN * CU.layer.y), hr > cuReach(topN * CU.layer.y));
    dist = max(w.a * SDF_M, select(1e4, vN, topN * CU.layer.y > 1.0));
    let top = w.g * CU.layer.y;
    if (top > 1.0) {
      let hiC = cuReach(top);
      dist = select(-70.0 - hr, hr - hiC, hr > hiC);
    }
    if (CU.dens.z > 0.0 && w.b > 0.01) {
      // (Only where the deck is: its cells elsewhere are found by the distance transform.)
      let lo = CU.layer.z - 120.0; let hi2 = CU.layer.z + CU.layer.w + 260.0;
      dist = min(dist, max(max(h - hi2, lo - h), 0.0));
    }
    dist = max(dist, 0.0);
  } else {
    gNoCap = true;
    let d = cloudDensity(q, h, w, VU.g.x, false);
    dist = max(-d, 0.0); dens = max(d, 0.0);
  }
  // Occupied: cloud of the full field (the fine octaves included) may lie in this texel's cell.
  let occ = select(0.0, 1.0, dens > 0.0 || dist < VU.e.x);
  let N = i32(VU.g.z);
  textureStore(outF, vec3i(((i % N) + N) % N, i32(id.y), ((k % N) + N) % N), vec4f(min(dist, 30000.0), dens, occ, 1.0));
}`;
/** The exact Euclidean distance transform of the occupancy (Felzenszwalb and Huttenlocher 2012: the lower envelope
 *  of parabolas, one line of texels per thread), axis by axis in the window's world order (so the toroidal seam is
 *  never inside a line). Squared metres from each texel's centre to the nearest occupied centre. Axis 0 reads the
 *  occupancy (fieldT.b), 1 and 2 the previous axis's result. */
const VOL_EDT_CS = VOL_U_WGSL + /* wgsl */`
@group(0) @binding(19) var<uniform> VU: VolU;
@group(0) @binding(20) var<uniform> AX: vec4f;   // x: axis (0 x, 1 y, 2 z)
@group(0) @binding(26) var inOcc: texture_3d<f32>;
@group(0) @binding(27) var inD: texture_3d<f32>;
@group(0) @binding(28) var outD: texture_storage_3d<r32float, write>;
const BIG: f32 = 1e20;
fn sidx(n: i32, first: f32) -> i32 { let N = i32(VU.g.z); return (((i32(first) + n) % N) + N) % N; }
@compute @workgroup_size(64) fn edt(@builtin(global_invocation_id) id: vec3u) {
  let N = i32(VU.g.z); let NY = i32(VU.g.w);
  let ax = i32(AX.x);
  let len = select(N, NY, ax == 1);
  // The line: id.x enumerates the two other axes.
  let other = select(N, NY, ax != 1);            // count along the first other axis (y for x and z lines, x for y)
  let lines = select(N * NY, N * N, ax == 1);
  if (i32(id.x) >= lines) { return; }
  let a = i32(id.x) % other; let b = i32(id.x) / other;
  let w = select(VU.g.x, VU.g.y, ax == 1);
  var f: array<f32, ${Math.max(VOL_N, VOL_NY)}>;
  for (var n = 0; n < len; n++) {
    var c: vec3i;
    if (ax == 0) { c = vec3i(sidx(n, VU.b.z), a, sidx(b, VU.b.w)); }
    else if (ax == 1) { c = vec3i(sidx(a, VU.b.z), n, sidx(b, VU.b.w)); }
    else { c = vec3i(sidx(b, VU.b.z), a, sidx(n, VU.b.w)); }
    if (ax == 0) { f[n] = select(BIG, 0.0, textureLoad(inOcc, c, 0).b > 0.5); } else { f[n] = textureLoad(inD, c, 0).r; }
  }
  var v: array<i32, ${Math.max(VOL_N, VOL_NY)}>;
  var z: array<f32, ${Math.max(VOL_N, VOL_NY) + 1}>;
  var k = 0; v[0] = 0; z[0] = -BIG; z[1] = BIG;
  for (var q = 1; q < len; q++) {
    let xq = f32(q) * w;
    loop {
      let xv = f32(v[k]) * w;
      let sp = ((f[q] + xq * xq) - (f[v[k]] + xv * xv)) / (2.0 * (xq - xv));
      if (sp <= z[k] && k > 0) { k -= 1; continue; }
      if (sp <= z[k]) { v[0] = q; z[0] = -BIG; z[1] = BIG; break; }   // (k == 0: the new parabola is lower everywhere)
      k += 1; v[k] = q; z[k] = sp; z[k + 1] = BIG; break;
    }
  }
  k = 0;
  for (var n = 0; n < len; n++) {
    let x = f32(n) * w;
    while (z[k + 1] < x) { k += 1; }
    let d = x - f32(v[k]) * w;
    var c: vec3i;
    if (ax == 0) { c = vec3i(sidx(n, VU.b.z), a, sidx(b, VU.b.w)); }
    else if (ax == 1) { c = vec3i(sidx(a, VU.b.z), n, sidx(b, VU.b.w)); }
    else { c = vec3i(sidx(b, VU.b.z), a, sidx(n, VU.b.w)); }
    textureStore(outD, c, vec4f(min(d * d + f[v[k]], BIG), 0.0, 0.0, 0.0));
  }
}`;
const VOL_LIGHT_CS = FRAME_WGSL + CLOUD_U_WGSL + VOL_U_WGSL + /* wgsl */`
@group(0) @binding(1) var<uniform> CU: CloudU;
@group(0) @binding(5) var linC: sampler;
@group(0) @binding(19) var<uniform> VU: VolU;
@group(0) @binding(20) var<uniform> BR: vec4f;
@group(0) @binding(22) var fieldT: texture_3d<f32>;
@group(0) @binding(23) var outL: texture_storage_3d<rgba16float, write>;
@group(0) @binding(24) var linV: sampler;
` + cloudShadowWGSL({ uniform: 13, texture: 11, sampler: "linC" }) + /* wgsl */`
@compute @workgroup_size(4, 4, 4) fn light(@builtin(global_invocation_id) id: vec3u) {
  if (f32(id.x) >= BR.z || f32(id.z) >= BR.w || f32(id.y) >= VU.g.w) { return; }
  let i = i32(BR.x) + i32(id.x); let k = i32(BR.y) + i32(id.z);
  let q = (vec2f(f32(i), f32(k)) + 0.5) * VU.g.x;
  let h = VU.b.x + (f32(id.y) + 0.5) * VU.g.y;
  let dir = VU.d.xyz;
  var sum = 0.0; var d = 0.0; var ds = 0.35 * min(VU.g.x, VU.g.y);
  var qe = q; var he = h; var out = false;
  for (var s = 0; s < 48; s++) {
    let dm = d + 0.5 * ds;
    qe = q + dir.xz * dm; he = h + dir.y * dm;
    if (he > VU.b.y) { break; }
    if (!volIn(qe, he)) { out = true; break; }
    sum += textureSampleLevel(fieldT, linV, volUvw(qe, he), 0.0).g * ds;
    d += ds; ds = min(ds * 1.2, 4.0 * VU.g.x);
  }
  var tau = sum * CU.dens.x;
  if (out && CU.light.w > 0.0) { tau += cloudShadowTau(qe + CU.adv.xy, he) * CU.light.w; }
  let N = i32(VU.g.z);
  textureStore(outL, vec3i(((i % N) + N) % N, i32(id.y), ((k % N) + N) % N), vec4f(tau, 0.0, 0.0, 1.0));
}`;

const TOPS = "@group(0) @binding(30) var topsT: texture_2d_array<f32>;\n" + TOPS_WGSL;
const SHADOW_CS = DENSITY_WGSL + TOPS + /* wgsl */`
@group(0) @binding(18) var mapOut: texture_storage_2d_array<rgba16float, write>;
@group(0) @binding(19) var previousMap: texture_2d_array<f32>;
// row: the strip's first row, then per cascade 1 where the previous map was drawn with the same inputs; shift: how many
// texels that map's origin lies from this one's, per cascade.
struct Strip { row: vec4i, shift: vec4i }
@group(0) @binding(20) var<uniform> strip: Strip;
@compute @workgroup_size(8, 8) fn shadow(@builtin(global_invocation_id) id: vec3u) {
  let k = i32(id.z);
  let px = id.xy + vec2u(0u, u32(strip.row.x));
  if (strip.row[1 + k] != 0) {
    let was = vec2i(px) + select(strip.shift.zw, strip.shift.xy, k == 0);
    if (all(was >= vec2i(0)) && all(was < vec2i(${SHADOW_N}))) {
      textureStore(mapOut, px, k, textureLoad(previousMap, was, k, 0));
      return;
    }
  }
  let r = CU.sh[k];
  let g = r.xy + (vec2f(px) + 0.5) * (r.w / ${SHADOW_N}.0);
  let sy = CU.sun.z + F.misc.x * 0.0;
  let slope = CU.sun.xy;                       // horizontal metres per metre of height, toward the sun
  let h0 = CU.ext.x; let h1 = CU.ext.y;
  // Heights are taken densely low in the shell and sparsely high (h = h0 + H u^2): fair-weather cumulus and decks
  // sit in its lowest few hundred metres, and only towers fill the rest. No jitter: the map is filtered on lookup
  // and must neither boil nor dimple what it shades.
  let n = 128;
  let H = h1 - h0;
  var sum = 0.0; var m1 = 0.0; var m2 = 0.0;
  let across = max(length(slope), 1e-4);
  var clear = -1.0;                            // no cumulus under this height above the shell's floor along the ray
  var ask = CU.layer.x + 100.0;                // the height from which the ray may be above the tops around it
  for (var s = 0; s < n; s++) {
    let ua = f32(s) / f32(n); let ub = f32(s + 1) / f32(n); let um = 0.5 * (ua + ub);
    let h = h0 + H * um * um;
    let dh = H * (ub * ub - ua * ua);
    if (h - h0 < clear) { continue; }
    let q = g + slope * h;                     // (the map's own frame drifts with the wind: advected coordinates)
    // Above the tops of the block of sky it is in, and
    if (CU.dens.z <= 0.0 && h > ask) { let over = aboveTops(q, slope, h - CU.layer.x, -1.0); if (over > 0.0) { clear = h - h0 + over; continue; } ask = h - over; }
    let w = wxAt(q);
    // outside every column, where the weather map knows how far the nearest is, the samples before that are all clear.
    if (CU.dens.z <= 0.0 && w.a > 0.0) { clear = h - h0 + w.a * SDF_M / across; continue; }
    let d = cloudDensity(q, h, w, max(dh / sy, 20.0), false);
    // (Clear air: the field is a distance, as the march uses it; above the top of its own column, 250 m sideways.)
    if (d <= 0.0 && CU.dens.z <= 0.0) {
      let hr = h - CU.layer.x;
      // (No further than the nearest cloud the maps do not list where they list two.)
      let air = select(-d, min(-d, max(unlisted(gInst) - 0.75 * CU.wx[select(1, 0, gInst.fine)].w, 0.0)), gInst.b.z > 0.0);
      clear = h - h0 + select(air / (1.4 * length(vec2f(across, 1.0))), select(0.0, 250.0 / across, hr > 0.0), hr <= -70.0 || hr >= cuReach(w.g * CU.layer.y));
    }
    if (d > 0.0) { let t = d * dh / sy; sum += t; m1 += t * um * um; m2 += t * um * um * um * um; }
  }
  let tau = min(sum * CU.dens.x, 8.0);
  var value = vec4f(0.0);
  if (sum > 0.0) { value = vec4f(tau, tau * m1 / sum, tau * m2 / sum, 0.1125 * sum * CU.dens.x * sy); }
  textureStore(mapOut, px, k, value);
}`;

const MARCH_CS = DENSITY_WGSL + TOPS + VOL_U_WGSL + cloudShadowWGSL({ uniform: 13, texture: 11, sampler: "linC" }) + /* wgsl */`
@group(0) @binding(7) var transT: texture_2d<f32>;
@group(0) @binding(8) var skyT: texture_2d<f32>;
@group(0) @binding(9) var apT: texture_3d<f32>;
@group(0) @binding(10) var irrT: texture_2d<f32>;
@group(0) @binding(12) var linW: sampler;
@group(0) @binding(19) var<uniform> VU: VolU;
@group(0) @binding(22) var volF: texture_3d<f32>;
@group(0) @binding(24) var linV: sampler;
@group(0) @binding(25) var volL: texture_3d<f32>;
@group(0) @binding(26) var volD: texture_3d<f32>;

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
  return (vec3f(7.004e-3, 14.578e-3, 32.976e-3) * iR + vec3f(4.436e-3 * mie * iM) + vec3f(2.483e-3, 1.851e-3, 0.0) * o) * len;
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
fn sunTau(q: vec2f, h: f32, s0: f32, jit: f32, soft: f32) -> f32 {
  let sun = F.sunDir.xyz;
  var sum = 0.0; var d = 0.0;
  var qe = q; var he = h;
  // Billow scale first: three steps of 5, 10 and 20 m through the full detail (every octave the eye sees), so a
  // billow shadows the one behind it and its lit side is crisp; the march below sees only the coarse cloud.
  var dsf = 5.0;
  // (VU.e.z, perf: where the step is longer than that many metres the billow-scale steps are below the pixel: none.)
  // (Faded out from a fifth short of it to a quarter past, so that no line of brightness runs through a cloud as it comes
  // near. A deck keeps every look unless its tier says 100 m or more: its long level base shows the smallest difference.)
  var far = 0.0;
  if (VU.e.z > 0.0 && (standard || VU.e.z >= 100.0)) { far = max(smoothstep(0.8, 1.25, s0 / VU.e.z), smoothstep(0.2, 0.7, soft)); }
  let nf = select(i32(CU.opt.w), 0, far >= 1.0);
  for (var k = 0; k < nf; k++) {
    let dm = d + dsf * jit;
    qe = q + sun.xz * dm; he = h + sun.y * dm;
    if (he > CU.ext.y || he < CU.ext.x) { break; }
    sum += max(cloudDensity(qe, he, wxAt(qe), dsf, true), 0.0) * dsf;
    d += dsf; dsf *= 2.0;
  }
  sum *= 1.0 - far; d *= 1.0 - far;
  var ds = max(s0, 40.0);
  // (Far off, where a step is longer than a billow, half the looks: the shadow map has the rest of the way.)
  let n = select(i32(CU.march.y), 3, far >= 1.0 && standard); var d3 = 0.0;
  for (var k = 0; k < n; k++) {
    // (volLight: after VU.c.w coarse steps, the rest from the baked volume in one look.)
    if (!standard && VU.c.z > 0.5 && f32(k) >= VU.c.w) {
      let pv = vec2f(q + sun.xz * d); let hv = h + sun.y * d;
      if (volIn(pv, hv)) { return sum * CU.dens.x + textureSampleLevel(volL, linV, volUvw(pv, hv), 0.0).r; }
    }
    let dm = d + ds * jit;
    qe = q + sun.xz * dm; he = h + sun.y * dm + dm * dm / (2.0 * EARTH_R);
    d += ds; if (k == 2) { d3 = d; }
    if (he > CU.ext.y || he < CU.ext.x) { break; }
    let w = wxAt(qe);
    // (Light diffuses over a transport mean free path, some 150 m: the sun sees the cloud without its finest puffs.)
    sum += max(cloudDensity(qe, he, w, max(ds, 120.0), false), 0.0) * ds * select(1.0, 1.0 - far, k > 2 && standard);
    ds *= select(1.75, 2.0, standard);
  }
  var tau = sum * CU.dens.x;
  if (CU.light.w > 0.0) {
    if (standard && d3 > 0.0) { d = mix(d, d3, far); }
    qe = q + sun.xz * d; he = h + sun.y * d;
    tau += cloudShadowTau(qe + CU.adv.xy, he) * CU.light.w;
  }
  return tau;
}

struct MarchOut { color: vec4f, aux: vec4f }
fn bayer(k: u32) -> vec2f { return vec2f(f32(((k + 1u) >> 1u) & 1u), f32(k & 1u)); }
// The march takes one of the K x K output pixels a march texel covers each frame (K = CU.far.y: 2, a quarter of
// the pixels a frame; 4, a sixteenth, Nubis-style), in an ordered-dither sequence so each frame's are spread out.
fn subOff(f: u32) -> vec2f {
  var b16 = array<u32, 16>(0u, 10u, 2u, 8u, 5u, 15u, 7u, 13u, 1u, 11u, 3u, 9u, 4u, 14u, 6u, 12u);
  if (CU.far.y > 2.5) { let b = b16[f % 16u]; return vec2f(f32(b % 4u), f32(b / 4u)); }
  return bayer(f % 4u);
}

@group(0) @binding(27) var colorOut: texture_storage_2d<rgba16float, write>;
@group(0) @binding(28) var auxOut: texture_storage_2d<rgba16float, write>;
// phase 0 is the single pass (lab diagnostics); 1 walks the exact
// original samples up to first contact; 2 resumes only the rays that hit.
// The work list has space for every ray, even in solid overcast.
override phase: u32 = 0u;
struct RayQueue { count: atomic<u32>, rays: array<vec4u> }
@group(0) @binding(29) var<storage, read_write> queue: RayQueue;
@compute @workgroup_size(8, 4) fn march(@builtin(global_invocation_id) tid: vec3u) {
  let debug = select(CU.misc.y, 0.0, standard);
  var id = tid;
  var resume: vec4u;
  if (phase == 2u) {
    let slot = tid.y * ((textureDimensions(colorOut).x + 7u) & ~7u) + tid.x;
    if (slot >= atomicLoad(&queue.count)) { return; }
    resume = queue.rays[slot];
    id = vec3u(resume.x & 65535u, resume.x >> 16u, 0u);
  }
  if (any(id.xy >= textureDimensions(colorOut))) { return; }
  var o: MarchOut;
  // This frame's ray goes through one of the four half-resolution pixels this quarter-resolution pixel covers.
  // The cockpit boresight is off-centre. March, reproject and depth-test the same ray.
  let hp = vec2f(id.xy) * CU.far.y + subOff(u32(F.misc.y)) + 0.5;
  let uv = hp / CU.res.xy;
  let ndc = vec2f(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0) - F.jitter.zw;
  let dv = vec3f(ndc.x * F.proj.x, ndc.y * F.proj.y, -1.0);
  let dir = normalize(transpose(mat3x3f(F.view[0].xyz, F.view[1].xyz, F.view[2].xyz)) * dv);
  let alt = F.camPos.y - F.camPos.w;
  let altKm = max(alt * 0.001, 0.0005);
  let sun = F.sunDir.xyz;
  let cosVS = dot(dir, sun);
  let jit = ign(vec2f(id.xy), F.misc.y);
  let camAdv = F.camPos.xz - CU.adv.xy;
  gOtherCap = VU.e.w > 0.5;

  var T = 1.0; var L = vec3f(0.0);
  var front = -1.0; var wd = 0.0; var ws = 0.0; var dbgC = vec3f(0.0); var usedN = 0;

  // Air and ambient terms that do not change along the ray.
  let uvSky = skyUv(dir, altKm);
  let skyS = textureSampleLevel(skyT, linW, vec2f(uvSky.x, clamp(uvSky.y, 0.5 / 128.0, 1.0 - 0.5 / 128.0)), 0.0);
  let Eup = textureSampleLevel(irrT, linW, vec2f(0.5, 0.03), 0.0).rgb;
  // (The ground's light, less its colour: brown fields' light comes up through a kilometre and a half of blue air and off
  // clouds' shadows as well. As it was, every base was tan, where photographs have them grey.)
  let Eg = textureSampleLevel(irrT, linW, vec2f(0.5, 0.97), 0.0).rgb; let Edn = mix(vec3f(luma(Eg)), Eg, select(1.0, 0.3, standard));
  let pSun = phaseCloud(cosVS);
  let p1 = hgP(cosVS, 0.5);
  let rim = 0.8 * smoothstep(0.86, 0.985, cosVS);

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
      // Read at the size a marched texel has on the sheet, longer along the ray where it meets the sheet at a slant: read finer, a
      // streak narrower than that is hit by some rays and missed by the next, and comes out as a row of dashes (a phone's 165 rays
      // across the sky showed it plainly).
      let up0 = normalize(vec3f(p.x, EARTH_R + alt + p.y, p.z));
      let wide = 0.75 * tc * 2.0 * F.proj.y * CU.far.y / CU.res.y / sqrt(max(abs(dot(up0, dir)), 0.03));
      // A veil: patches some ten km across, each broken into finer ones only half as long again as they are wide and pushed about by the
      // coarser field, so that nothing in it is ruled (fibres nine times as long as wide read as brush strokes). How much there is varies
      // smoothly from nothing: three fields added and taken through one wide ramp, no field cut at a threshold.
      let bend = textureSampleLevel(baseT, linR, vec3f(al / 83000.0, 0.31, ac / 67000.0), 1.0).bg - vec2f(0.5, 0.42);
      let a1 = ac + bend.x * 11000.0; let l1 = al + bend.y * 9000.0;
      let f1 = textureSampleLevel(baseT, linR, vec3f(l1 / 21000.0, 0.63, a1 / 13000.0), clamp(log2(wide * 128.0 / 13000.0), 0.0, 5.0));
      let f2 = textureSampleLevel(baseT, linR, vec3f((l1 + (f1.g - 0.42) * 6000.0) / 6100.0 + bend.y, 0.17, (a1 + (f1.a - 0.42) * 6000.0) / 4300.0), clamp(log2(wide * 128.0 / 4300.0), 0.0, 5.0));
      let patchy = textureSampleLevel(baseT, linR, vec3f(qc.x / 121000.0 + 0.4, 0.83, qc.y / 97000.0), 1.0).b - 0.5;
      let much = sat(1.2 * cirAmt - 0.2 + 1.9 * patchy + 1.3 * (f1.b - 0.5) + 1.3 * (f2.b - 0.5) * smoothstep(-0.2, 0.2, 1.2 * cirAmt - 0.2 + 1.9 * patchy));
      let dens = 0.5 * much * much * max(0.5 + 1.6 * (f2.b - 0.4) + 0.8 * (f2.g - 0.42), 0.0);
      if (dens > 0.002) {
        let pr = vec3f(p.x, EARTH_R + alt + p.y, p.z); let up = normalize(pr);
        let muP = dot(up, dir);
        let tau = dens * 0.75 / max(abs(muP), 0.1);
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
    var prevEmpty = true; var tPrev = tStart; var skin = 0; var ask = 0.0; var used = 0; var nSkip = 0.0; var nNear = 0.0; var nLit = 0.0;
    var chord = 0.0; var tauIn = 0.0; var nIn = 0.0;
    var tauC = 0.0; var tauAge = 1000.0;                    // the optical depth toward the sun, kept for CU.lit.x lit steps past the first CU.lit.y in a cloud
    var nrmC = vec3f(0.0, 1.0, 0.0); var nrmAge = 1000.0;   // the surface normal, kept for CU.far.w lit steps (it costs eight atlas looks)
    // chord, tauIn: optical depth of the cloud ahead from where the ray entered it; accumulated since entry.
    var start = 0;
    if (phase == 2u) {
      start = i32(resume.y);
      t = bitcast<f32>(resume.z);
      tPrev = bitcast<f32>(resume.w);
    }
    for (var s = start; s < N; s++) {
      if (t >= tEnd || T < CU.far.z) { break; }
      used = s + 1;
      if (debug > 12.5 && debug < 13.5) { dbgC += select(select(vec3f(0.0, 0.0, 1.0), vec3f(0.0, 1.0, 0.0), t < 50000.0), vec3f(1.0, 0.0, 0.0), t < 12000.0) / f32(N); }   // 13: steps by distance: < 12 km, 12-50, beyond
      if (t > gapA && t < gapB) { t = gapB + dt * jit; prevEmpty = true; tPrev = gapB; if (t >= tEnd) { break; } }
      var kNow = k0;
      if (s >= N / 2) { kNow = max(k0, log(tEnd / t) / f32(N - s)); }
      dt = max(min(5.0 + 0.045 * t, dMin), t * kNow);
      let dtFull = dt;
      var p = dir * t;
      var h = heightOf(p, alt);
      var q = camAdv + p.xz;
      if (!standard && VU.c.x > 0.5 && skin == 0 && volIn(q, h)) {
        // Clear air by the baked volume: the distance from this texel's centre to the nearest occupied one, less the
        // two half-diagonals (this point in its cell, the cloud in its), and no further than the window's side
        // (beyond it the volume knows nothing).
        let N = VU.g.z;
        let ci = floor(vec3f(q.x / VU.g.x, (h - VU.b.x) / VU.g.y, q.y / VU.g.x));
        let sc = vec3i(i32(ci.x - N * floor(ci.x / N)), i32(ci.y), i32(ci.z - N * floor(ci.z / N)));
        let c0 = (VU.b.zw + 0.5 * N) * VU.g.x;
        let edge = 0.5 * N * VU.g.x - max(abs(q.x - c0.x), abs(q.y - c0.y));
        let free = min(sqrt(textureLoad(volD, sc, 0).r) - 2.0 * VU.e.y, edge);
        if (debug > 11.5 && debug < 12.5 && dot(dbgC, vec3f(1.0)) == 0.0) { dbgC = (vec3f(textureLoad(volF, sc, 0).r / 2000.0, textureLoad(volF, sc, 0).b * 0.5 + 0.01, sqrt(textureLoad(volD, sc, 0).r) / 2000.0)); }
        if (free > 0.0) { tPrev = t; prevEmpty = true; nSkip += 1.0; t += max(free, dt * 0.5); continue; }
      }
      let mu = (dot(p.xz, dir.xz) + (EARTH_R + alt + p.y) * dir.y) / (EARTH_R + h);
      var w = wxAt(q);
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
        if (!standard && CU.dens.z > 0.0) {
          let lo = CU.layer.z - 120.0; let hi2 = CU.layer.z + CU.layer.w + 260.0;
          var vs = 0.0;
          if (h > hi2) { vs = select(dt * 6.0, (h - hi2) / max(-mu, 1e-4), mu < 0.0); }
          else if (h < lo) { vs = select(dt * 6.0, (lo - h) / max(mu, 1e-4), mu > 0.0); }
          skip = min(skip, vs);
        }
        skip *= 0.9;
        // A ray above every cloud of its block of sky crosses the block in one step (a straight fall: the sphere only
        // makes it shallower). Looked up where the map's own distance is short.
        if ((standard || CU.dens.z <= 0.0) && skip < 1000.0 && t >= ask && h > CU.layer.x + 100.0) {
          let over = aboveTops(q, dir.xz, h - CU.layer.x, -mu);
          if (over > 0.0) { skip = max(skip, over); } else { ask = t - over; }
        }
        tPrev = t; prevEmpty = true; skin = 0; nSkip += 1.0;
        t += max(dt * 0.5, skip);
        continue;
      }
      // Where cloud can be, the field is read at the resolution of the picture (a pixel and a half of the march) until
      // a cloud is found, striding by the field's own distance to the surface; the entry is then bisected and the
      // first free paths inside (the visible skin) are taken at that resolution too, so erosion cells are resolved
      // and not averaged into a fringe. Past the skin: the full step, and the field at that step's resolution.
      let dtSkin = clamp(t * CU.pad.z, min(dtFull, 3.0), dtFull * 0.3);
      var sp = dtFull;
      if (skin > 0) { dt = dtSkin; sp = dtSkin; skin -= 1; } else if (prevEmpty) { sp = dtSkin; }
      var fine = sp < 90.0;
      // (CU.opt.y, perf: the coarse field first while searching clear air. The fine octaves move the surface out by
      // at most CU.opt.z metres (puffs reach 0.28 of their cell: 108 m over 200..12 m; billows 0.35 of amp x cell:
      // 70 m), so while the coarse distance is more than that, the fine field cannot be positive here and the ray
      // strides by what is left.)
      if (!standard && CU.opt.y > 0.5 && fine && skin == 0) {
        let dc0 = cloudDensity(q, h, w, sp, false);
        if (dc0 < -CU.opt.z) { tPrev = t; prevEmpty = true; nNear += 1.0; t += max(dtSkin * 2.0, (-dc0 - CU.opt.z) / 1.4); continue; }
      }
      // Phase 1 enqueues strictly positive first contacts. On resume
      // prevEmpty forces bisection, which replaces the density and its
      // material at the refined position before either is consumed.
      var d = 1.0;
      if (phase != 2u || s != start) { d = cloudDensity(q, h, w, sp, fine); }
      if (d <= 0.0) {
        // Clear air inside a column: the field is a distance (its slope is about 1; 1.4 for the squashed domes).
        tPrev = t; prevEmpty = true; skin = 0; nNear += 1.0; t += max(dtSkin * 3.0, -d / 1.4); continue;
      }
      if (phase == 1u) {
        let slot = atomicAdd(&queue.count, 1u);
        queue.rays[slot] = vec4u(id.x | (id.y << 16u), u32(s), bitcast<u32>(t), bitcast<u32>(tPrev));
        return;
      }
      if (prevEmpty) {
        // The ray entered a cloud in the last stride: find where, so the skin is lit where the eye sees it and the
        // silhouette is not a function of the step phase.
        var ta = tPrev; var tb = t;
        for (var b = 0; b < 4; b++) {
          if (tb - ta < 0.75 * dtSkin) { break; }              // under the picture's own resolution
          let tm = 0.5 * (ta + tb);
          let pm = dir * tm; let hm = heightOf(pm, alt); let qm = camAdv + pm.xz;
          if (cloudDensity(qm, hm, wxAt(qm), sp, fine) > 0.0) { tb = tm; } else { ta = tm; }
        }
        skin = i32(CU.pad.x);
        dt = dtSkin;
        t = tb + dt * 0.5 * jit;
        p = dir * t; h = heightOf(p, alt); q = camAdv + p.xz; w = wxAt(q);
        // The forward rim (R01): how much cloud lies ahead along the ray from here, six coarse looks over most of a
        // kilometre. Where the ray only grazes the cloud, the sun's light carried forward through it reaches the eye.
        // (r46: from 8 m with the coarse field, every rim came out the same width, a sticker's stroke. CU.opt.x, WIP: from the
        // pixel's footprint, through the fine field while the looks are short: the rim is as wide as the edge is
        // thin, wisps glow and solid edges do not.)
        let rimFine = !standard && CU.opt.x > 0.5;
        var cs = 0.0; var dc = select(8.0, max(t * CU.pad.z * 0.7, 1.0), rimFine); var tc = 0.0;
        let grow = select(2.2, 1.8, rimFine);
        // (Only toward the sun: elsewhere nothing of it reaches the eye.)
        for (var c = 0; c < select(select(6, 10, rimFine), 0, rim <= 0.0); c++) {
          let pc = dir * (t + tc + 0.5 * dc); let hc = heightOf(pc, alt); let qc = camAdv + pc.xz;
          if (!standard && VU.d.w > 0.5 && volIn(qc, hc)) { cs += textureSampleLevel(volF, linV, volUvw(qc, hc), 0.0).g * dc; tc += dc; dc *= grow; continue; }
          cs += max(cloudDensity(qc, hc, wxAt(qc), select(max(dc, 20.0), dc, rimFine), rimFine && dc < 90.0), 0.0) * dc;
          tc += dc; dc *= grow;
        }
        chord = cs * CU.dens.x; tauIn = 0.0; nrmAge = 1000.0; tauAge = 1000.0; nIn = 0.0;
        d = max(cloudDensity(q, h, w, sp, fine), 0.01);
      }
      prevEmpty = false; nLit += 1.0;
      if (debug > 7.5 && debug < 8.5 && front < 0.0) { dbgC = vec3f(gBody, 1.0 - gBody, 0.2); }
      if (debug > 10.5 && debug < 11.5 && front < 0.0) { dbgC = vec3f(min(t / 5000.0, 1.0), fract(t / 500.0), 0.0); }   // 11: distance to the first cloud, r = t / 5 km, g = t mod 500 m
      let vis = 0.25 + 0.75 * gVis; let instV = gInst; let bodyV = gBody; let oldV = gOld; let nearR = gNear.z;   // (a cleft is never as dark as six straight rays say: light comes round its corners; the light march below overwrites these)
      if (debug > 1.5 && debug < 2.5 && front < 0.0) { dbgC = textureSampleLevel(baseT, linR, vec3f(q.x, h, q.y) / CU.shape.x, 0.0).rgb * 0.05; }
      if (debug > 0.5 && debug < 1.5) { dbgC += vec3f(0.002); }
      // Extinction: physical near the eye; where a step is longer than a few free paths the cloud is opaque within
      // it either way, so the optical depth per step is capped (keeps far clouds from being lit at a dead depth).
      let sig0 = CU.dens.x;
      // Optical size of the cloud here (sizeG, R01): column radius times extinction; the far field's bodies are big.
      // (Not below the smallest cloud the fit saw, tR 25: production's humilis go down to tR 8, and extrapolated there
      // the term took most of their light, r45.)
      let gS = select(sizeG(max(sig0 * max(instV.a.z, instV.b.z), 25.0)), 1.0, bodyV > 0.5 || max(instV.a.z, instV.b.z) <= 0.0);
      let msK = mix(CU.light.x, 1.0, bodyV);           // (CU.light.xy are the modelled clouds')
      let sig = d * min(sig0, CU.misc.w / dt);
      let Tstep = exp(-sig * dt);
      let hKm = max(h * 0.001, 0.0005);
      let up = normalize(vec3f(p.x, EARTH_R + alt + p.y, p.z));
      let Esun = sunTrans(transT, linC, hKm, dot(up, sun));
      var S = vec3f(0.0);
      if (luma(Esun) > 1e-5) {
        // Each look toward the sun is a march of its own, most of the pass's cost. Behind the skin the light changes
        // slowly from step to step (and counts by what transmittance is left): one look serves CU.lit.x steps.
        if (tauAge >= select(1.0, CU.lit.x, nIn >= CU.lit.y)) { tauC = sunTau(q, h, max(30.0, dtFull * 0.4), jit, oldV); tauAge = 0.0; }
        tauAge += 1.0; nIn += 1.0;
        let tau = tauC;
        // First scattering with the droplet phase function; then the low orders that stay near the surface, as an
        // isotropic source with the same attenuation (which is what makes a face turned from the sun darker than one
        // turned to it: Lommel-Seeliger); then two slower, broader octaves and a deep one for the glow inside
        // (Wrenninge's octaves; the weights sum to the fluence a conservative medium holds near its lit surface).
        // (Light that has gone deep has lost the low sun's colour to the eye: it is mixed with the sky's that came in all
        // round. CHOSEN: with the sun's own colour the shaded flanks of a winter afternoon were dark tan, where photographs have grey.)
        // The deepest octave falls as the two-stream limit of a cloud that absorbs nothing, 1 / (1 + 3/4 (1 - 0.85) tau), and
        // not as the fit's exponential, too bright a hundred metres in and black behind a tower. (A deck keeps the fit.)
        let deep = 0.75 * (1.0 - exp(-0.15 * tau)) * (1.0 - bodyV); let open = 0.4 + 0.6 * vis.x;
        let tail = open * (1.0 - bodyV) * MS_FIT[11] * gS * (1.0 / (1.0 + 0.1125 * tau) - exp(-0.03 * tau)) / (4.0 * PI);
        S += Esun * pSun * exp(-tau) + mix(Esun, luma(Esun) * vec3f(0.94, 1.0, 1.1), deep) * msK * (msFit(tau, p1, open, gS) + tail);
        // The forward rim (the lab's term 15): HG 0.8 through the cloud still ahead of this point along the ray.
        // (The phase held at its value 20 degrees off the sun, the closest the fit saw: nearer the sun it drew every
        // cloud with a neon outline, r45 among3.)
        // (And only there: a silver lining is seen within some 30 degrees of the sun. Without the fade every cloud of the sky was outlined.)
        if (rim > 0.0) { S += Esun * msK * MS_FIT[10] * rim * hgP(min(cosVS, 0.94), 0.8) * exp(-max(chord - tauIn, 0.0)); }
        // The face's own orientation to the sun (the lab's term 9, fitted): lit faces squarely to the sun are brighter
        // than the optical depth alone says (side light: lit tercile 0.72 -> 0.92 of the path tracer, F03). The far
        // field has no normal: its mean, 0.3.
        if (nrmAge >= CU.far.w) {
          // Far-field lighting uses the fixed angular means below.
          if (bodyV <= 0.5 || CU.far.w > 1.0) { nrmC = specNormal(q, h - CU.layer.x, instV); }
          nrmAge = 0.0;
        }
        nrmAge += 1.0;
        let nrm = nrmC;
        let ns = select(sat(dot(nrm, sun)), 0.3, bodyV > 0.5);
        S += Esun * msK * (MS_FIT[8] + MS_FIT[12] * gS) * ns * exp(-0.1 * tau) / PI;
        // Lommel-Seeliger on the same normal (the lab's term 10, F05): a face lit squarely and seen obliquely glows.
        let mv = select(sat(-dot(nrm, dir)), 0.5, bodyV > 0.5);
        S += Esun * msK * MS_FIT[9] * ns / (ns + mv + 0.05) * exp(-0.1 * tau) / PI;
        if (debug > 8.5 && debug < 10.5 && front < 0.0) { dbgC = select(specNormal(q, h - CU.layer.x, instV) * 0.5 + 0.5, vec3f(ns), debug > 9.5); }
        if (debug > 2.5 && debug < 3.5) { dbgC += T * (1.0 - Tstep) * vec3f(tau / 40.0); }
      }
      // The underside of a wide cloud stands in the shade of all that is above it, wider than the six baked rays and the fit's lone cloud say:
      // photographs have such a base at two fifths of its crown and less (CHOSEN), and a dissolving one hardly darker than its top.
      let below = 1.0 - 0.5 * (1.0 - smoothstep(30.0, 60.0 + 0.45 * nearR, h - CU.layer.x)) * smoothstep(250.0, 900.0, nearR) * (1.0 - oldV) * (1.0 - bodyV);
      if (debug > 4.5) { S = vec3f(0.0); }
      // Ambient: the sky's irradiance from above through what is overhead, the ground's and the low air's from below.
      let hr = h - CU.layer.x;
      let topH = max(w.g * CU.layer.y, (CU.layer.z + CU.layer.w * w.b - CU.layer.x) * step(0.01, w.b));
      let tauUp = sig0 * d * max(topH - hr, 0.0) * 0.5;
      let tauDn = sig0 * d * max(hr, 0.0) * 0.5;
      // (In a modelled cloud the baked visibility says how much of each reaches the point through the cloud itself.)
      // (Mean radiance = irradiance / pi; the fitted weights are the lab's terms 5 and 6. Where no modelled cloud is,
      // vis is 1 and the column above and below the point stands in for it.)
      S += (Eup * (MS_FIT[4] + MS_FIT[13] * gS) * (0.75 * exp(-0.09 * tauUp) + 0.25 * exp(-0.6 * tauUp)) * vis.x + Edn * (MS_FIT[5] + MS_FIT[13] * gS) * exp(-0.12 * tauDn) * vis.y) * (mix(CU.light.y, 1.0, bodyV) / PI);
      // Energy-conserving integration of the step; the air between the eye and the step dims it and adds its own light
      // in proportion to the opacity gained here (integration by parts of the air's in-scatter behind the cloud).
      if (debug > 3.5 && debug < 4.5) { S = S - S; }
      let Sint = S * below * (1.0 - Tstep);
      // (Its own colour kept only by half: the light that air scatters out of the path on the way is mostly scattered on toward the eye by the haze
      // about it. With all of it the far rows were yellow-green on a grey-blue horizon, where photographs have them grey-white.)
      let Tc = airT(dir, t, alt); let Ta = mix(Tc, vec3f(luma(Tc)), 0.5 * smoothstep(4000.0, 25000.0, t));
      let ap = apLut(apT, linC, uv, t);
      let far = smoothstep(6000.0, 20000.0, t);
      let inFar = skyS.rgb * clamp((1.0 - luma(Ta)) / max(1.0 - skyS.a, 1e-3), 0.0, 1.0);
      // Over a city (update's under): the air below a closed deck is in its shade, as the ground's own air is (the composite's rays), so the two meet at the horizon.
      let inS = mix(ap.rgb, inFar, far) * (1.0 - 0.31 * CU.lit.z * far);
      let gain = T * (1.0 - Tstep);
      L += T * Ta * Sint + gain * inS;
      if (front < 0.0) { front = t; }
      wd += gain * t; ws += gain;
      tauIn += sig * dt;
      T *= Tstep;
      tPrev = t;
      t += dt;
    }
    if (debug > 7.5) { } else if (debug > 6.5) { dbgC = vec3f(nSkip, nNear, nLit) / f32(N); } else if (debug > 5.5) { let u = f32(used) / f32(N); dbgC = vec3f(select(0.0, 1.0, used >= N && T >= 0.004 && t < tEnd), u, 0.0); }
    usedN = used;
    if (T < CU.far.z) { T = 0.0; }
  }
  if (cirT > 0.0 && !cirFirst) {
    L += T * cirL; wd += T * cirA * cirT; ws += T * cirA; if (front < 0.0) { front = cirT; }
    T *= 1.0 - cirA;
  }
  let A = 1.0 - T;
  let mean = select(0.0, wd / max(ws, 1e-6), ws > 0.0);
  o.color = vec4f(L, T);
  // Distances in km, weighted by opacity so they filter correctly.
  // Crepuscular rays: how much of the air's in-scattered light along this ray comes from air in a cloud's shadow,
  // within 4 km and within 40 km (the composite takes that share back out of what the scene's aerial perspective
  // put in). Seven looks at the shadow maps, spaced geometrically, weighted by the froxel volume's own increments.
  var gN = 0.0; var gF = 0.0;
  if (CU.pad.w > 0.0 && CSU.on.x > 0.5) {
    var tMaxG = 40000.0;
    if (alt > 0.0 && tGnd.x > 0.0) { tMaxG = min(tMaxG, tGnd.x); }
    var prevL = 0.0; var acc = 0.0; var accN = 0.0; var lN = 0.0; var ta = 0.0;
    for (var k = 0; k < 7; k++) {
      let tb = 60.0 * pow(tMaxG / 60.0, (f32(k) + 1.0) / 7.0);
      let pg = dir * mix(ta, tb, 0.25 + 0.5 * jit);   // (half a step's jitter: the whole of it showed as grain on a clear sky)
      let V = exp(-cloudShadowTau(F.camPos.xz + pg.xz, heightOf(pg, alt)));
      let lb = luma(apLut(apT, linC, uv, tb).rgb);
      acc += max(lb - prevL, 0.0) * (1.0 - V);
      prevL = max(prevL, lb);
      if (tb <= 4000.0 || k == 0) { accN = acc; lN = prevL; }
      ta = tb;
    }
    gF = acc / max(prevL, 1e-9) * CU.pad.w; gN = accN / max(lN, 1e-9) * CU.pad.w;
  }
  o.aux = vec4f(max(front, 0.0) * 0.001 * A, mean * 0.001 * A, gN, gF);
  if (debug > 0.5 && debug < 3.5) { o.color = vec4f(dbgC, T); }
  // Views 6 and 7 are for marchStats() (read back, not looked at): 7 = the share of the step budget spent skipping
  // outside columns, searching clear air inside them, and in cloud; a = the share used in all.
  if (debug > 5.5) { o.color = vec4f(dbgC, f32(usedN) / f32(N)); }
  textureStore(colorOut, vec2i(id.xy), o.color);
  textureStore(auxOut, vec2i(id.xy), o.aux);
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
// The march takes one of the K x K output pixels a march texel covers each frame (K = CU.far.y: 2, a quarter of
// the pixels a frame; 4, a sixteenth, Nubis-style), in an ordered-dither sequence so each frame's are spread out.
fn subOff(f: u32) -> vec2f {
  var b16 = array<u32, 16>(0u, 10u, 2u, 8u, 5u, 15u, 7u, 13u, 1u, 11u, 3u, 9u, 4u, 14u, 6u, 12u);
  if (CU.far.y > 2.5) { let b = b16[f % 16u]; return vec2f(f32(b % 4u), f32(b / 4u)); }
  return bayer(f % 4u);
}
@fragment fn fs(i: FsOut) -> ResOut {
  var o: ResOut;
  let px = floor(i.pos.xy);
  let K = CU.far.y;
  let off = subOff(u32(F.misc.y));
  let block = floor(px / K);
  let fresh = all(px - block * K == off);
  let qres = CU.res.zw;
  // This frame's samples sit at positions K b + off + 0.5: interpolate them at this pixel.
  let uvq = ((px - off) / K + 0.5) / qres;
  var cur = textureSampleLevel(curT, linC, uvq, 0.0);
  var curAux = textureSampleLevel(curAuxT, linC, uvq, 0.0);
  let bi = vec2i(block); let qmax = vec2i(qres) - 1;
  if (fresh) { cur = textureLoad(curT, bi, 0); curAux = textureLoad(curAuxT, bi, 0); }
  // Views 6 and 7 (the step budget) are counts, not light: shown as false colour, opaque, with no history, marked
  // for the composite by a negative alpha. (They used to go through as radiance with the budget share as
  // transmittance: the auto exposure ran to its ceiling on the dark frame and the picture went black but for the
  // horizon showing through; dividing by the exposure instead underflows f16 at that ceiling.)
  if (CU.misc.y > 5.5) {
    let s = textureLoad(curT, bi, 0);
    if (CU.misc.y > 7.5) { o.color = vec4f(s.rgb * 0.8, -1.0); o.aux = vec4f(0.0); return o; }   // 8: far-field body (red) or modelled (green) at the first hit
    // 7: how the steps the ray took split between skipping, searching and lighting (r, g, b), bright by the share used
    var rgb = select(s.rgb / max(s.r + s.g + s.b, 1e-5) * (0.15 + 0.85 * sqrt(sat(s.a))), vec3f(0.04), s.a <= 0.0);   // grey: the ray never meets the shell
    if (CU.misc.y < 6.5) {                                       // 6: share of the budget used, magenta where it ran out
      rgb = select(mix(vec3f(0.02, 0.05, 0.25), vec3f(0.1, 0.9, 0.3), sat(s.a * 2.0)), mix(vec3f(0.1, 0.9, 0.3), vec3f(1.0, 0.85, 0.1), sat(s.a * 2.0 - 1.0)), s.a > 0.5);
      if (s.r > 0.5) { rgb = vec3f(1.0, 0.0, 1.0); }
    }
    o.color = vec4f(rgb, -1.0); o.aux = vec4f(0.0); return o;   // a < 0: display-referred, the composite writes it as is
  }
  // Neighbourhood bounds of this frame's samples (3 x 3 quarter-res texels).
  var lo = vec4f(1e9); var hi = vec4f(-1e9);
  for (var y = -1; y <= 1; y++) { for (var x = -1; x <= 1; x++) {
    let s = textureLoad(curT, clamp(bi + vec2i(x, y), vec2i(0), qmax), 0);
    lo = min(lo, s); hi = max(hi, s);
  } }
  // Where this piece of cloud was last frame: its opacity-weighted mean distance along the ray, minus the wind's drift.
  let uv = (px + 0.5) / CU.res.xy;
  let ndc = vec2f(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0) - F.jitter.zw;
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

const COMPOSITE_FS = FRAME_WGSL + ATMOS_WGSL + /* wgsl */`
@group(0) @binding(0) var<uniform> F: Frame;
@group(0) @binding(1) var cloudT: texture_2d<f32>;
@group(0) @binding(2) var auxT: texture_2d<f32>;
@group(0) @binding(3) var depthT: texture_depth_2d;
@group(0) @binding(4) var linC: sampler;
@group(0) @binding(5) var apT: texture_3d<f32>;
@fragment fn fs(i: FsOut) -> @location(0) vec4f {
  let uv = i.pos.xy * F.res.zw;
  // The picture is half the size of this target: between its texels the weights go by a smooth step and not a straight line, which keeps an
  // edge within a pixel or two for no further look.
  let cs = vec2f(textureDimensions(cloudT)); let ct = uv * cs - 0.5; let cf = fract(ct);
  let c = textureSampleLevel(cloudT, linC, (floor(ct) + 0.5 + cf * cf * (3.0 - 2.0 * cf)) / cs, 0.0);
  let aux = textureSampleLevel(auxT, linC, uv, 0.0);
  if (c.a < -0.5) { return vec4f(c.rgb, 0.0); }   // a debug view (resolve): display-referred, opaque
  let A = 1.0 - c.a;
  if (A < 1e-4 && luma(c.rgb) < 1e-7 && aux.w < 1e-3) { discard; }
  var frac = 1.0;
  var zm = 40000.0;
  let depth = textureLoad(depthT, vec2i(i.pos.xy), 0);
  if (depth > 0.0) {
    // How much of the cloud along this ray lies in front of the surface here.
    let ndc = vec2f(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0) - F.jitter.zw;
    let z = F.misc.z / depth * length(vec3f(ndc.x * F.proj.x, ndc.y * F.proj.y, 1.0)) * 0.001;
    let front = aux.x / max(A, 1e-4); let mean = aux.y / max(A, 1e-4);
    frac = select(1.0 - exp(-(z - front) / max(mean - front, 1e-4)), 0.0, z <= front);
    zm = min(z * 1000.0, 40000.0);
  }
  // Crepuscular rays: the share of the air light in front of this pixel that shadowed air would not have sent.
  let g = mix(aux.z, aux.w, smoothstep(2500.0, 12000.0, zm));
  let shade = apLut(apT, linC, uv, zm).rgb * g * (1.0 - A * frac);
  let Lc = min((c.rgb * frac - shade) * F.sunE.rgb * F.sunE.w, vec3f(400.0));
  return vec4f(Lc, 1.0 - A * frac);
}`;

export const WGSL = { ...Object.fromEntries(Object.entries(NOISE_WGSL).map(([k, v]) => ["noise-" + k, v])), "weather-place": WX_WGSL.place, "weather-gen": WX_WGSL.gen, "weather-tops": WX_WGSL.tops, shadow: SHADOW_CS, march: MARCH_CS, resolve: RESOLVE_FS, composite: COMPOSITE_FS };
// Light and normals kept over three lit steps behind the first two of a cloud, coarser looks toward the sun far away,
// and the march done at 2 % transmittance: a quarter fewer density looks, and slightly further from the converged
// picture (FLIP 0.064 against 0.060 for high), so high goes without. Each tier states all of it: setTier is live.
const FULL = { nrmEvery: 1, lightEvery: 1, lightSkin: 1e9, lightLod: 0, tEnd: 0.004 };
// high: the light a little cheaper where it cannot be seen (a normal serves two steps; past 7 km, where the step toward the sun
// is longer than 45 m, no billow-scale looks and half the coarse ones).
const NEAR = { nrmEvery: 2, lightEvery: 2, lightSkin: 3, lightLod: 45, tEnd: 0.025 };
const REUSE = { nrmEvery: 3, lightEvery: 3, lightSkin: 2, lightLod: 100, tEnd: 0.02 };
export const CLOUD_TIERS = {
  ultra: { div: 4, hf: 4, steps: 384, lightSteps: 8, skin: 12, gCap: 0.95, ...FULL },
  high: { div: 4, hf: 2, steps: 160, lightSteps: 5, skin: 6, gCap: 0.9, ...NEAR },
  medium: { div: 4, hf: 2, steps: 128, lightSteps: 5, skin: 6, gCap: 0.9, ...REUSE },
  low: { div: FIT_NAME === "phone" ? 4 : 5, hf: 2, steps: 96, lightSteps: 4, skin: 4, gCap: 0.9, ...REUSE },
};
export const PASS_NAMES = ["cloud-shadow", "cloud-volume", "cloud-march", "cloud-resolve", "cloud-composite"];

export async function createClouds(gpu, frameBuffer, atmo, { depthView, hdrView = null, width, height, weather = "scattered", quality = {}, late = false }) {
  const { device } = gpu;
  const F16 = "rgba16float";
  let hw = 0, hh = 0, qw = 0, qh = 0;
  const U = GPUTextureUsage;
  const mk = (label, w, h, layers = 1, target = U.RENDER_ATTACHMENT) => device.createTexture({ label, format: F16, size: [w, h, layers], usage: target | U.TEXTURE_BINDING | U.COPY_SRC });
  const noise = await createCloudNoise(gpu);
  const wx = await createWeatherMap(gpu);
  // `late`: nothing is drawn until finish() has made the specimens.
  const spec = await createSpecimens(gpu, noise, { late });
  let ready = !late;
  const shadowT = mk("cloud shadow", SHADOW_N, SHADOW_N, 4, U.STORAGE_BINDING);
  const stripBuf = device.createBuffer({ size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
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
  const pShadow = device.createComputePipeline({ label: "cloud shadow", layout: "auto",
    compute: { module: await shader(gpu, "cloud shadow", SHADOW_CS), entryPoint: "shadow", constants: { steppedEye: true } } });
  const marchModule = await shader(gpu, "cloud march", MARCH_CS);
  const pMarch = [0, 1, 2].map(phase => device.createComputePipeline({ label: "cloud march " + phase, layout: "auto",
    compute: { module: marchModule, entryPoint: "march", constants: { phase, standard: phase !== 0 } } }));
  const pResolve = await fullscreenPipeline(gpu, "cloud resolve", RESOLVE_FS, [F16, F16]);
  const pComposite = await fullscreenPipeline(gpu, "cloud composite", COMPOSITE_FS, [{ format: F16, blend: blendOver }]);

  // The cloud volume (VOL_FIELD_CS, VOL_LIGHT_CS): two 3D textures, the bake's pipelines, and up to VOL_JOBS regions
  // a frame, each with its own small uniform.
  const volTex = (label) => device.createTexture({ label, format: F16, dimension: "3d", size: [VOL_N, VOL_NY, VOL_N], usage: U.STORAGE_BINDING | U.TEXTURE_BINDING | U.COPY_SRC });
  const linV = device.createSampler({ minFilter: "linear", magFilter: "linear", addressModeU: "repeat", addressModeV: "clamp-to-edge", addressModeW: "repeat" });
  const VUf = new Float32Array(20);
  const vuBuf = device.createBuffer({ size: VUf.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const VOL_JOBS = 4;
  const brBufs = Array.from({ length: VOL_JOBS }, () => device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }));
  const cs = async (label, code, entryPoint) => device.createComputePipeline({ label, layout: "auto", compute: { module: await shader(gpu, label, code), entryPoint } });
  const pVolF = await cs("cloud volume field", VOL_FIELD_CS, "field"), pVolL = await cs("cloud volume light", VOL_LIGHT_CS, "light");
  const pVolE = await cs("cloud volume edt", VOL_EDT_CS, "edt");
  const edtTex = (label) => device.createTexture({ label, format: "r32float", dimension: "3d", size: [VOL_N, VOL_NY, VOL_N], usage: U.STORAGE_BINDING | U.TEXTURE_BINDING });
  const axBufs = [0, 1, 2].map((a) => { const b = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }); device.queue.writeBuffer(b, 0, new Float32Array([a, 0, 0, 0])); return b; });
  const FB = { binding: 0, resource: { buffer: frameBuffer } }, CB = { binding: 1, resource: { buffer: cuBuf } };
  const dens = [FB, CB, { binding: 2, resource: wx.view }, { binding: 3, resource: noise.base.createView() }, { binding: 4, resource: noise.detail.createView() }, { binding: 5, resource: linC }, { binding: 6, resource: linR },
    { binding: 14, resource: wx.instViews[0] }, { binding: 15, resource: wx.instViews[1] }, { binding: 16, resource: spec.view }, { binding: 17, resource: wx.instViews[2] }];
  // Disjoint front/back views allow the compute pass to read only completed strips.
  const maps = [0, 2].map(baseArrayLayer => shadowT.createView({ dimension: "2d-array", baseArrayLayer, arrayLayerCount: 2 }));
  const gShadow = maps.map((map, i) => device.createBindGroup({ layout: pShadow.getBindGroupLayout(0), entries: [...dens,
    { binding: 30, resource: wx.topsView }, { binding: 18, resource: map }, { binding: 19, resource: maps[1 - i] }, { binding: 20, resource: { buffer: stripBuf } }] }));
  const VB = { binding: 19, resource: { buffer: vuBuf } };
  // The volume bake is optional. Keep legal bindings for the ordinary
  // march without allocating the 96 MiB field, light and distance grids.
  const empty = format => device.createTexture({ label: "unused cloud volume", dimension: "3d",
    format, size: [1, 1, 1], usage: U.TEXTURE_BINDING });
  let volFT = null, gVolF, gVolE, gVolL;
  let fieldView = empty(F16).createView(), lightView = fieldView, distanceView = empty("r32float").createView();
  function ensureVolume() {
    if (volFT) return;
    volFT = volTex("cloud volume field");
    const volLT = volTex("cloud volume light");
    const volDA = edtTex("cloud volume distance"), volDB = edtTex("cloud volume distance (pass)");
    fieldView = volFT.createView();
    lightView = volLT.createView();
    distanceView = volDA.createView();
    gVolF = brBufs.map((b) => device.createBindGroup({ layout: pVolF.getBindGroupLayout(0), entries: [...dens, VB, { binding: 20, resource: { buffer: b } }, { binding: 21, resource: volFT.createView() }] }));
    // Axis x: occupancy -> A; y: A -> B; z: B -> A (the march reads A).
    gVolE = [[volFT, volDB, volDA], [volFT, volDA, volDB], [volFT, volDB, volDA]].map(([o, i, out], a) => device.createBindGroup({ layout: pVolE.getBindGroupLayout(0), entries: [VB, { binding: 20, resource: { buffer: axBufs[a] } },
      { binding: 26, resource: o.createView() }, { binding: 27, resource: i.createView() }, { binding: 28, resource: out.createView() }] }));
    gVolL = brBufs.map((b) => device.createBindGroup({ layout: pVolL.getBindGroupLayout(0), entries: [CB, { binding: 5, resource: linC }, VB, { binding: 20, resource: { buffer: b } },
      { binding: 22, resource: volFT.createView() }, { binding: 23, resource: volLT.createView() }, { binding: 24, resource: linV }, { binding: 11, resource: shadowView }, { binding: 13, resource: { buffer: csBuf } }] }));
    if (marchTex) bindMarch();
  }
  const marchInputs = [...dens,
    { binding: 7, resource: atmo.trans.createView() }, { binding: 8, resource: atmo.sky.createView() }, { binding: 9, resource: atmo.ap.createView() },
    { binding: 10, resource: atmo.irr.createView() }, { binding: 11, resource: shadowView }, { binding: 12, resource: atmo.linWrapU }, { binding: 13, resource: { buffer: csBuf } },
    VB, { binding: 24, resource: linV }, { binding: 30, resource: wx.topsView }];
  // What depends on the output's size: the quarter-resolution march targets, the half-resolution history, and the
  // groups that read them and the scene's depth. resize() rebuilds them (the noise, weather and shadow maps stay).
  let sized = [], marchTex = null, queue, gMarch, histViews, gResolve, gComposite;
  let marchView, marchAuxView;
  function bindMarch() {
    gMarch = pMarch.map(p => device.createBindGroup({ layout: p.getBindGroupLayout(0), entries: [...marchInputs,
      { binding: 22, resource: fieldView }, { binding: 25, resource: lightView }, { binding: 26, resource: distanceView },
      { binding: 29, resource: { buffer: queue } },
      { binding: 27, resource: marchView }, { binding: 28, resource: marchAuxView }] }));
  }
  let targets = null;
  function resize(next) {
    const { depthView, hdrView: hv = null, width, height } = targets = next;
    for (const t of sized) t.destroy();
    // The march is 1 / div of the render size each way; the history (and so the picture) twice that.
    qw = Math.ceil(width / Qd.div); qh = Math.ceil(height / Qd.div); hw = qw * Qd.hf; hh = qh * Qd.hf;
    const marchT = mk("cloud march", qw, qh, 1, U.STORAGE_BINDING), marchAuxT = mk("cloud march aux", qw, qh, 1, U.STORAGE_BINDING);
    const hist = [0, 1].map((k) => ({ color: mk("cloud hist" + k, hw, hh), aux: mk("cloud hist aux" + k, hw, hh) }));
    sized = [marchT, marchAuxT, ...hist.flatMap((h) => [h.color, h.aux])]; marchTex = marchT;
    marchView = marchT.createView(); marchAuxView = marchAuxT.createView();
    queue = device.createBuffer({ label: "cloud hits", size: 16 + qw * qh * 16, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    sized.push(queue);
    bindMarch();
    histViews = hist.map((h) => ({ color: h.color.createView(), aux: h.aux.createView() }));
    gResolve = [0, 1].map((k) => device.createBindGroup({ layout: pResolve.getBindGroupLayout(0), entries: [FB, CB,
      { binding: 2, resource: marchView }, { binding: 3, resource: marchAuxView }, { binding: 4, resource: histViews[1 - k].color }, { binding: 5, resource: histViews[1 - k].aux }, { binding: 6, resource: linC }] }));
    gComposite = [0, 1].map((k) => device.createBindGroup({ layout: pComposite.getBindGroupLayout(0), entries: [FB,
      { binding: 1, resource: histViews[k].color }, { binding: 2, resource: histViews[k].aux }, { binding: 3, resource: depthView }, { binding: 4, resource: linC }, { binding: 5, resource: atmo.ap.createView() }] }));
    hdrView = hv ?? hdrView; histValid = false;
  }

  let flip = 0, histValid = false, lastAdv = [0, 0], frames = 0;
  let shStrip = 0, shLayer = 0, shBack = null, shFront = null, cut = false;
  const state = { ...DEFAULT_STATE };
  // Quality. tier "ultra" (the look-dev default) marches at quarter resolution, one of each 4 x 4 pixels a frame
  // (Nubis-style, hf 4), and resolves at full (2.6x cheaper than half resolution, FLIP 0.03 against it; p03, v03);
  // "high" marches at quarter resolution with a third of the steps (the frame-budget tier, to be earned back).
  // "medium" and "low" march fewer steps and reuse the light, on a render scale of 0.8 and 0.55 (renderer.js tierScale):
  // half and a seventh of high's work. (A sixteenth of the pixels a frame, hf 4, smeared the edges at these sizes.)
  const Qd = { lwc: [0, 0.667, 0.4, 3.0], thin: 1, tEnd: 0.004, nrmEvery: 1, lightEvery: 1, lightSkin: 1e9, rimFine: 0, vol: 0, volLight: 0, volFrom: 0, volRim: 0, lightLod: 0, otherCap: 1, volTexel: 96, coarseFirst: 0, fineMargin: 120, lightFine: 3, minStep: 36, growth: 0.014, tauCap: 3.0, ramp: 4, billow: 0.28, soft: 12, ms: 1.25, ambient: 2.0, farShadow: 1.0, sigma: 0.05, blend: 0.22, rays: 0.55, on: true,
    ...CLOUD_TIERS[quality.tier ?? "ultra"], ...quality };

  // The core's thermals (web/wx/thermals.js), when the air has them: the humilis sit on its living updrafts, the
  // bigger clouds cluster where they are strong, the base is its condensation level and the depth its mixed layer's.
  // The core frame (north, east m from the start) is the world's (x east, z south) shifted by conv.world (m: where
  // the core's origin is in world x, z; default 0, 0). The wind that carries the field is the thermals' drift, so a
  // cloud stays over its updraft. The field is redrawn as updrafts are born and die (every 30 s of sim time).
  let conv = null, thField = null, thKey = "";
  function setConvection(c, { world = [0, 0], t0 = 0 } = {}) {
    conv = c ? { ...c, world, t0 } : null; thField = c ? createThermals(c) : null; thKey = "";
    if (!conv) { wx.setThermals(null); histValid = false; return; }
    const [dn, de] = c.drift, spd = Math.hypot(dn, de);
    state.wind = [((Math.atan2(de, dn) * 180 / Math.PI) + 180 + 360) % 360, spd];
    state.base = c.cloudBase;
    histValid = false;
  }
  function thermalsFor(camQ, time) {
    const t = time + conv.t0, N = wx.TH_N, cell = thField.cell;
    const ox = conv.world[0] - state.offset[0], oz = conv.world[1] - state.offset[1];
    const camN = oz - camQ[1], camE = camQ[0] - ox;
    const i0 = Math.floor(camN / cell) - N / 2, j0 = Math.floor(camE / cell) - N / 2;
    const key = [i0, j0, Math.floor(t / 30)].join();
    if (key === thKey) return;
    thKey = key;
    const data = new Float32Array(N * N * 4), dn = conv.drift[0] * t, de = conv.drift[1] * t;
    for (let a = 0; a < N; a++) for (let b = 0; b < N; b++) {
      const u = thField.updraft(i0 + a, j0 + b, t), o = (a * N + b) * 4;
      data[o] = u.centre[1] - de + ox; data[o + 1] = -(u.centre[0] - dn) + oz; data[o + 2] = u.strength > 0.05 ? u.strength : 0;
    }
    const depth = Math.max(conv.elevation + conv.zi * 1.15 - conv.cloudBase, 50);
    wx.setThermals({ data, cell, i0, j0, origin: [ox, oz], depth, key });
  }
  function setWeather(w) {
    if (typeof w === "string") { if (PRESETS[w]) Object.assign(state, PRESETS[w], { preset: w }); else if (w === "off") Qd.on = false; }
    else if (w) Object.assign(state, w);
    histValid = false; shFront = null; shStrip = 0;
  }
  setWeather(weather);
  if (depthView) resize({ depthView, hdrView, width, height });

  const RAD = Math.PI / 180;
  const slid = [0, 0];     // how far W's origin has gone since the start (slide)
  /** The weather map for this eye and time. Returns what the rest of a frame's update needs of it. */
  function weatherFor({ eye, seaY, time }, prof, later) {
    const alt = eye[1] - seaY;
    // Wind: meteorological "from" direction, degrees true; W is x east, z south.
    const to = (state.wind[0] + 180) * RAD, wdir = [Math.sin(to), -Math.cos(to)];
    const adv = [wdir[0] * state.wind[1] * time + state.offset[0] + slid[0], wdir[1] * state.wind[1] * time + state.offset[1] + slid[1]];
    const shell = shellThickness(state);
    if (conv) thermalsFor([eye[0] - adv[0], eye[2] - adv[1]], time);
    wx.update([eye[0] - adv[0], eye[2] - adv[1]], alt, state, shell, prof, later);
    return { alt, wdir, adv, shell };
  }
  /** The same before the first picture, a job at a time with `rest()` (a promise) between them, so that the chip never gets all of it at once. */
  async function prepare(view, rest) { const jobs = []; weatherFor(view, null, jobs); for (const go of jobs) { go(); await rest(); } }
  function update({ eye, seaY, time, sun, tanY = 0.364, under = 0 }, prof) {
    const { alt, wdir, adv, shell } = weatherFor({ eye, seaY, time }, prof);
    const r = wx.rects();
    for (let k = 0; k < 3; k++) CUf.set(r[k], k * 4);
    CUf.set([adv[0], adv[1], lastAdv[0], lastAdv[1]], 12);
    CUf.set([state.base, shell, state.deckBase, state.deckThick], 16);
    CUf.set([Qd.sigma * state.density, state.cover > 0.001 || state.towers > 0.001 ? 1 : 0, state.deck > 0.001 ? 0.8 : 0, state.cirrus], 20);
    CUf.set([6000, 400, Qd.billow, Qd.soft], 24);
    CUf.set([wdir[0], wdir[1], state.shear, time], 28);
    CUf.set([hw, hh, qw, qh], 32);
    CUf.set([Qd.steps, Qd.lightSteps, Qd.minStep, Qd.growth], 36);
    const hBot = Math.min(state.base, state.deck > 0.001 ? state.deckBase : 1e9) - 80, hTop = state.base + shell + 900;
    // The shadow maps are redrawn a strip a frame into the pair of layers not in use; what a pass of strips is drawn
    // with (where the maps sit, the sun's slope, the wind's drift) is fixed when it starts.
    // The maps lie in the field's own frame, which drifts with the wind: a map stays right as the clouds move on, the
    // lookup shifts it by the drift since (writeShadowU), and the next one repeats all of it that it still covers.
    const eyeAdv = [eye[0] - adv[0], eye[2] - adv[1]];
    // After a cut the maps are drawn whole again only if the eye or the sun went somewhere: a turn of the head did not.
    if (cut && shFront) {
      const [x, z, inv] = shFront.rects[0], sy = Math.max(sun[1], 0.06), half = 0.5 / inv;
      if (Math.hypot(x + half - eyeAdv[0], z + half - eyeAdv[1]) > SHADOW_EXTENT[0] / 8 || Math.hypot(sun[0] / sy - shFront.sun[0], sun[2] / sy - shFront.sun[1]) > 0.1) { shFront = null; shStrip = 0; }
    }
    cut = false;
    if (shStrip === 0 || !shBack) {
      const sy = Math.max(sun[1], 0.06);
      const rects = SHADOW_EXTENT.map((ext) => {
        const snap = ext / SHADOW_N * 4, cx = Math.round(eyeAdv[0] / snap) * snap, cz = Math.round(eyeAdv[1] / snap) * snap;
        return [cx - ext / 2, cz - ext / 2, 1 / ext, ext];
      });
      shBack = { rects, sun: [sun[0] / sy, sun[2] / sy, sy], ext: [hBot, hTop], eye: eyeAdv.map((x) => Math.round(x / 1000) * 1000), key: null };
    }
    CUf.set(shBack.rects[0], 40); CUf.set(shBack.rects[1], 44);
    CUf.set([shBack.sun[0], shBack.sun[1], shBack.sun[2], state.cirrusAlt], 48);
    CUf.set([histValid ? 1 : 0, Qd.debug ?? 0, Qd.ramp, Qd.tauCap], 52);
    CUf.set([Qd.ms, Qd.ambient, Qd.gCap, Qd.farShadow], 56);
    CUf.set([hBot, hTop, ...shBack.eye], 60);
    CUf.set([Qd.skin, Qd.blend, 1.5 * 2 * tanY / (hh / 2), Qd.rays], 64);
    CUf.set(Qd.lwc, 68);
    CUf.set([Qd.thin, Qd.hf, Qd.tEnd, Qd.nrmEvery], 72);
    CUf.set([Qd.lightEvery, Qd.lightSkin, under * (state.deck > 0.001 && alt < state.deckBase ? 1 : 0), 0], 76);
    CUf.set([Qd.rimFine, Qd.coarseFirst, Qd.fineMargin, Qd.lightFine], 80);
    device.queue.writeBuffer(cuBuf, 0, CUf);
    planVolume([eye[0] - adv[0], eye[2] - adv[1]], hBot, hTop, sun);
    lastAdv = adv;
    writeShadowU(shFront);
  }

  // The volume's bake plan for this frame: everything when the window jumps or the weather or shell changes; the
  // newly uncovered slabs when the camera moves on; and a sixteenth of the window refreshed a frame (round robin: the
  // field follows the distance thinning about the camera and the thermals, the light the sun).
  const vol = { key: "", i0: 0, k0: 0, row: 0, jobs: [] };
  function planVolume(camQ, hBot, hTop, sun) {
    vol.jobs = [];
    const on = Qd.vol || Qd.volLight || Qd.volRim;
    if (on) ensureVolume();
    const tx = Qd.volTexel, ty = (hTop - hBot) / VOL_NY, N = VOL_N;
    const i0 = Math.floor(camQ[0] / tx) - N / 2, k0 = Math.floor(camQ[1] / tx) - N / 2;
    const key = [hBot, hTop, tx, JSON.stringify(state), thKey, sun.map((v) => Math.round(v * 50)).join()].join();
    const job = (i, k, ni, nk, light = true, field = true) => vol.jobs.push({ r: [i, k, ni, nk], light, field });
    if (!on) { vol.key = ""; }
    else if (key !== vol.key || Math.abs(i0 - vol.i0) >= N || Math.abs(k0 - vol.k0) >= N) {
      job(i0, k0, N, N);
    } else {
      const di = i0 - vol.i0, dk = k0 - vol.k0;
      if (di > 0) job(vol.i0 + N, k0, di, N); else if (di < 0) job(i0, k0, -di, N);
      if (dk > 0) job(i0, vol.k0 + N, N, dk); else if (dk < 0) job(i0, k0, N, -dk);
      const n = N / 16; vol.row = (vol.row + 1) % 16;
      if (vol.jobs.length < VOL_JOBS) job(i0, k0 + vol.row * n, N, n);
    }
    if (on) { vol.key = key; vol.i0 = i0; vol.k0 = k0; }
    vol.jobs.forEach((j, n) => device.queue.writeBuffer(brBufs[n], 0, new Float32Array(j.r)));
    const diag = Math.hypot(tx, tx, ty);
    VUf.set([1.4 * (diag / 2 + Qd.fineMargin), diag / 2, Qd.lightLod, Qd.otherCap ? 1 : 0], 16);
    VUf.set([tx, ty, N, VOL_NY, hBot, hTop, i0, k0, Qd.vol ? 1 : 0, diag + Qd.fineMargin, Qd.volLight ? 1 : 0, Qd.volFrom, sun[0], sun[1], sun[2], Qd.volRim ? 1 : 0]);
    device.queue.writeBuffer(vuBuf, 0, VUf);
  }
  function encodeVolume(enc, prof) {
    if (!vol.jobs.length) return;
    const pass = enc.beginComputePass({ timestampWrites: prof?.writes("cloud-volume") });
    const go = (j, n) => pass.dispatchWorkgroups(Math.ceil(j.r[2] / 4), VOL_NY / 4, Math.ceil(j.r[3] / 4));
    pass.setPipeline(pVolF); vol.jobs.forEach((j, n) => { if (j.field) { pass.setBindGroup(0, gVolF[n]); go(j, n); } });
    if (vol.jobs.some((j) => j.field)) {
      pass.setPipeline(pVolE);
      for (let a = 0; a < 3; a++) { pass.setBindGroup(0, gVolE[a]); pass.dispatchWorkgroups(Math.ceil((a === 1 ? VOL_N * VOL_N : VOL_N * VOL_NY) / 64)); }
    }
    pass.setPipeline(pVolL); vol.jobs.forEach((j, n) => { if (j.light) { pass.setBindGroup(0, gVolL[n]); go(j, n); } });
    pass.end();
  }

  /** The lookup's uniform: the finished maps `m` in the pair of layers `shLayer` where the wind has them now, or none yet. */
  function writeShadowU(m) {
    if (m) { m.rects.forEach((r, k) => CSf.set([r[0] + lastAdv[0], r[1] + lastAdv[1], r[2], r[3]], 4 * k)); CSf.set([m.sun[0], m.sun[1], m.sun[2], 0], 8); }
    CSf.set([m && Qd.on && ready ? 1 : 0, shLayer, m ? m.ext[0] : 0, m ? m.ext[1] - m.ext[0] : 1], 12);
    device.queue.writeBuffer(csBuf, 0, CSf);
  }
  function encodeShadow(enc, prof) {
    if (!Qd.on || !ready) { if (shFront) { shFront = null; writeShadowU(null); } return; }
    // Everything at once when there is no finished map (the first frame, a cut, new weather); a strip otherwise.
    const all = !shFront, rows = SHADOW_N / SHADOW_SLICES, back = 2 - shLayer;
    // The inputs of the 128 coarse samples, but for where the maps lie. (The animation clock drives only the fine
    // density field.)
    const key = [wx.redraws(), ...CUf.subarray(16, 31), ...CUf.subarray(48, 51), CUf[54], ...CUf.subarray(60, 64), ...CUf.subarray(68, 73)].join();
    // A map whose strips were drawn with different inputs has no key, and none of it is taken over.
    if (all || shStrip === 0) shBack.key = key; else if (shBack.key !== key) shBack.key = null;
    const shift = shBack.rects.map((r, k) => (shFront ? [0, 1].map((a) => Math.round((r[a] - shFront.rects[k][a]) * SHADOW_N / r[3])) : [0, 0]));
    const reuse = +(!all && shFront.key === key);
    device.queue.writeBuffer(stripBuf, 0, new Int32Array([all ? 0 : shStrip * rows, reuse, reuse, 0, ...shift.flat()]));
    const pass = enc.beginComputePass({ label: "cloud shadow", timestampWrites: prof?.writes("cloud-shadow") });
    pass.setPipeline(pShadow); pass.setBindGroup(0, gShadow[back / 2]);
    pass.dispatchWorkgroups(SHADOW_N / 8, (all ? SHADOW_N : rows) / 8, 2); pass.end();
    shStrip = all ? 0 : shStrip + 1;
    if (all || shStrip === SHADOW_SLICES) { shStrip = 0; shLayer = back; shFront = shBack; writeShadowU(shFront); }
  }

  function encodeMarch(enc, prof) {
    if (!Qd.on || !ready || !gResolve || !hdrView) return;
    encodeVolume(enc, prof);
    // Match the WGSL specialization exactly. A ray can reach first
    // contact only once, so the queue never needs more than qw*qh slots.
    const split = !state.deck && !Qd.debug && !Qd.vol && !Qd.coarseFirst && !Qd.rimFine &&
      !Qd.volLight && !Qd.volRim && !Qd.lwc[0];
    if (split) enc.clearBuffer(queue, 0, 4);
    const march = enc.beginComputePass({ label: "cloud march", timestampWrites: prof?.writes("cloud-march") });
    for (const phase of split ? [1, 2] : [0]) {
      march.setPipeline(pMarch[phase]); march.setBindGroup(0, gMarch[phase]);
      march.dispatchWorkgroups(Math.ceil(qw / 8), Math.ceil(qh / 4));
    }
    march.end();
  }

  function encode(enc, prof) {
    if (!Qd.on || !ready || !gResolve || !hdrView) return;
    flip = 1 - flip;
    let pass = enc.beginRenderPass({ colorAttachments: [histViews[flip].color, histViews[flip].aux].map((view) => ({ view, loadOp: "clear", storeOp: "store", clearValue: [0, 0, 0, 1] })), timestampWrites: prof?.writes("cloud-resolve") });
    pass.setPipeline(pResolve); pass.setBindGroup(0, gResolve[flip]); pass.draw(3); pass.end();
    pass = enc.beginRenderPass({ colorAttachments: [{ view: hdrView, loadOp: "load", storeOp: "store" }], timestampWrites: prof?.writes("cloud-composite") });
    pass.setPipeline(pComposite); pass.setBindGroup(0, gComposite[flip]); pass.draw(3); pass.end();
    histValid = true; frames++;
  }

  return {
    /** `late`: make the specimens now, a few between frames, and draw from then on. */
    async finish(rest) { if (ready) return; await spec.finish(rest); ready = true; histValid = false; cut = true; },
    state, quality: Qd, setWeather, setConvection, prepare, update, encodeShadow, encodeMarch, encode, resize,
    /** The quality tier (CLOUD_TIERS), live: the march's targets follow. */
    setTier(name) {
      const t = CLOUD_TIERS[name]; if (!t) return;
      const { div, hf } = Qd; Object.assign(Qd, t);
      if (targets && (Qd.div !== div || Qd.hf !== hf)) resize({ ...targets, hdrView });
    },
    /** The HDR target to composite into, when it did not exist yet at creation. */
    setTarget(view) { hdrView = view; },
    resetHistory() { histValid = false; cut = true; },
    /** W's origin moved (follow.js): the eye is (x, z) metres from where it was written, and the clouds about it are the same ones. */
    slide(x, z) { slid[0] += x; slid[1] += z; lastAdv[0] += x; lastAdv[1] += z; },
    shadow: { view: shadowView, buffer: csBuf, extents: SHADOW_EXTENT },
    cover: () => Math.min(1, state.cover * 0.8 + state.deck),
    noiseMeans: noise.means, noiseStats: noise.stats,
    /** With quality.debug = 7: where the march's step budget went in the last frame, over the rows [y0, y1) of the
     *  quarter-resolution target (fractions of its height): mean shares (skip, search, cloud, all) and the fraction
     *  of rays that used the whole budget. A measurement, not part of rendering. */
    async marchStats(y0 = 0, y1 = 1) {
      const row = Math.ceil(qw * 8 / 256) * 256;
      const buf = device.createBuffer({ size: row * qh, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
      const e = device.createCommandEncoder();
      e.copyTextureToBuffer({ texture: marchTex }, { buffer: buf, bytesPerRow: row }, [qw, qh]);
      device.queue.submit([e.finish()]);
      await buf.mapAsync(GPUMapMode.READ);
      const d = new Uint16Array(buf.getMappedRange());
      const half = (v) => { const ex = (v >> 10) & 31, m = v & 1023; return (v & 0x8000 ? -1 : 1) * (ex === 0 ? m * 2 ** -24 : ex === 31 ? Infinity : (1 + m / 1024) * 2 ** (ex - 15)); };
      const sum = [0, 0, 0, 0]; let n = 0, full = 0;
      const hist = new Array(10).fill(0);
      for (let y = Math.floor(y0 * qh); y < Math.floor(y1 * qh); y++) for (let x = 0; x < qw; x++) {
        const o = y * row / 2 + x * 4, a = half(d[o + 3]);
        for (let c = 0; c < 4; c++) sum[c] += half(d[o + c]);
        n++; if (a > 0.995) full++; hist[Math.min(9, Math.floor(a * 10))]++;
      }
      buf.unmap(); buf.destroy();
      return { rays: n, steps: Qd.steps, mean: sum.map((v) => +(v / n).toFixed(4)), exhausted: +(full / n).toFixed(4), usedDeciles: hist.map((v) => +(v / n).toFixed(3)) };
    },
    /** The baked volume, read back (a measurement): per height layer, the share of occupied texels, the mean coarse
     *  distance and density; the window and texel sizes. */
    async volStats() {
      ensureVolume();
      const row = VOL_N * 8, buf = device.createBuffer({ size: row * VOL_N * VOL_NY, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
      const e = device.createCommandEncoder();
      e.copyTextureToBuffer({ texture: volFT }, { buffer: buf, bytesPerRow: row, rowsPerImage: VOL_NY }, [VOL_N, VOL_NY, VOL_N]);
      device.queue.submit([e.finish()]); await buf.mapAsync(GPUMapMode.READ);
      const d = new Uint16Array(buf.getMappedRange());
      const half = (v) => { const ex = (v >> 10) & 31, m = v & 1023; return (v & 0x8000 ? -1 : 1) * (ex === 0 ? m * 2 ** -24 : ex === 31 ? Infinity : (1 + m / 1024) * 2 ** (ex - 15)); };
      const layers = [];
      for (let y = 0; y < VOL_NY; y += 4) {
        let occ = 0, dist = 0, dens = 0, n = 0;
        for (let z = 0; z < VOL_N; z += 2) for (let x = 0; x < VOL_N; x += 2) { const o = ((z * VOL_NY + y) * VOL_N + x) * 4; dist += half(d[o]); dens += half(d[o + 1]); occ += half(d[o + 2]); n++; }
        layers.push([y, +(occ / n).toFixed(3), Math.round(dist / n), +(dens / n).toFixed(4)]);
      }
      buf.unmap(); buf.destroy();
      return { VU: [...VUf], layers };
    },
    info: () => ({ preset: state.preset, shell: shellThickness(state), weatherRedraws: wx.redraws(), res: { march: [qw, qh], resolve: [hw, hh] }, quality: { ...Qd } }),
  };
}
