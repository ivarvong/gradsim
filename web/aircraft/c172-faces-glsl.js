// The Cessna's instrument faces per fragment: `Face instrument(int id, vec2 q)` gives the reflectance of the face at
// unit-disc position q (x right, y up) for the state in u_i (c172-faces.js instrumentState). Printed marks come from
// the single-channel atlas u_faces; pointers, cards' turns, arcs and flags are exact functions of q, antialiased over
// the pixel's own footprint, so they are sharp at any distance. Nothing here emits light: a face is paint and is lit
// by the cabin like any other surface.
import { asiAngle, tachAngle, tcTilt } from "../panel.js";
import { C172P, ENGINE } from "../instruments.js";
import { CELLS, GRID, MARGIN, DUAL, OIL_T, OIL_P, SUCTION, oilTFraction, oilPFraction, AI_PITCH, CDI_FULL, STRIP_PAD, KOLLSMAN, STATE_VEC4 } from "./c172-faces.js";

const RAD = Math.PI / 180;
const f = (x) => { const s = Number(x).toFixed(5); return s.includes(".") ? s : s + ".0"; };

/** Instrument ids (the mesh's face attribute). */
export const INST = { asi: 0, attitude: 1, alt: 2, tc: 3, dg: 4, vsi: 5, tach: 6, fuel: 7, oil: 8, amm: 9, suction: 10, clock: 11, cdi: 12, compass: 13, cdi2: 14 };

export const FACES_GLSL = `
uniform highp sampler2D u_faces;
uniform vec4 u_i[${STATE_VEC4}];
struct Face { vec3 albedo; float rough; };
const vec3 INK = vec3(0.82, 0.81, 0.77), DIAL = vec3(0.012, 0.012, 0.013);
const vec3 GREEN = vec3(0.04, 0.36, 0.07), YELLOW = vec3(0.78, 0.58, 0.03), RED = vec3(0.62, 0.02, 0.015), ORANGE = vec3(0.85, 0.33, 0.02);
const vec3 SKYBLUE = vec3(0.07, 0.25, 0.62), EARTH = vec3(0.20, 0.10, 0.035);
const float TAU = 6.28318530718;
float g_w;                                   // the pixel's footprint in face units
float fill(float d) { return clamp(0.5 - d / g_w, 0.0, 1.0); }
float soft(float d, float blur) { return clamp(0.5 - d / (g_w + blur), 0.0, 1.0); }
/** Printed ink of atlas cell c at face position q. */
float ink(int c, vec2 q) {
  vec2 cell = vec2(float(c % ${GRID}), float(c / ${GRID}));
  vec2 uv = (cell + 0.5 + clamp(q, -1.0 / ${f(MARGIN)}, 1.0 / ${f(MARGIN)}) * vec2(0.5, -0.5) * ${f(MARGIN)}) / ${f(GRID)};
  return texture(u_faces, uv, -0.55).r;
}
/** q turned so that the card's bearing a (radians) stands at 12 o'clock. */
vec2 turn(vec2 q, float a) { float c = cos(a), s = sin(a); return vec2(q.x * c + q.y * s, -q.x * s + q.y * c); }
float clockAngle(vec2 q) { float a = atan(q.x, q.y); return a < 0.0 ? a + TAU : a; }
/** Signed distance to a tapered pointer from the pivot along clock angle a: tail behind, half widths w0 to w1, a point. */
float pointer(vec2 q, float a, float tail, float len, float w0, float w1) {
  vec2 d = vec2(sin(a), cos(a));
  float t = dot(q, d), x = abs(q.x * d.y - q.y * d.x);
  float w = mix(w0, w1, clamp(t / len, 0.0, 1.0));
  float tip = len * 0.90;
  if (t > tip) w *= max(0.0, 1.0 - (t - tip) / (len - tip));
  return max(x - w, max(t - len, -t - tail));
}
float sdSeg(vec2 p, vec2 a, vec2 b) { vec2 pa = p - a, ba = b - a; return length(pa - ba * clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0)); }
/** A band of the ring r0..r1 between clock angles a0..a1 (radians, a0 < a1, no wrap through 12). */
float arc(vec2 q, float r0, float r1, float a0, float a1) {
  float r = length(q), a = clockAngle(q);
  return fill(max(max(r0 - r, r - r1), max(a0 - a, a - a1) * r));
}
/** A needle over a face: its shadow falls a little down and right, then the needle. */
vec3 needle(vec3 col, vec2 q, float a, float tail, float len, float w0, float w1, vec3 paint) {
  col *= 1.0 - 0.55 * soft(pointer(q - vec2(0.022, -0.030), a, tail, len, w0, w1), 0.03);
  return mix(col, paint, fill(pointer(q, a, tail, len, w0, w1)));
}
vec3 hub(vec3 col, vec2 q, float r) {
  col *= 1.0 - 0.5 * soft(length(q - vec2(0.015, -0.02)) - r, 0.03);
  return mix(col, vec3(0.02), fill(length(q) - r));
}
vec3 dualGauge(vec3 col, vec2 q, float sx, float frac) {
  vec2 p = q - vec2(sx * ${f(DUAL.pivotX)}, ${f(DUAL.pivotY)});
  float a = (frac * 2.0 - 1.0) * ${f(DUAL.swing)};
  float d = max(pointer(p, a, -0.30, ${f(DUAL.length)}, 0.030, 0.012), -0.36 - q.y);
  float sh = max(pointer(p - vec2(0.02, -0.028), a, -0.30, ${f(DUAL.length)}, 0.030, 0.012), -0.36 - q.y);
  col *= 1.0 - 0.5 * soft(sh, 0.03);
  return mix(col, INK, fill(d));
}
/** A coloured mark on a dual gauge's scale: fractions f0..f1 of the swing about the side's pivot. */
float dualArc(vec2 q, float sx, float f0, float f1) {
  vec2 p = q - vec2(sx * ${f(DUAL.pivotX)}, ${f(DUAL.pivotY)});
  float r = length(p), a = atan(p.x, p.y) / ${f(DUAL.swing)} * 0.5 + 0.5;
  return fill(max(max(1.215 - r, r - 1.275), max(f0 - a, a - f1) * r * ${f(2 * DUAL.swing)}));
}
Face instrument(int id, vec2 q) {
  g_w = max(length(fwidth(q)) * 0.7071, 1e-4);
  float r = length(q);
  vec3 col = DIAL; float rough = 0.55;
  if (id == ${INST.asi}) {
    col = mix(col, INK, ink(${CELLS.asi}, q));
    col = mix(col, INK, arc(q, 0.885, 0.925, ${f(asiAngle(C172P.vs0) * RAD)}, ${f(asiAngle(C172P.vfe) * RAD)}));
    col = mix(col, GREEN, arc(q, 0.925, 0.985, ${f(asiAngle(C172P.vs1) * RAD)}, ${f(asiAngle(C172P.vno) * RAD)}));
    col = mix(col, YELLOW, arc(q, 0.925, 0.985, ${f(asiAngle(C172P.vno) * RAD)}, ${f(asiAngle(C172P.vne) * RAD)}));
    col = mix(col, RED, arc(q, 0.80, 0.985, ${f(asiAngle(C172P.vne) * RAD - 0.016)}, ${f(asiAngle(C172P.vne) * RAD + 0.016)}));
    col = needle(col, q, u_i[0].x, 0.20, 0.80, 0.040, 0.014, INK);
    col = hub(col, q, 0.085);
  } else if (id == ${INST.attitude}) {
    // The horizon: world up in face axes turns against the bank; the horizon line drops as the nose rises.
    float b = u_i[0].z, pitch = u_i[0].y;
    vec2 up = vec2(-sin(b), cos(b)), rt = vec2(up.y, -up.x);
    float t = dot(q, up) + pitch * ${f(AI_PITCH)}, s = dot(q, rt);
    bool sphere = r < 0.76;
    float h = sphere ? t : dot(q, up);
    col = mix(EARTH, SKYBLUE, fill(-h));
    col = mix(col, INK, fill(abs(h) - 0.008));
    if (sphere) {
      // Pitch ladder: every 5 degrees to 20, the tens long.
      float k = t / ${f(5 * AI_PITCH)}, n = clamp(floor(k + 0.5), -4.0, 4.0);
      float half_ = mod(abs(n), 2.0) < 0.5 ? 0.20 : 0.10;
      if (n != 0.0) col = mix(col, INK, fill(max(abs(t - n * ${f(5 * AI_PITCH)}) - 0.007, abs(s) - half_)));
      // The bezel's shadow on the sphere, which sits behind the ring.
      col *= 1.0 - 0.45 * smoothstep(0.62, 0.76, r);
    } else {
      // The bank ring turns with the horizon: marks at 10, 20, 30, 60 and 90 degrees each side, a triangle at zero.
      float a = atan(-s, dot(q, up));                // angle from the ring's zero, left positive
      float aa = abs(a) / ${f(RAD)};
      float m = 1e3;
      m = min(m, max(abs(aa - 10.0), 0.0) - 0.9); m = min(m, abs(aa - 20.0) - 0.9);
      float longs = min(abs(aa - 30.0), min(abs(aa - 60.0), abs(aa - 90.0))) - 1.5;
      float mark = max(m * ${f(RAD)} * r, max(0.86 - r, r - 0.98));
      mark = min(mark, max(longs * ${f(RAD)} * r, max(0.80 - r, r - 0.98)));
      mark = min(mark, max(abs(a) * r - (0.98 - r) * 0.55, 0.80 - r));
      if (dot(q, up) > 0.0) col = mix(col, INK, fill(mark));
      col *= 1.0 - 0.25 * smoothstep(0.84, 0.76, r);
    }
    // Fixed to the case: the bank pointer under the ring's zero, and the miniature aircraft.
    float ptr = max(abs(q.x) - (0.76 - q.y) * 0.5, 0.64 - q.y);
    float mini = min(max(abs(abs(q.x) - 0.33) - 0.15, abs(q.y) - 0.020), length(q) - 0.035);
    mini = min(mini, max(abs(abs(q.x) - 0.18) - 0.018, abs(q.y + 0.035) - 0.05));
    float sh = min(max(abs(abs(q.x - 0.015) - 0.33) - 0.15, abs(q.y + 0.03) - 0.020), length(q - vec2(0.015, -0.03)) - 0.035);
    col *= 1.0 - 0.5 * soft(sh, 0.03);
    col = mix(col, ORANGE, max(fill(ptr), fill(mini)));
    rough = 0.45;
  } else if (id == ${INST.alt}) {
    col = mix(col, INK, ink(${CELLS.alt}, q));
    // The Kollsman window at 3 o'clock: the drum's scale behind an opening, the setting under the index.
    vec2 wq = q - vec2(0.62, 0.0);
    float win = max(abs(wq.x) - 0.20, abs(wq.y) - 0.085);
    if (win < 0.0) {
      float v = u_i[1].x + wq.x / 0.20 * 0.14;
      float row = clamp(floor((v - ${f(KOLLSMAN.start)}) / ${f(KOLLSMAN.step)}), 0.0, ${f(KOLLSMAN.rows - 1)});
      float u = (v - (${f(KOLLSMAN.start)} + row * ${f(KOLLSMAN.step)} - ${f(KOLLSMAN.over)})) / ${f(KOLLSMAN.step + 2 * KOLLSMAN.over)};
      vec2 cell = vec2(float(${CELLS.strips % GRID}), float(${Math.floor(CELLS.strips / GRID)}));
      vec2 uv = (cell + vec2(clamp(u, 0.0, 1.0), (4.0 + row + 0.5 - wq.y / 0.085 * 0.46) / 16.0)) / ${f(GRID)};
      vec2 du = vec2(0.14 / 0.20 / ${f(KOLLSMAN.step + 2 * KOLLSMAN.over)} / ${f(GRID)}, 0.46 / 0.085 / 16.0 / ${f(GRID)});
      float lod = log2(max(max(length(dFdx(q) * du), length(dFdy(q) * du)) * float(textureSize(u_faces, 0).x), 1.0));
      col = mix(vec3(0.004), INK, textureLod(u_faces, uv, lod).r);
      col = mix(col, INK, fill(max(abs(wq.x) - 0.006, abs(wq.y - 0.07) - 0.02)));
      col *= 1.0 - 0.6 * smoothstep(0.03, 0.0, -win);
    }
    float ft = u_i[0].w;
    float a100 = fract(ft / 1000.0) * TAU, a1k = fract(ft / 10000.0) * TAU, a10k = ft / 100000.0 * TAU;
    // The ten-thousands pointer: a hairline with a triangle at the rim.
    vec2 d10 = vec2(sin(a10k), cos(a10k));
    float t10 = dot(q, d10), x10 = abs(q.x * d10.y - q.y * d10.x);
    float tri = max(x10 - (0.97 - t10) * 0.5, 0.84 - t10);
    col = mix(col, INK, max(fill(max(x10 - 0.008, max(t10 - 0.90, -t10))), fill(tri)));
    col = needle(col, q, a1k, 0.0, 0.50, 0.075, 0.050, INK);
    col = needle(col, q, a100, 0.16, 0.86, 0.030, 0.012, INK);
    col = hub(col, q, 0.07);
  } else if (id == ${INST.tc}) {
    col = mix(col, INK, ink(${CELLS.tc}, q));
    // The miniature aircraft seen from behind, banking with the rate of turn.
    vec2 p = turn(q, -u_i[1].y);
    float wing = max(abs(p.x) - 0.74, abs(p.y) - mix(0.045, 0.018, abs(p.x) / 0.74));
    float body = min(length(p) - 0.105, max(abs(p.x) - 0.016, max(-p.y, p.y - 0.26)));
    body = min(body, max(abs(p.x) - 0.20, abs(p.y - 0.20) - 0.014));
    float d = min(wing, body);
    vec2 ps = turn(q - vec2(0.02, -0.028), -u_i[1].y);
    float ds = min(max(abs(ps.x) - 0.74, abs(ps.y) - mix(0.045, 0.018, abs(ps.x) / 0.74)), length(ps) - 0.105);
    col *= 1.0 - 0.5 * soft(ds, 0.03);
    col = mix(col, INK, fill(d));
    // The inclinometer: a curved glass tube, its two cage lines, and the ball where the apparent vertical puts it.
    const vec2 C = vec2(0.0, 0.92); const float RT = 1.30;
    vec2 tq = q - C; float tr = length(tq), ta = atan(tq.x, -tq.y);
    float tube = max(abs(tr - RT) - 0.085, abs(ta) - 0.36);
    vec3 glassy = vec3(0.50, 0.50, 0.46) * (0.75 + 0.5 * smoothstep(0.085, -0.02, tr - RT + 0.03));
    col = mix(col, glassy, fill(tube));
    col = mix(col, vec3(0.02), fill(max(abs(abs(ta) * RT - 0.105) - 0.010, abs(tr - RT) - 0.085)));
    float ba = u_i[1].z * 0.27;
    col = mix(col, vec3(0.015), fill(length(tq - RT * vec2(sin(ba), -cos(ba))) - 0.080));
  } else if (id == ${INST.dg}) {
    vec2 cq = turn(q / 0.90, u_i[1].w);
    if (r < 0.90) col = mix(col, INK, ink(${CELLS.card}, cq));
    else {
      // The case's fixed marks every 45 degrees and the lubber triangle.
      float a = clockAngle(q), sect = abs(fract(a / ${f(Math.PI / 4)} + 0.5) - 0.5) * ${f(Math.PI / 4)} * r;
      col = mix(col, INK, fill(max(sect - 0.012, max(0.92 - r, r - 0.99))));
      col = mix(col, INK, fill(max(abs(q.x) - (0.99 - q.y) * 0.6, 0.90 - q.y)));
    }
    // The aircraft outline, fixed, nose up.
    float pl = min(sdSeg(q, vec2(0.0, -0.40), vec2(0.0, 0.44)), sdSeg(vec2(abs(q.x), q.y), vec2(0.0, 0.12), vec2(0.36, -0.02)));
    pl = min(pl, sdSeg(vec2(abs(q.x), q.y), vec2(0.0, -0.33), vec2(0.13, -0.38)));
    col = mix(col, ORANGE, fill(pl - 0.014));
  } else if (id == ${INST.vsi}) {
    col = mix(col, INK, ink(${CELLS.vsi}, q));
    col = needle(col, q, u_i[2].x, 0.18, 0.82, 0.040, 0.014, INK);
    col = hub(col, q, 0.085);
  } else if (id == ${INST.tach}) {
    col = mix(col, INK, ink(${CELLS.tach}, q));
    float a = clockAngle(q) + (q.x > 0.0 && q.y < 0.0 ? 0.0 : 0.0);
    // The scale runs through 12 o'clock: measure from 7:30.
    float sweep = mod(a - ${f(225 * RAD)} + TAU, TAU), rr = r;
    float g0 = ${f((tachAngle(ENGINE.green[0]) - 225) * RAD)}, g1 = ${f((tachAngle(ENGINE.green[1]) - 225) * RAD)};
    col = mix(col, GREEN, fill(max(max(0.925 - rr, rr - 0.985), max(g0 - sweep, sweep - g1) * rr)));
    col = mix(col, RED, fill(max(max(0.80 - rr, rr - 0.985), (abs(sweep - g1) - 0.016) * rr)));
    col = needle(col, q, u_i[2].y, 0.18, 0.80, 0.040, 0.014, INK);
    col = hub(col, q, 0.085);
  } else if (id == ${INST.fuel} || id == ${INST.oil}) {
    bool fuel = id == ${INST.fuel};
    col = mix(col, INK, ink(fuel ? ${CELLS.fuel} : ${CELLS.oil}, q));
    if (fuel) {
      col = mix(col, RED, max(dualArc(q, -1.0, -0.03, 0.03), dualArc(q, 1.0, -0.03, 0.03)));
      col = dualGauge(col, q, -1.0, u_i[2].z); col = dualGauge(col, q, 1.0, u_i[2].w);
    } else {
      col = mix(col, GREEN, dualArc(q, -1.0, ${f(oilTFraction(OIL_T.green[0]))}, ${f(oilTFraction(OIL_T.green[1]))}));
      col = mix(col, RED, dualArc(q, -1.0, ${f(oilTFraction(OIL_T.red))}, ${f(oilTFraction(OIL_T.red) + 0.03)}));
      col = mix(col, GREEN, dualArc(q, 1.0, ${f(oilPFraction(OIL_P.green[0]))}, ${f(oilPFraction(OIL_P.green[1]))}));
      col = mix(col, RED, max(dualArc(q, 1.0, ${f(oilPFraction(OIL_P.redLo) - 0.015)}, ${f(oilPFraction(OIL_P.redLo) + 0.015)}), dualArc(q, 1.0, ${f(oilPFraction(OIL_P.redHi) - 0.015)}, ${f(oilPFraction(OIL_P.redHi) + 0.015)})));
      col = dualGauge(col, q, -1.0, u_i[3].x); col = dualGauge(col, q, 1.0, u_i[3].y);
    }
  } else if (id == ${INST.amm} || id == ${INST.suction}) {
    bool amm = id == ${INST.amm};
    col = mix(col, INK, ink(amm ? ${CELLS.amm} : ${CELLS.suction}, q));
    if (!amm) {
      float a = atan(q.x, q.y);
      col = mix(col, GREEN, fill(max(max(0.87 - r, r - 0.95), max(${f((SUCTION.green[0] - 5) / 2 * 60 * RAD)} - a, a - ${f((SUCTION.green[1] - 5) / 2 * 60 * RAD)}) * r)));
    }
    col = needle(col, q, amm ? u_i[3].z : u_i[3].w, 0.16, 0.80, 0.045, 0.016, INK);
    col = hub(col, q, 0.10);
  } else if (id == ${INST.clock}) {
    col = mix(col, INK, ink(${CELLS.clock}, q));
    col = needle(col, q, u_i[4].x, 0.10, 0.46, 0.050, 0.030, INK);
    col = needle(col, q, u_i[4].y, 0.12, 0.76, 0.036, 0.018, INK);
    col = needle(col, q, u_i[4].z, 0.20, 0.82, 0.012, 0.008, ORANGE);
    col = hub(col, q, 0.06);
  } else if (id == ${INST.cdi} || id == ${INST.cdi2}) {
    // NAV 2 has no simulated receiver. Leave its flag in view.
    bool live = id == ${INST.cdi};
    if (r > 0.60) {
      col = mix(col, INK, ink(${CELLS.card}, turn(q, live ? u_i[5].z : 0.0)));
      col = mix(col, INK, fill(max(abs(q.x) - (q.y - 0.56) * 0.6, q.y - 0.68)));
    } else {
      vec2 p = q;
      col = mix(vec3(0.02), INK, ink(${CELLS.cdi}, p));
      // TO / FROM: a triangle up or down; a striped flag when there is no signal.
      vec2 fq = p - vec2(0.42, -0.36);
      float box = max(abs(fq.x) - 0.13, abs(fq.y) - 0.11);
      float flag = live ? u_i[5].y : 0.0;
      vec3 fc = vec3(0.01);
      if (flag < 0.5) fc = mix(RED, INK, step(0.5, fract((fq.x + fq.y) * 9.0)));
      else if (flag < 2.5) { float sgn = flag < 1.5 ? 1.0 : -1.0; fc = mix(fc, INK, fill(max(abs(fq.x) - (0.07 - fq.y * sgn) * 0.8, -fq.y * sgn - 0.07))); }
      col = mix(col, fc, fill(box));
      // Match the physical head. The localizer bar pivots 0.9 radii
      // above centre. Its crossing at y=0 must read the actual deviation.
      // The GS bar translates vertically. Both share the printed dot scale.
      float dev = live ? u_i[5].x * ${f(CDI_FULL)} : 0.0;
      vec2 axis = normalize(vec2(dev, -0.9));
      vec2 pivot = vec2(0.0, 0.9);
      vec2 a = pivot + 0.26 * axis, b = pivot + 1.50 * axis;
      float nd = sdSeg(p, a, b) - 0.014;
      col *= 1.0 - 0.5 * soft(sdSeg(p - vec2(0.02, -0.03), a, b) - 0.014, 0.04);
      col = mix(col, INK, fill(nd));
      float gs = u_i[5].w;
      if (live && gs < 2.0) col = mix(col, INK, fill(abs(p.y + gs * ${f(CDI_FULL)}) - 0.014));
      col *= 1.0 - 0.4 * smoothstep(0.55, 0.60, r);
    }
  } else if (id == ${INST.compass}) {
    // The card seen from behind through the window: figures to the right of the lubber line are smaller headings.
    float xw = clamp(q.x, -1.0, 1.0);
    float deg = u_i[4].w / ${f(RAD)} - asin(xw * 0.94) / ${f(RAD)} * 0.62;
    float u = ${f(STRIP_PAD)} + (1.0 - fract(deg / 360.0)) * ${f(1 - 2 * STRIP_PAD)};   // the strip is drawn with headings falling to the right, so its figures read
    vec2 cell = vec2(float(${CELLS.strips % GRID}), float(${Math.floor(CELLS.strips / GRID)}));
    vec2 uv = (cell + vec2(u, (0.5 - q.y * 0.44) * 0.25)) / ${f(GRID)};
    float fp = max(length(dFdx(q)), length(dFdy(q))) * 0.62 * 54.0 / 360.0 * ${f(1 - 2 * STRIP_PAD)} / ${f(GRID)} * float(textureSize(u_faces, 0).x);
    col = mix(vec3(0.006), INK, textureLod(u_faces, uv, log2(max(fp, 1.0))).r);
    col *= sqrt(max(1.0 - xw * xw * 0.75, 0.0));
    col = mix(col, INK, fill(abs(q.x) - 0.012));
    rough = 0.4;
  }
  return Face(col, rough);
}
`;
