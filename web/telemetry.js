// Real-user telemetry for gradsim: load timing, frame times, device facts, errors, session length, sent to POST /t
// (worker/telemetry.js). On by default and said so, except where it starts off until the visitor turns it on (Europe, or a
// country nobody can tell: worker/usage-region.js decides, and GET /t says, before anything is sent): web/usage.js draws the notice and the switch, web/privacy.html lists every
// field below (test/telemetry.test.mjs holds the two together). No cookies and no ids beyond a random per-tab one held in
// memory; the one thing kept in the browser is the visitor's own choice, on or off. Nothing is sent, and nothing is
// measured, when the visitor switched it off (here or in another tab, at once), under Do Not Track, Global Privacy Control
// or ?telemetry=off, nor from a loopback or file: origin (a local static server such as `python3 -m http.server`, and the
// gate's browser checks, has no /t: every beacon would be a console error).
// Loaded async; it touches the sim only through performance marks (sim:ready, sim:frame1, sim:world), the sim:fatal
// event and read-only window.sim calls.
(() => {
  const N = navigator, P = performance, W = window, D = document, q = new URLSearchParams(location.search);
  const KEY = "gradsim.telemetry.v1";
  // Why it cannot be on here, whatever the visitor chose: null, "browser", "address" or "local".
  const blocked = N.doNotTrack === "1" || W.doNotTrack === "1" || N.globalPrivacyControl ? "browser" : q.get("telemetry") === "off" ? "address"
    : location.protocol === "file:" || /^(localhost|127(\.\d{1,3}){3}|\[::1\])$/.test(location.hostname) ? "local" : null;
  // The choice lasts in localStorage. A browser may refuse it: then it holds for this page (`page`), and state() says so.
  let page = null, kept = true;
  const choice = () => { let c = page; try { c = localStorage.getItem(KEY) ?? page; } catch {} return c === "on" || c === "off" ? c : null; };
  // Without a choice it is what the server says for the visitor's country: "on", "europe" or "unknown"; null: not said yet.
  let region = null, asking = false;
  const on = () => !blocked && (choice() ?? (region === "on" ? "on" : "off")) === "on";
  const pending = () => !blocked && !choice() && !region;
  function ask(again = 1) {
    const fail = () => { if (again) setTimeout(() => ask(0), 3000); else { region = "unknown"; apply(); } };
    fetch("/t", { cache: "no-store", signal: AbortSignal.timeout?.(8000) }).then((r) => (r.ok ? r.json() : null))
      .then((a) => { if (a && "off" in a) { region = a.off === null ? "on" : a.off === "europe" ? "europe" : "unknown"; apply(); } else fail(); }, fail);
  }
  let start = null, running = false, stop = () => {}, never = () => {};
  const state = () => ({ on: on(), why: blocked ?? (on() ? null : choice() ? "choice" : region ?? "pending"), kept });
  function apply() {
    if (on()) { if (!running && start) { running = true; start(); } } else if (running) { running = false; stop(); } else if (!pending()) never();
    if (pending() && !asking) { asking = true; ask(); }
    dispatchEvent(new CustomEvent("gradsim:usage", { detail: state() }));
  }
  /** The switch (web/usage.js): state() is { on, why, kept }; set(true or false) keeps the choice and acts on it now. */
  W.gradsimUsage = { state, set(want) {
    page = want ? "on" : "off";
    try { localStorage.setItem(KEY, page); kept = localStorage.getItem(KEY) === page; } catch { kept = false; }
    apply();
    return state();
  } };
  addEventListener("storage", (e) => { if (e.key === KEY || e.key === null) { if (e.newValue) page = e.newValue; else if (page === "on") page = null; apply(); } });
  if (blocked) return apply();
  const sid = Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => (b % 36).toString(36)).join("");
  const empty = [...q.keys()].length === 0;
  const mode = empty ? "home" : (q.get("mode") === "orbit" || q.has("setup") || q.has("warp")) ? "orbit" : (q.get("mode") === "observe" || q.get("mode") === "observer" || ((q.has("place") || q.has("preset")) && q.get("mode") !== "flight")) ? "observe" : q.has("bench") ? "bench" : "flight";
  const common = { mode, craft: q.get("vehicle") === "sr71" ? "sr71" : "c172", region: (q.get("place") || q.get("preset") || "khpn").slice(0, 16), dev: "?", gpu: "" };
  const r1 = (x) => Math.round(x * 10) / 10, sim = () => W.sim, mark = (n) => P.getEntriesByName(n, "mark")[0]?.startTime ?? 0;
  const tryv = (f, d) => { try { return f(); } catch { return d; } };
  try { P.setResourceTimingBufferSize(2000); } catch {}
  // The choice is read again at every send: one made in another tab holds even if its event never reached this one.
  function send(e) {
    if (!e.length || !running) return;
    if (!on()) return apply();
    const body = JSON.stringify({ v: 1, s: sid, o: choice() === "on" ? 1 : undefined, c: common, e });   // o: the visitor switched it on
    if (!(N.sendBeacon && tryv(() => N.sendBeacon("/t", body), false))) fetch("/t", { method: "POST", body, keepalive: true }).catch(() => {});
  }

  // Frame intervals from a passive animation-frame observer into a fixed histogram: 0.25 ms buckets to 100 ms, one
  // overflow bucket. Intervals of 250 ms or more (a stall, a debugger) stay out of the histogram, as in gfx/frametime.js,
  // and are counted beside it: they are the worst ones. One over 5 s is a tab that was put away, and is dropped.
  const H = new Uint32Array(401);
  let fn = 0, fsum = 0, fmax = 0, o33 = 0, o50 = 0, gaps = 0, lastT = 0, seq = 0, ready = false, rafId = 0;
  function raf(t) {
    const d = t - lastT;
    if (lastT && d < 250) { H[d < 100 ? (d * 4) | 0 : 400]++; fn++; fsum += d; if (d > fmax) fmax = d; if (d > 33) o33++; if (d > 50) o50++; }
    else if (lastT && d < 5000) gaps++;
    if (lastT && d < 5000) own(d);
    lastT = t; rafId = requestAnimationFrame(raf);
  }
  const startRaf = () => { if (ready && running && !rafId) { lastT = 0; rafId = requestAnimationFrame(raf); } };
  // Pictures due and late at the page's target rate (docs/frame-slo.md): counts, so windows, visits and machines add up,
  // which the percentiles above do not. A flight's come from its recorder (gfx/recorder.js, gfx/slo.js), which knows the
  // pictures drawn while flying; the other modes have none, and theirs are counted here from the animation frames, the
  // same way: `due` in gfx/slo.js, and its good minute. Minutes are whole ones.
  const C = { due: 0, late: 0, minutes: 0, good: 0 }, was = { due: 0, late: 0, minutes: 0, good: 0 };
  let mt = 0, md = 0, ml = 0, mw = 0;
  function own(d) {
    const n = Math.max(1, Math.round(d * 60 / 1000));
    C.due += n; C.late += n - 1; mt += d; md += n; ml += n - 1; if (d > mw) mw = d;
    if (mt >= 60000) { C.minutes++; if (1 - ml / md >= 0.99 && mw <= 100) C.good++; mt = md = ml = mw = 0; }
  }
  function onTime() {
    const m = tryv(() => sim().meter, null), s = m && tryv(() => m.slo.state(), null), out = { hz: m ? m.hz : 60 };
    const now = s ? { due: s.due, late: s.late, minutes: s.minutes.counted, good: s.minutes.good } : mode === "flight" ? { ...was } : C;
    for (const k in was) { out[k] = Math.max(0, now[k] - was[k]); was[k] = now[k]; }
    return out;
  }
  function pct(p) {
    if (!fn) return 0;
    let k = Math.ceil(p * fn), c = 0;
    for (let i = 0; i < 401; i++) if ((c += H[i]) >= k) return i < 400 ? i / 4 + 0.125 : r1(fmax);
    return 0;
  }
  function perf() {
    if (!fn && !gaps) return null;
    const m = P.memory, s = sim(), o = onTime();
    const e = { t: "perf", frames: fn, p50: pct(0.5), p95: pct(0.95), p99: pct(0.99), over33: o33, over50: o50, fps: fsum ? r1(fn * 1000 / fsum) : 0, max: r1(fmax),
      secs: r1(fsum / 1000), seq: ++seq, heap: m ? r1(m.usedJSHeapSize / 1e6) : 0, heapLimit: m ? r1(m.jsHeapSizeLimit / 1e6) : 0,
      hz: o.hz, due: o.due, late: o.late, minutes: o.minutes, goodMin: o.good, gaps250: gaps,
      tier: tryv(() => s.tier(), ""), view: tryv(() => s.camera().mode, ""), renderer: tryv(() => s.renderer(), mode === "observe" ? "webgl" : "") };
    H.fill(0); fn = fsum = fmax = o33 = o50 = gaps = 0;
    return e;
  }

  // Load: navigation timing, the sim's marks, bytes and the cache state (sim.wasm: from cache, revalidated, or fetched).
  let loadSent = false;
  function load() {
    if (loadSent || !running) return null;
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

  // Device facts, once, from the page's own WebGL2 context (getContext returns the existing one; nothing is created). A
  // WebGPU picture has no such context (getContext answers null): the GPU's family is what WebGPU says of its adapter.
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
    const a = gl ? null : tryv(() => sim().adapter(), null);
    if (a) { vendor = a.vendor; gpu = ("WebGPU " + [a.vendor, a.architecture].filter(Boolean).join(" ")).trim(); }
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
  const sendErrs = () => { errTimer ||= setTimeout(() => { errTimer = 0; send(errs.splice(0)); }, 1000); };
  function err(kind, msg, src) {
    if (!running && !pending()) return;   // one that comes before the answer waits for it, here in the page
    // An address in a message loses its query and fragment: they can carry a place or a whole flight.
    msg = String(msg || "").replace(/(https?:\/\/[^\s?#'")]*)[?#][^\s'")]*/g, "$1").slice(0, 200); src = String(src || "").replace(/^.*\//, "").slice(0, 96);
    if (nErr >= 8 || seen.has(kind + msg + src)) return;
    seen.add(kind + msg + src);
    errs.push({ t: "error", kind, msg, src, n: ++nErr, at: r1(P.now() / 1000) });
    if (running) sendErrs();
  }
  const at = (stack) => (/([^\/\s()]+:\d+:\d+)/.exec(String(stack || "")) || [])[1];
  addEventListener("error", (e) => { if (e instanceof ErrorEvent) err("error", e.message, e.filename && e.filename + ":" + e.lineno + ":" + e.colno); });
  addEventListener("unhandledrejection", (e) => err("rejection", e.reason?.message ?? e.reason, at(e.reason?.stack)));
  D.addEventListener("webglcontextlost", (e) => err("contextlost", e.target.id, ""), true);
  addEventListener("sim:fatal", (e) => { const x = e.detail, w = W.WebAssembly; err(w && (x instanceof w.CompileError || x instanceof w.LinkError || x instanceof w.RuntimeError) ? "wasm" : "fatal", x?.message ?? x, at(x?.stack)); });

  // Session: seconds visible, live (flying mode, not paused) and airborne (no ground contacts), sampled each second.
  let vis = 0, live = 0, flying = 0, tick = P.now();
  function second() {
    const now = P.now(), dt = Math.min(5, (now - tick) / 1000), s = sim();
    tick = now;
    if (D.hidden) return;
    vis += dt;
    if (s && tryv(() => s.mode() === "live" && !s.paused(), false)) { live += dt; if (tryv(() => s.core.get("contacts") === 0, false)) flying += dt; }
  }

  let envSent = false;
  const onReady = () => {
    ready = true;
    common.dev = tryv(() => sim().device(), "?");
    startRaf();
    if (!envSent && running) { envSent = true; setTimeout(() => send([tryv(env, { t: "env" })]), 0); }
  };
  let gone = false;   // one flush per hide: pagehide and visibilitychange can both fire, in either order
  function bye(end) {
    if (gone) return;
    gone = true;
    tryv(() => send([load(), perf(), ...errs.splice(0), { t: "session", end, dur: r1((P.now() - since) / 1000), visible: r1(vis), live: r1(live), flying: r1(flying) }].filter(Boolean)));
  }
  addEventListener("visibilitychange", () => { lastT = 0; if (D.visibilityState === "hidden") bye("hidden"); else gone = false; });
  addEventListener("pagehide", () => bye("pagehide"));
  addEventListener("pageshow", () => { gone = false; apply(); });
  // The timers run only while it is on. Off throws away what was measured and not sent; on again measures from then.
  let timers = [], since = 0, offAt = 0;   // since: when this stretch began (0: the navigation), so time spent off is not counted
  start = () => {
    if (offAt) { since = P.now(); onTime(); offAt = 0; }
    tick = P.now(); lastT = 0;
    timers = [setTimeout(() => send([load()].filter(Boolean)), 60000), setInterval(second, 1000), setInterval(() => { const e = perf(); if (e) send([e]); }, 30000)];
    if (errs.length) sendErrs();
    if (ready) onReady();
    if (mark("sim:world")) setTimeout(() => send([load()].filter(Boolean)), 0);
  };
  never = () => { offAt ||= P.now(); errs = []; };   // off from the start: what waited for the answer is dropped
  stop = () => {
    offAt = P.now();
    for (const t of timers) clearTimeout(t);   // clears intervals too: one list of ids
    timers = []; clearTimeout(errTimer); errTimer = 0; errs = [];
    if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
    H.fill(0); fn = fsum = fmax = o33 = o50 = gaps = 0; onTime(); vis = live = flying = 0; mt = md = ml = mw = 0;
  };
  apply();
  tryv(() => new PerformanceObserver((l) => { for (const e of l.getEntries()) if (e.name === "sim:ready") onReady(); else if (e.name === "sim:world") tryv(() => send([load()].filter(Boolean))); }).observe({ type: "mark", buffered: true }));
  if (mode === "observe") addEventListener("load", () => setTimeout(onReady, 0));
})();
