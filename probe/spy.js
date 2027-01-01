// Temporary: every pass a command buffer of its own, and how long each was waited for.
(() => {
  { const u = new URL(location.href); if (u.searchParams.has("run")) { sessionStorage.probeRun = u.searchParams.get("run"); u.searchParams.delete("run"); history.replaceState(null, "", u); } }
  const RUN = sessionStorage.probeRun, CUT = /cut/.test(RUN), at = () => +(performance.now() / 1000).toFixed(2), post = (k, d) => fetch("/report", { method: "POST", body: JSON.stringify({ k, at: at(), run: RUN, d }) }).catch(() => {});
  post("start", {}); const jobs = [], hand = []; let last = 0;
  const E = GPUDevice.prototype.createCommandEncoder, S = GPUQueue.prototype.submit, pipe = new WeakMap(), info = new WeakMap(), P = (o, k, f) => { const was = o.prototype[k]; if (was) o.prototype[k] = f(was); };
  for (const k of ["createRenderPipeline", "createComputePipeline"]) P(GPUDevice, k, (w) => function (d) { const r = w.call(this, d); pipe.set(r, d.label || "?"); return r; });
  for (const k of ["createRenderPipelineAsync", "createComputePipelineAsync"]) P(GPUDevice, k, (w) => async function (d) { const r = await w.call(this, d); pipe.set(r, d.label || "?"); return r; });
  for (const c of [GPURenderPassEncoder, GPUComputePassEncoder]) P(c, "setPipeline", (w) => function (p) { const o = info.get(this), x = pipe.get(p); if (o && x && !o.p.includes(x)) o.p.push(x); return w.call(this, p); });
  GPUDevice.prototype.createCommandEncoder = function (d) {
    const dev = this, list = []; let cur = E.call(dev, d), me = { l: "copy", p: [] };
    const cut = () => { list.push([cur.finish(), me]); cur = E.call(dev, d); };
    const enc = { label: d?.label ?? "", finish() { cut(); const r = { list }; return r; } };
    for (const k of ["beginRenderPass", "beginComputePass"]) enc[k] = (x) => { if (me.used && CUT) cut(); me = CUT || !me.used ? { l: x?.label ?? d?.label ?? "", p: [], used: true } : me; const p = cur[k](x); info.set(p, me); return p; };
    for (const k of ["copyBufferToBuffer", "copyBufferToTexture", "copyTextureToBuffer", "copyTextureToTexture", "clearBuffer", "resolveQuerySet", "pushDebugGroup", "popDebugGroup", "insertDebugMarker"]) enc[k] = (...a) => cur[k](...a);
    return enc;
  };
  GPUQueue.prototype.submit = function (buffers) {
    for (const b of buffers) for (const [real, me] of b.list ?? [[b, { l: "?", p: [] }]]) {
      const t = performance.now(), j = { me, t }; S.call(this, [real]); hand.push(j);
      this.onSubmittedWorkDone().then(() => { const n = performance.now(); jobs.push([n - Math.max(last, t), t, n, me]); last = n; hand.splice(hand.indexOf(j), 1); });
    }
  };
  // Where the browser's graphics process is: an error scope is answered in the order of the calls, as soon as the process gets there.
  const marks = []; let on = false, lastP = "";
  let dev0 = null; const mark = (l) => { if (!on || !dev0 || marks.length > 9000) return; const m = [l, performance.now(), 0]; marks.push(m); push.call(dev0, "internal"); pop.call(dev0).then(() => { m[2] = performance.now(); }); };
  const push = GPUDevice.prototype.pushErrorScope, pop = GPUDevice.prototype.popErrorScope;
  for (const c of [GPURenderPassEncoder, GPUComputePassEncoder]) {
    P(c, "setPipeline", (w) => function (p) { const r = w.call(this, p); lastP = pipe.get(p) ?? "?"; if (lastP === "cloud places") on = true; if (lastP === "cloud places" && on && !window.saidStall) { window.saidStall = true; post("stall", ""); } mark("set " + lastP); return r; });
    for (const k of ["draw", "drawIndexed", "drawIndirect", "drawIndexedIndirect", "dispatchWorkgroups", "dispatchWorkgroupsIndirect", "executeBundles", "end"]) P(c, k, (w) => function (...a) { const r = w.apply(this, a); mark(k + " " + lastP); return r; });
  }
  P(GPUCommandEncoder, "finish", (w) => function (...a) { const r = w.apply(this, a); mark("finish after " + lastP); return r; });
  for (const k of ["createRenderPipeline", "createComputePipeline", "createRenderPipelineAsync", "createComputePipelineAsync", "createShaderModule", "createTexture", "createBuffer", "createBindGroup", "createQuerySet"]) P(GPUDevice, k, (w) => function (d) { const r = w.call(this, d); mark(k + " " + (d?.label ?? "")); return r; });
  for (const k of ["submit", "writeTexture", "copyExternalImageToTexture"]) P(GPUQueue, k, (w) => function (...a) { const r = w.apply(this, a); mark(k + " after " + lastP); return r; });
  const names = new WeakMap(); for (const k of ["createBuffer", "createTexture", "createBindGroup"]) P(GPUDevice, k, (w) => function (d) { const r = w.call(this, d); names.set(r, (d?.label ?? "") + " " + (d?.size ?? "")); return r; });
  P(GPUQueue, "writeBuffer", (w) => function (b, at, x, ...a) { const r = w.call(this, b, at, x, ...a); mark("writeBuffer " + (names.get(b) ?? "") + " at " + at + " of " + x.byteLength); return r; });
  for (const k of ["beginRenderPass", "beginComputePass", "copyTextureToTexture", "copyBufferToBuffer", "copyBufferToTexture", "resolveQuerySet", "clearBuffer"]) P(GPUCommandEncoder, k, (w) => function (d, ...a) { const r = w.call(this, d, ...a); mark(k + " " + (d?.label ?? "") + " after " + lastP); return r; });
  for (const c of [GPURenderPassEncoder, GPUComputePassEncoder]) P(c, "setBindGroup", (w) => function (...a) { const r = w.apply(this, a); mark("setBindGroup " + a[0] + " for " + lastP); return r; });
  P(GPUTexture, "createView", (w) => function (d) { const r = w.call(this, d); mark("createView " + (names.get(this) ?? "")); return r; });
  P(GPUBuffer, "mapAsync", (w) => function (...a) { const r = w.apply(this, a); mark("mapAsync " + (names.get(this) ?? "")); return r; });
  for (const c of [GPUBuffer, GPUTexture]) P(c, "destroy", (w) => function () { mark("before destroy " + (names.get(this) ?? "")); const r = w.call(this); mark("destroy " + (names.get(this) ?? "")); return r; });
  for (const k of ["createBindGroupLayout", "createPipelineLayout", "createSampler"]) P(GPUDevice, k, (w) => function (d) { const r = w.call(this, d); mark(k); return r; });
  P(GPUCanvasContext, "getCurrentTexture", (w) => function () { mark("before getCurrentTexture"); const r = w.call(this); mark("getCurrentTexture"); return r; });
  P(GPUCanvasContext, "configure", (w) => function (d) { mark("before configure"); const r = w.call(this, d); mark("configure"); return r; });
  setInterval(() => mark("beat"), 20); { const raf = window.requestAnimationFrame; window.requestAnimationFrame = (f) => raf.call(window, (t) => { mark("frame begins"); f(t); mark("frame ends"); }); }
  // What the page itself does for long: calls that don't return for 40 ms, and frame callbacks.
  const slow = [], timed = (l, f) => function (...a) { const t = performance.now(); try { return new.target ? Reflect.construct(f, a, new.target === f ? f : new.target) : f.apply(this, a); } finally { const d = performance.now() - t; if (d > 40) slow.push(`${d.toFixed(0)}ms @${(t / 1000).toFixed(2)} ${l}`); } };
  JSON.parse = timed("JSON.parse", JSON.parse); for (const [o, ks] of [[CanvasRenderingContext2D.prototype, ["getImageData", "putImageData", "drawImage", "fillText", "fill", "stroke"]], [OffscreenCanvasRenderingContext2D.prototype, ["getImageData", "putImageData", "drawImage", "fillText"]], [GPUCanvasContext.prototype, ["getCurrentTexture", "configure"]], [GPUQueue.prototype, ["copyExternalImageToTexture", "submit", "writeBuffer", "writeTexture"]], [GPUBuffer.prototype, ["getMappedRange", "unmap"]], [TextDecoder.prototype, ["decode"]], [Element.prototype, ["getBoundingClientRect", "setAttribute", "append"]], [Worker.prototype, ["postMessage"]], [Array.prototype, ["sort"]], [GPUDevice.prototype, ["createBuffer", "createTexture", "createBindGroup", "createShaderModule"]], [window, ["structuredClone", "getComputedStyle"]]]) for (const k of ks) if (o[k]) o[k] = timed(k, o[k]);
  { const raf = window.requestAnimationFrame; window.requestAnimationFrame = (f) => raf.call(window, (t) => { timed("frame " + String(f).slice(0, 80).replace(/\s+/g, " "), f).call(window, t); const at = performance.now(); setTimeout(() => { const d = performance.now() - at; if (d > 60) slow.push(`${d.toFixed(0)}ms @${(at / 1000).toFixed(2)} from a frame's end to the next timer`); }, 0); Promise.resolve().then(() => { const d = performance.now() - at; if (d > 40) slow.push(`${d.toFixed(0)}ms @${(at / 1000).toFixed(2)} promises after a frame`); }); const c = new MessageChannel(); c.port1.onmessage = () => { const d = performance.now() - at; if (d > 60) slow.push(`${d.toFixed(0)}ms @${(at / 1000).toFixed(2)} from a frame's end to the next message`); }; c.port2.postMessage(0); }); }
  { const st = window.setTimeout; window.setTimeout = (f, ms, ...a) => st.call(window, typeof f === "function" ? timed("timer " + String(f).slice(0, 80).replace(/\s+/g, " "), f) : f, ms, ...a); }
  { const then = Promise.prototype.then; Promise.prototype.then = function (a, b) { return then.call(this, typeof a === "function" ? timed("then " + String(a).slice(0, 90).replace(/\s+/g, " "), a) : a, b); }; }
  const gaps = () => { const o = []; let was = 0; for (const [l, t, e] of marks) { const from = Math.max(was, t); if (!e) { o.push(`never ${l}`); break; } if (e - from > 25) o.push((marks[marks.findIndex((q) => q[1] === t && q[0] === l) - 1]?.[0] ?? '') + ' THEN ' + `${(e - from).toFixed(0)}ms @${(e / 1000).toFixed(2)} (sent ${(t / 1000).toFixed(2)}) ${l}`); was = Math.max(was, e); } return o.slice(0, 120); };
  const name = (m) => m.l + " [" + m.p.slice(0, 9).join(", ") + "]";
  // What was handed over from a second before the first frame until five after it: when, when done, and what.
  const first = () => { const all = [...jobs.map((j) => [j[1], j[2], name(j[3])]), ...hand.map((j) => [j.t, 0, name(j.me)])].sort((a, b) => a[0] - b[0]), k = all.findIndex((j) => /^frame/.test(j[2])), t0 = all[k]?.[0] ?? 0;
    return all.filter((j) => j[0] > t0 - 1500 && j[0] < t0 + 5000).slice(0, 70).map((j) => `${(j[0] - t0).toFixed(0)}>${j[1] ? (j[1] - t0).toFixed(0) : "-"} ${j[2].slice(0, 70)}`); };
  const flush = (why) => { post(why, { frame1: performance.getEntriesByName("sim:frame1")[0]?.startTime, n: jobs.length, top: jobs.slice().sort((a, b) => b[0] - a[0]).slice(0, 30).map((j) => `${j[0].toFixed(0)}ms ${(j[1] / 1000).toFixed(2)}>${(j[2] / 1000).toFixed(2)} ${name(j[3])}`) }); };
  const rd = GPUAdapter.prototype.requestDevice; GPUAdapter.prototype.requestDevice = async function (d) { const dev = await rd.call(this, d); dev0 = dev;
    dev.lost.then((i) => { post("lost", { first: [], marks: marks.length, slow: slow.slice(-60), quiet: marks.map((m, i) => [i ? m[1] - marks[i - 1][1] : 0, i]).sort((a, b) => b[0] - a[0]).slice(0, 8).map(([d, i]) => `${d.toFixed(0)}ms from ${marks[i - 1]?.[0]} @${((marks[i - 1]?.[1] ?? 0) / 1000).toFixed(2)} to ${marks[i][0]} | after: ${marks.slice(i + 1, i + 4).map((m) => m[0]).join(', ')}`), gaps: gaps(), why: i.reason + " " + i.message, lastDone: jobs.slice(-6).map((j) => `${j[0].toFixed(0)}ms >${(j[2] / 1000).toFixed(2)} ${name(j[3])}`), hand: hand.slice(0, 6).map((j) => `${(j.t / 1000).toFixed(2)} ${name(j.me)}`) }); setTimeout(() => post("done", ""), 300); }); return dev; };
  const w = setInterval(() => { if (performance.getEntriesByName("sim:frame1").length) { clearInterval(w); setTimeout(() => { post("lived", { done: jobs.length, hand: hand.length, first: [], marks: marks.length, slow: slow.slice(-60), quiet: marks.map((m, i) => [i ? m[1] - marks[i - 1][1] : 0, i]).sort((a, b) => b[0] - a[0]).slice(0, 8).map(([d, i]) => `${d.toFixed(0)}ms from ${marks[i - 1]?.[0]} @${((marks[i - 1]?.[1] ?? 0) / 1000).toFixed(2)} to ${marks[i][0]} | after: ${marks.slice(i + 1, i + 4).map((m) => m[0]).join(', ')}`), gaps: gaps() }); post("done", ""); }, 9000); } }, 200);
})();
