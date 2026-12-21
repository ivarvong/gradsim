// The Cessna 172P's instrument faces for the 3D cockpit (aircraft/c172-cockpit.js).
//
// What is printed on a dial (ticks, figures, legends) is drawn once, white on black, into one single-channel atlas with
// a full mip chain, and never touched again. Everything that moves (pointers, the horizon, the heading card's turn, the
// ball, flags, the Kollsman drum) and everything coloured (range arcs, red lines) is evaluated per fragment in the
// shader from the numbers `instrumentState` packs here, so a needle is exact at any size and nothing is uploaded in
// flight. The mapping from a reading to a pointer angle is the 2D panel's own (panel.js asiAngle, vsiAngle, tachAngle,
// tcTilt), so both panels agree, and test/cockpit.test.mjs checks them against the readings.
//
// Angles are clock angles: radians clockwise from 12 o'clock, seen from the pilot. Face coordinates: the unit disc,
// x right, y up.
import { asiAngle, vsiAngle, tachAngle, tcTilt } from "../panel.js";
import { C172P, ENGINE, SETTING } from "../instruments.js";

const RAD = Math.PI / 180;

/** Atlas cells, 4 x 4. A face's unit radius is MARGIN of the half cell, so filtering never reaches a neighbour. */
export const CELLS = { asi: 0, alt: 1, tc: 2, card: 3, vsi: 4, tach: 5, fuel: 6, oil: 7, amm: 8, suction: 9, clock: 10, cdi: 11, strips: 12, labels: 13, radio: 14 };
export const GRID = 4, MARGIN = 0.94;

// ---- Scales that only the 3D faces have -------------------------------------------------------------------------

/** Dual indicators (fuel, oil): each pointer swings about its own pivot from -SWING at the scale's start to +SWING. */
export const DUAL = { swing: 38 * RAD, pivotY: -0.62, pivotX: 0.50, length: 1.08 };
/** Fuel quantity: 0 to 21.5 US gal usable a side [POH section 2: 43 gal total, 40 usable in the standard tanks; the
 * gauge's F mark is the full standard tank]. Returns the pointer's fraction of scale, 0 at E. */
export const FUEL_FULL_GAL = 21.5;
export const fuelFraction = (gal) => Math.max(-0.04, Math.min(1.04, gal / FUEL_FULL_GAL));
/** Oil temperature: scale 75 to 245 deg F (green 100-245, red line 245 [POH section 2]). */
export const OIL_T = { lo: 75, hi: 245, green: [100, 245], red: 245 };
export const oilTFraction = (f) => Math.max(-0.04, Math.min(1.04, (f - OIL_T.lo) / (OIL_T.hi - OIL_T.lo) * 0.9));
/** Oil pressure: scale 0 to 115 psi (red 25, green 60-90, red 115 [POH section 2]). */
export const OIL_P = { hi: 115, green: [60, 90], redLo: 25, redHi: 115 };
export const oilPFraction = (psi) => Math.max(-0.04, Math.min(1.04, psi / OIL_P.hi * 0.92));
/** Ammeter: zero at 12 o'clock, 60 A at 60 degrees either side (charge clockwise). */
export const ammAngle = (amps) => Math.max(-66, Math.min(66, amps)) * RAD;
/** Suction: 3 to 7 in. Hg over 120 degrees centred on 12 o'clock; green arc 4.5 to 5.4 [POH section 2, 172P]. */
export const SUCTION = { lo: 3, hi: 7, green: [4.5, 5.4] };
export const suctionAngle = (inHg) => (Math.max(2.6, Math.min(7.2, inHg)) - 5) / 2 * 60 * RAD;
/**
 * Suction is not in the core's snapshot; the vacuum pump's failure is. ESTIMATE: an engine-driven dry pump behind a
 * relief valve holds about 5 in. Hg from a fast idle up, and less below (linear from 0 at rest to the regulated value
 * at 1,000 RPM); nothing with the pump failed.
 */
export const suctionEstimate = (rpm, failed) => (failed ? 0 : 5.0 * Math.max(0, Math.min(1, rpm / 1000)));
/** The ball: degrees of apparent slip to its travel in the tube, -1..1 (the tube's stops at 12 degrees, CHOSEN as the
 * 2D panel's). */
export const ballTravel = (deg) => Math.max(-1, Math.min(1, deg / 12));
/** Attitude indicator: the horizon moves this fraction of the face radius per degree of pitch (CHOSEN: 25 degrees
 * reaches 0.62 of the radius, the edge of the sphere's opening). */
export const AI_PITCH = 0.62 / 25;
/** Course deviation: full scale is five dots, at 0.52 of the face radius. */
export const CDI_FULL = 0.52;

// The receiver uses 1 for a valid localizer. A localizer has no TO/FROM.
export function navFlag(nav) {
  if (!nav?.valid) return 0;
  if (nav.mode === "ILS") return 3;
  return nav.flag === 0 ? 1 : nav.flag === 1 ? 2 : 0;
}

/** The altimeter's three pointers for an indicated altitude in feet: [hundreds, thousands, ten-thousands], radians. */
export function altimeterAngles(ft) {
  const turn = 2 * Math.PI;
  return [ft / 1000 % 1 * turn, ft / 10000 % 1 * turn, ft / 100000 * turn].map((a) => (a % turn + turn) % turn);
}

/** Uniform layout: STATE_VEC4 vec4s (see the shader's names in c172-cockpit.js). */
export const STATE_VEC4 = 7;
/**
 * Everything the faces show, from the panel's readings (instruments.js readPanel), the systems' (readSystems, or
 * null), the nav reading (nav.js, or null) and the clock (a Date, UTC shown). Writes `out` (Float32Array 4 * STATE_VEC4).
 */
export function instrumentState(r, sys, date, out = new Float32Array(4 * STATE_VEC4)) {
  const rd = r ?? {};
  const powered = sys ? sys.volts >= 18 : true;
  out[0] = asiAngle(rd.airspeed ?? 0) * RAD;
  out[1] = rd.pitch ?? 0;                                  // degrees, nose up positive
  out[2] = (rd.bank ?? 0) * RAD;                           // right wing down positive
  out[3] = rd.altitude ?? 0;                               // feet
  out[4] = rd.setting ?? SETTING.standard / 100;           // in. Hg
  out[5] = tcTilt(rd.turnRate ?? 0) * RAD;
  out[6] = ballTravel(rd.ball ?? 0);
  out[7] = (rd.heading ?? 0) * RAD;
  out[8] = vsiAngle(rd.vsi ?? 0) * RAD;
  out[9] = tachAngle(rd.rpm ?? 0) * RAD;
  // The fuel gauges and the oil temperature gauge are electric: they fall to the bottom of the scale with a dead bus.
  out[10] = powered && sys ? fuelFraction(sys.fuelGal[0]) : -0.04;
  out[11] = powered && sys ? fuelFraction(sys.fuelGal[1]) : -0.04;
  out[12] = powered && sys ? oilTFraction(sys.oilF) : -0.04;
  out[13] = sys ? oilPFraction(sys.oilPsi) : -0.04;
  out[14] = ammAngle(sys ? sys.amps : 0);
  out[15] = suctionAngle(suctionEstimate(rd.rpm ?? 0, sys ? sys.failed.includes("vacuum") : false));
  const t = date instanceof Date && Number.isFinite(date.getTime()) ? date : new Date(0);
  const sec = t.getUTCSeconds() + t.getUTCMilliseconds() / 1000, min = t.getUTCMinutes() + sec / 60, hr = t.getUTCHours() % 12 + min / 60;
  out[16] = hr / 12 * 2 * Math.PI; out[17] = min / 60 * 2 * Math.PI; out[18] = Math.floor(sec) / 60 * 2 * Math.PI;
  out[19] = (rd.compass ?? rd.heading ?? 0) * RAD;
  const nav = rd.nav ?? null;
  out[20] = nav && nav.valid ? Math.max(-1.2, Math.min(1.2, nav.needle)) : 0;      // fraction of full scale, right positive
  out[21] = navFlag(nav);
  out[22] = (nav?.obs ?? 0) * RAD;
  out[23] = nav && nav.glideslopeValid ? Math.max(-1.2, Math.min(1.2, nav.glideslope)) : 9;   // 9: needle parked out of view
  out[24] = rd.flaps ?? 0;                                 // degrees, for the flap indicator
  out[25] = rd.trim ?? 0;                                  // -1..1, for the trim indicator
  out[26] = powered ? 1 : 0;
  out[27] = 0;
  return out;
}

// ---- The printed faces ------------------------------------------------------------------------------------------

const FONT = "Helvetica Neue, Helvetica, Arial, sans-serif";

/** Draw every face into a 2D context `c` whose canvas is GRID * S square. White on black. */
export function drawFaces(c, S) {
  c.fillStyle = "#000"; c.fillRect(0, 0, GRID * S, GRID * S);
  c.fillStyle = "#fff"; c.strokeStyle = "#fff"; c.lineCap = "butt"; c.textAlign = "center"; c.textBaseline = "middle";
  const R = S / 2 * MARGIN;
  const cell = (id, draw) => {
    const i = CELLS[id];
    c.save();
    c.beginPath(); c.rect((i % GRID) * S, Math.floor(i / GRID) * S, S, S); c.clip();
    c.translate((i % GRID + 0.5) * S, (Math.floor(i / GRID) + 0.5) * S);
    draw();
    c.restore();
  };
  const pol = (deg, r) => [Math.sin(deg * RAD) * r * R, -Math.cos(deg * RAD) * r * R];
  const tick = (deg, r0, r1, w) => { c.lineWidth = w * R; c.beginPath(); c.moveTo(...pol(deg, r0)); c.lineTo(...pol(deg, r1)); c.stroke(); };
  const text = (s, x, y, size, weight = 600, spacing = 0) => {
    c.font = `${weight} ${size * R}px ${FONT}`;
    if (spacing) c.letterSpacing = `${spacing * R}px`;
    c.fillText(s, x * R, -y * R);
    if (spacing) c.letterSpacing = "0px";
  };
  const at = (s, deg, r, size, weight = 700) => { const [x, y] = pol(deg, r); c.font = `${weight} ${size * R}px ${FONT}`; c.fillText(s, x, y); };
  /** A figure standing on the circle, its foot towards the centre (compass cards). */
  const radial = (s, deg, r, size) => { c.save(); c.rotate(deg * RAD); c.font = `700 ${size * R}px ${FONT}`; c.fillText(s, 0, -r * R); c.restore(); };

  cell("asi", () => {
    for (let v = 40; v <= 200; v += 5) tick(asiAngle(v), v % 10 ? 0.80 : 0.74, 0.875, v % 10 ? 0.016 : 0.026);
    for (let v = 40; v <= 200; v += 20) at(String(v), asiAngle(v), 0.57, v >= 100 ? 0.175 : 0.195);
    text("AIRSPEED", 0, 0.30, 0.085, 600, 0.008);
    text("KNOTS", 0, -0.34, 0.085, 600, 0.008);
  });
  cell("alt", () => {
    for (let k = 0; k < 50; k++) tick(k * 7.2, k % 5 ? 0.86 : 0.78, 0.96, k % 5 ? 0.016 : 0.028);
    for (let k = 0; k < 10; k++) at(String(k), k * 36, 0.62, 0.23);
    text("ALT", -0.30, 0.02, 0.10, 600, 0.01);
    text("100 FEET", 0, 0.36, 0.062, 600, 0.004);
    text("CALIBRATED", -0.30, -0.26, 0.045, 500); text("TO", -0.30, -0.32, 0.045, 500); text("20,000 FEET", -0.30, -0.38, 0.045, 500);
  });
  cell("tc", () => {
    // Level and standard-rate index marks, each side. The miniature aircraft's wing tip reaches radius 0.74.
    for (const s of [-1, 1]) {
      tick(s * 90, 0.76, 0.93, 0.07);
      tick(s * (90 + tcTilt(3)), 0.76, 0.93, 0.07);
    }
    text("L", -0.80, -0.50, 0.15, 700); text("R", 0.80, -0.50, 0.15, 700);
    text("TURN COORDINATOR", 0, 0.66, 0.072, 600, 0.004);
    text("2 MIN", 0, -0.70, 0.085, 700);
    text("NO PITCH", 0, -0.80, 0.052, 500); text("INFORMATION", 0, -0.87, 0.052, 500);
    text("D.C.", 0, 0.50, 0.055, 500); text("ELEC.", 0, 0.43, 0.055, 500);
  });
  cell("card", () => {
    for (let d = 0; d < 360; d += 5) tick(d, d % 10 ? 0.90 : 0.84, 0.99, d % 10 ? 0.016 : 0.026);
    const names = { 0: "N", 90: "E", 180: "S", 270: "W" };
    for (let d = 0; d < 360; d += 30) radial(names[d] ?? String(d / 10), d, 0.69, names[d] ? 0.23 : 0.20);
  });
  cell("vsi", () => {
    for (const s of [-1, 1]) {
      for (let v = 100; v <= 2000; v += v < 1000 ? 100 : 500) tick(vsiAngle(s * v), v % 500 ? 0.86 : 0.78, 0.96, v % 500 ? 0.016 : 0.026);
      for (const v of [500, 1000, 1500]) at(String(v / 100), vsiAngle(s * v), 0.62, 0.19);
    }
    tick(270, 0.74, 0.96, 0.03); at("0", 270, 0.60, 0.19);
    at("20", vsiAngle(2000) + 9, 0.62, 0.19);
    text("VERTICAL SPEED", 0.12, 0.20, 0.068, 600, 0.002);
    text("100 FEET PER MIN", 0.12, -0.20, 0.058, 500);
    text("UP", -0.34, 0.26, 0.085, 700); text("DN", -0.34, -0.26, 0.085, 700);
  });
  cell("tach", () => {
    for (let v = 0; v <= 3500; v += 100) tick(tachAngle(v), v % 500 ? 0.82 : 0.75, 0.91, v % 500 ? 0.016 : 0.026);
    for (let v = 0; v <= 3500; v += 500) at(String(v / 100), tachAngle(v), 0.58, 0.18);
    text("RPM", 0, 0.34, 0.11, 700, 0.01);
    text("X 100", 0, 0.22, 0.07, 600);
    text("HOURS", 0, -0.56, 0.06, 500);
  });
  // The dual indicators: two short scales side by side, each swept by a pointer pivoted below the face.
  const dual = (title, left, right, marksL, marksR) => {
    for (const [sx, marks, name] of [[-1, marksL, left], [1, marksR, right]]) {
      const px = sx * DUAL.pivotX, py = DUAL.pivotY;
      for (const [frac, label, long] of marks) {
        const a = (frac * 2 - 1) * DUAL.swing, dx = Math.sin(a), dy = Math.cos(a);
        c.lineWidth = (long ? 0.03 : 0.016) * R; c.beginPath();
        c.moveTo((px + dx * (long ? 1.02 : 1.08)) * R, -(py + dy * (long ? 1.02 : 1.08)) * R); c.lineTo((px + dx * 1.20) * R, -(py + dy * 1.20) * R); c.stroke();
        if (label) text(label, px + dx * 1.36, py + dy * 1.36, 0.12, 700);
      }
      text(name, sx * 0.50, -0.80, 0.105, 700, 0.004);
    }
    text(title, 0, -0.48, 0.085, 600);
    c.lineWidth = 0.012 * R; c.beginPath(); c.moveTo(0, -0.86 * R); c.lineTo(0, 0.70 * R); c.stroke();
  };
  cell("fuel", () => dual("FUEL QTY", "LEFT", "RIGHT",
    [[0, "E", true], [0.25, "", false], [0.5, "½", true], [0.75, "", false], [1, "F", true]],
    [[0, "E", true], [0.25, "", false], [0.5, "½", true], [0.75, "", false], [1, "F", true]]));
  cell("oil", () => dual("OIL", "TEMP", "PRESS",
    [[oilTFraction(100), "", true], [oilTFraction(170), "", false], [oilTFraction(245), "", true]],
    [[oilPFraction(0), "0", true], [oilPFraction(25), "", false], [oilPFraction(60), "", true], [oilPFraction(90), "", true], [oilPFraction(115), "", false]]));
  cell("amm", () => {
    for (let a = -60; a <= 60; a += 10) tick(a, a % 30 ? 0.84 : 0.76, 0.95, a % 30 ? 0.016 : 0.03);
    at("60", -60, 0.56, 0.20); at("0", 0, 0.56, 0.20); at("60", 60, 0.56, 0.20);
    text("−", -0.44, 0.02, 0.26, 700); text("+", 0.44, 0.02, 0.26, 700);
    text("AMPERES", 0, -0.46, 0.11, 600, 0.004);
  });
  cell("suction", () => {
    for (let v = 30; v <= 70; v += 5) tick((v / 10 - 5) / 2 * 60, v % 10 ? 0.84 : 0.76, 0.95, v % 10 ? 0.016 : 0.03);
    for (let v = 3; v <= 7; v++) at(String(v), (v - 5) / 2 * 60, 0.56, 0.20);
    text("SUCTION", 0, -0.40, 0.12, 600, 0.004);
    text("INCHES OF MERCURY", 0, -0.56, 0.065, 500);
  });
  cell("clock", () => {
    for (let k = 0; k < 60; k++) tick(k * 6, k % 5 ? 0.88 : 0.80, 0.96, k % 5 ? 0.012 : 0.03);
    for (let k = 1; k <= 12; k++) at(String(k), k * 30, 0.62, 0.20);
  });
  cell("cdi", () => {
    // The deviation scale: a centre ring and five dots each side; the glideslope's dots down the middle.
    c.lineWidth = 0.014 * R; c.beginPath(); c.arc(0, 0, 0.07 * R, 0, 2 * Math.PI); c.stroke();
    for (const s of [-1, 1]) for (let i = 1; i <= 5; i++) {
      c.beginPath(); c.arc(s * i / 5 * CDI_FULL * R, 0, 0.022 * R, 0, 2 * Math.PI); c.fill();
      if (i % 2 === 0 || i === 5) { c.beginPath(); c.arc(0, s * i / 5 * CDI_FULL * R, 0.018 * R, 0, 2 * Math.PI); c.fill(); }
    }
    text("NAV", -0.36, 0.34, 0.075, 600); text("GS", 0.36, 0.34, 0.075, 600);
  });
  cell("strips", () => {
    // Row 0 (top quarter): the magnetic compass's card, 360 degrees across the cell less a wrapped margin each end.
    // Sixteenths 4..11: the Kollsman drum, 28.0 to 31.1 in eight overlapping rows.
    const x0 = -S / 2, y0 = -S / 2;
    const names = { 0: "N", 90: "E", 180: "S", 270: "W" };
    const cw = S * (1 - 2 * STRIP_PAD), cx = (deg) => x0 + S * STRIP_PAD + (1 - deg / 360) * cw;   // headings fall to the right, as on the card seen from behind
    for (let d = -30; d <= 390; d += 5) {
      const x = cx(d), h = d % 10 ? 0.10 : 0.16;
      c.fillRect(x - S * 0.0025, y0 + S * 0.01, S * 0.005, S * h * 0.6);
      if (d % 30 === 0) { const dd = (d + 360) % 360; c.font = `700 ${S * 0.085}px ${FONT}`; c.fillText(names[dd] ?? String(dd / 10), x, y0 + S * 0.175, S * 0.046); }
    }
    for (let row = 0; row < KOLLSMAN.rows; row++) {
      const yTop = y0 + S * (4 + row) / 16, yMid = yTop + S / 32;
      for (let h = Math.round((KOLLSMAN.start + row * KOLLSMAN.step - KOLLSMAN.over) * 50); h <= Math.round((KOLLSMAN.start + (row + 1) * KOLLSMAN.step + KOLLSMAN.over) * 50); h++) {
        const v = h / 50, u = (v - (KOLLSMAN.start + row * KOLLSMAN.step - KOLLSMAN.over)) / (KOLLSMAN.step + 2 * KOLLSMAN.over), x = x0 + u * S;
        const tenth = h % 5 === 0;
        c.fillRect(x - S * 0.002, yTop + S * 0.002, S * 0.004, S * (tenth ? 0.014 : 0.008));
        if (tenth) { c.font = `700 ${S * 0.042}px ${FONT}`; c.fillText(v.toFixed(1), x, yMid + S * 0.009); }
      }
    }
  });
}

/** The compass card's wrapped margin, as a fraction of the cell, and the Kollsman drum's rows (in. Hg). */
export const STRIP_PAD = 30 / 420;
export const KOLLSMAN = { start: 28.0, step: 0.3875, over: 0.15, rows: 8 };

/** The atlas as one channel: Uint8Array of (GRID * S)^2, or null where there is no 2D canvas (node). */
export function buildAtlas(S) {
  const N = GRID * S;
  const cv = typeof OffscreenCanvas !== "undefined" ? new OffscreenCanvas(N, N) : typeof document !== "undefined" ? Object.assign(document.createElement("canvas"), { width: N, height: N }) : null;
  if (!cv) return null;
  const c = cv.getContext("2d", { willReadFrequently: true });
  drawFaces(c, S);
  const rgba = c.getImageData(0, 0, N, N).data, out = new Uint8Array(N * N);
  for (let i = 0; i < out.length; i++) out[i] = rgba[i * 4 + 1];
  return out;
}

export { C172P, ENGINE };
