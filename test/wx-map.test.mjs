// The mapping (web/wx/map.js): scenario lines, the cloud state, haze, the windsock and the briefing, from one record.
// Validation rows against Lawrence (2005), BAMS 86, 225-233, Table 3 (t = 15 C), and the standard atmosphere.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  scenarioLines, wxScenarioText, cloudState, atmosphereState, surfaceWind, briefing, mapWeather, column, parcel, at,
  stationPressure, pressureAltitude, densityAltitudeOf, density, geopotential, dewPoint, lclIterative, rh,
  flightCategory, carbIcing, skyFraction, LCL_PER_K,
} from "../web/wx/map.js";
import { completeWx, quantiseWx, encodeWx } from "../web/wx/blob.js";
import { decodeMetar } from "../web/wx/metar.js";
import { row } from "./support/rows.mjs";

const LAW = "Lawrence 2005 Table 3";

test("LCL: Lawrence 2005 eq. 22 and the iterative LCL against his Table 3 (t = 15 C)", () => {
  for (const [R, iterative, eq22] of [[0.9, 204.8, 203.4], [0.7, 678.6, 678.4], [0.5, 1282.9, 1292.8]]) {
    const td = dewPoint(15, R);
    row(`LCL eq. 22, RH ${R * 100} %`, eq22, LCL_PER_K * (15 - td), 0.15, LAW);
    // His iterative values against this module's dry ascent to saturation (1000 hPa): his stated eq. 22 accuracy is
    // +-2 %; the iteration agrees to 0.3 %.
    row(`LCL iterative, RH ${R * 100} %`, iterative, Number(lclIterative(15, td, 1000).toFixed(1)), 0.003 * iterative, LAW);
  }
});

test("the standard atmosphere: identities that pin the station-pressure, pressure- and density-altitude formulas", () => {
  const src = "ICAO standard atmosphere (identity)";
  row("station pressure at sea level, QNH 1013.25", 1013.25, stationPressure(1013.25, 0), 1e-9, src);
  // A standard day at a 1,000 m field: pressure altitude is the field's geopotential height, and density altitude equals it.
  const z = 1000, H = geopotential(z);
  const p = stationPressure(1013.25, z);
  row("pressure altitude ft, standard day, 1000 m field", Math.round(H / 0.3048), Math.round(pressureAltitude(p)), 0.5, src);
  const tStd = 15 - 0.0065 * H;
  row("density altitude ft, standard day", Math.round(pressureAltitude(p)), Math.round(densityAltitudeOf(density(p, tStd))), 1, src);
  // The NWS altimeter-setting equation's constant, 8.417286e-5 (in Ps^0.190263 + 8.417286e-5 H), is L/T0 * 1013.25^(1/N).
  row("altimeter-setting constant", 8.417286e-5, Number((0.0065 / 288.15 * Math.pow(1013.25, 0.190263)).toExponential(6)), 2e-10, "NWS ASOS altimeter setting equation (constant from memory)");
  // Hot day at KHPN-like 134 m: 35 C, QNH 1010: density altitude about 2,700 ft (the rule of thumb, 120 ft per C of
  // ISA deviation, gives 2,550 + pressure altitude 230 = 2,780).
  const da = densityAltitudeOf(density(stationPressure(1010, 134), 35));
  const thumb = pressureAltitude(stationPressure(1010, 134)) + 120 * (35 - (15 - 0.0065 * 134));
  row("density altitude ft, 35 C at 134 m, QNH 1010", Math.round(thumb), Math.round(da), 150, "rule of thumb 120 ft/C (FAA PHAK, from memory)");
});

const HPN = completeWx({
  station: "KHPN", time: 1721779200, lat: 41.0669, lon: -73.7075, elevation: 134, qnh: 1019.1, t: 22.8, td: 21.1,
  wind: { dir: 90, kt: 4, gust: 0 }, visibility: 16093,
  clouds: [{ cover: "BKN", base: 2400 }, { cover: "BKN", base: 4600 }],
  levels: [
    { h: 20, t: 25.9, td: 22.1, dir: 0, kt: 0 },           // below the station: dropped
    { h: 465, t: 22.5, td: 19.2, dir: 95, kt: 7 },
    { h: 847, t: 21.0, td: 17.7, dir: 261, kt: 5 },
    { h: 1500, t: 17.0, td: 14.9, dir: 240, kt: 10 },
    { h: 3150, t: 8.2, td: 7.9, dir: 250, kt: 18 },
    { h: 5800, t: -6.5, td: -20.0, dir: 260, kt: 30 },
  ],
  land: "urban", seed: 4242, sources: { obs: "iem", profile: "raob" },
});

test("scenario lines: the contract's grammar, fixed decimals, one per directive, deterministic", () => {
  const lines = scenarioLines(HPN);
  assert.deepEqual(lines, [
    "wx station 134 1019.1 22.8 21.1 90 4",
    "wx level 465 22.5 19.2 95 7",
    "wx level 847 21.0 17.7 261 5",
    "wx level 1500 17.0 14.9 240 10",
    "wx level 3150 8.2 7.9 250 18",
    "wx level 5800 -6.5 -20.0 260 30",
    "wx turbulence 4242 auto",
    "wx thermals 4243 auto",
    "wx land urban",
    "wx sky 0.94",
    "wx time 1721779200",
  ]);
  assert.deepEqual(scenarioLines(quantiseWx(HPN)), lines, "the same after the record's own quantisation");
  // Gust, VRB, td above t, explicit thermals, no turbulence, microbursts, roughness, a sky override.
  const odd = completeWx({
    ...HPN, t: 10.04, td: 10.06, wind: { dir: null, kt: 3, gust: 12 }, turbulence: "none", thermals: { w: 2.56, zi: 1401 },
    microbursts: [{ north: 2000, east: -500, peak: 22.5, radius: 1100, height: 40, start: 90 }, { north: 0, east: 0, peak: 10, radius: 800, height: null, start: null }],
    roughness: 0.5, sky: 0.25, levels: [{ h: 900, t: 5, td: 7, dir: 300, kt: 20 }],
  });
  assert.deepEqual(scenarioLines(odd), [
    "wx station 134 1019.1 10.0 10.0 300 3 0.500",
    "wx level 900 5.0 5.0 300 20",
    "wx gust 12",
    "wx thermals 4243 2.56 1401",
    "wx land urban",
    "wx sky 0.25",
    "wx microburst 2000 -500 22.5 1100 40 90",
    "wx microburst 0 0 10.0 800",
    "wx time 1721779200",
  ]);
  for (const l of scenarioLines(odd)) assert.doesNotMatch(l, /-0(\.0+)?(\s|$)/, "no negative zero");
});

test("a preset's weather lines are dropped and its other lines kept", () => {
  const text = wxScenarioText("wind surface 250 15\nwind 3000 270 22\ngusts 25 7\nturbulence 3 wind\nday 993 25\nfail engine above 400\nload 340 300 28 0", HPN);
  const lines = text.split("\n");
  assert.deepEqual(lines.slice(0, 2), ["fail engine above 400", "load 340 300 28 0"]);
  assert.equal(lines.filter((l) => /^(day|wind|gusts|turbulence) /.test(l)).length, 0);
  assert.equal(lines.slice(2).join("\n"), scenarioLines(HPN).join("\n"));
});

// The cloud renderer's state fields (origin/lookdev-clouds web/lab/hero/clouds/weather.js DEFAULT_STATE and PRESETS).
const CLOUD_KEYS = ["cover", "growth", "towers", "deck", "cirrus", "base", "deckBase", "deckThick", "cirrusAlt", "seed", "variability", "wind", "shear", "density", "offset", "preset"].sort();

test("the cloud state has the renderer's shape; cumulus at the LCL; decks, towers and cirrus from the layers", () => {
  const clear = cloudState(completeWx({ ...HPN, clouds: [], levels: [], t: 20, td: 10 }));
  assert.deepEqual(Object.keys(clear).sort(), CLOUD_KEYS);
  assert.equal(clear.base, 134 + 1250, "no layers: the base is the LCL, 125 m/K x 10 K");
  assert.equal(clear.cover, 0);
  const cu = cloudState(completeWx({ ...HPN, t: 20, td: 10, levels: [], clouds: [{ cover: "SCT", base: 4000 }] }));
  assert.equal(cu.cover, 0.38, "SCT near the LCL on a 10 K spread: cumulus");
  assert.equal(cu.base, 134 + 1250, "at the LCL, not the reported 4000 ft (1219 m)");
  const cb = cloudState(completeWx({ ...HPN, t: 28, td: 18, levels: [], clouds: [{ cover: "SCT", base: 6000, type: "CB" }, { cover: "BKN", base: 25000 }] }));
  assert.equal(cb.towers, 0.6);
  assert.equal(cb.growth, 1.6);
  assert.equal(cb.base, Math.round(134 + 6000 * 0.3048), "a CB base reported far from the LCL (1,829 m against 1,250 m) is the observation");
  const cbNear = cloudState(completeWx({ ...HPN, t: 28, td: 18, levels: [], clouds: [{ cover: "SCT", base: 3000, type: "CB" }] }));
  assert.equal(cbNear.base, 134 + 1250, "a CB base within the window of the LCL (914 m against 1,250 m) is put at the LCL");
  assert.equal(cb.cirrus, 0.63);
  assert.equal(cb.cirrusAlt, 134 + Math.round(25000 * 0.3048));
  const deck = cloudState(HPN);
  assert.equal(deck.deck, 0.7, "BKN024 on a 1.7 K spread is a deck, not cumulus");
  assert.equal(deck.deckBase, 134 + Math.round(2400 * 0.3048));
  assert.equal(deck.wind[0], Math.round(at(column(HPN), deck.base).dir), "the wind at the cumulus base (the LCL), interpolated by components");
  assert.equal(deck.wind[1], Number((at(column(HPN), deck.base).kt * 1852 / 3600).toFixed(2)), "m/s");
});

test("instability from the profile: a deep moist-unstable day grows towers, a capped one does not", () => {
  const unstable = completeWx({
    ...HPN, elevation: 300, qnh: 1012, t: 32, td: 22, clouds: [{ cover: "SCT", base: 4000 }], wx: {},
    levels: [[1000, 26, 19], [2000, 18.5, 14], [3000, 11, 7], [4500, 0, -6], [6000, -11, -20], [8000, -27, -38], [10000, -43, -55]].map(([h, t, td]) => ({ h, t, td, dir: 250, kt: 20 })),
  });
  const air = parcel(column(unstable), stationPressure(unstable.qnh, unstable.elevation));
  assert.ok(air.cape > 1500, `CAPE ${air.cape.toFixed(0)} J/kg on a 32/22 day under a 7 K/km lapse`);
  const c = cloudState(unstable);
  assert.ok(c.towers > 0.3 && c.growth >= 1.5, `towers ${c.towers}, growth ${c.growth}`);
  const capped = completeWx({ ...unstable, levels: [[700, 30, 10], [1100, 33, 0], [3000, 22, -10], [6000, 2, -30]].map(([h, t, td]) => ({ h, t, td, dir: 250, kt: 10 })) });
  const cap = parcel(column(capped), stationPressure(capped.qnh, capped.elevation));
  assert.ok(cap.cape < 50, `an inversion at 1 km caps it: CAPE ${cap.cape.toFixed(0)}`);
  assert.equal(cloudState(capped).towers, 0);
});

test("haze: Koschmieder extinction from the visibility, and clear air when the report is capped", () => {
  const src = "Koschmieder 3.912 / V";
  const ten = atmosphereState(completeWx({ ...HPN, visibility: 10000, wx: { haze: true } }));
  row("extinction at 10 km, 1/m", 3.912e-4, ten.extinction, 1e-12, src);
  assert.ok(ten.hazeScale > 4 && ten.hazeScale < 5);
  const capped = atmosphereState(completeWx({ ...HPN, visibility: 16093 }));
  assert.equal(capped.visibility, 40000, "10 SM with nothing obscuring: taken as 40 km");
  assert.equal(capped.assumedClear, true);
  row("haze scale at the clear reference", 1, capped.hazeScale, 1e-12, "definition");
  const fog = atmosphereState(completeWx({ ...HPN, visibility: 400, wx: { fog: true, precip: "drizzle", intensity: "light" } }));
  assert.equal(fog.visibility, 400);
  assert.deepEqual(fog.precipitation, { kind: "drizzle", intensity: "light", rate: 1.3, showers: false, thunderstorm: false });
});

test("the windsock: gusts only above the mean, VRB flies the lowest level's direction", () => {
  assert.deepEqual(surfaceWind(completeWx({ ...HPN, wind: { dir: 270, kt: 20, gust: 35 } })).gust, 35);
  assert.equal(surfaceWind(completeWx({ ...HPN, wind: { dir: 270, kt: 20, gust: 20 } })).gust, null);
  const vrb = surfaceWind(completeWx({ ...HPN, wind: { dir: null, kt: 3, gust: 0 } }));
  assert.equal(vrb.variable, true);
  assert.equal(vrb.flyDir, 95);
  assert.equal(surfaceWind(completeWx({ ...HPN, wind: { dir: 0, kt: 0, gust: 0 } })).calm, true);
});

test("flight category against the handbook's KOKC and AWC's own fltCat", () => {
  const kokc = decodeMetar("METAR KOKC 011955Z AUTO 22015G25KT 180V250 3/4SM R17L/2600FT +TSRA BR OVC010CB 18/16 A2992 RMK AO2 TSB25 TS OHD MOV E SLP132");
  row("KOKC category (OVC010, 3/4 SM)", "LIFR", flightCategory(1000, kokc.visibility.sm), null, "FAA definitions: visibility under 1 SM is LIFR");
  const awc = JSON.parse(readFileSync(new URL("./fixtures/wx/awc_metar_khpn.json", import.meta.url), "utf8"));
  for (const ob of awc) {
    const m = decodeMetar(ob.rawOb);
    const ceil = m.sky.filter((l) => ["BKN", "OVC", "VV"].includes(l.cover)).reduce((a, l) => Math.min(a, l.base), Infinity);
    row(`AWC ${ob.reportTime} fltCat`, ob.fltCat, flightCategory(ceil, m.visibility.sm), null, "AWC Data API JSON (fixture)");
  }
  assert.equal(flightCategory(499, 10), "LIFR");
  assert.equal(flightCategory(500, 10), "IFR");
  assert.equal(flightCategory(999, 10), "IFR");
  assert.equal(flightCategory(1000, 10), "MVFR");
  assert.equal(flightCategory(3000, 10), "MVFR");
  assert.equal(flightCategory(3100, 10), "VFR");
  assert.equal(flightCategory(null, 5), "MVFR");
  assert.equal(flightCategory(null, 5.1), "VFR");
  assert.equal(flightCategory(null, 2.9), "IFR");
});

test("carburettor icing: the CAA Safety Sense 14 chart's statements (eye-digitised bands)", () => {
  const src = "CAA Safety Sense 14 (2023) p.5";
  // "more of a risk in the range between 0 C and 10 C and with high relative humidity"
  row("5 C, RH 90 %", "serious-any", carbIcing(5, dewPoint(5, 0.9)).band, null, src);
  // "serious icing at descent power with the outside air temperature above 25 C and with relative humidity as low as 30 %"
  row("26 C, RH 30 %", "serious-descent", carbIcing(26, dewPoint(26, 0.3)).band, null, src);
  // Hot and dry, off the chart's bands
  row("35 C, Td -5 C", "none", carbIcing(35, -5).band, null, src);
  row("-20 C, Td -25 C", "none", carbIcing(-20, -25).band, null, src);
  assert.equal(carbIcing(20, 12).band, "moderate-cruise");
  assert.equal(carbIcing(30, 15).band, "serious-descent");
  assert.equal(carbIcing(34, 14).band, "light");
});

test("the briefing: winds and temperatures aloft, freezing level, LCL, density altitude", () => {
  const b = briefing(HPN);
  assert.equal(b.elevationFt, 440);
  assert.equal(b.lcl.m, Math.round(125 * (22.8 - 21.1)));
  assert.ok(Math.abs(b.lcl.iterativeM - b.lcl.m) < 0.05 * b.lcl.m + 10, `iterative ${b.lcl.iterativeM} vs eq. 22 ${b.lcl.m}`);
  // 3000 ft = 914.4 m, between 847 and 1500 m.
  const c = at(column(HPN), 914.4);
  assert.equal(b.aloft[0].ft, 3000);
  assert.equal(b.aloft[0].t, Number(c.t.toFixed(0)));
  assert.equal(b.aloft[0].dir, Math.round(c.dir / 10) * 10);
  assert.equal(b.aloft[3].ft, 12000);
  assert.ok(b.aloft[3].kt !== null);
  // 0 C between 3150 m (8.2) and 5800 m (-6.5): 3150 + 2650 x 8.2 / 14.7.
  assert.equal(b.freezing.length, 1);
  assert.equal(b.freezing[0].ft, Math.round((3150 + 2650 * 8.2 / 14.7) / 0.3048));
  assert.equal(b.category, "MVFR", "BKN024: ceiling 2,400 ft");
  assert.equal(b.relativeHumidity, Math.round(100 * rh(22.8, 21.1)));
  const thumb = b.pressureAltitudeFt + 120 * b.isaDeviation;
  assert.ok(Math.abs(b.densityAltitudeFt - thumb) < 150, `DA ${b.densityAltitudeFt} ft against the 120 ft/C rule ${thumb.toFixed(0)}`);
  assert.ok(b.densityAltitudeMoistFt > b.densityAltitudeFt, "moist air is lighter");
  const none = briefing(completeWx({ ...HPN, levels: [] }));
  assert.equal(none.freezingEstimated, true);
  assert.equal(none.aloft[0].kt, null);
});

test("mapWeather is a pure function of the record", () => {
  const a = JSON.stringify(mapWeather(quantiseWx(HPN)));
  const b = JSON.stringify(mapWeather(quantiseWx(JSON.parse(JSON.stringify(HPN)))));
  assert.equal(a, b);
  assert.equal(skyFraction(HPN).toFixed(4), (1 - 0.25 * 0.25).toFixed(4));
  assert.ok(encodeWx(HPN).length < 300);
});
