// The clouds' map goes to the chip in small jobs, each with a table of the clouds its texels look at (docs/lost-graphics.md).
import { test } from "node:test";
import assert from "node:assert/strict";
import { CELL, cloudTable, mapBands } from "../web/lab/hero/clouds/weather.js";

const SIZES = { computer: [1024, 1024, 512], phone: [512, 512, 256] }, TH = [[1, 1700, -64, -64], [120, -340, 128, 900]];
/** Level k of a map as update() places it, off the middle of the world, for an eye `high` (0 to 2: each step doubles its texels). */
const rect = (n, k, most, high) => { const texel = 32 * 2 ** high * 8 ** k * (most / n); return [-123456 - n * texel / 2, 65432 - n * texel / 2, 0, texel]; };

for (const [name, sizes] of Object.entries(SIZES)) for (const thermals of [null, TH]) test(`${name}, ${thermals ? "the core's thermals" : "its own field"}: every look finds its cells in the table, and no job is long`, () => {
  const [d, e] = thermals ?? [[0], [0, 0]];
  for (const high of [0, 1, 2]) sizes.forEach((n, k) => {
    const r = rect(n, k, Math.max(...sizes), high), bands = mapBands(r, n, k, d, e);
    assert.equal(bands.reduce((s, [, , , h]) => s + h, 0), n); bands.forEach(([x, y, w], i) => { assert.deepEqual([x, w], [0, n]); assert.equal(y, i * bands[0][3]); });
    for (const [x, y, w, h] of [...bands, [n - 16, 0, 16, n], [0, 0, 16, n]]) {
      const { t, cells } = cloudTable(r, [x, y, w, h], d, e);
      if (w === n) assert.ok(cells <= 6e5 && w * h * (k ? (k + 1) ** 2 + 1 : 1) <= 1.1e6, `${cells} cells, ${w * h} texels in one job`);
      for (const px of [x, x + w - 1e-3]) for (const py of [y, y + h - 1e-3]) for (let s = 0; s < 4; s++) {
        const q = [Math.fround(r[0] + px * r[3]), Math.fround(r[1] + py * r[3])], own = s === 0 && d[0] > 0.5;
        const at = own ? [Math.floor((q[0] - e[0]) / d[1]), Math.floor((e[1] - q[1]) / d[1])] : q.map((v) => Math.floor(v / CELL[s]));
        const [x0, y0, row, start] = t.slice(s * 4), rows = ((s < 3 ? t[s * 4 + 7] : cells) - start) / row;
        for (const c of [-2, 2]) { assert.ok(at[0] + c >= x0 && at[0] + c < x0 + row, "a column"); assert.ok(at[1] + c >= y0 && at[1] + c < y0 + rows, "a row"); }
      }
    }
  });
});
