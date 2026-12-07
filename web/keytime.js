// Held keys in the flight's own time. Pure: no DOM, no core.
//
// A key goes down and up at moments of its own, and the flight advances in ticks of 1/120 s. A page that looks at
// "which keys are down" once per drawn frame gives a key the frame's whole length whatever was pressed: at 15 frames
// per second a 30 ms tap is either 67 ms of input or, when it began and ended between two frames, nothing at all.
// Here each key event is kept with the time it happened and applied at the tick whose share of the frame's interval
// contains it, so a key held for 0.2 s is 24 ticks of input at any frame rate (one frame later than it happened).
//
// Two rules beyond the times:
//   - one change per key per tick: a key that went down is down for at least one tick before its release is heard,
//     and a release lasts a tick before the next press, so no tap and no gap between two taps is ever lost;
//   - `clearKeys` (the window lost the keyboard) lets everything go at once and forgets what was waiting: a key
//     released while the window is elsewhere is never heard, and no key may stay down across that.

/** No key down, nothing waiting. `down` is the set of key codes held as of the last tick taken. */
export const createKeyTimeline = () => ({ down: new Set(), queue: [] });

/** A key went down (`isDown`) or up at time `t` (any clock; the same one `advanceKeys` is given). */
export function keyEvent(line, code, isDown, t) {
  // Times never run backwards in the queue: an event stamped earlier than its predecessor happened after it.
  const last = line.queue.length ? line.queue[line.queue.length - 1].t : -Infinity;
  line.queue.push({ code, down: !!isDown, t: Math.max(last, Number.isFinite(t) ? t : last) });
}

/**
 * Apply what happened up to time `t`, in order, at most one change per key; what could not be applied yet (a key's
 * second change, and anything after it for that key) waits for the next call. Returns `line.down`.
 */
export function advanceKeys(line, t) {
  if (line.queue.length === 0) return line.down;
  const changed = new Set(), waiting = new Set(), rest = [];
  for (const e of line.queue) {
    if (e.t > t || waiting.has(e.code)) { rest.push(e); continue; }
    if (e.down === line.down.has(e.code)) continue;      // a repeat of a key already down, or a release of one never heard
    if (changed.has(e.code)) { waiting.add(e.code); rest.push(e); continue; }
    if (e.down) line.down.add(e.code); else line.down.delete(e.code);
    changed.add(e.code);
  }
  line.queue = rest;
  return line.down;
}

/** Apply everything that is waiting at once, with no minimum hold (a paused flight: no tick will take a tap). */
export function settleKeys(line) {
  for (const e of line.queue) { if (e.down) line.down.add(e.code); else line.down.delete(e.code); }
  line.queue = [];
  return line.down;
}

/** Let every key go and forget what was waiting. */
export function clearKeys(line) { line.down.clear(); line.queue = []; }

/**
 * The time (on the events' clock) by which tick `k` of `n` in a frame hears its keys, when the frame's ticks stand
 * for the interval from `from` to `to`: the end of the tick's share of it. The last tick hears everything up to `to`.
 */
export const tickTime = (k, n, from, to) => (k >= n - 1 ? to : from + (to - from) * (k + 1) / n);
