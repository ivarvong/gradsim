// The PAPI as built: unit settings and siting (AC 150/5340-30J), the colour and intensity each unit sends towards an
// eye (AC 150/5345-28H Figure 3-1 and 3.2.1), its housing, and what the sprite makes of it at a distance by day.
// Run: node --test test/
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { FT, parseRunway, papiUnits, papiSignal, papiWhiteness, papiTransition, PAPI_TRANSITION_DEG, PAPI_UNIT } from "../web/aids.js";
import { papiIntensity, PAPI_CONTOURS, PAPI_WHITE_OVER_RED, PAPI_NIGHT, stepFraction, FIXTURES } from "../web/gfx/photometry.js";
import { papiTowards, placePapi, COLOURS } from "../web/layers/lights.js";
import { lhaMesh, lensArea, LHA_ALBEDO } from "../web/gfx/lha.js";
import { sprite, spritePixelDeg, corePeakFor, pointExposure, adaptedLuminance, POOL, WHITE_OVERDRIVE, VIEWER_PIXEL_DEG, CORE_PEAK } from "../web/gfx/glare.js";
import { neutral, MAX_EXPOSURE, exposureFor, displayKey } from "../web/gfx/tone.js";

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

test("what a unit sends towards the eye: red below its setting, white and twice as bright above, pink between, dark behind", () => {
  const [u] = placePapi({ ...rw, ends: rw.ends }, flat, upFlat).filter((p) => p.end === "16" && p.index === 2);
  close(u.aim, 2 + 50 / 60, 1e-12);
  const low = papiTowards(from(u, 3000, u.aim - 0.2), u.out, u.up, u.aim), high = papiTowards(from(u, 3000, u.aim + 0.2), u.out, u.up, u.aim);
  assert.equal(low.whiteness, 0); assert.equal(low.cd, 15000); assert.deepEqual(low.colour, COLOURS.red);
  assert.equal(high.whiteness, 1); assert.equal(high.cd, 30000); high.colour.forEach((c, j) => close(c, COLOURS.white[j], 1e-12));
  const mid = papiTowards(from(u, 3000, u.aim), u.out, u.up, u.aim);
  close(mid.whiteness, 0.5, 1e-9); close(mid.cd, 22500, 1e-3, "half of each filter's light");
  assert.ok(mid.colour[0] > mid.colour[1] && mid.colour[1] > COLOURS.red[1] && mid.colour[1] < COLOURS.white[1], "between red and white");
  // Off the axis the same colour (the split is level across the beam) and less light; behind, none.
  const off = papiTowards(from(u, 3000, u.aim + 0.2, 8), u.out, u.up, u.aim);
  assert.equal(off.whiteness, 1); close(off.cd, 8000, 20, "the 8,000 cd white contour at 8 degrees"); close(off.az, 8, 1e-9);
  assert.equal(papiTowards(from(u, 3000, 3, 180), u.out, u.up, u.aim).cd, 0);
  // Luminance is conserved in the colours: each is scaled to unit luminance, so cd means candela.
  for (const c of Object.values(COLOURS)) close(0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2], 1, 1e-12);
});

test("units are placed where aids.js sites them, facing the approach, the light at the lenses", () => {
  const placed = placePapi(rw, flat, upFlat), a = placed.filter((p) => p.end === "16"), b = placed.filter((p) => p.end === "34");
  assert.equal(a.length, 4); assert.equal(b.length, 4);
  const units = papiUnits(rw, 0);
  a.forEach((p, i) => {
    assert.deepEqual(p.base, flat.at(units[i].s, units[i].c, 0));
    p.out.forEach((v, j) => close(v, [0, 0, 1][j], 1e-12, "end 0 is approached from s < 0: the beam goes back along the axis"));
    close(p.pos[1], PAPI_UNIT.lens, 1e-12, "lens height"); close(p.pos[2] - p.base[2], PAPI_UNIT.length / 2, 1e-12, "at the front face");
  });
  close(b[0].out[2], -1, 1e-12);
  // An eye two miles out on the 3 degree path through the units' plane sees white, white, red, red from its left.
  const eye = [0, 2 * NM * Math.tan(3 * DEG) + PAPI_UNIT.lens, -(units[0].s - 2 * NM)];
  const seen = a.map((p) => papiTowards([eye[0] - p.pos[0], eye[1] - p.pos[1], eye[2] - p.pos[2]], p.out, p.up, p.aim));
  assert.deepEqual(seen.map((s) => s.whiteness), [0, 0, 1, 1]);
  assert.ok(a[3].base[0] < a[0].base[0] && a[0].base[0] < 0, "outboard units further left (west of a northbound runway)");
  assert.deepEqual(seen.map((s) => s.cd), [15000, 15000, 30000, 30000], "inside the 2 degree circle at this distance");
});

test("the housing: a box on three legs, under 40 inches, International Orange, pitched to its setting", () => {
  const m = lhaMesh(3);
  const ys = m.positions.filter((_, i) => i % 3 === 1), xs = m.positions.filter((_, i) => i % 3 === 0), zs = m.positions.filter((_, i) => i % 3 === 2);
  assert.ok(Math.max(...ys) <= 40 * 0.0254, `28H 3.2.2 item 3: no higher than 40 in, is ${Math.max(...ys)} m`);
  assert.ok(Math.max(...ys) > PAPI_UNIT.lens && Math.min(...ys) < 0, "the pad goes into the ground");
  assert.ok(Math.max(...xs) < 1 && Math.max(...zs) < 0.6, "a box a person could carry, not a shed");
  assert.equal(m.positions.length % 3, 0); assert.equal(m.positions.length, m.normals.length); assert.equal(m.positions.length, m.colours.length);
  assert.ok(m.indices.every((i) => i >= 0 && i < m.positions.length / 3) && m.indices.length % 3 === 0);
  for (let i = 0; i < m.normals.length; i += 3) close(Math.hypot(m.normals[i], m.normals[i + 1], m.normals[i + 2]), 1, 1e-12);
  // Boxes: 1 pad, 3 legs each with a coupling, the housing, the visor = 9 boxes of 24 vertices.
  assert.equal(m.positions.length / 3, 9 * 24);
  const colours = new Set(); for (let i = 0; i < m.colours.length; i += 3) colours.add(m.colours.slice(i, i + 3).join());
  assert.ok(colours.has(LHA_ALBEDO.housing.join()) && colours.has(LHA_ALBEDO.leg.join()) && colours.has(LHA_ALBEDO.pad.join()));
  assert.ok(LHA_ALBEDO.housing[0] > 5 * LHA_ALBEDO.housing[1] && LHA_ALBEDO.housing[1] > LHA_ALBEDO.housing[2], "orange");
  // Outward winding: every triangle's geometric normal agrees with its vertices' normal.
  for (let t = 0; t < m.indices.length; t += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => m.positions.slice(m.indices[t + k] * 3, m.indices[t + k] * 3 + 3));
    const e1 = b.map((v, j) => v - a[j]), e2 = c.map((v, j) => v - a[j]);
    const n = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
    const vn = m.normals.slice(m.indices[t] * 3, m.indices[t] * 3 + 3);
    assert.ok(n[0] * vn[0] + n[1] * vn[1] + n[2] * vn[2] > 0, `triangle ${t / 3}`);
  }
  // The lenses face along the beam, pitched up by the setting, and the light source is between them at lens height.
  assert.equal(m.lenses.length, PAPI_UNIT.lamps);
  for (const l of m.lenses) { close(Math.atan2(l.normal[1], l.normal[0]) / DEG, 3, 1e-9); close(l.centre[1], PAPI_UNIT.lens, 1e-3); }
  assert.deepEqual(m.source, [PAPI_UNIT.length / 2, PAPI_UNIT.lens, 0]);
  close(lensArea(), 2 * Math.PI * PAPI_UNIT.lensRadius ** 2, 1e-15);
});

test("day and night: the photocell's settings (28H 3.3.6, 3.3.8)", () => {
  assert.equal(stepFraction("papi", 1), 1); assert.equal(stepFraction("papi", 0), PAPI_NIGHT); assert.equal(PAPI_NIGHT, 0.05);
  let prev = 0; for (let d = 0; d <= 1; d += 0.05) { const s = stepFraction("papi", d); assert.ok(s > prev); prev = s; }
});

test("seen by day at 4 NM: a point of the unaided eye's contrast, not a minified one", () => {
  // A desktop window: 60 degrees over 873 CSS pixels at 2 device pixels each.
  const dpr = 2, sceneDeg = 60 / 873 / dpr, pix = spritePixelDeg(sceneDeg, dpr);
  close(pix, VIEWER_PIXEL_DEG / dpr, 1e-15, "the viewer's pixel, smaller than the scene's");
  assert.equal(spritePixelDeg(0.002, 2), 0.002, "a telephoto keeps the scene's angle: magnified points gain, as through a lens");
  // A white unit's 30,000 cd through 4 NM of clear air (60 km visibility: Koschmieder), at a daylight exposure
  // (1e-4 display units per cd/m2, measured on the page at noon: 0.9e-4 to 1.9e-4).
  const d = 4 * NM, T = Math.exp(-3.912 * d / 60000), E = 30000 * T / (d * d), k = 1e-4, sigma = 0.42 * dpr;
  const now = sprite(E * k, pix, sigma), minified = sprite(E * k, sceneDeg, sigma);
  assert.ok(E > 2e-4 && E < 5e-4, `illuminance at the eye ${E} lx: at the daylight threshold of a point source, as in the world`);
  assert.equal(now.rest, 0, "the display can show it: all of its light is in the point");
  close(now.shown / minified.shown, (sceneDeg / pix) ** 2, 1e-9, "the gain is the square of the picture's minification, nothing else");
  assert.ok(now.shown > 0.1 && now.shown < CORE_PEAK, `core ${now.shown} display units over grass at about 0.2`);
  assert.ok(minified.shown < 0.06 && minified.shown < now.shown / 8, `what the reducing lens left: ${minified.shown}, lost in the grass`);
  // The same unit at 1 NM is six times what the display shows over a pixel. It is not clipped to a speck: the core
  // widens with its light conserved, as far as the eye's blur disc in the picture's own angles (units 25 ft apart
  // must not merge sooner than they do for the eye), covers what is behind it, and only the rest becomes glare.
  const LIM = 2;   // a limit between red's 1 and white's 4
  const near = sprite(30000 * Math.exp(-3.912 * NM / 60000) / NM ** 2 * k, pix, sigma, LIM, sceneDeg);
  assert.ok(near.corePeak > 2 * LIM && near.shown === LIM, "at the display's limit");
  close(near.sigma, 0.045 / sceneDeg, 1e-9, "as wide as the eye's blur disc in the picture");
  assert.ok(near.sigma > 1.4 * sigma && near.rest > 0 && near.cover > 0.8, `sigma ${near.sigma} px, cover ${near.cover}`);
  // Between: a unit that is twice the limit over a pixel is 1.41 times as wide and loses nothing.
  const twice = sprite(2 * LIM * 2 * Math.PI * sigma * sigma * (pix * Math.PI / 180) ** 2, pix, sigma, LIM, sceneDeg);
  close(twice.sigma / sigma, Math.SQRT2, 1e-9); close(twice.rest, 0, 1e-18); close(twice.shown, LIM, 1e-9);
  // Four units 7.62 m apart stand 5 sigma apart at 1 NM: separate lights. At 2 NM, 2.6 (about the width at half
  // height: just merging); at 4 NM, 1.3: one bar.
  const gap = (d) => Math.atan(7.62 / (d * NM)) * 180 / Math.PI / sceneDeg / near.sigma;
  assert.ok(gap(1) > 4.5 && gap(2) > 2.2 && gap(2) < 3 && gap(4) < 1.5, `${gap(1)}, ${gap(2)} and ${gap(4)} sigma`);
});

test("a signal keeps its colour: the red core stops where the tone curve would start to whiten it", () => {
  close(corePeakFor([1, 1, 1]), CORE_PEAK, 1e-12);
  const red = COLOURS.red, peak = corePeakFor(red), m = Math.max(...red), shown = red.map((c) => c / m * peak);
  assert.ok(peak < 1.1, `red's limit ${peak}`);
  const out = neutral(shown), outHot = neutral(red.map((c) => c / m * CORE_PEAK));
  const sat = (c) => 1 - Math.min(...c) / Math.max(...c);
  assert.ok(sat(out) > 0.9, `saturation kept ${sat(out)}`);
  assert.ok(sat(outHot) < sat(out) - 0.05, "at the white limit the same red has begun to whiten");
});

test("a light is exposed for the retina it lights: dim points unchanged, bright ones bounded, four units at 1 NM at night", () => {
  // The inverse of the frame's exposure rule, through day, the mesopic range and the dark limit.
  for (const E of [100000, 3000, 100, 3, 0.1, 0.01]) { const k = exposureFor(E), L = adaptedLuminance(k); close(displayKey(L) / L, k, k * 1e-9, `rule inverted at ${E} lx`); }
  const night = MAX_EXPOSURE, day = 1.4e-4;
  close(pointExposure(0, night), night, 1e-9, "a dark point, night"); close(pointExposure(0, day), day, 1e-13, "a dark point, day");
  // A star of magnitude 5 (2.1e-8 lx) and a PAPI at 4 NM by day keep nearly all of the frame's exposure.
  assert.ok(pointExposure(2.1e-8, night) > 0.8 * night && pointExposure(3.4e-4, day) > 0.97 * day);
  // E k never passes key / POOL, and grows with E all the way.
  let last = 0;
  for (let E = 1e-9; E < 10; E *= 3) { const b = E * pointExposure(E, night); assert.ok(b > last && b < 0.18 / POOL, `E ${E}`); last = b; }
  // Short final at night, a desktop window in the seat (75 degrees over 1280 CSS pixels at 2 device pixels each):
  // the white units' 1,500 cd and the red units' 750 cd at 1 NM in clear air, at the dark limit's exposure.
  const dpr = 2, sceneDeg = 75 / 1280 / dpr, pix = spritePixelDeg(sceneDeg, dpr), sigma0 = 0.42 * dpr;
  const gapPx = Math.atan(7.62 / NM) * 180 / Math.PI / sceneDeg;
  const mid = (cd, colour, k) => {
    const E = cd * Math.exp(-3.912 * NM / 60000) / NM ** 2, cmax = Math.max(...colour), limit = corePeakFor(colour) / cmax;
    const s = sprite(E * k, pix, sigma0, limit, sceneDeg);
    // As the shader: a white is driven up to WHITE_OVERDRIVE times its limit and clipped there. Two neighbours' light half way between them.
    const drive = Math.max(Math.min(s.corePeak, limit * (colour === COLOURS.white ? WHITE_OVERDRIVE : 1)), s.shown);
    return { peak: s.corePeak, between: 2 * cmax * (drive * Math.exp(-0.5 * (gapPx / 2) ** 2 / s.sigma ** 2) + s.haloAt(gapPx / 2)) };
  };
  for (const [cd, colour] of [[1500, COLOURS.white], [750, COLOURS.red]]) {
    const E = cd * Math.exp(-3.912 * NM / 60000) / NM ** 2;
    const was = mid(cd, colour, night), now = mid(cd, colour, pointExposure(E, night));
    assert.ok(was.peak > 5000 && was.between > 2 * now.between, `exposed for the dark: ${was.peak} times white, ${was.between} between two units`);
    assert.ok(now.peak > 3 && now.peak < 30, `exposed for itself: ${now.peak} times white`);
    assert.ok(now.between < 0.5, `between two units ${now.between} of display white: separate lights`);
  }
});
