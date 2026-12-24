// The world around the airport: water, roads, land cover and night lights, against the baked products
// and against coordinates known independently of them.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { parseTile, localFrame, bearingAndDistance } from "../web/world.js";
import { parseVectors, parseGrid, coverAt, classIndex, NLCD } from "../web/surroundings.js";
import { triangulate, refine, triangleArea, ringArea } from "../web/triangulate.js";

const dir = new URL("../web/world/", import.meta.url);
const world = JSON.parse(readFileSync(new URL("world.json", dir), "utf8"));
const buf = (name) => { const b = readFileSync(new URL(name, dir)); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); };
const tile = parseTile(buf(readdirSync(dir).find((f) => f.endsWith(".simtile.bin"))));
const water = parseVectors(buf(world.water.file)), roads = parseVectors(buf(world.roads.file));
const cover = await parseGrid(buf(world.landcover.file));
const hpn = world.airports.find((a) => a.id === "HPN");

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
  assert.equal(NLCD.length, 16);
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

