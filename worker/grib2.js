// A small GRIB edition 2 reader: what the NOMADS grib filter returns for a subregion, and nothing more.
//
// WMO Manual on Codes (WMO-No. 306), Vol. I.2, FM 92 GRIB edition 2. A file is one or more messages; a message is
// section 0 (16 octets: "GRIB", discipline, edition 2, total length), then numbered sections each starting with a
// 4-octet length and a 1-octet number (1 identification, 2 local use, 3 grid, 4 product, 5 data representation,
// 6 bitmap, 7 data; 3 to 7 may repeat inside one message), and "7777".
//
// Supported, and checked: grid template 3.0 (regular latitude/longitude), product template 4.0 (analysis or
// forecast at a horizontal level), data representation template 5.0 (simple packing: Y = (R + X * 2^E) / 10^D)
// with no bitmap (6: 255). Anything else throws an Error that names the template: the NOMADS filter repacks a
// subregion as 5.0 (observed: the full GFS file on AWS is 5.3 for the same field, the filter's subset 5.0), so a
// change upstream fails loudly here instead of decoding garbage.
//
// Signed integers in GRIB2 are sign-and-magnitude (the high bit is the sign), not two's complement.

const u8 = (b, o) => b[o];
const u16 = (b, o) => (b[o] << 8) | b[o + 1];
const u32 = (b, o) => ((b[o] << 24) >>> 0) + (b[o + 1] << 16) + (b[o + 2] << 8) + b[o + 3];
const s16 = (b, o) => { const v = u16(b, o); return v & 0x8000 ? -(v & 0x7fff) : v; };
const s32 = (b, o) => { const v = u32(b, o); return v >= 0x80000000 ? -(v - 0x80000000) : v; };
const f32 = (b, o) => new DataView(b.buffer, b.byteOffset + o, 4).getFloat32(0, false);

/** Discipline 0 (meteorological) parameters by "category/number" (WMO Code Table 4.2). Only those this reader is used for. */
export const PARAMETERS = {
  "0/0": "TMP",   // temperature, K
  "1/1": "RH",    // relative humidity, %
  "2/2": "UGRD",  // u-component of wind, m/s (grid-relative east for a lat/lon grid)
  "2/3": "VGRD",  // v-component of wind, m/s
  "3/5": "HGT",   // geopotential height, gpm
};

/** Code Table 4.5, the level types this reader names. */
const SURFACES = { 1: "surface", 100: "isobaric", 103: "above-ground" };

class GribError extends Error {}

function readBits(data, nbits, count) {
  const out = new Float64Array(count);
  if (nbits === 0) return out;
  let bit = 0;
  for (let i = 0; i < count; i++) {
    let v = 0;
    for (let k = 0; k < nbits; k++, bit++) v = v * 2 + ((data[bit >> 3] >> (7 - (bit & 7))) & 1);
    out[i] = v;
  }
  return out;
}

/**
 * Decode every field of every message in `bytes` (Uint8Array or ArrayBuffer).
 * Returns [{ discipline, parameter, name, surface, level, refTime, forecastHours, grid, values }] where
 * grid = { ni, nj, la1, lo1, la2, lo2, di, dj, scan } in degrees and values a Float64Array in the scanning order.
 */
export function decodeGrib2(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const fields = [];
  let at = 0;
  while (at < b.length) {
    if (b.length - at < 16 || String.fromCharCode(b[at], b[at + 1], b[at + 2], b[at + 3]) !== "GRIB") {
      throw new GribError(`GRIB2: no "GRIB" at octet ${at}`);
    }
    const discipline = u8(b, at + 6);
    if (u8(b, at + 7) !== 2) throw new GribError(`GRIB2: edition ${u8(b, at + 7)} at octet ${at}, only 2 is read`);
    // Octets 9-16: total length, 64 bits. A subset is far below 2^32: the high word must be zero.
    if (u32(b, at + 8) !== 0) throw new GribError("GRIB2: message longer than 4 GiB");
    const total = u32(b, at + 12);
    const end = at + total;
    if (end > b.length) throw new GribError(`GRIB2: message at ${at} says ${total} octets, ${b.length - at} remain`);
    if (String.fromCharCode(b[end - 4], b[end - 3], b[end - 2], b[end - 1]) !== "7777") throw new GribError(`GRIB2: message at ${at} does not end in 7777`);
    let p = at + 16, refTime = null, grid = null, product = null, packing = null, bitmap = 255;
    while (p < end - 4) {
      const len = u32(b, p), num = u8(b, p + 4);
      if (len < 5 || p + len > end - 4) throw new GribError(`GRIB2: section ${num} at ${p} has a bad length ${len}`);
      if (num === 1) {
        refTime = Date.UTC(u16(b, p + 12), u8(b, p + 14) - 1, u8(b, p + 15), u8(b, p + 16), u8(b, p + 17), u8(b, p + 18)) / 1000;
      } else if (num === 3) {
        const tpl = u16(b, p + 12);
        if (u8(b, p + 5) !== 0) throw new GribError("GRIB2: grid not defined by a template (section 3 source)");
        if (tpl !== 0) throw new GribError(`GRIB2: grid template 3.${tpl} is not supported (only 3.0, latitude/longitude)`);
        const n = u32(b, p + 6);
        const basic = u32(b, p + 38), sub = u32(b, p + 42);
        const unit = basic === 0 || basic === 0xffffffff ? 1e-6 : basic / (sub === 0xffffffff ? 1 : sub);
        grid = {
          points: n,
          ni: u32(b, p + 30), nj: u32(b, p + 34),
          la1: s32(b, p + 46) * unit, lo1: s32(b, p + 50) * unit,
          la2: s32(b, p + 55) * unit, lo2: s32(b, p + 59) * unit,
          di: u32(b, p + 63) * unit, dj: u32(b, p + 67) * unit,
          scan: u8(b, p + 71),
        };
      } else if (num === 4) {
        const tpl = u16(b, p + 7);
        if (tpl !== 0) throw new GribError(`GRIB2: product template 4.${tpl} is not supported (only 4.0)`);
        const timeUnit = u8(b, p + 17);
        const fcst = s32(b, p + 18);
        const hours = timeUnit === 1 ? fcst : timeUnit === 0 ? fcst / 60 : timeUnit === 2 ? fcst * 24 : NaN;
        const type = u8(b, p + 22), scale = s8(u8(b, p + 23)), value = s32(b, p + 24);
        product = {
          category: u8(b, p + 9), number: u8(b, p + 10), forecastHours: hours,
          surfaceType: type, surface: SURFACES[type] ?? `type-${type}`,
          level: value * Math.pow(10, -scale),
        };
      } else if (num === 5) {
        const tpl = u16(b, p + 9);
        if (tpl !== 0) throw new GribError(`GRIB2: data representation template 5.${tpl} is not supported (only 5.0, simple packing)`);
        packing = { points: u32(b, p + 5), R: f32(b, p + 11), E: s16(b, p + 15), D: s16(b, p + 17), bits: u8(b, p + 19) };
      } else if (num === 6) {
        bitmap = u8(b, p + 5);
        if (bitmap !== 255) throw new GribError(`GRIB2: bitmap indicator ${bitmap} is not supported (only 255, no bitmap)`);
      } else if (num === 7) {
        if (!grid || !product || !packing) throw new GribError("GRIB2: data section before its grid, product and packing");
        const X = readBits(b.subarray(p + 5, p + len), packing.bits, packing.points);
        const two = Math.pow(2, packing.E), ten = Math.pow(10, packing.D);
        const values = new Float64Array(packing.points);
        for (let i = 0; i < values.length; i++) values[i] = (packing.R + X[i] * two) / ten;
        const key = `${product.category}/${product.number}`;
        fields.push({
          discipline, parameter: key, name: discipline === 0 ? PARAMETERS[key] ?? null : null,
          surface: product.surface, level: product.level, refTime, forecastHours: product.forecastHours,
          grid: { ...grid }, values,
        });
      } else if (num !== 2) {
        throw new GribError(`GRIB2: unexpected section ${num} at ${p}`);
      }
      p += len;
    }
    at = end;
  }
  return fields;
}

function s8(v) { return v & 0x80 ? -(v & 0x7f) : v; }

/**
 * The field's value at (lat, lon), bilinear between the four grid points around it (degrees; lon either sign).
 * Scanning modes 0x00 (west to east, north to south) and 0x40 (west to east, south to north) only.
 */
export function sampleField(field, lat, lon) {
  const g = field.grid;
  if (g.scan !== 0 && g.scan !== 0x40) throw new GribError(`GRIB2: scanning mode ${g.scan} is not supported`);
  const wrap = (x) => ((x % 360) + 360) % 360;
  let x = (wrap(lon) - wrap(g.lo1)) / g.di;
  if (x < -1e-9) x += 360 / g.di;
  const y = g.scan === 0 ? (g.la1 - lat) / g.dj : (lat - g.la1) / g.dj;
  if (x < -1e-6 || y < -1e-6 || x > g.ni - 1 + 1e-6 || y > g.nj - 1 + 1e-6) throw new GribError(`GRIB2: ${lat}, ${lon} is outside the grid`);
  const i0 = Math.min(Math.max(0, Math.floor(x)), Math.max(0, g.ni - 2)), j0 = Math.min(Math.max(0, Math.floor(y)), Math.max(0, g.nj - 2));
  const i1 = Math.min(i0 + 1, g.ni - 1), j1 = Math.min(j0 + 1, g.nj - 1);
  const fx = g.ni > 1 ? Math.min(1, Math.max(0, x - i0)) : 0, fy = g.nj > 1 ? Math.min(1, Math.max(0, y - j0)) : 0;
  const v = (i, j) => field.values[j * g.ni + i];
  return (v(i0, j0) * (1 - fx) + v(i1, j0) * fx) * (1 - fy) + (v(i0, j1) * (1 - fx) + v(i1, j1) * fx) * fy;
}

export { GribError };
