// METAR, SPECI and TAF decoding: the report's text in, its fields in the units the report uses (kt, ft, statute
// miles or metres, C, inHg or hPa) and a plain-language line per element out. No network, no DOM.
//
// The code forms are those of FAA-H-8083-28B (Aviation Weather Handbook) chapters 24 (METAR) and 27 (TAF), AC 00-45H
// sections 3.1 and 5.11, and WMO-No. 306 FM 15/FM 51 for the metric forms US reports do not use (visibility in
// metres, Q altimeter, CAVOK, MPS winds). The tests (test/wx-metar.test.mjs) check the handbook's own examples.
//
//   decodeMetar(text)   { type, station, day, hour, minute, auto, cor, wind, visibility, rvr, weather, sky, temperature,
//                         dewpoint, altimeter, remarks, elements: [{ code, text }], unparsed: [] }
//   decodeTaf(text)     { station, amended, corrected, issued, valid, groups: [{ kind, probability, from, to, wind,
//                         visibility, weather, sky, windShear, elements }], unparsed: [] }
//   reportTime(day, hour, minute, near)   UTC seconds of a day-of-month time, in the month that puts it nearest `near`
//
// What is decoded and what is kept as text: the body completely; in remarks AO1/AO2, SLP, the T-group (tenths of a
// degree), PK WND, and the rest kept verbatim in remarks.raw (begin/end times, lightning, etc. are not decoded).

export const SM = 1609.344;           // metres per statute mile
export const FT = 0.3048;             // metres per foot
export const INHG = 33.8639;          // hPa per inch of mercury (at 0 C, standard gravity)
const KMH_KT = 1 / 1.852, MPS_KT = 3600 / 1852;

const INTENSITY = { "-": "light", "+": "heavy", "": "moderate", VC: "in the vicinity" };
const DESCRIPTOR = { MI: "shallow", PR: "partial", BC: "patches of", DR: "low drifting", BL: "blowing", SH: "showers", TS: "thunderstorm", FZ: "freezing" };
const PHENOMENON = {
  DZ: "drizzle", RA: "rain", SN: "snow", SG: "snow grains", IC: "ice crystals", PL: "ice pellets", GR: "hail", GS: "small hail or snow pellets",
  UP: "unknown precipitation", BR: "mist", FG: "fog", FU: "smoke", VA: "volcanic ash", DU: "widespread dust", SA: "sand", HZ: "haze", PY: "spray",
  PO: "dust or sand whirls", SQ: "squalls", FC: "funnel cloud", SS: "sandstorm", DS: "duststorm",
};
const PRECIP = new Set(["DZ", "RA", "SN", "SG", "IC", "PL", "GR", "GS", "UP"]);
const COVER = { FEW: "few", SCT: "scattered", BKN: "broken", OVC: "overcast", VV: "indefinite ceiling, vertical visibility" };
const WX = /^(-|\+|VC)?(MI|PR|BC|DR|BL|SH|TS|FZ)?((?:DZ|RA|SN|SG|IC|PL|GR|GS|UP|BR|FG|FU|VA|DU|SA|HZ|PY|PO|SQ|FC|SS|DS)*)$/;

const num = (s) => Number(s);
const signed = (s) => (s[0] === "M" ? -num(s.slice(1)) : num(s));
const fraction = (s) => { const [a, b] = s.split("/"); return num(a) / num(b); };
const compass = (deg) => ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"][Math.round(deg / 22.5) % 16];
const ft = (n) => n.toLocaleString("en-US");

/** A wind group: dddff(f)Gff(f)KT|MPS|KMH, VRBff, 00000KT. Speeds returned in kt (the unit is kept). */
function windGroup(tok) {
  const m = /^(\d{3}|VRB|\/\/\/)(\d{2,3}|\/\/)(?:G(\d{2,3}))?(KT|MPS|KMH)$/.exec(tok);
  if (!m) return null;
  const k = m[4] === "KT" ? 1 : m[4] === "MPS" ? MPS_KT : KMH_KT;
  const speed = m[2] === "//" ? null : Math.round(num(m[2]) * k);
  const dir = m[1] === "VRB" || m[1] === "///" ? null : num(m[1]);
  const gust = m[3] ? Math.round(num(m[3]) * k) : null;
  const calm = dir === 0 && speed === 0 && gust === null;
  const w = { dir, speed, gust, variable: m[1] === "VRB", calm, unit: m[4], varFrom: null, varTo: null };
  const text = calm ? "wind calm"
    : w.variable ? `wind variable at ${speed} kt${gust ? `, gusting ${gust} kt` : ""}`
    : dir === null ? "wind missing"
    : `wind from ${String(dir).padStart(3, "0")}° (${compass(dir)}) at ${speed} kt${gust ? `, gusting ${gust} kt` : ""}`;
  return { wind: w, text };
}

/** Visibility: statute miles (whole, fraction, M/P prefix), metres (4 digits, 9999), CAVOK. */
function visibilityGroup(tok, prev) {
  let m;
  if (tok === "CAVOK") return { vis: { m: 10000, sm: 10000 / SM, lessThan: false, greaterThan: true, cavok: true }, text: "CAVOK: visibility 10 km or more, no cloud below 5,000 ft or the highest minimum sector altitude, no CB or TCU, no significant weather" };
  if ((m = /^([MP])?(\d{1,2}|\d\/\d{1,2})SM$/.exec(tok))) {
    let sm = m[2].includes("/") ? fraction(m[2]) : num(m[2]);
    let whole = 0;
    if (prev !== null && /^\d$/.test(prev) && m[2].includes("/")) { whole = num(prev); sm += whole; }
    const vis = { m: sm * SM, sm, lessThan: m[1] === "M", greaterThan: m[1] === "P", cavok: false };
    const say = (whole ? `${whole} ` : "") + (m[2].includes("/") ? `${m[2]}` : `${m[2]}`);
    return { vis, joined: whole > 0, text: `visibility ${vis.lessThan ? "less than " : vis.greaterThan ? "more than " : ""}${say} statute mile${sm === 1 && !vis.greaterThan ? "" : "s"}` };
  }
  if ((m = /^(\d{4})(NDV|N|NE|E|SE|S|SW|W|NW)?$/.exec(tok))) {
    const metres = num(m[1]);
    const vis = { m: metres === 9999 ? 10000 : metres, sm: (metres === 9999 ? 10000 : metres) / SM, lessThan: false, greaterThan: metres === 9999, cavok: false };
    return { vis, text: metres === 9999 ? "visibility 10 km or more" : `visibility ${ft(metres)} m` };
  }
  return null;
}

function rvrGroup(tok) {
  const m = /^R(\d{2}[LCR]?)\/([MP])?(\d{4})(?:V([MP])?(\d{4}))?(FT)?\/?([UDN])?$/.exec(tok);
  if (!m) return null;
  const unit = m[6] ? "ft" : "m";
  const r = { runway: m[1], min: num(m[3]), max: m[5] ? num(m[5]) : null, unit, lessThan: m[2] === "M", greaterThan: (m[4] ?? m[2]) === "P", trend: m[7] ?? null };
  const pre = (p) => (p === "M" ? "less than " : p === "P" ? "more than " : "");
  const text = r.max !== null
    ? `runway ${r.runway} visual range varying ${pre(m[2])}${ft(r.min)} to ${pre(m[4])}${ft(r.max)} ${unit}`
    : `runway ${r.runway} visual range ${pre(m[2])}${ft(r.min)} ${unit}`;
  return { rvr: r, text: text + (r.trend ? { U: ", rising", D: ", falling", N: ", no change" }[r.trend] : "") };
}

/** Present weather: intensity or proximity, a descriptor, then phenomena (FAA-H-8083-28B Table 24-4). */
function weatherGroup(tok) {
  const m = WX.exec(tok);
  if (!m || (!m[2] && !m[3])) return null;
  const codes = m[3].match(/.{2}/g) ?? [];
  const pre = m[1] ?? "";
  // "+FC" is a tornado or waterspout, "FC" a funnel cloud.
  const tornado = pre === "+" && codes.includes("FC");
  const intensity = pre === "VC" ? "vicinity" : INTENSITY[pre];
  const named = codes.map((c) => (c === "FC" && tornado ? "tornado or waterspout" : PHENOMENON[c]));
  const precip = codes.filter((c) => PRECIP.has(c));
  const w = { raw: tok, intensity, descriptor: m[2] ?? null, phenomena: codes, precipitation: precip, thunderstorm: m[2] === "TS", vicinity: pre === "VC" };
  let text;
  if (m[2] === "TS") text = `thunderstorm${named.length ? " with " + (precip.length && pre !== "VC" ? INTENSITY[pre] + " " : "") + named.join(" and ") : ""}`;
  else if (m[2] === "SH") text = `${precip.length && pre !== "VC" ? INTENSITY[pre] + " " : ""}${named.join(" and ")} showers`;
  else text = `${precip.length && pre !== "VC" && !tornado ? INTENSITY[pre] + " " : ""}${m[2] ? DESCRIPTOR[m[2]] + " " : ""}${named.join(" and ")}`;
  if (pre === "VC") text += " in the vicinity";
  return { weather: w, text: text.trim() };
}

function skyGroup(tok) {
  let m;
  if (/^(SKC|CLR|NSC|NCD)$/.test(tok)) {
    const text = { SKC: "sky clear", CLR: "no clouds below 12,000 ft (automated)", NSC: "no significant cloud", NCD: "no cloud detected (automated)" }[tok];
    return { clear: tok, text };
  }
  if ((m = /^(FEW|SCT|BKN|OVC)(\d{3}|\/\/\/)(CB|TCU|\/\/\/)?$/.exec(tok))) {
    const base = m[2] === "///" ? null : num(m[2]) * 100;
    const type = m[3] && m[3] !== "///" ? m[3] : null;
    return { layer: { cover: m[1], base, type }, text: `${COVER[m[1]]} at ${base === null ? "unknown height" : ft(base) + " ft"}${type === "CB" ? " with cumulonimbus" : type === "TCU" ? " with towering cumulus" : ""}` };
  }
  if ((m = /^VV(\d{3}|\/\/\/)$/.exec(tok))) {
    const base = m[1] === "///" ? null : num(m[1]) * 100;
    return { layer: { cover: "VV", base, type: null }, text: `${COVER.VV} ${base === null ? "unknown" : ft(base) + " ft"}` };
  }
  return null;
}

/** The elements a METAR body and a TAF group share. `state` collects them; returns true if `tok` was one. */
function common(toks, i, state, elements) {
  const tok = toks[i];
  let r;
  if ((r = windGroup(tok))) { state.wind = r.wind; elements.push({ code: tok, text: r.text }); return 1; }
  if (state.wind && /^\d{3}V\d{3}$/.test(tok)) {
    state.wind.varFrom = num(tok.slice(0, 3)); state.wind.varTo = num(tok.slice(4));
    elements.push({ code: tok, text: `wind direction variable between ${tok.slice(0, 3)}° and ${tok.slice(4)}°` });
    return 1;
  }
  // "1 1/2SM": the whole number is its own token.
  if (/^\d$/.test(tok) && i + 1 < toks.length && /^\d\/\d{1,2}SM$/.test(toks[i + 1])) {
    r = visibilityGroup(toks[i + 1], tok);
    state.visibility = r.vis; elements.push({ code: `${tok} ${toks[i + 1]}`, text: r.text }); return 2;
  }
  if (state.visibility === null && (r = visibilityGroup(tok, null))) {
    state.visibility = r.vis; elements.push({ code: tok, text: r.text });
    if (r.vis.cavok) state.cavok = true;
    return 1;
  }
  if ((r = rvrGroup(tok))) { state.rvr.push(r.rvr); elements.push({ code: tok, text: r.text }); return 1; }
  if (tok === "NSW") { state.nsw = true; elements.push({ code: tok, text: "no significant weather" }); return 1; }
  if ((r = skyGroup(tok))) {
    if (r.layer) state.sky.push(r.layer); else state.clear = r.clear;
    elements.push({ code: tok, text: r.text });
    return 1;
  }
  if ((r = weatherGroup(tok))) { state.weather.push(r.weather); elements.push({ code: tok, text: r.text }); return 1; }
  return 0;
}

function blank() {
  return { wind: null, visibility: null, rvr: [], weather: [], sky: [], clear: null, cavok: false, nsw: false };
}

/** Decode a METAR or SPECI. Throws only on text that has no station; anything it cannot read is in `unparsed`. */
export function decodeMetar(text) {
  const raw = String(text).trim().replace(/\s+/g, " ").replace(/=$/, "");
  const [bodyText, rmkText = null] = raw.split(/ RMK /);
  const toks = bodyText.split(" ");
  const out = { raw, type: "METAR", station: null, day: null, hour: null, minute: null, auto: false, cor: false, ...blank(), temperature: null, dewpoint: null, altimeter: null, trend: null, remarks: null, elements: [], unparsed: [] };
  const el = out.elements;
  let i = 0;
  if (toks[i] === "METAR" || toks[i] === "SPECI") { out.type = toks[i]; el.push({ code: toks[i], text: toks[i] === "SPECI" ? "special report" : "routine report" }); i++; }
  if (toks[i] === "COR") { out.cor = true; el.push({ code: "COR", text: "corrected report" }); i++; }
  if (!/^[A-Z][A-Z0-9]{3}$/.test(toks[i] ?? "")) throw new Error(`METAR: no station identifier in “${raw.slice(0, 40)}”`);
  out.station = toks[i]; el.push({ code: toks[i], text: `station ${toks[i]}` }); i++;
  let m;
  if ((m = /^(\d{2})(\d{2})(\d{2})Z$/.exec(toks[i] ?? ""))) {
    out.day = num(m[1]); out.hour = num(m[2]); out.minute = num(m[3]);
    el.push({ code: toks[i], text: `day ${out.day}, ${m[2]}${m[3]} UTC` }); i++;
  }
  for (; i < toks.length; i++) {
    const tok = toks[i];
    if (tok === "AUTO") { out.auto = true; el.push({ code: tok, text: "fully automated report" }); continue; }
    if (tok === "COR") { out.cor = true; el.push({ code: tok, text: "corrected report" }); continue; }
    if (tok === "NIL") { el.push({ code: tok, text: "missing report" }); continue; }
    if (tok === "NOSIG" || tok === "BECMG" || tok === "TEMPO") { out.trend = toks.slice(i).join(" "); el.push({ code: out.trend, text: "trend forecast (kept as text)" }); break; }
    if (tok === "$") { el.push({ code: tok, text: "the station needs maintenance" }); continue; }
    const used = common(toks, i, out, el);
    if (used) { i += used - 1; continue; }
    if ((m = /^(M?\d{2})\/(M?\d{2})?$/.exec(tok))) {
      out.temperature = signed(m[1]); out.dewpoint = m[2] ? signed(m[2]) : null;
      el.push({ code: tok, text: `temperature ${out.temperature} °C${out.dewpoint !== null ? `, dew point ${out.dewpoint} °C` : ", dew point missing"}` });
      continue;
    }
    if ((m = /^A(\d{4})$/.exec(tok))) {
      const inHg = num(m[1]) / 100;
      out.altimeter = { inHg, hPa: inHg * INHG, unit: "inHg" };
      el.push({ code: tok, text: `altimeter ${inHg.toFixed(2)} inHg (${(inHg * INHG).toFixed(1)} hPa)` });
      continue;
    }
    if ((m = /^Q(\d{4})$/.exec(tok))) {
      const hPa = num(m[1]);
      out.altimeter = { inHg: hPa / INHG, hPa, unit: "hPa" };
      el.push({ code: tok, text: `QNH ${hPa} hPa (${(hPa / INHG).toFixed(2)} inHg)` });
      continue;
    }
    out.unparsed.push(tok);
  }
  if (rmkText !== null) out.remarks = decodeRemarks(rmkText, out);
  // The T-group carries tenths: it is the better value, and the body's whole degrees are its rounding.
  if (out.remarks?.temperature != null) out.temperature = out.remarks.temperature;
  if (out.remarks?.dewpoint != null) out.dewpoint = out.remarks.dewpoint;
  return out;
}

function decodeRemarks(text, metar) {
  const r = { raw: text, ao: null, slp: null, temperature: null, dewpoint: null, peakWind: null, elements: [] };
  const toks = text.split(" ");
  let m;
  for (let i = 0; i < toks.length; i++) {
    const tok = toks[i];
    if ((m = /^AO([12])A?$/.exec(tok))) {
      r.ao = num(m[1]);
      r.elements.push({ code: tok, text: m[1] === "2" ? "automated station with a precipitation discriminator" : "automated station without a precipitation discriminator" });
    } else if ((m = /^SLP(\d{3})$/.exec(tok))) {
      // Tenths of hPa, the leading 9 or 10 dropped: below 500 it is 10xx.x, otherwise 9xx.x.
      const n = num(m[1]) / 10;
      r.slp = n < 50 ? 1000 + n : 900 + n;
      r.elements.push({ code: tok, text: `sea-level pressure ${r.slp.toFixed(1)} hPa` });
    } else if (tok === "SLPNO") {
      r.elements.push({ code: tok, text: "sea-level pressure not available" });
    } else if ((m = /^T([01])(\d{3})(?:([01])(\d{3}))?$/.exec(tok))) {
      r.temperature = (m[1] === "1" ? -1 : 1) * num(m[2]) / 10;
      if (m[3]) r.dewpoint = (m[3] === "1" ? -1 : 1) * num(m[4]) / 10;
      r.elements.push({ code: tok, text: `temperature ${r.temperature.toFixed(1)} °C${r.dewpoint !== null ? `, dew point ${r.dewpoint.toFixed(1)} °C` : ""}` });
    } else if (tok === "PK" && toks[i + 1] === "WND" && (m = /^(\d{3})(\d{2,3})\/(\d{2})?(\d{2})$/.exec(toks[i + 2] ?? ""))) {
      r.peakWind = { dir: num(m[1]), speed: num(m[2]), hour: m[3] ? num(m[3]) : metar.hour, minute: num(m[4]) };
      r.elements.push({ code: `PK WND ${toks[i + 2]}`, text: `peak wind ${m[1]}° at ${num(m[2])} kt at ${m[3] ?? String(metar.hour ?? "").padStart(2, "0")}${m[4]} UTC` });
      i += 2;
    }
  }
  return r;
}

/** UTC seconds of a report's day-of-month time: the month that puts it nearest `near` (UTC seconds). */
export function reportTime(day, hour, minute, near) {
  const d = new Date(near * 1000);
  let best = null;
  for (const dm of [-1, 0, 1]) {
    const t = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + dm, day, hour, minute) / 1000;
    // Date.UTC rolls a day past the month's end into the next month: refuse that month.
    if (new Date(t * 1000).getUTCDate() !== day) continue;
    if (best === null || Math.abs(t - near) < Math.abs(best - near)) best = t;
  }
  return best;
}

const ddhh = (s) => ({ day: num(s.slice(0, 2)), hour: num(s.slice(2, 4)), minute: s.length > 4 ? num(s.slice(4, 6)) : 0 });
const when = (t) => `day ${t.day} ${String(t.hour).padStart(2, "0")}${String(t.minute).padStart(2, "0")}Z`;

/** Decode a TAF (FAA-H-8083-28B ch. 27, AC 00-45H §5.11). */
export function decodeTaf(text) {
  const raw = String(text).trim().replace(/\s+/g, " ").replace(/=$/, "");
  const toks = raw.split(" ");
  const out = { raw, station: null, amended: false, corrected: false, issued: null, valid: null, groups: [], unparsed: [], elements: [] };
  let i = 0, m;
  if (toks[i] === "TAF") i++;
  for (; toks[i] === "AMD" || toks[i] === "COR"; i++) {
    if (toks[i] === "AMD") { out.amended = true; out.elements.push({ code: "AMD", text: "amended forecast" }); }
    else { out.corrected = true; out.elements.push({ code: "COR", text: "corrected forecast" }); }
  }
  if (!/^[A-Z][A-Z0-9]{3}$/.test(toks[i] ?? "")) throw new Error(`TAF: no station identifier in “${raw.slice(0, 40)}”`);
  out.station = toks[i]; out.elements.push({ code: toks[i], text: `station ${toks[i]}` }); i++;
  if ((m = /^(\d{6})Z$/.exec(toks[i] ?? ""))) { out.issued = ddhh(m[1]); out.elements.push({ code: toks[i], text: `issued ${when(out.issued)}` }); i++; }
  if ((m = /^(\d{4})\/(\d{4})$/.exec(toks[i] ?? ""))) {
    out.valid = { from: ddhh(m[1]), to: ddhh(m[2]) };
    out.elements.push({ code: toks[i], text: `valid from ${when(out.valid.from)} to ${when(out.valid.to)}` });
    i++;
  }
  let group = { kind: "BASE", probability: null, from: out.valid?.from ?? null, to: out.valid?.to ?? null, ...blank(), windShear: null, elements: [], code: "" };
  const start = (g) => { out.groups.push(group); group = { probability: null, ...blank(), windShear: null, elements: [], ...g }; };
  for (; i < toks.length; i++) {
    const tok = toks[i];
    if ((m = /^FM(\d{6})$/.exec(tok))) { start({ kind: "FM", from: ddhh(m[1]), to: null, code: tok }); group.elements.push({ code: tok, text: `from ${when(group.from)}` }); continue; }
    if ((m = /^PROB(30|40)$/.exec(tok))) {
      const p = num(m[1]);
      let kind = "PROB", j = i + 1;
      if (toks[j] === "TEMPO") { kind = "PROB TEMPO"; j++; }
      const per = /^(\d{4})\/(\d{4})$/.exec(toks[j] ?? "");
      start({ kind, probability: p, from: per ? ddhh(per[1]) : null, to: per ? ddhh(per[2]) : null, code: toks.slice(i, per ? j + 1 : j).join(" ") });
      group.elements.push({ code: group.code, text: `${p} percent probability${kind === "PROB TEMPO" ? " of temporary conditions" : ""}${per ? ` between ${when(group.from)} and ${when(group.to)}` : ""}` });
      i = per ? j : j - 1;
      continue;
    }
    if ((tok === "TEMPO" || tok === "BECMG") && (m = /^(\d{4})\/(\d{4})$/.exec(toks[i + 1] ?? ""))) {
      start({ kind: tok, from: ddhh(m[1]), to: ddhh(m[2]), code: `${tok} ${toks[i + 1]}` });
      group.elements.push({ code: group.code, text: `${tok === "TEMPO" ? "temporarily" : "becoming"} between ${when(group.from)} and ${when(group.to)}` });
      i++;
      continue;
    }
    if ((m = /^WS(\d{3})\/(\d{3})(\d{2,3})KT$/.exec(tok))) {
      group.windShear = { height: num(m[1]) * 100, dir: num(m[2]), speed: num(m[3]) };
      group.elements.push({ code: tok, text: `low-level wind shear at ${ft(group.windShear.height)} ft, wind ${m[2]}° at ${num(m[3])} kt` });
      continue;
    }
    if (/^(AMD|NOT|SKED|LTD|TO|AFT|LAST|NO|AMDS|OBS|NXT|FCST|BY|\d{6}Z?)$/.test(tok) && /AMD NOT SKED|AMD LTD|NO AMDS/.test(toks.slice(Math.max(0, i - 3), i + 3).join(" "))) {
      group.elements.push({ code: tok, text: "(amendment remark)" });
      continue;
    }
    const used = common(toks, i, group, group.elements);
    if (used) { i += used - 1; continue; }
    if ((m = /^QNH(\d{4})INS$/.exec(tok))) { group.elements.push({ code: tok, text: `lowest altimeter ${num(m[1]) / 100} inHg` }); continue; }
    out.unparsed.push(tok);
  }
  out.groups.push(group);
  return out;
}

/** The group in force at `t` (UTC seconds), the TAF's base and FM groups only (TEMPO, BECMG, PROB are listed beside). */
export function tafAt(taf, t, near = t) {
  const sec = (x) => (x ? reportTime(x.day, x.hour === 24 ? 23 : x.hour, x.minute, near) + (x.hour === 24 ? 3600 : 0) : null);
  let current = null;
  const others = [];
  for (const g of taf.groups) {
    const a = sec(g.from), b = sec(g.to);
    if (g.kind === "BASE" || g.kind === "FM") { if (a === null || a <= t) current = g; }
    else if (a !== null && b !== null && a <= t && t < b) others.push(g);
  }
  return { prevailing: current, also: others };
}
