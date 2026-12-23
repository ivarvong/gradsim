// The measured SR-71, 61-7976 (docs/sr71-photogrammetry.md): what the photographs fixed must not drift. The numbers here are
// the measurements themselves, written down a second time, not read back from the module under test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { GAUGES as PLACES, PLANES, TOGGLES, BREAKERS, TEXTS, CENTRE } from "../web/aircraft/sr71-976.js";
import { PANEL_976, SR71_PANEL } from "../web/aircraft/sr71-faces.js";
import { FRAMES, VIEWPOINT } from "../web/lab/hero/aircraft/sr71/cockpit.js";
import { skinAt } from "../web/lab/hero/aircraft/sr71/shape.js";
import { COCKPITS, S_CG, NAC, FIN, GEAR, TIP, nacCentre, edgeRise, edgeZ } from "../web/lab/hero/aircraft/sr71/lines.js";
import { RIG, hung } from "../web/lab/hero/aircraft/sr71/rig.js";
import { PLACE, HANG, BARREL, DOORS, EJECTOR } from "../web/aircraft/sr71-marks.js";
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
  for (const [what, s, z, h, tol] of [["crown", 1.03, 0, 0.515, 0.02], ["crown", 2.33, 0, 0.747, 0.02], ["the post's foot", 3.61, 0, 0.902, 0.03], ["the post's top", 4.2, 0, 1.219, 0.03], ["canopy", 4.92, 0, 1.394, 0.02], ["crown", 8.4, 0, 1.288, 0.02], ["crown", 14, 0, 1.124, 0.02],
    ["windscreen pane's outer corner", 4.276, 0.261, 0.932, 0.03], ["windscreen pane's top", 4.272, 0.036, 1.203, 0.04], ["window's lower aft corner", 5.046, 0.397, 1.036, 0.04], ["window's upper fore corner", 4.461, 0.071, 1.254, 0.03], ["sill", 5.179, 0.527, 0.890, 0.03]])
    near(skinAt(s, z).top, h, tol, what);
  for (const [s, h] of [[1.1, 0.148], [1.53, 0.055], [3.08, -0.122], [5.35, -0.227], [6.75, -0.281]]) near(skinAt(s, 0).bot, h, 0.02, "keel at " + s);
  for (const [s, z] of [[1.5, 0.682], [2.5, 1.012], [5, 1.516], [7, 1.746], [10, 1.842]]) { assert.ok(skinAt(s, z - 0.04).d > 0, "inside the chine at " + s); assert.ok(skinAt(s, z + 0.04).d < 0, "outside the chine at " + s); }
  near(S_CG - VIEWPOINT[0], 4.88, 0.05, "viewpoint's station"); assert.ok(COCKPITS.pilot.window.poly.length === 8);
});

test("the outside passes through the points solved from eight photographs of the whole aircraft", () => {
  // Rudder corners [s, height, half-breadth], 2 cm; the inlet lip, the ejector's rim and the spike's tip, 1 to 2 cm.
  for (const [k, q] of [["LT", [26.87, 3.267, 3.504]], ["TT", [29.24, 3.219, 3.511]], ["LB", [25.02, 1.480, 3.974]], ["TB", [29.51, 1.364, 3.998]]]) q.forEach((v, i) => near(FIN[k][i], v, 0.02, `rudder ${k} ${i}`));
  const lip = nacCentre(NAC.lip), exit = nacCentre(NAC.exit);
  near(NAC.lip, 17.51, 0.02, "inlet lip's station"); near(lip.z, 4.172, 0.01, "its middle"); near(NAC.exit, 29.00, 0.02, "ejector's rim"); near(exit.z, 4.343, 0.02, "its middle"); near(NAC.rExit, 0.729, 0.01, "its radius");
  [15.07, -0.163, 4.027].forEach((v, i) => near(NAC.spike.tip[i], v, 0.02, "spike's tip " + i));
  near(GEAR.main.s, 21.2, 0.05, "main wheels' station"); near(GEAR.main.z, 2.556, 0.02, "their half-tread"); near(GEAR.nose.s, 9.61, 0.2, "nose wheels' station");
  // The chine's edge: half-breadth and how far it bows up out of the wing's plane, solved from both sides in two photographs.
  for (const [s, z, up] of [[2.5, 1.012, 0.061], [4.5, 1.435, 0.098], [7, 1.746, 0.090], [10, 1.842, 0.068], [13, 1.840, 0.035]]) { near(edgeZ(s), z, 0.01, "chine's half-breadth at " + s); near(edgeRise(s), up, 0.02, "chine's rise at " + s); }
  // The upper skin between the spine and the chine, by pairs of photographs.
  for (const [s, z, h] of [[4.85, 0.954, 0.350], [4.85, 0.658, 0.650], [5.74, 1.02, 0.340], [9.1, 1.67, 0.220], [9.5, 1.28, 0.383], [14.95, 1.29, 0.167], [15.9, 1.1, 0.278], [17.5, 1.62, 0.070], [20.5, 1.37, 0.083], [24.5, 1.21, 0.018]]) near(skinAt(s, z).top, h, 0.035, `skin at ${s}, ${z}`);
  // The published dimensions were not used: length with the boom, span, tread (flight manual's 107.4, 55.6 and 16.67 ft).
  near(2 * TIP.z, 55.6 * 0.3048, 0.02, "span"); near(2 * GEAR.main.z, 16.67 * 0.3048, 0.035, "tread");
});

test("both renderers paint 61-7976 from one list, hung as the airframe is", () => {
  near(HANG.c, RIG.c, 1e-6, "cosine"); near(HANG.sn, RIG.s, 1e-6, "sine"); near(HANG.dy, RIG.dy, 1e-5, "height"); near(HANG.s0, S_CG, 1e-6, "origin");
  // The inverse the WebGL shader takes (aircraft/sr71.js), on the serial's corner.
  const [s, h, z] = [27.452, 2.614, 3.6], b = hung([S_CG - s, h, z]), hy = b[1] - HANG.dy;
  near(HANG.s0 - (HANG.c * b[0] - HANG.sn * hy), s, 1e-5, "station back"); near(HANG.sn * b[0] + HANG.c * hy, h, 1e-5, "height back");
  for (const st of [19.5, 21, 26.6, 28.5]) { const c = nacCentre(st); near(c.z, BARREL.z, 0.08, "barrel's middle at " + st); near(c.h, BARREL.h, 0.04, "barrel's height at " + st); }
  assert.equal(PLACE.serial.text, "17976"); near(PLACE.serial.h[1] - PLACE.serial.h[0], 0.157, 0.005, "serial's height");
  assert.equal(DOORS.at.length, 15); near(EJECTOR.exit, NAC.exit, 1e-9, "ejector");
});

test("the engraved lettering covers what the panels say, one stroke wide", () => {
  const drawn = []; const c = new Proxy({}, { get: (_, k) => (...a) => { drawn.push([k, a]); }, set: () => true });
  for (const [, , , words] of TEXTS) { const w = widthOf(words); assert.ok(w > 0 && w < words.length * 1.2, words); engrave(c, words, 0, 0, 10, "#fff"); }
  assert.ok(drawn.every(([, a]) => a.every((x) => typeof x !== "number" || Number.isFinite(x))), "no broken stroke");
});
