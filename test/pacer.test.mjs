// The frame pacer (web/gfx/pacer.js): the limiter, the display's rate, and the stepping rule, on a synthetic display.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createPacer, createRefresh, estimatePeriod, snapPeriod, divisor, divisors, PACER } from "../web/gfx/pacer.js";

let seed = 7;
const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32;
const P120 = 1000 / 120, P60 = 1000 / 60;

// A vsynced display and a GPU behind it. An animation frame comes on every refresh of `period(t)` unless the GPU is
// more than two refreshes of work behind (the browser holds the page back then). A drawn frame costs
// `cost(scale, t, tier)` ms of GPU after the work before it; the pacer is told that time from the frame's start to the
// GPU having finished it, as gfx/gputime.js would. `measure: false`: it is told nothing.
function run(pacer, { period, cost, seconds, noise = () => 0, measure = true, from = 0, gpu = { free: 0 } }) {
  const P = typeof period === "function" ? period : () => period;
  const log = [];
  let now = from, lastDraw = null;
  while (now < from + seconds * 1000) {
    const p = P(now);
    now += p;
    while (gpu.free - now > 2 * p) now += p;
    if (!pacer.vsync(now)) continue;
    const step = pacer.drawn(now);
    gpu.free = Math.max(gpu.free, now) + Math.max(0.5, cost(step.scale, now, step.tier) + noise());
    if (measure) pacer.gpu(gpu.free - now);
    log.push({ t: now, dt: lastDraw === null ? null : now - lastDraw, scale: step.scale, tier: step.tier });
    lastDraw = now;
  }
  return log;
}
const changes = (log) => log.filter((f, i) => i && (f.scale !== log[i - 1].scale || f.tier !== log[i - 1].tier)).length;
const share = (log, ms) => log.filter((f) => f.dt !== null && Math.abs(f.dt - ms) < 0.5).length / Math.max(1, log.filter((f) => f.dt !== null).length);
// The profile's laptop: about 8 ms that does not scale with pixels and 10 ms that does.
const laptop = (scale) => 8 + 10 * scale * scale;

test("pacer: the display's rate from frame intervals", () => {
  assert.equal(snapPeriod(8.4), P120);
  assert.equal(snapPeriod(16.6), P60);
  assert.equal(snapPeriod(33.3), 1000 / 30);
  assert.equal(snapPeriod(23), null);
  assert.equal(estimatePeriod([25, 16.7, 16.7, 8.3, 8.3, 16.7, 25, 16.7, 16.7, 25, 16.7, 8.3]), P120);
  assert.equal(estimatePeriod([8.3]), null);
  // A 120 Hz display under load: intervals a millisecond or two either side of 8.3 (the first pacer's 10th percentile read this as 144 Hz).
  const jittered = Array.from({ length: 120 }, () => P120 + (rnd() * 3 - 1.5));
  assert.equal(estimatePeriod(jittered), P120);
  assert.equal(estimatePeriod(Array.from({ length: 60 }, (_, i) => (i % 2 ? 2 : 1) * P120 + (rnd() * 2 - 1))), P120);
  assert.deepEqual([P120, P60, 1000 / 144, 1000 / 100, 1000 / 90, 1000 / 240].map(divisor), [2, 1, 2, 2, 1, 4]);
  assert.deepEqual(divisors(P120), [1, 2, 3, 4]);
  assert.deepEqual(divisors(P60), [1, 2]);
});

test("pacer: the estimator believes the display, not a page that cannot keep up", () => {
  // A page drawing every second refresh of a 120 Hz display, never skipping: it looks like 60 Hz, and is not believed over 120.
  const r = createRefresh(P120);
  let t = 0;
  for (let i = 0; i < 600; i++) r.sample((t += 2 * P120), false);
  assert.equal(r.period, P120);
  // Five skipped refreshes in a row that agree are the display itself: believed at once.
  for (let i = 0; i < 6; i++) r.sample((t += P60), true);
  assert.equal(r.period, P60);
  // A faster display is believed from any frames, the second time it is seen.
  for (let i = 0; i < 61; i++) r.sample((t += P120), false);
  assert.equal(r.period, P120);
  // A busy machine's frames (a few percent long, no common rate) do not move a known display.
  const busy = createRefresh(P120);
  t = 0;
  for (let i = 0; i < 300; i++) busy.sample((t += 8.73 + (rnd() - 0.5)), i % 2 === 0);
  assert.equal(busy.period, P120);
  // From nothing: the page's first frames.
  const fresh = createRefresh();
  t = 0;
  for (let i = 0; i < 7; i++) fresh.sample((t += P120 + (i % 2 ? 0.1 : -0.1)), true);
  assert.equal(fresh.period, P120);
});

test("pacer: the limiter draws on every second refresh of a 120 Hz display, exactly", () => {
  const p = createPacer({ tier: "high", period: P120 });
  const log = run(p, { period: P120, cost: () => 12, seconds: 60, noise: () => rnd() * 2 - 1 });
  assert.equal(share(log, 2 * P120), 1);
  assert.equal(changes(log), 0, "12 ms frames: nothing to change, and no try for 120");
  assert.equal(p.state.targetHz.toFixed(1), "60.0");
  assert.equal(p.every, 2);
  // Unpaced, the same frames are shown one refresh, then two, by turns.
  const off = run(createPacer({ tier: "high", period: P120, enabled: false }), { period: P120, cost: () => 12, seconds: 20, noise: () => rnd() * 2 - 1 });
  assert.ok(share(off, 2 * P120) < 0.8 && share(off, P120) > 0.2, `unpaced shares ${share(off, P120)} ${share(off, 2 * P120)}`);
});

test("pacer: 18 ms frames on a 120 Hz display become a steady 60 at 85 %", () => {
  const p = createPacer({ tier: "high", period: P120 });
  const log = run(p, { period: P120, cost: laptop, seconds: 120, noise: () => rnd() * 2 - 1 });
  const tail = log.filter((f) => f.t > 20000);
  assert.ok(share(tail, 2 * P120) > 0.97, `60 fps share ${share(tail, 2 * P120)}`);
  assert.equal(p.state.scale, 0.85);
  assert.equal(p.state.tier, "high");
  // 15.2 ms at 85 % leaves no room by the measurement: it does not try full scale again (each try is a long frame).
  assert.equal(p.state.ups, 0);
  assert.equal(changes(tail), 0);
});

test("pacer: a step up that fails is undone at once and tried again after twice as long", () => {
  // 13.4 ms at 85 % has room by the measurement; 17.2 ms at full scale does not hold.
  const p = createPacer({ tier: "high", period: P120 });
  const log = run(p, { period: P120, cost: (s) => 3.5 + 13.7 * s * s, seconds: 200, noise: () => rnd() - 0.5 });
  assert.equal(p.state.scale, 0.85);
  assert.ok(p.state.ups >= 2 && p.state.ups <= 6, `tries ${p.state.ups}`);
  assert.ok(p.state.calm > PACER.calm);
  assert.ok(share(log.filter((f) => f.t > 20000), 2 * P120) > 0.97);
});

test("pacer: 120 only for frames done well inside a refresh, at full scale; a 60 Hz display is left alone", () => {
  const cheap = createPacer({ tier: "high", period: P120 });
  const log = run(cheap, { period: P120, cost: () => 5, seconds: 60 });
  assert.equal(cheap.state.d, 1);
  assert.equal(cheap.state.scale, 1);
  assert.ok(share(log.filter((f) => f.t > 20000), P120) > 0.99);
  // 9 ms frames could reach 120 at a smaller scale: it does not blur the picture for that.
  const mid = createPacer({ tier: "high", period: P120 });
  assert.equal(changes(run(mid, { period: P120, cost: (s) => 3 + 6 * s * s, seconds: 60 })), 0);
  assert.deepEqual([mid.state.d, mid.state.scale], [2, 1]);
  const q = createPacer({ tier: "high", period: P60 });
  assert.equal(changes(run(q, { period: P60, cost: () => 9, seconds: 60 })), 0);
  assert.equal(share(run(q, { period: P60, cost: () => 9, seconds: 10, from: 60000, gpu: { free: 0 } }), P60), 1);
});

test("pacer: no hunting on noisy input", () => {
  // 12 ms frames with 1.5 ms of jitter and one frame in 30 a long one (a tile upload): nothing to do.
  const p = createPacer({ tier: "high", period: P120 });
  const noise = () => (rnd() * 3 - 1.5) + (rnd() < 1 / 30 ? 12 : 0);
  assert.equal(changes(run(p, { period: P120, cost: () => 12, seconds: 120, noise })), 0);
  // Over the edge at full scale and no room to spare below it: one step down, and it stays (each try is a long frame).
  const e = createPacer({ tier: "high", period: P120 });
  const log = run(e, { period: P120, cost: (s) => 8.5 + 10 * s * s, seconds: 300, noise: () => rnd() * 3 - 1.5 });
  assert.equal(e.state.scale, 0.85);
  assert.equal(changes(log), 1);
});

test("pacer: a big canvas starts at 75 %, climbs when frames are cheap, and recovers when they get cheap", () => {
  const big = createPacer({ tier: "high", pixels: 2960 * 1746, period: P120 });
  assert.equal(big.step().scale, 0.75);
  assert.equal(createPacer({ tier: "high", pixels: 1480 * 873 }).step().scale, 1);
  const log = run(big, { period: P120, cost: () => 10, seconds: 30 });
  assert.equal(big.state.scale, 1);
  assert.ok(log.find((f) => f.scale === 1).t < 25000);
  // Heavy for a minute, then cheap: down to what holds, then back to full.
  const p = createPacer({ tier: "high", period: P60 }), gpu = { free: 0 };
  const heavyThenCheap = (s, t) => (t < 60000 ? 0.6 + 40 * s * s : 4 + 6 * s * s);
  run(p, { period: P60, cost: heavyThenCheap, seconds: 60, gpu });
  assert.equal(p.state.scale, 0.6);
  assert.equal(p.state.tier, "high");
  run(p, { period: P60, cost: heavyThenCheap, seconds: 340, from: 60000, gpu });
  assert.equal(p.state.scale, 1);
});

test("pacer: at the floor high becomes medium; then a slower rate; never low", () => {
  const p = createPacer({ tier: "high", period: P60 });
  const log = run(p, { period: P60, cost: (s, t, tier) => (tier === "high" ? 30 : 12), seconds: 120 });
  assert.equal(p.state.tier, "medium");
  assert.equal(p.state.scale, 1, "medium climbs back to full scale a step at a time");
  assert.ok(Math.abs(log.at(-1).dt - P60) < 0.01);
  const q = createPacer({ tier: "high", period: P60 });
  const slow = run(q, { period: P60, cost: () => 28, seconds: 120 });
  assert.deepEqual([q.state.tier, q.state.d], ["medium", 2]);
  assert.ok(share(slow.filter((f) => f.t > 60000), 2 * P60) > 0.97, "28 ms frames: a steady 30, not 60 and 30 by turns");
  assert.ok(!slow.some((f) => f.tier === "low"));
});

test("pacer: a tier chosen by hand keeps its tier and scale; only the rate is paced", () => {
  const p = createPacer({ tier: "medium", period: P120, pixels: 2960 * 1746, quality: "fixed" });
  assert.equal(p.step().scale, 1);
  const log = run(p, { period: P120, cost: () => 20, seconds: 60 });
  assert.equal(changes(log), 0);
  assert.equal(p.state.d, 3);
  assert.ok(share(log.filter((f) => f.t > 30000), 3 * P120) > 0.97);
  const low = createPacer({ tier: "low", period: P120 });
  assert.equal(changes(run(low, { period: P120, cost: () => 30, seconds: 60 })), 0);
  const fixed = createPacer({ tier: "high", period: P120, pixels: 2960 * 1746 });
  assert.deepEqual([fixed.fix("medium").tier, fixed.step().scale], ["medium", 1]);
});

test("pacer: without a measurement it goes by late frames, and never tries above the base rate", () => {
  const p = createPacer({ tier: "high", period: P120 });
  const log = run(p, { period: P120, cost: laptop, seconds: 120, measure: false });
  assert.equal(p.state.scale, 0.85);
  assert.ok(share(log.filter((f) => f.t > 20000), 2 * P120) > 0.95);
  const cheap = createPacer({ tier: "high", period: P120 });
  run(cheap, { period: P120, cost: () => 4, seconds: 60, measure: false });
  assert.equal(cheap.state.d, 2);
});

test("pacer: a window dragged to another display", () => {
  // 120 Hz at 120 (cheap frames), then a 60 Hz display: frames come late with an idle GPU; it looks at the display
  // (a few refreshes let pass) and locks 60 with nothing given up.
  const p = createPacer({ tier: "high", period: P120 }), gpu = { free: 0 };
  run(p, { period: P120, cost: () => 5, seconds: 30, gpu });
  assert.equal(p.state.d, 1);
  const on60 = run(p, { period: P60, cost: () => 5, seconds: 30, from: 30000, gpu });
  assert.equal(p.periodMs, P60);
  assert.deepEqual([p.state.d, p.state.scale, p.state.tier], [1, 1, "high"]);
  assert.ok(share(on60.filter((f) => f.t > 40000), P60) > 0.99);
  // And back: the faster display is seen from its frames, and the base rate there is 60 again until 120 is earned.
  const back = run(p, { period: P120, cost: () => 12, seconds: 30, from: 60000, gpu });
  assert.equal(p.periodMs, P120);
  assert.equal(p.state.d, 2);
  assert.ok(share(back.filter((f) => f.t > 70000), 2 * P120) > 0.99);
});

test("pacer: a pinned scale is respected; off draws every frame", () => {
  const p = createPacer({ tier: "high", pixels: 2960 * 1746, period: P120 });
  assert.equal(p.pin(1).scale, 1);
  assert.equal(changes(run(p, { period: P120, cost: laptop, seconds: 60 })), 0);
  assert.equal(p.step().scale, 1);
  assert.equal(p.label(), "off");
  assert.equal(p.targetMs, null);
  assert.equal(p.every, 1);
  const off = createPacer({ tier: "high", pixels: 2960 * 1746, enabled: false });
  assert.equal(off.step().scale, 1);
  assert.equal(changes(run(off, { period: P120, cost: laptop, seconds: 30 })), 0);
  assert.equal(createPacer({ tier: "high" }).force(2).scale, 0.75);
});

test("pacer: a pause is not a frame time", () => {
  const p = createPacer({ tier: "high", period: P120 }), gpu = { free: 0 };
  run(p, { period: P120, cost: () => 12, seconds: 10, gpu });
  // Ten seconds hidden, then frames again: drawn at once, nothing counted as late.
  const log = run(p, { period: P120, cost: () => 12, seconds: 20, from: 20000, gpu });
  assert.equal(changes(log), 0);
  assert.equal(p.state.downs, 0);
  assert.ok(share(log.slice(2), 2 * P120) === 1);
});

test("fixed quality recovers 60 Hz after contention clears without resizing or probing while still slow", () => {
  const pacer = createPacer({ tier: "high", quality: "fixed", period: P60 });
  const gpu = { free: 0 };
  const slow = run(pacer, { period: P60, cost: () => 24, seconds: 12, gpu });
  assert.equal(pacer.state.d, 2);
  assert.equal(pacer.state.ups, 0);
  const fast = run(pacer, { period: P60, cost: () => 12, seconds: 4, from: slow.at(-1).t, gpu });
  assert.equal(pacer.state.d, 1);
  assert.equal(pacer.state.ups, 1);
  assert.equal(changes(slow.concat(fast)), 0);
  assert.ok(fast.every(f => f.tier === "high" && f.scale === 1));
});

test("native startup avoids the large-screen downscale and keeps automatic recovery", () => {
  const options = { tier: "high", pixels: 2560 * 1600, period: P60 };
  assert.equal(createPacer(options).state.scale, PACER.start);
  const pacer = createPacer({ ...options, startNative: true });
  assert.equal(pacer.state.scale, 1);
  run(pacer, { period: P60, cost: () => 24, seconds: 11 });
  assert.ok(pacer.state.scale < 1);
});

test("native 60 Hz retries after contention even when the half-rate GPU clocks down", () => {
  const p = createPacer({ tier: "high", period: P60, quality: "fixed" });
  const log = run(p, { period: P60, seconds: 28,
    cost: (_, t) => t < 9000 ? 27 : p.state.d === 2 ? 19 : 14 });
  assert.ok(log.some(f => f.dt > 30));
  assert.equal(share(log.filter(f => f.t > 20000), P60), 1);
  assert.ok(log.every(f => f.scale === 1 && f.tier === "high"));
});

test("full refresh never skips a frame as Chrome's 16.666 ms clock drifts from 60 Hz", () => {
  const pacer = createPacer({ tier: "high", period: P60, quality: "fixed" });
  for (let i = 0; i < 20000; i++) {
    const t = Math.round(i * 16.666 * 10) / 10;
    assert.ok(pacer.vsync(t), "skipped refresh " + i);
    pacer.drawn(t);
  }
});

test("pacer: asked for 120 it spends resolution to hold 120, and only then a slower rate", () => {
  // 4 ms fixed and 6 ms by pixels: 10 ms at full scale does not fit 8.3, 85 % (8.3) hardly, 75 % (7.4) does.
  const cost = (s) => 4 + 6 * s * s, p = createPacer({ tier: "high", pixels: 1e6, period: P120, holdHz: 100 });
  const log = run(p, { period: P120, cost, seconds: 60 }), tail = log.slice(-1200);
  assert.ok(tail.at(-1).scale < 1 && tail.at(-1).tier === "high", JSON.stringify(tail.at(-1)));
  assert.ok(share(tail, P120) > 0.95, `at 120 on ${share(tail, P120)} of frames`);
  const sixty = createPacer({ tier: "high", pixels: 1e6, period: P120 }); const l60 = run(sixty, { period: P120, cost, seconds: 60 }).slice(-600);
  assert.equal(l60.at(-1).scale, 1, "asked for nothing, it holds 60 at full scale"); assert.ok(share(l60, 2 * P120) > 0.95);
});

test("pacer: on a fast burn it steps down at once, and lateness that is not the GPU's costs no picture", () => {
  const T = P60; let burning = false; const p = createPacer({ tier: "high", pixels: 1e6, period: P60, burn: () => burning });
  let now = 0; const window = (gpu, dt = T, n = 80) => { for (let i = 0; i < n; i++) { now += dt; p.vsync(now); p.drawn(now); p.gpu(gpu); } };
  window(10, T, 300); assert.equal(p.step().scale, 1);
  window(40, 2 * T, 200); assert.equal(p.step().scale, 1, "late, but the budget is not burning fast");
  window(12, 2 * T, 60); burning = true; window(12, 2 * T, 60); assert.equal(p.step().scale, 1, "burning, with the GPU inside its interval");
  window(40, 2 * T, 40); assert.ok(p.step().scale < 1, "burning, and the GPU is behind");
});
