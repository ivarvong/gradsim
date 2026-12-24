// The switch on /privacy. That page measures nothing and does not load telemetry.js: this keeps the same choice under the
// same key, and every open gradsim tab follows it through its `storage` event (telemetry.js).
import { describe } from "./usage.js";

const KEY = "gradsim.telemetry.v1", N = navigator;
const button = document.getElementById("switch"), note = document.getElementById("note");
let kept = true, page = null;
const choice = () => { try { return localStorage.getItem(KEY) ?? page; } catch { return page; } };
const why = () => (N.doNotTrack === "1" || window.doNotTrack === "1" || N.globalPrivacyControl ? "browser" : choice() === "off" ? "choice" : null);
function paint() {
  const w = why(), d = describe({ on: w === null, why: w, kept });
  button.textContent = d.label; button.classList.toggle("on", w === null); button.disabled = d.fixed; button.setAttribute("aria-pressed", String(w === null));
  // A choice this browser won't keep can't reach the other tabs: only gradsim's own menu can hold it, for that page.
  note.textContent = w === null ? "On. Press to switch it off." : kept ? d.note : "Your browser won't keep the choice. Use the switch in gradsim's menu, which holds for that page.";
}
button.addEventListener("click", () => {
  page = choice() === "off" ? "on" : "off";
  try { localStorage.setItem(KEY, page); kept = localStorage.getItem(KEY) === page; } catch { kept = false; }
  paint();
});
addEventListener("storage", paint);
paint();
