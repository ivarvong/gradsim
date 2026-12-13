// web/wx/thermals.js against the core (test/fixtures/wx/thermals.json, written by core/tests/atmos_convection.rs
// the_renderers_thermals_fixture): the hash and placement exactly, the vertical air velocity within 1e-12 m/s.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { cellHash, createThermals, cumulus, toGeodetic, outerRadius } from "../web/wx/thermals.js";

const fx = JSON.parse(readFileSync(new URL("./fixtures/wx/thermals.json", import.meta.url), "utf8"));

test("the renderer's updrafts are the core's", () => {
  const seed = BigInt(fx.seed);
  assert.equal(cellHash(seed, -5, 9, 3).toString(), fx.hash[0]);
  assert.equal(cellHash(seed, 2, -7, -(2n ** 63n)).toString(), fx.hash[1]);
  const f = createThermals({ seed, wstar: fx.wstar, zi: fx.zi, drift: fx.drift });
  for (const [i, j, t, n, e, s] of fx.cells) {
    const u = f.updraft(i, j, t);
    assert.deepEqual([u.centre[0], u.centre[1], u.strength], [n, e, s], `cell ${i} ${j} at ${t} s`);
  }
  let worst = 0;
  for (const [t, n, e, z, w] of fx.points) worst = Math.max(worst, Math.abs(f.at(t, n, e, z) - w));
  console.log(`| Renderer's thermals against the core, ${fx.points.length} points | 0 m/s | ${worst.toExponential(1)} m/s | 1e-12 m/s | ${worst <= 1e-12 ? "PASS" : "**MISS**"} | core/src/atmos/thermals.rs |`);
  assert.ok(worst <= 1e-12, `worst ${worst}`);
});

test("cumulus sit on the living updrafts, based at the condensation level; blue thermals make none", () => {
  const p = { seed: 7n, wstar: 2.5, zi: 1500, drift: [0, 0], origin: [41.067, -73.707], elevation: 100, cloudBase: 1200 };
  const clouds = cumulus(p, 300, [[-3000, 3000], [-3000, 3000]]);
  assert.ok(clouds.length > 10, `${clouds.length} clouds`);
  const f = createThermals(p);
  for (const c of clouds) {
    assert.equal(c.base, 1200);
    assert.ok(c.top > c.base);
    assert.equal(c.radius, outerRadius(0.9 * 1500, 1500));
    // Under each cloud the air rises at mid-layer.
    assert.ok(f.at(300, c.north, c.east, 750) > 0, "lift under the cloud");
    const g = toGeodetic(p.origin, c.north, c.east);
    assert.deepEqual([c.lat, c.lon], [g.lat, g.lon]);
  }
  assert.deepEqual(cumulus({ ...p, cloudBase: 2000 }, 300, [[-3000, 3000], [-3000, 3000]]), []);
  // 1 km north is 1/111 km of a degree at 41 N, within 1 %.
  assert.ok(Math.abs((toGeodetic(p.origin, 1000, 0).lat - 41.067) * 111.03 - 1) < 0.01);
});
