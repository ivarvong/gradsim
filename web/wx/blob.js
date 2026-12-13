// The weather of a flight as a few hundred characters: the URL key `wxs` (web/scene.js), base64url of a versioned,
// checksummed binary record. Everything the scenario lines, the clouds, the haze and the briefing are made from
// (web/wx/map.js) is in it, quantised, so a link flies the same air whoever opens it, with no fetch.
//
// encodeWx(state) -> text; decodeWx(text) -> { ok: true, state } | { ok: false, error: { code, message } }.
// The state is quantised by encoding: decodeWx(encodeWx(s)).state is s at the stored precision, and encoding that again
// gives the same text (test/wx-blob.test.mjs). quantiseWx(s) is that round trip.
//
// Layout, big-endian (version 1):
//   0   u8   version (WX_VERSION)
//   1   u24  station: four characters of A-Z 0-9 _, six bits each
//   4   u32  valid time, UTC seconds
//   8   i24  latitude, 1e-4 deg          11  i24  longitude, 1e-4 deg
//   14  i16  elevation, m MSL            16  u16  QNH, 0.1 hPa
//   18  i16  temperature, 0.1 C          20  i16  dew point, 0.1 C
//   22  u16  wind from, deg true (0xffff: variable)     24  u8 wind kt     25  u8 gust kt (0: none)
//   26  u16  visibility, m (65535: 65 km or more)
//   28  u8   precipitation: bits 0-2 kind (PRECIP), 3-4 intensity (light, moderate, heavy), 5 TS, 6 showers, 7 TS in the vicinity
//   29  u8   obscuration: 0 fog, 1 mist, 2 haze, 3 smoke, 4 dust or sand, 5 blowing snow
//   30  u8   land (LAND, bits 0-2), turbulence (TURBULENCE, bits 3-5)
//   31  u8   sources: observation (OBS, bits 0-1), profile (PROFILE, bits 2-3)
//   32  u16  seed (turbulence; thermals use seed + 1)
//   34  u8   cloud layers (high nibble), levels (low nibble)
//   35  u16  x clouds: cover (COVER, bits 13-15), type (none, CB, TCU: bits 11-12), base in hundreds of ft (bits 0-10)
//       9 B  x levels: u16 height m MSL, i16 T 0.1 C, i16 Td 0.1 C, u24 direction * 512 + kt
//       extensions, each u8 tag, u8 length, payload (EXT): thermals off; thermals w* (u16 0.01 m/s) zi (u16 m);
//            microburst (i16 north m, i16 east m, u16 peak 0.1 m/s, u16 radius m, u16 height m, u16 start s);
//            roughness (u16 mm); sky (u8 percent)
//   last u8  checksum: the low byte of FNV-1a (32-bit) of every byte before it
//
// Twelve levels, four cloud layers and no extension: 152 bytes, 203 characters.

import { fnv32, toBase64Url, fromBase64Url } from "../state-url.js";

export const WX_VERSION = 1;
export const PRECIP = ["none", "rain", "drizzle", "snow", "freezing-rain", "freezing-drizzle", "ice-pellets", "hail"];
export const INTENSITY = ["light", "moderate", "heavy"];
export const OBSCURATION = ["fog", "mist", "haze", "smoke", "dust", "blowing-snow"];
export const LAND = ["grass", "crop", "forest", "urban", "water", "desert", "snow"];
export const TURBULENCE = ["auto", "light", "moderate", "severe", "none"];
export const OBS = ["none", "awc", "iem", "synthetic"];
export const PROFILE = ["none", "gfs", "raob", "synthetic"];
export const COVER = [null, "FEW", "SCT", "BKN", "OVC", "VV"];
export const CLOUD_TYPE = [null, "CB", "TCU"];
const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_";
const EXT = { thermalsOff: 1, thermals: 2, microburst: 3, roughness: 4, sky: 5 };
export const MAX_LEVELS = 15, MAX_CLOUDS = 15, MAX_MICROBURSTS = 4;

const fail = (code, message) => ({ ok: false, error: { code, message } });
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const fix = (x, digits) => Number(x.toFixed(digits));   // the decoded value as a JS number, no 0.1 + 0.2 tails

/** A weather state with every field present, from a partial one. Unknown keys are dropped. */
export function completeWx(s) {
  const wx = s.wx ?? {};
  return {
    station: s.station ?? "ZZZZ",
    time: s.time ?? 0,
    lat: s.lat ?? 0, lon: s.lon ?? 0,
    elevation: s.elevation ?? 0,
    qnh: s.qnh ?? 1013.25,
    t: s.t ?? 15, td: s.td ?? 5,
    wind: { dir: s.wind && s.wind.dir === null ? null : s.wind?.dir ?? 0, kt: s.wind?.kt ?? 0, gust: s.wind?.gust ?? 0 },
    visibility: s.visibility ?? 16093,
    wx: {
      precip: wx.precip ?? "none", intensity: wx.intensity ?? "moderate", ts: !!wx.ts, showers: !!wx.showers, vcts: !!wx.vcts,
      fog: !!wx.fog, mist: !!wx.mist, haze: !!wx.haze, smoke: !!wx.smoke, dust: !!wx.dust, blowingSnow: !!wx.blowingSnow,
    },
    clouds: (s.clouds ?? []).map((c) => ({ cover: c.cover, base: c.base, type: c.type ?? null })),
    levels: (s.levels ?? []).map((l) => ({ h: l.h, t: l.t, td: l.td, dir: l.dir, kt: l.kt })),
    land: s.land ?? "grass",
    turbulence: s.turbulence ?? "auto",
    seed: s.seed ?? 0,
    sources: { obs: s.sources?.obs ?? "none", profile: s.sources?.profile ?? "none" },
    thermals: s.thermals ?? null,
    microbursts: (s.microbursts ?? []).map((m) => ({ north: m.north, east: m.east, peak: m.peak, radius: m.radius, height: m.height ?? null, start: m.start ?? null })),
    roughness: s.roughness ?? null,
    sky: s.sky ?? null,
  };
}

class Writer {
  constructor() { this.b = []; }
  u8(v) { this.b.push(v & 0xff); }
  u16(v) { this.u8(v >> 8); this.u8(v); }
  i16(v) { this.u16(v < 0 ? v + 0x10000 : v); }
  u24(v) { this.u8(v >>> 16); this.u8(v >>> 8); this.u8(v); }
  i24(v) { this.u24(v < 0 ? v + 0x1000000 : v); }
  u32(v) { this.u16(Math.floor(v / 0x10000)); this.u16(v % 0x10000); }
}

function check(cond, message) { if (!cond) throw new RangeError(message); }
const index = (list, v, what) => { const i = list.indexOf(v); check(i >= 0, `${what} must be one of ${list.filter((x) => x !== null).join(", ")} (got ${v})`); return i; };

/** The state as `wxs` text. Throws RangeError on a value the format cannot hold. */
export function encodeWx(state) {
  const s = completeWx(state);
  const w = new Writer();
  w.u8(WX_VERSION);
  check(/^[A-Z0-9_]{4}$/.test(s.station), `station must be four characters A-Z, 0-9 or _ (got ${s.station})`);
  w.u24([...s.station].reduce((a, c) => a * 64 + ALPHABET.indexOf(c), 0));
  check(Number.isInteger(Math.round(s.time)) && s.time >= 0 && s.time < 2 ** 32, "time must be UTC seconds from 1970 to 2106");
  w.u32(Math.round(s.time));
  check(Math.abs(s.lat) <= 90 && Math.abs(s.lon) <= 180, "latitude and longitude in degrees");
  w.i24(Math.round(s.lat * 1e4)); w.i24(Math.round(s.lon * 1e4));
  check(s.elevation >= -500 && s.elevation <= 9000, "elevation from -500 to 9000 m");
  w.i16(Math.round(s.elevation));
  check(s.qnh >= 850 && s.qnh <= 1100, `QNH from 850 to 1100 hPa (got ${s.qnh})`);
  w.u16(Math.round(s.qnh * 10));
  check(Math.abs(s.t) < 100 && Math.abs(s.td) < 100, "temperature and dew point within 100 C");
  w.i16(Math.round(s.t * 10)); w.i16(Math.round(s.td * 10));
  const vrb = s.wind.dir === null;
  check(vrb || (s.wind.dir >= 0 && s.wind.dir <= 360), "wind direction 0..360 or null (variable)");
  check(s.wind.kt >= 0 && s.wind.kt <= 255 && (s.wind.gust ?? 0) >= 0 && (s.wind.gust ?? 0) <= 255, "wind and gust 0..255 kt");
  w.u16(vrb ? 0xffff : Math.round(s.wind.dir)); w.u8(Math.round(s.wind.kt)); w.u8(Math.round(s.wind.gust ?? 0));
  w.u16(clamp(Math.round(s.visibility), 0, 65535));
  const x = s.wx;
  w.u8(index(PRECIP, x.precip, "precipitation") | index(INTENSITY, x.intensity, "intensity") << 3 | (x.ts ? 32 : 0) | (x.showers ? 64 : 0) | (x.vcts ? 128 : 0));
  w.u8((x.fog ? 1 : 0) | (x.mist ? 2 : 0) | (x.haze ? 4 : 0) | (x.smoke ? 8 : 0) | (x.dust ? 16 : 0) | (x.blowingSnow ? 32 : 0));
  w.u8(index(LAND, s.land, "land") | index(TURBULENCE, s.turbulence, "turbulence") << 3);
  w.u8(index(OBS, s.sources.obs, "observation source") | index(PROFILE, s.sources.profile, "profile source") << 2);
  check(Number.isInteger(s.seed) && s.seed >= 0 && s.seed <= 0xfffe, "seed is an integer 0..65534 (thermals use seed + 1)");
  w.u16(s.seed);
  check(s.clouds.length <= MAX_CLOUDS && s.levels.length <= MAX_LEVELS, `at most ${MAX_CLOUDS} cloud layers and ${MAX_LEVELS} levels`);
  w.u8(s.clouds.length << 4 | s.levels.length);
  for (const c of s.clouds) {
    const base = Math.round(c.base / 100);
    check(base >= 0 && base < 2048, "cloud base 0..204,700 ft");
    w.u16(index(COVER, c.cover, "cloud cover") << 13 | index(CLOUD_TYPE, c.type, "cloud type") << 11 | base);
  }
  let prev = -Infinity;
  for (const l of s.levels) {
    const h = Math.round(l.h);
    check(h > prev && h >= 0 && h <= 65535, "levels rise strictly, 0..65535 m");
    prev = h;
    check(Math.abs(l.t) < 150 && Math.abs(l.td) < 150, "level temperatures within 150 C");
    check(l.dir >= 0 && l.dir <= 360 && l.kt >= 0 && l.kt <= 511, "level wind 0..360 deg, 0..511 kt");
    w.u16(h); w.i16(Math.round(l.t * 10)); w.i16(Math.round(l.td * 10)); w.u24(Math.round(l.dir) * 512 + Math.round(l.kt));
  }
  if (s.thermals === "off") { w.u8(EXT.thermalsOff); w.u8(0); }
  else if (s.thermals && typeof s.thermals === "object") {
    check(s.thermals.w >= 0 && s.thermals.w <= 655 && s.thermals.zi >= 0 && s.thermals.zi <= 65535, "thermals w* 0..655 m/s, zi 0..65535 m");
    w.u8(EXT.thermals); w.u8(4); w.u16(Math.round(s.thermals.w * 100)); w.u16(Math.round(s.thermals.zi));
  }
  check(s.microbursts.length <= MAX_MICROBURSTS, `at most ${MAX_MICROBURSTS} microbursts`);
  for (const m of s.microbursts) {
    check(Math.abs(m.north) <= 32767 && Math.abs(m.east) <= 32767 && m.peak > 0 && m.peak <= 6553 && m.radius > 0 && m.radius <= 65535, "microburst within 32 km, peak 0..6553 m/s, radius 0..65535 m");
    check(!(m.height === null && m.start !== null), "a microburst with a start time needs its height (the scenario line is positional)");
    w.u8(EXT.microburst); w.u8(12);
    w.i16(Math.round(m.north)); w.i16(Math.round(m.east)); w.u16(Math.round(m.peak * 10)); w.u16(Math.round(m.radius));
    w.u16(m.height === null ? 0xffff : Math.round(m.height)); w.u16(m.start === null ? 0xffff : Math.round(m.start));
  }
  if (s.roughness !== null) { check(s.roughness > 0 && s.roughness <= 65.535, "roughness 0.001..65 m"); w.u8(EXT.roughness); w.u8(2); w.u16(Math.round(s.roughness * 1000)); }
  if (s.sky !== null) { check(s.sky >= 0 && s.sky <= 1, "sky 0..1"); w.u8(EXT.sky); w.u8(1); w.u8(Math.round(s.sky * 100)); }
  const bytes = new Uint8Array(w.b.length + 1);
  bytes.set(w.b);
  bytes[w.b.length] = fnv32(bytes, w.b.length) & 0xff;
  return toBase64Url(bytes);
}

/** `wxs` text in, `{ ok: true, state }` or `{ ok: false, error }` out. Never throws. */
export function decodeWx(text) {
  const b = typeof text === "string" ? fromBase64Url(text) : null;
  if (!b || b.length < 36) return fail("bad-wx", "The weather in this link (wxs) is not a weather record: it is cut or not base64url.");
  if (b[0] !== WX_VERSION) return fail("wx-version", `The weather in this link is format ${b[0]}; this page reads format ${WX_VERSION}.`);
  if ((fnv32(b, b.length - 1) & 0xff) !== b[b.length - 1]) return fail("bad-wx", "The weather in this link (wxs) fails its checksum: it was cut or altered.");
  let p = 0;
  const u8 = () => b[p++];
  const u16 = () => (u8() << 8) | u8();
  const i16 = () => { const v = u16(); return v >= 0x8000 ? v - 0x10000 : v; };
  const u24 = () => (u8() << 16) | (u8() << 8) | u8();
  const i24 = () => { const v = u24(); return v >= 0x800000 ? v - 0x1000000 : v; };
  const u32 = () => u16() * 0x10000 + u16();
  try {
    p = 1;
    let code = u24(), station = "";
    for (let k = 0; k < 4; k++) { station = ALPHABET[code % 64] + station; code = Math.floor(code / 64); }
    if (station.includes("undefined")) throw new Error("station");
    const time = u32(), lat = fix(i24() / 1e4, 4), lon = fix(i24() / 1e4, 4), elevation = i16(), qnh = fix(u16() / 10, 1);
    const t = fix(i16() / 10, 1), td = fix(i16() / 10, 1);
    const d = u16(), kt = u8(), gust = u8();
    const visibility = u16();
    const pr = u8(), ob = u8(), lt = u8(), src = u8(), seed = u16(), counts = u8();
    const need = (list, i, what) => { if (list[i] === undefined) throw new Error(what); return list[i]; };
    const state = {
      station, time, lat, lon, elevation, qnh, t, td,
      wind: { dir: d === 0xffff ? null : d, kt, gust },
      visibility,
      wx: {
        precip: need(PRECIP, pr & 7, "precipitation"), intensity: need(INTENSITY, (pr >> 3) & 3, "intensity"), ts: !!(pr & 32), showers: !!(pr & 64), vcts: !!(pr & 128),
        fog: !!(ob & 1), mist: !!(ob & 2), haze: !!(ob & 4), smoke: !!(ob & 8), dust: !!(ob & 16), blowingSnow: !!(ob & 32),
      },
      clouds: [], levels: [],
      land: need(LAND, lt & 7, "land"), turbulence: need(TURBULENCE, (lt >> 3) & 7, "turbulence"),
      seed,
      sources: { obs: need(OBS, src & 3, "observation source"), profile: need(PROFILE, (src >> 2) & 3, "profile source") },
      thermals: null, microbursts: [], roughness: null, sky: null,
    };
    const nc = counts >> 4, nl = counts & 15;
    for (let k = 0; k < nc; k++) {
      const v = u16();
      state.clouds.push({ cover: need(COVER, v >> 13, "cover") ?? (() => { throw new Error("cover"); })(), base: (v & 2047) * 100, type: need(CLOUD_TYPE, (v >> 11) & 3, "cloud type") });
    }
    for (let k = 0; k < nl; k++) {
      const h = u16(), lt2 = fix(i16() / 10, 1), ltd = fix(i16() / 10, 1), dk = u24();
      state.levels.push({ h, t: lt2, td: ltd, dir: Math.floor(dk / 512), kt: dk % 512 });
    }
    while (p < b.length - 1) {
      const tag = u8(), len = u8(), end = p + len;
      if (end > b.length - 1) throw new Error("extension length");
      if (tag === EXT.thermalsOff) state.thermals = "off";
      else if (tag === EXT.thermals) state.thermals = { w: fix(u16() / 100, 2), zi: u16() };
      else if (tag === EXT.microburst) {
        const north = i16(), east = i16(), peak = fix(u16() / 10, 1), radius = u16(), hh = u16(), st = u16();
        if (hh === 0xffff && st !== 0xffff) throw new Error("microburst start without height");
        state.microbursts.push({ north, east, peak, radius, height: hh === 0xffff ? null : hh, start: st === 0xffff ? null : st });
      } else if (tag === EXT.roughness) state.roughness = fix(u16() / 1000, 3);
      else if (tag === EXT.sky) state.sky = fix(u8() / 100, 2);
      // An unknown tag from a later minor addition is skipped by its length, not refused.
      p = end;
    }
    if (p !== b.length - 1) throw new Error("trailing bytes");
    return { ok: true, state };
  } catch (err) {
    return fail("bad-wx", `The weather in this link (wxs) is damaged (${err.message}).`);
  }
}

/** The state as a link stores it (every value at its stored precision). Throws like encodeWx. */
export function quantiseWx(state) {
  const d = decodeWx(encodeWx(state));
  if (!d.ok) throw new Error(d.error.message);
  return d.state;
}
