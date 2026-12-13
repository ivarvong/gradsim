// The /validation page: the table the gate writes (validation.json), its history across core builds (history.json),
// the scoreboard by dimension, and "fly this row" (fly.js) on the shipped core. Plain DOM; state in the fragment.
import { filterRows, countsOf, subsystemsOf, toleranceUsed, historyOf, sparkPath, readState, writeState, fmt, OUTCOME_LABEL, changedSince } from "./data.js";
import { flyTape } from "./fly.js";

const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const KIND_NOTE = {
  MEASURED: "a measurement, or a figure published from tests or surveys",
  DERIVED: "computed from a stated law, formula or model",
  CHOSEN: "a criterion this project chose",
  ILLUSTRATIVE: "not data",
};
const PLANE = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 13h7l3 6h2l-1.6-6H19l2 2h1l-1-3.5L22 8h-1l-2 2h-5.6L15 4h-2l-3 6H3z" fill="currentColor"/></svg>`;

let table, history, state, wasmPromise;
const tapeCache = new Map();

async function main() {
  const [t, h] = await Promise.all([
    fetch("/validation/validation.json").then((r) => { if (!r.ok) throw new Error("validation.json: HTTP " + r.status); return r.json(); }),
    fetch("/validation/history.json").then((r) => (r.ok ? r.json() : null)).catch(() => null),
  ]);
  table = t;
  history = h;
  state = readState(location.hash);
  drawStamp();
  drawSuites();
  $("#main").innerHTML = `
    <section aria-labelledby="sb-h"><h2 id="sb-h">Scoreboard</h2>
      <p class="sub">Twelve dimensions of the simulator. Each shows its validation rows and the metrics measured for it; a grey
      metric is planned and not measured yet. Other tracks of the project add their measurements here (<a href="https://github.com/ivarvong/gradsim/blob/main/docs/validation.md">the metric format</a>).</p>
      <div id="board" class="board"></div></section>
    <section aria-labelledby="t-h"><h2 id="t-h">The table</h2>
      <p class="sub">Open a row for its source documents, the line of the test that declared it, its value across builds
      and, for flights, a button that flies it again here, on the same core, and reads the same number.</p>
      <div id="changes"></div>
      <div class="controls" id="controls"></div>
      <p class="showing" id="showing"></p>
      <div id="rows"></div></section>
    <section aria-labelledby="n-h"><h2 id="n-h">How to read it</h2><div class="notes" id="notes"></div></section>`;
  drawBoard();
  drawChanges();
  drawControls();
  drawRows();
  drawNotes();
  addEventListener("hashchange", () => { state = readState(location.hash); syncControls(); drawSuites(); drawRows(); });
}

function drawStamp() {
  const g = table.generated, c = table.counts;
  const commit = `https://github.com/${g.repo}/commit/${g.commit}`;
  $("#stamp").innerHTML = `
    <span>Core build <b>${esc(g.core_build)}</b></span>
    <span>Commit <a href="${esc(commit)}"><b>${esc(g.commit.slice(0, 10))}</b></a></span>
    <span>Committed <b>${esc(g.date.slice(0, 10))}</b></span>
    <span><b>${c.total}</b> rows: <b>${c.PASS}</b> pass, <b>${c.MISS}</b> miss, <b>${c.CALIBRATION + c.CALIBRATION_OFF}</b> calibration</span>
    <span><b>${c.recalled}</b> with a recalled reference</span>
    <span><b>${c.flyable}</b> you can fly</span>` +
    (g.dirty.length ? `<p class="warn-note">Generated from a working tree with uncommitted changes to ${esc(g.dirty.join(", "))}: their links go to main, not to this commit.</p>` : "");
}

function bar(c) {
  const t = c.total || 1, w = (n) => ((n / t) * 100).toFixed(2) + "%";
  return `<div class="bar" role="img" aria-label="${c.PASS} pass, ${c.MISS} miss, ${c.CALIBRATION} calibration"><i class="p" style="width:${w(c.PASS)}"></i><i class="m" style="width:${w(c.MISS)}"></i><i class="c" style="width:${w(c.CALIBRATION)}"></i></div>`;
}

function drawSuites() {
  const el = $("#suites");
  el.innerHTML = table.suites.map((s) => {
    const c = countsOf(table.rows.filter((r) => r.suite === s.id));
    if (!c.total) return "";
    return `<button class="suite" data-suite="${esc(s.id)}" aria-pressed="${state.suite === s.id}">
      <span class="name">${esc(s.title)}</span>
      <span class="nums"><span class="p"><b>${c.PASS}</b>pass</span><span class="m"><b>${c.MISS}</b>miss</span><span class="c"><b>${c.CALIBRATION}</b>calib.</span></span>
      ${bar(c)}
      <span class="foot">${c.total} rows${c.recalled ? ` · ${c.recalled} recalled` : ""}${c.fly ? ` · ${c.fly} to fly` : ""}</span></button>`;
  }).join("");
  el.onclick = (e) => {
    const b = e.target.closest(".suite");
    if (!b) return;
    setState({ suite: state.suite === b.dataset.suite ? "" : b.dataset.suite, subsystem: "" });
    $("#t-h")?.scrollIntoView({ behavior: "smooth" });
  };
}

function metricValue(m) {
  if (m.status === "PENDING" || m.value === null || m.value === undefined) return "not measured";
  return `${fmt(m.value)}${m.unit ? (m.unit === "%" ? " %" : " " + m.unit) : ""}`;
}

function drawBoard() {
  $("#board").innerHTML = table.scoreboard.map((d) => {
    const c = { total: d.rows.total, PASS: d.rows.PASS, MISS: d.rows.MISS, CALIBRATION: d.rows.CALIBRATION };
    const metrics = d.metrics.map((m) => `<div class="metric ${m.status === "PENDING" ? "pending" : ""}">
        <span class="t">${esc(m.title)}</span><span class="v">${esc(metricValue(m))}</span>
        <span class="s">${esc(m.status === "PENDING" ? "planned: " + (m.reference?.source?.text ?? "") : `${m.kind}${m.better ? `, ${m.better} is better` : ""}; ${m.measured_by?.script ?? ""}`)}</span></div>`).join("");
    return `<article class="dim"><h3>${esc(d.title)}${c.total ? `<button data-dimension="${esc(d.dimension)}">${c.total} rows</button>` : ""}</h3>
      <p class="what">${esc(d.what)}</p>
      ${c.total ? `<div class="rowsline">${bar(c)}<span>${c.PASS} / ${c.MISS} / ${c.CALIBRATION}</span></div>` : `<div class="rowsline">No validation rows yet.</div>`}
      ${metrics}</article>`;
  }).join("");
  $("#board").onclick = (e) => {
    const b = e.target.closest("button[data-dimension]");
    if (!b) return;
    setState({ dimension: b.dataset.dimension, suite: "", subsystem: "" });
    $("#t-h").scrollIntoView({ behavior: "smooth" });
  };
}

function drawChanges() {
  const ch = changedSince(history);
  if (!ch.length) return;
  const byId = new Map(table.rows.map((r) => [r.id, r]));
  $("#changes").innerHTML = `<p class="warn-note">Changed outcome since the previous core build: ${ch.map((c) => `<a href="#row=${encodeURIComponent(c.id)}">${esc(byId.get(c.id)?.item ?? c.id)}</a> (${esc(c.from)} to ${esc(c.to)})`).join("; ")}.</p>`;
}

function drawControls() {
  const el = $("#controls");
  el.innerHTML = `
    <div class="chips" role="group" aria-label="Outcome" id="oc"></div>
    <select id="sub" aria-label="Subsystem"></select>
    <input type="search" id="q" placeholder="Search items, sources, tests" aria-label="Search">
    <label class="tog"><input type="checkbox" id="rec"> Recalled only</label>
    <label class="tog"><input type="checkbox" id="fly"> Flyable only</label>`;
  el.addEventListener("click", (e) => {
    const b = e.target.closest(".chip");
    if (b) setState({ outcome: b.dataset.outcome });
  });
  $("#sub").onchange = (e) => setState({ subsystem: e.target.value });
  $("#q").oninput = (e) => setState({ query: e.target.value }, true);
  $("#rec").onchange = (e) => setState({ recalled: e.target.checked });
  $("#fly").onchange = (e) => setState({ fly: e.target.checked });
  syncControls();
}

function syncControls() {
  const scope = filterRows(table.rows, { suite: state.suite, dimension: state.dimension });
  const c = countsOf(scope);
  $("#oc").innerHTML = [["", "All", c.total], ["PASS", "Pass", c.PASS], ["MISS", "Miss", c.MISS], ["CALIBRATION", "Calibration", c.CALIBRATION]]
    .map(([o, label, n]) => `<button class="chip ${o ? "o-" + o : ""}" data-outcome="${o}" aria-pressed="${state.outcome === o}">${label}<span class="n">${n}</span></button>`).join("");
  $("#sub").innerHTML = `<option value="">All subsystems</option>` + subsystemsOf(scope).map((s) => `<option value="${esc(s.name)}" ${s.name === state.subsystem ? "selected" : ""}>${esc(s.name)} (${s.n})</option>`).join("");
  if ($("#q").value !== state.query) $("#q").value = state.query;
  $("#rec").checked = state.recalled;
  $("#fly").checked = state.fly;
}

function setState(patch, quiet = false) {
  state = { ...state, ...patch, row: patch.row ?? "" };
  const h = writeState(state);
  history_replace(h);
  if (!quiet) syncControls();
  else { const c = countsOf(filterRows(table.rows, { suite: state.suite, dimension: state.dimension })); void c; }
  drawSuites();
  drawRows();
}
function history_replace(h) { window.history.replaceState(null, "", h || location.pathname + location.search); }

function gauge(r) {
  const u = toleranceUsed(r);
  if (u === null) return `<span class="gauge" aria-hidden="true"></span>`;
  const pos = Math.min(u, 1.33) * 75;
  const cls = r.outcome.startsWith("CALIBRATION") ? "cal" : u > 1 ? "out" : "";
  return `<span class="gauge" title="Error uses ${fmt(u * 100, 3)} % of the tolerance"><i class="${cls}" style="left:${pos.toFixed(1)}%"></i></span>`;
}

function val(q) {
  if (q.bool !== undefined) return q.bool ? "yes" : "no";
  if (q.value === null) return esc(q.text);
  return `${esc(fmt(q.value))}${q.unit ? " " + esc(q.unit) : ""}`;
}

function rowHtml(r) {
  const label = OUTCOME_LABEL[r.outcome] ?? r.outcome;
  return `<details class="row" id="${esc(r.id)}" data-id="${esc(r.id)}"><summary>
    <span class="badge ${r.outcome}">${esc(label)}</span>
    <span class="item"><span class="t">${esc(r.item)}</span><span class="tags"><span class="tag">${esc(r.kind)}</span>${r.recalled ? `<span class="tag recalled">Recalled</span>` : ""}${r.fly ? `<span class="tag fly">Fly this row</span>` : ""}</span></span>
    <span class="num ref" title="Reference">${val(r.reference)}</span>
    <span class="num mea" title="Measured">${val(r.measured)}</span>
    <span class="tol" title="Tolerance">${esc(r.tolerance.text === "equal" ? "equal" : "± " + r.tolerance.text)}</span>
    ${gauge(r)}
    <span class="flyme">${r.fly ? PLANE : ""}</span>
  </summary><div class="more"></div></details>`;
}

function drawRows() {
  const rows = filterRows(table.rows, state);
  $("#showing").textContent = `Showing ${rows.length} of ${table.rows.length} rows` + (state.dimension ? ` in ${table.dimensions.find((d) => d.id === state.dimension)?.title ?? state.dimension}` : "") + ".";
  if (!rows.length) { $("#rows").innerHTML = `<p class="empty">No row matches. Clear a filter.</p>`; return; }
  const head = `<div class="head" aria-hidden="true"><span>Outcome</span><span>Item</span><span class="r">Reference</span><span class="r">Measured</span><span class="r">Tolerance</span><span>Used</span><span></span></div>`;
  let html = "";
  for (const s of table.suites) {
    const mine = rows.filter((r) => r.suite === s.id);
    if (!mine.length) continue;
    const c = countsOf(mine);
    html += `<div class="group-h"><h3>${esc(s.title)}</h3><span class="cnt">${c.total} rows · ${c.PASS} pass · ${c.MISS} miss · ${c.CALIBRATION} calibration</span></div>${head}`;
    for (const sub of subsystemsOf(mine)) {
      html += `<div class="sub-h">${esc(sub.name)}</div>` + mine.filter((r) => r.subsystem === sub.name).map(rowHtml).join("");
    }
  }
  const el = $("#rows");
  el.innerHTML = html;
  el.ontoggle = null;
  el.addEventListener("toggle", onToggle, true);
  if (state.row) {
    const d = document.getElementById(state.row);
    if (d) { d.open = true; d.scrollIntoView({ block: "center" }); }
  }
}

function onToggle(e) {
  const d = e.target;
  if (!(d instanceof HTMLDetailsElement) || !d.open) return;
  const more = d.querySelector(".more");
  if (more.dataset.filled) return;
  more.dataset.filled = "1";
  const r = table.rows.find((x) => x.id === d.dataset.id);
  more.innerHTML = detailHtml(r);
  const b = more.querySelector("[data-fly]");
  if (b) b.onclick = () => fly(r, more.querySelector(".flybox"));
}

function detailHtml(r) {
  const docs = r.source.documents.map((d) => `<li>${d.url ? `<a href="${esc(d.url)}" rel="noopener">${esc(d.title)}</a>` : esc(d.title)}${d.recalled ? ` <span class="tag recalled">recalled</span>` : ""}
      <span class="meta">${d.file ? `Kept in the repository: <a href="https://github.com/${esc(table.generated.repo)}/blob/${esc(table.generated.commit)}/${esc(d.file)}">${esc(d.file)}</a>` : "Not kept in the repository."}${d.sha256 ? `, SHA-256 <span class="mono">${esc(d.sha256)}</span>.` : ""}${d.note ? ` ${esc(d.note[0].toUpperCase() + d.note.slice(1))}.` : ""}</span></li>`).join("");
  const hist = historyOf(history, r.id);
  const values = hist.map((x) => (typeof x.value === "number" ? x.value : null));
  const spark = values.filter((v) => v !== null).length > 1 ? `<svg class="spark" width="220" height="40" viewBox="0 0 220 40" role="img" aria-label="Measured value across ${hist.length} builds"><path d="${sparkPath(values, 220, 40)}"/></svg>` : "";
  const histList = hist.slice(-6).reverse().map((x) => `<div><span class="mono">${esc(x.build)}</span> ${esc(x.date.slice(0, 10))}: ${esc(fmt(x.value))} <span class="badge ${esc(x.outcome)}" style="padding:2px 4px;font-size:9.5px">${esc(OUTCOME_LABEL[x.outcome] ?? x.outcome)}</span></div>`).join("");
  const t = r.test;
  const u = toleranceUsed(r);
  return `<section>
      <h4>Source</h4><p>${esc(r.source.text)}</p>
      ${r.source.locators.length ? `<p class="cap" style="text-transform:none;letter-spacing:0">Where in it: ${esc(r.source.locators.join("; "))}</p>` : ""}
      <ul class="docs">${docs || "<li>No document recognised in the source text.</li>"}</ul>
      <h4>Value kind</h4><p><b>${esc(r.kind)}</b>: ${esc(KIND_NOTE[r.kind] ?? "")}.</p><p class="cap" style="text-transform:none;letter-spacing:0">Why this kind: ${esc(r.kind_basis)}.</p>
    </section>
    <section>
      <h4>Comparison</h4>
      <dl class="kv"><dt>Reference</dt><dd>${esc(r.reference.text)}</dd><dt>Measured</dt><dd>${esc(r.measured.text)}</dd>
        <dt>Tolerance</dt><dd>${esc(r.tolerance.text)}${r.tolerance.relative ? " of the reference" : ""}</dd>
        ${u !== null ? `<dt>Error</dt><dd>${esc(fmt(u * 100, 3))} % of the tolerance</dd>` : ""}
        <dt>Outcome</dt><dd>${esc(OUTCOME_LABEL[r.outcome])}${r.outcome.startsWith("CALIBRATION") ? ": the model was fitted to this figure, so it is not evidence" : ""}</dd></dl>
      <h4>Test code</h4>
      ${t ? `<p><a href="${esc(t.url)}"><span class="mono">${esc(t.file)}:${t.line}</span></a>${t.fn ? ` in <span class="mono">${esc(t.fn)}</span>` : ""}</p>` : "<p>Not located.</p>"}
      <h4>Across builds</h4>${spark}${histList || "<p>One build so far.</p>"}
    </section>
    ${r.fly ? `<div class="flybox"><h4>Fly this row</h4>
      <p>The test flew this on the native core and recorded every control it held. Your browser flies the same controls on the
      shipped WebAssembly core (build ${esc(table.generated.core_build)}), reads the value the same way, and checks the flight's
      fingerprint against the one the test recorded.</p>
      <button class="btn" data-fly>Fly it here</button><div class="progress" hidden><i></i></div><div class="out"></div></div>` : ""}`;
}

function loadWasm() {
  wasmPromise ??= fetch(new URL("sim.wasm", location.origin + "/")).then((r) => { if (!r.ok) throw new Error("sim.wasm: HTTP " + r.status); return r.arrayBuffer(); });
  return wasmPromise;
}

async function fly(r, box) {
  const btn = box.querySelector("[data-fly]"), prog = box.querySelector(".progress"), out = box.querySelector(".out");
  btn.disabled = true;
  prog.hidden = false;
  out.innerHTML = "";
  const started = performance.now();
  try {
    let tape = tapeCache.get(r.fly.tape);
    if (!tape) {
      tape = await fetch("/validation/" + r.fly.tape).then((x) => { if (!x.ok) throw new Error(r.fly.tape + ": HTTP " + x.status); return x.json(); });
      tapeCache.set(r.fly.tape, tape);
    }
    const wasm = await loadWasm();
    const trace = ["agl", "calibrated_airspeed", "runway_along"];
    const res = await flyTape(tape, wasm, {
      trace, every: 30, yieldEvery: 1800,
      onProgress: (done, total) => { prog.firstElementChild.style.width = ((done / total) * 100).toFixed(1) + "%"; },
      pause: () => new Promise((ok) => setTimeout(ok, 0)),
    });
    const secs = ((performance.now() - started) / 1000).toFixed(1);
    const mine = res.readings.find((x) => x.item === r.item);
    const flew = ((res.tick - tape.start.tick) / tape.hz).toFixed(1);
    const same = res.same ? `<span class="ok">The same flight, bit for bit.</span>` : `<span class="bad">A different flight.</span>`;
    out.innerHTML = `<p class="verdict">${same} ${flew} s of flight (${(res.tick - tape.start.tick).toLocaleString()} ticks) in ${secs} s on core ${esc(res.build)}.
        Final fingerprint here <span class="mono">${esc(res.fingerprint)}</span>, recorded by the test <span class="mono">${esc(res.expected)}</span>.</p>
      ${mine ? `<p class="verdict">Measured here: <b>${esc(fmt(mine.value, 8))}</b>${r.measured.unit ? " " + esc(r.measured.unit) : ""}; the test: <b>${esc(fmt(mine.recorded, 8))}</b>${r.measured.unit ? " " + esc(r.measured.unit) : ""}; difference ${esc(fmt(mine.diff, 3))}
        ${Math.abs(mine.diff) <= 1e-9 * Math.max(1, Math.abs(mine.recorded)) ? `<span class="ok">(the same number)</span>` : `<span class="bad">(not the same)</span>`}. Reference ${val(r.reference)}, tolerance ${esc(r.tolerance.text)}.</p>` : ""}
      ${plot(res, tape, mine ? tape.readings.find((x) => x.item === r.item) : null)}`;
    if (res.build !== table.generated.core_build) out.insertAdjacentHTML("beforeend", `<p class="warn-note">The page loaded core ${esc(res.build)}; the table is for ${esc(table.generated.core_build)}.</p>`);
  } catch (e) {
    out.innerHTML = `<p class="verdict"><span class="bad">Could not fly it:</span> ${esc(e.message)}</p>`;
  } finally {
    btn.disabled = false;
    btn.textContent = "Fly it again";
    prog.hidden = true;
  }
}

/** Height above the ground (ft) and calibrated airspeed (kt) against time, with the reading's ticks marked. */
function plot(res, tape, reading) {
  const S = res.trace.samples;
  if (S.length < 2) return "";
  const W = 640, H = 214, L = 52, R = 52, T = 12, B = 38;
  const t0 = tape.start.tick, hz = tape.hz;
  const xs = S.map((s) => (s[0] - t0) / hz), alt = S.map((s) => s[1] / 0.3048), kt = S.map((s) => s[2] / 0.514444);
  const x = (v) => L + ((v - xs[0]) / (xs[xs.length - 1] - xs[0] || 1)) * (W - L - R);
  const scale = (arr) => { let lo = Math.min(...arr), hi = Math.max(...arr); if (hi - lo < 1e-9) { lo -= 1; hi += 1; } return [lo, hi, (v) => T + (1 - (v - lo) / (hi - lo)) * (H - T - B)]; };
  const [alo, ahi, ya] = scale(alt), [klo, khi, yk] = scale(kt);
  const line = (arr, y) => arr.map((v, i) => `${i ? "L" : "M"}${x(xs[i]).toFixed(1)},${y(v).toFixed(1)}`).join("");
  const marks = (reading?.terms ?? []).map((t) => { const tx = x((t.tick - t0) / hz); return `<line class="mk" x1="${tx.toFixed(1)}" x2="${tx.toFixed(1)}" y1="${T}" y2="${H - B}"/>`; }).join("");
  return `<svg class="plot" viewBox="0 0 ${W} ${H}" role="img" aria-label="Height above ground and calibrated airspeed during the flight">
    <line class="ax" x1="${L}" x2="${W - R}" y1="${H - B}" y2="${H - B}"/>
    <path class="l1" d="${line(alt, ya)}"/><path class="l2" d="${line(kt, yk)}"/>${marks}
    <text x="4" y="${T + 8}">${fmt(ahi, 4)} ft</text><text x="4" y="${H - B}">${fmt(alo, 4)} ft</text>
    <text x="${W - R + 4}" y="${T + 8}">${fmt(khi, 3)} kt</text><text x="${W - R + 4}" y="${H - B}">${fmt(klo, 3)} kt</text>
    <text x="${L}" y="${H - B + 14}">0 s</text><text x="${W - R}" y="${H - B + 14}" text-anchor="end">${fmt(xs[xs.length - 1] - xs[0], 3)} s</text>
    <text x="${L}" y="${H - 4}" style="fill:var(--cyan)">height above ground (ft, left)</text><text x="${L + 210}" y="${H - 4}" style="fill:var(--magenta)">calibrated airspeed (kt, right)</text>${marks ? `<text x="${L + 440}" y="${H - 4}">dashed: where the test read it</text>` : ""}
  </svg>`;
}

function drawNotes() {
  const flyable = table.rows.filter((r) => r.fly).length;
  $("#notes").innerHTML = `
    <div><h3>Outcomes</h3><p><b>Pass</b>: within the tolerance stated in the test before the run. <b>Miss</b>: outside it, kept in
      the table on purpose; each test asserts its declared outcome, so a pass that turns into a miss (or the reverse) stops the
      build until the table is brought up to date. <b>Calibration</b>: the model was fitted to this figure; it shows the fit
      holds and is not evidence.</p>
      <p>The gauge shows how much of the tolerance the error uses; the tick is the edge.</p></div>
    <div><h3>Value kinds</h3><ul>${Object.entries(KIND_NOTE).map(([k, v]) => `<li><b>${k}</b>: ${esc(v)}.</li>`).join("")}</ul>
      <p>A reference marked <b>recalled</b> is a figure the project could not find in a document it holds; it is from memory and unverified until a source replaces it.</p></div>
    <div><h3>Fly this row</h3><p>${flyable} rows come from flights the Rust tests record control by control: stalls, the spin,
      landings and short-field take-offs. Your browser flies them again on the shipped core, reads the value the way the test
      did and compares the flight's fingerprint with the one the test recorded natively.</p>
      <p>Not yet flyable: flights the tests fly outside a session (the performance tests step the airframe directly), flights
      whose value is an average over many ticks (spin rate, crab angle, turbulence statistics), the SR-71's flights, and every
      row that is not a flight (atmosphere, engine and propeller tables, derivatives, the sky, the world). The tests fly at
      First Flight Airport over level ground, which no page region holds, so a row opens here, not in the flight page.</p></div>
    <div><h3>Where the numbers come from</h3><p>check.sh runs the tests, collects every <code>VALIDATION</code> line with the file and
      line that declared it, and writes <a href="/validation/validation.json">validation.json</a> and
      <a href="/validation/history.json">history.json</a> (one entry per core build). No server computes anything: these are
      static files committed with the core they describe. Formats: <a href="/validation/validation.schema.json">validation</a>,
      <a href="/validation/metric.schema.json">metric</a>.</p></div>`;
}

main().catch((e) => { $("#main").innerHTML = `<p class="empty">Could not load the table: ${esc(e.message)}</p>`; });
