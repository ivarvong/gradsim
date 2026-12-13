// The weather briefing panel: what a pilot reads before flying the day. Self-contained (its own CSS, injected once,
// every class prefixed `gwx-`), plain DOM, no framework. Text goes in through textContent only; links are https only.
//
//   const panel = createWxPanel(container, data)   data: a GET /wx response (worker/wx.js), or a weather record
//                                                   (web/wx/blob.js; a preset or a decoded wxs), mapped here
//   panel.update(data); panel.destroy();
//   briefingModel(data)                            the same content as plain data (sections of rows): the tests read it
//
// Nothing here fetches or changes the flight.

import { mapWeather } from "./map.js";
import { decodeWx } from "./blob.js";
import { PRESETS, presetWeather } from "./presets.js";

const STYLE_ID = "gwx-style";
const CSS = `
.gwx{font:13px/1.35 system-ui,-apple-system,Segoe UI,sans-serif;color:#e8edf2;background:rgba(14,20,28,.94);border:1px solid #2c3a48;border-radius:8px;padding:10px 12px;max-width:560px;max-height:80vh;overflow:auto;box-sizing:border-box}
.gwx h3{font-size:12px;letter-spacing:.06em;text-transform:uppercase;color:#8fa5b8;margin:12px 0 4px;font-weight:600}
.gwx-head{display:flex;align-items:baseline;gap:8px;flex-wrap:wrap}
.gwx-title{font-size:15px;font-weight:600}
.gwx-time{color:#8fa5b8}
.gwx-cat{font-weight:700;padding:1px 7px;border-radius:4px;font-size:12px}
.gwx-VFR{background:#1f7a3a}.gwx-MVFR{background:#2456b3}.gwx-IFR{background:#b3242c}.gwx-LIFR{background:#a0249f}
.gwx-raw{font:12px/1.4 ui-monospace,SFMono-Regular,Menlo,monospace;background:#0a0f15;border-radius:4px;padding:6px 8px;white-space:pre-wrap;word-break:break-word;margin:2px 0 4px}
.gwx table{border-collapse:collapse;width:100%}
.gwx td,.gwx th{padding:2px 6px 2px 0;text-align:left;vertical-align:top}
.gwx th{color:#8fa5b8;font-weight:500}
.gwx-code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;color:#b9d3ea;white-space:nowrap}
.gwx-note{color:#8fa5b8;font-size:12px}
.gwx-warn{color:#f2c46d;font-size:12px}
.gwx a{color:#8cc4ff}
.gwx-risk-serious-any,.gwx-risk-moderate-cruise{color:#ff8a80}.gwx-risk-serious-descent{color:#f2c46d}.gwx-risk-light{color:#d8e27a}
`;

const fmt = (n, d = 0) => (n === null || n === undefined || !Number.isFinite(n) ? "-" : n.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d }));
const pad3 = (n) => String(Math.round(n) % 360).padStart(3, "0");

/** Normalise any accepted input to { mapped, record, metar, taf, sources, warnings, synthetic, label }. */
function normalise(data) {
  if (typeof data === "string") {
    const d = decodeWx(data);
    if (!d.ok) throw new Error(d.error.message);
    data = d.state;
  }
  if (data && data.briefing && data.scenario) {
    return { mapped: data, record: data.record ?? null, metar: data.metar ?? null, taf: data.taf ?? null, sources: data.sources ?? [], warnings: data.warnings ?? [], synthetic: false, label: data.station };
  }
  if (data && typeof data === "object" && "levels" in data && "qnh" in data) {
    const synthetic = data.sources?.obs === "synthetic";
    // Each preset has its own seed: that names it.
    const preset = synthetic ? PRESETS.find((p) => p.make().seed === data.seed) : null;
    return {
      mapped: mapWeather(data), record: data, metar: null, taf: null, warnings: [],
      sources: synthetic ? [{ use: "everything", name: "Synthetic preset (web/wx/presets.js): a textbook day, not an observation", url: null, licence: "MIT (this project)" }] : [],
      synthetic, label: preset ? preset.label : data.station,
    };
  }
  throw new Error("The weather panel takes a /wx response, a weather record or wxs text.");
}

/** The panel's content as data: { title, time, category, sections: [{ id, title, rows | raw | table | links }] }. */
export function briefingModel(data) {
  const n = normalise(data);
  const b = n.mapped.briefing, w = n.mapped.wind, a = n.mapped.atmosphere, c = n.mapped.clouds;
  const sections = [];
  if (n.metar) sections.push({ id: "metar", title: "METAR", raw: n.metar.raw, rows: [...n.metar.elements, ...(n.metar.remarks ?? [])].map((e) => [e.code, e.text]) });
  if (n.taf) {
    sections.push({ id: "taf", title: "TAF", raw: n.taf.raw, rows: (n.taf.groups ?? []).flatMap((g) => g.elements.map((e) => [e.code, e.text])) });
  }
  const windText = w.calm ? "calm" : `${w.variable ? "variable" : pad3(w.dir) + "°"} at ${w.kt} kt${w.gust ? `, gusting ${w.gust} kt` : ""}`;
  sections.push({
    id: "field", title: "At the field", rows: [
      ["Wind", windText],
      ["Visibility", `${fmt(b.visibilitySm, b.visibilitySm < 3 ? 2 : 0)} SM${a.assumedClear ? " (reported at its cap; flown as 40 km)" : ""}`],
      ["Temperature / dew point", `${fmt(n.record?.t ?? null, 1)} / ${fmt(n.record?.td ?? null, 1)} °C, RH ${b.relativeHumidity} %`],
      ["Altimeter", `${b.altimeterInHg.toFixed(2)} inHg (QNH ${fmt(b.qnh, 1)} hPa); station pressure ${fmt(b.stationPressure, 1)} hPa`],
      ["Pressure altitude", `${fmt(b.pressureAltitudeFt)} ft`],
      ["Density altitude", `${fmt(b.densityAltitudeFt)} ft (ISA ${b.isaDeviation >= 0 ? "+" : ""}${fmt(b.isaDeviation, 1)} °C; with humidity ${fmt(b.densityAltitudeMoistFt)} ft)`],
    ],
  });
  sections.push({
    id: "clouds", title: "Clouds", rows: [
      ...b.clouds.map((l) => [`${l.cover}${String(Math.round(l.base / 100)).padStart(3, "0")}${l.type ?? ""}`, `${fmt(l.base)} ft above the field (${fmt(l.ftMsl)} ft MSL)`]),
      ["Ceiling", b.ceilingFt === null ? "none" : `${fmt(b.ceilingFt)} ft`],
      ["Cumulus base (LCL)", `${fmt(b.lcl.ftAgl)} ft above the field (${fmt(b.lcl.ftMsl)} ft MSL): 125 m per °C of spread (Lawrence 2005)`],
      ["Freezing level", b.freezing.length ? b.freezing.map((f) => (f.surface ? "at the surface" : `${fmt(f.ft)} ft MSL`)).join(", ") + (b.freezingEstimated ? " (estimated: no profile, 6.5 °C/km)" : "") : "above the profile"],
      ...(b.convection ? [["Convection", `CAPE ${fmt(b.convection.cape)} J/kg${b.convection.elFt !== null ? `, tops near ${fmt(b.convection.elFt)} ft${b.convection.capped ? " or higher" : ""}` : ""}`]] : []),
      ["Flown as", `cumulus ${Math.round(c.cover * 100)} % at ${fmt(c.base / 0.3048)} ft MSL, deck ${Math.round(c.deck * 100)} %, towers ${Math.round(c.towers * 100)} %, cirrus ${Math.round(c.cirrus * 100)} %`],
    ],
  });
  sections.push({
    id: "aloft", title: "Winds and temperatures aloft", table: {
      head: ["ft MSL", "wind", "°C"],
      rows: b.aloft.map((x) => [fmt(x.ft), x.kt === null ? "-" : x.kt < 5 ? "light and variable" : `${pad3(x.dir)}° ${x.kt} kt`, x.t === null ? "-" : fmt(x.t)]),
    },
  });
  sections.push({ id: "risk", title: "Carburettor icing", rows: [["Risk", b.carbIcing.label]], risk: b.carbIcing.band, note: "From the UK CAA Safety Sense 14 chart, digitised by eye (about ±2 °C)." });
  if (a.precipitation || a.thunderstorm || a.thunderstormNearby || a.fog || a.mist || a.haze || a.smoke) {
    const what = [a.precipitation && `${a.precipitation.intensity} ${a.precipitation.kind}${a.precipitation.showers ? " showers" : ""}`, a.thunderstorm && "thunderstorm", a.thunderstormNearby && "thunderstorms nearby", a.fog && "fog", a.mist && "mist", a.haze && "haze", a.smoke && "smoke"].filter(Boolean).join(", ");
    sections.push({ id: "weather", title: "Weather", rows: [["Present", what], ["Extinction", `${(a.extinction * 1000).toFixed(3)} per km (Koschmieder, 3.912 / visibility)`]] });
  }
  sections.push({ id: "sources", title: "Sources", links: n.sources.map((s) => ({ text: `${s.name}: ${s.use}`, url: s.url && /^https:\/\//.test(s.url) ? s.url : null, licence: s.licence })) });
  if (n.warnings.length) sections.push({ id: "warnings", title: "Notes", rows: n.warnings.map((x) => ["", x]) });
  return { title: n.label, time: new Date(b.time * 1000).toISOString().slice(0, 16).replace("T", " ") + "Z", category: b.category, synthetic: n.synthetic, sections };
}

function el(doc, tag, cls, text) {
  const e = doc.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined && text !== null) e.textContent = String(text);
  return e;
}

function render(doc, root, model) {
  root.replaceChildren();
  const head = el(doc, "div", "gwx-head");
  head.append(el(doc, "span", "gwx-title", model.title), el(doc, "span", "gwx-time", model.time), el(doc, "span", `gwx-cat gwx-${model.category}`, model.category));
  root.append(head);
  if (model.synthetic) root.append(el(doc, "div", "gwx-note", "A synthetic day, not an observation."));
  for (const s of model.sections) {
    root.append(el(doc, "h3", null, s.title));
    if (s.raw) root.append(el(doc, "div", "gwx-raw", s.raw));
    if (s.rows) {
      const t = el(doc, "table");
      for (const [k, v] of s.rows) {
        const tr = el(doc, "tr");
        tr.append(el(doc, "td", s.id === "metar" || s.id === "taf" ? "gwx-code" : null, k), el(doc, "td", s.id === "risk" ? `gwx-risk-${s.risk}` : s.id === "warnings" ? "gwx-warn" : null, v));
        t.append(tr);
      }
      root.append(t);
    }
    if (s.table) {
      const t = el(doc, "table"), hr = el(doc, "tr");
      for (const h of s.table.head) hr.append(el(doc, "th", null, h));
      t.append(hr);
      for (const r of s.table.rows) { const tr = el(doc, "tr"); for (const v of r) tr.append(el(doc, "td", null, v)); t.append(tr); }
      root.append(t);
    }
    if (s.links) {
      for (const l of s.links) {
        const p = el(doc, "div", "gwx-note");
        if (l.url) { const a = el(doc, "a", null, l.text); a.setAttribute("href", l.url); a.setAttribute("target", "_blank"); a.setAttribute("rel", "noopener noreferrer"); p.append(a); }
        else p.append(el(doc, "span", null, l.text));
        p.append(el(doc, "span", null, ` (${l.licence})`));
        root.append(p);
      }
    }
    if (s.note) root.append(el(doc, "div", "gwx-note", s.note));
  }
}

/** Mount the panel in `container`. Returns { update, destroy, model }. */
export function createWxPanel(container, data) {
  const doc = container.ownerDocument ?? globalThis.document;
  if (!doc.getElementById?.(STYLE_ID)) {
    const style = el(doc, "style", null, CSS);
    style.id = STYLE_ID;
    (doc.head ?? container).append(style);
  }
  const root = el(doc, "section", "gwx");
  root.setAttribute("aria-label", "Weather briefing");
  container.append(root);
  const panel = {
    model: null,
    update(next) { panel.model = briefingModel(next); render(doc, root, panel.model); return panel; },
    destroy() { root.remove(); },
  };
  return panel.update(data);
}

/** Debug helpers for the console (`window.gradsimWx`): read-only functions, no state, nothing sent anywhere. */
export function exposeWxDebug(win = globalThis) {
  if (!win || win.gradsimWx) return;
  win.gradsimWx = Object.freeze({ decode: decodeWx, map: mapWeather, preset: presetWeather, presets: PRESETS.map((p) => p.id) });
}
