// The world around the airport: water, roads, land cover and night lights, against the baked products
// and against coordinates known independently of them.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { parseTile, localFrame, bearingAndDistance } from "../web/world.js";
import { parseVectors, parseGrid, coverAt, classIndex, NLCD, cityLights, meshWindow, meshHeight, splitAlongMesh,
         roadLines, alongLine, nightLights, isParkway, hash2, coverTexels, waterMask, drawnTile, WATER_DEPTH } from "../web/surroundings.js";
import { waterMeshes } from "../web/layers/water.js";
import { triangulate, refine, triangleArea, ringArea } from "../web/triangulate.js";

const dir = new URL("../web/world/", import.meta.url);
const world = JSON.parse(readFileSync(new URL("world.json", dir), "utf8"));
const buf = (name) => { const b = readFileSync(new URL(name, dir)); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); };
const tile = parseTile(buf(readdirSync(dir).find((f) => f.endsWith(".simtile.bin"))));
const water = parseVectors(buf(world.water.file)), roads = parseVectors(buf(world.roads.file));
const cover = await parseGrid(buf(world.landcover.file));
const hpn = world.airports.find((a) => a.id === "HPN");
const win = meshWindow(tile, hpn);

// Independent reference points.
// FHWA National Bridge Inventory 2024 (NY24.txt), LAT_016 / LONG_017 of bridges that carry the road:
// (CT24.txt for Connecticut's structures). Each is matched against TIGER lines carrying any of the names given.
const NBI = [
  [["I- 684"], 41.10779, -73.71286, "NY 1052991, I-684 over the Byram River"],
  [["I- 684"], 41.09675, -73.71740, "CT 03512, I-684 southbound over Tamarack Swamp"],
  [["I- 287", "Cross Westchester Expy"], 41.03033, -73.74219, "NY 1044779, I-287 over the Mamaroneck River"],
  [["I- 95", "New England Thruway"], 40.96428, -73.73029, "NY 5514709, I-95 over the Mamaroneck River"],
  [["Merritt Pkwy", "State Hwy 15"], 41.05879, -73.67534, "CT 00691, Route 15 (the Merritt Parkway) over the Byram River"],
];
// FAA NASR (29 Oct 2026) runway 16 threshold, already in world.json: developed land, not water.
const RWY16 = hpn.runways.find((r) => r.id === "16/34").ends[0];

const pointInRing = (x, y, ring) => {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if ((yi > y) !== (yj > y) && x < xj + (y - yj) * (xi - xj) / (yi - yj)) inside = !inside;
  }
  return inside;
};
const ringsOf = (f) => f.parts.map(([start, n]) => Array.from({ length: n }, (_, k) => water.latLon(start + k).reverse()));   // [lon, lat]
const inWater = (lat, lon) => water.features.filter((f) => { const [outer, ...holes] = ringsOf(f); return pointInRing(lon, lat, outer) && !holes.some((h) => pointInRing(lon, lat, h)); });

test("a pilot over Kensico Reservoir and Rye Lake is over water, at the reservoirs' level", () => {
  // Wikipedia, "Kensico Reservoir", infobox: 41 05 10 N, 73 45 50 W, surface elevation 354 ft (108 m).
  const kensico = inWater(41.08611, -73.76389);
  assert.ok(kensico.some((f) => f.name === "Kensico Reservoir"), JSON.stringify(kensico.map((f) => f.name)));
  const k = water.features.find((f) => f.name === "Kensico Reservoir"), rye = water.features.find((f) => f.name === "Rye Lake");
  // The level from the hydro-flattened DEM agrees with the published 354 ft to a metre, for both arms.
  assert.ok(Math.abs(k.msl - 354 * 0.3048) < 1.0 && Math.abs(rye.msl - 354 * 0.3048) < 1.0, `${k.msl} ${rye.msl}`);
  assert.equal(inWater(RWY16.lat, RWY16.lon).length, 0, "the runway is not in the water");
  assert.ok(water.features.some((f) => f.name === "Long Island Sound" && Math.abs(f.msl) < 0.5), "the Sound at sea level");
});

test("every water body triangulates to its own area, and refined triangles follow the curved Earth", () => {
  let worst = 0;
  for (const f of water.features) {
    const rings = ringsOf(f).map((r) => r.map(([lon, lat]) => [(lon + 73.7) * 84000, (lat - 41) * 111000]));
    const want = rings.reduce((s, r) => s + ringArea(r), 0);
    const tri = refine(triangulate(rings), 1000);
    worst = Math.max(worst, Math.abs(triangleArea(tri) - want) / want);
    for (let t = 0; t < tri.triangles.length; t += 3) {
      const [a, b, c] = [0, 1, 2].map((q) => tri.points[tri.triangles[t + q]]);
      const longest = Math.max(Math.hypot(a[0] - b[0], a[1] - b[1]), Math.hypot(b[0] - c[0], b[1] - c[1]), Math.hypot(c[0] - a[0], c[1] - a[1]));
      assert.ok(longest <= 1000.001, `${f.name} has a ${longest} m edge`);
    }
  }
  assert.ok(worst < 1e-6, `area off by ${worst}`);
});

test("the water is drawn where NHD puts it, at its level, and the lake bed under it is lowered out of sight", () => {
  const frame = localFrame(RWY16.lat, RWY16.lon, tile.ground(RWY16.lat, RWY16.lon).height);
  const meshes = waterMeshes(water, frame);
  assert.equal(meshes.length, water.features.length);
  const k = meshes.find((m) => m.name === "Kensico Reservoir");
  assert.ok(k.triangles.length / 3 > 100);
  // Every vertex sits at the reservoir's level above the ellipsoid: its height in the scene frame matches.
  for (let v = 0; v < k.positions.length; v += 3 * 7) {
    const [x, y, z] = [k.positions[v], k.positions[v + 1], k.positions[v + 2]];
    const [lat, lon] = frame.toGeodetic(-z, x);                   // scene x east, y up, z south
    const h = k.height + frame.toNed(lat, lon, k.height)[2] + y;   // down of the level there, minus the vertex's up
    assert.ok(Math.abs(h - k.height) < 0.05, `vertex at ${h} m, level ${k.height} m`);
  }
  const mask = waterMask(tile, water), drawn = drawnTile(tile, water);
  const node = (lat, lon) => [Math.round((lat - tile.south) / tile.step), Math.round((lon - tile.west) / tile.step)];
  const [ki, kj] = node(41.08611, -73.76389), [ri, rj] = node(RWY16.lat, RWY16.lon);
  assert.equal(water.features[mask[ki * tile.cols + kj] - 1].name, "Kensico Reservoir");
  assert.equal(mask[ri * tile.cols + rj], 0);
  assert.ok(Math.abs(drawn.height(ki, kj) - (water.features.find((f) => f.name === "Kensico Reservoir").height - WATER_DEPTH)) < 1e-4);
  assert.ok(Math.abs(drawn.height(ri, rj) - tile.height(ri, rj)) < 1e-4, "dry land keeps its height (to float32)");
  const wet = mask.reduce((s, m) => s + (m ? 1 : 0), 0) / mask.length;
  assert.ok(wet > 0.05 && wet < 0.15, `${wet} of nodes under NHD water`);
});

test("triangulation handles holes and concave rings", () => {
  const square = [[0, 0], [10, 0], [10, 10], [0, 10]], hole = [[3, 3], [3, 7], [7, 7], [7, 3]];
  const t = triangulate([square, hole]);
  assert.ok(Math.abs(triangleArea(t) - 84) < 1e-9);
  const comb = [[0, 0], [10, 0], [10, 10], [8, 10], [8, 2], [6, 2], [6, 10], [4, 10], [4, 2], [2, 2], [2, 10], [0, 10]];
  assert.ok(Math.abs(triangleArea(triangulate([comb])) - ringArea(comb)) < 1e-9);
  assert.ok(Math.abs(triangleArea(refine(triangulate([comb]), 1.5)) - ringArea(comb)) < 1e-9);
});

test("the land under the airport, the reservoir and the woods is what NLCD says it is", () => {
  assert.equal(coverAt(cover, 41.08611, -73.76389).name, "Open Water");
  assert.match(coverAt(cover, RWY16.lat, RWY16.lon).name, /^Developed/);
  // The histogram of a suburban county: developed and forest dominate, there is water, and no ice.
  const total = cover.values.length, count = (codes) => cover.values.reduce((s, v) => s + (codes.includes(v) ? 1 : 0), 0);
  const developed = count([21, 22, 23, 24]) / total, forest = count([41, 42, 43, 90]) / total, open = count([11]) / total;
  assert.ok(developed > 0.4 && developed < 0.75, `developed ${developed}`);
  assert.ok(forest > 0.15 && forest < 0.5, `forest ${forest}`);
  assert.ok(open > 0.03 && open < 0.2, `water ${open}`);
  assert.equal(count([12]), 0);
  assert.equal(classIndex(250), 255, "no data is not a class");
  // The shader's texture: albedo and impervious fraction per node, high-intensity developed land the most built up.
  const texels = coverTexels(cover), k = cover.values.indexOf(24);
  assert.equal(texels.length, 4 * total);
  assert.deepEqual([...texels.subarray(4 * k, 4 * k + 4)], [148, 145, 140, 230]);
  assert.equal(NLCD.length, 16);
});

test("roads lie on the terrain as drawn: every piece stays within one mesh triangle", () => {
  // At nodes, the drawn surface is the tile's own height; inside cells it is linear on each half.
  for (const [i, j] of [[win.i0 + 5, win.j0 + 7], [8, 12], [400, 640], [win.i0 - 3, win.j0 + 9]]) {
    const coarseNode = i % 4 === 0 && j % 4 === 0;
    if (coarseNode || (i >= win.i0 && j >= win.j0)) assert.ok(Math.abs(meshHeight(tile, win, i, j) - tile.height(i, j)) < 1e-9, `${i} ${j}`);
  }
  const lines = roadLines(roads, tile, win);
  let pieces = 0;
  for (const { points } of lines) for (let k = 1; k < points.length; k++) {
    const [i0, j0, h0] = points[k - 1], [i1, j1, h1] = points[k];
    if (i0 === i1 && j0 === j1) continue;                 // the step where a line passes onto the fine mesh
    for (const t of [0.25, 0.5, 0.75]) {
      const h = meshHeight(tile, win, i0 + (i1 - i0) * t, j0 + (j1 - j0) * t);
      assert.ok(Math.abs(h - (h0 + (h1 - h0) * t)) < 1e-6, `off the mesh by ${h - (h0 + (h1 - h0) * t)} m`);
    }
    pieces++;
  }
  assert.ok(pieces > 1000);
  // A straight run across the coarse mesh is cut only where it crosses coarse edges.
  const cut = splitAlongMesh([[2, 2], [2, 30]], win);
  assert.deepEqual(cut.map(([, j]) => j), [2, 4, 6, 8, 10, 12, 14, 16, 18, 20, 22, 24, 26, 28, 30].filter((j) => j % 4 === 0 || j === 2 || j === 30 || (j + 2) % 4 === 0));
});

test("a pilot following I-684, I-287, I-95 and the Merritt finds them where the bridges that carry them are", () => {
  for (const [names, lat, lon, what] of NBI) {
    // Distance from the bridge to the nearest segment of a primary road of that name.
    const frame = localFrame(lat, lon, 0);
    let best = Infinity;
    for (const f of roads.features.filter((g) => names.includes(g.name) && g.mtfcc === "S1100")) for (const [s, n] of f.parts) {
      const xy = Array.from({ length: n }, (_, k) => frame.toNed(...roads.latLon(s + k), 0));
      for (let k = 1; k < xy.length; k++) {
        const [ax, ay] = xy[k - 1], [bx, by] = xy[k], dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy;
        const t = L ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / L)) : 0;
        best = Math.min(best, Math.hypot(ax + t * dx, ay + t * dy));
      }
    }
    // NBI positions are to the second of arc (31 m north, 23 m east) and mark a point on the structure.
    assert.ok(best < 30, `${names[0]} is ${best.toFixed(0)} m from NBI structure ${what}`);
  }
  // The I-684 a pilot sees west of the field runs roughly north-south.
  const i684 = roads.features.filter((f) => f.name === "I- 684").flatMap((f) => f.parts.map(([s, n]) => [roads.latLon(s), roads.latLon(s + n - 1)]));
  const { bearing } = bearingAndDistance(...i684[0][0], ...i684[0][1]);
  assert.ok(Math.min(bearing % 180, 180 - (bearing % 180)) < 45, `I-684 runs at ${bearing}`);
  for (const name of ["Hutchinson River Pkwy", "Merritt Pkwy", "Cross Westchester Expy"]) assert.ok(roads.features.some((f) => f.name === name && f.mtfcc === "S1100"), name);
});

test("night lights: on after civil twilight, along lit roads and over built-up land, the same every time", () => {
  assert.equal(cityLights(-3), 0);
  assert.equal(cityLights(-9), 1);
  assert.ok(Math.abs(cityLights(-6) - 0.5) < 1e-12);
  assert.ok(isParkway("Hutchinson River Pkwy") && isParkway("Merritt Pkwy") && !isParkway("I- 684"));
  const lines = roadLines(roads, tile, win);
  const a = nightLights(lines, cover, 30.9, 23.3), b = nightLights(lines, cover, 30.9, 23.3);
  assert.deepEqual(a, b);
  const road = a.filter((l) => l.kind === "road"), town = a.filter((l) => l.kind === "town");
  assert.ok(road.length > 2000 && road.length < 20000, `${road.length} road lights`);
  assert.ok(town.length > 5000 && town.length < 60000, `${town.length} town lights`);
  // Town lights stand on developed land only, and more densely where it is more built up.
  const density = (code) => {
    const nodes = cover.values.reduce((s, v) => s + (v === code ? 1 : 0), 0);
    return town.filter((l) => cover.values[Math.round(l.i) * cover.cols + Math.round(l.j)] === code).length / nodes;
  };
  assert.ok(density(24) > density(23) && density(23) > density(22) && density(22) > density(21));
  assert.equal(town.filter((l) => !NLCD[classIndex(cover.values[Math.round(l.i) * cover.cols + Math.round(l.j)])]?.impervious).length, 0);
  // Spacing along a line is as asked.
  const along = alongLine([[0, 0], [1000, 0]], 110);
  assert.equal(along.length, 9);
  assert.ok(Math.abs(along[1][0] - along[0][0] - 110) < 1e-9);
  assert.ok(hash2(3, 4) >= 0 && hash2(3, 4) < 1 && hash2(3, 4) !== hash2(4, 3));
});
