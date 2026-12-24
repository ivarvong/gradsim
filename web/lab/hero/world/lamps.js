// The lamp system: every artificial light of the world surface (airport fixtures, street lights, floodlights,
// headlights, the aircraft's own lamps) as a photometric point source that is SEEN (a sprite: candela in, inverse
// square, the air's transmittance, the fixture's beam, flashing, a halo where the air is hazy) and that LIGHTS the
// surfaces around it (a deferred additive pass over the lit HDR, reading the g-buffer: inverse square, the same beam,
// Lambert + GGX so wet pavement streaks).
//
//   shared.lamps.add(name, data: Float32Array, opts?) -> { update(data), remove() }
//
// 16 floats a lamp:
//   [0..3]   x, y, z (W, the light centre), pool radius m (how far its light on surfaces is drawn; 0 = lights nothing)
//   [4..7]   r, g, b (linear, unit luminance), luminous intensity cd (on the beam's axis)
//   [8..11]  aim x, y, z (unit), cos of the half-beam (-1 = all round; kinds 16+: the toe, +-1)
//   [12..15] kind, flash period s (0 steady; > 0 a strobe, lit 12 % of the period; < 0 a blinker, lit half of it;
//            kind 3: the rotation period), flash phase s, switch (0 always on; 1 on at night: shared.env.night against
//            a per-lamp threshold that is shared along a street, so a town comes on street by street)
// Kinds:
//   0   a lamp: sprite and surface light, a cone about `aim` (or all round)
//   1   sprite only        2   surface light only (a shielded luminaire)
//   3   rotating: the beam turns about +y once per period (an airport beacon's lens)
//   4 + k   a luminaire of optic class k (luminaires.js OPTICS: cobra heads of IES types II / III, full cutoff or
//       drop lens, area lights of types IV / V, wall packs, porch lanterns, apron floods). cd = I0, the scale of the
//       class's intensity distribution that makes the sphere carry the luminaire's lumens (luminaires.js `luminaire`);
//       aim = the horizontal unit vector to the street side (a wall's outward normal for wall-mounted kinds).
//   16 + b   an FAA fixture with beam table b (BEAMS below, from web/gfx/photometry.js: AC 150/5345-46 main-beam and
//       10 % contours); `aim` is the horizontal direction it faces, aim.w its toe-in sign. On surfaces it also gives
//       SPILL (3 % of the main beam, CHOSEN: stray light of the globe and housing) all round.
//   40  a signal: sprite only, its intensity already the one towards the eye (the PAPI). Drawn as the unaided eye receives
//       it, as follows: its light is laid out over the pixel's angle at the VIEWER's
//       eye, not the scene's, so its contrast against the ground is the world's; brighter than the display shows it is
//       widened, not clipped to white, and its core covers what is behind it, so red stays red over bright grass.
//   41  an aircraft's landing lamp: a sealed beam, Gaussian about `aim`, a tenth of the axis at the angle whose cosine is
//       aim.w. It has no occlusion march: the lamp is beside the eye, so what it cannot reach the eye cannot see either,
//       while the march took the cowling and glareshield in front of the lens for walls between the runway and the lamp.
//
// How it stays cheap for tens of thousands: one instanced draw per group and no CPU culling; each lamp's light volume
// is a cube of the radius at which its illuminance on a 30 % surface falls under what the frame's exposure can show
// (so by day every volume collapses to nothing), capped by the pool radius; volumes under a pixel and lamps that are
// off are dropped in the vertex shader; back faces only, depth-tested against the scene so only pixels with geometry
// inside the volume are shaded. Lamps cast no shadow maps: a short screen-space march toward the lamp stops light
// at the walls and trunks that are on screen (VOLUME fs); the g-buffer's baked occlusion is applied.
import { shader } from "../gpu.js";
import { FRAME_WGSL, ATMOS_WGSL, BRDF_WGSL } from "../shaders/common.js";
import { MAT } from "../lighting.js";
import { BEAMS, BEAM_ORDER } from "../../../gfx/photometry.js";
import { KIND0, OPTICS, opticsWGSL } from "./luminaires.js";

export const LAMP_FLOATS = 16;
/**
 * The gain on the light street, lot, wall and apron luminaires (the optic classes) throw on surfaces, for an exposure.
 * The frame has one exposure, metered on the open sky's light (camera.js incidentExposure): at the end of twilight it
 * rises past 1 per cd/m^2, where asphalt under 20 lx (IES RP-8 arterials; 0.10 x 20 / pi = 0.64 cd/m^2) is several
 * times display white and every lit road is a white band. An eye adapts to the part of the scene it looks at, so
 * lit asphalt is held to POOL.shown after exposure, as renderer.js holds lit faces (F.dbg.w), and the pools keep their shape and
 * their ratios to each other. 1 until the exposure would pass it: nothing changes by day or early dusk. The lamps
 * themselves (sprites), airfield fixtures and the aircraft's lamps are not touched. shown is CHOSEN.
 */
export const POOL = { luminance: 0.10 * 20 / Math.PI, shown: 0.10 };
export const poolGain = (exposure) => Math.min(1, POOL.shown / (POOL.luminance * Math.max(exposure, 1e-9)));
export const KIND = { lamp: 0, sprite: 1, surface: 2, rotating: 3, optic: KIND0, faa: 16, signal: 40, landing: 41 };
/** kind for an FAA beam by name (photometry.js BEAM_ORDER: hirl, omni, threshold, end, centreline, touchdown, approach, flasher, given). */
export const faaKind = (beam) => KIND.faa + Math.max(0, BEAM_ORDER.indexOf(beam));
/** The eye's own blur disc, degrees: the second term of CIE 135's glare equation (Vos and van den Berg 1999). */
const EYE_CORE_DEG = 0.045;
/** The angle one CSS pixel subtends at the viewer's eye, degrees (CSS Values and Units 4, 5.2: the reference pixel). */
const VIEWER_PIXEL_DEG = 0.0213;
/** The most a signal's core is drawn at (HDR units). CHOSEN for post.js's
 *  hue-keeping AgX, whose white is 16: a red at 2 is a bright red and not yet pink, a white at 8 is white; at night the
 *  PAPI then stands out as the runway's lamps beside it do. */
export const SIGNAL_PEAK = { white: 8, red: 2 };
/** What the same curve and the temporal filter take from a point's contrast with sunlit ground, given back. CHOSEN on the
 *  frame: a PAPI unit a mile off by day at 1280x800, two or three pixels, reaches white or full red. By night the peak
 *  above decides, not this. */
export const SIGNAL_GAIN = 8;
/** The frame's middle grey (renderer.js NIGHT: 0.16 by day): the ground a signal's core stands before. */
const GROUND = 0.16;
const v4 = (a) => `vec4f(${a.map((x) => x.toFixed(2)).join(", ")})`;
const NB = BEAM_ORDER.length;

const COMMON = FRAME_WGSL + ATMOS_WGSL + BRDF_WGSL + /* wgsl */`
struct LampU { p: vec4f, q: vec4f, r: vec4f }   // p: night 0..1, spill share, least pool radius px, surface gain; q: sprite gain, halo gain, show threshold, late 0..1; r: shadow steps, occluder thickness m, luminaires' surface gain (poolGain), the canvas's height in CSS px (0 unknown)
@group(0) @binding(0) var<uniform> F: Frame;
@group(0) @binding(1) var<uniform> U: LampU;
@group(0) @binding(2) var apT: texture_3d<f32>;
@group(0) @binding(3) var lin: sampler;
const BEAM_MAIN = array<vec4f, ${NB}>(${BEAM_ORDER.map((n) => v4(BEAMS[n].main)).join(", ")});
const BEAM_TEN = array<vec4f, ${NB}>(${BEAM_ORDER.map((n) => v4(BEAMS[n].ten)).join(", ")});
const BEAM_OMNI = array<f32, ${NB}>(${BEAM_ORDER.map((n) => BEAMS[n].omni.toFixed(4)).join(", ")});
${opticsWGSL()}
fn isOptic(kind: i32) -> bool { return kind >= ${KIND0} && kind < ${KIND0 + OPTICS.length}; }
/** photometry.js beamFactor: 1 in the main beam, a decade down at the 10 % contour and on at that rate; never under omni. */
fn beamFactor(h: f32, v: f32, mainB: vec4f, tenB: vec4f, omni: f32) -> f32 {
  let c = 0.5 * (mainB.xz + mainB.yw); let w = 0.5 * (mainB.yw - mainB.xz);
  let d = vec2f(h, v) - c;
  let r = length(d / w);
  if (r <= 1.0) { return 1.0; }
  let tc = 0.5 * (tenB.xz + tenB.yw); let tw = 0.5 * (tenB.yw - tenB.xz);
  let e = d / r / tw; let o = (c - tc) / tw;
  let A = dot(e, e); let B = dot(o, e); let C = dot(o, o) - 1.0;
  let k10 = max((-B + sqrt(max(B * B - A * C, 0.0))) / A, 1.001);
  return max(pow(10.0, -(r - 1.0) / (k10 - 1.0)), omni);
}
/** Whether the lamp burns now (0..1): its flash and its night switch. */
fn lampOn(a: vec4f, fl: vec4f) -> f32 {
  var k = 1.0;
  let kind = i32(fl.x + 0.5);
  if (kind != 3) {
    if (fl.y > 0.0) { k *= step(fract((F.misc.x - fl.z) / fl.y), 0.12); }
    else if (fl.y < 0.0) { k *= step(fract((F.misc.x - fl.z) / -fl.y), 0.5); }
  }
  if (fl.w >= 2.0) {
    // A home's own light (a porch lantern): switched on by the household, so on for a share of homes that falls
    // through the night (CHOSEN 60 % in the evening, 25 % after 01:00: dusk-to-dawn photocells, timers and lights
    // left on), each home keyed by fl.w - 2; it comes on through twilight like the windows (buildings-wgsl litShare).
    let share = mix(0.6, 0.25, U.q.w);
    k *= step(fl.w - 2.0, share) * smoothstep(0.08, 0.35, U.p.x - (fl.w - 2.0) * 0.3);
  } else if (fl.w > 0.5) {
    // Photocells and timers differ from circuit to circuit: one threshold per 180 m block, a little spread inside it.
    let th = 0.22 + 0.5 * hash21(floor(a.xz / 180.0) + 7.0) + 0.06 * hash21(a.xz);
    k *= smoothstep(th, th + 0.05, U.p.x);
  }
  return k;
}
/** The beam's axis now (kind 3 turns it about +y). */
fn lampAim(aim: vec3f, fl: vec4f) -> vec3f {
  if (i32(fl.x + 0.5) != 3 || fl.y == 0.0) { return aim; }
  let ph = (F.misc.x - fl.z) / fl.y * 6.2831853;
  let c = cos(ph); let s = sin(ph);
  return vec3f(aim.x * c - aim.z * s, aim.y, aim.x * s + aim.z * c);
}
/** Share of the axial intensity sent in direction d (unit, from the lamp). surface: towards a surface (spill counts). */
fn lampShare(d: vec3f, aim: vec3f, w: f32, kindF: f32, surface: bool) -> f32 {
  let kind = i32(kindF + 0.5);
  if (kind == ${KIND.signal}) { return 1.0; }
  if (kind == ${KIND.landing}) {
    // 1 - cos goes as the angle squared: exp(-ln 10 (angle / tenth angle)^2).
    return exp(-2.302585 * (1.0 - dot(d, aim)) / max(1.0 - w, 1e-4));
  }
  if (kind >= 16) {
    let bi = min(kind - 16, ${NB - 1});
    var M = BEAM_MAIN; var T = BEAM_TEN; var O = BEAM_OMNI;
    let fwd = dot(d, aim);
    let lat = dot(d, cross(aim, vec3f(0.0, 1.0, 0.0))) * w;
    var s = 0.0;
    if (!(fwd <= 0.0 && O[bi] <= 0.0 && M[bi].x > -170.0)) {
      s = beamFactor(degrees(atan2(lat, fwd)), degrees(asin(clamp(d.y, -1.0, 1.0))), M[bi], T[bi], O[bi]);
    }
    if (surface) { s = max(s, U.p.y); }
    return s;
  }
  if (isOptic(kind)) { return opticShare(kind - ${KIND0}, d, aim); }
  if (w <= -0.999) { return 1.0; }
  let t = (dot(d, aim) - w) / max(1.0 - w, 1e-4);
  return smoothstep(0.0, 0.4, t);
}
`;

const SPRITE_WGSL = COMMON + /* wgsl */`
/** How far a colour is a signal's: 0 a white, 1 a red. */
fn signalColour(c: vec3f) -> f32 {
  let hi = max(c.r, max(c.g, c.b)); let lo = min(c.r, min(c.g, c.b));
  return smoothstep(0.6, 0.9, 1.0 - lo / max(hi, 1e-6));
}
struct VOut { @builtin(position) pos: vec4f, @location(0) q: vec2f, @location(1) @interpolate(flat) color: vec3f, @location(2) @interpolate(flat) k: vec4f, @location(3) @interpolate(flat) s: vec2f }
@vertex fn vs(@builtin(vertex_index) vi: u32, @location(0) a: vec4f, @location(1) b: vec4f, @location(2) aim: vec4f, @location(3) fl: vec4f) -> VOut {
  let corner = vec2f(f32(vi & 1u), f32((vi >> 1u) & 1u)) * 2.0 - 1.0;
  let rel = curve(a.xyz - F.camPos.xyz);
  let d = max(length(rel), 0.3);
  let toEye = normalize(F.camPos.xyz - a.xyz);
  let kind = i32(fl.x + 0.5);
  var I = b.w * lampOn(a, fl) * lampShare(toEye, lampAim(aim.xyz, fl), aim.w, fl.x, false) * U.q.x;
  if (kind == 2) { I = 0.0; }
  let ex = F.sunE.w;
  let pxA = 2.0 * F.proj.y / F.res.y;                              // radians a pixel
  let E = I / max(d * d, 1.0);                                     // lux at the lens
  // The lamp's own size (CHOSEN from its intensity): close to, the sprite is its luminous face, not a pixel.
  let src = clamp(0.0005 * sqrt(max(b.w, 0.0)), 0.02, 0.2);
  var sigma = clamp(0.5 * src / d / pxA, 0.85, 24.0);
  var Lc = E / (pxA * pxA * 2.0 * PI * sigma * sigma);             // cd/m^2 at the footprint's centre
  var sig = vec2f(0.0);                                            // a signal: 1, and what its core is limited to (display units)
  if (kind == ${KIND.signal}) {
    let dpr = select(1.0, F.res.y / max(U.r.w, 1.0), U.r.w > 0.0);  // scene pixels a CSS pixel
    let pxV = min(pxA, ${(VIEWER_PIXEL_DEG * Math.PI / 180).toExponential(6)} / dpr);
    let s0 = max(0.65, 0.42 * dpr);
    let peak = ${SIGNAL_GAIN.toFixed(1)} * E / (pxV * pxV * 2.0 * PI * s0 * s0);
    let limit = mix(${SIGNAL_PEAK.white.toFixed(1)}, ${SIGNAL_PEAK.red.toFixed(1)}, signalColour(b.rgb)) / max(b.r, max(b.g, b.b));
    let most = max(1.0, ${(EYE_CORE_DEG * Math.PI / 180).toExponential(6)} / pxA / s0);
    sigma = s0 * sqrt(clamp(peak * ex / limit, 1.0, most * most));
    Lc = peak;
    sig = vec2f(1.0, limit);
  }
  // Halo: single scattering by the haze about the line of sight, L(theta) = beta I G(theta) / (d theta), with the
  // haze's forward lobe folded into G ~ 0.9 / (1 + theta / 0.25). Drawn as far out as the exposure shows it.
  let beta = 3.996e-6 * F.misc.w * exp(-max(a.y - F.camPos.w, 0.0) / 1200.0);
  let K = beta * I * 0.9 / d * U.q.y;
  let rHalo = min(K * ex / (U.q.z * pxA), 40.0);
  let rpx = max(3.0 * sigma, rHalo);
  var clip = F.viewProj * vec4f(rel, 1.0);
  clip.z *= 1.0 + 1.0 / max(d, 1.0);                               // a metre toward the lens so the ground does not swallow it
  var o: VOut;
  o.pos = vec4f(clip.xy + corner * rpx * 2.0 * F.res.zw * clip.w, clip.z, clip.w);
  o.q = corner * rpx;
  o.color = b.rgb;
  o.k = vec4f(Lc, sigma, K / pxA, rpx);
  o.s = sig;
  if (I <= 0.0 || Lc * ex < U.q.z * 0.25) { o.pos = vec4f(0.0, 0.0, -1.0, 1.0); }
  return o;
}
@fragment fn fs(i: VOut) -> @location(0) vec4f {
  let r2 = dot(i.q, i.q);
  let r = max(sqrt(r2), 1.0);
  let g = exp(-r2 / (2.0 * i.k.y * i.k.y));
  let core = i.k.x * g;
  let pxA = 2.0 * F.proj.y / F.res.y;
  let win = sat(1.0 - r / i.k.w);
  let halo = i.k.z / (r * (1.0 + r * pxA * 4.0)) * win * win;
  // k.z / r is K / theta; the distance for the air's transmittance is carried by the depth the sprite was drawn at.
  let dist = F.misc.z / max(i.pos.z, 1e-9);
  let ap = apLut(apT, lin, i.pos.xy * F.res.zw, dist);
  if (i.s.x > 0.0) {
    // The point takes the background's place by its share of their sum, as drawn (the display's own sum would clip to
    // pink). Of what is drawn and not of the lamp's full light: ground no brighter than GROUND is then never darkened.
    let D = min(i.k.x * ap.a * F.sunE.w, i.s.y) * g;
    return vec4f(i.color * (D + halo * ap.a * F.sunE.w), D / (D + ${GROUND}));
  }
  return vec4f(min(i.color * (core + halo) * ap.a * F.sunE.w, vec3f(300.0)), 0.0);
}`;

const VOLUME_WGSL = COMMON + /* wgsl */`
@group(1) @binding(0) var depthT: texture_depth_2d;
@group(1) @binding(1) var albedoT: texture_2d<f32>;
@group(1) @binding(2) var normalT: texture_2d<f32>;
@group(1) @binding(3) var matT: texture_2d<f32>;
struct VOut {
  @builtin(position) pos: vec4f,
  @location(0) @interpolate(flat) lp: vec4f,     // the lamp, camera-relative and curved; volume radius
  @location(1) @interpolate(flat) col: vec4f,    // colour x intensity (cd); kind
  @location(2) @interpolate(flat) aim: vec4f,
}
@vertex fn vs(@builtin(vertex_index) vi: u32, @location(0) a: vec4f, @location(1) b: vec4f, @location(2) aim: vec4f, @location(3) fl: vec4f) -> VOut {
  var o: VOut;
  let kind = i32(fl.x + 0.5);
  let rel = curve(a.xyz - F.camPos.xyz);
  let d = length(rel);
  let I = b.w * lampOn(a, fl) * U.p.w * select(1.0, U.r.z, isOptic(kind));
  // Where the lamp's light on a 30 % surface (I / r^2 x 0.3 / pi, exposed) falls under the show threshold.
  var SM = OPT_SMAX;
  let boost = select(1.0, SM[clamp(kind - ${KIND0}, 0, OPT_N - 1)], isOptic(kind));
  let rVis = sqrt(I * boost * 0.1 * F.sunE.w / U.q.z);
  let R = min(a.w, rVis);
  let pxA = 2.0 * F.proj.y / F.res.y;
  if (I <= 0.0 || kind == 1 || R < 0.05 || R / max(d - R, 0.01) < U.p.z * pxA) { o.pos = vec4f(0.0, 0.0, -1.0, 1.0); return o; }
  // A cube about the lamp, faces wound counter-clockwise seen from outside.
  let f = vi / 6u; let c = vi % 6u;
  var UV = array<vec2f, 6>(vec2f(-1.0, -1.0), vec2f(1.0, -1.0), vec2f(1.0, 1.0), vec2f(-1.0, -1.0), vec2f(1.0, 1.0), vec2f(-1.0, 1.0));
  var uv = UV[c];
  let n = f / 2u; let s = f32(f % 2u) * 2.0 - 1.0;
  uv.x *= s;
  var p = vec3f(0.0);
  p[n] = s; p[(n + 1u) % 3u] = uv.x; p[(n + 2u) % 3u] = uv.y;
  o.pos = F.viewProj * vec4f(rel + p * R, 1.0);
  o.lp = vec4f(rel, R);
  o.col = vec4f(b.rgb * I, fl.x);
  o.aim = vec4f(lampAim(aim.xyz, fl), aim.w);
  return o;
}
@fragment fn fs(i: VOut) -> @location(0) vec4f {
  let px = vec2i(i.pos.xy);
  let depth = textureLoad(depthT, px, 0);
  if (depth <= 0.0) { discard; }
  let uv = i.pos.xy * F.res.zw;
  let p4 = F.invViewProj * vec4f(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0, depth, 1.0);
  let rel = p4.xyz / p4.w;
  let Lv = i.lp.xyz - rel;
  let d2 = dot(Lv, Lv); let R = i.lp.w;
  if (d2 >= R * R) { discard; }
  let dl = sqrt(d2);
  let L = Lv / max(dl, 1e-4);
  let share = lampShare(-L, i.aim.xyz, i.aim.w, i.col.w, true);
  if (share <= 0.0) { discard; }
  // Occlusion (lamps cast no shadow maps): a screen-space ray march from the surface toward the lamp through the depth
  // buffer (McGuire & Mara 2014, "Efficient GPU screen-space ray tracing", JCGT 3(4), here at fixed steps). A step is
  // blocked where the depth buffer holds a surface in front of it by 0.1 m .. U.r.y (a wall, a house, a car, a trunk:
  // anything thicker passes as "behind"). The last 0.6 m before the lamp (its own head and arm) are not marched.
  // APPROXIMATION: only what is on screen occludes (a house off the frame's edge lets its lamp's light through), and
  // the steps are jittered per pixel and frame for TAA to resolve; reference: a shadow map per lamp (no light leaks).
  var vis = 1.0;
  let nSteps = select(i32(U.r.x), 0, i32(i.col.w + 0.5) == ${KIND.landing});
  if (nSteps > 0) {
    let j = ign(i.pos.xy, F.misc.y);
    let start = rel + normalize(textureLoad(normalT, px, 0).xyz) * 0.03 * (1.0 + length(rel) * 0.002);
    let span = max(dl - 0.6, 0.0);
    for (var k = 0; k < nSteps; k++) {
      let t = (f32(k) + j) / f32(nSteps);
      let q = start + L * span * t * t;                              // denser near the surface (contact) than near the lamp
      let c = F.viewProj * vec4f(q, 1.0);
      if (c.w <= 0.0) { continue; }
      let n = c.xyz / c.w;
      if (abs(n.x) > 1.0 || abs(n.y) > 1.0) { continue; }
      let sp = vec2i(vec2f(n.x * 0.5 + 0.5, 0.5 - n.y * 0.5) * F.res.xy);
      let ds = textureLoad(depthT, sp, 0);
      if (ds <= 0.0) { continue; }
      let zScene = F.misc.z / ds; let zRay = F.misc.z / max(n.z, 1e-9);
      if (zRay - zScene > 0.1 && zRay - zScene < U.r.y) { vis = 0.0; break; }
    }
    if (vis <= 0.0) { discard; }
  }
  let g0 = textureLoad(albedoT, px, 0);
  let g1 = textureLoad(normalT, px, 0);
  let g2 = textureLoad(matT, px, 0);
  let matId = i32(g1.w + 0.5);
  // The inside of an aircraft (MAT.cabin): lamps outside are not let through its walls (they cast no shadow maps, and
  // the green lamp on the right wing tip lit the pilot's door by night). Its own lamps are aircraft/render.js's. The
  // radios' lit windows carry MAT.emissive: known by being near.
  if (matId == ${MAT.cabin} || (matId == ${MAT.emissive} && length(rel) < 2.5)) { discard; }
  var albedo = g0.rgb; var rough = max(g0.a, 0.03);
  let N = normalize(g1.xyz);
  let dist = length(rel);
  let V = -rel / dist;
  var nl = dot(N, L);
  // Leaves (scenery foliage, MAT 1; veg/ leaf cards, MAT 5, whose normal faces the eye): two-sided thin scatterers,
  // so a lamp under a crown lights the leaves' undersides whichever way the card faces (reflection on the lit side,
  // transmission through it seen from the other: the same two-sided wrap the sun's foliage term uses).
  if (matId == 1 || matId == 5) { nl = abs(nl) * 0.7 + 0.15; }
  nl = sat(nl);
  if (nl <= 0.0) { discard; }
  var f0 = mix(vec3f(0.04) * (1.0 - g2.a), albedo, g2.r);
  var diffC = albedo * (1.0 - g2.r) * g2.g;
  if (matId == 3) { f0 = vec3f(0.02); diffC = albedo * 0.3; rough = max(rough, 0.1); }
  if (matId == 5) { f0 = vec3f(0.03); diffC = albedo; }             // veg/ leaves: RT2 r, g are crown shares, not metal and AO
  // Smooth window to the volume's edge; the lamp is not a point (its face is centimetres across).
  let x = d2 / (R * R); let win = (1.0 - x * x) * (1.0 - x * x);
  let E = share / max(d2, 0.05) * win;                             // lux per candela
  let nv = max(dot(N, V), 1e-3);
  let H = normalize(V + L);
  let nh = sat(dot(N, H)); let vh = sat(dot(V, H));
  // A source of finite size widens the lobe (Karis's sphere-light normalisation), which also keeps smooth wet
  // pavement from aliasing into sparks.
  let a = rough * rough;
  let a2 = sat(a + 0.12 / (2.0 * dl + 0.01));
  let norm = (a / a2) * (a / a2);
  let Fs = f0 + (max(vec3f((1.0 - rough) * (1.0 - rough)), f0) - f0) * pow(1.0 - vh, 5.0);
  var Lo = (diffC / PI + Fs * dGGX(nh, a2) * vSmith(nv, nl, a2) * norm) * i.col.rgb * E * nl;
  // Glass beads in paint (RT2.b on MAT.default, written by the airport's and the roads' paint): light comes back
  // towards its source. Retroreflected luminance R_L = L / E_perp of about 0.3 cd/m^2/lx for new white airfield
  // paint with beads (ASTM E1710 geometry; pavement-marking practice quotes 250 to 600 mcd/m^2/lx new), inside an
  // observation cone a few degrees wide (CHOSEN Gaussian, 2.8 degrees).
  if (matId == 0 && g2.b > 0.0) {
    let lobe = exp(-(1.0 - dot(V, L)) / 0.0012);
    Lo += albedo * g2.b * 0.42 * lobe * i.col.rgb * E;
  }
  let ap = apLut(apT, lin, uv, dist);
  return vec4f(min(Lo * ap.a * F.sunE.w, vec3f(300.0)), 0.0);
}`;

export const WGSL = { sprite: SPRITE_WGSL, volume: VOLUME_WGSL };

export default async function createLamps(ctx, shared) {
  const { gpu, frameBuffer, atmo, Q } = ctx, { device } = gpu;
  const high = Q.get("q") === "high";
  const num = (k, d) => (Q.has(k) && Q.get(k) !== "" ? Number(Q.get(k)) : d);
  // ?lamps=sprite (no surface light), ?lamps=surface (no sprites), ?lampgain=, ?lamphalo=, ?lampshadow= steps of the
  // occlusion march (0 off; ultra 5, high 3: ~0.2 ms a step at 2560x1600 by night, nl04 budget), ?lampthick= occluder thickness m (14)
  const mode = Q.get("lamps") ?? "";
  const UB = new Float32Array(12);
  const ubuf = device.createBuffer({ size: UB.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const VF = GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT;
  const bgl0 = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: VF, buffer: {} }, { binding: 1, visibility: VF, buffer: {} },
    { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: { viewDimension: "3d" } }, { binding: 3, visibility: GPUShaderStage.FRAGMENT, sampler: {} }] });
  const bgl1 = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "depth" } },
    ...[1, 2, 3].map((binding) => ({ binding, visibility: GPUShaderStage.FRAGMENT, texture: {} }))] });
  const g0 = device.createBindGroup({ layout: bgl0, entries: [{ binding: 0, resource: { buffer: frameBuffer } }, { binding: 1, resource: { buffer: ubuf } }, { binding: 2, resource: atmo.ap.createView() }, { binding: 3, resource: atmo.lin }] });
  const buffers = [{ arrayStride: 64, stepMode: "instance", attributes: [0, 1, 2, 3].map((k) => ({ shaderLocation: k, offset: k * 16, format: "float32x4" })) }];
  const additive = { color: { srcFactor: "one", dstFactor: "one" }, alpha: { srcFactor: "zero", dstFactor: "one" } };
  const mS = await shader(gpu, "lamps sprite", SPRITE_WGSL), mV = await shader(gpu, "lamps volume", VOLUME_WGSL);
  // A signal's core covers what is behind it by its alpha; every other sprite has alpha 0 and only adds.
  const over = { color: { srcFactor: "one", dstFactor: "one-minus-src-alpha" }, alpha: additive.alpha };
  const pSprite = device.createRenderPipeline({
    label: "lamps sprite", layout: device.createPipelineLayout({ bindGroupLayouts: [bgl0] }),
    vertex: { module: mS, entryPoint: "vs", buffers }, fragment: { module: mS, entryPoint: "fs", targets: [{ format: "rgba16float", blend: over }] },
    primitive: { topology: "triangle-strip" },
    depthStencil: { format: "depth32float", depthWriteEnabled: false, depthCompare: "greater-equal" },
  });
  const pVolume = device.createRenderPipeline({
    label: "lamps volume", layout: device.createPipelineLayout({ bindGroupLayouts: [bgl0, bgl1] }),
    vertex: { module: mV, entryPoint: "vs", buffers }, fragment: { module: mV, entryPoint: "fs", targets: [{ format: "rgba16float", blend: additive }] },
    // Back faces where the scene is nearer than they are (reversed depth: the scene's value is the larger).
    primitive: { topology: "triangle-list", cullMode: "front", frontFace: "ccw" },
    depthStencil: { format: "depth32float", depthWriteEnabled: false, depthCompare: "less" },
  });

  const groups = new Map();
  let targets = null, g1 = null, total = 0;
  // The page's layer "Airport lights" (SKIP "lights") is the airport's own groups; streets and the aircraft keep theirs.
  const shown = (g) => !(g.name.startsWith("airport") && ctx.SKIP?.has("lights"));
  const recount = () => { total = 0; for (const g of groups.values()) total += g.count; };
  function add(name, data, opts = {}) {
    groups.get(name)?.remove();
    const g = { name, count: 0, buf: null, cap: 0, opts,
      update(d) {
        const n = Math.floor(d.length / LAMP_FLOATS);
        if (n > g.cap) { g.buf?.destroy(); g.cap = Math.max(n, 16); g.buf = device.createBuffer({ label: "lamps " + name, size: g.cap * 64, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST }); }
        if (n > 0) device.queue.writeBuffer(g.buf, 0, d.buffer, d.byteOffset, n * 64);
        g.count = n; recount();
      },
      remove() { if (groups.get(name) === g) groups.delete(name); g.buf?.destroy(); g.buf = null; g.count = 0; recount(); },
    };
    groups.set(name, g);
    g.update(data);
    return { update: g.update, remove: g.remove };
  }

  // The aircraft's own lamps: renderer.js hands them to ctx.lights.setDynamic each frame and the airport circuit's
  // step to ctx.lights.update. Both are listened to here, so the old sprite pass can be skipped (ctx.SKIP "light sprites").
  const lamps = { add, floats: LAMP_FLOATS, KIND, faaKind, step: 0.3, count: () => total, groups };
  const dyn = add("aircraft", new Float32Array(0));
  if (ctx.lights) {
    const set0 = ctx.lights.setDynamic.bind(ctx.lights), up0 = ctx.lights.update.bind(ctx.lights);
    ctx.lights.setDynamic = (list) => {
      set0(list);
      const d = new Float32Array(list.length * LAMP_FLOATS);
      list.forEach((l, k) => {
        const beam = !!l.dir;
        // A landing lamp is a sealed beam (KIND.landing; CHOSEN a tenth of the axis at 14 degrees); it reaches as
        // far as the exposure shows. Position lamps light the airframe about them.
        d.set([l.pos[0], l.pos[1], l.pos[2], beam ? 600 : 5, l.color[0], l.color[1], l.color[2], l.cd,
          ...(l.dir ?? [0, 0, 0]), beam ? (l.cos ?? 0.97) : -1, beam ? KIND.landing : KIND.lamp, l.period ?? 0, l.phase ?? 0, 0], k * LAMP_FLOATS);
      });
      dyn.update(d);
    };
    ctx.lights.update = (eye, step) => { lamps.step = step ?? lamps.step; up0(eye, step); };
  }
  shared.lamps = lamps;

  return {
    setTargets(t) {
      targets = t;
      g1 = device.createBindGroup({ layout: bgl1, entries: [{ binding: 0, resource: t.g.depthView }, { binding: 1, resource: t.g.albedoView }, { binding: 2, resource: t.g.normalView }, { binding: 3, resource: t.g.matView }] });
    },
    update(st) {
      UB.set([shared.env.night, num("lampspill", 0.03), high ? 2.5 : 1.0, mode === "sprite" ? 0 : num("lampgain", 1),
        mode === "surface" ? 0 : 1, num("lamphalo", 1), 0.003, shared.env.late ?? 0,
        num("lampshadow", high ? 3 : 5), num("lampthick", 14), Q.has("lamppool") ? num("lamppool", 1) : poolGain(st?.S?.exposure ?? 0), ctx.canvas?.clientHeight ?? 0]);
      device.queue.writeBuffer(ubuf, 0, UB);
    },
    encodeAfterLighting(enc, st, prof) {
      // By day every lamp is off (the vertex stage would cull all 36 x n vertices one by one): no pass at all.
      if (!targets || !g1 || total === 0 || mode === "sprite" || !(shared.env.night > 0)) return;
      const pass = enc.beginRenderPass({ label: "lamps volume", colorAttachments: [{ view: targets.hdrView, loadOp: "load", storeOp: "store" }], depthStencilAttachment: { view: targets.g.depthView, depthReadOnly: true }, timestampWrites: prof?.writes("lamps:world") });
      pass.setPipeline(pVolume); pass.setBindGroup(0, g0); pass.setBindGroup(1, g1);
      for (const g of groups.values()) if (g.count && shown(g)) { pass.setVertexBuffer(0, g.buf); pass.draw(36, g.count); }
      pass.end();
    },
    drawForward(pass) {
      if (total === 0) return;
      pass.setPipeline(pSprite); pass.setBindGroup(0, g0);
      for (const g of groups.values()) if (g.count && shown(g)) { pass.setVertexBuffer(0, g.buf); pass.draw(4, g.count); }
    },
    get stats() { return { lamps: total, groups: groups.size }; },
  };
}
