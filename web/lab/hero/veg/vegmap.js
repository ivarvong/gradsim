// The region's vegetation raster (bake/vegmap.py): NDVI, tree-crown likelihood and evergreen likelihood from USDA NAIP
// 4-band imagery at about 5 m, for placing trees and drawing far forest where no tree was measured by lidar.
//
//   const veg = await loadVegMap("/world/");          // the directory that holds world.json
// By default only the crown likelihood is loaded (the runtime copy: channels = 1, data[row * cols + col] = G);
// with { full: true } the RGB product (channels = 4):
//   veg.data[4 * (row * veg.cols + col) + 0]            R: NDVI byte            ndvi = veg.ndviOf(byte)
//   veg.data[... + 1]                                   G: tree-crown likelihood, 0..255 (tree at >= 128)
//   veg.data[... + 2]                                   B: evergreen likelihood GIVEN tree, 0..255 (see manifest.channels.b:
//                                                          `has_skill` false means the channel is a constant)
//   veg.data[... + 3]                                   A: 255
//
// Frame W and the raster convention of data/WORLD.md: row 0 = SOUTH, index = row * cols + col, (x0, z0) = W position
// of the centre of sample (0, 0), sample (i, j) at x0 + j dx, z0 + i dz with dz < 0. 4096 x 4096, 5.13 m east-west by
// 6.78 m north-south: the same grid as world.js `water.mask`. `data` is RGBA (4 bytes a pixel, 67 MB), ready for an
// rgba8unorm texture (upload it with row 0 at v = 0 = south).
//
// How the file is found: `world.json` entry `vegmap` ({ file: "vegmap-<sha12>.json" }) when the bake registered one
// (bake/vegmap.py --register), else the name below, which the bake prints. The JSON manifest names the WebP.
// The WebP is lossless RGB with no alpha, so the canvas's premultiplied storage cannot change a byte; the decode asks
// for no colour conversion.
import { bytes as early } from "../../../files.js";
import { prepareAsset } from "../../../gfx/jobs.js";
import { FIT, thin } from "../fit.js";
import { LAT0, LON0, M_NORTH, M_EAST } from "../data/frame.js";

/** The manifest of the last bake (bake/vegmap.py prints it). Used when world.json has no `vegmap` entry. */
export const VEGMAP_MANIFEST = "vegmap-059fbf741c4a.json";

const BITMAP = { premultiplyAlpha: "none", colorSpaceConversion: "none" };

const decodeRGBA = async (bytes) => {
  const bmp = await createImageBitmap(new Blob([bytes], { type: "image/webp" }), BITMAP);
  const g = new OffscreenCanvas(bmp.width, bmp.height).getContext("2d", { willReadFrequently: true });
  g.drawImage(bmp, 0, 0); bmp.close?.();
  return g.getImageData(0, 0, g.canvas.width, g.canvas.height);
};
/** The two pictures' bytes as the numbers kept of them, row 0 south: { data, ndvi, cols, rows }. Pure: a worker's work (gfx/jobkinds.js "vegmap"). */
export async function readMaps({ files: [main, second], full, cols, rows, keep }, decode = decodeRGBA) {
  const img = await decode(main);
  if (img.width !== cols || img.height !== rows) throw new Error(`vegmap: image is ${img.width} x ${img.height}, manifest says ${cols} x ${rows}`);
  // The image's row 0 is north; ours is south.
  const channels = full ? 4 : 1, src = img.data, line = cols * 4;
  let data = new Uint8Array(cols * rows * channels);
  if (full) for (let r = 0; r < rows; r++) data.set(src.subarray((rows - 1 - r) * line, (rows - r) * line), r * line);
  else for (let r = 0; r < rows; r++) { const s0 = (rows - 1 - r) * line, d0 = r * cols; for (let c = 0; c < cols; c++) data[d0 + c] = src[s0 + 4 * c]; }
  // The NDVI runtime copy (grass): one byte a pixel, row 0 south, ndvi = byte / 255 * 1.2 - 0.2.
  let ndvi = null;
  if (second) {
    const s2 = (await decode(second)).data;
    ndvi = new Uint8Array(cols * rows);
    for (let r = 0; r < rows; r++) { const s0 = (rows - 1 - r) * line, d0 = r * cols; for (let c = 0; c < cols; c++) ndvi[d0 + c] = s2[s0 + 4 * c]; }
  } else if (full) { ndvi = new Uint8Array(cols * rows); for (let k = 0; k < cols * rows; k++) ndvi[k] = data[4 * k]; }
  if (keep > 1) { data = thin(data, cols, rows, channels, keep).data; if (ndvi) ndvi = thin(ndvi, cols, rows, 1, keep).data; cols = cols / keep | 0; rows = rows / keep | 0; }
  return { data, ndvi, cols, rows };
}

/** NDVI of a channel-R byte: byte / 255 * 1.2 - 0.2 (-0.2 .. 1). */
export const ndviOf = (v) => v / 255 * 1.2 - 0.2;

/**
 * base: URL of the world directory, with its trailing slash. opts: fetchBytes(url) -> ArrayBuffer, decodeRGBA(bytes) ->
 * { width, height, data } (tests replace these), manifest (a file name, to skip world.json).
 * Returns { cols, rows, x0, z0, dx, dz, data: Uint8Array RGBA with row 0 south, ndviOf(byte), treeAt(x, z), sample(x, z),
 * manifest }.
 */
export async function loadVegMap(base, opts = {}) {
  const fetchBytes = opts.fetchBytes ?? early;
  const json = async (u) => JSON.parse(new TextDecoder().decode(await fetchBytes(u)));
  let name = opts.manifest;
  if (!name) {
    try { name = (await json(base + "world.json")).vegmap?.file; } catch { /* no world manifest: use the default */ }
    name ??= VEGMAP_MANIFEST;
  }
  const manifest = await json(base + name);
  // The renderer reads the runtime copy (`manifest.runtime`: channel G alone, greyscale, in git) unless asked for the
  // full RGB product (`opts.full`; 20 MB, rebuilt by bake/vegmap.py, not in git). channels = 1 or 4.
  const full = !!opts.full || !manifest.runtime, channels = full ? 4 : 1, G = full ? 1 : 0;
  const files = await Promise.all([full ? manifest.file : manifest.runtime.file, opts.ndvi !== false && manifest.runtime_ndvi?.file].map((f) => (f ? fetchBytes(base + f) : null)));
  // A phone keeps one pixel of every FIT.vegmap squared (fit.js): the grid below is then the smaller one's.
  const input = { files, full, cols: manifest.grid.cols, rows: manifest.grid.rows, keep: FIT.vegmap };
  const { data, ndvi, cols, rows } = (opts.decodeRGBA ? null : await prepareAsset("vegmap", input)) ?? await readMaps(input, opts.decodeRGBA);
  const b = manifest.bounds, dLon = (b.east - b.west) / cols, dLat = (b.north - b.south) / rows;
  // The world frame (README "World interface": ctx.frame) when given; the HPN constants only as a fallback.
  const fr = opts.frame ?? { lat0: LAT0, lon0: LON0, mNorth: M_NORTH, mEast: M_EAST };
  const x0 = (b.west + dLon / 2 - fr.lon0) * fr.mEast, z0 = -(b.south + dLat / 2 - fr.lat0) * fr.mNorth, dx = dLon * fr.mEast, dz = -dLat * fr.mNorth;
  /** Nearest pixel's [ndvi, tree 0..1, evergreen 0..1] at a W position (clamped to the region). */
  const sample = (x, z) => {
    const j = Math.min(cols - 1, Math.max(0, Math.round((x - x0) / dx))), i = Math.min(rows - 1, Math.max(0, Math.round((z - z0) / dz)));
    const k = channels * (i * cols + j);
    return full ? [ndviOf(data[k]), data[k + 1] / 255, data[k + 2] / 255] : [NaN, data[k] / 255, NaN];
  };
  return { cols, rows, x0, z0, dx, dz, data, channels, crown: G, ndvi, row0: "south", ndviOf, sample, treeAt: (x, z) => sample(x, z)[1], manifest };
}
