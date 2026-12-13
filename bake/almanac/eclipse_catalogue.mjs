#!/usr/bin/env node
// The eclipse catalogue: every solar and lunar eclipse whose syzygy falls in DE440's span (1550 Jan 2 to 2650 Jan 22),
// from the full DE440 file, with the central and limit paths of every solar eclipse whose umbra or antumbra touches
// the Earth, checked against every row of NASA GSFC's Five Millennium Canons in the span.
//
//   node bake/almanac/eclipse_catalogue.mjs /path/to/linux_p1550p2650.440 [--from 1550] [--to 2650]
//
// Writes web/world/eclipses/:
//   index.json        every eclipse, one row each (columns in "cols"); times TT Julian dates, Delta T the model's
//   paths/CCCC.json   per century: path polylines of the century's central (and non-central umbral) solar eclipses,
//                     keyed by catalogue id, points [lat, lon] to 0.001 deg every 2 minutes of the shadow's transit
//   validation.json   VALIDATION rows from the check against the canon (test/almanac-canon.test.mjs prints them)
// Delta T is the almanac's model (web/almanac/time.js): measured where there are measurements, Espenak & Meeus's
// polynomials outside. The canon uses its own Delta T; the comparison below is in TD, so Delta T does not enter it.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { createEphemeris } from "../../web/almanac/ephemeris.js";
import { eclipsesBetween, solarPath } from "../../web/almanac/eclipse.js";
import { fullFileSource } from "./de440-node.mjs";
import { rowsOf, canonJd } from "../../test/support/canon.mjs";

const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith("--") && !/^\d+$/.test(a));
const opt = (k, d) => { const i = args.indexOf(k); return i < 0 ? d : Number(args[i + 1]); };
const yearJd = (y) => 2451544.5 + (y - 2000) * 365.2425;
const J0 = Math.max(2287184.5 + 2, yearJd(opt("--from", 1550))), J1 = Math.min(2688976.5 - 2, yearJd(opt("--to", 2651)));
const eph = createEphemeris(fullFileSource(file));
const OUT = new URL("../../web/world/eclipses/", import.meta.url);
mkdirSync(new URL("paths/", OUT), { recursive: true });

const r6 = (x) => (x === null || x === undefined ? null : Math.round(x * 1e6) / 1e6);
const r4 = (x) => (x === null || x === undefined ? null : Math.round(x * 1e4) / 1e4);
const r3 = (x) => (x === null || x === undefined ? null : Math.round(x * 1e3) / 1e3);
const civil = (jd) => { const d = new Date(Math.round((jd - 2440587.5) * 864e5)); return d.toISOString().slice(0, 10); };   // proleptic Gregorian

const cols = ["id", "kind", "date", "greatest", "deltaT", "type", "saros", "lunation", "gamma", "magnitude", "umbMag", "lat", "lon", "width", "duration", "contacts"];
const rows = [], paths = new Map();
const t0 = Date.now();
let n = 0;
for (const { kind, lunation, saros, eclipse: e } of eclipsesBetween(eph, J0, J1)) {
  const id = `${kind === "solar" ? "SE" : "LE"}${civil(e.greatest - e.deltaT / 86400)}`;
  if (kind === "solar") {
    const c = e.contacts;
    rows.push([id, "solar", civil(e.greatest - e.deltaT / 86400), r6(e.greatest), r3(e.deltaT), e.type + (e.subtype ? "n" : ""), saros, lunation, r4(e.gamma), r4(e.magnitude), null,
      r3(e.point.lat), r3(e.point.lon), e.width ? Math.round(e.width * 10) / 10 : null, e.duration ? Math.round(e.duration * 10) / 10 : null,
      [c.P1, c.P2, c.U1, c.C1, c.C2, c.U4, c.P3, c.P4].map(r6)]);
    const p = solarPath(e, 120);
    if (p) {
      const pt = (q) => (q ? [r3(q.lat), r3(q.lon)] : null);
      const century = Math.floor(new Date((e.greatest - 2440587.5) * 864e5).getUTCFullYear() / 100) * 100;
      if (!paths.has(century)) paths.set(century, {});
      paths.get(century)[id] = { t: p.t.map(r6), central: p.central.map(pt), north: p.north.map(pt), south: p.south.map(pt) };
    }
  } else {
    const c = e.contacts;
    rows.push([id, "lunar", civil(e.greatest - e.deltaT / 86400), r6(e.greatest), r3(e.deltaT), e.type, saros, lunation, r4(e.gamma), r4(e.penMag), r4(e.umbMag),
      r3(e.zenith.lat), r3(e.zenith.lon), null, e.durations.total ? Math.round(e.durations.total * 600) / 10 : null,
      [c.P1, c.U1, c.U2, c.U3, c.U4, c.P4].map(r6)]);
  }
  if (++n % 200 === 0) process.stdout.write(`${n} eclipses, ${civil(e.greatest)}, ${((Date.now() - t0) / 1000).toFixed(0)} s\n`);
}
const meta = {
  format: "gradsim-eclipses/1", generated: new Date().toISOString(), ephemeris: "JPL DE440 (linux_p1550p2650.440)",
  span: [civil(J0), civil(J1)],
  conventions: "Times TT Julian dates; date is the UT civil date (proleptic Gregorian) of greatest eclipse; deltaT seconds from the almanac's model. Solar: magnitude at greatest eclipse, width km, duration s of the central phase at greatest eclipse, contacts [P1 P2 U1 C1 C2 U4 P3 P4] (U = umbra or antumbra, C = the axis). Lunar: magnitude is penumbral, umbMag umbral, Danjon's shadow enlargement (1/85), duration is totality in s, lat/lon the sub-Moon point at greatest eclipse, contacts [P1 U1 U2 U3 U4 P4]. Types: T total, A annular, H hybrid, P partial (n: the umbra touches the Earth but the axis misses it), N penumbral.",
  credit: "Computed by gradsim from JPL DE440 (public domain, NASA/JPL); checked against Espenak & Meeus, Five Millennium Canons (NASA GSFC).",
};
writeFileSync(new URL("index.json", OUT), JSON.stringify({ ...meta, cols, rows }) + "\n");
let pathBytes = 0;
for (const [century, obj] of paths) {
  const s = JSON.stringify({ ...meta, step: "120 s", eclipses: obj }) + "\n";
  pathBytes += s.length;
  writeFileSync(new URL(`paths/${century}.json`, OUT), s);
}

// ------------------------------------------------------------------------------------------- the canon check
const G = JSON.parse(readFileSync(new URL("../../test/fixtures/almanac/gsfc.json", import.meta.url), "utf8"));
const vrows = [];
for (const kind of ["solar", "lunar"]) {
  const ours = rows.filter((r) => r[1] === kind).map((r) => ({ jd: r[3], type: r[5][0], saros: r[6], luna: r[7], gamma: r[8], mag: r[9], umb: r[10] }));
  const ref = rowsOf(G[kind]).filter((r) => { const j = canonJd(r); return j > J0 + 1 && j < J1 - 1; });
  let matched = 0, types = 0, saros = 0, luna = 0, dIn = 0, dFar = 0, dg = 0, dm = 0;
  const typeMiss = [];
  let k = 0;
  for (const r of ref) {
    const j = canonJd(r);
    while (k < ours.length && ours[k].jd < j - 0.5) k++;
    const o = ours[k];
    if (!o || Math.abs(o.jd - j) > 0.5) continue;
    matched++;
    if (o.type === r.type[0]) types++; else typeMiss.push(`${r.y}-${r.mo}-${r.d} ${r.type}/${o.type} g=${r.gamma}`);
    if (o.saros === r.saros) saros++;
    if (o.luna === r.luna) luna++;
    const dt = Math.abs(o.jd - j) * 86400;
    if (r.y <= 2300) dIn = Math.max(dIn, dt); else dFar = Math.max(dFar, dt);
    dg = Math.max(dg, Math.abs(o.gamma - r.gamma));
    dm = Math.max(dm, Math.abs(o.mag - (kind === "solar" ? r.mag : r.penMag)), kind === "lunar" ? Math.abs(o.umb - r.umbMag) : 0);
  }
  const extra = ours.filter((o) => o.jd > J0 + 1 && o.jd < J1 - 1).length - matched;
  const span = `${civil(J0)} to ${civil(J1)}`;
  vrows.push({ kind, item: `${kind} eclipses ${span}: canon rows found / extra (full catalogue)`, published: `${ref.length}`, modelled: `${matched} found, ${extra} extra`, err: ref.length - matched + extra, tol: 0.5 });
  vrows.push({ kind, item: `${kind}: Saros series and lunation number agree`, published: `${matched}`, modelled: `${saros}, ${luna}`, err: 2 * matched - saros - luna, tol: 0.5 });
  // Type disagreements would sit at the boundaries (hybrid against annular or total by a few km of umbral vertex,
  // partial against penumbral by 1e-4 of magnitude): any are listed in the item.
  vrows.push({ kind, item: `${kind}: type agrees${typeMiss.length ? ` (differs: ${typeMiss.slice(0, 6).join("; ")}${typeMiss.length > 6 ? "; ..." : ""})` : ""}`, published: `${matched}`, modelled: `${types}`, err: matched - types, tol: 0.5, unit: "" });
  vrows.push({ kind, item: `${kind}: instant of greatest eclipse to 2300, largest difference`, published: "TD, 1 s", modelled: `${dIn.toFixed(2)} s`, err: dIn, tol: kind === "lunar" ? 4 : 2, unit: "s" });
  vrows.push({ kind, item: `${kind}: instant of greatest eclipse 2300-2650 (canon's ELP-2000/82 drifts from DE440), largest difference`, published: "TD, 1 s", modelled: `${dFar.toFixed(2)} s`, err: dFar, tol: 8, unit: "s", expect: "CALIBRATION" });
  vrows.push({ kind, item: `${kind}: gamma, largest difference`, published: "4 decimals", modelled: dg.toFixed(5), err: dg, tol: 0.0003 });
  vrows.push({ kind, item: `${kind}: ${kind === "lunar" ? "penumbral and umbral magnitudes" : "magnitude"}, largest difference`, published: "4 decimals", modelled: dm.toFixed(5), err: dm, tol: 0.0005 });
}
writeFileSync(new URL("validation.json", OUT), JSON.stringify({ ...meta, rows: vrows }, null, 1) + "\n");
const idx = JSON.stringify({ ...meta, cols, rows }).length;
console.log(`${rows.length} eclipses (${rows.filter((r) => r[1] === "solar").length} solar, ${rows.filter((r) => r[1] === "lunar").length} lunar) in ${((Date.now() - t0) / 1000).toFixed(0)} s; index ${idx} bytes, paths ${paths.size} files ${pathBytes} bytes`);
for (const v of vrows) console.log(`VALIDATION | ${v.item} | ${v.published} | ${v.modelled} | ${v.tol} | ${v.expect ?? (Math.abs(v.err) <= v.tol ? "PASS" : "MISS")}`);
