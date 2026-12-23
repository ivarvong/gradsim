// The measured SR-71, 61-7976 (docs/sr71-photogrammetry.md): what the photographs fixed must not drift. The numbers here are
// the measurements themselves, written down a second time, not read back from the module under test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { GAUGES as PLACES, PLANES, TOGGLES, BREAKERS, TEXTS, CENTRE } from "../web/aircraft/sr71-976.js";
import { PANEL_976, SR71_PANEL } from "../web/aircraft/sr71-faces.js";
import { FRAMES, VIEWPOINT } from "../web/lab/hero/aircraft/sr71/cockpit.js";
import { skinAt } from "../web/lab/hero/aircraft/sr71/shape.js";
import { COCKPITS, S_CG } from "../web/lab/hero/aircraft/sr71/lines.js";
import { engrave, widthOf } from "../web/aircraft/gothic.js";

const near = (x, want, tol, what) => assert.ok(Math.abs(x - want) <= tol, `${what}: ${x.toFixed(3)}, measured ${want} +/- ${tol}`);

test("the panels' planes: 16.4 degrees of lean, 625 mm ahead, the side panels turned 20 degrees in", () => {
  const n = PLANES.M[3], deg = (x) => x * 180 / Math.PI;
  near(deg(Math.asin(n[1])), 16.4, 0.7, "lean"); near(PLANES.M[0].reduce((s, x, k) => s + x * n[k], 0), 625, 3.5, "distance (mm)");
  for (const k of ["L", "R"]) near(Math.abs(deg(Math.atan2(PLANES[k][3][0], PLANES[k][3][2]))), 21.7, 2.3, k + " panel's turn");
  near(CENTRE, 14.5, 1.5, "viewpoint left of the centre line (mm)");
});

test("instruments stand where the photographs show them (mm on their panel)", () => {
  // Nine of the 39, one or more from each panel: centre right of and below the viewpoint, diameter of the rim.
  for (const [id, x, y, d] of [["asi", -95.6, -14.4, 74.8], ["adi", 14.2, -40.5, 115.2], ["altimeter", 124.6, -15.2, 73.8], ["cit", -168.4, -3.1, 48.6], ["clock", 114.9, -88.9, 57.6], ["egtL", 190, 83.3, 48.6], ["fuel", 81.2, 78.8, 76.8], ["stby", 14.2, -166.2, 76], ["cabinAlt", -131.3, 239.7, 46.4]]) {
    const g = PANEL_976[id]; near(g.x, x, 1.5, id + " x"); near(g.y, y, 1.5, id + " y"); near(g.d, d, 1.5, id + " diameter");
  }
  // Sizes known from the standard, not used in the fit: a 3 1/4 in case is 82.55 mm across.
  for (const id of ["altimeter", "ivsi", "fuel"]) for (const w of PLACES.find((g) => g[0] === id)[6].slice(2)) near(w, 82.55, 1.3, id + "'s case");
  assert.equal(PLACES.length, 39); assert.equal(SR71_PANEL.length, 37); assert.ok(TOGGLES.length >= 45 && BREAKERS.length >= 60 && TEXTS.length >= 350);
});

test("no two instruments on a panel overlap, as none do on the aircraft", () => {
  for (const [k, a] of PLACES.entries()) for (const b of PLACES.slice(k + 1)) if (a[1] === b[1]) assert.ok(Math.hypot(a[2] - b[2], a[3] - b[3]) > (a[4] + a[5] + b[4] + b[5]) / 4 - 3, `${a[0]} over ${b[0]}`);
});

test("the drawn panel keeps every line of sight from the photographs' viewpoint", () => {
  for (const [id] of SR71_PANEL) {
    const g = PANEL_976[id], [o, x, y] = PLANES[g.plane], sight = o.map((q, j) => q + x[j] * g.x + y[j] * g.y), f = FRAMES[g.plane];
    const at = [0, 1, 2].map((j) => f.o[j] + (f.x[j] * g.x - f.y[j] * g.y) * f.k / 1000 * (Math.abs(f.k) < 0.1 ? 1000 : 1) - VIEWPOINT[j]), mine = [at[2], -at[1], at[0]];
    const dot = sight.reduce((s, q, j) => s + q * mine[j], 0) / Math.hypot(...sight) / Math.hypot(...mine);
    assert.ok(Math.acos(Math.min(1, dot)) * 57.2958 < 0.1, `${id}: ${(Math.acos(Math.min(1, dot)) * 57.2958).toFixed(2)} degrees off its line of sight`);
  }
});

test("the nose, the windscreen and the canopy pass through the points solved from the outside photographs", () => {
  // [s aft of the nose joint, half-breadth, height above the wing plane, tolerance] (m).
  for (const [what, s, z, h, tol] of [["crown", 1.03, 0, 0.515, 0.02], ["crown", 2.33, 0, 0.747, 0.02], ["the post's foot", 3.61, 0, 0.902, 0.03], ["the post's top", 4.2, 0, 1.305, 0.03], ["canopy", 4.92, 0, 1.394, 0.02], ["crown", 8.4, 0, 1.288, 0.02], ["crown", 14, 0, 1.124, 0.02],
    ["windscreen pane's outer corner", 4.276, 0.261, 0.932, 0.03], ["windscreen pane's top", 4.272, 0.036, 1.203, 0.04], ["window's lower aft corner", 5.046, 0.397, 1.036, 0.04], ["window's upper fore corner", 4.461, 0.071, 1.254, 0.03], ["sill", 5.179, 0.527, 0.890, 0.03]])
    near(skinAt(s, z).top, h, tol, what);
  for (const [s, h] of [[1.1, 0.148], [3.08, -0.122], [5.35, -0.203]]) near(skinAt(s, 0).bot, h, 0.02, "keel at " + s);
  for (const [s, z] of [[2.88, 1.053], [4.84, 1.443], [7.12, 1.738], [9.8, 1.870]]) { assert.ok(skinAt(s, z - 0.06).d > 0, "inside the chine at " + s); assert.ok(skinAt(s, z + 0.06).d < 0, "outside the chine at " + s); }
  near(S_CG - VIEWPOINT[0], 4.88, 0.05, "viewpoint's station"); assert.ok(COCKPITS.pilot.window.poly.length === 4);
});

test("the engraved lettering covers what the panels say, one stroke wide", () => {
  const drawn = []; const c = new Proxy({}, { get: (_, k) => (...a) => { drawn.push([k, a]); }, set: () => true });
  for (const [, , , words] of TEXTS) { const w = widthOf(words); assert.ok(w > 0 && w < words.length * 1.2, words); engrave(c, words, 0, 0, 10, "#fff"); }
  assert.ok(drawn.every(([, a]) => a.every((x) => typeof x !== "number" || Number.isFinite(x))), "no broken stroke");
});
