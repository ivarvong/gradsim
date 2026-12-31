// Water: the surface of every water body, drawn as its own displaced geometry in its own pass over the lit HDR.
//
//   fields   water-data.js: shore distance, level, depth, shelter and fetch (shared.fields.water, made first).
//   waves    water-waves.js: FFT sea (Tessendorf 2001; JONSWAP, Hasselmann et al. 1973), four cascades, LEAN moments.
//   optics   here: Fresnel (n = 1.34) averaged over the wave slopes (Bruneton, Neyret and Holzschuch 2010, "Real-time
//            realistic ocean lighting": the mean-Fresnel fit and the use of the slope variance for sky reflection);
//            sun glitter as Cox and Munk (1954) wrote it, L = E F p(slope) / (4 cos(view) cos^4(tilt)), with p the
//            Gaussian slope density whose mean is the resolved slope and whose variance is what the pixel cannot
//            resolve (LEAN, Olano and Baker 2010) plus the capillary residual; Smith shadowing for Gaussian slopes
//            (Walter et al. 2007's rational fit); screen-space reflection of the lit scene; refraction of the bed with
//            absorption and backscatter by water type (Gordon et al. 1975: R = 0.33 bb / (a + bb)).
//
// The pass runs after lighting (encodeAfterLighting): it reads the lit scene and its depth, then draws a
// camera-centred clipmap at each body's level. Until the ground carves the bed, the terrain under water is flat at
// the level (and is the old MAT.water): the pass detects that and takes the depth from the field instead.
import { clipGrid, drawGrid } from "../clip-grid.js";
import { shader, tex, fullscreenPipeline, renderPipeline } from "../gpu.js";
import { FRAME_WGSL, ATMOS_WGSL, BRDF_WGSL, CLOUD_WGSL } from "../shaders/common.js";
import { SHADOW_WGSL } from "../lighting.js";
import { attachWater, buildWaterField, windField, windFieldBeside, uploadWaterField, WATER_TYPES } from "./water-data.js";
import { prepareAsset } from "../../../gfx/jobs.js";
import { turns } from "../../../gfx/turns.js";
import { createWaves, coxMunk, LUT, N as WAVE_N } from "./water-waves.js";

const CLIP_LEVELS = 12, MAX_WAKES = 8;
const UF = 276;   // floats in WaterU

const WATER_U = /* wgsl */`
struct WType { a: vec4f, bb: vec4f, bed: vec4f }   // a.w: tidal (the tide moves its level)
struct WaterU {
  field: vec4f,      // x0, z0, 1/dx, 1/dz of the field grid
  sizes: vec4f,      // field size, wind-grid size, far size, sea level
  far: vec4f,        // far grid x0, z0, 1/dx, 1/dz
  bounds: vec4f,     // region min x, min z, max x, max z
  wind: vec4f,       // unit vector the wind blows toward (x, z), speed m/s, gust 0..1
  sim: vec4f,        // time s, tide m, choppiness, rain 0..1
  cascL: vec4f, cascK: vec4f, mssX: vec4f, mssZ: vec4f, varH: vec4f,
  cascOff: array<vec4f, 4>,   // xy: fract(camera in the wave frame / L)
  q: vec4f,          // reflection march steps, far water type, clip N, debug
  lut: vec4f,        // log2 fetch at v = 0, 1 / its range, 1 / (u range x reference wind), wakes
  clip: array<vec4f, ${CLIP_LEVELS}>,
  types: array<WType, 8>,
  wakes: array<vec4f, ${MAX_WAKES * 2}>,   // [x, z, heading x, heading z] [speed m/s, beam m, age s, strength]
}
@group(0) @binding(0) var<uniform> F: Frame;
@group(1) @binding(0) var<uniform> W: WaterU;
@group(1) @binding(1) var fieldT: texture_2d<f32>;
@group(1) @binding(2) var auxT: texture_2d<f32>;
@group(1) @binding(3) var farT: texture_2d<f32>;
@group(1) @binding(4) var lutT: texture_2d<f32>;
@group(1) @binding(5) var dispT: texture_2d_array<f32>;
@group(1) @binding(6) var slopeT: texture_2d_array<f32>;
@group(1) @binding(7) var linC: sampler;
@group(1) @binding(8) var wrapS: sampler;

fn insideBox(xz: vec2f, b: vec4f) -> f32 { let d = min(xz - b.xy, b.zw - xz); return min(d.x, d.y); }
fn toSim(v: vec2f) -> vec2f { return vec2f(dot(v, W.wind.xy), dot(v, vec2f(-W.wind.y, W.wind.x))); }
fn toWorld(v: vec2f) -> vec2f { return W.wind.xy * v.x + vec2f(-W.wind.y, W.wind.x) * v.y; }
fn cascUv(rxz: vec2f, c: i32) -> vec2f { return W.cascOff[c].xy + toSim(rxz) / W.cascL[c]; }

struct WF { depth: f32, level: f32, shore: f32, shelter: f32, reg: f32, fetch: f32 }
/** The fields at a world point: the region's grid inside it, the far mask and sea level beyond. gx, gy: the footprint (m). */
fn fieldAt(xz: vec2f, gx: vec2f, gy: vec2f) -> WF {
  var o: WF;
  let fuv = ((xz - W.far.xy) * W.far.zw + 0.5) / W.sizes.z;
  let f = textureSampleLevel(farT, linC, fuv, 0.0);
  o.level = f.r; o.shore = (f.g - 0.5) * 2500.0;
  // Past the far grid the clamped sampler would repeat its edge texels to infinity (stripes of water hundreds of km
  // long from 85,000 ft: lead H03): there it is land for the water pass; the terrain's far ground carries the colour.
  if (any(fuv < vec2f(0.0)) || any(fuv > vec2f(1.0))) { o.shore = -1e5; } o.depth = clamp(o.shore * 0.02, 0.0, 60.0); o.shelter = 0.0; o.fetch = 15.9;
  o.reg = smoothstep(0.0, 300.0, insideBox(xz, W.bounds));
  if (o.reg > 0.0) {
    let uv = ((xz - W.field.xy) * W.field.zw + 0.5) / W.sizes.x;
    let r = textureSampleGrad(fieldT, linC, uv, gx * W.field.zw / W.sizes.x, gy * W.field.zw / W.sizes.x);
    let a = textureSampleLevel(auxT, linC, uv, 0.0);
    o.depth = mix(o.depth, r.r, o.reg); o.level = mix(o.level, r.g, o.reg); o.shore = mix(o.shore, r.b, o.reg);
    o.shelter = r.a * o.reg; o.fetch = mix(o.fetch, a.r, o.reg);
  }
  return o;
}
fn typeIdx(xz: vec2f, reg: f32) -> i32 {
  if (reg < 0.5) { return i32(W.q.y); }
  let p = (xz - W.field.xy) * W.field.zw * (W.sizes.y / W.sizes.x);
  let c = clamp(vec2i(floor(p + 0.5)), vec2i(0), vec2i(i32(W.sizes.y) - 1));
  return clamp(i32(textureLoad(auxT, c, 0).b + 0.5), 0, 7);
}
/** Gusts: patches of stronger and lighter air a few hundred metres across, drawn out along the wind and drifting with it. */
fn gustAt(xz: vec2f) -> f32 {
  let p = toSim(xz) - vec2f(W.wind.z * W.sim.x * 0.7, 0.0);
  let n = vnoise(p * vec2f(0.0021, 0.0058) + 3.1) * 0.5 + vnoise(p * vec2f(0.0083, 0.021) + 17.0) * 0.32 + vnoise(p * vec2f(0.031, 0.075) + 5.0) * 0.18;
  return max(0.05, 1.0 + W.wind.w * (n - 0.5) * 2.6);
}
struct WW { w: vec4f, U: f32 }
/** Per-cascade wave amplitude where the wind is local (shelter, gust), the fetch short and the water shallow. */
fn weightsAt(xz: vec2f, wf: WF, depthW: f32) -> WW {
  var o: WW;
  if (W.wind.z == 0.0) { return o; }
  o.U = W.wind.z * gustAt(xz) * (1.0 - 0.93 * wf.shelter);
  let w = textureSampleLevel(lutT, linC, vec2f(o.U * W.lut.z, (wf.fetch - W.lut.x) * W.lut.y) * (31.0 / 32.0) + 0.5 / 32.0, 0.0);
  // Shoaling, crudely: a wave feels the bottom at about half its length and is gone where the water is a fraction of it.
  o.w = w * (vec4f(1.0) - exp(-W.cascK * depthW * 1.6));
  return o;
}
`;

const VS = /* wgsl */`
struct VOut {
  @builtin(position) pos: vec4f,
  @location(0) rxz: vec2f,     // undisplaced position relative to the camera (wave texture coordinates come from it)
  @location(1) rel: vec3f,     // displaced, curved, camera-relative
  @location(2) cur: vec4f,
  @location(3) prev: vec4f,
  @location(4) hw: vec2f,      // wave height at the vertex, surface level
  @location(5) @interpolate(flat) lvl: f32,   // the clip level that drew it (the fragment drops the folded cells inside the finer level)
}
@vertex fn vs(@location(0) grid: vec2f, @builtin(instance_index) inst: u32) -> VOut {
  let L = W.clip[inst]; let s = L.z; let CN = W.q.z;
  var xz = L.xy + grid * s;
  // A vertex strictly inside the finer level's square (snapped to its edge below): every triangle with one lies inside
  // that square, where the finer level draws, so it goes behind the far plane and clipping removes the triangle. The
  // fragment test alone left slivers lying along the square's edges (lead, 85,000 ft: long dark streaks, H03).
  var folded = false;
  if (inst > 0u) {
    let f = W.clip[inst - 1u]; let half = CN * f.z; let lo = f.xy - half; let hi = f.xy + half;
    folded = max(abs(xz.x - f.x), abs(xz.y - f.y)) < half - 0.01 * f.z;
    if (xz.x > lo.x && xz.x < hi.x && xz.y > lo.y && xz.y < hi.y) {
      let dl = xz - lo; let dh = hi - xz; let m = min(min(dl.x, dh.x), min(dl.y, dh.y));
      if (m == dl.x) { xz.x = lo.x; } else if (m == dh.x) { xz.x = hi.x; } else if (m == dl.y) { xz.y = lo.y; } else { xz.y = hi.y; }
    }
  }
  let d0 = max(abs(xz.x - L.x), abs(xz.y - L.y)) / (CN * s);
  let k = clamp((d0 - 0.78) / 0.17, 0.0, 1.0);
  xz -= fract(xz / (2.0 * s)) * 2.0 * s * k;
  let sEff = s * (1.0 + k);
  let wf = fieldAt(xz, vec2f(sEff, 0.0), vec2f(0.0, sEff));
  let tide = W.sim.y * W.types[typeIdx(xz, wf.reg)].a.w;
  let ww = weightsAt(xz, wf, max(wf.depth + tide, 0.0));
  let rxz = xz - F.camPos.xz;
  var d = vec3f(0.0);
  for (var c = 0; c < 4; c++) {
    let lod = log2(max(sEff * ${WAVE_N}.0 / W.cascL[c], 1.0));
    if (lod < 7.5 && ww.w[c] > 0.002) { d += textureSampleLevel(dispT, wrapS, cascUv(rxz, c), c, lod).xyz * ww.w[c]; }
  }
  let dw = toWorld(d.xz);
  let level = wf.level + tide;
  let world = vec3f(xz.x + dw.x, level + d.y, xz.y + dw.y);
  var o: VOut;
  let rel = curve(world - F.camPos.xyz);
  o.pos = F.viewProj * vec4f(rel, 1.0);
  // Well inland: behind the far plane, so triangles wholly on land are clipped before they are rasterised.
  if (wf.shore < -(3.0 * sEff + 40.0)) { o.pos.z = -o.pos.w; }
  if (folded) { o.pos.z = -1e4 * abs(o.pos.w); }
  o.cur = F.viewProjNJ * vec4f(rel, 1.0);
  o.prev = F.prevViewProj * vec4f(curve(world - F.prevCamPos.xyz), 1.0);
  o.rxz = rxz; o.rel = rel; o.hw = vec2f(d.y, level); o.lvl = f32(inst);
  return o;
}`;

const FS = /* wgsl */`
@group(2) @binding(0) var sceneT: texture_2d<f32>;
@group(2) @binding(1) var depthT: texture_depth_2d;
@group(2) @binding(2) var normalT: texture_2d<f32>;
@group(2) @binding(3) var<uniform> S: Shadow;
@group(2) @binding(4) var shadowT: texture_depth_2d_array;
@group(2) @binding(5) var shadowS: sampler_comparison;
@group(2) @binding(6) var farShadowT: texture_2d<f32>;
@group(2) @binding(7) var transT: texture_2d<f32>;
@group(2) @binding(8) var skyT: texture_2d<f32>;
@group(2) @binding(9) var apT: texture_3d<f32>;
@group(2) @binding(10) var irrT: texture_2d<f32>;
@group(2) @binding(11) var lin: sampler;
@group(2) @binding(12) var linWrap: sampler;
@group(2) @binding(13) var skyPrevT: texture_2d<f32>;   // the sky copy (top left) and, below it, the sky probe (skyAtlas)

const N_WATER: f32 = 1.34;
const R0: f32 = 0.0211;   // ((n - 1) / (n + 1))^2

fn farShadow(xz: vec2f) -> f32 {
  let uv = (xz - S.farMap.xy) * S.farMap.zw;
  if (S.params.y < 0.5 || any(uv < vec2f(0.0)) || any(uv > vec2f(1.0))) { return 1.0; }
  return textureSampleLevel(farShadowT, lin, uv, 0.0).r;
}
fn shadowAt(rel: vec3f, xz: vec2f, dist: f32, rot: f32) -> f32 {
  let far = farShadow(xz);
  if (dist >= S.splits.w) { return far; }
  var c = 3;
  if (dist < S.splits.x) { c = 0; } else if (dist < S.splits.y) { c = 1; } else if (dist < S.splits.z) { c = 2; }
  let tx = S.texel[c];
  let q = S.mats[c] * vec4f(rel + vec3f(0.0, tx * 3.2 + 0.6, 0.0) + F.sunDir.xyz * tx, 1.0);
  let uv = vec2f(q.x * 0.5 + 0.5, 0.5 - q.y * 0.5);
  if (any(uv < vec2f(0.002)) || any(uv > vec2f(0.998))) { return far; }
  let rad = max(1.3, 0.45 / tx) / S.params.x;
  var s = 0.0;
  for (var k = 0; k < 5; k++) {
    let r = sqrt((f32(k) + 0.5) / 5.0); let a = f32(k) * 2.39996323 + rot * 6.2831853;
    s += textureSampleCompareLevel(shadowT, shadowS, uv + vec2f(cos(a), sin(a)) * r * rad, c, q.z + 0.00004);
  }
  s = s / 5.0;
  if (c == 3) { s = mix(s, far, sat((dist - S.splits.w * 0.88) / (S.splits.w * 0.12))); }
  return min(s, mix(1.0, far, sat(dist / 1500.0)));
}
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
/** Fresnel reflectance of a Gaussian-rough water surface seen at cos(view) (Bruneton et al. 2010, their fitted mean Fresnel). */
fn meanFresnel(cosV: f32, sig: f32) -> f32 { return R0 + (1.0 - R0) * pow(1.0 - sat(cosV), 5.0 * exp(-2.69 * sig)) / (1.0 + 22.7 * pow(sig, 1.5)); }
/** Smith's Lambda for Gaussian slopes of variance sig2 (Walter et al. 2007's fit). */
fn lambdaG(cosT: f32, sig2: f32) -> f32 {
  let c = clamp(cosT, 1e-3, 0.9999); let a = c / sqrt((1.0 - c * c) * 2.0 * sig2);
  if (a >= 1.6) { return 0.0; }
  return (1.0 - 1.259 * a + 0.396 * a * a) / (3.535 * a + 2.181 * a * a);
}
struct Hit { c: vec3f, k: f32 }
fn project(q: vec3f) -> vec3f { let c4 = F.viewProj * vec4f(q, 1.0); if (c4.w <= 1e-4) { return vec3f(-1.0); } return vec3f(c4.x / c4.w * 0.5 + 0.5, 0.5 - c4.y / c4.w * 0.5, c4.z / c4.w); }
/** The lit scene along the mirrored ray: a jittered geometric march in the depth buffer, refined by bisection. */
fn ssr(rel: vec3f, R: vec3f, dist: f32, jit: f32, steps: i32) -> Hit {
  var o: Hit; o.c = vec3f(0.0); o.k = 0.0;
  let ratio = pow(mix(500.0, 9000.0, CITY_WATER), 1.0 / f32(steps));       // (a skyline stands a kilometre and more behind the water it is seen in)
  var t = max(dist * 0.005, 0.2) * mix(1.0, ratio, jit); var tp = 0.0;
  for (var k = 0; k < steps; k++) {
    let p = project(rel + R * t);
    if (p.x < 0.0 || p.x > 1.0 || p.y < 0.0 || p.y > 1.0) { break; }
    let dq = textureLoad(depthT, vec2i(p.xy * F.res.xy), 0);
    // (Uncarved terrain under the surface is not something to mirror: a trough's ray starts beneath it.)
    if (dq > p.z && i32(textureLoad(normalT, vec2i(p.xy * F.res.xy), 0).w + 0.5) != 3) {
      let behind = F.misc.z / p.z - F.misc.z / dq;
      if (behind < max(t * 0.4, 4.0)) {
        var a = tp; var b = t;
        for (var r = 0; r < 5; r++) {
          let m = 0.5 * (a + b); let pm = project(rel + R * m);
          if (textureLoad(depthT, vec2i(pm.xy * F.res.xy), 0) > pm.z) { b = m; } else { a = m; }
        }
        let ph = project(rel + R * b);
        let e = min(min(ph.x, 1.0 - ph.x), min(ph.y, 1.0 - ph.y));
        o.c = textureSampleLevel(sceneT, lin, ph.xy, 0.0).rgb; o.k = smoothstep(0.0, 0.04, e);
        return o;
      }
    }
    tp = t; t *= ratio;
  }
  return o;
}
/** The finished sky (clouds composited) toward direction d, as the previous frame drew it: rgb pre-exposed radiance,
 *  a its weight (0 where that direction was off screen, behind geometry, or by the sun's disc, which the glitter
 *  carries). The clouds are kilometres off, so the camera's sky in the mirrored direction stands in for the sky seen
 *  from the reflecting point (exact for a camera well below the cloud base; the copy is made in encodeAfterClouds). */
fn skyScene(d: vec3f, sun: vec3f) -> vec4f {
  let c4 = F.prevViewProj * vec4f(d, 0.0);
  if (c4.w <= 1e-5) { return vec4f(0.0); }
  let uv = vec2f(c4.x / c4.w * 0.5 + 0.5, 0.5 - c4.y / c4.w * 0.5);
  let e = min(min(uv.x, 1.0 - uv.x), min(uv.y, 1.0 - uv.y));
  if (e <= 0.0) { return vec4f(0.0); }
  let s = textureSampleLevel(skyPrevT, lin, skyCopyUv(uv, F.res.xy, vec2f(textureDimensions(skyPrevT))), 0.0);
  let k = s.a * smoothstep(0.0, 0.05, e) * (1.0 - smoothstep(0.9990, 0.9999, dot(d, sun)));
  return vec4f(s.rgb / max(s.a, 1e-4), k);
}
fn skyTap(d: vec3f, hKm: f32, xz: vec2f, sun: vec3f) -> vec3f {
  let a = skyWithCloud(skyLut(skyT, linWrap, d, hKm), d, hKm, xz, sun, F.dbg.z, transT, lin) * F.sunE.rgb * F.sunE.w;
  // Off screen: the probe, which holds the finished sky (clouds included) for every direction seen in recent frames.
  let pr = textureSampleLevel(skyPrevT, lin, probeUv(octEnc(normalize(vec3f(d.x, max(d.y, 0.0), d.z))), F.res.xy, vec2f(textureDimensions(skyPrevT))), 0.0);
  let b = mix(a, pr.rgb, pr.a * (1.0 - smoothstep(0.9990, 0.9999, dot(d, sun))));
  let s = skyScene(d, sun);
  return mix(b, s.rgb, s.w);
}
/** Rain: rings spreading from drops on a jittered grid (two sizes). Returns the slope they add. */
fn rainSlope(p: vec2f, t: f32) -> vec2f {
  var s = vec2f(0.0);
  for (var l = 0; l < 2; l++) {
    let sc = select(0.8, 0.47, l == 1); let q = p / sc + f32(l) * 7.3; let c = floor(q);
    for (var y = -1; y <= 1; y++) { for (var x = -1; x <= 1; x++) {
      let id = c + vec2f(f32(x), f32(y)); let h = hash22(id + f32(l) * 3.7);
      let life = 1.1; let age = fract(t / life + h.y) * life;
      let d = (q - id - 0.2 - 0.6 * hash22(id + 11.0 + floor(t / life + h.y))) * sc; let r = length(d);
      let rr = r - 0.5 * age;
      let amp = exp(-rr * rr * 300.0) * (1.0 - age / life) * (1.0 - age / life);
      s += d / max(r, 1e-3) * sin(rr * 80.0) * amp * 0.35;
    } }
  }
  return s;
}
/** Kelvin wakes of the boats handed to shared.wakes: xy the slope they add, z their foam. */
fn wakesAt(xz: vec2f) -> vec3f {
  var o = vec3f(0.0);
  let n = i32(W.lut.w);
  for (var k = 0; k < n; k++) {
    let a = W.wakes[k * 2]; let b = W.wakes[k * 2 + 1];
    let d = xz - a.xy; let along = -dot(d, a.zw); let side = dot(d, vec2f(-a.w, a.z));
    if (along < -b.y || along > b.x * 45.0 || abs(side) > along * 0.36 + b.y * 2.0) { continue; }
    let fade = exp(-max(along, 0.0) / (b.x * 14.0 + 1.0)) * b.w;
    // The cusp lines at 19.47 degrees either side, with the diverging waves' wavelength 2 pi v^2 / g x cos^2(35).
    let lam = max(6.2831853 * b.x * b.x / 9.81 * 0.67, 0.4);
    let arm = abs(side) - max(along, 0.0) * 0.3536;
    let env = exp(-arm * arm / (lam * lam * 0.6 + b.y * b.y * 0.3));
    let ph = (max(along, 0.0) * 0.83 + abs(side) * 0.56) * 6.2831853 / lam;
    let dirW = normalize(a.zw * -0.83 + vec2f(-a.w, a.z) * sign(side) * 0.56);
    o += vec3f(dirW * cos(ph) * env * fade * 0.22, 0.0);
    // The turbulent wake astern: a foamy band as wide as the hull that spreads and fades.
    let wd = b.y * 0.6 + max(along, 0.0) * 0.06;
    o.z += smoothstep(wd, wd * 0.4, abs(side)) * exp(-max(along, 0.0) / (b.x * 5.0 + 2.0)) * step(-b.y * 0.2, along) * b.w;
  }
  return o;
}

struct FOut { @location(0) color: vec4f, @location(1) motion: vec4f }
@fragment fn fs(i: VOut) -> FOut {
  let px = vec2i(i.pos.xy);
  let uv = i.pos.xy * F.res.zw;
  // Take gradients before any exit. A discard alone can leave helper lanes
  // running the expensive reflection shader even for fully occluded quads.
  let gx = dpdx(i.rxz); let gy = dpdy(i.rxz);
  // A level's vertices inside the next finer level's square are pulled onto its nearest edge, to fold those cells
  // away; but a cell whose corners went to two different edges (along the square's diagonals) unfolds into a sliver
  // across the hole, kilometres long, whose straight chord sagged metres under the curved surface and won the depth
  // test over the finer level: the bed depth behind the surface (and the tone) stepped along a straight line across
  // the water wherever one did (world notebook rounds t15-t19: wdbg=48, one level over the whole near screen).
  if (i.lvl > 0.5) {
    let f = W.clip[u32(i.lvl) - 1u]; let half = W.q.z * f.z - 0.01 * f.z; let q = F.camPos.xz + i.rxz - f.xy;
    if (max(abs(q.x), abs(q.y)) < half) { discard; return FOut(); }
  }
  let rel = i.rel; let dist = length(rel); let V = -rel / dist;
  let xz = F.camPos.xz + rel.xz;
  // ---- the scene behind this pixel -----------------------------------------------------------------------------
  let sd = textureLoad(depthT, px, 0);
  let sm = i32(textureLoad(normalT, px, 0).w + 0.5);
  let ndc = vec2f(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0);
  var sceneDist = 1e9; var sceneY = -1e9;
  if (sd > 0.0) { let p4 = F.invViewProj * vec4f(ndc, sd, 1.0); let sr = p4.xyz / p4.w; sceneDist = length(sr); sceneY = F.camPos.y + uncurveY(sr); }
  let amp = 0.3 + 2.0 * abs(i.hw.x);
  // Terrain that has not been carved lies in the surface itself: the old water material, or anything at the level
  // close along the ray. Everything else is tested by distance.
  let coplanar = sm == 3 || (abs(sceneY - i.hw.y) < amp && abs(sceneDist - dist) < amp / max(V.y, 0.02) * 1.5);
  if (dist > sceneDist * 1.0002 + 0.02 && !coplanar) { discard; return FOut(); }
  let wf = fieldAt(xz, gx, gy);
  let ti = typeIdx(xz, wf.reg);
  let T = W.types[ti];
  let depthW = max(wf.depth + W.sim.y * T.a.w, 3.0 * CITY_WATER);          // (a harbour is dredged to its bulkheads: no beach shows through beside a pier)
  let foot = max(length(gx) + length(gy), 0.01);
  let alpha = sat(wf.shore / foot + 0.5);

  if (alpha <= 0.004) { discard; return FOut(); }
  let under = sceneDist - dist;
  // How carved the bed is, 0..1: the tests above, softened. As a hard switch the two bed models met along a straight
  // line across far water where the coplanar test flipped (round t02: a 4% step in the body radiance, wdbg=22).
  let cpA = smoothstep(1.0, 2.0, abs(sceneY - i.hw.y) / amp);
  let cpB = smoothstep(1.0, 2.0, abs(sceneDist - dist) / (amp / max(V.y, 0.02) * 1.5));
  let cw = select(0.0, smoothstep(0.3, 1.2, under) * max(cpA, cpB), sm != 3 && sd > 0.0);
  let carved = cw > 0.0;

  // ---- waves: mean slope and its unresolved variance, in the wave frame (x downwind) ------------------------------
  let ww = weightsAt(xz, wf, depthW);
  let sgx = toSim(gx); let sgy = toSim(gy);
  var m = vec2f(0.0); var vr = vec2f(0.0); var foam = 0.0; var resolved = 0.0;
  for (var c = 0; c < 4; c++) {
    let w = ww.w[c]; let L = W.cascL[c];
    if (w < 0.002) { continue; }
    let cuv = cascUv(i.rxz, c);
    let s = textureSampleGrad(slopeT, wrapS, cuv, c, sgx / L, sgy / L);
    m += s.xy * w; vr += max(s.zw - s.xy * s.xy, vec2f(0.0)) * w * w;
    resolved += (W.mssX[c] + W.mssZ[c]) * w * w;
    if (c < 2) { foam = max(foam, textureSampleGrad(dispT, wrapS, cuv, c, sgx / L, sgy / L).a * sat(w)); }
  }
  // What no cascade carries (capillaries), from Cox and Munk's total for the local wind.
  let cmU = (0.003 + 0.00512 * ww.U) * smoothstep(0.25, 1.3, ww.U) + 2e-5;
  let resid = max(cmU - resolved, 1e-5) * (1.0 - exp(-depthW * 30.0)) + 4e-6;
  vr += resid * vec2f(0.56, 0.44);
  var mW = toWorld(m);
  let near = sat(1.0 - dist / 90.0);
  if (W.sim.w > 0.0) {
    if (near > 0.0) { mW += rainSlope(xz, W.sim.x) * W.sim.w * near; }
    vr += vec2f(0.004 * W.sim.w * (1.0 - near * near));
  }
  let wk = wakesAt(xz);
  mW += wk.xy;
  m = toSim(mW);
  let Nw = normalize(vec3f(-mW.x, 1.0, -mW.y));
  let sig2 = 0.5 * (vr.x + vr.y); let sig = sqrt(vr.x + vr.y);

  // ---- light --------------------------------------------------------------------------------------------------------
  let sun = F.sunDir.xyz; let E0 = F.sunE.rgb; let ex = F.sunE.w;
  let worldY = F.camPos.y + uncurveY(rel);
  let hKm = max((worldY - F.camPos.w) * 0.001, 0.0005);
  let altKm = max((F.camPos.y - F.camPos.w) * 0.001, 0.0005);
  let jit = ign(i.pos.xy, F.misc.y);
  let shadow = shadowAt(rel, xz, dist, jit);
  let Esun = E0 * sunTrans(transT, lin, hKm, sun.y);
  let Esky = textureSampleLevel(irrT, linWrap, envUv(vec3f(0.0, 1.0, 0.0)), 0.0).rgb * E0;
  // Waves too fine for a pixel still show off a city's shore as grains, some tilted to the eye and some away: a noise in the eye's own angles, as strong as their slopes.
  let speck = max(F.proj.y * 3.0 / F.res.y, 1e-5); let eyeAt = vec2f(atan2(rel.x, rel.z) * 0.6, atan2(rel.y, length(rel.xz)) * 2.0) / speck;
  let chop = CITY_WATER * smoothstep(60.0, 500.0, dist) * ((vnoise(eyeAt * 0.7 + vec2f(0.0, F.misc.x * 0.3)) - 0.5) * 0.2 + (vnoise(eyeAt * vec2f(0.08, 0.3) + 40.0) - 0.5) * 0.09);
  let nv = max(dot(Nw, V) + chop * sig * 0.45, 0.02);
  let Fm = meanFresnel(nv, sig);

  // Reflection: the sky over the spread of slopes (rough water mirrors higher sky), the lit scene where the march finds it.
  var R = reflect(-V, Nw); R.y = max(R.y + (chop * 1.6 + 0.8 * CITY_WATER * smoothstep(0.35, 0.05, R.y) * smoothstep(0.0, -0.07, F.sunDir.y)) * sig, 0.004);          // (the faces of waves turned away from a low eye are hidden: what is seen tilts toward it and shows a higher sky; by day the haze is as bright as that)
  R = normalize(R);
  // The finished sky where it was on screen (with the volumetric clouds), the analytic sky elsewhere.
  var sky = skyTap(R, hKm, xz, sun) * 0.5 + skyTap(normalize(R + vec3f(0.0, sig * 1.6, 0.0)), hKm, xz, sun) * 0.3 + skyTap(normalize(R + vec3f(0.0, sig * 4.0, 0.0)), hKm, xz, sun) * 0.2;
  var refl = sky;
  let steps = i32(W.q.x);
  if (steps > 0 && sig < 0.45) {
    // Off a city's shore the towers in the water are drawn out by the waves' slopes, not mirrored: each frame looks along another slope of them, and the frames are averaged.
    let lift = CITY_WATER * sig * (0.2 + 2.6 * fract(jit * 7.31 + 0.37));
    let h = ssr(rel, normalize(R + vec3f(0.0, lift, 0.0)), dist, jit, steps + i32(8.0 * CITY_WATER));
    refl = mix(sky, h.c, h.k * (1.0 - smoothstep(0.25, 0.45, sig)));
  }

  // Sun glitter (Cox and Munk): the density of slopes that mirror the sun to the eye.
  var glit = vec3f(0.0); var dbgG = vec3f(0.0);
  let H = normalize(V + sun);
  if (H.y > 0.02 && sun.y > -0.02) {
    let zs = toSim(-H.xz / H.y) - m;
    let vx = vr.x + 6e-6; let vz = vr.y + 6e-6;
    let p = exp(-min(0.5 * (zs.x * zs.x / vx + zs.y * zs.y / vz), 60.0)) / (6.2831853 * sqrt(vx * vz));
    let Fh = R0 + (1.0 - R0) * pow(1.0 - sat(dot(V, H)), 5.0);
    let G = 1.0 / (1.0 + lambdaG(V.y, sig2) + lambdaG(sun.y, sig2));
    glit = Esun * shadow * Fh * p * G / (4.0 * pow(H.y, 4.0) * max(V.y, 0.02));
    let Tt = (uv.x - 0.5) * 8.0;
    dbgG = vec3f(step(Tt, sceneY - wf.level), step(Tt, i.hw.x), step(Tt, worldY - wf.level)) * 50.0;
  }

  // ---- the water body: backscatter and the bed, through the surface ---------------------------------------------------
  let a = T.a.rgb; let bb = T.bb.rgb;
  let Rinf = 0.33 * bb / (a + bb);
  let Kd = a + bb; let cb = a + 4.0 * bb;
  let muS = sqrt(1.0 - (1.0 - sun.y * sun.y) / (N_WATER * N_WATER));
  let muV = sqrt(1.0 - (1.0 - nv * nv) / (N_WATER * N_WATER));
  let Fsun = R0 + (1.0 - R0) * pow(1.0 - sat(sun.y), 5.0);
  let EdSun = Esun * max(sun.y, 0.0) * mix(shadow, 1.0, 0.55 * CITY_WATER) * (1.0 - Fsun);
  let Ed = EdSun + Esky * 0.93;
  var dv = depthW; var path = depthW / muV;
  var bedPre = vec3f(0.0);
  if (carved) {
    // The lit bed is in the scene: look it up where the refracted ray lands, if that is still under water.
    path = min(under, 400.0); dv = path * muV;
    let off = (F.view * vec4f(Nw.x, 0.0, Nw.z, 0.0)).xy * vec2f(1.0, -1.0) * (0.12 * min(path, 3.0) / max(dist * F.proj.y, 0.5));
    var ruv = uv + off;
    // depth32float isn't filterable. Reproduce the clamped bilinear
    // lookup of the old r32float copy only where refraction needs it.
    let pos = ruv * F.res.xy - 0.5;
    let lo = vec2i(floor(pos)); let w = fract(pos);
    let hi = vec2i(F.res.xy) - 1;
    let a = clamp(lo, vec2i(0), hi); let b = clamp(lo + 1, vec2i(0), hi);
    let rd = mix(mix(textureLoad(depthT, a, 0), textureLoad(depthT, vec2i(b.x, a.y), 0), w.x),
                 mix(textureLoad(depthT, vec2i(a.x, b.y), 0), textureLoad(depthT, b, 0), w.x), w.y);
    if (rd <= 0.0 || F.misc.z / rd < F.misc.z / i.pos.z) { ruv = uv; }
    bedPre = textureSampleLevel(sceneT, lin, ruv, 0.0).rgb * exp(-Kd * dv * 1.15 - cb * path) * 0.8;
  }
  let volC = Rinf * Ed / PI * (vec3f(1.0) - exp(-Kd * dv * (1.0 / muS + 1.0 / muV)));
  bedPre *= cw;
  let dvU = depthW; let pathU = depthW / muV;
  let volU = Rinf * Ed / PI * (vec3f(1.0) - exp(-Kd * dvU * (1.0 / muS + 1.0 / muV)));
  var bed = vec3f(0.0);
  if (cw < 1.0) {
    // No carved bed: one of the type's own, lit through the water above it, with ripple-scale mottling.
    let mot = 0.8 + 0.4 * vnoise(xz * 0.35) * vnoise(xz * 1.3 + 9.0);
    bed = T.bed.rgb * mot / PI * (EdSun * exp(-Kd * dvU / muS) + Esky * 0.93 * exp(-Kd * dvU * 1.2)) * exp(-cb * pathU);
  }
  let vol = mix(volU, volC, cw); bed *= 1.0 - cw;
  // 0.54: what of the upwelling light crosses the interface into a given solid angle (the n^2 law and internal reflection).
  var Lw = (vol + bed) * 0.54 * (1.0 - Fm);
  // Light through the crests toward a low sun (FAKED in shape; the colour is the water's own single-scattering albedo).
  let toSun = sat(dot(normalize(-V.xz + 1e-5), normalize(sun.xz + 1e-5)));
  let hs = 4.0 * sqrt(dot(ww.w * ww.w, W.varH) + 1e-8);
  Lw += bb / (a + bb) * Esun * shadow / PI * pow(toSun, 3.0) * sat(i.hw.x / max(hs * 0.5, 0.02)) * (1.0 - Fm) * sat(1.0 - sun.y * 2.0) * 0.5;

  // ---- foam: breaking crests, the shore, wakes ------------------------------------------------------------------------
  let grain = vnoise(xz * 2.3) * 0.6 + vnoise(xz * 7.1 + 3.0) * 0.4;
  // Whitecaps begin near 6-7 m/s (Monahan and O'Muircheartaigh 1980: coverage ~ U^3.4, a few per mille at 7 m/s).
  var fo = smoothstep(0.25, 0.9, foam * (0.6 + 0.8 * grain)) * smoothstep(5.0, 8.0, ww.U);
  // Waves break where the water is about as deep as they are high: lines of foam that run in toward the shore.
  let hb = max(hs * 1.3, 0.04);
  if (depthW < hb * 2.0 && hs > 0.015) {
    let k = 6.2831853 / max(hs * 22.0, 1.2);
    let ph = wf.shore * k + W.sim.x * sqrt(9.81 * k * tanh(k * max(depthW, 0.05))) + (vnoise(xz * 0.11) + vnoise(xz * 0.31 + 5.0) * 0.5) * 5.0;
    let line = pow(0.5 + 0.5 * sin(ph), 6.0);
    let surf = sat(1.0 - depthW / (hb * 2.0));
    fo = max(fo, sat(line * surf * (0.5 + grain) * sat(hs * 4.0) * 1.4 + sat(1.0 - wf.shore / (0.25 + hs * 2.0)) * surf * (0.3 + 0.7 * grain) * sat(hs * 6.0)));
  }
  fo = max(fo, sat(wk.z * (0.5 + grain)));
  let foamL = vec3f(0.62) / PI * (Esun * shadow * max(dot(Nw, sun), 0.0) + Esky);

  var Lo = (Lw + glit + mix(vec3f(0.0), foamL - Lw, fo)) * ex + bedPre * (1.0 - Fm) * (1.0 - fo) + refl * Fm * (1.0 - fo * 0.85);

  // MEASURED: the rivers in seven photographs by day are L* 35 to 53 under a camera whose contrast fits the buildings beside them; ours came out 5 to 18 darker and twice as blue.
  let dayW = CITY_WATER * smoothstep(-0.02, 0.09, sun.y) * (1.0 - F.dbg.z);
  Lo = mix(Lo, mix(vec3f(luma(Lo)), Lo, 0.5) * vec3f(0.97, 1.0, 1.04) * 1.6, dayW);
  // By dusk and night a harbour under a blue sky is slate, not royal blue: the haze over it and the city's light are in it (CHOSEN against five photographs).
  Lo = mix(Lo, mix(vec3f(luma(Lo)), Lo, 0.5) * (1.1 + 0.8 * smoothstep(-0.2, -0.13, sun.y)), CITY_WATER * smoothstep(0.02, -0.05, sun.y));

  // ---- air: aerial perspective as the lighting pass applies it ------------------------------------------------------
  let ap = apLut(apT, lin, uv, dist);
  let dir = -V;
  // Past 90 km the transmittance along the actual ray, as the lighting pass does (shaders/common.js apTransmit): with
  // the froxels' 120 km haze alone the sea under 85,000 ft stood out as a clear slab against the terrain's (lead H06).
  let Tap = apTransmit(transT, lin, ap.a, dist, dir, altKm);
  let inscat = airLight(ap, skyT, linWrap, dir, altKm, Tap, dist) * E0;
  var c = Lo * Tap + (inscat + sunGlare(dir, sun, E0 * sunTrans(transT, lin, altKm, sun.y))) * ex;
  c = min(c, vec3f(400.0));
  if (W.q.w > 0.5) {
    if (W.q.w < 1.5) { c = vec3f(depthW / 20.0, wf.shelter, sat(wf.shore / 200.0)) * 0.2; }
    else if (W.q.w < 2.5) { c = vec3f(ww.w.x, ww.w.y, ww.w.z) * 0.1; }
    else if (W.q.w < 3.5) { c = vec3f(Nw.x, Nw.z, sig) * 0.5 + vec3f(0.25, 0.25, 0.0); }
    else if (W.q.w < 4.5) { c = vec3f(f32(ti) / 8.0, ww.U / 10.0, wf.fetch / 16.0) * 0.2; }
    else if (W.q.w < 5.5) { c = dbgG * 0.2; }
    else if (W.q.w < 8.5) { c = vec3f(luma(Esun) * 1e-5, luma(glit * ex) * 0.01, sqrt(vr.x + vr.y)) * 0.2; }
    else if (W.q.w < 9.5) { c = vec3f(shadow, sat(dist / 4000.0), 0.0) * 0.2; }   // 9: the sun shadow term, and distance
    else if (W.q.w < 10.5) { c = refl / (1.0 + refl) * 0.2; }                 // 10..12: the reflection, the body, the bed
    else if (W.q.w < 11.5) { c = Lw / (1.0 + Lw) * 0.2; }
    else if (W.q.w < 12.5) { c = vec3f(Fm, ex, 0.0) * 0.2; }
    else { c = vec3f(ap.a, luma(ap.rgb) / (1.0 + luma(ap.rgb)), luma(bedPre) / (1.0 + luma(bedPre))) * 0.2; }
  }
  if (W.q.w > 19.5) {   // 20..: one term as a sawtooth of log2 luminance (8 teeth per stop: a 4% step shows as a 0.45 jump)
    var t = Lo;
    let k = i32(W.q.w - 19.5);
    if (k == 1) { t = refl; } else if (k == 2) { t = Lw; } else if (k == 3) { t = bedPre; } else if (k == 4) { t = ap.rgb; }
    else if (k == 5) { t = vec3f(Fm); } else if (k == 6) { t = vec3f(ap.a); } else if (k == 7) { t = Esky; } else if (k == 8) { t = glit + 1e-6; } else if (k == 9) { t = vec3f(cw + 0.01); } else if (k == 10) { t = vec3f(depthW + 0.01); } else if (k == 11) { t = vec3f(max(under, 0.01)); } else if (k == 12) { t = Ed; } else if (k == 13) { t = vec3f(muV); } else if (k == 14) { t = vec3f(min(sceneDist, 1e6)); } else if (k == 15) { t = vec3f(dist); } else if (k == 16) { t = vec3f(sd * 1e6); } else if (k == 17) { t = vec3f(max(i.hw.y - sceneY, 0.01)); }
    c = vec3f(fract(log2(max(luma(t), 1e-8)) * 8.0)) * 0.3;
    // 38: where the depth buffer puts the scene point behind this pixel, as a 100 m checker of its x and z (W).
    // 39: the scene's height (1 m and 10 m sawtooth); 40: the surface's level from the vertex (0.1 m and 1 m).
    if (k == 19) { c = vec3f(fract(sceneY), fract(sceneY * 0.1), 0.0) * 0.3; }
    if (k == 20) { c = vec3f(fract(i.hw.y * 10.0), fract(i.hw.y), 0.0) * 0.3; }
    // 48: the clip level that drew the pixel (R its index / 12, G odd levels), B the surface's departure from the
    // curved level at the pixel (+-10 m; a long chord sags under it).
    if (k == 28) { let e = i.rel.y - (i.hw.y + i.hw.x - F.camPos.y - dot(i.rel.xz, i.rel.xz) / (2.0 * EARTH_R)); c = vec3f(i.lvl / 12.0, f32(i32(i.lvl) % 2), saturate(0.5 + e / 20.0)) * 0.3; }
    if (k == 18) { let sp = F.camPos.xz - V.xz * min(sceneDist, 1e5); c = vec3f(fract(sp.x / 100.0), fract(sp.y / 100.0), 0.0) * 0.3; }
  }
  var o: FOut;
  o.color = vec4f(mix(textureLoad(sceneT, px, 0).rgb, c, alpha), 1.0);
  o.motion = vec4f((i.cur.xy / i.cur.w - i.prev.xy / i.prev.w) * vec2f(0.5, -0.5), 0.0, 0.0);
  return o;
}`;

const COPY_FS = /* wgsl */`
@group(0) @binding(0) var hdrT: texture_2d<f32>;
@fragment fn fs(i: FsOut) -> @location(0) vec4f { return textureLoad(hdrT, vec2i(i.pos.xy), 0); }`;

const PROBE_N = 128;
const OCT_WGSL = /* wgsl */`
/** Octahedral map of the unit sphere to [0,1]^2 (Cigolle et al. 2014, JCGT 3(2)). */
fn octEnc(d: vec3f) -> vec2f {
  var p = d.xz / (abs(d.x) + abs(d.y) + abs(d.z));
  if (d.y < 0.0) { p = (1.0 - abs(p.yx)) * select(vec2f(-1.0), vec2f(1.0), p >= vec2f(0.0)); }
  return p * 0.5 + 0.5;
}
/** The sky atlas: the half-res copy of the finished sky at (0,0), ceil(res/2) texels; the probe 2 rows below it. */
fn skyCopyUv(uv: vec2f, res: vec2f, dims: vec2f) -> vec2f { let sz = ceil(res * 0.5); return clamp(uv * sz, vec2f(0.5), sz - 0.5) / dims; }
fn probeUv(uv: vec2f, res: vec2f, dims: vec2f) -> vec2f { let o = vec2f(0.0, ceil(res.y * 0.5) + 2.0); return (o + clamp(uv * ${PROBE_N}.0, vec2f(0.5), vec2f(${PROBE_N}.0 - 0.5))) / dims; }
fn octDec(uv: vec2f) -> vec3f {
  let f = uv * 2.0 - 1.0;
  var n = vec3f(f.x, 1.0 - abs(f.x) - abs(f.y), f.y);
  let t = max(-n.y, 0.0);
  n.x += select(t, -t, n.x >= 0.0); n.z += select(t, -t, n.z >= 0.0);
  return normalize(n);
}`;

// The cloud-inclusive sky probe: an octahedral map (PROBE_N^2) of the finished sky, clouds composited. Each frame
// every texel whose direction lands on a sky pixel of this frame takes a share of it; the rest keep what they had and
// lose confidence (a) slowly, so a direction not seen for ~10 s falls back to the analytic sky. A reflection whose
// screen-space lookup misses reads this, not the cloud-free sky (clouds team evidence, round d23 slab).
const PROBE_FS = FRAME_WGSL + OCT_WGSL + /* wgsl */`
@group(0) @binding(0) var<uniform> F: Frame;
@group(1) @binding(0) var skyNowT: texture_2d<f32>;   // the sky atlas
@group(1) @binding(2) var lin: sampler;
@fragment fn fs(i: FsOut) -> @location(0) vec4f {
  let px = vec2i(i.pos.xy);
  let old = textureLoad(skyNowT, px + vec2i(0, i32(ceil(F.res.y * 0.5)) + 2), 0);
  let d = octDec((vec2f(px) + 0.5) / ${PROBE_N}.0);
  let c4 = F.viewProj * vec4f(d, 0.0);
  var o = vec4f(old.rgb, old.a * 0.996);
  if (c4.w > 1e-5) {
    let uv = vec2f(c4.x / c4.w * 0.5 + 0.5, 0.5 - c4.y / c4.w * 0.5);
    let e = min(min(uv.x, 1.0 - uv.x), min(uv.y, 1.0 - uv.y));
    if (e > 0.0) {
      let s = textureSampleLevel(skyNowT, lin, skyCopyUv(uv, F.res.xy, vec2f(textureDimensions(skyNowT))), 0.0);
      let w = s.a * smoothstep(0.0, 0.03, e);
      if (w > 0.0) {
        let c = s.rgb / max(s.a, 1e-4);
        let k = w * select(0.25, 1.0, old.a < 0.05);
        o = vec4f(mix(old.rgb, c, k), max(o.a, w));
      }
    }
  }
  return o;
}`;

// The sky pixels of the finished frame at half resolution: rgb their mean (weighted), a the share that is sky.
const SKY_FS = /* wgsl */`
@group(0) @binding(0) var hdrT: texture_2d<f32>;
@group(0) @binding(1) var depthT: texture_depth_2d;
@fragment fn fs(i: FsOut) -> @location(0) vec4f {
  let p = vec2i(i.pos.xy) * 2; var c = vec3f(0.0); var n = 0.0;
  for (var k = 0; k < 4; k++) {
    let q = p + vec2i(k & 1, k >> 1);
    if (textureLoad(depthT, q, 0) <= 0.0) { c += min(textureLoad(hdrT, q, 0).rgb, vec3f(200.0)); n += 1.0; }
  }
  return vec4f(c * 0.25, n * 0.25);
}`;

const SURFACE = "const CITY_WATER: f32 = 0.0;\n" + OCT_WGSL + FRAME_WGSL + ATMOS_WGSL + BRDF_WGSL + CLOUD_WGSL + SHADOW_WGSL + WATER_U + VS + FS;
export const WGSL = { "surface.vf": SURFACE, copy: COPY_FS, sky: SKY_FS, probe: PROBE_FS };

export default async function water(ctx, shared, prepared = null) {
  const { gpu, frameBuffer, world, atmo, Q, mipper } = ctx, { device } = gpu;
  if (!world?.water) return null;
  const high = Q.get("q") === "high", num = (k, d) => (Q.has(k) && Q.get(k) !== "" ? Number(Q.get(k)) : d);
  const env = shared.env;

  // ---- 1. the fields (shared.fields.water), first: the ground carves its lake beds from them ---------------------
  const field = prepared ? attachWater(prepared) : buildWaterField(world);
  let wind = prepared?.wind?.dir === env.wind.dir ? prepared.wind : windField(field, world, env.wind.dir), windKey = Math.round(env.wind.dir / 6);
  const ftex = await uploadWaterField(gpu, mipper, field, wind, ctx.turn);
  field.view = ftex.view; field.texture = ftex.main; field.wind = () => wind;
  shared.fields.water = field;
  // Boats (the life part) leave wakes: add({ x, z, heading (degrees true), speed (m/s), beam (m) }) -> { update(o), remove() }.
  const wakes = [];
  shared.wakes = { add(o) { const w = { strength: 1, age: 0, beam: 2.5, ...o }; wakes.push(w); return { update(p) { Object.assign(w, p); }, remove() { const k = wakes.indexOf(w); if (k >= 0) wakes.splice(k, 1); } }; }, list: wakes };

  // ---- 2. waves ----------------------------------------------------------------------------------------------------
  const waves = await createWaves(gpu);
  let seaKey = "";
  const seaOf = (U) => (Math.round(U * 4) / 4).toFixed(2), leeOf = (dir) => Math.round(dir / 6);
  seaKey = seaOf(env.wind.speed); waves.setWind(env.wind.speed, prepared?.sea0);
  // The wind has changed: another sea, and the lee and the fetch move. At a computer's size that is 0.6 s of work, so a worker
  // makes the sea and the rest is done a few milliseconds a frame, beside the flight (settled() says when it is through).
  let drawn = null, following = null;
  const turn = turns(() => new Promise((r) => { drawn = r; }), 4);
  const changed = () => seaOf(env.wind.speed) !== seaKey || leeOf(env.wind.dir) !== windKey;
  const follow = async () => {
    while (changed()) {
      const { speed, dir } = env.wind;
      if (seaOf(speed) !== seaKey) { const sea = await prepareAsset("sea", speed); waves.setWind(speed, sea); seaKey = seaOf(speed); }
      if (leeOf(dir) !== windKey) { wind = await windFieldBeside(turn, field, world, dir); await ftex.setWind(wind, turn); windKey = leeOf(dir); stats.windMs = wind.ms; }
    }
  };

  // ---- 3. the surface pass -------------------------------------------------------------------------------------------
  const CN = num("wn", high ? 96 : 128), S0 = num("ws", high ? 0.75 : 0.5), side = 2 * CN + 1;
  const verts = new Float32Array(side * side * 2);
  for (let j = 0; j < side; j++) for (let i = 0; i < side; i++) { verts[(j * side + i) * 2] = i - CN; verts[(j * side + i) * 2 + 1] = j - CN; }
  // Beyond level zero, omit only cells with all four vertices folded behind the
  // far plane. Allow a post for the snap between centres and one for the boundary.
  const fullGrid = clipGrid(CN), ringGrid = clipGrid(CN, Math.max(0, Math.floor(CN / 2) - 2));
  let idx = new Uint32Array(fullGrid.count + ringGrid.count);
  idx.set(fullGrid.indices); idx.set(ringGrid.indices, fullGrid.count); fullGrid.indices = ringGrid.indices = null;
  const vbuf = device.createBuffer({ size: verts.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST }); device.queue.writeBuffer(vbuf, 0, verts);
  const ibuf = device.createBuffer({ size: idx.byteLength, usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST }); device.queue.writeBuffer(ibuf, 0, idx); idx = null;

  const WU = new Float32Array(UF), wbuf = device.createBuffer({ size: WU.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const far = field.far;
  WU.set([field.x0, field.z0, 1 / field.dx, 1 / field.dz], 0);
  WU.set([field.size, wind.size, far?.size ?? 1, field.sea], 4);
  WU.set(far ? [far.x0, far.z0, 1 / far.dx, 1 / far.dz] : [0, 0, 1, 1], 8);
  WU.set(field.bounds, 12);
  // Water beyond the region is the sea the region's tidal water belongs to (or open ocean if it has none).
  const tidalType = field.featureType.find((t, k) => world.water.features[k].tidal);
  const farType = WATER_TYPES.findIndex((t) => t.name === (Q.get("fartype") ?? (tidalType !== undefined ? WATER_TYPES[tidalType].name : "ocean")));
  // A region may say what its own estuary holds (world.json water.estuary { a, bb }: absorption and backscatter, 1/m): the Hudson is no clear sound.
  const own = ctx.world.manifest?.water?.estuary;
  // And a big city's lakes and ponds are shallow and full of algae, olive and not the clear blue-green of a country lake: CHOSEN against a photograph of Central Park's.
  const still = world.city ? { a: [0.70, 0.55, 1.30], bb: [0.040, 0.045, 0.020] } : null;
  WATER_TYPES.map((t) => (t.name === "estuary" && own ? { ...t, ...own } : still && ["lake", "reservoir", "pond"].includes(t.name) ? { ...t, ...still } : t)).forEach((t, k) => { if (k < 8) { WU.set([...t.a, t.tidal], 116 + k * 12); WU.set([...t.bb, 0], 120 + k * 12); WU.set([...t.bed, 0], 124 + k * 12); } });

  const module = await shader(gpu, "water surface", world.city ? SURFACE.replace("CITY_WATER: f32 = 0.0", "CITY_WATER: f32 = 1.0") : SURFACE);
  const pipeline = await renderPipeline(device, {
    label: "water surface", layout: "auto",
    vertex: { module, entryPoint: "vs", buffers: [{ arrayStride: 8, attributes: [{ shaderLocation: 0, offset: 0, format: "float32x2" }] }] },
    fragment: { module, entryPoint: "fs", targets: [{ format: "rgba16float" }, { format: ctx.GB[3] }] },
    primitive: { topology: "triangle-list", cullMode: "none" },
    depthStencil: { format: "depth32float", depthWriteEnabled: true, depthCompare: "greater" },
  });
  // Fill only pixels where no water touched the depth buffer. The motion
  // attachment retains the G-buffer velocity at those pixels.
  const pCopy = await fullscreenPipeline(gpu, "water background", COPY_FS,
    ["rgba16float", { format: ctx.GB[3], writeMask: 0 }],
    { depth: { format: "depth32float", depthCompare: "equal", depthWriteEnabled: false } });
  const pSky = await fullscreenPipeline(gpu, "water sky copy", SKY_FS, ["rgba16float"]);
  const pProbe = await fullscreenPipeline(gpu, "water sky probe", PROBE_FS, ["rgba16float"]);
  // Two probes: this frame's is written from the last one's, then copied back (a 128^2 copy).
  // The probe is written here, then copied into the sky atlas under the copy (16 sampled textures is the stage limit).
  const probeT = tex(gpu, "water sky probe", "rgba16float", PROBE_N, PROBE_N, "ro"), probeOut = probeT.createView();
  const linC = device.createSampler({ minFilter: "linear", magFilter: "linear", mipmapFilter: "linear", addressModeU: "clamp-to-edge", addressModeV: "clamp-to-edge" });
  const wrapS = device.createSampler({ minFilter: "linear", magFilter: "linear", mipmapFilter: "linear", addressModeU: "repeat", addressModeV: "repeat", maxAnisotropy: 16 });
  const shadowS = device.createSampler({ compare: "greater-equal", minFilter: "linear", magFilter: "linear" });
  const g0 = device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: frameBuffer } }] });
  const farView = ftex.farView ?? tex(gpu, "water far none", "rgba16float", 1, 1, "sc").createView();
  const g1 = device.createBindGroup({ layout: pipeline.getBindGroupLayout(1), entries: [{ binding: 0, resource: { buffer: wbuf } }, { binding: 1, resource: ftex.view }, { binding: 2, resource: ftex.auxView }, { binding: 3, resource: farView },
    { binding: 4, resource: waves.lutView }, { binding: 5, resource: waves.dispView }, { binding: 6, resource: waves.slopeView }, { binding: 7, resource: linC }, { binding: 8, resource: wrapS }] });
  let Tg = null;

  let skipped = 0;
  const stats = { field: field.stats, windMs: wind.ms, sea: null, clip: [CN, S0], tier: high ? "high" : "ultra" };
  const RAD = Math.PI / 180;
  let time = 0;
  return {
    stats, field, waves, WGSL,
    settled: () => !following && !changed(),
    setTargets({ g, hdrView, w, h }) {
      const old = Tg;
      const scene = tex(gpu, "water scene", "rgba16float", w, h, "rs"), own = tex(gpu, "water depth", "depth32float", w, h, "r");
      const sceneView = scene.createView(), depthView = g.depthView;
      const sw = Math.ceil(w / 2), sh = Math.ceil(h / 2);
      const skyPrev = tex(gpu, "water sky atlas (copy + probe)", "rgba16float", Math.max(sw, PROBE_N), sh + 2 + PROBE_N, "rsc"), skyPrevView = skyPrev.createView();
      Tg = {
        textures: [scene, own, skyPrev], skyPrevView, skyPrev, sw, sh,
        gSky: device.createBindGroup({ layout: pSky.getBindGroupLayout(0), entries: [{ binding: 0, resource: hdrView }, { binding: 1, resource: g.depthView }] }), hdrView, motionView: g.motionView, sceneView, depthView, ownView: own.createView(),
        gCopy: device.createBindGroup({ layout: pCopy.getBindGroupLayout(0), entries: [{ binding: 0, resource: sceneView }] }),
        g2: device.createBindGroup({ layout: pipeline.getBindGroupLayout(2), entries: [{ binding: 0, resource: sceneView }, { binding: 1, resource: depthView }, { binding: 2, resource: g.normalView },
          { binding: 3, resource: { buffer: ctx.shadowBuffer } }, { binding: 4, resource: ctx.shadowT.createView({ dimension: "2d-array" }) }, { binding: 5, resource: shadowS }, { binding: 6, resource: ctx.terrain.farShadowT.createView() },
          { binding: 7, resource: atmo.trans.createView() }, { binding: 8, resource: atmo.sky.createView() }, { binding: 9, resource: atmo.ap.createView() }, { binding: 10, resource: atmo.irr.createView() },
          { binding: 11, resource: atmo.lin }, { binding: 12, resource: atmo.linWrapU }, { binding: 13, resource: skyPrevView }] }),
        gProbe0: device.createBindGroup({ layout: pProbe.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: frameBuffer } }] }),
        gProbe1: device.createBindGroup({ layout: pProbe.getBindGroupLayout(1), entries: [{ binding: 0, resource: skyPrevView }, { binding: 2, resource: atmo.lin }] }),
      };
      if (old) device.queue.onSubmittedWorkDone().then(() => old.textures.forEach((t) => t.destroy()));
    },
    update(st) {
      time = st.S?.time ?? 0;
      drawn?.(); drawn = null;
      if (!following && changed()) following = follow().catch((e) => { console.warn("the water did not follow the wind:", e); seaKey = seaOf(env.wind.speed); windKey = leeOf(env.wind.dir); }).finally(() => { following = null; });
      const sp = waves.spec, eye = st.cam.eye, wt = env.windTo, perp = [-wt[1], wt[0]];
      WU.set([wt[0], wt[1], env.wind.speed, env.wind.gust], 16);
      WU.set([time, env.tide ?? num("tide", 0), waves.chop, Math.min(1, env.rain ?? num("rain", 0))], 20);
      WU.set(sp.L, 24); WU.set(sp.kMean, 28); WU.set(sp.mssX, 32); WU.set(sp.mssZ, 36); WU.set(sp.varH, 40);
      const cs = [eye[0] * wt[0] + eye[2] * wt[1], eye[0] * perp[0] + eye[2] * perp[1]];
      for (let c = 0; c < 4; c++) { const fr = (v) => v / sp.L[c] - Math.floor(v / sp.L[c]); WU.set([fr(cs[0]), fr(cs[1]), 0, 0], 44 + c * 4); }
      WU.set([num("ssr", high ? 20 : 40), farType < 0 ? 0 : farType, CN, num("wdbg", 0)], 60);
      WU.set([LUT.f0, 1 / (LUT.f1 - LUT.f0), 1 / (LUT.uMax * sp.U), Math.min(MAX_WAKES, wakes.length)], 64);
      // From high up the finest grids are finer than a pixel: start at the first spacing that is not, as terrain.js does.
      // Only above 4,000 m: 5 of the 12 levels at the SR-71's cruise.
      skipped = Math.max(0, Math.floor(Math.log2(Math.max(1, (eye[1] - 4000) * 0.0015 / S0))));
      for (let k = 0; k < CLIP_LEVELS; k++) { const s = S0 * 2 ** (k + skipped), snap = 2 * s; WU.set([Math.round(eye[0] / snap) * snap, Math.round(eye[2] / snap) * snap, s, 0], 68 + k * 4); }
      wakes.slice(0, MAX_WAKES).forEach((w, k) => { const a = (w.heading ?? 0) * RAD; WU.set([w.x, w.z, Math.sin(a), -Math.cos(a), Math.max(w.speed ?? 3, 0.3), w.beam, w.age, w.strength], 212 + k * 8); });
      device.queue.writeBuffer(wbuf, 0, WU);
      stats.sea = { U: sp.U, hs: +sp.hs.toFixed(3), mss: +sp.mss.toFixed(4), coxMunk: +coxMunk(sp.U).toFixed(4), L: sp.L.map((x) => +x.toFixed(1)) };
    },
    encodeAfterClouds(enc) {
      if (!Tg) return;
      const pass = enc.beginRenderPass({ timestampWrites: ctx.prof?.first("water-sky"), colorAttachments: [{ view: Tg.skyPrevView, loadOp: "load", storeOp: "store" }] });
      pass.setViewport(0, 0, Tg.sw, Tg.sh, 0, 1); pass.setScissorRect(0, 0, Tg.sw, Tg.sh);
      pass.setPipeline(pSky); pass.setBindGroup(0, Tg.gSky); pass.draw(3); pass.end();
      const pp = enc.beginRenderPass({ timestampWrites: ctx.prof?.last("water-sky"), colorAttachments: [{ view: probeOut, loadOp: "clear", clearValue: [0, 0, 0, 0], storeOp: "store" }] });
      pp.setPipeline(pProbe); pp.setBindGroup(0, Tg.gProbe0); pp.setBindGroup(1, Tg.gProbe1); pp.draw(3); pp.end();
      enc.copyTextureToTexture({ texture: probeT }, { texture: Tg.skyPrev, origin: [0, Tg.sh + 2] }, [PROBE_N, PROBE_N]);
    },
    // The FFT needs only this frame's wind and time. Its first reader is
    // the water surface, so allow it to overlap the opaque geometry.
    encodeBeforeGeometry(enc) { if (Tg) waves.encode(enc, time, ctx.prof); },
    // The opaque lighting pass writes directly to the texture sampled by
    // reflections and refraction. No round trip through a copy of both buffers.
    get lightingTarget() { return Tg?.sceneView; },
    encodeAfterLighting(enc, st) {
      if (!Tg) return;
      const pass = enc.beginRenderPass({
        timestampWrites: ctx.prof?.writes("water"),
        colorAttachments: [{ view: Tg.hdrView, loadOp: "clear", storeOp: "store" }, { view: Tg.motionView, loadOp: "load", storeOp: "store" }],
        depthStencilAttachment: { view: Tg.ownView, depthLoadOp: "clear", depthStoreOp: "discard", depthClearValue: 0 },
      });
      pass.setPipeline(pipeline); pass.setBindGroup(0, g0); pass.setBindGroup(1, g1); pass.setBindGroup(2, Tg.g2);
      pass.setVertexBuffer(0, vbuf); pass.setIndexBuffer(ibuf, "uint32");
      // The retained ring extends at most 3 cells inside the finer
      // square. Allow 2 more for morphing, then the full wave excursion.
      const excursion = waves.spec.maxDisplacement * Math.abs(waves.chop);
      for (let k = 0; k < CLIP_LEVELS - skipped; k++) {
        const i = 68 + k * 4, step = WU[i + 2];
        drawGrid(pass, k ? ringGrid : fullGrid, st.footprint, WU[i], WU[i + 1], step,
          5 + excursion / step, k ? fullGrid.count : 0, k);
      }
      pass.setPipeline(pCopy); pass.setBindGroup(0, Tg.gCopy); pass.draw(3);
      pass.end();
    },
  };
}
