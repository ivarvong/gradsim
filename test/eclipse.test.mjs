// Totality: the corona's fall, the umbral sky, the lunar limb, and Venus and Jupiter on 8 Apr 2024.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  coronaIlluminance, coronaLuminance, chromosphereExposed, eclipseOpenAt, eclipseSeed, limbRelief,
  meanSolarLuminance, prominenceHeight, streamer, umbraRadiance, umbraWeight, UMBRA_HORIZONTAL,
} from "../web/gfx/eclipse.js";
import { createLightModel, luminance } from "../web/gfx/light.js";
import { MAX_EXPOSURE } from "../web/gfx/tone.js";
import { SOLAR_ILLUMINANCE } from "../web/gfx/atmosphere.js";
import { createSky } from "../web/sky.js";

const RAD = Math.PI / 180;

test("the corona falls between r^-3 and r^-2.5, and a date changes the streamers but not the day", () => {
  const mean = meanSolarLuminance(SOLAR_ILLUMINANCE, 0.00465);
  const seed = eclipseSeed(Date.parse("2024-04-08T19:16:00Z"));
  const limb = coronaLuminance(1.05, 0.4, seed, mean);
  const twice = coronaLuminance(2.1, 0.4, seed, mean);
  const ratio = limb / twice;
  assert.ok(ratio > 2 ** 2.4 && ratio < 2 ** 3.1, `fall ${ratio}`);
  assert.equal(coronaLuminance(0.9, 0.4, seed, mean), 0);
  const e = coronaIlluminance(seed, mean, 0.00465);
  assert.ok(e > 0.05 && e < 2, `corona illuminance ${e} lux`);
  assert.equal(eclipseSeed(Date.parse("2024-04-08T12:00:00Z")), seed);
  assert.notEqual(eclipseSeed(Date.parse("2024-04-09T19:16:00Z")), seed);
  assert.notEqual(streamer(0.4, seed), streamer(0.4, eclipseSeed(Date.parse("2024-04-09T19:16:00Z"))));
});

test("the umbral sky is a few lux with an orange horizon, and a 90 percent partial is not it", () => {
  const h = luminance(UMBRA_HORIZONTAL);
  assert.ok(h > 6 && h < 15, `umbra ${h} lux`);
  const zen = umbraRadiance(Math.PI / 2), hor = umbraRadiance(0);
  assert.ok(luminance(hor) > luminance(zen) * 20, "the horizon is much brighter than the zenith");
  assert.ok(hor[0] > hor[2], "the horizon is orange");
  assert.ok(zen[2] > zen[0], "the zenith is blue");
  assert.equal(umbraWeight(0.9), 0);
  assert.equal(umbraWeight(1), 1);
  assert.ok(umbraWeight(0.985) > 0 && umbraWeight(0.985) < 1);
});

test("Baily's beads need the rough limb, and the chromosphere shows at contact but not at mid-totality", () => {
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < 64; i++) {
    const r = limbRelief(i / 64 * Math.PI * 2);
    lo = Math.min(lo, r); hi = Math.max(hi, r);
  }
  assert.ok(hi > 0.002 && hi < 0.006 && lo < -0.002, `relief ${lo} ${hi}`);
  const sun = 0.00465, moon = sun * 1.056;
  assert.equal(chromosphereExposed(0, sun, moon), false);
  assert.equal(chromosphereExposed(moon - sun, sun, moon), true);
  assert.ok(prominenceHeight(0.8) > 0.056, "a tall prominence clears a magnitude-1.06 moon");
  assert.ok(prominenceHeight(0) < 0.02);
});

test("the shadow is total on its axis and gone a few thousand kilometres off it", () => {
  const eye = [0, 0, 0];
  const s = Math.hypot(0.75, 0.6614);
  const sun = [0, 0.75 / s, -0.6614 / s], moon = sun;
  const dist = 3.7e8, radius = 1.85e6, sunR = 0.00465;
  const open = (p) => eclipseOpenAt(p, eye, sun, moon, dist, radius, sunR);
  assert.equal(open(eye), 0);
  assert.equal(open([5e4, 0, 0]), 0, "50 km off the axis is still in the umbra");
  assert.ok(open([1e6, 0, 0]) > 0.2 && open([1e6, 0, 0]) < 0.5, "1000 km off is in the penumbra");
  assert.equal(open([4e6, 0, 0]), 1);
});

test("totality meters as twilight, not as a black frame", () => {
  const light = createLightModel();
  const sky = {
    sun: { azimuth: 222, altitude: 48, trueAltitude: 48 },
    moon: { azimuth: 222, altitude: 48, trueAltitude: 48, distanceKm: 370000 },
    sunRadius: 0.27, moonRadius: 0.285,
    used: new Date("2024-04-08T19:16:00Z"),
  };
  const L = light.at(sky, 200, 0);
  assert.equal(L.eclipse.covered, 1);
  assert.equal(L.umbraWeight, 1);
  assert.ok(L.horizontal > 6 && L.horizontal < 20, `horizontal ${L.horizontal}`);
  assert.ok(L.exposure < MAX_EXPOSURE, `exposure ${L.exposure} hit the dark-adaptation limit`);
  assert.ok(L.sunE.every((v) => v === 0));
  const day = light.at({ ...sky, moon: { ...sky.moon, azimuth: 180, altitude: 10 } }, 200, 0);
  assert.equal(day.umbraWeight, 0);
  assert.ok(day.horizontal > 10000, `daylight ${day.horizontal}`);
});

test("Venus and Jupiter are up at Cleveland during the 2024 totality", () => {
  const world = JSON.parse(readFileSync(new URL("../web/world/world.json", import.meta.url), "utf8"));
  const buf = readFileSync(new URL("../web/world/" + world.ephemeris.file, import.meta.url));
  const sky = createSky(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), world.ephemeris);
  const s = sky.at(new Date("2024-04-08T19:16:00Z"), 41.4993, -81.6944, 200);
  const [venus, jupiter] = s.planets;
  assert.equal(venus.name, "Venus");
  assert.equal(jupiter.name, "Jupiter");
  assert.ok(venus.altitude > 5, `Venus altitude ${venus.altitude}`);
  assert.ok(jupiter.altitude > 5, `Jupiter altitude ${jupiter.altitude}`);
  assert.ok(venus.magnitude < -3, `Venus magnitude ${venus.magnitude}`);
  assert.ok(jupiter.magnitude < -1.5 && jupiter.magnitude > -3, `Jupiter magnitude ${jupiter.magnitude}`);
  // Not on top of the Sun: both are naked-eye planets in the darkened sky, not the corona.
  const apart = (p) => Math.hypot(p.azimuth - s.sun.azimuth, p.altitude - s.sun.trueAltitude);
  assert.ok(apart(venus) > 10 && apart(jupiter) > 10, `Venus ${apart(venus)} Jupiter ${apart(jupiter)}`);
});
