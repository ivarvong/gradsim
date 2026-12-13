// The validation table as data: the gate's `VALIDATION | ...` lines in, web/validation/validation.json out.
// Pure functions (no file system): scripts/validation.mjs feeds them, test/validation-emit.test.mjs checks them.
// The line format, from the Rust, node and Python tests:
//   VALIDATION | item | reference | measured | tolerance | outcome | source | @ file:line
// where reference and measured are a number and a unit, or words; the `@ file:line` field is the line that
// declared the row (older lines without it are accepted, with no location).
import { DOCUMENTS, KIND_RULES, SUBSYSTEMS, SR71_SUBSYSTEMS, SUITES, DIMENSIONS, suiteOf } from "./sources.mjs";

export const SCHEMA = "gradsim.validation/1";
export const HISTORY_SCHEMA = "gradsim.validation-history/1";
export const METRIC_SCHEMA = "gradsim.metric/1";
const OUTCOMES = new Set(["PASS", "MISS", "CALIBRATION", "CALIBRATION (off)"]);

/** A number and what follows it ("51.00 kt" -> { value: 51, unit: "kt" }); words stay words (value null). */
export function parseQuantity(text) {
  const t = String(text).trim();
  const m = /^([-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)\s*(.*)$/.exec(t);
  if (!m) return { text: t, value: null, unit: "" };
  const v = Number(m[1]);
  if (m[2] === "true" || m[2] === "false") return { text: t, value: null, unit: "" };
  return { text: t, value: Number.isFinite(v) ? v : null, unit: m[2].trim() };
}

/** Whether a reference/measured text is a boolean ("true"/"false"). */
const asBool = (t) => (t === "true" ? true : t === "false" ? false : null);

/**
 * Every validation line in `text` (any prefix before `VALIDATION |` is ignored: TAP's `# `, the test harness's
 * progress dots). `origin` maps a location's file to the repository path: Rust's track_caller gives the path as the
 * crate saw it ("tests/aero.rs"), so the caller says which crate the output came from.
 */
export function parseLines(text, { crate = "" } = {}) {
  const rows = [];
  for (const raw of String(text).split("\n")) {
    const i = raw.indexOf("VALIDATION | ");
    if (i < 0) continue;
    const parts = raw.slice(i + "VALIDATION | ".length).split(" | ").map((s) => s.trim());
    let at = null;
    if (parts.length >= 7 && parts[parts.length - 1].startsWith("@ ")) {
      const m = /^@ (.+):(\d+)$/.exec(parts.pop());
      if (m) {
        let file = m[1];
        if (crate && !file.startsWith(crate + "/") && !file.startsWith("/")) file = `${crate}/${file}`;
        at = { file, line: Number(m[2]) };
      }
    }
    if (parts.length < 6) continue;
    // A source may itself contain " | " only if it is the last field; rejoin anything past the sixth.
    const [item, reference, measured, tolerance, outcome, ...rest] = parts;
    const source = rest.join(" | ");
    if (!OUTCOMES.has(outcome)) continue;
    rows.push({ item, reference, measured, tolerance, outcome, source, at });
  }
  return rows;
}

/** A stable id: suite, then the item without the measured decimals some items carry ("static CLmax 1.50"). */
export function slug(suite, item) {
  const s = item.toLowerCase().replace(/\d+\.\d+/g, "").replace(/\[[^\]]*\]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return `${suite}/${s.slice(0, 90).replace(/-+$/, "")}`;
}

/** The documents a source text names, with the locators it gives (page, figure, table, chapter, section, equation). */
export function documentsOf(source, file, sums = {}) {
  const docs = [];
  for (const d of DOCUMENTS) {
    const hit = d.match.test(source) || (d.id === "bake-verify" && d.match.test(file ?? ""));
    if (!hit) continue;
    const doc = { id: d.id, title: d.title };
    if (d.url) doc.url = d.url;
    if (d.file) {
      doc.file = d.file;
      const name = d.file.split("/").pop();
      if (sums[name]) doc.sha256 = sums[name];
    }
    if (d.note) doc.note = d.note;
    if (d.recalled) doc.recalled = true;
    docs.push(doc);
  }
  return docs;
}

/** Locators in a source text: "p. 14", "pp. 3-16, 3-17", "fig. 5-3", "table VI", "ch. 8", "sec. 4", "eq. 5". */
export function locatorsOf(source) {
  const re = /\b(pp?\.|figs?\.?|fig|table|ch\.|sec\.|eqs?\.|NOTE|note)\s*([0-9IVX][0-9A-Za-z.\-]*(?:(?:,| and| to)\s*[0-9IVX][0-9A-Za-z.\-]*)*)/g;
  const out = [];
  for (const m of String(source).matchAll(re)) out.push(`${m[1]} ${m[2]}`.replace(/\s+/g, " ").replace(/[.,]$/, ""));
  return [...new Set(out)];
}

/** The value kind of the reference and why. */
export function kindOf(row, docs) {
  const ref = parseQuantity(row.reference), tol = row.tolerance.trim();
  // A yes/no check: a qualitative statement in the source turned into a threshold this project chose.
  if ((ref.value === 1 || ref.value === 0) && !ref.unit && /^0\s*$/.test(tol)) {
    return { kind: "CHOSEN", basis: "a qualitative statement in the source, checked as yes (1) or no (0); the test's threshold is CHOSEN" };
  }
  for (const r of KIND_RULES) if (r.match.test(row.source)) return { kind: r.kind, basis: r.basis };
  // A zero reference with a tolerance around it is an ideal (no error, no drift, on the centreline): the documents say
  // what should happen or hold the data the error is taken against, and the pass mark is this project's.
  if (ref.value === 0 && !/^0\s*$/.test(tol)) {
    return { kind: "CHOSEN", basis: "the reference is the ideal (zero) and the tolerance around it is a criterion this project chose; the source says what should happen, or holds the data the error is measured against" };
  }
  const doc = DOCUMENTS.find((d) => docs.some((x) => x.id === d.id));
  if (doc) return { kind: doc.kind, basis: `as the document gives it (${doc.id})` };
  return { kind: "MEASURED", basis: "a published figure (no document recognised: see the source text)" };
}

/** Recalled: the source says the figure is from memory or unverified. */
export const isRecalled = (source) => /recalled|unverified/i.test(source);

/** The test function (Rust `fn`, node `test("...")`) that holds `line` in `lines` (the file's text, split). */
export function enclosingTest(lines, line) {
  for (let i = Math.min(line, lines.length) - 1; i >= 0; i--) {
    const l = lines[i];
    let m = /^\s*(?:pub\s+)?fn\s+([a-z0-9_]+)/.exec(l);
    if (m) return m[1];
    m = /^\s*test\(\s*["'`](.+?)["'`]\s*,/.exec(l);
    if (m) return m[1];
    m = /^(?:if|for) .*?"([a-z_]+)"/.exec(l);
    if (m) return m[1];
  }
  return null;
}

/** The comment block just above `line` (Rust `//`, Python `#`): the world rows' source records live there. */
export function commentAbove(lines, line) {
  const out = [];
  for (let i = line - 2; i >= 0; i--) {
    const m = /^\s*(?:\/\/|#)\s?(.*)$/.exec(lines[i]);
    if (!m) break;
    out.unshift(m[1]);
  }
  return out.join(" ").trim();
}

function subsystemOf(suite, fn, row, file) {
  const key = `${fn ?? ""} ${row.item}`.toLowerCase().replace(/ /g, "_");
  if (suite === "kernel") return { subsystem: "Integrator", dimension: "platform" };
  if (suite === "sky") {
    // The almanac's rows by test file; the older sky rows by test name.
    const f = /^test\/almanac-([a-z]+)\.test\.mjs$/.exec(file ?? "")?.[1];
    const almanac = { horizons: "Ephemeris", eclipse: "Eclipses", canon: "Eclipses", usno: "Rise, set and phases", stars: "Star places", nightsky: "Night-sky brightness" }[f];
    return { subsystem: almanac ?? (/moon/.test(key) ? "Moon" : /ephemeris/.test(key) ? "Ephemeris" : "Sky geometry"), dimension: "sky" };
  }
  if (suite === "world") {
    const m = /^World \(([a-z_]+)\)/.exec(row.item);
    return { subsystem: m ? m[1][0].toUpperCase() + m[1].slice(1) : "World", dimension: "world" };
  }
  const table = suite === "sr71" ? SR71_SUBSYSTEMS : SUBSYSTEMS;
  const hit = table.find((t) => t.match.test(key));
  return hit ? { subsystem: hit.subsystem, dimension: hit.dimension } : { subsystem: "Other", dimension: "flight-dynamics" };
}

/** Rows that refer to the same thing in one suite get distinct ids (a suffix -2, -3 in order of appearance). */
function dedupe(rows) {
  const seen = new Map();
  for (const r of rows) {
    const n = (seen.get(r.id) ?? 0) + 1;
    seen.set(r.id, n);
    if (n > 1) r.id = `${r.id}-${n}`;
  }
  return rows;
}

/**
 * The table. `inputs`: [{ text, crate }]. `files`: { path: text } of the test files (for the enclosing test and the
 * comment above a world row). `sums`: { name: sha256 } from docs/sources/SHA256SUMS. `tapes`: [tape JSON] (the
 * flights the tests wrote). `meta`: { commit, date, core_build, repo, dirty: [paths] }.
 */
export function buildTable({ inputs, files = {}, sums = {}, tapes = [], meta, metrics = [], planned = [] }) {
  const raw = inputs.flatMap(({ text, crate }) => parseLines(text, { crate }));
  const flyable = new Map();
  for (const t of tapes) for (const [i, r] of (t.readings ?? []).entries()) flyable.set(r.item, { tape: `flights/${t.name}.json`, reading: i, value: r.value });
  const rows = dedupe(raw.map((r) => {
    const file = r.at?.file ?? "";
    const suite = suiteOf(file);
    const lines = files[file]?.split("\n") ?? [];
    const fn = r.at ? enclosingTest(lines, r.at.line) : null;
    const record = suite === "world" && r.at ? commentAbove(lines, r.at.line) : "";
    const sourceText = suite === "world" ? (record || "bake/verify.py (no record named above the check)") : r.source;
    const docs = documentsOf(sourceText, file, sums);
    const kind = kindOf({ ...r, source: sourceText }, docs);
    const ref = parseQuantity(r.reference), mea = parseQuantity(r.measured);
    const { subsystem, dimension } = subsystemOf(suite, fn, r, file);
    const out = {
      id: slug(suite, r.item),
      suite,
      subsystem,
      dimension,
      item: r.item,
      reference: { text: r.reference, value: ref.value, unit: ref.unit, ...(asBool(r.reference) !== null ? { bool: asBool(r.reference) } : {}) },
      measured: { text: r.measured, value: mea.value, unit: mea.unit, ...(asBool(r.measured) !== null ? { bool: asBool(r.measured) } : {}) },
      tolerance: { text: r.tolerance, relative: /%/.test(r.tolerance) },
      outcome: r.outcome === "CALIBRATION (off)" ? "CALIBRATION_OFF" : r.outcome,
      kind: kind.kind,
      kind_basis: kind.basis,
      recalled: isRecalled(sourceText) || docs.some((d) => d.recalled),
      source: { text: sourceText, locators: locatorsOf(sourceText), documents: docs },
      test: r.at ? { file, line: r.at.line, fn, url: codeUrl(meta, file, r.at.line) } : null,
    };
    const fly = flyable.get(r.item);
    if (fly && suite === "c172") out.fly = fly;
    return out;
  }));
  return {
    schema: SCHEMA,
    generated: {
      generator: "scripts/validation.mjs",
      repo: meta.repo,
      commit: meta.commit,
      date: meta.date,
      core_build: meta.core_build,
      dirty: meta.dirty ?? [],
    },
    suites: SUITES,
    dimensions: DIMENSIONS,
    counts: countRows(rows),
    rows,
    scoreboard: scoreboard(rows, [...trustMetrics(rows, meta), ...metrics], planned),
  };
}

/** The trust dimension's own metrics, computed from the table itself (DERIVED: counts of the rows above). */
export function trustMetrics(rows, meta) {
  const n = rows.length || 1;
  const share = (f) => Math.round((rows.filter(f).length / n) * 1000) / 10;
  const base = { schema: METRIC_SCHEMA, dimension: "trust", unit: "%", kind: "DERIVED", status: "INFO", core_build: meta.core_build, commit: meta.commit, date: meta.date, measured_by: { script: "scripts/validation/emit.mjs" } };
  return [
    { ...base, id: "trust.recalled-share", title: "Rows whose reference is recalled or unverified rather than cited", better: "lower", value: share((r) => r.recalled) },
    { ...base, id: "trust.pinned-share", title: "Rows whose reference document is kept in docs/sources with its SHA-256", better: "higher", value: share((r) => r.source.documents.some((d) => d.sha256)) },
    { ...base, id: "trust.calibration-share", title: "Rows that are calibrations (the model was fitted to them: not evidence)", better: "lower", value: share((r) => r.outcome.startsWith("CALIBRATION")) },
    { ...base, id: "trust.located-share", title: "Rows that link the line of the test that declared them", better: "higher", value: share((r) => r.test) },
  ];
}

/** The GitHub link for a line of a file at the build's commit (or at main, for a file changed since). */
export function codeUrl(meta, file, line) {
  const ref = (meta.dirty ?? []).includes(file) ? "main" : meta.commit;
  return `https://github.com/${meta.repo}/blob/${ref}/${file}#L${line}`;
}

/** { total, by outcome, per suite by outcome, recalled }. */
export function countRows(rows) {
  const blank = () => ({ total: 0, PASS: 0, MISS: 0, CALIBRATION: 0, CALIBRATION_OFF: 0, recalled: 0, flyable: 0 });
  const all = blank(), suites = {};
  for (const r of rows) {
    for (const c of [all, (suites[r.suite] ??= blank())]) {
      c.total++;
      c[r.outcome]++;
      if (r.recalled) c.recalled++;
      if (r.fly) c.flyable++;
    }
  }
  return { ...all, suites };
}

/**
 * The scoreboard: per dimension, the validation rows' outcomes and the metrics other tracks emit (`metrics`, each a
 * gradsim.metric/1 object), and the planned metrics not measured yet (`planned`, the same shape with value null).
 */
export function scoreboard(rows, metrics, planned) {
  const have = new Set(metrics.map((m) => m.id));
  return DIMENSIONS.map((d) => {
    const mine = rows.filter((r) => r.dimension === d.id);
    const c = countRows(mine);
    return {
      dimension: d.id,
      title: d.title,
      what: d.what,
      rows: { total: c.total, PASS: c.PASS, MISS: c.MISS, CALIBRATION: c.CALIBRATION + c.CALIBRATION_OFF, recalled: c.recalled },
      metrics: [
        ...metrics.filter((m) => m.dimension === d.id),
        ...planned.filter((m) => m.dimension === d.id && !have.has(m.id)).map((m) => ({ ...m, status: "PENDING", value: null })),
      ],
    };
  });
}

/** Problems with a metric object against gradsim.metric/1 (empty when it is valid). */
export function metricProblems(m) {
  const p = [];
  if (m?.schema !== METRIC_SCHEMA) p.push(`schema must be "${METRIC_SCHEMA}"`);
  if (typeof m?.id !== "string" || !/^[a-z0-9][a-z0-9.\-]*$/.test(m.id)) p.push("id: lower-case words, dots and dashes");
  if (!DIMENSIONS.some((d) => d.id === m?.dimension)) p.push(`dimension: one of ${DIMENSIONS.map((d) => d.id).join(", ")}`);
  if (typeof m?.title !== "string" || !m.title) p.push("title: a sentence");
  if (typeof m?.unit !== "string") p.push("unit: a string (empty for a ratio)");
  if (!["lower", "higher", "target"].includes(m?.better)) p.push("better: lower, higher or target");
  if (!["PASS", "MISS", "INFO", "PENDING"].includes(m?.status)) p.push("status: PASS, MISS, INFO or PENDING");
  if (m?.status !== "PENDING" && typeof m?.value !== "number") p.push("value: a number (null only when PENDING)");
  if (!["MEASURED", "DERIVED", "CHOSEN", "ILLUSTRATIVE"].includes(m?.kind)) p.push("kind: MEASURED, DERIVED, CHOSEN or ILLUSTRATIVE");
  if (m?.status !== "PENDING" && typeof m?.measured_by?.script !== "string") p.push("measured_by.script: the script that measured it");
  if (m?.reference !== undefined && typeof m.reference?.source?.text !== "string") p.push("reference.source.text: where the reference comes from");
  return p;
}

/**
 * The history with this build's values: one entry per core build (the latest run for a build replaces its entry),
 * oldest first. Each entry: { core_build, commit, date, values: { id: [measured value or null, outcome] } }.
 */
export function updateHistory(history, table) {
  const h = history?.schema === HISTORY_SCHEMA ? structuredClone(history) : { schema: HISTORY_SCHEMA, entries: [] };
  const entry = {
    core_build: table.generated.core_build,
    commit: table.generated.commit,
    date: table.generated.date,
    values: Object.fromEntries(table.rows.map((r) => [r.id, [r.measured.value ?? r.measured.bool ?? null, r.outcome]])),
  };
  const i = h.entries.findIndex((e) => e.core_build === entry.core_build);
  if (i >= 0) h.entries[i] = entry;
  else h.entries.push(entry);
  return h;
}

/** SHA256SUMS text -> { name: sha256 }. */
export function parseSums(text) {
  return Object.fromEntries(String(text).split("\n").map((l) => /^([0-9a-f]{64})\s+\*?(.+)$/.exec(l.trim())).filter(Boolean).map((m) => [m[2], m[1]]));
}
