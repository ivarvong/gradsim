// Ground cover near the camera: instanced grass blades where the photograph says the ground is green and open.
//
// Where. A camera-centred window (WIN x WIN texels of TEXEL m, rebuilt on the CPU when the eye moves a quarter of it)
// holds the ground height (the drawn ground, see Rooting below) and the cover: grass density from the NAIP
// near-infrared (NDVI, bake/vegmap.py `runtime_ndvi`: bare pavement, roofs and water read near 0, turf 0.4-0.7) less
// the tree-crown likelihood (under closed canopy the floor is litter, terrain.js draws it), and the sward's kind from
// NLCD land cover: developed-open and airport ground (21-24) are MOWN turf (5-9 cm), pasture and grassland (71, 81)
// meadow (30-70 cm, tan seed heads in autumn), crops stubble.
//
// How. Four nested square grids of clumps about the eye (spacing 0.25, 0.5, 1, 2 m: 192 x 192 clumps each, the inner
// square of a coarser grid collapsed), each clump a few curved blades built in the vertex shader from a hash of its
// WORLD cell, so a blade stays where it is as the eye moves. Blades bend under their own weight and in the wind
// (veg/shaders.js gust field), and are written to the G-buffer as the leaf material (thin, two-sided, transmitting),
// with their colour from the same pigment model as the leaves: a blade's green fades to straw as the sward dries.
//
// Approximations (stated per README team rule 2): blade density is matched across levels only on average (a
// clump's blades widen with its spacing), so a level boundary can be seen to shimmer as the eye moves; the window is
// rebuilt on the main thread (~20 ms every 128 m of travel); there is no grass under 2 m crowns or on roads
// narrower than the 5 m NDVI pixel (they read as a thin green-grey line).
// Rooting: each blade stands on the ground as the terrain draws it this frame (ground.js drawnGroundH), written per
// frame into the window's height texture by a compute pass (one texel a metre; the clipmap's finest cells are 2 m, so
// the bilinear lookup reproduces the drawn triangles to within their creases). `?grassAll=1` ignores the cover.
import { coverWindow } from "./cover-window.js";
import { shader, computePipeline, renderPipeline } from "../gpu.js";
import { GBUF_WGSL } from "../terrain.js";
import { FRAME_WGSL } from "../shaders/common.js";
import { PIGMENT_WGSL } from "./species.js";
import { WIND_WGSL, MAT_LEAF } from "./shaders.js";
import { groundWGSL, groundGroup } from "./ground.js";

const WIN = 512, TEXEL = 1.0, LEVELS = 4, SIDE = 192, S0 = 0.25, BLADES = 8, SEG = 3;
const INDICES = BLADES * SEG * 6, CELLS = SIDE * SIDE;

const grassWGSL = () => "diagnostic(off, derivative_uniformity);\n" + FRAME_WGSL + GBUF_WGSL + PIGMENT_WGSL + /* wgsl */`
struct VegU { season: vec4f, wind: vec4f, range: vec4f, range2: vec4f }
struct GrassU { win: vec4f, misc: vec4f, win2: vec4f }   // win2: mown turf's reach (m), tip width share, soft edge share, arch; window origin x, z (texel 0 centre), 1 / texel, texels; misc: mown dryness scale, max distance, mown blade normal's lean to up, mown blade width (x spacing)
@group(0) @binding(0) var<uniform> F: Frame;
@group(1) @binding(0) var<uniform> V: VegU;
@group(1) @binding(1) var<uniform> GU: GrassU;
@group(1) @binding(2) var hT: texture_2d<f32>;
@group(1) @binding(3) var dT: texture_2d<f32>;
@group(1) @binding(4) var lin: sampler;
@group(2) @binding(0) var<uniform> levels: array<vec4f, ${LEVELS}>;   // level: centre x, z (snapped), spacing, inner half-size (0: none)
` + WIND_WGSL + /* wgsl */`
fn hgt(xz: vec2f) -> f32 {
  let p = clamp((xz - GU.win.xy) * GU.win.z, vec2f(0.0), vec2f(GU.win.w - 1.001));
  let i = vec2i(floor(p)); let f = p - floor(p);
  let a = textureLoad(hT, i, 0).r; let b = textureLoad(hT, i + vec2i(1, 0), 0).r; let c = textureLoad(hT, i + vec2i(0, 1), 0).r; let d = textureLoad(hT, i + vec2i(1, 1), 0).r;
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}
/** r density 0..1, g dryness 0..1, b height class (0 mown .. 1 meadow), a 1 inside the window. */
fn cover(xz: vec2f) -> vec4f {
  let uv = ((xz - GU.win.xy) * GU.win.z + 0.5) / GU.win.w;
  if (any(uv < vec2f(0.0)) || any(uv > vec2f(1.0))) { return vec4f(0.0); }
  return textureSampleLevel(dT, lin, uv, 0.0);
}
struct GOutV {
  @builtin(position) pos: vec4f,
  @location(0) cur: vec4f, @location(1) prev: vec4f,
  @location(2) n: vec3f, @location(3) rel: vec3f,
  @location(4) blade: vec4f,    // along 0..1, across -1..1, dryness, own random
}
// Test each clump before emitting its 24 quads. Keep the original world cell as the
// random seed, independent of which compute workgroup got there first.
struct Clump { cell: vec2f, c: vec2f, cv: vec4f, keep: f32 }
fn clump(id: u32) -> Clump {
  let LV = levels[id / ${CELLS}u];
  let ii = id % ${CELLS}u;
  var o: Clump;
  o.keep = -1.0;
  let s = LV.z;
  let ij = vec2f(f32(ii % ${SIDE}u), f32(ii / ${SIDE}u)) - ${SIDE / 2}.0;
  let cell = floor(LV.xy / s) + ij;               // the clump's world cell (integer in units of s)
  var c = (cell + 0.5) * s;
  if (LV.w > 0.0 && abs(c.x - LV.x) < LV.w && abs(c.y - LV.y) < LV.w) { return o; }   // the finer level's square
  let h0 = hash22(cell * 0.7319 + vec2f(s * 13.0, 3.1));
  c += (h0 - 0.5) * s;
  let dist = distance(c, F.camPos.xz);
  if (dist > GU.misc.y) { return o; }
  let cv = cover(c);
  let tall = cv.b;
  // Thin with distance so the far rings read as texture, and to the photo's density. A mown lawn is a closed sward
  // wherever it is turf at all: thinning its clumps by the NDVI left bare ground between tufts; a meadow stays patchy.
  let dens = mix(smoothstep(0.02, 0.2, cv.r), cv.r, tall);
  // Mown blades (6-10 cm) are under a pixel a few tens of metres out: the turf ends there (the ground's own texture
  // carries the lawn beyond), which keeps the closed sward's cost near the old sparse tufts' (veg notebook r21).
  let reach = select(GU.misc.y, GU.win2.x, tall < 0.5);
  if (dist > reach) { return o; }
  let keep = dens * (1.0 - smoothstep(reach * select(0.7, 0.35, tall < 0.5), reach, dist));
  if (tall >= 0.5 && hash21(cell * 1.913 + 7.7) > keep) { return o; }
  return Clump(cell, c, cv, keep);
}

// A single indirect draw across all levels. Each invocation can append at most one cell.
struct Args { indices: u32, count: atomic<u32>, first: u32, base: i32, instance: u32 }
@group(2) @binding(1) var<storage, read_write> args: Args;
@group(2) @binding(2) var<storage, read_write> cells: array<u32>;
// Both the scattered lawn shoots and the leaning meadow tufts are
// rooted within one cell of c. Bound every bilinear height they could
// read, including cells clamped to a corner of the height texture.
fn inView(c: vec2f, s: f32) -> bool {
  // Unbounded lab overrides bypass this optimization.
  if (abs(GU.misc.w) > 0.5 || abs(GU.win2.y) > 1.0 || abs(GU.win2.w) > 1.0 ||
      abs(V.wind.z) * (1.0 + abs(V.wind.w)) > 100.0 || distance(c, F.camPos.xz) > 500.0) { return true; }
  let last = vec2f(GU.win.w - 1.001);
  let lo = vec2i(floor(clamp((c - s - 0.02 - GU.win.xy) * GU.win.z, vec2f(0), last)));
  let hi = vec2i(floor(clamp((c + s + 0.02 - GU.win.xy) * GU.win.z, vec2f(0), last))) + 1;
  var bot = 1e9; var top = -1e9;
  for (var z = lo.y; z <= hi.y; z++) {
    for (var x = lo.x; x <= hi.x; x++) {
      let h = textureLoad(hT, vec2i(x, z), 0).r;
      bot = min(bot, h); top = max(top, h);
    }
  }
  // At most half a cell of blade width plus one metre of height or
  // lean, < 0.7 m of gust displacement and < 0.03 m of curvature.
  // Project the box through this frame's jittered matrix. Test only
  // the four side planes, leaving near and far clipping to hardware.
  let m = F.viewProj;
  let p = m * vec4f(vec3f(c.x, (bot + top) * 0.5, c.y) - F.camPos.xyz, 1.0);
  let e = (abs(m[0]) + abs(m[2])) * (1.5 * s + 2.5) + abs(m[1]) * (0.5 * (top - bot) + 2.5);
  return all(abs(p.xy) <= p.ww + e.ww + e.xy);
}
@compute @workgroup_size(128) fn compact(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= ${CELLS * LEVELS}u) { return; }
  let a = clump(id.x);
  if (a.keep < 0.0) { return; }
  if (a.cv.b < 0.5) {
    // Reject only if *all* the mown blades would fail their original strict test.
    var b = 0u;
    for (; b < ${BLADES * SEG}u; b++) {
      if (hash21(a.cell * 1.913 + f32(b) * 0.611 + 7.7) <= a.keep) { break; }
    }
    if (b == ${BLADES * SEG}u) { return; }
  }
  if (!inView(a.c, levels[id.x / ${CELLS}u].z)) { return; }
  cells[atomicAdd(&args.count, 1u)] = id.x;
}

@vertex fn vs(@builtin(vertex_index) vi: u32, @location(0) ii: u32) -> GOutV {
  var o: GOutV;
  o.pos = vec4f(2.0, 2.0, 2.0, 1.0);
  let a = clump(ii);
  let s = levels[ii / ${CELLS}u].z;
  let cell = a.cell; let c = a.c; let cv = a.cv; let tall = cv.b; let keep = a.keep;
  // A meadow clump: ${BLADES} blades of ${SEG} segments. Mown turf: the same vertices as ${BLADES * SEG} short straight blades
  // scattered over the whole cell, so the sward closes instead of standing in tufts.
  let mown = tall < 0.5;
  let per = select(${SEG * 4}u, 4u, mown);
  let b = vi / per; let k = vi % per;
  let quad = array<vec2f, 4>(vec2f(-1, 0), vec2f(1, 0), vec2f(1, 1), vec2f(-1, 1))[k % 4u];
  let seg = f32(k / 4u);
  let t = (seg + quad.y) / select(${SEG}.0, 1.0, mown);
  let rb = hash22(cell * 3.17 + f32(b) * 1.37);
  let r3 = hash21(cell * 5.31 + f32(b) * 2.11);
  // The blade: height by the sward's kind (mown 6-9 cm, meadow 0.3-0.7 m), width widening with the clump spacing.
  let H = mix(0.06 + 0.04 * rb.x, 0.3 + 0.45 * rb.x * rb.x, tall) * (0.75 + 0.5 * cv.r);
  // A drawn blade stands for the shoots of its share of the clump (a lawn has ~20,000 shoots per m^2; we draw 80 at
  // the finest spacing), so it is as wide as that share: about a quarter of the clump spacing, tapering to the tip.
  // Mown blades are cut: the tip is blunt and torn, not a point (GU.win2.y: the tip's width as a share of the base's).
  let W = s * mix(GU.misc.w, 0.07, tall) * (1.0 - select(0.85, 1.0 - GU.win2.y, mown) * t * t);
  let az = rb.y * 6.2831853;
  var base = c + (vec2f(cos(az * 1.7), sin(az * 1.3)) * 0.45 * s) * (0.3 + 0.7 * r3);
  if (mown) {
    // Thinned blade by blade (a whole cell dropped left bare patches the size of the clump spacing).
    if (hash21(cell * 1.913 + f32(b) * 0.611 + 7.7) > keep) { return o; }
    base = (cell + hash22(cell * 7.13 + f32(b) * 0.917 + 0.31)) * s;
  }
  let face = vec3f(cos(az), 0.0, sin(az));
  let side = vec3f(-face.z, 0.0, face.x);
  // Curvature: a leaning blade arcs over under its own weight (more for tall, dry stems).
  // Mown blades arch further over (GU.win2.w): a cut sward is a tangle of leaves lying every way, not upright spikes.
  let lean = (0.25 + 0.6 * r3) * mix(0.6, 1.0, tall) * select(1.0, GU.win2.w, mown);
  let y0 = hgt(base);
  var p = vec3f(base.x, y0, base.y) + face * (lean * t * t * H) + vec3f(0.0, H * t * (1.0 - 0.35 * lean * t), 0.0) + side * (quad.x * W);
  // A mown sward is lit like the surface it makes (the blades' tops face the sky), a meadow's blades like blades.
  let n = normalize(mix(face, vec3f(0.0, 1.0, 0.0), select(0.35, GU.misc.z, mown)) + side * quad.x * 0.25);
  // Wind: the scene's gust field, a cantilever (displacement ~ t^2).
  let wv = vec4f(rb.y, t, 1.0, 3.0);
  let rootW = vec3f(base.x, y0, base.y);
  let pw = p - rootW;
  let d1 = windMove(pw, rootW, max(H, 0.05) * 6.0, r3, wv, n, V.season.y, V.wind) * 0.15 * t * t;
  let d0 = windMove(pw, rootW, max(H, 0.05) * 6.0, r3, wv, n, V.season.z, V.wind) * 0.15 * t * t;
  let rel = curve(p + d1 - F.camPos.xyz);
  o.pos = F.viewProj * vec4f(rel, 1.0);
  o.cur = F.viewProjNJ * vec4f(rel, 1.0);
  o.prev = F.prevViewProj * vec4f(curve(p + d0 - F.prevCamPos.xyz), 1.0);
  o.n = n; o.rel = rel;
  // Mown turf is watered and cut young: it browns far less than the NDVI's dryness says for a meadow.
  o.blade = vec4f(t, quad.x, cv.g * mix(GU.misc.x, 1.0, tall), r3 + select(0.0, 2.0, mown));
  return o;
}
@fragment fn fs(i: GOutV, @builtin(front_facing) ff: bool) -> GOut {
  var o: GOut;
  o.motion = vec4f(motionOf(i.cur, i.prev), 0.0, 0.0);
  let Vv = normalize(-i.rel);
  var n = normalize(i.n);
  if (dot(n, Vv) < 0.0) { n = -n; }
  // A blade's pigments: green turf, browning tips and dry stems (the dryness of the sward and of this blade).
  let mown = i.blade.w > 1.5; let r3 = fract(i.blade.w);
  // Soft edges: the blade thins out toward its edges and its cut tip by dither (the temporal filter resolves it to
  // partial cover), so the sward reads as a soft pile instead of hard-edged spikes (GU.win2.z: how much of the width).
  if (mown) {
    let edge = smoothstep(1.0 - GU.win2.z, 1.0, abs(i.blade.y)) + smoothstep(0.75, 1.0, i.blade.x) * 0.5;
    if (ign(i.pos.xy, F.misc.y) < edge) { discard; }
  }
  // Cut tips brown a little (torn cells dry), far less than a meadow's seed stems.
  // A lawn's blades brown together (the sward's dryness), not one in three (the meadow's per-stem spread made single
  // straw blades stand out of the green turf as bright spikes against the low sun: veg notebook r29).
  let dry = sat(i.blade.z * select(0.6 + 0.8 * r3, 0.85 + 0.3 * r3, mown) + i.blade.x * i.blade.x * select(0.25, 0.06, mown) * i.blade.z);
  let green = vec4f(0.85 + 0.3 * r3, 0.75, 0.0, 0.0);
  let straw = vec4f(0.0, 0.35, 0.0, 0.55);
  let alb = leafRefl(mix(green, straw, dry)) * mix(select(0.8, 0.9, mown), select(1.15, 1.05, mown), i.blade.x);
  // A sward of unresolved, randomly turned blades is a rough surface: the single blade's sheen (0.55) summed over
  // them glinted white against the low sun.
  o.albedo = vec4f(alb, select(0.55, 0.7, mown));
  o.normal = vec4f(n, ${MAT_LEAF}.0);
  // r: the beam (the cascades shade it), g: sky seen from within the sward (dark at the root), b: thin blade.
  o.mat = vec4f(1.0, mix(0.25, 1.0, i.blade.x), 0.6, 0.0);
  return o;
}`;

// The window's heights: the drawn ground at each texel centre.
const heightWGSL = () => groundWGSL(1) + /* wgsl */`
struct GrassU { win: vec4f, misc: vec4f, win2: vec4f }
@group(0) @binding(0) var<uniform> GU: GrassU;
@group(0) @binding(1) var hOut: texture_storage_2d<r32float, write>;
@compute @workgroup_size(8, 8) fn heights(@builtin(global_invocation_id) id: vec3u) {
  if (f32(id.x) >= GU.win.w || f32(id.y) >= GU.win.w) { return; }
  let xz = GU.win.xy + vec2f(id.xy) / GU.win.z;
  textureStore(hOut, vec2i(id.xy), vec4f(drawnGroundH(xz, 0.0), 0.0, 0.0, 1.0));
}`;

export const WGSL = {};

/** opts: { vegB (VegU buffer), vegmap (loadVegMap result with ndvi), world, groundAt } */
export async function createGrass(ctx, { vegB, vegmap }) {
  const { gpu, frameBuffer, GB, world, groundAt, terrain, Q } = ctx, { device } = gpu;
  if (Q.get("grass") === "0" || !(vegmap?.ndvi || world.made)) return null;
  WGSL.grass = grassWGSL();
  const mod = await shader(gpu, "veg grass", WGSL.grass);
  const hT = device.createTexture({ label: "grass height", format: "r32float", size: [WIN, WIN], usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING });
  const dT = device.createTexture({ label: "grass cover", format: "rgba8unorm", size: [WIN, WIN], usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
  const GUd = new Float32Array(12), guB = device.createBuffer({ size: 48, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const lvB = device.createBuffer({ size: 16 * LEVELS, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const lin = device.createSampler({ magFilter: "linear", minFilter: "linear" });
  const V = GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT | GPUShaderStage.COMPUTE;
  const bgl0 = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: V, buffer: {} }] });
  const bgl1 = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: V, buffer: {} }, { binding: 1, visibility: V, buffer: {} },
    { binding: 2, visibility: V, texture: { sampleType: "unfilterable-float" } }, { binding: 3, visibility: V, texture: {} }, { binding: 4, visibility: V, sampler: {} }] });
  const bgl2 = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: V, buffer: {} }] });
  const pipe = await renderPipeline(device, { label: "veg grass", layout: device.createPipelineLayout({ bindGroupLayouts: [bgl0, bgl1, bgl2] }),
    vertex: { module: mod, entryPoint: "vs", buffers: [{ arrayStride: 4, stepMode: "instance", attributes: [{ shaderLocation: 0, offset: 0, format: "uint32" }] }] }, fragment: { module: mod, entryPoint: "fs", targets: GB.map((format) => ({ format })) },
    primitive: { topology: "triangle-list", cullMode: "none" }, depthStencil: { format: "depth32float", depthWriteEnabled: true, depthCompare: "greater" } });
  const g0 = device.createBindGroup({ layout: bgl0, entries: [{ binding: 0, resource: { buffer: frameBuffer } }] });
  const g1 = device.createBindGroup({ layout: bgl1, entries: [{ binding: 0, resource: { buffer: vegB } }, { binding: 1, resource: { buffer: guB } },
    { binding: 2, resource: hT.createView() }, { binding: 3, resource: dT.createView() }, { binding: 4, resource: lin }] });
  const g2 = device.createBindGroup({ layout: bgl2, entries: [{ binding: 0, resource: { buffer: lvB } }] });
  const args = device.createBuffer({ label: "grass draw", size: 20, usage: GPUBufferUsage.INDIRECT | GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
  const visible = device.createBuffer({ label: "grass cells", size: 4 * CELLS * LEVELS, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.STORAGE });
  const initial = new Uint32Array([INDICES, 0, 0, 0, 0]);
  // Reuse each diagonal's endpoints. Preserve triangle order, winding
  // and the original per-blade random seeds in both kinds of sward.
  const quads = device.createBuffer({ label: "grass indices", size: INDICES * 2, usage: GPUBufferUsage.INDEX, mappedAtCreation: true });
  const indices = new Uint16Array(quads.getMappedRange());
  for (let i = 0, k = 0; i < INDICES; i += 6, k += 4) indices.set([k, k + 1, k + 2, k, k + 2, k + 3], i);
  quads.unmap();
  const cgl = device.createBindGroupLayout({ entries: ["uniform", "storage", "storage"].map((type, binding) =>
    ({ binding, visibility: GPUShaderStage.COMPUTE, buffer: { type } })) });
  const cg = device.createBindGroup({ layout: cgl, entries: [lvB, args, visible].map((buffer, binding) =>
    ({ binding, resource: { buffer } })) });
  const compact = await computePipeline(device, { label: "grass compact", layout: device.createPipelineLayout({ bindGroupLayouts: [bgl0, bgl1, cgl] }),
    compute: { module: mod, entryPoint: "compact" } });
  WGSL.grassHeight = heightWGSL();
  const ground = groundGroup(device, terrain);
  const hbgl = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: {} },
    { binding: 1, visibility: GPUShaderStage.COMPUTE, storageTexture: { access: "write-only", format: "r32float" } }] });
  const hPipe = await computePipeline(device, { label: "veg grass heights", layout: device.createPipelineLayout({ bindGroupLayouts: [hbgl, ground.layout] }),
    compute: { module: await shader(gpu, "veg grass heights", WGSL.grassHeight), entryPoint: "heights" } });
  const hg = device.createBindGroup({ layout: hbgl, entries: [{ binding: 0, resource: { buffer: guB } }, { binding: 1, resource: hT.createView() }] });

  // ---- the window: height and cover from the CPU data ----
  const LC = world.landcover, T = world.terrain, W = world.water, C = world.canopy;
  const lcAt = (x, z) => { const j = Math.round((x - T.x0) / T.dx), i = Math.round((z - T.z0) / T.dz); return i < 0 || j < 0 || i >= LC.rows || j >= LC.cols ? 0 : LC.classes[i * LC.cols + j]; };
  const waterAt = (x, z) => { if (!W?.mask) return 0; const j = Math.round((x - W.x0) / W.dx), i = Math.round((z - W.z0) / W.dz); return i < 0 || j < 0 || i >= W.size || j >= W.size ? 0 : W.mask[i * W.size + j]; };
  const coverAt = (x, z) => { if (!C) return 0; const j = Math.round((x - C.x0) / C.dx), i = Math.round((z - C.z0) / C.dz); return i < 0 || j < 0 || i >= C.rows || j >= C.cols ? 0 : C.cover[i * C.cols + j]; };
  // Bilinear on the 5 m rasters, so the density has no pixel steps under the blades.
  const bil = (arr, ch, nch, x, z) => {
    const fj = (x - vegmap.x0) / vegmap.dx, fi = (z - vegmap.z0) / vegmap.dz;
    const j = Math.floor(fj), i = Math.floor(fi), u = fj - j, v = fi - i;
    if (i < 0 || j < 0 || i >= vegmap.rows - 1 || j >= vegmap.cols - 1) return 0;
    const at = (a, b) => arr[((i + a) * vegmap.cols + j + b) * nch + ch];
    return ((at(0, 0) * (1 - u) + at(0, 1) * u) * (1 - v) + (at(1, 0) * (1 - u) + at(1, 1) * u) * v) / 255;
  };
  const ALL = Q.get("grassAll") === "1", MOWN = (Q.get("grassMown") ?? "0.75,0.04,50,0.6,0.4,1,0.15").split(",").map(Number);   // normal lean to up, blade width (x spacing), reach (m), tip width share, soft edge share, arch, dryness scale
  let cover = coverWindow(WIN, fillCover);
  let centre = null;
  const stats = { rebuilds: 0, rebuildMs: 0, drawn: false };
  /** Away from a photograph the land cover says where grass grows (data/made.js): all but on a runway, and not under the trees. */
  const SWARD = { 71: [0.95, 0.35], 81: [0.95, 0.3], 82: [0.45, 0.6], 52: [0.5, 0.6], 22: [0.7, 0.15], 31: [0.03, 0.9], 95: [0.8, 0.5], 90: [0.6, 0.4], 41: [0.25, 0.3] };
  function fillMade(D, x0, z0, side) {
    const near = world.made.strips.filter(([ax, az, ux, uz, L, half]) => { const r = side * TEXEL, x = x0 + r / 2 - ax, z = z0 + r / 2 - az, s = Math.min(L, Math.max(0, x * ux + z * uz)); return Math.hypot(x - s * ux, z - s * uz) < r + half; });
    for (let i = 0; i < side; i++) for (let j = 0; j < side; j++) {
      const x = x0 + j * TEXEL, z = z0 + i * TEXEL, k = i * side + j, lc = lcAt(x, z), [dens, dry] = SWARD[lc] ?? [0, 0];
      const bare = near.some(([ax, az, ux, uz, L, half]) => { const u = x - ax, v = z - az, s = u * ux + v * uz; return s > -60 && s < L + 60 && Math.abs(u * uz - v * ux) < half + 4; });
      D[4 * k] = bare ? 0 : Math.round(dens * (1 - 0.9 * Math.min(1, coverAt(x, z))) * 255); D[4 * k + 1] = Math.round(dry * 255); D[4 * k + 2] = lc === 71 || lc === 81 || lc === 52 || lc === 95 ? 255 : lc === 82 ? 115 : 0; D[4 * k + 3] = 255;
    }
  }
  function fillCover(D, x0, z0, side) {
    if (world.made) return fillMade(D, x0, z0, side);
    if (!vegmap) { D.fill(0); return; }      // (the flight began elsewhere, and the photograph's own map was not read)
    for (let i = 0; i < side; i++) for (let j = 0; j < side; j++) {
      const x = x0 + j * TEXEL, z = z0 + i * TEXEL, k = i * side + j;
      const ndvi = bil(vegmap.ndvi, 0, 1, x, z) * 1.2 - 0.2, crown = bil(vegmap.data, vegmap.crown, vegmap.channels, x, z);
      const lc = lcAt(x, z), wet = waterAt(x, z) > 60;
      // Turf from about NDVI 0.2 (thin, dormant) to 0.55 (dense); none under crowns (the litter floor) or in water.
      let dens = Math.min(1, Math.max(0, (ndvi - 0.12) / 0.4)) * (1 - Math.min(1, Math.max(0, (crown - 0.35) / 0.4))) * (wet ? 0 : 1);
      if (coverAt(x, z) > 0.8 && crown > 0.5) dens = 0;
      if (ALL) dens = 1;
      const meadow = lc === 71 || lc === 81 || lc === 52 || lc === 90 || lc === 95 ? 1 : lc === 82 ? 0.45 : 0;
      // Dryness: low NDVI in a green month means a thin or browning sward; autumn meadows are straw.
      const dry = Math.min(1, Math.max(0, (0.55 - ndvi) / 0.4)) * 0.7 + meadow * 0.35;
      D[4 * k] = Math.round(dens * 255); D[4 * k + 1] = Math.round(Math.min(1, dry) * 255); D[4 * k + 2] = Math.round(meadow * 255); D[4 * k + 3] = 255;
    }
  }
  function rebuild(cx, cz) {
    const t0 = performance.now(), x0 = cx - (WIN / 2) * TEXEL, z0 = cz - (WIN / 2) * TEXEL;
    stats.meanDensity = cover.read(x0 / TEXEL, z0 / TEXEL);
    device.queue.writeTexture({ texture: dT }, cover.output, { bytesPerRow: WIN * 4 }, [WIN, WIN]);
    GUd.set([x0, z0, 1 / TEXEL, WIN], 0);
    centre = [cx, cz]; stats.rebuilds++; stats.rebuildMs = performance.now() - t0;
  }
  const MAXD = Number(Q.get("grassR") ?? S0 * 2 ** (LEVELS - 1) * SIDE / 2 * 0.98);
  let draw = false, first = !!ctx.late;   // arriving beside a flight, the first window is made over a few frames and not in one
  const LVd = new Float32Array(4 * LEVELS);
  return {
    stats,
    /** The region is another one: what grows about the eye is looked up again. */
    setRegion() { cover = coverWindow(WIN, fillCover); centre = null; first = true; },
    update(eye) {
      const agl = eye[1] - groundAt(eye[0], eye[2]);
      // Start warming during descent before the blades become visible.
      const warm = agl < 300 && cover.warm(eye[0] / TEXEL, eye[2] / TEXEL, first ? 24 : 6);
      draw = agl < 220 && !(first &&= !warm);
      stats.drawn = draw;
      if (!draw) return;
      if (!centre || Math.max(Math.abs(eye[0] - centre[0]), Math.abs(eye[2] - centre[1])) > WIN * TEXEL / 4) rebuild(Math.round(eye[0] / 8) * 8, Math.round(eye[2] / 8) * 8);
      GUd.set([MOWN[6] ?? 0.4, MAXD, MOWN[0], MOWN[1], MOWN[2] ?? 50, MOWN[3] ?? 0.15, MOWN[4] ?? 0, MOWN[5] ?? 1], 4);
      device.queue.writeBuffer(guB, 0, GUd);
      for (let l = 0; l < LEVELS; l++) {
        const s = S0 * 2 ** l, snap = 2 * s, inner = l === 0 ? 0 : S0 * 2 ** (l - 1) * SIDE / 2 - S0 * 2 ** (l - 1);
        LVd.set([Math.round(eye[0] / snap) * snap, Math.round(eye[2] / snap) * snap, s, inner], 4 * l);
      }
      device.queue.writeBuffer(lvB, 0, LVd);
      device.queue.writeBuffer(args, 0, initial);
    },
    encodeCull(enc) {
      if (!draw) return;
      // The drawn ground moves with the clipmap's levels (terrain.update ran before this): re-derive every frame.
      const cp = enc.beginComputePass({ timestampWrites: ctx.prof?.writes("grass-height") });
      cp.setPipeline(hPipe); cp.setBindGroup(0, hg); cp.setBindGroup(1, ground.group); cp.dispatchWorkgroups(WIN / 8, WIN / 8); cp.end();
      const cc = enc.beginComputePass({ label: "grass compact", timestampWrites: ctx.prof?.writes("grass-cull") });
      cc.setPipeline(compact); cc.setBindGroup(0, g0); cc.setBindGroup(1, g1);
      cc.setBindGroup(2, cg);
      cc.dispatchWorkgroups(Math.ceil(CELLS * LEVELS / 128));
      cc.end();
    },
    draw(pass) {
      if (!draw) return;
      pass.setPipeline(pipe); pass.setBindGroup(0, g0); pass.setBindGroup(1, g1);
      pass.setBindGroup(2, g2);
      pass.setVertexBuffer(0, visible);
      pass.setIndexBuffer(quads, "uint16");
      pass.drawIndexedIndirect(args, 0);
    },
  };
}
