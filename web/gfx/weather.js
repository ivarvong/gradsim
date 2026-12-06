// The weather: what the sky holds besides clear air, as a small state the renderer draws and a URL can carry (`wx=`).
// Pure (no WebGL). It is not a forecast and not a METAR decoder: it is the handful of numbers a METAR or a pilot's
// description of the sky would set, with named skies for the common ones.
//
//   low   one volumetric layer (layers/clouds.js): its kind (cumulus, stratocumulus or stratus), the fraction of the
//         sky it covers, its base and top (m above sea).
//   mid   a thin sheet of altostratus at `base`: the fraction of the sky it covers.
//   high  cirrus at `base`: the fraction of the sky its fibres cover.
//   wind  the clouds' drift (m/s east, m/s south), as before.
//   visibility  km, or null for the renderer's own default (a `vis=` in the URL overrides it).
//
// Sources for the numbers: WMO International Cloud Atlas (2017) for the genera's heights in mid-latitudes (cumulus and
// stratocumulus bases below 2 km, altostratus 2 to 7 km, cirrus 5 to 13 km) and the okta scale METARs report (FEW 1-2,
// SCT 3-4, BKN 5-7, OVC 8 eighths); Stephens (1978), "Radiation profiles in extended water clouds", J. Atmos. Sci. 35,
// for liquid water and extinction by genus (cumulus 0.02-0.1 /m, stratus 0.02-0.05 /m); Sassen and Comstock (2001),
// "A midlatitude cirrus cloud climatology", J. Atmos. Sci. 58, for cirrus optical depths (mostly 0.03 to 3).

/**
 * The low layer's kinds. `shape` is the density's u_kind (layers/clouds.js DENSITY_GLSL): how stratiform (0 a cumulus
 * whose tops rise with the column, 1 a slab), the edge's slope (density per unit of carved noise), the erosion's strength, the mean density in cloud;
 * `extinction` per metre at full density. CHOSEN inside the ranges above, by eye against photographs of each genus.
 */
export const KINDS = {
  cu: { name: "cumulus", shape: [0, 1.7, 0.5, 0.6], extinction: 0.1 },
  sc: { name: "stratocumulus", shape: [0.55, 1.3, 0.55, 0.4], extinction: 0.045 },
  st: { name: "stratus", shape: [1, 1.0, 0.35, 0.5], extinction: 0.03 },
};

/** Optical depth of the sheets where they are thickest (vertical). CHOSEN inside the sources' ranges. */
export const SHEET_DEPTH = { mid: 9, high: 1.1 };

const sky = (low, mid = 0, high = 0, visibility = null, wind = [7, 2]) => ({ low, mid: { coverage: mid, base: 4300 }, high: { coverage: high, base: 9500 }, wind, visibility });
const layer = (kind, coverage, base, top) => ({ kind, coverage, base, top });
/**
 * Named skies. `fair` is the sky every link had before this parameter existed (scattered fair-weather cumulus, base
 * 6,000 ft, tops 8,200 ft, nothing above), and is what an absent `wx` means.
 */
export const PRESETS = {
  clear: sky(layer("cu", 0, 1830, 2500)),
  fair: sky(layer("cu", 0.22, 1830, 2500)),
  few: sky(layer("cu", 0.14, 1500, 2100)),
  sct: sky(layer("cu", 0.4, 1400, 2200)),
  bkn: sky(layer("sc", 0.72, 1200, 2000)),
  ovc: sky(layer("st", 1, 600, 1400)),
  hazy: sky(layer("cu", 0.16, 1300, 1900), 0, 0, 9, [3, 1]),
};
const ALIASES = { scattered: "sct", broken: "bkn", overcast: "ovc", haze: "hazy", cavok: "clear" };
export const DEFAULT_WEATHER = "fair";

const clone = (w) => ({ low: { ...w.low }, mid: { ...w.mid }, high: { ...w.high }, wind: [...w.wind], visibility: w.visibility });
const fail = (message) => { const e = new Error(message); e.code = "bad-parameter"; return e; };
const round = (x, n = 0) => Math.round(x * 10 ** n) / 10 ** n;

/**
 * The state for a `wx` value. Tokens, comma-separated, in any order after an optional name:
 *   a name            clear, fair, few, sct, bkn, ovc, hazy (also scattered, broken, overcast, haze)
 *   cu30 sc70 st100   the low layer's kind and the per cent of the sky it covers
 *   b1200 t2400       its base and top, metres above sea (base 100 to 6000; top 200 to 4000 above the base)
 *   w250:12           the wind the clouds drift on: from 250 degrees true at 12 m/s (0 to 60)
 * `wx=sct`, `wx=bkn,b900`, `wx=cu45,b1200,t2600,w250:12`. The state carries a mid and a high sheet (altostratus,
 * cirrus) that nothing draws yet: their cover is 0 in every named sky and their tokens (as40, ci30) are refused. Throws an Error with code "bad-parameter" and a sentence.
 */
export function parseWeather(text) {
  if (text === undefined || text === null || text === "") return clone(PRESETS[DEFAULT_WEATHER]);
  const tokens = String(text).toLowerCase().split(",");
  let w = null;
  const first = ALIASES[tokens[0]] ?? tokens[0];
  if (PRESETS[first]) { w = clone(PRESETS[first]); tokens.shift(); } else w = clone(PRESETS[DEFAULT_WEATHER]);
  const seen = new Set();
  for (const tok of tokens) {
    let m;
    const once = (k) => { if (seen.has(k)) throw fail(`wx says "${k}" twice`); seen.add(k); };
    const pct = (s, what) => { const v = Number(s); if (!(v >= 0 && v <= 100)) throw fail(`wx: ${what} cover is 0 to 100 per cent, not "${s}"`); return v / 100; };
    if ((m = /^(cu|sc|st)(\d{1,3})$/.exec(tok))) { once("low"); w.low.kind = m[1]; w.low.coverage = pct(m[2], KINDS[m[1]].name); }
    else if ((m = /^b(\d{1,5})$/.exec(tok))) { once("b"); w.low.base = Number(m[1]); }
    else if ((m = /^t(\d{1,5})$/.exec(tok))) { once("t"); w.low.top = Number(m[1]); }
    else if (/^(as|ci)\d{1,3}$/.test(tok)) throw fail(`wx: altostratus (as) and cirrus (ci) are not drawn yet, so "${tok}" is refused rather than ignored`);
    else if ((m = /^w(\d{1,3}):(\d{1,2}(?:\.\d)?)$/.exec(tok))) {
      once("w");
      const from = Number(m[1]), speed = Number(m[2]);
      if (from > 360 || speed > 60) throw fail(`wx: wind is a direction to 360 degrees and a speed to 60 m/s, not "${tok}"`);
      // Blowing FROM `from`: the drift is towards from + 180. East, south components.
      const a = (from + 180) * Math.PI / 180;
      w.wind = [round(speed * Math.sin(a), 2) + 0, round(-speed * Math.cos(a), 2) + 0];
    } else throw fail(`wx does not know "${tok}": a name (${Object.keys(PRESETS).join(", ")}) or cu30, sc70, st100, b1200, t2400, w250:12`);
  }
  if (seen.has("b") && !seen.has("t")) w.low.top = w.low.base + (PRESETS[first]?.low ?? PRESETS[DEFAULT_WEATHER].low).top - (PRESETS[first]?.low ?? PRESETS[DEFAULT_WEATHER].low).base;
  if (!(w.low.base >= 100 && w.low.base <= 6000)) throw fail(`wx: the base is 100 to 6000 m above sea, not ${w.low.base}`);
  if (!(w.low.top - w.low.base >= 200 && w.low.top - w.low.base <= 4000)) throw fail(`wx: the top is 200 to 4000 m above the base (${w.low.base} m), not ${w.low.top}`);
  // The sheets stand clear of the low layer's top.
  w.mid.base = Math.max(w.mid.base, w.low.top + 600);
  w.high.base = Math.max(w.high.base, w.mid.base + 2500);
  return w;
}

/** The shortest `wx` value that parses to this state: a name and the tokens that differ from it; "" for the default sky. */
export function formatWeather(w) {
  const wind = (v) => {
    const speed = round(Math.hypot(v[0], v[1]), 1);
    return `w${speed ? (Math.round(Math.atan2(v[0], -v[1]) * 180 / Math.PI) + 180 + 360) % 360 : 0}:${speed}`;
  };
  let best = null, bestExtra = 0;
  for (const name of Object.keys(PRESETS)) {
    const p = parseWeather(name);
    if (p.visibility !== w.visibility) continue;
    const out = name === DEFAULT_WEATHER ? [] : [name];
    if (p.low.kind !== w.low.kind || round(p.low.coverage * 100) !== round(w.low.coverage * 100)) out.push(`${w.low.kind}${round(w.low.coverage * 100)}`);
    if (p.low.base !== w.low.base || p.low.top !== w.low.top) out.push(`b${round(w.low.base)}`, `t${round(w.low.top)}`);
    if (round(p.mid.coverage * 100) !== round(w.mid.coverage * 100)) out.push(`as${round(w.mid.coverage * 100)}`);
    if (round(p.high.coverage * 100) !== round(w.high.coverage * 100)) out.push(`ci${round(w.high.coverage * 100)}`);
    if (wind(p.wind) !== wind(w.wind)) out.push(wind(w.wind));
    const text = out.join(",");
    const extra = out.length - (name === DEFAULT_WEATHER ? 0 : 1);       // fewest tokens beyond the name, then the shortest text
    if (best === null || extra < bestExtra || (extra === bestExtra && text.length < best.length)) { best = text; bestExtra = extra; }
  }
  return best ?? "";
}

/**
 * What the renderer needs of a state (render.js): the low layer's numbers in the frame block's terms and the sheets'.
 * `coverage` of the low layer is the fraction of the sky's plan that holds cloud; the threshold that makes it so is the
 * renderer's (layers/clouds.js coverageThreshold, from the plan noise's own distribution).
 */
export function cloudParameters(w) {
  const k = KINDS[w.low.kind];
  return {
    base: w.low.base, top: w.low.top, coverage: w.low.coverage, wind: [...w.wind], extinction: k.extinction, kind: [...k.shape],
    mid: { base: w.mid.base, coverage: w.mid.coverage, depth: SHEET_DEPTH.mid }, high: { base: w.high.base, coverage: w.high.coverage, depth: SHEET_DEPTH.high },
    visibility: w.visibility,
  };
}
