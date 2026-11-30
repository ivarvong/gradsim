// The continental world: tile addressing, projections, level of detail, culling, the streaming scheduler, the frame
// chooser, night-light photometry, horizon dip and depth precision. Pure modules, node only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { bounds, tileAt, size, inAncestor, distortion, children, parent, metresPerDegree } from "../web/world/tiles.js";
import { ecef, geodetic, select, tileBounds, levelRange, texelMetres, horizonCullingPoint, occluded, frustumPlanes, sphereInFrustum, horizonDip, depthResolution, enu } from "../web/world/lod.js";
import { createScheduler, createByteCache, createLayerPool } from "../web/world/stream.js";
import { createFrameChooser, sceneToEcef, localAxes, modelHorizon, aerialRange, SWITCH } from "../web/world/frame.js";
import { localFrame } from "../web/world.js";
import { NIGHT_LUMINANCE_PER_RADIANCE, bandEfficacy, planck } from "../web/world/nightlights.js";
import { nightRadiance, decodeHeight, geoidHeight } from "../web/world/conus.js";
import { nodePositions } from "../web/layers/globe.js";
import { skyModel, atmosphere, SOLAR_ILLUMINANCE, airDensity } from "../web/gfx/atmosphere.js";

const RAD = Math.PI / 180;

test("tiles: level 0 is two hemispheres, children tile their parent, addressing round-trips", () => {
  assert.deepEqual(bounds(0, 0, 0), { south: -90, west: -180, north: 90, east: 0 });
  assert.deepEqual(bounds(0, 1, 0), { south: -90, west: 0, north: 90, east: 180 });
  for (const [z, x, y] of [[7, 39, 24], [5, 9, 8], [10, 300, 230]]) {
    const b = bounds(z, x, y), kids = children(z, x, y).map(([cz, cx, cy]) => bounds(cz, cx, cy));
    assert.equal(Math.min(...kids.map((k) => k.west)), b.west); assert.equal(Math.max(...kids.map((k) => k.east)), b.east);
    assert.equal(Math.min(...kids.map((k) => k.south)), b.south); assert.equal(Math.max(...kids.map((k) => k.north)), b.north);
    assert.deepEqual(parent(...children(z, x, y)[3]), [z, x, y]);
    const c = tileAt(z, (b.south + b.north) / 2, (b.west + b.east) / 2);
    assert.deepEqual(c, [z, x, y]);
  }
  // Beale AFB lies in level-7 tile (7, 41, 36): 121.44 W is 58.56 degrees east of 180 W = 41.6 tiles of 1.40625.
  assert.deepEqual(tileAt(7, 39.136, -121.437), [7, 41, 36]);
  const w = inAncestor(9, 165, 145, 7);
  assert.deepEqual([w.x, w.y, w.s], [41, 36, 0.25]);
  assert.equal(w.ox, 0.25); assert.equal(w.oy, 0.25);
});

test("tiles: distortion of a geographic tile at CONUS latitudes (the scheme's justification)", () => {
  const at = (lat) => distortion(lat);
  // East-west over north-south size of a tile: 0.91 at the southern tip of Florida (24.5 N), 0.66 at the 49th parallel.
  assert.ok(Math.abs(at(24.5).aspect - 0.912) < 0.005, at(24.5).aspect);
  assert.ok(Math.abs(at(49.4).aspect - 0.653) < 0.005, at(49.4).aspect);
  // So the level of detail, chosen by the longer (north-south) side, spends at most 1 / 0.653 = 1.53 times the needed
  // texels east-west, at 49 N; the area per tile varies over CONUS by 0.912 / 0.653 = 1.40.
  assert.ok(1 / at(49.4).aspect < 1.54);
  assert.ok(at(24.5).area / at(49.4).area < 1.41);
  const m = metresPerDegree(40);
  assert.ok(Math.abs(m.north - 111035) < 30 && Math.abs(m.east - 85395) < 30, JSON.stringify(m));
});

test("projections: geodetic <-> ECEF round-trips to under a millimetre from the ground to 600 km", () => {
  for (const [lat, lon, h] of [[39.136, -121.437, 0], [24.5, -81.8, 25908], [49.4, -95.1, 600000], [41.07, -73.71, -30], [0, 0, 0], [-33, 151, 1000]]) {
    const g = geodetic(ecef(lat, lon, h));
    assert.ok(Math.abs(g.lat - lat) < 1e-9 && Math.abs(g.lon - lon) < 1e-9 && Math.abs(g.h - h) < 1e-3, JSON.stringify(g));
  }
  // The scene frame (world.js localFrame) and its ECEF map agree: a point 5 km east, 1 km up.
  const fr = localFrame(39.136, -121.437, 30);
  const p = sceneToEcef(fr, [5000, 1000, 0]), q = ecef(...(() => { const [la, lo] = fr.toGeodetic(0, 5000); return [la, lo]; })(), 0);
  assert.ok(Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) < 1100, "same place");
});

test("node positions: relative to the node centre, the eye-relative positions are exact to under a centimetre", () => {
  // Double precision reference against the float32 offsets the vertex shader adds to its centre.
  const { positions, centre } = nodePositions(7, 41, 36);
  const b = bounds(7, 41, 36);
  let worst = 0;
  for (const [r, q] of [[0, 0], [16, 16], [32, 32], [5, 27]]) {
    const exact = ecef(b.north - size(7) * r / 32, b.west + size(7) * q / 32, 0), o = 4 * (r * 33 + q);
    worst = Math.max(worst, Math.hypot(centre[0] + positions[o] - exact[0], centre[1] + positions[o + 1] - exact[1], centre[2] + positions[o + 2] - exact[2]));
  }
  assert.ok(worst < 0.01, "float32 offsets of a 156 km node: " + worst + " m");
});

// A flat-ish bound function for selection tests: every tile from -100 to 3000 m.
const bound = (() => { const m = new Map(); return (z, x, y) => { const k = `${z}/${x}/${y}`; if (!m.has(k)) m.set(k, tileBounds(z, x, y, -100, 3000)); return m.get(k); }; })();
const camera = (lat, lon, h, bearing, elevation) => {
  const eye = ecef(lat, lon, h), { north, east, up } = enu(lat, lon), b = bearing * RAD, e = elevation * RAD;
  const fwd = [0, 1, 2].map((i) => Math.cos(e) * (Math.cos(b) * north[i] + Math.sin(b) * east[i]) + Math.sin(e) * up[i]);
  const right = [0, 1, 2].map((i) => Math.cos(b) * east[i] - Math.sin(b) * north[i]);
  const upv = [fwd[1] * right[2] - fwd[2] * right[1], fwd[2] * right[0] - fwd[0] * right[2], fwd[0] * right[1] - fwd[1] * right[0]].map((v) => -v);
  return { eye, axes: { right, up: upv, fwd } };
};
const view = (fovDeg, w = 1280, h = 800) => { const t = Math.tan(fovDeg * RAD / 2), a = w / h; return { tan: [-t * a, t * a, -t, t], K: h / 2 / t }; };

test("level of detail: screen-space error, the same for the field of view; a 2-degree telephoto reaches 30 times farther", () => {
  // R(z) = texel(z) K / tau: level 7's 651 m texels at 1 px a texel, K for an 800-px-high 60-degree view (693 px/rad).
  const wide = view(60), tele = view(2);
  assert.ok(Math.abs(texelMetres(7) - 651.2) < 1, texelMetres(7));
  assert.ok(Math.abs(levelRange(7, wide.K, 1) - 651.2 * 692.8) / (651.2 * 692.8) < 1e-3);
  assert.ok(Math.abs(levelRange(7, tele.K, 1) / levelRange(7, wide.K, 1) - Math.tan(30 * RAD) / Math.tan(1 * RAD)) < 1e-6);
  const all = () => true;
  const c = camera(39.136, -121.437, 25908, 60, -4.9);
  const sw = select({ eye: c.eye, planes: frustumPlanes(c.axes, wide.tan), K: wide.K, tau: 1, maxLevel: 12, bound, ready: all });
  const st = select({ eye: c.eye, planes: frustumPlanes(c.axes, tele.tan), K: tele.K, tau: 1, maxLevel: 12, bound, ready: all });
  const deepest = (s) => Math.max(...s.draw.map((d) => d.z));
  // The telephoto at the horizon (570 km out) draws finer levels than the wide view does there, and few tiles.
  const farLevel = (s) => Math.max(...s.draw.filter((d) => d.distance > 300000).map((d) => d.z));
  assert.ok(farLevel(st) >= farLevel(sw) + 4, `telephoto ${farLevel(st)} wide ${farLevel(sw)}`);
  // Unbounded by data (every level to 12 "in"), the telephoto's strip from 250 km to the horizon needs about a thousand
  // tiles at 1 px a texel; the globe's node cap (layers/globe.js GLOBE_TIERS) coarsens tau until the selection fits.
  assert.ok(st.draw.length < 1600 && sw.draw.length < 600, `${st.draw.length} ${sw.draw.length}`);
  // Every drawn tile is fine enough: its texel spans at most tau pixels at its distance, or it is at the deepest level.
  for (const d of sw.draw) assert.ok(d.z === 12 || d.distance >= d.range * 0.999, JSON.stringify(d));
  assert.ok(deepest(sw) >= 9);
});

test("level of detail: neighbours never differ by more than one level (no cracks for the morph to bridge)", () => {
  const wide = view(70), all = () => true;
  for (const [lat, lon, h, el] of [[39.1, -121.4, 300, -2], [40.2, -74.6, 24384, -10], [38.5, -98, 25908, -89], [45, -110, 3000, -20]]) {
    const c = camera(lat, lon, h, 30, el);
    const s = select({ eye: c.eye, planes: frustumPlanes(c.axes, wide.tan), K: wide.K, tau: 1.5, maxLevel: 11, bound, ready: all });
    const tiles = s.draw.map((d) => ({ ...d, b: bounds(d.z, d.x, d.y) }));
    for (const a of tiles) for (const b of tiles) {
      if (b.z <= a.z + 1) continue;
      const touch = a.b.west <= b.b.east && b.b.west <= a.b.east && a.b.south <= b.b.north && b.b.south <= a.b.north;
      assert.ok(!touch, `levels ${a.z} and ${b.z} touch at ${lat},${lon}`);
    }
  }
});

test("level of detail: what is not in yet is drawn coarse and fetched first, most needed first", () => {
  const wide = view(60);
  const c = camera(39.136, -121.437, 1000, 330, -5);
  const ready = (z) => z <= 5;           // only levels 0-5 have arrived
  const s = select({ eye: c.eye, planes: frustumPlanes(c.axes, wide.tan), K: wide.K, tau: 1, maxLevel: 10, bound, ready });
  assert.ok(s.draw.length > 0 && s.draw.every((d) => d.z <= 5), "nothing finer than what is in");
  assert.ok(s.want.length > 0 && s.want.every((w) => w.z === 6));
  for (let k = 1; k < s.want.length; k++) assert.ok(s.want[k - 1].need >= s.want[k].need);
  // The tile under the eye is the most needed.
  assert.deepEqual([s.want[0].x, s.want[0].y], tileAt(6, 39.136, -121.437).slice(1));
});

test("level of detail: a child out of view neither holds up its parent's refinement nor is fetched", () => {
  // The stall this fixes: from altitude, low over the horizon, a node's children straddle the frustum; the ones outside
  // it were never wanted (culled) yet were required before the parent could refine, so the view stayed coarse.
  const wide = view(60);
  const c = camera(39.2, -104, 24384, 280, -7);
  const planes = frustumPlanes(c.axes, wide.tan);
  const seen = (z, x, y) => { const b = bound(z, x, y); return sphereInFrustum(planes, c.eye, b.center, b.radius) && !occluded(c.eye, b.cull); };
  const all = select({ eye: c.eye, planes, K: wide.K, tau: 1, maxLevel: 9, bound, ready: () => true });
  const visibleOnly = select({ eye: c.eye, planes, K: wide.K, tau: 1, maxLevel: 9, bound, ready: seen });
  assert.equal(visibleOnly.want.length, 0);
  assert.deepEqual(visibleOnly.draw.map((d) => [d.z, d.x, d.y]), all.draw.map((d) => [d.z, d.x, d.y]));
  assert.ok(Math.max(...all.draw.map((d) => d.z)) === 9);
});

test("horizon culling: from 85,000 ft the far side of the continent is culled, the horizon is not", () => {
  const eye = ecef(39.136, -121.437, 25908);
  const b1 = tileBounds(7, 41, 36, -100, 3000);                 // under the eye
  assert.ok(!occluded(eye, b1.cull));
  const far = tileBounds(7, 120, 35, -100, 3000);               // 40 degrees east: beyond the 570 km horizon
  assert.ok(occluded(eye, far.cull));
  // A tile 500 km out (inside the 575 km horizon) stays.
  const [z, x, y] = tileAt(7, 39.136, -121.437 + 500000 / 86500);
  assert.ok(!occluded(eye, tileBounds(z, x, y, -100, 3000).cull));
  // Mountains past the sea horizon are not culled while their tops can show: Mt Whitney (4.4 km) from 10 km up, 550 km away.
  const eye2 = ecef(36.58 + 550000 / 111000, -118.29, 10000), [z2, x2, y2] = tileAt(7, 36.58, -118.29);
  assert.ok(!occluded(eye2, tileBounds(z2, x2, y2, 0, 4400).cull));
});

test("scheduler: a Mach 3.2 track gets the tile under and ahead of it first, within the cap and the upload budget", async () => {
  let clock = 0;
  const s = createScheduler({ maxInFlight: 3, uploadMs: 2, maxUploads: 8, clock: () => clock });
  const started = [], uploaded = [];
  const job = (id) => ({ load: async () => { started.push(id); return { id }; }, upload: () => { clock += 1.5; uploaded.push(id); return true; }, drop: () => {} });
  // Priorities as the globe gives them: the view's missing tiles by need, the predicted track's lower.
  s.want("under", 1e6 + 5000, job("under")); s.want("ahead-4s", 1e3 / 4 + 50, job("ahead-4s")); s.want("side", 1e6 + 10, job("side"));
  s.want("ahead-15s", 1e3 / 15 + 50, job("ahead-15s")); s.want("roots", 1e12, job("roots"));
  s.pump();
  assert.deepEqual(started.length, 0, "loads start in a microtask");
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(started, ["roots", "under", "side"]);                  // highest first, three in flight
  for (const id of ["under", "ahead-4s", "side", "ahead-15s", "roots"]) s.want(id, { under: 1e6 + 5000, "ahead-4s": 300, side: 1e6 + 10, "ahead-15s": 116, roots: 1e12 }[id], job(id));
  s.pump();
  // Upload budget: 2 ms, each upload 1.5 ms: two this frame (the first always, the second starts under budget).
  assert.deepEqual(uploaded, ["roots", "under"]);
  assert.ok(s.stats().worstUploadMs >= 1.5);
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(started.slice(3), ["ahead-4s", "ahead-15s"]);
});

test("scheduler: what is no longer wanted is cancelled (its fetch aborted, its decoded data dropped)", async () => {
  const s = createScheduler({ maxInFlight: 2, staleFrames: 2, maxUploads: 0, clock: () => 0 });
  let aborted = 0, dropped = 0, resolveSlow;
  const slow = { load: (signal) => new Promise((res, rej) => { resolveSlow = res; signal?.addEventListener("abort", () => { aborted++; const e = new Error("aborted"); e.name = "AbortError"; rej(e); }); }), upload: () => true, drop: () => dropped++ };
  const fast = { load: async () => ({}), upload: () => true, drop: () => dropped++ };
  s.want("slow", 10, slow); s.want("fast", 5, fast); s.pump();
  await new Promise((r) => setTimeout(r, 0));
  // Neither is wanted again: after staleFrames + 1 pumps both are gone.
  for (let k = 0; k < 4; k++) s.pump();
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(aborted, 1); assert.ok(dropped >= 1);
  assert.equal(s.stats().inFlight, 0); assert.ok(s.idle());
});

test("caches: the CPU byte cache and the GPU layer pools are bounded", async () => {
  const c = createByteCache(1000);
  for (let k = 0; k < 10; k++) await c.get("p" + k, async () => new ArrayBuffer(300));
  assert.ok(c.bytes() <= 1000 && c.count() <= 4, `${c.bytes()} ${c.count()}`);
  const pool = createLayerPool(3);
  pool.tick(); ["a", "b", "c"].forEach((k) => pool.alloc(k));
  pool.tick(); pool.touch("a"); pool.touch("c");
  assert.equal(pool.alloc("d"), pool.get("d"));
  assert.ok(!pool.has("b") && pool.has("a") && pool.has("c"), "least recently touched goes");
  // Never one touched this frame.
  pool.touch("a"); pool.touch("c"); pool.touch("d");
  assert.equal(pool.alloc("e"), null);
});

test("frame chooser: the region's frame near it, a floating frame far away, re-anchored every 30 km", () => {
  const fr = localFrame(41.0756, -73.7133, 100);
  const ch = createFrameChooser(fr);
  assert.ok(ch.choose(ecef(41.2, -73.9, 3000)).region);
  const far = ch.choose(ecef(39.136, -121.437, 25908));
  assert.ok(!far.region && far.changed && Math.abs(far.frame.lat - 39.136) < 1e-6);
  const near = ch.choose(ecef(39.136, -121.437 + 20000 / 86500, 25908));
  assert.ok(!near.changed && near.frame === far.frame);
  const moved = ch.choose(ecef(39.136, -121.437 + 40000 / 86500, 25908));
  assert.ok(moved.changed && moved.frame !== far.frame);
  // The eye's axes in the region frame 140 km away tilt by 1.26 degrees (140 km / 6371 km).
  const ax = localAxes(fr, 41.0756 + 140000 / 111000, -73.7133);
  assert.ok(Math.abs(Math.acos(ax[1][1]) / RAD - 1.26) < 0.02, Math.acos(ax[1][1]) / RAD);
  assert.equal(SWITCH, 150000);
});

test("aerial perspective reaches 600 km and more from altitude, and keeps its range at the ground", () => {
  assert.equal(aerialRange(300, 90000), 90000);
  assert.equal(aerialRange(2500, 90000), 90000);
  assert.ok(aerialRange(25908, 90000) > 800000, aerialRange(25908, 90000));
  // The sky's rows are centred on the model's horizon: 4.97 degrees down at 24 km.
  assert.ok(Math.abs(modelHorizon(24000) / RAD + 4.97) < 0.01, modelHorizon(24000) / RAD);
});

test("horizon dip against the formula with refraction k (Young 2006): 4.8 degrees from 85,000 ft with k = 0.13", () => {
  // Geometric: acos(R / (R + h)); with terrestrial refraction the Earth's radius is R / (1 - k).
  assert.ok(Math.abs(horizonDip(25908, 0) - 5.163) < 0.005, horizonDip(25908, 0));
  assert.ok(Math.abs(horizonDip(25908, 0.13) - 4.816) < 0.005, horizonDip(25908, 0.13));
  assert.ok(Math.abs(horizonDip(352.8, 0.13) - 0.5624) < 0.0005);
});

test("depth: the near and far passes resolve centimetres to the horizon from 85,000 ft (24-bit)", () => {
  // Far pass from 87 km: 0.24 m at 600 km. The near pass, near plane moved to 9 km at 85,000 ft: 2 cm at 50 km.
  assert.ok(depthResolution(600000, 87300) < 0.3, depthResolution(600000, 87300));
  assert.ok(depthResolution(50000, 8900) < 0.02, depthResolution(50000, 8900));
  // A single frustum from 1 m to 900 km would resolve 48 km at 900 km and 150 m at 50 km.
  assert.ok(depthResolution(900000, 1) > 40000 && depthResolution(50000, 1) > 140);
});

test("night lights: VIIRS DNB radiance to luminance (illuminant A in a 505-890 nm band)", () => {
  const k = NIGHT_LUMINANCE_PER_RADIANCE;
  assert.ok(k > 1.0e-3 && k < 1.3e-3, k);
  // Hotter sources put more of their band radiance where the eye sees: a 4000 K source 1.6 times illuminant A.
  assert.ok(bandEfficacy((nm) => planck(nm, 4000)) / bandEfficacy((nm) => planck(nm, 2856)) > 1.5);
  // The tile code round-trips the colour map's range.
  assert.equal(nightRadiance(255), 38.2);
  assert.ok(Math.abs(nightRadiance(254) - 38.2) < 1e-9 && Math.abs(nightRadiance(0)) < 1e-12);
  assert.equal(decodeHeight(0, 15, 160), 0);              // v = 4000 = (0 + 1000) * 4
});

test("the sky from 24 km: the zenith darkens to under 3 % of sea level's, the limb stays bright (Hillaire LUTs with the 1976 stratosphere)", () => {
  // Analytic check: single Rayleigh scattering by the air above 24 km (optical depth 0.0973 at 550 nm at sea level,
  // Bodhaine et al. 1999, times the U.S. Standard Atmosphere 1976 pressure ratio 2.972 / 101.325) of the Sun 45 degrees up
  // into the zenith: 133.8 klx x 0.00285 x (3 / 16 pi)(1 + cos^2 45) = 34 cd/m2, plus the light from below (about 4).
  const m = skyModel(atmosphere()), sun = [Math.cos(45 * RAD), Math.sin(45 * RAD), 0];
  const Y = (L) => (0.2126 * L[0] + 0.7152 * L[1] + 0.0722 * L[2]) * SOLAR_ILLUMINANCE;
  const z24 = Y(m.radiance(24, [0, 1, 0], sun, 64)), z0 = Y(m.radiance(0, [0, 1, 0], sun, 64));
  assert.ok(z24 > 30 && z24 < 60, "zenith at 24 km " + z24);
  assert.ok(z24 / z0 < 0.03);
  const dip = Math.acos(6360 / 6384);
  const limb = Y(m.radiance(24, [Math.cos(-dip + 0.003), Math.sin(-dip + 0.003), 0], sun, 64));
  assert.ok(limb / z24 > 100, "limb " + limb);
  // The density follows the 1976 standard above 15.9 km: 0.0383 of sea level's at 24 km.
  assert.ok(Math.abs(airDensity(24) - 0.0383) < 0.001 && airDensity(10) === Math.exp(-10 / 8));
});

test("geoid grid: bilinear EGM2008 heights", () => {
  const grid = { south: 0, west: 0, step: 1, rows: 2, cols: 2, values: [0, 10, 20, 30] };
  assert.equal(geoidHeight(grid, 0.5, 0.5), 15);
});

test("the SR-71's ground anywhere: the coarse CONUS physics tile in the core's terrain chain (tile, else coarse, else level)", async () => {
  const { readFileSync } = await import("node:fs");
  const { loadCore } = await import("../web/sim-host.js");
  const here = (p) => new URL("../web/" + p, import.meta.url);
  const core = await loadCore(readFileSync(here("sim.wasm")));
  core.setTerrainTile(readFileSync(here("world/N40.95W073.85-1s-d04d1ec43d1b.simtile.bin")));
  const man = JSON.parse(readFileSync(here("world/conus/manifest.json")));
  core.setCoarseTile(readFileSync(here("world/conus/" + man.physics.file)));
  core.setTerrainOutside(0);
  core.setVehicle("sr71");
  // Ground heights (MSL) the core sees 1,000 m under a spawn: Denver's mile (the Capitol step, 1,609 m; the posting
  // averages), Salina (1,220 ft = 372 m), and level ground off the map.
  for (const [lat, lon, msl, tol] of [[39.74, -104.99, 1609, 40], [38.84, -97.61, 372, 25]]) {
    core.init({ lat, lon, heading: 0, spawn: { kind: "airborne", height: 1000, speed: 250 } });
    const s = core.snapshot();
    assert.ok(Math.abs(s.altitude_msl - 1000 - msl) < tol, `${lat},${lon}: ${s.altitude_msl - 1000}`);
  }
  core.init({ lat: 30, lon: -60, heading: 0, spawn: { kind: "airborne", height: 1000, speed: 250 } });
  assert.equal(core.snapshot().altitude, 1000);
});
