// From observations to a weather record (web/wx/blob.js): a decoded METAR to the surface fields, a sounding (any
// source, any number of levels) to at most twelve levels that keep its shape. Shared by the Worker (worker/wx.js),
// the presets (web/wx/presets.js) and the tests. No network, no DOM.

import { fnv32 } from "../state-url.js";

/** The surface fields of a record from a decoded METAR (web/wx/metar.js decodeMetar). Throws if it lacks the
 *  temperature, dew point or altimeter the core needs. */
export function surfaceFromMetar(m) {
  if (m.temperature === null || m.dewpoint === null) throw new Error(`${m.station}: the report has no temperature or dew point`);
  if (!m.altimeter) throw new Error(`${m.station}: the report has no altimeter setting`);
  const w = m.wind ?? { dir: 0, speed: 0, gust: null, variable: false };
  const vis = m.visibility ? (m.visibility.cavok ? 10000 : Math.round(m.visibility.m)) : 16093;
  return {
    station: m.station,
    t: m.temperature, td: Math.min(m.dewpoint, m.temperature), qnh: Number(m.altimeter.hPa.toFixed(1)),
    wind: { dir: w.variable || w.dir === null ? null : w.dir % 360, kt: w.speed ?? 0, gust: w.gust ?? 0 },
    visibility: vis,
    wx: weatherFlags(m.weather),
    clouds: m.sky.filter((l) => l.base !== null).slice(0, 15).map((l) => ({ cover: l.cover, base: l.base, type: l.type })),
  };
}

// Most significant first: the one precipitation kind the record keeps.
const PRECIP_ORDER = [
  ["hail", (w) => w.phenomena.some((c) => c === "GR" || c === "GS")],
  ["freezing-rain", (w) => w.descriptor === "FZ" && w.phenomena.includes("RA")],
  ["freezing-drizzle", (w) => w.descriptor === "FZ" && w.phenomena.includes("DZ")],
  ["ice-pellets", (w) => w.phenomena.some((c) => c === "PL" || c === "IC")],
  ["snow", (w) => w.phenomena.some((c) => c === "SN" || c === "SG")],
  ["rain", (w) => w.phenomena.includes("RA") || w.phenomena.includes("UP")],
  ["drizzle", (w) => w.phenomena.includes("DZ")],
];

/** Present weather groups to the record's flags. Groups "in the vicinity" set only vcts. */
export function weatherFlags(groups) {
  const here = groups.filter((w) => !w.vicinity);
  const f = { precip: "none", intensity: "moderate", ts: false, showers: false, vcts: groups.some((w) => w.vicinity && w.thunderstorm), fog: false, mist: false, haze: false, smoke: false, dust: false, blowingSnow: false };
  for (const [kind, test] of PRECIP_ORDER) {
    const g = here.find(test);
    if (g) { f.precip = kind; f.intensity = g.intensity === "light" || g.intensity === "heavy" ? g.intensity : "moderate"; break; }
  }
  for (const w of here) {
    if (w.thunderstorm) f.ts = true;
    if (w.descriptor === "SH") f.showers = true;
    if (w.phenomena.includes("FG")) f.fog = true;
    if (w.phenomena.includes("BR")) f.mist = true;
    if (w.phenomena.includes("HZ")) f.haze = true;
    if (w.phenomena.includes("FU") || w.phenomena.includes("VA")) f.smoke = true;
    if (w.phenomena.some((c) => ["DU", "SA", "SS", "DS", "PO"].includes(c))) f.dust = true;
    if (w.descriptor === "BL" && w.phenomena.includes("SN")) f.blowingSnow = true;
  }
  return f;
}

const KT = 1852 / 3600;
const uv = (p) => { const a = (p.dir + 180) * Math.PI / 180; return [Math.sin(a) * p.kt, Math.cos(a) * p.kt]; };

/**
 * At most `max` points of a sounding [{ h, t, td, dir, kt }] (h m MSL, rising) between `bottom` and `top` (m MSL),
 * chosen greedily: start from the lowest and highest, then add the point the chosen ones interpolate worst, until
 * `max` or until the worst error is under `tolerance`. Error (judgement): temperature in K, dew point at half weight,
 * wind vector at 0.25 K per kt (so a 4 kt miss counts as 1 K). Returns the chosen points and the worst error left.
 */
export function thinSounding(points, { bottom = -Infinity, top = Infinity, max = 12, tolerance = 0.25 } = {}) {
  const pts = points.filter((p) => p.h > bottom && p.h <= top && [p.t, p.td, p.dir, p.kt].every(Number.isFinite)).sort((a, b) => a.h - b.h);
  const dedup = pts.filter((p, i) => i === 0 || p.h > pts[i - 1].h);
  if (dedup.length <= 2 || max < 2) return { levels: dedup.slice(0, Math.max(0, max)), error: 0 };
  const chosen = new Set([0, dedup.length - 1]);
  const errorAt = (i) => {
    const idx = [...chosen].sort((a, b) => a - b);
    let lo = idx[0], hi = idx[idx.length - 1];
    for (const k of idx) { if (k <= i) lo = k; if (k >= i) { hi = k; break; } }
    if (lo === i || hi === i) return 0;
    const a = dedup[lo], b = dedup[hi], p = dedup[i];
    const f = (p.h - a.h) / (b.h - a.h);
    const [ua, va] = uv(a), [ub, vb] = uv(b), [up, vp] = uv(p);
    const dt = Math.abs(a.t + (b.t - a.t) * f - p.t);
    const dd = Math.abs(a.td + (b.td - a.td) * f - p.td) * 0.5;
    const dw = Math.hypot(ua + (ub - ua) * f - up, va + (vb - va) * f - vp) * 0.25;
    return Math.max(dt, dd, dw);
  };
  let worst = 0;
  while (chosen.size < max) {
    let bi = -1;
    worst = 0;
    for (let i = 0; i < dedup.length; i++) { if (chosen.has(i)) continue; const e = errorAt(i); if (e > worst) { worst = e; bi = i; } }
    if (bi < 0 || worst < tolerance) break;
    chosen.add(bi);
  }
  worst = 0;
  for (let i = 0; i < dedup.length; i++) if (!chosen.has(i)) worst = Math.max(worst, errorAt(i));
  return { levels: [...chosen].sort((a, b) => a - b).map((i) => dedup[i]), error: worst };
}

/** A record's levels from sounding points: rounded to the record's precision, strictly above the station. */
export function levelsFrom(points, elevation, opts = {}) {
  const { levels, error } = thinSounding(points, { bottom: elevation + 50, top: opts.top ?? 7500, max: opts.max ?? 12, tolerance: opts.tolerance ?? 0.25 });
  return {
    levels: levels.map((p) => ({ h: Math.round(p.h), t: Number(p.t.toFixed(1)), td: Number(Math.min(p.td, p.t).toFixed(1)), dir: Math.round(p.dir) % 360, kt: Math.round(p.kt) })),
    error,
  };
}

/** Wind (from deg, kt) from u, v (m/s; u toward east, v toward north). */
export function windFromUV(u, v) {
  const kt = Math.hypot(u, v) / KT;
  const dir = kt < 1e-6 ? 0 : ((Math.atan2(-u, -v) * 180 / Math.PI) + 360) % 360;
  return { dir, kt };
}

/** The record's seed for a station and time: a deterministic 16-bit value, so the same weather gets the same gusts. */
export function seedFor(station, time) {
  const bytes = new TextEncoder().encode(`${station}@${time}`);
  return fnv32(bytes, bytes.length) % 0xfffe;
}

/** UTC seconds to the hour, ISO without milliseconds: "2024-07-24T00:00Z". */
export function hourIso(sec) {
  return new Date(Math.floor(sec / 3600) * 3600 * 1000).toISOString().slice(0, 16) + "Z";
}
