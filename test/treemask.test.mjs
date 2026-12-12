// Trees out of water, pavement and buildings (bake/treemask.py): the "after" counts of world.json's treemask block,
// recomputed here from the shipped files with the page's own parsers and placement (layers/objects.js deriveTrees), by
// geometry written independently of the bake's (ray-cast point in polygon, a scanline fill at sub-cell centres).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { parseObjects, parseVectors, ROAD_CLASSES } from "../web/surroundings.js";
import { parseCanopy, deriveTrees, allometry, openShare } from "../web/layers/objects.js";
import { parseBuildings } from "../web/layers/buildings.js";
import { shellNodes, SHELL_STEP } from "../web/gfx/canopy.js";

const dir = new URL("../web/world/", import.meta.url);
const manifest = JSON.parse(readFileSync(new URL("world.json", dir), "utf8"));
const buf = (name) => { const b = readFileSync(new URL(name, dir)); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); };
const T = manifest.treemask;
const CLASSES = ["water", "pavement", "footprint", "road", "street"];

const canopy = await parseCanopy(buf(manifest.canopy.file));
const objects = parseObjects(buf(manifest.objects.file));
const G = canopy.header, SUB = 4, S = G.cell_m / SUB;
const mLat = G.cell_m / G.dlat, mLon = G.cell_m / G.dlon;
const X = (lon) => (lon - G.bounds.west) * mLon, Y = (lat) => (lat - G.bounds.south) * mLat;

// ---- The masks as the scene draws them: polygons (rings under the even-odd rule) and ribbons (centreline, half width).
const polys = { water: [], pavement: [], footprint: [] }, ribbons = { road: [], street: [] };
{
  const water = parseVectors(buf(manifest.water.file));
  for (const f of water.features) polys.water.push(f.parts.map(([s, n]) => Array.from({ length: n }, (_, k) => { const [la, lo] = water.latLon(s + k); return [X(lo), Y(la)]; })));
  const ap = JSON.parse(readFileSync(new URL(manifest.airport_surfaces.file, dir), "utf8"));
  const ring = (flat) => Array.from({ length: flat.length / 2 }, (_, k) => [X(ap.origin.lon + flat[2 * k] * ap.unit_deg), Y(ap.origin.lat + flat[2 * k + 1] * ap.unit_deg)]);
  for (const p of ap.pavements) polys.pavement.push(p.rings.map(ring));
  for (const b of ap.buildings ?? []) polys.footprint.push(b.rings.map(ring));
  const B = await parseBuildings(buf(manifest.buildings.file));
  for (const r of B.rects) {
    const cx = X(r.lon), cy = Y(r.lat), ca = Math.cos(r.angle), sa = Math.sin(r.angle), L = r.length / 2, W = r.width / 2;
    polys.footprint.push([[[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([u, v]) => [cx + u * L * ca - v * W * sa, cy + u * L * sa + v * W * ca])]);
  }
  for (const p of B.polygons) polys.footprint.push([p.ring.map(([la, lo]) => [X(lo), Y(la)])]);
  for (const b of objects.buildings) polys.footprint.push([b.ring.map(([la, lo]) => [X(lo), Y(la)])]);
  const lines = (entry, half) => {
    const v = parseVectors(buf(entry.file)), out = [];
    for (const f of v.features) {
      const w = half(f);
      if (w === null) continue;
      for (const [s, n] of f.parts) out.push({ w, pts: Array.from({ length: n }, (_, k) => { const [la, lo] = v.latLon(s + k); return [X(lo), Y(la)]; }) });
    }
    return out;
  };
  ribbons.road = lines(manifest.roads, (f) => (ROAD_CLASSES[f.mtfcc] ? ROAD_CLASSES[f.mtfcc].width / 2 : null));
  ribbons.street = lines(manifest.streets, () => T.street_half_width_m);
}

const inRings = (rings, x, y) => {
  let hit = false;
  for (const r of rings) for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const [xi, yi] = r[i], [xj, yj] = r[j];
    if ((yi > y) !== (yj > y) && x < xi + (y - yi) * (xj - xi) / (yj - yi)) hit = !hit;
  }
  return hit;
};
const segDist2 = (x, y, ax, ay, bx, by) => {
  const dx = bx - ax, dy = by - ay, l = dx * dx + dy * dy, t = l ? Math.min(1, Math.max(0, ((x - ax) * dx + (y - ay) * dy) / l)) : 0;
  return (x - ax - t * dx) ** 2 + (y - ay - t * dy) ** 2;
};
// A bucket grid over the tile: which shapes can hold a point.
const CELL = 120, NX = Math.ceil(G.cols * G.cell_m / CELL) + 1, NY = Math.ceil(G.rows * G.cell_m / CELL) + 1;
function index(boxes) {
  const cells = new Map();
  boxes.forEach(([x0, y0, x1, y1], id) => {
    for (let a = Math.max(0, Math.floor(y0 / CELL)); a <= Math.min(NY - 1, Math.floor(y1 / CELL)); a++)
      for (let b = Math.max(0, Math.floor(x0 / CELL)); b <= Math.min(NX - 1, Math.floor(x1 / CELL)); b++) {
        const k = a * NX + b; let l = cells.get(k); if (!l) cells.set(k, l = []); l.push(id);
      }
  });
  return (x, y) => cells.get(Math.floor(y / CELL) * NX + Math.floor(x / CELL));
}
const box = (pts, pad = 0) => { let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity; for (const [x, y] of pts) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); } return [x0 - pad, y0 - pad, x1 + pad, y1 + pad]; };
const within = {};
for (const k of Object.keys(polys)) {
  const boxes = polys[k].map((rings) => box(rings.flat())), at = index(boxes);
  within[k] = (x, y) => { const l = at(x, y); if (l) for (const id of l) { const b = boxes[id]; if (x >= b[0] && x <= b[2] && y >= b[1] && y <= b[3] && inRings(polys[k][id], x, y)) return true; } return false; };
}
for (const k of Object.keys(ribbons)) {
  const segs = [];
  for (const { w, pts } of ribbons[k]) for (let i = 0; i + 1 < pts.length; i++) segs.push([...pts[i], ...pts[i + 1], w]);
  const at = index(segs.map(([ax, ay, bx, by, w]) => box([[ax, ay], [bx, by]], w)));
  // Strictly inside the ribbon (its edge is the bake's too).
  within[k] = (x, y) => { const l = at(x, y); if (l) for (const id of l) { const s = segs[id]; if (segDist2(x, y, s[0], s[1], s[2], s[3]) < s[4] * s[4] * (1 - 1e-9)) return true; } return false; };
}

test("the tree mask's products are the ones world.json records", () => {
  assert.ok(T, "world.json has a treemask block");
  for (const kind of ["objects", "canopy"]) {
    assert.equal(manifest[kind].file, T.output[kind].file);
    assert.equal(createHash("sha256").update(readFileSync(new URL(manifest[kind].file, dir))).digest("hex"), T.output[kind].sha256);
  }
  assert.equal(G.format, 2); assert.ok(canopy.closed, "the canopy grid carries the sub-cell mask");
  assert.equal(objects.trees.count, T.lidar.trees_after);
  assert.equal(T.lidar.trees_before - T.lidar.removed, T.lidar.trees_after);
  // What was there before (the audit's trees in the lake, on the aprons and through roofs), so the zeros below mean something.
  assert.ok(T.lidar.inside_before.water > 1000 && T.lidar.inside_before.pavement > 50 && T.lidar.inside_before.footprint > 1000);
  assert.ok(T.derived.inside_before.water > 10000 && T.derived.inside_before.footprint > 100000);
});

test("no measured tree stands in water, on airport pavement, in a building or on a drawn road", () => {
  const n = { water: 0, pavement: 0, footprint: 0, road: 0 }, t = objects.trees;
  for (let k = 0; k < t.count; k++) { const x = X(t.lon[k]), y = Y(t.lat[k]); for (const c in n) if (within[c](x, y)) n[c]++; }
  assert.deepEqual(n, { water: 0, pavement: 0, footprint: 0, road: 0 });
  for (const c in n) assert.equal(T.lidar.inside_after[c], 0);
});

test("no derived tree the page can place stands in water, on pavement, in a building, on a road or a street", () => {
  const radiusAt = allometry(objects.trees.height, objects.trees.radius), w = manifest.objects.bounds;
  const keep = (la, lo) => !(la > w.south && la < w.north && lo > w.west && lo < w.east);
  const n = Object.fromEntries(CLASSES.map((c) => [c, 0]));
  let total = 0;
  for (let a = 0; a < G.rows; a += 50) {
    const t = deriveTrees(canopy, radiusAt, (fn) => { for (let i = a; i < Math.min(G.rows, a + 50); i++) for (let j = 0; j < G.cols; j++) fn(i, j); }, keep);
    total += t.lat.length;
    for (let k = 0; k < t.lat.length; k++) { const x = X(t.lon[k]), y = Y(t.lat[k]); for (const c of CLASSES) if (within[c](x, y)) n[c]++; }
  }
  assert.deepEqual(n, { water: 0, pavement: 0, footprint: 0, road: 0, street: 0 });
  // The bake counted the same trees (its numpy copy of the placement is this code's).
  assert.equal(total, T.derived.trees_after);
  assert.ok(total > 0.7 * T.derived.trees_before, `${total} of ${T.derived.trees_before} derived trees left`);
});

test("no open canopy sub-cell has its centre in water, on pavement, in a building, on a road or a street", () => {
  const rows = G.rows * SUB, cols = G.cols * SUB, flag = new Uint8Array(rows * cols);
  CLASSES.forEach((c, bit) => {
    if (polys[c]) for (const rings of polys[c]) {
      const [, y0, , y1] = box(rings.flat());
      for (let r = Math.max(0, Math.ceil(y0 / S - 0.5)); r <= Math.min(rows - 1, Math.floor(y1 / S - 0.5)); r++) {
        const y = (r + 0.5) * S, xs = [];
        for (const ring of rings) for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
          const [xi, yi] = ring[i], [xj, yj] = ring[j];
          if ((yi > y) !== (yj > y)) xs.push(xi + (y - yi) * (xj - xi) / (yj - yi));
        }
        xs.sort((p, q) => p - q);
        for (let q = 0; q + 1 < xs.length; q += 2) for (let col = Math.max(0, Math.ceil(xs[q] / S - 0.5)); col <= Math.min(cols - 1, Math.floor(xs[q + 1] / S - 0.5)); col++) flag[r * cols + col] |= 1 << bit;
      }
    } else for (const { w, pts } of ribbons[c]) for (let i = 0; i + 1 < pts.length; i++) {
      const [ax, ay] = pts[i], [bx, by] = pts[i + 1];
      for (let r = Math.max(0, Math.floor((Math.min(ay, by) - w) / S)); r <= Math.min(rows - 1, Math.floor((Math.max(ay, by) + w) / S)); r++)
        for (let col = Math.max(0, Math.floor((Math.min(ax, bx) - w) / S)); col <= Math.min(cols - 1, Math.floor((Math.max(ax, bx) + w) / S)); col++)
          if (segDist2((col + 0.5) * S, (r + 0.5) * S, ax, ay, bx, by) < w * w * (1 - 1e-9)) flag[r * cols + col] |= 1 << bit;
    }
  });
  const n = Object.fromEntries(CLASSES.map((c) => [c, 0]));
  let open = 0, masked = 0;
  for (let i = 0; i < G.rows; i++) for (let j = 0; j < G.cols; j++) {
    const k = i * G.cols + j;
    if (!(canopy.height[k] > 0 && ((canopy.packed[k] >> 2) & 7) > 0)) { assert.equal(canopy.closed[k], 0); continue; }
    assert.notEqual(canopy.closed[k], 0xffff, "a cell with no open sub-cell has no canopy");
    for (let si = 0; si < SUB; si++) for (let sj = 0; sj < SUB; sj++) {
      if ((canopy.closed[k] >> (si * SUB + sj)) & 1) continue;
      open++;
      const f = flag[(i * SUB + si) * cols + j * SUB + sj];
      if (f) { masked++; CLASSES.forEach((c, bit) => { if (f & (1 << bit)) n[c]++; }); }
    }
  }
  assert.deepEqual(n, { water: 0, pavement: 0, footprint: 0, road: 0, street: 0 });
  assert.equal(masked, 0);
  assert.equal(open, T.canopy.canopy_subcells_after);
});

test("deriveTrees skips closed quarters of a cell; the far canopy ends at a straight shore", () => {
  const header = { rows: 40, cols: 40, cell_m: 15, dlat: 15 / 110950, dlon: 15 / 84000, bounds: { south: 41, west: -73.7, north: 41 + 40 * 15 / 110950, east: -73.7 + 40 * 15 / 84000 } };
  const n = header.rows * header.cols, height = new Uint8Array(n).fill(20), packed = new Uint8Array(n).fill((5 << 2) | 2), closed = new Uint16Array(n);
  const all = (fn) => { for (let i = 0; i < header.rows; i++) for (let j = 0; j < header.cols; j++) fn(i, j); };
  const free = deriveTrees({ header, height, packed, closed: null }, () => 4, all, () => true);
  // Close the western half of every cell in column 3 (sj 0 and 1 of each si) and the whole of the cells west of it.
  let half = 0; for (let si = 0; si < 4; si++) half |= 3 << (si * 4);
  for (let i = 0; i < header.rows; i++) { closed[i * header.cols + 3] = half; for (let j = 0; j < 3; j++) { closed[i * header.cols + j] = 0; height[i * header.cols + j] = 0; packed[i * header.cols + j] = 0; } }
  const c = { header, height, packed, closed };
  const t = deriveTrees(c, () => 4, all, () => true), shore = header.bounds.west + 3.5 * header.dlon;
  assert.ok(t.lon.length > 0.85 * free.lon.length && t.lon.length < free.lon.length);
  assert.ok(t.lon.every((lo) => lo >= shore), "no tree west of the shore");
  assert.ok(t.lon.some((lo) => lo < shore + 0.25 * header.dlon), "trees reach the first open quarter: no bald strip a cell wide");
  // Every tree kept is one the unmasked grid placed (the mask removes, it does not move).
  const seen = new Set(free.lat.map((la, k) => `${la},${free.lon[k]}`));
  assert.ok(t.lat.every((la, k) => seen.has(`${la},${t.lon[k]}`)));
  assert.equal(openShare(c, 3), 0.5); assert.equal(openShare(c, 10), 1); assert.equal(openShare({ closed: null }, 0), 1);
  // The shell: the open canopy share about a node is 1 inland, 0 offshore and crosses a half at the shore (52.5 m east).
  const s = shellNodes(c), row = 3, at = (j) => s.nodes[(row * s.cols + j) * 4 + 3];
  assert.equal(SHELL_STEP, 75);
  assert.ok(at(0) < 0.5 && at(1) > 0.5 && at(3) === 1, `${at(0)} ${at(1)} ${at(3)}`);
  const cross = (0.5 - at(0)) / (at(1) - at(0)) * SHELL_STEP;      // where the interpolated share is a half, metres east
  assert.ok(Math.abs(cross - 52.5) < 8, `the far canopy's edge ${cross.toFixed(1)} m east, the shore 52.5 m`);
  assert.ok(s.nodes[(row * s.cols + 4) * 4] > 15 && s.nodes[(row * s.cols + 4) * 4 + 1] > 0.6, "inland: raised by the canopy's height, its cover kept");
});
