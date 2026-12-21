// What a frame costs, as the display experiences it: the time from the start of the frame's drawing until the GPU
// has finished its last command. Under vsync the interval between frames says nothing about that (a frame with half
// its interval to spare and one with none are presented alike), a browser's gl.finish() returns at once, and the
// timer query over-reports on some drivers (PROFILE of 6 December 2026). A fence does say it: a sync object placed
// after the frame's last command is signalled when the GPU reaches it, and the page looks at it from timers a
// millisecond apart (a sync's status only changes between tasks, so it cannot be waited for inside the frame).
//
// One frame in `every` is measured, and only while the last measured one has been answered, so a measurement costs
// a couple of dozen empty timer calls and never a wait. `sample` is called with each cost in ms. Without WebGL 2
// sync objects, or with a context that never signals, nothing is reported and the pacer runs on late frames alone.

/**
 * `gl`: a WebGL2 context. `sample(ms)`: called for each measured frame. `clock`: the page's clock (ms), `timer`:
 * setTimeout. Returns { begin(), end(spanMs), poll(), stats() }: `begin` at the start of a frame's drawing, `end` after
 * its last GL command with the longest cost worth timing (the polls stop there).
 */
export function createGpuTimer(gl, sample, { every = 3, clock = () => performance.now(), timer = (f, ms) => setTimeout(f, ms) } = {}) {
  const ok = !!gl && typeof gl.fenceSync === "function";
  let pending = null, t0 = 0, frame = 0, begun = 0, measured = 0, lost = 0, last = null;
  let sourceFrame, pendingFrame;
  const recent = [];
  const check = () => {
    if (pending === null) return;
    let status;
    try { status = gl.getSyncParameter(pending, gl.SYNC_STATUS); } catch { status = gl.SIGNALED; t0 = NaN; }
    const now = clock();
    if (status === gl.SIGNALED) {
      gl.deleteSync(pending); pending = null;
      if (Number.isFinite(t0)) { last = now - t0; measured++; recent.push(last); if (recent.length > 64) recent.shift(); sample(last, pendingFrame); }
    } else if (now - t0 > 500) { gl.deleteSync(pending); pending = null; lost++; }
  };
  return {
    supported: ok,
    /** The frame's drawing starts now. */
    begin(id) { sourceFrame = id; begun = clock(); },
    /** The frame's last GL command has been issued. `span`: stop looking after this many ms (the next animation frame looks again). */
    end(span = 40) {
      if (!ok || pending !== null || frame++ % every !== 0) return;
      if (gl.isContextLost?.()) return;
      pending = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      if (!pending) return;
      gl.flush();
      t0 = begun; pendingFrame = sourceFrame;
      const first = Math.max(1, Math.floor(clock() - t0) + 1), n = Math.min(60, Math.ceil(span));
      for (let k = first; k <= n; k++) timer(check, k - (clock() - t0));
    },
    /** Look once more (each animation frame calls it: a frame that took longer than `span` is still answered). */
    poll: check,
    /** How many frames were measured and how many never answered, the last cost and the last 64 (ms). */
    stats: () => ({ supported: ok, measured, lost, last, recent: [...recent] }),
  };
}
