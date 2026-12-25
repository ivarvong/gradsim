// What world/roads.js draws, worked out from the products: pure numbers, so that a worker may do it (gfx/jobkinds.js "roads").
//
//   makeRoads(input) -> { segs: { data, chunks, count }, solids: { vertex, index, count, chunks, verts }, beams: { data, chunks, count },
//                         lamps (16 floats each), obstacleLamps, stats }
// `input` (roads.js inputOf) is plain data: the grids of the ground, the land cover and the water, the region's road style by name
// and the page's address switches. The network itself (roads-data.js) stays behind: traffic (life.js, not written) will want its own part of it.
import { setOrigin, makeFrame, toW } from "../data/frame.js";
import { makeGroundAt } from "../ground-at.js";
import { roadStyle } from "./roads-style.js";
import { CATALOGUE } from "./luminaires.js";
import { depthSampler } from "./water-data.js";
import { loadRoadNet, lineAt, halfWidthOf, smoothLine, finishLine } from "./roads-data.js";

/** The side of the square cells everything is sorted into, m. */
export const CELL = 1024;

/** Instances sorted into square cells with a draw distance: push(x, z, far, floats...) -> finish() = { data, chunks }. */
function instanceBatch(floats) {
  const cells = new Map();
  return {
    count: 0,
    push(x, z, far, arr) {
      const key = `${Math.floor(x / CELL)},${Math.floor(z / CELL)},${far}`;
      let c = cells.get(key); if (!c) cells.set(key, c = { cx: (Math.floor(x / CELL) + 0.5) * CELL, cz: (Math.floor(z / CELL) + 0.5) * CELL, far, a: [], y0: 1e9, y1: -1e9 });
      for (let k = 0; k < floats; k++) c.a.push(arr[k]);
      this.count++;
    },
    finish(yOf = (a, k) => a[k + 1]) {
      const data = new Float32Array(this.count * floats), chunks = [];
      let at = 0;
      for (const c of cells.values()) {
        let y = 0; for (let k = 0; k < c.a.length; k += floats) y += yOf(c.a, k);
        data.set(c.a, at * floats);
        chunks.push({ first: at, count: c.a.length / floats, cx: c.cx, cz: c.cz, cy: y / (c.a.length / floats), far: c.far });
        at += c.a.length / floats;
      }
      cells.clear();   // the arrays they were gathered in are four times the packed data
      return { data, chunks };
    },
  };
}

/** Meshes sorted the same way. Vertex: position, normal, uv (floats 0..7), then two rgba8 words. */
function meshBatch() {
  const cells = new Map();
  let cur = null;
  const api = {
    verts: 0,
    at(x, z, far = 9000) {
      const key = `${Math.floor(x / CELL)},${Math.floor(z / CELL)},${far}`;
      cur = cells.get(key); if (!cur) cells.set(key, cur = { cx: (Math.floor(x / CELL) + 0.5) * CELL, cz: (Math.floor(z / CELL) + 0.5) * CELL, far, f: [], w: [], i: [], ysum: 0 });
      return api;
    },
    v(p, n, uv, a, b) {
      cur.f.push(p[0], p[1], p[2], n[0], n[1], n[2], uv[0], uv[1]); cur.ysum += p[1];
      cur.w.push((a[0] | a[1] << 8 | a[2] << 16 | a[3] << 24) >>> 0, (b[0] | b[1] << 8 | b[2] << 16 | (b[3] ?? 0) << 24) >>> 0);
      api.verts++;
      return cur.f.length / 8 - 1;
    },
    quad(p0, p1, p2, p3, a, b, uvs = null) {
      const e1 = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]], e2 = [p3[0] - p0[0], p3[1] - p0[1], p3[2] - p0[2]];
      const n = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]], l = Math.hypot(n[0], n[1], n[2]) || 1;
      const nn = [n[0] / l, n[1] / l, n[2] / l], q = [p0, p1, p2, p3].map((p, k) => api.v(p, nn, uvs ? uvs[k] : [0, 0], a, b));
      cur.i.push(q[0], q[1], q[2], q[0], q[2], q[3]);
    },
    /** A box about a centre line from A to B with half-width w (horizontal, across) and heights y0..y1 added to A/B's y. */
    wall(A, B, w, y0, y1, a, b) {
      const dx = B[0] - A[0], dz = B[2] - A[2], l = Math.hypot(dx, dz) || 1, rx = -dz / l * w, rz = dx / l * w;
      const c = (P, s, y) => [P[0] + rx * s, P[1] + y, P[2] + rz * s];
      api.quad(c(A, -1, y1), c(B, -1, y1), c(B, 1, y1), c(A, 1, y1), a, b);
      api.quad(c(A, 1, y0), c(A, 1, y1), c(B, 1, y1), c(B, 1, y0), a, b);
      api.quad(c(B, -1, y0), c(B, -1, y1), c(A, -1, y1), c(A, -1, y0), a, b);
    },
    /** An upright prism of n sides: radius r0 at the base (y0), r1 at the top (y1), capped on top. */
    column(x, z, y0, y1, r0, r1, n, a, b) {
      api.at(x, z, cur.far);
      const top = [];
      for (let k = 0; k < n; k++) {
        const a0 = k / n * 2 * Math.PI, a1 = (k + 1) / n * 2 * Math.PI, c0 = Math.cos(a0), s0 = Math.sin(a0), c1 = Math.cos(a1), s1 = Math.sin(a1);
        const i0 = api.v([x + c0 * r0, y0, z + s0 * r0], [c0, 0, s0], [0, 0], a, b), i1 = api.v([x + c1 * r0, y0, z + s1 * r0], [c1, 0, s1], [0, 0], a, b);
        const i2 = api.v([x + c1 * r1, y1, z + s1 * r1], [c1, 0, s1], [0, 0], a, b), i3 = api.v([x + c0 * r1, y1, z + s0 * r1], [c0, 0, s0], [0, 0], a, b);
        cur.i.push(i0, i2, i1, i0, i3, i2);
        top.push(api.v([x + c0 * r1, y1, z + s0 * r1], [0, 1, 0], [0, 0], a, b));
      }
      for (let k = 1; k + 1 < n; k++) cur.i.push(top[0], top[k + 1], top[k]);
    },
    finish() {
      let nv = 0, ni = 0; for (const c of cells.values()) { nv += c.f.length / 8; ni += c.i.length; }
      const buf = new ArrayBuffer(nv * 40), f = new Float32Array(buf), u = new Uint32Array(buf), index = new Uint32Array(ni), chunks = [];
      let v0 = 0, i0 = 0;
      for (const c of cells.values()) {
        const n = c.f.length / 8;
        for (let k = 0; k < n; k++) { const o = (v0 + k) * 10; for (let q = 0; q < 8; q++) f[o + q] = c.f[k * 8 + q]; u[o + 8] = c.w[k * 2]; u[o + 9] = c.w[k * 2 + 1]; }
        for (let k = 0; k < c.i.length; k++) index[i0 + k] = c.i[k] + v0;
        chunks.push({ first: i0, count: c.i.length, cx: c.cx, cz: c.cz, cy: c.ysum / Math.max(1, n), far: c.far });
        v0 += n; i0 += c.i.length;
      }
      cells.clear(); cur = null;
      return { vertex: buf, index, count: ni, chunks, verts: nv };
    },
  };
  return api;
}

export async function makeRoads(o) {
  if (o.origin) setOrigin(makeFrame(...o.origin));
  const Q = new URLSearchParams(o.search), groundAt = makeGroundAt(o.world), ctx = { Q, base: o.base, world: o.world, groundAt };
  const style = roadStyle(ctx), C = style.classes;
  const want = wantOf(Q);
  const net = await loadRoadNet(ctx, { fields: { water: o.water ? { sampleDepth: depthSampler(o.water) } : null } }, style);
  let infra = null;
  if (ctx.world?.surveyed !== false) try {
    const m = await (await fetch(new URL("./baked/infra.json", import.meta.url))).json();
    infra = await (await fetch(new URL("./baked/" + m.file, import.meta.url))).json();
  } catch (e) { /* no infrastructure product: roads only */ }

  const { RAIL0, railKinds } = railsOf(style);

  // ---- railways (the infrastructure product's TIGER rails) as lines of the same kind ----
  const rails = [];
  if (infra && want.has("rails")) for (const r of infra.rails ?? []) {
    const kind = Math.max(0, railKinds.findIndex((q) => !q.name || q.name.test(r.name ?? "")));
    const pts = smoothLine(r.pts.map(([la, lo]) => { const p = toW(la, lo); return [p[0], p[2]]; }), 14);
    if (!pts || pts.length < 2) continue;
    const L = { cls: RAIL0 + Math.min(kind, 7 - RAIL0), rail: railKinds[kind], name: r.name, pts, id: 100000 + rails.length, jn: [], spans: [] };
    finishLine(L, groundAt, 3); L.urban = new Uint8Array(L.n);
    // A railway is graded: its formation is the ground smoothed along the line (cuttings and banks are in the DEM
    // only where it is fine enough), which also keeps trains from pitching over every DEM post.
    for (let pass = 0; pass < 6; pass++) for (let k = 1; k + 1 < L.n; k++) L.y[k] = (L.y[k - 1] + 2 * L.y[k] + L.y[k + 1]) / 4;
    rails.push(L);
  }

  // ---- decal segments ----
  const seg = instanceBatch(16);
  const segOf = (L, li) => {
    const c = L.rail ? null : C[L.cls], seed = Math.floor(net.hash1(L.id * 7 + 3) * 255), far = L.rail ? 40000 : c.far;
    const onSpan = (s) => L.spans.some((sp) => s > sp.s0 && s < sp.s1);
    let j1 = 0;
    for (let k = 0; k + 1 < L.n; k++) {
      const s0 = L.s[k], len = L.s[k + 1] - s0;
      if (len < 0.2 || onSpan(s0 + len / 2)) continue;
      const dx = (L.x[k + 1] - L.x[k]) / len, dz = (L.z[k + 1] - L.z[k]) / len;
      const mitre = (a, b) => {               // the joint with the segment from point a to point b, in this segment's frame
        const l = Math.hypot(L.x[b] - L.x[a], L.z[b] - L.z[a]); if (l < 0.2 || onSpan((L.s[a] + L.s[b]) / 2)) return 0;
        const ex = (L.x[b] - L.x[a]) / l, ez = (L.z[b] - L.z[a]) / l, mx = ex + dx, mz = ez + dz;
        const mc = mx * dx + mz * dz, ms = mx * -dz + mz * dx;
        return mc > 0.2 ? -ms / mc : 0;
      };
      const ka = k > 0 ? mitre(k - 1, k) : 0, kb = k + 2 < L.n ? mitre(k + 1, k + 2) : 0;
      while (j1 < L.jn.length && L.jn[j1].s + L.jn[j1].r < s0) j1++;
      const J1 = L.jn[j1], J0 = L.jn[j1 - 1];
      const lo1 = J1 ? J1.s - J1.r - s0 : 1e6, hi1 = J1 ? J1.s + J1.r - s0 : 2e6, hi0 = J0 ? J0.s + J0.r - s0 : -1e6;
      const types = (J1 ? J1.type : 0) + 4 * (J0 ? J0.type : 0);
      seg.push((L.x[k] + L.x[k + 1]) / 2, (L.z[k] + L.z[k + 1]) / 2, far,
        [L.x[k], L.z[k], L.x[k + 1], L.z[k + 1], L.y[k], L.y[k + 1], L.cross[k], L.cross[k + 1], ka, kb, lo1, hi1, s0, L.cls + 16 * (L.urban[k] & L.urban[k + 1]) + 32 * seed, types, hi0]);
    }
  };
  // Minor roads first: where two decals overlap, the last drawn wins, and that should be the greater road.
  const order = [...net.lines].sort((a, b) => b.cls % 4 - a.cls % 4 || (C[a.cls].lanes - C[b.cls].lanes));
  for (const L of rails) segOf(L);
  for (const L of order) segOf(L);
  const segs = seg.finish((a, k) => a[k + 4]);
  // Drawing order across chunks: railways, then streets, then the rest, by draw distance (far is larger for greater roads).
  segs.chunks.sort((a, b) => (a.far === 40000 ? -1 : a.far) - (b.far === 40000 ? -1 : b.far));

  // ---- decks, furniture, infrastructure ----
  const mesh = meshBatch(), beams = instanceBatch(12), lampData = [];
  const CONC = [150, 147, 140, 220], STEEL = [140, 142, 145, 115], K0 = [0, 0, 0, 0], KW = [2, 0, 0, 0];
  const beam = (A, B, rA, rB, col, rm, far = 2500) => beams.push((A[0] + B[0]) / 2, (A[2] + B[2]) / 2, far, [A[0], A[1], A[2], rA, B[0], B[1], B[2], rB, col[0], col[1], col[2], rm]);
  const lamp = (p, pool, rgb, cd, aim, cosB, kind, period = 0, phase = 0, sw = 1) => lampData.push(p[0], p[1], p[2], pool, rgb[0], rgb[1], rgb[2], cd, aim[0], aim[1], aim[2], cosB, kind, period, phase, sw);
  const frameAt = (L, s) => { const p = lineAt(L, s); return { ...p, rx: -p.dz, rz: p.dx }; };

  if (want.has("decks")) for (const sp of net.bridges) {
    const L = net.lines[sp.line], c = C[L.cls], half = c.lanes * c.laneW / 2, W = half + Math.max(c.shL, c.shR) + 0.45, seed = Math.floor(net.hash1(L.id * 7 + 3) * 255);
    const n = Math.max(2, Math.ceil((sp.s1 - sp.s0) / 5)), top = [c === C[L.cls] ? L.cls : 0, seed, 0, 0];
    let prev = null;
    for (let k = 0; k <= n; k++) {
      const s = sp.s0 + (sp.s1 - sp.s0) * k / n, f = frameAt(L, s), y = Math.max(sp.deckY(s), f.y) + 0.12, g = groundAt(f.x, f.z);
      const at = (t, dy) => [f.x + f.rx * t, y + dy, f.z + f.rz * t];
      const cur = { s, f, y, g, l: at(-W, 0), r: at(W, 0), lb: at(-W, -1.1), rb: at(W, -1.1), at };
      if (prev) {
        mesh.at(f.x, f.z, 30000);
        mesh.quad(prev.l, cur.l, cur.r, prev.r, top, [1, 0, 0, 0], [[prev.s, -W], [cur.s, -W], [cur.s, W], [prev.s, W]]);
        mesh.quad(prev.r, cur.r, cur.rb, prev.rb, CONC, K0); mesh.quad(cur.l, prev.l, prev.lb, cur.lb, CONC, K0);
        mesh.quad(prev.rb, cur.rb, cur.lb, prev.lb, [95, 93, 90, 230], K0);
        // Parapets (0.85 m concrete barrier each side) and, where the deck is low, walls down to the ground.
        for (const sd of [-1, 1]) {
          const a = prev.at(sd * (W - 0.18), 0), b = cur.at(sd * (W - 0.18), 0);
          mesh.wall(a, b, 0.16, 0, 0.85, CONC, K0);
          const clr0 = prev.y - prev.g, clr1 = cur.y - cur.g;
          if (Math.min(clr0, clr1) < 4.2 && Math.max(clr0, clr1) > 0.6 && sp.kind !== "over-water") {
            const o0 = prev.at(sd * W, 0), o1 = cur.at(sd * W, 0), g0 = [o0[0], groundAt(o0[0], o0[2]) - 0.5, o0[2]], g1 = [o1[0], groundAt(o1[0], o1[2]) - 0.5, o1[2]];
            if (sd > 0) mesh.quad(o0, o1, g1, g0, CONC, K0); else mesh.quad(o1, o0, g0, g1, CONC, K0);
          }
        }
      }
      // Piers: a pair of columns under a cap beam every 20 m or so where there is room, never in a road or a track below.
      if (k > 0 && k < n && k % 4 === 2 && y - g > 3.2) {
        const blocked = net.lines.some((M) => M !== L && Math.abs(M.cls - L.cls) + 1 && nearLine(M, f.x, f.z, halfWidthOf(C[M.cls]) + 2.5));
        if (!blocked) {
          for (const sd of [-1, 1]) { const px = f.x + f.rx * sd * W * 0.6, pz = f.z + f.rz * sd * W * 0.6; mesh.at(px, pz, 30000).column(px, pz, groundAt(px, pz) - 1, y - 1.9, 0.55, 0.55, 10, CONC, K0); }
          mesh.at(f.x, f.z, 30000).wall([f.x - f.rx * W * 0.85, y - 1.9, f.z - f.rz * W * 0.85], [f.x + f.rx * W * 0.85, y - 1.9, f.z + f.rz * W * 0.85], 0.6, 0, 0.8, CONC, K0);
        }
      }
      prev = cur;
    }
  }
  /** Is (x, z) within d of line M (bounding box first). */
  function nearLine(M, x, z, d) {
    if (!M.bb) { let x0 = 1e9, x1 = -1e9, z0 = 1e9, z1 = -1e9; for (let k = 0; k < M.n; k++) { x0 = Math.min(x0, M.x[k]); x1 = Math.max(x1, M.x[k]); z0 = Math.min(z0, M.z[k]); z1 = Math.max(z1, M.z[k]); } M.bb = [x0, z0, x1, z1]; }
    if (x < M.bb[0] - d || x > M.bb[2] + d || z < M.bb[1] - d || z > M.bb[3] + d) return false;
    for (let k = 0; k + 1 < M.n; k++) {
      const ex = M.x[k + 1] - M.x[k], ez = M.z[k + 1] - M.z[k], t = Math.min(1, Math.max(0, ((x - M.x[k]) * ex + (z - M.z[k]) * ez) / (ex * ex + ez * ez || 1)));
      if (Math.hypot(M.x[k] + ex * t - x, M.z[k] + ez * t - z) < d) return true;
    }
    return false;
  }

  const lampPosts = [], lampLum = {};
  if (want.has("furniture")) {
    const mix = style.lampMix;
    net.lines.forEach((L, li) => {
      const c = C[L.cls], half = c.lanes * c.laneW / 2;
      const yAt = (f, s) => net.surfaceY(L, s, f.y);
      // Street lighting: cobra heads on the pole line, spaced by the developed class under the street (roads-style.js
      // lamps.by), the luminaire (LED 3,000 / 4,000 K or HPS, its lumens and optic) by district (luminaires.js).
      if (c.lamps) {
        const lp = c.lamps, lit = net.hash1(L.id * 13 + 1), side0 = net.hash1(L.id * 17 + 9) < 0.5 ? 1 : -1;
        let s = 12 + 30 * net.hash1(L.id), n = 0;
        while (s < L.length) {
          const f = frameAt(L, s), dev = L.dev[f.k], rule = lp.by[dev];
          if (!rule) { s += 30; continue; }
          const spacing = rule[0] * (0.92 + 0.16 * net.hash1(L.id * 7 + n)), here = s;
          s += spacing; n++;
          if (lit >= rule[1] || L.dev[f.k] > 24) continue;
          if (L.jn.some((j) => Math.abs(j.s - here) < j.r + 2)) continue;
          const sd = (dev >= lp.stagger ? (n & 1 ? 1 : -1) : side0) * style.drive, off = half + Math.max(c.shL, c.shR) + (L.urban[f.k] ? c.kerb + 0.5 : 0.9);
          const y = yAt(f, here), base = [f.x + f.rx * sd * off, groundAt(f.x + f.rx * sd * off, f.z + f.rz * sd * off), f.z + f.rz * sd * off];
          const topP = [base[0], base[1] + lp.height - 0.25, base[2]], head = [base[0] - f.rx * sd * lp.arm, Math.max(y, base[1]) + lp.height, base[2] - f.rz * sd * lp.arm];
          const cell = net.hash1(Math.floor(f.x / mix.cell) * 7919 + Math.floor(f.z / mix.cell) * 104729), led = cell < mix.led;
          const lum = CATALOGUE[lp.lum + (led ? (cell / mix.led < mix.k4000 ? "LED4k" : "LED") : "HPS")]();
          const col = cell * 7 % 1 < 0.5 ? [0.32, 0.33, 0.34] : [0.10, 0.13, 0.11];
          beam(base, topP, 0.1, 0.065, col, 2.45); beam(topP, head, 0.045, 0.04, col, 2.45);
          beam([head[0] + f.rx * sd * 0.1, head[1] + 0.02, head[2] + f.rz * sd * 0.1], [head[0] - f.rx * sd * 0.55, head[1] + 0.02, head[2] - f.rz * sd * 0.55], 0.13, 0.1, [0.2, 0.2, 0.2], 0.5);
          lampPosts.push(head);
          lampLum[lum.kind] = (lampLum[lum.kind] ?? 0) + lum.lm;
          // switch: 1 + a threshold shared along the street (lamps.js reads the fraction), so streets come on one by one.
          // aim: the horizontal unit vector from the pole to the street (the optic's street side).
          lamp([head[0], head[1] - 0.12, head[2]], 5 * lp.height, lum.rgb, lum.cd, [-f.rx * sd, 0, -f.rz * sd], 0, lum.kind, 0, 0, 1 + 0.9 * net.hash1(L.id * 31 + 5));
        }
      }
      // Guard rail on the outside of limited-access roads where the ground falls away, with its posts.
      if (c.rail) {
        let prev = null;
        for (let s = 2; s < L.length; s += 3.81) {
          const f = frameAt(L, s), off = half + c.shR + 0.5, x = f.x + f.rx * off * style.drive, z = f.z + f.rz * off * style.drive;
          const y = net.surfaceY(L, s, groundAt(x, z)), drop = y - groundAt(f.x + f.rx * (off + 5) * style.drive, f.z + f.rz * (off + 5) * style.drive);
          const on = drop > 1.1 && !L.spans.some((sp) => s > sp.s0 - 2 && s < sp.s1 + 2);
          const cur = on ? [x, y, z] : null;
          if (cur) beam(cur, [x, y + 0.72, z], 0.05, 0.05, [0.45, 0.46, 0.47], 2.5, 900);
          if (cur && prev) { mesh.at(x, z, 4000); const a = [prev[0], prev[1] + 0.42, prev[2]], b = [x, y + 0.42, z]; mesh.quad(a, b, [b[0], b[1] + 0.31, b[2]], [a[0], a[1] + 0.31, a[2]], STEEL, [0, 255, 0, 0]); }
          prev = cur;
        }
      }
      // Median barrier where the two carriageways are close: drawn once, on the line with the lower id.
      if (L.paired) {
        let prev = null;
        for (let k = 0; k < L.n; k++) {
          const d = L.pair[k], ok = d > 0 && d < half * 2 + c.shL * 2 + 3.5;
          const a = Math.max(k - 1, 0), b = Math.min(k + 1, L.n - 1), l = Math.hypot(L.x[b] - L.x[a], L.z[b] - L.z[a]) || 1, rx = -(L.z[b] - L.z[a]) / l, rz = (L.x[b] - L.x[a]) / l;
          const cur = ok && (L.id & 1) === 0 ? [L.x[k] - rx * d / 2 * style.drive, 0, L.z[k] - rz * d / 2 * style.drive] : null;
          if (cur) cur[1] = net.surfaceY(L, L.s[k], groundAt(cur[0], cur[2]));
          if (cur && prev) { mesh.at(cur[0], cur[2], 6000); mesh.wall(prev, cur, 0.3, -0.1, 0.45, CONC, K0); mesh.wall(prev, cur, 0.12, 0.45, 0.82, CONC, K0); }
          prev = cur;
        }
      }
    });
    // Traffic signals: a mast and arm at each approach, heads over the lanes; red and green as blinkers in antiphase.
    const sg = style.signal;
    for (const J of net.junctions) {
      if (J.kind !== "signal") continue;
      [[J.a, J.sa, J.b, 0], [J.b, J.sb, J.a, 1]].forEach(([li, s, oi, ph]) => {
        const L = net.lines[li], c = C[L.cls], ro = halfWidthOf(C[net.lines[oi].cls]), half = c.lanes * c.laneW / 2;
        for (const sign of [1, -1]) {
          const f = frameAt(L, Math.min(L.length, Math.max(0, s + sign * (ro + 1.5)))), dx = f.dx * sign, dz = f.dz * sign, rx = -dz * style.drive, rz = dx * style.drive;
          const pole = [f.x + rx * (half + c.shR + 1.2), 0, f.z + rz * (half + c.shR + 1.2)]; pole[1] = groundAt(pole[0], pole[2]);
          const top = [pole[0], pole[1] + sg.height + 0.6, pole[2]], end = [f.x + rx * half * 0.3, pole[1] + sg.height + 0.8, f.z + rz * half * 0.3];
          beam(pole, top, 0.12, 0.09, [0.3, 0.31, 0.3], 2.5); beam(top, end, 0.07, 0.05, [0.3, 0.31, 0.3], 2.5);
          const hx = f.x + rx * half * 0.5, hz = f.z + rz * half * 0.5, hy = pole[1] + sg.height;
          beam([hx, hy - 0.5, hz], [hx, hy + 0.5, hz], 0.17, 0.17, [0.35, 0.27, 0.02], 0.6);
          lamp([hx - dx * 0.2, hy + 0.3, hz - dz * 0.2], 14, [1, 0.04, 0.02], sg.cd, [-dx, 0, -dz], 0.2, 0, -sg.cycle, ph * sg.cycle / 2 + net.hash1(J.a) * sg.cycle, 0);
          lamp([hx - dx * 0.2, hy - 0.3, hz - dz * 0.2], 14, [0.05, 1, 0.45], sg.cd, [-dx, 0, -dz], 0.2, 0, -sg.cycle, (1 - ph) * sg.cycle / 2 + net.hash1(J.a) * sg.cycle, 0);
        }
      });
    }
  }

  // ---- parking-lot lighting: poles on the lots of the parking product (bake/world_parking.py, baked/parking.json) ----
  // A lot is a frame (origin = stall cell (0, 0)'s back corner, eu along the rows, ev across, both east/north) of nA
  // stalls x nR rows in modules of stall + aisle + stall (18 m). Poles stand on the module lines (where two stall rows
  // meet back to back, and the lot's two long edges) every ~4 mounting heights along them (IES RP-20-14 practice for
  // 8-9 m poles: 30-40 m); interior poles carry type V heads, edge poles type IV aimed into the lot. Luminaires: LED
  // 4,000 K shoeboxes, or 400 W metal halide where the lot is old (the product's age > 0.65). The share of lots that are
  // lit at all (CHOSEN 0.85) and the spacing are practice, not data. ?roads= without "lots" skips them.
  const lotStats = { lots: 0, poles: 0, lm: 0 };
  if ((want.has("lots") || !Q.has("roads")) && ctx.world?.surveyed !== false) {
    try {
      const base = new URL("./baked/", import.meta.url), ptr = await (await fetch(new URL("parking.json", base))).json();
      const meta = await (await fetch(new URL(ptr.file, base))).json(), MOD = meta.module ?? 18;
      for (const [li, l] of meta.lots.entries()) {
        if (net.hash1(li * 41 + 7) > 0.85) continue;
        const o = toW(l.lat, l.lon), eu = [l.eu[0], -l.eu[1]], ev = [l.ev[0], -l.ev[1]], U = l.nA * l.pitch, nM = Math.ceil(l.nR / 2), V = nM * MOD;
        if (U < 15 || V < 10) continue;
        const old = (l.age ?? 0) > 0.65, mid = old ? CATALOGUE.lotMH() : CATALOGUE.lotLED(), edge = old ? CATALOGUE.lotMH() : CATALOGUE.lotEdge();
        const nu = Math.max(1, Math.round(U / 34)), du = U / nu;
        lotStats.lots++;
        for (let m = 0; m <= nM; m++) {
          if (m > 0 && m < nM && nM > 2 && m % 2 === 1) continue;     // interior lines every other module (~36 m apart)
          const isEdge = m === 0 || m === nM, lum = isEdge ? edge : mid, aimS = m === 0 ? 1 : -1;
          for (let k = 0; k < nu; k++) {
            const u = (k + 0.5) * du, x = o[0] + eu[0] * u + ev[0] * m * MOD, z = o[2] + eu[1] * u + ev[1] * m * MOD, g = groundAt(x, z);
            const top = [x, g + lum.mh, z];
            beam([x, g - 0.3, z], [x, g + 0.7, z], 0.32, 0.32, [0.55, 0.54, 0.5], 0.9);        // the concrete base
            beam([x, g + 0.7, z], top, 0.08, 0.06, [0.24, 0.25, 0.25], 2.45);
            const heads = isEdge ? [[ev[0] * aimS, ev[1] * aimS]] : [[ev[0], ev[1]], [-ev[0], -ev[1]]];
            for (const a of heads) {
              const h = [x + a[0] * 0.45, g + lum.mh - 0.1, z + a[1] * 0.45];
              beam([x, g + lum.mh - 0.1, z], [h[0] + a[0] * 0.35, h[1], h[2] + a[1] * 0.35], 0.11, 0.11, [0.2, 0.2, 0.2], 0.5);
              // A twin-head interior pole: each head half the lumens, aimed out either side (a type V pair).
              lamp(h, 5 * lum.mh, lum.rgb, lum.cd / heads.length, [a[0], 0, a[1]], 0, lum.kind, 0, 0, 1 + 0.9 * net.hash1(li * 3 + 1));
              lotStats.lm += lum.lm / heads.length;
            }
            lotStats.poles++;
          }
        }
      }
    } catch (e) { /* no parking product: no lot lights */ }
  }

  // ---- railways: catenary where the style says so, platforms at the stations ----
  if (want.has("rails")) {
    const R = style.rail, grey = [0.33, 0.34, 0.33];
    for (const L of rails) {
      if (L.rail.electrification !== "catenary") continue;
      const W = L.rail.tracks * R.trackSpacing / 2 + 1.2, cat = R.catenary;
      let prev = null;
      for (let s = 5; s < L.length; s += cat.mast) {
        const f = frameAt(L, s), l = [f.x - f.rx * W, f.y, f.z - f.rz * W], r = [f.x + f.rx * W, f.y, f.z + f.rz * W];
        const lt = [l[0], l[1] + cat.height + 1.6, l[2]], rt = [r[0], r[1] + cat.height + 1.6, r[2]];
        beam(l, lt, 0.16, 0.13, grey, 2.5, 5000); beam(r, rt, 0.16, 0.13, grey, 2.5, 5000); beam([lt[0], lt[1] - 0.4, lt[2]], [rt[0], rt[1] - 0.4, rt[2]], 0.1, 0.1, grey, 2.5, 5000);
        const wires = [];
        for (let t = 0; t < L.rail.tracks; t++) { const o = (t - (L.rail.tracks - 1) / 2) * R.trackSpacing; wires.push([f.x + f.rx * o, f.y + cat.wire, f.z + f.rz * o]); }
        if (prev) wires.forEach((w, t) => {
          // Contact wire (level) and the messenger above it, sagging between masts.
          beam(prev[t], w, 0.012, 0.012, [0.25, 0.16, 0.1], 2.4, 1500);
          for (let q = 0; q < 4; q++) { const a = q / 4, b = (q + 1) / 4, sag = (u) => 1.1 - 0.75 * 4 * u * (1 - u), P = (u) => [prev[t][0] + (w[0] - prev[t][0]) * u, prev[t][1] + (w[1] - prev[t][1]) * u + sag(u), prev[t][2] + (w[2] - prev[t][2]) * u]; beam(P(a), P(b), 0.01, 0.01, [0.2, 0.2, 0.2], 2.5, 1500); }
        });
        prev = wires;
      }
    }
    for (const st of infra?.stations ?? []) {
      if (st.fac_type !== undefined && st.fac_type !== 11) continue;
      const p = toW(st.ll[0], st.ll[1]);
      let best = null, bd = 80;
      for (const L of rails) for (let k = 0; k < L.n; k++) { const d = Math.hypot(L.x[k] - p[0], L.z[k] - p[2]); if (d < bd) { bd = d; best = [L, L.s[k]]; } }
      if (!best) continue;
      const [L, s0] = best, W = L.rail.tracks * R.trackSpacing / 2 + 0.3;
      for (const sd of [-1, 1]) {
        let prev = null;
        for (let s = Math.max(1, s0 - 80); s <= Math.min(L.length - 1, s0 + 80); s += 8) {
          const f = frameAt(L, s), c = [f.x + f.rx * sd * (W + 1.8), f.y, f.z + f.rz * sd * (W + 1.8)];
          if (prev) {
            mesh.at(c[0], c[2], 12000); mesh.wall(prev, c, 1.8, -0.3, 1.2, [168, 165, 158, 215], KW);
            // A canopy over the middle third on posts.
            if (Math.abs(s - s0) < 30) { mesh.wall([prev[0], prev[1] + 4.3, prev[2]], [c[0], c[1] + 4.3, c[2]], 2.0, 0, 0.18, [70, 92, 80, 140], [0, 200, 0, 0]); beam([c[0], c[1] + 1.2, c[2]], [c[0], c[1] + 4.3, c[2]], 0.08, 0.08, [0.1, 0.16, 0.13], 2.5); }
          }
          prev = c;
        }
      }
    }
  }

  // ---- obstacles from the FAA obstacle file: structure by type, lights by AC 70/7460-1 ----
  const obstacleLamps = [];
  if (infra && want.has("infra")) {
    const O = style.obstruction, red = [0.42, 0.08, 0.05], whiteP = [0.7, 0.7, 0.68];
    for (const ob of infra.obstacles ?? []) {
      const p = toW(ob.ll[0], ob.ll[1]), g = groundAt(p[0], p[2]), h = ob.agl, x = p[0], z = p[2], top = [x, g + h, z];
      const type = ob.type.toUpperCase(), painted = ob.marking === "P" || ob.marking === "W";
      const band = (y) => (painted && Math.floor((y - g) / (h / 7)) % 2 === 0 ? red : whiteP);
      if (/BLDG|NAVAID|CTRL TWR|GEN UTIL/.test(type)) { /* the buildings part owns buildings: lights only */ }
      else if (/TANK/.test(type)) {
        mesh.at(x, z, 30000);
        if (h > 22) {      // an elevated water tank: a bowl on a pedestal and legs
          mesh.column(x, z, g, g + h - 9, 1.6, 1.6, 12, [205, 210, 212, 130], K0); mesh.column(x, z, g + h - 9, g + h - 6, 1.6, 7.5, 16, [205, 210, 212, 130], K0); mesh.column(x, z, g + h - 6, g + h - 1, 7.5, 7.5, 16, [205, 210, 212, 130], K0); mesh.column(x, z, g + h - 1, g + h, 7.5, 3.5, 16, [205, 210, 212, 130], K0);
          for (let k = 0; k < 6; k++) { const a = k / 6 * 2 * Math.PI; beam([x + Math.cos(a) * 7, g, z + Math.sin(a) * 7], [x + Math.cos(a) * 6.5, g + h - 6, z + Math.sin(a) * 6.5], 0.3, 0.3, [0.62, 0.65, 0.66], 0.5, 30000); }
        } else { const r = Math.max(5, h * 0.55); mesh.column(x, z, g - 1, g + h - 0.8, r, r, 20, [196, 200, 196, 140], K0); mesh.column(x, z, g + h - 0.8, g + h, r, r * 0.3, 20, [196, 200, 196, 140], K0); }
      } else if (/STACK/.test(type)) { mesh.at(x, z, 30000).column(x, z, g - 1, g + h, Math.max(1.6, h * 0.05), Math.max(1.0, h * 0.03), 14, painted ? [190, 70, 50, 200] : [150, 140, 128, 220], K0); }
      else if (/POLE/.test(type) || h < 25) { beam([x, g, z], top, Math.max(0.2, h * 0.012), 0.12, [0.45, 0.46, 0.46], 2.4, 30000); }
      else {
        // A lattice mast: three legs, braced bay by bay; guyed above 60 m (three anchors, three levels).
        const guyed = h > 60, w0 = guyed ? 1.1 : Math.max(2.5, h * 0.09), w1 = guyed ? 1.1 : 0.7, bays = Math.max(6, Math.round(h / (guyed ? 6 : 4.5)));
        const leg = (k, t) => { const a = k / 3 * 2 * Math.PI + 0.4, w = w0 + (w1 - w0) * t; return [x + Math.cos(a) * w, g + h * t, z + Math.sin(a) * w]; };
        for (let b = 0; b < bays; b++) {
          const t0 = b / bays, t1 = (b + 1) / bays, col = band(g + h * (t0 + t1) / 2);
          for (let k = 0; k < 3; k++) { beam(leg(k, t0), leg(k, t1), 0.09, 0.09, col, 2.5, 30000); beam(leg(k, t0), leg((k + 1) % 3, t1), 0.04, 0.04, col, 2.5, 6000); beam(leg(k, t1), leg((k + 1) % 3, t1), 0.04, 0.04, col, 2.5, 6000); }
        }
        if (guyed) for (let k = 0; k < 3; k++) for (const lv of [0.33, 0.62, 0.92]) { const a = k / 3 * 2 * Math.PI + 0.4 + Math.PI / 3, r = h * 0.62, ax = x + Math.cos(a) * r, az = z + Math.sin(a) * r; beam([ax, groundAt(ax, az), az], [x, g + h * lv, z], 0.014, 0.014, [0.5, 0.5, 0.5], 2.4, 8000); }
      }
      // Lights. R: red (a flashing beacon on top above 45 m, steady lamps below it and on lower structures);
      // D: red by night and medium white strobes by day; M / S / H: white strobes day and night.
      const code = ob.lighting, levels = Math.max(1, Math.ceil(h / O.tiers));
      if (code === "R" || code === "D" || code === "W") {
        if (h > 45) { lamp([x, g + h + 0.5, z], 0, O.redFlash.colour, O.redFlash.cd, [0, 1, 0], -1, 1, -O.redFlash.period, net.hash1(obstacleLamps.length) * 2, 1); for (let l = 1; l <= levels; l++) for (let k = 0; k < 3; k++) { const a = k / 3 * 2 * Math.PI; lamp([x + Math.cos(a) * 1.5, g + h * l / (levels + 1), z + Math.sin(a) * 1.5], 0, O.redSteady.colour, O.redSteady.cd, [0, 1, 0], -1, 1, 0, 0, 1); } }
        else for (let k = 0; k < 2; k++) lamp([x + (k ? 0.6 : -0.6), g + h + 0.4, z], 12, O.redSteady.colour, O.redSteady.cd, [0, 1, 0], -1, 0, 0, 0, 1);
      }
      if (code === "D" || code === "M" || code === "S" || code === "H") {
        const w = code === "H" || code === "S" ? O.whiteHigh : O.whiteMedium;
        obstacleLamps.push({ at: lampData.length, day: w.cdDay, night: code === "D" ? 0 : w.cdNight });
        lamp([x, g + h + 0.8, z], 0, w.colour, w.cdDay, [0, 1, 0], -1, 1, w.period, net.hash1(obstacleLamps.length * 13) * 1.5, 0);
      }
    }
  }

  return { segs: { ...segs, count: seg.count }, solids: mesh.finish(), beams: { ...beams.finish(), count: beams.count }, lamps: Float32Array.from(lampData), obstacleLamps,
    stats: { ...net.stats, streetLamps: lampPosts.length, streetLumens: lampLum, lotLights: lotStats, rails: rails.length, obstacles: infra?.obstacles?.length ?? 0 } };
}

export const wantOf = (Q) => new Set((Q.get("roads") ?? "decal,decks,furniture,lamps,infra,rails").split(","));
/** The railways' classes follow the roads' in the style table the shaders read. */
export const railsOf = (style) => ({ RAIL0: style.classes.length, railKinds: style.railLines ?? [{ tracks: 2 }] });
