// The checkride in the flight page: the mission's briefing, the guidance while flying (what is asked now and the
// tolerance cues), and the debrief (the score card, a timeline to scrub, each deviation a jump of the replay to that
// instant, the verifiable link, and the coach's "what would have fixed it"). Everything that scores lives in
// scorer.js; this file draws and wires. The flight page calls it through a few hooks (flight-page.js: `checkride?.`).
//
// host: { core, logText() (the sealed log of the flight flown), replayAt(text, tick, checkpoints), pause(on),
//         openBrief(title, lines), restart(), secondCore() (a fresh core with the terrain: the ghost's) }
// The frame asks `ghost(tick, toScene)` for the coach's corrected flight as a second aircraft (ghost.js).
import { missionById } from "./missions.js";
import { createScorer, deviations, digest } from "./scorer.js";
import { sampler, TRACE_FIELDS } from "./flight.js";
import { encodeLink, linkText } from "./link.js";
import { COACHED } from "./coach.js";
import { createGhost } from "./ghost.js";
import { FT, KT } from "./acs.js";

const CHECKPOINT = 240, TRACE = 12;

const CSS = `
#crGuide { position: fixed; left: 10px; top: calc(env(safe-area-inset-top, 0px) + 64px); z-index: 30; max-width: 280px;
  background: rgba(12,16,22,.78); color: #e8edf2; font: 12px/1.35 system-ui, sans-serif; border-radius: 8px; padding: 8px 10px; pointer-events: auto; }
#crGuide b { font-weight: 600; } #crGuide .acs { color: #8fa3b8; font-size: 11px; }
#crGuide .cue { display: grid; grid-template-columns: 34px 1fr auto; gap: 6px; align-items: center; margin-top: 3px; font-variant-numeric: tabular-nums; }
#crGuide .bar { height: 6px; background: #2a3440; border-radius: 3px; position: relative; }
#crGuide .bar i { position: absolute; top: -2px; width: 3px; height: 10px; border-radius: 1px; }
#crGuide button, #crDebrief button { font: inherit; background: #2d3b4a; color: #e8edf2; border: 0; border-radius: 6px; padding: 5px 9px; cursor: pointer; }
#crDebrief { position: fixed; inset: 0; z-index: 60; background: rgba(8,11,15,.94); color: #e8edf2; font: 13px/1.4 system-ui, sans-serif;
  overflow: auto; padding: 18px max(16px, env(safe-area-inset-right)) 40px max(16px, env(safe-area-inset-left)); display: none; }
#crDebrief.open { display: block; } #crDebrief h1 { font-size: 18px; margin: 0 0 4px; } #crDebrief h2 { font-size: 14px; margin: 16px 0 4px; }
#crDebrief table { border-collapse: collapse; width: 100%; max-width: 980px; } #crDebrief td { padding: 3px 6px; border-top: 1px solid #222c36; vertical-align: top; }
#crDebrief .pass { color: #7fd49b; } #crDebrief .fail { color: #ff8a7a; } #crDebrief .na { color: #8fa3b8; }
#crDebrief .dev { cursor: pointer; text-decoration: underline dotted; } #crDebrief .row { display: flex; gap: 8px; flex-wrap: wrap; margin: 8px 0; align-items: center; }
#crDebrief canvas { position: static; inset: auto; touch-action: auto; width: 100%; max-width: 980px; height: 190px; background: #10161d; border-radius: 6px; cursor: crosshair; display: block; }
#crDebrief .note { color: #8fa3b8; font-size: 12px; } #crDebrief code { font-size: 11px; color: #b9c7d6; word-break: break-all; }
#crDebrief .verified { color: #7fd49b; font-weight: 600; } #crDebrief .unverified { color: #ffcf6e; font-weight: 600; }
#crDebrief .advice { margin: 4px 0 2px; padding-left: 16px; } #crDebrief .advice li { margin: 2px 0; }
#crStrip { position: fixed; left: 50%; transform: translateX(-50%); bottom: calc(env(safe-area-inset-bottom, 0px) + 10px); z-index: 31; width: min(760px, calc(100vw - 20px));
  background: rgba(12,16,22,.82); border-radius: 8px; padding: 6px 8px; display: none; color: #e8edf2; font: 11px system-ui, sans-serif; }
#crStrip canvas { position: static; inset: auto; touch-action: none; display: block; width: 100%; height: 92px; cursor: pointer; }
`;

const fmt = (v, unit) => v === null || v === undefined ? "–" : typeof v === "boolean" ? (v ? "yes" : "no") : typeof v === "number" ? `${Math.abs(v) >= 100 ? Math.round(v) : v.toFixed(1)}${unit ? " " + unit : ""}` : String(v);
const band = (c) => c.lo === null && c.hi === null ? "" : c.lo === null ? `≤ ${fmt(c.hi, c.unit)}` : c.hi === null ? `≥ ${fmt(c.lo, c.unit)}` : `${fmt(c.lo)} to ${fmt(c.hi, c.unit)}`;
const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids.filter((k) => k !== null && k !== undefined)); return e; };
const seconds = (tick) => `${Math.floor(tick / 120 / 60)}:${String(Math.floor(tick / 120) % 60).padStart(2, "0")}`;

export function createCheckride(host, { missionId = null, hash = "" } = {}) {
  const style = el("style", { textContent: CSS });
  document.head.appendChild(style);
  const guide = el("div", { id: "crGuide" }), sheet = el("div", { id: "crDebrief" });
  guide.style.display = "none";
  document.body.append(guide, sheet);
  let worker = null, jobs = 0;
  const pending = new Map();
  const work = (msg, onProgress) => new Promise((resolve, reject) => {
    worker ??= new Worker(new URL("./worker.js", import.meta.url), { type: "module" });
    worker.onmessage = ({ data }) => { const p = pending.get(data.id); if (!p) return; if (data.progress !== undefined && data.ok === undefined && !data.error) return p.onProgress?.(data); pending.delete(data.id); data.error ? p.reject(new Error(data.error)) : p.resolve(data); };
    const id = ++jobs; pending.set(id, { resolve, reject, onProgress }); worker.postMessage({ id, ...msg });
  });

  let mission = missionId ? missionById(missionId) : null;
  let scorer = null, read = null, trace = [], checkpoints = [], samples = [], debriefed = false, lastGuide = 0;
  // The coach's corrected flight as a second aircraft, and the split timeline under the replay (yours above, the
  // corrected below, one playhead).
  const ghost = createGhost(() => host.secondCore());
  const strip = el("div", { id: "crStrip" }), stripCanvas = el("canvas");
  strip.append(stripCanvas);
  document.body.append(strip);
  let stripData = null, stripDrawn = 0;
  const link = linkText(hash);

  const api = {
    get mission() { return mission; },
    /** In reset: the mission's start ({ place, scenario }) or null for a free flight. */
    start() { return mission ? { place: { ...mission.place }, scenario: mission.scenario } : null; },
    /** After the core is initialised for a new flight. */
    started() {
      if (!mission) return;
      scorer = createScorer(mission); read = sampler(host.core); trace = []; checkpoints = []; samples = []; debriefed = false;
      sheet.classList.remove("open"); ghost.clear(); strip.style.display = "none";
      api.tick();
    },
    /** After each live tick: the scorer's sample; checkpoints for the debrief's replay; the debrief when it is over. */
    tick() {
      if (!scorer || debriefed) return;
      const s = read(); scorer.push(s); samples.push(s);
      if (s.tick % TRACE === 0) trace.push([s.tick, s.altitude_msl / FT, s.agl / FT, s.indicated_airspeed / KT, s.roll * 180 / Math.PI, s.heading * 180 / Math.PI, s.vertical_speed / FT * 60, s.runway_along, s.runway_across]);
      if (s.tick % CHECKPOINT === 0) checkpoints.push({ tick: s.tick, blob: host.core.saveState() });
      const now = performance.now();
      if (now - lastGuide > 150) { lastGuide = now; drawGuide(scorer.now(s)); }
      if (scorer.done) { debriefed = true; setTimeout(() => finish(), 600); }
    },
    briefing() {
      if (!mission) return false;
      host.openBrief(mission.title, [...mission.briefing, "Graded: " + createScorer(mission).tasks.map((t) => t.title).join(" · ") + ". The box at the top left says what is asked now."]);
      return true;
    },
    /**
     * For the frame: the corrected flight's aircraft at the replay's tick (ghost.js's pose), or null. Also moves the
     * split timeline's playhead.
     */
    ghost(tick, toScene) {
      if (!ghost.active) return null;
      const g = ghost.at(tick, toScene);
      const now = performance.now();
      if (stripData && now - stripDrawn > 100) { stripDrawn = now; drawStrip(stripCanvas, stripData, tick); }
      return g;
    },
    /**
     * Replay the pilot's flight (`d`: { logText, trace, checkpoints }) with the corrected one (`f`: the coach's { log,
     * startState (null: flown to the stretch here), stretch, trace }) as the ghost, from three seconds into the stretch.
     */
    async showGhost(d, f, at = f.stretch[0] + 360) {
      debriefed = true; guide.style.display = "none";
      await ghost.load(f.log, f.startState ?? null, f.stretch[0]);
      stripData = { mine: d.trace.filter((x) => x[0] >= f.stretch[0] - 360 && x[0] <= f.stretch[1]), fixed: f.trace, span: [Math.max(0, f.stretch[0] - 360), f.stretch[1]], logText: d.logText, checkpoints: d.checkpoints ?? [] };
      strip.style.display = "block";
      host.replayAt(d.logText, at, d.checkpoints ?? []);
      drawStrip(stripCanvas, stripData, at);
    },
    /** A verifiable link in the address: verify it (in the background) and show its debrief. True when there is one. */
    verifyHash() {
      if (!link) return false;
      verify();
      return true;
    },
  };

  async function verify() {
      host.pause(true); debriefed = true; guide.style.display = "none";
      openSheet([el("h1", {}, "Checkride link"), el("p", { className: "note" }, "Replaying the flight on the core build that flew it and scoring it again, here in your browser…")]);
      try {
        const v = await work({ job: "verify", text: link }, (p) => setNote(`Replaying… ${Math.round((p.progress ?? 0) * 100)}%`));
        if (!v.result) return openSheet([el("h1", {}, "Checkride link"), el("p", { className: "unverified" }, "Not verified"), el("p", {}, v.why)]);
        mission = missionById(v.missionId);
        showDebrief({ result: v.result, digest: v.digest, trace: v.trace, logText: v.logText, verification: v, checkpoints: [] });
      } catch (err) { openSheet([el("h1", {}, "Checkride link"), el("p", { className: "unverified" }, "Could not verify: " + err.message)]); }
  }

  function drawGuide(now) {
    guide.style.display = "block";
    if (now.done) { guide.replaceChildren(el("b", {}, "Checkride complete"), el("div", { className: "acs" }, "Debrief follows.")); return; }
    const kids = [el("div", {}, el("b", {}, now.title), " · ", now.phase ?? ""), el("div", { className: "acs" }, `${now.acs} · FAA-S-ACS-6C`)];
    for (const c of now.cues ?? []) {
      const lo = c.lo ?? c.now - 10, hi = c.hi ?? c.now + 10, span = (hi - lo) || 1, pad = span * 0.5;
      const x = (v) => Math.max(0, Math.min(100, ((v - (lo - pad)) / (span + 2 * pad)) * 100));
      const ok = (c.lo === null || c.lo === undefined || c.now >= c.lo) && (c.hi === null || c.hi === undefined || c.now <= c.hi);
      const bar = el("div", { className: "bar" });
      const zone = el("i"); zone.style.cssText = `left:${x(lo)}%; width:${x(hi) - x(lo)}%; height:6px; top:0; background:#2f6b48`;
      const mark = el("i"); mark.style.cssText = `left:calc(${x(c.now)}% - 1px); background:${ok ? "#7fd49b" : "#ff8a7a"}`;
      bar.append(zone, mark);
      kids.push(el("div", { className: "cue" }, el("span", {}, c.label), bar, el("span", {}, fmt(c.now, c.unit))));
    }
    kids.push(el("div", { className: "row" }, el("button", { textContent: "End and debrief", onclick: () => { debriefed = true; finish(); } })));
    guide.replaceChildren(...kids);
  }

  let noteEl = null;
  const setNote = (t) => { if (noteEl) noteEl.textContent = t; };
  function openSheet(kids) { noteEl = kids.find((k) => k.className === "note") ?? null; sheet.replaceChildren(...kids); sheet.classList.add("open"); }

  async function finish() {
    host.pause(true);
    guide.style.display = "none";
    const result = scorer.result(), logText = host.logText();
    showDebrief({ result, digest: await digest(result), trace, logText, checkpoints, samples, verification: null });
  }

  /** The debrief sheet. `d`: { result, digest, trace, logText, checkpoints, verification }. */
  function showDebrief(d) {
    const r = d.result, devs = deviations(r);
    let corrected = null;
    const jump = (tick) => { sheet.classList.remove("open"); host.replayAt(d.logText, Math.max(0, tick - 360), d.checkpoints); back.style.display = "block"; };
    const canvas = el("canvas");
    const draw = () => drawTimeline(canvas, d.trace, devs, r, corrected?.trace ?? null);
    canvas.addEventListener("click", (e) => { const b = canvas.getBoundingClientRect(), end = d.trace.at(-1)?.[0] ?? 1; jump(Math.round(((e.clientX - b.left) / b.width) * end)); });
    const head = [
      el("h1", {}, mission?.title ?? r.mission),
      el("div", {}, el("span", { className: r.pass ? "pass" : "fail" }, r.pass ? "PASS" : r.crash ? "CRASHED" : "NOT YET"), ` · ${r.passed} of ${r.graded} graded criteria · scorer v${r.scorer} · result digest `, el("code", {}, d.digest.slice(0, 16))),
    ];
    if (d.verification) head.push(el("p", { className: d.verification.status === "verified" ? "verified" : "unverified" }, d.verification.status === "verified" ? "✓ Verified" : "Not verified: " + d.verification.status), el("p", { className: "note" }, d.verification.why + (d.verification.seconds ? ` (${d.verification.seconds.toFixed(1)} s here)` : "")));
    const actions = el("div", { className: "row" });
    const linkOut = el("div", { className: "note" });
    if (!d.verification) actions.append(el("button", { textContent: "Copy verifiable link", onclick: async () => {
      const text = await encodeLink(d.logText, mission, r, d.digest);
      const url = `${location.origin}${location.pathname}?mission=${mission.id}#c=${text}`;
      try { await navigator.clipboard.writeText(url); linkOut.textContent = `Copied: ${url.length.toLocaleString()} characters. Opening it replays this flight and scores it again.`; }
      catch { linkOut.replaceChildren("Copy this: ", el("code", {}, url)); }
    } }));
    actions.append(el("button", { textContent: "Fly it again", onclick: () => { sheet.classList.remove("open"); back.style.display = "none"; host.restart(mission?.id); } }));
    actions.append(el("button", { textContent: "Close", onclick: () => { sheet.classList.remove("open"); back.style.display = "block"; } }));
    const kids = [...head, actions, linkOut, el("h2", {}, "Timeline"), el("p", { className: "note" }, "Altitude (ft) and indicated airspeed (kt). Red marks are deviations; click anywhere to watch the replay from there."), canvas];
    if (devs.length) {
      kids.push(el("h2", {}, "Deviations"));
      const t = el("table");
      for (const v of devs) t.append(el("tr", {}, el("td", { className: "dev", textContent: seconds(v.tick), onclick: () => jump(v.tick) }), el("td", {}, v.title), el("td", {}, v.label), el("td", { className: "fail" }, fmt(v.value, v.unit)), el("td", { className: "na" }, v.acs ?? "")));
      kids.push(t);
    }
    for (const [ti, task] of r.tasks.entries()) {
      kids.push(el("h2", {}, `${task.title} — `, el("span", { className: task.status === "pass" ? "pass" : task.status === "fail" ? "fail" : "na" }, task.status.toUpperCase()), el("span", { className: "na" }, `  ${task.acs}`)));
      const t = el("table");
      for (const c of task.criteria) {
        const fix = c.pass === false && COACHED.includes(c.id) && mission
          ? el("button", { textContent: "What would have fixed it?", onclick: (e) => coach(e.target, c, ti) }) : null;
        t.append(el("tr", {},
          el("td", { className: c.pass === null ? "na" : c.pass ? "pass" : "fail" }, c.pass === null ? "–" : c.pass ? "PASS" : "FAIL"),
          el("td", {}, c.label, c.note ? el("div", { className: "note" }, c.note) : null),
          el("td", {}, c.min !== null ? `${fmt(c.min)} to ${fmt(c.max, c.unit)}` : fmt(c.value, c.unit)),
          el("td", { className: "na" }, band(c)),
          el("td", { className: c.worst && c.worst.tick >= 0 ? "dev" : "na", textContent: c.worst && c.worst.tick >= 0 ? seconds(c.worst.tick) : "", onclick: () => c.worst?.tick >= 0 && jump(c.worst.tick) }),
          el("td", { className: "na" }, `${c.kind === "reading" ? "gradsim's reading of " : ""}${c.acs ?? "–"}${c.page ? ", p. " + c.page : ""}`),
          el("td", {}, fix)));
      }
      kids.push(t);
    }
    kids.push(el("p", { className: "note" }, "Tolerances: FAA-S-ACS-6C, Private Pilot – Airplane ACS (November 2023). “Reading” rows are gradsim's numeric reading of a qualitative standard; docs/checkride.md lists each."));
    openSheet(kids);
    requestAnimationFrame(draw);

    async function coach(button, c, taskIndex) {
      button.disabled = true; button.textContent = "Searching…";
      const t0 = performance.now();
      try {
        // A live flight's own saved states and samples go with the request (the coach starts at the stretch); a
        // verified link's are already in the worker.
        const msg = { job: "coach", logText: d.logText, mission: mission.id, result: r, criterion: c.id, taskIndex };
        if (d.samples?.length) Object.assign(msg, { checkpoints: d.checkpoints, samples: d.samples });
        const out = await work(msg, (p) => { button.textContent = p.phase ? `Replaying the flight once…` : `Searching… ${p.iteration ? "out of band " + p.iteration.violation.toFixed(1) : ""}`; });
        const f = out.fix, secs = (performance.now() - t0) / 1000;
        const row = button.parentElement;
        if (!f.after) { row.replaceChildren(el("span", { className: "note" }, f.reason ?? "No correction found.")); return; }
        const change = Object.entries(f.size).map(([k, v]) => `${k} ${(v * 100).toFixed(1)}%`).join(", ");
        const was = c.min !== null ? `${fmt(c.min)} to ${fmt(c.max, c.unit)}` : fmt(c.value, c.unit), now = f.after.min !== null ? `${fmt(f.after.min)} to ${fmt(f.after.max, c.unit)}` : fmt(f.after.value, c.unit);
        corrected = { log: f.log, trace: f.trace };
        const m = f.advice.measured, tm = f.timing;
        const measured = [Math.abs(m.pitchDeg) >= 0.05 ? `${m.pitchDeg >= 0 ? "+" : "−"}${Math.abs(m.pitchDeg).toFixed(1)}° pitch` : null, Math.abs(m.bankDeg) >= 0.05 ? `${m.bankDeg >= 0 ? "+" : "−"}${Math.abs(m.bankDeg).toFixed(1)}° bank` : null, Math.abs(m.rpm) >= 5 ? `${m.rpm >= 0 ? "+" : "−"}${Math.abs(m.rpm).toFixed(0)} rpm` : null].filter(Boolean).join(", ");
        const watch = async () => { sheet.classList.remove("open"); back.style.display = "block"; await api.showGhost(d, f); };
        row.replaceChildren(el("div", {},
          el("div", { className: f.fixed ? "pass" : "fail" }, f.fixed ? "Fixed: " : "Closer, not fixed: ", `${was} → ${now}`),
          el("ul", { className: "advice" }, ...f.advice.lines.map((l) => el("li", {}, l.text + "."))),
          el("div", { className: "note" }, `Flown, on average over the ${((f.stretch[1] - f.stretch[0]) / 120).toFixed(0)} s corrected: ${measured || "a change too small to name"}. Controls moved ${change} of travel (rms). ` +
            `${f.iterations} iterations (${tm.dual} with derivatives, ${tm.values} trials), ${secs.toFixed(1)} s, started from the saved state at ${seconds(tm.startedFrom)}. Replayed and rescored: ${f.verdict}.${f.newlyFailed.length ? " Now failing: " + f.newlyFailed.join(", ") + "." : ""}${f.unjudged?.length ? " Not judged (settled after the corrected stretch ends): " + f.unjudged.join(", ") + "." : ""}`),
          el("div", { className: "row" }, el("button", { textContent: "Watch it with the corrected flight as a ghost", onclick: watch }))));
        draw();
      } catch (err) { button.textContent = "Coach failed: " + err.message; }
    }
  }

  // While a debrief's replay plays: the way back to the debrief.
  const back = el("button", { textContent: "Back to the debrief", onclick: () => { host.pause(true); sheet.classList.add("open"); back.style.display = "none"; strip.style.display = "none"; ghost.clear(); } });
  // The split timeline: click to move both flights to that instant.
  stripCanvas.addEventListener("click", (e) => {
    if (!stripData) return;
    const b = stripCanvas.getBoundingClientRect(), [t0, t1] = stripData.span, tick = Math.round(t0 + ((e.clientX - b.left) / b.width) * (t1 - t0));
    host.replayAt(stripData.logText, tick, stripData.checkpoints);
  });
  back.style.cssText = "position:fixed; right:12px; top:calc(env(safe-area-inset-top, 0px) + 54px); z-index:31; display:none; font:13px system-ui; background:#2d3b4a; color:#e8edf2; border:0; border-radius:6px; padding:6px 10px";
  document.body.append(back);
  return api;
}

/** The split timeline under the ghost's replay: yours (above) and the corrected flight (below), altitude and airspeed, one playhead. */
function drawStrip(canvas, d, tick) {
  const dpr = devicePixelRatio || 1, w = canvas.clientWidth, h = canvas.clientHeight;
  if (canvas.width !== Math.round(w * dpr)) { canvas.width = w * dpr; canvas.height = h * dpr; }
  const g = canvas.getContext("2d");
  g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, w, h);
  const [t0, t1] = d.span, x = (t) => ((t - t0) / ((t1 - t0) || 1)) * w;
  const alt = TRACE_FIELDS.indexOf("alt"), ias = TRACE_FIELDS.indexOf("ias");
  const all = [...d.mine, ...d.fixed];
  const range = (i) => { const v = all.map((r) => r[i]); return [Math.min(...v), Math.max(...v)]; };
  const lanes = [{ rows: d.mine, top: 2, label: "Yours", colour: "#7fb8ff" }, { rows: d.fixed, top: h / 2 + 1, label: "Corrected (ghost)", colour: "#7fd49b" }];
  for (const L of lanes) {
    const hh = h / 2 - 4;
    g.fillStyle = "rgba(255,255,255,0.04)"; g.fillRect(0, L.top, w, hh);
    for (const [i, colour, dash] of [[alt, L.colour, []], [ias, "#ffd27f", [3, 2]]]) {
      const [lo, hi] = range(i), y = (v) => L.top + hh - 3 - ((v - lo) / ((hi - lo) || 1)) * (hh - 6);
      g.strokeStyle = colour; g.lineWidth = 1.4; g.setLineDash(dash); g.beginPath();
      L.rows.forEach((r, k) => (k ? g.lineTo(x(r[0]), y(r[i])) : g.moveTo(x(r[0]), y(r[i]))));
      g.stroke();
    }
    g.setLineDash([]); g.fillStyle = "#b9c7d6"; g.fillText(L.label, 4, L.top + 11);
  }
  g.fillStyle = "#8fa3b8"; g.fillText("altitude — · airspeed - -", w - 150, 13);
  g.fillStyle = "#ffffff"; g.fillRect(x(tick) - 1, 0, 2, h);
}

/** The timeline: altitude and airspeed against time, the deviations marked, and the corrected flight dashed. */
function drawTimeline(canvas, trace, devs, result, corrected) {
  const dpr = devicePixelRatio || 1, w = canvas.clientWidth, h = canvas.clientHeight;
  canvas.width = w * dpr; canvas.height = h * dpr;
  const g = canvas.getContext("2d"); g.scale(dpr, dpr);
  if (!trace?.length) return;
  const end = trace.at(-1)[0] || 1, x = (t) => (t / end) * w;
  const lanes = [{ i: TRACE_FIELDS.indexOf("alt"), top: 6, hgt: h / 2 - 12, colour: "#7fb8ff", label: "ALT ft" }, { i: TRACE_FIELDS.indexOf("ias"), top: h / 2 + 6, hgt: h / 2 - 12, colour: "#ffd27f", label: "IAS kt" }];
  for (const task of result.tasks) if (task.start >= 0) { g.fillStyle = "rgba(255,255,255,0.04)"; g.fillRect(x(task.start), 0, x((task.end >= 0 ? task.end : end) - task.start), h); }
  for (const L of lanes) {
    const vals = trace.map((r) => r[L.i]).concat(corrected ? corrected.map((r) => r[L.i]) : []);
    const lo = Math.min(...vals), hi = Math.max(...vals), y = (v) => L.top + L.hgt - ((v - lo) / ((hi - lo) || 1)) * L.hgt;
    const line = (rows, dash) => { g.setLineDash(dash); g.beginPath(); rows.forEach((r, k) => (k ? g.lineTo(x(r[0]), y(r[L.i])) : g.moveTo(x(r[0]), y(r[L.i])))); g.stroke(); };
    g.strokeStyle = L.colour; g.lineWidth = 1.5; line(trace, []);
    if (corrected) { g.strokeStyle = "#7fd49b"; line(corrected, [4, 3]); }
    g.setLineDash([]); g.fillStyle = "#8fa3b8"; g.font = "11px system-ui"; g.fillText(`${L.label} ${Math.round(lo)}–${Math.round(hi)}`, 6, L.top + 11);
  }
  g.fillStyle = "#ff6b5a";
  for (const d of devs) g.fillRect(x(d.tick) - 1, 0, 2, h);
}
