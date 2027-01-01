// What the page says about the data it sends (web/telemetry.js), and the switch that stops it. The switch is in
// Settings, the observer's menu, orbit's bar and on /privacy; the notice is one line on the
// Flight sheet, and a small card anywhere else until it has been answered once. privacy.html is the full text.
// telemetry.js is async and may load after this, or never (a content blocker stops it: then nothing is sent, and the
// switch says so). Everything here follows its "gradsim:usage" event.

const SEEN = "gradsim.usage-notice.v1";
export const PRIVACY = "privacy.html";
const seen = () => { try { return localStorage.getItem(SEEN) === "seen"; } catch { return false; } };
const see = () => { try { localStorage.setItem(SEEN, "seen"); } catch { /* the card comes back next time */ } };
const api = () => globalThis.gradsimUsage ?? null;
const el = (tag, text = "", cls = "") => { const e = document.createElement(tag); if (text) e.textContent = text; if (cls) e.className = cls; return e; };
const link = () => { const a = el("a", "What is sent"); a.href = PRIVACY; a.target = "_blank"; a.rel = "noopener"; return a; };

/** The switch's label and the sentence under it, from telemetry.js state() (null: it never loaded). */
export function describe(s) {
  if (!s) return { label: "Usage data off", note: "Your browser blocked it, so nothing is sent.", fixed: true };
  if (s.on) return { label: "Usage data on", note: "Load times, frame rates, errors, the kind of device, and how long you stay. No cookies, no account, no name.", fixed: false };
  const note = { pending: "Nothing is sent yet.", europe: "Off in Europe unless you turn it on.", unknown: "Off unless you turn it on, because we can't tell which country you're in.", browser: "Off, because your browser asks sites not to track you.", address: "Off for this visit, by this address.", local: "Off: this is a local copy.",
    choice: s.kept ? "Off. Nothing is sent, and this browser remembers." : "Off for this page. This browser won't keep the choice, so turn it off again next time." }[s.why];
  return { label: "Usage data off", note, fixed: !["choice", "europe", "unknown"].includes(s.why) };
}

/** Make `button` the switch and `note` (optional) the sentence under it, with the link to the full text. */
export function usageSwitch(button, note = null) {
  const paint = () => {
    const s = api()?.state() ?? null, d = describe(s);
    button.textContent = d.label; button.classList.toggle("on", !!s?.on); button.disabled = d.fixed;
    button.setAttribute("aria-pressed", String(!!s?.on));
    note?.replaceChildren(d.note + " ", link());
  };
  button.addEventListener("click", (e) => { e.preventDefault(); const u = api(); if (u) { see(); u.set(!u.state().on); } });
  // A menu that is built again on each opening leaves its old buttons behind: those stop listening.
  addEventListener("gradsim:usage", function follow() { if (button.isConnected === false) removeEventListener("gradsim:usage", follow); else paint(); });
  paint();
}

/** The notice has been read (Fly on the Flight sheet, OK on the card): it does not come back. Not while it said nothing. */
export function noticeSeen() { if (api()?.state().on) see(); }

/** One line for a sheet that is read before the flight (the Flight sheet): what is measured, and off in one press. */
export function noticeLine() {
  const line = el("p", "", "usageLine"), off = el("button", "Turn off"), text = el("span"), read = seen();
  let shown = false;
  off.type = "button";
  off.addEventListener("click", (e) => { e.preventDefault(); api()?.set(false); see(); });
  const paint = () => {
    const s = api()?.state() ?? null;
    // Nothing to announce where nothing is sent (it starts off in Europe), nor to someone who switched it on themselves.
    // Switched off while this was up: then say it worked.
    line.hidden = read || !s || (s.on ? seen() : s.why !== "choice" || !shown);
    if (!line.hidden) shown = true;
    text.textContent = s?.on ? "gradsim collects usage data to see how well it runs. No cookies, no account." : describe(s).note;
    off.hidden = !s?.on;
  };
  line.append(text, off, link());
  addEventListener("gradsim:usage", paint);
  paint();
  return line;
}

/**
 * The same as a card over the scene, until it is answered. `above`: an element at the bottom it must not cover. `below`: the buttons at the
 * top, for a page whose lower half is all controls (a flight on a phone): it goes under them and the row beneath.
 */
export function showNotice({ above = null, below = null } = {}) {
  if (seen() || document.getElementById("usageCard")) return null;
  const card = el("aside"), ok = el("button", "OK", "primary"), line = noticeLine();
  card.id = "usageCard"; card.setAttribute("aria-label", "Usage data");
  ok.type = "button";
  ok.addEventListener("click", (e) => { e.preventDefault(); see(); card.remove(); foot(0); });
  card.append(line, ok);
  const root = document.documentElement, foot = (y) => root?.style?.setProperty?.("--notice-foot", y + "px");   // what else stands at the top goes under it
  const place = () => {
    card.hidden = line.hidden;
    const b = below?.getBoundingClientRect?.();
    if (b && b.height) {
      card.style.top = Math.round(b.bottom + 40) + "px"; card.style.bottom = "auto"; card.style.zIndex = "9";   // behind an open sheet
      return foot(card.isConnected === false || card.hidden ? 0 : Math.round(card.getBoundingClientRect?.().bottom ?? 0));
    }
    const r = above?.getBoundingClientRect?.();
    if (r && r.height) card.style.bottom = Math.max(8, Math.round(innerHeight - r.top + 8)) + "px"; else card.style.bottom = "";
  };
  addEventListener("gradsim:usage", place); addEventListener("resize", place);
  document.body.append(card);
  place();
  return card;
}
