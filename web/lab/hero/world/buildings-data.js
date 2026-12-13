// Loaders for world/buildings.js: the roof side-car (bake/world_buildings.py: roof forms and heights refitted from
// 3DEP lidar at about 0.4 points per m2, joined to the SIMBLD1 product by its quantised centre) and the residential
// streets (TIGER/Line S1400, already in web/world/) as a point grid for "which way does this house face".
// Every loader returns null when its file is absent: the part then runs on the product's own values.
import { toW } from "../data/frame.js";
import { parseVectors } from "../../../surroundings.js";

const inflate = async (bytes) => new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate"))).arrayBuffer());

/** { header, rect(qlat, qlon) -> { kind, turns, formDerived, heightDerived, extra, eave, ridge } | undefined, poly(qlat, qlon) -> { derived, clutter, deck } | undefined } */
export async function loadRoofs(url) {
  let buf;
  try { const r = await fetch(url); if (!r.ok) return null; buf = await r.arrayBuffer(); } catch { return null; }
  const bytes = new Uint8Array(buf), dv = new DataView(buf);
  if (new TextDecoder().decode(bytes.subarray(0, 6)) !== "WROOF1") return null;
  const hl = dv.getUint32(8, true), header = JSON.parse(new TextDecoder().decode(bytes.subarray(12, 12 + hl)));
  const body = await inflate(bytes.subarray(12 + hl)), b = new DataView(body.buffer, body.byteOffset, body.byteLength);
  const rects = new Map(), polys = new Map();
  let at = 0;
  for (let k = 0; k < header.rects; k++, at += 10) {
    const key = b.getUint16(at, true) * 65536 + b.getUint16(at + 2, true), f = body[at + 4], kind = f & 3;
    const rec = { i: k, kind, turns: (f >> 2) & 3, formDerived: !!(f & 16), heightDerived: !!(f & 32), extra: kind === 0 ? body[at + 5] * 0.05 : b.getInt8(at + 5) / 100, eave: b.getUint16(at + 6, true) * 0.05, ridge: b.getUint16(at + 8, true) * 0.05 };
    const had = rects.get(key);
    if (had) (Array.isArray(had) ? had : rects.set(key, [had]).get(key)).push(rec); else rects.set(key, rec);
  }
  for (let k = 0; k < header.polygons; k++, at += 8) polys.set(b.getUint16(at, true) * 65536 + b.getUint16(at + 2, true), { i: header.rects + k, derived: !!(body[at + 4] & 32), clutter: body[at + 5] * 0.05, deck: b.getUint16(at + 6, true) * 0.05 });
  const { south, west, north, east } = header.bounds, Q = header.q;
  const key = (lat, lon) => Math.round((lat - south) / (north - south) * Q) * 65536 + Math.round((lon - west) / (east - west) * Q);
  const taken = new Map();
  return { header,
    /** The record of the rectangle centred here; among several at one quantised centre, in the product's order. */
    rect(lat, lon) { const k = key(lat, lon), v = rects.get(k); if (!Array.isArray(v)) return v; const i = taken.get(k) ?? 0; taken.set(k, i + 1); return v[Math.min(i, v.length - 1)]; },
    poly: (lat, lon) => polys.get(key(lat, lon)) };
}

/** Street points in W every ~12 m in a 96 m grid: nearest(x, z) -> [x, z, distance] | null (within about 190 m). */
export async function loadStreets(base) {
  try {
    const manifest = await (await fetch(base + "world.json")).json();
    const files = [manifest.streets?.file, manifest.roads?.file].filter(Boolean);
    const cell = 96, grid = new Map();
    let count = 0;
    for (const file of files) {
      const r = await fetch(base + file); if (!r.ok) continue;
      const v = parseVectors(await r.arrayBuffer());
      for (const f of v.features) for (const [start, n] of f.parts) {
        let prev = null;
        for (let k = start; k < start + n; k++) {
          const [la, lo] = v.latLon(k), p = toW(la, lo), q = [p[0], p[2]];
          const m = prev ? Math.max(1, Math.ceil(Math.hypot(q[0] - prev[0], q[1] - prev[1]) / 12)) : 1;
          for (let t = 1; t <= m; t++) {
            const x = prev ? prev[0] + (q[0] - prev[0]) * t / m : q[0], z = prev ? prev[1] + (q[1] - prev[1]) * t / m : q[1];
            const key = Math.floor(x / cell) * 4096 + Math.floor(z / cell);
            let a = grid.get(key); if (!a) grid.set(key, a = []);
            a.push(x, z); count++;
          }
          prev = q;
        }
      }
    }
    if (!count) return null;
    return { count, nearest(x, z) {
      const cx = Math.floor(x / cell), cz = Math.floor(z / cell);
      let best = null, bd = Infinity;
      for (let i = -2; i <= 2; i++) for (let j = -2; j <= 2; j++) {
        const a = grid.get((cx + i) * 4096 + cz + j); if (!a) continue;
        for (let k = 0; k < a.length; k += 2) { const d = (a[k] - x) ** 2 + (a[k + 1] - z) ** 2; if (d < bd) { bd = d; best = [a[k], a[k + 1]]; } }
      }
      return best ? [best[0], best[1], Math.sqrt(bd)] : null;
    } };
  } catch { return null; }
}

/**
 * The roof material side-car (bake/world_roofs_naip.py, "WRMAT1"): one 8-byte record per roofs.bin record, in its order
 * (rects then polygons). at(i) -> { cls, conf (0..1), rgb [DN 0..255 x3], nir, texture, cond (0..1) } | null.
 * Classes: 0 unknown, 1 asphalt shingle, 2 metal, 3 membrane light, 4 membrane dark, 5 ballast/built-up, 6 vegetated or
 * under trees, 7 solar, 8 tile.
 */
export async function loadRoofMat(url) {
  let buf;
  try { const r = await fetch(url); if (!r.ok) return null; buf = await r.arrayBuffer(); } catch { return null; }
  const bytes = new Uint8Array(buf), dv = new DataView(buf);
  if (new TextDecoder().decode(bytes.subarray(0, 6)) !== "WRMAT1") return null;
  const hl = dv.getUint32(8, true), header = JSON.parse(new TextDecoder().decode(bytes.subarray(12, 12 + hl)));
  const body = await inflate(bytes.subarray(12 + hl)), n = body.length >> 3;
  return { header, count: n, at(i) {
    if (!(i >= 0 && i < n)) return null;
    const o = i * 8;
    return body[o] ? { cls: body[o], conf: body[o + 1] / 255, rgb: [body[o + 2], body[o + 3], body[o + 4]], nir: body[o + 5], texture: body[o + 6], cond: body[o + 7] / 255 } : null;
  } };
}
