// The far forest: beyond the range of tree instances the canopy is a surface, not objects. A camera-centred grid
// (three nested levels, 30 / 60 / 120 m) is lifted to the lidar canopy height over the ground, and every pixel of it is
// shaded as the crowns that stand there: a jittered lattice of crown domes whose size follows the canopy height and
// whose presence follows the crown cover (a relief of individual crowns: each has its own height, a round top, flanks
// that fall into the gaps between crowns, and a view-dependent parallax step so gaps close at grazing angles as they do
// in a real canopy). Each crown takes its species from the SAME stand model as the instances (place.js: the hash and
// the noise are ported bit for bit), its colour from the same pigment model and date, and writes the same leaf material,
// with the beam through the crown computed analytically for a dome and the neighbour toward the sun tested for shade.
// So the sheet matches the impostors statistically (species mix, colour distribution, crown size, light and dark
// sides), and they cross-fade by dither over the last `range2.x` metres of impostor range.
import { breathe } from "../../../gfx/turns.js";
import { shader, renderPipeline } from "../gpu.js";
import { GBUF_WGSL, PHOTO_WGSL, WOOD_WGSL } from "../terrain.js";
import { SPECIES_INDEX, BIOMES } from "./species.js";
import { vegCommon, FRAME_BINDING, MAT_LEAF } from "./shaders.js";
import { regionBounds, REGION_EDGE_WGSL } from "./edge.js";
import { groundWGSL, groundGroup } from "./ground.js";
import { clipGrid, drawGrid } from "../clip-grid.js";
import { canopyMask } from "./mask.js";
import { canopyBytes } from "./place.js";

const N = 384;   // cells per side of a level

const canopyWGSL = (c, mixes) => vegCommon(c) + GBUF_WGSL + FRAME_BINDING + REGION_EDGE_WGSL + groundWGSL(3) + PHOTO_WGSL(2) + WOOD_WGSL + /* wgsl */`
struct CanU {
  canopy: vec4f,   // x0, z0 of cell (0, 0), 1/dx, 1/dz
  ground: vec4f,   // the height grid: x0, z0, 1/dx, 1/dz
  sizes: vec4f,    // canopy cols, rows, ground cols, rows
  misc: vec4f,     // the region's bounds (min x, z, max x, z): edge.js
}
struct Level { centre: vec2f, spacing: f32, inner: f32 }
@group(1) @binding(0) var<uniform> V: VegU;
@group(1) @binding(1) var<uniform> SP: array<Species, NS>;
@group(1) @binding(2) var<uniform> CU: CanU;
@group(1) @binding(3) var canT: texture_2d<f32>;
@group(1) @binding(4) var canS: sampler;
@group(1) @binding(5) var groundT: texture_2d<f32>;
@group(1) @binding(6) var maskT: texture_2d<f32>;
@group(1) @binding(7) var<uniform> MK: vec4f;   // the footprint mask (mask.js): x0, z0, 1 / metres per texel, on (1) or off (0)
@group(1) @binding(8) var<uniform> L: Level;

// place.js hash and noise2, exactly (integer hash, so the stands here are the stands of the instances).
fn ihash(a: i32, b: i32) -> f32 {
  var h = (bitcast<u32>(a) * 374761393u) ^ (bitcast<u32>(b) * 668265263u);
  h = (h ^ (h >> 13u)) * 1274126177u;
  return f32(h ^ (h >> 16u)) / 4294967296.0;
}
fn noise2(p: vec2f, s: i32) -> f32 {
  let i = vec2i(floor(p)); let f = p - floor(p); let u = f * f * (3.0 - 2.0 * f);
  let a = ihash(i.x + s * 7919, i.y); let b = ihash(i.x + 1 + s * 7919, i.y); let c = ihash(i.x + s * 7919, i.y + 1); let d = ihash(i.x + 1 + s * 7919, i.y + 1);
  return a + (b - a) * u.x + (c - a) * u.y + (a - b - c + d) * u.x * u.y;
}
${mixes}
fn speciesOf(xz: vec2f, r: f32, klass: i32) -> u32 {
  var MR = MIX_RANGE; var MX = MIX;
  let range = MR[klass];
  var total = 0.0; var w: array<f32, 8>;
  for (var k = 0; k < range.y; k++) {
    let m = MX[range.x + k]; let s = i32(m.x);
    let n = noise2(xz / 330.0, s + 1) * 0.6 + noise2(xz / 90.0, s + 31) * 0.4;
    w[k] = m.y * exp((n - 0.5) * 5.0); total += w[k];
  }
  var t = r * total;
  for (var k = 0; k < range.y; k++) { t -= w[k]; if (t <= 0.0) { return u32(MX[range.x + k].x); } }
  return u32(MX[range.x + range.y - 1].x);
}
fn groundAt(xz: vec2f) -> f32 {
  let p = clamp((xz - CU.ground.xy) * CU.ground.zw, vec2f(0.0), CU.sizes.zw - 1.001);
  let i = vec2i(floor(p)); let f = p - floor(p);
  let a = textureLoad(groundT, i, 0).r; let b = textureLoad(groundT, i + vec2i(1, 0), 0).r; let c = textureLoad(groundT, i + vec2i(0, 1), 0).r; let d = textureLoad(groundT, i + vec2i(1, 1), 0).r;
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}
/** Canopy at xz: top height (m), cover 0..1, evergreen evidence 0..1; zero outside the grid. */
fn canopyAt(xz: vec2f) -> vec3f {
  let uv = ((xz - CU.canopy.xy) * CU.canopy.zw + 0.5) / CU.sizes.xy;
  if (any(uv < vec2f(0.0)) || any(uv > vec2f(1.0))) { return vec3f(0.0); }
  let c = textureSampleLevel(canT, canS, uv, 0.0);
  return vec3f(c.r * 63.0, c.g, c.b);
}
/** Road and building footprint coverage 0..1 at xz (mask.js), bilinear. */
fn footprint(xz: vec2f) -> f32 {
  if (MK.w < 0.5) { return 0.0; }
  let d = vec2f(textureDimensions(maskT));
  return textureSampleLevel(maskT, canS, ((xz - MK.xy) * MK.z) / d, 0.0).r;
}
const GAP_OPEN: f32 = ${Number(c.gapOpen ?? 0.55).toFixed(3)};
fn sheetLift(c: vec3f) -> f32 { return c.x * 0.8 * smoothstep(0.12, 0.5, c.y); }

struct COut {
  @builtin(position) pos: vec4f,
  @location(0) cur: vec4f,
  @location(1) prev: vec4f,
  @location(2) xz: vec2f,
  @location(3) rel: vec3f,
}
@vertex fn vs(@builtin(vertex_index) vi: u32) -> COut {
  var o: COut;
  let n1 = ${N + 1}u;
  let g = vec2f(f32(vi % n1), f32(vi / n1)) - ${N / 2}.0;
  let xz = L.centre + g * L.spacing;
  let c = canopyAt(xz);
  // On the ground as the terrain draws it (ground.js): 3-8 km out its cells are 32-64 m and bridge the valleys the
  // full-resolution grid follows; the sheet on that grid showed the bare ground between it and the crowns' fringe.
  let world = vec3f(xz.x, drawnGroundH(xz, 0.0) + 1.0 + sheetLift(c), xz.y);
  let rel = curve(world - F.camPos.xyz);
  o.pos = F.viewProj * vec4f(rel, 1.0);
  o.cur = F.viewProjNJ * vec4f(rel, 1.0);
  o.prev = F.prevViewProj * vec4f(curve(world - F.prevCamPos.xyz), 1.0);
  o.xz = xz; o.rel = rel;
  // Where the sheet has not begun, or a finer level lies, fs throws every dot away. A corner more than two cells inside either has only triangles that are
  // all thrown away: it goes out of the picture and they are not begun. (A triangle with one such corner, drawn askew, still has all of its xz inside.)
  let q = abs(g * L.spacing); let deep = 2.0 * L.spacing;
  if (distance(xz, F.camPos.xz) < V.range.w - V.range2.x - deep || max(q.x, q.y) < L.inner - deep) { o.pos = vec4f(0.0, 0.0, -1.0, 1.0); }
  return o;
}

struct Crown { z: f32, n: vec3f, id: vec2i, r: f32, hit: f32, dome: f32, th: f32 }
/** The crown surface at xz, heights relative to the canopy top H: the highest dome over the point, or the gap floor. */
fn crownField(xz: vec2f, H: f32, cover: f32) -> Crown {
  let cell = 8.0;
  let p = xz / cell; let ip = vec2i(floor(p));
  var best: Crown; best.z = -0.85 * H; best.n = vec3f(0.0, 1.0, 0.0); best.hit = 0.0; best.dome = 0.0; best.r = 4.0; best.id = ip; best.th = H;
  let presence = sat(cover * 1.2);
  for (var dy = -1; dy <= 1; dy++) { for (var dx = -1; dx <= 1; dx++) {
    let c = ip + vec2i(dx, dy);
    if (ihash(c.x, c.y) > presence) { continue; }
    let j = vec2f(ihash(c.x * 3 + 17, c.y), ihash(c.x, c.y * 3 + 29));
    let centre = (vec2f(c) + 0.15 + 0.7 * j) * cell;
    let th = H * (0.68 + 0.32 * ihash(c.x + 101, c.y + 57));
    let r = (1.2 + 0.19 * th) * (0.75 + 0.65 * ihash(c.x + 211, c.y + 91));   // old crowns and the small ones between them (place.js)
    let dv = (xz - centre) / r; let q = dot(dv, dv);
    if (q >= 1.0) { continue; }
    // No crown stands on a road or a house (its edge may reach over one, as real crowns do).
    if (footprint(centre) > 0.35) { continue; }
    let s = sqrt(1.0 - q);
    let z = th - H - (1.0 - s) * r * 1.25;
    if (z > best.z) { best.z = z; best.n = normalize(vec3f(dv.x, s * 0.85 + 0.08, dv.y)); best.id = c; best.r = r; best.hit = 1.0; best.dome = s; best.th = th; }
  } }
  return best;
}
@fragment fn fs(i: COut) -> GOut {
  let dn = ign(i.pos.xy, F.misc.y);
  let dxz = distance(i.xz, F.camPos.xz);
  let gx = dpdx(i.xz); let gy = dpdy(i.xz);
  // The sheet takes over from the impostors across the last band of their range (complementary dither).
  // Toward the edge of the data it thins out as the ground turns to the far field (edge.js, terrain.js wC).
  let t = smoothstep(V.range.w - V.range2.x, V.range.w, dxz) * regionEdgeW(i.xz, CU.misc);
  if (dn > t || t <= 0.0) { discard; return GOut(); }
  // A coarser level is not drawn where the finer one is.
  let q = abs(i.xz - L.centre);
  if (max(q.x, q.y) < L.inner) { discard; return GOut(); }
  let c = canopyAt(i.xz);
  if (c.x < 3.0 || c.y < 0.12) { discard; return GOut(); }
  // (Read only here: 97 of 100 fragments of the sheet have gone by now.)
  let ph = roofPhoto(i.xz, gx, gy);
  // Where the photograph plainly shows a road, a roof or a lawn, no wood stands (the canopy grid's cells are 15 m).
  if (ph.a > 0.5 && woodOpen(ph.rgb) > ign(i.pos.yx + 31.0, F.misc.y)) { discard; return GOut(); }
  let H = c.x; let cover = c.y;
  let Vv = normalize(-i.rel);
  let px = length(i.rel) * F.proj.y * 2.0 / F.res.y;   // metres a pixel, across the view
  // Past two to five metres a pixel no crown can be drawn, only averaged: the wood is the photograph's own colour and mottling there.
  let mass = smoothstep(2.2, 6.0, px) * ph.a;
  let summer = 1.0 - max(smoothstep(300.0, 330.0, V.season.x), 1.0 - smoothstep(115.0, 140.0, V.season.x));
  // (The photograph's texels are 5 to 7 m, soft where a pixel is finer than that: the groups of crowns, 12 and 31 m, are put back as far as the pixel holds them.)
  let fp = px * inverseSqrt(max(Vv.y, 0.05)); let groups = (vnoise(i.xz / 12.0) - 0.5) * (1.0 - smoothstep(0.4, 1.2, fp / 12.0)) + 0.8 * (vnoise(i.xz / 31.0 + 7.0) - 0.5) * (1.0 - smoothstep(0.4, 1.2, fp / 31.0));
  let look = mix(woodBare(ph.rgb), woodLook(ph.rgb), summer) * exp2(1.3 * groups);
  // Without leaves a crown is no dome with a lit and a dark side but a haze of twigs over the next one: hardly any relief is left.
  let soft = max(mass, 0.85 * (1.0 - summer) * ph.a);
  // Relief: where the view ray, entering at the sheet, meets the crown surface (two secant steps).
  let zs = sheetLift(c) - H;
  let slope = Vv.xz / max(Vv.y, 0.22);
  var xz = i.xz;
  var cr: Crown; cr.id = vec2i(floor(xz / 8.0)); cr.n = vec3f(0.0, 1.0, 0.0); cr.hit = 1.0; cr.dome = 0.8; cr.r = 4.0; cr.th = H;   // (all photograph: no crown is looked for)
  if (mass < 1.0) {
    cr = crownField(xz, H, cover);
    xz = i.xz - slope * (zs - cr.z) * 0.6;
    cr = crownField(xz, H, cover);
    xz = i.xz - slope * (zs - cr.z) * 0.85;
    cr = crownField(xz, H, cover);
  }
  // Between crowns, the ground shows (and the roads and buildings drawn on it): on the footprints of roads and houses,
  // and where the cover is thin (the edges of clearings and yards, where the gap floor is open ground in the sun). The
  // dark gap floor held at the lifted sheet's height made a dark moat round every clearing, stepped by the 15 m
  // canopy grid (veg notebook r28). Under closed canopy the floor stays (the terrain there is not in the crowns' shade).
  if (cr.hit < 0.5 && (footprint(xz) > 0.5 || cover < GAP_OPEN)) { discard; return GOut(); }
  var o: GOut;
  o.motion = vec4f(motionOf(i.cur, i.prev), 0.0, 0.0);
  if (cr.hit < 0.5) {
    // Between crowns: the understory in deep shade.
    o.albedo = vec4f(mix(vec3f(0.035, 0.03, 0.02), look * mix(0.5, 1.0, soft), ph.a), 0.9);
    o.normal = vec4f(0.0, 1.0, 0.0, 0.0);
    o.mat = vec4f(0.0, 0.22, 0.0, 0.5);
    return o;
  }
  let h1 = ihash(cr.id.x + 7, cr.id.y + 3); let h2 = ihash(cr.id.x + 13, cr.id.y + 5); let h3 = ihash(cr.id.x + 23, cr.id.y + 11); let h4 = ihash(cr.id.x + 31, cr.id.y + 19);
  let centre = (vec2f(cr.id) + 0.5) * 8.0;
  let ever = h1 < mix(0.02, 0.45, c.z);
  var klass = 0; if (ever) { klass = 1; } else if (cover < 0.5) { klass = 2; }
  let species = speciesOf(centre, h2, klass);
  let sp = SP[species];
  let late = (noise2(centre / 420.0, 77) - 0.5) * 14.0 + (h3 - 0.5) * 12.0;
  // Spray-scale variation inside the crown (what the impostor's texels carry), fading with the footprint.
  let fine = 1.0 - smoothstep(0.6, 2.5, px);
  let lr = mix(0.5, vnoise(xz * 0.7 + vec2f(h1 * 31.0)), 0.6 + 0.4 * fine);
  let sunny = mix(0.45, 1.0, cr.dome);
  let pg = leafPigments(sp, V.season.x, late, sunny, lr, pow(h4, 1.7), 0.9 + 0.3 * h3);
  let clump = vnoise(xz * 0.9 + 3.0) * 0.6 + vnoise(xz * 2.3 + 11.0) * 0.4;
  var N = normalize(cr.n + (vec3f(vnoise(xz * 1.1), 0.5, vnoise(xz * 1.1 + 19.0)) - 0.5) * 0.7 * fine);
  if (pg.present < 0.5 || (summer < 0.5 && sp.fall.w <= 0.5)) {
    // A bare crown: twigs against the floor.
    o.albedo = vec4f(mix(mix(vec3f(0.05, 0.04, 0.03), sp.bark.rgb, 0.5) * (0.7 + 0.6 * clump), look * mix(0.8 + 0.4 * h3, 1.0, mass), soft), 0.9);
    o.normal = vec4f(normalize(mix(N, vec3f(0.0, 1.0, 0.0), 0.85 * soft)), 0.0);
    o.mat = vec4f(0.0, mix(mix(0.4, 0.9, cr.dome), 0.75, soft), 0.0, 0.5);
    return o;
  }
  // The sun through this crown (a dome of uniform leaf-area density), and the neighbour toward the sun.
  let sun = F.sunDir.xyz;
  let ndl = dot(cr.n, sun);
  var beam = exp(-0.55 * cr.r * max(-ndl, 0.0)) * mix(0.75, 1.0, sat(ndl * 2.0 + 0.5));
  let sh = normalize(sun.xz + vec2f(1e-4, 0.0));
  if (mass < 1.0) {
    let reach = cr.r * 1.6;
    let nb = crownField(xz + sh * reach, H, cover);
    let rise = sun.y / max(length(sun.xz), 1e-3) * reach;
    beam *= mix(1.0, 0.3, smoothstep(0.0, 2.5, nb.z - (cr.z + rise)));
  }
  // The tree's own tone and the wood's (shaders.js crownTint, from the photograph as the single trees have it), then the photograph.
  var tint = crownTint(vec2f(0.5), h4);
  if (ph.a > 0.5) { tint = crownTint(woodTone(ph.rgb), h4); }
  let alb = winterGreen(leafRefl(pg.load), sp, V.season.x) * tint * (0.62 + 0.5 * clump * fine + 0.25 * (1.0 - fine));
  o.albedo = vec4f(mix(alb, look, mass * summer), 0.82);
  o.normal = vec4f(normalize(mix(N, vec3f(0.0, 1.0, 0.0), 0.75 * mass)), ${MAT_LEAF}.0);
  // a: 1 - the sky reaching a leaf's back through the dome behind it along the view (lighting.js leaf branch).
  o.mat = vec4f(mix(beam, 0.75, mass), mix(mix(0.32, 1.0, cr.dome * cr.dome), 0.75, mass), 0.8 * (1.0 - mass), 1.0 - exp(-0.55 * cr.r * (0.3 + 1.4 * cr.dome)));
  return o;
}`;

export async function createCanopy(ctx, { cfg, biome, shared, WGSL }) {
  const { gpu, world, GB } = ctx, { device } = gpu, C = world.canopy, T = world.terrain;
  if (!C || !T) return null;
  // Species mixes as WGSL tables: class 0 upland, 1 conifer, 2 open ground (yards).
  const B = BIOMES[biome].canopy, classes = [B.upland, B.conifer, B.yard], rows = [], ranges = [];
  for (const mix of classes) { ranges.push([rows.length, Math.min(8, Object.keys(mix).length)]); for (const [id, w] of Object.entries(mix).slice(0, 8)) rows.push(`vec2f(${SPECIES_INDEX[id]}.0, ${w.toFixed(3)})`); }
  const mixes = `const MIX = array<vec2f, ${rows.length}>(${rows.join(", ")});\nconst MIX_RANGE = array<vec2i, 3>(${ranges.map((r) => `vec2i(${r[0]}, ${r[1]})`).join(", ")});`;
  WGSL.canopy = canopyWGSL({ ...cfg, gapOpen: Number(ctx.Q.get("vegGap") ?? 0.55) }, mixes);
  const mod = await shader(gpu, "veg canopy", WGSL.canopy);

  let canT = null;
  const put = (can) => {
    if (canT?.width !== C.cols || canT.height !== C.rows) { canT?.destroy(); canT = device.createTexture({ label: "veg canopy grid", format: "rgba8unorm", size: [C.cols, C.rows], usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST }); }
    device.queue.writeTexture({ texture: canT }, can, { bytesPerRow: C.cols * 4 }, [C.cols, C.rows]);
  };
  put(await canopyBytes(C, ctx.turn));
  await breathe(ctx.turn);
  const place = () => new Float32Array([C.x0, C.z0, 1 / C.dx, 1 / C.dz, T.x0, T.z0, 1 / T.dx, 1 / T.dz, C.cols, C.rows, T.cols, T.rows, ...regionBounds(world)]);
  const cuB = device.createBuffer({ size: 64, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  device.queue.writeBuffer(cuB, 0, place());
  // Road and building footprints (mask.js): ?vegMask=0 to draw the sheet over them as before.
  let M = ctx.Q.get("vegMask") === "0" || world.made ? null : await canopyMask(ctx, C).catch((e) => { console.warn("veg mask:", e); return null; });
  let maskT = M ? M.texture : device.createTexture({ label: "veg canopy footprints (none)", format: "r8unorm", size: [1, 1], usage: GPUTextureUsage.TEXTURE_BINDING });
  const mkB = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  device.queue.writeBuffer(mkB, 0, new Float32Array(M ? [M.x0, M.z0, 1 / M.res, 1] : [0, 0, 1, 0]));
  const LEVELS = [30, 60, 120], lvlU = new Float32Array(LEVELS.length * 64), lvlB = device.createBuffer({ size: lvlU.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  // The fragment test rejects the interior of the previous level.
  // Keep a full cell along its boundary for interpolation roundoff.
  const full = clipGrid(N / 2), ring = clipGrid(N / 2, N / 4 - 5);
  let idx = new Uint32Array(full.indices.length + ring.indices.length);
  idx.set(full.indices); idx.set(ring.indices, full.indices.length);
  const ib = device.createBuffer({ size: idx.byteLength, usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST });
  const indexBytes = idx.byteLength;
  device.queue.writeBuffer(ib, 0, idx); full.indices = ring.indices = null; idx = null;

  const VF = GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT;
  const bgl1 = device.createBindGroupLayout({ entries: [
    { binding: 0, visibility: VF, buffer: {} }, { binding: 1, visibility: VF, buffer: {} }, { binding: 2, visibility: VF, buffer: {} },
    { binding: 3, visibility: VF, texture: {} }, { binding: 4, visibility: VF, sampler: {} }, { binding: 5, visibility: VF, texture: { sampleType: "unfilterable-float" } },
    { binding: 6, visibility: VF, texture: {} }, { binding: 7, visibility: VF, buffer: {} }, { binding: 8, visibility: VF, buffer: { hasDynamicOffset: true, minBindingSize: 16 } }] });
  const lin = device.createSampler({ magFilter: "linear", minFilter: "linear" });
  // (The ground is the terrain's own copy of it, the same posts.)
  const bind = () => device.createBindGroup({ layout: bgl1, entries: [{ binding: 0, resource: { buffer: shared.vegB } }, { binding: 1, resource: { buffer: shared.spB } }, { binding: 2, resource: { buffer: cuB } }, { binding: 3, resource: canT.createView() }, { binding: 4, resource: lin }, { binding: 5, resource: ctx.terrain.regionHeights.createView() }, { binding: 6, resource: maskT.createView() }, { binding: 7, resource: { buffer: mkB } }, { binding: 8, resource: { buffer: lvlB, size: 16 } }] });
  let g1 = bind();
  const ground = groundGroup(device, ctx.terrain, GPUShaderStage.VERTEX);
  const pipe = await renderPipeline(device, { label: "veg canopy", layout: device.createPipelineLayout({ bindGroupLayouts: [shared.bgl0, bgl1, ctx.terrain.photo.layout, ground.layout] }),
    vertex: { module: mod, entryPoint: "vs" }, fragment: { module: mod, entryPoint: "fs", targets: GB.map((format) => ({ format })) },
    primitive: { topology: "triangle-list", cullMode: "none" }, depthStencil: { format: "depth32float", depthWriteEnabled: true, depthCompare: "greater" } });
  return {
    bytes: C.cols * C.rows * 4 + indexBytes + (M ? M.bytes : 0),
    mask: M ? { ms: Math.round(M.ms), size: [M.W, M.H], lines: M.lines, buildings: M.buildings, triangles: M.triangles } : null,
    /** The region is another one. `can`: its woods as this file's texture (canopyBytes); the roads and roofs in the mask were the last one's. */
    setRegion(can) {
      put(can); device.queue.writeBuffer(cuB, 0, place());
      if (M) { M.texture.destroy(); M = null; maskT = device.createTexture({ label: "veg canopy footprints (none)", format: "r8unorm", size: [1, 1], usage: GPUTextureUsage.TEXTURE_BINDING }); device.queue.writeBuffer(mkB, 0, new Float32Array([0, 0, 1, 0])); }
      g1 = bind();
    },
    update(eye) {
      LEVELS.forEach((s, k) => {
        const cx = Math.round(eye[0] / (2 * s)) * 2 * s, cz = Math.round(eye[2] / (2 * s)) * 2 * s;
        // The hole in level k is the extent of level k - 1 less a cell of overlap.
        lvlU.set([cx, cz, s, k === 0 ? 0 : LEVELS[k - 1] * (N / 2 - 8)], k * 64);
      });
      device.queue.writeBuffer(lvlB, 0, lvlU);
    },
    draw(pass, g0, view) {
      pass.setPipeline(pipe); pass.setBindGroup(0, g0); pass.setBindGroup(2, ctx.terrain.photo.group); pass.setBindGroup(3, ground.group); pass.setIndexBuffer(ib, "uint32");
      for (let k = 0; k < LEVELS.length; k++) {
        pass.setBindGroup(1, g1, [k * 256]);
        drawGrid(pass, k ? ring : full, view, lvlU[k * 64], lvlU[k * 64 + 1], LEVELS[k], 0, k ? full.count : 0);
      }
    },
  };
}
