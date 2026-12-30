// The four places the check looks from: those of the pictures that showed the faults (iPhone, 24 December 2026, 19:02 to 19:03 UTC).
// Used by shoot.mjs in node and by check.py in a browser, so both look at the same thing.
import { hudRects, indicatorRect } from "../../web/fly.js";

const KT = 1852 / 3600, FT = 0.3048, D = Math.PI / 180;
/** `world`: the part of the window that holds the world, as shares of its height, above the glareshield and under the buttons. */
export const VIEWS = {
  runway: { start: "runway" },
  roll: { start: "runway", full: 11 },
  climb: { view: { lat: 41.0745, lon: -73.7075, heading: 258, agl: 327 * FT, speed: 84 * KT }, bank: "ArrowRight", held: 0.75 },
  // The same turn, drawn while the airplane flies: a row of bare trees against the water, which holds still for no filter.
  treeline: { view: { lat: 41.0745, lon: -73.7075, heading: 258, agl: 327 * FT, speed: 84 * KT }, bank: "ArrowRight", held: 0.75, moving: true },
  woods: { view: { lat: 41.0585, lon: -73.7165, heading: 26, agl: 226 * FT, speed: 105 * KT } },
};
/** Put the flight there and pause it, looking straight ahead from the seat. */
export async function place(sim, name, { hold, fly, finger = null }) {
  const v = VIEWS[name];
  sim.scene(false);
  if (v.start) sim.start(v.start); else sim.view(v.view);
  sim.pause(false);
  if (v.full) await hold("KeyW", v.full); else if (v.bank) await hold(v.bank, v.held); else await fly(0.1);
  // The page shows a finger's controls to whoever touched it last, and the keys above were not a finger.
  if (finger) finger();
  sim.pause(true); sim.camera({ mode: "cockpit", yaw: 0, pitch: 0 });
}
/** What is laid over the picture, in CSS pixels, and what the flight says of itself. */
export async function facts(sim, W, H) {
  const layout = sim.layout(), hands = sim.hands(), s = sim.core.snapshot(), rects = hudRects(layout, W, H, hands);
  for (const k of ["airspeed", "attitude", "altimeter", "turn", "heading", "vsi"]) delete rects[k];     // the instruments themselves
  // A button the layout doesn't know of stands on the page all the same: in a browser every one that shows is asked where it is.
  for (const el of document.querySelectorAll("button")) {
    const b = el.getBoundingClientRect(), css = getComputedStyle(el);
    if (!b.width || css.visibility === "hidden" || b.x >= W || b.y >= H || b.right <= 0 || b.bottom <= 0) continue;
    if (!Object.values(rects).some((r) => r.x - 1 <= b.x && r.y - 1 <= b.y && r.x + r.w + 1 >= b.right && r.y + r.h + 1 >= b.bottom)) rects[`button ${el.id || el.textContent.trim()}`] = { x: b.x, y: b.y, w: b.width, h: b.height };
  }
  // Where the dials stand on the screen with the pilot's head where this picture has it: a turn moves it a few pixels.
  const { describe } = await import("./page.js"), head = sim.feel().head, { faces, glare, compass } = describe(globalThis.OffscreenCanvas ? (w, h) => new OffscreenCanvas(w, h) : null, { W, H, head });
  return { head, geometry: { faces, glare, compass }, hands, overlays: { ...rects, indicatorSquare: square(indicatorRect(layout, W, H, hands)) }, crowded: crowded(rects), sill: layout.sill, quick: layout.quick, state: { agl: s.agl / FT, roll: s.roll / D, heading: s.heading / D, kias: s.indicated_airspeed / KT } };
}
const square = (r) => ({ x: r.x, y: r.y, w: r.size, h: r.size });
/** Which of them lie over each other, by name: two controls in one place, or one over a figure. */
export function crowded(rects) {
  const all = Object.entries(rects), out = [];
  all.forEach(([a, p], i) => { for (const [b, q] of all.slice(i + 1)) if (Math.min(p.x + p.w, q.x + q.w) - Math.max(p.x, q.x) > 1 && Math.min(p.y + p.h, q.y + q.h) - Math.max(p.y, q.y) > 1) out.push(`${a} and ${b}`); });
  return out;
}
