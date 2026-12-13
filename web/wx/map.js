// The mapping: one weather state (web/wx/blob.js, the `wxs` record) to everything the simulator does with it. No DOM, no
// network; the page, the Worker and the tests share it. This header is the mapping's documentation.
//
// | Field (blob)               | Drives                                                         | How, and the source                                   |
// |----------------------------|----------------------------------------------------------------|-------------------------------------------------------|
// | elevation, qnh, t, td      | `wx station` line (core column: QNH-anchored, moist)           | verbatim, fixed decimals; Td clamped to <= T          |
// |                            | briefing: station pressure, pressure and density altitude      | ICAO standard atmosphere (see stationPressure below)  |
// |                            | clouds.base (cumulus) when layers are convective or absent     | LCL = 125 m/K x (T - Td): Lawrence 2005, BAMS 86, eq. 22 |
// |                            | briefing: carburettor icing band                               | UK CAA Safety Sense 14 (2023) chart, eye-digitised    |
// | wind.dir/kt (VRB: null)    | `wx station` wind (10 m); surface wind for the windsock        | verbatim; VRB flies the lowest level's direction      |
// | wind.gust                  | `wx gust` (peak at 10 m); windsock gust                        | verbatim, only when above the mean wind               |
// | visibility, wx.fog/mist/.. | atmosphere renderer: extinction and haze                       | Koschmieder: beta = 3.912 / V (2 % contrast threshold) |
// | wx.precip/intensity/ts/sh  | precipitation for the renderer; clouds.towers (TS)             | intensity -> rate: judgement, see PRECIP_RATE         |
// | clouds[] (cover/base/type) | clouds.cover/deck/cirrus, bases; `wx sky`; flight category     | okta fractions; FAA ceiling = lowest BKN/OVC/VV       |
// | levels[] (h, t, td, wind)  | `wx level` lines (core column, wind aloft)                     | verbatim, strictly above the station                  |
// |                            | clouds.growth/towers (parcel depth, CAPE); deck thickness      | parcel: dry adiabat, then pseudo-adiabat (AMS glossary) |
// |                            | briefing: winds/temps aloft 3000-12000 ft, freezing level      | linear in height; wind by components                 |
// | land                       | `wx land` (core: surface heating, roughness)                   | verbatim                                              |
// | turbulence, seed           | `wx turbulence <seed> <mode>` (core: von Karman field)         | verbatim; `none` writes no line                       |
// | thermals, seed + 1         | `wx thermals` (core: convective updrafts)                      | auto unless the record says off or gives w*, zi       |
// | sky (override)             | `wx sky`; else 1 - prod(1 - cover) over the layers             | random overlap of layers (judgement)                  |
// | microbursts[]              | `wx microburst` lines (core: Vicroy 1991 outflow)              | verbatim                                              |
// | time                       | `wx time` (core: the sun's heating)                            | the record's valid time, UTC seconds                  |
//
// What is physics and what is judgement is said at each function. Everything here is a deterministic function of the
// record: the same `wxs` gives the same scenario text, byte for byte, which is what the flight log and saved states
// hash (core/src/atmos/scenario.rs on the atmos branch parses these lines).

import { SM, FT } from "./metar.js";

// ---- constants -------------------------------------------------------------------------------------------------------
const G = 9.80665;            // m/s2, standard gravity
const RD = 287.05287;         // J/(kg K), dry air (US Standard Atmosphere 1976)
const CP = 1004.67;           // J/(kg K), dry air at constant pressure (Allen 2006 uses 1004.67)
const LV = 2.501e6;           // J/kg, latent heat of vaporisation at 0 C
const EPS = 0.622;            // Rd / Rv
const T0 = 288.15, P0 = 1013.25, LAPSE = 0.0065, RHO0 = 1.225;
const N = G / (RD * LAPSE);   // 5.25588, the exponent of the standard atmosphere's troposphere
const R_EARTH = 6356766;      // m, the US Standard Atmosphere's radius for geopotential height
const KT = 1852 / 3600;
export const LCL_PER_K = 125; // m per kelvin of dew-point spread, Lawrence 2005 eq. 22

const f1 = (x) => (Math.round(x * 10) / 10).toFixed(1).replace("-0.0", "0.0");
const f2 = (x) => (Math.round(x * 100) / 100).toFixed(2).replace("-0.00", "0.00");
const int = (x) => String(Math.round(x) === 0 ? 0 : Math.round(x));
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

// ---- moist air ------------------------------------------------------------------------------------------------------
/** Saturation vapour pressure over water, hPa, T in C: the Magnus form with Lawrence 2005's recommended coefficients
 *  (Alduchov and Eskridge: A1 = 17.625, B1 = 243.04 C, C1 = 6.1094 hPa). */
export const es = (t) => 6.1094 * Math.exp(17.625 * t / (t + 243.04));
/** Relative humidity (0..1) from T and Td. */
export const rh = (t, td) => es(td) / es(t);
/** Dew point (C) from T (C) and RH (0..1), the inverse of the same Magnus form. */
export function dewPoint(t, relh) {
  const g = Math.log(Math.max(relh, 1e-6)) + 17.625 * t / (243.04 + t);
  return 243.04 * g / (17.625 - g);
}
const mixing = (e, p) => EPS * e / (p - e);

// ---- the standard atmosphere and the field's air ---------------------------------------------------------------------
/** Geopotential height (m') of a geometric height (m). */
export const geopotential = (z) => R_EARTH * z / (R_EARTH + z);
/** Station pressure (hPa) from QNH (hPa) and the station's elevation (m): the altimeter setting equation,
 *  p = 1013.25 ((QNH/1013.25)^(1/5.25588) - 0.0065 H / 288.15)^5.25588, H the geopotential elevation. */
export function stationPressure(qnh, elevation) {
  return P0 * Math.pow(Math.pow(qnh / P0, 1 / N) - LAPSE * geopotential(elevation) / T0, N);
}
/** Pressure altitude (ft): the standard-atmosphere height of a pressure (hPa). */
export const pressureAltitude = (p) => T0 / LAPSE * (1 - Math.pow(p / P0, 1 / N)) / FT;
/** Density altitude (ft): the standard-atmosphere height of a density (kg/m3). rho = rho0 (1 - L h / T0)^(N - 1). */
export const densityAltitudeOf = (rho) => T0 / LAPSE * (1 - Math.pow(rho / RHO0, 1 / (N - 1))) / FT;
/** Air density (kg/m3) at p (hPa), T (C), and with a dew point the moist (virtual-temperature) density. */
export function density(p, t, td = null) {
  const T = t + 273.15;
  if (td === null) return p * 100 / (RD * T);
  const e = es(td);
  return p * 100 / (RD * T / (1 - (e / p) * (1 - EPS)));
}

// ---- the column -----------------------------------------------------------------------------------------------------
/** The station and the levels strictly above it, as the core builds its column: [{ h, t, td, u, v }] (u east, v north,
 *  m/s, the wind's velocity, not where it comes from). */
export function column(w) {
  const vel = (dir, kt) => { const a = ((dir ?? 0) + 180) * Math.PI / 180; return [Math.sin(a) * kt * KT, Math.cos(a) * kt * KT]; };
  const sDir = w.wind.dir === null ? vrbDirection(w) : w.wind.dir;
  const [u0, v0] = vel(sDir, w.wind.kt);
  const out = [{ h: w.elevation, t: w.t, td: Math.min(w.td, w.t), u: u0, v: v0 }];
  for (const l of w.levels) {
    if (l.h <= w.elevation + 1) continue;
    const [u, v] = vel(l.dir, l.kt);
    out.push({ h: l.h, t: l.t, td: Math.min(l.td, l.t), u, v });
  }
  return out;
}
const vrbDirection = (w) => w.levels.find((l) => l.h > w.elevation + 1)?.dir ?? 0;

/** The column at height h (m MSL), linear between its points; null outside it. */
export function at(col, h) {
  if (h < col[0].h - 1e-6 || h > col[col.length - 1].h + 1e-6) return null;
  let k = 0;
  while (k + 1 < col.length - 1 && col[k + 1].h < h) k++;
  const a = col[k], b = col[Math.min(k + 1, col.length - 1)];
  const f = b.h > a.h ? clamp((h - a.h) / (b.h - a.h), 0, 1) : 0;
  const lerp = (x, y) => x + (y - x) * f;
  const u = lerp(a.u, b.u), v = lerp(a.v, b.v);
  const speed = Math.hypot(u, v);
  return { h, t: lerp(a.t, b.t), td: lerp(a.td, b.td), u, v, kt: speed / KT, dir: speed < 1e-9 ? 0 : ((Math.atan2(-u, -v) * 180 / Math.PI) + 360) % 360 };
}

// ---- a parcel from the surface ---------------------------------------------------------------------------------------
/**
 * Lift a surface parcel through the column: dry adiabatically (g/cp) at its own mixing ratio until saturated (the LCL,
 * found by iteration), then along the pseudo-adiabat, lapse rate (AMS Glossary, "saturation-adiabatic lapse rate")
 *   Gamma_m = g (1 + Lv rs / (Rd T)) / (cp + Lv^2 rs eps / (Rd T^2)).
 * Pressure is integrated hydrostatically through the environment's virtual temperature. Buoyancy uses virtual
 * temperatures. Returns the LCL (m above the station, by iteration), the level of free convection and the
 * equilibrium level (m MSL, null if none; `capped` when the parcel is still buoyant at the column's top), CAPE and CIN
 * (J/kg) over the column. dz = 10 m.
 */
export function parcel(col, pSurface, dz = 10) {
  const top = col[col.length - 1].h;
  const s = col[0];
  const r0 = mixing(es(s.td), pSurface);
  let z = s.h, p = pSurface, Tp = s.t + 273.15, saturated = false, lcl = null;
  let cape = 0, cin = 0, lfc = null, el = null, wasPositive = false;
  const tv = (T, r) => T * (1 + r / EPS) / (1 + r);
  while (z < top) {
    const env = at(col, z);
    const Te = env.t + 273.15, re = mixing(es(env.td), p);
    // the parcel's own vapour: r0 until saturated, then saturation at its temperature
    const rp = saturated ? mixing(es(Tp - 273.15), p) : r0;
    if (!saturated) {
      const e = r0 * p / (EPS + r0);
      if (es(Tp - 273.15) <= e) { saturated = true; lcl = z - s.h; }
    }
    const b = G * (tv(Tp, rp) - tv(Te, re)) / tv(Te, re);
    if (saturated) {
      if (b > 0) { cape += b * dz; if (!wasPositive && lfc === null) lfc = z; wasPositive = true; el = null; }
      else { if (wasPositive && el === null) el = z; if (lfc === null) cin += b * dz; }
    } else if (b < 0) cin += b * dz;
    // step
    const lapse = saturated
      ? (() => { const rs = mixing(es(Tp - 273.15), p); return G * (1 + LV * rs / (RD * Tp)) / (CP + LV * LV * rs * EPS / (RD * Tp * Tp)); })()
      : G / CP;
    Tp -= lapse * dz;
    p *= Math.exp(-G * dz / (RD * tv(Te, re)));
    z += dz;
  }
  const capped = wasPositive && el === null;
  return { lcl, lfc, el: capped ? top : el, capped, cape, cin };
}

/** The iterative LCL (m) of a surface parcel at T, Td (C) and p (hPa): the same dry ascent as `parcel`, alone. */
export function lclIterative(t, td, p = 1000, dz = 0.1) {
  const r0 = mixing(es(td), p);
  let Tp = t + 273.15, z = 0, pp = p;
  while (es(Tp - 273.15) > r0 * pp / (EPS + r0)) {
    const Tv = Tp * (1 + r0 / EPS) / (1 + r0);
    Tp -= G / CP * dz;
    pp *= Math.exp(-G * dz / (RD * Tv));
    z += dz;
    if (z > 20000) return null;
  }
  return z;
}

// ---- (a) the core's scenario lines ------------------------------------------------------------------------------------
const OKTA = { FEW: 1.5 / 8, SCT: 3.5 / 8, BKN: 6 / 8, OVC: 1, VV: 1 };

/** Fraction of the sky the layers cover, random overlap: 1 - prod(1 - cover). The record's `sky` overrides it. */
export function skyFraction(w) {
  if (w.sky !== null && w.sky !== undefined) return w.sky;
  return 1 - w.clouds.reduce((a, c) => a * (1 - (OKTA[c.cover] ?? 0)), 1);
}

/**
 * The `wx` directives for the core (one string per line), a deterministic function of the record. Fixed decimals:
 * heights, directions, speeds and seeds integer; temperatures, QNH and peak outflow 1 decimal; w* and sky 2 decimals;
 * roughness 3 decimals.
 */
export function scenarioLines(w) {
  const dew = (t, td) => (Math.round(td * 10) > Math.round(t * 10) ? t : td);
  const dir = (d) => int(((Math.round(d) % 360) + 360) % 360);
  const sDir = w.wind.dir === null ? vrbDirection(w) : w.wind.dir;
  const lines = [`wx station ${int(w.elevation)} ${f1(w.qnh)} ${f1(w.t)} ${f1(dew(w.t, w.td))} ${dir(sDir)} ${int(w.wind.kt)}${w.roughness != null ? " " + w.roughness.toFixed(3) : ""}`];
  let last = Math.round(w.elevation);
  for (const l of w.levels) {
    const h = Math.round(l.h);
    if (h <= last || l.h <= w.elevation + 1) continue;
    lines.push(`wx level ${int(h)} ${f1(l.t)} ${f1(dew(l.t, l.td))} ${dir(l.dir)} ${int(l.kt)}`);
    last = h;
  }
  if ((w.wind.gust ?? 0) > w.wind.kt) lines.push(`wx gust ${int(w.wind.gust)}`);
  if (w.turbulence !== "none") lines.push(`wx turbulence ${w.seed} ${w.turbulence}`);
  if (w.thermals !== "off") lines.push(w.thermals && typeof w.thermals === "object" ? `wx thermals ${w.seed + 1} ${f2(w.thermals.w)} ${int(w.thermals.zi)}` : `wx thermals ${w.seed + 1} auto`);
  lines.push(`wx land ${w.land}`);
  lines.push(`wx sky ${f2(skyFraction(w))}`);
  for (const m of w.microbursts) {
    lines.push(`wx microburst ${int(m.north)} ${int(m.east)} ${f1(m.peak)} ${int(m.radius)}${m.height !== null ? " " + int(m.height) : ""}${m.height !== null && m.start !== null ? " " + int(m.start) : ""}`);
  }
  lines.push(`wx time ${int(w.time)}`);
  return lines;
}

/** Directives a `wx` scenario replaces: the older weather (README, "Scenario"). The core refuses day/wind beside wx. */
export const WEATHER_DIRECTIVES = ["day", "wind", "gusts", "turbulence"];

/** A preset's text with its weather lines dropped (load, fuel, engine, runway, fail and carb_icing stay), then the wx lines. */
export function wxScenarioText(presetText, w) {
  const kept = String(presetText ?? "").split("\n").map((l) => l.trim()).filter((l) => l && !WEATHER_DIRECTIVES.includes(l.split("#")[0].trim().split(/\s+/)[0]));
  return [...kept, ...scenarioLines(w)].join("\n");
}

// ---- (b) the cloud renderer's state (web/lab/hero/clouds, weather.js DEFAULT_STATE's fields) ------------------------
const COVER_FRACTION = { FEW: 0.14, SCT: 0.38, BKN: 0.7, OVC: 1, VV: 1 };   // met.js OKTA, the renderer's own scale

/**
 * The cloud pass's weather state: { cover, growth, towers, deck, cirrus, base, deckBase, deckThick, cirrusAlt, seed,
 * variability, wind: [from deg, m/s], shear, density, offset, preset }, the shape of weather.js DEFAULT_STATE.
 *   physics   cumulus base at the LCL (Lawrence eq. 22) when the layers are convective or absent; with a profile,
 *             convective depth from the parcel's equilibrium level, and towers from depth and CAPE.
 *   judgement a METAR gives cover and base, not cloud type (except CB, TCU): a layer within max(350 m, 0.35 LCL) of
 *             the LCL on a day with 4 K or more of spread is cumulus (met.js's rule), anything 6 km or more above the
 *             station cirrus, the rest a stratiform deck. Deck thickness from the profile's saturated layer (spread
 *             under 2 K) when there is one, else 700 m overcast and 450 m otherwise (met.js). Variability, shear,
 *             density and offset are the renderer's defaults, not derived.
 */
export function cloudState(w, col = column(w), air = null) {
  const s = { cover: 0, growth: 0.9, towers: 0, deck: 0, cirrus: 0 };
  const spread = w.t - w.td;
  const lcl = Math.max(0, LCL_PER_K * spread);
  const ts = w.wx.ts || w.wx.vcts;
  let cuBase = null, deckBase = null, cirrusAlt = null;
  for (const L of w.clouds) {
    const agl = L.base * FT, cover = COVER_FRACTION[L.cover] ?? 0;
    if (agl >= 6000) { s.cirrus = Math.max(s.cirrus, Math.min(1, cover * 0.9)); cirrusAlt ??= w.elevation + agl; continue; }
    const near = Math.abs(agl - lcl) < Math.max(350, 0.35 * lcl);
    const convective = L.type !== null || (spread >= 4 && near && L.cover !== "OVC" && L.cover !== "VV");
    if (convective) {
      // At the LCL; a CB or TCU base reported far from it is the observation, and wins.
      cuBase ??= near ? w.elevation + lcl : w.elevation + agl;
      s.cover = Math.max(s.cover, Math.min(0.75, cover));
      if (L.type === "CB") { s.towers = Math.max(s.towers, 0.6); s.growth = Math.max(s.growth, 1.6); }
      else if (L.type === "TCU") { s.towers = Math.max(s.towers, 0.35); s.growth = Math.max(s.growth, 1.4); }
    } else {
      deckBase ??= w.elevation + agl;
      s.deck = Math.max(s.deck, cover);
    }
  }
  // The profile: how deep a surface parcel convects above its LCL.
  const p = air ?? (col.length > 1 ? parcel(col, stationPressure(w.qnh, w.elevation)) : null);
  if (p && p.lcl !== null && s.cover > 0) {
    const depth = p.el !== null && p.lfc !== null ? p.el - (w.elevation + p.lcl) : 0;
    if (depth > 80) s.growth = Math.max(s.growth, clamp(depth / 1100, 0.5, 1.8));
    if (depth > 3500 && p.cape > 300) s.towers = Math.max(s.towers, Math.min(0.7, (depth - 3000) / 6000 + p.cape / 5000));
  }
  if (ts) { s.towers = Math.max(s.towers, 0.6); s.growth = Math.max(s.growth, 1.6); if (s.cover === 0) s.cover = 0.4; }
  else if (w.wx.showers && s.cover > 0) { s.towers = Math.max(s.towers, 0.2); s.growth = Math.max(s.growth, 1.3); }
  // Cirrus from moisture aloft: relative humidity over the column's levels 5 km and higher (weatherFromAir's rule).
  const high = col.filter((c) => c.h >= 5000);
  if (high.length) {
    const hum = high.reduce((a, c) => a + rh(c.t, c.td), 0) / high.length;
    s.cirrus = Math.max(s.cirrus, clamp((hum - 0.35) * 1.4, 0, 1));
  }
  const base = cuBase ?? w.elevation + lcl;
  let deckThick = null;
  if (deckBase !== null && col.length > 1) {
    // The saturated layer above the deck's base, where the profile has one.
    let top = deckBase;
    for (let h = deckBase; h <= col[col.length - 1].h; h += 25) { const c = at(col, h); if (!c || c.t - c.td > 2) break; top = h; }
    if (top - deckBase >= 150) deckThick = clamp(top - deckBase, 150, 2500);
  }
  const ovc = w.clouds.some((c) => c.cover === "OVC" || c.cover === "VV");
  const windAt = at(col, Math.round(base)) ?? at(col, col[col.length - 1].h);
  return {
    ...s,
    base: Math.round(base),
    deckBase: Math.round(deckBase ?? base + 200),
    deckThick: Math.round(deckThick ?? (ovc ? 700 : 450)),
    cirrusAlt: Math.round(cirrusAlt ?? 9800),
    seed: w.seed,
    variability: 0.85, shear: 0.25, density: 1.0, offset: [0, 0],
    wind: [Math.round(windAt.dir), Number((windAt.kt * KT).toFixed(2))],
    preset: "wx",
  };
}

// ---- (c) visibility, haze and precipitation ---------------------------------------------------------------------------
/** Koschmieder's constant: -ln(0.02), the 2 % contrast threshold (WMO-No. 8 defines meteorological optical range at 5 %,
 *  3.0 / V; aviation visibility and Koschmieder's original use 2 %). */
export const KOSCHMIEDER = 3.912;
/** Rayleigh scattering of clean air at 550 nm near sea level, 1/m (about 1.2e-5: optical depth 0.097 over an 8 km scale
 *  height. Order-of-magnitude constant, not a measured one). */
export const RAYLEIGH_550 = 1.16e-5;
/** "Clear" for the haze scale: a 40 km visibility with nothing in the report to reduce it. Judgement. */
export const CLEAR_VISIBILITY = 40000;
/** Precipitation rate (mm/h) for each intensity, the middle of the NWS rain bands (light up to 2.5, moderate 2.6-7.6,
 *  heavy over 7.6 mm/h: FMH-1, citation from memory, not checked). Snow and the rest use the same scale. */
export const PRECIP_RATE = { light: 1.3, moderate: 5, heavy: 10 };

export function atmosphereState(w) {
  const obscured = w.wx.fog || w.wx.mist || w.wx.haze || w.wx.smoke || w.wx.dust || w.wx.blowingSnow || w.wx.precip !== "none";
  // A report caps visibility (10 SM, 9999 m): "at least" with nothing obscuring is taken as clear air.
  const unlimited = w.visibility >= 9999 && !obscured;
  const v = unlimited ? Math.max(CLEAR_VISIBILITY, w.visibility) : Math.max(w.visibility, 50);
  const extinction = KOSCHMIEDER / v;
  const mie = Math.max(0, extinction - RAYLEIGH_550);
  const clearMie = KOSCHMIEDER / CLEAR_VISIBILITY - RAYLEIGH_550;
  return {
    visibility: v, reported: w.visibility, assumedClear: unlimited,
    extinction, rayleigh: RAYLEIGH_550, mie, hazeScale: mie / clearMie,
    fog: w.wx.fog, mist: w.wx.mist, haze: w.wx.haze, smoke: w.wx.smoke, dust: w.wx.dust,
    precipitation: w.wx.precip === "none" ? null : {
      kind: w.wx.precip, intensity: w.wx.intensity, rate: PRECIP_RATE[w.wx.intensity], showers: w.wx.showers, thunderstorm: w.wx.ts,
    },
    thunderstorm: w.wx.ts, thunderstormNearby: w.wx.vcts,
  };
}

// ---- (d) the surface wind -------------------------------------------------------------------------------------------
export function surfaceWind(w) {
  const gust = (w.wind.gust ?? 0) > w.wind.kt ? w.wind.gust : null;
  return {
    dir: w.wind.dir, variable: w.wind.dir === null, kt: w.wind.kt, gust, calm: w.wind.kt === 0 && !gust,
    ms: w.wind.kt * KT, gustMs: gust === null ? null : gust * KT,
    // The direction the sock streams toward, and the core's direction when variable.
    flyDir: w.wind.dir === null ? vrbDirection(w) : w.wind.dir,
  };
}

// ---- (e) the briefing ------------------------------------------------------------------------------------------------
/** FAA flight categories (AWC's `fltCat`; the AIM's definitions, citation from memory): LIFR ceiling under 500 ft or
 *  visibility under 1 SM; IFR under 1,000 ft or under 3 SM; MVFR 1,000 to 3,000 ft or 3 to 5 SM; VFR above both.
 *  Ceiling: the lowest broken, overcast or vertical-visibility layer, ft above the ground. */
export function flightCategory(ceilingFt, visibilitySm) {
  const c = ceilingFt ?? Infinity, v = visibilitySm ?? Infinity;
  if (c < 500 || v < 1) return "LIFR";
  if (c < 1000 || v < 3) return "IFR";
  if (c <= 3000 || v <= 5) return "MVFR";
  return "VFR";
}
export const ceilingOf = (clouds) => clouds.filter((c) => ["BKN", "OVC", "VV"].includes(c.cover)).reduce((a, c) => Math.min(a, c.base), Infinity);

/**
 * Carburettor icing risk from the UK CAA Safety Sense 14 (v3, June 2023, p. 5) chart, air temperature against dew
 * point in C. The leaflet gives the chart only, no numbers: these polygons are an EYE DIGITISATION of it (about
 * +-2 C; scratchpad notes "Carburettor icing charts"), the bands from most to least severe. Each polygon runs along
 * the saturation line (Td = T) between its ends and closes along its lower/right edge as read off the chart.
 */
export const CARB_ICING_BANDS = [
  { id: "serious-any", label: "Serious icing - any power", poly: [[0, 0], [3, 0], [12, 5], [16, 10], [17, 17]] },
  { id: "moderate-cruise", label: "Moderate icing - cruise power / Serious icing - descent power", poly: [[-3, -3], [11, 0], [26, 16], [26, 26]] },
  { id: "serious-descent", label: "Serious icing - descent power", poly: [[-10, -10], [7, -5], [21, 0], [32, 15], [28, 28]] },
  { id: "light", label: "Light icing - cruise or descent power", poly: [[-14, -14], [0, -10], [25, 0], [37, 17], [30, 30]] },
];
function inside(poly, x, y) {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) c = !c;
  }
  return c;
}
export function carbIcing(t, td) {
  const d = Math.min(td, t - 1e-6);   // on the saturation line counts as inside the band touching it
  for (const b of CARB_ICING_BANDS) if (inside(b.poly, t, d)) return { band: b.id, label: b.label };
  return { band: "none", label: "No icing band on the chart" };
}

const ALOFT_FT = [3000, 6000, 9000, 12000];

export function briefing(w, col = column(w), air = null) {
  const p = stationPressure(w.qnh, w.elevation);
  const rhoDry = density(p, w.t), rhoMoist = density(p, w.t, Math.min(w.td, w.t));
  const lclAgl = Math.max(0, LCL_PER_K * (w.t - w.td));
  const parcelResult = air ?? (col.length > 1 ? parcel(col, p) : null);
  const ceiling = ceilingOf(w.clouds);
  // The record holds whole metres: 3 SM is 4,828 m, 2.99998 SM. Hundredths of a mile undo that rounding.
  const vSm = Math.round(w.visibility / SM * 100) / 100;
  // Freezing levels: each height where the temperature falls through 0 C going up (the column, or with no profile the
  // standard lapse of 6.5 K/km from the surface, said as estimated).
  const freezing = [];
  let estimated = false;
  if (w.t <= 0) freezing.push({ ft: Math.round(w.elevation / FT), surface: true });
  if (col.length > 1) {
    for (let k = 0; k + 1 < col.length; k++) {
      const a = col[k], b = col[k + 1];
      if (a.t > 0 && b.t <= 0) freezing.push({ ft: Math.round((a.h + (b.h - a.h) * a.t / (a.t - b.t)) / FT), surface: false });
    }
  } else if (w.t > 0) { freezing.push({ ft: Math.round((w.elevation + w.t / LAPSE) / FT), surface: false }); estimated = true; }
  const aloft = ALOFT_FT.map((ft) => {
    const c = col.length > 1 ? at(col, ft * FT) : null;
    // Forecast tables (FB) give no wind within 1,500 ft of the station and no temperature at 3,000 ft; kept here, flagged.
    return { ft, dir: c ? Math.round(c.dir / 10) * 10 % 360 : null, kt: c ? Math.round(c.kt) : null, t: c ? Number(c.t.toFixed(0)) : null, nearStation: ft * FT - w.elevation < 1500 * FT };
  });
  return {
    station: w.station, time: w.time, elevationFt: Math.round(w.elevation / FT),
    qnh: w.qnh, altimeterInHg: Number((w.qnh / 33.8639).toFixed(2)), stationPressure: Number(p.toFixed(1)),
    pressureAltitudeFt: Math.round(pressureAltitude(p)),
    densityAltitudeFt: Math.round(densityAltitudeOf(rhoDry)),
    densityAltitudeMoistFt: Math.round(densityAltitudeOf(rhoMoist)),
    isaDeviation: Number((w.t - (15 - LAPSE * geopotential(w.elevation))).toFixed(1)),
    relativeHumidity: Math.round(100 * rh(w.t, Math.min(w.td, w.t))),
    lcl: { m: Math.round(lclAgl), ftAgl: Math.round(lclAgl / FT), ftMsl: Math.round((w.elevation + lclAgl) / FT), iterativeM: parcelResult?.lcl ?? null },
    clouds: w.clouds.map((c) => ({ ...c, ftMsl: Math.round(w.elevation / FT + c.base) })),
    ceilingFt: Number.isFinite(ceiling) ? ceiling : null,
    visibilitySm: Number(vSm.toFixed(2)),
    category: flightCategory(ceiling, vSm),
    freezing, freezingEstimated: estimated,
    aloft,
    convection: parcelResult ? { cape: Math.round(parcelResult.cape), cin: Math.round(parcelResult.cin), lfcFt: parcelResult.lfc === null ? null : Math.round(parcelResult.lfc / FT), elFt: parcelResult.el === null ? null : Math.round(parcelResult.el / FT), capped: parcelResult.capped } : null,
    carbIcing: carbIcing(w.t, w.td),
    wind: surfaceWind(w),
    sources: w.sources,
  };
}

/** Everything at once, for the page and the Worker. */
export function mapWeather(w) {
  const col = column(w);
  const air = col.length > 1 ? parcel(col, stationPressure(w.qnh, w.elevation)) : null;
  return {
    scenario: scenarioLines(w),
    clouds: cloudState(w, col, air),
    atmosphere: atmosphereState(w),
    wind: surfaceWind(w),
    briefing: briefing(w, col, air),
  };
}
