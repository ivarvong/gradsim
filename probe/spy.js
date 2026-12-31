// Runs before the page's own scripts: keeps what WebKit says, and sends it with pictures to the server that served it.
(() => {
  const RUN = new URLSearchParams(location.search).get("run") ?? sessionStorage.probeRun; sessionStorage.probeRun = RUN;
  { const u = new URL(location.href); if (u.searchParams.has("run")) { u.searchParams.delete("run"); history.replaceState(null, "", u.search.replace(/%3A/g, ":") || "/"); } }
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
    const dev = await rd.call(this, d); S.devices.push(dev); dev.lost.then((i) => post("lost", i.reason + ": " + i.message)); return dev;
  };
  const ct = GPUDevice.prototype.createTexture; GPUDevice.prototype.createTexture = function (d) {
    const t = ct.call(this, /^(transmittance|multiscatter|skyview|env|irradiance)$/.test(d.label ?? "") ? { ...d, usage: d.usage | GPUTextureUsage.COPY_SRC } : d); S.textures.push([d.label, t]); return t; };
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
    const x = c.getContext("2d"); try { x.drawImage(s, 0, 0, c.width, c.height); } catch (e) { return done(String(e)); }
    const d = x.getImageData(0, 0, c.width, c.height).data; let lit = 0, sum = 0; for (let i = 0; i < d.length; i += 4) { const v = 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2]; sum += v; if (v > 48) lit++; }
    done({ size: s.width + "x" + s.height, lit: (400 * lit / d.length).toFixed(0) + "%", mean: (sum * 4 / d.length).toFixed(0), jpg: c.toDataURL("image/jpeg", 0.6).slice(23) });
  }));
  let n = 0; const look = async () => {
    n++; const o = { marks: performance.getEntriesByType("mark").map((m) => m.name.replace("sim:", "") + " " + (m.startTime / 1000).toFixed(1)).slice(-9).join(", ") };
    try { const h = window.sim?.inspect?.("hero"); if (h) { o.fit = h.fit; o.mb = Math.round(Object.values(h.bytes ?? {}).reduce((a, b) => a + b, 0) / 1e6); o.errors = (h.errors ?? []).slice(0, 3).map((e) => String(e).slice(0, 500)); o.nErrors = h.errors?.length; o.exposure = h.exposure; o.meter = h.meter; } } catch (e) { o.inspect = String(e); }
    o.shown = window.sim?.shown?.() ?? window.sim?.shown; o.says = document.body?.innerText?.replace(/\s+/g, " ").slice(0, 160);
    if (S.devices.length && performance.getEntriesByName("sim:frame1").length) {
      o.tables = {}; for (const l of ["transmittance", "multiscatter", "skyview", "env", "irradiance"]) o.tables[l] = await Promise.race([S.read(l).catch((e) => String(e)), new Promise((r) => setTimeout(r, 4000, "no answer"))]);
      o.picture = await Promise.race([picture(), new Promise((r) => setTimeout(r, 4000, "no frame"))]);
    }
    await post("look", o); if (n < 9) setTimeout(look, 6000); else post("done", "");
    if (document.getElementById("unsupported")?.innerText && !S.devices.length) { n = 9; post("done", "turned away"); }
  };
  setTimeout(look, 6000);
})();
