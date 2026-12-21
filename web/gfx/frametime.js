// Frame-time statistics from requestAnimationFrame timestamps, for the on-screen readout. Pure.
// The interval between successive animation frames is what a viewer sees; at 60 Hz it is 16.7 ms.

/** A ring of the last frame intervals, kept for `seconds` of frames. */
export function frameTimes(seconds = 4) {
  const ring = [];
  let last = null;
  return {
    /** Record a frame at timestamp `t` (ms). Intervals over 250 ms (a hidden tab, a pause in the debugger) are dropped. */
    tick(t) {
      if (last !== null && t - last < 250) ring.push(t - last);
      last = t;
      let total = 0;
      for (let k = ring.length - 1; k >= 0; k--) { total += ring[k]; if (total > seconds * 1000) { ring.splice(0, k); break; } }
    },
    // Count frames over elapsed time. A median of 16.7 ms can hide many
    // 33 ms frames and the pacer's target is only a requested cadence.
    fps() {
      const elapsed = ring.reduce((sum, dt) => sum + dt, 0);
      return elapsed > 0 ? 1000 * ring.length / elapsed : 0;
    },
    stats() { return intervalStats(ring); },
  };
}

/** Median, 95th and 99th percentile (nearest rank) of intervals in ms, and the count. */
export function intervalStats(intervals) {
  const s = [...intervals].sort((a, b) => a - b), n = s.length;
  const rank = (p) => (n ? s[Math.min(n - 1, Math.max(0, Math.ceil(p * n) - 1))] : NaN);
  return { n, median: rank(0.5), p95: rank(0.95), p99: rank(0.99) };
}

/**
 * What long frames spent their time on. Each animation frame records its parts' main-thread milliseconds (`parts`, an
 * object of numbers, copied) and counters (tiles uploaded, cells generated); the interval that follows a frame is
 * charged to that frame's parts (the callback that ran long delays the next frame). Kept for `seconds`, as frameTimes.
 * `worst()` is the longest interval in the window with its parts, largest first. Pure; tested.
 */
export function frameProfile(seconds = 4) {
  const ring = [];
  let pending = null, last = null;
  return {
    /** Frame at timestamp `t` (ms) begins: the previous frame's record gets its interval. */
    tick(t) {
      if (pending && last !== null && t - last < 250) ring.push({ t: last, interval: t - last, parts: pending.parts, counts: pending.counts });
      pending = null; last = t;
      while (ring.length && t - ring[0].t > seconds * 1000) ring.shift();
    },
    /** The frame that began at the last tick did this work. */
    record(parts, counts = {}) { pending = { parts: { ...parts }, counts: { ...counts } }; },
    worst() {
      let w = null;
      for (const r of ring) if (!w || r.interval > w.interval) w = r;
      if (!w) return null;
      const parts = Object.entries(w.parts).filter(([, ms]) => ms > 0).sort((a, b) => b[1] - a[1]);
      const cpu = parts.reduce((s, [, ms]) => s + ms, 0);
      return { interval: w.interval, cpu, parts, counts: w.counts, ago: last - w.t };
    },
  };
}
