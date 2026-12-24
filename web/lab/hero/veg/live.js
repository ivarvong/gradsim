// Which of the vegetation's indirect draws can hold a tree this frame.
//
// The cull (shaders.js) sorts the trees into a bucket per (view, form, level) and per impostor bin, and each bucket is
// one indirect draw, or two in the camera's view (depth, then colour). How many trees a bucket got is known only on the
// GPU, and most get none: on final at Westchester 28 to 38 of 205 draws had any. This names, from the blocks the CPU
// looks at anyway (blocks.js), the buckets a tree could reach; the others are not drawn. It repeats the cull's own tests
// on bounds: a block's first, and its trees' one by one only where the block could light a bucket no other has. It only
// ever errs by naming a bucket that turns out empty, so the picture is the same.

/** Metres added to every distance: the GPU's arithmetic is 32-bit, and a bound costs nothing to widen. */
const SLACK = 0.5;
/** Metres the cull may move a root up or down onto the ground as drawn (blocks.js allows for the same). */
export const DROP = 15;
const clamp = (v, a, b) => Math.min(b, Math.max(a, v)), scaleOf = (H) => clamp(H / 14, 0.3, 1);

/** Bounds of a block's trees: roots and middles as [x0, y0, z0, x1, y1, z1], heights low to high, the widest, a bit a form. */
export const newBounds = () => ({ roots: [0, 0, 0, 0, 0, 0], middles: [0, 0, 0, 0, 0, 0], low: 0, high: 0, rad: 0, forms: new Uint32Array(4) });
export function clearBounds(b) {
  for (let a = 0; a < 3; a++) { b.roots[a] = b.middles[a] = Infinity; b.roots[a + 3] = b.middles[a + 3] = -Infinity; }
  b.low = Infinity; b.high = b.rad = 0; b.forms.fill(0); return b;
}
/** Take in the tree at offset o of the instances (place.js: x, y, z, height, crown radius, heading, random, form). */
export function growBounds(b, inst, o) {
  const H = inst[o + 3], form = inst[o + 7] + 0.5 | 0;
  for (let a = 0; a < 3; a++) {
    const v = inst[o + a], pad = a === 1 ? DROP : 0, m = a === 1 ? v + H / 2 : v;
    b.roots[a] = Math.min(b.roots[a], v - pad); b.roots[a + 3] = Math.max(b.roots[a + 3], v + pad);
    b.middles[a] = Math.min(b.middles[a], m - pad); b.middles[a + 3] = Math.max(b.middles[a + 3], m + pad);
  }
  b.low = Math.min(b.low, H); b.high = Math.max(b.high, H); b.rad = Math.max(b.rad, Math.max(H * 0.62, inst[o + 4] * 1.5) + 1);
  b.forms[form >> 5] |= 1 << (form & 31);
}

const nearest = (p, b) => {
  const x = p[0] < b[0] ? b[0] - p[0] : p[0] > b[3] ? p[0] - b[3] : 0, y = p[1] < b[1] ? b[1] - p[1] : p[1] > b[4] ? p[1] - b[4] : 0, z = p[2] < b[2] ? b[2] - p[2] : p[2] > b[5] ? p[2] - b[5] : 0;
  return Math.sqrt(x * x + y * y + z * z);
};
const farthest = (p, b) => {
  const x = Math.max(p[0] - b[0], b[3] - p[0]), y = Math.max(p[1] - b[1], b[4] - p[1]), z = Math.max(p[2] - b[2], b[5] - p[2]);
  return Math.sqrt(x * x + y * y + z * z);
};

/**
 * The buckets in use, one byte each: view x (form x LODS + level, then the impostor bins), as shaders.js cull's push().
 * begin(frame) clears them, add() takes a block; `on` holds until the next begin(), and is all ones before the first.
 */
export function createLive({ views, forms, lods, bins }) {
  const IMP = lods * forms, PER = IMP + bins, on = new Uint8Array(views * PER).fill(1);
  let S = null, asking = false, fresh = false;
  const light = (k) => { if (asking) fresh ||= !on[k]; else on[k] = 1; };
  const each = (b, view, level) => { for (let f = 0; f < forms; f++) if (b.forms[f >> 5] >>> (f & 31) & 1) light(view * PER + f * lods + level); };
  const span = (view, x, y) => { for (let k = clamp(Math.floor(x), 0, bins - 1), end = clamp(Math.floor(y), 0, bins - 1); k <= end; k++) light(view * PER + IMP + k); };
  function camera(b) {
    for (const p of S.planes) {   // the middle's box against the plane
      let d = p[3] + b.rad + SLACK;
      for (let a = 0; a < 3; a++) d += p[a] * b.middles[p[a] > 0 ? a + 3 : a];
      if (d < 0) return;
    }
    const [l0, mesh, band, l1, l1band] = S.range;
    // shaders.js lodDist: jittered by 0.92 to 1.08, longer for small plants.
    const near = Math.max(0, nearest(S.eye, b.roots) - SLACK) * 0.92 / scaleOf(b.high), far = (farthest(S.eye, b.roots) + SLACK) * 1.08 / scaleOf(b.low);
    if (near < l0) each(b, 0, 0);
    if (near < l1 && far >= l0) each(b, 0, 1);
    if (near < mesh && far >= l1 * (1 - l1band)) each(b, 0, 2);
    if (far >= mesh * (1 - band)) { const bin = (d) => Math.log2(Math.max(d, 1) / 60) * bins / 5.25; span(0, bin(nearest(S.eye, b.middles) - SLACK), bin(farthest(S.eye, b.middles) + SLACK)); }
  }
  function cascade(b, k) {
    const c = S.cascades[k], [l0, mesh] = S.range, sun = S.sun;
    let mid = 0, half = SLACK, away = 0, size = 0;
    for (let a = 0; a < 3; a++) {
      const m = (b.middles[a] + b.middles[a + 3]) / 2 - c.centre[a], h = (b.middles[a + 3] - b.middles[a]) / 2;
      mid += sun[a] * m; half += Math.abs(sun[a]) * h; away += m * m; size += h * h;
    }
    const reach = c.r + b.rad + Math.sqrt(size) + SLACK;
    if (mid + half <= -c.r - b.rad || away - mid * mid >= reach * reach) return;
    const near = Math.max(0, nearest(S.eye, b.roots) - SLACK) * 0.92 / scaleOf(b.high), far = (farthest(S.eye, b.roots) + SLACK) * 1.08 / scaleOf(b.low);
    if (nearest(S.eye, b.middles) - SLACK < c.reach + b.rad && (c.texel < 0.35 || (near < mesh && c.texel < 1.2)) && (b.high >= 8 || near < l0 * 1.5)) {
      if (c.texel >= 0.15) each(b, k + 1, 4);
      else { if (near < l0) each(b, k + 1, 1); if (far >= l0) each(b, k + 1, 3); }
    }
    if (c.texel < 0.35 && farthest(S.eye, b.middles) + SLACK < c.reach && b.low >= 8) return;   // all drawn as meshes
    const end = (c.r + 30) / Math.max(sun[1], 0.08), bin = (along) => (end - along) / (end + c.r) * bins;
    span(k + 1, bin(mid + half) - 1e-3, bin(mid - half) + 1e-3);
  }
  /** Whether every bin at d - r to d + r m is in use already: with no mesh that far out, such a block has nothing to add. */
  function settled(d, r) {
    if ((d - r - SLACK) * 0.92 < S.range[1]) return false;
    const bin = (m) => clamp(Math.floor(Math.log2(m / 60) * bins / 5.25), 0, bins - 1);
    for (let k = bin(d - r - SLACK), end = bin(d + r + SLACK); k <= end; k++) if (!on[IMP + k]) return false;
    return true;
  }
  const visit = (b, seen, shaded) => { if (seen) camera(b); for (let k = 0; k < shaded.length; k++) if (shaded[k]) cascade(b, k); };
  const open = (view, x, y) => { for (let k = clamp(Math.floor(x), 0, bins - 1), end = clamp(Math.floor(y), 0, bins - 1); k <= end; k++) if (!on[view * PER + IMP + k]) return true; return false; };
  /** camera() and cascade() for one tree, in plain numbers (thousands a frame): what is lit already is not worked out again. */
  function tree(inst, o, i, seen, shaded) {
    const x = inst[o], z = inst[o + 2], H = inst[o + 3], y = inst[o + 1], m = y + H / 2, at = (inst[o + 7] + 0.5 | 0) * lods, rad = Math.max(H * 0.62, inst[o + 4] * 1.5) + 1;
    const l0 = S.range[0], mesh = S.range[1], l1 = S.range[3], e = S.eye, sun = S.sun, ex = x - e[0], ez = z - e[2], flat = ex * ex + ez * ez;
    const ry = Math.abs(y - e[1]), my = Math.abs(m - e[1]), rn = Math.max(ry - DROP, 0), mn = Math.max(my - DROP, 0);
    // The jitter; all of its range where 32-bit arithmetic could fall either side of the wrap.
    const t = inst[o + 6] * 13.7 % 1, edge = t < 1e-3 || t > 1 - 1e-3, small = scaleOf(H);
    const near = Math.max(0, Math.sqrt(flat + rn * rn) - SLACK) * (edge ? 0.92 : 0.919 + 0.16 * t) / small, far = (Math.sqrt(flat + (ry + DROP) ** 2) + SLACK) * (edge ? 1.08 : 0.921 + 0.16 * t) / small;
    const middle = Math.sqrt(flat + mn * mn) - SLACK, beyond = Math.sqrt(flat + (my + DROP) ** 2) + SLACK;
    if (seen) {
      const a = near < l0 && !on[at], b = near < l1 && far >= l0 && !on[at + 1], c = near < mesh && far >= l1 * (1 - S.range[4]) && !on[at + 2];
      const b0 = Math.log2(Math.max(middle, 1) / 60) * bins / 5.25, b1 = Math.log2(beyond / 60) * bins / 5.25, d = far >= mesh * (1 - S.range[2]) && open(0, b0, b1);
      if (a || b || c || d) {
        let inside = true;
        for (const p of S.planes) if (p[0] * x + p[1] * m + p[2] * z + p[3] + Math.abs(p[1]) * DROP + rad + SLACK < 0) { inside = false; break; }
        if (inside) { if (a) on[at] = 1; if (b) on[at + 1] = 1; if (c) on[at + 2] = 1; if (d) span(0, b0, b1); }
      }
    }
    for (let k = 0; k < shaded.length; k++) {
      if (!shaded[k]) continue;
      // A cascade built in slices lists every n-th tree a frame (shaders.js cull).
      const cut = S.slice; if (cut && cut.k === k && i % cut.n !== cut.i) continue;
      const c = S.cascades[k], v = (k + 1) * PER + at, meshes = middle < c.reach + rad && (c.texel < 0.35 || (near < mesh && c.texel < 1.2)) && (H >= 8 || near < l0 * 1.5), fine = c.texel < 0.15;
      const l4 = meshes && !fine && !on[v + 4], a = meshes && fine && near < l0 && !on[v + 1], b = meshes && fine && far >= l0 && !on[v + 3], flatOnly = !(c.texel < 0.35 && beyond < c.reach && H >= 8);
      if (!l4 && !a && !b && !flatOnly) continue;
      const dx = x - c.centre[0], dy = m - c.centre[1], dz = z - c.centre[2], along = dx * sun[0] + dy * sun[1] + dz * sun[2], half = SLACK + sun[1] * DROP;
      if (along + half <= -c.r - rad || dx * dx + dy * dy + dz * dz - along * along >= (c.r + rad + DROP + SLACK) ** 2) continue;
      if (l4) on[v + 4] = 1; if (a) on[v + 1] = 1; if (b) on[v + 3] = 1;
      if (flatOnly) { const end = (c.r + 30) / Math.max(sun[1], 0.08); span(k + 1, (end - along - half) / (end + c.r) * bins - 1e-3, (end - along + half) / (end + c.r) * bins + 1e-3); }
    }
  }
  return {
    on,
    /** frame: { eye, sun, planes, range: [L0 to, meshes to, their band, L1 to, its band], cascades: [{ centre, r, texel, reach } or null],
     *  slice: { k, i, n } or null }. */
    begin(frame) { S = frame; on.fill(0); },
    /** A block: its bounds, its middle's distance from the eye and its radius, whether the camera and each cascade may see
     *  it, and trees(id, fn, ...rest): fn(instances, offset, index, ...rest) for each tree of block id. */
    add(b, d, r, seen, shaded, trees, id) {
      if (seen && settled(d, r)) seen = false;
      if (!seen && !shaded.includes(true)) return;
      asking = true; fresh = false; visit(b, seen, shaded); asking = false;
      if (fresh) trees(id, tree, seen, shaded);
    },
  };
}
