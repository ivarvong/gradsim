// A CPU profile and an allocation profile from the DevTools protocol (Profiler.stop, HeapProfiler.stopSampling), and a
// Chrome trace, read by feature (web/gfx/frame-budget.data.js "code"). Pure; tested in test/baseline.test.mjs.
import { featureOfSource } from "../web/gfx/frame-budget.js";

const NATIVE = { "(garbage collector)": "garbage collection", "(program)": "browser", "(idle)": "idle", "(root)": null };

/**
 * Self time by feature from a CPU profile. Time in the browser's own functions (WebGPU calls, array methods) goes to the
 * nearest caller of ours. Returns { ms: {feature: ms}, total (ms, idle left out), top: [{ name, feature, ms }] }.
 */
export function cpuByFeature(profile, top = 12) {
  const nodes = new Map(profile.nodes.map((n) => [n.id, n])), owner = new Map(), self = new Map(), ms = {}, fn = new Map();
  for (const n of profile.nodes) for (const c of n.children ?? []) nodes.get(c).parent = n.id;
  const ownerOf = (id) => {
    if (owner.has(id)) return owner.get(id);
    const n = nodes.get(id), f = n.callFrame, own = f.url ? featureOfSource(f.url) ?? "other" : NATIVE[f.functionName] ?? (n.parent === undefined ? "browser" : ownerOf(n.parent));
    owner.set(id, own); return own;
  };
  profile.samples.forEach((id, i) => self.set(id, (self.get(id) ?? 0) + profile.timeDeltas[i] / 1000));
  let total = 0;
  for (const [id, t] of self) {
    const who = ownerOf(id), f = nodes.get(id).callFrame;
    if (who === "idle") continue;
    ms[who] = (ms[who] ?? 0) + t; total += t;
    const k = `${f.functionName || "(anonymous)"} ${f.url ? f.url.replace(/^.*\//, "") + ":" + (f.lineNumber + 1) : ""}`.trim(), e = fn.get(k) ?? { name: k, feature: who, ms: 0 };
    e.ms += t; fn.set(k, e);
  }
  return { ms, total, top: [...fn.values()].sort((a, b) => b.ms - a.ms).slice(0, top) };
}

/** Bytes by feature from a sampling heap profile (everything allocated while it ran, when collected objects were included). */
export function bytesByFeature(profile, top = 12) {
  const bytes = {}, fn = [];
  let total = 0;
  (function walk(n, owner) {
    const f = n.callFrame, who = f.url ? featureOfSource(f.url) ?? "other" : owner;
    if (n.selfSize) { bytes[who] = (bytes[who] ?? 0) + n.selfSize; total += n.selfSize; fn.push({ name: `${f.functionName || "(anonymous)"} ${f.url ? f.url.replace(/^.*\//, "") + ":" + (f.lineNumber + 1) : ""}`.trim(), feature: who, bytes: n.selfSize }); }
    for (const c of n.children ?? []) walk(c, who);
  })(profile.head, "browser");
  return { bytes, total, top: fn.sort((a, b) => b.bytes - a.bytes).slice(0, top) };
}

/** Garbage collection pauses in a Chrome trace: { count, totalMs, longestMs, major }. */
export function gcPauses(events) {
  const gc = events.filter((e) => e.ph === "X" && (e.name === "MinorGC" || e.name === "MajorGC")), ms = gc.map((e) => (e.dur ?? 0) / 1000);
  return { count: gc.length, totalMs: ms.reduce((a, b) => a + b, 0), longestMs: Math.max(0, ...ms), major: gc.filter((e) => e.name === "MajorGC").length };
}
