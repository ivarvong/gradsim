// Slice 8, light: the eye's point-spread function and the light sprite, fixture photometry and brightness steps, street
// lights, the tone curve's night toe. Pure parts only (the GPU passes are checked by looking: shots_light.py).
import { test } from "node:test";
import assert from "node:assert/strict";
import { ciePsf, haloPsf, coreFraction, psfIntegral, sprite, HALO_PEAK, SPRITE_MAX } from "../web/gfx/glare.js";
import { BEAMS, beamFactor, stepFraction, STEPS, STEP5, fixtureFor, DAY_AT_SUNRISE } from "../web/gfx/photometry.js";
import { groundIlluminance, relativeIntensity, LUMINAIRES } from "../web/gfx/streetlights.js";
import { filmic, toeFor, MAX_EXPOSURE } from "../web/gfx/tone.js";
import { railLights } from "../web/layers/lights.js";

test("glare: the CIE 135 point-spread function integrates to about 1 and falls steeply", () => {
  const total = psfIntegral((t) => ciePsf(t));
  assert.ok(total > 0.98 && total < 1.1, `integral ${total}`);
  // Most of the light within a tenth of a degree, nearly all within a degree (the eye's PSF, not a disc).
  const within = (deg) => psfIntegral((t) => ciePsf(t), deg) / total;
  assert.ok(within(0.1) > 0.6 && within(1) > 0.9, `${within(0.1)} ${within(1)}`);
  assert.ok(Math.abs(coreFraction() - psfIntegral((t) => ciePsf(t) - haloPsf(t))) < 0.01, "the core term's closed-form share");
  let prev = Infinity;
  for (let t = 0.001; t < 30; t *= 1.2) { const v = ciePsf(t); assert.ok(v < prev); prev = v; }
});

test("glare: a dim light is a point with all its light; a bright one keeps its halo's first pixel and grows slowly, within its sprite", () => {
  const pix = 0.055;                                 // degrees per pixel, 1280 px over 70 degrees
  const dim = sprite(1e-7, pix, 0.6);
  assert.equal(dim.s, 1);
  // The display can show it, so the core carries every lumen and nothing is left for a painted halo: the viewer's own eye spreads it.
  assert.equal(dim.rest, 0); assert.equal(dim.shown, dim.corePeak); assert.equal(dim.haloAt(3), 0);
  assert.ok(Math.abs(dim.corePeak * 2 * Math.PI * 0.6 ** 2 * (pix * Math.PI / 180) ** 2 - 1e-7) < 1e-18, "the core's integral is the light");
  // A light the core cannot show: the halo is the PSF of what was clipped, not of the whole.
  const mid = sprite(2e-5, pix, 0.6);
  assert.ok(mid.corePeak > mid.shown && mid.rest > 0 && mid.rest < 2e-5 && mid.s === 1);
  assert.ok(Math.abs(mid.haloAt(3) - mid.rest * haloPsf(3 * pix)) < 1e-12, "physical below the halo's limit");
  const a = sprite(1e-3, pix, 0.6), b = sprite(1e-1, pix, 0.6);
  assert.ok(Math.abs(a.haloAt(1) - HALO_PEAK) < 1e-9 && Math.abs(b.haloAt(1) - HALO_PEAK) < 1e-9, "the first pixel held at HALO_PEAK");
  assert.ok(b.haloAt(8) > a.haloAt(8) && b.radius >= a.radius && b.radius <= SPRITE_MAX);
  // 100 times the light: the far halo grows by about its square root (Stevens's exponent for a point source), not 100 times.
  const ratio = b.haloAt(12) / a.haloAt(12);
  assert.ok(ratio > 5 && ratio < 20, `far halo ratio ${ratio}`);
  // Twice the pixel density (a phone at 2x): the halo is the same angle, so twice the pixels.
  const fine = sprite(1e-3, pix / 2, 0.6);
  assert.ok(Math.abs(fine.haloAt(8) / a.haloAt(4) - 1) < 0.25, "same halo at the same angle");
});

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
  // The GLSL closed form (BEAM_GLSL) against the bisection, over a grid of directions.
  const glsl = (h, v, b) => {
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
    assert.ok(Math.abs(Math.log10(glsl(h, v, beam)) - Math.log10(beamFactor(h, v, beam))) < 0.02, `${h} ${v}`);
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

test("RAIL: five flashers on the extended centreline, 1,600 to 2,400 ft out, sequenced towards the threshold", () => {
  const rw = { length: 2000, ends: [{ approachLights: "MALSR", threshold: 0 }, { approachLights: null, threshold: 0 }] };
  const r = railLights(rw);
  assert.equal(r.length, 5);
  assert.deepEqual(r.map((l) => Math.round(-l.s / 0.3048)), [2400, 2200, 2000, 1800, 1600]);
  // Each flashes later than the one before it (phase falls): the sequence runs towards the runway.
  for (let i = 1; i < 5; i++) assert.ok(r[i].flash.phase < r[i - 1].flash.phase);
});

test("street lights: about 3 lux along a residential street, nothing above the horizontal from a full-cutoff head", () => {
  let s = 0, n = 0;
  for (let x = 0; x <= 35; x += 0.5) { s += groundIlluminance(x, "street") + groundIlluminance(70 - x, "street"); n++; }
  const avg = s / n;
  assert.ok(avg > 2.5 && avg < 4.5, `average ${avg} lux (IES RP-8 local streets: 3 to 4)`);
  assert.equal(relativeIntensity(95, "street"), 0);
  assert.ok(relativeIntensity(95, "streetDrop") > 0 && relativeIntensity(95, "streetDrop") <= LUMINAIRES.streetDrop.up);
  assert.equal(relativeIntensity(70, "street"), 1);
});

// 12 December 2026: the curve is AgX with the day's look (tone.js filmic); the look, not PBR Neutral's toe, is what
// relaxes at night.
test("tone: the day's look (contrast, saturation) is whole by day and relaxes as rods take over", () => {
  assert.ok(toeFor(1e-4) > 0.999, "daylight exposure: the whole look");
  assert.ok(toeFor(MAX_EXPOSURE) < 0.3, `dark-adapted: ${toeFor(MAX_EXPOSURE)}`);
  for (const look of [0, 0.3, 1]) { let prev = -1; for (let x = 0; x < 4; x += 0.002) { const y = filmic([x, x, x], look)[0]; assert.ok(y >= prev - 1e-9); prev = y; } }
  // Moonlit ground at the night key 0.03: under the day's contrast it is near black; the night's curve keeps it readable.
  assert.ok(filmic([0.03, 0.03, 0.03], 1)[0] < 0.012 && filmic([0.03, 0.03, 0.03], toeFor(MAX_EXPOSURE))[0] > 0.025);
  // And the night has less colour: the same green is nearer grey.
  const sat = (c) => 1 - Math.min(...c) / Math.max(...c);
  assert.ok(sat(filmic([0.02, 0.05, 0.02], toeFor(MAX_EXPOSURE))) < sat(filmic([0.02, 0.05, 0.02], 1)));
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

test("water: the JONSWAP wave trains carry about the Cox-Munk slope variance; reflector heights and the mask agree with NHD", async () => {
  const { waveTrains, slopeVariance } = await import("../web/layers/water.js");
  const { trains, peakWavelength } = waveTrains(2, 2000);
  assert.ok(peakWavelength > 0.8 && peakWavelength < 3, `peak wavelength ${peakWavelength} m for 2 m/s over 2 km`);
  const variance = trains.reduce((s, w) => s + 0.5 * (w.amp * w.k) ** 2, 0);
  // The resolved trains hold part of the total mean-square slope (the rest is capillary: Cox-Munk keeps it).
  assert.ok(variance > 0.1 * slopeVariance(2) && variance < slopeVariance(2), `trains ${variance}, Cox-Munk ${slopeVariance(2)}`);
  for (const w of trains) assert.ok(Math.abs(w.omega ** 2 - 9.81 * w.k) < 1e-9, "deep-water dispersion");
  const { distanceToWater } = await import("../web/gfx/glitter.js");
  const r = new Uint8Array(25); r[12] = 1;
  const dist = distanceToWater(r, 5);
  assert.equal(dist[12], 0); assert.equal(dist[13], 1); assert.ok(Math.abs(dist[18] - 4 / 3) < 1e-6);
});

test("sky glow: brighter towards New York City and the towns than towards the north, mean 1 over the horizon", async () => {
  const { glowByAzimuth, GLOW_BINS } = await import("../web/gfx/skyglow.js");
  const t = glowByAzimuth(null, null, 41.0756, -73.7133, () => 0);
  const mean = t.reduce((s, x) => s + x, 0) / GLOW_BINS;
  assert.ok(Math.abs(mean - 1) < 1e-6);
  const at = (az) => t[Math.floor(az / 360 * GLOW_BINS)];
  assert.ok(at(215) > 3 * at(0), `towards NYC ${at(215)}, north ${at(0)}`);
  assert.ok(Math.min(...t) > 0.3, "never dark");
});

test("adaptation: the daylight degree by day, Hunt's as the light goes; a white lamp stays warm white and a red stays red at every hour", async () => {
  const { createLightModel, adaptationDegree, huntD, ADAPTATION, luminance } = await import("../web/gfx/light.js");
  const { SCENE_REFLECTANCE } = await import("../web/gfx/tone.js");
  const { COLOURS } = await import("../web/layers/lights.js");
  // The degree: capped by day (the same number in any daylight, so a day frame does not move), falling with the light.
  for (const LA of [103, 600, 2000, 4000, 20000]) assert.equal(adaptationDegree(LA), ADAPTATION);
  assert.ok(Math.abs(huntD(1) - 1 / 3) < 1e-12 && Math.abs(huntD(8) - 0.5) < 1e-12);
  let last = 1;
  for (const LA of [100, 4.3, 3.7, 0.69, 0.12, 0.017, 1e-3, 0]) { const D = adaptationDegree(LA); assert.ok(D < last && D >= 0, `D ${D} at ${LA}`); last = D; }
  assert.ok(adaptationDegree(0.69) > 0.28 && adaptationDegree(0.69) < 0.34 && adaptationDegree(1e-3) < 0.05);
  const L = createLightModel();
  const at = (alt) => L.at({ sun: { altitude: alt, azimuth: 240 }, moon: { altitude: -30, azimuth: 0 }, moonRadius: 0.26 }, 150, 1);
  // By day the adapting luminance is far over the cap's 4.4 cd/m2, so the gains are those of the daylight degree exactly.
  for (const alt of [50, 26, 10]) assert.ok(at(alt).horizontal * SCENE_REFLECTANCE / Math.PI > 103, `daylight at ${alt}`);
  const sat = (c) => 1 - Math.min(...c) / Math.max(...c);
  const day = at(40).white, white0 = COLOURS.white.map((x, i) => x * day[i]);
  for (const alt of [5, 2, 0, -2, -4, -6, -8, -12, -30]) {
    const w = at(alt).white, white = COLOURS.white.map((x, i) => x * w[i]), red = COLOURS.red.map((x, i) => x * w[i]);
    // Aviation white: red over green over blue (white to warm), never green over red, and its blue never under 0.6
    // of what daylight shows (an amber is 0.1).
    assert.ok(white[0] > white[1] && white[1] > white[2], `white at ${alt}: ${white.map((x) => x.toFixed(2))}`);
    assert.ok(white[2] / white[0] > 0.6 * white0[2] / white0[0], `white keeps its blue at ${alt}: ${white.map((x) => x.toFixed(2))}`);
    assert.ok(sat(red) > 0.9 && red[0] > 4 * red[1], `red at ${alt}`);
    assert.ok(Math.abs(luminance(w) - 1) < 1e-9);
  }
});

test("twilight: with the Sun down the zenith and the light on the ground are blue, not purple", async () => {
  const { createLightModel } = await import("../web/gfx/light.js");
  const L = createLightModel(), R = Math.PI / 180;
  const xy = (c) => { const X = 0.4124 * c[0] + 0.3576 * c[1] + 0.1805 * c[2], Y = 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2], Z = 0.0193 * c[0] + 0.1192 * c[1] + 0.9505 * c[2]; return [X / (X + Y + Z), Y / (X + Y + Z)]; };
  for (const alt of [-2, -4]) {
    const zen = L.model.radiance(0.15, [0, 1, 0], [Math.cos(alt * R), Math.sin(alt * R), 0], 12), [x, y] = xy(zen);
    // A blue lies on or above the line y = x - 0.015 here; a purple well under it. (The single-wavelength ozone
    // coefficients gave 0.286, 0.237 at -4 degrees: atmosphere.js.)
    assert.ok(x > 0.22 && x < 0.27 && y > x - 0.015, `zenith at ${alt}: ${x.toFixed(3)}, ${y.toFixed(3)}`);
    assert.ok(zen[2] > zen[1] && zen[1] > zen[0], `zenith rgb at ${alt}: ${zen.map((v) => v.toExponential(2))}`);
    const l = L.at({ sun: { altitude: alt, azimuth: 240 }, moon: { altitude: -30, azimuth: 0 }, moonRadius: 0.26 }, 150, 0);
    assert.ok(l.skyE[2] > l.skyE[1] && l.skyE[1] > l.skyE[0], `sky light at ${alt}`);
  }
});
