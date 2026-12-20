// The road network as the road and life parts use it, built at load from the baked TIGER/Line products (`roads`:
// primary and secondary roads with names; `streets`: local streets) and the ground the renderer draws. CPU only.
//
// DERIVED here (not in the data): class from MTFCC + name (the style's `classify`), lane counts and widths from the
// class (TIGER carries none), the direction of each carriageway of a divided road (from where its opposite carriageway
// lies and the side the region drives on), smooth centrelines (the bake simplified to 3-4 m: corners are rounded
// again), junctions (where lines cross or end on one another at grade) and their priority, grade separations (a
// limited-access road never crosses at grade; which road is the upper one is read from the bare-earth DEM: lidar
// ground models have bridge decks removed, so the UPPER road's profile dips at the crossing), and water crossings.
//
//   net.lines[k] = { cls, name, oneway, n, x, z, y (Float32Array per point), s (arc length), cross (dy/dt to the right),
//                    jn: [{ s, r, type, other }] junctions along it, spans: [{ s0, s1, y0, y1, kind }] bridge spans,
//                    urban (Uint8Array per point), pair (Float32Array: metres to the opposite carriageway or 0) }
//   net.junctions = [{ x, y, z, a, b (line indices), sa, sb, kind: "signal" | "stop" | "merge" }]
//   net.bridges   = [{ line, s0, s1, kind: "over-road" | "over-water" | "synthetic", ... }]
import { parseVectors } from "../../../surroundings.js";
import { toW } from "../data/frame.js";

const hash1 = (k) => (Math.imul(k + 1, 2654435761) >>> 8) / 16777216;

/** Round the corners the bake's simplification left and cut into pieces of at most `step` metres. pts: [[x, z]]. */
export function smoothLine(pts, step) {
  const out = [pts[0]], n = pts.length;
  const push = (p) => { const a = out[out.length - 1]; if (Math.hypot(p[0] - a[0], p[1] - a[1]) > 0.5) out.push(p); };
  const corner = [];
  for (let k = 1; k < n - 1; k++) {
    const a = pts[k - 1], b = pts[k], c = pts[k + 1];
    const l0 = Math.hypot(b[0] - a[0], b[1] - a[1]), l1 = Math.hypot(c[0] - b[0], c[1] - b[1]);
    if (l0 < 0.5 || l1 < 0.5) { corner.push(null); continue; }
    const d0 = [(b[0] - a[0]) / l0, (b[1] - a[1]) / l0], d1 = [(c[0] - b[0]) / l1, (c[1] - b[1]) / l1];
    const ang = Math.acos(Math.min(1, Math.max(-1, d0[0] * d1[0] + d0[1] * d1[1])));
    // The fillet takes up to 45 % of each leg: a polyline through an arc's chord points becomes the arc again.
    const d = Math.min(l0, l1) * 0.45;
    corner.push(ang > 0.03 && ang < 2.2 ? { p0: [b[0] - d0[0] * d, b[1] - d0[1] * d], p1: b, p2: [b[0] + d1[0] * d, b[1] + d1[1] * d], m: Math.max(2, Math.ceil(ang / 0.07)) } : null);
  }
  for (let k = 1; k < n; k++) {
    const c = corner[k - 1];
    if (k < n - 1 && c) {
      push(c.p0);
      for (let i = 1; i <= c.m; i++) { const t = i / c.m, u = 1 - t; push([u * u * c.p0[0] + 2 * u * t * c.p1[0] + t * t * c.p2[0], u * u * c.p0[1] + 2 * u * t * c.p1[1] + t * t * c.p2[1]]); }
    } else push(pts[k]);
  }
  if (out.length < 2) return null;
  // Now subdivide to the step.
  const fin = [out[0]];
  for (let k = 1; k < out.length; k++) {
    const a = out[k - 1], b = out[k], m = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / step);
    for (let i = 1; i <= m; i++) fin.push([a[0] + (b[0] - a[0]) * i / m, a[1] + (b[1] - a[1]) * i / m]);
  }
  return fin;
}

/** A hash grid over line segments: cell -> [line, segment, ...]. */
export function segmentGrid(lines, cell, filter = () => true) {
  const map = new Map();
  lines.forEach((L, li) => {
    if (!filter(L)) return;
    for (let k = 0; k + 1 < L.n; k++) {
      const x0 = Math.floor(Math.min(L.x[k], L.x[k + 1]) / cell), x1 = Math.floor(Math.max(L.x[k], L.x[k + 1]) / cell);
      const z0 = Math.floor(Math.min(L.z[k], L.z[k + 1]) / cell), z1 = Math.floor(Math.max(L.z[k], L.z[k + 1]) / cell);
      for (let cz = z0; cz <= z1; cz++) for (let cx = x0; cx <= x1; cx++) {
        const key = cx * 73856093 ^ cz * 19349663; let a = map.get(key); if (!a) map.set(key, a = []); a.push(li, k);
      }
    }
  });
  return { cell, at: (x, z) => map.get(Math.floor(x / cell) * 73856093 ^ Math.floor(z / cell) * 19349663) };
}

export function finishLine(L, groundAt, half) {
  const n = L.n = L.pts.length;
  L.x = new Float32Array(n); L.z = new Float32Array(n); L.y = new Float32Array(n); L.s = new Float32Array(n); L.cross = new Float32Array(n);
  for (let k = 0; k < n; k++) { L.x[k] = L.pts[k][0]; L.z[k] = L.pts[k][1]; if (k) L.s[k] = L.s[k - 1] + Math.hypot(L.x[k] - L.x[k - 1], L.z[k] - L.z[k - 1]); }
  L.length = L.s[n - 1];
  for (let k = 0; k < n; k++) {
    const a = Math.max(k - 1, 0), b = Math.min(k + 1, n - 1), dx = L.x[b] - L.x[a], dz = L.z[b] - L.z[a], l = Math.hypot(dx, dz) || 1;
    const rx = -dz / l, rz = dx / l;                                  // to the right of travel (x east, z south)
    L.y[k] = groundAt(L.x[k], L.z[k]);
    L.cross[k] = (groundAt(L.x[k] + rx * half, L.z[k] + rz * half) - groundAt(L.x[k] - rx * half, L.z[k] - rz * half)) / (2 * half);
  }
  delete L.pts;
}

/** Point and unit direction at arc length s of a line. */
export function lineAt(L, s) {
  let lo = 0, hi = L.n - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (L.s[m] <= s) lo = m; else hi = m; }
  const l = L.s[hi] - L.s[lo] || 1, t = Math.min(1, Math.max(0, (s - L.s[lo]) / l));
  const dx = (L.x[hi] - L.x[lo]) / l, dz = (L.z[hi] - L.z[lo]) / l;
  return { k: lo, t, x: L.x[lo] + (L.x[hi] - L.x[lo]) * t, z: L.z[lo] + (L.z[hi] - L.z[lo]) * t, y: L.y[lo] + (L.y[hi] - L.y[lo]) * t, dx, dz };
}

export const halfWidthOf = (c) => c.lanes * c.laneW / 2 + Math.max(c.shL, c.shR);

export async function loadRoadNet(ctx, shared, style) {
  const base = ctx.base, t0 = performance.now();
  const manifest = await (await fetch(base + "world.json")).json();
  const get = async (e) => (e ? parseVectors(await (await fetch(base + e.file)).arrayBuffer()) : null);
  const [roads, streets] = await Promise.all([get(manifest.roads), get(manifest.streets)]);
  const groundAt = ctx.groundAt, C = style.classes;
  const classOf = (mtfcc, name) => { for (const r of style.classify) if (r.mtfcc === mtfcc && (!r.name || r.name.test(name ?? ""))) return r.cls; return -1; };
  const limited = (cls) => C[cls].access === "limited";

  // ---- lines ----
  let lines = [];
  for (const [prod, deflt] of [[roads, null], [streets, "S1400"]]) {
    if (!prod) continue;
    for (const f of prod.features) {
      const cls = classOf(f.mtfcc ?? deflt, f.name);
      if (cls < 0) continue;
      for (const [start, n] of f.parts) {
        const raw = [];
        for (let k = start; k < start + n; k++) { const [la, lo] = prod.latLon(k), p = toW(la, lo); raw.push([p[0], p[2]]); }
        const pts = smoothLine(raw, C[cls].step);
        if (pts && pts.length > 1) lines.push({ cls, name: f.name ?? null, pts, id: lines.length });
      }
    }
  }
  // Drop exact duplicates of a street that is also in the roads product (TIGER's all-roads files repeat them).
  for (const L of lines) finishLine(L, groundAt, halfWidthOf(C[L.cls]));

  // TIGER repeats a road once per name it carries (an interstate and the expressway it runs on): keep the first.
  {
    const dg = segmentGrid(lines, 32, (L) => L.cls <= 2);
    const kept = [];
    lines.forEach((L, li) => {
      if (L.cls > 2) { kept.push(L); return; }
      let near = 0;
      for (let k = 0; k < L.n; k++) {
        const list = dg.at(L.x[k], L.z[k]); if (!list) continue;
        for (let q = 0; q < list.length; q += 2) {
          const M = lines[list[q]], j = list[q + 1]; if (list[q] >= li || M.dup) continue;
          const ex = M.x[j + 1] - M.x[j], ez = M.z[j + 1] - M.z[j], t = Math.min(1, Math.max(0, ((L.x[k] - M.x[j]) * ex + (L.z[k] - M.z[j]) * ez) / (ex * ex + ez * ez || 1)));
          if (Math.hypot(M.x[j] + ex * t - L.x[k], M.z[j] + ez * t - L.z[k]) < 2) { near++; break; }
        }
      }
      if (near > L.n * 0.7) L.dup = true; else kept.push(L);
    });
    lines = kept; lines.forEach((L, k) => { L.id = k; });
  }

  // ---- carriageway direction: the opposite carriageway is on the left where traffic keeps right ----
  const hw = segmentGrid(lines, 64, (L) => limited(L.cls));
  for (const L of lines) {
    L.pair = new Float32Array(L.n);
    if (!limited(L.cls)) continue;
    let votes = 0, seen = 0;
    for (let k = 0; k < L.n; k++) {
      const a = Math.max(k - 1, 0), b = Math.min(k + 1, L.n - 1), l = Math.hypot(L.x[b] - L.x[a], L.z[b] - L.z[a]) || 1, dx = (L.x[b] - L.x[a]) / l, dz = (L.z[b] - L.z[a]) / l;
      let best = style.pairSearch, side = 0;
      for (let cz = -1; cz <= 1; cz++) for (let cx = -1; cx <= 1; cx++) {
        const list = hw.at(L.x[k] + cx * 64, L.z[k] + cz * 64); if (!list) continue;
        for (let q = 0; q < list.length; q += 2) {
          const M = lines[list[q]], j = list[q + 1]; if (M === L) continue;
          const ex = M.x[j + 1] - M.x[j], ez = M.z[j + 1] - M.z[j], el = Math.hypot(ex, ez) || 1;
          if (Math.abs((ex * dx + ez * dz) / el) < 0.85) continue;
          const t = Math.min(1, Math.max(0, ((L.x[k] - M.x[j]) * ex + (L.z[k] - M.z[j]) * ez) / (el * el)));
          const px = M.x[j] + ex * t - L.x[k], pz = M.z[j] + ez * t - L.z[k], d = Math.hypot(px, pz);
          if (d < best && d > 3) { best = d; side = Math.sign(px * -dz + pz * dx); }      // + = on the right
        }
      }
      if (side) { L.pair[k] = best; votes += side; seen++; }
    }
    L.paired = seen > L.n * 0.4;
    if (!L.paired) { L.cls = style.undivided[L.cls] ?? L.cls; L.pair.fill(0); }
    else if (votes * style.drive > 0) {                               // the other carriageway is on the wrong side: turn the line round
      for (const a of [L.x, L.z, L.y, L.pair]) a.reverse();
      for (let k = 0; k < L.n; k++) L.cross[k] = -L.cross[k];
      L.cross.reverse();
      const len = L.length; L.s = Float32Array.from(L.s, (v) => len - v).reverse();
    }
  }
  for (const L of lines) { L.oneway = !!C[L.cls].oneway; L.jn = []; L.spans = []; }

  // ---- land cover along the line: kerbs and sidewalks in town ----
  const lc = ctx.world.landcover, R = ctx.world.terrain, urbanSet = new Set(style.urbanCover);
  const coverAt = (x, z) => { const j = Math.round((x - R.x0) / R.dx), i = Math.round((z - R.z0) / R.dz); return i < 0 || j < 0 || i >= lc.rows || j >= lc.cols ? 0 : lc.classes[i * lc.cols + j]; };
  for (const L of lines) {
    L.urban = new Uint8Array(L.n); L.dev = new Uint8Array(L.n);
    for (let k = 0; k < L.n; k++) { const c = coverAt(L.x[k], L.z[k]); L.dev[k] = c; L.urban[k] = urbanSet.has(c) && C[L.cls].kerb > 0 ? 1 : 0; }
    // Close gaps and drop slivers so the kerb does not flicker on and off along a street.
    for (let k = 1; k + 1 < L.n; k++) if (L.urban[k - 1] === L.urban[k + 1]) L.urban[k] = L.urban[k - 1];
  }

  // ---- crossings ----
  const grid = segmentGrid(lines, 48);
  const water = shared.fields?.water ?? null, wm = ctx.world.water;
  const wetAt = (x, z) => {
    if (water?.sampleDepth) return water.sampleDepth(x, z) > 0.3;
    const j = Math.round((x - wm.x0) / wm.dx), i = Math.round((z - wm.z0) / wm.dz);
    return i >= 0 && j >= 0 && i < wm.size && j < wm.size && wm.mask[i * wm.size + j] > 128;
  };
  const junctions = [], crossings = [], seenPair = new Set();
  const dipAt = (L, s) => {                                           // how far the ground at s lies below the line's own grade
    const a = lineAt(L, Math.max(0, s - 45)), b = lineAt(L, Math.min(L.length, s + 45)), m = lineAt(L, s);
    return (a.y + b.y) / 2 - groundAt(m.x, m.z);
  };
  lines.forEach((L, li) => {
    for (let k = 0; k + 1 < L.n; k++) {
      const ax = L.x[k], az = L.z[k], bx = L.x[k + 1], bz = L.z[k + 1];
      const list = grid.at((ax + bx) / 2, (az + bz) / 2); if (!list) continue;
      for (let q = 0; q < list.length; q += 2) {
        const mi = list[q], j = list[q + 1]; if (mi <= li) continue;
        const M = lines[mi], cx = M.x[j], cz = M.z[j], dx = M.x[j + 1], dz = M.z[j + 1];
        // Segment intersection, each end segment of a line stretched by 4 m so a street that stops at another meets it.
        const r = [bx - ax, bz - az], sgm = [dx - cx, dz - cz], den = r[0] * sgm[1] - r[1] * sgm[0];
        if (Math.abs(den) < 1e-6) continue;
        const t = ((cx - ax) * sgm[1] - (cz - az) * sgm[0]) / den, u = ((cx - ax) * r[1] - (cz - az) * r[0]) / den;
        const lr = Math.hypot(r[0], r[1]), ls = Math.hypot(sgm[0], sgm[1]);
        const e0 = k === 0 ? -4 / lr : 0, e1 = k === L.n - 2 ? 1 + 4 / lr : 1, f0 = j === 0 ? -4 / ls : 0, f1 = j === M.n - 2 ? 1 + 4 / ls : 1;
        if (t < e0 || t > e1 || u < f0 || u > f1) continue;
        const key = li * 100003 + mi, sa = L.s[k] + Math.min(1, Math.max(0, t)) * lr, sb = M.s[j] + Math.min(1, Math.max(0, u)) * ls;
        // One crossing per pair per place (curved lines can touch twice in neighbouring segments).
        const tag = key + ":" + Math.round(sa / 30);
        if (seenPair.has(tag)) continue; seenPair.add(tag);
        const x = ax + r[0] * t, z = az + r[1] * t;
        const endA = sa < 6 || sa > L.length - 6, endB = sb < 6 || sb > M.length - 6;
        if (endA && endB) continue;                                     // one road continuing under another feature
        if (limited(L.cls) || limited(M.cls)) {
          if (endA || endB) continue;                                 // a ramp end or a change of name: no structure
          if (limited(L.cls) && limited(M.cls) && L.name === M.name) continue;
          crossings.push({ a: li, b: mi, sa, sb, x, z });
        } else {
          const ca = L.cls, cb = M.cls;
          let kind, ta, tb;
          if (endA !== endB) { kind = "stop"; ta = endA ? 2 : 1; tb = endB ? 2 : 1; }
          else if (ca === cb && C[ca].centre === 1) { kind = "signal"; ta = tb = 3; }
          else if (ca !== cb) { kind = "stop"; ta = ca < cb ? 1 : 2; tb = cb < ca ? 1 : 2; }
          else { kind = "stop"; const major = L.length >= M.length; ta = major ? 1 : 2; tb = major ? 2 : 1; }
          const y = groundAt(x, z);
          if (L.urban[k] && ta === 2 && C[ca].centre === 1) ta = 3;
          junctions.push({ x, y, z, a: li, b: mi, sa, sb, kind });
          L.jn.push({ s: sa, r: halfWidthOf(C[cb]) + 0.6, type: ta, other: mi });
          M.jn.push({ s: sb, r: halfWidthOf(C[ca]) + 0.6, type: tb, other: li });
        }
      }
    }
  });
  for (const L of lines) L.jn.sort((p, q) => p.s - q.s);

  // ---- grade separations and water: bridge spans ----
  const bridges = [];
  const spanOn = (L, li, s, kind, clear, lowY) => {
    // Walk outward from s until the line's grade meets the ground again; the deck is the straight line between.
    const reach = kind === "synthetic" ? 110 : 150, stepS = 4;
    let s0 = s, s1 = s;
    if (kind === "synthetic") { s0 = Math.max(2, s - reach); s1 = Math.min(L.length - 2, s + reach); }
    else {
      const ref0 = lineAt(L, Math.max(0, s - reach)), ref1 = lineAt(L, Math.min(L.length, s + reach));
      const sA = Math.max(0, s - reach), sB = Math.min(L.length, s + reach);
      const grade = (q) => ref0.y + (ref1.y - ref0.y) * (q - sA) / Math.max(1, sB - sA);
      const under = (q) => { const p = lineAt(L, q); return kind === "over-water" ? wetAt(p.x, p.z) : grade(q) - groundAt(p.x, p.z) > 1.2; };
      while (s0 > sA + stepS && under(s0 - stepS)) s0 -= stepS;
      while (s1 < sB - stepS && under(s1 + stepS)) s1 += stepS;
      s0 = Math.max(1, s0 - 6); s1 = Math.min(L.length - 1, s1 + 6);
    }
    if (s1 - s0 < 10) return null;
    for (const sp of L.spans) if (s0 < sp.s1 + 8 && s1 > sp.s0 - 8) { sp.s0 = Math.min(sp.s0, s0); sp.s1 = Math.max(sp.s1, s1); sp.kind = sp.kind === "synthetic" ? kind : sp.kind; return sp; }
    const sp = { s0, s1, kind, clear, lowY, line: li, at: s };
    L.spans.push(sp); bridges.push(sp);
    return sp;
  };
  let synthetic = 0;
  for (const c of crossings) {
    const A = lines[c.a], B = lines[c.b], da = dipAt(A, c.sa), db = dipAt(B, c.sb);
    c.y = groundAt(c.x, c.z);
    if (Math.max(da, db) > 2.2) { const up = da > db ? [A, c.a, c.sa] : [B, c.b, c.sb]; spanOn(up[0], up[1], up[2], "over-road", Math.max(da, db), c.y); c.upper = up[1]; }
    else {
      // No deck in the ground model (10 m DEM, or a cut): the lesser road is carried over on an embankment-free
      // overpass of standard clearance. FAKED where it happens: which road is on top is not known.
      const up = C[A.cls].lanes * C[A.cls].laneW <= C[B.cls].lanes * C[B.cls].laneW && !limited(A.cls) ? [A, c.a, c.sa] : !limited(B.cls) ? [B, c.b, c.sb] : A.id > B.id ? [A, c.a, c.sa] : [B, c.b, c.sb];
      spanOn(up[0], up[1], up[2], "synthetic", 5.3, c.y); c.upper = up[1]; synthetic++;
    }
  }
  lines.forEach((L, li) => {
    let run = null;
    for (let k = 0; k < L.n; k++) {
      const wet = wetAt(L.x[k], L.z[k]);
      if (wet && run === null) run = k;
      if ((!wet || k === L.n - 1) && run !== null) { if (L.s[k] - L.s[run] > 6) spanOn(L, li, (L.s[run] + L.s[k]) / 2, "over-water", 0, null); run = null; }
    }
  });
  // Deck heights: straight between the ground at the span's ends; a synthetic overpass rises to clear the road below.
  for (const sp of bridges) {
    const L = lines[sp.line], a = lineAt(L, sp.s0), b = lineAt(L, sp.s1);
    sp.y0 = a.y; sp.y1 = b.y;
    sp.rise = sp.kind === "synthetic" ? Math.max(0, sp.lowY + sp.clear + 1.4 - (a.y + b.y) / 2) : 0;
    sp.deckY = (s) => { const t = Math.min(1, Math.max(0, (s - sp.s0) / (sp.s1 - sp.s0))); const w = Math.sin(Math.PI * t); return sp.y0 + (sp.y1 - sp.y0) * t + sp.rise * w * w; };
  }
  for (const L of lines) L.spans.sort((p, q) => p.s0 - q.s0);
  // A junction that lies on a bridge span is not a junction (the other road passes underneath).
  for (const L of lines) L.jn = L.jn.filter((j) => !L.spans.some((sp) => j.s > sp.s0 && j.s < sp.s1));

  const km = [0, 0, 0, 0, 0];
  for (const L of lines) km[L.cls] += L.length / 1000;
  return {
    lines, junctions, crossings, bridges, style,
    stats: { lines: lines.length, km: km.map((v) => Math.round(v)), junctions: junctions.length, signals: junctions.filter((j) => j.kind === "signal").length,
      crossings: crossings.length, bridges: bridges.length, synthetic, overWater: bridges.filter((b) => b.kind === "over-water").length, ms: Math.round(performance.now() - t0) },
    /** Height of the surface a vehicle drives on at arc length s of line L (the deck on a span, else the ground). */
    surfaceY(L, s, groundY) { for (const sp of L.spans) if (s >= sp.s0 && s <= sp.s1) return Math.max(groundY, sp.deckY(s)); return groundY; },
    hash1,
  };
}
