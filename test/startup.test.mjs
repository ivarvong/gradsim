// Work of a start that was made quicker must give what it gave.
import test from "node:test";
import assert from "node:assert/strict";
import { sectionArc, sectionAt } from "../web/lab/hero/aircraft/c172/lines.js";
import { arcParam } from "../web/lab/hero/aircraft/geom/kernel.js";
import { runwayPaint } from "../web/airport.js";
import { openShell } from "../web/lab/hero/terrain-maps.js";

test("a fuselage section's arc is the general one's (geom/kernel.js arcParam)", () => {
  for (let fs = -38; fs <= 229; fs += 0.93) {
    const s = sectionAt(fs), quick = sectionArc(s), slow = arcParam((phi) => {
      const up = phi <= Math.PI / 2, b = up ? s.top - s.yb : s.yb - s.bot, e = up ? s.eu : s.el, sn = Math.abs(Math.sin(phi)), c = Math.abs(Math.cos(phi));
      const rho = Math.pow(Math.pow(sn / s.half, e) + Math.pow(c / b, e), -1 / e);
      return [s.yb + (up ? 1 : -1) * rho * c, rho * sn];
    }, 0, Math.PI, 192);
    assert.ok(Math.abs(quick.length - slow.length) < 1e-12);
    for (let f = 0; f <= 1; f += 0.037) { assert.ok(Math.abs(quick.at(f) - slow.at(f)) < 1e-12, `at ${f}, station ${fs}`); assert.ok(Math.abs(quick.frac(f * Math.PI) - slow.frac(f * Math.PI)) < 1e-12); }
  }
});

test("the canopy shell is opened as the plain 3 x 3 passes open it", () => {
  const nc = 23, nr = 17; let seed = 7; const a = Float32Array.from({ length: nc * nr }, () => (seed = seed * 16807 % 2147483647) / 2147483647 * 60), b = a.slice();
  const pass = (src, f) => src.map((_, k) => { const i = k / nc | 0, j = k % nc, v = []; for (let y = Math.max(0, i - 1); y <= Math.min(nr - 1, i + 1); y++) for (let x = Math.max(0, j - 1); x <= Math.min(nc - 1, j + 1); x++) v.push(src[y * nc + x]); return f(v); });
  openShell(a, nc, nr);
  assert.deepEqual(a, pass(pass(pass(b, (v) => Math.min(...v)), (v) => Math.max(...v)), (v) => v.reduce((s, x) => s + x, 0) / v.length));
});

test("a runway's paint: the signed distance and the 4 x 4 coverage of every texel, as computed one by one", () => {
  const spec = { along: 0.5, across: 0.25, band: 1, margin: 2 }, points = [[3, -2], [9.3, -2], [9.3, 1.1], [3, 1.1]], P = runwayPaint([{ points }], 14, 8, spec);
  const inside = (s, c) => s >= 3 && s <= 9.3 && c >= -2 && c <= 1.1;
  for (let r = 0; r < P.h; r++) for (let q = 0; q < P.w; q++) {
    const s = P.s0 + q * P.ds, c = P.c0 + r * P.dc, dx = Math.max(3 - s, s - 9.3), dy = Math.max(-2 - c, c - 1.1);
    const d = dx > 0 || dy > 0 ? Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) : Math.max(dx, dy); let hit = 0;
    for (let u = 0; u < 4; u++) for (let v = 0; v < 4; v++) if (inside(s + (u - 1.5) / 4 * P.ds, c + (v - 1.5) / 4 * P.dc)) hit++;
    const k = 2 * (r * P.w + q);
    assert.ok(Math.abs(P.bytes[k] - Math.round(Math.min(255, Math.max(0, 127.5 + 127.5 * d)))) <= 1, `distance at ${s}, ${c}`);
    assert.equal(P.bytes[k + 1], Math.round(255 * hit / 16), `coverage at ${s}, ${c}`);
  }
});
