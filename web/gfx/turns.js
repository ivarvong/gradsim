// Long work on the page's own thread, cut so that frames are drawn between its pieces while somebody flies.
//
//   const turn = turns(pause, ms);        pause() -> a promise that comes back when the next frame has been drawn
//   for (...) { ...; const w = turn(); if (w) await w; }
//
// turn() is null until `ms` (a number, or a function asked each time) have been worked since the last pause: a loop then
// pays for a clock and not for a promise. Work with no caller to pause for uses NEVER.
export function turns(pause, ms = 5) {
  let from = performance.now();
  return () => (performance.now() - from < (typeof ms === "function" ? ms() : ms) ? null : pause().then(() => { from = performance.now(); }));
}
export const NEVER = () => null;
/** Between two pieces of a part's making, where a promise more costs nothing. */
export async function breathe(turn) { const pause = turn?.(); if (pause) await pause; }
