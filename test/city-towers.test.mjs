// The towers a person would look for stand in the shipped city where they stand in New York, as tall as they are (test/city-towers.json: published heights,
// places from the lidar, the lots and photographs; the bake does not read it). Files: web/world/nyc as the manifest names them, or every ring in CITY_DIR.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { parseSkyline, readPart } from "../web/skyline.js";
import { makeFrame } from "../web/lab/hero/data/frame.js";

const table = JSON.parse(readFileSync(new URL("city-towers.json", import.meta.url), "utf8")).towers;
const dir = process.env.CITY_DIR ? `${process.env.CITY_DIR.replace(/\/$/, "")}/` : new URL("../web/world/nyc/", import.meta.url).pathname;
const names = process.env.CITY_DIR ? readdirSync(dir).filter((f) => f.endsWith(".simsky.bin")) : JSON.parse(readFileSync(dir + "world.json", "utf8")).skyline.files.map((f) => f.file);
const rings = names.map((f) => { const b = readFileSync(dir + f); return parseSkyline(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)); });
const old = !rings.length || rings.some((r) => (r.format ?? 1) < 2);
const PLACE = 25, TALL = 0.03, TALL_M = 6;                              // metres off in place; share and metres off in height (the lead's bounds)

/** Every building with a part inside `reach` m of a place: { parts, street }, points in metres east and north of the place. */
function about(lat, lon, reach) {
  const f = makeFrame(lat, lon), found = [];
  for (const sky of rings) for (const cell of sky.cells) {
    const x = (cell.lon - lon) * f.mEast, y = (cell.lat - lat) * f.mNorth;
    if (x > reach + 400 || x < -1400 - reach || y > reach + 400 || y < -1400 - reach) continue;      // a part may lie a little outside its cell
    const own = new Map();
    for (let k = 0; k < cell.parts; k++) {
      const p = readPart(sky, cell, k), on = (r) => r.map((q) => [q[0] + x, q[1] + y]); p.at = on(p.n2 ?? p.pts); p.foot = on(p.pts);
      if (!own.has(p.building)) own.set(p.building, []); own.get(p.building).push(p);
    }
    for (const parts of own.values()) if (parts.some((p) => p.kind !== 2 && p.kind !== 3 && p.foot.some((q) => Math.hypot(...q) < reach))) found.push({ parts, street: Math.min(...parts.map((p) => p.base)) });
  }
  return found;
}
const middle = (ps) => { const xs = ps.flatMap((p) => p.at.map((q) => q[0])), ys = ps.flatMap((p) => p.at.map((q) => q[1])); return [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2]; };

/** What is wrong with a tower, or null. */
export function wrong(t) {
  const near = about(t.lat, t.lon, 60), tol = Math.max(TALL_M, TALL * t.roof_m); let best = null;
  for (const b of near) {
    // One outline may carry several towers (Brookfield Place, Columbus Circle): only what stands about the place counts, whatever its number in the file.
    b.parts = b.parts.filter((p) => { p.mid = middle([p]); return Math.hypot(...p.mid) < 45; }); if (!b.parts.length) continue;
    const solid = b.parts.filter((p) => p.kind !== 1), h = (p) => p.top - b.street, top = solid.length ? Math.max(...solid.map(h)) : 0, tip = Math.max(...b.parts.map(h));
    // A lidar roof lies on the deck, a published one often on the parapet or the plant above it: some roof of the building must have the published height, and nothing may stand far over
    // the tip (18 m: the plant that the lists leave out, and a street that slopes; the Javits Building's lidar top is 191 m, published 179).
    const off = Math.min(...solid.map((p) => Math.abs(h(p) - t.roof_m - (t.plaza_m ?? 0)))), shaft = solid.filter((p) => h(p) > 0.8 * top), m = shaft.length ? middle(shaft) : [999, 999], away = Math.hypot(...m);
    const over = tip - Math.max(t.tip_m, t.roof_m) - Math.max(18, 0.05 * t.roof_m), score = off / tol + away / PLACE + Math.max(0, over);
    if (!best || score < best.score) best = { score, off, away, over, top, tip };
  }
  if (!best || best.top < 0.5 * t.roof_m) return `missing (${best ? `the tallest there is ${best.top.toFixed(0)} m` : "nothing there"})`;
  if (best.off > tol) return `no roof at ${t.roof_m} m: the top is ${best.top.toFixed(1)} m, ${best.off.toFixed(1)} m off (${tol.toFixed(1)} allowed)`;
  if (best.over > 0) return `its tip is ${best.tip.toFixed(0)} m, published ${t.tip_m} m`;
  if (best.away > PLACE) return `${best.away.toFixed(0)} m away from its place`;
  return null;
}

test("the table: known towers, heights that make sense, places inside the region", () => {
  assert.ok(table.length >= 60); assert.equal(new Set(table.map((t) => t.name)).size, table.length);
  for (const t of table) { assert.ok(t.lat > 40.6 && t.lat < 40.9 && t.lon > -74.1 && t.lon < -73.9, t.name); assert.ok(t.tip_m >= t.roof_m && t.roof_m > 60 && t.year > 1800 && t.year <= 2026, t.name); }
  assert.ok(table.filter((t) => t.views.length).length > 60, "most can be seen in the reference photographs");
});

test("the known towers stand in the city where they stand, as tall as they are", { skip: old && "the shipped rings are not SIMSKY2 yet (bake/city.py); set CITY_DIR to check others" }, () => {
  const bad = table.map((t) => [t.name, wrong(t)]).filter((q) => q[1]);
  assert.equal(bad.length, 0, `${bad.length} of ${table.length}:\n${bad.map((q) => q.join(": ")).join("\n")}`);
});
