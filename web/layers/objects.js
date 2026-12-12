// Objects layer: the trees and buildings near the airport that USGS 3DEP lidar measured (bake/lidar.py: New York
// 2018, Connecticut 2016). Every tree here stands where a lidar treetop was found, as tall as measured, as wide as
// its crown; every building has a footprint and height taken from the lidar surface. Colours: the NAIP photograph
// under each (bake time). Nothing is placed by a rule. Not collidable: physics knows only the bare-earth tile.
//
// Drawing:
//   Trees (gfx/forest.js, gfx/trees.js): each measured tree gets one of eight procedurally generated forms of the
//     region's common trees (oaks, maple, tulip poplar, beech and birch; white pine, hemlock, spruce: ILLUSTRATIVE forms,
//     DERIVED assignment from the lidar's evergreen test, NLCD and the crown's proportions), scaled to its measured
//     height and crown width. Within the tier's mesh distance it is drawn as that form's mesh (trunk, limbs and branches
//     as tubes; twigs, leaves and needles as cards), beyond as an octahedral impostor rendered from the same mesh, to the
//     tier's impostor distance, cross-faded without popping. Leaf-on or bare from the season (gfx/season.js), with
//     marcescent oak and beech leaves; foliage tinted by the photograph's colour of its crown. Every tree casts a
//     shadow (gfx/shadow.js). The lists of near trees are rebuilt as the eye moves; far trees are drawn per 1 km cell.
//   Contact shadows (the old per-tree ground blobs) are gone: the shadow map shades the ground under each crown.
// Distances per tier: quality.js `forest` (meshes and impostors) and `trees` (0: none).
import { program, gl3 } from "../render.js";
import { meshWindow, meshHeight } from "../surroundings.js";
import { triangulate } from "../triangulate.js";
import { COMMON_GLSL, FRAME_GLSL } from "../gfx/shading.js";
import { IMAGERY_ALBEDO } from "../gfx/imagery.js";
import { createForest } from "../gfx/forest.js";
import { assignForm, formScale } from "../gfx/trees.js";
import { season as seasonOf } from "../gfx/season.js";
import { coverAt } from "../surroundings.js";
import { parseBuildings, createBuildings } from "./buildings.js";
import { createCanopyShell } from "../gfx/canopy.js";

export const TREE_DISTANCE = 3500;              // m at tier trees = 1, CHOSEN; dissolved over its last 20 %
const CELL = 1000;                              // m, the buckets

/** The unit crown: 3 rings of 7 around the vertical axis plus two poles, y from -1 to 1. Returns positions and indices. */
export function crownMesh() {
  const S = 7, rings = [-0.6, 0.05, 0.65], pos = [0, -1, 0];
  for (const y of rings) { const r = Math.sqrt(1 - y * y); for (let k = 0; k < S; k++) pos.push(r * Math.cos(2 * Math.PI * k / S), y, r * Math.sin(2 * Math.PI * k / S)); }
  pos.push(0, 1, 0);
  const idx = [], top = 1 + rings.length * S;
  for (let k = 0; k < S; k++) idx.push(0, 1 + (k + 1) % S, 1 + k);
  for (let r = 0; r < rings.length - 1; r++) for (let k = 0; k < S; k++) {
    const a = 1 + r * S + k, b = 1 + r * S + (k + 1) % S, c = a + S, d = b + S;
    idx.push(a, b, d, a, d, c);
  }
  for (let k = 0; k < S; k++) idx.push(top, 1 + (rings.length - 1) * S + k, 1 + (rings.length - 1) * S + (k + 1) % S);
  return { positions: new Float32Array(pos), indices: new Uint16Array(idx) };
}

/**
 * Trees into 1 km cells (scene x, z): returns { order, cells: [{ x0, z0, start, count }] } with `order` the tree
 * indices sorted by cell. `place(k)` gives tree k's scene position.
 */
export function bucket(count, place) {
  const keyOf = new Int32Array(count), xs = [];
  for (let k = 0; k < count; k++) { const [x, , z] = place(k); xs.push([x, z]); keyOf[k] = ((Math.floor(z / CELL) + 512) << 10) | (Math.floor(x / CELL) + 512); }
  const order = [...Array(count).keys()].sort((a, b) => keyOf[a] - keyOf[b] || a - b);
  const cells = [];
  for (let s = 0; s < order.length;) {
    let e = s;
    while (e < order.length && keyOf[order[e]] === keyOf[order[s]]) e++;
    const kk = keyOf[order[s]];
    cells.push({ x0: ((kk & 1023) - 512) * CELL, z0: ((kk >> 10) - 512) * CELL, start: s, count: e - s });
    s = e;
  }
  return { order, cells };
}

/** Linear albedo of an sRGB byte colour from the photograph, scaled as the terrain scales the photo. */
export function photoAlbedo(rgb, scale) {
  return rgb.map((c) => { const x = c / 255; return (x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4)) * scale; });
}

/**
 * The buildings as one mesh in scene coordinates: [x y z, nx ny nz, r g b, roof flag] per vertex.
 * `place(lat, lon)` -> [x, y, z] of the drawn ground there. Walls start 1 m below the lowest ground under the
 * footprint (no gap on a slope); roofs at the measured heights above the highest.
 */
export function buildingMesh(buildings, place, scale) {
  const v = [], idx = [];
  const WALL = [0.30, 0.29, 0.27];
  const push = (p, n, c, roof) => { v.push(p[0], p[1], p[2], n[0], n[1], n[2], c[0], c[1], c[2], roof); return v.length / 10 - 1; };
  const normalOf = (a, b, c) => {
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], w = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]], l = Math.hypot(...n) || 1;
    return n.map((x) => x / l);
  };
  const quad = (a, b, c, d, colour, roof) => {
    let n = normalOf(a, b, c);
    const k0 = push(a, n, colour, roof), k1 = push(b, n, colour, roof), k2 = push(c, n, colour, roof), k3 = push(d, n, colour, roof);
    idx.push(k0, k1, k2, k0, k2, k3);
  };
  const tri = (a, b, c, colour, roof) => { const n = normalOf(a, b, c); idx.push(push(a, n, colour, roof), push(b, n, colour, roof), push(c, n, colour, roof)); };
  for (const b of buildings) {
    const ground = b.ring.map(([la, lo]) => place(la, lo));
    const base = Math.min(...ground.map((p) => p[1])) - 1, top = Math.max(...ground.map((p) => p[1]));
    const roofCol = photoAlbedo(b.colour, scale);
    const at = (p, y) => [p[0], y, p[2]];
    const eave = top + (b.gable ? b.eave : b.height), ridge = top + b.height;
    // Outward-facing walls whatever the ring's winding: orient by the signed area in x, z.
    let area = 0;
    for (let k = 0; k < ground.length; k++) { const p = ground[k], q = ground[(k + 1) % ground.length]; area += p[0] * q[2] - q[0] * p[2]; }
    const ring = area < 0 ? ground : [...ground].reverse();
    if (b.gable && ground.length === 4) {
      const g = area < 0 ? ground : [ground[1], ground[0], ground[3], ground[2]];      // keep 0-1 and 2-3 as gable ends
      const mid = (p, q) => [(p[0] + q[0]) / 2, ridge, (p[2] + q[2]) / 2];
      const r01 = mid(g[0], g[1]), r23 = mid(g[2], g[3]);
      for (let k = 0; k < 4; k++) { const p = g[k], q = g[(k + 1) % 4]; quad(at(p, base), at(q, base), at(q, eave), at(p, eave), WALL, 0); }
      tri(at(g[0], eave), at(g[1], eave), r01, WALL, 0);
      tri(at(g[2], eave), at(g[3], eave), r23, WALL, 0);
      quad(at(g[1], eave), at(g[2], eave), r23, r01, roofCol, 1);
      quad(at(g[3], eave), at(g[0], eave), r01, r23, roofCol, 1);
    } else {
      for (let k = 0; k < ring.length; k++) { const p = ring[k], q = ring[(k + 1) % ring.length]; quad(at(p, base), at(q, base), at(q, eave), at(p, eave), WALL, 0); }
      const t = triangulate([ring.map((p) => [p[0], p[2]])]);
      const first = v.length / 10;
      for (const p of ring) push(at(p, eave), [0, 1, 0], roofCol, 1);
      for (let k = 0; k < t.triangles.length; k += 3) idx.push(first + t.triangles[k], first + t.triangles[k + 1], first + t.triangles[k + 2]);
    }
  }
  return { vertices: new Float32Array(v), indices: new Uint32Array(idx) };
}

const HOUSE_VS = `#version 300 es
in vec3 a_pos; in vec3 a_normal; in vec3 a_col; in float a_roof;
${FRAME_GLSL}
out vec3 v_pos; out vec3 v_normal; out vec3 v_col; out float v_roof;
void main() { v_pos = a_pos; v_normal = a_normal; v_col = a_col; v_roof = a_roof; gl_Position = viewProj * vec4(a_pos, 1.0); }`;
const HOUSE_FS = `#version 300 es
precision highp float;
in vec3 v_pos; in vec3 v_normal; in vec3 v_col; in float v_roof;
${COMMON_GLSL}
uniform float u_range;
out vec4 o;
void main() {
  float fade = 1.0 - smoothstep(0.85 * u_range, u_range, distance(eyeT.xz, v_pos.xz));
  if (simHash(gl_FragCoord.xy) > fade) discard;
  vec3 n = normalize(v_normal);
  if (dot(n, eyeT.xyz - v_pos) < 0.0) n = -n;
  vec3 E = irradiance(n, v_pos, terrainShadow(v_pos), v_roof > 0.5 ? 1.0 : 0.9);
  o = finish(applyAerial(v_col / M_PI * E * exposure(), v_pos), 1.0);
}`;

const HOUSE_SHADOW_VS = `#version 300 es
in vec3 a_pos;
uniform mat4 u_lightVP;
void main() { gl_Position = u_lightVP * vec4(a_pos, 1.0); }`;
const DEPTH_FS = `#version 300 es
precision mediump float;
void main() {}`;


/**
 * The forest's index: trees ordered by 1 km cell, and inside each by 125 m sub-cell, so a cell's trees are one range
 * (far drawing) and the trees near the eye are found by visiting a few sub-cells (near drawing). Pure; tested.
 * `place(k)` gives tree k's scene [x, y, z]. Returns { order, cells: [{ x0, z0, start, count, subs: Map(key -> [start, count]) }] }.
 */
export const FOREST_CELL = 1000, FOREST_SUB = 125;
export function forestIndex(count, place) {
  const n = FOREST_CELL / FOREST_SUB;
  const key = new Float64Array(count), xz = new Float64Array(2 * count);
  for (let k = 0; k < count; k++) {
    const [x, , z] = place(k); xz[2 * k] = x; xz[2 * k + 1] = z;
    const cx = Math.floor(x / FOREST_CELL) + 512, cz = Math.floor(z / FOREST_CELL) + 512;
    const sx = Math.min(n - 1, Math.floor((x - (cx - 512) * FOREST_CELL) / FOREST_SUB)), sz = Math.min(n - 1, Math.floor((z - (cz - 512) * FOREST_CELL) / FOREST_SUB));
    key[k] = ((cz * 1024 + cx) * n + sz) * n + sx;
  }
  const order = [...Array(count).keys()].sort((a, b) => key[a] - key[b] || a - b);
  const cells = [];
  for (let s = 0; s < count;) {
    const ck = Math.floor(key[order[s]] / (n * n));
    const cell = { x0: (ck % 1024 - 512) * FOREST_CELL, z0: (Math.floor(ck / 1024) - 512) * FOREST_CELL, start: s, count: 0, subs: new Map() };
    let e = s;
    while (e < count && Math.floor(key[order[e]] / (n * n)) === ck) {
      const sk = key[order[e]] % (n * n);
      let f = e;
      while (f < count && key[order[f]] === key[order[e]]) f++;
      cell.subs.set(sk, [e, f - e]);
      e = f;
    }
    cell.count = e - s;
    cells.push(cell);
    s = e;
  }
  return { order, cells, sub: n };
}

/** One canopy cell's values: height (m), crown cover (0..1), leaf-off ground share (0.04, 0.12, 0.2 or 0.3). */
export const canopyCell = (canopy, k) => ({ h: canopy.height[k], cover: ((canopy.packed[k] >> 2) & 7) / 7, share: ((canopy.packed[k] & 3) + 0.5) * 0.08 });

/**
 * Parse a SIMCAN1 product (bake/wide.py): { header, height, packed, closed } per 15 m cell, row 0 south (canopyCell
 * decodes). `closed` (format 2, bake/treemask.py; null before it) is a u16 per cell whose bit (si * 4 + sj) is set where
 * the cell's sub-cell (a quarter of its side: si northward, sj eastward) is water, pavement or a building: no tree there.
 */
export async function parseCanopy(buffer) {
  const bytes = new Uint8Array(buffer), dv = new DataView(buffer);
  if (new TextDecoder().decode(bytes.subarray(0, 8)) !== "SIMCAN1\0") throw new Error("not a canopy product");
  const hl = dv.getUint32(8, true), zl = dv.getUint32(12, true);
  const header = JSON.parse(new TextDecoder().decode(bytes.subarray(16, 16 + hl)));
  if (16 + hl + zl !== buffer.byteLength) throw new Error("canopy product has the wrong length");
  const body = new Uint8Array(await new Response(new Blob([bytes.subarray(16 + hl)]).stream().pipeThrough(new DecompressionStream("deflate"))).arrayBuffer());
  const n = header.rows * header.cols;
  if (body.length !== 2 * n && body.length !== 4 * n) throw new Error("canopy product: body has the wrong length");
  // Little-endian in the file as in every host WebGL runs on: one copy (aligned), no loop over 2.6 million cells.
  const closed = body.length === 4 * n ? new Uint16Array(body.slice(2 * n, 4 * n).buffer) : null;
  return { header, height: body.subarray(0, n), packed: body.subarray(n, 2 * n), closed };
}

/** The share of a canopy cell that is open to trees (1 without the bake's sub-cell mask). */
export const openShare = (canopy, k) => {
  let c = canopy.closed ? canopy.closed[k] : 0, n = 0;
  for (; c; c &= c - 1) n++;
  return 1 - n / 16;
};

/**
 * Crown radius against height from the measured trees (DERIVED allometry for the trees beyond the window): the
 * median radius in 2 m height bins, filled from neighbours. Returns radiusAt(h). Pure.
 */
export function allometry(heights, radii) {
  const bins = Array.from({ length: 32 }, () => []);
  for (let k = 0; k < heights.length; k += 3) bins[Math.min(31, Math.floor(heights[k] / 2))].push(radii[k]);
  const med = bins.map((b) => (b.length >= 20 ? b.sort((x, y) => x - y)[b.length >> 1] : null));
  for (let i = 0; i < 32; i++) if (med[i] === null) med[i] = med.slice(0, i).reverse().find((x) => x !== null) ?? 3;
  return (h) => med[Math.min(31, Math.max(0, Math.floor(h / 2)))];
}

/**
 * Trees DERIVED from the canopy grid for one area: in each 15 m cell with canopy over 4 m and cover over 15 %, as many
 * crowns of the allometric radius as fill the cover (packing 1.15, CHOSEN), at seeded positions in the cell, the tallest
 * at the cell's measured canopy height and the rest 72-100 % of it; evergreen with the probability the window's measured
 * crowns had at the cell's level of leaf-off ground share (bake/wide.py calibration). A position in a quarter of the cell
 * that the bake closed (water, pavement, a building: canopy.closed) is skipped. `cells(fn)` visits the canopy cells
 * [i, j, lat, lon]; `keep(lat, lon)` filters positions. Returns arrays. Pure; tested.
 */
export function deriveTrees(canopy, radiusAt, visit, keep) {
  const { header } = canopy;
  const out = { lat: [], lon: [], height: [], radius: [], evergreen: [] };
  const hash = (a, b) => { let h = Math.imul(a, 374761393) ^ Math.imul(b, 668265263); h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; };
  visit((i, j) => {
    const k = i * header.cols + j, { h, cover, share } = canopyCell(canopy, k);
    if (h < 4 || cover < 0.15) return;
    const r0 = radiusAt(h), n = cover * header.cell_m * header.cell_m / (Math.PI * r0 * r0) * 1.15;
    const count = Math.floor(n + hash(i * 7 + 1, j * 13 + 5)), closed = canopy.closed ? canopy.closed[k] : 0;
    for (let t = 0; t < count; t++) {
      const a = hash(i * 31 + t, j * 17 + 3), b = hash(i * 11 + 7, j * 29 + t);
      // Not in water, on pavement or in a building: the bake closed those quarters of the cell (bake/treemask.py).
      if (closed && (closed >> (Math.floor(a * 4) * 4 + Math.floor(b * 4))) & 1) continue;
      const lat = header.bounds.south + (i + a) * header.dlat, lon = header.bounds.west + (j + b) * header.dlon;
      if (!keep(lat, lon)) continue;
      const th = h * (t === 0 ? 1 : 0.72 + 0.28 * hash(i + t * 3, j + 101));
      // The share of measured crowns that were evergreen at this level of leaf-off ground share in the window (bake/wide.py).
      const pEv = header.cover_calibration?.evergreen_by_share_level?.[Math.min(3, Math.floor(share / 0.08))] ?? Math.min(1, Math.max(0, (0.2 - share) / 0.15));
      out.lat.push(lat); out.lon.push(lon); out.height.push(th); out.radius.push(Math.max(1.5, radiusAt(th) * (0.85 + 0.3 * hash(i + 55, j + t * 7))));
      out.evergreen.push(hash(i * 3 + t, j * 5 + 9) < pEv ? 1 : 0);
    }
  });
  return out;
}

/** Whether a sphere (scene centre c, radius r) can be in view of the frame f (its tangents and axes). */
function inView(f, cx, cy, cz, r) {
  const dx = cx - f.eye[0], dy = cy - f.eye[1], dz = cz - f.eye[2];
  const z = dx * f.fwd[0] + dy * f.fwd[1] + dz * f.fwd[2];
  if (z < -r) return false;
  const x = dx * f.right[0] + dy * f.right[1] + dz * f.right[2], y = dx * f.up[0] + dy * f.up[1] + dz * f.up[2];
  const [l, rr, b, t] = f.tan;
  const slack = (k) => r * Math.sqrt(1 + k * k);
  return x <= rr * z + slack(rr) && x >= l * z - slack(l) && y <= t * z + slack(t) && y >= b * z - slack(b);
}

// The far canopy's colours (CHOSEN inside Oke 1987 Table 1.1: deciduous forest leafless 0.15, conifers 0.05 to 0.15,
// darker here as seen from above with the gaps' shade).
export const SHELL_COLOURS = { leafOff: [0.105, 0.092, 0.080], evergreen: [0.036, 0.056, 0.037] };

export const DERIVE_BUDGET_MS = 2;

export function objectLayer({ gl, frame, tile, detail, manifest, later, imageryScale, emptyVao, surroundings, imagery }) {
  const win = meshWindow(tile, detail);
  const place = (lat, lon) => {
    const i = (lat - tile.south) / tile.step, j = (lon - tile.west) / tile.step;
    const i0 = Math.floor(i), j0 = Math.floor(j), ti = i - i0, tj = j - j0;
    // The drawn mesh's height, bilinear between its nodes (as the fine mesh draws inside its window).
    const h = (a, b) => meshHeight(tile, win, Math.min(Math.max(a, 0), tile.rows - 1), Math.min(Math.max(b, 0), tile.cols - 1));
    const y = (h(i0, j0) * (1 - tj) + h(i0, j0 + 1) * tj) * (1 - ti) + (h(i0 + 1, j0) * (1 - tj) + h(i0 + 1, j0 + 1) * tj) * ti;
    return gl3(frame.toNed(lat, lon, y));
  };
  const entry = manifest.objects ?? null;
  const houseProg = program(gl, HOUSE_VS, HOUSE_FS);
  const houseShadowProg = program(gl, HOUSE_SHADOW_VS, DEPTH_FS);
  const forest = createForest(gl, emptyVao);
  const INST = forest.INST;
  const state = { trees: 0, buildings: 0, cells: [], hVao: null, hCount: 0, hVertices: 0, error: null, loaded: false,
    drawnTrees: 0, drawCalls: 0, header: null, near: { groups: [], count: 0, at: null, R: 0 }, inst: null, instBuf: null, forms: null,
    nearDrawn: 0, impostorsDrawn: 0, impostorCells: 0, shadowCalls: 0, season: null };
  const attr = (prog, name, size, stride, offset, divisor, type = gl.FLOAT, norm = false) => {
    const loc = gl.getAttribLocation(prog.p, name);
    if (loc < 0) return;
    gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, size, type, norm, stride, offset); gl.vertexAttribDivisor(loc, divisor);
  };

  function build(parsed) {
    const { trees, buildings, header } = parsed;
    state.header = header;
    // Trees: placed on the drawn ground, given a form, ordered by cell and sub-cell.
    const pos = new Float64Array(trees.count * 3);
    for (let k = 0; k < trees.count; k++) pos.set(place(trees.lat[k], trees.lon[k]), 3 * k);
    const { order, cells } = forestIndex(trees.count, (k) => [pos[3 * k], pos[3 * k + 1], pos[3 * k + 2]]);
    // The photo's crown colour as a tint about the mean of its kind (evergreen or not): foliage only, in the shader.
    const mean = [[0, 0, 0, 0], [0, 0, 0, 0]];
    const lin = new Float32Array(trees.count * 3);
    for (let k = 0; k < trees.count; k++) {
      const c = photoAlbedo([trees.colour[3 * k], trees.colour[3 * k + 1], trees.colour[3 * k + 2]], 1);
      lin.set(c, 3 * k);
      const m = mean[trees.evergreen[k]]; m[0] += c[0]; m[1] += c[1]; m[2] += c[2]; m[3]++;
    }
    const inst = new ArrayBuffer(trees.count * INST), f32 = new Float32Array(inst), u8 = new Uint8Array(inst);
    const formOf = new Uint8Array(trees.count), formCount = new Array(forest.forms.length).fill(0);
    const cover = surroundings?.cover ?? null;
    order.forEach((k, s) => {
      const H = trees.height[k], R = trees.radius[k], ev = trees.evergreen[k];
      const hash = ((k * 2654435761) >>> 0) / 4294967296;
      const nlcd = cover ? (coverAt(cover, trees.lat[k], trees.lon[k])?.code ?? 0) : 0;
      const form = assignForm(H, R, ev, nlcd, hash, forest.forms);
      formOf[k] = form; formCount[form]++;
      const [S] = formScale(forest.forms[form], H, R);
      f32.set([pos[3 * k], pos[3 * k + 1], pos[3 * k + 2], H, S, form, ((k * 40503) % 65536) / 65536, 0], s * (INST / 4));
      const m = mean[ev];
      for (let c = 0; c < 3; c++) u8[s * INST + 32 + c] = Math.round(Math.min(2, Math.max(0, lin[3 * k + c] / (m[c] / Math.max(m[3], 1)))) * 127.5);
      u8[s * INST + 35] = 0;
    });
    state.inst = u8; state.forms = formCount;
    state.instBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, state.instBuf); gl.bufferData(gl.ARRAY_BUFFER, u8, gl.STATIC_DRAW);
    for (const c of cells) c.buf = state.instBuf;
    // Cells' height (for culling): the mean base height.
    for (const c of cells) { let y = 0; for (let s = c.start; s < c.start + c.count; s++) y += f32[s * (INST / 4) + 1]; c.y = y / Math.max(c.count, 1); }
    for (const c of cells) { c.f32 = f32; c.inst = u8; c.buf = state.instBuf; }
    state.cells = cells; state.trees = trees.count; state.f32 = f32;
    canopy.radiusAt = allometry(trees.height, trees.radius);
    state.tintMean = mean;
    // Buildings.
    const m = buildingMesh(buildings, place, imageryScale);
    state.hVao = gl.createVertexArray();
    gl.bindVertexArray(state.hVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, m.vertices, gl.STATIC_DRAW);
    attr(houseProg, "a_pos", 3, 40, 0, 0); attr(houseProg, "a_normal", 3, 40, 12, 0); attr(houseProg, "a_col", 3, 40, 24, 0); attr(houseProg, "a_roof", 1, 40, 36, 0);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, m.indices, gl.STATIC_DRAW);
    gl.bindVertexArray(null);
    state.hCount = m.indices.length; state.hVertices = m.vertices.length / 10; state.buildings = buildings.length;
    state.loaded = true;
  }
  // The tile-wide buildings (bake/wide.py), when baked: they replace the lidar window's own building mesh.
  const wide = { entry: manifest.buildings ?? null, layer: null, error: null };
  // The tile-wide canopy (bake/wide.py): trees DERIVED from it stand beyond the lidar window, generated per 1 km cell
  // as the eye comes within the impostor distance (and dropped again far behind).
  const canopy = { entry: manifest.canopy ?? null, grid: null, error: null, cells: new Map(), radiusAt: null, generated: 0 };
  // Fetched on the first frame that needs them, so their parse does not sit in front of the sky and the terrain.
  let laterStarted = false;
  function startLater() {
    if (laterStarted || !later) return;
    laterStarted = true;
    if (wide.entry) later("buildings").then(async (buf) => {
      wide.layer = createBuildings(gl, frame, place, await parseBuildings(buf), imageryScale);
    }).catch((err) => { wide.error = String(err); console.error(err); });
    if (canopy.entry) later("canopy").then(async (buf) => { canopy.grid = await parseCanopy(buf); canopy.shell = createCanopyShell(gl, canopy.grid, place); }).catch((err) => { canopy.error = String(err); console.error(err); });
    if (entry) later("objects").then(async (buf) => {
      const { parseObjects } = await import("../surroundings.js");
      build(parseObjects(buf));
    }).catch((err) => { state.error = String(err); console.error(err); });
  }
  const bounds = entry?.bounds;
  const houseRange = () => {
    // Dissolve buildings out where the lidar window ends as seen from the airport: its nearest edge's distance.
    if (!bounds) return 0;
    const [n0, e0] = frame.toNed(bounds.south, bounds.west, 0), [n1, e1] = frame.toNed(bounds.north, bounds.east, 0);
    return Math.min(-n0, n1, -e0, e1) + 2500;
  };
  const range = houseRange();
  // The lidar window in scene x (east) and z (south): min x, min z, max x, max z.
  const windowRect = (() => {
    if (!bounds) return [0, 0, 0, 0];
    const c = [[bounds.south, bounds.west], [bounds.south, bounds.east], [bounds.north, bounds.west], [bounds.north, bounds.east]].map(([la, lo]) => gl3(frame.toNed(la, lo, 0)));
    return [Math.max(c[0][0], c[2][0]), Math.max(c[2][2], c[3][2]), Math.min(c[1][0], c[3][0]), Math.min(c[0][2], c[1][2])];
  })();

  // The tier's distances: [mesh, fade, impostor, impostor fade] in metres.
  const lodOf = (f) => {
    const T = f.tier.forest;
    if (!T || !f.tier.trees) return null;
    return [T.mesh, T.fade, T.impostor, 0.2 * T.impostor];
  };
  const nearScratch = { bytes: new Uint8Array(0), byForm: [] };
  /** The trees within the mesh distance of the eye, grouped by form, uploaded; skipped while the eye stays within 2 m. */
  function updateNear(f, lod) {
    const ex = f.eye[0], ez = f.eye[2], R = lod[0] + 5;
    const n = state.near;
    if (n.at && Math.hypot(ex - n.at[0], ez - n.at[1]) < 2 && n.R === R) return;
    n.at = [ex, ez]; n.R = R;
    const byForm = forest.forms.map(() => []);
    const sub = FOREST_CELL / FOREST_SUB, w = INST / 4;
    for (const c of allCells()) {
      const f32 = c.f32;
      if (ex < c.x0 - R || ex > c.x0 + FOREST_CELL + R || ez < c.z0 - R || ez > c.z0 + FOREST_CELL + R) continue;
      const sx0 = Math.max(0, Math.floor((ex - R - c.x0) / FOREST_SUB)), sx1 = Math.min(sub - 1, Math.floor((ex + R - c.x0) / FOREST_SUB));
      const sz0 = Math.max(0, Math.floor((ez - R - c.z0) / FOREST_SUB)), sz1 = Math.min(sub - 1, Math.floor((ez + R - c.z0) / FOREST_SUB));
      for (let sz = sz0; sz <= sz1; sz++) for (let sx = sx0; sx <= sx1; sx++) {
        const r = c.subs.get(sz * sub + sx);
        if (!r) continue;
        for (let s = r[0]; s < r[0] + r[1]; s++) {
          const dx = f32[s * w] - ex, dz = f32[s * w + 2] - ez;
          if (dx * dx + dz * dz < R * R) byForm[f32[s * w + 5]].push([c.inst, s]);
        }
      }
    }
    const total = byForm.reduce((a, l) => a + l.length, 0);
    if (nearScratch.bytes.length < total * INST) nearScratch.bytes = new Uint8Array(Math.max(total, 256) * 2 * INST);
    const groups = [];
    let at = 0;
    byForm.forEach((list, form) => {
      groups.push({ form, first: at, count: list.length });
      for (const [inst, s] of list) { nearScratch.bytes.set(inst.subarray(s * INST, s * INST + INST), at * INST); at++; }
    });
    forest.uploadNear(nearScratch.bytes.subarray(0, total * INST));
    n.groups = groups; n.count = total;
  }
  /** Cells to draw as impostors: within the impostor distance and in view, nearest first. */
  const farCells = (f, lod) => {
    const ex = f.eye[0], ez = f.eye[2], half = FOREST_CELL / 2;
    const out = [];
    for (const c of allCells()) {
      const cx = c.x0 + half, cz = c.z0 + half;
      const dx = Math.max(c.x0 - ex, 0, ex - (c.x0 + FOREST_CELL)), dz = Math.max(c.z0 - ez, 0, ez - (c.z0 + FOREST_CELL));
      const d = Math.hypot(dx, dz);
      if (d > lod[2]) continue;
      if (!inView(f, cx, c.y + 20, cz, half * 1.42 + 40)) continue;
      out.push({ start: c.start, count: c.count, d, buf: c.buf });
    }
    return out.sort((a, b) => a.d - b.d);
  };
  // With the canopy beyond the window there is no edge to dissolve: measured trees inside it, derived trees outside.
  const windowFade = () => (canopy.entry && !canopy.error ? [0, 0, 0, 0] : windowRect);
  const allCells = () => (canopy.cells.size ? [...state.cells, ...canopy.cells.values()] : state.cells);
  // Group cells by instance buffer and draw each group with one program setup.
  const byBuffer = (cells, fn) => {
    const groups = new Map();
    for (const c of cells) { if (!groups.has(c.buf)) groups.set(c.buf, []); groups.get(c.buf).push(c); }
    let calls = 0;
    for (const [buf, cs] of groups) calls += fn(buf, cs);
    return calls;
  };
  const latLonOf = (x, z) => frame.toGeodetic(-z, x);
  /**
   * Generate (or drop) derived cells around the eye, nearest first. A cell's generation (a few thousand trees: derived,
   * placed, indexed, assigned forms, uploaded) is a generator that yields every strip of canopy rows or 1,500 trees, run
   * for at most `budgetMs` of main thread a frame (Infinity between frames, in checks), so it never makes a long frame:
   * whole, it took tens of milliseconds and was the medium tier's worst hitches on approach. Returns true when a cell
   * was finished (or dropped as empty) this call.
   */
  function updateDerived(f, lod, budgetMs = Infinity) {
    if (!canopy.grid || !canopy.radiusAt || !bounds) return false;
    const t0 = performance.now();
    const ex = f.eye[0], ez = f.eye[2], reach = lod[2] + 400;
    for (const [key, c] of canopy.cells) {
      const dx = Math.max(c.x0 - ex, 0, ex - (c.x0 + FOREST_CELL)), dz = Math.max(c.z0 - ez, 0, ez - (c.z0 + FOREST_CELL));
      if (Math.hypot(dx, dz) > reach + 1200) { if (c.buf) gl.deleteBuffer(c.buf); canopy.cells.delete(key); }
    }
    if (!canopy.job) {
      let best = null;
      for (let cz = Math.floor((ez - reach) / FOREST_CELL); cz <= Math.floor((ez + reach) / FOREST_CELL); cz++)
        for (let cx = Math.floor((ex - reach) / FOREST_CELL); cx <= Math.floor((ex + reach) / FOREST_CELL); cx++) {
          const key = cz * 4096 + cx;
          if (canopy.cells.has(key)) continue;
          const x0 = cx * FOREST_CELL, z0 = cz * FOREST_CELL;
          const dx = Math.max(x0 - ex, 0, ex - (x0 + FOREST_CELL)), dz = Math.max(z0 - ez, 0, ez - (z0 + FOREST_CELL)), d = Math.hypot(dx, dz);
          if (d > reach) continue;
          // Wholly inside the lidar window: nothing to derive.
          const corners = [[x0, z0], [x0 + FOREST_CELL, z0], [x0, z0 + FOREST_CELL], [x0 + FOREST_CELL, z0 + FOREST_CELL]].map(([x, z]) => latLonOf(x, z));
          if (corners.every(([la, lo]) => la > bounds.south && la < bounds.north && lo > bounds.west && lo < bounds.east)) { canopy.cells.set(key, { x0, z0, start: 0, count: 0, subs: new Map(), buf: null, f32: new Float32Array(0), inst: new Uint8Array(0), y: 0 }); continue; }
          if (!best || d < best.d) best = { key, x0, z0, corners, d };
        }
      canopy.pending = !!best;
      if (!best) return false;
      canopy.job = generateCell(best);
    }
    while (true) {
      const r = canopy.job.next();
      if (r.done) { canopy.job = null; return true; }
      if (performance.now() - t0 > budgetMs) return false;
    }
  }
  function* generateCell({ key, x0, z0, corners }) {
    const g = canopy.grid.header;
    const la0 = Math.min(...corners.map((c) => c[0])), la1 = Math.max(...corners.map((c) => c[0])), lo0 = Math.min(...corners.map((c) => c[1])), lo1 = Math.max(...corners.map((c) => c[1]));
    const i0 = Math.max(0, Math.floor((la0 - g.bounds.south) / g.dlat)), i1 = Math.min(g.rows - 1, Math.ceil((la1 - g.bounds.south) / g.dlat));
    const j0 = Math.max(0, Math.floor((lo0 - g.bounds.west) / g.dlon)), j1 = Math.min(g.cols - 1, Math.ceil((lo1 - g.bounds.west) / g.dlon));
    const inWin = (la, lo) => la > bounds.south && la < bounds.north && lo > bounds.west && lo < bounds.east;
    const keep = (la, lo) => {
      if (inWin(la, lo)) return false;
      const [x, , z] = gl3(frame.toNed(la, lo, 0));
      return x >= x0 && x < x0 + FOREST_CELL && z >= z0 && z < z0 + FOREST_CELL;
    };
    // The same trees as one call over the cell (deriveTrees visits rows in order and seeds by cell), in strips of rows.
    const t = { lat: [], lon: [], height: [], radius: [], evergreen: [] };
    for (let a = i0; a <= i1; a += 4) {
      const part = deriveTrees(canopy.grid, canopy.radiusAt, (fn) => { for (let i = a; i <= Math.min(i1, a + 3); i++) for (let j = j0; j <= j1; j++) fn(i, j); }, keep);
      for (const k in t) for (const v of part[k]) t[k].push(v);
      yield;
    }
    const n = t.lat.length;
    const pos = new Float64Array(3 * n);
    for (let k = 0; k < n; k++) { pos.set(place(t.lat[k], t.lon[k]), 3 * k); if (k % 1500 === 1499) yield; }
    yield;
    const idx = forestIndex(n, (k) => [pos[3 * k], pos[3 * k + 1], pos[3 * k + 2]]);
    yield;
    const buf = new ArrayBuffer(n * INST), f32 = new Float32Array(buf), u8 = new Uint8Array(buf);
    const cover = surroundings?.cover ?? null;
    for (let s2 = 0; s2 < idx.order.length; s2++) {
      const k = idx.order[s2];
      const nlcd = cover ? (coverAt(cover, t.lat[k], t.lon[k])?.code ?? 0) : 0;
      const hsh = ((k * 2654435761 + key * 97) >>> 0) / 4294967296;
      const form = assignForm(t.height[k], t.radius[k], t.evergreen[k], nlcd, hsh, forest.forms);
      const [S] = formScale(forest.forms[form], t.height[k], t.radius[k]);
      f32.set([pos[3 * k], pos[3 * k + 1], pos[3 * k + 2], t.height[k], S, form, (((k + key) * 40503) % 65536) / 65536, 0], s2 * (INST / 4));
      u8.set([128, 128, 128, 0], s2 * INST + 32);
      if (s2 % 1500 === 1499) yield;
    }
    const glBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, glBuf); gl.bufferData(gl.ARRAY_BUFFER, u8, gl.STATIC_DRAW);
    // One cell (the generator's cells are this 1 km cell's sub-cells).
    const subs = new Map();
    for (const c of idx.cells) for (const [k2, r] of c.subs) subs.set(k2, r);
    let y = 0; for (let k = 0; k < n; k++) y += pos[3 * k + 1];
    canopy.cells.set(key, { x0, z0, start: 0, count: n, subs, buf: glBuf, f32, inst: u8, y: n ? y / n : 0, derived: true });
    canopy.generated++;
    state.near.at = null;     // the near list may change
  }

  return {
    id: "objects", label: "Trees and buildings",
    source: entry ? "USGS 3DEP lidar (NY 2018, CT 2016): measured trees and building footprints near the airport; colours from NAIP" : "not baked",
    window: win,
    /** Whether the lidar product is in (or there is none, or it failed). */
    settled: () => (!entry || state.loaded || !!state.error) && (!wide.entry || !!wide.layer || !!wide.error) && (!canopy.entry || !!canopy.error || (!!canopy.grid && canopy.pending !== true)),
    /** Derived cells generated so far (a cheap counter for the frame-time readout). */
    generated: () => canopy.generated,
    /** Between frames (checks and captures): generate the derived cells this view wants, a few at a time. */
    pump(f) {
      if (!state.loaded || !f.tier.forest || !f.tier.trees) { canopy.pending = false; return; }
      if (!canopy.grid) return;
      const lod = lodOf(f);
      for (let k = 0; k < 6; k++) if (!updateDerived(f, lod)) break;
      canopy.pending = canopy.pending || !!canopy.job;
    },
    inspect() {
      const a = forest.atlas();
      return { loaded: state.loaded, error: state.error, trees: state.trees, treesDrawn: state.drawnTrees, buildings: state.buildings,
        buildingVertices: state.hVertices, buildingTriangles: state.hCount / 3,
        treeVertices: state.near.groups.reduce((n, g) => n + g.count * forest.ranges[g.form].vertices, 0) + state.impostorsDrawn * 4,
        nearTrees: state.near.count, impostorTrees: state.impostorsDrawn, impostorCells: state.impostorCells,
        forms: state.forms && Object.fromEntries(forest.forms.map((fm, k) => [fm.species.id, state.forms[k]])),
        formVertices: Object.fromEntries(forest.forms.map((fm, k) => [fm.species.id, forest.ranges[k].vertices])),
        atlas: a && { width: a.width, height: a.height, grid: a.grid, frame: a.frame, bytes: a.bytes, season: a.key },
        instanceBytes: state.inst?.byteLength ?? 0, meshBytes: forest.vertexBytes,
        drawCalls: state.drawCalls, shadowCalls: state.shadowCalls, cells: state.cells.length, measured: true, header: state.header?.stats ?? null,
        wideBuildings: wide.layer ? wide.layer.stats : wide.error,
        shell: canopy.shell?.stats ?? null,
        derived: { cells: [...canopy.cells.values()].filter((c) => c.count).length, trees: [...canopy.cells.values()].reduce((n, c) => n + c.count, 0), error: canopy.error, loaded: !!canopy.grid } };
    },
    debug: (what) => {
      if (what === "atlas" || what === "atlas-normal") return forest.atlasImage(what === "atlas" ? "albedo" : "normal");
      // For measuring: generate the next derived cell for the last frame's view in one go (as before the time budget).
      if (what === "derive" && state.lastF) {
        const t = performance.now(), before = canopy.generated, done = updateDerived(state.lastF, lodOf(state.lastF));
        return { ms: performance.now() - t, done, cells: canopy.generated - before, trees: [...canopy.cells.values()].reduce((n, c) => n + c.count, 0) };
      }
      return null;
    },
    /** Into one shadow cascade: the buildings, the near meshes and every other tree's impostor facing the light. Returns draw calls. */
    drawShadow(f, cascade) {
      if (!state.loaded) return 0;
      let calls = 0;
      if (wide.layer) calls += wide.layer.drawShadow(cascade, f.tier.houses ?? 5000);
      else {
        gl.useProgram(houseShadowProg.p);
        gl.uniformMatrix4fv(houseShadowProg.uniforms.u_lightVP, false, cascade.viewProj);
        gl.bindVertexArray(state.hVao); gl.drawElements(gl.TRIANGLES, state.hCount, gl.UNSIGNED_INT, 0); calls++;
        gl.bindVertexArray(null);
      }
      const lod = lodOf(f);
      if (lod && forest.atlas()) {
        const season = state.season;
        const [cx, , cz] = cascade.centre;
        // The meshes cast only into a cascade whose slice starts inside their range: a shadow seen from further off than
        // that falls in a later cascade, at a metre or so a texel, and there the near trees cast as every other tree does.
        const meshes = cascade.near < lod[0] && state.near.count > 0;
        if (meshes) calls += forest.drawMeshes(state.near.groups, lod, season, cascade.viewProj);
        const reach = cascade.radius + 40;
        const cells = allCells().filter((c) => {
          const dx = Math.max(c.x0 - cx, 0, cx - (c.x0 + FOREST_CELL)), dz = Math.max(c.z0 - cz, 0, cz - (c.z0 + FOREST_CELL));
          return c.count && Math.hypot(dx, dz) < reach;
        });
        calls += byBuffer(cells, (buf, cs) => forest.drawImpostors(buf, cs, lod, windowFade(), { viewProj: cascade.viewProj, light: cascade.light, all: !meshes }));
      }
      state.shadowCalls += calls;
      return calls;
    },
    /** Before the shadows and the scene: the atlas for the season and tier, and the near list. */
    prepare(f) {
      startLater();
      state.shadowCalls = 0; state.lastF = f;
      if (!state.loaded) return;
      const lod = lodOf(f);
      if (!lod) { state.near.count = 0; state.near.groups = []; return; }
      const sn = seasonOf(f.date ?? new Date());
      state.season = { leaf: sn.leaf, autumn: sn.autumn };
      forest.ensure(f.tier.forest, state.season, () => {});
      // At most DERIVE_BUDGET_MS of a frame's main thread for derived trees (CHOSEN: a quarter of a 60 Hz frame's 16.7 ms
      // spread over the frames it takes; a cell is ready in a few frames instead of in one long one).
      updateDerived(f, lod, DERIVE_BUDGET_MS);
      updateNear(f, lod);
    },
    draw(f) {
      state.drawCalls = 0; state.drawnTrees = 0; state.impostorsDrawn = 0; state.impostorCells = 0;
      if (!state.loaded) return;
      gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.depthMask(true); gl.disable(gl.BLEND); gl.disable(gl.CULL_FACE);
      if (wide.layer) state.drawCalls += wide.layer.draw(f, f.tier.houses ?? 5000, inView);
      else {
        gl.useProgram(houseProg.p);
        gl.uniform1f(houseProg.uniforms.u_range, range);
        gl.bindVertexArray(state.hVao); gl.drawElements(gl.TRIANGLES, state.hCount, gl.UNSIGNED_INT, 0);
        state.drawCalls++;
      }
      const lod = lodOf(f);
      if (!lod || !forest.atlas()) return;
      if (canopy.shell) state.drawCalls += canopy.shell.draw(f, [lod[2], lod[3]], SHELL_COLOURS, imagery?.());
      gl.bindVertexArray(null);
    },
    /**
     * The trees, after everything they can stand in front of (render.js: after the sky, and after the clouds when the eye
     * is below their base). Their partial coverage (bare twigs, needles, a crown's edge) is alpha-blended over what is
     * behind, not alpha-to-coverage: under 4x MSAA that is at most four levels in a pattern the GPU chooses, and a
     * phone's GPU (and SwiftShader) dithers it, so a bare crown over a house or the water was a speckle of grey dots.
     * Depth is still written where a fragment is drawn (coverage over the shaders' few per cent), so solid crowns hide
     * what is behind them; impostors first and the near meshes last (far to near), so a near crown's haze is blended
     * over the far trees it stands in front of. Same draws and fragments as before.
     */
    drawTrees(f) {
      if (!state.loaded) return;
      const lod = lodOf(f);
      if (!lod || !forest.atlas()) return;
      gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.depthMask(true); gl.disable(gl.CULL_FACE);
      gl.disable(gl.BLEND); gl.enable(gl.SAMPLE_ALPHA_TO_COVERAGE);
      const cells = farCells(f, lod);
      state.impostorCells = cells.length;
      state.impostorsDrawn = cells.reduce((n, c) => n + c.count, 0);
      state.drawCalls += byBuffer(cells.filter((c) => c.count), (buf, cs) => forest.drawImpostors(buf, cs, lod, windowFade()));
      if (state.near.count) state.drawCalls += forest.drawMeshes(state.near.groups, lod, state.season);
      state.drawnTrees = state.near.count + state.impostorsDrawn;
      gl.bindVertexArray(null);
      gl.disable(gl.SAMPLE_ALPHA_TO_COVERAGE);
    },
  };
}
