// The airport as surfaces, pure (no WebGL): the paved outline, the ground the wheels can touch, and the paint.
//
// Data: bake/airport.py's product (FAA AIS Airport Mapping polygons; taxiway centrelines and holding positions
// derived from them and the NAIP photo) and FAA NASR's runways (world.json). Everything here is geometry in the
// scene frame (x east, y up, z south, metres; render.js) or in the terrain tile's grid (i rows north, j columns east).
//
// Three products for the renderer:
//  1. `pavementField`: the signed distance to one airport's paved outline (negative on pavement) on a regular grid of
//     the scene's x and z, so the ground shader draws the pavement's edge crisply at any distance: a distance field
//     magnifies without blurring straight edges (bilinear interpolation reproduces a linear field exactly) and its
//     screen derivative gives an anisotropic, analytic antialiasing width (Green 2007, "Improved alpha-tested
//     magnification for vector textures and special effects", SIGGRAPH course notes). One field is one airport: a grid
//     over every airport in a region is the empty ground between them. The grid is at most FIELD_MAX_TEXELS on a side.
//  2. `groundMesh`: the terrain cells within reach of the wheels, drawn on the physics surface itself. The core's ground
//     is the bilinear interpolation of the 1" heights (core/src/terrain.rs); the terrain pass draws two triangles per
//     cell, which departs from the bilinear surface by up to a quarter of the cell's twist (h00 - h10 - h01 + h11,
//     up to 5.7 m here). Each cell is cut into n x n sub-cells at the bilinear heights, n chosen so that the departure,
//     |twist| / (4 n^2), stays under a tolerance. The distance grid that selects those cells is at most WHEEL_GRID_MAX floats.
//  3. `runwayPaint`: per runway, a texture in the runway frame (s along, c across) holding the paint's signed distance
//     (for the near field) and its exact coverage (box-filtered, then mipmapped, for the far field). The runway's length
//     chooses the texel, and the texel grows until the texture and the stacked atlas both fit in FIELD_MAX_TEXELS.
import { gl3, localFrame, parseTile } from "./world.js";
import { parseRunway, runwayMarkings } from "./aids.js";

/** The product's coordinates (integer offsets in `unit_deg`) to [lat, lon] pairs. */
export function parseAirport(product) {
  const { origin: o, unit_deg: q } = product;
  const pairs = (flat) => { const out = []; for (let k = 0; k < flat.length; k += 2) out.push([o.lat + flat[k + 1] * q, o.lon + flat[k] * q]); return out; };
  return {
    id: product.airport,
    outline: product.outline.map((poly) => poly.map(pairs)),
    pavements: product.pavements.map((p) => ({ kind: p.kind, name: p.name, rings: p.rings.map(pairs) })),
    centrelines: product.centrelines.map((c) => ({ points: pairs(c.points), halfWidth: c.half_width })),
    holds: product.holds.map((h) => ({ runway: h.runway, at: pairs(h.at)[0], dir: h.dir, halfWidth: h.half_width, source: h.source, fromCentreline: h.from_centreline_m })),
  };
}

/** [lat, lon] to scene [x, z] on the tangent plane (the height does not move x or z by more than 1e-5 m here). */
export const sceneXZ = (frame, [lat, lon]) => { const p = gl3(frame.toNed(lat, lon, 0)); return [p[0], p[2]]; };

/** Scene [x, z] to [lat, lon]. */
export const latLonOf = (frame, x, z) => frame.toGeodetic(-z, x);

/** Even-odd inside test of a point against rings ([x, z] arrays). */
export function inside(rings, x, z) {
  let hit = false;
  for (const r of rings) for (let a = 0, b = r.length - 1; a < r.length; b = a++) {
    const [xa, za] = r[a], [xb, zb] = r[b];
    if ((za > z) !== (zb > z) && x < xa + (z - za) * (xb - xa) / (zb - za)) hit = !hit;
  }
  return hit;
}

/** The grid a field is laid on: origin (x0, z0) of texel (0, 0)'s centre, texel size, width and height in texels. */
export function fieldGrid(rings, texel, margin) {
  let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
  for (const r of rings) for (const [x, z] of r) { x0 = Math.min(x0, x); z0 = Math.min(z0, z); x1 = Math.max(x1, x); z1 = Math.max(z1, z); }
  x0 = Math.floor((x0 - margin) / texel) * texel; z0 = Math.floor((z0 - margin) / texel) * texel;
  return { x0, z0, texel, w: Math.ceil((x1 + margin - x0) / texel) + 1, h: Math.ceil((z1 + margin - z0) / texel) + 1 };
}

/**
 * Signed distance (metres, negative inside) from each texel centre to the nearest edge of `rings` (all rings of all
 * polygons, even-odd), exact within `band` metres of an edge and clamped to +-band beyond. Float32Array, row-major
 * (row = z index). Inside or outside by scanline fill at each row's z.
 */
export function signedDistance(rings, grid, band) {
  const { x0, z0, texel, w, h } = grid;
  const d = new Float32Array(w * h).fill(band);
  // Unsigned distance near each edge.
  for (const r of rings) for (let a = 0, b = r.length - 1; a < r.length; b = a++) {
    const [xa, za] = r[b], [xb, zb] = r[a];
    const ex = xb - xa, ez = zb - za, L2 = ex * ex + ez * ez || 1e-12;
    const c0 = Math.max(0, Math.floor((Math.min(xa, xb) - band - x0) / texel)), c1 = Math.min(w - 1, Math.ceil((Math.max(xa, xb) + band - x0) / texel));
    const r0 = Math.max(0, Math.floor((Math.min(za, zb) - band - z0) / texel)), r1 = Math.min(h - 1, Math.ceil((Math.max(za, zb) + band - z0) / texel));
    for (let row = r0; row <= r1; row++) {
      const z = z0 + row * texel;
      for (let col = c0; col <= c1; col++) {
        const x = x0 + col * texel;
        const t = Math.min(1, Math.max(0, ((x - xa) * ex + (z - za) * ez) / L2));
        const dist = Math.hypot(x - xa - t * ex, z - za - t * ez);
        const k = row * w + col;
        if (dist < d[k]) d[k] = dist;
      }
    }
  }
  // Sign: scanline crossings at each row's z.
  for (let row = 0; row < h; row++) {
    const z = z0 + row * texel, xs = [];
    for (const r of rings) for (let a = 0, b = r.length - 1; a < r.length; b = a++) {
      const [xa, za] = r[b], [xb, zb] = r[a];
      if ((za > z) !== (zb > z)) xs.push(xa + (z - za) * (xb - xa) / (zb - za));
    }
    xs.sort((p, q) => p - q);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const c0 = Math.max(0, Math.ceil((xs[k] - x0) / texel)), c1 = Math.min(w - 1, Math.floor((xs[k + 1] - x0) / texel));
      for (let col = c0; col <= c1; col++) d[row * w + col] = -d[row * w + col];
    }
  }
  return d;
}

/** A distance field as bytes: 128 at the edge, `band` metres to 0 (inside) or 255 (outside), linear. */
export function encodeField(d, band) {
  const out = new Uint8Array(d.length);
  for (let k = 0; k < d.length; k++) out[k] = Math.round(Math.min(255, Math.max(0, 127.5 + 127.5 * d[k] / band)));
  return out;
}

/**
 * The pavement's signed distance field: the grid, its bytes and the encoding's band (see `encodeField`).
 * `texel` is metres (1: a curved taxiway's edge stays within a metre). A field is one airport's outline.
 */
export const PAVEMENT_FIELD = { texel: 1.0, band: 8, margin: 40 };
/**
 * The most texels on a side a field may have. The page passes the device's MAX_TEXTURE_SIZE when that is smaller
 * (layers/airport.js). The texel grows from `PAVEMENT_FIELD.texel` until both sides fit, so the bytes allocated are
 * the bytes of a texture the device can hold.
 */
export const FIELD_MAX_TEXELS = 8192;

/** Texel size at which `rings` fits in `maxTexels`, or `spec.texel` when it already does. */
function texelThatFits(rings, spec, maxTexels) {
  let texel = spec.texel, grid = fieldGrid(rings, texel, spec.margin);
  while (grid.w > maxTexels || grid.h > maxTexels) {
    texel *= Math.max(grid.w / maxTexels, grid.h / maxTexels) * 1.001;
    if (texel > 1000) throw new Error(`pavement field does not fit in ${maxTexels} at ${texel} m`);
    grid = fieldGrid(rings, texel, spec.margin);
  }
  return grid;
}

/**
 * Signed distance to the UNION of `polygons` (each a list of rings, even-odd within itself): the least of the polygons'
 * own signed distances, each solved over its bounding box widened by the band. Exact outside the union and at its edge;
 * inside, the depth is the deepest any one polygon gives (never less paved than it is). Where two outlines overlap (a
 * runway and the shoulder or blast pad drawn over its edge) the overlap is pavement: filling all rings even-odd as one
 * shape made it a hole in the runway.
 */
export function unionDistance(polygons, grid, band) {
  const { x0, z0, texel, w, h } = grid;
  const d = new Float32Array(w * h).fill(band);
  for (const rings of polygons) {
    let ax = Infinity, az = Infinity, bx = -Infinity, bz = -Infinity;
    for (const r of rings) for (const [x, z] of r) { ax = Math.min(ax, x); az = Math.min(az, z); bx = Math.max(bx, x); bz = Math.max(bz, z); }
    const c0 = Math.max(0, Math.floor((ax - band - x0) / texel)), c1 = Math.min(w - 1, Math.ceil((bx + band - x0) / texel));
    const r0 = Math.max(0, Math.floor((az - band - z0) / texel)), r1 = Math.min(h - 1, Math.ceil((bz + band - z0) / texel));
    if (c1 < c0 || r1 < r0) continue;
    const sub = { x0: x0 + c0 * texel, z0: z0 + r0 * texel, texel, w: c1 - c0 + 1, h: r1 - r0 + 1 };
    const ds = signedDistance(rings, sub, band);
    for (let r = 0; r < sub.h; r++) for (let c = 0; c < sub.w; c++) {
      const k = (r0 + r) * w + c0 + c, v = ds[r * sub.w + c];
      if (v < d[k]) d[k] = v;
    }
  }
  closeJoints(d, grid);
  deepenSeams(d, grid, band);
  return d;
}

/**
 * Give the seams inside a union their true depth, in place. Where two outlines touch, each polygon's own edge runs
 * through the middle of the pavement, so the least of their distances is about 0 there, and a renderer that breaks up the
 * last decimetres of an edge (lab/hero/world/airport-pavement.js) cut ragged holes along it: the strip of ground across
 * the start of HPN's runway 16. The depth of a paved point is its distance to the ground that is not paved: an unpaved
 * texel o has none within d(o) of it, so the depth is the least of |p - o| - d(o). Outer edges keep the values they had.
 */
export function deepenSeams(d, grid, band) {
  const { texel, w, h } = grid, at = (i, j) => (i < 0 || j < 0 || i >= w || j >= h ? band : d[j * w + i]);
  const disc = (r) => { const o = []; for (let b = -r; b <= r; b++) for (let a = -r; a <= r; a++) if (Math.hypot(a, b) <= r) o.push([a, b, Math.hypot(a, b) * texel]); return o.sort((p, q) => p[2] - q[2]); };
  // A seam's core: as shallow as an edge, but with no unpaved texel where an edge that shallow would have one.
  const beside = disc(3), reach = disc(Math.ceil(band / texel) + 1), work = new Uint8Array(w * h), cells = [];
  for (let r = 0; r < h; r++) for (let c = 0; c < w; c++) {
    const v = d[r * w + c];
    if (!(v < 0 && v > -1.5 * texel) || beside.some(([a, b]) => at(c + a, r + b) >= 0)) continue;
    for (const [a, b] of reach) { const i = c + a, j = r + b, k = j * w + i; if (i >= 0 && j >= 0 && i < w && j < h && !work[k]) { work[k] = 1; cells.push(k); } }
  }
  const deeper = [];
  for (const k of cells) if (d[k] < 0 && d[k] > -band) {
    const c = k % w, r = (k - c) / w;
    let depth = band;
    for (const [a, b, dist] of reach) {
      const o = at(c + a, r + b);
      if (o >= 0 && dist - o < depth) depth = dist - o;
    }
    if (depth > texel * 0.25 - d[k]) deeper.push(k, depth);
  }
  for (let n = 0; n < deeper.length; n += 2) d[deeper[n]] = -deeper[n + 1];
  return deeper.length / 2;
}

/**
 * Widest strip of ground (m) between two pavements that is a joint in the survey and not ground: where separately
 * surveyed outlines abut (a runway and its shoulder), their edges miss each other by decimetres to a metre, and the
 * field showed the photo's ground through the pavement in scallops along the seam. CHOSEN 2.5 m: narrower than any
 * grass island an airport keeps.
 */
export const JOINT_WIDTH = 2.5;
/** Close the joints of a signed distance field in place: a point just outside (0 < d < JOINT_WIDTH / 2) with pavement
 * within JOINT_WIDTH on two opposite sides, in any of eight directions, is pavement (its distance mirrored). */
export function closeJoints(d, grid, width = JOINT_WIDTH) {
  const { texel, w, h } = grid, n = Math.max(1, Math.ceil(width / texel)), flip = [];
  const dirs = [[1, 0], [0, 1], [1, 1], [1, -1], [2, 1], [1, 2], [2, -1], [1, -2]];
  const neg = (c, r) => c >= 0 && r >= 0 && c < w && r < h && d[r * w + c] < 0;
  for (let r = 0; r < h; r++) for (let c = 0; c < w; c++) {
    const v = d[r * w + c];
    if (!(v >= 0 && v < width / 2 + texel)) continue;
    search: for (const [dx, dz] of dirs) {
      const len = Math.hypot(dx, dz);
      for (let a = 1; a * len <= n; a++) {
        if (!neg(c + dx * a, r + dz * a)) continue;
        for (let b = 1; (a + b) * len * texel <= width + texel; b++) if (neg(c - dx * b, r - dz * b)) { flip.push(r * w + c); break search; }
        break;
      }
    }
  }
  for (const k of flip) d[k] = -Math.max(d[k], 0.25 * texel);
  return flip.length;
}

export function pavementField(outlineXZ, spec = PAVEMENT_FIELD, maxTexels = FIELD_MAX_TEXELS) {
  const rings = outlineXZ.flat();
  const grid = texelThatFits(rings, spec, maxTexels);
  return { grid, band: spec.band, bytes: encodeField(unionDistance(outlineXZ, grid, spec.band), spec.band) };
}

/**
 * One group of polygons per airport: each runway as its NASR rectangle (no airport-mapping product).
 * The renderer builds one pavement field per group (web/layers/airport.js).
 */
export function runwayGroups(airports, frame) {
  return airports.map((a) => a.runways.map((rw) => {
    const [A, B] = rw.ends.map((e) => sceneXZ(frame, [e.lat, e.lon]));
    const L = Math.hypot(B[0] - A[0], B[1] - A[1]) || 1, u = [(B[0] - A[0]) / L, (B[1] - A[1]) / L], h = rw.width_ft * 0.3048 / 2, n = [-u[1] * h, u[0] * h];
    return [[[A[0] - n[0], A[1] - n[1]], [B[0] - n[0], B[1] - n[1]], [B[0] + n[0], B[1] + n[1]], [A[0] + n[0], A[1] + n[1]]]];
  }));
}

// ---- The ground the wheels touch -----------------------------------------------------------------------

/**
 * Which terrain cells (row i, column j: the cell between nodes i..i+1, j..j+1) are drawn on the physics surface:
 * every cell any part of which lies within `reach` metres of pavement. Uint8Array of (rows - 1) x (cols - 1): 2 where
 * the cell holds pavement, 1 where it is within reach, 0 elsewhere.
 * `reach` CHOSEN: 45 m, beyond the edge of a 150-ft runway's safety-area grading that an excursion would cross first.
 */
export const WHEEL_REACH = 45;
/**
 * Floats in the wheel-cell distance grid. Outlines are solved one polygon at a time when the 5 m grid would exceed this
 * (one airport fits). A single outline that still does not fit coarsens its texel (`wheelFieldGrid`).
 */
export const WHEEL_GRID_MAX = 1500 * 1500;

/** The 5 m distance grid of `rings`, or a coarser texel when that grid would exceed WHEEL_GRID_MAX. */
export function wheelFieldGrid(rings, reach = WHEEL_REACH) {
  let texel = 5, grid = fieldGrid(rings, texel, reach + 40);
  while (grid.w * grid.h > WHEEL_GRID_MAX) {
    texel *= Math.max(grid.w / Math.sqrt(WHEEL_GRID_MAX), grid.h / Math.sqrt(WHEEL_GRID_MAX), 1.001) * 1.001;
    if (texel > 1000) throw new Error(`wheel grid does not fit in ${WHEEL_GRID_MAX} at ${texel} m`);
    grid = fieldGrid(rings, texel, reach + 40);
  }
  return grid;
}

export function wheelCells(tile, frame, outlineXZ, reach = WHEEL_REACH) {
  const R = tile.rows - 1, C = tile.cols - 1, cells = new Uint8Array(R * C);
  const rings = outlineXZ.flat();
  const preview = fieldGrid(rings, 5, reach + 40);
  if (outlineXZ.length > 1 && preview.w * preview.h > WHEEL_GRID_MAX) {
    for (const poly of outlineXZ) {
      const part = wheelCells(tile, frame, [poly], reach);
      for (let k = 0; k < cells.length; k++) if (part[k] > cells[k]) cells[k] = part[k];
    }
    return cells;
  }
  let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
  for (const r of rings) for (const [x, z] of r) { x0 = Math.min(x0, x); z0 = Math.min(z0, z); x1 = Math.max(x1, x); z1 = Math.max(z1, z); }
  const corners = [latLonOf(frame, x0 - reach, z1 + reach), latLonOf(frame, x1 + reach, z0 - reach)];
  const i0 = Math.max(0, Math.floor((corners[0][0] - tile.south) / tile.step) - 1), i1 = Math.min(R - 1, Math.ceil((corners[1][0] - tile.south) / tile.step) + 1);
  const j0 = Math.max(0, Math.floor((corners[0][1] - tile.west) / tile.step) - 1), j1 = Math.min(C - 1, Math.ceil((corners[1][1] - tile.west) / tile.step) + 1);
  const grid = wheelFieldGrid(rings, reach);
  const d = signedDistance(rings, grid, reach + 30);
  const at = (x, z) => {
    const c = Math.min(grid.w - 1, Math.max(0, Math.round((x - grid.x0) / grid.texel))), r = Math.min(grid.h - 1, Math.max(0, Math.round((z - grid.z0) / grid.texel)));
    return d[r * grid.w + c];
  };
  for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) {
    // Sample the cell on a 4 x 4 lattice (cells are about 31 x 23 m; the field's 5 m texels and the slack cover the rest).
    let best = Infinity;
    for (let a = 0; a <= 4; a++) for (let b = 0; b <= 4; b++) {
      const [x, z] = sceneXZ(frame, [tile.south + (i + a / 4) * tile.step, tile.west + (j + b / 4) * tile.step]);
      best = Math.min(best, at(x, z));
    }
    if (best < reach + 4) cells[i * C + j] = best < 4 ? 2 : 1;
  }
  return cells;
}

/** The cell's twist: how far its bilinear surface departs from a plane (m). */
export const twist = (tile, i, j) => tile.height(i, j) - tile.height(i + 1, j) - tile.height(i, j + 1) + tile.height(i + 1, j + 1);

/** Sub-cells per side for a cell so that two triangles per sub-cell stay within `tol` of the bilinear surface. */
export const subdivisions = (tw, tol, max = 16) => Math.min(max, Math.max(1, Math.ceil(Math.sqrt(Math.abs(tw) / (4 * tol)))));

/**
 * The wheel cells as one mesh on the physics surface. Vertices: scene x, y, z and grid j, i (5 floats).
 * Each cell is cut into n x n sub-cells (`subdivisions`, `tol` on cells with pavement, `tolGrass` elsewhere; CHOSEN 5 mm
 * and 1 cm); a vertex on
 * an edge shared with a coarser neighbour lies on that neighbour's straight edge (the bilinear surface is linear along
 * a cell edge), so the mesh has T-junctions but no gaps beyond float rounding.
 * Returns { vertices, indices, cells, maxDeparture (m, analytic), histogram of n }.
 */
export function groundMesh(tile, frame, cells, { tol = 0.005, tolGrass = 0.01 } = {}) {
  const C = tile.cols - 1, verts = [], idx = [], hist = {};
  let maxDeparture = 0, maxPavedDeparture = 0, count = 0;
  const node = (i, j) => {
    const lat = tile.south + i * tile.step, lon = tile.west + j * tile.step;
    return gl3(frame.toNed(lat, lon, tile.ground(lat, lon).height));
  };
  for (let k = 0; k < cells.length; k++) {
    if (!cells[k]) continue;
    const i = Math.floor(k / C), j = k % C;
    const tw = twist(tile, i, j), n = subdivisions(tw, cells[k] === 2 ? tol : tolGrass);
    hist[n] = (hist[n] ?? 0) + 1; count++;
    maxDeparture = Math.max(maxDeparture, Math.abs(tw) / (4 * n * n));
    if (cells[k] === 2) maxPavedDeparture = Math.max(maxPavedDeparture, Math.abs(tw) / (4 * n * n));
    const first = verts.length / 5;
    for (let a = 0; a <= n; a++) for (let b = 0; b <= n; b++) {
      const p = node(i + a / n, j + b / n);
      verts.push(p[0], p[1], p[2], j + b / n, i + a / n);
    }
    // The same diagonal as the terrain pass (terrain.js: (row, col + 1) to (row + 1, col)).
    for (let a = 0; a < n; a++) for (let b = 0; b < n; b++) {
      const v = first + a * (n + 1) + b, e = v + 1, d = v + n + 1, f = d + 1;
      idx.push(v, e, d, e, f, d);
    }
  }
  return { vertices: new Float32Array(verts), indices: new Uint32Array(idx), cells: count, maxDeparture, maxPavedDeparture, histogram: hist };
}

/**
 * The drawn ground mesh against the physics surface, measured: at `per` points inside every triangle (barycentric
 * lattice), the triangle's height against the core's bilinear height at that point's latitude and longitude.
 * Returns the largest |difference| in metres and where.
 */
export function measureGap(tile, frame, mesh, per = 4) {
  const V = mesh.vertices, I = mesh.indices;
  let worst = 0, where = null;
  for (let t = 0; t < I.length; t += 3) {
    const a = I[t] * 5, b = I[t + 1] * 5, c = I[t + 2] * 5;
    for (let u = 0; u <= per; u++) for (let v = 0; v + u <= per; v++) {
      const wa = 1 - (u + v) / per, wb = u / per, wc = v / per;
      const x = V[a] * wa + V[b] * wb + V[c] * wc, y = V[a + 1] * wa + V[b + 1] * wb + V[c + 1] * wc, z = V[a + 2] * wa + V[b + 2] * wb + V[c + 2] * wc;
      const [lat, lon] = latLonOf(frame, x, z);
      // The physics surface's point at this latitude and longitude, in the scene: the vertical gap to the drawn one.
      const gap = Math.abs(gl3(frame.toNed(lat, lon, tile.ground(lat, lon).height))[1] - y);
      if (gap > worst) { worst = gap; where = [lat, lon]; }
    }
  }
  return { worst, where };
}

// ---- Runway paint as a texture in the runway frame -----------------------------------------------------

/**
 * The paint of one runway (aids.js runwayMarkings: convex polygons in the runway frame) as a 2-channel texture:
 * R the signed distance to the nearest paint edge (negative in paint, `band` metres to 0 or 255), G the paint's
 * coverage of the texel (4 x 4 samples). `texel` = [along, across] metres. Covers s from -margin to L + margin and
 * c from -W/2 - margin to W/2 + margin. Returns { w, h, s0, c0, ds, dc, bytes (RG interleaved) }.
 */
export const PAINT_FIELD = { along: 0.5, across: 0.25, band: 1.0, margin: 2 };

/** Texel counts of one runway's paint at `spec`, before the texture limit. */
export function paintGrid(length, width, spec = PAINT_FIELD) {
  return {
    w: Math.ceil((length + 2 * spec.margin) / spec.along) + 1,
    h: Math.ceil((width + 2 * spec.margin) / spec.across) + 1,
  };
}

/**
 * One runway's paint. `maxTexels` caps both sides (the page passes the device's MAX_TEXTURE_SIZE when smaller):
 * `along` and `across` grow from `spec` until the grid fits, so the bytes allocated are a texture the device can hold.
 */
export function runwayPaint(markings, length, width, spec = PAINT_FIELD, maxTexels = FIELD_MAX_TEXELS) {
  let ds = spec.along, dc = spec.across;
  let grid = paintGrid(length, width, { ...spec, along: ds, across: dc });
  while (grid.w > maxTexels || grid.h > maxTexels) {
    if (grid.w > maxTexels) ds *= (grid.w / maxTexels) * 1.001;
    if (grid.h > maxTexels) dc *= (grid.h / maxTexels) * 1.001;
    if (ds > 1000 || dc > 1000) throw new Error(`runway paint does not fit in ${maxTexels}`);
    grid = paintGrid(length, width, { ...spec, along: ds, across: dc });
  }
  const band = spec.band;
  const s0 = -spec.margin, c0 = -width / 2 - spec.margin;
  const { w, h } = grid;
  const dist = new Float32Array(w * h).fill(band), cover = new Float32Array(w * h);
  for (const m of markings) {
    const P = m.points;
    let sMin = Infinity, sMax = -Infinity, cMin = Infinity, cMax = -Infinity;
    for (const [s, c] of P) { sMin = Math.min(sMin, s); sMax = Math.max(sMax, s); cMin = Math.min(cMin, c); cMax = Math.max(cMax, c); }
    const a0 = Math.max(0, Math.floor((sMin - band - s0) / ds)), a1 = Math.min(w - 1, Math.ceil((sMax + band - s0) / ds));
    const b0 = Math.max(0, Math.floor((cMin - band - c0) / dc)), b1 = Math.min(h - 1, Math.ceil((cMax + band - c0) / dc));
    // Orientation, so that edge distances are positive inside.
    let area = 0;
    for (let k = 0, l = P.length - 1; k < P.length; l = k++) area += (P[l][0] - P[k][0]) * (P[l][1] + P[k][1]);
    const sign = area > 0 ? 1 : -1;
    const edges = P.map((p, k) => {
      const q = P[(k + 1) % P.length], ex = q[0] - p[0], ec = q[1] - p[1], L = Math.hypot(ex, ec) || 1e-9;
      return { p, ex, ec, L, nx: -ec / L * sign, nc: ex / L * sign };
    });
    const inPoly = (s, c) => edges.every((e) => (s - e.p[0]) * e.nx + (c - e.p[1]) * e.nc >= 0);
    for (let row = b0; row <= b1; row++) for (let col = a0; col <= a1; col++) {
      const s = s0 + col * ds, c = c0 + row * dc, k = row * w + col;
      // Distance to the polygon's boundary, signed.
      let dd = Infinity;
      for (const e of edges) {
        const t = Math.min(1, Math.max(0, ((s - e.p[0]) * e.ex + (c - e.p[1]) * e.ec) / (e.L * e.L)));
        dd = Math.min(dd, Math.hypot(s - e.p[0] - t * e.ex, c - e.p[1] - t * e.ec));
      }
      const signed = inPoly(s, c) ? -dd : dd;
      if (signed < dist[k]) dist[k] = signed;
      // Coverage of the texel's footprint (box), 4 x 4 samples.
      let hit = 0;
      for (let u = 0; u < 4; u++) for (let v = 0; v < 4; v++) if (inPoly(s + (u - 1.5) / 4 * ds, c + (v - 1.5) / 4 * dc)) hit++;
      cover[k] = Math.min(1, cover[k] + hit / 16);
    }
  }
  const bytes = new Uint8Array(w * h * 2);
  for (let k = 0; k < w * h; k++) {
    bytes[2 * k] = Math.round(Math.min(255, Math.max(0, 127.5 + 127.5 * dist[k] / band)));
    bytes[2 * k + 1] = Math.round(255 * cover[k]);
  }
  return { w, h, s0, c0, ds, dc, band, bytes };
}

/**
 * Paint for every runway, coarsened together so the atlas they stack into (each row `pad` texels below the last)
 * fits in `maxTexels` on both sides. Each paint is also capped on its own (`runwayPaint`).
 */
export function runwayPaints(runways, spec = PAINT_FIELD, maxTexels = FIELD_MAX_TEXELS, pad = 8) {
  if (!runways.length) return { paints: [], atlasW: 1, atlasH: 1 };
  let along = spec.along, across = spec.across;
  for (let n = 0; n < 12; n++) {
    const s = { ...spec, along, across };
    const paints = runways.map((r) => runwayPaint(r.markings, r.length, r.width, s, maxTexels));
    const atlasW = Math.max(...paints.map((p) => p.w));
    const atlasH = paints.reduce((sum, p) => sum + p.h + pad, 0);
    if (atlasW <= maxTexels && atlasH <= maxTexels) return { paints, atlasW, atlasH };
    if (atlasW > maxTexels) along *= (atlasW / maxTexels) * 1.001;
    if (atlasH > maxTexels) across *= (atlasH / maxTexels) * 1.001;
  }
  throw new Error(`paint atlas does not fit in ${maxTexels}`);
}

// ---- Taxiway paint ([M] AC 150/5340-1M Change 1) --------------------------------------------------------

export const FT = 0.3048;
/**
 * Taxiway markings as lines in the scene's x, z plane: { points: [[x, z], ...], width (m), offset (m, to the right
 * of the line's direction), dash: null or [on, period] (m), kind }. All yellow.
 *  - Centreline: 6 in wide, continuous ([M] 4.2.1.1).
 *  - Enhanced centreline: for the last 150 ft before a runway holding position, dashed lines 6 in wide, 6 in either
 *    side of the centreline, 9 ft dashes with 3 ft gaps ([M] 4.2.1.3, Figure A-17; dash and gap read off the figure:
 *    APPROXIMATE).
 *  - Runway holding position: across the taxiway, four lines 12 in wide with 12 in spaces, the two solid ones on
 *    the taxiway side, the dashed pair (3 ft dashes, 3 ft gaps) on the runway side ([M] 4.2.2, Figure A-18, for
 *    runways with jet operations). Its width spans the taxiway (the pavement field clips it at the edges).
 */
export function taxiwayLines(model, frame) {
  const out = [];
  const xz = (ll) => sceneXZ(frame, ll);
  for (const c of model.centrelines) out.push({ kind: "centreline", points: c.points.map(xz), width: 0.5 * FT, offset: 0, dash: null });
  for (const h of model.holds) {
    const p = xz(h.at);
    // The hold's direction (towards the runway) in east, north; to scene x (east), z (south).
    const ux = h.dir[0], uz = -h.dir[1], len = Math.hypot(ux, uz) || 1, ax = ux / len, az = uz / len;
    const across = [-az, ax], half = h.halfWidth + 6;
    // Four lines across, 12 in wide, centres 0.5, 2.5, 4.5, 6.5 ft from the taxiway-side edge of the marking.
    [[0.5, false], [2.5, false], [4.5, true], [6.5, true]].forEach(([at, dashed]) => {
      const cx = p[0] + ax * (at - 3.5) * FT, cz = p[1] + az * (at - 3.5) * FT;
      out.push({ kind: "hold", points: [[cx - across[0] * half, cz - across[1] * half], [cx + across[0] * half, cz + across[1] * half]], width: 1 * FT, offset: 0, dash: dashed ? [3 * FT, 6 * FT] : null });
    });
    // Enhanced centreline: back from the hold's taxiway side along the nearest centreline, 150 ft.
    const line = nearestLine(out.filter((l) => l.kind === "centreline"), p);
    if (line) {
      const back = walk(line.points, p, [-ax, -az], 150 * FT + 3 * FT);
      if (back.length > 1) for (const side of [-1, 1]) out.push({ kind: "enhanced centreline", points: back, width: 0.5 * FT, offset: side * FT, dash: [9 * FT, 12 * FT] });
    }
  }
  return out;
}

function nearestLine(lines, p) {
  let best = null, bd = 8;
  for (const l of lines) for (let k = 0; k + 1 < l.points.length; k++) {
    const d = segDist(p, l.points[k], l.points[k + 1]);
    if (d < bd) { bd = d; best = l; }
  }
  return best;
}
function segDist(p, a, b) {
  const ex = b[0] - a[0], ez = b[1] - a[1], L2 = ex * ex + ez * ez || 1e-12;
  const t = Math.min(1, Math.max(0, ((p[0] - a[0]) * ex + (p[1] - a[1]) * ez) / L2));
  return Math.hypot(p[0] - a[0] - t * ex, p[1] - a[1] - t * ez);
}
/** Points of a polyline from its point nearest `p`, `length` metres in the direction `dir` (roughly). */
function walk(points, p, dir, length) {
  let k0 = 0, t0 = 0, bd = Infinity;
  for (let k = 0; k + 1 < points.length; k++) {
    const a = points[k], b = points[k + 1], ex = b[0] - a[0], ez = b[1] - a[1], L2 = ex * ex + ez * ez || 1e-12;
    const t = Math.min(1, Math.max(0, ((p[0] - a[0]) * ex + (p[1] - a[1]) * ez) / L2));
    const d = Math.hypot(p[0] - a[0] - t * ex, p[1] - a[1] - t * ez);
    if (d < bd) { bd = d; k0 = k; t0 = t; }
  }
  const a = points[k0], b = points[k0 + 1];
  const start = [a[0] + (b[0] - a[0]) * t0, a[1] + (b[1] - a[1]) * t0];
  const forward = (b[0] - a[0]) * dir[0] + (b[1] - a[1]) * dir[1] >= 0;
  const out = [start];
  let left = length, k = forward ? k0 + 1 : k0, prev = start;
  while (left > 0 && k >= 0 && k < points.length) {
    const q = points[k], d = Math.hypot(q[0] - prev[0], q[1] - prev[1]);
    if (d >= left) { out.push([prev[0] + (q[0] - prev[0]) * left / d, prev[1] + (q[1] - prev[1]) * left / d]); break; }
    out.push(q); left -= d; prev = q; k += forward ? 1 : -1;
  }
  return out;
}

/**
 * Resample a runway's photographed tone (RGBA pixels of the bake's tone sheet, `sheetW` wide; layout `t` from the
 * product) into rows r0.. of the paint atlas (RGBA, `atlasW` wide) laid out as `paint` (runwayPaint), channel B, as
 * 128 x the luminance's ratio to the runway's median (bilinear, in linear light).
 */
export function toneInto(atlas, atlasW, r0, paint, px, sheetW, t) {
  const lin = (v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
  const lut = Float32Array.from({ length: 256 }, (_, v) => lin(v));
  const L = (x, y) => { const k = 4 * (y * sheetW + x); return 0.2126 * lut[px[k]] + 0.7152 * lut[px[k + 1]] + 0.0722 * lut[px[k + 2]]; };
  for (let r = 0; r < paint.h; r++) for (let c = 0; c < paint.w; c++) {
    const s = paint.s0 + c * paint.ds, cc = paint.c0 + r * paint.dc;
    const x = (s - t.s0) / t.ds, y = (cc - t.c0) / t.dc;
    if (x < 0 || y < 0 || x > t.w - 1 || y > t.h - 1) continue;
    const x0 = Math.min(Math.floor(x), t.w - 2), y0 = Math.min(Math.floor(y), t.h - 2), fx = x - x0, fy = y - y0;
    const v = (L(x0, t.row + y0) * (1 - fx) + L(x0 + 1, t.row + y0) * fx) * (1 - fy) + (L(x0, t.row + y0 + 1) * (1 - fx) + L(x0 + 1, t.row + y0 + 1) * fx) * fy;
    atlas[((r0 + r) * atlasW + c) * 4 + 2] = Math.round(Math.min(255, 128 * v / t.median_linear));
  }
}

// ---- Everything the airport's layers need, computed off the page's main thread ------------------------------------

/** At most this many runways get paint (the ground shader's uniform arrays, layers/airport.js). */
export const MAX_RUNWAYS = 2;
/** Floats per taxiway-line vertex: position 3, side 2, half width (m), across (-1 or 1), along (m), dash code. */
export const LINE_FLOATS = 9;
/** Rows between runways in the paint atlas, in texels. */
export const ATLAS_PAD = 8;

/** Ribbon vertices for taxiway lines, every vertex on the physics surface; long segments cut to 3 m. */
export function lineRibbons(lines, tile, frame) {
  const verts = [], idx = [];
  const place = (x, z) => { const [lat, lon] = latLonOf(frame, x, z); return gl3(frame.toNed(lat, lon, tile.ground(lat, lon).height)); };
  for (const l of lines) {
    // Resample: pieces of at most 3 m, offset to the side by l.offset.
    const P = [];
    for (let k = 0; k + 1 < l.points.length; k++) {
      const [a, b] = [l.points[k], l.points[k + 1]], n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 3));
      for (let t = 0; t < n; t++) P.push([a[0] + (b[0] - a[0]) * t / n, a[1] + (b[1] - a[1]) * t / n]);
    }
    P.push(l.points[l.points.length - 1]);
    if (P.length < 2) continue;
    const dash = l.dash ? Math.round(l.dash[1] * 100) * 1000 + Math.round(l.dash[0] * 100) : 0;
    const first = verts.length / LINE_FLOATS;
    let along = 0;
    for (let k = 0; k < P.length; k++) {
      const a = P[Math.max(k - 1, 0)], b = P[Math.min(k + 1, P.length - 1)];
      let tx = b[0] - a[0], tz = b[1] - a[1]; const len = Math.hypot(tx, tz) || 1; tx /= len; tz /= len;
      const side = [-tz, tx];
      const cx = P[k][0] + side[0] * l.offset, cz = P[k][1] + side[1] * l.offset;
      const pos = place(cx, cz);
      for (const s of [-1, 1]) verts.push(...pos, side[0], side[1], l.width / 2, s, along, dash);
      if (k + 1 < P.length) along += Math.hypot(P[k + 1][0] - P[k][0], P[k + 1][1] - P[k][1]);
    }
    for (let k = 0; k + 1 < P.length; k++) { const v = first + 2 * k; idx.push(v, v + 1, v + 2, v + 1, v + 3, v + 2); }
  }
  return [new Float32Array(verts), new Uint32Array(idx)];
}

/**
 * The airport's geometry for its layers (layers/airport.js), with no WebGL: per airport the wheel cells, the ground
 * mesh and the pavement field; the runways' paint atlas and uniforms; the taxiway-line ribbons. `airports` is the
 * manifest's; `product` the parsed airport product or null (NASR runways only); `maxTex` the GPU's texture limit. Every
 * array is a typed array, so the result moves from a worker without a copy (gfx/jobs.js: 0.35 s of the boot's main
 * thread, gradsim-pacing-2026-12-12).
 */
export function airportGeometry({ frame, tile, airports, product, maxTex }) {
  const model = product ? parseAirport(product) : null;
  // One group per airport. A product is one airport; NASR runways are grouped so each field covers that airport
  // and not the ground between airports (New York's three fields are a few kilometres each, not 26 km square).
  const groups = model ? [model.outline.map((poly) => poly.map((r) => r.map((ll) => sceneXZ(frame, ll))))] : runwayGroups(airports, frame);
  const built = groups.filter((g) => g.length).map((group) => {
    const cells = wheelCells(tile, frame, group, WHEEL_REACH);
    return { cells, mesh: groundMesh(tile, frame, cells), field: pavementField(group, PAVEMENT_FIELD, maxTex) };
  });
  const cells = new Uint8Array(built[0].cells.length);
  for (const b of built) for (let k = 0; k < cells.length; k++) if (b.cells[k] > cells[k]) cells[k] = b.cells[k];

  // Runways, longest first (it owns an intersection), each with its paint laid out into one atlas.
  const raws = airports.flatMap((a) => a.runways).map((raw) => ({ raw, rw: parseRunway(raw) })).sort((a, b) => b.rw.length - a.rw.length).slice(0, MAX_RUNWAYS);
  const laid = runwayPaints(raws.map(({ rw }) => ({ markings: runwayMarkings(rw), length: rw.length, width: rw.width })), PAINT_FIELD, maxTex, ATLAS_PAD);
  const { paints, atlasW, atlasH } = laid;
  // RGBA: R the paint's distance field, G its coverage, B the runway's photographed tone (128 = its median), A unused.
  const atlas = new Uint8Array(atlasW * atlasH * 4);
  for (let k = 0; k < atlas.length; k += 4) { atlas[k] = 255; atlas[k + 2] = 128; atlas[k + 3] = 255; }
  let row = 0;
  const rows = paints.map((p) => {
    const r0 = row;
    for (let r = 0; r < p.h; r++) for (let c = 0; c < p.w; c++) {
      const a = ((r0 + r) * atlasW + c) * 4, b = (r * p.w + c) * 2;
      atlas[a] = p.bytes[b]; atlas[a + 1] = p.bytes[b + 1];
    }
    row += p.h + ATLAS_PAD;
    return r0;
  });
  const rwUniforms = raws.map(({ raw, rw }, k) => {
    const [A, B] = raw.ends.map((e) => sceneXZ(frame, [e.lat, e.lon]));
    const L = Math.hypot(B[0] - A[0], B[1] - A[1]);
    const p = paints[k];
    return {
      A: [A[0], A[1], (B[0] - A[0]) / L, (B[1] - A[1]) / L],
      B: [rw.length, rw.width / 2, rw.ends[0].threshold, rw.ends[1].threshold],
      P: [p.s0 - p.ds / 2, p.c0 - p.dc / 2, 1 / (atlasW * p.ds), 1 / (atlasH * p.dc)],
      R: [rows[k], 0],
    };
  });
  const lines = model ? taxiwayLines(model, frame) : [];
  const [lineVerts, lineIdx] = lineRibbons(lines, tile, frame);
  return {
    outlinePolygons: groups.reduce((n, g) => n + g.length, 0), built, cells,
    // The paint's layout only (its bytes are in the atlas): what the runway tone is resampled into (`runwayTone`).
    paints: paints.map(({ w, h, s0, ds, c0, dc }) => ({ w, h, s0, ds, c0, dc })), runwayIds: raws.map(({ raw }) => raw.id),
    atlas, atlasW, atlasH, rows, rwUniforms, lineCount: lines.length, holds: model?.holds.length ?? 0, lineVerts, lineIdx,
  };
}

/** `airportGeometry` from the terrain tile's bytes and the scene's anchor, as a worker gets them (gfx/jobs-worker.js). */
export function airportGeometryFrom({ tileBytes, anchor, ...rest }) {
  return airportGeometry({ ...rest, tile: parseTile(tileBytes), frame: localFrame(anchor.lat, anchor.lon, anchor.elevation) });
}

/**
 * The runways' photographed tone (the bake's tone sheet, RGBA `px` `sheetW` wide; `tone` the product's runway_tone)
 * resampled into the paint atlas's B channel, for each runway `runwayIds[k]` laid out as `paints[k]` from row
 * `rows[k]`. Returns the atlas.
 */
export function runwayTone({ atlas, atlasW, rows, paints, runwayIds, px, sheetW, tone }) {
  runwayIds.forEach((id, k) => {
    const t = tone.runways.find((r) => r.runway === id);
    if (t) toneInto(atlas, atlasW, rows[k], paints[k], px, sheetW, t);
  });
  return atlas;
}

/** `runwayTone` from the tone sheet's encoded bytes (a worker's or the page's own image decoder). */
export async function runwayToneFrom({ bytes, ...rest }) {
  const bmp = await createImageBitmap(new Blob([bytes], { type: "image/webp" }), { colorSpaceConversion: "none" });
  const cv = typeof OffscreenCanvas === "function" ? new OffscreenCanvas(bmp.width, bmp.height) : Object.assign(document.createElement("canvas"), { width: bmp.width, height: bmp.height });
  const g = cv.getContext("2d"); g.drawImage(bmp, 0, 0);
  return runwayTone({ ...rest, px: g.getImageData(0, 0, bmp.width, bmp.height).data, sheetW: bmp.width });
}
