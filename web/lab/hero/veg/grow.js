// Procedural tree growth: a species description (species.js) and a seed give a trunk, three orders of branches as
// swept tubes, and leaf sprays as bent cards on the twigs. Pure JS (no GPU, no DOM): runs in a worker or in node.
//
// Model. A parametric recursive model in the family of Weber and Penn (1995, "Creation and rendering of realistic
// trees"), with one change that makes crown shape controllable from measured data: every first-order branch is aimed
// at its own target on the species' crown envelope (the envelope is the lidar-measured crown: height, radius, base),
// and reaches it along a curved path whose shape carries the species' habit (rising, level, drooping). Higher orders
// branch off by phyllotaxis (alternate: the golden angle; opposite: decussate pairs), lie flatter in shade-layered
// species (`planar`), and are pruned to the envelope. `open` (0 forest-grown .. 1 open-grown) lowers the crown base
// and widens the envelope, as competition for light does in reality; `lean` skews the crown toward one side (a tree
// at a forest edge is fuller on the open side).
//
// Output (growTree): one vertex buffer of 32-byte vertices and five index lists: L0 everything, L1 no twigs, L2 every leaf card
// flat on a plainer trunk and limbs, L3 and L4 (shadows) a share of the cards, enlarged (LODS below),
//   0  f32 x 3  position (m; y up; the root collar at the origin)
//  12  i8 x 3   normal;  i8 occlusion (0..127 = 0..1): the sky seen from here through the crown's own foliage
//  16  f32 x 2  cards: u, v on the atlas tile (v = 1 at the twig, as atlas.js paints it). Bark: u around (fraction) + 2 * floor(radius cm),
//               v along the stem in metres
//  24  u8 x 4   atlas tile (0..3 of the species), the card's (stem's) random number, kind (0 bark, 255 leaf),
//               how far along its own stem (cards: 0 at the twig .. 255 at the tip)
//  28  u8 x 4   wind: the first-order branch's phase, the flex accumulated from the trunk out (0..255), the leaf-scale
//               flutter weight, the branching order (0 trunk .. 3 twig, 4 card)
// plus the crown's leaf-area density on a G^3 grid over its bounding box (for the sun's attenuation through the crown
// at run time), and measured figures (height, crown radius, base).

export const VERTEX_BYTES = 32;
export const DENSITY_GRID = 20;
export const LAD_MAX = 3.0;   // m^2 of one-sided leaf area per m^3 stored as 255

/**
 * The shadows' levels, L3 and L4 (Cook, Halstead, Planck and Ryu 2007, "Stochastic simplification of aggregate detail", ACM TOG
 * 26(3)): of each run of `keep` consecutive cards (neighbours: cards are made branch by branch) one drawn at random stays,
 * larger: its area x keep^AREA. Cook et al. keep the summed area (exponent 1); a crown's cards overlap, and the fewer larger
 * ones overlap less, so 0.88 keeps the covered share of the crown's outline instead (test/veg-lod.test.mjs: within 2 %
 * of L1 on average at both levels). A tree of many cards (pines: 5,500 to 7,200) gives up more; their
 * needles come as crossed pairs of cards, of which one alone shows nearly as much: exponent 0.74. Cards are flat here (2 triangles, 4 before).
 * The eye never sees them: the enlarged cards read as bigger leaves (tried from 90 m).
 */
export const LODS = [{ keep: 1 }, { keep: 3 }, { keep: 9 }], CARDS = 2400, AREA = 0.88;
const FLAT = 1.035;   // a card by its corners alone loses its wider middle: 7 % of its area, given back

export function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]], sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mul = (a, s) => [a[0] * s, a[1] * s, a[2] * s], dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a) => Math.hypot(a[0], a[1], a[2]);
const norm = (a) => { const l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const mix = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const UP = [0, 1, 0];
const perp = (t) => { const u = norm(cross(t, Math.abs(t[1]) > 0.95 ? [1, 0, 0] : UP)); return [u, cross(u, t)]; };
const GOLDEN = 2.39996323;

/** Crown envelope: radius (fraction of the crown radius) at height fraction h of the crown (0 base .. 1 top). */
export function envelope(shape, h) {
  const s = (x) => Math.sin(Math.PI * clamp(x, 0, 1));
  switch (shape) {
    case "round": return Math.pow(s(0.13 + 0.82 * h), 0.6);
    case "oval": return Math.pow(s(0.10 + 0.85 * h), 0.8);
    case "column": return 0.55 + 0.45 * s(0.15 + 0.8 * h);
    case "cone": return Math.pow(1 - h, 0.85) * 0.96 + 0.04;
    case "plume": return (0.42 + 0.58 * Math.pow(1 - h, 0.7)) * (h > 0.97 ? 0.5 : 1);
    case "vase": return (0.35 + 0.65 * Math.pow(h, 0.7)) * (1 - 0.5 * Math.max(0, (h - 0.85) / 0.15) ** 2);
    case "weep": return Math.pow(s(0.08 + 0.87 * h), 0.9);
    case "shrub": return Math.pow(s(0.2 + 0.72 * h), 0.5);
    default: return s(0.1 + 0.85 * h);
  }
}

/**
 * Grow one tree. sp: a species record. opts: { open 0..1, lean [x, z] (crown skew, fraction of radius), scale: detail
 * multiplier for branch counts (1) }.
 */
export function growTree(sp, seed, opts = {}) {
  const R = rng(seed * 7919 + 13), open = opts.open ?? 0, detail = opts.scale ?? 1, clump = opts.clump ?? 1;
  const H = sp.H * (opts.height ?? 1) * (1 - 0.18 * open);
  const base = sp.crown[0] * (1 - 0.55 * open) * H;
  const crownR = sp.crown[1] * sp.H * (1 + 0.55 * open), shape = sp.crown[2];
  const lean = opts.lean ?? [0, 0];
  const env = (y, az) => {
    const h = clamp((y - base) / (H - base), 0, 1);
    return crownR * envelope(shape, h) * (1 + lean[0] * Math.cos(az) + lean[1] * Math.sin(az));
  };
  // ---- buffers ----
  let cap = 1 << 16, nv = 0;
  let buf = new ArrayBuffer(cap * VERTEX_BYTES), f32 = new Float32Array(buf), i8 = new Int8Array(buf), u8 = new Uint8Array(buf);
  const grow = () => { cap *= 2; const nb = new ArrayBuffer(cap * VERTEX_BYTES); new Uint8Array(nb).set(u8); buf = nb; f32 = new Float32Array(buf); i8 = new Int8Array(buf); u8 = new Uint8Array(buf); };
  const vert = (p, n, u, v, tile, rnd, kind, along, phase, flex, flutter, order) => {
    if (nv === cap) grow();
    const o = nv * 8, b = nv * VERTEX_BYTES;
    f32[o] = p[0]; f32[o + 1] = p[1]; f32[o + 2] = p[2];
    i8[b + 12] = Math.round(n[0] * 127); i8[b + 13] = Math.round(n[1] * 127); i8[b + 14] = Math.round(n[2] * 127); i8[b + 15] = 127;
    f32[o + 4] = u; f32[o + 5] = v;
    u8[b + 24] = tile; u8[b + 25] = Math.round(rnd * 255); u8[b + 26] = kind; u8[b + 27] = Math.round(clamp(along, 0, 1) * 255);
    u8[b + 28] = Math.round(phase * 255); u8[b + 29] = Math.round(clamp(flex, 0, 1) * 255); u8[b + 30] = Math.round(clamp(flutter, 0, 1) * 255); u8[b + 31] = order;
    return nv++;
  };
  const I0 = [], I1 = [], I2 = [], I3 = [], I4 = [], cardAt = [];   // cardAt: each card's first vertex
  const sprays = [];   // [x, y, z, area] for the density grid
  let stems = 0, cards = 0;

  // A curved stem: quadratic Bezier p0 -> c -> p2 with a smooth random wander, swept as a tube.
  function path(p0, c, p2, nseg, wob) {
    const pts = [], w = [0, 0, 0];
    for (let i = 0; i <= nseg; i++) {
      const t = i / nseg, a = (1 - t) * (1 - t), b = 2 * t * (1 - t), d = t * t;
      const L = len(sub(p2, p0));
      if (i > 0) { w[0] += (R() - 0.5) * wob * L / nseg * 2; w[1] += (R() - 0.5) * wob * L / nseg * 1.2; w[2] += (R() - 0.5) * wob * L / nseg * 2; }
      pts.push([a * p0[0] + b * c[0] + d * p2[0] + w[0], a * p0[1] + b * c[1] + d * p2[1] + w[1], a * p0[2] + b * c[2] + d * p2[2] + w[2]]);
    }
    return pts;
  }
  const tangentAt = (pts, i) => norm(sub(pts[Math.min(pts.length - 1, i + 1)], pts[Math.max(0, i - 1)]));
  const at = (pts, t) => { const x = clamp(t, 0, 1) * (pts.length - 1), i = Math.min(pts.length - 2, Math.floor(x)); return mix(pts[i], pts[i + 1], x - i); };
  function tube(pts, r0, r1, sides, order, phase, flex0, flex1, rnd, lists, flare = 0) {
    stems++;
    let v = 0, first = -1, [u0] = perp(tangentAt(pts, 0));
    for (let i = 0; i < pts.length; i++) {
      const t = i / (pts.length - 1), T = tangentAt(pts, i);
      // Carry the frame along (parallel transport), so the tube does not twist.
      u0 = norm(sub(u0, mul(T, dot(u0, T)))); const v0 = cross(T, u0);
      let r = r0 + (r1 - r0) * Math.pow(t, order === 0 ? 0.9 : 0.75);
      if (flare > 0) r *= 1 + flare * Math.exp(-pts[i][1] / (r0 * 2.2));   // root flare
      if (i > 0) v += len(sub(pts[i], pts[i - 1]));
      const flex = flex0 + (flex1 - flex0) * t;
      for (let s = 0; s <= sides; s++) {
        const a = s / sides * 2 * Math.PI, n = add(mul(u0, Math.cos(a)), mul(v0, Math.sin(a)));
        const id = vert(add(pts[i], mul(n, r)), n, Math.min(s / sides, 0.9999) + 2 * Math.floor(Math.min(r * 100, 120)), v, 0, rnd, 0, t, phase, flex, order >= 2 ? t * 0.3 : 0, order);
        if (first < 0) first = id;
      }
    }
    const ring = sides + 1;
    for (let i = 0; i < pts.length - 1; i++) for (let s = 0; s < sides; s++) {
      const a = first + i * ring + s, b = a + 1, c = a + ring, d = c + 1;
      for (const L of lists) L.push(a, c, b, b, c, d);
    }
  }
  // A leaf spray: a card of three rows bent along its length; `tuft` adds a second card across it.
  function spray(o, axis, nrm, L, W, rnd, phase, flex, hang) {
    const tile = Math.floor(R() * 3.999);
    const one = (n0) => {
      const w = norm(cross(axis, n0)); let n = norm(cross(w, axis)); if (n[1] < 0) n = mul(n, -1);
      const rows = [];
      cardAt.push(nv);
      for (let k = 0; k < 3; k++) {
        const t = k / 2;
        // The spray's own weight bends it: the tip sags by `hang`.
        const sag = hang * t * t * 0.45 * L;
        const c = add(add(o, mul(axis, L * t)), [0, -sag, 0]);
        const nn = norm(add(n, mul(axis, hang * t * 0.5)));
        const wk = W * (0.55 + 0.45 * Math.sin(Math.PI * (0.25 + 0.5 * t))) / 1.0;
        // v = 1 at the twig: atlas.js paints the spray's stalk at the bottom of its tile (v = 1).
        rows.push([vert(sub(c, mul(w, wk / 2)), nn, 0, 1 - t, tile, rnd, 255, t, phase, flex, 0.35 + 0.65 * t, 4), vert(add(c, mul(w, wk / 2)), nn, 1, 1 - t, tile, rnd, 255, t, phase, flex, 0.35 + 0.65 * t, 4)]);
      }
      for (let k = 0; k < 2; k++) { const [a, b] = rows[k], [c, d] = rows[k + 1]; I0.push(a, b, c, b, d, c); I1.push(a, b, c, b, d, c); }
      cards++;
    };
    one(nrm);
    if (sp.tuft) one(norm(cross(axis, nrm)));
    const m = add(o, mul(axis, L * 0.55));
    sprays.push([m[0], m[1] - hang * 0.12 * L, m[2], L * W * 0.62 * (sp.tuft ? 1.6 : 1)]);
  }
  const inside = (p, slack = 1.06) => { const rr = Math.hypot(p[0], p[2]); return p[1] <= H * 1.01 && rr <= env(p[1], Math.atan2(p[2], p[0])) * slack + 0.3; };
  // Shorten a branch (origin o, tip p) until its tip is inside the crown.
  const prune = (o, p) => { let q = p; for (let k = 0; k < 6 && !inside(q); k++) q = mix(o, q, 0.82); return q; };

  // ---- level 3: twigs and their sprays ----
  const [sL, sAsp] = sp.spray;
  function leafOn(o, T, rnd, phase, flex) {
    const [u, v] = perp(T), a = R() * 2 * Math.PI;
    let n = norm(add(mul(UP, 0.35 + sp.planar), add(mul(u, Math.cos(a) * (1 - sp.planar)), mul(v, Math.sin(a) * (1 - sp.planar)))));
    // Sprays reach out and up to the light, or hang (birch, spruce).
    const out = norm([o[0], 0, o[2]].map((x, k) => x + (k === 1 ? 0 : 1e-3)));
    let axis = norm(add(add(mul(T, 1 - sp.hang * 0.7), mul(out, 0.25)), [0, -sp.hang * 1.1 + 0.12, 0]));
    const L = sL * (0.8 + 0.4 * R());
    spray(o, axis, n, L, L * sAsp, rnd, phase, flex, sp.hang);
  }
  // cr: the cluster's own random number (its branch's): every leaf of a cluster carries it, nearly unchanged, as its
  // card random, so the timing of autumn colour (species.js leafRand / leafPigments) is shared by a cluster and
  // differs between clusters, and survives the impostor's mips (a crown turns cluster by cluster, not as one colour).
  function twig(o, dir, L, r, phase, flex, withTube, cr) {
    const p2 = prune(o, add(o, mul(dir, L)));
    const c = add(mix(o, p2, 0.5), [0, sp.up * L * 0.5 - sp.hang * L * 0.15, 0]);
    const pts = path(o, c, p2, 3, sp.wobble * 0.6), rnd = R();
    if (withTube) tube(pts, r, r * 0.35, 3, 3, phase, flex, Math.min(1, flex + 0.08), rnd, [I0]);
    const n = Math.max(1, Math.round(sp.density + R() - 0.5));
    for (let k = 0; k < n; k++) { const t = n === 1 ? 1 : 0.35 + 0.65 * k / (n - 1), lr = R(); leafOn(at(pts, t), tangentAt(pts, Math.round(t * 3)), clump > 0 ? clamp(cr + (lr - 0.5) * 0.08, 0, 1) : lr, phase, Math.min(1, flex + 0.08 * t)); }
  }
  // ---- level 2 ----
  function branch2(o, dir, L, r, phase, flex, br) {
    const p2 = prune(o, add(add(o, mul(dir, L)), [0, sp.up * L * 0.8, 0]));
    const cr = clamp(br + (R() - 0.5) * 0.5, 0, 1);
    const Lr = len(sub(p2, o)); if (Lr < 0.25) { leafOn(o, dir, clump > 0 ? cr : R(), phase, flex); return; }
    const c = add(o, mul(dir, Lr * 0.5)), nseg = 4;
    const pts = path(o, c, p2, nseg, sp.wobble * 0.8), rnd = R();
    tube(pts, r, Math.max(0.004, r * 0.3), 5, 2, phase, flex, Math.min(1, flex + 0.15), rnd, [I0]);
    tube(pts.filter((_, k) => k % 2 === 0), r, Math.max(0.004, r * 0.3), 3, 2, phase, flex, Math.min(1, flex + 0.15), rnd, [I1]);
    // Clumping: leaves gather toward the branch's end (twigs on its outer part only) and branches differ in vigour
    // (some full, some sparse), so a crown is a set of leaf clusters with gaps between them (sky, the inner limbs and
    // the crown's own shade showing through), not a uniformly filled envelope. clump 0: the old even fill.
    const vig = 1 + clump * (R() * 1.3 - 0.65), t0 = 0.2 + 0.3 * clump;
    const n = Math.max(2, Math.round(sp.n3 * Lr * detail * vig)), off = R() * 6.28;
    for (let j = 0; j < n; j++) {
      const t = t0 + (1 - t0) * (j + 0.5) / n, T = tangentAt(pts, Math.round(t * nseg)), [u, v] = perp(T);
      const phi = sp.opposite ? off + Math.floor(j / 2) * Math.PI / 2 + (j % 2) * Math.PI : off + j * GOLDEN;
      const side = norm(add(mul(u, Math.cos(phi)), mul(v, Math.sin(phi) * (1 - sp.planar))));
      const d = norm(add(mul(T, 0.75), mul(side, 0.66)));
      twig(at(pts, t), d, sL * (0.35 + 0.5 * R()) * (1.15 - 0.4 * t), Math.max(0.003, r * 0.35), phase, Math.min(1, flex + 0.15 * t), true, cr);
    }
    twig(p2, tangentAt(pts, nseg), sL * 0.4, Math.max(0.003, r * 0.3), phase, Math.min(1, flex + 0.15), false, cr);
  }
  // ---- level 1 ----
  function branch1(o, target, r, k) {
    const span = sub(target, o), L = len(span), phase = R(), br = R();
    // The habit: a rising limb leaves the trunk flatter and turns up; a drooping one leaves high and falls.
    const flat = norm([span[0], 0, span[2]]);
    const c = add(add(o, mul(flat, L * 0.42)), [0, span[1] * (0.5 - sp.up * 2.2) , 0]);
    const nseg = 7, pts = path(o, c, target, nseg, sp.wobble);
    tube(pts, r, Math.max(0.006, r * 0.22), 8, 1, phase, 0, 0.7, R(), [I0]);
    tube(pts.filter((_, i) => i % 2 === 1 || i === 0 || i === nseg), r, Math.max(0.006, r * 0.22), 5, 1, phase, 0, 0.7, R(), [I1]);
    tube([pts[0], pts[3], pts[nseg]], r, Math.max(0.006, r * 0.22), 3, 1, phase, 0, 0.7, 0.5, [I2, I3]);
    tube([pts[0], pts[nseg]], r, Math.max(0.006, r * 0.22), 3, 1, phase, 0, 0.7, 0.5, [I4]);
    const n = Math.max(3, Math.round(sp.n2 * detail * clamp(L / (crownR * 0.9), 0.5, 1.4))), off = R() * 6.28;
    for (let j = 0; j < n; j++) {
      const t = 0.22 + 0.78 * (j + 0.6) / n, T = tangentAt(pts, Math.round(t * nseg)), [u, v] = perp(T);
      const phi = sp.opposite ? off + Math.floor(j / 2) * Math.PI / 2 + (j % 2) * Math.PI : off + j * GOLDEN;
      const side = norm(add(mul(u, Math.cos(phi)), mul(v, Math.sin(phi) * (1 - sp.planar * 0.8))));
      const ang = (50 + 20 * R()) * Math.PI / 180;
      const d = norm(add(mul(T, Math.cos(ang)), mul(side, Math.sin(ang))));
      const rr = r + (Math.max(0.006, r * 0.22) - r) * Math.pow(t, 0.75);
      branch2(at(pts, t), d, L * (0.62 - 0.36 * t) * (0.75 + 0.5 * R()), Math.min(rr * 0.6, 0.012 + rr * 0.45), phase, 0.7 * t, br);
    }
    branch2(target, tangentAt(pts, nseg), L * 0.22, Math.max(0.006, r * 0.22), phase, 0.7, br);
  }
  // ---- trunk ----
  const rBase = sp.trunk * H * (1 + 0.5 * open);
  const top = sp.excurrent ? H * 0.985 : clamp((sp.fork ?? 0.5) * (1 - 0.4 * open), 0.12, 0.9) * H;
  const tp = path([0, 0, 0], [(R() - 0.5) * 0.03 * H, top * 0.5, (R() - 0.5) * 0.03 * H], [(R() - 0.5) * 0.04 * H, top, (R() - 0.5) * 0.04 * H], sp.excurrent ? 14 : 9, sp.wobble * 0.12);
  const rTop = sp.excurrent ? 0.012 : rBase * 0.62;
  tube(tp, rBase, rTop, 16, 0, 0, 0, 0, R(), [I0], 0.55);
  tube(tp.filter((_, i) => i % 2 === 0 || i === tp.length - 1), rBase, rTop, 8, 0, 0, 0, 0, R(), [I1], 0.55);
  tube(tp.filter((_, i) => i % 3 === 0 || i === tp.length - 1), rBase, rTop, 5, 0, 0, 0, 0, 0.5, [I2, I3, I4], 0.55);
  const trunkR = (y) => rBase + (rTop - rBase) * Math.pow(clamp(y / top, 0, 1), 0.9);
  const n1 = Math.round(sp.n1 * detail * (sp.whorl ?? 1)), az0 = R() * 6.28;
  for (let k = 0; k < n1; k++) {
    const whorl = sp.whorl ? Math.floor(k / sp.whorl) : k, nodes = sp.whorl ? sp.n1 : n1;
    // Height in the crown: evenly spaced nodes with jitter; decurrent crowns put more limbs high (the dome).
    let h = (whorl + 0.5 + (sp.whorl ? 0 : (R() - 0.5) * 0.7)) / nodes;
    if (!sp.excurrent) h = Math.pow(h, 0.8);
    const az = sp.whorl ? az0 + whorl * 0.9 + (k % sp.whorl) / sp.whorl * 6.283 + (R() - 0.5) * 0.4 : az0 + k * GOLDEN + (R() - 0.5) * 0.5;
    const yT = base + h * (H - base) * (sp.excurrent ? 0.97 : 1);
    // A lumpy crown: limbs end at different depths under the envelope (more spread with clumping).
    const rad = env(yT, az) * (0.82 - 0.12 * clump + (0.28 + 0.24 * clump) * R()) * (sp.whorl ? 0.7 + 0.3 * ((whorl * 7 + 3) % 5) / 4 : 1);
    const ang = (sp.angle[0] + (sp.angle[1] - sp.angle[0]) * h) * Math.PI / 180;
    let yO = yT - rad / Math.tan(ang);
    yO = sp.excurrent ? clamp(yO, base * 0.9, top * 0.995) : clamp(yO, Math.min(base * 0.85, top * 0.7), top) ;
    if (!sp.excurrent && h > 0.45) yO = top * (0.86 + 0.14 * R());   // scaffold limbs leave from the fork
    const o = at(tp, yO / top), target = [Math.cos(az) * rad + o[0] * 0.5, yT, Math.sin(az) * rad + o[2] * 0.5];
    const L = len(sub(target, o));
    const r = Math.min(trunkR(yO) * (sp.excurrent ? 0.42 : 0.62), 0.01 + L * (sp.excurrent ? 0.011 : 0.017));
    if (L > 0.3) branch1(o, target, r, k);
  }
  if (sp.excurrent) twig(tp[tp.length - 1], UP, sL * 0.5, 0.01, 0, 0, false, R());

  // ---- the crown's leaf-area density and each vertex's sky occlusion ----
  let ext = 0.5; for (let k = 0; k < nv; k++) ext = Math.max(ext, Math.abs(f32[k * 8]), Math.abs(f32[k * 8 + 2]));
  let topY = 0; for (let k = 0; k < nv; k++) topY = Math.max(topY, f32[k * 8 + 1]);
  ext *= 1.02; topY *= 1.02;
  const G = DENSITY_GRID, lad = new Float32Array(G * G * G), cell = [2 * ext / G, topY / G, 2 * ext / G], vol = cell[0] * cell[1] * cell[2];
  const gi = (p) => [(p[0] + ext) / cell[0] - 0.5, p[1] / cell[1] - 0.5, (p[2] + ext) / cell[2] - 0.5];
  for (const s of sprays) {
    // Trilinear splat of the spray's leaf area.
    const g = gi(s), x0 = Math.floor(g[0]), y0 = Math.floor(g[1]), z0 = Math.floor(g[2]);
    for (let dz = 0; dz < 2; dz++) for (let dy = 0; dy < 2; dy++) for (let dx = 0; dx < 2; dx++) {
      const x = x0 + dx, y = y0 + dy, z = z0 + dz; if (x < 0 || y < 0 || z < 0 || x >= G || y >= G || z >= G) continue;
      lad[(z * G + y) * G + x] += s[3] * (dx ? g[0] - x0 : 1 - g[0] + x0) * (dy ? g[1] - y0 : 1 - g[1] + y0) * (dz ? g[2] - z0 : 1 - g[2] + z0) / vol;
    }
  }
  const ladAt = (p) => { const g = gi(p), x = Math.round(g[0]), y = Math.round(g[1]), z = Math.round(g[2]); return x < 0 || y < 0 || z < 0 || x >= G || y >= G || z >= G ? 0 : lad[(z * G + y) * G + x]; };
  const DIRS = [[0, 1, 0], [0.64, 0.77, 0], [-0.64, 0.77, 0], [0, 0.77, 0.64], [0, 0.77, -0.64], [0.6, 0.5, 0.6], [-0.6, 0.5, 0.6], [0.6, 0.5, -0.6], [-0.6, 0.5, -0.6]];
  const step = Math.min(cell[0], cell[1]) * 0.9;
  const skyAt = (p) => {
    let s = 0;
    for (const d of DIRS) { let tau = 0; for (let k = 1; k <= 14; k++) { const q = [p[0] + d[0] * step * k, p[1] + d[1] * step * k, p[2] + d[2] * step * k]; if (q[1] > topY) break; tau += ladAt(q) * step * 0.5; } s += Math.exp(-tau); }
    return s / DIRS.length;
  };
  // Occlusion varies slowly: evaluate on the grid's cells once, look up per vertex.
  const sky = new Float32Array(G * G * G).fill(-1);
  for (let k = 0; k < nv; k++) {
    const p = [f32[k * 8], f32[k * 8 + 1], f32[k * 8 + 2]], g = gi(p), x = clamp(Math.round(g[0]), 0, G - 1), y = clamp(Math.round(g[1]), 0, G - 1), z = clamp(Math.round(g[2]), 0, G - 1), c = (z * G + y) * G + x;
    if (sky[c] < 0) sky[c] = skyAt([(x + 0.5) * cell[0] - ext, (y + 0.5) * cell[1], (z + 0.5) * cell[2] - ext]);
    i8[k * VERTEX_BYTES + 15] = Math.round(clamp(sky[c], 0, 1) * 127);
  }
  // ---- L2: every card; L3 and L4: the kept cards, enlarged about their middles, flat ----
  // (Made after the extents, the density and the occlusion: an enlarged card changes none of them.)
  const count0 = nv, pick = rng(seed * 104729 + 7), simplified = [I2, I3, I4].map((I, l) => {
    const all = LODS[l].keep === 1, keep = all ? 1 : LODS[l].keep * Math.max(1, Math.round(cardAt.length / CARDS)), first = nv, s = all ? FLAT : keep ** ((sp.tuft ? 0.74 : AREA) / 2);
    for (let c = 0; c < cardAt.length; c += keep) {
      const src = cardAt[c + Math.min(cardAt.length - 1 - c, Math.floor(pick() * keep))], from = [src, src + 1, src + 4, src + 5], at0 = nv;
      const mid = [0, 1, 2].map((a) => from.reduce((t, v) => t + f32[v * 8 + a], 0) / 4);
      for (const v of from) {
        if (nv === cap) grow();
        u8.copyWithin(nv * VERTEX_BYTES, v * VERTEX_BYTES, (v + 1) * VERTEX_BYTES);
        for (let a = 0; a < 3; a++) f32[nv * 8 + a] = mid[a] + (f32[v * 8 + a] - mid[a]) * s;
        nv++;
      }
      I.push(at0, at0 + 1, at0 + 2, at0 + 1, at0 + 3, at0 + 2);
    }
    return (nv - first) / 4;
  });
  const density = new Uint8Array(G * G * G);
  for (let k = 0; k < density.length; k++) density[k] = Math.round(clamp(lad[k] / LAD_MAX, 0, 1) * 255);
  let leafArea = 0; for (const s of sprays) leafArea += s[3];
  // The crown as measured from the foliage (what an instance's lidar radius is matched to).
  let rr = 0, lo = topY; for (const s of sprays) { rr = Math.max(rr, Math.hypot(s[0], s[2])); lo = Math.min(lo, s[1]); }
  return { vertices: buf.slice(0, nv * VERTEX_BYTES), count: nv, count0, indices0: new Uint32Array(I0), indices1: new Uint32Array(I1), indices2: new Uint32Array(I2), indices3: new Uint32Array(I3), indices4: new Uint32Array(I4), simplified, density, grid: G,
    H: topY / 1.02, extent: ext, top: topY, crownRadius: rr + sL * 0.3, crownBase: Math.max(0, lo - sL * 0.3), trunkRadius: rBase, stems, cards, leafArea, species: sp.id };
}

/**
 * How far a grown tree reaches in the plane of each of the impostor's views x views directions (impostor.js hemi, frameBasis):
 * 8 numbers a view, the largest distance (m) from the crown's middle along 0, 45 .. 315 degrees from the view's right.
 * The impostor's draw cuts its polygon to them (Persson 2009, "Triangulation" / "Particle trimmer", humus.name: an
 * eight-sided cut of a sprite against the empty corners of its square).
 */
export function supports(mesh, views) {
  const V = views, f = new Float32Array(mesh.vertices), n = mesh.count0, cy = mesh.top / 2, out = new Float32Array(V * V * 8), D = new Float64Array(12);
  for (let j = 0; j < V; j++) for (let i = 0; i < V; i++) {
    const px = i / (V - 1) * 2 - 1, py = j / (V - 1) * 2 - 1, d = norm([(px + py) / 2, 1 - Math.abs((px + py) / 2) - Math.abs((px - py) / 2), (px - py) / 2]);
    const r = Math.abs(d[1]) < 0.999 ? norm(cross(UP, d)) : [1, 0, 0], u = cross(d, r), q = Math.SQRT1_2, o = (j * V + i) * 8;
    for (let a = 0; a < 3; a++) { D[a] = r[a]; D[3 + a] = (r[a] + u[a]) * q; D[6 + a] = u[a]; D[9 + a] = (u[a] - r[a]) * q; }
    for (let k = 0; k < 4; k++) {
      const x = D[k * 3], y = D[k * 3 + 1], z = D[k * 3 + 2];
      let lo = 0, hi = 0;
      for (let v = 0; v < n * 8; v += 8) { const t = f[v] * x + (f[v + 1] - cy) * y + f[v + 2] * z; if (t > hi) hi = t; else if (t < lo) lo = t; }
      out[o + k] = hi; out[o + k + 4] = -lo;
    }
  }
  return out;
}
