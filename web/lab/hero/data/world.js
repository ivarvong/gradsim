// The hero prototype's ground data: every baked product of web/world/ as plain CPU arrays in the world frame W
// (frame.js: x east m, y ellipsoidal m, z = -north m, affine in lat/lon about HPN; no curvature baked in).
// Conventions for every raster returned here: row 0 = SOUTH unless said otherwise, index = row * cols + col, and
// (x0, z0) is the W position of the CENTRE of sample (0, 0); sample (i, j) is at x = x0 + j dx, z = z0 + i dz (dz < 0).
// WORLD.md beside this file has sources, true resolutions and caveats. No GPU objects; no hash checks (the flight
// page's loaders do those).
import { LAT0, LON0, M_NORTH, M_EAST, toGeo } from "./frame.js";
import { parseTile } from "../../../world.js";
import { parseVectors, parseGrid, waterMask, NLCD } from "../../../surroundings.js";
import { decodeHeight } from "../../../world/conus.js";

const text = (buf) => new TextDecoder().decode(buf);
const X = (lon) => (lon - LON0) * M_EAST, Z = (lat) => -(lat - LAT0) * M_NORTH;
const smooth = (a, b, v) => { const t = Math.min(1, Math.max(0, (v - a) / (b - a))); return t * t * (3 - 2 * t); };
const BITMAP = { colorSpaceConversion: "none", premultiplyAlpha: "none" };

/**
 * The colour-only image of a lossy WebP that has an alpha plane (RIFF VP8X + ALPH + "VP8 "), as a simple WebP of its
 * "VP8 " chunk alone; null for any other file. Why: a 2D canvas stores premultiplied pixels, so getImageData returns
 * RGB = 0 wherever alpha = 0, and the Blue Marble tiles have alpha 0 on all LAND. Decode this for RGB, the original for A.
 */
export function opaqueWebp(bytes) {
  const b = new Uint8Array(bytes), dv = new DataView(b.buffer, b.byteOffset, b.byteLength), cc = (o) => String.fromCharCode(...b.subarray(o, o + 4));
  if (cc(0) !== "RIFF" || cc(12) !== "VP8X") return null;
  let alpha = false;
  for (let o = 12; o + 8 <= b.length;) {
    const n = dv.getUint32(o + 4, true);
    if (cc(o) === "ALPH") alpha = true;
    if (cc(o) === "VP8 ") {
      if (!alpha) return null;
      const out = new Uint8Array(12 + 8 + n + (n & 1)), ov = new DataView(out.buffer);
      out.set([82, 73, 70, 70], 0); ov.setUint32(4, out.length - 8, true); out.set([87, 69, 66, 80], 8);
      out.set(b.subarray(o, o + 8 + n), 12);
      return out;
    }
    o += 8 + n + (n & 1);
  }
  return null;
}

/** WebP bytes -> { width, height, data: RGBA bytes, row 0 = image top }, exact and never premultiplied (browser only). */
export async function decodeRGBA(bytes) {
  const px = async (b) => {
    const bmp = await createImageBitmap(new Blob([b], { type: "image/webp" }), BITMAP);
    const g = new OffscreenCanvas(bmp.width, bmp.height).getContext("2d", { willReadFrequently: true });
    g.drawImage(bmp, 0, 0); bmp.close();
    return g.getImageData(0, 0, g.canvas.width, g.canvas.height);
  };
  const full = await px(bytes), rgbOnly = opaqueWebp(bytes);
  if (rgbOnly) { const o = (await px(rgbOnly)).data, d = full.data; for (let k = 0; k < d.length; k += 4) { d[k] = o[k]; d[k + 1] = o[k + 1]; d[k + 2] = o[k + 2]; } }
  return { width: full.width, height: full.height, data: full.data };
}

const inflate = async (bytes) => new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate"))).arrayBuffer());

// ---- 1. Terrain: the 1" tile ------------------------------------------------------------------------------------
function terrainOf(tile) {
  const { rows, cols, south, west, step } = tile, heights = new Float32Array(rows * cols);
  for (let i = 0, k = 0; i < rows; i++) for (let j = 0; j < cols; j++, k++) heights[k] = tile.height(i, j);
  let g = 0;                                           // GEOID18 height (N, about -30.7 m): mean of a 9 x 9 sample
  for (let a = 0; a < 9; a++) for (let b = 0; b < 9; b++) g += tile.geoid(south + a / 8 * (rows - 1) * step, west + b / 8 * (cols - 1) * step) / 81;
  return { rows, cols, heights, x0: X(west), z0: Z(south), dx: step * M_EAST, dz: -step * M_NORTH, geoid: g,
    /** Exact geoid height at a W position: MSL = ellipsoidal - geoid. */
    geoidAt: (x, z) => tile.geoid(...toGeo(x, z)) };
}

// ---- 2. Fine DEM residual ---------------------------------------------------------------------------------------
async function fineOf(info, bytes, decode) {
  const img = await decode(bytes), { rows, cols } = info;
  if (img.width !== cols || img.height !== rows) throw new Error("fine DEM: unexpected size");
  const residual = new Float32Array(rows * cols);
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) residual[(rows - 1 - r) * cols + c] = (img.data[4 * (r * cols + c)] - 128) * 0.1;
  return { rows, cols, residual, perNode: info.per_node, nodes: info.region_nodes, x0: X(info.west), z0: Z(info.south), dx: info.step_deg * M_EAST, dz: -info.step_deg * M_NORTH };
}

// ---- 4. Canopy (SIMCAN1, bake/wide.py; web/layers/objects.js parseCanopy) ----------------------------------------
async function canopyOf(buffer) {
  const bytes = new Uint8Array(buffer), dv = new DataView(buffer);
  if (text(bytes.subarray(0, 8)) !== "SIMCAN1\0") throw new Error("not a canopy product");
  const hl = dv.getUint32(8, true), h = JSON.parse(text(bytes.subarray(16, 16 + hl))), n = h.rows * h.cols;
  const body = await inflate(bytes.subarray(16 + hl));
  if (body.length !== 2 * n) throw new Error("canopy product: body has the wrong length");
  const height = new Float32Array(n), cover = new Float32Array(n), groundShare = new Uint8Array(n);
  for (let k = 0; k < n; k++) { const p = body[n + k]; height[k] = body[k]; cover[k] = ((p >> 2) & 7) / 7; groundShare[k] = p & 3; }
  // Cell (i, j) covers [south + i dlat, south + (i + 1) dlat): its centre is half a cell in.
  return { rows: h.rows, cols: h.cols, cover, height, groundShare, row0: "south", calibration: h.cover_calibration,
    x0: X(h.bounds.west + h.dlon / 2), z0: Z(h.bounds.south + h.dlat / 2), dx: h.dlon * M_EAST, dz: -h.dlat * M_NORTH };
}

// ---- 5. Water ---------------------------------------------------------------------------------------------------
/** Antialiased even-odd coverage of each feature's rings on a size x size grid over the product's bounds, row 0 south. */
export function rasteriseWater(water, size) {
  const { coords, q } = water, s = size / q, mask = new Uint8Array(size * size);
  if (typeof OffscreenCanvas !== "undefined") {
    const g = new OffscreenCanvas(size, size).getContext("2d", { willReadFrequently: true });
    g.fillStyle = "#fff";                               // canvas row = northing, so row 0 is south with no flip
    for (const f of water.features) {
      g.beginPath();
      for (const [start, n] of f.parts) { for (let k = start; k < start + n; k++) g[k === start ? "moveTo" : "lineTo"](coords[2 * k] * s, coords[2 * k + 1] * s); g.closePath(); }
      g.fill("evenodd");
    }
    const d = g.getImageData(0, 0, size, size).data;
    for (let k = 0; k < mask.length; k++) mask[k] = d[4 * k + 3];
    return mask;
  }
  // No canvas (node, tests): scanlines at 4 sub-rows a pixel, exact coverage along each row.
  const SUB = 4, acc = new Float32Array(size);
  for (const f of water.features) {
    let lo = Infinity, hi = -Infinity;
    for (const [start, n] of f.parts) for (let k = start; k < start + n; k++) { lo = Math.min(lo, coords[2 * k + 1] * s); hi = Math.max(hi, coords[2 * k + 1] * s); }
    for (let r = Math.max(0, Math.floor(lo)); r <= Math.min(size - 1, Math.floor(hi)); r++) {
      acc.fill(0);
      for (let u = 0; u < SUB; u++) {
        const y = r + (u + 0.5) / SUB, xs = [];
        for (const [start, n] of f.parts) for (let k = start, m = start + n - 1; k < start + n; m = k++) {
          const ya = coords[2 * m + 1] * s, yb = coords[2 * k + 1] * s;
          if ((ya > y) !== (yb > y)) xs.push(coords[2 * m] * s + (y - ya) * (coords[2 * k] - coords[2 * m]) * s / (yb - ya));
        }
        xs.sort((a, b) => a - b);
        for (let p = 0; p + 1 < xs.length; p += 2) {
          const a = Math.max(0, xs[p]), b = Math.min(size, xs[p + 1]);
          for (let c = Math.floor(a); c < b; c++) acc[c] += (Math.min(b, c + 1) - Math.max(a, c)) / SUB;
        }
      }
      for (let c = 0; c < size; c++) if (acc[c] > 0) mask[r * size + c] = Math.min(255, mask[r * size + c] + Math.round(acc[c] * 255));
    }
  }
  return mask;
}

function waterOf(water, tile, cover, size, nlcdUnion) {
  const b = water.bounds, mask = rasteriseWater(water, size), nodeFeature = waterMask(tile, water);
  // NLCD open water (class 11) the NHD product does not carry (bodies under its 2 ha floor, and anything NHD leaves
  // out): nodes of class 11 with no NHD-water node within 2 nodes, added as a smoothed 30 m blob. Lakes that NHD has
  // keep their vector shoreline untouched.
  let nlcdNodes = 0;
  if (nlcdUnion && cover) {
    const { rows, cols } = tile, extra = new Uint8Array(rows * cols);
    const near = (i, j) => { for (let a = Math.max(0, i - 2); a <= Math.min(rows - 1, i + 2); a++) for (let c = Math.max(0, j - 2); c <= Math.min(cols - 1, j + 2); c++) if (nodeFeature[a * cols + c]) return true; return false; };
    for (let i = 0, k = 0; i < rows; i++) for (let j = 0; j < cols; j++, k++) if (cover.values[k] === 11 && !nodeFeature[k] && !near(i, j)) { extra[k] = 1; nlcdNodes++; }
    for (let r = 0; r < size; r++) {
      const fi = Math.min(rows - 1.001, Math.max(0, (r + 0.5) / size * (rows - 1))), i = Math.floor(fi), ty = fi - i;
      for (let c = 0; c < size; c++) {
        const fj = Math.min(cols - 1.001, Math.max(0, (c + 0.5) / size * (cols - 1))), j = Math.floor(fj), tx = fj - j, k = i * cols + j;
        if (!(extra[k] | extra[k + 1] | extra[k + cols] | extra[k + cols + 1])) continue;
        const v = (extra[k] * (1 - tx) + extra[k + 1] * tx) * (1 - ty) + (extra[k + cols] * (1 - tx) + extra[k + cols + 1] * tx) * ty;
        mask[r * size + c] = Math.max(mask[r * size + c], Math.round(255 * smooth(0.35, 0.65, v)));
      }
    }
  }
  const dLon = (b.east - b.west) / size, dLat = (b.north - b.south) / size;
  const features = water.features.map((f) => ({ name: f.name ?? null, type: f.type, ftype: f.ftype, height: f.height, msl: f.msl, area_m2: f.area_m2,
    tidal: [312, 445, 493].includes(f.ftype), inside: [X(f.inside[1]), Z(f.inside[0])] }));
  return { size, mask, x0: X(b.west + dLon / 2), z0: Z(b.south + dLat / 2), dx: dLon * M_EAST, dz: -dLat * M_NORTH,
    /** Per terrain node (901 x 901, row 0 south): 1 + index into `features` of the NHD polygon covering it, else 0. */
    nodeFeature, features, nlcdNodes };
}

// ---- 6. Imagery: a description of the NAIP pyramid ---------------------------------------------------------------
function imageryOf(base, entry, index, fetchBytes) {
  const b = index.bounds, T = index.tile, G = index.gutter, C = T - 2 * G, dir = base + entry.dir + "/";
  const levels = Array.from({ length: index.levels }, (_, level) => {
    const n = 1 << level;
    return { level, n, tx0: n, ty0: n, tx1: -1, ty1: -1, count: 0, present: new Uint8Array(n * n),   // present[y * n + x], y north from the south edge
      metresPerPixelX: (b.east - b.west) * M_EAST / (C * n), metresPerPixelZ: (b.north - b.south) * M_NORTH / (C * n) };
  });
  const hashes = new Map();
  for (const [k, x, y, h] of index.tiles) {
    const L = levels[k]; L.present[y * L.n + x] = 1; L.count++; hashes.set(`${k}-${x}-${y}`, h);
    L.tx0 = Math.min(L.tx0, x); L.tx1 = Math.max(L.tx1, x); L.ty0 = Math.min(L.ty0, y); L.ty1 = Math.max(L.ty1, y);
  }
  const url = (level, x, y) => `${dir}${level}-${x}-${y}.webp`;
  const has = (level, x, y) => { const L = levels[level]; return !!L && x >= 0 && y >= 0 && x < L.n && y < L.n && L.present[y * L.n + x] === 1; };
  return {
    bounds: { x0: X(b.west), z0: Z(b.south), x1: X(b.east), z1: Z(b.north) },     // SW corner (x0, z0), NE corner (x1, z1): z1 < z0
    tile: T, gutter: G, payload: C, levels, url, has, hash: (level, x, y) => hashes.get(`${level}-${x}-${y}`) ?? null,
    encoding: "sRGB", meanLinearLuminance: index.mean_linear_luminance, albedoScale: 0.10 / index.mean_linear_luminance,
    ctMatch: index.ct_match, pavementCleaned: index.pavement_cleaned,
    /** W rectangle of a tile's payload: { x0, z0 } its SW corner, { x1, z1 } its NE corner. */
    tileBounds(level, x, y) { const n = 1 << level, w = (b.east - b.west) / n, h = (b.north - b.south) / n; return { x0: X(b.west + x * w), z0: Z(b.south + y * h), x1: X(b.west + (x + 1) * w), z1: Z(b.south + (y + 1) * h) }; },
    /** The tile's 240 x 240 payload (gutter cropped) as an ImageBitmap: row 0 = NORTH, sRGB bytes untouched, not premultiplied. */
    async decodeTile(level, x, y) {
      if (!has(level, x, y)) return null;
      return createImageBitmap(new Blob([await fetchBytes(url(level, x, y))], { type: "image/webp" }), G, G, C, C, BITMAP);
    },
    /** The whole 256 x 256 tile with its 8 px gutter of neighbouring ground (for filtering across tile edges). */
    async decodeTileWithGutter(level, x, y) {
      if (!has(level, x, y)) return null;
      return createImageBitmap(new Blob([await fetchBytes(url(level, x, y))], { type: "image/webp" }), BITMAP);
    },
  };
}

// ---- 7. Far ground: ETOPO relief and Blue Marble colour from the continental quadtree ----------------------------
async function farOf(base, opts, fetchBytes, decode, seaHeight) {
  const cb = base + "conus/", man = JSON.parse(text(await fetchBytes(cb + "manifest.json")));
  const half = opts.farHalf ?? 262000, size = opts.farSize ?? 1025, d = 2 * half / (size - 1);
  const month = String(opts.month ?? 10).padStart(2, "0");
  const [north, west] = toGeo(-half, -half), [south, east] = toGeo(half, half);
  const packs = new Map();
  /** A mosaic of one level of one layer over the square: `cells` per tile side, `edge` extra shared samples (posts). */
  async function mosaic(layer, z, cells, edge, gutter, channels, fill, put) {
    const ix = JSON.parse(text(await fetchBytes(cb + layer.index.file))), s = 180 / 2 ** z;
    const tx0 = Math.floor((west + 180) / s), tx1 = Math.floor((east + 180) / s), ty0 = Math.floor((90 - north) / s), ty1 = Math.floor((90 - south) / s);
    const w = (tx1 - tx0 + 1) * cells + edge, h = (ty1 - ty0 + 1) * cells + edge, out = new (channels === 1 ? Float32Array : Uint8ClampedArray)(w * h * channels);
    for (let k = 0; k < out.length; k++) out[k] = fill[k % channels];
    const jobs = [];
    for (let ty = ty0; ty <= ty1; ty++) for (let tx = tx0; tx <= tx1; tx++) {
      const e = ix.levels[z]?.[tx + "/" + ty];
      if (!e) continue;
      const name = ix.packs[e[3]];
      if (!packs.has(name)) packs.set(name, fetchBytes(cb + name));
      jobs.push(packs.get(name).then((p) => decode(p.slice(e[4], e[4] + e[5]))).then((img) => {
        const n = cells + edge;
        for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) put(out, ((ty - ty0) * cells + r) * w + (tx - tx0) * cells + c, img.data, 4 * ((r + gutter) * img.width + c + gutter));
      }));
    }
    await Promise.all(jobs);
    // Fractional mosaic sample (row from the north, column from the west) of a latitude and longitude.
    return { out, w, h, at: (lat, lon) => [(90 - ty0 * s - lat) / s * cells, (lon + 180 - tx0 * s) / s * cells], degPerSample: s / cells };
  }
  const tl = man.layers.terrain, cl = man.layers.color.months[month], enc = man.encodings.terrain, P = man.scheme.terrain_posts - 1, img = man.scheme.image;
  const nl = man.layers.night, aux = man.scheme.aux;
  if (!cl) throw new Error("no Blue Marble month " + month);
  const [T, Cm, Nm] = await Promise.all([
    mosaic(tl, tl.depth, P, 1, 0, 1, [seaHeight], (o, k, d8, q) => { o[k] = decodeHeight(d8[q], d8[q + 1], d8[q + 2], enc); }),
    mosaic(cl, cl.depth, img.size - 2 * img.gutter, 0, img.gutter, 4, [0, 0, 0, 255], (o, k, d8, q) => { o[4 * k] = d8[q]; o[4 * k + 1] = d8[q + 1]; o[4 * k + 2] = d8[q + 2]; o[4 * k + 3] = d8[q + 3]; }),
    // VIIRS night radiance code (bake/conus.py NIGHT_CODE, 2.6 km at its depth): where the far ground is built up.
    nl ? mosaic(nl, nl.depth, aux.size - 2 * aux.gutter, 0, aux.gutter, 1, [0], (o, k, d8, q) => { o[k] = d8[q]; }).catch(() => null) : null,
  ]);
  const heights = new Float32Array(size * size), color = new Uint8ClampedArray(size * size * 4);
  const lerp = (M, ch, fy, fx, q) => {
    const y = Math.min(M.h - 1.001, Math.max(0, fy)), x = Math.min(M.w - 1.001, Math.max(0, fx)), i = Math.floor(y), j = Math.floor(x), ty = y - i, tx = x - j, k = (i * M.w + j) * ch + q;
    return (M.out[k] * (1 - tx) + M.out[k + ch] * tx) * (1 - ty) + (M.out[k + M.w * ch] * (1 - tx) + M.out[k + M.w * ch + ch] * tx) * ty;
  };
  for (let r = 0; r < size; r++) for (let c = 0; c < size; c++) {
    const [lat, lon] = toGeo(-half + c * d, half - r * d), k = r * size + c;
    const [ty, tx] = T.at(lat, lon), [cy, cx] = Cm.at(lat, lon);
    heights[k] = lerp(T, 1, ty, tx, 0);
    for (let q = 0; q < 4; q++) color[4 * k + q] = lerp(Cm, 4, cy - 0.5, cx - 0.5, q);     // pixel centres are half a pixel in
    // Alpha is Blue Marble's water share (the shader's water is smoothstep(0.35, 0.65, a)). Below a quarter, where
    // that reads as land anyway, it carries the night-light code instead: a = 0.24 * code / 255, the built-up share.
    if (Nm && color[4 * k + 3] < 64) { const [ny, nx] = Nm.at(lat, lon); color[4 * k + 3] = Math.round(0.24 * lerp(Nm, 1, ny - 0.5, nx - 0.5, 0)); }
  }
  return { size, heights, color, x0: -half, z0: half, dx: d, dz: -d, month,
    nativeMetres: { heightX: T.degPerSample * M_EAST, heightZ: T.degPerSample * M_NORTH, colorX: Cm.degPerSample * M_EAST, colorZ: Cm.degPerSample * M_NORTH },
    seam: man.seams?.hpn ?? null };
}

/**
 * Everything the hero renderer draws the ground from. `base`: URL of web/world/ (with its trailing slash).
 * opts: month (1-12, Blue Marble month, default 10), waterSize (4096), nlcdWater (true), far (true), farHalf (262000 m: the clipmap's reach),
 * farSize (1025), fetchBytes(url) -> ArrayBuffer and decodeRGBA(bytes) -> { width, height, data } (tests replace these).
 */
export async function loadHeroWorld(base, opts = {}) {
  const fetchBytes = opts.fetchBytes ?? (async (u) => { const r = await fetch(u); if (!r.ok) throw new Error(`${u}: HTTP ${r.status}`); return r.arrayBuffer(); });
  const decode = opts.decodeRGBA ?? decodeRGBA;
  const manifest = JSON.parse(text(await fetchBytes(base + "world.json")));
  const file = (kind) => fetchBytes(base + manifest[kind].file);
  const [tileB, fineB, coverB, canopyB, waterB, indexB] = await Promise.all(["terrain", "fine_terrain", "landcover", "canopy", "water", "imagery"].map(file));
  const tile = parseTile(tileB), terrain = terrainOf(tile);
  const cover = await parseGrid(coverB), vectors = parseVectors(waterB);
  const [fine, canopy, far] = await Promise.all([
    fineOf(manifest.fine_terrain, fineB, decode), canopyOf(canopyB),
    opts.far === false ? null : farOf(base, opts, fetchBytes, decode, terrain.geoid),
  ]);
  return {
    manifest, terrain, fine,
    landcover: { rows: cover.rows, cols: cover.cols, classes: cover.values, table: NLCD, names: manifest.landcover.classes },
    canopy,
    water: waterOf(vectors, tile, cover, opts.waterSize ?? 4096, opts.nlcdWater !== false),
    imagery: imageryOf(base, manifest.imagery, JSON.parse(text(indexB)), fetchBytes),
    far,
  };
}
