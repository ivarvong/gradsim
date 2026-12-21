import { test } from "node:test";
import assert from "node:assert/strict";
import { MORSE_UNIT, IDENT_HZ, DME_HZ, MARKER_HZ, morse, keyedAt, identOn, markerTone, createSound } from "../web/sound.js";

const near = (a, b, tol, what) => assert.ok(Math.abs(a - b) <= tol, `${what}: ${a} is not within ${tol} of ${b}`);

// A WebAudio context with no speaker: every node takes its connections, every parameter takes its value at once.
function fakeContext() {
  const param = (v = 0) => ({ value: v, setTargetAtTime(x) { this.value = x; }, setValueAtTime(x) { this.value = x; }, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {} });
  const node = (extra = {}) => ({ connect(to) { return to; }, start() {}, stop() {}, ...extra });
  return {
    sampleRate: 8000, currentTime: 0, state: "running", destination: node(),
    createGain: () => node({ gain: param(1) }),
    createDynamicsCompressor: () => node({ threshold: param(), knee: param(), ratio: param(), attack: param(), release: param() }),
    createBiquadFilter: () => node({ type: "", frequency: param(), Q: param() }),
    createBuffer: (_, len) => ({ getChannelData: () => new Float32Array(len) }),
    createBufferSource: () => node({ buffer: null, loop: false }),
    createOscillator: () => node({ type: "", frequency: param(), detune: param(), setPeriodicWave() {} }),
    createPeriodicWave: () => ({}),
  };
}

test("an ident is International Morse at seven words a minute", () => {
  // A dot inside the localizer's 0.10 to 0.16 s (Annex 10 vol. I 3.1.3.9.4); PARIS (50 dots) about 8 times a minute.
  assert.ok(MORSE_UNIT >= 0.1 && MORSE_UNIT <= 0.16);
  near(60 / (50 * MORSE_UNIT), 8, 0.01, "words a minute");
  // C -.-. M -- K -.-: 11 + 3 + 7 + 3 + 9 = 33 units.
  const cmk = morse("CMK");
  near(cmk.length, 33 * MORSE_UNIT, 1e-12, "CMK");
  assert.equal(cmk.edges.length, 2 * 9, "nine elements");
  assert.ok(keyedAt(cmk, 0.5 * MORSE_UNIT) && !keyedAt(cmk, 3.5 * MORSE_UNIT) && keyedAt(cmk, 4.5 * MORSE_UNIT), "C: dash, gap, dot");
  assert.ok(!keyedAt(cmk, 12 * MORSE_UNIT), "the gap between letters");
  assert.ok(!keyedAt(cmk, cmk.length + 0.01) && !keyedAt(cmk, -0.01));
  // The two-letter compass locator idents (AIM 1-1-9) and the localizers' I-prefixed four.
  near(morse("FR").length, (9 + 3 + 7) * MORSE_UNIT, 1e-12, "FR");
  near(morse("IOJZ").length, (3 + 3 + 11 + 3 + 13 + 3 + 11) * MORSE_UNIT, 1e-12, "I-OJZ");
});

test("a VOR sends its ident three times in a cycle and its DME once, about every 30 s", () => {
  const cmk = morse("CMK");
  let vor = 0, dme = 0, both = 0;
  const dt = 0.01;
  for (let t = 0; t < 120; t += dt) {
    const a = identOn(cmk, "vor", 0, t), b = identOn(cmk, "vor", 0, t, true);
    vor += a ? dt : 0; dme += b ? dt : 0; both += a && b ? 1 : 0;
  }
  assert.equal(both, 0, "never together");
  const on = 21 * MORSE_UNIT;                       // the tone's time in one CMK: C 8, M 6, K 7 units
  near(vor, 12 * on, 0.05, "twelve VOR idents in 120 s");
  near(dme, 4 * on, 0.05, "four DME idents in 120 s (AIM 1-1-7: one in about 30 s)");
  // I-OJZ, the longest ident, fits its 7.5 s slot: six a minute (Annex 10 vol. I 3.1.3.9.2: "not less than six").
  const ojz = morse("IOJZ");
  let starts = 0, last = false;
  for (let t = 0; t < 120; t += 0.005) { const a = identOn(ojz, "ils", 0, t); if (a && !last) starts++; last = a; }
  const elements = [..."IOJZ"].reduce((n, c) => n + { I: 2, O: 3, J: 4, Z: 4 }[c], 0);
  assert.equal(starts, 3 * 4 * elements, "every element of twelve idents in two minutes");
});

test("a beacon keys its ident continuously and the marker's TEST plays the three patterns", () => {
  const fr = morse("FR");
  let on = 0;
  for (let t = 0; t < 100; t += 0.01) on += identOn(fr, "ndb", 0, t) ? 0.01 : 0;
  const period = fr.length + 2;                     // the tone's time in one FR: F ..-. 6 units, R .-. 5
  near(on, (100 / period) * 11 * MORSE_UNIT, 1.65, "FR's tone time in 100 s");
  assert.deepEqual(markerTone(4, 1)[0], 400);
  assert.deepEqual(markerTone(4, 3)[0], 1300);
  assert.deepEqual(markerTone(4, 5)[0], 3000);
  // The outer marker's dashes: two a second; the inner's dots: six a second.
  let edges = 0, prev = false;
  for (let t = 0; t < 1; t += 0.001) { const k = markerTone(1, t)[1]; if (k && !prev) edges++; prev = k; }
  assert.equal(edges, 2);
  edges = 0; prev = false;
  for (let t = 0; t < 1; t += 0.001) { const k = markerTone(3, t)[1]; if (k && !prev) edges++; prev = k; }
  assert.equal(edges, 6);
  // The middle marker: 95 dot-dash pairs a minute (FAA Order 8200.1D 15-1.d).
  edges = 0; prev = false;
  for (let t = 0; t < 60; t += 0.001) { const k = markerTone(2, t)[1]; if (k && !prev) edges++; prev = k; }
  near(edges, 190, 1, "dots and dashes in a minute");
  assert.deepEqual(markerTone(0, 1), [0, false]);
});

test("the headset keys each selected source's tone from the core's audio fields", () => {
  const sound = createSound({ context: fakeContext() });
  sound.stations([{ ident: "CMK", kind: "vor" }, { ident: "IHPN", kind: "ils" }, { ident: "FR", kind: "ndb" }]);
  const at = (t, ...a) => { sound.radios(t, ...a); return sound.levels(); };
  // CMK is station 1 (number 0): its first ident starts at 0 - 2.9 * 0 = 0 s with a dash.
  let l = at(0.1, 1, 0, 0, 0, 0);
  assert.ok(l.nav1 > 0 && l.nav2 === 0 && l.dme === 0 && l.marker === 0, JSON.stringify(l));
  l = at(0.1, 0, 0, 0, 0, 0);
  assert.equal(l.nav1, 0, "deselected (0): silent");
  // Its DME's ident: the fourth slot, 22.5 s, at 1350 Hz, not on the VOR's tone.
  l = at(22.6, 1, 0, 0, 1, 0);
  assert.ok(l.dme > 0 && l.nav1 === 0, JSON.stringify(l));
  l = at(5, 0, 0, 0, 0, 4);
  assert.ok(l.marker > 0 && l.markerHz === MARKER_HZ[2], JSON.stringify(l));
  assert.equal(IDENT_HZ, 1020); assert.equal(DME_HZ, 1350); assert.deepEqual(MARKER_HZ, [400, 1300, 3000]);
  // An unknown station number is silent, not an error.
  assert.equal(at(0.1, 9, 0, 0, 0, 0).nav1, 0);
});
