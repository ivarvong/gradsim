// The almanac's places against JPL Horizons (test/fixtures/almanac/horizons.json, fetched by
// bake/almanac/fetch_horizons.mjs; every query's exact URL is in the fixture). Horizons ran DE441; we run DE440.
//
// Conventions compared, as Horizons states them in its replies (kept in the fixture's `header`):
//   - astrometric RA/Dec (ICRF): light-time only, geocentric or topocentric. Pure geometry: tolerance 1".
//   - apparent RA/Dec (airless): light-time, the Sun's light bending, aberration (annual and diurnal), true equator
//     and equinox of date. Horizons refers "of date" through IAU 1976/1980 precession and nutation; the almanac uses
//     IAU 2006 precession with DE440's nutation. The two frames drift apart by about 0.3" per century from J2000, so
//     the of-date rows are compared twice: as the almanac computes them, and re-expressed with IAU 1976 precession.
//   - azimuth and elevation (airless): with USNO's UT1-UTC and pole (data/eop.js) against Horizons' own EOP file.
//     Only instants inside Horizons' data-based EOP coverage (to 2026-12-11) are compared; later ones depend on two
//     different predictions of UT1 and are reported separately.
//   - refraction: none (APPARENT='AIRLESS'); the refracted altitude is a separate function (rise/set test).
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { createEphemeris, place, moonGeometry, siderealTime, observer, apparentDirection, mxv, mxm, R1, R2, R3, ASEC, DEG, raDecOf, unit } from "../web/almanac/ephemeris.js";
import { instant, fromTT } from "../web/almanac/time.js";
import { bestSource } from "../bake/almanac/de440-node.mjs";
import { validation, separation, fmt } from "./support/validation.mjs";

const H = JSON.parse(readFileSync(new URL("fixtures/almanac/horizons.json", import.meta.url), "utf8"));
const { source } = bestSource();
const eph = createEphemeris(source);
const SRC = "JPL Horizons API (DE441), queries in test/fixtures/almanac/horizons.json";
const EOP_DATA_END = Date.parse("2026-12-11T00:00:00Z");
const col = (r, pre, has) => r[Object.keys(r).find((k) => k.startsWith(pre) && (!has || k.includes(has)))];

// IAU 1976 precession (Lieske 1977, as Meeus eq. 21.2) and IAU 1980 obliquity with DE440's nutation, plus the ICRS
// frame bias (IERS TN 36 eq. 5.17): the of-date frame Horizons reports in.
function npb1976(jdTT, dpsi, deps) {
  const t = (jdTT - 2451545) / 36525;
  const zeta = (2306.2181 * t + 0.30188 * t * t + 0.017998 * t ** 3) * ASEC;
  const z = (2306.2181 * t + 1.09468 * t * t + 0.018203 * t ** 3) * ASEC;
  const th = (2004.3109 * t - 0.42665 * t * t - 0.041833 * t ** 3) * ASEC;
  const eps = (84381.448 - 46.8150 * t - 0.00059 * t * t + 0.001813 * t ** 3) * ASEC;
  const P = mxm(R3(-z), mxm(R2(th), R3(-zeta)));
  const N = mxm(R1(-(eps + deps)), mxm(R3(-dpsi), R1(eps)));
  const B = mxm(R1(0.0068192 * ASEC), mxm(R2(-0.041775 * Math.sin(84381.448 * ASEC) * ASEC), R3(-0.0146 * ASEC)));
  return mxm(N, mxm(P, B));
}

// Horizons' horizon convention: azimuth and elevation from the apparent place of date, the hour angle from the local
// apparent sidereal time on the instantaneous (CIP) meridian, lon + (x sin lon + y cos lon) tan lat, and the
// geodetic latitude unchanged (found by comparison: with the CIP latitude lat + x cos lon - y sin lon as well the
// residual is 0.44", without it 0.09"). The almanac instead turns the direction into the Earth-fixed (ITRS) horizon,
// rigorously (IERS TN 36 eq. 5.3), whose north is the ITRS pole's meridian; the two differ by up to 1.3" at 70 N.
function horizonsAzEl(eph, ti, site, raDeg, decDeg) {
  const st = siderealTime(eph, ti, site.lon, site.lat);
  const lat = site.lat * DEG;
  const H = (st.last * 15 - raDeg) * DEG, d = decDeg * DEG;
  const el = Math.asin(Math.sin(lat) * Math.sin(d) + Math.cos(lat) * Math.cos(d) * Math.cos(H));
  const az = Math.atan2(-Math.cos(d) * Math.sin(H), Math.sin(d) * Math.cos(lat) - Math.cos(d) * Math.sin(lat) * Math.cos(H));
  return { azimuth: ((az / DEG) % 360 + 360) % 360, altitude: el / DEG };
}

// Mars to Neptune are DE440's system barycentres; Horizons answered for the planets' centres (499 ... 899). The
// centre's offset from its barycentre bounds the distance rows. Measured in Horizons itself (VECTORS, 500@0,
// 2024-04-08 18:00 TDB): Uranus 799 is 990 km from barycentre 7, Neptune 899 is 280 km from 8; Jupiter's Galilean
// moons and Saturn's Titan move theirs by up to about 250 and 300 km. Mars is within metres.
const OFFSET_KM = { jupiter: 300, saturn: 350, uranus: 1100, neptune: 400 };

function instantOf(q, i) {
  return q.timeType === "UT" ? instant(Date.parse(q.times[i])) : fromTT(q.times[i]);
}

test("positions of the Sun, the Moon and the planets against JPL Horizons, 2024-2027, seven sites and the geocentre", () => {
  const bodies = [...new Set(H.queries.map((q) => q.body))];
  for (const body of bodies) {
    let astro = 0, app = 0, app76 = 0, hz = 0, hzCip = 0, hzPred = 0, dist = 0, n = 0, nh = 0, np = 0;
    for (const q of H.queries.filter((x) => x.kind === "window" && x.body === body)) {
      const site = H.sites[q.site];
      q.rows.forEach((r, i) => {
        const ti = instantOf(q, i);
        const obs = observer(eph, ti, site);
        const p = place(eph, ti, body, site, { obs });
        astro = Math.max(astro, separation(p.astrometric.ra, p.astrometric.dec, col(r, "R.A.", "ICRF"), col(r, "DEC", "ICRF")));
        app = Math.max(app, separation(p.apparent.ra, p.apparent.dec, col(r, "R.A.", "app"), col(r, "DEC", "app")));
        const v76 = raDecOf(mxv(npb1976(ti.jdTT, obs.eo.dpsi, obs.eo.deps), p.u));
        app76 = Math.max(app76, separation(v76.ra, v76.dec, col(r, "R.A.", "app"), col(r, "DEC", "app")));
        if (ti.ms <= EOP_DATA_END) dist = Math.max(dist, Math.abs(p.distanceKm / 149597870.7 - r.delta) * 149597870.7);
        n++;
        if (site) {
          const e = separation(p.azimuth, p.altitude, col(r, "Azimuth"), col(r, "Elevation"));
          const c = horizonsAzEl(eph, ti, site, v76.ra, v76.dec);
          const ec = separation(c.azimuth, c.altitude, col(r, "Azimuth"), col(r, "Elevation"));
          if (ti.ms <= EOP_DATA_END) { hz = Math.max(hz, e); hzCip = Math.max(hzCip, ec); nh++; } else { hzPred = Math.max(hzPred, e); np++; }
        }
      });
    }
    validation({ item: `${body}: astrometric RA/Dec (ICRF, light-time), ${n} site-instants 2024-2027, largest difference`, published: "0 arcsec", modelled: `${fmt(astro)} arcsec`, err: astro, tol: 1, unit: "arcsec", source: SRC });
    validation({ item: `${body}: apparent RA/Dec of date (IAU 1976 frame as Horizons), largest difference`, published: "0 arcsec", modelled: `${fmt(app76)} arcsec`, err: app76, tol: 1, unit: "arcsec", source: SRC });
    validation({ item: `${body}: apparent RA/Dec of date (almanac's IAU 2006 frame), largest difference`, published: "0 arcsec", modelled: `${fmt(app)} arcsec`, err: app, tol: 1, unit: "arcsec", source: SRC });
    validation({ item: `${body}: airless azimuth/elevation on the CIP meridian (Horizons' convention), ${nh} instants with measured EOP`, published: "0 arcsec", modelled: `${fmt(hzCip)} arcsec`, err: hzCip, tol: 1, unit: "arcsec", source: SRC });
    validation({ item: `${body}: airless azimuth/elevation in the ITRS horizon (almanac), same instants (convention gap, polar motion)`, published: "0 arcsec", modelled: `${fmt(hz)} arcsec`, err: hz, tol: 1.5, unit: "arcsec", source: SRC, expect: "CALIBRATION" });
    validation({ item: `${body}: airless azimuth/elevation, ${np} instants after 2026-12-11 (two predictions of UT1)`, published: "0 arcsec", modelled: `${fmt(hzPred)} arcsec`, err: hzPred, tol: 1, unit: "arcsec", source: SRC + "; USNO finals2000A predictions vs Horizons' eop.261211", expect: "CALIBRATION" });
    validation({ item: `${body}: distance (light-time range), instants with measured EOP, largest difference`, published: "0 km", modelled: `${fmt(dist)} km`, err: dist, tol: OFFSET_KM[body] ?? 0.01, unit: "km", source: SRC + (OFFSET_KM[body] ? "; DE440 gives the system barycentre, Horizons the planet's centre" : "") });
  }
});

test("geocentric places across the whole DE440 span, 1550-2650, TT instants (Delta T taken out)", () => {
  for (const q of H.queries.filter((x) => x.kind === "span")) {
    let astro = 0, app = 0, app76 = 0;
    q.rows.forEach((r, i) => {
      const ti = instantOf(q, i);
      const obs = observer(eph, ti, null);
      const p = place(eph, ti, q.body, null, { obs });
      astro = Math.max(astro, separation(p.astrometric.ra, p.astrometric.dec, col(r, "R.A.", "ICRF"), col(r, "DEC", "ICRF")));
      app = Math.max(app, separation(p.apparent.ra, p.apparent.dec, col(r, "R.A.", "app"), col(r, "DEC", "app")));
      const v76 = raDecOf(mxv(npb1976(ti.jdTT, obs.eo.dpsi, obs.eo.deps), p.u));
      app76 = Math.max(app76, separation(v76.ra, v76.dec, col(r, "R.A.", "app"), col(r, "DEC", "app")));
    });
    const years = `${q.times.length} instants ${fmtYear(q.times[0])}-${fmtYear(q.times.at(-1))}`;
    const what = ["sun", "moon", "mercury", "venus"].includes(q.body) ? q.body : `${q.body} (system barycentre)`;
    validation({ item: `${what}: geocentric astrometric RA/Dec, ${years}`, published: "0 arcsec", modelled: `${fmt(astro)} arcsec`, err: astro, tol: 1, unit: "arcsec", source: SRC });
    validation({ item: `${what}: geocentric apparent RA/Dec of date, IAU 1976 frame as Horizons, ${years}`, published: "0 arcsec", modelled: `${fmt(app76)} arcsec`, err: app76, tol: 1, unit: "arcsec", source: SRC });
    // IAU 2006 against IAU 1976 precession: the convention gap, not an error of either (Capitaine et al. 2003).
    validation({ item: `${what}: geocentric apparent RA/Dec of date, almanac's IAU 2006 frame, ${years} (convention gap)`, published: "0 arcsec", modelled: `${fmt(app)} arcsec`, err: app, tol: 1, unit: "arcsec", source: SRC, expect: "CALIBRATION" });
  }
});

const fmtYear = (jd) => (2000 + (jd - 2451545) / 365.25).toFixed(0);

test("sidereal time and the Moon's phase and libration against Horizons", () => {
  let last = 0, n = 0, illum = 0, sto = 0, lib = 0, nm = 0, subsun = 0;
  for (const q of H.queries.filter((x) => x.kind === "window")) {
    const site = H.sites[q.site];
    q.rows.forEach((r, i) => {
      const ti = instantOf(q, i);
      if (ti.ms > EOP_DATA_END) return;
      if (site && q.body === "sun") {
        const st = siderealTime(eph, ti, site.lon, site.lat);
        let d = (st.last - r.L_Ap_Sid_Time) * 3600;
        d -= 86400 * Math.round(d / 86400);
        last = Math.max(last, Math.abs(d)); n++;
      }
      if (q.body === "moon") {
        const g = moonGeometry(eph, ti, site);
        illum = Math.max(illum, Math.abs(g.illuminatedFraction * 100 - r["Illu%"]));
        sto = Math.max(sto, Math.abs(g.phaseAngle - r["S-T-O"]));
        lib = Math.max(lib, separation(g.subObserver.lon, g.subObserver.lat, r["ObsSub-LON"], r["ObsSub-LAT"]));
        subsun = Math.max(subsun, separation(g.subSolar.lon, g.subSolar.lat, r["SunSub-LON"], r["SunSub-LAT"]));
        nm++;
      }
    });
  }
  validation({ item: `local apparent sidereal time, ${n} site-instants with measured EOP (polar motion in the local meridian)`, published: "0 s", modelled: `${fmt(last, 4)} s`, err: last, tol: 0.01, unit: "s", source: SRC });
  validation({ item: `Moon illuminated fraction, ${nm} site-instants`, published: "0 %", modelled: `${fmt(illum, 4)} %`, err: illum, tol: 0.01, unit: "%", source: SRC });
  validation({ item: "Moon phase angle (Sun-target-observer)", published: "0 deg", modelled: `${fmt(sto, 4)} deg`, err: sto, tol: 0.001, unit: "deg", source: SRC });
  validation({ item: "Moon sub-observer point (libration, ME frame from DE440 librations)", published: "0 arcsec", modelled: `${fmt(lib, 2)} arcsec`, err: lib, tol: 3.6, unit: "arcsec", source: SRC });
  validation({ item: "Moon sub-solar point (ME frame)", published: "0 arcsec", modelled: `${fmt(subsun, 2)} arcsec`, err: subsun, tol: 3.6, unit: "arcsec", source: SRC });
});
