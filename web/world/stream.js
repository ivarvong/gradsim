// The streaming scheduler: one queue for everything the world streams (the continental tiles of every layer and the
// regions' imagery), with priorities, a cap on requests in flight, cancellation of what is no longer wanted, decoding
// off the main thread (the client's `load` returns decoded data: createImageBitmap decodes on the browser's decoder
// threads), and a per-frame budget for uploads to the GPU. Pure scheduling logic: the network, the decoder and the GPU
// are the clients' callbacks, so test/conus.test.mjs drives it with fakes in node.
//
// Each frame a client calls want(id, priority, job) for every item it would like resident, highest priority most
// needed; `job` is { load(signal) -> Promise<data>, upload(data) -> bool (true when it took GPU time), drop(data) }.
// Then the page calls pump(now) once:
//   1. anything not wanted for `staleFrames` frames is cancelled: in flight its AbortSignal fires (a fetch stops),
//      decoded and waiting its data is dropped (an ImageBitmap closed);
//   2. the highest-priority wanted items not yet loading start, up to `maxInFlight` at once;
//   3. decoded items are uploaded highest priority first until `uploadMs` of main thread has gone (at least one a frame
//      so a frame that only uploads still makes progress), at most `maxUploads`.
// Counters for the frame-time readout: in flight, decoded and waiting, uploaded (this frame and in all), the worst upload.

export function createScheduler({ maxInFlight = 6, uploadMs = 2, maxUploads = 8, staleFrames = 2, clock = () => performance.now() } = {}) {
  const items = new Map();       // id -> { priority, frame, job, state: "queued" | "loading" | "ready" | "done", ctrl, data }
  let frame = 0;
  const stats = { inFlight: 0, decoded: 0, uploadedFrame: 0, uploaded: 0, cancelled: 0, failed: 0, worstUploadMs: 0, lastUploadMs: 0, bytes: 0 };
  const failures = new Map();    // id -> frame of the last failure (retried after a pause)
  const worst = new Float32Array(240);

  function want(id, priority, job) {
    let it = items.get(id);
    if (!it) { it = { id, priority, frame, job, state: "queued", ctrl: null, data: null }; items.set(id, it); }
    else { it.priority = Math.max(it.frame === frame ? it.priority : -Infinity, priority); it.frame = frame; it.job = job ?? it.job; }
    return it.state;
  }

  function start(it) {
    it.state = "loading";
    it.ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
    stats.inFlight++;
    Promise.resolve().then(() => it.job.load(it.ctrl?.signal)).then((data) => {
      stats.inFlight--;
      if (it.state !== "loading") { it.job.drop?.(data); return; }          // cancelled meanwhile
      it.state = "ready"; it.data = data; stats.decoded++;
      if (data && data.byteLength) stats.bytes += data.byteLength;
    }, (err) => {
      stats.inFlight--;
      if (it.state === "loading") { items.delete(it.id); if (!(err && err.name === "AbortError")) { stats.failed++; failures.set(it.id, frame); } }
    });
  }

  function pump() {
    frame++;
    // 1. Cancel the stale.
    for (const [id, it] of items) {
      if (frame - it.frame <= staleFrames) continue;
      if (it.state === "loading") { it.state = "cancelled"; it.ctrl?.abort(); stats.cancelled++; items.delete(id); }
      else if (it.state === "ready") { it.job.drop?.(it.data); it.data = null; stats.decoded--; stats.cancelled++; items.delete(id); }
      else if (it.state === "queued") items.delete(id);
    }
    // 2. Start the most wanted, up to the cap.
    let loading = 0;
    for (const it of items.values()) if (it.state === "loading") loading++;
    if (loading < maxInFlight) {
      const queued = [...items.values()].filter((it) => it.state === "queued" && !(failures.has(it.id) && frame - failures.get(it.id) < 120));
      queued.sort((a, b) => b.priority - a.priority);
      for (const it of queued) { if (loading >= maxInFlight) break; start(it); loading++; }
    }
    // 3. Upload within the budget, most wanted first.
    const ready = [...items.values()].filter((it) => it.state === "ready").sort((a, b) => b.priority - a.priority);
    const t0 = clock();
    let n = 0, frameWorst = 0;
    stats.uploadedFrame = 0;
    for (const it of ready) {
      if (n >= maxUploads || (n > 0 && clock() - t0 >= uploadMs)) break;
      const u0 = clock();
      let ok = false;
      try { ok = it.job.upload(it.data); } catch (err) { stats.failed++; }
      const ms = clock() - u0;
      stats.lastUploadMs = ms; frameWorst = Math.max(frameWorst, ms);
      it.state = "done"; it.data = null; stats.decoded--; items.delete(it.id);
      if (ok !== false) { n++; stats.uploaded++; stats.uploadedFrame++; }
    }
    // The worst single upload over the last 240 frames (the readout's 4 s at 60 Hz).
    worst[frame % worst.length] = frameWorst;
    stats.worstUploadMs = Math.max(...worst);
    return n;
  }

  return {
    want, pump,
    /** Whether `id` is loading or decoded and waiting. */
    pending: (id) => { const it = items.get(id); return !!it && (it.state === "loading" || it.state === "ready"); },
    /** Nothing in flight or waiting. */
    idle: () => [...items.values()].every((it) => it.state !== "loading" && it.state !== "ready") && items.size === 0,
    stats: () => ({ ...stats, queued: [...items.values()].filter((it) => it.state === "queued").length, frame,
      sample: [...items.values()].slice(0, 4).map((it) => [it.id, it.state, Math.round(it.priority), frame - it.frame, !!it.job]) }),
    /** Forget the worst upload time (the readout shows the worst of its window). */
    resetWorst: () => { worst.fill(0); stats.worstUploadMs = 0; },
    setLimits(l) { if (l.maxInFlight) maxInFlight = l.maxInFlight; if (l.uploadMs) uploadMs = l.uploadMs; if (l.maxUploads) maxUploads = l.maxUploads; },
    limits: () => ({ maxInFlight, uploadMs, maxUploads, staleFrames }),
  };
}

/**
 * A bounded least-recently-used cache of byte buffers (the CPU side: packs fetched whole, tiles before decoding), by
 * total bytes. `get(id, make)` returns the cached promise or makes one; buffers past `maxBytes` are forgotten oldest
 * first (a promise in use by a pending request keeps its own reference).
 */
export function createByteCache(maxBytes) {
  const map = new Map();       // id -> { promise, bytes }
  let total = 0;
  const trim = () => {
    for (const [id, e] of map) { if (total <= maxBytes) break; if (e.bytes) { total -= e.bytes; map.delete(id); } }
  };
  return {
    get(id, make) {
      let e = map.get(id);
      if (e) { map.delete(id); map.set(id, e); return e.promise; }
      e = { promise: null, bytes: 0 };
      e.promise = make().then((buf) => { e.bytes = buf.byteLength; total += e.bytes; trim(); return buf; }, (err) => { map.delete(id); throw err; });
      map.set(id, e);
      return e.promise;
    },
    bytes: () => total, count: () => map.size, max: () => maxBytes,
  };
}

/** A pool of `n` GPU layers handed out to keys, least recently used reclaimed first (never one in use this frame). */
export function createLayerPool(n) {
  const free = [];
  for (let i = n - 1; i >= 0; i--) free.push(i);
  const byKey = new Map(), owner = new Array(n).fill(null), used = new Int32Array(n).fill(-1);
  let frame = 0;
  return {
    size: n,
    frame: () => frame, tick() { frame++; },
    get: (k) => byKey.get(k),
    has: (k) => byKey.has(k),
    touch(k) { const l = byKey.get(k); if (l !== undefined) used[l] = frame; return l; },
    /** A layer for key k: a free one, else the least recently touched one not touched this frame; null if none. */
    alloc(k, onEvict) {
      if (byKey.has(k)) return byKey.get(k);
      let l = free.pop();
      if (l === undefined) {
        let best = -1, oldest = Infinity;
        for (let i = 0; i < n; i++) if (used[i] < oldest && used[i] < frame) { oldest = used[i]; best = i; }
        if (best < 0) return null;
        l = best;
        const old = owner[l];
        byKey.delete(old); onEvict?.(old, l);
      }
      byKey.set(k, l); owner[l] = k; used[l] = frame;
      return l;
    },
    release(k) { const l = byKey.get(k); if (l === undefined) return; byKey.delete(k); owner[l] = null; used[l] = -1; free.push(l); },
    resident: () => byKey.size,
    keys: () => [...byKey.keys()],
    /** Of the keys starting with `prefix`, the one least recently touched before this frame (null if none). */
    oldest(prefix) {
      let best = null, t = Infinity;
      for (const [k, l] of byKey) if (k.startsWith(prefix) && used[l] < frame && used[l] < t) { t = used[l]; best = k; }
      return best;
    },
    count: (prefix) => { let c = 0; for (const k of byKey.keys()) if (k.startsWith(prefix)) c++; return c; },
  };
}
