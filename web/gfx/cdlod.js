// Continuous distance-dependent level of detail for the fine terrain (pure; no WebGL).
//
// Strugar 2009, "Continuous Distance-Dependent Level of Detail for Rendering Heightmaps", Journal of Graphics, GPU and
// Game Tools 14(4): a quadtree over the height map; each frame selects nodes by distance ranges that double per
// level; every node is drawn with the same grid of N x N quads; in the vertex shader each vertex morphs smoothly
// towards the next coarser grid as its distance approaches its level's range, so neighbouring levels meet without
// cracks and the detail changes without popping.
//
// Here the quadtree lives in the terrain tile's grid (i rows north, j columns east, in node units): its root covers
// the fine-terrain product's region (bake/terrain_fine.py, 192 x 192 nodes), and its leaves are 1.5 nodes with
// N = 18 quads, so a leaf's vertices are the product's samples (12 per node).

/** The quadtree's shape: root size and leaf size in nodes, quads per node side, levels. */
export function quadtree(region, leaf = 1.5, quads = 18) {
  const size = region.i1 - region.i0;
  const levels = Math.round(Math.log2(size / leaf)) + 1;
  if (Math.abs(leaf * 2 ** (levels - 1) - size) > 1e-9) throw new Error("the region must be leaf x 2^k nodes");
  return { i0: region.i0, j0: region.j0, size, leaf, quads, levels };
}

/** LOD ranges (m): level 0 (finest) out to r0, doubling per level (CHOSEN r0 300 m: a leaf's 2.6 m spacing holds to 300 m). */
export function lodRanges(levels, r0 = 300) {
  return Array.from({ length: levels }, (_, l) => r0 * 2 ** l);
}

/**
 * Select the nodes to draw for an eye at grid position (ei, ej) and height `eh` (m, above the terrain there), with
 * `metres` = [per node north, per node east]. `ranges` from lodRanges. `skip(i, j, size)` returns 2 for a node the
 * terrain must not draw at all (wholly inside the wheel cells), 1 for one it draws with the per-fragment test, 0 else.
 * Returns [{ i, j, size, level, test }] (node's south-west corner and size in nodes).
 */
export function selectNodes(tree, eye, metres, ranges, skip = () => 0) {
  const out = [];
  const dist = (i, j, size) => {
    // Distance from the eye to the node's box (horizontal, in metres), with the eye's height.
    const di = Math.max(i - eye.i, 0, eye.i - (i + size)) * metres[0], dj = Math.max(j - eye.j, 0, eye.j - (j + size)) * metres[1];
    return Math.hypot(di, dj, eye.h);
  };
  const add = (i, j, size, level) => {
    const s = skip(i, j, size);
    if (s !== 2) out.push({ i, j, size, level, test: s === 1 });
  };
  const select = (i, j, size, level) => {
    if (dist(i, j, size) > ranges[level]) return false;
    if (level === 0) { add(i, j, size, 0); return true; }
    if (dist(i, j, size) > ranges[level - 1]) { add(i, j, size, level); return true; }
    const h = size / 2;
    for (const [a, b] of [[0, 0], [0, h], [h, 0], [h, h]]) {
      if (!select(i + a, j + b, h, level - 1)) add(i + a, j + b, h, level);
    }
    return true;
  };
  const top = tree.levels - 1;
  if (!select(tree.i0, tree.j0, tree.size, top)) add(tree.i0, tree.j0, tree.size, top);
  return out;
}

/**
 * The node grid: (quads + 1)^2 vertices (x, y in 0..quads, z = 0) and a skirt ring (z = 1) hanging below the
 * edge, with indices. Returns { vertices: Float32Array(3 per vertex), indices: Uint16Array }.
 */
export function nodeGrid(quads) {
  const n = quads + 1, verts = [], idx = [];
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) verts.push(x, y, 0);
  for (let y = 0; y < quads; y++) for (let x = 0; x < quads; x++) {
    const a = y * n + x, b = a + 1, c = a + n, d = c + 1;
    // Alternate the diagonal in a checkerboard so morphing grids stay symmetric.
    if ((x + y) % 2 === 0) idx.push(a, b, d, a, d, c); else idx.push(a, b, c, b, d, c);
  }
  // Skirt: the border's vertices again, flagged to be pushed down.
  const ring = [];
  for (let x = 0; x < n; x++) ring.push(x);
  for (let y = 1; y < n; y++) ring.push(y * n + quads);
  for (let x = quads - 1; x >= 0; x--) ring.push(quads * n + x);
  for (let y = quads - 1; y >= 1; y--) ring.push(y * n);
  const base = verts.length / 3;
  for (const v of ring) verts.push(verts[v * 3], verts[v * 3 + 1], 1);
  for (let k = 0; k < ring.length; k++) {
    const a = ring[k], b = ring[(k + 1) % ring.length], c = base + k, d = base + (k + 1) % ring.length;
    idx.push(a, c, b, b, c, d);
  }
  return { vertices: new Float32Array(verts), indices: new Uint16Array(idx) };
}

/**
 * Least-squares quadratic map from grid (j, i) to scene (x, z) over a region, from `sample(i, j)` -> [x, z]. Returns
 * { cx: [6], cz: [6], error } with terms [1, j, i, j^2, j i, i^2] in coordinates relative to (i0, j0), and the largest
 * error (m) at a 13 x 13 lattice of test points.
 */
export function gridToScene(region, sample) {
  const rows = [], xs = [], zs = [];
  const S = region.i1 - region.i0, T = region.j1 - region.j0;
  for (let a = 0; a <= 12; a++) for (let b = 0; b <= 12; b++) {
    const di = a / 12 * S, dj = b / 12 * T;
    const [x, z] = sample(region.i0 + di, region.j0 + dj);
    rows.push([1, dj, di, dj * dj, dj * di, di * di]); xs.push(x); zs.push(z);
  }
  const solve = (y) => {
    const n = 6, M = Array.from({ length: n }, () => new Array(n + 1).fill(0));
    const sc = [1, 1e-2, 1e-2, 1e-4, 1e-4, 1e-4];
    rows.forEach((r, k) => { for (let p = 0; p < n; p++) { for (let q = 0; q < n; q++) M[p][q] += r[p] * sc[p] * r[q] * sc[q]; M[p][n] += r[p] * sc[p] * y[k]; } });
    for (let c = 0; c < n; c++) {
      let piv = c;
      for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[piv][c])) piv = r;
      [M[c], M[piv]] = [M[piv], M[c]];
      for (let r = 0; r < n; r++) if (r !== c) { const f = M[r][c] / M[c][c]; for (let q = c; q <= n; q++) M[r][q] -= f * M[c][q]; }
    }
    return M.map((row, p) => row[n] / row[p] * sc[p]);
  };
  const cx = solve(xs), cz = solve(zs);
  const at = (c, dj, di) => c[0] + c[1] * dj + c[2] * di + c[3] * dj * dj + c[4] * dj * di + c[5] * di * di;
  let error = 0;
  for (let a = 0; a < 12; a++) for (let b = 0; b < 12; b++) {
    const di = (a + 0.5) / 12 * S, dj = (b + 0.5) / 12 * T, [x, z] = sample(region.i0 + di, region.j0 + dj);
    error = Math.max(error, Math.hypot(at(cx, dj, di) - x, at(cz, dj, di) - z));
  }
  return { cx, cz, error };
}

/**
 * Weight of the fine residual at each tile node of the region ((size + 1)^2, row-major from (i0, j0)): 0 on any node of
 * a wheel cell (the physics surface is drawn there), of water or a lowered bank, and within `border` nodes of the
 * region's edge (so the fine terrain meets the 1" mesh outside); rising to 1 over `ramp` nodes (smoothstep).
 */
export function residualWeight(tree, rows, cols, blocked, border = 4, ramp = 3) {
  const n = tree.size + 1, d = new Float32Array(n * n).fill(1e9);
  // Distance (in nodes, chamfer 3-4 approximation of Euclidean) from blocked nodes and the border band.
  const zero = (r, c) => {
    const i = tree.i0 + r, j = tree.j0 + c;
    return r <= border || c <= border || r >= n - 1 - border || c >= n - 1 - border || i < 0 || j < 0 || i >= rows || j >= cols || blocked(i, j);
  };
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (zero(r, c)) d[r * n + c] = 0;
  const pass = (order) => {
    for (const r of order(n)) for (const c of order(n)) {
      let v = d[r * n + c];
      for (const [dr, dc, w] of [[-1, 0, 3], [0, -1, 3], [-1, -1, 4], [-1, 1, 4], [1, 0, 3], [0, 1, 3], [1, 1, 4], [1, -1, 4]]) {
        const rr = r + dr, cc = c + dc;
        if (rr >= 0 && cc >= 0 && rr < n && cc < n) v = Math.min(v, d[rr * n + cc] + w);
      }
      d[r * n + c] = v;
    }
  };
  pass((m) => Array.from({ length: m }, (_, k) => k));
  pass((m) => Array.from({ length: m }, (_, k) => m - 1 - k));
  const out = new Uint8Array(n * n);
  for (let k = 0; k < n * n; k++) { const t = Math.min(1, d[k] / 3 / ramp); out[k] = Math.round(255 * t * t * (3 - 2 * t)); }
  return out;
}
