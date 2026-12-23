// The recorder's frames as OpenTelemetry (OTLP/JSON: ExportTraceServiceRequest and ExportMetricsServiceRequest), for any
// tool that reads it. Pure. Nothing sends this from a visitor's page: tools/live_trace.py asks for it on the local
// machine (?otlp=1 on 127.0.0.1) and tools/baseline.py writes it to a file.
//
//   trace    one a session; a span per frame with its verdict and each feature's main-thread ms as attributes; on frames
//            the GPU was timed, a "gpu" span with one child per pass. The GPU's clock is not the page's: its spans are
//            laid from the moment the frame's work was handed over, and say so.
//   metrics  pictures due, pictures late by who they are charged to, histograms of GPU and main-thread time by feature
//            (buckets add up across sessions; percentiles do not), GPU bytes by feature, burn rate by window.
import { FEATURES } from "./frame-budget.js";
import { due } from "./slo.js";

/** Histogram bucket bounds, ms: fine where the budgets are, and 8.33 and 16.67 are edges. */
export const BOUNDS = [0.05, 0.1, 0.2, 0.35, 0.5, 0.75, 1, 1.5, 2, 3, 4, 6, 8.333, 12, 16.667, 25, 33.333, 50, 100];

const value = (v) => (typeof v === "number" ? (Number.isInteger(v) ? { intValue: String(v) } : { doubleValue: v }) : typeof v === "boolean" ? { boolValue: v } : { stringValue: String(v) });
const attrs = (o) => Object.entries(o).filter(([, v]) => v !== null && v !== undefined).map(([key, v]) => ({ key, value: value(v) }));
const hex = (n, digits) => n.toString(16).padStart(digits, "0");

export function exportOtlp(meter, { session = "0".repeat(31) + "1", timeOrigin = 0, resource = {}, sinceFrame = 0, memory = null } = {}) {
  const ns = (ms) => String(BigInt(Math.round((timeOrigin + ms) * 1000)) * 1000n);
  const res = { attributes: attrs({ "service.name": "gradsim", "gradsim.tier": meter.budget.tier, "gradsim.target_hz": meter.hz, ...resource }) };
  const rows = meter.rows().filter((r) => r.frame >= sinceFrame), gpu = new Map(meter.gpuRows().filter((g) => g.frame >= sinceFrame).map((g) => [g.frame, g]));
  const passes = new Map(meter.passes().map((p) => [p.frame, p.intervals]));
  const spans = [], T = 1000 / meter.hz;
  let id = sinceFrame * 256 + 1, d = 0;
  const late = {}, hist = { cpu: {}, gpu: {} };
  const count = (kind, f, ms) => { const h = hist[kind][f] ??= { count: 0, sum: 0, buckets: new Array(BOUNDS.length + 1).fill(0) }; h.count++; h.sum += ms; let k = 0; while (k < BOUNDS.length && ms > BOUNDS[k]) k++; h.buckets[k]++; };
  for (const r of rows) {
    const g = gpu.get(r.frame), spanId = hex(id++, 16), a = { "gradsim.frame": r.frame, "gradsim.pictures.late": r.late, "gradsim.late.charged_to": r.late ? r.blame : null };
    if (r.gap > 0) { d += due(r.gap, T).due; if (r.late) late[r.blame] = (late[r.blame] ?? 0) + r.late; }
    for (const f of FEATURES) { count("cpu", f, r.cpu[f]); if (r.cpu[f] >= 0.005) a[`gradsim.main_ms.${f}`] = r.cpu[f]; }
    if (g) { a["gradsim.gpu_ms"] = g.busy; a["gradsim.split"] = g.split; for (const f of FEATURES) { count("gpu", f, g.gpu[f]); if (g.gpu[f] >= 0.005) a[`gradsim.gpu_ms.${f}`] = g.gpu[f]; } }
    spans.push({ traceId: session, spanId, name: "frame", kind: 1, startTimeUnixNano: ns(r.at), endTimeUnixNano: ns(r.at + r.main), attributes: attrs(a), status: r.late ? { code: 2, message: `${r.late} late` } : {} });
    const iv = passes.get(r.frame);
    if (g && iv) {
      const parent = hex(id++, 16), t0 = r.at + r.main;
      spans.push({ traceId: session, spanId: parent, parentSpanId: spanId, name: "gpu", kind: 1, startTimeUnixNano: ns(t0), endTimeUnixNano: ns(t0 + g.span), attributes: attrs({ "gradsim.clock": "laid from the end of the frame's main-thread work" }) });
      for (const [name, b, e] of iv) spans.push({ traceId: session, spanId: hex(id++, 16), parentSpanId: parent, name, kind: 1, startTimeUnixNano: ns(t0 + b), endTimeUnixNano: ns(t0 + e) });
    }
  }
  const start = ns(rows[0]?.at ?? 0), end = ns(rows.at(-1)?.at ?? 0), at = { startTimeUnixNano: start, timeUnixNano: end };
  const sum = (points) => ({ aggregationTemporality: 1, isMonotonic: true, dataPoints: points.map(([a, n]) => ({ attributes: attrs(a), ...at, asInt: String(n) })) });
  const histogram = (kind) => ({ aggregationTemporality: 1, dataPoints: Object.entries(hist[kind]).map(([f, h]) => ({ attributes: attrs({ "gradsim.feature": f }), ...at, count: String(h.count), sum: h.sum, bucketCounts: h.buckets.map(String), explicitBounds: BOUNDS })) });
  const gauge = (points) => ({ dataPoints: points.filter(([, v]) => v !== null && v !== undefined).map(([a, v]) => ({ attributes: attrs(a), timeUnixNano: end, asDouble: v })) });
  const F = meter.features(1), S = meter.slo.state();
  const metrics = [
    { name: "gradsim.pictures.due", unit: "{picture}", sum: sum([[{}, d]]) },
    { name: "gradsim.pictures.late", unit: "{picture}", sum: sum(Object.entries(late).map(([who, n]) => [{ "gradsim.charged_to": who }, n])) },
    { name: "gradsim.feature.gpu.duration", unit: "ms", histogram: histogram("gpu") },
    { name: "gradsim.feature.main.duration", unit: "ms", histogram: histogram("cpu") },
    { name: "gradsim.feature.gpu.memory", unit: "By", gauge: gauge(F.rows.map((r) => [{ "gradsim.feature": r.id }, r.memory.bytes])) },
    { name: "gradsim.memory", unit: "By", gauge: gauge([[{ "gradsim.kind": "js heap" }, memory?.heap], [{ "gradsim.kind": "wasm" }, memory?.wasm]]) },
    { name: "gradsim.burn_rate", unit: "1", gauge: gauge(S.windows.flatMap((w) => [[{ "gradsim.window": w.name + " long" }, w.long], [{ "gradsim.window": w.name + " short" }, w.short]])) },
  ];
  const scope = { name: "gradsim.recorder", version: "1" };
  return { traces: { resourceSpans: [{ resource: res, scopeSpans: [{ scope, spans }] }] }, metrics: { resourceMetrics: [{ resource: res, scopeMetrics: [{ scope, metrics }] }] }, lastFrame: rows.at(-1)?.frame ?? sinceFrame - 1 };
}

/** On the local machine only (flight-page.js): post what is new to this origin's /v1/traces and /v1/metrics every `everyMs`. */
export function postOtlp(meter, { everyMs = 5000, memory = () => null, resource = {}, fetcher = fetch } = {}) {
  const session = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => hex(b, 2)).join("");
  let since = 0, busy = false;
  return setInterval(async () => {
    if (busy || meter.frame < since) return;
    busy = true;
    const o = exportOtlp(meter, { session, timeOrigin: performance.timeOrigin, sinceFrame: since, memory: memory(), resource });
    try {
      const send = (path, body) => fetcher(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), referrerPolicy: "no-referrer" }).then((r) => { if (!r.ok) throw new Error(r.status); });
      await send("/v1/traces", o.traces); await send("/v1/metrics", o.metrics); since = o.lastFrame + 1;
    } catch { /* the next turn sends it again, as far back as the recorder still holds */ } finally { busy = false; }
  }, everyMs);
}
