// The 0.6 m ground pyramid (bake/ground.py, web/gfx/ground.js): its grid, the plan over it, the fade that brings a tile
// in, and the manifest's entry. The pyramid itself is not in the repository; what is checked here is what the page and
// the manifest say about it.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { plan, tileKey, tileUv, texelMetres, pageTables, stepFade, geomOf, imageryMemory, levelWeights, GEOM_V1, FINEST_STEP, FADE_LEVELS_PER_S } from "../web/gfx/imagery.js";
import { coverageKeys, groundLayers, FORMATS } from "../web/gfx/ground.js";
import { groundBase } from "../web/layers/imagery.js";

const manifest = JSON.parse(readFileSync(new URL("../web/world/world.json", import.meta.url), "utf8"));
const G = manifest.ground;
const IDX = { tile: [288, 376], content: [272, 360], gutter: 8, levels: 8, mips: 4 };
const geom = geomOf(IDX);

test("ground grid: no texel coarser than 0.7 m at the finest level, square to a centimetre, gutters clear of three mips", () => {
  const b = manifest.terrain, bounds = { south: b.south, west: b.west, north: b.north, east: b.east };
  const [ns, ew] = texelMetres(bounds, geom.levels - 1, (b.south + b.north) / 2, geom);
  assert.ok(ns < 0.7 && ew < 0.7 && ns > 0.59 && ew > 0.59 && Math.abs(ns - ew) < 0.01, `${ns} x ${ew}`);
  // The old pyramid's level 7 for comparison: 0.90 m north-south.
  assert.ok(texelMetres(bounds, 7, 41.075)[0] > 0.85);
  // A point on a tile's east edge is half a texel inside the gutter of the next tile and of this one.
  const k = 6, n = 1 << k, u = 8 / n + 0.5 / (geom.contentW * n), v = 0.3;
  assert.ok(Math.abs(tileUv(u, v, k, 8, Math.floor(v * n), geom)[0] * geom.tileW - (geom.gutter + 0.5)) < 1e-6);
  assert.ok(Math.abs(tileUv(u, v, k, 7, Math.floor(v * n), geom)[0] * geom.tileW - (geom.gutter + geom.contentW + 0.5)) < 1e-6);
  // Mip 3 keeps one texel of gutter, and every stored mip has whole texels.
  assert.equal(geom.gutter >> (geom.mips - 1), 1);
  for (let m = 0; m < geom.mips; m++) assert.ok(Number.isInteger(geom.tileW / 2 ** m) && Number.isInteger(geom.tileH / 2 ** m));
  assert.equal(geomOf({}), GEOM_V1);
});

test("ground memory: a compressed layer is under half an RGBA8 layer of the old pyramid and holds 1.7 times the ground", () => {
  const layer = imageryMemory(1, geom, 16).perLayer, old = imageryMemory(1).perLayer;
  assert.equal(layer, 108288 + 27072 + 18 * 24 * 16 + 9 * 12 * 16);
  assert.ok(layer < old / 2, `${layer} against ${old}`);
  assert.ok((geom.contentW * geom.contentH) / (240 * 240) > 1.69);
  // Every tier's cache is smaller than the WebP cache it replaces (gfx/quality.js: 64, 160 and 256 layers).
  for (const n of [64, 160, 256]) assert.ok(imageryMemory(groundLayers(n), geom, 16).tiles < imageryMemory(n).tiles, `tier with ${n} layers`);
  assert.deepEqual(FORMATS.map((f) => f.name), ["astc-4x4", "bc7", "etc2-rgb", "bc1", "rgba8"]);
});

test("ground coverage and plan: parents before children, the ground under the eye at 0.6 m, nothing planned that is not baked", () => {
  // Levels 0-5 whole, level 6 a block of 8 x 8 tiles, level 7 its children.
  const bits = (k, has) => { const n = 1 << k, a = new Uint8Array(n * n / 8); for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (has(x, y)) a[(y * n + x) >> 3] |= 1 << ((y * n + x) & 7); return Buffer.from(a).toString("base64"); };
  const idx = { ...IDX, full: 5, coverage: { 6: bits(6, (x, y) => x >= 32 && x < 40 && y >= 24 && y < 32), 7: bits(7, (x, y) => x >= 64 && x < 80 && y >= 48 && y < 64) } };
  const keys = coverageKeys(idx);
  assert.equal(keys.size, 1365 + 64 + 256);
  assert.ok(keys.has(tileKey(7, 79, 63)) && !keys.has(tileKey(7, 80, 63)) && keys.has(tileKey(5, 31, 31)));
  const b = manifest.terrain, bounds = { south: b.south, west: b.west, north: b.north, east: b.east };
  const metresU = 0.25 * 111320 * Math.cos(41.075 * Math.PI / 180), metresV = 0.25 * 110950;
  const eye = { u: 72.5 / 128, v: 56.5 / 128, metresU, metresV, agl: 300, fwdU: 0, fwdV: 1 };
  const want = plan(keys, bounds, eye, 0.0005, 252, 1, geom);
  assert.ok(want.length <= 252 && want.length > 60, `${want.length}`);
  const seen = new Set();
  for (const kk of want) {
    assert.ok(keys.has(kk));
    const k = kk >> 16, y = (kk >> 8) & 255, x = kk & 255;
    if (k > 0) assert.ok(seen.has(tileKey(k - 1, x >> 1, y >> 1)), `tile ${k}/${x}/${y} before its parent`);
    seen.add(kk);
  }
  assert.ok(seen.has(tileKey(7, 72, 56)), "the ground under the eye at level 7");
  assert.ok(![...seen].some((kk) => kk >> 16 > 7));
  // The shader's level for a 0.6 m footprint is the finest; for 1.2 m, one coarser.
  const t0 = Math.max(...texelMetres(bounds, 0, 41.075, geom));
  assert.ok(levelWeights(0.6, t0, 7, 8).level > 6.99 && Math.abs(levelWeights(1.2, t0, 7, 8).level - 6) < 0.02);
});

test("ground fade: a new tile's level rises at the stated rate, a lost one drops at once, the first tiles are not faded", () => {
  const resident = new Map([[tileKey(0, 0, 0), 0], [tileKey(1, 0, 0), 1], [tileKey(1, 1, 0), 2], [tileKey(1, 0, 1), 3], [tileKey(1, 1, 1), 4]]);
  const t1 = pageTables(resident, 3);
  const anim = new Float32Array(16).fill(-1);
  assert.equal(stepFade(anim, t1.smooth, 0.016), false);
  assert.ok(anim.every((a) => a === 1), "the first tiles at once");
  // A level-2 tile arrives over cell (0, 0): the smoothed target rises only where all 3 x 3 neighbours have it (nowhere yet).
  for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) resident.set(tileKey(2, x, y), 5 + y * 4 + x);
  const t2 = pageTables(resident, 3);
  assert.ok(t2.smooth.every((s) => s / FINEST_STEP - 1 === 2));
  let frames = 0;
  while (stepFade(anim, t2.smooth, 1 / 60)) { frames++; assert.ok(anim.every((a) => a > 1 && a < 2)); }
  assert.ok(Math.abs(frames - 60 / FADE_LEVELS_PER_S) <= 1, `${frames} frames`);
  assert.ok(anim.every((a) => a === 2));
  // Evicted: down at once.
  resident.delete(tileKey(2, 0, 0));
  stepFade(anim, pageTables(resident, 3).smooth, 1 / 60);
  assert.equal(anim[0], 1);
});

test("ground entry: where the page looks for the pyramid, and what the manifest pins", () => {
  if (!G) return;
  assert.match(G.file, /^ground-[0-9a-f]{12}\.json$/);
  assert.equal(G.dir, G.file.slice(0, -5));
  assert.ok(G.sha256.startsWith(G.dir.slice(7)));
  assert.deepEqual([G.tile, G.content, G.gutter, G.level_count], [[288, 376], [272, 360], 8, 8]);
  assert.ok(G.pixel_m["7"][0] < 0.7 && G.pixel_m["7"][1] < 0.7, "no texel coarser than 0.7 m at the finest level");
  assert.ok(G.levels["5"].tiles === 1024 && G.levels["7"].tiles > 1000);
  // Not hosted yet: no base, so the page uses the WebP imagery; a port reads a local server; nothing else is accepted.
  assert.equal(groundBase({ ground: { ...G, base: null } }, ""), null);
  assert.equal(groundBase({ ground: { ...G, base: "https://example.invalid/g" } }, ""), "https://example.invalid/g/");
  assert.equal(groundBase({ ground: { ...G, base: "https://example.invalid/g/" } }, "?ground=0"), null);
  assert.equal(groundBase({ ground: G }, "?ground=8041"), "http://127.0.0.1:8041/");
  assert.equal(groundBase({ ground: { ...G, base: null } }, "?ground=evil.example"), null);
  assert.equal(groundBase({}, "?ground=8041"), null);
});
