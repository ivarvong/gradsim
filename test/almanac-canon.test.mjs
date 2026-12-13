// The eclipse scan (web/almanac/eclipse.js eclipsesBetween) against NASA GSFC's Five Millennium Canons of solar and
// lunar eclipses (Espenak & Meeus; rows 1501-2700 in test/fixtures/almanac/gsfc.json, every page URL kept).
//
// Here, in the gate, the scan runs over the window baked into the page (2024-03-01 to 2028-01-04, the repo's DE440
// file) plus a sample of canon rows across 1550-2650 whose blocks are committed; the whole span is scanned by
// bake/almanac/eclipse_catalogue.mjs from the full file, which checks every canon row the same way and writes its
// summary to web/world/eclipses/validation.json (asserted below when present).
//
// Conventions, found by comparison and stated: GSFC's lunar canon enlarges the Earth's shadow by Danjon's rule (1/85 of
// the Earth's radius, the default here); Chauvenet's 2% rule gives penumbral magnitudes 0.026 larger and penumbral
// durations up to 40 minutes longer, so it does not match. Times are TD; the canon gives them to 1 s.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { createEphemeris } from "../web/almanac/ephemeris.js";
import { eclipsesBetween, lunarEclipse, solarEclipse } from "../web/almanac/eclipse.js";
import { bestSource } from "../bake/almanac/de440-node.mjs";
import { validation, fmt } from "./support/validation.mjs";
import { rowsOf, canonJd } from "./support/canon.mjs";

const G = JSON.parse(readFileSync(new URL("fixtures/almanac/gsfc.json", import.meta.url), "utf8"));
const { source, kind: sourceKind } = bestSource();
const full = sourceKind === "full";
const eph = createEphemeris(source);
const SOLAR = rowsOf(G.solar), LUNAR = rowsOf(G.lunar);
const SRC_S = "NASA GSFC Five Millennium Canon of Solar Eclipses (Espenak & Meeus), " + G.solar.pages[0].url.replace(/[^/]*$/, "");
const SRC_L = "NASA GSFC Five Millennium Canon of Lunar Eclipses (Espenak & Meeus), " + G.lunar.pages[0].url.replace(/[^/]*$/, "");
const WINDOW = [2460371.5, 2461774.5];   // 2024-03-02 .. 2028-01-03 TT, inside the baked window with a day to spare

test("eclipse scan over the page's window: every canon eclipse found, none extra, type, saros and lunation", () => {
  const found = [...eclipsesBetween(eph, WINDOW[0], WINDOW[1])];
  for (const [kind, rows, src] of [["solar", SOLAR, SRC_S], ["lunar", LUNAR, SRC_L]]) {
    const ref = rows.filter((r) => { const jd = canonJd(r); return jd > WINDOW[0] + 0.5 && jd < WINDOW[1] - 0.5; });
    const ours = found.filter((f) => f.kind === kind);
    let matched = 0, types = 0, saros = 0, luna = 0, dt = 0;
    for (const r of ref) {
      const f = ours.find((o) => Math.abs(o.eclipse.greatest - canonJd(r)) < 0.5);
      if (!f) continue;
      matched++;
      if (f.eclipse.type === r.type[0]) types++;
      if (f.saros === r.saros) saros++;
      if (f.lunation === r.luna) luna++;
      dt = Math.max(dt, Math.abs(f.eclipse.greatest - canonJd(r)) * 86400);
    }
    const extra = ours.length - matched;
    validation({ item: `${kind} eclipses ${WINDOW.map((j) => new Date((j - 2440587.5) * 864e5).toISOString().slice(0, 10)).join(" to ")}: found / in the canon / extra`, published: `${ref.length}`, modelled: `${matched} found, ${extra} extra`, err: (ref.length - matched) + extra, tol: 0.5, source: src });
    validation({ item: `${kind}: type, Saros series and lunation number agree`, published: `${ref.length} rows`, modelled: `${types}, ${saros}, ${luna}`, err: 3 * ref.length - types - saros - luna, tol: 0.5, source: src });
    validation({ item: `${kind}: instant of greatest eclipse, largest difference (canon to 1 s)`, published: "TD, 1 s", modelled: `${fmt(dt, 2)} s`, err: dt, tol: 2, unit: "s", source: src });
  }
});

test("canon rows across 1550-2650 (committed sample blocks, or every 37th row with the full file): times, gamma, magnitudes, durations", (t) => {
  // Without the full file, the rows whose blocks the sample commits: those named in bake/almanac/sample.json.
  const sample = new Set(JSON.parse(readFileSync(new URL("../bake/almanac/sample.json", import.meta.url), "utf8")).canon ?? []);
  const pick = (rows, kind) => rows.filter((r, i) => (full ? i % 37 === 0 : sample.has(`${kind}:${r.cat}`)) && canonJd(r) > 2287190 && canonJd(r) < 2688970);
  for (const [kind, rows, src] of [["lunar", pick(LUNAR, "lunar"), SRC_L], ["solar", pick(SOLAR, "solar"), SRC_S]]) {
    if (!rows.length) { t.diagnostic(`no ${kind} canon rows in the committed sample`); continue; }
    let dtIn = 0, dtFar = 0, dg = 0, dm = 0, dd = 0, ddShort = 0, types = 0;
    for (const r of rows) {
      const jd = canonJd(r);
      const e = kind === "lunar" ? lunarEclipse(eph, jd, { deltaT: r.dt }) : solarEclipse(eph, jd, { deltaT: r.dt });
      assert.ok(e, `${kind} ${r.y}-${r.mo}-${r.d} found`);
      const dt = Math.abs(e.greatest - jd) * 86400;
      if (r.y <= 2300) dtIn = Math.max(dtIn, dt); else dtFar = Math.max(dtFar, dt);
      dg = Math.max(dg, Math.abs(e.gamma - r.gamma));
      if (kind === "lunar") {
        dm = Math.max(dm, Math.abs(e.penMag - r.penMag), Math.abs(e.umbMag - r.umbMag));
        for (const [ours, ref] of [[e.durations.penumbral, r.durPen], [e.durations.partial, r.durPar], [e.durations.total, r.durTot]]) if (ours && typeof ref === "number") { if (ref >= 30) dd = Math.max(dd, Math.abs(ours - ref)); else ddShort = Math.max(ddShort, Math.abs(ours - ref)); }
      } else dm = Math.max(dm, Math.abs(e.magnitude - r.mag));
      if (e.type === r.type[0]) types++;
    }
    // Lunar: 1.7 s near 2000, growing to 3.6 s by 1550 and 2250 over the whole canon, against 0.5-0.9 s for the solar
    // canon from the same lunar theory, so a convention in the shadow axis (the canon does not document its treatment
    // of aberration and light time for the shadow) rather than the ephemeris. Measured and declared: 4 s.
    validation({ item: `${kind}, ${rows.length} canon rows to 2300: instant of greatest eclipse, largest difference`, published: "TD, 1 s", modelled: `${fmt(dtIn, 2)} s`, err: dtIn, tol: kind === "lunar" ? 4 : 2, unit: "s", source: src });
    // The canon's lunar ephemeris (ELP-2000/82 with a fitted tidal term) drifts from DE440 after 2300: measured up to
    // 6 s by 2650 (every 37th row, full file). Declared, not hidden.
    if (dtFar) validation({ item: `${kind}, canon rows after 2300: instant of greatest eclipse, largest difference`, published: "TD, 1 s", modelled: `${fmt(dtFar, 2)} s`, err: dtFar, tol: 8, unit: "s", source: src, expect: "CALIBRATION" });
    validation({ item: `${kind}: gamma, largest difference`, published: "4 decimals", modelled: fmt(dg, 5), err: dg, tol: 0.0003, source: src });
    validation({ item: `${kind}: ${kind === "lunar" ? "penumbral and umbral magnitudes" : "magnitude"}, largest difference`, published: "4 decimals", modelled: fmt(dm, 5), err: dm, tol: 0.0005, source: src });
    if (kind === "lunar") {
      validation({ item: "lunar: penumbral, partial and total phases of 30 min or more, largest duration difference (Danjon's rule)", published: "0.1 min", modelled: `${fmt(dd, 2)} min`, err: dd, tol: 0.2, unit: "min", source: src });
      // A short phase is a grazing one: its length goes as the square root of the overlap, so 1e-4 in gamma moves it by
      // tenths of a minute. Reported, not asserted.
      validation({ item: "lunar: phases shorter than 30 min (grazing), largest duration difference", published: "0.1 min", modelled: `${fmt(ddShort, 2)} min`, err: ddShort, tol: 0.5, unit: "min", source: src, expect: "CALIBRATION" });
    }
    validation({ item: `${kind}: eclipse type`, published: `${rows.length} rows`, modelled: `${types} agree`, err: rows.length - types, tol: 0.5, source: src });
  }
});

test("the full-span catalogue's own check against every canon row (web/world/eclipses/validation.json)", (t) => {
  const p = new URL("../web/world/eclipses/validation.json", import.meta.url);
  if (!existsSync(p)) { t.skip("catalogue not baked"); return; }
  const v = JSON.parse(readFileSync(p, "utf8"));
  for (const row of v.rows) validation({ ...row, source: row.kind === "solar" ? SRC_S : SRC_L });
});
