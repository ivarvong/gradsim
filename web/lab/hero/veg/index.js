// Vegetation module for the hero renderer (README "Modules"): `createVegetation(ctx)` -> { update, drawShadow,
// drawGBuffer, stats, setDate, setWind, ... }. See veg/README.md for the design and the data it expects.
//
// Per frame: one compute pass tests every tree instance against the camera frustum and each shadow cascade, picks its
// level of detail and appends its index to a bucket per (view, form, level); the draws are indirect, one per bucket.
import { breathe } from "../../../gfx/turns.js";
import { shader, computePipeline, renderPipeline } from "../gpu.js";
import { SPECIES, biomeOf, speciesTable, seasonDay, SP_FLOATS } from "./species.js";
import { VERTEX_BYTES, DENSITY_GRID } from "./grow.js";
import { growForest, joinShares, TILES } from "./forest.js";
import { prepareAsset } from "../../../gfx/jobs.js";
import { cullWGSL, meshWGSL } from "./shaders.js";
import { createImpostors, OUTLINE } from "./impostor.js";
import { createBlocks } from "./blocks.js";
import { createLive } from "./live.js";
import { createCanopy } from "./canopy.js";
import { placeLidarTrees, makeTileSource, makeUnderSource, TILE_CAP, INST_FLOATS } from "./place.js";
import { loadVegMap } from "./vegmap.js";
import { createGrass } from "./grass.js";
import { groundGroup } from "./ground.js";
import { traceVeg } from "./trace.js";
import { createStand } from "./stand.js";
import { FIT } from "../fit.js";

export const WGSL = {};   // filled at start (the shaders are specialised by species and form counts)

export { formsFor } from "./forest.js";

function forestOptions({ world, frame, Q }) {
  const site = { lat: frame?.lat0 ?? 41.067, lon: frame?.lon0 ?? -73.708, elevation: 120 };
  const biome = Q.get("biome") ?? world.biome ?? biomeOf(site);
  const size = Q.get("q") === "high" ? 256 : Number(Q.get("vegAtlas") ?? 512);
  return { site, biome, size, clump: Number(Q.get("vegClump") ?? 1), views: Number(Q.get("impV") ?? (Q.get("q") === "high" ? 6 : 7)) };
}

/** The trees grown and their leaves painted, in workers side by side (forest.js growShare). null: here, in createVegetation. */
export async function prepareVegetation(ctx) {
  const of = 3, shares = await Promise.all(Array.from({ length: of }, (_, share) => prepareAsset("vegetation", { ...forestOptions(ctx), share, of }, "vegetation " + share)));
  return shares.every(Boolean) ? joinShares(shares) : null;
}

export async function createVegetation(ctx, prepared = null) {
  const { gpu, frameBuffer, shadowFrames, GB, world, objects, groundAt, frame, Q } = ctx, { device } = gpu;
  const high = Q.get("q") === "high";
  const t0 = performance.now();
  const options = forestOptions(ctx), { site, biome, size } = options;
  let { forms, atlas, growMs, atlasMs } = prepared ?? growForest(options);
  const NF = forms.length, NS = SPECIES.length;
  let nv = 0, ni = 0;
  const indicesOf = (f) => [f.mesh.indices0, f.mesh.indices1, f.mesh.indices2, f.mesh.indices3, f.mesh.indices4], LODS = 5;
  for (const f of forms) { f.base = nv; f.first = indicesOf(f).map((I) => { const at = ni; ni += I.length; return at; }); f.first0 = f.first[0]; nv += f.mesh.count; }
  let VB = new Uint8Array(nv * VERTEX_BYTES), IB = new Uint32Array(ni);
  for (const f of forms) { await breathe(ctx.turn); VB.set(new Uint8Array(f.mesh.vertices), f.base * VERTEX_BYTES); indicesOf(f).forEach((I, l) => IB.set(I, f.first[l])); }
  const mk = (data, usage) => { const b = device.createBuffer({ size: Math.ceil(data.byteLength / 4) * 4, usage: usage | GPUBufferUsage.COPY_DST }); device.queue.writeBuffer(b, 0, data); return b; };
  const meshV = mk(VB, GPUBufferUsage.VERTEX), meshI = mk(IB, GPUBufferUsage.INDEX), meshBytes = [VB.byteLength, IB.byteLength];
  VB = IB = null;
  await breathe(ctx.turn);
  const G = DENSITY_GRID, dens = new Uint8Array(G * G * G * NF);
  forms.forEach((f, k) => dens.set(f.mesh.density, k * G * G * G));
  const densT = device.createTexture({ label: "veg crown density", format: "r8unorm", dimension: "3d", size: [G, G, G * NF], usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
  device.queue.writeTexture({ texture: densT }, dens, { bytesPerRow: G, rowsPerImage: G }, [G, G, G * NF]);
  const formData = new Float32Array(NF * 8);
  forms.forEach((f, k) => {
    const m = f.mesh, rb = Math.hypot(m.extent, m.top / 2);
    f.bound = rb;
    formData.set([m.top, m.extent, m.crownRadius, m.crownBase, f.species, k, rb, m.trunkRadius], k * 8);
  });

  await breathe(ctx.turn);
  // ---- atlas (only the species this biome uses are painted; layers are indexed by species) ----
  const used = new Set(forms.map((f) => f.species));
  const layerOfSpecies = new Map([...used].sort((a, b) => a - b).map((s, k) => [s, k]));
  const tAtlas = performance.now();
  const mipsN = atlas.A[0].length;
  const mkAtlas = (label, src) => {
    const t = device.createTexture({ label, format: "rgba8unorm", size: [size, size, used.size * TILES], mipLevelCount: mipsN, usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
    for (const [s, k] of layerOfSpecies) for (let tile = 0; tile < TILES; tile++) src[k * TILES + tile].forEach((d, m) => device.queue.writeTexture({ texture: t, mipLevel: m, origin: [0, 0, k * TILES + tile] }, d, { bytesPerRow: (size >> m) * 4 }, [size >> m, size >> m, 1]));
    return t;
  };
  forms.forEach((f, k) => { formData[k * 8 + 5] = layerOfSpecies.get(f.species) * TILES; });
  const atlasA = mkAtlas("veg leaf atlas A", atlas.A), atlasN = mkAtlas("veg leaf atlas N", atlas.N);

  await breathe(ctx.turn);
  // ---- instances ----
  // Measured trees first (static); then a pool of tile blocks for the trees derived from the canopy grid around the camera.
  // (A city has few trees to a tile, and an eye high over it looks at parks edge on two miles off, where only standing trees will do.)
  const T = FIT.trees, R = Q.has("treeR") ? Q.get("treeR").split(",").map(Number) : (high ? [45, 190, world.city ? 3600 : 2200] : [70, 300, 3000]).map((r, k) => r * (k < 2 ? T.levels : T.reach));
  // Where L2 (flat cards) takes over from L1 (m): there a leaf card of L1 is about two pixels a triangle at 1,600 lines.
  const R12 = Number(Q.get("treeL2") ?? (high ? 90 : 150) * T.levels);
  // The quality tiers, live (setTier): the levels of detail change where a crown is as many pixels tall as at full scale,
  // and on the low tier the canopy (canopy.js) stands for the trees from nearer.
  const reachOf = { ultra: [1, 1], high: [1, 1], medium: [0.8, 1], low: [0.55, 0.7] };
  let tier = reachOf.high;
  const nLidar = objects.trees?.count ?? 0, tb = objects.trees?.bounds;
  // The NAIP crown-likelihood raster (bake/vegmap.py): trees stand where the photograph shows crowns. Optional.
  let vegmap = ctx.vegmap ?? null;
  if (!vegmap && !world.made && Q.get("vegmap") !== "0" && typeof location !== "undefined") {
    try { vegmap = await loadVegMap(ctx.worldBase ?? new URL("/world/", location.href).href, { frame }); } catch (e) { console.warn("veg: no vegmap:", e.message); }
  }
  const tVegmap = performance.now();
  const src = Q.get("vegTiles") === "0" ? null : makeTileSource(forms, { world, biome, groundAt, skipBox: tb ? [tb[0], tb[2], tb[3], tb[5]] : null, vegmap });
  // Understory and edge mantle: its own source and slots, streamed only as far as small plants are drawn.
  const under = Q.get("vegUnder") === "0" ? null : makeUnderSource(forms, { world, biome, groundAt, vegmap });
  const UNDER_REACH = Number(Q.get("underR") ?? 900 * T.under);
  const TILES_MAX = src ? Math.ceil(Math.PI * (R[2] + 2.5 * src.size) ** 2 / (src.size * src.size)) : 0;
  const UNDER_MAX = under ? Math.ceil(Math.PI * (UNDER_REACH + 2.5 * under.size) ** 2 / (under.size * under.size)) : 0;
  const CAP = nLidar + (TILES_MAX + UNDER_MAX) * TILE_CAP;
  const keepForms = Q.has("pt") || typeof location === "undefined" || /\/lab\//.test(location.pathname);
  let instData = new Float32Array(Math.max(1, CAP) * INST_FLOATS);
  const turn = ctx.turn, placed = await placeLidarTrees(objects.trees, forms, { world, biome, groundAt, out: instData, turn });
  const count = CAP;
  const instB = device.createBuffer({ label: "veg instances", size: instData.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
  // Per instance, the cull's offset of the root to the ground as drawn (ground.js); the draws add it to the root's y.
  const dyB = device.createBuffer({ label: "veg root offsets", size: Math.max(1, CAP) * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
  device.queue.writeBuffer(instB, 0, instData);

  await breathe(turn);
  // ---- buckets: per view (camera, four cascades): form x level, then the impostors in BINS (by distance; for a cascade along the sun) ----
  const VIEWS = 5, BINS = 12, IMP = LODS * NF, PER = IMP + BINS, NB = VIEWS * PER;
  const bucket = new Uint32Array(NB * 2), template = new Uint32Array(NB * 5);
  // Entries a bucket holds. The camera's impostors and L0 are the ones seen at once; the rest are bounded by their range.
  const capOf = (v, b) => (b >= IMP ? (v ? T.lists : 1) * (1 << 16) : T.lists * (v === 0 ? [2048, 16384, 32768, 0, 0][b % LODS] : [0, 2048, 0, 16384, 16384][b % LODS]));
  let total = 0;
  for (let v = 0; v < VIEWS; v++) for (let b = 0; b < PER; b++) {
    const k = v * PER + b, l = b % LODS, f = forms[Math.floor(b / LODS)], cap = Math.min(capOf(v, b), CAP);
    bucket[2 * k] = total; bucket[2 * k + 1] = cap; total += cap;
    if (b >= IMP) template.set([OUTLINE.length, 0, 0, 0, 0], k * 5);
    else template.set([indicesOf(f)[l].length, 0, f.first[l], f.base, 0], k * 5);
  }
  const visB = device.createBuffer({ label: "veg visible", size: Math.max(4, total * 4), usage: GPUBufferUsage.STORAGE });
  const indB = device.createBuffer({ label: "veg indirect", size: template.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.INDIRECT | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC });
  const bucketB = mk(bucket, GPUBufferUsage.STORAGE);
  const readB = device.createBuffer({ size: template.byteLength, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
  const drawU = new Uint32Array(NB * 64);
  for (let v = 0; v < VIEWS; v++) for (let b = 0; b < PER; b++) { const k = v * PER + b; drawU.set([bucket[2 * k], Math.floor(b / LODS), v, b >= IMP ? LODS : b % LODS], k * 64); }
  const drawB = mk(drawU, GPUBufferUsage.UNIFORM);

  // ---- uniforms ----
  const VU = new Float32Array(16), vegB = device.createBuffer({ size: 64, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  // A city keeps its leaves longer: the heat island puts its autumn some 8 to 15 days after the country's (Zhang et al. 2004, "The footprint of
  // urban climates on vegetation phenology"), as two degrees of latitude do by Hopkins' rule.
  const table = speciesTable(site.lat - (world.city ? 2 : 0), site.elevation);
  // And its street trees are planes, honey locusts, lindens and pears, not the country's red maples and oaks: less red in spring and autumn, few dead leaves kept. CHOSEN.
  if (world.city) for (let k = 0; k + SP_FLOATS <= table.length; k += SP_FLOATS) { table[k + 2] *= 0.4; table[k + 10] *= 0.2; }
  const spB = mk(table, GPUBufferUsage.UNIFORM), fmB = mk(formData, GPUBufferUsage.UNIFORM);
  const CU = new Float32Array(4 + 24 + 16 + 4 + 4 + 4 + 4), cullB = device.createBuffer({ size: CU.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const state = {
    day: Q.has("day") ? Number(Q.get("day")) : seasonDay(Q.get("date") ?? (Q.get("sun") === "evening" ? "2026-07-15" : "2026-10-18"), site.lat),
    wind: (Q.get("wind") ?? "250,4,0.6").split(",").map(Number),   // from (deg true), speed m/s, gustiness
    time: 0, prevTime: 0,
  };

  // ---- pipelines ----
  const cfg = { NS, NF, TILES, LEAN: Number(Q.get("vegLean") ?? 0), LIDAR: nLidar, BINS };
  WGSL.cull = cullWGSL(cfg); WGSL.mesh = meshWGSL(cfg);
  const cullMod = await shader(gpu, "veg cull", WGSL.cull), meshMod = await shader(gpu, "veg mesh", WGSL.mesh);
  const VF = GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT;
  const bgl0 = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: VF, buffer: {} }] });
  const bgl1 = device.createBindGroupLayout({ entries: [
    { binding: 0, visibility: VF, buffer: {} }, { binding: 1, visibility: VF, buffer: {} }, { binding: 2, visibility: VF, buffer: {} },
    { binding: 3, visibility: VF, buffer: { type: "read-only-storage" } }, { binding: 4, visibility: VF, buffer: { type: "read-only-storage" } },
    { binding: 5, visibility: VF, texture: { viewDimension: "2d-array" } }, { binding: 6, visibility: VF, texture: { viewDimension: "2d-array" } }, { binding: 7, visibility: VF, sampler: {} },
    { binding: 8, visibility: VF, texture: { viewDimension: "3d" } }, { binding: 9, visibility: VF, sampler: {} },
    { binding: 10, visibility: VF, buffer: { type: "read-only-storage" } }, { binding: 11, visibility: VF, buffer: { type: "read-only-storage" } }] });
  const bgl2 = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: VF, buffer: { hasDynamicOffset: true, minBindingSize: 16 } }] });
  const layout = device.createPipelineLayout({ bindGroupLayouts: [bgl0, bgl1, bgl2] });
  const g0 = device.createBindGroup({ layout: bgl0, entries: [{ binding: 0, resource: { buffer: frameBuffer } }] });
  const g0s = shadowFrames.map((b) => device.createBindGroup({ layout: bgl0, entries: [{ binding: 0, resource: { buffer: b } }] }));
  const atlasS = device.createSampler({ magFilter: "linear", minFilter: "linear", mipmapFilter: "linear", maxAnisotropy: 8 });
  const densS = device.createSampler({ magFilter: "linear", minFilter: "linear", addressModeU: "clamp-to-edge", addressModeV: "clamp-to-edge", addressModeW: "clamp-to-edge" });
  // The stand about the eye (stand.js): the crowns' height field and, per instance, the sky and sun the neighbours leave.
  const stand = await createStand(ctx, { shader, instB, fmB, NF, count });
  let standVersion = 0, maxTop = 0;
  for (let q = 0; q < nLidar; q++) if (instData[q * INST_FLOATS + 3] > 0) maxTop = Math.max(maxTop, instData[q * INST_FLOATS + 1] + instData[q * INST_FLOATS + 3]);
  const shared = [
    { binding: 0, resource: { buffer: vegB } }, { binding: 1, resource: { buffer: spB } }, { binding: 2, resource: { buffer: fmB } },
    { binding: 3, resource: { buffer: instB } }, { binding: 4, resource: { buffer: visB } },
    { binding: 5, resource: atlasA.createView({ dimension: "2d-array" }) }, { binding: 6, resource: atlasN.createView({ dimension: "2d-array" }) }, { binding: 7, resource: atlasS },
    { binding: 8, resource: densT.createView({ dimension: "3d" }) }, { binding: 9, resource: densS }, { binding: 10, resource: { buffer: stand.per } }, { binding: 11, resource: { buffer: dyB } }];
  const g1 = device.createBindGroup({ layout: bgl1, entries: shared });
  const g2 = device.createBindGroup({ layout: bgl2, entries: [{ binding: 0, resource: { buffer: drawB, size: 16 } }] });
  const buffers = [{ arrayStride: VERTEX_BYTES, attributes: [
    { shaderLocation: 0, offset: 0, format: "float32x3" }, { shaderLocation: 1, offset: 12, format: "snorm8x4" }, { shaderLocation: 2, offset: 16, format: "float32x2" },
    { shaderLocation: 3, offset: 24, format: "unorm8x4" }, { shaderLocation: 4, offset: 28, format: "unorm8x4" }] }];
  const depthStencil = { format: "depth32float", depthWriteEnabled: true, depthCompare: "greater" };
  const shadowDepth = { format: "depth32float", depthWriteEnabled: true, depthCompare: "greater", depthBias: -2, depthBiasSlopeScale: -2.0 };
  const unclipped = gpu.features.has("depth-clip-control") ? { unclippedDepth: true } : {};
  const P = {
    mesh: await renderPipeline(device, { label: "veg mesh", layout, vertex: { module: meshMod, entryPoint: "vs", buffers }, fragment: { module: meshMod, entryPoint: "fs", targets: GB.map((format) => ({ format })) }, primitive: { topology: "triangle-list", cullMode: "none" }, depthStencil: { ...depthStencil, depthWriteEnabled: false, depthCompare: "equal" } }),
    meshDepth: await renderPipeline(device, { label: "veg mesh depth", layout, vertex: { module: meshMod, entryPoint: "vsDepth", buffers }, fragment: { module: meshMod, entryPoint: "fsDepth", targets: GB.map((format) => ({ format, writeMask: 0 })) }, primitive: { topology: "triangle-list", cullMode: "none" }, depthStencil }),
    meshShadow: await renderPipeline(device, { label: "veg mesh shadow", layout, vertex: { module: meshMod, entryPoint: "vsShadow", buffers }, fragment: { module: meshMod, entryPoint: "fsShadow", targets: [] }, primitive: { topology: "triangle-list", cullMode: "none", ...unclipped }, depthStencil: shadowDepth }),
  };
  const cbgl = device.createBindGroupLayout({ entries: [
    { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: {} }, { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: {} },
    { binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: "read-only-storage" } }, { binding: 3, visibility: GPUShaderStage.COMPUTE, buffer: { type: "storage" } },
    { binding: 4, visibility: GPUShaderStage.COMPUTE, buffer: { type: "storage" } }, { binding: 5, visibility: GPUShaderStage.COMPUTE, buffer: { type: "read-only-storage" } },
    { binding: 6, visibility: GPUShaderStage.COMPUTE, buffer: { type: "storage" } }, { binding: 7, visibility: GPUShaderStage.COMPUTE, buffer: { type: "read-only-storage" } },
    { binding: 8, visibility: GPUShaderStage.COMPUTE, buffer: { type: "read-only-storage" } }] });
  const blocks = await createBlocks(device, { instData, stride: INST_FLOATS, nLidar, count, turn });
  // The measured trees never change: once they are on the GPU and in their blocks, the page keeps only the streamed pools' part.
  let pool = instData, base = 0;
  // A computer keeps them (8 MB): live.js reads them to leave out the draws that no tree is in. A phone makes every draw instead.
  const keepTrees = keepForms || FIT.scale === null;
  if (!keepTrees) { pool = instData.slice(nLidar * INST_FLOATS); base = nLidar; blocks.keepFrom(pool, nLidar); instData = null; }
  const ground = groundGroup(device, ctx.terrain);
  const clayout = device.createPipelineLayout({ bindGroupLayouts: [cbgl, ground.layout, ctx.terrain.photo.layout] });
  const cullP = await computePipeline(device, { label: "veg cull", layout: clayout, compute: { module: cullMod, entryPoint: "cull" } });
  const finishP = await computePipeline(device, { label: "veg cull finish", layout: clayout, compute: { module: cullMod, entryPoint: "finish" } });
  const cg = device.createBindGroup({ layout: cbgl, entries: [{ binding: 0, resource: { buffer: cullB } }, { binding: 1, resource: { buffer: vegB } }, { binding: 2, resource: { buffer: instB } }, { binding: 3, resource: { buffer: visB } }, { binding: 4, resource: { buffer: indB } }, { binding: 5, resource: { buffer: bucketB } }, { binding: 6, resource: { buffer: dyB } }, { binding: 7, resource: { buffer: blocks.list } }, { binding: 8, resource: { buffer: blocks.order } }] });

  await breathe(turn);
  // ---- impostors (baked here from the same meshes) ----
  const impostors = Q.get("vegImp") === "0" ? null : await createImpostors(ctx, { forms, cfg, shared: { bgl0, bgl1, bgl2, g1, meshV, meshI, buffers, vegB, spB, fmB, atlasA, atlasN, atlasS }, high, WGSL });

  // ---- streaming of the derived trees and the understory: tiles within reach of the eye, nearest first ----
  const pools = [], UNREAD = new Uint32Array(TILE_CAP);
  if (src) pools.push({ src, reach: R[2] + 1.2 * src.size, first: 0, tiles: new Map(), free: Array.from({ length: TILES_MAX }, (_, k) => TILES_MAX - 1 - k), n: 0 });
  if (under) pools.push({ src: under, reach: UNDER_REACH, first: TILES_MAX, tiles: new Map(), free: Array.from({ length: UNDER_MAX }, (_, k) => UNDER_MAX - 1 - k), n: 0 });
  function streamPool(P, eye, t0, budgetMs) {
    const { src: S, reach, tiles } = P;
    for (const [key, t] of tiles) {
      const c = S.centre(t.ti, t.tj);
      if (Math.hypot(c[0] - eye[0], c[1] - eye[2]) <= reach + S.size) continue;
      const o = nLidar + (P.first + t.slot) * TILE_CAP;
      // A free slot always has zero height on both CPU and GPU. Empty
      // tiles can enter or leave the pool without rebuilding the stand.
      if (t.n) {
        for (let q = 0; q < t.n; q++) pool[(o - base + q) * INST_FLOATS + 3] = 0;
        device.queue.writeBuffer(instB, o * INST_FLOATS * 4, pool, (o - base) * INST_FLOATS, t.n * INST_FLOATS);
        standVersion++;
      }
      blocks.set(o, 0);
      P.n -= t.n; tiles.delete(key); P.free.push(t.slot);
    }
    const [ti0, tj0] = S.tileOf(eye[0], eye[2]), rT = Math.ceil(reach / S.size), want = [];
    for (let ti = Math.max(0, ti0 - rT); ti <= Math.min(S.rows - 1, ti0 + rT); ti++) for (let tj = Math.max(0, tj0 - rT); tj <= Math.min(S.cols - 1, tj0 + rT); tj++) {
      if (tiles.has(ti * 4096 + tj)) continue;
      const c = S.centre(ti, tj), d = Math.hypot(c[0] - eye[0], c[1] - eye[2]);
      if (d <= reach) want.push([d, ti, tj]);
    }
    want.sort((a, b) => a[0] - b[0]);
    let done = 0;
    for (const [, ti, tj] of want) {
      if (!P.free.length || performance.now() - t0 > budgetMs) break;
      const slot = P.free.pop(), o = nLidar + (P.first + slot) * TILE_CAP, n = S.tile(ti, tj, pool, o - base);
      if (n) {
        device.queue.writeBuffer(instB, o * INST_FLOATS * 4, pool, (o - base) * INST_FLOATS, n * INST_FLOATS);
        device.queue.writeBuffer(dyB, o * 4, UNREAD, 0, n);   // (other trees stood here: their tone is not these ones')
        standVersion++;
      }
      blocks.set(o, n);
      tiles.set(ti * 4096 + tj, { ti, tj, slot, n }); P.n += n; done++;
      for (let q = 0; q < n; q++) maxTop = Math.max(maxTop, pool[(o - base + q) * INST_FLOATS + 1] + pool[(o - base + q) * INST_FLOATS + 3]);
    }
    return want.length - done;
  }
  /**
   * The region is another one. A made grid's cells are the globe's (data/made.js), so where both are made a tile that is standing keeps its trees and only its
   * number changes; else every tile goes and those about the eye are planted again. `was`: the last grid's { i0, j0 }, or null.
   * `moved`: W's origin has gone elsewhere (data/frame.js moveOrigin), and every tree that stays is written again where it stands now.
   */
  function replant(was, moved) {
    const C = world.canopy;
    if (nLidar && measured === !!world.made) { measured = !world.made; for (const [k, h] of blocks.measure(measured)) device.queue.writeBuffer(instB, (k * INST_FLOATS + 3) * 4, new Float32Array([h])); }
    for (const P of pools) {
      const n = was && C.i0 !== undefined ? C.i0 - was.i0 : null, cells = P.src.cells, kept = new Map();
      for (const t of P.tiles.values()) {
        if (n !== null) { t.ti -= n / cells; t.tj -= (C.j0 - was.j0) / cells; kept.set(t.ti * 4096 + t.tj, t);
          if (moved && t.n) {
            const a = nLidar + (P.first + t.slot) * TILE_CAP, f = (a - base) * INST_FLOATS;
            for (let q = 0; q < t.n; q++) { const k = f + q * INST_FLOATS; pool[k] = moved.x(pool[k]); pool[k + 2] = moved.z(pool[k + 2]); }
            device.queue.writeBuffer(instB, a * INST_FLOATS * 4, pool, f, t.n * INST_FLOATS); blocks.set(a, t.n);
          }
          continue;
        }
        const o = nLidar + (P.first + t.slot) * TILE_CAP;
        if (t.n) { for (let q = 0; q < t.n; q++) pool[(o - base + q) * INST_FLOATS + 3] = 0; device.queue.writeBuffer(instB, o * INST_FLOATS * 4, pool, (o - base) * INST_FLOATS, t.n * INST_FLOATS); }
        blocks.set(o, 0); P.n -= t.n; P.free.push(t.slot);
      }
      P.tiles = kept;
    }
    standVersion++;
  }
  let measured = true;
  function stream(eye, budgetMs) {
    const t0 = performance.now();
    let pending = 0;
    // The understory first: it is near the eye and cheap.
    for (const P of [...pools].reverse()) pending += streamPool(P, eye, t0, budgetMs);
    stats.derived = pools[0]?.src === src ? pools[0].n : 0; stats.under = under ? pools[pools.length - 1].n : 0;
    stats.tiles = pools.reduce((a, P) => a + P.tiles.size, 0); stats.tilesPending = pending;
  }

  await breathe(turn);
  const grass = await createGrass(ctx, { vegB, vegmap }).catch((e) => { console.warn("veg: grass failed:", e); return null; });
  const canopy = Q.get("vegCanopy") === "0" ? null : await createCanopy(ctx, { cfg, biome, shared: { bgl0, vegB, spB }, WGSL });
  const stats = { instances: count, measured: nLidar, dropped: placed.dropped ?? 0, derived: 0, tiles: 0, forms: NF, full: 0, mesh: 0, far: 0, impostor: 0, tris: 0, shadowMesh: 0, shadowImpostor: 0, shadowTris: 0, startMs: 0, growMs, atlasMs, vegmapMs: tVegmap - tAtlas, vegmap: vegmap ? vegmap.manifest.runtime?.file ?? vegmap.manifest.file : null, canopyMask: canopy?.mask ?? null,
    bytes: { meshVertices: meshBytes[0], meshIndices: meshBytes[1], atlas: 2 * used.size * TILES * size * size * 4 * 4 / 3, instances: CAP * INST_FLOATS * 4, visible: total * 4, impostors: impostors?.bytes ?? 0, stand: stand.bytes } };
  let reading = false, frameNo = 0, host = null;
  const texelOf = [1e9, 1e9, 1e9, 1e9];
  let traced = false;   // the reference (pt.js) traces the trees: the near field's top-down capture leaves them out
  const writeVeg = () => {
    const [from, speed, gust] = state.wind, a = (from + 180) * Math.PI / 180;
    VU.set([state.day, state.time, state.prevTime, impostors?.views ?? 0, Math.sin(a), -Math.cos(a), speed, gust ?? 0.6, R[0] * tier[0], R[1] * tier[0], 0.14, R[2] * tier[1], 500 * tier[1], R12 * tier[0], 0.14, 0]);
    device.queue.writeBuffer(vegB, 0, VU);
  };
  // ?vegLive=0 draws every bucket, the empty ones too (to compare).
  const live = Q.get("vegLive") === "0" || !keepTrees ? null : createLive({ views: VIEWS, forms: NF, lods: LODS, bins: BINS });
  const drawBucket = (pass, v, b) => {
    const k = v * PER + b;
    if (live && !live.on[k]) return;
    pass.setBindGroup(2, g2, [k * 256]);
    pass.drawIndexedIndirect(indB, k * 20);
  };
  function readStats(enc) {
    if (reading || frameNo % 4 !== 1) return;
    enc.copyBufferToBuffer(indB, 0, readB, 0, template.byteLength);
    reading = true;
    device.queue.onSubmittedWorkDone().then(() => readB.mapAsync(GPUMapMode.READ)).then(() => {
      const c = new Uint32Array(readB.getMappedRange().slice(0)); readB.unmap(); reading = false;
      const n = (v, b) => c[(v * PER + b) * 5 + 1], tri = (b) => template[b * 5] / 3;
      for (const k of ["full", "mesh", "far", "impostor", "tris", "shadowMesh", "shadowTris", "shadowImpostor"]) stats[k] = 0;
      for (let v = 0; v < VIEWS; v++) for (let b = 0; b < PER; b++) {
        const q = n(v, b), t = q * tri(b);
        if (v === 0) { stats.tris += t; stats[b >= IMP ? "impostor" : ["full", "mesh", "far"][b % LODS]] += q; }
        else { if (b >= IMP) stats.shadowImpostor += q; else { stats.shadowMesh += q; stats.shadowTris += t; } }
      }
    }).catch(() => { reading = false; });
  }
  stats.startMs = performance.now() - t0;
  // Grown, painted and on the GPU: placing a tree needs a form's figures, not its leaves. Only the reference mode reads them again.
  if (!keepForms) { for (const f of forms) f.mesh = { ...f.mesh, vertices: null, density: null, supports: null, indices0: null, indices1: null, indices2: null, indices3: null, indices4: null }; atlas = null; }

  return {
    name: "veg", stats, state, forms, impostors, grass,
    set host(h) { host = h; },
    setTier(name) { tier = reachOf[name] ?? tier; },
    /** The region is another one (renderer.js follow): `can` as place.js canopyBytes, `was` as replant's. */
    setRegion(can, was, moved = null) { canopy?.setRegion(can); replant(was, moved); grass?.setRegion(); },
    setDate(iso) { state.day = seasonDay(iso, site.lat); },
    /** The trees for the reference path tracer (README "Reference mode", trace(); veg/trace.js). ?vegPtLod=0 traces L0. */
    trace() {
      if (!keepForms) throw new Error("the trees' meshes were released after they went to the GPU (ask with ?pt=1)");
      const t = traceVeg({ forms, atlas, layerOfSpecies, TILES, instData, count, day: state.day, site, lod: Q.get("vegPtLod") === "0" ? 0 : 1 });
      traced = true; stats.trace = t.info;
      return t;
    },
    setWind(fromDeg, speed, gust = 0.6) { state.wind = [fromDeg, speed, gust]; },
    update(st) {
      frameNo++;
      state.prevTime = state.time; state.time = host?.time ?? state.time;
      writeVeg();
      impostors?.update(state);
      canopy?.update(st.eye);
      grass?.update(st.eye);
      // Stills (the page stopped) take what they need at once; a running page spends a few milliseconds a frame.
      stream(st.eye, host?.stopped || host?.playing === false ? 400 : 3);
      // The stand follows the eye, the sun and the streamed tiles (a rebuild costs one splat and one probe pass).
      if (Q.get("vegStand") !== "0" && (stats.tilesPending === 0 || frameNo % 30 === 0)) { if (stand.update(st.eye, st.sun, standVersion, maxTop)) stats.standBuilds = stand.builds; }
      device.queue.writeBuffer(indB, 0, template);
    },
    // The renderer's time-sliced cascade refresh (renderer.js buildSteps; README "Shadow cascades"): a cascade rebuilt
    // over several frames gets drawShadow(..., { i, n }) once a slice. The cull lists only every n-th tree for it that
    // frame (st.shadowSlice), so the slices cost the same. Without a slice: everything (a cascade redrawn whole).
    shadowSlices: 4,
    drawShadow(pass, k) {
      // The impostors first: they stand between the sun and the crowns near the eye, whose leaves they then hide.
      impostors?.drawShadow(pass, k, g0s[k], (p) => { for (let b = 0; b < BINS; b++) drawBucket(p, k + 1, IMP + b); });
      pass.setBindGroup(0, g0s[k]); pass.setBindGroup(1, g1);
      pass.setPipeline(P.meshShadow); pass.setVertexBuffer(0, meshV); pass.setIndexBuffer(meshI, "uint32");
      // The levels a cascade's texel can ask for (shaders.js cull).
      for (const l of texelOf[k] < 0.15 ? [1, 3] : texelOf[k] < 1.2 ? [4] : []) for (let f = 0; f < NF; f++) drawBucket(pass, k + 1, LODS * f + l);
    },
    drawGBuffer(pass, st) {
      // The near field's top-down capture for the reference: the trees are traced as triangles there (trace()); the far
      // canopy sheet is not traced and stays.
      if (st.terrainOnly && traced) { canopy?.draw(pass, g0, st.topDown ? null : st.footprint); return; }
      pass.setBindGroup(0, g0); pass.setBindGroup(1, g1);
      pass.setVertexBuffer(0, meshV); pass.setIndexBuffer(meshI, "uint32");
      for (const pipe of [P.meshDepth, P.mesh]) { pass.setPipeline(pipe); for (let l = 0; l < 3; l++) for (let f = 0; f < NF; f++) drawBucket(pass, 0, LODS * f + l); }
      impostors?.draw(pass, g0, (p) => { for (let b = 0; b < BINS; b++) drawBucket(p, 0, IMP + b); });
      canopy?.draw(pass, g0, st.topDown ? null : st.footprint);
      if (!st.topDown) grass?.draw(pass);
    },
    encodeCull(enc, st) {
      grass?.encodeCull(enc);
      CU.set([...st.eye, count], 0);
      // st.planes are camera-relative (planesOf(vpNJ) of a camera-relative matrix; the README says world): shift to W.
      const planes = st.planes.map((p) => [p[0], p[1], p[2], p[3] - (p[0] * st.eye[0] + p[1] * st.eye[1] + p[2] * st.eye[2])]);
      planes.forEach((p, i) => CU.set(p, 4 + 4 * i));
      st.shadowDraws.forEach((c, i) => { texelOf[i] = c ? 2 * c.r / 2048 : 1e9; CU.set(c ? [...c.centre, c.r] : [0, 0, 0, 0], 28 + 4 * i); CU[48 + i] = texelOf[i]; });
      const sl = st.shadowSlice;
      CU.set([...st.sun, NB, 0, 0, 0, 0], 44); CU.set(sl ? [sl.k, sl.i, sl.n, 0] : [0, 0, 0, 0], 52); CU[55] = frameNo & 15; for (let i = 0; i < 4; i++) { CU[48 + i] = texelOf[i]; CU[56 + i] = st.shadowDraws[i]?.far ?? 1e9; }
      device.queue.writeBuffer(cullB, 0, CU);
      live?.begin({ eye: st.eye, sun: st.sun, planes, slice: sl ?? null, cascades: st.shadowDraws.map((c, i) => c && { centre: c.centre, r: c.r, texel: texelOf[i], reach: c.far ?? 1e9 }), range: [VU[8], VU[9], VU[10], VU[13], VU[14]] });
      const groups = blocks.pick(st.eye, R[2] * tier[1], planes, st.shadowDraws, st.sun, live);
      stats.blocks = groups;
      const cp = enc.beginComputePass({ timestampWrites: ctx.prof?.writes("tree-cull") });
      cp.setBindGroup(0, cg); cp.setBindGroup(1, ground.group); cp.setBindGroup(2, ctx.terrain.photo.group);
      cp.setPipeline(cullP); if (groups) cp.dispatchWorkgroups(groups);
      cp.setPipeline(finishP); cp.dispatchWorkgroups(Math.ceil(NB / 64));
      cp.end();
      readStats(enc);
    },
  };
}
