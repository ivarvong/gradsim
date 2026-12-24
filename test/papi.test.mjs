// The PAPI as built: unit settings and siting (AC 150/5340-30J), the colour and intensity each unit sends towards an
// eye (AC 150/5345-28H Figure 3-1 and 3.2.1), its housing, and what the sprite makes of it at a distance by day.
// Run: node --test test/
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { FT, parseRunway, papiUnits, papiSignal, papiWhiteness, papiTransition, PAPI_TRANSITION_DEG } from "../web/aids.js";
import { papiIntensity, PAPI_CONTOURS, PAPI_WHITE_OVER_RED, PAPI_NIGHT, stepFraction, FIXTURES } from "../web/gfx/photometry.js";

const world = JSON.parse(readFileSync(new URL("../web/world/world.json", import.meta.url), "utf8"));
const hpn = world.airports.find((a) => a.id === "HPN");
const rw = parseRunway(hpn.runways.find((r) => r.id === "16/34"));
const DEG = Math.PI / 180, ARCMIN = 1 / 60, NM = 1852;
const close = (a, b, eps, msg) => assert.ok(Math.abs(a - b) <= eps, `${msg ?? ""} ${a} vs ${b}`);

/** A flat runway frame as a placer: scene x east, y up, z south; the runway runs north (axis 0, 0, -1), s from end 0. */
const flat = { axis: [0, 0, -1], latLon: (s, c) => [s, c], at: (s, c, lift) => [c, lift, -s] };
const upFlat = () => [0, 1, 0];
/** The eye's offset from a placed unit when it is `dist` metres out on the unit's own axis at `elDeg` and `azDeg`. */
const from = (u, dist, elDeg, azDeg = 0) => {
  const h = dist * Math.cos(elDeg * DEG), f = h * Math.cos(azDeg * DEG), s = h * Math.sin(azDeg * DEG), v = dist * Math.sin(elDeg * DEG);
  return [0, 1, 2].map((j) => u.out[j] * f + u.side[j] * s + u.up[j] * v);
};

test("a four-box PAPI on a 3 degree path: units set 3 30, 3 10, 2 50, 2 30 from the runway outwards", () => {
  const units = papiUnits(rw, 0);
  assert.equal(units.length, 4);
  [3 + 30 / 60, 3 + 10 / 60, 2 + 50 / 60, 2 + 30 / 60].forEach((aim, i) => close(units[i].aim, aim, 1e-12, `unit ${i}`));
  // AC 150/5340-30J 7.5.4.7.1 and .2: the inboard unit 50 ft from the runway's edge, the rest 20 to 30 ft apart, in a line square to the runway.
  close(Math.abs(units[0].c) - rw.width / 2, 50 * FT, 1e-9, "inboard unit from the edge");
  for (let i = 1; i < 4; i++) { const d = Math.abs(units[i].c - units[i - 1].c) / FT; assert.ok(d >= 20 && d <= 30, `spacing ${d} ft`); assert.equal(units[i].s, units[0].s); }
  assert.ok(units.every((u) => u.c < 0), "NASR P4L: on the landing pilot's left");
  assert.ok(Math.abs(units[3].c) > Math.abs(units[0].c), "inboard first");
  // The published angle and crossing height are NASR's, not invented: 3.00 degrees and 55 ft for runway 16.
  assert.deepEqual([rw.ends[0].papi.angle, Math.round(rw.ends[0].papi.tch / FT)], [3, 55]);
});

test("colour against the eye's elevation: on the path two white and two red, and each unit turns at its own setting", () => {
  const units = papiUnits(rw, 0), u0 = units[0], d = 2 * NM;
  const at = (deg) => ({ s: u0.s - d, c: u0.c, height: u0.elevation + d * Math.tan(deg * DEG) });
  const count = (deg) => papiSignal(units, at(deg)).filter((c) => c === "white").length;
  assert.deepEqual(papiSignal(units, at(3)), ["red", "red", "white", "white"], "inboard red, outboard white: white-white-red-red read from the left of a left-hand PAPI");
  // Whites seen: 4 above 3 30, 3 between 3 10 and 3 30, 2 on the path, 1 between 2 30 and 2 50, none below 2 30.
  for (const [deg, whites] of [[3.7, 4], [3.34, 3], [3.0, 2], [2.66, 1], [2.3, 0]]) assert.equal(count(deg), whites, `${deg} degrees`);
  // Each threshold is a unit's setting, to within half the 3 minute transition, and inside it the unit is neither.
  for (const u of units) {
    const eye = (deg) => ({ s: u.s - d, c: u.c, height: u.elevation + d * Math.tan(deg * DEG) }), i = units.indexOf(u);
    assert.equal(papiSignal(units, eye(u.aim + 1.6 * ARCMIN))[i], "white");
    assert.equal(papiSignal(units, eye(u.aim - 1.6 * ARCMIN))[i], "red");
    assert.equal(papiSignal(units, eye(u.aim))[i], "transition");
  }
});

test("the transition is 3 minutes of arc at the beam's centre and 5 at its edges (28H 3.2.1 item 3)", () => {
  close(PAPI_TRANSITION_DEG, 3 * ARCMIN, 1e-15); close(papiTransition(0), 3 * ARCMIN, 1e-15);
  close(papiTransition(10), 5 * ARCMIN, 1e-15); close(papiTransition(-10), 5 * ARCMIN, 1e-15); close(papiTransition(25), 5 * ARCMIN, 1e-15);
  assert.equal(papiWhiteness(3, 3 + 2 * ARCMIN, 0), 1); assert.ok(papiWhiteness(3, 3 + 2 * ARCMIN, 10) < 1, "still turning at the edge");
  assert.equal(papiWhiteness(3, 3, 7), 0.5);
});

test("intensity: AC 150/5345-28H Figure 3-1's isocandela contours, white twice red", () => {
  assert.deepEqual(PAPI_CONTOURS.map((c) => [c.az, c.el, c.red]), [[2, 2, 15000], [4, 2.5, 10000], [6, 3, 7000], [8, 3.5, 4000], [10, 4, 2500]]);
  assert.equal(PAPI_WHITE_OVER_RED, 2);
  assert.deepEqual(FIXTURES.PAPI.cd, { white: 30000, red: 15000 });
  // Inside the first contour (a 2 degree circle) the centre's minimum; on each contour its figure, along both axes.
  for (const [az, el] of [[0, 0], [1.9, 0], [0, -1.9], [1.3, 1.3]]) assert.equal(papiIntensity(az, el), 15000);
  for (const c of PAPI_CONTOURS.slice(1)) {
    close(papiIntensity(c.az, 0), c.red, c.red * 1e-6, `azimuth ${c.az}`); close(papiIntensity(-c.az, 0), c.red, c.red * 1e-6);
    close(papiIntensity(0, c.el), c.red, c.red * 1e-6, `elevation ${c.el}`); close(papiIntensity(0, -c.el), c.red, c.red * 1e-6);
  }
  // The rounded ends: at the corner of the 20,000/10,000 cd contour's rectangle the light is below that contour's figure.
  assert.ok(papiIntensity(4, 2.5) < 10000 && papiIntensity(3.9, 0.3) > 10000);
  // Falling outwards along any ray, to nothing well outside the last contour and behind the unit.
  for (const [da, de] of [[1, 0], [0, 1], [1, 0.3], [0.5, 1]]) {
    let prev = Infinity;
    for (let r = 0; r < 30; r += 0.25) { const v = papiIntensity(da * r, de * r); assert.ok(v <= prev + 1e-9, `ray ${da},${de} at ${r}`); prev = v; }
    assert.equal(prev, 0);
  }
  assert.equal(papiIntensity(120, 0), 0); assert.equal(papiIntensity(180, 0), 0);
  assert.ok(papiIntensity(10.5, 0) > 0 && papiIntensity(10.5, 0) < 2500, "no cliff at the last contour");
});

test("day and night: the photocell's settings (28H 3.3.6, 3.3.8)", () => {
  assert.equal(stepFraction("papi", 1), 1); assert.equal(stepFraction("papi", 0), PAPI_NIGHT); assert.equal(PAPI_NIGHT, 0.05);
  let prev = 0; for (let d = 0; d <= 1; d += 0.05) { const s = stepFraction("papi", d); assert.ok(s > prev); prev = s; }
});

