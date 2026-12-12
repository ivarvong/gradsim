// The GRIB2 reader (worker/grib2.js) against two NOMADS grib-filter subsets recorded once with curl:
//   gfs_tmp850.grb2: TMP 850 mb, f000 of the 2026-12-12 06Z GFS 0.25 run, a 1 deg box at 39-40 N, 95-94 W (204 bytes).
//     Its section 5 was read independently (a Python parser, scratchpad g2sec.py) as
//     000000150500000019000046dc6571000000020800: 25 points, template 5.0, R = 0x46dc6571, E = 0, D = 2, 8 bits.
//   gfs_khpn_2026121212_f000.grb2: HGT, TMP, RH, UGRD, VGRD at 11 isobaric levels (1000..500 mb), f000 of the
//     2026-12-12 12Z run, the 2x2 grid around KHPN (41.00-41.25 N, 73.75-73.50 W): the request worker/wx.js makes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { decodeGrib2, sampleField } from "../worker/grib2.js";

const fixture = (name) => new Uint8Array(readFileSync(new URL(`./fixtures/wx/${name}`, import.meta.url)));

test("one message, simple packing: the header fields and Y = (R + X 2^E) / 10^D", () => {
  const [f, ...rest] = decodeGrib2(fixture("gfs_tmp850.grb2"));
  assert.equal(rest.length, 0);
  assert.equal(f.name, "TMP");
  assert.equal(f.surface, "isobaric");
  assert.equal(f.level, 85000, "level in Pa");
  assert.equal(new Date(f.refTime * 1000).toISOString(), "2026-12-12T06:00:00.000Z");
  assert.equal(f.forecastHours, 0);
  assert.deepEqual({ ni: f.grid.ni, nj: f.grid.nj, la1: f.grid.la1, lo1: f.grid.lo1, di: f.grid.di }, { ni: 5, nj: 5, la1: 39, lo1: 265, di: 0.25 });
  assert.equal(f.values.length, 25);
  // R as a big-endian IEEE single, the independent parse's bytes.
  const R = new DataView(new Uint8Array([0x46, 0xdc, 0x65, 0x71]).buffer).getFloat32(0);
  const min = Math.min(...f.values);
  assert.ok(Math.abs(min - R / 100) < 1e-9, `the smallest value is X = 0: R / 10^2 = ${R / 100}, got ${min}`);
  // 8 bits, D = 2: every value is R/100 plus a whole number of hundredths.
  for (const v of f.values) { const x = v * 100 - R; assert.ok(Math.abs(x - Math.round(x)) < 1e-6 && x >= -1e-6 && x <= 255); }
  // 850 mb over Kansas in December, about 10 C: physical, not decoded garbage.
  for (const v of f.values) assert.ok(v > 270 && v < 295);
});

test("many messages in one file; the profile at KHPN is hydrostatic", () => {
  const fields = decodeGrib2(fixture("gfs_khpn_2026121212_f000.grb2"));
  assert.equal(fields.length, 55, "5 variables x 11 levels");
  const at = (name, pa) => sampleField(fields.find((f) => f.name === name && f.level === pa), 41.0624, -73.7045);
  // Hypsometric equation between each pair of levels: dz = (Rd Tv / g) ln(p1/p2). Using the mean temperature (no
  // moisture) agrees with the decoded heights to about 1 percent; a misread scale or sign would be far off.
  const levels = [100000, 97500, 95000, 92500, 90000, 85000, 80000, 75000, 70000, 60000, 50000];
  for (let i = 0; i + 1 < levels.length; i++) {
    const [p1, p2] = [levels[i], levels[i + 1]];
    const dz = at("HGT", p2) - at("HGT", p1);
    const T = (at("TMP", p1) + at("TMP", p2)) / 2;
    const expect = 287.05 * T / 9.80665 * Math.log(p1 / p2);
    assert.ok(Math.abs(dz - expect) < 0.015 * expect, `${p1}-${p2} Pa: decoded ${dz.toFixed(1)} m, hypsometric ${expect.toFixed(1)} m`);
  }
  for (const pa of levels) {
    const rh = at("RH", pa);
    assert.ok(rh >= 0 && rh <= 100.5, `RH ${rh}`);
  }
});

test("sampling is bilinear and accepts either sign of longitude", () => {
  const [f] = decodeGrib2(fixture("gfs_tmp850.grb2"));
  const g = f.grid;
  // A grid point itself, both longitude conventions. Scan 0x40: rows run south to north from la1.
  assert.equal(sampleField(f, 39, -95), f.values[0]);
  assert.equal(sampleField(f, 39, 265), f.values[0]);
  assert.equal(sampleField(f, 39.25, -94.75), f.values[1 * g.ni + 1]);
  const mid = sampleField(f, 39.125, -94.875);
  const four = [f.values[0], f.values[1], f.values[g.ni], f.values[g.ni + 1]];
  assert.ok(Math.abs(mid - four.reduce((a, b) => a + b) / 4) < 1e-9);
  assert.throws(() => sampleField(f, 45, -95), /outside the grid/);
});

test("anything but templates 3.0, 4.0, 5.0 and no bitmap fails clearly", () => {
  const good = fixture("gfs_tmp850.grb2");
  // Find section 5 (length 21, number 5) and change its template number to 3 (complex packing, spatial differencing).
  const bad = good.slice();
  let p = 16;
  while (bad[p + 4] !== 5) p += (bad[p] << 24 | bad[p + 1] << 16 | bad[p + 2] << 8 | bad[p + 3]) >>> 0;
  bad[p + 10] = 3;
  assert.throws(() => decodeGrib2(bad), /template 5\.3 is not supported/);
  const cut = good.slice(0, good.length - 1);
  assert.throws(() => decodeGrib2(cut), /GRIB2/);
  assert.throws(() => decodeGrib2(new TextEncoder().encode("<html>busy</html>")), /no "GRIB"/);
  const edition1 = good.slice(); edition1[7] = 1;
  assert.throws(() => decodeGrib2(edition1), /edition 1/);
});
