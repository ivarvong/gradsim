// The Cessna's arrow keys with the attitude hold (web/pilot.js stepKeyHold), measured tick by tick through the page's
// own code (scripts/feel/keys.mjs): what a key does, how soon, and what happens when it is let go. The targets are
// the audit's (lab notebook gradsim-audit-2026-12-12, plan item 5) and the owner's brief of 12 December 2026; the
// numbers they replaced are in the lab notebook, gradsim-feel-2026-12-12.
import test from "node:test";
import assert from "node:assert/strict";
import { supported } from "./support/page.mjs";

const skip = supported ? false : "this node cannot replace a module (module.registerHooks)";
const K = supported ? await import("../scripts/feel/keys.mjs") : null;

test("a held roll key: a degree of bank inside 200 ms, five inside 450 ms, and under a degree more after the key is up", { skip }, () => {
  for (const code of ["ArrowRight", "ArrowLeft"]) {
    const r = K.trial(code, 700);
    console.log(`keys, ${code} held 700 ms at ${r.kias} KIAS: 0.05 deg ${r.ms005} ms, 1 deg ${r.ms1} ms, 5 deg ${r.ms5} ms, ${r.atUp} deg at key-up, run-on ${r.runOn} deg, ${r.end} deg 2.5 s later`);
    assert.ok(r.kias >= 62 && r.kias <= 68, `flown at the approach speed (${r.kias})`);
    assert.ok(r.ms005 !== null && r.ms005 <= 60, `the aircraft answers within 60 ms (${r.ms005})`);
    assert.ok(r.ms1 !== null && r.ms1 <= 200, `1 degree within 200 ms (${r.ms1})`);
    assert.ok(r.ms5 !== null && r.ms5 <= 450, `5 degrees within 450 ms (${r.ms5})`);
    assert.ok(r.runOn < 1, `the bank grows less than a degree after key-up (${r.runOn})`);
    assert.ok(Math.abs(r.end - r.atUp) < 1.5, `and stays where it was left (${r.atUp} at key-up, ${r.end} later)`);
  }
});

test("a held pitch key: the nose answers at once, moves at a rate a hand can stop, and stops when the key is up", { skip }, () => {
  for (const code of ["ArrowDown", "ArrowUp"]) {
    const r = K.trial(code, 700);
    console.log(`keys, ${code} held 700 ms at ${r.kias} KIAS: 0.05 deg ${r.ms005} ms, 1 deg ${r.ms1} ms, ${r.atUp} deg at key-up, run-on ${r.runOn} deg, ${r.end} deg 2.5 s later`);
    assert.ok(r.ms005 !== null && r.ms005 <= 100, `the nose moves within 100 ms (${r.ms005})`);
    assert.ok(r.ms1 !== null && r.ms1 <= 400, `1 degree within 400 ms (${r.ms1})`);
    assert.ok(r.atUp > 2 && r.atUp < 6, `0.7 s of key is a few degrees, not a zoom (${r.atUp})`);
    assert.ok(r.runOn < 1, `under a degree more after key-up (${r.runOn})`);
    assert.ok(Math.abs(r.end - r.atUp) < 1, `and the attitude is held (${r.atUp} at key-up, ${r.end} later)`);
  }
});

test("a tap is a small change in proportion to its length, and the change stays", { skip }, () => {
  const roll = [70, 150, 300].map((ms) => K.trial("ArrowRight", ms)), pitch = [70, 150, 300].map((ms) => K.trial("ArrowDown", ms));
  console.log(`keys, taps of 70/150/300 ms: bank ${roll.map((r) => r.end).join("/")} deg, pitch ${pitch.map((r) => r.end).join("/")} deg (2.5 s after)`);
  assert.ok(Math.abs(roll[0].end) < 0.6, `a 70 ms brush of the roll key leaves the wings level (${roll[0].end})`);
  assert.ok(roll[1].end > 0.5 && roll[1].end < 2.5, `150 ms is about a degree of bank (${roll[1].end})`);
  assert.ok(roll[2].end > roll[1].end + 1 && roll[2].end < 6, `300 ms is a few (${roll[2].end})`);
  assert.ok(pitch[0].end >= 0 && pitch[0].end < pitch[1].end && pitch[1].end < pitch[2].end, `longer pitch taps are larger (${pitch.map((r) => r.end)})`);
  assert.ok(pitch[2].end > 0.5 && pitch[2].end < 2, `300 ms of pull is about a degree (${pitch[2].end})`);
});

test("a reversal answers as fast as a first input", { skip }, () => {
  const r = K.reversal(500);
  console.log(`keys, right 500 ms then left: rolling ${r.rateAtReversal} deg/s at ${r.bankAtReversal} deg; the rate changes sign in ${r.msRateSign} ms, 1 deg back in ${r.ms1Back} ms, overshoot ${r.overshoot} deg`);
  assert.ok(r.rateAtReversal > 10, "it was rolling right");
  assert.ok(r.msRateSign !== null && r.msRateSign <= 150, `the roll stops and turns round within 150 ms (${r.msRateSign})`);
  assert.ok(r.ms1Back !== null && r.ms1Back <= 300, `a degree back the other way within 300 ms (${r.ms1Back})`);
  assert.ok(r.overshoot < 1.5, `it does not run on past the reversal (${r.overshoot})`);
});

test("hands off after a roll input, no spiral: thirty seconds later the bank is where it was left", { skip }, () => {
  const r = K.handsOff(30, 1100);
  console.log(`keys, right 1.1 s then hands off 30 s: ${r.bankAtUp} deg at key-up, ${r.bank} deg bank and ${r.pitch} deg pitch at 30 s, largest bank ${r.maxBank}; [s, bank, pitch, KIAS, ft] ${JSON.stringify(r.samples)}`);
  assert.ok(r.bankAtUp > 15 && r.bankAtUp < 35, `a second of key is a turn's bank (${r.bankAtUp})`);
  assert.ok(Math.abs(r.bank - r.bankAtUp) < 3, `the bank is held (${r.bankAtUp} then ${r.bank})`);
  assert.ok(r.maxBank < r.bankAtUp + 3, `and never grew (${r.maxBank})`);
  for (const [s, , pitch] of r.samples) assert.ok(Math.abs(pitch - r.samples[0][2]) < 3, `the nose did not drop (${pitch} deg at ${s} s)`);
});

test("the down arrow held stalls the aircraft, at idle and with power, and letting go recovers it", { skip }, () => {
  const idle = K.stall(0, 8), power = K.stall(1, 3);
  console.log(`keys, a stall held 8 s at idle ${JSON.stringify(idle)}; 3 s at full power ${JSON.stringify(power)}`);
  assert.ok(idle.most.stick > 0.99, `the yoke goes to its stop (${idle.most.stick})`);
  for (const r of [idle, power]) {
    assert.ok(r.most.alpha > 17, `past the angle the wing holds (${r.most.alpha})`);
    assert.ok(r.most.bank < 10, `with the feet on the ball no wing drops at the break (${r.most.bank})`);
    assert.ok(r.breaks !== null && r.breaks < 6, `flying again within seconds of letting go (${r.breaks} s)`);
    assert.ok(!r.after.warning && r.after.lostFt < 350, `and out of it (${r.after.lostFt} ft)`);
  }
});

test("a commercial pilot's steep turn: 50 degrees of bank stays when the key is let go", { skip }, () => {
  const r = K.steepTurn(50);
  console.log(`keys, right to 50 deg then hands off: ${r.lo} to ${r.hi} deg over ten seconds`);
  assert.ok(r.lo > 48 && r.hi < 55, `held within the standard's 5 degrees (${r.lo} to ${r.hi})`);
});
