// Star places (web/almanac/stars.js) against Meeus, Astronomical Algorithms (2nd ed., 1998), examples 21.b and 23.a:
// theta Persei carried from J2000.0 to 2028 Nov 13.19 TD, mean place (precession and proper motion) and apparent
// place (plus nutation and aberration). Meeus's method is independent of ours: IAU 1976 precession angles, the FK5
// frame, Ron-Vondrak aberration and no light deflection; ours is IAU 2006 Fukushima-Williams with frame bias, DE440's
// nutation and the Earth's DE440 velocity in the relativistic aberration formula. The two differ by a few tens of
// milliarcseconds by construction (frame bias 17 mas, the precession models 0.1" over 29 years); the brief's
// requirement is 1 arcmin, the tolerance here 0.5 arcsec.
import { test } from "node:test";
import { createEphemeris } from "../web/almanac/ephemeris.js";
import { fromTT } from "../web/almanac/time.js";
import { starPlace } from "../web/almanac/stars.js";
import { bestSource } from "../bake/almanac/de440-node.mjs";
import { validation, fmt } from "./support/validation.mjs";

const eph = createEphemeris(bestSource().source);
const hms = (h, m, s) => (h + m / 60 + s / 3600) * 15;
const dms = (d, m, s) => d + m / 60 + s / 3600;
const sep = (a, b) => {
  const r = Math.PI / 180;
  const c = Math.sin(a.dec * r) * Math.sin(b.dec * r) + Math.cos(a.dec * r) * Math.cos(b.dec * r) * Math.cos((a.ra - b.ra) * r);
  return Math.acos(Math.min(1, c)) / r * 3600;
};
const SRC = "Meeus, Astronomical Algorithms 2nd ed. (1998)";

test("theta Persei, J2000.0 to 2028 Nov 13.19 TD: mean and apparent place against Meeus 21.b and 23.a", () => {
  const dec0 = dms(49, 13, 42.48);
  const star = { ra: hms(2, 44, 11.986), dec: dec0, pmRa: 0.03425 * 15 * 1000 * Math.cos(dec0 * Math.PI / 180), pmDec: -0.0895 * 1000 };
  const ti = fromTT(2462088.69);
  const p = starPlace(eph, ti, star);
  const mean = { ra: hms(2, 46, 11.331), dec: dms(49, 20, 54.54) };
  const app = { ra: hms(2, 46, 14.390), dec: dms(49, 21, 7.45) };
  const em = sep(p.meanOfDate, mean), ea = sep(p.apparent, app);
  validation({ item: "theta Persei mean place of date (precession, proper motion), 2028 Nov 13.19 TD", published: "2h46m11.331s +49d20'54.54\"", modelled: `${fmt(em, 3)}" away`, err: em, tol: 0.5, unit: "arcsec", source: `${SRC} example 21.b` });
  validation({ item: "theta Persei apparent place (plus nutation, aberration, light deflection)", published: "2h46m14.390s +49d21'07.45\"", modelled: `${fmt(ea, 3)}" away`, err: ea, tol: 0.5, unit: "arcsec", source: `${SRC} example 23.a` });
  // The step from mean to apparent: nutation and aberration together, which both sides compute independently.
  const dRa = (p.apparent.ra - p.meanOfDate.ra) * 3600 * Math.cos(app.dec * Math.PI / 180), dDec = (p.apparent.dec - p.meanOfDate.dec) * 3600;
  const mRa = (app.ra - mean.ra) * 3600 * Math.cos(app.dec * Math.PI / 180), mDec = (app.dec - mean.dec) * 3600;
  const es = Math.hypot(dRa - mRa, dDec - mDec);
  validation({ item: "nutation + aberration (apparent minus mean)", published: `${fmt(mRa, 2)}", ${fmt(mDec, 2)}"`, modelled: `${fmt(dRa, 2)}", ${fmt(dDec, 2)}"`, err: es, tol: 0.1, unit: "arcsec", source: `${SRC} examples 21.b, 23.a` });
});
