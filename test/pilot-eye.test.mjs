// Where a pilot of a given height has the eye in the Cessna (web/aircraft/pilot-eye.js): the numbers against a calculation by hand,
// the default untouched, and a cabin that a 193 cm pilot still fits, sees and reaches. docs/pilot-eye.md has the reasoning.
import { test } from "node:test";
import assert from "node:assert/strict";
import { pilotEye, bodyAt, AVERAGE, HEIGHTS, EYE_SPREAD, SEAT_RANGE, parseLength, parseHeight, parseSitting } from "../web/aircraft/pilot-eye.js";
import { pilotFraming, viewCamera, FRAMING, cockpitFocal, cockpitBoresight } from "../web/camera.js";
import { SEAT, CORE_EYE, EYE_STATION, IN, cutoff, at } from "../web/aircraft/c172-geometry.js";
import { closeLook } from "../web/aircraft/c172-reach.js";
import { blockedInstruments } from "../web/aircraft/c172-sight.js";
import { buildData } from "../web/lab/hero/aircraft/c172/build.js";
import { fromPage } from "../web/lab/hero/aircraft/c172/lines.js";

const near = (a, b, tol, what) => assert.ok(Math.abs(a - b) <= tol, `${what}: ${a}, not within ${tol} of ${b}`);

test("with no height said, the seat, the framing and the sill are today's to the last bit", () => {
  const p = pilotEye(), f = pilotFraming();
  assert.deepEqual([p.up, p.aft, p.slide], [0, 0, 0]);
  assert.deepEqual(f, { seat: SEAT, sillTan: FRAMING.c172.sillTan, station: EYE_STATION, slide: 0 });
  assert.equal(f.seat, SEAT);
  // The survey's average man, asked for by height, is that same eye.
  near(pilotEye(AVERAGE).up, 0, 1e-12, "average, up"); near(pilotEye(AVERAGE).aft, 0, 1e-12, "average, aft");
});

test("a 193 cm pilot's eye, by hand from the survey's lines", () => {
  // Seat to eye 15.80 + 0.3681 x 193 = 86.84 cm against 80.44: 6.40 along a back that leans 10 degrees; the seat 0.50 x 17.4 = 8.7 back.
  const p = pilotEye(193);
  near(bodyAt("eye", 193), 86.84, 0.01, "seat to eye, cm");
  near(p.up * 100, 6.31, 0.01, "up, cm"); near(p.slide * 100, 8.70, 0.001, "the seat back, cm"); near(p.aft * 100, 9.81, 0.01, "the eye back, cm");
  near(p.station.wl, 28.48, 0.01, "WL"); near(p.station.fs, 49.86, 0.01, "FS"); assert.equal(p.station.bl, -9.5);
  near(p.headRoom / IN, 4.0, 0.1, "head room, in");
  // Up is up and back is back, in body axes (forward, right, down) and as the camera takes them.
  assert.ok(p.seat[0] < SEAT[0] && p.seat[2] < SEAT[2] && p.seat[1] === SEAT[1]);
  near(Math.hypot(...p.eye.map((v, i) => v - at(p.station.fs, p.station.bl, p.station.wl)[i])), 0, 1e-12, "the same place twice");
  near(Math.hypot(...p.seat.map((v, i) => v + CORE_EYE[i] - p.eye[i])), 0, 1e-12, "seat and eye agree");
});

test("a measured seat-to-eye height wins over the survey's, and only moves the eye along the back", () => {
  const known = pilotEye(193, 84), guess = pilotEye(193);
  assert.equal(known.slide, guess.slide);
  near((guess.up - known.up) * 100, 2.84 * Math.cos(10 * Math.PI / 180), 0.01, "2.84 cm shorter sitting");
  assert.ok(EYE_SPREAD.up > 0.02 && EYE_SPREAD.up < 0.025, "what the measurement removes");
});

test("nobody's head goes through the roof, and no seat leaves its rails", () => {
  for (let h = HEIGHTS[0]; h <= HEIGHTS[1]; h += 5) for (const sitting of [null, 60, 105]) {
    const p = pilotEye(h, sitting);
    assert.ok(p.headRoom >= -1e-12, `${h}: head room ${p.headRoom}`);
    assert.ok(p.slide >= SEAT_RANGE[0] && p.slide <= SEAT_RANGE[1]);
    assert.ok(p.station.fs > 38 && p.station.fs < 60 && p.station.wl > 15 && p.station.wl < 33);
  }
  assert.ok(pilotEye(500).station.fs === pilotEye(HEIGHTS[1]).station.fs && pilotEye(NaN).up === 0);
});

test("a taller pilot sees further down over the nose, and the sill follows", () => {
  const deg = (h) => Math.atan(pilotFraming(h).sillTan) * 180 / Math.PI;
  near(deg(193), cutoff(0, pilotEye(193).eye).deg, 1e-9, "from that eye");
  assert.ok(deg(160) < deg(AVERAGE) && deg(AVERAGE) < deg(193));
  // The view still holds the second row of dials from there (camera.js cockpitFocal's promise).
  const s = pilotFraming(193).station, F = cockpitFocal(1440, 900, 1, 0, s), cy = cockpitBoresight(1440, 900, F, 0, s);
  assert.ok(cy + F * (s.wl - 4.75) / (s.fs - 16.5) <= 900.001);
});

test("heights as people write them", () => {
  for (const [text, cm] of [["6'4\"", 193], ["6'4", 193], ["6 4", 193], ["6 ft 4 in", 193], ["6’4”", 193], ["193", 193], ["193 cm", 193], ["1.93 m", 193], ["1,93", 193], ["76 in", 193], ["5'9", 175.3]]) near(parseHeight(text), cm, 0.1, text);
  for (const bad of ["", "tall", "6'14", "12", "400", "-193", "6'4\" or so", null, undefined]) assert.equal(parseHeight(bad), null, String(bad));
  near(parseSitting("34 in"), 86.4, 0.05, "34 in"); assert.equal(parseSitting("193"), null); assert.equal(parseLength("0"), 0);
});

test("from a 193 cm pilot's seat every dial shows, no close look is in the way, and the headrest is clear of the head", () => {
  const full = buildData({ only: "^(cabin|wing|fuselage|panel|controls)$", detail: 0.25 }), p = pilotEye(193);
  assert.deepEqual(blockedInstruments(full.parts, fromPage(p.eye)), []);
  const seat = full.parts.find((q) => q.name === "seatL");
  assert.ok(seat.anim, "the left seat goes with its pilot");
  // Look back past either shoulder: the eye keeps 8 cm from the seat, which has slid back with it.
  const body = { eye: CORE_EYE, fwd: [1, 0, 0], right: [0, 1, 0], down: [0, 0, 1] }, cam = Object.fromEntries(Object.keys(body).map((k) => [k, new Float64Array(3)]));
  for (const h of [160, 193, 205]) for (const pitch of [-0.9, 0, 0.9]) for (const yaw of [-2.3, -1.6, 0, 1.6, 2.3]) for (const seatHeight of [-0.03, 0.03]) {
    const f = pilotFraming(h);
    viewCamera(body, { mode: "cockpit", seat: f.seat, seatHeight, yaw, pitch }, cam);
    const [x, y, z] = fromPage(cam.eye), q = seat.positions;
    let least = Infinity;
    for (let i = 0; i < q.length; i += 3) least = Math.min(least, (q[i] - f.slide - x) ** 2 + (q[i + 1] - y) ** 2 + (q[i + 2] - z) ** 2);
    assert.ok(Math.sqrt(least) > 0.08, `${h} cm, head ${yaw}/${pitch}, seat ${seatHeight}: ${Math.sqrt(least).toFixed(3)} m from the seat`);
  }
  // The close looks aim the head from that seat too: the panel's middle stays in the middle.
  for (const name of ["panel", "power", "radios"]) { const l = closeLook(name, { seat: p.seat }, 1440, 900); assert.ok([l.yaw, l.pitch, l.focal].every(Number.isFinite) && Math.abs(l.yaw) < 0.6 && l.pitch < 0 && l.pitch > -1, name); }
});

test("a 193 cm pilot's arms make up what the seat went back: the yoke is 1 cm further off at most", () => {
  const p = pilotEye(193), longer = (bodyAt("reach", 193) - bodyAt("reach", AVERAGE)) / 100;
  near(p.slide - longer, 0.010, 0.002, "the seat's travel less the arm's extra reach, m");
});
