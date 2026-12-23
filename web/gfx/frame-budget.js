// What every feature may spend (gfx/frame-budget.data.js), and whose each GPU pass is. Pure; tested in
// test/frame-budget.test.mjs. The recorder (gfx/recorder.js), the live view, the checks and the Mac baseline all read
// a feature's budget here, so there is one number for each.
import DATA from "./frame-budget.data.js";

export { DATA };
/** Feature ids, in the file's order; the recorder's arrays are indexed by this. */
export const FEATURES = Object.keys(DATA.features);
export const INDEX = Object.fromEntries(FEATURES.map((id, i) => [id, i]));
export const labelOf = (id) => DATA.features[id]?.label ?? id;

const byPass = new Map(), byDrawer = new Map();
for (const [id, f] of Object.entries(DATA.features)) { for (const p of f.passes) byPass.set(p, id); for (const d of f.drawers ?? []) byDrawer.set(d, id); }
const SHARED = new Set(DATA.shared.passes);

/**
 * Whose a GPU pass is: a feature's id, "shared" (drawn by several: gbuffer, shadow0-3), or null when nobody has claimed
 * it, which fails the checks. `modules`: the renderer's moduleNames(), for the passes named by position ("gb:m1").
 */
export function featureOfPass(name, modules = []) {
  if (byPass.has(name)) return byPass.get(name);
  if (SHARED.has(name)) return "shared";
  const m = /^(?:gb|sh\d|shB):(.+)$/.exec(name);
  if (!m) return /^shB\d:s\d+$/.test(name) ? "shared" : null;
  const slot = /^m(\d)$/.exec(m[1]);
  // world/ registers without a name: moduleNames() answers "m0" for it.
  const drawer = slot ? modules[+slot[1]] ?? null : m[1];
  if (drawer === null) return null;
  return byDrawer.get(slot && drawer === m[1] ? "world" : drawer) ?? null;
}

/** The feature whose code a source path is ("web/lab/hero/veg/grass.js" -> "vegetation"): the longest match wins. */
export function featureOfSource(path) {
  const p = String(path).replace(/[?#].*$/, "").replace(/\.[0-9a-f]{12}(?=\.(js|wasm)$)/, "").replace(/^.*?\/(?:web|code)\//, "").replace(/^[a-z]+:\/\/[^/]*\//, "");
  let best = null, n = 0;
  for (const [id, f] of Object.entries(DATA.features)) for (const c of f.code) if (c.length > n && (c.endsWith("/") ? p.startsWith(c) : p === c || p.endsWith("/" + c))) { best = id; n = c.length; }
  return best;
}

/** The nearest rate the file has a budget for that is at least `hz` (60 for a 60 or 50 Hz target, 120 for 90 to 144). */
export const rateFor = (hz) => (hz <= 45 ? 30 : hz <= 75 ? 60 : 120);

/**
 * The budget of one session: { tier, rate, frameMs, gpuMs, cpuMs, gpu: {id: ms}, cpu: {id: ms}, memory: {id: {gpuMB, jsMB}} }.
 * medium and low are derived from high by DATA.tiers.rule.
 */
export function budgetFor({ tier = "high", hz = 60, vehicle = "c172" } = {}) {
  const T = DATA.tiers[tier];
  if (!T) throw new Error("no budget for tier " + tier);
  let rate = rateFor(hz);
  if (!T.rates.includes(rate)) rate = T.rates.reduce((a, b) => (Math.abs(b - rate) < Math.abs(a - rate) ? b : a));
  const frame = DATA.frame[rate], own = DATA.gpu[tier]?.[rate], base = own ?? DATA.gpu.high[rate];
  const over = (tier === "ultra" ? null : DATA.vehicles[vehicle]?.gpu?.[rate]) ?? {}, s2 = own ? 1 : T.scale * T.scale;
  const gpu = {}, F = DATA.gpu.fixed;
  for (const id of FEATURES) gpu[id] = round((over[id] ?? base[id]) * (F[id] + (1 - F[id]) * s2));
  return { tier, rate, vehicle, frameMs: frame.frameMs, gpuMs: frame.gpuMs, cpuMs: frame.cpuMs, gpu, cpu: { ...(DATA.cpu[rate] ?? DATA.cpu[60]) }, memory: DATA.memory.features ?? {} };
}
const round = (x) => Math.round(x * 1000) / 1000;
const sum = (o) => Object.values(o).reduce((a, b) => a + b, 0);

/**
 * GPU time by pass without counting anything twice, from [name, begin, end] in ms. Passes overlap: Apple's tiler starts
 * a pass's vertices while the pass before is shading, and independent passes run side by side. So a pass is charged how
 * far it moves the end of the frame's work, end - max(begin, latest end so far), taking passes by their end. The
 * charges add up to the time the GPU was busy. Returns { busy, span, charge: {pass: ms} }: span - busy is GPU time that
 * no clocked pass covers (a pass without timestamps, or waiting).
 */
export function chargePasses(intervals) {
  const charge = {};
  let reach = 0, busy = 0, start = Infinity;
  for (const [name, b, e] of [...intervals].sort((x, y) => x[2] - y[2])) {
    const ms = Math.max(0, e - Math.max(b, reach));
    reach = Math.max(reach, e); if (b < start) start = b; busy += ms; charge[name] = (charge[name] ?? 0) + ms;
  }
  return { busy, span: intervals.length ? reach - start : 0, charge };
}

/**
 * Charges by pass -> by feature, into `out` (one number per feature, FEATURES order; allocated when absent). Shared
 * passes are divided by `shares` ({feature: 0..1}). Returns { out, busy, span, shared (ms divided by shares, not measured
 * per feature), unowned: [passes nobody claims] }.
 */
export function chargeFeatures(intervals, { modules = [], shares = DATA.shared.shares, out = new Float64Array(FEATURES.length) } = {}) {
  const { busy, span, charge } = chargePasses(intervals), unowned = [];
  out.fill(0);
  let shared = 0;
  for (const name in charge) {
    const f = featureOfPass(name, modules);
    if (f === "shared") shared += charge[name];
    else if (f === null) unowned.push(name);
    else out[INDEX[f]] += charge[name];
  }
  if (shared > 0) for (const id in shares) out[INDEX[id]] += shared * shares[id];
  return { out, busy, span, shared, unowned };
}

/** A split frame's shares of the shared passes, for the frames that are not split; null when it had none. */
export function sharesOf(intervals, modules = []) {
  const { charge } = chargePasses(intervals), out = {};
  let total = 0;
  for (const name in charge) {
    if (!/^(gb|sh\d):/.test(name)) continue;
    const f = featureOfPass(name, modules);
    if (f && f !== "shared") { out[f] = (out[f] ?? 0) + charge[name]; total += charge[name]; }
  }
  if (!(total > 0)) return null;
  for (const id in out) out[id] /= total;
  return out;
}

/** Everything wrong with the file, as sentences; empty when it is sound. `passes`: the renderer's PASSES. */
export function problems(passes = [], data = DATA) {
  const bad = [], ids = Object.keys(data.features);
  const table = (what, t, limit) => {
    for (const id of ids) if (!(t?.[id] >= 0)) bad.push(`${what}: no budget for "${id}"`);
    for (const id in t ?? {}) if (!ids.includes(id)) bad.push(`${what}: "${id}" is not a feature`);
    const s = sum(t ?? {});
    if (s > limit + 1e-6) bad.push(`${what}: the features add up to ${s.toFixed(2)} ms, over the ${limit} ms the frame leaves`);
  };
  for (const [tier, T] of Object.entries(data.tiers)) {
    if (tier === "rule") continue;
    for (const rate of T.rates) if (data.gpu[tier]?.[rate] || tier === "high" || tier === "ultra") table(`GPU ${tier} at ${rate}`, data.gpu[tier]?.[rate], data.frame[rate].gpuMs);
  }
  for (const [v, o] of Object.entries(data.vehicles)) for (const rate in o.gpu) table(`GPU high at ${rate} with the ${v}`, { ...data.gpu.high[rate], ...o.gpu[rate] }, data.frame[rate].gpuMs);
  for (const rate of [60, 120]) table(`CPU at ${rate}`, data.cpu[rate], data.frame[rate].cpuMs);
  for (const id of ids) {
    if (!(data.gpu.fixed[id] >= 0 && data.gpu.fixed[id] <= 1)) bad.push(`fixed: no share for "${id}"`);
    const m = data.memory.features?.[id];
    for (const k of ["gpuMB", "jsMB"]) if (!(m?.[k] >= 0)) bad.push(`memory: no ${k} for "${id}"`);
  }
  const shares = sum(data.shared.shares);
  if (Math.abs(shares - 1) > 1e-6) bad.push(`shared: the shares add up to ${shares}`);
  // Two modules are registered today (world/, veg/); the slots after them are spare names no pass uses.
  for (const p of passes) if (!/:m[2-9]$/.test(p) && featureOfPass(p, ["m0", "veg"]) === null) bad.push(`GPU pass "${p}" belongs to no feature`);
  return bad;
}
