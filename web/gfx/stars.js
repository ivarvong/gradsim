// The stars: the Yale Bright Star Catalogue (bake/night.py) turned to the sky over the airport at the sim's date.
// Pure (no WebGL); layers/sky.js draws them as point sources with the eye's point-spread function (gfx/glare.js).
//
// Sources:
//   [M98]  J. Meeus, Astronomical Algorithms, 2nd ed. (1998): eq. 12.4, Greenwich mean sidereal time; eq. 21.2-21.4,
//          rigorous precession from J2000.0 (zeta, z, theta); eq. 13.5-13.6 equatorial to horizontal.
//   [S90]  B. Schaefer (1990), "Telescopic limiting magnitudes", PASP 102: a star of magnitude m gives
//          10^(-0.4 (m + 14.18)) lux outside the atmosphere.
//   [B12]  F. J. Ballesteros (2012), "New insights into black bodies", EPL 97 34008: effective temperature from B-V,
//          T = 4600 (1 / (0.92 (B-V) + 1.7) + 1 / (0.92 (B-V) + 0.62)).
//   [WSS13] C. Wyman, P.-P. Sloan and P. Shirley (2013), "Simple analytic approximations to the CIE XYZ colour matching
//          functions", JCGT 2(2): the multi-lobe fit, integrated here against Planck's law for each star's colour.
//   [SRGB] IEC 61966-2-1: XYZ to linear sRGB.
// Left out, and why: nutation (under 20"), aberration (20"), proper motion (bake/night.py) and refraction (0.5 degrees
// at the horizon, where the stars are dimmed out by the air's transmittance anyway). Venus and Jupiter are drawn
// separately (gfx/planets.js) from the same DE440 blocks, in the Sun and Moon's frame rather than this one.

const RAD = Math.PI / 180;

export function parseStars(buffer) {
  const bytes = new Uint8Array(buffer), dv = new DataView(buffer);
  if (new TextDecoder().decode(bytes.subarray(0, 8)) !== "SIMSTAR1") throw new Error("not a star catalogue");
  const n = dv.getUint32(8, true), at = dv.getUint32(12, true);
  if (buffer.byteLength !== at + 6 * n) throw new Error("star catalogue has the wrong length");
  const ra = new Float64Array(n), dec = new Float64Array(n), v = new Float32Array(n), bv = new Float32Array(n);
  for (let k = 0; k < n; k++) {
    const o = at + 6 * k;
    ra[k] = dv.getUint16(o, true) / 65536 * 360; dec[k] = dv.getInt16(o + 2, true) / 32767 * 90;
    v[k] = bytes[o + 4] * 0.03 - 1.5; bv[k] = dv.getInt8(o + 5) * 0.02;
  }
  return { count: n, ra, dec, v, bv };
}

/** Julian day of a JavaScript Date (UT; the 69 s between UT and TT moves stars by under 0.3'). */
export const julianDay = (date) => date.getTime() / 86400000 + 2440587.5;

/** Greenwich mean sidereal time in degrees [M98] eq. 12.4. */
export function gmst(jd) {
  const T = (jd - 2451545.0) / 36525;
  const g = 280.46061837 + 360.98564736629 * (jd - 2451545.0) + 0.000387933 * T * T - T * T * T / 38710000;
  return ((g % 360) + 360) % 360;
}

/** Precession of J2000.0 equatorial coordinates (degrees) to the equinox of `jd` [M98] eq. 21.2-21.4. */
export function precess(raDeg, decDeg, jd) {
  const t = (jd - 2451545.0) / 36525, as = RAD / 3600;
  const zeta = (2306.2181 * t + 0.30188 * t * t + 0.017998 * t ** 3) * as;
  const z = (2306.2181 * t + 1.09468 * t * t + 0.018203 * t ** 3) * as;
  const theta = (2004.3109 * t - 0.42665 * t * t - 0.041833 * t ** 3) * as;
  const a = raDeg * RAD, d = decDeg * RAD;
  const A = Math.cos(d) * Math.sin(a + zeta);
  const B = Math.cos(theta) * Math.cos(d) * Math.cos(a + zeta) - Math.sin(theta) * Math.sin(d);
  const C = Math.sin(theta) * Math.cos(d) * Math.cos(a + zeta) + Math.cos(theta) * Math.sin(d);
  return [((Math.atan2(A, B) + z) / RAD + 360) % 360, Math.asin(Math.max(-1, Math.min(1, C))) / RAD];
}

/**
 * The 3 x 3 matrix (column-major, for GLSL) that takes a J2000 equatorial unit vector (x to the equinox, z to the
 * pole) to scene axes (x east, y up, z south) at latitude and east longitude (degrees) at `jd`: precession [M98] 21,
 * then the hour angle from the local sidereal time and the latitude [M98] 13.
 */
export function equatorialToScene(jd, lat, lon) {
  // Precession as a rotation: Rz(-z) Ry(theta) Rz(-zeta) on J2000 vectors [M98] 21.
  const t = (jd - 2451545.0) / 36525, as = RAD / 3600;
  const zeta = (2306.2181 * t + 0.30188 * t * t + 0.017998 * t ** 3) * as;
  const z = (2306.2181 * t + 1.09468 * t * t + 0.018203 * t ** 3) * as;
  const th = (2004.3109 * t - 0.42665 * t * t - 0.041833 * t ** 3) * as;
  const Rz = (a) => [[Math.cos(a), -Math.sin(a), 0], [Math.sin(a), Math.cos(a), 0], [0, 0, 1]];
  const Ry = (a) => [[Math.cos(a), 0, -Math.sin(a)], [0, 1, 0], [Math.sin(a), 0, Math.cos(a)]];
  const mul = (A, B) => A.map((row) => [0, 1, 2].map((j) => row[0] * B[0][j] + row[1] * B[1][j] + row[2] * B[2][j]));
  const P = mul(Rz(z), mul(Ry(th), Rz(zeta)));
  // Equator of date to horizon: hour angle H = LST - RA; local frame: east, north, up.
  const lst = (gmst(jd) + lon) * RAD, phi = lat * RAD;
  // A vector (x, y, z) of date (x to the equinox): its hour-angle frame is Rz(-lst) of it (x to the meridian, y to the west... ).
  const H = Rz(-lst);
  // In the hour-angle frame (x: meridian at the equator, y: east of it... with y = -sin H west), up = cos(phi) x + sin(phi) z,
  // north = -sin(phi) x + cos(phi) z, east = y.
  const toLocal = [[0, 1, 0], [-Math.sin(phi), 0, Math.cos(phi)], [Math.cos(phi), 0, Math.sin(phi)]];   // rows: east, north, up
  const M = mul(toLocal, mul(H, P));
  // Scene: x east, y up, z south.
  const S = [M[0], M[2], M[1].map((x) => -x)];
  return new Float32Array([S[0][0], S[1][0], S[2][0], S[0][1], S[1][1], S[2][1], S[0][2], S[1][2], S[2][2]]);
}
/** Altitude and azimuth (degrees, azimuth from north through east) of a J2000 position, through equatorialToScene. */
export function horizontal(raDeg, decDeg, jd, lat, lon) {
  const m = equatorialToScene(jd, lat, lon), a = raDeg * RAD, d = decDeg * RAD;
  const v = [Math.cos(d) * Math.cos(a), Math.cos(d) * Math.sin(a), Math.sin(d)];
  const s = [0, 1, 2].map((i) => m[i] * v[0] + m[3 + i] * v[1] + m[6 + i] * v[2]);
  return { altitude: Math.asin(s[1]) / RAD, azimuth: (Math.atan2(s[0], -s[2]) / RAD + 360) % 360 };
}

/** Illuminance (lux) outside the atmosphere of a star of visual magnitude m [S90]. */
export const starIlluminance = (m) => Math.pow(10, -0.4 * (m + 14.18));

/** Effective temperature (K) from B-V [B12]. */
export const temperature = (bv) => 4600 * (1 / (0.92 * bv + 1.7) + 1 / (0.92 * bv + 0.62));
const lobe = (x, mu, s1, s2) => { const t = (x - mu) / (x < mu ? s1 : s2); return Math.exp(-0.5 * t * t); };
/** Linear sRGB of a black body at T kelvin, scaled to unit luminance [WSS13] [SRGB]. */
export function blackbodyRgb(T) {
  let X = 0, Y = 0, Z = 0;
  for (let l = 380; l <= 780; l += 5) {
    const m = l * 1e-9, B = 1 / (m ** 5 * (Math.exp(1.4388e-2 / (m * T)) - 1));
    X += B * (1.056 * lobe(l, 599.8, 37.9, 31.0) + 0.362 * lobe(l, 442.0, 16.0, 26.7) - 0.065 * lobe(l, 501.1, 20.4, 26.2));
    Y += B * (0.821 * lobe(l, 568.8, 46.9, 40.5) + 0.286 * lobe(l, 530.9, 16.3, 31.1));
    Z += B * (1.217 * lobe(l, 437.0, 11.8, 36.0) + 0.681 * lobe(l, 459.0, 26.0, 13.8));
  }
  const rgb = [3.2406 * X - 1.5372 * Y - 0.4986 * Z, -0.9689 * X + 1.8758 * Y + 0.0415 * Z, 0.0557 * X - 0.2040 * Y + 1.0570 * Z].map((c) => Math.max(c, 0));
  const lum = 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
  return rgb.map((c) => c / lum);
}

/**
 * Vertex data for the catalogue: per star a J2000 unit vector, its illuminance outside the atmosphere (lux) and its
 * colour at unit luminance: 7 floats.
 */
export function starVertices(stars) {
  const out = new Float32Array(stars.count * 7);
  for (let k = 0; k < stars.count; k++) {
    const a = stars.ra[k] * RAD, d = stars.dec[k] * RAD;
    out.set([Math.cos(d) * Math.cos(a), Math.cos(d) * Math.sin(a), Math.sin(d), starIlluminance(stars.v[k]), ...blackbodyRgb(temperature(stars.bv[k]))], 7 * k);
  }
  return out;
}
