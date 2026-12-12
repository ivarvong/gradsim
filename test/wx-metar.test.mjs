// METAR and TAF decoding (web/wx/metar.js) against the official decodes:
//   H-8083  FAA-H-8083-28B, Aviation Weather Handbook (2026), ch. 24 (METAR) and ch. 27 (TAF)
//   AC00-45 AC 00-45H (11/14/16), §3.1.5 (METAR) and §5.11.2.11.4 (TAF examples, pp. 5-90/5-91)
// and against AWC's own decode of the reports in the recorded fixtures (test/fixtures/wx/awc_*.json).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { decodeMetar, decodeTaf, reportTime, tafAt, INHG } from "../web/wx/metar.js";
import { row } from "./support/rows.mjs";

const T241 = "FAA-H-8083-28B Table 24-1";
const KOKC_SRC = "FAA-H-8083-28B §24.4.3, AC 00-45H §3.1.5";

test("KPNS, the handbook's worked METAR", () => {
  const m = decodeMetar("KPNS 030053Z 36005KT 10SM CLR 30/23 A2992 RMK AO2 SLP132 T03000233");
  row("KPNS station", "KPNS", m.station, null, T241);
  row("KPNS temperature C (T-group)", 30.0, m.temperature, 0.05, T241);
  row("KPNS dew point C (T-group)", 23.3, m.dewpoint, 0.05, T241);
  // The handbook prints 1013.3 mb for 29.92 inHg; 29.92 x 33.8639 = 1013.21. Within its own rounding.
  row("KPNS altimeter inHg", 29.92, m.altimeter.inHg, 0.005, T241);
  row("KPNS altimeter hPa", 1013.3, m.altimeter.hPa, 0.1, T241);
  row("KPNS sea-level pressure hPa", 1013.2, m.remarks.slp, 0.05, T241);
  row("KPNS wind from deg", 360, m.wind.dir, 0, T241);
  row("KPNS wind kt", 5, m.wind.speed, 0, T241);
  row("KPNS visibility SM (10 or more)", 10, m.visibility.sm, 0, T241);
  row("KPNS sky", "CLR", m.clear, null, T241);
  row("KPNS cloud layers", 0, m.sky.length, 0, T241);
  assert.equal(m.remarks.ao, 2);
  assert.deepEqual(m.unparsed, []);
  // Relative humidity 67 % from 30.0/23.3 (Magnus, Lawrence 2005 coefficients).
  const es = (t) => 6.1094 * Math.exp(17.625 * t / (t + 243.04));
  row("KPNS RH %", 67, 100 * es(m.dewpoint) / es(m.temperature), 0.5, T241);
});

test("KOKC, the handbook's element-by-element METAR", () => {
  const m = decodeMetar("METAR KOKC 011955Z AUTO 22015G25KT 180V250 3/4SM R17L/2600FT +TSRA BR OVC010CB 18/16 A2992 RMK AO2 TSB25 TS OHD MOV E SLP132");
  row("KOKC day", 1, m.day, 0, KOKC_SRC);
  row("KOKC time", "1955", `${m.hour}${m.minute}`, null, KOKC_SRC);
  row("KOKC AUTO", true, m.auto, null, KOKC_SRC);
  row("KOKC wind from deg", 220, m.wind.dir, 0, KOKC_SRC);
  row("KOKC wind kt", 15, m.wind.speed, 0, KOKC_SRC);
  row("KOKC gust kt", 25, m.wind.gust, 0, KOKC_SRC);
  row("KOKC variable from deg", 180, m.wind.varFrom, 0, KOKC_SRC);
  row("KOKC variable to deg", 250, m.wind.varTo, 0, KOKC_SRC);
  row("KOKC visibility SM", 0.75, m.visibility.sm, 0, KOKC_SRC);
  row("KOKC RVR 17L ft", { runway: "17L", min: 2600, unit: "ft" }, { runway: m.rvr[0].runway, min: m.rvr[0].min, unit: m.rvr[0].unit }, null, KOKC_SRC);
  row("KOKC weather 1", "thunderstorm with heavy rain", m.elements.find((e) => e.code === "+TSRA").text, null, KOKC_SRC);
  row("KOKC weather 2", "mist", m.elements.find((e) => e.code === "BR").text, null, KOKC_SRC);
  row("KOKC sky", { cover: "OVC", base: 1000, type: "CB" }, m.sky[0], null, KOKC_SRC);
  row("KOKC temperature C", 18, m.temperature, 0, KOKC_SRC);
  row("KOKC dew point C", 16, m.dewpoint, 0, KOKC_SRC);
  row("KOKC altimeter inHg", 29.92, m.altimeter.inHg, 0.005, KOKC_SRC);
  row("KOKC SLP hPa", 1013.2, m.remarks.slp, 0.05, KOKC_SRC);
  assert.equal(m.weather[0].thunderstorm, true);
  assert.equal(m.weather[0].intensity, "heavy");
  assert.deepEqual(m.weather[0].precipitation, ["RA"]);
  assert.deepEqual(m.unparsed, []);
  assert.match(m.remarks.raw, /TS OHD MOV E/, "remarks not decoded are kept verbatim");
});

test("the handbook's small examples (§24.4.3.5 wind, §24.4.3.8.6 weather, visibility, RVR)", () => {
  const src = "FAA-H-8083-28B §24.4.3";
  const one = (code) => decodeMetar(`KXXX 010000Z ${code}`);
  let m = one("05008KT");
  row("05008KT", "050 8", `${String(m.wind.dir).padStart(3, "0")} ${m.wind.speed}`, null, src);
  m = one("27020G35KT");
  row("27020G35KT", "270 20 G35", `${m.wind.dir} ${m.wind.speed} G${m.wind.gust}`, null, src);
  m = one("21010KT 180V240");
  row("21010KT 180V240", "180-240 at 10", `${m.wind.varFrom}-${m.wind.varTo} at ${m.wind.speed}`, null, src);
  m = one("VRB03KT");
  row("VRB03KT", "variable at 3", `${m.wind.variable ? "variable" : m.wind.dir} at ${m.wind.speed}`, null, src);
  m = one("00000KT");
  row("00000KT", "calm", m.wind.calm ? "calm" : "not calm", null, src);
  m = one("00000KT M1/4SM");
  row("M1/4SM", "less than 0.25 SM", `${m.visibility.lessThan ? "less than" : "?"} ${m.visibility.sm} SM`, null, src);
  m = one("00000KT 1/4SM R01L/0600V1000FT");
  row("R01L/0600V1000FT", "01L 600-1000 ft", `${m.rvr[0].runway} ${m.rvr[0].min}-${m.rvr[0].max} ${m.rvr[0].unit}`, null, src);
  m = one("00000KT 1/4SM -FZRA FG");
  row("-FZRA FG", "light freezing rain; fog", m.elements.slice(-2).map((e) => e.text).join("; "), null, src);
  m = one("00000KT 1/4SM +FC TSRAGR BR");
  row("+FC TSRAGR BR", "tornado or waterspout; thunderstorm with moderate rain and hail; mist", m.elements.slice(-3).map((e) => e.text).join("; "), null, src);
  assert.deepEqual(m.weather[1].phenomena, ["RA", "GR"]);
  m = one("00000KT 1 1/2SM BR");
  assert.equal(m.visibility.sm, 1.5, "a whole and a fraction are two tokens");
  m = one("00000KT P6SM");
  assert.equal(m.visibility.greaterThan, true);
});

test("the metric forms: MPS, metres, CAVOK, Q, VV, and an ICAO trend", () => {
  let m = decodeMetar("EGLL 121220Z 24012MPS 9999 FEW025TCU SCT040 BKN100 12/06 Q1009 NOSIG");
  assert.equal(m.wind.speed, Math.round(12 * 3600 / 1852));
  assert.equal(m.visibility.m, 10000);
  assert.equal(m.visibility.greaterThan, true);
  assert.deepEqual(m.sky.map((l) => [l.cover, l.base, l.type]), [["FEW", 2500, "TCU"], ["SCT", 4000, null], ["BKN", 10000, null]]);
  assert.equal(m.altimeter.hPa, 1009);
  assert.equal(m.trend, "NOSIG");
  m = decodeMetar("LFPG 121230Z 18004KT CAVOK 21/10 Q1022");
  assert.equal(m.visibility.cavok, true);
  m = decodeMetar("KSFO 121256Z 00000KT 0400 R28L/1200FT/D FG VV002 11/11 A3002 RMK AO2 T01110106");
  assert.equal(m.visibility.m, 400);
  assert.deepEqual(m.sky[0], { cover: "VV", base: 200, type: null });
  assert.equal(m.rvr[0].trend, "D");
  assert.equal(m.temperature, 11.1);
  assert.equal(m.dewpoint, 10.6);
  m = decodeMetar("KMSP 121253Z COR 32011KT 5SM -SN BR OVC012 M07/M09 A3001 RMK AO2 SLP181 T10671089");
  assert.equal(m.cor, true);
  assert.equal(m.temperature, -6.7);
  assert.equal(m.dewpoint, -8.9);
  assert.throws(() => decodeMetar("not a report"), /no station/);
});

test("the recorded AWC and IEM reports decode to what AWC's own decoder says", () => {
  const awc = JSON.parse(readFileSync(new URL("./fixtures/wx/awc_metar_khpn.json", import.meta.url), "utf8"));
  for (const ob of awc) {
    const m = decodeMetar(ob.rawOb);
    row(`AWC ${ob.reportTime} temp`, ob.temp, m.temperature, 0.05, "AWC Data API JSON (fixture)");
    row(`AWC ${ob.reportTime} dewp`, ob.dewp, m.dewpoint, 0.05, "AWC Data API JSON (fixture)");
    // AWC's hPa is not exactly A x 33.8639 (1024.5 for A3025, 1024.38 by the factor): it agrees within half the
    // report's 0.01 inHg step (0.17 hPa), which is all the coded group can say.
    row(`AWC ${ob.reportTime} altim hPa`, ob.altim, m.altimeter.hPa, 0.17, "AWC Data API JSON (fixture)");
    row(`AWC ${ob.reportTime} slp hPa`, ob.slp, m.remarks.slp, 0.05, "AWC Data API JSON (fixture)");
    row(`AWC ${ob.reportTime} time`, ob.obsTime, reportTime(m.day, m.hour, m.minute, ob.obsTime + 3 * 86400), 0, "AWC Data API JSON (fixture)");
    assert.deepEqual(m.unparsed, []);
  }
  const csv = readFileSync(new URL("./fixtures/wx/iem_asos_hpn.csv", import.meta.url), "utf8").trim().split("\n").slice(1);
  for (const line of csv) {
    const m = decodeMetar(line.split(",").slice(5).join(","));
    assert.equal(m.station, "KHPN");
    assert.deepEqual(m.sky.map((l) => l.cover + l.base), ["BKN2400", "BKN4600"]);
  }
  assert.equal(0.01 * INHG, 0.338639);
});

test("KPIR, the TAF of AC 00-45H §5.11.2.11.4", () => {
  const src = "AC 00-45H §5.11.2.11.4";
  const t = decodeTaf("KPIR 111140Z 1112/1212 13012KT P6SM BKN100 WS020/35035KT TEMPO 1112/1114 5SM BR FM111500 16015G25KT P6SM SCT040 BKN250 FM120000 14012KT P6SM BKN080 OVC150 PROB30 1200/1204 3SM TSRA BKN030CB FM120400 14008KT P6SM SCT040 OVC080 TEMPO 1204/1208 3SM TSRA OVC030CB");
  row("KPIR issued", "11 1140Z", `${t.issued.day} ${t.issued.hour}${t.issued.minute}Z`, null, src);
  row("KPIR valid", "11 12Z to 12 12Z", `${t.valid.from.day} ${t.valid.from.hour}Z to ${t.valid.to.day} ${t.valid.to.hour}Z`, null, src);
  const g = t.groups;
  row("KPIR groups", ["BASE", "TEMPO", "FM", "FM", "PROB", "FM", "TEMPO"], g.map((x) => x.kind), null, src);
  row("KPIR base wind", "130 12", `${g[0].wind.dir} ${g[0].wind.speed}`, null, src);
  row("KPIR base visibility", "P6SM", `${g[0].visibility.greaterThan ? "P" : ""}${g[0].visibility.sm}SM`, null, src);
  row("KPIR base ceiling", "BKN 10000", `${g[0].sky[0].cover} ${g[0].sky[0].base}`, null, src);
  row("KPIR wind shear", { height: 2000, dir: 350, speed: 35 }, g[0].windShear, null, src);
  row("KPIR TEMPO 1112/1114", "5 SM BR", `${g[1].visibility.sm} SM ${g[1].weather[0].raw}`, null, src);
  row("KPIR FM111500", "160 15 G25 SCT040 BKN250", `${g[2].wind.dir} ${g[2].wind.speed} G${g[2].wind.gust} ${g[2].sky.map((l) => l.cover + String(l.base / 100).padStart(3, "0")).join(" ")}`, null, src);
  row("KPIR FM120000", "140 12 BKN080 OVC150", `${g[3].wind.dir} ${g[3].wind.speed} ${g[3].sky.map((l) => l.cover + String(l.base / 100).padStart(3, "0")).join(" ")}`, null, src);
  row("KPIR PROB30", "30 12 00-04Z 3 SM TSRA BKN030CB", `${g[4].probability} ${g[4].from.day} ${String(g[4].from.hour).padStart(2, "0")}-${String(g[4].to.hour).padStart(2, "0")}Z ${g[4].visibility.sm} SM ${g[4].weather[0].raw} ${g[4].sky[0].cover}030${g[4].sky[0].type}`, null, src);
  row("KPIR FM120400", "140 8 SCT040 OVC080", `${g[5].wind.dir} ${g[5].wind.speed} ${g[5].sky.map((l) => l.cover + String(l.base / 100).padStart(3, "0")).join(" ")}`, null, src);
  row("KPIR TEMPO 1204/1208", "3 SM TSRA OVC030CB", `${g[6].visibility.sm} SM ${g[6].weather[0].raw} ${g[6].sky[0].cover}030${g[6].sky[0].type}`, null, src);
  assert.deepEqual(t.unparsed, []);
});

test("KEYW, the amended TAF of AC 00-45H §5.11.2.11.4", () => {
  const src = "AC 00-45H §5.11.2.11.4";
  const t = decodeTaf("TAF AMD KEYW 131555Z 1316/1412 VRB03KT P6SM VCTS SCT025CB BKN250 TEMPO 1316/1318 2SM TSRA BKN020CB FM131800 VRB03KT P6SM SCT025 BKN250 TEMPO 1320/1324 1SM TSRA OVC010CB FM140000 VRB03KT P6SM VCTS SCT020CB BKN120 TEMPO 1408/1412 BKN020CB");
  row("KEYW amended", true, t.amended, null, src);
  row("KEYW issued", "13 1555Z", `${t.issued.day} ${t.issued.hour}${t.issued.minute}Z`, null, src);
  row("KEYW valid", "13 16Z to 14 12Z", `${t.valid.from.day} ${t.valid.from.hour}Z to ${t.valid.to.day} ${t.valid.to.hour}Z`, null, src);
  row("KEYW VRB03KT", "variable at 3 kt", t.groups[0].elements.find((e) => e.code === "VRB03KT").text.replace("wind ", ""), null, src);
  row("KEYW VCTS", "thunderstorm in the vicinity", t.groups[0].elements.find((e) => e.code === "VCTS").text, null, src);
  row("KEYW SCT025CB", "scattered at 2,500 ft with cumulonimbus", t.groups[0].elements.find((e) => e.code === "SCT025CB").text, null, src);
  assert.equal(t.groups[3].kind, "TEMPO");
  assert.equal(t.groups[3].to.hour, 24, "a period may end at hour 24");
  assert.deepEqual(t.unparsed, []);
});

test("the recorded TAFs, and the group in force at a time", () => {
  const awc = JSON.parse(readFileSync(new URL("./fixtures/wx/awc_taf_khpn.json", import.meta.url), "utf8"));
  const t = decodeTaf(awc[0].rawTAF);
  assert.equal(t.station, "KHPN");
  assert.deepEqual(t.unparsed, []);
  // AWC's own decode lists the base and each FM group: wind and time agree.
  const fm = t.groups.filter((g) => g.kind === "BASE" || g.kind === "FM");
  assert.equal(fm.length, awc[0].fcsts.length);
  fm.forEach((g, k) => {
    const f = awc[0].fcsts[k];
    assert.equal(g.wind.speed, f.wspd);
    assert.equal(g.wind.variable ? "VRB" : g.wind.dir, f.wdir);
    if (g.from) assert.equal(reportTime(g.from.day, g.from.hour, g.from.minute, awc[0].validTimeFrom), f.timeFrom);
  });
  const at = tafAt(t, awc[0].fcsts[2].timeFrom + 60, awc[0].validTimeFrom);
  assert.equal(at.prevailing, fm[2]);
});

test("reportTime picks the month nearest the reference, across month ends", () => {
  const ref = Date.UTC(2026, 11, 1, 2) / 1000;   // 1 Dec 2026 02Z
  assert.equal(new Date(reportTime(30, 23, 56, ref) * 1000).toISOString(), "2026-11-30T23:56:00.000Z");
  assert.equal(new Date(reportTime(1, 0, 56, ref) * 1000).toISOString(), "2026-12-01T00:56:00.000Z");
  // 31 November does not exist: 31 October (30.6 days before) or 31 December (30.4 days after), the nearer.
  assert.equal(new Date(reportTime(31, 12, 0, ref) * 1000).toISOString(), "2026-12-31T12:00:00.000Z");
  assert.equal(new Date(reportTime(31, 12, 0, ref - 3600 * 12) * 1000).toISOString(), "2026-10-31T12:00:00.000Z");
});
