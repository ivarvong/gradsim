// The weather on the flight page: the one module flight-page.js calls (three hooks: prepare before the first start,
// the scenario text at each start, `started` after each init). Everything else about the weather lives in web/wx/.
//
//   prepareFlightWeather(scene, { at, panel, fetch }) -> flight weather (always an object for a Cessna flight)
//     Resolves the link's weather once (scene.js weatherOf): a `wxs` record or a preset at once; a station, a station
//     at an hour, or `live` through GET /wx. `live` asks /wx for the station nearest `at` ({ lat, lon } of the start).
//     A fetched record is written back into the scene (wx=<ICAO>@<hour>, wxs=<record>) so the page's own link flies
//     the same air with no fetch, and an archived hour's light becomes the scene's time when the link set none.
//     It mounts the briefing (a toggle button and the panel, web/wx/panel.js) in `panel`, with "Fly today's weather
//     at [ICAO]". A failed fetch flies calm standard air and says why in the briefing.
//   weather.scenario(presetText) -> the scenario text the core is given: the preset's lines and the wx lines.
//   weather.started(core)        -> after each init: publishes window.gradsimWx.convection (the core's thermals for
//                                   the renderer, web/wx/thermals.js) and window.gradsimWx.field.
import { weatherOf } from "../scene.js";
import { wxScenarioText, cloudState, atmosphereState, ceilingOf } from "./map.js";
import { createWxPanel, exposeWxDebug } from "./panel.js";
import { convectionFromCore, createThermals, cumulus } from "./thermals.js";

const hourOf = (sec) => new Date(Math.floor(sec / 3600) * 3600 * 1000).toISOString().slice(0, 16) + "Z";

export async function prepareFlightWeather(scene, { at = null, panel = null, fetch = globalThis.fetch?.bind(globalThis), win = globalThis } = {}) {
  const out = { record: null, data: null, error: null, source: null };
  const want = scene && weatherOf(scene);
  if (want?.record) { out.record = want.record; out.data = scene.wxs ?? want.record; out.source = scene.wxs ? "link" : "preset"; }
  else if (want?.fetch) {
    let url = want.fetch;
    if (scene.wx === "live" && at && Number.isFinite(at.lat)) url = `/wx?lat=${at.lat.toFixed(4)}&lon=${at.lon.toFixed(4)}&time=live`;
    try {
      const res = await fetch(url);
      const body = await res.json();
      if (!res.ok) throw new Error(body.message ?? `HTTP ${res.status}`);
      out.record = body.record; out.data = body; out.source = "fetched";
      // The page's own link now names the station and hour and carries the record: a replay needs no fetch.
      scene.wx = `${body.station}@${hourOf(body.record.time)}`;
      scene.wxs = body.blob;
      if (!want.live && !scene.time) scene.time = new Date(body.record.time * 1000).toISOString().replace(".000Z", "Z");
    } catch (err) {
      out.error = `The weather (${url}) could not be had: ${err.message}. Flying calm standard air.`;
      console.warn(out.error);
    }
  }
  out.scenario = (presetText) => (out.record ? wxScenarioText(presetText, out.record) : String(presetText ?? ""));
  out.started = (core) => {
    exposeWxDebug(win);
    const convection = convectionFromCore(core);
    const api = { ...(win.gradsimWx ?? {}), convection, field: convection ? createThermals(convection) : null, cumulus: (t, box) => cumulus(convection, t, box), record: out.record };
    try { win.gradsimWx = Object.freeze(api); } catch { /* a frozen window property: keep the old one */ }
    return convection;
  };
  if (panel) out.briefing = mountBriefing(panel, out, win);
  return out;
}

/** The toggle and the panel: the day's reports, density altitude and cloud base, and "fly today's weather at". */
function mountBriefing(container, weather, win) {
  const doc = container.ownerDocument ?? win.document;
  const wrap = doc.createElement("div");
  wrap.id = "wxBrief";
  // Under the sheets (index.html .sheet, 10): on a phone the menu opens over it. In from the screen's edges as #topright is;
  // --wx-right (index.html) keeps it off the throttle, which is on the right edge when the screen is wider than tall.
  wrap.style.cssText = "position:fixed; right:calc(env(safe-area-inset-right,0px) + var(--wx-right, 8px)); top:calc(env(safe-area-inset-top,0px) + 56px); z-index:9; max-width:min(440px, 92vw); max-height:70vh; overflow:auto; font:13px system-ui, sans-serif";
  const button = doc.createElement("button");
  button.id = "wxToggle";
  button.textContent = weather.record ? `Weather: ${weather.record.station === "ZZZZ" ? "preset" : weather.record.station}` : "Weather";
  button.style.cssText = "display:block; margin-left:auto";
  const body = doc.createElement("div");
  body.hidden = true;
  button.addEventListener("click", (e) => { e.preventDefault(); body.hidden = !body.hidden; });
  wrap.append(button, body);
  if (weather.error) {
    const p = doc.createElement("p");
    p.textContent = weather.error;
    p.style.cssText = "background:#300; color:#fdd; padding:6px; margin:4px 0";
    body.append(p);
  }
  let panel = null;
  if (weather.data) {
    try { panel = createWxPanel(body, weather.data); } catch (err) { console.warn("weather panel: " + err.message); }
  }
  // Fly today's weather at a station: the same link with wx=<ICAO> (the latest report) and no record.
  const form = doc.createElement("form");
  form.style.cssText = "display:flex; gap:4px; margin-top:6px; background:rgba(0,0,0,.6); padding:6px; color:#fff";
  const label = doc.createElement("label");
  label.textContent = "Fly today's weather at";
  const input = doc.createElement("input");
  input.name = "icao"; input.size = 5; input.maxLength = 4; input.placeholder = "KHPN"; input.autocapitalize = "characters";
  input.pattern = "[A-Za-z][A-Za-z0-9]{3}";
  const go = doc.createElement("button");
  go.type = "submit"; go.textContent = "Fly";
  const nearest = doc.createElement("button");
  nearest.type = "button"; nearest.textContent = "Nearest";
  label.append(" ", input);
  form.append(label, go, nearest);
  const navigate = (wx) => {
    const u = new URL(win.location.href);
    u.searchParams.delete("wxs"); u.searchParams.delete("t"); u.hash = "";   // no flight state: another air
    u.searchParams.set("wx", wx);
    if (u.searchParams.get("scenario") && u.searchParams.get("scenario") !== "efato") u.searchParams.delete("scenario");
    win.location.assign(u.toString());
  };
  form.addEventListener("submit", (e) => { e.preventDefault(); const v = input.value.trim().toUpperCase(); if (/^[A-Z][A-Z0-9]{3}$/.test(v)) navigate(v); });
  nearest.addEventListener("click", (e) => { e.preventDefault(); navigate("live"); });
  body.append(form);
  container.append(wrap);
  return { element: wrap, panel, open() { body.hidden = false; }, close() { body.hidden = true; } };
}

// WebGL has a single volumetric layer. Use the reported ceiling where one
// exists, otherwise the lowest reported cloud. Bases are feet above station.
// Atmospheric extinction decays from sea level, so solve for the equivalent
// sea-level visibility that gives the reported extinction at the field.
export function flightSky(record, elevation) {
  if (!record) return { clouds: { base: elevation + 1700, top: elevation + 2370 } };
  const v = atmosphereState(record).visibility / 1000, h = record.elevation / 1000;
  const aerosol = Math.max(0, 3.912 / v - 0.013558 * Math.exp(-h / 8)) * Math.exp(h / 1.2);
  const visibility = 3.912 / (aerosol + 0.013558);
  const layers = [...record.clouds].sort((a, b) => a.base - b.base);
  const ceiling = ceilingOf(layers), layer = layers.find(l => l.base === ceiling) ?? layers[0];
  if (!layer) return { visibility, clouds: { coverage: 0 } };
  const base = record.elevation + layer.base * 0.3048;
  const state = cloudState(record), [dir, speed] = state.wind;
  const theta = dir * Math.PI / 180;
  return { visibility, clouds: { base, top: base + Math.max(300, state.deckThick),
    coverage: ({ FEW: 0.18, SCT: 0.44, BKN: 0.8, OVC: 1, VV: 1 })[layer.cover] ?? 0.5,
    wind: [-Math.sin(theta) * speed, -Math.cos(theta) * speed] } };
}
