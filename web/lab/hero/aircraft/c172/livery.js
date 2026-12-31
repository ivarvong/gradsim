// The livery and the wear, as functions of position on the airframe (frame B), evaluated per pixel by render.js: no
// texture, so an edge is sharp at any distance. ORIGINAL to this repository (designed here; no maker's or operator's
// scheme, no trade dress): white overall; one deep blue band low along the fuselage that starts as a point behind the
// nose bowl, runs under the windows and rises along the tailcone, with a thin amber pinstripe riding above it; blue wing
// and tailplane tips and fin cap, each with the pinstripe; a matt black anti-glare panel on the cowl's deck. The
// registration N172GS is fictitious (the sim's own), 12 in high as 14 CFR 45.29 asks, on the tailcone above the band.
//
// Zones (Part.flags.z, set from the part's name in aircraft/index.js): 0 fuselage, cowl, doors; 1 wing, flaps,
// ailerons, struts; 2 tail surfaces; 3 landing gear fairings.

import { GEAR_DRAWN } from "../../../../aircraft/c172-geometry.js";
import { FIT } from "../../fit.js";
import { WING, at } from "./lines.js";

/** The line round the wheel fairings, height (B) at the main and the nose wheel: so far over where each tyre stands. */
export const FAIRING_LINE = { main: 0.215 - GEAR_DRAWN.main[2], nose: 0.186 - GEAR_DRAWN.nose[2] };
export const REGISTRATION = { text: "N172GS", x0: -1.92, x1: -3.20, height: 0.3048, above: 0.275 };
export const COLOURS = { blue: [0.012, 0.040, 0.150], amber: [0.72, 0.29, 0.025], black: [0.02, 0.02, 0.022] };
/** Where the exhaust leaves the cowl (B), for the soot trail: set from the engine module's stack. */
export const EXHAUST = [1.30, -0.76, 0.16];   // just aft of the tailpipe's mouth (engine.js EXHAUST: exit + 85 mm down and aft)
const f = (v) => Number(v).toFixed(5);
const v3 = (a) => `vec3f(${a.map(f).join(", ")})`;

/** The registration as a canvas: white on black, the whole string fitted to a 4096 x 1024 rectangle (0.3 mm a texel on the airframe). Typeset in code
 *  from strokes (a plain block capital alphabet drawn here, so no font file or system font decides the look). */
export function drawRegistration() {
  const W = FIT.registration, H = W / 4, c = new OffscreenCanvas(W, H), x = c.getContext("2d");
  x.fillStyle = "#000"; x.fillRect(0, 0, W, H);
  x.strokeStyle = "#fff"; x.lineCap = "butt"; x.lineJoin = "miter"; x.miterLimit = 4;
  // 14 CFR 45.29: characters two-thirds as wide as high (except 1: one sixth; M, W: as wide as high), strokes one
  // sixth of the height, spaced a quarter of the character width.
  const h = H * 0.86, w = h * 2 / 3, t = h / 6, gap = w / 4, y0 = (H - h) / 2;
  const G = {
    N: [[[0, 1], [0, 0], [1, 1], [1, 0]]],
    "1": [[[0.5, 0], [0.5, 1]]],
    "7": [[[0, 0], [1, 0], [0.38, 1]]],
    "2": [[[0, 0.26], [0, 0.12], [0.14, 0], [0.86, 0], [1, 0.12], [1, 0.40], [0, 0.86], [0, 1], [1, 1]]],
    G: [[[1, 0.26], [1, 0.12], [0.86, 0], [0.14, 0], [0, 0.12], [0, 0.88], [0.14, 1], [0.86, 1], [1, 0.88], [1, 0.56], [0.52, 0.56]]],
    S: [[[1, 0.24], [1, 0.12], [0.86, 0], [0.14, 0], [0, 0.12], [0, 0.40], [0.14, 0.5], [0.86, 0.5], [1, 0.60], [1, 0.88], [0.86, 1], [0.14, 1], [0, 0.88], [0, 0.76]]],
  };
  const widths = [...REGISTRATION.text].map((ch) => (ch === "1" ? t : w));
  const total = widths.reduce((s, v) => s + v, 0) + gap * (widths.length - 1);
  let px = (W - total) / 2;
  x.lineWidth = t;
  [...REGISTRATION.text].forEach((ch, k) => {
    const cw = widths[k], iw = cw - t, ih = h - t;
    for (const path of G[ch] ?? []) {
      x.beginPath();
      path.forEach(([u, v], j) => { const X = ch === "1" ? px + cw / 2 : px + t / 2 + u * iw, Y = y0 + t / 2 + v * ih; if (j) x.lineTo(X, Y); else x.moveTo(X, Y); });
      // Stroke ends square and flush with the character's box.
      x.lineCap = ch === "1" ? "square" : "butt"; x.stroke();
    }
    px += cw + gap;
  });
  c.aspect = total / h;   // drawn width over height, for the shader's rectangle
  c.fill = [total / W, h / H];
  return c;
}

export const LIVERY_WGSL = /* wgsl */`
struct Livery { rgb: vec3f, a: f32, matte: f32 }
// The fuselage band's centre height and half width at body station x.
fn bandOf(x: f32) -> vec2f {
  let aft = sat((-0.9 - x) / 3.9);
  let yc = -0.250 + 0.022 * x + 0.385 * pow(aft, 1.55);
  let hw = 0.082 * smoothstep(2.12, 1.05, x) * (1.0 - 0.52 * smoothstep(-1.2, -4.4, x));
  return vec2f(yc, hw);
}
fn livery(p: vec3f, n: vec3f, zone: f32, aa: f32) -> vec4f {
  let blue = ${v3(COLOURS.blue)}; let amber = ${v3(COLOURS.amber)};
  var c = vec4f(0.0);
  if (zone < 0.5) {
    if (abs(n.z) > 0.28 || n.y < -0.2) {
      let b = bandOf(p.x);
      // The band wraps under the belly aft of the firewall (a blue keel), as a point at the nose.
      let d = abs(p.y - b.x) - b.y;
      let under = smoothstep(aa, -aa, p.y - (b.x + b.y)) * step(p.x, 2.12) * step(n.y, 0.35);
      let band = max(smoothstep(aa, -aa, d), under * step(b.y, 1.0) * step(0.004, b.y));
      c = mix(c, vec4f(blue, 1.0), band * step(abs(n.z), 2.0));
      let e = abs(p.y - (b.x + b.y + 0.030)) - 0.0085;
      c = mix(c, vec4f(amber, 1.0), smoothstep(aa, -aa, e) * step(0.004, b.y) * step(0.28, abs(n.z)));
      // The registration, read from outside on either side.
      let x0 = ${f(REGISTRATION.x0)}; let x1 = ${f(REGISTRATION.x1)};
      if (p.x < x0 && p.x > x1 && abs(n.z) > 0.4) {
        let t = (x0 - p.x) / (x0 - x1);
        let yc = bandOf(p.x).x + ${f(REGISTRATION.above)};
        let v = (yc + ${f(REGISTRATION.height / 2)} - p.y) / ${f(REGISTRATION.height)};
        if (v > 0.0 && v < 1.0) {
          let dims = vec2f(textureDimensions(regT));
          let asp = (x0 - x1) / ${f(REGISTRATION.height)};        // the rectangle on the airframe
          let texAsp = dims.x / dims.y;
          var uv = vec2f(select(1.0 - t, t, p.z < 0.0), v);
          uv.x = (uv.x - 0.5) * asp / texAsp / 0.92 + 0.5; uv.y = (uv.y - 0.5) / 0.86 * 0.86 + 0.5;
          let k = textureSampleLevel(regT, linS, uv, log2(max(aa * dims.y / ${f(REGISTRATION.height)}, 1.0))).r;
          c = mix(c, vec4f(blue, 1.0), smoothstep(0.15, 0.85, k));
        }
      }
    }
    // Anti-glare panel on the cowl's deck ahead of the windscreen.
    // A straight-sided strip from the windscreen's base forward, narrowing a little, its forward end rounded (r04: an
    // oval floating mid-deck; r03: the whole deck, which read as a hole).
    if (n.y > 0.75 && p.x > 0.70 && p.x < 1.62) {
      let hw = 0.21 - 0.04 * sat((p.x - 0.85) / 0.65);
      let rc = 0.05;
      let corner = vec2f(p.x - (1.58 - rc), abs(p.z) - (hw - rc));
      let dEnd = select(p.x - 1.58, length(corner) - rc, corner.x > 0.0 && corner.y > 0.0);
      let d = max(max(abs(p.z) - hw, 0.70 - p.x), dEnd);
      c = mix(c, vec4f(${v3(COLOURS.black)}, 2.0), smoothstep(aa, -aa, d));
    }
  } else if (zone < 1.5) {
    let az = abs(p.z);
    c = mix(c, vec4f(blue, 1.0), smoothstep(-aa, aa, az - 5.07) * step(0.3, abs(n.y) + abs(n.x) + step(5.2, az)));
    c = mix(c, vec4f(amber, 1.0), smoothstep(aa, -aa, abs(az - 5.035) - 0.0085));
  } else if (zone < 2.5) {
    let az = abs(p.z);
    if (p.y < 0.42 && az > 0.25) {
      c = mix(c, vec4f(blue, 1.0), smoothstep(-aa, aa, az - 1.56));
      c = mix(c, vec4f(amber, 1.0), smoothstep(aa, -aa, abs(az - 1.53) - 0.007));
    } else if (abs(n.z) > 0.3 || p.y > 1.3) {
      // Fin and rudder: the cap, cut on a line that falls aft.
      let d = p.y - (1.33 - 0.10 * (p.x + 4.8));
      c = mix(c, vec4f(blue, 1.0), smoothstep(-aa, aa, d));
      c = mix(c, vec4f(amber, 1.0), smoothstep(aa, -aa, abs(d + 0.032) - 0.0085));
    }
  } else {
    // Wheel fairings and leg fairings: blue below a line through the fairing's waist.
    let d = p.y - select(${f(FAIRING_LINE.main)} + 0.10 * (p.x + 0.3), ${f(FAIRING_LINE.nose)} + 0.10 * (p.x - 0.4), p.x > 0.9);
    c = mix(c, vec4f(blue, 1.0), smoothstep(aa, -aa, d) * step(p.y, -0.80));
  }
  return c;
}
struct Wear { dirt: f32, soot: f32, chip: f32, dull: f32 }
// Wear, where it occurs and restrained: the exhaust's soot aft of the stack, the belly's oil and grime, bugs and
// paint chips on the surfaces that meet the air first, the coat duller in patches.
fn wear(p: vec3f, n: vec3f, zone: f32) -> Wear {
  var w: Wear; w.dirt = 0.0; w.soot = 0.0; w.chip = 0.0;
  w.dull = noise3(p * 1.9) + 0.5 * noise3(p * 6.3) - 0.75;
  let ex = ${v3(EXHAUST)};
  if (zone < 0.5) {
    if (n.y < 0.25) {
      // The exhaust's trail: widening aft, strongest just behind the stack.
      let dx = ex.x - p.x;
      let wd = 0.045 + 0.085 * max(dx, 0.0);
      let u = (p.z - ex.z) / wd;
      w.soot = exp(-u * u) * exp(-max(dx, 0.0) / 2.6) * smoothstep(-0.01, 0.10, dx) * sat(0.5 - n.y * 2.0) * (0.45 + 0.55 * vnoise(vec2f(p.z * 40.0, p.x * 4.0))) * 0.72;
      // Oil and grime streaked aft along the belly from the cowl's lower joints and the breather.
      let st = vnoise(vec2f(p.z * 26.0, p.x * 1.3)) * vnoise(vec2f(p.z * 7.0 + 3.0, p.x * 0.6));
      w.dirt += (0.10 + 0.5 * st) * sat(-n.y * 1.6 - 0.25) * smoothstep(1.25, 0.6, p.x) * smoothstep(-4.6, -2.0, p.x);
    }
    // Scuffs at the door sills and the step-in.
    // Scuffs at the door sills and below them, where a shoe comes off the step (the step is on the main leg, below
    // and a little aft of the door's leading edge): rubbed duller, greyed, a few chips to the primer.
    let sill = smoothstep(0.10, 0.0, abs(p.y + 0.63)) * smoothstep(0.55, 0.3, abs(p.x - 0.05)) * step(0.5, abs(n.z));
    let kick = smoothstep(0.16, 0.0, abs(p.y + 0.74)) * smoothstep(0.28, 0.12, abs(p.x + 0.05)) * step(0.4, abs(n.z));
    let rub = sat(sill + kick) * (0.4 + 0.6 * vnoise(vec2f(p.x * 30.0, p.y * 60.0)));
    w.dull += 0.6 * rub;
    w.dirt += 0.22 * rub;
    // A few chips, not a spray (r19: one in fourteen cells read as speckle): rare, a few mm, where the shoe lands.
    let cc = vec2f(p.x, p.y) * 160.0; let ch = hash21(floor(cc));
    w.chip = max(w.chip, step(0.988, ch) * smoothstep(0.42, 0.25, length(fract(cc) - 0.5)) * kick * step(0.5, kick));
  }
  // What the air throws at forward faces: bug strikes (small dark flecks) and chips to the primer (fewer).
  let fwd = smoothstep(0.78, 0.97, n.x);
  if (fwd > 0.0) {
    let q = p * vec3f(140.0, 300.0, 300.0);
    let cell = floor(q.yz); let h = hash22(cell + floor(q.x * 0.1));
    let d = length(fract(q.yz) - 0.5 - (h - 0.5) * 0.6);
    // Denser towards the stagnation line, where the air brings them square on.
    let pick = step(0.97 - 0.07 * smoothstep(0.9, 0.99, n.x), hash21(cell * 1.7 + 3.1));
    w.dirt += fwd * pick * smoothstep(0.22, 0.05, d) * 0.6 * step(zone, 2.5);
    // The residue they leave: a faint dull film along the leading edges.
    w.dull += 0.35 * fwd * step(zone, 1.5);
    w.dirt += 0.05 * fwd * step(zone, 1.5) * vnoise(vec2f(p.z * 6.0, p.y * 40.0));
    let pick2 = step(0.992, hash21(cell * 2.3 + 9.4));
    w.chip = fwd * pick2 * smoothstep(0.20, 0.10, d) * step(zone, 2.5);
  }
  // Under the wings and tail: streaks from the tank drains and the hinge lines, faint.
  if (zone > 0.5 && zone < 2.5 && n.y < -0.5) { w.dirt += 0.10 * vnoise(vec2f(p.z * 40.0, p.x * 1.6)) * vnoise(vec2f(p.z * 3.0, 4.0)); }
  // The wing struts, below the wing's skin: the joint along the tube's trailing third with its rivets every 5 cm, and the grime rain leaves down it.
  if (zone > 0.5 && zone < 1.5 && p.y < ${f(at(...WING.strut.head)[1] - 0.12)}) {
    let t = sat((abs(p.z) - ${f(at(...WING.strut.foot)[2])}) / ${f(at(...WING.strut.head)[2] - at(...WING.strut.foot)[2])}); let e = p.x - mix(${f(at(...WING.strut.foot)[0])}, ${f(at(...WING.strut.head)[0])}, t); let along = t * 2.3;
    w.dirt += 0.50 * smoothstep(0.0016, 0.0006, abs(e + 0.034)) + 0.55 * smoothstep(0.0030, 0.0018, length(vec2f(e + 0.028, (fract(along / 0.05) - 0.5) * 0.05)));
    w.dirt += 0.30 * smoothstep(0.45, 0.85, vnoise(vec2f(e * 95.0, along * 1.7))) * (0.4 + 0.6 * vnoise(vec2f(e * 21.0, along * 5.0))) + 0.25 * smoothstep(0.35, 0.0, t) * vnoise(vec2f(e * 60.0, along * 9.0)) + 0.10 * smoothstep(-0.01, -0.05, e);
  }
  // Brake dust and mud on the gear fairings' rear halves.
  if (zone > 2.5) { w.dirt += 0.25 * noise3(p * 9.0) * smoothstep(-0.9, -1.1, p.y); }
  return w;
}
`;
