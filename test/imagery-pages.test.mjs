// The page tables kept tile by tile (gfx/imagery.js createPageTables) are pageTables' whole result after every change,
// and the rows they say changed cover every cell that did.
import test from "node:test";
import assert from "node:assert/strict";
import { pageTables, createPageTables, tileKey, LEVELS } from "../web/gfx/imagery.js";

test("incremental page tables equal the whole computation through random uploads and evictions", () => {
  let seed = 12345;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 4294967296);
  const resident = new Map(), tables = createPageTables();
  const before = () => [...tables.pages.slice(0, LEVELS - 1).map((p) => p.slice()), tables.top.slice()];
  let layer = 0;
  for (let step = 0; step < 400; step++) {
    const changed = new Set();
    const n = 1 + Math.floor(rnd() * (step % 50 === 0 ? 40 : 4));
    for (let c = 0; c < n; c++) {
      // Mostly near one corner and its ancestors, as a flight's plan is, with a few anywhere.
      const k = Math.floor(rnd() * LEVELS), side = 1 << k, near = rnd() < 0.8;
      const x = near ? Math.min(side - 1, Math.floor(rnd() * Math.max(1, side / 8))) : Math.floor(rnd() * side);
      const y = near ? Math.min(side - 1, Math.floor(rnd() * Math.max(1, side / 8))) : Math.floor(rnd() * side);
      const kk = tileKey(k, x, y);
      if (resident.has(kk) && rnd() < 0.5) resident.delete(kk); else resident.set(kk, layer++ % 4000);
      changed.add(kk);
    }
    const old = before();
    const rows = tables.apply(resident, changed);
    const whole = pageTables(resident);
    for (let k = 0; k < LEVELS - 1; k++) assert.deepEqual(tables.pages[k], whole.pages[k], `level ${k} at step ${step}`);
    assert.deepEqual(tables.top, whole.top, `top at step ${step}`);
    assert.deepEqual(tables.smooth, whole.smooth, `smooth at step ${step}`);
    const now = before();
    for (let k = 0; k < LEVELS; k++) {
      const side = 1 << k;
      for (let i = 0; i < now[k].length; i++) if (now[k][i] !== old[k][i]) {
        const r = Math.floor(i / side);
        assert.ok(rows[k] && r >= rows[k][0] && r < rows[k][1], `level ${k} row ${r} changed outside the rows uploaded at step ${step}`);
      }
    }
  }
});
