// Frame delivery as a service level (web/gfx/slo.js).
import { test } from "node:test";
import assert from "node:assert/strict";
import { SLO, burnRate, compareBurn, createSlo, due, framesToTell, minDue } from "../web/gfx/slo.js";

const T = 1000 / 60, near = (a, b, tol) => assert.ok(Math.abs(a - b) <= tol, `${a} is not within ${tol} of ${b}`);
/** `seconds` of flight where the pictures `isLate(i)` says are late take one refresh more. */
function fly(slo, seconds, isLate = () => false) { let t = 0, i = 0; while (t < seconds * 1000) { const dt = isLate(i++, t) ? 2 * T : T; const d = due(dt, T); slo.add(dt, d.due, d.late); t += dt; } }

test("pictures due and late are counted in whole refreshes of the target", () => {
  assert.deepEqual([T, 17.9, 2 * T, 100, 250].map((dt) => due(dt, T).late), [0, 0, 1, 5, 14]);
  assert.deepEqual(due(1000 / 30, T), { due: 2, late: 1 }, "a session that settles for 30 is late on half its pictures at 60");
  assert.deepEqual(due(1000 / 60, 1000 / 120), { due: 2, late: 1 }, "and at 60, on half of them at 120");
});

test("burn rate is the late share over the allowed share", () => {
  near(burnRate(1, 100), 1, 1e-9); near(burnRate(10, 100), 10, 1e-9); assert.equal(burnRate(0, 0), 0);
  const s = createSlo(); fly(s, 60); assert.equal(s.state().burn, 0); assert.equal(s.state().budgetLeft, 1); assert.deepEqual(s.state().minutes, { counted: 1, good: 1, share: 1 });
});

test("a hitch does not fire the fast window; steady lateness does, and sooner the worse it is", () => {
  const [fast] = SLO.windows, firesAt = (share) => {
    const s = createSlo(); fly(s, 60); let t = 0, k = 0;
    while (t < 60) { fly(s, 0.5, () => (k += share) % 1 < share); t += 0.5; if (s.firing(fast)) return t; }
    return null;
  };
  const hitch = createSlo(); fly(hitch, 30); hitch.add(300, 18, 17); fly(hitch, 1);
  assert.equal(hitch.firing(fast), false, "one 300 ms stall in half a minute");
  assert.equal(firesAt(0.02), null, "2 % late is a slow burn, not a fast one");
  const bad = firesAt(0.2), awful = firesAt(0.9);
  assert.ok(awful < bad && awful <= 8 && bad <= 25, `fires after ${awful} s at 90 % and ${bad} s at 20 %`);
});

test("the alert stops when the trouble does, and a new picture starts with a clean window", () => {
  const [fast] = SLO.windows, s = createSlo(); fly(s, 30, (i) => i % 2 === 0);
  assert.equal(s.firing(fast), true);
  const later = createSlo(); fly(later, 30, (i) => i % 2 === 0); fly(later, 3);
  assert.equal(later.firing(fast), false, "the short window has cleared, the long one has not");
  assert.ok(later.over(30).burn > fast.burn);
  s.mark(); assert.equal(s.firing(fast), false);
  fly(s, 1); assert.equal(s.over(30).late, 0, "what the old picture cost is not held against the new one");
  assert.ok(s.state().late > 0, "the session's own count keeps it");
});

test("too few pictures decide nothing", () => {
  assert.equal(minDue(10), 100); assert.equal(minDue(3), 334);
  const s = createSlo(); fly(s, 1, () => true); assert.equal(s.firing(SLO.windows[0]), false, "30 pictures, all late");
});

test("good minutes: a long smooth session does not hide a bad one, and one freeze spoils its minute", () => {
  const s = createSlo(); fly(s, 60.1); fly(s, 60, (i) => i % 20 === 0); fly(s, 30); s.add(400, 24, 23); fly(s, 30);
  const m = s.state().minutes; assert.equal(m.counted, 3); assert.equal(m.good, 1);
});

// Two builds whose late frames come in bunches: blocks of 5 s (300 pictures).
const seeded = (seed) => () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 2 ** 32; };
function blocks(n, burn, seed, bunch = 6) { const r = seeded(seed); return Array.from({ length: n }, () => { let late = 0; for (let i = 0; i < 300; i += bunch) if (r() < burn * 0.01) late += bunch; return { due: 300, late }; }); }

test("a build that burns faster fails, noise does not, and a short run says it is too short", () => {
  assert.equal(compareBurn(blocks(60, 1, 1), blocks(60, 3, 2)).verdict, "worse");
  assert.equal(compareBurn(blocks(60, 3, 3), blocks(60, 1, 4)).verdict, "better");
  assert.equal(compareBurn(blocks(10, 1, 5), blocks(60, 9, 6)).verdict, "too few");
  let wrong = 0; for (let k = 0; k < 40; k++) if (compareBurn(blocks(48, 1, 100 + k), blocks(48, 1, 900 + k), { draws: 400 }).verdict === "worse") wrong++;
  assert.ok(wrong <= 3, `${wrong} of 40 pairs of equal builds were called worse`);
  const clean = compareBurn(blocks(30, 0, 7), blocks(30, 0, 8)); assert.equal(clean.verdict, "same"); assert.equal(clean.b.burn, 0);
  assert.deepEqual(compareBurn(blocks(60, 1, 1), blocks(60, 3, 2)), compareBurn(blocks(60, 1, 1), blocks(60, 3, 2)), "the same answer every time");
});

test("the frames it takes to tell burn 1 from burn 2", () => {
  const n = framesToTell(1, 2); assert.ok(n > 2200 && n < 2450, String(n));
  assert.equal(framesToTell(1, 2, { bunch: 4 }), Math.ceil(4 * n) - (Math.ceil(4 * n) - framesToTell(1, 2, { bunch: 4 })));
  assert.ok(framesToTell(1, 1.25) > 10 * n, "a quarter more burn takes ten times the flying");
});
