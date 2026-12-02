// The Cessna cabin around the six-pack. One mesh, two draw passes (opaque, then instrument glass) in cockpit.js.
//
// Materials are not textures. cockpit.js shades this mesh with analytic noise: vinyl grain, crinkle paint,
// curvature wear, SDF labels, glass dust. This file is only the surface.
//
// Occlusion rule, which cockpit_check and the aircraft test both enforce. The instrument faces sit near x = 0.61
// (panelX + the well). A triangle can hide a face only when it lies on the segment from the left-seat eye
// to that face, which means its x is smaller than the face. The glareshield, the window bow and the posts stay
// at x >= 0.64, behind the faces. The padded lip is the one closer surface, and it stays above the faces.
// Do not pull that lip down over the airspeed indicator, the attitude indicator or the altimeter.
// The eye here is the left seat (camera.js C172_SEAT added to the physics eye), the same point the view uses.

import { C172_PANEL, PANEL_AXES, panelX } from "./panel-layout.js";
import { C172_EYE_BODY, C172_SEAT } from "../camera.js";

const EYE = [C172_EYE_BODY[0] + C172_SEAT[0], C172_EYE_BODY[1] + C172_SEAT[1], C172_EYE_BODY[2] + C172_SEAT[2]];

// Cessna 172S cabin (Skyhawk SP specification, April 2001, serial 172S8704 and on):
// width 39.5 in, so the shoulders and the panel run to ±0.50 m; height 48 in.
// The door opening is 32.5 in wide at the top, 37 in at the bottom, 40.5 in high at the front.
// The pilot's eye is 0.25 m left of the centreline (camera.js C172_SEAT). The windscreen is the
// real bow: full width at the glareshield, a little narrower at the high-wing root, the root about
// 22 degrees above the eye. Not an arch cut into a wall, and not the tall hole cut for the eclipse.
const CABIN_Y = 0.50;

/** Segment counts per tier. High is the desktop mesh; medium is the phone; low is the fallback. */
const LOD = {
  high:   { panel: [140, 88], glare: [540, 210], lip: [160, 18], frame: [96, 40], side: [48, 12], bezel: [72, 8], yoke: [48, 16], seat: [32, 18], liner: [72, 40], wall: [28, 16] },
  medium: { panel: [64, 36],  glare: [100, 44],  lip: [36, 8],   frame: [28, 14], side: [16, 6],  bezel: [32, 5],  yoke: [18, 10], seat: [12, 8],  liner: [24, 14], wall: [10, 6] },
  low:    { panel: [32, 18],  glare: [48, 18],   lip: [12, 5],   frame: [8, 4],   side: [6, 3],   bezel: [14, 3],  yoke: [8, 6],   seat: [6, 4],   liner: [8, 4],   wall: [6, 3] },
};

const sub = (a, b) => a.map((x, i) => x - b[i]);
const addv = (a, b) => a.map((x, i) => x + b[i]);
const mul = (a, k) => a.map((x) => x * k);
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const facing = (n, prefer) => dot(n, prefer) < 0 ? mul(n, -1) : n;

/** Airframe glareshield (layers/aircraft.js), so this surface can sit just in front of those facets. */
const shelfZ = (x, y) => -0.13 + (x - 0.62) * 0.02 + y * y * 0.10;

function specOf(lod) {
  return LOD[lod] ?? LOD.high;
}

/** A grid. `point(u, v)` in 0..1. `prefer` picks which way the averaged normal points. Quads whose centre fails `keep` are holes. */
function grid(g, nu, nv, point, mat, prefer, keep = null) {
  const pts = [];
  for (let j = 0; j <= nv; j++) for (let i = 0; i <= nu; i++) pts.push(point(i / nu, j / nv));
  const at = (i, j) => pts[j * (nu + 1) + i];
  const base = g.v.length / 9;
  for (let j = 0; j <= nv; j++) for (let i = 0; i <= nu; i++) {
    const du = sub(at(Math.min(nu, i + 1), j), at(Math.max(0, i - 1), j));
    const dv = sub(at(i, Math.min(nv, j + 1)), at(i, Math.max(0, j - 1)));
    g.add(at(i, j), facing(norm(cross(du, dv)), prefer), [i / nu, j / nv], mat);
  }
  // Front faces point along `prefer`. The other winding is the back, and the shader then flips the normal, so the
  // glareshield was lit as a downward surface and the panel as one facing away from the pilot.
  const ccw = dot(norm(cross(sub(at(1, 0), at(0, 0)), sub(at(0, 1), at(0, 0)))), prefer) >= 0;
  for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) {
    if (keep) {
      const u = (i + 0.5) / nu, v = (j + 0.5) / nv;
      if (!keep(u, v, point(u, v))) continue;
    }
    const a = base + j * (nu + 1) + i, b = a + 1, d = a + nu + 1, c = d + 1;
    if (ccw) g.idx.push(a, b, c, a, c, d);
    else g.idx.push(a, c, b, a, d, c);
  }
}

/** A tube along `pts`. Parallel-transported frame, so a curve does not twist into a ribbon. */
function sweep(g, pts, radius, sides, mat, capIt = true) {
  if (pts.length < 2 || sides < 3) return;
  const frames = [];
  let bin = null;
  for (let i = 0; i < pts.length; i++) {
    const t = norm(sub(pts[Math.min(pts.length - 1, i + 1)], pts[Math.max(0, i - 1)]));
    if (!bin) {
      const up = Math.abs(t[2]) < 0.85 ? [0, 0, -1] : [1, 0, 0];
      bin = norm(cross(t, up));
    } else bin = norm(sub(bin, mul(t, dot(bin, t))));
    if (!Number.isFinite(bin[0])) {
      const up = Math.abs(t[2]) < 0.85 ? [0, 0, -1] : [1, 0, 0];
      bin = norm(cross(t, up));
    }
    frames.push({ p: pts[i], t, b: bin, n: cross(bin, t) });
  }
  const base = g.v.length / 9;
  for (let i = 0; i < frames.length; i++) for (let k = 0; k < sides; k++) {
    const a = 2 * Math.PI * k / sides;
    const radial = addv(mul(frames[i].b, Math.cos(a)), mul(frames[i].n, Math.sin(a)));
    g.add(addv(frames[i].p, mul(radial, radius)), radial, [i / (frames.length - 1), k / sides], mat);
  }
  for (let i = 0; i < frames.length - 1; i++) for (let k = 0; k < sides; k++) {
    const k1 = (k + 1) % sides;
    const a = base + i * sides + k, b = base + i * sides + k1;
    const c = base + (i + 1) * sides + k1, d = base + (i + 1) * sides + k;
    g.idx.push(a, b, c, a, c, d);
  }
  if (!capIt) return;
  const cap = (frame, sign) => {
    const ring = [];
    for (let k = 0; k < sides; k++) {
      const a = 2 * Math.PI * k / sides;
      const radial = addv(mul(frame.b, Math.cos(a)), mul(frame.n, Math.sin(a)));
      ring.push(addv(frame.p, mul(radial, radius)));
    }
    g.fan(frame.p, sign < 0 ? ring.slice().reverse() : ring, mul(frame.t, sign), mat);
  };
  cap(frames[0], -1);
  cap(frames[frames.length - 1], 1);
}

function bezier(p0, p1, p2, p3, n) {
  const pts = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n, u = 1 - t;
    pts.push([0, 1, 2].map((k) => u * u * u * p0[k] + 3 * u * u * t * p1[k] + 3 * u * t * t * p2[k] + t * t * t * p3[k]));
  }
  return pts;
}

function screw(g, c) {
  const R = 0.0021, H = 0.0016, K = 7;
  const base = g.v.length / 9;
  for (let s = 0; s < 2; s++) for (let k = 0; k < K; k++) {
    const a = 2 * Math.PI * k / K, cy = Math.cos(a), sy = Math.sin(a);
    g.add([c[0] - H * s, c[1] + cy * R, c[2] + sy * R], norm([-0.15, cy, sy]), [k / K, s], 12);
  }
  for (let k = 0; k < K; k++) {
    const k1 = (k + 1) % K;
    g.idx.push(base + k, base + k1, base + K + k1, base + k, base + K + k1, base + K + k);
  }
  g.fan([c[0] - H, c[1], c[2]], Array.from({ length: K }, (_, k) => {
    const a = 2 * Math.PI * k / K;
    return [c[0] - H, c[1] + Math.cos(a) * R, c[2] + Math.sin(a) * R];
  }), [-1, 0, 0], 12);
}

/** Flat panel skin with holes, plus a collar wide enough to hide the grid's cut. The collar, not the cell size, is the edge. */
function addPanel(g, sp) {
  const y0 = -CABIN_Y, y1 = CABIN_Y, z0 = -0.155, z1 = 0.30;
  const [ny, nz] = sp.panel;
  const rounds = Object.values(C172_PANEL.instruments);
  const trim = C172_PANEL.trim, radio = C172_PANEL.radios;
  const cell = Math.hypot((y1 - y0) / ny, (z1 - z0) / nz);
  const holeR = (h) => h.d / 2 * 1.12;
  const inRound = (y, z) => rounds.some((h) => (y - h.y) ** 2 + (z - h.z) ** 2 < holeR(h) ** 2);
  const inTrim = (y, z) => Math.abs(y - trim.y) < trim.w * 0.62 && Math.abs(z - trim.z) < trim.h * 0.58;
  const inRadio = (y, z) => y > radio.y0 - 0.004 && y < radio.y1 + 0.004 && z > radio.z0 - 0.004 && z < radio.z1 + 0.004;
  const blocked = (y, z) => inRound(y, z) || inTrim(y, z) || inRadio(y, z);
  grid(g, ny, nz, (u, v) => {
    const y = y0 + (y1 - y0) * u, z = z0 + (z1 - z0) * v;
    return [panelX(z) - 0.0012, y, z];
  }, 0, [-1, 0, 0], (u, v) => {
    const y = y0 + (y1 - y0) * u, z = z0 + (z1 - z0) * v;
    if (blocked(y, z)) return false;
    const ys = [y - (y1 - y0) / ny * 0.5, y + (y1 - y0) / ny * 0.5];
    const zs = [z - (z1 - z0) / nz * 0.5, z + (z1 - z0) / nz * 0.5];
    for (const yy of ys) for (const zz of zs) if (blocked(yy, zz)) return false;
    return true;
  });
  // Collar. One cell of paint past the hole, so a coarse grid cannot leave the airframe showing.
  const Ncap = sp.bezel[0];
  rounds.forEach((h, index) => {
    const r0 = holeR(h), r1 = r0 + cell * 1.25, N = Math.max(12, Math.min(96, Ncap));
    const x = panelX(h.z) - 0.0016;
    for (let k = 0; k < N; k++) {
      const a0 = 2 * Math.PI * k / N, a1 = a0 + 2 * Math.PI / N, mid = (a0 + a1) / 2;
      const my = h.y + Math.cos(mid) * (r0 + r1) * 0.5, mz = h.z + Math.sin(mid) * (r0 + r1) * 0.5;
      const mine = (my - h.y) ** 2 + (mz - h.z) ** 2;
      if (rounds.some((o, j) => j !== index && (my - o.y) ** 2 + (mz - o.z) ** 2 < mine)) continue;
      const at = (a, r) => [x, h.y + Math.cos(a) * r, h.z + Math.sin(a) * r];
      g.quad(at(a0, r0), at(a1, r0), at(a1, r1), at(a0, r1), [-1, 0, 0], 0);
    }
    for (const a of [Math.PI / 4, 3 * Math.PI / 4, 5 * Math.PI / 4, 7 * Math.PI / 4]) {
      screw(g, [x - 0.0008, h.y + Math.cos(a) * h.d * 0.70, h.z + Math.sin(a) * h.d * 0.70]);
    }
  });
  const collar = (yA, yB, zA, zB, m) => {
    const P = (y, z) => [panelX(z) - 0.0016, y, z];
    g.quad(P(yA - m, zA - m), P(yB + m, zA - m), P(yB + m, zA), P(yA - m, zA), [-1, 0, 0], 0);
    g.quad(P(yA - m, zB), P(yB + m, zB), P(yB + m, zB + m), P(yA - m, zB + m), [-1, 0, 0], 0);
    g.quad(P(yA - m, zA), P(yA, zA), P(yA, zB), P(yA - m, zB), [-1, 0, 0], 0);
    g.quad(P(yB, zA), P(yB + m, zA), P(yB + m, zB), P(yB, zB), [-1, 0, 0], 0);
  };
  collar(trim.y - trim.w / 2, trim.y + trim.w / 2, trim.z - trim.h / 2, trim.z + trim.h / 2, cell * 0.9);
  collar(radio.y0, radio.y1, radio.z0, radio.z1, cell * 1.15);
}

/** The radio well. The CDI face is drawn into it by c172Cockpit (nav.js), and nowhere else. */
function addRadios(g) {
  const r = C172_PANEL.radios;
  const n = PANEL_AXES.n;
  const xw = (z) => panelX(z) + r.recess;
  const rw = (y, z, into = 0) => [xw(z) + into, y, z];
  g.quad(rw(r.y0, r.z0), rw(r.y1, r.z0), rw(r.y1, r.z1), rw(r.y0, r.z1), n, 13);
  g.quad(rw(r.y0, r.z0, -r.recess), rw(r.y1, r.z0, -r.recess), rw(r.y1, r.z0), rw(r.y0, r.z0), [0, 0, -1], 13);
  g.quad(rw(r.y0, r.z1), rw(r.y1, r.z1), rw(r.y1, r.z1, -r.recess), rw(r.y0, r.z1, -r.recess), [0, 0, 1], 13);
  g.quad(rw(r.y0, r.z0, -r.recess), rw(r.y0, r.z1, -r.recess), rw(r.y0, r.z1), rw(r.y0, r.z0), [0, -1, 0], 13);
  g.quad(rw(r.y1, r.z1, -r.recess), rw(r.y1, r.z0, -r.recess), rw(r.y1, r.z0), rw(r.y1, r.z1), [0, 1, 0], 13);
  const lip = 0.0035, proud = -0.003;
  const o = (y, z) => [xw((r.z0 + r.z1) / 2) + proud, y, z];
  g.quad(o(r.y0 - lip, r.z0 - lip), o(r.y1 + lip, r.z0 - lip), o(r.y1 + lip, r.z0), o(r.y0 - lip, r.z0), n, 2);
  g.quad(o(r.y0 - lip, r.z1), o(r.y1 + lip, r.z1), o(r.y1 + lip, r.z1 + lip), o(r.y0 - lip, r.z1 + lip), n, 2);
  g.quad(o(r.y0 - lip, r.z0), o(r.y0, r.z0), o(r.y0, r.z1), o(r.y0 - lip, r.z1), n, 2);
  g.quad(o(r.y1, r.z0), o(r.y1 + lip, r.z0), o(r.y1 + lip, r.z1), o(r.y1, r.z1), n, 2);
  // Six units. Slot 2 is the CDI face (cockpit.js). The other five are lit displays with a bezel and two knobs.
  const slots = 6, h = (r.z1 - r.z0) / slots;
  const band = (z0, z1, row) => g.quad(
    rw(r.y0 + 0.006, z0, -0.001), rw(r.y1 - 0.022, z0, -0.001), rw(r.y1 - 0.022, z1, -0.001), rw(r.y0 + 0.006, z1, -0.001),
    n, 14, [[0, row], [1, row], [1, row + 0.9], [0, row + 0.9]]);
  const knob = (kz, ky, rad) => {
    const kc = [xw(kz) - 0.005, ky, kz];
    g.fan(kc, Array.from({ length: 8 }, (_, k) => {
      const a = 2 * Math.PI * k / 8;
      return [kc[0] - 0.002, kc[1] + Math.cos(a) * rad, kc[2] + Math.sin(a) * rad];
    }), n, 12);
  };
  for (let i = 0; i < slots; i++) {
    const z0 = r.z0 + i * h, z1 = z0 + h;
    g.quad(o(r.y0, z0), o(r.y1, z0), o(r.y1, z0 + 0.003), o(r.y0, z0 + 0.003), n, 2);
    if (i === 2) continue;
    // Audio is a full-width knob row. The COM and NAV leave a knob column. The transponder is a short window.
    const right = i === 0 ? 0.006 : 0.028;
    const inset = i === 4 ? 0.012 : 0.004;
    g.quad(o(r.y1 - right, z0), o(r.y1, z0), o(r.y1, z1), o(r.y1 - right, z1), n, 2);
    band(z0 + inset, z1 - inset, i + 0.05);
    const ky = r.y1 - 0.014;
    if (i === 0) {
      for (let k = 0; k < 6; k++) knob(z0 + h * (0.12 + k * 0.13), r.y0 + 0.014 + (k % 2) * 0.008, 0.004);
    } else if (i === 4) {
      for (let k = 0; k < 4; k++) knob(z0 + h * (0.18 + k * 0.18), ky, 0.0045);
    } else if (i === 5) {
      knob((z0 + z1) * 0.5, ky, 0.009);
    } else {
      knob(z0 + h * 0.35, ky, 0.007);
      knob(z0 + h * 0.68, ky, 0.005);
    }
  }
}

function addGlareshield(g, sp) {
  // One rolled pad, the full cabin width. u goes from the panel face, around a quarter-ellipse
  // (so the edge toward the pilot is round), then along a short deck to the glass. The deck
  // rises a little toward the A-pillars. The whole lip stays above the six-pack.
  const [nu, nv] = sp.glare;
  grid(g, nu, nv, (u, v) => {
    const y = -CABIN_Y + v * (2 * CABIN_Y);
    const edge = Math.min(1, Math.abs(y) / CABIN_Y);
    // A thick padded roll: 11 cm toward the pilot and 9 cm deep, then a short top back to the glass.
    // The nose stays above the six-pack's face samples, and the analytic coaming throws the shadow.
    let x, z;
    if (u < 0.62) {
      const a = (u / 0.62) * Math.PI * 0.5;
      x = 0.600 - Math.sin(a) * 0.100;
      z = -0.158 - (1 - Math.cos(a)) * 0.070;
    } else {
      const t = (u - 0.62) / 0.38;
      x = 0.500 + t * 0.150;
      z = -0.228 - t * 0.006;
    }
    z += -edge * edge * 0.008 * Math.min(1, u * 2);
    return [x, y, z];
  }, 11, [-0.55, 0, -0.84]);
}

/** A bar along `pts`, flat toward the pilot, corners rounded so the silhouette is not a box. A round tube read as a cable. */
function ribbon(g, pts, width, depth, mat) {
  if (pts.length < 2) return;
  const hw = width * 0.5, hd = depth * 0.5;
  const frames = pts.map((p, i) => {
    const t = norm(sub(pts[Math.min(pts.length - 1, i + 1)], pts[Math.max(0, i - 1)]));
    const view = norm(sub(p, EYE));
    let wide = norm(cross(t, view));
    if (Math.hypot(...wide) < 1e-4) wide = [0, 1, 0];
    return { p, wide, n: mul(view, -1) };
  });
  const K = 8;
  const shape = (k) => {
    const a = (k / K) * Math.PI * 2, c = Math.cos(a), s = Math.sin(a), e = 2 / 3.2;
    return [Math.sign(c) * Math.abs(c) ** e, Math.sign(s) * Math.abs(s) ** e];
  };
  const corner = (f, k) => {
    const [ex, ey] = shape(k);
    return addv(f.p, addv(mul(f.wide, ex * hw), mul(f.n, ey * hd)));
  };
  const normal = (f, k) => {
    const [ex, ey] = shape(k);
    return norm(addv(mul(f.wide, ex), mul(f.n, ey * 1.8)));
  };
  const base = g.v.length / 9;
  for (let i = 0; i < frames.length; i++) for (let k = 0; k < K; k++) {
    g.add(corner(frames[i], k), normal(frames[i], k), [i / (frames.length - 1), k / K], mat);
  }
  for (let i = 0; i < frames.length - 1; i++) for (let k = 0; k < K; k++) {
    const k1 = (k + 1) % K;
    const a = base + i * K + k, b = base + i * K + k1;
    const c = base + (i + 1) * K + k1, d = base + (i + 1) * K + k;
    g.idx.push(a, b, c, a, c, d);
  }
}

// Windscreen in body axes. Bottom corners at the glareshield, top corners at the wing root.
// The root is 0.27 m above and 0.74 m ahead of the eye, about 20 degrees up.
const GLASS_BOT = { x: 0.585, z: -0.168, y: 0.47 };
const GLASS_TOP = { x: 0.78, z: -0.50, y: 0.40 };

function addFrame(g, sp) {
  // Slim straight posts around a wide trapezoid. Vertices stay at x >= 0.74, past the occlusion cut.
  const sides = sp.frame[0] > 40 ? 12 : sp.frame[0] > 12 ? 8 : 5;
  // A 172 windscreen is one piece. Only the A-pillars, out at the cabin edges.
  const post = (a, b) => sweep(g, [a, b], 0.016, sides, 2, false);
  // Out at the cabin edge, so from the left seat they fall on the frame rather than across the glass.
  post([GLASS_BOT.x, -0.72, GLASS_BOT.z], [GLASS_TOP.x, -0.70, GLASS_TOP.z]);
  post([GLASS_BOT.x, 0.72, GLASS_BOT.z], [GLASS_TOP.x, 0.70, GLASS_TOP.z]);
  // Wet compass on top of the pad, centred. The card faces the pilot; the housing is black.
  {
    const x0 = 0.53, x1 = 0.50, y = 0.026, z0 = -0.236, z1 = -0.282;
    g.quad([x0, -y, z0], [x0, y, z0], [x0, y, z1], [x0, -y, z1], [-1, 0, 0], 2);
    g.quad([x1, y, z0], [x1, -y, z0], [x1, -y, z1], [x1, y, z1], [1, 0, 0], 2);
    g.quad([x0, -y, z1], [x0, y, z1], [x1, y, z1], [x1, -y, z1], [0, 0, -1], 2);
    g.quad([x1, -y, z0], [x1, y, z0], [x0, y, z0], [x0, -y, z0], [0, 0, 1], 2);
    g.quad([x0, -y, z0], [x1, -y, z0], [x1, -y, z1], [x0, -y, z1], [0, -1, 0], 2);
    g.quad([x1, y, z0], [x0, y, z0], [x0, y, z1], [x1, y, z1], [0, 1, 0], 2);
    // The card faces the pilot, on the near side of the housing.
    g.quad(
      [x0 - 0.002, -0.016, z0 + 0.008], [x0 - 0.002, 0.016, z0 + 0.008],
      [x0 - 0.002, 0.016, z1 + 0.010], [x0 - 0.002, -0.016, z1 + 0.010],
      [-1, 0, 0], 15, [[0.12, 6.12], [0.88, 6.12], [0.88, 6.88], [0.12, 6.88]]);
  }
  // Underside of the high wing, a short belly from the header forward. Dark, and attached to the header.
  const wn = sp.frame[0] > 40 ? 64 : sp.frame[0] > 12 ? 12 : 4;
  const wv = sp.frame[0] > 40 ? 16 : 3;
  grid(g, wn, wv, (u, v) => {
    const y = -0.42 + u * 0.84;
    const edge = Math.min(1, Math.abs(y) / 0.42);
    const x = GLASS_TOP.x + v * 0.22;
    const z = GLASS_TOP.z - v * 0.06 - (1 - edge * edge) * 0.008;
    return [x, y, z];
  }, 11, [0, 0, 1]);
  addDoor(g, sp, -1);
  addDoor(g, sp, 1);
}

/** Rounded window outline in the x-z plane. z0 is the top (up), z1 the bottom. */
function windowLoop(x0, x1, z0, z1, r, n) {
  const pts = [];
  const push = (cx, cz, a0, a1) => {
    for (let i = 0; i <= n; i++) {
      const a = a0 + (a1 - a0) * i / n;
      pts.push([cx + Math.cos(a) * r, cz + Math.sin(a) * r]);
    }
  };
  push(x0 + r, z1 - r, Math.PI / 2, Math.PI);
  push(x0 + r, z0 + r, Math.PI, Math.PI * 1.5);
  push(x1 - r, z0 + r, Math.PI * 1.5, Math.PI * 2);
  push(x1 - r, z1 - r, 0, Math.PI / 2);
  pts.push(pts[0]);
  return pts;
}

/** Both doors. The 172S opening is about 0.83 m wide and a metre high; the window is the upper part of it. */
function addDoor(g, sp, s) {
  const low = sp.yoke[0] <= 8;
  const tubeN = low ? 4 : sp.frame[0] > 40 ? 8 : 5;
  // The frame sits beside the seat, aft of the windscreen. A frame ahead of the pilot reads as a strut through the glass.
  const yb = s * 0.502;
  const loop = windowLoop(-0.46, -0.02, -0.50, -0.16, 0.045, low ? 2 : 4);
  sweep(g, loop.map(([x, z]) => [x, yb, z]), 0.012, tubeN, 2, false);
  if (!low) {
    const gasket = windowLoop(-0.42, -0.06, -0.47, -0.19, 0.032, 2);
    sweep(g, gasket.map(([x, z]) => [x, s * 0.494, z]), 0.0032, 4, 13, false);
  }
  const win = low ? [3, 2] : sp.frame[0] > 40 ? [10, 6] : [5, 3];
  grid(g, win[0], win[1], (u, v) => {
    const x = 0.22 + u * 0.58;
    const z = -0.46 + v * 0.26;
    const bow = Math.sin(u * Math.PI) * Math.sin(v * Math.PI) * 0.010;
    return [x, s * (0.508 + bow), z];
  }, 3, [0, s, 0]);
  if (s < 0 && !low) {
    const hx = 0.55, hy = -0.488, hz = -0.12;
    sweep(g, [[hx, hy, hz], [hx, hy + 0.014, hz + 0.004], [hx, hy + 0.014, hz + 0.028]], 0.0032, 5, 12, false);
    grid(g, 8, 3, (u, v) => [0.40 + u * 0.28, -0.492 + v * 0.018, -0.145 + Math.sin(u * Math.PI) * 0.004], 11, [0, 1, 0]);
  }
}

/** A small clock low-left of the tachometer. The ruled card that sat here read as a stray gauge. */
function addClock(g) {
  const c = [panelX(-0.145) - 0.002, -0.455, -0.145];
  const N = 18, r = 0.020;
  const base = g.v.length / 9;
  g.add([c[0], c[1], c[2]], [-1, 0, 0], [0.5, 0.5], 15);
  for (let k = 0; k < N; k++) {
    const a = 2 * Math.PI * k / N;
    g.add(
      [c[0] - 0.001, c[1] + Math.cos(a) * r, c[2] + Math.sin(a) * r],
      [-1, 0, 0], [0.5 + 0.5 * Math.cos(a), 0.5 + 0.5 * Math.sin(a)], 15);
  }
  for (let k = 0; k < N; k++) g.idx.push(base, base + 1 + k, base + 1 + (k + 1) % N);
}

/** Headliner height. Meets the wing-root header at the front and crowns over the seats. */
function linerZ(x, y) {
  const edge = Math.min(1, Math.abs(y) / 0.48);
  const front = Math.min(1, Math.max(0, (x - 0.18) / 0.64));
  const crown = -0.70 + edge * edge * 0.14;
  return crown * (1 - front) + GLASS_TOP.z * front;
}

/** One bowed pane, the full width. The bow is a few centimetres forward in the middle. */
function addWindscreen(g, sp) {
  const nu = sp.frame[0], nv = sp.frame[1] * 2;
  grid(g, nu, nv, (u, v) => {
    const yb = -GLASS_BOT.y + v * 2 * GLASS_BOT.y;
    const yt = -GLASS_TOP.y + v * 2 * GLASS_TOP.y;
    const y = yb + u * (yt - yb);
    const z = GLASS_BOT.z + u * (GLASS_TOP.z - GLASS_BOT.z);
    const across = Math.sin(v * Math.PI);
    const x = GLASS_BOT.x + u * (GLASS_TOP.x - GLASS_BOT.x) + across * (1 - u * 0.35) * 0.030;
    return [x, y, z];
  }, 3, [-1, 0, 0]);
}

function addSeatsAndLiner(g, sp) {
  // Seat cushions under each occupant: the pilot left of centre, the copilot right of it.
  for (const s of [-1, 1]) {
    const y0 = s * 0.08, y1 = s * 0.40;
    grid(g, sp.seat[0], sp.seat[1], (u, v) => {
      const x = -0.20 + u * 0.34;
      const y = y0 + (y1 - y0) * v;
      const z = 0.05 + 0.09 * Math.sin(u * Math.PI) + 0.015 * (1 - Math.sin(v * Math.PI));
      return [x, y, z];
    }, 11, [0, 0, -1]);
    grid(g, Math.max(4, sp.seat[0] >> 1), sp.seat[1], (u, v) => {
      const x = -0.02 + u * 0.05;
      const y = y0 + (y1 - y0) * v;
      const z = 0.16 - u * 0.30 + 0.012 * Math.sin(v * Math.PI);
      return [x, y, z];
    }, 11, [-1, 0, 0]);
  }
  grid(g, sp.liner[0], sp.liner[1], (u, v) => {
    const x = 0.12 + u * 0.70, y = -0.48 + v * 0.96;
    return [x, y, linerZ(x, y)];
  }, 5, [0, 0, 1]);
  const vent = sp.liner[0] > 8 ? [8, 6] : [3, 2];
  grid(g, vent[0], vent[1], (u, v) => {
    const a = (u - 0.5) * 1.4, b = (v - 0.5) * 1.1;
    const e = Math.min(1, a * a + b * b);
    const x = 0.30 + u * 0.10, y = -0.22 + v * 0.08;
    return [x, y, linerZ(x, y) + 0.004 + e * 0.018];
  }, 13, [0, 0, 1]);
  // Door cards only, below the glass. The side of the cabin is the window, not a beige wall.
  for (const s of [-1, 1]) {
    grid(g, sp.wall[0], sp.wall[1], (u, v) => {
      const x = 0.14 + u * 0.74;
      const bow = Math.sin(Math.PI * Math.min(1, v * 1.15)) * 0.045 + Math.sin(u * Math.PI) * 0.018;
      const z = -0.12 + v * 0.40;
      return [x, s * (0.50 - bow), z];
    }, 5, [0, -s, 0]);
  }
}

function addSwitches(g) {
  for (const s of C172_PANEL.switches) {
    const x = panelX(s.z) - 0.004, y = s.y, z = s.z;
    g.quad([x, y - 0.009, z - 0.007], [x, y + 0.009, z - 0.007], [x, y + 0.009, z + 0.007], [x, y - 0.009, z + 0.007], [-1, 0, 0], 0);
    const tip = s.up ? -0.012 : 0.012;
    g.quad([x - 0.006, y - 0.0022, z], [x - 0.006, y + 0.0022, z], [x - 0.001, y + 0.0022, z + tip], [x - 0.001, y - 0.0022, z + tip], [-1, 0, 0], 12);
  }
}

function addControls(g, sp) {
  const [yn, sides] = sp.yoke;
  for (const side of [C172_PANEL.controls.yokeL, C172_PANEL.controls.yokeR]) {
    const pivot = [panelX(side.z), side.y, side.z];
    // The pilot's hub is close to the seat, so the horn fills the lower left. The copilot's hub
    // sits low and right, mostly outside the left-seat frame.
    const left = side.y < 0;
    // Pilot: the horn's top is in the lower-left of the seat view and the grip runs off the bottom edge.
    // Copilot: low and right of the stack, so the left seat sees only the corner of it.
    const hub = left ? [pivot[0] - 0.34, -0.40, 0.02] : [pivot[0] - 0.12, 0.42, 0.16];
    const shaft = [];
    for (let i = 0; i <= Math.max(4, yn >> 2); i++) {
      const t = i / Math.max(4, yn >> 2);
      shaft.push(pivot.map((c, k) => c + (hub[k] - pivot[k]) * t));
    }
    sweep(g, shaft, 0.012, Math.max(6, sides - 2), 4, false);
    g.fan(hub, Array.from({ length: 12 }, (_, k) => {
      const a = 2 * Math.PI * k / 12;
      return [hub[0] - 0.006, hub[1] + Math.cos(a) * 0.014, hub[2] + Math.sin(a) * 0.014];
    }), [-1, 0, 0], 4);
    // A ram's horn in the yz plane: the bottom passes through the hub, the ends rise.
    // An explicit frame, so the tube cannot twist the way a parallel-transported sweep does on this turn.
    {
      // The pilot's right tip stays left of the six-pack. The copilot's arc is short, so it stays out of the stack.
      const R = left ? 0.13 : 0.040, tube = left ? 0.018 : 0.008, a0 = left ? -1.05 : -0.35, a1 = left ? 0.85 : 0.30;
      const cx = hub[0] - 0.012, cy = hub[1], cz = hub[2] - R;
      const base = g.v.length / 9;
      const seg = Math.max(yn, 8);
      for (let i = 0; i <= seg; i++) {
        const phi = a0 + (a1 - a0) * (i / seg);
        const oy = Math.sin(phi), oz = Math.cos(phi);
        const cy0 = cy + oy * R, cz0 = cz + oz * R;
        for (let k = 0; k < sides; k++) {
          const t = 2 * Math.PI * k / sides, ex = Math.cos(t), er = Math.sin(t);
          g.add([cx + ex * tube, cy0 + oy * er * tube, cz0 + oz * er * tube], [ex, oy * er, oz * er], [i / seg, k / sides], 17);
        }
      }
      for (let i = 0; i < seg; i++) for (let k = 0; k < sides; k++) {
        const k1 = (k + 1) % sides;
        const a = base + i * sides + k, b = base + i * sides + k1;
        const c = base + (i + 1) * sides + k1, d = base + (i + 1) * sides + k;
        g.idx.push(a, b, c, a, c, d);
      }
    }
  }
  const ped = [panelX(0.20) - 0.002, 0.26, 0.20];
  g.quad([ped[0], ped[1] - 0.045, ped[2]], [ped[0], ped[1] + 0.055, ped[2]], [ped[0], ped[1] + 0.055, ped[2] + 0.028], [ped[0], ped[1] - 0.045, ped[2] + 0.028], [-1, 0, 0], 0);
  const lever = (ctl, mat) => {
    const b = [panelX(ctl.z) - 0.004, ctl.y, ctl.z];
    sweep(g, [[b[0] + 0.002, ctl.y, b[2] + 0.016], [b[0] - 0.006, ctl.y, b[2]], [b[0] - 0.040, ctl.y, b[2] - 0.010]], 0.010, 8, mat);
    // The knob, toward the pilot.
    const k = [b[0] - 0.046, ctl.y, b[2] - 0.012];
    g.fan(k, Array.from({ length: 10 }, (_, i) => {
      const a = 2 * Math.PI * i / 10;
      return [k[0] - 0.006, k[1] + Math.cos(a) * 0.012, k[2] + Math.sin(a) * 0.012];
    }), [-1, 0, 0], mat);
  };
  lever(C172_PANEL.controls.throttle, 6);
  lever(C172_PANEL.controls.mixture, 7);
  // Magneto key, low left of the six-pack.
  {
    const k = [panelX(0.10) - 0.004, -0.36, 0.105];
    sweep(g, [[k[0] + 0.002, k[1], k[2]], [k[0] - 0.012, k[1], k[2] - 0.004]], 0.004, 6, 12);
    g.quad([k[0] - 0.012, k[1] - 0.003, k[2] - 0.004], [k[0] - 0.012, k[1] + 0.003, k[2] - 0.004], [k[0] - 0.028, k[1] + 0.003, k[2] + 0.006], [k[0] - 0.028, k[1] - 0.003, k[2] + 0.006], [-1, 0, 0], 4);
  }
  const tw = C172_PANEL.controls.trim;
  const tc = [panelX(tw.z) - 0.008, tw.y, tw.z];
  const ring = [];
  const kn = Math.max(12, sp.yoke[0]);
  for (let i = 0; i <= kn; i++) {
    const a = 2 * Math.PI * i / kn;
    ring.push([tc[0] - 0.003, tc[1] + Math.cos(a) * 0.016, tc[2] + Math.sin(a) * 0.016]);
  }
  sweep(g, ring, 0.0032, 6, 8, false);
  const fl = C172_PANEL.controls.flaps, fc = [panelX(fl.z) - 0.006, fl.y, fl.z];
  g.quad([fc[0], fc[1] - 0.014, fc[2] + 0.004], [fc[0], fc[1] + 0.014, fc[2] + 0.004], [fc[0], fc[1] + 0.014, fc[2] + 0.012], [fc[0], fc[1] - 0.014, fc[2] + 0.012], [-1, 0, 0], 0);
  sweep(g, [[fc[0] - 0.001, fc[1], fc[2] + 0.004], [fc[0] - 0.008, fc[1], fc[2] - 0.018]], 0.004, 6, 9);
  const fu = C172_PANEL.controls.fuel, fuc = [panelX(fu.z) - 0.006, fu.y, fu.z];
  g.fan(fuc, Array.from({ length: 12 }, (_, k) => {
    const a = 2 * Math.PI * k / 12;
    return [fuc[0], fuc[1] + Math.cos(a) * 0.013, fuc[2] + Math.sin(a) * 0.013];
  }), [-1, 0, 0], 0);
  sweep(g, [[fuc[0] - 0.002, fuc[1], fuc[2]], [fuc[0] - 0.002, fuc[1], fuc[2] - 0.016]], 0.0025, 5, 10);
}

/** Round gauge proud of the panel. `kind` selects the dial drawn in the cockpit shader (mat 15). */
function roundGauge(g, y, z, d, kind, n) {
  const x = panelX(z) - 0.003;
  const r0 = d * 0.5, r2 = r0 * 0.88;
  const N = n, steps = 3;
  for (let k = 0; k < N; k++) {
    const a0 = 2 * Math.PI * k / N, a1 = a0 + 2 * Math.PI / N;
    for (let s = 0; s < steps; s++) {
      const t0 = s / steps, t1 = (s + 1) / steps;
      const rad = (t) => r0 + Math.sin(t * Math.PI * 0.5) * 0.0045;
      const proud = (t) => -(1 - Math.cos(t * Math.PI * 0.5)) * 0.0035;
      const p = (a, t) => [x + proud(t), y + Math.cos(a) * rad(t), z + Math.sin(a) * rad(t)];
      const out = Math.sin(((t0 + t1) * 0.5) * Math.PI * 0.5);
      const am = (a0 + a1) * 0.5;
      g.quad(p(a0, t0), p(a1, t0), p(a1, t1), p(a0, t1), [-Math.cos(((t0 + t1) * 0.5) * Math.PI * 0.5), Math.cos(am) * out, Math.sin(am) * out], 2);
    }
  }
  const base = g.v.length / 9;
  g.add([x - 0.001, y, z], [-1, 0, 0], [0.5, kind + 0.5], 15);
  for (let k = 0; k < N; k++) {
    const a = 2 * Math.PI * k / N;
    g.add(
      [x - 0.001, y + Math.cos(a) * r2, z + Math.sin(a) * r2],
      [-1, 0, 0], [0.5 + 0.46 * Math.cos(a), kind + 0.5 + 0.46 * Math.sin(a)], 15);
  }
  for (let k = 0; k < N; k++) g.idx.push(base, base + 1 + k, base + 1 + (k + 1) % N);
}

/** A small plate. `word` is packed into the integer part of u so the shader can pick a label. */
function placard(g, y, z, w, h, word) {
  const x = panelX(z) - 0.0025;
  const u0 = word + 0.04, u1 = word + 0.96;
  g.quad(
    [x, y - w / 2, z - h / 2], [x, y + w / 2, z - h / 2], [x, y + w / 2, z + h / 2], [x, y - w / 2, z + h / 2],
    [-1, 0, 0], 15, [[u0, 5.08], [u1, 5.08], [u1, 5.92], [u0, 5.92]]);
}

/** The packed panel: engine cluster, a second round column, breakers, placards, a red annunciator. */
function addDressing(g, sp) {
  const fine = sp.yoke[0] > 8;
  const n = fine ? 16 : 8;
  // Left engine and fuel cluster, clear of the tach.
  const zs = [-0.105, -0.055, 0.000, 0.055, 0.115];
  zs.forEach((z, i) => roundGauge(g, -0.475, z, 0.034, 1 + (i % 4), n));
  // A lower row under the six-pack: tach is already at the left, then two more round gauges.
  roundGauge(g, -0.250, 0.108, 0.060, 1, n);
  roundGauge(g, -0.145, 0.108, 0.060, 2, n);
  // VOR / CDI column in the gap between the six-pack and the radio stack.
  roundGauge(g, 0.055, -0.092, 0.062, 3, n);
  roundGauge(g, 0.055, -0.010, 0.062, 4, n);
  roundGauge(g, 0.055, 0.078, 0.056, 1, n);
  // Checklist card on the right edge of the panel, past the stack.
  placard(g, 0.455, -0.06, 0.08, 0.07, 1);
  placard(g, 0.455, 0.03, 0.08, 0.07, 2);
  placard(g, 0.455, 0.12, 0.08, 0.055, 0);
  placard(g, -0.405, -0.145, 0.026, 0.010, 0);
  placard(g, 0.045, -0.136, 0.040, 0.010, 1);
  placard(g, 0.24, 0.175, 0.046, 0.012, 2);
  // Red annunciator above the six-pack.
  {
    const z = -0.138, y = -0.055, x = panelX(z) - 0.003;
    g.quad([x, y - 0.028, z - 0.006], [x, y + 0.028, z - 0.006], [x, y + 0.028, z + 0.006], [x, y - 0.028, z + 0.006], [-1, 0, 0], 2);
    g.quad([x - 0.001, y - 0.022, z - 0.003], [x - 0.001, y + 0.022, z - 0.003], [x - 0.001, y + 0.022, z + 0.003], [x - 0.001, y - 0.022, z + 0.003], [-1, 0, 0], 7);
  }
  if (!fine) return;
  // The band under the six-pack, above the yokes: two switch rows and a placard, where the photo is packed.
  for (let row = 0; row < 2; row++) for (let i = 0; i < 7; i++) {
    const y = -0.16 + i * 0.048, z = 0.062 + row * 0.036;
    const x = panelX(z) - 0.003;
    g.quad([x, y - 0.010, z - 0.007], [x, y + 0.010, z - 0.007], [x, y + 0.010, z + 0.007], [x, y - 0.010, z + 0.007], [-1, 0, 0], 0);
    g.quad([x - 0.006, y - 0.0025, z], [x - 0.006, y + 0.0025, z], [x - 0.001, y + 0.0025, z - 0.012], [x - 0.001, y - 0.0025, z - 0.012], [-1, 0, 0], 12);
  }
  placard(g, -0.28, 0.100, 0.048, 0.014, 0);
  // A switch and breaker row across the lower panel, under the six-pack, where the photo is packed.
  for (let i = 0; i < 8; i++) {
    const y = -0.22 + i * 0.045, z = 0.155;
    const x = panelX(z) - 0.003;
    g.quad([x, y - 0.008, z - 0.006], [x, y + 0.008, z - 0.006], [x, y + 0.008, z + 0.006], [x, y - 0.008, z + 0.006], [-1, 0, 0], 0);
    g.quad([x - 0.005, y - 0.002, z], [x - 0.005, y + 0.002, z], [x - 0.001, y + 0.002, z - 0.010], [x - 0.001, y - 0.002, z - 0.010], [-1, 0, 0], 12);
  }
  // Circuit breakers in the gap between the round column and the radio stack, where the frame still sees them.
  for (let row = 0; row < 6; row++) for (let col = 0; col < 2; col++) {
    const y = 0.100 + col * 0.018, z = -0.10 + row * 0.038;
    const x = panelX(z) - 0.003;
    g.fan([x - 0.001, y, z], Array.from({ length: 6 }, (_, k) => {
      const a = 2 * Math.PI * k / 6;
      return [x - 0.001, y + Math.cos(a) * 0.004, z + Math.sin(a) * 0.004];
    }), [-1, 0, 0], 12);
  }
}

/** The cabin. `lod` is "high", "medium" or "low". Instruments are added by c172Cockpit, not here. */
export function addC172Interior(g, lod = "high") {
  const sp = specOf(lod);
  addPanel(g, sp);
  addRadios(g);
  addGlareshield(g, sp);
  addClock(g);
  addDressing(g, sp);
  addFrame(g, sp);
  addWindscreen(g, sp);
  addSeatsAndLiner(g, sp);
  addSwitches(g);
  addControls(g, sp);
}

export function bezelSegments(lod = "high") {
  const sp = specOf(lod);
  return { segments: sp.bezel[0], profile: sp.bezel[1] };
}

/**
 * Faces the glareshield must not cover: the six primary instruments, the tachometer and the trim card.
 * A sample on the face disc is occluded when a triangle that is not that instrument's own bezel, glass or screw
 * lies between the eye and the sample. Returns { ok, blocked }.
 */
export function occludedInstruments(geometry) {
  const v = geometry.v, idx = geometry.idx;
  const tris = [];
  for (let i = 0; i < idx.length; i += 3) {
    const ia = idx[i] * 9, ib = idx[i + 1] * 9, ic = idx[i + 2] * 9;
    const a = [v[ia], v[ia + 1], v[ia + 2]], b = [v[ib], v[ib + 1], v[ib + 2]], c = [v[ic], v[ic + 1], v[ic + 2]];
    const minX = Math.min(a[0], b[0], c[0]);
    if (minX > 0.66) continue;
    tris.push({
      a, b, c, mat: Math.round(v[ia + 8]),
      minY: Math.min(a[1], b[1], c[1]), maxY: Math.max(a[1], b[1], c[1]),
      minZ: Math.min(a[2], b[2], c[2]), maxZ: Math.max(a[2], b[2], c[2]),
    });
  }
  const targets = [
    ...Object.entries(C172_PANEL.instruments).map(([id, h]) => ({ id, y: h.y, z: h.z, r: h.d / 2, round: true })),
    { id: "trim", y: C172_PANEL.trim.y, z: C172_PANEL.trim.z, r: Math.hypot(C172_PANEL.trim.w, C172_PANEL.trim.h) / 2, round: false,
      hw: C172_PANEL.trim.w / 2, hh: C172_PANEL.trim.h / 2 },
  ];
  const blocked = [];
  for (const h of targets) {
    const faceX = panelX(h.z) + 0.007;
    const samples = [[h.y, h.z]];
    if (h.round) {
      for (let k = 0; k < 8; k++) {
        const a = 2 * Math.PI * k / 8;
        samples.push([h.y + Math.cos(a) * h.r * 0.55, h.z + Math.sin(a) * h.r * 0.55]);
        samples.push([h.y + Math.cos(a) * h.r * 0.92, h.z + Math.sin(a) * h.r * 0.92]);
      }
    } else {
      for (const sy of [-0.8, 0.8]) for (const sz of [-0.8, 0.8]) samples.push([h.y + sy * h.hw, h.z + sz * h.hh]);
    }
    let hit = false;
    for (const [y, z] of samples) {
      if (hit) break;
      const target = [faceX - 0.0004, y, z];
      const dir = sub(target, EYE);
      const minY = Math.min(EYE[1], y) - 0.03, maxY = Math.max(EYE[1], y) + 0.03;
      const minZ = Math.min(EYE[2], z) - 0.03, maxZ = Math.max(EYE[2], z) + 0.03;
      for (const t of tris) {
        if (t.maxY < minY || t.minY > maxY || t.maxZ < minZ || t.minZ > maxZ) continue;
        if (t.mat === 1 || t.mat === 2 || t.mat === 3 || t.mat === 12) {
          const cy = (t.a[1] + t.b[1] + t.c[1]) / 3, cz = (t.a[2] + t.b[2] + t.c[2]) / 3;
          if ((cy - h.y) ** 2 + (cz - h.z) ** 2 < (h.r * 1.55) ** 2) continue;
        }
        const ab = sub(t.b, t.a), ac = sub(t.c, t.a);
        const pvec = cross(dir, ac);
        const det = dot(ab, pvec);
        if (Math.abs(det) < 1e-12) continue;
        const inv = 1 / det;
        const tvec = sub(EYE, t.a);
        const u = dot(tvec, pvec) * inv;
        if (u < 0 || u > 1) continue;
        const qvec = cross(tvec, ab);
        const vv = dot(dir, qvec) * inv;
        if (vv < 0 || u + vv > 1) continue;
        const tt = dot(ac, qvec) * inv;
        if (tt > 0.03 && tt < 0.97) { hit = true; break; }
      }
    }
    if (hit) blocked.push(h.id);
  }
  return { ok: blocked.length === 0, blocked };
}
