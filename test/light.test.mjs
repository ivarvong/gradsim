// Slice 8, light: the eye's point-spread function and the light sprite, fixture photometry and brightness steps, street
// lights, the tone curve's night toe. Pure parts only (the GPU passes are checked by looking: shots_light.py).
import { test } from "node:test";
import assert from "node:assert/strict";
import { BEAMS, beamFactor, stepFraction, STEPS, STEP5, fixtureFor, DAY_AT_SUNRISE } from "../web/gfx/photometry.js";

test("photometry: AC 150/5345-46F beams, 1 in the main beam, a tenth on the 10 % curve, falling outside", () => {
  for (const [name, beam] of Object.entries(BEAMS)) {
    const [h0, h1, v0, v1] = beam.main, [t0, t1, u0, u1] = beam.ten;
    assert.equal(beamFactor(0.5 * (h0 + h1), 0.5 * (v0 + v1), beam), 1, name);
    if (name === "omni" || name === "given") continue;
    // On the 10 % curve straight above the main beam's centre (an ellipse through (hc, u1)).
    const f = beamFactor(0.5 * (h0 + h1), u1, beam);
    assert.ok(f > 0.06 && f < 0.16, `${name}: ${f} at the top of the 10 % curve`);
    assert.ok(beamFactor(0.5 * (h0 + h1), u1 + 5, beam) < f, name);
  }
  // The closed form a shader takes (lab/hero/lights.js) against the bisection, over a grid of directions.
  const closed = (h, v, b) => {
    const [h0, h1, v0, v1] = b.main, [t0, t1, u0, u1] = b.ten;
    const c = [0.5 * (h0 + h1), 0.5 * (v0 + v1)], w = [0.5 * (h1 - h0), 0.5 * (v1 - v0)];
    const d = [h - c[0], v - c[1]], r = Math.hypot(d[0] / w[0], d[1] / w[1]);
    if (r <= 1) return 1;
    const tc = [0.5 * (t0 + t1), 0.5 * (u0 + u1)], tw = [0.5 * (t1 - t0), 0.5 * (u1 - u0)];
    const e = [d[0] / r / tw[0], d[1] / r / tw[1]], o = [(c[0] - tc[0]) / tw[0], (c[1] - tc[1]) / tw[1]];
    const A = e[0] ** 2 + e[1] ** 2, B = o[0] * e[0] + o[1] * e[1], C = o[0] ** 2 + o[1] ** 2 - 1;
    const k10 = Math.max((-B + Math.sqrt(Math.max(B * B - A * C, 0))) / A, 1.001);
    return Math.max(Math.pow(10, -(r - 1) / (k10 - 1)), b.omni);
  };
  for (const beam of Object.values(BEAMS)) for (let h = -20; h <= 20; h += 2.5) for (let v = -5; v <= 20; v += 2.5) {
    assert.ok(Math.abs(Math.log10(closed(h, v, beam)) - Math.log10(beamFactor(h, v, beam))) < 0.02, `${h} ${v}`);
  }
});

test("photometry: night steps from JO 7110.65 for clear weather, continuous into day", () => {
  assert.equal(stepFraction("runway", 0), STEP5[0], "HIRL step 1 at night, visibility over 5 miles");
  // JO 7110.65 3-4-10: between sunrise and sunset in clear air the runway's lights are off; the PAPI is not.
  assert.equal(stepFraction("runway", 1), 0); assert.equal(stepFraction("approach", 1), 0); assert.equal(stepFraction("flasher", 1), 0);
  assert.equal(stepFraction("runway", DAY_AT_SUNRISE), 0, "off at sunrise");
  assert.ok(stepFraction("runway", DAY_AT_SUNRISE - 0.06) > STEP5[0], "on, and brighter than the night step, through twilight");
  assert.equal(stepFraction("papi", 0), STEPS.night.papi);
  assert.equal(stepFraction("papi", 1), 1, "AC 150/5345-28H 3.3.6: day mode is the full intensity of Figure 3-1");
  assert.equal(STEPS.night.papi, 0.05, "3.3.8: the lower night setting");
  let prev = 0;
  for (let d = 0; d <= DAY_AT_SUNRISE - 0.06; d += 0.01) { const s = stepFraction("approach", d); assert.ok(s > prev && s / prev < 1.1 || prev === 0); prev = s; }
  for (let d = 0, p = 1; d <= 1.0001; d += 0.002) { const s = stepFraction("runway", d); assert.ok(Math.abs(s - p) < 0.05 || d === 0, `no pop at ${d}`); p = s; }
  const hirl = fixtureFor("edge", "HIGH"), mirl = fixtureFor("edge", "MED");
  assert.equal(hirl.cd.white, 10000); assert.equal(mirl.cd.white, 125); assert.equal(hirl.beam, "hirl");
});

test("stars: Meeus's examples for sidereal time and precession; Sirius and Polaris where they are over HPN", async () => {
  const { gmst, precess, horizontal, julianDay, parseStars, temperature, blackbodyRgb } = await import("../web/gfx/stars.js");
  const { readFileSync } = await import("node:fs");
  // Meeus (1998) example 12.a: 1987 April 10, 0h UT: 13h10m46.3668s.
  assert.ok(Math.abs(gmst(julianDay(new Date(Date.UTC(1987, 3, 10)))) - (13 + 10 / 60 + 46.3668 / 3600) * 15) < 1e-5);
  // Example 21.b: theta Persei to 2028 November 13.19 TD (its proper motion applied first): 2h46m11.331s, +49 20' 54.54".
  const [a, d] = precess((2 + 44 / 60 + 11.986 / 3600) * 15 + 0.03425 * 15 / 3600 * 28.86699, 49 + 13 / 60 + 42.48 / 3600 - 0.0895 / 3600 * 28.86699, 2462088.69);
  assert.ok(Math.abs(a - (2 + 46 / 60 + 11.331 / 3600) * 15) < 2e-5 && Math.abs(d - (49 + 20 / 60 + 54.54 / 3600)) < 2e-5, `${a} ${d}`);
  const manifest = JSON.parse(readFileSync(new URL("../web/world/world.json", import.meta.url)));
  const b = readFileSync(new URL("../web/world/" + manifest.stars.file, import.meta.url));
  const cat = parseStars(b.buffer.slice(b.byteOffset, b.byteOffset + b.length));
  assert.equal(cat.count, manifest.stars.count);
  const sirius = [...cat.v].indexOf(Math.min(...cat.v)), polaris = [...cat.dec].indexOf(Math.max(...cat.dec));
  const at = julianDay(new Date("2026-11-27T03:30:00Z"));
  const p = horizontal(cat.ra[polaris], cat.dec[polaris], at, 41.0756, -73.7133);
  assert.ok(Math.abs(p.altitude - 41.0756) < 1.0 && (p.azimuth < 2 || p.azimuth > 358), `Polaris ${JSON.stringify(p)}`);
  // Sirius rises in the east-south-east before local midnight in late November.
  const s = horizontal(cat.ra[sirius], cat.dec[sirius], at, 41.0756, -73.7133);
  assert.ok(s.altitude > 0 && s.altitude < 25 && s.azimuth > 100 && s.azimuth < 150, `Sirius ${JSON.stringify(s)}`);
  // Colours: hot stars bluer than the Sun, cool ones redder.
  const blue = blackbodyRgb(temperature(-0.2)), sun = blackbodyRgb(temperature(0.65)), red = blackbodyRgb(temperature(1.6));
  assert.ok(blue[2] > blue[0] && red[0] > red[2] && Math.abs(sun[0] / sun[2] - 1) < 0.35);
});

