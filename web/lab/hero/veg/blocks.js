// Which instances the cull looks at. The instance buffer holds every measured tree of the region and every slot of the
// streamed pools (827,000 at Westchester); a frame needs those within reach that the camera or a cascade being drawn
// can use. The CPU tests blocks of 64 neighbours by their bounds and lists the ones to look at; the compute pass runs
// one workgroup a listed block. The measured trees keep their places in the buffer (stand.js, the impostors' noise and
// the path tracer count on them) and are visited through `order`, sorted along a Morton curve.
import { NEVER, breathe } from "../../../gfx/turns.js";
import { newBounds, clearBounds, growBounds } from "./live.js";

const B = 64;

const spread = (v) => { v &= 0x7fff; v = (v | (v << 8)) & 0x00ff00ff; v = (v | (v << 4)) & 0x0f0f0f0f; v = (v | (v << 2)) & 0x33333333; return (v | (v << 1)) & 0x55555555; };

/** The indices of the first n instances (height > 0 only first, then the empty ones), neighbours together. */
export function mortonOrder(inst, stride, n) {
  let x0 = Infinity, z0 = Infinity;
  for (let i = 0; i < n; i++) if (inst[i * stride + 3] > 0) { x0 = Math.min(x0, inst[i * stride]); z0 = Math.min(z0, inst[i * stride + 2]); }
  const keys = new Float64Array(n);
  // The key above, the index below: one numeric sort (2^22 trees at most, 2 m cells over 65 km: under 2^53).
  for (let i = 0; i < n; i++) keys[i] = (inst[i * stride + 3] > 0 ? (spread((inst[i * stride] - x0) / 2) | (spread((inst[i * stride + 2] - z0) / 2) << 1)) : 2 ** 30) * 4194304 + i;
  keys.sort();
  return Uint32Array.from(keys, (k) => k % 4194304);
}

export async function createBlocks(device, { instData, stride, nLidar, count, turn = NEVER }) {
  const n = Math.ceil(count / B), S = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST;
  const order = mortonOrder(instData, stride, nLidar);
  await breathe(turn);
  // Bounds of a block: x, y, z of the middle, radius (of the trees whole, about their middles).
  const bounds = new Float32Array(n * 4), picked = new Uint32Array(n);
  // Where instance k is read: the caller's array, or after keepFrom() the pools' part of it and the few measured trees that share a
  // block with the first pool.
  let data = instData, base = 0, shared = null;
  const first = Math.floor(nLidar / B) * B;
  let measured = true;
  const wide = new Array(n).fill(null);   // per block, live.js's bounds
  // Each tree of a block, for live.js: only while the measured trees are held (before keepFrom).
  const treesOf = (b, fn, seen, shaded) => { for (let k = b * B; k < Math.min(count, (b + 1) * B); k++) { const i = k < nLidar ? order[k] : k, o = i * stride; if (data[o + 3] > 0) fn(data, o, i, seen, shaded); } };
  function bound(b) {
    let lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity], any = false;
    const w = clearBounds(wide[b] ??= newBounds());
    for (let k = measured ? b * B : Math.max(nLidar, b * B); k < Math.min(count, (b + 1) * B); k++) {
      const I = shared && k < nLidar ? shared : data, o = (k >= nLidar ? k - base : shared ? k - first : order[k]) * stride, H = I[o + 3];
      if (!(H > 0)) continue;
      const r = Math.max(H * 0.62, I[o + 4] * 1.5) + 1, y = I[o + 1] + H / 2;   // shaders.js cull: rad
      any = true;
      growBounds(w, I, o);
      // (The root moves to the ground as drawn: some metres either way.)
      [I[o], y, I[o + 2]].forEach((v, a) => { lo[a] = Math.min(lo[a], v - r - (a === 1 ? 15 : 0)); hi[a] = Math.max(hi[a], v + r + (a === 1 ? 15 : 0)); });
    }
    if (!any) { bounds[b * 4 + 3] = -1; return; }
    for (let a = 0; a < 3; a++) bounds[b * 4 + a] = (lo[a] + hi[a]) / 2;
    bounds[b * 4 + 3] = Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) / 2;
  }
  bounds.fill(-1);
  for (let b = 0; b < Math.ceil(nLidar / B); b++) { bound(b); if (!(b & 63)) { const pause = turn(); if (pause) await pause; } }
  const orderB = device.createBuffer({ label: "veg order", size: Math.max(4, nLidar * 4), usage: S });
  if (nLidar) device.queue.writeBuffer(orderB, 0, order);
  const list = device.createBuffer({ label: "veg blocks", size: n * 4, usage: S });
  return {
    order: orderB, list, bounds,
    /** From now on `pool` holds the instances from number `from` (= nLidar) up; the measured trees before it are not read again. */
    keepFrom(pool, from) {
      shared = new Float32Array((nLidar - first) * stride);
      for (let k = first; k < nLidar; k++) shared.set(data.subarray(order[k] * stride, (order[k] + 1) * stride), (k - first) * stride);
      data = pool; base = from;
    },
    /** The instances from `first` on (a pool slot) now hold m trees. */
    set(first, m, slot = 1024) { for (let b = Math.floor(first / B); b <= Math.floor((first + slot - 1) / B); b++) if (b * B < first + m || bounds[b * 4 + 3] >= 0) bound(b); },
    /** The measured trees stand, or (their region left behind) do not. Answers those that share a block with the first pool, [number, height] each: the cull reads that block all the same. */
    measure(on) {
      measured = on; if (first < n * B) bound(first / B);
      return Array.from({ length: nLidar - first }, (_, k) => [order[first + k], on ? (shared ? shared[k * stride + 3] : data[order[first + k] * stride + 3]) : 0]);
    },
    /** List the blocks within `reach` m of the eye that the camera (planes, W) or a cascade ({ centre, r }) can see; returns how many.
     *  live (live.js), if given, hears of each and of who sees it. */
    pick(eye, reach, planes, cascades, sun, live = null) {
      let m = 0;
      const seen = cascades.map(() => false);
      for (let b = measured ? 0 : first / B; b < n; b++) {
        const o = b * 4, r = bounds[o + 3];
        if (r < 0) continue;
        const x = bounds[o], y = bounds[o + 1], z = bounds[o + 2];
        if (Math.hypot(x - eye[0], z - eye[2]) > reach + r) continue;
        let camera = true;
        for (const p of planes) if (p[0] * x + p[1] * y + p[2] * z + p[3] < -r) { camera = false; break; }
        let use = camera;
        for (let k = 0; k < cascades.length && (live || !use); k++) {
          const c = cascades[k];
          seen[k] = false;
          if (!c) continue;
          const dx = x - c.centre[0], dy = y - c.centre[1], dz = z - c.centre[2], along = dx * sun[0] + dy * sun[1] + dz * sun[2];
          seen[k] = along > -c.r - r && dx * dx + dy * dy + dz * dz - along * along < (c.r + r) ** 2;
          use ||= seen[k];
        }
        if (!use) continue;
        picked[m++] = b * B;
        live?.add(wide[b], Math.hypot(x - eye[0], y - eye[1], z - eye[2]), r, camera, seen, treesOf, b);
      }
      device.queue.writeBuffer(list, 0, picked, 0, m);
      return m;
    },
  };
}
