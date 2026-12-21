// Where the panel puts things: the phone and desktop layouts keep the controls and the runway clear.
import { test } from "node:test";
import assert from "node:assert/strict";
import { layoutPanel, overlaps, dirtyBoxes, asiAngle, vsiAngle, tcTilt, TC_INDEX } from "../web/panel.js";

// iPhone 15/16 class screens in CSS points, with their safe-area insets (notch / Dynamic Island, home indicator).
const SCREENS = {
  portrait: { width: 393, height: 852, inset: { top: 59, right: 0, bottom: 34, left: 0 } },
  landscape: { width: 852, height: 393, inset: { top: 0, right: 59, bottom: 21, left: 59 } },
  desktop: { width: 1280, height: 800, inset: { top: 0, right: 0, bottom: 0, left: 0 } },
  small: { width: 320, height: 568, inset: { top: 20, right: 0, bottom: 0, left: 0 } },
};
const inside = (r, s) => r.x >= s.inset.left && r.y >= s.inset.top && r.x + r.w <= s.width - s.inset.right && r.y + r.h <= s.height - s.inset.bottom;

// The controls (panel.js controlRects): top bar groups of two, the brake and the 4-position flap selector, the trim
// rocker (two buttons stacked), the throttle lever. Each target at least 44 x 44 pt.
const targets = (l) => [
  ...[0, 1].map((i) => ({ x: l.quick.x + i * (l.quick.w + 8) / 2, y: l.quick.y, w: (l.quick.w - 8) / 2, h: l.quick.h })),
  ...[0, 1].map((i) => ({ x: l.topright.x + i * (l.topright.w + 8) / 2, y: l.topright.y, w: (l.topright.w - 8) / 2, h: l.topright.h })),
  l.brake, ...[0, 1, 2, 3].map((i) => ({ x: l.flaps.x + i * l.flaps.w / 4, y: l.flaps.y, w: l.flaps.w / 4, h: l.flaps.h })),
  { ...l.trim, h: (l.trim.h - 4) / 2 }, { ...l.trim, y: l.trim.y + (l.trim.h + 4) / 2, h: (l.trim.h - 4) / 2 }, l.lever];

for (const [name, screen] of Object.entries(SCREENS)) for (const instruments of [true, false]) {
  test(`${name}, instruments ${instruments ? "on" : "off"}: controls are thumb-sized, inside the safe area, and nothing covers them`, () => {
    const l = layoutPanel({ ...screen, instruments });
    assert.equal(l.kind, instruments ? "pfd" : "none");
    const controls = [l.lever, l.quick, l.topright, l.trim, l.thumbs];
    for (const c of controls) assert.ok(inside(c, screen), `${JSON.stringify(c)} outside the safe area`);
    for (const t of targets(l)) assert.ok(t.w >= 44 && t.h >= 44, `${name}: a target is ${t.w.toFixed(0)} x ${t.h.toFixed(0)} pt`);
    for (let i = 0; i < controls.length; i++) for (let j = i + 1; j < controls.length; j++) assert.ok(!overlaps(controls[i], controls[j]), "controls overlap each other");
    for (const [id, r] of Object.entries(l.items)) {
      for (const painted of dirtyBoxes(id, r)) {
        for (const c of controls) assert.ok(!overlaps(painted, c), `${name}: ${id} covers a control`);
        assert.ok(painted.x >= 0 && painted.x + painted.w <= screen.width && painted.y + painted.h <= screen.height, `${id} off screen`);
        for (const [id2, r2] of Object.entries(l.items)) if (id2 !== id) assert.ok(!overlaps(painted, r2), `${name}: ${id} paints over ${id2}`);
      }
    }
    // The outside view where the runway is on final is left clear, in either orientation.
    for (const [id, r] of Object.entries(l.items)) for (const p of dirtyBoxes(id, r)) assert.ok(!overlaps(p, l.runway), `${name}: ${id} covers the runway`);
    for (const c of controls) assert.ok(!overlaps(c, l.runway), `${name}: a control covers the runway`);
    // One kind of instrument: the flight display has no round dials.
    for (const id of ["airspeed", "attitude", "altimeter", "turn", "heading", "vsi", "tach", "info"]) assert.ok(!(id in l.items), `${name}: ${id} with the flight display`);
  });
}

test("the instruments take little of the outside view: under a quarter of a phone's screen in either orientation", () => {
  for (const name of ["portrait", "landscape"]) {
    const s = SCREENS[name], l = layoutPanel(s);
    const area = Object.values(l.items).reduce((a, r) => a + r.w * r.h, 0);
    assert.ok(area / (s.width * s.height) < 0.25, `${name}: ${(area / (s.width * s.height) * 100).toFixed(0)} %`);
  }
});

test("cockpit view in landscape and on a desktop: the 3D panel is the instrument (no 2D dials or tapes)", () => {
  for (const name of ["landscape", "desktop"]) {
    const l = layoutPanel({ ...SCREENS[name], sill: SCREENS[name].height * 0.6, panel3d: true });
    assert.equal(l.kind, "panel3d"); assert.deepEqual(Object.keys(l.items), []);
    // Nothing over the panel: the brake and the flap detents in a column at the left edge, each at least 44 pt.
    assert.ok(l.flaps.vertical && l.flaps.h / 4 >= 44 && l.flaps.w >= 44 && l.brake.h >= 44 && l.flaps.x + l.flaps.w < l.width * 0.2);
    for (const c of [l.brake, l.flaps, l.trim, l.lever, l.quick, l.topright]) assert.ok(!overlaps(c, l.runway));
  }
});

test("dial laws: monotonic airspeed, the VSI's zero at 9 o'clock, and the turn needle's standard-rate index", () => {
  for (let v = 1; v <= 200; v++) assert.ok(asiAngle(v) > asiAngle(v - 1));
  assert.equal(vsiAngle(0), 270);
  assert.ok(vsiAngle(500) > 270 && vsiAngle(-500) < 270);
  assert.equal(vsiAngle(1000) - 270, 90);
  assert.equal(tcTilt(3), TC_INDEX);
  assert.equal(tcTilt(-3), -TC_INDEX);
});

test("portrait cockpit view: the six instruments sit on the airframe's panel under the sill, clear of the controls and the view", () => {
  for (const name of ["portrait", "small"]) {
    const s = SCREENS[name], sill = s.height * 0.45 + Math.hypot(s.width, s.height) * 0.46 / 6;
    const l = layoutPanel({ ...s, sill });
    assert.equal(l.kind, "cockpit");
    const controls = [l.lever, l.quick, l.topright, l.trim, l.thumbs];
    for (const t of targets(l)) assert.ok(t.w >= 44 && t.h >= 44, `${name}: a target under 44 pt`);
    for (const id of ["airspeed", "attitude", "altimeter", "turn", "heading", "vsi", "engine"]) {
      const r = l.items[id];
      assert.ok(r && r.y >= sill, `${name}: ${id} under the sill`);
      for (const c of controls) assert.ok(!overlaps(r, c), `${name}: ${id} covers a control`);
      assert.ok(!overlaps(r, l.runway), `${name}: ${id} covers the view above the sill`);
    }
    assert.equal(Object.keys(l.items).length, 7);
    // (The engine strip under the dials takes 60 pt of the panel; a 320-pt phone keeps 56-pt dials.)
    assert.ok(l.items.airspeed.w >= (name === "small" ? 56 : 84), `${name}: dials ${l.items.airspeed.w.toFixed(0)} pt`);
  }
});

test("the upright C172 uses the installed six-pack without a second set of dials", async () => {
  const { cockpitBoresight, cockpitFocal, FRAMING } = await import("../web/camera.js");
  const { primaryBounds } = await import("../web/aircraft/c172-sight.js");
  for (const screen of [SCREENS.portrait, SCREENS.small]) {
    const { width, height, inset } = screen;
    const f = cockpitFocal(width, height, 1, inset.bottom);
    const cy = cockpitBoresight(width, height, f, inset.bottom);
    const primary = primaryBounds(width, cy, f);
    const sill = cy + f * FRAMING.c172.sillTan;
    const layout = layoutPanel({ ...screen, primary, sill, cy });
    assert.equal(layout.items3d, true);
    assert.equal(Object.keys(primary).length, 6);
    for (const [name, rect] of Object.entries(primary)) {
      assert.deepEqual(layout.items[name], rect);
      assert.ok(inside(rect, screen) && rect.y > sill && rect.w >= 44, name);
      for (const control of [layout.lever, layout.trim, layout.thumbs, layout.items.engine]) {
        assert.ok(!overlaps(rect, control), name);
      }
    }
  }
});
