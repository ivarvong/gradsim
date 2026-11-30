// Slice 7's pure parts: the imagery pyramid's addressing, level blending, streaming plan and page tables; the
// imagery's registration to the scene; the lidar objects product; the clouds' noise, phase and coverage.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { tileAt, tileUv, texelMetres, levelWeights, plan, pageTables, tileKey, imageryMemory, TILE, GUTTER, CONTENT, LEVELS, FINEST_STEP } from "../web/gfx/imagery.js";
import { shapeNoise, perlin3, worley3, hg, dualLobe, stepScatter, PHASE } from "../web/gfx/cloudnoise.js";
import { coverageThreshold, halton } from "../web/layers/clouds.js";
import { detailTexture } from "../web/gfx/noise.js";
import { parseTile, localFrame } from "../web/world.js";
import { gridFit, gl3 } from "../web/render.js";
import { parseObjects, parseVectors, parseGrid } from "../web/surroundings.js";
import { crownMesh, bucket, buildingMesh, photoAlbedo } from "../web/layers/objects.js";

const dir = new URL("../web/world/", import.meta.url);
const manifest = JSON.parse(readFileSync(new URL("world.json", dir), "utf8"));
const buf = (name) => { const b = readFileSync(new URL(name, dir)); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); };
const files = readdirSync(dir);

test("imagery pyramid: a point's tile and texel, the gutter, and the texel sizes", () => {
  // Every level: the point lies in its tile, at a texel inside the 240-pixel interior.
  for (let k = 0; k < LEVELS; k++) for (const [u, v] of [[0, 0], [0.999999, 0.999999], [0.3712, 0.6402], [0.5, 0.5]]) {
    const [, x, y] = tileAt(u, v, k);
    const [s, t] = tileUv(u, v, k, x, y);
    assert.ok(s >= GUTTER / TILE - 1e-9 && s <= (GUTTER + CONTENT) / TILE + 1e-9, `level ${k} s ${s}`);
    assert.ok(t >= GUTTER / TILE - 1e-9 && t <= (GUTTER + CONTENT) / TILE + 1e-9, `level ${k} t ${t}`);
  }
  // A neighbour's gutter holds the same ground: the texel 1 past a tile's east edge is texel 9 of the next tile's image... from its west gutter.
  const k = 5, n = 1 << k, u = (7 + 1) / n + 0.5 / (CONTENT * n), v = 0.3;
  const inNext = tileUv(u, v, k, 8, tileAt(u, v, k)[2])[0] * TILE, inThis = tileUv(u, v, k, 7, tileAt(u, v, k)[2])[0] * TILE;
  assert.ok(Math.abs(inNext - (GUTTER + 0.5)) < 1e-6 && Math.abs(inThis - (GUTTER + CONTENT + 0.5)) < 1e-6, `${inNext} ${inThis}`);
  // Level 7 is under a metre a texel; each level halves it.
  const b = manifest.imagery.bounds, m7 = texelMetres(b, 7, 41.07), m6 = texelMetres(b, 6, 41.07);
  assert.ok(m7[0] < 1 && m7[1] < 1 && Math.abs(m6[0] / m7[0] - 2) < 1e-9, `${m7}`);
  assert.deepEqual(m7.map((x) => +x.toFixed(2)), manifest.imagery.pixel_m["7"]);
});

test("imagery blending: the level follows the footprint, continuously, never finer than what is resident", () => {
  const texel0 = 115.57;                                   // level-0 metres a texel (north-south)
  let prev = -1;
  for (let m = 200; m > 0.05; m *= 0.97) {
    const w = levelWeights(m, texel0, 7);
    assert.ok(w.level >= prev - 1e-9, "the level rises as the footprint shrinks");
    assert.ok(w.w1 >= 0 && w.w1 <= 1 && w.k1 === Math.min(w.k0 + 1, 7));
    prev = w.level;
  }
  assert.equal(levelWeights(1.2, texel0, 7).k0, 6);          // 1.2 m a pixel: between levels 6 (1.8 m) and 7 (0.9 m)
  assert.equal(levelWeights(0.5, texel0, 4).level, 4);       // only level 4 resident: clamped, no weight on level 5
  assert.equal(levelWeights(0.5, texel0, 4).w1, 0);
  // At a level boundary the blend is continuous: just below and just above give the same colour weights.
  const a = levelWeights(texel0 / 2 ** 5 * 1.0001, texel0, 7), c = levelWeights(texel0 / 2 ** 5 * 0.9999, texel0, 7);
  assert.ok((a.k0 === 4 && a.w1 > 0.999 && c.k0 === 5 && c.w1 < 0.001), JSON.stringify([a, c]));
});

test("imagery streaming: parents before children, the budget kept, the view's ground finest", () => {
  const index = new Set(JSON.parse(readFileSync(new URL(manifest.imagery.file, dir), "utf8")).tiles.map(([k, x, y]) => tileKey(k, x, y)));
  const b = manifest.imagery.bounds, end = manifest.airports[0].runways.flatMap((r) => r.ends).find((e) => e.id === "16");
  const metresU = (b.east - b.west) * 111320 * Math.cos(41.07 * Math.PI / 180), metresV = (b.north - b.south) * 110950;
  const eye = { u: (end.lon - b.west) / (b.east - b.west), v: (end.lat - b.south) / (b.north - b.south), metresU, metresV, agl: 90, fwdU: 0.5, fwdV: -0.866 };
  const want = plan(index, b, eye, 0.0012, 120, 1.5);
  assert.ok(want.length <= 120 && want.length > 40, `${want.length}`);
  const seen = new Set();
  for (const kk of want) {
    const k = kk >> 16, y = (kk >> 8) & 255, x = kk & 255;
    if (k > 0) assert.ok(seen.has(tileKey(k - 1, x >> 1, y >> 1)), `tile ${k}/${x}/${y} before its parent`);
    seen.add(kk);
  }
  const [k7, x7, y7] = [7, Math.floor(eye.u * 128), Math.floor(eye.v * 128)];
  assert.ok(seen.has(tileKey(k7, x7, y7)), "the ground under the eye at the finest level");
  // Deterministic.
  assert.deepEqual(plan(index, b, eye, 0.0012, 120, 1.5), want);
  // Page tables: every resident tile in its level's table; the smoothed finest level never above the true one.
  const resident = new Map(want.map((kk, i) => [kk, i]));
  const { pages, finest, smooth } = pageTables(resident);
  for (const [kk, layer] of resident) { const k = kk >> 16, y = (kk >> 8) & 255, x = kk & 255; assert.equal(pages[k][y * (1 << k) + x], layer + 1); }
  for (let i = 0; i < smooth.length; i++) assert.ok(smooth[i] / FINEST_STEP - 1 <= finest[i]);
  assert.equal(imageryMemory(1).perLayer, 348160);
});

test("imagery registration: the photo's grid coordinates and the scene's agree at the runway 16 threshold", () => {
  const tile = parseTile(buf(files.find((f) => f.endsWith(".simtile.bin"))));
  const end = manifest.airports[0].runways.flatMap((r) => r.ends).find((e) => e.id === "16");
  const frame = localFrame(end.lat, end.lon, tile.ground(end.lat, end.lon).height);
  // The terrain pass's uv is the node coordinate over (nodes - 1); the bake's pyramid spans the same node extent.
  const b = manifest.imagery.bounds;
  assert.equal(b.south, tile.south); assert.equal(b.west, tile.west);
  assert.ok(Math.abs(b.north - tile.lat(tile.rows - 1)) < 1e-9 && Math.abs(b.east - tile.lon(tile.cols - 1)) < 1e-9);
  // The scene-to-grid map the renderer fits (render.js gridFit) puts the threshold where its latitude and longitude say.
  const fit = gridFit(tile, frame), [x, , z] = gl3(frame.toNed(end.lat, end.lon, 0));
  const c = fit.coef, col = c[0] + c[1] * x + c[2] * z + c[3] * x * x + c[4] * x * z + c[5] * z * z;
  const row = c[6] + c[7] * x + c[8] * z + c[9] * x * x + c[10] * x * z + c[11] * z * z;
  const du = (col / (tile.cols - 1) - (end.lon - b.west) / (b.east - b.west)) * (b.east - b.west) * 111320 * Math.cos(41.07 * Math.PI / 180);
  const dv = (row / (tile.rows - 1) - (end.lat - b.south) / (b.north - b.south)) * (b.north - b.south) * 110950;
  assert.ok(Math.hypot(du, dv) < 0.3, `threshold off by ${du.toFixed(2)} m east, ${dv.toFixed(2)} m north`);
  // The photo itself, measured by the bake (bake/registration.py): the painted threshold within a few metres of NASR's.
  const reg = manifest.imagery.registration;
  assert.ok(reg && reg.offset_m < 4, JSON.stringify(reg));
});

test("lidar objects: decoded exactly, measured trees denser in forest than downtown, none on the runways, few in water", async () => {
  const entry = manifest.objects;
  const data = buf(entry.file);
  assert.equal(createHash("sha256").update(Buffer.from(data)).digest("hex"), entry.sha256);
  const { header, trees, buildings } = parseObjects(data);
  assert.equal(trees.count, entry.trees); assert.equal(buildings.length, entry.buildings);
  assert.ok(trees.count > 50000 && buildings.length > 1000, `${trees.count} trees, ${buildings.length} buildings`);
  for (let k = 0; k < trees.count; k += 97) {
    assert.ok(trees.height[k] >= 3 && trees.height[k] < 64 && trees.radius[k] >= 1.5 && trees.radius[k] <= 12, `tree ${k}`);
    assert.ok(trees.lat[k] >= header.bounds.south && trees.lat[k] <= header.bounds.north);
  }
  assert.ok(buildings.every((b) => b.height >= 2.5 && b.ring.length >= 3 && (!b.gable || b.eave < b.height)));
  // Clear of every runway's pavement by 60 m (the bake's rule), tested here in metres from NASR's ends.
  const m = [110950, 111320 * Math.cos(41.07 * Math.PI / 180)];
  for (const r of manifest.airports[0].runways) {
    const [a, c] = r.ends.map((e) => [e.lat * m[0], e.lon * m[1]]), len = Math.hypot(c[0] - a[0], c[1] - a[1]);
    const u = [(c[0] - a[0]) / len, (c[1] - a[1]) / len], half = r.width_ft * 0.3048 / 2;
    for (let k = 0; k < trees.count; k++) {
      const p = [trees.lat[k] * m[0] - a[0], trees.lon[k] * m[1] - a[1]], s = p[0] * u[0] + p[1] * u[1], d = Math.abs(p[0] * u[1] - p[1] * u[0]);
      assert.ok(!(s > -50 && s < len + 50 && d < half + 50), `a tree ${d.toFixed(0)} m from runway ${r.ends[0].id}'s centreline`);
    }
  }
  // Measured, so it should agree with NLCD: more trees per node on forest than on high-intensity developed land.
  const cover = await parseGrid(buf(files.find((f) => f.startsWith("landcover-"))));
  const count = new Map(), nodes = new Map();
  for (let k = 0; k < trees.count; k++) {
    const i = Math.round((trees.lat[k] - cover.south) / cover.step), j = Math.round((trees.lon[k] - cover.west) / cover.step);
    const c = cover.values[i * cover.cols + j]; count.set(c, (count.get(c) ?? 0) + 1);
  }
  const b0 = header.bounds;
  for (let i = Math.ceil((b0.south - cover.south) / cover.step); i <= Math.floor((b0.north - cover.south) / cover.step); i++)
    for (let j = Math.ceil((b0.west - cover.west) / cover.step); j <= Math.floor((b0.east - cover.west) / cover.step); j++) {
      const c = cover.values[i * cover.cols + j]; nodes.set(c, (nodes.get(c) ?? 0) + 1);
    }
  const per = (codes) => codes.reduce((s, c) => s + (count.get(c) ?? 0), 0) / codes.reduce((s, c) => s + (nodes.get(c) ?? 0), 0);
  assert.ok(per([41, 42, 43]) > 3 * per([24]), `forest ${per([41, 42, 43]).toFixed(2)} vs high-intensity developed ${per([24]).toFixed(2)} trees per node`);
  // Water: crowns whose centre lies inside an NHD polygon are rare (overhanging shore trees), under 1 %.
  const water = parseVectors(buf(files.find((f) => f.startsWith("water-"))));
  const rings = water.features.map((f) => f.parts.map(([s, n]) => Array.from({ length: n }, (_, i) => water.latLon(s + i))));
  const inside = (lat, lon, ring) => { let hit = false; for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) { const [yi, xi] = ring[i], [yj, xj] = ring[j]; if ((yi > lat) !== (yj > lat) && lon < xi + (lat - yi) * (xj - xi) / (yj - yi)) hit = !hit; } return hit; };
  let wet = 0;
  for (let k = 0; k < trees.count; k += 7) if (rings.some((p) => inside(trees.lat[k], trees.lon[k], p[0]) && !p.slice(1).some((h) => inside(trees.lat[k], trees.lon[k], h)))) wet++;
  assert.ok(wet / (trees.count / 7) < 0.01, `${wet} of ${Math.round(trees.count / 7)} sampled crowns in water`);
});

test("lidar objects: crown mesh closed, cells partition the trees, buildings meshed with outward roofs", () => {
  const c = crownMesh();
  assert.equal(c.positions.length / 3, 23); assert.equal(c.indices.length / 3, 42);
  // Closed: every edge used by exactly two triangles.
  const edges = new Map();
  for (let k = 0; k < c.indices.length; k += 3) for (let e = 0; e < 3; e++) {
    const a = c.indices[k + e], b = c.indices[k + (e + 1) % 3], key = Math.min(a, b) + "-" + Math.max(a, b);
    edges.set(key, (edges.get(key) ?? 0) + 1);
  }
  assert.ok([...edges.values()].every((n) => n === 2));
  const pts = Array.from({ length: 500 }, (_, k) => [Math.sin(k) * 4000, 0, Math.cos(k * 1.3) * 4000]);
  const { order, cells } = bucket(pts.length, (k) => pts[k]);
  assert.equal(cells.reduce((s, c2) => s + c2.count, 0), 500);
  assert.deepEqual([...order].sort((a, b) => a - b), [...Array(500).keys()]);
  for (const cell of cells) for (let s = cell.start; s < cell.start + cell.count; s++) {
    const [x, , z] = pts[order[s]];
    assert.ok(x >= cell.x0 && x < cell.x0 + 1000 && z >= cell.z0 && z < cell.z0 + 1000);
  }
  const flat = { ring: [[0, 0], [0, 1], [1, 1], [1, 0]], height: 10, eave: 10, gable: false, colour: [128, 128, 128] };
  const place = (la, lo) => [lo * 20, 0, -la * 20];
  const mesh = buildingMesh([flat], place, 1);
  const roofUp = [];
  for (let v = 0; v < mesh.vertices.length / 10; v++) if (mesh.vertices[v * 10 + 9] === 1) roofUp.push(mesh.vertices[v * 10 + 4]);
  assert.ok(roofUp.length >= 4 && roofUp.every((ny) => ny === 1));
  assert.ok(Math.abs(photoAlbedo([255, 255, 255], 0.5)[0] - 0.5) < 1e-12);
});

test("clouds: phase functions integrate to one, energy-conserving steps, deterministic noise", () => {
  const integrate = (f) => { let s = 0; const N = 40000; for (let k = 0; k < N; k++) { const c = -1 + 2 * (k + 0.5) / N; s += f(c) * 2 * Math.PI * 2 / N; } return s; };
  for (const g of [0, 0.3, 0.8, -0.3]) assert.ok(Math.abs(integrate((c) => hg(c, g)) - 1) < 1e-3, `HG g=${g}`);
  assert.ok(Math.abs(integrate((c) => dualLobe(c)) - 1) < 1e-3);
  assert.ok(dualLobe(1) > dualLobe(-1) && PHASE.weight > 0.5, "forward scattering dominates");
  // A step's scattering never exceeds its in-scattered radiance however thick, and is additive over halves.
  for (const dt of [1, 10, 100, 1e4]) assert.ok(stepScatter(1, 0.05, dt) <= 1);
  const half = stepScatter(1, 0.05, 50), T = Math.exp(-0.05 * 50);
  assert.ok(Math.abs(half + T * half - stepScatter(1, 0.05, 100)) < 1e-12);
  // The shape noise: the same bytes every time (here at a small size), tileable, and with the expected ranges.
  const a = shapeNoise(16, 2, 11), b = shapeNoise(16, 2, 11);
  assert.deepEqual(a, b);
  assert.equal(createHash("sha256").update(a).digest("hex").slice(0, 16), createHash("sha256").update(b).digest("hex").slice(0, 16));
  assert.ok(Math.abs(perlin3(0.3, 0.7, 0.1, 4, 1) - perlin3(4.3, 0.7, 8.1, 4, 1)) < 1e-12, "Perlin tiles");
  assert.ok(Math.abs(worley3(0.3, 0.7, 0.1, 4, 1) - worley3(4.3, 4.7, 0.1, 4, 1)) < 1e-12, "Worley tiles");
  let lo = 255, hi = 0; for (let k = 0; k < a.length; k += 4) { lo = Math.min(lo, a[k]); hi = Math.max(hi, a[k]); }
  assert.ok(hi - lo > 100, `Perlin-Worley spans ${lo}..${hi}`);
  // Coverage: more cover asks for a lower threshold; halton jitter is in [0, 1).
  const det = detailTexture(256);
  const t1 = coverageThreshold(det, 256, 0.1), t3 = coverageThreshold(det, 256, 0.3), t6 = coverageThreshold(det, 256, 0.6);
  assert.ok(t1 > t3 && t3 > t6, `${t1} ${t3} ${t6}`);
  for (let i = 1; i < 20; i++) { const h2 = halton(i, 2), h3 = halton(i, 3); assert.ok(h2 > 0 && h2 < 1 && h3 > 0 && h3 < 1); }
});

test("light: twilight illuminance as measured, the sky's distribution near the CIE clear sky, the view's metering", async () => {
  const { createLightModel, twilightTarget } = await import("../web/gfx/light.js");
  const { skyModel, atmosphere, SOLAR_ILLUMINANCE } = await import("../web/gfx/atmosphere.js");
  const { viewExposure, exposureFor } = await import("../web/gfx/tone.js");
  const L = createLightModel();
  const at = (alt, az = 240) => L.at({ sun: { azimuth: az, altitude: alt }, moon: { azimuth: 0, altitude: -40 }, moonRadius: 0.25 }, 100, 0);
  // AMS Glossary of Meteorology, "civil twilight": about 585-410 lux at sunset, 3.5-2 lux at the Sun's -6 degrees.
  assert.ok(at(0).horizontal > 410 && at(0).horizontal < 585, `sunset ${at(0).horizontal}`);
  assert.ok(at(-6).horizontal > 2 && at(-6).horizontal < 3.5, `civil dusk ${at(-6).horizontal}`);
  assert.ok(Math.abs(twilightTarget(-12) - 0.008) < 1e-9);
  // Exposure values at the shots' times (Sun 26, 7 and -6 degrees): incident metering, display units per cd/m2.
  const noon = at(26), pre = at(7), dusk = at(-6);
  assert.ok(noon.horizontal > 40000 && noon.horizontal < 80000, `noon ${noon.horizontal}`);
  assert.ok(Math.abs(noon.exposure - exposureFor(noon.horizontal)) < 1e-12 && noon.exposure < pre.exposure && pre.exposure < dusk.exposure);
  // The sky relative to its zenith against CIE standard clear sky type 12 (ISO 15469:2004): a = -1, b = -0.32, c = 10, d = -3, e = 0.45.
  const m = skyModel(atmosphere(60)), RAD = Math.PI / 180, Y = (c) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  const phi = (Z) => 1 - Math.exp(-0.32 / Math.cos(Z)), f = (x) => 1 + 10 * (Math.exp(-3 * x) - Math.exp(-1.5 * Math.PI)) + 0.45 * Math.cos(x) ** 2;
  for (const sunAlt of [26, 7]) {
    const s = [Math.cos(sunAlt * RAD), Math.sin(sunAlt * RAD), 0], zen = Y(m.radiance(0, [0, 1, 0], s));
    for (const [el, az, tol] of [[sunAlt, 5, 1.7], [sunAlt, 10, 1.7], [sunAlt, 20, 1.4], [sunAlt, 40, 1.3], [sunAlt, 90, 1.35], [45, 0, 1.3], [60, 180, 1.3]]) {
      const d = [Math.cos(el * RAD) * Math.cos(az * RAD), Math.sin(el * RAD), Math.cos(el * RAD) * Math.sin(az * RAD)];
      const chi = Math.acos(d[0] * s[0] + d[1] * s[1] + d[2] * s[2]);
      const model = Y(m.radiance(0, d, s)) / zen, cie = f(chi) * phi((90 - el) * RAD) / (f((90 - sunAlt) * RAD) * phi(0));
      assert.ok(model / cie < tol && cie / model < tol, `Sun ${sunAlt}, elevation ${el}, azimuth ${az}: model ${model.toFixed(2)}, CIE ${cie.toFixed(2)}`);
    }
  }
  // The view's metering: towards a low Sun it lowers the exposure (at most VIEW_LIMIT stops), away from it hardly at all.
  const dirs = (az) => { const out = []; for (let i = 0; i < 7; i++) for (let j = 0; j < 5; j++) { const a = (az - 30 + 10 * i) * RAD, e = (-12 + 7 * j) * RAD; out.push([Math.cos(e) * Math.sin(a), Math.sin(e), -Math.cos(e) * Math.cos(a)]); } return out; };
  const into = L.viewMeter(pre, dirs(240), 300), away = L.viewMeter(pre, dirs(60), 300);
  const stopsInto = Math.log2(pre.exposure / into.exposure), stopsAway = Math.log2(pre.exposure / away.exposure);
  assert.ok(stopsInto > 0.9 && stopsInto <= 2 + 1e-9, `towards the Sun: ${stopsInto.toFixed(2)} stops lower`);
  assert.ok(stopsAway < 0.6 && stopsAway < stopsInto - 0.5, `away from the Sun: ${stopsAway.toFixed(2)} stops lower`);
  assert.ok(viewExposure(1, 1e-6) === 1, "never raised above incident metering");
});
