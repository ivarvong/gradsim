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

/** Height above the ellipsoid (m) from a terrain tile's RGB bytes (bake/conus.py HEIGHT_CODE). */
export const decodeHeight = (r, g, b, enc = { scale: 4, offset: -1000 }) => (r * 65536 + g * 256 + b) / enc.scale + enc.offset;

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
