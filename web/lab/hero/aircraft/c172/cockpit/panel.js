// The Cessna 172P's instrument panel, modelled: the sheet with its cut-outs, the shock-mounted flight group, every
// instrument as a unit (bezel, recessed printed face, cover glass, and its pointers, cards and drums as separate moving
// parts at their own depth), the radio stack, switches, breakers, controls on the panel's face, placards, post lights,
// and the magnetic compass. Artwork (what is printed) is art.js; positions are panel-layout.js (the existing panel's).
//
// MOVING PARTS and their inputs (geom/pose.js paths into the flight state; `instruments` is web/instruments.js
// readPanel().readings as data/flight.js createFlight().state() carries it; `panel` is panelInputs(state) below, which
// the renderer must assign to state.panel each frame: the values that need logic rather than a table):
//   needleAsi            instruments.airspeed (kt)        table of web/panel.js asiAngle
//   needleVsi            instruments.vsi (ft/min)         table of vsiAngle
//   needleTach           instruments.rpm                  tachAngle (linear)
//   altHand100/1000/10k  instruments.altitude (ft)        one turn per 1,000 / 10,000 / 100,000 ft
//   altKollsman          instruments.setting (in. Hg)     KOLLSMAN_DIAL.degPerIn per inch about 29.92
//   aiBall               instruments.pitch (deg), then instruments.bank (deg);  aiRing: instruments.bank
//   tcPlane              instruments.turnRate (deg/s)     tcTilt;   tcBall: instruments.ball (deg) c172-faces.js ballTravel
//   dgCard               instruments.heading (deg)
//   cdiObs, cdiNeedle, cdiGs, cdiFlag    instruments.nav.obs (deg), .needle, .glideslope (fractions of full scale),
//                        .glideslopeValid (0 parks the glideslope bar out of sight), panel.navFlag (0 OFF, 1 TO, 2 FROM, 3 blank)
//   compassCard          instruments.compass (deg)
//   needleFuelL/R, needleOilT/P   panel.fuelL, fuelR, oilT, oilP (fractions of scale: c172-faces.js fuelFraction, ...)
//   needleAmm, needleSuction      panel.amm, panel.suction (radians clockwise from 12)
//   clockH/M/S           panel.clockH, clockM, clockS (radians)
//   flapLever            controls.flaps (0..1);   flapPointer: panel.flapPointer (0..1 of 30 degrees)
//   ignitionKey          panel.ignition (radians clockwise; BOTH by default)
//   swMasterAlt, swMasterBat, swPitot, swNav, swStrobe, swBeacon, swTaxi, swLanding, swAvionics   panel.sw.<name> (0 | 1)
import { IN, DEG, clamp, linspace, roundRect, circle, sdRoundRect, toFrame, dirFrame, cross, sub, unit as unit3 } from "../../geom/kernel.js";
import { fromPage } from "../lines.js";
import { onPanel, panelTopWL } from "../../../../../aircraft/c172-cabin.js";
import { PANEL, COMPASS, glareWL, at as atPage } from "../../../../../aircraft/c172-geometry.js";
import { asiAngle, vsiAngle, tachAngle, tcTilt } from "../../../../../panel.js";
import { AI_PITCH, CDI_FULL, navFlag, fuelFraction, oilTFraction, oilPFraction, ammAngle, suctionAngle, suctionEstimate } from "../../../../../aircraft/c172-faces.js";
import { ALL_INSTRUMENTS, instrument, R3, FLIGHT_PLATE, RADIO_BL, RADIO_HALF, RADIOS, SWITCHES, BREAKER_ROWS, BLANK, IGNITION, PRIMER, DIMMER, FLAP, CABIN_KNOBS, ALT_STATIC,
  JACKS, SOCKET, MAP_DOOR, HOUR_METER, ANNUNCIATOR, ELT, knobMount, POST_LIGHTS, PLATES, ATLAS, cellUV, FACE_MARGIN, KOLLSMAN_DIAL, TWIN, AI, CDI_FLAG, YOKE, KNOBS } from "./panel-layout.js";
import { radioWindows, radioFurniture, drawArt } from "./art.js";
import { EYE_STATION } from "../../../../../aircraft/c172-geometry.js";
import { FIT } from "../../../fit.js";

export const MATERIALS = [
  { name: "panelPaint", baseColor: [0.150, 0.147, 0.141], metallic: 0, roughness: 0.62, coat: 0, kind: "plain", grain: "wrinkle" },
  { name: "panelPlate", baseColor: [0.146, 0.144, 0.140], metallic: 0, roughness: 0.55, coat: 0, kind: "plain", grain: "wrinkle" },
  { name: "bezelBlack", baseColor: [0.021, 0.021, 0.022], metallic: 0, roughness: 0.58, coat: 0, kind: "plain", f0cut: 0.2 },   // satin moulded plastic (r05: 0.42 glinted gold in every bezel)
  // The barrel's wall between the glass and the face: flat black paint (r04: at 0.42 it caught the low sun at grazing
  // incidence as a gold ring in every instrument).
  { name: "barrelMatte", baseColor: [0.012, 0.012, 0.013], metallic: 0, roughness: 0.9, coat: 0, kind: "plain", f0cut: 0.15 },
  { name: "radioBlack", baseColor: [0.034, 0.034, 0.036], metallic: 0, roughness: 0.5, coat: 0, kind: "plain", grain: "pebble" },
  { name: "knobBlack", baseColor: [0.026, 0.026, 0.028], metallic: 0, roughness: 0.36, coat: 0, kind: "plain" },
  { name: "knobGrey", baseColor: [0.16, 0.16, 0.165], metallic: 0, roughness: 0.45, coat: 0, kind: "plain" },
  { name: "buttonGrey", baseColor: [0.085, 0.085, 0.09], metallic: 0, roughness: 0.5, coat: 0, kind: "plain" },
  { name: "needleWhite", panelLit: true, baseColor: [0.84, 0.83, 0.76], metallic: 0, roughness: 0.55, coat: 0, kind: "plain" },
  { name: "needleCream", panelLit: true, baseColor: [0.78, 0.72, 0.57], metallic: 0, roughness: 0.6, coat: 0, kind: "plain" },   // the same paint thirty summers on
  { name: "needleDull", panelLit: true, baseColor: [0.66, 0.66, 0.62], metallic: 0, roughness: 0.6, coat: 0, kind: "plain" },
  { name: "bezelWorn", baseColor: [0.040, 0.039, 0.038], metallic: 0, roughness: 0.5, coat: 0, kind: "plain" },   // the black rubbed off its edge
  { name: "buttonWorn", baseColor: [0.135, 0.13, 0.12], metallic: 0, roughness: 0.38, coat: 0, kind: "plain" },
  // Plated heads forty years on. Not as metals: what a cabin mirrors in a head 5 pixels wide is dark, and photographs show them paler than the sheet.
  { name: "screwDull", baseColor: [0.235, 0.228, 0.212], metallic: 0, roughness: 0.42, coat: 0, kind: "plain" },
  { name: "screwZinc", baseColor: [0.40, 0.39, 0.36], metallic: 0, roughness: 0.34, coat: 0, kind: "plain" },
  { name: "panelBare", baseColor: [0.36, 0.355, 0.335], metallic: 0, roughness: 0.40, coat: 0, kind: "plain" },     // the sheet's aluminium where paint has gone
  { name: "panelDirt", baseColor: [0.040, 0.036, 0.030], metallic: 0, roughness: 0.85, coat: 0, kind: "plain" },
  { name: "tapeRed", baseColor: [0.36, 0.035, 0.030], metallic: 0, roughness: 0.38, coat: 0, kind: "plain" },
  { name: "keyIvory", baseColor: [0.42, 0.41, 0.36], metallic: 0, roughness: 0.45, coat: 0, kind: "plain" },
  { name: "compassCase", baseColor: [0.024, 0.024, 0.026], metallic: 0, roughness: 0.6, coat: 0, kind: "trim", sort: 2 },
  { name: "needleOrange", panelLit: true, baseColor: [0.85, 0.30, 0.03], metallic: 0, roughness: 0.5, coat: 0, kind: "plain" },
  { name: "needleRed", panelLit: true, baseColor: [0.62, 0.03, 0.02], metallic: 0, roughness: 0.5, coat: 0, kind: "plain" },
  { name: "needleYellow", panelLit: true, baseColor: [0.80, 0.62, 0.05], metallic: 0, roughness: 0.5, coat: 0, kind: "plain" },
  { name: "rockerWhite", baseColor: [0.70, 0.69, 0.64], metallic: 0, roughness: 0.42, coat: 0, kind: "plain" },
  { name: "rockerRed", baseColor: [0.55, 0.03, 0.025], metallic: 0, roughness: 0.42, coat: 0, kind: "plain" },
  { name: "fluidCream", baseColor: [0.74, 0.72, 0.56], metallic: 0, roughness: 0.12, coat: 0, kind: "plain" },
  { name: "annunciatorRed", baseColor: [0.30, 0.02, 0.015], metallic: 0, roughness: 0.2, coat: 0, kind: "plain" },
  // Art (cockpit atlas by vertex uv; art.js). baseColor is only what a renderer without the atlas shows.
  { name: "artFace", baseColor: [0.035, 0.035, 0.038], metallic: 0, roughness: 0.6, coat: 0, kind: "art" },         // matt printed dials and cards
  { name: "artPlate", baseColor: [0.03, 0.03, 0.032], metallic: 0, roughness: 0.46, coat: 0, kind: "art" },          // satin plastic overlays, radio faces
  { name: "artCard", baseColor: [0.55, 0.53, 0.45], metallic: 0, roughness: 0.7, coat: 0, kind: "art" },             // paper
  { name: "artPaper", baseColor: [0.45, 0.43, 0.36], metallic: 0, roughness: 0.6, coat: 0, kind: "art", sort: 2 },          // loose paper, stickers, tape
  { name: "artHorizon", baseColor: [0.2, 0.3, 0.5], metallic: 0, roughness: 0.5, coat: 0, kind: "art" },
  { name: "artLit", baseColor: [0.35, 0.10, 0.02], metallic: 0, roughness: 0.3, coat: 0, kind: "art", emissive: 2600 },   // the radios' gas-discharge displays (cd/m^2 at full)
  { name: "artLitDim", baseColor: [0.35, 0.10, 0.02], metallic: 0, roughness: 0.3, coat: 0, kind: "art", emissive: 1700 },   // an older one, on its last years
  { name: "postLamp", baseColor: [0.9, 0.85, 0.7], metallic: 0, roughness: 0.3, coat: 0, kind: "emissive", emissive: 60, lamp: "panel" },
  { name: "floodLens", baseColor: [0.32, 0.03, 0.02], metallic: 0, roughness: 0.2, coat: 0, kind: "emissive", emissive: 80, lamp: "panel" },   // red
];

// ---- The panel's frame: local x right, y up the face, z towards the pilot (metres) ---------------------------------
const L = PANEL.lean, cL = Math.cos(L), sL = Math.sin(L);
/** The panel's frame in B. A point (BL, WL in inches; z metres proud of the sheet) is lp(BL, WL, z) in it. */
export const PANEL_FRAME = { o: fromPage(onPanel(0, 0)), x: [0, 0, 1], y: [sL, cL, 0], z: [-cL, sL, 0] };
const F = PANEL_FRAME, MM = 0.001;
const lp = (b, w, z = 0) => [b * IN, w * IN / cL, z];
const toB = (p) => toFrame(F, p), dirB = (d) => dirFrame(F, d);
const ZF = (c) => ({ o: c, x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] });   // a local frame at c, axes the panel's
const ccw = (pts) => { let a = 0; for (let i = 0; i < pts.length; i++) { const p = pts[i], q = pts[(i + 1) % pts.length]; a += p[0] * q[1] - q[0] * p[1]; } return a < 0 ? pts.slice().reverse() : pts; };
const table = (fn, xs, k = DEG) => xs.map((x) => [x, fn(x) * k]);

/**
 * What the panel's parts read that is not a plain reading: assign the result to `state.panel` before posing.
 * state: createFlight().state() (instruments, systems, flapL, flapR; optional `switches` { name: 0 | 1 } and `date`).
 */
export function panelInputs(state = {}) {
  const sys = state.systems ?? null, rd = state.instruments ?? {}, powered = sys ? sys.volts >= 18 : true;
  const t = state.date instanceof Date && Number.isFinite(state.date.getTime()) ? state.date : new Date(Date.UTC(2026, 0, 1, 10, 9, 36));
  const sec = t.getUTCSeconds(), min = t.getUTCMinutes() + sec / 60, hr = t.getUTCHours() % 12 + min / 60;
  const nav = rd.nav ?? null, sw = state.switches ?? {};
  return {
    fuelL: powered && sys ? fuelFraction(sys.fuelGal[0]) : sys ? -0.04 : 0.6, fuelR: powered && sys ? fuelFraction(sys.fuelGal[1]) : sys ? -0.04 : 0.6,
    oilT: powered && sys ? oilTFraction(sys.oilF) : sys ? -0.04 : 0.5, oilP: sys ? oilPFraction(sys.oilPsi) : 0.6,
    amm: ammAngle(sys ? sys.amps : 4), suction: suctionAngle(suctionEstimate(rd.rpm ?? 2300, sys ? (sys.failed ?? []).includes("vacuum") : false)),
    clockH: hr / 12 * 2 * Math.PI, clockM: min / 60 * 2 * Math.PI, clockS: sec / 60 * 2 * Math.PI,
    navFlag: navFlag(nav),
    flapPointer: clamp(((state.flapL ?? 0) + (state.flapR ?? 0)) / 2 / (30 * DEG)),
    ignition: ({ off: -70, right: -35, left: 0, both: 35, start: 70 }[state.controls?.magnetos] ?? (sys?.running === false ? -70 : 35)) * DEG,
    sw: { master: 1, pitot: 0, nav: 1, strobe: 1, beacon: 1, taxi: 0, landing: 0, avionics: 1, ...sw, masterAlt: sw.masterAlt ?? sw.master ?? 1, masterBat: sw.masterBat ?? sw.master ?? 1 },
  };
}

/** The overhead console's flood lamp: page FS/WL (inches), its position and aim in B. */
const FLOOD = {
  fs: 38.5, wl: 35.1,
  pos() { return fromPage(atPage(this.fs, 0, this.wl)); },
  dir() { const a = this.pos(), b = fromPage(atPage(PANEL.fs, -6, PANEL.midWL + 3)), v = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], n = Math.hypot(...v); return v.map((x) => x / n); },
};
export function lights() {
  // Both are hooded: a cone each (render.js reads beamDeg; without one a lamp is omnidirectional, which lit the
  // headliner and the doorposts as brightly as the faces at night, r03..r07).
  return {
    panelPosts: POST_LIGHTS.map(([b, w]) => ({ position: toB(lp(b, w, 16 * MM)), direction: dirB([0, -0.5, -0.866]), candela: 0.003, beamDeg: 80 })),
    // The 172P's flood: "a single red flood light is mounted on the forward edge of the overhead console" (172P POH,
    // 30 May 1980, sec. 7 Lighting Systems, p. 7-28). Aimed at the panel's middle; 1.7 cd puts the same 3 lux on the
    // faces from 0.75 m as LAMPS.floodCd did from the glareshield's lip (0.12 cd at 0.2 m). (r15: the four glareshield
    // flood lenses it replaces read as unlit white placeholders by day, and the 172P has none.)
    panelFlood: [{ position: FLOOD.pos(), direction: FLOOD.dir(), candela: 1.0, beamDeg: 55, shadow: true }],   // shadowed: the yoke, the pilot and the glareshield's lip cast (render.js spot shadow)
  };
}

export const art = (opts) => drawArt(null, { scale: FIT.art, ...opts });

export function generate(model) {
  const M = (n) => model.mat(n), d = model.detail, sq = Math.sqrt(d);
  // The printed artwork the art materials sample by uv (index.js and lab.js call it once a canvas exists; r03: it was
  // never published, so every face rendered blank).
  model.meta.art = art;
  const seg = (n, min = 6) => Math.max(min, Math.round(n));   // lathes and tubes scale themselves by the kernel
  const fixed = model.part("panel", { group: "interior" });
  const glass = model.part("instrumentGlass", { group: "interior", transparent: true });
  const mover = (name, anim) => model.part(name, { group: "interior", anim });
  const hingeZ = (c, input, o = {}, cwise = true) => ({ hinge: { point: toB(c), axis: dirB([0, 0, cwise ? -1 : 1]) }, input, ...o });
  const inF = (part, fn) => part.within(F, fn);

  // ---- small builders (local coordinates) ----------------------------------------------------------------------------
  /** A flat disc or annulus facing +z with art uv: the geometry radius artR is the art's unit radius. */
  const artDisc = (part, c, r, mat, cell, o = {}) => {
    const r0 = o.r0 ?? 0, n = seg((o.segs ?? 64) * sq, 12), artR = o.artR ?? r, rings = o.shade ? [0, r * 0.62, r * 0.86, r] : r0 > 0 ? [r0, r] : [0, r * 0.5, r];
    const uv = (x, y) => { const q = cellUV(cell, 0.5 + x / artR * FACE_MARGIN / 2, 0.5 - y / artR * FACE_MARGIN / 2); return [q[0], q[1], 1, 1]; };
    const rows = rings.map((rr) => (rr === 0 ? [part.v(c, [0, 0, 1], mat, uv(0, 0))] : Array.from({ length: n + 1 }, (_, k) => { const a = 2 * Math.PI * k / n, x = rr * Math.cos(a), y = rr * Math.sin(a); return part.v([c[0] + x, c[1] + y, c[2]], [0, 0, 1], mat, uv(x, y)); })));
    // A face lies 10 to 13 mm down its barrel, and the cabin's light comes from above and behind: its edge is in the bezel's shade, most at the
    // top. In the channel of the cabin's baked contact (geom/contact.js), which art does not use; the renderer darkens the print by it.
    if (o.shade) rows.forEach((row, j) => row.forEach((v, k) => { part.ids[4 * v + 3] = [0, 0, 70, 215][j] * (0.62 + 0.38 * Math.sin(2 * Math.PI * k / n)); }));
    for (let j = 0; j + 1 < rows.length; j++) for (let k = 0; k < n; k++) {
      if (rows[j].length === 1) part.tri(rows[j][0], rows[j + 1][k], rows[j + 1][k + 1]); else part.quad(rows[j][k], rows[j + 1][k], rows[j + 1][k + 1], rows[j][k + 1]);
    }
  };
  /** A flat rectangle facing +z, art uv from a cell's fractional rectangle (fx0, fy0)-(fx1, fy1); fy down. */
  const artRect = (part, x0, y0, x1, y1, z, mat, cell, f = [0, 0, 1, 1]) => {
    const u = (fx, fy) => { const q = cellUV(cell, fx, fy); return [q[0], q[1], 1, 1]; };
    const a = part.v([x0, y0, z], [0, 0, 1], mat, u(f[0], f[3])), b = part.v([x1, y0, z], [0, 0, 1], mat, u(f[2], f[3])), c = part.v([x1, y1, z], [0, 0, 1], mat, u(f[2], f[1])), e = part.v([x0, y1, z], [0, 0, 1], mat, u(f[0], f[1]));
    part.quad(a, b, c, e);
  };
  /** A flat plain disc facing +z. */
  const disc = (part, c, r, mat, n = 32) => part.lathe([[r, 0], [0.00001, 0]], { origin: c, axis: [0, 0, 1], ref: [1, 0, 0], segs: n, mat });
  const lathe = (part, c, profile, mat, n = 32, o = {}) => part.lathe(profile, { origin: c, axis: [0, 0, 1], ref: [1, 0, 0], segs: n, mat, ...o });
  /** A pan-head screw with a cross recess, standing on z = c[2]. */
  // On an old airplane no two are alike: each its own turn, some with the black worn off or replaced by another sort, one gone.
  let screwNo = 0;
  const rnd = (k) => Math.abs(Math.sin(k * 78.233 + 1.7) * 43758.5453) % 1;
  /** Paint gone, or dirt, in a patch with corners: a fan of `n` points about c, r across at most, lying on the sheet. */
  const chip = (part, c, r, mat, seed, o = {}) => {
    if (d < 0.75) return;                    // (a phone's mesh leaves the wear out)
    const n = o.n ?? 7, t = o.turn ?? 0, sx = o.long ?? 1, mid = part.v([c[0], c[1], c[2] + (o.z ?? 0.10) * MM], [0, 0, 1], M(mat));
    const ring = Array.from({ length: n }, (_, k) => { const a = 2 * Math.PI * (k + 0.5 * rnd(seed + k)) / n, q = r * (0.45 + 0.55 * rnd(seed * 3 + k * 7)), x = q * sx * Math.cos(a), y = q * Math.sin(a); return part.v([c[0] + x * Math.cos(t) - y * Math.sin(t), c[1] + x * Math.sin(t) + y * Math.cos(t), c[2] + (o.z ?? 0.10) * MM], [0, 0, 1], M(mat)); });
    for (let k = 0; k < n; k++) part.tri(mid, ring[k], ring[(k + 1) % n]);
  };
  const screw = (part, c, r = 0.085 * IN, mat = "anodisedBlack", turn = 0.5) => {
    const h = rnd(++screwNo), own = mat === "anodisedBlack", big = own && r > 0.095 * IN;
    turn += h * 9;
    if (own && screwNo === 7) return void disc(part, [c[0], c[1], c[2] + 0.05 * MM], 0.55 * r, M("cavity"), 12);
    if (own) { mat = h < 0.26 ? mat : h < 0.70 ? "screwDull" : h < 0.84 ? "steelDark" : "screwZinc"; r *= 0.84 + 0.20 * ((h * 13) % 1); }
    // Round it: a plain washer under some, the paint gone in a ragged ring round others, dirt round the rest.
    if (big) {
      if (h * 31 % 1 < 0.34) lathe(part, c, [[1.55 * r, 0], [1.52 * r, 0.10 * r], [0.9 * r, 0.12 * r]], M(h > 0.5 ? "screwDull" : "steelDark"), 14);
      else chip(part, c, 1.95 * r, h * 17 % 1 < 0.45 ? "panelBare" : "panelDirt", screwNo, { n: 9 });
    }
    // Three sorts of head: a flat pan, a low truss, a round one with a single slot.
    const sort = h * 7 % 1, one = sort > 0.72, prof = sort < 0.45 ? [[r, 0], [r, 0.34 * r], [0.93 * r, 0.44 * r], [0.00001, 0.47 * r]] : one ? [[0.92 * r, 0], [0.90 * r, 0.24 * r], [0.66 * r, 0.52 * r], [0.00001, 0.64 * r]] : [[1.08 * r, 0], [1.05 * r, 0.12 * r], [0.60 * r, 0.33 * r], [0.00001, 0.38 * r]];
    lathe(part, c, prof, M(mat), 14);
    if (d >= 0.5) for (const a of one ? [turn] : [turn, turn + Math.PI / 2]) part.rbox([0, 0, 0], [(one ? 0.88 : 0.58) * r, 0.12 * r, 0.05 * r], 0.02 * r, { mat: M("cavity"), segs: 1, frame: { o: [c[0], c[1], c[2] + (prof.at(-1)[1] - 0.005 * r)], x: [Math.cos(a), Math.sin(a), 0], y: [-Math.sin(a), Math.cos(a), 0], z: [0, 0, 1] } });
  };
  /** A knurl-less control knob on the panel: skirt, grip, cap; height h. */
  const knob = (part, c, r, h, mat = "knobBlack", n = 28) => lathe(part, c, [[r * 0.72, 0], [r * 0.72, h * 0.18], [r, h * 0.22], [r, h * 0.82], [r * 0.93, h * 0.95], [r * 0.7, h], [0.00001, h]], M(mat), n);
  /** A pointer: outline pointing +y from the pivot, a hub on top. */
  const pointer = (part, c, len, o = {}) => {
    const wb = (o.width ?? 0.055) * len / 0.9, wt = wb * (o.tip ?? 0.22), tail = o.tail ?? 0.24, t = o.thick ?? 0.6 * MM, start = o.start ?? null;
    let pts;
    if (start !== null) pts = [[0, len], [-wt, len * 0.86], [-wb, start * len], [wb, start * len], [wt, len * 0.86]];
    else if (o.weight === false) pts = [[0, len], [-wt, len * 0.84], [-wb, 0], [-wb, -tail * len], [wb, -tail * len], [wb, 0], [wt, len * 0.84]];
    else pts = [[0, len], [-wt, len * 0.84], [-wb, 0], [-wb, -tail * len], [-2.3 * wb, -(tail + 0.03) * len], [-2.3 * wb, -(tail + 0.15) * len], [2.3 * wb, -(tail + 0.15) * len], [2.3 * wb, -(tail + 0.03) * len], [wb, -tail * len], [wb, 0], [wt, len * 0.84]];
    part.prism(ccw(pts), { frame: ZF(c), z0: 0, z1: t, bevel: 0.15 * MM, bevelSegs: 1, mat: M(o.mat ?? "needleWhite") });
    if (o.hub !== false && start === null) lathe(part, [c[0], c[1], c[2] + t], [[(o.hubR ?? 0.11) * len, 0], [(o.hubR ?? 0.11) * len, 0.5 * MM], [(o.hubR ?? 0.11) * len * 0.8, 1.0 * MM], [0.00001, 1.1 * MM]], M(o.hubMat ?? "bezelBlack"), 20);
  };
  /** A needle part hinged clockwise about the instrument's axis. */
  const needle = (name, c, len, anim, o = {}) => { const p = mover(name, hingeZ(c, anim.input, anim)); inF(p, () => pointer(p, c, len, o)); return p; };

  // ---- Instruments ---------------------------------------------------------------------------------------------------
  const DEPTH = 13 * MM, GLASS_Z = -2.6 * MM;
  /** The unit every instrument shares: mounting screws, the bezel ring down to the glass, the barrel behind it, the
   *  cover glass. Returns { c: the centre on the mounting surface (local), rf: the visible face's radius, zFace }. */
  /**
   * A cover glass. Its normals are tilted so that from the design eye a few mirror the edge of a side window: [the window's point it shows at its
   * centre, FS BL WL, and how strongly]. The mesh stays flat: what a degree or ten of tilt would do to the disc itself nobody can see. The renderer
   * reads the place on the glass, the depth of the face under it (+ 2, which marks a round cover) and the strength from the uv.
   */
  const SHEEN = { cdi: [66, -20, 26.5, 0.17], tach: [59, -20.2, 28.4, 0.13], adf: [62.5, 20.2, 12.2, 0.10], clock: [60, 13, 25.5, 0.12] };
  // How pale a cabin each one mirrors, 0 (the dark between the seats: the face is black) to 3 (a shirt). Photographs show most dials black and one or two greyed.
  const MIRRORS = { alt: 0, vsi: 1, tach: 1, cdi: 2, cdi2: 0, tc: 3, dg: 0, asi: 0, attitude: 1, adf: 2, clock: 1, amm: 2, suction: 3 };
  const eyeP = fromPage(atPage(EYE_STATION.fs, EYE_STATION.bl, EYE_STATION.wl));
  const cover = (c, r, depth, name) => {
    const sheen = SHEEN[name], cB = toB(c), n = seg(48 * sq, 16);
    let nn = [0, 0, 1];
    if (sheen) { const w = fromPage(atPage(sheen[0], sheen[1], sheen[2])), h = unit3([0, 1, 2].map((k) => unit3(sub(eyeP, cB))[k] + unit3(sub(w, cB))[k])); nn = [F.x, F.y, F.z].map((e) => e[0] * h[0] + e[1] * h[1] + e[2] * h[2]); }
    const v = (x, y) => glass.v([c[0] + x * r, c[1] + y * r, c[2]], nn, M("glass"), [x, y, 2 + depth, (MIRRORS[name] ?? 1) + (sheen ? sheen[3] : 0.002)]);
    const mid = v(0, 0), rim = Array.from({ length: n + 1 }, (_, k) => v(Math.cos(2 * Math.PI * k / n), Math.sin(2 * Math.PI * k / n)));
    for (let k = 0; k < n; k++) glass.tri(mid, rim[k], rim[k + 1]);
  };
  const unit = (name, z0 = 0, o = {}) => {
    const I = instrument(name), r = I.r * IN, c = lp(I.bl, I.wl, z0), rf = 0.90 * r, depth = o.depth ?? (I.r > 1.2 ? DEPTH : 9 * MM);
    inF(fixed, () => {
      lathe(fixed, c, [[1.0 * r, -3 * MM], [1.0 * r, 0.7 * MM], [0.985 * r, 1.2 * MM], [0.955 * r, 1.3 * MM], [0.92 * r, 0.6 * MM], [rf, GLASS_Z], [rf, GLASS_Z - 0.6 * MM], [rf, GLASS_Z - 0.8 * MM], [rf, -depth - 0.5 * MM]], (q, a) => (q.b < GLASS_Z - 0.7 * MM ? M("barrelMatte") : q.b > 0.65 * MM && q.b < 1.25 * MM && Math.sin(a * 2.3 + c[0] * 190) + Math.sin(a * 5.1 + c[1] * 230) > 0.75 ? M("bezelWorn") : M("bezelBlack")), 72);
      const bc = (I.r > 1.2 ? 1.75 : 1.3125) * IN * 0.7071;
      if (o.screws !== false) for (const [sx, sy] of [[1, 1], [-1, 1], [-1, -1], [1, -1]]) {
        if (sy < 0 && (name === "dg" || (sx < 0 && ["alt", "cdi", "cdi2", "adf"].includes(name)))) continue;
        screw(fixed, [c[0] + sx * bc, c[1] + sy * bc, z0], 0.105 * IN, "anodisedBlack", 0.4 + sx + 2 * sy);
      }
    });
    inF(glass, () => cover([c[0], c[1], z0 + GLASS_Z], rf, (depth + GLASS_Z) / rf, name));
    return { c, r, rf, z0, zFace: z0 - depth, face: [c[0], c[1], z0 - depth], at: (zz) => [c[0], c[1], z0 - depth + zz] };
  };
  const face = (U, cell, mat = "artFace", o = {}) => inF(fixed, () => artDisc(fixed, U.face, U.rf, M(mat), cell, { shade: true, ...o }));
  const PLATE_Z = 3 * MM;
  const inPlate = (name) => { const I = instrument(name); return I.bl - I.r > FLIGHT_PLATE.b0 && I.bl + I.r < FLIGHT_PLATE.b1 && I.wl > FLIGHT_PLATE.w0 && I.wl < FLIGHT_PLATE.w1; };
  const twin = (name) => TWIN.names.includes(name);
  const U = Object.fromEntries(ALL_INSTRUMENTS.filter(([name]) => !twin(name)).map(([name]) => [name, unit(name, inPlate(name) ? PLATE_Z : 0)]));

  // Airspeed.
  face(U.asi, "asi");
  needle("needleAsi", U.asi.at(4 * MM), 0.86 * U.asi.rf, { input: "instruments.airspeed", map: table(asiAngle, [0, 40, 205]) });
  // Vertical speed.
  face(U.vsi, "vsi");
  needle("needleVsi", U.vsi.at(4 * MM), 0.86 * U.vsi.rf, { input: "instruments.vsi", map: table(vsiAngle, [-2000, -1000, -0.001, 0.001, 1000, 2000]) }, { mat: "needleCream" });
  // Tachometer.
  face(U.tach, "tach");
  needle("needleTach", U.tach.at(4 * MM), 0.84 * U.tach.rf, { input: "instruments.rpm", map: table(tachAngle, [0, 3500]) }, { mat: "needleDull" });

  // Altimeter: the face with the Kollsman window cut in it, the barometric dial behind, three hands.
  {
    const A = U.alt, K = KOLLSMAN_DIAL, W = K.window;
    inF(fixed, () => {
      knob(fixed, lp(...knobMount("alt"), A.z0), 0.17 * IN, 0.38 * IN);
      const uvOf = (rr, a) => cellUV("alt", 0.5 + rr * Math.cos(a) * FACE_MARGIN / 2, 0.5 - rr * Math.sin(a) * FACE_MARGIN / 2);
      const res = fixed.surface((rr, a) => [A.face[0] + rr * A.rf * Math.cos(a), A.face[1] + rr * A.rf * Math.sin(a), A.face[2]], linspace(0.02, 1, Math.round(14 * sq)), linspace(-Math.PI, Math.PI, Math.round(96 * sq)),
        { mat: M("artFace"), uv: uvOf, clip: (rr, a) => sdRoundRect(rr * Math.cos(a) - W.x, rr * Math.sin(a) - W.y, W.hw, W.hh, 0.02) * A.rf });
      for (const loop of res.loops) fixed.rim(loop, [[0, 0], [0, -1.5 * MM]], { mat: M("bezelBlack") });
    });
    const dial = mover("altKollsman", hingeZ(A.at(-2.5 * MM), "instruments.setting", { gain: -K.degPerIn * DEG, offset: K.ref * K.degPerIn * DEG }));
    inF(dial, () => artDisc(dial, A.at(-2.5 * MM), K.r1 * A.rf * 1.04, M("artFace"), "kollsman", { r0: K.r0 * A.rf, artR: A.rf }));
    const turn = 2 * Math.PI;
    needle("altHand10k", A.at(3 * MM), 0.90 * A.rf, { input: "instruments.altitude", gain: turn / 100000 }, { width: 0.02, tip: 1, tail: 0.0, weight: false, hub: false });
    { const p = model.part("altHand10k"); inF(p, () => p.prism(ccw([[0, 0.80 * A.rf], [-0.07 * A.rf, 0.95 * A.rf], [0.07 * A.rf, 0.95 * A.rf]]), { frame: ZF(A.at(3 * MM)), z0: 0, z1: 0.6 * MM, mat: M("needleWhite") })); }
    needle("altHand1000", A.at(4.2 * MM), 0.52 * A.rf, { input: "instruments.altitude", gain: turn / 10000 }, { width: 0.16, tip: 0.05, tail: 0.18, weight: false, hub: false });
    needle("altHand100", A.at(5.4 * MM), 0.88 * A.rf, { input: "instruments.altitude", gain: turn / 1000 }, { width: 0.05, tail: 0.26, hubR: 0.10 });
  }

  // Attitude indicator: the horizon card (a cylinder about the pitch axis) behind the bank dial, the fixed symbol.
  {
    const A = U.attitude, rf = A.rf, Rc = AI.cardR * rf, zc = A.zFace + 1 * MM - Rc + 3 * MM, span = AI.span * DEG, cz = [A.c[0], A.c[1], zc];
    const pitchMap = linspace(-30, 30, 12).map((p) => [p, Math.asin(clamp(p * AI_PITCH / AI.cardR, -1, 1))]);
    const bank = { hinge: { point: toB(A.face), axis: dirB([0, 0, 1]) }, input: "instruments.bank", gain: DEG };
    const ball = mover("aiBall", [{ hinge: { point: toB(cz), axis: dirB([1, 0, 0]) }, input: "instruments.pitch", map: pitchMap }, bank]);
    inF(ball, () => ball.surface((x, th) => [cz[0] + x * 0.86 * rf, cz[1] + Rc * Math.sin(th), cz[2] + Rc * Math.cos(th)], linspace(-1, 1, 2), linspace(-span, span, Math.round(40 * sq)),
      { mat: M("artHorizon"), uv: (x, th) => cellUV("aiBall", 0.5 + x * 0.5, 0.5 - th / (2 * span)) }));
    const ring = mover("aiRing", bank);
    inF(ring, () => {
      artDisc(ring, A.at(6 * MM), rf, M("artHorizon"), "aiRing", { r0: AI.open * rf });
      lathe(ring, A.at(6 * MM), [[AI.open * rf, 0], [AI.open * rf, -5 * MM]], M("bezelBlack"), 64);   // the opening's wall
    });
    inF(fixed, () => {
      // The fixed bank index (top) and the miniature aircraft, orange, in front of the card.
      const z = A.at(8.5 * MM), o = M("needleOrange");
      fixed.prism(ccw([[0, 0.80 * rf], [-0.07 * rf, 0.66 * rf], [0.07 * rf, 0.66 * rf]]), { frame: ZF(z), z0: 0, z1: 0.6 * MM, mat: o });
      // Dark backing keeps the miniature wings distinct against the brown card.
      for (const s of [-1, 1]) fixed.rbox([z[0] + s * 0.36 * rf, z[1], z[2] - 0.25 * MM],
        [0.22 * rf, 0.053 * rf, 0.24 * MM], 0.1 * MM, { mat: M("bezelBlack"), segs: 1 });
      for (const s of [-1, 1]) fixed.prism(ccw([[s * 0.16 * rf, 0.026 * rf], [s * 0.56 * rf, 0.026 * rf], [s * 0.56 * rf, -0.026 * rf], [s * 0.20 * rf, -0.026 * rf], [s * 0.20 * rf, -0.10 * rf], [s * 0.16 * rf, -0.10 * rf]]), { frame: ZF(z), z0: 0, z1: 0.8 * MM, bevel: 0.15 * MM, bevelSegs: 1, mat: o });
      lathe(fixed, z, [[0.035 * rf, 0], [0.035 * rf, 0.6 * MM], [0.00001, 0.9 * MM]], o, 16);
      // The symbol's post, up from the bottom of the case.
      fixed.rbox([z[0], z[1] - 0.45 * rf, z[2] - 0.3 * MM], [0.012 * rf, 0.42 * rf, 0.3 * MM], 0.1 * MM, { mat: M("bezelBlack"), segs: 1 });
      knob(fixed, lp(instrument("attitude").bl, instrument("attitude").wl - R3 * 1.13, A.z0), 0.17 * IN, 0.36 * IN);
    });
  }

  // Turn coordinator: the miniature aircraft, the inclinometer's tube and ball.
  {
    const T = U.tc, rf = T.rf, sr = 60 / tcTilt(3);
    face(T, "tc");
    const pl = mover("tcPlane", hingeZ(T.at(4 * MM), "instruments.turnRate", { map: [[-2 * sr, -2 * 20 * DEG], [2 * sr, 2 * 20 * DEG]] }));
    inF(pl, () => {
      const c = T.at(4 * MM), w = M("needleWhite");
      pl.prism(ccw([[-0.74 * rf, 0.02 * rf], [-0.12 * rf, 0.045 * rf], [-0.12 * rf, -0.045 * rf], [-0.74 * rf, -0.02 * rf]]), { frame: ZF(c), z0: 0, z1: 0.7 * MM, mat: w });
      pl.prism(ccw([[0.74 * rf, 0.02 * rf], [0.12 * rf, 0.045 * rf], [0.12 * rf, -0.045 * rf], [0.74 * rf, -0.02 * rf]]), { frame: ZF(c), z0: 0, z1: 0.7 * MM, mat: w });
      pl.prism(circle(0.13 * rf, 20), { frame: ZF(c), z0: 0, z1: 0.9 * MM, bevel: 0.2 * MM, bevelSegs: 1, mat: w });
      pl.prism(ccw([[-0.02 * rf, 0.10 * rf], [-0.02 * rf, 0.30 * rf], [0.02 * rf, 0.30 * rf], [0.02 * rf, 0.10 * rf]]), { frame: ZF(c), z0: 0, z1: 0.7 * MM, mat: w });
      pl.prism(ccw([[-0.22 * rf, 0.19 * rf], [-0.22 * rf, 0.23 * rf], [0.22 * rf, 0.23 * rf], [0.22 * rf, 0.19 * rf]]), { frame: ZF(c), z0: 0, z1: 0.7 * MM, mat: w });
    });
    const C = [T.c[0], T.c[1] + 0.72 * rf, T.zFace + 5 * MM], rho = 1.14 * rf, tr = 0.082 * rf, sw = 24 * DEG;
    inF(fixed, () => {
      const path = linspace(-sw, sw, 20).map((a) => [C[0] + rho * Math.sin(a), C[1] - rho * Math.cos(a), C[2]]);
      fixed.tube(path, tr, { segs: 14, mat: M("fluidCream"), caps: "round" });
      for (const s of [-1, 1]) { const a = s * 4.6 * DEG; fixed.tube([[C[0] + rho * Math.sin(a), C[1] - (rho - tr * 1.05) * Math.cos(a), C[2] + tr * 0.95], [C[0] + rho * Math.sin(a), C[1] - (rho + tr * 1.05) * Math.cos(a), C[2] + tr * 0.95]], 0.012 * rf, { segs: 6, mat: M("bezelBlack") }); }
    });
    const ball = mover("tcBall", { hinge: { point: toB(C), axis: dirB([0, 0, 1]) }, input: "instruments.ball", map: [[-12, -13.5 * DEG], [12, 13.5 * DEG]] });
    inF(ball, () => ball.ellipsoid([C[0], C[1] - rho, C[2] + tr * 0.55], [tr * 0.98, tr * 0.98, tr * 0.7], { mat: M("knobBlack"), segs: 20 }));
  }

  // Directional gyro: the card turns; the lubber line, the aircraft symbol and the 45-degree marks are fixed.
  {
    const D = U.dg, rf = D.rf;
    const card = mover("dgCard", hingeZ(D.at(2 * MM), "instruments.heading", { gain: DEG }, false));
    inF(card, () => artDisc(card, D.at(2 * MM), 0.93 * rf, M("artFace"), "card", { artR: 0.93 * rf }));
    inF(fixed, () => {
      disc(fixed, D.face, rf, M("bezelBlack"), 48);
      const z = D.at(4.5 * MM), o = M("needleOrange"), w = M("needleWhite");
      // The mask ring with its marks every 45 degrees, the lubber triangle at the top.
      lathe(fixed, D.at(3.2 * MM), [[rf, 0], [0.935 * rf, 0.3 * MM], [0.935 * rf, -1.0 * MM]], M("bezelBlack"), 64);
      for (let k = 1; k < 8; k++) { const a = k * 45 * DEG; fixed.rbox([0, 0, 0], [0.012 * rf, 0.03 * rf, 0.15 * MM], 0.05 * MM, { mat: w, segs: 1, frame: { o: [z[0] + 0.965 * rf * Math.sin(a), z[1] + 0.965 * rf * Math.cos(a), z[2] - 0.9 * MM], x: [Math.cos(a), -Math.sin(a), 0], y: [Math.sin(a), Math.cos(a), 0], z: [0, 0, 1] } }); }
      fixed.prism(ccw([[0, 0.86 * rf], [-0.06 * rf, 0.995 * rf], [0.06 * rf, 0.995 * rf]]), { frame: ZF(z), z0: -1.0 * MM, z1: -0.4 * MM, mat: o });
      // The aircraft symbol: an outline in orange (fuselage, wings, tailplane).
      const bar = (x0, y0, x1, y1) => fixed.prism(ccw([[x0 * rf, y0 * rf], [x1 * rf, y0 * rf], [x1 * rf, y1 * rf], [x0 * rf, y1 * rf]]), { frame: ZF(z), z0: 0, z1: 0.6 * MM, mat: o });
      bar(-0.022, -0.36, 0.022, 0.40); bar(-0.34, -0.02, 0.34, 0.035); bar(-0.14, -0.33, 0.14, -0.285);
      knob(fixed, lp(...knobMount("dg"), D.z0), 0.17 * IN, 0.38 * IN);
      knob(fixed, lp(...knobMount("dg", 1), D.z0), 0.17 * IN, 0.38 * IN, "knobGrey");
    });
  }

  // VOR heads: the bearing card (a ring), the face with the flag's window, the deviation and glideslope bars.
  const vorHead = (name, live) => {
    const V = U[name], rf = V.rf, FW = CDI_FLAG, I = instrument(name);
    inF(fixed, () => {
      const uvOf = (rr, a) => cellUV("cdi", 0.5 + rr * Math.cos(a) * FACE_MARGIN / 2, 0.5 - rr * Math.sin(a) * FACE_MARGIN / 2);
      const res = fixed.surface((rr, a) => [V.face[0] + rr * rf * Math.cos(a), V.face[1] + rr * rf * Math.sin(a), V.face[2]], linspace(0.02, 0.74, Math.round(10 * sq)), linspace(-Math.PI, Math.PI, Math.round(96 * sq)),
        { mat: M("artFace"), uv: uvOf, clip: (rr, a) => sdRoundRect(rr * Math.cos(a) - FW.x, rr * Math.sin(a) - FW.y, FW.hw, FW.hh, 0.015) * rf });
      for (const loop of res.loops) fixed.rim(loop, [[0, 0], [0, -1.2 * MM]], { mat: M("bezelBlack") });
      knob(fixed, lp(...knobMount(I.name), V.z0), 0.17 * IN, 0.38 * IN);
      // The lubber index at the top of the card.
      fixed.prism(ccw([[0, 0.88 * rf], [-0.05 * rf, 0.995 * rf], [0.05 * rf, 0.995 * rf]]), { frame: ZF(V.at(5.2 * MM)), z0: 0, z1: 0.5 * MM, mat: M("needleWhite") });
    });
    const obsAt = V.at(4.4 * MM), ringGeo = (p) => inF(p, () => { artDisc(p, obsAt, rf, M("artFace"), "obs", { r0: 0.66 * rf }); lathe(p, obsAt, [[0.66 * rf, 0], [0.66 * rf, -3.5 * MM]], M("bezelBlack"), 64); });
    const th = 2 * FW.hh * rf, fc = [V.face[0] + FW.x * rf, V.face[1] + FW.y * rf, V.face[2] - 1.4 * MM];
    const flagGeo = (p) => inF(p, () => artRect(p, fc[0] - FW.hw * rf * 1.15, fc[1] - th / 2, fc[0] + FW.hw * rf * 1.15, fc[1] + 3.5 * th, fc[2], M("artFace"), "flags"));
    const bar = (p, vertical) => inF(p, () => { const c = V.at(2.2 * MM), h = vertical ? [0.014 * rf, 0.62 * rf, 0.3 * MM] : [0.62 * rf, 0.014 * rf, 0.3 * MM]; p.rbox(vertical ? [c[0], c[1] + 0.02 * rf, c[2]] : [c[0], c[1], c[2] + 0.7 * MM], h, 0.1 * MM, { mat: M("needleWhite"), segs: 1 }); });
    if (live) {
      ringGeo(mover(name + "Obs", hingeZ(obsAt, "instruments.nav.obs", { gain: DEG }, false)));
      flagGeo(mover(name + "Flag", { slide: { axis: dirB([0, 1, 0]) }, input: "panel.navFlag", map: [[0, 0], [1, -2 * th], [2, -th], [3, -3 * th]] }));
      const piv = [V.c[0], V.c[1] + 0.9 * rf, V.zFace + 2.2 * MM];
      bar(mover(name + "Needle", { hinge: { point: toB(piv), axis: dirB([0, 0, 1]) }, input: "instruments.nav.needle", map: linspace(-1.2, 1.2, 12).map((x) => [x, Math.atan(x * CDI_FULL / 0.9)]) }), true);
      bar(mover(name + "Gs", [{ slide: { axis: dirB([0, 1, 0]) }, input: "instruments.nav.glideslope", gain: -CDI_FULL * rf, clamp: [-0.62 * rf, 0.62 * rf] }, { slide: { axis: dirB([0, 1, 0]) }, input: "instruments.nav.glideslopeValid", map: [[0, 0.84 * rf], [1, 0]] }]), false);
    } else { ringGeo(fixed); flagGeo(fixed); bar(fixed, true); }
  };
  vorHead("cdi", true); vorHead("cdi2", false);

  // ADF bearing indicator: a fixed card and a double-ended needle (nothing in the sim drives it).
  {
    const A = U.adf, rf = A.rf;
    inF(fixed, () => {
      artDisc(fixed, A.face, rf, M("artFace"), "card", { r0: 0.50 * rf, artR: rf }); artDisc(fixed, A.face, 0.5 * rf, M("artFace"), "adf", { artR: rf });
      knob(fixed, lp(...knobMount("adf"), A.z0), 0.17 * IN, 0.38 * IN);
      const a = 38 * DEG, fr = { o: A.at(3 * MM), x: [Math.cos(a), -Math.sin(a), 0], y: [Math.sin(a), Math.cos(a), 0], z: [0, 0, 1] };
      fixed.prism(ccw([[0, 0.86 * rf], [-0.07 * rf, 0.66 * rf], [-0.02 * rf, 0.68 * rf], [-0.02 * rf, -0.80 * rf], [0.02 * rf, -0.80 * rf], [0.02 * rf, 0.68 * rf], [0.07 * rf, 0.66 * rf]]), { frame: fr, z0: 0, z1: 0.6 * MM, mat: M("needleYellow") });
      lathe(fixed, A.at(3.6 * MM), [[0.08 * rf, 0], [0.08 * rf, 0.6 * MM], [0.00001, 1 * MM]], M("bezelBlack"), 16);
    });
  }

  // The small gauges.
  {
    // Fuel and oil: a rectangular window with a sloping frame, two small gauges behind it, a post between them.
    const pair = (name, inputs) => {
      const I = instrument(name), z0 = PLATE_Z, c = lp(I.bl, I.wl, z0), hx = TWIN.hw * IN, hy = TWIN.hh * IN / cL, depth = 8 * MM, zf = z0 - depth;
      inF(fixed, () => {
        const ring = (k, z) => roundRect(hx + k, hy + k, Math.max(0.6 * MM, 1.6 * MM + k), 4).map(([x, y]) => [c[0] + x, c[1] + y, z]);
        const rows = [ring(3.2 * MM, z0), ring(2.6 * MM, z0 + 1.1 * MM), ring(1.4 * MM, z0 + 1.2 * MM), ring(0, z0 - 1.6 * MM), ring(0, zf)];
        for (let a = 0; a + 1 < rows.length; a++) for (let k = 0; k < rows[a].length; k++) {
          const n = (k + 1) % rows[a].length, q = [rows[a][k], rows[a][n], rows[a + 1][n], rows[a + 1][k]];
          fixed.polygon(q, unit3(cross(sub(q[1], q[0]), sub(q[3], q[0]))), M(a > 2 ? "barrelMatte" : "bezelBlack"));
        }
        artRect(fixed, c[0] - hx, c[1] - hy, c[0] + hx, c[1] + hy, zf, M("artFace"), name);
        fixed.rbox([c[0], c[1], z0 - 3.5 * MM], [0.8 * MM, hy, 4.4 * MM], 0.3 * MM, { mat: M("bezelBlack"), segs: 1 });
        for (const [sx, sy] of [[1, 1], [-1, 1], [-1, -1], [1, -1]]) screw(fixed, [c[0] + sx * (hx + 0.17 * IN), c[1] + sy * (hy - 0.10 * IN), z0], 0.07 * IN, "anodisedBlack", sx + 2 * sy);
      });
      inputs.forEach(([nm, input], k) => {
        // Only the part of the pointer inside the window is made.
        const piv = [c[0] + (k ? 1 : -1) * TWIN.gaugeX * IN, c[1] + TWIN.pivotY * IN, zf + 2.2 * MM], start = (TWIN.hh * 0.98 + TWIN.pivotY + 0.02) / -TWIN.length;
        needle(nm, piv, TWIN.length * IN, { input, map: [[-0.04, (-0.04 * 2 - 1) * TWIN.swing], [1.04, (1.04 * 2 - 1) * TWIN.swing]] }, { start: Math.max(0.27, start), width: 0.030, tip: 0.35, thick: 0.5 * MM });
      });
      inF(glass, () => glass.polygon([[c[0] - hx, c[1] - hy, z0 - 1.7 * MM], [c[0] + hx, c[1] - hy, z0 - 1.7 * MM], [c[0] + hx, c[1] + hy, z0 - 1.7 * MM], [c[0] - hx, c[1] + hy, z0 - 1.7 * MM]], [0, 0, 1], M("glass")));
    };
    pair("fuel", [["needleFuelL", "panel.fuelL"], ["needleFuelR", "panel.fuelR"]]);
    pair("oil", [["needleOilT", "panel.oilT"], ["needleOilP", "panel.oilP"]]);
    face(U.amm, "amm"); needle("needleAmm", U.amm.at(2.5 * MM), 0.88 * U.amm.rf, { input: "panel.amm" }, { width: 0.045, thick: 0.5 * MM });
    face(U.suction, "suction"); needle("needleSuction", U.suction.at(2.5 * MM), 0.88 * U.suction.rf, { input: "panel.suction" }, { width: 0.045, thick: 0.5 * MM });
    const C = U.clock; face(C, "clock");
    needle("clockH", C.at(2.0 * MM), 0.50 * C.rf, { input: "panel.clockH" }, { width: 0.09, tail: 0.12, weight: false, hub: false, thick: 0.4 * MM });
    needle("clockM", C.at(2.7 * MM), 0.80 * C.rf, { input: "panel.clockM" }, { width: 0.06, tail: 0.12, weight: false, hub: false, thick: 0.4 * MM });
    needle("clockS", C.at(3.4 * MM), 0.84 * C.rf, { input: "panel.clockS" }, { width: 0.02, tip: 1, tail: 0.25, weight: false, thick: 0.3 * MM, hubR: 0.07, mat: "needleRed" });
    inF(fixed, () => knob(fixed, lp(...knobMount("clock"), C.z0), 0.11 * IN, 0.3 * IN));
  }

  // ---- The sheets ----------------------------------------------------------------------------------------------------
  // Signed distance to the nearest instrument opening (positive outside), on the face in metres.
  const P = FLIGHT_PLATE;
  const holeSd = (x, y, names) => {
    let m = 1e9;
    for (const n of names) {
      const I = instrument(n), dx = x - I.bl * IN, dy = y - I.wl * IN / cL;
      m = Math.min(m, twin(n) ? sdRoundRect(dx, dy, TWIN.hw * IN, TWIN.hh * IN / cL, 1.6 * MM) - 2.4 * MM : Math.hypot(dx, dy) - I.r * IN * 1.0);
    }
    return m;
  };
  const plated = ALL_INSTRUMENTS.map((i) => i[0]).filter(inPlate), unplated = ALL_INSTRUMENTS.map((i) => i[0]).filter((n) => !inPlate(n));
  const EDGE = [[0, 0], [0.0005, -0.0003], [0.0009, -0.0011], [0.0009, -0.0026]];
  const step = 0.005 / sq;
  const radioTop = RADIOS[0][1] + RADIOS[0][2] / 2 + 0.08, radioBot = RADIOS.at(-1)[1] - RADIOS.at(-1)[2] / 2 - 0.08;
  /** Inside the left panel's cover: positive (metres to its edge). Its top runs under the glareshield, following it to the wall. */
  const coverSd = (x, y) => Math.min(-sdRoundRect(x - (P.b0 + P.b1) / 2 * IN, y - (P.w0 + P.w1) / 2 * IN / cL, (P.b1 - P.b0) / 2 * IN, (P.w1 - P.w0) / 2 * IN / cL, P.r * IN), (panelTopWL(x / IN) - P.top - y * cL / IN) * IN);
  const shaftSd = (x, y, s) => Math.hypot(x - s * YOKE.bl * IN, y - YOKE.wl * IN / cL) - 0.62 * IN;
  inF(fixed, () => {
    // The main sheet: everything inside the panel's outline, less the opening behind the left panel's cover, any other
    // instruments' holes, the radio rack's opening and the control wheels' shaft holes.
    const HW = PANEL.halfWidth, x0 = -HW * IN - 0.01, x1 = HW * IN + 0.01, y0 = PANEL.bottomWL * IN / cL - 0.01, y1 = (PANEL.topWL + 0.3) * IN / cL;
    const clip = (x, y) => {
      const b = x / IN, w = y * cL / IN;
      let m = Math.min(HW - Math.abs(b), w - PANEL.bottomWL, panelTopWL(b) - w) * IN;
      m = Math.min(m, 4 * MM - coverSd(x, y));
      m = Math.min(m, holeSd(x, y, unplated));
      m = Math.min(m, sdRoundRect(x - RADIO_BL * IN, y - (radioTop + radioBot) / 2 * IN / cL, (RADIO_HALF + 0.12) * IN, (radioTop - radioBot) / 2 * IN / cL, 0.1 * IN));
      return Math.min(m, shaftSd(x, y, 1));
    };
    const res = fixed.surface((x, y) => [x, y, 0], linspace(x0, x1, Math.round((x1 - x0) / step)), linspace(y0, y1, Math.round((y1 - y0) / step)), { mat: M("panelPaint"), clip });
    for (const loop of res.loops) fixed.rim(loop, loop.pts.length > 700 ? [[0, 0], [0.0006, -0.0004], [0.0012, -0.0016], [0.0012, -0.018]] : EDGE, { mat: M("panelPaint") });
    // The left panel's cover, proud of the sheet, with the holes of its instruments and of the left control wheel's shaft.
    const clipP = (x, y) => Math.min(coverSd(x, y), holeSd(x, y, plated), shaftSd(x, y, -1));
    const px0 = P.b0 * IN - 0.004, px1 = P.b1 * IN + 0.004, py0 = P.w0 * IN / cL - 0.004, py1 = P.w1 * IN / cL + 0.004;
    const rp = fixed.surface((x, y) => [x, y, PLATE_Z], linspace(px0, px1, Math.round((px1 - px0) / step)), linspace(py0, py1, Math.round((py1 - py0) / step)), { mat: M("panelPlate"), clip: clipP });
    for (const loop of rp.loops) fixed.rim(loop, EDGE, { mat: M("panelPlate") });
    // The cover's screws, and the spare hole's embossed cap.
    for (const [b, w] of [[-14.85, 15.2], [-11.3, 15.25], [-7.7, 12.0], [-0.05, 18.9], [-0.05, 15.25], [-0.05, 11.6], [-0.2, 8.8], [-7.4, 8.8], [-19.2, 8.9]]) screw(fixed, lp(b, w, PLATE_Z), 0.10 * IN, "anodisedBlack", b + w);
    lathe(fixed, lp(BLANK.bl, BLANK.wl, PLATE_Z), [[0.98 * R3 * IN, 0], [0.98 * R3 * IN, 0.8 * MM], [0.95 * R3 * IN, 1.2 * MM], [0.80 * R3 * IN, 1.2 * MM], [0.76 * R3 * IN, 0.5 * MM], [0.00001, 0.5 * MM]], M("panelPlate"), 56);
    // The sheet's own screws along its foot.
    for (const b of [-19.2, -14.5, -5.5, 0.2, 7.2, 12, 16.5, 19.2]) screw(fixed, lp(b, PANEL.bottomWL + 0.26, 0), 0.10 * IN, "anodisedBlack", b);
    // Where hands, keys and headset plugs hit it: paint gone in chips with corners, at the knobs, along the cover's edges, round the wheels' shafts and
    // under the radios; and two scars. (BL, WL, mm across, how long, its turn in radians.)
    [[-7.0, 15.30, 1.5, 1.6, 0.4], [-7.55, 15.48, 0.9, 1], [-3.75, 15.42, 1.8, 1.3, 2.2], [-3.35, 11.93, 1.3, 1.8, 0.2], [-4.45, 12.30, 1.0, 1], [-10.75, 11.95, 1.4, 1.5, 0.9], [-7.95, 10.35, 2.4, 1.5, 0.3], [-8.05, 11.45, 1.8, 2.2, 1.2], [-9.95, 11.65, 2.2, 1.7, 2.5],
      [0.12, 12.9, 1.8, 2.4, 1.57], [0.17, 14.55, 1.2, 3.2, 1.57], [0.10, 9.7, 2.4, 1.8, 1.45], [-0.45, 8.62, 1.6, 2.4, 0.05], [-4.2, 8.58, 1.8, 2.6, 0], [-6.9, 8.60, 1.2, 2.0, 0.1], [-11.6, 15.15, 1.1, 1.4, 1], [-0.5, 11.95, 1.5, 1.2, 0.8], [-14.6, 12.6, 1.5, 1.8, 1.4], [-15.1, 15.25, 1.3, 1.5, 0.2], [-4.35, 9.0, 1.0, 9, 0.35], [-7.15, 8.95, 0.7, 14, -0.5], [-0.25, 13.2, 0.7, 11, 1.3]]
      .forEach(([b, w, mm, long, turn = 0], k) => chip(fixed, lp(b, w, PLATE_Z), mm * MM, "panelBare", 40 + k * 5, { long, turn }));
    [[7.05, 15.4, 1.6, 2.4, 1.5], [7.2, 12.3, 1.3, 3, 1.57], [11.2, 12.8, 1.8, 1.8, 0.6], [14.6, 14.95, 1.5, 1.6, 0.3], [18.6, 11.9, 1.6, 2, 1.4], [8.0, 9.4, 1.3, 1.4, 1], [10.6, 10.2, 1.8, 1.5, 0.4]]
      .forEach(([b, w, mm, long, turn], k) => chip(fixed, lp(b, w, 0), mm * MM, "panelBare", 200 + k * 5, { long, turn }));
    // A strip of embossed label tape on the spare hole's cover, and an owner's notice under the altimeter, yellowed, one corner of it up.
    const sticker = (cell, b, w, z, hw, hh, turn, lift, mat, back) => {
      const c = lp(b, w, PLATE_Z + z * MM), at = (x, y, z) => [c[0] + (x * Math.cos(turn) - y * Math.sin(turn)) * IN, c[1] + (x * Math.sin(turn) + y * Math.cos(turn)) * IN, c[2] + z * MM], n = 6;
      const h = (x) => 0.25 + lift * Math.max(0, x / hw - 0.55) ** 2 * 5, uv = (x, y) => [...cellUV(cell, 0.5 + x / (2 * hw), 0.5 - y / (2 * hh)), 1, 1], rows = linspace(-hw, hw, n).map((x) => { const nn = unit3([-(h(x + 0.01) - h(x - 0.01)) * MM / (0.02 * IN), 0, 1]); return [-hh, hh].map((y) => fixed.v(at(x, y, h(x)), nn, M(mat), uv(x, y))); });
      for (let k = 0; k + 1 < rows.length; k++) fixed.quad(rows[k][0], rows[k + 1][0], rows[k + 1][1], rows[k][1]);
      for (const [p, q, nn] of [[[-hw, -hh], [hw, -hh], [0, -1, 0]], [[hw, -hh], [hw, hh], [1, 0, 0]]]) fixed.polygon([at(p[0], p[1], 0), at(q[0], q[1], 0), at(q[0], q[1], h(q[0])), at(p[0], p[1], h(p[0]))], nn, M(back));
    };
    sticker("tape", BLANK.bl - 0.05, BLANK.wl + 0.34, 0.5, 1.12, 0.19, -0.028, 0.0, "artPaper", "tapeRed");
    sticker("notice", -5.92, 15.24, 0, 1.18, 0.17, 0.014, 1.6, "artPaper", "panelDirt");
    // The control wheels' bushings (the shafts are the controls module's).
    for (const s of [-1, 1]) lathe(fixed, lp(s * YOKE.bl, YOKE.wl, s < 0 ? PLATE_Z : 0), [[0.95 * IN, 0], [0.95 * IN, 1.2 * MM], [0.88 * IN, 2.2 * MM], [0.64 * IN, 2.6 * MM], [0.62 * IN, -3 * MM]], M("bezelBlack"), 48);
    // The engine controls' panel nuts.
    for (const k of [KNOBS.carbHeat, KNOBS.throttle, KNOBS.mixture]) lathe(fixed, lp(k[0], k[1], 1 * MM), [[0.40 * IN, 0], [0.40 * IN, 1.6 * MM], [0.34 * IN, 2.2 * MM], [0.22 * IN, 2.2 * MM], [0.22 * IN, 0.4 * MM]], M("steel"), 6, { lod: false });
  });

  // ---- Printed plates and placards ----------------------------------------------------------------------------------------
  const plateZ = {};
  inF(fixed, () => {
    for (const [name, b0, w0, b1, w1, kind] of PLATES) {
      const onDoor = name === "placardLimits" || name === "plateMap", cx = (b0 + b1) / 2, cy = (w0 + w1) / 2;
      const zb = onDoor ? 1.6 * MM : cx < P.b1 && cy > P.w0 ? PLATE_Z : 0, t = kind === "overlay" ? 1.0 * MM : 0.6 * MM, c = lp((b0 + b1) / 2, (w0 + w1) / 2, zb), hx = (b1 - b0) / 2 * IN, hy = (w1 - w0) / 2 * IN / cL;
      fixed.prism(roundRect(hx, hy, kind === "overlay" ? 2.5 * MM : 1 * MM, 4), { frame: ZF(c), z0: 0, z1: t, top: false, bottom: false, mat: M(kind === "card" ? "artCard" : "bezelBlack") });
      artRect(fixed, c[0] - hx, c[1] - hy, c[0] + hx, c[1] + hy, zb + t, M(kind === "card" ? "artCard" : "artPlate"), name);
      plateZ[name] = zb + t;
      if (kind === "placard" && hx > 0.02 && hy > 0.007 && !onDoor) for (const s of [-1, 1]) screw(fixed, [c[0] + s * (hx - 2.2 * MM), c[1], zb + t], 1.3 * MM, "steelDark", s);
    }
  });

  // ---- Radio stack ----------------------------------------------------------------------------------------------------
  for (const [name, wl, h] of RADIOS) {
    const c = lp(RADIO_BL, wl, 0), hx = RADIO_HALF * IN, hy = h * 0.92 / 2 * IN / cL, zf = ({ audio: 3.2, navcom1: 4.6, navcom2: 7.2, adfRx: 2.6, xpdr: 5.6 }[name] ?? 4.5) * MM, q = IN, wins = radioWindows(name, h), Fn = radioFurniture(name, h);
    const X = (x) => c[0] + x * q, Y = (y) => c[1] + y * q;
    inF(fixed, () => {
      fixed.prism(roundRect(hx + 1.2 * MM, hy + 1.2 * MM, 2 * MM, 4), { frame: ZF(c), z0: -4 * MM, z1: zf, bevel: 0.8 * MM, top: false, mat: M("radioBlack") });
      const uv = (x, y) => cellUV(name, 0.5 + (x - c[0]) / (2 * hx), 0.5 - (y - c[1]) / (2 * hy));
      const clip = (x, y) => { let m = 1; for (const [a0, b0, a1, b1] of wins) m = Math.min(m, sdRoundRect(x - X((a0 + a1) / 2), y - Y((b0 + b1) / 2), (a1 - a0) / 2 * q, (b1 - b0) / 2 * q, 1.2 * MM)); return m; };
      const st = 0.004 / sq;
      const res = fixed.surface((x, y) => [x, y, zf], linspace(c[0] - hx, c[0] + hx, Math.round(2 * hx / st)), linspace(c[1] - hy, c[1] + hy, Math.max(4, Math.round(2 * hy / st))), { mat: M("artPlate"), uv, clip: wins.length ? clip : undefined });
      for (const loop of res.loops) fixed.rim(loop, [[0, 0], [0, -2.2 * MM]], { mat: M("bezelBlack") });
      for (const [a0, b0, a1, b1] of wins) {
        const f = [0.5 + a0 * q / (2 * hx), 0.5 - b1 * q / (2 * hy), 0.5 + a1 * q / (2 * hx), 0.5 - b0 * q / (2 * hy)];
        artRect(fixed, X(a0) - 1 * MM, Y(b0) - 1 * MM, X(a1) + 1 * MM, Y(b1) + 1 * MM, zf - 2.2 * MM, M(name === "navcom2" ? "artLitDim" : "artLit"), name, [f[0] - 1 * MM / (2 * hx), f[1] - 1 * MM / (2 * hy), f[2] + 1 * MM / (2 * hx), f[3] + 1 * MM / (2 * hy)]);
      }
      for (const [x, y, r, conc] of Fn.knobs) {
        knob(fixed, [X(x), Y(y), zf], r * q, 9 * MM, "knobBlack", 32);
        if (conc) { knob(fixed, [X(x), Y(y), zf + 9 * MM], r * q * 0.58, 7 * MM, "knobGrey", 24); fixed.rbox([X(x), Y(y) + r * q * 0.3, zf + 16 * MM], [0.35 * MM, r * q * 0.22, 0.15 * MM], 0.05 * MM, { mat: M("needleWhite"), segs: 1 }); }
        else fixed.rbox([X(x), Y(y) + r * q * 0.55, zf + 9 * MM], [0.4 * MM, r * q * 0.35, 0.15 * MM], 0.05 * MM, { mat: M("needleWhite"), segs: 1 });
      }
      for (const [x, y, w, hh, s] of Fn.buttons) {
        fixed.rbox([X(x) + 0.12 * MM * Math.sin(x * 50), Y(y) + 0.15 * MM * Math.sin(x * 77 + wl), zf + (0.75 + 0.35 * Math.sin(x * 33 + wl * 5)) * MM], [w / 2 * q, hh / 2 * q, 1.1 * MM], 0.6 * MM, { mat: M(s && Fn.light?.includes(s) ? "keyIvory" : Math.abs(Math.sin(x * 91 + y * 37 + wl) * 977) % 1 < 0.3 ? "buttonWorn" : "buttonGrey"), segs: 2 });
        // Its cap's print lies in the face's own cell, under the key, where nothing else shows it (c172-radios.js).
        if (Fn.caps) { const zt = zf + (1.86 + 0.35 * Math.sin(x * 33 + wl * 5)) * MM, ex = w / 2 - 0.045, ey = hh / 2 - 0.045, g = (xx, yy) => [0.5 + xx * q / (2 * hx), 0.5 - yy * q / (2 * hy)], p0 = g(x - ex, y + ey), p1 = g(x + ex, y - ey); artRect(fixed, X(x - ex), Y(y - ey), X(x + ex), Y(y + ey), zt, M("artPlate"), name, [p0[0], p0[1], p1[0], p1[1]]); }
        if (name === "audio" && (s === "COM 1" || s === "SPKR")) lathe(fixed, [X(x), Y(y), zf + 2 * MM], [[0.05 * q, 0], [0.04 * q, 0.3 * MM], [0.00001, 0.4 * MM]], M("postLamp"), 10);
      }
      // The tray's securing screw.
      screw(fixed, [c[0] + hx - 0.16 * q, c[1] - hy + 0.14 * q, zf], 0.055 * q, "steelDark", wl);
    });
    inF(glass, () => { for (const [a0, b0, a1, b1] of wins) glass.polygon([[X(a0), Y(b0), zf - 0.5 * MM], [X(a1), Y(b0), zf - 0.5 * MM], [X(a1), Y(b1), zf - 0.5 * MM], [X(a0), Y(b1), zf - 0.5 * MM]], [0, 0, 1], M("glass")); });
  }

  // ---- Switches, breakers, ignition, primer -------------------------------------------------------------------------------
  {
    const zs = plateZ.plateSwitch, hy = 0.44 * IN, hw = 0.27 * IN;
    const rocker = (name, b, wl, halfW, mat) => {
      const c = lp(b, wl, zs + 1.5 * MM);
      const p = mover(name, { hinge: { point: toB(c), axis: dirB([1, 0, 0]) }, input: "panel.sw." + name.replace(/^sw/, "").replace(/^./, (s) => s.toLowerCase()), map: [[0, 9 * DEG], [1, -9 * DEG]] });
      // The rocker's side profile (y up the face, z out), extruded across its width: a shallow V.
      const prof = ccw([[-hy, -1.5 * MM], [hy, -1.5 * MM], [hy, 3.2 * MM], [hy * 0.9, 3.8 * MM], [0, 1.9 * MM], [-hy * 0.9, 3.8 * MM], [-hy, 3.2 * MM]]);
      inF(p, () => p.prism(prof, { frame: { o: [c[0] - halfW, c[1], c[2]], x: [0, 1, 0], y: [0, 0, 1], z: [1, 0, 0] }, z0: 0, z1: 2 * halfW, bevel: 0.35 * MM, bevelSegs: 2, mat: M(mat) }));
    };
    inF(fixed, () => {
      SWITCHES.forEach(([, , b, wl]) => { const c = lp(b, wl, zs); fixed.prism(roundRect(hw + 1.4 * MM, hy + 1.6 * MM, 1.2 * MM, 3), { frame: ZF(c), z0: 0, z1: 1.3 * MM, bevel: 0.4 * MM, bevelSegs: 1, mat: M("bezelBlack") }); });
    });
    for (const [name, , b, wl] of SWITCHES) {
      if (name === "master") { rocker("swMasterAlt", b - 0.137, wl, hw / 2 - 0.15 * MM, "rockerRed"); rocker("swMasterBat", b + 0.137, wl, hw / 2 - 0.15 * MM, "rockerRed"); }
      else rocker("sw" + name[0].toUpperCase() + name.slice(1), b, wl, hw, "rockerWhite");
    }
    inF(fixed, () => {
      for (const row of BREAKER_ROWS) row.items.forEach(([, amps], k) => {
        const c = lp(row.b0 + k * row.pitch, row.wl, zs), r = 0.165 * IN;
        lathe(fixed, c, [[0.27 * IN, 0], [0.27 * IN, 1.6 * MM], [0.2 * IN, 2.0 * MM], [0.2 * IN, 0.2 * MM]], M("steelDark"), 6, { lod: false });
        lathe(fixed, c, [[r, 1 * MM], [r, 4.2 * MM], [r * 1.0, 4.2 * MM], [r, 5.6 * MM], [r * 0.9, 6.2 * MM]], M("knobBlack"), 20);
        lathe(fixed, [c[0], c[1], c[2] + 4.25 * MM], [[r * 1.012, 0], [r * 1.012, 0.9 * MM]], M("needleWhite"), 20);   // the white band that shows when it has tripped
        const i = [5, 10, 15].indexOf(amps), q0 = cellUV("amps", (i + 0.5) / 3, 0.5), ex = (ATLAS.cells.amps.u1 - ATLAS.cells.amps.u0) / 6 * 0.9, ey = (ATLAS.cells.amps.v1 - ATLAS.cells.amps.v0) / 2 * 0.9;
        const n = 16, cv = fixed.v([c[0], c[1], c[2] + 6.2 * MM], [0, 0, 1], M("artPlate"), [q0[0], q0[1], 1, 1]), ring = Array.from({ length: n + 1 }, (_, j) => { const a = 2 * Math.PI * j / n; return fixed.v([c[0] + r * 0.9 * Math.cos(a), c[1] + r * 0.9 * Math.sin(a), c[2] + 6.2 * MM], [0, 0, 1], M("artPlate"), [q0[0] + ex * Math.cos(a), q0[1] - ey * Math.sin(a), 1, 1]); });
        for (let j = 0; j < n; j++) fixed.tri(cv, ring[j], ring[j + 1]);
      });
      // Ignition: the switch's bezel and lock cylinder; the key is its own part.
      const ci = lp(IGNITION.bl, IGNITION.wl, zs);
      lathe(fixed, ci, [[0.56 * IN, 0], [0.56 * IN, 1.5 * MM], [0.50 * IN, 2.6 * MM], [0.30 * IN, 3.0 * MM], [0.30 * IN, 2.2 * MM]], M("steel"), 40);
      // Primer: a locking plunger.
      const cp = lp(PRIMER.bl, PRIMER.wl, zs);
      lathe(fixed, cp, [[0.30 * IN, 0], [0.30 * IN, 2 * MM], [0.17 * IN, 2.6 * MM], [0.17 * IN, 22 * MM]], M("steel"), 6, { lod: false });
      knob(fixed, [cp[0], cp[1], cp[2] + 20 * MM], 0.31 * IN, 0.55 * IN);
      // Panel and radio light dimmers: concentric.
      const cd = lp(DIMMER.bl, DIMMER.wl, plateZ.plateEngine);
      knob(fixed, cd, 0.36 * IN, 9 * MM); knob(fixed, [cd[0], cd[1], cd[2] + 9 * MM], 0.21 * IN, 8 * MM, "knobGrey");
      fixed.rbox([cd[0], cd[1] + 0.2 * IN, cd[2] + 9 * MM], [0.4 * MM, 0.12 * IN, 0.15 * MM], 0.05 * MM, { mat: M("needleWhite"), segs: 1 });
    });
    const ci = lp(IGNITION.bl, IGNITION.wl, zs + 2.2 * MM);
    const key = mover("ignitionKey", hingeZ(ci, "panel.ignition"));
    inF(key, () => {
      lathe(key, ci, [[0.29 * IN, 0], [0.29 * IN, 1.6 * MM], [0.25 * IN, 2.2 * MM], [0.00001, 2.2 * MM]], M("chrome"), 28);
      // The key's bow, standing out of the lock, in the plane of the pointer's direction (+y at "L").
      key.prism(roundRect(0.42 * IN, 0.36 * IN, 0.14 * IN, 5, [0, 0.55 * IN]), { frame: { o: [ci[0] - 1 * MM, ci[1], ci[2]], x: [0, 0, 1], y: [0, 1, 0], z: [1, 0, 0] }, z0: 0, z1: 2 * MM, bevel: 0.5 * MM, bevelSegs: 2, mat: M("steel") });
      key.rbox([ci[0], ci[1], ci[2] + 0.12 * IN], [0.9 * MM, 0.13 * IN, 0.12 * IN], 0.3 * MM, { mat: M("steel"), segs: 1 });
    });
  }

  // ---- Flap selector and indicator, on the engine controls' overlay ------------------------------------------------------------
  {
    const z = plateZ.plateEngine, yU = FLAP.upWL * IN / cL, yF = FLAP.fullWL * IN / cL, travel = yF - yU;
    inF(fixed, () => {
      const slot = (b, hw) => fixed.rbox([b * IN, (yU + yF) / 2, z + 0.05 * MM], [hw, Math.abs(travel) / 2 + 4 * MM, 0.1 * MM], 0.05 * MM, { mat: M("cavity"), segs: 1 });
      slot(FLAP.leverBL, 2.2 * MM); slot(FLAP.pointerBL, 1.3 * MM);
      // The gate: a raised guard with a notch at each detent.
      for (const [, wl] of FLAP.detents) fixed.rbox([FLAP.leverBL * IN + 4.2 * MM, wl * IN / cL, z + 0.05 * MM], [2.2 * MM, 1.6 * MM, 0.1 * MM], 0.05 * MM, { mat: M("cavity"), segs: 1 });
      fixed.prism(ccw([[FLAP.leverBL * IN + 7 * MM, yU + 7 * MM], [FLAP.leverBL * IN + 9 * MM, yU + 7 * MM], [FLAP.leverBL * IN + 9 * MM, yF - 7 * MM], [FLAP.leverBL * IN + 7 * MM, yF - 7 * MM]]), { frame: ZF([0, 0, z]), z0: 0, z1: 5 * MM, bevel: 0.6 * MM, mat: M("bezelBlack") });
    });
    const lever = mover("flapLever", { slide: { axis: dirB([0, 1, 0]) }, input: "controls.flaps", gain: travel, clamp: [Math.min(0, travel), Math.max(0, travel)] });
    inF(lever, () => {
      const c = [FLAP.leverBL * IN, yU, z];
      lever.rbox([c[0], c[1], c[2] + 13 * MM], [1.1 * MM, 2.2 * MM, 13 * MM], 0.4 * MM, { mat: M("steel"), segs: 1 });
      // The knob: a slab shaped like a flap's section, as the type's is.
      lever.prism(ccw([[-0.62 * IN, 0], [-0.5 * IN, 0.14 * IN], [-0.1 * IN, 0.19 * IN], [0.62 * IN, 0.03 * IN], [0.62 * IN, -0.03 * IN], [-0.1 * IN, -0.19 * IN], [-0.5 * IN, -0.14 * IN]]), { frame: { o: [c[0] - 0.22 * IN, c[1], c[2] + 34 * MM], x: [0, 0, -1], y: [0, 1, 0], z: [1, 0, 0] }, z0: 0, z1: 0.44 * IN, bevel: 1.2 * MM, bevelSegs: 3, mat: M("rockerWhite") });
    });
    const ptr = mover("flapPointer", { slide: { axis: dirB([0, 1, 0]) }, input: "panel.flapPointer", gain: travel, clamp: [Math.min(0, travel), Math.max(0, travel)] });
    inF(ptr, () => ptr.rbox([FLAP.pointerBL * IN, yU, z + 0.6 * MM], [2.6 * MM, 0.9 * MM, 0.5 * MM], 0.2 * MM, { mat: M("needleWhite"), segs: 1 }));
  }

  // ---- The right side: map compartment, hour meter, cabin controls, jacks, socket, ELT, annunciator ---------------
  inF(fixed, () => {
    const D = MAP_DOOR, cd = lp((D.b0 + D.b1) / 2, (D.w0 + D.w1) / 2, 0), hx = (D.b1 - D.b0) / 2 * IN, hy = (D.w1 - D.w0) / 2 * IN / cL;
    fixed.rbox([cd[0], cd[1], 0.02 * MM], [hx + 1.5 * MM, hy + 1.5 * MM, 0.1 * MM], 0.05 * MM, { mat: M("cavity"), segs: 1 });   // the gap round the door
    fixed.prism(roundRect(hx, hy, D.r * IN, 6), { frame: ZF(cd), z0: 0, z1: 1.6 * MM, bevel: 0.6 * MM, bevelSegs: 2, mat: M("panelPaint") });
    fixed.tube([[cd[0] - hx + 6 * MM, cd[1] - hy - 0.5 * MM, 1.2 * MM], [cd[0] + hx - 6 * MM, cd[1] - hy - 0.5 * MM, 1.2 * MM]], 1.6 * MM, { segs: 10, mat: M("steelDark") });   // piano hinge
    const cl = lp(D.latch[0], D.latch[1], 1.6 * MM);
    lathe(fixed, cl, [[0.34 * IN, 0], [0.34 * IN, 1 * MM], [0.30 * IN, 1.8 * MM], [0.16 * IN, 2.2 * MM], [0.16 * IN, 6 * MM], [0.27 * IN, 7 * MM], [0.27 * IN, 9.5 * MM], [0.2 * IN, 10.5 * MM], [0.00001, 10.5 * MM]], M("chrome"), 28);
    // Hour meter: a small case with a window.
    const H = HOUR_METER, ch = lp((H.b0 + H.b1) / 2, (H.w0 + H.w1) / 2, 0), hhx = (H.b1 - H.b0) / 2 * IN, hhy = (H.w1 - H.w0) / 2 * IN / cL;
    fixed.prism(roundRect(hhx, hhy, 2.5 * MM, 4), { frame: ZF(ch), z0: 0, z1: 2.4 * MM, bevel: 0.7 * MM, bevelSegs: 2, top: false, mat: M("bezelBlack") });
    artRect(fixed, ch[0] - hhx + 0.7 * MM, ch[1] - hhy + 0.7 * MM, ch[0] + hhx - 0.7 * MM, ch[1] + hhy - 0.7 * MM, 2.4 * MM, M("artPlate"), "hourMeter");
    for (const s of [-1, 1]) screw(fixed, [ch[0] + s * (hhx - 3 * MM), ch[1] - hhy + 3 * MM, 2.4 * MM], 1.3 * MM, "steelDark", s);
    // Cabin heat and cabin air: push-pull knobs.
    for (const [, b, w] of CABIN_KNOBS) { const c = lp(b, w, plateZ.plateCabin); lathe(fixed, c, [[0.36 * IN, 0], [0.36 * IN, 1.6 * MM], [0.16 * IN, 2.2 * MM], [0.16 * IN, 14 * MM]], M("steel"), 6, { lod: false }); knob(fixed, [c[0], c[1], c[2] + 12 * MM], 0.42 * IN, 0.6 * IN); }
    // Alternate static source: a small pull knob.
    { const c = lp(ALT_STATIC.bl, ALT_STATIC.wl, plateZ.plateEngine); lathe(fixed, c, [[0.28 * IN, 0], [0.28 * IN, 1.5 * MM], [0.12 * IN, 2 * MM], [0.12 * IN, 9 * MM]], M("steel"), 6, { lod: false }); knob(fixed, [c[0], c[1], c[2] + 8 * MM], 0.26 * IN, 0.42 * IN, "rockerRed"); }
    // Microphone and headphone jacks.
    for (const [, b, w] of JACKS) { const c = lp(b, w, plateZ.plateCabin); lathe(fixed, c, [[0.27 * IN, 0], [0.27 * IN, 1.4 * MM], [0.2 * IN, 2.0 * MM], [0.15 * IN, 2.0 * MM], [0.15 * IN, -6 * MM]], M("steel"), 6, { lod: false }); disc(fixed, [c[0], c[1], c[2] - 5 * MM], 0.15 * IN, M("cavity"), 12); }
    // The 12 V socket with its cap.
    { const c = lp(SOCKET.bl, SOCKET.wl, plateZ.plateCabin); lathe(fixed, c, [[0.52 * IN, 0], [0.52 * IN, 1.5 * MM], [0.46 * IN, 2.4 * MM], [0.40 * IN, 2.4 * MM], [0.40 * IN, 1 * MM]], M("chrome"), 32); knob(fixed, [c[0], c[1], c[2] + 1 * MM], 0.39 * IN, 9 * MM); }
    // ELT remote: a toggle and a lamp on its placard.
    { const z = plateZ.plateElt, c = lp(ELT.b1 - 0.95, (ELT.w0 + ELT.w1) / 2, z); lathe(fixed, c, [[0.16 * IN, 0], [0.16 * IN, 1.5 * MM], [0.1 * IN, 2 * MM], [0.1 * IN, 3 * MM]], M("steel"), 6, { lod: false }); fixed.tube([[c[0], c[1], c[2] + 2 * MM], [c[0], c[1] - 2.5 * MM, c[2] + 11 * MM]], (t) => 1.1 * MM + t * 0.5 * MM, { segs: 10, mat: M("chrome"), caps: "round" });
      lathe(fixed, lp(ELT.b0 + 0.95, (ELT.w0 + ELT.w1) / 2 + 0.12, z), [[0.09 * IN, 0], [0.09 * IN, 1 * MM], [0.06 * IN, 2 * MM], [0.00001, 2.3 * MM]], M("annunciatorRed"), 14); }
    // Low-voltage warning lamp.
    { const c = lp(ANNUNCIATOR.bl + 0.55, ANNUNCIATOR.wl, plateZ.plateLowVolt); lathe(fixed, c, [[0.2 * IN, 0], [0.2 * IN, 1.2 * MM], [0.16 * IN, 1.8 * MM], [0.15 * IN, 1.8 * MM]], M("bezelBlack"), 20); lathe(fixed, c, [[0.15 * IN, 1.2 * MM], [0.13 * IN, 2.6 * MM], [0.07 * IN, 3.3 * MM], [0.00001, 3.5 * MM]], M("annunciatorRed"), 20); }
    // Post lights: a hooded lamp on a stem; the slit faces down the panel.
    for (const [b, w] of POST_LIGHTS) {
      const c = lp(b, w, PLATE_Z);
      lathe(fixed, c, [[0.17 * IN, 0], [0.17 * IN, 1.2 * MM], [0.13 * IN, 1.8 * MM], [0.13 * IN, 13 * MM]], M("bezelBlack"), 16);
      lathe(fixed, [c[0], c[1], c[2] + 13 * MM], [[0.11 * IN, 0], [0.11 * IN, 1.4 * MM]], M("postLamp"), 16);
      lathe(fixed, [c[0], c[1], c[2] + 14.4 * MM], [[0.15 * IN, 0], [0.15 * IN, 3 * MM], [0.12 * IN, 4 * MM], [0.00001, 4.2 * MM]], M("bezelBlack"), 16);
    }
  });

  // Overhead console. Seat the housing against the headliner, with the speaker
  // on the cabin face and the red flood in its forward edge.
  {
    const at = (x, y, z) => fromPage(atPage(FLOOD.fs + x, z, FLOOD.wl + y));
    fixed.rbox(at(3.2, 0.62, 0), [3.4 * IN, 0.65 * IN, 2.1 * IN], 0.006, { mat: M("bezelBlack") });
    const grille = { origin: at(3.75, -0.03, 0), axis: [0, -1, 0], segs: 48 };
    fixed.lathe([[0.046, -0.001], [0.046, 0.001], [0.044, 0.003], [0.041, 0.003], [0.04, 0.001]],
      { ...grille, mat: M("plasticBlack") });
    fixed.lathe([[0.04, 0.001], [0, 0.001]], { ...grille, mat: M("cavity") });
    for (let i = -9; i <= 9; i++) {
      const dx = i * 0.004;
      fixed.rbox(at(3.75 + dx / IN, -0.03 - 0.002 / IN, 0), [0.0011, 0.001, Math.sqrt(0.041 ** 2 - dx ** 2)],
        0.0006, { mat: M("plasticBlack"), segs: 1 });
    }
    for (const x of [0.35, 6.05]) for (const z of [-1.6, 1.6]) {
      fixed.lathe([[0.003, 0], [0.003, 0.0016], [0.001, 0.002], [0, 0.001]],
        { origin: at(x, -0.03, z), axis: grille.axis, mat: M("steelDark"), segs: 14 });
    }
    const q = FLOOD.pos(), d = FLOOD.dir();
    fixed.lathe([[0.55 * IN, 0], [0.55 * IN, 1.5 * MM], [0.42 * IN, 2.5 * MM], [0.00001, 2.8 * MM]], { origin: q, axis: d, segs: 20, mat: M("floodLens") });
  }

  // ---- The magnetic compass on the glareshield's crown ---------------------------------------------------------------------
  {
    const cc = fromPage(atPage(COMPASS.fs, COMPASS.bl, COMPASS.wl)), FC = { o: cc, x: [0, 0, 1], y: [0, 1, 0], z: [-1, 0, 0] };
    const hx = COMPASS.half[1] * IN, hy = COMPASS.half[2] * IN, hz = COMPASS.half[0] * IN, wx = 0.98 * IN, wy = 0.50 * IN, rd = 1.12 * IN;
    const standWL = glareWL(COMPASS.fs, COMPASS.bl);
    fixed.within(FC, () => {
      fixed.prism(roundRect(hx, hy, 9 * MM, 6), { frame: ZF([0, 0, 0]), z0: -hz, z1: hz, bevel: 3 * MM, bevelSegs: 3, top: false, mat: M("compassCase") });
      const uv = (x, y) => cellUV("compassFace", 0.5 + x / (2 * hx), 0.5 - y / (2 * hy));
      const res = fixed.surface((x, y) => [x, y, hz], linspace(-hx, hx, Math.round(28 * sq)), linspace(-hy, hy, Math.round(22 * sq)), { mat: M("artPlate"), uv, clip: (x, y) => Math.min(sdRoundRect(x, y - 1 * MM, wx, wy, 4 * MM), -sdRoundRect(x, y, hx, hy, 9 * MM)) });
      for (const loop of res.loops) fixed.rim(loop, [[0, 0], [0, -3 * MM]], { mat: M("bezelBlack") });
      // Inside: a dark bowl behind the card.
      fixed.surface((a, y) => [1.2 * IN * Math.sin(a), y, hz - 4 * MM - 1.25 * IN * Math.cos(a) * 0.9], linspace(-1.5, 1.5, 12), linspace(-hy, hy, 2), { mat: M("cavity"), flip: true });
      // The case's walls, seen from inside: without them the window looked out through the case.
      for (const s of [-1, 1]) {
        fixed.polygon([[s * (hx - 2 * MM), -hy, hz - 1 * MM], [s * (hx - 2 * MM), hy, hz - 1 * MM], [s * (hx - 2 * MM), hy, -hz], [s * (hx - 2 * MM), -hy, -hz]].slice()[s > 0 ? "slice" : "reverse"](), [-s, 0, 0], M("barrelMatte"));
        fixed.polygon([[-hx, s * (hy - 2 * MM), hz - 1 * MM], [-hx, s * (hy - 2 * MM), -hz], [hx, s * (hy - 2 * MM), -hz], [hx, s * (hy - 2 * MM), hz - 1 * MM]].slice()[s > 0 ? "slice" : "reverse"](), [0, -s, 0], M("barrelMatte"));
        // The yoke it hangs in: an ear up each side with its thumb screw, joined under the case.
        fixed.rbox([s * (hx + 1.2 * MM), -0.35 * IN, -2 * MM], [1.1 * MM, 0.95 * IN, 0.34 * IN], 0.8 * MM, { mat: M("panelPaint"), segs: 2 });
        fixed.lathe([[0.17 * IN, 0], [0.17 * IN, 3 * MM], [0.13 * IN, 4 * MM], [0.00001, 4.2 * MM]], { origin: [s * (hx + 2.2 * MM), 0.18 * IN, -2 * MM], axis: [s, 0, 0], segs: 16, mat: M("steelDark") });
      }
      fixed.rbox([0, -hy - 1.2 * MM, -2 * MM], [hx + 2.2 * MM, 1.1 * MM, 0.34 * IN], 0.8 * MM, { mat: M("panelPaint"), segs: 2 });
      // The window's raised rim.
      { const n = 40, ring = Array.from({ length: n + 1 }, (_, k) => { const a = 2 * Math.PI * k / n, c = Math.cos(a), t = Math.sin(a), e = 0.42; return [(wx + 1.4 * MM) * Math.sign(c) * Math.abs(c) ** e, 1 * MM + (wy + 1.4 * MM) * Math.sign(t) * Math.abs(t) ** e, hz + 0.2 * MM]; }); fixed.tube(ring, 0.9 * MM, { segs: 6, mat: M("bezelBlack"), caps: "none" }); }
      // Four screws hold the front plate on, one of them another sort; its corners are where a clipboard hits it.
      for (const [sx, sy, m] of [[-1, 1, "screwZinc"], [1, 1, "screwDull"], [-1, -1, "screwDull"], [1, -1, "screwZinc"]]) screw(fixed, [sx * (hx - 3.6 * MM), sy * (hy - 3.6 * MM), hz], 1.7 * MM, m, sx + 2 * sy);
      [[-0.80, 0.99, 1.3, 2.2, 0], [0.62, 0.985, 0.9, 1.6, 0], [0.985, 0.35, 1.0, 2.4, 1.57], [-0.985, -0.2, 0.8, 1.8, 1.57]].forEach(([x, y, mm, long, turn], k) => chip(fixed, [x * hx * 0.985, y * hy * 0.985, hz], mm * MM, "panelBare", 300 + 5 * k, { long, turn }));
      // The lubber line and the two compensator screws.
      fixed.rbox([0, 1 * MM, hz - 2.2 * MM], [0.25 * MM, wy, 0.2 * MM], 0.05 * MM, { mat: M("needleWhite"), segs: 1 });
      for (const s of [-1, 1]) screw(fixed, [s * 0.5 * IN, -hy + 4.5 * MM, hz], 2.2 * MM, "brass", s);
      // The mount: a stalk down to the glareshield, and its foot.
      fixed.tube([[0, -hy + 2 * MM, -2 * MM], [0, (standWL - COMPASS.wl) * IN - 2 * MM, -2 * MM]], 0.42 * IN, { segs: 16, mat: M("bezelBlack"), caps: "none" });
      fixed.lathe([[0.9 * IN, 0], [0.9 * IN, 2 * MM], [0.5 * IN, 5 * MM], [0.42 * IN, 5 * MM]], { origin: [0, (standWL - COMPASS.wl) * IN - 1 * MM, -2 * MM], axis: [0, 1, 0], segs: 24, mat: M("bezelBlack") });
    });
    // The bowl's front is a lens full of kerosene: it stands out 3 mm in the middle, so what it mirrors is bent.
    glass.within(FC, () => { const nx = 8, ny = 5, bow = (x, y) => (1 - x * x) * (1 - y * y), id = Array.from({ length: ny + 1 }, (_, j) => Array.from({ length: nx + 1 }, (_, i) => { const x = 2 * i / nx - 1, y = 2 * j / ny - 1; return glass.v([x * wx, 1 * MM + y * wy, hz + (3 * bow(x, y) - 0.8) * MM], unit3([6 * MM * x * (1 - y * y) / wx, 6 * MM * y * (1 - x * x) / wy, 1]), M("glass")); })); for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) glass.quad(id[j][i], id[j][i + 1], id[j + 1][i + 1], id[j + 1][i]); });
    // The card: a drum about the vertical axis; the heading that faces aft is the one read. A point of the drum at
    // angle a from aft (towards the right) carries heading -a, so headings fall to the right, as art.js draws the strip.
    const card = mover("compassCard", { hinge: { point: cc, axis: [0, 1, 0] }, input: "instruments.compass", gain: DEG });
    const zc = hz - 4 * MM - rd;   // the drum's axis: its front just behind the window
    card.within(FC, () => card.surface((a, y) => [rd * Math.sin(a), y, zc + rd * Math.cos(a)], linspace(-2 * Math.PI, 0, Math.round(64 * sq)), linspace(1 * MM - 0.46 * IN, 1 * MM + 0.46 * IN, 2),
      { mat: M("artFace"), uv: (a, y) => cellUV("compassStrip", 1 + a / (2 * Math.PI), 0.5 - (y - 1 * MM) / (0.92 * IN)) }));
    // The card's hinge is the drum's own axis (in B).
    card.opts.anim.hinge.point = toFrame(FC, [0, 0, zc]);
  }
}
