// The forest: lidar-measured trees drawn as branch-structured meshes with leaf cards, into the G-buffer and the
// shadow cascades.
//
// Form: the Weber and Penn generator and species table of the shipping WebGL2 page (web/gfx/trees.js: generateTree,
// SPECIES, assignForm, cardAtlas), imported as they are. Each measured tree gets the species form nearest its measured
// proportions (assignForm), stands as tall as measured, and is as wide as measured within 0.7 to 1.45 of the form.
//
// Levels of detail, chosen PER TREE in the vertex shader from its distance to the eye (each tree has its own switch
// distance, +-15 %, so no chunk-shaped front moves through the forest), with the CPU only skipping cells that cannot
// hold a level:
//   L0  trunk, limbs, every leaf card                      near
//   L1  trunk, every leaf card                             mid
//   L2  one card in seven, 2.5 x the size (same leaf area) far
//   L3  the crown as a lumpy ellipsoid or cone             beyond (20 triangles, then 8)
// All four take colour, occlusion and normals from the same functions of the tree and of the position in its crown.
import { bogusTree } from "./veg/place.js";
import { shader } from "./gpu.js";
import { FRAME_WGSL } from "./shaders/common.js";
import { GBUF_WGSL } from "./terrain.js";
import { MAT } from "./lighting.js";
import { SPECIES, generateTree, assignForm, cardAtlas, CARD, rng } from "../../gfx/trees.js";

const Q = new URLSearchParams(globalThis.location?.search ?? "");
/** Switch distances (m): L0 | L1 | L2 | ellipsoid. `?treeR=a,b,c` overrides (look-dev). */
// Quality tier: ultra (default) removes nothing visible; `?q=high` is the 60 fps tier (measured in NOTES.md).
const HIGH = Q.get("q") === "high";
const RANGES = (Q.get("treeR") ?? (HIGH ? "170,420,1000" : "260,700,1500")).split(",").map(Number);
const SHADOW_CARD_FULL = 360;     // m from the eye: within it card cascades draw L1, beyond it L2
const SUB = 64;                   // m: the cell the near levels are culled by
const FAR_EVERY = 7, FAR_SCALE = 2.5;
const JIT_LO = 0.85, JIT_HI = 1.15;

// ---- species constants for the shader ---------------------------------------------------------------------
// The old page's species, with the broadleaf foliage on more and smaller cards (7 a branch at 0.74 the size, for 4: the
// same leaf area in sprays of 3 m and not 4.4 m on a 20 m tree), and a second individual of the three commonest.
const FORMS = [];
SPECIES.forEach((s, k) => {
  const twice = ["oak", "maple", "beech"].includes(s.id);
  const sp = s.evergreen ? s : { ...s, weight: s.weight / (twice ? 2 : 1), cards: { ...s.cards, per: 7, size: s.cards.size * 0.74 } };
  FORMS.push({ species: sp, mesh: generateTree(sp, k + 1) });
  if (twice) FORMS.push({ species: sp, mesh: generateTree(sp, k + 41) });
});
// How far each species has turned by 18 October in Westchester (CHOSEN: maples, tulip poplars and birches lead; oaks hold
// green into November), as the centre of a per-tree spread.
const TURN = { oak: 0.12, oak2: 0.16, maple: 0.44, tulip: 0.44, beech: 0.38 };
const lum = (c) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
const v4 = (a) => `vec4f(${a.map((x) => x.toFixed(4)).join(", ")})`;
const MEAN_LEAF = [0.074, 0.109, 0.042], MEAN_NEEDLE = [0.026, 0.046, 0.029];
const formRows = FORMS.map(({ species: s, mesh: m }) => {
  const ref = s.evergreen ? MEAN_NEEDLE : MEAN_LEAF;
  const tint = s.leaf.map((x, k) => x / ref[k] * (s.evergreen ? [0.62, 0.74, 0.62][k] : 1));
  const aut = s.autumn.map((x) => x / lum(s.autumn));
  const autSoft = aut.map((x) => 0.82 * x + 0.18);
  return {
    A: [...tint, m.radius],
    B: [...autSoft, s.evergreen ? -2 : TURN[s.id] ?? 0.3],
    C: [...s.bark, Math.min(0.5, Math.max(0.1, m.crownBase + 0.08))],
    D: [m.crownCentre, s.evergreen ? 1 : 0, s.evergreen ? (CARD[s.cards.kind] === CARD.tuft ? 5 : 4) : 0, 0],
  };
});
const NF = FORMS.length;
const table = (name, key) => `const ${name} = array<vec4f, ${NF}>(${formRows.map((r) => v4(r[key])).join(", ")});\nfn ${name.toLowerCase()}(i: u32) -> vec4f { var t = ${name}; return t[min(i, ${NF - 1}u)]; }`;

/**
 * The trees' material functions without bindings (needs FRAME_WGSL's vnoise, luma, sat): the per-form tables and the
 * colour, crown occlusion and crown transmission of a point in a crown. The G-buffer shaders below and the path
 * tracer's tree hits (pt.js) both use exactly this code.
 */
export const TREE_MATERIAL_WGSL = /* wgsl */`
// Per species form. FA: leaf tint rgb, the form's crown radius per unit height. FB: autumn hue (luminance 1) rgb, how
// far turned. FC: bark albedo rgb, crown base for the ellipsoid. FD: crown centre height, evergreen, card layer.
${table("FA", "A")}
${table("FB", "B")}
${table("FC", "C")}
${table("FD", "D")}
// Colour. The photo's colour under the crown (a summer photograph) gives each tree its green; the date gives the turn.
struct TCol { green: vec3f, fall: vec3f, turn: f32 }
fn treeCol(col: vec4f, a: vec4f, rnd: f32, form: u32) -> TCol {
  var c = pow(col.rgb, vec3f(2.2)) * col.a * 4.0;
  // The photo holds its own shading (crowns in shade are dark in it): keep a part of that spread only.
  let l0 = luma(c);
  let l = l0;
  c = mix(vec3f(l), c, 0.8) * 0.62;
  let h1 = fract(rnd * 17.31); let h2 = fract(rnd * 71.73); let h3 = fract(rnd * 5.137); let h4 = fract(rnd * 29.93);
  var o: TCol;
  // Late-season leaves: olive, from yellow-green to blue-green tree by tree.
  o.green = c * fa(form).rgb * mix(vec3f(1.14, 1.02, 0.70), vec3f(0.92, 1.0, 0.95), h1) * (0.86 + 0.28 * h2);
  // Trees turn in stands (slope, soil, water) as much as one by one.
  let stand = vnoise(a.xz * 0.0045 + 3.0) * 0.65 + vnoise(a.xz * 0.019 + 11.0) * 0.35;
  o.turn = fb(form).w + (stand - 0.5) * 0.6 + (h3 - 0.5) * 0.5;
  let hue = fb(form).rgb * mix(vec3f(0.92, 1.18, 1.0), vec3f(1.12, 0.78, 0.8), h4);
  o.fall = hue * l * 0.62 * 1.45 * (0.86 + 0.28 * h2);
  return o;
}
/** A leaf card's colour: h its own random number, ry its height in the crown (-1..1). Crowns turn from the top and outside. */
fn leafCol(t: TCol, h: f32, ry: f32) -> vec3f {
  let k = smoothstep(0.42, 0.78, t.turn + (h - 0.5) * 0.14 + ry * 0.08);
  // On the way from green to its autumn colour a leaf passes through yellow-green.
  let mid = mix(t.green, t.fall, 0.5) * vec3f(1.0, 1.12, 0.8);
  return mix(mix(t.green, mid, sat(k * 2.0)), t.fall, sat(k * 2.0 - 1.0));
}
/** Sky occlusion in the crown, from the position in its unit sphere: the middle and the underside are dark. */
fn crownAo(r: vec3f) -> f32 { return mix(0.4, 1.0, smoothstep(0.25, 1.0, length(r))) * mix(0.5, 1.0, smoothstep(-0.7, 0.55, r.y)); }
/** The share of the sun's beam left at r after the foliage between it and the crown's sunward surface (turbid sphere). */
fn crownBeam(r: vec3f, L: vec3f) -> f32 {
  let b = dot(r, L); let t = -b + sqrt(max(b * b - dot(r, r) + 1.0, 0.0));
  return exp(-1.1 * max(t, 0.0));
}
`;

const TREE_COMMON = FRAME_WGSL + GBUF_WGSL + TREE_MATERIAL_WGSL + /* wgsl */`
@group(0) @binding(0) var<uniform> F: Frame;
// This level draws trees whose (jittered) distance to the eye is in [x, y); z, w: the hull's scale and albedo gain.
struct TreeU { range: vec4f }
@group(1) @binding(0) var<uniform> U: TreeU;
@group(1) @binding(1) var cardT: texture_2d_array<f32>;
@group(1) @binding(2) var cardS: sampler;

struct Tree { form: u32, H: f32, S: f32, rot: mat2x2f, live: bool, rnd: f32 }
fn treeOf(a: vec4f, b: vec4f) -> Tree {
  var t: Tree;
  t.form = u32(b.w + 0.5);
  t.H = a.w;
  // As wide as measured, within what the form can be stretched to.
  t.S = t.H * clamp(b.x / (fa(t.form).w * t.H), 0.7, 1.45);
  t.rnd = b.z;
  let ang = b.z * 6.2831853;
  t.rot = mat2x2f(cos(ang), sin(ang), -sin(ang), cos(ang));
  let d = distance(a.xyz, F.camPos.xyz) * (${JIT_LO} + ${(JIT_HI - JIT_LO).toFixed(2)} * fract(b.z * 13.7));
  t.live = d >= U.range.x && d < U.range.y;
  return t;
}
fn emitPos(world: vec3f) -> vec4f { return F.viewProj * vec4f(curve(world - F.camPos.xyz), 1.0); }
`;

const MESH_WGSL = TREE_COMMON + /* wgsl */`
struct MOut {
  @builtin(position) pos: vec4f,
  @location(0) cur: vec4f,
  @location(1) prev: vec4f,
  @location(2) normal: vec3f,
  @location(3) color: vec3f,
  @location(4) rn: vec3f,        // position in the crown's unit sphere (world axes)
  @location(5) tex: vec4f,       // u, v, layer, kind (0 bark, 1 card)
  @location(6) view: vec3f,
  @location(7) rscale: vec3f,    // 1 / the crown's radii (m), to turn rn into the crown's normal
  @location(8) h: f32,           // the card's random number
}
@vertex fn vs(@location(0) p: vec3f, @location(1) n: vec3f, @location(2) uvk: vec4f, @location(3) a: vec4f, @location(4) b: vec4f, @location(5) col: vec4f) -> MOut {
  var o: MOut;
  let t = treeOf(a, b);
  if (!t.live) { o.pos = vec4f(3.0, 3.0, 0.5, 1.0); return o; }
  let A = fa(t.form); let D = fd(t.form);
  let world = a.xyz + vec3f(t.rot * (p.xz * t.S), p.y * t.H).xzy;
  let rel = curve(world - F.camPos.xyz);
  o.pos = F.viewProj * vec4f(rel, 1.0);
  o.cur = F.viewProjNJ * vec4f(rel, 1.0);
  o.prev = F.prevViewProj * vec4f(curve(world - F.prevCamPos.xyz), 1.0);
  o.normal = normalize(vec3f(t.rot * (n.xz / t.S), n.y / t.H).xzy);
  o.view = rel;
  let ch = max(1.0 - D.x, 0.2);
  o.rn = vec3f(t.rot * (p.xz / A.w), (p.y - D.x) / ch).xzy;
  o.rscale = 1.0 / vec3f(t.S * A.w, t.H * ch, t.S * A.w);
  let h = uvk.w;
  var layer = D.z;
  if (D.y < 0.5) { layer = floor(fract(h * 5.3) * 3.999); }
  o.h = h;
  var u = uvk.x; if (fract(h * 7.3) > 0.5) { u = 1.0 - u; }
  o.tex = vec4f(u, uvk.y, layer, uvk.z);
  if (uvk.z > 0.5) { o.color = leafCol(treeCol(col, a, t.rnd, t.form), h, o.rn.y) * (0.9 + 0.2 * fract(h * 3.7)); }
  else { o.color = fc(t.form).rgb; }
  return o;
}
@fragment fn fs(i: MOut) -> GOut {
  let tx = textureSample(cardT, cardS, i.tex.xy, i32(i.tex.z + 0.5));
  let card = i.tex.w > 0.5;
  let fw = fwidth(i.tex.x) + fwidth(i.tex.y);
  if (card && tx.a < 0.5) { discard; }
  // Sprays are not flat: each clump of leaves is a small dome. Faded where a card is only a few pixels.
  let bq = i.tex.xy * 6.0 + i.h * 37.0;
  let bump = (vec2f(vnoise(bq), vnoise(bq + 19.3)) - 0.5) * (1.0 - smoothstep(0.04, 0.16, fw));
  var o: GOut;
  let V = normalize(-i.view);
  var n = normalize(i.normal);
  let ao = crownAo(i.rn);
  o.motion = vec4f(motionOf(i.cur, i.prev), 0.0, 0.0);
  if (!card) {
    // Bark, under the canopy.
    let g = 0.8 + 0.4 * vnoise(vec2f(i.tex.x * 9.0, i.tex.y * 40.0));
    o.albedo = vec4f(i.color * g * 1.6, 0.9);
    o.normal = vec4f(n, ${MAT.default}.0);
    o.mat = vec4f(0.0, mix(0.35, 0.8, sat(-i.rn.y)), 0.0, 0.0);
    return o;
  }
  if (dot(n, V) < 0.0) { n = -n; }
  // Crowns shade as masses: most of the normal is the crown's own, the rest the leaf spray's.
  let cn = normalize(i.rn * i.rscale + vec3f(0.0, 0.25, 0.0) * i.rscale.x);
  let tb = normalize(cross(n, vec3f(0.31, 0.86, 0.4)));
  n = normalize(n + (tb * bump.x + cross(n, tb) * bump.y) * 2.2);
  let N = normalize(mix(n, cn, 0.72));
  let leafy = sat(tx.g * 1.5);
  let alb = mix(vec3f(0.05, 0.043, 0.036), i.color * (0.36 + 0.66 * tx.r), leafy) * mix(0.65, 1.0, ao);
  // Rough: the gloss of single leaves does not add up to a sheen on the crown's normal.
  o.albedo = vec4f(alb, 0.94);
  o.normal = vec4f(N, ${MAT.foliage}.0);
  // Light comes through the crown where little foliage lies between the leaf and the sun.
  o.mat = vec4f(0.0, ao, 0.75 * sqrt(crownBeam(i.rn, F.sunDir.xyz)), 0.0);
  return o;
}
struct SOut { @builtin(position) pos: vec4f, @location(0) tex: vec4f }
@vertex fn vsShadow(@location(0) p: vec3f, @location(2) uvk: vec4f, @location(3) a: vec4f, @location(4) b: vec4f) -> SOut {
  var o: SOut;
  let t = treeOf(a, b);
  if (!t.live) { o.pos = vec4f(3.0, 3.0, 0.5, 1.0); return o; }
  o.pos = emitPos(a.xyz + vec3f(t.rot * (p.xz * t.S), p.y * t.H).xzy);
  var layer = fd(t.form).z;
  if (fd(t.form).y < 0.5) { layer = floor(fract(uvk.w * 5.3) * 3.999); }
  var u = uvk.x; if (fract(uvk.w * 7.3) > 0.5) { u = 1.0 - u; }
  o.tex = vec4f(u, uvk.y, layer, uvk.z);
  return o;
}
@fragment fn fsShadow(i: SOut) {
  let tx = textureSample(cardT, cardS, i.tex.xy, i32(i.tex.z + 0.5));
  if (i.tex.w > 0.5 && tx.a < 0.5) { discard; }
}`;

const BLOB_WGSL = TREE_COMMON + /* wgsl */`
struct VOut {
  @builtin(position) pos: vec4f,
  @location(0) cur: vec4f,
  @location(1) prev: vec4f,
  @location(2) normal: vec3f,
  @location(3) color: vec3f,
  @location(4) local: vec4f,   // crown-space position (m), w = height in the crown 0..1
  @location(5) view: vec3f,
  @location(6) rn: vec3f,
  @location(7) gain: f32,
}
struct Hull { world: vec3f, n: vec3f, q: vec3f, lp: vec3f, t: f32 }
fn hullOf(tr: Tree, p: vec3f, a: vec4f) -> Hull {
  let A = fa(tr.form); let C = fc(tr.form); let D = fd(tr.form);
  let ever = D.y; let rnd = tr.rnd;
  let radius = tr.S * A.w * 1.22 * U.range.z;
  let q = vec3f(tr.rot * p.xz, p.y).xzy;
  // Smooth lobes (a few per crown), so the hull reads as a mass of foliage.
  let lq = q * 2.1 + vec3f(rnd * 91.0);
  let lump = 0.84 + 0.13 * (sin(lq.x * 2.3 + lq.y * 1.7) + sin(lq.z * 2.9 - lq.y * 1.3 + 1.7)) + 0.07 * sin(lq.x * 5.3 + lq.z * 4.7 + lq.y * 6.1);
  let t = q.y * 0.5 + 0.5;
  var bottom = C.w;
  var lp: vec3f;
  let ry = tr.H * (1.0 - bottom) * 0.5 * U.range.z;
  if (ever > 0.5) {
    let prof = pow(max(1.0 - t, 0.0), 0.85) * 0.92 / max(length(q.xz), 0.2);
    lp = vec3f(q.x * radius * prof * (0.9 + 0.2 * lump), q.y * ry, q.z * radius * prof * (0.9 + 0.2 * lump));
  } else {
    lp = vec3f(q.x * radius * lump, q.y * ry * (0.92 + 0.1 * lump), q.z * radius * lump);
  }
  let cy = tr.H * (bottom + (1.0 - bottom) * 0.5);
  let world = vec3f(a.x, a.y + cy, a.z) + lp;
  var n = normalize(vec3f(q.x / radius, q.y / ry + 0.25 / radius, q.z / radius));
  if (ever > 0.5) { n = normalize(vec3f(q.x, 0.45, q.z)); }
  var h: Hull; h.world = world; h.n = n; h.q = q; h.lp = lp; h.t = t;
  return h;
}
@vertex fn vsShadow(@location(0) p: vec3f, @location(3) a: vec4f, @location(4) b: vec4f) -> @builtin(position) vec4f {
  let tr = treeOf(a, b);
  if (!tr.live) { return vec4f(3.0, 3.0, 0.5, 1.0); }
  return emitPos(hullOf(tr, p, a).world);
}
@vertex fn vs(@location(0) p: vec3f, @location(3) a: vec4f, @location(4) b: vec4f, @location(5) col: vec4f) -> VOut {
  var o: VOut;
  let tr = treeOf(a, b);
  if (!tr.live) { o.pos = vec4f(3.0, 3.0, 0.5, 1.0); return o; }
  let hl = hullOf(tr, p, a);
  let world = hl.world; let n = hl.n; let q = hl.q; let lp = hl.lp; let t = hl.t; let rnd = tr.rnd;
  let rel = curve(world - F.camPos.xyz);
  o.pos = F.viewProj * vec4f(rel, 1.0);
  o.cur = F.viewProjNJ * vec4f(rel, 1.0);
  o.prev = F.prevViewProj * vec4f(curve(world - F.prevCamPos.xyz), 1.0);
  o.normal = n;
  o.view = rel;
  // The same colour the cards have, averaged over the crown's cards.
  let tc = treeCol(col, a, rnd, tr.form);
  o.color = mix(leafCol(tc, 0.3, q.y * 0.8), leafCol(tc, 0.7, q.y * 0.8), 0.5);
  o.local = vec4f(lp, t);
  o.rn = q * 0.92 * U.range.z;
  o.gain = U.range.w;
  return o;
}
@fragment fn fs(i: VOut) -> GOut {
  var o: GOut;
  // Leaf clumps in colour and in normal, faded with the pixel's footprint so far crowns do not sparkle.
  let p = i.local.xyz;
  let px = length(i.cur.w) * F.proj.y * 2.0 / F.res.y;   // metres per pixel
  let n0 = vnoise(p.xz * 0.9 + p.y * 1.3); let n1 = vnoise(p.xz * 2.6 - p.y * 1.9 + 13.0);
  let f1 = 1.0 - smoothstep(0.3, 1.2, px);
  let clump = mix(0.5, n0 * 0.5 + n1 * 0.5, f1);
  let N = normalize(i.normal + (vec3f(n0, clump, n1) - 0.5) * 0.6 * f1);
  let ao = crownAo(i.rn);
  // What a crown of cards shows that a hull does not: the dark between its sprays (0.80, tuned against L2).
  let gaps = BLOB_GAIN * i.gain * mix(1.0, 0.7 + 0.6 * clump, f1);
  o.albedo = vec4f(i.color * mix(0.65, 1.0, ao) * gaps, 0.94);
  o.normal = vec4f(N, ${MAT.foliage}.0);
  o.mat = vec4f(0.0, ao * BLOB_AO, 0.75 * sqrt(crownBeam(i.rn, F.sunDir.xyz)), 0.0);
  o.motion = vec4f(motionOf(i.cur, i.prev), 0.0, 0.0);
  return o;
}`;
const blobCode = (gain, ao) => `const BLOB_GAIN: f32 = ${gain.toFixed(3)};\nconst BLOB_AO: f32 = ${ao.toFixed(3)};\n` + BLOB_WGSL;
const BLOB_TUNE = (Q.get("treeBlob") ?? "0.86,0.8").split(",").map(Number);
const CORE = (Q.get("treeCore") ?? "0.62,0.8").split(",").map(Number);   // the crown's opaque core: scale of the hull, albedo gain

export const WGSL = { mesh: MESH_WGSL, blob: blobCode(0.8, 0.8) };

// ---- meshes ---------------------------------------------------------------------------------------------------
function icosphere(level) {
  const t = (1 + Math.sqrt(5)) / 2;
  let V = [[-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0], [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t], [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1]].map((v) => { const l = Math.hypot(...v); return v.map((x) => x / l); });
  let Fc = [[0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11], [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8], [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9], [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1]];
  for (let l = 0; l < level; l++) {
    const mid = new Map(), next = [];
    const m = (a, b) => { const k = a < b ? a + "_" + b : b + "_" + a; if (!mid.has(k)) { const v = [0, 1, 2].map((i) => V[a][i] + V[b][i]); const len = Math.hypot(...v); V.push(v.map((x) => x / len)); mid.set(k, V.length - 1); } return mid.get(k); };
    for (const [a, b, c] of Fc) { const ab = m(a, b), bc = m(b, c), ca = m(c, a); next.push([a, ab, ca], [b, bc, ab], [c, ca, bc], [ab, bc, ca]); }
    Fc = next;
  }
  return { positions: V.flat(), indices: Fc.flat() };
}
const OCTA = { positions: [0, 1, 0, 1, 0, 0, 0, 0, 1, -1, 0, 0, 0, 0, -1, 0, -1, 0], indices: [0, 2, 1, 0, 3, 2, 0, 4, 3, 0, 1, 4, 5, 1, 2, 5, 2, 3, 5, 3, 4, 5, 4, 1] };

const VFLOATS = 10;   // position 3, normal 3, card u, v, kind, the card's random number
/**
 * The three mesh levels of one generated form (gfx/trees.js generateTree), as triangle soups over one vertex layout.
 * The generator marks its stems by sway weight: trunk 0..0.15, limbs 0.15..0.55, branches above; cards are kind 1.
 * Branch tubes (a few centimetres thick, half the triangles) are left out everywhere: in leaf they are not seen.
 */
export function formLevels(mesh) {
  const { positions: P, normals: N, attrs: A, extra: E, indices: I } = mesh;
  const levels = [[], [], []].map(() => ({ v: [], i: [], map: new Map() }));
  const put = (L, k, pos = null) => {
    if (pos === null && L.map.has(k)) return L.map.get(k);
    const p = pos ?? [P[3 * k], P[3 * k + 1], P[3 * k + 2]];
    L.v.push(p[0], p[1], p[2], N[3 * k], N[3 * k + 1], N[3 * k + 2], A[4 * k + 1], A[4 * k + 2], A[4 * k], E[2 * k + 1]);
    const id = L.v.length / VFLOATS - 1;
    if (pos === null) L.map.set(k, id);
    return id;
  };
  const cardOf = new Map(); let cards = 0;
  for (let t = 0; t < I.length; t += 3) {
    const a = I[t], b = I[t + 1], c = I[t + 2];
    if (A[4 * a] > 0.5) {
      // A card: two triangles over four consecutive vertices.
      const first = Math.min(a, b, c);
      if (!cardOf.has(first)) cardOf.set(first, cards++);
      const n = cardOf.get(first);
      for (const L of [levels[0], levels[1]]) L.i.push(put(L, a), put(L, b), put(L, c));
      if (n % FAR_EVERY === 0) {
        const cx = (P[3 * first] + P[3 * first + 6]) / 2, cy = (P[3 * first + 1] + P[3 * first + 7]) / 2, cz = (P[3 * first + 2] + P[3 * first + 8]) / 2;
        const L = levels[2];
        for (const k of [a, b, c]) {
          const key = "f" + k;
          if (!L.map.has(key)) L.map.set(key, put(L, k, [cx + (P[3 * k] - cx) * FAR_SCALE, cy + (P[3 * k + 1] - cy) * FAR_SCALE, cz + (P[3 * k + 2] - cz) * FAR_SCALE]));
          L.i.push(L.map.get(key));
        }
      }
      continue;
    }
    const sw = Math.max(A[4 * a + 3], A[4 * b + 3], A[4 * c + 3]);
    if (sw <= 0.151) { for (const L of [levels[0], levels[1]]) L.i.push(put(L, a), put(L, b), put(L, c)); }
    else if (sw <= 0.551) { const L = levels[0]; L.i.push(put(L, a), put(L, b), put(L, c)); }
  }
  return levels.map((L) => ({ vertices: new Float32Array(L.v), indices: new Uint32Array(L.i) }));
}

/**
 * Read-only, for the path tracer (pt.js): per form its species id, whether evergreen, the four table rows of
 * TREE_MATERIAL_WGSL (A..D) and its finest level (L0: trunk, limbs and every card) as formLevels gives it.
 */
export function treeForms() {
  return FORMS.map((f, k) => ({ id: f.species.id, evergreen: !!f.species.evergreen, rows: formRows[k], mesh: formLevels(f.mesh)[0] }));
}

// ---- card texture -------------------------------------------------------------------------------------------
/**
 * Four card layers: two broadleaf sprays painted here (the old page's leaf cluster covers an eighth of its card and
 * minifies to a fan), and the old page's flat conifer spray and pine tuft (gfx/trees.js cardAtlas). RGBA8: r luminance x 0.5, g leaf (1) or twig (0), a coverage.
 * Mips keep the share of each layer that passes the alpha test (0.5) (Castano 2010, "Computing alpha mipmaps").
 */
export function cardLayers(size = 256) {
  const at = cardAtlas(size), W = at.width;
  const src = (q, x, y) => { const xi = Math.round(x), yi = Math.round(y); if (xi < 0 || yi < 0 || xi >= size || yi >= size) return null; const k = 4 * (yi * W + q * size + xi); return [at.data[k] / 127.5, at.data[k + 3] / 255]; };
  const layer = () => ({ lum: new Float32Array(size * size).fill(1), leaf: new Float32Array(size * size), cov: new Float32Array(size * size) });
  // Lay a copy of region q over layer L, turned by `deg` about the card's centre, scaled by s, mirrored if `flip`.
  const lay = (L, q, deg, s, flip, isLeaf, ox = 0, oy = 0) => {
    const c = Math.cos(deg * Math.PI / 180), sn = Math.sin(deg * Math.PI / 180), h = (size - 1) / 2;
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      const dx = (x - h - ox * size) / s, dy = (y - h - oy * size) / s;
      let sx = c * dx + sn * dy, sy = -sn * dx + c * dy;
      if (flip) sx = -sx;
      const t = src(q, sx + h, sy + h);
      if (!t || t[1] <= 0) continue;
      const k = y * size + x;
      if (t[1] > L.cov[k]) { L.lum[k] = t[0]; L.leaf[k] = isLeaf; }
      L.cov[k] = Math.max(L.cov[k], t[1]);
    }
  };
  // Broadleaf sprays, painted here: leaves (10 to 15 cm on a 4 m card) gathered in clumps on a few twigs, the whole
  // lobed and round, so that a card minified to a few dozen pixels is a mass of foliage with a ragged edge and not a fan.
  const spray = (seed) => {
    const L = layer(), R = rng(seed);
    const blot = (cx, cy, rx, ry, ang, l, leaf) => {
      const c = Math.cos(ang), s = Math.sin(ang), r = Math.max(rx, ry) + 1;
      for (let y = Math.max(0, Math.floor(cy - r)); y <= Math.min(size - 1, Math.ceil(cy + r)); y++) for (let x = Math.max(0, Math.floor(cx - r)); x <= Math.min(size - 1, Math.ceil(cx + r)); x++) {
        const px = x + 0.5 - cx, py = y + 0.5 - cy, u = (px * c + py * s) / rx, v = (-px * s + py * c) / ry;
        const cc = Math.max(0, Math.min(1, (1 - Math.sqrt(u * u + v * v)) * Math.min(rx, ry) + 0.5));
        if (cc <= 0) continue;
        const k = y * size + x;
        if (cc >= L.cov[k] * 0.9) { L.lum[k] = l; L.leaf[k] = leaf; }
        L.cov[k] = Math.max(L.cov[k], cc);
      }
    };
    const clumps = [], want = 8 + Math.floor(R() * 5);
    for (let tries = 0; clumps.length < want && tries < 400; tries++) {
      const a = R() * 2 * Math.PI, d = Math.sqrt(R()) * 0.36 * size, x = size * 0.5 + Math.cos(a) * d, y = size * 0.5 + Math.sin(a) * d * 0.9;
      if (clumps.some((c) => Math.hypot(c[0] - x, c[1] - y) < size * 0.13)) continue;
      clumps.push([x, y, size * (0.07 + 0.08 * R())]);
    }
    // Twigs from the card's foot (v = 0, on the branch) to each clump.
    for (const [cx, cy] of clumps) for (let t = 0.5; t < 1; t += 0.5 / size) blot(size * 0.5 + (cx - size * 0.5) * t, cy * t, 0.9, 0.9, 0, 0.6, 0);
    for (const [cx, cy, cr] of clumps) {
      const nLeaf = Math.round(58 * (cr / (size * 0.11)) ** 2), tone = 0.7 + 0.55 * R();   // each clump its own tone: sun leaves, shade leaves
      for (let j = 0; j < nLeaf; j++) {
        const a = R() * 2 * Math.PI, d = Math.sqrt(R()) * cr, x = cx + Math.cos(a) * d, y = cy + Math.sin(a) * d;
        // Leaves at the clump's rim catch the light; those in its middle sit in the others' shade.
        const l = (0.72 + 0.5 * R()) * (0.72 + 0.5 * d / cr) * tone;
        blot(x, y, size * (0.011 + 0.006 * R()), size * (0.02 + 0.01 * R()), a + (R() - 0.5) * 1.6, l, 1);
      }
    }
    return L;
  };
  const A = spray(4243), B = spray(977), C = spray(31), D = spray(5501), Fr = layer(), Tu = layer();
  lay(Fr, CARD.frond, 0, 1, false, 1); lay(Tu, CARD.tuft, 0, 1, false, 1); lay(Tu, CARD.tuft, 35, 0.9, true, 1, 0.05, 0.05); lay(Tu, CARD.tuft, -40, 0.9, false, 1, -0.05, 0.05);
  const layers = [A, B, C, D, Fr, Tu];
  const share = (cov) => { let n = 0; for (const c of cov) if (c >= 0.5) n++; return n / cov.length; };
  const out = [];   // [level][layer] = Uint8Array
  const coverage = layers.map((L) => share(L.cov));
  let cur = layers, s = size;
  for (let level = 0; s >= 4; level++, s >>= 1) {
    if (level > 0) {
      const s2 = s * 2;
      cur = cur.map((L) => {
        const n = { lum: new Float32Array(s * s), leaf: new Float32Array(s * s), cov: new Float32Array(s * s) };
        for (let y = 0; y < s; y++) for (let x = 0; x < s; x++) {
          let w = 0, lm = 0, lf = 0, cv = 0;
          for (const [ax, ay] of [[0, 0], [1, 0], [0, 1], [1, 1]]) { const k = (2 * y + ay) * s2 + 2 * x + ax, c = L.cov[k]; cv += c; w += c + 1e-4; lm += L.lum[k] * (c + 1e-4); lf += L.leaf[k] * (c + 1e-4); }
          const k = y * s + x; n.cov[k] = cv / 4; n.lum[k] = lm / w; n.leaf[k] = lf / w;
        }
        return n;
      });
    }
    out.push(cur.map((L, q) => {
      // The scale on coverage that keeps the layer's share above the test.
      let lo = 0.25, hi = 64;
      if (level > 0) for (let it = 0; it < 24; it++) { const m = Math.sqrt(lo * hi); let n = 0; for (const c of L.cov) if (c * m >= 0.5) n++; if (n / L.cov.length < coverage[q]) lo = m; else hi = m; }
      const k = level > 0 ? Math.sqrt(lo * hi) : 1;
      const d = new Uint8Array(s * s * 4);
      for (let j = 0; j < s * s; j++) { d[4 * j] = Math.round(Math.min(2, L.lum[j]) * 127.5); d[4 * j + 1] = Math.round(L.leaf[j] * 255); d[4 * j + 3] = Math.round(Math.min(1, L.cov[j] * k) * 255); }
      return d;
    }));
  }
  return { size, levels: out, coverage };
}

// ---- the renderer ----------------------------------------------------------------------------------------------
export async function createTrees(gpu, frameBuffer, shadowFrameBuffers, T, gbufFormats, albedoScale) {
  const { device } = gpu;
  const VB = GPUBufferUsage.VERTEX, IB = GPUBufferUsage.INDEX;
  const buf = (data, usage) => { const b = device.createBuffer({ size: Math.ceil(data.byteLength / 4) * 4, usage: usage | GPUBufferUsage.COPY_DST }); device.queue.writeBuffer(b, 0, data); return b; };

  // Lidar defects out (veg/place.js bogusTree: heights saturated at the product's 63.75 m, needle-thin giants): drawn at
  // zero size, so the chunks keep their layout.
  T = { ...T, instances: T.instances.slice() };
  for (let k = 0; k < T.count; k++) if (bogusTree(T.instances[8 * k + 3], T.instances[8 * k + 4])) { T.instances[8 * k + 3] = 0; T.instances[8 * k + 4] = 0; }
  // Instances: form per tree, then each chunk's trees ordered by form and, within a form, by 64 m cell.
  const n = T.count, form = new Uint8Array(n), order = new Uint32Array(n);
  for (let k = 0; k < n; k++) form[k] = assignForm(T.instances[8 * k + 3], T.instances[8 * k + 4], T.instances[8 * k + 5] > 0.5, 0, T.instances[8 * k + 6], FORMS);
  const chunks = [];
  const boundsOf = (first, count, inst) => {
    const b = [1e9, 1e9, 1e9, -1e9, -1e9, -1e9];
    for (let s = first; s < first + count; s++) {
      const x = inst[8 * s], y = inst[8 * s + 1], z = inst[8 * s + 2], H = inst[8 * s + 3], R = Math.max(inst[8 * s + 4], H * 0.5) * 1.5;
      b[0] = Math.min(b[0], x - R); b[1] = Math.min(b[1], y); b[2] = Math.min(b[2], z - R); b[3] = Math.max(b[3], x + R); b[4] = Math.max(b[4], y + H); b[5] = Math.max(b[5], z + R);
    }
    return { centre: [(b[0] + b[3]) / 2, (b[1] + b[4]) / 2, (b[2] + b[5]) / 2], r: Math.hypot(b[3] - b[0], b[4] - b[1], b[5] - b[2]) / 2 };
  };
  const inst = new Float32Array(n * 8), tcol = new Uint8Array(n * 4);
  const aScale = Math.round(Math.min(255, albedoScale / 4 * 255 * 1.35));
  for (const c of T.chunks) {
    const ids = Array.from({ length: c.count }, (_, k) => c.first + k);
    const key = (k) => form[k] * 1e6 + (Math.floor(T.instances[8 * k] / SUB) & 1023) * 1024 + (Math.floor(T.instances[8 * k + 2] / SUB) & 1023);
    const keys = new Map(ids.map((k) => [k, key(k)]));
    ids.sort((a, b) => keys.get(a) - keys.get(b));
    ids.forEach((k, j) => {
      const s = c.first + j;
      inst.set(T.instances.subarray(8 * k, 8 * k + 7), 8 * s); inst[8 * s + 7] = form[k];
      tcol[4 * s] = T.colour[3 * k]; tcol[4 * s + 1] = T.colour[3 * k + 1]; tcol[4 * s + 2] = T.colour[3 * k + 2]; tcol[4 * s + 3] = aScale;
      order[s] = keys.get(k);
    });
    const groups = [];
    for (let s = c.first; s < c.first + c.count;) {
      let e = s; const f = inst[8 * s + 7];
      while (e < c.first + c.count && inst[8 * e + 7] === f) e++;
      const subs = [];
      for (let q = s; q < e;) { let r = q; while (r < e && order[r] === order[q]) r++; subs.push({ first: q, count: r - q, ...boundsOf(q, r - q, inst) }); q = r; }
      groups.push({ form: f, first: s, count: e - s, subs });
      s = e;
    }
    chunks.push({ first: c.first, count: c.count, ...boundsOf(c.first, c.count, inst), groups });
  }
  const instB = buf(inst, VB), colB = buf(tcol, VB);

  // Meshes: per form three levels in one vertex and one index buffer; the ellipsoids in another.
  const meshRange = [];   // [form][level] = { first, count, base }
  { const vs = [], is = []; let vb = 0, ib = 0;
    for (const f of FORMS) {
      meshRange.push(formLevels(f.mesh).map((L) => { const r = { first: ib, count: L.indices.length, base: vb }; vs.push(L.vertices); is.push(L.indices); vb += L.vertices.length / VFLOATS; ib += L.indices.length; return r; }));
    }
    const V = new Float32Array(vb * VFLOATS), I = new Uint32Array(ib); let vo = 0, io = 0;
    for (const v of vs) { V.set(v, vo); vo += v.length; } for (const i of is) { I.set(i, io); io += i.length; }
    var meshV = buf(V, VB), meshI = buf(I, IB);
  }
  const blobs = [icosphere(1), icosphere(0), OCTA];
  const blobV = buf(new Float32Array(blobs.flatMap((l) => l.positions)), VB), blobI = buf(new Uint32Array(blobs.flatMap((l) => l.indices)), IB);
  const blobRange = []; { let fi = 0, bv = 0; for (const l of blobs) { blobRange.push({ first: fi, count: l.indices.length, base: bv }); fi += l.indices.length; bv += l.positions.length / 3; } }

  // Card texture.
  const CL = cardLayers(256);
  const cardTex = device.createTexture({ label: "leaf cards", format: "rgba8unorm", size: [CL.size, CL.size, CL.levels[0].length], mipLevelCount: CL.levels.length, usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
  CL.levels.forEach((L, m) => L.forEach((d, q) => { const s = CL.size >> m; device.queue.writeTexture({ texture: cardTex, mipLevel: m, origin: [0, 0, q] }, d, { bytesPerRow: s * 4 }, [s, s, 1]); }));
  const cardSampler = device.createSampler({ magFilter: "linear", minFilter: "linear", mipmapFilter: "linear", maxAnisotropy: 4 });

  // Pipelines.
  const bgl0 = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: {} }] });
  const bgl1 = device.createBindGroupLayout({ entries: [
    { binding: 0, visibility: GPUShaderStage.VERTEX, buffer: {} },
    { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { viewDimension: "2d-array" } },
    { binding: 2, visibility: GPUShaderStage.FRAGMENT, sampler: {} }] });
  const layout = device.createPipelineLayout({ bindGroupLayouts: [bgl0, bgl1] });
  const g0 = device.createBindGroup({ layout: bgl0, entries: [{ binding: 0, resource: { buffer: frameBuffer } }] });
  const g0s = shadowFrameBuffers.map((b) => device.createBindGroup({ layout: bgl0, entries: [{ binding: 0, resource: { buffer: b } }] }));
  const cardView = cardTex.createView({ dimension: "2d-array" });
  const rangeGroup = (lo, hi, scale = 1, gain = 1) => device.createBindGroup({ layout: bgl1, entries: [{ binding: 0, resource: { buffer: buf(new Float32Array([lo, hi, scale, gain]), GPUBufferUsage.UNIFORM) } }, { binding: 1, resource: cardView }, { binding: 2, resource: cardSampler }] });
  const INF = 1e9, [R0, R1, R2] = RANGES;
  const gMain = [rangeGroup(0, R0), rangeGroup(R0, R1), rangeGroup(R1, R2), rangeGroup(R2, INF)];
  const gShadow = { l1: rangeGroup(0, SHADOW_CARD_FULL), l2: rangeGroup(SHADOW_CARD_FULL, INF), all: rangeGroup(0, INF), core: rangeGroup(0, INF, CORE[0], 1) };
  // Inside every crown of cards, an opaque core: the crown's own hull, smaller and so in the crown's shade. It closes the
  // crown (no ground seen through twenty layers of sprays) and lets the depth test drop the cards behind it unshaded.
  const gCore = [rangeGroup(0, R1, CORE[0], CORE[1]), rangeGroup(R1, R2, CORE[0], CORE[1])];

  const meshMod = await shader(gpu, "tree meshes", MESH_WGSL);
  const blobMod = await shader(gpu, "tree hulls", blobCode(BLOB_TUNE[0], BLOB_TUNE[1] ?? 0.8));
  const targets = gbufFormats.map((format) => ({ format }));
  const depthStencil = { format: "depth32float", depthWriteEnabled: true, depthCompare: "greater" };
  const shadowDepth = { format: "depth32float", depthWriteEnabled: true, depthCompare: "greater", depthBias: -2, depthBiasSlopeScale: -2.0 };
  const unclipped = gpu.features.has("depth-clip-control") ? { unclippedDepth: true } : {};
  const instLayouts = [
    { arrayStride: 32, stepMode: "instance", attributes: [{ shaderLocation: 3, offset: 0, format: "float32x4" }, { shaderLocation: 4, offset: 16, format: "float32x4" }] },
    { arrayStride: 4, stepMode: "instance", attributes: [{ shaderLocation: 5, offset: 0, format: "unorm8x4" }] }];
  const meshBuffers = [{ arrayStride: VFLOATS * 4, attributes: [{ shaderLocation: 0, offset: 0, format: "float32x3" }, { shaderLocation: 1, offset: 12, format: "float32x3" }, { shaderLocation: 2, offset: 24, format: "float32x4" }] }, ...instLayouts];
  const blobBuffers = [{ arrayStride: 12, attributes: [{ shaderLocation: 0, offset: 0, format: "float32x3" }] }, ...instLayouts];
  const P = {
    mesh: device.createRenderPipeline({ label: "tree meshes", layout, vertex: { module: meshMod, entryPoint: "vs", buffers: meshBuffers }, fragment: { module: meshMod, entryPoint: "fs", targets }, primitive: { topology: "triangle-list", cullMode: "none" }, depthStencil }),
    meshShadow: device.createRenderPipeline({ label: "tree meshes shadow", layout, vertex: { module: meshMod, entryPoint: "vsShadow", buffers: meshBuffers }, fragment: { module: meshMod, entryPoint: "fsShadow", targets: [] }, primitive: { topology: "triangle-list", cullMode: "none", ...unclipped }, depthStencil: shadowDepth }),
    blob: device.createRenderPipeline({ label: "tree hulls", layout, vertex: { module: blobMod, entryPoint: "vs", buffers: blobBuffers }, fragment: { module: blobMod, entryPoint: "fs", targets }, primitive: { topology: "triangle-list", cullMode: "back", frontFace: "ccw" }, depthStencil }),
    blobShadow: device.createRenderPipeline({ label: "tree hulls shadow", layout, vertex: { module: blobMod, entryPoint: "vsShadow", buffers: blobBuffers }, primitive: { topology: "triangle-list", cullMode: "none", ...unclipped }, depthStencil: shadowDepth }),
  };

  const outside = (c, r, planes) => { for (const p of planes) if (p[0] * c[0] + p[1] * c[1] + p[2] * c[2] + p[3] < -r - 20) return true; return false; };
  const dist = (c, cam) => Math.hypot(c[0] - cam[0], c[1] - cam[1], c[2] - cam[2]);
  // Can a cell at distance d (radius r) hold a tree of the level [lo, hi)?
  const holds = (d, r, lo, hi) => (d + r) * JIT_HI >= lo && Math.max(0, d - r) * JIT_LO < hi;
  const setMesh = (pass) => { pass.setVertexBuffer(0, meshV); pass.setVertexBuffer(1, instB); pass.setVertexBuffer(2, colB); pass.setIndexBuffer(meshI, "uint32"); };
  const setBlob = (pass) => { pass.setVertexBuffer(0, blobV); pass.setVertexBuffer(1, instB); pass.setVertexBuffer(2, colB); pass.setIndexBuffer(blobI, "uint32"); };
  const lists = () => ({ l0: [], l1: [], l2: [], blob: [], core0: [], core1: [] });
  const byDist = (a, b) => a[3] - b[3];

  return {
    levels: FORMS.map((f, k) => ({ id: f.species.id, tris: meshRange[k].map((r) => r.count / 3) })),
    cardCoverage: CL.coverage,
    /** Read-only, for the path tracer (pt.js): the instance data as drawn (8 floats a tree: x, y, z, H, crown radius, evergreen, random, form), the photo colour bytes (4 a tree: sRGB r, g, b, albedo scale), the card layers (cardLayers). */
    traceData: { count: n, inst, tcol, cards: CL },
    /** Draw into the G-buffer. `stats` gets trees, treeTris and per-level counts. */
    draw(pass, cam, planes, stats, alt) {
      const L = lists();
      for (const c of chunks) {
        if (planes && outside(c.centre, c.r, planes)) continue;
        const d = dist(c.centre, cam);
        stats.trees += c.count;
        // Never the octahedron in view: beyond 3.2 km it drew every crown as a diamond (deciduous "kites" and, with the
        // conifer profile, black spindles: a tall pine on a Kensico island). The 20-face icosphere costs 12 triangles more a tree.
        if (holds(d, c.r, R2, INF)) L.blob.push([blobRange[1], c.count, c.first, d]);
        if (holds(d, c.r, R1, R2)) { L.core1.push([blobRange[1], c.count, c.first, d]); for (const g of c.groups) L.l2.push([meshRange[g.form][2], g.count, g.first, d]); }
        if (holds(d, c.r, 0, R1)) {
          L.core0.push([blobRange[0], c.count, c.first, d]);
          for (const g of c.groups) for (const s of g.subs) {
            if (planes && outside(s.centre, s.r, planes)) continue;
            const ds = dist(s.centre, cam);
            if (holds(ds, s.r, 0, R0)) L.l0.push([meshRange[g.form][0], s.count, s.first, ds]);
            if (holds(ds, s.r, R0, R1)) L.l1.push([meshRange[g.form][1], s.count, s.first, ds]);
          }
        }
      }
      pass.setBindGroup(0, alt === undefined ? g0 : g0s[alt]);
      const run = (list, group, key) => { pass.setBindGroup(1, group); for (const [r, count, first] of list) { pass.drawIndexed(r.count, count, r.first, r.base, first); stats.treeTris += count * r.count / 3; stats[key] += count * r.count / 3; } };
      stats.l0 = 0; stats.l1 = 0; stats.l2 = 0; stats.hull = 0; stats.treeDraws = L.l0.length + L.l1.length + L.l2.length + L.blob.length;
      // Everything opaque first (cores and far hulls), then the cards near to far: a card behind depth already laid is not shaded.
      stats.core = 0;
      pass.setPipeline(P.blob); setBlob(pass);
      run(L.core0.sort(byDist), gCore[0], "core"); run(L.core1.sort(byDist), gCore[1], "core"); run(L.blob.sort(byDist), gMain[3], "hull");
      pass.setPipeline(P.mesh); setMesh(pass);
      run(L.l0.sort(byDist), gMain[0], "l0"); run(L.l1.sort(byDist), gMain[1], "l1"); run(L.l2.sort(byDist), gMain[2], "l2");
    },
    /** Casters for one cascade; `reach(centre, r)` says whether a sphere can shade it. Cards where the cascade resolves them. */
    drawShadow(pass, cascade, radius, cam, reach, stats) {
      pass.setBindGroup(0, g0s[cascade]);
      const texel = 2 * radius / 2048;
      const add = (r, count) => { stats.shadowTris += count * r.count / 3; };
      if (texel > (HIGH ? 0.15 : 0.8)) {   // only the nearest cascade casts leaf cards; beyond it a crown casts as its hull
        pass.setPipeline(P.blobShadow); setBlob(pass); pass.setBindGroup(1, gShadow.all);
        const r = blobRange[texel < 3 ? 1 : 2];
        for (const c of chunks) if (reach(c.centre, c.r)) { pass.drawIndexed(r.count, c.count, r.first, r.base, c.first); add(r, c.count); }
        return;
      }
      const near = [], far = [];
      pass.setPipeline(P.blobShadow); setBlob(pass); pass.setBindGroup(1, gShadow.core);
      for (const c of chunks) {
        if (!reach(c.centre, c.r)) continue;
        pass.drawIndexed(blobRange[1].count, c.count, blobRange[1].first, blobRange[1].base, c.first); add(blobRange[1], c.count);
        const d = dist(c.centre, cam);
        if (holds(d, c.r, SHADOW_CARD_FULL, INF)) for (const g of c.groups) far.push([meshRange[g.form][2], g.count, g.first]);
        if (holds(d, c.r, 0, SHADOW_CARD_FULL)) for (const g of c.groups) for (const s of g.subs) {
          if (reach(s.centre, s.r) && holds(dist(s.centre, cam), s.r, 0, SHADOW_CARD_FULL)) near.push([meshRange[g.form][1], s.count, s.first]);
        }
      }
      pass.setPipeline(P.meshShadow); setMesh(pass);
      pass.setBindGroup(1, gShadow.l1); for (const [r, count, first] of near) { pass.drawIndexed(r.count, count, r.first, r.base, first); add(r, count); }
      pass.setBindGroup(1, gShadow.l2); for (const [r, count, first] of far) { pass.drawIndexed(r.count, count, r.first, r.base, first); add(r, count); }
    },
  };
}
