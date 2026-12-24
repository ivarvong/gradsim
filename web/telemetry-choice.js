// The switch on /privacy. That page measures nothing and does not load telemetry.js: this keeps the same choice under the
// same key, and every open gradsim tab follows it through its `storage` event (telemetry.js). Without a choice it shows
// what applies where the visitor is, which GET /t says (worker/usage-region.js).
import { describe } from "./usage.js";

const KEY = "gradsim.telemetry.v1", N = navigator;
const button = document.getElementById("switch"), note = document.getElementById("note");
// A local copy sends nothing (telemetry.js), and a static server has no /t to ask.
const LOCAL = /^(localhost|127(\.\d{1,3}){3}|\[::1\])$/.test(location.hostname);
let kept = true, page = null, region = "pending";
const choice = () => { let c = page; try { c = localStorage.getItem(KEY) ?? page; } catch { /* page */ } return c === "on" || c === "off" ? c : null; };
const why = () => (N.doNotTrack === "1" || window.doNotTrack === "1" || N.globalPrivacyControl ? "browser" : LOCAL ? "local" : choice() === "off" ? "choice" : choice() === "on" || region === "on" ? null : region);
function paint() {
  const w = why(), d = describe({ on: w === null, why: w, kept });
  button.textContent = d.label; button.classList.toggle("on", w === null); button.disabled = d.fixed; button.setAttribute("aria-pressed", String(w === null));
  // A choice this browser won't keep can't reach the other tabs: only gradsim's own menu can hold it, for that page.
  note.textContent = !kept ? "Your browser won't keep the choice. Use the switch in gradsim's menu, which holds for that page." : w === null ? "On. Press to switch it off." : d.note;
}
button.addEventListener("click", () => {
  page = why() === null ? "off" : "on";
  try { localStorage.setItem(KEY, page); kept = localStorage.getItem(KEY) === page; } catch { kept = false; }
  paint();
});
addEventListener("storage", paint);
paint();
if (!LOCAL) fetch("/t", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).then((a) => (a && a.off === null ? "on" : a?.off === "europe" ? "europe" : "unknown"), () => "unknown").then((r) => { region = r; paint(); });
