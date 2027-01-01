// When the graphics stop: the page starts itself again and the flight goes on from that instant.
//
// Two ways it happens (lab/hero/gpu.js, docs/lost-graphics.md):
//   sim:gpulost      the browser says that the chip is gone. Nothing is drawn after it, while the instruments fly on.
//   sim:gpudropped   work that is done only once was thrown away or refused, or the meter finds no light: a black world, a missing wood, a blank dial.
// Everything on the chip has to be made again in both. A reload is the way that also gives a phone all its memory back, and
// what was downloaded is still there. The flight is in the address first (a link to this instant, as when the page is hidden).
//
// Each start asks less of the device than the one that failed, so it can't go round (planAgain). If one of the parts that come in behind the first
// picture was arriving, the next start does without that part. Otherwise everything is a size down, and then only the first picture's parts are
// left: sky, land, airport and aircraft. A computer gets one more try as it was. After three in ten minutes the page stops trying and says so.
// A page in the background is a different matter: iOS refuses its work and may take the chip away. It starts again when it is looked at,
// the same as before, and that is held against nobody.
import { AGAIN_KEY, PARTS, SMALLER_KEY, WITHOUT_KEY } from "./lab/hero/fit.js";
import { releaseGraphics } from "./lab/hero/gpu.js";

const WITHIN = 10 * 60000, JUST_BACK = 5000, TRIES = 3;
const GIVEN_BACK = 1200;   // CHOSEN. ms between letting go of the graphics and the new start: Safari frees the old page's memory in its own time
export const SAID = "The graphics stopped, so the page started them again. Your flight is paused where it was.";
export const GAVE_UP = "The graphics keep stopping on this device, so the view is no longer drawn. Reload the page to try again from here.";

/**
 * What to do about a failure `kind` ("lost" | "dropped") now, after the failures at the times in `past` (ms), when this start was a size down
 * (`smaller`), did `without` some parts and was busy with `part` ("start", "flight", one of PARTS or several with a + between). Pure.
 */
export function planAgain(past, now, { phone = false, hidden = false, part = "", smaller = false, without = [] }) {
  const recent = past.filter((t) => now - t < WITHIN), same = { start: true, past: recent, smaller, without };
  if (hidden) return same;
  if (recent.length >= TRIES) return { ...same, start: false };
  const next = { ...same, past: [...recent, now] };
  if (!phone && !recent.length) return next;
  if (PARTS.includes(part) && !without.includes(part)) return { ...next, without: [...without, part] };
  if (!smaller) return { ...next, smaller: true };
  if (without.length < PARTS.length) return { ...next, without: [...PARTS] };
  return recent.length ? { ...same, start: false } : next;   // nothing lighter is left; but it did hold for a good while
}
/** The part named in a failure's report (gpu.js story). A world without light is no part's doing: whatever was coming in then only came in. */
export const partOf = (detail) => (/^no light/.test(String(detail ?? "")) ? "" : /\bat=(\S+)/.exec(String(detail ?? ""))?.[1] ?? "");

/**
 * Listen for both. `save`: put the flight in the address. `say`: show the visitor a line. Returns the line for this start (it follows a
 * failure), or null.
 */
export function watchGraphics({ save, say, phone = false, store = globalThis.sessionStorage, reload = () => location.reload(), release = releaseGraphics, wait = GIVEN_BACK, doc = document, now = () => Date.now() }) {
  let read = {}, done = false, back = -Infinity;
  try { read = JSON.parse(store.getItem(AGAIN_KEY)) ?? {}; } catch { /* no storage, or nothing in it */ }
  const failed = (event) => {
    if (done) return;
    done = true;
    const away = doc.visibilityState === "hidden", hidden = away || now() - back < JUST_BACK;   // what was refused out of sight is noticed on coming back
    const go = () => {
      let smaller = false, without = [];
      try { smaller = store.getItem(SMALLER_KEY) === "1"; without = (store.getItem(WITHOUT_KEY) ?? "").split(",").filter(Boolean); } catch { /* told below */ }
      const plan = planAgain(read.past ?? [], now(), { phone, hidden, part: partOf(event?.detail), smaller, without });
      try { save(); } catch (err) { console.warn("the flight is not in the address: " + err); }
      // Without a memory of the last start this could go round for ever.
      try { store.setItem(AGAIN_KEY, JSON.stringify({ past: plan.past, said: plan.start })); store.setItem(SMALLER_KEY, plan.smaller ? "1" : ""); store.setItem(WITHOUT_KEY, plan.without.join()); } catch { plan.start = false; }
      try { release(); } catch { /* it was gone already */ }
      if (!plan.start) say(GAVE_UP); else if (wait) setTimeout(reload, wait); else reload();
    };
    if (!away) return go();
    doc.addEventListener("visibilitychange", function seen() { if (doc.visibilityState !== "hidden") { doc.removeEventListener("visibilitychange", seen); go(); } });
  };
  doc.addEventListener("visibilitychange", () => { if (doc.visibilityState !== "hidden") back = now(); });
  addEventListener("sim:gpulost", failed);
  addEventListener("sim:gpudropped", failed);
  if (!read.said) return null;
  try { store.setItem(AGAIN_KEY, JSON.stringify({ past: read.past ?? [] })); } catch { /* said again next time */ }
  return SAID;
}
