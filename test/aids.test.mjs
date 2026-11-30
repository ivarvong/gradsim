// Pilot tasks for the airport visual-aid model, checked against the FAA standards it cites and the real
// HPN data baked into web/world/world.json. Run: node --test test/
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  FT, parseRunway, parseDesignator, parsePapiCode, papiUnits, papiSignal, papiWhiteness, PAPI_TRANSITION_DEG,
  designatorBox, runwayMarkings, runwayLights,
} from "../web/aids.js";

const world = JSON.parse(readFileSync(new URL("../web/world/world.json", import.meta.url), "utf8"));
const hpn = world.airports.find((a) => a.id === "HPN");
const rw1634 = parseRunway(hpn.runways.find((r) => r.id === "16/34"));
const rw1129 = parseRunway(hpn.runways.find((r) => r.id === "11/29"));
const DEG = Math.PI / 180;
const NM = 1852;

/** An eye `distance` metres before end k's threshold on the centreline, seen from that end's PAPI. */
function eyeOnFinal(rw, k, distance, height) {
  const t = rw.ends[k].threshold;
  const s = k === 0 ? t - distance : rw.length - t + distance;
  return { s, c: 0, height };
}
/** Height above the runway of a 3-degree path that crosses the threshold at the published TCH. */
const onPublishedPath = (end, distance) => end.papi.tch + distance * Math.tan(end.papi.angle * DEG);

test("the bake keeps NASR's raw codes next to their meaning", () => {
  const e16 = hpn.runways.find((r) => r.id === "16/34").ends.find((e) => e.id === "16");
  assert.deepEqual(e16.vgsi, { code: "P4L", meaning: "4-LGT PAPI ON LEFT SIDE OF RUNWAY" });
  assert.equal(e16.approach_lights.code, "MALSR");
  assert.equal(e16.marking.code, "PIR");
  assert.deepEqual(e16.glide_path_angle, { raw: "3", degrees: 3 });
  assert.equal(e16.threshold_crossing_height_ft, 55);
  assert.equal(hpn.beacon.lens.code, "WG");
  assert.match(world.sources.nasr.code_tables.member, /APT DATA LAYOUT\.pdf/);
});

test("runway 16 at HPN parses as a precision runway with a 4-light PAPI on the left, 3 degrees, TCH 55 ft", () => {
  const e = rw1634.ends[0];
  assert.equal(e.id, "16");
  assert.equal(e.category, "precision");
  assert.deepEqual({ ...e.papi, tch: Math.round(e.papi.tch / FT) }, { boxes: 4, side: "left", angle: 3, tch: 55 });
  assert.equal(e.approachLights, "MALSR");
  assert.ok(e.touchdownZoneLights && e.centerlineLights && !e.reil);
  assert.ok(Math.abs(rw1634.length / FT - 6549) < 3, `runway length from end coordinates ${rw1634.length / FT} ft vs NASR 6549 ft`);
});

test("on the published glide path to runway 16 the pilot sees two red and two white", () => {
  const units = papiUnits(rw1634, 0);
  for (const nm of [0.5, 1, 2, 3]) {
    const d = nm * NM, eye = eyeOnFinal(rw1634, 0, d, onPublishedPath(rw1634.ends[0], d));
    assert.deepEqual(papiSignal(units, eye), ["red", "red", "white", "white"], `${nm} nm out`);
  }
});

test("well above the path the PAPI is all white, well below it is all red", () => {
  const units = papiUnits(rw1634, 0), d = 2 * NM, base = rw1634.ends[0].threshold;
  const at = (deg) => eyeOnFinal(rw1634, 0, d, units[0].elevation + (d + units[0].s - base) * Math.tan(deg * DEG));
  assert.deepEqual(papiSignal(units, at(4)), ["white", "white", "white", "white"]);
  assert.deepEqual(papiSignal(units, at(2)), ["red", "red", "red", "red"]);
  assert.deepEqual(papiSignal(units, at(3.3)), ["red", "white", "white", "white"], "slightly high: three white, one red");
  assert.deepEqual(papiSignal(units, at(2.7)), ["red", "red", "red", "white"], "slightly low: one white, three red");
});

test("the lights change colour at the angles in AC 150/5340-30J Table 7-2, within the 3-minute band of AC 150/5345-28H", () => {
  const units = papiUnits(rw1634, 0);
  assert.deepEqual(units.map((u) => Math.round(u.aim * 60)), [210, 190, 170, 150], "3 deg 30', 3 deg 10', 2 deg 50', 2 deg 30'");
  const band = PAPI_TRANSITION_DEG;
  for (const u of units) {
    assert.equal(papiWhiteness(u.aim, u.aim - band / 2 - 1e-9), 0, "red just below the band");
    assert.equal(papiWhiteness(u.aim, u.aim + band / 2 + 1e-9), 1, "white just above the band");
    assert.equal(papiWhiteness(u.aim, u.aim), 0.5, "half way at the beam centre");
  }
  // Fly up the approach slope at 2 nm and record where each unit turns white.
  const d = 2 * NM, x = d + units[0].s - rw1634.ends[0].threshold, turns = [], z = units[0].elevation;
  let last = papiSignal(units, eyeOnFinal(rw1634, 0, d, z + x * Math.tan(2 * DEG)));
  for (let deg = 2; deg <= 4; deg += 1 / 600) {
    const now = papiSignal(units, eyeOnFinal(rw1634, 0, d, z + x * Math.tan(deg * DEG)));
    now.forEach((c, i) => { if (c === "white" && last[i] !== "white") turns[i] = deg; });
    last = now;
  }
  turns.forEach((deg, i) => assert.ok(Math.abs(deg - units[i].aim) <= band / 2 + 1 / 600, `unit ${i} turned white at ${(deg * 60).toFixed(1)}' (aimed ${(units[i].aim * 60).toFixed(0)}')`));
});

test("runway 16's PAPI is sited so its lowest on-course beam crosses the threshold at the published TCH", () => {
  // AC 150/5340-30J 7.5.4.5: TCH is the height of the lowest on-course signal over the threshold.
  // 7.5.4.3.1: D1 = TCH x cot(2 deg 50') = 1,111 ft for 55 ft on level ground. Runway 16 falls 59.2 ft over
  // 6,549 ft (NASR end elevations 439 and 379.8 ft), so Figure A-83 case b moves the PAPI further out.
  const units = papiUnits(rw1634, 0), e = rw1634.ends[0];
  const d = units[2].s - e.threshold, fall = 59.2 / 6549;
  assert.ok(Math.abs(d / FT - 55 / (Math.tan((3 - 10 / 60) * DEG) - fall)) < 2, `${(d / FT).toFixed(0)} ft from the threshold`);
  assert.ok(d / FT > 1111);
  // The beam from the third unit, which sits lower than the threshold, passes TCH above the threshold.
  assert.ok(Math.abs(Math.atan2(e.papi.tch - units[2].elevation, d) / DEG - units[2].aim) < 1e-9);
});

test("down to short final the PAPI keeps showing two red, two white on the published path", () => {
  const units = papiUnits(rw1634, 0);
  for (const metres of [1500, 800, 400, 200]) {
    const eye = eyeOnFinal(rw1634, 0, metres, onPublishedPath(rw1634.ends[0], metres));
    assert.deepEqual(papiSignal(units, eye), ["red", "red", "white", "white"], `${metres} m out`);
  }
});

test("a right-side PAPI still has its high-aimed units nearest the runway (AC 150/5340-30J 7.4.4 note)", () => {
  const right = parseRunway({ ...hpn.runways.find((r) => r.id === "16/34"), ends: hpn.runways.find((r) => r.id === "16/34").ends.map((e) => ({ ...e, vgsi: { code: "P4R", meaning: "" } })) });
  const units = papiUnits(right, 0);
  assert.ok(units.every((u) => u.c > 0), "right of the landing pilot");
  assert.ok(units[0].c < units[3].c && units[0].aim > units[3].aim);
  const d = NM, eye = eyeOnFinal(right, 0, d, onPublishedPath(right.ends[0], d));
  assert.deepEqual(papiSignal(units, eye), ["red", "red", "white", "white"], "inboard red, outboard white");
});

test("glide slope indicators that are not PAPIs are carried through, not drawn", () => {
  assert.equal(parsePapiCode("V4L"), null);
  assert.deepEqual(parsePapiCode("P2R"), { boxes: 2, side: "right" });
  const vasi = parseRunway({ ...hpn.runways[0], ends: hpn.runways[0].ends.map((e) => ({ ...e, vgsi: { code: "V4L", meaning: "4-BOX VASI ON LEFT SIDE OF RUNWAY" } })) });
  assert.equal(vasi.ends[0].papi, null);
  assert.ok(vasi.notDrawn.some((n) => n.code === "V4L"));
  const unknown = parseRunway({ ...hpn.runways[0], ends: hpn.runways[0].ends.map((e) => ({ ...e, vgsi: { code: "XYZ", meaning: null } })) });
  assert.ok(unknown.notDrawn.some((n) => n.code === "XYZ" && n.meaning === null));
});

test("designator boxes match the worked examples in AC 150/5340-1M Painting Note No. 2", () => {
  assert.equal(designatorBox("14").width, 47, "Runway 14: 7 + 15 + 25 ft");
  assert.equal(designatorBox("7").width, 23, "Runway 7: 23 ft");
  assert.equal(designatorBox("R").width, 20, "the letter R: 20 ft");
  assert.equal(designatorBox("11").chars[1].x, 27, "11: left edges 27 ft apart (Figure A-6)");
  assert.deepEqual(parseDesignator("09L"), { number: "9", letter: "L" }, "single digits are never preceded by a zero");
  assert.equal(parseDesignator("H1"), null);
});

/** Bounding box of a polygon in runway-end feet: x from the threshold, y to the landing pilot's right. */
function inEndFeet(rw, k, poly) {
  const xs = poly.points.map(([s]) => (k === 0 ? s : rw.length - s) / FT - rw.ends[k].threshold / FT);
  const ys = poly.points.map(([, c]) => (k === 0 ? c : -c) / FT);
  return { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
}
const near = (a, b, tol = 0.01) => Math.abs(a - b) <= tol;

test("on final to 16 the pilot sees the precision markings of AC 150/5340-1M Figure A-1", () => {
  const marks = runwayMarkings(rw1634).filter((m) => m.end === "16");
  const boxes = (kind) => marks.filter((m) => m.kind === kind).map((m) => inEndFeet(rw1634, 0, m));
  const stripes = boxes("threshold stripe");
  assert.equal(stripes.length, 12, "Table 2-2: 12 stripes on a 150-ft runway");
  assert.ok(stripes.every((b) => near(b.x0, 20) && near(b.x1, 170) && near(b.y1 - b.y0, 5.75)), "150 ft long, 5.75 ft wide, from 20 ft");
  assert.ok(near(Math.min(...stripes.filter((b) => b.y0 > 0).map((b) => b.y0)) * 2, 11.5), "innermost pair 11.5 ft apart");
  const digits = boxes("designator");
  assert.ok(near(Math.min(...digits.map((b) => b.x0)), 210) && near(Math.max(...digits.filter((b) => b.x1 <= 270).map((b) => b.x1)), 270), "numbers 60 ft tall, 40 ft past the stripes");
  assert.ok(near(Math.min(...digits.map((b) => b.y0)), -21) && near(Math.max(...digits.map((b) => b.y1)), 21), "'16' is 7 + 15 + 20 = 42 ft wide, centred");
  const aim = boxes("aiming point");
  assert.equal(aim.length, 2);
  assert.ok(aim.every((b) => near(b.x0, 1020) && near(b.x1, 1170) && near(b.y1 - b.y0, 30)), "1,020 ft from the threshold, 150 x 30 ft");
  assert.ok(near(Math.min(...aim.map((b) => Math.abs(b.y0) < Math.abs(b.y1) ? Math.abs(b.y0) : Math.abs(b.y1))) * 2, 72), "inner sides 72 ft apart");
  // Table 2-4: both ends precision, 6,549 ft between thresholds (5,990 to 6,989): less two groupings each side.
  const tdz = boxes("touchdown zone").filter((b) => b.y0 > 0);
  const groups = [...new Set(tdz.map((b) => Math.round(b.x0)))].map((x) => [x, tdz.filter((b) => Math.round(b.x0) === x).length]);
  assert.deepEqual(groups, [[520, 3], [1520, 2], [2020, 2]]);
  assert.ok(tdz.every((b) => near(b.x1 - b.x0, 75) && near(b.y1 - b.y0, 6)));
  const cl = runwayMarkings(rw1634).filter((m) => m.kind === "centreline").map((m) => inEndFeet(rw1634, 0, m)).sort((a, b) => a.x0 - b.x0);
  assert.ok(near(cl[0].x0, 310) && near(cl[0].x1 - cl[0].x0, 120) && near(cl[1].x0 - cl[0].x1, 80), "120-ft stripes, 80-ft gaps, from 40 ft past the numbers");
  assert.ok(cl.every((b) => near(b.y1 - b.y0, 3) && b.x1 - b.x0 >= 80 - 0.01), "36 in wide; no stripe under 80 ft");
  for (let i = 1; i < cl.length; i++) assert.ok(cl[i].x0 - cl[i - 1].x1 >= 40 - 0.01, "no gap under 40 ft");
});

test("touchdown zone groupings follow AC 150/5340-1M Tables 2-3 and 2-4 for other runway lengths", () => {
  const sized = (lengthFt, otherCategory) => {
    const rw = { ...rw1634, length: lengthFt * FT, ends: [rw1634.ends[0], { ...rw1634.ends[1], category: otherCategory }] };
    const tdz = runwayMarkings(rw).filter((m) => m.kind === "touchdown zone" && m.end === "16");
    return new Set(tdz.map((m) => Math.round(inEndFeet(rw, 0, m).x0))).size;
  };
  assert.equal(sized(7990, "precision"), 5, "Table 2-4: 7,990 ft or more, full set");
  assert.equal(sized(7989, "precision"), 4, "less one grouping");
  assert.equal(sized(5990, "precision"), 3, "less two groupings");
  assert.equal(sized(4990, "precision"), 2, "less three groupings");
  assert.equal(sized(6065, "visual"), 5, "Table 2-3: 6,065 ft or more, full set");
  assert.equal(sized(5565, "visual"), 4);
  assert.equal(sized(4565, "visual"), 2);
});

test("runway 29's displaced threshold is marked and lit where NASR puts it", () => {
  const e29 = rw1129.ends[1];
  assert.ok(near(e29.threshold / FT, 1292), "NASR: 1,292 ft displaced");
  const marks = runwayMarkings(rw1129).filter((m) => m.end === "29");
  const bar = marks.filter((m) => m.kind === "threshold bar").map((m) => inEndFeet(rw1129, 1, m));
  assert.equal(bar.length, 1);
  assert.ok(near(bar[0].x0, 0) && near(bar[0].x1, 10), "a 10-ft bar on the landing side of the displaced threshold");
  const arrows = marks.filter((m) => m.kind === "displaced threshold arrow").map((m) => inEndFeet(rw1129, 1, m));
  assert.ok(arrows.length > 0 && arrows.every((b) => b.x1 <= 0 && b.x0 >= -1292 - 0.01), "arrows lie in the displaced area");
  const digits = marks.filter((m) => m.kind === "designator").map((m) => inEndFeet(rw1129, 1, m));
  assert.ok(near(Math.min(...digits.map((b) => b.x0)), 17), "basic marking: numbers 20 ft past the displaced threshold, the 9's tail 3 ft nearer (Rule of 69)");
  // Lights: red towards the approach in the displaced area; green threshold lights outboard of the edge line.
  const lights = runwayLights(rw1129);
  const inDisplaced = lights.filter((l) => l.kind === "edge" && rw1129.length - l.s < e29.threshold);
  assert.ok(inDisplaced.length > 0 && inDisplaced.every((l) => l.seen.b === "red"));
  const green = lights.filter((l) => l.kind === "threshold" && l.seen.b === "green");
  const edgeOffset = Math.max(...lights.filter((l) => l.kind === "edge").map((l) => Math.abs(l.c)));
  assert.equal(green.length, 6, "two groups of three on a visual MIRL runway");
  assert.ok(green.every((l) => Math.abs(l.c) >= edgeOffset - 1e-6 && near(rw1129.length - l.s, e29.threshold - 5 * FT, 1e-6)));
});

test("lights at HPN come from the NASR codes with the colours of AC 150/5340-30J", () => {
  const lights = runwayLights(rw1634);
  const kinds = (k) => lights.filter((l) => l.kind === k);
  // HIRL: white, yellow towards an instrument approach in the last 2,000 ft.
  const edge = kinds("edge");
  assert.ok(edge.every((l) => l.brightness === 1), "HIGH intensity edge lights");
  for (const l of edge) {
    assert.equal(l.seen.a, rw1634.length - l.s < 2000 * FT ? "yellow" : "white");
    assert.equal(l.seen.b, l.s < 2000 * FT ? "yellow" : "white");
  }
  assert.ok(edge.every((l, i) => i < 2 || l.s - edge[i - 2].s <= 200 * FT + 1e-9), "no more than 200 ft apart");
  // Threshold: green to the arriving pilot, red to one rolling out towards it.
  const t16 = kinds("threshold").filter((l) => l.s < 0);
  assert.ok(t16.every((l) => l.seen.a === "green" && (l.seen.b === "red" || l.seen.b === null)));
  // Centreline: last 1,000 ft red, then alternating from 3,000 ft, as seen in the direction of travel.
  const cl = kinds("centreline").sort((a, b) => a.s - b.s);
  assert.ok(cl.filter((l) => rw1634.length - l.s <= 1000 * FT).every((l) => l.seen.a === "red"));
  const coded = cl.filter((l) => rw1634.length - l.s > 1000 * FT && rw1634.length - l.s <= 3000 * FT);
  assert.equal(coded[0].seen.a, "red");
  assert.ok(coded.every((l, i) => i === 0 || l.seen.a !== coded[i - 1].seen.a), "alternating");
  assert.ok(cl.filter((l) => rw1634.length - l.s > 3000 * FT).every((l) => l.seen.a === "white"));
  // Touchdown zone lights on 16 only: 30 bars of 3 on each side from 100 to 3,000 ft, facing the approach.
  const tdz = kinds("touchdown zone");
  assert.equal(tdz.length, 30 * 3 * 2);
  assert.ok(tdz.every((l) => l.seen.a === "white" && l.seen.b === null));
  // MALSR on 16: seven bars from 200 to 1,400 ft before the threshold, plus wing bars at 1,000 ft.
  const als = kinds("approach");
  assert.deepEqual([...new Set(als.map((l) => Math.round(-l.s / FT)))].sort((a, b) => a - b), [200, 400, 600, 800, 1000, 1200, 1400]);
  assert.equal(als.length, 7 * 5 + 10);
  // REIL on 34 (and 11), not 16; flashing.
  const reil = kinds("REIL");
  assert.equal(reil.length, 2);
  assert.ok(reil.every((l) => l.s > rw1634.length && l.flash && l.seen.b === "white"));
  assert.ok(runwayLights(rw1129).filter((l) => l.kind === "edge").every((l) => l.brightness < 1), "11/29 has medium intensity edge lights");
  assert.equal(runwayLights(rw1129).filter((l) => l.kind === "centreline").length, 0, "no centreline lights on 11/29");
});

test("on a phone the PAPI's four units stay four, in order, centred where the bar really is", async () => {
  const { papiOnScreen, PAPI_DISPLAY } = await import("../web/aids.js");
  // A mile out on a phone: 1.8 px between units, a little tilted.
  const tight = [0, 1, 2, 3].map((i) => ({ x: 200 + 1.8 * i, y: 400 + 0.2 * i }));
  const shown = papiOnScreen(tight);
  const mean = (a, k) => a.reduce((s, p) => s + p[k], 0) / a.length;
  assert.ok(Math.abs(mean(shown, "x") - mean(tight, "x")) < 1e-9 && Math.abs(mean(shown, "y") - mean(tight, "y")) < 1e-9);
  for (let i = 1; i < 4; i++) {
    assert.ok(Math.abs(Math.hypot(shown[i].x - shown[i - 1].x, shown[i].y - shown[i - 1].y) - PAPI_DISPLAY.spacing) < 1e-9);
    assert.ok(shown[i].x > shown[i - 1].x, "order kept");
  }
  // Close in, already far apart: shown exactly where they are.
  const wide = [0, 1, 2, 3].map((i) => ({ x: 100 + 20 * i, y: 300 }));
  assert.deepEqual(papiOnScreen(wide).map(({ x, y }) => [x, y]), wide.map(({ x, y }) => [x, y]));
  assert.ok(papiOnScreen(wide).every((p) => p.d === PAPI_DISPLAY.diameter));
  // All on one pixel: still four, spread horizontally.
  assert.equal(new Set(papiOnScreen(Array(4).fill({ x: 5, y: 5 })).map((p) => p.x)).size, 4);
});
