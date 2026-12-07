// The desktop's frame pacer (web/gfx/pacer.js): the stepping rule on synthetic frames.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createPacer, estimatePeriod, snapPeriod, divisor, PACER } from "../web/gfx/pacer.js";

// A vsynced display: a frame that costs `cost(scale, t)` ms is presented at the next refresh after it is done.
function run(pacer, { period, cost, seconds, noise = () => 0 }) {
  let now = 0, step = pacer.step();
  const log = [];
  while (now < seconds * 1000) {
    const c = cost(step.scale, now, step.tier) + noise();
    const dt = Math.max(1, Math.ceil(c / period - 1e-9)) * period;
    now += dt;
    const next = pacer.frame(now);
    log.push({ t: now, dt, scale: step.scale, tier: step.tier });
    step = next;
  }
  return log;
}
let seed = 7;
const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32;
const changes = (log) => log.filter((f, i) => i && (f.scale !== log[i - 1].scale || f.tier !== log[i - 1].tier)).length;
const share = (log, ms) => log.filter((f) => Math.abs(f.dt - ms) < 0.5).length / log.length;
const P120 = 1000 / 120, P60 = 1000 / 60;
// The profile's laptop: about 8 ms that does not scale with pixels and 10 ms that does.
const laptop = (scale) => 8 + 10 * scale * scale;

test("pacer: the display's rate from frame intervals, and the rate it holds", () => {
  assert.equal(snapPeriod(8.4), P120);
  assert.equal(snapPeriod(16.6), P60);
  assert.equal(snapPeriod(33.3), null);
  assert.equal(estimatePeriod([25, 16.7, 16.7, 8.3, 8.3, 16.7, 25, 16.7, 16.7, 25, 16.7, 8.3]), P120);
  assert.equal(estimatePeriod([8.3]), null);
  assert.deepEqual([P120, P60, 1000 / 144, 1000 / 100, 1000 / 90, 1000 / 240].map(divisor), [2, 1, 2, 2, 1, 4]);
});

test("pacer: 18 ms frames on a 120 Hz display become a steady 60", () => {
  const p = createPacer({ tier: "high", period: P120 });
  const before = run(createPacer({ tier: "high", period: P120, enabled: false }), { period: P120, cost: laptop, seconds: 20, noise: () => rnd() * 2 - 1 });
  assert.ok(share(before, 25) > 0.9, "unpaced, 18 ms is three refreshes");
  const log = run(p, { period: P120, cost: laptop, seconds: 120, noise: () => rnd() * 2 - 1 });
  const tail = log.filter((f) => f.t > 20000);
  assert.ok(share(tail, 2 * P120) > 0.97, `60 fps share ${share(tail, 2 * P120)}`);
  assert.equal(p.state.scale, 0.85);
  assert.equal(p.state.tier, "high");
  // It tries full scale again, each time after twice as long: 6, 12, 24, 48 s of calm.
  assert.ok(p.state.ups >= 2 && p.state.ups <= 5, `tries ${p.state.ups}`);
  assert.ok(p.state.calm > PACER.calm);
});

test("pacer: it does not blur the picture to reach 120, and does not touch a display it keeps up with", () => {
  const p = createPacer({ tier: "high", period: P120 });
  const log = run(p, { period: P120, cost: () => 12, seconds: 60 });
  assert.equal(changes(log), 0);
  assert.equal(p.state.scale, 1);
  const q = createPacer({ tier: "high" });
  assert.equal(changes(run(q, { period: P60, cost: () => 9, seconds: 60 })), 0);
});

test("pacer: no hunting on noisy input", () => {
  // 14 ms frames with 1.5 ms of jitter and one frame in 30 a long one (a tile upload): nothing to do.
  const p = createPacer({ tier: "high", period: P120 });
  const noise = () => (rnd() * 3 - 1.5) + (rnd() < 1 / 30 ? 12 : 0);
  assert.equal(changes(run(p, { period: P120, cost: () => 14, seconds: 120, noise })), 0);
  // On the edge (16.2 ms +- 1.5 at full scale, so a third of the frames late): one step down, then tries that back off.
  const e = createPacer({ tier: "high", period: P120 });
  const log = run(e, { period: P120, cost: (s) => 6.2 + 10 * s * s, seconds: 300, noise: () => rnd() * 3 - 1.5 });
  assert.equal(e.state.scale, 0.85);
  assert.ok(changes(log) <= 13, `changes ${changes(log)} in 5 minutes`);
  assert.ok(changes(log.filter((f) => f.t > 120000)) <= 4, "at most a try every two minutes once backed off");
});

test("pacer: a big canvas starts at 75 %, climbs when frames are cheap, and recovers when they get cheap", () => {
  const big = createPacer({ tier: "high", pixels: 2960 * 1746, period: P120 });
  assert.equal(big.step().scale, 0.75);
  assert.equal(createPacer({ tier: "high", pixels: 1480 * 873 }).step().scale, 1);
  const log = run(big, { period: P120, cost: () => 10, seconds: 30 });
  assert.equal(big.state.scale, 1);
  assert.ok(log.find((f) => f.scale === 1).t < 20000);
  // Heavy for a minute, then cheap: down to what holds, then back to full.
  const p = createPacer({ tier: "high", period: P60 });
  run(p, { period: P60, cost: (s, t) => (t < 60000 ? 10 + 16 * s * s : 4 + 6 * s * s), seconds: 60 });
  assert.equal(p.state.scale, 0.6);
  assert.equal(p.state.tier, "high");
  const more = createPacer({ tier: "high", period: P60 });
  run(more, { period: P60, cost: (s, t) => (t < 60000 ? 10 + 16 * s * s : 4 + 6 * s * s), seconds: 400 });
  assert.equal(more.state.scale, 1);
});

test("pacer: at the floor and still late, high becomes medium; medium at the floor stays; never low", () => {
  const p = createPacer({ tier: "high", period: P60 });
  const log = run(p, { period: P60, cost: (s, t, tier) => (tier === "high" ? 30 : 12), seconds: 60 });
  assert.equal(p.state.tier, "medium");
  assert.ok(log.at(-1).dt === P60);
  const q = createPacer({ tier: "high", period: P60 });
  run(q, { period: P60, cost: () => 40, seconds: 120 });
  assert.deepEqual([q.state.tier, q.state.scale], ["medium", 0.6]);
});

test("pacer: a pinned scale is respected", () => {
  const p = createPacer({ tier: "high", pixels: 2960 * 1746, period: P120 });
  assert.equal(p.pin(1).scale, 1);
  assert.equal(changes(run(p, { period: P120, cost: laptop, seconds: 60 })), 0);
  assert.equal(p.step().scale, 1);
  assert.equal(p.label(), "off");
  const off = createPacer({ tier: "high", pixels: 2960 * 1746, enabled: false });
  assert.equal(off.step().scale, 1);
  assert.equal(changes(run(off, { period: P120, cost: laptop, seconds: 30 })), 0);
  assert.equal(createPacer({ tier: "high" }).force(2).scale, 0.75);
});
