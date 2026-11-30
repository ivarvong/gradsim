// Real-user telemetry for gradsim: load timing, frame times, device facts, errors, session length, sent to POST /t
// (worker/index.js). No cookies, no storage, no ids beyond a random per-tab one held in memory. Nothing is sent under
// Do Not Track, Global Privacy Control or ?telemetry=off, nor from a loopback or file: origin (a local static server
// such as `python3 -m http.server`, and the gate's browser checks, has no /t: every beacon would be a console error).
// Loaded async; it touches the sim only through performance marks (sim:ready, sim:frame1, sim:world), the sim:fatal
// event and read-only window.sim calls.
(() => {
  const N = navigator, P = performance, W = window, D = document, q = new URLSearchParams(location.search);
  if (N.doNotTrack === "1" || W.doNotTrack === "1" || N.globalPrivacyControl || q.get("telemetry") === "off" || !W.JSON) return;
  if (location.protocol === "file:" || /^(localhost|127(\.\d{1,3}){3}|\[::1\])$/.test(location.hostname)) return;
  const sid = Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => (b % 36).toString(36)).join("");
  const empty = [...q.keys()].length === 0;
  const mode = empty ? "home" : (q.get("mode") === "orbit" || q.has("setup") || q.has("warp")) ? "orbit" : (q.get("mode") === "observe" || q.get("mode") === "observer" || ((q.has("place") || q.has("preset")) && q.get("mode") !== "flight")) ? "observe" : q.has("bench") ? "bench" : "flight";
  const common = { mode, craft: q.get("vehicle") === "sr71" ? "sr71" : "c172", region: (q.get("place") || q.get("preset") || "khpn").slice(0, 16), dev: "?", gpu: "" };
  const r1 = (x) => Math.round(x * 10) / 10, sim = () => W.sim, mark = (n) => P.getEntriesByName(n, "mark")[0]?.startTime ?? 0;
  const tryv = (f, d) => { try { return f(); } catch { return d; } };
  try { P.setResourceTimingBufferSize(2000); } catch {}
  function send(e) {
    if (!e.length) return;
    const body = JSON.stringify({ v: 1, s: sid, c: common, e });
    if (!(N.sendBeacon && tryv(() => N.sendBeacon("/t", body), false))) fetch("/t", { method: "POST", body, keepalive: true }).catch(() => {});
  }

  // Frame intervals from a passive animation-frame observer into a fixed histogram: 0.25 ms buckets to 100 ms, one
  // overflow bucket. Intervals of 250 ms or more (a hidden tab, a debugger) are dropped, as gfx/frametime.js does.
  const H = new Uint32Array(401);
  let fn = 0, fsum = 0, fmax = 0, o33 = 0, o50 = 0, lastT = 0, seq = 0, rafOn = false;
  function raf(t) {
    const d = t - lastT;
    if (lastT && d < 250) { H[d < 100 ? (d * 4) | 0 : 400]++; fn++; fsum += d; if (d > fmax) fmax = d; if (d > 33) o33++; if (d > 50) o50++; }
    lastT = t; requestAnimationFrame(raf);
  }
  const startRaf = () => { if (!rafOn) { rafOn = true; requestAnimationFrame(raf); } };
  function pct(p) {
    let k = Math.ceil(p * fn), c = 0;
    for (let i = 0; i < 401; i++) if ((c += H[i]) >= k) return i < 400 ? i / 4 + 0.125 : r1(fmax);
    return 0;
  }
  function perf() {
    if (!fn) return null;
    const m = P.memory, s = sim();
    const e = { t: "perf", frames: fn, p50: pct(0.5), p95: pct(0.95), p99: pct(0.99), over33: o33, over50: o50, fps: r1(fn * 1000 / fsum), max: r1(fmax),
      secs: r1(fsum / 1000), seq: ++seq, heap: m ? r1(m.usedJSHeapSize / 1e6) : 0, heapLimit: m ? r1(m.jsHeapSizeLimit / 1e6) : 0,
      tier: tryv(() => s.tier(), ""), view: tryv(() => s.camera().mode, "") };
    H.fill(0); fn = fsum = fmax = o33 = o50 = 0;
    return e;
  }

  // Load: navigation timing, the sim's marks, bytes and the cache state (sim.wasm: from cache, revalidated, or fetched).
  let loadSent = false;
  function load() {
    if (loadSent) return null;
    loadSent = true;
    const n = P.getEntriesByType("navigation")[0] || {}, res = P.getEntriesByType("resource");
    let bytes = n.transferSize || 0, hit = 0, reval = 0, cache = "";
    for (const r of res) {
      bytes += r.transferSize;
      if (!r.transferSize && r.decodedBodySize) hit++; else if (r.transferSize < r.encodedBodySize) reval++;
      if (/\/sim(\.[0-9a-f]{12})?\.wasm$/.test(r.name)) cache = !r.transferSize ? "warm" : r.transferSize < r.encodedBodySize ? "reval" : "cold";
    }
    return { t: "load", ttfb: r1(n.responseStart || 0), dcl: r1(n.domContentLoadedEventEnd || 0), loadev: r1(n.loadEventEnd || 0), frame1: r1(mark("sim:frame1")),
      ready: r1(mark("sim:ready")), world: r1(mark("sim:world")), navBytes: n.transferSize || 0, navBody: n.encodedBodySize || 0, bytes, reqs: res.length + 1,
      fromCache: hit, reval, cache, nav: n.type || "", tier: tryv(() => sim().tier(), "") };
  }

  // Device facts, once, from the page's own WebGL2 context (getContext returns the existing one; nothing is created).
  function env() {
    let gl = tryv(() => D.getElementById("scene").getContext("webgl2"), null);
    if (gl && gl.isContextLost()) gl = null;
    const mm = (x) => matchMedia(x).matches;
    let gpu = "", vendor = "";
    if (gl) {
      gpu = gl.getParameter(gl.RENDERER); vendor = gl.getParameter(gl.VENDOR);
      const x = /^WebKit/.test(gpu) && gl.getExtension("WEBGL_debug_renderer_info");
      if (x) { gpu = gl.getParameter(x.UNMASKED_RENDERER_WEBGL); vendor = gl.getParameter(x.UNMASKED_VENDOR_WEBGL); }
    }
    const g = (k) => (gl ? gl.getParameter(gl[k]) : 0), b = (v) => Math.round(v / 200) * 200;
    common.gpu = String(gpu || "").slice(0, 96);
    return { t: "env", gpuVendor: String(vendor || "").slice(0, 48), dpr: W.devicePixelRatio || 1, cores: N.hardwareConcurrency || 0,
      mem: N.deviceMemory || 0, maxTex: g("MAX_TEXTURE_SIZE"), maxRb: g("MAX_RENDERBUFFER_SIZE"), maxSamples: g("MAX_SAMPLES"), max3d: g("MAX_3D_TEXTURE_SIZE"),
      maxUnits: g("MAX_TEXTURE_IMAGE_UNITS"), floatRt: gl && (gl.getSupportedExtensions() || []).includes("EXT_color_buffer_float") ? 1 : 0, touch: N.maxTouchPoints || 0,
      vp: b(innerWidth) + "x" + b(innerHeight), motion: mm("(prefers-reduced-motion: reduce)") ? "reduce" : "no",
      input: (mm("(any-pointer: coarse)") ? "touch" : "") + (mm("(any-pointer: fine)") ? "mouse" : "") + (tryv(() => [...N.getGamepads()].some(Boolean), false) ? "pad" : "") };
  }

  // Errors: message and file:line:col (file name only), deduplicated, at most 8 per tab, sent a second after the first.
  let errs = [], nErr = 0, errTimer = 0;
  const seen = new Set();
  function err(kind, msg, src) {
    msg = String(msg || "").slice(0, 200); src = String(src || "").replace(/^.*\//, "").slice(0, 96);
    if (nErr >= 8 || seen.has(kind + msg + src)) return;
    seen.add(kind + msg + src);
    errs.push({ t: "error", kind, msg, src, n: ++nErr, at: r1(P.now() / 1000) });
    errTimer ||= setTimeout(() => { errTimer = 0; send(errs.splice(0)); }, 1000);
  }
  const at = (stack) => (/([^\/\s()]+:\d+:\d+)/.exec(String(stack || "")) || [])[1];
  addEventListener("error", (e) => { if (e instanceof ErrorEvent) err("error", e.message, e.filename && e.filename + ":" + e.lineno + ":" + e.colno); });
  addEventListener("unhandledrejection", (e) => err("rejection", e.reason?.message ?? e.reason, at(e.reason?.stack)));
  D.addEventListener("webglcontextlost", (e) => err("contextlost", e.target.id, ""), true);
  addEventListener("sim:fatal", (e) => { const x = e.detail, w = W.WebAssembly; err(w && (x instanceof w.CompileError || x instanceof w.LinkError || x instanceof w.RuntimeError) ? "wasm" : "fatal", x?.message ?? x, at(x?.stack)); });

  // Session: seconds visible, live (flying mode, not paused) and airborne (no ground contacts), sampled each second.
  let vis = 0, live = 0, flying = 0, tick = P.now();
  setInterval(() => {
    const now = P.now(), dt = Math.min(5, (now - tick) / 1000), s = sim();
    tick = now;
    if (D.hidden) return;
    vis += dt;
    if (s && tryv(() => s.mode() === "live" && !s.paused(), false)) { live += dt; if (tryv(() => s.core.get("contacts") === 0, false)) flying += dt; }
  }, 1000);

  let envSent = false;
  const onReady = () => {
    common.dev = tryv(() => sim().device(), "?");
    startRaf();
    if (!envSent) { envSent = true; setTimeout(() => send([tryv(env, { t: "env" })]), 0); }
  };
  tryv(() => new PerformanceObserver((l) => { for (const e of l.getEntries()) if (e.name === "sim:ready") onReady(); else if (e.name === "sim:world") tryv(() => send([load()].filter(Boolean))); }).observe({ type: "mark", buffered: true }));
  if (mode === "observe") addEventListener("load", () => setTimeout(onReady, 0));
  setTimeout(() => send([load()].filter(Boolean)), 60000);
  setInterval(() => { const e = perf(); if (e) send([e]); }, 30000);
  let gone = false;   // one flush per hide: pagehide and visibilitychange can both fire, in either order
  function bye(end) {
    if (gone) return;
    gone = true;
    tryv(() => send([load(), perf(), ...errs.splice(0), { t: "session", end, dur: r1(P.now() / 1000), visible: r1(vis), live: r1(live), flying: r1(flying) }].filter(Boolean)));
  }
  addEventListener("visibilitychange", () => { lastT = 0; if (D.visibilityState === "hidden") bye("hidden"); else gone = false; });
  addEventListener("pagehide", () => bye("pagehide"));
  addEventListener("pageshow", () => { gone = false; });
})();
