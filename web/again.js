// When the graphics stop: the page starts itself again and the flight goes on from that instant.
//
// Two ways it happens, both seen on an iPhone on 31 December 2026 or matching what was seen (lab/hero/gpu.js):
//   sim:gpulost      the browser says that the chip is gone. Nothing is drawn after it, while the instruments fly on.
//   sim:gpudropped   work that is done only once was thrown away without a word: a black world, a missing wood, a blank dial.
// Everything on the chip has to be made again in both. A reload is the way that also gives a phone all its memory back, and
// what was downloaded is still there. The flight is in the address first (a link to this instant, as when the page is hidden).
//
// The second start is a size down (lab/hero/fit.js SMALLER), and on a phone the first one too if the chip was lost: the phone may have been
// short of memory. After that the page stops trying and says so. A page in the background is a different matter: iOS refuses its work and may
// take the chip away. It starts again when it is looked at, the same size, and that is held against nobody.
import { SMALLER_KEY } from "./lab/hero/fit.js";

const KEY = "gradsim.again", WITHIN = 10 * 60000, JUST_BACK = 5000;
export const SAID = "This device's graphics stopped, so the page started them again. Your flight is paused where it was.";
export const GAVE_UP = "This device's graphics keep stopping, so the picture is no longer drawn.\nThis view is in the page's address: close other apps or tabs, then reload.";

/** What to do about a failure `kind` ("lost" | "dropped") now, after the starts at the times in `past` (ms). Pure. */
export function planAgain(past, now, { kind, phone = false, hidden = false }) {
  const recent = past.filter((t) => now - t < WITHIN);
  if (hidden) return { start: true, past: recent, smaller: false };
  if (recent.length >= 2) return { start: false, past: recent, smaller: true };
  return { start: true, past: [...recent, now], smaller: recent.length === 1 || (phone && kind === "lost") };
}

/**
 * Listen for both. `save`: put the flight in the address. `say`: show the visitor a line. Returns the line for this start (it follows a
 * failure), or null.
 */
export function watchGraphics({ save, say, phone = false, store = globalThis.sessionStorage, reload = () => location.reload(), doc = document, now = () => Date.now() }) {
  let read = {}, done = false, back = -Infinity;
  try { read = JSON.parse(store.getItem(KEY)) ?? {}; } catch { /* no storage, or nothing in it */ }
  const failed = (kind) => {
    if (done) return;
    done = true;
    const away = doc.visibilityState === "hidden", hidden = away || now() - back < JUST_BACK;   // what was refused out of sight is noticed on coming back
    const go = () => {
      const plan = planAgain(read.past ?? [], now(), { kind, phone, hidden });
      try { save(); } catch (err) { console.warn("the flight is not in the address: " + err); }
      // Without a memory of the last start this could go round for ever.
      try { store.setItem(KEY, JSON.stringify({ past: plan.past, said: true })); if (plan.smaller) store.setItem(SMALLER_KEY, "1"); } catch { plan.start = false; }
      if (plan.start) reload(); else say(GAVE_UP);
    };
    if (!away) return go();
    doc.addEventListener("visibilitychange", function seen() { if (doc.visibilityState !== "hidden") { doc.removeEventListener("visibilitychange", seen); go(); } });
  };
  doc.addEventListener("visibilitychange", () => { if (doc.visibilityState !== "hidden") back = now(); });
  addEventListener("sim:gpulost", () => failed("lost"));
  addEventListener("sim:gpudropped", () => failed("dropped"));
  if (!read.said) return null;
  try { store.setItem(KEY, JSON.stringify({ past: read.past ?? [] })); } catch { /* said again next time */ }
  return SAID;
}
