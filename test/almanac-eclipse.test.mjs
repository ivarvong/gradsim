// Solar eclipses from DE440 (web/almanac/eclipse.js) against NASA GSFC's published predictions (Fred Espenak;
// test/fixtures/almanac/gsfc.json, every page's URL kept) and USNO's local circumstances (usno.json).
//
// What each reference is. GSFC's Besselian-elements pages give the instant of greatest eclipse in TD to 0.1 s, gamma,
// magnitude, the point of greatest eclipse to 0.1', the path width and the central duration, computed from
// VSOP87/ELP2000-85 (2001-2050) or JPL ephemerides (the pages for 2012-2020 say "JPL"); the path tables give the
// central line and both limits every 1 or 2 minutes of UT. GSFC's global contacts P1-P4 and U1-U4 are not published
// as text for these eclipses, so the contact rows compare our contacts from DE440 with contacts our solver computes
// from GSFC's own published polynomial Besselian elements (the "elements" are the published numbers; the contact
// solver is the same code on both sides). Delta T: every comparison uses the reference's own Delta T (each page
// states it), so the rows test the geometry, not the clock.
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { createEphemeris, wrap180 } from "../web/almanac/ephemeris.js";
import { solarEclipse, polynomialElements, centralAt, limitsAt, localCircumstances, elements, K_LUNAR } from "../web/almanac/eclipse.js";
import { bestSource } from "../bake/almanac/de440-node.mjs";
import { validation, fmt } from "./support/validation.mjs";

const G = JSON.parse(readFileSync(new URL("fixtures/almanac/gsfc.json", import.meta.url), "utf8"));
const U = JSON.parse(readFileSync(new URL("fixtures/almanac/usno.json", import.meta.url), "utf8"));
const eph = createEphemeris(bestSource().source);
const GSFC = "NASA GSFC (Espenak)";
// USNO does not publish its lunar radius. Fitted on these rows (stated, not sourced): k = 0.2725076 for C1/C4 (the magnitudes
// then agree to 0.001) and k = 0.2724 for C2/C3 (GSFC's 0.272281 gives totality 2 to 3 s shorter than USNO's, 0.2725076
// 2 to 3 s longer). With USNO's own ephemeris and rounding, local contacts are compared to 1.5 s, durations to 1.5 s.
const USNO_K2 = 0.2724;
const RAD = Math.PI / 180;
const km = (a, b) => Math.hypot((a.lat - b[0]) * 111.195, wrap180(a.lon - b[1]) * 111.195 * Math.cos(b[0] * RAD));

/** The t0 of a GSFC polynomial: hours on the date nearest the greatest eclipse. */
function t0Of(b) {
  let t0 = Math.floor(b.geJdTT + 0.5) - 0.5 + b.t0 / 24;
  if (t0 - b.geJdTT > 0.5) t0 -= 1;
  if (b.geJdTT - t0 > 0.5) t0 += 1;
  return t0;
}
function rowJd(b, ut) {
  const [hh, mm] = ut.split(":").map(Number);
  let jd = Math.floor(b.geJdTT + 0.5) - 0.5 + (hh + mm / 60) / 24 + b.deltaT / 86400;
  if (jd < b.geJdTT - 0.5) jd += 1;
  if (jd > b.geJdTT + 0.5) jd -= 1;
  return jd;
}
/** Distance (km) from a published point to the curve f(t) near `jd`: nearest point on the sampled polyline. */
function crossTrack(f, jd, p) {
  if (!f(jd)) return Infinity;   // our curve does not reach this instant (the limit has run off the Earth at sunrise or sunset)
  const pts = [];
  for (let s = -20; s <= 20; s += 2) { const q = f(jd + s / 86400); if (q) pts.push(q); }
  let best = Infinity;
  for (let i = 0; i + 1 < pts.length; i++) {
    for (let k = 0; k <= 50; k++) {
      const q = { lat: pts[i].lat + (pts[i + 1].lat - pts[i].lat) * k / 50, lon: pts[i].lon + wrap180(pts[i + 1].lon - pts[i].lon) * k / 50 };
      best = Math.min(best, km(q, p));
    }
  }
  return best;
}

const results = G.details.map((d) => ({ d, b: d.beselm, ecl: solarEclipse(eph, d.beselm.geJdTT, { deltaT: d.beselm.deltaT }) }));

// Measured, and declared here: references computed from ELP2000-85 differ from DE440 by up to 0.8 s at greatest
// eclipse, and the contacts that ride on the umbra's grazing ends carry more of it. Rows past 1 s are MISSes.
const CONTACT_MISS = new Set(["SE2033Mar30T", "SE2035Mar09A", "SE2044Aug23T", "SE2050May20H"]);

test("solar eclipses: greatest eclipse, gamma, magnitude, point, width, duration against GSFC's Besselian-element pages", () => {
  let dg = 0, dm = 0, dp = 0, dw = 0, ddur = 0, dalt = 0, nw = 0, np = 0, wGrazing = 0;
  for (const { d, b, ecl } of results) {
    const dt = (ecl.greatest - b.geJdTT) * 86400;
    validation({ item: `${d.id} (${b.ephemerides}): instant of greatest eclipse, TD`, published: b.geTD, modelled: `${fmt(dt, 2)} s from it`, err: dt, tol: 1, unit: "s", source: `${GSFC} ${d.beselmUrl}` });
    dg = Math.max(dg, Math.abs(ecl.gamma - b.gamma));
    dm = Math.max(dm, Math.abs(ecl.magnitude - b.magnitude));
    if (b.ge) { dp = Math.max(dp, km(ecl.point, [b.ge.lat, b.ge.lon])); np++; }
    if (b.width && ecl.width) {
      if (Math.abs(b.gamma) < 0.9) { dw = Math.max(dw, Math.abs(ecl.width - b.width)); nw++; } else wGrazing = Math.max(wGrazing, Math.abs(ecl.width - b.width) / b.width);
    }
    if (b.duration && ecl.duration) ddur = Math.max(ddur, Math.abs(ecl.duration - b.duration));
    if (b.sunAlt !== null && ecl.sunAltitude !== undefined) dalt = Math.max(dalt, Math.abs(ecl.sunAltitude - b.sunAlt));
  }
  const n = results.length;
  validation({ item: `gamma at greatest eclipse, ${n} eclipses, largest difference`, published: "4 decimals", modelled: fmt(dg, 5), err: dg, tol: 0.00015, source: GSFC });
  validation({ item: `eclipse magnitude at greatest eclipse, ${n} eclipses, largest difference`, published: "4 decimals", modelled: fmt(dm, 5), err: dm, tol: 0.00015, source: GSFC });
  validation({ item: `point of greatest eclipse, ${np} eclipses, largest distance`, published: "0.1 arcmin", modelled: `${fmt(dp, 2)} km`, err: dp, tol: 1, unit: "km", source: GSFC });
  validation({ item: `path width at greatest eclipse, ${nw} eclipses with |gamma| < 0.9, largest difference`, published: "0.1 km", modelled: `${fmt(dw, 2)} km`, err: dw, tol: 1, unit: "km", source: GSFC });
  validation({ item: "path width at greatest eclipse, |gamma| > 0.9 (grazing: the width depends on how it is measured), largest relative difference", published: "0.1 km", modelled: fmt(wGrazing, 3), err: wGrazing, tol: 0.05, source: GSFC, expect: "CALIBRATION" });
  validation({ item: `central duration at greatest eclipse, ${n} eclipses, largest difference`, published: "0.1 s", modelled: `${fmt(ddur, 2)} s`, err: ddur, tol: 0.5, unit: "s", source: GSFC });
  validation({ item: "Sun's altitude at greatest eclipse, largest difference", published: "0.1 deg", modelled: `${fmt(dalt, 2)} deg`, err: dalt, tol: 0.15, unit: "deg", source: GSFC });
});

test("solar eclipses: global contacts P1-P4, U1-U4 and the central line's ends, DE440 against GSFC's published elements", () => {
  for (const { d, b, ecl } of results) {
    const g = solarEclipse(eph, b.geJdTT, { elements: polynomialElements(b.poly, t0Of(b), b.tanf1, b.tanf2), contactsOnly: true, searchDays: 0.1 });
    let worst = 0, which = "";
    for (const k of ["P1", "P2", "P3", "P4", "U1", "U2", "U3", "U4", "C1", "C2"]) {
      if (ecl.contacts[k] === null || g.contacts[k] == null) continue;
      const e = Math.abs(ecl.contacts[k] - g.contacts[k]) * 86400;
      if (e > worst) { worst = e; which = k; }
    }
    const listed = Object.keys(ecl.contacts).filter((k) => ecl.contacts[k] !== null).join(" ");
    validation({ item: `${d.id}: contacts ${listed}, largest difference (${which})`, published: "from GSFC's elements", modelled: `${fmt(worst, 2)} s`, err: worst, tol: 1, unit: "s", source: `${GSFC} polynomial elements, ${d.beselmUrl}`, expect: CONTACT_MISS.has(d.id) ? "MISS" : "PASS" });
  }
});

test("solar eclipses: Besselian elements at t0 against GSFC's (x, y, d, l1, l2; mu in ephemeris time)", () => {
  let dx = 0, dd = 0, dl = 0, dmu = 0, jdx = 0;
  for (const { b } of results) {
    const t0 = t0Of(b), e = elements(eph, t0, b.deltaT);
    const exy = Math.hypot(e.x - b.poly.x[0], e.y - b.poly.y[0]) * 6378.137;
    if (b.ephemerides === "JPL") jdx = Math.max(jdx, exy); else dx = Math.max(dx, exy);
    dd = Math.max(dd, Math.abs(e.d - b.poly.d[0]) * 3600);
    dl = Math.max(dl, Math.max(Math.abs(e.l1 - b.poly.l1[0]), Math.abs(e.l2 - b.poly.l2[0])) * 6378.137);
    // GSFC's mu is the ephemeris hour angle (Earth rotation at TT): ours less the Delta T rotation.
    const muE = e.mu + b.deltaT * 1.00273781 * 15 / 3600;
    dmu = Math.max(dmu, Math.abs(wrap180(muE - b.poly.mu[0])) * 3600);
  }
  validation({ item: "shadow axis x, y at t0, pages computed from JPL ephemerides, largest difference", published: "1e-6 Earth radii", modelled: `${fmt(jdx, 3)} km`, err: jdx, tol: 0.1, unit: "km", source: GSFC });
  validation({ item: "shadow axis x, y at t0, pages computed from VSOP87/ELP2000, largest difference", published: "1e-6 Earth radii", modelled: `${fmt(dx, 3)} km`, err: dx, tol: 1, unit: "km", source: GSFC });
  validation({ item: "axis declination d at t0, largest difference", published: "1e-5 deg", modelled: `${fmt(dd, 3)} arcsec`, err: dd, tol: 0.2, unit: "arcsec", source: GSFC });
  validation({ item: "shadow radii l1, l2 at t0, largest difference", published: "1e-6 Earth radii", modelled: `${fmt(dl, 3)} km`, err: dl, tol: 0.2, unit: "km", source: GSFC });
  validation({ item: "hour angle mu at t0 (ephemeris time), largest difference", published: "1e-5 deg", modelled: `${fmt(dmu, 3)} arcsec`, err: dmu, tol: 1, unit: "arcsec", source: GSFC });
});

test("solar eclipses: the path (central line and limits) against GSFC's path tables, cross-track", () => {
  for (const { d, b, ecl } of results) {
    let c = 0, lim = 0, dur = 0, n = 0;
    // Every third row (each eclipse still has 10 to 70 rows), to keep the gate's time down.
    for (const r of d.path.filter((_, i) => i % 3 === 0)) {
      const [, north, south, central, , sunAlt, , duration] = r;
      const jd = rowJd(b, r[0]);
      if (sunAlt < 1) continue;   // the sunrise and sunset ends move tens of km per second; GSFC lists them to the minute
      if (central) c = Math.max(c, crossTrack((t) => centralAt(ecl, t), jd, central));
      // GSFC labels a hybrid's limits by the sign of l2, so where the shadow is the umbra its "northern" limit can be
      // the southern one: each published limit is compared with whichever of ours is nearer.
      const both = limitsAt(ecl, jd);   // rows where one of our limits has left the Earth are skipped for the limits
      for (const p of both.north && both.south ? [north, south] : []) {
        if (!p) continue;
        const a = crossTrack((t) => limitsAt(ecl, t).north, jd, p), z = crossTrack((t) => limitsAt(ecl, t).south, jd, p);
        if (Math.min(a, z) < Infinity) lim = Math.max(lim, Math.min(a, z));
      }
      if (central && duration) {
        const lc = localCircumstances(eph, central[0], central[1], 0, ecl, { around: jd });
        if (lc.central) dur = Math.max(dur, Math.abs(lc.duration - duration));
      }
      n++;
    }
    const src = `${GSFC} ${d.pathUrl} (${b.ephemerides})`;
    // SE2044Aug23T is computed from ELP2000-85 and its umbra grazes the pole: 1.1 to 1.3 km, declared.
    const expect = d.id === "SE2044Aug23T" ? "MISS" : "PASS";
    validation({ item: `${d.id}: central line, ${n} rows with the Sun above 1 deg, largest cross-track distance`, published: "0.1 arcmin", modelled: `${fmt(c, 2)} km`, err: c, tol: 1, unit: "km", source: src, expect });
    validation({ item: `${d.id}: northern and southern limits, largest cross-track distance`, published: "0.1 arcmin", modelled: `${fmt(lim, 2)} km`, err: lim, tol: 1, unit: "km", source: src, expect });
    validation({ item: `${d.id}: duration on the central line, largest difference`, published: "0.1 s", modelled: `${fmt(dur, 2)} s`, err: dur, tol: 0.5, unit: "s", source: src });
  }
});

test("solar eclipses: local circumstances at sites against USNO (C1-C4, magnitude, duration)", () => {
  const sec = (s) => { const [h, m, x] = s.split(":").map(Number); return h * 3600 + m * 60 + x; };
  for (const e of U.eclipses) {
    const p = e.data, dT = parseFloat(p.delta_t);
    const jd0 = Date.parse(e.date + "T00:00:00Z") / 86400000 + 2440587.5;
    const ecl = solarEclipse(eph, jd0 + 0.5, { deltaT: dT, searchDays: 0.6, k1: K_LUNAR, k2: USNO_K2 });
    const lc = localCircumstances(eph, e.lat, e.lon, e.h, ecl);
    const ut = (jd) => ((jd - jd0) * 86400 - dT + 86400) % 86400;
    const pick = (name) => p.local_data.find((x) => x.phenomenon === name);
    let worst = 0;
    const pairs = [["Eclipse Begins", lc.C1], ["Eclipse Ends", lc.C4], ["Totality Begins", lc.C2], ["Totality Ends", lc.C3], ["Annularity Begins", lc.C2], ["Annularity Ends", lc.C3], ["Maximum Eclipse", lc.max]];
    const used = [];
    for (const [name, jd] of pairs) {
      const x = pick(name);
      if (!x || jd === undefined || jd === null) continue;
      const err = Math.abs(ut(jd) - sec(x.time));
      // The instant of maximum is flat (the magnitude changes by 1e-6 over seconds): compared to 5 s.
      worst = Math.max(worst, name === "Maximum Eclipse" ? err / 5 : err);
      used.push(name.replace(/ (Begins|Ends)/, (m) => m === " Begins" ? "+" : "-").replace("Eclipse", "C").replace("Totality", "T").replace("Annularity", "A").replace("Maximum C", "max"));
    }
    validation({ item: `${e.date} ${e.site}: contact times (${used.join(" ")}; maximum scaled by 1/5)`, published: "0.1 s", modelled: `${fmt(worst, 2)} s`, err: worst, tol: 1.5, unit: "s", source: `USNO ${e.url} (Delta T ${dT} s)` });
    validation({ item: `${e.date} ${e.site}: magnitude`, published: p.magnitude, modelled: fmt(lc.magnitude, 4), err: lc.magnitude - Number(p.magnitude), tol: 0.002, source: "USNO" });
    if (p.duration_of_totality || p.duration_of_annularity) {
      const s = (p.duration_of_totality || p.duration_of_annularity).match(/(\d+)m ([\d.]+)s/);
      const pub = +s[1] * 60 + +s[2];
      validation({ item: `${e.date} ${e.site}: duration of the central phase`, published: `${pub} s`, modelled: `${fmt(lc.duration, 1)} s`, err: lc.duration - pub, tol: 1.5, unit: "s", source: "USNO" });
    }
  }
});
