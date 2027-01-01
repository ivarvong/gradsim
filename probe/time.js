(() => {
  const SETS = 4, N = 4096, names = [], P = (o, k, f) => { const was = o.prototype[k]; if (was) o.prototype[k] = f(was); };
  let sets = null, n = 0, dev = null; const pipe = new WeakMap(), of = new WeakMap();
  const rd = GPUAdapter.prototype.requestDevice;
  GPUAdapter.prototype.requestDevice = async function (d) { dev = await rd.call(this, d); sets = dev.features.has("timestamp-query") ? Array.from({ length: SETS }, () => dev.createQuerySet({ type: "timestamp", count: N })) : []; window.__ts = sets.length; dev.lost.then((i) => { window.__lost = i.reason + " " + i.message; }); return dev; };
  for (const k of ["createRenderPipeline", "createComputePipeline"]) P(GPUDevice, k, (w) => function (d) { const r = w.call(this, d); pipe.set(r, d.label || "?"); return r; });
  for (const k of ["createRenderPipelineAsync", "createComputePipelineAsync"]) P(GPUDevice, k, (w) => async function (d) { const r = await w.call(this, d); pipe.set(r, d.label || "?"); return r; });
  for (const k of ["beginRenderPass", "beginComputePass"]) P(GPUCommandEncoder, k, (w) => function (d = {}) {
    const i = n; if (!sets?.length || i >= SETS * N / 2) return w.call(this, d); n++;
    const q = i * 2, p = w.call(this, { ...d, timestampWrites: { querySet: sets[q / N | 0], beginningOfPassWriteIndex: q % N, endOfPassWriteIndex: q % N + 1 } });
    names[i] = { l: d.label ?? "", at: Math.round(performance.now()), p: [] }; of.set(p, names[i]); return p; });
  for (const c of [GPURenderPassEncoder, GPUComputePassEncoder]) P(c, "setPipeline", (w) => function (p) { const o = of.get(this), x = pipe.get(p); if (o && x && !o.p.includes(x)) o.p.push(x); return w.call(this, p); });
  window.__times = async () => {
    const out = [];
    for (let s = 0; s * N < n * 2; s++) {
      const a = dev.createBuffer({ size: N * 8, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC }), b = dev.createBuffer({ size: N * 8, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ }), e = dev.createCommandEncoder();
      e.resolveQuerySet(sets[s], 0, N, a, 0); e.copyBufferToBuffer(a, 0, b, 0, N * 8); dev.queue.submit([e.finish()]); await b.mapAsync(1); const t = new BigInt64Array(b.getMappedRange());
      for (let i = s * N / 2; i < Math.min(n, (s + 1) * N / 2); i++) { const q = (i * 2) % N, ms = Number(t[q + 1] - t[q]) / 1e6; out.push([ms, names[i].at, (names[i].l + " [" + names[i].p.slice(0, 4).join(", ") + "]")]); }
    }
    return { n, first: performance.getEntriesByName("sim:frame1")[0]?.startTime, out: out.filter((x) => x[0] > 8 && x[0] < 60000).sort((a, b) => b[0] - a[0]).slice(0, 45).map((x) => `${x[0].toFixed(0)}ms @${x[1]} ${x[2]}`) };
  };
})();
