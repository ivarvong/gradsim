import test from "node:test";
import assert from "node:assert/strict";
import { clipGrid, drawGrid, groundFootprint } from "../web/lab/hero/clip-grid.js";
import { m4 } from "../web/lab/hero/gpu.js";

test("clipmap patches preserve every triangle outside the ring hole, including partial patches", () => {
  for (const [radius, hole] of [[37, 0], [96, 46], [128, 63], [192, 0], [192, 91]]) {
    const { indices, patches } = clipGrid(radius, hole);
    const side = 2 * radius + 1, cells = new Set();
    let start = 0;
    for (const p of patches) {
      assert.equal(p.first, start);
      for (let i = p.first; i < p.end; i += 6) {
        const a = indices[i], c = a + side, x = a % side - radius, z = Math.floor(a / side) - radius;
        assert.ok(Math.abs(x + 0.5 - p.x) <= 16 && Math.abs(z + 0.5 - p.z) <= 16);
        assert.ok(x < radius && z < radius && (Math.abs(x + 0.5) > hole || Math.abs(z + 0.5) > hole));
        assert.ok(indices[i + 1] === c && indices[i + 2] === a + 1 && indices[i + 3] === a + 1 &&
          indices[i + 4] === c && indices[i + 5] === c + 1);
        cells.add(a);
      }
      start = p.end;
    }
    assert.equal(start, indices.length);
    assert.equal(cells.size, 4 * (radius ** 2 - hole ** 2));
  }
});

test("the whole grid is drawn after its indices were let go", () => {
  const grid = clipGrid(16), n = grid.indices.length, drawn = []; grid.indices = null;
  drawGrid({ drawIndexed: (...a) => drawn.push(a) }, grid, null, 0, 0, 2, 0, 12, 5);
  assert.deepEqual(drawn, [[n, 1, 12, 0, 5]]);
});

test("pitched, banked and off-axis views keep every patch that can project on screen", () => {
  const grid = clipGrid(128, 63), eye = [151, 210, -62], step = 2;
  const projection = m4.perspective(0.85, 1.6, 0.08);
  projection[8] = 0.12;
  projection[9] = -0.45;
  const rolled = m4.viewFromBasis([0.8, 0.6, 0], [-0.48, 0.64, 0.6], [0.36, -0.48, 0.8]);
  const shadow = m4.ortho(-14, 14, -14, 14, -2514, 14);
  for (const m of [projection, m4.mul(projection, rolled), shadow]) {
    const visible = new Set(), offset = 444;
    const pass = { drawIndexed(n, count, first, base, instance) {
      assert.deepEqual([count, base, instance], [1, 0, 3]);
      for (const p of grid.patches) if (first <= p.first + offset && first + n >= p.end + offset) visible.add(p);
    } };
    drawGrid(pass, grid, groundFootprint(m, eye), 152, -64, step, 3, offset, 3);
    assert.ok(visible.size > 0 && visible.size < grid.patches.length);
    for (const p of grid.patches) if (!visible.has(p)) {
      for (const dx of [-19, 0, 19]) for (const dz of [-19, 0, 19]) for (const y of [-3000, -150, 0, 150, 3000]) {
        const x = 152 - eye[0] + step * (p.x + dx), z = -64 - eye[2] + step * (p.z + dz);
        const clip = i => x * m[i] + y * m[i + 4] + z * m[i + 8] + m[i + 12];
        assert.ok(Math.abs(clip(0)) > clip(3) || Math.abs(clip(1)) > clip(3));
      }
    }
  }
});

test("wave culling includes both sides of the spectrum and the strongest fetch weight", async () => {
  const { makeSpectrum, makeWeights } = await import("../web/lab/hero/world/water-waves.js");
  for (const wind of [0.3, 5, 18]) {
    const spectrum = makeSpectrum(wind);
    const { data, maxDisplacement } = spectrum;
    let sum = 0;
    for (let i = 0; i < data.length; i += 2) sum += Math.hypot(data[i], data[i + 1]);
    const weights = makeWeights(spectrum);
    assert.ok(Number.isFinite(maxDisplacement));
    assert.ok(maxDisplacement >= sum * Math.max(...weights));
    // At zero local wind the shader returns zero without a LUT read.
    for (let row = 0; row < 32; row++) {
      assert.deepEqual([...weights.slice(row * 128, row * 128 + 4)], [0, 0, 0, 0]);
    }
  }
});

test("weather scroll covers every texel once including the exposed corner on diagonal moves", async () => {
  const { weatherScroll } = await import("../web/lab/hero/clouds/weather.js");
  const n = 32;
  assert.equal(weatherScroll(n, n, 0), null);
  assert.equal(weatherScroll(n, 0, -n), null);
  assert.equal(weatherScroll(n, 1.5, 0), null);
  for (const dx of [-31, -16, 0, 16, 31]) for (const dz of [-31, -16, 0, 16, 31]) {
    const { src, dst, size, strips } = weatherScroll(n, dx, dz);
    const hits = new Uint8Array(n * n);
    for (let x = 0; x < size[0]; x++) for (let z = 0; z < size[1]; z++) {
      assert.equal(x + src[0], x + dst[0] + dx);
      assert.equal(z + src[1], z + dst[1] + dz);
      assert.ok(x + src[0] < n && z + src[1] < n);
      hits[x + dst[0] + (z + dst[1]) * n]++;
    }
    for (const [x, z, w, h] of strips) {
      for (let i = x; i < x + w; i++) for (let j = z; j < z + h; j++) {
        assert.ok(i + dx < 0 || i + dx >= n || j + dz < 0 || j + dz >= n);
        hits[i + n * j]++;
      }
    }
    assert.ok(hits.every(v => v === 1));
  }
});
