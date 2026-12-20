// Luminaires: what an artificial light IS, photometrically. Every street light, parking-lot light, wall pack, porch
// lantern and apron flood of the world is one entry of a catalogue below: its luminous flux (lm, what leaves the
// fixture), its spectrum (-> the colour a camera with a D65 white balance records), and its luminous intensity
// distribution (cd per direction: an analytic stand-in for an IES LM-63 file of that optic class). lamps.js draws
// them (the WGSL of the distributions is generated here); roads.js, buildings.js, parking.js and the airport place them.
//
// COLOUR. A spectral power distribution (SPD) per light source, integrated against the CIE 1931 2-degree colour
// matching functions (the analytic multi-lobe fit of Wyman, Sloan & Shirley 2013, "Simple analytic approximations
// to the CIE XYZ color matching functions", JCGT 2(2), eq. 2; within the 1931 tables to about 1 % of their peak) to
// XYZ, then to linear Rec. 709 / sRGB primaries (IEC 61966-2-1, D65 white), clipped to the gamut (a sodium lamp's
// orange lies just outside it: the clip loses under 3 % of its luminance, MEASURED below by `colourOf`) and
// normalised to unit luminance (Y = 1). The SPDs:
//   blackbody(T)  Planck's law: incandescent (2700-2850 K), halogen (3000 K).
//   hps           high-pressure sodium: the self-reversed, pressure-broadened Na D line (the emission either side of a
//                 dip at 589 nm), with the 568.8, 498.3 and 466.5 nm Na lines and a weak continuum. Fitted to the
//                 published chromaticity of standard 250-400 W HPS lamps, x 0.52 y 0.41, CCT about 2,000-2,100 K; the fit
//                 gives x 0.512 y 0.412, 2,090 K (APPROXIMATION: line weights fitted to the chromaticity, not to a
//                 measured SPD line by line; the blue lines stand in for the real lamp's weak blue-green continuum)
//                 (e.g. de Groot & van Vliet 1986, "The high-pressure sodium lamp", Philips Technical Library, ch. 6;
//                 Elvidge et al. 2010, "Spectral identification of lighting type...", Sensors 10, fig. 3).
//   led(T)        a phosphor-converted white LED: an InGaN blue peak (450 nm, 20 nm FWHM) under a broad phosphor band;
//                 the phosphor's peak moves red for warm whites, and the blue share is SOLVED so the chromaticity lies
//                 on the Planckian locus at T (McCamy 1992 CCT). The shape follows measured pc-LED spectra (Elvidge
//                 et al. 2010; DOE CALiPER reports); APPROXIMATION: one Gaussian for the phosphor (real ones are two).
//   mh            metal halide (4,000 K class, older lots): a 4,000 K continuum with the Tl (535 nm), Na (589) and
//                 Hg (436, 546) lines; slightly green of the locus as the lamps are. APPROXIMATION of the shape.
//   fluor(T)      tri-phosphor fluorescent (offices): the 436/546/611 nm lines over a small continuum (CIE F11 shape).
//
// DISTRIBUTION. Roadway and area optics are classified by where their light lands (IES RP-8-18 and ANSI/IES TM-15-20:
// lateral Types II-V by how far the half-maximum isocandela trace reaches across the road in mounting heights MH,
// vertical short/medium/long by where the maximum candela lands along it; BUG ratings for backlight, uplight and
// glare). A roadway optic is DESIGNED for an even illuminance on the road, so the analytic model specifies the
// footprint and derives the intensity from it: in the luminaire's frame (u along the road, v across it towards the
// street side, both in MH, i.e. the tangents of the direction's two angles from nadir),
//     E(u, v) MH^2 / I0 = exp(-(u / a)^2 - (v / b)^2),   b = bs on the street side, bh on the house side,
//     I(direction) = I0 exp(-(u / a)^2 - (v / b)^2) / cos^3(gamma)          (gamma from nadir; E = I cos^3 / MH^2)
// so the flux on the ground is exactly I0 pi a (bs + bh) / 2 (dOmega = cos^3 gamma du dv). On top: a GLARE band (the
// lens seen from the side, 55-90 degrees from nadir, BUG "G") and, for drop lenses and wall packs, UPLIGHT (BUG "U").
// Their flux is integrated numerically (fluxOf) and I0 is solved so the whole sphere carries the luminaire's lumens.
// a, bs, bh, glare and uplight per class are CHOSEN to land in the class's bins; `check()` measures where the
// half-maximum trace and the maximum candela actually fall (node world/luminaires.js prints it).

const RAD = Math.PI / 180;

// ---- colour ----
const g = (l, m, s1, s2) => { const t = (l - m) / (l < m ? s1 : s2); return Math.exp(-0.5 * t * t); };
/** CIE 1931 2-degree CMFs, Wyman, Sloan & Shirley 2013 eq. 2. */
export const cmf = (l) => [
  1.056 * g(l, 599.8, 37.9, 31.0) + 0.362 * g(l, 442.0, 16.0, 26.7) - 0.065 * g(l, 501.1, 20.4, 26.2),
  0.821 * g(l, 568.8, 46.9, 40.5) + 0.286 * g(l, 530.9, 16.3, 31.1),
  1.217 * g(l, 437.0, 11.8, 36.0) + 0.681 * g(l, 459.0, 26.0, 13.8),
];
const gauss = (l, m, s) => Math.exp(-0.5 * ((l - m) / s) ** 2);
export const SPD = {
  blackbody: (T) => (l) => { const x = l * 1e-9; return 1 / (x ** 5 * (Math.exp(0.014388 / (x * T)) - 1)); },
  hps: () => (l) => 1.0 * gauss(l, 580, 6) + 0.9 * gauss(l, 597, 8) + 0.3 * gauss(l, 615, 12) + 0.35 * gauss(l, 568.8, 1.8)
    + 0.5 * gauss(l, 498.3, 2.0) + 0.6 * gauss(l, 466.5, 2.2) + 0.1 * gauss(l, 515, 3) + 0.05 * gauss(l, 545, 45),
  led: (T) => { const [wb, wr] = solveLed(T); return (l) => wb * gauss(l, 450, 9) + gauss(l, 545, 38) + wr * gauss(l, 615, 32); },
  mh: () => { const bb = SPD.blackbody(4200); const k = 1 / bb(560); return (l) => 0.55 * k * bb(l) + 0.9 * gauss(l, 535, 2) + 0.5 * gauss(l, 589, 2.5) + 0.35 * gauss(l, 546, 1.5) + 0.3 * gauss(l, 436, 1.5) + 0.15 * gauss(l, 671, 2); },
  fluor: (T = 4000) => { const k = Math.min(1, Math.max(0, (T - 3000) / 3500)); return (l) => (0.55 + 0.6 * k) * gauss(l, 436, 2) + 1.0 * gauss(l, 546, 2.5) + (1.1 - 0.35 * k) * gauss(l, 611, 3) + (0.08 + 0.1 * k) * gauss(l, 490, 25) + 0.1 * gauss(l, 590, 25); },
};
function xyzOf(f) { const s = [0, 0, 0]; for (let l = 380; l <= 780; l += 1) { const c = cmf(l), p = f(l); s[0] += c[0] * p; s[1] += c[1] * p; s[2] += c[2] * p; } return s; }
/** McCamy 1992: CCT from CIE xy. */
export const cctOf = (x, y) => { const n = (x - 0.3320) / (0.1858 - y); return 449 * n ** 3 + 3525 * n ** 2 + 6823.3 * n + 5520.33; };
/** The blue and red weights (green 1) that put a pc-LED on the Planckian locus at T: two linear equations in XYZ. */
function solveLed(T) {
  const P = xyzOf(SPD.blackbody(T)), ps = P[0] + P[1] + P[2], xt = P[0] / ps, yt = P[1] / ps;
  const B = xyzOf((l) => gauss(l, 450, 9)), G = xyzOf((l) => gauss(l, 545, 38)), R = xyzOf((l) => gauss(l, 615, 32));
  const row = (X, t, i) => X[i] - t * (X[0] + X[1] + X[2]);
  const a11 = row(B, xt, 0), a12 = row(R, xt, 0), c1 = -row(G, xt, 0), a21 = row(B, yt, 1), a22 = row(R, yt, 1), c2 = -row(G, yt, 1);
  const det = a11 * a22 - a12 * a21;
  return [(c1 * a22 - a12 * c2) / det, (a11 * c2 - c1 * a21) / det];
}
/** { rgb: linear Rec. 709 at unit luminance, xy, cct, clipLoss } of an SPD. */
export function colourOf(f) {
  const [X, Y, Z] = xyzOf(f), s = X + Y + Z;
  const r = 3.2406 * X - 1.5372 * Y - 0.4986 * Z, gg = -0.9689 * X + 1.8758 * Y + 0.0415 * Z, b = 0.0557 * X - 0.2040 * Y + 1.0570 * Z;
  const c = [Math.max(r, 0), Math.max(gg, 0), Math.max(b, 0)], L = 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  return { rgb: c.map((v) => v / L), xy: [X / s, Y / s], cct: cctOf(X / s, Y / s), clipLoss: 1 - L / Y };
}
const memo = new Map();
const col = (key, make) => { if (!memo.has(key)) memo.set(key, colourOf(make())); return memo.get(key); };
export const SOURCES = {
  hps: () => col("hps", () => SPD.hps()),
  led: (T) => col("led" + T, () => SPD.led(T)),
  mh: () => col("mh", () => SPD.mh()),
  bb: (T) => col("bb" + T, () => SPD.blackbody(T)),
  fluor: (T) => col("fl" + T, () => SPD.fluor(T)),
};

// ---- distributions ----
// Optic classes; kind in lamps.js = 4 + index. a: longitudinal footprint scale, bs / bh: street / house side (MH);
// glare: the 55-90 degree band's intensity as a share of the footprint's maximum candela; up: the share of the
// fixture's flux sent above the horizontal (drop lens, wall pack); front: 1 = nothing behind the mounting wall.
// round: 1 = a circular footprint of radius scale a (Type V).
export const OPTICS = [
  { name: "cobra LED type II medium, full cutoff", a: 2.1, bs: 1.25, bh: 0.55, glare: 0.025, up: 0, front: 0, round: 0 },
  { name: "cobra LED type III medium, full cutoff", a: 2.0, bs: 1.55, bh: 0.6, glare: 0.025, up: 0, front: 0, round: 0 },
  { name: "cobra HPS type III medium, drop lens (semi-cutoff)", a: 2.0, bs: 1.5, bh: 0.8, glare: 0.12, up: 0.025, front: 0, round: 0 },
  { name: "area LED type V square, full cutoff", a: 1.7, bs: 1.7, bh: 1.7, glare: 0.02, up: 0, front: 0, round: 1 },
  { name: "area LED type IV forward throw, full cutoff", a: 1.7, bs: 2.4, bh: 0.3, glare: 0.03, up: 0, front: 0, round: 0 },
  { name: "wall pack, non-cutoff (glass refractor)", a: 1.4, bs: 1.6, bh: 0.01, glare: 0.45, up: 0.08, front: 1, round: 0 },
  { name: "porch lantern, frosted, on a wall", a: 0, bs: 0, bh: 0, glare: 0, up: 0.3, front: 1, round: 2 },
  { name: "apron flood (high mast), type V wide, cutoff", a: 2.6, bs: 2.6, bh: 2.6, glare: 0.04, up: 0, front: 0, round: 1 },
];
export const KIND0 = 4;

/** Unnormalised shape S(d) of optic o for d = [along, across, up] (unit, luminaire frame; across + = street side). */
function footprint(o, t1, t2) { if (o.round === 1) return Math.exp(-(t1 * t1 + t2 * t2) / (o.a * o.a)); const b = t2 > 0 ? o.bs : o.bh; return Math.exp(-((t1 / o.a) ** 2) - (t2 / b) ** 2); }
const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
export function shape(o, d, fmax = o.fmax ?? 1) {
  const [x, z, y] = d;   // along, across, up
  if (o.round === 2) return (z > -0.15 ? 1 : 0) * (0.55 + 0.45 * Math.max(0, -y)) + o.up * Math.max(0, y);
  if (o.front && z < -0.05) return 0;
  const gam = Math.acos(Math.max(-1, Math.min(1, -y))) / RAD;
  let s = 0;
  if (y < -1e-4) { const c = -y; s = footprint(o, x / c, z / c) / (c * c * c); }
  s += fmax * o.glare * smooth(55, 75, gam) * (1 - smooth(88 + (o.up > 0 ? 6 : 0), 92 + (o.up > 0 ? 18 : 0), gam));
  if (o.up > 0) s += fmax * o.up * 2.5 * smooth(85, 95, gam) * (1 - smooth(100, 150, gam));
  return s;
}
// Numerical sphere integral of a shape, and the footprint's maximum.
function sphere(f, n = 120) {
  let s = 0;
  for (let i = 0; i < n; i++) { const th = (i + 0.5) / n * Math.PI, st = Math.sin(th), ct = Math.cos(th), dth = Math.PI / n;
    for (let j = 0; j < 2 * n; j++) { const ph = (j + 0.5) / (2 * n) * 2 * Math.PI; s += f([st * Math.cos(ph), st * Math.sin(ph), -ct]) * st * dth * (Math.PI / n); } }
  return s;
}
for (const o of OPTICS) {
  let m = 0;
  // The maximum lies on the axis of the larger scale (exp(-t^2 / s^2) (1 + t^2)^1.5 grows with s): two 1-D searches.
  if (o.round !== 2) for (let i = 0; i <= 2000; i++) { const t = i / 200; m = Math.max(m, footprint(o, t, 0) * (1 + t * t) ** 1.5, footprint(o, 0, t) * (1 + t * t) ** 1.5); }
  o.fmax = o.round === 2 ? 1 : m;
  o.flux = sphere((d) => shape(o, d));   // lm per cd of I0
  o.smax = o.round === 2 ? 1 : o.fmax * Math.max(1, 1 + o.glare);
}

/**
 * A luminaire: { optic (index into OPTICS), lm (flux leaving the fixture), rgb, cd (I0: the scale of the shape that
 * makes the sphere carry lm), mh (m) }. `src` is a SOURCES colour.
 */
export function luminaire(optic, lm, src, mh = 8) { const o = OPTICS[optic]; return { kind: KIND0 + optic, optic, lm, rgb: src.rgb, cct: src.cct, cd: lm / o.flux, mh }; }

/** The catalogue: lumens are the luminaire's delivered flux (manufacturers' LM-79 figures for the class). */
export const CATALOGUE = {
  // Residential cobra heads: 100 W HPS (9,500 lamp lm, ~70 % out of a drop-lens head) and its usual LED replacement
  // (35-45 W, 4,000-5,000 lm, 3,000 K: the NYPA LED street-light programme's choice for most of the county's towns).
  resLED: () => luminaire(0, 4300, SOURCES.led(3000), 7.9),
  resLED4k: () => luminaire(0, 4600, SOURCES.led(4000), 7.9),
  resHPS: () => luminaire(2, 6600, SOURCES.hps(), 7.9),
  // Arterials: 250 W HPS (28,000 lamp lm, ~19,000 out) against 100-130 W LED (11,000-14,000 lm).
  artLED: () => luminaire(1, 12500, SOURCES.led(3000), 9.5),
  artLED4k: () => luminaire(1, 13000, SOURCES.led(4000), 9.5),
  artHPS: () => luminaire(2, 19000, SOURCES.hps(), 9.5),
  // Freeway (interchange) lighting: 400 W HPS on 12-14 m davit poles (50,000 lamp lm, ~35,000 out).
  fwyHPS: () => luminaire(2, 35000, SOURCES.hps(), 13),
  fwyLED: () => luminaire(1, 24000, SOURCES.led(4000), 13),
  fwyLED4k: () => luminaire(1, 24000, SOURCES.led(4000), 13),
  // Parking lots: LED shoeboxes, 150-300 W (18,000-36,000 lm) on 7-9 m poles, 4,000 K; older 400 W metal halide.
  lotLED: () => luminaire(3, 22000, SOURCES.led(4000), 8.5),
  lotEdge: () => luminaire(4, 16000, SOURCES.led(4000), 8.5),
  lotMH: () => luminaire(3, 24000, SOURCES.mh(), 8.5),
  // Wall packs on commercial walls: 70-150 W HPS / MH glass refractors (5,000-10,000 lm) and LED (3,000-6,000).
  wallHPS: () => luminaire(5, 6500, SOURCES.hps(), 4.5),
  wallLED: () => luminaire(5, 4000, SOURCES.led(5000), 4.5),
  // A porch lantern: a 60 W-equivalent bulb (800 lm) behind frosted glass (~75 % out).
  porch: () => luminaire(6, 600, SOURCES.bb(2700), 2.1),
  porchLED: () => luminaire(6, 600, SOURCES.led(3000), 2.1),
  // Apron high-mast floods: four to six 1,000 W MH / 600 W LED heads at 20-30 m (~80,000-150,000 lm a mast).
  apron: () => luminaire(7, 110000, SOURCES.led(4000), 24),
};

/** WGSL: the optic table and the shape (same function as `shape` above). */
export function opticsWGSL() {
  const v4 = (a) => `vec4f(${a.map((x) => x.toFixed(5)).join(", ")})`;
  return `
const OPT_N = ${OPTICS.length};
const OPT_A = array<vec4f, ${OPTICS.length}>(${OPTICS.map((o) => v4([o.a, o.bs, o.bh, o.glare])).join(", ")});
const OPT_B = array<vec4f, ${OPTICS.length}>(${OPTICS.map((o) => v4([o.up, o.front, o.round, o.fmax])).join(", ")});
const OPT_SMAX = array<f32, ${OPTICS.length}>(${OPTICS.map((o) => o.smax.toFixed(4)).join(", ")});
/** Share of I0 sent along d (unit, from the lamp) by optic k; across: the horizontal unit vector to the street side. */
fn opticShare(k: i32, d: vec3f, across: vec3f) -> f32 {
  var A = OPT_A; var B = OPT_B;
  let a = A[k]; let b = B[k];
  let along = normalize(cross(vec3f(0.0, 1.0, 0.0), across));
  let x = dot(d, along); let z = dot(d, across); let y = d.y;
  if (b.z > 1.5) { return select(0.0, 1.0, z > -0.15) * (0.55 + 0.45 * max(0.0, -y)) + b.x * max(0.0, y); }
  if (b.y > 0.5 && z < -0.05) { return 0.0; }
  let gam = degrees(acos(clamp(-y, -1.0, 1.0)));
  var s = 0.0;
  if (y < -1e-4) {
    let c = -y; let t1 = x / c; let t2 = z / c;
    var e = 0.0;
    if (b.z > 0.5) { e = exp(-(t1 * t1 + t2 * t2) / (a.x * a.x)); }
    else { let bb = select(a.z, a.y, t2 > 0.0); e = exp(-(t1 * t1) / (a.x * a.x) - (t2 * t2) / (bb * bb)); }
    s = e / (c * c * c);
  }
  let up = b.x > 0.0;
  s += b.w * a.w * smoothstep(55.0, 75.0, gam) * (1.0 - smoothstep(select(88.0, 94.0, up), select(92.0, 110.0, up), gam));
  if (up) { s += b.w * b.x * 2.5 * smoothstep(85.0, 95.0, gam) * (1.0 - smoothstep(100.0, 150.0, gam)); }
  return s;
}
`;
}

/** Where each class's light actually lands (for the notes): max candela angle along the road, half-max trace across. */
export function check() {
  return OPTICS.map((o, k) => {
    if (o.round === 2) return { k, name: o.name, flux: +o.flux.toFixed(3) };
    let best = 0, bu = 0;
    for (let i = 0; i < 400; i++) { const u = i / 40, c = 1 / Math.hypot(1, u), s = shape(o, [u * c, 0, -c]); if (s > best) { best = s; bu = u; } }
    let im = 0; for (let i = 0; i < 400; i++) for (let j = 0; j < 200; j++) { const u = i / 40, v = j / 40, c = 1 / Math.hypot(1, u, v); im = Math.max(im, shape(o, [u * c, v * c, -c])); }
    let reach = 0; for (let j = 0; j < 400; j++) for (let i = 0; i < 400; i++) { const v = j / 40, u = i / 40, c = 1 / Math.hypot(1, u, v); if (shape(o, [u * c, v * c, -c]) >= im / 2) reach = Math.max(reach, v); }
    const groundShare = Math.PI * o.a * (o.round === 1 ? o.a : (o.bs + o.bh) / 2) / o.flux;
    return { k, name: o.name, maxCdAlongMH: +bu.toFixed(2), maxCdGammaDeg: +(Math.atan(bu) / RAD).toFixed(1), halfMaxAcrossMH: +reach.toFixed(2), fluxPerI0: +o.flux.toFixed(3), groundShare: +groundShare.toFixed(3) };
  });
}

if (typeof process !== "undefined" && process.argv?.[1]?.endsWith("luminaires.js")) {
  for (const [k, f] of Object.entries({ hps: SOURCES.hps(), led2700: SOURCES.led(2700), led3000: SOURCES.led(3000), led4000: SOURCES.led(4000), led5000: SOURCES.led(5000), mh: SOURCES.mh(), bb2700: SOURCES.bb(2700), fluor4000: SOURCES.fluor(4000) }))
    console.log(k.padEnd(10), "xy", f.xy.map((v) => v.toFixed(4)).join(" "), "CCT", Math.round(f.cct), "rgb", f.rgb.map((v) => v.toFixed(3)).join(" "), "gamut clip", (f.clipLoss * 100).toFixed(1) + "% of Y");
  for (const r of check()) console.log(JSON.stringify(r));
  for (const [k, f] of Object.entries(CATALOGUE)) { const L = f(); console.log(k.padEnd(9), L.lm, "lm", "I0", L.cd.toFixed(0), "cd", "E(nadir)", (L.cd / L.mh ** 2).toFixed(1), "lx at MH", L.mh); }
}
