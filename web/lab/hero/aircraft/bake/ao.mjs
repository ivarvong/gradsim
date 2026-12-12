#!/usr/bin/env node
// ao.mjs: bake ambient occlusion for the generated aircraft, per vertex, by tracing rays against the aircraft itself.
//
//   node ao.mjs [--detail 1] [--rays 48] [--workers 4] [--out ../data/c172p-ao-d1.bin]
//
// Each vertex sends cosine-distributed rays into its hemisphere through a BVH of every opaque triangle (glazing and
// lenses let light through, as they do). Two visibilities are measured and combined:
//   near: occlusion within 0.6 m, falling off with distance (creases, contact, the shade under a fairing);
//   sky:  rays that leave the aircraft altogether (what share of the sky's hemisphere the point really sees: the
//         difference between a seat cushion by the window and the footwell).
// stored = clamp(near * (FLOOR + (1 - FLOOR) * sky^0.6)): the floor stands in for light bounced inside the cabin, which
// the renderer's interior bounce will replace (README request). One byte per vertex, in build order.
// The file: u32 json length, json { detail, parts: [{ name, count }], vertices }, then the bytes. index.js applies it
// only if every part's vertex count matches (the generators are deterministic).
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const arg = (k, d) => { const i = process.argv.indexOf("--" + k); return i < 0 ? d : process.argv[i + 1]; };
const NEAR = 0.6, FLOOR = 0.22;

/** A BVH over triangles (tri: Float32Array, 9 per triangle): flat nodes [min3, max3] + [left | first, count]. */
function buildBvh(tri) {
  const n = tri.length / 9, cen = new Float32Array(n * 3), order = new Uint32Array(n);
  for (let i = 0; i < n; i++) { order[i] = i; for (let k = 0; k < 3; k++) cen[i * 3 + k] = (tri[i * 9 + k] + tri[i * 9 + 3 + k] + tri[i * 9 + 6 + k]) / 3; }
  const bounds = new Float32Array(n * 2 * 6), meta = new Int32Array(n * 2 * 2); let nodes = 0;
  const build = (lo, hi) => {
    const id = nodes++, b = id * 6;
    let mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity], cmn = [Infinity, Infinity, Infinity], cmx = [-Infinity, -Infinity, -Infinity];
    for (let i = lo; i < hi; i++) { const t = order[i]; for (let v = 0; v < 3; v++) for (let k = 0; k < 3; k++) { const x = tri[t * 9 + v * 3 + k]; if (x < mn[k]) mn[k] = x; if (x > mx[k]) mx[k] = x; } for (let k = 0; k < 3; k++) { const c = cen[t * 3 + k]; if (c < cmn[k]) cmn[k] = c; if (c > cmx[k]) cmx[k] = c; } }
    bounds.set(mn, b); bounds.set(mx, b + 3);
    if (hi - lo <= 4) { meta[id * 2] = lo; meta[id * 2 + 1] = hi - lo; return id; }
    const ext = [cmx[0] - cmn[0], cmx[1] - cmn[1], cmx[2] - cmn[2]], ax = ext[0] > ext[1] ? (ext[0] > ext[2] ? 0 : 2) : (ext[1] > ext[2] ? 1 : 2), mid = (cmn[ax] + cmx[ax]) / 2;
    let i = lo, j = hi - 1;
    while (i <= j) { if (cen[order[i] * 3 + ax] < mid) i++; else { const t = order[i]; order[i] = order[j]; order[j] = t; j--; } }
    if (i === lo || i === hi) i = (lo + hi) >> 1;
    const l = build(lo, i), r = build(i, hi);
    meta[id * 2] = r; meta[id * 2 + 1] = -l - 1;   // count < 0: inner node; left = -count - 1 (always id + 1), right = meta[0]
    return id;
  };
  build(0, n);
  // Triangles in leaf order.
  const sorted = new Float32Array(n * 9); for (let i = 0; i < n; i++) sorted.set(tri.subarray(order[i] * 9, order[i] * 9 + 9), i * 9);
  return { tri: sorted, bounds: bounds.slice(0, nodes * 6), meta: meta.slice(0, nodes * 2) };
}
/** Nearest hit distance along (o, d) within tmax, or Infinity. */
function trace(bvh, ox, oy, oz, dx, dy, dz, tmax, stack) {
  const { tri, bounds, meta } = bvh, ix = 1 / dx, iy = 1 / dy, iz = 1 / dz; let sp = 0, best = tmax; stack[sp++] = 0;
  while (sp) {
    const id = stack[--sp], b = id * 6;
    let t0 = (bounds[b] - ox) * ix, t1 = (bounds[b + 3] - ox) * ix; if (t0 > t1) { const t = t0; t0 = t1; t1 = t; }
    let a0 = (bounds[b + 1] - oy) * iy, a1 = (bounds[b + 4] - oy) * iy; if (a0 > a1) { const t = a0; a0 = a1; a1 = t; }
    if (a0 > t0) t0 = a0; if (a1 < t1) t1 = a1;
    a0 = (bounds[b + 2] - oz) * iz; a1 = (bounds[b + 5] - oz) * iz; if (a0 > a1) { const t = a0; a0 = a1; a1 = t; }
    if (a0 > t0) t0 = a0; if (a1 < t1) t1 = a1;
    if (t1 < 0 || t0 > t1 || t0 > best) continue;
    const c = meta[id * 2 + 1];
    if (c < 0) { stack[sp++] = meta[id * 2]; stack[sp++] = -c - 1; continue; }
    const first = meta[id * 2];
    for (let i = first; i < first + c; i++) {
      const p = i * 9, e1x = tri[p + 3] - tri[p], e1y = tri[p + 4] - tri[p + 1], e1z = tri[p + 5] - tri[p + 2], e2x = tri[p + 6] - tri[p], e2y = tri[p + 7] - tri[p + 1], e2z = tri[p + 8] - tri[p + 2];
      const px = dy * e2z - dz * e2y, py = dz * e2x - dx * e2z, pz = dx * e2y - dy * e2x, det = e1x * px + e1y * py + e1z * pz;
      if (det > -1e-12 && det < 1e-12) continue;
      const inv = 1 / det, tx = ox - tri[p], ty = oy - tri[p + 1], tz = oz - tri[p + 2], u = (tx * px + ty * py + tz * pz) * inv;
      if (u < 0 || u > 1) continue;
      const qx = ty * e1z - tz * e1y, qy = tz * e1x - tx * e1z, qz = tx * e1y - ty * e1x, v = (dx * qx + dy * qy + dz * qz) * inv;
      if (v < 0 || u + v > 1) continue;
      const t = (e2x * qx + e2y * qy + e2z * qz) * inv;
      if (t > 1e-5 && t < best) best = t;
    }
  }
  return best;
}

if (!isMainThread) {
  const { bvh, pos, nrm, lo, hi, rays } = workerData, out = new Uint8Array(hi - lo), stack = new Int32Array(128);
  for (let k = lo; k < hi; k++) {
    const nx = nrm[k * 3], ny = nrm[k * 3 + 1], nz = nrm[k * 3 + 2];
    // A basis about the normal.
    let tx, ty, tz; if (Math.abs(ny) < 0.9) { tx = nz; ty = 0; tz = -nx; } else { tx = 0; ty = -nz; tz = ny; }
    const tl = Math.hypot(tx, ty, tz) || 1; tx /= tl; ty /= tl; tz /= tl;
    const bx = ny * tz - nz * ty, by = nz * tx - nx * tz, bz = nx * ty - ny * tx;
    const ox = pos[k * 3] + nx * 0.0015, oy = pos[k * 3 + 1] + ny * 0.0015, oz = pos[k * 3 + 2] + nz * 0.0015;
    const rot = ((k * 2654435761) >>> 0) / 4294967296;
    let near = 0, sky = 0;
    for (let i = 0; i < rays; i++) {
      // Cosine-weighted: a radical-inverse pair, rotated per vertex.
      let bits = i, ri = 0, f = 0.5; while (bits) { if (bits & 1) ri += f; bits >>= 1; f *= 0.5; }
      const u1 = (i + 0.5) / rays, u2 = (ri + rot) % 1, r = Math.sqrt(u1), ph = 2 * Math.PI * u2, lx = r * Math.cos(ph), ly = r * Math.sin(ph), lz = Math.sqrt(1 - u1);
      const dx = tx * lx + bx * ly + nx * lz || 1e-9, dy = ty * lx + by * ly + ny * lz || 1e-9, dz = tz * lx + bz * ly + nz * lz || 1e-9;
      const t = trace(bvh, ox, oy, oz, dx, dy, dz, 40, stack);
      if (t >= 40) sky++;
      if (t < NEAR) { const q = 1 - t / NEAR; near += q * q; }
    }
    const vNear = 1 - near / rays, vSky = sky / rays;
    out[k - lo] = Math.max(0, Math.min(255, Math.round(255 * vNear * (FLOOR + (1 - FLOOR) * Math.pow(vSky, 0.6)))));
  }
  parentPort.postMessage(out, [out.buffer]);
} else {
  const detail = Number(arg("detail", 1)), rays = Number(arg("rays", 48)), W = Number(arg("workers", 4));
  const out = path.resolve(arg("out", path.join(HERE, `../data/c172p-ao-d${detail}.bin`)));
  const { build } = await import("../c172/build.js");
  const t0 = Date.now(), b = build({ detail });
  let nv = 0, nt = 0; for (const p of b.parts) { nv += p.positions.length / 3; if (!p.transparent) nt += p.indices.length / 3; }
  const tri = new Float32Array(nt * 9); let o = 0;
  for (const p of b.parts) { if (p.transparent) continue; for (let i = 0; i < p.indices.length; i++) { const v = p.indices[i] * 3; tri[o++] = p.positions[v]; tri[o++] = p.positions[v + 1]; tri[o++] = p.positions[v + 2]; } }
  const share = (a) => { const s = new SharedArrayBuffer(a.byteLength), v = new a.constructor(s); v.set(a); return v; };
  const raw = buildBvh(tri), bvh = { tri: share(raw.tri), bounds: share(raw.bounds), meta: share(raw.meta) };
  const pos = share(new Float32Array(nv * 3)), nrm = share(new Float32Array(nv * 3)); o = 0;
  for (const p of b.parts) { pos.set(p.positions, o); nrm.set(p.normals, o); o += p.positions.length; }
  console.log(`built ${b.parts.length} parts, ${nv} vertices, ${nt} occluding triangles, bvh ${raw.meta.length / 2} nodes in ${Date.now() - t0} ms; ${rays} rays, ${W} workers`);
  const t1 = Date.now(), chunk = Math.ceil(nv / W);
  const res = await Promise.all(Array.from({ length: W }, (_, w) => new Promise((ok, bad) => {
    const lo = w * chunk, hi = Math.min(nv, lo + chunk);
    const wk = new Worker(fileURLToPath(import.meta.url), { workerData: { bvh, pos, nrm, lo, hi, rays } });
    wk.once("message", (m) => ok(m)); wk.once("error", bad);
  })));
  const ao = new Uint8Array(nv); o = 0; for (const r of res) { ao.set(r, o); o += r.length; }
  const json = Buffer.from(JSON.stringify({ detail, vertices: nv, parts: b.parts.map((p) => ({ name: p.name, count: p.positions.length / 3 })) }));
  const head = Buffer.alloc(4); head.writeUInt32LE(json.length, 0);
  writeFileSync(out, Buffer.concat([head, json, Buffer.from(ao.buffer)]));
  let sum = 0; for (const v of ao) sum += v;
  console.log(`${out}: ${nv} bytes of occlusion, mean ${(sum / nv / 255).toFixed(3)}, traced in ${((Date.now() - t1) / 1000).toFixed(1)} s`);
}
