// Opt-in loopback recording for tools/live_trace.py. Batch outside the draw
// callback. GPU results can arrive in a later batch than their source frame.
export function startLiveTrace(renderer) {
  const session = crypto.randomUUID();
  let rows = [], skipped = 0, lost = 0, busy = false, segment = 0;
  function push(row) {
    if (rows.length < 240) rows.push(row);
    else lost++;
  }
  function flush() {
    if (busy || !rows.length) return;
    const batch = rows;
    rows = [];
    busy = true;
    fetch("/__trace", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ session, renderer, lost, rows: batch }),
      keepalive: batch.length <= 40, referrerPolicy: "no-referrer",
    }).then(res => { if (!res.ok) throw Error(res.status); })
      .catch(() => { lost += batch.length; })
      .finally(() => { busy = false; });
  }
  function cut(reason) {
    segment++;
    skipped = 0;
    push({ reason, now: performance.now() });
    flush();
  }
  document.addEventListener("visibilitychange", () => cut(document.visibilityState));
  window.addEventListener("pagehide", () => cut("closed"));
  setInterval(flush, 400);
  cut("ready");
  return {
    cut,
    skip() { skipped++; },
    draw(row) {
      push({ ...row, skipped, segment });
      skipped = 0;
    },
    gpu(source, ms, intervals) {
      push({ source, ms, kind: intervals ? "timestamp" : "fence", intervals });
    },
    // No timestamp-query on some WebGPU devices. Observed queue completion
    // includes earlier submissions and callback delay. Never feed it to pacing.
    queueTimer(queue) {
      let pending = false, source;
      return {
        begin(frame) { source = frame; },
        poll() {},
        end() {
          if (pending || !source || source % 4) return;
          pending = true;
          const id = source, start = performance.now();
          queue.onSubmittedWorkDone().then(() => {
            push({ source: id, ms: performance.now() - start, kind: "queue" });
          }, () => {}).finally(() => { pending = false; });
        },
        stats: () => ({ source: "queue" }),
      };
    },
  };
}
