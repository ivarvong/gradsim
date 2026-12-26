// Observer mode's sky geometry against the ephemeris: refraction, the sea horizon's dip, the squashed disc, the
// Moon's first limb over an unobstructed sea horizon, its orientation (IAU 2009 against Meeus ch. 53), the clock.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  refraction, apparentAltitude, trueAltitude, seaDip, seaHorizonDistance, refractedDisc, moonOrientation, moonAxesIcrf,
  meeusLibration, createClock, observerCamera, viewFromParams, TERRESTRIAL_K, EARTH_RADIUS, focalFor, direction,
} from "../web/observer.js";
import { createSky } from "../web/sky.js";
import { localFrame } from "../web/world.js";
import { bendDrop, presetsOf, regionOf } from "../web/regions.js";
import { validationRow } from "./support/validation-row.mjs";

const dir = new URL("../web/world/", import.meta.url);
const manifest = JSON.parse(readFileSync(new URL("world.json", dir), "utf8"));
const regions = JSON.parse(readFileSync(new URL("regions.json", dir), "utf8"));
const buf = (name) => { const b = readFileSync(new URL(name, dir)); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); };
const sky = createSky(buf(manifest.ephemeris.file), manifest.ephemeris);
const RAD = Math.PI / 180;
// The acceptance scene: One World Trade Center, 88th floor; 320 m above the WGS-84 ellipsoid.
const WTC = { lat: 40.7130, lon: -74.0132, h: 320, msl: 352.813 };    // msl: the ephem API's EGM96 height for it
const FLOOR = Math.sqrt(7.31) - 4.4;

test("refraction: Bennett normalised to 34' at the horizon, the fixed point inverts it", () => {
  assert.ok(Math.abs(refraction(0) - 34 / 60) < 1e-12);
  assert.ok(Math.abs(refraction(45) - 0.97 / 60) < 0.05 / 60, `45 degrees: ${refraction(45) * 60}'`);   // Bennett: 0.97' at 45 degrees
  validationRow({ item: "Sky: refraction at 45 degrees apparent altitude", reference: 0.97, measured: refraction(45) * 60, tolerance: 0.05, unit: "arcmin", digits: 4, source: "Bennett 1982 (Journal of Navigation 35): 0.97' at 45 degrees" });
  for (const h of [-1.2, -0.5, 0, 0.3, 2, 10, 45]) {
    const a = apparentAltitude(h);
    assert.ok(Math.abs(trueAltitude(a) - h) < 1e-9, `round trip at ${h}`);
  }
  // The ephem API's value for the Moon at 21:18:04Z: true -0.4993473 -> apparent +0.0556531.
  assert.ok(Math.abs(apparentAltitude(-0.4993473283993104) - 0.05565313593047283) < 1e-7);
});

test("the sea horizon from the 88th floor: 0.562 degrees down, about 72 km away; the bent scene puts it there", () => {
  assert.ok(Math.abs(seaDip(WTC.msl) - 0.5624132863410828) < 1e-4, `dip ${seaDip(WTC.msl)}`);
  validationRow({ item: "Sky: dip of the sea horizon from 352.8 m, k = 0.13", reference: 0.5624132863410828, measured: seaDip(WTC.msl), tolerance: 1e-4, unit: "deg", source: "ephem API (GET /v1/day, recorded 2026-11-27); Young 2006, sqrt(2h(1-k)/R)" });
  const D = seaHorizonDistance(WTC.msl);
  assert.ok(D > 67000 && D < 73000, `horizon at ${D} m`);
  // The scene draws the sea on the true sphere and bends every vertex up by k d^2 / 2R (regions.js bendDrop,
  // the same expression as the shaders' bend): the lowest apparent elevation of the sea is then the dip.
  // The sea's highest apparent elevation, over its points 1 to 150 km away (100 m apart), is where the horizon is drawn.
  let highest = -90;
  for (let d = 1000; d < 150000; d += 100) {
    const drop = d * d / (2 * EARTH_RADIUS) - bendDrop(d, TERRESTRIAL_K);
    highest = Math.max(highest, Math.atan2(-(WTC.msl + drop), d) / RAD);
  }
  assert.ok(Math.abs(-highest - seaDip(WTC.msl)) < 0.0005, `drawn sea horizon ${highest} against ${-seaDip(WTC.msl)}`);
});

test("a disc at the horizon is squashed by about 6' (differential refraction), round high up", () => {
  const d = refractedDisc(trueAltitude(0), 0.2763);
  assert.ok(d.squash * 60 > 5 && d.squash * 60 < 7.5, `squash ${d.squash * 60}'`);
  assert.ok(refractedDisc(30, 0.2763).squash * 60 < 0.1);
});

test("the Moon through the rise, as the renderer gets it: azimuth and apparent altitude as the ephemeris, -1.5 to +10 degrees", () => {
  // The renderer turns sky.at() into a scene direction (light.js direction) and draws the disc there. Back from that
  // direction to azimuth and altitude must give the ephemeris' own numbers (refracted with the same model).
  let worst = 0, n = 0;
  for (let t = Date.parse("2026-11-24T21:00:00Z"); t <= Date.parse("2026-11-24T22:30:00Z"); t += 30000) {
    const s = sky.at(new Date(t), WTC.lat, WTC.lon, WTC.h, FLOOR);
    if (s.moon.trueAltitude < -1.5 || s.moon.trueAltitude > 10) continue;
    const v = direction(s.moon);
    const az = (Math.atan2(v[0], -v[2]) / RAD + 360) % 360, alt = Math.asin(v[1]) / RAD;
    const want = apparentAltitude(s.moon.trueAltitude) ?? s.moon.trueAltitude;
    worst = Math.max(worst, Math.abs(az - s.moon.azimuth), Math.abs(alt - want));
    n++;
  }
  assert.ok(n > 100 && worst < 1e-9, `${n} instants, worst ${worst} degrees`);
  // The acceptance numbers: centre at true -0.5 degrees at 21:18:04Z, azimuth 54.93, 99.7 % lit; Sun at 240.8, +1.49.
  const s = sky.at(new Date("2026-11-24T21:18:04Z"), WTC.lat, WTC.lon, WTC.h, FLOOR);
  assert.ok(Math.abs(s.moon.azimuth - 54.9261017947249) < 1e-6 && Math.abs(s.moon.trueAltitude + 0.4993473283993104) < 1e-6);
  assert.ok(Math.abs(s.sun.azimuth - 240.76052773813376) < 1e-6 && Math.abs(s.sun.trueAltitude - 1.4887416808129326) < 1e-6);
  assert.ok(Math.abs(s.illuminated - 0.9971276967838509) < 1e-6);
});

test("first limb over the sea horizon within 20 s of the ephem API's moonrise (21:11:03.7Z)", () => {
  // The ephem API (GET /v1/day, 2026-11-24, America/New_York, height 320 m ellipsoid; recorded 27 November 2026):
  // moonrise 2026-11-24T21:11:03.703Z, the upper limb at the sea horizon (-0.5624 degrees, k = 0.13), Bennett refraction.
  const API = Date.parse("2026-11-24T21:11:03.703Z");
  const limb = (t) => {
    const s = sky.at(new Date(t), WTC.lat, WTC.lon, WTC.h, FLOOR);
    return refractedDisc(s.moon.trueAltitude, s.moonRadius).upper + seaDip(WTC.msl);
  };
  let a = Date.parse("2026-11-24T20:55:00Z"), b = Date.parse("2026-11-24T21:25:00Z");
  assert.ok(limb(a) < 0 && limb(b) > 0);
  while (b - a > 50) { const m = (a + b) / 2; if (limb(m) < 0) a = m; else b = m; }
  assert.ok(Math.abs(a - API) < 20000, `first limb ${new Date(a).toISOString()} against ${new Date(API).toISOString()}`);
  const t0 = Date.parse("2026-11-24T21:11:00Z");
  validationRow({ item: "Sky: moonrise over the sea horizon from One World Trade Center, 2026-11-24 (first limb), seconds after 21:11:00Z", reference: (API - t0) / 1000, measured: (a - t0) / 1000, tolerance: 20, unit: "s", digits: 2, source: "ephem API (GET /v1/day, 2026-11-24, height 320 m; recorded 2026-11-27): 21:11:03.703Z" });
});

test("the Moon's orientation: Meeus example 53.a, and the IAU 2009 frame agrees with Meeus's librations", () => {
  // [M98] example 53.a, 1992 April 12, 0h TD: optical librations l' = -1.206, b' = +4.194; P = 15.08 (with physical terms).
  const m = meeusLibration(2448724.5, 133.167265, -3.229126, 0.004610, 23.440636, 134.688470);
  assert.ok(Math.abs(m.l + 1.206) < 0.005 && Math.abs(m.b - 4.194) < 0.005, `l ${m.l} b ${m.b}`);
  assert.ok(Math.abs(m.P - 15.08) < 0.05, `P ${m.P}`);
  const meeus = "Meeus, Astronomical Algorithms, 2nd ed. (1998), example 53.a";
  validationRow({ item: "Moon: optical libration in longitude, 1992 April 12 0h TD", reference: -1.206, measured: m.l, tolerance: 0.005, unit: "deg", digits: 4, source: meeus });
  validationRow({ item: "Moon: optical libration in latitude, 1992 April 12 0h TD", reference: 4.194, measured: m.b, tolerance: 0.005, unit: "deg", digits: 4, source: meeus });
  validationRow({ item: "Moon: position angle of the axis, 1992 April 12 0h TD", reference: 15.08, measured: m.P, tolerance: 0.05, unit: "deg", digits: 4, source: meeus });
  // The IAU frame for the same date, seen from the Earth's centre along the Moon's direction (J2000 from the example's
  // apparent coordinates precessed back, aberration and nutation left in: a few arcseconds).
  const jde = 2448724.5, eps = 23.440636 * RAD, lam = 133.167265 * RAD, bet = -3.229126 * RAD;
  const ofDate = [Math.cos(bet) * Math.cos(lam), Math.cos(eps) * Math.cos(bet) * Math.sin(lam) - Math.sin(eps) * Math.sin(bet), Math.sin(eps) * Math.cos(bet) * Math.sin(lam) + Math.cos(eps) * Math.sin(bet)];
  const t = (jde - 2451545) / 36525, as = RAD / 3600;
  const zeta = (2306.2181 * t + 0.30188 * t * t) * as, z = (2306.2181 * t + 1.09468 * t * t) * as, th = (2004.3109 * t - 0.42665 * t * t) * as;
  const Rz = (a) => [[Math.cos(a), -Math.sin(a), 0], [Math.sin(a), Math.cos(a), 0], [0, 0, 1]];
  const Ry = (a) => [[Math.cos(a), 0, -Math.sin(a)], [0, 1, 0], [Math.sin(a), 0, Math.cos(a)]];
  const mul = (A, B) => A.map((row) => [0, 1, 2].map((j) => row[0] * B[0][j] + row[1] * B[1][j] + row[2] * B[2][j]));
  const P = mul(Rz(z), mul(Ry(th), Rz(zeta)));            // J2000 -> date
  const j2000 = [0, 1, 2].map((i) => P[0][i] * ofDate[0] + P[1][i] * ofDate[1] + P[2][i] * ofDate[2]);   // transpose
  const ax = moonAxesIcrf(jde);
  const o = j2000.map((v) => -v), dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const l = Math.atan2(dot(o, ax.y), dot(o, ax.x)) / RAD, b = Math.asin(dot(o, ax.z)) / RAD;
  assert.ok(Math.abs(l - -1.23) < 0.15 && Math.abs(b - 4.20) < 0.15, `IAU libration ${l.toFixed(3)}, ${b.toFixed(3)} against Meeus's total -1.23, 4.20`);
  // Position angle of the axis from celestial north towards the east, in J2000: compare with P (precession over 8 years
  // turns north by under 0.05 degrees here).
  const north = [0, 0, 1].map((v, i) => v - j2000[i] * j2000[2]);
  const east = [north[1] * j2000[2] - north[2] * j2000[1], north[2] * j2000[0] - north[0] * j2000[2], north[0] * j2000[1] - north[1] * j2000[0]];   // north x m
  const pole = ax.z.map((v, i) => v - j2000[i] * dot(ax.z, j2000));
  const pa = Math.atan2(dot(pole, east) / Math.hypot(...east), dot(pole, north) / Math.hypot(...north)) / RAD;
  assert.ok(Math.abs(pa - 15.08) < 0.15, `IAU position angle ${pa.toFixed(3)} against 15.08`);
  const iau = "Archinal et al. 2011 (IAU WGCCRE 2009 rotation model) against " + meeus + " (totals)";
  validationRow({ item: "Moon: IAU 2009 frame, libration in longitude, 1992 April 12", reference: -1.23, measured: l, tolerance: 0.15, unit: "deg", digits: 4, source: iau });
  validationRow({ item: "Moon: IAU 2009 frame, libration in latitude, 1992 April 12", reference: 4.20, measured: b, tolerance: 0.15, unit: "deg", digits: 4, source: iau });
  validationRow({ item: "Moon: IAU 2009 frame, position angle of the axis, 1992 April 12", reference: 15.08, measured: pa, tolerance: 0.15, unit: "deg", digits: 4, source: iau });
});

test("the Moon at moonrise over New York: the orientation the sky shader gets", () => {
  const date = new Date("2026-11-24T21:18:04Z");
  const s = sky.at(date, WTC.lat, WTC.lon, WTC.h, FLOOR);
  const toMoon = direction({ azimuth: s.moon.azimuth, altitude: s.moon.trueAltitude });
  const o = moonOrientation(date, WTC.lat, WTC.lon, toMoon);
  // Librations stay within their known ranges (about +-8 degrees in longitude, +-7 in latitude, plus 1 diurnal).
  assert.ok(Math.abs(o.libration.lon) < 9 && Math.abs(o.libration.lat) < 8);
  // The axis: rising in the north-east at latitude 40.7, the Moon's north pole leans to the left of the vertical
  // (towards the north) by roughly the parallactic angle minus the axis's position angle; a sanity bound only.
  assert.ok(o.axisFromVertical > 0 && o.axisFromVertical < 90, `axis ${o.axisFromVertical}`);
  // The matrix is a rotation.
  const M = o.matrix, col = (k) => [M[3 * k], M[3 * k + 1], M[3 * k + 2]];
  for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) {
    const d = col(a).reduce((x, v, i) => x + v * col(b)[i], 0);
    assert.ok(Math.abs(d - (a === b ? 1 : 0)) < 1e-6);
  }
  console.log(`# Moon at 21:18:04Z: libration lon ${o.libration.lon.toFixed(2)}, lat ${o.libration.lat.toFixed(2)}; axis ${o.axisFromVertical.toFixed(1)} degrees left of the vertical; bright limb ${s.brightLimbFromVertical.toFixed(1)} from the vertical`);
});

test("the clock: rates forwards and backwards, set and live", () => {
  const c = createClock({ utcMs: 1000, rate: 60 }, 0);
  assert.equal(c.now(1000), 61000);
  c.setRate(-600, 1000);
  assert.equal(c.now(2000), 61000 - 600000);
  c.set(5, 3000); assert.equal(c.now(4000), 5 - 600000 * 1);
  c.goLive(10); assert.equal(c.now(20), 20); assert.equal(c.rate(), 1);
});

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

test("the clock cannot represent an instant outside its span", () => {
  const from = sky.from.getTime(), to = sky.to.getTime();
  const c = createClock({ utcMs: Date.parse("2030-03-12T00:20:00Z"), rate: 60, from, to }, 0);
  assert.equal(c.now(0), to);
  c.setRate(600, 0);
  assert.equal(c.now(10_000), to, "playing forward at the end stays on the end");
  c.set(from - 1000, 0);
  assert.equal(c.now(0), from);
  c.setRate(-60, 0);
  assert.equal(c.now(10_000), from, "playing backward at the start stays on the start");
  assert.equal(c.goLive(Date.parse("2030-01-01T00:00:00Z")), false);
  assert.equal(c.live(), false);
  assert.equal(c.rate(), 0);
  assert.equal(c.now(0), to);
  const real = Date.parse("2027-06-01T12:00:00Z");
  assert.equal(c.goLive(real), true);
  assert.equal(c.now(real + 1000), real + 1000);
});

test("the observer's camera and the URL", () => {
  const out = { eye: new Float64Array(3), fwd: new Float64Array(3), right: new Float64Array(3), down: new Float64Array(3) };
  observerCamera([0, 0, -300], 90, 10, out);
  assert.ok(Math.abs(out.fwd[1] - Math.cos(10 * RAD)) < 1e-12 && Math.abs(out.fwd[2] + Math.sin(10 * RAD)) < 1e-12);
  assert.ok(Math.abs(out.right[0] + 1) < 1e-12, "looking east, right is south");
  assert.ok(Math.abs(focalFor(2, 852) - 852 / 2 / Math.tan(RAD)) < 1e-9);
  const presets = presetsOf(regions);
  const v = viewFromParams(new URLSearchParams("preset=wtc-moonrise-2026-11-24"), presets);
  assert.equal(v.place, "nyc"); assert.ok(Math.abs(v.bearing - 54.9) < 0.5);
  // The preset opens a minute before the first limb (the ephem API's moonrise, 21:11:03.7Z).
  assert.ok(Math.abs(v.utcMs - Date.parse("2026-11-24T21:10:04Z")) <= 1000, new Date(v.utcMs).toISOString());
  assert.equal(regionOf(regions, null).id, "hpn", "Westchester stays the default");
  assert.equal(viewFromParams(new URLSearchParams("place=nyc&bearing=200&fov=500"), presets).fov, 100);
  // The launcher's own link names the place alone: it opens on the 88th floor, not at a street's level. Any spot or height in a link is the link's.
  const home = (id) => regions.regions.find((r) => r.id === id)?.focus, at = (q) => viewFromParams(new URLSearchParams(q), presets, home);
  const nyc = at("place=nyc"); assert.deepEqual([nyc.lat, nyc.lon, nyc.height, nyc.heightRef, nyc.bearing, nyc.preset, nyc.live], [40.713, -74.0132, 320, "ellipsoid", 30, null, true]);
  assert.equal(at("place=nyc&bearing=200").bearing, 200); assert.equal(at("place=nyc&bearing=200").height, 320);
  assert.equal(at("place=nyc&lat=40.7&lon=-74").height, null); assert.equal(at("place=nyc&h=100").height, 100);
  assert.equal(at("place=kjac").height, null, "a place without a height of its own opens as before");
});

test("the Moon's position for the second preset (23 December 2026) from the vendored ephemeris", () => {
  // The ephem API's moonrise for the same window that evening: 2026-12-23T20:53:24.7Z (GET /v1/day, recorded 27 November 2026).
  const API = Date.parse("2026-12-23T20:53:24.740Z");
  const limb = (t) => { const s = sky.at(new Date(t), WTC.lat, WTC.lon, WTC.h, FLOOR); return refractedDisc(s.moon.trueAltitude, s.moonRadius).upper + seaDip(WTC.msl); };
  let a = API - 900000, b = API + 900000;
  while (b - a > 50) { const m = (a + b) / 2; if (limb(m) < 0) a = m; else b = m; }
  assert.ok(Math.abs(a - API) < 20000, new Date(a).toISOString());
  const p = presetsOf(regions).find((q) => q.id === "wtc-moonrise-2026-12-23");
  assert.ok(Math.abs(Date.parse(p.start) - (API - 60000)) <= 1000);
});

test("local frame at the eye: the anchor's tangent plane is the eye's horizontal", () => {
  const f = localFrame(WTC.lat, WTC.lon, 0);
  const [n, e, d] = f.toNed(WTC.lat, WTC.lon, WTC.h);
  assert.ok(Math.abs(n) < 1e-6 && Math.abs(e) < 1e-6 && Math.abs(d + WTC.h) < 1e-6);
});
