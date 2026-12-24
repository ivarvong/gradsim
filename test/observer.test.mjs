// Observer mode's sky geometry against the ephemeris: refraction, the sea horizon's dip, the squashed disc, the
// Moon's first limb over an unobstructed sea horizon, its orientation (IAU 2009 against Meeus ch. 53), the clock.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createSky } from "../web/sky.js";
import { localFrame } from "../web/world.js";

const dir = new URL("../web/world/", import.meta.url);
const manifest = JSON.parse(readFileSync(new URL("world.json", dir), "utf8"));
const regions = JSON.parse(readFileSync(new URL("regions.json", dir), "utf8"));
const buf = (name) => { const b = readFileSync(new URL(name, dir)); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); };
const sky = createSky(buf(manifest.ephemeris.file), manifest.ephemeris);
const RAD = Math.PI / 180;
// The acceptance scene: One World Trade Center, 88th floor; 320 m above the WGS-84 ellipsoid.
const WTC = { lat: 40.7130, lon: -74.0132, h: 320, msl: 352.813 };    // msl: the ephem API's EGM96 height for it
const FLOOR = Math.sqrt(7.31) - 4.4;

test("an instant outside the ephemeris is the nearest covered endpoint, not the same clock time on another day", () => {
  // One day inside the baked blocks: 29 Feb 2024 00:00 UTC through 5 Jan 2028 00:00 UTC.
  assert.equal(sky.from.toISOString(), "2024-02-29T00:00:00.000Z");
  assert.equal(sky.to.toISOString(), "2028-01-05T00:00:00.000Z");
  const asked = new Date("2030-03-12T00:20:00Z");
  assert.equal(sky.covers(asked), false);
  assert.equal(sky.clamp(asked).toISOString(), sky.to.toISOString());
  const shown = sky.at(asked, WTC.lat, WTC.lon, WTC.h);
  assert.equal(shown.outside, true);
  assert.equal(shown.used.toISOString(), sky.to.toISOString());
  // 00:20 UTC on a day the file does cover is a different Sun. The old within() drew that and said nothing.
  const sameClock = sky.at(new Date("2027-07-13T00:20:00Z"), WTC.lat, WTC.lon, WTC.h);
  assert.equal(sameClock.outside, false);
  assert.ok(Math.abs(shown.sun.altitude - sameClock.sun.altitude) > 1, `${shown.sun.altitude} vs ${sameClock.sun.altitude}`);
  const early = new Date("2020-01-01T12:00:00Z");
  assert.equal(sky.clamp(early).toISOString(), sky.from.toISOString());
});

test("local frame at the eye: the anchor's tangent plane is the eye's horizontal", () => {
  const f = localFrame(WTC.lat, WTC.lon, 0);
  const [n, e, d] = f.toNed(WTC.lat, WTC.lon, WTC.h);
  assert.ok(Math.abs(n) < 1e-6 && Math.abs(e) < 1e-6 && Math.abs(d + WTC.h) < 1e-6);
});
