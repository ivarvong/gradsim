// The rendering foundation's pure parts: tone curve, exposure, adaptation, the atmosphere, the Moon, the season,
// noise, the frame-time statistics, the material texture and the scene-to-grid map.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { intervalStats, frameTimes, frameProfile } from "../web/gfx/frametime.js";
import { deviceClass } from "../web/gfx/quality.js";
import { createGovernor, ladder, GOVERNOR } from "../web/gfx/governor.js";
import { defaultView } from "../web/camera.js";

const dir = new URL("../web/world/", import.meta.url);
const manifest = JSON.parse(readFileSync(new URL("world.json", dir), "utf8"));
const buf = (name) => { const b = readFileSync(new URL(name, dir)); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); };

test("frame-time statistics: median and nearest-rank percentiles", () => {
  const xs = Array.from({ length: 100 }, (_, k) => k + 1);
  assert.deepEqual(intervalStats(xs), { n: 100, median: 50, p95: 95, p99: 99 });
  const clock = frameTimes(1);
  for (let t = 0; t <= 3000; t += 16) clock.tick(t);
  const s = clock.stats();
  assert.equal(s.median, 16); assert.ok(s.n <= 64 && s.n >= 60, `${s.n} intervals kept for 1 s`);
  clock.tick(5000);                                   // a 2 s gap (hidden tab) is not a frame interval
  assert.equal(clock.stats().p99, 16);
  assert.equal(clock.fps(), 62.5);
  const uneven = frameTimes();
  assert.equal(uneven.fps(), 0);
  for (const t of [0, 16, 32, 48, 80]) uneven.tick(t);
  assert.equal(uneven.fps(), 50);
});

test("device class: an iPhone is a phone even when (pointer: coarse) does not match; a Mac is a desktop; an iPad a tablet", () => {
  const iphone = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148";
  const mac = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15";
  // The case seen on the owner's phone: the media query false (an app's embedded web view), the user agent an iPhone.
  assert.equal(deviceClass({ coarse: false, anyCoarse: false, touchPoints: 0, ua: iphone, shortSide: 440 }), "phone");
  assert.equal(deviceClass({ coarse: false, touchPoints: 5, ua: "Mozilla/5.0 (X11; Linux x86_64)", shortSide: 393 }), "phone");
  assert.equal(deviceClass({ coarse: false, touchPoints: 0, ua: mac, shortSide: 900 }), "desktop");
  assert.equal(deviceClass({ coarse: true, touchPoints: 5, ua: mac, shortSide: 1024 }), "tablet");     // iPad, desktop site
  assert.equal(deviceClass({}), "desktop");
});

test("governor: steps down one rung at a time on sustained late frames, never up, never during warm-up or settling", () => {
  // Work the eye misses least goes first, sharpness last; never the low tier from medium or high.
  assert.deepEqual(ladder("medium").map((s) => [s.tier, s.scale]), [["medium", 1], ["medium", 1], ["medium", 1], ["medium", 0.85], ["medium", 0.72]]);
  assert.deepEqual(ladder("high").map((s) => [s.tier, s.scale]).slice(0, 3), [["high", 1], ["high", 0.85], ["medium", 1]]);
  assert.ok(ladder("high").every((s) => s.tier !== "low") && ladder("medium").every((s) => s.tier !== "low"));
  assert.deepEqual(ladder("low").map((s) => s.tier), ["low"]);
  const g = createGovernor("medium");
  const late = { n: 200, median: 25 }, fine = { n: 200, median: 16.7 };
  assert.equal(g.update(0, late), g.steps[0]);                          // warm-up
  assert.equal(g.update(GOVERNOR.warmup - 1, late), g.steps[0]);
  assert.equal(g.update(GOVERNOR.warmup, { n: 10, median: 40 }), g.steps[0]);   // too few frames to judge
  const s1 = g.update(GOVERNOR.warmup + 1, late);
  assert.equal(s1, g.steps[1]);
  assert.equal(g.update(GOVERNOR.warmup + 2, late), s1, "settling: no second step on the frames from before the change");
  let t = GOVERNOR.warmup + 1 + GOVERNOR.settle;
  assert.equal(g.update(t, fine), s1, "on time: stays");
  for (let k = 0; k < 100; k++) { t += 500; assert.equal(g.update(t, fine), s1, "never steps back up"); }
  for (let k = 2; k < g.steps.length; k++) { assert.equal(g.update(t, late), g.steps[k]); t += GOVERNOR.settle; }
  assert.equal(g.update(t, late), g.steps.at(-1), "the bottom rung is the last");
  assert.equal(g.force(3), g.steps[3]); assert.equal(g.step(), g.steps[3]);
  // Oscillation-free by construction: over any sequence of frame times the steps only ever go down the ladder.
  const h = createGovernor("high"), seen = [];
  for (let k = 0, now = 0; k < 400; k++, now += 250) seen.push(h.steps.indexOf(h.update(now, { n: 120, median: k % 7 < 3 ? 30 : 15 })));
  for (let k = 1; k < seen.length; k++) assert.ok(seen[k] >= seen[k - 1]);
  const off = createGovernor("medium", false);
  assert.equal(off.update(1e6, late).scale, 1); assert.equal(off.label(), "off");
});

test("frame profile: the longest interval is charged to the frame before it, its parts largest first", () => {
  const p = frameProfile(4);
  p.tick(0); p.record({ step: 1, objects: 2 });
  p.tick(16); p.record({ step: 1, objects: 30, imagery: 4 }, { cells: 1 });
  p.tick(70); p.record({ step: 1 });
  p.tick(86);
  const w = p.worst();
  assert.equal(w.interval, 54); assert.deepEqual(w.parts[0], ["objects", 30]); assert.equal(w.counts.cells, 1);
  p.tick(9000); assert.equal(p.worst(), null, "old frames leave the window");
});

test("default view: the outside view in portrait, the cockpit in landscape and on a desktop", () => {
  assert.equal(defaultView("portrait"), "eye"); assert.equal(defaultView("landscape"), "cockpit");
});

test("toolbar blur preserves every Gaussian tap and constant colors at CSS and Retina scales", async () => {
  const { gaussianPairs } = await import("../web/lab/hero/control-glass.js");
  for (const scale of [1, 1.25, 2, 3]) {
    const sigma = 14 * scale;
    const { centre, pairs } = gaussianPairs(sigma);
    let total = centre;
    pairs.forEach(([point, weight], i) => {
      const x = 2 * i + 1;
      const t = point - x;
      for (const [offset, fraction] of [[x, 1 - t], [x + 1, t]]) {
        assert.ok(Math.abs(weight * fraction - centre * Math.exp(-0.5 * (offset / sigma) ** 2)) < 1e-12);
      }
      total += 2 * weight;
    });
    assert.ok(Math.abs(total - 1) < 1e-12);
  }
});
