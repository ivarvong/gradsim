// The 172P's cabin: the inner shell (the fuselage's mould line set in by the wall's thickness and trimmed at the same
// openings, so every window reveal and door jamb has real depth), headliner on its bows over the spar carry-throughs,
// floor and toe board, firewall, baggage compartment, the doors' inner panels (riding with the doors), glareshield
// with a padded lip, seats on rails with pleated cushions and welts, belts, visors, dome lamp, vents, small props.
// The instrument panel and everything on it is cockpit/panel.js; the moving controls are cockpit/controls.js.
//
// SOURCES: [POH] 172P handbook section 6 (cabin dimensions Figure 6-4: 48 in high and 39.5 in wide at the front
// seats, door opening 37 x 40.5 in; loading stations: front seats FS 34..46, rear seat FS 73, baggage area 1
// FS 82..108, area 2 FS 108..142) and section 7 (airframe and cabin features: seats, belts and the single diagonal
// shoulder harness stowed above the door, openable windows hinged at the top, wing-root ventilators, dome lamp);
// [GEOM] web/aircraft/c172-geometry.js (floor WL -11, headliner WL 37, glareshield, eye); [E] everything else, from
// photographs of 1980s 172 cabins as visual reference. The upholstery scheme is original to this repository.
import { ventilator } from "./vent.js";
import { add, sub, mul, mad, unit, cross, dot, len, lerp, linspace, mix, clamp, smooth, roundRect, toFrame, IN, DEG } from "../../geom/kernel.js";
import { X, Y, FS, WL, sectionAt, skin, skinNormal, skinZ, gAtY, OPENINGS } from "../lines.js";
import { SCREEN, GLARE, glareWL, glareBase as base, glareProfile, PANEL, LAMPS } from "../../../../../aircraft/c172-geometry.js";
import { JACKS, cellUV } from "./panel-layout.js";
import { onPanel, PANEL_R, PANEL_U, PANEL_N, P, S, WALL, FLOOR_WL, liner, gAtWL, wallFrame, pad, ribbon, loopTube, smoothTube } from "./cabin-kit.js";

/** The scheme ("slate", original): blue-grey vinyl bolsters and tweed centres, pale grey walls, off-white headliner,
 *  charcoal carpet, warm grey painted trim, black glareshield. Linear albedos. */
export const MATERIALS = [
  { name: "cabVinyl", baseColor: [0.085, 0.105, 0.14], metallic: 0, roughness: 0.58, coat: 0, kind: "plain", grain: "vinyl" },
  { name: "cabFabric", baseColor: [0.16, 0.19, 0.24], metallic: 0, roughness: 0.93, coat: 0, kind: "plain", grain: "fabric" },
  { name: "cabWall", baseColor: [0.36, 0.37, 0.38], metallic: 0, roughness: 0.62, coat: 0, kind: "trim" },
  { name: "cabHeadliner", baseColor: [0.60, 0.59, 0.55], metallic: 0, roughness: 0.7, coat: 0, kind: "trim", sort: 1 },
  { name: "cabCarpet", baseColor: [0.032, 0.036, 0.045], metallic: 0, roughness: 0.97, coat: 0, kind: "plain", grain: "carpet", f0cut: 0.6 },
  { name: "cabTrim", baseColor: [0.40, 0.40, 0.385], metallic: 0, roughness: 0.48, coat: 0, kind: "trim" },   // painted posts, window frames, jambs
  { name: "cabPlastic", baseColor: [0.27, 0.27, 0.265], metallic: 0, roughness: 0.55, coat: 0, kind: "trim" },   // moulded panels (baggage, kick)
  { name: "cabGlare", baseColor: [0.018, 0.018, 0.019], metallic: 0, roughness: 0.62, coat: 0, kind: "trim", sort: 2, f0cut: 0.15 },
  { name: "cabScrew", baseColor: [0.30, 0.29, 0.27], metallic: 1, roughness: 0.58, coat: 0, kind: "metal" },   // a head thirty years dull
  { name: "cabGrime", baseColor: [0.215, 0.195, 0.160], metallic: 0, roughness: 0.8, coat: 0, kind: "plain" },      // what gathers round a washer
  { name: "cabBare", baseColor: [0.175, 0.17, 0.158], metallic: 0, roughness: 0.5, coat: 0, kind: "plain" },           // primer and metal where paint cracked off
  { name: "cabWebbing", baseColor: [0.045, 0.047, 0.052], metallic: 0, roughness: 0.85, coat: 0, kind: "plain", grain: "fabric" },
  { name: "cabBlanket", baseColor: [0.10, 0.10, 0.105], metallic: 0, roughness: 0.9, coat: 0, kind: "plain", grain: "fabric" },   // firewall insulation
  { name: "cabLens", baseColor: [0.78, 0.76, 0.68], metallic: 0, roughness: 0.35, coat: 0, kind: "plain", emissive: 0 },          // dome lamp's lens (the renderer lights it)
  { name: "cabGrille", baseColor: [0.03, 0.03, 0.032], metallic: 0, roughness: 0.7, coat: 0, kind: "plain", grain: "pebble" },
  { name: "cabRed", baseColor: [0.55, 0.03, 0.025], metallic: 0, roughness: 0.4, coat: 0.5, kind: "plain" },
  { name: "cabChart", baseColor: [0.56, 0.55, 0.48], metallic: 0, roughness: 0.8, coat: 0, kind: "plain" },
  { name: "cabCard", baseColor: [0.52, 0.46, 0.30], metallic: 0, roughness: 0.55, coat: 0, kind: "plain" },
  { name: "cabPaper", baseColor: [0.70, 0.69, 0.64], metallic: 0, roughness: 0.8, coat: 0, kind: "plain" },
];

const sideSd = (o, p) => o.sd([p[0], p[1], Math.abs(p[2])]);
// Profiles for rim(): [a into the opening, b into the cabin].
const REVEAL = [[-0.013, 0], [-0.011, 0.0022], [-0.0015, 0.0027], [0, 0.0012]];   // a moulded frame; retainer() carries it on out to the glass
/**
 * The window's retainer: from the moulded frame's edge out to the acrylic, then a lip lying on it, so that no more than a line of the black
 * seal behind it shows (its inner face is 7 mm in from the skin, its edge 11.5 mm into the opening: fuselage.js SEAL). It is taken to the glass at each point of the loop, not a wall's thickness out: along the windscreen's head the lining hangs
 * lower than the wall is thick, and what stood there was a black gap a finger wide.
 */
function retainer(part, loop, gOf, mat) {
  const { pts, closed } = loop, n = pts.length;
  const rows = pts.map((q) => {
    const g = gOf(q.u, q.v), at = mad(skin(q.u, g), skinNormal(q.u, g), -0.0078);
    const lip = mad(at, q.out, 0.0105), a = mad(q.p, q.n, 0.0012);
    return [part.v(a, q.out, mat), part.v(at, q.out, mat), part.v(at, q.n, mat), part.v(lip, q.n, mat)];
  });
  const P = (k) => part.pos.slice(3 * k, 3 * k + 3), N = (k) => part.nrm.slice(3 * k, 3 * k + 3);
  const tri = (a, b, c) => { const t = cross(sub(P(b), P(a)), sub(P(c), P(a))); if (len(t) < 1e-12) return; if (dot(t, N(a)) >= 0) part.tri(a, b, c); else part.tri(a, c, b); };
  for (let i = 0; i < (closed ? n : n - 1); i++) { const a = rows[i], b = rows[(i + 1) % n]; for (const j of [0, 2]) { tri(a[j], b[j], b[j + 1]); tri(a[j], b[j + 1], a[j + 1]); } }
}
/** A no. 8 truss-head screw (head 8.2 mm across) in its countersunk cup washer, 11.4 mm: what holds a light airplane's trim. */
let trimScrews = 0;
function trimScrew(part, o, axis, turn, M) {
  // No two alike: most dull, a few bright, some painted over with the trim, some without their washer, and one place in sixteen empty.
  const h = Math.abs(Math.sin(++trimScrews * 12.9898) * 43758.5453) % 1, dull = h < 0.62 ? "cabScrew" : h < 0.74 ? "cabTrim" : h < 0.86 ? "steelDark" : "steel";
  turn += h * 23; o = mad(mad(o, unit(cross(axis, [0.3, 0.8, 0.5])), (h - 0.5) * 0.0024), axis, h < 0.3 ? 0 : -0.0004);
  if (h > 0.94) { part.lathe([[0.0030, 0.0004], [0.0001, 0.0003]], { origin: o, axis, segs: 12, mat: M("cavity") }); return; }
  // Under most: the paint cracked off round it, or the ring of dirt a cloth never reaches, with a ragged edge.
  if (h < 0.80) { const u = unit(cross(axis, [0.3, 0.8, 0.5])), v = cross(axis, u), n = 13, id = M(h * 9 % 1 < 0.55 ? "cabGrime" : "cabBare"), mid = part.v(mad(o, axis, 0.0005), axis, id), ring = Array.from({ length: n }, (_, k) => { const a = 2 * Math.PI * k / n, r = 0.0046 + 0.0026 * (Math.abs(Math.sin(trimScrews * 7.7 + k * 4.1) * 977) % 1); return part.v(mad(add(mul(u, r * Math.cos(a)), mul(v, r * Math.sin(a))), axis, 0).map((q, i) => q + o[i] + axis[i] * 0.0005), axis, id); }); for (let k = 0; k < n; k++) part.tri(mid, ring[k], ring[(k + 1) % n]); }
  // Three sorts: a truss head in a cup washer, a flat pan head without one, a countersunk head flush in its cup.
  const sort = h * 5 % 1, flush = sort > 0.70, high = flush ? 0.0013 : sort > 0.35 ? 0.0021 : 0.0017;
  if (h > 0.28 && sort < 0.35 || flush) part.lathe([[0.0057, 0.0002], [0.0055, 0.0011], [0.0043, 0.0014]], { origin: o, axis, segs: 12, mat: M(h < 0.74 && h > 0.62 ? "cabTrim" : flush ? "cabScrew" : "steelDark") });
  part.lathe(flush ? [[0.0043, 0.0011], [0.0001, 0.0013]] : sort > 0.35 ? [[0.0036, 0.0002], [0.0036, 0.0015], [0.0031, 0.0020], [0.0001, 0.0021]] : [[0.0041, 0.0002], [0.0040, 0.0008], [0.0026, 0.0015], [0.0001, 0.0017]], { origin: o, axis, segs: 12, mat: M(dull) });
  const x0 = unit(cross(axis, Math.abs(axis[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0])), y0 = cross(axis, x0), c = Math.cos(turn), s = Math.sin(turn);
  const x = add(mul(x0, c), mul(y0, s)), y = cross(axis, x), top = mad(o, axis, high + 0.0002);
  for (const [a, b] of h > 0.52 && h < 0.62 ? [[x, y]] : [[x, y], [y, mul(x, -1)]]) part.polygon([[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([i, j]) => mad(mad(top, a, i * 0.0021), b, j * 0.00042)), axis, M(h > 0.3 ? "cavity" : "steelDark"));
}
/** A sheet or a folded chart standing in a pocket: a body 2 mm thick, and on its face the print (art.js paper) with one corner turned down. hx, hy half its size (m). */
function paper(part, f, hx, hy, mat, M, ear) {
  if (dot(cross(f.x, f.y), f.z) < 0) { f = { ...f, x: mul(f.x, -1) }; ear = -ear; }     // (the pocket's own frame is left-handed on both sides)
  part.rbox([0, 0, 0], [hx - 0.0004, hy - 0.0004, 0.0010], 0.0005, { frame: f, mat: M(mat), segs: 1 });
  const e = 0.017, z = 0.0013, uv = (x, y) => [...cellUV("paper", 0.5 + x / (2 * hx) * (mat === "cabCard" ? 0.6 : 0.98), 0.5 - y / (2 * hy) * 0.98), 1, 1], L = (x, y, h = z) => toFrame(f, [x, y, h]);
  const c = [[-hx, -hy], [hx, -hy], [hx, hy - e], [hx - e, hy], [-hx, hy]].map(([x, y]) => [x * ear, y]);
  const id = c.map(([x, y]) => part.v(L(x, y), f.z, M("artPaper"), uv(x * ear, y)));
  const tri = (i, j, k, w) => (ear > 0 ? part.tri(w[i], w[j], w[k]) : part.tri(w[i], w[k], w[j]));
  tri(0, 1, 2, id); tri(0, 2, 3, id); tri(0, 3, 4, id);
  const n = unit(add(f.z, mul(add(f.x.map((v) => v * ear), f.y), 0.35))), g = [[hx, hy - e, z], [hx - e, hy, z], [hx - e * 0.94, hy - e * 0.90, z + 0.0022]].map(([x, y, h]) => part.v(L(x * ear, y, h), n, M(mat)));
  tri(0, 1, 2, g);
}
/** Screws along a trim loop, `gap` metres apart, `a` metres back from its edge and `b` proud; where: which of them stand (B). */
function screwsAlong(part, loop, gap, a, b, M, where = () => true) {
  const { pts, closed } = loop, n = pts.length, step = pts.map((q, i) => (i + 1 < n || closed ? len(sub(pts[(i + 1) % n].p, q.p)) : 0));
  const total = step.reduce((x, y) => x + y, 0), count = Math.max(1, Math.round(total / gap));
  let s = 0, k = 0;
  for (let i = 0; i < n && k < count; i++) {
    while (k < count && s + step[i] >= (k + 0.5) * total / count) {
      const q = pts[i], t = ((k + 0.5) * total / count - s) / Math.max(step[i], 1e-9), p = mad(mad(lerp(q.p, pts[(i + 1) % n].p, t), q.out, -a), q.n, b);
      if (where(p)) trimScrew(part, p, q.n, 0.7 + 2.4 * k, M);
      k++;
    }
    s += step[i];
  }
}
/** The pilot's door's decal: FS, WL and turn. CHOSEN: clear of the window, the seal, the screws and the pull. */
const DECAL = { fs: 31.2, wl: 17.6, turn: 0.035 };
/** A point of the cabin's side wall, taken along z to the liner itself (the wall is curved, a decal follows it). */
const skinWall = (p, side) => liner(p[0], gAtY(p[0], p[1], side));
/** Where sleeves, belts and seal tools pass, the paint is off the frame's edge in small flakes, in runs with sound paint between (CHOSEN: 1 to 4 mm, 25 a metre). */
function chipsAlong(part, loop, M, where) {
  const { pts, closed } = loop, n = pts.length, h = (k) => Math.abs(Math.sin(k * 91.7 + n) * 43758.5453) % 1, id = [M("cabBare"), M("cabGrime")];
  let s = 0, k = 0;
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const a = pts[i], b = pts[(i + 1) % n], l = len(sub(b.p, a.p));
    for (s += l; s > 0.04 * (0.4 + 1.2 * h(k)); k++) {
      s -= 0.04 * (0.4 + 1.2 * h(k));
      if (Math.sin(k * 0.21 + n) < -0.1) continue;
      const c = mad(mad(lerp(a.p, b.p, h(k + 0.3)), a.out, -0.0021 - 0.0012 * h(k + 0.7)), a.n, 0.0029), r = 0.0005 + 0.0016 * h(k + 0.9) ** 2, m = 6;
      if (!where(c)) continue;
      const v = Array.from({ length: m }, (_, j) => { const t = 2 * Math.PI * j / m, q = r * (0.5 + h(k + j * 1.7)); return part.v(mad(mad(c, a.t, q * 1.9 * Math.cos(t)), a.out, Math.min(0.0010, q * Math.sin(t))), a.n, id[h(k + 0.1) < 0.8 ? 0 : 1]); });
      const at = (q) => part.pos.slice(3 * q, 3 * q + 3);
      for (let j = 1; j + 1 < m; j++) { const [p, q, r2] = [v[0], v[j], v[j + 1]], t = dot(cross(sub(at(q), at(p)), sub(at(r2), at(p))), a.n); if (t > 0) part.tri(p, q, r2); else if (t < 0) part.tri(p, r2, q); }
    }
  }
}
const JAMB = [[0, 0], [0.0006, -0.001], [0.0006, -(WALL - 0.002)]];

// The trim contour crosses each triangle at arbitrary intervals. A tangent
// from a long edge and a tiny one can fold a wide gasket over itself. Measure
// the tangent over equal distances on either side while keeping every joint.
function rimPath(loop) {
  const { pts, closed } = loop, n = pts.length;
  const along = (i, dir) => {
    let left = 0.012;
    for (let k = 1; k < n; k++) {
      if (!closed && (i + dir < 0 || i + dir >= n)) break;
      const j = (i + dir + n) % n, a = pts[i].p, b = pts[j].p, d = len(sub(b, a));
      if (d >= left) return lerp(a, b, left / d);
      left -= d;
      i = j;
    }
    return pts[i].p;
  };
  return { closed, pts: pts.map((pt, i) => {
    const t = unit(sub(along(i, 1), along(i, -1))), out = unit(cross(t, pt.n));
    return { ...pt, t, out: dot(out, pt.out) < 0 ? mul(out, -1) : out };
  }) };
}

export function generate(model) {
  const d = model.detail, M = (n) => model.mat(n), q = Math.sqrt(d);
  const I = { group: "interior" };
  const cab = model.part("cabin", I), fine = 0.013 / q;
  // The toe board rises to the firewall; aft of the rear seat the floor rises with the belly, 2.3 in above it (the
  // measured belly line, lines.js [NASA], climbs through WL -11 by FS 105).
  const floorWL = (fs) => FLOOR_WL + 0.72 * 0.9 * Math.log(1 + Math.exp((11 - fs) / 0.9)) + 0.6 * Math.log(1 + Math.exp((WL(sectionAt(fs).bot) + 2.3 - FLOOR_WL) / 0.6));
  const floorZ = (fs, wl) => Math.max(0.02, skinZ(X(fs), Y(wl)) - WALL + 0.003);

  // ---- The inner shell -------------------------------------------------------------------------------------------
  const onSide = (g) => Math.abs(g) > 0.12 && Math.abs(g) < 0.95;
  // A compressed bulb on the fixed jamb bridges the two trim setbacks (7 + 3 mm).
  // Its outer lip turns under the door trim, leaving the door free to swing away.
  const seal = [[-0.003, -0.005], [-0.001, 0], [0.002, 0.0015], [0.006, 0.002],
    [0.009, 0.001], [0.013, -0.001], [0.019, -0.003], [0.019, -0.009]];
  const screws = d >= 0.75, front = (p) => p[0] > X(68) && p[1] > Y(FLOOR_WL + 3);   // a phone's mesh leaves them out, and nobody at the panel sees those behind
  const rims = (part, loops, test, gOf) => {
    for (const raw of loops) {
      const loop = rimPath(raw);
      const kind = test(loop.pts[Math.floor(loop.pts.length / 2)]);
      if (kind === "window") {
        part.rim(loop, REVEAL, { mat: M("cabTrim") });
        retainer(part, loop, gOf, M("cabTrim"));
        if (screws) { screwsAlong(part, loop, 0.21, 0.0068, 0.0022, M, front); chipsAlong(part, loop, M, front); }
      }
      if (kind === "door") {
        part.rim(loop, JAMB, { mat: M("cabTrim") });
        if (part === cab) part.rim(loop, seal, { mat: M("rubber") });
        if (screws) screwsAlong(part, loop, part === cab ? 0.19 : 0.24, part === cab ? 0.013 : 0.016, 0, M, (p) => front(p) && (part === cab || p[1] < Y(11)));
      }
    }
  };
  {
    // Main shell, the firewall back to the baggage bulkhead: floor to floor over the roof.
    const xs = linspace(X(108), X(1.5), Math.round((X(1.5) - X(108)) / fine)), qs = linspace(-1, 1, Math.round(190 * q));
    const gOf = (x, t) => t * gAtWL(x, floorWL(FS(x)) - 0.4);
    const clip = (x, t) => {
      const g = gOf(x, t), p = skin(x, g);
      let m = Math.min(OPENINGS.windscreen.sd(p), OPENINGS.backWindow.sd(p));
      if (onSide(g)) m = Math.min(m, sideSd(OPENINGS.door, p) - 0.007, sideSd(OPENINGS.rearWindow, p));
      return m;
    };
    const kindOf = (pt) => {
      const p = skin(pt.u, gOf(pt.u, pt.v)), e = 0.003;
      if (onSide(gOf(pt.u, pt.v)) && Math.abs(sideSd(OPENINGS.door, p) - 0.007) < e) return "door";
      return Math.min(Math.abs(OPENINGS.windscreen.sd(p)), Math.abs(OPENINGS.backWindow.sd(p)), Math.abs(sideSd(OPENINGS.rearWindow, p))) < e ? "window" : "none";
    };
    const shell = (x, t) => liner(x, gOf(x, t));
    const { loops } = cab.surface(shell, xs, qs, {
      clip, mat: M("cabWall"), bands: [[Y(12.6), M("cabTrim")], [Y(29.7), M("cabHeadliner")]],
    });
    rims(cab, loops, kindOf, gOf);
    // Baggage area 2 (FS 108..142) on its raised floor.
    const xb = linspace(X(142), X(108), Math.round((X(108) - X(142)) / (fine * 1.6)));
    const gB = (x, t) => t * gAtWL(x, 4);
    const rb = cab.surface((x, t) => liner(x, gB(x, t)), xb, linspace(-1, 1, Math.round(120 * q)), { mat: M("cabPlastic"), clip: (x, t) => OPENINGS.backWindow.sd(skin(x, gB(x, t))) });
    rims(cab, rb.loops, () => "window", gB);

  }

  // ---- Floor, toe board, firewall, baggage ----------------------------------------------------------------------------
  S(cab, (fs, t) => [X(fs), Y(floorWL(fs)), t * floorZ(fs, floorWL(fs))], linspace(1.5, 108, Math.round(140 * q)), linspace(-1, 1, Math.round(28 * q)), { mat: M("cabCarpet") }, [0, 1, 0]);
  S(cab, (t, wl) => [X(1.5), Y(wl), t * floorZ(1.5, wl)], linspace(-1, 1, 20), linspace(floorWL(1.5), WL(sectionAt(1.5).top - WALL), 32), { mat: M("cabBlanket") }, [-1, 0, 0]);
  S(cab, (t, wl) => [X(108), Y(wl), t * floorZ(108, wl)], linspace(-1, 1, 20), linspace(floorWL(108), 4, 10), { mat: M("cabPlastic") }, [1, 0, 0]);
  S(cab, (fs, t) => [X(fs), Y(4), t * floorZ(fs, 4)], linspace(108, 142, 24), linspace(-1, 1, 20), { mat: M("cabCarpet") }, [0, 1, 0]);
  { const x = X(142), g0 = gAtWL(x, 4), c = [x, Y(4), 0]; S(cab, (t, r) => { const p = liner(x, t * g0); return [x, c[1] + (p[1] - c[1]) * r, p[2] * r]; }, linspace(-1, 1, 40), linspace(0.02, 1, 6), { mat: M("cabPlastic") }, [1, 0, 0]); }
  // Baggage floor panel (area 1), a little proud of the carpet, with its tie-down rings; the net's anchors on the wall.
  S(cab, (fs, t) => [X(fs), Y(floorWL(fs) + 0.4), t * 15.5 * IN], linspace(82.4, 107.6, 12), linspace(-1, 1, 4), { mat: M("cabPlastic") }, [0, 1, 0]);
  S(cab, (h, t) => [X(82.4), Y(floorWL(82.4) + 0.4 * h), t * 15.5 * IN], [0, 1], linspace(-1, 1, 4), { mat: M("cabPlastic") }, [1, 0, 0]);
  for (const [fs, bl] of [[84, -14.5], [84, 14.5], [106, -13], [106, 13]]) {
    const c = P(fs, bl, floorWL(fs) + 0.45);
    cab.lathe([[0.004, 0], [0.011, 0], [0.011, 0.003], [0.004, 0.004]], { origin: c, axis: [0, 1, 0], segs: 12, mat: M("steelDark") });
    loopTube(cab, Array.from({ length: 8 }, (_, k) => { const a = Math.PI * 2 * k / 8; return add(c, [0.011 * Math.cos(a), 0.012 + 0.011 * Math.sin(a), 0]); }), 0.0022, M("steel"), 6);
  }
  // Door sills: an aluminium tread plate along each opening's foot.
  for (const s of [-1, 1]) for (let k = 0; k < 1; k++) {
    const z = s * (floorZ(47, FLOOR_WL) - 0.022);
    cab.rbox([X(46.5), Y(FLOOR_WL) + 0.003, z], [17.2 * IN, 0.003, 0.02], 0.002, { mat: M("aluminium") });
    for (let i = 0; i < 9; i++) cab.rbox([X(46.5), Y(FLOOR_WL) + 0.0065, z + (i - 4) * 0.0042], [16.9 * IN, 0.0008, 0.0011], 0.0007, { mat: M("aluminium"), segs: 1 });
  }
  // The fuel selector's plinth between the front seats' feet (the selector is controls').
  cab.rbox(P(29, 0, FLOOR_WL + 0.55), [3.4 * IN, 0.55 * IN, 3.0 * IN], 0.008, { mat: M("cabPlastic") });

  // ---- The doors' inner panels (they ride with the doors) ---------------------------------------------------------
  for (const s of [-1, 1]) {
    const name = s < 0 ? "doorL" : "doorR", trim = model.part(name + "Trim", { ...I, anim: { parent: name } });
    const gs = [X(27), X(46), X(66)].flatMap((x) => [gAtY(x, Y(FLOOR_WL - 1.5), s), gAtY(x, Y(31), s)]), g0 = Math.min(...gs), g1 = Math.max(...gs);
    // Resolve the narrow header between the two cuts even at phone detail.
    const step = Math.min(fine, 0.018);
    const us = linspace(X(66), X(26.5), Math.round((X(26.5) - X(66)) / step));
    const vs = linspace(g0, g1, Math.round(Math.abs(g1 - g0) * 1.7 / step));
    const clip = (x, g) => { const p = skin(x, g); return Math.min(-sideSd(OPENINGS.door, p) - 0.003, sideSd(OPENINGS.doorWindow, p), (p[1] - Y(FLOOR_WL - 0.8)) * 1); };
    const { loops } = trim.surface((x, g) => liner(x, g), us, vs, {
      clip, mat: M("cabWall"), bands: [[Y(12.4), M("cabTrim")]],
    });
    rims(trim, loops, pt => Math.abs(sideSd(OPENINGS.doorWindow, skin(pt.u, pt.v))) < 0.003 ? "window" : "door", (x, g) => g);
    // Forward and inward are fixed in the wall frame, so its local Y points
    // down on the right. Heights on the drawing run up on both doors.
    const W = (fs, wl) => wallFrame(fs, wl, s), L = (f, a) => toFrame(f, [a[0] * IN, -s * a[1] * IN, a[2] * IN]);
    // On the pilot's side a decal on the frame ahead of the window, its lower forward corner off the sheet and curling (one door only: no two sides of a cabin are alike).
    if (s < 0 && d >= 0.75) {
      const w = W(DECAL.fs, DECAL.wl), up = w.y[1] < 0 ? mul(w.y, -1) : w.y, right = cross(up, w.z), c = Math.cos(DECAL.turn), n = Math.sin(DECAL.turn), hw = 0.56 * IN, hh = 0.38 * IN;
      const X1 = add(mul(right, c), mul(up, n)), Y1 = cross(w.z, X1), high = (x, y) => 0.0004 + 0.0042 * Math.max(0, x / hw * 0.6 - y / hh * 0.6 - 0.62) ** 1.5;
      const at = (x, y) => { const q = add(w.o, add(mul(X1, x), mul(Y1, y))); return mad(skinWall(q, s), w.z, high(x, y)); };
      S(trim, (x, y) => at(x, y), linspace(-hw, hw, 9), linspace(-hh, hh, 7), { mat: M("artPaper"), uv: (x, y) => [...cellUV("decal", 0.5 + x / (2 * hw), 0.5 - y / (2 * hh)), 1, 1] }, w.z);
    }
    // Armrest: a padded rail with the pull moulded over it.
    let f = W(47.5, 2.2);
    pad(trim, { o: L(f, [0, 0.9, 1.25]), x: f.x, y: mul(f.z, -1), z: mul(f.y, -s) }, 7.6 * IN, 1.25 * IN, { r: 0.012, depth: 1.7 * IN, corner: 0.028, crown: 0.004, mat: M("cabVinyl"), seg: [56, 8] });
    smoothTube(trim, [[-3.4, 3.0, 0.1], [-2.6, 3.6, 1.2], [0, 3.8, 1.45], [2.6, 3.6, 1.2], [3.4, 3.0, 0.1]].map((a) => L(f, a)), 0.0085, M("cabVinyl"), { segs: 10 });
    // Inner handle in its escutcheon, and the lock.
    f = W(36.5, 4.6);
    trim.prism(roundRect(2.4 * IN, 1.0 * IN, 0.5 * IN, 6), { frame: f, z0: -0.001, z1: 0.005, bevel: 0.002, mat: M("plasticBlack") });
    trim.lathe([[0, 0.004], [0.009, 0.004], [0.009, 0.013], [0.006, 0.016], [0, 0.016]], { origin: L(f, [1.5, 0, 0]), axis: f.z, segs: 14, mat: M("chrome") });
    trim.rbox([-0.4 * IN, 0, 0.014], [1.5 * IN, 0.3 * IN, 0.004], 0.003, { frame: { ...f, o: L(f, [1.5, 0, 0]) }, mat: M("chrome") });
    trim.lathe([[0, 0], [0.006, 0], [0.005, 0.012], [0, 0.013]], { origin: L(f, [-3.6, 0.2, 0]), axis: f.z, segs: 10, mat: M("plasticBlack") });
    // Map pocket low and forward: a pouch with an elastic lip.
    f = W(41, -5.2);
    pad(trim, { o: L(f, [0, 0, 0.75]), x: f.x, y: f.y, z: f.z }, 7.2 * IN, 3.0 * IN, { r: 0.012, depth: 0.75 * IN, corner: 0.03, crown: 0.006, mat: M("cabWall"), seg: [56, 8], back: false });
    smoothTube(trim, [[-6.9, 3.0, 0.5], [-3, 2.75, 1.0], [3, 2.75, 1.0], [6.9, 3.0, 0.5]].map((a) => L(f, a)), 0.004, M("cabVinyl"), { segs: 8 });
    // What a used airplane's doors have: a strip of carpet along the foot with its binding, and a folded chart and a checklist in the pocket.
    if (d >= 0.75) {
      const strip = (wl0, wl1, t, mat) => S(trim, (fs, wl) => { const w = W(fs, wl); return mad(w.o, w.z, t * IN); }, linspace(33.6, 60, 40), linspace(wl0, wl1, 5), { mat: M(mat) }, W(46, -9).z);
      strip(-10.6, -8.75, 0.14, "cabCarpet"); strip(-8.78, -8.5, 0.19, "cabVinyl");
      const slip = (x, y, tilt, hx, hy, z, mat) => { const c = Math.cos(tilt), n = Math.sin(tilt), X1 = add(mul(f.x, c), mul(f.y, n)); const up = cross(f.z, X1), turn = up[1] < 0 ? -1 : 1; paper(trim, { o: L(f, [x, y, z]), x: mul(X1, turn), y: mul(up, turn), z: f.z }, hx * IN, hy * IN, mat, M, x > 1 ? 1 : -1); };
      slip(1.4, 1.7, 0.09, 2.6, 2.7, 0.52, "cabPaper"); slip(0.9, 1.55, 0.15, 2.5, 2.7, 0.40, "cabChart"); slip(-3.2, 1.2, -0.12, 1.7, 2.6, 0.55, "cabCard");
    }
    // The window: its latch on the sill rail and the hinge along its head (the 172's windows open outward from the bottom).
    f = W(47, 12.55);
    trim.rbox([0, 0, 0.004], [0.9 * IN, 0.3 * IN, 0.004], 0.002, { frame: f, mat: M("plasticBlack") });
    trim.rbox([0.5 * IN, -s * 0.25 * IN, 0.011], [1.1 * IN, 0.16 * IN, 0.0035], 0.002, { frame: f, mat: M("plasticBlack") });
    // Hinge knuckles on a continuous pin, bedded in the curved reveal.
    const hinge = (fs, offset) => { const w = W(fs, 27.6); return mad(w.o, w.z, offset); };
    trim.tube(linspace(35.5, 60.5, 32).map(fs => hinge(fs, 0.004)), 0.0017, { segs: 10, mat: M("steelDark") });
    for (const sign of [-1, 1]) {
      const leaf = (fs, v) => {
        const w = W(fs, 27.6 + sign * (0.22 + 0.14 * Math.min(1, v)));
        return mad(w.o, w.z, v > 1 ? 0.003 - (v - 1) * 0.004 : 0.003);
      };
      S(trim, leaf, linspace(35.5, 60.5, 32), [-1, 1, 2], { mat: M("aluminium") }, W(48, 27.6).z);
      for (let fs = 36; fs <= 60; fs += 4) {
        const w = W(fs, 27.6 + sign * 0.26);
        trim.lathe([[0.0021, 0.002], [0.0021, 0.0036], [0.0016, 0.0042], [0, 0.0044]],
          { origin: w.o, axis: w.z, mat: M("steelDark"), segs: 10 });
      }
    }
    for (let k = 0; k < 25; k++) {
      const fs = 35.5 + k;
      trim.tube([hinge(fs + 0.025, 0.004), hinge(fs + 0.975, 0.004)], 0.0033, { segs: 14, mat: M("aluminium") });
      const w = W(fs + 0.5, 27.6);
      trim.rbox([0, (k % 2 ? -1 : 1) * s * 0.0025, 0.002], [0.012, 0.003, 0.0008], 0.0006,
        { frame: w, mat: M("aluminium"), segs: 1 });
    }
  }

  // ---- Rear side walls: armrests with ash trays (1980s) ------------------------------------------------------------------
  for (const s of [-1, 1]) {
    const f = wallFrame(75.5, 2.0, s), L = (a) => toFrame(f, [a[0] * IN, -s * a[1] * IN, a[2] * IN]);
    pad(cab, { o: L([0, 0.9, 1.2]), x: f.x, y: mul(f.z, -1), z: mul(f.y, -s) }, 6.2 * IN, 1.2 * IN, { r: 0.012, depth: 1.6 * IN, corner: 0.026, crown: 0.004, mat: M("cabVinyl"), seg: [48, 8] });
    cab.prism(roundRect(1.4 * IN, 0.6 * IN, 0.2 * IN, 4), { frame: { ...f, o: L([0, -2.2, 0]) }, z0: -0.001, z1: 0.004, bevel: 0.0015, mat: M("chrome") });
  }

  // ---- Glareshield ----------------------------------------------------------------------------------------------------
  {
    const gl = model.part("glareshield", I), HB = PANEL.halfWidth, rho = 0.82;   // half breadth, lip roll radius (in)
    const shoulder = 17.5;
    // The shelf runs forward until it meets the glass of the measured loft, 0.45 in inside its skin.
    const seen = new Map(), clear = (f, bl, drop) => f > SCREEN.baseFS + 0.35 && skinZ(X(f), Y(glareWL(f, bl) - drop)) / IN - 0.45 > Math.abs(bl);
    const edge = (bl, drop) => {
      if (seen.has(bl)) return seen.get(bl);
      let f = GLARE.lipFS - rho;
      while (clear(f - 0.4, bl, drop)) f -= 0.4;
      let g = f - 0.4;
      for (let k = 0; k < 6; k++) { const m = (f + g) / 2; if (clear(m, bl, drop)) f = m; else g = m; }
      seen.set(bl, f); return f;
    };
    // Its forward edge turns down into the gap at the glass.
    // A moulded cover: its edge is one clean curve, sprung a little along its length and dented once, by a knee or a bag (inches).
    const wave = (a, b) => clamp((b - 0.72) / 0.25) * clamp((2.6 - b) / 0.5) * (0.016 * Math.sin(a * 0.31 + 2.1) - 0.045 * Math.exp(-(((a + 15.6) / 0.9) ** 2)));
    const fn = (a, b) => { const p = glareProfile(a, Math.max(0, b), edge); return P(p[0], p[1], p[2] + 1.4 * Math.min(0, b) + (d >= 0.75 ? wave(a, b) : 0)); };
    const profile = [-1, ...linspace(0, 1, Math.round(26 * q)), ...linspace(1, 2, 12).slice(1), ...linspace(2, 3, 5).slice(1)];
    S(gl, fn, linspace(-HB, HB, Math.round((d >= 0.75 ? 230 : 144) * q)), profile, { mat: M("cabGlare"), probe: [0.01, 0.5] }, [0, 1, 0]);
    for (const side of [-1, 1]) {
      // Side bolsters run aft from the panel edges to the door posts.
      gl.rbox(P(21.7, side * 20.02, 2.65), [6.1 * IN, 9.25 * IN, 0.49 * IN], side < 0 ? 0.0042 : 0.0036, { mat: M("cabWall"), segs: 3 });
      // The kick panel's own things: its screws, and a pocket with an elastic top.
      if (d >= 0.75) for (const [fs, wl] of [[17.2, 10.6], [21.6, 10.8], [26.4, 10.7], [26.5, 4.4], [26.4, -1.6], [17.2, -1.4], [17.1, 4.6]]) trimScrew(gl, P(fs, side * 19.53, wl), [0, 0, -side], fs * 3 + wl, M);
      if (d < 0.75) continue;
      const pf = { o: P(21.8, side * 19.05, 0.4), x: [side, 0, 0], y: [0, 1, 0], z: [0, 0, -side] };
      pad(gl, pf, 4.1 * IN, 2.7 * IN, { r: 0.009, depth: 0.5 * IN, corner: 0.022, crown: 0.004, mat: M("cabWall"), seg: [40, 6], back: false });
      // A chart folded small and the checklist stand in it, and a strip of carpet, bound along its top, covers the panel's foot.
      for (const [x, y, tilt, hx, hy, z, mat] of [[0.7, 1.75, 0.07, 2.0, 2.5, -0.30, "cabChart"], [1.0, 1.55, 0.16, 1.9, 2.5, -0.38, "cabPaper"], [-1.9, 1.5, -0.10, 1.5, 2.2, -0.24, "cabCard"]]) {
        const cx = Math.cos(tilt), sx = Math.sin(tilt);
        paper(gl, { o: toFrame(pf, [x * IN, y * IN, z * IN]), x: add(mul(pf.x, cx), mul(pf.y, sx)), y: add(mul(pf.x, -sx), mul(pf.y, cx)), z: pf.z }, hx * IN, hy * IN, mat, M, x > 0.8 ? -1 : 1);
      }
      gl.rbox(P(21.7, side * 19.52, -4.9), [5.95 * IN, 1.65 * IN, 0.07 * IN], 0.0016, { mat: M("cabCarpet"), segs: 2 });
      gl.rbox(P(21.7, side * 19.49, -3.2), [5.95 * IN, 0.11 * IN, 0.09 * IN], 0.002, { mat: M("cabVinyl"), segs: 2 });
      smoothTube(gl, [[-3.9, 2.5, -0.35], [-2, 2.55, 0.02], [2, 2.55, 0.02], [3.9, 2.5, -0.35]].map((a) => toFrame(pf, a.map((v) => v * IN))), 0.0035, M("cabVinyl"), { segs: 8 });
    }
    // Defroster outlets at the windscreen's base.
    for (const s of [-1, 1]) {
      const bl = s * 7.5, fs = base(bl) + 1.3, o = P(fs, bl, glareWL(fs, bl)), up = unit([GLARE.lipWL - GLARE.baseWL, GLARE.lipFS - SCREEN.baseFS, 0]), f = { o, x: [0, 0, 1], y: [up[1], -up[0], 0], z: up };
      gl.prism(roundRect(2.6 * IN, 0.42 * IN, 0.3 * IN, 5), { frame: f, z0: -0.002, z1: 0.0035, bevel: 0.0015, mat: M("plasticBlack"), capMat: M("cavity") });
      for (let k = -3; k <= 3; k++) gl.rbox([k * 0.7 * IN, 0, 0.0035], [0.0012, 0.36 * IN, 0.001], 0.0008, { frame: f, mat: M("plasticBlack"), segs: 1 });
    }
  }

  // ---- Seats -----------------------------------------------------------------------------------------------------------
  const ROLLS = { pitch: 2.3 * IN, depth: 0.0055, along: "y" };
  const SEATING = { mat: M("cabVinyl"), inner: M("cabFabric"), pleat: ROLLS, piping: M("cabVinyl") };
  const backFrame = (o, recl) => { const z = [Math.cos(recl), Math.sin(recl), 0], x = [0, 0, -1]; return { o, x, y: cross(z, x), z }; };
  // The front seat's side profile, inches [NASA: NTRS 20160005895, Figure 25, a 172M; docs/c172-photogrammetry.md]: rails are BL.
  const SEAT = { tilt: 12, cushionWL: -2.0, cushion: 3.4, back: 24.4, thick: 4.2, rest: [10, 3.5, 3.9], rails: [17.0, 6.6] };
  const SLIDE = { slide: { axis: [-1, 0, 0] }, input: "controls.seat" };
  const frontSeat = (name, bl) => {
    // The left seat goes with its pilot (`controls.seat`, metres aft: web/aircraft/pilot-eye.js), and its lap belt with it.
    const seat = model.part(name, name === "seatL" ? { ...I, anim: SLIDE } : I), sg = bl < 0 ? -1 : 1;
    // Its profile is measured on a real 172M's, from NASA's photograph through the open door (SEAT): the cushion slopes back
    // 12 degrees and is 3.4 in deep at the side, the back is 24.4 in long and 4.2 in thick, the headrest low, wide and
    // seated on the back. The back's recline (14 degrees here, 25 in the photograph) is adjustable and is ours.
    const tilt = SEAT.tilt * DEG, cz = [-Math.sin(tilt), Math.cos(tilt), 0], cx = [0, 0, 1], cf = { o: P(39, bl, SEAT.cushionWL), x: cx, y: cross(cz, cx), z: cz };
    const hx = 8.75 * IN, hy = 9.0 * IN;
    pad(seat, cf, hx, hy, { r: 0.04, depth: SEAT.cushion * IN, corner: 0.07, crown: 0.016, ...SEATING, seg: [96, 22] });
    // Back (reclined 14 degrees), with its pocket behind.
    const recl = 14 * DEG, bf0 = backFrame([0, 0, 0], recl), bo = mad(mad(P(48.2, bl, -3.0), bf0.y, 9.0 * IN), bf0.z, 3.3 * IN), bf = { ...bf0, o: bo };
    const bx = 8.5 * IN, by = SEAT.back / 2 * IN, bd = SEAT.thick * IN;
    pad(seat, bf, bx, by, { r: 0.045, depth: bd, corner: 0.075, crown: 0.02, ...SEATING, seg: [96, 22] });
    const rf = { o: mad(mad(bo, bf.z, -bd), bf.y, -4.5 * IN), x: mul(bf.x, -1), y: bf.y, z: mul(bf.z, -1) };
    pad(seat, { ...rf, o: mad(rf.o, rf.z, 0.016) }, 6.6 * IN, 4.6 * IN, { r: 0.01, depth: 0.016, corner: 0.03, crown: 0.008, mat: M("cabVinyl"), seg: [48, 8], back: false });
    smoothTube(seat, [[-6.4, 4.6, 0.3], [-3, 4.4, 0.75], [3, 4.4, 0.75], [6.4, 4.6, 0.3]].map((a) => toFrame(rf, a.map((v) => v * IN))), 0.0035, M("cabVinyl"), { segs: 8 });
    // Headrest on two chromed posts.
    const ho = mad(mad(bo, bf.y, by + (SEAT.rest[1] / 2 + 0.15) * IN), bf.z, -0.1 * IN);
    pad(seat, { ...bf, o: ho }, SEAT.rest[0] / 2 * IN, SEAT.rest[1] / 2 * IN, { r: 0.036, depth: SEAT.rest[2] * IN, corner: 0.05, crown: 0.012, mat: M("cabVinyl"), seg: [56, 12] });
    for (const k of [-1, 1]) seat.tube([mad(mad(bo, bf.y, by - 1.5 * IN), bf.x, k * 2.2 * IN), mad(mad(ho, bf.y, -0.6 * IN), bf.x, k * 2.2 * IN)].map((p) => mad(p, bf.z, -1.6 * IN)), 0.005, { segs: 10, mat: M("chrome"), caps: "none" });
    // Frame: the pan under the cushion, and either side a pressed plate with a lightening hole that rides the seat rail.
    // Rails [NASA, the same photograph]: 10.4 in apart, ending at FS 56.5; their places across the cabin are +/- 2 in.
    seat.rbox([0, 0, -(SEAT.cushion + 0.35) * IN], [8.3 * IN, 8.2 * IN, 0.4 * IN], 0.008, { frame: cf, mat: M("paintGrey") });
    for (const rb of SEAT.rails.map((b) => sg * b)) {
      cab.rbox(P(42.25, rb, FLOOR_WL + 0.28), [14.25 * IN, 0.28 * IN, 0.42 * IN], 0.0025, { mat: M("aluminium") });
      cab.rbox(P(42.25, rb, FLOOR_WL + 0.62), [14.25 * IN, 0.07 * IN, 0.62 * IN], 0.0012, { mat: M("aluminium"), segs: 1 });
      const plate = (pts, half, mat) => seat.prism(pts.map(([fs, wl]) => [(39 - fs) * IN, (wl - FLOOR_WL) * IN]).reverse(), { frame: { o: P(39, rb, FLOOR_WL), x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] }, z0: -half, z1: half, bevel: 0.0006, bevelSegs: 1, mat: M(mat) });
      plate([[31.8, -4.5], [33.2, -9], [34.4, -10.1], [44, -10.1], [45, -9.2], [45.2, -7.2]], 0.0016, "paintGrey");
      plate([[35.2, -6.6], [36, -8.3], [41.8, -8.9], [42, -8.1]], 0.0020, "cavity");
      for (const fs of [34.9, 43.4]) seat.rbox(P(fs, rb, FLOOR_WL + 1.0), [0.9 * IN, 0.33 * IN, 0.5 * IN], 0.003, { mat: M("steelDark") });
    }
    smoothTube(seat, [P(32.6, bl - 5.5, -4.6), P(30.4, bl - 5.2, -5.6), P(30.1, bl, -5.7), P(30.4, bl + 5.2, -5.6), P(32.6, bl + 5.5, -4.6)], 0.0065, M("chrome"), { segs: 10 });
    // Recline lever on the outboard side.
    seat.rbox(P(47, bl + sg * 9.2, -7.2), [2.2 * IN, 0.3 * IN, 0.12 * IN], 0.002, { mat: M("plasticBlack") });
    return { bf, bo, by, bd };
  };
  const seatL = frontSeat("seatL", -9.75), seatR = frontSeat("seatR", 9.75);
  // The POH in the left seat's pocket.
  { const { bf, bo, bd } = seatL; model.part("seatL").rbox([0, -0.2 * IN, -(bd + 0.012)], [4.2 * IN, 3.3 * IN, 0.006], 0.002, { frame: { ...bf, o: bo }, mat: M("cabPaper") }); }
  void seatR;
  // Rear bench: one cushion, a split back.
  {
    const seat = model.part("seatRear", I), hx = 9.15 * IN, hy = 8.6 * IN;
    const cz = [-Math.sin(5 * DEG), Math.cos(5 * DEG), 0], cx = [0, 0, 1];
    for (const sd of [-1, 1]) pad(seat, { o: P(70.5, sd * 9.2, -4.2), x: cx, y: cross(cz, cx), z: cz }, hx, hy, { r: 0.04, depth: 4.6 * IN, corner: 0.07, crown: 0.014, ...SEATING, seg: [96, 22] });
    seat.rbox(P(70.5, 0, -9.6), [8.4 * IN, 1.3 * IN, 18.0 * IN], 0.01, { mat: M("cabVinyl") });
    for (const s of [-1, 1]) {
      const recl = 20 * DEG, f0 = backFrame([0, 0, 0], recl), bx = 9.0 * IN, by = 11.6 * IN, o = mad(mad(P(78.6, s * 9.2, -4.2), f0.y, 11.4 * IN), f0.z, 3.2 * IN);
      pad(seat, { ...f0, o }, bx, by, { r: 0.035, depth: 3.3 * IN, corner: 0.075, crown: 0.02, ...SEATING, seg: [96, 22] });
    }
  }

  // ---- Belts -----------------------------------------------------------------------------------------------------------
  {
    const belts = model.part("belts", I), web = M("cabWebbing"), up = [0, 1, 0];
    const buckle = (c, ax, on = belts) => { const f = { o: c, x: ax, y: cross(up, ax), z: up }; on.rbox([0, 0, 0.004], [0.03, 0.024, 0.0045], 0.003, { frame: f, mat: M("steel") }); on.rbox([0.006, 0, 0.0095], [0.016, 0.018, 0.0015], 0.0012, { frame: f, mat: M("chrome") }); on.rbox([-0.04, 0, 0.002], [0.016, 0.02, 0.0012], 0.001, { frame: f, mat: M("chrome") }); };
    for (const bl of [-9.75, 9.75]) {
      const sg = bl < 0 ? -1 : 1, o = (dd) => bl + sg * dd, lap = bl < 0 ? model.part("seatL") : belts;
      const hang = (t) => (t < 0.35 ? [0, 0.25, sg] : up);
      // Lap belt: each half comes up from its anchor on the seat's frame, over the cushion's side, and lies across it.
      const slope = Math.tan(SEAT.tilt * DEG), top = (fs, dd) => SEAT.cushionWL + 0.63 * (1 - (dd / 8.1) ** 2) * (1 - ((fs - 39) / 8.3) ** 2) + 0.14 + (39 - fs) * slope;   // the cushion's crowned, tilted top (WL) plus half the webbing
      ribbon(lap, [P(46.6, o(9.25), -8.2), P(45.6, o(9.35), -5.6), P(44.6, o(8.9), -3.45), P(44.0, o(7.6), top(44, 7.6) + 0.21), P(43.2, o(4.5), top(43.2, 4.5) + 0.08), P(42.95, o(-0.3), top(42.95, 1.7) + 0.02)], 0.048, web, hang);
      ribbon(lap, [P(46.6, o(-9.25), -8.2), P(45.6, o(-9.35), -5.6), P(44.6, o(-8.9), -3.45), P(44.0, o(-7.6), top(44, 7.6) + 0.21), P(43.4, o(-5.4), top(43.4, 5.4) + 0.08), P(42.95, o(-2.45), top(42.95, 1.7) + 0.02)], 0.048, web, (t) => (t < 0.35 ? [0, 0.25, -sg] : up));
      buckle(P(42.95, o(-1.7), top(42.95, 1.7) - 0.05), [0, 0, -sg], lap);
      for (const k of [-1, 1]) lap.rbox(P(46.6, o(k * 9.25), -8.5), [0.016, 0.012, 0.004], 0.003, { mat: M("steelDark") });
      // The shoulder harness, stowed: from its anchor over the door's rear corner down the rear door post to a clip.
      const post = (wl, out = 0.004) => { const w = wallFrame(66.4, wl, sg); return mad(w.o, w.z, out); }, wz = wallFrame(66.4, 18, sg).z;
      ribbon(belts, [post(29.5), post(25), post(18), post(11), post(5.5, 0.007)], 0.048, web, wz);
      { const w = wallFrame(66.4, 29.9, sg); belts.rbox([0, 0, 0.006], [0.02, 0.018, 0.005], 0.003, { frame: w, mat: M("plasticBlack") }); }
      { const w = wallFrame(66.4, 4.2, sg); belts.rbox([0, 0, 0.007], [0.019, 0.03, 0.0013], 0.001, { frame: w, mat: M("chrome") }); belts.rbox([0, 0.2 * IN, 0.0035], [0.012, 0.008, 0.0035], 0.002, { frame: w, mat: M("plasticBlack") }); }
    }
    for (const s of [-1, 1]) {
      ribbon(belts, [P(78.2, s * 15.5, -4.6), P(76.5, s * 15, -3.35), P(73.5, s * 12.5, -3.05), P(72.2, s * 9.45, -2.9)], 0.048, web, up);
      ribbon(belts, [P(78.2, s * 3.2, -4.6), P(76.5, s * 3.6, -3.35), P(73.8, s * 5.8, -3.05), P(72.2, s * 7.9, -2.9)], 0.048, web, up);
      buckle(P(72.2, s * 8.8, -3.1), [0, 0, s]);
    }
  }

  // ---- Overhead and small things ---------------------------------------------------------------------------------------
  {
    const t = model.part("cabinTrim", I);
    // Dome lamp.
    const dome = P(52, 0, 36.11);
    t.rbox(dome, [1.9 * IN, 0.25 * IN, 1.25 * IN], 0.003, { mat: M("cabTrim") });
    t.rbox(add(dome, [0, -0.006, 0]), [1.6 * IN, 0.16 * IN, 0.98 * IN], 0.004, { mat: M("cabLens") });
    t.rbox(add(dome, [-2.08 * IN, -0.002, 0]), [0.22 * IN, 0.23 * IN, 0.36 * IN], 0.002, { mat: M("plasticBlack") });
    // Sun visors, folded up, on their rods.
    for (const s of [-1, 1]) {
      const c = P(36.2, s * 7.7, 34.0);
      pad(t, { o: c, x: [0, 0, 1], y: [-1, 0, 0], z: [0, -1, 0] }, 4.7 * IN, 2.6 * IN, { r: 0.006, depth: 0.011, corner: 0.022, crown: 0.003, mat: M("cabHeadliner"), piping: M("cabHeadliner"), seg: [56, 6] });
      t.tube([P(33.45, s * 2.6, 34.1), P(33.45, s * 12.9, 34.1)], 0.0035, { segs: 8, mat: M("chrome"), caps: "round" });
      t.lathe([[0.013, -0.008], [0.013, 0.006], [0.009, 0.009], [0.006, 0.031], [0.004, 0.034], [0, 0.034]], { origin: P(33.45, s * 2.6, 35.3), axis: [0, -1, 0], segs: 12, mat: M("cabTrim") });
      for (const b of [4.6, 11.2]) t.rbox(P(33.6, s * b, 34.1), [0.006, 0.005, 0.012], 0.002, { mat: M("cabTrim") });
    }
    for (const s of [-1, 1]) ventilator(t, s);
    // The right seat's headset is on the hook behind it: its two plugs stand in the jacks under the panel, their leads hanging to the floor.
    // (In the belts' part: the cabin's fixed trim is baked for nearness, geom/contact.js, and the leads left a cloudy shade of themselves on the pocket behind.)
    const leads = model.part("belts", I);
    if (d >= 0.75) JACKS.forEach(([, b, w], k) => {
      const j = onPanel(b, w, 0.05), fr = (x, y, z) => add(j, add(mul(PANEL_R, x * IN), add(mul(PANEL_U, y * IN), mul(PANEL_N, z * IN))));
      leads.lathe([[0.0035, 0], [0.0062, 0.002], [0.0066, 0.020], [0.0048, 0.026], [0.0030, 0.034]], { origin: j, axis: PANEL_N, segs: 14, mat: M("plasticBlack") });
// (Both leads leave the plugs stiff, were tied together once and coiled for years: they keep the set of it, in shallow bends that do not match.)
      const set = (i, amp) => amp * Math.sin(i * 1.9 + k * 2.3), tie = 1.1 - 2 * b + (JACKS[0][1] + JACKS.at(-1)[1]) / 2 - 1.6;
      smoothTube(leads, [fr(0, 0, 1.2), fr(0.05, -0.4, 2.2), fr((tie + b) * 0.35 + 0.2 * k, -2.2, 3.0 + 0.2 * k), fr(tie + b + (k ? 0.08 : -0.08), -4.1, 3.0), fr(-0.4 - 0.9 * k + set(1, 0.35), -6.0, 3.3 + k), fr(-0.7 - 0.8 * k + set(2, 0.40), -7.6, 3.9 + k), fr(-1.3 - 0.4 * k + set(3, 0.30), -9.6, 5.2), fr(-2.4 + k * 0.4, -12, 7), fr(-3.2, -14.3, 14)], 0.0022, M("rubber"), { segs: 6, n: 72 });
      if (!k) leads.tube([fr(tie + b, -3.98, 3.0), fr(tie + b, -4.22, 3.0)], 0.0050, { segs: 8, mat: M("knobGrey"), caps: "flat", lod: false });
    });
    // Fire extinguisher on the floor between the front seats.
    {
      const o = P(52.5, 0, FLOOR_WL + 1.85), ax = [1, 0, 0];
      t.lathe([[0, 0], [0.034, 0.002], [0.04, 0.012], [0.04, 0.2], [0.033, 0.222], [0.014, 0.232], [0.014, 0.25]], { origin: o, axis: ax, segs: 28, mat: M("cabRed") });
      t.lathe([[0.016, 0.25], [0.02, 0.252], [0.02, 0.275], [0.012, 0.28], [0, 0.28]], { origin: o, axis: ax, segs: 16, mat: M("plasticBlack") });
      t.rbox(add(o, [0.285, 0.024, 0]), [0.03, 0.004, 0.008], 0.002, { mat: M("plasticBlack") });
      t.rbox(add(o, [0.262, -0.02, 0]), [0.006, 0.014, 0.004], 0.002, { mat: M("brass") });
      for (const dx of [0.05, 0.17]) t.lathe([[0.0408, 0], [0.0418, 0.001], [0.0418, 0.017], [0.0408, 0.018]], { origin: add(o, [dx, 0, 0]), axis: ax, segs: 28, mat: M("steel") });
      t.rbox(add(o, [0.11, -0.043, 0]), [0.09, 0.003, 0.03], 0.002, { mat: M("steelDark") });
    }
    // Tow bar in the baggage area.
    {
      const y = FLOOR_WL + 0.95;
      smoothTube(t, [P(87, -9, y), P(96, -5.5, y), P(105.5, -1.8, y)], 0.0095, M("paintWhite"), { segs: 10 });
      t.tube([P(86.2, -12, y), P(87.8, -6, y)], 0.0095, { segs: 10, mat: M("rubber"), caps: "round" });
      for (const k of [-1, 1]) smoothTube(t, [P(105.5, -1.8, y), P(107.0, -1.4 + k * 1.2, y), P(107.6, -1.3 + k * 3.2, y)], 0.006, M("steel"), { segs: 8 });
    }
  }
  void clamp; void GLARE;
}

/** The cabin's lamps: the dome lamp on the headliner (position B, candela: [GEOM] LAMPS, an estimate there). */
export function lights() {
  return { dome: { position: [LAMPS.dome[0], -LAMPS.dome[2], LAMPS.dome[1]], candela: LAMPS.domeCd } };
}
