// The always-on recorder: what every feature spent, every frame, against its budget (gfx/frame-budget.js), and whether
// the picture was on time (gfx/slo.js). It keeps the last minute or so in fixed arrays in the page's memory. It sends
// nothing. What it costs is one of its own lines ("This recorder"), measured, not assumed.
//
// Main thread: enter(id) and leave() around a feature's work. Spans nest, and each feature is charged its own time only:
// a call out of one feature into another stops the first one's clock. wrap(object, id, methods) puts the two calls
// around methods without touching the code that has them. What no span claims goes to "frame".
// GPU: timestamp queries around every pass, on one frame in four (renderer.js gpuTimer, the readback never waits).
// Overlapping passes are charged once (chargePasses). One pass drawn by several features is divided by the last split
// frame's shares and marked so: `estimated` says how much of a number came that way.
// Memory: GPU bytes by feature from the ledger (gfx/gpu-ledger.js), the JS heap where the browser tells (Chrome), and
// the flight core's wasm memory. A browser gives no JS heap by feature: tools/baseline.py samples that on the Mac.
// Garbage collection: no browser reports it to a page. A frame that was late with every feature inside its budget is
// charged to "outside" (collection, the browser, other programs), with the long task beside it where one was seen.
import { FEATURES, INDEX, budgetFor, chargeFeatures, sharesOf } from "./frame-budget.js";
import { createSlo, due, SLO } from "./slo.js";

const N = FEATURES.length, FRAME = INDEX.frame, SELF = INDEX.profiler;
/** Who a late frame is charged to besides a feature. */
export const OUTSIDE = "outside", UNKNOWN = "not measured";
const WHO = [...FEATURES, OUTSIDE, UNKNOWN], OUT = N, UNK = N + 1;

export function createRecorder({ tier = "high", hz = 60, vehicle = "c172", capacity = 4096, gpuCapacity = 1024, clock = () => performance.now(), slo = SLO, modules = () => [], memory = () => null } = {}) {
  let budget = budgetFor({ tier, hz, vehicle }), T = 1000 / hz;
  const cpuB = new Float64Array(N), gpuB = new Float64Array(N);
  const lines = () => { FEATURES.forEach((id, i) => { cpuB[i] = budget.cpu[id]; gpuB[i] = budget.gpu[id]; }); };
  lines();
  // One row a frame.
  const at = new Float64Array(capacity), gap = new Float32Array(capacity), late = new Uint16Array(capacity), blame = new Uint8Array(capacity), cpu = new Float32Array(capacity * N), wall = new Float32Array(capacity);
  // One row a GPU sample.
  const gFrame = new Float64Array(gpuCapacity).fill(-1), gBusy = new Float32Array(gpuCapacity), gSpan = new Float32Array(gpuCapacity), gShared = new Float32Array(gpuCapacity), gpu = new Float32Array(gpuCapacity * N), gSplit = new Uint8Array(gpuCapacity);
  const stack = new Uint8Array(64), own = new Float64Array(N), charged = new Float64Array(N);
  let depth = 0, tick = 0, spans = 0, frame = -1, samples = 0, open = false, began = 0, idleFrom = null, last = null, shares, unowned = new Set(), segment = 0;
  let selfPerSpan = 0, self = 0;
  const blamed = new Uint32Array(WHO.length), waiting = [];
  const count = createSlo(slo);
  const timed = [];   // the last timed frames' passes as they came, for the trace: { frame, intervals }
  const tasks = [];   // long tasks and long animation frames, newest last: { t, ms, source }

  function enter(i) {
    const now = clock();
    if (depth) own[stack[depth - 1]] += now - tick; else if (open) own[FRAME] += now - tick;
    if (depth < 64) stack[depth] = i;
    depth++; tick = now; spans++;
  }
  function leave() {
    const now = clock();
    depth--; if (depth < 64) own[stack[depth]] += now - tick;
    tick = now;
  }
  const idx = (id) => { const i = INDEX[id]; if (i === undefined) throw new Error(`"${id}" has no budget: add it to gfx/frame-budget.data.js`); return i; };

  /** Whose lateness it was: the feature furthest over its budget on the side (GPU or main thread) that did not fit. */
  function judge(f, gi) {
    const r = f % capacity;
    let cpuSum = 0; for (let i = 0; i < N; i++) cpuSum += cpu[r * N + i];
    const cpuOver = cpuSum / budget.cpuMs, gpuOver = gi >= 0 ? gBusy[gi] / budget.gpuMs : 0;
    if (Math.max(cpuOver, gpuOver) <= 1) return gi < 0 ? UNK : OUT;
    const main = cpuOver >= gpuOver, base = (main ? r : gi) * N, cost = main ? cpu : gpu, line = main ? cpuB : gpuB;
    let who = OUT, most = 0;
    for (let i = 0; i < N; i++) { const o = cost[base + i] - line[i]; if (o > most) { most = o; who = i; } }
    return who;
  }
  const settle = (f, gi) => { const r = f % capacity, was = blame[r], who = judge(f, gi); blame[r] = who; if (was !== 255) blamed[was] -= late[r]; blamed[who] += late[r]; };
  /** The GPU sample of frame `f`, or the nearest one within `reach` frames; -1 when there is none. */
  function sampleFor(f, reach = 12) {
    let best = -1, d = reach + 1;
    for (let k = 0; k < Math.min(samples, 16); k++) { const g = (samples - 1 - k) % gpuCapacity, x = Math.abs(gFrame[g] - f); if (x < d) { d = x; best = g; } }
    return best;
  }

  const api = {
    enter: (id) => enter(idx(id)), leave,
    /** Put enter/leave around `methods` of `object` (each a function property; missing ones are skipped). Returns object. */
    wrap(object, id, methods) {
      if (!object) return object;
      const i = idx(id);
      for (const m of methods) {
        const f = object[m];
        if (typeof f !== "function" || f.recorded) continue;
        const g = function (...a) { enter(i); try { return f.apply(this, a); } finally { leave(); } };
        g.recorded = true;
        try { object[m] = g; } catch { /* a read-only method stays with its caller's feature */ }
      }
      return object;
    },
    /** The picture `now` (the animation frame's timestamp) starts. The one before it gets its interval and its verdict. */
    begin(now) {
      if (open) api.end();
      const t0 = clock();
      if (last !== null && frame >= 0) {
        const dt = now - last, r = frame % capacity;
        // More than 5 s is a page that was put away without saying so.
        if (dt > 0 && dt < 5000) {
          const n = due(dt, T);
          gap[r] = dt; late[r] = n.late; count.add(dt, n.due, n.late);
          if (n.late) { blame[r] = 255; settle(frame, sampleFor(frame)); waiting.push(frame); if (waiting.length > 32) waiting.shift(); }
        }
      }
      frame++; last = now;
      const r = frame % capacity;
      at[r] = now; gap[r] = 0; late[r] = 0; blame[r] = 255;
      own.fill(0); spans = 0; depth = 0; open = true; began = tick = clock();
      self = began - t0;
      return frame;
    },
    /** The frame waits for an answer from elsewhere (a worker): the time until resume() is nobody's. */
    idle() { const now = clock(); own[depth ? stack[depth - 1] : FRAME] += now - tick; idleFrom = now; },
    resume() { if (idleFrom === null) return; const now = clock(); began += now - idleFrom; tick = now; idleFrom = null; },
    /** The picture's main-thread work is done. */
    end() {
      if (!open) return;
      api.resume();   // a frame the next one overtook while it waited
      const now = clock(), r = frame % capacity;
      while (depth) leave();
      own[FRAME] += now - tick; open = false; wall[r] = now - began;
      own[SELF] += self + spans * selfPerSpan;
      for (let i = 0; i < N; i++) cpu[r * N + i] = own[i];
      cpu[r * N + SELF] += clock() - now;
    },
    /** One frame's GPU passes, [name, begin, end] ms; `split`: every feature had its own passes. */
    gpu(f, intervals, split = false) {
      const t0 = clock(), names = modules();
      if (split) shares = sharesOf(intervals, names) ?? shares;
      const c = chargeFeatures(intervals, { modules: names, shares, out: charged }), g = samples % gpuCapacity;
      timed.push({ frame: f, intervals }); if (timed.length > 256) timed.shift();
      for (const p of c.unowned) unowned.add(p);
      gFrame[g] = f; gBusy[g] = c.busy; gSpan[g] = c.span; gShared[g] = c.shared; gSplit[g] = split ? 1 : 0; gpu.set(charged, g * N); samples++;
      // Late frames that were judged on another frame's sample are judged again on their own, or on this nearer one.
      for (let k = waiting.length - 1; k >= 0; k--) { const w = waiting[k]; if (frame - w >= capacity - 1) waiting.splice(k, 1); else if (Math.abs(w - f) <= 4) { settle(w, sampleFor(w)); if (w <= f) waiting.splice(k, 1); } else if (w < f) waiting.splice(k, 1); }
      if (frame >= 0) cpu[(frame % capacity) * N + SELF] += clock() - t0;
    },
    /** The next frame does not follow the last one: a pause, a hidden tab, a new start, the world still loading. */
    cut() { last = null; segment++; },
    /** The picture changed (its tier or its size): its budget with it, and the burn windows start again. */
    setTier(name) { if (name === budget.tier) return; budget = budgetFor({ tier: name, hz, vehicle }); lines(); count.mark(); },
    changed() { count.mark(); },
    longTask(ms, t, source = "") { tasks.push({ t, ms, source }); if (tasks.length > 64) tasks.shift(); },
    slo: count,
    get budget() { return budget; }, get hz() { return hz; }, get frame() { return frame; }, get samples() { return samples; }, get segment() { return segment; },
    /** Features' cost over the last `frames` frames: percentiles from the frames themselves, never averages of averages. */
    features(frames = 600) {
      const from = Math.max(0, frame + 1 - Math.min(frames, capacity)), nf = open ? frame - from : frame - from + 1, col = new Float64Array(Math.max(nf, 1));
      const rank = (a, n, p) => (n ? a.subarray(0, n).sort()[Math.min(n - 1, Math.max(0, Math.ceil(p * n) - 1))] : null);
      const gs = []; for (let k = 0; k < Math.min(samples, gpuCapacity); k++) { const g = (samples - 1 - k) % gpuCapacity; if (gFrame[g] < from) break; gs.push(g); }
      const ledger = memory() ?? {}, gcol = new Float64Array(Math.max(gs.length, 1));
      const shared = gs.reduce((s, g) => s + gShared[g], 0) / Math.max(1e-9, gs.reduce((s, g) => s + gBusy[g], 0));
      const rows = FEATURES.map((id, i) => {
        for (let k = 0; k < nf; k++) col[k] = cpu[((from + k) % capacity) * N + i];
        const c50 = rank(col, nf, 0.5), c95 = rank(col, nf, 0.95);
        gs.forEach((g, k) => { gcol[k] = gpu[g * N + i]; });
        const g50 = rank(gcol, gs.length, 0.5), g95 = rank(gcol, gs.length, 0.95), bytes = ledger[id]?.bytes ?? 0, m = budget.memory[id] ?? {};
        return { id, cpu: { p50: c50, p95: c95, budget: budget.cpu[id] }, gpu: { p50: g50, p95: g95, budget: budget.gpu[id] }, memory: { bytes, budget: (m.gpuMB ?? 0) * 1e6 }, late: blamed[i] };
      });
      gs.forEach((g, k) => { gcol[k] = gBusy[g]; });
      const busy = { p50: rank(gcol, gs.length, 0.5), p95: rank(gcol, gs.length, 0.95), budget: budget.gpuMs };
      gs.forEach((g, k) => { gcol[k] = Math.max(0, gSpan[g] - gBusy[g]); });
      const unclocked = rank(gcol, gs.length, 0.5);   // GPU time inside the frame that no pass's clock covers
      for (let k = 0; k < nf; k++) col[k] = wall[(from + k) % capacity];
      return { frames: nf, samples: gs.length, estimated: gs.length ? shared : null, busy, unclocked, main: { p50: rank(col, nf, 0.5), p95: rank(col, nf, 0.95), budget: budget.cpuMs }, rows, outside: blamed[OUT], unmeasured: blamed[UNK], unowned: [...unowned] };
    },
    /** Every feature over its budget now, worst first: { id, what: "GPU" | "CPU" | "GPU memory", value, budget, times }. */
    overruns(frames = 600) {
      const out = [], F = api.features(frames);
      for (const r of F.rows) {
        if (r.gpu.p50 > r.gpu.budget && r.gpu.p50 > 0.05) out.push({ id: r.id, what: "GPU", value: r.gpu.p50, budget: r.gpu.budget });
        if (r.cpu.p50 > r.cpu.budget && r.cpu.p50 > 0.05) out.push({ id: r.id, what: "CPU", value: r.cpu.p50, budget: r.cpu.budget });
        if (r.memory.bytes > r.memory.budget && r.memory.bytes > 1e6) out.push({ id: r.id, what: "GPU memory", value: r.memory.bytes / 1e6, budget: r.memory.budget / 1e6 });
      }
      return out.map((o) => ({ ...o, times: o.value / Math.max(o.budget, 1e-3) })).sort((a, b) => b.times - a.times);
    },
    tasks: () => tasks.slice(), passes: () => timed.slice(),
    /** What the recorder itself costs: ms per span (measured now, on this machine) and ms a frame (median). */
    cost: () => ({ perSpanMs: selfPerSpan, spans, perFrameMs: api.features(600).rows[SELF].cpu.p50 }),
    /** The last `frames` frames as rows, for the exporters and the comparison of builds. */
    rows(frames = capacity) {
      const out = [], from = Math.max(0, frame + 1 - Math.min(frames, capacity));
      for (let f = from; f <= frame - (open ? 1 : 0); f++) { const r = f % capacity; out.push({ frame: f, at: at[r], gap: gap[r], late: late[r], blame: blame[r] === 255 ? null : WHO[blame[r]], main: wall[r], cpu: Object.fromEntries(FEATURES.map((id, i) => [id, cpu[r * N + i]])) }); }
      return out;
    },
    gpuRows(frames = gpuCapacity) {
      const out = [];
      for (let k = Math.min(samples, gpuCapacity, frames) - 1; k >= 0; k--) { const g = (samples - 1 - k) % gpuCapacity; out.push({ frame: gFrame[g], busy: gBusy[g], span: gSpan[g], shared: gShared[g], split: !!gSplit[g], gpu: Object.fromEntries(FEATURES.map((id, i) => [id, gpu[g * N + i]])) }); }
      return out;
    },
    /** Blocks of `ms` for compareBurn (gfx/slo.js): { due, late } each, from the frames still held. */
    blocks(ms = 5000) {
      const out = []; let d = 0, l = 0, t = 0;
      for (const r of api.rows()) { if (!(r.gap > 0)) continue; const n = due(r.gap, T); d += n.due; l += n.late; t += r.gap; if (t >= ms) { out.push({ due: d, late: l }); d = l = t = 0; } }
      return out;
    },
  };
  // The cost of a span, on this machine, before anything is recorded. The least of a few batches: the first ones time
  // the compiler, not the recorder.
  selfPerSpan = Infinity; open = true;
  for (let b = 0; b < 8; b++) { const n = 1000, t = clock(); for (let k = 0; k < n; k++) { enter(SELF); leave(); } selfPerSpan = Math.min(selfPerSpan, Math.max(0, clock() - t) / n); }
  own.fill(0); open = false; depth = 0; spans = 0;
  return api;
}

/** Long tasks and long animation frames, where the browser reports them (Chromium: 50 ms and up). Returns a stop function. */
export function watchLongTasks(recorder) {
  if (typeof PerformanceObserver !== "function") return () => {};
  const types = PerformanceObserver.supportedEntryTypes ?? [], type = ["long-animation-frame", "longtask"].find((t) => types.includes(t));
  if (!type) return () => {};
  const o = new PerformanceObserver((list) => { for (const e of list.getEntries()) { const s = e.scripts?.reduce((a, b) => (b.duration > a.duration ? b : a), e.scripts[0]); recorder.longTask(e.duration, e.startTime, s ? `${s.sourceFunctionName || s.invoker || ""} ${String(s.sourceURL ?? "").replace(/^.*\//, "")}`.trim() : ""); } });
  o.observe({ type });
  return () => o.disconnect();
}
