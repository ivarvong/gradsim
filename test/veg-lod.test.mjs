import test from "node:test";
import assert from "node:assert/strict";
import { growTree, supports, VERTEX_BYTES } from "../web/lab/hero/veg/grow.js";
import { formsFor } from "../web/lab/hero/veg/forest.js";
import { SPECIES } from "../web/lab/hero/veg/species.js";
import { mortonOrder, createBlocks } from "../web/lab/hero/veg/blocks.js";

const forms = formsFor("ne-oak-hardwood").map((f) => ({ ...f, mesh: growTree(SPECIES[f.species], f.seed, { open: f.open, clump: 1 }) }));

/** The share of the crown's box covered, looking along x and along z: rays through the leaf cards, each card 45 % leaf. */
function covered(m, I, N = 64) {
  const f = new Float32Array(m.vertices), kind = new Uint8Array(m.vertices);
  let sum = 0;
  for (const a of [0, 2]) {
    const crossed = new Uint16Array(N * N), at = (v) => [(f[v * 8 + a] + m.extent) * N / (2 * m.extent), f[v * 8 + 1] * N / m.top];
    for (let t = 0; t < I.length; t += 3) {
      if (kind[I[t] * VERTEX_BYTES + 26] < 128) continue;
      const p = [at(I[t]), at(I[t + 1]), at(I[t + 2])], side = (q, r, x, y) => (r[0] - q[0]) * (y - q[1]) - (r[1] - q[1]) * (x - q[0]), A = side(p[0], p[1], ...p[2]);
      if (!A) continue;
      const lo = (k) => Math.max(0, Math.floor(Math.min(p[0][k], p[1][k], p[2][k]))), hi = (k) => Math.min(N - 1, Math.ceil(Math.max(p[0][k], p[1][k], p[2][k])));
      for (let y = lo(1); y <= hi(1); y++) for (let x = lo(0); x <= hi(0); x++) {
        const q = [x + 0.5, y + 0.5];
        if (side(p[0], p[1], ...q) / A >= 0 && side(p[1], p[2], ...q) / A > 0 && side(p[2], p[0], ...q) / A > 0) crossed[y * N + x]++;
      }
    }
    for (const n of crossed) sum += 1 - 0.55 ** n;
  }
  return sum / (2 * N * N);
}

test("simplified trees cover what the full ones do, with a fraction of the triangles", () => {
  for (const [level, most] of [["indices2", 2.2], ["indices3", 5], ["indices4", 12]]) {
    const ratio = forms.map(({ mesh: m }) => covered(m, m[level]) / covered(m, m.indices1));
    const mean = ratio.reduce((a, b) => a + b) / ratio.length;
    assert.ok(Math.abs(mean - 1) < 0.03, `${level}: mean cover ${mean}`);
    for (const [k, r] of ratio.entries()) assert.ok(r > 0.75 && r < 1.2, `${level} ${forms[k].id}: ${r}`);
    const tris = (l) => forms.reduce((n, { mesh }) => n + mesh[l].length, 0);
    assert.ok(tris("indices1") / tris(level) > most, `${level}: ${tris("indices1") / tris(level)} times fewer`);
  }
});

test("simplifying leaves the tree as it was grown", () => {
  for (const { mesh: m } of forms) {
    assert.ok(m.indices0.every((v) => v < m.count0) && m.indices1.every((v) => v < m.count0));
    assert.ok(Math.max(...m.indices2.slice(-600), ...m.indices3.slice(-600), ...m.indices4.slice(-60)) < m.count);
    assert.equal(m.vertices.byteLength, m.count * VERTEX_BYTES);
  }
});

test("an impostor's outline holds the whole tree in every baked view", () => {
  const V = 6, m = forms[0].mesh, f = new Float32Array(m.vertices), s = supports(m, V);
  const norm = (a) => { const l = Math.hypot(...a); return a.map((x) => x / l); }, dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2], cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  let area = 0, square = 0;
  for (let j = 0; j < V; j++) for (let i = 0; i < V; i++) {
    const x = i / (V - 1) * 2 - 1, y = j / (V - 1) * 2 - 1, d = norm([(x + y) / 2, 1 - Math.abs(x + y) / 2 - Math.abs(x - y) / 2, (x - y) / 2]);
    const r = Math.abs(d[1]) < 0.999 ? norm(cross([0, 1, 0], d)) : [1, 0, 0], u = cross(d, r), h = s.subarray((j * V + i) * 8, (j * V + i) * 8 + 8);
    for (let v = 0; v < m.count0; v += 7) {
      const p = [f[v * 8], f[v * 8 + 1] - m.top / 2, f[v * 8 + 2]], a = dot(p, r), b = dot(p, u);
      for (let k = 0; k < 8; k++) assert.ok(a * Math.cos(k * Math.PI / 4) + b * Math.sin(k * Math.PI / 4) <= h[k] + 1e-3);
    }
    const box = (h[0] + h[4]) * (h[2] + h[6]), cut = (p, q, c) => Math.max(0, p + q - Math.SQRT2 * c) ** 2 / 2;
    area += box - cut(h[0], h[2], h[1]) - cut(h[4], h[2], h[3]) - cut(h[4], h[6], h[5]) - cut(h[0], h[6], h[7]);
    square += (2 * Math.hypot(m.extent, m.top / 2) * 1.02) ** 2;
  }
  assert.ok(area / square < 0.55, `the outline is ${(area / square).toFixed(2)} of the square it replaces`);
});

test("the cull's blocks: every tree once, neighbours together, none missed that a frame can see", () => {
  globalThis.GPUBufferUsage ??= { STORAGE: 128, COPY_DST: 8 };
  const n = 5000, count = n + 2048, F = 12, inst = new Float32Array(count * F);
  let seed = 7; const rnd = () => ((seed = Math.imul(seed, 1103515245) + 12345 >>> 0) / 2 ** 32);
  const plant = (k) => inst.set([rnd() * 6000 - 3000, rnd() * 100, rnd() * 6000 - 3000, k % 50 ? 4 + rnd() * 25 : 0, 1 + rnd() * 6], k * F);
  for (let k = 0; k < n; k++) plant(k);
  const order = mortonOrder(inst, F, n);
  assert.deepEqual([...order].sort((a, b) => a - b), Array.from({ length: n }, (_, k) => k));
  const written = new Map(), device = { createBuffer: (d) => d, queue: { writeBuffer: (b, o, a, s = 0, m = a.length) => written.set(b.label, a.slice(s, s + m)) } };
  const blocks = createBlocks(device, { instData: inst, stride: F, nLidar: n, count });
  for (let k = n; k < n + 300; k++) plant(k);
  blocks.set(n, 300);
  // A camera at the origin looking along +x (90 degrees wide) and one cascade behind it.
  const q = Math.SQRT1_2, planes = [[q, 0, q, 0], [q, 0, -q, 0]], c = { centre: [-800, 0, 0], r: 300 }, sun = [0, 1, 0], eye = [0, 50, 0], reach = 2000;
  const m = blocks.pick(eye, reach, planes, [null, c], sun), list = written.get("veg blocks"), seen = new Set();
  assert.equal(list.length, m);
  for (const first of list) for (let k = first; k < Math.min(count, first + 64); k++) seen.add(k < n ? order[k] : k);
  let wanted = 0;
  for (let k = 0; k < count; k++) {
    const [x, y, z, H, R] = inst.subarray(k * F); if (!(H > 0) || Math.hypot(x, z) >= reach) continue;
    const rad = Math.max(H * 0.62, R * 1.5) + 1, my = y + H / 2;
    if (planes.every((p) => p[0] * x + p[1] * my + p[2] * z + p[3] >= -rad) || Math.hypot(x + 800, z) < c.r + rad) { wanted++; assert.ok(seen.has(k), `tree ${k}`); }
  }
  assert.ok(wanted > 300 && seen.size < count * 0.6, `${wanted} wanted, ${seen.size} looked at of ${count}`);
  blocks.set(n, 0);
  // With only the pools' part kept, the same bounds: over a block the measured trees share with the first pool too.
  const lean = createBlocks(device, { instData: inst, stride: F, nLidar: n, count }), pool = inst.slice(n * F);
  lean.keepFrom(pool, n); inst.fill(NaN, 0, n * F);
  assert.ok(n % 64, "the case needs a shared block");
  lean.set(n, 300); blocks.set(n, 300);
  assert.equal(lean.pick(eye, reach, planes, [null, c], sun), m);
  assert.deepEqual([...written.get("veg blocks")], [...list]);
});
