// The rendering foundation's pure parts: tone curve, exposure, adaptation, the atmosphere, the Moon, the season,
// noise, the frame-time statistics, the material texture and the scene-to-grid map.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { filmic, srgb, displayKey, exposureFor, adapt, adaptationTime, KEY, MAX_EXPOSURE, MID_GREY, SCENE_REFLECTANCE } from "../web/gfx/tone.js";
import { skyModel, atmosphere, transmittanceUv, transmittanceRMu, RG, RT } from "../web/gfx/atmosphere.js";
import { phaseAngle, illuminatedFraction, moonIlluminance } from "../web/gfx/moon.js";
import { createLightModel, direction, whiteGains, luminance } from "../web/gfx/light.js";
import { season, dayOfYear } from "../web/gfx/season.js";
import { detailTexture, hash, fbm } from "../web/gfx/noise.js";
import { intervalStats, frameTimes, frameProfile } from "../web/gfx/frametime.js";
import { chooseTier, deviceClass, TIERS, effectiveTier } from "../web/gfx/quality.js";
import { createGovernor, ladder, GOVERNOR } from "../web/gfx/governor.js";
import { defaultView } from "../web/camera.js";
import { coverageThreshold } from "../web/layers/clouds.js";
import { createSky } from "../web/sky.js";
import { parseTile, localFrame } from "../web/world.js";
import { gridFit } from "../web/render.js";
import { coverComposition, COMPOSITION, NLCD } from "../web/surroundings.js";

const dir = new URL("../web/world/", import.meta.url);
const manifest = JSON.parse(readFileSync(new URL("world.json", dir), "utf8"));
const buf = (name) => { const b = readFileSync(new URL(name, dir)); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); };

// 12 December 2026: the curve is AgX with the day's look (tone.js filmic), not Khronos PBR Neutral, whose toe put
// mid-grey at 0.14 and a sunlit canopy (0.07) at 0.03 (the audit's dark, flat daylight). The expectations are the new
// curve's: mid-grey at the display's middle, a toe that keeps the shadows, the same no-clip bound.
test("tone curve: monotonic, mid-grey to the display's middle, nothing clipped below 44 times mid-grey", () => {
  let prev = -1;
  for (let x = 0; x <= 64; x += 0.01) {
    const y = filmic([x, x, x])[0];
    // (The sigmoid is a polynomial fit: under the look's absence it is level to 5e-6 at its very top.)
    assert.ok(y >= prev - 1e-5, `not monotonic at ${x}`);
    assert.ok(y <= 1, `over 1 at ${x}`);
    prev = y;
  }
  for (const look of [0, 0.3, 1]) { prev = -1; for (let x = 0; x <= 16; x += 0.002) { const y = filmic([x, x, x], look)[0]; assert.ok(y >= prev - 1e-5, `look ${look}: not monotonic at ${x}`); prev = y; } }
  const mid = filmic([MID_GREY, MID_GREY, MID_GREY])[0];
  assert.equal(Math.round(srgb(mid) * 255), 127, "mid-grey 0.18 shows at the display's middle");
  assert.equal(filmic([0, 0, 0])[0], 0);
  // A sunlit summer canopy (luminance 0.07 at the day's exposure) and a sunlit white (1.0): the tonal range of a day.
  const code = (x) => Math.round(srgb(filmic([x, x, x])[0]) * 255);
  assert.ok(code(0.07) > 60 && code(0.07) < 75 && code(1) > 215 && code(1) < 230, `${code(0.07)} and ${code(1)}`);
  // Scene values up to 8 (44 x mid-grey, 5.5 stops above it) stay below the last 8-bit code: no clipping.
  assert.ok(srgb(filmic([8, 8, 8])[0]) * 255 < 254.5);
  // Hue kept: a saturated red stays red-dominant at 3 times overexposure.
  const red = filmic([3, 0.4, 0.2]);
  assert.ok(red[0] > red[1] && red[1] > red[2]);
  // sRGB: the standard's breakpoint and end points.
  assert.equal(srgb(0), 0); assert.ok(Math.abs(srgb(1) - 1) < 1e-12);
  assert.ok(Math.abs(srgb(0.0031308) - 12.92 * 0.0031308) < 1e-9);
});

test("exposure: incident metering by day, darker keys at night, the dark-adaptation limit", () => {
  // By day the scene's mean reflector shows at mid-grey.
  for (const E of [100000, 50000, 2000]) {
    const L = SCENE_REFLECTANCE * E / Math.PI;
    assert.ok(Math.abs(exposureFor(E) * L - MID_GREY) < 1e-9, `E ${E}`);
  }
  // Brighter light, smaller exposure; never above the limit.
  let prev = Infinity;
  for (let lg = -4; lg <= 5.2; lg += 0.05) {
    const e = exposureFor(10 ** lg);
    assert.ok(e <= prev + 1e-12 && e <= MAX_EXPOSURE);
    prev = e;
  }
  assert.equal(exposureFor(0.01), MAX_EXPOSURE);
  assert.equal(displayKey(10), KEY.photopic); assert.equal(displayKey(0.001), KEY.scotopic);
  assert.ok(displayKey(0.1) > KEY.scotopic && displayKey(0.1) < KEY.photopic);
});

test("adaptation: smooth towards the target with the rod-cone time constant, at once for big jumps", () => {
  assert.equal(adapt(null, 2, 0.016, 100), 2);
  assert.equal(adapt(1, 64, 0.016, 100), 64, "6 stops: snap");
  const tau = adaptationTime(1000);
  assert.ok(Math.abs(tau - 0.1) < 0.001, "cones in daylight");
  assert.ok(Math.abs(adaptationTime(0) - 0.4) < 1e-12, "rods in the dark");
  const half = adapt(1, 2, tau * Math.LN2, 1000);
  assert.ok(Math.abs(Math.log2(half) - 0.5) < 1e-9, "half the way (in stops) after tau ln 2");
});

const model = skyModel(atmosphere());
const sunAt = (alt, az = 180) => direction({ altitude: alt, azimuth: az });

test("sky: zenith bluer than the horizon at noon, the Sun reddens as it sets, the table mapping inverts", () => {
  const sun = sunAt(28);
  const zen = model.radiance(0.1, [0, 1, 0], sun), hor = model.radiance(0.1, direction({ altitude: 1, azimuth: 0 }), sun);
  assert.ok(zen[2] / zen[0] > hor[2] / hor[0], `zenith b/r ${zen[2] / zen[0]} vs horizon ${hor[2] / hor[0]}`);
  assert.ok(zen[2] > zen[1] && zen[1] > zen[0], "a blue sky");
  let prev = 0;
  for (const alt of [60, 30, 15, 8, 4, 2]) {
    const T = model.sunTransmittance(0.1, Math.sin(alt * Math.PI / 180)), redness = T[0] / T[2];
    assert.ok(redness > prev, `Sun at ${alt} degrees: red/blue ${redness}`);
    prev = redness;
  }
  assert.deepEqual(model.sunTransmittance(0.1, -0.2), [0, 0, 0], "below the horizon, no beam");
  for (const [r, mu] of [[RG + 0.1, 0.5], [RG + 3, -0.05], [RT - 1, 0.9]]) {
    const [u, v] = transmittanceUv(r, mu), [r2, mu2] = transmittanceRMu(u, v);
    assert.ok(Math.abs(r2 - r) < 1e-6 && Math.abs(mu2 - mu) < 1e-6, `${r} ${mu}`);
  }
});

test("daylight: illuminance on the ground in the measured range for a clear sky", () => {
  const lights = createLightModel();
  const at = (alt) => lights.at({ sun: { altitude: alt, azimuth: 180 }, moon: { altitude: -30, azimuth: 0 }, moonRadius: 0.26 }, 100);
  // A clear sky with the Sun 28 degrees up gives tens of kilolux on a horizontal surface; at sunset hundreds of lux.
  const noon = at(28).horizontal, low = at(0.5).horizontal, dusk = at(-6).horizontal;
  assert.ok(noon > 35000 && noon < 70000, `noon ${noon}`);
  assert.ok(low > 200 && low < 3000, `Sun on the horizon ${low}`);
  assert.ok(dusk > 0.5 && dusk < 30, `civil dusk ${dusk} (measured about 3 lux; this model is brighter, see the README)`);
  // The beam carries most of the light at noon, the sky all of it after sunset.
  assert.ok(luminance(at(28).sunE) * Math.sin(28 * Math.PI / 180) > luminance(at(28).skyE));
  // Adaptation gains: none for the reference daylight, luminance kept.
  const g = whiteGains([1, 1, 1], [1, 1, 1]);
  assert.deepEqual(g.map((x) => Math.round(x * 1e9) / 1e9), [1, 1, 1]);
  assert.ok(Math.abs(luminance(whiteGains([0.4, 0.3, 1], [1, 1, 1])) - 1) < 1e-12);
});

test("the Moon's phase from the Sun and Moon directions matches the vendored ephemeris", () => {
  const world = { ephemerisBytes: buf(manifest.ephemeris.file) };
  const sky = createSky(world.ephemerisBytes, manifest.ephemeris);
  for (const iso of ["2026-11-27T03:30:00Z", "2026-12-01T06:00:00Z", "2026-12-09T15:00:00Z", "2027-01-03T12:00:00Z", "2027-02-20T20:00:00Z"]) {
    const s = sky.at(new Date(iso), 41.067, -73.708, 100);
    // Use true altitudes: refraction lifts each body by a different amount and would bend the angle between them.
    const sun = direction({ altitude: s.sun.trueAltitude, azimuth: s.sun.azimuth }), moon = direction({ altitude: s.moon.trueAltitude, azimuth: s.moon.azimuth });
    const k = illuminatedFraction(phaseAngle(sun, moon));
    assert.ok(Math.abs(k - s.illuminated) < 0.01, `${iso}: ${k} against ${s.illuminated}`);
  }
  // Brightness: about 0.3 lux at full Moon (Krisciunas and Schaefer 1991), a tenth of it at quarter.
  assert.ok(Math.abs(moonIlluminance(0) - 0.313) < 0.01);
  assert.ok(moonIlluminance(90) / moonIlluminance(0) > 0.06 && moonIlluminance(90) / moonIlluminance(0) < 0.12);
});

test("season: bare trees and browning grass on 26 November, full leaf in July, colour in October", () => {
  const nov = season(new Date("2026-11-26T16:00:00Z")), jul = season(new Date("2026-07-15T16:00:00Z")), oct = season(new Date("2026-10-18T16:00:00Z"));
  assert.equal(nov.leaf, 0);
  assert.ok(nov.grass > 0.2 && nov.grass < 0.8, `grass ${nov.grass}`);
  assert.equal(jul.leaf, 1); assert.equal(jul.autumn, 0); assert.equal(jul.grass, 1);
  assert.ok(oct.leaf > 0.9 && oct.autumn > 0.7);
  assert.equal(dayOfYear(new Date("2026-01-01T00:00:00Z")), 1);
  assert.equal(dayOfYear(new Date("2026-12-31T23:00:00Z")), 365);
});

test("noise: deterministic, in range, and the cloud cover is what was asked for", () => {
  const a = detailTexture(64), b = detailTexture(64);
  assert.deepEqual(a, b);
  // The same bytes on every machine and every run (integer hashing, no Math.random): a recorded digest.
  assert.equal(createHash("sha256").update(a).digest("hex").slice(0, 16), "aa1cee7723f193dd");
  for (let k = 0; k < 1000; k++) { const h = hash(k, -k, 3); assert.ok(h >= 0 && h < 1); }
  assert.ok(Math.abs(fbm(0.1, 0.2, 8, 5, 1) - fbm(1.1, 0.2, 8, 5, 1)) < 1e-12, "tileable");
  const full = detailTexture(256);
  const lo = coverageThreshold(full, 256, 0.2), hi = coverageThreshold(full, 256, 0.6);
  assert.ok(lo > hi, "more cover, lower threshold");
});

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

test("quality: the URL wins, no float targets means low, a phone medium, otherwise high", () => {
  assert.equal(chooseTier({ param: "low", hdr: true, coarsePointer: false }), "low");
  assert.equal(chooseTier({ param: "bogus", hdr: false, coarsePointer: false }), "low");
  assert.equal(chooseTier({ param: null, hdr: true, coarsePointer: true }), "medium");
  assert.equal(chooseTier({ param: null, hdr: true, coarsePointer: false }), "high");
  assert.ok(TIERS.low.msaa === 0 && TIERS.low.bloom === 0 && TIERS.high.detail > TIERS.medium.detail);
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
  assert.equal(chooseTier({ param: null, hdr: true, device: "phone" }), "medium");
  assert.equal(chooseTier({ param: null, hdr: true, device: "desktop", coarsePointer: true }), "high");
  assert.equal(chooseTier({ param: "high", hdr: true, device: "phone" }), "high");
});

test("governor: steps down one rung at a time on sustained late frames, never up, never during warm-up or settling", () => {
  // Work the eye misses least goes first, sharpness last; never the low tier from medium or high.
  assert.deepEqual(ladder("medium").map((s) => [s.tier, s.scale]), [["medium", 1], ["medium", 1], ["medium", 1], ["medium", 0.85], ["medium", 0.72]]);
  assert.deepEqual(ladder("high").map((s) => [s.tier, s.scale]).slice(0, 3), [["high", 1], ["high", 0.85], ["medium", 1]]);
  assert.ok(ladder("high").every((s) => s.tier !== "low") && ladder("medium").every((s) => s.tier !== "low"));
  assert.ok(ladder("medium")[1].shed.clouds.steps < TIERS.medium.clouds.steps && ladder("medium")[2].shed.shadow.cascades < TIERS.medium.shadow.cascades);
  assert.deepEqual(ladder("low").map((s) => s.tier), ["low"]);
  assert.equal(effectiveTier("medium", ladder("medium")[0]), TIERS.medium);
  assert.equal(effectiveTier("medium", ladder("medium")[4]).sceneScale, 0.72);
  assert.equal(effectiveTier("medium", ladder("medium")[4]).msaa, TIERS.medium.msaa);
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

test("materials per land-cover class are fractions, and the scene maps onto the terrain grid to a hundredth of a cell", () => {
  for (const c of NLCD) {
    const f = COMPOSITION[c.code];
    assert.ok(f && f.every((x) => x >= 0) && f.reduce((s, x) => s + x, 0) <= 1 + 1e-9, c.name);
  }
  const tile = parseTile(buf(readdirSync(dir).find((f) => f.endsWith(".simtile.bin"))));
  const end = manifest.airports.find((a) => a.id === "HPN" || a.faa_id === "HPN" || a.ident === "HPN") ?? manifest.airports[0];
  const frame = localFrame(end.lat ?? 41.067, end.lon ?? -73.708, 100);
  const fit = gridFit(tile, frame);
  assert.ok(fit.error < 0.01, `grid fit error ${fit.error} cells`);
  const tex = coverComposition({ values: new Uint8Array([41, 24, 11]) });
  assert.deepEqual([...tex.subarray(0, 4)], [217, 13, 0, 0]);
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
