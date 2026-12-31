// Runs before the page's own scripts: keeps what WebKit says, and sends it with pictures to the server that served it.
(() => {
  const RUN = new URLSearchParams(location.search).get("run") ?? sessionStorage.probeRun; sessionStorage.probeRun = RUN;
  { const u = new URL(location.href); if (u.searchParams.has("run")) { const d = Number(u.searchParams.get("dpr")); if (d) Object.defineProperty(window, "devicePixelRatio", { get: () => d }); u.searchParams.delete("dpr"); window.__ballast = Number(u.searchParams.get("ballast")) || Number(sessionStorage.ballast) || 0; sessionStorage.ballast = window.__ballast; u.searchParams.delete("ballast"); window.__skip = u.searchParams.get("skip") ?? sessionStorage.skip ?? ""; sessionStorage.skip = window.__skip; u.searchParams.delete("skip"); u.searchParams.delete("run"); history.replaceState(null, "", u.search.replace(/%3A/g, ":") || "/"); } }
  const L = [], T0 = performance.now(), at = () => ((performance.now() - T0) / 1000).toFixed(1), post = (k, d) => fetch("/report", { method: "POST", body: JSON.stringify({ k, at: at(), run: RUN, d }) }).catch(() => {});
  const S = window.__spy = { textures: [], pipes: [], devices: [] };
  for (const n of ["error", "warn"]) { const o = console[n].bind(console); console[n] = (...a) => { o(...a); post("console." + n, a.map(String).join(" ").slice(0, 900)); }; }
  addEventListener("error", (e) => post("uncaught", String(e.message) + " " + e.filename + ":" + e.lineno));
  addEventListener("unhandledrejection", (e) => post("rejection", String(e.reason?.stack ?? e.reason).slice(0, 600)));
  for (const n of ["sim:gpulost", "sim:gpudropped", "sim:fatal"]) addEventListener(n, (e) => post(n, String(e.detail?.stack ?? e.detail)));
  post("start", { ua: navigator.userAgent, gpu: !!navigator.gpu, secure: isSecureContext, vw: innerWidth, vh: innerHeight, dpr: devicePixelRatio });
  if (!navigator.gpu) return;
  const rd = GPUAdapter.prototype.requestDevice;
  GPUAdapter.prototype.requestDevice = async function (d) {
    const lim = {}; for (const k of ["maxTextureDimension2D", "maxBufferSize", "maxStorageBufferBindingSize", "maxSampledTexturesPerShaderStage", "maxTextureArrayLayers", "maxColorAttachmentBytesPerSample", "maxStorageTexturesPerShaderStage", "maxInterStageShaderVariables"]) lim[k] = this.limits[k];
    post("adapter", { info: { v: this.info?.vendor, a: this.info?.architecture, d: this.info?.description }, features: [...this.features].join(" "), lim });
    const dev = await rd.call(this, d); dev.addEventListener("uncapturederror", (e) => post("GPU error", e.error.constructor.name + ": " + e.error.message.slice(0, 500))); S.devices.push(dev); if (window.__ballast) {   // memory taken away from the page: textures written once, so that they are really there
      S.kept = []; const e = dev.createCommandEncoder(); for (let mb = 0; mb < window.__ballast; mb += 33.6) { const t = dev.createTexture({ label: "ballast", format: "rgba16float", size: [2048, 2048], usage: 16 | 4 }); S.kept.push(t); e.beginRenderPass({ colorAttachments: [{ view: t.createView(), loadOp: "clear", clearValue: [0.1, 0.2, 0.3, 1], storeOp: "store" }] }).end(); } dev.queue.submit([e.finish()]); post("ballast", S.kept.length * 33.6); }
    dev.lost.then((i) => post("lost", i.reason + ": " + i.message)); return dev;
  };
  const ct = GPUDevice.prototype.createTexture; GPUDevice.prototype.createTexture = function (d) {
    const t = ct.call(this, /^(transmittance|multiscatter|skyview|env|irradiance)$/.test(d.label ?? "") ? { ...d, usage: d.usage | GPUTextureUsage.COPY_SRC } : d); S.textures.push([d.label, t]); return t; };
  // Every submission: what is in it (its pipelines' names), bytes handed over since the one before, and how long the chip took over it.
  const names = new WeakMap(), inside = new WeakMap(), P = (o, k, f) => { const was = o.prototype[k]; if (was) o.prototype[k] = f(was); };
  for (const k of ["createRenderPipeline", "createComputePipeline"]) P(GPUDevice, k, (w) => function (d) { const r = w.call(this, d); names.set(r, d.label || "?"); return r; });
  for (const k of ["createRenderPipelineAsync", "createComputePipelineAsync"]) P(GPUDevice, k, (w) => async function (d) { const r = await w.call(this, d); names.set(r, d.label || "?"); return r; });
  P(GPUDevice, "createCommandEncoder", (w) => function (d) { const e = w.call(this, d); inside.set(e, [d?.label ?? "-"]); return e; });
  for (const k of ["beginRenderPass", "beginComputePass"]) P(GPUCommandEncoder, k, (w) => function (d) { const p = w.call(this, d); inside.set(p, inside.get(this)); return p; });
  for (const c of [GPURenderPassEncoder, GPUComputePassEncoder]) P(c, "setPipeline", (w) => function (p) { const l = inside.get(this), n = names.get(p) ?? "?"; if (l && !l.includes(n)) l.push(n); return w.call(this, p); });
  P(GPUCommandEncoder, "finish", (w) => function (d) { const b = w.call(this, d); inside.set(b, inside.get(this)); return b; });
  // Leave out what is drawn or worked out by pipelines whose name matches (to find which one it is).
  const SK = window.__skip ? new RegExp(window.__skip) : null;
  if (SK) { const cur = new WeakMap();
    for (const c of [GPURenderPassEncoder, GPUComputePassEncoder]) P(c, "setPipeline", (w) => function (p) { cur.set(this, SK.test(names.get(p) ?? "?")); return w.call(this, p); });
    for (const k of ["draw", "drawIndexed", "drawIndirect", "drawIndexedIndirect"]) P(GPURenderPassEncoder, k, (w) => function (...a) { if (!cur.get(this)) return w.apply(this, a); });
    for (const k of ["dispatchWorkgroups", "dispatchWorkgroupsIndirect"]) P(GPUComputePassEncoder, k, (w) => function (...a) { if (!cur.get(this)) return w.apply(this, a); }); }
  let up = 0, last = 0, flying = 0; S.jobs = []; S.up = 0;
  const size = (v) => v.byteLength ?? 0;
  P(GPUQueue, "writeTexture", (w) => function (t, v, l, e) { up += size(v); return w.call(this, t, v, l, e); });
  P(GPUQueue, "writeBuffer", (w) => function (b, o, v, a, n) { up += n !== undefined ? n * (v.BYTES_PER_ELEMENT ?? 1) : size(v); return w.apply(this, arguments); });
  P(GPUQueue, "copyExternalImageToTexture", (w) => function (a, b, c) { const [x, y] = c.length ? c : [c.width, c.height]; up += x * (y ?? 1) * 4; return w.call(this, a, b, c); });
  P(GPUQueue, "submit", (w) => function (l) {
    const t = performance.now(), mb = up / 1e6; up = 0; S.up += mb; flying++; const what = [...l].flatMap((b) => inside.get(b) ?? ["?"]); w.call(this, l); const cpu = performance.now() - t;
    this.onSubmittedWorkDone().then(() => { flying--; const n = performance.now(), ms = n - Math.max(last, t); last = n; if (ms > 60 || mb > 20 || cpu > 60) S.jobs.push(`${(t / 1000).toFixed(2)}s ${ms.toFixed(0)}ms cpu${cpu.toFixed(0)} up${mb.toFixed(0)} q${flying}: ${what.length > 7 ? what.slice(0, 6).join(",") + ",+" + (what.length - 6) : what.join(",")}`); }, () => {});
  });
  const half = (h) => { const s = h & 0x8000 ? -1 : 1, e = (h >> 10) & 31, f = h & 1023; return e === 31 ? (f ? NaN : s * Infinity) : e ? s * 2 ** (e - 15) * (1 + f / 1024) : s * 2 ** -14 * (f / 1024); };
  S.read = async (label) => {
    const t = S.textures.findLast(([l]) => l === label)?.[1], dev = S.devices.at(-1); if (!t) return "none";
    const row = Math.ceil(t.width * 8 / 256) * 256, b = dev.createBuffer({ size: row * t.height, usage: 9 }), e = dev.createCommandEncoder({ label: "frame" });
    e.copyTextureToBuffer({ texture: t }, { buffer: b, bytesPerRow: row }, [t.width, t.height]); dev.queue.submit([e.finish()]); await b.mapAsync(1);
    const u = new Uint16Array(b.getMappedRange().slice(0)); b.destroy(); let nan = 0, inf = 0, zero = 0, n = 0, max = -Infinity, sum = 0;
    for (let y = 0; y < t.height; y++) for (let x = 0; x < t.width; x++) for (let c = 0; c < 3; c++) { const v = half(u[y * row / 2 + x * 4 + c]); n++; if (v !== v) nan++; else if (!isFinite(v)) inf++; else { if (!v) zero++; if (v > max) max = v; sum += v; } }
    return `${t.width}x${t.height} nan ${nan} inf ${inf} zero ${zero} of ${n} max ${max.toPrecision(4)} mean ${(sum / n).toPrecision(4)}`;
  };
  const picture = () => new Promise((done) => requestAnimationFrame(() => {
    const s = document.getElementById("scene"), c = document.createElement("canvas"), k = 150 / Math.max(s.width, s.height); c.width = Math.max(1, s.width * k); c.height = Math.max(1, s.height * k);
    const x = c.getContext("2d", { willReadFrequently: true }); try { x.drawImage(s, 0, 0, c.width, c.height); } catch (e) { return done(`${e} ${s.width}x${s.height} to ${c.width}x${c.height}`); }
    const d = x.getImageData(0, 0, c.width, c.height).data; let lit = 0, sum = 0; for (let i = 0; i < d.length; i += 4) { const v = 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2]; sum += v; if (v > 48) lit++; }
    done({ size: s.width + "x" + s.height, lit: (400 * lit / d.length).toFixed(0) + "%", mean: (sum * 4 / d.length).toFixed(0), jpg: c.toDataURL("image/jpeg", 0.6).slice(23) });
  }));
  // The first pictures, as they come.
  const early = setInterval(async () => { if (!performance.getEntriesByName("sim:frame1").length) return; clearInterval(early); for (const w of [0, 300, 700, 1000, 2000]) { await new Promise((r) => setTimeout(r, w)); post("early", await picture()); } }, 20);
  S.flush = () => { if (S.jobs.length) post("jobs", S.jobs.splice(0)); post("uploaded MB", Math.round(S.up)); };
  addEventListener("sim:gpulost", S.flush);
  let n = 0; const look = async () => {
    n++; const o = { marks: performance.getEntriesByType("mark").map((m) => m.name.replace("sim:", "") + " " + (m.startTime / 1000).toFixed(1)).slice(-9).join(", ") };
    try { const h = window.sim?.inspect?.("hero"); if (h) { o.fit = h.fit; o.mb = Math.round(Object.values(h.bytes ?? {}).reduce((a, b) => a + b, 0) / 1e6); o.errors = (h.errors ?? []).slice(0, 3).map((e) => String(e).slice(0, 500)); o.nErrors = h.errors?.length; o.exposure = h.exposure; o.meter = h.meter; } } catch (e) { o.inspect = String(e); }
    o.shown = window.sim?.shown?.() ?? window.sim?.shown; o.says = document.body?.innerText?.replace(/\s+/g, " ").slice(0, 160);
    if (S.devices.length && performance.getEntriesByName("sim:frame1").length) {
      o.tables = {}; for (const l of ["transmittance", "multiscatter", "skyview", "env", "irradiance"]) o.tables[l] = await Promise.race([S.read(l).catch((e) => String(e)), new Promise((r) => setTimeout(r, 4000, "no answer"))]);
      o.picture = await Promise.race([picture(), new Promise((r) => setTimeout(r, 4000, "no frame"))]);
    }
    await post("look", o); S.flush(); if (n < 7 && !document.querySelector('nothing') && !performance.getEntriesByName('sim:ready').length || n < 4) setTimeout(look, 6000); else post("done", "");
    if (document.getElementById("unsupported")?.innerText && !S.devices.length) { n = 9; post("done", "turned away"); }
  };
  setTimeout(look, 6000);
})();
