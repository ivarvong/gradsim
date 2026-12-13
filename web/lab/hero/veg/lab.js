// The vegetation lab: a row of trees, one per species of a biome, each grown by grow.js, its leaves painted by
// atlas.js and coloured by the pigment model (species.js) for the date, swayed by the module's wind, and lit in a
// small forward renderer of its own (lab-wgsl.js: what it shares with the module and what it approximates).
//   stages   1 final   2 albedo   3 normals   4 sky occlusion (baked per vertex by grow.js)
//            5 sun through the crown (the chosen occluder: shadow map, or the module's crownSun on the leaf-area grid)
//            6 leaf atlas (every painted tile, coloured for the date, and its normal layer)
//            7 LOD: L0 (indices0) left, L1 (indices1) right, same camera   8 cards (leaf cards outlined, no alpha test)
//            9 impostor views: the selected tree rendered from 8 x 8 directions over the upper hemisphere in the
//              hemi-octahedral layout of veg/impostor.js (Brucks 2018), every frame; the cell nearest the camera's
//              own direction is outlined. A preview: this bakes lit colour, the module bakes material (A, N atlases).
// Runs on its own: no flight page, no wasm core, no world data.
// URL: biome= sp= (selected species) frame=1 (start framed on it) day= lat= elev= el= az= ev= occ= ws= wd= wg= stage= oaz= oel= dist= tx= ty= w= h=
//   t=id:key:val,... (per-tree: seed open lx lz det late gene vig)   g=id:key:val,... (growth-record overrides)
// window.lab = { ready, set(o), frames(n), stats }.
import { initGPU, shader, m4, v3 } from "../gpu.js";
import { growTree, VERTEX_BYTES, DENSITY_GRID } from "./grow.js";
import { SPECIES, SPECIES_INDEX, BIOMES, speciesTable, seasonDay, hopkinsDays } from "./species.js";
import { paintAtlas } from "./atlas.js";
import { labWGSL, LAB_FLOATS, IMP_WGSL } from "./lab-wgsl.js";

const Q = new URLSearchParams(location.search), num = (k, d) => (Q.has(k) && Q.get(k) !== "" ? Number(Q.get(k)) : d);
const STAGES = ["Final", "Albedo", "Normals", "Sky occlusion", "Sun through the crown", "Leaf atlas", "LOD  L0 | L1", "Cards", "Impostor views"];
const PANEL = 290, RAD = Math.PI / 180, TILES = 2, ATLAS = Number(Q.get("atlas") ?? 256), SHADOW = 4096, G = DENSITY_GRID;
const TREE_DEF = { seed: 7, open: 0.3, lx: 0, lz: 0, det: 1, late: 0, gene: 0.7, vig: 1 };
const SHAPES = ["round", "oval", "column", "cone", "plume", "vase", "weep", "shrub"];
// The growth record's fields, as sliders: key, label, min, max, step, path into the species record.
const GROW = [
  ["H", "height m", 1, 70, 0.5, "H"], ["cb", "crown base", 0, 0.85, 0.01, "crown.0"], ["cr", "crown r / H", 0.04, 0.75, 0.01, "crown.1"],
  ["fork", "fork", 0.1, 0.95, 0.01, "fork"], ["n1", "limbs n1", 2, 60, 1, "n1"], ["n2", "n2 / limb", 1, 14, 1, "n2"], ["n3", "n3 twigs/m", 0.4, 7, 0.1, "n3"],
  ["a0", "angle base", 15, 95, 1, "angle.0"], ["a1", "angle top", 10, 90, 1, "angle.1"], ["up", "up", -0.4, 0.5, 0.01, "up"],
  ["wobble", "wobble", 0, 0.5, 0.01, "wobble"], ["planar", "planar", 0, 1, 0.01, "planar"], ["density", "sprays/m", 0.4, 5, 0.1, "density"],
  ["sl", "spray m", 0.2, 2, 0.01, "spray.0"], ["sa", "spray w/l", 0.3, 1.4, 0.01, "spray.1"], ["hang", "hang", 0, 1, 0.01, "hang"],
  ["trunk", "trunk r/H", 0.005, 0.03, 0.0005, "trunk"],
];
const getPath = (o, p) => p.split(".").reduce((a, k) => a?.[k], o);
const setPath = (o, p, v) => { const ks = p.split("."), last = ks.pop(); ks.reduce((a, k) => a[k], o)[last] = v; };
const parseList = (s) => { const out = {}; for (const e of (s ?? "").split(",").filter(Boolean)) { const [id, k, v] = e.split(":"); if (!id || !k) continue; (out[id] ??= {})[k] = k === "shape" ? v : Number(v); } return out; };

const S = {
  biome: BIOMES[Q.get("biome")] ? Q.get("biome") : "ne-oak-hardwood",
  sel: Q.get("sp"), day: num("day", 291), lat: num("lat", 41.3), elev: num("elev", 150),
  el: num("el", 28), az: num("az", 200), ev: num("ev", 0), occ: num("occ", 0),
  ws: num("ws", 4), wd: num("wd", 60), wg: num("wg", 0.5), stage: num("stage", 1),
  oaz: num("oaz", NaN), oel: num("oel", NaN), dist: num("dist", NaN), tx: num("tx", NaN), ty: num("ty", NaN),
  T: parseList(Q.get("t")), G: parseList(Q.get("g")),
};

const canvas = document.getElementById("c"), statusEl = document.getElementById("status"), errEl = document.getElementById("err");
const fail = (e) => { console.error(e); errEl.textContent += String(e?.message ?? e) + "\n"; };
let resolveReady; const ready = new Promise((r) => (resolveReady = r));
const lab = { ready, stats: {}, frame: 0 };
window.lab = lab;

// ---------------------------------------------------------------- trees ----
function biomeSpecies(b) {
  const B = BIOMES[b], ids = new Set();
  for (const cls of Object.values(B.canopy)) for (const id of Object.keys(cls)) ids.add(id);
  for (const id of B.understory) ids.add(id);
  return [...ids].filter((id) => id in SPECIES_INDEX).sort((a, c) => SPECIES_INDEX[a] - SPECIES_INDEX[c]);
}
const treeOpt = (id, k) => S.T[id]?.[k] ?? TREE_DEF[k];
function speciesFor(id) {
  const sp = structuredClone(SPECIES[SPECIES_INDEX[id]]);
  const g = S.G[id] ?? {};
  for (const [k, , , , , path] of GROW) if (g[k] !== undefined) { if (path === "fork" && sp.excurrent) continue; setPath(sp, path, g[k]); }
  if (g.shape) sp.crown[2] = g.shape;
  return sp;
}
function grow(t) {
  const t0 = performance.now();
  t.sp = speciesFor(t.id);
  t.mesh = growTree(t.sp, treeOpt(t.id, "seed"), { open: treeOpt(t.id, "open"), lean: [treeOpt(t.id, "lx"), treeOpt(t.id, "lz")], scale: treeOpt(t.id, "det") });
  t.ms = performance.now() - t0;
}

// ---------------------------------------------------------------- GPU ----
let gpu, device, pipes = {}, bgl, bglShadow, uBuf, uBuf2, spBuf, trBuf, shadowTex, shadowView, samplers;
let world = null;   // { trees, atlasA, atlasN, densT, bg, bg2, bgShadow, rowHalf, maxTop }
let msaa = null;

async function initGpu() {
  gpu = await initGPU(canvas); device = gpu.device;
  const code = labWGSL();
  const mod = await shader(gpu, "veg lab", code);
  const V = GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT;
  const entries = [
    { binding: 0, visibility: V, buffer: { type: "uniform" } },
    { binding: 1, visibility: V, buffer: { type: "read-only-storage" } },
    { binding: 2, visibility: V, buffer: { type: "read-only-storage" } },
    { binding: 3, visibility: V, texture: { viewDimension: "2d-array" } },
    { binding: 4, visibility: V, texture: { viewDimension: "2d-array" } },
    { binding: 5, visibility: V, sampler: {} },
    { binding: 6, visibility: V, texture: { viewDimension: "3d" } },
    { binding: 7, visibility: V, sampler: {} },
  ];
  bglShadow = device.createBindGroupLayout({ entries });
  bgl = device.createBindGroupLayout({ entries: [...entries,
    { binding: 8, visibility: V, texture: { sampleType: "depth" } },
    { binding: 9, visibility: V, sampler: { type: "comparison" } }] });
  const layout = device.createPipelineLayout({ bindGroupLayouts: [bgl] });
  const layoutS = device.createPipelineLayout({ bindGroupLayouts: [bglShadow] });
  const vbuf = [{ arrayStride: VERTEX_BYTES, attributes: [
    { shaderLocation: 0, format: "float32x3", offset: 0 }, { shaderLocation: 1, format: "snorm8x4", offset: 12 },
    { shaderLocation: 2, format: "float32x2", offset: 16 }, { shaderLocation: 3, format: "unorm8x4", offset: 24 },
    { shaderLocation: 4, format: "unorm8x4", offset: 28 }] }];
  const target = [{ format: gpu.format }], ms = { count: 4 };
  const depthOn = { format: "depth32float", depthWriteEnabled: true, depthCompare: "greater" };
  const depthOff = { format: "depth32float", depthWriteEnabled: false, depthCompare: "always" };
  const P = (d) => device.createRenderPipelineAsync(d);
  [pipes.tree, pipes.shadow, pipes.sky, pipes.ground, pipes.atlas] = await Promise.all([
    P({ label: "veg lab trees", layout, vertex: { module: mod, entryPoint: "vsTree", buffers: vbuf }, fragment: { module: mod, entryPoint: "fsTree", targets: target },
      primitive: { topology: "triangle-list", cullMode: "none" }, depthStencil: depthOn, multisample: { count: 4, alphaToCoverageEnabled: true } }),
    P({ label: "veg lab shadow", layout: layoutS, vertex: { module: mod, entryPoint: "vsShadow", buffers: vbuf }, fragment: { module: mod, entryPoint: "fsShadow", targets: [] },
      primitive: { topology: "triangle-list", cullMode: "none" }, depthStencil: depthOn }),
    P({ label: "veg lab sky", layout, vertex: { module: mod, entryPoint: "vsFull" }, fragment: { module: mod, entryPoint: "fsSky", targets: target }, depthStencil: depthOff, multisample: ms }),
    P({ label: "veg lab ground", layout, vertex: { module: mod, entryPoint: "vsGround" }, fragment: { module: mod, entryPoint: "fsGround", targets: target }, depthStencil: depthOn, multisample: ms }),
    P({ label: "veg lab atlas", layout, vertex: { module: mod, entryPoint: "vsFull" }, fragment: { module: mod, entryPoint: "fsAtlas", targets: target }, depthStencil: depthOff, multisample: ms }),
  ]);
  uBuf = device.createBuffer({ size: LAB_FLOATS * 4, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  uBuf2 = device.createBuffer({ size: LAB_FLOATS * 4, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  spBuf = device.createBuffer({ size: SPECIES.length * 64, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
  shadowTex = device.createTexture({ label: "veg lab sun shadow", format: "depth32float", size: [SHADOW, SHADOW], usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING });
  shadowView = shadowTex.createView();
  samplers = {
    atlas: device.createSampler({ magFilter: "linear", minFilter: "linear", mipmapFilter: "linear", maxAnisotropy: 8 }),
    dens: device.createSampler({ magFilter: "linear", minFilter: "linear", addressModeU: "clamp-to-edge", addressModeV: "clamp-to-edge", addressModeW: "clamp-to-edge" }),
    shadow: device.createSampler({ compare: "greater-equal", magFilter: "linear", minFilter: "linear" }),
  };
}

/** Everything that depends on the biome: the trees, their atlas, density grids, buffers and bind groups. */
function buildWorld() {
  const t0 = performance.now();
  const ids = biomeSpecies(S.biome);
  if (!S.sel || !ids.includes(S.sel)) S.sel = ids[0];
  const trees = ids.map((id, k) => ({ id, k, rnd: ((k * 0.618034 + 0.31) % 1) }));
  trees.forEach(grow);
  const tGrow = performance.now();
  const atlas = paintAtlas(trees.map((t) => SPECIES[SPECIES_INDEX[t.id]]), ATLAS, TILES);
  const tAtlas = performance.now();
  const mkAtlas = (label, src) => {
    const t = device.createTexture({ label, format: "rgba8unorm", size: [ATLAS, ATLAS, src.length], mipLevelCount: src[0].length, usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
    src.forEach((mips, layer) => mips.forEach((d, m) => device.queue.writeTexture({ texture: t, mipLevel: m, origin: [0, 0, layer] }, d, { bytesPerRow: (ATLAS >> m) * 4 }, [ATLAS >> m, ATLAS >> m, 1])));
    return t;
  };
  world?.atlasA.destroy(); world?.atlasN.destroy(); world?.densT.destroy(); world?.trees.forEach(freeTree); world?.trBuf?.destroy();
  const atlasA = mkAtlas("veg lab atlas A", atlas.A), atlasN = mkAtlas("veg lab atlas N", atlas.N);
  const densT = device.createTexture({ label: "veg lab crown density", format: "r8unorm", dimension: "3d", size: [G, G, G * trees.length], usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
  trBuf = device.createBuffer({ size: trees.length * 64, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
  world = { trees, atlasA, atlasN, densT, trBuf, growMs: tGrow - t0, atlasMs: tAtlas - tGrow, atlasLayers: atlas.layers };
  trees.forEach(upload);
  layout();
  const common = (u) => [
    { binding: 0, resource: { buffer: u } }, { binding: 1, resource: { buffer: trBuf } }, { binding: 2, resource: { buffer: spBuf } },
    { binding: 3, resource: atlasA.createView({ dimension: "2d-array" }) }, { binding: 4, resource: atlasN.createView({ dimension: "2d-array" }) },
    { binding: 5, resource: samplers.atlas }, { binding: 6, resource: densT.createView() }, { binding: 7, resource: samplers.dens }];
  const shadowE = [{ binding: 8, resource: shadowView }, { binding: 9, resource: samplers.shadow }];
  world.bg = device.createBindGroup({ layout: bgl, entries: [...common(uBuf), ...shadowE] });
  world.bg2 = device.createBindGroup({ layout: bgl, entries: [...common(uBuf2), ...shadowE] });
  world.bgShadow = device.createBindGroup({ layout: bglShadow, entries: common(uBuf) });
  world.buildMs = performance.now() - t0;
  buildLabels(); syncTreePanel();
}
function freeTree(t) { t.vb?.destroy(); t.ib?.destroy(); }
function upload(t) {
  freeTree(t);
  const m = t.mesh;
  t.vb = device.createBuffer({ size: m.vertices.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
  device.queue.writeBuffer(t.vb, 0, m.vertices);
  const idx = new Uint32Array(m.indices0.length + m.indices1.length); idx.set(m.indices0); idx.set(m.indices1, m.indices0.length);
  t.ib = device.createBuffer({ size: idx.byteLength, usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST });
  device.queue.writeBuffer(t.ib, 0, idx);
  device.queue.writeTexture({ texture: world.densT, origin: [0, 0, t.k * G] }, m.density, { bytesPerRow: G, rowsPerImage: G }, [G, G, G]);
}
/** Spread the trees along x, each crown clear of the next, and write the per-tree table. */
function layout() {
  const { trees } = world;
  let x = 0;
  trees.forEach((t, k) => { const r = Math.max(t.mesh.crownRadius, 1.2); if (k) x += r; t.x = x; x += r + 2.5; });
  const mid = (trees[0].x + trees[trees.length - 1].x) / 2;
  trees.forEach((t) => { t.x -= mid; });
  world.rowHalf = Math.max(...trees.map((t) => Math.abs(t.x) + t.mesh.crownRadius));
  world.maxTop = Math.max(...trees.map((t) => t.mesh.top));
  writeTrees();
}
function writeTrees() {
  const d = new Float32Array(world.trees.length * 16);
  world.trees.forEach((t, k) => {
    const m = t.mesh;
    d.set([t.x, 0, m.top, m.extent, SPECIES_INDEX[t.id], k * TILES, treeOpt(t.id, "vig"), treeOpt(t.id, "gene"),
      treeOpt(t.id, "late"), k, t.rnd, m.H, m.crownRadius, m.crownBase, t.id === S.sel ? 1 : 0, 0], k * 16);
  });
  device.queue.writeBuffer(world.trBuf, 0, d);
}
function regrow(t) { grow(t); upload(t); layout(); }

// ---------------------------------------------------------------- camera ----
const cam = { az: 0, el: 0, dist: 0, tx: 0, ty: 0 };
function fitCamera(focus = null) {
  // Frame the row (or one tree) in the part of the canvas the panel leaves free.
  const aspect = innerWidth / innerHeight, tanX = Math.tan(19 * RAD) * aspect, free = 1 - PANEL / innerWidth;
  if (focus) { cam.dist = Math.max(8, focus.mesh.top * 2.3); cam.tx = focus.x; cam.ty = focus.mesh.top * 0.45; }
  else { cam.dist = world.rowHalf / (tanX * free) * 1.04 + 6; cam.tx = 0; cam.ty = world.maxTop * 0.4; }
  cam.tx -= (1 - free) * cam.dist * tanX * Math.cos(cam.az * RAD);
}
function cameraBasis(aspect) {
  const ca = Math.cos(cam.el * RAD), eye = [cam.tx + cam.dist * ca * Math.sin(cam.az * RAD), cam.ty + cam.dist * Math.sin(cam.el * RAD), cam.dist * ca * Math.cos(cam.az * RAD)];
  const f = v3.norm(v3.sub([cam.tx, cam.ty, 0], eye)), r = v3.norm(v3.cross(f, [0, 1, 0])), u = v3.cross(r, f);
  const fov = 38 * RAD, P = m4.perspective(fov, aspect, 0.1);
  const T = m4.identity(); T[12] = -eye[0]; T[13] = -eye[1]; T[14] = -eye[2];
  const V = m4.mul(m4.viewFromBasis(r, u, v3.scale(f, -1)), T);
  return { eye, f, r, u, tan: Math.tan(fov / 2), vp: m4.mul(P, V) };
}
function sunDir() { const e = S.el * RAD, a = S.az * RAD; return [Math.sin(a) * Math.cos(e), Math.sin(e), -Math.cos(a) * Math.cos(e)]; }
function shadowMatrix(L) {
  const Ls = v3.norm([L[0], Math.max(L[1], 0.04), L[2]]);
  const c = [0, world.maxTop * 0.45, 0], rad = Math.hypot(world.rowHalf + 2, world.maxTop * 0.6) + 2;
  const eye = v3.add(c, v3.scale(Ls, rad * 2));
  const r = v3.norm(v3.cross([0, 1, 0], Ls)), u = v3.cross(Ls, r);
  const T = m4.identity(); T[12] = -eye[0]; T[13] = -eye[1]; T[14] = -eye[2];
  return { m: m4.mul(m4.ortho(-rad, rad, -rad, rad, 0.5, rad * 4), m4.mul(m4.viewFromBasis(r, u, Ls), T)), texelM: 2 * rad / SHADOW };
}

// ---------------------------------------------------------------- frame ----
let time = 0, last = performance.now(), frameMs = 0;
function writeU(buf, B, vpRect, lod, shadowM, L, offset = 0, over = {}) {
  const u = new Float32Array(LAB_FLOATS);
  u.set(B.vp, 0); u.set(shadowM, 16);
  const iso = new Date(Date.UTC(2026, 0, S.day)).toISOString();
  const wd = S.wd * RAD;
  u.set([...B.eye, time], 32);
  u.set([...L, 0.16 * 2 ** S.ev], 36);
  u.set([over.stage ?? S.stage, S.occ, lod, 0], 40);
  u.set([Math.sin(wd), -Math.cos(wd), over.ws ?? S.ws, S.wg], 44);
  u.set([seasonDay(iso, S.lat), TILES, world.trees.length, 1 / SHADOW], 48);
  u.set(vpRect, 52);
  u.set([...B.r, B.tan], 56); u.set([...B.u, vpRect[0] / vpRect[1]], 60); u.set([...B.f, 1], 64);
  u.set([0.16, 1, 0, 0], 68);
  device.queue.writeBuffer(buf, offset, u);
}
function ensureTargets() {
  const dpr = Math.min(devicePixelRatio || 1, 2);
  const w = Math.max(1, Math.round((num("w", 0) || innerWidth) * dpr)), h = Math.max(1, Math.round((num("h", 0) || innerHeight) * dpr));
  if (canvas.width !== w || canvas.height !== h || !msaa) {
    canvas.width = w; canvas.height = h;
    msaa?.color.destroy(); msaa?.depth.destroy();
    msaa = { color: device.createTexture({ size: [w, h], format: gpu.format, sampleCount: 4, usage: GPUTextureUsage.RENDER_ATTACHMENT }),
      depth: device.createTexture({ size: [w, h], format: "depth32float", sampleCount: 4, usage: GPUTextureUsage.RENDER_ATTACHMENT }) };
    msaa.cv = msaa.color.createView(); msaa.dv = msaa.depth.createView();
  }
  return [w, h];
}
function drawTrees(pass, lod) {
  for (const t of world.trees) {
    pass.setVertexBuffer(0, t.vb); pass.setIndexBuffer(t.ib, "uint32");
    const n0 = t.mesh.indices0.length;
    if (lod) pass.drawIndexed(t.mesh.indices1.length, 1, n0, 0, t.k); else pass.drawIndexed(n0, 1, 0, 0, t.k);
  }
}
function render() {
  const now = performance.now(), dt = Math.min(0.1, (now - last) / 1000); last = now; time += dt;
  frameMs = frameMs * 0.9 + dt * 1000 * 0.1;
  const [w, h] = ensureTargets();
  const L = sunDir(), sh = shadowMatrix(L);
  // LOD stage: the canvas right of the panel split in two, L0 left and L1 right, the same camera in both.
  const split = S.stage === 7, x0 = split && innerWidth > 900 ? Math.round(PANEL * w / innerWidth) : 0;
  const vw = split ? Math.floor((w - x0) / 2) : w;
  const B = cameraBasis(vw / h);
  writeU(uBuf, B, [vw, h, x0, 0], 0, sh.m, L);
  if (split) writeU(uBuf2, B, [w - x0 - vw, h, x0 + vw, 0], 1, sh.m, L);
  const enc = device.createCommandEncoder();
  if (S.occ !== 2 || S.stage === 5) {
    const sp = enc.beginRenderPass({ colorAttachments: [], depthStencilAttachment: { view: shadowView, depthClearValue: 0, depthLoadOp: "clear", depthStoreOp: "store" } });
    sp.setPipeline(pipes.shadow); sp.setBindGroup(0, world.bgShadow); drawTrees(sp, 1); sp.end();
  }
  const impTree = S.stage === 9 ? world.trees.find((x) => x.id === S.sel) : null;
  if (impTree) bakeImpostor(enc, impTree, sh.m, L);
  const pass = enc.beginRenderPass({
    colorAttachments: [{ view: msaa.cv, resolveTarget: gpu.context.getCurrentTexture().createView(), loadOp: "clear", storeOp: "discard", clearValue: { r: 0, g: 0, b: 0, a: 1 } }],
    depthStencilAttachment: { view: msaa.dv, depthClearValue: 0, depthLoadOp: "clear", depthStoreOp: "discard" } });
  const halves = split ? [[world.bg, x0, vw, 0], [world.bg2, x0 + vw, w - x0 - vw, 1]] : [[world.bg, 0, w, 0]];
  for (const [bg, x, ww, lod] of halves) {
    pass.setViewport(x, 0, ww, h, 0, 1);
    pass.setBindGroup(0, bg);
    pass.setPipeline(pipes.sky); pass.draw(3);
    pass.setPipeline(pipes.ground); pass.draw(6);
    pass.setPipeline(pipes.tree); drawTrees(pass, lod);
  }
  if (S.stage === 6) { pass.setViewport(0, 0, w, h, 0, 1); pass.setBindGroup(0, world.bg); pass.setPipeline(pipes.atlas); pass.draw(3); }
  if (S.stage === 9) showImpostor(pass, impTree, B, w, h);
  pass.end();
  device.queue.submit([enc.finish()]);
  placeLabels(B, vw, h, x0);
  lab.frame++;
  if (lab.frame % 15 === 1) writeStatus();
  for (const f of waiters.splice(0)) f();
}

// ---------------------------------------------------------------- impostor views ----
const IMP_V = 8, IMP_SIZE = 1536, IMP_SLOT = 512;
let imp = null;
/** veg/impostor.js's hemi-octahedral map (OCT_WGSL hemiDecode / hemiEncode), on the CPU. */
const hemiDecode = (u, v) => { const px = u * 2 - 1, py = v * 2 - 1, tx = (px + py) / 2, tz = (px - py) / 2; return v3.norm([tx, 1 - Math.abs(tx) - Math.abs(tz), tz]); };
const hemiEncode = (d) => { const s = Math.abs(d[0]) + Math.abs(d[1]) + Math.abs(d[2]); return [(d[0] + d[2]) / s / 2 + 0.5, (d[0] - d[2]) / s / 2 + 0.5]; };
async function initImpostor() {
  const mod = await shader(gpu, "veg lab impostor view", IMP_WGSL);
  const pipe = await device.createRenderPipelineAsync({ label: "veg lab impostor view", layout: "auto", vertex: { module: mod, entryPoint: "vsFull" },
    fragment: { module: mod, entryPoint: "fsImp", targets: [{ format: gpu.format }] }, multisample: { count: 4 },
    depthStencil: { format: "depth32float", depthWriteEnabled: false, depthCompare: "always" } });
  const T = (sampleCount, format, usage) => device.createTexture({ size: [IMP_SIZE, IMP_SIZE], format, sampleCount, usage });
  const RA = GPUTextureUsage.RENDER_ATTACHMENT;
  imp = { pipe, ms: T(4, gpu.format, RA).createView(), depth: T(4, "depth32float", RA).createView(), out: T(1, gpu.format, RA | GPUTextureUsage.TEXTURE_BINDING),
    uBuf: device.createBuffer({ size: IMP_V * IMP_V * IMP_SLOT, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }),
    showBuf: device.createBuffer({ size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }), world: null };
  imp.showBG = device.createBindGroup({ layout: pipe.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: imp.showBuf } },
    { binding: 1, resource: imp.out.createView() }, { binding: 2, resource: samplers.dens }] });
}
function bakeImpostor(enc, t, shadowM, L) {
  if (imp.world !== world) {   // bind groups follow the world's atlas and density textures
    imp.world = world;
    imp.bgs = [...Array(IMP_V * IMP_V)].map((_, k) => device.createBindGroup({ layout: bgl, entries: [
      { binding: 0, resource: { buffer: imp.uBuf, offset: k * IMP_SLOT, size: LAB_FLOATS * 4 } }, { binding: 1, resource: { buffer: world.trBuf } }, { binding: 2, resource: { buffer: spBuf } },
      { binding: 3, resource: world.atlasA.createView({ dimension: "2d-array" }) }, { binding: 4, resource: world.atlasN.createView({ dimension: "2d-array" }) },
      { binding: 5, resource: samplers.atlas }, { binding: 6, resource: world.densT.createView() }, { binding: 7, resource: samplers.dens },
      { binding: 8, resource: shadowView }, { binding: 9, resource: samplers.shadow }] }));
  }
  const m = t.mesh, R = Math.hypot(m.extent, m.top / 2) * 1.02, c = [t.x, m.top / 2, 0], cell = IMP_SIZE / IMP_V;
  for (let cy = 0; cy < IMP_V; cy++) for (let cx = 0; cx < IMP_V; cx++) {
    const d = hemiDecode((cx + 0.5) / IMP_V, (cy + 0.5) / IMP_V), eye = v3.add(c, v3.scale(d, 3 * R));
    const r = Math.abs(d[1]) > 0.999 ? [1, 0, 0] : v3.norm(v3.cross([0, 1, 0], d)), u = v3.cross(d, r);
    const Tm = m4.identity(); Tm[12] = -eye[0]; Tm[13] = -eye[1]; Tm[14] = -eye[2];
    const vp = m4.mul(m4.ortho(-R, R, -R, R, R, 5 * R), m4.mul(m4.viewFromBasis(r, u, d), Tm));
    writeU(imp.uBuf, { vp, eye, r, u, f: v3.scale(d, -1), tan: 1 / 3 }, [cell, cell, cx * cell, cy * cell], 0, shadowM, L, (cy * IMP_V + cx) * IMP_SLOT, { stage: 1, ws: 0 });
  }
  const pass = enc.beginRenderPass({ colorAttachments: [{ view: imp.ms, resolveTarget: imp.out.createView(), loadOp: "clear", storeOp: "discard", clearValue: { r: 0, g: 0, b: 0, a: 0 } }],
    depthStencilAttachment: { view: imp.depth, depthClearValue: 0, depthLoadOp: "clear", depthStoreOp: "discard" } });
  pass.setPipeline(pipes.tree); pass.setVertexBuffer(0, t.vb); pass.setIndexBuffer(t.ib, "uint32");
  for (let k = 0; k < IMP_V * IMP_V; k++) {
    pass.setViewport((k % IMP_V) * cell, Math.floor(k / IMP_V) * cell, cell, cell, 0, 1);
    pass.setBindGroup(0, imp.bgs[k]); pass.drawIndexed(t.mesh.indices0.length, 1, 0, 0, t.k);
  }
  pass.end();
}
function showImpostor(pass, t, B, w, h) {
  const k = w / innerWidth, x0 = (innerWidth > 900 ? PANEL + 10 : 10) * k, size = Math.min(w - x0 - 20 * k, h - 40 * k);
  const toCam = v3.norm(v3.sub(B.eye, [t.x, t.mesh.top / 2, 0])), uv = hemiEncode([toCam[0], Math.max(toCam[1], 0), toCam[2]]);
  device.queue.writeBuffer(imp.showBuf, 0, new Float32Array([x0, 20 * k, size, IMP_V, uv[0], uv[1], k, 0]));
  pass.setViewport(0, 0, w, h, 0, 1); pass.setPipeline(imp.pipe); pass.setBindGroup(0, imp.showBG); pass.draw(3);
}

// ---------------------------------------------------------------- labels, status ----
const labelsEl = document.getElementById("labels");
const shortName = (sp) => sp.name.split(" (")[0];
function buildLabels() {
  labelsEl.innerHTML = "";
  for (const t of world.trees) {
    const d = document.createElement("div");
    d.onclick = (e) => { e.stopPropagation(); select(t.id, e.detail > 1 || e.shiftKey); };
    d.ondblclick = () => select(t.id, true);
    labelsEl.appendChild(d); t.label = d;
  }
}
function placeLabels(B, vw, h, x0) {
  const hide = S.stage === 6 || S.stage === 7 || S.stage === 9, dpr = canvas.width / innerWidth || 1;
  for (const t of world.trees) {
    const p = [t.x, t.mesh.top + 0.6, 0];
    const c = [0, 1, 2, 3].map((r) => B.vp[r] * p[0] + B.vp[4 + r] * p[1] + B.vp[8 + r] * p[2] + B.vp[12 + r]);
    const vis = !hide && c[3] > 0.1;
    t.label.style.display = vis ? "" : "none";
    if (!vis) continue;
    t.label.style.left = `${((c[0] / c[3]) * 0.5 + 0.5) * vw / dpr}px`;
    t.label.style.top = `${(0.5 - (c[1] / c[3]) * 0.5) * h / dpr}px`;
    t.label.className = t.id === S.sel ? "on" : "";
    t.label.innerHTML = `${shortName(t.sp)}<small>${t.mesh.H.toFixed(0)} m</small>`;
  }
}
const fmtDay = (d) => new Date(Date.UTC(2026, 0, d)).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
function writeStatus() {
  const T = world.trees, sel = T.find((t) => t.id === S.sel);
  const tri0 = T.reduce((a, t) => a + t.mesh.indices0.length / 3, 0), tri1 = T.reduce((a, t) => a + t.mesh.indices1.length / 3, 0);
  const verts = T.reduce((a, t) => a + t.mesh.count, 0);
  lab.stats = { trees: T.length, verts, tri0, tri1, growMs: world.growMs, atlasMs: world.atlasMs, frameMs, errors: gpu.errors.slice() };
  const m = sel.mesh;
  statusEl.textContent = [
    `${T.length} trees   ${(verts / 1e3).toFixed(0)}k verts   L0 ${(tri0 / 1e3).toFixed(0)}k tris   L1 ${(tri1 / 1e3).toFixed(0)}k tris`,
    `grown in ${world.growMs.toFixed(0)} ms   atlas ${world.atlasLayers} tiles ${ATLAS}px in ${world.atlasMs.toFixed(0)} ms   frame ${frameMs.toFixed(1)} ms`,
    `${fmtDay(S.day)}   site late by ${hopkinsDays(S.lat, S.elev).toFixed(1)} d (Hopkins)   sun ${S.el.toFixed(1)}° at ${S.az.toFixed(0)}°`,
    `${shortName(sel.sp)}: H ${m.H.toFixed(1)} m  crown r ${m.crownRadius.toFixed(1)}  base ${m.crownBase.toFixed(1)}  ${m.stems} stems  ${m.cards} cards  leaf area ${m.leafArea.toFixed(0)} m²  grown in ${sel.ms.toFixed(0)} ms`,
  ].join("\n");
}

// ---------------------------------------------------------------- UI ----
const $ = (id) => document.getElementById(id);
const fmt = { day: fmtDay, lat: (v) => `${v.toFixed(1)}°`, elev: (v) => `${v} m`, el: (v) => `${v}°`, az: (v) => `${v}°`, ev: (v) => `${v > 0 ? "+" : ""}${v.toFixed(1)}`, ws: (v) => `${v} m/s`, wd: (v) => `${v}°`,
  late: (v) => `${v > 0 ? "+" : ""}${v} d` };
function bindRange(id, get, set, after) {
  const el = $(id), out = el.parentElement.querySelector("output");
  const show = () => { const v = Number(el.value); out.textContent = fmt[id] ? fmt[id](v) : (Math.abs(v) >= 10 || Number.isInteger(v) ? String(+v.toFixed(1)) : v.toFixed(Number(el.step) < 0.01 ? 4 : 2)); };
  el.value = get(); show();
  el.addEventListener("input", () => { set(Number(el.value)); show(); after?.(); urlDirty = true; });
  return { el, refresh: () => { el.value = get(); show(); } };
}
let pendingRegrow = null, urlDirty = false;
const scheduleRegrow = () => { pendingRegrow = world.trees.find((t) => t.id === S.sel); };
const treeRows = [];
function syncTreePanel() {
  const t = world.trees.find((x) => x.id === S.sel);
  $("treeName").textContent = t.sp.name;
  treeRows.forEach((r) => r.refresh());
  growRows.forEach((r) => r.refresh());
  if (shapeSel) shapeSel.value = t.sp.crown[2];
  writeTrees();
}
function select(id, focus) { S.sel = id; syncTreePanel(); if (focus) { fitCamera(world.trees.find((t) => t.id === id)); } urlDirty = true; }
const setTree = (k, v) => { (S.T[S.sel] ??= {})[k] = v; if (v === TREE_DEF[k]) delete S.T[S.sel][k]; };
const growRows = [];
let shapeSel;
function buildUI() {
  const bsel = $("biome");
  for (const b of Object.keys(BIOMES)) { const o = document.createElement("option"); o.value = b; o.textContent = b; bsel.appendChild(o); }
  bsel.value = S.biome;
  bsel.onchange = () => { S.biome = bsel.value; S.sel = null; buildWorld(); fitCamera(); urlDirty = true; };
  const stages = $("stages");
  STAGES.forEach((n, i) => { const b = document.createElement("button"); b.innerHTML = `<i>0${i + 1}</i>${n}`; b.onclick = () => { S.stage = i + 1; syncStages(); urlDirty = true; }; stages.appendChild(b); });
  for (const b of $("occ").children) b.onclick = () => { S.occ = Number(b.dataset.v); syncStages(); urlDirty = true; };
  const spT = () => device.queue.writeBuffer(spBuf, 0, speciesTable(S.lat, S.elev));
  bindRange("day", () => S.day, (v) => (S.day = v));
  bindRange("lat", () => S.lat, (v) => (S.lat = v), spT);
  bindRange("elev", () => S.elev, (v) => (S.elev = v), spT);
  for (const k of ["el", "az", "ev", "ws", "wd", "wg"]) bindRange(k, () => S[k], (v) => (S[k] = v));
  for (const k of ["late", "gene", "vig"]) treeRows.push(bindRange(k, () => treeOpt(S.sel, k), (v) => setTree(k, v), writeTrees));
  for (const k of ["seed", "open", "lx", "lz", "det"]) treeRows.push(bindRange(k, () => treeOpt(S.sel, k), (v) => setTree(k, v), scheduleRegrow));
  const g = $("growth");
  const shapeRow = document.createElement("div"); shapeRow.className = "row";
  shapeRow.innerHTML = `<label>shape</label><select>${SHAPES.map((s) => `<option>${s}</option>`).join("")}</select>`;
  g.appendChild(shapeRow); shapeSel = shapeRow.querySelector("select");
  shapeSel.onchange = () => { (S.G[S.sel] ??= {}).shape = shapeSel.value; scheduleRegrow(); urlDirty = true; };
  for (const [key, label, lo, hi, step, path] of GROW) {
    const row = document.createElement("div"); row.className = "row";
    row.innerHTML = `<label title="${path}">${label}</label><input id="g-${key}" type="range" min="${lo}" max="${hi}" step="${step}"><output></output>`;
    g.appendChild(row);
    const r = bindRange(`g-${key}`, () => getPath(world.trees.find((t) => t.id === S.sel).sp, path) ?? 0.5, (v) => { (S.G[S.sel] ??= {})[key] = v; }, scheduleRegrow);
    growRows.push(r);
  }
  $("reset").onclick = () => { delete S.G[S.sel]; delete S.T[S.sel]; scheduleRegrow(); urlDirty = true; setTimeout(syncTreePanel, 0); };
  $("frame").onclick = () => select(S.sel, true);
  syncStages();
  // Orbit: drag; pan along the row: shift-drag or right-drag; dolly: wheel.
  let drag = null;
  canvas.addEventListener("contextmenu", (e) => e.preventDefault());
  canvas.addEventListener("pointerdown", (e) => { drag = { x: e.clientX, y: e.clientY, pan: e.shiftKey || e.button === 2 }; canvas.setPointerCapture(e.pointerId); canvas.style.cursor = "grabbing"; });
  canvas.addEventListener("pointerup", () => { drag = null; canvas.style.cursor = "grab"; });
  canvas.addEventListener("pointermove", (e) => {
    if (!drag) return;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y; drag.x = e.clientX; drag.y = e.clientY;
    if (drag.pan) { const s = cam.dist / innerHeight * 0.8, a = cam.az * RAD; cam.tx -= dx * s * Math.cos(a); cam.ty = Math.max(0.3, cam.ty + dy * s); }
    else { cam.az -= dx * 0.3; cam.el = Math.max(-5, Math.min(88, cam.el + dy * 0.25)); }
    urlDirty = true;
  });
  canvas.addEventListener("wheel", (e) => { e.preventDefault(); cam.dist = Math.max(2, Math.min(800, cam.dist * Math.exp(e.deltaY * 0.0012))); urlDirty = true; }, { passive: false });
}
function syncStages() {
  [...$("stages").children].forEach((b, i) => b.classList.toggle("on", i + 1 === S.stage));
  [...$("occ").children].forEach((b) => b.classList.toggle("on", Number(b.dataset.v) === S.occ));
  $("lodtag").style.display = S.stage === 7 ? "block" : "none";
  const x0 = innerWidth > 900 ? PANEL : 0, hw = (innerWidth - x0) / 2, tags = $("lodtag").children;
  tags[0].style.left = `${x0 + 14}px`; tags[1].style.left = `${x0 + hw + 14}px`;
}
function writeURL() {
  const enc = (o) => Object.entries(o).flatMap(([id, kv]) => Object.entries(kv).map(([k, v]) => `${id}:${k}:${typeof v === "number" ? +v.toFixed(4) : v}`)).join(",");
  const p = [["biome", S.biome], ["sp", S.sel], ["day", S.day], ["lat", S.lat], ["elev", S.elev], ["el", S.el], ["az", S.az], ["ev", S.ev], ["occ", S.occ],
    ["ws", S.ws], ["wd", S.wd], ["wg", S.wg], ["stage", S.stage], ["oaz", cam.az.toFixed(1)], ["oel", cam.el.toFixed(1)], ["dist", cam.dist.toFixed(1)],
    ["tx", cam.tx.toFixed(1)], ["ty", cam.ty.toFixed(1)], ["t", enc(S.T)], ["g", enc(S.G)]].filter(([, v]) => v !== "" && v !== null);
  for (const k of ["w", "h", "atlas"]) if (Q.has(k)) p.push([k, Q.get(k)]);
  history.replaceState(null, "", "?" + p.map(([k, v]) => `${k}=${encodeURIComponent(v).replace(/%3A/g, ":").replace(/%2C/g, ",")}`).join("&"));
}

// ---------------------------------------------------------------- loop, API ----
const waiters = [];
function loop() {
  try {
    if (pendingRegrow) { const t = pendingRegrow; pendingRegrow = null; regrow(t); syncTreePanel(); }
    render();
    if (urlDirty && lab.frame % 10 === 0) { urlDirty = false; writeURL(); }
  } catch (e) { fail(e); }
  requestAnimationFrame(loop);
}
lab.frames = (n = 1) => new Promise((res) => { let k = 0; const f = () => (++k >= n ? res() : waiters.push(f)); waiters.push(f); });
lab.set = (o) => {
  const biome = o.biome && o.biome !== S.biome;
  for (const k of ["oaz", "oel", "dist", "tx", "ty"]) if (k in o) { cam[{ oaz: "az", oel: "el", dist: "dist", tx: "tx", ty: "ty" }[k]] = o[k]; }
  Object.assign(S, Object.fromEntries(Object.entries(o).filter(([k]) => !["oaz", "oel", "dist", "tx", "ty"].includes(k))));
  if (biome) { S.sel = o.sp ?? null; buildWorld(); fitCamera(); }
  if ("lat" in o || "elev" in o) device.queue.writeBuffer(spBuf, 0, speciesTable(S.lat, S.elev));
  if ("T" in o || "G" in o) world.trees.forEach((t) => { grow(t); upload(t); });
  layout(); syncTreePanel(); syncStages(); urlDirty = true;
};

(async () => {
  try {
    await initGpu();
    await initImpostor();
    device.queue.writeBuffer(spBuf, 0, speciesTable(S.lat, S.elev));
    buildWorld();
    cam.az = Number.isFinite(S.oaz) ? S.oaz : 0; cam.el = Number.isFinite(S.oel) ? S.oel : 6;
    fitCamera(Q.get("frame") === "1" ? world.trees.find((t) => t.id === S.sel) : null);
    if (Number.isFinite(S.dist)) cam.dist = S.dist; if (Number.isFinite(S.tx)) cam.tx = S.tx; if (Number.isFinite(S.ty)) cam.ty = S.ty;
    buildUI();
    syncTreePanel();
    requestAnimationFrame(loop);
    await lab.frames(2);
    if (gpu.errors.length) fail(gpu.errors.join("\n"));
    resolveReady(true);
  } catch (e) { fail(e); resolveReady(false); }
})();
