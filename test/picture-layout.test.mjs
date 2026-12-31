// On every phone held upright, no control on the screen hides an instrument or the compass: the picture check's
// "covered" (tools/picture), at every size and with no GPU.
import test from "node:test";
import assert from "node:assert/strict";
import * as nodeModule from "node:module";
import { boot, frames } from "./support/page.mjs";
import { hudRects } from "../web/fly.js";
import { layoutPanel } from "../web/panel.js";
import { facts, crowded } from "../tools/picture/views.mjs";

const WEB = new URL("../web", import.meta.url).href;
nodeModule.registerHooks?.({ resolve: (s, c, next) => next(/^\/(lab|aircraft|gfx|[a-z-]+\.js$)/.test(s) ? WEB + s : s, c) });

// Width, height in points: the window Safari leaves with its bars shown, and the whole screen of an app.
const PHONES = [[440, 796], [440, 956], [430, 739], [402, 681], [402, 874], [393, 659], [390, 664], [390, 844], [375, 667], [375, 553], [360, 640], [412, 785]];
for (const [W, H] of PHONES) test(`${W} x ${H}: nothing over a dial or the compass`, { skip: !nodeModule.registerHooks }, async () => {
  const { describe } = await import("../tools/picture/page.js");
  const sim = await boot("?mode=flight&vehicle=c172", { width: W, height: H, coarse: true });
  sim.camera({ mode: "cockpit", yaw: 0, pitch: 0 }); frames(2);
  assert.equal(sim.layout().kind, "cockpit");
  const { overlays } = await facts(sim, W, H), { faces, compass } = describe(null, { W, H });
  for (const [name, r] of Object.entries(overlays)) {
    for (const f of faces) {
      const xs = f.outline.map((p) => p[0]), ys = f.outline.map((p) => p[1]), x = (Math.min(...xs) + Math.max(...xs)) / 2, y = (Math.min(...ys) + Math.max(...ys)) / 2, radius = (Math.max(...xs) - Math.min(...xs)) / 2 * 0.9;
      const dx = Math.max(r.x - x, 0, x - r.x - r.w), dy = Math.max(r.y - y, 0, y - r.y - r.h);
      assert.ok(Math.hypot(dx, dy) >= radius, `${name} lies over ${f.name}`);
    }
    assert.ok(r.x >= compass[2] || r.x + r.w <= compass[0] || r.y >= compass[3] || r.y + r.h <= compass[1], `${name} lies over the compass`);
  }
});

// No control over another control, the mode line, the caption, the trim's scale or the throttle's figure: from the seat however the
// phone is held, and outside. (The Weather button stood over the throttle of a phone on its side, and the flaps over the trim's scale.)
for (const [W, H] of [...PHONES, [956, 392], [874, 354], [844, 390], [667, 375], [1440, 813]]) test(`${W} x ${H}: no two controls in one place`, { skip: !nodeModule.registerHooks }, async () => {
  const sim = await boot("?mode=flight&vehicle=c172", { width: W, height: H, coarse: W < 1000 });
  // Outside, on the smallest phones, the flight display's own parts still meet, as they did.
  for (const mode of Math.min(W, H) < 390 && Math.max(W, H) < 900 ? ["cockpit"] : ["cockpit", "chase"]) {
    sim.camera({ mode, yaw: 0, pitch: 0 }); frames(2);
    assert.deepEqual((await facts(sim, W, H)).crowded, [], mode);
  }
});
test("two in one place are named", () => {
  assert.deepEqual(crowded({ a: { x: 0, y: 0, w: 50, h: 50 }, b: { x: 40, y: 40, w: 50, h: 50 }, c: { x: 90, y: 0, w: 9, h: 9 } }), ["a and b"]);
});

// On its side, inside the notch's insets: nothing over a flight instrument, and no more than a tenth of a navigation dial.
test("a phone on its side: the thumb's controls stand clear of the dials", { skip: !nodeModule.registerHooks }, async () => {
  const { describe } = await import("../tools/picture/page.js");
  for (const [W, H, side] of [[956, 392, 59], [956, 440, 62], [932, 381, 59], [874, 402, 62], [874, 354, 62], [852, 393, 59], [844, 390, 47], [844, 340, 47], [667, 375, 0]]) {
    const inset = { top: 0, right: side, bottom: side ? 21 : 0, left: side }, d = describe(null, { W, H, bottom: inset.bottom });
    const rects = Object.values(hudRects(layoutPanel({ width: W, height: H, inset, sill: d.glare, panel3d: true, weather: true }), W, H, "touch"));
    for (const f of d.faces) {
      const xs = f.outline.map((p) => p[0]), ys = f.outline.map((p) => p[1]), x = (Math.min(...xs) + Math.max(...xs)) / 2, y = (Math.min(...ys) + Math.max(...ys)) / 2, R = (Math.max(...xs) - Math.min(...xs)) / 2;
      let n = 0, hid = 0;
      for (let a = -20; a <= 20; a++) for (let b = -20; b <= 20; b++) {
        if (a * a + b * b > 400) continue;
        const X = x + a / 20 * R, Y = y + b / 20 * R; n++;
        hid += Y > H || rects.some((r) => X > r.x && X < r.x + r.w && Y > r.y && Y < r.y + r.h);
      }
      assert.ok(hid / n <= (f.primary ? 0 : 0.1), `${W} x ${H}: ${f.name} ${(100 * hid / n).toFixed(0)} % hidden`);
    }
  }
});

test("the picture check looks for the dials where the pilot's head has them, as the page's camera draws them", { skip: !nodeModule.registerHooks }, async () => {
  const { describe } = await import("../tools/picture/page.js"), { applyHead } = await import("../web/feel.js"), { EYE } = await import("../web/aircraft/c172-geometry.js"), { onPanel } = await import("../web/aircraft/c172-cabin.js");
  const { ALL_INSTRUMENTS, PANEL } = await import("../web/lab/hero/aircraft/c172/cockpit/panel-layout.js"), W = 440, H = 796, head = { x: 0.004, y: -0.003, z: -0.0053, pitch: 0.0019, roll: 0.011 };
  const body = { eye: Float64Array.from(EYE), fwd: new Float64Array([1, 0, 0]), right: new Float64Array([0, 1, 0]), down: new Float64Array([0, 0, 1]) };
  const at = (cam, F, cy, p) => { const v = p.map((c, i) => c - cam.eye[i]), dot = (a) => v[0] * a[0] + v[1] * a[1] + v[2] * a[2]; return [W / 2 + F * dot(cam.right) / dot(cam.fwd), cy + F * dot(cam.down) / dot(cam.fwd)]; };
  for (const h of [null, head]) {
    const d = describe(null, { W, H, head: h }), cam = { eye: Float64Array.from(EYE), fwd: Float64Array.from(body.fwd), right: Float64Array.from(body.right), down: Float64Array.from(body.down) };
    if (h) applyHead(cam, body, h);
    for (const [name, bl, wl, r] of ALL_INSTRUMENTS.filter(([name]) => d.faces.some((f) => f.name === name))) {
      // The top of the ring, 3 mm proud of its panel (page.js).
      const want = at(cam, d.F, d.cy, onPanel(bl, wl + r * Math.cos(PANEL.lean), 3 / 25.4)), got = d.faces.find((f) => f.name === name).outline[0];
      assert.ok(Math.hypot(got[0] - want[0], got[1] - want[1]) < 0.02, `${name}: ${got} is not ${want}`);
    }
  }
});
