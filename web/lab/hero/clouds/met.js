// Meteorology for the cloud pass: the sky from an observation, not from a preset.
//
//   parseMetar("KHPN 121756Z 29012G20KT 10SM SCT045 BKN250 07/M04 A3012")  -> the report's fields, SI units
//   weatherFromMetar(metar, { elevation })  -> a state for clouds.setWeather(): cloud base, cover, type, wind
//   weatherFromAir({ T, Td, lapse, inversion, wind, humidityAloft })  -> the same from a small column of air
//
// What is physics here and what is judgement:
//   physics    the lifting condensation level (Espy / Lawrence 2005: 125 m per kelvin of dew-point spread) as the
//              cumulus base when the report has none; wind as reported; a parcel's buoyancy against the measured
//              lapse rate for how tall convection grows (weatherFromAir).
//   judgement  a METAR says how much of the sky a layer covers and where its base is, never what kind of cloud it is
//              (except CB and TCU). A layer near the LCL on a day with a spread is taken as cumulus, one far from it
//              or under a small spread as a stratiform deck, and anything above 6 km as cirrus.
// Gridded forecasts (NOAA GFS / HRRR, public domain) would feed weatherFromAir per cell; that reader is not written.

const OKTA = { SKC: 0, CLR: 0, NSC: 0, NCD: 0, FEW: 0.14, SCT: 0.38, BKN: 0.7, OVC: 1, VV: 1 };
const FT = 0.3048, KT = 0.514444;

/** A METAR's fields (the body only; remarks are ignored). Heights in metres above the station, speeds in m/s. */
export function parseMetar(text) {
  const out = { station: null, wind: null, gust: null, visibility: null, layers: [], T: null, Td: null, qnh: null, weather: [], cavok: false };
  const body = text.trim().split(/\s+RMK\s+/)[0].split(/\s+/);
  for (const tok of body) {
    let m;
    if (!out.station && /^[A-Z]{4}$/.test(tok) && tok !== "AUTO" && tok !== "METAR") { out.station = tok; continue; }
    if ((m = /^(\d{3}|VRB)(\d{2,3})(?:G(\d{2,3}))?(KT|MPS)$/.exec(tok))) {
      const k = m[4] === "KT" ? KT : 1;
      out.wind = [m[1] === "VRB" ? null : Number(m[1]), Number(m[2]) * k]; out.gust = m[3] ? Number(m[3]) * k : null; continue;
    }
    if (tok === "CAVOK") { out.cavok = true; out.visibility = 10000; continue; }
    if ((m = /^(\d{1,2})(?:\/(\d{1,2}))?SM$/.exec(tok))) { out.visibility = (m[2] ? Number(m[1]) / Number(m[2]) : Number(m[1])) * 1609.344; continue; }
    if (/^\d{4}$/.test(tok) && out.wind && out.visibility === null) { out.visibility = Number(tok) === 9999 ? 10000 : Number(tok); continue; }
    if ((m = /^(FEW|SCT|BKN|OVC|VV)(\d{3})(CB|TCU)?$/.exec(tok))) { out.layers.push({ amount: m[1], cover: OKTA[m[1]], base: Number(m[2]) * 100 * FT, type: m[3] ?? null }); continue; }
    if (/^(SKC|CLR|NSC|NCD)$/.test(tok)) continue;
    if ((m = /^(M?\d{2})\/(M?\d{2})?$/.exec(tok))) { const n = (s) => (s[0] === "M" ? -Number(s.slice(1)) : Number(s)); out.T = n(m[1]); out.Td = m[2] ? n(m[2]) : null; continue; }
    if ((m = /^A(\d{4})$/.exec(tok))) { out.qnh = Number(m[1]) / 100 * 33.8639; continue; }
    if ((m = /^Q(\d{4})$/.exec(tok))) { out.qnh = Number(m[1]); continue; }
    if (/^[-+]?(VC)?(MI|PR|BC|DR|BL|SH|TS|FZ)?(DZ|RA|SN|SG|IC|PL|GR|GS|UP|BR|FG|FU|VA|DU|SA|HZ|PY|PO|SQ|FC|SS|DS)+$/.test(tok)) out.weather.push(tok);
  }
  return out;
}

/** Height of the lifting condensation level above the surface (m) for a surface temperature and dew point (deg C). */
export const lcl = (T, Td) => Math.max(0, 125 * (T - Td));

/** A cloud state from a parsed METAR (or its text). elevation: the station's, metres above sea level. */
export function weatherFromMetar(metar, { elevation = 0 } = {}) {
  const r = typeof metar === "string" ? parseMetar(metar) : metar;
  const s = { cover: 0, growth: 0.9, towers: 0, deck: 0, cirrus: 0 };
  const spread = r.T !== null && r.Td !== null ? r.T - r.Td : null;
  const lclAgl = spread !== null ? lcl(r.T, r.Td) : null;
  const storm = r.weather.some((w) => /TS/.test(w)), showers = r.weather.some((w) => /SH|RA/.test(w));
  for (const L of r.layers) {
    if (L.base > 6000) { s.cirrus = Math.max(s.cirrus, Math.min(1, L.cover * 0.9)); continue; }
    // Cumulus if the report says so, or if the base is where a surface parcel condenses on a day with a spread.
    const convective = L.type !== null || (lclAgl !== null && spread >= 4 && Math.abs(L.base - lclAgl) < Math.max(350, 0.35 * lclAgl) && L.cover < 0.95);
    if (convective) {
      if (s.cover === 0) s.base = elevation + L.base;
      s.cover = Math.max(s.cover, Math.min(0.75, L.cover));
      if (L.type === "CB") { s.towers = Math.max(s.towers, 0.6); s.growth = 1.6; }
      else if (L.type === "TCU") { s.towers = Math.max(s.towers, 0.35); s.growth = Math.max(s.growth, 1.4); }
    } else {
      if (s.deck === 0) { s.deckBase = elevation + L.base; s.deckThick = L.cover >= 0.95 ? 700 : 450; }
      s.deck = Math.max(s.deck, L.cover);
    }
  }
  if (storm) { s.towers = Math.max(s.towers, 0.6); s.growth = 1.6; if (s.cover === 0) s.cover = 0.4; }
  else if (showers && s.cover > 0) { s.towers = Math.max(s.towers, 0.2); s.growth = Math.max(s.growth, 1.3); }
  // A base for the layer the report did not give: cumulus at the LCL, a deck just above the cumulus.
  if (s.base === undefined) s.base = elevation + (lclAgl ?? 1400);
  if (s.deckBase === undefined) { s.deckBase = s.base + 200; s.deckThick = 450; }
  if (r.wind) s.wind = [r.wind[0] ?? 270, r.wind[1]];
  return { ...s, source: { station: r.station, lcl: lclAgl, spread, layers: r.layers.length } };
}

/** A cloud state from a small column of air: surface T and Td (deg C), the environment's lapse rate (K/km) up to an
 *  inversion (m above the surface), wind [from deg, m/s], relative humidity aloft (0..1) for the high cloud.
 *  A parcel lifted from the surface condenses at the LCL and rises on while it is warmer than its surroundings: with
 *  the environment cooling faster than the moist adiabat (about 6 K/km low down) it reaches the inversion; with it
 *  cooling slower, it stops within a few hundred metres (fair-weather humilis); with the surface air too dry or the
 *  inversion under the LCL, nothing forms. */
export function weatherFromAir({ T, Td, lapse = 6.5, inversion = 3000, wind = [270, 6], humidityAloft = 0.3, elevation = 0 }) {
  const base = lcl(T, Td), moist = 6.0, dry = 9.8;
  const s = { cover: 0, growth: 0.8, towers: 0, deck: 0, cirrus: Math.max(0, (humidityAloft - 0.35) * 1.4), base: elevation + base, wind };
  if (inversion <= base + 100) {
    // Moist air trapped under the inversion: stratus or stratocumulus if the air is close to saturation up there.
    if (T - Td < 3) { s.deck = 0.9; s.deckBase = elevation + base; s.deckThick = Math.max(200, inversion - base + 200); }
    return s;
  }
  // The parcel's excess over the environment at the LCL (it cooled dry-adiabatically to get there).
  const excessAtLcl = (lapse - dry) * base / 1000 + 1.0;   // +1 K: surface heating, the thermal's own warmth
  const instability = lapse - moist;                        // K gained per km above the LCL
  let depth = instability > 0.1 ? inversion - base : Math.max(0, excessAtLcl / Math.max(0.3, -instability)) * 1000;
  depth = Math.min(depth, inversion - base);
  if (depth < 80) return s;
  s.growth = Math.min(1.8, Math.max(0.5, depth / 1100));
  s.cover = Math.min(0.6, 0.12 + 0.07 * Math.max(0, 12 - (T - Td)) * 0.4 + 0.1 * Math.max(0, instability));
  if (depth > 3500 && instability > 0.5) s.towers = Math.min(0.7, (depth - 3000) / 6000 + 0.15 * instability);
  // Convection spreading under the inversion: stratocumulus from cumulus.
  if (depth < 1500 && T - Td < 6 && instability > 0) { s.deck = 0.5; s.deckBase = elevation + inversion - 350; s.deckThick = 350; }
  return s;
}
