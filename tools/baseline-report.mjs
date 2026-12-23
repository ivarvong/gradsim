// One screen from a run of tools/baseline.py: 60 or not, 120 or not, and what is over by how much. With --against OLD it
// also compares two builds and exits 1 when the new one burns its error budget faster or a feature got dearer.
//   node tools/baseline-report.mjs out/baseline/latest.json [--against out/baseline/old.json]
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { FEATURES, budgetFor, labelOf } from "../web/gfx/frame-budget.js";
import { SLO, compareBurn } from "../web/gfx/slo.js";
import { bytesByFeature, cpuByFeature } from "./profile-features.mjs";

const n1 = (x) => (x === null || x === undefined ? "-" : x.toFixed(x < 9.95 ? 2 : 1));

/**
 * What the run says about one rate. `views`: { view: { features: {id: ms}, busy } } of GPU cost; `flight`: what the
 * recorder counted when that rate was asked for. Cost and delivery both have to hold: a frame that fits and is not
 * shown is not 120 fps, and neither is one that was shown while nothing hard was in view.
 */
export function verdict(rate, { views, flight, display, tier = "high", vehicle = "c172" }) {
  const B = budgetFor({ tier, hz: rate, vehicle });
  const costs = Object.entries(views).filter(([, v]) => v.features).map(([view, v]) => ({ view, busy: v.busy })).sort((a, b) => b.busy - a.busy), worst = costs[0] ?? null;
  const gpuFits = worst ? worst.busy <= B.gpuMs : null, cpuFits = flight?.main?.p95 == null ? null : flight.main.p95 <= B.cpuMs;
  const canShow = display >= rate * 0.95, onTime = flight?.slo?.onTime ?? null, shown = !canShow || onTime === null ? null : onTime >= SLO.objective;
  const parts = [gpuFits, cpuFits, shown];
  const answer = parts.includes(false) ? "NO" : parts.includes(null) ? "NOT KNOWN" : "YES";
  const why = [];
  if (worst) why.push(`the costliest view (${worst.view}) needs ${n1(worst.busy)} ms of GPU and the frame has ${n1(B.gpuMs)}`); else why.push("no GPU time was measured");
  if (cpuFits === false) why.push(`the main thread takes ${n1(flight.main.p95)} ms in its slowest twentieth and has ${n1(B.cpuMs)}`);
  if (shown !== null) why.push(`${(onTime * 100).toFixed(1)} % of pictures were on time (${(SLO.objective * 100).toFixed(0)} % wanted)`);
  else if (display === undefined) why.push("no flight was recorded, so nothing is known of pictures on time");
  else if (!canShow) why.push(`this display runs at ${Math.round(display)} Hz, so ${rate} could not be shown`);
  const over = [];
  for (const id of FEATURES) {
    let most = null;
    for (const [view, v] of Object.entries(views)) { const ms = v.features?.[id]; if (ms !== undefined && (most === null || ms > most.ms)) most = { view, ms }; }
    if (most && most.ms > B.gpu[id] && most.ms - B.gpu[id] >= 0.05) over.push({ id, side: "GPU", value: most.ms, budget: B.gpu[id], where: most.view });
    const c = flight?.rows?.find((r) => r.id === id)?.cpu.p50;
    if (c > B.cpu[id] && c - B.cpu[id] >= 0.05) over.push({ id, side: "main thread", value: c, budget: B.cpu[id], where: "flight" });
  }
  over.sort((a, b) => (b.value - b.budget) - (a.value - a.budget));
  return { rate, answer, why, over, budget: B };
}

/** GPU memory over its budget, by feature. */
export const memoryOver = (bytes, tier = "high") => { const M = budgetFor({ tier }).memory; return FEATURES.filter((id) => (bytes?.[id] ?? 0) / 1e6 > (M[id]?.gpuMB ?? 0) && (bytes?.[id] ?? 0) > 1e6).map((id) => ({ id, value: bytes[id] / 1e6, budget: M[id]?.gpuMB ?? 0 })); };

/** Did the recorder name what was planted? run.plants: [{ plant: "water:gpu:6", before, after }], ms on the planted line. */
export const selfCheck = (plants = []) => plants.map((p) => { const [id, side, ms] = p.plant.split(":"), rose = p.after - p.before; return { id, side, ms: +ms, rose, ok: rose > 0.6 * ms && rose < 1.6 * ms }; });

export function screen(run) {
  const L = [], q = [120, 60].map((r) => verdict(r, { views: run.views, flight: run.flights[r], display: run.display, vehicle: run.vehicle })), [v120, v60] = q;
  L.push(`gradsim frame baseline, ${run.date.slice(0, 10)}, ${run.commit}, ${run.gpu}, ${run.size.join("x")}, high tier`, "");
  for (const v of [v60, v120]) L.push(`${String(v.rate).padStart(3)} fps: ${v.answer}. ${v.why.join("; ").replace(/^./, (c) => c.toUpperCase())}.`);
  const failed = Object.entries(run.failed ?? {});
  if (failed.length) L.push("", ...failed.map(([step, why]) => `DID NOT RUN: ${step}: ${why}`));
  if (run.battery) L.push("", "This was on battery, where the Mac may slow down or show fewer pictures. Plug it in and run again before believing a NO.");
  if (run.contended) L.push("", "TREAT AS A CEILING: something else was using the GPU in " + run.contended.join(", ") + ". Close it and run again.");
  const w = [34, 12, 8, 8, 8, 8];
  const line = (...c) => c.map((x, i) => (i ? String(x).padStart(w[i]) : String(x).padEnd(w[i]))).join(" ").trimEnd();
  const rows = v120.over.map((o) => ({ ...o, at60: (o.side === "GPU" ? v60.budget.gpu : v60.budget.cpu)[o.id] }));
  L.push("", rows.length ? line("Over budget (ms, worst view)", "", "takes", "at 60", "at 120", "times") : "Every feature is inside its 120 fps budget.");
  for (const o of rows.slice(0, 12)) L.push(line(labelOf(o.id), o.side, n1(o.value), n1(o.at60) + (o.value > o.at60 ? "!" : ""), n1(o.budget) + "!", (o.value / o.budget).toFixed(1) + "x") + `  ${o.where}`);
  const mem = memoryOver(run.gpuBytes);
  const total = Object.values(run.gpuBytes ?? {}).reduce((a, b) => a + b, 0) / 1e6;
  L.push("", !run.gpuBytes ? "GPU memory: not counted." : `GPU memory: ${total.toFixed(0)} MB${mem.length ? "; over: " + mem.map((m) => `${labelOf(m.id)} ${m.value.toFixed(0)} of ${m.budget} MB`).join(", ") : ", every feature inside its budget"}.` + (run.memory ? ` JS heap ${(run.memory.heap / 1e6).toFixed(0)} MB, flight core ${(run.memory.wasm / 1e6).toFixed(0)} MB.` : ""));
  const f = run.flights[60] ?? run.flights[120];
  if (f) {
    const blamed = f.rows.map((r) => [labelOf(r.id), r.late]).concat([["outside the game", f.outside], ["not measured", f.unmeasured]]).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]), all = blamed.reduce((s, [, n]) => s + n, 0);
    L.push(`In flight at ${f.hz}: burn ${f.slo.burn.toFixed(1)} (1 spends the error budget exactly)${all ? "; late pictures charged to " + blamed.slice(0, 3).map(([who, n]) => `${who} ${(100 * n / all).toFixed(0)} %`).join(", ") : "; nothing late"}.`);
  }
  if (run.profile) {
    const c = cpuByFeature(run.profile.cpu), a = bytesByFeature(run.profile.heap), s = run.profile.seconds, by = (o, k) => Object.entries(o).sort((x, y) => y[1] - x[1]).slice(0, 3).map(([id, x]) => `${labelOf(id)} ${k(x)}`).join(", ");
    L.push(`Main thread, busiest: ${by(c.ms, (x) => (x / s / 10).toFixed(1) + " %")}.`, `Garbage: ${(a.total / 1e6 / s).toFixed(1)} MB/s, most from ${by(a.bytes, (x) => (x / 1e6 / s).toFixed(1))}` + (run.profile.gc ? `; ${run.profile.gc.count} collections in ${s} s, the longest ${run.profile.gc.longestMs.toFixed(1)} ms.` : "."));
  }
  const checks = selfCheck(run.plants);
  if (checks.length) L.push(`Self-check: ${checks.map((k) => `${k.ms} ms planted in ${labelOf(k.id)} (${k.side === "gpu" ? "GPU" : "main thread"}) read as ${n1(k.rose)}${k.ok ? "" : " WRONG"}`).join("; ")}.` + (checks.every((k) => k.ok) ? "" : " Do not trust the table above."));
  if (f?.cost) L.push(`Recording cost ${(f.cost.perFrameMs * 1000).toFixed(0)} µs a frame. GPU time no pass's clock covers: ${n1(Math.max(0, ...Object.values(run.views).map((v) => v.unclocked ?? 0)))} ms.`);
  const unowned = [...new Set(Object.values(run.views).flatMap((v) => v.unowned ?? []))];
  if (unowned.length) L.push("GPU passes without a budget: " + unowned.join(", "));
  return L.join("\n");
}

/** Does run `b` (new) spend more than run `a`? { worse: [sentences], notes: [sentences] }. A feature: over 10 % and 0.1 ms dearer in a view. */
export function compare(a, b) {
  const worse = [], notes = [];
  for (const rate of [60, 120]) {
    if (!a.flights[rate]?.blocks || !b.flights[rate]?.blocks) continue;
    const c = compareBurn(a.flights[rate].blocks, b.flights[rate].blocks);
    if (c.verdict === "worse") worse.push(`burn at ${rate} went from ${c.a.burn.toFixed(1)} to ${c.b.burn.toFixed(1)} (95 % sure of at least ${c.low.toFixed(1)} more)`);
    else notes.push(c.verdict === "too few" ? `burn at ${rate}: too short to compare (${c.a.blocks} and ${c.b.blocks} blocks of 5 s, ${c.need} needed: run both with --seconds ${c.need * 5})` : `burn at ${rate}: ${c.verdict} (${c.a.burn.toFixed(1)} to ${c.b.burn.toFixed(1)})`);
  }
  for (const view in b.views) for (const id of FEATURES) { const x = a.views[view]?.features?.[id], y = b.views[view].features?.[id]; if (x !== undefined && y > 1.1 * x && y - x > 0.1) worse.push(`${labelOf(id)} in ${view} went from ${n1(x)} to ${n1(y)} ms of GPU`); }
  for (const id of FEATURES) { const x = a.gpuBytes?.[id], y = b.gpuBytes?.[id]; if (x !== undefined && y > 1.1 * x && y - x > 5e6) worse.push(`${labelOf(id)} went from ${(x / 1e6).toFixed(0)} to ${(y / 1e6).toFixed(0)} MB of GPU memory`); }
  return { worse, notes };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const run = JSON.parse(readFileSync(process.argv[2], "utf8")), k = process.argv.indexOf("--against");
  console.log(screen(run));
  let bad = selfCheck(run.plants).some((c) => !c.ok);
  if (k > 0) {
    const old = JSON.parse(readFileSync(process.argv[k + 1], "utf8")), { worse, notes } = compare(old, run);
    console.log(`\nAgainst ${old.commit}: ${worse.length ? "WORSE" : "no worse"}`); for (const w of worse) console.log("  FAIL " + w); for (const n of notes) console.log("  " + n);
    bad ||= worse.length > 0;
  }
  process.exit(bad ? 1 : 0);
}
