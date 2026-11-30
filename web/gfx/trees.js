// Tree forms for the forest of southern New York, generated in code (no downloaded models or textures). Pure
// functions only (no WebGL): tested in node by test/things.test.mjs.
//
// Method: the stem recursion of Weber and Penn (1995), "Creation and rendering of realistic trees", SIGGRAPH '95:
// a trunk, then limbs (level 1) placed along it by phyllotaxis (successive limbs turned about the parent by about
// 140 degrees, the "rotate" parameter), each limb's length from the trunk's "shape ratio" (conical, spherical,
// hemispherical, flame, tapered cylindrical: W&P Table 1) at its height, its "down angle" from the parent, curving
// upwards along its length (W&P "curve" and "attraction up"); branches (level 2) along the limbs with lengths W&P's
// rule gives (child = factor x (parent - 0.6 offset)); stems are tapered tubes. The finest level, twigs with their
// buds, leaves or needles, is drawn as textured cards (W&P draw leaves as such quads too), whose textures are painted
// here as well (`cardAtlas`).
//
// Species and their parameters are ILLUSTRATIVE: forms recognisable as the region's common trees, with proportions
// CHOSEN from field-guide descriptions (e.g. Little 1980, "National Audubon Society Field Guide to North American
// Trees, Eastern Region"; Sibley 2009, "The Sibley Guide to Trees"), not measured. What is measured is each tree's
// position, height and crown width (3DEP lidar, bake/lidar.py), and whether it is evergreen (leaf-off returns).
// Which of the forms a measured tree gets (`assignForm`) is DERIVED: evergreen or not from the lidar (and NLCD's
// evergreen class where the lidar is borderline), then the form whose crown proportions are nearest the measured
// height and crown radius, with a seeded choice among close ones in the mix CHOSEN after the USDA Forest Service
// FIA's oak-hickory and northern-hardwood types for the county (oaks most common, then maples, tulip poplar, beech
// and birch; white pine, hemlock and planted spruce among the evergreens).
//
// Far trees are octahedral impostors of these same meshes (Brucks 2018, "Octahedral Impostors", Ryan Brucks's
// UE4 implementation notes; the hemi-octahedral map of directions follows Engelhardt and Dachsbacher 2008,
// "Octahedron environment maps", and Cigolle et al. 2014, "A survey of efficient representations for independent unit
// vectors"): `hemiOctEncode` / `hemiOctDecode` and `frameBlend` here, the GPU bake and drawing in gfx/forest.js.

/** Seeded generator (mulberry32): the same forms every run. */
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Weber and Penn's shape ratio (their Table 1): the relative length of a limb at relative position r from the top (0) to the crown's base (1). */
export function shapeRatio(shape, r) {
  switch (shape) {
    case "conical": return 0.2 + 0.8 * r;
    case "spherical": return 0.2 + 0.8 * Math.sin(Math.PI * r);
    case "hemispherical": return 0.2 + 0.8 * Math.sin(0.5 * Math.PI * r);
    case "cylindrical": return 1.0;
    case "tapered": return 0.5 + 0.5 * r;
    case "flame": return r <= 0.7 ? r / 0.7 : (1 - r) / 0.3;
    case "inverse": return 1 - 0.8 * r;
    case "tendflame": return r <= 0.7 ? 0.5 + 0.5 * r / 0.7 : 0.5 + 0.5 * (1 - r) / 0.3;
    default: throw new Error("no shape " + shape);
  }
}

// Card texture regions (cardAtlas): u offsets of four 128 x 128 squares in a 512 x 128 texture.
export const CARD = { twig: 0, leaf: 1, frond: 2, tuft: 3 };

const D = Math.PI / 180;
/**
 * The forms. Lengths are fractions of the tree's height (the generator normalises to height 1 afterwards). Colours are
 * linear visible albedos, CHOSEN inside Oke (1987) Table 1.1's ranges (deciduous forest 0.15-0.20 in leaf; bark and
 * bare branches darker; conifers 0.05-0.15). ILLUSTRATIVE forms, see the header.
 */
export const SPECIES = [
  { id: "oak", label: "oak (red and white oak)", evergreen: false, weight: 0.24,
    trunk: { radius: 0.026, taper: 0.75, curve: 10, sides: 7, segs: 6, crownBase: 0.45, leader: 0.78 },
    limbs: { count: 8, down: [50, 18], rotate: 140, length: 0.36, shape: "hemispherical", curve: 30, sides: 5, segs: 5, radius: 0.58, wiggle: 18 },
    branches: { per: 6, down: [48, 16], length: 0.55, sides: 3, segs: 3, curve: 20, wiggle: 25 },
    cards: { per: 4, size: 0.22, kind: "twig" },
    bark: [0.085, 0.075, 0.066], leaf: [0.075, 0.105, 0.040], autumn: [0.20, 0.10, 0.035], marcescent: 0.14, cardLuminance: 0.9 },
  { id: "oak2", label: "oak, open-grown (spreading)", evergreen: false, weight: 0.14,
    trunk: { radius: 0.030, taper: 0.75, curve: 14, sides: 7, segs: 6, crownBase: 0.30, leader: 0.62 },
    limbs: { count: 8, down: [62, 15], rotate: 137, length: 0.48, shape: "spherical", curve: 34, sides: 5, segs: 5, radius: 0.60, wiggle: 22 },
    branches: { per: 6, down: [50, 18], length: 0.55, sides: 3, segs: 3, curve: 22, wiggle: 28 },
    cards: { per: 4, size: 0.24, kind: "twig" },
    bark: [0.080, 0.071, 0.063], leaf: [0.070, 0.100, 0.040], autumn: [0.19, 0.095, 0.035], marcescent: 0.12, cardLuminance: 0.9 },
  { id: "maple", label: "maple (red and sugar maple)", evergreen: false, weight: 0.24,
    trunk: { radius: 0.024, taper: 0.8, curve: 6, sides: 7, segs: 6, crownBase: 0.40, leader: 0.88 },
    limbs: { count: 9, down: [36, 12], rotate: 140, length: 0.32, shape: "tendflame", curve: 22, sides: 5, segs: 5, radius: 0.55, wiggle: 10 },
    branches: { per: 6, down: [38, 12], length: 0.55, sides: 3, segs: 3, curve: 18, wiggle: 14 },
    cards: { per: 4, size: 0.20, kind: "twig" },
    bark: [0.105, 0.098, 0.090], leaf: [0.070, 0.110, 0.042], autumn: [0.30, 0.09, 0.03], marcescent: 0.0, cardLuminance: 1.0 },
  { id: "tulip", label: "tulip poplar", evergreen: false, weight: 0.16,
    trunk: { radius: 0.022, taper: 0.8, curve: 3, sides: 7, segs: 7, crownBase: 0.55, leader: 0.97 },
    limbs: { count: 9, down: [48, 12], rotate: 140, length: 0.26, shape: "tendflame", curve: 26, sides: 4, segs: 4, radius: 0.45, wiggle: 8 },
    branches: { per: 5, down: [40, 12], length: 0.55, sides: 3, segs: 3, curve: 16, wiggle: 12 },
    cards: { per: 4, size: 0.17, kind: "twig" },
    bark: [0.110, 0.104, 0.092], leaf: [0.080, 0.120, 0.045], autumn: [0.26, 0.20, 0.05], marcescent: 0.0, cardLuminance: 1.0 },
  { id: "beech", label: "American beech and birch", evergreen: false, weight: 0.22,
    trunk: { radius: 0.024, taper: 0.8, curve: 7, sides: 6, segs: 6, crownBase: 0.30, leader: 0.82 },
    limbs: { count: 8, down: [55, 15], rotate: 140, length: 0.34, shape: "spherical", curve: 18, sides: 4, segs: 4, radius: 0.5, wiggle: 12 },
    branches: { per: 6, down: [52, 15], length: 0.55, sides: 3, segs: 3, curve: 10, wiggle: 16 },
    cards: { per: 4, size: 0.20, kind: "twig" },
    bark: [0.15, 0.148, 0.14], leaf: [0.075, 0.110, 0.045], autumn: [0.30, 0.21, 0.09], marcescent: 0.15, cardLuminance: 1.1 },
  { id: "pine", label: "eastern white pine", evergreen: true, weight: 0.40,
    trunk: { radius: 0.022, taper: 0.85, curve: 5, sides: 6, segs: 7, crownBase: 0.30, leader: 1.0 },
    limbs: { count: 26, whorl: 5, down: [84, 12], rotate: 72, length: 0.30, shape: "tendflame", curve: 22, sides: 3, segs: 3, radius: 0.30, wiggle: 14 },
    branches: { per: 3, down: [55, 15], length: 0.45, sides: 3, segs: 2, curve: 12, wiggle: 18 },
    cards: { per: 2, size: 0.16, kind: "tuft" },
    bark: [0.075, 0.065, 0.058], leaf: [0.030, 0.052, 0.030], autumn: [0.030, 0.052, 0.030], marcescent: 0, cardLuminance: 1.0 },
  { id: "hemlock", label: "eastern hemlock", evergreen: true, weight: 0.35,
    trunk: { radius: 0.020, taper: 0.9, curve: 4, sides: 6, segs: 7, crownBase: 0.10, leader: 1.0 },
    limbs: { count: 34, down: [98, 10], rotate: 137.5, length: 0.32, shape: "conical", curve: -14, sides: 3, segs: 3, radius: 0.22, wiggle: 8 },
    branches: { per: 2, down: [50, 12], length: 0.5, sides: 3, segs: 2, curve: -10, wiggle: 10 },
    cards: { per: 3, size: 0.17, kind: "frond" },
    bark: [0.080, 0.062, 0.052], leaf: [0.026, 0.045, 0.028], autumn: [0.026, 0.045, 0.028], marcescent: 0, cardLuminance: 1.0 },
  { id: "spruce", label: "Norway and white spruce (planted)", evergreen: true, weight: 0.25,
    trunk: { radius: 0.018, taper: 0.9, curve: 2, sides: 6, segs: 7, crownBase: 0.06, leader: 1.0 },
    limbs: { count: 36, down: [104, 8], rotate: 137.5, length: 0.25, shape: "conical", curve: -10, sides: 3, segs: 3, radius: 0.2, wiggle: 6 },
    branches: { per: 2, down: [45, 10], length: 0.5, sides: 3, segs: 2, curve: -6, wiggle: 8 },
    cards: { per: 3, size: 0.14, kind: "frond" },
    bark: [0.085, 0.070, 0.060], leaf: [0.022, 0.040, 0.030], autumn: [0.022, 0.040, 0.030], marcescent: 0, cardLuminance: 0.9 },
];

// ---- Small vector helpers ------------------------------------------------------------------------------
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mul = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a) => { const k = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / k, a[1] / k, a[2] / k]; };
/** Rotate v about unit axis k by angle a (Rodrigues). */
const rot = (v, k, a) => { const c = Math.cos(a), s = Math.sin(a); return add(add(mul(v, c), mul(cross(k, v), s)), mul(k, dot(k, v) * (1 - c))); };
const perp = (d) => unit(Math.abs(d[1]) < 0.9 ? cross(d, [0, 1, 0]) : cross(d, [1, 0, 0]));

/**
 * Generate one form. Returns { positions, normals, attrs, indices, height: 1, radius, crownBase, crownCentre, counts }:
 * per vertex position and normal (float x 3), attrs (float x 4: kind 0 bark / 1 card, card u, card v, sway weight)
 * and `extra` (float x 2: card region, the card's own random number); indices Uint16. Height normalised to 1.
 */
export function generateTree(species, seed = 1) {
  const R = rng(seed * 7919 + 17);
  const pos = [], nrm = [], att = [], ext = [], idx = [];
  const vert = (p, n, kind, u, v, sway, region = 0, h = 0) => { pos.push(...p); nrm.push(...n); att.push(kind, u, v, sway); ext.push(region, h); return pos.length / 3 - 1; };
  const counts = { stems: 0, cards: 0 };

  // A stem: points along a curving line, with radii. Returns { pts, dirs, radii, length }.
  function grow(start, dir, length, radius, taper, segs, curve, wiggle, upward) {
    const pts = [start], dirs = [dir], radii = [radius];
    let d = dir, p = start;
    const side = perp(d);
    for (let k = 1; k <= segs; k++) {
      // Curve in the stem's own plane (towards up when `upward`), plus a random wiggle about the stem.
      const axis = upward ? unit(cross(d, [0, 1, 0])) : side;
      const ax = Math.hypot(...axis) > 0.1 ? axis : side;
      d = unit(rot(d, ax, -curve * D / segs));
      d = unit(rot(d, perp(d), (R() - 0.5) * 2 * wiggle * D / segs));
      p = add(p, mul(d, length / segs));
      pts.push(p); dirs.push(d); radii.push(radius * Math.max(0.12, 1 - taper * k / segs));
    }
    return { pts, dirs, radii, length };
  }
  // A tube along a stem, `sides` around, normals radial. Sway grows with height and level.
  function tube(stem, sides, sway0, sway1) {
    counts.stems++;
    const first = pos.length / 3;
    let a = perp(stem.dirs[0]);
    for (let k = 0; k < stem.pts.length; k++) {
      const d = stem.dirs[k];
      a = unit(sub(a, mul(d, dot(a, d))));          // parallel transport of the ring's frame
      const b = cross(d, a);
      const sway = sway0 + (sway1 - sway0) * k / (stem.pts.length - 1);
      for (let s = 0; s < sides; s++) {
        const t = 2 * Math.PI * s / sides, n = add(mul(a, Math.cos(t)), mul(b, Math.sin(t)));
        vert(add(stem.pts[k], mul(n, stem.radii[k])), n, 0, s / sides, k / (stem.pts.length - 1), sway);
      }
    }
    for (let k = 0; k + 1 < stem.pts.length; k++) for (let s = 0; s < sides; s++) {
      const a0 = first + k * sides + s, a1 = first + k * sides + (s + 1) % sides, b0 = a0 + sides, b1 = a1 + sides;
      idx.push(a0, b0, a1, a1, b0, b1);
    }
    // Cap the tip so it is closed from below as seen in a shadow map (one fan).
    const tip = vert(stem.pts.at(-1), stem.dirs.at(-1), 0, 0, 1, sway1);
    const last = first + (stem.pts.length - 1) * sides;
    for (let s = 0; s < sides; s++) idx.push(last + s, last + (s + 1) % sides, tip);
  }
  // Point and direction at fraction t along a stem.
  const along = (stem, t) => {
    const x = t * (stem.pts.length - 1), k = Math.min(stem.pts.length - 2, Math.floor(x)), f = x - k;
    return { p: add(mul(stem.pts[k], 1 - f), mul(stem.pts[k + 1], f)), d: unit(add(mul(stem.dirs[k], 1 - f), mul(stem.dirs[k + 1], f))), r: stem.radii[k] * (1 - f) + stem.radii[k + 1] * f };
  };
  // A card: a quad centred at c, long axis u, across v (both unit), size s; double-sided by the shader.
  function card(c, u, v, s, region, sway, aspect = 1) {
    counts.cards++;
    const n = unit(cross(u, v)), h = R();
    const hu = mul(u, s * 0.5), hv = mul(v, s * 0.5 * aspect);
    // The card's base sits on the branch: shift it half a size along u.
    const c0 = add(c, hu);
    const k0 = vert(sub(sub(c0, hu), hv), n, 1, 0, 0, sway, region, h), k1 = vert(add(sub(c0, hu), hv), n, 1, 1, 0, sway, region, h);
    const k2 = vert(add(add(c0, hu), hv), n, 1, 1, 1, sway, region, h), k3 = vert(sub(add(c0, hu), hv), n, 1, 0, 1, sway, region, h);
    idx.push(k0, k1, k2, k0, k2, k3);
  }

  const T = species.trunk, Lm = species.limbs, B = species.branches, C = species.cards;
  const region = CARD[C.kind];
  // Trunk: from the ground up to its leader height, leaning slightly.
  const lean = unit([(R() - 0.5) * 0.08, 1, (R() - 0.5) * 0.08]);
  const trunk = grow([0, 0, 0], lean, T.leader, T.radius, T.taper, T.segs, 0, T.curve, false);
  tube(trunk, T.sides, 0, 0.15);
  // Limbs along the trunk from the crown's base up, by phyllotaxis (or in whorls for pines).
  let phase = R() * 360;
  const limbs = [];
  for (let i = 0; i < Lm.count; i++) {
    const whorl = Lm.whorl ?? 1;
    const level = Math.floor(i / whorl) / Math.ceil(Lm.count / whorl);
    const t = Math.min(0.97, T.crownBase / T.leader + (1 - T.crownBase / T.leader) * (level + (whorl > 1 ? 0 : R() * 0.5 / Lm.count)));
    const at = along(trunk, t);
    const y = at.p[1];
    const r = (1 - y) / (1 - T.crownBase);          // W&P's ratio: 0 at the top, 1 at the crown's base
    const len = Lm.length * shapeRatio(Lm.shape, Math.min(1, Math.max(0, r))) * (0.8 + 0.4 * R());
    phase += whorl > 1 ? (i % whorl === 0 ? R() * 40 : 360 / whorl) : Lm.rotate + (R() - 0.5) * 30;
    const down = (Lm.down[0] + (R() - 0.5) * 2 * Lm.down[1]) * D;
    // Start from the trunk's direction, tilt by the down angle, turn about the trunk by the phase.
    let d = rot(at.d, perp(at.d), down);
    d = unit(rot(d, at.d, phase * D));
    const radius = Math.max(0.0025, at.r * Lm.radius * (0.6 + 0.6 * Math.sqrt(len / Lm.length)));
    const limb = grow(at.p, d, len, radius, 0.85, Lm.segs, Lm.curve, Lm.wiggle, true);
    tube(limb, Lm.sides, 0.15, 0.55);
    limbs.push(limb);
  }
  // The top of a decurrent crown: the leader's tip carries a few branches too (as limbs).
  // Branches along each limb, and cards along each branch.
  for (const limb of limbs) {
    const n = Math.max(1, Math.round(B.per * (0.6 + 0.6 * limb.length / Lm.length)));
    let ph = R() * 360;
    for (let j = 0; j < n; j++) {
      const t = 0.25 + 0.75 * (j + R() * 0.8) / n;
      const at = along(limb, t);
      const len = B.length * (limb.length - 0.6 * t * limb.length) * (0.75 + 0.5 * R());
      ph += 140 + (R() - 0.5) * 50;
      let d = rot(at.d, perp(at.d), (B.down[0] + (R() - 0.5) * 2 * B.down[1]) * D);
      d = unit(rot(d, at.d, ph * D));
      // Branches spread more sideways than up or down (a flattened spray, as most hardwood branching is).
      d = unit([d[0], d[1] * 0.6 + 0.12, d[2]]);
      const br = grow(at.p, d, len, Math.max(0.0015, at.r * 0.5), 0.9, B.segs, B.curve, B.wiggle, true);
      if (B.sides > 0) tube(br, B.sides, 0.55, 0.85);
      for (let c = 0; c < C.per; c++) {
        const q = along(br, 0.35 + 0.65 * (c + R() * 0.6) / C.per);
        const u = unit(rot(q.d, perp(q.d), (R() - 0.5) * 60 * D));
        let v = unit(cross(u, [R() - 0.5, R() - 0.5, R() - 0.5]));
        if (C.kind === "frond") v = unit(cross(u, [0, 1, 0]));       // flat sprays lie nearly level
        card(q.p, u, v, C.size * (0.75 + 0.5 * R()) * (C.kind === "frond" ? Math.max(0.6, len / (B.length * Lm.length * 0.5)) : 1), region, 0.9, C.kind === "frond" ? 0.7 : 1);
      }
    }
    // Conifer limbs carry a frond on the limb itself too, and a tuft at its tip.
    if (species.evergreen) {
      const tip = along(limb, 0.98);
      card(along(limb, 0.55).p, limb.dirs.at(-1), unit(cross(limb.dirs.at(-1), [0, 1, 0])), C.size * 1.3, region, 0.8, C.kind === "frond" ? 0.8 : 1);
      card(tip.p, tip.d, unit(cross(tip.d, [0.3, 1, 0.2])), C.size, region, 0.9);
    }
  }
  if (species.evergreen) {
    // The leader's tip: a small spire of needles.
    const top = trunk.pts.at(-1);
    card(sub(top, [0, C.size * 0.6, 0]), [0, 1, 0], [1, 0, 0], C.size * 1.1, region, 0.4, 0.5);
    card(sub(top, [0, C.size * 0.6, 0]), [0, 1, 0], [0, 0, 1], C.size * 1.1, region, 0.4, 0.5);
  }

  // Normalise: base at 0, the highest point at 1; the crown's horizontal radius from the cards and limb tips.
  let top = 0;
  for (let k = 1; k < pos.length; k += 3) top = Math.max(top, pos[k]);
  for (let k = 0; k < pos.length; k++) pos[k] /= top;
  const radial = [];
  let cbase = 1;
  for (let k = 0; k < pos.length; k += 3) if (att[(k / 3) * 4] === 1) { radial.push(Math.hypot(pos[k], pos[k + 2])); cbase = Math.min(cbase, pos[k + 1]); }
  radial.sort((a, b) => a - b);
  // The crown radius as the lidar measures it (the radius of a circle of the crown's area): about the 85th percentile of the foliage's reach.
  const radius = radial.length ? radial[Math.floor(radial.length * 0.85)] : 0.3;
  let cy = 0, cw = 0;
  for (let k = 0; k < pos.length; k += 3) if (att[(k / 3) * 4] === 1) { cy += pos[k + 1]; cw++; }
  return {
    positions: new Float32Array(pos), normals: new Float32Array(nrm), attrs: new Float32Array(att), extra: new Float32Array(ext),
    indices: new Uint16Array(idx), height: 1, radius, crownBase: cbase, crownCentre: cw ? cy / cw : 0.6, counts,
    vertices: pos.length / 3,
  };
}

/** All the forms, one mesh each (seeded by their place in SPECIES). */
export function forestForms() {
  return SPECIES.map((s, k) => ({ species: s, mesh: generateTree(s, k + 1) }));
}

/**
 * Which form a measured tree gets (see the header; DERIVED). height and radius in metres; evergreen from the lidar;
 * `nlcd` the land-cover class under it (42 evergreen forest, 43 mixed) or 0; `hash` uniform in [0, 1).
 * `forms` gives each form's crown radius per unit height. Returns an index into SPECIES.
 */
export function assignForm(height, radius, evergreen, nlcd, hash, forms) {
  // Borderline: the lidar's evergreen test is a threshold on leaf-off ground returns; in NLCD's evergreen forest a
  // tree it called broadleaf is still more likely a conifer (a hemlock stand passes some pulses), so 1 in 3 there.
  let ev = !!evergreen;
  if (!ev && nlcd === 42 && hash < 0.33) ev = true;
  const aspect = radius / Math.max(height, 1);
  let total = 0;
  const scores = forms.map((f, k) => {
    if (f.species.evergreen !== ev) return 0;
    // Closeness of crown proportions (log ratio), and size: small trees are beech/birch more often than tulip poplars.
    const d = Math.log(aspect / f.mesh.radius);
    let w = f.species.weight * Math.exp(-(d * d) / (2 * 0.35 * 0.35));
    if (f.species.id === "tulip" && height < 22) w *= 0.2;
    if (f.species.id === "beech" && height > 24) w *= 0.3;
    if (f.species.id === "pine" && height < 15) w *= 0.4;
    total += w;
    return w;
  });
  if (total <= 0) return forms.findIndex((f) => f.species.evergreen === ev);
  let x = ((hash * 7.31) % 1) * total;
  for (let k = 0; k < scores.length; k++) { x -= scores[k]; if (x <= 0 && scores[k] > 0) return k; }
  return scores.findLastIndex((s) => s > 0);
}

/**
 * The horizontal and vertical scale for a form to stand `height` m tall with a crown `radius` m wide: the height
 * exactly; the width as measured, but kept within 0.7 to 1.45 of the form's own proportions (beyond that the form is
 * stretched past what it is). Returns [xz scale, y scale].
 */
export function formScale(form, height, radius) {
  const want = radius / (form.mesh.radius * height);
  return [height * form.mesh.radius * Math.min(1.45, Math.max(0.7, want)) / form.mesh.radius, height];
}

// ---- Hemi-octahedral directions (upper hemisphere, y up) -----------------------------------------------------

/** Unit direction (y >= 0) to [u, v] in [0, 1]^2. Below the horizon is folded to it. */
export function hemiOctEncode(d) {
  const y = Math.max(d[1], 0), s = Math.abs(d[0]) + y + Math.abs(d[2]) || 1;
  const x = d[0] / s, z = d[2] / s;
  return [(x + z) * 0.5 + 0.5, (x - z) * 0.5 + 0.5];
}
/** [u, v] in [0, 1]^2 to a unit direction with y >= 0. */
export function hemiOctDecode(u, v) {
  const a = u * 2 - 1, b = v * 2 - 1;
  const x = (a + b) * 0.5, z = (a - b) * 0.5, y = 1 - Math.abs(x) - Math.abs(z);
  const k = Math.hypot(x, y, z);
  return [x / k, y / k, z / k];
}
/** The direction a frame (i, j) of a grid x grid atlas was rendered from (its centre). */
export const frameDirection = (i, j, grid) => hemiOctDecode((i + 0.5) / grid, (j + 0.5) / grid);
/**
 * The three frames to blend for direction d and their weights (barycentric in the grid's triangle), as Brucks (2018)
 * blends frames. Returns { frames: [[i, j] x 3], weights: [w x 3] }; weights sum to 1.
 */
export function frameBlend(d, grid) {
  const [u, v] = hemiOctEncode(d);
  const gx = Math.min(grid - 1.0001, Math.max(0, u * grid - 0.5)), gy = Math.min(grid - 1.0001, Math.max(0, v * grid - 0.5));
  const bx = Math.floor(gx), by = Math.floor(gy), fx = gx - bx, fy = gy - by;
  if (fx + fy < 1) return { frames: [[bx, by], [bx + 1, by], [bx, by + 1]], weights: [1 - fx - fy, fx, fy] };
  return { frames: [[bx + 1, by + 1], [bx, by + 1], [bx + 1, by]], weights: [fx + fy - 1, 1 - fx, 1 - fy] };
}

// ---- Card textures --------------------------------------------------------------------------------------------

/**
 * The cards' texture: four 128 x 128 squares side by side (CARD): a twig spray with buds, a leaf cluster, a flat
 * conifer spray (hemlock, spruce) and a pine tuft. RGBA8: rgb a luminance factor around 1 (x 0.5), alpha the coverage
 * (strokes antialiased by their distance, 4 x 4 supersampled where thin). ILLUSTRATIVE patterns, painted in code.
 */
export function cardAtlas(size = 128) {
  const W = size * 4, H = size, cov = new Float32Array(W * H), lum = new Float32Array(W * H).fill(1);
  const R = rng(4242);
  // A stroke from (x0, y0) to (x1, y1) of width w (pixels), coverage by distance, luminance l, in square q.
  const stroke = (q, x0, y0, x1, y1, w, l) => {
    const ox = q * size;
    const minx = Math.max(0, Math.floor(Math.min(x0, x1) - w - 1)), maxx = Math.min(size - 1, Math.ceil(Math.max(x0, x1) + w + 1));
    const miny = Math.max(0, Math.floor(Math.min(y0, y1) - w - 1)), maxy = Math.min(H - 1, Math.ceil(Math.max(y0, y1) + w + 1));
    const dx = x1 - x0, dy = y1 - y0, L2 = dx * dx + dy * dy || 1e-9;
    for (let y = miny; y <= maxy; y++) for (let x = minx; x <= maxx; x++) {
      const px = x + 0.5, py = y + 0.5;
      const t = Math.max(0, Math.min(1, ((px - x0) * dx + (py - y0) * dy) / L2));
      const d = Math.hypot(px - (x0 + dx * t), py - (y0 + dy * t));
      const c = Math.max(0, Math.min(1, w * 0.5 - d + 0.5));
      if (c <= 0) continue;
      const k = y * W + ox + x;
      if (c > cov[k]) { lum[k] = l; }
      cov[k] = 1 - (1 - cov[k]) * (1 - c);
    }
  };
  const ellipse = (q, cx, cy, rx, ry, ang, l) => {
    const ox = q * size, c = Math.cos(ang), s = Math.sin(ang), r = Math.max(rx, ry) + 1;
    for (let y = Math.max(0, Math.floor(cy - r)); y <= Math.min(H - 1, Math.ceil(cy + r)); y++)
      for (let x = Math.max(0, Math.floor(cx - r)); x <= Math.min(size - 1, Math.ceil(cx + r)); x++) {
        const px = x + 0.5 - cx, py = y + 0.5 - cy, u = (px * c + py * s) / rx, v = (-px * s + py * c) / ry;
        const e = 1 - Math.sqrt(u * u + v * v);
        const cc = Math.max(0, Math.min(1, e * Math.min(rx, ry) + 0.5));
        if (cc <= 0) continue;
        const k = y * W + ox + x;
        lum[k] = l * (0.85 + 0.3 * Math.max(0, u)); cov[k] = Math.max(cov[k], cc);
      }
  };
  // Twig spray: a twig from the bottom centre, forking three times, with buds at the tips (sympodial forks).
  const twig = (x, y, ang, len, w, depth) => {
    const x1 = x + Math.sin(ang) * len, y1 = y - Math.cos(ang) * len;
    stroke(0, x, y, x1, y1, w, 0.8 + 0.4 * R());
    if (depth === 0) { ellipse(0, x1, y1, 1.1, 1.6, ang, 1.3); return; }
    const n = depth > 2 ? 2 : 2 + (R() < 0.4 ? 1 : 0);
    for (let k = 0; k < n; k++) twig(x1, y1, ang + (k - (n - 1) / 2) * (0.55 + 0.3 * R()) + (R() - 0.5) * 0.3, len * (0.62 + 0.15 * R()), Math.max(0.7, w * 0.68), depth - 1);
  };
  twig(size * 0.5, size - 2, 0, size * 0.26, 3.2, 5);
  twig(size * 0.5, size * 0.72, -0.75, size * 0.2, 2.0, 4);
  twig(size * 0.5, size * 0.62, 0.8, size * 0.19, 2.0, 4);
  twig(size * 0.5, size * 0.85, -1.2, size * 0.15, 1.6, 4);
  twig(size * 0.5, size * 0.8, 1.25, size * 0.15, 1.6, 4);
  // Leaf cluster: a forked twig with about 140 small leaves (each 2 to 3 % of the card, 10 to 15 cm on a 5 m card) along
  // its shoots, each an ellipse with its own shade.
  const leafShoot = (x, y, ang, len, w, depth) => {
    const x1 = x + Math.sin(ang) * len, y1 = y - Math.cos(ang) * len;
    stroke(1, x, y, x1, y1, w, 0.75);
    const n = Math.round(len / 3.2);
    for (let k = 0; k < n; k++) {
      const t = (k + 0.5) / n, px = x + (x1 - x) * t, py = y + (y1 - y) * t, side = k % 2 ? 1 : -1;
      const a = ang + side * (0.7 + 0.5 * R());
      ellipse(1, px + Math.sin(a) * 3.2, py - Math.cos(a) * 3.2, size * (0.012 + 0.006 * R()), size * (0.022 + 0.01 * R()), a, 0.65 + 0.7 * R());
    }
    if (depth > 0) for (const s2 of [-1, 1]) leafShoot(x1, y1, ang + s2 * (0.5 + 0.3 * R()), len * 0.7, Math.max(0.8, w * 0.7), depth - 1);
  };
  leafShoot(size * 0.5, size - 2, 0, size * 0.3, 2.2, 3);
  // Flat conifer spray: a rachis up the middle with side shoots, each densely needled (hemlock, spruce).
  const needles = (x0, y0, ang, len, nlen, every) => {
    const n = Math.floor(len / every);
    for (let k = 0; k < n; k++) {
      const t = (k + 0.5) / n, x = x0 + Math.sin(ang) * len * t, y = y0 - Math.cos(ang) * len * t, l = nlen * (1 - 0.5 * t);
      for (const side of [-1, 1]) stroke(2, x, y, x + Math.sin(ang + side * 1.25) * l, y - Math.cos(ang + side * 1.25) * l, 1.4, 0.75 + 0.5 * R());
    }
    stroke(2, x0, y0, x0 + Math.sin(ang) * len, y0 - Math.cos(ang) * len, 1.6, 0.7);
  };
  needles(size * 0.5, size - 2, 0, size * 0.92, size * 0.09, 2.2);
  for (let k = 0; k < 7; k++) {
    const y = size * (0.85 - k * 0.1), len = size * (0.36 - k * 0.04);
    needles(size * 0.5, y, -1.0 - 0.1 * R(), len, size * 0.06, 2.4);
    needles(size * 0.5, y - size * 0.04, 1.0 + 0.1 * R(), len, size * 0.06, 2.4);
  }
  // Pine tuft: bundles of long needles fanning from a short shoot.
  stroke(3, size * 0.5, size - 2, size * 0.5, size * 0.55, 2.2, 0.7);
  for (let k = 0; k < 90; k++) {
    const a = (R() - 0.5) * 2.4, l = size * (0.25 + 0.2 * R()), y0 = size * (0.55 + 0.4 * R());
    stroke(3, size * 0.5, y0, size * 0.5 + Math.sin(a) * l, y0 - Math.cos(a) * l * 1.1, 1.0, 0.7 + 0.6 * R());
  }
  const out = new Uint8Array(W * H * 4);
  for (let k = 0; k < W * H; k++) {
    const l = Math.round(Math.min(2, lum[k]) * 127.5);
    out[4 * k] = out[4 * k + 1] = out[4 * k + 2] = l; out[4 * k + 3] = Math.round(cov[k] * 255);
  }
  return { width: W, height: H, data: out };
}
