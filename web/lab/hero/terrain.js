// The ground: a camera-centred geometry clipmap displaced in the vertex shader by the baked heights (1" tile, the
// 2 m fine DEM about the airport, ETOPO beyond the region, and a lidar canopy shell where no tree instances stand),
// shaded from derivative maps, the NAIP pyramid (finest level present wins, anisotropic), the NHD water mask and the
// runway paint. Also the far sun shadow: the same height function ray-marched toward the sun once per sun position.
import { shader, tex, mipCount, fullscreenPipeline } from "./gpu.js";
import { FRAME_WGSL } from "./shaders/common.js";
import { MAT } from "./lighting.js";
import { GLOBE_UNIFORM_FIELDS, farHeightWGSL, GEO_WGSL, FAR_FRAG_WGSL, createFarField } from "./globe.js";

// 12 levels: the last ring (4,096 m posts) reaches 524 km, past the horizon from 45,000 ft (globe.js).
export const CLIP_N = 128, CLIP_LEVELS = 12, CLIP_S0 = 2.0;
export const IMG_LEVELS = [8, 7, 6, 5, 4];
export const FAR_SHADOW = 2048;

export const GBUF_WGSL = /* wgsl */`
struct GOut { @location(0) albedo: vec4f, @location(1) normal: vec4f, @location(2) mat: vec4f, @location(3) motion: vec4f }
fn motionOf(cur: vec4f, prev: vec4f) -> vec2f { return (cur.xy / cur.w - prev.xy / prev.w) * vec2f(0.5, -0.5); }
`;

export const TERRAIN_UNIFORM_WGSL = /* wgsl */`
struct Terrain {
  region: vec4f,      // heights: x0, z0 of sample (0,0), 1/dx, 1/dz
  fine: vec4f,
  far: vec4f,
  canopy: vec4f,
  water: vec4f,
  sizes: vec4f,       // region cols, rows, fine cols, rows
  sizes2: vec4f,      // far size, canopy cols, canopy rows, imagery albedo scale
  treeBox: vec4f,     // min x, min z, max x, max z of the instanced-tree box (no canopy shell inside)
  bounds: vec4f,      // region min x, min z, max x, max z
  sun: vec4f,         // sun direction (for the far shadow march)
  img: array<vec4f, 5>,     // imagery levels fine -> coarse: x0, z north, 1/width m, 1/height m
  rwy: array<vec4f, 6>,     // two runways x [origin xz, axis xz], [u scale, v scale, u offset, v offset], [right xz, 0, 0]
  clip: array<vec4f, 12>,   // level centre x, z, spacing, 0
${GLOBE_UNIFORM_FIELDS}
}`;

// The height function, shared by the clipmap vertex shader and the far-shadow march.
export const HEIGHT_WGSL = /* wgsl */`
fn bil32(t: texture_2d<f32>, p: vec2f, size: vec2f) -> f32 {
  let c = clamp(p, vec2f(0.0), size - 1.0);
  let i = min(vec2i(floor(c)), vec2i(size) - 2); let f = c - vec2f(i);
  let a = textureLoad(t, i, 0).r; let b = textureLoad(t, i + vec2i(1, 0), 0).r;
  let cc = textureLoad(t, i + vec2i(0, 1), 0).r; let d = textureLoad(t, i + vec2i(1, 1), 0).r;
  return mix(mix(a, b, f.x), mix(cc, d, f.x), f.y);
}
fn insideBox(xz: vec2f, b: vec4f) -> f32 { let d = min(xz - b.xy, b.zw - xz); return min(d.x, d.y); }
fn fineBox() -> vec4f {
  let a = T.fine.xy; let b = T.fine.xy + (T.sizes.zw - 1.0) / T.fine.zw;
  return vec4f(min(a, b), max(a, b));
}
/** Canopy shell height (m): the lidar canopy top where crowns close, outside the box that has real tree instances. */
fn shellW(xz: vec2f) -> f32 { return (1.0 - smoothstep(0.0, 160.0, insideBox(xz, T.treeBox))) * smoothstep(0.0, 400.0, insideBox(xz, T.bounds)); }
fn shellH(xz: vec2f) -> f32 {
  let w = shellW(xz);
  if (w <= 0.0) { return 0.0; }
  let uv = ((xz - T.canopy.xy) * T.canopy.zw + 0.5) / T.sizes2.yz;
  let c = textureSampleLevel(canopyT, linC, uv, 0.0);
  // A low aircraft presses the shell flat around itself: the shell is a stand-in for trees that are not there as
  // objects, bilinear over 15 m cells, and it would otherwise swallow an aircraft on a field beside a wood.
  let clear = shellClear(xz);
  return c.r * 63.0 * smoothstep(0.25, 0.7, c.g) * w * clear;
}
${farHeightWGSL(CLIP_N)}
fn bareH(xz: vec2f) -> f32 {
  // Beyond the region: the far field's tiers (globe.js), at the mip the clipmap's spacing about xz needs.
  let hFar = farH(xz, farLog2Spacing(xz));
  let wR = smoothstep(0.0, 1200.0, insideBox(xz, T.bounds));
  if (wR <= 0.0) { return hFar; }
  var h = bil32(regionT, (xz - T.region.xy) * T.region.zw, T.sizes.xy);
  let wF = smoothstep(0.0, 60.0, insideBox(xz, fineBox()));
  if (wF > 0.0) {
    let uv = ((xz - T.fine.xy) * T.fine.zw + 0.5) / T.sizes.zw;
    h += textureSampleLevel(fineT, linC, uv, 0.0).r * wF;
  }
  return mix(hFar, h, wR);
}
fn surfaceH(xz: vec2f) -> f32 { return bareH(xz) + shellH(xz); }

/** Where clipmap level k's grid vertex g (integer, -N..N) is drawn: the collapse inside the finer level and the
 *  morph toward the ring's outer edge. The terrain's vertex shader and drawnGroundH use this one function. */
fn clipVertex(k: u32, grid: vec2f) -> vec2f {
  let L = T.clip[k];
  let s = L.z;
  var xz = L.xy + grid * s;
  // Collapse the part the finer level covers (its footprint ends on this level's grid lines).
  if (k > 0u) {
    let f = T.clip[k - 1u];
    let half = f32(${CLIP_N}) * f.z;
    let lo = f.xy - half; let hi = f.xy + half;
    if (xz.x > lo.x && xz.x < hi.x && xz.y > lo.y && xz.y < hi.y) {
      // Snap to the nearest footprint edge: cells wholly inside become zero-area.
      let dl = xz - lo; let dh = hi - xz;
      let m = min(min(dl.x, dh.x), min(dl.y, dh.y));
      if (m == dl.x) { xz.x = lo.x; } else if (m == dh.x) { xz.x = hi.x; } else if (m == dl.y) { xz.y = lo.y; } else { xz.y = hi.y; }
    }
  }
  // Morph odd vertices onto the next level's grid toward the ring's outer edge, so levels meet without cracks.
  let d = max(abs(xz.x - L.x), abs(xz.y - L.y)) / (f32(${CLIP_N}) * s);
  let kk = clamp((d - 0.78) / 0.17, 0.0, 1.0);
  let odd = fract(xz / (2.0 * s)) * 2.0 * s;   // 0 or s
  return xz - odd * kk;
}
/**
 * The height of the ground as drawn this frame at xz (m): the clipmap triangle over xz, from the same vertices the
 * terrain pass displaces. Anything that stands on the ground (grass, trees, stands, litter) must sit on this, not on
 * the full-resolution height (groundAt / bareH): 2 km out the drawn mesh has 32 m cells and cuts across a ravine
 * that the full-resolution data has 30 m deeper. withShell: 1 to include the canopy shell where it is drawn.
 * APPROXIMATION: barycentrics in the unmorphed grid (the morph moves odd vertices along their edges; the error is
 * the height change along a fraction of one cell, only in the outer 22% of a ring).
 */
fn drawnGroundH(xz: vec2f, withShell: f32) -> f32 {
  var k = 0u;
  for (; k < ${CLIP_LEVELS - 1}u; k++) {
    let L = T.clip[k];
    if (max(abs(xz.x - L.x), abs(xz.y - L.y)) < f32(${CLIP_N}) * L.z) { break; }
  }
  let L = T.clip[k];
  let g = (xz - L.xy) / L.z;
  let i0 = floor(g); let f = g - i0;
  let pa = clipVertex(k, i0); let pb = clipVertex(k, i0 + vec2f(1.0, 0.0));
  let pc = clipVertex(k, i0 + vec2f(0.0, 1.0)); let pd = clipVertex(k, i0 + vec2f(1.0, 1.0));
  let hb = bareH(pb) + shellH(pb) * withShell; let hc = bareH(pc) + shellH(pc) * withShell;
  // The index buffer splits each cell along b-c: triangles (a, c, b) and (b, c, d).
  if (f.x + f.y <= 1.0) {
    let ha = bareH(pa) + shellH(pa) * withShell;
    return ha + f.x * (hb - ha) + f.y * (hc - ha);
  }
  let hd = bareH(pd) + shellH(pd) * withShell;
  return hd + (1.0 - f.x) * (hc - hd) + (1.0 - f.y) * (hb - hd);
}
`;

const HEIGHT_BINDINGS = /* wgsl */`
@group(1) @binding(0) var<uniform> T: Terrain;
@group(1) @binding(1) var regionT: texture_2d<f32>;
@group(1) @binding(2) var fineT: texture_2d<f32>;
@group(1) @binding(3) var farT: texture_2d_array<f32>;
@group(1) @binding(4) var canopyT: texture_2d<f32>;
@group(1) @binding(5) var linC: sampler;
`;

const TERRAIN_WGSL = FRAME_WGSL + GBUF_WGSL + TERRAIN_UNIFORM_WGSL + /* wgsl */`
@group(0) @binding(0) var<uniform> F: Frame;
fn shellClear(xz: vec2f) -> f32 { return select(1.0, smoothstep(F.craft.z * 0.45, F.craft.z, distance(xz, F.craft.xy)), F.craft.z > 0.0); }
` + HEIGHT_BINDINGS + HEIGHT_WGSL + GEO_WGSL + /* wgsl */`
@group(2) @binding(0) var derRegionT: texture_2d<f32>;
@group(2) @binding(1) var derFineT: texture_2d<f32>;
@group(2) @binding(2) var derFarT: texture_2d_array<f32>;
@group(2) @binding(3) var derShellT: texture_2d<f32>;
@group(2) @binding(4) var waterT: texture_2d<f32>;
@group(2) @binding(5) var farColorT: texture_2d_array<f32>;
@group(2) @binding(6) var img0: texture_2d<f32>;
@group(2) @binding(7) var img1: texture_2d<f32>;
@group(2) @binding(8) var img2: texture_2d<f32>;
@group(2) @binding(9) var img3: texture_2d<f32>;
@group(2) @binding(10) var img4: texture_2d<f32>;
@group(2) @binding(11) var aniso: sampler;
@group(2) @binding(12) var paint0: texture_2d<f32>;
@group(2) @binding(13) var paint1: texture_2d<f32>;
@group(2) @binding(14) var detailT: texture_2d<f32>;
@group(2) @binding(15) var wrapS: sampler;
` + FAR_FRAG_WGSL + /* wgsl */`

struct VOut {
  @builtin(position) pos: vec4f,
  @location(0) xz: vec2f,
  @location(1) cur: vec4f,
  @location(2) prev: vec4f,
  @location(3) h: f32,
  @location(4) gE: vec3f,   // the local east and up there, in the camera's axes (globe.js geoFrame)
  @location(5) gU: vec3f,
}
@vertex fn vs(@location(0) grid: vec2f, @builtin(instance_index) inst: u32) -> VOut {
  let xz = clipVertex(inst, grid);
  let h = bareH(xz) + shellH(xz) * SHELL_DRAWN;   // veg/ draws the forest itself (canopy.js): the shell then only casts the far shadow
  let world = vec3f(xz.x, h, xz.y);
  var o: VOut;
  // W's curvature parabola near, the WGS-84 ellipsoid beyond 20-80 km (globe.js geoRel).
  let rel = geoRel(world, F.camPos.xyz);
  o.pos = F.viewProj * vec4f(rel, 1.0);
  o.cur = F.viewProjNJ * vec4f(rel, 1.0);
  o.prev = F.prevViewProj * vec4f(geoRel(world, F.prevCamPos.xyz), 1.0);
  let fr = geoFrame(world, F.camPos.xyz);
  o.xz = xz; o.h = h; o.gE = fr[0]; o.gU = fr[1];
  return o;
}

fn imgSample(t: texture_2d<f32>, L: vec4f, xz: vec2f, gx: vec2f, gy: vec2f) -> vec4f {
  let uv = (xz - L.xy) * L.zw;
  if (any(uv < vec2f(0.0)) || any(uv > vec2f(1.0))) { return vec4f(0.0); }
  var c = textureSampleGrad(t, aniso, uv, gx * L.zw, gy * L.zw);
  // Fade out toward the level's own edge so the hand-off to the coarser level is not a line.
  let e = min(min(uv.x, 1.0 - uv.x) / L.z, min(uv.y, 1.0 - uv.y) / L.w);   // metres from the edge
  return c * sat(e / 80.0);   // rgb is already weighted by coverage (missing texels are zero)
}
fn imagery(xz: vec2f, gx: vec2f, gy: vec2f) -> vec4f {
  var acc = vec4f(0.0);
  var c = imgSample(img0, T.img[0], xz, gx, gy); acc += c * (1.0 - acc.a);
  if (acc.a < 0.995) { c = imgSample(img1, T.img[1], xz, gx, gy); acc += c * (1.0 - acc.a); }
  if (acc.a < 0.995) { c = imgSample(img2, T.img[2], xz, gx, gy); acc += c * (1.0 - acc.a); }
  if (acc.a < 0.995) { c = imgSample(img3, T.img[3], xz, gx, gy); acc += c * (1.0 - acc.a); }
  if (acc.a < 0.995) { c = imgSample(img4, T.img[4], xz, gx, gy); acc += c * (1.0 - acc.a); }
  return vec4f(acc.rgb / max(acc.a, 1e-4), acc.a);
}
fn paintAt(t: texture_2d<f32>, k: i32, xz: vec2f, gx: vec2f, gy: vec2f) -> f32 {
  let a = T.rwy[k * 3]; let b = T.rwy[k * 3 + 1];
  let d = xz - a.xy; let ax = a.zw; let rt = T.rwy[k * 3 + 2].xy;
  let uv = vec2f(dot(d, ax) * b.x + b.z, dot(d, rt) * b.y + b.w);
  if (any(uv < vec2f(0.0)) || any(uv > vec2f(1.0))) { return 0.0; }
  let ux = vec2f(dot(gx, ax) * b.x, dot(gx, rt) * b.y); let uy = vec2f(dot(gy, ax) * b.x, dot(gy, rt) * b.y);
  return textureSampleGrad(t, aniso, uv, ux, uy).r;
}

@fragment fn fs(i: VOut) -> GOut {
  let xz = i.xz;
  let gx = dpdx(xz); let gy = dpdy(xz);
  let dist = length(vec3f(xz.x, i.h, xz.y) - F.camPos.xyz);
  // Slopes from the derivative maps: the fine DEM in its box, the 1" tile in the region, the far field beyond.
  let wR = smoothstep(0.0, 1200.0, insideBox(xz, T.bounds));
  let wF = smoothstep(0.0, 60.0, insideBox(xz, fineBox()));
  // The far field (globe.js): Blue Marble x the albedo gain x the photo's detail, MODIS water, 3DEP slopes. The
  // colour's hand-off to the photo is not the region's straight edge: a 2.5 km band whose inner line wanders by
  // +-900 m (a 4 km noise), so no rectangle shows from altitude. wA <= wR: the far field is wanted wherever wA < 1.
  let wA = smoothstep(0.0, 2500.0, insideBox(xz, T.bounds) - 400.0 + (fbm(xz / 4000.0) - 0.5) * 1800.0) * wR;
  var farS: FarS;
  if (wA < 1.0) { farS = farSurface(xz, gx, gy); }
  var slope = farS.slope;
  if (wR > 0.0) {
    var sr = textureSampleLevel(derRegionT, linC, ((xz - T.region.xy) * T.region.zw + 0.5) / T.sizes.xy, 0.0).rg;
    if (wF > 0.0) { sr = mix(sr, textureSampleLevel(derFineT, linC, ((xz - T.fine.xy) * T.fine.zw + 0.5) / T.sizes.zw, 0.0).rg, wF); }
    slope = mix(slope, sr, wR);
  }
  let cuv = ((xz - T.canopy.xy) * T.canopy.zw + 0.5) / T.sizes2.yz;
  let can = textureSampleLevel(canopyT, linC, cuv, 0.0);
  let cover = can.g * wR;
  let sw = shellW(xz);
  if (sw > 0.0) { slope += textureSampleLevel(derShellT, linC, cuv, 0.0).rg * sw * SHELL_DRAWN; }

  // Colour: the photo where there is one, the far field beyond (wA above).
  let im = imagery(xz, gx, gy);
  var albedo = im.rgb * T.sizes2.w;
  if (wA < 1.0) { albedo = mix(farS.albedo, albedo, sat(im.a) * wA); }

  // Water: NHD polygons in the region, the MODIS mask outside.
  let wuv = ((xz - T.water.xy) * T.water.zw + 0.5) / 4096.0;
  var water = textureSampleLevel(waterT, linC, wuv, 0.0).r * wR + (1.0 - wR) * farS.water;
  water = smoothstep(0.35, 0.65, water);

  // The photo's own (midday) shadows are baked into its albedo and fight a low sun: lift its darkest values toward
  // the local mid-tone so the real-time shadows are the ones that read. A compensation, not a de-shadowing.
  { let l0 = luma(albedo); albedo *= 1.0 + 1.1 * (1.0 - smoothstep(0.012, 0.07, l0)); }
  var rough = 0.92;
  var matId = ${MAT.default}.0;
  var param = 0.0;
  var bump = vec2f(0.0);
  // Tree crowns (in the shell and in the photo): leaves, with a crown-scale bump so the canopy is not a sheet.
  let fol = smoothstep(0.35, 0.75, cover);
  if (SHELL_DRAWN < 0.5) {
    // With the vegetation module the trees are objects: under them the ground is the forest floor (leaf litter, in
    // deep shade), not the photograph of their summer crowns. The boundary with veg/ (README): veg owns what grows,
    // this file the ground; the litter's colour here is a stand-in until the ground material takes the canopy mask.
    let lit = vec3f(0.085, 0.060, 0.038) * (0.7 + 0.6 * vnoise(xz * 0.9)) * (0.8 + 0.4 * vnoise(xz * 0.13));
    albedo = mix(albedo, lit, fol * 0.9);
  } else if (fol > 0.0) {
    let fade = sat(1.0 - dist / 9000.0);
    let p = xz / 9.0;
    let e = 0.35;
    let n0 = fbm(p); let nx = fbm(p + vec2f(e, 0.0)); let nz = fbm(p + vec2f(0.0, e));
    bump += vec2f(nx - n0, nz - n0) / e * 0.9 * fol * fade;
    albedo *= mix(1.0, 0.82 + 0.36 * n0, fol * fade);
    if (fol > 0.5) { matId = ${MAT.foliage}.0; param = 0.6; }
    rough = mix(rough, 0.8, fol);
  }
  // Close-range detail the photo cannot hold: fine grain below one photo texel, fading in as the camera nears.
  let near = sat(1.0 - dist / 500.0);
  if (near > 0.0) {
    let g = vnoise(xz * 2.7) * 0.6 + vnoise(xz * 11.0) * 0.4;
    albedo *= 1.0 + (g - 0.5) * 0.35 * near * (1.0 - water);
    // Within ~120 m (the flare, the rollout): blade- and aggregate-scale grain with a matching bump, where the
    // photo's 0.3-0.7 m texels have turned to blur. Stronger on vegetation-coloured ground than on pavement.
    let close = sat(1.0 - dist / 120.0) * (1.0 - water) * (1.0 - fol);
    if (close > 0.0) {
      let q = xz * 23.0; let e = 0.5;
      let f0 = vnoise(q) * 0.55 + vnoise(q * 3.7 + 9.0) * 0.45;
      let fx = vnoise(q + vec2f(e, 0.0)) * 0.55 + vnoise((q + vec2f(e, 0.0)) * 3.7 + 9.0) * 0.45;
      let fz = vnoise(q + vec2f(0.0, e)) * 0.55 + vnoise((q + vec2f(0.0, e)) * 3.7 + 9.0) * 0.45;
      let green = sat((albedo.g - max(albedo.r, albedo.b)) * 14.0 + 0.35);
      albedo *= 1.0 + (f0 - 0.5) * mix(0.25, 0.7, green) * close;
      bump += vec2f(fx - f0, fz - f0) / e * mix(0.15, 0.6, green) * close;
    }
  }
  // Runway paint, sharper than the photo's.
  let pk = max(paintAt(paint0, 0, xz, gx, gy), paintAt(paint1, 1, xz, gx, gy));
  if (pk > 0.0) {
    let wear = 0.75 + 0.25 * vnoise(xz * 0.7);
    albedo = mix(albedo, vec3f(0.74, 0.74, 0.71) * wear, pk * 0.93);
    rough = mix(rough, 0.75, pk);
  }
  if (water > 0.0) {
    // Open water: dark body colour, a smooth surface with wind ripples; the sky does the rest in the lighting pass.
    let wfade = sat(1.0 - dist / 6000.0);
    let p = xz / 3.5 + vec2f(F.misc.x * 0.6, F.misc.x * 0.25);
    let e = 0.3;
    let n0 = fbm(p); let nx = fbm(p + vec2f(e, 0.0)); let nz = fbm(p + vec2f(0.0, e));
    let wb = vec2f(nx - n0, nz - n0) / e * 0.05 * wfade;
    slope = mix(slope, wb, water); bump = mix(bump, vec2f(0.0), water);
    // param carries the shore: 1 at the water's edge, 0 a mask texel or two out (shallows are tinted in lighting).
    let shore = sat((1.0 - water) * 2.2);
    albedo = mix(albedo, mix(vec3f(0.010, 0.020, 0.024), vec3f(0.060, 0.070, 0.045), shore), water);
    rough = mix(rough, 0.10 + 0.12 * (1.0 - wfade), water);
    if (water > 0.5) { matId = ${MAT.water}.0; param = shore; }
  }
  let Nl = normalize(vec3f(-(slope.x + bump.x), 1.0, -(slope.y + bump.y)));
  // Turned from the local vertical at xz to the camera's axes (identity within 20 km; 2.7 degrees at 300 km).
  let N = normalize(Nl.x * i.gE + Nl.y * i.gU + Nl.z * cross(i.gE, i.gU));
  var o: GOut;
  o.albedo = vec4f(albedo, rough);
  o.normal = vec4f(N, matId);
  o.mat = vec4f(0.0, 1.0, param, 0.0);
  o.motion = vec4f(motionOf(i.cur, i.prev), 0.0, 0.0);
  return o;
}`;

const FARSHADOW_FS = FRAME_WGSL + TERRAIN_UNIFORM_WGSL + /* wgsl */`
fn shellClear(xz: vec2f) -> f32 { return 1.0; }
@group(0) @binding(0) var<uniform> T: Terrain;
@group(0) @binding(1) var regionT: texture_2d<f32>;
@group(0) @binding(2) var fineT: texture_2d<f32>;
@group(0) @binding(3) var farT: texture_2d_array<f32>;
@group(0) @binding(4) var canopyT: texture_2d<f32>;
@group(0) @binding(5) var linC: sampler;
` + HEIGHT_WGSL + /* wgsl */`
@fragment fn fs(i: FsOut) -> @location(0) vec4f {
  // uv -> W: u east, v south, over the region bounds.
  let xz = mix(T.bounds.xy, T.bounds.zw, i.uv);
  let sun = T.sun.xyz;
  if (sun.y <= 0.0) { return vec4f(0.0); }
  let hd = normalize(sun.xz); let tanA = sun.y / length(sun.xz);
  // The receiver is the bare ground (plus a little), so the canopy shell shades the ground under and beside it
  // but an open field next to a wood is lit or shaded by the wood's real height.
  let h0 = surfaceH(xz) + 1.5;
  var m = 1e9;
  var t = 12.0;
  for (var k = 0; k < 96; k++) {
    let p = xz + hd * t;
    let clear = (h0 + t * tanA - surfaceH(p)) / t;
    m = min(m, clear);
    t += max(10.0, t * 0.055);
  }
  // Penumbra: the sun's half-degree disc, widened a little for the map's 10 m texels.
  return vec4f(smoothstep(-0.006, 0.012, m), 0.0, 0.0, 1.0);
}`;

export const WGSL = { terrain: TERRAIN_WGSL, farShadow: FARSHADOW_FS };

const f16 = (src) => { const o = new Float16Array(src.length); o.set(src); return o; };

function derivatives(h, cols, rows, dx, dz) {
  // Central differences of a row-0-south grid: d/dx (east) and d/dz (south; dz < 0 between rows).
  const o = new Float32Array(cols * rows * 2);
  for (let i = 0; i < rows; i++) {
    const im = Math.max(i - 1, 0), ip = Math.min(i + 1, rows - 1);
    for (let j = 0; j < cols; j++) {
      const jm = Math.max(j - 1, 0), jp = Math.min(j + 1, cols - 1);
      o[(i * cols + j) * 2] = (h[i * cols + jp] - h[i * cols + jm]) / ((jp - jm) * dx);
      o[(i * cols + j) * 2 + 1] = (h[ip * cols + j] - h[im * cols + j]) / ((ip - im) * dz);
    }
  }
  return o;
}

/** CPU copy of the height function (bare ground, no canopy shell) for placing things and for the camera: (x, z) in W. */
export function makeGroundAt(world) {
  const { terrain: R, fine: Fi } = world;
  const sm = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
  return (x, z) => {
    const cl = (v, n) => Math.min(Math.max(v, 0), n - 1.0001);
    const pj = cl((x - R.x0) / R.dx, R.cols), pi = cl((z - R.z0) / R.dz, R.rows);
    const j = Math.floor(pj), i = Math.floor(pi), fx = pj - j, fy = pi - i, a = i * R.cols + j;
    let h = (R.heights[a] * (1 - fx) + R.heights[a + 1] * fx) * (1 - fy) + (R.heights[a + R.cols] * (1 - fx) + R.heights[a + R.cols + 1] * fx) * fy;
    const qj = (x - Fi.x0) / Fi.dx, qi = (z - Fi.z0) / Fi.dz;
    if (qj >= 0 && qi >= 0 && qj <= Fi.cols - 1 && qi <= Fi.rows - 1) {
      const jj = Math.min(Math.floor(qj), Fi.cols - 2), ii = Math.min(Math.floor(qi), Fi.rows - 2), gx = qj - jj, gy = qi - ii, b = ii * Fi.cols + jj;
      const edge = Math.min(qj * Math.abs(Fi.dx), qi * Math.abs(Fi.dz), (Fi.cols - 1 - qj) * Math.abs(Fi.dx), (Fi.rows - 1 - qi) * Math.abs(Fi.dz));
      h += ((Fi.residual[b] * (1 - gx) + Fi.residual[b + 1] * gx) * (1 - gy) + (Fi.residual[b + Fi.cols] * (1 - gx) + Fi.residual[b + Fi.cols + 1] * gx) * gy) * sm(0, 60, edge);
    }
    return h;
  };
}

export async function createTerrain(gpu, frameBuffer, shadowFrameBuffers, world, objects, mipper, gbufFormats, onProgress = () => {}, opts = {}) {
  const { device } = gpu;
  const { terrain: R, fine: Fi, canopy: C, water: W, imagery: I } = world;
  if (!world.farfield) throw new Error("terrain: the far field (web/world/farfield.json, bake/hero_far.py) did not load");
  const far = await createFarField(gpu, mipper, world.farfield, world.frame);
  const up = (label, format, w, h, data, bpp, mips = 1) => {
    const t = tex(gpu, label, format, w, h, mips > 1 ? "scr" : "sc", { mips });
    device.queue.writeTexture({ texture: t }, data, { bytesPerRow: w * bpp }, [w, h]);
    return t;
  };
  // Heights. Row 0 of every raster is south; textures keep that order (v grows north) and the shader maps to it.
  const regionT = up("h region", "r32float", R.cols, R.rows, R.heights, 4);
  const fineT = up("h fine", "r16float", Fi.cols, Fi.rows, f16(Fi.residual), 2);
  const can = new Uint8Array(C.cols * C.rows * 4);
  const shell = new Float32Array(C.cols * C.rows);
  const sm = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
  for (let k = 0; k < C.cols * C.rows; k++) {
    can[k * 4] = Math.round(Math.min(63, C.height[k]) / 63 * 255); can[k * 4 + 1] = Math.round(C.cover[k] * 255); can[k * 4 + 2] = C.groundShare[k] * 85; can[k * 4 + 3] = 255;
    shell[k] = Math.min(63, C.height[k]) * sm(0.25, 0.7, C.cover[k]);
  }
  const canopyT = up("canopy", "rgba8unorm", C.cols, C.rows, can, 4);
  // Derivative maps (m/m). In the fine box the true surface is bilinear(tile) + residual: differentiate that.
  const derRegionT = up("der region", "rg16float", R.cols, R.rows, f16(derivatives(R.heights, R.cols, R.rows, R.dx, R.dz)), 4);
  const fineH = new Float32Array(Fi.cols * Fi.rows);
  { const per = Fi.perNode, i0 = Fi.nodes.i0, j0 = Fi.nodes.j0;
    for (let i = 0; i < Fi.rows; i++) { const ti = Math.min(Math.floor(i / per), (Fi.rows - 1) / per - 1), fy = i / per - ti;
      for (let j = 0; j < Fi.cols; j++) { const tj = Math.min(Math.floor(j / per), (Fi.cols - 1) / per - 1), fx = j / per - tj;
        const a = (i0 + ti) * R.cols + j0 + tj;
        const b = (R.heights[a] * (1 - fx) + R.heights[a + 1] * fx) * (1 - fy) + (R.heights[a + R.cols] * (1 - fx) + R.heights[a + R.cols + 1] * fx) * fy;
        fineH[i * Fi.cols + j] = b + Fi.residual[i * Fi.cols + j]; } } }
  const derFineT = up("der fine", "rg16float", Fi.cols, Fi.rows, f16(derivatives(fineH, Fi.cols, Fi.rows, Fi.dx, Fi.dz)), 4);
  const derShellT = up("der shell", "rg16float", C.cols, C.rows, f16(derivatives(shell, C.cols, C.rows, C.dx, C.dz)), 4);
  const waterT = up("water", "r8unorm", W.size, W.size, W.mask, 1);

  // Imagery: one texture per level over the bounding box of its tiles; alpha marks what exists.
  await mipper.prepare("rgba8unorm-srgb");
  const img = [], imgU = [];
  const P = I.payload ?? 240;
  for (const lv of IMG_LEVELS) {
    const L = I.levels.find((l) => l.level === lv);
    const tw = (L.tx1 - L.tx0 + 1) * P, th = (L.ty1 - L.ty0 + 1) * P;
    const t = tex(gpu, "imagery L" + lv, "rgba8unorm-srgb", tw, th, "scr", { mips: mipCount(tw, th) });
    const a = I.tileBounds(lv, L.tx0, L.ty0), b = I.tileBounds(lv, L.tx1, L.ty1);
    const x0 = Math.min(a.x0, a.x1), x1 = Math.max(b.x0, b.x1), zN = Math.min(b.z0, b.z1), zS = Math.max(a.z0, a.z1);
    img.push({ level: lv, L, t, tw, th });
    imgU.push([x0, zN, 1 / (x1 - x0), 1 / (zS - zN)]);
  }
  const loadImagery = async () => {
    const jobs = [];
    for (const m of img) for (let y = m.L.ty0; y <= m.L.ty1; y++) for (let x = m.L.tx0; x <= m.L.tx1; x++) if (I.has(m.level, x, y)) jobs.push([m, x, y]);
    let done = 0, next = 0;
    const worker = async () => {
      while (next < jobs.length) {
        const [m, x, y] = jobs[next++];
        const bmp = await I.decodeTile(m.level, x, y);
        if (bmp) { device.queue.copyExternalImageToTexture({ source: bmp }, { texture: m.t, origin: [(x - m.L.tx0) * P, (m.L.ty1 - y) * P] }, [P, P]); bmp.close?.(); }
        if (++done % 100 === 0) onProgress(`imagery ${done}/${jobs.length}`);
      }
    };
    await Promise.all(Array.from({ length: 24 }, worker));
    for (const m of img) await mipper.generate(m.t);
    onProgress(`imagery ${jobs.length} tiles`);
    return jobs.length;
  };

  // Runway paint: coverage textures in runway axes.
  const rw = objects.airport.markings.runways.slice(0, 2);
  const paints = rw.map((r, k) => {
    const t = tex(gpu, "paint" + k, "r8unorm", r.w, r.h, "scr", { mips: mipCount(r.w, r.h) });
    device.queue.writeTexture({ texture: t }, r.paint, { bytesPerRow: r.w }, [r.w, r.h]);
    return t;
  });
  await mipper.prepare("r8unorm");
  for (const t of paints) await mipper.generate(t);
  while (paints.length < 2) paints.push(paints[0]);

  // Uniform.
  const TU = new Float32Array(4 * (10 + 5 + 6 + 12 + far.uniforms.length));
  const set = (k, v) => TU.set(v, k * 4);
  set(0, [R.x0, R.z0, 1 / R.dx, 1 / R.dz]); set(1, [Fi.x0, Fi.z0, 1 / Fi.dx, 1 / Fi.dz]);   // 2 (far) is unused: globe.js's fields
  far.uniforms.forEach((u, k) => set(33 + k, u));
  set(3, [C.x0, C.z0, 1 / C.dx, 1 / C.dz]); set(4, [W.x0, W.z0, 1 / W.dx, 1 / W.dz]);
  set(5, [R.cols, R.rows, Fi.cols, Fi.rows]); set(6, [0, C.cols, C.rows, I.albedoScale]);
  const tb = objects.trees.bounds;
  set(7, [tb[0], tb[2], tb[3], tb[5]]);
  const bx = [R.x0, R.x0 + (R.cols - 1) * R.dx], bz = [R.z0, R.z0 + (R.rows - 1) * R.dz];
  const bounds = [Math.min(...bx), Math.min(...bz), Math.max(...bx), Math.max(...bz)];
  set(8, bounds);
  imgU.forEach((u, k) => set(10 + k, u));
  rw.forEach((r, k) => {
    // Texture u runs along the runway from its origin, v across. The data gives origin, axis and extents in W.
    set(15 + k * 3, [r.originW[0], r.originW[2], r.axisW[0], r.axisW[2]]);
    set(16 + k * 3, [1 / (r.scale * r.metresPerTexelAlong * r.w), 1 / (r.metresPerTexelAcross * r.h), (0.5 - r.s0 / r.metresPerTexelAlong) / r.w, (0.5 - r.c0 / r.metresPerTexelAcross) / r.h]);
    set(17 + k * 3, [r.rightW[0], r.rightW[2], 0, 0]);
  });
  const tbuf = device.createBuffer({ size: TU.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });

  // Clipmap grid.
  const N = CLIP_N, side = 2 * N + 1;
  const verts = new Float32Array(side * side * 2);
  for (let j = 0; j < side; j++) for (let i = 0; i < side; i++) { verts[(j * side + i) * 2] = i - N; verts[(j * side + i) * 2 + 1] = j - N; }
  const idx = new Uint32Array(4 * N * N * 6);
  let q = 0;
  for (let j = 0; j < 2 * N; j++) for (let i = 0; i < 2 * N; i++) {
    const a = j * side + i, b = a + 1, c = a + side, d = c + 1;
    // +z is south: (i, j) -> (i, j+1) -> (i+1, j) is counter-clockwise seen from above.
    idx[q++] = a; idx[q++] = c; idx[q++] = b; idx[q++] = b; idx[q++] = c; idx[q++] = d;
  }
  const vbuf = device.createBuffer({ size: verts.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
  device.queue.writeBuffer(vbuf, 0, verts);
  const ibuf = device.createBuffer({ size: idx.byteLength, usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST });
  device.queue.writeBuffer(ibuf, 0, idx);

  const module = await shader(gpu, "terrain", `const SHELL_DRAWN: f32 = ${opts.vegetation ? "0.0" : "1.0"};\n` + TERRAIN_WGSL);
  const linC = device.createSampler({ minFilter: "linear", magFilter: "linear", mipmapFilter: "linear", addressModeU: "clamp-to-edge", addressModeV: "clamp-to-edge" });
  const aniso = device.createSampler({ minFilter: "linear", magFilter: "linear", mipmapFilter: "linear", maxAnisotropy: 16, addressModeU: "clamp-to-edge", addressModeV: "clamp-to-edge" });
  const bgl0 = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: {} }] });
  // The height textures are read by the vertex stage (and by the far-shadow pass's fragment stage, with its own layout):
  // the terrain's fragment stage must stay within 16 sampled textures.
  const VF = GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT;
  const heightLayout = (vis) => device.createBindGroupLayout({ entries: [{ binding: 0, visibility: VF, buffer: {} }, { binding: 1, visibility: vis, texture: { sampleType: "unfilterable-float" } }, { binding: 2, visibility: vis, texture: {} }, { binding: 3, visibility: vis, texture: { viewDimension: "2d-array" } }, { binding: 4, visibility: VF, texture: {} }, { binding: 5, visibility: VF, sampler: {} }] });
  const bgl1 = heightLayout(GPUShaderStage.VERTEX), bgl1F = heightLayout(GPUShaderStage.FRAGMENT);
  const fEntry = (binding) => ({ binding, visibility: GPUShaderStage.FRAGMENT, texture: {} });
  const fArr = (binding) => ({ binding, visibility: GPUShaderStage.FRAGMENT, texture: { viewDimension: "2d-array" } });
  const bgl2 = device.createBindGroupLayout({ entries: [...[0, 1, 3, 4, 6, 7, 8, 9, 10].map(fEntry), fArr(2), fArr(5), { binding: 11, visibility: GPUShaderStage.FRAGMENT, sampler: {} }, fEntry(12), fEntry(13), fEntry(14), { binding: 15, visibility: GPUShaderStage.FRAGMENT, sampler: {} }] });
  const layout = device.createPipelineLayout({ bindGroupLayouts: [bgl0, bgl1, bgl2] });
  const layoutShadow = device.createPipelineLayout({ bindGroupLayouts: [bgl0, bgl1] });
  const vertex = { module, entryPoint: "vs", buffers: [{ arrayStride: 8, attributes: [{ shaderLocation: 0, offset: 0, format: "float32x2" }] }] };
  const pipeline = device.createRenderPipeline({
    label: "terrain", layout, vertex,
    fragment: { module, entryPoint: "fs", targets: gbufFormats.map((format) => ({ format })) },
    primitive: { topology: "triangle-list", cullMode: "back", frontFace: "ccw" },
    depthStencil: { format: "depth32float", depthWriteEnabled: true, depthCompare: "greater" },
  });
  const shadowPipeline = device.createRenderPipeline({
    label: "terrain shadow", layout: layoutShadow, vertex,
    primitive: { topology: "triangle-list", cullMode: "none", ...(gpu.features.has("depth-clip-control") ? { unclippedDepth: true } : {}) },
    depthStencil: { format: "depth32float", depthWriteEnabled: true, depthCompare: "greater", depthBias: -2, depthBiasSlopeScale: -2.0 },
  });
  const g0 = device.createBindGroup({ layout: bgl0, entries: [{ binding: 0, resource: { buffer: frameBuffer } }] });
  const g0s = shadowFrameBuffers.map((b) => device.createBindGroup({ layout: bgl0, entries: [{ binding: 0, resource: { buffer: b } }] }));
  const hEntries = [{ binding: 0, resource: { buffer: tbuf } }, { binding: 1, resource: regionT.createView() }, { binding: 2, resource: fineT.createView() }, { binding: 3, resource: far.heights.createView({ dimension: "2d-array" }) }, { binding: 4, resource: canopyT.createView() }, { binding: 5, resource: linC }];
  const g1 = device.createBindGroup({ layout: bgl1, entries: hEntries });
  const views = [derRegionT, derFineT, far.slopes, derShellT, waterT, far.colour, ...img.map((m) => m.t)].map((t) => t.createView(t.depthOrArrayLayers > 1 ? { dimension: "2d-array" } : undefined));
  const g2 = device.createBindGroup({ layout: bgl2, entries: [...views.map((v, k) => ({ binding: k, resource: v })), { binding: 11, resource: aniso }, { binding: 12, resource: paints[0].createView() }, { binding: 13, resource: paints[1].createView() }, { binding: 14, resource: far.detail.createView() }, { binding: 15, resource: far.wrapS }] });

  // Far shadow.
  const farShadowT = tex(gpu, "far shadow", "r8unorm", FAR_SHADOW, FAR_SHADOW, "rs");
  const pFar = await fullscreenPipeline(gpu, "far shadow", FARSHADOW_FS, ["r8unorm"], { layout: device.createPipelineLayout({ bindGroupLayouts: [bgl1F] }) });
  const g1F = device.createBindGroup({ layout: bgl1F, entries: hEntries });
  let sunKey = "", farTile = 0;
  const farBurst = true, farView = farShadowT.createView();

  const groundAt = makeGroundAt(world);

  return {
    bounds, groundAt, loadImagery, far, farShadowT, farShadowDone: () => farTile >= 64, uniformBuffer: tbuf, heightLayout: bgl1, heightGroup: g1,
    /** The height textures' bind group entries 0..5 (HEIGHT_WGSL's bindings), for a pass of another file (skyvis.js). */
    heightEntries: hEntries,
    farMap: [bounds[0], bounds[1], 1 / (bounds[2] - bounds[0]), 1 / (bounds[3] - bounds[1])],
    /** Per frame: clip centres about the camera; the far shadow when the sun has moved. */
    update(cam, sunDir) {
      for (let k = 0; k < CLIP_LEVELS; k++) {
        const s = CLIP_S0 * 2 ** k, snap = 2 * s;
        set(21 + k, [Math.round(cam[0] / snap) * snap, Math.round(cam[2] / snap) * snap, s, 0]);
      }
      set(9, [sunDir[0], sunDir[1], sunDir[2], 0]);
      device.queue.writeBuffer(tbuf, 0, TU);
      // The far shadow is a heavy march: one of 64 tiles a frame, restarted when the sun moves.
      const key = sunDir.map((v) => v.toFixed(4)).join();
      if (key !== sunKey) { sunKey = key; farTile = 0; }
      const TILES = 8, per = FAR_SHADOW / TILES;
      for (let n = 0; n < (farBurst ? 4 : 1) && farTile < TILES * TILES; n++, farTile++) {
        const enc = device.createCommandEncoder();
        const pass = enc.beginRenderPass({ colorAttachments: [{ view: farView, loadOp: farTile === 0 ? "clear" : "load", clearValue: [1, 1, 1, 1], storeOp: "store" }] });
        pass.setPipeline(pFar); pass.setBindGroup(0, g1F);
        pass.setScissorRect((farTile % TILES) * per, Math.floor(farTile / TILES) * per, per, per);
        pass.draw(3); pass.end();
        device.queue.submit([enc.finish()]);
      }
    },
    /** `alt`: draw with frame buffer `alt` of the list given at creation instead of the camera's (pt.js top-down captures). */
    draw(pass, alt) {
      pass.setPipeline(pipeline); pass.setBindGroup(0, alt === undefined ? g0 : g0s[alt]); pass.setBindGroup(1, g1); pass.setBindGroup(2, g2);
      pass.setVertexBuffer(0, vbuf); pass.setIndexBuffer(ibuf, "uint32"); pass.drawIndexed(idx.length, CLIP_LEVELS);
    },
    drawShadow(pass, cascade) {
      pass.setPipeline(shadowPipeline); pass.setBindGroup(0, g0s[cascade]); pass.setBindGroup(1, g1);
      pass.setVertexBuffer(0, vbuf); pass.setIndexBuffer(ibuf, "uint32");
      // Fine cascades do not reach the outer rings. (Every cascade keeps the inner ones: they hold the casters.)
      pass.drawIndexed(idx.length, [5, 7, 9, 10][cascade]);
    },
  };
}
