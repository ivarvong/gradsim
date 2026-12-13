// The night sky in physical units (web/almanac/nightsky.js): planet and Moon magnitudes against JPL Horizons' APmag
// (test/fixtures/almanac/horizons.json, geocentric, 10 instants 2024-2027 per body; Horizons states it uses Mallama &
// Hilton 2018 for the planets), and the module's unit conversions against the anchors their sources give.
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { createEphemeris, place, observer } from "../web/almanac/ephemeris.js";
import { instant } from "../web/almanac/time.js";
import { planetMagnitude, moonMagnitude, illuminance, irradianceV, colourTemperature, S10_V_MAG_ARCSEC2, S10_RADIANCE_500, radianceOfSurfaceBrightness, vanRhijn, starSpectralIrradiance } from "../web/almanac/nightsky.js";
import { bestSource } from "../bake/almanac/de440-node.mjs";
import { validation, fmt } from "./support/validation.mjs";

const HZ = JSON.parse(readFileSync(new URL("fixtures/almanac/horizons.json", import.meta.url), "utf8"));
const eph = createEphemeris(bestSource().source);
const AU = 149597870.7;
// Saturn's ring opening as Horizons applies Mallama & Hilton's ring term, found by comparison and stated: the geometric
// mean of the planetocentric sub-Earth and sub-Sun latitudes (Horizons prints planetodetic ones; Saturn's flattening
// 0.09796 converts them), zero when the Sun and the Earth see opposite faces. With the sub-Earth latitude alone the
// difference reaches 0.13 mag.
const SATURN_F = 0.09796;
const centric = (d) => Math.atan((1 - SATURN_F) ** 2 * Math.tan(d * Math.PI / 180)) * 180 / Math.PI;
const ringTilt = (be, bs) => (be * bs <= 0 ? 0 : Math.sqrt(centric(be) * centric(bs)));

test("planet and Moon magnitudes against Horizons APmag (Mallama & Hilton 2018; Allen for the Moon)", () => {
  for (const body of ["mercury", "venus", "mars", "jupiter", "saturn", "uranus", "neptune", "moon"]) {
    const q = HZ.queries.find((x) => x.site === "geocentre" && x.body === body && x.kind === "window");
    let worst = 0, n = 0;
    for (const r of q.rows) {
      const ms = (r["Date_________JDUT"] - 2440587.5) * 864e5;
      const ti = instant(ms);
      const obs = observer(eph, ti, null);
      const p = place(eph, ti, body, null, { obs });
      // Heliocentric distance of the body at the light-time-retarded instant.
      const b = eph.state(body, ti.jdTDB - p.lt).pos, s = eph.state("sun", ti.jdTDB - p.lt).pos;
      const rAu = Math.hypot(b[0] - s[0], b[1] - s[1], b[2] - s[2]) / AU;
      const alpha = r["S-T-O"];
      const V = body === "moon" ? moonMagnitude(alpha, p.distanceKm, rAu)
        : planetMagnitude(body, rAu, p.distanceKm / AU, alpha, { ringTilt: ringTilt(r["ObsSub-LAT"], r["SunSub-LAT"]), subLatitude: r["ObsSub-LAT"] });
      worst = Math.max(worst, Math.abs(V - r.APmag));
      n++;
    }
    // Mars: Horizons includes Mallama & Hilton's L(lambda_e) rotation term, not modelled here (declared).
    const tol = body === "mars" ? 0.1 : 0.02;
    validation({ item: `${body} visual magnitude, ${n} instants 2024-2027: largest difference`, published: "APmag, 0.001-0.01 mag", modelled: `${fmt(worst, 3)} mag`, err: worst, tol, unit: "mag", source: `JPL Horizons APmag, ${q.url.slice(0, 60)}...`, expect: body === "mars" ? "CALIBRATION" : "PASS" });
  }
});

test("photometric units against their sources' anchors", () => {
  const sun = illuminance(-26.74), moon = illuminance(-12.73);
  validation({ item: "Sun's illuminance outside the atmosphere from V = -26.74", published: "1.27e5 lux (solar constant x 93 lm/W)", modelled: `${fmt(sun, 0)} lux`, err: sun / 1.27e5 - 1, tol: 0.03, source: "Schaefer 1990 PASP 102, 212 zero point" });
  validation({ item: "Full Moon's illuminance from V = -12.73", published: "about 0.3 lux", modelled: `${fmt(moon, 3)} lux`, err: moon / 0.3 - 1, tol: 0.1, source: "Schaefer 1990; Allen 1976" });
  const sunIrr = irradianceV(-26.74);   // W m^-2 nm^-1 at 545 nm
  validation({ item: "Sun's spectral irradiance at 545 nm from V = -26.74", published: "1.86 W m^-2 nm^-1 (ASTM E-490 near 545 nm)", modelled: `${fmt(sunIrr, 3)}`, err: sunIrr / 1.86 - 1, tol: 0.05, source: "Bessell, Castelli & Plez 1998 zero point; ASTM E-490 AM0", expect: "CALIBRATION" });
  const t = colourTemperature(0.65);
  validation({ item: "Colour temperature at B-V = 0.65 (the Sun)", published: "about 5800 K", modelled: `${fmt(t, 0)} K`, err: t / 5800 - 1, tol: 0.03, source: "Ballesteros 2012 EPL 97 34008" });
  // S10: 27.78 V mag/arcsec^2 by definition; through the V zero point that is 1.20e-8 W m^-2 sr^-1 um^-1 at 545 nm,
  // against Leinert's 1.28e-8 at 500 nm for a solar spectrum (the Sun is about 5% brighter at 500 than at 545 nm).
  const r545 = radianceOfSurfaceBrightness(S10_V_MAG_ARCSEC2);
  validation({ item: "1 S10 as radiance: through the V zero point (545 nm) against Leinert's value (500 nm)", published: `${S10_RADIANCE_500 * 1e3} W m^-2 sr^-1 um^-1`, modelled: `${(r545 * 1e3).toExponential(3)} at 545 nm`, err: r545 / S10_RADIANCE_500 - 1, tol: 0.1, source: "Leinert et al. 1998 A&AS 127, 1" });
  const vr = vanRhijn(90, 90);
  validation({ item: "van Rhijn factor at the horizon for a layer at 90 km", published: "about 5.9", modelled: fmt(vr, 2), err: vr / 5.9 - 1, tol: 0.05, source: "Leinert et al. 1998 eq. 13" });
  // A star's blackbody spectrum is normalised to its V flux at 545 nm.
  const e = starSpectralIrradiance(1, 0.0, 545) / irradianceV(1);
  validation({ item: "star spectrum normalisation at 545 nm", published: "1", modelled: fmt(e, 6), err: e - 1, tol: 1e-9, source: "construction" });
});
