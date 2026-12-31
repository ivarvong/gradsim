// The weather on the flight page: the one module flight-page.js calls (three hooks: prepare before the first start,
// the scenario text at each start, `started` after each init). Everything else about the weather lives in web/wx/.
//
//   prepareFlightWeather(scene, { at, panel, fetch }) -> flight weather (always an object for a Cessna flight)
//     Resolves the link's weather once (scene.js weatherOf): a `wxs` record or a preset at once; a station, a station
//     at an hour, or `live` through GET /wx. `live` asks /wx for the station nearest `at` ({ lat, lon } of the start).
//     A fetched record is written back into the scene (wx=<ICAO>@<hour>, wxs=<record>) so the page's own link flies
//     the same air with no fetch, and an archived hour's light becomes the scene's time when the link set none.
//     It mounts the day's report (web/wx/panel.js) in `panel`, folded. A failed fetch flies calm standard air and says why there.
//   weather.scenario(presetText) -> the scenario text the core is given: the preset's lines and the wx lines.
//   weather.started(core)        -> after each init: publishes window.gradsimWx.convection (the core's thermals for
//                                   the renderer, web/wx/thermals.js) and window.gradsimWx.field.
import { weatherOf } from "../scene.js";
import { wxScenarioText, atmosphereState } from "./map.js";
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

/** The day's report on the Flight sheet, folded under the Weather line: METAR, TAF, density altitude, cloud base, sources. `shown`: there is one, or a reason why not. */
function mountBriefing(container, weather, win) {
  const doc = container.ownerDocument ?? win.document;
  if (weather.error) {
    const p = doc.createElement("p");
    p.textContent = weather.error;
    p.style.cssText = "color: var(--amber)";
    container.append(p);
  }
  let panel = null;
  if (weather.data) {
    const fold = doc.createElement("details"), title = doc.createElement("summary"), body = doc.createElement("div");
    title.textContent = "The report";
    fold.append(title, body); container.append(fold);
    try { panel = createWxPanel(body, weather.data); } catch (err) { console.warn("weather panel: " + err.message); }
  }
  return { element: container, panel, shown: !!(weather.error || weather.data) };
}

/** The sea-level visibility, km, whose extinction at the field's height is the one reported there: aerosol thins with height
 * (1.2 km scale), air's own scattering more slowly (8 km). */
export function seaLevelVisibility(record) {
  const v = atmosphereState(record).visibility / 1000, h = record.elevation / 1000;
  const aerosol = Math.max(0, 3.912 / v - 0.013558 * Math.exp(-h / 8)) * Math.exp(h / 1.2);
  return 3.912 / (aerosol + 0.013558);
}
