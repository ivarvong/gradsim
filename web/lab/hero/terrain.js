// The ground: a camera-centred geometry clipmap displaced in the vertex shader by the baked heights (1" tile, the
// 2 m fine DEM about the airport, ETOPO beyond the region, a lidar canopy shell where no tree instances stand, and
// the water bodies' beds), shaded as MATERIALS. The photograph (a streamed tile pyramid: world/ground-tiles.js) gives
// the colour of everything larger than a metre, de-lit by the bake's relight map; the material map of
// bake/world_materials.py says what each square metre is; and each material draws its own detail from generated tiles
// (world/ground-detail.js) as the camera nears. Also the far sun shadow: the height function ray-marched toward the
// sun once per sun position.
//
// Techniques and where they come from (the maths is written here from the papers):
//   virtual texturing by a page table        Tanner et al., "The Clipmap", SIGGRAPH 1998; Barrett, "Sparse Virtual Textures", GDC 2008
//   tiling without repetition                Heitz and Neyret, "High-Performance By-Example Noise using a Histogram-Preserving
//                                            Blending Operator", HPG 2018 (the triangle lattice and its three patches);
//                                            Mikkelsen, "Practical Real-Time Hex-Tiling", JCGT 11(3) 2022 (sharpened weights)
//   height-blended material transitions      Mishkinis, "Advanced Terrain Texture Splatting", Gamasutra 2013
//   normal variance into roughness           Toksvig, "Mipmapping Normal Maps", JGT 2005; Olano and Baker, "LEAN Mapping", I3D 2010
//   wet surfaces                             Lekner and Dorf, "Why some things are darker when wet", Applied Optics 27(7) 1988;
//                                            Lagarde and de Rousiers, "Moving Frostbite to PBR", SIGGRAPH 2014 course (wet materials)
//   de-lighting                              the relight gain is baked (bake/world_materials.py, after the shadow detection
//                                            and relighting literature it cites); here it is applied and the skylight hue removed
import { shader, tex, fullscreenPipeline } from "./gpu.js";
import { FRAME_WGSL } from "./shaders/common.js";
import { MAT } from "./lighting.js";
import { createTileCache, createPageTable, webpSource, wantedTiles } from "./world/ground-tiles.js";
import { SLOPE_RANGE } from "./world/ground-detail.js";
import { GLOBE_UNIFORM_FIELDS, farHeightWGSL, GEO_WGSL, FAR_FRAG_WGSL, createFarField } from "./globe.js";

// 12 levels: the last ring (4,096 m posts) reaches 524 km, past the horizon from 45,000 ft (globe.js).
export const CLIP_N = 128, CLIP_LEVELS = 12, CLIP_S0 = 2.0;
export const FAR_SHADOW = 2048;
export const MAX_MATERIALS = 24;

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
  vt: vec4f,          // photograph pyramid: content w, h (pixels), gutter, finest level
  vt2: vec4f,         // 1 / tile w, 1 / tile h, metres a texel at level 0, 1 if there is a pyramid
  vm: vec4f,          // material pyramid: the same
  vm2: vec4f,         // 1 / tile w, 1 / tile h, metres a texel at level 0, 1 if there is a map
  env: vec4f,         // wet 0..1, puddles 0..1, page table's finest level, 1 if the water part draws the water
  wfield: vec4f,      // water field: x0, z0, 1/dx, 1/dz
  wfield2: vec4f,     // size, 1 if present, quality tier (1 = high: the 60 fps cuts), time
  seas: vec4f,        // lush (re-greened), dormant, autumn, snow: 0..1 each (world/ground-data.js seasonOf)
  farGain: vec4f,     // far colour gain rgb; a = albedo scale of the material table's measured colours
  rinv: vec4f,        // 1 / region width, 1 / region depth, detail tile size (texels), cracks layer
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
  return c.r * 63.0 * w * clear;   // r: the shell already filtered and weighted by cover (terrain.js upload)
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
/** Whether level k's grid vertex g lies strictly inside the finer level's footprint (clipVertex folded it onto an
 *  edge). The fold cannot flatten every cell: along the footprint's diagonals a cell's corners go to two different
 *  edges and it unfolds into a sliver across the hole, whose straight chord stands above a valley's floor (the same
 *  fold on the water drew metres-long slivers over the finer level: world notebook t15-t21). Every triangle with
 *  such a vertex lies inside the footprint, so the vertex shader puts these vertices far behind the far plane and
 *  clipping removes the triangles. */
fn clipFolded(k: u32, grid: vec2f) -> bool {
  if (k == 0u) { return false; }
  let L = T.clip[k]; let f = T.clip[k - 1u];
  let q = abs(L.xy + grid * L.z - f.xy);
  return max(q.x, q.y) < f32(${CLIP_N}) * f.z - 0.01 * f.z;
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
@group(1) @binding(6) var wfieldT: texture_2d<f32>;
// (Here, not in HEIGHT_WGSL: other files' passes (skyvis.js) take the height bindings 0..5 only.)
/** The water field at a point: r depth (m), g level, b signed metres to the shore (+ in water), a shelter. Zero where there is none. */
fn waterField(xz: vec2f) -> vec4f {
  if (T.wfield2.y < 0.5) { return vec4f(0.0, 0.0, -1e4, 0.0); }
  let uv = ((xz - T.wfield.xy) * T.wfield.zw + 0.5) / T.wfield2.x;
  if (any(uv < vec2f(0.0)) || any(uv > vec2f(1.0))) { return vec4f(0.0, 0.0, -1e4, 0.0); }
  return textureSampleLevel(wfieldT, linC, uv, 0.0);
}
`;

// ---- the materials (fragment) ------------------------------------------------------------------------------------
const MATERIAL_WGSL = /* wgsl */`
struct MatRow {
  c0: vec4f,   // albedo rgb, roughness
  c1: vec4f,   // detail layer, 1 / tile m, 1 / macro m, relief m
  c2: vec4f,   // photo trust, living cover, porosity, wet roughness
  c3: vec4f,   // dormant rgb, puddle affinity
  c4: vec4f,   // cracks, joint spacing m (0 none), lighting material id, typical slope variance of the detail
  c5: vec4f,   // measured sunlit colour in the photograph (albedo units) rgb, 1 if measured
}
struct Materials { rows: array<MatRow, ${MAX_MATERIALS}> }
@group(2) @binding(12) var<uniform> M: Materials;

struct Tile { layer: i32, k: i32, f: vec2f }
/** The page of cache 'which' (0 photograph, 1 materials) holding region uv at level k, or its nearest loaded ancestor. */
fn page(uvR: vec2f, k: i32, which: u32) -> Tile {
  let pm = i32(T.env.z);
  let kk = clamp(k, 0, pm);
  let n = f32(1u << u32(kk));
  let c = min(vec2i(uvR * n), vec2i(i32(n) - 1));
  let e = (textureLoad(pageT, c, pm - kk).r >> (16u * which)) & 0xFFFFu;
  var t: Tile;
  t.layer = i32(e & 1023u) - 1; t.k = i32((e >> 10u) & 15u);
  t.f = fract(uvR * f32(1u << u32(t.k)));
  return t;
}
/** The photograph at region uv: rgb linear, a = 1 where a tile was found. du, dv: region uv per pixel; fp: the footprint's minor axis in metres. */
fn photoAt(uvR: vec2f, du: vec2f, dv: vec2f, fp: f32) -> vec4f {
  if (T.vt2.w < 0.5) { return vec4f(0.0); }
  let k = i32(clamp(ceil(log2(T.vt2.z / fp)), 0.0, T.vt.w));
  let t = page(uvR, k, 0u);
  if (t.layer < 0) { return vec4f(0.0); }
  let s = f32(1u << u32(t.k)) * T.vt.xy * T.vt2.xy;
  var dx = du * s; var dy = dv * s;
  // Keep the anisotropic footprint inside the gutter (in texels of the mip it lands on).
  let big = max(length(dx / T.vt2.xy), length(dy / T.vt2.xy)); let small = max(min(length(dx / T.vt2.xy), length(dy / T.vt2.xy)), 1.0);
  let lim = small * 6.0;
  if (big > lim) { let r = lim / big; if (length(dx) > length(dy)) { dx *= r; } else { dy *= r; } }
  let uv = (T.vt.z + t.f * T.vt.xy) * T.vt2.xy;
  return vec4f(textureSampleGrad(imgA, aniso, uv, t.layer, dx, dy).rgb, 1.0);
}
struct Cover { a: u32, b: u32, wb: f32, gain: f32, vig: f32, tree: f32, bld: f32, has: f32 }
/** The material map at region uv, bilinear over its four texels: the two materials with the largest shares. */
fn coverAt(uvR: vec2f, fp: f32) -> Cover {
  var o: Cover; o.a = 0u; o.b = 0u; o.wb = 0.0; o.gain = 1.0; o.vig = 0.0; o.tree = 0.0; o.bld = 0.0; o.has = 0.0;
  if (T.vm2.w < 0.5) { return o; }
  let k = i32(clamp(round(log2(T.vm2.z / fp)), 0.0, T.vm.w));
  let t = page(uvR, k, 1u);
  if (t.layer < 0) { return o; }
  let pos = T.vm.z + t.f * T.vm.xy - 0.5; let i0 = vec2i(floor(pos)); let fr = pos - floor(pos);
  var ids: array<u32, 8>; var ws: array<f32, 8>;
  var gl = 0.0;
  for (var j = 0; j < 4; j++) {
    let off = vec2i(j & 1, j >> 1);
    let c = textureLoad(matA, i0 + off, t.layer, 0);
    let bw = mix(1.0 - fr.x, fr.x, f32(off.x)) * mix(1.0 - fr.y, fr.y, f32(off.y));
    let r = u32(c.r * 255.0 + 0.5); let g = u32(c.g * 255.0 + 0.5);
    let wb = f32(r >> 5u) / 14.0;
    ids[2 * j] = r & 31u; ws[2 * j] = bw * (1.0 - wb); ids[2 * j + 1] = g & 31u; ws[2 * j + 1] = bw * wb;
    gl += c.b * bw; o.vig += max(c.a * 255.0 - 1.0, 0.0) / 254.0 * bw;
    o.tree += f32((g >> 5u) & 1u) * bw; o.bld += f32((g >> 6u) & 1u) * bw;
  }
  for (var i = 1; i < 8; i++) { for (var j = 0; j < i; j++) { if (ids[j] == ids[i] && ws[i] > 0.0) { ws[j] += ws[i]; ws[i] = 0.0; } } }
  var w1 = -1.0; var w2 = -1.0;
  for (var i = 0; i < 8; i++) {
    if (ws[i] > w1) { w2 = w1; o.b = o.a; w1 = ws[i]; o.a = ids[i]; } else if (ws[i] > w2) { w2 = ws[i]; o.b = ids[i]; }
  }
  w2 = max(w2, 0.0);
  o.wb = w2 / max(w1 + w2, 1e-4);
  if (w2 <= 0.0) { o.b = o.a; }
  o.gain = exp2(gl * 2.585);          // 6 ^ b
  o.has = 1.0;
  return o;
}

/** One patch of a detail tile: height 0..1, slopes in tile units, albedo modulation about 0. */
fn detailTap(layer: i32, uv: vec2f, dx: vec2f, dy: vec2f) -> vec4f {
  let c = textureSampleGrad(detA, rep, uv, layer, dx, dy);
  return vec4f(c.r, (c.gb * 2.0 - 1.0) * ${SLOPE_RANGE}.0, c.a - 0.5);
}
/** A detail tile without visible repetition: three patches at random offsets on a triangle lattice (Heitz and Neyret 2018),
 *  blended with sharpened weights (Mikkelsen 2022) so the detail keeps its contrast across the seams. */
fn detailHex(layer: i32, uv: vec2f, dx: vec2f, dy: vec2f) -> vec4f {
  let st = vec2f(uv.x - 0.57735027 * uv.y, 1.15470054 * uv.y) * 1.7;
  let iv = floor(st); let f = st - iv;
  var w: vec3f; var v1: vec2f; var v2: vec2f; var v3: vec2f;
  if (f.x + f.y < 1.0) { w = vec3f(1.0 - f.x - f.y, f.x, f.y); v1 = iv; v2 = iv + vec2f(1.0, 0.0); v3 = iv + vec2f(0.0, 1.0); }
  else { w = vec3f(f.x + f.y - 1.0, 1.0 - f.y, 1.0 - f.x); v1 = iv + vec2f(1.0, 1.0); v2 = iv + vec2f(0.0, 1.0); v3 = iv + vec2f(1.0, 0.0); }
  w = w * w * w; w = w * w; w /= (w.x + w.y + w.z);
  var o = vec4f(0.0);
  if (w.x > 0.004) { o += w.x * detailTap(layer, uv + hash22(v1), dx, dy); }
  if (w.y > 0.004) { o += w.y * detailTap(layer, uv + hash22(v2), dx, dy); }
  if (w.z > 0.004) { o += w.z * detailTap(layer, uv + hash22(v3), dx, dy); }
  return o;
}
struct Surf { h: f32, slope: vec2f, amod: f32, lost: f32 }
/** A material's relief at a point: height (m), true slope, albedo modulation, and the slope variance its mips have filtered away. */
fn surfOf(id: u32, xz: vec2f, gx: vec2f, gy: vec2f, hex: bool) -> Surf {
  let m = M.rows[id]; let layer = i32(m.c1.x);
  let it = m.c1.y; let amp = m.c1.w;
  var d: vec4f;
  if (hex) { d = detailHex(layer, xz * it, gx * it, gy * it); } else { d = detailTap(layer, xz * it, gx * it, gy * it); }
  // A second, larger repeat of the same tile, turned 37 degrees: the metre-to-decametre variation of the surface.
  let im = m.c1.z; let cs = vec2f(0.7986, 0.6018);
  let r = vec2f(cs.x * xz.x - cs.y * xz.y, cs.y * xz.x + cs.x * xz.y) * im;
  let d2 = detailTap(layer, r + 0.37, vec2f(cs.x * gx.x - cs.y * gx.y, cs.y * gx.x + cs.x * gx.y) * im, vec2f(cs.x * gy.x - cs.y * gy.y, cs.y * gy.x + cs.x * gy.y) * im);
  var s: Surf;
  s.h = (d.r + 0.5 * d2.r) * amp;
  s.slope = d.yz * (amp * it) + vec2f(cs.x * d2.y + cs.y * d2.z, -cs.y * d2.y + cs.x * d2.z) * (amp * im * 1.5);
  s.amod = d.w + 0.6 * d2.w;
  // The mip the hardware chose for the fine repeat: what it averaged away was slope variance (Toksvig; LEAN).
  let lod = max(0.0, log2(max(length(gx), length(gy)) * it * T.rinv.z));
  s.lost = m.c4.w * (1.0 - exp2(-1.4 * lod));
  return s;
}
/** Low, metre-scale undulation of any ground (m): where puddles gather. */
fn undulation(xz: vec2f) -> f32 { return fbm(xz / 3.3) * 0.030 + vnoise(xz / 0.61 + 7.0) * 0.006; }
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
@group(2) @binding(6) var pageT: texture_2d<u32>;
@group(2) @binding(7) var imgA: texture_2d_array<f32>;
@group(2) @binding(8) var matA: texture_2d_array<f32>;
@group(2) @binding(9) var detA: texture_2d_array<f32>;
@group(2) @binding(10) var aniso: sampler;
@group(2) @binding(11) var rep: sampler;
@group(2) @binding(13) var detailT: texture_2d<f32>;   // the far field's detail (globe.js)
@group(2) @binding(14) var wrapS: sampler;
` + FAR_FRAG_WGSL + /* wgsl */`
` + MATERIAL_WGSL + /* wgsl */`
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
  let s = T.clip[inst].z;
  var h = bareH(xz) + shellH(xz) * SHELL_DRAWN;   // veg/ draws the forest itself (canopy.js): the shell then only casts the far shadow
  // The bed: the hydro-flattened DEM lowered by the water's depth. Dry vertices within a grid step of the shore go a
  // little under the surface too, so that at coarse levels no triangle that crosses the shoreline stands above the water.
  let wf = waterField(xz);
  if (wf.b > -1.5 * s && T.env.w > 0.5) { h = min(h, wf.g - 0.3 * smoothstep(-1.5 * s, 0.0, wf.b)) - wf.r; }
  let world = vec3f(xz.x, h, xz.y);
  var o: VOut;
  // W's curvature parabola near, the WGS-84 ellipsoid beyond 20-80 km (globe.js geoRel).
  let rel = geoRel(world, F.camPos.xyz);
  o.pos = F.viewProj * vec4f(rel, 1.0);
  // (The shadow pass draws unclipped depth: there the depth clamps to the far end instead, and the slivers lose to
  // every real surface.)
  if (clipFolded(inst, grid)) { o.pos.z = -1e4 * abs(o.pos.w); }
  o.cur = F.viewProjNJ * vec4f(rel, 1.0);
  o.prev = F.prevViewProj * vec4f(geoRel(world, F.prevCamPos.xyz), 1.0);
  let fr = geoFrame(world, F.camPos.xyz);
  o.xz = xz; o.h = h; o.gE = fr[0]; o.gU = fr[1];
  return o;
}

@fragment fn fs(i: VOut) -> GOut {
  let xz = i.xz;
  let gx = dpdx(xz); let gy = dpdy(xz);
  let dist = length(vec3f(xz.x, i.h, xz.y) - F.camPos.xyz);
  let fpMax = max(max(length(gx), length(gy)), 1e-4); let fpMin = max(min(length(gx), length(gy)), fpMax / 8.0);
  let high = T.wfield2.z > 0.5;
  // Slopes from the derivative maps: the fine DEM in its box, the 1" tile in the region, ETOPO beyond.
  let wR = smoothstep(0.0, 1200.0, insideBox(xz, T.bounds));
  let wF = smoothstep(0.0, 60.0, insideBox(xz, fineBox()));
  // The far field (globe.js): Blue Marble x the albedo gain x the photo's detail, MODIS water, 3DEP slopes. The
  // colour's hand-off to the photo is not the region's straight edge: a 2.5 km band whose inner line wanders by
  // +-900 m (a 4 km noise), so no rectangle shows from altitude. wA <= wR: the far field is wanted wherever wA < 1.
  let wA = smoothstep(0.0, 2500.0, insideBox(xz, T.bounds) - 400.0 + (fbm(xz / 4000.0) - 0.5) * 1800.0) * wR;
  var farS: FarS;
  if (wA < 1.0) { farS = farSurface(xz, gx, gy, i.h); }
  var slope = farS.slope;
  if (wR > 0.0) {
    var sr = textureSampleLevel(derRegionT, linC, ((xz - T.region.xy) * T.region.zw + 0.5) / T.sizes.xy, 0.0).rg;
    if (wF > 0.0) { sr = mix(sr, textureSampleLevel(derFineT, linC, ((xz - T.fine.xy) * T.fine.zw + 0.5) / T.sizes.zw, 0.0).rg, wF); }
    slope = mix(slope, sr, wR);
  }
  let cuv = ((xz - T.canopy.xy) * T.canopy.zw + 0.5) / T.sizes2.yz;
  let can = textureSampleLevel(canopyT, linC, cuv, 0.0);
  let sw = shellW(xz);
  let steep = length(slope);   // the ground's own slope: rock where the ground is steep, not at a wood's edge
  if (sw > 0.0) { slope += textureSampleLevel(derShellT, linC, cuv, 0.0).rg * sw * SHELL_DRAWN; }

  // ---- what the ground is
  let uvR = clamp((xz - T.bounds.xy) * T.rinv.xy, vec2f(0.0), vec2f(0.999999));
  let inR = insideBox(xz, T.bounds) > 0.0;
  var cov: Cover; cov.has = 0.0; cov.gain = 1.0; cov.a = 0u; cov.b = 0u;
  if (inR) { cov = coverAt(uvR, fpMax); }
  let wfd = waterField(xz);
  let partWater = T.env.w > 0.5;
  let inWater = select(0.0, smoothstep(0.0, 0.25, wfd.r), partWater);

  // ---- the photograph, de-lit
  let farC = farS.albedo;
  var ph = vec4f(0.0);
  var vegA = 0.0; var trustA = 1.0;
  if (cov.has > 0.5) { vegA = mix(M.rows[cov.a].c2.y, M.rows[cov.b].c2.y, cov.wb); }
  if (inR) {
    // Close up the photograph's own texels are blur: on living ground it keeps only what is larger than a metre and
    // the material supplies the rest, so its footprint is not allowed under ~1.1 m there.
    let soft = max(1.0, 1.1 * vegA / fpMin);
    ph = photoAt(uvR, gx * T.rinv.xy * soft, gy * T.rinv.xy * soft, fpMin * soft);
  }
  var albedo = ph.rgb * T.sizes2.w;
  var shade = 0.0;
  if (cov.has > 0.5) {
    // The bake's relight gain takes the photograph's own shadow out; a shadow's hue is the sky's, not the surface's,
    // so the hue comes from the class's measured sunlit colour.
    shade = sat((cov.gain - 1.0) / 1.5);
    albedo *= cov.gain;
    let mean = M.rows[cov.a].c5;
    if (mean.w > 0.5 && shade > 0.0) { albedo = mix(albedo, mean.rgb * (luma(albedo) / max(luma(mean.rgb), 1e-3)), shade * 0.85); }
  } else {
    // No material map: the old compensation (lift the darkest values toward the mid-tone).
    let l0 = luma(albedo); albedo *= 1.0 + 1.1 * (1.0 - smoothstep(0.012, 0.07, l0));
  }
  // The photograph gives way to the far ground over a few kilometres along a ragged line, not at the region's straight edge.
  let wC = smoothstep(0.0, 2600.0, insideBox(xz, T.bounds) + (fbm(xz / 1700.0 + 2.2) - 0.47) * 2600.0);
  let havePhoto = sat(ph.a) * wC;
  albedo = mix(farC, albedo, havePhoto);

  // Water (old path, when the water part is off): NHD polygons in the region, Blue Marble's mask outside.
  let wuv = ((xz - T.water.xy) * T.water.zw + 0.5) / 4096.0;
  var water = textureSampleLevel(waterT, linC, wuv, 0.0).r * wR + (1.0 - wR) * farS.water;
  water = smoothstep(0.35, 0.65, water);
  if (partWater) { water = 0.0; }

  var rough = 0.92;
  var matId = ${MAT.default}.0;
  var param = 0.0;
  var bump = vec2f(0.0);
  var occ = 1.0;
  // Tree crowns: where the canopy shell stands in for trees (beyond the instanced box) leaves with a crown-scale bump;
  // with the vegetation module the trees are objects and under them is the forest floor.
  let cover = can.g * wR;
  var fol = smoothstep(0.35, 0.75, cover) * max(sw, 1.0 - cov.has) * (1.0 - inWater);
  if (SHELL_DRAWN < 0.5) {
    // veg/ owns what grows, this file the ground (README): under the crowns, leaf litter in deep shade.
    fol = smoothstep(0.35, 0.75, cover) * (1.0 - inWater);
    let lit = vec3f(0.085, 0.060, 0.038) * (0.7 + 0.6 * vnoise(xz * 0.9)) * (0.8 + 0.4 * vnoise(xz * 0.13));
    // (veg/edge.js: the forest thins out across the photograph's hand-off to the far field, wC; so does its floor.)
    albedo = mix(albedo, lit, fol * 0.9 * wC);
  } else if (fol > 0.0) {
    let fade = sat(1.0 - dist / 9000.0);
    let p = xz / 9.0;
    let e = 0.35;
    let n0 = fbm(p); let nx = fbm(p + vec2f(e, 0.0)); let nz = fbm(p + vec2f(0.0, e));
    bump += vec2f(nx - n0, nz - n0) / e * 0.9 * fol * fade;
    albedo *= mix(1.0, 0.82 + 0.36 * n0, fol * fade);
    // Autumn in the far canopy: patches of crowns turn, as the instanced trees do.
    let turn = T.seas.z * smoothstep(0.35, 0.75, fbm(xz / 37.0 + 5.0)) * fol * (1.0 - f32(can.b < 0.2));
    albedo = mix(albedo, luma(albedo) * mix(vec3f(2.3, 1.15, 0.25), vec3f(2.6, 0.75, 0.2), vnoise(xz / 13.0)), turn * 0.75);
    albedo *= mix(1.0, 0.6, T.seas.y * fol * (1.0 - f32(can.b < 0.2)));
    if (fol > 0.5) { matId = ${MAT.foliage}.0; param = 0.6; }
    rough = mix(rough, 0.8, fol);
  }

  // ---- the materials
  let ground = (1.0 - fol) * (1.0 - water);
  if (ground > 0.0) {
    var a = cov.a; var b = cov.b; var wb = cov.wb;
    if (cov.has < 0.5) {
      // No map here (or no bake at all): living ground where the photograph is green, soil otherwise; beyond the region, by relief.
      let green = sat((albedo.g - max(albedo.r, albedo.b)) * 14.0 + 0.35);
      a = 2u; b = 0u; wb = 1.0 - green;
      if (steep > 0.9) { b = 13u; wb = smoothstep(0.9, 1.3, steep); }
    }
    // Under water the bed: sand in the shallows, mud below, rock where it is steep.
    if (inWater > 0.0) {
      let deep = smoothstep(0.8, 3.5, wfd.r + 1.5 * (fbm(xz / 6.0) - 0.5));
      a = 12u; b = 20u; wb = deep;
      if (steep > 0.45) { a = 13u; wb *= 1.0 - smoothstep(0.45, 0.8, steep); }
    }
    let ra = M.rows[a]; let rb = M.rows[b];
    let two = wb > 0.02 && a != b && !(high && wb < 0.12);
    let sa = surfOf(a, xz, gx, gy, !high);
    var sb = sa;
    if (two) { sb = surfOf(b, xz, gx, gy, !high); }
    // Height blend (Mishkinis 2013): the higher surface wins near the middle of the transition, so grass stands over
    // the pavement's edge and gravel fills the low spots, instead of a cross-fade.
    var w = wb;
    if (two) {
      let ha = sa.h + (1.0 - wb) * 0.08; let hb = sb.h + wb * 0.08;
      let top = max(ha, hb) - 0.02;
      let qa = max(ha - top, 0.0); let qb = max(hb - top, 0.0);
      w = qb / max(qa + qb, 1e-5);
    }
    let row0 = mix(ra.c0, rb.c0, w); let row2 = mix(ra.c2, rb.c2, w); let row3 = mix(ra.c3, rb.c3, w); let row4 = mix(ra.c4, rb.c4, w);
    var h = mix(sa.h, sb.h, w); var ds = mix(sa.slope, sb.slope, w); var amod = mix(sa.amod, sb.amod, w); var lost = mix(sa.lost, sb.lost, w);
    // Under veg/'s mown blades (grass.js: the lawn class, out to GRASS_REACH, thinning from 35 % of it) the blades are
    // the turf: the ground is what lies beneath them, thatch and soil. The turf tile's lying blades at full relief
    // read as crumpled paper between the standing ones at noon (veg notebook r23, lawn-noon): most of their relief
    // goes over the same distance the blades fade in, and their tone (blade against blade) grows to carry the detail.
    let sward = select(0.0, 1.0 - w, a == 1u) + select(0.0, w, b == 1u);
    let under = select(0.0, sward * (1.0 - smoothstep(GRASS_REACH * 0.35, GRASS_REACH, dist)) * (1.0 - inWater), GRASS_REACH > 0.0);
    h *= 1.0 - 0.7 * under; ds *= 1.0 - 0.65 * under; amod *= 1.0 + 0.6 * under; lost *= 1.0 - 0.6 * under;
    // Colour: the photograph's local colour where it is trusted, the material's own (the class's measured sunlit colour
    // where the bake has it) where a crown hid the ground or water covers it.
    let meanA = select(ra.c0.rgb, ra.c5.rgb, ra.c5.w > 0.5 && ra.c2.x > 0.05); let meanB = select(rb.c0.rgb, rb.c5.rgb, rb.c5.w > 0.5 && rb.c2.x > 0.05);
    var own = mix(meanA, meanB, w);
    let hidden = max(cov.tree * (1.0 - sw), max(inWater, cov.bld * 0.0));
    // Under a crown the map's class is the crown's or its shadow's, not the ground's (the bake's 'asphalt fresh' mean,
    // contaminated by skylit shadow, is blue: 0.05, 0.08, 0.18): the ground there is the forest floor, leaf litter
    // (r2 flight page rounds W01/W13, world notebook: a teal sheet over the forest floor).
    own = mix(own, M.rows[6u].c0.rgb, cov.tree * (1.0 - sw) * (1.0 - inWater));
    var trust = row2.x * havePhoto * (1.0 - hidden);
    // Beyond the photograph the far field (globe.js farSurface) is the colour: the no-map material only adds its detail. (It
    // replaced it with the meadow's own colour, an even flat plain to the horizon: rounds f01-f03.)
    if (cov.has < 0.5) { trust = mix(1.0, trust, havePhoto); }
    var base = mix(own * (0.8 + 0.4 * fbm(xz / 4.1)), albedo, trust);
    // Season: the photograph is high summer. Living cover re-greens (spring, autumn rain), goes dormant (winter).
    let live = row2.y * (1.0 - inWater);
    if (live > 0.0) {
      let green = ra.c0.rgb * (luma(base) / max(luma(ra.c0.rgb), 1e-3));
      base = mix(base, green, live * T.seas.x * 0.65);
      base = mix(base, row3.rgb * (0.7 + 0.6 * luma(base) / max(luma(own), 1e-3) * 0.5), live * T.seas.y);
      // Mowing stripes on mown turf: the lay of the grass alternates with each pass of the mower (the direction per field).
      if (a == 1u && !high) {
        let cell = floor(xz / 96.0); let ang = hash21(cell) * 3.14159;
        let stripe = sin(dot(xz, vec2f(cos(ang), sin(ang))) * (6.2832 / 3.4));
        let edge = min(min(fract(xz.x / 96.0), 1.0 - fract(xz.x / 96.0)), min(fract(xz.y / 96.0), 1.0 - fract(xz.y / 96.0)));
        base *= 1.0 + 0.045 * smoothstep(-0.3, 0.3, stripe / max(fpMax * 1.2, 0.3)) * (1.0 - w) * smoothstep(0.0, 0.08, edge) * sat(2.0 - fpMax * 0.5);
      }
    }
    // Living cover between the photograph's 0.6 m and the detail tile's metre: clumps (2 m) and the wetter and drier
    // patches of a field (10-30 m), darker and greener or paler and yellower together, as a sward is from 100 ft. Faded
    // in as the pixel shrinks below a metre (beyond, the photograph carries it). (Round m01 final: an even green felt.)
    if (live > 0.0) {
      let fadeM = sat(1.6 - fpMax / 0.7) * live;
      let n1 = fbm(xz / 2.1 + 3.1) - 0.47; let n2 = fbm(xz / 13.0 + 7.7) - 0.47; let n3 = fbm(xz / 37.0 + 1.9) - 0.47;
      let dry = n2 * 0.6 + n3 * 0.8;
      base *= 1.0 + fadeM * (0.30 * n1 + 0.35 * dry);
      base = mix(base, base * vec3f(1.22, 1.04, 0.62), fadeM * smoothstep(0.05, 0.3, dry) * 0.6);
    }
    base = mix(base, vec3f(0.86, 0.87, 0.90), T.seas.w * (1.0 - inWater) * smoothstep(0.35, 0.6, fbm(xz / 7.0) + T.seas.w - 0.5));
    // Detail takes over from the photograph: a modulation about the local colour, so the two agree in the mean.
    let contrast = mix(1.5, 1.0, row2.x);
    base *= max(1.0 + amod * contrast, 0.25);
    if (under > 0.0) {
      // Between the drawn blades (a few dozen per m^2, standing for ~20,000 shoots) the ground stands in for the rest
      // of the sward: its lower leaves, shaded and yellower, and where the view finds a gap down through it (gap
      // fraction exp(-G LAI / cos), G LAI ~ 2 for a closed mown turf: an eighth of the floor straight down, a twentieth at 45
      // degrees, almost
      // none at grazing angles) the thatch of dead leaf and stem over soil, mottled at a shoot base's scale (2-6 cm).
      // More soil shows where the sward is thin: the photograph's greenness, which the blades' density map (grass.js,
      // NAIP NDVI) also comes from. APPROXIMATION: greenness from the 0.6 m colour, not the NDVI itself.
      let green = sat((albedo.g - max(albedo.r, albedo.b)) * 14.0 + 0.35);
      let m1 = 0.6 * vnoise(xz * 90.0) + 0.4 * vnoise(xz * 23.0 + 1.3); let m2 = vnoise(xz * 9.0 + 4.0); let m3 = vnoise(xz * 83.0 + 2.0);
      let thatch = vec3f(0.13, 0.105, 0.06) * (0.75 + 0.5 * m3);
      let soil = vec3f(0.085, 0.065, 0.045) * (0.85 + 0.3 * m2);
      let floorC = mix(soil, thatch, smoothstep(0.2, 0.7, green + 0.3 * (m2 - 0.5)));
      let lower = base * vec3f(0.85, 0.88, 0.7) * (0.7 + 0.6 * m3);
      let cosV = sat((F.camPos.y - i.h) / max(dist, 0.1));
      let gap = exp(-2.0 / max(cosV, 0.03)) * mix(1.6, 1.0, green);
      // (m1, two octaves of value noise, is far from uniform: under 0.25 it covers a few per cent of the ground.)
      let bed = mix(lower, floorC, smoothstep(-0.04, 0.04, gap * 2.5 + 0.08 - m1));
      base = mix(base, bed, under);
    }
    var r2 = row0.a;
    // Cracks, sealant and stains on paved ground; slab joints on concrete.
    if (row4.x > 0.01) {
      let cuvk = xz / 7.3;
      var ck: vec4f;
      if (high) { ck = textureSampleGrad(detA, rep, cuvk, i32(T.rinv.w), gx / 7.3, gy / 7.3); }
      else {
        let st = floor(cuvk * 0.61); let o = hash22(st);
        let e2 = abs(fract(cuvk * 0.61) - 0.5); let fadeE = smoothstep(0.5, 0.42, max(e2.x, e2.y));
        ck = textureSampleGrad(detA, rep, cuvk + o, i32(T.rinv.w), gx / 7.3, gy / 7.3) * vec4f(fadeE, fadeE, 1.0, 1.0);
      }
      // Distress is patchy: a lot has a few cracked bays and long stretches of sound surface, not one network
      // everywhere (round m01 house: an even alligator net across every yard).
      let distress = row4.x * smoothstep(0.42, 0.72, fbm(xz / 29.0 + 4.0) + 0.25 * (row4.x - 0.5));
      // Faded to their mean once a crack is well under a pixel: filtered, the 4 m sealant cells still drew a hexagonal
      // net across the lots from 430 m (round h03 blk218); real lots at that range read as tone, not as a lattice.
      let ckF = 1.0 - smoothstep(0.05, 0.25, fpMax);
      let crack = ck.r * distress * ckF; let seal = ck.g * distress * ckF;
      base *= 1.0 - 0.05 * distress * (1.0 - ckF);
      base = mix(base, base * 0.55, crack);
      base = mix(base, vec3f(0.035), seal * 0.7); r2 = mix(r2, 0.62, seal);   // satin, not a mirror for a low sun
      base *= 1.0 - 0.22 * ck.b * row4.x; base *= 0.92 + 0.16 * ck.a;
      h -= 0.006 * crack; h += 0.002 * seal;
    }
    if (row4.y > 0.5) {
      let j = abs(fract(xz / row4.y) - 0.5) * row4.y; let dj = min(j.x, j.y);
      let line = sat((0.012 - dj) / max(fpMax, 0.004) + 0.5) * sat(0.03 / max(fpMax, 0.004)) * sat(row4.y * 0.25);
      base = mix(base, base * 0.3, line); h -= 0.004 * line;
    }
    // Wet: darker by porosity (Lekner and Dorf), glossier; puddles where the relief is lowest and the ground level.
    let wet = T.env.x * (1.0 - inWater);
    var puddle = 0.0;
    if (wet > 0.0 || T.env.y > 0.0) {
      base *= mix(1.0, mix(1.0, 0.42, row2.z), wet);
      r2 = mix(r2, row2.w, wet);
      let flat = 1.0 - smoothstep(0.015, 0.05, steep);
      let level = (0.004 + 0.011 * T.env.y) * row3.w * flat * step(0.001, T.env.y);
      let depth = level - (undulation(xz) + h * 0.5);
      puddle = smoothstep(0.0, 0.0015, depth) * (1.0 - inWater) * sat(1.5 - fpMax * 0.1);
      base = mix(base, base * mix(0.75, 0.45, sat(depth * 150.0)), puddle);
      r2 = mix(r2, 0.035, puddle); ds *= 1.0 - puddle;
    }
    // Under water the bed is wet, and weed grows in the middle depths.
    if (inWater > 0.0) {
      let weed = smoothstep(0.55, 0.75, fbm(xz / 3.7 + 9.0)) * smoothstep(0.4, 1.2, wfd.r) * (1.0 - smoothstep(2.5, 5.0, wfd.r));
      base = mix(base, vec3f(0.035, 0.055, 0.02), weed * 0.7 * inWater);
      base *= mix(1.0, 0.7, inWater);
    }
    // What the mips averaged away comes back as roughness (alpha^2 += 2 sigma^2).
    let al = r2 * r2;
    r2 = sqrt(sqrt(min(al * al + 2.0 * lost * (1.0 - puddle), 1.0)));
    // Small-scale occlusion: the low parts of a rough surface see less sky.
    occ = mix(1.0, 0.55 + 0.45 * sat(h / max(mix(ra.c1.w, rb.c1.w, w) * 1.5, 1e-4)), sat(1.0 - fpMax * 40.0) * 0.8 * (1.0 - puddle));
    // Under the sward the sky is mostly blades (a closed 6-9 cm turf leaves the floor a narrow view up).
    occ *= 1.0 - 0.15 * under;
    albedo = mix(albedo, base, ground);
    rough = mix(rough, r2, ground);
    bump += ds * ground;
    if (puddle > 0.5) { slope *= 1.0 - puddle; }
  }
  if (water > 0.0) {
    // Open water (the water part is off): dark body colour, a smooth surface with wind ripples; the sky does the rest in the lighting pass.
    let wfade = sat(1.0 - dist / 6000.0);
    let p = xz / 3.5 + vec2f(F.misc.x * 0.6, F.misc.x * 0.25);
    let e = 0.3;
    let n0 = fbm(p); let nx = fbm(p + vec2f(e, 0.0)); let nz = fbm(p + vec2f(0.0, e));
    let wb2 = vec2f(nx - n0, nz - n0) / e * 0.05 * wfade;
    slope = mix(slope, wb2, water); bump = mix(bump, vec2f(0.0), water);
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
  o.mat = vec4f(0.0, occ, param, 0.0);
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
@group(0) @binding(6) var wfieldT: texture_2d<f32>;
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
  return vec4f(smoothstep(-0.006, 0.012, m) + 0.0 * textureSampleLevel(wfieldT, linC, vec2f(0.0), 0.0).r, 0.0, 0.0, 1.0);
}`;

export const WGSL = { terrain: "const SHELL_DRAWN: f32 = 1.0;\nconst GRASS_REACH: f32 = 0.0;\n" + TERRAIN_WGSL, farShadow: FARSHADOW_FS };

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

// Uniform slots (vec4 index).
const U = { vt: 10, vt2: 11, vm: 12, vm2: 13, env: 14, wfield: 15, wfield2: 16, seas: 17, farGain: 18, rinv: 19, clip: 20 };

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
  for (let k = 0; k < C.cols * C.rows; k++) shell[k] = Math.min(63, C.height[k]) * sm(0.25, 0.7, C.cover[k]);
  // The shell as a canopy, not as hills: a morphological opening (3x3 minimum, then maximum) takes out what is under
  // three cells (45 m) across: the lone yard trees and the roofs the lidar canopy kept, which stood as tents; then a
  // 3x3 mean turns the 15 m steps at a wood's edge into a crown-like flank instead of a cliff with the photograph
  // smeared down it (rounds w08 town, house, shore).
  { const nc = C.cols, nr = C.rows, tmp = new Float32Array(nc * nr), pass = (src, dst, f) => {
      for (let i = 0; i < nr; i++) for (let j = 0; j < nc; j++) { let v = f === 2 ? 0 : src[i * nc + j], n = 0;
        for (let a = Math.max(0, i - 1); a <= Math.min(nr - 1, i + 1); a++) for (let b = Math.max(0, j - 1); b <= Math.min(nc - 1, j + 1); b++) { const x = src[a * nc + b]; if (f === 0) v = Math.min(v, x); else if (f === 1) v = Math.max(v, x); else { v += x; n++; } }
        dst[i * nc + j] = f === 2 ? v / n : v; } };
    pass(shell, tmp, 0); pass(tmp, shell, 1); pass(shell, tmp, 2); shell.set(tmp); }
  for (let k = 0; k < C.cols * C.rows; k++) {
    can[k * 4] = Math.round(shell[k] / 63 * 255); can[k * 4 + 1] = Math.round(C.cover[k] * 255); can[k * 4 + 2] = C.groundShare[k] * 85; can[k * 4 + 3] = 255;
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

  // Uniform.
  const TU = new Float32Array(4 * (U.clip + 12 + far.uniforms.length));
  const set = (k, v) => TU.set(v, k * 4);
  set(0, [R.x0, R.z0, 1 / R.dx, 1 / R.dz]); set(1, [Fi.x0, Fi.z0, 1 / Fi.dx, 1 / Fi.dz]);   // 2 (far) is unused: globe.js's fields
  set(3, [C.x0, C.z0, 1 / C.dx, 1 / C.dz]); set(4, [W.x0, W.z0, 1 / W.dx, 1 / W.dz]);
  set(5, [R.cols, R.rows, Fi.cols, Fi.rows]); set(6, [0, C.cols, C.rows, I.albedoScale]);
  const tb = objects.trees.bounds;
  set(7, [tb[0], tb[2], tb[3], tb[5]]);
  const bx = [R.x0, R.x0 + (R.cols - 1) * R.dx], bz = [R.z0, R.z0 + (R.rows - 1) * R.dz];
  const bounds = [Math.min(...bx), Math.min(...bz), Math.max(...bx), Math.max(...bz)];
  set(8, bounds);
  set(U.rinv, [1 / (bounds[2] - bounds[0]), 1 / (bounds[3] - bounds[1]), 512, 0]);
  // The far colour's gain to the photograph's level: the region's own seam record where it has one (data/world.js far.seam).
  const mg = [2.63, 2.27, 4.13];   // (rgb unused since the far field moved to globe.js)
  set(U.farGain, [mg[0] * 0.55, mg[1] * 0.55, mg[2] * 0.55, I.albedoScale]);
  far.uniforms.forEach((u, k) => set(U.clip + 12 + k, u));
  set(U.seas, [0, 0, 0, 0]); set(U.env, [0, 0, 0, 0]); set(U.wfield2, [1, 0, 0, 0]);
  const tbuf = device.createBuffer({ size: TU.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const MU = new Float32Array(MAX_MATERIALS * 24);
  const mbuf = device.createBuffer({ size: MU.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  // Until a class table arrives every id draws as plain ground: the photograph, no relief.
  for (let k = 0; k < MAX_MATERIALS; k++) MU.set([0.1, 0.1, 0.08, 0.92, 0, 1, 0.1, 0, 1, 0, 0.5, 0.5, 0.1, 0.1, 0.08, 0.3, 0, 0, 0, 0, 0, 0, 0, 0], k * 24);
  device.queue.writeBuffer(mbuf, 0, MU);

  // Clipmap grid.
  const N = CLIP_N, side = 2 * N + 1;
  const verts = new Float32Array(side * side * 2);
  for (let j = 0; j < side; j++) for (let i = 0; i < side; i++) { verts[(j * side + i) * 2] = i - N; verts[(j * side + i) * 2 + 1] = j - N; }
  // Two index sets in one buffer: the full grid (level 0), then the ring the coarser levels draw. A coarser level's
  // cells under the finer level are left out, not only collapsed onto its edges: collapsed corner cells became
  // triangles spanning the finer level's corner, harmless while both levels follow the same ground, but over a carved
  // lake they stood at the banks' height and hid the water (2026-12-12, rounds w01-w06). The finer level's footprint
  // sits within one cell of this level's centre (its centre snaps to this level's spacing, this one to twice it), so
  // cells -63..62 from the centre are always under it; the 1-cell margin is still collapsed by the vertex shader.
  const cell = (i, j) => { const a = j * side + i, b = a + 1, c = a + side, d = c + 1; return [a, c, b, b, c, d]; };
  const full = [], ring = [], HOLE = N / 2 - 1;
  for (let j = 0; j < 2 * N; j++) for (let i = 0; i < 2 * N; i++) {
    // +z is south: (i, j) -> (i, j+1) -> (i+1, j) is counter-clockwise seen from above.
    const t = cell(i, j); full.push(...t);
    const ci = i - N, cj = j - N;
    if (!(ci >= -HOLE && ci < HOLE && cj >= -HOLE && cj < HOLE)) ring.push(...t);
  }
  const idx = Uint32Array.from(full.concat(ring)), FULL_N = full.length, RING_N = ring.length;
  const vbuf = device.createBuffer({ size: verts.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
  device.queue.writeBuffer(vbuf, 0, verts);
  const ibuf = device.createBuffer({ size: idx.byteLength, usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST });
  device.queue.writeBuffer(ibuf, 0, idx);

  // How far veg/ draws mown blades (veg/grass.js: ?grassMown=lean,width,reach, reach 50 m by default); 0 without veg/.
  const grassReach = opts.vegetation ? Number((new URLSearchParams(globalThis.location?.search ?? "").get("grassMown") ?? "0.7,0.035,50").split(",")[2] ?? 50) : 0;
  const module = await shader(gpu, "terrain", `const SHELL_DRAWN: f32 = ${opts.vegetation ? "0.0" : "1.0"};\nconst GRASS_REACH: f32 = ${(grassReach || 0).toFixed(3)};\n` + TERRAIN_WGSL);
  const linC = device.createSampler({ minFilter: "linear", magFilter: "linear", mipmapFilter: "linear", addressModeU: "clamp-to-edge", addressModeV: "clamp-to-edge" });
  const aniso = device.createSampler({ minFilter: "linear", magFilter: "linear", mipmapFilter: "linear", maxAnisotropy: 8, addressModeU: "clamp-to-edge", addressModeV: "clamp-to-edge" });
  const rep = device.createSampler({ minFilter: "linear", magFilter: "linear", mipmapFilter: "linear", maxAnisotropy: 8, addressModeU: "repeat", addressModeV: "repeat" });
  const bgl0 = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: {} }] });
  // The height textures are read by the vertex stage (and by the far-shadow pass's fragment stage, with its own layout).
  const VF = GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, FR = GPUShaderStage.FRAGMENT;
  const heightLayout = (vis) => device.createBindGroupLayout({ entries: [{ binding: 0, visibility: VF, buffer: {} }, { binding: 1, visibility: vis, texture: { sampleType: "unfilterable-float" } }, { binding: 2, visibility: vis, texture: {} }, { binding: 3, visibility: vis, texture: { viewDimension: "2d-array" } }, { binding: 4, visibility: VF, texture: {} }, { binding: 5, visibility: VF, sampler: {} }, { binding: 6, visibility: VF, texture: {} }] });
  const bgl1 = heightLayout(GPUShaderStage.VERTEX), bgl1F = heightLayout(FR);
  const fEntry = (binding) => ({ binding, visibility: FR, texture: {} });
  const arr = (binding) => ({ binding, visibility: FR, texture: { viewDimension: "2d-array" } });
  const bgl2 = device.createBindGroupLayout({ entries: [...[0, 1, 3, 4].map(fEntry), arr(2), arr(5), { binding: 6, visibility: FR, texture: { sampleType: "uint" } }, arr(7), arr(8), arr(9),
    { binding: 10, visibility: FR, sampler: {} }, { binding: 11, visibility: FR, sampler: {} }, { binding: 12, visibility: FR, buffer: {} }, fEntry(13), { binding: 14, visibility: FR, sampler: {} }] });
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

  // What the world's parts attach later; placeholders until then.
  const dummy = (format, viewDimension) => device.createTexture({ format, size: [1, 1, 1], usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST }).createView(viewDimension ? { dimension: viewDimension } : undefined);
  const S = { photo: null, mats: null, pages: null, detailView: dummy("rgba8unorm", "2d-array"), wfieldView: dummy("rgba16float"), view: null, tier: 0 };
  let g1, g1F, g2;
  let hEntries;
  const rebind = () => {
    hEntries = [{ binding: 0, resource: { buffer: tbuf } }, { binding: 1, resource: regionT.createView() }, { binding: 2, resource: fineT.createView() }, { binding: 3, resource: far.heights.createView({ dimension: "2d-array" }) }, { binding: 4, resource: canopyT.createView() }, { binding: 5, resource: linC }, { binding: 6, resource: S.wfieldView }];
    g1 = device.createBindGroup({ layout: bgl1, entries: hEntries }); g1F = device.createBindGroup({ layout: bgl1F, entries: hEntries });
    const views = [derRegionT, derFineT, far.slopes, derShellT, waterT, far.colour].map((t) => t.createView(t.depthOrArrayLayers > 1 || t === far.slopes || t === far.colour ? { dimension: "2d-array" } : undefined));
    g2 = device.createBindGroup({ layout: bgl2, entries: [...views.map((v, k) => ({ binding: k, resource: v })),
      { binding: 6, resource: S.pages ? S.pages.view : dummy("r32uint") }, { binding: 7, resource: S.photo ? S.photo.view : dummy("rgba8unorm-srgb", "2d-array") },
      { binding: 8, resource: S.mats ? S.mats.view : dummy("rgba8unorm", "2d-array") }, { binding: 9, resource: S.detailView },
      { binding: 10, resource: aniso }, { binding: 11, resource: rep }, { binding: 12, resource: { buffer: mbuf } }, { binding: 13, resource: far.detail.createView() }, { binding: 14, resource: far.wrapS }] });
  };
  const setPyramids = () => {
    const caches = [S.photo, S.mats].filter(Boolean);
    S.pages = caches.length ? createPageTable(gpu, [S.photo ?? S.mats, S.mats ?? S.photo]) : null;
    const W0 = bounds[2] - bounds[0];
    const put = (k, c) => { if (!c) { set(k, [1, 1, 0, 0]); set(k + 1, [1, 1, 1, 0]); return; } const g = c.grid; set(k, [g.contentW, g.contentH, g.gutter, g.levels - 1]); set(k + 1, [1 / g.tileW, 1 / g.tileH, W0 / g.contentW, 1]); };
    put(U.vt, S.photo); put(U.vm, S.mats);
    TU[U.env * 4 + 2] = S.pages ? S.pages.maxLevel : 0;
    S.pages?.update(true);
    rebind();
  };
  setPyramids();

  // Far shadow.
  const farShadowT = tex(gpu, "far shadow", "r8unorm", FAR_SHADOW, FAR_SHADOW, "rso");
  const pFar = await fullscreenPipeline(gpu, "far shadow", FARSHADOW_FS, ["r8unorm"], { layout: device.createPipelineLayout({ bindGroupLayouts: [bgl1F] }) });
  let sunKey = "", farTile = 0, waited = 0, updates = 0;
  const farBurst = true, farView = farShadowT.createView();
  // The outer far shadow: the far field's own relief (globe.js, to 524 km) casting on itself, over a 400 km square about
  // the region (195 m texels), marched the same way with steps of 150 m and more. Built after the inner one.
  const OUTER_HALF = 200000, oc = [(bounds[0] + bounds[2]) / 2, (bounds[1] + bounds[3]) / 2];
  const outerBox = [oc[0] - OUTER_HALF, oc[1] - OUTER_HALF, oc[0] + OUTER_HALF, oc[1] + OUTER_HALF];
  const farShadow2T = tex(gpu, "far shadow outer", "r8unorm", FAR_SHADOW, FAR_SHADOW, "rso"), farView2 = farShadow2T.createView();
  const OUTER_FS = FARSHADOW_FS
    .replace("let xz = mix(T.bounds.xy, T.bounds.zw, i.uv);", `let xz = mix(vec2f(${outerBox[0].toFixed(1)}, ${outerBox[1].toFixed(1)}), vec2f(${outerBox[2].toFixed(1)}, ${outerBox[3].toFixed(1)}), i.uv);`)
    .replace("var t = 12.0;", "var t = 150.0;").replace("t += max(10.0, t * 0.055);", "t += max(150.0, t * 0.055);");
  if (OUTER_FS === FARSHADOW_FS) throw new Error("terrain: the outer far-shadow shader did not specialise");
  const pFar2 = await fullscreenPipeline(gpu, "far shadow outer", OUTER_FS, ["r8unorm"], { layout: device.createPipelineLayout({ bindGroupLayouts: [bgl1F] }) });
  let farTile2 = 0;

  const groundAt = makeGroundAt(world);
  const settled = () => (!S.photo || S.photo.settled()) && (!S.mats || S.mats.settled());

  return {
    bounds, groundAt, far, farShadowT, uniformBuffer: tbuf, heightLayout: bgl1, get heightGroup() { return g1; },
    /** The height textures' bind group entries 0..5 (HEIGHT_WGSL's bindings), for a pass of another file (skyvis.js). */
    get heightEntries() { return hEntries.filter((e) => e.binding <= 5); },
    farMap: [bounds[0], bounds[1], 1 / (bounds[2] - bounds[0]), 1 / (bounds[3] - bounds[1])],
    /** The outer far shadow (the far field casting on itself), its map like farMap. Ready when farShadow2Done(). */
    farShadow2T, farMap2: [outerBox[0], outerBox[1], 1 / (outerBox[2] - outerBox[0]), 1 / (outerBox[3] - outerBox[1])],
    farShadow2Done: () => farTile2 >= 64,
    /** The far shadow is marched and the tiles the view asked for are in (a still waits for both; a stuck tile cannot hold it for ever). */
    farShadowDone: () => farTile >= 64 && (settled() || ++waited > 1500),
    /** The photograph's pyramid: the 0.6 m KTX2 pyramid when a source was attached (world/ground.js), else the old WebP imagery. Resolves when the first view's tiles are in. */
    async loadImagery() {
      if (!S.photo) { S.photo = createTileCache(gpu, webpSource(I), { layers: 320, label: "photo (webp)" }); setPyramids(); }
      const t0 = performance.now();
      while ((updates < 2 || !settled()) && performance.now() - t0 < 90000) await new Promise((r) => setTimeout(r, 50));
      onProgress(`imagery ${JSON.stringify(S.photo.stats())}`);
      return S.photo.stats().loaded;
    },
    /**
     * What world/ground.js attaches: any of photo, materials (tile sources: world/ground-tiles.js), detail (world/ground-detail.js
     * createDetail), table (Float32Array, 24 floats a material: MatRow), cracksLayer.
     */
    attach({ photo, materials, detail, table, cracksLayer, tier } = {}) {
      if (photo) S.photo = createTileCache(gpu, photo, { layers: photo.block ? 448 : 320, label: "photo" });
      if (materials) S.mats = createTileCache(gpu, materials, { layers: 224, label: "materials" });
      if (detail) { S.detailView = detail.view; TU[U.rinv * 4 + 2] = detail.size; }
      if (cracksLayer !== undefined) TU[U.rinv * 4 + 3] = cracksLayer;
      if (table) { MU.set(table.subarray(0, MU.length)); device.queue.writeBuffer(mbuf, 0, MU); }
      if (tier !== undefined) S.tier = tier;
      setPyramids(); waited = 0;
    },
    /** The scenario: wet, puddles 0..1; season = [lush, dormant, autumn, snow]. */
    setEnv({ wet = 0, puddles = 0, season = [0, 0, 0, 0], time = 0 } = {}) {
      TU[U.env * 4] = wet; TU[U.env * 4 + 1] = puddles; set(U.seas, season); TU[U.wfield2 * 4 + 3] = time;
    },
    /** The water part's field (world/water-data.js): the terrain is lowered by its depth and the bed shaded; null gives the old flat water back. */
    setWaterField(f) {
      if (!f?.view) { TU[U.wfield2 * 4 + 1] = 0; TU[U.env * 4 + 3] = 0; return; }
      S.wfieldView = f.view; set(U.wfield, [f.x0, f.z0, 1 / f.dx, 1 / f.dz]); TU[U.wfield2 * 4] = f.size; TU[U.wfield2 * 4 + 1] = 1; TU[U.env * 4 + 3] = 1;
      rebind();
    },
    /** The view the streaming follows: { eye, pixel (radians a pixel), planes }. Without it the eye alone is used. */
    setView(v) { S.view = v; },
    stats: () => ({ photo: S.photo?.stats() ?? null, materials: S.mats?.stats() ?? null }),
    /** Per frame: clip centres about the camera; the tiles the view needs; the far shadow when the sun has moved. */
    update(cam, sunDir) {
      updates++;
      for (let k = 0; k < CLIP_LEVELS; k++) {
        const s = CLIP_S0 * 2 ** k, snap = 2 * s;
        set(U.clip + k, [Math.round(cam[0] / snap) * snap, Math.round(cam[2] / snap) * snap, s, 0]);
      }
      set(9, [sunDir[0], sunDir[1], sunDir[2], 0]);
      TU[U.wfield2 * 4 + 2] = S.tier;
      device.queue.writeBuffer(tbuf, 0, TU);
      if (S.photo || S.mats) {
        const view = { eye: S.view?.eye ?? cam, pixel: S.view?.pixel ?? 0.0005, planes: S.view?.planes, ground: groundAt(cam[0], cam[2]) };
        for (const c of [S.photo, S.mats]) {
          if (!c) continue;
          let sharp = 1, keys;
          do { keys = wantedTiles(view, c.grid, bounds, { sharp, budget: c.layers }); sharp *= 0.8; } while (keys.length > c.layers && sharp > 0.1);
          c.want(keys);
        }
        S.pages?.update();
      }
      // The far shadow is a heavy march: one of 64 tiles a frame, restarted when the sun moves.
      const key = sunDir.map((v) => v.toFixed(4)).join();
      if (key !== sunKey) { sunKey = key; farTile = 0; farTile2 = 0; }
      const TILES = 8, per = FAR_SHADOW / TILES;
      for (let n = 0; n < (farBurst ? 4 : 1) && farTile < TILES * TILES; n++, farTile++) {
        const enc = device.createCommandEncoder();
        const pass = enc.beginRenderPass({ colorAttachments: [{ view: farView, loadOp: farTile === 0 ? "clear" : "load", clearValue: [1, 1, 1, 1], storeOp: "store" }] });
        pass.setPipeline(pFar); pass.setBindGroup(0, g1F);
        pass.setScissorRect((farTile % TILES) * per, Math.floor(farTile / TILES) * per, per, per);
        pass.draw(3); pass.end();
        device.queue.submit([enc.finish()]);
      }
      // Then the outer map, two tiles a frame (it is a still's wait only through farShadowDone, which does not include it).
      for (let n = 0; n < 2 && farTile >= TILES * TILES && farTile2 < TILES * TILES; n++, farTile2++) {
        const enc = device.createCommandEncoder();
        const pass = enc.beginRenderPass({ colorAttachments: [{ view: farView2, loadOp: farTile2 === 0 ? "clear" : "load", clearValue: [1, 1, 1, 1], storeOp: "store" }] });
        pass.setPipeline(pFar2); pass.setBindGroup(0, g1F);
        pass.setScissorRect((farTile2 % TILES) * per, Math.floor(farTile2 / TILES) * per, per, per);
        pass.draw(3); pass.end();
        device.queue.submit([enc.finish()]);
      }
    },
    /** `alt`: draw with frame buffer `alt` of the list given at creation instead of the camera's (pt.js top-down captures). */
    draw(pass, alt) {
      pass.setPipeline(pipeline); pass.setBindGroup(0, alt === undefined ? g0 : g0s[alt]); pass.setBindGroup(1, g1); pass.setBindGroup(2, g2);
      pass.setVertexBuffer(0, vbuf); pass.setIndexBuffer(ibuf, "uint32");
      pass.drawIndexed(FULL_N, 1); pass.drawIndexed(RING_N, CLIP_LEVELS - 1, FULL_N, 0, 1);
    },
    drawShadow(pass, cascade) {
      pass.setPipeline(shadowPipeline); pass.setBindGroup(0, g0s[cascade]); pass.setBindGroup(1, g1);
      pass.setVertexBuffer(0, vbuf); pass.setIndexBuffer(ibuf, "uint32");
      // Fine cascades do not reach the outer rings. (Every cascade keeps the inner ones: they hold the casters.)
      pass.drawIndexed(FULL_N, 1); pass.drawIndexed(RING_N, [5, 7, 9, 10][cascade] - 1, FULL_N, 0, 1);
    },
  };
}
