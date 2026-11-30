// @ephem/core browser entry, vendored unmodified from github.com/ivarvong/ephem at af31284b53f9a471ceda8ffa8bb68bd712ce2fdf.
// MIT License, Copyright (c) 2026 Ivar Vong. See ephem-LICENSE.txt. Regenerate with bake/vendor_ephem.sh; do not edit.

// ephem/packages/core/src/block.ts
var DE440 = {
  file: "linux_p1550p2650.440",
  url: "https://ssd.jpl.nasa.gov/ftp/eph/planets/Linux/de440/linux_p1550p2650.440",
  sizeBytes: 102272352,
  sha256: "29915576d0a6555766b99485ac3056ee415e86df4fce282611c31afb329ad062",
  numde: 440,
  jdStart: 22871845e-1,
  jdEnd: 26889765e-1,
  blockDays: 32,
  ncoeff: 1018,
  recBytes: 1018 * 8,
  // 8144
  nBlocks: 12556,
  au: 1495978707e-1,
  emrat: 81.30056822149722,
  // ipt: [coeffOffset (1-based doubles within record), ncoef per component, n sub-intervals]
  ipt: [
    [3, 14, 4],
    // 0 Mercury
    [171, 10, 2],
    // 1 Venus
    [231, 13, 2],
    // 2 EMB
    [309, 11, 1],
    // 3 Mars
    [342, 8, 1],
    // 4 Jupiter
    [366, 7, 1],
    // 5 Saturn
    [387, 6, 1],
    // 6 Uranus
    [405, 6, 1],
    // 7 Neptune
    [423, 6, 1],
    // 8 Pluto
    [441, 13, 8],
    // 9 Moon (geocentric)
    [753, 11, 2],
    // 10 Sun
    [819, 10, 4],
    // 11 Nutations (Δψ, Δε) — 2 components
    [899, 10, 4]
    // 12 Librations — 3 components
  ]
};
var Body = {
  Mercury: 0,
  Venus: 1,
  EMB: 2,
  Mars: 3,
  Jupiter: 4,
  Saturn: 5,
  Uranus: 6,
  Neptune: 7,
  Pluto: 8,
  Moon: 9,
  Sun: 10,
  Nutations: 11,
  Librations: 12
};
var ncomp = (b) => b === 11 ? 2 : 3;
var blockIndex = (jdTdb) => Math.min(DE440.nBlocks - 1, Math.floor((jdTdb - DE440.jdStart) / DE440.blockDays));
var coeffs = /* @__PURE__ */ new WeakMap();
var T = Array.from({ length: 16 }, () => 0);
var dT = Array.from({ length: 16 }, () => 0);
var sp = 0;
var sv = 0;
var series = (f, o, n, withVel) => {
  let p = 0, v = 0;
  if (withVel)
    for (let k = 0; k < n; k++) {
      const a = f[o + k];
      p += a * T[k];
      v += a * dT[k];
    }
  else for (let k = 0; k < n; k++) p += f[o + k] * T[k];
  sp = p;
  sv = v;
};
var evalBlock = (block, body, jdTdb, withVel = true) => {
  if (block.byteLength !== DE440.recBytes)
    throw new RangeError(`block is ${block.byteLength} B, expected ${DE440.recBytes}`);
  let f = coeffs.get(block);
  if (!f) {
    f = Array.from(new Float64Array(block));
    coeffs.set(block, f);
  }
  const jd0 = f[0], jd1 = f[1];
  if (jdTdb < jd0 || jdTdb > jd1) throw new RangeError(`jd ${jdTdb} outside block [${jd0}, ${jd1}]`);
  const ipt = DE440.ipt[body], off1 = ipt[0], n = ipt[1], nsub = ipt[2];
  const nc = ncomp(body);
  const subDays = (jd1 - jd0) / nsub;
  const sub2 = Math.min(nsub - 1, Math.floor((jdTdb - jd0) / subDays));
  const t0 = jd0 + sub2 * subDays;
  const tc = 2 * (jdTdb - t0) / subDays - 1;
  const base = off1 - 1 + sub2 * n * nc;
  T[0] = 1;
  dT[0] = 0;
  if (n > 1) {
    T[1] = tc;
    dT[1] = 1;
  }
  for (let k = 2; k < n; k++) T[k] = 2 * tc * T[k - 1] - T[k - 2];
  if (withVel) for (let k = 2; k < n; k++) dT[k] = 2 * T[k - 1] + 2 * tc * dT[k - 1] - dT[k - 2];
  const velScale = 2 / subDays;
  series(f, base, n, withVel);
  const x = sp, vx = sv * velScale;
  series(f, base + n, n, withVel);
  const y = sp, vy = sv * velScale;
  let z = 0, vz = 0;
  if (nc === 3) {
    series(f, base + 2 * n, n, withVel);
    z = sp;
    vz = sv * velScale;
  }
  return { pos: [x, y, z], vel: [vx, vy, vz] };
};

// ephem/packages/core/src/linalg.ts
var add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
var sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
var scale = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
var dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
var norm = (a) => Math.hypot(a[0], a[1], a[2]);
var cross = (a, b) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0]
];
var mxv = (m, v) => [
  m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
  m[3] * v[0] + m[4] * v[1] + m[5] * v[2],
  m[6] * v[0] + m[7] * v[1] + m[8] * v[2]
];
var mtxv = (m, v) => [
  // transpose(m) · v
  m[0] * v[0] + m[3] * v[1] + m[6] * v[2],
  m[1] * v[0] + m[4] * v[1] + m[7] * v[2],
  m[2] * v[0] + m[5] * v[1] + m[8] * v[2]
];
var mxm = (a, b) => {
  const r = (i, j) => a[i * 3] * b[j] + a[i * 3 + 1] * b[3 + j] + a[i * 3 + 2] * b[6 + j];
  return [r(0, 0), r(0, 1), r(0, 2), r(1, 0), r(1, 1), r(1, 2), r(2, 0), r(2, 1), r(2, 2)];
};
var rotX = (t) => {
  const c = Math.cos(t), s = Math.sin(t);
  return [1, 0, 0, 0, c, -s, 0, s, c];
};
var rotZ = (t) => {
  const c = Math.cos(t), s = Math.sin(t);
  return [c, -s, 0, s, c, 0, 0, 0, 1];
};
var DEG = Math.PI / 180;
var ASEC = Math.PI / 648e3;
var TAU = 2 * Math.PI;
var wrap360 = (d) => (d % 360 + 360) % 360;

// ephem/packages/core/src/ephemeris.ts
var AU_KM = DE440.au;
var C_KM_PER_DAY = 299792.458 * 86400;
var at = (src, body, jdTdb, withVel = true) => evalBlock(src(blockIndex(jdTdb)), body, jdTdb, withVel);
var earthFrom = (emb, moon) => {
  const k = 1 / (1 + DE440.emrat);
  return { pos: sub(emb.pos, scale(moon.pos, k)), vel: sub(emb.vel, scale(moon.vel, k)) };
};
var earthSsb = (src, jdTdb) => earthFrom(at(src, Body.EMB, jdTdb), at(src, Body.Moon, jdTdb));
var sunSsb = (src, jdTdb, withVel = true) => at(src, Body.Sun, jdTdb, withVel);
var moonSsb = (src, jdTdb, withVel = true) => {
  const m = at(src, Body.Moon, jdTdb, withVel), e = earthFrom(at(src, Body.EMB, jdTdb, withVel), m);
  return { pos: add(e.pos, m.pos), vel: add(e.vel, m.vel) };
};
var nutation = (src, jdTdb) => {
  const n = at(src, Body.Nutations, jdTdb, false);
  return [n.pos[0], n.pos[1]];
};
var bodySsb = (src, body, jdTdb) => (body === "sun" ? sunSsb(src, jdTdb, false) : moonSsb(src, jdTdb, false)).pos;

// ephem/packages/core/src/time.ts
var J2000 = 2451545;
var UNIX_EPOCH_JD = 24405875e-1;
var LEAPS = [
  ["1972-01-01", 10],
  ["1972-07-01", 11],
  ["1973-01-01", 12],
  ["1974-01-01", 13],
  ["1975-01-01", 14],
  ["1976-01-01", 15],
  ["1977-01-01", 16],
  ["1978-01-01", 17],
  ["1979-01-01", 18],
  ["1980-01-01", 19],
  ["1981-07-01", 20],
  ["1982-07-01", 21],
  ["1983-07-01", 22],
  ["1985-07-01", 23],
  ["1988-01-01", 24],
  ["1990-01-01", 25],
  ["1991-01-01", 26],
  ["1992-07-01", 27],
  ["1993-07-01", 28],
  ["1994-07-01", 29],
  ["1996-01-01", 30],
  ["1997-07-01", 31],
  ["1999-01-01", 32],
  ["2006-01-01", 33],
  ["2009-01-01", 34],
  ["2012-07-01", 35],
  ["2015-07-01", 36],
  ["2017-01-01", 37]
].map(([d, s]) => [Date.parse(`${d}T00:00:00Z`), s]);
var SUPPORTED = {
  fromMs: Date.parse("1972-01-01T00:00:00Z"),
  toMs: Date.parse("2150-01-01T00:00:00Z")
};
var taiMinusUtc = (utcMs) => {
  for (let i = LEAPS.length - 1; i >= 0; i--) if (utcMs >= LEAPS[i][0]) return LEAPS[i][1];
  return 10;
};
var tdbMinusTt = (jdTt) => {
  const t = (jdTt - J2000) / 36525;
  return 1657e-6 * Math.sin(628.3076 * t + 6.2401) + 22e-6 * Math.sin(575.3385 * t + 4.297) + 14e-6 * Math.sin(1256.6152 * t + 6.1969) + 5e-6 * Math.sin(606.9777 * t + 4.0212) + 5e-6 * Math.sin(52.9691 * t + 0.4444) + 2e-6 * Math.sin(21.3299 * t + 5.5431) + 1e-5 * t * Math.sin(628.3076 * t + 4.249);
};
var instant = (utcMs, dut1 = 0) => {
  const jdUtc = utcMs / 864e5 + UNIX_EPOCH_JD;
  const ttMinusUtc = taiMinusUtc(utcMs) + 32.184;
  const jdTT = jdUtc + ttMinusUtc / 86400;
  return {
    utcMs,
    jdUtc,
    jdTT,
    jdTDB: jdTT + tdbMinusTt(jdTT) / 86400,
    jdUT1: jdUtc + dut1 / 86400,
    dut1,
    deltaT: ttMinusUtc - dut1
  };
};
var isoMs = (utcMs) => new Date(Math.round(utcMs)).toISOString();

// ephem/packages/core/src/frames.ts
var BIAS = (() => {
  const xi0 = -0.016617 * ASEC, eta0 = -68192e-7 * ASEC, da0 = -0.0146 * ASEC;
  const yx = -da0, zx = xi0, xy = da0, zy = eta0, xz = -xi0, yz = -eta0;
  return [
    1 - 0.5 * (yx * yx + zx * zx),
    xy,
    xz,
    yx,
    1 - 0.5 * (yx * yx + zy * zy),
    yz,
    zx,
    zy,
    1 - 0.5 * (zy * zy + zx * zx)
  ];
})();
var meanObliquity = (jdTdb) => {
  const t = (jdTdb - J2000) / 36525;
  return (((((-434e-10 * t - 576e-9) * t + 20034e-7) * t - 1831e-7) * t - 46.836769) * t + 84381.406) * ASEC;
};
var precession = (jdTdb) => {
  const t = (jdTdb - J2000) / 36525;
  const eps0 = 84381.406;
  const psia = ((((-951e-10 * t + 132851e-9) * t - 114045e-8) * t - 1.0790069) * t + 5038.481507) * t;
  const omegaa = ((((3337e-10 * t - 467e-9) * t - 772503e-8) * t + 0.0512623) * t - 0.025754) * t + eps0;
  const chia = ((((-56e-9 * t + 170663e-9) * t - 121197e-8) * t - 2.3814292) * t + 10.556403) * t;
  const sa = Math.sin(eps0 * ASEC), ca = Math.cos(eps0 * ASEC);
  const sb = Math.sin(-psia * ASEC), cb = Math.cos(-psia * ASEC);
  const sc = Math.sin(-omegaa * ASEC), cc = Math.cos(-omegaa * ASEC);
  const sd = Math.sin(chia * ASEC), cd = Math.cos(chia * ASEC);
  return [
    cd * cb - sb * sd * cc,
    cd * sb * ca + sd * cc * cb * ca - sa * sd * sc,
    cd * sb * sa + sd * cc * cb * sa + ca * sd * sc,
    -sd * cb - sb * cd * cc,
    -sd * sb * ca + cd * cc * cb * ca - sa * cd * sc,
    -sd * sb * sa + cd * cc * cb * sa + ca * cd * sc,
    sb * sc,
    -sc * cb * ca - sa * cc,
    -sc * cb * sa + cc * ca
  ];
};
var nutationMatrix = (epsMean, dpsi, deps) => {
  const epsTrue = epsMean + deps;
  const cobm = Math.cos(epsMean), sobm = Math.sin(epsMean), cobt = Math.cos(epsTrue), sobt = Math.sin(epsTrue);
  const cpsi = Math.cos(dpsi), spsi = Math.sin(dpsi);
  return [
    cpsi,
    -spsi * cobm,
    -spsi * sobm,
    spsi * cobt,
    cpsi * cobm * cobt + sobm * sobt,
    cpsi * sobm * cobt - cobm * sobt,
    spsi * sobt,
    cpsi * cobm * sobt - sobm * cobt,
    cpsi * sobm * sobt + cobm * cobt
  ];
};
var earthRotationAngle = (jdUt1) => {
  const th = 0.779057273264 + 0.00273781191135448 * (jdUt1 - J2000);
  return ((th % 1 + jdUt1 % 1) % 1 + 1) % 1;
};
var gmst = (t) => {
  const c = (t.jdTDB - J2000) / 36525;
  const st = 0.014506 + ((((-368e-10 * c - 29956e-9) * c - 44e-8) * c + 1.3915817) * c + 4612.156534) * c;
  return ((earthRotationAngle(t.jdUT1) * TAU + st * ASEC) % TAU + TAU) % TAU;
};
var eqeqComplementary = (jdTt) => {
  const t = (jdTt - J2000) / 36525;
  const om = (450160.398036 + (-482890.5431 + (7.4722 + (7702e-6 - 5939e-8 * t) * t) * t) * t) * ASEC + -5 * t % 1 * TAU;
  return (264096e-8 * Math.sin(om) + 6352e-8 * Math.sin(2 * om)) * ASEC;
};
var earthOrientation = (t, dpsi, deps) => {
  const epsMean = meanObliquity(t.jdTDB);
  const M = mxm(nutationMatrix(epsMean, dpsi, deps), mxm(precession(t.jdTDB), BIAS));
  const gast = ((gmst(t) + dpsi * Math.cos(epsMean) + eqeqComplementary(t.jdTT)) % TAU + TAU) % TAU;
  return { M, C: mxm(rotZ(-gast), M), gast, epsMean, epsTrue: epsMean + deps, dpsi };
};
var eclipticMatrix = (eo) => mxm(rotX(-eo.epsTrue), eo.M);

// ephem/packages/core/src/observe.ts
var WGS84 = { a: 6378.137, f: 1 / 298.257223563 };
var E2 = WGS84.f * (2 - WGS84.f);
var ANGVEL = 7292115e-11;
var itrsOf = (g) => {
  const la = g.lat * DEG, lo = g.lon * DEG, h = g.height / 1e3;
  const N = WGS84.a / Math.sqrt(1 - E2 * Math.sin(la) ** 2);
  return [
    (N + h) * Math.cos(la) * Math.cos(lo),
    (N + h) * Math.cos(la) * Math.sin(lo),
    (N * (1 - E2) + h) * Math.sin(la)
  ];
};
var enuOf = (g) => {
  const la = g.lat * DEG, lo = g.lon * DEG;
  return {
    up: [Math.cos(la) * Math.cos(lo), Math.cos(la) * Math.sin(lo), Math.sin(la)],
    north: [-Math.sin(la) * Math.cos(lo), -Math.sin(la) * Math.sin(lo), Math.cos(la)],
    east: [-Math.sin(lo), Math.cos(lo), 0]
  };
};
var epochAt = (src, t) => {
  const [dpsi, deps] = nutation(src, t.jdTDB);
  return { eo: earthOrientation(t, dpsi, deps), earth: earthSsb(src, t.jdTDB) };
};
var frameAt = (src, t, geo, ep = epochAt(src, t)) => {
  const { eo, earth } = ep;
  const r = itrsOf(geo);
  const vItrs = [-ANGVEL * r[1] * 86400, ANGVEL * r[0] * 86400, 0];
  const obsGcrs = mtxv(eo.C, r), vGcrs = mtxv(eo.C, vItrs);
  return { t, eo, geo, obsGcrs, obsSsb: add(earth.pos, obsGcrs), obsVelSsb: add(earth.vel, vGcrs) };
};
var geocentricFrame = (src, t) => {
  const [dpsi, deps] = nutation(src, t.jdTDB);
  const eo = earthOrientation(t, dpsi, deps);
  const earth = earthSsb(src, t.jdTDB);
  return { t, eo, geo: { lat: 0, lon: 0, height: 0 }, obsGcrs: [0, 0, 0], obsSsb: earth.pos, obsVelSsb: earth.vel };
};
var astrometric = (src, f, body, lt0 = 0) => {
  let lt = lt0, v = [0, 0, 0];
  for (let i = 0; i < 10; i++) {
    v = sub(bodySsb(src, body, f.t.jdTDB - lt), f.obsSsb);
    const lt2 = norm(v) / C_KM_PER_DAY;
    if (Math.abs(lt2 - lt) < 1e-12) {
      lt = lt2;
      break;
    }
    lt = lt2;
  }
  return { v, lt };
};
var aberrate = (v, vel, lt) => {
  const c = C_KM_PER_DAY;
  const p1mag = lt * c, vemag = norm(vel), beta = vemag / c;
  const cosd = dot(v, vel) / (p1mag * vemag + 1e-300);
  const gammai = Math.sqrt(1 - beta * beta), p = beta * cosd;
  const q = (1 + p / (1 + gammai)) * lt;
  return scale(add(scale(v, gammai), scale(vel, q)), 1 / (1 + p));
};
var apparent = (src, f, body, lt0 = 0) => {
  const { v, lt } = astrometric(src, f, body, lt0);
  const a = aberrate(v, f.obsVelSsb, lt);
  return { v: a, distanceKm: norm(a), lt };
};
var topocentric = (f, v) => {
  const { up, north, east } = enuOf(f.geo);
  const vItrs = mxv(f.eo.C, v), r = norm(v);
  const u = dot(vItrs, up) / r, n = dot(vItrs, north) / r, e = dot(vItrs, east) / r;
  const tod = mxv(f.eo.M, v);
  const ra = Math.atan2(tod[1], tod[0]), dec = Math.asin(tod[2] / norm(tod));
  const ha = ((f.eo.gast + f.geo.lon * DEG - ra) % (2 * Math.PI) + 3 * Math.PI) % (2 * Math.PI) - Math.PI;
  return {
    azimuth: wrap360(Math.atan2(e, n) / DEG),
    altitude: Math.asin(u) / DEG,
    rightAscension: wrap360(ra / DEG) / 15,
    declination: dec / DEG,
    hourAngle: ha / DEG / 15
  };
};
var GAST_RATE = TAU * (1 + 0.00273781191135448) + 4612.156534 / 36525 * ASEC;
var topocentricRates = (src, f, body, ap) => {
  const c = C_KM_PER_DAY, v = ap.v, r = norm(v);
  const Vb = (body === "sun" ? sunSsb : moonSsb)(src, f.t.jdTDB - ap.lt).vel, Vo = f.obsVelSsb;
  const rel = sub(Vb, Vo);
  const rdot = dot(v, rel) / r;
  const Wg = mtxv(f.eo.C, [0, 0, ANGVEL * 86400]);
  const A = cross(Wg, cross(Wg, f.obsGcrs));
  const adot = scale(
    add(sub(rel, scale(Vb, rdot / c)), add(scale(Vo, rdot / c), scale(A, ap.lt))),
    1 / (1 + dot(v, Vo) / (r * c))
  );
  const w = mxv(f.eo.C, v), wd = sub(mxv(f.eo.C, adot), cross([0, 0, GAST_RATE], w));
  const { up, north, east } = enuOf(f.geo);
  const u = dot(w, up), n = dot(w, north), e = dot(w, east), du = dot(wd, up), dn = dot(wd, north), de = dot(wd, east);
  const h2 = n * n + e * e, k = 1 / DEG / 1440;
  return {
    altitudeRate: (du * h2 - u * (n * dn + e * de)) / ((h2 + u * u) * Math.sqrt(h2)) * k,
    azimuthRate: (n * de - e * dn) / h2 * k
  };
};
var ecliptic = (f, v) => {
  const e = mxv(eclipticMatrix(f.eo), v);
  return { lon: wrap360(Math.atan2(e[1], e[0]) / DEG), lat: Math.asin(e[2] / norm(e)) / DEG };
};
var SUN_SD_1AU_DEG = 959.63 / 3600;
var MOON_RADIUS_KM = 1737.4;
var angularRadius = (body, distanceKm) => body === "sun" ? SUN_SD_1AU_DEG / (distanceKm / AU_KM) : Math.asin(MOON_RADIUS_KM / distanceKm) / DEG;

// ephem/packages/core/src/aim.ts
var LIT_CENTROID_K = 4 / (3 * Math.PI);
var unit = (v) => scale(v, 1 / norm(v));
var skyBasis = (m, up) => {
  const v = sub(up, scale(m, dot(up, m))), n = norm(v);
  if (n < 1e-12) return null;
  const vert = scale(v, 1 / n);
  return { vert, right: cross(m, vert) };
};
var litGeometry = (moon, sun, up, radiusDeg) => {
  const m = unit(moon), sm = sub(sun, moon);
  const cosI = dot(unit(sm), scale(m, -1)), phaseAngle = Math.acos(Math.max(-1, Math.min(1, cosI))) / DEG;
  const d = sub(sm, scale(m, dot(sm, m))), b = skyBasis(m, up);
  const angleFromVertical = b && norm(d) > 0 ? wrap360(Math.atan2(dot(d, b.right), dot(d, b.vert)) / DEG) : null;
  return {
    phaseAngle,
    // topocentric, degrees
    illuminatedFraction: (1 + cosI) / 2,
    // topocentric
    brightLimbAngleFromVertical: angleFromVertical,
    // degrees clockwise from the local vertical as the observer sees it
    centroidOffset: LIT_CENTROID_K * (1 - cosI) * radiusDeg,
    // degrees from the disc centre towards the bright limb
    direction: norm(d) > 0 ? unit(d) : null
    // unit vector on the sky plane towards the bright limb
  };
};

// ephem/packages/core/src/horizon.ts
var T_DEFAULT = 10;
var P_DEFAULT = 1010;
var REFRACTION_FLOOR = Math.sqrt(7.31) - 4.4;
var REFRACTION_CEIL = 89.9;
var cotB = (a) => 1 / Math.tan((a + 7.31 / (a + 4.4)) * DEG);
var COT0 = cotB(0);
var refraction = (a, T2, P) => a > REFRACTION_CEIL || a < REFRACTION_FLOOR ? 0 : 34 / 60 * (P / 1010) * (283 / (273 + T2)) * (cotB(a) / COT0);
var fixedPoint = (h, T2, P) => {
  let a = Math.max(h, REFRACTION_FLOOR);
  for (let i = 0; i < 100; i++) {
    const next = h + refraction(a, T2, P);
    if (Math.abs(next - a) < 1e-9) return next;
    a = next;
  }
  return a;
};
var apparentAltitudeOf = (h, T2, P, lowest) => {
  const floor = Math.max(lowest, REFRACTION_FLOOR);
  if (h < floor - refraction(floor, T2, P)) return null;
  const a = fixedPoint(h, T2, P);
  return a < floor ? null : a;
};
var limbSign = (l) => l === "upper" ? 1 : l === "lower" ? -1 : 0;

// ephem/packages/core/src/position.ts
var PHASE_NAMES = [
  "new",
  "waxing crescent",
  "first quarter",
  "waxing gibbous",
  "full",
  "waning gibbous",
  "last quarter",
  "waning crescent"
];
var bodyPosition = (src, f, g, body, T2, P, horizon) => {
  const a = apparent(src, f, body);
  const tp = topocentric(f, a.v);
  const ec = ecliptic(g, apparent(src, g, body).v);
  const rates = topocentricRates(src, f, body, a);
  return {
    azimuth: tp.azimuth,
    altitude: tp.altitude,
    apparentAltitude: apparentAltitudeOf(tp.altitude, T2, P, horizon),
    ...rates,
    rightAscension: tp.rightAscension,
    declination: tp.declination,
    distanceKm: a.distanceKm,
    angularRadius: angularRadius(body, a.distanceKm),
    eclipticLongitude: ec.lon,
    eclipticLatitude: ec.lat
  };
};
var moonPhase = (src, t) => {
  const g = geocentricFrame(src, t);
  const u = astrometric(src, g, "moon").v;
  const v = sub(add(earthSsb(src, t.jdTDB).pos, u), bodySsb(src, "sun", t.jdTDB));
  const phaseAngle = Math.acos(Math.max(-1, Math.min(1, dot(u, v) / (norm(u) * norm(v))))) / DEG;
  const m = apparent(src, g, "moon").v, s = apparent(src, g, "sun").v;
  const elongation = wrap360(ecliptic(g, m).lon - ecliptic(g, s).lon);
  const ms = topoRaDec(g, m), ss = topoRaDec(g, s);
  const chi = Math.atan2(
    Math.cos(ss.d) * Math.sin(ss.a - ms.a),
    Math.sin(ss.d) * Math.cos(ms.d) - Math.cos(ss.d) * Math.sin(ms.d) * Math.cos(ss.a - ms.a)
  );
  return {
    phaseAngle,
    illuminatedFraction: 0.5 * (1 + Math.cos(phaseAngle * DEG)),
    elongation,
    brightLimbAngle: wrap360(chi / DEG),
    name: PHASE_NAMES[Math.floor(wrap360(elongation + 22.5) / 45) % 8]
  };
};
var topoRaDec = (f, v) => {
  const tp = topocentric(f, v);
  return { a: tp.rightAscension * 15 * DEG, d: tp.declination * DEG };
};
var brightLimbFromVertical = (src, f) => {
  const m = apparent(src, f, "moon"), s = apparent(src, f, "sun");
  return litGeometry(mxv(f.eo.C, m.v), mxv(f.eo.C, s.v), enuOf(f.geo).up, angularRadius("moon", m.distanceKm)).brightLimbAngleFromVertical;
};
var position = (src, input) => {
  const t = instant(input.utcMs, input.dut1 ?? 0);
  const T2 = input.temperature ?? 10, P = input.pressure ?? 1010, H = input.horizon ?? 0;
  const f = frameAt(src, t, input.geo), g = geocentricFrame(src, t);
  return {
    time: { utc: isoMs(t.utcMs), jdTT: t.jdTT, jdUT1: t.jdUT1, dut1: t.dut1, deltaT: t.deltaT },
    observer: { lat: input.geo.lat, lon: input.geo.lon, height: input.geo.height },
    sun: bodyPosition(src, f, g, "sun", T2, P, H),
    moon: {
      ...bodyPosition(src, f, g, "moon", T2, P, H),
      phase: moonPhase(src, t),
      brightLimbAngleFromVertical: brightLimbFromVertical(src, f)
    }
  };
};

// ephem/packages/core/src/track.ts
var TRACK_MAX_SPAN_MS = 8 * 864e5;
var track = (src, q) => {
  const count = Math.round((q.endMs - q.startMs) / q.stepMs) + 1;
  const out = {
    sun: { azimuth: [], altitude: [], apparentAltitude: [] },
    moon: { azimuth: [], altitude: [], apparentAltitude: [] }
  };
  for (let i = 0; i < count; i++) {
    const f = frameAt(src, instant(q.startMs + i * q.stepMs, q.dut1 ?? 0), q.geo);
    for (const body of ["sun", "moon"]) {
      const tp = topocentric(f, apparent(src, f, body).v), b = out[body];
      b.azimuth.push(tp.azimuth);
      b.altitude.push(tp.altitude);
      b.apparentAltitude.push(apparentAltitudeOf(tp.altitude, q.temperature, q.pressure, q.horizon));
    }
  }
  return { count, ...out };
};

// ephem/packages/core/src/day.ts
var SAMPLE_MS = 3e5;
var TRANSIT_SAMPLE_MS = 12e5;
var TOL_MS = 0.1;
var fmtCache = /* @__PURE__ */ new Map();
var fmt = (tz) => {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit"
    });
    fmtCache.set(tz, f);
  }
  return f;
};
var offsetAt = (ms, tz) => {
  const p = Object.fromEntries(
    fmt(tz).formatToParts(new Date(ms)).map((x) => [x.type, x.value])
  );
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - Math.floor(ms / 1e3) * 1e3;
};
var localMidnight = (date, tz) => {
  const [y, m, d] = date.split("-").map(Number);
  const wall = Date.UTC(y, m - 1, d);
  let guess = wall - offsetAt(wall, tz);
  for (let i = 0; i < 3; i++) guess = wall - offsetAt(guess, tz);
  while (new Date(guess + offsetAt(guess, tz)).toISOString().slice(0, 10) < date) guess += 6e4;
  return guess;
};
var nextDate = (date) => {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
};
var solve = (f, a, b, fa, fb, tol) => {
  let side = 0, w = b - a, k = 0;
  while (b - a > tol) {
    let c = a + (b - a) * (fa / (fa - fb));
    if (++k === 3) {
      if (b - a > w / 2) c = (a + b) / 2;
      w = b - a;
      k = 0;
    }
    if (!(c > a && c < b)) c = (a + b) / 2;
    const fc = f(c);
    if (fc === 0) return c;
    if (fc > 0 === fa > 0) {
      a = c;
      fa = fc;
      if (side === 1) fb /= 2;
      side = 1;
    } else {
      b = c;
      fb = fc;
      if (side === -1) fa /= 2;
      side = -1;
    }
  }
  return (a + b) / 2;
};
var crossings = (f, t0, t1, step) => {
  const xs = [];
  for (let x = t0; x < t1; x += step) xs.push(x);
  xs.push(t1);
  const v = xs.map(f), out = [];
  for (let i = 0; i + 1 < xs.length; i++) {
    const a = xs[i], b = xs[i + 1], fa = v[i], fb = v[i + 1];
    if (fa > 0 !== fb > 0) {
      out.push({ ms: solve(f, a, b, fa, fb, TOL_MS), rising: fa < fb });
      continue;
    }
    if (i + 2 >= xs.length) continue;
    const fm = fb, fn = v[i + 2], c = xs[i + 2];
    if (Math.abs(fm) < Math.abs(fa) && Math.abs(fm) < Math.abs(fn) && fm > 0 === fa > 0 && fn > 0 === fa > 0) {
      const sgn = fa > 0 ? 1 : -1;
      const ext = goldenMin((x) => sgn * f(x), a, c);
      const fe = f(ext);
      if (fe > 0 !== fa > 0) {
        out.push({ ms: solve(f, a, ext, fa, fe, TOL_MS), rising: fa < 0 });
        out.push({ ms: solve(f, ext, c, fe, fn, TOL_MS), rising: fa > 0 });
      }
    }
  }
  return out.toSorted((p, q) => p.ms - q.ms);
};
var goldenMin = (g, a, b) => {
  const r = (Math.sqrt(5) - 1) / 2;
  let c = b - r * (b - a), d = a + r * (b - a), gc = g(c), gd = g(d);
  while (b - a > TOL_MS) {
    if (gc < gd) {
      b = d;
      d = c;
      gd = gc;
      c = b - r * (b - a);
      gc = g(c);
    } else {
      a = c;
      c = d;
      gc = gd;
      d = a + r * (b - a);
      gd = g(d);
    }
  }
  return (a + b) / 2;
};
var looker = (src, geo, dut1) => {
  const memo = {
    sun: /* @__PURE__ */ new Map(),
    moon: /* @__PURE__ */ new Map()
  };
  const epochs = /* @__PURE__ */ new Map(), lt = { sun: 0, moon: 0 };
  return (body, ms) => {
    let l = memo[body].get(ms);
    if (!l) {
      const t = instant(ms, dut1);
      let ep = epochs.get(ms);
      if (!ep) {
        ep = epochAt(src, t);
        epochs.set(ms, ep);
      }
      const f = frameAt(src, t, geo, ep), a = apparent(src, f, body, lt[body]);
      lt[body] = a.lt;
      l = { tp: topocentric(f, a.v), dist: a.distanceKm };
      memo[body].set(ms, l);
    }
    return l;
  };
};
var limbPoint = (alt, az, s, r) => {
  const x = alt + s * r;
  return x > 90 ? { alt: 180 - x, az: wrap360(az + 180) } : x < -90 ? { alt: -180 - x, az: wrap360(az + 180) } : { alt: x, az };
};
var riseSetFn = (look, body, horizon, limb, T2, P) => {
  const s = limbSign(limb);
  if (typeof horizon === "number") {
    const off = refraction(horizon, T2, P) - horizon;
    return (ms) => {
      const l = look(body, ms);
      return limbPoint(l.tp.altitude, l.tp.azimuth, s, angularRadius(body, l.dist)).alt + off;
    };
  }
  return (ms) => {
    const l = look(body, ms), p = limbPoint(l.tp.altitude, l.tp.azimuth, s, angularRadius(body, l.dist)), H = profileAt(horizon, p.az);
    return p.alt + (refraction(H, T2, P) - H);
  };
};
var day = (src, input) => {
  const dut1 = input.dut1 ?? 0;
  const t0 = localMidnight(input.date, input.tz), t1 = localMidnight(nextDate(input.date), input.tz);
  const T2 = input.temperature ?? T_DEFAULT, P = input.pressure ?? P_DEFAULT, limb = input.limb ?? "upper", horizon = input.horizon ?? 0;
  const look = looker(src, input.geo, dut1);
  const ev = [];
  for (const body of ["sun", "moon"]) {
    for (const c of crossings(riseSetFn(look, body, horizon, limb, T2, P), t0, t1, SAMPLE_MS))
      ev.push({ ms: c.ms, body, kind: c.rising ? "rise" : "set" });
    for (const c of crossings((ms) => Math.sin(look(body, ms).tp.hourAngle * 15 * DEG), t0, t1, TRANSIT_SAMPLE_MS))
      if (c.rising) ev.push({ ms: c.ms, body, kind: "transit" });
  }
  const sunAlt = (ms) => look("sun", ms).tp.altitude;
  const RULES = [
    [-6, ["civilDawn", "blueHourStart"], ["civilDusk", "blueHourEnd"]],
    [-12, ["nauticalDawn"], ["nauticalDusk"]],
    [-18, ["astronomicalDawn"], ["astronomicalDusk"]],
    [-4, ["blueHourEnd", "goldenHourStart"], ["goldenHourEnd", "blueHourStart"]],
    [6, ["goldenHourEnd"], ["goldenHourStart"]]
  ];
  for (const [thr, dawn, dusk] of RULES)
    for (const c of crossings((ms) => sunAlt(ms) - thr, t0, t1, SAMPLE_MS))
      for (const kind of c.rising ? dawn : dusk) ev.push({ ms: c.ms, body: "sun", kind });
  ev.sort((a, b) => a.ms - b.ms || a.body.localeCompare(b.body) || a.kind.localeCompare(b.kind));
  return {
    date: input.date,
    tz: input.tz,
    start: isoMs(t0),
    end: isoMs(t1),
    observer: { lat: input.geo.lat, lon: input.geo.lon, height: input.geo.height },
    events: ev.map((e) => ({ time: isoMs(e.ms), body: e.body, kind: e.kind }))
  };
};
var MAX_CROSSING_WINDOW_MS = 31 * 864e5;
var profileAt = (p, azimuth) => {
  const n = p.az.length;
  if (n === 1) return p.el[0];
  const a = (azimuth % 360 + 360) % 360;
  let i = 0;
  while (i < n && p.az[i] <= a) i++;
  const j0 = (i - 1 + n) % n, j1 = i % n;
  const a0 = p.az[j0], a1 = p.az[j1];
  const span = ((a1 - a0) % 360 + 360) % 360 || 360, d = ((a - a0) % 360 + 360) % 360;
  return p.el[j0] + (p.el[j1] - p.el[j0]) * (d / span);
};
export {
  DE440,
  blockIndex,
  day,
  instant,
  position,
  track
};
