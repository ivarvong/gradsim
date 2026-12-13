// Rise, set, transit and twilight from DE440, in the conventions of the US Naval Observatory's Astronomical
// Applications Department (its "Rise/Set/Transit/Twilight" data service, aa.usno.navy.mil/data/RS_OneDay):
//
//   Sun rise and set     the upper limb on a sea-level horizon: centre's airless topocentric altitude -0.8333 deg
//                        (16' semidiameter + 34' horizontal refraction)
//   Moon rise and set    the upper limb: -(34' refraction + the Moon's topocentric semidiameter), airless altitude
//   civil, nautical and  the Sun's centre at -6, -12, -18 deg (geometric, no refraction)
//   astronomical twilight
//   upper transit        local apparent hour angle 0
//
// Times are found to 1 s by bisection inside 10-minute steps, so two events of one kind closer than 10 minutes would
// be missed (it does not happen for the Sun and Moon away from the poles' grazing days).
import { place, observer } from "./ephemeris.js";
import { instant } from "./time.js";

const THRESHOLD = { rise: -0.8333, civil: -6, nautical: -12, astronomical: -18 };

function altitudeFn(eph, body, geo, timeOpts) {
  return (ms) => {
    const ti = instant(ms, timeOpts);
    const p = place(eph, ti, body, geo, { obs: observer(eph, ti, geo) });
    return p;
  };
}

function bisect(f, a, b, fa) {
  while (b - a > 500) {
    const m = (a + b) / 2, fm = f(m);
    if ((fm < 0) === (fa < 0)) { a = m; fa = fm; } else b = m;
  }
  return (a + b) / 2;
}

/**
 * Events on the UTC day starting at `dayMs` (ms, 00:00 UTC) for `body` ("sun" or "moon", or any planet with its
 * centre on the -0.5667 deg horizon) at `geo` {lat, lon, h}. Returns a list of { phen, ms } in time order, phen as
 * USNO names them ("Rise", "Set", "Upper Transit", "Begin Civil Twilight", "End Civil Twilight", ...).
 */
export function riseSetDay(eph, dayMs, geo, body = "sun", opts = {}) {
  const at = altitudeFn(eph, body, geo, opts.time);
  const step = 10 * 60e3, end = dayMs + 86400e3;
  const samples = [];
  for (let t = dayMs; t <= end + 1; t += step) samples.push([t, at(t)]);
  const out = [];
  const horizon = (p) => (body === "sun" ? THRESHOLD.rise : body === "moon" ? -(34 / 60) - p.angularRadius : -(34 / 60));
  const kinds = [["Rise", "Set", (p) => p.altitude - horizon(p)]];
  if (body === "sun") {
    for (const [name, h] of [["Civil", THRESHOLD.civil], ["Nautical", THRESHOLD.nautical], ["Astronomical", THRESHOLD.astronomical]]) {
      kinds.push([`Begin ${name} Twilight`, `End ${name} Twilight`, (p) => p.altitude - h]);
    }
  }
  for (const [up, down, g] of kinds) {
    for (let i = 0; i + 1 < samples.length; i++) {
      const [ta, pa] = samples[i], [tb, pb] = samples[i + 1];
      const fa = g(pa), fb = g(pb);
      if ((fa < 0) === (fb < 0)) continue;
      const t = bisect((ms) => g(at(ms)), ta, tb, fa);
      if (t >= dayMs && t < end) out.push({ phen: fa < 0 ? up : down, ms: t });
    }
  }
  // Upper transit: the hour angle passes from negative to positive.
  for (let i = 0; i + 1 < samples.length; i++) {
    const [ta, pa] = samples[i], [tb, pb] = samples[i + 1];
    if (!(pa.hourAngle < 0 && pb.hourAngle >= 0)) continue;
    const t = bisect((ms) => at(ms).hourAngle, ta, tb, pa.hourAngle);
    if (t >= dayMs && t < end) out.push({ phen: "Upper Transit", ms: t });
  }
  // Lower transit: the hour angle passes 180 (USNO lists it on days with no rise or set).
  const flip = (ha) => (ha < 0 ? ha + 180 : ha - 180);
  for (let i = 0; i + 1 < samples.length; i++) {
    const [ta, pa] = samples[i], [tb, pb] = samples[i + 1];
    if (!(pa.hourAngle > 90 && pb.hourAngle < -90)) continue;
    const t = bisect((ms) => flip(at(ms).hourAngle), ta, tb, flip(pa.hourAngle));
    if (t >= dayMs && t < end) out.push({ phen: "Lower Transit", ms: t });
  }
  return out.sort((a, b) => a.ms - b.ms);
}
