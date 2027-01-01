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
import { makeGroundAt, CLIP_S0 } from "./ground-at.js";
import { terrainMaps } from "./terrain-maps.js";
import { EARTH_R } from "./data/frame.js";
import { shader, tex, fullscreenPipeline } from "./gpu.js";
import { FRAME_WGSL } from "./shaders/common.js";
import { MAT, CITY_L } from "./lighting.js";
import { createTileCache, createPageTable, webpSource, wantedTiles } from "./world/ground-tiles.js";
import { GRAIN_WGSL, SLOPE_RANGE } from "./world/ground-detail.js";
import { clipGrid, drawGrid, groundFootprint } from "./clip-grid.js";
import { FIT } from "./fit.js";
import { GEO_BLEND, GLOBE_UNIFORM_FIELDS, farHeightWGSL, GEO_WGSL, FAR_FRAG_WGSL, createFarField } from "./globe.js";

// 12 levels: the last ring (4,096 m posts) reaches 524 km, past the horizon from 45,000 ft (globe.js).
export const CLIP_N = 128, CLIP_LEVELS = 12;
export { CLIP_S0 };
export const FAR_SHADOW = 2048;

// The far maps and sky visibility share an 8 × 8 tiling. Adjacent tiles
// in a row can share one scissor and one attachment load/store. The shader
// uses full-map coordinates, so this preserves the exact samples and order.
export function drawMapStrip(device, view, pipeline, group, size, tile, count, clear, timestampWrites) {
  const enc = device.createCommandEncoder(), per = size / 8;
  const pass = enc.beginRenderPass({
    colorAttachments: [{ view, loadOp: clear ? "clear" : "load", clearValue: [1, 1, 1, 0], storeOp: "store" }],
    timestampWrites,
  });
  pass.setPipeline(pipeline);
  pass.setBindGroup(0, group);
  pass.setScissorRect(tile % 8 * per, Math.floor(tile / 8) * per, count * per, per);
  pass.draw(3);
  pass.end();
  device.queue.submit([enc.finish()]);
  return tile + count;
}

/**
 * `slide(texture, from, to)`: a map over the region (x0, z0, 1/width, 1/depth in W) redrawn for where the region is now, what lies past the old one's edge as the edge
 * was. For what takes many frames to work out again and should not go missing meanwhile.
 */
async function createSlide(gpu) {
  const { device } = gpu, pipes = new Map(), ub = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const lin = device.createSampler({ minFilter: "linear", magFilter: "linear" });
  const code = "@group(0) @binding(0) var<uniform> m: vec4f; @group(0) @binding(1) var t: texture_2d<f32>; @group(0) @binding(2) var s: sampler;\n" +
    "@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f { return vec4f(f32(i & 1u) * 4.0 - 1.0, f32(i >> 1u) * 4.0 - 1.0, 0.0, 1.0); }\n" +
    "@fragment fn fs(@builtin(position) p: vec4f) -> @location(0) vec4f { return textureSampleLevel(t, s, p.xy / vec2f(textureDimensions(t)) * m.zw + m.xy, 0.0); }";
  const module = device.createShaderModule({ label: "slide", code });
  return (texture, from, to) => {
    const { format, width, height } = texture;
    if (!pipes.has(format)) pipes.set(format, device.createRenderPipeline({ label: "slide", layout: "auto", vertex: { module, entryPoint: "vs" }, fragment: { module, entryPoint: "fs", targets: [{ format }] }, primitive: { topology: "triangle-list" } }));
    const pipe = pipes.get(format), copy = device.createTexture({ label: "slide", format, size: [width, height], usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
    device.queue.writeBuffer(ub, 0, new Float32Array([(to[0] - from[0]) * from[2], (to[1] - from[1]) * from[3], from[2] / to[2], from[3] / to[3]]));
    const enc = device.createCommandEncoder({ label: "slide" });
    enc.copyTextureToTexture({ texture }, { texture: copy }, [width, height]);
    const pass = enc.beginRenderPass({ colorAttachments: [{ view: texture.createView(), loadOp: "load", storeOp: "store" }] });
    pass.setPipeline(pipe); pass.setBindGroup(0, device.createBindGroup({ layout: pipe.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: ub } }, { binding: 1, resource: copy.createView() }, { binding: 2, resource: lin }] }));
    pass.draw(3); pass.end(); device.queue.submit([enc.finish()]); copy.destroy();
  };
}

export const MAX_MATERIALS = 24;

export const GBUF_WGSL = /* wgsl */`
struct GOut { @location(0) albedo: vec4f, @location(1) normal: vec4f, @location(2) mat: vec4f, @location(3) motion: vec4f }
fn motionOf(cur: vec4f, prev: vec4f) -> vec2f { return (cur.xy / cur.w - prev.xy / prev.w) * vec2f(0.5, -0.5); }
`;

export const TERRAIN_UNIFORM_WGSL = /* wgsl */`
struct Terrain {
  region: vec4f,      // heights: x0, z0 of sample (0,0), 1/dx, 1/dz
  fine: vec4f,
  park: vec4f,        // parking lots' cell index (world/parking.js): x0, z0 of cell (0,0), 1 / cell size, 1 if attached
  canopy: vec4f,
  park2: vec4f,       // the index's cols, rows; (this slot was the retired water mask's grid)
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
  photo0: vec4f,      // the photograph's haze (linear rgb), saturation (data/world.js photoMatch)
  photo1: vec4f,      // its gain to albedo, rgb; how far dry ground goes to dry grass's hue
  farGain: vec4f,     // far colour gain rgb; a = albedo scale of the material table's measured colours
  rinv: vec4f,        // 1 / region width, 1 / region depth, detail tile size (texels), cracks layer
  clip: array<vec4f, 12>,   // level centre x, z, spacing, 0
${GLOBE_UNIFORM_FIELDS}
  city: vec4f,        // a city's street-level sky (world.json citysky): x0, z0 of sample (0,0), 1/dx, 1/dz; all 0: no city here
  city2: vec4f,       // how lit its streets are, 0..1; the lamps' strength; -, -
}`;

/**
 * A wood in the photograph. The print is pale over trees (mean 0.083, 0.108, 0.071 linear over the woods round Elmsford, where measured
 * leaves reflect 0.046, 0.072, 0.031 and a canopy, which shades itself, about two thirds of that), so a fifth of its light is taken as haze.
 * woodOpen: how plainly the photograph shows something else than crowns (woods are under 0.085 in three places of four, lawns, roads and roofs
 * over 0.13). The ground under the trees, the far canopy (veg/canopy.js) and each tree's own tone (veg/shaders.js) all read these.
 */
export const WOOD_WGSL = /* wgsl */`
const WOOD_MEAN: f32 = 0.049;   // luma(woodLook) of those woods
fn woodLook(p: vec3f) -> vec3f { return max(p - vec3f(0.021, 0.019, 0.021), vec3f(0.006, 0.009, 0.004)) * 0.88; }
fn woodOpen(p: vec3f) -> f32 { return smoothstep(0.105, 0.150, luma(p)); }
/** Its lightness and warmth about the mean, 0.5 each there: what a single tree takes of it (veg/shaders.js crownTint). */
fn woodTone(p: vec3f) -> vec2f { let w = woodLook(p); return clamp(vec2f(log2(max(luma(w), 1e-4) / WOOD_MEAN) * 0.45 + 0.5, (w.r / max(w.g, 1e-4) - 0.68) * 1.6 + 0.5), vec2f(0.0), vec2f(1.0)); }
/** The same wood without its leaves: grey-brown twigs over litter, lighter and darker where the crowns were. CHOSEN. */
fn woodBare(p: vec3f) -> vec3f { return vec3f(0.080, 0.070, 0.061) * mix(1.0, clamp(luma(woodLook(p)) / WOOD_MEAN, 0.4, 1.9), 0.6); }
`;

/**
 * The photograph's pyramid for another pass (a city's roofs: bake/nyc_ground.py holds them at their true place). `group`: the bind group the
 * pass gives it (terrain.photo.layout / .group). roofPhoto(xz, dpdx(xz), dpdy(xz)): linear albedo, a = 1 where there is a photograph.
 */
export const PHOTO_WGSL = (group) => /* wgsl */`
struct PhotoU { bounds: vec4f, vt: vec4f, vt2: vec4f, match0: vec4f, match1: vec4f, page: vec4f }
@group(${group}) @binding(0) var<uniform> PH: PhotoU;
@group(${group}) @binding(1) var photoPageT: texture_2d<u32>;
@group(${group}) @binding(2) var photoT: texture_2d_array<f32>;
@group(${group}) @binding(3) var photoS: sampler;
fn roofPhoto(xz: vec2f, gx: vec2f, gy: vec2f) -> vec4f {
  let uvR = (xz - PH.bounds.xy) * PH.bounds.zw;
  if (PH.vt2.w < 0.5 || any(uvR < vec2f(0.0)) || any(uvR > vec2f(0.999999))) { return vec4f(0.0); }
  // The footprint's minor axis, as the terrain takes it.
  let a = dot(gx, gx); let b = dot(gx, gy); let c = dot(gy, gy); let m = 0.5 * (a + c); let q = sqrt(max(0.25 * (a - c) * (a - c) + b * b, 0.0));
  let fp = sqrt(max(m - q, max(1e-6, (m + q) / 64.0)));
  let pm = i32(PH.page.x); let k = clamp(i32(clamp(ceil(log2(PH.vt2.z / fp)), 0.0, PH.vt.w)), 0, pm); let n = 1 << u32(k);
  let e = textureLoad(photoPageT, min(vec2i(uvR * f32(n)), vec2i(n - 1)), pm - k).r;
  let layer = i32(e & 1023u) - 1; if (layer < 0) { return vec4f(0.0); }
  let ts = f32(1u << ((e >> 10u) & 15u)); let f = fract(uvR * ts); let s = PH.bounds.zw * ts * PH.vt.xy * PH.vt2.xy;
  var dx = gx * s; var dy = gy * s;
  let ldx = length(dx / PH.vt2.xy); let ldy = length(dy / PH.vt2.xy); let big = max(ldx, ldy); let lim = max(min(ldx, ldy), 1.0) * 6.0;
  if (big > lim) { let r = lim / big; if (ldx > ldy) { dx *= r; } else { dy *= r; } }
  var o = textureSampleGrad(photoT, photoS, (PH.vt.z + f * PH.vt.xy) * PH.vt2.xy, layer, dx, dy).rgb;
  o = max(o - PH.match0.rgb, vec3f(0.0)) * PH.match1.rgb; let l = dot(o, vec3f(0.2126, 0.7152, 0.0722));
  return vec4f(max(mix(vec3f(l), o, PH.match0.w), vec3f(0.0)), 1.0);
}
`;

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
fn bareHeightAtSpacing(xz: vec2f, logSpacing: f32) -> f32 {
  let hFar = farH(xz, logSpacing);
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
fn bareH(xz: vec2f) -> f32 {
  // The drawn terrain samples the far field at the clipmap spacing about xz.
  return bareHeightAtSpacing(xz, farLog2Spacing(xz));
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
/** Box-filtered coverage of [lo, hi] over the pixel's interval [x - h, x + h]. */
fn boxF(x: f32, lo: f32, hi: f32, h: f32) -> f32 { return sat((min(x + h, hi) - max(x - h, lo)) / max(2.0 * h, 1e-5)); }
/** Box-filtered coverage of the periodic bands [k P - w / 2, k P + w / 2] over [x - h, x + h], exact at any footprint
 *  (the primitive of the band train, x' = x + w / 2: floor(x' / P) w + min(fract(x' / P) P, w)), so lines fade to
 *  their mean coverage w / P instead of aliasing (the filtered-grid integral, Quilez, "filterable procedurals"). */
fn bandsF(x: f32, P: f32, w: f32, h: f32) -> f32 {
  let a = (x + 0.5 * w - h) / P; let b = (x + 0.5 * w + h) / P;
  return sat(((floor(b) - floor(a)) * w + min(fract(b) * P, w) - min(fract(a) * P, w)) / max(2.0 * h, 1e-5));
}
fn segD(p: vec2f, a: vec2f, b: vec2f) -> f32 { let pa = p - a; let ba = b - a; return length(pa - ba * sat(dot(pa, ba) / dot(ba, ba))); }
/** The International Symbol of Accessibility as a distance (m) in a 1 m frame, y toward the stall's back. */
fn isaD(q: vec2f) -> f32 {
  var d = length(q - vec2f(0.07, 0.36)) - 0.075;
  d = min(d, segD(q, vec2f(0.04, 0.25), vec2f(0.0, 0.0)) - 0.045);
  d = min(d, segD(q, vec2f(0.02, 0.15), vec2f(0.2, 0.15)) - 0.035);
  d = min(d, segD(q, vec2f(0.0, 0.0), vec2f(0.21, 0.0)) - 0.04);
  d = min(d, segD(q, vec2f(0.21, 0.0), vec2f(0.3, -0.24)) - 0.04);
  let wc = q - vec2f(-0.02, -0.1); let ring = abs(length(wc) - 0.22) - 0.035;
  d = min(d, select(ring, 1.0, wc.x > 0.05 && wc.y > 0.0));
  return d;
}
struct Paint { cov: f32, rgb: vec3f, oil: f32 }
const PARK_DEPTH: f32 = 5.5;
const PARK_AISLE: f32 = 7.0;
const PARK_MOD: f32 = 18.0;
fn parkCell(at: vec2i, i: f32, r: f32, nA: f32, nR: f32) -> vec4f {
  if (i < 0.0 || r < 0.0 || i >= nA || r >= nR) { return vec4f(0.0); }
  return textureLoad(parkCellT, at + vec2i(i32(i), i32(r)), 0);
}
/**
 * Painted parking stalls (world/parking.js, bake/world_parking.py): 90-degree stalls in double-loaded rows, 10 cm lines,
 * accessible stalls with the symbol and a hatched access aisle, worn paint, oil drips. Every line is box-filtered by the
 * pixel's footprint along the lot's two axes, so nothing shimmers; beyond a 3 m footprint the paint (a few per cent of
 * the lot) is left to the photograph.
 */
fn parking(xz: vec2f, gx: vec2f, gy: vec2f, fp: f32) -> Paint {
  var o: Paint; o.cov = 0.0; o.rgb = vec3f(0.0); o.oil = 0.0;
  if (T.park.w < 0.5 || fp > 3.0) { return o; }
  let ci = vec2i(floor((xz - T.park.xy) * T.park.z));
  if (ci.x < 0 || ci.y < 0 || ci.x >= i32(T.park2.x) || ci.y >= i32(T.park2.y)) { return o; }
  let ids = textureLoad(parkIdxT, ci, 0).r;
  for (var k = 0u; k < 2u; k++) {
    let id = (ids >> (16u * k)) & 0xFFFFu;
    if (id == 0u) { continue; }
    let base = vec2i(i32(((id - 1u) % 1024u) * 4u), i32((id - 1u) / 1024u));
    let L0 = textureLoad(parkLotT, base, 0); let L1 = textureLoad(parkLotT, base + vec2i(1, 0), 0); let L2 = textureLoad(parkLotT, base + vec2i(2, 0), 0);
    let d = xz - L0.xy; let eu = L0.zw; let ev = L1.xy; let P = L1.z; let nA = L1.w; let nR = L2.z;
    let u = dot(d, eu); let v = dot(d, ev);
    if (u < -0.5 || v < -0.5 || u > nA * P + 0.5 || v > ceil(nR * 0.5) * PARK_MOD + 0.5) { continue; }
    // The pixel's half footprint along each axis of the lot.
    let hu = max(0.5 * (abs(dot(gx, eu)) + abs(dot(gy, eu))), 1e-4); let hv = max(0.5 * (abs(dot(gx, ev)) + abs(dot(gy, ev))), 1e-4);
    let m = floor(v / PARK_MOD); let vv = v - m * PARK_MOD;
    let back = vv < PARK_DEPTH + 0.5 * PARK_AISLE;
    let r = select(2.0 * m + 1.0, 2.0 * m, back); let s = select(PARK_MOD - vv, vv, back);   // s: metres from the stall's back
    let at = vec2i(i32(L2.x), i32(L2.y));
    let i = floor(u / P); let bi = round(u / P);
    let here = parkCell(at, i, r, nA, nR); let cl = parkCell(at, bi - 1.0, r, nA, nR); let cr = parkCell(at, bi, r, nA, nR);
    let tH = u32(here.r * 255.0 + 0.5); let tl = u32(cl.r * 255.0 + 0.5); let tr = u32(cr.r * 255.0 + 0.5);
    let flags = u32(L2.w + 0.5); let yellow = (flags & 1u) != 0u; let hairpin = (flags & 2u) != 0u;
    // Side lines: where either stall beside the line is painted; a hairpin pair 0.45 m apart on some lots.
    let w = 0.10;
    var side = select(bandsF(u, P, w, hu), sat(bandsF(u - 0.22, P, w, hu) + bandsF(u + 0.22, P, w, hu)), hairpin);
    side *= boxF(s, 0.0, PARK_DEPTH, hv) * select(0.0, 1.0, tl > 0u || tr > 0u);
    // The stall's own paint wear (G) and where it is worn: the front ends, where wheels cross every day.
    let wl = select(select(cr.g, cl.g, tr == 0u), 0.5 * (cl.g + cr.g), tl > 0u && tr > 0u);
    var wear = sat(wl + 0.45 * smoothstep(PARK_DEPTH - 1.4, PARK_DEPTH, s) - 0.1);
    var cov = side;
    var rgb = select(vec3f(0.62, 0.62, 0.60), vec3f(0.55, 0.40, 0.06), yellow);
    var blue = 0.0;
    if (tH == 2u) {
      // Accessible stall: the symbol, white on a blue square, 1.1 m, near the stall's front (readable from the aisle).
      let q = vec2f(u - (i + 0.5) * P, (PARK_DEPTH - 1.5) - s);
      let fw = max(hu, hv);
      let sq = 1.0 - smoothstep(-fw, fw, max(abs(q.x), abs(q.y)) - 0.55);
      let fig = 1.0 - smoothstep(-fw, fw, isaD(q / 0.95));
      blue = sq * (1.0 - fig); cov = max(cov, sq * fig);
      wear *= 0.6;
    } else if (tH == 3u) {
      // Access aisle: 45-degree hatching inside an outline, 0.6 m apart.
      let x = (u - i * P) + s;
      let inside = boxF(u - i * P, 0.25, P - 0.25, hu) * boxF(s, 0.3, PARK_DEPTH - 0.3, hv);
      cov = max(cov, bandsF(x * 0.7071, 0.6, 0.1, max(hu, hv) * 0.7071) * inside);
    }
    // Paint breaks up where aggregate tops wear through it: fine noise near, its mean far.
    let near = sat(1.6 - max(hu, hv) / 0.04);
    let grain = mix(0.82, smoothstep(0.2, 0.7, vnoise(xz * 23.0) * 0.6 + vnoise(xz * 61.0) * 0.4 + 0.15), near);
    let patchy = 0.75 + 0.5 * vnoise(xz * 0.9 + 3.0);
    let keep = sat((1.0 - wear * 0.65) * patchy) * grain;
    o.cov = max(o.cov, cov * keep);
    o.rgb = rgb;
    if (blue > 0.0) { o.cov = max(o.cov, blue * keep); o.rgb = mix(rgb, vec3f(0.02, 0.08, 0.30), blue); }
    // Oil: a drip under where engines stand (nose-in, about 1.6 m from the back line), an amount per stall (B).
    if (tH == 1u || tH == 2u) {
      let q = vec2f((u - (i + 0.5) * P) / 0.55, (s - 1.7) / 0.8);
      let rad = length(q) + 0.35 * (vnoise(xz * 3.1) - 0.5);
      // Not every stall has a leaker: B over a third; and at range a stain is a faint tone, not a dot pattern.
      let amt = sat((here.b - 0.35) * 1.6) * mix(0.35, 1.0, sat(1.5 - max(hu, hv) / 0.08));
      o.oil = max(o.oil, amt * (1.0 - smoothstep(0.3, 1.0, rad)) * (0.5 + 0.5 * vnoise(xz * 7.0)));
    }
  }
  return o;
}
/** The paving's axes at xz: the first lot of the parking index's cell (row direction, a seed, 1 + id) or the world's. */
fn lotFrame(xz: vec2f) -> vec4f {
  if (T.park.w < 0.5) { return vec4f(1.0, 0.0, 0.0, 0.0); }
  let ci = vec2i(floor((xz - T.park.xy) * T.park.z));
  if (ci.x < 0 || ci.y < 0 || ci.x >= i32(T.park2.x) || ci.y >= i32(T.park2.y)) { return vec4f(1.0, 0.0, 0.0, 0.0); }
  let id = textureLoad(parkIdxT, ci, 0).r & 0xFFFFu;
  if (id == 0u) { return vec4f(1.0, 0.0, 0.0, 0.0); }
  let L0 = textureLoad(parkLotT, vec2i(i32(((id - 1u) % 1024u) * 4u), i32((id - 1u) / 1024u)), 0);
  return vec4f(L0.zw, fract(f32(id) * 0.618), f32(id));
}
/** Low, metre-scale undulation of any ground (m): where puddles gather. */
fn undulation(xz: vec2f) -> f32 { return fbm(xz / 3.3) * 0.030 + vnoise(xz / 0.61 + 7.0) * 0.006; }
`;

const TERRAIN_WGSL = FRAME_WGSL + GRAIN_WGSL + GBUF_WGSL + TERRAIN_UNIFORM_WGSL + /* wgsl */`
@group(0) @binding(0) var<uniform> F: Frame;
fn shellClear(xz: vec2f) -> f32 { return select(1.0, smoothstep(F.craft.z * 0.45, F.craft.z, distance(xz, F.craft.xy)), F.craft.z > 0.0); }
` + HEIGHT_BINDINGS + HEIGHT_WGSL + GEO_WGSL + /* wgsl */`
@group(2) @binding(0) var derRegionT: texture_2d<f32>;
@group(2) @binding(1) var derFineT: texture_2d<f32>;
@group(2) @binding(2) var derFarT: texture_2d_array<f32>;
@group(2) @binding(3) var derShellT: texture_2d<f32>;
@group(2) @binding(4) var citySkyT: texture_2d<f32>;   // the share of the sky a point of a city's streets sees (bake/nyc_ground.py citysky), and its street light / 51 lux
@group(2) @binding(5) var farColorT: texture_2d_array<f32>;
@group(2) @binding(6) var pageT: texture_2d<u32>;
@group(2) @binding(7) var imgA: texture_2d_array<f32>;
@group(2) @binding(8) var matA: texture_2d_array<f32>;
@group(2) @binding(9) var detA: texture_2d_array<f32>;
@group(2) @binding(10) var aniso: sampler;
@group(2) @binding(11) var rep: sampler;
@group(2) @binding(13) var detailT: texture_2d<f32>;   // the far field's detail (globe.js)
@group(2) @binding(14) var wrapS: sampler;
@group(2) @binding(15) var parkIdxT: texture_2d<u32>;   // world/parking.js: two lot ids (16 bits each) per cell
@group(2) @binding(16) var parkLotT: texture_2d<f32>;   // four texels a lot
@group(2) @binding(17) var parkCellT: texture_2d<f32>;  // the stall atlas
` + WOOD_WGSL + FAR_FRAG_WGSL + /* wgsl */`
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
  if (wA < 1.0 || T.vt2.w < 0.5) {      // (all of a place that has no photograph: data/made.js)
    farS = farSurface(xz, gx, gy, i.h);
    // Round a city the far field is suburb to the horizon, which a colour a pixel of 500 m draws as bands of sand: roofs and the trees between them, as fine as the pixel
    // can hold, about that colour's own lightness and greyer. CHOSEN against the photographs' far fields (tools/city).
    if (T.city.z != 0.0) {
      let ga = max(length(gx), 1e-3); let gb = max(length(gy), 1e-3); let fp = pow(min(ga, gb), 0.7) * pow(max(ga, gb), 0.3); var m = 0.0; var s = 45.0;
      for (var k = 0; k < 5; k++) { m += (1.0 - smoothstep(0.35, 1.3, fp / s)) * (vnoise(xz / s + f32(k) * 17.3) - 0.5); s *= 2.4; }
      let l = luma(farS.albedo); let town = mix(vec3f(l), farS.albedo, 0.15) * mix(vec3f(0.29, 0.275, 0.26), vec3f(0.23, 0.24, 0.265), smoothstep(9000.0, 22000.0, length(xz - F.camPos.xz)));
      // What stands up in a suburb breaks its colour into grains as wide as they are high, however low the eye: a noise in the eye's own angles, three pixels a grain.
      let rel = vec3f(xz.x, i.h, xz.y) - F.camPos.xyz; let run = max(length(rel.xz), 1.0); let grain = exp2(ceil(log2(F.proj.y * 6.0 / F.res.y)));
      let eyeAt = vec2f(atan2(rel.x, rel.z), atan2(rel.y, run)) / grain; let near = smoothstep(0.2, 0.05, -rel.y / run);
      let g1 = vnoise(eyeAt * vec2f(1.0, 1.5) + 400.0) - 0.5; let g2 = vnoise(eyeAt * vec2f(0.7, 0.9) + 900.0) - 0.5;
      m = mix(m, 0.12 * m + 0.85 * g1 + 0.45 * g2, near) + 0.3 * near * smoothstep(0.26, 0.45, g1);
      farS.albedo = mix(town * exp2(1.7 * m) * mix(vec3f(0.92, 1.0, 0.95), vec3f(1.02, 1.0, 1.02), smoothstep(-0.35, 0.35, m)), min(farS.albedo, vec3f(0.07, 0.08, 0.09)), farS.water);
    } else {
      // The same of wooded country: inside the region the trees stand up and shade each other and themselves, so a wood is about a third as light as its
      // colour (the drawn woods against this ground at their border, 2,600 ft, June: 0.38); beyond, the flat colour drew a band of
      // bright tan or olive to the horizon with a hard edge. Dark, as Blue Marble is over the
      // Northeast (0.09 to 0.15 in December, less in June) and is not over desert (0.25 and more) or snow, it is taken for woods, broken by the
      // clearings, fields and towns of a mixed country. CHOSEN.
      // (In the dormant season the gain that brings June's colour to the photograph's leaves a wood at up to twice as light, and all of the country past the
      // region passed for open ground: a level band of sand under the horizon.)
      let l = luma(farS.albedo); let wood = (1.0 - smoothstep(mix(0.15, 0.45, T.seas.y), mix(0.21, 0.60, T.seas.y), l)) * (1.0 - farS.water) * (1.0 - farS.near);
      if (wood > 0.0) {
        let ga = max(length(gx), 1e-3); let gb = max(length(gy), 1e-3); let fp = pow(min(ga, gb), 0.7) * pow(max(ga, gb), 0.3); var m = 0.0; var s = 60.0;
        for (var k = 0; k < 5; k++) { m += (1.0 - smoothstep(0.35, 1.3, fp / s)) * (vnoise(xz / s + f32(k) * 17.3) - 0.5); s *= 2.7; }
        let open = smoothstep(0.30, 0.62, m);
        let trees = mix(farS.albedo * min(1.0, 0.21 / max(l, 1e-3)), vec3f(min(l, 0.21)) * mix(vec3f(0.62, 1.08, 1.05), vec3f(0.98, 1.00, 1.02), T.seas.y), 0.75) * 0.33 * exp2(0.9 * m);
        farS.albedo = mix(farS.albedo, mix(trees, mix(farS.albedo, vec3f(l), 0.35 * T.seas.y) * mix(0.9, 0.62, T.seas.y), open), wood);
      }
    }
  }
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
  var albedo = max(ph.rgb - T.photo0.rgb, vec3f(0.0)) * T.photo1.rgb;
  albedo = max(mix(vec3f(luma(albedo)), albedo, T.photo0.w), vec3f(0.0));
  if (T.photo1.w > 0.0) {
    // Bare and dry ground, which such a print shows pink: part of the way to dry grass's hue. What is green or grey stays.
    let hi = max(albedo.r, max(albedo.g, albedo.b)); let lo = min(albedo.r, min(albedo.g, albedo.b));
    let earth = smoothstep(0.14, 0.28, (hi - lo) / max(hi, 1e-3)) * (1.0 - smoothstep(-0.12, 0.02, (albedo.g - albedo.r) / max(hi, 1e-3)));
    albedo = mix(albedo, vec3f(1.115, 0.984, 0.525) * luma(albedo), earth * T.photo1.w);
  }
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
  let seen = max(havePhoto, farS.near);      // the near ground's satellite picture (globe.js) says as well as the photograph what is green and what is paved
  albedo = mix(farC, albedo, havePhoto);
  // A made square's roads (data/road-map.js), in the place of the water's field: old asphalt, lighter than new.
  var road = 0.0;
  if (T.wfield2.y < -0.5) {
    road = textureSampleGrad(wfieldT, aniso, ((xz - T.wfield.xy) * T.wfield.zw + 0.5) / T.wfield2.x, gx * T.wfield.zw / T.wfield2.x, gy * T.wfield.zw / T.wfield2.x).r * wR;
    albedo = mix(albedo, vec3f(0.135, 0.132, 0.126) * (0.9 + 0.2 * vnoise(xz / 23.0)), road);
  }

  // Open water is world/water.js's (its own pass over the lit HDR, the bed carved here from its field); the terrain's
  // own flat water (NHD mask, MAT.water) was retired 2026-12-12. Without world/ (?world=0) lakes show their bed.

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
    fol = smoothstep(0.35, 0.75, cover) * (1.0 - inWater) * (1.0 - road);
    if (T.city.z != 0.0) { fol = 0.0; }          // (a city's photograph already shows the ground under its trees)
    let woods = albedo;
    fol *= 1.0 - woodOpen(woods) * havePhoto;    // the canopy grid's cells are 15 m: a road or a lawn between the trees is the photograph's
    var lit = vec3f(0.085, 0.060, 0.038) * (0.7 + 0.6 * vnoise(xz * 0.9)) * (0.8 + 0.4 * vnoise(xz * 0.13));
    // From the air what shows between the crowns is more crowns, lower and in shade, not a floor in the sun: the photograph's own wood, whole
    // where single trees are no longer drawn and dark between them where they are.
    let deep = smoothstep(150.0, 700.0, dist) * havePhoto; let single = mix(0.42, 1.0, smoothstep(1500.0, 3200.0, dist));
    lit = mix(lit, mix(woodLook(woods), woodBare(woods), max(T.seas.y, T.seas.z)) * single, deep);
    // (veg/edge.js: the forest thins out across the photograph's hand-off to the far field, wC; so does its floor.)
    albedo = mix(albedo, lit, fol * mix(0.9, 1.0, deep) * wC);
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
  let ground = 1.0 - fol;
  if (ground > 0.0) {
    var a = cov.a; var b = cov.b; var wb = cov.wb;
    // How much of the ground's look follows the season: all of a mapped material's, else what the photograph shows green.
    var alive = 1.0;
    if (cov.has < 0.5) {
      // No map here (or no bake at all): meadow where the photograph is green, pavement where it has next to no colour of
      // its own, dry grass and soil otherwise; beyond the region, by relief.
      let green = sat((albedo.g - max(albedo.r, albedo.b)) * 14.0 + 0.35 * (1.0 - seen));
      let hi = max(albedo.r, max(albedo.g, albedo.b)); let grey = 1.0 - smoothstep(0.14, 0.28, (hi - min(albedo.r, min(albedo.g, albedo.b))) / max(hi, 1e-3));
      let paved = grey * smoothstep(0.045, 0.08, hi) * seen;
      a = select(3u, 2u, green > 0.4); b = select(5u, select(8u, 9u, hi > 0.14), paved > 0.3); wb = select(0.35 * (1.0 - green), paved, paved > 0.3);
      if (seen <= 0.0) { a = 2u; b = 0u; wb = 1.0 - green; }
      alive = green;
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
    let under = select(0.0, sward * (1.0 - smoothstep(GRASS_FAR * 0.35, GRASS_FAR, dist)) * (1.0 - inWater), GRASS_REACH > 0.0);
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
    if (cov.has < 0.5) { trust = 1.0 - hidden * havePhoto; }
    var base = mix(own * (0.8 + 0.4 * fbm(xz / 4.1)), albedo, trust);
    // Season: the photograph is high summer. Living cover re-greens (spring, autumn rain), goes dormant (winter).
    // (The floor of a wood is litter in shade, no sward: greened or gone to straw with the lawns, it showed pale between the bare crowns.)
    let live = row2.y * (1.0 - inWater) * alive * ground;
    if (live > 0.0) {
      let green = ra.c0.rgb * (luma(base) / max(luma(ra.c0.rgb), 1e-3));
      base = mix(base, green, live * T.seas.x * 0.65);
      base = mix(base, row3.rgb * (0.7 + 0.6 * luma(base) / max(luma(own), 1e-3) * 0.5), live * T.seas.y);
      // Mowing stripes on mown turf: the lay of the grass alternates with each pass of the mower (the direction per field).
      if ((a == 1u || a == 3u) && !high) {
        let cell = floor(xz / 96.0); let ang = hash21(cell) * 3.14159;
        let stripe = sin(dot(xz, vec2f(cos(ang), sin(ang))) * (6.2832 / 3.4));
        let edge = min(min(fract(xz.x / 96.0), 1.0 - fract(xz.x / 96.0)), min(fract(xz.y / 96.0), 1.0 - fract(xz.y / 96.0)));
        base *= 1.0 + 0.075 * smoothstep(-0.3, 0.3, stripe / max(fpMax * 1.2, 0.3)) * (1.0 - w) * smoothstep(0.0, 0.08, edge) * sat(2.0 - fpMax * 0.5) * select(0.6, 1.0, a == 1u);
      }
    }
    // Living cover between the photograph's 0.6 m and the detail tile's metre: clumps (2 m) and the wetter and drier
    // patches of a field (10-30 m), darker and greener or paler and yellower together, as a sward is from 100 ft. Faded
    // in as the pixel shrinks below a metre (beyond, the photograph carries it). (Round m01 final: an even green felt.)
    // (Turf the map calls soil or gravel, as it does along an airfield's edges, is known by the photograph's own hue: green over blue, and as green as red.)
    let turfy = seen * (1.0 - inWater) * smoothstep(0.15, 0.28, 1.0 - albedo.b / max(albedo.g, 1e-3)) * smoothstep(0.90, 0.99, albedo.g / max(albedo.r, 1e-3));
    let sod = max(smoothstep(0.0, 0.3, live), turfy);
    if (sod > 0.0) {
      // The patches are wide enough to be seen at a slant long after a pixel is longer than a metre; what is finer than the pixel is the grain's
      // (ground-detail.js viewGrain): tufts a hand wide and clumps two feet wide, as streaks no longer than the pixel is.
      // (All of it on any sward: an airfield's infield is mapped dry grass over soil, a third alive, and was a flat wash.)
      let fM = sod * (1.0 - smoothstep(1.2, 4.0, fpMin));
      if (fM > 0.0) {
        let n2 = (fbm(xz / 13.0 + 7.7) - 0.47) * (1.0 - smoothstep(4.0, 12.0, fpMax)); let n3 = (fbm(xz / 43.0 + 1.9) - 0.47) * (1.0 - smoothstep(12.0, 40.0, fpMax)) + 0.4 * (vnoise(xz / 118.0 + 5.3) - 0.5) * (1.0 - smoothstep(40.0, 120.0, fpMax));
        let rel = xz - F.camPos.xz;
        let t1 = viewGrain(xz, rel, 0.80 * gx, 0.80 * gy, 0.05); let t2 = viewGrain(xz + 311.0, rel, gx, gy, 0.6);
        let tuft = mix(0.26, 0.38, T.seas.y) * pow(t1.y, -0.17) * t1.x * (1.0 - under); let clump = 0.12 * pow(t2.y, -0.10) * t2.x * (1.0 - smoothstep(0.8, 2.5, fpMax));     // (a pixel longer than a clump: its cells would be dashes, six pixels wide and one high)
        let dry = n2 * 0.9 + n3 * 1.1 + 0.45 * clump + 0.2 * tuft;
        // Where the sward is thin or the ground drains it is straw, in the hollows and where it was fed it is dark and green: more so out of season,
        // when only part of it is dormant (cool-season turf: fescue stays a dull green, crabgrass and bent go to straw).
        let l = luma(base); let far1 = mix(1.0, 1.6, T.seas.y);
        let straw = l * vec3f(1.27, 1.00, 0.55) * 1.08; let lush = l * mix(vec3f(0.70, 1.12, 0.42), vec3f(0.84, 1.06, 0.55), T.seas.y) * 0.80;
        base = mix(base, straw, fM * sat(0.50 * T.seas.y + smoothstep(0.02, 0.26, dry) * 0.40 * far1));
        base = mix(base, lush, fM * sat(smoothstep(-0.02, -0.26, dry) * 0.50 * far1));
        // In leaf the sward is deep: seen at a slant its shaded sides show, darker and greener than the photograph's straight look down.
        base = mix(base, luma(base) * vec3f(0.80, 1.08, 0.46) * 0.72, 0.60 * fM * (1.0 - T.seas.y));
        base *= exp2(1.2 * fM * (0.30 * dry + tuft + clump));
      }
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
      let lower = base * vec3f(0.92, 0.94, 0.8) * (0.7 + 0.6 * m3);
      let cosV = sat((F.camPos.y - i.h) / max(dist, 0.1));
      let gap = exp(-2.0 / max(cosV, 0.03)) * mix(1.6, 1.0, green);
      // (m1, two octaves of value noise, is far from uniform: under 0.25 it covers a few per cent of the ground.)
      let bed = mix(lower, floorC, smoothstep(-0.04, 0.04, gap * 2.5 + 0.08 - m1));
      base = mix(base, bed, under);
    }
    var r2 = row0.a;
    // Painted parking stalls on lots (world/parking.js), under the cracks and their sealant.
    if (T.park.w > 0.5 && fpMax < 3.0) {
      let pav = select(0.0, 1.0 - w, a == 7u || a == 8u) + select(0.0, w, b == 7u || b == 8u);
      if (pav > 0.2) {
        let pt = parking(xz, gx, gy, fpMax);
        let g = smoothstep(0.2, 0.6, pav) * (1.0 - smoothstep(1.5, 3.0, fpMax));
        base = mix(base, base * 0.62, pt.oil * g); r2 = mix(r2, 0.55, pt.oil * g);
        base = mix(base, pt.rgb * 0.85, pt.cov * g);   // traffic paint, a little dirty
        r2 = mix(r2, 0.7, pt.cov * g); h += 0.0008 * pt.cov;
      }
    }
    // Cracks, sealant and stains on paved ground; slab joints on concrete.
    if (row4.x > 0.01) {
      // The paving's own axes: a lot's (world/parking.js) where there is one, so block cracks, joints and patches run
      // with the paving lanes; the world's elsewhere. The tile (ground-detail.js 'cracks', 9 m) is turned into them.
      let lf = lotFrame(xz);
      let eu = lf.xy; let ev = vec2f(-eu.y, eu.x);
      let q = vec2f(dot(xz, eu), dot(xz, ev)) + vec2f(lf.z, fract(lf.z * 7.31)) * 97.0;
      let qx = vec2f(dot(gx, eu), dot(gx, ev)); let qy = vec2f(dot(gy, eu), dot(gy, ev));
      let cuvk = q / 9.0;
      var ck: vec4f;
      if (high) { ck = textureSampleGrad(detA, rep, cuvk, i32(T.rinv.w), qx / 9.0, qy / 9.0); }
      else {
        let st = floor(cuvk * 0.61); let o = hash22(st);
        let e2 = abs(fract(cuvk * 0.61) - 0.5); let fadeE = smoothstep(0.5, 0.42, max(e2.x, e2.y));
        ck = textureSampleGrad(detA, rep, cuvk + o, i32(T.rinv.w), qx / 9.0, qy / 9.0);
        ck = vec4f(ck.rg * fadeE, ck.b, mix(0.5, ck.a, fadeE));
      }
      // Distress is patchy: a lot has a few cracked bays and long stretches of sound surface, not one network
      // everywhere (round m01 house: an even alligator net across every yard).
      let distress = row4.x * smoothstep(0.42, 0.72, fbm(xz / 29.0 + 4.0) + 0.25 * (row4.x - 0.5));
      // Faded to their mean once a crack is well under a pixel: filtered, the 4 m sealant cells still drew a hexagonal
      // net across the lots from 430 m (round h03 blk218); real lots at that range read as tone, not as a lattice.
      let ckF = 1.0 - smoothstep(0.05, 0.25, fpMax);
      var crack = ck.r * distress * ckF; var seal = ck.g * distress * ckF;
      let hu = max(0.5 * (abs(qx.x) + abs(qy.x)), 1e-4); let hv = max(0.5 * (abs(qx.y) + abs(qy.y)), 1e-4);
      // Saw-cut patches: now and then a 2-7 m rectangle of newer, darker binder in the paving's axes, its joint sealed,
      // newer than the cracks about it (one chance in 14 m square cells, more on older ground).
      let pc = floor(q / 14.0); let ph = hash22(pc + vec2f(lf.z * 17.0, 3.3));
      let psz = vec2f(2.0, 1.6) + hash22(pc + 5.1) * vec2f(5.0, 3.0);
      let plo = pc * 14.0 + 1.0 + hash22(pc + 9.7) * (12.0 - psz);
      let dIn = min(min(q.x - plo.x, plo.x + psz.x - q.x), min(q.y - plo.y, plo.y + psz.y - q.y));
      let hasP = step(ph.x, 0.16 * row4.x);
      let inP = hasP * boxF(dIn, 0.0, 1e4, max(hu, hv));
      crack *= 1.0 - inP;
      seal = max(seal, hasP * boxF(dIn, -0.03, 0.03, max(hu, hv)) * ckF);
      // Lot-scale lines (no tile): the longitudinal joints between paving passes (a paver lays 3.0-3.7 m; here
      // 3.66 m, 12 ft) open in runs and often sealed, and transverse cracks every 6-15 m across the lot. Box-filtered.
      if (lf.w > 0.0 && ckF > 0.0) {
        let lane = floor((q.y + 0.08 * (vnoise(vec2f(q.x * 0.11, 3.0)) - 0.5)) / 3.66);
        let dv = q.y + 0.08 * (vnoise(vec2f(q.x * 0.11, 3.0)) - 0.5) + 0.03 * (vnoise(vec2f(q.x * 0.9, lane)) - 0.5);
        let runJ = smoothstep(0.42, 0.58, vnoise(vec2f(q.x * 0.07, lane * 1.7)));
        let sealedJ = step(0.45, hash21(vec2f(lane, lf.w * 31.0)));
        let openJ = bandsF(dv, 3.66, 0.012, hv) * runJ * (1.0 - sealedJ);
        let bandJ = bandsF(dv, 3.66, 0.065 + 0.02 * vnoise(vec2f(q.x * 2.0, lane)), hv) * runJ * sealedJ;
        let k = floor(q.x / 10.0); let off = 2.0 + 6.0 * hash21(vec2f(k, lf.w * 7.0));
        let du = q.x - (k * 10.0 + off) + 0.25 * (vnoise(vec2f(q.y * 0.3, k)) - 0.5) + 0.02 * (vnoise(vec2f(q.y * 3.0, k)) - 0.5);
        let hasT = step(0.45, hash21(vec2f(k + 0.5, lf.w * 13.0))) * smoothstep(0.3, 0.45, vnoise(vec2f(k * 1.3, q.y * 0.08)));
        let sealedT = step(0.5, hash21(vec2f(k, 7.7 + lf.w)));
        let openT = boxF(du, -0.006, 0.006, hu) * hasT * (1.0 - sealedT);
        let bandT = boxF(du, -0.035, 0.035, hu) * hasT * sealedT;
        let age = row4.x * ckF;
        crack = max(crack, max(openJ, openT) * age * (1.0 - inP)); seal = max(seal, max(bandJ, bandT) * age * (1.0 - inP));
      }
      base *= 1.0 - 0.05 * distress * (1.0 - ckF);
      base = mix(base, base * 0.5, crack);
      // Sealant: black and satin when new, greyer and matt as it weathers (not a mirror for a low sun).
      let sAge = vnoise(q * 0.21 + 5.0);
      base = mix(base, mix(vec3f(0.028), base * 0.6, 0.5 * sAge), seal * 0.8); r2 = mix(r2, mix(0.6, 0.78, sAge), seal);
      base *= 1.0 - 0.22 * ck.b * row4.x;
      // Tone: block to block, and saw-cut patches of newer, darker binder.
      // The block tone fades from +-12 % underfoot to +-4 % past a 20 cm pixel: from 150 m the blocks drew a checker
      // (pk05 e150n). A patch is 25-30 % darker (it was 38 %, and read as black tiles from the air).
      let bt = mix(0.24, 0.08, smoothstep(0.05, 0.2, fpMax));
      base *= (1.0 - 0.5 * bt + bt * ck.a) * mix(1.0, 0.70 + 0.06 * ph.y, inP);
      r2 = mix(r2, r2 * 0.88, inP);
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
    albedo = mix(albedo, base, ground);
    rough = mix(rough, r2, ground);
    bump += ds * ground;
      if (puddle > 0.5) { slope *= 1.0 - puddle; }
  }
  // In a city the ground is lit as the walls about it are (lighting.js MAT.city): by the part of the sky the street leaves open, and by the
  // sunlit walls for the rest. With the sky alone a street in shade came out black and blue.
  // By night the pavement gives back the street lamps' light (setCityLight): RT2.b holds the square root of L / (albedo CITY_L).
  var open = 0.0;
  if (T.city.z != 0.0 && matId == ${MAT.default}.0) {
    let cs = ((xz - T.city.xy) * T.city.zw + 0.5) / vec2f(textureDimensions(citySkyT));
    if (all(cs > vec2f(0.0)) && all(cs < vec2f(1.0))) {
      let c = textureSampleLevel(citySkyT, linC, cs, 0.0).rg; open = c.r; matId = ${MAT.city}.0; let noon = smoothstep(0.55, 0.85, F.sunDir.y); albedo *= mix(mix(vec3f(1.24, 1.13, 0.92), mix(vec3f(1.22, 1.11, 0.93), vec3f(1.05, 1.03, 1.02), noon), smoothstep(0.4, 0.85, open)), vec3f(1.0), inWater);          // (asphalt and dust are warmer than the photograph's shaded streets)
      { let l = luma(albedo); albedo = mix(vec3f(max(albedo.r, l), albedo.g, min(albedo.b, (0.93 + 0.06 * noon) * l)), albedo, max(inWater, smoothstep(1.03, 1.12, albedo.g / max(albedo.r, 1e-4)))); }          // (no paving is blue: that is the sky's light in the shade the photograph was taken with)
      // The ground picture is a metre to the pixel at best: near at hand a lawn or a square has its own patches, worn grass and mended asphalt, open lawns out to 2.5 km (CHOSEN).
      if (dist < 2600.0) { albedo *= 1.0 + (1.0 - inWater) * (smoothstep(2600.0, 1400.0, dist) * smoothstep(0.85, 0.97, open) * (0.45 * (vnoise(xz * 0.28 + 9.0) - 0.5) + 0.3 * (vnoise(xz * 0.1 + 3.0) - 0.5)) + smoothstep(1500.0, 600.0, dist) * (0.5 * (vnoise(xz * 0.9) - 0.5) + 0.3 * (vnoise(xz * 0.28 + 9.0) - 0.5)) + smoothstep(320.0, 90.0, dist) * (0.4 * (vnoise(xz * 3.3 + 21.0) - 0.5) + smoothstep(120.0, 30.0, dist) * 0.4 * (vnoise(xz * 11.0 + 5.0) - 0.5))); }
      // (Far off the houses that hide a street are not drawn: city-streets.js has the same share.)
      let seen = mix(1.0, min(1.0, 0.03 + 1.6 * max(F.camPos.y - i.h, 0.0) / max(dist, 1.0)), smoothstep(3500.0, 9000.0, dist));
      let lux = c.g * 51.0 * 2.8 * T.city2.y * T.city2.x * (1.0 - inWater) * seen;
      if (lux > 0.0) { param = sqrt(lux / (3.14159 * ${CITY_L}.0)); albedo *= mix(vec3f(1.0), vec3f(1.13, 0.98, 0.8), T.city2.x); }
    }
  }
  // Open water away from a region, which has no water of its own there (world/water.js): by the square's land cover and the satellite's picture. Dark and level,
  // and what the ripples do to its mirror is in its roughness but for the nearest.
  if (T.vt2.w < 0.5) {
    let lake = smoothstep(0.35, 0.65, max((1.0 - can.a) * wR, farS.water * farS.near)) * (1.0 - road);
    if (lake > 0.0) {
      let far = smoothstep(0.3, 3.0, fpMax); let p = xz / 2.3;
      let ripple = (vec2f(vnoise(p), vnoise(p + 31.7)) + 0.5 * vec2f(vnoise(p * 2.7 + 9.0), vnoise(p * 2.7 + 57.0)) - 0.75) * 0.05 * (1.0 - far);
      albedo = mix(albedo, vec3f(0.014, 0.026, 0.028), lake); rough = mix(rough, mix(0.12, 0.24, far), lake); slope *= 1.0 - lake; bump = mix(bump, ripple, lake); occ = mix(occ, 1.0, lake); matId = select(matId, ${MAT.default}.0, lake > 0.5); param *= 1.0 - lake;
    }
  }
  let Nl = normalize(vec3f(-(slope.x + bump.x), 1.0, -(slope.y + bump.y)));
  // Turned from the local vertical at xz to the camera's axes (identity within 20 km; 2.7 degrees at 300 km).
  let N = normalize(Nl.x * i.gE + Nl.y * i.gU + Nl.z * cross(i.gE, i.gU));
  var o: GOut;
  o.albedo = vec4f(albedo, rough);
  o.normal = vec4f(N, matId);
  o.mat = vec4f(0.0, occ, param, open);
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

export const WGSL = { terrain: "const SHELL_DRAWN: f32 = 1.0;\nconst GRASS_REACH: f32 = 0.0;\nconst GRASS_FAR: f32 = 1.0;\n" + TERRAIN_WGSL, farShadow: FARSHADOW_FS };

// Uniform slots (vec4 index).
const U = { vt: 10, vt2: 11, vm: 12, vm2: 13, env: 14, wfield: 15, wfield2: 16, seas: 17, photo0: 18, photo1: 19, farGain: 20, rinv: 21, clip: 22 };

export async function createTerrain(gpu, frameBuffer, shadowFrameBuffers, world, objects, mipper, gbufFormats, onProgress = () => {}, opts = {}) {
  const { device } = gpu;
  const { terrain: R, fine: Fi, canopy: C, water: W, imagery: I } = world;
  if (!world.farfield) throw new Error("terrain: the far field (web/world/farfield.json, bake/hero_far.py) did not load");
  const far = await createFarField(gpu, mipper, world.farfield, world.frame, { travel: !!opts.travel, near: opts.near ?? null });
  const up = (label, format, w, h, data, bpp, mips = 1) => {
    const t = tex(gpu, label, format, w, h, mips > 1 ? "scr" : "sc", { mips });
    device.queue.writeTexture({ texture: t }, data, { bytesPerRow: w * bpp }, [w, h]);
    return t;
  };
  // Heights. Row 0 of every raster is south; textures keep that order (v grows north) and the shader maps to it. The region may be
  // another one later (setRegion): a raster of the same size is written over, one of another size takes the place of the old.
  const T = {};
  const RASTERS = [["region", "h region", "r32float", 4, (w, m) => [w.terrain, w.terrain.heights]], ["fine", "h fine", "r16float", 2, (w, m) => [w.fine, m.fine]],
    ["canopy", "canopy", "rgba8unorm", 4, (w, m) => [w.canopy, m.canopy]], ["derRegion", "der region", "rg16float", 4, (w, m) => [w.terrain, m.derRegion]],
    ["derFine", "der fine", "rg16float", 4, (w, m) => [w.fine, m.derFine]], ["derShell", "der shell", "rg16float", 4, (w, m) => [w.canopy, m.derShell]]];
  /** Puts the region's rasters on the chip; whether a texture was replaced, and its bind groups with it. */
  function upload(maps) {
    let fresh = false;
    for (const [id, label, format, bpp, of] of RASTERS) {
      const [g, data] = of(world, maps), old = T[id];
      if (old && old.width === g.cols && old.height === g.rows) device.queue.writeTexture({ texture: old }, data, { bytesPerRow: g.cols * bpp }, [g.cols, g.rows]);
      else { T[id] = up(label, format, g.cols, g.rows, data, bpp); old?.destroy(); fresh = true; }
    }
    return fresh;
  }
  upload(await opts.maps ?? terrainMaps(world));   // a worker's (renderer.js), or made here

  // The street-level sky of a region that has one (world.city, data/world.js), else one open texel that nothing reads.
  const K = world.city, citySkyT = tex(gpu, "city sky", "rg8unorm", K?.cols ?? 1, K?.rows ?? 1, "sc");
  const setCityLight = (light) => {
    const n = K ? K.rows * K.cols : 1, d = new Uint8Array(2 * n); for (let i = 0; i < n; i++) { d[2 * i] = K ? K.values[i] : 255; d[2 * i + 1] = light?.[i] ?? 0; }
    device.queue.writeTexture({ texture: citySkyT }, d, { bytesPerRow: 2 * citySkyT.width }, [citySkyT.width, citySkyT.height]);
  };
  setCityLight(null);

  // Uniform.
  const uCity = U.clip + 12 + far.uniforms.length, TU = new Float32Array(4 * (uCity + 2));
  const set = (k, v) => TU.set(v, k * 4);
  const setTreeBox = (tb) => set(7, tb ? [tb[0], tb[2], tb[3], tb[5]] : [0, 0, 0, 0]);   // none until the trees are in (renderer.js opts.late)
  const bounds = [0, 0, 0, 0], farMap = [0, 0, 0, 0], farMap2 = [0, 0, 0, 0], OUTER_HALF = 200000;      // the same arrays for good: others hold them
  /** Where the region's rasters lie, for the shaders. */
  function place() {
    set(0, [R.x0, R.z0, 1 / R.dx, 1 / R.dz]); set(1, [Fi.x0, Fi.z0, 1 / Fi.dx, 1 / Fi.dz]);
    set(3, [C.x0, C.z0, 1 / C.dx, 1 / C.dz]); set(5, [R.cols, R.rows, Fi.cols, Fi.rows]); set(6, [0, C.cols, C.rows, I.albedoScale]);
    const bx = [R.x0, R.x0 + (R.cols - 1) * R.dx], bz = [R.z0, R.z0 + (R.rows - 1) * R.dz], b = [Math.min(...bx), Math.min(...bz), Math.max(...bx), Math.max(...bz)];
    b.forEach((v, k) => { bounds[k] = v; }); set(8, b);
    [b[0], b[1], 1 / (b[2] - b[0]), 1 / (b[3] - b[1])].forEach((v, k) => { farMap[k] = v; });
    [(b[0] + b[2]) / 2 - OUTER_HALF, (b[1] + b[3]) / 2 - OUTER_HALF, 0.5 / OUTER_HALF, 0.5 / OUTER_HALF].forEach((v, k) => { farMap2[k] = v; });
    set(U.rinv, [farMap[2], farMap[3], 512, 0]);
    set(U.photo0, [...I.match.haze, I.match.saturation]); set(U.photo1, [...I.match.gain, I.match.earth]);
  }
  place(); setTreeBox(objects.trees?.bounds); set(2, [0, 0, 0, 0]); set(4, [0, 0, 0, 0]);      // 2 and 4: parking (attach)
  // The far colour's gain to the photograph's level: the region's own seam record where it has one (data/world.js far.seam).
  const mg = [2.63, 2.27, 4.13];   // (rgb unused since the far field moved to globe.js)
  set(U.farGain, [mg[0] * 0.55, mg[1] * 0.55, mg[2] * 0.55, I.albedoScale]);
  far.uniforms.forEach((u, k) => set(U.clip + 12 + k, u));
  if (K) set(uCity, [K.x0, K.z0, 1 / K.dx, 1 / K.dz]);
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
  const full = clipGrid(N), ring = clipGrid(N, N / 2 - 1);
  const FULL_N = full.indices.length, RING_N = ring.indices.length;
  let idx = new Uint32Array(FULL_N + RING_N);
  idx.set(full.indices); idx.set(ring.indices, FULL_N); full.indices = ring.indices = null;
  let footprint;
  // From high up the finest grids are finer than a pixel: the clipmap starts at the first spacing that is not (update()),
  // and its last level still reaches 524 km, or twice that where the horizon is past 480.
  let nLevels = CLIP_LEVELS, skipped = 0, geoStart = GEO_BLEND[0];
  function drawLevels(pass, levels, view) {
    // Collapsed vertices in the ring's margin can move two posts, and odd posts
    // morph one more. Beyond geoBlend's onset geoRel also shifts xz: keep those
    // outer rings intact, in one instanced draw. Same for top-down captures.
    for (let k = 0; k < levels; k++) {
      const i = (U.clip + k) * 4, x = TU[i], z = TU[i + 1], step = TU[i + 2];
      if (!view || Math.hypot(x - view.x, z - view.z) + (N + 3) * step * Math.SQRT2 >= geoStart) {
        if (k === 0) pass.drawIndexed(FULL_N, 1);
        const first = Math.max(k, 1);
        if (levels > first) pass.drawIndexed(RING_N, levels - first, FULL_N, 0, first);
        return;
      }
      drawGrid(pass, k ? ring : full, view, x, z, step, 3, k ? FULL_N : 0, k);
    }
  }
  const vbuf = device.createBuffer({ size: verts.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
  device.queue.writeBuffer(vbuf, 0, verts);
  const ibuf = device.createBuffer({ size: idx.byteLength, usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST });
  device.queue.writeBuffer(ibuf, 0, idx); idx = null;

  // How far veg/ draws mown blades (veg/grass.js: ?grassMown=lean,width,reach, reach 50 m by default); 0 without veg/.
  const grassReach = opts.vegetation ? Number((new URLSearchParams(globalThis.location?.search ?? "").get("grassMown") ?? "0.7,0.035,50").split(",")[2] ?? 50) : 0;
  const module = await shader(gpu, "terrain", `const SHELL_DRAWN: f32 = ${opts.vegetation ? "0.0" : "1.0"};\nconst GRASS_REACH: f32 = ${(grassReach || 0).toFixed(3)};\nconst GRASS_FAR: f32 = ${Math.max(grassReach || 0, 1).toFixed(3)};\n` + TERRAIN_WGSL);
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
    { binding: 10, visibility: FR, sampler: {} }, { binding: 11, visibility: FR, sampler: {} }, { binding: 12, visibility: FR, buffer: {} }, fEntry(13), { binding: 14, visibility: FR, sampler: {} },
    { binding: 15, visibility: FR, texture: { sampleType: "uint" } }, { binding: 16, visibility: FR, texture: { sampleType: "unfilterable-float" } }, fEntry(17)] });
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
  const S = { photo: null, mats: null, pages: null, detailView: dummy("rgba8unorm", "2d-array"), wfieldView: dummy("rgba16float"), view: null, tier: 0, park: null };
  let g1, g1F, g2;
  let hEntries;
  const rebind = () => {
    hEntries = [{ binding: 0, resource: { buffer: tbuf } }, { binding: 1, resource: T.region.createView() }, { binding: 2, resource: T.fine.createView() }, { binding: 3, resource: far.heights.createView({ dimension: "2d-array" }) }, { binding: 4, resource: T.canopy.createView() }, { binding: 5, resource: linC }, { binding: 6, resource: S.wfieldView }];
    g1 = device.createBindGroup({ layout: bgl1, entries: hEntries }); g1F = device.createBindGroup({ layout: bgl1F, entries: hEntries });
    const views = [T.derRegion, T.derFine, far.slopes, T.derShell, citySkyT, far.colour].map((t) => t?.createView(t.depthOrArrayLayers > 1 || t === far.slopes || t === far.colour ? { dimension: "2d-array" } : undefined));
    g2 = device.createBindGroup({ layout: bgl2, entries: [...views.map((v, k) => ({ binding: k, resource: v })).filter((e) => e.resource),
      { binding: 6, resource: S.pages ? S.pages.view : dummy("r32uint") }, { binding: 7, resource: S.photo ? S.photo.view : dummy("rgba8unorm-srgb", "2d-array") },
      { binding: 8, resource: S.mats ? S.mats.view : dummy("rgba8unorm", "2d-array") }, { binding: 9, resource: S.detailView },
      { binding: 10, resource: aniso }, { binding: 11, resource: rep }, { binding: 12, resource: { buffer: mbuf } }, { binding: 13, resource: far.detail.createView() }, { binding: 14, resource: far.wrapS },
      { binding: 15, resource: S.park?.idx ?? dummy("r32uint") }, { binding: 16, resource: S.park?.lots ?? dummy("rgba32float") }, { binding: 17, resource: S.park?.cells ?? dummy("rgba8unorm") }] });
  };
  const photoU = device.createBuffer({ label: "photo for others", size: 96, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const FC = FR | GPUShaderStage.COMPUTE;   // (the trees' cull reads it too)
  const photoLayout = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: FC, buffer: {} }, { binding: 1, visibility: FC, texture: { sampleType: "uint" } }, { ...arr(2), visibility: FC }, { binding: 3, visibility: FC, sampler: {} }] });
  const photo = { layout: photoLayout, group: null };
  const photoLayers = world.city ? FIT.cityPhoto : FIT.photo;
  const setPyramids = () => {
    const caches = [S.photo, S.mats].filter(Boolean);
    S.pages = caches.length ? createPageTable(gpu, [S.photo ?? S.mats, S.mats ?? S.photo]) : null;
    const W0 = bounds[2] - bounds[0];
    const put = (k, c) => { if (!c) { set(k, [1, 1, 0, 0]); set(k + 1, [1, 1, 1, 0]); return; } const g = c.grid; set(k, [g.contentW, g.contentH, g.gutter, g.levels - 1]); set(k + 1, [1 / g.tileW, 1 / g.tileH, W0 / g.contentW, 1]); };
    put(U.vt, S.photo); put(U.vm, S.mats);
    TU[U.env * 4 + 2] = S.pages ? S.pages.maxLevel : 0;
    S.pages?.update(true);
    rebind();
    const u = (k) => TU.subarray(k * 4, k * 4 + 4);
    device.queue.writeBuffer(photoU, 0, new Float32Array([bounds[0], bounds[1], 1 / (bounds[2] - bounds[0]), 1 / (bounds[3] - bounds[1]), ...u(U.vt), ...u(U.vt2), ...u(U.photo0), ...u(U.photo1), TU[U.env * 4 + 2], 0, 0, 0]));
    photo.group = device.createBindGroup({ layout: photoLayout, entries: [{ binding: 0, resource: { buffer: photoU } }, { binding: 1, resource: S.pages ? S.pages.view : dummy("r32uint") }, { binding: 2, resource: S.photo ? S.photo.view : dummy("rgba8unorm-srgb", "2d-array") }, { binding: 3, resource: aniso }] });
  };
  setPyramids();

  // Far shadow.
  const farShadowT = tex(gpu, "far shadow", "r8unorm", FAR_SHADOW, FAR_SHADOW, "rsoc");
  const pFar = await fullscreenPipeline(gpu, "far shadow", FARSHADOW_FS, ["r8unorm"], { layout: device.createPipelineLayout({ bindGroupLayouts: [bgl1F] }) });
  let sunKey = "", kept = false, farTile = 0, waited = 0, updates = 0;
  const farView = farShadowT.createView();
  // The outer far shadow: the far field's own relief (globe.js, to 524 km) casting on itself, over a 400 km square about
  // the region (195 m texels), marched the same way with steps of 150 m and more. Built after the inner one.
  const farShadow2T = tex(gpu, "far shadow outer", "r8unorm", FAR_SHADOW, FAR_SHADOW, "rsoc"), farView2 = farShadow2T.createView();
  const OUTER_FS = FARSHADOW_FS
    .replace("let xz = mix(T.bounds.xy, T.bounds.zw, i.uv);", `let xz = 0.5 * (T.bounds.xy + T.bounds.zw) + (i.uv - 0.5) * ${2 * OUTER_HALF}.0;`)
    .replace("var t = 12.0;", "var t = 150.0;").replace("t += max(10.0, t * 0.055);", "t += max(150.0, t * 0.055);");
  if (OUTER_FS === FARSHADOW_FS) throw new Error("terrain: the outer far-shadow shader did not specialise");
  const pFar2 = await fullscreenPipeline(gpu, "far shadow outer", OUTER_FS, ["r8unorm"], { layout: device.createPipelineLayout({ bindGroupLayouts: [bgl1F] }) });
  let farTile2 = 0;

  const slide = await createSlide(gpu);
  const holders = [];      // whoever holds a bind group of the height textures (onRegion)
  /**
   * The region is another one: `world`'s terrain, fine, canopy and imagery already hold it (renderer.js), `maps` are its terrain-maps.js. The far shadow goes
   * on from what is known of the ground both have, and is marched again behind it. `moved`: the world's origin has moved with it (data/frame.js moveOrigin).
   */
  function setRegion(maps, moved = null) {
    const was = [farMap, farMap2].map((m) => (moved ? moved.rect(m) : m.slice()));
    if (moved) { far.rebase(); far.uniforms.forEach((u, k) => set(U.clip + 12 + k, u)); }
    if (upload(maps)) rebind();
    place(); setTreeBox(world.made ? null : objects.trees?.bounds); if (world.made) setRoads(world.made.roads);
    slide(farShadowT, was[0], farMap); slide(farShadow2T, was[1], farMap2);
    farTile = farTile2 = 0; kept = true;
    for (const f of holders) f(was[0]);
  }
  /** The roads of a made square (data/road-map.js), or null: in the binding of the water's field, which only a baked region has. */
  let roadT = null;
  function setRoads(r) {
    TU[U.wfield2 * 4 + 1] = r ? -1 : 0;
    if (!r) return;
    if (!roadT) { roadT = device.createTexture({ label: "roads", format: "r8unorm", size: [r.size, r.size], mipLevelCount: r.levels.length, usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST }); S.wfieldView = roadT.createView(); rebind(); }
    r.levels.forEach((d, k) => device.queue.writeTexture({ texture: roadT, mipLevel: k }, d, { bytesPerRow: r.size >> k }, [r.size >> k, r.size >> k]));
    for (let k = 1; k < r.levels.length; k++) r.levels[k] = null;      // (the trees keep off the first: veg/place.js)
    set(U.wfield, [r.x0, r.z0, 1 / r.dx, 1 / r.dz]); TU[U.wfield2 * 4] = r.size;
  }
  /** Let go of the photograph and the material map, the parked cars' lots and the water's bed: they are of the place left behind. */
  function dropPhoto() {
    S.pages?.destroy(); S.photo?.destroy(); S.mats?.destroy(); S.photo = S.mats = S.park = null;
    S.wfieldView = dummy("rgba16float"); TU[U.wfield2 * 4 + 1] = 0; TU[U.env * 4 + 3] = 0;
    set(2, [0, 0, 0, 0]); set(4, [0, 0, 0, 0]); setPyramids();
  }
  if (world.made) setRoads(world.made.roads);
  const groundAt = makeGroundAt(world);
  const settled = () => (!S.photo || S.photo.settled()) && (!S.mats || S.mats.settled());

  return {
    /** The box of the instanced trees ([x0, y0, z0, x1, y1, z1] in W, or null): no canopy shell inside it. */
    setTreeBox, setRegion, dropPhoto, slide,
    /** `f(farMap before)`, when the region is another one: the height textures may be others too. */
    onRegion(f) { holders.push(f); },
    bounds, groundAt, far, photo, farShadowT, uniformBuffer: tbuf, heightLayout: bgl1, get heightGroup() { return g1; },
    /** The height textures' bind group entries 0..5 (HEIGHT_WGSL's bindings), for a pass of another file (skyvis.js). */
    /** The region's heights, an r32float texture of world.terrain's posts: for whoever draws on that ground. */
    get regionHeights() { return T.region; },
    get heightEntries() { return hEntries.filter((e) => e.binding <= 5); },
    farMap,
    /** The outer far shadow (the far field casting on itself), its map like farMap. Ready when farShadow2Done(). */
    farShadow2T, farMap2,
    farShadow2Done: () => farTile2 >= 64,
    /** The far shadow is marched and the tiles the view asked for are in (a still waits for both; a stuck tile cannot hold it for ever). */
    farShadowDone: () => farTile >= 64 && far.settled() && (settled() || ++waited > 1500),
    /** The photograph's pyramid: the 0.6 m KTX2 pyramid when a source was attached (world/ground.js), else the old WebP imagery. Resolves when the first view's tiles are in. */
    async loadImagery() {
      if (I.none) return 0;      // (data/made.js: the near ground's own picture, globe.js)
      if (!S.photo) { S.photo = createTileCache(gpu, webpSource(I), { layers: photoLayers, label: "photo (webp)" }); setPyramids(); }
      const t0 = performance.now();
      while ((updates < 2 || !settled()) && performance.now() - t0 < 90000) await new Promise((r) => setTimeout(r, 50));
      onProgress(`imagery ${JSON.stringify(S.photo.stats())}`);
      return S.photo.stats().loaded;
    },
    /**
     * What world/ground.js attaches: any of photo, materials (tile sources: world/ground-tiles.js), detail (world/ground-detail.js
     * createDetail), table (Float32Array, 24 floats a material: MatRow), cracksLayer, parking (world/parking.js: { idx, lots,
     * cells (views), grid: [x0, z0, cell, cols, rows] }).
     */
    attach({ photo, materials, detail, table, cracksLayer, tier, parking } = {}) {
      if (parking) { S.park = parking; const g = parking.grid; set(2, [g[0], g[1], 1 / g[2], 1]); set(4, [g[3], g[4], 0, 0]); }
      if (photo) S.photo = createTileCache(gpu, photo, { layers: photo.block ? 448 : photoLayers, label: "photo" });
      if (materials) S.mats = createTileCache(gpu, materials, { layers: FIT.materials, label: "materials" });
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
    /** The water part's field (world/water-data.js): the terrain is lowered by its depth and the bed shaded; null: no bed (and no water: the terrain's own was retired). */
    setWaterField(f) {
      if (roadT && !f?.view) return;      // (a made square's roads are there)
      if (roadT) { roadT.destroy(); roadT = null; }
      if (!f?.view) { TU[U.wfield2 * 4 + 1] = 0; TU[U.env * 4 + 3] = 0; return; }
      S.wfieldView = f.view; set(U.wfield, [f.x0, f.z0, 1 / f.dx, 1 / f.dz]); TU[U.wfield2 * 4] = f.size; TU[U.wfield2 * 4 + 1] = 1; TU[U.env * 4 + 3] = 1;
      rebind();
    },
    /** A city's street light on the ground (world/city-streets.js lightGrid: a byte a node of world.city, a fifth of a lux a step), and how much of it is on. */
    setCityLight, setCityNight(v, strength = 1) { TU[(uCity + 1) * 4] = v; TU[(uCity + 1) * 4 + 1] = strength; },
    /** The view the streaming follows: { eye, pixel (radians a pixel), planes }. Without it the eye alone is used. */
    setView(v) { S.view = v; },
    stats: () => ({ photo: S.photo?.stats() ?? null, materials: S.mats?.stats() ?? null, near: far.near(), origin: [world.frame.lat0, world.frame.lon0], made: world.made ? [world.made.south, world.made.west] : null }),
    /** Per frame: clip centres about the camera; the tiles the view needs; the far shadow when the sun has moved. */
    update(cam, sunDir, view) {
      footprint = view;
      updates++;
      // A post every 1.5 thousandths of the height (a pixel and a half straight down at 1080 lines), from 1,500 m up.
      const up = cam[1] - 1500; skipped = Math.max(0, Math.floor(Math.log2(Math.max(1, up * 0.0015 / CLIP_S0))));
      const horizon = Math.sqrt(2 * EARTH_R * Math.max(cam[1], 1));
      nLevels = Math.min(CLIP_LEVELS, CLIP_LEVELS - skipped + (horizon > 480e3 ? 1 : 0));
      if (far.update) {
        const { lat0, lon0, mNorth, mEast } = world.frame;
        if (far.update(lat0 - cam[2] / mNorth, lon0 + cam[0] / mEast, Math.max(60e3, horizon + 40e3))) far.uniforms.forEach((u, k) => set(U.clip + 12 + k, u));
        // A near box is the country's own ground: what stands on it is placed in W as at home (world/country-airport.js).
        if (far.travels) {
        // Away from the region nothing stands on W's flat chart, whose metres are the airport's: the true ellipsoid from
        // under the eye on, not from 20 km out.
        const out = Math.hypot(Math.max(bounds[0] - cam[0], 0, cam[0] - bounds[2]), Math.max(bounds[1] - cam[2], 0, cam[2] - bounds[3])), t = Math.min(1, Math.max(0, (out - 30e3) / 90e3));
        geoStart = GEO_BLEND[0] * (1 - t); TU[(U.clip + 12 + 2) * 4 + 3] = geoStart; TU[(U.clip + 12 + 4) * 4 + 2] = Math.max(1, GEO_BLEND[1] * (1 - t));
        }
      }
      for (let k = 0; k < CLIP_LEVELS; k++) {
        const s = CLIP_S0 * 2 ** (k + skipped), snap = 2 * s;
        set(U.clip + k, [Math.round(cam[0] / snap) * snap, Math.round(cam[2] / snap) * snap, s, 0]);
      }
      set(9, [sunDir[0], sunDir[1], sunDir[2], 0]);
      TU[U.wfield2 * 4 + 2] = S.tier;
      device.queue.writeBuffer(tbuf, 0, TU);
      if (S.photo || S.mats) {
        const view = { eye: S.view?.eye ?? cam, pixel: S.view?.pixel ?? 0.0005, planes: S.view?.planes, ground: groundAt(cam[0], cam[2]) };
        for (const c of [S.photo, S.mats]) {
          if (!c) continue;
          c.want(wantedTiles(view, c.grid, bounds, { budget: c.layers, has: (key) => c.source.keys.has(key) }));
        }
        S.pages?.update();
      }
      // Keep the same update cadence, including the first outer strip
      // on the frame that completes the inner map.
      const key = sunDir.map((v) => v.toFixed(4)).join();
      if (key !== sunKey) { sunKey = key; farTile = 0; farTile2 = 0; kept = false; }
      if (farTile < 64) {
        farTile = drawMapStrip(device, farView, pFar, g1F, FAR_SHADOW, farTile, 4, farTile === 0 && !kept, opts.prof?.writes("far-shadow"));
      }
      if (farTile === 64 && farTile2 < 64) {
        farTile2 = drawMapStrip(device, farView2, pFar2, g1F, FAR_SHADOW, farTile2, 2, farTile2 === 0 && !kept, opts.prof?.writes("outer-shadow"));
      }
    },
    /** `alt`: draw with frame buffer `alt` of the list given at creation instead of the camera's (pt.js top-down captures). */
    draw(pass, alt) {
      pass.setPipeline(pipeline); pass.setBindGroup(0, alt === undefined ? g0 : g0s[alt]); pass.setBindGroup(1, g1); pass.setBindGroup(2, g2);
      pass.setVertexBuffer(0, vbuf); pass.setIndexBuffer(ibuf, "uint32");
      drawLevels(pass, nLevels, alt === undefined ? footprint : null);
    },
    drawShadow(pass, cascade, light) {
      pass.setPipeline(shadowPipeline); pass.setBindGroup(0, g0s[cascade]); pass.setBindGroup(1, g1);
      pass.setVertexBuffer(0, vbuf); pass.setIndexBuffer(ibuf, "uint32");
      // Fine cascades do not reach the outer rings. (Every cascade keeps the inner ones: they hold the casters.)
      drawLevels(pass, Math.max(1, [5, 7, 9, 10][cascade] - skipped), light && groundFootprint(light.m, light.eye));
    },
  };
}
