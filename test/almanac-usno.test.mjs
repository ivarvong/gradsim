// Rise, set, transit and twilight; the Moon's phases; sidereal time: the almanac (web/almanac/) against the US Naval
// Observatory's Astronomical Applications API (test/fixtures/almanac/usno.json, written by
// bake/almanac/fetch_usno.mjs; each row keeps its request URL).
//
// USNO publishes rise/set/twilight and phases to the minute (rounded), so a difference up to 0.5 min is the
// reference's own rounding; the tolerance is 1 min. Its sidereal-time service takes UT1 as input and returns times to
// 0.0001 s; GMST is the IAU 2006 expression of the ERA, GAST adds the equation of the equinoxes (IAU 2000A series in
// USNO's case, DE440's IAU 1980 nutation in ours, about 1 mas apart), LMST and LAST add the longitude with no polar
// motion.
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { createEphemeris, siderealTime } from "../web/almanac/ephemeris.js";
import { instant, fromTT } from "../web/almanac/time.js";
import { riseSetDay } from "../web/almanac/riseset.js";
import { syzygy, LUNATION0, SYNODIC } from "../web/almanac/eclipse.js";
import { bestSource } from "../bake/almanac/de440-node.mjs";
import { validation, fmt } from "./support/validation.mjs";

const U = JSON.parse(readFileSync(new URL("fixtures/almanac/usno.json", import.meta.url), "utf8"));
const eph = createEphemeris(bestSource().source);
const USNO = "USNO Astronomical Applications API";
const hm = (s) => { const [h, m] = s.split(":").map(Number); return h * 60 + m; };

test("rise, set, transit and twilight against USNO (8 sites, 7 dates, Sun and Moon)", () => {
  const worst = {};
  let n = 0, unmatched = [];
  for (const r of U.rstt) {
    const day = Date.parse(r.date + "T00:00:00Z"), geo = { lat: r.lat, lon: r.lon, h: 0 };
    for (const [body, list] of [["sun", r.data.sundata], ["moon", r.data.moondata]]) {
      const ours = riseSetDay(eph, day, geo, body);
      for (const ev of (list ?? []).filter((x) => x.time)) {
        const cands = ours.filter((o) => o.phen === ev.phen);
        const ref = hm(ev.time);
        const best = cands.map((o) => (o.ms - day) / 60e3 - ref).sort((a, b) => Math.abs(a) - Math.abs(b))[0];
        if (best === undefined || Math.abs(best) > 5) { unmatched.push(`${r.site} ${r.date} ${body} ${ev.phen} ${ev.time}`); continue; }
        const key = `${body} ${ev.phen.replace(/Begin |End /, "")}`;
        worst[key] = Math.max(worst[key] ?? 0, Math.abs(best));
        n++;
      }
    }
  }
  for (const [k, v] of Object.entries(worst).sort()) {
    validation({ item: `${k}: largest difference, all sites and dates`, published: "to the minute", modelled: `${fmt(v, 2)} min`, err: v, tol: 1, unit: "min", source: `${USNO} rstt/oneday (tz=0)` });
  }
  validation({ item: `USNO events matched by an event of ours within 5 min (${n} events)`, published: `${n + unmatched.length}`, modelled: `${n}${unmatched.length ? "; unmatched " + unmatched.join(", ") : ""}`, err: unmatched.length, tol: 0.5, source: USNO });
});

test("the Moon's phases 2024-2027 against USNO", () => {
  const names = { "New Moon": 0, "First Quarter": 90, "Full Moon": 180, "Last Quarter": 270 };
  const lo = Date.parse("2024-03-02T00:00:00Z"), hi = Date.parse("2028-01-03T00:00:00Z");
  let worst = 0, n = 0;
  for (const y of U.phases) {
    for (const p of y.data) {
      const ms = Date.UTC(p.year, p.month - 1, p.day) + hm(p.time) * 60e3;
      if (ms < lo || ms > hi) continue;
      const guess = instant(ms).jdTT;
      const ours = fromTT(syzygy(eph, guess, names[p.phase] > 180 ? names[p.phase] - 360 : names[p.phase])).ms;
      worst = Math.max(worst, Math.abs(ours - ms) / 60e3);
      n++;
    }
  }
  validation({ item: `New, first quarter, full, last quarter, ${n} phases: largest difference`, published: "to the minute", modelled: `${fmt(worst, 2)} min`, err: worst, tol: 1, unit: "min", source: `${USNO} moon/phases/year` });
});

test("sidereal time against USNO (input UT1)", () => {
  const sec = (s) => { const [h, m, x] = s.split(":").map(Number); return h * 3600 + m * 60 + x; };
  const d = (a, b) => { let x = a - b; if (x > 43200) x -= 86400; if (x < -43200) x += 86400; return Math.abs(x); };
  let g = 0, a = 0, l = 0, e = 0;
  for (const r of U.sidereal) {
    const row = r.data[0];
    const ti = instant(Date.parse(`${r.date}T${r.time}Z`), { dut1: 0, pole: false });
    if (ti.scale === "UT1") Object.assign(ti, instant(ti.ms, { deltaT: ti.deltaT }));   // past the EOP table: UT1 as given
    const st = siderealTime(eph, ti, r.lon, 0);
    g = Math.max(g, d(st.gmst * 3600, sec(row.gmst)));
    a = Math.max(a, d(st.gast * 3600, sec(row.gast)));
    l = Math.max(l, d(st.lmst * 3600, sec(row.lmst)), d(st.last * 3600, sec(row.last)));
    e = Math.max(e, Math.abs(st.eqeq / 15 - Number(row.eqofeq)));
  }
  const n = U.sidereal.length;
  validation({ item: `GMST, ${n} instants: largest difference`, published: "0.0001 s", modelled: `${fmt(g * 1000, 3)} ms`, err: g, tol: 0.0002, unit: "s", source: `${USNO} siderealtime` });
  // GAST, LAST and the equation of the equinoxes carry the nutation: DE440 ships IAU 1980 nutation angles (as Horizons
  // uses), USNO uses IAU 2000A. The 7 mas between them is the convention, declared.
  validation({ item: `GAST: largest difference (IAU 1980 nutation against USNO's IAU 2000A)`, published: "0.0001 s", modelled: `${fmt(a * 1000, 3)} ms`, err: a, tol: 0.001, unit: "s", source: `${USNO} siderealtime`, expect: "CALIBRATION" });
  validation({ item: `LMST and LAST: largest difference (LAST carries the nutation gap)`, published: "0.0001 s", modelled: `${fmt(l * 1000, 3)} ms`, err: l, tol: 0.001, unit: "s", source: `${USNO} siderealtime`, expect: "CALIBRATION" });
  validation({ item: `equation of the equinoxes: largest difference (the nutation gap)`, published: "0.0001 s", modelled: `${fmt(e * 1000, 3)} ms`, err: e, tol: 0.001, unit: "s", source: `${USNO} siderealtime`, expect: "CALIBRATION" });
});
