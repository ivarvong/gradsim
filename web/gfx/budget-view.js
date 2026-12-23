// The live view of the frame budget (Menu, Graphics, "Frame budget", or ?budget=1; off by default): every feature's GPU
// and main-thread time against its budget, its GPU memory, who the late pictures were charged to, and how fast the error
// budget burns. Its own canvas over the page, drawn four times a second, so looking does not cost a frame. Numbers are
// medians over the last 10 s of frames. "~" marks GPU time divided from a shared pass by shares, not measured per feature.
import { labelOf } from "./frame-budget.js";

const W = 452, ROW = 15, PAD = 10;
const INK = "#e8f1f5", DIM = "#8fa3ad", OK = "#5fb3d9", OVER = "#ff7a59", TRACK = "rgba(255,255,255,.10)";
const f1 = (x) => (x === null || x === undefined ? "-" : x < 9.95 ? x.toFixed(2) : x.toFixed(1));

/** The view's content as data, for the canvas and the tests. Pure. */
export function budgetLines(meter, heap = null) {
  const F = meter.features(meter.hz * 10), S = meter.slo.state(), B = meter.budget, [fast, slow] = S.windows;
  const blamed = F.rows.map((r) => ({ who: labelOf(r.id), late: r.late })).concat({ who: "Outside the game", late: F.outside }, { who: "Not measured", late: F.unmeasured }).filter((x) => x.late > 0).sort((a, b) => b.late - a.late);
  const total = blamed.reduce((s, x) => s + x.late, 0);
  const rows = F.rows.map((r) => ({ ...r, label: labelOf(r.id), score: Math.max((r.gpu.p50 ?? 0) / Math.max(r.gpu.budget, 0.05), (r.cpu.p50 ?? 0) / Math.max(r.cpu.budget, 0.05), r.memory.bytes / Math.max(r.memory.budget, 1e6)) }))
    .filter((r) => r.score > 0.005).sort((a, b) => b.score - a.score);
  return {
    title: `${B.tier} at ${B.rate}: ${f1(B.gpuMs)} ms of GPU, ${f1(B.cpuMs)} ms of main thread`,
    onTime: S.onTime === null ? "No pictures counted yet" : `${(S.onTime * 100).toFixed(S.onTime > 0.999 ? 2 : 1)} % of pictures on time (${S.due - S.late} of ${S.due})`,
    burn: `burn ${fast.short.toFixed(1)} now, ${fast.long.toFixed(1)} over 30 s, ${slow.long.toFixed(1)} over 2 min; budget left ${Math.max(0, S.budgetLeft * 100).toFixed(0)} %`,
    firing: S.windows.filter((w) => w.firing).map((w) => w.name),
    frame: { gpu: F.busy, cpu: F.main, estimated: F.estimated },
    rows, blamed: blamed.slice(0, 3).map((x) => ({ ...x, share: x.late / total })), unowned: F.unowned,
    memory: { gpu: F.rows.reduce((s, r) => s + r.memory.bytes, 0), heap: heap?.heap ?? null, wasm: heap?.wasm ?? null },
    cost: meter.cost(), samples: F.samples,
  };
}

/** Draw `L` (budgetLines) on a 2D context in CSS pixels, from the top left. Returns the height used. */
export function drawBudget(ctx, L) {
  const font = (size, weight = 400) => { ctx.font = `${weight} ${size}px system-ui, -apple-system, "Segoe UI", sans-serif`; };
  const text = (t, x, y, color = INK, align = "left", max) => { ctx.fillStyle = color; ctx.textAlign = align; ctx.fillText(t, x, y, max); };
  const h = heightOf(L);
  ctx.clearRect(0, 0, W, h); ctx.fillStyle = "rgba(6,11,17,.88)"; ctx.fillRect(0, 0, W, h);
  ctx.textBaseline = "alphabetic";
  let y = PAD + 11;
  font(12, 600); text(L.onTime, PAD, y, L.firing.length ? OVER : INK); y += 15;
  font(11); text(L.burn, PAD, y, L.firing.length ? OVER : DIM); y += 15;
  text(L.title, PAD, y, DIM); y += 20;
  const G = 178, C = 296, M = W - PAD, bar = 40;
  font(10, 600); text("Feature", PAD, y, DIM); text("GPU ms", G, y, DIM); text("Main thread ms", C, y, DIM); text("GPU MB", M, y, DIM, "right"); y += 5;
  // A bar's full track is twice the budget, so the budget is its middle and an overrun is seen as one.
  const gauge = (x, v, b, mark = "") => {
    const over = v !== null && v > b && v > 0.05, k = v === null ? 0 : Math.min(1, v / Math.max(b, 0.02) / 2);
    ctx.fillStyle = TRACK; ctx.fillRect(x, y + 5, bar, 6);
    ctx.fillStyle = over ? OVER : OK; ctx.fillRect(x, y + 5, bar * k, 6);
    ctx.fillStyle = DIM; ctx.fillRect(x + bar / 2, y + 3, 1, 10);
    font(10, over ? 600 : 400); text(`${mark}${f1(v)}`, x + bar + 37, y + 12, over ? OVER : INK, "right"); font(9); text(`/ ${f1(b)}`, x + bar + 41, y + 12, DIM);
  };
  const mark = L.frame.estimated > 0.02 ? "~" : "";
  font(10, 600); text("Whole frame", PAD, y + 12); gauge(G, L.frame.gpu.p50, L.frame.gpu.budget); gauge(C, L.frame.cpu.p50, L.frame.cpu.budget); font(10, 600); text((L.memory.gpu / 1e6).toFixed(0), M, y + 12, INK, "right"); y += ROW + 2;
  const shared = new Set(["terrain", "vegetation", "surface", "scenery", "aircraft"]);
  for (const r of L.rows) {
    font(10); text(r.label, PAD, y + 12, INK, "left", G - PAD - 8);
    gauge(G, r.gpu.p50, r.gpu.budget, shared.has(r.id) ? mark : ""); gauge(C, r.cpu.p50, r.cpu.budget);
    const over = r.memory.bytes > r.memory.budget && r.memory.bytes > 1e6;
    font(10, over ? 600 : 400); text((r.memory.bytes / 1e6).toFixed(0), M, y + 12, over ? OVER : INK, "right");
    y += ROW;
  }
  y += 12; font(10);
  text(L.blamed.length ? "Late pictures: " + L.blamed.map((b) => `${b.who} ${(b.share * 100).toFixed(0)} %`).join(", ") : "No late pictures", PAD, y, INK, "left", W - 2 * PAD); y += 14;
  text(`JS heap ${L.memory.heap === null ? "not told by this browser" : (L.memory.heap / 1e6).toFixed(0) + " MB"}, flight core ${L.memory.wasm === null ? "-" : (L.memory.wasm / 1e6).toFixed(0) + " MB"}. Recording costs ${((L.cost.perFrameMs ?? 0) * 1000).toFixed(0)} µs a frame.`, PAD, y, DIM, "left", W - 2 * PAD);
  if (L.unowned.length) { y += 14; text("GPU passes without a budget: " + L.unowned.join(", "), PAD, y, OVER, "left", W - 2 * PAD); }
  return h;
}
const heightOf = (L) => PAD + 11 + 15 + 15 + 20 + 5 + ROW + 2 + L.rows.length * ROW + 12 + 14 + (L.unowned.length ? 14 : 0) + PAD;
export const VIEW_WIDTH = W;

export function createBudgetView(meter, { heap = () => null, everyMs = 250 } = {}) {
  const canvas = document.createElement("canvas"), ctx = canvas.getContext("2d");
  Object.assign(canvas.style, { position: "fixed", left: "max(8px, env(safe-area-inset-left))", top: "max(52px, env(safe-area-inset-top))", zIndex: 15, pointerEvents: "none", borderRadius: "6px", display: "none", maxWidth: "calc(100vw - 16px)" });
  canvas.setAttribute("aria-label", "Frame budget: what each feature spends against its budget");
  document.body.append(canvas);
  let timer = 0, shown = false;
  function draw() {
    const L = budgetLines(meter, heap()), h = heightOf(L), dpr = Math.min(2, globalThis.devicePixelRatio || 1);
    if (canvas.width !== W * dpr || canvas.height !== Math.round(h * dpr)) { canvas.width = W * dpr; canvas.height = Math.round(h * dpr); canvas.style.width = W + "px"; }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0); drawBudget(ctx, L);
  }
  return {
    get shown() { return shown; },
    show(on) { shown = on; canvas.style.display = on ? "" : "none"; clearInterval(timer); if (on) { draw(); timer = setInterval(draw, everyMs); } },
  };
}
