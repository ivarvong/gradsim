// Deferred lighting: G-buffer -> HDR. One sun through the atmosphere's transmittance, cascaded shadows with a
// heightfield-traced far shadow beyond them, sky irradiance and reflections from the atmosphere's own environment,
// ground-truth-style ambient occlusion, then aerial perspective from the froxel volume. The sky is the same pass.
import { fullscreenPipeline, tex } from "./gpu.js";
import { FRAME_WGSL, ATMOS_WGSL, BRDF_WGSL, CLOUD_WGSL } from "./shaders/common.js";
import { cloudShadowWGSL } from "./clouds/index.js";

export const SHADOW_WGSL = /* wgsl */`
struct Shadow {
  mats: array<mat4x4f, 5>,    // camera-relative curved world -> cascade clip (0..3), -> the aircraft's layer (4)
  splits: vec4f,              // far distance of each cascade (m from the camera)
  texel: vec4f,               // world metres per shadow texel, per cascade
  farMap: vec4f,              // far shadow: x0, z0, 1/width, 1/height in W (uv = (xz - x0z0) * inv)
  params: vec4f,              // shadow map size, far-shadow on, canopy shell start (m), sky visibility ready (skyvis.js)
  ac: vec4f,                  // the aircraft's layer: half side and depth half range (m), metres a texel, on; w: contact shadows on
  farMap2: vec4f,             // the outer far shadow (terrain.js, the far field casting on itself): x0, z0, 1/width, 1/height; x0 > 1e8: none
}`;

export const MAT = { default: 0, foliage: 1, clearcoat: 2, water: 3, emissive: 4, leaf: 5 };

const AO_FS = FRAME_WGSL + /* wgsl */`
@group(0) @binding(0) var<uniform> F: Frame;
@group(0) @binding(1) var depthT: texture_depth_2d;
@group(0) @binding(2) var normalT: texture_2d<f32>;

fn viewPos(px: vec2i, size: vec2f) -> vec3f {
  let d = textureLoad(depthT, px, 0);
  let z = F.misc.z / max(d, 1e-9);
  let uv = (vec2f(px) + 0.5) / size;
  // F.jitter.zw: the boresight in NDC (0 unless the projection is off-centre: renderer.js, the flight page's cockpit view).
  return vec3f((uv.x * 2.0 - 1.0 - F.jitter.z) * F.proj.x * z, (1.0 - uv.y * 2.0 - F.jitter.w) * F.proj.y * z, -z);
}
@fragment fn fs(i: FsOut) -> @location(0) vec4f {
  let full = vec2i(F.res.xy);
  let px = min(vec2i(i.pos.xy) * 2, full - 1);
  let size = F.res.xy;
  let d = textureLoad(depthT, px, 0);
  if (d <= 0.0) { return vec4f(1.0, 0.0, 0.0, 1.0); }
  let P = viewPos(px, size);
  let nW = textureLoad(normalT, px, 0).xyz;
  let N = normalize((F.view * vec4f(nW, 0.0)).xyz);
  let V = normalize(-P);
  // World radius grows gently with distance so far trees and buildings still ground themselves.
  let radius = clamp(0.9 + 0.035 * -P.z, 0.9, 60.0);
  let pxPerM = size.y / (2.0 * F.proj.y * -P.z);
  let rpx = min(radius * pxPerM, 96.0);
  if (rpx < 1.5) { return vec4f(1.0, -P.z, 0.0, 1.0); }
  let noise = ign(vec2f(i.pos.xy), F.misc.y);
  let noise2 = ign(vec2f(i.pos.yx) + 31.0, F.misc.y);
  var vis = 0.0;
  let SL = 2; let ST = 5;
  for (var s = 0; s < SL; s++) {
    let phi = (f32(s) + noise) / f32(SL) * PI;
    let dir = vec2f(cos(phi), sin(phi));
    let dv = vec3f(dir, 0.0);
    let ortho = dv - dot(dv, V) * V;
    let axis = normalize(cross(dv, V));
    let pn = N - axis * dot(N, axis);
    let pl = length(pn);
    let sgn = sign(dot(ortho, pn));
    let cosN = sat(dot(pn, V) / max(pl, 1e-4));
    let n = sgn * acos(cosN);
    var hc = vec2f(-1.0, -1.0);
    for (var side = 0; side < 2; side++) {
      let sd = f32(side) * 2.0 - 1.0;
      for (var k = 0; k < ST; k++) {
        let t = (f32(k) + noise2) / f32(ST);
        let off = dir * sd * (1.5 + t * t * rpx);
        let q = vec2i(vec2f(px) + 0.5 + vec2f(off.x, -off.y));
        if (q.x < 0 || q.y < 0 || q.x >= full.x || q.y >= full.y) { continue; }
        let S = viewPos(q, size);
        let dl = S - P; let len = length(dl);
        let c = dot(dl / max(len, 1e-5), V);
        let fall = sat(len / radius); let wgt = 1.0 - fall * fall;
        hc[side] = max(hc[side], mix(-1.0, c, wgt));
      }
    }
    let h0 = n + max(-acos(hc.x) - n, -PI / 2.0);
    let h1 = n + min(acos(hc.y) - n, PI / 2.0);
    let a = 0.25 * ((cosN + 2.0 * h0 * sin(n) - cos(2.0 * h0 - n)) + (cosN + 2.0 * h1 * sin(n) - cos(2.0 * h1 - n)));
    vis += pl * a;
  }
  return vec4f(sat(vis / f32(SL)), -P.z, 0.0, 1.0);
}`;

const AO_BLUR_FS = /* wgsl */`
@group(0) @binding(0) var aoT: texture_2d<f32>;
@fragment fn fs(i: FsOut) -> @location(0) vec4f {
  let px = vec2i(i.pos.xy); let size = vec2i(textureDimensions(aoT));
  let c = textureLoad(aoT, px, 0);
  var s = 0.0; var w = 0.0;
  for (var y = -2; y <= 1; y++) { for (var x = -2; x <= 1; x++) {
    let q = clamp(px + vec2i(x, y), vec2i(0), size - 1);
    let t = textureLoad(aoT, q, 0);
    let k = 1.0 / (1e-3 + abs(t.g - c.g) / max(c.g, 1e-3) * 30.0 + 0.05);
    s += t.r * k; w += k;
  } }
  return vec4f(s / w, c.g, 0.0, 1.0);
}`;

const LIGHT_FS = FRAME_WGSL + ATMOS_WGSL + BRDF_WGSL + CLOUD_WGSL + SHADOW_WGSL + /* wgsl */`
@group(0) @binding(0) var<uniform> F: Frame;
@group(0) @binding(1) var<uniform> S: Shadow;
@group(0) @binding(2) var depthT: texture_depth_2d;
@group(0) @binding(3) var albedoT: texture_2d<f32>;
@group(0) @binding(4) var normalT: texture_2d<f32>;
@group(0) @binding(5) var matT: texture_2d<f32>;
@group(0) @binding(6) var aoT: texture_2d<f32>;
@group(0) @binding(7) var shadowT: texture_depth_2d_array;
@group(0) @binding(8) var shadowS: sampler_comparison;
@group(0) @binding(9) var farShadowT: texture_2d<f32>;
@group(0) @binding(10) var transT: texture_2d<f32>;
@group(0) @binding(11) var skyT: texture_2d<f32>;
@group(0) @binding(12) var apT: texture_3d<f32>;
@group(0) @binding(13) var envT: texture_2d<f32>;
@group(0) @binding(14) var irrT: texture_2d<f32>;
@group(0) @binding(15) var lin: sampler;
@group(0) @binding(16) var linWrap: sampler;
` + cloudShadowWGSL({ uniform: 17, texture: 18, sampler: "lin" }) + /* wgsl */`
@group(0) @binding(19) var skyVisT: texture_2d<f32>;
@group(0) @binding(20) var farShadow2T: texture_2d<f32>;

/** skyvis.js at a pixel: (V, sunlit fraction of the occluders), V between the ground's and the canopy's receiver by height. */
fn skyVis(xz: vec2f, worldY: f32) -> vec2f {
  let uv = (xz - S.farMap.xy) * S.farMap.zw;
  if (S.params.w < 0.5 || any(uv < vec2f(0.0)) || any(uv > vec2f(1.0))) { return vec2f(1.0); }
  let t = textureSampleLevel(skyVisT, lin, uv, 0.0);
  // The canopy receiver stands at the shell's height; a pixel between the ground and 25 m above it is interpolated.
  let k = sat((worldY - t.a - 1.5) / 25.0);
  return vec2f(mix(t.r, t.g, k), t.b);
}

fn cascadeShadow(c: i32, rel: vec3f, N: vec3f, nl: f32, rot: f32) -> f32 {
  let tx = S.texel[c];
  // Normal offset, larger at grazing light, then a rotated disc of comparison taps.
  let p = rel + N * tx * (1.0 + 2.5 * (1.0 - nl)) + F.sunDir.xyz * tx * 1.0;
  let q = S.mats[c] * vec4f(p, 1.0);
  let uv = vec2f(q.x * 0.5 + 0.5, 0.5 - q.y * 0.5);
  if (any(uv < vec2f(0.002)) || any(uv > vec2f(0.998))) { return 1.0; }
  let inv = 1.0 / S.params.x;
  // Penumbra: about 0.5 m of blur near the camera, never under 1.3 texels.
  let rad = max(1.3, 0.45 / tx) * inv;
  var s = 0.0;
  let n = 12;
  for (var k = 0; k < n; k++) {
    let r = sqrt((f32(k) + 0.5) / f32(n)); let a = f32(k) * 2.39996323 + rot * 6.2831853;
    s += textureSampleCompareLevel(shadowT, shadowS, uv + vec2f(cos(a), sin(a)) * r * rad, c, q.z + 0.00004);
  }
  return s / f32(n);
}
fn farShadow(xz: vec2f) -> f32 {
  if (S.params.y < 0.5) { return 1.0; }
  let uv = (xz - S.farMap.xy) * S.farMap.zw;
  // Inside the region: the inner map; a 3 % margin cross-fades to the outer one so the hand-off is not a line.
  let inner = textureSampleLevel(farShadowT, lin, clamp(uv, vec2f(0.0), vec2f(1.0)), 0.0).r;
  let e = min(min(uv.x, 1.0 - uv.x), min(uv.y, 1.0 - uv.y));
  let wIn = smoothstep(0.0, 0.03, e);
  if (wIn >= 1.0) { return inner; }
  let uv2 = (xz - S.farMap2.xy) * S.farMap2.zw;
  var outer = 1.0;
  if (S.farMap2.x < 1e8 && all(uv2 > vec2f(0.0)) && all(uv2 < vec2f(1.0))) { outer = textureSampleLevel(farShadow2T, lin, uv2, 0.0).r; }
  return mix(outer, inner, wIn);
}
/**
 * The aircraft's shadow from its own layer (array layer 4: an orthographic map along the light over its bounding
 * sphere, 2 x ac.x metres a side, re-rendered every frame), with the penumbra of the light's disc: percentage-closer
 * soft shadows (Fernando 2005, "Percentage-Closer Soft Shadows", SIGGRAPH sketch): a blocker search gives the mean
 * distance d from receiver to occluder along the light, the penumbra's half width is d tan(angular radius) (similar
 * triangles, the disc of half angle acos(F.sunDir.w)), and the comparison filter is that wide. At 150 m above the
 * ground at a 6.6 deg sun the ground is 1.3 km behind the aircraft and the penumbra 12 m wide: its shadow there is a
 * faint smudge, as it is in photographs; on its own skin the shadows are sharp.
 * APPROXIMATION: 16 + 16 taps, the search over a disc of the widest penumbra the layer allows; the filter is uniform
 * over the disc where the true kernel is the disc's projection (a uniform disc too, for a disc light: exact in shape,
 * approximate in the blocker depth, which is a mean).
 */
fn aircraftShadow(rel: vec3f, N: vec3f, nl: f32, rot: f32) -> f32 {
  if (S.ac.z < 0.5) { return 1.0; }
  let ra = S.ac.x; let tx = S.ac.y;
  let p = rel + N * tx * (1.0 + 2.5 * (1.0 - nl)) + F.sunDir.xyz * tx * 2.0;
  let q = S.mats[4] * vec4f(p, 1.0);
  let zr = (q.z - 0.5) * 2.0 * ra;                 // metres toward the light from the aircraft's centre
  if (zr > ra) { return 1.0; }
  let uv = vec2f(q.x * 0.5 + 0.5, 0.5 - q.y * 0.5);
  let tanR = select(tan(acos(clamp(F.sunDir.w, -1.0, 1.0))), 0.15, F.sunDir.w > 1.5);   // the sky's glow: a wide source
  // Nothing of the aircraft can reach a receiver farther off its footprint than the widest penumbra.
  let reach = ra + (ra - zr) * tanR;
  if (any(abs(uv - 0.5) * 2.0 * ra > vec2f(reach))) { return 1.0; }
  // Blocker search over the disc the light's disc could be occluded through.
  let sR = min(ra, (ra - zr) * tanR + 2.0 * tx) / (2.0 * ra);
  let n = 16;
  var dSum = 0.0; var cnt = 0.0;
  let size = vec2f(textureDimensions(shadowT).xy);
  for (var k = 0; k < n; k++) {
    let r = sqrt((f32(k) + 0.5) / f32(n)); let a = f32(k) * 2.39996323 + rot * 6.2831853;
    let t = uv + vec2f(cos(a), sin(a)) * r * sR;
    if (any(t < vec2f(0.0)) || any(t > vec2f(1.0))) { continue; }
    let d = textureLoad(shadowT, vec2i(t * size), 4, 0);
    let zb = (d - 0.5) * 2.0 * ra;
    if (d > 0.0 && zb > zr + 2.0 * tx) { dSum += zb - zr; cnt += 1.0; }
  }
  if (cnt < 0.5) { return 1.0; }
  let wPen = max((dSum / cnt) * tanR, 1.5 * tx) / (2.0 * ra);
  var s = 0.0;
  let zRef = clamp(q.z, 1e-7, 1.0) + 0.00002;
  for (var k = 0; k < n; k++) {
    let r = sqrt((f32(k) + 0.5) / f32(n)); let a = f32(k) * 2.39996323 + (1.0 - rot) * 6.2831853;
    let t = uv + vec2f(cos(a), sin(a)) * r * wPen;
    if (any(t < vec2f(0.0)) || any(t > vec2f(1.0))) { s += 1.0; continue; }
    s += textureSampleCompareLevel(shadowT, shadowS, t, 4, zRef);
  }
  return s / f32(n);
}
/**
 * Screen-space contact shadow: a short march toward the light through the depth buffer, for the detail the shadow
 * maps' texels cannot hold (a wheel on the ramp, a seam, a panel edge, a pebble). The ray is (0.1 .. 2 m) long,
 * growing with distance so it covers a few cascade texels; a hit is a depth sample in front of the ray by less than a
 * thickness (so the silhouette of something far in front casts nothing). After the approach of Sousa, Wihlidal et al.
 * (Crytek / EA, "contact shadows") and Bend Studio's screen-space shadows (Days Gone, 2019): one jittered ray, 12 steps,
 * TAA resolves the jitter. APPROXIMATION: what the screen does not see casts nothing; the thickness is a guess.
 */
fn contactShadow(rel: vec3f, N: vec3f, dist: f32, rot: f32) -> f32 {
  let len = clamp(0.02 * dist, 0.1, 2.0);
  let o = rel + N * (0.002 + 0.0004 * dist);
  let size = vec2f(textureDimensions(depthT));
  for (var k = 0; k < 12; k++) {
    let t = len * (f32(k) + rot) / 12.0;
    let c = F.viewProj * vec4f(o + F.sunDir.xyz * t, 1.0);
    if (c.w <= 0.0) { break; }
    let uv = vec2f(c.x / c.w * 0.5 + 0.5, 0.5 - c.y / c.w * 0.5);
    if (any(uv <= vec2f(0.0)) || any(uv >= vec2f(1.0))) { break; }
    let d = textureLoad(depthT, vec2i(uv * size), 0);
    if (d <= 0.0) { continue; }
    let sceneZ = F.misc.z / d;
    let dz = c.w - sceneZ;
    if (dz > 0.002 * c.w && dz < 0.25 + 0.01 * c.w) { return 0.0; }
  }
  return 1.0;
}
fn sunShadow(rel: vec3f, xz: vec2f, dist: f32, N: vec3f, nl: f32, px: vec2f) -> f32 {
  let rot = ign(px, F.misc.y);
  return min(sunShadowWorld(rel, xz, dist, N, nl, rot), aircraftShadow(rel, N, nl, rot));
}
fn sunShadowWorld(rel: vec3f, xz: vec2f, dist: f32, N: vec3f, nl: f32, rot: f32) -> f32 {
  let far = farShadow(xz);
  var c = 3;
  if (dist < S.splits.x) { c = 0; } else if (dist < S.splits.y) { c = 1; } else if (dist < S.splits.z) { c = 2; }
  if (dist >= S.splits.w) { return far; }
  var s = cascadeShadow(c, rel, N, nl, rot);
  // Dithered hand-off to the next cascade over the last 12 % of each range; to the far shadow at the end.
  let edge = S.splits[c];
  let t = sat((dist - edge * 0.88) / (edge * 0.12));
  if (c < 3) { if (t > rot) { s = cascadeShadow(c + 1, rel, N, nl, rot); } }
  else { s = mix(s, far, t); }
  // The far map also carries hills outside every cascade's reach toward the sun.
  return min(s, mix(1.0, far, sat(dist / 1500.0)));
}

/** Veiling glare of the sun in the lens (CIE disability-glare form, L = 10 E / theta^2, scaled down for a clean lens):
 *  bloom cannot carry it because the disc is far above the HDR target's useful range. Occluded by scene depth. */
fn sunGlare(dir: vec3f, sun: vec3f, Ecam: vec3f) -> vec3f {
  let c = dot(dir, sun);
  if (c < 0.3) { return vec3f(0.0); }
  let sc = F.viewProj * vec4f(sun, 0.0);
  var vis = 1.0;
  if (sc.w > 0.0) {
    let suv = vec2f(sc.x / sc.w * 0.5 + 0.5, 0.5 - sc.y / sc.w * 0.5);
    let edge = min(min(suv.x, 1.0 - suv.x), min(suv.y, 1.0 - suv.y));
    if (edge > 0.0) {
      var open = 0.0;
      for (var k = 0; k < 12; k++) {
        let a = f32(k) * 2.399963; let r = sqrt((f32(k) + 0.5) / 12.0) * 10.0;
        let q = clamp(vec2i(suv * F.res.xy + vec2f(cos(a), sin(a)) * r), vec2i(0), vec2i(F.res.xy) - 1);
        open += select(0.0, 1.0, textureLoad(depthT, q, 0) <= 0.0);
      }
      vis = mix(1.0, open / 12.0, smoothstep(0.0, 0.03, edge));
    }
  }
  let th = acos(min(c, 1.0)) * 57.29578;
  return Ecam * (10.0 * 0.22 / (th * th + 0.35)) * (1.0 - smoothstep(20.0, 55.0, th)) * vis;
}

struct Out { @location(0) color: vec4f }
@fragment fn fs(i: FsOut) -> Out {
  var o: Out;
  let px = vec2i(i.pos.xy);
  let uv = i.pos.xy * F.res.zw;
  let ndc = vec2f(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0);
  let depth = textureLoad(depthT, px, 0);
  let fp = F.invViewProj * vec4f(ndc, 0.5, 1.0);
  let dir = normalize(fp.xyz / fp.w);
  let altKm = max((F.camPos.y - F.camPos.w) * 0.001, 0.0005);
  let sun = F.sunDir.xyz;
  let E0 = F.sunE.rgb; let ex = F.sunE.w;
  if (depth <= 0.0) {
    var L = skyWithCloud(skyLut(skyT, linWrap, dir, altKm), dir, altKm, F.camPos.xz, sun, F.dbg.z, transT, lin) * E0;
    // The sun's disc: its illuminance over its solid angle, dimmed by the air in the way, limb-darkened.
    let cs = dot(dir, sun);
    let cr = F.sunDir.w;
    if (cs > cr) {
      let r0 = RG + altKm;
      let horizon = -sqrt(max(0.0, 1.0 - (RG / r0) * (RG / r0)));
      if (dir.y > horizon) {
        let omega = 2.0 * PI * (1.0 - cr);
        let rr = sqrt(sat((1.0 - cs) / (1.0 - cr)));
        let mu = sqrt(max(1.0 - rr * rr, 0.0));
        let limb = vec3f(1.0) - vec3f(0.55, 0.65, 0.8) * (1.0 - mu);
        L += E0 * transLut(transT, lin, altKm, dir.y) * limb / omega * smoothstep(cr, cr + (1.0 - cr) * 0.06, cs);
      }
    }
    L += sunGlare(dir, sun, E0 * sunTrans(transT, lin, altKm, sun.y));
    o.color = vec4f(min(L * ex, vec3f(400.0)), 1.0);
    return o;
  }
  let p4 = F.invViewProj * vec4f(ndc, depth, 1.0);
  let rel = p4.xyz / p4.w;
  let dist = length(rel);
  let V = -rel / dist;
  let worldY = F.camPos.y + uncurveY(rel);
  let xz = F.camPos.xz + rel.xz;
  let g0 = textureLoad(albedoT, px, 0);
  let g1 = textureLoad(normalT, px, 0);
  let g2 = textureLoad(matT, px, 0);
  let albedo = g0.rgb; let rough = max(g0.a, 0.03);
  let N = normalize(g1.xyz); let matId = i32(g1.w + 0.5);
  var metal = g2.r; let bakedAo = g2.g; let param = g2.b;
  // Leaves (veg/): RT2.r is not metalness but the share of the sun's beam that reaches the leaf through its own crown.
  var crownSun = 1.0;
  // RT2.a of a leaf is not the matte term but 1 - the share of the sky behind it that reaches its back through the
  // crown (veg/: the back faces away from the eye, into the crown; 0 = open, as a leaf on its own).
  var matte = g2.a; var backSky = 1.0;
  if (matId == ${MAT.leaf}) { crownSun = metal; metal = 0.0; backSky = 1.0 - g2.a; matte = 0.0; }

  // Ambient occlusion: depth-aware 4-tap upsample of the half-resolution result.
  let viewZ = F.misc.z / depth;
  let hp = i.pos.xy * 0.5 - 0.5; let hb = floor(hp); let hf = hp - hb;
  let hsize = vec2i(textureDimensions(aoT));
  var ao = 0.0; var aw = 0.0;
  for (var y = 0; y < 2; y++) { for (var x = 0; x < 2; x++) {
    let t = textureLoad(aoT, clamp(vec2i(hb) + vec2i(x, y), vec2i(0), hsize - 1), 0);
    let wb = mix(1.0 - hf.x, hf.x, f32(x)) * mix(1.0 - hf.y, hf.y, f32(y));
    let w = wb / (1e-3 + abs(t.g - viewZ) / viewZ * 40.0 + 0.02);
    ao += t.r * w; aw += w;
  } }
  ao = min(ao / max(aw, 1e-6), 1.0) * bakedAo;

  let nlRaw = dot(N, sun);
  let nl = sat(nlRaw);
  let nv = max(dot(N, V), 1e-3);
  var shadow = 1.0;
  if (nl > 0.0 || matId == ${MAT.foliage} || matId == ${MAT.leaf}) { shadow = sunShadow(rel, xz, dist, N, max(nl, 0.15), i.pos.xy) * crownSun; }
  // Contact shadows on solid surfaces only (leaves are their own crown's business; water is shaded apart).
  if (shadow > 0.0 && nl > 0.0 && S.ac.w > 0.5 && (matId == ${MAT.default} || matId == ${MAT.clearcoat})) { shadow *= contactShadow(rel, N, dist, ign(i.pos.xy, F.misc.y + 17.0)); }
  let hKm = max((worldY - F.camPos.w) * 0.001, 0.0005);
  let Esun = E0 * sunTrans(transT, lin, hKm, sun.y) * cloudShadow(xz, worldY - F.camPos.w);
  let sunL = Esun * shadow;
  let Esky = textureSampleLevel(irrT, linWrap, envUv(N), 0.0).rgb * E0;
  // Large-scale sky visibility (skyvis.js: the terrain and canopy height field from 12 m out) with the screen-space AO:
  // disjoint ranges near the camera (GTAO's radius is ~1 m there) multiply; far away GTAO's radius grows to tens of
  // metres and sees the same occluders, so the two combine by min there instead of counting them twice.
  let sv = skyVis(xz, worldY);
  let gtaoR = clamp(0.9 + 0.035 * viewZ, 0.9, 60.0);
  ao = mix(ao * sv.x, min(ao, sv.x), sat(gtaoR / 12.0));
  // Multi-bounce AO (Jimenez): bright surfaces fill their own creases.
  let aoM = max(vec3f(ao), ((ao * (2.0404 * albedo - 0.3324) + (-4.7951 * albedo + 0.6417)) * ao + (2.7552 * albedo + 0.6903)) * ao);
  // RT2 alpha scales the dielectric reflectance down (0 = the usual 4 %, 1 = none) for matte blacks.
  let f0 = mix(vec3f(0.04) * (1.0 - matte), albedo, metal);
  let diffC = albedo * (1.0 - metal);
  let H = normalize(V + sun);
  let nh = sat(dot(N, H)); let vh = sat(dot(V, H));
  let a = rough * rough;
  var Lo = diffC / PI * (sunL * nl + Esky * aoM);
  // One bounce from what hides the sky (skyvis.js): the occluded cosine-weighted fraction (1 - V) sees walls of
  // albedo 0.15 lit by the sun at its elevation where the far shadow says they are lit, and by half the sky.
  if (S.params.w > 1.5) {   // ?svb=1 only: the crowns come out brighter than the reference with it (rounds/P03); to be validated against ptv=2
    let Eocc = Esun * sv.y * sqrt(max(1.0 - sun.y * sun.y, 0.0)) * 0.5 + textureSampleLevel(irrT, linWrap, envUv(vec3f(0.0, 1.0, 0.0)), 0.0).rgb * E0 * 0.5;
    Lo += diffC / PI * 0.15 * Eocc * (1.0 - sv.x);
  }
  // Rough surfaces do not reach a mirror's grazing reflectance (their microfacets shadow each other): cap F90.
  let Fs = f0 + (max(vec3f((1.0 - rough) * (1.0 - rough)), f0) - f0) * pow(1.0 - vh, 5.0);
  Lo += Fs * (dGGX(nh, a) * vSmith(nv, nl, a)) * sunL * nl;
  let R = reflect(-V, N);
  let maxMip = f32(textureNumLevels(envT)) - 1.0;
  let specAo = sat(pow(nv + ao, exp2(-16.0 * rough - 1.0)) - 1.0 + ao);
  // Reflections below the horizon see the scene, which the environment only estimates: fade them by occlusion.
  let envL = textureSampleLevel(envT, linWrap, envUv(R), rough * maxMip).rgb * E0;
  Lo += envL * envBRDF(f0, rough, nv) * specAo;

  if (matId == ${MAT.foliage}) {
    // Leaves: light through the crown when the sun is behind it, and a soft wrap so crowns do not go black.
    let back = sat(-nlRaw * 0.6 + 0.4) * sat(dot(-V, sun) * 0.5 + 0.5);
    // Transmitted light is not cut by the crown's own leaves (the g-buffer's occlusion term carries that), only by
    // what stands between the tree and the sun: test the shadow a few metres toward the sun.
    let shT = sunShadow(rel + sun * 5.0, xz + sun.xz * 5.0, dist, N, 1.0, i.pos.xy);
    Lo += albedo * vec3f(1.25, 1.2, 0.45) / PI * Esun * mix(shadow, shT, 0.8) * back * param * 0.9;
  } else if (matId == ${MAT.leaf}) {
    // A leaf (veg/shaders.js): a thin two-sided scatterer. The normal faces the eye; with the sun behind the blade
    // its light comes through, coloured by the same pigments that colour its reflection (veg/species.js leafTransOf:
    // transmittance = T0 * ((R - Rs) / R0)^KT, the Beer-Lambert pair of the reflectance in the albedo, constants fitted
    // to measured leaf spectra, veg notebook spectra/), and the sky lights the far side.
    let T = vec3f(0.367) * pow(max(albedo - 0.031, vec3f(1e-4)) / vec3f(0.552), vec3f(0.46, 0.50, 0.33)) * param;   // veg/species.js LEAF_T0, LEAF_RS, LEAF_R0, LEAF_KT
    let EskyBack = textureSampleLevel(irrT, linWrap, envUv(-N), 0.0).rgb * E0;
    Lo += T / PI * (sunL * sat(-nlRaw) + EskyBack * aoM * backSky);
    // Light scattered leaf to leaf inside a sunlit crown: what makes a canopy glow rather than go black in its folds.
    // One further bounce of the beam off and through neighbouring leaves, isotropic (albedo + T is the leaf's single-
    // scattering albedo), reaching this leaf in proportion to the beam that reaches its part of the crown. Where another
    // crown shades this part (the cascade's shadow), its neighbours are in that shade too: no floor (veg notebook r08:
    // the 0.35 floor lit crowns in crown-to-crown shadow; canopy FLIP 0.278 -> 0.263 without it).
    Lo += albedo / PI * Esun * (albedo + T) * (0.5 * crownSun * shadow * bakedAo);
  } else if (matId == ${MAT.clearcoat}) {
    // Clearcoat: a smooth dielectric layer over the paint.
    let cr = 0.06; let ca = cr * cr;
    let Fc = 0.04 + 0.96 * pow(1.0 - nv, 5.0);
    let FcH = 0.04 + 0.96 * pow(1.0 - vh, 5.0);
    let coatSun = FcH * dGGX(nh, ca) * vSmith(nv, nl, ca) * sunL * nl;
    let coatEnv = textureSampleLevel(envT, linWrap, envUv(R), cr * maxMip).rgb * E0 * Fc * specAo;
    Lo = Lo * (1.0 - Fc * param) + (coatSun + coatEnv) * param;
  } else if (matId == ${MAT.emissive}) {
    Lo += albedo * param * param * 4000.0 * F.dbg.w;   // param holds the square root (8 bits reach down to 0.06 cd/m^2)
  } else if (matId == ${MAT.water}) {
    // Water: wind waves as an analytic normal (resolved near, folded into roughness far), Fresnel reflection of the
    // sky-view LUT, a short screen-space march for what stands on the shore, the sun's glitter, a tinted body.
    let tm = F.misc.x;
    // Each wave train fades out as its wavelength nears the pixel's footprint on the water (stretched at grazing
    // angles); what fades from the normal goes into the lobe's width, so far water glitters broadly, not in moire.
    let foot = dist * F.proj.y * 2.0 / F.res.y / max(nv, 0.04);
    let k0 = 1.0 - smoothstep(0.08, 0.30, foot * 0.55 / 6.283); let k1 = 1.0 - smoothstep(0.08, 0.30, foot * 1.30 / 6.283);
    let k2 = 1.0 - smoothstep(0.08, 0.30, foot * 2.90 / 6.283); let k3 = 1.0 - smoothstep(0.08, 0.30, foot * 6.10 / 6.283);
    // Wind waves: six trains with irregular headings; a slow noise bends every crest (phase warp) and gusts
    // modulate the amplitude in patches, so the surface never lines up into corduroy.
    let warp = vec2f(vnoise(xz * 0.035 + 3.0), vnoise(xz * 0.035 + 41.0)) * 9.0 + vec2f(vnoise(xz * 0.17 + 7.0), vnoise(xz * 0.17 + 23.0)) * 2.4;
    let gust = 0.55 + 0.9 * vnoise(xz * 0.012 + vec2f(tm * 0.02, 5.0));
    let wp = xz + warp;
    var g = vec2f(0.0);
    g += vec2f(0.80, 0.60) * cos(dot(wp, vec2f(0.80, 0.60)) * 0.55 + tm * 1.3) * 0.026 * k0;
    g += vec2f(0.31, 0.95) * cos(dot(wp, vec2f(0.31, 0.95)) * 0.83 + tm * 1.7 + 1.3) * 0.024 * k0;
    g += vec2f(-0.35, 0.94) * cos(dot(wp, vec2f(-0.35, 0.94)) * 1.30 + tm * 2.1) * 0.030 * k1;
    g += vec2f(0.98, 0.17) * cos(dot(wp, vec2f(0.98, 0.17)) * 1.93 + tm * 2.6 + 4.1) * 0.030 * k1;
    g += vec2f(0.95, -0.30) * cos(dot(wp, vec2f(0.95, -0.30)) * 2.90 + tm * 3.2) * 0.034 * k2;
    g += vec2f(0.20, 0.98) * cos(dot(wp, vec2f(0.20, 0.98)) * 6.10 + tm * 4.6) * 0.034 * k3;
    g += (vec2f(vnoise(xz * 0.9 + tm * 0.4), vnoise(xz * 0.9 + 17.0 - tm * 0.3)) - 0.5) * 0.07 * k1;
    g += (vec2f(vnoise(xz * 3.1 - tm * 0.7), vnoise(xz * 3.1 + 29.0 + tm * 0.6)) - 0.5) * 0.06 * k2;
    g *= gust;
    let Nw = normalize(vec3f(-g.x, 1.0, -g.y));
    let lost = 0.030 * 0.030 * (1.0 - k0 * k0) + 0.035 * 0.035 * (1.0 - k1 * k1) * 1.7 + 0.040 * 0.040 * (2.0 - k2 * k2 - k3 * k3);
    // Roughness from the slope variance no longer resolved, and never under the open-water slope variance of a light
    // breeze (Cox and Munk 1954: mss = 0.003 + 0.00512 U, U = 3 m/s) once the waves are below the pixel: without it
    // a reservoir at range mirrored the bright horizon as a flat white slab (clouds team, round d23 slab).
    let farMss = (0.003 + 0.00512 * 3.0) * (1.0 - k1);
    let aw = sqrt(max(0.035 * 0.035 + lost * 0.5 * 4.0, farMss));
    let nvw = max(dot(Nw, V), 1e-3);
    let Fw = 0.02 + 0.98 * pow(1.0 - nvw, 5.0);
    var Rw = reflect(-V, Nw); Rw.y = abs(Rw.y) + 0.002; Rw = normalize(Rw);
    // The sky with the cloud deck (as the sky pixels have it), not the clear sky. (The world/ module's water, when it
    // is loaded, draws water itself with the full clouds: world/water.js.)
    var refl = skyWithCloud(skyLut(skyT, linWrap, Rw, hKm), Rw, hKm, F.camPos.xz, sun, F.dbg.z, transT, lin) * E0;
    // What stands on the far shore, found in the depth buffer along the mirrored ray and shaded roughly.
    var t = 3.0 * (0.75 + 0.5 * ign(i.pos.xy, F.misc.y));
    for (var k = 0; k < 14; k++) {
      let q = rel + Rw * t;
      let c4 = F.viewProj * vec4f(q, 1.0);
      if (c4.w <= 0.0) { break; }
      let quv = vec2f(c4.x / c4.w * 0.5 + 0.5, 0.5 - c4.y / c4.w * 0.5);
      if (quv.x < 0.0 || quv.x > 1.0 || quv.y < 0.0 || quv.y > 1.0) { break; }
      let qp = vec2i(quv * F.res.xy);
      let dq = textureLoad(depthT, qp, 0);
      let zq = c4.z / c4.w;
      if (dq > zq && F.misc.z / dq > F.misc.z / zq - max(t * 0.6, 6.0)) {
        let ha = textureLoad(albedoT, qp, 0).rgb;
        let hid = i32(textureLoad(normalT, qp, 0).w + 0.5);
        if (hid != ${MAT.water}) { refl = ha / PI * (Esky * 0.8 + Esun * 0.30) * mix(1.0, 0.6, sat(t / 300.0)); }
        break;
      }
      t *= 1.55;
    }
    let Hw = normalize(V + sun);
    let nlw = sat(dot(Nw, sun));
    let glit = dGGX(sat(dot(Nw, Hw)), aw * aw) * vSmith(nvw, nlw, aw * aw) * fSchlick(vec3f(0.02), sat(dot(V, Hw))) * Esun * shadow * nlw;
    let body = albedo / PI * (Esun * shadow * max(sun.y, 0.0) + Esky) * mix(1.0, 2.2, param);
    Lo = body * (1.0 - Fw) + refl * Fw * mix(1.0, 0.75, param) + glit;
  }
  let ap = apLut(apT, lin, uv, dist);
  // Beyond the froxels' useful range the ground dissolves into the sky-view LUT's own radiance along the ray
  // (the two integrals agree in the limit; the froxel one is coarse there), so there is no hard horizon line.
  // Far in-scatter from the sky-view LUT itself: along a long, near-horizontal path the light scattered in before
  // distance d is the whole ray's radiance times (1 - T(d)). The froxels hold T well but their in-scatter is coarse
  // past ~10 km, so the two are cross-faded; ground and sky then meet at the horizon by construction, not by a blend.
  let far = smoothstep(6000.0, 20000.0, dist);
  let skyL = skyLut(skyT, linWrap, normalize(vec3f(dir.x, max(dir.y, 0.004), dir.z)), altKm) * E0;
  // Past the froxels' 120 km (the far field reaches 524 km: globe.js) the transmittance comes from the transmittance
  // LUT along the actual ray: for a ray that meets the ground, T(camera -> point) = T(point, -v) / T(camera, -v)
  // (Bruneton & Neyret 2008, eq. 3 with the reversed ray), per channel, so distant ground reddens and fades as far as
  // it is drawn instead of keeping the 120 km haze. Cross-faded in from 90 km.
  var Tap = vec3f(ap.a);
  if (dist > 90000.0) {
    let pk = vec3f(0.0, RG + altKm, 0.0) + dir * (dist * 0.001);
    let r1 = length(pk);
    let Tl = transLut(transT, lin, r1 - RG, -dot(pk, dir) / r1) / max(transLut(transT, lin, altKm, -dir.y), vec3f(1e-6));
    Tap = mix(Tap, clamp(Tl, vec3f(0.0), vec3f(1.0)), smoothstep(90000.0, 120000.0, dist));
  }
  let inscat = mix(ap.rgb * E0, skyL * (vec3f(1.0) - Tap), far);
  let c = (Lo * Tap + inscat + sunGlare(dir, sun, E0 * sunTrans(transT, lin, altKm, sun.y))) * ex;
  o.color = vec4f(min(c, vec3f(400.0)), 1.0);
  return o;
}`;

export const WGSL = { ao: AO_FS, aoBlur: AO_BLUR_FS, light: LIGHT_FS };

export async function createLighting(gpu, frameBuffer, shadowBuffer, atmo, g, clouds) {
  const { device } = gpu;
  const hw = Math.ceil(g.w / 2), hh = Math.ceil(g.h / 2);
  const aoRaw = tex(gpu, "ao raw", "rg16float", hw, hh, "rs"), ao = tex(gpu, "ao", "rg16float", hw, hh, "rs");
  const hdr = tex(gpu, "hdr", "rgba16float", g.w, g.h, "rs");
  const pAo = await fullscreenPipeline(gpu, "gtao", AO_FS, ["rg16float"]);
  const pBlur = await fullscreenPipeline(gpu, "ao blur", AO_BLUR_FS, ["rg16float"]);
  const pLight = await fullscreenPipeline(gpu, "lighting", LIGHT_FS, ["rgba16float"]);
  const shadowS = device.createSampler({ compare: "greater-equal", minFilter: "linear", magFilter: "linear" });
  const U = { binding: 0, resource: { buffer: frameBuffer } };
  const gAo = device.createBindGroup({ layout: pAo.getBindGroupLayout(0), entries: [U, { binding: 1, resource: g.depthView }, { binding: 2, resource: g.normalView }] });
  const gBlur = device.createBindGroup({ layout: pBlur.getBindGroupLayout(0), entries: [{ binding: 0, resource: aoRaw.createView() }] });
  const hdrView = hdr.createView(), aoRawView = aoRaw.createView(), aoView = ao.createView();
  let gLight = null;
  return {
    hdr, hdrView,
    bind(shadowArrayView, farShadowView, skyVisView, farShadow2View) {
      gLight = device.createBindGroup({ layout: pLight.getBindGroupLayout(0), entries: [U, { binding: 1, resource: { buffer: shadowBuffer } },
        { binding: 2, resource: g.depthView }, { binding: 3, resource: g.albedoView }, { binding: 4, resource: g.normalView }, { binding: 5, resource: g.matView },
        { binding: 6, resource: aoView }, { binding: 7, resource: shadowArrayView }, { binding: 8, resource: shadowS }, { binding: 9, resource: farShadowView },
        { binding: 10, resource: atmo.trans.createView() }, { binding: 11, resource: atmo.sky.createView() }, { binding: 12, resource: atmo.ap.createView() },
        { binding: 13, resource: atmo.env.createView() }, { binding: 14, resource: atmo.irr.createView() }, { binding: 15, resource: atmo.lin }, { binding: 16, resource: atmo.linWrapU },
        { binding: 17, resource: { buffer: clouds.shadow.buffer } }, { binding: 18, resource: clouds.shadow.view }, { binding: 19, resource: skyVisView }, { binding: 20, resource: farShadow2View }] });
    },
    encode(enc, prof) {
      const run = (pipe, group, view, name) => {
        const pass = enc.beginRenderPass({ colorAttachments: [{ view, loadOp: "clear", storeOp: "store" }], timestampWrites: prof?.writes(name) });
        pass.setPipeline(pipe); pass.setBindGroup(0, group); pass.draw(3); pass.end();
      };
      run(pAo, gAo, aoRawView, "ao");
      run(pBlur, gBlur, aoView, "ao-blur");
      run(pLight, gLight, hdrView, "lighting");
    },
  };
}
