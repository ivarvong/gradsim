// The validation page's data handling, with no DOM: filters, counts, how far a value sits inside its tolerance,
// each row's history across core builds, and the page's state in the URL fragment. Tested in node
// (test/validation-page.test.mjs); web/validation/page.js draws what these return.

export const OUTCOMES = ["PASS", "MISS", "CALIBRATION", "CALIBRATION_OFF"];
export const OUTCOME_LABEL = { PASS: "Pass", MISS: "Miss", CALIBRATION: "Calibration", CALIBRATION_OFF: "Calibration (off)" };

/** Rows matching every filter given: suite, outcome ("CALIBRATION" includes CALIBRATION_OFF), subsystem, a text query
 * (item, source, subsystem, test function), recalled (true: only recalled), fly (true: only rows with a flight). */
export function filterRows(rows, f = {}) {
  const q = (f.query ?? "").trim().toLowerCase();
  const words = q ? q.split(/\s+/) : [];
  return rows.filter((r) => {
    if (f.suite && r.suite !== f.suite) return false;
    if (f.outcome && !(r.outcome === f.outcome || (f.outcome === "CALIBRATION" && r.outcome === "CALIBRATION_OFF"))) return false;
    if (f.subsystem && r.subsystem !== f.subsystem) return false;
    if (f.recalled && !r.recalled) return false;
    if (f.fly && !r.fly) return false;
    if (f.dimension && r.dimension !== f.dimension) return false;
    if (words.length) {
      const hay = `${r.item} ${r.source.text} ${r.subsystem} ${r.test?.fn ?? ""} ${r.test?.file ?? ""}`.toLowerCase();
      if (!words.every((w) => hay.includes(w))) return false;
    }
    return true;
  });
}

/** { total, PASS, MISS, CALIBRATION (with the off ones), recalled, fly } of some rows. */
export function countsOf(rows) {
  const c = { total: rows.length, PASS: 0, MISS: 0, CALIBRATION: 0, recalled: 0, fly: 0 };
  for (const r of rows) {
    c[r.outcome === "CALIBRATION_OFF" ? "CALIBRATION" : r.outcome]++;
    if (r.recalled) c.recalled++;
    if (r.fly) c.fly++;
  }
  return c;
}

/** The subsystems of some rows, in order of first appearance, with counts. */
export function subsystemsOf(rows) {
  const m = new Map();
  for (const r of rows) m.set(r.subsystem, (m.get(r.subsystem) ?? 0) + 1);
  return [...m].map(([name, n]) => ({ name, n }));
}

/** A tolerance text as a number: { value, relative } ("15 %" -> 0.15 relative; "3 ft" -> 3), or null. */
export function parseTolerance(text) {
  const m = /^([-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)\s*(%?)/.exec(String(text).trim());
  if (!m) return null;
  return m[2] ? { value: Number(m[1]) / 100, relative: true } : { value: Number(m[1]), relative: false };
}

/**
 * How much of its tolerance a row's error uses: |measured - reference| / tolerance (0 is exact, 1 the edge, more is
 * outside). Null for rows without numbers or with a zero tolerance (yes/no checks).
 */
export function toleranceUsed(row) {
  const ref = row.reference.value, mea = row.measured.value, tol = parseTolerance(row.tolerance.text);
  if (ref === null || mea === null || !tol) return null;
  const allowed = tol.relative ? tol.value * Math.abs(ref) : tol.value;
  if (!(allowed > 0)) return null;
  return Math.abs(mea - ref) / allowed;
}

/** A row's measured value through the history: [{ build, commit, date, value, outcome }], oldest first. */
export function historyOf(history, id) {
  const out = [];
  for (const e of history?.entries ?? []) {
    const v = e.values[id];
    if (v) out.push({ build: e.core_build, commit: e.commit, date: e.date, value: v[0], outcome: v[1] });
  }
  return out;
}

/** Rows whose outcome changed between the two latest builds in the history. */
export function changedSince(history) {
  const e = history?.entries ?? [];
  if (e.length < 2) return [];
  const [a, b] = [e[e.length - 2], e[e.length - 1]];
  return Object.keys(b.values).filter((id) => a.values[id] && a.values[id][1] !== b.values[id][1]).map((id) => ({ id, from: a.values[id][1], to: b.values[id][1] }));
}

/** An SVG path for a series of numbers in a w x h box (null values break the line). */
export function sparkPath(values, w, h, pad = 2) {
  const nums = values.filter((v) => typeof v === "number" && Number.isFinite(v));
  if (!nums.length) return "";
  let lo = Math.min(...nums), hi = Math.max(...nums);
  if (hi === lo) { lo -= 1; hi += 1; }
  const n = values.length;
  const x = (i) => (n === 1 ? w / 2 : pad + (i / (n - 1)) * (w - 2 * pad));
  const y = (v) => h - pad - ((v - lo) / (hi - lo)) * (h - 2 * pad);
  let d = "", pen = false;
  values.forEach((v, i) => {
    if (typeof v !== "number" || !Number.isFinite(v)) { pen = false; return; }
    d += `${pen ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`;
    pen = true;
  });
  return d;
}

/** The page's state from a URL fragment ("#suite=c172&outcome=MISS&q=stall&row=c172/...") and back. */
const STATE_KEYS = ["suite", "outcome", "subsystem", "q", "recalled", "fly", "row", "dimension"];
export function readState(hash) {
  const p = new URLSearchParams(String(hash ?? "").replace(/^#/, ""));
  const s = {};
  for (const k of STATE_KEYS) if (p.has(k)) s[k] = p.get(k);
  return {
    suite: s.suite ?? "", outcome: s.outcome ?? "", subsystem: s.subsystem ?? "", query: s.q ?? "", dimension: s.dimension ?? "",
    recalled: s.recalled === "1", fly: s.fly === "1", row: s.row ?? "",
  };
}
export function writeState(st) {
  const p = new URLSearchParams();
  if (st.suite) p.set("suite", st.suite);
  if (st.outcome) p.set("outcome", st.outcome);
  if (st.subsystem) p.set("subsystem", st.subsystem);
  if (st.dimension) p.set("dimension", st.dimension);
  if (st.query) p.set("q", st.query);
  if (st.recalled) p.set("recalled", "1");
  if (st.fly) p.set("fly", "1");
  if (st.row) p.set("row", st.row);
  const s = p.toString();
  return s ? "#" + s : "";
}

/** A number as the table shows it: up to `digits` significant figures, no trailing zeros, exponent when tiny. */
export function fmt(v, digits = 4) {
  if (v === null || v === undefined) return "";
  if (typeof v === "boolean") return v ? "yes" : "no";
  if (!Number.isFinite(v)) return String(v);
  if (v === 0) return "0";
  const a = Math.abs(v);
  if (a < 1e-3 || a >= 1e7) return v.toExponential(2).replace("e", "e");
  return String(Number(v.toPrecision(digits)));
}
