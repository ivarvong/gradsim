// The four places the check looks from: those of the pictures that showed the faults (iPhone, 24 December 2026, 19:02 to 19:03 UTC).
// Used by shoot.mjs in node and by check.py in a browser, so both look at the same thing.
import { hudRects, indicatorRect } from "../../web/fly.js";

const KT = 1852 / 3600, FT = 0.3048, D = Math.PI / 180;
/** `world`: the part of the window that holds the world, as shares of its height, above the glareshield and under the buttons. */
export const VIEWS = {
  runway: { start: "runway" },
  roll: { start: "runway", full: 11 },
  climb: { view: { lat: 41.0745, lon: -73.7075, heading: 258, agl: 327 * FT, speed: 84 * KT }, bank: "ArrowRight", held: 0.75 },
  woods: { view: { lat: 41.0585, lon: -73.7165, heading: 26, agl: 226 * FT, speed: 105 * KT } },
};
/** Put the flight there and pause it, looking straight ahead from the seat. */
export async function place(sim, name, { hold, fly, finger = false }) {
  const v = VIEWS[name];
  sim.scene(false);
  if (v.start) sim.start(v.start); else sim.view(v.view);
  sim.pause(false);
  if (v.full) await hold("KeyW", v.full); else if (v.bank) await hold(v.bank, v.held); else await fly(0.1);
  // The page shows a finger's controls to whoever touched it last, and the keys above were not a finger.
  if (finger) globalThis.dispatchEvent(Object.assign(new Event("pointerdown"), { pointerType: "touch" }));
  sim.pause(true); sim.camera({ mode: "cockpit", yaw: 0, pitch: 0 });
}
/** What is laid over the picture, in CSS pixels, and what the flight says of itself. */
export async function facts(sim, W, H) {
  const layout = sim.layout(), hands = sim.hands(), s = sim.core.snapshot(), rects = hudRects(layout, W, H, hands);
  for (const k of ["airspeed", "attitude", "altimeter", "turn", "heading", "vsi"]) delete rects[k];     // the instruments themselves
  return { hands, overlays: { ...rects, indicatorSquare: { ...square(indicatorRect(layout, W, H, hands)) } }, sill: layout.sill, quick: layout.quick, state: { agl: s.agl / FT, roll: s.roll / D, heading: s.heading / D, kias: s.indicated_airspeed / KT } };
}
const square = (r) => ({ x: r.x, y: r.y, w: r.size, h: r.size });
