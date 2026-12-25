// Parking lots and their painted stalls, for the terrain's ground shader (terrain.js `parking`). The ground part
// (ground.js) loads this and attaches the result to the terrain; the paint is drawn in the terrain's own pass.
//
// The data is baked (bake/world_parking.py, baked/parking.json -> parking-<sha>.json + .png): each lot is a frame
// (origin, row direction, stall pitch) and a grid of stall cells (painted or not, standard / accessible / access aisle,
// paint wear, oil). Here the lots go into frame W and three small textures:
//   idx    r32uint, one texel per CELL metres over the terrain's bounds: up to two lot ids (id + 1, 16 bits each)
//   lots   rgba32float, four texels a lot (1024 lots a row): [ox, oz, eu.x, eu.z], [ev.x, ev.z, pitch, nA],
//          [atlas x, atlas y, nR, flags (1 yellow, 2 hairpin)], [age, stalls, 0, 0]
//   cells  rgba8unorm, the bake's stall atlas (R type, G wear, B oil, A random)
// The index is built here from the lots, over whatever bounds the terrain has (README "World interface": no fixed
// extent in the data, lots carry latitude and longitude).
import { decodePng } from "./ground-data.js";

const CELL = 32;
const MODULE = 18.0;

export async function loadParking(gpu, frame, bounds, base = new URL("./baked/", import.meta.url), turn = null) {
  const { device } = gpu;
  const get = async (name) => { const r = await fetch(new URL(name, base)); if (!r.ok) throw new Error(`parking: ${name} HTTP ${r.status}`); return r; };
  const ptr = await (await get("parking.json")).json();
  const meta = await (await get(ptr.file)).json();
  const atlas = await decodePng(await (await get(meta.atlas)).arrayBuffer(), turn);
  const lots = meta.lots;
  const n = lots.length;
  if (!n) return null;
  if (n >= 65535) throw new Error("parking: more lots than the index's 16-bit ids");
  const x0 = bounds[0], z0 = bounds[1], cols = Math.ceil((bounds[2] - x0) / CELL), rows = Math.ceil((bounds[3] - z0) / CELL);
  const idx = new Uint32Array(cols * rows);
  const perRow = 1024, lw = 4 * Math.min(n, perRow), lh = Math.ceil(n / perRow);
  const L = new Float32Array(lw * lh * 4);
  let stalls = 0;
  lots.forEach((l, k) => {
    const [ox, , oz] = frame.toW(l.lat, l.lon);
    // (east, north) -> W (x east, z = -north)
    const eu = [l.eu[0], -l.eu[1]], ev = [l.ev[0], -l.ev[1]];
    const o = ((k % perRow) * 4 + Math.floor(k / perRow) * lw) * 4;
    L.set([ox, oz, eu[0], eu[1], ev[0], ev[1], l.pitch, l.nA, l.at[0], l.at[1], l.nR, (l.yellow ? 1 : 0) | (l.hairpin ? 2 : 0), l.age, l.stalls, 0, 0], o);
    stalls += l.stalls;
    // The cells the lot's rectangle covers (its bounding box: a few extra cells at the corners of a turned lot).
    const U = l.nA * l.pitch, V = Math.ceil(l.nR / 2) * MODULE;
    const xs = [0, U, 0, U].map((u, i) => ox + u * eu[0] + (i < 2 ? 0 : V) * ev[0]), zs = [0, U, 0, U].map((u, i) => oz + u * eu[1] + (i < 2 ? 0 : V) * ev[1]);
    const c0 = Math.max(0, Math.floor((Math.min(...xs) - x0) / CELL)), c1 = Math.min(cols - 1, Math.floor((Math.max(...xs) - x0) / CELL));
    const r0 = Math.max(0, Math.floor((Math.min(...zs) - z0) / CELL)), r1 = Math.min(rows - 1, Math.floor((Math.max(...zs) - z0) / CELL));
    for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) {
      const a = r * cols + c, v = idx[a];
      if ((v & 0xFFFF) === 0) idx[a] = v | (k + 1);
      else if ((v >>> 16) === 0) idx[a] = (v | ((k + 1) << 16)) >>> 0;
      // A third lot in one 32 m cell is rare (the bake's lots are disjoint and at least 600 m2): it goes without.
    }
  });
  const tex = (label, format, w, h, data, bpp) => {
    const t = device.createTexture({ label, format, size: [w, h], usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
    device.queue.writeTexture({ texture: t }, data, { bytesPerRow: w * bpp }, [w, h]);
    return t;
  };
  const tIdx = tex("parking index", "r32uint", cols, rows, idx, 4);
  const tLots = tex("parking lots", "rgba32float", lw, lh, L, 16);
  const tCells = tex("parking stalls", "rgba8unorm", atlas.width, atlas.height, atlas.data, 4);
  return {
    idx: tIdx.createView(), lots: tLots.createView(), cells: tCells.createView(),
    grid: [x0, z0, CELL, cols, rows],
    stats: { lots: n, stalls, file: ptr.file, bytes: idx.byteLength + L.byteLength + atlas.data.byteLength },
  };
}
