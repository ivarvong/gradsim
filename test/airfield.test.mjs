// What stands on the airfield (web/lab/hero/world): hangars from the lidar's roofs, and the small things' cost.
import { test } from "node:test";
import assert from "node:assert/strict";
import { groupParts, styleBuilding, hangarDoor, propsFor, HANGAR, BOX_FLOATS } from "../web/lab/hero/world/buildings-gen.js";
import { STYLES } from "../web/lab/hero/world/buildings-style.js";
import { airfieldMeshes } from "../web/lab/hero/world/airport-props.js";

const style = STYLES["northeast-suburb"];
const part = (o) => ({ index: 0, x: 0, y: 100, z: 0, hl: 41.85, hw: 31.5, eave: 4.8, ridge: 16.2, yaw: 0, kind: 2, rand: 0.3, klass: 2, skirt: 0.4, colour: [150, 150, 150], formDerived: false, heightDerived: false, off: 0, clutter: 0, ...o });
const styled = (o) => { const p = part(o); styleBuilding(groupParts([p])[0], style, {}); return p; };

test("a hangar the lidar read as a 63 m wide pyramid is a gabled hall under the ridge it measured", () => {
  const p = styled({});
  assert.ok(p.flags & HANGAR);
  assert.equal(p.roofKind, 1);
  assert.ok(Math.abs(p.y0 + p.ridgeH - 116.2) < 1e-6, "the measured ridge stays");
  assert.ok((p.ridgeH - p.eaveH) / p.hw < 0.17 && p.eaveH > 9);
  assert.ok(p.front === 1 || p.front === 3, "its doors are in a gable end");
});
test("a town's hipped house, a small airport shed and New York's warehouses are no hangars", () => {
  assert.equal(styled({ klass: 0, hl: 7, hw: 5, eave: 5, ridge: 8 }).flags & HANGAR, 0);
  assert.equal(styled({ hl: 7, hw: 4, eave: 3, ridge: 3, kind: 0 }).flags & HANGAR, 0);
});
test("the doors fit the wall they hang on, and a hangar's props stay a handful", () => {
  for (const [len, H] of [[18, 4.5], [60, 9], [170, 17]]) { const [s, w, h] = hangarDoor(len, H); assert.ok(s > 1.5 && Math.abs(2 * s + w - len) < 1e-9 && h < H - 0.55); }
  assert.equal(hangarDoor(10, 6), null);
  const p = styled({ kind: 0, ridge: 4.8, eave: 9 }), out = []; propsFor(p, 0, style, () => 100, out, null);
  assert.ok(out.length / BOX_FLOATS < 80 && out.every(Number.isFinite));
});
test("signs, fixtures, windsocks and 40 airplanes take under a megabyte and a quarter", () => {
  const stands = Array.from({ length: 80 }, (_, k) => ({ x: k * 20, z: 0, area_m2: 13 + k, extent_m: 8, kind: "parked" })), n = 400;
  const lights = new Float32Array(n * 8); for (let k = 0; k < n; k++) lights.set([k * 30, 100, 40, 0, 0, 0, 0, 0], k * 8);
  const { meshes, font } = airfieldMeshes({ groundAt: () => 100, objects: { airport: { lights: { count: n, kinds: ["edge"], lights } } } }, { env: { wind: { dir: 250, speed: 4 } } },
    { holds: [], pavements: [], runways: [{ id: "16/34", length: 6500, width: 150, axis: [0, 1], xz: (s, c) => [c, s * 0.3048] }], windIndicators: [{ at: [5, 5] }] }, { stands, sdfAt: (x, z) => (z === 0 ? -5 : 2), surfaceY: () => 100 });
  let bytes = font.data.length;
  for (const m of Object.values(meshes)) { const V = m.mesh.vertices(); bytes += V.byteLength + m.mesh.indices().byteLength; assert.ok(m.mesh.bounds().every(Number.isFinite)); }
  assert.ok(meshes.parked.mesh.n < 40 * 430);
  assert.ok(bytes < 1.25e6, `${bytes} bytes`);
});
