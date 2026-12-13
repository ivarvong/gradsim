// The vegetation as the reference path tracer sees it (README "Reference mode", "A module's geometry in the reference:
// trace()"): `traceVeg(...)` returns { forms, instancesIn(box), data, wgsl, margin } for pt.js, which builds one BLAS
// per grown form and a TLAS over the instances in its near-field box, and shades each hit with the WGSL below.
//
// What is traced, exactly as the G-buffer draws it (veg/index.js, shaders.js `pose`, `fs`):
//   - every grown form's L1 mesh (all leaf cards, trunk and limbs; the twig tubes of L0 are left out: ~217k triangles
//     for the 21 forms of ne-oak-hardwood against ~597k; `?vegPtLod=0` traces L0);
//   - every instance with a height (measured trees, and the derived trees and understory streamed in at the time the
//     box is built) placed by shaders.js `place()`: heading about y, height scale H / grown top, crown scale from the
//     measured radius (clamped 0.72..1.6 of it), origin at the root collar;
//   - the leaf cards cut out by the atlas's own coverage (atlas.js, the mip whose side is MASK_N: coverage-preserving),
//     the tile mirrored as the vertex shader mirrors it;
//   - the leaf colour from the same pigment model (species.js PIGMENT_WGSL, the site's species table, the tree's
//     vigour, tendency to red and lateness, the leaf's exposure and random number), bark from the species' albedo.
// APPROXIMATIONS, named:
//   - no wind (the pose at rest); no mesh/impostor cross-fade (the mesh everywhere in the box);
//   - the date is the module's date when the reference is built (data, not a uniform);
//   - leaf fall in the cut-out (mod_opaque) is evaluated with the tree's lateness 0 (the any-hit test has no instance):
//     a leaf whose own tree is up to ~13 days early or late may be present here and not in the G-buffer, or the reverse;
//   - the bark's relief (barkHeight) is its mean: albedo x 0.9; the leaf's atlas normal and the lean of its normal toward
//     the crown's (a raster stand-in for the crown as a mass) are not applied: the card's own normal, toward the eye;
//   - transmission: the tracer's foliage lobe is albedo x LEAF x param; param is chosen so its luminance is that of the
//     G-buffer's (T0 (albedo / R0)^0.85 x thinness x 0.9), its hue is the tracer's;
//   - left out, as README asks: the baked crown terms (the beam through the crown, sky visibility in the crown); the
//     traced crown accounts for both.
import { MAT } from "../lighting.js";
import { SPECIES, PIGMENT_WGSL, speciesTable, SP_FLOATS } from "./species.js";
import { VERTEX_BYTES } from "./grow.js";
import { INST_FLOATS } from "./place.js";

const MASK_N = 128;   // texels a side of a tile's cut-out and leaf data (the atlas's mip of this size)
const HEAD = 16;      // u32: day, layers, mask side, mask offset, spare; then 16 floats of species per layer

/**
 * forms: index.js forms (mesh grown); atlas: paintAtlas() output (CPU mips); layerOfSpecies: Map species -> atlas
 * species slot; TILES; instData: the live instance array (lidar + streamed pools); count: its length in instances;
 * day: day of year now; site: { lat, elevation }; lod: 0 or 1.
 */
export function traceVeg({ forms, atlas, layerOfSpecies, TILES, instData, count, day, site, lod = 1 }) {
  // ---- forms ----
  const out = forms.map((f) => {
    const m = f.mesh, nv = m.count, dv = new DataView(m.vertices.buffer ?? m.vertices, m.vertices.byteOffset ?? 0);
    const I = lod === 0 ? m.indices0 : m.indices1, nt = I.length / 3;
    const positions = new Float32Array(nv * 3), normals = new Float32Array(nv * 3), uvs = new Float32Array(nv * 2);
    const occ = new Float32Array(nv), tile = new Uint8Array(nv), rnd = new Uint8Array(nv), kind = new Uint8Array(nv);
    for (let k = 0; k < nv; k++) {
      const o = k * VERTEX_BYTES;
      for (let a = 0; a < 3; a++) { positions[k * 3 + a] = dv.getFloat32(o + 4 * a, true); normals[k * 3 + a] = Math.max(-1, dv.getInt8(o + 12 + a) / 127); }
      occ[k] = Math.max(0, dv.getInt8(o + 15) / 127);
      const u = dv.getFloat32(o + 16, true);
      uvs[k * 2] = u - 2 * Math.floor(u * 0.5); uvs[k * 2 + 1] = dv.getFloat32(o + 20, true);
      tile[k] = dv.getUint8(o + 24); rnd[k] = dv.getUint8(o + 25); kind[k] = dv.getUint8(o + 26);
    }
    // One code per triangle: bit 0 leaf, 1..6 atlas layer, 7 mirrored tile, 8..15 the card's random, 16..22 exposure.
    const base = layerOfSpecies.get(f.species) * TILES, triAttr = new Float32Array(nt);
    for (let t = 0; t < nt; t++) {
      const a = I[t * 3], b = I[t * 3 + 1], c = I[t * 3 + 2];
      const leaf = kind[a] > 127 ? 1 : 0, layer = base + (leaf ? tile[a] % TILES : 0), mirror = leaf && tile[a] >= TILES ? 1 : 0;
      const sunny = Math.round(Math.min(1, (occ[a] + occ[b] + occ[c]) / 3) * 127);
      triAttr[t] = leaf | (layer << 1) | (mirror << 7) | (rnd[a] << 8) | (sunny << 16);
    }
    return { positions, normals, uvs, indices: I, triAttr };
  });

  // ---- data: header, species per atlas layer, the leaf texels ----
  const NL = atlas.layers, spT = speciesTable(site.lat, site.elevation), speciesOfLayer = new Array(NL);
  for (const [s, k] of layerOfSpecies) for (let t = 0; t < TILES; t++) speciesOfLayer[k * TILES + t] = s;
  const mip = Math.max(0, Math.round(Math.log2(atlas.size / MASK_N))), mn = atlas.size >> mip;
  const maskOff = HEAD + NL * SP_FLOATS;
  const data = new Uint32Array(maskOff + NL * mn * mn), f32 = new Float32Array(data.buffer);
  f32[0] = day; data[1] = NL; data[2] = mn; data[3] = maskOff;
  for (let L = 0; L < NL; L++) {
    f32.set(spT.subarray(speciesOfLayer[L] * SP_FLOATS, (speciesOfLayer[L] + 1) * SP_FLOATS), HEAD + L * SP_FLOATS);
    const A = atlas.A[L][mip], N = atlas.N[L][mip], o = maskOff + L * mn * mn;
    // Per texel: r luminance, g the leaf's random, b thinness (N.b), a bit 0 opaque (alpha >= 0.5), bit 1 blade (A.b > 0.5).
    for (let p = 0; p < mn * mn; p++) data[o + p] = A[p * 4] | (A[p * 4 + 1] << 8) | (N[p * 4 + 2] << 16) | (((A[p * 4 + 3] >= 128 ? 1 : 0) | (A[p * 4 + 2] > 127 ? 2 : 0)) << 24);
  }

  // ---- instances in a box (pt.js calls this whenever it rebuilds the near field) ----
  function instancesIn(box, margin = 30) {
    const sel = [];
    for (let k = 0; k < count; k++) {
      const o = k * INST_FLOATS, x = instData[o], z = instData[o + 2];
      if (instData[o + 3] > 0 && x >= box.x0 - margin && x <= box.x1 + margin && z >= box.z0 - margin && z <= box.z1 + margin) sel.push(k);
    }
    const instances = new Float32Array(sel.length * 16), instanceForm = new Uint32Array(sel.length);
    sel.forEach((k, j) => {
      const o = k * INST_FLOATS, H = instData[o + 3], R = instData[o + 4], ang = instData[o + 5], fi = Math.round(instData[o + 7]);
      const m = forms[fi].mesh;
      // shaders.js place(): sy = H / top; sxz = sy * clamp(R * 1.25 / (crownRadius * sy), 0.72, 1.6); rotY(c, s).
      const sy = H / m.top, sxz = sy * Math.min(1.6, Math.max(0.72, R * 1.25 / (m.crownRadius * sy))), c = Math.cos(ang), s = Math.sin(ang);
      instances.set([c * sxz, 0, -s * sxz, instData[o], 0, sy, 0, instData[o + 1], s * sxz, 0, c * sxz, instData[o + 2],
        instData[o + 8], instData[o + 9], instData[o + 10], instData[o + 11]], j * 16);
      instanceForm[j] = fi;
    });
    return { instances, instanceForm };
  }

  const wgsl = PIGMENT_WGSL + /* wgsl */`
fn veg_f(i: u32) -> f32 { return bitcast<f32>(modData[i]); }
fn veg_v4(i: u32) -> vec4f { return vec4f(veg_f(i), veg_f(i + 1u), veg_f(i + 2u), veg_f(i + 3u)); }
fn veg_species(layer: u32) -> Species { let o = ${HEAD}u + layer * ${SP_FLOATS}u; return Species(veg_v4(o), veg_v4(o + 4u), veg_v4(o + 8u), veg_v4(o + 12u)); }
struct VegCode { leaf: bool, layer: u32, card: f32, sunny: f32, mirror: bool }
fn veg_code(attr: f32) -> VegCode {
  let c = u32(attr + 0.5);
  var o: VegCode;
  o.leaf = (c & 1u) == 1u; o.layer = (c >> 1u) & 63u; o.mirror = ((c >> 7u) & 1u) == 1u;
  o.card = f32((c >> 8u) & 255u) / 255.0; o.sunny = f32((c >> 16u) & 127u) / 127.0;
  return o;
}
/** The leaf texel (nearest) of the coarse copy: r luminance, g leaf random, b thinness; w bits: 1 opaque, 2 blade. */
fn veg_texel(k: VegCode, uv: vec2f) -> vec4u {
  let n = modData[2]; let u = select(uv.x, 1.0 - uv.x, k.mirror);
  let x = clamp(vec2i(vec2f(u, uv.y) * f32(n)), vec2i(0), vec2i(i32(n) - 1));
  let w = modData[modData[3] + k.layer * n * n + u32(x.y) * n + u32(x.x)];
  return vec4u(w & 255u, (w >> 8u) & 255u, (w >> 16u) & 255u, w >> 24u);
}
fn veg_leafRand(card: f32, texel: f32) -> f32 { return fract(card * 0.63 + texel * 0.37 + card * texel * 3.0); }
fn mod_opaque(attr: f32, uv: vec2f) -> bool {
  let k = veg_code(attr);
  if (!k.leaf) { return true; }
  let t = veg_texel(k, uv);
  if ((t.w & 1u) == 0u) { return false; }
  if ((t.w & 2u) == 0u) { return true; }
  // Leaf fall, as the G-buffer discards a blade whose leaf is down (the tree's lateness taken as 0: see trace.js).
  let pg = leafPigments(veg_species(k.layer), veg_f(0u), 0.0, k.sunny, veg_leafRand(k.card, f32(t.y) / 255.0), 0.5, 1.0);
  return pg.present >= 0.5;
}
fn mod_surface(m: ModHit) -> Surf {
  var s: Surf; s.N = m.N; s.ng = m.ng; s.metal = 0.0; s.f0cut = 0.0; s.coat = 0.0; s.emis = vec3f(0.0); s.param = 0.0;
  let k = veg_code(m.attr);
  let sp = veg_species(k.layer);
  if (!k.leaf) { s.albedo = sp.bark.rgb * 0.9; s.rough = 0.85; s.mat = ${MAT.default}; return s; }
  let t = veg_texel(k, m.uv);
  let blade = (t.w & 2u) != 0u;
  // shaders.js fs: the pigments of this leaf on this tree (inst: vigour, tendency to red, lateness, openness).
  let pg = leafPigments(sp, veg_f(0u), m.inst.z, k.sunny, veg_leafRand(k.card, f32(t.y) / 255.0), m.inst.y, m.inst.x);
  var alb = sp.bark.rgb * 1.3;
  if (blade) { alb = leafRefl(pg.load) * (f32(t.x) / 255.0 * 1.9921875); }
  if (dot(s.N, m.V) < 0.0) { s.N = -s.N; }
  s.albedo = alb;
  s.rough = mix(0.62, 0.36, sp.spring.w);
  s.mat = ${MAT.foliage};
  // lighting.js leaf transmission T0 (albedo / R0)^0.85 x thinness x 0.9, carried as the tracer's albedo x LEAF x param.
  let T = vec3f(0.50, 0.50, 0.40) * pow(max(alb, vec3f(1e-4)) / vec3f(0.46, 0.46, 0.40), vec3f(0.85)) * select(0.0, f32(t.z) / 255.0 * 0.9, blade);
  s.param = luma(T) / max(luma(alb * LEAF), 1e-5);
  return s;
}`;
  const tris = out.reduce((a, f) => a + f.indices.length / 3, 0);
  return { forms: out, instancesIn, data, wgsl, margin: 30, info: { lod, forms: out.length, tris, maskN: mn, layers: NL, day } };
}
