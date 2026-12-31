// The aircraft's passes: the generated airframe (aircraft/c172/build.js: parts, materials, skin charts) into the
// G-buffer and the shadow cascades; glazing, lamp lenses and the spinning propeller's disc in the forward pass.
//
// What the fragment shader adds to the modelled geometry, all evaluated analytically per pixel (no texture budget, no
// resolution limit, filtered by the pixel's footprint):
//   - the skin charts: every seam (butt joint, lap), rivet row, screw row and piano hinge of the layout the generators
//     declared in the surface's own parameters, with rivet heads at a true pitch, and the sheet dished between the rows
//     ("oil-canning") so reflections break up as on real sheet aluminium;
//   - the livery from body position (livery.js), the registration from a texture drawn at load;
//   - paint as a clear-coated base with orange peel; bare, brushed, cast and anodised metal; rubber, vinyl, leather,
//     fabric, carpet as procedural grains; wear where it occurs.
import { uploadCellMips } from "../../../aircraft/c172-mips.js";
import { shader } from "../gpu.js";
import { FIT } from "../fit.js";
import { FRAME_WGSL, ATMOS_WGSL, BRDF_WGSL } from "../shaders/common.js";
import { GBUF_WGSL } from "../terrain.js";
import { MAT } from "../lighting.js";
import { LIVERY_WGSL, drawRegistration } from "./c172/livery.js";
import { REFLECTION_WGSL } from "./c172/reflection.js";
import { X, Y } from "./c172/lines.js";
import { PANEL, IN } from "../../../aircraft/c172-geometry.js";
import { bakeOcclusion } from "./gpu-ao.js";
import { packVertices, VERT_BYTES } from "./geom/pack.js";
import { breathe } from "../../../gfx/turns.js";

const MAX_MATERIALS = 160, MAX_CHARTS = 64;
export const KIND = { plain: 0, paint: 1, metal: 2, glass: 3, emissive: 4, art: 5, cavity: 6, trim: 7 };
export const GRAIN = { none: 0, orangepeel: 1, brushed: 2, cast: 3, leather: 4, vinyl: 5, fabric: 6, carpet: 7, pebble: 8, rubber: 9, tread: 10, anodised: 11, wrinkle: 12, heat: 13, grip: 14 };
export const LINE = { none: 0, butt: 1, lap: 2, rivets: 3, double: 4, screws: 5, hinge: 6 };

const PART_WGSL = /* wgsl */`
// model: part -> the world's axes about the CAMERA (this frame's; prevModel the last frame's), its translation taken in
// double precision by update(). World coordinates in f32 step by 6 cm 1,000 km from the origin: the SR-71's panel shook.
struct Part { model: mat4x4f, prevModel: mat4x4f, flags: vec4f, extra: vec4f }   // flags: x interior, y ambient share, z livery zone, w glass mode or prop angle. extra: prop disc sweep (rad per exposure)
// base: rgb + metallic; surf: roughness, coat, kind, emissive (cd/m^2); fx: grain, f0cut, printed (panelLit), and for art inkOnly, for trim its sort: 0 moulded, 1 perforated, 2 the glareshield's vinyl
struct Material { base: vec4f, surf: vec4f, fx: vec4f }
struct Materials { m: array<Material, ${MAX_MATERIALS}> }
struct Line { a: vec4f, b: vec4f }          // a: pos, lo, hi, kind;  b: pitch, off, side, strength
struct Chart { range: vec4u, feat: vec4u, bays: vec4f }   // range: s start, s count, t start, t count; feat: start, count; bays: depth, seed
struct Charts { c: array<Chart, ${MAX_CHARTS}> }
struct Feature { a: vec4f, b: vec4f }       // a: s, t, half s (m), half t (m);  b: corner r (m), 0 rect | 1 disc, line kind, pitch
`;

// A model's own surfaces (model.shading.wgsl, e.g. sr71/hero-shade.js) define modelSurface(); the 172's paint is the
// livery path below, so its stub answers on = 0.
const MS_WGSL = /* wgsl */`
struct MS { n: vec3f, albedo: vec3f, metal: f32, rough: f32, coat: f32, occ: f32, on: f32 }
`;
const MS_STUB = /* wgsl */`
fn modelSurface(ids: vec4u, p: vec3f, uv: vec2f, nb: vec3f, fw: f32) -> MS { var o: MS; o.on = 0.0; return o; }
`;
// Where hands go in the 172's cabin, x forward and y up (cabin.js: the inner handle at FS 36.5, WL 4.6; the window's latch at FS 47, WL 12.6;
// the post beside the windscreen, held on the way in: FS 29, WL 20), and the doors' window sill.
const V2 = (fs, wl) => `vec2f(${X(fs).toFixed(4)}, ${Y(wl).toFixed(4)})`;
const HANDS_WGSL = `const HAND_A = ${V2(36.5, 4.6)}; const HAND_B = ${V2(47, 12.6)}; const HAND_C = ${V2(29, 20)}; const SILL_Y = ${Y(13).toFixed(4)}; const JOINT_HI = ${Y(24.3).toFixed(4)}; const JOINT_X = ${X(30.6).toFixed(4)}; const JOINT_LO = ${Y(-8.4).toFixed(4)};\n`
  // (the kick panel: cabin.js, a box about FS 21.7, WL 2.65, half 6.1 by 9.25 in, its face 19.5 in out; the shelf's joins at BL 11.4 and its scuff: CHOSEN; WL 11 on the panel's face)
  + `const KICK = vec3f(${X(21.7).toFixed(4)}, ${Y(2.65).toFixed(4)}, ${(19.2 * IN).toFixed(4)}); const KICK_H = vec2f(${(6.1 * IN).toFixed(4)}, ${(9.25 * IN).toFixed(4)}); const JOIN_Z = ${(11.4 * IN).toFixed(4)}; const SCUFF = vec2f(${(-6.2 * IN).toFixed(4)}, ${X(20.2).toFixed(4)}); const PANEL_Y0 = ${Y(11).toFixed(4)}; const PANEL_W0 = 11.0;\n`;
/**
 * How much of the cabin's light reaches a place on the 172's panel, 0.25 to 1. The shelf overhead hides the sky from its top, the two people in front of
 * it hide most of the middle, and the door windows leave the most at its ends, the left first: its window is the nearer. CHOSEN against photographs of
 * panels by day, whose dials are two to three times as bright low and outboard as under the shelf. No texture: two noises.
 */
const panelLightWgsl = (on) => !on ? "fn panelLight(p: vec3f) -> f32 { return 1.0; }\n" : /* wgsl */`
fn panelLight(p: vec3f) -> f32 {
  let up = (p.y - ${Y(PANEL.bottomWL).toFixed(4)}) / ${((PANEL.topWL - PANEL.bottomWL) * IN).toFixed(4)};
  let off = abs(p.x - ${X(PANEL.fs).toFixed(4)} + (p.y - ${Y(PANEL.midWL).toFixed(4)}) * ${(-Math.tan(PANEL.lean)).toFixed(5)});
  let here = smoothstep(0.16, 0.07, off) * smoothstep(1.16, 1.08, up);
  if (here <= 0.0) { return 1.0; }
  let ends = 0.92 * exp(-(p.z + ${(PANEL.halfWidth * IN).toFixed(4)}) / 0.20) + 0.62 * exp((p.z - ${(PANEL.halfWidth * IN).toFixed(4)}) / 0.17);
  let shelf = mix(0.24, 1.0, smoothstep(1.02, 0.25, up + (vnoise(p.zy * 5.0 + 2.0) - 0.5) * 0.18));
  let f = shelf * (0.50 + 0.50 * sat(ends)) * (0.88 + 0.24 * vnoise(p.zy * 9.0 + 40.0));
  return mix(1.0, clamp(f, 0.0, 1.0), here);
}
`;
/**
 * The painted sheets of the 172's instrument panel, by place on its face (inches: b across, w up): three pieces, each its own batch of paint, with a seam
 * between them; the hairs that keys, headset plugs and rings leave. Hard lines only: a sheet of paint is not cloudy. 3 noises, no texture.
 * (Another model's wrinkle paint, the SR-71's, has none of that: its old mottling stays.)
 */
const panelSheetWgsl = (on) => !on ? "fn panelSheet(p: vec3f, fw: f32) -> vec3f { return vec3f(1.054 * (0.72 + 0.62 * vnoise(p.zy * 17.0) + 0.28 * vnoise(p.zy * 71.0))); }\n" : /* wgsl */`
fn panelSheet(p: vec3f, fw: f32) -> vec3f {
  let b = p.z / 0.0254; let w = (p.y - PANEL_Y0) / 0.0254 + PANEL_W0; let fi = fw / 0.0254;
  var c = vec3f(1.0);
  let left = b < 0.3 && w > 8.42;
  if (left && w < 11.80) { c = vec3f(1.20, 1.17, 1.12); } else if (left && b > -4.02) { c = vec3f(0.93, 0.94, 0.97); } else if (!left) { c = vec3f(0.84, 0.85, 0.88); }
  if (left) {
    let d = select(b + 4.02, w - 11.80, abs(w - 11.80) < abs(b + 4.02) || w < 11.80);
    if (abs(d) < 0.3) { let line = smoothstep(0.018 + fi * 0.6, max(0.018 - fi * 0.6, 0.0), abs(d)) * sat(0.045 / max(fi, 1e-4)); c *= (1.0 - 0.75 * line) * (1.0 + 0.55 * exp(-pow((d + 0.036) / (0.018 + fi * 0.5), 2.0)) * sat(0.03 / max(fi, 1e-4))); }
  }
  // Hairs 2 to 5 cm long in a few places, paler than the paint.
  let where_ = smoothstep(0.56, 0.68, vnoise(vec2f(b, w) * 0.33 + 7.0)) * sat(1.8 - fw * 900.0);
  if (where_ > 0.0) { let t = 1.3 * vnoise(vec2f(b, w) * 0.2) + 0.4; let u = vec2f(b * cos(t) + w * sin(t), w * cos(t) - b * sin(t) + 0.10 * sin(b * 1.3)); c *= 1.0 + 1.3 * where_ * smoothstep(0.88, 0.95, vnoise(vec2f(u.x * 0.8, u.y * 13.0))); }
  return c;
}
`;
const acWgsl = (shading) => FRAME_WGSL + GBUF_WGSL + PART_WGSL + HANDS_WGSL + panelLightWgsl(!shading) + panelSheetWgsl(!shading) + /* wgsl */`
@group(0) @binding(0) var<uniform> F: Frame;
@group(1) @binding(0) var<uniform> P: Part;
@group(1) @binding(1) var<uniform> M: Materials;
@group(1) @binding(2) var<uniform> CH: Charts;
@group(1) @binding(3) var<storage, read> LN: array<Line>;
@group(1) @binding(4) var<storage, read> FT: array<Feature>;
@group(1) @binding(5) var artT: texture_2d<f32>;
@group(1) @binding(6) var regT: texture_2d<f32>;
@group(1) @binding(7) var linS: sampler;
struct VOut {
  @builtin(position) pos: vec4f,
  @location(0) cur: vec4f,
  @location(1) prev: vec4f,
  @location(2) normal: vec3f,
  @location(3) @interpolate(flat) ids: vec4u,
  @location(4) ao: vec2f,
  @location(5) local: vec3f,
  @location(6) uv: vec4f,
  @location(7) nb: vec3f,
}
// The packed vertex (32 B: position f32x3, octahedral normal snorm16x2 (Cigolle et al. 2014), chart coordinates f32x2,
// chart scales f16x2, ids u8x4).
fn octDecode(e: vec2f) -> vec3f {
  var n = vec3f(e, 1.0 - abs(e.x) - abs(e.y));
  if (n.z < 0.0) { n = vec3f((1.0 - abs(n.yx)) * select(vec2f(-1.0), vec2f(1.0), n.xy >= vec2f(0.0)), n.z); }
  return normalize(n);
}
@vertex fn vs(@location(0) p: vec3f, @location(1) ne: vec2f, @location(2) st: vec2f, @location(4) sc: vec2f, @location(3) k: vec4u) -> VOut {
  var o: VOut;
  let n = octDecode(ne); let uv = vec4f(st, sc);
  let rel = curve((P.model * vec4f(p, 1.0)).xyz);
  o.pos = F.viewProj * vec4f(rel, 1.0);
  o.cur = F.viewProjNJ * vec4f(rel, 1.0);
  o.prev = F.prevViewProj * vec4f(curve((P.prevModel * vec4f(p, 1.0)).xyz), 1.0);
  o.normal = (P.model * vec4f(n, 0.0)).xyz;
  o.ids = k; o.ao = vec2f(k.yw) / 255.0; o.local = p; o.uv = uv; o.nb = n;
  return o;
}
@vertex fn vsShadow(@location(0) p: vec3f) -> @builtin(position) vec4f {
  return F.viewProj * vec4f(curve((P.model * vec4f(p, 1.0)).xyz), 1.0);
}
fn wrapd(c: f32, sp: f32) -> f32 { return (fract(c / sp + 0.5) - 0.5) * sp; }
fn hash11(x: f32) -> f32 { return fract(sin(x * 127.1 + 311.7) * 43758.5453); }
fn noise3(p: vec3f) -> f32 {
  // Value noise from three plane projections (cheap, no visible axis).
  return (vnoise(p.xy + p.z * vec2f(0.37, 0.71)) + vnoise(p.yz * 1.03 + p.x * vec2f(0.53, 0.29) + 7.0) + vnoise(p.zx * 0.97 + p.y * vec2f(0.61, 0.43) + 3.0)) / 3.0;
}
// d: slope across (x) and along (y) the line, z: darkening, w: cavity
// A domed rivet head (AN470-style universal head, radius R) at q metres from its centre; fw the pixel's footprint.
fn dome(q: vec2f, R: f32, fw: f32) -> vec4f {
  let r = length(q);
  let fade = sat(1.7 - fw / (R * 0.7));
  if (r > R * 1.7 || fade <= 0.0) { return vec4f(0.0); }
  let k = smoothstep(R * 1.08, R * 0.80, r);
  let ring = smoothstep(R * 0.85, R * 1.02, r) * smoothstep(R * 1.6, R * 1.08, r);
  return vec4f(-q / R * 0.85 * k * fade, ring * 0.30 * fade, ring * 0.35 * fade);
}
// A screw head (pan/truss head with a cross recess).
fn screw(q: vec2f, R: f32, fw: f32) -> vec4f {
  let r = length(q);
  let fade = sat(1.7 - fw / (R * 0.6));
  if (r > R * 1.6 || fade <= 0.0) { return vec4f(0.0); }
  let k = smoothstep(R * 1.05, R * 0.9, r) * smoothstep(R * 0.55, R * 0.8, r);
  let ring = smoothstep(R * 0.9, R * 1.02, r) * smoothstep(R * 1.5, R * 1.08, r);
  let slot = max(smoothstep(R * 0.16, R * 0.06, abs(q.x)) * step(abs(q.y), R * 0.62), smoothstep(R * 0.16, R * 0.06, abs(q.y)) * step(abs(q.x), R * 0.62));
  return vec4f(-q / R * 0.9 * k * fade, (ring * 0.35 + slot * 0.8) * fade, (ring * 0.4 + slot * 0.6) * fade);
}
// One line of a chart at signed distance d across it (m) and position t along it (m).
fn lineDetail(L: Line, d: f32, t: f32, fw: f32) -> vec4f {
  let kind = i32(L.a.w + 0.5); let pitch = L.b.x; let off = L.b.y; let side = L.b.z; let str = L.b.w;
  let w = max(0.0008, fw * 0.6);
  let thin = min(1.0, 0.0011 / w);
  var o = vec4f(0.0);
  if (kind == ${LINE.butt}) {
    let g = exp(-d * d / (w * w)) * thin;
    o = vec4f(d / w * g * 1.3, 0.0, g * 0.75, g * 0.6);
  } else if (kind == ${LINE.lap}) {
    // The upper sheet is on the "side" side: a step down across the line, its edge catching the light, a shadow at its foot.
    let e = d * side;
    let g = exp(-e * e / (w * w)) * thin;
    let foot = exp(-(e + w * 1.3) * (e + w * 1.3) / (w * w)) * thin;
    o = vec4f(side * g * 0.9, 0.0, foot * 0.45, foot * 0.5);
    if (pitch > 0.0) { let r = dome(vec2f(e - off, wrapd(t, pitch)), 0.0030, fw); o += vec4f(r.x * side, r.yzw); o.z += exp(-(e - off) * (e - off) / (w * w * 6.0)) * 0.035 * sat(fw / 0.002 - 0.7) * thin; }
  } else if (kind == ${LINE.rivets} || kind == ${LINE.double}) {
    let sp = select(0.0, 0.0085, kind == ${LINE.double});
    let e = abs(d - off * side) - sp;
    o = dome(vec2f(e, wrapd(t + select(0.0, pitch * 0.5, d - off * side < 0.0 && sp > 0.0), pitch)), 0.0030, fw);
    o.x *= select(1.0, sign(d - off * side), sp > 0.0);
    o.z += exp(-e * e / (w * w * 6.0)) * 0.035 * sat(fw / 0.002 - 0.7) * thin;
  } else if (kind == ${LINE.screws}) {
    let g = exp(-d * d / (w * w)) * thin;
    o = vec4f(d / w * g * 1.3, 0.0, g * 0.75, g * 0.6);
    let r = screw(vec2f(d * side - off, wrapd(t, pitch)), 0.0042, fw); o += vec4f(r.x * side, r.yzw);
  } else if (kind == ${LINE.hinge}) {
    // A piano hinge: a 5 mm barrel along the line in 15 mm knuckles.
    let R = 0.0026; let k = smoothstep(R * 1.25, R * 0.9, abs(d)) * sat(1.6 - fw / R);
    let gap = smoothstep(0.0012, 0.0004, abs(wrapd(t, 0.015)));
    o = vec4f(-d / R * 0.8 * k, 0.0, k * gap * 0.6 + smoothstep(R * 1.0, R * 1.5, abs(d)) * smoothstep(R * 2.4, R * 1.5, abs(d)) * 0.3, k * gap * 0.5);
  }
  return o * str;
}
struct Skin { g: vec2f, dark: f32, cav: f32 }
// The nearest in-range lines either side of c on one axis of a chart: returns their indices (or -1).
fn neighbours(start: u32, count: u32, c: f32, other: f32) -> vec2i {
  var lo = 0; var hi = i32(count);
  for (var k = 0; k < 9; k++) { if (lo >= hi) { break; } let mid = (lo + hi) / 2; if (LN[start + u32(mid)].a.x <= c) { lo = mid + 1; } else { hi = mid; } }
  var jl = lo - 1; var jr = lo;
  for (var k = 0; k < 4; k++) { if (jl < 0) { break; } let L = LN[start + u32(jl)]; if (other >= L.a.y && other <= L.a.z) { break; } jl--; if (k == 3) { jl = -1; } }
  for (var k = 0; k < 4; k++) { if (jr >= i32(count)) { jr = -1; break; } let L = LN[start + u32(jr)]; if (other >= L.a.y && other <= L.a.z) { break; } jr++; if (k == 3) { jr = -1; } }
  if (jr >= i32(count)) { jr = -1; }
  return vec2i(jl, jr);
}
fn skin(chart: u32, uv: vec4f, fw: f32, p: vec3f) -> Skin {
  var s: Skin; s.g = vec2f(0.0); s.dark = 0.0; s.cav = 0.0;
  let C = CH.c[min(chart, ${MAX_CHARTS - 1}u)];
  let c = uv.xy; let sc = max(uv.zw, vec2f(1e-4));
  var edge: array<vec2f, 2>;   // per axis: metres to the left and right neighbour (or -1)
  var bay = vec2f(0.0);
  for (var ax = 0; ax < 2; ax++) {
    let start = select(C.range.x, C.range.z, ax == 1); let count = select(C.range.y, C.range.w, ax == 1);
    let cc = select(c.x, c.y, ax == 1); let oo = select(c.y, c.x, ax == 1);
    let m = select(sc.x, sc.y, ax == 1); let mo = select(sc.y, sc.x, ax == 1);
    edge[ax] = vec2f(-1.0);
    if (count == 0u) { continue; }
    let nb = neighbours(start, count, cc, oo);
    for (var q = 0; q < 2; q++) {
      let j = select(nb.x, nb.y, q == 1);
      if (j < 0) { continue; }
      let L = LN[start + u32(j)];
      let d = (cc - L.a.x) * m;
      if (q == 0) { edge[ax].x = d; bay[ax] = f32(j) + 1.0; } else { edge[ax].y = -d; }
      if (abs(d) < 0.03) {
        let r = lineDetail(L, d, oo * mo, fw);
        if (ax == 0) { s.g += r.xy; } else { s.g += r.yx; }
        s.dark += r.z; s.cav += r.w;
      }
    }
  }
  // Oil-canning: the sheet between its rivet lines is never flat. Each bay bulges or dishes by its own amount.
  let depth = C.bays.x;
  if (depth > 0.0) {
    let hs = edge[0].x >= 0.0 && edge[0].y >= 0.0; let ht = edge[1].x >= 0.0 && edge[1].y >= 0.0;
    let ws = edge[0].x + edge[0].y; let wt = edge[1].x + edge[1].y;
    let xs = select(0.5, edge[0].x / max(ws, 1e-4), hs); let xt = select(0.5, edge[1].x / max(wt, 1e-4), ht);
    let id = bay.x * 17.0 + bay.y * 131.0 + C.bays.y * 7.0 + f32(chart);
    let amp = depth * (hash11(id) * 1.5 - 0.45) * (0.65 + 0.7 * noise3(p * 2.3));
    // Narrow bays are stiff, very wide ones are not one bay: fade both.
    let as_ = select(0.0, smoothstep(0.03, 0.10, ws) * smoothstep(1.6, 0.9, ws), hs);
    let at_ = select(0.0, smoothstep(0.03, 0.10, wt) * smoothstep(1.6, 0.9, wt), ht);
    let es = select(1.0, sin(3.14159 * xs) * sin(3.14159 * xs), hs); let et = select(1.0, sin(3.14159 * xt) * sin(3.14159 * xt), ht);
    s.g += amp * vec2f(sin(6.28318 * xs) * et * as_, sin(6.28318 * xt) * es * at_ * select(1.0, clamp(ws / max(wt, 1e-3), 0.4, 2.5), hs));
    // And a slower wander of the whole sheet.
    s.g += depth * 0.35 * (vec2f(noise3(p * 5.1 + 11.0), noise3(p * 5.1 + 37.0)) - 0.5);
  }
  // Features: access panels, caps, single fasteners.
  for (var k = 0u; k < min(C.feat.y, 24u); k++) {
    let f = FT[C.feat.x + k];
    let q = (c - f.a.xy) * sc;
    let ext = max(f.a.z, f.a.w) + 0.02;
    if (abs(q.x) > ext || abs(q.y) > ext) { continue; }
    var sd: f32; var grad: vec2f; var along: f32;
    if (f.b.y > 0.5) { let r = length(q); sd = r - f.a.z; grad = q / max(r, 1e-5); along = atan2(q.y, q.x) * f.a.z; }
    else {
      let h = f.a.zw - f.b.x; let e = abs(q) - h; let o = max(e, vec2f(0.0));
      sd = length(o) + min(max(e.x, e.y), 0.0) - f.b.x;
      grad = select(select(vec2f(0.0, sign(q.y)), vec2f(sign(q.x), 0.0), e.x > e.y), normalize(o) * sign(q), length(o) > 1e-5);
      along = select(q.x, q.y, e.x > e.y);
    }
    if (abs(sd) < 0.03) {
      var L: Line; L.a = vec4f(0.0, -1e9, 1e9, f.b.z); L.b = vec4f(f.b.w, 0.009, -1.0, 1.0);
      let r = lineDetail(L, sd, along, fw);
      s.g += grad * r.x; s.dark += r.z; s.cav += r.w;
    }
  }
  return s;
}
` + LIVERY_WGSL + MS_WGSL + (shading?.wgsl ?? MS_STUB) + /* wgsl */`
// A material's micro-detail: xyz a normal offset in the body frame, w a signed albedo / roughness modulation.
fn grain(kind: i32, p: vec3f, n: vec3f, fg: f32) -> vec4f {
  var o = vec4f(0.0);
  if (kind == ${GRAIN.orangepeel}) {
    // Only where the pixel resolves it: past the fades the six noises (72 hashes) are not evaluated (budget: r budget-sr71).
    let f1 = sat(1.6 - fg * 150.0); let f2 = sat(1.6 - fg * 700.0);
    if (f1 > 0.0) { o = vec4f((vec3f(noise3(p * 110.0), noise3(p * 110.0 + 19.0), noise3(p * 110.0 + 41.0)) - 0.5) * 0.010 * f1, 0.0); }
    if (f2 > 0.0) { o += vec4f((vec3f(noise3(p * 520.0), noise3(p * 520.0 + 23.0), noise3(p * 520.0 + 47.0)) - 0.5) * 0.012 * f2, 0.0); }
  } else if (kind == ${GRAIN.brushed} || kind == ${GRAIN.anodised}) {
    // Brushing runs along the part's longest direction, taken as body x for skins and tubes alike: fine streaks.
    let u = dot(p, vec3f(0.12, 0.83, 0.54)); let v = dot(p, vec3f(0.31, -0.52, 0.80));
    let f = sat(1.6 - fg * 2600.0);
    let s = vnoise(vec2f(u * 2400.0, p.x * 9.0)) + vnoise(vec2f(v * 2000.0, p.x * 7.0 + 3.0)) - 1.0;
    o = vec4f(vec3f(0.0, s, s * 0.7) * 0.05 * f, s * 0.25 * f + (noise3(p * 14.0) - 0.5) * 0.12);
  } else if (kind == ${GRAIN.cast} || kind == ${GRAIN.pebble} || kind == ${GRAIN.wrinkle}) {
    let fr = select(1500.0, 900.0, kind == ${GRAIN.wrinkle}); let am = select(0.20, 0.34, kind == ${GRAIN.wrinkle});
    let f = sat(1.6 - fg * fr * 1.2);
    let g = vec3f(noise3(p * fr), noise3(p * fr + 13.0), noise3(p * fr + 29.0)) - 0.5;
    o = vec4f(g * am * f, g.x * 0.2 * f);
  } else if (kind == ${GRAIN.leather} || kind == ${GRAIN.vinyl}) {
    let fr = select(700.0, 1100.0, kind == ${GRAIN.vinyl});
    let f = sat(1.6 - fg * fr * 1.2);
    // Cells: two octaves, creased between.
    let a = noise3(p * fr); let b = noise3(p * fr * 2.7 + 5.0);
    let g = vec3f(a - 0.5, noise3(p * fr + 17.0) - 0.5, b - 0.5);
    o = vec4f(g * select(0.30, 0.20, kind == ${GRAIN.vinyl}) * f, (a * b - 0.25) * 0.5 * f + (noise3(p * 9.0) - 0.5) * 0.10);
  } else if (kind == ${GRAIN.fabric}) {
    // A plain weave: threads 0.9 mm apart crossing in the plane most square to the normal.
    let an = abs(n); var q: vec2f;
    if (an.x > an.y && an.x > an.z) { q = p.yz; } else if (an.y > an.z) { q = p.xz; } else { q = p.xy; }
    q = q * 1100.0;
    let f = sat(1.6 - fg * 1100.0 * 1.4);
    let wu = sin(q.x * 6.28318); let wv = sin(q.y * 6.28318);
    let over = step(0.0, sin(q.x * 3.14159) * sin(q.y * 3.14159));
    let h = mix(wu, wv, over);
    o = vec4f(vec3f(cos(q.x * 6.28318) * (1.0 - over), cos(q.y * 6.28318) * over, 0.0) * 0.35 * f, h * 0.18 * f + (noise3(p * 60.0) - 0.5) * 0.16);
  } else if (kind == ${GRAIN.carpet}) {
    let f = sat(1.6 - fg * 900.0);
    let g = vec3f(noise3(p * 800.0), noise3(p * 800.0 + 13.0), noise3(p * 800.0 + 29.0)) - 0.5;
    o = vec4f(g * 0.9 * f, g.x * 0.55 * f + (noise3(p * 25.0) - 0.5) * 0.25);
  } else if (kind == ${GRAIN.rubber} || kind == ${GRAIN.tread}) {
    let f = sat(1.6 - fg * 900.0);
    let g = vec3f(noise3(p * 700.0), noise3(p * 700.0 + 13.0), noise3(p * 700.0 + 29.0)) - 0.5;
    o = vec4f(g * 0.14 * f, (noise3(p * 30.0) - 0.5) * 0.3);
  } else if (kind == ${GRAIN.heat}) {
    o = vec4f(0.0, 0.0, 0.0, noise3(p * 40.0) - 0.5);
  }
  return o;
}
// The cabin's mouldings, headliner and glareshield as they are after forty years of hands and sun (kind "trim"). What photographs of old cabins show
// is not cloudy: the sheet's own colour is even, and what has happened to it has an outline. Paint gone to metal on the edges and round fasteners, nicks,
// scratches, dirt drawn along a joint. All by position in the body, no texture: 11 value noises in most pixels where it was 14.
// sort: 0 a moulding, 1 the perforated headliner, 2 the glareshield's vinyl. contact: the baked nearness of other parts, where grime stays.
// curve: the surface's curvature here (1/m), which is high on a formed edge. dark: 1 for a black plastic, which rubs paler and not to metal.
struct Trim { n: vec3f, tint: vec3f, rough: f32, dust: f32, bare: f32 }
fn trimDetail(p: vec3f, nb: vec3f, contact: f32, sort: f32, fw: f32, fg: f32, curve: f32, dark: f32) -> Trim {
  var o: Trim; o.bare = 0.0;
  let shelf = sort > 1.5;
  // A sheet formed over a buck is nowhere flat: it wanders a millimetre or two in 15 cm (slope 0.02 to 0.04).
  let q = p * 6.5;
  let sag = vec3f(vnoise(q.yz + 3.0), vnoise(q.zx + 11.0), vnoise(q.xy + 23.0)) - 0.5;
  // The pressed grain: rounded cells 1.5 mm across with creases between them (haircell ABS; a fine hide on the shelf). Gone, to its mean, below 2 pixels a cell.
  let fr = 850.0;
  let f = sat(1.7 - fg * fr * 1.1);
  let cell = noise3(p * fr); let cell2 = noise3(p * fr + 17.0);
  let wide = max(0.035, fg * fr * 0.16);
  let crease = exp(-(cell - 0.5) * (cell - 0.5) / (wide * wide));
  o.n = sag * select(0.075, 0.035, shelf) + (vec3f(cell, cell2, cell + cell2 * 0.7 - 0.35) - 0.5) * select(0.17, 0.12, shelf) * f;
  // Colour: a slow fading only, and the creases' own dirt.
  let broad = sag.x + sag.z;
  var k = 1.0 + broad * 0.045 - (crease - 0.32) * select(0.035, 0.09, shelf) * f;
  // Where two mouldings meet: a joint a millimetre and a half wide that wanders, one side a shade darker and dirt drawn along it. One across the
  // posts and one across the doors' lower panels (WL 24.3 and -8.4: CHOSEN, clear of handle, latch and hinge).
  if (sort < 0.5 && dark < 0.5 && abs(nb.y) < 0.8) {
    for (var j = 0; j < 2; j++) {
      var d = p.y - select(JOINT_HI, JOINT_LO, j == 1) - p.x * select(0.035, -0.012, j == 1) - 0.0045 * step(JOINT_X, p.x);
      if (abs(d) < 0.05) {
        d -= (vnoise(vec2f(p.x * 11.0, 3.0 + f32(j) * 9.0)) - 0.5) * 0.004;
        let line = smoothstep(0.0008 + fw * 0.7, max(0.0008 - fw * 0.7, 0.0), abs(d)) * sat(0.0022 / max(fw, 1e-5));
        k *= (1.0 - 0.72 * line) * (1.0 - 0.10 * exp(-abs(d) * 260.0) * (0.5 + vnoise(p.xz * 60.0))) * select(1.0, 0.955, d < 0.0);
        o.n += vec3f(0.0, sign(d) * 0.30 * exp(-abs(d) * 420.0) * (1.0 - line), 0.0);
      }
    }
    // The kick panel ahead of the door is vinyl welded over board: a pressed line 14 mm in from its edge, with the electrode's 4 mm teeth in it.
    if (abs(p.z) > KICK.z && abs(nb.z) > 0.8) {
      let e = abs(p.xy - KICK.xy) - KICK_H + 0.024; let c = max(e, vec2f(0.0)); let sd = length(c) + min(max(e.x, e.y), 0.0) - 0.010;
      if (abs(sd) < 0.02) {
        let along = select(p.y, p.x, e.y > e.x); let w = 0.0011;
        let g = exp(-sd * sd / (w * w + fw * fw * 0.4)) * sat(0.0022 / max(fw, 1e-5));
        k *= 1.0 - g * (0.34 + 0.22 * smoothstep(-0.2, 0.2, sin(along * 1570.0)) * sat(1.6 - fw * 700.0));
        o.n += vec3f(select(vec2f(0.0, sign(p.y - KICK.y)), vec2f(sign(p.x - KICK.x), 0.0), e.x > e.y) * sd / w * exp(-sd * sd / (w * w * 4.0)) * 0.35, 0.0);
      }
    }
  }
  // The sun yellows ABS and vinyl, all of a sheet alike.
  o.tint = select(vec3f(1.0, 0.984, 0.945), vec3f(1.0), shelf || dark > 0.5);
  // Dirt: in the corner under whatever stands on the sheet, and where hands go (the pull, the latch, the post beside the windscreen), worn in, with a ragged edge.
  let ragged = (cell2 - 0.5) * 0.10 * f + sag.y * 0.10;
  let grime = smoothstep(0.34, 0.52, contact + ragged) * 0.55 + sat(contact) * 0.25;
  var hand = 0.0;
  if (!shelf && dark < 0.5) {
    let near = max(max(exp(-dot(p.xy - HAND_A, p.xy - HAND_A) * 150.0), exp(-dot(p.xy - HAND_B, p.xy - HAND_B) * 260.0)), 0.55 * exp(-dot((p.xy - HAND_C) * vec2f(1.6, 0.8), (p.xy - HAND_C) * vec2f(1.6, 0.8)) * 90.0));
    if (near > 0.2) { hand = smoothstep(0.42, 0.62, near + (vnoise(p.xy * 46.0) - 0.5) * 0.34 + ragged); }
  }
  o.tint *= mix(vec3f(1.0), vec3f(0.56, 0.51, 0.43), sat(grime * 0.8 + hand * 0.20));
  o.rough = grime * 0.1 - hand * 0.14;
  // Hairs a millimetre wide and 2 to 4 cm long, bent and never two alike, in patches, most of them below the sill where shoes and buckles go.
  // (on the plane the surface faces, moved on with depth, so that no hair runs on across a gap to the sheet behind)
  let on = select(select(p.xy + p.z * vec2f(1.7, -1.3), p.zy + p.x * vec2f(0.9, 0.7), abs(nb.x) > 0.75), p.xz, abs(nb.y) > 0.75);
  let low = mix(0.45, 1.0, smoothstep(SILL_Y + 0.12, SILL_Y - 0.05, p.y));
  let patches = smoothstep(0.55, 0.66, vnoise(on * 12.35 + 41.0)) * low * sat(1.7 - fw * 420.0) * select(1.0, 0.0, shelf);
  if (patches > 0.0) {
    let turn = 0.3 + 1.0 * floor(3.0 * vnoise(on * 2.9 + 9.0)) + 0.35 * vnoise(on * 8.5); let c = cos(turn); let s = sin(turn);
    let bend = (vnoise(on * 23.0) - 0.5) * 0.012;
    let a = on.x * c + on.y * s; let b = on.y * c - on.x * s + bend;
    let line = smoothstep(0.88, 0.95, vnoise(vec2f(b * 780.0, a * 30.0))) + 0.6 * smoothstep(0.93, 0.98, vnoise(vec2f((a + bend) * 700.0 + 7.0, b * 38.0)));
    k *= 1.0 - select(0.30, -0.9, dark > 0.5) * sat(line) * patches;
  }
  // Nicks: one place in nine of a 26 mm grid, 0.5 to 2 mm, cornered as flaked paint is, a dark rim on one side of some.
  {
    let g = on / 0.026; let id = floor(g); let h = hash21(id + 5.0);
    if (h > select(0.89, 0.95, shelf)) {
      let c = vec2f(hash21(id + 19.0), hash21(id + 37.0)) * 0.7 + 0.15; let r = mix(0.0006, 0.0024, pow(fract(h * 37.0), 2.5));
      let e = (fract(g) - c) * 0.026; let t = h * 900.0; let v = abs(vec2f(e.x * cos(t) + e.y * sin(t), (e.y * cos(t) - e.x * sin(t)) * (0.7 + 2.6 * fract(h * 113.0))));
      let flake = smoothstep(r + fw * 0.5, r - fw * 0.5, max(max(v.x, v.y), (v.x + v.y) * 0.78)) * sat(r * 2.4 / fw);
      if (shelf) { k *= 1.0 + 0.8 * flake; } else if (fract(h * 53.0) > 0.45) { o.bare = flake; } else { k *= 1.0 - 0.55 * flake; }
    }
  }
  // Formed edges, where sleeves and buckles pass, are rubbed through in short lengths with sharp ends.
  let edge = smoothstep(select(110.0, 60.0, dark > 0.5), select(230.0, 115.0, dark > 0.5), curve) * sat(1.6 - fw * 700.0);
  if (edge > 0.0 && !(sort > 0.5 && !shelf)) { let at = vnoise(vec2f(p.x + p.z, p.y) * 31.0 + 5.0) * 0.62 + cell2 * 0.20 + noise3(p * 330.0) * 0.18; o.bare = max(o.bare, edge * smoothstep(select(0.60, 0.47, dark > 0.5), select(0.66, 0.60, dark > 0.5), at)); }
  // The headliner is perforated vinyl: 1.4 mm holes a quarter of an inch apart, some stretched, some half filled with paint and dust.
  if (sort > 0.5 && !shelf && abs(nb.y) > 0.75) {
    let g = p.zx / 0.00635 + (vec2f(vnoise(p.zx * 40.0), vnoise(p.zx * 40.0 + 9.0)) - 0.5) * 0.5; let h = hash21(floor(g) + 3.0);
    let e = length(fract(g) - 0.5) * 0.00635;
    k *= 1.0 - (0.18 + 0.38 * h) * smoothstep(0.0007 + fw * 0.5, 0.0007 - fw * 0.5, e) * sat(2.2 - fw * 1500.0);
  }
  if (shelf) {
    // Dust lies evenly on what faces up, less where a sleeve went over it in long strokes; one pale scuff, and the seam where two covers are joined.
    let wiped = smoothstep(0.50, 0.62, vnoise(vec2f(p.z * 5.0 + p.x * 9.0, p.x * 34.0 + 4.0)));
    o.dust = smoothstep(0.35, 0.95, nb.y) * (0.62 - 0.22 * wiped);
    let scuff = (p.zx - SCUFF) * mat2x2f(0.94, -0.34, 0.34, 0.94) / vec2f(0.040, 0.0035);
    if (dot(scuff, scuff) < 1.5) { o.dust += 1.5 * smoothstep(0.62, 0.72, vnoise(vec2f(scuff.x * 1.6, scuff.y * 6.0) + 30.0) + 0.25 * (1.0 - dot(scuff, scuff))); }
    let d = abs(p.z) - JOIN_Z; k *= 1.0 - 0.6 * exp(-d * d / (0.0007 * 0.0007 + fw * fw * 0.3)) * sat(0.0016 / max(fw, 1e-5)); o.n.z += 0.5 * sign(d * p.z) * exp(-abs(d) * 300.0);
  }
  o.tint *= k;
  return o;
}
// The cross-fade's discard only in the pipeline that draws a fading tier (a shader that may discard loses the tiler's
// hidden-surface removal: every layer of the airframe was shaded, r budget-sr71).
override LOD_FADE: bool = false;
@fragment fn fs(i: VOut, @builtin(front_facing) front: bool) -> GOut {
  let m = M.m[min(i.ids.x, ${MAX_MATERIALS - 1}u)];
  let kind = i32(m.surf.z + 0.5);
  // Every derivative up front (WGSL: only in uniform control flow).
  let dp1 = dpdx(i.local); let dp2 = dpdy(i.local); let du1 = dpdx(i.uv.xy); let du2 = dpdy(i.uv.xy);
  let fw = length(abs(dp1) + abs(dp2)) * 0.7;
  let fg = sqrt(length(dp1) * length(dp2));
  // Geometric specular antialiasing (Kaplanyan et al. 2016; Tokuyoshi & Kaplanyan 2019): the normal's variance over the
  // pixel footprint widens the lobe, so beads and rivet heads 1-2 px across stop flickering into hard lines (r18: the
  // lead's B01/B02 ruled out shadows; it is specular aliasing of the bead normals).
  let dn1 = dpdx(i.normal); let dn2 = dpdy(i.normal);
  let nVar = 0.25 * (dot(dn1, dn1) + dot(dn2, dn2));
  let curve = sqrt(4.0 * nVar / max(dot(dp1, dp1) + dot(dp2, dp2), 1e-14));   // 1 / the radius it is bent to (1/m)
  let kernA2 = min(2.0 * nVar, 0.18);
  // LOD cross-fade (P.extra.y: > 0 keep the pixels under it, < 0 those above it; P.extra.z the frame's seed).
  if (LOD_FADE && P.extra.y != 0.0) {
    let h = fract(sin(dot(floor(i.pos.xy), vec2f(12.9898, 78.233)) + P.extra.z * 91.7) * 43758.5453);
    if ((P.extra.y > 0.0 && h >= P.extra.y) || (P.extra.y < 0.0 && h < -P.extra.y)) { discard; }
  }
  var N = normalize(i.normal);
  var nb = normalize(i.nb);
  if (!front) { N = -N; nb = -nb; }
  var id = ${MAT.default}.0; var param = 0.0;
  var rough = m.surf.x; var metal = m.base.a; var albedo = m.base.rgb; var coat = m.surf.y; var f0cut = m.fx.y;
  var occ = i.ao.x;
  var gB = vec3f(0.0);   // normal offset, body frame
  // ---- Skin charts: seams, rivets, bays.
  let chart = i.ids.z;
  var dirt = 0.0;
  if (chart > 0u) {
    // The chart's two directions on the surface, in the body frame, from the derivatives (cotangent frame).
    let det = du1.x * du2.y - du1.y * du2.x;
    if (abs(det) > 1e-12 && all(abs(du1) + abs(du2) < vec2f(0.5 / max(i.uv.z, 1e-3), 0.5 / max(i.uv.w, 1e-3)) * 40.0)) {
      let p2 = cross(dp2, nb); let p1 = cross(nb, dp1);
      let T = normalize(p2 * du1.x + p1 * du2.x); let B = normalize(p2 * du1.y + p1 * du2.y);
      let s = skin(chart, i.uv, fw, i.local);
      gB += -(T * s.g.x + B * s.g.y);
      dirt = s.dark; occ *= 1.0 - 0.6 * sat(s.cav);
    }
  }
  // ---- The model's own surfaces (model.shading), else the livery and wear on paint.
  let ms = modelSurface(i.ids, i.local, i.uv.xy, nb, max(fw, 1e-4));
  if (ms.on > 0.5) {
    albedo = ms.albedo * (1.0 - 0.5 * sat(dirt)); metal = ms.metal; rough = sat(ms.rough + dirt * 0.3); coat = ms.coat; occ *= ms.occ;
    gB += ms.n - nb;
  } else if (kind == ${KIND.paint}) {
    let lv = livery(i.local, nb, P.flags.z, max(fw, 1e-4));
    albedo = mix(albedo, lv.rgb, min(lv.a, 1.0));
    let matte = sat(lv.a - 1.0);   // the anti-glare panel: flat black, no coat
    // Satin, not chalk: weathered anti-glare enamel still shows the sky in a broad sheen at grazing angles.
    coat *= 1.0 - matte; rough = mix(rough, 0.62, matte); f0cut = mix(f0cut, 0.8, matte);
    let w = wear(i.local, nb, P.flags.z);
    albedo = mix(albedo * (1.0 - 0.7 * sat(dirt + w.dirt)), vec3f(0.035, 0.03, 0.026), w.soot);
    albedo = mix(albedo, vec3f(0.32, 0.31, 0.29), w.chip);
    rough = sat(rough + w.dull * 0.25 + w.soot * 0.4 + dirt * 0.3 + w.chip * 0.3);
    coat = coat * (1.0 - 0.8 * w.soot) * (1.0 - 0.6 * sat(dirt)) * (1.0 - w.chip) * (1.0 - 0.3 * w.dull);
  } else if (kind == ${KIND.metal}) {
    albedo *= 1.0 - 0.5 * sat(dirt);
    rough = sat(rough + dirt * 0.3);
  } else if (kind == ${KIND.art}) {
    // The cockpit atlas: four taps over the footprint (anisotropic enough for a raked panel), mips below that.
    // TAA integrates the remaining subpixel coverage across frames.
    let footprint = clamp(F.proj.z * 0.175, 0.105, 0.20);
    let du = du1 * footprint; let dv = du2 * footprint;
    let t = (textureSampleGrad(artT, linS, i.uv.xy + du + dv * 0.5, du * 2.0, dv * 2.0) + textureSampleGrad(artT, linS, i.uv.xy - du - dv * 0.5, du * 2.0, dv * 2.0)
      + textureSampleGrad(artT, linS, i.uv.xy + dv - du * 0.5, du * 2.0, dv * 2.0) + textureSampleGrad(artT, linS, i.uv.xy - dv + du * 0.5, du * 2.0, dv * 2.0)) * 0.25;
    albedo = t.rgb;
  } else if (kind == ${KIND.cavity}) {
    occ = 0.0;
  } else {
    albedo *= 1.0 - 0.5 * sat(dirt);
  }
  if (kind == ${KIND.trim}) {
    let black = step(luma(m.base.rgb), 0.06);
    let t = trimDetail(i.local, nb, i.ao.y, m.fx.w, max(fw, 1e-5), fg, curve, black);
    albedo = albedo * t.tint + vec3f(0.017, 0.0165, 0.0155) * t.dust; gB += t.n; rough = sat(rough + t.rough);
    // (what shows where it is rubbed through: dull metal and primer under the cream paint, the grey of the plastic itself in the black)
    albedo = mix(albedo, mix(vec3f(0.155, 0.150, 0.138), vec3f(0.085, 0.084, 0.082), black), t.bare * mix(0.85, 0.8, black));
  } else if (kind == ${KIND.art} && P.flags.x > 0.5) {
    albedo *= 1.0 - 0.6 * i.ao.y;      // the bezel's shade on a recessed face (panel.js artDisc)
  }
  // ---- Grain.
  let gk = i32(m.fx.x + 0.5);
  if (gk > 0 && !(ms.on > 0.5 && gk == ${GRAIN.heat})) {
    // The hand polishes the raised section of each horn. Its longitudinal
    // coordinate is arc length in metres, independent of the wheel's pose.
    var g = grain(select(gk, ${GRAIN.pebble}, gk == ${GRAIN.grip}), i.local, nb, fg);
    if (gk == ${GRAIN.grip}) {
      let hold = smoothstep(0.095, 0.150, i.uv.x) * smoothstep(-0.35, 0.55, sin(i.uv.y));     // (where the thumb lies: the side to the pilot)
      let wear = hold * (0.80 + 0.35 * vnoise(vec2f(i.uv.x * 70.0, i.uv.y * 1.5)));
      g *= 1.0 - 0.80 * wear;
      rough -= 0.21 * wear;
      // The edge round the top, and high places along it, are rubbed to the grey of the plastic, with an outline.
      let rub = smoothstep(95.0, 170.0, curve) * smoothstep(0.150, 0.185, i.uv.x) * smoothstep(0.45, 0.56, 0.6 * noise3(i.local * 90.0) + 0.4 * noise3(i.local * 420.0));
      albedo = mix(albedo, vec3f(0.088, 0.086, 0.083), 0.75 * rub);
      // The mould's parting line, a 0.8 mm flash down each side, scraped flat in places.
      let part = abs(wrapd(i.uv.y + 0.10 * sin(i.uv.x * 31.0), PI)) * i.uv.w;
      let flash = exp(-part * part / (0.0004 * 0.0004 + fw * fw * 0.25)) * sat(0.0009 / max(fw, 1e-5)) * (0.35 + 0.9 * smoothstep(0.35, 0.6, vnoise(vec2f(i.uv.x * 45.0, 3.0))));
      albedo += vec3f(0.042) * flash; rough = sat(rough + 0.12 * flash); occ *= 1.0 - 0.45 * exp(-pow((part - 0.0012) / (0.0006 + fw * 0.5), 2.0)) * sat(0.0012 / max(fw, 1e-5));
    }
    gB += g.xyz;
    if (gk == ${GRAIN.heat}) {
      // Stainless that has been hot: straw to bronze to blue in bands, sooted inside the lip.
      let h = sat(g.w + 0.5); albedo = mix(albedo, mix(vec3f(0.55, 0.38, 0.20), vec3f(0.25, 0.28, 0.45), smoothstep(0.35, 0.8, h)), 0.55); rough = sat(rough + h * 0.2);
    } else if (gk == ${GRAIN.brushed} || gk == ${GRAIN.anodised}) { rough = sat(rough + g.w * 0.35); }
    else { albedo *= 1.0 + g.w; rough = sat(rough + g.w * 0.3 * (1.0 - smoothstep(0.9, 1.0, rough))); }
  }
  gB = gB - nb * dot(gB, nb);
  // Where the sun only grazes a cabin surface, a grain this coarse on the screen came out as patches wholly lit or wholly dark. The grains shade
  // each other there (the sun is behind the next one), which a tilted normal does not know: so the tilt goes down with the sun's height over the sheet.
  if (P.flags.x > 0.5) { gB *= mix(0.12, 1.0, smoothstep(0.0, 0.40, abs(dot(N, F.sunDir.xyz)))); }
  N = normalize(N + (P.model * vec4f(gB, 0.0)).xyz);
  // ---- Occlusion: the bake's, the enclosure of the cabin until the bake carries it, the matt finishes' own cavities.
  occ *= P.flags.y;
  if (coat <= 0.0 && metal < 0.5) { occ *= mix(1.0, 0.5 * mix(0.3, 1.0, smoothstep(0.008, 0.06, luma(m.base.rgb))), smoothstep(0.7, 0.95, m.surf.x)); }
  if (P.flags.x > 0.5 && kind != ${KIND.cavity}) {
    id = ${MAT.cabin}.0;
    // Cabin-only material channel: printed faces / pointers at 1, the
    // stationary fittings' local obstruction at 0..0.5 everywhere else.
    // inkOnly: a painted plate, whose lettering counts as printed and whose paint does not. (sort 2: paper and stickers, lit as what they lie on is.)
    // A print's own share of the light (panelLight) goes in the top quarter of the channel: lighting.js.
    let share = panelLight(i.local);
    // The sheets.
    if (gk == ${GRAIN.wrinkle}) { albedo *= (0.50 + 0.80 * share) * panelSheet(i.local, max(fw, 1e-5)); }
    occ *= mix(select(0.40, 0.80, kind == ${KIND.art}), 1.0, share);
    // (A dial keeps most of the light wherever it is: its marks are there to be read, tools/realism/dials.py holds them to it. The sheet takes the shade.)
    let read = mix(0.92, 1.0, share);
    param = select(0.5 * i.ao.y, 0.76 + 0.24 * read, (kind == ${KIND.art} && (m.fx.w < 0.5 || (m.fx.w < 1.5 && luma(albedo) > 0.10))) || m.fx.z > 0.5);
  }
  if (coat > 0.0) { id = ${MAT.clearcoat}.0; param = coat; }
  if (m.surf.w > 0.0) {
    id = ${MAT.emissive}.0;
    // A lit display: the art's own bright pixels glow, the rest of the face is only lit.
    let lit = select(1.0, smoothstep(0.003, 0.03, albedo.r), kind == ${KIND.art});
    // The radio rheostat follows panel lighting. It needs full
    // brightness in daylight and much less at a dark-adapted exposure.
    let dim = select(1.0, mix(1.0, 0.045, F.craft.w), kind == ${KIND.art});
    // No two segments of an old gas-discharge display glow alike, nor one end of a digit as the other.
    let uneven = select(1.0, 0.55 + 0.9 * vnoise(i.local.zy * 95.0) * (0.6 + 0.8 * vnoise(i.local.zy * 21.0 + 5.0)), kind == ${KIND.art});
    param = sqrt(m.surf.w / 4000.0 * lit * dim * uneven);
  }
  var o: GOut;
  // Widen in alpha^2 (alpha = rough^2); the clear coat has a fixed lobe in the lighting pass, so fade it instead.
  rough = pow(pow(rough, 4.0) + kernA2, 0.25);
  if (coat > 0.0) { param = param * (1.0 - 0.85 * smoothstep(0.0, 0.12, kernA2)); }
  o.albedo = vec4f(albedo, max(rough, 0.03));
  o.normal = vec4f(N, id);
  o.mat = vec4f(metal, occ, param, f0cut);
  o.motion = vec4f(motionOf(i.cur, i.prev), 0.0, 0.0);
  return o;
}`;
const AC_WGSL = acWgsl(null);

// The panel's axes in the body frame (c172/cockpit/panel.js PANEL_FRAME): up its face, and out of it towards the pilot.
const PANEL_Y = [Math.sin(PANEL.lean), Math.cos(PANEL.lean)], PANEL_Z = [-Math.cos(PANEL.lean), Math.sin(PANEL.lean)];
const sum3 = (v, [x, y]) => `(${v}.x * ${x.toFixed(5)} + ${v}.y * ${y.toFixed(5)})`;
const GLASS_WGSL = FRAME_WGSL + ATMOS_WGSL + BRDF_WGSL + PART_WGSL + REFLECTION_WGSL + /* wgsl */`
@group(0) @binding(0) var<uniform> F: Frame;
@group(0) @binding(1) var envT: texture_2d<f32>;
@group(0) @binding(2) var linWrap: sampler;
@group(0) @binding(3) var transT: texture_2d<f32>;
@group(0) @binding(4) var lin: sampler;
@group(0) @binding(5) var irrT: texture_2d<f32>;
@group(1) @binding(0) var<uniform> P: Part;
@group(1) @binding(1) var<uniform> M: Materials;
struct VOut { @builtin(position) pos: vec4f, @location(0) rel: vec3f, @location(1) normal: vec3f, @location(2) local: vec3f, @location(3) @interpolate(flat) ids: vec4u, @location(4) uv: vec4f }
// The packed vertex (32 B: position f32x3, octahedral normal snorm16x2 (Cigolle et al. 2014), chart coordinates f32x2,
// chart scales f16x2, ids u8x4).
fn octDecode(e: vec2f) -> vec3f {
  var n = vec3f(e, 1.0 - abs(e.x) - abs(e.y));
  if (n.z < 0.0) { n = vec3f((1.0 - abs(n.yx)) * select(vec2f(-1.0), vec2f(1.0), n.xy >= vec2f(0.0)), n.z); }
  return normalize(n);
}
@vertex fn vs(@location(0) p: vec3f, @location(1) ne: vec2f, @location(2) st: vec2f, @location(4) sc: vec2f, @location(3) k: vec4u) -> VOut {
  var o: VOut;
  let n = octDecode(ne); let uv = vec4f(st, sc);
  o.rel = (P.model * vec4f(p, 1.0)).xyz;
  o.pos = F.viewProj * vec4f(curve(o.rel), 1.0); o.normal = (P.model * vec4f(n, 0.0)).xyz; o.local = p; o.ids = k; o.uv = uv;
  return o;
}
fn sunAt(rel: vec3f) -> vec3f {
  let h = max((F.camPos.y + rel.y - F.camPos.w) * 0.001, 0.0005);
  return F.sunE.rgb * sunTrans(transT, lin, h, F.sunDir.y);
}
// What of the cabin a pane shows is drawn beside the cabin's own surfaces, which lighting.js lifts by day (an eye's adaptation, or a camera's
// shadows opened): the same lift for the pane's reflection, or it reads as a hole. Then a soft shoulder: a reading never drowns.
fn cabinSheen(L: vec3f, most: f32) -> vec3f {
  let level = luma(L) * F.sunE.w;
  let c = L * F.sunE.w * (1.0 + smoothstep(100.0, 5000.0, F.sunE.g) * 4.0 / (1.0 + level * 12.0));
  return c / (1.0 + luma(c) / most);
}
fn noise3g(p: vec3f) -> f32 { return (vnoise(p.xy + p.z * vec2f(0.37, 0.71)) + vnoise(p.yz * 1.03 + p.x * vec2f(0.53, 0.29) + 7.0) + vnoise(p.zx * 0.97 + p.y * vec2f(0.61, 0.43) + 3.0)) / 3.0; }
/** A second aircraft shown through (setGhost): its paint in the sun and the sky, blended by P.flags.x, brighter at its outline so that it reads against ground and cloud alike. */
@fragment fn fsGhost(i: VOut) -> @location(0) vec4f {
  let m = M.m[min(i.ids.x, ${MAX_MATERIALS - 1}u)];
  let N = normalize(i.normal);
  let V = normalize(-i.rel);
  let sky = textureSampleLevel(irrT, linWrap, envUv(N), 0.0).rgb * F.sunE.rgb;
  let paint = mix(m.base.rgb, vec3f(luma(m.base.rgb)), 0.5) * vec3f(0.78, 0.92, 1.12);
  let lit = paint / PI * (sky + sunAt(i.rel) * sat(dot(N, F.sunDir.xyz)));
  let rim = pow(1.0 - sat(dot(N, V)), 2.0);
  let c = lit * F.sunE.w + vec3f(0.10, 0.16, 0.24) * rim;
  let a = P.flags.x * mix(0.8, 1.0, rim);
  return vec4f(min(c, vec3f(300.0)) * a, a);
}
// Glazing: cast acrylic. Mostly transmits; reflects the sky by Fresnel and the sun as a tight highlight that the
// sheet's slow waviness breaks up; a film of dust and fine scratches that only shows against the light.
@fragment fn fsGlass(i: VOut, @builtin(front_facing) front: bool) -> @location(0) vec4f {
  let m = M.m[min(i.ids.x, ${MAX_MATERIALS - 1}u)];
  var N = normalize(i.normal);
  let V = normalize(-i.rel);
  if (dot(N, V) < 0.0) { N = -N; }
  let onSheet = vec2f(i.local.z, 0.63 - i.local.x * 0.77 + i.local.y * 0.64);             // along the windscreen: across, and up it from its foot (m); it slopes 40 degrees
  let sx = dpdx(onSheet); let sy = dpdy(onSheet);
  // Instrument covers are flat, sheltered glass. The forward-scattering
  // film, distortion and tint of a full windscreen do not belong on a dial.
  let toLocal = transpose(mat3x3f(P.model[0].xyz, P.model[1].xyz, P.model[2].xyz));
  if (P.flags.w == 1.0) {
    // No two covers stand quite alike (panel.js tilts each one's normals its own way), and none is quite flat: a degree, turning slowly across
    // it. So a few mirror a corner of a door's window, with a curved edge, and the rest the dark of the cabin.
    let u = i.local.zy * 13.0;
    let r = reflect(-V, normalize(N + (P.model * vec4f(0.0, vnoise(u) - 0.5, vnoise(u + 31.0) - 0.5, 0.0)).xyz * 0.075));
    let rl = toLocal * r;
    let dial = i.uv.z > 1.5;                   // a round cover: uv from its centre in its own radii, the face's depth under it, its sheen's strength
    // (uv.w: which of four cabins it mirrors, from the dark of the seats to a pale shirt, in its whole part (panel.js SHEEN), and the window's strength in the rest)
    let sort = select(1.0, floor(i.uv.w), dial);
    let open = dialReflection(i.local, rl) * select(0.34, fract(i.uv.w), dial);
    let fr = 0.039 + 0.961 * pow(1.0 - sat(dot(N, V)), 5.0);
    let both = 2.0 * fr / (1.0 + fr);          // the cover's two faces
    // (Of the sky at the horizon, where haze and cloud are: with the zenith's blue the glasses looked tinted.)
    var env = textureSampleLevel(envT, linWrap, envUv(vec3f(r.x, abs(r.y) * 0.5 + 0.06, r.z)), 2.0).rgb * F.sunE.rgb; env = mix(vec3f(luma(env)), env, 0.35) * 1.5;
    // Where no window stands in the glass, the lit cabin does: a pilot's shirt, the seats, the pale trim, by the light that comes in to them
    // (a seventh of the sky's and a thirtieth of the sun's: CHOSEN, a pale shirt at 1,500 cd/m^2 at noon).
    let up = P.model[1].xyz;
    let lit = (textureSampleLevel(irrT, linWrap, envUv(up), 0.0).rgb * 0.15 + sunTrans(transT, lin, 0.2, F.sunDir.y) * sat(F.sunDir.y) * 0.035) * F.sunE.rgb / PI;
    let room = lit * vec3f(1.0, 0.97, 0.92) * (0.18 + 0.34 * sort) * mix(0.12, 1.1, smoothstep(0.28, 0.72, vnoise(rl.zy * 2.6 + vec2f(3.1, 7.7)))) * smoothstep(-1.0, 0.1, rl.y + 0.35);
    // And a breath of dust, more of it low on the glass, where a cloth never quite goes.
    let film = lit * 0.010 * (0.25 + 0.30 * sort) * (0.5 + vnoise(i.local.zy * 60.0)) * select(1.0, 1.0 + 2.5 * smoothstep(0.55, 1.0, length(i.uv.xy + vec2f(0.0, 0.12))), dial);
    // The bezel's shade on the face down its barrel, needles and all: deepest under the upper rim, for the light comes in over the pilot's
    // shoulders. Taken where this pixel's ray meets the face, so that it lies on the face and not on the glass.
    var shade = 0.0;
    if (dial) {
      let vl = toLocal * V; let vz = max(${sum3("vl", PANEL_Z)}, 0.2);
      let q = i.uv.xy - vec2f(vl.z, ${sum3("vl", PANEL_Y)}) / vz * (i.uv.z - 2.0);
      shade = 1.0 - (1.0 - 0.66 * smoothstep(0.80, 1.08, length(q + vec2f(-0.10, 0.62) * (i.uv.z - 2.0)))) * (1.0 - 0.34 * smoothstep(0.72, 1.0, length(q)));
    }
    let seen = mix(room, env, open) * both + film;
    return vec4f(cabinSheen(seen, mix(0.08, 0.32, open)), 1.0 - (1.0 - both) * (1.0 - shade));
  }
  // Blown acrylic is never optically flat: a slow waviness of a few milliradians.
  let pl = i.local;
  let wav = (vec3f(noise3g(pl * 6.0), noise3g(pl * 6.0 + 11.0), noise3g(pl * 6.0 + 23.0)) - 0.5) * 0.02;
  N = normalize(N + (P.model * vec4f(wav, 0.0)).xyz);
  let nv = max(dot(N, V), 1e-3);
  let Fr = 0.04 + 0.96 * pow(1.0 - nv, 5.0);
  let R = reflect(-V, N);
  let inside = P.flags.x > 0.5;
  let tint = m.base.rgb;
  let clear = min(tint.r, min(tint.g, tint.b));          // 1 for clear glazing, low for a coloured lens
  // From inside, the pane mirrors the cabin (dark trim and the glareshield), not the sky and ground outside.
  var L = textureSampleLevel(envT, linWrap, envUv(R), 0.5).rgb * F.sunE.rgb * Fr * select(1.0, 0.18, inside);
  if (P.flags.w == 2.0) {
    // Inside the windscreen, reflect dark trim and the sunlit vinyl shelf
    // where the reflected ray actually hits it. Keep the exterior sky outside.
    let dash = dashReflection(i.local, toLocal * R);
    let up = P.model[1].xyz;
    let irradiance = textureSampleLevel(irrT, linWrap, envUv(up), 0.0).rgb * F.sunE.rgb;
    // Black vinyl under forty years of dust and sun is a 6 % grey; the acrylic has two faces.
    L = 2.0 * Fr / (1.0 + Fr) / PI * (irradiance * mix(0.030, 0.050, dash) +
        dash * 0.060 * sunAt(i.rel) * sat(dot(up, F.sunDir.xyz)));
  }
  let H = normalize(V + F.sunDir.xyz);
  // N looks at the eye: from the seat the sun that reaches a pane falls on its other face, and what it lights there comes through.
  let nl = sat(dot(N, F.sunDir.xyz) * select(1.0, -1.0, inside));
  let a = 0.05 * 0.05;
  let Es = sunAt(i.rel);
  if (!inside) { L += (0.04 + 0.96 * pow(1.0 - sat(dot(V, H)), 5.0)) * dGGX(sat(dot(N, H)), a) * vSmith(nv, nl, a) * Es * nl; }
  let Ei = textureSampleLevel(irrT, linWrap, envUv(N), 0.0).rgb * F.sunE.rgb;
  var haze = 0.010 + 0.028 * pow(1.0 - nv, 2.0);
  var film = 1.0; var bug = 0.0;
  if (inside) {
    // The film on an airplane's acrylic, as photographs from the seat show it: thin where a cloth went last (broad arcs), thicker towards the
    // frame, with smears. The camera looks far through it, so nothing on it is sharp: no detail under a centimetre.
    let q = onSheet;
    let arc = length(q - vec2f(-0.35, -0.55));
    film = 0.35 + 0.75 * fbm(q * 5.0 + 3.0) + 0.55 * (vnoise(vec2f(arc * 34.0, atan2(q.y + 0.55, q.x + 0.35) * 3.0)) - 0.5);
    // Wiped with a sleeve: a few broad bent smears, each of its own length and strength, and a patch of finger marks low on the left.
    let bent = q + vec2f(0.0, 0.10) * sin(q.x * 5.0 + 1.0) + (vnoise(q * 6.0) - 0.5) * 0.05;
    film += 0.9 * smoothstep(0.60, 0.92, vnoise(vec2f(bent.x * 2.2 + 5.0, bent.y * 15.0))) * smoothstep(0.35, 0.75, vnoise(q * 2.7 + 31.0));
    let hand = q - vec2f(-0.30, 0.36);
    if (dot(hand, hand) < 0.0057) {
      let tip = fract(hand / 0.024) - 0.5 - (vec2f(hash21(floor(hand / 0.024) + 2.0), hash21(floor(hand / 0.024) + 8.0)) - 0.5) * 0.45;
      film += 1.3 * step(0.45, hash21(floor(hand / 0.024) + 4.0)) * smoothstep(0.40, 0.16, length(tip * vec2f(1.0, 0.72))) * smoothstep(0.075, 0.03, length(hand)) * sat(1.6 - length(sx) * 260.0);
    }
    film = max(film + 0.5 * smoothstep(0.55, 0.85, vnoise(q * 9.0 + 17.0)), 0.1);
    haze = 0.007 + 0.021 * film + 0.020 * pow(1.0 - nv, 2.0);
    // Specks of dust and what is left of insects: out of focus each is a disc as the aperture is, round and 6 to 15 pixels wide on a picture 870
    // high whatever the slope of the sheet it is on. One place in five of a 60 mm grid, one in eight of a 30 mm one; most hardly there, few of them
    // round (a smear, a wing, two run together), soft to the middle: even discs all of a kind are what blind viewers knew ours by.
    let det = sx.x * sy.y - sx.y * sy.x;
    if (abs(det) > 1e-14) {
      for (var s = 0.0; s < 2.0; s += 1.0) {
        let size = select(0.060, 0.030, s > 0.5); let g = q / size + s * 13.7; let id = floor(g); let h = hash21(id + s * 71.0);
        if (h > 0.80 + 0.075 * s) {
          let e = (fract(g) - vec2f(hash21(id + 3.0), hash21(id + 9.0)) * 0.5 - 0.25) * size;
          let r = mix(select(4.0, 2.8, s > 0.5), select(7.5, 4.5, s > 0.5), fract(h * 53.0)) * F.res.y / 870.0;
          let o = vec2f(e.x * sy.y - e.y * sy.x, e.y * sx.x - e.x * sx.y) / det; let t = h * 811.0; let c = cos(t); let n = sin(t);
          let v = vec2f(o.x * c + o.y * n, (o.y * c - o.x * n) * (1.0 + 0.9 * fract(h * 131.0)));
          bug += smoothstep(r, 0.0, length(v) * (0.8 + 0.4 * vnoise(o * 0.35 + h * 60.0))) * mix(0.10, 1.0, pow(fract(h * 91.0), 3.0));
        }
      }
    }
    haze += 0.055 * bug;
  }
  // The sheet's own body colour through the longer path of an oblique look (Beer-Lambert through 3 mm at the refracted angle).
  let path = 1.0 / sqrt(max(1.0 - (1.0 - nv * nv) / 2.22, 0.05));
  let absorb = vec3f(1.0) - exp(-vec3f(0.050, 0.022, 0.034) * path * 1.6);
  L += (Es * nl + Ei) / PI * haze * vec3f(0.8, 0.85, 0.9);
  let vs = dot(-V, F.sunDir.xyz);
  if (vs > 0.0) {
    let sheet = select(0.55 + 0.9 * fbm(pl.zy * 7.0 + pl.x * 3.0), 0.7 + film + 2.0 * bug, inside);
    let lit = sat(abs(dot(N, F.sunDir.xyz)) * 5.0);
    let veil = 0.0045 * sheet * (phaseHG(vs, 0.82) + 0.25 * phaseHG(vs, 0.45));
    L += Es * lit * veil / max(nv, 0.25) * vec3f(1.0, 0.97, 0.92);
  }
  var alpha = sat(0.02 + max(absorb.r, max(absorb.g, absorb.b)) + Fr + haze + 0.09 * bug);
  if (clear < 0.6) {
    // A coloured lens: what is behind it is seen through the dye; the lens itself glows with the light inside it.
    L += tint * (Es * (0.25 + 0.75 * nl) + Ei) / PI * 0.55;
    alpha = sat(0.72 + Fr);
  }
  return vec4f(min(L * F.sunE.w, vec3f(300.0)), alpha);
}
// The propeller at speed: the blades' time-average over the exposure is a translucent disc.
@fragment fn fsProp(i: VOut) -> @location(0) vec4f {
  let r = length(i.local.yz);          // local: x along the shaft, disc in yz, radius 1 at the tip
  if (r > 1.0 || r < P.flags.y) { discard; }
  // What the camera records: over the exposure t each blade sweeps an angle S = omega t (P.extra.x). A point the blade
  // passes is covered for w / omega of it (w = chord / r, its angular width), so it records the fraction w / S, and only
  // inside the sector the blade swept. At 2400 rpm and 1/120 s, S = 120 deg: two soft smeared blades, darker towards
  // the roots (wider chord at a smaller radius), fading to nothing at the rounded tips; at 1/1000 s nearly sharp blades.
  let n = P.flags.x;
  let w = P.flags.z * (1.25 - 0.85 * smoothstep(0.25, 1.0, r)) * sqrt(sat((1.0 - r) / 0.12)) / max(r, 0.05);
  let S = max(P.extra.x, 1e-3);
  let a = atan2(i.local.z, i.local.y);
  var cover = 0.0;
  if (S * n >= 2.0 * PI) {
    cover = sat(n * w / (2.0 * PI));
  } else {
    for (var k = 0.0; k < n; k += 1.0) {
      let th = P.flags.w + k * 2.0 * PI / n;
      let rel = fract((th - a) / (2.0 * PI)) * 2.0 * PI;   // 0..2pi: how far the blade has gone past a
      let e = max(w, 0.02);
      // The smear's soft edges reach past both ends of rel's turn, so the same smear is added from one turn back. Without
      // that the two sides of a = th differ, a line down the disc at the blade's angle while the blades stand still (paused).
      let back = rel - 2.0 * PI;
      let inSweep = smoothstep(-e, e * 0.5, rel) * smoothstep(S + e, S - e * 0.5, rel) + smoothstep(-e, e * 0.5, back) * smoothstep(S + e, S - e * 0.5, back);
      cover += sat(inSweep) * sat(w / max(S, w));
    }
  }
  cover = sat(cover);
  let N = normalize(i.normal);
  let V = normalize(-i.rel);
  let E = sunAt(i.rel) * abs(dot(N, F.sunDir.xyz)) * 0.6 + textureSampleLevel(irrT, linWrap, envUv(N * sign(dot(N, V))), 0.0).rgb * F.sunE.rgb;
  var albedo = select(vec3f(0.03), vec3f(0.09, 0.09, 0.095), dot(N, V) > 0.0);
  // Painted tips: smeared over the whole turn they are a faint tint, not a band (r19: a lighter annulus drew the disc's
  // outline against the sky).
  albedo = mix(albedo, vec3f(0.12, 0.07, 0.06), 0.4 * smoothstep(0.82, 0.97, r));
  let H = normalize(V + F.sunDir.xyz);
  let spec = pow(sat(abs(dot(N, H))), 60.0) * 0.25;
  let L = (albedo / PI + spec) * E;
  return vec4f(min(L * F.sunE.w, vec3f(300.0)) * cover, cover);
}
// The afterburner's flame (web/aircraft/sr71.js plume(), ported): the part's matrix maps a box (x 0..1 along the jet,
// y z -1..1) onto the flame's bounds; each far-face fragment intersects its view ray with the flame's cylinder and
// integrates the emission through it (12 steps): an orange core narrowing downstream and the shock diamonds, every
// "spacing" metres from the Prandtl-Pack cell length. P.flags: x the cells' spacing (m), y the number of cells, z the
// brightness (afterburner x the air's density), w the nozzle radius (m). P.extra.x the flame's flicker phase.
// Luminance: see the factor below. (r f04/f05: the flame missing at noon was the far-faces-only draw losing it under the
// runway, not too little light; raising it 2.5x only clipped the dusk flame to white.)
@fragment fn fsPlume(i: VOut, @builtin(front_facing) front: bool) -> @location(0) vec4f {
  let O = (P.model * vec4f(0.0, 0.0, 0.0, 1.0)).xyz;
  let ax4 = (P.model * vec4f(1.0, 0.0, 0.0, 0.0)).xyz; let Lj = length(ax4); let ax = ax4 / Lj;
  let ey4 = (P.model * vec4f(0.0, 1.0, 0.0, 0.0)).xyz; let R = length(ey4); let ez = normalize((P.model * vec4f(0.0, 0.0, 1.0, 0.0)).xyz);
  let rn = P.flags.w;
  let E = vec3f(0.0); let dir = normalize(i.rel);
  let oc = E - O;
  // One fragment a pixel: the near faces from outside the box, the far faces from inside it. (Far faces only lost the
  // flame wherever the box's far side lay under the runway: the depth test culled it, r f05 at noon.)
  let inside = abs(dot(oc, ax) / Lj - 0.5) < 0.5 && abs(dot(oc, ey4 / R)) < R && abs(dot(oc, ez)) < R;
  if (front == inside) { discard; }
  let dp = dir - ax * dot(dir, ax); let op = oc - ax * dot(oc, ax);
  let a = dot(dp, dp); let bq = 2.0 * dot(dp, op); let c = dot(op, op) - R * R; let disc = bq * bq - 4.0 * a * c;
  if (disc <= 0.0 || a < 1e-8) { discard; }
  let t0 = max((-bq - sqrt(disc)) / (2.0 * a), 0.0); let t1 = (-bq + sqrt(disc)) / (2.0 * a);
  if (t1 <= t0) { discard; }
  var sum = vec3f(0.0);
  let n = 12.0; let dt = (t1 - t0) / n;
  let cellsLen = P.flags.x * P.flags.y;
  for (var k = 0.0; k < n; k += 1.0) {
    let q = oc + dir * (t0 + (k + 0.5) * dt);
    let x = dot(q, ax);
    if (x < 0.0 || x > Lj) { continue; }
    let rc = 0.85 * (1.0 - 0.55 * x / Lj);
    let r = length(q - ax * x) / rn / rc;
    let fl = 0.85 + 0.15 * sin(x * 3.1 - P.extra.x * 40.0) * sin(x * 1.7 + P.extra.x * 23.0);
    let core = exp(-r * r * 3.0) * (1.0 - smoothstep(0.45 * Lj, Lj, x)) * fl;
    var dia = 0.0;
    if (P.flags.x > 0.0 && x < cellsLen) { let ph = fract(x / P.flags.x); dia = exp(-pow((ph - 0.6) / 0.07, 2.0)) * exp(-r * r * 7.0) * (1.0 - x / cellsLen * 0.5); }
    // Inside the nozzle (the first 0.5 m): the flame holder's glow, hotter and yellower.
    let hold = exp(-r * r * 1.5) * (1.0 - smoothstep(0.0, 0.6, x));
    // Colours [E: PHOTO, J58 and other afterburners at dusk]: an orange body (hot CO2/H2O with a trace of soot), yellow-
    // white diamonds (the shock-heated gas, hotter), a blue-violet glow at the flame holders (CH*/C2 chemiluminescence).
    sum += (vec3f(1.0, 0.34, 0.08) * core * 0.45 + vec3f(1.0, 0.78, 0.45) * dia * 1.1 + vec3f(0.50, 0.55, 1.0) * hold * 0.5) * dt;
  }
  // Luminance [E: an optically thin gas at about 1900 K (core) / 2200 K (diamonds): a blackbody there is ~1.3e5 / 8e5
  // cd/m^2 (Planck at 555 nm, scaled from tungsten's 1e7 at 2800 K), the plume's visible emissivity a few per cent
  // (no soot to speak of), so ~3e3 cd/m^2 through the core and ~1e4 at a diamond: faint orange against a noon runway
  // (3e3), strong against dusk, as in photographs. This factor puts the axis line-of-sight at those values.]
  let L = sum / rn * P.flags.z * 6.0e3;
  return vec4f(min(L * F.sunE.w, vec3f(3000.0)), 0.0);
}`;
// The aircraft's own lamps lighting what is near them (the landing and taxi beams on the ground and the cowl, the
// beacon's and the strobes' flashes on the airframe, the dome lamp and the panel's post and flood lamps in the cabin):
// a full-screen additive pass over the G-buffer in the forward slot. Photometric: a lamp of I candela puts I / d^2 lux
// on a surface square to it at d metres. Unshadowed (README request: a shadowed local-light path in the core); cabin
// lamps are confined to the cabin's box so they do not light the wing through the roof.
const MAX_LIGHTS = 16;
const LIGHT_WGSL = FRAME_WGSL + BRDF_WGSL + /* wgsl */`
struct Lamp { pos: vec4f, col: vec4f, dir: vec4f, cone: vec4f }   // pos.w range (m); col rgb candela, a: 1 = cabin lamp; dir.w unused; cone: cos outer, cos inner, 0, 0
struct Lamps { toBody: mat4x4f, boxMin: vec4f, boxMax: vec4f, count: vec4f, shVP: mat4x4f, l: array<Lamp, ${MAX_LIGHTS}> }   // count.y: 1 + the shadowed lamp's index (0: none); shVP: B -> its shadow map's clip
@group(0) @binding(0) var<uniform> F: Frame;
@group(0) @binding(1) var<uniform> L: Lamps;
@group(0) @binding(2) var depthT: texture_depth_2d;
@group(0) @binding(3) var albedoT: texture_2d<f32>;
@group(0) @binding(4) var normalT: texture_2d<f32>;
@group(0) @binding(5) var matT: texture_2d<f32>;
@group(0) @binding(6) var spotShadow: texture_depth_2d;
@group(0) @binding(7) var spotCmp: sampler_comparison;
// The shadowed lamp's visibility at a body point: 12 taps of a Poisson-ish disc, 1.5 texels, PCF.
fn spotVis(pb: vec3f, nb: vec3f) -> f32 {
  let q = L.shVP * vec4f(pb + nb * 0.004, 1.0);
  if (q.w <= 0.0) { return 1.0; }
  let c = q.xyz / q.w; let uv = vec2f(c.x * 0.5 + 0.5, 0.5 - c.y * 0.5);
  if (any(uv < vec2f(0.0)) || any(uv > vec2f(1.0))) { return 1.0; }
  let ts = 1.5 / f32(textureDimensions(spotShadow).x);
  var v = 0.0;
  for (var k = 0; k < 12; k++) {
    let a = f32(k) * 2.39996; let r = sqrt((f32(k) + 0.5) / 12.0);
    v += textureSampleCompareLevel(spotShadow, spotCmp, uv + vec2f(cos(a), sin(a)) * r * ts, c.z - 0.0004);
  }
  return v / 12.0;
}
@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f { let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u)); return vec4f(p * 2.0 - 1.0, 0.0, 1.0); }
@fragment fn fs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let px = vec2i(pos.xy);
  let depth = textureLoad(depthT, px, 0);
  if (depth <= 0.0) { discard; }
  let uv = pos.xy * F.res.zw;
  let q = F.invViewProj * vec4f(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0, depth, 1.0);
  let rel = q.xyz / q.w;
  let at = vec3f(rel.x, uncurveY(rel), rel.z);   // about the camera, as the lamps' positions and toBody
  let g0 = textureLoad(albedoT, px, 0); let g1 = textureLoad(normalT, px, 0); let g2 = textureLoad(matT, px, 0);
  let N = normalize(g1.xyz); let V = normalize(-rel);
  let albedo = g0.rgb; let rough = max(g0.a, 0.05); let metal = g2.r;
  let f0 = mix(vec3f(0.04) * (1.0 - g2.a), albedo, metal);
  let diff = albedo * (1.0 - metal) / PI;
  let nv = max(dot(N, V), 1e-3); let a = rough * rough;
  let pb = (L.toBody * vec4f(at, 1.0)).xyz;
  let inCabin = all(pb > L.boxMin.xyz) && all(pb < L.boxMax.xyz);
  var Lo = vec3f(0.0);
  let n = i32(L.count.x);
  for (var k = 0; k < n; k++) {
    let lamp = L.l[k];
    if ((lamp.col.a > 0.5) != inCabin) { continue; }   // cabin lamps light the cabin only; outside lamps are not let through its walls
    let d = lamp.pos.xyz - at; let d2 = dot(d, d);
    if (d2 > lamp.pos.w * lamp.pos.w) { continue; }
    let l = d / sqrt(max(d2, 1e-8));
    let nl = dot(N, l);
    if (nl <= 0.0) { continue; }
    let spot = smoothstep(lamp.cone.x, lamp.cone.y, dot(-l, lamp.dir.xyz));
    let fade = 1.0 - smoothstep(0.7, 1.0, sqrt(d2) / lamp.pos.w);
    var E = lamp.col.rgb / max(d2, 0.0025) * spot * fade;
    if (k + 1 == i32(L.count.y)) { E *= spotVis(pb, normalize((L.toBody * vec4f(N, 0.0)).xyz)); }
    let H = normalize(V + l); let nh = sat(dot(N, H)); let vh = sat(dot(V, H));
    let Fs = f0 + (max(vec3f((1.0 - rough) * (1.0 - rough)), f0) - f0) * pow(1.0 - vh, 5.0);
    Lo += (diff * mix(1.0, g2.g, 0.5) + Fs * dGGX(nh, a) * vSmith(nv, nl, a)) * E * nl;
  }
  return vec4f(min(Lo * F.sunE.w, vec3f(300.0)), 0.0);
}`;
export const WGSL = { aircraft: AC_WGSL, glass: GLASS_WGSL, lamps: LIGHT_WGSL };

const PART_BYTES = 256, VERT = VERT_BYTES;

/**
 * createAircraft(gpu, frameBuffer, shadowFrameBuffers, model, gbufFormats, atmo, opts?) -> { parts, update(s, sPrev,
 * time), draw(pass, mode), drawShadow(pass, cascade), drawForward(pass, mode), setArt(canvas) }: the interface of the
 * old lab/hero/aircraft.js. `model` is aircraft/index.js loadAircraft()'s (build.js's output, baked or built).
 */
/** A spot lamp's shadow projection in B (column-major, WebGPU clip z 0..1): from `pos` along `dir`, full cone `fov`. */
function spotMatrix(pos, dir, fov) {
  const f = dir.map((x) => x / Math.hypot(...dir)), up0 = Math.abs(f[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0];
  const cr = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]], nz = (v) => v.map((x) => x / Math.hypot(...v));
  const r = nz(cr(f, up0)), u = cr(r, f), dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const view = [r[0], u[0], -f[0], 0, r[1], u[1], -f[1], 0, r[2], u[2], -f[2], 0, -dot(r, pos), -dot(u, pos), dot(f, pos), 1];
  const t = 1 / Math.tan(Math.min(fov, 2.8) / 2), n = 0.01, fa = 3.0;
  const proj = [t, 0, 0, 0, 0, t, 0, 0, 0, 0, fa / (n - fa), -1, 0, 0, n * fa / (n - fa), 0];
  const m = new Array(16).fill(0);
  for (let c = 0; c < 4; c++) for (let rr = 0; rr < 4; rr++) for (let k = 0; k < 4; k++) m[c * 4 + rr] += proj[k * 4 + rr] * view[c * 4 + k];
  return m;
}
export async function createAircraft(gpu, frameBuffer, shadowFrameBuffers, model, gbufFormats, atmo, { high = null, late = false } = {}) {
  const { device } = gpu;
  const mod = await shader(gpu, "aircraft2" + (model.shading ? " " + model.shading.name : ""), model.shading ? acWgsl(model.shading) : AC_WGSL), fmod = await shader(gpu, "glass2", GLASS_WGSL);
  const VF = GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, FR = GPUShaderStage.FRAGMENT;
  const bgl0 = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: VF, buffer: {} }] });
  const bgl1 = device.createBindGroupLayout({ entries: [
    { binding: 0, visibility: VF, buffer: { hasDynamicOffset: true, minBindingSize: 160 } },
    { binding: 1, visibility: FR, buffer: {} }, { binding: 2, visibility: FR, buffer: {} },
    { binding: 3, visibility: FR, buffer: { type: "read-only-storage" } }, { binding: 4, visibility: FR, buffer: { type: "read-only-storage" } },
    { binding: 5, visibility: FR, texture: {} }, { binding: 6, visibility: FR, texture: {} }, { binding: 7, visibility: FR, sampler: {} }] });
  const layout = device.createPipelineLayout({ bindGroupLayouts: [bgl0, bgl1] });
  const buffers = [{ arrayStride: VERT, attributes: [{ shaderLocation: 0, offset: 0, format: "float32x3" }, { shaderLocation: 1, offset: 12, format: "snorm16x2" }, { shaderLocation: 2, offset: 16, format: "float32x2" }, { shaderLocation: 4, offset: 24, format: "float16x2" }, { shaderLocation: 3, offset: 28, format: "uint8x4" }] }];
  const gpipe = (fade) => device.createRenderPipeline({
    label: fade ? "aircraft2 fade" : "aircraft2", layout, vertex: { module: mod, entryPoint: "vs", buffers },
    fragment: { module: mod, entryPoint: "fs", targets: gbufFormats.map((format) => ({ format })), constants: { LOD_FADE: fade ? 1 : 0 } },
    primitive: { topology: "triangle-list", cullMode: "back", frontFace: "ccw" },
    depthStencil: { format: "depth32float", depthWriteEnabled: true, depthCompare: "greater" },
  });
  const pipeline = gpipe(false), pipelineFade = gpipe(true);
  const sbgl1 = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: GPUShaderStage.VERTEX, buffer: { hasDynamicOffset: true, minBindingSize: 160 } }] });
  const shadowPipeline = device.createRenderPipeline({
    label: "aircraft2 shadow", layout: device.createPipelineLayout({ bindGroupLayouts: [bgl0, sbgl1] }), vertex: { module: mod, entryPoint: "vsShadow", buffers: [{ arrayStride: VERT, attributes: [{ shaderLocation: 0, offset: 0, format: "float32x3" }] }] },
    primitive: { topology: "triangle-list", cullMode: "none", ...(gpu.features.has("depth-clip-control") ? { unclippedDepth: true } : {}) },
    depthStencil: { format: "depth32float", depthWriteEnabled: true, depthCompare: "greater", depthBias: -1, depthBiasSlopeScale: -1.5 },
  });
  const fbgl0 = device.createBindGroupLayout({ entries: [
    { binding: 0, visibility: VF, buffer: {} },
    { binding: 1, visibility: FR, texture: {} }, { binding: 2, visibility: FR, sampler: {} },
    { binding: 3, visibility: FR, texture: {} }, { binding: 4, visibility: FR, sampler: {} },
    { binding: 5, visibility: FR, texture: {} }] });
  const fbgl1 = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: VF, buffer: { hasDynamicOffset: true, minBindingSize: 160 } }, { binding: 1, visibility: FR, buffer: {} }] });
  const flayout = device.createPipelineLayout({ bindGroupLayouts: [fbgl0, fbgl1] });
  const blend = { color: { srcFactor: "one", dstFactor: "one-minus-src-alpha" }, alpha: { srcFactor: "zero", dstFactor: "one" } };
  const fwd = (entry) => device.createRenderPipeline({
    label: entry, layout: flayout, vertex: { module: fmod, entryPoint: "vs", buffers },
    fragment: { module: fmod, entryPoint: entry, targets: [{ format: "rgba16float", blend }] },
    primitive: { topology: "triangle-list", cullMode: entry === "fsProp" ? "none" : "back", frontFace: "ccw" },
    depthStencil: { format: "depth32float", depthWriteEnabled: false, depthCompare: "greater" },
  });
  const glassPipe = fwd("fsGlass"), propPipe = fwd("fsProp");
  const plumePipe = device.createRenderPipeline({
    label: "fsPlume", layout: flayout, vertex: { module: fmod, entryPoint: "vs", buffers },
    fragment: { module: fmod, entryPoint: "fsPlume", targets: [{ format: "rgba16float", blend: { color: { srcFactor: "one", dstFactor: "one" }, alpha: { srcFactor: "zero", dstFactor: "one" } } }] },
    primitive: { topology: "triangle-list", cullMode: "none" }, depthStencil: { format: "depth32float", depthWriteEnabled: false, depthCompare: "greater" },
  });
  // The lamps' pass.
  const lmod = await shader(gpu, "aircraft lamps", LIGHT_WGSL);
  const lbgl = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: FR, buffer: {} }, { binding: 1, visibility: FR, buffer: {} },
    { binding: 2, visibility: FR, texture: { sampleType: "depth" } }, { binding: 3, visibility: FR, texture: {} }, { binding: 4, visibility: FR, texture: { sampleType: "unfilterable-float" } }, { binding: 5, visibility: FR, texture: {} },
    { binding: 6, visibility: FR, texture: { sampleType: "depth" } }, { binding: 7, visibility: FR, sampler: { type: "comparison" } }] });
  const lampPipe = device.createRenderPipeline({
    label: "aircraft lamps", layout: device.createPipelineLayout({ bindGroupLayouts: [lbgl] }), vertex: { module: lmod, entryPoint: "vs" },
    fragment: { module: lmod, entryPoint: "fs", targets: [{ format: "rgba16float", blend: { color: { srcFactor: "one", dstFactor: "one" }, alpha: { srcFactor: "zero", dstFactor: "one" } } }] },
    primitive: { topology: "triangle-list" }, depthStencil: { format: "depth32float", depthWriteEnabled: false, depthCompare: "always" },
  });
  // The shadowed cabin lamp's map (the flood: its light falls past the yoke and the pilot onto the panel, and the
  // glareshield's lip keeps it off the windscreen's frame and the doorposts): a perspective depth map in B from the
  // lamp, drawn from the top tier's opaque parts on its own encoder in update(), only while the lamp is lit.
  const SPOT = 1024, spotTex = device.createTexture({ size: [SPOT, SPOT], format: "depth32float", usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING });
  const spotView = spotTex.createView(), spotCmp = device.createSampler({ compare: "less", magFilter: "linear", minFilter: "linear" });
  const smod = await shader(gpu, "aircraft spot shadow", /* wgsl */`
struct Part { model: mat4x4f, prevModel: mat4x4f, flags: vec4f, extra: vec4f, pose: mat4x4f }   // pose: part -> B (no world translation: f32 keeps mm)
struct S { vp: mat4x4f, toBody: mat4x4f }
@group(0) @binding(0) var<uniform> U: S;
@group(1) @binding(0) var<uniform> P: Part;
@vertex fn vs(@location(0) p: vec3f) -> @builtin(position) vec4f { return U.vp * (P.pose * vec4f(p, 1.0)); }`);
  const spbgl1 = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: GPUShaderStage.VERTEX, buffer: { hasDynamicOffset: true, minBindingSize: 224 } }] });
  const sbu = device.createBuffer({ size: 128, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const sbgl0 = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: GPUShaderStage.VERTEX, buffer: {} }] });
  const spotPipe = device.createRenderPipeline({
    label: "aircraft spot shadow", layout: device.createPipelineLayout({ bindGroupLayouts: [sbgl0, spbgl1] }),
    vertex: { module: smod, entryPoint: "vs", buffers: [{ arrayStride: VERT, attributes: [{ shaderLocation: 0, offset: 0, format: "float32x3" }] }] },
    primitive: { topology: "triangle-list", cullMode: "none" }, depthStencil: { format: "depth32float", depthWriteEnabled: true, depthCompare: "less", depthBias: 2, depthBiasSlopeScale: 2 },
  });
  const sg0 = device.createBindGroup({ layout: sbgl0, entries: [{ binding: 0, resource: { buffer: sbu } }] });
  const LU = new Float32Array(16 + 12 + 16 + MAX_LIGHTS * 16), lampBuf = device.createBuffer({ size: LU.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  let lampGroup = null, lampCount = 0;

  // ---- Geometry: one interleaved buffer per part.
  const mk = (data, usage) => { const b = device.createBuffer({ size: Math.max(4, Math.ceil(data.byteLength / 4) * 4), usage: usage | GPUBufferUsage.COPY_DST }); device.queue.writeBuffer(b, 0, data.buffer, data.byteOffset, data.byteLength); return b; };
  // LOD tiers: the model's own parts are tier 0, model.lods[i] tier i + 1 (index.js). One uniform slot per part of every tier.
  const tiers = [model, ...(model.lods ?? [])];
  // A part `only: "cockpit"` (the SR-71's: sr71/cockpit.js) belongs to no tier: it is drawn in the cockpit view over
  // whichever tier the airframe is at, and nowhere else. `only: "outside"` is the reverse.
  const COCKPIT = -1;
  const upload = (p, t) => {
    const raw = p.packed ?? packVertices(p.positions, p.normals, p.uvs, p.ids), n = p.verts ?? p.positions.length / 3;
    return { ...p, tier: p.only === "cockpit" ? COCKPIT : t, positions: null, normals: null, uvs: null, ids: null, indices: null, packed: null, verts: n, vb: mk(new Uint8Array(raw), GPUBufferUsage.VERTEX | GPUBufferUsage.STORAGE), ib: mk(p.indices, GPUBufferUsage.INDEX), count: p.indices.length };
  };
  const parts = tiers.flatMap((m, t) => m.parts.map((p) => upload(p, t)));
  // The propeller disc: a unit disc in the local yz plane.
  const SEG = 64, dp = new Float32Array((SEG + 2) * 3), dn = new Float32Array((SEG + 2) * 3), di = new Uint32Array(SEG * 3);
  for (let k = 0; k <= SEG; k++) { const a = k / SEG * 2 * Math.PI; dp.set([0, Math.cos(a), Math.sin(a)], (k + 1) * 3); dn.set([1, 0, 0], (k + 1) * 3); }
  dn.set([1, 0, 0], 0);
  for (let k = 0; k < SEG; k++) di.set([0, k + 1, k + 2], k * 3);
  const disc = { vb: mk(new Uint8Array(packVertices(dp, dn, new Float32Array((SEG + 2) * 4), new Uint8Array((SEG + 2) * 4))), GPUBufferUsage.VERTEX), ib: mk(di, GPUBufferUsage.INDEX), count: di.length };
  // The flames' proxy: a box (x 0..1, y z -1..1); fsPlume keeps its far faces only (one fragment a pixel).
  const bp = new Float32Array([0, -1, -1, 1, -1, -1, 1, 1, -1, 0, 1, -1, 0, -1, 1, 1, -1, 1, 1, 1, 1, 0, 1, 1]);
  const bi = new Uint32Array([0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 3, 7, 6, 3, 6, 2, 0, 4, 7, 0, 7, 3, 1, 2, 6, 1, 6, 5]);
  const box = { vb: mk(new Uint8Array(packVertices(bp, new Float32Array(24).fill(0).map((_, k) => (k % 3 === 0 ? 1 : 0)), new Float32Array(32), new Uint8Array(32))), GPUBufferUsage.VERTEX), ib: mk(bi, GPUBufferUsage.INDEX), count: bi.length };

  // ---- Uniforms: parts, materials, charts.
  const jets = model.jets ?? [];
  let PU, pbuf;
  const makeSlots = () => {
    PU = new Float32Array((parts.length + 1 + jets.length) * PART_BYTES / 4);   // the parts, the disc, then one slot per jet's flame
    pbuf = device.createBuffer({ size: PU.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  };
  makeSlots();
  if (model.materials.length > MAX_MATERIALS) console.warn("aircraft: materials over the table's size", model.materials.length);
  const MU = new Float32Array(MAX_MATERIALS * 12);
  const mbuf = device.createBuffer({ size: MU.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  // Lamp-lit materials (`lamp: "panel"`: the post lamps, the flood's lens) glow by their circuit's level, not always:
  // r15, unlit by day they read as white placeholders.
  let lampLevels = { panel: 0 };
  const writeMaterials = () => {
    model.materials.slice(0, MAX_MATERIALS).forEach((m, k) => {
      const em = (Array.isArray(m.emissive) ? Math.max(...m.emissive) : (m.emissive ?? 0)) * (m.lamp ? (lampLevels[m.lamp] ?? 0) : 1);
      MU.set([...m.baseColor, m.metallic ?? 0, m.roughness ?? 0.5, m.coat ?? 0, KIND[m.kind ?? "plain"] ?? 0, em, GRAIN[m.grain ?? "none"] ?? 0, m.f0cut ?? 0, m.panelLit ? 1 : 0, m.sort ?? (m.inkOnly ? 1 : 0)], k * 12);
    });
    device.queue.writeBuffer(mbuf, 0, MU);
  };
  writeMaterials();
  // Charts: lines sorted by position per chart and axis.
  const lines = [], feats = [], CU = new ArrayBuffer(MAX_CHARTS * 48), cu32 = new Uint32Array(CU), cf32 = new Float32Array(CU);
  model.charts.slice(0, MAX_CHARTS).forEach((c, k) => {
    for (let ax = 0; ax < 2; ax++) {
      const L = [...c.lines[ax]].sort((a, b) => a.pos - b.pos);
      cu32[k * 12 + ax * 2] = lines.length / 8; cu32[k * 12 + ax * 2 + 1] = L.length;
      for (const l of L) lines.push(l.pos, Math.max(l.lo, -1e9), Math.min(l.hi, 1e9), LINE[l.kind] ?? 0, l.pitch ?? 0, l.off ?? 0, l.side ?? 1, l.strength ?? 1);
    }
    cu32[k * 12 + 4] = feats.length / 8; cu32[k * 12 + 5] = c.features.length;
    for (const f of c.features) feats.push(f.at[0], f.at[1], f.half[0], f.half[1] ?? f.half[0], f.r ?? 0.01, f.kind === "disc" ? 1 : 0, LINE[f.line] ?? 1, f.pitch ?? 0);
    cf32[k * 12 + 8] = c.bays?.depth ?? 0; cf32[k * 12 + 9] = c.bays?.seed ?? k;
  });
  const cbuf = device.createBuffer({ size: CU.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  device.queue.writeBuffer(cbuf, 0, CU);
  const sto = (arr) => { const d = new Float32Array(arr.length ? arr : new Array(8).fill(0)); const b = device.createBuffer({ size: d.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST }); device.queue.writeBuffer(b, 0, d); return b; };
  const lbuf = sto(lines), fbuf = sto(feats);

  // ---- Textures: the cockpit's art atlas (set by setArt) and the registration.
  const canvasTex = (canvas, label) => {
    const w = canvas?.width ?? 4, h = canvas?.height ?? 4, mips = canvas ? 1 + Math.floor(Math.log2(Math.max(w, h))) : 1;
    const t = device.createTexture({ label, size: [w, h], format: "rgba8unorm-srgb", mipLevelCount: mips, usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT });
    if (canvas) {
      device.queue.copyExternalImageToTexture({ source: canvas }, { texture: t }, [w, h]);
      // Mips by drawing the canvas down (2D canvas: no GPU pipeline needed, and it filters in sRGB space, which is what text wants).
      let cw = w, chh = h, src = canvas;
      for (let l = 1; l < mips; l++) {
        cw = Math.max(1, cw >> 1); chh = Math.max(1, chh >> 1);
        const c2 = new OffscreenCanvas(cw, chh), x = c2.getContext("2d"); x.imageSmoothingQuality = "high"; x.drawImage(src, 0, 0, cw, chh);
        device.queue.copyExternalImageToTexture({ source: c2 }, { texture: t, mipLevel: l }, [cw, chh]); src = c2;
      }
    }
    return t;
  };
  let reg = null; try { reg = drawRegistration(); } catch (e) { console.warn("registration:", e); }
  const regT = canvasTex(reg, "registration");
  let artT = canvasTex(null, "art"), updateArt;
  function uploadCell(src, x, y) {
    uploadCellMips(src, x, y, artT.mipLevelCount, (canvas, u, v, mipLevel) => {
      device.queue.copyExternalImageToTexture({ source: canvas }, { texture: artT, origin: [u, v], mipLevel }, [canvas.width, canvas.height]);
    });
  }
  const linS = device.createSampler({ minFilter: "linear", magFilter: "linear", mipmapFilter: "linear", maxAnisotropy: 8 });
  const g0 = device.createBindGroup({ layout: bgl0, entries: [{ binding: 0, resource: { buffer: frameBuffer } }] });
  const g0s = shadowFrameBuffers.map((b) => device.createBindGroup({ layout: bgl0, entries: [{ binding: 0, resource: { buffer: b } }] }));
  let g1 = null;
  const bind = () => { g1 = device.createBindGroup({ layout: bgl1, entries: [{ binding: 0, resource: { buffer: pbuf, size: 160 } }, { binding: 1, resource: { buffer: mbuf } }, { binding: 2, resource: { buffer: cbuf } }, { binding: 3, resource: { buffer: lbuf } }, { binding: 4, resource: { buffer: fbuf } }, { binding: 5, resource: artT.createView() }, { binding: 6, resource: regT.createView() }, { binding: 7, resource: linS }] }); };
  const fg0 = device.createBindGroup({ layout: fbgl0, entries: [{ binding: 0, resource: { buffer: frameBuffer } }, { binding: 1, resource: atmo.env.createView() }, { binding: 2, resource: atmo.linWrapU }, { binding: 3, resource: atmo.trans.createView() }, { binding: 4, resource: atmo.lin }, { binding: 5, resource: atmo.irr.createView() }] });
  let g1s, g1spot, fg1;
  /** Every group on the parts' uniforms (again when tiers are added: addTiers). */
  const bindSlots = () => {
    bind();
    g1s = device.createBindGroup({ layout: sbgl1, entries: [{ binding: 0, resource: { buffer: pbuf, size: 160 } }] });
    g1spot = device.createBindGroup({ layout: spbgl1, entries: [{ binding: 0, resource: { buffer: pbuf, size: 224 } }] });
    fg1 = device.createBindGroup({ layout: fbgl1, entries: [{ binding: 0, resource: { buffer: pbuf, size: 160 } }, { binding: 1, resource: { buffer: mbuf } }] });
  };
  bindSlots();

  // The ghost (the checkride coach's corrected flight, checkride/ghost.js): the coarsest tier's opaque outside at a second
  // pose, blended in the forward pass. Nothing of it exists until it is first asked for.
  let ghost = null, ghostOn = false;
  const setGhost = (s, alpha = 0.42) => {
    ghostOn = !!s;
    if (!s) return;
    if (!ghost) {
      const list = parts.filter((p) => p.tier === tiers.length - 1 && !p.transparent && p.group !== "interior" && p.name !== "pilot");
      const data = new Float32Array(list.length * PART_BYTES / 4), buffer = device.createBuffer({ label: "ghost parts", size: data.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
      ghost = { list, data, buffer, pipe: fwd("fsGhost"), group: device.createBindGroup({ layout: fbgl1, entries: [{ binding: 0, resource: { buffer, size: 160 } }, { binding: 1, resource: { buffer: mbuf } }] }) };
    }
    const pose = model.pose(s), b = bodyMatrix(s, eyeNow);
    ghost.list.forEach((p, k) => { const a = pose[p.name]; ghost.data.set(a ? mul(b, a) : b, k * PART_BYTES / 4); ghost.data[k * PART_BYTES / 4 + 32] = alpha; });
    device.queue.writeBuffer(ghost.buffer, 0, ghost.data);
  };

  /** Body -> the world's axes about an eye (W, double precision) as a column-major mat4, from the flight state. */
  let eyeNow = [0, 0, 0], eyePrev = [0, 0, 0];
  const bodyMatrix = (s, eye) => { const B = s.bodyToW, p = s.posW.map((x, k) => x - eye[k]); return new Float32Array([B[0], B[3], B[6], 0, B[1], B[4], B[7], 0, B[2], B[5], B[8], 0, p[0], p[1], p[2], 1]); };
  const mul = (a, b) => { const o = new Float32Array(16); for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) { let t = 0; for (let k = 0; k < 4; k++) t += a[k * 4 + r] * b[c * 4 + k]; o[c * 4 + r] = t; } return o; };
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const norm = (a) => { const l = Math.hypot(...a); return a.map((v) => v / l); };
  const pd = model.propDisc ?? null;
  const discMatrix = (s, eye) => {
    const ax = pd.axis, up0 = Math.abs(ax[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0];
    const e1 = norm(cross(up0, ax)), e2 = cross(ax, e1), r = pd.radius, c = pd.centre;
    return mul(bodyMatrix(s, eye), new Float32Array([ax[0], ax[1], ax[2], 0, e1[0] * r, e1[1] * r, e1[2] * r, 0, e2[0] * r, e2[1] * r, e2[2] * r, 0, c[0], c[1], c[2], 1]));
  };
  let spinning = true, hasBake = !!model.baked?.ao;
  // No file bake for this geometry: bake the occlusion on the GPU now, into the vertex buffers (gpu-ao.js).
  // ?acao=0 skips it (to compare); ?acaodirs= and ?acaosize= set its quality.
  const AQ = typeof location !== "undefined" ? new URLSearchParams(location.search) : new Map();
  // `late`: not now but when finish() is called, so that the aircraft can be drawn before it: the cabin's open light until then.
  async function bakeNow() {
    if (hasBake || AQ.get("acao") === "0") return;
    try {
      // Each tier on its own (a tier must not occlude another).
      let r = null;
      for (let t = 0; t < tiers.length; t++) {
        const q = await bakeOcclusion(device, parts.filter((p) => p.tier === t && !p.loose).map((p) => ({ ...p, opaque: !p.transparent })), { stride: VERT / 4, word: 7, normal: "oct16", directions: Number(AQ.get("acaodirs") ?? FIT.occlusion.directions), size: Number(AQ.get("acaosize") ?? (t ? Math.min(2048, FIT.occlusion.size) : FIT.occlusion.size)) });
        r ??= q;
        if (t === 0 && !parts.some((p) => p.tier === COCKPIT)) hasBake = true;   // the tier in view has its own light from here
      }
      // The cockpit's own set, on its own (a tenth of the airframe's size: the same map resolves its instruments).
      const cabin = parts.filter((p) => p.tier === COCKPIT);
      if (cabin.length) await bakeOcclusion(device, cabin.map((p) => ({ ...p, opaque: !p.transparent })), { stride: VERT / 4, word: 7, normal: "oct16", directions: Number(AQ.get("acaodirs") ?? FIT.occlusion.directions), size: FIT.occlusion.cabin });
      hasBake = true; model.aoBake = r;
      console.log(`[aircraft] occlusion baked on the GPU: ${r.directions} directions, ${r.size}^2 (${r.texelMm.toFixed(1)} mm texels), ${r.ms.toFixed(0)} ms`);
    } catch (e) { console.warn("[aircraft] GPU occlusion bake failed; drawing without it", e); }
  }
  if (!late) await bakeNow();
  const isGlass = (p) => !!p.transparent;
  const largestFirst = () => parts.map((p, k) => k).sort((a, b) => ((parts[a].group === "interior") - (parts[b].group === "interior")) || parts[b].count - parts[a].count);
  let order = largestFirst();
  // ---- LOD: the tier by the aircraft's projected radius (px), with hysteresis; a change cross-fades over FADE seconds
  // by a screen-door dither, the new tier taking a growing share of pixels, re-seeded every frame so the TAA resolves it
  // into a blend instead of a pop. ?actier=N pins a tier.
  // Thresholds on the projected radius (px) by quality tier: the default (ultra) keeps the top tier from 260 px; ?q=high
  // (60 fps, the aircraft's 1.0 ms) from 900 px, so a chase at 1600 px tall draws the 0.36 M tier (FLIP 0.021 at chase).
  const PLUME_K = Number(AQ.get("plk") ?? "1"), LAMP_K = Number(AQ.get("plamp") ?? "1");   // tuning: the flame's luminance, its ground light
  const LOD_PX = (high ?? AQ.get("q") === "high" ? [900, 200] : [260, 70]).slice(model.lodsFrom ?? 0), FADE = 0.4, HYST = 1.15, PIN = AQ.get("actier"), PIN_SPOT = AQ.get("acspot") === "0";
  // The model's own size (the SR-71 is three times the Cessna's): its bounding radius about the CG.
  const R_MODEL = (() => { let r = 0; for (const p of model.parts) { const P = p.loose ? null : p.positions; if (P) for (let i = 0; i < P.length; i += 3) r = Math.max(r, Math.hypot(P[i], P[i + 1], P[i + 2])); } return r > 0 ? r * 0.93 : 5.5; })();   // 0.93: the Cessna keeps the 5.5 m its thresholds were set with
  let tierCur = 0, tierFrom = 0, fadeT = 1, lastTime = null, seed = 0;
  const pickTier = (px) => {
    let t = 0; while (t < tiers.length - 1 && px < LOD_PX[t] * (t >= tierCur ? 1 : HYST)) t++;
    return t;
  };
  /** Tiers made after the aircraft was first drawn, between two frames; until then the top one stands for them at any distance. */
  async function addTiers(lods, turn) {
    const made = [];   // uploaded a few parts a frame, and drawn from when they are all there
    for (const [k, m] of lods.entries()) for (const p of m.parts) { made.push(upload(p, tiers.length + k)); await breathe(turn); }
    const was = pbuf; model.lods = lods;
    tiers.push(...lods); parts.push(...made);
    makeSlots(); bindSlots(); order = largestFirst(); ghost = null;
    was.destroy();
  }
  let inCockpit = false;   // the view of the last update (its shadow pass follows it)
  const drawnTier = (p) => p.tier === COCKPIT || p.tier === tierCur || (fadeT < 1 && p.tier === tierFrom);
  const solidTier = () => (fadeT < 0.5 ? tierFrom : tierCur);   // shadows and glass: no dither, they switch half way
  let shown = {};   // the state the parts' showIf read (index.js: the SR-71's gear and its closed doors)
  const hidden = (p, mode) => (spinning && p.name === "prop") || (mode === "cockpit" && p.name === "pilot") || (!!p.showIf && !p.showIf(shown))
    || (p.only === "cockpit" ? !inCockpit : p.only === "outside" && inCockpit);
  const ID4 = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  const set = (k, s, sPrev, poseNow, posePrev, p) => {
    const b = bodyMatrix(s, eyeNow), bp = bodyMatrix(sPrev, eyePrev), a = poseNow[p.name], ap = posePrev[p.name];
    PU.set(a ? mul(b, a) : b, k * 64); PU.set(ap ? mul(bp, ap) : bp, k * 64 + 16);
    PU.set(a ?? ID4, k * 64 + 40);
    const interior = p.group === "interior";
    PU[k * 64 + 32] = interior ? 1 : 0; PU[k * 64 + 33] = interior && !hasBake ? 0.55 : 1; PU[k * 64 + 34] = p.liveryZone ?? 0;
    PU[k * 64 + 35] = p.name === "instrumentGlass" ? 1 : p.name === "glassIn" ? 2 : 0;
    PU[k * 64 + 37] = fadeT >= 1 || p.tier === COCKPIT ? 0 : p.tier === tierCur ? Math.max(fadeT, 1e-4) : -fadeT; PU[k * 64 + 38] = seed;
  };
  return {
    parts: parts.filter((p) => p.tier === 0),
    /** What a `late` start left for after the first picture: the smaller tiers (model.lodsLater, index.js), then the occlusion of all. */
    async finish(turn) { const lods = await model.lodsLater; if (lods) await addTiers(lods, turn); await bakeNow(); },
    /** The LOD state: { tier, from, fade, tiers }. */
    lod: () => ({ tier: tierCur, from: tierFrom, fade: fadeT, tiers: tiers.length }),
    /** The cockpit's art atlas (a canvas), or null. */
    setArt(canvas, update) { artT.destroy(); artT = canvasTex(canvas, "art"); updateArt = update; bind(); },
    /** The G-buffer's views (renderer.js buildTargets): what the lamps' pass reads. */
    setTargets(g) { lampGroup = device.createBindGroup({ layout: lbgl, entries: [{ binding: 0, resource: { buffer: frameBuffer } }, { binding: 1, resource: { buffer: lampBuf } }, { binding: 2, resource: g.depthView }, { binding: 3, resource: g.albedoView }, { binding: 4, resource: g.normalView }, { binding: 5, resource: g.matView }, { binding: 6, resource: spotView }, { binding: 7, resource: spotCmp }] }); },
    /**
     * The lamps that light this frame: [{ position (B), color, candela, direction? (B), beamDeg?, range?, cabin? }].
     * Called by update() with lampsOf(state); a page may replace `lampsOf`.
     */
    lampsOf: (s, time) => defaultLamps(model, s, time),
    /** A second aircraft of this type at the state `s`, drawn through at `alpha`; null: none. After update(). */
    setGhost,
    /** Re-read the materials table (after a change to emissive levels). */
    refreshMaterials: writeMaterials,
    update(s, sPrev, time = 0, view = null) {
      inCockpit = view?.mode === "cockpit";
      eyeNow = [...(view?.eye ?? s.posW)]; eyePrev = [...(view?.prevEye ?? eyeNow)];
      updateArt?.(s, uploadCell);
      // The fade runs on the wall clock (a paused or frozen flight still finishes it: with the sim's time stopped it
      // stayed half way and drew both tiers through the discarding pipeline, r budget).
      const now = performance.now() / 1000, dt = lastTime === null ? 0 : Math.max(0, Math.min(0.1, now - lastTime)); lastTime = now;
      if (tiers.length > 1) {
        let want = 0;
        if (PIN !== null) want = Math.min(tiers.length - 1, Number(PIN));
        else if (view?.eye && s.posW) {
          const d = Math.hypot(view.eye[0] - s.posW[0], view.eye[1] - s.posW[1], view.eye[2] - s.posW[2]);
          want = pickTier(R_MODEL / Math.max(d * view.tanY, 1e-6) * view.height / 2);
          // From a seat with its own cockpit parts the airframe is a nose and two chines at a distance: the second tier.
          if (inCockpit && parts.some((p) => p.tier === COCKPIT)) want = Math.max(want, 1 - (model.lodsFrom ?? 0));
        }
        if (want !== tierCur && fadeT >= 1) { tierFrom = tierCur; tierCur = want; fadeT = dt === 0 || PIN !== null ? 1 : 0; console.log(`[aircraft] LOD tier ${tierFrom} -> ${tierCur}`); }
        else if (fadeT < 1) fadeT = Math.min(1, fadeT + dt / FADE);
        seed = (seed + 0.618034) % 1;
      }
      // At speed by rpm, or by the blades' turn between frames when a state carries no rpm (r20: the photo shots'
      // state had none; the blades drawn turning were averaged by the TAA into a disc with a bright rim at the tips).
      const dA = Math.abs(((s.propAngle ?? 0) - (sPrev?.propAngle ?? 0) + 3 * Math.PI) % (2 * Math.PI) - Math.PI);
      spinning = !!pd && ((s.rpm ?? 0) > 400 || dA > 0.35);
      { const sw = s.lights ?? lightsFromPanel(s.panelItems ?? s.systems?.panel, s.snapshot?.bus_voltage ?? s.systems?.bus_voltage) ?? {}, lv = sw.panel ?? s.night ?? 0;
        if (lv !== lampLevels.panel) { lampLevels = { ...lampLevels, panel: lv }; writeMaterials(); } }
      const poseNow = model.pose(s), posePrev = sPrev === s ? poseNow : model.pose(sPrev);
      shown = s;
      parts.forEach((p, k) => set(k, s, sPrev, poseNow, posePrev, p));
      // The jets' flames (state.jets[i]: { length, spacing, cells, brightness } from sr71.js plume()): a box per jet.
      jets.forEach((j, n) => {
        const k = parts.length + 1 + n, st = s.jets?.[n], Lf = Math.max(st?.length ?? 0, 0.01) + 0.5, R = j.radius * 1.6;
        const ax = j.axis, up0 = Math.abs(ax[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0], e1 = norm(cross(up0, ax)), e2 = cross(ax, e1), c = j.exit.map((x, i) => x - ax[i] * 0.5);
        const local = new Float32Array([ax[0] * Lf, ax[1] * Lf, ax[2] * Lf, 0, e1[0] * R, e1[1] * R, e1[2] * R, 0, e2[0] * R, e2[1] * R, e2[2] * R, 0, c[0], c[1], c[2], 1]);
        PU.set(mul(bodyMatrix(s, eyeNow), local), k * 64); PU.set(mul(bodyMatrix(sPrev, eyePrev), local), k * 64 + 16);
        PU.set([st?.spacing ?? 0, st?.cells ?? 0, (st?.brightness ?? 0) * PLUME_K, j.radius], k * 64 + 32);
        PU.set([time % 100, 0, 0, 0], k * 64 + 36);
      });
      if (pd) {
        const k = parts.length;
        PU.set(discMatrix(s, eyeNow), k * 64); PU.set(discMatrix(sPrev, eyePrev), k * 64 + 16);
        PU.set([pd.bladeCount ?? 2, (pd.hubRadius ?? 0.1) / pd.radius, pd.bladeChordFraction ?? 0.16, s.propAngle ?? 0], k * 64 + 32);
        // The exposure: the state's shutter (s), else the hero camera's (camera.js S.camera.t), else 1/120 s (180 deg at 60 fps).
        const tExp = s.shutter ?? globalThis.hero?.S?.camera?.t ?? 1 / 120;
        PU.set([(s.rpm ?? 2400) / 60 * 2 * Math.PI * tExp, tExp, 0, 0], k * 64 + 36);
      }
      device.queue.writeBuffer(pbuf, 0, PU);
      // Lamps: body positions to the world's axes about the eye; the cabin's box for the cabin lamps.
      const B = s.bodyToW, P = s.posW.map((x, k) => x - eyeNow[k]), list = this.lampsOf(s, time).slice(0, MAX_LIGHTS - jets.length);
      // An afterburner lights what is near it (the runway, the tail's undersides): a point 3 m aft of each exit [E: about
      // 1e5 cd at full afterburner, from the flame's luminance over its area].
      jets.forEach((j, n) => { const ab = s.jets?.[n]?.brightness ?? 0; if (ab > 0.01) list.push({ position: j.exit.map((x, i) => x + j.axis[i] * 3), color: [1, 0.42, 0.14], candela: 2e4 * ab * LAMP_K, range: 90 }); });   // the lamp: ~3e3 cd/m^2 over the plume's ~7 m^2 of projected area
      const w = (b) => [P[0] + B[0] * b[0] + B[1] * b[1] + B[2] * b[2], P[1] + B[3] * b[0] + B[4] * b[1] + B[5] * b[2], P[2] + B[6] * b[0] + B[7] * b[1] + B[8] * b[2]];
      const dW = (b) => [B[0] * b[0] + B[1] * b[1] + B[2] * b[2], B[3] * b[0] + B[4] * b[1] + B[5] * b[2], B[6] * b[0] + B[7] * b[1] + B[8] * b[2]];
      // From there to B: the transpose of the rotation, and the translation carried through it.
      LU.set([B[0], B[1], B[2], 0, B[3], B[4], B[5], 0, B[6], B[7], B[8], 0, -(B[0] * P[0] + B[3] * P[1] + B[6] * P[2]), -(B[1] * P[0] + B[4] * P[1] + B[7] * P[2]), -(B[2] * P[0] + B[5] * P[1] + B[8] * P[2]), 1], 0);
      const si = PIN_SPOT ? -1 : list.findIndex((l) => l.shadow && l.direction && l.candela > 0);
      const box = model.cabinBox ?? [[-2.9, -0.95, -0.58], [1.25, 1.0, 0.58]];   // the Cessna's cabin
      LU.set([...box[0], 0, ...box[1], 0, list.length, si + 1, 0, 0], 16);
      if (si >= 0) {
        // From 3 cm out along the beam: the lamp sits inside its own housing (the overhead console), which must not shadow it.
        const l = list[si], o3 = l.position.map((x, i) => x + l.direction[i] * 0.03), vp = spotMatrix(o3, l.direction, (l.beamDeg ?? 90) * 1.25 * Math.PI / 180);
        LU.set(vp, 28);
        device.queue.writeBuffer(sbu, 0, new Float32Array([...vp, ...LU.subarray(0, 16)]));
        const enc = device.createCommandEncoder({ label: "aircraft spot shadow" });
        const sp = enc.beginRenderPass({ colorAttachments: [], depthStencilAttachment: { view: spotView, depthClearValue: 1, depthLoadOp: "clear", depthStoreOp: "store" } });
        sp.setPipeline(spotPipe); sp.setBindGroup(0, sg0);
        parts.forEach((p, k) => { if (isGlass(p) || p.tier !== 0 || p.shadow === false || (spinning && p.name === "prop")) return; sp.setBindGroup(1, g1spot, [k * PART_BYTES]); sp.setVertexBuffer(0, p.vb); sp.setIndexBuffer(p.ib, "uint32"); sp.drawIndexed(p.count); });
        sp.end(); device.queue.submit([enc.finish()]);
      }
      list.forEach((l, k) => {
        const o = 44 + k * 16, c = l.color ?? [1, 1, 1], d = l.direction ? dW(l.direction) : [0, 0, 0], half = (l.beamDeg ?? 360) * Math.PI / 360;
        LU.set([...w(l.position), l.range ?? 30, c[0] * l.candela, c[1] * l.candela, c[2] * l.candela, l.cabin ? 1 : 0, ...d, 0, l.direction ? Math.cos(Math.min(Math.PI, half * 1.25)) : -2, l.direction ? Math.cos(half * 0.6) : -1.5, 0, 0], o);
      });
      lampCount = list.length;
      device.queue.writeBuffer(lampBuf, 0, LU);
    },
    /** What draw() puts in the g-buffer from this view: { tier, parts, triangles }. */
    drawn(mode) {
      const on = parts.filter((p) => !isGlass(p) && !hidden(p, mode) && drawnTier(p));
      return { tier: tierCur, parts: on.length, triangles: on.reduce((n, p) => n + p.count / 3, 0) };
    },
    draw(pass, mode) {
      pass.setPipeline(fadeT < 1 ? pipelineFade : pipeline); pass.setBindGroup(0, g0);
      // Largest first: the skins go down before what they hide (the tiler culls the rest before shading).
      order.forEach((k) => { const p = parts[k]; if (isGlass(p) || hidden(p, mode) || !drawnTier(p)) return; pass.setBindGroup(1, g1, [k * PART_BYTES]); pass.setVertexBuffer(0, p.vb); pass.setIndexBuffer(p.ib, "uint32"); pass.drawIndexed(p.count); });
    },
    drawShadow(pass, cascade) {
      pass.setPipeline(shadowPipeline); pass.setBindGroup(0, g0s[cascade]);
      parts.forEach((p, k) => { if (isGlass(p) || hidden(p) || p.shadow === false || (p.tier !== solidTier() && p.tier !== COCKPIT)) return; pass.setBindGroup(1, g1s, [k * PART_BYTES]); pass.setVertexBuffer(0, p.vb); pass.setIndexBuffer(p.ib, "uint32"); pass.drawIndexed(p.count); });
    },
    drawForward(pass, mode) {
      if (ghostOn) {
        pass.setPipeline(ghost.pipe); pass.setBindGroup(0, fg0);
        ghost.list.forEach((p, k) => { pass.setBindGroup(1, ghost.group, [k * PART_BYTES]); pass.setVertexBuffer(0, p.vb); pass.setIndexBuffer(p.ib, "uint32"); pass.drawIndexed(p.count); });
      }
      if (lampGroup && lampCount) { pass.setPipeline(lampPipe); pass.setBindGroup(0, lampGroup); pass.draw(3); }
      pass.setBindGroup(0, fg0);
      if (jets.length) {
        pass.setPipeline(plumePipe);
        jets.forEach((j, n) => { if (!((shown.jets?.[n]?.brightness ?? 0) > 0.005)) return; pass.setBindGroup(1, fg1, [(parts.length + 1 + n) * PART_BYTES]); pass.setVertexBuffer(0, box.vb); pass.setIndexBuffer(box.ib, "uint32"); pass.drawIndexed(box.count); });
      }
      if (spinning) { pass.setPipeline(propPipe); pass.setBindGroup(1, fg1, [parts.length * PART_BYTES]); pass.setVertexBuffer(0, disc.vb); pass.setIndexBuffer(disc.ib, "uint32"); pass.drawIndexed(disc.count); }
      pass.setPipeline(glassPipe);
      // Inner panes first, then the outer skin's: both are thin and nearly coincident, so order within a pane does not show.
      parts.forEach((p, k) => { if (!isGlass(p) || hidden(p, mode) || p.tier !== solidTier()) return; pass.setBindGroup(1, fg1, [k * PART_BYTES]); pass.setVertexBuffer(0, p.vb); pass.setIndexBuffer(p.ib, "uint32"); pass.drawIndexed(p.count); });
    },
  };
}

/**
 * Which lamps light, from the model's lamp table and the flight state. state.lights (if the page provides it):
 * { landing, taxi, beacon, strobe, nav, dome (0..1), panel (0..1) }; absent: beacon and strobes flashing, landing lamp
 * on below 300 m above the ground, cabin lamps by `state.night` (0..1).
 */
export function lightsFromPanel(P, bus) {
  if (!P || typeof P !== "object") return null;
  const on = (k) => (bus === undefined || bus > 18) && (P[k] ?? 0) > 0;
  return { landing: on("landing_light"), taxi: on("taxi_light"), beacon: on("beacon"), strobe: on("strobe"), nav: on("nav_lights"),
    dome: on("dome_light") ? 1 : 0, panel: on("master_battery") ? Math.min(1, (P.panel_lights ?? 0) / 10) : 0 };
}
export function defaultLamps(model, s, time) {
  const L = model.lights, out = [], night = s.night ?? 0;
  // The systems' panel items (docs/systems-state.md, schema 8: core.panel() by name, as s.panelItems or
  // s.systems.panel) and the main bus (s.snapshot.bus_voltage) decide the lamps when the page passes them; a page's own
  // s.lights wins; with neither, the defaults below.
  const sw = s.lights ?? lightsFromPanel(s.panelItems ?? s.systems?.panel, s.snapshot?.bus_voltage ?? s.systems?.bus_voltage) ?? {};
  const flash = (l) => { const ph = ((time / l.period + l.phase + 0.31) % 1 + 1) % 1; return ph * l.period < Math.max(l.duration, 1 / 30); };
  if ((sw.landing ?? ((s.agl ?? 1e9) < 300)) && L.landing) out.push({ ...L.landing, color: [1, 0.93, 0.82], range: 400 });
  if ((sw.taxi ?? false) && L.taxi) out.push({ ...L.taxi, color: [1, 0.93, 0.82], range: 150 });
  if ((sw.beacon ?? true) && L.beacon && flash(L.beacon)) out.push({ ...L.beacon, range: 14 });
  if (sw.strobe ?? true) for (const st of L.strobes ?? []) if (flash(st)) out.push({ ...st, candela: st.candela * 4, range: 25 });
  const dome = sw.dome ?? 0, panel = sw.panel ?? night;
  if (dome > 0 && L.dome) out.push({ ...L.dome, candela: L.dome.candela * dome, color: [1, 0.9, 0.75], range: 3, cabin: true });
  if (panel > 0) {
    for (const l of L.panelFlood ?? []) out.push({ ...l, candela: l.candela * panel, color: [1, 0.25, 0.12], range: 1.6, cabin: true });
    for (const l of (L.panelPosts ?? []).slice(0, 8)) out.push({ ...l, candela: l.candela * panel, color: [1, 0.85, 0.7], range: 0.5, cabin: true });
  }
  return out;
}
