// The continental base's data as the page sees it (bake/conus.py, bake/conus_pack.py): its manifest, the per-level
// indexes (lazily fetched, each hash-checked against the manifest), and the jobs that fetch, check and decode one tile
// for the streaming scheduler (world/stream.js). Two layouts, the same tiles:
//   - the published copy (`web/world/conus/`): the tiles of a level sit end to end in packs (a host that publishes a
//     limited number of files); a tile is sliced out of its pack by the level index's offset and length;
//   - a tile host (`?tiles=<base URL>`): every tile its own immutable file `<layer>/<z>/<x>/<y>.<sha12>.webp`, as the
//     pipeline's tree lays them out (docs/serving.md), to the depth the host carries.
// Either way the tile's SHA-256 (first 16 hex digits) must match its index entry before it is decoded.

const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
export async function sha256Hex(buf) {
  if (!globalThis.crypto?.subtle) return null;
  return hex(await crypto.subtle.digest("SHA-256", buf));
}

/** Night radiance from the aux tile's red byte (bake/conus.py NIGHT_CODE): nW cm-2 sr-1. */
export function nightRadiance(code, enc = { L0: 0.5, Lsat: 38.2, max: 254 }) {
  if (code >= 255) return enc.Lsat;
  return enc.L0 * (Math.exp(code / enc.max * Math.log1p(enc.Lsat / enc.L0)) - 1);
}

/** Height above the ellipsoid (m) from a terrain tile's RGB bytes (bake/conus.py HEIGHT_CODE). */
export const decodeHeight = (r, g, b, enc = { scale: 4, offset: -1000 }) => (r * 65536 + g * 256 + b) / enc.scale + enc.offset;

/**
 * The base: `manifest` (world/conus/world.json), `base` its directory URL, `tiles` an optional tile host's base URL,
 * `fetchBytes(url, signal)` and `fetchJson(url)`. Returns the layers' depth, the lazily loaded indexes and `job(layer, z,
 * x, y, cache)` for the scheduler.
 */
export function createConus({ manifest, base, tiles = null, fetchBytes, decode, cache }) {
  const indexes = new Map();               // "layer/z" -> Promise<index> (index: { tiles: { "x/y": [...] }, packs })
  const resolved = new Map();              // "layer/z" -> index once loaded
  const layerOf = (layer) => {
    if (layer.startsWith("color/")) return manifest.layers.color.months[layer.slice(6)];
    return manifest.layers[layer];
  };
  /** The deepest level of a layer: the published copy's, or the tile host's when one is given. */
  const depth = (layer) => {
    const l = layerOf(layer);
    if (!l) return -1;
    return tiles && l.host_depth !== undefined ? l.host_depth : l.depth;
  };
  // Published copy: one index per layer for all its levels ({ levels: { z: { "x/y": [sha16, min, max, pack, offset,
  // length] } }, packs }). Tile host: one index per layer and level ({ tiles: { "x/y": [sha16, min, max] } }).
  function load(id, entry, url) {
    indexes.set(id, fetchBytes(url).then(async (buf) => {
      const h = await sha256Hex(buf);
      if (h && h !== entry.sha256) throw new Error(`${entry.file} does not match the manifest`);
      const ix = JSON.parse(new TextDecoder().decode(buf));
      resolved.set(id, ix);
      return ix;
    }).catch((err) => { console.warn("conus index " + id + ": " + err); resolved.set(id, null); return null; }));
  }
  function index(layer, z) {
    const l = layerOf(layer);
    if (!l) return null;
    const host = tiles && l.host_levels;
    const id = host ? layer + "/" + z : layer;
    if (resolved.has(id)) return resolved.get(id);
    if (!indexes.has(id)) {
      const entry = host ? l.host_levels[z] : l.index;
      if (!entry) { resolved.set(id, null); return null; }
      load(id, entry, (host ? tiles : base) + entry.file);
    }
    return undefined;     // not known yet: being fetched
  }
  /** The tile's index entry, null if the pyramid has no such tile, undefined while its level's index is loading. */
  function entry(layer, z, x, y) {
    if (z > depth(layer)) return null;
    const ix = index(layer, z);
    if (ix === undefined) return undefined;
    if (ix === null) return null;
    const tilesOf = ix.levels ? ix.levels[z] : ix.tiles;
    return tilesOf?.[x + "/" + y] ?? null;
  }
  /** Start fetching every index a view will need (the published copy has one per layer). */
  const preload = (layer) => index(layer, 0);
  async function bytesOf(layer, z, x, y, e, signal) {
    if (tiles || e[3] === undefined) {
      return fetchBytes(`${tiles ?? base}${layer}/${z}/${x}/${y}.${e[0].slice(0, 12)}.webp`, signal);
    }
    const ix = resolved.get(layer);
    const [pack, offset, length] = [e[3], e[4], e[5]];
    const name = ix.packs[pack];
    const buf = await cache.get(name, () => fetchBytes(base + name));
    return buf.slice(offset, offset + length);
  }
  return {
    manifest, depth, index, entry, preload,
    /** A scheduler job that fetches, checks and decodes tile (layer, z, x, y) into an ImageBitmap; null if no tile. */
    job(layer, z, x, y, upload) {
      const e = entry(layer, z, x, y);
      if (!e) return null;
      return {
        async load(signal) {
          const buf = await bytesOf(layer, z, x, y, e, signal);
          const h = await sha256Hex(buf);
          if (h && h.slice(0, 16) !== e[0]) throw new Error(`tile ${layer} ${z}/${x}/${y} does not match its hash`);
          const bmp = await decode(buf);
          bmp.byteLength = buf.byteLength;
          return bmp;
        },
        upload: (bmp) => upload(bmp, e),
        drop: (bmp) => bmp?.close?.(),
      };
    },
    /** The terrain tile's lowest and highest heights (m), from its index; null while unknown. */
    heightRange(z, x, y) {
      const e = entry("terrain", z, x, y);
      return e ? [e[1], e[2]] : null;
    },
  };
}

/**
 * EGM2008 geoid height (m) at (lat, lon) from the manifest's coarse grid (bilinear), for the eye's height above sea
 * level outside every region.
 */
export function geoidHeight(grid, lat, lon) {
  const { south, west, step, rows, cols, values } = grid;
  const y = Math.min(Math.max((lat - south) / step, 0), rows - 1.0001), x = Math.min(Math.max((lon - west) / step, 0), cols - 1.0001);
  const i = Math.floor(y), j = Math.floor(x), ty = y - i, tx = x - j;
  const v = (r, c) => values[r * cols + c];
  return (v(i, j) * (1 - tx) + v(i, j + 1) * tx) * (1 - ty) + (v(i + 1, j) * (1 - tx) + v(i + 1, j + 1) * tx) * ty;
}

/**
 * The continental base's coarse physics tile (SIMTILE1; manifest.json `physics`) for the flight model's terrain chain:
 * fetched as-is or, where the manifest says the host serves no binary, from its base64 JSON wrapper; its SHA-256 must
 * match the manifest's before it is used.
 */
export async function loadCoarsePhysics(base, fetchBytes, fetchJson) {
  const man = await fetchJson(base + "manifest.json");
  const e = man.physics;
  if (!e) throw new Error("the base's manifest lists no physics tile");
  let buf;
  if (man.transport === "base64-json") {
    const w = await fetchJson(base + e.file + ".b64.json");
    buf = Uint8Array.from(atob(w.data), (c) => c.charCodeAt(0)).buffer;
  } else buf = await fetchBytes(base + e.file);
  const h = await sha256Hex(buf);
  if (h && h !== e.sha256) throw new Error(e.file + " does not match the hash in the base's manifest");
  return buf;
}
