// Benchmark mode (?bench=1, or Menu, Graphics, Benchmark): the same frames on every device, for each quality tier in
// turn with the governor off, measured and summarised (below), shown on screen, copied as JSON and offered
// as a download. Compare two runs with tools/bench_compare.mjs.
//
// The wall clock is decoupled from the simulation clock: each animation frame advances the physics by a fixed number of
// ticks under a fixed control law from a fixed start, so the flight (and every frame drawn) is the same on every device,
// whatever its frame rate. The flight's final state fingerprint goes in the report: equal fingerprints, same frames.
// Per frame: the interval between animation frames (what a viewer sees), the main thread's parts (physics step,
// streaming and uploads, the scene's submission, the instruments; gfx/frametime.js's attribution), the GPU time when
// EXT_disjoint_timer_query_webgl2 exists (desktop Chrome; not iOS Safari), and the page's own counts of draw calls,
// vertices and GPU memory (installGlCounters, below).
import { quantise } from "./sim-host.js";

const KT = 0.514444, D = Math.PI / 180;

/** The scenarios, as data. start: "runway", { final: metres out } or { view: { lat, lon, heading, agl, speed } };
 * law: the control law flown (below); ticksPerFrame 0 keeps the scene still; warmup frames are drawn without stepping. */
export const SCENARIOS = [
  { id: "takeoff", start: "runway", view: "cockpit", law: "takeoff", ticksPerFrame: 8, frames: 480, warmup: 90, time: "2026-11-26T16:42:00Z",
    what: "take-off roll, rotation, climb and a turn (40 s of flight at 4x)" },
  { id: "final", start: { final: 1852 }, view: "cockpit", law: "approach", ticksPerFrame: 8, frames: 480, warmup: 90, time: "2026-11-26T16:42:00Z",
    what: "one mile final on the 3 degree path to the flare and touchdown (40 s at 4x)" },
  { id: "chase", start: { final: 1460 }, view: "chase", law: "approach", ticksPerFrame: 2, frames: 300, warmup: 60, time: "2026-11-26T20:29:00Z",
    what: "outside view behind the aircraft on final, low Sun" },
  { id: "static", start: { final: 1460 }, view: "cockpit", law: null, ticksPerFrame: 0, frames: 300, warmup: 90, time: "2026-11-26T16:42:00Z",
    what: "a still frame on final (GPU-bound steady state)" },
  { id: "altitude", start: { view: { lat: 41.0, lon: -73.6, heading: 90, agl: 20000, speed: 60 } }, view: "chase", law: null, ticksPerFrame: 0, frames: 300, warmup: 90,
    time: "2026-11-26T16:42:00Z", what: "20 km up, still, the aircraft against the sky (the current vehicle; the SR-71's climb once its physics exists)" },
];

/** Control laws: snapshot in, analogue controls [pitch, roll, yaw, trim, throttle, brake] out. Deterministic. */
export const LAWS = {
  // As smoke.mjs: full power, rotate at 55 kt, hold 8 degrees nose up, a 20 degree bank after 25 s.
  takeoff(s, t) {
    const pitch = s.contacts > 0 ? (s.indicated_airspeed > 55 * KT ? 0.35 : 0) : Math.max(-0.5, Math.min(0.6, (0.14 - s.pitch) * 4 + 0.1));
    const roll = t > 25 && t < 33 ? Math.max(-0.4, Math.min(0.4, (0.35 - s.roll) * 1.5)) : s.contacts > 0 ? 0 : Math.max(-0.4, Math.min(0.4, -s.roll * 1.5));
    return [pitch, roll, roll * 0.4, 0, 1, 0];
  },
  // Approach power and trim (index.html FINAL), the 3 degree path held by pitch, a flare at 6 m, power off, then brakes.
  approach(s) {
    if (s.contacts > 0) return [0, 0, 0, 0.2, 0, 1];
    const gamma = Math.atan2(s.vertical_speed, Math.max(s.true_airspeed, 1));
    if (s.agl < 6) return [Math.max(-0.2, Math.min(0.5, (0.09 - s.pitch) * 3)), -s.roll, 0, 0.2, 0, 0];
    const pitch = Math.max(-0.4, Math.min(0.4, (-3 * D - gamma) * 3 + (s.indicated_airspeed < 62 * KT ? -0.05 : 0)));
    return [pitch, Math.max(-0.3, Math.min(0.3, -s.roll * 1.5)), 0, 0.2, 0.25, 0];
  },
};

/** Device facts that matter for reading the numbers. */
export function deviceFacts(gl, renderer, canvas) {
  const dbg = gl.getExtension("WEBGL_debug_renderer_info");
  const pipe = renderer.inspect("pipeline");
  return {
    ua: navigator.userAgent, dpr: devicePixelRatio, screen: [screen.width, screen.height], viewport: [innerWidth, innerHeight],
    canvas: [canvas.width, canvas.height], scene: renderer.sceneSize().size, maxTexture: gl.getParameter(gl.MAX_TEXTURE_SIZE),
    gpu: dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : null, vendor: dbg ? gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL) : null,
    floatTargets: pipe?.caps?.hdr ?? null, msaa: pipe?.caps?.msaa ?? null,
    gpuTimer: !!gl.getExtension("EXT_disjoint_timer_query_webgl2"),
    cores: navigator.hardwareConcurrency ?? null, deviceMemoryGB: navigator.deviceMemory ?? null,
  };
}

/**
 * Run the benchmark. `host` (index.html): { core, renderer, canvas, paint(), work, setTier(name), governorOff(),
 * startAt(start), setView(mode), setTime(iso), pause(on), counts (installGlCounters() or null), done() }.
 */
export async function runBench(host, { tiers = ["low", "medium", "high"], scenarios = SCENARIOS, onProgress = () => {} } = {}) {
  const gl = host.canvas.getContext("webgl2");
  const timerExt = gl.getExtension("EXT_disjoint_timer_query_webgl2");
  host.governorOff();
  const runs = {}, raf = () => new Promise((r) => requestAnimationFrame(r));
  const pending = [];
  for (const tier of tiers) {
    host.setTier(tier);
    runs[tier] = {};
    for (const sc of scenarios) {
      onProgress(`${tier} / ${sc.id}`);
      host.startAt(sc.start); host.setView(sc.view); host.setTime(sc.time); host.pause(true);
      for (let i = 0; i < sc.warmup; i++) { await raf(); host.paint(); }
      const frames = [];
      let last = await raf(), t = 0;
      const hz = host.core.schema.tick_hz;
      for (let i = 0; i < sc.frames; i++) {
        const now = await raf();
        const rec = { frame: i, interval: now - last, parts: {} };
        last = now;
        host.counts?.beginFrame();
        const t0 = performance.now();
        if (sc.ticksPerFrame && host.core.get("status") === 0) {
          const s = host.core.snapshot();
          const analog = sc.law ? LAWS[sc.law](s, t) : [0, 0, 0, 0, 0, 0];
          host.core.step(sc.ticksPerFrame, quantise(host.core, analog));
          t += sc.ticksPerFrame / hz;
        }
        rec.parts.step = performance.now() - t0;
        let q = null;
        if (timerExt) { q = gl.createQuery(); gl.beginQuery(timerExt.TIME_ELAPSED_EXT, q); }
        host.paint();
        if (q) { gl.endQuery(timerExt.TIME_ELAPSED_EXT); pending.push({ q, rec }); }
        const tm = host.renderer.timing();
        rec.parts.streaming = (tm.imagery ?? 0) + (tm.objects ?? 0) + (tm.skyline ?? 0) + (tm.horizon ?? 0);
        rec.parts.prepare = (tm.sky ?? 0) + (tm.terrain ?? 0) + (tm.clouds ?? 0) + (tm.water ?? 0);
        rec.parts.shadows = tm.shadows ?? 0; rec.parts.submit = tm.scene ?? 0; rec.parts.post = tm.post ?? 0;
        rec.parts.panel = host.work.panel ?? 0; rec.parts.hud = host.work.hud ?? 0;
        if (host.counts) rec.counts = { drawCalls: host.counts.frame.drawCalls, vertices: host.counts.frame.vertices };
        frames.push(rec);
        // Collect finished GPU timings (they arrive a few frames late); a disjoint event invalidates them.
        for (let k = pending.length - 1; k >= 0; k--) {
          const p = pending[k];
          if (gl.getQueryParameter(p.q, gl.QUERY_RESULT_AVAILABLE)) {
            if (!gl.getParameter(timerExt.GPU_DISJOINT_EXT)) p.rec.gpu = gl.getQueryParameter(p.q, gl.QUERY_RESULT) / 1e6;
            gl.deleteQuery(p.q); pending.splice(k, 1);
          }
        }
      }
      const last1 = frames.at(-1)?.counts;
      runs[tier][sc.id] = { frames, fingerprint: host.core.fingerprint(),
        counts: host.counts ? { drawCalls: Math.max(...frames.map((f) => f.counts.drawCalls)), vertices: Math.max(...frames.map((f) => f.counts.vertices)),
          memory: Object.values(host.counts.memory()).reduce((a, b) => a + b, 0), memoryByKind: host.counts.memory(), lastFrame: last1 } : null };
    }
  }
  // Let the last GPU timings land.
  for (let k = 0; k < 10 && pending.length; k++) {
    await raf();
    for (let j = pending.length - 1; j >= 0; j--) { const p = pending[j]; if (gl.getQueryParameter(p.q, gl.QUERY_RESULT_AVAILABLE)) { p.rec.gpu = gl.getQueryParameter(p.q, gl.QUERY_RESULT) / 1e6; gl.deleteQuery(p.q); pending.splice(j, 1); } }
  }
  const doc = report(runs, deviceFacts(gl, host.renderer, host.canvas), {
    created: new Date().toISOString(), build: host.core.build, settings: { vehicle: host.vehicle ?? "c172", governor: "off" },
    scenarios: scenarios.map(({ id, what, frames, warmup, ticksPerFrame, view }) => ({ id, what, frames, warmup, ticksPerFrame, view })),
  });
  const problems = validate(doc);
  if (problems.length) console.warn("benchmark report: " + problems.join("; "));
  return doc;
}

/** The result on screen: lines a person can photograph, and Copy, Download, Again and Close. */
export function showReport(doc, { again, close }) {
  const box = document.createElement("div");
  box.id = "bench";
  Object.assign(box.style, { position: "fixed", inset: "0", overflow: "auto", background: "rgba(6,10,16,.96)", color: "#e8f1f5", zIndex: 20,
    padding: "calc(env(safe-area-inset-top, 0px) + 10px) 10px calc(env(safe-area-inset-bottom, 0px) + 10px)", touchAction: "pan-y",
    font: "11px/1.35 ui-monospace, SFMono-Regular, Menlo, monospace", whiteSpace: "pre" });
  const text = document.createElement("div");
  text.textContent = screenLines(doc).join("\n");
  const json = JSON.stringify(doc, null, 1);
  const row = document.createElement("div");
  Object.assign(row.style, { display: "flex", gap: "6px", margin: "10px 0", flexWrap: "wrap" });
  const button = (label, f) => { const b = document.createElement("button"); b.textContent = label; b.addEventListener("click", (e) => { e.preventDefault(); f(b); }); row.append(b); return b; };
  const copy = async (b) => { try { await navigator.clipboard.writeText(json); b.textContent = "Copied"; } catch { b.textContent = "Copy failed: use Download"; } };
  button("Copy JSON", copy);
  button("Download", () => {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([json], { type: "application/json" }));
    a.download = `bench-${(doc.device.gpu ?? "device").replace(/[^A-Za-z0-9]+/g, "-").slice(0, 40)}-${doc.created?.slice(0, 19).replace(/[:T]/g, "")}.json`;
    document.body.append(a); a.click(); a.remove();
  });
  button("Again", () => { box.remove(); again(); });
  button("Close", () => { box.remove(); close(); });
  box.append(row, text);
  document.body.append(box);
  // Try the clipboard at once too (it needs a user gesture on some browsers: the button is the fallback).
  navigator.clipboard?.writeText(json).catch(() => {});
  return box;
}

// ==== Summaries, verdicts, the report and comparisons (pure) =================================================
// Benchmark results: per-frame records summarised per tier and scenario, a verdict against the 60 fps budget, the
// report's JSON schema, and the comparison of two reports (tools/bench_compare.mjs). Pure; tested in
// test/bench.test.mjs. Collected by web/bench.js.

export const SCHEMA = "sim-bench/1";
/** The frame budget at 60 Hz and the tolerance before an interval counts as over it (CHOSEN: vsync jitter is under 1 ms). */
export const BUDGET_MS = 1000 / 60, TOLERANCE_MS = 1.0;

/** Nearest-rank percentile (p in 0..1) of a list of numbers; NaN for an empty list. */
export function percentile(values, p) {
  const s = [...values].sort((a, b) => a - b), n = s.length;
  return n ? s[Math.min(n - 1, Math.max(0, Math.ceil(p * n) - 1))] : NaN;
}

/**
 * Summarise frames ({ interval, parts: { name: ms }, gpu?: ms, counts?: {...} }): interval median, p95, p99, max, the
 * number over 16.7 ms (+ tolerance) and over 33.3 ms (+ tolerance), main-thread parts' medians, GPU median when timed,
 * and the five worst frames with their three largest parts.
 */
export function summarise(frames) {
  const iv = frames.map((f) => f.interval);
  const parts = {};
  for (const f of frames) for (const [k, v] of Object.entries(f.parts ?? {})) (parts[k] ??= []).push(v);
  const gpu = frames.map((f) => f.gpu).filter((g) => Number.isFinite(g));
  const worst = [...frames].sort((a, b) => b.interval - a.interval).slice(0, 5).map((f) => ({
    frame: f.frame, interval: round(f.interval), gpu: Number.isFinite(f.gpu) ? round(f.gpu) : null,
    parts: Object.entries(f.parts ?? {}).filter(([, ms]) => ms > 0).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k, ms]) => [k, round(ms)]),
    counts: f.counts ?? null,
  }));
  return {
    frames: frames.length,
    median: round(percentile(iv, 0.5)), p95: round(percentile(iv, 0.95)), p99: round(percentile(iv, 0.99)), max: round(Math.max(...iv)),
    over16: iv.filter((x) => x > BUDGET_MS + TOLERANCE_MS).length, over33: iv.filter((x) => x > 2 * BUDGET_MS + TOLERANCE_MS).length,
    parts: Object.fromEntries(Object.entries(parts).map(([k, v]) => [k, round(percentile(v, 0.5))])),
    partsP95: Object.fromEntries(Object.entries(parts).map(([k, v]) => [k, round(percentile(v, 0.95))])),
    gpu: gpu.length ? { median: round(percentile(gpu, 0.5)), p95: round(percentile(gpu, 0.95)), frames: gpu.length } : null,
    worst,
  };
}
const round = (x) => (Number.isFinite(x) ? Math.round(x * 100) / 100 : x);

/**
 * A one-line verdict for a tier from its scenarios' summaries, against the 60 fps budget:
 * "holds 60 fps" when every scenario's p95 is within budget; "near 60 fps" when every median is and every p95 is under
 * 25 ms; "about 30 fps" when every median is under 33.3 ms (+ tolerance); else "under 30 fps". The worst scenario is named.
 */
export function verdict(summaries) {
  const list = Object.entries(summaries);
  if (!list.length) return { level: "none", text: "no frames" };
  const lim = BUDGET_MS + TOLERANCE_MS;
  const worst = list.reduce((w, s) => (s[1].p95 > w[1].p95 ? s : w));
  const all = (f) => list.every(([, s]) => f(s));
  const level = all((s) => s.p95 <= lim) ? "60" : all((s) => s.median <= lim && s.p95 <= 25) ? "near60" : all((s) => s.median <= 2 * BUDGET_MS + TOLERANCE_MS) ? "30" : "under30";
  const words = { 60: "holds 60 fps", near60: "near 60 fps, with long frames", 30: "about 30 fps: over the 60 fps budget", under30: "under 30 fps" }[level];
  return { level, words, worst: worst[0], text: `${words} (worst: ${worst[0]}, median ${worst[1].median} ms, p95 ${worst[1].p95} ms)` };
}

/** The report document. `runs`: { tier: { scenario: frames[] } }; `device`: facts; `meta`: build and scenario info. */
export function report(runs, device, meta = {}) {
  const tiers = {};
  for (const [tier, scen] of Object.entries(runs)) {
    const summaries = Object.fromEntries(Object.entries(scen).map(([name, r]) => [name, { ...summarise(r.frames), counts: r.counts ?? null, fingerprint: r.fingerprint ?? null }]));
    tiers[tier] = { verdict: verdict(summaries), scenarios: summaries };
  }
  return { schema: SCHEMA, created: meta.created ?? null, build: meta.build ?? null, scenarios: meta.scenarios ?? null, settings: meta.settings ?? null, device, tiers };
}

/** Check a document against the schema's required shape; returns a list of problems (empty when valid). */
export function validate(doc) {
  const bad = [];
  if (doc?.schema !== SCHEMA) bad.push(`schema is ${doc?.schema}, expected ${SCHEMA}`);
  if (!doc?.device || typeof doc.device !== "object") bad.push("no device facts");
  if (!doc?.tiers || typeof doc.tiers !== "object") bad.push("no tiers");
  for (const [tier, t] of Object.entries(doc?.tiers ?? {})) {
    if (!t.verdict?.text) bad.push(`${tier}: no verdict`);
    for (const [name, s] of Object.entries(t.scenarios ?? {})) for (const k of ["frames", "median", "p95", "p99", "max", "over16", "over33"]) if (typeof s[k] !== "number") bad.push(`${tier}/${name}: ${k} missing`);
  }
  return bad;
}

/** Lines for a screen a person can photograph on a phone held upright (about 40 characters wide). */
export function screenLines(doc) {
  const d = doc.device, out = [];
  out.push(`BENCHMARK ${doc.schema}  ${doc.created ?? ""}`.trim());
  out.push(`${d.gpu ?? "GPU not exposed"}`.slice(0, 44));
  out.push(`dpr ${d.dpr}  canvas ${d.canvas?.join("x")}  scene ${d.scene?.join("x") ?? "-"}`);
  out.push(`gpu timer ${d.gpuTimer ? "yes" : "no (not exposed)"}  float ${d.floatTargets ? "yes" : "no"}`);
  for (const [tier, t] of Object.entries(doc.tiers)) {
    out.push("");
    out.push(`${tier.toUpperCase()}: ${t.verdict.words ?? t.verdict.text}`);
    if (t.verdict.worst) out.push(` worst scenario: ${t.verdict.worst}`);
    for (const [name, s] of Object.entries(t.scenarios)) {
      out.push(` ${name.padEnd(13)} ${f(s.median)} ${f(s.p95)} ${f(s.p99)} ${f(s.max)}  >16:${s.over16} >33:${s.over33}`);
      if (s.gpu) out.push(`   gpu ${s.gpu.median} ms (p95 ${s.gpu.p95})`);
      const w = s.worst?.[0];
      if (w) out.push(`   worst ${w.interval} ms: ${w.parts.map(([k, ms]) => `${k} ${ms}`).join(", ")}`);
      if (s.counts) out.push(`   ${s.counts.drawCalls} draws  ${Math.round(s.counts.vertices / 1000)}k verts  ${Math.round((s.counts.memory ?? 0) / 1048576)} MB`);
    }
  }
  out.push("");
  out.push(" columns: median p95 p99 max (ms)");
  return out;
}
const f = (x) => String(x).padStart(6);

/** The differences between two reports (before, after): per tier and scenario, each statistic and its change. */
export function compare(a, b) {
  const lines = [];
  const pct = (x, y) => (x ? `${((y - x) / x * 100).toFixed(1)} %` : "-");
  if (a.device?.ua !== b.device?.ua || a.device?.gpu !== b.device?.gpu) lines.push(`warning: different devices (${a.device?.gpu ?? a.device?.ua} / ${b.device?.gpu ?? b.device?.ua})`);
  for (const tier of new Set([...Object.keys(a.tiers ?? {}), ...Object.keys(b.tiers ?? {})])) {
    const ta = a.tiers?.[tier], tb = b.tiers?.[tier];
    if (!ta || !tb) { lines.push(`${tier}: only in ${ta ? "before" : "after"}`); continue; }
    lines.push(`${tier}: ${ta.verdict.text}  ->  ${tb.verdict.text}`);
    for (const name of new Set([...Object.keys(ta.scenarios), ...Object.keys(tb.scenarios)])) {
      const sa = ta.scenarios[name], sb = tb.scenarios[name];
      if (!sa || !sb) { lines.push(`  ${name}: only in ${sa ? "before" : "after"}`); continue; }
      if (sa.fingerprint && sb.fingerprint && sa.fingerprint !== sb.fingerprint) lines.push(`  ${name}: warning: the flights differ (fingerprints ${sa.fingerprint} / ${sb.fingerprint})`);
      for (const k of ["median", "p95", "p99", "max", "over16", "over33"]) lines.push(`  ${name} ${k.padEnd(6)} ${String(sa[k]).padStart(8)} -> ${String(sb[k]).padStart(8)}  (${(sb[k] - sa[k] >= 0 ? "+" : "")}${round(sb[k] - sa[k])}, ${pct(sa[k], sb[k])})`);
      if (sa.gpu && sb.gpu) lines.push(`  ${name} gpu    ${String(sa.gpu.median).padStart(8)} -> ${String(sb.gpu.median).padStart(8)}  (${pct(sa.gpu.median, sb.gpu.median)})`);
      for (const k of Object.keys({ ...sa.parts, ...sb.parts })) if ((sa.parts[k] ?? 0) !== (sb.parts[k] ?? 0)) lines.push(`  ${name} part ${k}: ${sa.parts[k] ?? 0} -> ${sb.parts[k] ?? 0} ms (median)`);
    }
  }
  return lines;
}


// ==== The page's own GPU accounting =========================================================================
// The page's own accounting of GPU work and memory: draw calls and vertices submitted per frame, and the bytes of
// textures, renderbuffers and buffers it has allocated, from the sizes and formats it asked for. Installed only when
// asked (?bench=1, ?count=1): it wraps WebGL2RenderingContext's methods, which costs a little on every call.
//
// Memory is an estimate by format (bytesPerTexel below; RGB formats counted as 4 bytes, as GPUs pad them), mip chains
// as allocated (texStorage levels, or a third more after generateMipmap), multisampled renderbuffers x samples. What the
// browser and driver add (the canvas's own buffers, compositor copies, alignment) is not in it.

/** Bytes per texel of the internal formats the page uses (WebGL 2 / OpenGL ES 3.0 tables). Pure. */
export function bytesPerTexel(gl, internal, type) {
  const T = {
    [gl.RGBA8]: 4, [gl.SRGB8_ALPHA8]: 4, [gl.RGB8]: 4, [gl.RGBA16F]: 8, [gl.RGB16F]: 8, [gl.RG16F]: 4, [gl.R16F]: 2, [gl.RGBA32F]: 16,
    [gl.RG32F]: 8, [gl.R32F]: 4, [gl.R8]: 1, [gl.RG8]: 2, [gl.R16UI]: 2, [gl.R32UI]: 4, [gl.RG16UI]: 4, [gl.RGBA16UI]: 8, [gl.R8UI]: 1,
    [gl.DEPTH_COMPONENT16]: 2, [gl.DEPTH_COMPONENT24]: 4, [gl.DEPTH_COMPONENT32F]: 4, [gl.DEPTH24_STENCIL8]: 4, [gl.DEPTH32F_STENCIL8]: 8,
    [gl.RGB10_A2]: 4, [gl.R11F_G11F_B10F]: 4,
  };
  if (T[internal]) return T[internal];
  // Unsized formats (texImage2D(..., gl.RGBA, ..., gl.UNSIGNED_BYTE)): by channels x type size.
  const ch = { [gl.RGBA]: 4, [gl.RGB]: 4, [gl.LUMINANCE_ALPHA]: 2, [gl.LUMINANCE]: 1, [gl.ALPHA]: 1 }[internal] ?? 4;
  const size = { [gl.FLOAT]: 4, [gl.HALF_FLOAT]: 2, [gl.UNSIGNED_SHORT]: 2 }[type] ?? 1;
  return ch * size;
}

/** Bytes of a mip chain of `levels` levels from w x h x depth (each level halved, at least 1). Pure. */
export function chainBytes(w, h, depth, levels, bpt, arrayLayers = false) {
  let s = 0;
  for (let l = 0; l < levels; l++) s += Math.max(1, w >> l) * Math.max(1, h >> l) * (arrayLayers ? depth : Math.max(1, depth >> l)) * bpt;
  return s;
}

/** Install the counters on the WebGL 2 prototype; returns the counter object (also at globalThis.__glcount). */
export function installGlCounters() {
  if (globalThis.__glcount) return globalThis.__glcount;
  const P = globalThis.WebGL2RenderingContext?.prototype;
  if (!P) return null;
  const c = {
    frame: { drawCalls: 0, vertices: 0, instances: 0 },
    textures: new Map(), renderbuffers: new Map(), buffers: new Map(),
    bound: new Map(),
    /** Start a frame's counts. */
    beginFrame() { this.frame = { drawCalls: 0, vertices: 0, instances: 0 }; },
    /** Bytes now allocated, by kind. */
    memory() {
      const sum = (m) => { let s = 0; for (const v of m.values()) s += typeof v === "number" ? v : [...v.values()].reduce((a, b) => a + b, 0); return s; };
      return { textures: sum(this.textures), renderbuffers: sum(this.renderbuffers), buffers: sum(this.buffers) };
    },
  };
  let unit = 0;
  const key = (gl, target) => `${unit}:${target}`;
  const wrap = (name, after) => {
    const f = P[name];
    if (!f) return;
    P[name] = function (...a) { const r = f.apply(this, a); try { after.call(this, a, r); } catch { /* counting never breaks drawing */ } return r; };
  };
  wrap("activeTexture", function ([u]) { unit = u - this.TEXTURE0; });
  wrap("bindTexture", function ([target, tex]) { c.bound.set(key(this, target), tex); });
  const texOf = (gl, target) => c.bound.get(key(gl, target === gl.TEXTURE_2D || target === gl.TEXTURE_2D_ARRAY || target === gl.TEXTURE_3D ? target : gl.TEXTURE_CUBE_MAP));
  const setLevel = (tex, level, bytes) => { if (!tex) return; if (!c.textures.has(tex) || typeof c.textures.get(tex) === "number") c.textures.set(tex, new Map()); c.textures.get(tex).set(level, bytes); };
  wrap("texStorage2D", function ([target, levels, internal, w, h]) { const t = texOf(this, target); if (t) c.textures.set(t, chainBytes(w, h, 1, levels, bytesPerTexel(this, internal))); });
  wrap("texStorage3D", function ([target, levels, internal, w, h, d]) { const t = texOf(this, target); if (t) c.textures.set(t, chainBytes(w, h, d, levels, bytesPerTexel(this, internal), target === this.TEXTURE_2D_ARRAY)); });
  wrap("texImage2D", function (a) {
    const [target, level, internal] = a;
    let w, h, type;
    if (a.length >= 8) { w = a[3]; h = a[4]; type = a[7]; } else { const src = a[5]; w = src.width ?? src.videoWidth; h = src.height ?? src.videoHeight; type = a[4]; }
    setLevel(texOf(this, target), level, w * h * bytesPerTexel(this, internal, type));
  });
  wrap("texImage3D", function ([target, level, internal, w, h, d, , , type]) { setLevel(texOf(this, target), level, w * h * d * bytesPerTexel(this, internal, type)); });
  wrap("generateMipmap", function ([target]) {
    const t = texOf(this, target), m = c.textures.get(t);
    if (m instanceof Map && m.has(0)) { const b = m.get(0); m.clear(); m.set(0, b); m.set(1, Math.round(b / 3)); }
  });
  wrap("deleteTexture", function ([t]) { c.textures.delete(t); });
  let rb = null;
  wrap("bindRenderbuffer", function ([, r]) { rb = r; });
  wrap("renderbufferStorage", function ([, internal, w, h]) { if (rb) c.renderbuffers.set(rb, w * h * bytesPerTexel(this, internal)); });
  wrap("renderbufferStorageMultisample", function ([, samples, internal, w, h]) { if (rb) c.renderbuffers.set(rb, w * h * Math.max(1, samples) * bytesPerTexel(this, internal)); });
  wrap("deleteRenderbuffer", function ([r]) { c.renderbuffers.delete(r); });
  const buf = new Map();
  wrap("bindBuffer", function ([target, b]) { buf.set(target, b); });
  wrap("bufferData", function ([target, data]) { const b = buf.get(target); if (b) c.buffers.set(b, typeof data === "number" ? data : data?.byteLength ?? 0); });
  wrap("deleteBuffer", function ([b]) { c.buffers.delete(b); });
  wrap("drawArrays", function ([, , count]) { c.frame.drawCalls++; c.frame.vertices += count; });
  wrap("drawElements", function ([, count]) { c.frame.drawCalls++; c.frame.vertices += count; });
  wrap("drawRangeElements", function ([, , , count]) { c.frame.drawCalls++; c.frame.vertices += count; });
  wrap("drawArraysInstanced", function ([, , count, n]) { c.frame.drawCalls++; c.frame.vertices += count * n; c.frame.instances += n; });
  wrap("drawElementsInstanced", function ([, count, , , n]) { c.frame.drawCalls++; c.frame.vertices += count * n; c.frame.instances += n; });
  globalThis.__glcount = c;
  return c;
}
