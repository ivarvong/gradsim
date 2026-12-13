// The `wxs` weather record (web/wx/blob.js): exact round trips at the stored precision, a length budget, and every
// damaged or later-format text refused with a code.
import { test } from "node:test";
import assert from "node:assert/strict";
import { encodeWx, decodeWx, quantiseWx, completeWx, WX_VERSION } from "../web/wx/blob.js";

const LEVELS = [300, 600, 900, 1200, 1500, 2000, 2500, 3000, 3600, 4200, 5000, 6000].map((agl, k) => ({
  h: 134 + agl, t: 22.4 - 0.0065 * agl * 1.1 + (k === 3 ? 2.35 : 0), td: 14.1 - 0.004 * agl - k * 0.83, dir: (200 + k * 9) % 360, kt: 6 + k * 3,
}));
const FULL = {
  station: "KHPN", time: 1721779200, lat: 41.0669, lon: -73.7075, elevation: 134, qnh: 1019.07, t: 22.8, td: 21.1,
  wind: { dir: 90, kt: 4, gust: 0 }, visibility: 16093,
  wx: { precip: "rain", intensity: "light", showers: true },
  clouds: [{ cover: "BKN", base: 2400 }, { cover: "BKN", base: 4600 }, { cover: "SCT", base: 8000, type: "TCU" }, { cover: "OVC", base: 25000 }],
  levels: LEVELS, land: "urban", turbulence: "auto", seed: 4242, sources: { obs: "iem", profile: "raob" },
};

test("twelve levels and four cloud layers fit in 203 characters, well under 300", () => {
  const text = encodeWx(FULL);
  assert.match(text, /^[A-Za-z0-9_-]+$/);
  assert.equal(text.length, 203);
  console.log(`wxs, 12 levels + 4 layers: ${text.length} characters`);
});

test("decode(encode(s)) is s at the stored precision, and encoding that again is the same text", () => {
  const text = encodeWx(FULL);
  const d = decodeWx(text);
  assert.equal(d.ok, true);
  const s = d.state;
  assert.equal(s.station, "KHPN");
  assert.equal(s.time, FULL.time);
  assert.equal(s.lat, 41.0669);
  assert.equal(s.lon, -73.7075);
  assert.equal(s.qnh, 1019.1);
  assert.equal(s.t, 22.8);
  assert.equal(s.td, 21.1);
  assert.deepEqual(s.wind, { dir: 90, kt: 4, gust: 0 });
  assert.equal(s.wx.precip, "rain");
  assert.equal(s.wx.showers, true);
  assert.deepEqual(s.clouds[2], { cover: "SCT", base: 8000, type: "TCU" });
  assert.equal(s.levels.length, 12);
  for (let k = 0; k < 12; k++) {
    assert.equal(s.levels[k].h, Math.round(LEVELS[k].h));
    assert.equal(s.levels[k].t, Number((Math.round(LEVELS[k].t * 10) / 10).toFixed(1)));
    assert.equal(s.levels[k].kt, Math.round(LEVELS[k].kt));
  }
  assert.equal(encodeWx(s), text, "a decoded state encodes to the same text");
  assert.deepEqual(decodeWx(encodeWx(s)).state, s);
});

test("extensions: thermals, microbursts, roughness, sky; and variable wind", () => {
  const s = {
    ...FULL, wind: { dir: null, kt: 3, gust: 0 }, thermals: { w: 2.56, zi: 1401 }, roughness: 0.03, sky: 0.25,
    microbursts: [{ north: 2000, east: -500, peak: 22.5, radius: 1100, height: 40, start: 90 }, { north: -3000, east: 0, peak: 15, radius: 800, height: null, start: null }],
  };
  const d = decodeWx(encodeWx(s));
  assert.equal(d.ok, true);
  assert.equal(d.state.wind.dir, null);
  assert.deepEqual(d.state.thermals, { w: 2.56, zi: 1401 });
  assert.equal(d.state.roughness, 0.03);
  assert.equal(d.state.sky, 0.25);
  assert.deepEqual(d.state.microbursts, s.microbursts);
  assert.equal(decodeWx(encodeWx({ ...FULL, thermals: "off" })).state.thermals, "off");
});

test("random states round-trip exactly after one quantisation", () => {
  let seed = 7;
  const rnd = () => ((seed = Math.imul(seed ^ (seed >>> 15), 0x2c1b3c6d) + 0x6d2b79f5 >>> 0) / 2 ** 32);
  for (let n = 0; n < 300; n++) {
    const nl = Math.floor(rnd() * 16), nc = Math.floor(rnd() * 6);
    let h = 100;
    const s = completeWx({
      station: "K" + "ABCXYZ09"[Math.floor(rnd() * 8)] + "Q_",
      time: Math.floor(rnd() * 2e9), lat: (rnd() - 0.5) * 180, lon: (rnd() - 0.5) * 360, elevation: rnd() * 3000 - 100,
      qnh: 900 + rnd() * 150, t: rnd() * 80 - 40, td: rnd() * 80 - 60,
      wind: { dir: rnd() < 0.1 ? null : rnd() * 360, kt: rnd() * 60, gust: rnd() * 80 },
      visibility: rnd() * 70000,
      clouds: Array.from({ length: nc }, () => ({ cover: ["FEW", "SCT", "BKN", "OVC", "VV"][Math.floor(rnd() * 5)], base: rnd() * 40000, type: [null, "CB", "TCU"][Math.floor(rnd() * 3)] })),
      levels: Array.from({ length: nl }, () => ({ h: (h += 50 + rnd() * 2000), t: rnd() * 100 - 70, td: rnd() * 100 - 90, dir: rnd() * 360, kt: rnd() * 300 })),
      land: ["grass", "crop", "forest", "urban", "water", "desert", "snow"][Math.floor(rnd() * 7)],
      turbulence: ["auto", "light", "moderate", "severe", "none"][Math.floor(rnd() * 5)],
      seed: Math.floor(rnd() * 65535),
    });
    const once = quantiseWx(s);
    const text = encodeWx(once);
    assert.deepEqual(decodeWx(text).state, once);
    assert.equal(encodeWx(decodeWx(text).state), text);
  }
});

test("damage, other versions and values the format cannot hold are refused with a code", () => {
  const text = encodeWx(FULL);
  for (let i = 0; i < text.length; i += 7) {
    const c = text[i] === "A" ? "B" : "A";
    const bad = text.slice(0, i) + c + text.slice(i + 1);
    const d = decodeWx(bad);
    // One changed character changes up to six bits; the 8-bit checksum misses 1 in 256 of those, so assert on the code.
    if (!d.ok) assert.ok(["bad-wx", "wx-version"].includes(d.error.code));
  }
  let caught = 0;
  for (let i = 1; i < text.length; i++) if (!decodeWx(text.slice(0, i) + (text[i] === "A" ? "B" : "A") + text.slice(i + 1)).ok) caught++;
  assert.ok(caught >= text.length - 3, `${caught} of ${text.length - 1} single-character changes caught`);
  assert.equal(decodeWx(text.slice(0, 40)).error.code, "bad-wx");
  assert.equal(decodeWx("not base64!").error.code, "bad-wx");
  assert.equal(decodeWx("").error.code, "bad-wx");
  const bytes = Uint8Array.from(atob(text.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
  bytes[0] = WX_VERSION + 1;
  const later = btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  assert.equal(decodeWx(later).error.code, "wx-version");
  assert.throws(() => encodeWx({ ...FULL, qnh: 800 }), /QNH/);
  assert.throws(() => encodeWx({ ...FULL, station: "kh" }), /station/);
  assert.throws(() => encodeWx({ ...FULL, levels: [LEVELS[1], LEVELS[0]] }), /rise/);
  assert.throws(() => encodeWx({ ...FULL, land: "lava" }), /land/);
});
